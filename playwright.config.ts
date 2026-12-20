import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: ['spikes/*.spec.ts', 'examples/**/*.spec.ts'],
  outputDir: './test-results',
  workers: 1,
  reporter: [['list'], ['html', {outputFolder: 'playwright-report', open: 'never'}]],
  use: { browserName: 'chromium', baseURL: 'http://127.0.0.1:18765', serviceWorkers: 'block', locale: 'en-US' },
})
