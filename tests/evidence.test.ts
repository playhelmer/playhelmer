import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { RunRecord, type EvidenceResult } from '../src/evidence.ts'

function value<T>(result: EvidenceResult<T>): T {
  if (!result.ok) throw Error(result.error.message)
  return result.value
}

async function root(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), 'playhelmer-runs-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

test('reads back ordered events and evidence references independently of Encore', async t => {
  const path = await root(t)
  const encore = join(path, 'replay')
  await mkdir(encore)
  const marker = join(encore, 'existing')
  await writeFile(marker, 'unchanged')
  const record = value(await RunRecord.create(path, 'one'))
  value(await RunRecord.create(path, 'two'))
  const start = value(await record.append({ kind: 'attempt-started', data: { attemptId: 'a' } }))
  const stop = { kind: 'stopped', data: { reason: 'timeout', evidence: start } }
  const finish = { kind: 'finished', data: { verdict: 'passed' } }
  for (const result of await Promise.all([record.append(stop), record.append(finish)])) value(result)
  assert.deepEqual(value(await RunRecord.read(path, 'one')).map(entry => entry.kind),
    ['attempt-started', 'stopped', 'finished'])
  assert.deepEqual(value(await RunRecord.read(path, 'one'))[1]?.data, stop.data)
  assert.deepEqual(value(await RunRecord.read(path, 'two')), [])
  assert.equal((await RunRecord.create(path, 'one')).ok, false)
  assert.equal((await RunRecord.create(path, '../escape')).ok, false)
  assert.equal(await readFile(marker, 'utf8'), 'unchanged')
})

test('returns a storage failure before the caller can authorize dispatch', async t => {
  const path = await root(t)
  const record = value(await RunRecord.create(path, 'failure'))
  value(await record.append({ kind: 'attempt-started' }))
  const dir = join(path, 'runs', 'failure')
  await mkdir(join(dir, '000000000002.json'))
  const result = await record.append({ kind: 'dispatching' })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.kind, 'write')
  await rm(join(dir, '000000000002.json'), { recursive: true })
  assert.deepEqual(value(await RunRecord.read(path, 'failure')).map(event => event.kind), ['attempt-started'])
})

test('keeps acknowledged events after a worker is killed and ignores an unfinished write', async t => {
  const path = await root(t)
  const entry = new URL('../src/evidence.ts', import.meta.url).href
  const source = `
    import { writeFileSync } from 'node:fs'
    import { join } from 'node:path'
    import { RunRecord } from ${JSON.stringify(entry)}
    const root = process.argv[1]
    const opened = await RunRecord.create(root, 'interrupted')
    if (!opened.ok) throw Error(opened.error.message)
    for (const kind of ['attempt-started', 'dispatching']) {
      const saved = await opened.value.append({ kind })
      if (!saved.ok) throw Error(saved.error.message)
    }
    writeFileSync(join(root, 'runs', 'interrupted', '.pending'), '{')
    process.kill(process.pid, 'SIGKILL')
  `
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', source, path], {
    encoding: 'utf8', timeout: 10000,
  })
  assert.equal(child.signal, 'SIGKILL', child.stderr)
  assert.deepEqual(value(await RunRecord.read(path, 'interrupted')).map(entry => entry.kind),
    ['attempt-started', 'dispatching'])
})

test('keeps the stop reason when an abnormal result has no attachment', async t => {
  const path = await root(t)
  const record = value(await RunRecord.create(path, 'abnormal'))
  const stop = value(await record.append({ kind: 'stopped', data: { reason: 'navigation-failed' } }))
  const missing = { kind: 'evidence-missing', data: { stop, reason: 'page-closed' } }
  const final = { kind: 'finished', data: { verdict: 'indeterminate', stop } }
  value(await record.append(missing))
  value(await record.append(final))
  const events = value(await RunRecord.read(path, 'abnormal'))
  assert.deepEqual(events, [
    { kind: 'stopped', data: { reason: 'navigation-failed' } }, missing, final,
  ])
})

test('rejects a gap in published event numbers', async t => {
  const path = await root(t)
  for (const missing of [1, 2]) {
    const runId = 'gap-' + missing
    const record = value(await RunRecord.create(path, runId))
    const refs = []
    for (const kind of ['attempt-started', 'dispatching', 'stopped']) {
      refs.push(value(await record.append({ kind })))
    }
    await rm(join(path, 'runs', runId, refs[missing - 1]!.file))
    assert.deepEqual(await RunRecord.read(path, runId), {
      ok: false, error: { kind: 'read', message: 'Missing run event in sequence' },
    })
  }
})

test('rejects invalid events before storage and refuses malformed persisted events', async t => {
  const path = await root(t)
  const record = value(await RunRecord.create(path, 'invalid'))
  assert.deepEqual(await record.append({kind:'  '}), {
    ok:false,error:{kind:'invalid',message:'Invalid event kind'},
  })
  const circular: {self?: unknown} = {}
  circular.self = circular
  assert.deepEqual(await record.append({kind:'not-json',data:circular as never}), {
    ok:false,error:{kind:'invalid',message:'Could not serialize event'},
  })
  assert.deepEqual(value(await RunRecord.read(path, 'invalid')), [], 'rejected inputs must not allocate event numbers')

  for (const [runId, body, message] of [
    ['invalid-json','{bad json','Could not read run events'],
    ['invalid-event','{"kind":" "}\n','Invalid stored event'],
  ] as const) {
    const opened = value(await RunRecord.create(path, runId))
    await writeFile(join(path, 'runs', runId, '000000000001.json'), body)
    assert.deepEqual(await RunRecord.read(path, runId), {ok:false,error:{kind:'read',message}})
    assert.equal(opened.runId, runId)
  }
})
