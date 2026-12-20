import {test, expect} from './fixtures.ts'
import {details, registration, search} from './controlled-model.ts'
import {createOpenAIModel} from './openai-model.ts'

test.describe.configure({retries: 0, timeout: 240000})
const enabled = process.env.PLAYHELMER_REAL_MODEL === '1'

for (const alternateNavigation of [false, true]) {
  test.describe(alternateNavigation ? 'model-selected alternate navigation' : 'model-selected direct navigation', () => {
    test.skip(!enabled, 'Set PLAYHELMER_REAL_MODEL=1 to run requests that may incur API charges')
    const events: import('./openai-model.ts').ModelEvent[] = []
    const model = createOpenAIModel({onEvent: event => events.push(event)})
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
        await agent.assert(details)
        await expect(page.getByRole('heading', {name: 'Owner Information'})).toBeVisible()
        const result = await agent.finish()
        expect(model.statistics().requests).toBeGreaterThan(0)
        expect(result.verdict).toBe('passed')
      } finally {
        await testInfo.attach('openai-model-metrics', {body: Buffer.from(JSON.stringify({statistics: model.statistics(), events})), contentType: 'application/json'})
      }
    })
  })
}
