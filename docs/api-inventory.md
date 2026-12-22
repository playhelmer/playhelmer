# API インベントリ（MVP 実装時点）

## 読み方

これは `39c261d6caf599017f7476f16d0381cee65459f5` の実装を分類した調査記録であり、公開範囲の確定ではない。README の `import { test, expect } from 'playhelmer'` と `{ page, agent }` は構想例である。実装には package entry point や npm package はなく、利用コードはリポジトリ内の相対 import を使う。

分類は利用者像と変更理由による暫定判断。export の有無だけでは公開候補にしない。

## エンドユーザー向け公開 API 候補

| 候補 | 現在の利用箇所 | 依存・責務 | 暫定分類理由 |
|---|---|---|---|
| `RunAgent.act(text)`, `assert(text)`, `finish()`, `progress`, `resultEvidence` | `src/fixture.ts`; Petclinic の `examples/petclinic/fixtures.ts`; `tests/` | 共通実行 `RunExecution`、`ExecutionTarget`、記録 writer。順序実行、deadline、証跡確認を担う | ユーザーが使うと承認された概念に最も近い。ただし fixture 型と package export はなく、method signature/戻り値の公開安定性は未確定 |
| `src/fixture.ts` の `test`, `expect` | examples, `tests/` | Playwright Test を拡張し、専用 Page・認証なし・service worker block、新規記録を要求 | Playwright 統合面の候補。現在は相対ファイル export で、stock Playwright fixture/config 全体との互換性保証はない |
| `AgentSetup` | examples, `tests/` | artifact root、deadline、target factory、環境状態 | end-user configuration に見える一方 `createTarget` が内部 interface を露出するため現状は統合 glue。公開設定として未確定 |
| `RunResult`, `RunProgress`, `CoverageResult` など結果型 | `RunAgent`, reporter, tests | verdict `passed / failed / inconclusive`、呼び出し/操作/証跡/coverage | reporter 用境界候補。内部追跡形状まで固定しないよう公開 projection を別途検討する余地 |
| `exportPetclinicEncore` と `exportVerifiedEncore` | `examples/petclinic/export-cli.ts`; export tests | 保存 revision 検証、対象固有生成、置換時の staging / filesystem | 現在は開発用 CLI の実装 API。汎用利用者向け公開 API とみなさない |

## 拡張実装者向け API 候補

| 候補 | 現在の利用箇所 | 依存・責務 | 現状 |
|---|---|---|---|
| `ExecutionTarget` | `RunExecution`, fixture guard, Petclinic target, tests | `prepareCall`, `nextOperation`, `execute`, optional `reconcile`, `checkCoverage`, optional `replayTrace` | 共通 core と target の内部 seam。将来 adapter SPI 候補だが recovery/evidence invariants と責務を文書化・試験してから公開すべき |
| `PetclinicModel` | `examples/petclinic/openai-model.ts`, controlled model, target | `interpret`, `propose`; target-owned intent/observation/permission model | Petclinic 専用 seam。一般 provider API としては狭く、共有化しない |
| `ReplayPublisher`, `ReplayPublisherHooks` | `src/replay-reporter.ts`, tests | revision store、active pointer、publication basis | filesystem publication internals。hook は主に故障注入用で、拡張契約ではない |
| `ReplayCache` の scope/fingerprint/resolution types と helpers | target, replay reporter, tests | test path, target version, contract, evidence-aware prefix reuse | replay cache implementation detail。persistent format/API compatibility promise はない |
| `EvidenceResult`, `EvidenceRef`, `RunRecord`, `LogicalRunRecord` | fixture, target, reporter, tests | append-only run events、logical ID mapping、disk sync/read | 監査/証跡の core boundary。storage format と参照形状は将来変更し得る |

## 共通コアの内部 API

- `src/domain.ts`: `Result`, scenario/operation/recovery/progress/result types, `ExecutionTarget`。対象非依存の型語彙と状態遷移データ。Petclinic-specific な意味検証は含めない。
- `src/execution.ts`: `RunExecution`, `RunExecutionError`。操作順、assert の write 拒否、evidence run ownership、stop/recovery、coverage の共通実行制御。
- `src/agent.ts`: `RunAgent` facade。呼び出し deadline、逐次呼び出し、evidence append/verify、finish/reporting budget を統合。
- `src/evidence.ts`: `RunRecord`, `LogicalRunRecord`, event/reference/result types。append-only files と永続化確認。
- `src/replay.ts`, `src/replay-cache.ts`, `src/replay-publisher.ts`: 候補生成・構造検証・prefix reuse・immutable revision/publication。公開フォーマットではない。
- `src/export.ts`: target-neutral staging/replace と export types。target exporter が使う内部 utility。
- `src/replay-reporter.ts`: Playwright reporter glue と publication decision。

## 対象固有の内部実装

- `src/petclinic/scenario.ts`: Petclinic 本文解析/意味制約/coverage。`Predicate`, `IntentDraft`, `validateIntent`, `validateFrozenContract`, `checkCoverage` は Petclinic-specific。
- `src/petclinic/browser.ts`: `PetclinicBrowser`, `BrowserProposal`, `SubmissionReconciliation`, URL・登録 body・observation・permit safety。Page に結び付く内部 adapter。
- `src/petclinic/target.ts`: `createPetclinicTarget`, `PetclinicModel`, `closeReplaySuffixForStep`。target、model proposal、replay と recovery を結ぶ。
- `src/petclinic/export.ts`: `exportPetclinicEncore`。Petclinic の portable setup とシナリオ出力。
- `examples/petclinic/*`: fixture/model/config/CLI は利用例と MVP harness。fixtureTrace、controlled model、OpenAI model options/events/statistics/errors は現行 harness の都合を含み、一般の公開 provider/config とみなさない。
- `tests/fixtures/*`, `spikes/*`: fixture、failure injection、検証専用。製品 API ではない。

## 境界の整理

### Playwright 統合

現在は `src/fixture.ts` が `@playwright/test` の `base.extend` を使い、既存 `page` に `agent` を追加し `expect` を再-export する。fixture は Chromium、single fresh Page、`about:blank`、service workers block、空 storage state を必須にする。README の package import path は未実装。Playwright Test compatibility は設計目標で、MVP fixture の制限を越えた互換性保証ではない。

### `agent.act/assert` と lifecycle

MVP 要件は同一試験内で順番に await する `act` と `assert` を承認済み入口としている。`RunAgent` は 1 run の状態を共有し、並行呼び出しを拒否し、deadline で target close を開始する。`finish()` は target の停止、結果計算、証跡参照検証、Playwright attachment の元になる result を返す。fixture 経由の利用時に lifecycle を完結する。README 例の public module syntax は提案に過ぎない。

### 実行対象との接続

Fixture `AgentSetup.createTarget(page, record, progress, deadlineReached)` が target session を作り、`withEnvironmentGuard` が coverage に環境違反を反映する。共通 core は `ExecutionTarget` protocol を駆動する。Petclinic は `createPetclinicTarget` と `PetclinicBrowser.attach` で既存 Page を接続する。対象が contract meaning と evidence validity を確認する責任を持つ。

### 操作・観測・期待値・証跡

`ExecutionTarget` が contract/operation/outcome を返す。core は `assert` の write を拒み、operation identity、run 内 evidence ref、step completion を検証する。PetclinicBrowser は fresh observation ID/candidate, authorized proposal, one-use write permit, same-origin URL policy, registration body, request outcome and reconciliation evidence を管理する。confirmed outcome は evidence references を持ち、run finish で referenced evidence の永続存在を再確認する。型だけで一般対象に同じ安全性があるとの保証はない。

### 停止と復旧

Operation stop/uncertain は optional `reconcile` に渡る。継続判断には同一 run の非空 evidence が必須。確定 mismatch は recovery されない。Petclinic registration reconciliation は permit を失効し、pending route/operation の収束後、転送前未 dispatch、registered、uncertain を分ける。未確定時に再送しない。一般的 concurrency/double-click protection は保証外。

### Encore の生成・再演・公開

`createReplayCandidate` は合格 run の操作を候補化し、`validateReplayCandidate` は candidate を source result と照合する。`loadReplay`/planning helpers は scope と先行 prefix に基づく再利用可否を評価する。Reporter と `ReplayPublisher` が publication basis を確認し、immutable revision と active pointer を管理する。Petclinic target は descriptor を Petclinic 固有の実装に照合。`exportPetclinicEncore` は revision ID を確認し、standard Playwright asset を出力する。候補・revision・cache format は public API / compatibility format と確定していない。

### 独立エクスポート

現行独立資産は `examples/petclinic/export-cli.ts` から明示 revision を export し、標準 Playwright Test・固定依存・起動/隔離スクリプトを同梱する。製品本体やAIに依存しない範囲の検証記録は `tests/README.md` にある。export は Petclinic owner-registration 固有であり、汎用 export API や任意シナリオの完全 portable 化ではない。
