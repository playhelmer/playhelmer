import type { RunResult } from '../../src/domain.ts'

export function passingRun(): { result: RunResult } {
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
        { operation: { id: 'fill-op', effect: 'read', observation: evidence('obs2'), replay: { kind: 'fill', locator: { role: 'textbox', name: 'Name' }, inputRef: { callId: 1, inputId: 'name' } } }, attemptId: 2, startedAt: 2, state: 'confirmed', evidence: evidence('op2') },
      ], postconditions: [{ id: 'opened', evidence: evidence('post') }], expectations: [] }] },
      { source: assertion, state: 'completed', contract: contract2, steps: [{ id: 'name', state: 'verified', operations: [
        { operation: { id: 'check-op', effect: 'read', observation: evidence('obs3'), replay: { kind: 'expect-text', locator: { role: 'textbox', name: 'Name' }, expectationId: 'name', expected: 'Mira' } }, attemptId: 3, startedAt: 3, state: 'confirmed', evidence: evidence('op3') },
      ], postconditions: [], expectations: [{ id: 'name', evidence: evidence('assert') }] }] },
    ] },
  }
  return { result }
}
