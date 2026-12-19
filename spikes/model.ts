const model = 'gpt-6-luna'
const cases = {
  interpret: { input: '姓 Helmerwick で登録する。姓と根拠の引用を返す。',
    fields: { lastName: 'Helmerwick', quote: '姓 Helmerwick' } },
  propose: { input: '姓の入力欄 Last Name に入力するための操作とラベルを返す。',
    fields: { action: 'fill', label: 'Last Name' } }
}

export async function probe(name: keyof typeof cases, key: string, send = fetch, ms = 20000) {
  const { input, fields } = cases[name]
  const required = Object.keys(fields)
  const properties = Object.fromEntries(required.map(k => [k, { type: 'string' }]))
  const schema = { type: 'object', properties, required, additionalProperties: false }
  const signal = AbortSignal.timeout(ms)
  try {
    const response = await send('https://api.openai.com/v1/responses', {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input, store: false,
        text: { format: { type: 'json_schema', name, strict: true, schema } } })
    })
    if (!response.ok) return { status: [401, 403].includes(response.status) ? 'auth' :
      response.status === 429 ? 'rate' : 'http-' + response.status }
    const data = await response.json()
    const usage = data.usage
    const tokens = [usage?.input_tokens, usage?.output_tokens, usage?.total_tokens]
    const meta = { model, returned: typeof data.model === 'string' ? data.model : undefined, id: typeof data.id === 'string' ? data.id : undefined,
      tokens: tokens.every(n => Number.isSafeInteger(n) && n >= 0) ? tokens : null }
    if (data.status !== 'completed') return { ...meta, status: 'incomplete' }
    const content = data.output.find((o: { type: string }) => o.type === 'message')?.content
    if (content?.[0]?.type === 'refusal') return { ...meta, status: 'refusal' }
    if (content?.length !== 1 || content[0].type !== 'output_text') return { ...meta, status: 'invalid' }
    const value = JSON.parse(content[0].text)
    const valid = data.model === model && meta.id && meta.tokens && value &&
      Object.keys(value).length === required.length && required.every(k => typeof value[k] === 'string')
    return { ...meta, status: valid ? 'completed' : 'invalid' }
  } catch (error) {
    return { status: signal.aborted ? 'timeout' : error instanceof SyntaxError ? 'invalid-json' : 'transport' }
  }
}

if (import.meta.main) {
  if (!process.argv.includes('--live')) throw Error('Explicit --live required')
  const key = process.env.OPENAI_API_KEY
  if (!key) throw Error('OPENAI_API_KEY missing')
  for (const name of ['interpret', 'propose'] as const) {
    const result = await probe(name, key)
    console.log(name, result)
    if (result.status !== 'completed') { process.exitCode = 1; break }
  }
}

if (import.meta.main && process.argv.includes('--live') && !process.exitCode) {
  const result = await probe('interpret', process.env.OPENAI_API_KEY!, fetch, 1)
  console.log('deadline', result)
  if (result.status !== 'timeout') process.exitCode = 1
}
