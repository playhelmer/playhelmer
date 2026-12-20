import assert from 'node:assert/strict'
import test from 'node:test'
import { RunExecution } from '../src/execution.ts'
import { withEnvironmentGuard } from '../src/fixture.ts'
import type { ExecutionTarget } from '../src/domain.ts'

function libraryTarget(stopAtPrepare = false): ExecutionTarget {
  return {
    prepareCall: source => stopAtPrepare
      ? {ok: false, error: {code: 'library-unavailable', reason: 'Library target stopped'}}
      : {ok: true, value: {
          instructions: [{kind: 'action', span: {start: 0, end: source.text.length}, quote: source.text, stepIds: ['inspect']}],
          steps: [{id: 'inspect', postconditions: ['read'], expectations: []}],
        }},
    nextOperation: step => ({ok: true, value: step.operations.length ? null : {id: 'read', effect: 'read'}}),
    execute: () => ({state: 'confirmed', evidence: [{runId: 'library-run', id: 'read'}], postconditions: ['read']}),
    checkCoverage: () => ({status: 'complete'}),
  }
}

test('fixture accepts a replaceable target and delegates its coverage result', async () => {
  const target = withEnvironmentGuard(libraryTarget(), () => undefined)
  const run = new RunExecution('library-run', target)
  await run.act('Read the library receipt')
  assert.equal((await run.finish()).verdict, 'passed')
})

test('fixture environment guard overrides coverage and generic target stops remain inconclusive', async () => {
  const guarded = withEnvironmentGuard(libraryTarget(), () => 'environment boundary failed')
  const coveredRun = new RunExecution('library-run', guarded)
  await coveredRun.act('Read the library receipt')
  assert.equal((await coveredRun.finish()).verdict, 'inconclusive')

  const stoppedRun = new RunExecution('library-run', withEnvironmentGuard(libraryTarget(true), () => undefined))
  await assert.rejects(stoppedRun.act('Read the library receipt'))
  assert.equal((await stoppedRun.finish()).verdict, 'inconclusive')
})

