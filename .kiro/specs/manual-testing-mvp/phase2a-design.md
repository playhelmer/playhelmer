# フェーズ2-A 詳細設計案

状態：**レビュー・承認待ち**。ユーザーが承認した[評価環境要件差分](evaluation-requirements-approved.md)に基づく。既存MVP design.mdを上書きせず、2-Aの追加契約として設計を提示する。実装・タスク化・2-Bの仲介方式・正式5.3は未承認。2-Bが未決でも2-AのAI無効・モデルなし経路を完結できる。

## 責任境界

- 所有：評価用起動素材、専用コンテナ、固定依存・入力と証跡、phase1-v2の安全条件の再確認、モデル非使用経路、Petclinic・独立出力の環境統合。
- 所有しない：共通コアのAPI/アーキテクチャ、任意の未信頼Nodeの汎用実行、実モデル仲介、外部接続やキー管理、正式測定。未検証・改変Encoreは実行しない。
- 許可依存：Docker Engine 29.10.2、Linux amd64、Node 24、固定Playwright 1.66.1/rev1260、JDK17、指定Petclinic JAR。host Docker daemonが必要だがsocketはコンテナへ渡さない。2-Bのプロトコル・サービス・認証情報を要求しない。
- 再検証契機：kernel/Docker/UID mapping/Seccomp/AppArmor、Node/Playwright/Chromium/JDK/Petclinic、fixture/ルーティング、マウントや結果収集、export内容の変更。

## 設計の核

```mermaid
flowchart LR
  D[開発作業ツリー] -->|専用スナップショット・RO| H[評価ホストランナー]
  H -->|network none / cap drop / NNP / RO| C[使い捨て評価コンテナ]
  C --> N[非root Node / Playwright]
  C --> P[専用 Petclinic / 新規 H2]
  N -->|loopback 18765| P
  N --> B[サンドボックス付き Chromium]
  C -->|限定した成果物のみ| O[run別成果物]
```

phase1のrun.mjsは固定スモーク専用で任意コマンドを受けない。これを拡張して万能runnerにせず、同じSeccompファイル・create時設定・実行時確認契約を評価用ランナーに再利用する。phase1のPNS・Capability・通信診断は事前受入ゲートとして独立実行し、各評価runは選択イメージ・Seccomp・kernelの同一性とDocker設定・enforce/sandboxのfail-closedを再確認する。診断出力だけを評価本体の証拠とせず、評価runの起動引数・識別子を記録する。検査失敗時に旧isolated.shや非隔離で再試行しない。

loopback全許可は採用済み環境差分であり、旧iptablesの18765限定と同じ保証ではない。専用コンテナにはPetclinic以外のサービス、モデル仲介、host socket、秘密・プロキシを置かない。対象のorigin/method/path/payload/Location、登録送信状態、Service Worker遮断・未対応挙動停止は既存ガードが担当する。routeを外してlo別portが到達可能であることと、route有効時の操作制御を別々に測り、旧port遮断のPASSを移植しない。

## 入力・操作・成果物契約

ホスト操作は `prepare` と `run` に分ける。prepareはgit HEAD・差分・未追跡の有無を報告し、ユーザーが選択したスナップショットを専用ディレクトリへ作る。未コミット変更を勝手に破棄しない。評価runにはHEADとスナップショットhash、dirty状態を記録し、正式比較前の固定版ではdirtyを拒否する。秘密・.git・node_modules・.env・モデルキー・既存成果物を除外。未追跡ファイルの取り扱いは明示的な含有リストとmanifestで記録し、曖昧なら停止する。原作業ツリーはROであり、開発の編集・依存更新は通常環境で行う。

依存はprepare時にlockfileから `npm ci`、固定browserの取得、Petclinic固定commitのJARビルドを行い、hashと元をmanifestへ記録する。評価中はインストール・ダウンロードを禁止。RO node_modules/browser/JARとROスナップショット、専用tmpfs、専用shmを使う。書込み先はrun毎の専用ディレクトリだけとし、既存キャッシュを読む再演では対象revisionを事前に検証しRO入力として渡し、更新は別runの出力へ書く。Docker bindのUID/GID書込み可否は事前確認し、権限緩和やホスト全体のchmodをしない。出力先のシンボリックリンク・親ディレクトリ・既存run衝突を拒否し、失敗時も他runを上書きしない。

CLI案： `node scripts/evaluation/run-offline.mjs --mode smoke|fixture|replay|export --input <snapshot-manifest> --output <new-run-dir>`。固定のmodeだけを許可し、未検証の任意コマンドを受けない。作成前にSecurityOptions・hash・mount・imageを検証、実行前にAppArmor enforce、NNP、capabilitiesとsandbox条件を確認。stdout/stderr・Playwright report/trace・RunResult・Encoreを各runディレクトリへ保存。secret/raw環境やSeccomp全文はログへ書かない。中断・timeout時は所有コンテナだけ削除し、終了値と回収失敗を記録する。対象のJAR/既存コンテナやユーザーファイルを削除しない。

## fixture・ブラウザー・ゼロ呼出

評価専用Playwright設定が既存configを継承し、`use.launchOptions.chromiumSandbox: true`、非root、HOME/TMP限定、browser環境allowlistを指定。直接launchのスモークや統合試験は評価専用入口で明示し、通常開発の既存設定への影響を避ける。設定・fixture overrideで無効化できる場合は実引数・実効状態の検査で失敗させる。Petclinic fixtureは同一コンテナ内127.0.0.1:18765に専有起動し、Cookie限定・新規H2・ready・teardown・port競合時停止を維持する。18766の手動用Dev Containerを共有しない。

AI無効と有効Encore完遂では接続生成、キー読取、HTTP要求の各カウンター0を元runの既存statisticsと監視側の証拠で照合。無効時の欠落・停止は判定不能、fallbackなし。固定されたfake/sentinel credentialと注入可能なmock fetcherは単体テスト専用であり、実環境ではキーやbroker能力を渡さない。テスト計測はobserverが経路外で行い、接続初期化自体を増やさない。AI有効でEncoreだけで完遂した対照は2-Bを呼ばないmodel stubで検査し、AIが必要な場合の実モデル動作は2-Bへ残す。

## 独立エクスポート

生成側の `src/petclinic/export.ts` は既存run-isolated素材を生成している。2-A案では、通常利用者の既存exportを自動変更せず、明示的な再出力時にversion付き独立素材と説明を生成する。独立先には標準Playwright、固定JAR/JDK、browserと必要な評価コンテナ素材だけを同梱／明示し、PlayHelmer、元repo、broker、モデル認証を実行依存にしない。clean作業領域で入力セットとhashを確認し、通常Playwrightで期待結果・不一致時失敗・登録件数・teardownを試験。生成物の全hashを再演前後と再export前後で比較する。Docker未使用の通常独立経路を継続するか、評価profile専用素材を付加するかは利用者互換性を保つ設計として、実装前のタスク分解時に具体化する。旧18765保証の喪失を独立先にも明記する。

## ファイル計画（案）

| ファイル | 責務 |
| --- | --- |
| `scripts/evaluation/run-offline.mjs`（新規） | 固定mode・manifest・Docker lifecycle・fail-closed |
| `scripts/evaluation/snapshot.mjs`（新規） | source snapshot、dirty・除外・hash管理 |
| `scripts/evaluation/offline.config.ts`（新規） | 評価専用Playwright sandbox・環境設定 |
| `spikes/sandbox-phase1/` | policy・事前診断を維持。実装をコピーせず検証可能な安全条件の正本として参照 |
| `examples/petclinic/fixtures.ts` | 必要な場合のみ評価profileとfixture寿命・零計数の接続。共通コアを変更しない |
| `src/petclinic/export.ts`、`tests/export.test.ts` | 明示再出力による独立素材・互換性の検証 |
| `tests/evaluation-offline.test.mjs`（新規） | runnerの否定条件・入力・後片付け・零呼出 |
| `tests/devcontainer-environment-acceptance.ja.md`、`tests/mvp-evaluation-quickstart.ja.md` | 2-Aの実行・証跡・保証差を更新。正式測定計画の変更は別レビュー |

## 要件と受入試験

| 要件 | 2-Aで確認する具体条件 |
| --- | --- |
| ER-01/02/05/13、既存4.3/4.5 | phase1-v2の固定条件、image/入力hash、非root・outer全cap0・NNP・AppArmor・renderer条件、失敗保持・cleanup。実データの前に証拠を確認 |
| ER-03/04、6.1〜6.4、task1.4/5.2 | lo全許可を実測し18766遮断とは表示しない。routeと環境境界を別検査。許可外origin/Location・書込み/送信重複・SW/Worker/WSの前提違反を既存観測範囲で検査し停止 |
| ER-09/10、2.2/2.3 | AI無効hit/欠落/停止とAI有効Encore完遂の接続生成・キー読取・HTTP全0。失敗時fallback禁止 |
| ER-11、5.1/5.2 | 既存Page同一性、fixture生成/破棄、reporter、通常テスト共存と依存境界 |
| ER-12、5.3/5.4/5.5 | clean exportにPlayHelmer/仲介/キーなし、正負の実行・hash不変・必要セットアップ明示 |
| 開発体験 | clean/dirty/untracked・依存更新後のsnapshot差、RO入力、成果物取得、権限不一致、run衝突、強制停止とcleanup |

Node単体・設定検証・既存 `npm run check` / `npm run test:unit` に加え、固定browser・fixture・独立exportの統合を行う。Cloudで可能な静的/mock検査とGCPの実コンテナ検査を別記。GCPでは新規run IDでphase1-v2ゲート、fixture/replay/export、lo別portの保証差、キー不在とゼロ計数、終了後のcontainer/fixture回収、再ビルド2回のdigestと依存・browser/JAR hashを照合する。digest不一致なら原因を説明し再現性未達とする。実モデルは呼ばない。

## 再ビルド・残存課題

現Dockerfileのbase tag・aptリポジトリは不変digest／snapshotに固定されておらず、現状の完全再現性は未検証。base digest・OS package snapshot・Node/JDK配布物hash・npm lock・browser/JAR hashをビルドmanifestに固定する変更を設計対象とするが、実際に利用可能なsnapshot・ダウンロード出典とライセンスは実装前に確認する。ユーザーが依存を更新する際は通常開発のlockfile変更をsnapshot化し、旧runとは別profileとして再受入する。実行中のnetwork noneを維持するため準備・ビルド時のネットワークとは分ける。

GCP raw logsは未照合だがユーザーは549136fのv2 PASSを報告済み。PNS取得は環境により拒否され得る。その場合は証拠不足で停止。host writable outputの悪用・欠損、UID変換、artifactサイズ制限、Playwright実引数やfixture teardown、独立素材の依存は未検証。モデル仲介を使うLIVE profileは2-Bで別レビューし、2-Aの成否に依存させない。正式タスク5.3は両統合後に別承認。
