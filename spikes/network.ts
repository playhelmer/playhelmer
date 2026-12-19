import { chromium } from '@playwright/test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { appendFileSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { clinic, origin, owner } from './clinic.ts'

const journal = mkdtempSync('test-network-') + '/events'
function record(event: string) {
  appendFileSync(journal, JSON.stringify({ event, time: Date.now() }) + '\n', { flush: true })
  console.log(event)
}
let hits = 0
const sink = createServer((_, res) => { hits++; res.end('probe') })
const outside = 'http://127.0.0.1:18766/'
let app: Awaited<ReturnType<typeof clinic>> | undefined
try {
  sink.listen(18766, '127.0.0.1')
  await once(sink, 'listening')
  const browser = await chromium.launch({ executablePath: process.env.DIAGNOSTIC_CHROMIUM,
    env: { PATH: process.env.PATH!, HOME: process.env.HOME! } })
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', locale: 'en-US' })
    const page = await context.newPage()
    let detail = ''
    let armed = false, posts = 0, blocked = 0, redirects = 0, workers = 0
    await context.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin !== origin) {
        blocked++
        return route.abort()
      }
      if (url.pathname === '/sw.js') workers++
      const post = req.method() === 'POST'
      if (post) {
        const fields = new URLSearchParams(req.postData() ?? '')
        if (!armed || req.url() !== origin + '/owners/new' || fields.size !== 5 ||
          !Object.entries(owner).every(([k,v]) => fields.get(k) === v)) {
          record('unforwarded')
          return route.abort()
        }
        armed = false
        record('dispatching')
        posts++
      } else if (req.method() !== 'GET' ||
        !/^\/(owners\/new|owners|resources\/.*|webjars\/.*|favicon.ico|probe)$/.test(url.pathname)) {
        return route.abort()
      }
      const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 10000 })
      const location = response.headers().location
      if (post) record('response ' + response.status() + (location?.includes(';') ? ' path-parameter' : ''))
      if (location) {
        const next = new URL(location, req.url())
        if (next.origin !== origin || next.search || next.hash || next.username || next.password || !/^\/owners\/\d+$/.test(next.pathname) ||
          response.status() !== 302) {
          if (post) record('uncertain: rejected Location')
          redirects++
          return route.abort()
        }
      }
      if (post) {
        assert.ok(location)
        detail = new URL(location, origin).href
        record('received')
        await delay(600)
        record('released')
      }
      await route.fulfill({ response })
    })
    // Petclinic の起動前に同じ許可ポートから実際の 302 を返す。
    const redirector = createServer((_, res) => {
      res.writeHead(302, { Location: outside + 'owners/123', Connection: 'close' })
      res.end()
    })
    redirector.listen(18765, '127.0.0.1')
    await once(redirector, 'listening')
    try {
      await assert.rejects(page.goto(origin + '/probe'), /net::ERR_FAILED/)
      assert.equal(redirects, 1)
      assert.equal(blocked, 0)
      assert.equal(hits, 0)
      record('cross-origin 302 blocked')
    } finally {
      await new Promise<void>(resolve => redirector.close(() => resolve()))
    }
    app = await clinic()
    await page.goto(origin + '/owners/new')
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js')?.catch(() => {})
    })
    assert.equal(workers, 0)
    assert.equal(context.serviceWorkers().length, 0)
    await page.evaluate(url => fetch(url).catch(() => null), outside)
    assert.equal(blocked, 1)
    assert.equal(redirects, 1)
    for (const [key, value] of Object.entries(owner)) await page.locator('#' + key).fill(value)
    // 同一フォームから二つの独立した要求を発生させ、ナビゲーションの相殺を避ける。
    armed = true
    const results = await page.evaluate(async () => {
      const pending: Promise<number>[] = []
      const form = document.querySelector('form#add-owner-form') as HTMLFormElement
      form.onsubmit = event => {
        event.preventDefault()
        const body = new URLSearchParams(new FormData(form) as unknown as string[][])
        pending.push(fetch(form.action, { method: 'POST', body, redirect: 'manual' })
          .then(() => 1, () => 0))
      }
      const button = form.querySelector('button')!
      button.click()
      button.click()
      return Promise.all(pending)
    })
    record('completed requests ' + results.join(','))
    assert.equal(posts, 1)
    assert.equal(hits, 0)
    const search = await fetch(origin + '/owners?lastName=' + owner.lastName, { redirect: 'manual' })
    assert.equal(search.status, 302)
    assert.match(search.headers.get('location') ?? '', /\/owners\/\d+$/)
    record('found by surname')
    assert.deepEqual(results.sort(), [0, 1])
    assert.equal(new URL(search.headers.get('location')!, origin).href, detail)
    record('settled')
    await context.unrouteAll({ behavior: 'wait' })
    const allowed = await page.goto(origin + '/owners/find', { timeout: 10000 })
    assert.ok(allowed?.ok())
    const reachable = await page.goto(outside, { timeout: 3000 }).then(r => r?.ok(), () => false)
    console.log({ reachable, hits, posts, blocked, redirects, workers, journal })
    assert.equal(reachable, false)
    assert.equal(hits, 0, 'environment isolation missing')
  } finally { await browser.close() }
} finally {
  sink.close()
  await app?.stop()
}
