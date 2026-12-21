import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { CallSource, ExecutionTarget, OperationAttempt, RecoveryContext, RecoveryDecision, ReplayRunTrace, Result, RunProgress, StepProgress, Stop } from '../domain.ts'
import type { ReplayDescriptor } from '../domain.ts'
import type { LogicalRunRecord } from '../evidence.ts'
import { loadReplayFunctions } from '../replay.ts'
import type { ReplayCandidate, ReplayOperationFunction, ReplayOperationSource } from '../replay.ts'
import { loadReplay, planReplayOperations, replayStepBoundaryDifference, ReplayReuseWindow } from '../replay-cache.ts'
import type { ReplayCacheVersion, ReplayOperationFingerprint, ReplayScope } from '../replay-cache.ts'
import { PetclinicBrowser } from './browser.ts'
import type { BrowserProposal, OwnerInput } from './browser.ts'
import { checkCoverage, validateFrozenContract, validateIntent } from './scenario.ts'
import type { IntentDraft } from './scenario.ts'

type Observation = Awaited<ReturnType<PetclinicBrowser['observe']>>
export interface PetclinicModel {
  interpret(source: CallSource, progress: RunProgress, signal: AbortSignal): Promise<IntentDraft>
  propose(step: StepProgress, observation: Observation, progress: RunProgress, signal: AbortSignal): Promise<BrowserProposal | null>
}

type PendingProposal = Readonly<{proposal: BrowserProposal; replay: ReplayDescriptor; replayIndex?: number}>

function sameSource(saved: CallSource | undefined, current: CallSource): boolean {
  return !!saved && saved.id === current.id && saved.kind === current.kind && saved.text === current.text
}

function fieldForExpectation(id: string): 'name' | 'address' | 'city' | 'telephone' | undefined {
  return ['name', 'address', 'city', 'telephone'].includes(id) ? id as 'name' | 'address' | 'city' | 'telephone' : undefined
}

function headerForExpectation(field: 'name' | 'address' | 'city' | 'telephone'): string {
  return field === 'name' ? 'Name' : field === 'address' ? 'Address' : field === 'city' ? 'City' : 'Telephone'
}

function replayDescriptor(operation: ReplayOperationSource | undefined): ReplayDescriptor | undefined {
  return operation?.action
}

function currentFingerprint(calls: RunProgress['calls'], targetVersion: string) {
  return calls.map((call, index) => ({id: call.source.id, kind: call.source.kind, text: call.source.text,
    contractVersion: targetVersion,
    priorContracts: calls.slice(0, index).map(item => createHash('sha256').update(JSON.stringify(item.contract)).digest('hex')),
    inputRefs: call.contract?.instructions.flatMap(instruction => instruction.inputRefs ?? []) ?? []}))
}

function operationFingerprint(callId: number, stepId: string, operationId: string, attemptId: number, action: ReplayDescriptor,
  contract: unknown): ReplayOperationFingerprint {
  return {callId, stepId, operationId, attemptId, kind: action.kind, body: action, contract,
    inputRefs: action.kind === 'fill' ? [action.inputRef] : []}
}

/** Keep the Petclinic target's call suffix closed when its current step adds or removes operations. */
export function closeReplaySuffixForStep(window: ReplayReuseWindow, callId: number, savedOperationCount: number,
  currentOperationCount: number, stepComplete: boolean): 'operation-added' | 'operation-deleted' | undefined {
  const difference = replayStepBoundaryDifference(savedOperationCount, currentOperationCount, stepComplete)
  if (difference) window.invalidateFrom(callId)
  return difference
}

/** 次の操作の選択をモデルに委ね、対象境界が提案を検証する。 */
export async function createPetclinicTarget(page: Page, record: Pick<LogicalRunRecord, 'runId' | 'append'>, progress: () => RunProgress,
  origin: string, input: OwnerInput, model: PetclinicModel | undefined, deadlineReached: () => boolean,
  replay?: Readonly<{candidate: ReplayCandidate; revisionId: string; sourceRunId: string; scope: ReplayScope; sourceResult: import('../domain.ts').RunResult}>) {
  const incompatible = replay?.candidate.operations.find(operation => {
    if (operation.action.kind === 'expect-text') {
      const field = fieldForExpectation(operation.action.expectationId)
      return field === undefined || !('role' in operation.action.locator) || operation.action.locator.role !== 'row'
        || operation.action.locator.name !== headerForExpectation(field)
    }
    if (operation.action.kind === 'fill') return !('selector' in operation.action.locator)
      || operation.action.locator.selector !== `input[name="${operation.action.inputRef.inputId}"]`
    return false
  })
  const replayCandidate = incompatible ? undefined : replay?.candidate
  const responseEvidence = new Map<string, unknown>()
  const replayFunctions: readonly ReplayOperationFunction[] = replayCandidate ? await loadReplayFunctions(replayCandidate) : []
  const browser = await PetclinicBrowser.attach(page, origin, record, input, {serviceWorkers: 'block'})
  const modelController = new AbortController()
  const pending = new Map<string, PendingProposal>()
  const verifiedReplayCalls = new Set<number>()
  const invalidatedCalls = new Map<number, string>()
  const replayWindow = new ReplayReuseWindow(replayCandidate?.calls.length ?? 0)
  let firstDifferenceCallId: number | undefined = incompatible?.callId
  let differenceReason: string | undefined = incompatible ? 'target-descriptor-meaning-mismatch' : undefined
  let callsReplayed = 0
  let operationsReplayed = 0
  let usedModel = false
  let usedEncore = false
  let count = 0
  const stop = (reason: string): Result<never, Stop> => ({ok: false, error: {code: 'model-error', reason}})
  const invalidateFrom = (callId: number, reason: string) => {
    if (callId <= replayWindow.limit) {
      replayWindow.invalidateFrom(callId)
      firstDifferenceCallId = callId
      differenceReason = reason
    }
    invalidatedCalls.set(callId, reason)
  }
  const invalidateOperationsFrom = (callId: number, reason: string) => {
    replayWindow.invalidateFrom(callId)
    invalidatedCalls.set(callId, reason)
    if (firstDifferenceCallId === undefined) {
      firstDifferenceCallId = callId
      differenceReason = reason
    }
  }
  const compareCurrentPrefix = (source: CallSource, current: RunProgress) => {
    if (!replayCandidate) return
    const completed = current.calls.filter(call => call.source.id < source.id)
    const lookup = loadReplay(currentFingerprint(completed, replay!.scope.targetVersion), replay!.scope,
      {scope: replay!.scope, candidate: replayCandidate, sourceResult: replay!.sourceResult} satisfies ReplayCacheVersion)
    if (lookup.kind !== 'hit') {
      invalidateFrom(1, lookup.kind === 'invalid' ? 'invalid-cache' : 'scope-mismatch')
      return
    }
    if (lookup.reusablePrefix < completed.length) {
      invalidateFrom(lookup.reusablePrefix + 1, lookup.firstDifference === undefined ? 'call-prefix-mismatch' : 'call-prefix-diff')
    }
    for (const call of current.calls) {
      if (call.source.id > source.id) break
      const saved = replayCandidate.calls[call.source.id - 1]
      if (!saved || !sameSource(saved.source, call.source)) {
        invalidateFrom(call.source.id, saved ? 'call-changed' : 'call-added')
        break
      }
      if (call.source.id < source.id && call.contract && !isDeepStrictEqual(saved.contract, call.contract)) {
        invalidateFrom(call.source.id, 'contract-changed')
        break
      }
    }
    if (source.id > replayCandidate.calls.length) invalidateFrom(source.id, 'call-added')
  }
  const target: ExecutionTarget = {
    async reconcile(context: RecoveryContext): Promise<RecoveryDecision> {
      if (deadlineReached()) return {mode: 'stop', reason: {code: 'deadline', reason: 'Run deadline reached'}, evidence: []}
      const call = context.progress.calls.at(-1)
      const callId = context.attempt?.callId ?? call?.source.id
      if (callId !== undefined) {
        invalidateOperationsFrom(callId, 'replay-stopped-for-recovery')
      }
      const reconciled = await browser.reconcileSubmission()
      if (reconciled.state === 'uncertain') {
        return {mode: 'stop', reason: {code: 'submission-unconfirmed', reason: reconciled.reason}, evidence: reconciled.evidence}
      }
      if (reconciled.state === 'registered' && context.attempt?.stepId === 'register' && context.operation?.effect === 'write') {
        const planned = call?.contract?.steps.find(step => step.id === context.attempt?.stepId)
        if (!planned) return {mode: 'stop', reason: {code: 'registration-contract-missing', reason: 'The stopped registration has no source-backed contract'}, evidence: reconciled.evidence}
        return {mode: 'continue', evidence: reconciled.evidence,
          confirmedOutcome: {state: 'confirmed', evidence: reconciled.evidence, postconditions: planned.postconditions}}
      }
      if (!model) return {mode: 'stop', reason: {code: 'ai-disabled', reason: 'The stopped operation cannot continue without AI'}, evidence: reconciled.evidence}
      return {mode: 'continue', evidence: reconciled.evidence}
    },
    async prepareCall(source, current) {
      compareCurrentPrefix(source, current)
      const saved = replayCandidate?.calls[source.id - 1]
      if (replayWindow.canReuseCall(source.id) && sameSource(saved?.source, source)) {
        const checked = validateFrozenContract(source, saved!.contract, current)
        if (checked.ok) {
          verifiedReplayCalls.add(source.id)
          callsReplayed++
          usedEncore = true
          return checked
        }
        invalidateFrom(source.id, 'contract-meaning-changed')
        if (!model) return stop('Saved Encore contract does not match the source meaning')
      }
      if (!model) return stop('No valid Encore operation or AI model is available for this source')
      usedModel = true
      try { return validateIntent(source, await model.interpret(source, current, modelController.signal), current) }
      catch { return stop('Could not interpret the scenario') }
    },
    async nextOperation(step, current) {
      try {
        const call = current.calls.at(-1)
        const planned = current.calls.at(-1)?.contract?.steps.find(item => item.id === step.id)
        if (!planned) return stop('The active step is unavailable')
        const stepComplete = planned.postconditions.every(id => step.postconditions.some(item => item.id === id))
          && planned.expectations.every(id => step.expectations.some(item => item.id === id))
          && step.operations.some(item => item.state === 'confirmed')
        if (call && verifiedReplayCalls.has(call.source.id) && !invalidatedCalls.has(call.source.id)) {
          const savedCount = replayCandidate?.operations.filter(item => item.callId === call.source.id && item.stepId === step.id).length ?? 0
          const boundaryDifference = closeReplaySuffixForStep(replayWindow, call.source.id, savedCount, step.operations.length, stepComplete)
          if (boundaryDifference === 'operation-deleted') {
            invalidateOperationsFrom(call.source.id, 'operation-deleted-at-step-completion')
          } else if (boundaryDifference === 'operation-added') {
            invalidateOperationsFrom(call.source.id, 'operation-added-after-saved-suffix')
          }
        }
        if (stepComplete) return {ok: true, value: null}
        if (++count > 40) return stop('Proposal budget exhausted')
        if (deadlineReached()) return stop('Run deadline reached')
        const observation = await browser.observe()
        if (deadlineReached()) return stop('Run deadline reached')
        let replayOperation: ReplayOperationSource | undefined
        if (verifiedReplayCalls.has(call?.source.id ?? -1) && !invalidatedCalls.has(call!.source.id)) {
          const savedOperations = replayCandidate?.operations.filter(item => item.callId === call!.source.id && item.stepId === step.id) ?? []
          const contract = call!.contract
          const savedFingerprints = savedOperations.map(item => operationFingerprint(item.callId, item.stepId, item.operationId,
            item.attemptId, item.action, replayCandidate!.calls[item.callId - 1]!.contract))
          const currentFingerprints = step.operations.flatMap(item => item.operation.replay
            ? [operationFingerprint(call!.source.id, step.id, item.operation.id, item.attemptId, item.operation.replay, contract)] : [])
          if (currentFingerprints.length !== step.operations.length) {
            invalidateOperationsFrom(call!.source.id, 'current-operation-without-descriptor')
          } else {
            const diff = planReplayOperations(savedFingerprints, currentFingerprints)
            if (diff.reusablePrefix !== currentFingerprints.length) invalidateOperationsFrom(call!.source.id, diff.kind === 'diverged' ? diff.reason : 'operation-prefix-mismatch')
            else replayOperation = savedOperations[step.operations.length]
          }
        }
        const replay = replayDescriptor(replayOperation)
        let replayIndex: number | undefined
        let proposal: BrowserProposal | null | undefined
        let action: ReplayDescriptor | undefined = replay
        if (replay) {
          replayIndex = replayCandidate!.operations.indexOf(replayOperation!)
          if (replay.kind === 'click' || replay.kind === 'fill') {
            const locator = replay.locator
            let candidate: Observation['candidates'][number] | undefined
            if (replay.kind === 'fill' && 'selector' in locator) {
              candidate = observation.candidates.find(item => item.role === 'textbox' && item.field === replay.inputRef.inputId)
            } else if ('role' in locator) {
              candidate = observation.candidates.find(item => item.role === locator.role && item.name === locator.name)
            }
            if (!candidate) {
              invalidateOperationsFrom(call!.source.id, 'cached-locator-not-present')
              if (!model) return stop('Cached Playwright locator is not present in the current observation')
            } else if (replay.kind === 'click') proposal = {action: 'click', candidateId: candidate.id, observationId: observation.id}
            else proposal = {action: 'fill', candidateId: candidate.id, observationId: observation.id, field: replay.inputRef.inputId as keyof OwnerInput}
          } else if (replay.kind === 'expect-count' && replay.expectationId === 'single-result') {
            proposal = {action: 'verify-search', observationId: observation.id}
          } else if (replay.kind === 'expect-text') {
            const field = fieldForExpectation(replay.expectationId)
            const header = field ? headerForExpectation(field) : '\u0000'
            const candidate = observation.candidates.find(item => item.role === 'row' && item.name.startsWith(header + ' '))
            if (!field || !candidate) {
              invalidateOperationsFrom(call!.source.id, 'cached-expectation-not-present')
              if (!model) return stop('Cached Playwright expectation is not present in the current observation')
            } else proposal = {action: 'compare', candidateId: candidate.id, observationId: observation.id, field}
          } else return stop('Cached Playwright descriptor is not supported by the Petclinic target')
        } else {
          if (!model) return stop('No model is available and no cached operation matches this step')
          const nextExpectation = call?.contract?.steps.find(item => item.id === step.id)?.expectations[step.operations.length]
          if (call?.source.kind === 'assert' && nextExpectation) {
            // A source-validated assertion has one unambiguous next field. Keep proposal
            // selection deterministic so a model cannot repeat an already checked field.
            if (nextExpectation === 'single-result') proposal = {action: 'verify-search', observationId: observation.id}
            else {
              const field = nextExpectation === 'name' ? 'name' : nextExpectation === 'address' ? 'address'
                : nextExpectation === 'city' ? 'city' : nextExpectation === 'telephone' ? 'telephone' : undefined
              const header = field ? headerForExpectation(field) : undefined
              const candidate = header && observation.candidates.find(item => item.role === 'row' && item.name.startsWith(header + ' '))
              if (!field || !candidate) return stop('Expected detail field is not present in the current observation')
              proposal = {action: 'compare', candidateId: candidate.id, observationId: observation.id, field}
            }
          } else {
            usedModel = true
            proposal = await model.propose(step, observation, current, modelController.signal)
          }
        }
        if (!proposal && replay && model) {
          usedModel = true
          action = undefined
          replayIndex = undefined
          proposal = await model.propose(step, observation, current, modelController.signal)
        }
        if (!proposal) return {ok: true, value: null}
        const candidate = 'candidateId' in proposal ? observation.candidates.find(item => item.id === proposal.candidateId) : undefined
        const effect = proposal.action === 'click' && candidate?.role === 'button'
          && new URL(observation.url).pathname === '/owners/new' ? 'write' : 'read'
        const descriptor = descriptorFor(proposal, candidate, current, step)
        if (action && (proposal.action === 'verify-search' || step.id === 'search' && proposal.action === 'click'
          || action.kind === 'click' && action.capture) && !isDeepStrictEqual(action, descriptor)) {
          return stop('Cached search descriptor differs from the current target contract')
        }
        if (!action) action = descriptor
        if (!action) return stop(`Verified ${proposal.action} operation in step ${step.id} has no source-backed Playwright descriptor`)
        const operationId = `${call!.source.id}:${step.id}:${step.operations.length + 1}`
        pending.set(operationId, {proposal, replay: action, ...(replayIndex === undefined ? {} : {replayIndex})})
        return {ok: true, value: {id: operationId, effect, observation: [observation.evidence], replay: action}}
      } catch { return stop('Could not obtain an operation proposal') }
    },
    async execute(operation, attempt) {
      const selected = pending.get(operation.id)
      pending.delete(operation.id)
      if (!selected || !isDeepStrictEqual(selected.replay, operation.replay)) {
        return {state: 'stopped', stop: {code: 'invalid-operation', reason: 'Operation proposal or replay descriptor is missing'}}
      }
      const runStandardCode = selected.replayIndex === undefined ? undefined
        : () => replayFunctions[selected.replayIndex!]!(page, expect, 10000, responseEvidence)
      const outcome = await browser.execute(selected.proposal, progress(), attempt, runStandardCode)
      if (selected.replayIndex !== undefined) {
        if (outcome.state === 'confirmed') operationsReplayed++
        else invalidateOperationsFrom(attempt.callId, 'operation-not-confirmed')
      }
      return outcome
    },
    checkCoverage(current) { return checkCoverage(current) },
    replayTrace(current): ReplayRunTrace {
      const path = usedEncore ? (usedModel ? 'mixed' : 'encore') : 'ai'
      const candidateOperationCount = replayCandidate?.operations.length ?? 0
      const candidateCallCount = replayCandidate?.calls.length ?? 0
      if (replayCandidate && current.calls.length < replayCandidate.calls.length && firstDifferenceCallId === undefined) {
        firstDifferenceCallId = current.calls.length + 1
        differenceReason = 'call-deleted'
      }
      const status = current.mismatch ? 'mismatch'
        : current.stop || incompatible || (replay && (operationsReplayed !== candidateOperationCount
          || current.calls.length !== candidateCallCount)) ? 'stopped'
        : replayCandidate && !usedModel && operationsReplayed === candidateOperationCount && callsReplayed === candidateCallCount
          ? 'verified' : 'unverified'
      return { ...(replay ? {revisionId: replay.revisionId, sourceRunId: replay.sourceRunId} : {}), currentRunId: current.runId,
        path, status, callsReplayed, operationsReplayed,
        ...(firstDifferenceCallId === undefined ? {} : {firstDifferenceCallId, differenceReason}) }
    },
  }
  return {target, reconcile: () => browser.reconcileSubmission(),
    close: async () => { modelController.abort(); await browser.close() },
    violation: () => browser.environmentViolation, statistics: () => browser.statistics}
}

function descriptorFor(proposal: BrowserProposal, candidate: Awaited<ReturnType<PetclinicBrowser['observe']>>['candidates'][number] | undefined,
  progress: RunProgress, step: StepProgress): ReplayDescriptor | undefined {
  if (proposal.action === 'verify-search') {
    const search = progress.calls.find(call => call.steps.some(item => item.id === 'search'))
    if (!search) return undefined
    return {kind: 'expect-count', locator: {selector: '#owners'}, expectationId: 'single-result', expectedCount: 1,
      response: {sourceCallId: search.source.id, sourceStepId: 'search', redirectPathPattern: '^/owners/[0-9]+$',
        table: '#owners', header: ':scope > thead > tr', body: ':scope > tbody', columns: 5,
        rowLinkPathPattern: '^/owners/[0-9]+$'}}
  }
  if (!candidate) return undefined
  const locator = {role: candidate.role, name: candidate.name} as const
  if (proposal.action === 'click') {
    if (step.id === 'search' && candidate.role === 'button' && candidate.formMethod === 'GET') {
      const instruction = progress.calls.at(-1)?.contract?.instructions.find(item => item.stepIds.includes(step.id))
      const inputRef = instruction?.inputRefs?.find(ref => ref.inputId === 'lastName')
      return inputRef ? {kind: 'click', locator, capture: {path: '/owners', query: 'lastName', inputRef}} : undefined
    }
    return {kind: 'click', locator}
  }
  if (proposal.action === 'fill') {
    const call = progress.calls.at(-1)
    const instruction = call?.contract?.instructions.find(item => item.stepIds.includes(step.id))
    const ref = instruction?.inputRefs?.find(item => item.inputId === proposal.field)
    return ref ? {kind: 'fill', locator: {selector: `input[name="${proposal.field}"]`}, inputRef: ref} : undefined
  }
  const expected = progress.calls.at(-1)?.contract?.expectations?.find(item => item.id === proposal.field)
  const planned = progress.calls.at(-1)?.contract?.steps.find(item => item.id === step.id)
  if (!expected || !planned?.expectations.includes(proposal.field)) return undefined
  return {kind: 'expect-text', locator: {role: 'row', name: headerForExpectation(proposal.field)}, expectationId: proposal.field, expected: expected.value}
}
