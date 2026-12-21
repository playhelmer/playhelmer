import { fixtureTrace, test, expect } from './fixtures.ts'
import { controlledModel, details, registration, search } from './controlled-model.ts'
import { rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

test.describe.configure({retries: 0, timeout: 240000})

const failureCase = process.env.PLAYHELMER_FIXTURE_CASE
for (const alternate of failureCase ? [false] : [false, true]) {
  test.describe(alternate ? 'alternative navigation' : 'direct navigation', () => {
    let proposals = 0
    test.use({model: controlledModel(alternate, () => { proposals++ })})
    test('register and verify an owner', async ({page, agent, existingPage, existingMarker}, testInfo) => {
      expect(existingPage).toBe(page)
      expect(existingMarker).toBe('host-fixture')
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
      if (failureCase === 'environment') await page.context().newPage()
      if (failureCase === 'record-failure') {
        const root = resolve(process.env.PLAYHELMER_TEST_ARTIFACTS ?? '.playhelmer')
        await rm(join(root, 'runs', agent.progress.runId), {recursive: true})
      }
      await agent.act(search)
      if (failureCase === 'mismatch') {
        await page.getByRole('row', {name: /Sampletown/}).getByRole('cell').evaluate(cell => { cell.textContent = 'Mismatch' })
      }
      if (failureCase === 'swap-detail-values') {
        const addressCell = page.getByRole('row', {name: /Address/}).getByRole('cell')
        const cityCell = page.getByRole('row', {name: /City/}).getByRole('cell')
        const [address, city] = await Promise.all([addressCell.innerText(), cityCell.innerText()])
        await addressCell.evaluate((cell, value) => { cell.textContent = value }, city)
        await cityCell.evaluate((cell, value) => { cell.textContent = value }, address)
      }
      if (failureCase !== 'missing') await agent.assert(details)
      await expect(page.getByRole('heading', {name: 'Owner Information'})).toBeVisible()
    })
  })
}
