import assert from 'node:assert/strict'
import test from 'node:test'
import { validateIntent, validateFrozenContract, checkCoverage } from '../src/petclinic/scenario.ts'
import type { IntentDraft } from '../src/petclinic/scenario.ts'
import type { CallProgress, CallSource, RunProgress, OperationOutcome } from '../src/domain.ts'

const reg = '姓 Helmerwick の候補がないことを前提に、登録画面を開く。名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する。'
const search = '検索画面に戻り、登録した姓で検索する。'
const verify = '検索結果は一件で、詳細の氏名と住所が登録時の入力に一致する。市と電話番号も登録時の入力に一致する。'

function draft(text: string, parts: [string, string][], registrationCallId = 1): IntentDraft {
  let cursor = 0
  const refs: Record<string, string[]> = {
    register: ['firstName', 'lastName', 'address', 'city', 'telephone'], search: ['lastName'],
    'name-address': ['firstName', 'lastName', 'address'], 'city-phone': ['city', 'telephone'],
    details: ['firstName', 'lastName', 'address', 'city', 'telephone'],
    'detail-name': ['firstName', 'lastName'], 'detail-address': ['address'],
    'detail-city': ['city'], 'detail-phone': ['telephone'],
  }
  const instructions = parts.map(([predicate, quote]) => {
    const start = text.indexOf(quote, cursor)
    assert.ok(start >= 0)
    cursor = start + quote.length
    return { predicate, quote, span: { start, end: cursor }, inputRefs: (refs[predicate] ?? []).map(inputId => ({callId: registrationCallId, inputId})) }
  })
  const registration = instructions.find(item => item.predicate === 'register')
  const fields = {firstName: 'Mina', lastName: 'Helmerwick', address: '42 Test Lane', city: 'Sampletown', telephone: '2025550142'}
  const inputs = registration ? Object.entries(fields).map(([id, value]) => {
    const start = text.indexOf(value, registration.span.start)
    return {id, value, quote: value, span: {start, end: start + value.length}}
  }) : []
  return {instructions, inputs, unsupported: []}
}

test('supports opening the form before a separate registration call with derived absence evidence', () => {
  const form = '登録画面を開く'
  const registration = '名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する'
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', form), draft(form, [['open-form', form]]), calls))
  calls.push(completed(source(2, 'act', registration), draft(registration, [['register', registration]], 2), calls))
  assert.deepEqual(calls[1]!.contract!.steps.map(step => step.id), ['absence', 'register'])
  calls.push(completed(source(3, 'act', search), draft(search, [['search', search.slice(0, -1)]], 2), calls))
  const text = '詳細の氏名、住所、市、電話番号が登録時の入力に一致する'
  calls.push(completed(source(4, 'assert', text), draft(text, [['details', text]], 2), calls))
  assert.equal(checkCoverage(progress(calls)).status, 'complete')
  const missing = structuredClone(calls)
  Object.assign(missing[1]!.steps[0]!, {postconditions: []})
  assert.equal(checkCoverage(progress(missing)).status, 'incomplete')
})

test('permits a distinct uniqueness assertion after the detail comparisons', () => {
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', reg), draftReg, calls))
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  const text = '詳細の氏名、住所、市、電話番号が登録時の入力に一致する'
  calls.push(completed(source(3, 'assert', text), draft(text, [['details', text]]), calls))
  const unique = '検索結果が1件であることを確認し'
  calls.push(completed(source(4, 'assert', unique), draft(unique, [['unique', unique]]), calls))
  assert.equal(checkCoverage(progress(calls)).status, 'complete')
})

test('a failed derived absence check after opening the form prevents registration', async () => {
  const { RunExecution } = await import('../src/execution.ts')
  const form = '登録画面を開く'
  const registration = '名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する'
  const proposals = [draft(form, [['open-form', form]]), draft(registration, [['register', registration]], 2)]
  const started: string[] = []
  const run: InstanceType<typeof RunExecution> = new RunExecution('run', {
    prepareCall: (s, p) => validateIntent(s, proposals[s.id - 1]!, p),
    nextOperation: step => ({ok: true, value: step.operations.length ? null : {id: step.id, effect: step.id === 'register' ? 'write' : 'read'}}),
    execute: (operation, attempt) => {
      started.push(operation.id)
      if (operation.id === 'absence') return {state: 'stopped', stop: {code: 'target-error', reason: 'absence is unknown'}}
      const step = run.progress.calls[attempt.callId - 1]!.contract!.steps.find(item => item.id === attempt.stepId)!
      return {state: 'confirmed', evidence: [{runId: 'run', id: `evidence-${attempt.attemptId}`}], postconditions: step.postconditions}
    },
    checkCoverage,
  })
  await run.act(form)
  await assert.rejects(run.act(registration))
  assert.deepEqual(started, ['open-form', 'absence'])
  assert.equal((await run.finish()).verdict, 'inconclusive')
})

const draftReg = draft(reg, [['absence', '姓 Helmerwick の候補がないことを前提に'], ['open-form', '登録画面を開く'], ['register', '名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する']])
const draftSearch = draft(search, [['search', '検索画面に戻り、登録した姓で検索する']])
const draftVerify = draft(verify, [['unique', '検索結果は一件で'], ['name-address', '詳細の氏名と住所が登録時の入力に一致する'], ['city-phone', '市と電話番号も登録時の入力に一致する']])

function source(id: number, kind: 'act' | 'assert', text: string): CallSource { return { id, kind, text } }
function progress(calls: CallProgress[] = []): RunProgress { return { runId: 'run', calls } }
function completed(s: CallSource, d: IntentDraft, preceding: CallProgress[]): CallProgress {
  const result = validateIntent(s, d, progress(preceding))
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) throw new Error('invalid')
  return { source: s, contract: result.value, state: 'completed', steps: result.value.steps.map(step => ({
    id: step.id, state: 'verified', operations: [{operation: {id: 'observe', effect: 'read'}, attemptId: 1, startedAt: 0, state: 'confirmed', evidence: [...step.postconditions, ...step.expectations].map(id => ({runId: 'run', id: 'evidence-' + id}))}],
    postconditions: step.postconditions.map(id => ({ id, evidence: [{runId: 'run', id: 'evidence-' + id}] })),
    expectations: step.expectations.map(id => ({ id, evidence: [{runId: 'run', id: 'evidence-' + id}] })),
  })) }
}

test('derives absence and unique search evidence from registration and search instructions', () => {
  const registration = '名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する。'
  const registrationDraft = draft(registration, [['register', registration.slice(0, -1)]])
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', registration), registrationDraft, calls))
  assert.deepEqual(calls[0]!.contract!.steps.map(step => step.id), ['absence', 'register'])
  assert.deepEqual(calls[0]!.contract!.instructions[0]!.stepIds, ['absence', 'register'])
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  assert.ok(calls[1]!.contract!.steps[0]!.postconditions.includes('single-result'))
  const text = '詳細の氏名、住所、市、電話番号が登録時の入力に一致する。'
  calls.push(completed(source(3, 'assert', text), draft(text, [['details', text.slice(0, -1)]]), calls))
  assert.deepEqual(checkCoverage(progress(calls)), {status: 'complete'})
  for (const [callIndex, stepIndex, condition] of [[0, 0, 'no-match'], [1, 0, 'single-result']] as const) {
    const missing = structuredClone(calls)
    Object.assign(missing[callIndex]!.steps[stepIndex]!, {postconditions: missing[callIndex]!.steps[stepIndex]!.postconditions.filter(item => item.id !== condition)})
    assert.equal(checkCoverage(progress(missing)).status, 'incomplete')
  }
  const fabricated = structuredClone(calls)
  Object.assign(fabricated[0]!.contract!, {steps: fabricated[0]!.contract!.steps.filter(step => step.id !== 'absence')})
  assert.equal(checkCoverage(progress(fabricated)).status, 'incomplete')
})

test('does not start registration when the derived precondition cannot be confirmed', async () => {
  const { RunExecution } = await import('../src/execution.ts')
  const text = '名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する。'
  const proposal = draft(text, [['register', text.slice(0, -1)]])
  const started: string[] = []
  const run: InstanceType<typeof RunExecution> = new RunExecution('run', {
    prepareCall: (s, p) => validateIntent(s, proposal, p),
    nextOperation: step => ({ok: true, value: {id: step.id, effect: step.id === 'register' ? 'write' : 'read'}}),
    execute: (operation) => {
      started.push(operation.id)
      return {state: 'stopped', stop: {code: 'target-error', reason: 'absence is unknown'}}
    },
    checkCoverage,
  })
  await assert.rejects(run.act(text))
  assert.deepEqual(started, ['absence'])
  assert.equal((await run.finish()).verdict, 'inconclusive')
})

test('the common executor runs the derived precondition before registration', async () => {
  const { RunExecution } = await import('../src/execution.ts')
  const text = '名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する。'
  const proposal = draft(text, [['register', text.slice(0, -1)]])
  const started: string[] = []
  const run: InstanceType<typeof RunExecution> = new RunExecution('run', {
    prepareCall: (s, p) => validateIntent(s, proposal, p),
    nextOperation: step => ({ok: true, value: step.operations.length ? null : {id: step.id, effect: step.id === 'register' ? 'write' : 'read'}}),
    execute: (operation, attempt) => {
      started.push(operation.id)
      const step = run.progress.calls[attempt.callId - 1]!.contract!.steps.find(item => item.id === attempt.stepId)!
      return {state: 'confirmed', evidence: [{runId: 'run', id: `evidence-${attempt.attemptId}`}], postconditions: step.postconditions}
    },
    checkCoverage,
  })
  await run.act(text)
  assert.deepEqual(started, ['absence', 'register'])
})

test('validates the representative scenario and requires all evidenced steps', () => {
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', reg), draftReg, calls))
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  calls.push(completed(source(3, 'assert', verify), draftVerify, calls))
  assert.deepEqual(checkCoverage(progress(calls)), {status: 'complete'})
  assert.equal(checkCoverage(progress(calls.slice(0, 2))).status, 'incomplete')
  const [first, second, third] = calls
  const incomplete = structuredClone(third!)
  Object.assign(incomplete.steps.at(-1)!, { expectations: [] })
  assert.equal(checkCoverage(progress([first!, second!, incomplete])).status, 'incomplete')
})

test('requires each call’s progress to match its own contract even when overall order is unchanged', () => {
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', reg), draftReg, calls))
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  calls.push(completed(source(3, 'assert', verify), draftVerify, calls))
  assert.equal(checkCoverage(progress(calls)).status, 'complete')

  const moved = structuredClone(calls)
  const first = moved[0]!
  const second = moved[1]!
  Object.assign(first, {steps: first.steps.slice(0, -1)})
  Object.assign(second, {steps: [calls[0]!.steps.at(-1)!, ...second.steps]})
  assert.deepEqual(moved.flatMap(call => call.steps.map(step => step.id)), calls.flatMap(call => call.steps.map(step => step.id)))
  assert.equal(checkCoverage(progress(moved)).status, 'incomplete')
})

test('rejects missing, modified or invented source and unsupported conditions', () => {
  const s = source(1, 'act', reg)
  for (const d of [
    {...draftReg, instructions: draftReg.instructions.slice(1)},
    {...draftReg, unsupported: ['条件']},
    {...draftReg, instructions: draftReg.instructions.map((item, index) => index === 0 ? {...item, quote: '架空'} : item)},
    {...draftReg, instructions: draftReg.instructions.map((item, index) => index === 0 ? {...item, predicate: 'register'} : item)},
  ]) assert.equal(validateIntent(s, d, progress()).ok, false)
  const extra = search.replace('検索する', '市も絞り込んで検索する')
  assert.equal(validateIntent(source(2, 'act', extra), draft(extra, [['search', extra.slice(0, -1)]]), progress()).ok, false)
})

test('rejects missing or altered fixed values and search without registration source', () => {
  const changed = reg.replace('Mina', 'Lina')
  const changedDraft = draft(changed, [['absence', '姓 Helmerwick の候補がないことを前提に'], ['open-form', '登録画面を開く'], ['register', '名 Lina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する']])
  assert.equal(validateIntent(source(1, 'act', changed), changedDraft, progress()).ok, false)
  assert.equal(validateIntent(source(2, 'act', search), draftSearch, progress()).ok, false)
})

test('accepts supported paraphrases without loosening required meaning', () => {
  const alternate = '姓 Helmerwick が存在しないことを確認し、登録画面を表示する。名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 を登録する。'
  const d = draft(alternate, [['absence', '姓 Helmerwick が存在しないことを確認し'], ['open-form', '登録画面を表示する'], ['register', '名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 を登録する']])
  assert.equal(validateIntent(source(1, 'act', alternate), d, progress()).ok, true)
})

test('requires unmodified source provenance and evidence produced by confirmed operations', () => {
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', reg), draftReg, calls))
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  calls.push(completed(source(3, 'assert', verify), draftVerify, calls))
  const noSource = structuredClone(calls)
  Object.assign(noSource[0]!.contract!, {inputs: []})
  assert.equal(validateIntent(source(2, 'act', search), draftSearch, progress(noSource.slice(0, 1))).ok, false)
  assert.equal(checkCoverage(progress(noSource)).status, 'incomplete')
  const unbacked = structuredClone(calls)
  Object.assign(unbacked[2]!.steps[1]!.expectations[0]!, {evidence: [{runId: 'run', id: 'invented'}]})
  assert.equal(checkCoverage(progress(unbacked)).status, 'incomplete')
  const otherRun = structuredClone(calls)
  Object.assign(otherRun[2]!.steps[1]!.expectations[0]!, {evidence: [{runId: 'another', id: 'evidence-name'}]})
  assert.equal(checkCoverage(progress(otherRun)).status, 'incomplete')
})

test('a search paraphrase uses the same frozen surname and unrelated added text is rejected', () => {
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', reg), draftReg, calls))
  const text = '登録した人を姓で探す。'
  const proposal = draft(text, [['search', '登録した人を姓で探す']])
  const accepted = validateIntent(source(2, 'act', text), proposal, progress(calls))
  assert.equal(accepted.ok, true)
  if (accepted.ok) assert.deepEqual(accepted.value.instructions[0]?.inputRefs, [{callId: 1, inputId: 'lastName'}])
  assert.equal(validateIntent(source(2, 'act', text + '削除する。'), proposal, progress(calls)).ok, false)
})

test('missing an expected field or changing its referenced source is inconclusive', () => {
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', reg), draftReg, calls))
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  const omitted = '検索結果は一件で、詳細の氏名が登録時の入力に一致する。市と電話番号も登録時の入力に一致する。'
  const proposal = draft(omitted, [['unique', '検索結果は一件で'], ['name-address', '詳細の氏名が登録時の入力に一致する'], ['city-phone', '市と電話番号も登録時の入力に一致する']])
  assert.equal(validateIntent(source(3, 'assert', omitted), proposal, progress(calls)).ok, false)
})

test('works with the common executor and target-owned coverage', async () => {
  const { RunExecution } = await import('../src/execution.ts')
  const drafts = [draftReg, draftSearch, draftVerify]
  const run: InstanceType<typeof RunExecution> = new RunExecution('run', {
    prepareCall: (s, p) => validateIntent(s, drafts[s.id - 1]!, p),
    nextOperation: step => ({ok: true, value: step.operations.length ? null : {id: `observe-${step.id}`, effect: 'read'}}),
    execute: (_operation, attempt): OperationOutcome => {
      const call = run.progress.calls[attempt.callId - 1]!
      const step = call.contract!.steps.find(item => item.id === attempt.stepId)!
      return {state: 'confirmed', evidence: [{runId: 'run', id: `observation-${attempt.attemptId}`}],
        postconditions: step.postconditions, expectations: step.expectations}
    },
    checkCoverage,
  })
  await run.act(reg)
  await run.act(search)
  await run.assert(verify)
  assert.equal((await run.finish()).verdict, 'passed')
})

test('accepts the specified surname-search paraphrase and alternative complete expectations', () => {
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', reg), draftReg, calls))
  const searchText = '姓を使って登録した人を探す。'
  const searchDraft = draft(searchText, [['search', '姓を使って登録した人を探す']])
  calls.push(completed(source(2, 'act', searchText), searchDraft, calls))
  const assertion = '検索結果が1件であることを確認し、詳細画面で氏名と住所が登録した値と一致する。市と電話番号が登録した値と一致する。'
  const assertionDraft = draft(assertion, [['unique', '検索結果が1件であることを確認し'], ['name-address', '詳細画面で氏名と住所が登録した値と一致する'], ['city-phone', '市と電話番号が登録した値と一致する']])
  calls.push(completed(source(3, 'assert', assertion), assertionDraft, calls))
  assert.equal(checkCoverage(progress(calls)).status, 'complete')
})

test('freezes the source contract and nested input references', () => {
  const result = validateIntent(source(1, 'act', reg), draftReg, progress())
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.ok(Object.isFrozen(result.value))
  assert.ok(Object.isFrozen(result.value.inputs?.[0]?.span))
  assert.ok(Object.isFrozen(result.value.instructions.at(-1)?.inputRefs?.[0]))
  assert.throws(() => Object.assign(result.value.inputs![0]!, {value: 'Other'}), TypeError)
})

test('registration does not require a separate open-form instruction', () => {
  const text = '姓 Helmerwick の候補がないことを前提に、名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する。'
  const proposal = draft(text, [['absence', '姓 Helmerwick の候補がないことを前提に'], ['register', '名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する']])
  assert.equal(validateIntent(source(1, 'act', text), proposal, progress()).ok, true)
})

test('all four detail fields can be asserted in a single instruction', () => {
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', reg), draftReg, calls))
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  const text = '検索結果は一件で、詳細の氏名、住所、市、電話番号が登録時の入力に一致する。'
  const proposal = draft(text, [['unique', '検索結果は一件で'], ['details', '詳細の氏名、住所、市、電話番号が登録時の入力に一致する']])
  const result = validateIntent(source(3, 'assert', text), proposal, progress(calls))
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.deepEqual(result.value.steps.at(-1)?.expectations, ['name', 'address', 'city', 'telephone'])
    assert.deepEqual(result.value.expectations, [
      {id: 'single-result', value: '1', span: {start: 0, end: '検索結果は一件で'.length}, quote: '検索結果は一件で'},
      {id: 'name', value: 'Mina Helmerwick', span: {start: text.indexOf('詳細'), end: text.length - 1}, quote: '詳細の氏名、住所、市、電話番号が登録時の入力に一致する',
        inputRefs: [{callId: 1, inputId: 'firstName'}, {callId: 1, inputId: 'lastName'}]},
      {id: 'address', value: '42 Test Lane', span: {start: text.indexOf('詳細'), end: text.length - 1}, quote: '詳細の氏名、住所、市、電話番号が登録時の入力に一致する',
        inputRefs: [{callId: 1, inputId: 'address'}]},
      {id: 'city', value: 'Sampletown', span: {start: text.indexOf('詳細'), end: text.length - 1}, quote: '詳細の氏名、住所、市、電話番号が登録時の入力に一致する',
        inputRefs: [{callId: 1, inputId: 'city'}]},
      {id: 'telephone', value: '2025550142', span: {start: text.indexOf('詳細'), end: text.length - 1}, quote: '詳細の氏名、住所、市、電話番号が登録時の入力に一致する',
        inputRefs: [{callId: 1, inputId: 'telephone'}]},
    ])
    assert.ok(Object.isFrozen(result.value.expectations?.[0]?.inputRefs))
    assert.ok(Object.isFrozen(result.value.expectations?.[0]?.inputRefs?.[0]))
  }
})

test('missing proposed input provenance and references are explicitly rejected', () => {
  assert.equal(validateIntent(source(1, 'act', reg), {...draftReg, inputs: []}, progress()).ok, false)
  const changed = structuredClone(draftReg)
  Object.assign(changed.instructions.at(-1)!.inputRefs[0]!, {inputId: 'lastName'})
  assert.equal(validateIntent(source(1, 'act', reg), changed, progress()).ok, false)
})

test('the full scenario covers all fields without requiring a separate form step', () => {
  const text = '姓 Helmerwick の候補がないことを前提に、名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する。'
  const proposal = draft(text, [['absence', '姓 Helmerwick の候補がないことを前提に'], ['register', '名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する']])
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', text), proposal, calls))
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  const assertion = '検索結果は一件で、詳細の氏名、住所、市、電話番号が登録時の入力に一致する。'
  const assertDraft = draft(assertion, [['unique', '検索結果は一件で'], ['details', '詳細の氏名、住所、市、電話番号が登録時の入力に一致する']])
  calls.push(completed(source(3, 'assert', assertion), assertDraft, calls))
  assert.equal(checkCoverage(progress(calls)).status, 'complete')
  const extra = assertion.replace('電話番号が', '電話番号とメールが')
  const extraDraft = draft(extra, [['unique', '検索結果は一件で'], ['details', '詳細の氏名、住所、市、電話番号とメールが登録時の入力に一致する']])
  assert.equal(validateIntent(source(3, 'assert', extra), extraDraft, progress(calls.slice(0, 2))).ok, false)
})

test('rejects altered model values, quote spans, missing references, and swapped expectation references', () => {
  for (const mutation of [
    (d: IntentDraft) => Object.assign(d.inputs[0]!, {value: 'Lina'}),
    (d: IntentDraft) => Object.assign(d.inputs[0]!.span, {start: 0}),
    (d: IntentDraft) => Object.assign(d.instructions.at(-1)!, {inputRefs: []}),
  ]) {
    const altered = structuredClone(draftReg)
    mutation(altered)
    assert.equal(validateIntent(source(1, 'act', reg), altered, progress()).ok, false)
  }
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', reg), draftReg, calls))
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  const altered = structuredClone(draftVerify)
  Object.assign(altered.instructions[1]!.inputRefs[0]!, {inputId: 'address'})
  assert.equal(validateIntent(source(3, 'assert', verify), altered, progress(calls)).ok, false)
})

test('covers four detail fields across independent assert calls', () => {
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', reg), draftReg, calls))
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  const unique = '検索結果は一件で'
  calls.push(completed(source(3, 'assert', unique), draft(unique, [['unique', unique]]), calls))
  for (const [predicate, quote] of [
    ['detail-name', '詳細の氏名が登録時の入力に一致する'],
    ['detail-address', '詳細の住所が登録時の入力に一致する'],
    ['detail-city', '詳細の市が登録時の入力に一致する'],
    ['detail-phone', '詳細の電話番号が登録時の入力に一致する'],
  ] as [string, string][]) {
    calls.push(completed(source(calls.length + 1, 'assert', quote), draft(quote, [[predicate, quote]]), calls))
  }
  assert.equal(checkCoverage(progress(calls.slice(0, -1))).status, 'incomplete')
  assert.equal(checkCoverage(progress(calls)).status, 'complete')
})

test('checks independent fields in any order and rejects unsupported additions', () => {
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', reg), draftReg, calls))
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  const text = '検索結果は一件で、詳細の住所が登録時の入力に一致する、詳細の氏名が登録時の入力に一致する。'
  const proposal = draft(text, [['unique', '検索結果は一件で'], ['detail-address', '詳細の住所が登録時の入力に一致する'], ['detail-name', '詳細の氏名が登録時の入力に一致する']])
  calls.push(completed(source(3, 'assert', text), proposal, calls))
  assert.equal(checkCoverage(progress(calls)).status, 'incomplete')
  const rest = '詳細の電話番号が登録時の入力に一致する。詳細の市が登録時の入力に一致する。'
  calls.push(completed(source(4, 'assert', rest), draft(rest, [['detail-phone', '詳細の電話番号が登録時の入力に一致する'], ['detail-city', '詳細の市が登録時の入力に一致する']]), calls))
  assert.equal(checkCoverage(progress(calls)).status, 'complete')
  const altered = '詳細の住所とメールが登録時の入力に一致する'
  const badDraft = draft(altered, [['detail-address', altered]])
  assert.equal(validateIntent(source(3, 'assert', altered), badDraft, progress(calls.slice(0, 2))).ok, false)
})

test('individual detail comparisons require the correct frozen input references', () => {
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', reg), draftReg, calls))
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  const unique = '検索結果は一件で'
  calls.push(completed(source(3, 'assert', unique), draft(unique, [['unique', unique]]), calls))
  const text = '詳細の住所が登録時の入力に一致する'
  const proposal = draft(text, [['detail-address', text]])
  assert.equal(validateIntent(source(4, 'assert', text), proposal, progress(calls)).ok, true)
  const changed = structuredClone(proposal)
  Object.assign(changed.instructions[0]!.inputRefs[0]!, {inputId: 'city'})
  assert.equal(validateIntent(source(4, 'assert', text), changed, progress(calls)).ok, false)
  Object.assign(changed.instructions[0]!, {inputRefs: []})
  assert.equal(validateIntent(source(4, 'assert', text), changed, progress(calls)).ok, false)
})

test('freezes a source-cited independent city expectation without replacing the registration input', () => {
  const calls: CallProgress[] = []
  calls.push(completed(source(1, 'act', reg), draftReg, calls))
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  const text = '詳細の市が Newtown と一致することを確認する'
  const start = text.indexOf('Newtown')
  const proposal: IntentDraft = {
    ...draft(text, [['detail-city', text]]),
    instructions: [{predicate: 'detail-city', quote: text, span: {start: 0, end: text.length}, inputRefs: []}],
    expectedValues: [{id: 'city', field: 'city', value: 'Newtown', quote: 'Newtown', span: {start, end: start + 7}}],
  }
  const result = validateIntent(source(3, 'assert', text), proposal, progress(calls))
  assert.equal(result.ok, true, JSON.stringify(result))
  if (!result.ok) return
  assert.equal(calls[0]!.contract!.inputs?.find(input => input.id === 'city')?.value, 'Sampletown')
  assert.deepEqual(result.value.expectations, [{id: 'city', value: 'Newtown', quote: 'Newtown', span: {start, end: start + 7}}])
  const completedRun = completed(source(3, 'assert', text), proposal, calls)
  calls.push(completedRun)
  const otherFields = '詳細の氏名と住所が登録時の入力に一致する'
  calls.push(completed(source(4, 'assert', otherFields), draft(otherFields, [['name-address', otherFields]]), calls))
  const phone = '詳細の電話番号が登録時の入力に一致する'
  calls.push(completed(source(5, 'assert', phone), draft(phone, [['detail-phone', phone]]), calls))
  assert.deepEqual(checkCoverage(progress(calls)), {status: 'complete'})
})

test('rejects an expected value with missing, altered, or unrelated source provenance', () => {
  const calls: CallProgress[] = [completed(source(1, 'act', reg), draftReg, [])]
  calls.push(completed(source(2, 'act', search), draftSearch, calls))
  const text = '詳細の市が Newtown と一致することを確認する'
  const start = text.indexOf('Newtown')
  const proposal: IntentDraft = {...draft(text, [['detail-city', text]]),
    instructions: [{predicate: 'detail-city', quote: text, span: {start: 0, end: text.length}, inputRefs: []}],
    expectedValues: [{id: 'city', field: 'city', value: 'Newtown', quote: 'Newtown', span: {start, end: start + 7}}]}
  assert.equal(validateIntent(source(3, 'assert', text), {...proposal, expectedValues: []}, progress(calls)).ok, false)
  const oldInputFallback: IntentDraft = {...proposal, expectedValues: [], instructions: [{...proposal.instructions[0]!, inputRefs: [{callId: 1, inputId: 'city'}]}]}
  assert.equal(validateIntent(source(3, 'assert', text), oldInputFallback, progress(calls)).ok, false)
  assert.equal(validateIntent(source(3, 'assert', text), {...proposal, expectedValues: [{...proposal.expectedValues![0]!, quote: 'Sampletown'}]}, progress(calls)).ok, false)
  assert.equal(validateIntent(source(3, 'assert', text), {...proposal, expectedValues: [{...proposal.expectedValues![0]!, field: 'address' as 'city'}]}, progress(calls)).ok, false)
})

test('revalidates a saved Petclinic contract against its source with first-run meaning rules', () => {
  const calls: CallProgress[] = [completed(source(1, 'act', reg), draftReg, [])]
  const saved = calls[0]!.contract!
  assert.equal(validateFrozenContract(calls[0]!.source, saved, progress([])).ok, true)

  const altered = structuredClone(saved)
  Object.assign(altered.inputs!.find(input => input.id === 'city')!, {value: 'Newtown'})
  assert.equal(validateFrozenContract(calls[0]!.source, altered, progress([])).ok, false)
})
