import type { CallSource, RunProgress, StepProgress } from '../../src/domain.ts'
import type { BrowserProposal } from '../../src/petclinic/browser.ts'
import type { IntentDraft } from '../../src/petclinic/scenario.ts'
import type { PetclinicModel } from '../../src/petclinic/target.ts'

const endpoint = 'https://api.openai.com/v1/responses'
const modelName = 'gpt-6-luna'
const deadlineMs = 20_000

export type ModelFailure = 'timeout' | 'aborted' | 'network' | 'http' | 'authentication' | 'configuration' | 'rate-limit' | 'budget' | 'refusal' | 'incomplete' | 'invalid-json' | 'invalid-output'
export type InvalidOutputDetail = 'intent-root-shape' | 'intent-unsupported-shape' | 'intent-empty' | 'instruction-shape' | 'instruction-quote-not-found' | 'instruction-quote-ambiguous' | 'input-ref-shape' | 'input-shape' | 'input-quote-not-found' | 'input-quote-ambiguous' | 'input-value-quote' | 'duplicate-input-id' | 'proposal-shape' | 'proposal-choice-not-allowed' | 'no-allowed-choice' | 'proposal-observation-mismatch' | 'proposal-candidate-missing' | 'proposal-action-role' | 'proposal-field-mismatch' | 'expectation-shape'
export type ModelEvent = Readonly<{
  kind: 'model-request'
  operation: 'interpret' | 'propose'
  model: string
  responseId?: string
  classification: 'completed' | ModelFailure
  detail?: InvalidOutputDetail
  inputTokens?: number
  cachedInputTokens?: number
  outputTokens?: number
}>
export type ModelStatistics = Readonly<{
  connectionCreations: number
  apiKeyReads: number
  requests: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  missingUsage: number
  failures: Readonly<Record<ModelFailure, number>>
}>

export class OpenAIModelError extends Error {
  readonly classification: ModelFailure
  readonly detail?: InvalidOutputDetail
  constructor(classification: ModelFailure, detail?: InvalidOutputDetail) {
    super(`Model request ${classification}`)
    this.name = 'OpenAIModelError'
    this.classification = classification
    this.detail = detail
  }
}

type OpenAIOptions = {
  /** Evaluated only after an AI method is called. */
  apiKey?: () => string | undefined
  fetcher?: typeof fetch
  timeoutMs?: number
  maxRequests?: number
  onEvent?: (event: ModelEvent) => void
}

const schema = (name: string, properties: Record<string, unknown>, required: string[]) => ({
  type: 'json_schema', name, strict: true,
  schema: {type: 'object', properties, required, additionalProperties: false},
})

const intentFormat = schema('scenario_intent', {
  instructions: {type: 'array', items: {type: 'object', properties: {
    predicate: {type: 'string', enum: ['absence', 'open-form', 'register', 'search', 'unique', 'name-address', 'city-phone', 'details', 'detail-name', 'detail-address', 'detail-city', 'detail-phone']}, quote: {type: 'string'},
    inputRefs: {type: 'array', items: {type: 'object', properties: {
      callId: {type: 'integer'}, inputId: {type: 'string'},
    }, required: ['callId', 'inputId'], additionalProperties: false}},
  }, required: ['predicate', 'quote', 'inputRefs'], additionalProperties: false}},
  inputs: {type: 'array', items: {type: 'object', properties: {
    id: {type: 'string'}, value: {type: 'string'}, quote: {type: 'string'},
  }, required: ['id', 'value', 'quote'], additionalProperties: false}},
  expectedValues: {type: 'array', items: {type: 'object', properties: {
    id: {type: 'string', enum: ['city']}, field: {type: 'string', enum: ['city']}, value: {type: 'string'}, quote: {type: 'string'},
  }, required: ['id', 'field', 'value', 'quote'], additionalProperties: false}},
  unsupported: {type: 'array', items: {type: 'string'}},
}, ['instructions', 'inputs', 'expectedValues', 'unsupported'])
type JsonSchemaFormat = ReturnType<typeof schema>

type Observation = Parameters<PetclinicModel['propose']>[1]
type ProposalChoice = Readonly<{
  id: string
  action: string
  candidateId?: string
  role?: string
  name?: string
  field?: string
  hrefPath?: string
  formMethod?: 'GET' | 'POST'
  proposal: BrowserProposal
}>

function obj(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  return Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key))
}
function string(value: unknown): value is string { return typeof value === 'string' }
function integer(value: unknown): value is number { return Number.isSafeInteger(value) }
function uniqueSpan(source: string, quote: string, notFound: 'instruction-quote-not-found' | 'input-quote-not-found',
    ambiguous: 'instruction-quote-ambiguous' | 'input-quote-ambiguous'): {start: number; end: number} {
  if (!quote) throw new OpenAIModelError('invalid-output', notFound)
  const start = source.indexOf(quote)
  if (start < 0) throw new OpenAIModelError('invalid-output', notFound)
  if (source.indexOf(quote, start + 1) >= 0) throw new OpenAIModelError('invalid-output', ambiguous)
  return {start, end: start + quote.length}
}
function validateIntentOutput(value: unknown, source: CallSource): IntentDraft {
  const root = obj(value)
  if (!root || !exactKeys(root, ['instructions', 'inputs', 'expectedValues', 'unsupported'])
    || !Array.isArray(root.instructions) || !Array.isArray(root.inputs) || !Array.isArray(root.expectedValues) || !Array.isArray(root.unsupported)) throw new OpenAIModelError('invalid-output', 'intent-root-shape')
  if (!root.unsupported.every(string)) throw new OpenAIModelError('invalid-output', 'intent-unsupported-shape')
  if (!root.instructions.length) throw new OpenAIModelError('invalid-output', 'intent-empty')
  const instructions = root.instructions.map(raw => {
    const item = obj(raw)
    if (!item || !exactKeys(item, ['predicate', 'quote', 'inputRefs']) || !string(item.predicate) || !string(item.quote) || !Array.isArray(item.inputRefs)) {
      throw new OpenAIModelError('invalid-output', 'instruction-shape')
    }
    const span = uniqueSpan(source.text, item.quote, 'instruction-quote-not-found', 'instruction-quote-ambiguous')
    const refs = item.inputRefs.map(rawRef => {
      const ref = obj(rawRef)
      if (!ref || !exactKeys(ref, ['callId', 'inputId']) || !integer(ref.callId) || ref.callId < 1 || !string(ref.inputId)) {
        throw new OpenAIModelError('invalid-output', 'input-ref-shape')
      }
      return {callId: ref.callId, inputId: ref.inputId}
    })
    return {predicate: item.predicate, quote: item.quote, span, inputRefs: refs}
  })
  const rawInputs = root.inputs as unknown[]
  const inputs = rawInputs.map(raw => {
    const item = obj(raw)
    if (!item || !exactKeys(item, ['id', 'value', 'quote']) || !string(item.id) || !string(item.value) || !string(item.quote)) {
      throw new OpenAIModelError('invalid-output', 'input-shape')
    }
    if (item.value !== item.quote) throw new OpenAIModelError('invalid-output', 'input-value-quote')
    if (inputsContainDuplicate(rawInputs, item.id)) throw new OpenAIModelError('invalid-output', 'duplicate-input-id')
    const span = uniqueSpan(source.text, item.quote, 'input-quote-not-found', 'input-quote-ambiguous')
    return {id: item.id, value: item.value, quote: item.quote, span}
  })
  const expectedValues = root.expectedValues.map(raw => {
    const item = obj(raw)
    if (!item || !exactKeys(item, ['id', 'field', 'value', 'quote']) || item.id !== 'city' || item.field !== 'city'
      || !string(item.value) || !item.value || !string(item.quote) || item.value !== item.quote) {
      throw new OpenAIModelError('invalid-output', 'expectation-shape')
    }
    const span = uniqueSpan(source.text, item.quote, 'instruction-quote-not-found', 'instruction-quote-ambiguous')
    return {id: 'city' as const, field: 'city' as const, value: item.value, quote: item.quote, span}
  })
  return {instructions, inputs, expectedValues, unsupported: root.unsupported}
}
function inputsContainDuplicate(items: unknown[], id: string): boolean {
  return items.filter(candidate => obj(candidate)?.id === id).length !== 1
}

function buildProposalChoices(step: StepProgress, planned: {postconditions: readonly string[]; expectations: readonly string[]},
    observation: Observation, call: RunProgress['calls'][number], registrationFields: readonly string[], filledFields: readonly string[]): ProposalChoice[] {
  const choices: ProposalChoice[] = []
  const add = (choice: Omit<ProposalChoice, 'id'>) => choices.push({...choice, id: `choice_${choices.length + 1}`})
  if (call.source.kind === 'act') {
    const searchControlVisible = observation.candidates.some(candidate => candidate.role === 'button' && candidate.formMethod === 'GET')
    const stepVerifiesSearch = planned.postconditions.includes('no-match') || planned.postconditions.includes('surname-search')
    for (const candidate of observation.candidates) {
      const linkAllowed = candidate.role === 'link' && !!candidate.hrefPath
        && !(stepVerifiesSearch && searchControlVisible)
      const buttonAllowed = candidate.role === 'button' && (candidate.formMethod === 'GET'
        || (candidate.formMethod === 'POST' && step.id === 'register' && registrationFields.length > 0
          && registrationFields.every(field => filledFields.includes(field))))
      if (linkAllowed || buttonAllowed) {
        add({action: 'click', candidateId: candidate.id, role: candidate.role, name: candidate.name,
          ...(candidate.hrefPath ? {hrefPath: candidate.hrefPath} : {}), ...(candidate.formMethod ? {formMethod: candidate.formMethod} : {}),
          proposal: {action: 'click', candidateId: candidate.id, observationId: observation.id}})
      }
      if (candidate.role !== 'textbox' || !candidate.field) continue
      const allowedFields = step.id === 'absence' || step.id === 'search' ? ['lastName']
        : step.id === 'register' ? call.contract?.inputs?.map(input => input.id) ?? [] : []
      if (!allowedFields.includes(candidate.field)) continue
      add({action: 'fill', candidateId: candidate.id, role: candidate.role, name: candidate.name, field: candidate.field,
        proposal: {action: 'fill', candidateId: candidate.id, observationId: observation.id,
          field: candidate.field as 'firstName' | 'lastName' | 'address' | 'city' | 'telephone'}})
    }
  }
  if (call.source.kind === 'assert') {
    const backedInputs = call.contract?.instructions.filter(item => item.stepIds.includes(step.id))
      .flatMap(item => item.inputRefs ?? []).map(ref => ref.inputId) ?? []
    const expectedInputIds: Record<string, readonly string[]> = {
      name: ['firstName', 'lastName'], address: ['address'], city: ['city'], telephone: ['telephone'],
    }
    const detailLabels: Record<string, readonly string[]> = {
      name: ['Name'], address: ['Address'], city: ['City'], telephone: ['Telephone'],
    }
    for (const candidate of observation.candidates) {
      if (candidate.role !== 'row') continue
      const field = Object.keys(detailLabels).find(id => planned.expectations.includes(id)
        && expectedInputIds[id]!.every(inputId => backedInputs.includes(inputId))
        && detailLabels[id]!.some(label => candidate.name === label || candidate.name.startsWith(label + ' ')))
      if (field) add({action: 'compare', candidateId: candidate.id, role: candidate.role, name: candidate.name, field,
        proposal: {action: 'compare', candidateId: candidate.id, observationId: observation.id,
          field: field as 'name' | 'address' | 'city' | 'telephone'}})
    }
  }
  if (planned.expectations.includes('single-result')) {
    add({action: 'verify-search', proposal: {action: 'verify-search', observationId: observation.id}})
  }
  return choices
}

function parseChoice(value: unknown, choices: readonly ProposalChoice[]): BrowserProposal {
  const p = obj(value)
  if (!p || !exactKeys(p, ['choiceId']) || !string(p.choiceId)) throw new OpenAIModelError('invalid-output', 'proposal-shape')
  const choice = choices.find(item => item.id === p.choiceId)
  if (!choice) throw new OpenAIModelError('invalid-output', 'proposal-choice-not-allowed')
  return choice.proposal
}

function extractOutput(body: unknown): {id?: string; status?: string; refusal: boolean; text?: string; usage?: Record<string, unknown>} {
  const root = obj(body)
  const output = Array.isArray(root?.output) ? root.output : []
  const chunks: string[] = []
  let refusal = false
  for (const raw of output) {
    const item = obj(raw)
    if (Array.isArray(item?.content)) for (const partRaw of item.content) {
      const part = obj(partRaw)
      if (part?.type === 'refusal') refusal = true
      if (part?.type === 'output_text' && string(part.text)) chunks.push(part.text)
    }
  }
  return {
    id: string(root?.id) ? root.id : undefined,
    status: string(root?.status) ? root.status : undefined,
    refusal,
    text: string(root?.output_text) ? root.output_text : chunks.join(''),
    usage: obj(root?.usage),
  }
}

/** Provider example. It performs one request per method call and never exposes browser tools to the model. */
export function createOpenAIModel(options: OpenAIOptions = {}): PetclinicModel & {statistics(): ModelStatistics} {
  const failures: Record<ModelFailure, number> = {timeout: 0, aborted: 0, network: 0, http: 0, authentication: 0, configuration: 0, 'rate-limit': 0, budget: 0, refusal: 0, incomplete: 0, 'invalid-json': 0, 'invalid-output': 0}
  let apiKeyReads = 0; let requests = 0; let inputTokens = 0; let cachedInputTokens = 0; let outputTokens = 0; let missingUsage = 0
  const proposalHistory = new Map<string, Array<{action: BrowserProposal['action']; field?: string}>>()
  const emit = (event: ModelEvent) => { try { options.onEvent?.(event) } catch { /* Evidence reporting must never expose response text or break the request. */ } }
  const request = async <T>(operation: ModelEvent['operation'], instructions: string, input: unknown,
    format: JsonSchemaFormat, signal: AbortSignal, decode: (value: unknown) => T): Promise<T> => {
    if (requests >= (options.maxRequests ?? 40)) {
      failures.budget++
      emit({kind: 'model-request', operation, model: modelName, classification: 'budget'})
      throw new OpenAIModelError('budget')
    }
    if (signal.aborted) {
      failures.aborted++
      emit({kind: 'model-request', operation, model: modelName, classification: 'aborted'})
      throw new OpenAIModelError('aborted')
    }
    apiKeyReads++
    const apiKey = options.apiKey?.() ?? process.env.OPENAI_API_KEY
    if (!apiKey) { failures.configuration++; emit({kind: 'model-request', operation, model: modelName, classification: 'configuration'}); throw new OpenAIModelError('configuration') }
    requests++
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {timedOut = true; controller.abort()}, options.timeoutMs ?? deadlineMs)
    const relay = () => controller.abort(signal.reason)
    signal.addEventListener('abort', relay, {once: true})
    if (signal.aborted) relay()
    let responseId: string | undefined
    try {
      const response = await (options.fetcher ?? fetch)(endpoint, {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: {'content-type': 'application/json', authorization: `Bearer ${apiKey}`},
        body: JSON.stringify({model: modelName, store: false, instructions, input: JSON.stringify(input), text: {format}}),
      })
      if (!response.ok) {
        const classification: ModelFailure = response.status === 401 || response.status === 403 ? 'authentication'
          : response.status === 429 ? 'rate-limit' : 'http'
        failures[classification]++
        emit({kind: 'model-request', operation, model: modelName, classification})
        throw new OpenAIModelError(classification)
      }
      let responseBody: unknown
      try { responseBody = await response.json() } catch { throw new OpenAIModelError('invalid-json') }
      const parsed = extractOutput(responseBody)
      responseId = parsed.id
      const u = parsed.usage
      if (u && integer(u.input_tokens) && integer(u.output_tokens)) {
        inputTokens += u.input_tokens
        const details = obj(u.input_tokens_details)
        if (details && integer(details.cached_tokens)) cachedInputTokens += details.cached_tokens
        outputTokens += u.output_tokens
      } else missingUsage++
      if (parsed.refusal) throw new OpenAIModelError('refusal')
      if (parsed.status !== 'completed') throw new OpenAIModelError('incomplete')
      if (!parsed.text) throw new OpenAIModelError('invalid-json')
      let value: unknown
      try { value = JSON.parse(parsed.text) } catch { throw new OpenAIModelError('invalid-json') }
      const decoded = decode(value)
      emit({kind: 'model-request', operation, model: modelName, responseId, classification: 'completed',
        ...(u && integer(u.input_tokens) ? {inputTokens: u.input_tokens} : {}),
        ...(u && obj(u.input_tokens_details) && integer(obj(u.input_tokens_details)!.cached_tokens) ? {cachedInputTokens: obj(u.input_tokens_details)!.cached_tokens as number} : {}),
        ...(u && integer(u.output_tokens) ? {outputTokens: u.output_tokens} : {})})
      return decoded
    } catch (error) {
      const classification = error instanceof OpenAIModelError ? error.classification
        : timedOut ? 'timeout' : signal.aborted ? 'aborted' : 'network'
      if (!(error instanceof OpenAIModelError && ['http', 'authentication', 'rate-limit'].includes(error.classification))) failures[classification]++
      if (error instanceof OpenAIModelError && ['http', 'authentication', 'rate-limit'].includes(error.classification)) throw error
      emit({kind: 'model-request', operation, model: modelName, responseId, classification,
        ...(error instanceof OpenAIModelError && error.detail ? {detail: error.detail} : {})})
      if (error instanceof OpenAIModelError) throw error
      throw new OpenAIModelError(classification)
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', relay)
    }
  }

  return {
    async interpret(source: CallSource, progress: RunProgress, signal: AbortSignal): Promise<IntentDraft> {
      const context = progress.calls.filter(call => call.state === 'completed').map(call => ({id: call.source.id, kind: call.source.kind, text: call.source.text, contract: call.contract}))
      return request('interpret',
        'Interpret the supplied Japanese test wording without adding, weakening, or omitting any requirement. Use only supported predicates: absence, open-form, register, search, unique, name-address, city-phone, details, detail-name, detail-address, detail-city, detail-phone. If a clause cannot be preserved, include it in unsupported. Do not prescribe or infer a fixed UI operation path. Quote each complete clause as a contiguous exact substring of the current call text, in source order. Return only the quote; do not return offsets. The local validator derives zero-based JavaScript UTF-16 code-unit offsets only when the exact quote occurs once in the current text. Quote the full clause exactly, without paraphrase or normalization. For changed expected city values, return an expectedValues item with id and field city, and value/quote exactly equal to the explicit city value in the assertion text; omit the city inputRef for that instruction, never copy a screen-observed value or silently substitute the registration input. Use an empty expectedValues array for registration-input equality assertions. Do not support literal expected values for other fields; mark such wording unsupported. For registration inputs use exactly these IDs: firstName, lastName, address, city, telephone. Each value and quote is the exact literal value from the current registration call; return no span. Do not include input records on calls without a registration instruction. For inputRefs use only those IDs and a callId from this call or priorCompletedCalls. A register instruction references all five IDs at current call id; search references lastName; name-address references firstName, lastName, address; city-phone references city and telephone; details references all five; detail-name references firstName and lastName; detail-address references address; detail-city references city; detail-phone references telephone. Other predicates have no inputRefs. A later reference must use the completed call id whose validated contract introduced those values, never an invented or unfinished call.',
        {call: {id: source.id, kind: source.kind, text: source.text}, priorCompletedCalls: context}, intentFormat,
        signal, value => validateIntentOutput(value, source))
    },
    async propose(step: StepProgress, observation: Observation, progress: RunProgress, signal: AbortSignal): Promise<BrowserProposal | null> {
      const call = progress.calls.at(-1)
      if (!call) throw new OpenAIModelError('invalid-output')
      const planned = call.contract?.steps.find(item => item.id === step.id)
      if (!planned) throw new OpenAIModelError('invalid-output')
      const historyKey = `${call.source.id}:${step.id}`
      const history = proposalHistory.get(historyKey) ?? []
      const confirmedCount = step.operations.filter(operation => operation.state === 'confirmed').length
      const completedHistory = history.slice(0, confirmedCount)
      const registrationCall = [...progress.calls].reverse().find(item => item.contract?.steps.some(candidate => candidate.id === 'register'))
      const registrationFields = registrationCall?.contract?.inputs?.map(item => item.id) ?? []
      const filledFields = completedHistory.flatMap(item => item.action === 'fill' && typeof item.field === 'string' ? [item.field] : [])
      const choices = buildProposalChoices(step, planned, observation, call, registrationFields, filledFields)
      if (!choices.length) throw new OpenAIModelError('invalid-output', 'no-allowed-choice')
      const choiceFormat = schema('screen_choice', {
        choiceId: {type: 'string', enum: choices.map(choice => choice.id)},
      }, ['choiceId'])
      const input = {call: {id: call.source.id, kind: call.source.kind, text: call.source.text}, contract: call.contract,
        step: {id: step.id, requiredPostconditions: planned.postconditions, requiredExpectations: planned.expectations,
          completedOperations: step.operations.filter(op => op.state === 'confirmed').map(op => op.operation.id),
          registrationInputFields: registrationFields, confirmedRegistrationFillFields: filledFields},
        confirmedProposalHistory: completedHistory,
        availableChoices: choices.map(({id, action, candidateId, role, name, field, hrefPath, formMethod}) => ({id, action,
          ...(candidateId ? {candidateId} : {}), ...(role ? {role} : {}), ...(name ? {name} : {}), ...(field ? {field} : {}),
          ...(hrefPath ? {hrefPath} : {}), ...(formMethod ? {formMethod} : {})})),
        observation: {id: observation.id, url: observation.url,
          candidates: observation.candidates.map(candidate => ({id: candidate.id, role: candidate.role, name: candidate.name,
            ...(candidate.field ? {field: candidate.field} : {}), ...(candidate.hrefPath ? {hrefPath: candidate.hrefPath} : {}), ...(candidate.formMethod ? {formMethod: candidate.formMethod} : {})}))}}
      return request('propose',
        'Choose exactly one id from availableChoices. Each choice is a complete action tuple derived from the current observation and validated contract; do not change its candidate, role, action, or field. Use only current candidates. A textbox field is available only when source-backed by the frozen contract. Never invent a value or operation. Use confirmedProposalHistory only as history of completed operations. For registration, do not choose any submit action until every registrationInputFields entry appears in confirmedRegistrationFillFields. A submit action is offered only from a current observed candidate after those fills. Do not assume a fixed navigation route. Do not return code, URLs, field values, or scripts.',
        input, choiceFormat, signal, value => {
          const proposal = parseChoice(value, choices)
          const updated = proposalHistory.get(historyKey) ?? []
          updated.push({action: proposal.action, ...('field' in proposal ? {field: proposal.field} : {})})
          proposalHistory.set(historyKey, updated)
          return proposal
        })
    },
    statistics: () => ({connectionCreations: 1, apiKeyReads, requests, inputTokens, cachedInputTokens, outputTokens, missingUsage, failures: {...failures}}),
  }
}

/** Defer even construction of the provider connection until a model method is actually needed. */
export function createLazyOpenAIModel(options: OpenAIOptions = {}): PetclinicModel & {statistics(): ModelStatistics} {
  let connection: (PetclinicModel & {statistics(): ModelStatistics}) | undefined
  const get = () => connection ??= createOpenAIModel(options)
  const empty: ModelStatistics = {connectionCreations: 0, apiKeyReads: 0, requests: 0, inputTokens: 0,
    cachedInputTokens: 0, outputTokens: 0, missingUsage: 0,
    failures: {timeout: 0, aborted: 0, network: 0, http: 0, authentication: 0, configuration: 0, 'rate-limit': 0,
      budget: 0, refusal: 0, incomplete: 0, 'invalid-json': 0, 'invalid-output': 0}}
  return {
    interpret: (...args) => get().interpret(...args),
    propose: (...args) => get().propose(...args),
    statistics: () => connection?.statistics() ?? empty,
  }
}
