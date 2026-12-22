# PlayHelmer MVP 評価環境クイックスタート

この環境は、ユーザー自身が5.3の評価を行うための準備です。ここにあるコマンドは開発環境と Petclinic の準備だけを行います。PlayHelmer の手動試験、AI初回実行、Encore再演、AI引き継ぎ、独立エクスポートとその実行は、[受け入れ計画](mvp-acceptance-plan.md)を読み、ユーザーが主体となって実施・記録してください。

## 1. Dev Container を開く

前提は Docker Desktop または Docker Engine と VS Code の Dev Containers 拡張です。リポジトリを開き、コマンドパレットから **Dev Containers: Reopen in Container** を選びます。初回作成時に `npm ci` と Playwright が固定する Chromium Headless Shell の導入が行われます。

ターミナルで固定バージョンを確認します。

```sh
node --version
npm ls --depth=0 @playwright/test typescript
java -version
```

期待値は Node.js `v24.22.3`、Playwright Test `1.66.1`、TypeScript `5.9.3`、Temurin JDK `17.0.21.1+2` です。Chromium は lockfile の Playwright `1.66.1` が指定する headless shell を使用します。

## 2. Petclinic を準備する

次の初期化は Spring Petclinic の承認済みコミットを取得してビルドします。Maven Wrapper が Maven を取得するため、初回はネットワーク接続が必要です。

```sh
scripts/petclinic-init.sh
scripts/petclinic-start.sh
```

手動試験用Petclinicは `http://localhost:18766/` で開けます。Dev Containerから18766を転送します。18765は既存fixtureが使うポートで、`PETCLINIC_JAR` は初期化後の固定JARを指すよう設定済みです。Playwright fixtureは各テスト中に18765でPetclinicを起動し、終了時にfixture自身が停止します。手動用サーバーは18766で別に動くため、fixture試験と競合しません。手動試験用Petclinicも英語・Cookie限定で起動し、新規プロセスごとに新しいin-memory H2を持ちます。手動条件を初期化するときは次を実行します。

```sh
scripts/petclinic-reset.sh
```

`scripts/petclinic-stop.sh` で停止します。初期化済みソース、ログ、PIDは `.local/` 以下に保存され、Gitには追加されません。

## 3. 環境準備だけを確認する

次は正式な5.3測定ではない、ツールチェーンの動作確認です。試験の経過、結果、証跡を5.3の測定値として扱わないでください。

```sh
npm run check
sh spikes/isolated.sh runner --grep 'standard Chromium' --trace on
```

`isolated.sh runner` は後続引数をPlaywright CLIへ渡します。隔離スクリプトは失敗時に試験を中止します。Dockerのseccomp/user namespace設定によっては、入れ子のuser/network namespaceが許可されないことがあります。その場合に `SYS_ADMIN` の追加、seccomp無効化、隔離を外した試験実行は行わないでください。安全な環境受け入れ確認は[チェックリスト](devcontainer-environment-acceptance.ja.md)に従います。

## 4. レポート、ブラウザー証跡、Encoreを見る

通常のPlaywrightレポートは `playwright-report/`、テスト添付は `test-results/`、PlayHelmerの実行証跡とEncoreは `.playhelmer/` にあります。失敗時のトレースが生成された場合は、VS Codeターミナルで次を使って確認できます。

```sh
npx playwright show-trace test-results/<試験ディレクトリ>/trace.zip
```

手動で実行したいコマンド、対象spec、Encoreの状態は計画書と `tests/README.md` を参照してください。ここではPlayHelmerの利用手順を独自コマンドで置き換えません。試験の記録は計画に従い `tests/acceptance/runs/<試行ID>/` へ保存し、計測テンプレートは `tests/measurement-template.csv` を使います。

## 5. APIキーと実モデル試験

キーをソース、`.env`、設定ファイル、コマンドライン引数、Git管理対象へ書き込まないでください。VS Code統合ターミナルで必要なときだけ、対話入力してそのターミナルの環境変数に設定できます。

```sh
read -rsp 'OPENAI_API_KEY: ' OPENAI_API_KEY; echo
export OPENAI_API_KEY
```

キーを入力したシェルでは、モデル接続を必要としないテストを実行しないでください。キーは別のシェル・Dev Container起動設定へ保存せず、作業後に `unset OPENAI_API_KEY` を実行します。実モデル試験は外部APIを呼び出して費用が発生し得ます。受け入れ計画と `examples/petclinic/setup.md` を確認し、ユーザーが費用を承認した場合に限り、そこに記載されたコマンドをユーザー自身が実行してください。このクイックスタートは実モデル試験を起動しません。

## 6. 5.3評価を始める

最初に `tests/mvp-acceptance-plan.md` を読みます。固定条件、手動3試行を先に行う順序、経路順の決定、欠測記録、証跡、時間と費用の記録を守ります。環境準備のスモーク確認を評価試行に数えないでください。評価実施者はユーザーです。この準備作業では5.3の試行や結果判定を行っていません。
