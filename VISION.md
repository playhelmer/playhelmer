# PlayHelmer — Vision

> AI when needed. Playwright whenever possible.

*Draft 0.3 — 2026-12-19. This document describes intended behavior and design principles, not implemented features. The English version is proposed as the canonical text.*

## Mission

Automate manual testing, not test maintenance.

PlayHelmer aims to be an AI-enabled, additive extension of Playwright Test. It lets people describe test scenarios in natural language, delegates execution and interpretation to AI when needed, and caches reproducible actions and assertions as native Playwright code. The primary purpose is to reduce human effort in executing and maintaining manual scenarios, not to replace conventional regression tests.

## Positioning: expand the reach of test automation

PlayHelmer does not replace conventional automated tests. It aims to extend test automation into areas where automation has historically been difficult or costly to implement and maintain, especially human-executed system, business-scenario and acceptance tests. Acting as a manual tester, AI can follow a scenario and assess its expected outcomes without requiring humans to implement every interaction path and assertion in advance. Conventional deterministic regression tests retain their value and coexist with this adaptive approach. This is a distinction in execution approach and practical automation effort, not a claim that Playwright is limited to a particular test level.

## Why

Manual testing offers flexibility: a tester can interpret intent, adapt to changes in a UI, and evaluate meaningful outcomes. Conventional automated tests provide repeatable, explicit checks and remain indispensable for regression detection. AI can act as a flexible tester, but repeated model calls introduce cost, latency, availability constraints, and variability.

PlayHelmer combines these approaches without pretending that the judgment of an AI tester is equivalent to a fixed test oracle. A successful AI-mediated test run can produce reusable execution assets rather than requiring the same inference on every subsequent run.

## Principles

1. **Manual testing first.** AI substitutes for the human test executor. Test-code generation is a useful by-product, not the primary purpose.
2. **Specifications first.** The written scenario, its preconditions, actions and expected outcomes define the intent. Generated execution code is not the authority for the meaning of a natural-language test. This does not change the authority of manually authored conventional tests.
3. **Playwright first.** Aim to preserve existing Playwright APIs, fixtures, configuration, reporting and CI workflows. Extend rather than replace the runner wherever practical. Build on an established, trusted testing ecosystem rather than requiring enterprises to adopt an entirely new one. Compatibility is a design goal to be verified, not a guarantee at this stage; trust in Playwright does not automatically establish the correctness of AI judgments.
4. **Native replay.** Represent reproducible actions and checks as inspectable, portable, standard Playwright code where possible. A cache is disposable and may be regenerated; it is not a new requirement unrelated to the original specification.
5. **AI when needed.** Reuse valid native code without model calls. When replay is unavailable or fails, conduct a fresh AI-mediated test according to the original specification, from an appropriate known state. If it satisfies the specification and is reproducible, a new cache may be issued. A replay failure is not automatically a product defect; an AI pass does not erase evidence of that failure.
6. **Preserve meaning.** Semantic or visual assertions may remain AI-mediated. Convert them to deterministic checks only when the checks adequately express the intent. Do not silently skip assertions, replace expected outcomes with observed values, or treat recorded success as proof of current success.
7. **Portable assets and coexistence.** Allow eligible code to be used independently in Playwright without requiring PlayHelmer or an AI runtime. Preserve an exit path: even if PlayHelmer development ends or an organization stops using it, independently executable test assets and their necessary configuration can remain useful in the standard Playwright ecosystem. Exports must make remaining dependencies and any omitted or AI-only checks explicit. A human may deliberately adopt reviewed generated code as a conventional regression test; such a promoted test is distinct from a disposable cache and must not be silently regenerated.
8. **Trust and transparency.** Expose whether a result came from replay or AI testing, and retain relevant evidence and limitations. A test that cannot be assessed must not be reported as passed. Generated code and browser content are untrusted inputs; constrain execution and external communication appropriately.

As an additive Playwright superset, PlayHelmer adds only what is needed to address problems introduced by generative AI. Otherwise, it respects Playwright's standard behavior, design and division of responsibilities instead of reimplementing existing features or adding unrelated guarantees. Preventing unintended repeated business actions arising from AI decisions or handoff from Encore is in scope; general double-click protection, concurrent request control and contention between test cases are not PlayHelmer guarantees. Use AI's situational judgment with the minimum deterministic controls necessary to keep those AI-driven actions safe.

## Conceptual lifecycle

- Author a script in natural language, optionally alongside conventional Playwright code.
- In the absence of a usable cache, an AI actor follows the script and evaluates expectations.
- Capture the characteristics of the successful execution and issue native Playwright replay code for the portions that can be represented faithfully.
- On later runs, use the cache when applicable and re-evaluate assertions against the current application state. Keep AI-only checks live where required.
- If replay fails, preserve the failure evidence. When permitted, return to AI-mediated manual testing with suitable state restoration or isolation; evaluate the same script again and issue a replacement cache only when justified.
- Support an AI-disabled execution policy. If any required part cannot be performed without AI, report the result as incomplete/inconclusive rather than silently passing.

Exact cache granularity, validation, isolation, execution modes and policies are requirements/design work to be resolved through PoCs.

## The theatrical metaphor

PlayHelmer is named for the **helmer**, a director who brings a script to life. Playwright evokes the playwright; PlayHelmer extends its execution ecosystem, without implying an official affiliation or a literal hierarchy between real theatrical professions.

| Term | Concept |
|---|---|
| Script | Natural-language test specification |
| Scene | A test scenario |
| Actor | AI test executor |
| Stage | Application and test environment |
| Encore | Native Playwright replay/cache |
| Performance | A test execution and its evidence |

The metaphor explains the design, but does not mandate nonstandard APIs or naming for every internal component.

## Non-goals

- Replacing established deterministic regression tests, or treating adaptive AI verdicts as equivalent guarantees.
- Maximizing cache hit rates at the expense of test intent or silently hiding defects.
- Requiring the conversion of every visual or semantic judgment to code.
- Building a proprietary runner, service, or DSL just to reproduce existing Playwright functionality.
- Locking adopters into a particular AI vendor or requiring inference for reproducible native operations.

## Enterprise and specification-driven value

For enterprises, the primary adoption benefits include trust in the established Playwright ecosystem and continuity of test assets. PlayHelmer aims to be an additive superset, allowing teams to retain existing tests, skills, tooling, CI pipelines and governance practices rather than placing all testing on an unfamiliar proprietary foundation. This reduces migration and long-term dependency risk, subject to verified compatibility.

Asset longevity is equally fundamental: if PlayHelmer is discontinued, abandoned or removed from an enterprise environment, eligible exported native Playwright tests can continue to run and evolve using the standard ecosystem. This is an explicit exit strategy, not a claim that AI-only assertions or every generated artifact will remain independently executable. Preserve the original specifications and disclose coverage and dependencies on export.

Other intended benefits include lower authoring and maintenance effort for manual scenarios, incremental adoption, lower repeated inference and execution overhead where caching is effective, AI-disabled execution where the entire required test is replayable, and portable regression-test candidates. Human-readable acceptance criteria can become executable scenarios when sufficiently concrete. These benefits are hypotheses to validate, not measured claims.

## Acknowledgements

The project is inspired by [e2e](https://github.com/e2e-inc/e2e), particularly its intuitive natural-language testing experience, and by [Playwright](https://playwright.dev/) and its mature testing ecosystem. We prioritize usefulness and interoperability over novelty for its own sake. Any reuse of third-party code will be subject to its applicable license and attribution requirements.

## How we will evaluate success

Compare against human manual testing and relevant existing tools on representative scenarios, including UI changes and deliberately introduced defects. Measure agreement with human judgments, missed defects, false failures, authoring and maintenance effort, replay success, AI-free execution coverage, inference calls/cost, runtime, and export/compatibility with stock Playwright, including a clean-environment exit test in which PlayHelmer and AI access are removed. Report adaptive and fixed-replay results separately.

