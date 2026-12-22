import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReplayCandidate } from '../src/replay.ts'
import type { PublicationBasis, ReplayPublicationScope } from '../src/replay-publisher.ts'
import { replayPublicationKey, ReplayPublisher } from '../src/replay-publisher.ts'
import { passingRun } from './fixtures/replay-run.ts'

const scope: ReplayPublicationScope = {tenant:'petclinic', project:'chromium', specPath:'examples/petclinic/owner-registration.spec.ts',
  testPath:['register and verify an owner'], environmentProfile:'local-h2-v1', formatVersion:1, targetVersion:'petclinic-v1'}
const key = replayPublicationKey(scope)
function basis(runId: string, candidateId: string, playwrightStatus: PublicationBasis['playwrightStatus'] = 'passed'): PublicationBasis {
  return {testId:'test-1', retry:0, playwrightStatus, expectedStatus:'passed', playhelmerVerdict:'passed', runId, candidateId,
    playhelmerEvidence:{runId, id:'000000000001.json'}}
}

test('publishes only a passing candidate and records provenance in active immutable revision', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-publish-'))
  try {
    const {result} = passingRun()
    const candidate = createReplayCandidate(result)
    assert.equal(candidate.ok, true)
    if (!candidate.ok) return
    await mkdir(join(root, 'runs', result.progress.runId), {recursive:true})
    const publisher = new ReplayPublisher(root)
    const published = await publisher.publish({key, scope, candidate:candidate.value, sourceResult:result, baseRevisionId:null,
      basis:basis(result.progress.runId, candidate.value.candidateId)})
    assert.equal(published.status, 'published')
    assert.equal(published.recordSaved, true)
    const active = await publisher.readActive(key)
    assert.equal(active?.sourceRunId, result.progress.runId)
    assert.equal(active?.candidateId, candidate.value.candidateId)
    assert.equal(active?.publicationBasis.playwrightStatus, 'passed')
  } finally { await rm(root, {recursive:true, force:true}) }
})

test('does not publish when Playwright final status or expected status is not passed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-publish-'))
  try {
    const {result} = passingRun()
    await mkdir(join(root, 'runs', result.progress.runId), {recursive:true})
    const candidate = createReplayCandidate(result)
    assert.equal(candidate.ok, true)
    if (!candidate.ok) return
    const publisher = new ReplayPublisher(root)
    for (const status of ['failed', 'timedOut', 'skipped', 'interrupted'] as const) {
      const outcome = await publisher.publish({key, scope, candidate:candidate.value, sourceResult:result, baseRevisionId:null,
        basis:basis(result.progress.runId, candidate.value.candidateId, status)})
      assert.equal(outcome.status, 'not-published')
    }
    const expectedFailure = {...basis(result.progress.runId, candidate.value.candidateId), expectedStatus:'failed' as const}
    assert.equal((await publisher.publish({key, scope, candidate:candidate.value, sourceResult:result, baseRevisionId:null, basis:expectedFailure})).status, 'not-published')
    assert.equal(await publisher.readActive(key), undefined)
    const publication = JSON.parse(await (await import('node:fs/promises')).readFile(join(root,'runs',result.progress.runId,'publication.json'),'utf8'))
    assert.equal(publication.status, 'not-published')
    assert.equal(publication.reason, 'ineligible-playwright-or-run-result')
  } finally { await rm(root, {recursive:true, force:true}) }
})

test('returns the existing publication result when the same run is processed again', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-publish-'))
  try {
    const {result} = passingRun()
    const candidate = createReplayCandidate(result)
    assert.equal(candidate.ok, true)
    if (!candidate.ok) return
    await mkdir(join(root, 'runs', result.progress.runId), {recursive:true})
    const publisher = new ReplayPublisher(root)
    const first = await publisher.publish({key, scope, candidate:candidate.value, sourceResult:result, baseRevisionId:null,
      basis:basis(result.progress.runId, candidate.value.candidateId)})
    assert.equal(first.status, 'published')
    const conflict = await publisher.publish({key, scope, candidate:candidate.value, sourceResult:result, baseRevisionId:null,
      basis:basis(result.progress.runId, candidate.value.candidateId)})
    assert.equal(conflict.status, 'published')
    assert.equal(conflict.reason, 'eligible-and-validated')
    assert.equal((await publisher.readActive(key))?.revisionId, first.revisionId)
  } finally { await rm(root, {recursive:true, force:true}) }
})


test('persists uncertain state after pointer switch when directory sync fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-publish-'))
  try {
    const {result} = passingRun()
    await mkdir(join(root, 'runs', result.progress.runId), {recursive:true})
    const candidate = createReplayCandidate(result)
    assert.equal(candidate.ok, true)
    if (!candidate.ok) return
    const publisher = new ReplayPublisher(root, {syncDirectory: async () => { throw new Error('injected directory sync failure') }})
    const outcome = await publisher.publish({key, scope, candidate:candidate.value, sourceResult:result, baseRevisionId:null,
      basis:basis(result.progress.runId, candidate.value.candidateId)})
    assert.equal(outcome.status, 'uncertain')
    assert.equal(outcome.recordSaved, true)
    assert.equal((await publisher.readActive(key))?.candidateId, candidate.value.candidateId)
    const publication = JSON.parse(await (await import('node:fs/promises')).readFile(join(root,'runs',result.progress.runId,'publication.json'),'utf8'))
    assert.equal(publication.status, 'uncertain')
    assert.equal(publication.reason, 'active-version-observed-but-durability-uncertain')
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('recovers a switched revision and allows a later run to publish from that base', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-publish-'))
  try {
    const {result:firstResult} = passingRun()
    await mkdir(join(root, 'runs', firstResult.progress.runId), {recursive:true})
    const firstCandidate = createReplayCandidate(firstResult)
    assert.equal(firstCandidate.ok, true)
    if (!firstCandidate.ok) return
    const publisher = new ReplayPublisher(root)
    const first = await publisher.publish({key, scope, candidate:firstCandidate.value, sourceResult:firstResult, baseRevisionId:null,
      basis:basis(firstResult.progress.runId, firstCandidate.value.candidateId)})
    assert.equal(first.status, 'published')
    await rm(join(root,'runs',firstResult.progress.runId,'publication.json'))
    const recovered = await publisher.publish({key, scope, candidate:firstCandidate.value, sourceResult:firstResult, baseRevisionId:null,
      basis:basis(firstResult.progress.runId, firstCandidate.value.candidateId)})
    assert.equal(recovered.status, 'published')
    assert.equal(recovered.revisionId, first.revisionId)

    const secondResult = JSON.parse(JSON.stringify(firstResult).replaceAll('run-1','run-2')) as typeof firstResult
    await mkdir(join(root, 'runs', secondResult.progress.runId), {recursive:true})
    const secondCandidate = createReplayCandidate(secondResult)
    assert.equal(secondCandidate.ok, true)
    if (!secondCandidate.ok || !first.revisionId) return
    const second = await publisher.publish({key, scope, candidate:secondCandidate.value, sourceResult:secondResult, baseRevisionId:first.revisionId,
      basis:basis(secondResult.progress.runId, secondCandidate.value.candidateId)})
    assert.equal(second.status, 'published')
    assert.notEqual(second.revisionId, first.revisionId)
    assert.equal((await publisher.readActive(key))?.sourceRunId, 'run-2')
    assert.equal((await publisher.readRevision(key, first.revisionId)).revisionId, first.revisionId)
    await assert.rejects(publisher.readRevision(key, 'f'.repeat(64)))
  } finally { await rm(root,{recursive:true,force:true}) }
})


test('leaves the active version published and records result failure after pointer switch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-publish-'))
  try {
    const {result} = passingRun()
    await mkdir(join(root, 'runs', result.progress.runId), {recursive:true})
    const candidate = createReplayCandidate(result)
    assert.equal(candidate.ok, true)
    if (!candidate.ok) return
    const publisher = new ReplayPublisher(root, {writePublicationRecord: async (path, value) => {
      if (path.endsWith('/publication.json')) throw new Error('injected result record failure')
      const {writeFile} = await import('node:fs/promises')
      await writeFile(path, JSON.stringify(value), {flag:'wx', mode:0o600})
    }})
    const outcome = await publisher.publish({key, scope, candidate:candidate.value, sourceResult:result, baseRevisionId:null,
      basis:basis(result.progress.runId, candidate.value.candidateId)})
    assert.equal(outcome.status, 'published')
    assert.equal(outcome.recordSaved, false)
    const active = await publisher.readActive(key)
    assert.equal(active?.candidateId, candidate.value.candidateId)
    assert.equal(active?.sourceRunId, result.progress.runId)
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('rejects an altered candidate and preserves the existing active revision', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-publish-'))
  try {
    const {result:firstResult} = passingRun()
    await mkdir(join(root, 'runs', firstResult.progress.runId), {recursive:true})
    const firstCandidate = createReplayCandidate(firstResult)
    assert.equal(firstCandidate.ok, true)
    if (!firstCandidate.ok) return
    const publisher = new ReplayPublisher(root)
    const first = await publisher.publish({key, scope, candidate:firstCandidate.value, sourceResult:firstResult, baseRevisionId:null,
      basis:basis(firstResult.progress.runId, firstCandidate.value.candidateId)})
    assert.equal(first.status, 'published')
    const nextResult = JSON.parse(JSON.stringify(firstResult).replaceAll('run-1','run-3')) as typeof firstResult
    await mkdir(join(root, 'runs', nextResult.progress.runId), {recursive:true})
    const nextCandidate = createReplayCandidate(nextResult)
    assert.equal(nextCandidate.ok, true)
    if (!nextCandidate.ok) return
    const altered = {...nextCandidate.value, code: nextCandidate.value.code + '\nthrow new Error("tampered");'}
    const rejected = await publisher.publish({key, scope, candidate:altered, sourceResult:nextResult, baseRevisionId:first.revisionId ?? null,
      basis:basis(nextResult.progress.runId, nextCandidate.value.candidateId)})
    assert.equal(rejected.status, 'not-published')
    assert.equal(rejected.reason, 'candidate-not-structurally-valid')
    assert.equal((await publisher.readActive(key))?.revisionId, first.revisionId)
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('lock contention preserves the current active version and records no publication', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-publish-'))
  try {
    const {result} = passingRun()
    await mkdir(join(root, 'runs', result.progress.runId), {recursive:true})
    await mkdir(join(root,'replay',key,'.publish-lock'), {recursive:true})
    const candidate = createReplayCandidate(result)
    assert.equal(candidate.ok, true)
    if (!candidate.ok) return
    const outcome = await new ReplayPublisher(root).publish({key, scope, candidate:candidate.value, sourceResult:result, baseRevisionId:null,
      basis:basis(result.progress.runId, candidate.value.candidateId)})
    assert.equal(outcome.status, 'not-published')
    assert.equal(await new ReplayPublisher(root).readActive(key), undefined)
    const record = JSON.parse(await (await import('node:fs/promises')).readFile(join(root,'runs',result.progress.runId,'publication.json'),'utf8'))
    assert.equal(record.status, 'not-published')
    await rm(join(root,'replay',key,'.publish-lock'), {recursive:true, force:true})
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('rejects a stale base revision for a different run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-publish-'))
  try {
    const {result:firstResult} = passingRun()
    await mkdir(join(root, 'runs', firstResult.progress.runId), {recursive:true})
    const firstCandidate = createReplayCandidate(firstResult)
    assert.equal(firstCandidate.ok, true)
    if (!firstCandidate.ok) return
    const publisher = new ReplayPublisher(root)
    const first = await publisher.publish({key, scope, candidate:firstCandidate.value, sourceResult:firstResult, baseRevisionId:null,
      basis:basis(firstResult.progress.runId, firstCandidate.value.candidateId)})
    assert.equal(first.status, 'published')
    const nextResult = JSON.parse(JSON.stringify(firstResult).replaceAll('run-1','run-4')) as typeof firstResult
    await mkdir(join(root, 'runs', nextResult.progress.runId), {recursive:true})
    const nextCandidate = createReplayCandidate(nextResult)
    assert.equal(nextCandidate.ok, true)
    if (!nextCandidate.ok) return
    const stale = await publisher.publish({key, scope, candidate:nextCandidate.value, sourceResult:nextResult, baseRevisionId:null,
      basis:basis(nextResult.progress.runId, nextCandidate.value.candidateId)})
    assert.equal(stale.status, 'not-published')
    assert.equal(stale.reason, 'base-version-conflict')
    assert.equal((await publisher.readActive(key))?.revisionId, first.revisionId)
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('blocks publication when active.json points to a missing revision and preserves the pointer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-publish-'))
  try {
    const {result:firstResult} = passingRun()
    await mkdir(join(root, 'runs', firstResult.progress.runId), {recursive:true})
    const firstCandidate = createReplayCandidate(firstResult)
    assert.equal(firstCandidate.ok, true)
    if (!firstCandidate.ok) return
    const publisher = new ReplayPublisher(root)
    const first = await publisher.publish({key, scope, candidate:firstCandidate.value, sourceResult:firstResult, baseRevisionId:null,
      basis:basis(firstResult.progress.runId, firstCandidate.value.candidateId)})
    assert.equal(first.status, 'published')
    assert.ok(first.revisionId)
    const activePath = join(root, 'replay', key, 'active.json')
    const pointerBefore = await (await import('node:fs/promises')).readFile(activePath, 'utf8')
    await unlink(join(root, 'replay', key, 'revisions', `${first.revisionId}.json`))

    const nextResult = JSON.parse(JSON.stringify(firstResult).replaceAll('run-1','run-dangling-active')) as typeof firstResult
    await mkdir(join(root, 'runs', nextResult.progress.runId), {recursive:true})
    const nextCandidate = createReplayCandidate(nextResult)
    assert.equal(nextCandidate.ok, true)
    if (!nextCandidate.ok) return
    const rejected = await publisher.publish({key, scope, candidate:nextCandidate.value, sourceResult:nextResult, baseRevisionId:null,
      basis:basis(nextResult.progress.runId, nextCandidate.value.candidateId)})
    assert.equal(rejected.status, 'not-published')
    assert.equal(rejected.reason, 'active-version-unreadable')
    assert.equal(await (await import('node:fs/promises')).readFile(activePath, 'utf8'), pointerBefore)
    await assert.rejects(() => publisher.readActive(key))
    const record = JSON.parse(await (await import('node:fs/promises')).readFile(join(root,'runs',nextResult.progress.runId,'publication.json'),'utf8'))
    assert.equal(record.status, 'not-published')
  } finally { await rm(root,{recursive:true,force:true}) }
})
