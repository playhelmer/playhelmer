import { mergeTests, test as base } from '@playwright/test'
import type { Page } from '@playwright/test'
import { relative } from 'node:path'
import { test as agentTest } from '../../src/fixture.ts'
import type { PetclinicModel } from '../../src/petclinic/target.ts'
import { createPetclinicTarget } from '../../src/petclinic/target.ts'
import { ReplayPublisher, replayPublicationKey } from '../../src/replay-publisher.ts'
import { loadReplay, replayTestPath } from '../../src/replay-cache.ts'
import type { ReplayScope } from '../../src/replay-cache.ts'
import type { ReplayCandidate } from '../../src/replay.ts'
import { clinic, origin, owner } from '../../spikes/clinic.ts'

type Options = { petclinic: string; model: PetclinicModel | undefined }
type ExistingFixtures = { existingPage: Page; existingMarker: string }
export const fixtureTrace = {observationWaitStarted: false, observationWaitCompleted: false}

// Simulate a test.extend() fixture already owned by the host project.
const existingTest = base.extend<ExistingFixtures>({
  existingPage: async ({page}, use) => { await use(page) },
  existingMarker: async ({}, use) => { await use('host-fixture') },
})

export const test = mergeTests(existingTest, agentTest).extend<Options>({
  model: [undefined, {option: true}],
  petclinic: [async ({}, use) => {
    const original = process.env.COOKIE_ONLY
    process.env.COOKIE_ONLY = '1'
    let app: Awaited<ReturnType<typeof clinic>>
    try { app = await clinic() }
    finally {
      if (original === undefined) delete process.env.COOKIE_ONLY
      else process.env.COOKIE_ONLY = original
    }
    try { await use(origin) }
    finally { await app.stop() }
  }, {timeout: 90000}],
  agentSetup: async ({model, petclinic}, use, testInfo) => {
    const artifactRoot = process.env.PLAYHELMER_TEST_ARTIFACTS ?? '.playhelmer'
    const scope: ReplayScope = {tenant: 'petclinic-demo', project: testInfo.project.name || 'default',
      specPath: relative(testInfo.config.rootDir, testInfo.file).replaceAll('\\', '/'),
      testPath: replayTestPath(testInfo.titlePath, relative(testInfo.config.rootDir, testInfo.file).replaceAll('\\', '/')),
      environmentProfile: 'petclinic-local-h2-v1', formatVersion: 1, targetVersion: 'petclinic-v1'}
    let replay: Readonly<{candidate: ReplayCandidate; revisionId: string; sourceRunId: string; scope: ReplayScope;
      sourceResult: import('../../src/domain.ts').RunResult}> | undefined
    const key = replayPublicationKey(scope)
    const active = await new ReplayPublisher(artifactRoot).readActive(key).catch(() => undefined)
    if (active) {
      const lookup = loadReplay([], scope, {scope: active.scope, candidate: active.candidate, sourceResult: active.sourceResult})
      if (lookup.kind === 'hit') replay = {candidate: lookup.candidate, revisionId: active.revisionId, sourceRunId: active.sourceRunId,
        scope: active.scope, sourceResult: active.sourceResult}
    }
    await use({artifactRoot,
      expectedVerdict: process.env.PLAYHELMER_EXPECT_INCONCLUSIVE === '1' ? 'inconclusive' : undefined,
      ...(process.env.PLAYHELMER_FIXTURE_CASE === 'deadline' ? {durationMs: 3000, reportMs: 1000} : {}),
      ...(process.env.PLAYHELMER_FIXTURE_CASE === 'observe-delay' ? {durationMs: 1000, reportMs: 3000} : {}),
      ...(process.env.PLAYHELMER_EXPECT_FAILED === '1' ? {expectedVerdict: 'failed' as const} : {}),
      createTarget: async (page, record, progress, deadlineReached) => {
        const delayed = process.env.PLAYHELMER_FIXTURE_CASE === 'observe-delay' ? {
          runId: record.runId,
          append: async (event: import('../../src/evidence.ts').RunEvent) => {
            if (event.kind === 'observation') {
              fixtureTrace.observationWaitStarted = true
              await new Promise(resolve => setTimeout(resolve, 1800))
              fixtureTrace.observationWaitCompleted = true
            }
            return record.append(event)
          },
        } : record
        const session = await createPetclinicTarget(page, delayed, progress, petclinic, owner, model, deadlineReached, replay)
        return {...session, statistics: () => session.statistics()}
      }})
  },
})

export { expect } from '@playwright/test'
