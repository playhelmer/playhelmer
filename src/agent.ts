import type { EvidenceRef as LogicalRef, ExecutionTarget, RunResult } from './domain.ts'
import type { EvidenceResult, EvidenceRef, RunEvent } from './evidence.ts'
import { setTimeout, clearTimeout } from 'node:timers'
import { RunExecution, RunExecutionError } from './execution.ts'

type RecordWriter = {append(event: RunEvent): Promise<EvidenceResult<EvidenceRef>>; verifyEvidence(refs: readonly LogicalRef[]): Promise<boolean>}

/**
 * 一つの試験の自然言語呼び出し、対象実行、期限、証跡永続化を束ねる。
 * 通常は `src/fixture.ts` の Playwright fixture から利用する。呼び出しは順番に await し、
 * fixture 終了時に `finish()` を呼ぶこと。期限超過や必要な証跡の保存・検証失敗は、
 * 確定した不一致がない限り `inconclusive` となる。
 */
export class RunAgent {
  readonly #execution: RunExecution
  readonly #record: RecordWriter
  readonly #end: number
  readonly #reportEnd: number
  readonly #reportMs: number
  #finalizationEnd?: number
  #failedRecord = false
  #finished?: Promise<RunResult>
  #busy = false
  #expired = false
  readonly #onDeadline: () => void
  readonly #beforeFinal: () => Promise<string | undefined>
  #resultEvidence?: LogicalRef

  constructor(runId: string, target: ExecutionTarget, record: RecordWriter, durationMs: number, reportMs = 30000, onDeadline: () => void = () => {}, beforeFinal: () => Promise<string | undefined> = async () => undefined) {
    if (!Number.isFinite(durationMs) || durationMs <= 0) throw Error('Invalid run deadline')
    if (!Number.isFinite(reportMs) || reportMs < 0) throw Error('Invalid reporting deadline')
    this.#execution = new RunExecution(runId, target)
    this.#record = record
    this.#onDeadline = onDeadline
    this.#beforeFinal = beforeFinal
    this.#end = performance.now() + durationMs
    this.#reportEnd = this.#end + reportMs
    this.#reportMs = reportMs
  }

  get progress() { return this.#execution.progress }
  get resultEvidence() { return this.#resultEvidence ? {...this.#resultEvidence} : undefined }

  /** Checks the monotonic deadline synchronously before a target starts another model request. */
  deadlineReached(): boolean {
    if (!this.#expired && performance.now() >= this.#end) this.#expire()
    return this.#expired
  }

  async #append(event: RunEvent, reporting = false): Promise<EvidenceRef | undefined> {
    const remaining = Math.max(0, (reporting ? this.#finalizationEnd ?? this.#reportEnd : this.#end) - performance.now())
    if (!remaining) { this.#failedRecord = true; return }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const result = await Promise.race([
        this.#record.append(event),
        new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), remaining) }),
      ])
      if (!result?.ok) this.#failedRecord = true
      else return result.value
    } catch { this.#failedRecord = true }
    finally { if (timer) clearTimeout(timer) }
  }

  async #call(kind: 'act' | 'assert', text: string): Promise<void> {
    if (this.#finished || this.deadlineReached()) throw new RunExecutionError('Run deadline reached')
    if (this.#busy) {
      this.#expired = true
      try { this.#onDeadline() } catch { this.#failedRecord = true }
      void this.#execution.finish(Math.max(0, this.#reportEnd - performance.now()))
      throw new RunExecutionError('Calls must be awaited in order')
    }
    this.#busy = true
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const operation = this.#performCall(kind, text)
      await Promise.race([operation, new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          this.#expire()
          reject(new RunExecutionError('Run deadline reached'))
        }, Math.max(0, this.#end - performance.now()))
      })])
    } finally {
      if (timer) clearTimeout(timer)
      this.#busy = false
    }
  }

  #expire(): void {
    if (this.#expired) return
    this.#expired = true
    try { this.#onDeadline() } catch { this.#failedRecord = true }
    this.#execution.interrupt({code: 'deadline', reason: 'Run deadline reached'})
    void this.#append({kind: 'run-stop', data: {code: 'deadline', reason: 'Run deadline reached'}}, true)
    void this.#execution.finish(Math.max(0, this.#reportEnd - performance.now()))
  }

  async #performCall(kind: 'act' | 'assert', text: string): Promise<void> {
    await this.#append({kind: 'call-start', data: {kind, text}})
    if (this.#failedRecord || this.#expired || performance.now() >= this.#end) throw new RunExecutionError('Run evidence or deadline unavailable')
    try { await this.#execution[kind](text) }
    finally { await this.#append({kind: 'call-progress', data: {progress: JSON.stringify(this.#execution.progress)}}) }
    if (this.#failedRecord) throw new RunExecutionError('Could not persist run progress')
  }

  /** 自然言語の操作指示を現在の run に追加して実行する。完了まで待機すること。 */
  act(text: string) { return this.#call('act', text) }
  /** 自然言語の期待を現在の run に追加して評価する。実装は assert 中の write 操作を拒否する。 */
  assert(text: string) { return this.#call('assert', text) }

  /** 対象を停止・収束させ、coverage と必要証跡を評価して結果を一度だけ確定する。 */
  async finish(): Promise<RunResult> {
    if (!this.#finished) {
      this.deadlineReached()
      this.#finished = this.#finish()
    }
    return structuredClone(await this.#finished)
  }

  async #finish(): Promise<RunResult> {
    this.#finalizationEnd = Math.min(this.#reportEnd, performance.now() + this.#reportMs)
    let result = await this.#execution.finish(Math.max(0, this.#finalizationEnd - performance.now()))
    const finalBudget = Math.max(0, this.#finalizationEnd - performance.now())
    if (!finalBudget) {
      try { this.#onDeadline() } catch { this.#failedRecord = true }
    }
    let closeTimer: ReturnType<typeof setTimeout> | undefined
    try {
      const reason = finalBudget > 0 ? await Promise.race([
        this.#beforeFinal(),
        new Promise<string>(resolve => { closeTimer = setTimeout(() => resolve('Target did not settle'), finalBudget) }),
      ]) : 'Target did not settle'
      if (reason) { try { this.#onDeadline() } catch { this.#failedRecord = true } }
      if (reason && result.verdict !== 'failed') result = {...result, verdict: 'inconclusive', progress: {...result.progress,
        stop: result.progress.stop ?? {code: 'target-stop', reason}}}
    } catch {
      try { this.#onDeadline() } catch { this.#failedRecord = true }
      if (result.verdict !== 'failed') result = {...result, verdict: 'inconclusive', progress: {...result.progress,
        stop: result.progress.stop ?? {code: 'target-stop', reason: 'Target cleanup failed'}}}
    } finally { if (closeTimer) clearTimeout(closeTimer) }
    const references = result.progress.calls.flatMap(call => call.steps.flatMap(step => [
      ...step.operations.flatMap(operation => [...(operation.operation.observation ?? []), ...operation.evidence]),
      ...step.postconditions.flatMap(item => item.evidence), ...step.expectations.flatMap(item => item.evidence),
    ]))
    references.push(...(result.progress.mismatch?.evidence ?? []))
    const remaining = Math.max(0, this.#finalizationEnd - performance.now())
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const verified = remaining > 0 && await Promise.race([
        this.#record.verifyEvidence(references),
        new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), remaining) }),
      ])
      if (!verified) this.#failedRecord = true
    } catch { this.#failedRecord = true }
    finally { if (timer) clearTimeout(timer) }
    if (this.#failedRecord && result.verdict !== 'failed') result = {...result, verdict: 'inconclusive', progress: {...result.progress,
      stop: result.progress.stop ?? {code: 'evidence-error', reason: 'Could not verify required run evidence'}}}
    const stored = await this.#append({kind: 'run-result', data: {result: JSON.stringify(result)}}, true)
    if (stored) this.#resultEvidence = {runId: stored.runId, id: stored.file}
    if (!this.#failedRecord || result.verdict === 'failed') return result
    return {...result, verdict: 'inconclusive', progress: {...result.progress,
      stop: result.progress.stop ?? {code: 'evidence-error', reason: 'Could not persist required run evidence'}}}
  }
}
