import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunResult } from '../src/domain.ts'
import { RunRecord } from '../src/evidence.ts'

const [root, mode] = process.argv.slice(2)
if (!root || !mode) throw Error('Expected artifact root and failure case')
const report = JSON.parse(await readFile(join(root, 'report.json'), 'utf8')) as {
  suites: Array<{suites: Array<{specs: Array<{tests: Array<{results: Array<{
    status: string
    attachments: Array<{name: string; body?: string}>
    annotations: Array<{type: string; description?: string}>
  }>}>}>}>}>
}
const results = report.suites.flatMap(suite => suite.suites.flatMap(child => child.specs.flatMap(spec => spec.tests.flatMap(test => test.results))))
assert.equal(results.length, 1)
assert.equal(results[0]?.status, 'failed')
const attachment = results[0]?.attachments.find(item => item.name === 'playhelmer-result')
assert.ok(attachment?.body)
const attached = JSON.parse(Buffer.from(attachment.body, 'base64').toString()) as {result: RunResult; evidence?: {runId: string; id: string}}
const result = attached.result
assert.equal(result.verdict, mode === 'mismatch' || mode === 'swap-detail-values' ? 'failed' : 'inconclusive')
if (mode === 'mismatch') assert.equal(result.progress.mismatch?.expectationId, 'city')
if (mode === 'swap-detail-values') assert.equal(result.progress.mismatch?.expectationId, 'address')
if (mode === 'missing') assert.equal(result.coverage?.status, 'incomplete')
if (mode === 'environment') {
  assert.equal(result.coverage?.status, 'incomplete')
  if (result.coverage?.status === 'incomplete') assert.ok(result.coverage.gaps.some(gap => gap.requirementId === 'environment'))
}
if (mode === 'deadline') assert.equal(result.progress.stop?.code, 'deadline')
if (mode === 'observe-delay') {
  assert.equal(result.progress.stop?.code, 'deadline')
  assert.equal(results[0]?.annotations.find(item => item.type === 'controlled-model-proposals')?.description, '0')
}
const runs = await readdir(join(root, 'runs'))
if (mode === 'record-failure') {
  assert.equal(runs.length, 0)
  assert.equal(attached.evidence, undefined)
} else {
  if (mode === 'deadline') assert.equal(attached.evidence, undefined)
  else assert.equal(attached.evidence?.runId, result.progress.runId)
  assert.deepEqual(runs, [result.progress.runId])
  const stored = await RunRecord.read(root, result.progress.runId)
  assert.ok(stored.ok)
  if (stored.ok) assert.ok(stored.value.some(event => event.kind === (mode === 'deadline' ? 'run-stop' : 'run-result')))
}
console.log(JSON.stringify({mode, verdict: result.verdict, attached: true}))
