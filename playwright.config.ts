import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './spikes',
  outputDir: './test-results',
  use: { browserName: 'chromium', serviceWorkers: 'block', locale: 'en-US' },
})
