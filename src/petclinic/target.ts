import type { Page } from '@playwright/test'
import { isDeepStrictEqual } from 'node:util'
import type { CallSource, ExecutionTarget, Result, RunProgress, StepProgress, Stop } from '../domain.ts'
import type { ReplayDescriptor } from '../domain.ts'
import type { LogicalRunRecord } from '../evidence.ts'
import type { ReplayCandidate, ReplayOperationSource } from '../replay.ts'
import { PetclinicBrowser } from './browser.ts'
import type { BrowserProposal, OwnerInput } from './browser.ts'
import { checkCoverage, validateFrozenContract, validateIntent } from './scenario.ts'
import type { IntentDraft } from './scenario.ts'

type Observation = Awaited<ReturnType<PetclinicBrowser['observe']>>
export interface PetclinicModel {
  interpret(source: CallSource, progress: RunProgress, signal: AbortSignal): Promise<IntentDraft>
  propose(step: StepProgress, observation: Observation, progress: RunProgress, signal: AbortSignal): Promise<BrowserProposal | null>
}

type PendingProposal = Readonly<{proposal: BrowserProposal; replay: ReplayDescriptor}>

function sameSource(saved: CallSource | undefined, current: CallSource): boolean {
  return !!saved && saved.id === current.id && saved.kind === current.kind && saved.text === current.text
}

function fieldForExpectation(id: string): 'name' | 'address' | 'city' | 'telephone' | undefined {
  return ['name', 'address', 'city', 'telephone'].includes(id) ? id as 'name' | 'address' | 'city' | 'telephone' : undefined
}

function replayDescriptor(operation: ReplayOperationSource | undefined): ReplayDescriptor | undefined {
  return operation?.action
}

/** 次の操作の選択をモデルに委ね、対象境界が提案を検証する。 */
export async function createPetclinicTarget(page: Page, record: Pick<LogicalRunRecord, 'runId' | 'append'>, progress: () => RunProgress,
  origin: string, input: OwnerInput, model: PetclinicModel | undefined, deadlineReached: () => boolean,
  replayCandidate?: ReplayCandidate) {
  const browser = await PetclinicBrowser.attach(page, origin, record, input, {serviceWorkers: 'block'})
  const modelController = new AbortController()
  const pending = new Map<string, PendingProposal>()
  const verifiedReplayCalls = new Set<number>()
  let count = 0
  const stop = (reason: string): Result<never, Stop> => ({ok: false, error: {code: 'model-error', reason}})
  const target: ExecutionTarget = {
    async prepareCall(source, current) {
      const saved = replayCandidate?.calls[source.id - 1]
      if (sameSource(saved?.source, source)) {
        const checked = validateFrozenContract(source, saved!.contract, current)
        if (checked.ok) {
          verifiedReplayCalls.add(source.id)
          return checked
        }
        if (!model) return stop('Saved Encore contract does not match the source meaning')
      }
      if (!model) return stop('No valid Encore operation or AI model is available for this source')
      try { return validateIntent(source, await model.interpret(source, current, modelController.signal), current) }
      catch { return stop('Could not interpret the scenario') }
    },
    async nextOperation(step, current) {
      try {
        const planned = current.calls.at(-1)?.contract?.steps.find(item => item.id === step.id)
        if (!planned) return stop('The active step is unavailable')
        if (planned.postconditions.every(id => step.postconditions.some(item => item.id === id))
          && planned.expectations.every(id => step.expectations.some(item => item.id === id))
          && step.operations.some(item => item.state === 'confirmed')) return {ok: true, value: null}
        if (++count > 40) return stop('Proposal budget exhausted')
        if (deadlineReached()) return stop('Run deadline reached')
        const observation = await browser.observe()
        if (deadlineReached()) return stop('Run deadline reached')
        const call = current.calls.at(-1)
        const replayOperation = verifiedReplayCalls.has(call?.source.id ?? -1)
          ? replayCandidate?.operations.filter(item => item.callId === call!.source.id && item.stepId === step.id)[step.operations.length]
          : undefined
        const replay = replayDescriptor(replayOperation)
        let proposal: BrowserProposal | null | undefined
        let action: ReplayDescriptor | undefined = replay
        if (replay) {
          if (replay.kind === 'click' || replay.kind === 'fill') {
            const candidate = observation.candidates.find(item => item.role === replay.locator.role && item.name === replay.locator.name)
            if (!candidate) return stop('Cached Playwright locator is not present in the current observation')
            if (replay.kind === 'click') proposal = {action: 'click', candidateId: candidate.id, observationId: observation.id}
            else proposal = {action: 'fill', candidateId: candidate.id, observationId: observation.id, field: replay.inputRef.inputId as keyof OwnerInput}
          } else if (replay.kind === 'expect-count' && replay.expectationId === 'single-result') {
            proposal = {action: 'verify-search', observationId: observation.id}
          } else if (replay.kind === 'expect-text') {
            const field = fieldForExpectation(replay.expectationId)
            const header = field === 'name' ? 'Name' : field === 'address' ? 'Address' : field === 'city' ? 'City' : 'Telephone'
            const candidate = observation.candidates.find(item => item.role === 'row' && item.name.startsWith(header + ' '))
            if (!field || !candidate) return stop('Cached Playwright expectation is not present in the current observation')
            proposal = {action: 'compare', candidateId: candidate.id, observationId: observation.id, field}
          } else return stop('Cached Playwright descriptor is not supported by the Petclinic target')
        } else {
          if (!model) return stop('No model is available and no cached operation matches this step')
          proposal = await model.propose(step, observation, current, modelController.signal)
        }
        if (!proposal) return {ok: true, value: null}
        const candidate = 'candidateId' in proposal ? observation.candidates.find(item => item.id === proposal.candidateId) : undefined
        const effect = proposal.action === 'click' && candidate?.role === 'button'
          && new URL(observation.url).pathname === '/owners/new' ? 'write' : 'read'
        if (!action) action = descriptorFor(proposal, candidate, current, step)
        if (!action) return stop(`Verified ${proposal.action} operation in step ${step.id} has no source-backed Playwright descriptor`)
        pending.set(observation.id, {proposal, replay: action})
        return {ok: true, value: {id: observation.id, effect, observation: [observation.evidence], replay: action}}
      } catch { return stop('Could not obtain an operation proposal') }
    },
    execute(operation, attempt) {
      const selected = pending.get(operation.id)
      pending.delete(operation.id)
      if (!selected || !isDeepStrictEqual(selected.replay, operation.replay)) {
        return {state: 'stopped', stop: {code: 'invalid-operation', reason: 'Operation proposal or replay descriptor is missing'}}
      }
      return browser.execute(selected.proposal, progress(), attempt)
    },
    checkCoverage(current) { return checkCoverage(current) },
  }
  return {target, close: async () => { modelController.abort(); await browser.close() },
    violation: () => browser.environmentViolation, statistics: () => browser.statistics}
}

function descriptorFor(proposal: BrowserProposal, candidate: Awaited<ReturnType<PetclinicBrowser['observe']>>['candidates'][number] | undefined,
  progress: RunProgress, step: StepProgress): ReplayDescriptor | undefined {
  if (proposal.action === 'verify-search') {
    return {kind: 'expect-count', locator: {role: 'heading', name: 'Owner Information'}, expectationId: 'single-result', expectedCount: 1}
  }
  if (!candidate) return undefined
  const locator = {role: candidate.role, name: candidate.name} as const
  if (proposal.action === 'click') return {kind: 'click', locator}
  if (proposal.action === 'fill') {
    const call = progress.calls.at(-1)
    const instruction = call?.contract?.instructions.find(item => item.stepIds.includes(step.id))
    const ref = instruction?.inputRefs?.find(item => item.inputId === proposal.field)
    return ref ? {kind: 'fill', locator: {role: 'textbox', name: candidate.name}, inputRef: ref} : undefined
  }
  const expected = progress.calls.at(-1)?.contract?.expectations?.find(item => item.id === proposal.field)
  const planned = progress.calls.at(-1)?.contract?.steps.find(item => item.id === step.id)
  if (!expected || !planned?.expectations.includes(proposal.field)) return undefined
  return {kind: 'expect-text', locator: {role: 'cell', name: expected.value}, expectationId: proposal.field, expected: expected.value}
}
