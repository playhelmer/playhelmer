import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, open, readFile, rename, rmdir, stat, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { RunResult } from './domain.ts'
import { validateReplayCandidate } from './replay.ts'
import type { ReplayCandidate } from './replay.ts'

export type ReplayPublicationScope = Readonly<{
  tenant: string
  project: string
  specPath: string
  testPath: readonly string[]
  environmentProfile: string
  formatVersion: number
  targetVersion: string
}>
export type PublicationBasis = Readonly<{
  testId: string
  retry: number
  playwrightStatus: 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted'
  expectedStatus: 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted'
  playhelmerVerdict: 'passed' | 'failed' | 'inconclusive'
  runId: string
  candidateId: string
  playhelmerEvidence: Readonly<{runId: string; id: string}>
}>
export type ReplayRevision = Readonly<{
  formatVersion: 1
  key: string
  revisionId: string
  baseRevisionId: string | null
  sourceRunId: string
  candidateId: string
  publicationBasis: PublicationBasis
  scope: ReplayPublicationScope
  sourceResult: RunResult
  candidate: ReplayCandidate
}>
export type PublicationRecord = Readonly<{
  runId: string
  status: 'published' | 'not-published' | 'uncertain'
  reason: string
  revisionId?: string
  candidateId?: string
  publicationBasis?: PublicationBasis
  resultRecord: 'saved' | 'missing'
}>
export type PublishOutcome = Readonly<{
  status: 'published' | 'not-published' | 'uncertain'
  reason: string
  revisionId?: string
  candidateId?: string
  recordSaved: boolean
}>

const safeId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(value)
const safeText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 1000
const failure = (reason: string): PublishOutcome => ({status: 'not-published', reason, recordSaved: false})
function digest(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex') }
export function replayPublicationKey(scope: ReplayPublicationScope): string {
  const normalizedPath = scope.specPath.replaceAll('\\', '/').replace(/^\.\//, '').normalize('NFC')
  return digest([scope.tenant.normalize('NFC'), scope.project.normalize('NFC'), normalizedPath, scope.testPath.map(item => item.normalize('NFC')),
    scope.environmentProfile.normalize('NFC'), scope.formatVersion, scope.targetVersion.normalize('NFC')])
}
async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, 'r')
  try { await handle.sync() } finally { await handle.close() }
}
async function writeImmutable(path: string, value: unknown): Promise<void> {
  const directory = path.slice(0, path.lastIndexOf('/'))
  const temporary = join(directory, `.${randomUUID()}.tmp`)
  const handle = await open(temporary, 'wx', 0o600)
  try { await handle.writeFile(JSON.stringify(value), 'utf8'); await handle.sync() } finally { await handle.close() }
  try { await link(temporary, path); await syncDirectory(directory) }
  finally { await unlink(temporary).catch(() => undefined) }
}

export type ReplayPublisherHooks = Readonly<{
  syncDirectory?: (path: string) => Promise<void>
  writePublicationRecord?: (path: string, value: PublicationRecord) => Promise<void>
}>

/** Atomic active-version pointer and immutable revision store for Reporter publication. */
export class ReplayPublisher {
  readonly #root: string
  readonly #syncDirectory: (path: string) => Promise<void>
  readonly #writePublicationRecord: (path: string, value: PublicationRecord) => Promise<void>
  constructor(root: string, hooks: ReplayPublisherHooks = {}) {
    this.#root = resolve(root)
    this.#syncDirectory = hooks.syncDirectory ?? syncDirectory
    this.#writePublicationRecord = hooks.writePublicationRecord ?? writeImmutable
  }

  async publish(input: Readonly<{key: string; scope: ReplayPublicationScope; candidate: ReplayCandidate; sourceResult: RunResult;
    baseRevisionId: string | null; basis: PublicationBasis}>): Promise<PublishOutcome> {
    const {key, scope, candidate, sourceResult, baseRevisionId, basis} = input
    const reject = (reason: string): Promise<PublishOutcome> => safeId(basis?.runId)
      ? this.#finishRecord(basis, {status:'not-published', reason}) : Promise.resolve(failure(reason))
    if (!/^[a-f0-9]{64}$/.test(key) || !scope || !safeText(scope.tenant) || !safeText(scope.project)
      || typeof scope.specPath !== 'string' || !Array.isArray(scope.testPath) || !scope.testPath.length
      || !scope.testPath.every(item => typeof item === 'string' && item.trim().length > 0)
      || !safeText(scope.environmentProfile) || !Number.isSafeInteger(scope.formatVersion) || scope.formatVersion < 1
      || !safeText(scope.targetVersion) || replayPublicationKey(scope) !== key) return await reject('invalid-scope')
    if (!safeText(basis.testId) || !Number.isSafeInteger(basis.retry) || basis.retry < 0
      || basis.playwrightStatus !== 'passed' || basis.expectedStatus !== 'passed'
      || basis.playhelmerVerdict !== 'passed' || basis.runId !== candidate.runId || basis.runId !== sourceResult.progress.runId
      || basis.candidateId !== candidate.candidateId || basis.playhelmerEvidence.runId !== basis.runId || !safeId(basis.playhelmerEvidence.id)) {
      return await reject('ineligible-playwright-or-run-result')
    }
    const verified = validateReplayCandidate(candidate, sourceResult)
    if (!verified.ok || verified.value.candidateId !== basis.candidateId) return await reject('candidate-not-structurally-valid')
    try {
      const stored: unknown = JSON.parse(await readFile(join(this.#root, 'runs', basis.runId, 'publication.json'), 'utf8'))
      if (!stored || typeof stored !== 'object' || !('runId' in stored) || stored.runId !== basis.runId
        || !('status' in stored) || !['published', 'not-published', 'uncertain'].includes(stored.status as string)
        || !('reason' in stored) || typeof stored.reason !== 'string') return await reject('publication-result-invalid')
      const record = stored as PublicationRecord
      return {status:record.status, reason:record.reason, ...(record.revisionId ? {revisionId:record.revisionId} : {}),
        ...(record.candidateId ? {candidateId:record.candidateId} : {}), recordSaved:true}
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return await reject('publication-result-unavailable') }
    try {
      const alreadyActive = await this.readActive(key)
      if (alreadyActive?.sourceRunId === basis.runId) {
        if (alreadyActive.candidateId === basis.candidateId) {
          const recovered = await this.#finishRecord(basis, {status:'published', reason:'active-version-recovered-after-missing-result-record',
            revisionId:alreadyActive.revisionId, candidateId:alreadyActive.candidateId, publicationBasis:alreadyActive.publicationBasis})
          return {...recovered, status:'published', revisionId:alreadyActive.revisionId, candidateId:alreadyActive.candidateId}
        }
        const uncertain = await this.#finishRecord(basis, {status:'uncertain', reason:'active-version-from-run-has-different-candidate',
          revisionId:alreadyActive.revisionId, candidateId:alreadyActive.candidateId, publicationBasis:alreadyActive.publicationBasis})
        return {...uncertain, status:'uncertain'}
      }
    } catch { return await reject('active-version-unreadable') }

    const directory = join(this.#root, 'replay', key)
    const revisions = join(directory, 'revisions')
    const lock = join(directory, '.publish-lock')
    let locked = false
    let switched = false
    let switchAttempted = false
    let revisionId: string | undefined
    try {
      await mkdir(revisions, {recursive: true, mode: 0o700})
      if (((await stat(directory)).mode & 0o077) !== 0 || ((await stat(revisions)).mode & 0o077) !== 0) {
        return await this.#finishRecord(basis, {status:'not-published', reason:'replay-storage-directory-is-not-private'})
      }
      await mkdir(lock, {mode: 0o700})
      locked = true
      const activePath = join(directory, 'active.json')
      const current = await this.#readActive(activePath)
      const currentId = current?.revisionId ?? null
      if (currentId !== baseRevisionId) return await this.#finishRecord(basis, {status: 'not-published', reason: 'base-version-conflict'})
      revisionId = digest({key, baseRevisionId, candidateId: candidate.candidateId, runId: basis.runId, basis})
      const revision: ReplayRevision = {formatVersion: 1, key, revisionId, baseRevisionId, sourceRunId: basis.runId,
        candidateId: candidate.candidateId, publicationBasis: basis, scope: structuredClone(scope),
        sourceResult: structuredClone(sourceResult), candidate: verified.value}
      const revisionPath = join(revisions, `${revisionId}.json`)
      await writeImmutable(revisionPath, revision)
      const pointerTmp = join(directory, `.${randomUUID()}.active.tmp`)
      const handle = await open(pointerTmp, 'wx', 0o600)
      try { await handle.writeFile(JSON.stringify({revisionId}), 'utf8'); await handle.sync() } finally { await handle.close() }
      try {
        switchAttempted = true
        await rename(pointerTmp, activePath)
        switched = true
        await this.#syncDirectory(directory)
      } finally { await unlink(pointerTmp).catch(() => undefined) }
      const record = await this.#finishRecord(basis, {status: 'published', reason: 'eligible-and-validated', revisionId,
        candidateId: candidate.candidateId, publicationBasis: basis})
      return {...record, status: record.recordSaved ? 'published' : 'published', revisionId, candidateId: candidate.candidateId}
    } catch {
      if (!switchAttempted) {
        return await this.#finishRecord(basis, {status: 'not-published', reason: 'publication-failed-before-switch'})
      }
      try {
        const active = await this.#readActive(join(directory, 'active.json'))
        if (active?.revisionId === revisionId) {
          const result = await this.#finishRecord(basis, {status: 'uncertain', reason: 'active-version-observed-but-durability-uncertain', revisionId,
            candidateId: candidate.candidateId, publicationBasis: basis})
          return {...result, status: 'uncertain', revisionId, candidateId: candidate.candidateId}
        }
        const observed = await this.#finishRecord(basis, {status: 'not-published', reason: 'active-version-differs-after-switch-error'})
        return {...observed, status: 'not-published'}
      } catch {
        const uncertain = await this.#finishRecord(basis, {status: 'uncertain', reason: 'active-version-unreadable-after-switch-error'})
        return {...uncertain, status: 'uncertain'}
      }
    } finally {
      if (locked) { await rmdir(lock).catch(() => undefined); await this.#syncDirectory(directory).catch(() => undefined) }
    }
  }

  async #readActive(path: string): Promise<{revisionId: string; revision?: ReplayRevision} | undefined> {
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(path)
    } catch (error) {
      // Only a missing active pointer means the publication key has never been published.
      // A missing revision after an existing pointer is corruption and must remain visible.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    if (!info.isFile()) throw new Error('active pointer is not a file')
    const pointer: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (!pointer || typeof pointer !== 'object' || !('revisionId' in pointer) || !safeId(pointer.revisionId)) throw new Error('invalid pointer')
    const directory = path.slice(0, path.lastIndexOf('/'))
    const key = directory.slice(directory.lastIndexOf('/') + 1)
    return {revisionId: pointer.revisionId, revision: await this.#readRevision(key, pointer.revisionId)}
  }

  async #readRevision(key: string, revisionId: string): Promise<ReplayRevision> {
    if (!/^[a-f0-9]{64}$/.test(key) || !/^[a-f0-9]{64}$/.test(revisionId)) throw new Error('invalid revision selector')
    const revisionPath = join(this.#root, 'replay', key, 'revisions', `${revisionId}.json`)
    const revisionInfo = await lstat(revisionPath)
    if (!revisionInfo.isFile()) throw new Error('revision is not a regular file')
    const revision: unknown = JSON.parse(await readFile(revisionPath, 'utf8'))
    if (!revision || typeof revision !== 'object' || !('revisionId' in revision) || revision.revisionId !== revisionId
      || !('formatVersion' in revision) || revision.formatVersion !== 1 || !('key' in revision) || revision.key !== key) throw new Error('invalid revision')
    const item = revision as ReplayRevision
    if (!safeId(item.sourceRunId) || item.sourceRunId !== item.sourceResult.progress.runId || item.candidateId !== item.candidate.candidateId
      || item.publicationBasis.runId !== item.sourceRunId || item.publicationBasis.candidateId !== item.candidateId
      || digest({key:item.key, baseRevisionId:item.baseRevisionId, candidateId:item.candidateId, runId:item.sourceRunId, basis:item.publicationBasis}) !== item.revisionId
      || !validateReplayCandidate(item.candidate, item.sourceResult).ok) throw new Error('revision provenance or candidate validation failed')
    return item
  }

  async recordNotPublished(runId: string, reason: string): Promise<boolean> {
    if (!safeId(runId) || !safeId(reason)) return false
    const path = join(this.#root, 'runs', runId, 'publication.json')
    try { await this.#writePublicationRecord(path, {runId, status:'not-published', reason, resultRecord:'saved'}); return true }
    catch { return false }
  }

  async readActive(key: string): Promise<ReplayRevision | undefined> {
    if (!/^[a-f0-9]{64}$/.test(key)) return undefined
    const active = await this.#readActive(join(this.#root, 'replay', key, 'active.json'))
    return active?.revision
  }

  /** Read one immutable, structurally validated revision by its complete content id. */
  async readRevision(key: string, revisionId: string): Promise<ReplayRevision> {
    return this.#readRevision(key, revisionId)
  }

  async #finishRecord(basis: PublicationBasis, record: Omit<PublicationRecord, 'runId' | 'resultRecord'>): Promise<PublishOutcome> {
    const path = join(this.#root, 'runs', basis.runId, 'publication.json')
    const output: PublicationRecord = {...record, runId: basis.runId, resultRecord: 'saved'}
    try {
      await this.#writePublicationRecord(path, output)
      return {status: output.status, reason: output.reason, ...(output.revisionId ? {revisionId: output.revisionId} : {}),
        ...(output.candidateId ? {candidateId: output.candidateId} : {}), recordSaved: true}
    } catch {
      return {status: output.status, reason: output.reason, ...(output.revisionId ? {revisionId: output.revisionId} : {}),
        ...(output.candidateId ? {candidateId: output.candidateId} : {}), recordSaved: false}
    }
  }
}
