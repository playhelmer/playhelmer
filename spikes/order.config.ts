import { defineConfig } from '@playwright/test'
import base from '../playwright.config.js'

export default defineConfig(base, {
  testDir: '.', testMatch: 'order.probe.ts', timeout: 15000, retries: 0,
  reporter: [['./order.reporter.ts']],
  use: { launchOptions: { executablePath: process.env.DIAGNOSTIC_CHROMIUM } }
})
