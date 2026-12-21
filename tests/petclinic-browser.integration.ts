import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium, expect } from '@playwright/test'
import {setTimeout as delay} from 'node:timers/promises'
import { clinic, origin, owner } from '../spikes/clinic.ts'
import { RunRecord } from '../src/evidence.ts'
import { RunExecution } from '../src/execution.ts'
import { PetclinicBrowser } from '../src/petclinic/browser.ts'
import type { OperationAttempt, RunProgress } from '../src/domain.ts'
import type { BrowserProposal } from '../src/petclinic/browser.ts'
import { checkCoverage, validateIntent } from '../src/petclinic/scenario.ts'
import type { IntentDraft } from '../src/petclinic/scenario.ts'

const register = '名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する'
const search = '姓を使って登録した人を探す'
const details = '詳細の氏名、住所、市、電話番号が登録時の入力に一致する'
const changedDetails = '詳細の氏名、住所、市、電話番号を照合し、市は Newtown と一致することを確認する'
const mode = process.env.CLINIC_BROWSER_CASE ?? 'normal'
const countAssertionText = '検索結果は一件で、' + details
const assertionText = mode === 'changed-expectation' ? changedDetails
  : mode.startsWith('count-assertion-') || mode === 'search-multiple-results' || mode === 'search-malformed-results' ? countAssertionText : details
const refs = Object.keys(owner).map(inputId => ({callId: 1, inputId}))
const inputs = Object.entries(owner).map(([id, value]) => {
  const start = register.indexOf(value)
  return {id, value, quote: value, span: {start, end: start + value.length}}
})
function draft(quote: string, predicate: string, inputRefs: IntentDraft['instructions'][number]['inputRefs'], expectedValues: IntentDraft['expectedValues'] = []): IntentDraft {
  return {unsupported: [], inputs: predicate === 'register' ? inputs : [], expectedValues,
    instructions: [{predicate, quote, span: {start: 0, end: quote.length}, inputRefs}]}
}
const changedCityStart = changedDetails.indexOf('Newtown')
const countUniqueText = '検索結果は一件で'
const countUniqueEnd = countUniqueText.length
const countDetailsStart = countAssertionText.indexOf(details)
const detailDraft = mode === 'changed-expectation' ? draft(changedDetails, 'details', refs.filter(ref => ref.inputId !== 'city'),
  [{id: 'city', field: 'city', value: 'Newtown', quote: 'Newtown', span: {start: changedCityStart, end: changedCityStart + 7}}])
  : draft(details, 'details', refs)
const countDraft: IntentDraft = {unsupported: [], inputs: [], expectedValues: [], instructions: [
  {predicate: 'unique', quote: countUniqueText, span: {start: 0, end: countUniqueEnd}, inputRefs: []},
  {predicate: 'details', quote: details, span: {start: countDetailsStart, end: countDetailsStart + details.length}, inputRefs: refs},
]}
const drafts = [draft(register, 'register', refs), draft(search, 'search', refs.filter(ref => ref.inputId === 'lastName')),
  mode.startsWith('count-assertion-') || mode === 'search-multiple-results' || mode === 'search-malformed-results' ? countDraft : detailDraft]
type Choice =
  | {role: 'link' | 'button'; name: string}
  | {role: 'textbox'; name: string; field: keyof typeof owner}
  | {role: 'row'; name: string; field: 'name' | 'address' | 'city' | 'telephone'}

const app = await clinic()
try {
  const browser = await chromium.launch({env: {PATH: process.env.PATH!, HOME: process.env.HOME!}})
  try {
    const context = await browser.newContext({serviceWorkers: 'block', locale: 'en-US'})
    const page = await context.newPage()
    const requests: Array<{method: string; url: string}> = []
    let workers = 0
    let sockets = 0
    context.on('request', request => requests.push({url: request.url(), method: request.method()}))
    context.on('serviceworker', () => workers++)
    page.on('worker', () => workers++)
    page.on('websocket', () => sockets++)
    const artifacts = resolve(process.env.PLAYHELMER_TEST_ARTIFACTS ?? '.playhelmer')
    await mkdir(artifacts, {recursive: true})
    const root = await mkdtemp(join(artifacts, 'petclinic-23-record-'))
    const record = await RunRecord.create(root, 'integration')
    if (!record.ok) throw Error('record')
    const failDispatch = mode === 'storage-failure'
    const storage = failDispatch ? {runId: record.value.runId, append: async (event: Parameters<typeof record.value.append>[0]) => {
      const result = await record.value.append(event)
      return event.kind === 'dispatching' ? {ok: false as const, error: {kind: 'write' as const, message: 'injected after publish'}} : result
    }} : record.value
    const target = await PetclinicBrowser.attach(page, origin, storage, owner, {serviceWorkers: 'block'},
      mode === 'after-transfer-timeout' ? {afterTransferResponse: async () => {
        await delay(11000)
        throw Error('injected lost registration response after server transfer')
      }} : {})
    await page.goto(origin + '/owners/find')
    const choices: Record<string, Choice[]> = {
      absence: [{role: 'textbox', name: 'Last Name', field: 'lastName'}, {role: 'button', name: 'Find Owner'}],
      register: [{role: 'link', name: 'Add Owner'},
        {role: 'textbox', name: 'First Name', field: 'firstName'}, {role: 'textbox', name: 'Last Name', field: 'lastName'},
        {role: 'textbox', name: 'Address', field: 'address'}, {role: 'textbox', name: 'City', field: 'city'},
        {role: 'textbox', name: 'Telephone', field: 'telephone'}, {role: 'button', name: 'Add Owner'}],
      search: [{role: 'link', name: 'FIND OWNERS'}, {role: 'textbox', name: 'Last Name', field: 'lastName'}, {role: 'button', name: 'Find Owner'}],
      details: [{role: 'row', name: 'Name', field: 'name'}, {role: 'row', name: 'Address', field: 'address'},
        {role: 'row', name: 'City', field: 'city'}, {role: 'row', name: 'Telephone', field: 'telephone'}],
    }
    if (mode.startsWith('count-assertion-')) choices.unique = []
    if (mode === 'outside') choices.absence = [{role: 'link', name: 'VETERINARIANS'}]
    if (mode === 'assert-click') choices.details = [{role: 'link', name: 'FIND OWNERS'}]
    let pending: BrowserProposal | undefined
    let submission: {attempt: OperationAttempt; progress: RunProgress} | undefined
    let recovered = false
    const run: RunExecution = new RunExecution('integration', {
      prepareCall: (source, progress) => validateIntent(source, drafts[source.id - 1]!, progress),
      nextOperation: async step => {
        if (step.id === 'unique' && step.operations.length === 0) {
          const observation = await target.observe()
          pending = {action: 'verify-search', observationId: observation.id}
          return {ok: true, value: {id: observation.id, effect: 'read', observation: [observation.evidence]}}
        }
        if (mode === 'partial-input-handoff' && step.id === 'register' && step.operations.length === 2 && !recovered) {
          return {ok: false, error: {code: 'temporarily-unavailable', reason: 'UI changed during partial form entry'}}
        }
        if (mode === 'handoff-search' && step.id === 'search' && !recovered) {
          return {ok: false, error: {code: 'search-route-changed', reason: 'The previous search navigation is no longer available'}}
        }
        let choice = choices[step.id]?.[step.operations.length]
        if (mode === 'handoff-search' && step.id === 'search' && recovered && step.operations.length === 0) {
          choice = {role: 'link', name: 'Owners Search'}
        }
        if (!choice) return {ok: true, value: null}
        const observation = await target.observe()
        const candidate = observation.candidates.find(item => item.role === choice.role
          && (choice.role === 'row' ? item.name.startsWith(choice.name + ' ') : item.name.toLowerCase() === choice.name.toLowerCase()))
        if (!candidate && mode === 'handoff-search' && step.id === 'search' && !recovered) {
          return {ok: false, error: {code: 'locator-changed', reason: 'Saved search link is no longer present'}}
        }
        assert.ok(candidate, `${choice.role} ${choice.name} at ${page.url()}`)
        const selection = {observationId: observation.id, candidateId: candidate.id}
        pending = choice.role === 'textbox' ? {...selection, action: 'fill', field: choice.field}
          : choice.role === 'row' ? {...selection, action: 'compare', field: choice.field}
          : {...selection, action: 'click'}
        return {ok: true, value: {id: observation.id, effect: step.id === 'register' && choice.role === 'button' ? 'write' : 'read',
          observation: [observation.evidence]}}
      },
      reconcile: async context => {
        const reconciled = await target.reconcileSubmission()
        if (reconciled.state === 'uncertain') return {mode: 'stop', reason: {code: 'submission-unconfirmed', reason: reconciled.reason}, evidence: reconciled.evidence}
        if (mode === 'partial-input-handoff') {
          assert.equal(await page.locator('input[name="firstName"]').inputValue(), owner.firstName,
            'partially entered form value remains on the same Page across recovery')
        }
        if (mode === 'handoff-search') {
          await page.locator('a[href="/owners/find"]').evaluate(link => { link.textContent = 'Owners Search' })
        }
        recovered = true
        return {mode: 'continue', evidence: reconciled.evidence}
      },
      execute: (operation, attempt) => {
        const progress = run.progress
        if (operation.effect === 'write') submission = {attempt, progress}
        const comparison = pending?.action === 'compare' ? pending : undefined
        const standardAssertion = (['assertion-mismatch', 'assertion-ambiguous', 'assertion-throw'].includes(mode) && comparison)
          || (mode === 'count-assertion-throw' && pending?.action === 'verify-search') ? async () => {
            if (mode === 'assertion-throw' || mode === 'count-assertion-throw') throw Error('injected assertion infrastructure failure')
            if (!comparison) throw Error('Missing comparison proposal')
            const labels = {name: 'Name', address: 'Address', city: 'City', telephone: 'Telephone'}
            const field = comparison.field
            const label = labels[field]
            const expected = mode === 'changed-expectation' && field === 'city' ? 'Newtown'
              : field === 'name' ? `${owner.firstName} ${owner.lastName}` : owner[field]
            await expect(page.getByRole('row').filter({has: page.getByRole('rowheader', {name: label, exact: true})}))
              .toHaveText(`${label} ${expected}`, {timeout: 300})
          } : undefined
        const timeoutBoundary = operation.effect === 'write' && mode === 'before-dispatch-timeout'
          ? async () => {
              const button = page.getByRole('button', {name: 'Add Owner', exact: true})
              await button.evaluate(element => element.setAttribute('disabled', ''))
              await button.click({timeout: 100})
            }
          : undefined
        return target.execute(pending!, progress, attempt, standardAssertion ?? timeoutBoundary)
      },
      checkCoverage: progress => target.environmentViolation
        ? {status: 'incomplete', gaps: [{requirementId: 'supported-environment', reason: target.environmentViolation}]}
        : checkCoverage(progress),
    })
    if (mode === 'extra-page') await context.newPage()
    if (mode === 'before-dispatch-timeout' || mode === 'after-transfer-timeout') {
      await assert.rejects(run.act(register))
      const reconciled = await target.reconcileSubmission()
      assert.equal(reconciled.state, mode === 'before-dispatch-timeout' ? 'not-dispatched' : 'registered')
      const countResponse = await fetch(origin + '/owners?lastName=Helmerwick', {redirect: 'manual'})
      assert.equal(countResponse.status, mode === 'before-dispatch-timeout' ? 200 : 302)
      if (mode === 'after-transfer-timeout') {
        await assert.rejects(run.act(register))
        assert.equal(target.statistics.fetchCalls, 1, 'reconciliation and repeated AI intent never send a second registration')
      } else {
        assert.equal(target.statistics.fetchCalls, 0, 'pre-transfer timeout leaves no registration request')
      }
      assert.equal((await run.finish()).verdict, 'inconclusive')
    } else if (mode === 'outside' || mode === 'extra-page' || failDispatch) {
      await assert.rejects(run.act(register))
      if (failDispatch) assert.equal((await target.reconcileSubmission()).state, 'uncertain',
        'a missing transfer record cannot be treated as proof that the write did not happen')
      assert.equal((await run.finish()).verdict, 'inconclusive')
    } else {
      await run.act(register)
      await run.act(search)
      const before = requests.length
      if (mode === 'search-multiple-results' || mode === 'search-malformed-results') {
        const response = await fetch(origin + '/owners/new', {method: 'POST', redirect: 'manual',
          headers: {'content-type': 'application/x-www-form-urlencoded'},
          body: new URLSearchParams({firstName: 'Mira', lastName: owner.lastName, address: '99 Other Road', city: 'Elsewhere', telephone: '2025550199'})})
        assert.equal(response.status, 302, 'test setup adds a second matching owner')
        await page.goto(origin + '/owners?lastName=' + encodeURIComponent(owner.lastName))
        if (mode === 'search-malformed-results') await page.locator('#owners tbody').evaluate(body => body.remove())
      }
      const detailUrl = page.url()
      const assigned = await fetch(detailUrl).then(response => response.text())
      if (mode === 'mismatch' || mode === 'assertion-mismatch') await page.getByRole('row', {name: /Sampletown/}).getByRole('cell').evaluate(cell => {
        cell.textContent = 'Mismatch'
      })
      if (mode === 'assertion-ambiguous') await page.locator('table.table-striped').first().evaluate(table => {
        const row = document.createElement('tr')
        const header = document.createElement('th')
        const value = document.createElement('td')
        header.textContent = 'City'
        value.textContent = 'Differenttown'
        row.append(header, value)
        table.querySelector('tbody')?.append(row)
      })
      if (mode === 'count-assertion-mismatch') await page.getByRole('heading', {name: 'Owner Information', exact: true}).evaluate(heading => {
        const duplicate = document.createElement('h2')
        duplicate.textContent = heading.textContent
        heading.after(duplicate)
      })
      if (['assert-click', 'mismatch', 'changed-expectation', 'assertion-mismatch', 'assertion-ambiguous', 'assertion-throw', 'count-assertion-throw',
        'search-multiple-results', 'search-malformed-results'].includes(mode)) {
        await assert.rejects(run.assert(assertionText))
      }
      else await run.assert(assertionText)
      assert.deepEqual(requests.slice(before).filter(request => request.method !== 'GET'), [])
      const final = await run.finish()
      const expectedVerdict = ['assert-click', 'assertion-ambiguous', 'assertion-throw', 'count-assertion-throw', 'search-malformed-results'].includes(mode) ? 'inconclusive'
        : mode === 'mismatch' || mode === 'changed-expectation' || mode === 'assertion-mismatch' || mode === 'search-multiple-results' ? 'failed' : 'passed'
      assert.equal(final.verdict, expectedVerdict)
      if (mode === 'handoff-search' || mode === 'partial-input-handoff') {
        assert.equal(final.verdict, 'passed')
        assert.equal(final.progress.recoveries?.length, 1)
        assert.equal(final.progress.stop, undefined)
      }
      if (mode === 'mismatch' || mode === 'changed-expectation' || mode === 'assertion-mismatch') assert.equal(final.progress.mismatch?.expectationId, 'city')
      if (mode === 'count-assertion-mismatch') assert.equal(final.progress.mismatch, undefined,
        'duplicating an unrelated detail heading cannot disprove the single search result')
      if (mode === 'search-multiple-results') assert.equal(final.progress.mismatch?.expectationId, 'single-result')
      if (mode === 'search-malformed-results') assert.equal(final.progress.mismatch, undefined)
      assert.equal(await fetch(detailUrl).then(response => response.text()), assigned)
    }
    const expectRegistered = mode !== 'outside' && mode !== 'extra-page' && !failDispatch && mode !== 'before-dispatch-timeout'
    if (mode === 'normal' || failDispatch) {
      assert.ok(submission)
      assert.equal(target.submissionState, failDispatch ? 'uncertain' : 'registered')
      // Probe the next AI proposal at the boundary with the same frozen registration contract.
      // Moving the Page back to the form is test-only. It does not perform a business update.
      await page.goto(origin + '/owners/new')
      for (const [field, value] of Object.entries(owner)) await page.locator(`input[name=${field}]`).fill(value)
      const observation = await target.observe()
      const button = observation.candidates.find(candidate => candidate.role === 'button' && candidate.name === 'Add Owner')
      assert.ok(button)
      const attempt = {...submission.attempt, attemptId: 100, operationId: observation.id}
      const progress = structuredClone(submission.progress)
      const step = progress.calls[attempt.callId - 1]?.steps.find(step => step.id === attempt.stepId)
      assert.ok(step)
      Object.assign(step, {operations: [...step.operations, {operation: {id: observation.id, effect: 'write', observation: [observation.evidence]},
        state: 'started', attemptId: attempt.attemptId, startedAt: 0, evidence: []}]})
      const result = await target.execute({action: 'click', candidateId: button.id, observationId: observation.id}, progress, attempt)
      assert.ok('stop' in result && result.stop.code === 'invalid-operation')
    }
    assert.equal(target.statistics.fetchCalls, Number(expectRegistered))
    assert.equal(target.statistics.responses, Number(expectRegistered))
    assert.equal(target.statistics.requests, mode === 'outside' || mode === 'extra-page' || mode === 'before-dispatch-timeout' ? 0 : 1)
    assert.equal(target.statistics.consumed, mode === 'outside' || mode === 'extra-page' || mode === 'before-dispatch-timeout' ? 0 : 1)
    const result = await fetch(origin + '/owners?lastName=Helmerwick', {redirect: 'manual'})
    assert.equal(result.status, expectRegistered && mode !== 'search-multiple-results' && mode !== 'search-malformed-results' ? 302 : 200)
    if (expectRegistered && mode !== 'search-multiple-results' && mode !== 'search-malformed-results') assert.match(result.headers.get('location') ?? '', /^\/owners\/\d+$/)
    if (!expectRegistered) assert.match(await result.text(), /has not been found/)
    assert.equal(workers, 0)
    assert.equal(sockets, 0)
    const events = await RunRecord.read(root, 'integration')
    if (!events.ok) throw Error('evidence')
    const dispatch = events.value.find(event => event.kind === 'dispatching')
    if (mode === 'outside' || mode === 'extra-page' || mode === 'before-dispatch-timeout') assert.equal(dispatch, undefined)
    else {
      assert.ok(dispatch?.data && typeof dispatch.data === 'object' && 'attemptId' in dispatch.data)
      const attemptId = dispatch.data.attemptId
      const started = events.value.findIndex(event => event.kind === 'attempt-start' && event.data && typeof event.data === 'object'
        && 'attemptId' in event.data && event.data.attemptId === attemptId)
      assert.ok(started >= 0 && started < events.value.indexOf(dispatch))
      assert.deepEqual(dispatch.data, events.value[started]?.data)
    }
    if (mode === 'outside' || mode === 'assert-click') {
      assert.ok(events.value.some(event => event.kind === 'proposal' && event.data && typeof event.data === 'object'
        && 'allowed' in event.data && event.data.allowed === false))
    }
    if (mode === 'extra-page') {
      assert.equal(target.environmentViolation, 'additional Page')
      assert.ok(events.value.some(event => event.kind === 'unsupported-environment'
        && event.data && typeof event.data === 'object' && 'feature' in event.data && event.data.feature === 'additional Page'))
      await assert.rejects(target.observe(), /Unsupported browser feature/)
    }
    await target.close()
    console.log(mode, JSON.stringify({recordRoot: root, workers, sockets, observedRequests: requests.length, ...target.statistics}))
  } finally {
    await browser.close()
  }
} finally {
  await app.stop()
}
