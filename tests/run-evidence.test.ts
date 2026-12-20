import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RunRecord, LogicalRunRecord } from '../src/evidence.ts'

test('logical evidence can be recovered and resolved to its physical event', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-evidence-'))
  try {
    const opened = await RunRecord.create(root, 'logical-test')
    assert.equal(opened.ok, true)
    if (!opened.ok) throw Error('record unavailable')
    const logical = new LogicalRunRecord(opened.value, root)
    const result = await logical.append({kind: 'observation', data: {value: 'one'}})
    assert.equal(result.ok, true)
    if (!result.ok) throw Error('append failed')
    assert.notEqual(result.value.file, '000000000001.json')
    assert.deepEqual(logical.resolve({runId: 'logical-test', id: result.value.file}), {runId: 'logical-test', file: '000000000001.json'})
    const recovered = await LogicalRunRecord.readIndex(root, 'logical-test')
    assert.equal(recovered.ok, true)
    if (!recovered.ok) throw Error('read failed')
    assert.equal(recovered.value.get(result.value.file), '000000000001.json')
    assert.equal(logical.resolve({runId: 'foreign', id: result.value.file}), undefined)
    assert.equal(await logical.verifyEvidence([{runId: 'logical-test', id: result.value.file}]), true)
    await rm(join(root, 'runs', 'logical-test', '000000000001.json'))
    assert.equal(await logical.verifyEvidence([{runId: 'logical-test', id: result.value.file}]), false)
  } finally { await rm(root, {recursive: true, force: true}) }
})

test('recovery rejects a duplicate logical ID and missing physical event', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-evidence-'))
  try {
    const opened = await RunRecord.create(root, 'duplicate-test')
    if (!opened.ok) throw Error('record unavailable')
    await opened.value.append({kind: 'one', data: {logicalId: 'duplicate'}})
    await opened.value.append({kind: 'two', data: {logicalId: 'duplicate'}})
    assert.equal((await LogicalRunRecord.readIndex(root, 'duplicate-test')).ok, false)
    await rm(join(root, 'runs', 'duplicate-test', '000000000001.json'))
    assert.equal((await LogicalRunRecord.readIndex(root, 'duplicate-test')).ok, false)
  } finally { await rm(root, {recursive: true, force: true}) }
})
