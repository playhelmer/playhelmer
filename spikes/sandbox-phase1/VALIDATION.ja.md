# フェーズ1検証記録

## 対象と実施範囲

基点：PR #21、`8476b853209209bcd16316d9e815780bbf96fd8e`。
作業場所：Codex Cloud `/workspace/playhelmer-phase1`、独立作業ツリー。
CloudのNode：24.22.3。Docker：29.9.2、rootless、Linux amd64。GCPのDocker 29.10.2とは異なる。

既存のPlaywright設定、製品コード、独立エクスポート、既存隔離スクリプト、受入文書は変更していない。変更は `spikes/sandbox-phase1/` のみ。

ユーザーの指示により、ホストランナー・Seccomp生成・単体試験をNode.js標準ライブラリへ統一した。PythonファイルとPython依存は除去した。追加npmパッケージはない。移植前後の既定JSON・候補JSONのバイト列とハッシュ、追加7ルール、ポリシー差分は同一。

## 機械的な結果

- `node --test spikes/sandbox-phase1/*.test.mjs`：17件成功。既定ルール保持、版・GitCommit・hash不一致拒否、固定候補のバイト列・SHA256・diff一致、隔離失敗時の停止とcleanup、attach timeout時のcleanup、生成成果物を確認。
- 同じNode試験で、Docker側Seccompだけ、namespace証拠欠落、外側と同じnamespace、Capability残存、PID隔離不足、無効化引数を合格にしないことを確認。
- フェーズ1の全 `.mjs` のNode構文チェック：成功。
- `npm run check`：成功。
- 既存の `npm run test:unit`：前回のフェーズ1検証で129件成功。今回のNode移植では製品コード・既存試験に変更がないため再実行していない。OpenAI関連試験も注入したfetcherと合成資格情報を使う単体試験で、実モデル呼出しではない。
- `git diff --cached --check` と配布パッチの逆適用チェック：成功。
- 実際のCloud Engine 29.9.2に対するNode版prepare：期待どおり終了コード1で拒否。新たな候補出力・コンテナ作成前に停止。

前回、npm ciの既定cache書込が失敗したため、workspace内cacheを指定し `npm ci --ignore-scripts --cache /workspace/phase1-npm-cache` で依存を準備した。lockfileは変更していない。

## 未検証事項

- Docker 29.10.2の既定JSON・完全な候補JSONは固定タグ `docker-v29.10.2` のソースから作成済み。最新のユーザー報告ではGCPでprepareが成功し、既定・候補の期待SHA256一致を確認。Dockerによる候補読込・実行は未実施。
- 対象SeccompパッケージのGoローダーによる追加確認は、Cloudの `go` コマンドが `go mod` を提供せず未実施。今回の検証ツールにGo依存はない。
- Cloudには再利用するDockerイメージがなく、対象版も異なるため、コンテナ実起動・AppArmor enforce・Chromium起動・実効サンドボックス・実通信遮断は未実施。
- CodexからGCPへの実行は行っていない。ユーザーによるGCP再検証ではprepareは成功したが、SecurityOptions判定の不備でコンテナ作成前に停止した。先行GCP報告のネットワーク隔離成功と今回の候補検証を混同しない。
- GCPホストのNode.js 24準備状況、rendererのnamespace等を非rootで読めるかは未確認。証拠取得不能は合格にしない。
- 追加7ルールの十分性・厳密な最小性、rev 1260の内部実装との一致、AppArmorが次の拒否原因になるかは未確認。
- Petclinic、既存経路・独立出力統合、再ビルド、再現性、正式5.3：フェーズ1の対象外。

## 完了主張の確認

`kiro-verify-completion` の基準で、Node移植と静的・単体チェックは確認済み。**GCPでの成立性は `MANUAL_VERIFY_REQUIRED`**。Engine GitCommitが固定ソースと一致しない場合は起動前に停止する。ユーザーの実環境結果を受け取るまでフェーズ2へ進まない。ホスト設定、AppArmor、PR、マージ、実モデル接続は変更・実行していない。

## GCP報告に基づくSecurityOptions回帰修正

対象HEAD：a927b199c595e62433f4201b741cb88b50115650。ユーザーが報告した実測値は次のとおり。

```json
["name=apparmor,profile=default","name=seccomp,profile=builtin","name=cgroupns"]
```

GCPでのprepareは成功し、既定・候補SHA256も一致。しかし起動前チェックがAppArmor情報を完全一致で判定していたため、baseline exit=1で停止。Baseline・Candidateのコンテナ実行はどちらも未実施。

修正はホスト側の事前チェックだけ。AppArmor情報が単独で、既存の `name=apparmor` または実測の `name=apparmor,profile=default` に一致する場合を許可する。組込Seccompの要求は維持。コンテナ作成後のdocker-default検査、実行時のdocker-default (enforce)検査、隔離オプションは未変更。

回帰試験は修正前に実測値のBaseline・Candidateの2件で失敗を再現。修正後はNode試験26件が成功。AppArmor未検出・想定外／unconfinedプロファイル・類似名・競合する情報、Seccomp未検出・非組込設定では、version/info以外のDocker操作がなく、コンテナも出力ディレクトリも作成されないことを確認した。全mjs構文チェック、npm run check、git diff --checkも成功。

Seccompの追加7ルールとファイルは変更していない。再計算値：

- 既定：6416b47770785a41ac59073cdc77d9fe98517df2799dc83ef207e622de3053f6
- 候補：4dc81c0d5fd1e5fa16309c06877b5742d1dbff6f74f142966d017e502ad39af0

Cloudでの回帰試験はDocker mockを使用。修正版のGCP実行成功を示すものではない。フェーズ2、ホスト設定変更、PR更新・マージ、実モデル接続は行っていない。

## 作成時AppArmorメタデータと実行時適用の分離

対象HEAD：1c07dda9cd6b50221c4f95517fe59b92666afeaf。ユーザーはGCPでNode試験26件とSecurityOptions事前チェックの通過を確認。その後、Baselineは作成直後の構成検査でexit=1。診断コンテナの状態はcreated、network=none、networks=[none]、privileged=false、capAdd=null、capDrop=[ALL]、readOnly=true、user=vscode、pidMode空欄、ipcMode=private、AppArmorProfile空欄。NNPと指定Seccomp、3件の読取専用bindは存在した。診断コンテナは起動せず削除し、終了値0だったとの報告。

修正内容：

- createで既存のapparmor=docker-defaultを明示。作成時はこの設定要求と、空欄またはdocker-defaultのメタデータを検査。空欄は適用済みと扱わない。
- スモーク開始直後に/proc/self/attr/currentを読み、docker-default (enforce)確認前には名前空間検査・Chromiumモジュール読込や起動をしない。既存のAppArmor検査と最小権限確認も保持。
- 起動前の構成検査はconfiguration-checks.jsonに条件名・期待値・実測値・成否を個別保存。不一致ではstartせず、所有するコンテナを削除。
- inspectのSecurityOpt生データは保存せず設定要求の有無だけを記録。Seccomp JSONやEnvの秘密をログに出さないことをsentinelで検証。

Cloud回帰試験：GCPと同じcreated時の空欄を既定mockへ反映。修正前に失敗を確認し、修正後のNode試験42件が成功。AppArmor要求の欠落・無効化・想定外、作成時の不正プロファイル、実行時の空欄・unconfined・complain・読取失敗を拒否する試験を追加。実行時検査の失敗をexit=0/result=PASSで隠しても拒否する。全mjs構文チェック、npm run check、差分チェックも成功。

Seccompの既定・候補JSON、追加7ルール、両SHA256は前回から不変。network none、Capability全削除、NNP、非root、read-only、マウント条件も維持。Cloudの成功はモックによる回帰試験の結果であり、修正版のGCP起動・実効サンドボックス成功は未確認。ホスト設定変更、AppArmorプロファイル登録、フェーズ2、PR更新・マージ、実モデル接続は行っていない。

## 承認済み受入条件phase1-v2と再検証準備

ユーザーはcf2f72eのGCP結果を報告し、その後、外側／rendererのCapability条件分離と通信検査変更を明示承認した。原結果はexit=1、FAIL_OR_INSUFFICIENT_EVIDENCEのまま、[報告要約](observations/cf2f72e-gcp-reported.json) として追加保存。原本ログを変更したり旧結果を合格に再採点したりしていない。CapInh、GIDマップ、カーネルのnamespace親情報は旧報告で未観測として記録した。

実装は [ACCEPTANCE-v2.ja.md](ACCEPTANCE-v2.ja.md) に従う。外側はPrm/Eff/Inh/Bnd/Ambの5集合が0。rendererはPrm/Eff/Inh/Ambが0、NNP=1。Bnd非ゼロは7.0.0-1022-gcp／Linux x64／cap_last_cap=40／整合するproc version、単一の非root UID/GIDマップ、カーネル由来のPNS連鎖、観測安定性、既存のSeccomp・namespace条件がすべて揃った場合の000001ffffffffffだけを認める。0以外の未知・部分マスクや欠落は拒否する。

namespace親子関係は既存util-linuxのlsnsでNS_GET_PARENT由来のPNSを取得して追跡する。inodeの相違、PPid、表示ツリーからの推測は使わない。PNS=0、欠落、権限拒否、未対応は証拠不足として停止する。権限追加・新規ツール導入はしない。Cloudでもreadonlyのcollectorが実ツールでJSONを取得できることを確認したが、GCPのrendererについての親子関係取得を検証したものではない。

NodeのVM:22検査は維持。ChromiumだけVM:443へ変更し、ERR_UNSAFE_PORT／timeout／接続拒否／TLSエラーを成功にしない。受入条件バージョンを報告・manifestへ付け、旧版・バージョン欠落の成功報告をv2へ読み替えない。

Cloudの機械的な結果：

- フェーズ1 Node単体試験：70件成功。条件付きBnd正常系、5集合／4集合の非ゼロ・欠落、未知マスク、カーネル不一致、広いマップ、PNS欠落・循環・競合、inode／プロセス系譜のみの偽証拠、LSNS失敗、PID再利用等、通信エラー分類、旧報告拒否を含む。
- 既存 `env -u OPENAI_API_KEY npm run test:unit`：129件成功。モデル関連はmockで、実API呼出しはない。
- 全mjsのNode構文チェック、`npm run check`、差分チェック：成功。
- Seccomp既定・候補ファイル、policy.mjs、追加7ルールは変更なし。両SHA256も従来値と一致。
- AppArmor、Dockerのネットワーク・最小権限・マウント条件は変更なし。

残るGCP確認事項：CapInh・GIDマップ・cap_last_cap／kernel buildの採取、同じ非root権限で全PNS連鎖を取得できること、新しいVM:443ブラウザー検査、新条件でのCandidate成功。PNSが取れない場合は意図した証拠不足停止となり、追加権限で回避しない。カーネル配布元の全差分監査やプロセス全生存期間の保証を行ったとは主張しない。新しい出力先で再検証し、GCP結果が揃うまでフェーズ1は合格にしない。

修正版のGCP実行は未実施。ホスト設定変更、AppArmor登録、フェーズ2、PR更新・マージ、OpenAI API呼出しは行っていない。

> **現状の補足**：上記の未確認記述は作成当時の履歴。549136f phase1-v2は2026-12-29にGCP受入条件を満たしたとユーザーが報告済み。Codexによる原本照合は未実施。[GCP台帳](GCP-RESULTS.ja.md)を参照。
