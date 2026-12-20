import assert from 'node:assert/strict'
import test from 'node:test'
import { PetclinicBrowser, allowedReadUrl, validRegistration, instructionForAttempt } from '../src/petclinic/browser.ts'
import type { RunProgress } from '../src/domain.ts'
import type { Route } from '@playwright/test'

const origin = 'http://127.0.0.1:18765'
const input = {firstName: 'Mina', lastName: 'Helmerwick', address: '42 Test Lane', city: 'Sampletown', telephone: '2025550142'}

test('limits reads to the configured origin and Petclinic read paths', () => {
  assert.equal(allowedReadUrl(origin, origin + '/owners/find'), true)
  assert.equal(allowedReadUrl(origin, origin + '/owners?lastName=Helmerwick'), true)
  for (const url of ['http://127.0.0.1:18766/owners/find', origin + '/owners/12/edit', origin + '/owners/12/pets/new', origin + '/owners/12;jsessionid=x', origin + '/owners/find?redirect=https://example.com']) {
    assert.equal(allowedReadUrl(origin, url), false, url)
  }
})

test('registration accepts exactly the frozen five form values', () => {
  assert.equal(validRegistration(new URLSearchParams(input).toString(), input), true)
  assert.equal(validRegistration(new URLSearchParams({...input, city: 'Other'}).toString(), input), false)
  assert.equal(validRegistration(new URLSearchParams({...input, extra: 'x'}).toString(), input), false)
  assert.equal(validRegistration(new URLSearchParams(input).toString() + '&city=Other', input), false)
})

test('accepts an operation only when it belongs to the active call, step and frozen source instruction', () => {
  const attempt = {callId: 1, stepId: 'register', operationId: 'op', attemptId: 7}
  const progress: RunProgress = {runId: 'run', calls: [{source: {id: 1, kind: 'act', text: '登録する'}, state: 'active',
    contract: {inputs: [], instructions: [{kind: 'action', quote: '登録する', span: {start: 0, end: 4}, stepIds: ['register']}],
      steps: [{id: 'register', postconditions: ['registered'], expectations: []}]},
    steps: [{id: 'register', state: 'active', postconditions: [], expectations: [],
      operations: [{operation: {id: 'op', effect: 'write'}, attemptId: 7, startedAt: 0, state: 'started', evidence: []}]}]}]}
  assert.equal(instructionForAttempt(progress, attempt)?.quote, '登録する')
  assert.equal(instructionForAttempt(progress, {...attempt, stepId: 'other'}), undefined)
  assert.equal(instructionForAttempt(progress, {...attempt, attemptId: 8}), undefined)
  const changed = structuredClone(progress)
  Object.assign(changed.calls[0]!.source, {text: '別の操作'})
  assert.equal(instructionForAttempt(changed, attempt), undefined)
})

test('does not execute a proposal backed only by a caller-supplied quotation', async () => {
  const events: import('../src/evidence.ts').RunEvent[] = []
  const page = {url: () => 'about:blank', workers: () => [], on: () => {}, context: () => ({
    pages: () => [page], serviceWorkers: () => [],
    route: async () => {}, on: () => {},
  })} as unknown as import('@playwright/test').Page
  const browser = await PetclinicBrowser.attach(page, origin, {
    runId: 'run',
    append: async event => {events.push(event); return {ok: true, value: {runId: 'run', file: '000000000001.json'}}},
  }, input, {serviceWorkers: 'block'})
  const result = await browser.execute({action: 'click', candidateId: '1', observationId: '1'},
    {runId: 'run', calls: []},
    {callId: 1, stepId: 'register', operationId: 'op', attemptId: 7})
  assert.equal(result.state, 'stopped')
  assert.ok('stop' in result && result.stop.code === 'invalid-contract')
  assert.equal(events.find(event => event.kind === 'proposal')?.data && (events.find(event => event.kind === 'proposal')?.data as Record<string, unknown>).denialCode, 'missing-instruction')
})

test('rejects an incompatible Page and stops observation after an unsupported feature appears', async () => {
  const handlers = new Map<string, () => void>()
  const contextHandlers = new Map<string, () => void>()
  let url = origin
  let routeHandler: ((route: Route) => Promise<void>) | undefined
  const page = {url: () => url, workers: () => [], context: () => context,
    on: (event: string, callback: () => void) => handlers.set(event, callback),
    off: (event: string) => handlers.delete(event),
  } as unknown as import('@playwright/test').Page
  const context = {pages: () => [page], serviceWorkers: () => [],
    route: async (_pattern: string, handler: (route: Route) => Promise<void>) => { routeHandler = handler },
    unroute: async () => { routeHandler = undefined },
    on: (event: string, callback: () => void) => contextHandlers.set(event, callback),
    off: (event: string) => contextHandlers.delete(event),
  }
  const events: import('../src/evidence.ts').RunEvent[] = []
  const storage = {runId: 'run',
    append: async (event: import('../src/evidence.ts').RunEvent) => {
      events.push(event)
      return {ok: true as const, value: {runId: 'run', file: '000000000001.json'}}
    },
  }
  const attach = () => PetclinicBrowser.attach(page, origin, storage, input, {serviceWorkers: 'block'})
  await assert.rejects(attach(), /fresh, dedicated Page/)
  url = 'about:blank'
  const boundary = await attach()
  url = origin
  handlers.get('worker')!()
  await assert.rejects(boundary.observe(), /Unsupported browser feature observed: dedicated Worker/)
  assert.equal(boundary.environmentViolation, 'dedicated Worker')
  assert.deepEqual(events, [{kind: 'unsupported-environment', data: {feature: 'dedicated Worker'}}])
  await boundary.close()
  assert.equal(handlers.size, 3)
  assert.equal(contextHandlers.size, 2)
  assert.ok(routeHandler)
})

test('keeps the request guard installed until the context is disposed on normal and deadline shutdown', async () => {
  for (const deadline of [false, true]) {
    const handlers = new Map<string, () => void>()
    const contextHandlers = new Map<string, () => void>()
    let routeHandler: ((route: Route) => Promise<void>) | undefined
    let disposeContext!: () => void
    let contextClosed = false
    let unroutes = 0
    const disposal = new Promise<void>(resolve => { disposeContext = resolve })
    let context: {
      pages: () => unknown[]
      serviceWorkers: () => unknown[]
      route: (pattern: string, handler: (route: Route) => Promise<void>) => Promise<void>
      unroute: () => Promise<void>
      close: () => Promise<void>
      on: (event: string, callback: () => void) => void
      off: (event: string) => void
    }
    const page = {url: () => 'about:blank', workers: () => [], context: () => context,
      on: (event: string, callback: () => void) => handlers.set(event, callback),
      off: (event: string) => handlers.delete(event),
    } as unknown as import('@playwright/test').Page
    context = {
      pages: () => [page], serviceWorkers: () => [],
      route: async (_pattern, handler) => { routeHandler = handler },
      unroute: async () => { unroutes++; routeHandler = undefined },
      close: async () => { await disposal; contextClosed = true; routeHandler = undefined; handlers.clear(); contextHandlers.clear() },
      on: (event, callback) => contextHandlers.set(event, callback),
      off: event => contextHandlers.delete(event),
    }
    const boundary = await PetclinicBrowser.attach(page, origin, {
      runId: 'run', append: async () => ({ok: true, value: {runId: 'run', file: '000000000001.json'}}),
    }, input, {serviceWorkers: 'block'})

    const stopping = boundary.close()
    let closing: Promise<void>
    if (deadline) closing = context.close()
    else {
      await stopping
      closing = context.close()
    }
    await stopping
    assert.equal(contextClosed, false)
    assert.equal(unroutes, 0)
    assert.ok(routeHandler)

    let aborted = false
    let fetched = 0
    await routeHandler({request: () => ({method: () => 'GET'}),
      abort: async () => { aborted = true }, fetch: async () => { fetched++; throw Error('must not fetch') }} as unknown as Route)
    assert.equal(aborted, true)
    assert.equal(fetched, 0)

    disposeContext()
    await closing
    assert.equal(contextClosed, true)
    assert.equal(routeHandler, undefined)
  }
})
