import { isDeepStrictEqual } from 'node:util'
import { relative } from 'node:path'
import type { FullConfig, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter'
import { LogicalRunRecord, RunRecord } from './evidence.ts'
import { createReplayCandidate, StagedReplayStore } from './replay.ts'
import { ReplayPublisher, replayPublicationKey } from './replay-publisher.ts'
import { replayTestPath } from './replay-cache.ts'
import type { PublicationBasis, ReplayPublicationScope } from './replay-publisher.ts'
import type { RunResult } from './domain.ts'

type Options = Readonly<{artifactRoot: string; tenant: string; environmentProfile: string; targetVersion: string}>
type PlayhelmerAttachment = Readonly<{result: RunResult; evidence?: Readonly<{runId: string; id: string}>}>

function status(value: TestResult['status']): PublicationBasis['playwrightStatus'] {
  if (value === 'timedOut') return 'timedOut'
  return value
}

function parseAttachment(body: Buffer | string): PlayhelmerAttachment | undefined {
  try {
    const parsed: unknown = JSON.parse(Buffer.isBuffer(body) ? body.toString('utf8') : body)
    if (!parsed || typeof parsed !== 'object' || !('result' in parsed)) return undefined
    const item = parsed as PlayhelmerAttachment
    if (!item.result || !item.result.progress || !['passed', 'failed', 'inconclusive'].includes(item.result.verdict)) return undefined
    return item
  } catch { return undefined }
}

async function readSavedResult(root: string, runId: string, evidence: {runId: string; id: string}): Promise<RunResult | undefined> {
  if (evidence.runId !== runId || !/^[A-Za-z0-9_-]{1,128}$/.test(evidence.id)) return undefined
  const [events, index] = await Promise.all([RunRecord.read(root, runId), LogicalRunRecord.readIndex(root, runId)])
  if (!events.ok || !index.ok) return undefined
  const physicalFile = index.value.get(evidence.id)
  if (!physicalFile || !/^\d{12}\.json$/.test(physicalFile)) return undefined
  const eventIndex = Number(physicalFile.slice(0, 12)) - 1
  if (eventIndex < 0 || eventIndex >= events.value.length || eventIndex !== events.value.length - 1) return undefined
  const event = events.value[eventIndex]!
  const data = event.data
  if (event.kind !== 'run-result' || !data || typeof data !== 'object' || Array.isArray(data)
    || !('payload' in data) || !data.payload || typeof data.payload !== 'object' || Array.isArray(data.payload)
    || !('result' in data.payload) || typeof data.payload.result !== 'string') return undefined
  try { return JSON.parse(data.payload.result) as RunResult } catch { return undefined }
}


export async function recordNotPublishedOrReportFailure(publisher: Pick<ReplayPublisher, 'recordNotPublished'>, runId: string, reason: string): Promise<boolean> {
  const saved = await publisher.recordNotPublished(runId, reason)
  if (!saved) console.error(`PlayHelmer publication result could not be saved for run ${runId}; reason: ${reason}`)
  return saved
}

/** Reporter owns Encore publication only; it never writes the agent's append-only event sequence. */
export default class ReplayReporter implements Reporter {
  readonly #options: Options
  #config?: FullConfig
  #suite?: Suite
  constructor(options: Options) { this.#options = options }
  onBegin(config: FullConfig, suite: Suite): void { this.#config = config; this.#suite = suite }

  async onEnd(): Promise<void> {
    if (!this.#config || !this.#suite) return
    const publisher = new ReplayPublisher(this.#options.artifactRoot)
    const staged = new StagedReplayStore(this.#options.artifactRoot)
    const tests = this.#suite.allTests()
    for (const test of tests) {
      const finalResult = test.results.at(-1)
      if (!finalResult) continue
      const attachment = finalResult.attachments.find(item => item.name === 'playhelmer-result'
        && item.contentType === 'application/json' && item.body)
      if (!attachment?.body) continue
      const attached = parseAttachment(attachment.body)
      const runId = attached?.result.progress.runId
      if (!attached || !runId || !attached.evidence) {
        if (runId) await recordNotPublishedOrReportFailure(publisher, runId, 'missing-final-result-evidence')
        console.error(`PlayHelmer publication skipped for ${test.title}: missing final result evidence`)
        continue
      }
      const saved = await readSavedResult(this.#options.artifactRoot, runId, attached.evidence)
      if (!saved || !isDeepStrictEqual(saved, attached.result)) {
        await recordNotPublishedOrReportFailure(publisher, runId, 'saved-result-does-not-match-attachment')
        console.error(`PlayHelmer publication skipped for ${test.title}: saved result does not match the authoritative attachment`)
        continue
      }
      const project = test.parent.project()?.name || 'default'
      const specPath = relative(this.#config.rootDir, test.location.file).replaceAll('\\', '/')
      const scope: ReplayPublicationScope = {
        tenant: this.#options.tenant, project,
        specPath, testPath: replayTestPath(test.titlePath().slice(2), specPath), environmentProfile: this.#options.environmentProfile,
        formatVersion: 1, targetVersion: this.#options.targetVersion,
      }
      const candidateResult = createReplayCandidate(saved)
      if (!candidateResult.ok) {
        await recordNotPublishedOrReportFailure(publisher, runId, 'candidate-generation-or-validation-failed')
        continue
      }
      const stagedResult = await staged.stage(candidateResult.value, saved)
      if (!stagedResult.ok) {
        await recordNotPublishedOrReportFailure(publisher, runId, 'candidate-stage-failed')
        continue
      }
      const reread = await staged.read(candidateResult.value.candidateId, saved)
      if (!reread.ok) {
        await recordNotPublishedOrReportFailure(publisher, runId, 'candidate-reread-failed')
        continue
      }
      const base = await publisher.readActive(replayPublicationKey(scope)).catch(() => undefined)
      const basis: PublicationBasis = {
        testId: test.id, retry: finalResult.retry, playwrightStatus: status(finalResult.status),
        expectedStatus: test.expectedStatus, playhelmerVerdict: saved.verdict, runId,
        candidateId: reread.value.candidateId, playhelmerEvidence: attached.evidence,
      }
      const outcome = await publisher.publish({key: replayPublicationKey(scope), scope, candidate:reread.value,
        sourceResult:saved, baseRevisionId:base?.revisionId ?? null, basis})
      if (!outcome.recordSaved) console.error(`PlayHelmer publication result could not be saved for run ${runId}; active revision state was not rolled back`)
    }
  }

}
