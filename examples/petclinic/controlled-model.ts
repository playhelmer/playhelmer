import type { PetclinicModel } from '../../src/petclinic/target.ts'
import type { IntentDraft } from '../../src/petclinic/scenario.ts'
import { owner } from '../../spikes/clinic.ts'

export const registration = '名 Mina、姓 Helmerwick、住所 42 Test Lane、市 Sampletown、電話番号 2025550142 で登録する'
export const search = '姓を使って登録した人を探す'
export const unique = '検索結果は一件で'
export const details = '詳細の氏名、住所、市、電話番号が登録時の入力に一致する'

type Choice = {role: 'link' | 'button' | 'textbox' | 'row'; name: string; field?: keyof typeof owner | 'name'}

/** 制御可能な応答。経路は対象実装でなく試験側で選ぶ。 */
export function controlledModel(alternate: boolean, onProposal: () => void = () => {}): PetclinicModel {
  let injectedPartialStop = false
  let injectedSearchStop = false
  const refs = Object.keys(owner).map(inputId => ({callId: 1, inputId}))
  const inputs = Object.entries(owner).map(([id, value]) => {
    const start = registration.indexOf(value)
    return {id, value, quote: value, span: {start, end: start + value.length}}
  })
  const draft = (quote: string, predicate: string, inputRefs: typeof refs): IntentDraft => ({
    unsupported: [], inputs: predicate === 'register' ? inputs : [],
    instructions: [{predicate, quote, span: {start: 0, end: quote.length}, inputRefs}],
  })
  const drafts = [draft(registration, 'register', refs), draft(search, 'search', refs.filter(ref => ref.inputId === 'lastName')),
    ...(process.env.PLAYHELMER_CONTROLLED_ENCORE ? [draft(unique, 'unique', [])] : []), draft(details, 'details', refs)]
  const choices: Record<string, Choice[]> = {
    absence: [{role: 'textbox', name: 'Last Name', field: 'lastName'}, {role: 'button', name: 'Find Owner'}],
    register: [...(alternate ? [{role: 'link' as const, name: 'HOME'}, {role: 'link' as const, name: 'FIND OWNERS'}] : []),
      {role: 'link', name: 'Add Owner'}, {role: 'textbox', name: 'First Name', field: 'firstName'},
      {role: 'textbox', name: 'Last Name', field: 'lastName'}, {role: 'textbox', name: 'Address', field: 'address'},
      {role: 'textbox', name: 'City', field: 'city'}, {role: 'textbox', name: 'Telephone', field: 'telephone'},
      {role: 'button', name: 'Add Owner'}],
    search: [{role: 'link', name: 'FIND OWNERS'}, {role: 'textbox', name: 'Last Name', field: 'lastName'},
      {role: 'button', name: 'Find Owner'}],
    details: [{role: 'row', name: 'Name', field: 'name'}, {role: 'row', name: 'Address', field: 'address'},
      {role: 'row', name: 'City', field: 'city'}, {role: 'row', name: 'Telephone', field: 'telephone'}],
  }
  return {
    async interpret(source) {
      const draft = drafts[source.id - 1]
      if (!draft || draft.instructions[0]?.quote !== source.text) throw Error('Unsupported source')
      return structuredClone(draft)
    },
    async propose(step, observation, progress) {
      onProposal()
      if (process.env.PLAYHELMER_FIXTURE_CASE === 'deadline') return new Promise(() => {})
      if (process.env.PLAYHELMER_FIXTURE_CASE === 'partial-input-handoff' && step.id === 'register'
        && step.operations.length === 1 && !progress.recoveries?.length && !injectedPartialStop) {
        injectedPartialStop = true
        throw Error('injected UI route stop after partial form entry')
      }
      if (['handoff-search', 'handoff-mismatch'].includes(process.env.PLAYHELMER_FIXTURE_CASE ?? '') && step.id === 'search'
        && step.operations.length === 0 && !progress.recoveries?.length && !injectedSearchStop) {
        injectedSearchStop = true
        throw Error('injected UI route stop before search navigation')
      }
      let choice = choices[step.id]?.[step.operations.length]
      if (['handoff-search', 'handoff-mismatch', 'handoff-recovery'].includes(process.env.PLAYHELMER_FIXTURE_CASE ?? '') && step.id === 'search'
        && step.operations.length === 0 && (process.env.PLAYHELMER_FIXTURE_CASE === 'handoff-recovery' || !!progress.recoveries?.length)) {
        choice = {role: 'link', name: process.env.PLAYHELMER_FIXTURE_CASE === 'handoff-mismatch'
          || process.env.PLAYHELMER_FIXTURE_CASE === 'handoff-recovery' ? 'Owners Next' : 'Owners Search'}
      }
      if (!choice) return null
      const candidate = observation.candidates.find(item => item.role === choice.role
        && (choice.role === 'row' ? item.name.startsWith(choice.name + ' ') : item.name.toLowerCase() === choice.name.toLowerCase()))
      if (!candidate) throw Error('Proposed element is unavailable')
      const selection = {observationId: observation.id, candidateId: candidate.id}
      if (choice.role === 'row' && choice.field && choice.field !== 'firstName' && choice.field !== 'lastName') {
        return {...selection, action: 'compare', field: choice.field}
      }
      if (choice.role === 'textbox' && choice.field && choice.field !== 'name') return {...selection, action: 'fill', field: choice.field}
      return {...selection, action: 'click'}
    },
  }
}
