import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReplayCandidate } from '../src/replay.ts'
import { exportVerifiedEncore } from '../src/export.ts'
import { passingRun } from './fixtures/replay-run.ts'

function eligibleRevision() {
  const {result} = passingRun()
  const candidate = createReplayCandidate(result)
  assert.equal(candidate.ok, true)
  if (!candidate.ok) throw Error(JSON.stringify(candidate))
  return {formatVersion: 1 as const, revisionId: 'a'.repeat(64), sourceRunId: result.progress.runId,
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
