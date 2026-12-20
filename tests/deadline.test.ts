import test from 'node:test'
import assert from 'node:assert/strict'
import { RunExecution } from '../src/execution.ts'
import type { ExecutionTarget } from '../src/domain.ts'

test('finish returns an interruption within its deadline when a target never settles', async () => {
  const target: ExecutionTarget = {
    prepareCall: () => new Promise(() => {}),
    nextOperation: () => ({ok: true, value: null}),
    execute: () => { throw Error('not reached') },
    checkCoverage: () => ({status: 'incomplete', gaps: [{requirementId: 'pending', reason: 'pending'}]}),
  }
  const run = new RunExecution('deadline', target)
  void run.act('指示').catch(() => undefined)
  await new Promise<void>(resolve => setImmediate(resolve))
  const result = await run.finish(20)
  assert.equal(result.verdict, 'inconclusive')
  assert.equal(result.progress.stop?.code, 'interrupted')
  await assert.rejects(run.act('後続'))
})
