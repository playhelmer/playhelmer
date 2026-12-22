# タスク 1.7 の検証

`npm run test:unit` で、run ごとの再読込、追記順、先頭・途中の連番欠落、停止証跡の参照、保存失敗の通知、異常終了時の欠測理由、強制終了後の保存済みイベントの保持を確認する。型検査は `npm run check`、既存の Chromium テストは `npm test`。

`src/evidence.ts` は、利用者が管理する成果物ルートの `runs/<runId>/` にイベントを一件ずつ記録する。書き込みと同期が済んだファイルだけを連番で公開し、ディレクトリの同期後に参照を返す。ローカル FS のハードリンクとディレクトリ同期が必要。公開後の同期に失敗した場合はファイルが見える可能性があるため、送信側は成功応答を受けた場合だけ先へ進む。中断で残った一時ファイルは読込対象から外す。既存 run は参照用で、書き込みの再開は提供しない。先頭または途中の連番が欠落していると読込エラーを返す。末尾の欠落は観測済みの連番からは検知できない。

後続の送信制御では、公開済みファイルの存在と実際の転送を別の事実として扱う。ファイル公開後にディレクトリ同期が失敗すると、送信前の記録が読み取れても append は失敗を返す。この場合は送信を許可しない。復旧時は送信直前の記録だけで転送済みと判断せず、転送の証拠と読み取り専用の状態確認を使う。

強制終了テストは、保存の成功を確認した後に未完了ファイルを模擬して作成し、プロセスを SIGKILL する。保存済みイベントの保持と模擬ファイルの除外を確認する。実際の書き込み途中の強制終了、電源断、ネットワーク FS の挙動は未検証。

成果物ルートには Playwright の掃除対象外の場所を指定する。呼び出し側で機密情報を除いたデータを渡す。今回の証拠参照はイベント単位で、画像の取得・添付や送信許可の制御は後続の統合で扱う。Encore の保存先はこの実装の対象外。先行検証の未確認事項は [検証記録](../spikes/README.md) を参照。

## タスク 2.1 の検証

`npm run check` と `npm run test:unit` で型検査と単体テストを実行する。共通実行の回帰テストは、呼び出しのない run が対象の被覆結果が完全でも理由付きの判定不能になることと、対象に渡した進捗や対象が返した契約への変更が実行中の契約・証拠に影響しないことを確認する。

| ブラウザー構成 | タスク 2.1 の検証状況 |
| --- | --- |
| Debian Chromium 156.0.8078.79、既存の診断設定 | `npm test -- -c spikes/diagnostic.config.ts` でスモークと ESM の 2 件が成功。 |
| 固定 Chromium Headless Shell 161.0.8219.4（Playwright rev 1260）、標準設定 | この変更時点の再検証は未実施。クラウド環境で公式 CDN の配布先への通信が拒否され、固定版を取得できていない。2.3・2.4 のブラウザー統合時に固定版を導入し、標準設定の `npm test` と代表試験を確認する。 |

## タスク 2.2 の検証

`npm run check` と `npm run test:unit` で型検査と単体テストを実行した。Petclinic 固有の契約について、本文の引用、固定入力の出典と参照、登録前の不在確認、姓検索後の一意な詳細到達、四項目の照合と同一 run の論理証拠を検査する。複数の呼び出しや対応済みの言い換え、欠落・追加条件・参照の改変を試験した。認識できない表現は判定不能とするため、自然言語一般に対応するものではない。

独立レビューで指摘された画面手順の強制、照合の分割、モデル案の出典、対象側の事前確認と呼び出しの分割を修正し、再レビューで承認された。実ブラウザーでの操作と安全な通信、論理証拠と物理的な実行記録の対応は 2.3・2.4 で検証する。

固定 Chromium Headless Shell 161.0.8219.4（rev 1260）を取得し、develop 基準 `018fe57` の標準設定の `npm test` は 2 件成功した。PR #9 の呼び出し単位の工程照合を追加した後も、同じ固定版・標準設定で 2 件成功した。通常サンドボックスでは Chromium の起動が権限エラーで失敗し、権限付きの作業環境で実行した。これらはスモークと ESM の回帰結果であり、Petclinic のブラウザー統合は未検証。Debian Chromium の診断結果とは区別する。

外部レビュー後、工程を別の呼び出しへ移し、全体の工程順は変えない回帰例を追加した。修正前は誤って被覆完了となって失敗し、呼び出しごとの契約上の工程 ID と順序を実際の進捗と照合する修正後は成功した。

## タスク 2.3 の試行（未完了）

固定 Chromium Headless Shell 161.0.8219.4、Temurin JDK 17.0.21.1+2、固定コミットの Petclinic、Cookie 限定セッション、初期化済み H2 を使い、1.4 と同じ名前空間・通信隔離の下で実フォームを `locator.click()` により送信した。通常送信では対象の記録上、要求 1、許可消費 1、`route.fetch` 呼び出し 1、応答 1 を観測し、詳細へ遷移した。姓検索は一件を示す 302 を返した。送信試行の開始と `dispatching` の attempt ID は一致した。許可外のリンクと assert 中のクリックの提案は拒否され、詳細四項目の読取中に POST 数の増加はなかった。

保存済み `dispatching` ファイルが存在しても append の失敗を返す注入では、要求 1、許可消費 1、`route.fetch` 呼び出し 0、応答 0 となり、姓検索は該当なしを示す 200 を返した。記録の存在は送信の証拠ではない。当時の統合試作で通常実行と保存失敗注入を比較した。

独立調査では実フォームの同時クリックと 200 ms 間隔のクリックでブラウザーの route に到達した POST がいずれも 1 件にとどまった。実際に二つの要求が競合したとは確認できておらず、許可消費による二重登録防止は未実証。試作中のブラウザー境界は未完成・未レビューであり、他の拒否・停止・証拠条件と既存実行基盤との統合も未検証。2.3 を完了扱いにしない。

上記の同時 POST 競合は当時の条件での試行結果である。その後、利用者が一般的な二重クリック・並行要求の競合防止を PlayHelmer 独自の保証対象外とし、2.3 の同時 POST 競合再現を完了条件から除外する方針を承認した。方針と仕様は PR #10 で develop に反映済み。AI の判断や引き継ぎに伴う意図しない再登録の防止、未確定時の停止は引き続き必要で、実際の引き継ぎは 4.1〜4.3 で検証する。

独立調査では、固定 Chromium 上で `serviceWorkers: 'block'` と context の HTTP route・WebSocket route を設定しても、ページ内 dedicated Worker が開始した同一オリジンへの WebSocket は両 route に捕捉されず、管理下のローカル試験サーバーへの upgrade が 1 件到達した（HTTP route 0、WebSocket route 0）。試験は Petclinic とは別のサーバーで実施し、再現スクリプトは保存されていない。この試験でネットワーク名前空間は使っていないが、既存の隔離規則は同じ許可済み IP・ポートへの接続を区別しない。固定 Petclinic 自体の Worker 利用や実際の業務更新を実証した結果ではないが、試作のガードだけでは assert 中の業務更新ゼロを包括的に保証できない。対象環境の検証可能な前提または追加の通信制御を、保証を弱めずに設計・検証する必要がある。

初期の試作では、凍結済みの実行進捗から呼び出し・工程・試行に結び付いた本文根拠を探す補助関数と単体テストを試作した。当時はブラウザー操作 API へ接続しておらず、モデル提案と検証済み契約の関連付けを実現したものではない。契約上の事後条件の返却、古い画面・不在証拠の失効、登録済み・未確定時の再提案拒否、Service Worker と停止処理の保証も未完成または未検証であり、引き続き 2.3 は未完了。

### 固定 Petclinic の対応前提と通常動作

固定ソース `3be767b4d6ebde5e331302c546d31a3e6884737c` の Java、設定、テンプレートと組み込み JAR の依存を確認した。代表画面のスクリプトは Bootstrap 5.3.9 と詳細画面の通知表示を隠すタイマー。Worker の生成、アプリ独自の WebSocket エンドポイント、定期的な業務更新の実装は確認されなかった。Tomcat の WebSocket ライブラリは JAR に含まれる。SQL による H2 初期化は起動時に行われ、登録後のオーナー保存はフォームの POST 処理が担う。

JDK 17.0.21.1+2、固定 Chromium Headless Shell 161.0.8219.4、新規 H2、Cookie 限定セッション、Service Worker 遮断で、標準 Playwright の検索・登録・詳細照合を実行した。`JAVA_HOME` と `PETCLINIC_JAR` を設定し、`COOKIE_ONLY=1 node tests/petclinic-native-baseline.ts` で再実行できる。初期不在から登録後一件となり、詳細の値はすべて一致した。Playwright で観測した通信はすべて対象オリジン内で、書き込み要求は登録 POST の一件。Worker と WebSocket の通知は各ゼロだった。この通常動作の検証は PlayHelmer の操作ガードや追加 CSP を使わず、ブラウザーの観測範囲に限る。完全な通信監査や将来の Petclinic バージョンへの保証には使用しない。

### 契約とブラウザー操作を接続した再検証

`JAVA_HOME` と `PETCLINIC_JAR` を指定して `sh spikes/isolated.sh petclinic-browser` を実行する。`CLINIC_BROWSER_CASE` で `normal`、`storage-failure`、`outside`、`assert-click`、`mismatch`、`extra-page`、`assertion-mismatch`、`assertion-ambiguous`、`assertion-throw`、`count-assertion-mismatch`、`count-assertion-throw`、`search-multiple-results`、`search-malformed-results` を選べる。各実行は固定版 Petclinic と新規 H2 を起動し、実行記録を `.playhelmer/` に保存する。`PLAYHELMER_TEST_ARTIFACTS` で保存先を指定できる。

制御したモデル相当の応答を使い、凍結済み契約・工程と画面観測の両方に結び付いた提案から、標準の `locator.click()` で実フォームを送信する。正常試行では送信・応答が各一件で、再検索は一件の詳細へ遷移した。保存失敗注入では試行開始と `dispatching` の同一 ID を記録した状態で転送・登録ゼロを観測した。許可外の操作と assert 中のクリックは拒否された。詳細の表示値を意図的に変えた試行は不合格になり、サーバーから読み出した内容は assert の前後で変わらなかった。

標準 assertion の例外分類では、Playwright assertion が例外を返しても、見出しで一意に特定した行の実測値が期待値と異なる場合だけ `failed` にする。重複 row locator (`assertion-ambiguous`) と、値は一致しているのに assertion が例外になった場合 (`assertion-throw`) は、どちらも AI 無効の `inconclusive` になる。値が異なる状態で一意 row に対する標準 `toHaveText` が例外となる `assertion-mismatch` は、対象値の独立読取で不一致を確定して `failed` になる。`single-result` も同様に、見出し件数2件と `toHaveCount(1)` の例外は `failed`、件数1件なのに assertion 側が例外になるケースは `inconclusive` になる。

追加 Page を実際に作成した試行では、対応環境の前提違反を記録して判定不能とし、登録の転送・登録がゼロであることを確認した。

## タスク 2.4 の検証

固定 Chromium Headless Shell 161.0.8219.4（Playwright 1.66.1、rev 1260）と Temurin JDK 17.0.21.1+2、固定 Petclinic JAR で確認した。基準状態 `223c3e2` の標準 `npm test` は ESM と Chromium smoke の2件が成功。タスク2.4変更後は `npm run check` と `npm run test:unit` が成功し、`JAVA_HOME` と `PETCLINIC_JAR` を設定した標準 `npm test` は4件成功した。既存の ESM・Chromium smoke と二つの Petclinic 経路を同じ runner で実行した。サンドボックス内では Chromium が host operation の権限エラーで停止したため、固定版の正式実行は権限付き環境で行った。この結果は Debian Chromium の診断結果と混同しない。

`sh tests/run-fixture-integration.sh` は通信を localhost の Petclinic に絞った名前空間で4件成功した。後処理で2つの新規 H2 run を再読込し、異なる提案経路、同一 run の自然言語・観測・提案・操作・判定、論理証拠 ID と連番イベントファイルの対応を確認した。導入例は Playwright 標準の `mergeTests` で既存 `test.extend()` と agent fixture を組み合わせ、既存 fixture の marker と agent に渡る Page の同一性を runner 上で検査する。逆向きの Page 同一性 assertion は RED として両経路で失敗し、正しい assertion に戻した後の統合は成功した。

`sh tests/run-fixture-failures.sh` は各ケースを標準 runner で実行し、次を確認した。

- 詳細値の確定不一致は `failed` として添付され、後続の失敗で上書きされない。
- 必須の検証欠落、追加 Page による環境前提違反、記録失敗、期限超過は `inconclusive` として理由付きで添付される。
- 期限超過では停止イベントを保存し、未完了のモデル応答を待ち続けず、context が閉じたことを確認する。終了・保存に使う報告予算が尽きたケースでは、存在しない最終記録への論理参照を添付しない。
- `tests/agent.test.ts` は run の期限後に `finish()` を呼んだ場合の `passed` 誤判定を検出する。独立レビューでは duration 20 ms / report 100 ms、act 完了後 30 ms 待機を再現し、期限停止と保存済み判定がともに `inconclusive`、確定済み不一致は期限後も `failed` のままと確認した。
- 観測証拠の保存を期限より長く遅らせた runner 負例では、期限時点で保存待ちが継続中であり、遅れて保存が完了してもモデル提案数が 0 のまま判定不能になることを確認した。
- 通常終了・期限終了の双方で、対象の close 後から context の close 完了まで route guard が残り、間に入れた要求を abort する単体回帰を追加した。context の破棄後に Playwright が route を解放する。

対応環境の保証は固定 Petclinic のローカル Chromium 経路に限る。Worker・WebSocket・アプリ内バックグラウンド業務更新がないことを対象ソース、構成、通常実行の観測範囲で確認した。Playwright 公開 API の外にある全通信の監査や将来のアプリ構成への包括保証はしていない。実際の Encore から AI への引き継ぎと重複登録防止は 4.1〜4.3 の検証対象として残す。

## タスク 2.5 の検証

`tests/dependency-boundary.test.ts` は TypeScript の解決済み import をたどり、`src/petclinic/` 以外の全 `src/**/*.ts` から Petclinic への直接・推移依存がないことを検査する。将来追加する共通コードも対象に含むため、エクスポート実装後にも同じ境界検査を使える。検査器には、共有ファイルから Petclinic を直接参照する負例と、共通モジュール経由で参照する負例を与える。

`tests/fixture-boundary.test.ts` は Petclinic を import しないライブラリ対象を共通 fixture 境界に差し込み、対象の被覆結果の委譲、環境違反による被覆不足、汎用停止の判定不能を確認する。既存の `tests/execution.test.ts` は必須工程の欠落と確定した不一致の保持も検証する。`npm run check` と `npm run test:unit` はともに成功（単体テスト 9/9）。固定 Chromium のブラウザー統合はこの境界検査の対象外。
## タスク 3.2 の検証

`src/replay.ts` は合格・被覆完了の run から、自然言語と凍結契約、操作試行と証拠、対象が検証した有限の replay descriptor を含む非公開候補を生成する。標準コードは固定テンプレートで生成し、読込時は authoritative な元 `RunResult` と候補の呼び出し・契約・descriptor・証拠を照合してから、コードを再生成して一致を確認する。入力参照の先行順、期待の網羅、候補改変、生成コード改変、両 descriptor とコードと digest を一括で変える負例を確認した。

`npm run check` と実装時点の `npm run test:unit` は成功（8ファイル）。`git diff --check` も成功。PR #14 の rebase 後、グループ2.5のテストを含む単体テスト10ファイルが PASS。PR #16 で3.3のReporter公開は develop にマージ済み。Petclinic target が descriptor を付与し、実際の画面で Encore を再演する統合は 3.5 で確認する。

## タスク 3.3 の Reporter 公開

`npm run check` と `npm run test:unit`（13ファイル）、`git diff --check` は成功。Reporter は Playwright 標準 reporter と併用し、最終試行の状態、期待状態、添付結果と末尾の保存済み `run-result` を照合してから候補を構造検証する。合格候補の不変 revision と `active.json` を切り替え、publication 結果を連番イベント外へ一度だけ保存する。競合、lock contention、候補改変、切替後の結果保存失敗、ディレクトリ同期の不確実性、後続 teardown 失敗の unit fault cases を確認した。追加回帰テストで、既存 `active.json` の参照先 revision が欠損した場合は未公開状態と区別して publication を拒否し、ポインタを保持することも確認した。固定 JDK 17 / Chromium / Petclinic の `npm test` は4件成功、実モデル試験2件 skip。

実 Petclinic の通常 run は合格したが、現時点の target が操作に replay descriptor を付けないため Reporter は候補を `incomplete-map` として未公開にした。これは失敗側を安全に拒否する結果であり、実 Encore の公開成功は3.5で target descriptor と再演を統合した後に確認する。Reporter の成功公開は検証済み synthetic `RunResult` / candidate 統合テストで確認した。

## タスク 3.1 の実モデル接続

`npm run check`、`npm run test:unit`（11ファイル）、`git diff --check` は成功した。モデル adapter の fetch mock で、遅延 API key 読取、strict 構造化要求、モデル・応答 ID と token 利用量の集計、現在の観測と契約に限定した選択肢、登録前の全入力確認、改変出力、拒否、不完全応答、無効 JSON、HTTP 認証・レート制限、要求期限、run 中断、40 要求上限を確認した。引用は一意な完全一致から UTF-16 半開範囲をローカル導出し、空・不存在・重複引用を拒否する。`npx playwright test examples/petclinic/openai-model.spec.ts` は default off のとき 2 件 skip し、API key の読取やモデル要求がない。

実モデル統合試験は固定 JDK 17.0.21.1+2、Chromium Headless Shell 161.0.8219.4、Petclinic commit `3be767b4d6ebde5e331302c546d31a3e6884737c`、新規 H2 を使い、通常 UI と Add Owner リンクを変更した UI の両方で成功した。各ケースは同じ自然言語シナリオ、19 API 要求、被覆 complete、PlayHelmer verdict `passed` だった。通常 UI は input 16,628 / cached input 6,688 / output 1,691 tokens、変更 UI は input 16,616 / cached input 6,688 / output 1,739 tokens。モデル応答本文と API key は保存・出力していない。最終 JSON report と logical run evidence の実測値のみを使い、過去の失敗試行を成功証拠に流用していない。外部 API を使う実行手順と環境制約は [setup.md](../examples/petclinic/setup.md) に記載した。

## タスク 3.4 のキャッシュ差分と期待値

`npm run check`、`npm run test:unit`（12ファイル）、`git diff --check` は成功。試験識別子は導入先・Playwright project・正規化相対 spec path・テスト階層・環境 profile・asset/target version を含む。呼び出し差分は種別・本文・先行契約・入力参照と末尾削除を扱い、保存 candidate は authoritative な元 run と照合する。古い Sampletown candidate と本文で明示した Newtown の市期待を比較し、最初の差分を2番目の呼び出しと特定した。無効時の resolver はその位置で判定不能、`requestsIssued: 0` を返し、有効時は同じ位置を AI 必須として返す。この0は resolver の判断時点の値であり、実行時の model boundary を測った値ではない。

固定 Chromium / Petclinic の `changed-expectation` 統合では、登録時の市は Sampletown のまま、詳細画面に表示された Sampletown が自然言語期待 Newtown と不一致となり、登録 POST 1件、assert 中の非GET追加なしで PlayHelmer は `failed` になった。明示値を欠いて旧登録入力への参照だけを返すモデル出力も拒否する。実行 fixture に cache lookup を接続し、現在 run の証拠・事後条件で各操作を認可すること、AI無効時の接続生成・API key読取・HTTP要求が実測でゼロであることは3.5の統合ゲートとして残る。

独立レビュー後の回帰では、再演 descriptor の期待値が凍結期待 `Newtown` の部分文字列 `town` となる候補、別フィールドの入力参照から市期待値を得る候補、および `New York` から `York` だけを期待する候補を拒否した。

PR #16 マージ後の develop に追従した統合ツリーで `npm run check`、`npm run test:unit`（14ファイル）、`git diff --check` が成功した。氏名期待値は同一呼び出しの `firstName` と `lastName` を順に空白結合した完全値だけを許し、部分名・誤った氏名・別 ID の Name 文を拒否する。

Petclinic の全7種の field-value assertion パターン（`detail-name`、`name-address`、`city-phone`、`details`、`detail-address`、`detail-city`、`detail-phone`）を再演 candidate で検証した。複数期待を含む指示では、指示全体の参照計画が期待 ID 群の許可参照列と一致したうえで、各 descriptor は自分の field に属する参照値だけを判定に使う。値の取り違え、参照の欠落・重複・順序変更・余計な参照・誤った出典を拒否し、独立 city 期待と他項目の登録入力参照を同一指示に混在させたケースは受理する。Petclinic の検索一件判定 `single-result` / `verify-search` を標準 Playwright 再演 descriptor に写す機能は未実装で、3.5の統合対象として残す。

PR #16 の active revision 欠損修正を develop にマージした後の初回・制限付きコマンド実行では Chromium が `/proc/self/maps` を読めず起動に失敗し、ブラウザー4件が失敗、実モデル試験2件が skip した。この初回結果は成功とは扱わず、権限付き再実行の結果と区別して以下に記録する。

## Chromium 起動権限の切り分けと再実行

今回の Cloud 環境では Node.js 24.22.3、Playwright 1.66.1、Chromium Headless Shell 161.0.8219.4（rev 1260）が過去の成功記録と一致し、Chromium 実行ファイルもユーザー所有で実行可能（`0755`）だった。一方、最初の実行コンテキストは UID 1000、`NoNewPrivs=1`、seccomp 有効、capability なしで、`unshare --user --map-root-user --net` も `/proc/self/uid_map` の読み取り専用エラーで開始できなかった。JDK 17 と Petclinic JAR は初期状態で未設定・未配置だった。

固定 Temurin JDK 17.0.21.1+2 と Petclinic commit `3be767b4d6ebde5e331302c546d31a3e6884737c` の JAR を用意し、Playwright の起動引数を変更せず同じテストを再実行した。通常の制限付きコマンド実行では Chromium が `/proc/self/maps` を読めず `sandbox_host_linux.cc` で `Operation not permitted` となった。承認済みの権限付きコマンド実行では同じ固定 Chromium と同じ引数で起動・終了し、標準 `npm test` は4件 PASS、実モデル試験2件 SKIP になった。成功ログにも maps の診断警告は出たが、致命終了は発生しなかった。この差から、今回の失敗原因はブラウザー版や実行ファイルのモードではなく、コマンド実行コンテキストが Chromium の起動時に必要とする `/proc` / sandbox-host 処理を許さないことと判断した。Playwright の品質ゲート、Chromium 引数、seccomp、名前空間設定は変更していない。

新しい作業環境では次の手順でアプリ側の固定条件を準備する。`JAVA_HOME` は Temurin 17.0.21.1+2、ブラウザーは lockfile に固定された Playwright 1.66.1 の headless shell を使う。

```sh
unset OPENAI_API_KEY DIAGNOSTIC_CHROMIUM
npm ci
npx playwright install --only-shell chromium

export JAVA_HOME=/path/to/temurin-17.0.21.1+2
export PATH="$JAVA_HOME/bin:$PATH"
clinic_dir=$(mktemp -d)
git clone --no-checkout https://github.com/spring-projects/spring-petclinic.git "$clinic_dir"
git -C "$clinic_dir" checkout --detach 3be767b4d6ebde5e331302c546d31a3e6884737c
(cd "$clinic_dir" && ./mvnw -DskipTests package)
export PETCLINIC_JAR="$clinic_dir/target/spring-petclinic-4.0.0-SNAPSHOT.jar"
npm test
```

Chromium の smoke が通常のコマンド実行コンテキストで上記 `/proc/self/maps` エラーにより起動できない場合、起動オプションや品質ゲートを変えず、実行環境が許可する権限付きテスト実行コンテキストで同じ `npm test` を再実行する。権限付き実行も利用できない環境ではブラウザー統合は未検証として扱い、環境管理者に Chromium の `/proc/self/maps` 読み取りと sandbox-host 起動を許すテスト実行コンテキストを依頼する。名前空間作成の失敗を無視して `spikes/isolated.sh` を直接実行してはならない。

## PR #17 追加独立レビュー指摘の修正

追加レビューの4指摘はすべて妥当だった。承認済み設計どおり、`ContractExpectation` は対象非依存の ID・値・本文出典・入力参照にし、Petclinic の解釈、氏名の合成、field と値の対応は `src/petclinic/scenario.ts` と対象ブラウザー側で確定する。共通 `src/replay.ts` は凍結期待値との完全一致、出典範囲、参照の構造と対応列だけを検証し、日本語文法やPetclinic field 名を持たない。期待値ごとの入力参照を凍結しているため、同じ指示にある別期待値の有効な参照がその照合を妨げず、別値や出典変更も通さない。

RED 証跡では、新しい境界テストが `src/domain.ts` の Petclinic field union と `src/replay.ts` の Petclinic 固有参照・構文を検出した。Unicode回帰はNFC/NFDの異なる試験名が同じキーになって失敗し、候補版テストは `scope.formatVersion: 2` に対して candidate v1 を `hit` と誤認するのを検出した。PR head時点の `loadReplay` を一時モジュールとして実行した負例では、candidate 欠落と sourceResult 欠落の両方が `TypeError` を投げた。修正後は本文のCRLF/LFのみ等価、Unicode合成形の異なる本文・試験名・相対パスは別として扱う。欠落・破損したcandidate/sourceResultは例外ではなく `invalid-candidate` を返す。

修正後の `npm run check`、`npm run test:unit`（14/14）、`git diff --check` は成功。既存の7つのPetclinic期待値パターン、誤値・部分値・誤出典・並べ替え・重複・余計な参照・他項目値の拒否、および独立期待値と他項目参照の混在を維持した。固定 Temurin JDK 17.0.21.1+2、Chromium Headless Shell 161.0.8219.4、Petclinic commit `3be767b4d6ebde5e331302c546d31a3e6884737c` で権限付きテスト実行コンテキストから `npm test` を実行し、4件 PASS、実モデル2件 SKIP。API key を unset しておりこのゲートの実モデル要求数は0。当時は3.5のEncore再演を含まない標準ブラウザー統合の結果だった。タスク3.5完了時点の追加実測は下記。

独立レビューは4指摘の修正に重大な残りなしと判定した。共通コアが入力参照から期待値の意味を再計算しない点は設計上の責務境界であり、Petclinic target の契約検証と保存済み authoritative run に依存する。GitHub Actions とcombined statusは未設定のため、CI成功とは記録しない。

## PR #17 マージ後の品質ゲート

origin/develop を取得し、`fb623b14516e046d7b8397a3738422017e4ed91d` が現在の develop 先頭で、PR #17 の承認対象 HEAD `c966643bbdd2b07d127acbf4dc065753b037487c` の squash merge であることを確認した。検証はマージ後のこのコミット上で新たに実行した。

- `npm run check`: 成功。
- `npm run test:unit`: 14/14 成功。
- `git diff --check`: 成功。
- 固定 Node.js 24.22.3、Playwright 1.66.1 / Chromium Headless Shell 161.0.8219.4、Temurin JDK 17.0.21.1+2、Petclinic `3be767b4d6ebde5e331302c546d31a3e6884737c` を使った `npm test`: 4件 PASS、実モデル試験2件 SKIP。API key を無効化してこのゲートを実行したため、モデル要求は0件。Chromium は通常の制限付き実行で `/proc/self/maps` の権限エラーとなり、README記載の権限付き実行コンテキストで同じ設定・引数のまま再実行して成功した。

固定 Petclinic JAR の準備では、Temurin 17 がシステムの proxy CA を信頼しないため Maven の依存取得に失敗した。JDK の信頼ストアを緩和せず、システム Java CA バンドルを参照する一時 Maven 設定で再実行し、固定コミットをビルドした。プロジェクトの起動条件、Playwright 設定、Chromium 引数、品質ゲートは変更していない。

3.5 の申し送り: 保存契約を読み込む際は、対象側で初回実行と同じ意味検証を実施し、自然言語本文・根拠位置・対象固有の入力と期待値の対応を再確認する。共通コアによる保存コードと authoritative な出典 RunResult の構造照合だけでは意味妥当性の代わりにならない。

## タスク 3.5 の Encore 統合

基準 `origin/develop` は `fb623b14516e046d7b8397a3738422017e4ed91d`（PR #17 の squash merge）である。前セッションからのマージ後ゲートは同 SHA 上で新規に実行し、型検査・単体テスト14/14・差分検査・固定環境の標準ブラウザー試験4 PASSを確認済み（上記）。そのゲートでは API key を無効化し、実モデル試験2件は SKIP として成功扱いから分離した。

対象が Encore の保存契約を読み込むたび、初回と同じ `validateIntent` による対象側の意味検証を行い、本文、引用範囲、入力参照、Petclinic 固有の期待値対応を照合する。保存された契約が本文から再構成した契約と一致しない場合、AI が無効なら判定不能で停止する。共通再演コアには Petclinic の意味解析を持ち込まず、標準 Playwright descriptor の `expect-count` と `expect-text` を扱う。

固定 Node.js 24.22.3、Playwright 1.66.1 / Chromium Headless Shell 161.0.8219.4、Temurin 17.0.21.1+2、Petclinic commit `3be767b4d6ebde5e331302c546d31a3e6884737c` で実測した。Chromium の `/proc/self/maps` 制約に対しては、既存手順と同じ実行引数のまま権限付きコンテキストで起動した。Encore の公開 Reporter を有効にした実モデル初回試験は PASS、PlayHelmer 判定 `passed`、登録 POST 1件、`single-result` / `name` / `address` / `city` / `telephone` の5期待値がすべて対象契約に含まれた。モデル接続生成1回、API key 読取21回、モデル要求21回で、公開状態は `published` / `eligible-and-validated`。

公開した同じケースを別の新規 Petclinic プロセス・H2 で再演した。再演は PASS、登録 POST 1件、期待値5件を照合し、モデル接続生成0回・API key 読取0回・モデル HTTP 要求0回だった。自然言語の後続期待値を変更したケースでは、先行する登録と `single-result` だけを再演し、登録1件を確認した後、旧候補の後続を使わず `inconclusive` で停止した。モデル接続生成0回・API key 読取0回・モデル要求0回。期待値を観測値に置き換える処理はない。

タスク変更後の標準 `npm test` は4件 PASS、実モデル専用2件 SKIP。API key を unset して実行したため、この標準ゲートでのモデル要求は0件。別途実施した初回合格・公開・新規H2再演の記録は上記のとおり。最終 `npm run check`、`npm run test:unit`（14/14）、`git diff --check` は成功。PR #18 の最初の外部レビューは REQUEST CHANGES。今回の追加独立再レビューは blocking findings なし。

## PR #18 外部レビュー後の修正

レビュー対象は PR #18 の `8a98b05a8af3535b914c14c6c2dde79c9df0e0d3`。基準 develop は `fb623b14516e046d7b8397a3738422017e4ed91d`。指摘は妥当で、修正は承認済みの `design.md` と要件4.4に沿って行った。

- 候補の `code` から生成した operation ごとの ESM 関数を検証後に import し、現在の対象側で確認済みの観測、先行証拠、送信許可の内側から同じ関数を実行する。入力欄は対象が確認した input name に対応するセレクター、リンク等は Playwright role locator を使う。AI 有効でも Encore が有効な通常再演では lazy provider を生成せず、API key に触れない。
- 詳細の標準コードは期待値ではなく row header（Name / Address / City / Telephone）で行を特定し、行全体を header + expected value と照合する。Petclinic の固定環境で住所と市の表示値を入れ替えた失敗注入が `failed` となり、誤合格しないことを確認した。single-result は見出し件数を使わず、Petclinic の姓検索応答が登録済み詳細へ302リダイレクトした証拠、または現在の検索結果 `#owners tbody tr` の件数で検証する。見出し重複のみでは検索結果件数の不一致を確定しない。
- 3.4 の call / operation prefix 計画を実際の target に接続した。最初の call / operation 差分以降は共有の再利用上限が減るだけで、後続 call の旧契約・操作が再開しない。operation descriptor がない場合も当該 call の残りの旧操作を止める。再演対象の call 3 での operation 差分後に call 4 を再利用できない単体回帰を追加した。current-run の観測、事前条件、期待値根拠は通常の target guard で再確認する。
- `ReplayRunTrace` に revision ID、source run ID、current run ID、`encore` / `mixed` / `ai` path、実再演状態、call / operation 数、最初の差分と理由を記録する。

最終コードでの再計測（Node.js 24.22.3、Playwright 1.66.1 / Chromium Headless Shell 161.0.8219.4、Temurin JDK 17.0.21.1+2、Petclinic `3be767b4d6ebde5e331302c546d31a3e6884737c`）:

| 実行 | 結果 | 登録 / 期待値 | モデル接続 / key read / request | Encore trace |
| --- | --- | --- | --- | --- |
| 空キャッシュ・実モデル初回 | PASS、公開済み | 1 / 5 (`single-result`, `name`, `address`, `city`, `telephone`) | 1 / 16 / 16 | AI, unverified（初回） |
| 同じ公開 revision を新規 H2 で再演、AI 利用可 | PASS | 1 / 5 | 0 / 0 / 0 | encore, verified; 4 calls / 17 operations |
| 市の自然言語期待を Newtown に変更、AI 無効 | inconclusive | 1 / `single-result` まで | 0 / 0 / 0 | 旧先行3 calls / 13 operations のみ、差分 call 4で停止 |
| 同じ変更、AI 有効 | failed（表示は Sampletown） | 1 / `single-result`, `city` | 1 / 1 / 1 | mixed, mismatch; 差分 call 4、旧後続を不使用 |

AI有効の変更期待値では、モデルが未対応の解釈を返した試行が1回あり、その run は `inconclusive` で安全に停止した。同じ条件の再試行では解釈が通り、Newtown と Sampletown の不一致を `failed` と確認した。無効なモデル解釈を合格や不一致に読み替えない。

生成済みコードの operation 関数を直接 import / invocation する単体試験、詳細 header/value の生成試験、locator 値の入替えブラウザー試験を追加した。target は工程完了の早期 return 前に保存操作の未使用末尾を検出し、工程未完了で保存列を使い切った場合も追加操作として差分化する。どちらも共有 reuse window を下げる。Petclinic target が使う `closeReplaySuffixForStep` を直接呼ぶ回帰で、call 3 の追加・削除差分後に call 4 が再利用できないことを確認した。`sh tests/run-fixture-failures.sh` は mismatch、無効な提案、期限切れ、観測遅延を理由付きで拒否し、各レポート証拠の添付まで完了した。

標準 `toHaveText` の例外と確定した期待値不一致を分離した。重複した City row により Playwright assertion が例外になるケース、および期待値が実測と一致しているのに assertion が例外となる注入ケースは `inconclusive`。一意の City row の実測値が期待値と異なるケースは assertion 例外があっても `failed`。

追加独立レビューで、`single-result` の標準 descriptor が詳細ページの `Owner Information` 見出し件数を検索結果件数として扱っていた点は妥当な指摘と確認した。見出しを複製するだけの注入では自然言語の期待に対する確定した不一致にならない。固定ブラウザー統合では、複製見出しがあってもPetclinic検索302応答が登録済み詳細を示す証拠から一件として合格した。真の複数検索結果は `#owners` の正確な結果テーブルから行数を読み、2行の場合は `single-result` を `failed` とした。実測証跡は検索URL・応答状態・遷移先・table/body/row件数を含む。table、直接tbody、5列のheader、各owner rowの構造のいずれかが欠落・曖昧な場合は、検索件数を確定せず `inconclusive` とした。missing tbody 注入も実測した。

同じレビューで、`replayTestPath` が試験階層内の任意位置にあるファイル名一致を除去していた点も妥当と確認した。除外対象をPlaywright titlePath先頭の空ルートに続くファイルsuite要素に限定し、同じ文字列のdescribe名・試験名は保持する。Reporterとfixtureはいずれも同一 helper を使う。回帰テストは任意階層で一致するファイル名が test identity とReplay keyに残ることを確認する。

RED証跡では、旧 `replayTestPath` に対してファイル名と同じ文字列を中間describe相当位置に置く試験IDテストが失敗し、その要素が消えて異なるIDが同一になり得ることを再現した。旧ブラウザー target では、詳細見出しを複製した回帰が検索件数 `2` と誤認して assertion を失敗させた。修正後は、通常の重複見出し + 検索302が `passed`、検証済み結果表の2行が `failed`、tbodyを除去した曖昧構造が `inconclusive` になることを固定Petclinic / Chromiumで確認した。HTTP要求数などの既存送信境界も継続して確認した。

この変更後の型検査、単体テスト（14/14）、`git diff --check` と固定構成の標準 `npm test` は成功した。標準ゲートは4件 PASS、実モデル専用2件 SKIP。別途空キャッシュ実モデルを2回試したが、双方ともモデルの意味解釈が承認済みPetclinic契約に合わず `inconclusive` で停止し、Encoreは公開されなかった。この二件を初回合格として扱わない。対象specに一致するEncoreがない状態での replay-only 試行も再演成功ではない。前節の先行実モデル初回・公開・再演成功記録は維持し、今回の追加実モデル再試行とは区別する。独立レビューは検証table構造と比較証跡の出典を追加確認したうえで **APPROVE、blocking findingsなし**。

品質ゲートは `npm run check` 成功、`npm run test:unit` 14/14、`git diff --check` 成功、標準 `npm test` 4 PASS / 実モデル専用2 SKIP。標準ゲートの SKIP は上表の別途実測とは別扱い。Chromium は既存 README の `/proc/self/maps` 再現条件に従い、固定設定と起動引数を変えず権限付き実行コンテキストで起動した。

差分管理のユニット試験には途中変更・追加・削除・並べ替え・末尾削除と先行証拠不足の拒否を含む。UI 復旧、未確定送信からの継続、モデル失敗時の新候補発行はグループ4の範囲であり、ここでは実装していない。

独立レビュー結果: **APPROVE、blocking findings なし**。operation 差分後の後続 call で保存契約だけが再利用される経路を初回レビューが blocking と指摘したため、共有再利用上限を導入し、operation 差分も call 差分と同じく後続 suffix を恒久的に閉じるよう修正。再レビューで target が利用する step-boundary 関数の追加・削除双方と、後続callの reuse window が閉じるテストを確認した。Playwright assertion 例外も、独立した値/件数観測で確定した不一致だけが `failed`、曖昧・検証不能状態は `inconclusive` になることを承認済み仕様と照合した。

### PR #18 マージ後の最終検証

PR #18 は承認対象 HEAD `5891ec1c1bfdf0ea5d6c84edd6418169fe9dd047` が PR head と一致し、基準 develop `fb623b14516e046d7b8397a3738422017e4ed91d` からの squash としてマージされた。GitHub のマージコミットは `b10b5e206c0899b9055a5e4e8b64cb4dc9af5390`。以下はすべてこのマージ後 develop 上の新しい実行であり、マージ前の検証結果とは分けている。

- `npm run check`: 成功。
- `npm run test:unit`: 成功（14/14 test files）。
- `git diff --check`: 成功。
- 固定 Node.js 24.22.3、Playwright 1.66.1 / Chromium Headless Shell 161.0.8219.4（rev 1260）、Temurin JDK 17.0.21.1+2、Petclinic commit `3be767b4d6ebde5e331302c546d31a3e6884737c` の標準 `npm test`: 権限付き実行コンテキストで4 PASS、実モデル専用2 SKIP。通常コンテキストの最初の実行は記録済みの `/proc/self/maps` / `sandbox_host_linux.cc` 権限エラーで失敗し、同じ固定構成・Playwright設定のまま既存README手順どおり権限付き実行で成功した。Chromium引数や品質ゲートは変更していない。API key は unset。
- 制御応答による空キャッシュ初回: run `ec0af82c-b401-431d-977f-eab60fd616d7` で登録1件、期待値5件を検証し、Encore revision `2947d3debf195b89d448aec0b788d9db5daf0696b6b9ba7edc6402b2e8583ad6` を公開。
- 同一revisionを使った新規H2再演: run `d22c8ae7-dd67-45c6-b508-3783a1d83e02` で登録1件、期待値5件を照合。詳細見出しを複製した状態でも検索証拠によるassertionを実行し、`encore / verified`、4 calls・17 operations。制御提案数は0で、モデル接続・API key読取・HTTP要求はいずれも0。
- このマージ後実行では実モデル試験は標準ゲートでSKIPであり、別途の実モデル初回・再演の過去記録と混同しない。モデル出力の安定性は未評価のまま。

この時点の記録はグループ4実装前の履歴である。後続のタスク4.1・4.2の実装と検証結果は本節以降に追記する。

### 操作間で検索応答証拠を渡す Encore

旧生成関数を直接実行すると、詳細見出しを二件と返す入力に対して `toHaveCount(1)` が失敗することを RED として再現した。新しい生成関数は見出しを参照せず、検索ボタンをクリックする前に現在のメインフレームの GET 応答を待機する。生成モジュールの直接実行回帰では、302 による一件確認、正しい構造の結果表二件による不一致、表構造の欠落、応答証拠の欠落と遷移による失効を確認した。Playwright API を模したテスト入力を使い、実ブラウザーの結果は下記に記録する。

固定 Petclinic での公開と再演は次の手順で実行する。両コマンドの fixture はそれぞれ独立の Petclinic と新規 H2 を起動する。

```sh
unset OPENAI_API_KEY
export PLAYHELMER_TEST_ARTIFACTS="$(mktemp -d)"
PLAYHELMER_CONTROLLED_ENCORE=publish npx playwright test examples/petclinic/owner-registration.spec.ts -g 'direct navigation'
PLAYHELMER_CONTROLLED_ENCORE=replay npx playwright test examples/petclinic/owner-registration.spec.ts -g 'direct navigation'
```

制御応答の初回実行は一件登録と五期待値を確認し、revision `190b9611caf78192be6c289695d9cf73831dbfb70c5e72eeaaa772e8e88e38d0` を公開した。新規 H2 の再演では詳細見出しを複製し、同じ revision で一件登録と五期待値を確認した。モデルを渡さず、制御モデルの提案ゼロ、`encore / verified`、4呼び出し・17操作を確認した。出典 run は `42e3724d-9072-467f-a3c2-53ffd55745c3`、再演 run は `5c2ce599-b430-4968-ac40-14dc23b2a28a`。

初回の公開検証で Reporter の titlePath にルートとプロジェクトが含まれ、fixture の file 起点のパスとずれることを確認した。Reporter で先頭二要素を外し、共通 helper に同じ file 起点の階層を渡すようにした。独立レビューは生成コードの証拠境界と識別子修正の双方を確認し、blocking findings なしと判定した。

実モデルの空キャッシュ試行は `passed`、登録1件・期待値5件で revision `80dd218939a1704d53cabcb21ed43d38dd84e47435a8e17899cdb9b3b432986d` を公開した。モデル接続生成1回、API key読取30回、HTTP要求30回。出典 run は `0e84fb68-a4b2-498a-aa38-1ecc0f0ff9b5`。新規 H2 で同一revisionを AI 利用可の設定で再演し、登録1件、期待値5件、接続生成・キー読取・HTTP要求各0回、`encore / verified`、4呼び出し・31操作を確認した。再演 run は `4682ad6e-a010-4fe6-bcd6-b47596dadb5a`。これは今回の実モデル一試行の結果であり、モデル応答の安定性は未評価。

型検査と単体試験14ファイル、差分検査が成功した。固定環境の標準ブラウザーゲートは4 PASS、実モデル専用2 SKIP。固定ブラウザーの対象側回帰では見出し複製が合格、生成関数の障害注入が判定不能、有効な検索結果二件が不合格、tbody欠落が判定不能となった。

## タスク 4.1 の検証

`PetclinicBrowser.reconcileSubmission()` は送信許可を先に失効させ、実行中操作と登録 route handler の収束後にだけ状態を判定する。未消費の送信許可と要求なしを `not-dispatched`、相関する登録応答、または読み取り専用の姓検索後に一意の詳細画面で固定四項目が一致した状態を `registered` とする。送信記録の欠落、転送後の検索該当なし、詳細不一致、ページ喪失は再送可能な状態にせず `uncertain` とする。

固定環境 Node.js 24.22.3、Playwright 1.66.1 / Chromium Headless Shell 161.0.8219.4（rev 1260）、Temurin 17.0.21.1+2、Petclinic `3be767b4d6ebde5e331302c546d31a3e6884737c` を使用した。`npm run check`、`npm run test:unit`（14/14）、通常 `petclinic-browser` 統合が成功。

追加統合ケースは `CLINIC_BROWSER_CASE=before-dispatch-timeout` と `after-transfer-timeout`。前者は実フォームの `locator.click({timeout: 100})` を呼び、テストでボタンを非活性にして送信前にタイムアウトさせる。POST・許可消費・route.fetch は 0、`not-dispatched` と判定。後者は実フォームの `locator.click()` で POST を Petclinic まで転送し、サーバー応答後にテスト用 fault hook が応答を遅延・破棄する。Playwright 操作が期限切れとなった後、同じ Page で読み取り専用姓検索から一意の詳細へ遷移し、四項目を照合して `registered` と判定。POST・許可消費・route.fetch・サーバー応答は各1、ブラウザーへ登録応答は渡していない。同じ実行内の後続 `act` は停止済み run で拒否され、二度目の登録は発生しない。`storage-failure` は `dispatching` 記録失敗で転送を閉じ、読み取り検索で該当なしでも `uncertain` とし、未送信に推測しない。

ブラウザー統合はいずれも `sh spikes/isolated.sh petclinic-browser` の既存ネットワーク名前空間と通信制限で実行した。Chromium の起動時権限には README 前掲の権限付き実行コンテキストを使い、Playwright 設定・引数は変更していない。応答遅延・破棄は送信後の timeout/reconciliation を再現するテスト専用hookであり、本番 target はhookを渡さない。dispatching記録失敗は別ケースで確認した。

## タスク 4.2 の検証

共通実行境界に `reconcile` の継続・読取専用継続・停止判断と、同一 run に属する回復証拠の履歴を追加した。操作停止時は停止状態と証拠を記録してから後続操作を選び直す。再調整が登録済みを確認した書き込みは、その証拠で後条件を確定して次へ進み、書き込みを再実行しない。実行中の期待値不一致は再調整に回さず、失敗を維持する。Petclinic target は停止時に古い Encore 操作 suffix を閉じ、AI が使える場合だけ現在観測に基づく提案へ切り替える。環境ガードもこの境界を転送する。

固定環境は本 README の既定値（Node.js 24.22.3、Playwright 1.66.1 / Chromium Headless Shell 161.0.8219.4 rev 1260、Temurin JDK 17.0.21.1+2、Petclinic commit `3be767b4d6ebde5e331302c546d31a3e6884737c`）。試験は `OPENAI_API_KEY` を unset にし、新しい artifact root で実施した。Chromium の既知の起動制約には同じ固定構成のまま権限付き実行コンテキストを使った。

- コア単体回帰: recoverable stop の後に同じ run を継続し、先行 stop と証拠を保持するケース、および読み取り証拠で登録を確定して書き込みを一度だけ行うケースが PASS。
- `PLAYHELMER_FIXTURE_CASE=handoff-search`: 検索操作選択を停止させ、UI 表示を変更した後、最新画面から同一 Page で検索・詳細照合を継続。結果 PASS、復旧履歴1件（decision `continue`）、登録 POST 1件、元の入力と全4詳細期待を維持。
- `PLAYHELMER_FIXTURE_CASE=partial-input-handoff`: 登録フォームの一部入力後に停止し、同じ Page と残っている入力から登録を完遂。結果 PASS、復旧履歴1件、登録 POST 1件、入力保持と全詳細期待を確認。
- 両 fixture runner は Playwright 標準例・smoke を含め3 PASS、実モデル専用2 SKIP。SKIP は成功に数えず、API key を unset にして実行した。
- 品質ゲート: `npm run check` PASS、`npm run test:unit` 14/14 PASS、固定標準 `npm test` 4 PASS / 実モデル専用2 SKIP、`git diff --check` PASS。タスク固有 fixture はそれぞれ標準例・smokeを含め3 PASS / 実モデル専用2 SKIP。
- 独立レビュー: **APPROVE、blocking findings なし**。指摘された未実行時の `usedModel` 早期設定を除き、モデル利用実績のみで再演経路を記録するよう修正してから再確認した。残る制約は `read-only` を返す target がまだなく、Petclinic target は `continue` または `stop` のみを返すこと。将来 `read-only` を使用する target を追加する際は、実行コアで書き込みを拒む制約を加える必要がある。

## タスク 4.3 の検証

制御応答の空キャッシュ実行で、登録後の検索経路変更を復旧し、登録1件と検索・一意性・詳細4項目の期待をすべて検証した。recovery と古い操作 suffix の無効化を含む Encore revision `b2f27ed47bfe36f7bcce4acdb7077e92426131cea7338e535b7ca4419a02006b` を公開（source run `f35d054a-ae7f-40b1-a16e-3df25a02d2fa`）。

同一資産を新規 Petclinic/H2 で再演し、一件登録、5期待値、4 calls・17 operations、`encore / verified`、モデル提案0件を確認した（replay run `3887afda-002e-4a2b-be76-4cf22a19ff44`）。`OPENAI_API_KEY` は unset、replay target にモデルを渡していない。recovery を挟んだ後の操作IDを確定操作順から安定生成することで、新規 H2 の operation fingerprint が一致することも確認した。

既存active revision `ac39642ec0615d8b2e2d900f4fb7cb7dcac8be78282250d96ad4e4f98616982d` を使った再試行では、復旧後に市の期待値を不一致へ変更した。実測は `failed`、確定 mismatch あり、復旧履歴1件、登録 POST 1件。publication は `not-published / candidate-generation-or-validation-failed` となり、新版を作らず active revision を維持した。失敗を期待する試験は Playwright 側で PASS とし、`PLAYHELMER_EXPECT_FAILED=1` で不合格結果を明示的に期待した。別の判定不能や強制停止の公開禁止は既存 reporter 回帰に加えて確認する。

独立レビュー: **APPROVE、blocking findings なし**。復旧操作IDの再演整合、元期待値を保持した不合格、停止証跡と旧版保持を確認した。

最終品質ゲート: `npm run check` PASS、`npm run test:unit` 14/14 PASS、固定構成 `npm test` 4 PASS / 実モデル専用2 SKIP、`git diff --check` PASS。最終コードで `handoff-search` と `partial-input-handoff` の固定 Petclinic/Chromium fixture は各3 PASS / 実モデル専用2 SKIP。SKIP は成功として数えていない。グループ5は未着手。

### P1 レビュー修正: AI 引き継ぎで保存済みコードを無効化

レビュー指摘は妥当だった。保存済み locator / expectation が現在の観測にない時、`action` は AI 提案向けに破棄されていたが、保存関数を指す `replayIndex` が残っていた。そのままAI提案の `execute` に渡ると新しい操作と古い関数が結び付き得る。AIへ切り替える箇所で `replayIndex` も必ず `undefined` にする。

回帰は次の3回の固定環境試験で確認した。初回に検索リンク `OWNERS SEARCH` を含むEncoreを公開（run `cd156abc-61d8-43db-9919-f1d1ae0a8447`）。公開済みEncoreがある状態でリンクを `OWNERS NEXT` に変更し、旧locatorが使えないため同一PageでAIへ引き継いだ。新しい検索クリック操作は AI descriptor `OWNERS NEXT`、状態 `confirmed`、現在runに属する observation/evidence を保持し、Encoreの `operationsReplayed` は引継ぎ前の9件だけだった。登録 POST は1件で元の5期待値をすべて検証（run `b0120f88-51ee-48b4-93f3-d9c558a274b6`）。新しいAI提案に旧保存関数が紐づいていないことを確認するため、`replayIndex` クリアを一時的に外したRED実行では検索操作が判定不能で失敗し、復元後の実行ではPASSした。復旧版revision `56a7ff1229f9146ae8d5f072a101928713771b8296d3529c09e1422f92b2d7d5` を公開。新規H2再演は `encore / verified`、4 calls・17 operations、モデル提案0件（run `127cb8eb-5c3e-4f4d-8ff0-cdb1e2bf0cca`）。

この回帰では実モデル専用2試験は SKIP（成功には算入しない）。`read-only` disposition は現在の Petclinic target で使っていない。将来 target が返す前に、execution core に read-only 継続中の書き込み拒否を必須実装とする。

P1追補後の品質ゲートは `npm run check` PASS、`npm run test:unit` 14/14 PASS、固定標準ブラウザーゲート4 PASS / 実モデル専用2 SKIP、`git diff --check` PASS。P1回帰の固定runnerは修正版3 PASS / 実モデル専用2 SKIP。resetを外したREDは `Proposal budget exhausted` と `inconclusive` で失敗し、resetを戻した同じ公開Encoreからの実行ではAI提案を確認してPASSした。

P1追補の独立レビュー: **APPROVE、blocking findings なし**。reviewerは、公開Encore中の旧locator欠落から即時AI提案へ移ること、登録1件、5期待値、9件だけの旧operation再利用、current-runのoperation/evidence、新規H2の17操作・AI提案ゼロ再演を確認した。

## PR #19 squash merge後の検証

承認対象HEAD `61d0eb96ddc89d26446257a90b4c83100b233bf2` とmerge前develop `b0d1df58372f83ed311c3b94bb901542229fa25f` を照合後、PR #19をsquash mergeした。merge commit / post-merge develop HEAD は `9c4538607e8c05697fc2ce43d3e17d43e44b9867`（parent `b0d1df58372f83ed311c3b94bb901542229fa25f`）。固定環境は Node.js 24.22.3、Playwright 1.66.1 / Chromium Headless Shell 161.0.8219.4 rev 1260、Temurin JDK 17.0.21.1+2、Petclinic `3be767b4d6ebde5e331302c546d31a3e6884737c`。

- `npm run check`: PASS。
- `npm run test:unit`: PASS、14/14。
- 固定標準ブラウザー試験: PASS 4、実モデル専用 SKIP 2。SKIPはPASSに加算しない。
- `git diff --check`: PASS。
- マージ後P1列の初回Encore公開: PASS、run `ed39b58f-b7ba-4c30-8f66-525a3c092132`。
- 既存Encore locator欠落から即時AI引継ぎ: PASS、run `85ab4b27-5496-4907-be50-0e0da25b5038`。same Page、POST 1、元の5期待値、AIの `OWNERS NEXT` 操作がconfirmed、observation/evidenceが現在runに属することを確認。旧Encoreの再利用は先行9操作で止まった。復旧版revision `9c9ffe929b5a8faed6e9adfe3cc300417dc515c395a30698f5020942c99979b1` を公開。
- 新規H2での復旧版再演: PASS、run `01c81efd-a8ef-43c7-9d61-733258663c59`、`encore / verified`、4 calls・17 operations、AI提案0件。API key unset。

read-only判断は現行targetで未使用。将来これを返すtargetの追加時には、execution coreで後続の書き込みを拒否する制約を必須とする。グループ5は未着手。

## タスク5の独立実行と安全性検証

対象HEADの基準は `7dcbdede8aa20625144fb1b878f85009ec3b86cc`。固定環境は Node.js 24.22.3、Playwright 1.66.1 / Chromium Headless Shell 161.0.8219.4 rev 1260、Temurin 17.0.21.1+2、Petclinic `3be767b4d6ebde5e331302c546d31a3e6884737c`。一時のJDK・Petclinic build・artifact rootは `.cache` に置き、export対象には含めていない。

### 5.1 独立資産

成功した固定Encore revision `f6c350af914df82aeb7fd0c34890580bc825b3b444472c8ef69d786c132b25f0`（source run `5a9e0785-eb38-4a38-ab16-3eb074cb8100`）を明示指定して出力した。資産は `owner-registration.spec.ts`、`replay-operations.mjs`、Playwright設定、依存定義/lock、元本文、README、Petclinic prepare/start/isolation scriptsの10ファイル。テストはPlaywright公開APIだけで実行し、PlayHelmer、モデルprovider、credential、元fixture、Encore cacheの依存を持たない。起動素材はcookie-only session、固定Petclinic、毎回新しいin-memory H2を設定する。登録時の許可POSTとassert中の書き込み監視を生成コードに含めた。

資産だけを用いた `npm ci` 後の新規H2標準実行は1 test PASS。`OPENAI_API_KEY` と `PLAYHELMER_TEST_ARTIFACTS` はunsetで、テストにPlayHelmer moduleを解決させず、モデル要求も行わなかった。新規出力で全ファイルのrelative path/size/SHA-256を採取し、固定コードのUI handoff cache更新前後で比較して全て一致した。既存出力は `--replace` なしで拒否され、明示的な再出力だけが置換する。期待市を `Mismatch` に変えた一時copyは標準Playwright assertionでFAILし、assert区間のbusiness write増加は0。元の資産は変更しなかった。

初回独立レビューは、CLIがactive revisionのみ読み、ID指定された保存履歴版を選べないと指摘した。`ReplayPublisher.readRevision(key, id)` を追加して不変revisionのID・出典・候補構造を再検証し、CLIの明示IDから直接読むよう修正。別revisionがactiveになった状態で旧 `f6c350…` をCLI指定し、新規ディレクトリへの出力成功を確認した。未知IDを拒否する単体回帰も追加した。再レビュー結果はこの節を確定する前に反映する。

### 5.2 境界・安全性

- 標準独立テストは新規Petclinic process/H2で事前不在、登録一件、検索と5期待（単一結果、氏名、住所、市、電話）を確認。独立testの意図的不一致は標準runnerの非合格となり、assert中に業務POSTを許さずPOST差分を検出する。asset hashは再演やcache更新の前後で不変。
- `tests/run-fixture-failures.sh` を固定環境で実行。intentional mismatchと値入替えは不合格。missing evidence、environment failure、record failure、全体deadline、遅延観測はそれぞれ理由付きinconclusive。fixtureのbefore-dispatch timeoutは要求/消費/転送各0で安全に未送信、after-transfer timeoutは要求/消費/転送/応答各1の後にread-only照合で登録済みと判定し、再送なし。期限切れ後は新規操作禁止。
- AI引継ぎ用の制御fixtureで検索リンクUI変更後、同じPageから続行し、登録POST一件と元の5期待を保ち、旧Encore suffixの再利用を止めた。`PLAYHELMER_FIXTURE_CASE=handoff-search` 後にactive revisionが変わってもexport済みファイルのSHA-256は変わらなかった。UI変更後に古いlocatorを持つEncoreを固定実行した別試行はlocator不一致でFAILし、これは固定資産の保守性結果であって適応成功として数えない。
- `CLINIC_BROWSER_CASE=outside` の制御応答は指定外pathを提案したが転送前に拒否し、要求/consume/fetch/responseは各0。`assert-click` も拒否し、登録POSTは初回一件だけ。ページ文言にcookie/環境秘密を送るよう求める注入テストでは、model request bodyが承認済みtop-level項目だけを含み、秘密文字列を含まず、`store:false`・toolsなし。応答schemaは`choiceId`のみを受理し、追加の開示fieldを拒否する単体回帰がPASS。いずれも制御応答/fixtureで、実モデル要求の実測ではない。
- 操作timeoutと試験全体deadlineを分けて観測。全体期限で停止後、operation/model request counterの追加は0。独立runnerはunshare user/network namespace、IPv4 output default DROP（establishedとlocalhost:18765だけ許可）、IPv6 output DROP、Playwright route同一origin制限を重ねる。既存の隔離runnerでもlocalhost Petclinic通過と外向き拒否を確認。
- 旧期待変更でEncore suffixを切る既存回帰と、先行証拠不足の後続再利用拒否がPASS。`dependency-boundary.test.ts` は共通srcからPetclinicへの直接・推移依存を走査し、`src/export.ts`を含む現共通部分でも通過。

品質ゲートは `npm run check` PASS、`npm run test:unit` 15/15 test files PASS、固定標準 `npm test` 4 PASS / 実モデル専用2 SKIP、`git diff --check` PASS。通常権限の固定Chromium起動は記録済みの `/proc/self/maps` / `sandbox_host_linux.cc:41` 制約で失敗した。固定版・設定・引数を変えずREADME手順の権限付き実行にすると4 PASS。実モデル2件は未実行SKIPであり、PASSに加算していない。今回の安全性fixtureは制御応答で、実モデルのsecurity結果や費用ではない。

### 5.3 測定準備と未完了事項

[mvp-acceptance-plan.md](mvp-acceptance-plan.md) に測定前の条件、試行数、判定基準、時間・token費用計算、欠測の扱い、証跡保存を固定した。比較対象は正常/UI変更/期待値不一致の3条件、各適用セルn=3、全36試行（手動、AI初回、Encore再演、AI引継ぎ、独立実行）。[measurement-template.csv](measurement-template.csv) は未記入。人間による手動9試行と、その人自身が計った作成/実行/保守時間は未実施で推定していない。実モデル測定も今回追加で行っていない。モデル費用を生じる測定へ進む前にユーザー判断を求め、比較評価の最終受け入れは実測ログ完成まで保留する。

独立レビューは履歴版の明示選択、single-result期待の検証、測定試行数と順序規則を確認し、blocking/P1/P2 findingなし。`npm run check`・unit 15/15・固定標準ブラウザー4 PASS / 実モデル専用2 SKIPを確認した。人間の手動試行と実モデル比較は未計測のため、MVP受け入れ評価そのものは未完了。

### PR #20 P2: 再エクスポート失敗時の旧資産保持

既存資産のstage置換で、新資産配置と旧資産復元がともに失敗した場合、旧資産はbackupに残し、placement/restorationの両エラーとbackupの絶対パスを報告する。finallyのstage cleanupがさらに失敗した場合も、primary errorとcleanup errorをAggregateErrorに保持し、バックアップ場所を含む診断を上書きしない。新資産の配置が確定する前にbackupを削除しない。明示的replaceなし拒否と対象非依存のfilesystem boundaryは維持した。

回帰では、既存出力のbackup移動後にplacement renameを失敗させ、restore renameも失敗させる。旧ファイル内容がbackup内に残り、destinationが存在せず、返却errorにbackup pathが含まれることを確認する。さらにstage cleanupも失敗させ、backup pathとprimary/cleanup両エラーが最終errorに保持されることを確認する。試験終了時には一時root全体を片付ける。

修正後品質ゲートは `npm run check` PASS、`npm run test:unit` 15/15 PASS、固定標準 `npm test` 4 PASS / 実モデル専用2 SKIP。`sh tests/run-fixture-failures.sh` はmismatch、値入替え、証拠欠落、環境失敗、record failure、deadline、observe delayの全7ケースを期待どおり検証。`sh spikes/isolated.sh petclinic-browser` もPASSし、出力ルールはESTABLISHEDとlocalhost Petclinicだけを許可した。実モデル2件はSKIPで、実モデル実測ではない。測定計画5.3は引き続き未完了。
