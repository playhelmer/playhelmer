import assert from 'node:assert/strict'
import test from 'node:test'
import { RunExecution, RunExecutionError } from '../src/execution.ts'
import type {
  CallSource, EvidenceRef, ExecutionTarget, OperationOutcome, RunContract, RunProgress,
} from '../src/domain.ts'

function evidence(id: string, runId = 'library-run'): EvidenceRef {
  return { runId, id }
}

function contract(source: CallSource): RunContract {
  const act = source.kind === 'act'
  const stepIds = act ? ['reserve-copy', 'collect-copy'] : ['read-receipt']
  return {
    instructions: stepIds.map((id, index) => {
      const parts = source.text.split('\n')
      const start = index === 0 ? 0 : parts[0]!.length + 1
      const quote = parts[index]!
      return { kind: act ? 'action' : 'expectation', span: { start, end: start + quote.length },
        quote, stepIds: [id] }
    }),
    steps: stepIds.map(id => ({
      id,
      postconditions: act ? ['ready'] : [],
      expectations: act ? [] : ['receipt-title', 'pickup-window'],
    })),
  }
}

function target(overrides: Partial<ExecutionTarget> = {}): ExecutionTarget {
  return {
    prepareCall: source => ({ ok: true, value: contract(source) }),
    nextOperation: step => {
      const read = step.id === 'read-receipt'
      const operations = step.id === 'reserve-copy' ? ['lookup', 'confirm'] : [read ? 'inspect' : 'collect']
      const id = operations[step.operations.length]
      return { ok: true, value: id ? { id, effect: id === 'lookup' || read ? 'read' : 'write' } : null }
    },
    execute: operation => {
      const ref = evidence(operation.id)
      if (operation.id === 'inspect') {
        return { state: 'confirmed', evidence: [ref], expectations: ['receipt-title', 'pickup-window'] }
      }
      return { state: 'confirmed', evidence: [ref],
        postconditions: operation.id === 'lookup' ? [] : ['ready'] }
    },
    checkCoverage: progress => {
      const receipt = progress.calls.flatMap(call => call.steps).find(step => step.id === 'read-receipt')
      return receipt?.expectations.some(item => item.id === 'pickup-window')
        ? { status: 'complete' }
        : { status: 'incomplete', gaps: [{ requirementId: 'library-receipt', reason: 'receipt missing' }] }
    },
    ...overrides,
  }
}

function deferred<T>() {
  return Promise.withResolvers<T>()
}

const source = 'Reserve the 📚.\r\nCollect the copy.'

test('tracks ordered calls, source spans, operations, attempts and evidence for a library target', async () => {
  const run: RunExecution = new RunExecution('library-run', target({ execute(operation, attempt) {
    const step = run.progress.calls.at(-1)?.steps.find(item => item.id === attempt.stepId)
    assert.equal(step?.operations.at(-1)?.state, 'started')
    assert.equal(step?.operations.at(-1)?.attemptId, attempt.attemptId)
    return target().execute(operation, attempt)
  } }))
  await run.act(source)
  await run.assert('Check the receipt.')
  const result = await run.finish()
  assert.equal(result.verdict, 'passed')
  const [act, verify] = result.progress.calls
  assert.deepEqual([act?.source, verify?.source], [
    { id: 1, kind: 'act', text: source.replace('\r\n', '\n') },
    { id: 2, kind: 'assert', text: 'Check the receipt.' },
  ])
  assert.deepEqual(act?.contract?.instructions.map(item => item.quote), ['Reserve the 📚.', 'Collect the copy.'])
  assert.deepEqual(act?.steps.map(step => [step.id, step.state]), [
    ['reserve-copy', 'verified'], ['collect-copy', 'verified'],
  ])
  const operations = result.progress.calls.flatMap(call => call.steps.flatMap(step => step.operations))
  assert.deepEqual(operations.map(op => op.operation.id), ['lookup', 'confirm', 'collect', 'inspect'])
  assert.equal(new Set(operations.map(op => op.attemptId)).size, 4)
  assert.deepEqual(verify?.steps[0]?.expectations, [
    { id: 'receipt-title', evidence: [evidence('inspect')] },
    { id: 'pickup-window', evidence: [evidence('inspect')] },
  ])
  assert.deepEqual(await run.finish(), result)
  await assert.rejects(run.act(source), RunExecutionError)
})

test('aggregates the target coverage when a mandatory call is absent', async () => {
  const run = new RunExecution('library-run', target())
  await run.act(source)
  const result = await run.finish()
  assert.equal(result.verdict, 'inconclusive')
  assert.deepEqual(result.coverage, {
    status: 'incomplete', gaps: [{ requirementId: 'library-receipt', reason: 'receipt missing' }],
  })
})

test('rejects overlapping calls before a second call can perform an operation', async () => {
  const started = deferred<void>()
  const operation = deferred<OperationOutcome>()
  const executed: string[] = []
  const run = new RunExecution('library-run', target({ execute(next) {
    executed.push(next.id)
    started.resolve()
    return operation.promise
  } }))
  const first = run.act(source)
  const stopped = assert.rejects(first, RunExecutionError)
  await started.promise
  await assert.rejects(run.assert('Check the receipt.'), RunExecutionError)
  operation.resolve({ state: 'confirmed', evidence: [evidence('lookup')] })
  await stopped
  const result = await run.finish()
  assert.deepEqual(executed, ['lookup'])
  assert.equal(result.verdict, 'inconclusive')
  assert.equal(result.progress.stop?.code, 'concurrent-call')
  assert.deepEqual(result.progress.stop?.location, {
    callId: 1, stepId: 'reserve-copy', operationId: 'lookup', attemptId: 1,
  })
  assert.equal(result.progress.calls[0]?.steps[0]?.operations[0]?.state, 'confirmed')
})

const mismatch: OperationOutcome = {
  state: 'mismatch', expectationId: 'pickup-window',
  reason: 'wrong window on receipt', evidence: [evidence('inspect')],
}

test('preserves a confirmed mismatch after the caller catches it and coverage is incomplete', async () => {
  const run = new RunExecution('library-run', target({ execute: () => mismatch }))
  await assert.rejects(run.assert('Check the receipt.'), RunExecutionError)
  await assert.rejects(run.act(source), RunExecutionError)
  const result = await run.finish()
  assert.equal(result.verdict, 'failed')
  assert.equal(result.coverage?.status, 'incomplete')
  assert.deepEqual(result.progress.mismatch?.evidence, [evidence('inspect')])
  assert.equal(result.progress.mismatch?.expectationId, 'pickup-window')
})

test('finalization during an in-flight comparison retains a confirmed mismatch', async () => {
  const started = deferred<void>()
  const operation = deferred<OperationOutcome>()
  const run = new RunExecution('library-run', target({ execute() {
    started.resolve()
    return operation.promise
  } }))
  const pending = assert.rejects(run.assert('Check the receipt.'), RunExecutionError)
  await started.promise
  const finishing = run.finish()
  operation.resolve(mismatch)
  await pending
  const result = await finishing
  assert.equal(result.verdict, 'failed')
  assert.equal(result.progress.mismatch?.expectationId, 'pickup-window')
  assert.equal(result.progress.stop?.code, 'interrupted')
  assert.deepEqual(result.progress.stop?.location, {
    callId: 1, stepId: 'read-receipt', operationId: 'inspect', attemptId: 1,
  })
})

test('validates the full call before executing and closes the run on invalid source', async () => {
  let executed = 0
  const run = new RunExecution('library-run', target({
    prepareCall(source) {
      const original = contract(source)
      return { ok: true, value: { ...original, instructions: [
        original.instructions[0]!,
        { ...original.instructions[1]!, quote: 'Different text' },
      ] } }
    },
    execute() { executed++; return { state: 'confirmed', evidence: [evidence('unexpected')] } },
  }))
  await assert.rejects(run.act(source), RunExecutionError)
  assert.equal((await run.finish()).verdict, 'inconclusive')
  assert.equal(executed, 0)
})

test('assert rejects a write proposal before executing it', async () => {
  let executed = false
  const run = new RunExecution('library-run', target({
    nextOperation: () => ({ ok: true, value: { id: 'edit', effect: 'write' } }),
    execute() { executed = true; return { state: 'confirmed', evidence: [evidence('unexpected')] } },
  }))
  await assert.rejects(run.assert('Check the receipt.'), RunExecutionError)
  assert.equal(executed, false)
  assert.equal((await run.finish()).verdict, 'inconclusive')
})

test('foreign evidence cannot confirm an operation', async () => {
  const run = new RunExecution('library-run', target({
    execute: () => ({ state: 'confirmed', evidence: [evidence('inspect', 'other-run')] }),
    checkCoverage: () => ({ status: 'complete' }),
  }))
  await assert.rejects(run.assert('Check the receipt.'), RunExecutionError)
  const result = await run.finish()
  assert.equal(result.verdict, 'inconclusive')
  assert.equal(result.progress.calls[0]?.steps[0]?.operations[0]?.state, 'stopped')
})

test('interruptions retain partial progress and cannot be overwritten by complete coverage', async () => {
  const run = new RunExecution('library-run', target({
    execute(operation) {
      return operation.id === 'lookup'
        ? { state: 'confirmed', evidence: [evidence('lookup')] }
        : { state: 'uncertain', stop: { code: 'deadline', reason: 'confirmation not received' },
          evidence: [evidence('confirm-start')] }
    },
    checkCoverage: () => ({ status: 'complete' }),
  }))
  await assert.rejects(run.act(source), RunExecutionError)
  const result = await run.finish()
  assert.equal(result.verdict, 'inconclusive')
  const steps = result.progress.calls[0]?.steps
  assert.deepEqual(steps?.map(step => step.state), ['stopped', 'pending'])
  assert.deepEqual(steps?.[0]?.operations.map(op => op.state), ['confirmed', 'uncertain'])
  assert.deepEqual(steps?.[0]?.operations[1]?.evidence, [evidence('confirm-start')])
  assert.equal(result.progress.stop?.location?.stepId, 'reserve-copy')
})

test('reconciles a stopped operation, retains the stop, then continues on the same run', async () => {
  let attempts = 0
  const run = new RunExecution('library-run', target({
    execute(operation) {
      if (operation.id === 'lookup' && attempts++ === 0) {
        return {state: 'stopped', stop: {code: 'locator-stopped', reason: 'The saved search route is unavailable'}, evidence: [evidence('lookup-stop')]}
      }
      return target().execute(operation, {callId: 1, stepId: operation.id === 'collect' ? 'collect-copy' : 'reserve-copy', operationId: operation.id, attemptId: 1})
    },
    reconcile(context) {
      assert.equal(context.attempt?.operationId, 'lookup')
      assert.equal(context.stop.code, 'locator-stopped')
      assert.equal(context.progress.calls[0]?.steps[0]?.operations.at(-1)?.state, 'started')
      return {mode: 'continue', evidence: [evidence('fresh-observation')]}
    },
    checkCoverage: () => ({status: 'complete'}),
  }))
  await run.act(source)
  const result = await run.finish()
  assert.equal(result.verdict, 'passed')
  assert.equal(result.progress.stop, undefined)
  assert.deepEqual(result.progress.recoveries?.map(item => [item.stop.code, item.decision]), [['locator-stopped', 'continue']])
  const reserve = result.progress.calls[0]?.steps[0]
  assert.equal(reserve?.state, 'verified')
  assert.deepEqual(reserve?.operations.map(item => item.state), ['stopped', 'confirmed'])
  assert.deepEqual(reserve?.operations[0]?.evidence, [evidence('lookup-stop')])
})

test('reconciliation can confirm a write from evidence without repeating the write', async () => {
  let writes = 0
  const run = new RunExecution('library-run', target({
    nextOperation(step) {
      if (step.id === 'reserve-copy') return {ok: true, value: step.operations.some(item => item.state === 'confirmed')
        ? null : {id: 'register-once', effect: 'write'}}
      return target().nextOperation(step, {runId: 'library-run', calls: []})
    },
    execute(operation) {
      if (operation.id === 'register-once') {
        writes++
        return {state: 'uncertain', stop: {code: 'response-lost', reason: 'Registration response was not received'}, evidence: [evidence('dispatch')]}
      }
      return target().execute(operation, {callId: 1, stepId: operation.id === 'collect' ? 'collect-copy' : 'reserve-copy', operationId: operation.id, attemptId: 1})
    },
    reconcile() {
      return {mode: 'continue', evidence: [evidence('read-only-confirmation')],
        confirmedOutcome: {state: 'confirmed', evidence: [evidence('read-only-confirmation')], postconditions: ['ready']}}
    },
    checkCoverage: () => ({status: 'complete'}),
  }))
  await run.act(source)
  const result = await run.finish()
  assert.equal(result.verdict, 'passed')
  assert.equal(writes, 1)
  assert.equal(result.progress.recoveries?.length, 1)
  assert.deepEqual(result.progress.calls[0]?.steps[0]?.operations[0]?.evidence, [evidence('read-only-confirmation')])
})

test('validates references to earlier frozen inputs before executing the call', async () => {
  for (const referencedInput of ['title', 'missing']) {
    let compared = false
    const run = new RunExecution('library-run', target({
      prepareCall(source, progress) {
        const prepared = contract(source)
        if (source.kind === 'act') {
          return { ok: true, value: { ...prepared, inputs: [
            { id: 'title', value: '📚', span: { start: 12, end: 14 }, quote: '📚' },
          ] } }
        }
        assert.equal(progress.calls[0]?.contract?.inputs?.[0]?.value, '📚')
        return { ok: true, value: { ...prepared, instructions: prepared.instructions.map(instruction => ({
          ...instruction, inputRefs: [{ callId: 1, inputId: referencedInput }],
        })) } }
      },
      execute(operation, attempt) {
        if (operation.id === 'inspect') compared = true
        return target().execute(operation, attempt)
      },
    }))
    await run.act(source)
    if (referencedInput === 'title') {
      await run.assert('Check the receipt.')
      assert.equal((await run.finish()).verdict, 'passed')
      assert.equal(compared, true)
    } else {
      await assert.rejects(run.assert('Check the receipt.'), RunExecutionError)
      assert.equal((await run.finish()).verdict, 'inconclusive')
      assert.equal(compared, false)
    }
  }
})

test('retains verified expectations when a later expectation in the same step is missing', async () => {
  const run = new RunExecution('library-run', target({
    execute: () => ({ state: 'confirmed', evidence: [evidence('title')], expectations: ['receipt-title'] }),
    checkCoverage: () => ({ status: 'complete' }),
  }))
  await assert.rejects(run.assert('Check the receipt.'), RunExecutionError)
  const result = await run.finish()
  assert.equal(result.verdict, 'inconclusive')
  assert.equal(result.progress.stop?.code, 'incomplete-step')
  assert.deepEqual(result.progress.calls[0]?.steps[0]?.expectations, [
    { id: 'receipt-title', evidence: [evidence('title')] },
  ])
})

test('finishing without any calls is inconclusive even when target coverage is complete', async () => {
  const run = new RunExecution('library-run', target({ checkCoverage: () => ({ status: 'complete' }) }))
  const result = await run.finish()
  assert.equal(result.verdict, 'inconclusive')
  assert.deepEqual(result.progress.calls, [])
  assert.equal(result.progress.stop?.code, 'no-calls')
  assert.match(result.progress.stop?.reason ?? '', /no calls/i)
  assert.deepEqual(result.coverage, { status: 'complete' })
})

test('changes to a returned contract do not affect the accepted contract or execution', async () => {
  const library = target()
  const returned = contract({ id: 1, kind: 'assert', text: 'Check the receipt.' })
  const run = new RunExecution('library-run', target({
    prepareCall: () => ({ ok: true, value: returned }),
    nextOperation(step, progress) {
      Object.assign(returned.instructions[0]!.span, { end: 0 })
      Object.assign(returned.steps[0]!, { id: 'changed-step', expectations: ['invented'] })
      return library.nextOperation(step, progress)
    },
  }))

  await run.assert('Check the receipt.')
  const result = await run.finish()
  assert.equal(returned.steps[0]?.id, 'changed-step')
  assert.equal(result.verdict, 'passed')
  assert.deepEqual(result.progress.calls[0]?.contract, contract({
    id: 1, kind: 'assert', text: 'Check the receipt.',
  }))
})

test('changes to progress passed to the target do not affect nested run state', async () => {
  const library = target()
  const run = new RunExecution('library-run', target({
    prepareCall(call, progress) {
      if (call.id === 2) {
        Object.assign(progress.calls[0]!.source, { text: 'Changed by target' })
      }
      return library.prepareCall(call, progress)
    },
    nextOperation(step, progress) {
      const next = library.nextOperation(step, progress)
      Object.assign(step, { startedAt: -1 })
      const current = progress.calls.at(-1)!
      Object.assign(current, { state: 'completed', steps: [] })
      Object.assign(current.contract!.steps[0]!, { expectations: ['invented'] })
      return next
    },
    checkCoverage(progress) {
      const coverage = library.checkCoverage(progress)
      Object.assign(progress.calls[1]!.steps[0]!.expectations[0]!.evidence[0]!, { id: 'changed-evidence' })
      return coverage
    },
  }))

  await run.act(source)
  await run.assert('Check the receipt.')
  const result = await run.finish()
  assert.equal(result.verdict, 'passed')
  assert.equal(result.progress.calls[0]?.source.text, source.replace('\r\n', '\n'))
  const reserve = result.progress.calls[0]?.steps[0]
  assert.ok(reserve?.startedAt !== undefined && reserve.startedAt >= 0)
  assert.deepEqual(reserve.operations.map(operation => operation.operation.id), ['lookup', 'confirm'])
  assert.deepEqual(result.progress.calls[1]?.contract?.steps[0]?.expectations, ['receipt-title', 'pickup-window'])
  assert.deepEqual(result.progress.calls[1]?.steps[0]?.expectations[0]?.evidence, [evidence('inspect')])
})
