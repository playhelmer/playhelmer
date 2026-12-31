# フェーズ1 GCP実環境検証の記録台帳

## 状態と証拠の区分

この台帳は本会話で受領したユーザー報告を整理したもの。CodexがGCPへ接続して追試した記録でも、原本ログの代替でもない。未提示の日時・run ID・コンテナID・原本hashを補完しない。過去の失敗を新条件で成功へ変更しない。実装・単体試験の成功、GCPでの個別成功、環境全体の受入、正式MVP測定を区別する。

**ユーザー報告ではphase1-v2のGCP受入条件は2026年12月29日に成立した。** 対象は549136f8f9421ea66884b2e1b829bb87e6b3d1f3。Codexは原本ログを参照しておらず、独立照合は未実施。タスク5.3の正式測定は未実施。この文書化によって状態を進めない。

## 共通の報告環境

| 項目 | ユーザー報告値 |
| --- | --- |
| GCP | e2-standard-4、4 vCPU、16 GB RAM、ディスク100 GB |
| OS / kernel | Ubuntu 24.04.5 LTS / 7.0.0-1022-gcp |
| Docker | Engine 29.10.2 |
| Playwright / Chromium | 1.66.1 / Headless Shell rev 1260。実行時161.0.8219.4の確認はGCP-04-C |
| イメージ・既存環境 | 既存Dev Containerイメージを再利用。前回の報告時点でホスト設定・開発用コンテナを変更していない |
| 検査宛先 | VM 10.10.0.2、外部IPv4/IPv6、後続スモークではGCPメタデータを含む |

各実行で同じ版・イメージdigestだったと無条件に推定しない。厳密な再現には各原本のmanifest、container.json、state.json、stdout/stderr、実行ファイルhashとの対応が必要。

## 時系列台帳

以下の記録IDは文書整理用で、GCP側の実run IDではない。

| 記録ID / 対象HEAD | 受領した結果 | 未実施・停止点 | 判定の扱い |
| --- | --- | --- | --- |
| GCP-01 / 8476b853209209bcd16316d9e815780bbf96fd8e | 非root・network none・cap-drop ALL・NNP・read-onlyで起動。loのみ、ルートなし、外側CapPrm/Eff/Bnd/Amb=0。Nodeのloopback成功、VM:22・外部IPv4/IPv6はENETUNREACH | chromiumSandbox:trueで実行ファイル起動後No usable sandbox!、SIGTRAP。ページ・Petclinic・実行時版・再ビルド・5.3未実施 | ネットワークの指定経路は成功。sandbox初期化は失敗、直接原因未確定 |
| GCP-02 / a927b199c595e62433f4201b741cb88b50115650 | 既定・候補ポリシー生成成功、期待SHA256一致。実SecurityOptionsはname=apparmor,profile=defaultと組込Seccomp | 事前チェックの完全一致バグでコンテナ作成前にbaseline exit=1 | 実行環境の不成立とは判定しない。Baseline/Candidate実行は未実施 |
| GCP-03 / 1c07dda9cd6b50221c4f95517fe59b92666afeaf | Node試験26件、事前チェック成功。診断コンテナはcreated、AppArmorProfile空欄。他の隔離設定と3件のRO bindは報告どおり。診断コンテナは未起動で削除、終了値0 | 作成時メタデータを実行時適用証拠と扱った検査でbaseline exit=1 | 検証ランナーの問題。ブラウザー実行の合否は未判定 |
| GCP-04-B / cf2f72e6f701475b26a4e04844330d9728936096 | Node試験42件、作成時構成17項目成功。AppArmor enforce、外側の報告4集合=0、NNP=1、Seccomp=2、Nodeのloopbackと指定外通信遮断成功 | userns probeがOperation not permitted、exit=1。Chromium起動前に停止 | 想定どおりのBaseline比較結果。Candidate全体の合格証拠ではない |
| GCP-04-C / 同上 | 構成17項目成功。userns probe、sandbox付きChromium、表示、renderer存在、異なるuser/PID/net namespace・UIDマップ・追加Seccomp成功。Node全通信、ブラウザーの外部IPv4/IPv6・メタデータ遮断、外側事後状態の維持成功 | renderer CapBnd=000001ffffffffffで旧条件に不一致。ブラウザーVM:22はERR_UNSAFE_PORT。exit=1、FAIL_OR_INSUFFICIENT_EVIDENCE | 2件の不合格を保持。inode相違をnamespace親子関係の証明にはしない |
| GCP-05 / 549136f8f9421ea66884b2e1b829bb87e6b3d1f3 | 2026-12-29のユーザー報告：単体70/70 PASS、Baselineは想定どおりexit=1、Candidate全検査PASS・exit=0。renderer PNS連鎖、UID/GIDマップ、追加Seccomp、Node/Chromiumの指定通信遮断、両コンテナ削除を確認 | Codexによる原本照合未実施。run ID、実行時刻、各生値、原本保存先・hash、image digestは未提示 | phase1-v2受入条件成立とのユーザー報告。正式5.3やPetclinic統合の成功ではない |

GCP-01のカーネルログtrap int3と、以前VM本体のunshareで確認したAppArmor sys_admin拒否は別の観測。前者だけから拒否元を確定しない。

GCP-04-Cの詳細抜粋は [報告要約JSON](observations/cf2f72e-gcp-reported.json)。未報告のCapInh・GIDマップ・PNSはnullのまま保持する。ブラウザー実行ファイルSHA256は `f97d08df3502f909fdcaec1d608ae12b3e0e9b461aa9414e6335a43aa1c764ad`。

## 固定ポリシーと変更履歴

| 項目 | 固定値・区分 |
| --- | --- |
| 既定Seccomp SHA256 | 6416b47770785a41ac59073cdc77d9fe98517df2799dc83ef207e622de3053f6 |
| 候補Seccomp SHA256 | 4dc81c0d5fd1e5fa16309c06877b5742d1dbff6f74f142966d017e502ad39af0 |
| 候補差分 | 限定clone×5、userns用unshare×1、chroot×1。出典は [SOURCE](seccomp/SOURCE.ja.md) |
| 1c07dda | DockerのAppArmor情報表現を事前チェックが受容する修正 |
| cf2f72e | 作成時要求と実行時enforceの分離、期待/実測の個別記録 |
| 549136f | 承認済みphase1-v2。Capability判定の分離、PNS観測、ブラウザーVM:443、旧結果再解釈禁止 |

phase1-v2は [ACCEPTANCE-v2](ACCEPTANCE-v2.ja.md) に固定。旧ログへ追加項目を推定で埋めず、新しい出力先で実行する。環境バージョンが変わった場合の再レビューも必要。

## Cloudの証拠と未達項目

549136fのCloud確認はフェーズ1 Node試験70件、既存単体129件、構文・型・差分チェック成功。Cloudのkernel 6.18.64／Docker 29.9.2 rootlessはGCPと異なる。readonly lsnsのJSON取得を確認したが、GCP rendererのPNS連鎖取得は証明していない。

未達項目はv2 GCP原本の独立照合、Petclinic fixture統合、既存起動経路のsandbox設定、独立出力の新環境での実行、再ビルド・再現性、モデル仲介設計、正式MVP測定。スモークの固定ページをPetclinic試験の成功に読み替えない。

## 今後の証拠の対応付け

後続runの原本を受領した際は、実run ID、実行日時、コードHEAD、イメージdigest、ポリシーhash、acceptanceVersion、kernel/build/cap_last_cap、ブラウザーhash、終了値、各検査の結果、cleanup、原本の保存先とhashを別行へ追加する。未提示の欄は未報告として残す。共有時はcredential、raw API payload、個人情報を添付しない。
