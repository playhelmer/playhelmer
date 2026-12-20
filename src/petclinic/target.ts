import type { Page } from '@playwright/test'
import type { CallSource, ExecutionTarget, Result, RunProgress, StepProgress, Stop } from '../domain.ts'
import type { LogicalRunRecord } from '../evidence.ts'
import { PetclinicBrowser } from './browser.ts'
import type { BrowserProposal, OwnerInput } from './browser.ts'
import { checkCoverage, validateIntent } from './scenario.ts'
import type { IntentDraft } from './scenario.ts'

type Observation = Awaited<ReturnType<PetclinicBrowser['observe']>>
export interface PetclinicModel {
  interpret(source: CallSource, progress: RunProgress, signal: AbortSignal): Promise<IntentDraft>
  propose(step: StepProgress, observation: Observation, progress: RunProgress, signal: AbortSignal): Promise<BrowserProposal | null>
}

/** 次の操作の選択をモデルに委ね、対象境界が提案を検証する。 */
export async function createPetclinicTarget(page: Page, record: Pick<LogicalRunRecord, 'runId' | 'append'>, progress: () => RunProgress,
  origin: string, input: OwnerInput, model: PetclinicModel, deadlineReached: () => boolean) {
  const browser = await PetclinicBrowser.attach(page, origin, record, input, {serviceWorkers: 'block'})
  const modelController = new AbortController()
  const pending = new Map<string, BrowserProposal>()
  let count = 0
  const stop = (reason: string): Result<never, Stop> => ({ok: false, error: {code: 'model-error', reason}})
  const target: ExecutionTarget = {
    async prepareCall(source, current) {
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
        const proposal = await model.propose(step, observation, current, modelController.signal)
        if (!proposal) return {ok: true, value: null}
        const candidate = 'candidateId' in proposal ? observation.candidates.find(item => item.id === proposal.candidateId) : undefined
        const effect = proposal.action === 'click' && candidate?.role === 'button'
          && new URL(observation.url).pathname === '/owners/new' ? 'write' : 'read'
        pending.set(observation.id, proposal)
        return {ok: true, value: {id: observation.id, effect, observation: [observation.evidence]}}
      } catch { return stop('Could not obtain an operation proposal') }
    },
    execute(operation, attempt) {
      const proposal = pending.get(operation.id)
      pending.delete(operation.id)
      if (!proposal) return {state: 'stopped', stop: {code: 'invalid-operation', reason: 'Operation proposal is missing'}}
      return browser.execute(proposal, progress(), attempt)
    },
    checkCoverage(current) { return checkCoverage(current) },
  }
  return {target, close: async () => { modelController.abort(); await browser.close() }, violation: () => browser.environmentViolation}
}
