import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { clinic, origin, owner } from '../spikes/clinic.ts'

const app = await clinic()
try {
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({locale: 'en-US', serviceWorkers: 'block'})
    const page = await context.newPage()
    let workers = 0, sockets = 0
    let writes: string[] = []
    const requests = new Set<string>()
    page.on('worker', () => workers++)
    page.on('websocket', () => sockets++)
    context.on('serviceworker', () => workers++)
    context.on('request', request => {
      const url = new URL(request.url())
      requests.add(url.origin + url.pathname)
      if (request.method() !== 'GET') writes.push(request.method() + ' ' + url.pathname)
    })
    await page.goto(origin + '/owners/find')
    await page.locator('[name=lastName]').fill(owner.lastName)
    await page.getByRole('button', {name: 'Find Owner'}).click()
    assert.match(await page.locator('body').innerText(), /has not been found/)
    await page.getByRole('link', {name: 'Add Owner'}).click()
    for (const [key, value] of Object.entries(owner)) await page.locator('[name=' + key + ']').fill(value)
    await page.getByRole('button', {name: 'Add Owner'}).click()
    assert.match(page.url(), /\/owners\/\d+$/)
    await page.goto(origin + '/owners/find')
    await page.locator('[name=lastName]').fill(owner.lastName)
    await page.getByRole('button', {name: 'Find Owner'}).click()
    assert.match(page.url(), /\/owners\/\d+$/)
    const details = await page.locator('table').first().innerText()
    for (const value of Object.values(owner)) assert.ok(details.includes(value))
    assert.deepEqual(writes, ['POST /owners/new'])
    assert.equal(workers, 0)
    assert.equal(sockets, 0)
    assert.ok([...requests].every(url => new URL(url).origin === origin))
    console.log(JSON.stringify({workers, sockets, writes, requests: [...requests], result: 'single owner; all fields match'}))
  } finally { await browser.close() }
} finally { await app.stop() }
