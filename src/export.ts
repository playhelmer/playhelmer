import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { RunResult } from './domain.ts'
import { validateReplayCandidate } from './replay.ts'
import type { ReplayCandidate } from './replay.ts'

export type ExportFile = Readonly<{ path: string; content: string }>
export type ExportInput = Readonly<{
  revision: Readonly<{
    formatVersion: 1
    revisionId: string
    sourceRunId: string
    candidateId: string
    sourceResult: RunResult
    candidate: ReplayCandidate
  }>
  expectedRevisionId: string
  destination: string
  files: readonly ExportFile[]
  replace?: boolean
}>
export type ExportResult = Readonly<{ revisionId: string; destination: string; files: readonly string[] }>
export type ExportFileSystemHooks = Readonly<{ rename?: typeof rename; remove?: typeof rm }>

function validateFiles(files: readonly ExportFile[]): void {
  if (!files.length) throw new Error('Export requires at least one file')
  const seen = new Set<string>()
  for (const file of files) {
    const path = file.path.replaceAll('\\', '/')
    if (!path || path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..')
      || path.includes(':') || typeof file.content !== 'string' || seen.has(path)) {
      throw new Error('Export contains an invalid or duplicate file path')
    }
    seen.add(path)
  }
}

async function writePrivate(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const file = await open(path, 'wx', 0o600)
  try { await file.writeFile(content, 'utf8'); await file.sync() } finally { await file.close() }
}

async function destinationExists(path: string): Promise<boolean> {
  try {
    const info = await lstat(path)
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Export destination must be a regular directory')
    await readdir(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** Writes an explicitly selected, validated immutable Encore as a standalone file set. */
export async function exportVerifiedEncore(input: ExportInput, hooks: ExportFileSystemHooks = {}): Promise<ExportResult> {
  const { revision } = input
  if (!/^[a-f0-9]{64}$/.test(input.expectedRevisionId) || revision.revisionId !== input.expectedRevisionId
    || revision.formatVersion !== 1 || revision.sourceRunId !== revision.sourceResult.progress.runId
    || revision.candidateId !== revision.candidate.candidateId || revision.candidate.runId !== revision.sourceRunId) {
    throw new Error('Explicit Encore revision or source provenance does not match')
  }
  if (!validateReplayCandidate(revision.candidate, revision.sourceResult).ok) throw new Error('Encore candidate failed structural validation')
  validateFiles(input.files)

  const destination = resolve(input.destination)
  const parent = dirname(destination)
  await mkdir(parent, { recursive: true })
  const parentInfo = await stat(parent)
  if (!parentInfo.isDirectory()) throw new Error('Export parent is not a directory')
  const exists = await destinationExists(destination)
  if (exists && !input.replace) throw new Error('Export destination already exists; explicit replacement is required')

  const stage = await mkdtemp(join(parent, '.playhelmer-export-'))
  const backup = join(parent, `.playhelmer-export-backup-${randomUUID()}`)
  const move = hooks.rename ?? rename
  const remove = hooks.remove ?? rm
  let movedOld = false
  let installed = false
  let hasPrimaryError = false
  let primaryError: unknown
  try {
    for (const file of input.files) await writePrivate(join(stage, ...file.path.replaceAll('\\', '/').split('/')), file.content)
    if (exists) {
      await move(destination, backup)
      movedOld = true
    }
    try { await move(stage, destination) }
    catch (error) {
      if (movedOld) {
        try {
          await move(backup, destination)
          movedOld = false
        } catch (restoreError) {
          throw new Error(`Export placement failed and previous asset restoration failed; backup preserved at ${backup}`, {
            cause: new AggregateError([error, restoreError], 'Export placement and restoration both failed'),
          })
        }
      }
      throw error
    }
    installed = true
    if (movedOld) {
      try {
        await remove(backup, { recursive: true, force: false })
        movedOld = false
      } catch (error) {
        throw new Error(`New export is installed but previous asset backup could not be removed; backup retained at ${backup}`, {cause: error})
      }
    }
    return { revisionId: revision.revisionId, destination, files: input.files.map(file => file.path.replaceAll('\\', '/')) }
  } catch (error) {
    hasPrimaryError = true
    primaryError = error
    throw error
  } finally {
    try {
      await remove(stage, { recursive: true, force: true })
    } catch (cleanupError) {
      const state = installed ? 'Export installation succeeded' : 'Export installation did not succeed'
      if (hasPrimaryError) {
        const primaryMessage = primaryError instanceof Error ? primaryError.message : String(primaryError)
        throw new Error(`${primaryMessage}; staging cleanup also failed at ${stage}`, {
          cause: new AggregateError([primaryError, cleanupError], `${state}; primary failure and cleanup failure`),
        })
      }
      throw new Error(`${state}; staging cleanup failed and stage was retained at ${stage}`, {cause: cleanupError})
    }
  }
}
