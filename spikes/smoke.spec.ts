import { test, expect } from '@playwright/test'

test('standard Chromium', async ({ page, browserName }) => {
  expect(browserName).toBe('chromium')
  await page.setContent('<h1>PlayHelmer</h1>')
  await expect(page.getByRole('heading')).toHaveText('PlayHelmer')
})
