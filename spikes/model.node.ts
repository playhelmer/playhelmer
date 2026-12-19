import test from 'node:test'
import assert from 'node:assert/strict'
import { probe } from './model.ts'

for (const name of ['interpret', 'propose'] as const) {
  test(name, async () => {
    const fake: typeof fetch = async (_, options) => {
      const body = JSON.parse(String(options?.body))
      assert.equal(body.text.format.strict, true)
      assert.equal(body.store, false)
      assert.equal(body.text.format.name, name)
      const data = name === 'interpret' ? { lastName: 'Helmerwick', quote: '姓 Helmerwick' }
        : { action: 'fill', label: 'Last Name' }
      return Response.json({ id: 'fixture', model: body.model, status: 'completed',
        usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 },
        output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(data) }] }] })
    }
    assert.equal((await probe(name, 'fixture', fake)).status, 'completed')
  })
}
test('failure classes', async () => {
  for (const [code, expected] of [[401, 'auth'], [429, 'rate']] as const) {
    assert.equal((await probe('interpret', 'fixture', async () => new Response(null, { status: code }))).status, expected)
  }
  const late: typeof fetch = (_, options) => new Promise((_, reject) => {
    const timer = setTimeout(reject, 500)
    options?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(options.signal?.reason) })
  })
  assert.equal((await probe('interpret', 'fixture', late, 10)).status, 'timeout')
})

test('distinguishes refusal, incomplete output, malformed JSON and missing usage', async () => {
  for (const [status, item, expected] of [
    ['completed', { type: 'refusal' }, 'refusal'],
    ['incomplete', {}, 'incomplete'],
    ['completed', { type: 'output_text', text: '{' }, 'invalid-json'],
    ['completed', { type: 'output_text', text: '{"action":"fill","label":"Last Name"}' }, 'invalid']
  ] as const) {
    const response = { model: 'gpt-5-mini-2025-08-07', id: 'fixture', status,
      output: [{ type: 'message', content: [item] }] }
    assert.equal((await probe('propose', 'fixture', async () => Response.json(response))).status, expected)
  }
})
