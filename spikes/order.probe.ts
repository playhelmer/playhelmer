import { test as base, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const existing = base.extend<{ original: Page }>({
  original: [async ({ page }, use, info) => {
    const started = Date.now()
    await delay(info.title === 'pass' ? 16000 : 100)
    await use(page)
    await info.attach('outer', { body: String(Date.now() - started) })
    if (info.title === 'late') throw Error('late teardown')
  }, { timeout: 90000 }],
})
const test = existing.extend<{ agent: Page }>({
  agent: async ({ page, original }, use, info) => {
    const id = randomUUID()
    expect(page).toBe(original)
    await use(page)
    await info.attach('agent', { body: JSON.stringify({ id, status: info.status, time: Date.now() }) })
  }
})
for (const title of ['pass', 'late', 'skip', 'deadline']) {
  test(title, async ({ page, agent }) => {
    expect(agent).toBe(page)
    test.skip(title === 'skip')
    if (title === 'deadline') await delay(20000)
  })
}
