# Chromium サンドボックス成立性のフェーズ1検証

これは PR #21 の `8476b853209209bcd16316d9e815780bbf96fd8e` を基点とする、承認済みの環境準備スパイク。正式タスク5.3、Petclinic、既存Playwright経路、独立エクスポートの統合は実行しない。モデル接続は実装しない。549136fのphase1-v2受入条件成立はユーザー報告済み。フェーズ2実装は別途承認が必要。

## 現在の状態と停止条件

最新の受入条件は、ユーザー承認済みの [phase1-v2](ACCEPTANCE-v2.ja.md) に従う。cf2f72eのGCP不合格結果を保持し、549136fの新規再検証は合格とのユーザー報告を記録する。

実装と機械的チェックの結果は [VALIDATION.ja.md](VALIDATION.ja.md) を参照する。Docker Engineの正しいタグ `docker-v29.10.2` はコミット `d47b4722349508a1cdad9fe684a649feedec33de`。そのvendor内のSeccomp v0.3.0既定JSONを、バイト列を変えずに同梱した。

- [既定プロファイル](seccomp/docker-29.10.2-default.json)
- [完全な候補プロファイル](seccomp/candidate.json)
- [既定との差分](seccomp/policy.diff)
- [来歴](seccomp/provenance.json)・[出典と帰属](seccomp/SOURCE.ja.md)・[ライセンス](seccomp/LICENSE)

`prepare` はGCPのEngine版、GitCommit（7文字以上の短縮表記可）、アーキテクチャ、入力ハッシュと来歴を照合する。GCPバイナリのGitCommitが異なる場合、別ビルドの可能性があるため起動前に停止する。その場合は配布元ソースとの対応を確認して持ち帰る。Cloudの29.9.2で対象版の実行試験を代用しない。

来歴文字列やハッシュだけでは未知の入力が実際の既定設定であることを証明できない。独自の `--baseline` / `--provenance` を指定する場合は別途ソース対応のレビューが必要であり、単に版・ハッシュを書き換えて通さない。

## 追加許可と理由

`policy.mjs` は既定JSONの既存ルール、defaultAction、アーキテクチャ設定を保持し、次の7ルールだけを末尾に追加する。これは最小範囲を狙った候補であり、rev 1260での十分性・厳密な最小性は未検証。

| 追加 | 引数制限（Linux amd64） | 理由 |
|---|---|---|
| `clone` ×5 | namespace mask `0x7e020000` に対し、NEWUSER、NEWUSER\|NEWPID、NEWUSER\|NEWNET、NEWUSER\|NEWPID\|NEWNET、NEWPIDのいずれか | userns利用可否確認、対応namespaceの組合せ確認、zygote作成、既に作ったuserns内でのPID隔離 |
| `unshare` ×1 | 引数0が `CLONE_NEWUSER` (`0x10000000`) と等しい | Chromiumの入れ子userns利用可否確認。PID/net/mount等のunshareは追加しない |
| `chroot` ×1 | システムコールを許可。カーネルのCapability検査は維持 | Chromiumが内部usernsでファイルシステムアクセスを落とすため。外側でCAP_SYS_CHROOTを与えない。cap-drop ALLでは既定のCapability条件付きルールが有効にならない場合がある |

`clone` の非namespaceフラグはこの追加で限定しない。一般のcloneは既定設定にも存在する。mount/cgroup/IPC/UTS namespaceは追加対象外。`setns`、`clone3`、`mount`、`ptrace`、Capabilityは追加許可しない。既定のclone3 ENOSYS等はそのまま保持する。既定JSONに同等の無条件許可があれば、その部分の追加は冗長になるため、生成差分をレビューする。

Chromium実装の参考：

- [Credentials / nested userns check](https://github.com/chromium/chromium/blob/main/sandbox/linux/services/credentials.cc)
- [NamespaceSandbox](https://github.com/chromium/chromium/blob/main/sandbox/linux/services/namespace_sandbox.cc)
- [Playwright Docker案内](https://github.com/microsoft/playwright/blob/main/docs/src/docker.md)

参照はmainでありrev 1260と同一ソースだとは扱わない。候補で拒否が残ったら、失敗した段階と実行ログを持ち帰る。許可範囲を自動拡張しない。

## 固定する隔離条件

`run.mjs run` は既存のローカルイメージIDに固定し、新しいコンテナを作成・実行後に削除する。イメージのpull/build、開発コンテナの変更、Docker daemon設定変更は行わない。

- `--network none --cap-drop ALL --security-opt no-new-privileges --user vscode --read-only`
- 専用Seccomp。作成時に既存の `--security-opt apparmor=docker-default` を明示要求する。ホストの設定変更や新規プロファイル登録は行わず、実行開始時に `docker-default (enforce)` を要求する。
- `/tmp` は512MiBのtmpfs、専用 `/dev/shm` は256MiB。host IPC/PIDを使わない。
- `--init --pids-limit 256 --memory 2g --cpus 2`。リソース不足は環境障害として記録する。
- 読取専用bindは診断ディレクトリ、準備済みnode_modules、ブラウザーキャッシュの3つだけ。リポジトリ全体、HOME、Dockerソケット、ホストnamespace、認証ファイルを渡さない。
- `env -i` でイメージやホスト由来の環境を消去してからNodeを起動する。必要なPATH、HOME、TMPDIR、ブラウザー格納先、デバッグ指定、VMの検査用IPv4のみを渡す。
- 書込可能なホストbindは使わない。結果はホスト側でstdout/stderrを収集する。
- 任意コマンドの実行や隔離失敗後の非隔離フォールバックは提供しない。

イメージに秘密情報が焼き込まれていないことと、3つの入力ディレクトリに機密データがないことは事前確認が必要。既存イメージ再利用なので、この段階ではイメージ自体の最小化や秘密情報不在の証明までは行わない。

Dockerソケットを使用するホスト側操作者にはDocker管理権限が必要。ランナーはローカル `/var/run/docker.sock` に固定し、継承されたremote contextを使わない。ホストからコンテナ内へソケットは渡さない。

## GCP手順

### 1. コードと入力を準備する

この変更を対象HEADの作業コピーへ適用する。PRを更新する必要はない。以下はその作業コピーのルートで実行する。ホスト側Node.js 24、Docker CLI、既存のDev Containerイメージ、ホスト上にコピー済みの依存パッケージ・rev 1260キャッシュを使う。

まず読み取り専用で版と組込セキュリティ機構を記録する。イメージinspectの全出力や全環境変数は、秘密を含む可能性があるため保存しない。

```sh
git rev-parse HEAD
git status --short
uname -r
docker --host=unix:///var/run/docker.sock version --format '{{json .Server}}'
docker --host=unix:///var/run/docker.sock info --format '{{json .SecurityOptions}}'
```

対象が29.10.2、Linux amd64であること、GitCommitが `d47b472...` と一致すること、Seccomp/AppArmorが有効であることを確認する。ランナーも版・コミットを検査する。カスタムdaemon既定ポリシーの場合は比較の前提が異なるため停止する。

同梱した既定JSONのSHA256は `6416b47770785a41ac59073cdc77d9fe98517df2799dc83ef207e622de3053f6`。

```sh
sha256sum spikes/sandbox-phase1/seccomp/docker-29.10.2-default.json
cat spikes/sandbox-phase1/seccomp/provenance.json
```

依存物とキャッシュは前回同様、既存コンテナからホストへコピーした専用ディレクトリを使う。既存コンテナのファイルを変更しない。ホストのNode.js 24が未準備の場合は停止し、今回の手順からホストへのインストールは行わない。node_modules直下に `playwright-core/package.json` があり、Playwrightは1.66.1であること、キャッシュ直下に `chromium_headless_shell-1260` があることを確認する。コンテナのvscode UIDが入力ファイルを読める必要がある。

### 2. 候補生成と差分レビュー

出力ディレクトリは未存在のパスを指定する。既存結果は上書きしない。生成はDocker versionの読み取りだけで、コンテナは作らない。

```sh
node spikes/sandbox-phase1/run.mjs prepare \
  --out "$HOME/playhelmer-phase1-policy"
cat "$HOME/playhelmer-phase1-policy/policy.diff"
cat "$HOME/playhelmer-phase1-policy/manifest.json"
```

`baseline.json` は入力のバイト列を保持する。`candidate.json` は完全なSeccompプロファイル、`policy.diff` は整形した既定設定との差分、`manifest.json` はハッシュと来歴。既存ルールに削除・置換がなく、上記7ルールの追加だけであることを確認する。同梱の `seccomp/candidate.json` と同一の候補が生成される。GCPバイナリとのソース対応が確認できない場合は実行しない。

### 3. 既定設定との比較と候補実行

以下の変数には、手元で確認したイメージとコピー済みディレクトリを指定する。VMのNIC IPv4は今回の検証値が維持されていれば `10.10.0.2`。ブラウザー等のダウンロードは実行しない。

```sh
phase1_image='実在する既存Dev Containerイメージ名またはID'
phase1_deps='/絶対パス/コピー済み/node_modules'
phase1_browsers='/絶対パス/コピー済み/ms-playwright'

node spikes/sandbox-phase1/run.mjs run \
  --bundle "$HOME/playhelmer-phase1-policy" --policy baseline \
  --image "$phase1_image" --deps "$phase1_deps" --browsers "$phase1_browsers" \
  --host-ip 10.10.0.2 --out "$HOME/playhelmer-phase1-baseline-run"
```

baselineは比較用。usernsプローブで失敗した場合はブラウザー起動前に停止し、終了コード1になる。失敗ログを保持したまま、次の候補を別の使い捨てコンテナで実行する。baselineの失敗は候補の不合格を意味せず、候補の成功だけでも拒否元を完全に特定したことにはならない。

```sh
node spikes/sandbox-phase1/run.mjs run \
  --bundle "$HOME/playhelmer-phase1-policy" --policy candidate \
  --image "$phase1_image" --deps "$phase1_deps" --browsers "$phase1_browsers" \
  --host-ip 10.10.0.2 --out "$HOME/playhelmer-phase1-candidate-run"
```

`configuration-checks.json` に作成時の各条件・期待値・実測値・成否を保存する。作成直後の `AppArmorProfile` は空欄またはdocker-defaultを許可するが、空欄を適用済みの証拠にしない。明示したAppArmor設定要求がない場合や、想定外のプロファイルが報告された場合は起動せず停止する。

実行開始直後、名前空間・Chromium試験に入る前に `/proc/self/attr/current` を読む。docker-default (enforce)でない場合や読めない場合は即時停止する。既存のスモーク内AppArmor・最小権限検査も維持する。

`stdout.log` に構造化結果、`stderr.log` にPlaywrightの実起動引数と起動ログ、`container.json` に限定したDocker設定、`state.json` に終了状態を保存する。`container.json` のAppArmor情報は作成時スナップショットであり、runtimeConfirmed:falseは適用失敗を意味せず、実行時の証拠はstdout.logのstartup-apparmor-enforcingで確認する。SecurityOptの生データやSeccomp JSON全体、イメージEnvは記録しない。正常時もコンテナを削除する。cleanupエラーを表示した場合は、その診断用コンテナIDだけを確認して削除する。タイムアウトやdaemon切断時は残存コンテナの有無も確認する。

失敗した場合はポリシーを拡張せず、結果と対応時刻の既存カーネルログを調査する。既に閲覧権限のある方法で `journalctl -k` を使い、AppArmor/監査の記録を確認する。ログ不在を許可の証明としない。strace実行下だけの結果を通常起動成功とは扱わない。

### 4. 受入条件

候補実行の終了コード0、`stdout.log` の `result: PASS`、全checksの成功、コンテナ削除をすべて満たす必要がある。

- 非root、外側CapabilityのPrm/Eff/Inh/Bnd/Ambが0、NoNewPrivs=1、Seccomp=2、AppArmor=docker-default (enforce)。Docker側のread-only・マウント制約も確認する。
- user namespace作成・自UID/GIDマップ設定のプローブ成功。
- 固定Playwright 1.66.1、Headless Shell rev 1260、実行時バージョン161.0.8219.4。実行ファイルSHA256を保存する。
- `chromiumSandbox: true` で起動し、実引数にサンドボックスを無効化する指定がない。
- rendererのPrm/Eff/Inh/Ambが0、NoNewPrivs=1。Bndは0またはv2の全条件を満たすレビュー済みの全ビット値だけを許容する。単一UID/GIDマップ、カーネルPNSによるuser namespaceの子孫関係、安定した観測、追加SeccompとPID/net隔離を確認する。詳細はv2文書に従う。
- `/proc` のnamespaceリンク等がEACCES/EPERMで読めなければ証拠不足として不合格扱いにする。権限を追加して読めるようにせず、結果を持ち帰り、別の証明方法をレビューする。
- NodeおよびChromiumからコンテナ内loopbackへのアクセス・ページ表示が成功する。
- NodeからVMのSSH、外部IPv4/IPv6、GCPメタデータのTCP検査が到達不可。ChromiumはVMだけ443番へ変更し、外部IPv4/IPv6・メタデータの宛先は維持して、明示的な到達不能エラーになる。ERR_UNSAFE_PORTは成功にしない。タイムアウト・接続拒否・TLSエラーだけでは合格にしない。
- 検証後も外側の最小権限とnetwork namespaceが維持される。

Chromeのサンドボックス全体を形式的に証明する試験ではない。Linux側の実効状態を観測する限定的スモークであり、ネットワークも指定した経路の検査に限る。UDP/DNS、全ソケット種別、全カーネル攻撃面を網羅した保証にはしない。`network none` は同じコンテナ内の他loopbackポートを遮断しない。

合格後もフェーズ2は未承認のまま。Petclinic統合、既存起動設定、独立出力、再ビルド・再現性、正式評価の受入条件は次フェーズで扱う。

## API非使用経路と正式5.3の違い

今回のネットワーク無しコンテナは、API非使用の環境準備・将来の再演経路を検証する。NodeもChromiumも外部APIへ出られない。環境にキーを渡してもこの方式で実モデルを利用できるわけではない。

正式5.3で実モデルを使う経路には外部API接続が必要になる。ブラウザーの隔離、キーの所在、モデル呼出し側の通信許可を別途設計・承認する必要がある。network noneを外す、プロキシを追加する、別namespaceへのFDを渡す等の実装は今回行わない。今回の成功を実モデル経路や5.3の成功として数えない。

## Cloudで実行可能なチェック

```sh
node --test spikes/sandbox-phase1/*.test.mjs
node --check spikes/sandbox-phase1/smoke.mjs
node --check spikes/sandbox-phase1/evidence.mjs
node --check spikes/sandbox-phase1/policy.mjs
node --check spikes/sandbox-phase1/run.mjs
npm run check
```

追加テストは合成データ・Docker mockを使う。テスト用の小さなSeccomp JSONは、実運用の既定プロファイルとして配布・使用しない。

## GCP記録と要件差分レビュー

[GCP実環境結果の台帳](GCP-RESULTS.ja.md) に受領した事実・失敗・未報告を整理した。549136fのGCP合格はユーザー報告として記録し、Codexは原本を未確認。[評価環境の要件差分案](../../.kiro/specs/manual-testing-mvp/evaluation-environment-delta.md) と [モデル通信仲介の候補比較](../../.kiro/specs/manual-testing-mvp/evaluation-model-boundary-options.md) は文書化承認に基づくレビュー資料で、変更要件・仲介採用・フェーズ2実装の承認ではない。
