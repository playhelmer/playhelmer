import test from 'node:test'
import assert from 'node:assert/strict'
import { RunAgent } from '../src/agent.ts'
import type { ExecutionTarget } from '../src/domain.ts'

test('a failed final record does not report a passing run', async () => {
  const target: ExecutionTarget = {
    prepareCall: source => ({ok: true, value: {instructions: [{kind: 'action', quote: source.text, span: {start: 0, end: source.text.length}, stepIds: ['x']}], steps: [{id: 'x', postconditions: [], expectations: []}]}}),
    nextOperation: step => ({ok: true, value: step.operations.length ? null : {id: 'read', effect: 'read'}}),
    execute: () => ({state: 'confirmed', evidence: [{runId: 'run', id: 'present'}]}),
    checkCoverage: () => ({status: 'complete'}),
  }
  const agent = new RunAgent('run', target, {append: async () => ({ok: false, error: {kind: 'write', message: 'failed'}}), verifyEvidence: async () => true}, 100)
  await agent.act('確認').catch(() => undefined)
  assert.equal((await agent.finish()).verdict, 'inconclusive')
})

test('a stalled record cannot hold the run open beyond its deadline', async () => {
  const target: ExecutionTarget = {
    prepareCall: () => new Promise(() => {}),
    nextOperation: () => ({ok: true, value: null}),
    execute: () => { throw Error('not reached') },
    checkCoverage: () => ({status: 'incomplete', gaps: [{requirementId: 'pending', reason: 'pending'}]}),
  }
  const agent = new RunAgent('run', target, {append: () => new Promise(() => {}), verifyEvidence: async () => true}, 20, 0)
  await assert.rejects(agent.act('確認'))
  assert.equal((await agent.finish()).verdict, 'inconclusive')
})

test('a stalled target triggers deadline cancellation and never starts later operations', async () => {
  let stopped = false
  let operations = 0
  const target: ExecutionTarget = {
    prepareCall: () => new Promise(() => {}),
    nextOperation: () => { operations++; return {ok: true, value: null} },
    execute: () => { throw Error('not reached') },
    checkCoverage: () => ({status: 'incomplete', gaps: [{requirementId: 'pending', reason: 'pending'}]}),
  }
  const record = {append: async () => ({ok: true as const, value: {runId: 'run', file: 'event'}}), verifyEvidence: async () => true}
  const agent = new RunAgent('run', target, record, 20, 20, () => { stopped = true })
  await assert.rejects(agent.act('確認'))
  assert.equal(stopped, true)
  assert.equal((await agent.finish()).verdict, 'inconclusive')
  assert.equal(operations, 0)
})

test('a missing physical evidence reference makes an otherwise complete run inconclusive', async () => {
  const target: ExecutionTarget = {
    prepareCall: source => ({ok: true, value: {instructions: [{kind: 'action', quote: source.text, span: {start: 0, end: source.text.length}, stepIds: ['x']}], steps: [{id: 'x', postconditions: [], expectations: []}]}}),
    nextOperation: step => ({ok: true, value: step.operations.length ? null : {id: 'read', effect: 'read'}}),
    execute: () => ({state: 'confirmed', evidence: [{runId: 'run', id: 'missing'}]}),
    checkCoverage: () => ({status: 'complete'}),
  }
  const saved: string[] = []
  const agent = new RunAgent('run', target, {
    append: async event => { saved.push(event.kind); return {ok: true, value: {runId: 'run', file: 'file'}} },
    verifyEvidence: async refs => !refs.some(ref => ref.id === 'missing'),
  }, 1000)
  await agent.act('確認')
  const result = await agent.finish()
  assert.equal(result.verdict, 'inconclusive')
  assert.equal(result.progress.stop?.code, 'evidence-error')
  assert.ok(saved.includes('run-result'))
})

test('overlapping calls stop before target operations start', async () => {
  let release!: () => void
  let starts = 0
  const waiting = new Promise<void>(resolve => { release = resolve })
  const target: ExecutionTarget = {
    prepareCall: () => { starts++; throw Error('must not start') },
    nextOperation: () => ({ok: true, value: null}),
    execute: () => { throw Error('must not execute') },
    checkCoverage: () => ({status: 'incomplete', gaps: [{requirementId: 'pending', reason: 'pending'}]}),
  }
  const agent = new RunAgent('run', target, {
    append: async () => { await waiting; return {ok: true, value: {runId: 'run', file: 'event'}} },
    verifyEvidence: async () => true,
  }, 1000, 100)
  const first = agent.act('初回')
  await assert.rejects(agent.act('並行'))
  release()
  await assert.rejects(first)
  assert.equal(starts, 0)
  assert.equal((await agent.finish()).verdict, 'inconclusive')
})

test('cleanup failure closes the target and makes the verdict inconclusive', async () => {
  let closed = false
  const target: ExecutionTarget = {
    prepareCall: source => ({ok: true, value: {instructions: [{kind: 'action', quote: source.text, span: {start: 0, end: source.text.length}, stepIds: ['x']}], steps: [{id: 'x', postconditions: [], expectations: []}]}}),
    nextOperation: step => ({ok: true, value: step.operations.length ? null : {id: 'read', effect: 'read'}}),
    execute: () => ({state: 'confirmed', evidence: [{runId: 'run', id: 'present'}]}),
    checkCoverage: () => ({status: 'complete'}),
  }
  const record = {append: async () => ({ok: true as const, value: {runId: 'run', file: 'event'}}), verifyEvidence: async () => true}
  const agent = new RunAgent('run', target, record, 1000, 100, () => { closed = true }, async () => { throw Error('close failed') })
  await agent.act('確認')
  const result = await agent.finish()
  assert.equal(result.verdict, 'inconclusive')
  assert.equal(result.progress.stop?.code, 'target-stop')
  assert.equal(closed, true)
})

test('a result published before storage failure is not acknowledged as the final result', async () => {
  const target: ExecutionTarget = {
    prepareCall: source => ({ok: true, value: {instructions: [{kind: 'action', quote: source.text, span: {start: 0, end: source.text.length}, stepIds: ['x']}], steps: [{id: 'x', postconditions: [], expectations: []}]}}),
    nextOperation: step => ({ok: true, value: step.operations.length ? null : {id: 'read', effect: 'read'}}),
    execute: () => ({state: 'confirmed', evidence: [{runId: 'run', id: 'present'}]}),
    checkCoverage: () => ({status: 'complete'}),
  }
  const visible: string[] = []
  const record = {append: async (event: {kind: string}) => {
    visible.push(event.kind)
    return event.kind === 'run-result' ? {ok: false as const, error: {kind: 'write' as const, message: 'sync failed'}}
      : {ok: true as const, value: {runId: 'run', file: 'event'}}
  }, verifyEvidence: async () => true}
  const agent = new RunAgent('run', target, record, 1000)
  await agent.act('確認')
  assert.equal((await agent.finish()).verdict, 'inconclusive')
  assert.ok(visible.includes('run-result'))
  assert.equal(agent.resultEvidence, undefined)
})

test('a run that ends after its scenario deadline cannot pass', async () => {
  const target: ExecutionTarget = {
    prepareCall: source => ({ok: true, value: {instructions: [{kind: 'action', quote: source.text, span: {start: 0, end: source.text.length}, stepIds: ['x']}], steps: [{id: 'x', postconditions: [], expectations: []}]}}),
    nextOperation: step => ({ok: true, value: step.operations.length ? null : {id: 'read', effect: 'read'}}),
    execute: () => ({state: 'confirmed', evidence: [{runId: 'run', id: 'present'}]}),
    checkCoverage: () => ({status: 'complete'}),
  }
  let closed = false
  const record = {append: async () => ({ok: true as const, value: {runId: 'run', file: 'event'}}), verifyEvidence: async () => true}
  const agent = new RunAgent('run', target, record, 40, 100, () => { closed = true })
  await agent.act('確認')
  await new Promise(resolve => setTimeout(resolve, 60))
  const result = await agent.finish()
  assert.equal(result.verdict, 'inconclusive')
  assert.equal(result.progress.stop?.code, 'deadline')
  assert.equal(closed, true)
})
