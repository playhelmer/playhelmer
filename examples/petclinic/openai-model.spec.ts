import {test, expect} from './fixtures.ts'
import {registration, search} from './controlled-model.ts'
import {createOpenAIModel} from './openai-model.ts'

test.describe.configure({retries: 0, timeout: 240000})
const realModelEnabled = process.env.PLAYHELMER_REAL_MODEL === '1'
const replayOnly = process.env.PLAYHELMER_REPLAY_ONLY === '1'
const unique = '検索結果は一件で'
const details = '詳細の氏名、住所、市、電話番号が登録時の入力に一致する'
const changedDetails = '詳細の氏名、住所、市、電話番号を照合し、市は Newtown と一致することを確認する'

for (const alternateNavigation of [false, true]) {
  test.describe(alternateNavigation ? 'model-selected alternate navigation' : 'model-selected direct navigation', () => {
    test.skip(!realModelEnabled && !replayOnly, 'Set PLAYHELMER_REAL_MODEL=1 for model runs or PLAYHELMER_REPLAY_ONLY=1 for cached replay')
    const events: import('./openai-model.ts').ModelEvent[] = []
    const model = realModelEnabled ? createOpenAIModel({onEvent: event => events.push(event)}) : undefined
    test.use({model})

    test('runs the same natural-language scenario', async ({page, agent}, testInfo) => {
      try {
        if (alternateNavigation) {
          await page.addInitScript(() => {
            const prepare = () => {
              if (location.pathname !== '/owners/find' || sessionStorage.getItem('playhelmer-alternate-nav')) return
              const addOwner = [...document.querySelectorAll('a')].find(link => link.textContent?.trim() === 'Add Owner')
              if (addOwner) addOwner.remove()
              if (!document.querySelector('[data-playhelmer-home-link]')) {
                const link = document.createElement('a')
                link.href = '/'
                link.textContent = 'HOME'
                link.dataset.playhelmerHomeLink = 'true'
                link.addEventListener('click', () => sessionStorage.setItem('playhelmer-alternate-nav', '1'))
                document.querySelector('nav')?.append(link)
              }
            }
            new MutationObserver(prepare).observe(document, {childList: true, subtree: true})
            document.addEventListener('DOMContentLoaded', prepare, {once: true})
          })
        }
        await page.goto('/owners/find')
        await agent.act(registration)
        await agent.act(search)
        await agent.assert(unique)
        const expectation = process.env.PLAYHELMER_CHANGED_EXPECTATION === '1' ? changedDetails : details
        try { await agent.assert(expectation) }
        catch (error) {
          if (process.env.PLAYHELMER_CHANGED_EXPECTATION !== '1') throw error
        }
        await expect(page.getByRole('heading', {name: 'Owner Information'})).toBeVisible()
        const result = await agent.finish()
        const statistics = model?.statistics() ?? {connectionCreations: 0, apiKeyReads: 0, requests: 0,
          inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, missingUsage: 0, failures: {}}
        if (realModelEnabled) expect(statistics.requests).toBeGreaterThan(0)
        if (replayOnly) expect(statistics).toMatchObject({connectionCreations: 0, apiKeyReads: 0, requests: 0})
        const expectedVerdict = process.env.PLAYHELMER_CHANGED_EXPECTATION === '1' ? 'inconclusive' : 'passed'
        expect(result.verdict).toBe(expectedVerdict)
        const registrationOperations = result.progress.calls.flatMap(call => call.steps.flatMap(step => step.operations))
          .filter(operation => operation.operation.effect === 'write' && operation.state === 'confirmed').length
        if (result.verdict === 'passed') expect(registrationOperations).toBe(1)
        console.log('task3.5-evidence', JSON.stringify({verdict: result.verdict, registeredOwners: registrationOperations,
          expectationIds: result.progress.calls.flatMap(call => call.contract?.steps.flatMap(step => step.expectations) ?? []),
          connectionCreations: statistics.connectionCreations, apiKeyReads: statistics.apiKeyReads, modelRequests: statistics.requests}))
      } finally {
        const statistics = model?.statistics() ?? {connectionCreations: 0, apiKeyReads: 0, requests: 0}
        await testInfo.attach('openai-model-metrics', {body: Buffer.from(JSON.stringify({statistics, events})), contentType: 'application/json'})
      }
    })
  })
}
