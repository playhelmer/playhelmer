import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { RunResult } from '../src/domain.ts'
import { createReplayCandidate, loadReplayFunctions, StagedReplayStore, validateReplayCandidate } from '../src/replay.ts'
import * as replayCache from '../src/replay-cache.ts'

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
    instructions: [{ kind: 'expectation' as const, span: { start: 0, end: assertion.text.length }, quote: assertion.text,
      stepIds: ['name'], inputRefs: [{callId: 1, inputId: 'name'}] }],
    inputs: [], expectations: [{id: 'name', value: 'Mira', span: {start: 0, end: assertion.text.length}, quote: assertion.text,
      inputRefs: [{callId: 1, inputId: 'name'}]}],
    steps: [{ id: 'name', postconditions: [], expectations: ['name'] }],
  }
  const evidence = (id: string) => [{ runId, id }]
  const result: RunResult = {
    verdict: 'passed', coverage: { status: 'complete' },
    progress: { runId, calls: [
      { source, state: 'completed', contract, steps: [{ id: 'open', state: 'verified', operations: [
        { operation: { id: 'open-op', effect: 'read', observation: evidence('obs1'), replay: { kind: 'click', locator: { role: 'button', name: 'Open form' } } }, attemptId: 1, startedAt: 1, state: 'confirmed', evidence: evidence('op1') },
        { operation: { id: 'fill-op', effect: 'read', observation: evidence('obs2'), replay: { kind: 'fill', locator: { selector: 'input[name="name"]' }, inputRef: { callId: 1, inputId: 'name' } } }, attemptId: 2, startedAt: 2, state: 'confirmed', evidence: evidence('op2') },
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
  assert.equal(generated.ok, true, JSON.stringify(generated))
  if (!generated.ok) return
  assert.match(generated.value.code, /export async function operation_1\(page, expect, operationTimeoutMs\)/)
  assert.match(generated.value.code, /getByRole\("button".*\.click/)
  assert.match(generated.value.code, /\.fill\("Mira"/)
  assert.match(generated.value.code, /\.toHaveText\("Mira"/)
  assert.equal(generated.value.code.includes('import '), false)
  assert.equal(validateReplayCandidate(generated.value, result).ok, true)
})

test('runtime imports and invokes the exact validated operation-specific ESM functions', async () => {
  const {result} = passingRun()
  const candidate = createReplayCandidate(result)
  assert.equal(candidate.ok, true)
  if (!candidate.ok) return
  const calls: string[] = []
  const locator = (role: string, options: {name: string}) => ({
    click: async () => { calls.push(`click:${role}:${options.name}`) },
    fill: async (value: string) => { calls.push(`fill:${role}:${options.name}:${value}`) },
  })
  const page = {getByRole: locator, locator: (selector: string) => ({fill: async (value: string) => { calls.push(`fill:selector:${selector}:${value}`) }})}
  const expect = (value: unknown) => ({toHaveText: async (text: string) => { calls.push(`expect-text:${String(text)}`) },
    toHaveCount: async (count: number) => { calls.push(`expect-count:${count}`) }})
  const functions = await loadReplayFunctions(candidate.value)
  assert.equal(functions.length, candidate.value.operations.length)
  for (const run of functions) await run(page, expect, 3210)
  assert.deepEqual(calls, ['click:button:Open form', 'fill:selector:input[name="name"]:Mira', 'expect-text:Mira'])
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

test('cache lookup checks scope and authoritative candidate, then returns the matching call prefix', () => {
  const {result} = passingRun()
  const created = createReplayCandidate(result)
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  const candidate = created.value
  const scope = {tenant: 'demo', project: 'chromium', specPath: 'owner.spec.ts', testPath: ['register'],
    environmentProfile: 'h2-v1', formatVersion: 1, targetVersion: 'petclinic-v1'}
  const current = candidate.calls.map(({source, contract}, index) => ({id: source.id, kind: source.kind, text: source.text,
    contractVersion: scope.targetVersion,
    priorContracts: candidate.calls.slice(0, index).map(item => createHash('sha256').update(JSON.stringify(item.contract)).digest('hex')),
    inputRefs: contract.instructions.flatMap(instruction => instruction.inputRefs ?? []),
  }))
  const version = {scope, candidate, sourceResult: result}
  assert.deepEqual(replayCache.loadReplay(current, scope, version), {kind: 'hit', candidate, reusablePrefix: 2})
  assert.deepEqual(replayCache.loadReplay([{...current[0]!, text: 'Changed intent'}, current[1]!], scope, version),
    {kind: 'hit', candidate, reusablePrefix: 0, firstDifference: 0})
  assert.deepEqual(replayCache.loadReplay(current, {...scope, project: 'firefox'}, version), {kind: 'miss', reason: 'scope-mismatch'})
  assert.deepEqual(replayCache.loadReplay(current, scope, {...version, candidate: {...candidate, code: 'tampered'}}),
    {kind: 'invalid', reason: 'invalid-candidate'})
  const changedFormatScope = {...scope, formatVersion: 2}
  assert.deepEqual(replayCache.loadReplay(current, changedFormatScope, {...version, scope: changedFormatScope}),
    {kind: 'invalid', reason: 'invalid-candidate'})
  for (const broken of [
    {...version, candidate: null},
    {...version, candidate: {}},
    {...version, sourceResult: undefined},
    {...version, sourceResult: {}},
    {...version, sourceResult: {progress: null}},
    {...version, sourceResult: {progress: {runId: 'run-1', calls: null}}},
  ]) {
    assert.doesNotThrow(() => replayCache.loadReplay(current, scope, broken as never))
    assert.deepEqual(replayCache.loadReplay(current, scope, broken as never), {kind: 'invalid', reason: 'invalid-candidate'})
  }
})

test('candidate preserves and validates independent source-cited expected values', () => {
  const {result} = passingRun()
  const changed = structuredClone(result)
  const source = changed.progress.calls[1]!.source
  Object.assign(source, {text: '詳細の市が Newtown と一致することを確認する'})
  const call = changed.progress.calls[1]!
  Object.assign(call, {contract: {
    instructions: [{kind: 'expectation', span: {start: 0, end: source.text.length}, quote: source.text,
      stepIds: ['city']}],
    expectations: [{id: 'city', value: 'Newtown', quote: 'Newtown',
      span: {start: source.text.indexOf('Newtown'), end: source.text.indexOf('Newtown') + 7}}],
    steps: [{id: 'city', postconditions: [], expectations: ['city']}],
  }})
  Object.assign(call.steps[0]!, {id: 'city', expectations: [{id: 'city', evidence: [{runId: 'run-1', id: 'assert'}]}]})
  Object.assign(call.steps[0]!.operations[0]!, {operation: {id: 'check-op', effect: 'read', replay: {
    kind: 'expect-text', locator: {role: 'textbox', name: 'City'}, expectationId: 'city', expected: 'Newtown',
  }}})
  const candidate = createReplayCandidate(changed)
  assert.equal(candidate.ok, true)
  if (!candidate.ok) return
  assert.equal(validateReplayCandidate(candidate.value, changed).ok, true)

  const partialExpectation = structuredClone(changed)
  Object.assign(partialExpectation.progress.calls[1]!.steps[0]!.operations[0]!.operation, {
    replay: { kind: 'expect-text', locator: {role: 'textbox', name: 'City'}, expectationId: 'city', expected: 'town' },
  })
  assert.equal(createReplayCandidate(partialExpectation).ok, false, 'a partial value must not satisfy the frozen Newtown expectation')

  const wrongSpan = structuredClone(changed)
  Object.assign(wrongSpan.progress.calls[1]!.contract!.expectations![0]!, {span: {start: 0, end: 6}})
  assert.equal(createReplayCandidate(wrongSpan).ok, false)
  const wrongField = structuredClone(changed)
  Object.assign(wrongField.progress.calls[1]!.contract!.expectations![0]!, {id: 'address'})
  assert.equal(createReplayCandidate(wrongField).ok, false)

  const oldInputFallback = structuredClone(changed)
  const registrationCall = oldInputFallback.progress.calls[0]!
  const registrationText = 'Open and fill Mira city Sampletown'
  Object.assign(registrationCall.source, {text: registrationText})
  Object.assign(registrationCall, {contract: {...registrationCall.contract!, inputs: [
    {id: 'name', value: 'Mira', span: {start: registrationText.indexOf('Mira'), end: registrationText.indexOf('Mira') + 4}, quote: 'Mira'},
    {id: 'city', value: 'Sampletown', span: {start: registrationText.indexOf('Sampletown'), end: registrationText.length}, quote: 'Sampletown'},
  ]}})
  const oldExpectedCall = oldInputFallback.progress.calls[1]!
  Object.assign(oldExpectedCall, {contract: {instructions: [{kind: 'expectation', span: {start: 0, end: oldExpectedCall.source.text.length},
    quote: oldExpectedCall.source.text, stepIds: ['city'], inputRefs: [{callId: 1, inputId: 'city'}]}],
    steps: [{id: 'city', postconditions: [], expectations: ['city']}]}})
  assert.equal(createReplayCandidate(oldInputFallback).ok, false)
})

test('shared replay accepts a target-defined expectation without Petclinic fields or grammar', () => {
  const result = structuredClone(passingRun().result)
  const assertion = result.progress.calls[1]!
  const source = 'Confirm account reference is AB-42'
  Object.assign(assertion.source, {text: source})
  Object.assign(assertion, {contract: {
    instructions: [{kind: 'expectation', span: {start: 0, end: source.length}, quote: source, stepIds: ['account-reference']}],
    expectations: [{id: 'account-reference', value: 'AB-42', quote: 'AB-42',
      span: {start: source.indexOf('AB-42'), end: source.length}}],
    steps: [{id: 'account-reference', postconditions: [], expectations: ['account-reference']}],
  }})
  Object.assign(assertion.steps[0]!, {id: 'account-reference', expectations: [{id: 'account-reference', evidence: [{runId: 'run-1', id: 'assert'}]}]})
  Object.assign(assertion.steps[0]!.operations[0]!.operation, {replay: {
    kind: 'expect-text', locator: {role: 'row', name: 'Reference'}, expectationId: 'account-reference', expected: 'AB-42',
  }})
  assert.equal(createReplayCandidate(result).ok, true)
})

test('expect-text rejects candidates without a source-backed target expectation', () => {
  const result = structuredClone(passingRun().result)
  const assertion = result.progress.calls[1]!
  Object.assign(assertion.contract!, {expectations: []})
  assert.equal(createReplayCandidate(result).ok, false)
})

test('generated response assertion checks result cardinality, not detail headings', async () => {
  const {result} = passingRun()
  const changed = structuredClone(result)
  const call = changed.progress.calls[1]!
  const step = call.steps[0]!
  Object.assign(call.contract!, {expectations: [...call.contract!.expectations!, {
    id: 'single-result', value: '1', span: {start: 0, end: call.source.text.length}, quote: call.source.text,
  }], steps: call.contract!.steps.map((item, index) => index === 0
    ? {...item, expectations: [...item.expectations, 'single-result']} : item)})
  Object.assign(step, {expectations: [...step.expectations, {id: 'single-result', evidence: [{runId: result.progress.runId, id: 'assert'}]}],
    operations: [...step.operations, {operation: {id: 'one-result', effect: 'read', replay: {
    kind: 'expect-count', locator: {role: 'heading', name: 'Owner Information'}, expectationId: 'single-result', expectedCount: 1,
  }}, attemptId: 5, startedAt: 5, state: 'confirmed', evidence: [{runId: result.progress.runId, id: 'count'}]}]})
  const legacy = createReplayCandidate(changed)
  assert.ok(legacy.ok)
  const legacyAssertion = (await loadReplayFunctions(legacy.value)).at(-1)!
  await assert.rejects(legacyAssertion({getByRole: () => 2}, (count: number) => ({
    async toHaveCount(expected: number) { assert.equal(count, expected, 'old code rejected duplicate headings') },
  }), 200), /old code rejected duplicate headings/)
  const click = changed.progress.calls[0]!.steps[0]!.operations[0]!.operation
  Object.assign(click, {replay: {...click.replay, capture: {path: '/owners', query: 'lastName', inputRef: {callId: 1, inputId: 'name'}}}})
  const assertion = step.operations.at(-1)!.operation
  Object.assign(assertion, {replay: {kind: 'expect-count', locator: {selector: '#owners'}, expectationId: 'single-result', expectedCount: 1,
    response: {sourceCallId: 1, sourceStepId: 'open', redirectPathPattern: '^/owners/[0-9]+$',
      table: '#owners', header: ':scope > thead > tr', body: ':scope > tbody', columns: 5, rowLinkPathPattern: '^/owners/[0-9]+$'}}})
  const generated = createReplayCandidate(changed)
  assert.ok(generated.ok, JSON.stringify(generated))
  assert.doesNotMatch(generated.value.code, /Owner Information/)
  const functions = await loadReplayFunctions(generated.value)
  const query = 'http://clinic.test/owners?lastName=Mira'
  const detail = 'http://clinic.test/owners/11'
  const scalar = (value: unknown) => ({toBe(expected: unknown) { assert.equal(value, expected, 'result count mismatch') }})
  async function run(mode: 'redirect' | 'multiple' | 'malformed' | 'stale') {
    const evidence = new Map()
    let url = 'http://clinic.test/find'
    let pending: ((response: unknown) => void) | undefined
    let navigated: (() => void) | undefined
    const redirect = mode === 'redirect' || mode === 'stale'
    const frame = {}
    const page = {
      url: () => url,
      mainFrame: () => frame,
      once: (_event: string, fn: () => void) => { navigated = fn },
      off() {},
      waitForURL: async (expected: string) => assert.equal(url, expected),
      waitForResponse: (filter: (response: unknown) => boolean) => new Promise(resolve => {
        pending = response => { assert.ok(filter(response)); resolve(response) }
      }),
      getByRole: (role: string) => {
        assert.equal(role, 'button', 'detail headings must not be queried')
        return {click: async () => {
          assert.ok(pending, 'response wait must be armed before click')
          url = redirect ? detail : query
          pending({url: () => query, status: () => redirect ? 302 : 200, frame: () => frame,
            headers: () => redirect ? {location: detail} : {},
            request: () => ({method: () => 'GET', isNavigationRequest: () => true, redirectedTo: () => ({url: () => detail})})})
        }}
      },
      locator: () => ({count: async () => 1, locator: (selector: string) => selector.endsWith('tbody')
        ? {count: async () => mode === 'malformed' ? 0 : 1, locator: () => ({all: async () => [11, 12].map(id => ({
          locator: (inner: string) => inner.endsWith(' a') ? {count: async (): Promise<number> => 1, getAttribute: async () => '/owners/' + id}
            : {count: async (): Promise<number> => 5},
        }))})}
        : {count: async (): Promise<number> => 1, locator: () => ({count: async (): Promise<number> => 5})}}),
    }
    await functions[0]!(page, scalar, 200, evidence)
    if (mode === 'stale') navigated?.()
    return functions.at(-1)!(page, scalar, 200, evidence)
  }
  await run('redirect')
  await assert.rejects(run('multiple'), /result count mismatch/)
  await assert.rejects(run('malformed'), /Result structure unavailable/)
  await assert.rejects(run('stale'), /evidence unavailable/)
  await assert.rejects(functions.at(-1)!({}, scalar, 200, new Map()), /evidence unavailable/)

  const wrong = structuredClone(changed)
  Object.assign(wrong.progress.calls[1]!.steps[0]!.operations.at(-1)!.operation, {replay: {
    kind: 'expect-count', locator: {role: 'heading', name: 'Owner Information'}, expectationId: 'single-result', expectedCount: 2,
  }})
  assert.equal(createReplayCandidate(wrong).ok, false)
})

test('field expectation descriptor selects its row by header and emits header plus expected value', () => {
  const {result} = passingRun()
  const changed = structuredClone(result)
  const assertion = changed.progress.calls[1]!
  Object.assign(assertion.steps[0]!.operations[0]!.operation, {replay: {
    kind: 'expect-text', locator: {role: 'row', name: 'Name'}, expectationId: 'name', expected: 'Mira',
  }})
  const candidate = createReplayCandidate(changed)
  assert.equal(candidate.ok, true)
  if (candidate.ok) {
    assert.match(candidate.value.code, /getByRole\("row"\)\.filter\(\{ has: page\.getByRole\("rowheader", \{ name: "Name"/)
    assert.match(candidate.value.code, /toHaveText\("Name Mira"/)
    const operation = candidate.value.operations.find(item => item.action.kind === 'expect-text')
    assert.ok(operation?.action.kind === 'expect-text')
    if (operation?.action.kind === 'expect-text') assert.equal(operation.action.expected, 'Mira')
  }
})

test('expect-text accepts a target-frozen value backed by ordered input references', () => {
  const {result} = passingRun()
  const registration = result.progress.calls[0]!
  const registrationText = 'Open fill Mina Helmerwick'
  Object.assign(registration.source, {text: registrationText})
  Object.assign(registration.contract!.instructions[0]!, {span: {start: 0, end: 4}, quote: 'Open'})
  Object.assign(registration.contract!.instructions[1]!, {span: {start: 5, end: 9}, quote: 'fill'})
  Object.assign(registration.contract!, {inputs: [
    {id: 'firstName', value: 'Mina', span: {start: 10, end: 14}, quote: 'Mina'},
    {id: 'lastName', value: 'Helmerwick', span: {start: 15, end: 25}, quote: 'Helmerwick'},
  ]})
  Object.assign(registration.steps[0]!.operations[1]!.operation, {replay: {
    kind: 'fill', locator: {role: 'textbox', name: 'Name'}, inputRef: {callId: 1, inputId: 'firstName'},
  }})

  const assertion = result.progress.calls[1]!
  const assertionText = 'Name is Mina Helmerwick'
  Object.assign(assertion.source, {text: assertionText})
  Object.assign(assertion.contract!.instructions[0]!, {
    span: {start: 0, end: assertionText.length}, quote: assertionText,
    inputRefs: [{callId: 1, inputId: 'firstName'}, {callId: 1, inputId: 'lastName'}],
  })
  Object.assign(assertion.contract!, {expectations: [{id: 'name', value: 'Mina Helmerwick', span: {start: 0, end: assertionText.length},
    quote: assertionText, inputRefs: [{callId: 1, inputId: 'firstName'}, {callId: 1, inputId: 'lastName'}]}]})
  Object.assign(assertion.steps[0]!.operations[0]!.operation, {replay: {
    kind: 'expect-text', locator: {role: 'textbox', name: 'Name'}, expectationId: 'name', expected: 'Mina Helmerwick',
  }})
  const validName = createReplayCandidate(result)
  assert.equal(validName.ok, true, JSON.stringify(validName))

  for (const expected of ['Mina', 'Helmerwick', 'Mina Helmerwickx', 'Mina Sampletown']) {
    const altered = structuredClone(result)
    Object.assign(altered.progress.calls[1]!.steps[0]!.operations[0]!.operation, {replay: {
      kind: 'expect-text', locator: {role: 'textbox', name: 'Name'}, expectationId: 'name', expected,
    }})
    assert.equal(createReplayCandidate(altered).ok, false, `invalid composite expectation must be rejected: ${expected}`)
  }
})

test('all Petclinic expectation patterns validate their own references, including mixed independent expectations', () => {
  const values = {firstName: 'Mina', lastName: 'Helmerwick', address: '42 Test Lane', city: 'Sampletown', telephone: '2025550142'}
  const inputIds: Record<string, string[]> = {
    name: ['firstName', 'lastName'], address: ['address'], city: ['city'], telephone: ['telephone'],
  }
  const expectedValues: Record<string, string> = {
    name: 'Mina Helmerwick', address: values.address, city: values.city, telephone: values.telephone,
  }
  const wrongValues: Record<string, string> = {
    name: values.address, address: expectedValues.name, city: values.telephone, telephone: values.city,
  }
  function assertionRun(expectationIds: string[], independentCity = false): RunResult {
    const {result} = passingRun()
    const registration = result.progress.calls[0]!
    const registrationText = `Open fill ${values.firstName} ${values.lastName} ${values.address} ${values.city} ${values.telephone}`
    Object.assign(registration.source, {text: registrationText})
    Object.assign(registration.contract!.instructions[0]!, {span: {start: 0, end: 4}, quote: 'Open'})
    Object.assign(registration.contract!.instructions[1]!, {span: {start: 5, end: 9}, quote: 'fill'})
    Object.assign(registration.contract!, {inputs: Object.entries(values).map(([id, value]) => {
      const start = registrationText.indexOf(value)
      return {id, value, span: {start, end: start + value.length}, quote: value}
    })})
    Object.assign(registration.steps[0]!.operations[1]!.operation, {replay: {
      kind: 'fill', locator: {role: 'textbox', name: 'Name'}, inputRef: {callId: 1, inputId: 'firstName'},
    }})

    const assertion = result.progress.calls[1]!
    const assertionText = expectationIds.map(id => id === 'city' && independentCity
      ? '市が Newtown と一致することを確認する'
      : `${id === 'name' ? 'Name' : id === 'address' ? 'Address' : id === 'city' ? 'City' : 'Telephone'} is ${expectedValues[id]}`)
      .join('; ')
    Object.assign(assertion.source, {text: assertionText})
    const refs = expectationIds.filter(id => !(id === 'city' && independentCity)).flatMap(id => inputIds[id]!.map(inputId => ({callId: 1, inputId})))
    const cityStart = assertionText.indexOf('Newtown')
    Object.assign(assertion, {contract: {
      instructions: [{kind: 'expectation', span: {start: 0, end: assertionText.length}, quote: assertionText,
        stepIds: ['details'], inputRefs: refs}],
      inputs: [],
      expectations: expectationIds.map(id => {
        const independent = id === 'city' && independentCity
        return {id, value: independent ? 'Newtown' : expectedValues[id],
          quote: independent ? 'Newtown' : assertionText,
          span: independent ? {start: cityStart, end: cityStart + 7} : {start: 0, end: assertionText.length},
          ...(!independent ? {inputRefs: inputIds[id]!.map(inputId => ({callId: 1, inputId}))} : {})}
      }),
      steps: [{id: 'details', postconditions: [], expectations: expectationIds}],
    }})
    Object.assign(assertion.steps[0]!, {
      id: 'details',
      operations: expectationIds.map((id, index) => ({operation: {id: `check-${id}`, effect: 'read', replay: {
        kind: 'expect-text', locator: {role: 'row', name: id}, expectationId: id,
        expected: id === 'city' && independentCity ? 'Newtown' : expectedValues[id],
      }}, attemptId: index + 1, startedAt: index + 1, state: 'confirmed', evidence: [{runId: result.progress.runId, id: `operation-${id}`}]})),
      expectations: expectationIds.map(id => ({id, evidence: [{runId: result.progress.runId, id: `assert-${id}`}]})),
    })
    return result
  }

  const patterns: Array<{name: string; ids: string[]; independentCity?: boolean}> = [
    {name: 'detail-name', ids: ['name']},
    {name: 'name-address', ids: ['name', 'address']},
    {name: 'city-phone', ids: ['city', 'telephone']},
    {name: 'details', ids: ['name', 'address', 'city', 'telephone'], independentCity: true},
    {name: 'detail-address', ids: ['address']},
    {name: 'detail-city', ids: ['city'], independentCity: true},
    {name: 'detail-phone', ids: ['telephone']},
  ]
  for (const pattern of patterns) {
    const result = assertionRun(pattern.ids, pattern.independentCity)
    const candidate = createReplayCandidate(result)
    assert.equal(candidate.ok, true, `${pattern.name}: ${JSON.stringify(candidate)}`)
    const wrong = structuredClone(result)
    const wrongId = pattern.ids.find(id => !(id === 'city' && pattern.independentCity)) ?? pattern.ids[0]!
    const wrongOperation = wrong.progress.calls[1]!.steps[0]!.operations.find(operation =>
      operation.operation.replay?.kind === 'expect-text' && operation.operation.replay.expectationId === wrongId)
    assert.ok(wrongOperation)
    Object.assign(wrongOperation!.operation, {replay: {
      kind: 'expect-text', locator: {role: 'row', name: wrongId},
      expectationId: wrongId, expected: wrongValues[wrongId],
    }})
    assert.equal(createReplayCandidate(wrong).ok, false, `${pattern.name} must reject another field's value`)
  }

  const mixed = assertionRun(['name', 'address', 'city', 'telephone'], true)
  for (const badRefs of [
    [{callId: 1, inputId: 'lastName'}, {callId: 1, inputId: 'firstName'}, {callId: 1, inputId: 'address'}, {callId: 1, inputId: 'telephone'}],
    [{callId: 1, inputId: 'firstName'}, {callId: 1, inputId: 'lastName'}, {callId: 1, inputId: 'telephone'}],
    [{callId: 1, inputId: 'firstName'}, {callId: 1, inputId: 'lastName'}, {callId: 1, inputId: 'address'},
      {callId: 1, inputId: 'telephone'}, {callId: 1, inputId: 'city'}],
    [{callId: 1, inputId: 'firstName'}, {callId: 1, inputId: 'lastName'}, {callId: 2, inputId: 'address'},
      {callId: 1, inputId: 'telephone'}],
  ]) {
    const altered = structuredClone(mixed)
    Object.assign(altered.progress.calls[1]!.contract!.instructions[0]!, {inputRefs: badRefs})
    assert.equal(createReplayCandidate(altered).ok, false, 'mismatched, reordered, extra, or wrong-source references must be rejected')
  }
  const alteredFrozenValue = structuredClone(mixed)
  Object.assign(alteredFrozenValue.progress.calls[1]!.steps[0]!.operations[0]!.operation, {replay: {
    kind: 'expect-text', locator: {role: 'row', name: 'name'}, expectationId: 'name', expected: 'Mina Newtown',
  }})
  assert.equal(createReplayCandidate(alteredFrozenValue).ok, false, 'an independent city value cannot satisfy the name expectation')

  for (const unknownId of ['toString', 'constructor', '__proto__']) {
    const altered = structuredClone(passingRun().result)
    Object.assign(altered.progress.calls[1]!.contract!.steps[0]!, {expectations: [unknownId]})
    Object.assign(altered.progress.calls[1]!.steps[0]!, {expectations: [{id: unknownId, evidence: [{runId: 'run-1', id: 'assert'}]}]})
    Object.assign(altered.progress.calls[1]!.steps[0]!.operations[0]!.operation, {replay: {
      kind: 'expect-text', locator: {role: 'textbox', name: 'Name'}, expectationId: unknownId, expected: 'Mira',
    }})
    assert.equal(createReplayCandidate(altered).ok, false, `unknown expectation ID must reject without throwing: ${unknownId}`)
  }
})

test('disabled cache resolution is inconclusive with zero requests at the changed Newtown expectation', () => {
  const {result} = passingRun()
  const old = structuredClone(result)
  const registrationText = 'Open and fill Mira City Sampletown'
  const register = old.progress.calls[0]!
  Object.assign(register.source, {text: registrationText})
  Object.assign(register, {contract: {...register.contract!, inputs: [
    {id: 'name', value: 'Mira', span: {start: registrationText.indexOf('Mira'), end: registrationText.indexOf('Mira') + 4}, quote: 'Mira'},
    {id: 'city', value: 'Sampletown', span: {start: registrationText.indexOf('Sampletown'), end: registrationText.length}, quote: 'Sampletown'},
  ]}})
  const oldAssertion = '詳細の市が登録時の入力に一致する'
  const cachedAssert = old.progress.calls[1]!
  Object.assign(cachedAssert.source, {text: oldAssertion})
  Object.assign(cachedAssert, {contract: {instructions: [{kind: 'expectation', span: {start: 0, end: oldAssertion.length},
    quote: oldAssertion, stepIds: ['city'], inputRefs: [{callId: 1, inputId: 'city'}]}],
    expectations: [{id: 'city', value: 'Sampletown', span: {start: 0, end: oldAssertion.length}, quote: oldAssertion,
      inputRefs: [{callId: 1, inputId: 'city'}]}],
    steps: [{id: 'city', postconditions: [], expectations: ['city']}]}})
  Object.assign(cachedAssert.steps[0]!, {id: 'city', expectations: [{id: 'city', evidence: [{runId: 'run-1', id: 'assert'}]}]})
  Object.assign(cachedAssert.steps[0]!.operations[0]!, {operation: {id: 'check-op', effect: 'read', replay: {
    kind: 'expect-text', locator: {role: 'row', name: 'City'}, expectationId: 'city', expected: 'Sampletown',
  }}})
  const created = createReplayCandidate(old)
  assert.equal(created.ok, true, JSON.stringify(created))
  if (!created.ok) return
  const scope = {tenant: 'petclinic-test', project: 'chromium', specPath: 'owner.spec.ts', testPath: ['register owner'],
    environmentProfile: 'fresh-h2-v1', formatVersion: 1, targetVersion: 'petclinic-v1'}
  const previousContracts = created.value.calls.slice(0, 1).map(item => createHash('sha256').update(JSON.stringify(item.contract)).digest('hex'))
  const current = [
    {id: 1, kind: 'act' as const, text: registrationText, contractVersion: scope.targetVersion, priorContracts: [], inputRefs: []},
    {id: 2, kind: 'assert' as const, text: '詳細の市が Newtown と一致することを確認する', contractVersion: scope.targetVersion,
      priorContracts: previousContracts, inputRefs: []},
  ]
  const lookup = replayCache.loadReplay(current, scope, {scope, candidate: created.value, sourceResult: old})
  assert.deepEqual(lookup.kind, 'hit')
  if (lookup.kind !== 'hit') return
  assert.equal(lookup.firstDifference, 1)
  assert.equal(lookup.reusablePrefix, 1)
  const disabled = replayCache.resolveReplayLookup(lookup, 2, 'disabled')
  assert.deepEqual(disabled, {kind: 'inconclusive', reason: 'cache-mismatch', firstCallId: 2, requestsIssued: 0})
  const allowed = replayCache.resolveReplayLookup(lookup, 2, 'allowed')
  assert.deepEqual(allowed, {kind: 'ai-required', firstCallId: 2, requestsIssued: 0})
})
