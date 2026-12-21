import { fixtureTrace, test, expect } from './fixtures.ts'
import { controlledModel, details, registration, search, unique } from './controlled-model.ts'
import { rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

test.describe.configure({retries: 0, timeout: 240000})

const failureCase = process.env.PLAYHELMER_FIXTURE_CASE
for (const alternate of failureCase ? [false] : [false, true]) {
  test.describe(alternate ? 'alternative navigation' : 'direct navigation', () => {
    let proposals = 0
    test.use({model: process.env.PLAYHELMER_CONTROLLED_ENCORE === 'replay' ? undefined : controlledModel(alternate, () => { proposals++ })})
    test('register and verify an owner', async ({page, agent, existingPage, existingMarker}, testInfo) => {
      expect(existingPage).toBe(page)
      expect(existingMarker).toBe('host-fixture')
      const writes: string[] = []
      page.context().on('request', request => { if (request.method() === 'POST') writes.push(request.url()) })
      await page.goto('/owners/find')
      if (failureCase === 'observe-delay') {
        fixtureTrace.observationWaitStarted = false
        fixtureTrace.observationWaitCompleted = false
        await expect(agent.act(registration)).rejects.toThrow('Run deadline reached')
        expect(fixtureTrace.observationWaitStarted).toBe(true)
        expect(fixtureTrace.observationWaitCompleted).toBe(false)
        const result = await agent.finish()
        expect(fixtureTrace.observationWaitCompleted).toBe(true)
        testInfo.annotations.push({type: 'controlled-model-proposals', description: String(proposals)})
        expect(proposals).toBe(0)
        expect(result.verdict).toBe('inconclusive')
        expect(result.progress.stop?.code).toBe('deadline')
        return
      }
      if (failureCase === 'deadline') {
        await expect(agent.act(registration)).rejects.toThrow('Run deadline reached')
        await expect.poll(() => page.context().isClosed()).toBe(true)
        const result = await agent.finish()
        expect(result.verdict).toBe('inconclusive')
        expect(result.progress.stop?.code).toBe('deadline')
        return
      }
      await agent.act(registration)
      if (failureCase === 'handoff-search' || failureCase === 'handoff-mismatch' || failureCase === 'handoff-recovery'
        || failureCase === 'handoff-replay-next'
        || process.env.PLAYHELMER_HANDOFF_UI === '1') {
        const label = failureCase === 'handoff-mismatch' || failureCase === 'handoff-recovery' || failureCase === 'handoff-replay-next'
          ? 'OWNERS NEXT' : 'OWNERS SEARCH'
        await page.locator('a[href="/owners/find"]').evaluate((link, text) => { link.textContent = text }, label)
      }
      if (failureCase === 'environment') await page.context().newPage()
      if (failureCase === 'record-failure') {
        const root = resolve(process.env.PLAYHELMER_TEST_ARTIFACTS ?? '.playhelmer')
        await rm(join(root, 'runs', agent.progress.runId), {recursive: true})
      }
      await agent.act(search)
      if (failureCase === 'mismatch' || failureCase === 'handoff-mismatch') {
        await page.getByRole('row', {name: /Sampletown/}).getByRole('cell').evaluate(cell => { cell.textContent = 'Mismatch' })
      }
      if (failureCase === 'swap-detail-values') {
        const addressCell = page.getByRole('row', {name: /Address/}).getByRole('cell')
        const cityCell = page.getByRole('row', {name: /City/}).getByRole('cell')
        const [address, city] = await Promise.all([addressCell.innerText(), cityCell.innerText()])
        await addressCell.evaluate((cell, value) => { cell.textContent = value }, city)
        await cityCell.evaluate((cell, value) => { cell.textContent = value }, address)
      }
      await expect(page.getByRole('heading', {name: 'Owner Information'})).toBeVisible()
      if (process.env.PLAYHELMER_CONTROLLED_ENCORE === 'replay') {
        await page.getByRole('heading', {name: 'Owner Information', exact: true}).evaluate(heading => {
          heading.after(heading.cloneNode(true))
        })
      }
      if (process.env.PLAYHELMER_CONTROLLED_ENCORE) await agent.assert(unique)
      if (failureCase === 'mismatch' || failureCase === 'handoff-mismatch') {
        await expect(agent.assert(details)).rejects.toThrow()
        const result = await agent.finish()
        expect(result.verdict).toBe('failed')
        expect(result.progress.mismatch).toBeDefined()
        if (failureCase === 'handoff-mismatch') {
          expect(result.progress.recoveries).toHaveLength(1)
          expect(writes).toHaveLength(1)
        }
        return
      }
      if (failureCase !== 'missing') await agent.assert(details)
      if (process.env.PLAYHELMER_CONTROLLED_ENCORE) {
        const result = await agent.finish()
        const steps = result.progress.calls.flatMap(call => call.steps)
        expect(steps.flatMap(step => step.expectations.map(item => item.id))).toEqual(['single-result', 'name', 'address', 'city', 'telephone'])
        expect(steps.flatMap(step => step.operations).filter(item => item.operation.effect === 'write' && item.state === 'confirmed')).toHaveLength(1)
        if (process.env.PLAYHELMER_CONTROLLED_ENCORE === 'replay') {
          expect(proposals).toBe(0)
          expect(result.replay).toMatchObject({path: 'encore', status: 'verified', callsReplayed: 4})
        }
        console.log('controlled Encore', JSON.stringify(result.replay))
      }
      if (failureCase === 'handoff-search' || failureCase === 'partial-input-handoff') {
        const result = await agent.finish()
        expect(result.verdict).toBe('passed')
        expect(result.progress.recoveries).toHaveLength(1)
        expect(result.progress.stop).toBeUndefined()
        expect(writes).toHaveLength(1)
        expect(result.progress.recoveries?.[0]?.decision).toBe('continue')
      }
      if (failureCase === 'handoff-recovery') {
        const result = await agent.finish()
        const route = result.progress.calls[1]?.steps[0]?.operations[0]
        expect(result.verdict).toBe('passed')
        expect(result.progress.recoveries).toHaveLength(0)
        expect(writes).toHaveLength(1)
        expect(result.replay?.path).toBe('mixed')
        expect(result.replay?.operationsReplayed).toBe(9)
        expect(route?.state).toBe('confirmed')
        expect(route?.operation.replay).toMatchObject({kind: 'click', locator: {role: 'link', name: 'OWNERS NEXT'}})
        expect(route?.operation.observation?.length).toBeGreaterThan(0)
        expect(route?.evidence.length).toBeGreaterThan(0)
        expect([...(route?.operation.observation ?? []), ...(route?.evidence ?? [])]
          .every(ref => ref.runId === result.progress.runId)).toBe(true)
      }
    })
  })
}
