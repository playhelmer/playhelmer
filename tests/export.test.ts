import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReplayCandidate } from '../src/replay.ts'
import { exportVerifiedEncore } from '../src/export.ts'
import { exportPetclinicEncore } from '../src/petclinic/export.ts'
import type { ReplayPublicationScope } from '../src/replay-publisher.ts'
import { passingRun } from './fixtures/replay-run.ts'

function eligibleRevision() {
  const {result} = passingRun()
  const candidate = createReplayCandidate(result)
  assert.equal(candidate.ok, true)
  if (!candidate.ok) throw Error(JSON.stringify(candidate))
  const scope: ReplayPublicationScope = {tenant:'clinic-demo',project:'chromium',specPath:'owner.spec.ts',testPath:['owners'],
    environmentProfile:'local-h2-v1',formatVersion:1,targetVersion:'petclinic-v1'}
  const evidence = result.progress.calls[0]!.steps[0]!.operations[0]!.evidence[0]!
  return {formatVersion: 1 as const, key:'export-test-key', revisionId: 'a'.repeat(64), baseRevisionId:null,
    sourceRunId: result.progress.runId, publicationBasis:{testId:'owner-test',retry:0,playwrightStatus:'passed' as const,
      expectedStatus:'passed' as const,playhelmerVerdict:'passed' as const,runId:result.progress.runId,
      candidateId:candidate.value.candidateId,playhelmerEvidence:evidence}, scope,
    candidateId: candidate.value.candidateId, candidate: candidate.value, sourceResult: result}
}

test('export requires the exact selected validated Encore and writes a standalone immutable file set', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-export-'))
  const destination = join(root, 'export')
  const revision = eligibleRevision()
  try {
    await assert.rejects(exportVerifiedEncore({revision, expectedRevisionId: 'b'.repeat(64), destination,
      files: [{path: 'test.spec.ts', content: 'first'}]}), /does not match/)
    await assert.rejects(exportVerifiedEncore({revision, expectedRevisionId: revision.revisionId, destination,
      files: [{path: '../outside', content: 'unsafe'}]}), /invalid or duplicate/)
    await exportVerifiedEncore({revision, expectedRevisionId: revision.revisionId, destination,
      files: [{path: 'test.spec.ts', content: 'first'}, {path: 'nested/readme.md', content: 'source text'}]})
    assert.equal(await readFile(join(destination, 'test.spec.ts'), 'utf8'), 'first')
    assert.equal(await readFile(join(destination, 'nested/readme.md'), 'utf8'), 'source text')
    await assert.rejects(exportVerifiedEncore({revision, expectedRevisionId: revision.revisionId, destination,
      files: [{path: 'test.spec.ts', content: 'changed'}]}), /explicit replacement/)
    assert.equal(await readFile(join(destination, 'test.spec.ts'), 'utf8'), 'first')
    await exportVerifiedEncore({revision, expectedRevisionId: revision.revisionId, destination, replace: true,
      files: [{path: 'test.spec.ts', content: 'second'}]})
    assert.equal(await readFile(join(destination, 'test.spec.ts'), 'utf8'), 'second')
  } finally { await rm(root, {recursive: true, force: true}) }
})

test('export refuses a revision whose structural source candidate has been altered', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-export-invalid-'))
  const revision = eligibleRevision()
  try {
    const altered = {...revision, candidate: {...revision.candidate, code: revision.candidate.code + 'process.exit(1)\n'}}
    await assert.rejects(exportVerifiedEncore({revision: altered, expectedRevisionId: altered.revisionId,
      destination: join(root, 'export'), files: [{path: 'test.spec.ts', content: 'test'}]}), /structural validation/)
  } finally { await rm(root, {recursive: true, force: true}) }
})

test('Petclinic export rejects an Encore that does not preserve the required owner inputs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-petclinic-export-invalid-'))
  const revision = eligibleRevision()
  try {
    await assert.rejects(exportPetclinicEncore({revision, expectedRevisionId: revision.revisionId,
      destination: join(root, 'export'), repositoryRoot: root}), /exactly one firstName input/)
    assert.deepEqual(await readdir(root), [], 'invalid Encore must be rejected before creating any export files')
  } finally { await rm(root, {recursive: true, force: true}) }
})

test('replacement preserves and reports the backup when placement and restoration both fail', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-export-restore-failure-'))
  const destination = join(root, 'export')
  const revision = eligibleRevision()
  try {
    await exportVerifiedEncore({revision, expectedRevisionId: revision.revisionId, destination,
      files: [{path: 'test.spec.ts', content: 'original asset'}]})
    let renameCount = 0
    await assert.rejects(exportVerifiedEncore({revision, expectedRevisionId: revision.revisionId, destination, replace: true,
      files: [{path: 'test.spec.ts', content: 'replacement asset'}]}, {
      rename: async (source, target) => {
        renameCount++
        if (renameCount === 2) throw new Error('injected placement failure')
        if (renameCount === 3) throw new Error('injected restoration failure')
        await rename(source, target)
      },
    }), (error: unknown) => error instanceof Error
      && /Export placement failed and previous asset restoration failed; backup preserved at /.test(error.message)
      && error.cause instanceof AggregateError && error.cause.errors.length === 2)

    const entries = await readdir(root)
    assert.equal(entries.length, 1)
    assert.match(entries[0]!, /^\.playhelmer-export-backup-/)
    assert.equal(await readFile(join(root, entries[0]!, 'test.spec.ts'), 'utf8'), 'original asset')
    await assert.rejects(readFile(join(destination, 'test.spec.ts'), 'utf8'), {code:'ENOENT'})
  } finally { await rm(root, {recursive: true, force: true}) }
})

test('staging cleanup failure does not hide replacement recovery diagnostics', async () => {
  const root = await mkdtemp(join(tmpdir(), 'playhelmer-export-cleanup-failure-'))
  const destination = join(root, 'export')
  const revision = eligibleRevision()
  try {
    await exportVerifiedEncore({revision, expectedRevisionId: revision.revisionId, destination,
      files: [{path: 'test.spec.ts', content: 'original asset'}]})
    let renameCount = 0
    let stagePath = ''
    await assert.rejects(exportVerifiedEncore({revision, expectedRevisionId: revision.revisionId, destination, replace: true,
      files: [{path: 'test.spec.ts', content: 'replacement asset'}]}, {
      rename: async (source, target) => {
        renameCount++
        if (renameCount === 2) { stagePath = String(source); throw new Error('injected placement failure') }
        if (renameCount === 3) throw new Error('injected restoration failure')
        await rename(source, target)
      },
      remove: async (path, options) => {
        if (String(path) === stagePath) throw new Error('injected stage cleanup failure')
        await rm(path, options)
      },
    }), (error: unknown) => error instanceof Error
      && error.message.includes('previous asset restoration failed')
      && error.message.includes('backup preserved at') && error.message.includes('staging cleanup also failed at')
      && error.cause instanceof AggregateError && error.cause.errors.length === 2
      && error.cause.errors[0] instanceof Error && error.cause.errors[0].cause instanceof AggregateError)

    const entries = await readdir(root)
    const backupName = entries.find(entry => entry.startsWith('.playhelmer-export-backup-'))
    assert.ok(backupName)
    assert.equal(await readFile(join(root, backupName!, 'test.spec.ts'), 'utf8'), 'original asset')
    await assert.rejects(readFile(join(destination, 'test.spec.ts'), 'utf8'), {code:'ENOENT'})
  } finally { await rm(root, {recursive: true, force: true}) }
})
