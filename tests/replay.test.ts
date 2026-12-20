import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { RunResult } from '../src/domain.ts'
import { createReplayCandidate, StagedReplayStore, validateReplayCandidate } from '../src/replay.ts'

function passingRun(): { result: RunResult } {
  const runId = 'run-1'
  const source = { id: 1, kind: 'act' as const, text: 'Open and fill Mira' }
  const assertion = { id: 2, kind: 'assert' as const, text: 'Name is Mira' }
  const contract = {
    instructions: [
      { kind: 'action' as const, span: { start: 0, end: 4 }, quote: 'Open', stepIds: ['open'] },
      { kind: 'action' as const, span: { start: 9, end: 13 }, quote: 'fill', stepIds: ['open'] },
    ],
    inputs: [{ id: 'name', value: 'Mira', span: { start: 14, end: 18 }, quote: 'Mira' }],
    steps: [{ id: 'open', postconditions: ['opened'], expectations: [] }],
  }
  const contract2 = {
    instructions: [{ kind: 'expectation' as const, span: { start: 0, end: assertion.text.length }, quote: assertion.text, stepIds: ['name'] }],
    inputs: [], steps: [{ id: 'name', postconditions: [], expectations: ['name'] }],
  }
  const evidence = (id: string) => [{ runId, id }]
  const result: RunResult = {
    verdict: 'passed', coverage: { status: 'complete' },
    progress: { runId, calls: [
      { source, state: 'completed', contract, steps: [{ id: 'open', state: 'verified', operations: [
        { operation: { id: 'open-op', effect: 'read', observation: evidence('obs1'), replay: { kind: 'click', locator: { role: 'button', name: 'Open form' } } }, attemptId: 1, startedAt: 1, state: 'confirmed', evidence: evidence('op1') },
        { operation: { id: 'fill-op', effect: 'read', observation: evidence('obs2'), replay: { kind: 'fill', locator: { role: 'textbox', name: 'Name' }, inputRef: { callId: 1, inputId: 'name' } } }, attemptId: 2, startedAt: 2, state: 'confirmed', evidence: evidence('op2') },
      ], postconditions: [{ id: 'opened', evidence: evidence('post') }], expectations: [] }] },
      { source: assertion, state: 'completed', contract: contract2, steps: [{ id: 'name', state: 'verified', operations: [
        { operation: { id: 'check-op', effect: 'read', observation: evidence('obs3'), replay: { kind: 'expect-text', locator: { role: 'textbox', name: 'Name' }, expectationId: 'name', expected: 'Mira' } }, attemptId: 3, startedAt: 3, state: 'confirmed', evidence: evidence('op3') },
      ], postconditions: [], expectations: [{ id: 'name', evidence: evidence('assert') }] }] },
    ] },
  }
  return { result }
}

test('candidate requires a complete passing run and emits standard Playwright from finite descriptors', () => {
  const { result } = passingRun()
  const generated = createReplayCandidate(result)
  assert.equal(generated.ok, true)
  if (!generated.ok) return
  assert.match(generated.value.code, /getByRole\("button".*\.click/)
  assert.match(generated.value.code, /\.fill\("Mira"/)
  assert.match(generated.value.code, /\.toHaveText\("Mira"/)
  assert.equal(generated.value.code.includes('import '), false)
  assert.equal(validateReplayCandidate(generated.value, result).ok, true)
})

test('missing operation mapping and unrepresented frozen expectations reject the candidate', () => {
  const { result } = passingRun()
  const firstCall = result.progress.calls[0]!
  const firstStep = firstCall.steps[0]!
  const firstOperation = firstStep.operations[0]!
  const withoutDescriptor = { ...result, progress: { ...result.progress, calls: [{ ...firstCall, steps: [{ ...firstStep,
    operations: [{ ...firstOperation, operation: {id:firstOperation.operation.id, effect:firstOperation.operation.effect} }, ...firstStep.operations.slice(1)],
  }] }, ...result.progress.calls.slice(1)] } }
  assert.equal(createReplayCandidate(withoutDescriptor).ok, false)
  const noAssert = { ...result, progress: { ...result.progress, calls: [result.progress.calls[0]!, {
    ...result.progress.calls[1]!, contract: { ...result.progress.calls[1]!.contract!, steps: [{
      ...result.progress.calls[1]!.contract!.steps[0]!, expectations: ['missing'],
    }] },
  }] } }
  assert.equal(createReplayCandidate(noAssert).ok, false)
})

test('fill rejects a value reference from a later call', () => {
  const { result } = passingRun()
  const sourceCall = result.progress.calls[0]!
  const sourceStep = sourceCall.steps[0]!
  const fillOperation = sourceStep.operations[1]!
  const futureCall = result.progress.calls[1]!
  const futureReference = { ...result, progress: { ...result.progress, calls: [{ ...sourceCall, steps: [{ ...sourceStep,
    operations: [sourceStep.operations[0]!, { ...fillOperation, operation: { ...fillOperation.operation,
      replay: { kind: 'fill' as const, locator: { role: 'textbox' as const, name: 'Name' }, inputRef: { callId: 2, inputId: 'name' } },
    } }, ...sourceStep.operations.slice(2)] }] }, { ...futureCall, contract: { ...futureCall.contract!,
      inputs: [{ id: 'name', value: 'Mira', span: { start: 8, end: 12 }, quote: 'Mira' }],
    } }] } }
  assert.equal(createReplayCandidate(futureReference).ok, false)
})

test('failed or inconclusive runs never produce candidate', () => {
  const { result } = passingRun()
  const failed = { ...result, verdict: 'failed' as const }
  assert.equal(createReplayCandidate(failed).ok, false)
  const stopped = { ...result, progress: { ...result.progress, stop: { code: 'test', reason: 'stopped' } } }
  assert.equal(createReplayCandidate(stopped).ok, false)
})

test('candidate mutation and code tampering are rejected by digest and fixed-template regeneration', () => {
  const { result } = passingRun()
  const candidate = createReplayCandidate(result)
  assert.equal(candidate.ok, true)
  if (!candidate.ok) return
  const altered = { ...candidate.value, code: candidate.value.code + 'await page.goto("https://example.invalid");\n' }
  assert.equal(validateReplayCandidate(altered, result).ok, false)
  const op = candidate.value.operations[2]!
  const action = op.action
  assert.equal(action.kind, 'expect-text')
  const changedExpectation = { ...candidate.value, operations: [...candidate.value.operations.slice(0, 2), {
    ...op, action: action.kind === 'expect-text' ? { ...action, expected: 'not Mira' } : action,
  }] }
  assert.equal(validateReplayCandidate(changedExpectation, result).ok, false)
  const locatorOperation = candidate.value.operations[0]!
  const locatorManifest = candidate.value.sourceOperations[0]!
  const changedLocator = { ...candidate.value, operations: [{ ...locatorOperation,
    action: { kind: 'click' as const, locator: { role: 'button' as const, name: 'Other form' } },
  }, ...candidate.value.operations.slice(1)], sourceOperations: [{ ...locatorManifest,
    descriptor: { kind: 'click' as const, locator: { role: 'button' as const, name: 'Other form' } },
  }, ...candidate.value.sourceOperations.slice(1)], code: candidate.value.code.replace('name: "Open form"', 'name: "Other form"') }
  const { candidateId: _oldId, ...forgedUnsigned } = changedLocator
  const forged = { ...changedLocator, candidateId: createHash('sha256').update(JSON.stringify(forgedUnsigned)).digest('hex') }
  assert.equal(validateReplayCandidate(forged, result).ok, false)
})

test('staged candidate is readable only after validation and is never published', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-replay-'))
  try {
  const { result } = passingRun()
    const candidate = createReplayCandidate(result)
    assert.equal(candidate.ok, true)
    if (!candidate.ok) return
    const store = new StagedReplayStore(root)
    const staged = await store.stage(candidate.value, result)
    assert.equal(staged.ok, true)
    const read = await store.read(candidate.value.candidateId, result)
    assert.equal(read.ok, true)
    if (staged.ok) {
      assert.match(await readFile(staged.value, 'utf8'), /"formatVersion":1/)
      assert.equal((await stat(staged.value)).mode & 0o777, 0o600)
      await writeFile(staged.value, '{"code":"tampered"}')
      assert.equal((await store.read(candidate.value.candidateId, result)).ok, false)
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})
