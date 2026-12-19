import { test, expect } from '@playwright/test'

const source = `
export async function fill(page, expect, timeout) {
  await page.getByLabel('Last Name').fill('Helmerwick', { timeout })
}
export async function verify(page, expect, timeout) {
  await expect(page.getByLabel('Last Name')).toHaveValue('Helmerwick', { timeout })
}`

test('in-memory ESM operations', async ({ page }) => {
  const operations = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
  await page.setContent('<label>Last Name<input></label>')
  await operations.fill(page, expect, 2000)
  await operations.verify(page, expect, 2000)
  await page.setContent('<input disabled>')
  const start = performance.now()
  await expect(operations.fill(page, expect, 100)).rejects.toThrow(/Timeout 100ms exceeded/)
  console.log('timeout ms', performance.now() - start)
})
