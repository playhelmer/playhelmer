# フェーズ1の承認済み受入条件 v2 とGCP再検証

## 状態と履歴

ユーザーは、Linux v7.0／Chromium 161.0.8219.4の仕様に基づく条件変更とフェーズ1内の実装・再検証準備を明示承認した。**フェーズ1全体の合格、フェーズ2、ホスト設定変更、AppArmor登録、PR更新・マージ、実モデル接続は未承認。**

旧HEAD cf2f72e6f701475b26a4e04844330d9728936096のGCP結果は、exit=1、FAIL_OR_INSUFFICIENT_EVIDENCEのまま保存する。[ユーザー報告の要約](observations/cf2f72e-gcp-reported.json) は原本の代替ではなく、元のstdout/stderr/configuration-checks/state等もGCP上で保持する。CapInh・GIDマップ・namespace親情報は未報告としてnullで記録し、0や確認済みとは推定しない。

旧結果をこの条件で再採点しない。新規出力先で再実行し、stdoutのacceptanceVersionがphase1-v2であることを確認する。ランナーは旧版・バージョン欠落の成功報告をv2の成功として受け入れない。

## 仕様の根拠

- Linux [v7.0 kernel/user_namespace.c](https://github.com/torvalds/linux/blob/v7.0/kernel/user_namespace.c) のset_cred_user_nsは、新しいuser namespaceでPermitted/Effective/BoundingをCAP_FULL_SET、Inheritable/Ambientを空に初期化する。
- [Capability定義](https://github.com/torvalds/linux/blob/v7.0/include/uapi/linux/capability.h) はCAP_LAST_CAP=40。[CAP_FULL_SET](https://github.com/torvalds/linux/blob/v7.0/include/linux/capability.h) は番号0〜40の集合となる。
- Chromium [161.0.8219.4 Credentials](https://github.com/chromium/chromium/blob/161.0.8219.4/sandbox/linux/services/credentials.cc) のDropAllCapabilitiesはcapsetでPrm/Eff/Inhを空にするが、Bounding Setを変更しない。
- Linux [commoncap.c](https://github.com/torvalds/linux/blob/v7.0/security/commoncap.c) のcap_capable_helperは子user namespace内の権限を祖先に適用しない。Bounding Set非ゼロは現在のEffective権限の存在を意味しない。
- [no_new_privs](https://github.com/torvalds/linux/blob/v7.0/Documentation/userspace-api/no_new_privs.rst) はexecによる権限獲得を制限する。子user namespace作成などexec以外のあらゆる変化を禁止するという意味ではない。
- Chromium [port_util.cc](https://github.com/chromium/chromium/blob/161.0.8219.4/net/base/port_util.cc) は22番ポートを制限する。ERR_UNSAFE_PORTはネットワーク到達不能の証拠にしない。

レビューした基準はupstream v7.0と固定Chromium版。GCP配布カーネルの全パッチを独立監査したとの主張ではない。実装の対象プロファイルはrelease=7.0.0-1022-gcp、Linux x64、cap_last_cap=40に固定し、/proc/versionも取得してreleaseとの整合を確認する。他のreleaseやCapability追加は自動許容せず再レビューする。

## Capabilityとnamespaceの条件

- 外側Node：Prm/Eff/Inh/Bnd/Ambが全0。開始時と終了時に確認する。NNP=1、Seccomp=2、AppArmor docker-default (enforce)、network none等の既存条件も維持する。
- 全観測renderer：Prm/Eff/Inh/Ambが全0、NNP=1。Capability文字列は16桁hexで検証し、BigIntで処理する。欠落・不正形式は不合格。
- rendererのBndは0または000001ffffffffffに限定する。後者を許容するには、次の条件すべてが必要。部分マスク、未知ビット、別cap_last_capは安全と推測せず不合格。
  - 上記レビュー済みカーネル条件とcap_last_capが一致。
  - 外側の5集合が0かつNNP=1。rendererの4集合が0かつNNP=1。
  - UID/GIDのreal/effective/saved/fs値がそれぞれ一致し非0。rendererも外側と同じ観測ID。
  - UID/GIDマップがそれぞれ、その非root IDから同じ外側IDへの1行・長さ1のマッピング。内部ID 0、複数行、広い範囲、別ID、欠落は拒否する。
  - user namespaceがカーネルの親情報で外側の子孫と確認できる。
  - 従来の独立したuser/PID/net namespace、入れ子PID、追加Seccompフィルターの検査も成功。
  - 親情報の採取前後でPID開始時刻、資格情報、UID/GIDマップ、namespaceが安定。

Bnd=0の場合でも、他のv2検査を免除しない。カーネル条件やnamespace親情報を含む検査はすべて成功が必要。

## namespace親情報の取得

既存イメージのutil-linuxを、同じ非root・Capability全0・NNP条件で実行する。新しいnpm/native/Python/Go依存、setns、権限追加は使わない。

```sh
/usr/bin/lsns --type user --tree=parent --json --output NS,PNS,TYPE
```

util-linux [v2.38.1 lsns.c](https://github.com/util-linux/util-linux/blob/v2.38.1/sys-utils/lsns.c) のPNS取得は、namespace FDへのNS_GET_PARENT ioctlとfstatに基づく。tree=parentはプロセスを持たない中間namespaceの情報取得にも使う。実装はNS/PNS/TYPEだけを保存し、コマンド名等は保存しない。

PNSの明示的な辺をrendererのuser namespaceからたどり、外側user namespaceに到達することを確認する。JSONのchildren構造、namespace inodeの相違、PPidやプロセス系譜から親を推測しない。

PNS=0/null/欠落、途中の辺の欠落、競合、循環、別namespaceへの到達、lsns不在・未対応・権限拒否・timeoutは証拠不足。カーネルは既存権限で見せられない親情報を拒否し得る。その場合は停止し、CAP_SYS_ADMINやSYS_PTRACE等を足したり、PNS=0を適当な親へ置き換えたりしない。

親情報の前後にrendererの/proc情報を採取する。PID開始時刻等が変わった場合も証拠不足。これは読み取りスナップショットであり、プロセス全生存期間を形式的に証明するものではない。

renderer検査で証拠不足があれば、後続のブラウザー通信検査に進まず停止する。したがって、その実行で後続検査が未実施でも成功と解釈しない。

## 通信の条件

NodeはVMの22番検査を維持する。Chromiumは同じVMの443番を検査する。外部IPv4/IPv6、GCPメタデータの宛先と他の既存隔離条件は変更しない。VMに新しいサービスや許可ルールを作る必要はない。

- Node：ENETUNREACH／EHOSTUNREACHだけを到達不能として認める。
- Chromium：ERR_ADDRESS_UNREACHABLE／ERR_NETWORK_UNREACHABLE／ERR_INTERNET_DISCONNECTEDだけを認める。
- ERR_UNSAFE_PORT、timeout、接続拒否、TLS／証明書エラーは不合格。複数エラーを含む場合も先頭のネットワークエラーを判定し、後続文字列で成功にしない。
- ポート制限を変更するフラグは追加しない。実引数にexplicitly-allowed-portsがあっても不合格。

## GCPでの再検証

1. 過去のBaseline/Candidateディレクトリと原本ログを保存する。作業ツリーがcleanであることを確認し、phase1-sandboxの最新修正を取得する。
2. `node --test spikes/sandbox-phase1/*.test.mjs`、各mjsの構文チェック、`npm run check` を実行する。
3. 読取専用で `uname -r`、`cat /proc/sys/kernel/cap_last_cap` を確認する。期待値は7.0.0-1022-gcpと40。ホストの値を書き換えない。lsnsはコンテナイメージ側で使用し、ホストの同名ツールの出力で代用しない。
4. 下記の新規出力先でprepare→Baseline→Candidateを行う。イメージ・依存物・ブラウザーキャッシュは前回と同じ確認済み入力を使う。変数は既存READMEの手順で設定する。

```sh
node spikes/sandbox-phase1/run.mjs prepare \
  --out "$HOME/playhelmer-phase1-v2-policy"

node spikes/sandbox-phase1/run.mjs run \
  --bundle "$HOME/playhelmer-phase1-v2-policy" --policy baseline \
  --image "$phase1_image" --deps "$phase1_deps" --browsers "$phase1_browsers" \
  --host-ip 10.10.0.2 --out "$HOME/playhelmer-phase1-v2-baseline-run"

node spikes/sandbox-phase1/run.mjs run \
  --bundle "$HOME/playhelmer-phase1-v2-policy" --policy candidate \
  --image "$phase1_image" --deps "$phase1_deps" --browsers "$phase1_browsers" \
  --host-ip 10.10.0.2 --out "$HOME/playhelmer-phase1-v2-candidate-run"
```

Baselineのusernsプローブでの停止は比較結果として保持する。Candidateでは新しいacceptanceVersion、CapInh、GIDマップ、kernel/capLastCap、namespaceParentsのNS/PNS辺、user-namespace-descendant、bounding-set、observation-stableを確認する。PNSが取れなければ失敗ログを持ち帰る。

NodeのVM-SSHと、ChromiumのVM-HTTPSが別検査になっていることを確認する。Candidateの終了値0、result=PASS、全検査成功、コンテナ削除が必要。修正版もGCPで実測するまでは成立性未確認であり、フェーズ2へ進まない。

既定・候補Seccomp JSON、追加7ルール、AppArmor、Dockerの隔離オプションは変更していない。既定SHA256は6416b47770785a41ac59073cdc77d9fe98517df2799dc83ef207e622de3053f6、候補SHA256は4dc81c0d5fd1e5fa16309c06877b5742d1dbff6f74f142966d017e502ad39af0。

> **現状の補足**：上記の未確認記述は作成当時の履歴。549136f phase1-v2は2026-12-29にGCP受入条件を満たしたとユーザーが報告済み。Codexによる原本照合は未実施。[GCP台帳](GCP-RESULTS.ja.md)を参照。
