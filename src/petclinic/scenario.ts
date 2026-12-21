import { isDeepStrictEqual } from 'node:util'
import type {
  CallSource, ContractExpectation, ContractInput, CoverageGap, CoverageResult, InputReference, Instruction, Result,
  RunContract, RunProgress, SourceSpan, Step, Stop,
} from '../domain.ts'

/** Only these MVP meanings are supported; unrecognised wording must stop the run. */
export type Predicate = 'absence' | 'open-form' | 'register' | 'search' | 'unique' | 'name-address' | 'city-phone' | 'details' | 'detail-name' | 'detail-address' | 'detail-city' | 'detail-phone'
export type TargetExpectationDraft = Readonly<{
  id: string
  field: 'city'
  value: string
  span: SourceSpan
  quote: string
}>
export type IntentDraft = Readonly<{
  instructions: readonly Readonly<{ predicate: string; quote: string; span: SourceSpan; inputRefs: readonly InputReference[] }>[]
  inputs: readonly ContractInput[]
  expectedValues?: readonly TargetExpectationDraft[]
  unsupported: readonly string[]
}>

const predicates: readonly Predicate[] = ['absence', 'open-form', 'register', 'search', 'unique', 'name-address', 'city-phone', 'details', 'detail-name', 'detail-address', 'detail-city', 'detail-phone']
const expressions: Record<Predicate, RegExp> = {
  absence: /^姓 Helmerwick (?:の(?:候補|登録者|オーナー)が(?:ない|存在しない)ことを(?:前提に|確認し)|が存在しないことを確認し)$/u,
  'open-form': /^(?:登録画面|オーナーの登録画面|新規登録画面)を(?:開く|表示する)$/u,
  register: /^名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 (?:で登録する|を登録する)$/u,
  search: /^(?:(?:検索画面に戻り、)?登録した姓で検索する|登録した人を姓で探す|姓を使って登録した人を探す)$/u,
  unique: /^(?:検索結果は(?:一件|1件)で|検索結果が(?:一件|1件)であることを確認し)$/u,
  'name-address': /^(?:詳細の氏名と住所が登録時の入力に一致する|詳細画面で氏名と住所が登録した値と一致する)$/u,
  'detail-name': /^詳細の氏名が登録時の入力に一致する$/u,
  'detail-address': /^詳細の住所が登録時の入力に一致する$/u,
  'detail-city': /^(?:詳細の市が登録時の入力に一致する|詳細の市が [^\s。、，,.]{1,80} と一致することを確認する)$/u,
  'detail-phone': /^詳細の電話番号が登録時の入力に一致する$/u,
  details: /^(?:詳細の氏名、住所、市、電話番号が登録時の入力に一致する|詳細の氏名、住所、市、電話番号を照合し、市は [^\s。、，,.]{1,80} と一致することを確認する)$/u,
  'city-phone': /^(?:市と電話番号も登録時の入力に一致する|市と電話番号が登録した値と一致する)$/u,
}
const fields = { firstName: 'Mina', lastName: 'Helmerwick', address: '42 Test Lane', city: 'Sampletown', telephone: '2025550142' } as const
const stepFor: Record<Predicate, Step> = {
  absence: {id: 'absence', postconditions: ['no-match'], expectations: []},
  'open-form': {id: 'open-form', postconditions: ['form-open'], expectations: []},
  register: {id: 'register', postconditions: ['fixed-fields', 'registered'], expectations: []},
  search: {id: 'search', postconditions: ['surname-search', 'detail', 'single-result'], expectations: []},
  unique: {id: 'unique', postconditions: [], expectations: ['single-result']},
  'name-address': {id: 'name-address', postconditions: [], expectations: ['name', 'address']},
  'detail-name': {id: 'detail-name', postconditions: [], expectations: ['name']},
  'detail-address': {id: 'detail-address', postconditions: [], expectations: ['address']},
  'detail-city': {id: 'detail-city', postconditions: [], expectations: ['city']},
  'detail-phone': {id: 'detail-phone', postconditions: [], expectations: ['telephone']},
  details: {id: 'details', postconditions: [], expectations: ['name', 'address', 'city', 'telephone']},
  'city-phone': {id: 'city-phone', postconditions: [], expectations: ['city', 'telephone']},
}
const requiredRefs: Partial<Record<Predicate, readonly (keyof typeof fields)[]>> = {
  register: ['firstName', 'lastName', 'address', 'city', 'telephone'],
  search: ['lastName'],
  'name-address': ['firstName', 'lastName', 'address'],
  'city-phone': ['city', 'telephone'],
  details: ['firstName', 'lastName', 'address', 'city', 'telephone'],
  'detail-name': ['firstName', 'lastName'],
  'detail-address': ['address'],
  'detail-city': ['city'],
  'detail-phone': ['telephone'],
}
const bases: readonly (readonly Predicate[])[] = [
  ['absence', 'register', 'search'],
  ['absence', 'open-form', 'register', 'search'],
  // A prior call can open the form before the registration input is known.
  // The later registration call must still prove absence before registering.
  ['open-form', 'absence', 'register', 'search'],
]
const details = new Set<Predicate>(['name-address', 'city-phone', 'details', 'detail-name', 'detail-address', 'detail-city', 'detail-phone'])
const requiredFields = ['name', 'address', 'city', 'telephone']
function validSteps(steps: readonly string[], complete = false): boolean {
  return bases.some(base => {
    const prefixLength = Math.min(base.length, steps.length)
    if (!steps.slice(0, prefixLength).every((step, index) => step === base[index])) return false
    if (steps.length < base.length) return !complete
    const remainder = steps.slice(base.length)
    const fields = new Set<string>()
    let uniquenessAsserted = false
    for (const id of remainder) {
      if (id === 'unique') {
        if (uniquenessAsserted) return false
        uniquenessAsserted = true
        continue
      }
      if (!details.has(id as Predicate)) return false
      for (const field of stepFor[id as Predicate].expectations) {
        if (fields.has(field)) return false
        fields.add(field)
      }
    }
    return !complete || requiredFields.every(field => fields.has(field))
  })
}
const isPrefix = (steps: readonly string[]) => validSteps(steps)
const isAct = (predicate: Predicate) => ['absence', 'open-form', 'register', 'search'].includes(predicate)
const separator = /^[\s。、，,.]*$/u
const invalid = (reason: string): Result<never, Stop> => ({ok: false, error: {code: 'unsupported-intent', reason}})

/** Validate a model interpretation against a bounded, conservative Petclinic vocabulary. */
export function validateIntent(source: CallSource, draft: IntentDraft, progress: RunProgress): Result<RunContract, Stop> {
  if ((source.kind !== 'act' && source.kind !== 'assert') || !draft || !Array.isArray(draft.instructions) || !Array.isArray(draft.unsupported)
    || !Array.isArray(draft.inputs) || draft.unsupported.length || !draft.instructions.length) return invalid('Unsupported or empty interpretation')
  const current = progress.calls.filter(call => call.source.id < source.id)
  if (current.some(call => call.state !== 'completed')) return invalid('Prior call not complete')
  const previous = current.flatMap(call => call.contract?.steps.map(step => step.id) ?? [])
  if (!isPrefix(previous)) return invalid('Prior step order is invalid')
  const local: Predicate[] = []
  let cursor = 0
  for (const item of draft.instructions) {
    if (!item || typeof item.quote !== 'string' || !item.span || !Number.isInteger(item.span.start)
      || !Number.isInteger(item.span.end) || item.span.start < cursor || item.span.end <= item.span.start
      || item.span.end > source.text.length || source.text.slice(item.span.start, item.span.end) !== item.quote
      || !separator.test(source.text.slice(cursor, item.span.start))) return invalid('Source quotation is invalid or incomplete')
    const predicate = item.predicate as Predicate
    if (!predicates.includes(predicate) || !expressions[predicate].test(item.quote)
      || (source.kind === 'act') !== isAct(predicate)) return invalid('Meaning or step order is unsupported')
    local.push(predicate)
    cursor = item.span.end
  }
  if (!separator.test(source.text.slice(cursor))) return invalid('Source contains an unsupported instruction')

  // The mandatory absence check is an application precondition for registration,
  // even when the author did not write a separate instruction for it.
  const implicitAbsence = local.includes('register') && ![...previous, ...local].includes('absence')
  const planned = [...local]
  if (implicitAbsence) planned.splice(planned.indexOf('open-form') < 0 ? planned.indexOf('register') : planned.indexOf('open-form'), 0, 'absence')
  if (!isPrefix([...previous, ...planned])) return invalid('Meaning or step order is unsupported')

  const register = draft.instructions.find(item => item.predicate === 'register')
  const inputs = register ? Object.entries(fields).map(([id, value]) => {
    // Search after the field label, avoiding the earlier occurrence in the absence condition.
    const start = source.text.indexOf(value, register.span.start)
    return {id, value, span: {start, end: start + value.length}, quote: value}
  }) : []
  if (!isDeepStrictEqual(draft.inputs, inputs)) return invalid('Model input values or their source do not match')
  const registration = register ? source.id : current.find(call => call.contract?.steps.some(step => step.id === 'register'))?.source.id
  if (local.some(predicate => requiredRefs[predicate]?.length) && !registration) return invalid('Input provenance is missing')
  if (!register && registration) {
    const original = current.find(call => call.source.id === registration)?.contract?.inputs
    if (!Object.entries(fields).every(([id, value]) => original?.some(input => input.id === id && input.value === value && input.quote === value))) {
      return invalid('Fixed registration inputs are missing')
    }
  }
  const expectedValues = draft.expectedValues ?? []
  if (!Array.isArray(expectedValues) || expectedValues.length > 1) return invalid('Expected values are invalid or ambiguous')
  const literalCityValues = draft.instructions.flatMap(item => {
    const match = /市(?:が|は) ([^\s。、，,.]{1,80}) と一致することを確認する/u.exec(item.quote)
    return match ? [{item, value: match[1]!}] : []
  })
  if (literalCityValues.length !== expectedValues.length) return invalid('Explicit expected city must be frozen independently of registration input')
  const expectedIds = new Set<string>()
  for (const expected of expectedValues) {
    if (!expected || expected.id !== 'city' || expected.field !== 'city' || expectedIds.has(expected.id)
      || typeof expected.value !== 'string' || expected.value.length < 1 || expected.value.length > 80
      || expected.value !== expected.quote || !expected.span || !Number.isInteger(expected.span.start)
      || !Number.isInteger(expected.span.end) || expected.span.start < 0 || expected.span.end <= expected.span.start
      || expected.span.end > source.text.length || source.text.slice(expected.span.start, expected.span.end) !== expected.quote
      || !literalCityValues.some(({item, value}) => value === expected.value && ['detail-city', 'details'].includes(item.predicate)
        && item.span.start <= expected.span.start && item.span.end >= expected.span.end && item.quote.includes(expected.quote))) {
      return invalid('Expected value source or field is invalid')
    }
    expectedIds.add(expected.id)
  }
  const frozenExpectations: ContractExpectation[] = local.flatMap(predicate => {
    if (predicate === 'unique') {
      const instruction = draft.instructions.find(item => item.predicate === predicate)!
      return [{id: 'single-result', value: '1', span: {...instruction.span}, quote: instruction.quote}]
    }
    if (!details.has(predicate)) return []
    const instruction = draft.instructions.find(item => item.predicate === predicate)!
    return stepFor[predicate].expectations.map(id => {
      const independent = expectedValues.find(item => item.id === id)
      const value = independent?.value ?? (id === 'name' ? `${fields.firstName} ${fields.lastName}` : fields[id as keyof typeof fields])
      const inputIds: readonly (keyof typeof fields)[] = id === 'name' ? ['firstName', 'lastName'] : [id as keyof typeof fields]
      const inputRefs = independent ? [] : inputIds.map(inputId => ({callId: registration!, inputId}))
      return {id, value, span: independent?.span ?? instruction.span, quote: independent?.quote ?? instruction.quote,
        ...(inputRefs.length ? {inputRefs} : {})}
    })
  })
  const instructions: Instruction[] = []
  for (const item of draft.instructions) {
    const predicate = item.predicate as Predicate
    const inputRefs: InputReference[] = (requiredRefs[predicate] ?? []).filter(inputId => !expectedIds.has(inputId))
      .map(inputId => ({callId: registration!, inputId}))
    if (!isDeepStrictEqual(item.inputRefs, inputRefs)) return invalid('Model value references do not match source inputs')
    instructions.push({kind: predicate === 'absence' ? 'precondition' : isAct(predicate) ? 'action' : 'expectation',
      span: {...item.span}, quote: item.quote, stepIds: implicitAbsence && predicate === 'register' ? ['absence', 'register'] : [predicate], ...(inputRefs.length ? {inputRefs} : {})})
  }

  return {ok: true, value: freezeContract({instructions, inputs, ...(frozenExpectations.length ? {expectations: frozenExpectations.map(value => ({...value, span: {...value.span}}))} : {}),
    steps: planned.map(predicate => structuredClone(stepFor[predicate]))})}
}

/** Rebuild and compare a persisted target contract using the same source-meaning rules as a first run. */
export function validateFrozenContract(source: CallSource, contract: RunContract, progress: RunProgress): Result<RunContract, Stop> {
  if (!contract || !Array.isArray(contract.instructions) || !Array.isArray(contract.steps)) {
    return invalid('Saved contract is missing or malformed')
  }
  const instructions: IntentDraft['instructions'][number][] = []
  for (const instruction of contract.instructions) {
    let predicate: string
    if (instruction.stepIds.length === 2 && instruction.stepIds[0] === 'absence' && instruction.stepIds[1] === 'register') {
      predicate = 'register'
    } else if (instruction.stepIds.length === 1) {
      predicate = instruction.stepIds[0]!
    } else {
      return invalid('Saved contract contains an unsupported target step mapping')
    }
    instructions.push({predicate, quote: instruction.quote, span: instruction.span, inputRefs: instruction.inputRefs ?? []})
  }
  const expectedValues: TargetExpectationDraft[] = (contract.expectations ?? [])
    .filter(item => item.id === 'city' && item.inputRefs === undefined)
    .map(item => ({id: item.id, field: 'city', value: item.value, span: item.span, quote: item.quote}))
  const checked = validateIntent(source, {unsupported: [], inputs: contract.inputs ?? [], instructions,
    ...(expectedValues.length ? {expectedValues} : {})}, progress)
  if (!checked.ok) return checked
  if (!isDeepStrictEqual(checked.value, contract)) return invalid('Saved contract does not match the source-derived Petclinic meaning')
  return checked
}

function freezeContract(contract: RunContract): RunContract {
  for (const input of contract.inputs ?? []) { Object.freeze(input.span); Object.freeze(input) }
  for (const expectation of contract.expectations ?? []) {
    Object.freeze(expectation.span)
    for (const ref of expectation.inputRefs ?? []) Object.freeze(ref)
    if (expectation.inputRefs) Object.freeze(expectation.inputRefs)
    Object.freeze(expectation)
  }
  for (const instruction of contract.instructions) {
    Object.freeze(instruction.span)
    for (const ref of instruction.inputRefs ?? []) Object.freeze(ref)
    if (instruction.inputRefs) Object.freeze(instruction.inputRefs)
    Object.freeze(instruction.stepIds)
    Object.freeze(instruction)
  }
  for (const step of contract.steps) { Object.freeze(step.postconditions); Object.freeze(step.expectations); Object.freeze(step) }
  if (contract.inputs) Object.freeze(contract.inputs)
  if (contract.expectations) Object.freeze(contract.expectations)
  Object.freeze(contract.instructions)
  Object.freeze(contract.steps)
  return Object.freeze(contract)
}

/** Only verified evidence from this run can cover each target-owned requirement. */
export function checkCoverage(progress: RunProgress): CoverageResult {
  const gaps: CoverageGap[] = []
  for (const [index, call] of progress.calls.entries()) {
    if (call.source.id !== index + 1) gaps.push({requirementId: 'sequence', reason: 'Call sequence is invalid'})
    const contract = call.contract
    if (!contract) {
      gaps.push({requirementId: 'contract', reason: 'Validated source contract is missing', callId: call.source.id})
      continue
    }
    if (!isDeepStrictEqual(contract.steps.map(step => step.id), call.steps.map(step => step.id))) {
      gaps.push({requirementId: 'sequence', reason: 'Call progress does not match its contract', callId: call.source.id})
    }
    const checked = validateFrozenContract(call.source, contract, progress)
    if (!checked.ok) {
      gaps.push({requirementId: 'contract', reason: 'Source contract no longer validates', callId: call.source.id})
    }
  }
  const flattened = progress.calls.flatMap(call => call.steps.map(step => ({call, step})))
  const actual = flattened.map(item => item.step.id)
  if (!validSteps(actual, true)) {
    gaps.push({requirementId: 'sequence', reason: 'Step sequence is incomplete or unsupported'})
  }
  for (const entry of flattened) {
    const predicate = entry.step.id as Predicate
    const required = stepFor[predicate]
    if (!required) { gaps.push({requirementId: predicate, reason: 'Unsupported step'}); continue }
    const validRefs = (references: readonly {runId: string; id: string}[]) => references.length > 0
      && references.every(ref => ref.runId === progress.runId && !!ref.id.trim())
    const backedByOperation = (references: readonly {runId: string; id: string}[]) => validRefs(references)
      && references.every(ref => entry?.step.operations.some(op => op.state === 'confirmed'
        && op.evidence.some(evidence => evidence.runId === ref.runId && evidence.id === ref.id)))
    if (!entry || entry.step.id !== predicate || entry.call.state !== 'completed' || entry.step.state !== 'verified'
      || !entry.step.operations.some(operation => operation.state === 'confirmed' && validRefs(operation.evidence))
      || !required.postconditions.every(id => entry.step.postconditions.some(v => v.id === id && backedByOperation(v.evidence)))
      || !required.expectations.every(id => entry.step.expectations.some(v => v.id === id && backedByOperation(v.evidence)))) {
      gaps.push({requirementId: predicate, reason: 'Required step or current-run evidence is missing'})
    }
  }
  return gaps.length ? {status: 'incomplete', gaps: gaps as [CoverageGap, ...CoverageGap[]]} : {status: 'complete'}
}
