# PlayHelmer

**Automate manual testing, not test maintenance.**

AI-assisted manual testing, built on Playwright.

[日本語](README.ja.md) · [Vision](VISION.md)

> **Status: planning / pre-alpha.** PlayHelmer is currently a design-stage project. The examples below illustrate the intended experience; they are not implemented APIs. No package is available yet.

## Why PlayHelmer?

Manual testers can interpret scenarios, adapt to changes, and assess outcomes that are difficult to express in code. Conventional automated tests offer repeatability and reliable regression checks. Both have value.

PlayHelmer aims to extend test automation into areas where automation has been difficult, especially manually executed system, business-scenario and acceptance tests. It is designed as an additive superset of Playwright Test, not a replacement for conventional automated testing.

Use natural language to describe the intent of a test, let AI carry out the scenario, and retain reproducible interactions and checks as standard Playwright code.

## AI when needed. Playwright whenever possible.

Imagine a test like this:

```ts
// Proposed API — illustrative only.
import { test, expect } from 'playhelmer';

test('A customer can complete a purchase', async ({ page, agent }) => {
  await page.goto('/shop');

  await agent.act('Add the blue notebook to the cart and complete checkout.');
  await agent.assert('The order confirmation is displayed for the blue notebook.');

  // Existing Playwright APIs remain available by design.
  await expect(page.getByRole('heading', { name: 'Order confirmed' })).toBeVisible();
});
```

The natural-language specification remains the source of truth for the AI-mediated steps.

1. **Perform:** AI follows the scenario and assesses the expected outcomes.
2. **Record:** Capture faithful, reproducible interactions and assertions as native Playwright code (an Encore).
3. **Replay:** Reuse the code on subsequent runs and evaluate assertions against the current application. Required AI-only assertions remain live.
4. **Re-perform:** If replay fails or no usable cache exists, preserve the evidence and, when permitted, execute the original scenario with AI from a suitable known state. Issue a new Encore only if the specification is satisfied and the result can be represented faithfully.

A replay failure is not necessarily a product defect, but a subsequent AI pass must not erase that evidence. An unavailable AI-only check must never silently pass.

## Your tests outlive the framework.

PlayHelmer aims to preserve the value of your existing Playwright investment and provide a credible exit strategy.

- Adopt natural-language testing alongside existing Playwright tests, fixtures, configuration and CI workflows.
- Avoid repeated inference where native replay is sufficient.
- Run fully replayable scenarios without AI access.
- Export eligible tests as standard Playwright code, with necessary setup and documented dependencies.
- Review and deliberately promote generated tests into fixed regression tests when appropriate.

If PlayHelmer is discontinued or removed, independently executable native test assets can still be maintained in Playwright. AI-only checks and any export limitations must be disclosed; not every scenario can be exported completely. These are design commitments, not claims about features already delivered.

## Roadmap

- [ ] Prove additive integration with Playwright Test.
- [ ] Execute natural-language actions and expectations using AI.
- [ ] Generate and replay inspectable native Playwright code.
- [ ] Re-execute scenarios safely and regenerate eligible caches.
- [ ] Support explicit AI-only checks and AI-disabled execution policies.
- [ ] Export and verify native tests in a clean, PlayHelmer-free environment.

Evaluation will include agreement with human testers, missed defects and false failures, maintenance effort, inference cost, and native test portability. See the [vision](VISION.md) for principles and non-goals.

## Acknowledgements

PlayHelmer is inspired by [e2e](https://github.com/e2e-inc/e2e), especially its intuitive natural-language testing experience, and builds on the ideas and ecosystem of [Playwright](https://playwright.dev/). We prioritize usefulness and interoperability over novelty for its own sake.

PlayHelmer is an independent project and is not affiliated with either project. Any third-party code reuse must follow its applicable license and attribution requirements.

## License

PlayHelmer is licensed under the [Apache License, Version 2.0](LICENSE). Third-party components retain their applicable license and attribution requirements.
