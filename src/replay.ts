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

export type ReplayOperationFunction = (page: unknown, expect: unknown, operationTimeoutMs: number, evidence?: Map<string, unknown>) => Promise<void>

/** Imports only the exact generated ESM that was structurally verified with its candidate. */
export async function loadReplayFunctions(candidate: ReplayCandidate): Promise<readonly ReplayOperationFunction[]> {
  const encoded = Buffer.from(candidate.code, 'utf8').toString('base64')
  const module = await import(`data:text/javascript;base64,${encoded}`) as Record<string, unknown>
  return candidate.operations.map((_, index) => {
    const fn = module[`operation_${index + 1}`]
    if (typeof fn !== 'function') throw Error('Verified replay module is missing an operation function')
    return fn as ReplayOperationFunction
  })
}

export type ReplayError = Readonly<{ code: 'ineligible-run' | 'incomplete-map' | 'invalid-contract' | 'invalid-action' | 'invalid-candidate' | 'storage'; reason: string }>
export type ReplayResult<T> = { ok: true; value: T } | { ok: false; error: ReplayError }

const failure = (code: ReplayError['code'], reason: string): ReplayResult<never> => ({ ok: false, error: { code, reason } })
const safeName = (name: unknown): name is string => typeof name === 'string' && name.trim().length > 0 && name.length <= 500
const safeId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(id)
const validLocator = (value: unknown): value is ReplayLocator => !!value && typeof value === 'object'
  && ((exactKeys(value, ['role', 'name']) && typeof (value as ReplayLocator & {role?: unknown}).role === 'string'
    && ['button', 'link', 'textbox', 'row', 'heading', 'cell'].includes((value as {role: string}).role)
    && safeName((value as {name: unknown}).name))
    || (exactKeys(value, ['selector']) && typeof (value as {selector?: unknown}).selector === 'string'
      && /^input\[name="[A-Za-z][A-Za-z0-9_-]{0,127}"\]$/.test((value as {selector: string}).selector)))
const exactKeys = (value: object, keys: readonly string[]) => {
  const actual = Object.keys(value).sort()
  return actual.length === keys.length && actual.every((key, index) => key === [...keys].sort()[index])
}
function validInputReferences(value: unknown): value is readonly {callId: number; inputId: string}[] {
  return Array.isArray(value) && value.every(ref => !!ref && typeof ref === 'object' && exactKeys(ref, ['callId', 'inputId'])
    && Number.isSafeInteger(ref.callId) && ref.callId > 0 && safeId(ref.inputId))
}
function validOptionalInputReferences(value: unknown): boolean {
  return value === undefined || validInputReferences(value)
}

function inputFor(calls: readonly CallProgress[], ref: { callId: number; inputId: string }): ContractInput | undefined {
  const source = calls[ref.callId - 1]
  if (!source || source.source.id !== ref.callId) return undefined
  return source.contract?.inputs?.find(input => input.id === ref.inputId)
}

function validContractReferences(calls: readonly CallProgress[]): boolean {
  return calls.every(call => {
    if (!call.contract) return false
    const references = [...call.contract.instructions.flatMap(instruction => instruction.inputRefs ?? []),
      ...(call.contract.expectations ?? []).flatMap(expectation => expectation.inputRefs ?? [])]
    return references.every(ref => {
    const source = calls[ref.callId - 1]
    const input = inputFor(calls, ref)
    return !!source && ref.callId <= call.source.id && !!input && input.span.start >= 0 && input.span.end <= source.source.text.length
      && source.source.text.slice(input.span.start, input.span.end) === input.quote
    })
  })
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
      || !validOptionalInputReferences(instruction.inputRefs)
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
  if (!Array.isArray(expectations)) return false
  const expectationIds = new Set<string>()
  for (const expectation of expectations) {
    if (!exactKeys(expectation, expectation.inputRefs ? ['id', 'value', 'span', 'quote', 'inputRefs'] : ['id', 'value', 'span', 'quote'])
      || !safeId(expectation.id) || expectationIds.has(expectation.id)
      || !safeName(expectation.value) || !safeName(expectation.quote)
      || !expectation.span || !exactKeys(expectation.span, ['start', 'end'])
      || !Number.isInteger(expectation.span.start) || !Number.isInteger(expectation.span.end)
      || expectation.span.start < 0 || expectation.span.end <= expectation.span.start
      || expectation.span.end > source.text.length || source.text.slice(expectation.span.start, expectation.span.end) !== expectation.quote
      || !validOptionalInputReferences(expectation.inputRefs)
      || !steps.some(step => step.expectations.includes(expectation.id))
      || !instructions.some(instruction => instruction.kind === 'expectation' && instruction.stepIds.some(stepId =>
        steps.some(step => step.id === stepId && step.expectations.includes(expectation.id)))
        && instruction.span.start <= expectation.span.start && instruction.span.end >= expectation.span.end)) return false
    expectationIds.add(expectation.id)
  }
  for (const instruction of instructions) {
    if (instruction.kind !== 'expectation') continue
    const expectedReferences = instruction.stepIds.flatMap(stepId => {
      const step = steps.find(item => item.id === stepId)
      return step?.expectations.flatMap(id => expectations.find(item => item.id === id)?.inputRefs ?? []) ?? []
    })
    if (!isDeepStrictEqual(instruction.inputRefs ?? [], expectedReferences)) return false
  }
  return steps.every(step => exactKeys(step, ['id', 'postconditions', 'expectations'])
    && Array.isArray(step.postconditions) && Array.isArray(step.expectations)
    && step.postconditions.every(safeId) && step.expectations.every(safeId))
}

function validateAction(action: ReplayAction, operation: OperationProgress, callId: number, calls: readonly CallProgress[], step: StepProgress): boolean {
  if (!action || typeof action !== 'object' || !(action.kind === 'expect-count' && action.response
    && action.locator && 'selector' in action.locator && exactKeys(action.locator, ['selector'])
    && /^#[A-Za-z][A-Za-z0-9_-]*$/.test(action.locator.selector) || validLocator(action.locator))) return false
  if (action.kind === 'click') return (action.capture === undefined
    ? exactKeys(action, ['kind', 'locator'])
    : exactKeys(action, ['kind', 'locator', 'capture']) && operation.operation.effect === 'read'
      && exactKeys(action.capture, ['path', 'query', 'inputRef'])
      && typeof action.capture.path === 'string' && /^\/[a-zA-Z0-9/_-]+$/.test(action.capture.path)
      && safeId(action.capture.query) && !!action.capture.inputRef
      && exactKeys(action.capture.inputRef, ['callId', 'inputId'])
      && action.capture.inputRef.callId <= callId && !!inputFor(calls, action.capture.inputRef))
    && 'role' in action.locator && (operation.operation.effect === 'read' || operation.operation.effect === 'write')
  if (action.kind === 'fill') return exactKeys(action, ['kind', 'locator', 'inputRef'])
    && !!action.inputRef && exactKeys(action.inputRef, ['callId', 'inputId'])
    && Number.isInteger(action.inputRef.callId) && action.inputRef.callId > 0 && action.inputRef.callId <= callId
    && safeId(action.inputRef.inputId)
    && operation.operation.effect === 'read' && (('role' in action.locator && action.locator.role === 'textbox') || 'selector' in action.locator)
    && (() => {
      const source = calls[action.inputRef.callId - 1]
      const input = inputFor(calls, action.inputRef)
      return !!source && source.source.id === action.inputRef.callId && !!input
        && Number.isInteger(input.span.start) && Number.isInteger(input.span.end) && input.span.start >= 0
        && input.span.end <= source.source.text.length && source.source.text.slice(input.span.start, input.span.end) === input.quote
    })()
  if (action.kind === 'expect-text') {
    const contract = calls[callId - 1]?.contract
    const frozenExpectation = contract?.expectations?.find(item => item.id === action.expectationId)
    const valid = exactKeys(action, ['kind', 'locator', 'expectationId', 'expected']) && operation.operation.effect === 'read'
      && step.expectations.some(item => item.id === action.expectationId)
      && safeName(action.expected) && !!frozenExpectation && frozenExpectation.value === action.expected
    return valid
  }
  if (action.kind === 'expect-count') {
    const frozenExpectation = calls[callId - 1]?.contract?.expectations?.find(item => item.id === action.expectationId)
    const rule = action.response
    return (rule === undefined ? exactKeys(action, ['kind', 'locator', 'expectationId', 'expectedCount'])
      : exactKeys(action, ['kind', 'locator', 'expectationId', 'expectedCount', 'response'])
        && exactKeys(rule, ['sourceCallId', 'sourceStepId', 'redirectPathPattern', 'table', 'header', 'body', 'columns', 'rowLinkPathPattern'])
        && Number.isSafeInteger(rule.sourceCallId) && rule.sourceCallId > 0 && rule.sourceCallId < callId
        && safeId(rule.sourceStepId) && [rule.redirectPathPattern, rule.table, rule.header, rule.body, rule.rowLinkPathPattern].every(safeName)
        && Number.isSafeInteger(rule.columns) && rule.columns > 0
        && calls[rule.sourceCallId - 1]?.steps.filter(item => item.id === rule.sourceStepId)
          .flatMap(item => item.operations).filter(item => item.operation.replay?.kind === 'click'
            && item.operation.replay.capture && item.state === 'confirmed').length === 1)
      && operation.operation.effect === 'read' && step.expectations.some(item => item.id === action.expectationId)
      && Number.isSafeInteger(action.expectedCount) && action.expectedCount >= 0
      && frozenExpectation?.value === String(action.expectedCount)
  }
  return false
}

function operationKey(callId: number, stepId: string, operationId: string, attemptId: number): string {
  return `${callId}\u0000${stepId}\u0000${operationId}\u0000${attemptId}`
}

function candidateDigest(candidate: Omit<ReplayCandidate, 'candidateId'>): string {
  return createHash('sha256').update(JSON.stringify(candidate)).digest('hex')
}

function renderAction(operation: ReplayOperationSource, calls: readonly CallProgress[]): string {
  const {action} = operation
  const locator = 'selector' in action.locator ? `page.locator(${JSON.stringify(action.locator.selector)})`
    : `page.getByRole(${JSON.stringify(action.locator.role)}, { name: ${JSON.stringify(action.locator.name)} })`
  if (action.kind === 'click' && action.capture) {
    const key = JSON.stringify(`${operation.callId}:${operation.stepId}`)
    const path = JSON.stringify(action.capture.path)
    const query = JSON.stringify(action.capture.query)
    const value = JSON.stringify(inputFor(calls, action.capture.inputRef)!.value)
    return `if (!(evidence instanceof Map)) throw new Error("Missing response evidence store");
  evidence.delete(${key});
  const url = new URL(${path}, page.url());
  url.searchParams.set(${query}, ${value});
  const response = page.waitForResponse(r => r.url() === url.href && r.request().method() === "GET"
    && r.request().isNavigationRequest() && r.frame() === page.mainFrame(), { timeout: operationTimeoutMs });
  const [observed] = await Promise.all([response, ${locator}.click({ timeout: operationTimeoutMs })]);
  const destination = observed.headers().location;
  if (destination && observed.status() === 302) {
    const target = new URL(destination, observed.url());
    if (target.origin !== url.origin) throw new Error("Unexpected response origin");
    await page.waitForURL(target.href, { timeout: operationTimeoutMs });
  }
  const invalidate = () => evidence.delete(${key});
  page.once("framenavigated", invalidate);
  evidence.set(${key}, { page, response: observed, invalidate });`
  }
  if (action.kind === 'expect-count' && action.response) {
    const rule = action.response
    const key = JSON.stringify(`${rule.sourceCallId}:${rule.sourceStepId}`)
    return `const captured = evidence?.get(${key});
  evidence?.delete(${key});
  if (!captured || captured.page !== page) throw new Error("Search result evidence unavailable");
  page.off("framenavigated", captured.invalidate);
  const response = captured.response;
  const request = response.request();
  const current = new URL(page.url());
  const location = response.headers().location;
  let count;
  if (response.status() === 302 && location) {
    const redirected = new URL(location, response.url());
    const navigation = request.redirectedTo();
    if (redirected.origin !== new URL(response.url()).origin || redirected.href !== current.href
      || navigation?.url() !== redirected.href
      || !new RegExp(${JSON.stringify(rule.redirectPathPattern)}).test(redirected.pathname)) {
      throw new Error("Search result evidence unavailable");
    }
    count = 1;
  } else if (response.status() === 200 && !location && response.url() === current.href) {
    const table = page.locator(${JSON.stringify(rule.table)});
    const body = table.locator(${JSON.stringify(rule.body)});
    const header = table.locator(${JSON.stringify(rule.header)});
    if (await table.count() !== 1 || await body.count() !== 1 || await header.count() !== 1
      || await header.locator(":scope > th").count() !== ${rule.columns}) throw new Error("Result structure unavailable");
    const rows = await body.locator(":scope > tr").all();
    for (const row of rows) {
      const link = row.locator(":scope > td:first-child > a");
      if (await row.locator(":scope > td").count() !== ${rule.columns} || await link.count() !== 1
        || !new RegExp(${JSON.stringify(rule.rowLinkPathPattern)}).test(await link.getAttribute("href") ?? "")) {
        throw new Error("Result structure unavailable");
      }
    }
    count = rows.length;
  } else throw new Error("Search result evidence unavailable");
  await expect(count).toBe(${action.expectedCount});`
  }
  if (action.kind === 'click') return `await ${locator}.click({ timeout: operationTimeoutMs });`
  if (action.kind === 'fill') {
    const input = inputFor(calls, action.inputRef)!
    return `await ${locator}.fill(${JSON.stringify(String(input.value))}, { timeout: operationTimeoutMs });`
  }
  if (action.kind === 'expect-text' && 'role' in action.locator && action.locator.role === 'row') {
    const row = `page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: ${JSON.stringify(action.locator.name)}, exact: true }) })`
    return `await expect(${row}).toHaveText(${JSON.stringify(`${action.locator.name} ${action.expected}`)}, { timeout: operationTimeoutMs });`
  }
  if (action.kind === 'expect-text') return `await expect(${locator}).toHaveText(${JSON.stringify(action.expected)}, { timeout: operationTimeoutMs });`
  return `await expect(${locator}).toHaveCount(${action.expectedCount}, { timeout: operationTimeoutMs });`
}

function generateCode(calls: readonly CallProgress[], operations: readonly ReplayOperationSource[]): string {
  const lines = ['// Generated from the validated replay operation manifest.']
  for (const [index, operation] of operations.entries()) {
    lines.push(`export async function operation_${index + 1}(page, expect, operationTimeoutMs${(operation.action.kind === 'click' && operation.action.capture || operation.action.kind === 'expect-count' && operation.action.response) ? ", evidence" : ""}) {`)
    lines.push('  if (!Number.isFinite(operationTimeoutMs) || operationTimeoutMs <= 0) throw new Error("Invalid operation timeout");')
    lines.push(`  // Call ${operation.callId}: ${calls[operation.callId - 1]?.source.kind ?? 'unknown'}; step ${operation.stepId}`)
    lines.push(`  ${renderAction(operation, calls)}`)
    lines.push('}')
  }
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
      || call.source.kind === 'assert' && source.action.kind !== 'expect-text' && source.action.kind !== 'expect-count') {
      return failure('invalid-action', 'A replay descriptor does not match the confirmed operation and frozen contract')
    }
  }
  for (const call of calls) {
    for (const step of call.steps) {
      const planned = call.contract!.steps.find(item => item.id === step.id)!
      for (const expectationId of planned.expectations) {
        if (!ordered.some(op => op.callId === call.source.id && op.stepId === step.id
          && (op.action.kind === 'expect-text' || op.action.kind === 'expect-count') && op.action.expectationId === expectationId)) {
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
        || call.source.kind === 'assert' && op.action.kind !== 'expect-text' && op.action.kind !== 'expect-count') return failure('invalid-action', 'Stored replay action is invalid')
      if ((op.action.kind === 'expect-text' || op.action.kind === 'expect-count') && !corresponding.expectations.includes(op.action.expectationId)) {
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
          if (!actual.some(op => (op.action.kind === 'expect-text' || op.action.kind === 'expect-count') && op.action.expectationId === expectationId)) {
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
