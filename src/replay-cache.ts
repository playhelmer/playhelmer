import { createHash } from 'node:crypto'

/** Identity and compatibility inputs for one reusable PlayHelmer test asset. */
export type ReplayScope = Readonly<{
  tenant: string
  project: string
  specPath: string
  testPath: readonly string[]
  environmentProfile: string
  formatVersion: number
  targetVersion: string
}>

export type ReplayInputReference = Readonly<{ callId: number; inputId: string }>
export type ReplayCallFingerprint = Readonly<{
  id: number
  kind: 'act' | 'assert'
  text: string
  contractVersion: string
  priorContracts: readonly string[]
  inputRefs: readonly ReplayInputReference[]
}>

export type ReplayDiff =
  | Readonly<{ kind: 'match'; reusablePrefix: number }>
  | Readonly<{ kind: 'diverged'; reusablePrefix: number; firstDifference: number; reason: 'call-added' | 'call-deleted' | 'call-changed' | 'operation-added' | 'operation-deleted' | 'operation-changed' }>

function canonicalPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//, '')
}

/** Removes Playwright's empty root and file-title entries from the suite identity. */
export function replayTestPath(titlePath: readonly string[], specPath: string): readonly string[] {
  if (!Array.isArray(titlePath) || typeof specPath !== 'string') throw new TypeError('Invalid Playwright test path')
  const file = canonicalPath(specPath)
  // Playwright titlePath starts with the empty root title, followed by the file suite.
  // Only that structural file entry is metadata; a same-named describe/test title is user identity.
  const fileIndex = titlePath[0] === '' ? 1 : 0
  return titlePath.filter((item, index) => typeof item === 'string' && item.trim().length > 0
    && !(index === fileIndex && canonicalPath(item) === file))
}

function validString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/** Hashes test identity and all compatibility dimensions using unambiguous JSON tuple encoding. */
export function createReplayKey(scope: ReplayScope): string {
  if (!scope || !validString(scope.tenant) || !validString(scope.project) || !validString(scope.specPath)
    || !Array.isArray(scope.testPath) || !scope.testPath.length || !scope.testPath.every(validString)
    || !validString(scope.environmentProfile) || !Number.isSafeInteger(scope.formatVersion) || scope.formatVersion < 1
    || !validString(scope.targetVersion)) throw new TypeError('Invalid replay scope')
  const key = [scope.tenant, scope.project, canonicalPath(scope.specPath),
    [...scope.testPath], scope.environmentProfile, scope.formatVersion, scope.targetVersion]
  return createHash('sha256').update(JSON.stringify(key)).digest('hex')
}

function normalizeText(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

function validCalls(calls: readonly ReplayCallFingerprint[]): boolean {
  if (!Array.isArray(calls)) return false
  return calls.every((call, index) => !!call && Number.isSafeInteger(call.id) && call.id === index + 1
    && (call.kind === 'act' || call.kind === 'assert') && typeof call.text === 'string'
    && validString(call.contractVersion) && Array.isArray(call.priorContracts)
    && call.priorContracts.every(validString) && Array.isArray(call.inputRefs)
    && call.inputRefs.every((ref: ReplayInputReference) => !!ref && Number.isSafeInteger(ref.callId) && ref.callId > 0
      && ref.callId <= call.id && validString(ref.inputId)))
}

function sameCall(a: ReplayCallFingerprint, b: ReplayCallFingerprint): boolean {
  return a.id === b.id && a.kind === b.kind && normalizeText(a.text) === normalizeText(b.text)
    && a.contractVersion === b.contractVersion
    && JSON.stringify(a.priorContracts) === JSON.stringify(b.priorContracts)
    && JSON.stringify(a.inputRefs) === JSON.stringify(b.inputRefs)
}

/**
 * Returns the longest equal prefix and the first divergence. A shorter current list
 * represents a tail deletion, which callers must check at test completion.
 */
export function planReplayCalls(saved: readonly ReplayCallFingerprint[], current: readonly ReplayCallFingerprint[]): ReplayDiff {
  if (!validCalls(saved) || !validCalls(current)) throw new TypeError('Invalid replay call sequence')
  const common = Math.min(saved.length, current.length)
  for (let index = 0; index < common; index++) {
    if (!sameCall(saved[index]!, current[index]!)) {
      return {kind: 'diverged', reusablePrefix: index, firstDifference: index,
        reason: 'call-changed'}
    }
  }
  if (saved.length === current.length) return {kind: 'match', reusablePrefix: common}
  if (saved.length > current.length) return {kind: 'diverged', reusablePrefix: common, firstDifference: common, reason: 'call-deleted'}
  return {kind: 'diverged', reusablePrefix: common, firstDifference: common, reason: 'call-added'}
}

export type ReplayOperationFingerprint = Readonly<{
  callId: number
  stepId: string
  operationId: string
  attemptId: number
  kind: string
  body: unknown
  contract: unknown
  inputRefs: readonly ReplayInputReference[]
}>

/** Monotonic call suffix cutoff shared by call and operation divergence paths. */
export class ReplayReuseWindow {
  #limit: number
  constructor(initialLimit: number) { this.#limit = initialLimit }
  canReuseCall(callId: number): boolean { return callId > 0 && callId <= this.#limit }
  invalidateFrom(callId: number): void {
    if (Number.isSafeInteger(callId) && callId > 0) this.#limit = Math.min(this.#limit, callId - 1)
  }
  get limit(): number { return this.#limit }
}

/** Detect when a target step consumes too many saved operations or completes too early. */
export function replayStepBoundaryDifference(savedOperationCount: number, currentOperationCount: number,
  stepComplete: boolean): 'operation-added' | 'operation-deleted' | undefined {
  if (!Number.isSafeInteger(savedOperationCount) || savedOperationCount < 0
    || !Number.isSafeInteger(currentOperationCount) || currentOperationCount < 0) throw new TypeError('Invalid replay operation count')
  if (stepComplete && currentOperationCount < savedOperationCount) return 'operation-deleted'
  if (!stepComplete && currentOperationCount >= savedOperationCount) return 'operation-added'
  return undefined
}

/** Operation-level ordered diff; a tail deletion is reported at its first absent index. */
export function planReplayOperations(saved: readonly ReplayOperationFingerprint[], current: readonly ReplayOperationFingerprint[]): ReplayDiff {
  if (!Array.isArray(saved) || !Array.isArray(current)) throw new TypeError('Invalid replay operation sequence')
  const valid = (item: ReplayOperationFingerprint, index: number, list: readonly ReplayOperationFingerprint[]) => !!item
    && Number.isSafeInteger(item.callId) && item.callId > 0 && validString(item.stepId) && validString(item.operationId)
    && Number.isSafeInteger(item.attemptId) && item.attemptId > 0 && validString(item.kind)
    && Array.isArray(item.inputRefs) && item.inputRefs.every((ref: ReplayInputReference) => !!ref
      && Number.isSafeInteger(ref.callId) && ref.callId > 0 && ref.callId <= item.callId && validString(ref.inputId))
    && (index === 0 || list[index - 1]!.callId <= item.callId)
  if (!saved.every(valid) || !current.every(valid)) throw new TypeError('Invalid replay operation sequence')
  const common = Math.min(saved.length, current.length)
  for (let index = 0; index < common; index++) {
    const left = saved[index]!
    const right = current[index]!
    if (JSON.stringify(left) !== JSON.stringify(right)) {
      return {kind: 'diverged', reusablePrefix: index, firstDifference: index, reason: 'operation-changed'}
    }
  }
  if (saved.length === current.length) return {kind: 'match', reusablePrefix: common}
  return {kind: 'diverged', reusablePrefix: common, firstDifference: common,
    reason: saved.length > current.length ? 'operation-deleted' : 'operation-added'}
}

/** Old-run references can never authorize an operation in the current run. */
export function canReuseOperation(input: Readonly<{
  runId: string
  requiredEvidence: readonly Readonly<{runId: string; id: string}>[]
  currentEvidence: ReadonlySet<string>
  preconditionsVerified: boolean
}>): boolean {
  return validString(input.runId) && input.preconditionsVerified && Array.isArray(input.requiredEvidence)
    && input.requiredEvidence.every(ref => ref.runId === input.runId && validString(ref.id)
      && input.currentEvidence.has(ref.id))
}

import type { RunResult } from './domain.ts'
import { validateReplayCandidate, type ReplayCandidate } from './replay.ts'

export type ReplayCacheVersion = Readonly<{
  scope: ReplayScope
  candidate: ReplayCandidate
  sourceResult: RunResult
}>
export type ReplayLookup =
  | Readonly<{kind: 'miss'; reason: 'no-version' | 'scope-mismatch'}>
  | Readonly<{kind: 'invalid'; reason: 'invalid-scope' | 'invalid-candidate' | 'invalid-calls'}>
  | Readonly<{kind: 'hit'; candidate: ReplayCandidate; reusablePrefix: number; firstDifference?: number}>

function candidateCalls(candidate: ReplayCandidate, targetVersion: string): ReplayCallFingerprint[] {
  return candidate.calls.map(({source, contract}, index) => ({id: source.id, kind: source.kind, text: source.text,
    contractVersion: targetVersion,
    priorContracts: candidate.calls.slice(0, index).map(item => createHash('sha256').update(JSON.stringify(item.contract)).digest('hex')),
    inputRefs: contract.instructions.flatMap(instruction => instruction.inputRefs ?? []),
  }))
}

/** Lookup checks the active scope and authoritative origin run before returning a reusable prefix. */
export function loadReplay(currentCalls: readonly ReplayCallFingerprint[], scope: ReplayScope,
  version: ReplayCacheVersion | null): ReplayLookup {
  try { createReplayKey(scope) } catch { return {kind: 'invalid', reason: 'invalid-scope'} }
  if (!validCalls(currentCalls)) return {kind: 'invalid', reason: 'invalid-calls'}
  if (!version) return {kind: 'miss', reason: 'no-version'}
  try { createReplayKey(version.scope) } catch { return {kind: 'invalid', reason: 'invalid-scope'} }
  if (createReplayKey(scope) !== createReplayKey(version.scope)) return {kind: 'miss', reason: 'scope-mismatch'}
  try {
    const candidate: unknown = version.candidate
    const sourceResult: unknown = version.sourceResult
    if (!candidate || typeof candidate !== 'object' || !sourceResult || typeof sourceResult !== 'object'
      || !('progress' in sourceResult) || !sourceResult.progress || typeof sourceResult.progress !== 'object'
      || !('runId' in sourceResult.progress) || typeof sourceResult.progress.runId !== 'string') {
      return {kind: 'invalid', reason: 'invalid-candidate'}
    }
    const stored = candidate as ReplayCandidate
    const authoritative = sourceResult as RunResult
    if (stored.formatVersion !== scope.formatVersion || stored.runId !== authoritative.progress.runId
      || !validateReplayCandidate(stored, authoritative).ok) return {kind: 'invalid', reason: 'invalid-candidate'}
    const diff = planReplayCalls(candidateCalls(stored, scope.targetVersion), currentCalls)
    return {kind: 'hit', candidate: structuredClone(stored), reusablePrefix: diff.reusablePrefix,
      ...(diff.kind === 'diverged' ? {firstDifference: diff.firstDifference} : {})}
  } catch { return {kind: 'invalid', reason: 'invalid-candidate'} }
}

export type ReplayResolution =
  | Readonly<{kind: 'replay'; requestsIssued: 0}>
  | Readonly<{kind: 'ai-required'; firstCallId: number; requestsIssued: 0}>
  | Readonly<{kind: 'inconclusive'; reason: 'cache-miss' | 'cache-mismatch' | 'invalid-cache'; firstCallId: number; requestsIssued: 0}>

/** Resolves cache availability without invoking or constructing a model connection. */
export function resolveReplayLookup(lookup: ReplayLookup, currentCallCount: number,
  aiMode: 'allowed' | 'disabled'): ReplayResolution {
  if (!Number.isSafeInteger(currentCallCount) || currentCallCount < 0) throw new TypeError('Invalid current call count')
  if (lookup.kind === 'hit' && lookup.reusablePrefix === currentCallCount && lookup.firstDifference === undefined) {
    return {kind: 'replay', requestsIssued: 0}
  }
  const reason = lookup.kind === 'invalid' ? 'invalid-cache'
    : lookup.kind === 'miss' ? 'cache-miss' : 'cache-mismatch'
  const firstCallId = lookup.kind === 'hit' ? (lookup.firstDifference ?? lookup.reusablePrefix) + 1 : 1
  return aiMode === 'allowed'
    ? {kind: 'ai-required', firstCallId, requestsIssued: 0}
    : {kind: 'inconclusive', reason, firstCallId, requestsIssued: 0}
}
