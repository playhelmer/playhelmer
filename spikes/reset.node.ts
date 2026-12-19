import test from 'node:test'
import assert from 'node:assert/strict'
import { clinic, origin, owner } from './clinic.ts'

test('port, deadline, H2 reset', async () => {
  await assert.rejects(clinic(1), /startup deadline/)
  for (const round of [1, 2]) {
    const app = await clinic()
    try {
      await assert.rejects(clinic(), { code: 'EADDRINUSE' })
      const search = () => fetch(origin + '/owners?lastName=' + owner.lastName, {
        headers: { 'Accept-Language': 'en' }, redirect: 'manual', signal: AbortSignal.timeout(5000)
      })
      const empty = await search()
      assert.equal(empty.status, 200)
      assert.match(await empty.text(), /has not been found/)
      console.log(round, 'absent')
      if (round === 1) {
        const registration = await fetch(origin + '/owners/new', {
          method: 'POST', body: new URLSearchParams(owner), redirect: 'manual', signal: AbortSignal.timeout(5000)
        })
        assert.equal(registration.status, 302)
        const result = await search()
        assert.equal(result.status, 302)
        assert.match(result.headers.get('location') ?? '', /\/owners\/\d+$/)
        console.log('found', result.headers.get('location'))
      }
    } finally { await app.stop() }
  }
})
