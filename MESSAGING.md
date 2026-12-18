# PlayHelmer — Messaging

Status: three core messages approved by the maintainer, 2026-12-19. Preserve and reuse the wording in README, project site, presentations and other project communications. This document complements VISION.md and is not a replacement for requirements or design specifications.

## Core messages

### Mission

**Automate manual testing, not test maintenance.**

自動化するのは、テストコードの保守ではなく、手動テストそのもの。

### Design philosophy

**AI when needed. Playwright whenever possible.**

必要なときにはAIを、可能な限りPlaywrightを。

### Enterprise value / exit strategy

**Your tests outlive the framework.**

フレームワークの寿命を超えて、試験資産は生き続ける。

## Usage notes

- Keep the third message prominent: asset continuity and a credible exit strategy are enterprise adoption values, not just efficiency or cost benefits.
- The third message applies to the portions that can be exported as independently executable standard Playwright code, including necessary setup and documented dependencies. AI-only assertions and unconverted checks must be explicitly identified. It is an aspiration/design commitment, not a claim that all tests can already run without PlayHelmer or AI.
- The project aims to extend the established Playwright ecosystem rather than replace conventional automated regression testing.
- The three messages are complementary: mission, implementation philosophy, and enterprise value. Do not dilute them into a generic AI test-generation marketing claim.

## Positioning — incorporated into VISION v0.3

PlayHelmer aims to make human-authored scenario-oriented system and acceptance tests easier to execute by automating the work of a manual tester. The distinction is the flexible, specification-driven execution of scenarios without requiring every action or assertion to be implemented as code in advance. Playwright itself also supports system-level and end-to-end scenarios; the difference is not a rigid test-level boundary, nor a claim about how frequently each tool is used. Existing deterministic regression tests retain their value and may coexist with adaptive manual-test automation.

Additional slogan candidate — deferred by the maintainer on 2026-12-19 because it overlaps with the three core messages. Do not use as a primary message unless explicitly approved in the future:

**Make manual scenarios executable.**

人間が実施してきたシナリオテストを、そのまま実行可能にする。

The word “executable” here means scenarios with sufficiently concrete preconditions, actions and expected outcomes; AI must not silently pass a scenario it cannot assess.

Reference for scope: https://playwright.dev/docs/best-practices
