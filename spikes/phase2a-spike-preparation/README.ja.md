# フェーズ2-A スパイク：事前確認用の準備資料

状態：**準備途中。4件のスパイクをGCPで実行する準備はまだ整っていない。** この資料の `preflight.mjs` はホストと既存資産の読み取り専用の確認ツールであり、コンテナを作らない。認証情報やDocker imageのEnv全体は表示しない。元の承認済み計画は `cf80b27` の `.kiro/specs/manual-testing-mvp/phase2a-spike-plan.md`。同文書の「未承認」「別承認が必要」という文言はcf80b27レビュー後のユーザー承認により現在は実施承認済みだが、2-A設計全体・実装は未承認。

## 事前確認（GCP VM、読み取り専用）

1. このディレクトリをGCP側にコピーする。第三者に渡す前にファイル内容とsha256を確認する。対象リポジトリは `cf80b27` を含む意図したrevisionを別途確認する。未コミット変更を消したりstashしない。preflightはHEAD値とdirtyの有無を報告するが、HEADの承認や差分内容の検証はしない。dirtyの場合、スナップショットを固定して内容をレビューするまで後続へ進まない。
2. 以前の一時ディレクトリが残っていると仮定しない。`phase1_image` はpullせずに存在確認したイメージのID、`phase1_deps` はコピー済みnode_modules、`phase1_browsers` はコピー済みms-playwrightの絶対パス、`phase2_repo` は対象checkoutの絶対パスをそれぞれ指定する。いずれか存在しなければ停止し、前回の保存場所・準備方法を確認する。秘密ファイルをコピーしない。
3. 次の読み取り専用コマンドを実行する。出力にはローカルイメージID、kernel、git revisionが含まれるため、共有前に内容を確認する。

```sh
phase2_repo='/絶対パス/対象checkout'
phase1_image='既存のローカルイメージID'
phase1_deps='/絶対パス/コピー済み/node_modules'
phase1_browsers='/絶対パス/コピー済み/ms-playwright'
node preflight.mjs --repo "$phase2_repo" --image "$phase1_image" --deps "$phase1_deps" --browsers "$phase1_browsers"
```

各checkを確認し、一つでも `ok:false` なら後続の診断を開始しない。git HEADが意図したrevisionであるか、差分や入力ファイルに秘密がないか、実際のコンテナから依存物を読み取れるか、AppArmor実効性、イメージ内の秘密不在はpreflightでは証明しない。read-onlyのホスト側hash一致は実行時条件やGCP検証の合格を意味しない。

以下も読み取り専用で、専用作業場所を置く予定の既存ディレクトリを指定する。quotaは表示だけでは有効性を証明できない。

```sh
df -h /予定する作業場所の既存親ディレクトリ
findmnt -T /予定する作業場所の既存親ディレクトリ -o TARGET,FSTYPE,OPTIONS
```

## 実行未準備の項目

| スパイク | 現在の状態 | GCP実行前に必要なもの |
| --- | --- | --- |
| 実評価browser/renderer | 未実施 | 実評価browserとPIDの対応、phase1-v2判定、観測の欠落と中断時停止を実装した専用ハーネス。単独スモーク成功とは分ける |
| run領域のUID/GID | 未実施 | phase1相当の作成時・実行時隔離検査を経た2 runの書込み／分離診断 |
| 容量と回収 | 未実施 | 強制上限、ホストログ上限、コンテナ異常終了時の回収・cleanupを検査するハーネス |
| controlled Encore | 未実施 | 上記成功後に使う、publication出典照合・別rootコピー・接続生成/キー読取/HTTP要求の3指標を取得する診断 |

既存の `spikes/sandbox-phase1/smoke.mjs` は独立した固定スモークで、実評価browserの検査ではない。既存 `owner-registration.spec.ts` のcontrolled replayはmodelを `undefined` にするが、提案数0は上記3指標の実測結果ではない。これらを代用して成功と判断しない。いずれも実行されるコード、入力、出力、上限、停止・cleanupを提示し、確認可能になるまでGCPで実行しない。

成果物/tmpfsだけでなくDockerのログドライバーによる保存、stdout/stderrのホスト保存、回収先も容量に含める必要がある。Docker daemonの既存設定を変更しない。回収とログに強制上限が設定できない場合は停止する。コンテナ停止後にtmpfsから回収できると仮定しない。

## Cloud予備確認

Node 24.22.3、Node構文checkとpreflight単体2件PASS、既存phase1単体70件PASS、`npm run check` PASS。Cloudのkernel 6.18.64、Docker 29.9.2、AppArmor未検出はGCPの対象条件と異なり、preflightは期待どおり `FAIL_OR_INSUFFICIENT_EVIDENCE`。これはGCPの結果ではない。4スパイクおよびGCPでのこのpreflightは未実施。
