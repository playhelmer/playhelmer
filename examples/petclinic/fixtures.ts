import { mergeTests, test as base } from '@playwright/test'
import type { Page } from '@playwright/test'
import { test as agentTest } from '../../src/fixture.ts'
import type { PetclinicModel } from '../../src/petclinic/target.ts'
import { createPetclinicTarget } from '../../src/petclinic/target.ts'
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
  agentSetup: async ({model, petclinic}, use) => {
    if (!model) throw Error('An explicit controlled model is required')
    await use({artifactRoot: process.env.PLAYHELMER_TEST_ARTIFACTS ?? '.playhelmer',
      ...(process.env.PLAYHELMER_FIXTURE_CASE === 'deadline' ? {durationMs: 3000, reportMs: 1000} : {}),
      ...(process.env.PLAYHELMER_FIXTURE_CASE === 'observe-delay' ? {durationMs: 1000, reportMs: 3000} : {}),
      createTarget: (page, record, progress, deadlineReached) => {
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
        return createPetclinicTarget(page, delayed, progress, petclinic, owner, model, deadlineReached)
      }})
  },
})

export { expect } from '@playwright/test'
