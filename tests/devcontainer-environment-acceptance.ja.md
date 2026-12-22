# Dev Container 環境受け入れチェックリスト

このチェックはローカル環境が既存の隔離条件を満たすかを確認するものです。5.3の正式測定には数えません。どれか一つでも満たせない場合は、その試験経路を中止して環境障害として記録してください。seccompを無効にしたり、SYS_ADMINを追加したり、`spikes/isolated.sh`を迂回したりしないでください。

## コンテナ作成

- [ ] リポジトリルートをworkspaceとしてDev Containerを再ビルドできた。`.devcontainer/devcontainer.json` の `build.context` は `..`、`.dockerignore` は `.git`・依存物・実行証跡を除外している。
- [ ] `node --version` が `v24.22.3`、Playwright Test が `1.66.1`、TypeScript が `5.9.3`、Temurin JDK が `17.0.21.1+2`。
- [ ] `npx playwright --version` が `Version 1.66.1` を示し、`npx playwright install --list` にChromium Headless Shell `161.0.8219.4` rev `1260` がある。
- [ ] `echo "$PETCLINIC_JAR"` が workspace 内の `.local/petclinic/target/spring-petclinic-4.0.0-SNAPSHOT.jar` を示す。キーや認証値は環境確認出力に含めない。

## 名前空間と通信隔離

Dockerのseccomp設定、user namespace設定、カーネル機能によって、コンテナ内の入れ子user/network namespaceが拒否される場合があります。これは安全に続行できる環境障害です。コンテナ設定やDocker Desktopのセキュリティを緩めて解決しないでください。

- [ ] `unshare --user --map-root-user --net true` が成功する。
- [ ] `command -v ip iptables ip6tables-nft setpriv` がすべてのツールを見つける。
- [ ] `sh spikes/isolated.sh spike` が成功する。出力に外部接続拒否、別ポート到達なし、許可されたPetclinic要求の証跡がある。試験終了時にIPv4 OUTPUTがDROPで、18765へのTCPとESTABLISHED応答だけが許可されていることを表示されたiptables記録で確認する。
- [ ] 同じ隔離ラッパーで固定Chromiumスモークを実行できる。

`isolated.sh` は独立したuser/network namespaceを作成し、その中でloopbackだけを有効化し、IPv6 OUTPUTをDROP、IPv4 OUTPUTをDROP既定にした後、確立済み応答と `127.0.0.1:18765` のTCPだけを許可して権限を落とします。設定・起動・試験が失敗した場合は非隔離で再試行しません。コンテナ外のホストや手動UI全体まで隔離される保証ではありません。

## Petclinicと試験経路

- [ ] `scripts/petclinic-init.sh` が承認済みコミット `3be767b4d6ebde5e331302c546d31a3e6884737c` をビルドした。
- [ ] `scripts/petclinic-start.sh` で手動用Petclinicが `http://localhost:18766/` に起動し、ホストブラウザーで開けた。
- [ ] 手動用Petclinicを起動したまま `sh spikes/isolated.sh runner-case` を実行できた。既存fixtureのPetclinicは別のloopback namespaceで18765を使用し、試験後にfixtureが停止する。費用のかかるモデル試験ではない。
- [ ] `scripts/petclinic-reset.sh` は手動用サーバーだけを停止・再起動し、新しいin-memory H2で開始する。fixture用18765のサーバーを止めない。
- [ ] Playwright report、trace、`.playhelmer/` の実行証跡・Encoreを開ける。環境準備スモークの成果物は正式測定データに転記しない。

## 結果記録

実施日、OS/Docker版、上の各チェックの成否、失敗したコマンドの終了コードと理由を記録します。認証情報、応答本文、個人データは記録しません。失敗時は該当する手動・自動経路を止め、`tests/mvp-acceptance-plan.md` に従って欠測または環境障害として扱います。
