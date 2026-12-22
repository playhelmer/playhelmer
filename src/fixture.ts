import { randomUUID } from 'node:crypto'
import { test as base } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { ExecutionTarget, RunProgress } from './domain.ts'
import type { RunResult } from './domain.ts'
import { RunAgent } from './agent.ts'
import { LogicalRunRecord, RunRecord } from './evidence.ts'

/**
 * Playwright fixture に対象実装を接続する設定。
 *
 * `createTarget` は fixture が用意した空の専用 Page と新規 run 記録を使うこと。
 * `artifactRoot` には run の証跡と replay cache が保存される。MVP の fixture は
 * Chromium、Service Worker 無効、認証状態なしの Page のみを受け付ける。
 */
export type AgentSetup = {
  artifactRoot: string
  durationMs?: number
  reportMs?: number
  /** Test-harness expectation for a deliberately exercised non-pass outcome. */
  expectedVerdict?: RunResult['verdict']
  createTarget(page: Page, record: LogicalRunRecord, progress: () => RunProgress, deadlineReached: () => boolean): Promise<{
    target: ExecutionTarget
    /** 呼び出し直後に新規操作と送信許可を閉じる。 */
    close(): Promise<void>
    violation(): string | undefined
    statistics?(): Readonly<Record<string, number>>
  }>
}

/**
 * 環境違反が確認された run の coverage を不完全として扱う対象ラッパーを作る。
 * 操作と復旧は委譲する。呼び出し側は fixture 終了まで violation 検査を有効に保つこと。
 */
export function withEnvironmentGuard(target: ExecutionTarget, violation: () => string | undefined): ExecutionTarget {
  return {
    prepareCall: (source, progress) => target.prepareCall(source, progress),
    nextOperation: (step, progress) => target.nextOperation(step, progress),
    execute: (operation, attempt) => target.execute(operation, attempt),
    reconcile: context => target.reconcile?.(context) ?? Promise.resolve({mode: 'stop',
      reason: {code: 'reconciliation-unavailable', reason: 'The guarded target cannot reconcile this stop'}, evidence: []}),
    checkCoverage: progress => {
      const reason = violation()
      return reason ? {status: 'incomplete', gaps: [{requirementId: 'environment', reason}]} : target.checkCoverage(progress)
    },
    replayTrace: progress => target.replayTrace?.(progress),
  }
}

type Fixtures = {agent: RunAgent; agentSetup: AgentSetup | undefined}

/** Playwright Test の `agent` fixture と Playwright の `expect` を提供する MVP fixture。 */
export const test = base.extend<Fixtures>({
  agentSetup: [undefined, {option: true}],
  agent: async ({page, agentSetup, serviceWorkers, browserName}, use, testInfo) => {
    if (!agentSetup) throw Error('Agent setup is required')
    if (serviceWorkers !== 'block' || browserName !== 'chromium' || page.context().pages().length !== 1 || page.url() !== 'about:blank') {
      throw Error('A fresh dedicated Page with service workers blocked is required')
    }
    const storage = await page.context().storageState()
    if (storage.cookies.length || storage.origins.length) throw Error('An empty authentication state is required')
    const opened = await RunRecord.create(agentSetup.artifactRoot, randomUUID())
    if (!opened.ok) throw Error('Could not open run record')
    const record = new LogicalRunRecord(opened.value, agentSetup.artifactRoot)
    let agent: RunAgent
    const session = await agentSetup.createTarget(page, record, () => agent.progress, () => agent.deadlineReached())
    const target = withEnvironmentGuard(session.target, () => session.violation())
    let stopping: Promise<void> | undefined
    const stop = () => { stopping ??= session.close() }
    agent = new RunAgent(record.runId, target, record, agentSetup.durationMs ?? 180000, agentSetup.reportMs ?? 30000, () => {
      stop()
      void page.context().close().catch(() => undefined)
    }, async () => {
      stop()
      try { await stopping }
      finally { await page.context().close() }
      await record.settle()
      return session.violation()
    })
    try { await use(agent) }
    finally {
      const result = await agent.finish()
      await testInfo.attach('playhelmer-result', {body: Buffer.from(JSON.stringify({result, evidence: agent.resultEvidence})), contentType: 'application/json'})
      testInfo.annotations.push({type: 'playhelmer', description: result.verdict})
      if (session.statistics) await testInfo.attach('playhelmer-target-metrics', {
        body: Buffer.from(JSON.stringify(session.statistics())), contentType: 'application/json',
      })
      if (result.verdict !== (agentSetup.expectedVerdict ?? 'passed')) throw Error('PlayHelmer verdict: ' + result.verdict)
    }
  },
})

export { expect } from '@playwright/test'
