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

依存はprepare時にlockfileから `npm ci`、固定browserの取得、Petclinic固定commitのJARビルドを行い、hashと元をmanifestへ記録する。評価中はインストール・ダウンロードを禁止。RO node_modules/browser/JARとROスナップショット、専用tmpfs、専用shmを使う。書込み先はrun毎の専用ディレクトリだけとし、既存Encoreを検証した後、必要最小限の資産をrun専用の書込み可能なartifactRootへコピーし、そのコピーを読み書きに使う。Docker bindのUID/GID書込み可否は事前確認し、権限緩和やホスト全体のchmodをしない。出力先のシンボリックリンク・親ディレクトリ・既存run衝突を拒否し、失敗時も他runを上書きしない。

CLI案： `node scripts/evaluation/run-offline.mjs --mode smoke|fixture|replay|export --input <snapshot-manifest> --output <new-run-dir>`。固定のmodeだけを許可し、未検証の任意コマンドを受けない。作成前にSecurityOptions・hash・mount・imageを検証、実行前にAppArmor enforce、NNP、capabilitiesとsandbox条件を確認。stdout/stderr・Playwright report/trace・RunResult・Encoreを各runディレクトリへ保存。secret/raw環境やSeccomp全文はログへ書かない。中断・timeout時は所有コンテナだけ削除し、終了値と回収失敗を記録する。対象のJAR/既存コンテナやユーザーファイルを削除しない。

## fixture・ブラウザー・ゼロ呼出

評価専用Playwright設定が既存configを継承し、`use.launchOptions.chromiumSandbox: true`、非root、HOME/TMP限定、browser環境allowlistを指定。直接launchのスモークや統合試験は評価専用入口で明示し、通常開発の既存設定への影響を避ける。設定・fixture overrideで無効化できる場合は実引数・実効状態の検査で失敗させる。Petclinic fixtureは同一コンテナ内127.0.0.1:18765に専有起動し、Cookie限定・新規H2・ready・teardown・port競合時停止を維持する。18766の手動用Dev Containerを共有しない。

AI無効と有効Encore完遂では接続生成、キー読取、HTTP要求の各カウンター0を元runの既存statisticsと監視側の証拠で照合。無効時の欠落・停止は判定不能、fallbackなし。固定されたfake/sentinel credentialと注入可能なmock fetcherは単体テスト専用であり、実環境ではキーやbroker能力を渡さない。テスト計測はobserverが経路外で行い、接続初期化自体を増やさない。AI有効でEncoreだけで完遂した対照は2-Bを呼ばないmodel stubで検査し、AIが必要な場合の実モデル動作は2-Bへ残す。

## 独立エクスポート

生成側の `src/petclinic/export.ts` は既存run-isolated素材を生成している。2-A案では、通常利用者の既存exportを自動変更せず、明示的な再出力時にversion付き独立素材と説明を生成する。独立先には標準Playwright、固定JAR/JDK、browserと必要な評価コンテナ素材だけを同梱／明示し、PlayHelmer、元repo、broker、モデル認証を実行依存にしない。clean作業領域で入力セットとhashを確認し、通常Playwrightで期待結果・不一致時失敗・登録件数・teardownを試験。生成物の全hashを再演前後と再export前後で比較する。Docker不要の従来のnpm testと起動素材を維持し、評価profileは別途明示選択する。旧18765保証の喪失を独立先にも明記する。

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
| ER-01/02/05/13、既存4.3/4.5 | phase1-v2の固定条件、image/入力hash、非root・outer全cap0・NNP・AppArmor・renderer条件、失敗保持・cleanup。対象操作前の初回証拠と実行中の定期観測を確認（全rendererの事前制御は対象外） |
| ER-03/04、6.1〜6.4、task1.4/5.2 | lo全許可を実測し18766遮断とは表示しない。routeと環境境界を別検査。許可外origin/Location・書込み/送信重複・SW/Worker/WSの前提違反を既存観測範囲で検査し停止 |
| ER-09/10、2.2/2.3 | AI無効hit/欠落/停止とAI有効Encore完遂の接続生成・キー読取・HTTP全0。失敗時fallback禁止 |
| ER-11、5.1/5.2 | 既存Page同一性、fixture生成/破棄、reporter、通常テスト共存と依存境界 |
| ER-12、5.3/5.4/5.5 | clean exportにPlayHelmer/仲介/キーなし、正負の実行・hash不変・必要セットアップ明示 |
| 開発体験 | clean/dirty/untracked・依存更新後のsnapshot差、RO入力、成果物取得、権限不一致、run衝突、強制停止とcleanup |

Node単体・設定検証・既存 `npm run check` / `npm run test:unit` に加え、固定browser・fixture・独立exportの統合を行う。Cloudで可能な静的/mock検査とGCPの実コンテナ検査を別記。GCPでは新規run IDでphase1-v2ゲート、fixture/replay/export、lo別portの保証差、キー不在とゼロ計数、終了後のcontainer/fixture回収、再ビルド2回のdigestと依存・browser/JAR hashを照合し、差異は後述の条件で判定する。実モデルは呼ばない。

## 再ビルド・残存課題

現Dockerfileのbase tag・aptリポジトリは不変digest／snapshotに固定されておらず、現状の完全再現性は未検証。base digest・OS package snapshot・Node/JDK配布物hash・npm lock・browser/JAR hashをビルドmanifestに固定する変更を設計対象とするが、実際に利用可能なsnapshot・ダウンロード出典とライセンスは実装前に確認する。ユーザーが依存を更新する際は通常開発のlockfile変更をsnapshot化し、旧runとは別profileとして再受入する。実行中のnetwork noneを維持するため準備・ビルド時のネットワークとは分ける。

GCP raw logsは未照合だがユーザーは549136fのv2 PASSを報告済み。PNS取得は環境により拒否され得る。その場合は証拠不足で停止。host writable outputの悪用・欠損、UID変換、artifactサイズ制限、Playwright実引数やfixture teardown、独立素材の依存は未検証。モデル仲介を使うLIVE profileは2-Bで別レビューし、2-Aの成否に依存させない。正式タスク5.3は両統合後に別承認。

## レビュー反映：Encoreのrun専用artifactRoot

既存のfixtures、replay-reporter、replay-publisherは同じartifactRootを共有する。この契約を保つため、共通コアのAPIやroot分割は追加しない。ホストの信頼された準備処理は、元rootを評価コンテナへマウントせず読み取り専用入力として扱い、固定したscopeから導いたkeyに対し `replay/<key>/active.json` と `replay/<key>/revisions/<revisionId>.json` のみを新規run専用RW領域の同じ相対位置へ通常コピーする。revision内にcandidate・sourceResult・publicationBasis・scopeが含まれる。元のruns/candidates/lockや関係ないrevisionをコピーせず、hardlink・symlink・特殊ファイルを拒否する。

コピー前に既存ReplayPublisher.readActive/readRevisionとvalidateReplayCandidateを明示的に実行し、key・revision ID・source run・candidate・契約とhashの構造整合を検証する。これらだけでは公開適格性や信頼出典の証明にならず、後述の管理された準備runの証拠を別途照合する。fixtureはreadActiveエラーをcatchしてcache missにするため、その動作に依存せず、事前検証が失敗した時点で起動を止める。project・specPath・testPath・environmentProfileを固定し、変更によるkey不一致を拒否する。読み取り前後に元pointerとrevisionのhashを再読し、コピー先も再検証する。変更・消失・不一致・安全なスナップショットを得られないfilesystemでは停止する。エクスポート用は明示したrevisionをreadRevisionで検証する。

コピー先の `.playhelmer` を `PLAYHELMER_TEST_ARTIFACTS` に指定し、fixture・reporter・publisher・run証跡を同じrootで読み書きする。必要なディレクトリをUID/GIDに合う0700で作成し、publisherのlock・stale base拒否・元runとPlaywright actual/expected双方の成功・candidate再検証・atomic pointerの既存契約を維持する。run内の公開はコピー先だけへ反映し、元rootへ自動promotionしない。run毎にroot・lock・証跡を分け、元pointerと対象revision hashをrun後に再確認する。不一致は環境障害として保持する。run間・元rootへの成果物採用は別途レビューと競合制御が必要。

controlled modelによる固定応答を使ったEncore準備は独立した事前runとし、run ID、接続／stub計数、構造検証、publication結果、revision IDを記録する。そこから成功公開された指定revisionだけを、新規H2を使う別の再演runへ検証コピーする。再演runはAI無効または有効Encoreのみ完遂とし、接続生成・キー読取・HTTP要求をrun毎に0と検証する。準備runをゼロ呼出再演と数えず、実providerを呼ばない。

## 再提案：評価run自体のChromium実効証拠（承認待ち）

事前phase1-v2スモークは入口条件であり、評価ブラウザーの証拠ではない。Dockerのnetwork none・外側全Capability 0・NNP・AppArmor・候補SeccompとChromium標準サンドボックスを維持。評価専用fixtureは実使用browserを識別し、container/run ID、browser PIDと開始時刻、image/policy/実行ファイルhash、実起動引数を紐付ける。対象操作前に無害なページでrendererを作り、CDP列挙と `/proc` を候補として使用し、ブラウザーとの対応が確認できたrendererを少なくとも1つ検査する。PID・開始時刻・観測時刻・対象との対応根拠、user/PID/net namespace、NS_GET_PARENTによるPNS連鎖、UID/GID map、Prm/Eff/Inh/Bnd/Amb、NNP、追加Seccompを記録し、phase1-v2のrenderer条件を適用する。外側のInhを含む全Capability 0も維持する。CDPが必ず全rendererやPageとの関係を提示するとは仮定しない。

評価開始時、操作の区切り、実行中は最大1秒間隔、終了前に同じbrowserの観測可能なrenderer集合を採取し、新たに観測されたrendererを同条件で検査する。監視処理が停止・期限超過、browserのIDやPID開始時刻が変化、期待するrendererを識別できない、必要な `/proc` /PNSが読めない、観測中のPIDが消失し安定した証拠を取れない、又は条件不一致なら以降の操作を止め、失敗／証拠不足として記録する。途中で観測したrendererが既に正常に終了したことをPID開始時刻と直前の完全証拠で確認できる場合のみ正常な終了として記録する。観測の競合を解消できない場合は停止。停止までに既に実施された操作は取り消せない。

時点サンプリングの間に生まれて消えるrendererや、検査前の処理・通信、未観測のフレームを保証できない。全rendererの処理開始前の個別制御・全寿命にわたる完全網羅はMVP必須範囲外とする**受入条件の変更案**であり、ユーザー承認待ち。観測した各対象の証拠不足を成功扱いせず、事前gateや設定値だけで成功としない。1秒の頻度とPage/PID対応、実行時停止の実現可能性は未検証であり、[限定スパイク計画](phase2a-spike-plan.md)で確認する。検査のための権限追加や安全機構の緩和は行わない。

## レビュー反映：独立出力の互換性とprofile

標準Playwright spec・config・シナリオ・Petclinic起動素材を製品資産とし、既存のDocker不要の `npm test` と `scripts/run-isolated.sh` の意味を維持する。Docker/GCP・PlayHelmer・モデル仲介・credentialを標準実行の必須依存にしない。明示的な再export時に、評価専用profileの起動素材を別ディレクトリへ任意追加し、利用者が明示選択する。通常profileに新しいDocker起動を暗黙適用しない。profile別READMEに必要Node/JDK/JAR/browser、環境依存、sandbox設定・確認方法、旧18765限定と評価profileのloopback全許可の差を明記する。評価profile側ではchromiumSandbox:trueを適用し、実効検査不能なら停止。再export前の既存成果物は変更しない。Dockerなし標準経路と評価profile経路を別のclean環境で正常・期待値不一致・hash固定・キー／仲介非依存について検証する。

## レビュー反映：snapshot・成果物・再現性

snapshotは追跡済みの評価対象source/config/scripts/lockfileと、ユーザーが明示した未追跡必要ファイルのallowlistを含む。保存済みdirty作業ツリーを評価できるよう実ファイル内容・個別hash・HEAD・dirty・未追跡選択・除外をmanifestへ記録。作成中の変更は停止。.git、.env、秘密・認証ファイル、node_modules、browser cache、既存成果物、socket・symlink・特殊ファイルは明示リストでも含めない。秘密候補の検査は完全な証明ではなく、内容の人手確認が必要。正式比較でdirtyを拒否し、開発評価とは別扱いにする。

成果物はrun ID毎の新規ディレクトリだけをRW mount。入力RO、権限0700、該当コンテナUID/GIDでの事前write試験、path重複・symlink・既存run拒否を必須とする。初期上限は成果物2 GiB、tmpfs 512 MiB、shm 256 MiB、メモリ2 GiB、PID 256、CPU 2の案。filesystem quota等で成果物上限を強制できない環境は開始せず、ホスト全体の権限変更は行わない。容量超過・write失敗は環境障害。終了時は所有containerと一時領域を回収し、run成果物は閲覧用に保持する。既存ユーザー資産・他runは削除しない。UID変換やquotaのGCP対応は要実証。

MVPの再現性は固定依存、実行環境の識別、安全条件と受入試験結果の再現を必須とし、バイト単位の完全再現ビルドとは分ける。2回のbuildでbase digest、OS package・取得元、Node/JDK、lockfile、browser/JAR hash、build設定・image digestを記録。digest/JAR差は一旦保留し、原因・入力差・実行条件と安全性・テスト結果への影響を調査して判断者と根拠を記録する。原因不明、依存や安全条件の差、結果が再現しない場合は拒否。タイムスタンプ等による無害な差と検証でき、固定依存と安全条件・結果が一致する場合はレビュー後に許容可否を判断する。

## 追加回帰・GCP受入

1. コピー前後にrevision変更・欠落・scope違い・symlink・並行更新を与え開始拒否。コピー先のpublisher条件、元hash不変、同時run分離、元への非promotionを確認。
2. controlled準備と再演を別run・別H2で実行し、生成元revisionと再演結果を結ぶ。再演では3カウンター0、欠落/停止は判定不能。
3. 実評価browserと各観測rendererのPID/starttime・観測時刻と証拠をrun/containerへ紐付ける。初回証拠欠落、PNS欠落・PID再利用・観測中の不安定・条件不一致・monitor停止は操作前／継続前に停止する。短命renderer等の未観測範囲は明示する。
4. 独立exportのDocker不要の従来経路と明示選択profileをclean環境で実行し、正負の結果・setup・sandbox・hash・依存とlo保証差を確認。
5. 保存済みdirty/未追跡allowlist、秘密除外、source変更競合、UID書込み拒否、quota非対応・超過、cleanupと証跡保持を確認。
6. 同一固定入力で2回再buildし、依存・環境・安全条件・試験結果を比較。digest/JARの差異は原因と影響を記録し、説明可能な差のみレビュー後に判断。2-Bや実APIを要求しない。

## 9f76eefの独立レビューと再整理

[前回レビュー](phase2a-independent-review.md)のNO-GO記録は維持する。当時必須とした各rendererの処理前個別制御について、今回は上記の時点観測へ範囲を見直す案を提示する。これは既存承認を自動変更するものではなく、ユーザーの受入条件承認待ち。残る技術的な実現性・必要証拠はスパイクで確認し、その実施も別承認とする。

Encoreは任意の既存資産の真正性基盤を作らず、管理されたcontrolled model準備runで新規公開した資産に限定する。信頼ホストの実行者が同一runから直接、Reporterの終了と `runs/<runId>/publication.json` の保存済みpublished・revision/candidate（`recordSaved` の直接値が観測できなければ推測しない）、Playwright actual/expected双方・PlayHelmer verdict・source evidenceを照合し、全scope、キー、run/revision/candidate、対象の証跡とhashをホストのアクセス制限されたrun外manifestへ固定する。activeの存在や終了値0のみでは不十分で、recordSaved=false、保存欠落、scope/出典不一致は停止する。保存情報だけで公開条件を再確認できない場合も停止し、追加情報の取得方法をレビューする。

構造検証はcandidate/コード/契約の整合、公開適格性は上記成功条件、信頼出典は管理された準備runと保護されたmanifestに由来すること、と分ける。hash単独は真正性を証明しない。hostで元assetとmanifestを比較し、通常コピー前後のhash・revision・scopeを再照合した別runのartifactRootだけを使う。信頼できない・改変・出典不明の資産は実行しない。準備runと再演runは別ID、別H2であり、後者の接続生成・キー読取・HTTP要求0を独立に証明する。コアAPI変更は前提とせず、既存証拠が不足すれば停止し代替案を別レビューする。

UID/GID、容量制限、実ブラウザー観測、証拠保存は未実証。スパイクの結果が揃うまで実装可能性や安全性の実証済みとは扱わない。
