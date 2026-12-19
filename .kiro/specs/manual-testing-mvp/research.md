# PlayHelmer MVP 設計調査

## 概要

- **対象仕様**　`manual-testing-mvp`。最新 develop の `fe4e99cd4f62ee7a4acb32aa22b09f9ecb6199a2` を確認した。
- **調査の範囲**　新規機能・外部統合のフル調査。承認済み要件、プロジェクト文書、Steering、公開ドキュメントと固定版ソースを静的に確認した。
- **設計に反映した事実**　Playwright Test の公開 API で既存 fixture とレポートを使える。Petclinic の姓検索は前方一致で、1 件なら詳細へ遷移する。登録対象の姓には H2 の一意制約がなく、POST の応答喪失を単なる検索 0 件で判断できない。
- **レビューの範囲**　`kiro-spec-design` のフル調査、設計の統合、設計レビューゲートを使用。技術検証、性能計測、製品実装は承認後の範囲。

## 調査記録

### 導入先の Playwright 構成

- リポジトリは構想段階で製品のランナーや fixture を持たない。既存の利用者側プロジェクトへ追加する必要がある。README の TypeScript 例は API を確定していない。[README](../../../README.md) · [技術方針](../../steering/tech.md) · [構成方針](../../steering/structure.md)
- Playwright Test の fixture は test ごとに標準 `page` と `context` を供給できる。`TestInfo.attach` は reporter 用にファイルを取り込み、`outputDir` はランナー起動時に掃除される。標準ステータスに PlayHelmer の判定不能はないため、終了ステータスと詳細判定を添付で表す。[Fixtures](https://playwright.dev/docs/test-fixtures) · [TestInfo](https://playwright.dev/docs/api/class-testinfo) · [TestConfig](https://playwright.dev/docs/api/class-testconfig)
- Playwright の retry は新しい worker とブラウザーでテストを再実行し得る。登録操作を含む代表 spec の retry を個別に無効にする。独立版の `webServer` は試験対象の起動管理に使える。固定版での組み合わせは実行確認が必要。[Retries](https://playwright.dev/docs/test-retries) · [Web server](https://playwright.dev/docs/test-webserver)
- Playwright `v1.66.1` の `@playwright/test` はパッケージで Node.js `>=20` を指定する。MVP の固定例には保守期間のある Node.js 24 LTS を選ぶ。既存のプロジェクト全般の互換性や必要となる TypeScript の最小版は未確認。[Playwright のパッケージ定義](https://github.com/microsoft/playwright/blob/v1.66.1/packages/playwright-test/package.json) · [Node.js リリーススケジュール](https://github.com/nodejs/Release/blob/main/schedule.json)

### Petclinic の登録・検索・初期化

- 参照コミットの登録は `POST /owners/new`。フォームに検証エラーがなければ保存し、生成された ID の詳細へリダイレクトする。氏名は名と姓を結合して表示し、住所・市・電話番号は独立した行。詳細画面の項目、登録応答との相関、別の姓検索から得た詳細を区別して観測する。[OwnerController](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/src/main/java/org/springframework/samples/petclinic/owner/OwnerController.java) · [詳細テンプレート](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/src/main/resources/templates/owners/ownerDetails.html)
- `GET /owners` の姓検索は前方一致。0 件なら検索画面に「該当なし」を返し、1 件なら詳細へのリダイレクト、複数なら一覧表示。姓のインデックスは一意制約を設けていない。初回の対象姓が未登録であり、候補が重複しない専用環境が正の確認に必要。[OwnerRepository](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/src/main/java/org/springframework/samples/petclinic/owner/OwnerRepository.java) · [H2 スキーマ](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/src/main/resources/db/h2/schema.sql)
- デフォルトは起動時に初期データを投入するメモリー H2。参照版の最低 JDK は 17。専用プロセスを新規起動し、シナリオ自身でも不在を確認する。実際のプロセス破棄・再起動、初期データ・ポート・ロケールの固定は動作で未確認。[Petclinic README](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/README.md) · [アプリ設定](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/src/main/resources/application.properties) · [ビルド設定](https://github.com/spring-projects/spring-petclinic/blob/3be767b4d6ebde5e331302c546d31a3e6884737c/pom.xml)

### 操作境界と標準コード

- `BrowserContext.route` には Service Worker を介するリクエストが捕捉されない制約がある。route ハンドラーをリダイレクトの各ホップで呼ぶことにも依存できない。アプリ閉域の運用と `serviceWorkers: 'block'`、転送前の検証、応答 Location の確認を組み合わせる。`Route.fetch` は `maxRedirects` と `maxRetries` のオプションを持つ。[BrowserContext.route](https://playwright.dev/docs/api/class-browsercontext#browser-context-route) · [Route.fetch](https://playwright.dev/docs/api/class-route#route-fetch)
- Playwright のロケーター待機と標準アサーションは現在の画面を検証できる。Node.js は `data:` の ESM 読み込みをサポートする。外部入力をコードとして評価せず、検証済みの操作列から固定テンプレートで生成し、同じ工程関数を保存・再演・エクスポートに使う。Node.js と Playwright の組み合わせでの読み込み、例外位置の報告、待機時間は未検証。[Playwright assertions](https://playwright.dev/docs/test-assertions) · [Node.js ESM](https://nodejs.org/docs/latest-v24.x/api/esm.html#data-imports)
- 要件が参照する e2e は自然言語での操作と記録再利用の参考にする。PlayHelmer で必要な送信経路の確証と標準 Playwright の独立実行はこの仕様で設計する。第三者のコードを採用する場合は帰属とライセンスを確認する。[e2e Self-healing](https://e2e.com/docs/self-healing) · [e2e リポジトリ](https://github.com/e2e-inc/e2e) · [第三者ライセンス](../../../THIRD_PARTY_NOTICES.md)

## アーキテクチャの比較

| 案 | 利点 | MVP での評価 |
| --- | --- | --- |
| 既存 fixture から実行関数を呼ぶ | テスト発見、並行実行、設定、標準レポートの責務を Playwright が保持 | 採用。試験固有のリクエスト制御は対象 context に限定する。 |
| `test` を配布する専用 fixture パッケージ | 導入形を揃えやすい | 利用者側の拡張済み `test` と組み合わせる方法が増える。MVP は関数の引数で統合する。 |
| 独自ランナーや AI エージェントフレームワーク | 独自の実行・再試行・操作機構を持てる | Playwright と重複する責務が増え、送信経路とモデル通信の制御も複雑になる。 |

## 設計判断

### 一つの操作契約と標準コード生成

初回の AI 提案、引き継ぎ時の経路変更、再演資産の工程を、同じシナリオ契約と絞った操作型で扱う。ブラウザー操作、ロケーターの待機、検証は Playwright を採用し、互換性の確認と資産発行に必要な小さな操作記録だけを追加する。任意のモデル生成 JavaScript や座標の録画は、実行制約と期待結果の意味を維持しにくい。MVP の対応範囲を限定すれば、エクスポートで同じ工程がどこまで再現されるか検査できる。画面変更後も表現可能な経路を自動で組み立てられるかは、承認後の確認点。

### 書き込みは転送境界で記録し、検索は肯定の確証に使う

状態確認を UI に限定し、試験アプリへの冪等化 API や DB 用の照会処理を追加しない。可能性のある POST を再送すると、同じ姓・同じ値の登録を H2 が許し得る。専用 H2 での事前不在と一意の詳細一致は登録済みの確認に使える。負の観測で続行可能とするには転送されていない記録も必要。この判断は一部の通信障害を判定不能として終えるが、登録の重複を防ぐ。転送許可の失効、遅延応答、遮断済みのフォーム送信、ネットワークの二重発火が状態表どおりになるかは未確認。

### キャッシュ・記録・出力はローカルファイルで管理

キャッシュの置換、監査用の追記、採用後のエクスポートは異なる寿命を持つ。標準のファイル操作で置換と独立した保存先を表現できるため、DB や共有サービスを追加しない。ローカル FS 上での更新に限り、同時更新のロックと版の比較を使用する。ネットワーク共有 FS の互換性やログの永続化コストは未確認。

### AI を呼ぶ経路だけ接続を構成

モデルアクセスを一つの構造化提案インターフェースに集約する。再演と独立実行は Playwright に任せ、モデル接続ライブラリや鍵を必須依存にしない。最初に対応する提供元、実際の JSON 適合率、応答時間、呼出回数・費用は未確認。提案回数と時間の暫定上限を設け、上限で判定不能にできる設計とする。

## リスクと確認計画

| 未検証の前提 | 設計時の対策 | 承認後に確認すること |
| --- | --- | --- |
| 既存の fixture を通した Playwright 1.66.1 と Node.js 24 の互換性 | 公開 API だけを使い、専用 spec に安全条件を適用 | 通常テストとの同時実行、リトライ無効、添付とテスト終了コード |
| 専用 Petclinic の起動・終了で H2 が毎回初期状態になる | プロセス再利用を無効化し、姓の不在を毎回 UI から確認 | 固定コミット、固定ロケール、初回・再演・エクスポートの再起動 |
| Playwright と環境の遮断が送信時の境界を保証できる | ルーティング、送信記録、専用環境の通信制限を併用 | 未転送・転送後の応答喪失・遅延登録・リダイレクト・Service Worker・既存 route との衝突、送信件数 |
| AI の経路提案で必要な操作と期待結果を十分に記録できる | 工程と期待値を固定し、証拠が欠けた場合は停止 | UI 変更の引き継ぎ、元の期待値を破る表示、更新キャッシュのゼロ呼出再演 |
| エクスポートした環境で導入先の設定を再現できる | アプリ版とセットアップ・依存を固定し、必要な設定を同梱 | PlayHelmer と AI アクセスを除いた環境での標準 Playwright 実行 |
| 原子的な公開と証跡の保持 | 同一 FS の版付き保存と、Playwright の掃除対象外への追記 | 保存障害・中断・同時更新時の版整合と停止証跡の残存 |

## 参照資料

- シナリオの正本、受け入れ基準、対象範囲。[承認済み要件](requirements.md)
- 仕様駆動開発の段階承認と文書作成の方針。[AGENTS.md](../../../AGENTS.md) · [Vision](../../../VISION.md) · [メッセージ](../../../MESSAGING.md) · [決定事項](../../../DECISIONS.md) · [Git 運用方針](../../steering/git-workflow.md)
