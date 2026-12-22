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
export async function exportVerifiedEncore(input: ExportInput): Promise<ExportResult> {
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
  let movedOld = false
  try {
    for (const file of input.files) await writePrivate(join(stage, ...file.path.replaceAll('\\', '/').split('/')), file.content)
    if (exists) {
      await rename(destination, backup)
      movedOld = true
    }
    try { await rename(stage, destination) }
    catch (error) {
      if (movedOld) await rename(backup, destination)
      throw error
    }
    if (movedOld) await rm(backup, { recursive: true, force: false })
    return { revisionId: revision.revisionId, destination, files: input.files.map(file => file.path.replaceAll('\\', '/')) }
  } finally {
    await rm(stage, { recursive: true, force: true })
    if (movedOld) {
      const backupExists = await lstat(backup).then(() => true, () => false)
      if (backupExists) await rm(backup, { recursive: true, force: true })
    }
  }
}
