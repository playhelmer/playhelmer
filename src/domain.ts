export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E }
export type EvidenceRef = Readonly<{ runId: string; id: string }>
export type SourceSpan = Readonly<{ start: number; end: number }>
export type StepId = string
export type OperationId = string

export type CallSource = Readonly<{ id: number; kind: 'act' | 'assert'; text: string }>
export type InputReference = Readonly<{ callId: number; inputId: string }>
export type ContractInput = Readonly<{
  id: string
  value: string | number | boolean
  span: SourceSpan
  quote: string
}>

export type ContractExpectation = Readonly<{
  id: string
  value: string
  span: SourceSpan
  quote: string
  inputRefs?: readonly InputReference[]
}>

export type Instruction = Readonly<{
  kind: 'precondition' | 'action' | 'expectation'
  span: SourceSpan
  quote: string
  stepIds: readonly StepId[]
  inputRefs?: readonly InputReference[]
}>

export type Step = Readonly<{
  id: StepId
  postconditions: readonly string[]
  expectations: readonly string[]
}>

export type RunContract = Readonly<{
  instructions: readonly Instruction[]
  inputs?: readonly ContractInput[]
  expectations?: readonly ContractExpectation[]
  steps: readonly Step[]
}>

export type Operation = Readonly<{
  id: OperationId
  effect: 'read' | 'write'
  observation?: readonly EvidenceRef[]
  replay?: ReplayDescriptor
}>

export type ReplayLocator = Readonly<{ role: 'button' | 'link' | 'textbox' | 'row' | 'heading' | 'cell'; name: string }>
  | Readonly<{ selector: string }>
/** Finite, target-validated data for fixed Playwright templates. Never executable source code. */
export type ReplayResponseRule = Readonly<{
  sourceCallId: number
  sourceStepId: string
  redirectPathPattern: string
  table: string
  header: string
  body: string
  columns: number
  rowLinkPathPattern: string
}>
export type ReplayDescriptor = Readonly<
  | { kind: 'click'; locator: ReplayLocator; capture?: Readonly<{path: string; query: string; inputRef: InputReference}> }
  | { kind: 'fill'; locator: ReplayLocator; inputRef: InputReference }
  | { kind: 'expect-text'; locator: ReplayLocator; expectationId: string; expected: string }
  | { kind: 'expect-count'; locator: ReplayLocator; expectationId: string; expectedCount: number; response?: ReplayResponseRule }
>

export type OperationLocation = Readonly<{
  callId: number
  stepId?: StepId
  operationId?: OperationId
  attemptId?: number
}>

export type OperationAttempt = Readonly<{
  callId: number
  stepId: StepId
  operationId: OperationId
  attemptId: number
}>

export type Stop = Readonly<{ code: string; reason: string }>
export type RunStop = Stop & Readonly<{ location?: OperationLocation }>

export type OperationOutcome =
  | Readonly<{
      state: 'confirmed'
      evidence: readonly EvidenceRef[]
      postconditions?: readonly string[]
      expectations?: readonly string[]
    }>
  | Readonly<{ state: 'mismatch'; expectationId: string; reason: string; evidence: readonly EvidenceRef[] }>
  | Readonly<{ state: 'stopped' | 'uncertain'; stop: Stop; evidence?: readonly EvidenceRef[] }>

export type OperationProgress = Readonly<{
  operation: Operation
  attemptId: number
  startedAt: number
  state: 'started' | 'confirmed' | 'stopped' | 'uncertain'
  evidence: readonly EvidenceRef[]
  stop?: Stop
}>

export type Verification = Readonly<{ id: string; evidence: readonly EvidenceRef[] }>
export type StepProgress = Readonly<{
  id: StepId
  state: 'pending' | 'active' | 'verified' | 'stopped'
  startedAt?: number
  operations: readonly OperationProgress[]
  postconditions: readonly Verification[]
  expectations: readonly Verification[]
}>

export type CallProgress = Readonly<{
  source: CallSource
  state: 'active' | 'completed' | 'stopped'
  contract?: RunContract
  steps: readonly StepProgress[]
}>

export type Mismatch = Readonly<{
  location: OperationAttempt
  expectationId: string
  reason: string
  evidence: readonly EvidenceRef[]
}>

export type RunProgress = Readonly<{
  runId: string
  calls: readonly CallProgress[]
  stop?: RunStop
  mismatch?: Mismatch
  recoveries?: readonly RecoveryRecord[]
}>

export type RecoveryRecord = Readonly<{
  stop: RunStop
  decision: 'continue' | 'read-only' | 'stop'
  evidence: readonly EvidenceRef[]
}>

export type RecoveryContext = Readonly<{
  stop: Stop
  attempt?: OperationAttempt
  operation?: Operation
  progress: RunProgress
}>
export type RecoveryDecision = Readonly<
  | {mode: 'continue' | 'read-only'; evidence: readonly EvidenceRef[]; confirmedOutcome?: Extract<OperationOutcome, {state: 'confirmed'}>}
  | {mode: 'stop'; reason: Stop; evidence: readonly EvidenceRef[]}
>

export type ReplayRunTrace = Readonly<{
  revisionId?: string
  sourceRunId?: string
  currentRunId: string
  path: 'ai' | 'encore' | 'mixed'
  status: 'unverified' | 'verified' | 'stopped' | 'mismatch'
  callsReplayed: number
  operationsReplayed: number
  firstDifferenceCallId?: number
  differenceReason?: string
}>

export type CoverageGap = Readonly<{
  requirementId: string
  reason: string
  callId?: number
  stepId?: StepId
  expectationId?: string
}>

export type CoverageResult =
  | Readonly<{ status: 'complete' }>
  | Readonly<{ status: 'incomplete'; gaps: readonly [CoverageGap, ...CoverageGap[]] }>

export type RunResult = Readonly<{
  verdict: 'passed' | 'failed' | 'inconclusive'
  progress: RunProgress
  coverage?: CoverageResult
  replay?: ReplayRunTrace
}>

type Awaitable<T> = T | Promise<T>

/**
 * 共通実行が対象固有の解釈・操作・証拠検証を委譲する内部境界。
 * `prepareCall` は本文由来の契約を返し、`nextOperation` は契約に沿う次の操作を選ぶ責任を持つ。
 * 共通実行は操作 ID、assert 中の write、証拠参照の run 所有、step 完了を検証するが、
 * 一般的な対象の操作と個別 postcondition の意味対応までは検証しない。
 * `execute` の成功は run に属する証拠で裏付け、書き込み結果が不明な場合は `uncertain` を返す。
 * この interface は Petclinic 実装を支える現行内部契約で、第三者向け拡張 API として確定していない。
 */
export interface ExecutionTarget {
  prepareCall(source: CallSource, progress: RunProgress): Awaitable<Result<RunContract, Stop>>
  nextOperation(step: StepProgress, progress: RunProgress): Awaitable<Result<Operation | null, Stop>>
  execute(operation: Operation, attempt: OperationAttempt): Awaitable<OperationOutcome>
  reconcile?(context: RecoveryContext): Awaitable<RecoveryDecision>
  checkCoverage(progress: RunProgress): CoverageResult
  replayTrace?(progress: RunProgress): ReplayRunTrace | undefined
}
