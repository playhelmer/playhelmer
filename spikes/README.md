# 実行基盤の先行検証

基準は develop の d3ced733667148c2a5a1b3aafe7f1c50b877d288（PR #4）。要件、設計、タスクの approved はすべて true。ready_for_implementation は false のまま、個別承認された 1.1〜1.6 を対象にした。以下は製品の動作保証や MVP 全体の受け入れ結果には使えない。

## 1.1　実行基盤（確認済み）

Node.js 24.22.3 でリポジトリ直下から実行する。API キーを設定した 1.5 用とは別のシェルを使う。

```sh
unset OPENAI_API_KEY DIAGNOSTIC_CHROMIUM
npm ci
npm run check
npx playwright install --only-shell chromium
npm test -- smoke
```

TypeScript 5.9.3 strict の型検査は成功。Playwright Test 1.66.1 は単一インスタンスを利用する。標準出力先は test-results/、今後の記録と Encore の保存先は .playhelmer/runs/ と .playhelmer/replay/ に分ける。永続化は今回の対象外。

通信許可変更後、公式 CDN から Chromium Headless Shell 161.0.8219.4（rev 1260）を取得した。標準設定で npm test を実行し、スモークと 1.6 の 2 件が成功した。先行調査に使用した Debian Chromium 156 の診断用設定は今回の判定から除外した。API キーは 1.5 の実接続プロセスだけに渡す。ブラウザー試験用のシェルでは unset OPENAI_API_KEY を実行する。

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

## 1.3　fixture と reporter（確認済み）

```sh
npm test -- -c spikes/order.config.ts
```

失敗を意図的に発生させるため終了コードは 1。テスト本体の Page、既存 fixture の Page、agent に渡す Page の参照一致を検査した。下表は同じ実行の各添付と onTestEnd の抜粋。run ID は先頭 8 桁のみ示す。

| 試行 | run ID | agent 添付 | 外側 fixture 経過 ms | onTestEnd | result.duration ms |
|---|---|---|---:|---|---:|
| 成功 | 5e774308 | passed | 16036 | passed | 329 |
| 後続 teardown 失敗 | d85cbdac | passed | 107 | failed | 203 |
| 実行中 skip | b93f6dce | skipped | 123 | skipped | 337 |
| 本体期限超過 | 393839ad | timedOut | 15007 | timedOut | 15093 |

agent の添付、外側 fixture の添付、onTestEnd、全件後の onEnd の順。成功例の外側 setup は独立した 90 秒枠で 16 秒待っても本体 15 秒枠を消費しなかった。後続失敗を確定できるのは reporter 側。別途 1 秒枠で page の準備中に期限切れになると agent 添付なし。本番想定の 240 秒枠での計測は未実施。

## 1.4　通信と登録（隔離下で確認済み）

1.2 と同じ JAR と JDK を使用する。Linux の user・network 名前空間、iproute2、iptables、ip6tables-nft、util-linux が必要。セットアップに失敗した場合は中止する。シェルから直接 network.ts を起動すると隔離されない。

```sh
sh spikes/isolated.sh
# 比較用。既定のセッション追跡では Location の検査で停止する
COOKIE_ONLY=0 sh spikes/isolated.sh
```

一時名前空間にループバックのみを用意し、IPv6 の出力を破棄する。IPv4 は確立済み通信と 127.0.0.1:18765 への TCP のみ許可する。権限を落として Node.js、Petclinic、Chromium を実行する。モデル接続はこの試験環境の外で 1.5 の Node.js プロセスからのみ行う。

既定の登録応答は 302 で詳細パスにセッション用パラメーターが付いた。数値 ID だけを許す検査で応答を遮断し、ブラウザー側は 2 件とも失敗したが、姓検索で登録を確認した。登録の再送は危険。比較用に起動オプションでセッション追跡を Cookie 限定にした。アプリのソースと承認済み設計は変更していない。先行検証時点では導入例と独立出力への採用を保留した。その後の決定は [決定 002](../DECISIONS.md#002--petclinic-試験環境のセッション追跡) を参照。

比較実験では Service Worker 登録を試してスクリプト要求と登録数はともに 0。別ポートへの直接要求と、起動前に同じ許可ポートの試験サーバーから返した 302（別ポートの `/owners/123`） を各 1 回拒否し、ガード中の確認先到達は 0 件。実フォームの submit を試験用に fetch に置き換え、二度のクリックを独立した要求にした。許可消費と dispatching のファイル書き出し後に route.fetch を 1 回呼び、もう一方を転送前に停止した。リダイレクト追従と再試行は 0。302 受信後にブラウザーへの応答を約 600 ms 保留し、両要求の終了と姓検索を確認した。時刻付きの記録は test-network-*/events。dispatching だけではサーバー到達を証明できない。

ガード解除後も Petclinic の検索画面へ直接到達し、確認先 127.0.0.1:18766 は到達不可、受信 0 件。名前空間内の REJECT カウンターも増加した。隔離を設定する前の参考実験では同じ確認先に 1 件届いた。通常のフォーム遷移での二重発火は未確認。

## 1.5　モデル接続（実 API 確認済み）

```sh
node spikes/model.node.ts
node --use-env-proxy spikes/model.ts --live
```

後者のみ Node.js に OPENAI_API_KEY を設定し、https://api.openai.com/v1/responses への通信を許可した環境で実行する。実行すると課金対象になり得る。gpt-6-luna、store 無効、strict な JSON Schema で、架空の姓と引用、入力操作とラベルを別々に要求する。各 20 秒上限。tokens は入力、出力、合計の順。

ローカル代替応答の 4 テストが成功。2 形式、認証、レート制限、10 ms の中断、拒否、未完了、不正 JSON、使用量欠落を確認。利用環境の制限と利用者の承認により指定モデルを変更した。実 API で返ったモデル名は両方とも gpt-6-luna。ローカルで形式を検査し、いずれも completed を確認した。

| 要求 | 入力 | 出力 | 合計 |
|---|---:|---:|---:|
| interpret（lastName、quote） | 55 | 82 | 137 |
| propose（action、label） | 54 | 93 | 147 |

続いて同じ API の解釈要求を 1 ms で中断し timeout を確認した。この要求のサーバー到達、課金、利用量は不明。実サービスでの拒否・レート制限の誘発、提案の意味の適合と実画面の成功率は未検証。

## 1.6　メモリー上の ESM（確認済み）

```sh
npm test -- esm
```

1.1 の標準設定で Node.js 24.22.3 から外部 import のない固定ソースを data URL で動的に読み込んだ。page、expect、操作別の timeout を渡し、姓の入力と照合が成功。対象を取り除いた同じ操作で 100 ms の Timeout を検出した。呼び出しから例外までの実測は初回約 116 ms、再実行約 106 ms。任意の生成コードの安全性やキャッシュ検証はこの実験の対象外。

## 外部レビューと後続実装への申し送り

利用者による外部レビューで、コミット `b02406d` の検証コードと検証記録が承認された。通常のフォーム送信と期限切れ後の確認は、[タスク 2.3 と 4.1](../.kiro/specs/manual-testing-mvp/tasks.md) の完了条件で追う。

Cookie 限定セッション追跡は検証で使った起動条件であり、[決定 002](../DECISIONS.md#002--petclinic-試験環境のセッション追跡) で正式採用した。導入例と独立エクスポートの起動手順・設定に `--server.servlet.session.tracking-modes=cookie` を反映し、両方で再起動後の登録・詳細遷移を再現する。

ネットワーク隔離の保証は、1.4 の Linux 名前空間内でルール設定が成功し、権限を落として起動したプロセスの IP 通信に限る。新規 IPv4 接続は指定のループバック TCP ポートに限定し、確立済み通信の応答を許可する。IPv6 の出力は破棄する。ホストや別名前空間、同じ許可ポートでの URL・操作単位の制御はこの隔離の保証範囲外。URL とリダイレクトは Playwright 側のガードが担当する。

### 検証証跡

上記の再現手順と表は公開用に整理した記録。参照できたローカルログから、環境パス、応答識別子、完全な run ID、時刻、認証情報を掲載せずに最終結果を抜粋した。

| 検証 | ログからの抜粋 |
|---|---|
| Petclinic | `BUILD SUCCESS`、`1 absent`、`found /owners/11`、`2 absent`、`pass 1` |
| 固定 Chromium | `2 passed (2.6s)`、操作期限切れまで約 106 ms |
| reporter | `passed`、`failed`、`skipped`、`timedOut` の順で通知後に `onEnd` |
| 通信隔離 | `cross-origin 302 blocked`、`dispatching`、`unforwarded`、`response 302`、`settled`、`reachable: false`、`hits: 0`、`posts: 1` |
| モデル | 両形式で `completed`、期限試験で `timeout`。利用量は 1.5 の表に掲載 |
