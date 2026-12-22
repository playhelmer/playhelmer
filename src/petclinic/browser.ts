import type { BrowserContext, Locator, Page, Route } from '@playwright/test'
import type { EvidenceRef, Instruction, OperationAttempt, OperationOutcome, RunProgress } from '../domain.ts'
import type { RunRecord } from '../evidence.ts'

export type OwnerInput = Readonly<{firstName: string; lastName: string; address: string; city: string; telephone: string}>
type Field = keyof OwnerInput
type Detail = 'name' | 'address' | 'city' | 'telephone'
type Candidate = Readonly<{id: string; role: 'link' | 'button' | 'textbox' | 'row'; name: string; field?: Field; hrefPath?: string; formMethod?: 'GET' | 'POST'}>
type ProposalDenialCode = 'missing-instruction' | 'missing-step-plan' | 'evidence-mismatch' | 'stale-observation' | 'unsupported-context' | 'action-kind-not-allowed' | 'candidate-not-visible' | 'comparison-not-authorized' | 'fill-not-authorized' | 'navigation-not-allowed' | 'button-not-authorized' | 'search-not-confirmed' | 'authorization-denied'
type Observation = Readonly<{id: string; url: string; navigation: number; candidates: readonly Candidate[]; evidence: EvidenceRef}>
export type BrowserProposal = Readonly<
  | {action: 'click'; candidateId: string; observationId: string}
  | {action: 'fill'; candidateId: string; observationId: string; field: Field}
  | {action: 'compare'; candidateId: string; observationId: string; field: Detail}
  | {action: 'verify-search'; observationId: string}
>
export type SubmissionReconciliation = Readonly<
  | {state: 'not-dispatched'; evidence: readonly EvidenceRef[]}
  | {state: 'registered'; evidence: readonly EvidenceRef[]}
  | {state: 'uncertain'; reason: string; evidence: readonly EvidenceRef[]}
>
type Located = {candidate: Candidate; locator: Locator}
type Permit = {attempt: OperationAttempt; consumed: boolean; response?: string}
type BrowserTestHooks = Readonly<{afterTransferResponse?: () => Promise<void>}>

const fields = ['firstName', 'lastName', 'address', 'city', 'telephone'] as const
const labels: Record<Field, string> = {firstName: 'First Name', lastName: 'Last Name', address: 'Address', city: 'City', telephone: 'Telephone'}
const detailLabels: Record<Detail, string> = {name: 'Name', address: 'Address', city: 'City', telephone: 'Telephone'}
const normal = (value: string) => value.replace(/\s+/gu, ' ').trim()
/** Petclinic target が許可する同一 origin の読み取り URL かを判定する。 */
export function allowedReadUrl(origin: string, candidate: string): boolean {
  try {
    const base = new URL(origin)
    const url = new URL(candidate)
    if (base.origin !== origin || url.origin !== origin || url.username || url.password || url.hash) return false
    if (url.pathname === '/owners') {
      const entries = [...url.searchParams]
      return entries.length === 1 && entries[0]?.[0] === 'lastName' && entries[0][1].length > 0
    }
    return !url.search && (/^\/(?:|owners\/find|owners\/new|owners\/\d+|favicon\.ico)$/.test(url.pathname)
      || /^\/(?:resources|webjars)\/[a-zA-Z0-9._/-]+$/.test(url.pathname))
  } catch { return false }
}
/** 登録 POST の body が入力値五項目と一対一で一致する場合だけ true を返す。 */
export function validRegistration(body: string, input: OwnerInput): boolean {
  const fields = new URLSearchParams(body)
  const expected = Object.entries(input)
  return [...fields].length === expected.length && expected.every(([name, value]) => fields.getAll(name).length === 1 && fields.get(name) === value)
}

/** Resolve evidence from the active execution, never from a model-provided source. */
export function instructionForAttempt(progress: RunProgress, attempt: OperationAttempt): Instruction | undefined {
  const call = progress.calls[attempt.callId - 1]
  if (!call || call !== progress.calls.at(-1) || call.source.id !== attempt.callId || call.state !== 'active' || !call.contract || progress.stop || progress.mismatch) return undefined
  const planned = call.contract.steps.find(step => step.id === attempt.stepId)
  const active = call.steps.find(step => step.id === attempt.stepId && step.state === 'active')
  const entry = active?.operations.at(-1)
  if (!planned || !entry || entry.attemptId !== attempt.attemptId
    || entry.operation.id !== attempt.operationId || entry.state !== 'started') return undefined
  return call.contract.instructions.find(item => item.stepIds.includes(attempt.stepId)
    && Number.isInteger(item.span.start) && Number.isInteger(item.span.end)
    && item.span.start >= 0 && item.span.end > item.span.start && item.span.end <= call.source.text.length
    && item.quote.trim().length > 0 && call.source.text.slice(item.span.start, item.span.end) === item.quote
    && (call.source.kind === 'assert' ? item.kind === 'expectation' : item.kind !== 'expectation'))
}

/** Owns a single page's guarded interactions. The caller must create its context with serviceWorkers: 'block'. */
export class PetclinicBrowser {
  readonly #context: BrowserContext
  readonly #page: Page
  readonly #origin: string
  readonly #record: Pick<RunRecord, 'runId' | 'append'>
  readonly #input: OwnerInput
  readonly #testHooks: BrowserTestHooks
  readonly #route: (route: Route) => Promise<void>
  readonly #pending = new Set<Promise<void>>()
  readonly #worker = () => this.#markUnsupported('dedicated Worker')
  readonly #socket = () => this.#markUnsupported('WebSocket')
  readonly #serviceWorker = () => this.#markUnsupported('Service Worker')
  readonly #extraPage = () => this.#markUnsupported('additional Page')
  readonly #navigated = () => { this.#navigation++ }
  #unsupported?: string
  #navigation = 0
  #observation?: Observation
  #located = new Map<string, Located>()
  #sequence = 0
  #permit?: Permit
  #state: 'not-dispatched' | 'dispatching' | 'registered' | 'uncertain' = 'not-dispatched'
  #absence = false
  #search?: {attempt: OperationAttempt; url: string; detail?: string; response?: {status: number; target?: string}}
  #registeredUrl?: string
  #stats = {requests: 0, consumed: 0, fetchCalls: 0, responses: 0}
  #busy = false
  #activeAttempt?: OperationAttempt
  #blocked?: {reason: string; evidence?: EvidenceRef}
  #closed = false
  #activeExecution?: Promise<void>
  #settleExecution?: () => void

  private constructor(page: Page, origin: string, record: Pick<RunRecord, 'runId' | 'append'>, input: OwnerInput, testHooks: BrowserTestHooks) {
    this.#page = page
    this.#context = page.context()
    this.#origin = origin
    this.#record = record
    this.#input = Object.freeze({...input})
    this.#testHooks = testHooks
    this.#route = route => {
      const task = this.#handle(route)
      this.#pending.add(task)
      void task.then(() => this.#pending.delete(task), () => this.#pending.delete(task))
      return task
    }
  }

  static async attach(page: Page, origin: string, record: Pick<RunRecord, 'runId' | 'append'>, input: OwnerInput,
    environment: {serviceWorkers: 'block'}, testHooks: BrowserTestHooks = {}): Promise<PetclinicBrowser> {
    if (new URL(origin).origin !== origin || !['http:', 'https:'].includes(new URL(origin).protocol)) throw Error('Invalid origin')
    if (environment?.serviceWorkers !== 'block' || page.url() !== 'about:blank' || page.workers().length
      || page.context().pages().length !== 1 || page.context().serviceWorkers().length !== 0) {
      throw Error('Petclinic needs a fresh, dedicated Page with Service Workers blocked')
    }
    const browser = new PetclinicBrowser(page, origin, record, input, testHooks)
    await page.context().route('**/*', browser.#route)
    page.on('worker', browser.#worker)
    page.on('websocket', browser.#socket)
    page.on('framenavigated', browser.#navigated)
    page.context().on('serviceworker', browser.#serviceWorker)
    page.context().on('page', browser.#extraPage)
    return browser
  }

  #markUnsupported(feature: string): void {
    if (this.#unsupported) return
    this.#unsupported = feature
    this.#permit = undefined
    // The synchronous stop remains in force even when the evidence store is unavailable.
    void this.#event('unsupported-environment', {feature}).catch(() => undefined)
  }

  private get blockedRequest(): string | undefined { return this.#blocked?.reason }
  get environmentViolation(): string | undefined { return this.#unsupported }
  get submissionState(): 'not-dispatched' | 'dispatching' | 'registered' | 'uncertain' { return this.#state }
  get statistics(): Readonly<{requests: number; consumed: number; fetchCalls: number; responses: number}> { return {...this.#stats} }

  async #event(kind: string, data: Record<string, string | number | boolean>): Promise<EvidenceRef> {
    const stored = await this.#record.append({kind, data})
    if (!stored.ok) throw Error('Evidence persistence failed')
    return {runId: stored.value.runId, id: stored.value.file}
  }

  async #handle(route: Route): Promise<void> {
    const req = route.request()
    const post = req.method() === 'POST'
    const permit = this.#permit
    const attempt = this.#activeAttempt
    const reject = async (reason: string) => {
      if (attempt && this.#activeAttempt === attempt && (post || req.isNavigationRequest())) {
        const blocked: {reason: string; evidence?: EvidenceRef} = {reason}
        this.#blocked = blocked
        blocked.evidence = await this.#event('request-blocked', {...attempt, reason}).catch(() => undefined)
      }
      await route.abort()
    }
    try {
      if (this.#closed || this.#unsupported || this.#context.pages().length !== 1 || req.frame().page() !== this.#page) {
        await route.abort()
        return
      }
      if (post) {
        this.#stats.requests++
        await this.#event('post-observed', {attemptId: permit?.attempt.attemptId ?? 0})
        if (!permit || this.#permit !== permit || permit.consumed || this.#state !== 'not-dispatched' || req.url() !== this.#origin + '/owners/new'
          || !validRegistration(req.postData() ?? '', this.#input)) {
          await reject('Registration request has no matching active permission or fixed inputs')
          return
        }
        // Spend only the current AI operation's permission before persisting the transfer evidence.
        permit.consumed = true
        this.#stats.consumed++
        this.#state = 'dispatching'
        await this.#event('dispatching', {...permit.attempt})
        if (this.#closed || this.#unsupported || this.#permit !== permit) { this.#state = 'uncertain'; await route.abort(); return }
      } else if (req.method() !== 'GET' || !allowedReadUrl(this.#origin, req.url())) {
        await reject('Request is outside the permitted Petclinic read paths')
        return
      }
      if (post) this.#stats.fetchCalls++
      const response = await route.fetch({maxRedirects: 0, maxRetries: 0, timeout: 10000})
      if (post) this.#stats.responses++
      if (post) await this.#testHooks.afterTransferResponse?.()
      const location = response.headers().location
      if (location) {
        const target = new URL(location, req.url())
        const valid = allowedReadUrl(this.#origin, target.href)
          && (!post || (response.status() === 302 && /^\/owners\/\d+$/.test(target.pathname)))
        if (!valid) {
          if (post) this.#state = 'uncertain'
          await reject('Redirect is outside the permitted Petclinic read paths')
          return
        }
      }
      if (post) {
        if (!location || response.status() !== 302 || !permit) { this.#state = 'uncertain'; await route.abort(); return }
        permit.response = new URL(location, req.url()).href
      }
      if (!post && this.#search?.url === req.url()) {
        this.#search.response = {status: response.status(), ...(location ? {target: new URL(location, req.url()).href} : {})}
        if (response.status() === 302 && location) {
          const detail = new URL(location, req.url())
          if (/^\/owners\/\d+$/.test(detail.pathname)) this.#search.detail = detail.href
          else this.#search = undefined
        } else if (response.status() === 200 && !location) {
          this.#search.detail = undefined
        } else {
          this.#search = undefined
        }
      }
      await route.fulfill({response})
    } catch {
      if (post && permit?.consumed) this.#state = 'uncertain'
      await route.abort().catch(() => undefined)
    }
  }

  async observe(): Promise<Observation> {
    if (this.#unsupported) throw Error('Unsupported browser feature observed: ' + this.#unsupported)
    if (this.#closed || this.#busy || this.#context.pages().length !== 1 || this.#context.serviceWorkers().length
      || !allowedReadUrl(this.#origin, this.#page.url())) throw Error('Page is outside the allowed observation boundary')
    this.#located.clear()
    const navigation = this.#navigation
    const candidates: Candidate[] = []
    const add = async (role: Candidate['role'], locator: Locator, name: string, field?: Field) => {
      if (!(await locator.isVisible().catch(() => false))) return
      const id = String(candidates.length + 1)
      let hrefPath: string | undefined
      let formMethod: 'GET' | 'POST' | undefined
      if (role === 'link') {
        const href = await locator.getAttribute('href')
        try {
          const url = href ? new URL(href, this.#page.url()) : undefined
          if (url && url.origin === this.#origin && !url.username && !url.password) hrefPath = url.pathname
        } catch { /* Invalid links are omitted from model choices; execution guard also rejects them. */ }
      } else if (role === 'button') {
        const form = locator.locator('xpath=ancestor::form[1]')
        if (await form.count() === 1) {
          const method = ((await form.getAttribute('method')) ?? 'GET').toUpperCase()
          if (method === 'GET' || method === 'POST') formMethod = method
        }
      }
      const candidate = {id, role, name: normal(name), ...(field ? {field} : {}), ...(hrefPath ? {hrefPath} : {}), ...(formMethod ? {formMethod} : {})}
      candidates.push(candidate)
      this.#located.set(id, {candidate, locator})
    }
    for (const role of ['link', 'button', 'row'] as const) {
      for (const locator of await this.#page.getByRole(role).all()) {
        if (role === 'row') {
          const header = locator.getByRole('rowheader')
          if (await header.count() !== 1) continue
          const label = normal(await header.innerText())
          if (!Object.values(detailLabels).includes(label)) continue
        }
        const name = await locator.innerText().catch(() => '')
        if (name.trim()) await add(role, locator, name)
      }
    }
    for (const locator of await this.#page.locator('input').all()) {
      const field = await locator.getAttribute('name') as Field | null
      if (!field || !fields.includes(field)) continue
      const group = locator.locator('xpath=ancestor::*[.//label][1]')
      const label = group.locator('label')
      if (await label.count() === 1 && normal(await label.innerText()) === labels[field]) await add('textbox', locator, labels[field], field)
    }
    const id = String(++this.#sequence)
    const evidence = await this.#event('observation', {observationId: id, url: this.#page.url(), candidates: JSON.stringify(candidates)})
    this.#observation = {id, url: this.#page.url(), navigation, candidates, evidence}
    return structuredClone(this.#observation)
  }

  async execute(proposal: BrowserProposal, progress: RunProgress, attempt: OperationAttempt,
    runStandardCode?: () => Promise<void>): Promise<OperationOutcome> {
    if (this.#busy || this.#closed) return {state: 'stopped', stop: {code: 'concurrent-operation', reason: 'Operation boundary is closed or busy'}}
    this.#busy = true
    this.#activeExecution = new Promise(resolve => { this.#settleExecution = resolve })
    let decision: EvidenceRef | undefined
    this.#blocked = undefined
    const stop = (code: string, reason: string): OperationOutcome => ({
      state: this.#state === 'uncertain' ? 'uncertain' : 'stopped', stop: {code, reason}, ...(decision ? {evidence: [decision, ...(this.#blocked?.evidence ? [this.#blocked.evidence] : [])]} : {}),
    })
    let operationStage = 'preconditions'
    try {
      const observation = this.#observation
      this.#observation = undefined
      const instruction = progress.runId === this.#record.runId ? instructionForAttempt(progress, attempt) : undefined
      const call = progress.calls[attempt.callId - 1]
      const plan = call?.contract?.steps.find(step => step.id === attempt.stepId)
      const operation = call?.steps.find(step => step.id === attempt.stepId)?.operations.at(-1)?.operation
      const evidenceMatches = observation && operation?.observation?.some(ref => ref.runId === observation.evidence.runId
        && ref.id === observation.evidence.id)
      const located = 'candidateId' in proposal ? this.#located.get(proposal.candidateId) : undefined
      const assert = call?.source.kind === 'assert'
      let allowed = !!instruction && !!plan && !!evidenceMatches && observation.id === proposal.observationId
        && observation.url === this.#page.url() && observation.navigation === this.#navigation && !this.#unsupported && this.#context.pages().length === 1 && this.#context.serviceWorkers().length === 0
        && (assert ? proposal.action === 'compare' || proposal.action === 'verify-search' : proposal.action === 'fill' || proposal.action === 'click')
      let denialCode: ProposalDenialCode | undefined
      if (!instruction) denialCode = 'missing-instruction'
      else if (!plan) denialCode = 'missing-step-plan'
      else if (!evidenceMatches) denialCode = 'evidence-mismatch'
      else if (!observation || observation.id !== proposal.observationId || observation.url !== this.#page.url() || observation.navigation !== this.#navigation) denialCode = 'stale-observation'
      else if (this.#unsupported || this.#context.pages().length !== 1 || this.#context.serviceWorkers().length !== 0) denialCode = 'unsupported-context'
      else if (assert ? proposal.action !== 'compare' && proposal.action !== 'verify-search' : proposal.action !== 'fill' && proposal.action !== 'click') denialCode = 'action-kind-not-allowed'
      let submission = false
      let search = false
      const inputMatches = (field: Field) => {
        const current = progress.calls[attempt.callId - 1]
        const inputReference = instruction?.inputRefs?.find(ref => ref.inputId === field)
        if (inputReference) {
          const source = progress.calls[inputReference.callId - 1]
          const input = source?.contract?.inputs?.find(input => input.id === inputReference.inputId)
          return source?.source.id === inputReference.callId && input?.value === this.#input[field]
            && source.source.text.slice(input.span.start, input.span.end) === input.quote && input.quote === input.value
        }
        const independent = current?.contract?.expectations?.find(item => item.id === field)
        return !!independent && current?.source.id === attempt.callId && Number.isInteger(independent.span.start)
          && Number.isInteger(independent.span.end) && independent.span.start >= 0
          && independent.span.end <= current.source.text.length && independent.value === independent.quote
          && current.source.text.slice(independent.span.start, independent.span.end) === independent.quote
          && plan?.expectations.includes(field) === true && instruction?.quote.includes(independent.quote) === true
      }
      if (allowed && proposal.action === 'verify-search') {
        allowed = !!plan?.expectations.includes('single-result') && !!this.#registeredUrl && !!this.#search
          && this.#search.url.includes(encodeURIComponent(this.#input.lastName))
        if (!allowed) denialCode = 'search-not-confirmed'
      } else if (allowed) {
        allowed = !!located && await located.locator.isVisible()
        if (!allowed) denialCode = 'candidate-not-visible'
        if (allowed && located) {
          const {candidate, locator} = located
          if (proposal.action === 'compare') {
            const expectedFields: Field[] = proposal.field === 'name' ? ['firstName', 'lastName'] : [proposal.field]
            allowed = !!plan?.expectations.includes(proposal.field) && expectedFields.every(inputMatches)
              && candidate.role === 'row' && !!this.#registeredUrl && this.#search?.detail === this.#registeredUrl
              && this.#page.url() === this.#registeredUrl
              && normal(await locator.getByRole('rowheader').innerText({timeout: 1000})) === detailLabels[proposal.field]
            if (!allowed) denialCode = 'comparison-not-authorized'
          } else if (proposal.action === 'fill') {
            const searchField = (attempt.stepId === 'absence' || attempt.stepId === 'search') && proposal.field === 'lastName'
            const currentLabel = locator.locator('xpath=ancestor::*[.//label][1]').locator('label')
            allowed = candidate.role === 'textbox' && candidate.field === proposal.field
              && await locator.getAttribute('name') === proposal.field && await currentLabel.count() === 1
              && normal(await currentLabel.innerText({timeout: 1000})) === candidate.name
              && ((this.#page.url() === this.#origin + '/owners/find' && searchField
                && (attempt.stepId === 'absence' || inputMatches('lastName')))
                || (this.#page.url() === this.#origin + '/owners/new' && attempt.stepId === 'register' && inputMatches(proposal.field)))
            if (!allowed) denialCode = 'fill-not-authorized'
          } else if (proposal.action === 'click') {
            allowed = normal(await locator.innerText({timeout: 1000})) === candidate.name
            if (allowed && candidate.role === 'link') {
              const href = await locator.getAttribute('href')
              const target = await locator.getAttribute('target')
              const url = href ? new URL(href, this.#page.url()).href : undefined
              const paths = attempt.stepId === 'register' || attempt.stepId === 'open-form' ? ['/', '/owners/find', '/owners/new'] : ['/', '/owners/find']
              allowed = !!url && (!target || target === '_self') && paths.some(path => this.#origin + path === url)
              if (!allowed) denialCode = 'navigation-not-allowed'
            } else if (allowed && candidate.role === 'button') {
              const form = locator.locator('xpath=ancestor::form[1]')
              if (await form.count() === 1) {
                const method = (await form.getAttribute('method'))?.toUpperCase() ?? 'GET'
                const action = new URL(await form.getAttribute('action') || this.#page.url(), this.#page.url()).href
                const overrides = await Promise.all(['formaction', 'formmethod', 'formtarget', 'formenctype'].map(attr => locator.getAttribute(attr)))
                const target = await form.getAttribute('target')
                if (overrides.every(value => value === null) && (!target || target === '_self')) {
                  search = method === 'GET' && action === this.#origin + '/owners' && this.#page.url() === this.#origin + '/owners/find'
                    && (attempt.stepId === 'absence' || (attempt.stepId === 'search' && inputMatches('lastName')))
                    && await form.locator('input[name=lastName]').inputValue({timeout: 1000}) === this.#input.lastName
                  submission = method === 'POST' && action === this.#origin + '/owners/new'
                    && attempt.stepId === 'register' && operation?.effect === 'write' && this.#absence
                    && this.#state === 'not-dispatched' && fields.every(inputMatches)
                  if (submission) {
                    for (const field of fields) {
                      if (await form.locator(`input[name=${field}]`).inputValue({timeout: 1000}) !== this.#input[field]) submission = false
                    }
                  }
                }
              }
              allowed = search || submission
              if (!allowed) denialCode = 'button-not-authorized'
            } else {
              allowed = false
              denialCode = 'action-kind-not-allowed'
            }
          }
        }
      }
      if (!allowed && !denialCode) denialCode = 'authorization-denied'
      decision = await this.#event('proposal', {...attempt, observationId: proposal.observationId,
        observationEvidenceId: observation?.evidence.id ?? '', candidateId: located?.candidate.id ?? '', action: proposal.action,
        quote: instruction?.quote ?? '', spanStart: instruction?.span.start ?? -1, spanEnd: instruction?.span.end ?? -1, allowed,
        ...(denialCode ? {denialCode} : {})})
      if (!instruction || !plan) return stop('invalid-contract', 'The operation has no active scenario instruction')
      if (this.#unsupported) return stop('unsupported-environment', 'Unsupported browser feature observed: ' + this.#unsupported)
      if (!allowed) return stop('invalid-operation', 'Proposal is not permitted by the current contract and observation')
      const started = await this.#event('attempt-start', {...attempt})
      if (this.#unsupported || observation?.navigation !== this.#navigation || this.#closed) {
        return stop('stale-observation', 'The browser changed before the operation could start')
      }
      this.#activeAttempt = attempt
      const evidence = [decision, started]
      let postconditions: string[] = []
      let expectations: string[] = []
      if (proposal.action === 'fill' && located) {
        operationStage = 'standard-fill'
        if (runStandardCode) await runStandardCode()
        else await located.locator.fill(this.#input[proposal.field], {timeout: 10000})
      } else if (proposal.action === 'compare' && located) {
        operationStage = 'standard-expect-text'
        let assertionError: unknown
        if (runStandardCode) {
          try { await runStandardCode() } catch (error) { assertionError = error }
        }
        const standardRowCount = await this.#page.getByRole('row').filter({
          has: this.#page.getByRole('rowheader', {name: detailLabels[proposal.field], exact: true}),
        }).count()
        const observed = normal(await located.locator.getByRole('cell').innerText({timeout: 1000}))
        const frozen = progress.calls[attempt.callId - 1]?.contract?.expectations?.find(item => item.id === proposal.field)
        const expected = frozen?.value ?? (proposal.field === 'name' ? `${this.#input.firstName} ${this.#input.lastName}` : this.#input[proposal.field])
        evidence.push(await this.#event('comparison', {...attempt, field: proposal.field, observed, expected,
          standardRowCount, standardAssertion: assertionError ? 'threw' : 'completed'}))
        if (standardRowCount !== 1) return stop('expectation-unverifiable', 'The standard Playwright locator did not identify exactly one detail row')
        if (observed !== normal(expected)) return {state: 'mismatch', expectationId: proposal.field, reason: 'The observed value differs from the source-backed field expectation', evidence}
        if (assertionError) return stop('expectation-unverifiable', 'The standard Playwright assertion threw before it could confirm the expected value')
        expectations = [proposal.field]
      } else if (proposal.action === 'verify-search') {
        operationStage = 'standard-expect-count'
        let assertionError: unknown
        if (runStandardCode) {
          try { await runStandardCode() } catch (error) { assertionError = error }
        }
        let observedCount: number | undefined
        let proof: 'petclinic-single-owner-redirect' | 'petclinic-owner-results-table' | 'unverifiable-search-state'
        let resultTableCount: number | undefined
        let resultBodyCount: number | undefined
        let resultRowCount: number | undefined
        if (this.#search?.response?.status === 302 && this.#search.detail === this.#registeredUrl
          && this.#search.response.target === this.#registeredUrl && this.#page.url() === this.#registeredUrl) {
          // Petclinic redirects a one-row surname search directly to that owner's detail URL.
          // The response is independent evidence; a duplicated detail heading is unrelated to result cardinality.
          observedCount = 1
          proof = 'petclinic-single-owner-redirect'
        } else if (this.#search?.response?.status === 200 && !this.#search.response.target
          && this.#page.url() === this.#search.url) {
          proof = 'petclinic-owner-results-table'
          const table = this.#page.locator('#owners')
          resultTableCount = await table.count()
          const bodies = table.locator(':scope > tbody')
          resultBodyCount = await bodies.count()
          const headerRows = await table.locator(':scope > thead > tr').count()
          const headerCells = await table.locator(':scope > thead > tr > th').count()
          if (resultTableCount !== 1 || resultBodyCount !== 1 || headerRows !== 1 || headerCells !== 5) {
            proof = 'unverifiable-search-state'
          } else {
            const rows = bodies.locator(':scope > tr')
            resultRowCount = await rows.count()
            let validRows = true
            for (let index = 0; index < resultRowCount; index++) {
              const row = rows.nth(index)
              const cells = await row.locator(':scope > td').count()
              const ownerLinks = row.locator(':scope > td:first-child > a')
              const linkCount = await ownerLinks.count()
              const href = linkCount === 1 ? await ownerLinks.first().getAttribute('href') : null
              if (cells !== 5 || linkCount !== 1 || !/^\/owners\/\d+$/.test(href ?? '')) {
                validRows = false
                break
              }
            }
            if (validRows) observedCount = resultRowCount
            else proof = 'unverifiable-search-state'
          }
        } else {
          proof = 'unverifiable-search-state'
        }
        evidence.push(await this.#event('comparison', {...attempt, field: 'single-result', observed: observedCount === undefined ? 'unknown' : String(observedCount),
          expected: '1', proof, searchRequestUrl: this.#search?.url ?? '', searchResponseStatus: this.#search?.response?.status ?? 'unknown',
          searchResponseTarget: this.#search?.response?.target ?? '', resultTableCount: resultTableCount ?? 'unknown',
          resultBodyCount: resultBodyCount ?? 'unknown', resultRowCount: resultRowCount ?? 'unknown',
          standardAssertion: assertionError ? 'threw' : 'completed'}))
        if (observedCount === undefined) return stop('expectation-unverifiable', 'The search response or result table structure cannot verify the result count')
        if (observedCount !== 1) {
          return {state: 'mismatch', expectationId: 'single-result', reason: 'The surname search did not resolve to exactly one owner', evidence}
        }
        if (assertionError) return stop('expectation-unverifiable', 'The generated assertion could not confirm the search result')
        expectations = ['single-result']
      } else if (proposal.action === 'click' && located) {
        operationStage = 'standard-click'
        if (search) this.#search = {attempt, url: this.#origin + '/owners?lastName=' + encodeURIComponent(this.#input.lastName)}
        const submissionPermit: Permit | undefined = submission ? {attempt, consumed: false} : undefined
        if (submissionPermit) this.#permit = submissionPermit
        try {
          if (runStandardCode) await runStandardCode()
          else await located.locator.click({timeout: 10000})
        }
        finally {
          if (this.#permit === submissionPermit) this.#permit = undefined
          if (submission) {
            await Promise.allSettled([...this.#pending])
            if (submissionPermit?.consumed) {
              this.#state = submissionPermit.response && this.#page.url() === submissionPermit.response ? 'registered' : 'uncertain'
            }
          }
        }
        if (this.blockedRequest) return stop('request-blocked', this.blockedRequest)
        if (submission) {
          if (this.submissionState !== 'registered') return stop('submission-unconfirmed', 'Registration was not confirmed')
          this.#registeredUrl = this.#page.url()
          postconditions = ['fixed-fields', 'registered']
        } else if (search && this.#search?.attempt === attempt) {
          if (attempt.stepId === 'absence' && this.#page.url() === this.#search.url
            && await this.#page.locator('#search-owner-form').getByText('has not been found', {exact: false}).isVisible()) {
            this.#absence = true
            postconditions = ['no-match']
          } else if (attempt.stepId === 'search' && this.#registeredUrl && this.#search.detail === this.#registeredUrl
            && this.#page.url() === this.#registeredUrl) {
            postconditions = ['surname-search', 'detail', 'single-result']
          }
        } else if (attempt.stepId === 'open-form' && this.#page.url() === this.#origin + '/owners/new'
          && await this.#page.locator('form input[name=firstName]').isVisible()) {
          postconditions = ['form-open']
        }
      }
      if (this.#unsupported) return stop('unsupported-environment', 'Unsupported browser feature observed: ' + this.#unsupported)
      if (this.blockedRequest) return stop('request-blocked', this.blockedRequest)
      evidence.push(await this.#event('operation-confirmed', {...attempt, url: this.#page.url(), action: proposal.action,
        postconditions: postconditions.join(','), expectations: expectations.join(',')}))
      if (this.#unsupported) return stop('unsupported-environment', 'Unsupported browser feature observed: ' + this.#unsupported)
      if (this.blockedRequest) return stop('request-blocked', this.blockedRequest)
      return {state: 'confirmed', evidence, postconditions, expectations}
    } catch (error) {
      if (this.#state === 'dispatching') this.#state = 'uncertain'
      if (this.blockedRequest) return stop('request-blocked', this.blockedRequest)
      const type = error instanceof Error ? error.name : 'UnknownError'
      await this.#event('operation-error', {...attempt, errorType: type, errorStage: operationStage}).catch(() => undefined)
      return stop('operation-error', `The operation could not be safely completed (${type})`)
    } finally {
      this.#busy = false
      this.#activeAttempt = undefined
      this.#settleExecution?.()
      this.#settleExecution = undefined
      this.#activeExecution = undefined
    }
  }

  /** Revoke writes, wait for the current operation and all route handlers, then inspect the current Petclinic state. */
  async reconcileSubmission(): Promise<SubmissionReconciliation> {
    try {
      this.#permit = undefined
      const active = this.#activeExecution
      if (active) await active
      await Promise.allSettled([...this.#pending])
      if (this.#closed || this.#unsupported || this.#context.pages().length !== 1 || this.#page.isClosed()) {
        return {state: 'uncertain', reason: 'The browser session did not settle in a supported state', evidence: []}
      }
      if (this.#state === 'registered') {
        return {state: 'registered', evidence: [await this.#event('submission-reconciled', {state: 'registered', source: 'correlated-response'})]}
      }
      if (this.#state === 'not-dispatched' && this.#stats.consumed === 0 && this.#stats.fetchCalls === 0) {
        return {state: 'not-dispatched', evidence: [await this.#event('submission-reconciled', {state: 'not-dispatched', source: 'revoked-permit-and-settled-operation'})]}
      }

      // A missing result cannot prove a request was not applied. Only a matching, unique detail record
      // establishes registration after transfer or a lost response.
      const searchUrl = this.#origin + '/owners?lastName=' + encodeURIComponent(this.#input.lastName)
      this.#search = {attempt: this.#activeAttempt ?? {callId: 0, stepId: 'reconcile', operationId: 'reconcile', attemptId: 0}, url: searchUrl}
      let navigationError: unknown
      try { await this.#page.goto(searchUrl, {waitUntil: 'domcontentloaded', timeout: 10000}) }
      catch (error) { navigationError = error }
      await Promise.allSettled([...this.#pending])
      const stateEvidence: EvidenceRef[] = []
      const response = this.#search?.response
      if (navigationError && response?.status === 302 && this.#search?.detail
        && allowedReadUrl(this.#origin, this.#search.detail)) {
        try {
          await this.#page.goto(this.#search.detail, {waitUntil: 'domcontentloaded', timeout: 10000})
          navigationError = undefined
        } catch (error) { navigationError = error }
      }
      if (navigationError && response?.status === 200 && this.#search?.url === searchUrl) {
        try {
          await this.#page.goto(searchUrl, {waitUntil: 'domcontentloaded', timeout: 10000})
          navigationError = undefined
        } catch (error) { navigationError = error }
      }
      const directDetail = response?.status === 302 && !!this.#search?.detail
        && /^\/owners\/\d+$/.test(new URL(this.#search.detail).pathname) && this.#page.url() === this.#search.detail
      if (directDetail) {
        const observed: Record<Detail, string> = {name: '', address: '', city: '', telephone: ''}
        let complete = true
        for (const field of Object.keys(detailLabels) as Detail[]) {
          const rows = this.#page.getByRole('row').filter({has: this.#page.getByRole('rowheader', {name: detailLabels[field], exact: true})})
          if (await rows.count().catch(() => 0) !== 1) { complete = false; break }
          observed[field] = normal(await rows.first().getByRole('cell').innerText().catch(() => ''))
        }
        const expected = {name: `${this.#input.firstName} ${this.#input.lastName}`, address: this.#input.address,
          city: this.#input.city, telephone: this.#input.telephone}
        const detailsMatch = complete && (Object.keys(expected) as Detail[]).every(field => observed[field] === expected[field])
        stateEvidence.push(await this.#event('submission-state-observed', {state: detailsMatch ? 'registered' : 'unresolved',
          searchStatus: response?.status ?? 'unknown', detailUrl: this.#page.url(), detailsMatch,
          observed: JSON.stringify(observed)}))
        if (detailsMatch) {
          this.#state = 'registered'
          this.#registeredUrl = this.#page.url()
          return {state: 'registered', evidence: stateEvidence}
        }
      } else {
        const absent = !navigationError && response?.status === 200 && !response.target && this.#page.url() === searchUrl
          && await this.#page.getByText('has not been found', {exact: false}).isVisible().catch(() => false)
        stateEvidence.push(await this.#event('submission-state-observed', {state: absent ? 'absent' : 'unresolved',
        searchStatus: response?.status ?? 'unknown', searchUrl,
        navigationError: navigationError instanceof Error ? `${navigationError.name}: ${navigationError.message}` : ''}))
        if (absent && this.#state === 'not-dispatched' && this.#stats.consumed === 0 && this.#stats.fetchCalls === 0) {
          return {state: 'not-dispatched', evidence: stateEvidence}
        }
      }
      this.#state = 'uncertain'
      return {state: 'uncertain', reason: navigationError instanceof Error
        ? `Read-only surname search did not settle (${navigationError.name})`
        : 'Registration could not be established from a unique matching detail record', evidence: stateEvidence}
    } catch {
      this.#state = 'uncertain'
      return {state: 'uncertain', reason: 'Submission reconciliation or its evidence could not be persisted', evidence: []}
    }
  }

  /** Seal operations but keep request and environment guards installed until the owner disposes this context. */
  async close(): Promise<void> {
    this.#closed = true
    this.#permit = undefined
    await Promise.allSettled([...this.#pending])
  }
}
