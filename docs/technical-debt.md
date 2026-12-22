# 技術的負債・改善候補とリファクタリング計画

## 調査の基準

調査対象は `39c261d6caf599017f7476f16d0381cee65459f5`。対象は1つの Petclinic シナリオの MVP であり、以下は確認済み不具合ではなく、コードと現在の検証範囲に基づく改善候補である。挙動・型契約・公開範囲の変更は提案していない。

## 候補

| ID / 優先 | 現状と根拠 | 課題・期待効果 | 影響範囲 | リスク | 先行回帰 | 5.3待ち |
|---|---|---|---|---|---|---|
| TD1 高 | 共通 `src/domain.ts`, `execution.ts`, `agent.ts` と Petclinic `scenario.ts`, `browser.ts`, `target.ts`。依存方向は core → domain、Petclinic → core/domain、fixture → core。`tests/dependency-boundary.test.ts` が Petclinic への逆依存を検査 | 責務方向は現状適切。新 target を作る前に境界型の責任/evidence invariant を小さく明文化し、core から対象固有意味論の混入を防ぐ。今すぐ抽象レイヤーを増やす根拠はない | domain, execution, target adapters, boundary test | 共有型移動や interface 差替えで recovery/evidence semantics を壊す | dependency boundary、execution/recovery/evidence suite、固定 Petclinic handoff と replay/export | API/UX評価に関わる共通化は待つ |
| TD2 高 | `PetclinicBrowser` が route guard、observation、proposal validation、submission permit/reconciliation、evidence capture、shutdown を集約 (`src/petclinic/browser.ts`); `createPetclinicTarget` も replay/recovery/model selection を持つ | 状態管理が複雑で競合時の読み取り負担が大きい。責務ごとの private helper への段階的抽出で理解/故障注入テストをしやすくする | Petclinic browser/target と関連 tests | 時系列変更、POST の重複、stop 収束、証拠欠落 | before/after transfer timeout、dispatch log failure、uncertain reconciliation、deadline、handoff same Page/one POST、old suffix invalidation | ユーザーが観測する回復挙動は5.3後 |
| TD3 高 | `RunAgent` は monotonic run/report deadline、call serialization、execution close、record timeout、coverage-result evidence verification (`src/agent.ts`)。`RunExecution.finish` と target shutdown に複数 async boundary | deadline ownership の認知負荷が高い。既存契約を変えず小 helper に分けると個別失敗経路のレビュー性が上がる | agent/execution/evidence fixture | timeout/rejection ordering の差で false pass または evidence loss | deadline during model/action/append, finish race, late progress, fail/inconclusive precedence, result evidence tests | verdict/visible UX は5.3後 |
| TD4 中 | `src/replay.ts` には candidate validation、operation source/function loading、staged store、digest/shape checks が併存。`src/replay-cache.ts` に path/scope/prefix planner | 再演候補形式の理解と変更が難しい。責務単位のドキュメント/純関数分離を先にし、format rewrite は別途根拠が出るまで避ける | replay candidate/cache/reporter/target | candidate compatibility、cache hit/miss・old evidence policy 変化 | create/validate tamper suite、prefix diff、scope mismatch、old revision explicit export、replay no-model regression | 生成/再演UXと有効性判断は5.3後 |
| TD5 中 | `src/petclinic/scenario.ts` は本文抽出、source span/quote validation、semantic mapping、frozen contract/coverage を持つ | Petclinic-specific rules が増えると巨大化しやすい。現行対象内で parser/contract validation の名前付き helper へ段階分割すれば RED ケース局在化に有効 | Petclinic scenario/tests | expectation/quote scope の変化、古い cache の過剰再利用 | quote missing/ambiguous, changed expectation, frozen contract, coverage gap, old expectation rejection | 実際にユーザーが記述するシナリオ形式は5.3後 |
| TD6 中 | `src/petclinic/target.ts` と `src/petclinic/export.ts` が replay descriptor の Petclinic validation と portable generated output を担当 | export file generation は10ファイル文字列生成と固定 setup に密結合。対象固有の実装のまま snapshot/contract fixture を整えると監査しやすい | Petclinic export, CLI, generated independent asset tests | 出力差分、license/dependency/setup drift、失敗時既存資産破損 | hash stability, no-replace refusal, replacement failure backup, clean isolated export run, assert writes zero | export shape/UX は5.3後 |
| TD7 中 | `tests/README.md` に固定Node/Playwright/Chromium/JDK/Petclinic前提と多数の実測証跡が記録。package scripts は check, test, test:unit, export | 再現条件がOS/権限/外部 tool に依存。5.3後にCI matrixを広げる前に、既存固定 gate とskipの意味を維持した再現コマンドの単一化が有効 | scripts, docs, CI future | scope拡大で不安定環境を成功扱い、実モデル費用を発生 | current fixed check/unit/browser gates, isolate runner, SKIP accounting | 実行環境選択と測定可能性は5.3後に判断 |
| TD8 中 | `OpenAIModelError`, `ModelFailure`, `InvalidOutputDetail`, options/statistics は `examples/petclinic/openai-model.ts` にあり、provider と対象 draft/proposal の語彙を結合 | 一社/対象依存の model adapter を公開 provider abstraction と誤認しやすい。必要性が出るまで共通化せず、secret/payload/budget error behavior の整合を維持 | example provider, Petclinic model, tests, notices | abstraction による retry/timeout/error meaning の曖昧化 | timeout/abort/http/rate/budget/invalid schema/payload redaction tests | provider 選択とセットアップUXは5.3後 |
| TD9 高 | export/import surface は package.json `private: true`, root source files、相対 import のみ。README は no package と記載 | public API stability, entrypoints, supported Node/Playwright range, generated assets license policy が未決。誤って accidental exports を安定扱いしないよう public barrel を作らない | package/release docs, all modules, notices | package 化で transitive dependency/license/security/compat commitments 発生 | clean install/export tests, package content/exports checks, license and attribution audit | API/UX choice は5.3後も仕様/承認が必要 |
| TD10 低 | `src/petclinic/browser.ts` の `allowedReadUrl` / `validRegistration` は pure helper; `instructionForAttempt` は active run state を広く照合 | ロジック重複は確認できず、分離境界は明快。現在は抽象化せず安全 helper の直接回帰を維持する | Petclinic browser/tests | 過度な分割による責務追跡悪化 | URL corpus, body exact fields, attempt stale/current evidence tests | 不要 |

### 依存・重複・型に関する観測

- 現在確認した import graph には循環を示す経路は見当たらない。既存 dependency-boundary test は core から `src/petclinic` への直接/推移依存を検査する。継続ゲートで保持する。
- 目立つ重複ロジックの具体例は確認できない。field/expectation mapping は Petclinic scope 内にある。データ駆動化は差分が増える場合のみ検討する。
- `ExecutionTarget` が `Awaitable` return / optional reconciliation-trace surface を持つ一方、Petclinic `createPetclinicTarget` の closure は単一 MVP target。error boundary は union `Result` と safe stop/inconclusive を用いるが、外部 error class と内部 codes は target/adapter ごとに意味づけされている。複数 target を実装する前に error taxonomy を公開するのではなく、実際に重なる error を比較する。
- 固定値は Petclinic route/field、40-step/proposal/recovery budget、Node/Playwright/Petclinic versions など。仕様・安全制約に由来する値は直ちに設定化しない。異なる実利用条件が示された時点で仕様として調整する。

## 小さく独立したリファクタリング計画

1. **基準を固定** — `npm run check`, `npm run test:unit`, `git diff --check`; 影響する場合は `npm test` と `sh tests/run-fixture-failures.sh`, `sh spikes/isolated.sh petclinic-browser` を実施。実モデル専用 SKIP は成功と数えない。挙動変更は許容せず、ここで mismatch を確認する。
2. **コメント/境界文書を先に維持** — `ExecutionTarget`, fixture, lifecycle, evidence invariants と target-specific duties を整備。型・import は変えず、dependency-boundary test で方向を保つ。
3. **RunAgent deadline/finalization の局所分割** — pure budget/deadline decisions と evidence verification flow を小さな private helper に移す。1変更単位1責務。deadline race / record failure / final verdict precedence を単体比較する。
4. **PetclinicBrowser safety state の局所分割** — observation policy、registration dispatch/reconcile、shutdown convergence をそれぞれ内部責務に整理。各 PR は public types/behavior を変えず、one-post/uncertain/stop evidence browser fixture で同等性を確認する。
5. **Petclinic target と scenario parser の分割** — replay selection / model proposal、source-to-contract validation / coverage mapping を個々の純粋な内部関数へ移す。文字列・span・expectation mapping、reuse window、handoff traces を回帰する。
6. **Replay/export の保守性** — candidate validation と filesystem staging/replacement の境界を保持し、format version や serialized shape は変更せず整理する。corrupt input、immutable revision、explicit historical ID export、replacement failure backup、portable clean run を検証。
7. **環境/CI と依存監査を別判断** — 5.3の実行経路・プラットフォーム評価に基づき、再現 gate の拡張を計画。OSS release 前に attribution、license、dependency support/security policy と package scope を別仕様として策定する。

各段階は個別の変更・レビューにする。先行する単体/統合回帰の失敗を直してから後続段階へ進む。機能追加や公開 surface の整理は混在させない。

## 5.3後まで保留する判断

- ユーザーが利用したい authoring syntax、Playwright fixture の見え方、必要な run result の情報量、retry/timeout に対する期待。
- Petclinic-specific model/target boundary を一般 extension interface にするか、複数 fixture/API entrypoint が必要か。
- Encore の利用者に見せる lifecycle/cache status、export UX、どこまでの仕様/AI-only assertion metadata を portability package に含めるか。
- API ergonomics、初回実行/再演/handoff の見え方、error presentation と測定 dashboard。

これらの判断は5.3の正式測定をここで行わず、ユーザーの評価結果を待つ。

## OSS 配布・公開 API 確定の未解決事項

- npm package name、entrypoint/export map、ESM/types layout、SemVer/support policy、Node.js と Playwright の対応範囲、peer dependency policy。
- third-party dependency license inventory と notice 維持手順、アップストリームコード再利用の帰属、release artifact SBOM / vulnerability response。
- public API contract と error model、target/model extension support、persistent Encore/replay format compatibility/migration。
- export asset の再現性とファイル ownership、生成物 license guidance、依存/setup/AI-only checks の正確な記載、clean environment matrix。
- secrets/privacy/log retention、artifact permission policy、model provider data handling を公開利用者に説明する方針。
- VISION/DECISIONS の生成資産ライセンス意図を法務/third-party obligations と照合し、明示的な release decision にする。
