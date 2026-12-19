# 実行基盤の先行検証

基準は develop の d3ced733667148c2a5a1b3aafe7f1c50b877d288（PR #4）。要件、設計、タスクの approved はすべて true。ready_for_implementation は false のまま、個別承認された 1.1〜1.6 を対象にした。以下は製品の動作保証や MVP 全体の受け入れ結果には使えない。

## 1.1　実行基盤（固定ブラウザー未確認）

Node.js 24.22.3 でリポジトリ直下から実行する。

```sh
npm ci
npm run check
npx playwright install --only-shell chromium
npm test -- smoke
```

TypeScript 5.9.3 strict の型検査は成功。Playwright Test 1.66.1 は単一インスタンスを利用する。標準出力先は test-results/、今後の記録と Encore の保存先は .playhelmer/runs/ と .playhelmer/replay/ に分ける。永続化は今回の対象外。

公式 CDN で HTTP 403 が発生し、対応する Chromium Headless Shell 161.0.8219.4（rev 1260）がなく標準起動は失敗。以下の参考実験だけ Debian Chromium 156.0.8078.79 を明示指定した。スモークと 1.6 の計 2 件が成功した。固定版の検証では診断用設定と DIAGNOSTIC_CHROMIUM を使わない。

```sh
npm test -- -c spikes/diagnostic.config.ts
```

## 1.2　Petclinic と H2（確認済み）

JDK 17 の JAVA_HOME を設定し、空の作業先で公式ソースを取得する。JAR は試験前にビルドする。プロキシが必要な環境では Maven の settings.xml に設定する。

```sh
export PATH="$JAVA_HOME/bin:$PATH"
clinic_dir=$(mktemp -d)
git clone --no-checkout https://github.com/spring-projects/spring-petclinic.git "$clinic_dir"
git -C "$clinic_dir" checkout --detach 3be767b4d6ebde5e331302c546d31a3e6884737c
(cd "$clinic_dir" && ./mvnw -DskipTests package)
export PETCLINIC_JAR="$clinic_dir/target/spring-petclinic-4.0.0-SNAPSHOT.jar"
node --test spikes/reset.node.ts
```

OpenJDK 17.0.19、Wrapper の Maven 3.10.2 で BUILD SUCCESS。英語、127.0.0.1:18765、jdbc:h2:mem:spike を使用。起動予算 90 秒。1 ms の期限切れと起動中の同一ポートへの二重起動拒否（EADDRINUSE）を確認した。起動ログと検索フォームを確認後、姓 Helmerwick の検索で「has not been found」、登録後に /owners/11 へ 302、同じポートでの再起動後に再び不在となった。ID は実測値であり固定しない。期限切れを含む 3 子プロセスの close を確認した。試験は HTTP で画面の HTML を検査する。ブラウザーでの全工程と親の強制終了時の回収は未検証。

## 1.3　fixture と reporter（参考測定）

```sh
npm test -- -c spikes/order.config.ts
```

参考測定ではコマンドの先頭に DIAGNOSTIC_CHROMIUM=/usr/bin/chromium を付けた。失敗を意図的に発生させるため終了コードは 1。テスト本体の Page、既存 fixture の Page、agent に渡す Page の参照一致を検査した。下表は同じ実行の各添付と onTestEnd の抜粋。run ID は先頭 8 桁のみ示す。

| 試行 | run ID | agent 添付 | 外側 fixture 経過 ms | onTestEnd | result.duration ms |
|---|---|---|---:|---|---:|
| 成功 | ba78697b | passed | 16059 | passed | 2673 |
| 後続 teardown 失敗 | 8bcf76dd | passed | 109 | failed | 732 |
| 実行中 skip | 67f837d4 | skipped | 140 | skipped | 830 |
| 本体期限超過 | 74ff0b95 | timedOut | 14618 | timedOut | 15206 |

agent の添付、外側 fixture の添付、onTestEnd、全件後の onEnd の順。成功例の外側 setup は独立した 90 秒枠で 16 秒待っても本体 15 秒枠を消費しなかった。後続失敗を確定できるのは reporter 側。別途 1 秒枠で page の準備中に期限切れになると agent 添付なし。固定 Chromium と本番想定の 240 秒枠での計測は未実施。

## 1.4　通信と登録（環境側の隔離に失敗）

1.2 と同じ環境で、管理下の空きポート 18765 と 18766 を使う。実データ、認証情報は使わない。参考測定では DIAGNOSTIC_CHROMIUM=/usr/bin/chromium を指定した。

```sh
node spikes/network.ts
COOKIE_ONLY=1 node spikes/network.ts
```

既定の登録応答は 302 で詳細パスにセッション用パラメーターが付いた。数値 ID だけを許す検査で応答を遮断し、ブラウザー側は 2 件とも失敗したが、姓検索で登録を確認した。登録の再送は危険。比較用に起動オプションでセッション追跡を Cookie 限定にした。アプリのソースと承認済み設計は変更していない。導入例と独立出力での設定採用は未決定。

比較実験では Service Worker 登録を試してスクリプト要求と登録数はともに 0。別ポートへの直接要求と、検査に注入した別ポートの Location を各 1 回拒否し、ガード中の確認先到達は 0 件。実フォームの submit を試験用に fetch に置き換え、二度のクリックを独立した要求にした。許可消費と dispatching のファイル書き出し後に route.fetch を 1 回呼び、もう一方を転送前に停止した。リダイレクト追従と再試行は 0。302 受信後にブラウザーへの応答を約 600 ms 保留し、両要求の終了と姓検索を確認した。時刻付きの記録は test-network-*/events。dispatching だけではサーバー到達を証明できない。

ガード解除後に Petclinic の検索画面へ直接到達し、確認先 127.0.0.1:18766 へ 1 件届き、隔離の検査は失敗した。Cloud 全体の外部通信制限ではローカルのポートを分離できない。専用の送信先制限下での再実行、固定ブラウザー、通常のフォーム遷移での二重発火と実サーバー発の外部リダイレクトは未確認。

## 1.5　モデル接続（実 API 未確認）

```sh
node spikes/model.node.ts
node spikes/model.ts --live
```

後者のみ Node.js に OPENAI_API_KEY を設定し、https://api.openai.com/v1/responses への通信を許可した環境で実行する。実行すると課金対象になり得る。gpt-5-mini-2025-08-07、store 無効、strict な JSON Schema で、架空の姓と引用、入力操作とラベルを別々に要求する。各 20 秒上限。tokens は入力、出力、合計の順。

ローカル代替応答の 4 テストが成功。2 形式、認証、レート制限、10 ms の中断、拒否、未完了、不正 JSON、使用量欠落を確認。実接続はキー未設定で送信前に停止し、環境の許可先にも API がない。利用権、実応答、実トークン数、実通信中の期限切れは未確認。代替応答からモデル性能は評価できない。

## 1.6　メモリー上の ESM（参考測定）

```sh
npm test -- esm
```

1.1 の診断用設定で Node.js 24.22.3 から外部 import のない固定ソースを data URL で動的に読み込んだ。page、expect、操作別の timeout を渡し、姓の入力と照合が成功。対象を取り除いた同じ操作で 100 ms の Timeout を検出した。呼び出しから例外までの実測は約 167 ms。固定版 Chromium での再確認が必要。任意の生成コードの安全性やキャッシュ検証はこの実験の対象外。
