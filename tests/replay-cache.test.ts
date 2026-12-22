import test from 'node:test'
import assert from 'node:assert/strict'
import { createReplayCandidate } from '../src/replay.ts'
import { passingRun } from './fixtures/replay-run.ts'
import { canReuseOperation, createReplayKey, planReplayCalls, planReplayOperations, ReplayReuseWindow, replayTestPath, resolveReplayLookup, type ReplayCallFingerprint, type ReplayOperationFingerprint, type ReplayScope } from '../src/replay-cache.ts'
import { closeReplaySuffixForStep } from '../src/petclinic/target.ts'

const scope: ReplayScope = {
  tenant: 'clinic-demo', project: 'chromium', specPath: 'examples/petclinic/owner.spec.ts',
  testPath: ['owners', 'register and verify'], environmentProfile: 'local-h2-v1',
  formatVersion: 1, targetVersion: 'petclinic-v1',
}
const calls: ReplayCallFingerprint[] = [
  {id: 1, kind: 'act', text: 'Register\r\nMira', contractVersion: 'target-v1', priorContracts: [], inputRefs: []},
  {id: 2, kind: 'assert', text: 'Name is Mira', contractVersion: 'target-v1', priorContracts: ['c1'], inputRefs: [{callId: 1, inputId: 'name'}]},
]

test('replay key includes test identity and compatibility scope', () => {
  assert.equal(createReplayKey(scope), createReplayKey({...scope, specPath: 'examples\\petclinic\\owner.spec.ts'}))
  assert.notEqual(createReplayKey(scope), createReplayKey({...scope, project: 'firefox'}))
  assert.notEqual(createReplayKey(scope), createReplayKey({...scope, testPath: ['register and verify']}))
  assert.notEqual(createReplayKey(scope), createReplayKey({...scope, environmentProfile: 'different-h2'}))
})

test('Playwright title path omits empty roots and the spec file title', () => {
  assert.deepEqual(replayTestPath(['', 'examples/petclinic/owner.spec.ts', 'direct navigation', 'register owner'],
    'examples/petclinic/owner.spec.ts'), ['direct navigation', 'register owner'])
  const repeatedFileTitle = replayTestPath(['', 'owners', 'examples/petclinic/owner.spec.ts', 'register owner'],
    'examples/petclinic/owner.spec.ts')
  assert.deepEqual(repeatedFileTitle, ['owners', 'examples/petclinic/owner.spec.ts', 'register owner'])
  assert.notEqual(createReplayKey({...scope, testPath: ['owners', 'examples/petclinic/owner.spec.ts', 'register owner']}),
    createReplayKey({...scope, testPath: ['owners', 'register owner']}))
})

test('call text and test identity preserve normalization distinctions visible to Playwright', () => {
  const composed = 'Caf\u00e9'
  const decomposed = 'Cafe\u0301'
  assert.notEqual(createReplayKey({...scope, testPath: [composed]}), createReplayKey({...scope, testPath: [decomposed]}))
  assert.notEqual(createReplayKey({...scope, specPath: `examples/${composed}.spec.ts`}),
    createReplayKey({...scope, specPath: `examples/${decomposed}.spec.ts`}))
  const newlineEquivalent = [{...calls[0]!, text: calls[0]!.text.replace(/\r\n/g, '\n')}, calls[1]!]
  assert.deepEqual(planReplayCalls(calls, newlineEquivalent), {kind: 'match', reusablePrefix: 2})
  assert.deepEqual(planReplayCalls([{...calls[0]!, text: composed}], [{...calls[0]!, text: decomposed}]),
    {kind: 'diverged', reusablePrefix: 0, firstDifference: 0, reason: 'call-changed'})
})

test('call diff invalidates from first changed call and detects a deleted tail', () => {
  assert.deepEqual(planReplayCalls(calls, calls), {kind: 'match', reusablePrefix: 2})
  const changed = [{...calls[0]!, text: 'Register\nMira Ellis'}, calls[1]!]
  assert.deepEqual(planReplayCalls(calls, changed), {kind: 'diverged', reusablePrefix: 0, firstDifference: 0, reason: 'call-changed'})
  assert.deepEqual(planReplayCalls(calls, calls.slice(0, 1)), {kind: 'diverged', reusablePrefix: 1, firstDifference: 1, reason: 'call-deleted'})
  assert.deepEqual(planReplayCalls(calls, [...calls, {...calls[1]!, id: 3, kind: 'act'}]),
    {kind: 'diverged', reusablePrefix: 2, firstDifference: 2, reason: 'call-added'})
})

test('reorder, call kind, contract and input reference changes invalidate the dependent suffix', () => {
  assert.deepEqual(planReplayCalls(calls, [{...calls[0]!, text: calls[1]!.text, kind: calls[1]!.kind}, {...calls[1]!, text: calls[0]!.text, kind: calls[0]!.kind}]),
    {kind: 'diverged', reusablePrefix: 0, firstDifference: 0, reason: 'call-changed'})
  assert.deepEqual(planReplayCalls(calls, [calls[0]!, {...calls[1]!, kind: 'act'}]),
    {kind: 'diverged', reusablePrefix: 1, firstDifference: 1, reason: 'call-changed'})
  assert.deepEqual(planReplayCalls(calls, [calls[0]!, {...calls[1]!, contractVersion: 'target-v2'}]),
    {kind: 'diverged', reusablePrefix: 1, firstDifference: 1, reason: 'call-changed'})
  assert.deepEqual(planReplayCalls(calls, [calls[0]!, {...calls[1]!, inputRefs: []}]),
    {kind: 'diverged', reusablePrefix: 1, firstDifference: 1, reason: 'call-changed'})
})


test('operation diff finds the first changed operation and tail deletion', () => {
  const operations: ReplayOperationFingerprint[] = [
    {callId: 1, stepId: 'register', operationId: 'open', attemptId: 1, kind: 'click', body: {text: 'Open'}, contract: {version: 1}, inputRefs: []},
    {callId: 1, stepId: 'register', operationId: 'submit', attemptId: 2, kind: 'click', body: {text: 'Save'}, contract: {version: 1}, inputRefs: [{callId: 1, inputId: 'name'}]},
  ]
  assert.deepEqual(planReplayOperations(operations, operations), {kind: 'match', reusablePrefix: 2})
  assert.deepEqual(planReplayOperations(operations, [operations[0]!, {...operations[1]!, body: {text: 'Other'}}]),
    {kind: 'diverged', reusablePrefix: 1, firstDifference: 1, reason: 'operation-changed'})
  assert.deepEqual(planReplayOperations(operations, operations.slice(0, 1)),
    {kind: 'diverged', reusablePrefix: 1, firstDifference: 1, reason: 'operation-deleted'})
})

test('operation divergence monotonically invalidates the Encore call suffix', () => {
  const saved: ReplayOperationFingerprint[] = [
    {callId: 3, stepId: 'details', operationId: 'city', attemptId: 3, kind: 'expect-text', body: {expected: 'Sampletown'}, contract: {v: 1}, inputRefs: []},
  ]
  const changed = [{...saved[0]!, body: {expected: 'Newtown'}}]
  assert.equal(planReplayOperations(saved, changed).kind, 'diverged')
  const window = new ReplayReuseWindow(5)
  assert.equal(window.canReuseCall(5), true)
  // An operation difference in call 3 must prevent a later unchanged call 4
  // from reopening its saved contract or operation suffix.
  window.invalidateFrom(3)
  assert.equal(window.limit, 2)
  assert.equal(window.canReuseCall(2), true)
  assert.equal(window.canReuseCall(3), false)
  assert.equal(window.canReuseCall(4), false)
  window.invalidateFrom(5)
  assert.equal(window.limit, 2, 'later divergences cannot move the cutoff forward')
})

test('target step completion detects appended and deleted operations and closes later call reuse', () => {
  const reuseWindow = new ReplayReuseWindow(4)
  const added = closeReplaySuffixForStep(reuseWindow, 3, 2, 2, false)
  assert.equal(added, 'operation-added', 'the saved operation list is exhausted while the step remains incomplete')
  assert.equal(reuseWindow.canReuseCall(4), false)
  assert.equal(closeReplaySuffixForStep(reuseWindow, 4, 1, 1, true), undefined)

  const deletedWindow = new ReplayReuseWindow(4)
  const deleted = closeReplaySuffixForStep(deletedWindow, 3, 3, 2, true)
  assert.equal(deleted, 'operation-deleted', 'the step completed with a saved operation still unused')
  assert.equal(deletedWindow.canReuseCall(4), false)
  assert.equal(closeReplaySuffixForStep(deletedWindow, 3, 2, 2, true), undefined, 'matching saved operations may complete the step')
})

test('operation reuse requires current-run evidence and verified current preconditions', () => {
  const requiredEvidence = [{runId: 'new-run', id: 'registered'}]
  const currentEvidence = new Set(['registered'])
  assert.equal(canReuseOperation({runId: 'new-run', requiredEvidence, currentEvidence, preconditionsVerified: true}), true)
  assert.equal(canReuseOperation({runId: 'new-run', requiredEvidence: [{runId: 'old-run', id: 'registered'}], currentEvidence, preconditionsVerified: true}), false)
  assert.equal(canReuseOperation({runId: 'new-run', requiredEvidence, currentEvidence, preconditionsVerified: false}), false)
  assert.equal(canReuseOperation({runId: 'new-run', requiredEvidence: [{runId: 'new-run', id: 'missing'}], currentEvidence, preconditionsVerified: true}), false)
})

test('a complete matching Encore is selected for replay without requiring AI', () => {
  const created = createReplayCandidate(passingRun().result)
  assert.equal(created.ok, true)
  if (!created.ok) return
  const lookup = {kind:'hit' as const, candidate:created.value, reusablePrefix:2}
  assert.deepEqual(resolveReplayLookup(lookup, 2, 'disabled'), {kind:'replay',requestsIssued:0})
  assert.deepEqual(resolveReplayLookup(lookup, 2, 'allowed'), {kind:'replay',requestsIssued:0})
})
