import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: ['spikes/*.spec.ts', 'examples/**/*.spec.ts'],
  outputDir: './test-results',
  workers: 1,
  reporter: [['list'], ['html', {outputFolder: 'playwright-report', open: 'never'}], ['./src/replay-reporter.ts', {
    artifactRoot: process.env.PLAYHELMER_TEST_ARTIFACTS ?? '.playhelmer', tenant: 'petclinic-demo',
    environmentProfile: 'petclinic-local-h2-v1', targetVersion: 'petclinic-v1',
  }]],
  use: { browserName: 'chromium', baseURL: 'http://127.0.0.1:18765', serviceWorkers: 'block', locale: 'en-US' },
})
