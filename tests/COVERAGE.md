# カバレッジ計測

## 実行

Node.js 24 の組み込みテストランナーを使う。`npm run test:coverage` は `tests/*.test.ts` の単体試験を実行し、`src/**/*.ts` の V8 coverage を表示する。追加の計測依存はない。Node が TypeScript の型注釈を除去して実行する既存構成を維持し、変換後 JavaScript ではなく実行されたソース位置を報告する。

- **line**: 実行された実行可能なソース行の割合。C0 の命令網羅そのものではなく、行ベースの近似指標。
- **branch**: Node/V8 が認識する条件分岐・選択肢のうち実行された割合。C1 相当の参考値であり、独立した全判定条件網羅とは異なる。
- **funcs**: 呼び出された関数の割合。宣言された関数のうち一度以上実行されたものを数える。

これらの指標は相互に代用できない。Node の標準レポートは未実行行を示すが、全未実行分岐とその意味を列挙しない。分岐の理由は対象コードと要件を照らして個別に記録する必要がある。動的に評価されるコードなど V8 の計測対象外の実行を推定で補わない。

## 初期ベースライン

計測は回帰試験を変更する前、develop 基準 `39c261d6caf599017f7476f16d0381cee65459f5` で実施。15 テストファイル、15/15 成功。Node は include glob に一致する**ロード済み**ファイルを集計する。未ロードファイルをゼロ網羅として表に足さない。以下はこの実行でロードされた `src` ファイルだけの subtotal。

| ファイル | 行 % | 分岐 % | 関数 % |
| --- | ---: | ---: | ---: |
| agent.ts | 100.00 | 81.25 | 78.57 |
| evidence.ts | 95.58 | 83.02 | 91.30 |
| execution.ts | 91.99 | 89.01 | 100.00 |
| export.ts | 93.18 | 80.36 | 100.00 |
| fixture.ts | 59.04 | 90.00 | 75.00 |
| petclinic/browser.ts | 35.53 | 50.47 | 47.83 |
| petclinic/scenario.ts | 97.55 | 93.15 | 100.00 |
| petclinic/target.ts | 11.58 | 100.00 | 11.11 |
| replay-cache.ts | 99.13 | 79.59 | 100.00 |
| replay-publisher.ts | 96.11 | 85.04 | 86.96 |
| replay-reporter.ts | 85.59 | 31.25 | 90.00 |
| replay.ts | 93.72 | 84.46 | 97.30 |
| **ロード済み src subtotal** | **73.78** | **81.83** | **87.50** |

`src/petclinic/export.ts` と `src/domain.ts` は基準実行で未ロードのため report に表示されず、baseline subtotal に含まれない。現時点で `petclinic/export.ts` は不正 Encore を渡す単体試験により load 済みとなった。`domain.ts` は型宣言だけで実行時コードを持たないため、Node の V8 runtime coverage には executable statements がない。未ロードだったファイルを baseline で未実行と決めつけない。現在の出力ファイル一覧を `rg --files src` と report の `file` 行で照合し、未表示ファイルを未計測として扱う。対象外の `examples/petclinic/openai-model.ts` は別サンプル層で、この表から除く。node:test 単体実行でブラウザー統合が走るかのような計上はしない。Playwright 固定ブラウザー試験と単体試験の統合 coverage は現状取得していない。

### 主要な未実行範囲

以下は観測した未実行行の例。未実行の理由をコード構造だけから断定しない。設計上到達不能か、回帰試験不足か、環境依存かの確認が必要。

- `fixture.ts:46-79`: fixture の Playwright 統合ライフサイクル。unit では実ブラウザーの fixture hook を起動しない。
- `petclinic/export.ts`: 初期ベースラインでは未ロード、未計測。後続の単体テストで不正 Encore の拒否を一部確認する。成功 export の全仕様は依然として独立資産テストが必要。
- `petclinic/browser.ts:155-628`: 固定ブラウザーを通す統合経路を含む。unit coverage では埋まらない。
- `petclinic/target.ts:64-354`: 対象ブラウザー操作の大部分。unit の純粋な分岐テストだけでは実操作経路を覆わない。
- `replay-reporter.ts:74-105`: 未実行行が多く、branch 31.25%。失敗・欠落・不正な reporter attachment などの境界を仕様と照合して追加する優先候補。
- `evidence.ts`, `execution.ts`, `export.ts`, `replay-publisher.ts`: IO 障害、停止・復旧、公開置換失敗の分岐が残る。既存テストの障害注入ケースとの対応をレビューしてから追加する。

## レポートの読み方と追加方針

ファイル別の行・分岐・関数を別々に見て、未実行行をソースへ照合する。重要な不変条件（同一 run の証跡、送信前記録、送信後の再送禁止、旧 revision の保全、独立 export の既存資産保全）ごとに、正常系と意味のある拒否・失敗系のテストがあるかを確認する。数字だけを上げる目的の mock/assertion や、根拠のない除外は追加しない。ブラウザー統合 coverage は別計測が実現するまで不明として扱う。

`petclinic/target.ts` は初期計測で branch 100% に見える一方、line 11.58%、funcs 11.11%。これは対象 module が一部ロードされても多くの関数本体が呼ばれていない状態であり、branch の完全検証を意味しない。V8 の branch 分母は未呼出関数の条件を十分に表さないことがあるため、必ず line・funcs と一緒に解釈し、固定ブラウザー試験が必要な経路は未検証のまま扱う。

## 重要領域と回帰試験の対応

| 領域 | 要件・不変条件 | 既存試験 | 今回追加 | 残る未検証 |
| --- | --- | --- | --- | --- |
| 結果公開 / reporter | 要件 2.1, 4.1-5。最後の Playwright attempt、authoritative 保存結果、同一 run の証跡が一致した場合だけ Encore を公開 | `replay-reporter.test.ts`: authoritative result success、final failed status rejection、publication record write failure | 別 run の evidence ref rejection、evidence 欠落、final result / attachment 欠落、別名、malformed JSON、content type/body の不一致。添付が欠けた経路は publication side effect がないことも確認 | 保存結果の一値改変、candidate stage/reread I/O failure の reporter 統合 |
| 停止・復旧 | 要件 3.1-6。元の期待を維持し、曖昧な送信を再送しない。全体停止時は判定不能 | `execution.test.ts`: stopped operation reconcile、evidence で write 完了確認、partial progress、foreign evidence | 今回追加なし | target 固有の安全性は unit のみでは保証せず、固定隔離 browser fixtures を要する |
| 証跡 | 要件 4.5、design の連番永続化・保存成功後だけ dispatch。証拠は同じ run に所属 | `evidence.test.ts`: 保存失敗、SIGKILL 後保持、異常結果の stop reason、連番欠落 | 空 event kind・循環データ serialization を拒否し連番を消費しない。保存 JSON の parse error と空 kind を拒否 | 実際の電源断 / network FS、末尾欠落は設計上観測不能 |
| Encore 差分 / 再利用 | 要件 2.2、3.2-5。差分以降を無効化し、現 run の証拠と前提確認を要求 | `replay-cache.test.ts`: call/operation変更・削除、suffix cutoff、old-run evidence refusal | 完全一致 lookup は AI 無効時も `replay` を選び、発行 request が 0 件 | UI 変更の実挙動は固定 browser 統合試験に依存 |
| Encore 公開 / revision | 要件 2.1, 4.1。合格した最終 run の構造検証済み candidate のみ公開し、古い active revision は破損・競合時にも保全 | `replay-publisher.test.ts`: failed status、duplicate run、pointer switch sync failure、altered candidate、lock contention、stale base、missing revision | 今回追加なし | OS crash / FS semantics beyond existing injected failures |
| 独立 export | 要件 5.3-5。指定済み validated revision のみ、明示 replace の時だけ配置し、失敗時は旧資産を保全 | `export.test.ts`: wrong revision, path traversal, explicit replace, altered candidate, placement+restore failure, cleanup failure | Petclinic-specific export は必須 owner input 欠落を拒否し、拒否前に資産を作らないことを検証 | Petclinic-specific 成功経路の fixture 生成とクリーンな Playwright 環境での実行。ブラウザー不要の成功 export 単体 assertion も追加余地あり |

この対応表は unit regression の範囲を示す。受け入れ試験、ブラウザー統合、安全な通信の保証を unit coverage で代用しない。

## 追加後の計測

同じコマンド・Node 24.22.3・同じ単体テスト集合で、変更後は 15/15 test files が成功。初期値は上記のまま保持し、現在値を次のように比較する（baseline の未ロード `petclinic/export.ts` は比較対象なし）。

| ファイル | 初期 line / branch / funcs % | 現在 line / branch / funcs % | 備考 |
| --- | --- | --- | --- |
| agent.ts | 100.00 / 81.25 / 78.57 | 100.00 / 81.25 / 78.57 | 変化なし |
| evidence.ts | 95.58 / 83.02 / 91.30 | 100.00 / 91.23 / 91.30 | invalid kind / serialization、保存 JSON 不整合を追加 |
| execution.ts | 91.99 / 89.01 / 100.00 | 91.99 / 89.01 / 100.00 | 変化なし |
| export.ts | 93.18 / 80.36 / 100.00 | 93.18 / 80.36 / 100.00 | 変化なし |
| fixture.ts | 59.04 / 90.00 / 75.00 | 59.04 / 90.00 / 75.00 | 変化なし |
| petclinic/browser.ts | 35.53 / 50.47 / 47.83 | 35.53 / 50.47 / 47.83 | unit は固定ブラウザー経路を呼ばない |
| petclinic/export.ts | 未計測 | 36.49 / 31.58 / 31.25 | 不正な owner input を reject する経路を追加 |
| petclinic/scenario.ts | 97.55 / 93.15 / 100.00 | 97.55 / 93.15 / 100.00 | 変化なし |
| petclinic/target.ts | 11.58 / 100.00 / 11.11 | 11.58 / 100.00 / 11.11 | 100% branch は未呼出関数を覆わない |
| replay-cache.ts | 99.13 / 79.59 / 100.00 | 100.00 / 81.25 / 100.00 | 完全一致 cache が AI なしで replay に決定されることを追加 |
| replay-publisher.ts | 96.11 / 85.04 / 86.96 | 96.11 / 85.94 / 86.96 | reporter の証跡拒否で失敗記録分岐も通過 |
| replay-reporter.ts | 85.59 / 31.25 / 90.00 | 92.37 / 77.14 / 90.00 | run不一致・evidence欠落・不正/欠落 attachment を拒否 |
| replay.ts | 93.72 / 84.46 / 97.30 | 93.72 / 84.46 / 97.30 | 変化なし |
| **loaded src subtotal** | **73.78 / 81.83 / 87.50** | **72.71 / 82.62 / 85.29** | 追加で低率の Petclinic export module が loaded set に入ったため line/funcs は低下。単体追加で evidence/cache/reporter は向上 |

重要領域では reporter の run ownership / missing evidence / malformed attachment 異常系、evidence の malformed persisted event rejection、full cache replay resolution、Petclinic export input validation を追加。run ownership guard を除く mutation で reporter test file が失敗し、実装ガードが回帰 assertion に結び付くことを確認した。execution, publisher, generic export は今回追加せず、既存回帰試験が設計上の主要境界（stop/reconcile/no resend、revision lock/stale base/active pointer保全、replacement+restore failure）を既に検査していることを確認した。

### 残存未網羅と理由

- `execution.ts` には未検証の不正 contract / target preparation failure / unexpected target error / deadline stop 分岐が残る。既存 stop・reconcile テストは正常に復旧可能な境界を中心にし、Chromium を装う mock で target 統合分岐を増やさない方針。重要な共通コア分岐の故障 fixture は追加候補。
- `evidence.ts` は行網羅 100%、分岐 91.23%。FS open/write/sync/link/close の実失敗は権限・FS 故障時の動作で、分岐があることを理由に mock で形式的に再現していない。末尾欠落は仕様上検出できない。
- `replay-cache.ts` は既存の変更・削除・suffix cutoff に加えて完全一致 replay を検証。残りは malformed candidate / scope と保存データ破損の reject 分岐。`target.ts` の低い line/funcs は実ブラウザー実装の関数が呼ばれないことによる。
- `replay-publisher.ts` の残りは pointer switch 後に新旧 active の観測可否が異なる filesystem fault 分岐。異常状態を injection した既存試験はあるが、全ての crash/durability 状態を実環境で測っていない。
- `replay-reporter.ts` の `candidate-generation-or-validation-failed`, staged write/read failure は reporter と filesystem 連携を含む。保存結果の一値改変、および stage/read 障害ケースが残る。
- `export.ts` は existing replacement / restore failure tests を持つが、残る parent/path permission と各 mkdir/write failure は環境依存。`petclinic/export.ts` の successful rendering path は browser 不要の有効 fixture を準備できていないため未網羅。
- `fixture.ts` / `petclinic/browser.ts` / `petclinic/target.ts` の主な未実行領域は browser lifecycle と実操作。固定 browser gate 未完了なので未検証として残す。

暫定 threshold は **全体 fail 閾値なし**。src loaded subtotal の数値を維持するだけの固定値では対象集合の増減を正しく扱えない。変更された重要モジュールごとに branch/line/funcs をレビューし、report に表示されない src ファイルがあれば明示確認する。一定期間の安定した実測を経て、reporter・evidence・execution・replay-cache・publisher・export に per-file regression budget を提案する。`target.ts` に一律 branch 100% を要求しない。

## 固定ブラウザー試験と CI

Coverage command は node:test unit files のみを起動し、V8 coverage instrumentation を Playwright Test process に適用しない。したがってブラウザー統合 coverage は**未取得**で、unit coverage と合算しない。再検証は repository procedure に従う: Node 24.22.3、`npm ci`、`npx playwright install --only-shell chromium` (Playwright 1.66.1 lock に対応する rev 1260)、Temurin 17.0.21.1+2、Petclinic commit `3be767b4d6ebde5e331302c546d31a3e6884737c` を用意し、`JAVA_HOME` と `PETCLINIC_JAR` を設定して `npm test`。今回の固定版 `npm test` 結果は smoke / in-memory ESM **PASS 2**、Petclinic browser tests **FAIL 2** (`JAVA_HOME` / `PETCLINIC_JAR` 未設定)、実モデル専用 **SKIP 2**。これは Petclinic のテスト結果ではなく fixture prerequisite error。別途 Chromium rev 1260 と Temurin 17 を取得し固定 Petclinic source を checkout した。Maven proxy 経由で compile までは進んだが、固定ソースの `maven-surefire-plugin:3.6.1` artifacts が解決できず package/JAR は生成されなかったため、JDK/JAR を設定した Petclinic browser integration は**未実施**。ローカルで JAR を用意後、既存の安全な設定で再検証する。browser flags や isolation 設定は変更していない。Chromium の `/proc/self/maps` 制約が発生した過去環境では、`tests/README.md` に記録した承認済み実行コンテキストで同じコマンド・設定・browser flags のまま再実行する。隔離設定や browser flags を緩めない。

現時点で `.github/workflows` はなく、CI/status check は未構成。今後の提案は (1) Node 24.22.3 pinned job で `npm ci`, `npm run check`, `npm run test:unit`, `npm run test:coverage`, `git diff --check`、(2) 既存固定 browser/JDK/Petclinic 環境と同じ isolation を使う別 job で `npm test`。browser job は2つの実モデル suite が標準設定で skip となることを保ち、skip は成功試験数に加算しない。coverage を Playwright job に含める場合は unit coverage と明示的に別集計する。GitHub-hosted runner に隔離機能や追加費用が必要かは現状調査できておらず、workflow/runner の導入前に費用と安全性を確認する。今回 CI workflow や runner は追加していない。

初期段階では coverage 閾値を CI で fail 条件にしない。高リスクの対象モジュールで意味のある分岐試験を追加し、計測差を確認してから per-file の非低下基準を提案する。初期 subtotal (loaded files only) より下げない暫定提案をする場合も、対象ファイル集合の変化をレビューし、未ロードファイルを 0% または 100% として扱わない。全体一律閾値は `target.ts` の実ブラウザー責務などを歪めるため避ける。現 CI は GitHub Actions workflow が見当たらず、CI 構成・status check は未設定。Node 24 の固定ジョブで `npm run check`、`npm run test:unit`、`npm run test:coverage` を実行し、固定 Chromium / 既存隔離環境を使える job で `npm test` を実行する。環境導入には既存承認済み手順だけを使う。追加 runner や有料環境は導入していない。
