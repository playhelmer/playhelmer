# フェーズ2-A 限定技術スパイク計画（未承認・未実施）

目的はGCP上の既存環境で4点の実現可能性を確認すること。結果を2-A実装や正式5.3の合格としない。この文書のコミットは実行を許可しない。対象は既存GCP VM、Docker 29.10.2、549136fのphase1-v2でユーザー報告済みのイメージ・browser・Seccomp候補。原本ログ未照合。実行時は対象HEADとイメージID、policy hash、kernel、Node/Playwright/browser、使用者、日時を固定し記録する。外部API、ホスト設定変更、プロファイル登録、2-Bを使用しない。専用の新規作業場所と明示IDの使い捨てコンテナ以外は変更しない。

## 共通準備・停止

次は実施承認後のホスト上の読み取りコマンド。ホスト変数の設定値は既存phase1手順で操作者が確認し、未設定・版違い・daemonのセキュリティ条件不一致・入力hash不一致なら停止する。環境変数全体、Docker inspect全体やSeccomp JSONをログに出さない。

```sh
git rev-parse HEAD
git status --short
uname -r
docker --host=unix:///var/run/docker.sock version --format '{{json .Server}}'
docker --host=unix:///var/run/docker.sock info --format '{{json .SecurityOptions}}'
sha256sum spikes/sandbox-phase1/seccomp/docker-29.10.2-default.json spikes/sandbox-phase1/seccomp/candidate.json
node --version
```

事前gateは `spikes/sandbox-phase1/README.ja.md` のcandidate手順を新規出力先で実行し、phase1-v2全条件を確認。baselineは比較結果として保持。phase1のrunnerは固定smoke専用で下記の評価用任意コマンドを受けない。以下の評価実験は別途承認された一時的な専用ハーネスを新規ディレクトリに作る必要がある。**現時点でハーネスも評価runnerも存在せず、そのまま実行できると扱わない。** 固定コマンド以外を受けないハーネスの内容と証跡出力先は実行前に確定し、未確定なら停止。リポジトリに実装しない。依存取得やイメージpull/buildは不要、利用可能な既存物が不足すれば停止。

全コンテナはphase1の `--network none --cap-drop ALL --security-opt no-new-privileges --security-opt apparmor=docker-default --security-opt seccomp=<candidate.json> --user vscode --read-only --init --pids-limit 256 --memory 2g --cpus 2` とprivate PID/IPC、tmpfs、shm上限を維持し、作成時inspectと実行開始直後のAppArmor enforce・権限を確認する。Docker socket、ホストHOME・鍵・実API credential、既存資産のRW mountは禁止。コンテナ内の実行環境はenv -i相当の明示allowlistで構築し、環境変数・イメージ・mountに秘密がないことを確認する。OPENAI_API_KEY一変数のunsetだけを秘密不在の証拠にしない。Petclinicには新規H2、loopbackのみを使い、旧18765限定とは異なることを記録。ポリシーを変更しない。試験はダミー資産のみで行う。

## 1. 実browser・rendererの証拠

**場所**：上記の専用コンテナ内。対象Petclinicの固定テストを使う評価同等の一時ハーネス。phase1 gateとは別の実ブラウザーを実際にテストに使う。

**コマンド計画**：同一browserのbrowser CDP sessionで `SystemInfo.getProcessInfo` を起動直後・操作境界・最大1秒間隔・終了前に呼ぶ一時Node harnessを作成し、Playwright `chromiumSandbox:true` のbrowserを起動して無害なloopbackページ後にPetclinicを開く。CDP返却IDがOS PIDか、browserとPageにどこまで対応付くかは未確認であり、`/proc` と起動ログを照合する。下記はハーネスが得た単一PIDについて同一コンテナ内で採取する診断コマンド例（`pid` は数値として検証済みの観測値）。PNSはphase1の既存ヘルパーを利用する計画で、下記のnamespace inode比較だけを親子関係の証明としない。

```sh
pid='ハーネスが検証した数値PID'
case "$pid" in ''|*[!0-9]*) exit 1;; esac
cat "/proc/$pid/stat"
cat "/proc/$pid/status" | grep -E '^(Name|Pid|PPid|NSpid|Uid|Gid|Cap(Inh|Prm|Eff|Bnd|Amb)|NoNewPrivs|Seccomp|Seccomp_filters):'
readlink "/proc/$pid/ns/user"
readlink "/proc/$pid/ns/pid"
readlink "/proc/$pid/ns/net"
cat "/proc/$pid/uid_map" "/proc/$pid/gid_map"
cat /proc/sys/kernel/cap_last_cap
```

ハーネスがrun/container/image/policy/browser実行ファイルhash・起動引数・PID開始時刻・観測時刻と、rendererごとの上記情報を構造化保存する。既存 `spikes/sandbox-phase1/evidence.mjs` のv2判定とPNS取得方法の再利用可否を調べ、既存権限で各値を取る。サンプル間・子frame・短命rendererの欠落を記録し、全寿命を証明したと主張しない。正常、renderer交代、監視中断、不正引数の模擬は専用テスト内で行い、実際の安全機構は解除しない。

**期待／停止**：同じbrowserのrendererを少なくとも1つ特定しv2条件が成立、全観測サンプルと操作期間の対応が取れること。PID再利用、捕捉途中の消失、PNS読取不可、monitor停止、期限超過、条件不一致、実使用browserとの対応不能は停止し証拠不足。停止後の操作や対象への既到達をなかったことにしない。短命プロセスの網羅を合格条件としないという提案は別途ユーザー承認が必要。

## 2. run専用領域の所有権・書込み

**場所・影響**：ホスト上の操作者専用新規ディレクトリと使い捨てコンテナのみ。host daemonのuserns/rootless有無はread-onlyで確認し、推測したUID 1002をホストへchownしない。mount先の権限が合わない場合は結果を記録し停止する。ホストの権限設定を変えない。書込試験のファイルは当該専用root内のみ。

**コマンド計画**：phase1の条件を維持する専用ハーネスから `--mount type=bind,src=<新規run-dir>,dst=/out` を追加して次を実行（コマンドはコンテナ内）。UID/GID・mountの詳細はホスト側で `stat` と `docker inspect` の必要なフィールドだけを記録。

```sh
id
stat -c '%u:%g %a %n' /out
node -e "require('node:fs').writeFileSync('/out/probe.txt','probe',{flag:'wx',mode:0o600})"
stat -c '%u:%g %a %n' /out/probe.txt
```

2つの新規run rootを用い、各コンテナには自分のrootのみをmountして互いのファイルが見えないこと、元資産をROで扱い変更できないことを確認。共有ホスト上の同じ所有者からディレクトリ自体が不可視になることは保証しない。**期待／停止**：実UID/GIDで専用領域に作成可能、他runへ書けず、collisionやsymlink・不正権限は拒否。write失敗や対応不明は停止。成功だけで容量制限を証明しない。

## 3. 容量制限と異常終了時回収

**場所・影響**：read-onlyで既存filesystem情報を調べる。`df -h <新規作業ディレクトリ>`、`findmnt -T <新規作業ディレクトリ> -o TARGET,FSTYPE,OPTIONS`。既存quotaがなければホストに設定しない。候補はコンテナの `/out` を `--tmpfs /out:rw,nosuid,nodev,size=64m,mode=0700,uid=1002,gid=1003` とする小容量の試行（UID/GIDは実測値）。tmpfsはメモリとswapを消費し、コンテナ停止やホスト障害で内容が失われ得る。先のRW bind方式とは別候補であり、適切な永続化方式の実現をまだ保証しない。

**コマンド計画**：制限付きコンテナ内で下記を実行し、失敗を検出する。大きなデータをホストの既存filesystemに書かない。

```sh
node -e "const fs=require('node:fs'); const f=fs.openSync('/out/limit-test','wx'); const b=Buffer.alloc(1024*1024); try {for(let i=0;i<80;i++) fs.writeSync(f,b); console.error('unexpected success'); process.exitCode=1} catch(e) {console.log('write stopped:',e.code); if(e.code!=='ENOSPC') process.exitCode=1} finally {fs.closeSync(f)}"
```

ホスト側は対象IDを記録し、正常終了前と、明示的に異常終了させた直後の各々で、上限付き回収の可否・hash・終了状態を検査する。試験前に `docker cp <対象ID>:/out <新規回収先>` の実行点を決め、終了後のtmpfs回収が不可能なら失敗として記録する。データを失う可能性があるため、試験は使い捨てデータだけ。`docker rm <対象ID>` は証拠を確認後、当該コンテナだけに行う。容量超過による失敗、SIGKILL、daemon断・VM障害時の挙動は分けて記載し、後二者を模擬できなければ未検証とする。**期待／停止**：上限を実際に強制し、選択された方式で必要な証跡が正常・異常ケースで回収できること。無制限bindへのフォールバックは禁止。実現しなければ方式再設計。

## 4. controlled準備runの出典・公開適格性

**場所**：専用コンテナ、新規準備root、新規H2。既存 `examples/petclinic/controlled-model.ts` とReporter/Publisherを利用、実APIなし。次は専用ハーネスが上記の隔離・sandbox・mount検査完了後、コンテナ内で起動する既存コマンド。通常の現行Playwright設定にはsandbox明示保証がないため、承認前や専用profileなしにホストで直接実行しない。`/out/prep` は新規root。

```sh
env -u OPENAI_API_KEY PLAYHELMER_TEST_ARTIFACTS=/out/prep PLAYHELMER_CONTROLLED_ENCORE=publish npx --no-install playwright test examples/petclinic/owner-registration.spec.ts -g 'direct navigation'
```

信頼ホストはrun IDを固定し、Reporter結果、`/out/prep/runs/<runId>/publication.json`、active・revisionと元実行証跡を取り出す。`status=published` に加えpublication記録の実在・内容とactual/expected・verdict・scope全項目・candidate・source run・publicationBasisの整合を確認。どの既存フィールドから各条件を検査できるかを逐一記録し、足りなければ停止。`recordSaved` の値自体が採取できない場合は推測せず、保存された記録と元結果の照合を証拠とする。host上の保護されたmanifestに出典とhashを記録。hash自体は出典認証ではない。

次にpointerとrevisionだけを新規別rootの同じ相対パスへ通常コピーし、元と先のhash・scope・構造を検証する。専用ハーネスの別コンテナ・新規H2で次を実行する。

```sh
env -u OPENAI_API_KEY PLAYHELMER_TEST_ARTIFACTS=/out/replay PLAYHELMER_CONTROLLED_ENCORE=replay npx --no-install playwright test examples/petclinic/owner-registration.spec.ts -g 'direct navigation'
```

**期待／停止**：公開成功と根拠、コピー前後の整合、別runで同じrevisionの `encore / verified`、元hash不変、再演の接続生成・credential読取・HTTP要求各0が必要。制御提案0だけでは3項目の証拠にならない。計測方法は実行前に確定し、欠測やフォールバックは停止。改変／欠落／scope違い・公開記録欠落の負例はコピーしたダミー資産で行い、実行前拒否を確認する。準備runのcontrolled model提案を再演の0に含めない。

## 回収・判定

新規コンテナID・実行状態・ログと試験後の存在有無を記録。専用一時ファイルだけを削除し、元資産や既存コンテナは変更しない。回収不能やcleanup失敗は明記し、結果を成功としない。4件の各結果、証拠、未観測範囲、実行時の差分と残存リスクを提示して再レビューする。技術スパイクが成功しても2-A設計・タスク・実装には別々の承認が必要。
