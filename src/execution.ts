import type {
  CallProgress, CallSource, CoverageResult, EvidenceRef, ExecutionTarget, Mismatch, Operation, OperationAttempt,
  OperationLocation, OperationOutcome, OperationProgress, RecoveryDecision, RecoveryRecord, RunContract, RunProgress, RunResult,
  RunStop, SourceSpan, Step, StepProgress, Stop, Verification,
} from './domain.ts'

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] }
type OperationEntry = Mutable<OperationProgress>
type StepEntry = Omit<Mutable<StepProgress>, 'operations' | 'postconditions' | 'expectations'> & {
  operations: OperationEntry[]
  postconditions: Verification[]
  expectations: Verification[]
}
type CallEntry = Omit<Mutable<CallProgress>, 'steps'> & { steps: StepEntry[] }

/** 実行が停止・不正な状態遷移により継続できないことを示す内部エラー。 */
export class RunExecutionError extends Error {}

/** 対象境界を駆動し、順序・状態遷移・run 内証拠参照を強制する共通実行器。 */
export class RunExecution {
  readonly #runId: string
  readonly #target: ExecutionTarget
  readonly #calls: CallEntry[] = []
  readonly #recoveries: RecoveryRecord[] = []
  #attemptId = 0
  #active?: Promise<void>
  #stop?: RunStop
  #mismatch?: Mismatch
  #result?: Promise<RunResult>

  constructor(runId: string, target: ExecutionTarget) {
    if (!runId.trim()) throw new RunExecutionError('Run ID is empty')
    this.#runId = runId
    this.#target = target
  }

  get progress(): RunProgress {
    return structuredClone({
      runId: this.#runId, calls: this.#calls, stop: this.#stop, mismatch: this.#mismatch, recoveries: this.#recoveries,
    })
  }

  act(text: string): Promise<void> {
    return this.#call('act', text)
  }

  assert(text: string): Promise<void> {
    return this.#call('assert', text)
  }

  async #call(kind: CallSource['kind'], text: string): Promise<void> {
    this.#ensureOpen()
    if (this.#result) throw new RunExecutionError('The run has finished')
    if (this.#active) {
      this.#recordStop({ code: 'concurrent-call', reason: 'Calls must be awaited in order' })
      this.#ensureOpen()
    }

    const source = { id: this.#calls.length + 1, kind, text: text.replace(/\r\n?/g, '\n') }
    const call: CallEntry = { source, state: 'active', steps: [] }
    this.#calls.push(call)

    // Reserve the slot before invoking any target code, including synchronous callbacks.
    const pending = Promise.resolve().then(() => this.#executeCall(call))
    this.#active = pending
    try {
      await pending
    } finally {
      this.#active = undefined
    }
  }

  #ensureOpen(): void {
    const terminal = this.#mismatch ?? this.#stop
    if (terminal) throw new RunExecutionError(terminal.reason)
  }

  #recordStop(stop: Stop, location?: OperationLocation): void {
    this.#stop ??= { ...stop, location: location ?? this.#activeLocation() }
  }

  #activeLocation(): OperationLocation | undefined {
    const call = this.#calls.at(-1)
    if (call?.state !== 'active') return undefined
    const step = call.steps.find(candidate => candidate.state === 'active')
    if (!step) return { callId: call.source.id }
    const operation = step.operations.at(-1)
    if (operation?.state !== 'started') return { callId: call.source.id, stepId: step.id }
    return {
      callId: call.source.id, stepId: step.id, operationId: operation.operation.id, attemptId: operation.attemptId,
    }
  }

  #fail(stop: Stop, location: OperationLocation): never {
    this.#recordStop(stop, location)
    throw new RunExecutionError(stop.reason)
  }

  async #executeCall(call: CallEntry): Promise<void> {
    const { source } = call
    let location: OperationLocation = { callId: source.id }
    try {
      this.#ensureOpen()
      if (!source.text.trim()) {
        this.#fail({ code: 'invalid-contract', reason: 'Instruction text is empty' }, location)
      }
      const prepared = await this.#target.prepareCall({ ...source }, this.progress)
      this.#ensureOpen()
      if (!prepared.ok) this.#fail(prepared.error, location)

      const contract = structuredClone(prepared.value)
      if (!validContract(source, contract, this.#calls)) {
        this.#fail({ code: 'invalid-contract', reason: 'Instructions do not match the call or its steps' }, location)
      }
      call.contract = contract
      call.steps = contract.steps.map(({ id }) => ({
        id, state: 'pending', operations: [], postconditions: [], expectations: [],
      }))

      for (const [index, step] of call.steps.entries()) {
        location = { callId: source.id, stepId: step.id }
        await this.#executeStep(source, contract.steps[index]!, step)
      }
      this.#ensureOpen()
      call.state = 'completed'
    } catch (error) {
      call.state = 'stopped'
      const activeStep = call.steps.find(step => step.state === 'active')
      if (activeStep) activeStep.state = 'stopped'
      if (!this.#mismatch) {
        this.#recordStop({ code: 'target-error', reason: 'The target could not complete the call' }, location)
      }
      if (error instanceof RunExecutionError) throw error
      throw new RunExecutionError(this.#mismatch?.reason ?? this.#stop?.reason)
    }
  }

  async #executeStep(source: CallSource, planned: Step, step: StepEntry): Promise<void> {
    const location = { callId: source.id, stepId: step.id }
    step.state = 'active'
    step.startedAt = performance.now()
    while (true) {
      this.#ensureOpen()
      let next = await this.#target.nextOperation(structuredClone(step), this.progress)
      this.#ensureOpen()
      if (!next.ok) {
        const decision = await this.#recover(next.error, location)
        if (!decision || decision.mode === 'stop') this.#fail(decision?.mode === 'stop' ? decision.reason : next.error, location)
        continue
      }
      if (!next.value) break

      const operation = structuredClone(next.value)
      if (!operation.id.trim() || step.operations.some(entry => entry.operation.id === operation.id)
        || (operation.effect !== 'read' && (operation.effect !== 'write' || source.kind === 'assert'))) {
        this.#fail({ code: 'invalid-operation', reason: 'Operation is repeated or not permitted for this call' }, location)
      }
      if (!this.#validEvidence(operation.observation ?? [])) {
        this.#fail({ code: 'invalid-evidence', reason: 'Observation evidence does not belong to this run' }, location)
      }
      const attempt: OperationAttempt = {
        ...location, operationId: operation.id, attemptId: ++this.#attemptId,
      }
      const entry: OperationEntry = {
        operation, attemptId: attempt.attemptId, startedAt: performance.now(), state: 'started', evidence: [],
      }
      step.operations.push(entry)
      const outcome = await this.#executeOperation(operation, attempt)
      if ('stop' in outcome) {
        const decision = await this.#recover(outcome.stop, attempt, attempt, operation)
        if (decision && decision.mode !== 'stop') {
          entry.state = outcome.state
          entry.stop = outcome.stop
          entry.evidence = this.#validEvidence(outcome.evidence ?? []) ? outcome.evidence ?? [] : []
          if (decision.confirmedOutcome) this.#recordOutcome(decision.confirmedOutcome, attempt, planned, step, entry)
          continue
        }
      }
      this.#recordOutcome(outcome, attempt, planned, step, entry)
    }

    if (!step.operations.some(operation => operation.state === 'confirmed')
      || !planned.postconditions.every(id => step.postconditions.some(item => item.id === id))
      || !planned.expectations.every(id => step.expectations.some(item => item.id === id))) {
      this.#fail({ code: 'incomplete-step', reason: 'Required step evidence is incomplete' }, location)
    }
    step.state = 'verified'
  }

  async #executeOperation(operation: Operation, attempt: OperationAttempt): Promise<OperationOutcome> {
    try {
      return structuredClone(await this.#target.execute(structuredClone(operation), { ...attempt }))
    } catch {
      return {
        state: operation.effect === 'write' ? 'uncertain' : 'stopped',
        stop: { code: 'target-error', reason: 'The target could not report the operation outcome' },
      }
    }
  }

  async #recover(stop: Stop, location: OperationLocation, attempt?: OperationAttempt, operation?: Operation): Promise<RecoveryDecision | undefined> {
    const fullStop: RunStop = {...stop, location}
    if (this.#recoveries.length >= 40) {
      this.#recordStop({code: 'recovery-budget-exhausted', reason: 'The recovery proposal budget was exhausted'}, location)
      return undefined
    }
    if (!this.#target.reconcile || this.#mismatch) {
      this.#recordStop(stop, location)
      return undefined
    }
    let decision: RecoveryDecision
    try {
      decision = structuredClone(await this.#target.reconcile({stop: {...stop}, ...(attempt ? {attempt} : {}), ...(operation ? {operation} : {}), progress: this.progress}))
    } catch {
      decision = {mode: 'stop', reason: {code: 'reconciliation-error', reason: 'The target could not reconcile the stopped operation'}, evidence: []}
    }
    const evidenceValid = decision.evidence.every(ref => ref.runId === this.#runId && !!ref.id.trim())
    if (!evidenceValid || (decision.mode !== 'stop' && decision.evidence.length === 0)) {
      decision = {mode: 'stop', reason: {code: 'invalid-recovery-evidence', reason: 'Recovery did not retain valid evidence'}, evidence: []}
    }
    this.#recoveries.push({stop: fullStop, decision: decision.mode, evidence: evidenceValid ? decision.evidence : []})
    if (decision.mode === 'stop') {
      this.#recordStop(decision.reason, location)
      return decision
    }
    return decision
  }

  #recordOutcome(
    outcome: OperationOutcome, attempt: OperationAttempt, planned: Step, step: StepEntry, entry: OperationEntry,
  ): void {
    const evidence = outcome.evidence ?? []
    const accepted = this.#validEvidence(evidence)
    entry.evidence = accepted ? evidence : []
    if ('stop' in outcome) {
      entry.state = outcome.state
      entry.stop = accepted ? outcome.stop : { code: 'invalid-evidence', reason: 'Stop evidence does not belong to this run' }
      this.#fail(entry.stop, attempt)
    }

    if (!accepted || evidence.length === 0
      || (outcome.state === 'mismatch' && !planned.expectations.includes(outcome.expectationId))
      || (outcome.state === 'confirmed' && (
        outcome.postconditions?.some(id => !planned.postconditions.includes(id))
        || outcome.expectations?.some(id => !planned.expectations.includes(id))))) {
      entry.state = entry.operation.effect === 'write' ? 'uncertain' : 'stopped'
      entry.stop = { code: 'invalid-evidence', reason: 'The operation outcome lacks valid evidence for this step' }
      this.#fail(entry.stop, attempt)
    }

    if (outcome.state === 'mismatch') {
      entry.state = 'stopped'
      this.#mismatch ??= { location: attempt, expectationId: outcome.expectationId, reason: outcome.reason, evidence }
      throw new RunExecutionError(outcome.reason)
    }
    entry.state = 'confirmed'
    for (const id of outcome.postconditions ?? []) step.postconditions.push({ id, evidence })
    for (const id of outcome.expectations ?? []) step.expectations.push({ id, evidence })
  }

  #validEvidence(refs: readonly EvidenceRef[]): boolean {
    return refs.every(ref => ref.runId === this.#runId && ref.id.trim().length > 0)
  }

  interrupt(stop: Stop): void {
    if (!this.#result) this.#recordStop(stop)
  }

  async finish(timeoutMs?: number): Promise<RunResult> {
    if (!this.#result) {
      if (this.#active && !this.#mismatch) {
        this.#recordStop({ code: 'interrupted', reason: 'The run ended during an active call' })
      }
      // An already-started operation can still return a confirmed mismatch while it settles.
      const settled = this.#active?.catch(() => undefined) ?? Promise.resolve()
      if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 0)) {
        throw new RunExecutionError('Invalid finish timeout')
      }
      this.#result = timeoutMs === undefined ? settled.then(() => this.#finalResult()) : new Promise(resolve => {
        const timer = setTimeout(() => resolve(this.#finalResult()), timeoutMs)
        void settled.then(() => { clearTimeout(timer); resolve(this.#finalResult()) })
      })
    }
    return structuredClone(await this.#result)
  }

  #finalResult(): RunResult {
    if (this.#calls.length === 0) {
      this.#recordStop({ code: 'no-calls', reason: 'No calls were executed' })
    }
    let coverage: CoverageResult | undefined
    try {
      coverage = structuredClone(this.#target.checkCoverage(this.progress))
    } catch {
      this.#recordStop({ code: 'coverage-error', reason: 'The target could not determine coverage' })
    }
    let replay: ReturnType<NonNullable<ExecutionTarget['replayTrace']>>
    try { replay = this.#target.replayTrace?.(this.progress) } catch { replay = undefined }
    const result = { progress: this.progress, coverage, ...(replay ? {replay} : {}) }
    if (this.#mismatch) return { ...result, verdict: 'failed' }
    const complete = !this.#stop && coverage?.status === 'complete'
      && this.#calls.every(call => call.state === 'completed')
    return { ...result, verdict: complete ? 'passed' : 'inconclusive' }
  }
}

function matchesSource(text: string, { start, end }: SourceSpan, quote: string): boolean {
  return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start
    && end <= text.length && !!quote.trim() && text.slice(start, end) === quote
}

function validContract(source: CallSource, contract: RunContract, calls: readonly CallProgress[]): boolean {
  const steps = new Set(contract.steps.map(step => step.id))
  if (steps.size === 0 || steps.size !== contract.steps.length || [...steps].some(id => !id.trim())) return false
  if (source.kind === 'act' && contract.steps.some(step => step.expectations.length > 0)) return false
  if (source.kind === 'assert' && !contract.steps.some(step => step.expectations.length > 0)) return false

  const inputs = new Set<string>()
  for (const input of contract.inputs ?? []) {
    if (!input.id.trim() || inputs.has(input.id) || !matchesSource(source.text, input.span, input.quote)) return false
    inputs.add(input.id)
  }

  const covered = new Set<Step['id']>()
  for (const instruction of contract.instructions) {
    if (!matchesSource(source.text, instruction.span, instruction.quote)
      || (source.kind === 'assert' ? instruction.kind !== 'expectation' : instruction.kind === 'expectation')
      || !instruction.stepIds.length || instruction.stepIds.some(id => !steps.has(id))) return false
    for (const reference of instruction.inputRefs ?? []) {
      if (reference.callId === source.id && inputs.has(reference.inputId)) continue
      const prior = calls[reference.callId - 1]
      if (prior?.state !== 'completed' || !prior.contract?.inputs?.some(input => input.id === reference.inputId)) {
        return false
      }
    }
    for (const id of instruction.stepIds) covered.add(id)
  }
  return covered.size === steps.size
}
