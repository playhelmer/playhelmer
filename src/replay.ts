import { link, lstat, mkdir, open, readFile, readdir, stat, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import type { CallProgress, ContractInput, OperationProgress, ReplayDescriptor, ReplayLocator, RunContract, RunResult, StepProgress } from './domain.ts'

export type ReplayAction = ReplayDescriptor

export type ReplayOperationSource = Readonly<{
  callId: number
  stepId: string
  operationId: string
  attemptId: number
  effect: 'read' | 'write'
  action: ReplayAction
}>

export type ReplayOperationManifest = Readonly<{
  callId: number
  stepId: string
  operationId: string
  attemptId: number
  effect: 'read' | 'write'
  descriptor: ReplayDescriptor
  evidence: readonly Readonly<{ runId: string; id: string }>[]
}>

export type ReplayCandidate = Readonly<{
  formatVersion: 1
  candidateId: string
  runId: string
  calls: readonly Readonly<{ source: CallProgress['source']; contract: RunContract }>[]
  sourceOperations: readonly ReplayOperationManifest[]
  operations: readonly ReplayOperationSource[]
  code: string
}>

export type ReplayError = Readonly<{ code: 'ineligible-run' | 'incomplete-map' | 'invalid-contract' | 'invalid-action' | 'invalid-candidate' | 'storage'; reason: string }>
export type ReplayResult<T> = { ok: true; value: T } | { ok: false; error: ReplayError }

const failure = (code: ReplayError['code'], reason: string): ReplayResult<never> => ({ ok: false, error: { code, reason } })
const safeName = (name: unknown): name is string => typeof name === 'string' && name.trim().length > 0 && name.length <= 500
const safeId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(id)
const expectationInputIds = new Map<string, readonly string[]>([
  ['name', ['firstName', 'lastName']], ['address', ['address']], ['city', ['city']], ['telephone', ['telephone']],
])
const expectationLabels = new Map<string, string>([
  ['name', 'Name'], ['address', 'Address'], ['city', 'City'], ['telephone', 'Telephone'],
])
const exactKeys = (value: object, keys: readonly string[]) => {
  const actual = Object.keys(value).sort()
  return actual.length === keys.length && actual.every((key, index) => key === [...keys].sort()[index])
}

function inputFor(calls: readonly CallProgress[], ref: { callId: number; inputId: string }): ContractInput | undefined {
  const source = calls[ref.callId - 1]
  if (!source || source.source.id !== ref.callId) return undefined
  return source.contract?.inputs?.find(input => input.id === ref.inputId)
}

function sourceLiteralValue(expectationId: string, text: string): string | undefined {
  const label = expectationLabels.get(expectationId)
  if (!label) return undefined
  // Bind the exact full value to the expected field label; do not accept a
  // value merely because it appears after an unrelated field's "is" clause.
  const match = new RegExp(`^${label}\\s+is\\s+(.+?)\\s*[.!?]?$`, 'iu').exec(text)
  return match?.[1]?.trim()
}

function referencePlanMatches(expectation: RunContract['instructions'][number], contract: RunContract, stepId: string,
  calls: readonly CallProgress[]): boolean {
  const contractStep = contract.steps.find(step => step.id === stepId)
  if (!contractStep) return false
  const independentIds = new Set((contract.expectations ?? []).map(item => item.id))
  const expectedIds: string[] = []
  for (const id of contractStep.expectations) {
    if (independentIds.has(id)) continue
    const allowed = expectationInputIds.get(id)
    if (!allowed) return false
    expectedIds.push(...allowed)
  }
  const references = expectation.inputRefs ?? []
  if (!references.length) return true
  if (references.length !== expectedIds.length
    || !references.every((reference, index) => reference.inputId === expectedIds[index])) return false
  const values = references.map(reference => inputFor(calls, reference))
  if (values.some(value => !value)) return false
  for (let index = 0; index < references.length; index++) {
    if (references[index]!.inputId === 'firstName') {
      const next = references[index + 1]
      if (!next || next.inputId !== 'lastName' || next.callId !== references[index]!.callId) return false
    }
  }
  return true
}

function validContractReferences(calls: readonly CallProgress[]): boolean {
  return calls.every(call => call.contract?.instructions.every(instruction => (instruction.inputRefs ?? []).every(ref => {
    const source = calls[ref.callId - 1]
    const input = inputFor(calls, ref)
    return !!source && ref.callId <= call.source.id && !!input && input.span.start >= 0 && input.span.end <= source.source.text.length
      && source.source.text.slice(input.span.start, input.span.end) === input.quote
  })) ?? false)
}

function isValidContract(source: CallProgress['source'], contract: RunContract): boolean {
  if (!Array.isArray(contract.instructions) || !Array.isArray(contract.steps) || !contract.steps.length) return false
  if (!exactKeys(contract, [
    'instructions', ...(contract.inputs ? ['inputs'] : []), ...(contract.expectations ? ['expectations'] : []), 'steps',
  ])) return false
  const steps = contract.steps as RunContract['steps']
  const instructions = contract.instructions as RunContract['instructions']
  const stepIds = steps.map(step => step.id)
  if (stepIds.some(id => !safeId(id)) || new Set(stepIds).size !== stepIds.length) return false
  for (const instruction of instructions) {
    if (!exactKeys(instruction, instruction.inputRefs ? ['kind', 'span', 'quote', 'stepIds', 'inputRefs'] : ['kind', 'span', 'quote', 'stepIds'])
      || !exactKeys(instruction.span, ['start', 'end'])
      || !['precondition', 'action', 'expectation'].includes(instruction.kind) || !safeName(instruction.quote)
      || !Number.isInteger(instruction.span.start) || !Number.isInteger(instruction.span.end)
      || instruction.span.start < 0 || instruction.span.end <= instruction.span.start || instruction.span.end > source.text.length
      || source.text.slice(instruction.span.start, instruction.span.end) !== instruction.quote
      || !instruction.stepIds.length || instruction.stepIds.some(id => !stepIds.includes(id))) return false
  }
  for (const input of (contract.inputs ?? []) as NonNullable<RunContract['inputs']>) {
    if (!exactKeys(input, ['id', 'value', 'span', 'quote']) || !exactKeys(input.span, ['start', 'end'])
      || !safeId(input.id) || typeof input.value !== 'string' && typeof input.value !== 'number' && typeof input.value !== 'boolean'
      || !Number.isInteger(input.span.start) || !Number.isInteger(input.span.end) || input.span.start < 0
      || input.span.end <= input.span.start || input.span.end > source.text.length
      || source.text.slice(input.span.start, input.span.end) !== input.quote) return false
  }
  if (new Set((contract.inputs ?? []).map(input => input.id)).size !== (contract.inputs ?? []).length) return false
  const expectations = contract.expectations ?? []
  if (!Array.isArray(expectations) || expectations.length > 1) return false
  const literalCityValues = instructions.flatMap(item => {
    const match = /市(?:が|は) ([^\s。、，,.]{1,80}) と一致することを確認する/u.exec(item.quote)
    return match ? [{item, value: match[1]!}] : []
  })
  if (literalCityValues.length !== expectations.length) return false
  for (const expectation of expectations) {
    if (!exactKeys(expectation, ['id', 'field', 'value', 'span', 'quote']) || expectation.id !== 'city'
      || expectation.field !== 'city' || !safeName(expectation.value) || expectation.value !== expectation.quote
      || !expectation.span || !exactKeys(expectation.span, ['start', 'end'])
      || !Number.isInteger(expectation.span.start) || !Number.isInteger(expectation.span.end)
      || expectation.span.start < 0 || expectation.span.end <= expectation.span.start
      || expectation.span.end > source.text.length || source.text.slice(expectation.span.start, expectation.span.end) !== expectation.quote
      || !literalCityValues.some(({item, value}) => value === expectation.value && !item.inputRefs?.some(ref => ref.inputId === 'city')
        && item.kind === 'expectation' && item.stepIds.some(stepId => steps.find(step => step.id === stepId)?.expectations.includes(expectation.id))
        && item.quote.includes(expectation.quote))) return false
  }
  return steps.every(step => exactKeys(step, ['id', 'postconditions', 'expectations'])
    && Array.isArray(step.postconditions) && Array.isArray(step.expectations)
    && step.postconditions.every(safeId) && step.expectations.every(safeId))
}

function validateAction(action: ReplayAction, operation: OperationProgress, callId: number, calls: readonly CallProgress[], step: StepProgress): boolean {
  if (!action || typeof action !== 'object' || !action.locator || !exactKeys(action.locator, ['role', 'name']) || !safeName(action.locator.name)
    || !['button', 'link', 'textbox', 'row', 'heading'].includes(action.locator.role)) return false
  if (action.kind === 'click') return exactKeys(action, ['kind', 'locator'])
    && (operation.operation.effect === 'read' || operation.operation.effect === 'write')
  if (action.kind === 'fill') return exactKeys(action, ['kind', 'locator', 'inputRef'])
    && !!action.inputRef && exactKeys(action.inputRef, ['callId', 'inputId'])
    && Number.isInteger(action.inputRef.callId) && action.inputRef.callId > 0 && action.inputRef.callId <= callId
    && safeId(action.inputRef.inputId)
    && operation.operation.effect === 'read' && action.locator.role === 'textbox'
    && (() => {
      const source = calls[action.inputRef.callId - 1]
      const input = inputFor(calls, action.inputRef)
      return !!source && source.source.id === action.inputRef.callId && !!input
        && Number.isInteger(input.span.start) && Number.isInteger(input.span.end) && input.span.start >= 0
        && input.span.end <= source.source.text.length && source.source.text.slice(input.span.start, input.span.end) === input.quote
    })()
  if (action.kind === 'expect-text') {
    const contract = calls[callId - 1]?.contract
    const expectation = contract?.instructions.find(item => item.kind === 'expectation' && item.stepIds.includes(step.id))
    const frozenExpectation = contract?.expectations?.find(item => item.id === action.expectationId)
    const allReferences = expectation?.inputRefs ?? []
    const allowedInputIds = expectationInputIds.get(action.expectationId)
    const references = allReferences.filter(ref => allowedInputIds?.includes(ref.inputId) === true)
    const inputs = references.map(ref => inputFor(calls, ref))
    const inputIdsMatch = !!allowedInputIds && references.length === allowedInputIds.length
      && references.every((ref, index) => ref.inputId === allowedInputIds[index])
      && (action.expectationId !== 'name' || references[0]?.callId === references[1]?.callId)
    const referencedValues = inputs.map(input => input ? String(input.value) : undefined)
    const referencedExpectation = inputIdsMatch && referencedValues.every((value): value is string => value !== undefined)
      && (action.expectationId === 'name' ? referencedValues.join(' ') : referencedValues[0]) === action.expected
    const planMatches = !!expectation && referencePlanMatches(expectation, contract!, step.id, calls)
    const matchesIndependentExpectation = frozenExpectation
      ? action.expected === frozenExpectation.value && expectation?.quote.includes(frozenExpectation.quote) === true
      : false
    const matchesSourceValue = !frozenExpectation && allReferences.length === 0 && !!expectation
      && sourceLiteralValue(action.expectationId, expectation.quote) === action.expected
    const valid = exactKeys(action, ['kind', 'locator', 'expectationId', 'expected']) && operation.operation.effect === 'read'
      && step.expectations.some(item => item.id === action.expectationId)
      && !!expectation && safeName(action.expected)
      && planMatches
      && (frozenExpectation ? matchesIndependentExpectation : matchesSourceValue || referencedExpectation)
    return valid
  }
  return false
}

function operationKey(callId: number, stepId: string, operationId: string, attemptId: number): string {
  return `${callId}\u0000${stepId}\u0000${operationId}\u0000${attemptId}`
}

function candidateDigest(candidate: Omit<ReplayCandidate, 'candidateId'>): string {
  return createHash('sha256').update(JSON.stringify(candidate)).digest('hex')
}

function renderAction(action: ReplayAction, calls: readonly CallProgress[]): string {
  const locator = `page.getByRole(${JSON.stringify(action.locator.role)}, { name: ${JSON.stringify(action.locator.name)}, exact: true })`
  if (action.kind === 'click') return `await ${locator}.click({ timeout: operationTimeoutMs });`
  if (action.kind === 'fill') {
    const input = inputFor(calls, action.inputRef)!
    return `await ${locator}.fill(${JSON.stringify(String(input.value))}, { timeout: operationTimeoutMs });`
  }
  return `await expect(${locator}).toHaveText(${JSON.stringify(action.expected)}, { timeout: operationTimeoutMs });`
}

function generateCode(calls: readonly CallProgress[], operations: readonly ReplayOperationSource[]): string {
  const byCall = new Map<number, string[]>()
  for (const op of operations) {
    const body = byCall.get(op.callId) ?? []
    body.push(renderAction(op.action, calls))
    byCall.set(op.callId, body)
  }
  const lines = [
    'export async function replay(page, expect, operationTimeoutMs) {',
    '  if (!Number.isFinite(operationTimeoutMs) || operationTimeoutMs <= 0) throw new Error("Invalid operation timeout");',
  ]
  for (const call of calls) {
    lines.push(`  // Call ${call.source.id}: ${call.source.kind}`)
    for (const operation of byCall.get(call.source.id) ?? []) lines.push(`  ${operation}`)
  }
  lines.push('}')
  return lines.join('\n') + '\n'
}

/** Build a private candidate only from a complete, passing run and its actual confirmed operations. */
export function createReplayCandidate(result: RunResult): ReplayResult<ReplayCandidate> {
  const progress = result.progress
  if (result.verdict !== 'passed' || result.coverage?.status !== 'complete' || progress.stop || progress.mismatch
    || !progress.calls.length || progress.calls.some(call => call.state !== 'completed' || !call.contract)) {
    return failure('ineligible-run', 'A candidate requires a complete passing run with complete coverage')
  }
  const calls = structuredClone(progress.calls) as CallProgress[]
  for (const [callIndex, call] of calls.entries()) {
    if (call.source.id !== callIndex + 1 || !['act', 'assert'].includes(call.source.kind) || typeof call.source.text !== 'string') {
      return failure('invalid-contract', 'Source calls are not in their original order')
    }
    if (!call.contract || !isValidContract(call.source, call.contract)) return failure('invalid-contract', 'A frozen contract is invalid')
    if (call.steps.length !== call.contract.steps.length || call.steps.some((step, index) => step.id !== call.contract!.steps[index]?.id
      || step.state !== 'verified')) return failure('ineligible-run', 'A required step is not verified')
    for (const [index, step] of call.steps.entries()) {
      const planned = call.contract.steps[index]!
      if (!planned.postconditions.every(id => step.postconditions.some(item => item.id === id && item.evidence.length > 0))
        || !planned.expectations.every(id => step.expectations.some(item => item.id === id && item.evidence.length > 0))) {
        return failure('ineligible-run', 'A frozen postcondition or expectation is not covered by current evidence')
      }
      if (step.operations.some(item => item.state !== 'confirmed' || item.evidence.length === 0)) {
        return failure('ineligible-run', 'An operation is not confirmed with current evidence')
      }
    }
  }
  if (!validContractReferences(calls)) return failure('invalid-contract', 'A frozen input reference is unresolved or out of order')
  const expected = calls.flatMap(call => call.steps.flatMap(step => step.operations.map(op => ({callId: call.source.id, stepId: step.id, op}))))
  const actions: ReplayOperationSource[] = []
  for (const item of expected) {
    if (!item.op.operation.replay) return failure('incomplete-map', 'An executed operation has no target-validated replay descriptor')
    actions.push({callId: item.callId, stepId: item.stepId, operationId: item.op.operation.id, attemptId: item.op.attemptId,
      effect: item.op.operation.effect, action: item.op.operation.replay})
  }
  const expectedKeys = new Set(expected.map(({callId, stepId, op}) => operationKey(callId, stepId, op.operation.id, op.attemptId)))
  const providedKeys = actions.map(item => operationKey(item.callId, item.stepId, item.operationId, item.attemptId))
  if (providedKeys.length !== expected.length || new Set(providedKeys).size !== providedKeys.length
    || providedKeys.some(key => !expectedKeys.has(key))) return failure('incomplete-map', 'Every executed operation must have exactly one replay descriptor')
  const ordered = [...actions].sort((a, b) => a.callId - b.callId ||
    (calls[a.callId - 1]?.steps.findIndex(step => step.id === a.stepId) ?? 0) - (calls[b.callId - 1]?.steps.findIndex(step => step.id === b.stepId) ?? 0) ||
    (calls[a.callId - 1]?.steps.find(step => step.id === a.stepId)?.operations.findIndex(op => op.attemptId === a.attemptId) ?? 0) -
    (calls[b.callId - 1]?.steps.find(step => step.id === b.stepId)?.operations.findIndex(op => op.attemptId === b.attemptId) ?? 0))
  for (const source of ordered) {
    const call = calls[source.callId - 1]!
    const step = call.steps.find(item => item.id === source.stepId)!
    const operation = step.operations.find(item => item.attemptId === source.attemptId)!
    if (operation.operation.id !== source.operationId || operation.operation.effect !== source.effect
      || !validateAction(source.action, operation, source.callId, calls, step)
      || call.source.kind === 'assert' && source.action.kind !== 'expect-text') {
      return failure('invalid-action', 'A replay descriptor does not match the confirmed operation and frozen contract')
    }
  }
  for (const call of calls) {
    for (const step of call.steps) {
      const planned = call.contract!.steps.find(item => item.id === step.id)!
      for (const expectationId of planned.expectations) {
        if (!ordered.some(op => op.callId === call.source.id && op.stepId === step.id
          && op.action.kind === 'expect-text' && op.action.expectationId === expectationId)) {
          return failure('incomplete-map', 'Every frozen expectation needs a native Playwright assertion')
        }
      }
    }
  }
  const frozenCalls = calls.map(call => ({source: call.source, contract: call.contract!}))
  const sourceOperations = expected.map(({callId, stepId, op}) => ({callId, stepId, operationId: op.operation.id,
    attemptId: op.attemptId, effect: op.operation.effect, descriptor: op.operation.replay!, evidence: op.evidence}))
  const unsigned: Omit<ReplayCandidate, 'candidateId'> = {
    formatVersion: 1,
    runId: progress.runId,
    calls: frozenCalls,
    sourceOperations,
    operations: ordered,
    code: generateCode(calls, ordered),
  }
  const candidate: ReplayCandidate = {...unsigned, candidateId: candidateDigest(unsigned)}
  return validateReplayCandidate(candidate, result)
}

/** Validate stored data by reconstructing its structure and regenerating code from the fixed template. */
export function validateReplayCandidate(value: unknown, sourceResult: RunResult): ReplayResult<ReplayCandidate> {
  try {
    if (sourceResult.verdict !== 'passed' || sourceResult.coverage?.status !== 'complete'
      || sourceResult.progress.stop || sourceResult.progress.mismatch || !sourceResult.progress.calls.length) {
      return failure('ineligible-run', 'Authoritative source run is not a complete passing run')
    }
    if (!value || typeof value !== 'object') return failure('invalid-candidate', 'Candidate is not an object')
    const candidate = value as ReplayCandidate
    if (candidate.formatVersion !== 1 || !safeId(candidate.candidateId) || !safeId(candidate.runId)
      || !Array.isArray(candidate.calls) || !candidate.calls.length || !Array.isArray(candidate.sourceOperations)
      || !Array.isArray(candidate.operations)
      || typeof candidate.code !== 'string') return failure('invalid-candidate', 'Candidate envelope is invalid')
    if (!exactKeys(candidate, ['formatVersion', 'candidateId', 'runId', 'calls', 'sourceOperations', 'operations', 'code'])) {
      return failure('invalid-candidate', 'Candidate contains unsupported fields')
    }
    const {candidateId, ...unsigned} = candidate
    if (!/^[a-f0-9]{64}$/.test(candidateId) || candidateDigest(unsigned) !== candidateId) {
      return failure('invalid-candidate', 'Candidate content digest does not match')
    }
    const candidateCalls = candidate.calls as ReplayCandidate['calls']
    const candidateOperations = candidate.operations as ReplayOperationSource[]
    const sourceOperations = candidate.sourceOperations as ReplayOperationManifest[]
    const calls = candidateCalls.map(item => ({source: item.source, state: 'completed' as const,
      contract: item.contract, steps: item.contract.steps.map(step => ({id: step.id, state: 'verified' as const,
        operations: [] as OperationProgress[], postconditions: step.postconditions.map(id => ({id, evidence: [{runId: candidate.runId, id: 'stored'}]})),
        expectations: step.expectations.map(id => ({id, evidence: [{runId: candidate.runId, id: 'stored'}]}))}))}))
    if (candidateCalls.some(call => !exactKeys(call, ['source', 'contract']) || !exactKeys(call.source, ['id', 'kind', 'text'])
      || !call.source || !call.contract || !isValidContract(call.source, call.contract))) {
      return failure('invalid-contract', 'Stored frozen contract is invalid')
    }
    if (candidateCalls.some((call, index) => call.source.id !== index + 1 || !['act', 'assert'].includes(call.source.kind)
      || typeof call.source.text !== 'string')) return failure('invalid-contract', 'Stored calls are not in source order')
    if (candidate.runId !== sourceResult.progress.runId || candidateCalls.length !== sourceResult.progress.calls.length
      || candidateCalls.some((call, index) => !isDeepStrictEqual(call.source, sourceResult.progress.calls[index]?.source)
        || !isDeepStrictEqual(call.contract, sourceResult.progress.calls[index]?.contract))) {
      return failure('invalid-candidate', 'Candidate calls or contracts do not match the authoritative run')
    }
    if (!validContractReferences(calls)) return failure('invalid-contract', 'Stored input reference is unresolved or out of order')
    if (sourceOperations.some(source => !exactKeys(source, ['callId', 'stepId', 'operationId', 'attemptId', 'effect', 'descriptor', 'evidence'])
      || !source.descriptor || !Array.isArray(source.evidence) || !source.evidence.length)) {
      return failure('invalid-candidate', 'Source operation manifest is invalid')
    }
    const authoritativeOperations = sourceResult.progress.calls.flatMap(call => call.steps.flatMap(step => step.operations.map(op => ({
      callId: call.source.id, stepId: step.id, operationId: op.operation.id, attemptId: op.attemptId,
      effect: op.operation.effect, descriptor: op.operation.replay, evidence: op.evidence, state: op.state,
    }))))
    if (authoritativeOperations.length !== sourceOperations.length || authoritativeOperations.length !== candidateOperations.length
      || authoritativeOperations.some((source, index) => {
        const manifest = sourceOperations[index]
        const operation = candidateOperations[index]
        return source.state !== 'confirmed' || !manifest || !operation
          || source.callId !== manifest.callId || source.stepId !== manifest.stepId || source.operationId !== manifest.operationId
          || source.attemptId !== manifest.attemptId || source.effect !== manifest.effect
          || !isDeepStrictEqual(source.descriptor, manifest.descriptor) || !isDeepStrictEqual(source.evidence, manifest.evidence)
          || operation.callId !== source.callId || operation.stepId !== source.stepId || operation.operationId !== source.operationId
          || operation.attemptId !== source.attemptId || operation.effect !== source.effect
          || !isDeepStrictEqual(operation.action, source.descriptor)
      })) return failure('invalid-candidate', 'Candidate operations do not match the authoritative run')
    const callSources = candidateCalls.map(call => call.source)
    for (const op of candidateOperations) {
      if (!exactKeys(op, ['callId', 'stepId', 'operationId', 'attemptId', 'effect', 'action'])) {
        return failure('invalid-candidate', 'Operation mapping contains unsupported fields')
      }
      const call = calls[op.callId - 1]
      const step = call?.steps.find(item => item.id === op.stepId)
      if (!step || !safeId(op.operationId) || !Number.isInteger(op.attemptId) || op.attemptId <= 0) {
        return failure('invalid-candidate', 'Operation mapping is invalid')
      }
      const evidence = sourceOperations.find(source => source.callId === op.callId && source.stepId === op.stepId
        && source.operationId === op.operationId && source.attemptId === op.attemptId)?.evidence
      if (!evidence) return failure('invalid-candidate', 'Operation evidence is missing')
      const descriptor = sourceOperations.find(source => source.callId === op.callId && source.stepId === op.stepId
        && source.operationId === op.operationId && source.attemptId === op.attemptId)?.descriptor
      if (!descriptor) return failure('invalid-candidate', 'Operation descriptor is missing')
      const progress: OperationProgress = {operation: {id: op.operationId, effect: op.effect, replay: descriptor},
        attemptId: op.attemptId, startedAt: 0, state: 'confirmed', evidence}
      step.operations.push(progress)
    }
    const seen = new Set<string>()
    for (const op of candidateOperations) {
      const key = operationKey(op.callId, op.stepId, op.operationId, op.attemptId)
      if (seen.has(key)) return failure('invalid-candidate', 'Duplicate operation mapping')
      seen.add(key)
      const call = calls[op.callId - 1]!
      const step = call.steps.find(item => item.id === op.stepId)!
      const corresponding = candidateCalls[op.callId - 1]?.contract.steps.find(item => item.id === op.stepId)
      const operation = step.operations.find(item => item.operation.id === op.operationId && item.attemptId === op.attemptId)!
      if (!corresponding || !validateAction(op.action, operation, op.callId, callSources.map((source, index) => ({source, state: 'completed' as const, contract: candidateCalls[index]!.contract, steps: calls[index]!.steps})), step)
        || !isDeepStrictEqual(operation.operation.replay, op.action)
        || call.source.kind === 'assert' && op.action.kind !== 'expect-text') return failure('invalid-action', 'Stored replay action is invalid')
      if (op.action.kind === 'expect-text' && !corresponding.expectations.includes(op.action.expectationId)) {
        return failure('invalid-action', 'Stored expectation is not present in its frozen step')
      }
    }
    const manifestKeys = sourceOperations.map(source => `${operationKey(source.callId, source.stepId, source.operationId, source.attemptId)}\u0000${source.effect}`)
    const actionKeys = candidateOperations.map(op => `${operationKey(op.callId, op.stepId, op.operationId, op.attemptId)}\u0000${op.effect}`)
    if (manifestKeys.length !== actionKeys.length || new Set(manifestKeys).size !== manifestKeys.length
      || new Set(actionKeys).size !== actionKeys.length || manifestKeys.some(key => !actionKeys.includes(key))
      || sourceOperations.some(source => !Array.isArray(source.evidence) || !source.evidence.length || !source.descriptor
        || source.evidence.some(ref => ref.runId !== candidate.runId || !safeId(ref.id)))) {
      return failure('incomplete-map', 'Stored candidate omits or changes a source operation')
    }
    const orderedManifest = [...sourceOperations].sort((a, b) => a.callId - b.callId
      || (candidateCalls[a.callId - 1]?.contract.steps.findIndex(step => step.id === a.stepId) ?? 0)
        - (candidateCalls[b.callId - 1]?.contract.steps.findIndex(step => step.id === b.stepId) ?? 0)
      || a.attemptId - b.attemptId)
    if (orderedManifest.some((source, index) => {
      const operation = candidateOperations[index]
      return !operation || operationKey(operation.callId, operation.stepId, operation.operationId, operation.attemptId)
        !== operationKey(source.callId, source.stepId, source.operationId, source.attemptId)
    })) return failure('invalid-candidate', 'Operations are not in executed order')
    for (const [callIndex, call] of candidate.calls.entries()) {
      for (const step of call.contract.steps) {
        const actual = candidateOperations.filter(op => op.callId === callIndex + 1 && op.stepId === step.id)
        for (const expectationId of step.expectations) {
          if (!actual.some(op => op.action.kind === 'expect-text' && op.action.expectationId === expectationId)) {
            return failure('incomplete-map', 'A frozen expectation is not represented by native code')
          }
        }
      }
    }
    const generated = generateCode(calls, candidateOperations)
    if (generated !== candidate.code) return failure('invalid-candidate', 'Stored code differs from fixed-template output')
    return {ok: true, value: structuredClone(candidate)}
  } catch { return failure('invalid-candidate', 'Candidate structure could not be verified') }
}

/** A non-public stage area. It never replaces an existing candidate and writes each file atomically. */
export class StagedReplayStore {
  readonly #root: string
  constructor(root: string) { this.#root = resolve(root) }

  async stage(candidate: ReplayCandidate, sourceResult: RunResult): Promise<ReplayResult<string>> {
    const verified = validateReplayCandidate(candidate, sourceResult)
    if (!verified.ok) return verified
    const directory = join(this.#root, 'candidates')
    const file = join(directory, `${candidate.candidateId}.json`)
    const temporary = join(directory, `.${candidate.candidateId}.${randomUUID()}.tmp`)
    try {
      await mkdir(directory, {recursive: true, mode: 0o700})
      const directoryMode = (await stat(directory)).mode & 0o777
      if ((directoryMode & 0o077) !== 0) throw new Error('Candidate directory is not private')
      const handle = await open(temporary, 'wx', 0o600)
      try { await handle.writeFile(JSON.stringify(candidate), 'utf8'); await handle.sync() } finally { await handle.close() }
      await link(temporary, file)
      return {ok: true, value: file}
    } catch {
      return failure('storage', 'Candidate could not be staged privately')
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
  }

  async read(candidateId: string, sourceResult: RunResult): Promise<ReplayResult<ReplayCandidate>> {
    if (!safeId(candidateId)) return failure('invalid-candidate', 'Candidate ID is invalid')
    try {
      const file = join(this.#root, 'candidates', `${candidateId}.json`)
      if (!(await lstat(file)).isFile()) return failure('invalid-candidate', 'Stored candidate is not a regular file')
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
      const result = validateReplayCandidate(parsed, sourceResult)
      if (!result.ok || result.value.candidateId !== candidateId) return failure('invalid-candidate', 'Stored candidate failed verification')
      return result
    } catch { return failure('storage', 'Candidate could not be read') }
  }

  async list(): Promise<ReplayResult<string[]>> {
    try {
      const entries = await readdir(join(this.#root, 'candidates'))
      return {ok: true, value: entries.filter(item => /^[A-Za-z0-9._:-]+\.json$/.test(item)).sort()}
    } catch { return failure('storage', 'Candidate directory could not be read') }
  }
}

export function sameReplayCandidate(left: unknown, right: unknown): boolean {
  return isDeepStrictEqual(left, right)
}
