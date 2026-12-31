# PlayHelmer MVP 設計調査

## 概要

- **対象仕様**　`manual-testing-mvp`。最新 develop の `fe4e99cd4f62ee7a4acb32aa22b09f9ecb6199a2` を確認した。
- **調査の範囲**　新規機能・外部統合のフル調査。承認済み要件、プロジェクト文書、Steering、公開ドキュメントと固定版ソースを静的に確認した。
- **設計に反映した事実**　Playwright Test の公開 API で既存 fixture とレポートを使える。Petclinic の姓検索は前方一致で、1 件なら詳細へ遷移する。登録対象の姓には H2 の一意制約がなく、POST の応答喪失を単なる検索 0 件で判断できない。
- **レビューの範囲**　`kiro-spec-design` の調査・統合・レビューゲートを使用。設計レビューの7項目を反映し、VISION、MESSAGING、承認済み要件の対応を確認した。技術検証、性能計測、製品実装は承認後の範囲。

## 調査記録

### 導入先の Playwright 構成

- リポジトリは構想段階で製品のランナーや fixture を持たない。既存の利用者側プロジェクトへ追加する必要がある。README の TypeScript 例は API を確定していない。[README](../../../README.md) · [技術方針](../../steering/tech.md) · [構成方針](../../steering/structure.md)
- Playwright Test の fixture は test ごとに標準 `page` と `context` を供給できる。`TestInfo.attach` は reporter 用にファイルを取り込み、`outputDir` はランナー起動時に掃除される。標準ステータスに PlayHelmer の判定不能はないため、終了ステータスと詳細判定を添付で表す。[Fixtures](https://playwright.dev/docs/test-fixtures) · [TestInfo](https://playwright.dev/docs/api/class-testinfo) · [TestConfig](https://playwright.dev/docs/api/class-testconfig)
- Playwright の retry は新しい worker とブラウザーでテストを再実行し得る。登録操作を含む代表 spec の retry を個別に無効にする。独立版の `webServer` は試験対象の起動管理に使える。固定版での組み合わせは実行確認が必要。[Retries](https://playwright.dev/docs/test-retries) · [Web server](https://playwright.dev/docs/test-webserver)
- Playwright の test timeout には test body・既定の fixture setup・`beforeEach` が含まれる。個別の fixture timeout を設定でき、テスト本体の後の fixture teardown と `afterEach` に別の時間枠がある。導入例は起動 fixture の予算と、実行終了後の収束・証跡保存の予算を明示する。既存 hook と混ぜた時の割り当ては未検証。[Playwright Timeouts](https://playwright.dev/docs/test-timeouts) · [固定版の資料](https://github.com/microsoft/playwright/blob/v1.66.1/docs/src/test-timeouts-js.md)
- Playwright `v1.66.1` の `@playwright/test` はパッケージで Node.js `>=20` を指定する。MVP の固定例には保守期間のある Node.js 24 LTS を選ぶ。既存のプロジェクト全般の互換性や必要となる TypeScript の最小版は未確認。[Playwright のパッケージ定義](https://github.com/microsoft/playwright/blob/v1.66.1/packages/playwright-test/package.json) · [Node.js リリーススケジュール](https://github.com/nodejs/Release/blob/main/schedule.json)

### Petclinic の登録・検索・初期化

- 参照コミットの登録は `POST /owners/new`。フォームに検証エラーがなければ保存し、生成された ID の詳細へリダイレクトする。氏名は名と姓を結合して表示し、住所・市・電話番号は独立した行。詳細画面の項目、登録応答との相関、別の姓検索から得た詳細を区別して観測する。[OwnerController](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/src/main/java/org/springframework/samples/petclinic/owner/OwnerController.java) · [詳細テンプレート](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/src/main/resources/templates/owners/ownerDetails.html)
- `GET /owners` の姓検索は前方一致。0 件なら検索画面に「該当なし」を返し、1 件なら詳細へのリダイレクト、複数なら一覧表示。姓のインデックスは一意制約を設けていない。初回の対象姓が未登録であり、候補が重複しない専用環境が正の確認に必要。[OwnerRepository](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/src/main/java/org/springframework/samples/petclinic/owner/OwnerRepository.java) · [H2 スキーマ](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/src/main/resources/db/h2/schema.sql)
- デフォルトは起動時に初期データを投入するメモリー H2。参照版の最低 JDK は 17。専用プロセスを新規起動し、シナリオ自身でも不在を確認する。実際のプロセス破棄・再起動、初期データ・ポート・ロケールの固定は動作で未確認。[Petclinic README](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/README.md) · [アプリ設定](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/src/main/resources/application.properties) · [ビルド設定](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/pom.xml)

### 操作境界と標準コード

- `BrowserContext.route` には Service Worker を介するリクエストが捕捉されない制約がある。route ハンドラーをリダイレクトの各ホップで呼ぶことにも依存できない。アプリ閉域の運用と `serviceWorkers: 'block'`、転送前の検証、応答 Location の確認を組み合わせる。`Route.fetch` は `maxRedirects` と `maxRetries` のオプションを持つ。[BrowserContext.route](https://playwright.dev/docs/api/class-browsercontext#browser-context-route) · [Route.fetch](https://playwright.dev/docs/api/class-route#route-fetch)
- Playwright のロケーター待機と標準アサーションは現在の画面を検証できる。Node.js は `data:` の ESM 読み込みをサポートする。外部入力をコードとして評価せず、検証済みの操作列から固定テンプレートで生成し、同じ工程に属する操作単位のコード片を保存・再演・エクスポートに使う。Node.js と Playwright の組み合わせでの読み込み、例外位置の報告、待機時間は未検証。[Playwright assertions](https://playwright.dev/docs/test-assertions) · [Node.js ESM](https://nodejs.org/docs/latest-v24.x/api/esm.html#data-imports)
- 要件が参照する e2e は自然言語での操作と記録再利用の参考にする。PlayHelmer で必要な送信経路の確証と標準 Playwright の独立実行はこの仕様で設計する。第三者のコードを採用する場合は帰属とライセンスを確認する。[e2e Self-healing](https://e2e.com/docs/self-healing) · [e2e リポジトリ](https://github.com/e2e-inc/e2e) · [第三者ライセンス](../../../THIRD_PARTY_NOTICES.md)

### OpenAI の実モデル接続と利用量

- OpenAI の公式 API 型定義に、Responses の `text.format`、厳格な JSON Schema、`store` と入出力の利用量がある。利用環境で許可されるモデルに合わせ、利用者の承認を受けて導入例の指定を `gpt-6-luna` に変更した。実モデルは導入例から Node.js の `fetch` で接続する。[先行検証](../../../spikes/README.md) で最小の二形式を受信した。継続提供と本番用スキーマの適合は未確認。[Responses API](https://platform.openai.com/docs/api-reference/responses/create) · [公式レスポンス型](https://github.com/openai/openai-node/blob/main/src/resources/responses/responses.ts) · [公式モデル型](https://github.com/openai/openai-node/blob/main/src/resources/shared.ts)
- 利用量は要求の実測値から記録する。入力、キャッシュ済み入力、出力に測定時点の価格を適用し、価格を製品コードに固定しない。応答がなく利用量を得られない要求の課金額は不明として扱う。[API 料金](https://openai.com/api/pricing/) · [モデル一覧](https://platform.openai.com/docs/models)

## アーキテクチャの比較

| 案 | 利点 | MVP での評価 |
| --- | --- | --- |
| 既存 test に agent fixture を追加する | テスト発見、並行実行、設定、標準レポートの責務を Playwright が保持 | 採用。試験固有のリクエスト制御は対象 context に限定する。 |
| `test` を配布する専用 fixture パッケージ | 導入形を揃えやすい | 利用者側の拡張済み `test` と組み合わせる方法が増える。MVP は既存の test.extend に agent を追加する。 |
| 独自ランナーや AI エージェントフレームワーク | 独自の実行・再試行・操作機構を持てる | Playwright と重複する責務が増え、送信経路とモデル通信の制御も複雑になる。 |

## 設計判断

### 公開 API 変更の影響

README と e2e の自然言語による操作・検証の考え方を踏まえ、利用者が指定した `agent.act()` と `agent.assert()` を入口にする。要件 1・5 の利用形態と要件 6 の検証中の制約を要件書に明示した。従来の28基準と対象シナリオを維持する。要件 2〜4 では、呼び出しをまたぐ先行条件・進捗・証跡が設計上の影響点となる。

一括入力の `runScenario()` で想定した全文の事前解釈を、呼び出し時の解釈と試験終了時の被覆確認に分ける。後続の指示は先読みできないため、後半が不成立でも前半の登録が残り得る。専用 H2 の隔離と送信記録を試験全体で維持する。再利用の判断は呼び出し単位、復旧は操作単位、公開と独立出力は試験単位とする。任意の手書き処理による状態変化の完全な検出は未検証で、代表例の実証範囲に含めない。

### 試験終了時の被覆と公開

共通 fixture は対象実装から被覆の結果を受け取る。Petclinic の必須条件を対象実装で管理することで、共通の試験終了処理を既存の責任境界に収める。fixture の終了中には後続の teardown の成否が確定していないため、公開は Playwright の最終試行結果を受け取る reporter に委ねる。固定版での通知順序と最終結果の対応は未検証。

試験 ID は導入先・プロジェクト・相対ファイルパス・試験名階層の組とする。本文は呼び出し単位で照合するため、試験名を維持した編集では前半を再利用できる。最初の差分以降は先行処理の変更が後続に及ぶ可能性があるため、保存版の後半を再利用しない。単なる UI 経路の修復は、次の呼び出しの入口条件を現画面で照合する。

### 共通の進捗と Petclinic の状態を分ける

コアは操作の完了と証拠、次に進めるかを扱えば、登録状態やフォーム項目を知らずに判断を集約できる。Petclinic が UI に依存する検証と、書き込み後に確証を得る方法を所有する。コアに Petclinic の enum を置くと、対象固有の UI・通信仕様の変更が記録やキャッシュに波及する。汎用プラグイン基盤も不要なため、一つの対象セッションを導入例から渡す構成にする。

### 本文の解釈を、実行できる範囲と証拠で検証する

本文の一致判定だけで既定の処理を選ぶと、自然言語が検証すべき内容を定義できない。自由なモデル出力をそのまま実行すると、期待を弱めた提案を検出できない。AI に本文の根拠付き解釈と画面経路の提案を任せ、実行側で根拠、網羅性、対応可能な観測条件、実画面との一致を検証する。再演と引き継ぎは凍結済みの契約を使う。自然言語の意味を無制限に検査する前提は置かず、言い換え、欠落、追加条件、値の出典を承認後の受け入れ例で確認する。

### 操作単位の標準コードを工程の進捗に対応づける

ブラウザー操作、ロケーターの待機、検証には標準 Playwright を採用する。工程単位の記録だけでは途中で実施した操作が特定できず、一連の再実行で副作用が繰り返される。工程と操作の両方に証拠と ID を付け、標準コード片にも対応を持たせる。候補の生成と構造検証は、隔離した別 run で元の期待を検証できる証明にはならない。別 run の結果を資産版に紐づけて記録する。画面変更後も表現可能な経路を自動で組み立てられるかは承認後の確認点。

### 書き込みは転送境界で記録し、検索は肯定の確証に使う

状態確認を UI に限定し、試験アプリへの冪等化 API や DB 用の照会処理を追加しない。可能性のある POST を再送すると、同じ姓・同じ値の登録を H2 が許し得る。専用 H2 での事前不在と一意の詳細一致は登録済みの確認に使える。負の観測で続行可能とするには転送されていない記録も必要。この判断は一部の通信障害を判定不能として終えるが、登録の重複を防ぐ。転送許可の失効、遅延応答、遮断済みのフォーム送信、ネットワークの二重発火が状態表どおりになるかは未確認。

### キャッシュ・記録・出力はローカルファイルで管理

キャッシュの置換、監査用の追記、採用後のエクスポートは異なる寿命を持つ。標準のファイル操作で置換と独立した保存先を表現できるため、DB や共有サービスを追加しない。ローカル FS 上での更新に限り、同時更新のロックと版の比較を使用する。ネットワーク共有 FS の互換性やログの永続化コストは未確認。

### AI を呼ぶ経路だけ接続を構成

モデルアクセスを構造化した解釈・操作提案の境界に集約し、導入例では OpenAI Responses API の固定モデルを一つ扱う。例だけが認証情報と応答形式を扱い、コアとエクスポートはベンダー依存を持たない。一提供元に固定する利点は受け入れ条件の再現性と機能範囲を絞れること。モデルの利用権、有効期限、JSON 適合率、応答時間、呼出数・費用は承認後に確認する。

### 独立実行と効果の実証を分ける

元のプロジェクトの設定・fixture が暗黙に使われると、標準 Playwright での移植性を確認できない。独立出力の検証では別ディレクトリのローカル依存と固定版 Petclinic だけで実行し、認証情報およびモデルへのネットワークアクセスを除外する。効果の評価は同一の代表シナリオを、手動基準、空キャッシュ、再演、経路変更後の引き継ぎで比較し、成功件数に加えて期限切れ・判定不能と利用量の欠測を報告する。

## リスクと確認計画

| 未検証の前提 | 設計時の対策 | 承認後に確認すること |
| --- | --- | --- |
| 既存の fixture を通した Playwright 1.66.1 と Node.js 24 の互換性 | 公開 API だけを使い、専用 spec に安全条件を適用 | 通常テストとの同時実行、リトライ無効、添付とテスト終了コード |
| 専用 Petclinic の起動・終了で H2 が毎回初期状態になる | プロセス再利用を無効化し、姓の不在を毎回 UI から確認 | 固定コミット、固定ロケール、初回・再演・エクスポートの再起動 |
| Playwright と環境の遮断が送信時の境界を保証できる | ルーティング、送信記録、専用環境の通信制限を併用 | 未転送・転送後の応答喪失・遅延登録・リダイレクト・Service Worker・既存 route との衝突、送信件数 |
| AI の解釈と経路提案が本文の意図を保持できる | 本文の根拠と全期待を検証し、凍結した契約を引き継ぐ | 同意図の言い換え、未対応の追加条件、部分実行、更新版のゼロ呼出再演 |
| OpenAI の固定モデルと API 利用 | 遅延接続し、解釈と操作提案のスキーマ・利用量を分ける | 利用権、refusal や期限超過の分類、実モデル初回と引き継ぎ、推論コストの欠測 |
| Playwright の待機と route が停止期限内に収束する | 呼び出しごとの期限、送信許可の失効、context の所有元による破棄 | 遅延応答と総期限を別々に発生させ、停止記録・証跡、転送回数、プロセス回収を確認 |
| エクスポートした環境で導入先の設定を再現できる | アプリ版とセットアップ・依存を固定し、必要な設定を同梱 | PlayHelmer と AI アクセスを除いた環境での標準 Playwright 実行 |
| 原子的な公開と証跡の保持 | 同一 FS の版付き保存と、Playwright の掃除対象外への追記 | 保存障害・中断・同時更新時の版整合と停止証跡の残存 |

## 参照資料

- シナリオの正本、受け入れ基準、対象範囲。[承認済み要件](requirements.md)
- 仕様駆動開発の段階承認と文書作成の方針。[AGENTS.md](../../../AGENTS.md) · [Vision](../../../VISION.md) · [メッセージ](../../../MESSAGING.md) · [決定事項](../../../DECISIONS.md) · [Git 運用方針](../../steering/git-workflow.md)

---

## 評価環境変更のギャップ分析（記録整理・要件差分レビュー用）

今回の承認は文書化のみ。既存requirements/design/tasks/specメタデータを変更せず、GCPでの失敗・未報告も保持する。モデル仲介は候補で、正式採用・フェーズ2実装・push・PR・実API・GCPホスト変更を承認したものではない。

### 調査対象と証拠の状態

コード基点は549136f8f9421ea66884b2e1b829bb87e6b3d1f3。cf2f72eはexit=1／FAIL_OR_INSUFFICIENT_EVIDENCEで、この旧結果を保持する。ユーザーは2026-12-29の549136f phase1-v2でCandidate全検査PASS・exit=0、Baseline想定どおりexit=1と報告した。Codexによる原本照合は未実施。Cloudの単体70件・既存単体129件成功をGCP成立性と混同しない。

- [GCP実環境の記録台帳](../../../spikes/sandbox-phase1/GCP-RESULTS.ja.md)
- [要件差分案・四profile・受入トレーサビリティ](evaluation-environment-delta.md)
- [モデル仲介の方式・信頼境界・認証・否定試験候補](evaluation-model-boundary-options.md)

### 要件と既存資産の対応・ギャップ分類

| 要件・設計前提 | 既存資産 | 分類・差分 |
| --- | --- | --- |
| 6.1/6.3、designブラウザー操作境界、task 1.4 | spikes/isolated.sh、spikes/network.ts、src/petclinic/browser.ts | Constraint：旧127.0.0.1:18765限定とnetwork noneのlo全許可は非同等。製品の操作先限定要件は保持し、環境保証差分をレビューする |
| 2.2/2.3、6.2/6.4 | examples/petclinic/openai-model.ts、fixtures.ts、setup.md | Missing：新offline環境からの実モデル接続と認可仲介。Unknown：既存実モデル例のbrowserへのキー非伝播の実測、IPC・キーの主体分離、モデルゼロ計数の対応 |
| 4.1〜4.5 | phase1 VALIDATION、報告要約、ACCEPTANCE-v2 | Constraint：履歴のFAILを再採点しない。ユーザー報告：549136fの新条件はGCP合格。Unknown：原本の独立照合 |
| 公開API方針・5.1/5.2、design責任境界 | src/fixture.ts、対象のPetclinicModel契約、dependency-boundary試験 | Constraint：同一Page・既存act/assert・報告・依存方向を維持。Missing：新構成のfixture/route/teardown統合検証 |
| 5.3/5.4/5.5 | src/petclinic/export.ts、tests/export.test.ts、独立起動素材 | Missing：新環境での独立セットアップ検証。Constraint：モデル仲介を依存にせず、再出力前の資産を保持 |
| task 5.3正式測定 | tests/mvp-acceptance-plan.md、空テンプレート | Constraint：測定前のplan/profile固定と別run証拠。環境準備を正式測定へ加算しない |

### 実装方針の比較（候補）

| 方針 | 利点・既存の再利用 | 不利な点・互換性 | 規模／リスクの仮評価 |
| --- | --- | --- | --- |
| I-A 共通コアへ隔離・仲介設定を追加 | 一か所で接続を見せられる | Docker/IPC/provider責務が共通へ逆流し、公開APIや独立出力を不必要に拘束する | L／高。現在の責務原則に不適合で推奨しない |
| I-B 評価専用の分離サービス・制御を新設 | credential・OS主体境界を独立に検証できる可能性。コアの契約は保持 | browser接続、route.fetch、対象への通信、停止・監査の調整が必要。新しい能力を増やす | L／高。未検証の跨境界接続が多く詳細研究が必要 |
| I-C ハーネス＋導入例adapterの追加で既存コアを再利用 | 対象側PetclinicModel契約と既存Page/fixtureの再利用を目指せる。環境責務を製品から分ける | adapterだけではOS隔離にならない。I-B等の主体分離を組み合わせる必要があり、型・abort・計測の互換性も未証明 | M〜L／高。設計規模は接続方式と脅威範囲の確定待ち |

規模は比較用の仮区分で、実装期間や実現性の約束ではない。詳細設計ではI-Cの責務分担を目標とし、必要な主体分離を比較する。モデル境界文書のB/Cを候補として検討し、共有socketやfetcher差替えを隔離と見なさない。採用判断はレビュー後。

### 詳細設計へ持ち越す研究項目

- 任意の未信頼Nodeプログラムの汎用サンドボックスはMVP必須範囲外とする方向を要件レビューする。未検証・改変Encoreを実行可能にせず、構造検証済みEncoreと任意Nodeを区別する。既存の有限テンプレートEncoreと任意コードを区別する。
- IPCの具体的な方式、FD/UDS/peer認証・失効、proc/mount/UID分離、browser/対象コードへの非伝播。network noneはIPC遮断の証明ではない。
- providerキーをB0に限定する方法。現行fetcherにはAuthorizationが渡り、通常Chromium launchは親環境を継承し得るため、既存実モデル例を安全な新境界として流用しない。
- standard Playwrightの接続・route.fetch・localhost origin・fixture/reportを維持する環境配線、失敗/abort/usage・接続生成/キー読取/HTTP数の対応。
- 旧port限定を必要とする試験の扱い、独立出力セットアップと依存、正式測定の環境profileと計画版。

### 段階別承認

次は要件差分ER-01〜13のレビュー。採用後に詳細設計へ反映し、モデル仲介の方式・信頼境界・互換性をレビューする。その後にタスクと受入計画の変更、フェーズ2実装を個別承認する。spec.jsonの既存approvedフラグは過去の仕様に対するもので、新差分の承認根拠にしない。今回は変更していない。

### 2-A設計の追記（承認待ち）

`kiro-spec-design` のintegration discovery・synthesis・review gateを参照。既存run-fixture-integration.shはisolated.shに依存し、評価スモークrun.mjsは固定コマンド専用、exportは独自isolated素材を出力する。共通課題は実行profileと入力・出力・証拠の固定であり、汎用ジョブ基盤やモデル仲介を2-Aに導入しない。Docker/Playwrightの既存機能とphase1診断を使い、限定modeの評価用runnerとsnapshotだけを新設する候補。snapshotのdirty/未追跡、認証除外、独立exportの既存利用者互換性、RO/writable mountのUID、再ビルド時のbase digest/apt snapshotと配布hashは未実証。詳細は [2-A設計案](phase2a-design.md)。設計・タスク承認前に実装しない。

### 2-A独立レビュー：実装着手不可

ユーザー指摘に対応し、共有artifactRootのrun別コピー、評価browserの実効証拠、独立export profile、容量・再現性差異の設計を具体化した。独立レビューは、rendererの対象処理前の検査強制と、revisionの真正性／公開適格性を既存保存データから再検証できるかを未解決の重要課題としてNO-GOとした。[レビュー記録](phase2a-independent-review.md)と[設計案](phase2a-design.md)に反映。実装・追加技術検証の承認は含まない。

### MVP範囲の再整理と限定スパイク案

`kiro-spec-design` と `kiro-validate-design` の既存統合点・レビューゲートを参照し、9f76eefのNO-GOを履歴として維持。全renderer処理前の個別制御を必須から外す受入条件変更案と、同一実browserについての時点観測・監視不足時停止を提案する。任意Encoreの出典基盤を新設せず、既存controlled modelとReporter/Publisherを使う管理された準備runを出典候補とする。`publish()` のpublishedだけではrecordSavedがfalseになり得るため、保存済みpublication記録と実行証跡の照合が必要。[スパイク計画](phase2a-spike-plan.md)は未実施・別承認。設計や既存承認状態を変更しない。
