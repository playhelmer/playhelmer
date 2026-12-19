import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter'

export default class Order implements Reporter {
  onTestEnd(test: TestCase, result: TestResult) {
    console.log(JSON.stringify({ title: test.title, status: result.status, time: Date.now(),
      duration: result.duration, errors: result.errors.map(e => e.message?.split('\n')[0]),
      attachments: result.attachments.map(a => [a.name, a.body?.toString()]) }))
  }
  onEnd() { console.log('onEnd', Date.now()) }
}
