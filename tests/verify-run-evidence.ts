import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunResult } from '../src/domain.ts'
import { LogicalRunRecord, RunRecord } from '../src/evidence.ts'

const root = process.argv[2]
if (!root) throw Error('Pass the dedicated artifact root')
const runs = await readdir(join(root, 'runs'))
assert.equal(runs.length, 2)
const paths: string[][] = []
for (const runId of runs) {
  const read = await RunRecord.read(root, runId)
  const recovered = await LogicalRunRecord.readIndex(root, runId)
  if (!read.ok || !recovered.ok) throw Error('Cannot recover run evidence')
  const events = read.value.map(event => {
    const data = event.data as {logicalId: string; payload: Record<string, unknown>}
    assert.ok(recovered.value.has(data.logicalId))
    return {kind: event.kind, id: data.logicalId, data: data.payload}
  })
  const final = events.find(event => event.kind === 'run-result')
  assert.equal(typeof final?.data.result, 'string')
  const result = JSON.parse(final!.data.result as string) as RunResult
  assert.equal(result.verdict, 'passed')
  assert.equal(result.progress.runId, runId)
  const calls = events.filter(event => event.kind === 'call-start')
  assert.equal(calls.length, 3)
  const proposals = events.filter(event => event.kind === 'proposal' && event.data.allowed === true)
  const operations = events.filter(event => event.kind === 'operation-confirmed')
  assert.ok(proposals.length > 0)
  assert.equal(proposals.length, operations.length)
  for (const proposal of proposals) {
    const observation = events.find(event => event.id === proposal.data.observationEvidenceId)
    assert.equal(observation?.kind, 'observation')
    const source = calls[Number(proposal.data.callId) - 1]?.data.text
    assert.equal(typeof source, 'string')
    assert.ok((source as string).includes(String(proposal.data.quote)))
    assert.ok(operations.some(event => event.data.attemptId === proposal.data.attemptId
      && event.data.action === proposal.data.action))
  }
  for (const call of result.progress.calls) for (const step of call.steps) for (const operation of step.operations) {
    for (const ref of [...(operation.operation.observation ?? []), ...operation.evidence]) {
      assert.equal(ref.runId, runId)
      assert.ok(recovered.value.has(ref.id))
    }
  }
  paths.push(operations.filter(event => event.data.action === 'click').map(event => String(event.data.url)))
}
assert.notDeepEqual(paths[0], paths[1])
console.log(JSON.stringify({runs: runs.length, uniqueRoutes: paths.length, outcomes: 'passed', evidence: 'resolved'}))
