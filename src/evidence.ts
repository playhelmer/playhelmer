import { randomUUID } from 'node:crypto'
import { link, mkdir, open, readdir, readFile, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

export type RunEvent = {
  readonly kind: string
  /** 呼び出し側で機密情報を除いた構造化データ。 */
  readonly data?: Json
}

export type EvidenceRef = { readonly runId: string; readonly file: string }
export type EvidenceError = { readonly kind: 'invalid' | 'write' | 'read'; readonly message: string }
export type EvidenceResult<T> = { ok: true; value: T } | { ok: false; error: EvidenceError }

const eventFile = /^\d{12}\.json$/

function eventFilename(sequence: number): string {
  return String(sequence).padStart(12, '0') + '.json'
}

function failure(kind: EvidenceError['kind'], message: string): EvidenceResult<never> {
  return { ok: false, error: { kind, message } }
}

function validId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(id)
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, 'r')
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

/** 一つの新規 run に一つの書き込み元を持つ。既存 run の再開は提供しない。 */
export class RunRecord {
  #next = 1
  #tail = Promise.resolve()

  readonly runId: string
  readonly #directory: string

  private constructor(runId: string, directory: string) {
    this.runId = runId
    this.#directory = directory
  }

  static async create(root: string, runId: string): Promise<EvidenceResult<RunRecord>> {
    if (!validId(runId)) return failure('invalid', 'Invalid run ID')
    const absoluteRoot = resolve(root)
    const runs = join(absoluteRoot, 'runs')
    const directory = join(runs, runId)
    try {
      await mkdir(runs, { recursive: true, mode: 0o700 })
      await mkdir(directory, { mode: 0o700 })
      await syncDirectory(runs)
      await syncDirectory(absoluteRoot)
      return { ok: true, value: new RunRecord(runId, directory) }
    } catch {
      return failure('write', 'Could not create run directory')
    }
  }

  append(event: RunEvent): Promise<EvidenceResult<EvidenceRef>> {
    let serialized: string
    try {
      if (typeof event.kind !== 'string' || event.kind.trim() === '') {
        return Promise.resolve(failure('invalid', 'Invalid event kind'))
      }
      serialized = JSON.stringify({ kind: event.kind, data: event.data }) + '\n'
    } catch {
      return Promise.resolve(failure('invalid', 'Could not serialize event'))
    }
    const pending = this.#tail.then(() => this.#append(serialized))
    this.#tail = pending.then(() => undefined)
    return pending
  }

  async #append(serialized: string): Promise<EvidenceResult<EvidenceRef>> {
    const file = eventFilename(this.#next)
    const temporary = join(this.#directory, '.' + randomUUID())
    try {
      const handle = await open(temporary, 'wx', 0o600)
      try {
        await handle.writeFile(serialized, 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }
      // 完全なファイルだけを公開し、既存イベントの置き換えも防ぐ。
      await link(temporary, join(this.#directory, file))
      this.#next++
      await syncDirectory(this.#directory)
      return { ok: true, value: { runId: this.runId, file } }
    } catch {
      return failure('write', 'Could not persist event')
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
  }

  static async read(root: string, runId: string): Promise<EvidenceResult<RunEvent[]>> {
    if (!validId(runId)) return failure('invalid', 'Invalid run ID')
    const directory = join(resolve(root), 'runs', runId)
    try {
      const files = (await readdir(directory)).filter(file => eventFile.test(file)).sort()
      const events: RunEvent[] = []
      for (const [index, file] of files.entries()) {
        if (file !== eventFilename(index + 1)) {
          return failure('read', 'Missing run event in sequence')
        }
        const event: RunEvent = JSON.parse(await readFile(join(directory, file), 'utf8'))
        if (!event || typeof event.kind !== 'string' || event.kind.trim() === '') {
          return failure('read', 'Invalid stored event')
        }
        events.push(event)
      }
      return { ok: true, value: events }
    } catch {
      return failure('read', 'Could not read run events')
    }
  }
}

/** 実行中の論理 ID を、永続化に成功したイベントの物理参照に対応付ける。 */
export class LogicalRunRecord {
  readonly #record: RunRecord
  readonly #root: string
  readonly #index = new Map<string, string>()
  readonly #pending = new Set<Promise<EvidenceResult<EvidenceRef>>>()
  #failed = false

  constructor(record: RunRecord, root: string) { this.#record = record; this.#root = root }
  get runId(): string { return this.#record.runId }

  async append(event: RunEvent): Promise<EvidenceResult<EvidenceRef>> {
    const id = randomUUID()
    const pending = this.#record.append({kind: event.kind, data: {logicalId: id, payload: event.data ?? null}})
    this.#pending.add(pending)
    try {
      const result = await pending
      if (!result.ok) { this.#failed = true; return result }
      this.#index.set(id, result.value.file)
      return {ok: true, value: {runId: result.value.runId, file: id}}
    } catch (error) { this.#failed = true; throw error }
    finally { this.#pending.delete(pending) }
  }

  async settle(): Promise<void> { await Promise.allSettled([...this.#pending]) }

  resolve(ref: {runId: string; id: string}): EvidenceRef | undefined {
    const file = ref.runId === this.runId ? this.#index.get(ref.id) : undefined
    return file ? {runId: this.runId, file} : undefined
  }

  async verifyEvidence(refs: readonly {runId: string; id: string}[]): Promise<boolean> {
    const recovered = await LogicalRunRecord.readIndex(this.#root, this.runId)
    return !this.#failed && recovered.ok && refs.every(ref => ref.runId === this.runId
      && !!this.#index.get(ref.id) && recovered.value.get(ref.id) === this.#index.get(ref.id))
  }

  static async readIndex(root: string, runId: string): Promise<EvidenceResult<Map<string, string>>> {
    const result = await RunRecord.read(root, runId)
    if (!result.ok) return result
    const index = new Map<string, string>()
    for (const [number, event] of result.value.entries()) {
      const data = event.data
      if (!data || typeof data !== 'object' || Array.isArray(data) || !('logicalId' in data)
        || typeof data.logicalId !== 'string' || !data.logicalId.trim() || index.has(data.logicalId)) {
        return failure('read', 'Invalid or duplicate logical evidence ID')
      }
      index.set(data.logicalId, eventFilename(number + 1))
    }
    return {ok: true, value: index}
  }
}
