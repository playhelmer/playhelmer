# 評価環境の要件・保証差分案と受入トレーサビリティ

## 1. 文書の位置付けと承認状態

**レビュー用の差分案。変更要件の正式採用・フェーズ2実装の承認ではない。** ユーザーが今回承認したのは、記録整理と要件差分の文書化のみ。既存requirements.md、design.md、tasks.md、spec.json、正式測定計画の本文・承認状態・完了マークは変更しない。既存6章の製品要件を、ネットワークの実装都合で弱めない。

承認済みの技術スパイクとphase1-v2受入条件は維持する。新しいモデル通信仲介は候補であり未採用。以下のER-IDは評価環境の契約候補の識別子で、正式製品要件番号の追加ではない。次の要件差分レビューで採否を決め、その後に設計、タスク、実装の順で承認を得る。

記録の基点は549136f8f9421ea66884b2e1b829bb87e6b3d1f3。[GCP台帳](../../../spikes/sandbox-phase1/GCP-RESULTS.ja.md) ではcf2f72eのFAILを維持し、2026-12-29の549136f phase1-v2合格をユーザー報告として新規記録。Codexは原本未確認。

## 2. 既存の約束と今回の差分

| 差分ID | 既存の根拠 | 新環境の事実・候補 | 保持する約束／必要なレビュー |
| --- | --- | --- | --- |
| D-01 | design「ブラウザー操作境界」、task 1.4、spikes/isolated.sh | 旧環境はIPv4 OUTPUTの例外として127.0.0.1:18765とESTABLISHEDを許可。network noneはlo内の別ポートも許可 | 同等置換ではない。requirements 6.1/6.3は18765の数値指定ではなくAI操作先の限定なので維持。環境側のport限定保証変更は設計レビュー対象 |
| D-02 | requirements 6.1〜6.4、design同節 | Dockerは外向きIP経路、Chromium sandboxはrendererの権限／namespace。どちらもHTTP origin・method・payload・Locationを認可しない | PetclinicのPage/contextガード、転送前検査、登録状態制御を残す。Dockerだけで6章を満たしたと言わない |
| D-03 | design「実モデル接続例」、examples/petclinic/openai-model.ts | 現在はNodeから固定providerへ直接fetch。network noneの全プロセスからは到達不可 | 実モデル評価の経路を別契約とする。仲介は詳細設計レビュー待ち |
| D-04 | requirements 6.2/6.4、design「セキュリティ」、setup.md | 既存例はNode環境にキーを置く。現行通常Chromium launchでは環境の非継承を保証していない。fetcherにはAuthorizationを含む要求を渡す | 仲介へfetcherを差し替えるだけではcredential分離にならない。キーを仲介側に限定する候補と既存例の環境漏えい検査が必要 |
| D-05 | requirements公開API方針・5.1/5.2、design責任境界 | 共通コアへDocker、UID、IPC、provider credentialを入れる必要は確認されていない | 同じagent.act/assert・Page・進捗・証跡・reporterを維持。差分は原則評価ハーネス／導入例に閉じる |
| D-06 | requirements 5.3〜5.5、design「独立エクスポート」 | 現行出力は旧unshare/iptables起動素材。新方式への統合は未実装 | 独立出力の依存変更と移植性を別途確認。仲介・キー・PlayHelmerを出力の実行依存にしない。既存出力は明示再出力まで不変 |
| D-07 | requirements 4.1〜4.5、tasks 5.2/5.3、測定計画 | phase1-v2は条件変更後の新runを要求。新環境の正式測定は未実施 | 過去のFAILと欠測を保持。新しい環境profile・測定計画版を測定前に固定する |

旧方式も「許可ポート上の任意プロトコル／背景業務操作まで安全」の保証ではない。新方式のloopback許可は同一コンテナ内に限るが、そこに管理APIや仲介TCPリスナーを置けば到達可能となる。CORSやrouteで拒否しても、nativeコードや直接Node接続への環境側port隔離の代わりにはならない。

## 3. 責務と保証の分担

| 主体 | 所有する責務 | 所有しない／証明しないこと |
| --- | --- | --- |
| 共通コア | 本文・契約・AI方針・進捗・判定・証跡・Encore公開条件 | Docker、GCP、OS権限、broker運用、provider認証 |
| Petclinic対象実装 | origin/method/path/payload/Location、登録の状態、UI観測と送信許可、対象固有の独立セットアップ | OS全通信遮断、任意の未信頼コードを同一Node内で隔離すること |
| Playwright統合 | Page/TestInfo/fixture/reporter、通常テストとの共存 | 別プロセスの信頼性やbroker認証の自動保証 |
| Chromium sandbox | rendererのnamespace、Capability削減、追加Seccomp等 | 外側Node・Javaの隔離、モデル送信の認可、DOM由来の指示の正当性 |
| Docker評価ハーネス | 外側の最小権限・RO mount・寿命・network none・監査証拠 | 同じloのポート限定、正しい業務操作、IPCも含む完全な無通信 |
| モデル仲介候補 | 許可済みrun/operation/入力/宛先/予算の認可、credential、実要求の監査 | モデルの意味判断の正しさ、汎用proxy、製品全体の実行判断 |

独立エクスポートの契約は標準Playwrightによる実行であり、環境ハーネスを共通コアの必須依存にしない。必要な外部セットアップを利用者へ明示する方針は保持する。

## 4. 評価環境の要件差分候補（未採用）

以下はレビュー対象。既存製品要件を置換せず、その実証環境の契約を明確にする。

| ID | EARS形式の契約候補 | 所有者 |
| --- | --- | --- |
| ER-01 | When 評価を開始するとき, the 評価ハーネス shall 実行profile、コード・イメージ・ポリシー・受入条件の版、許可対象と通信範囲を固定し記録する。 | 評価運用 |
| ER-02 | While モデル呼出しなしの評価を行う間, the 評価ハーネス shall 外向きIP経路を与えず、provider credentialとモデル仲介への接続能力を渡さず、loopback全許可という境界を明示する。 | 評価運用 |
| ER-03 | If 旧18765限定の保証が必要な試験を新profileへ移すなら, then the 評価所有者 shall その保証を別の実証済み制御で維持するか、保証差分の設計承認を得るまで当該試験の同等性を宣言しない。 | 評価／対象 |
| ER-04 | While AI・Encoreを実行する間, the 対象実装 shall 既存6章の操作先・送信データ・書込許可の制限を維持し、環境側隔離だけを代替としない。 | 対象実装 |
| ER-05 | When sandbox付き評価を開始するとき, the 評価ハーネス shall 外側とrendererの実効条件をphase1-v2に従って確認し、証拠不足なら停止する。 | 評価運用 |
| ER-06 | While 実モデル評価を行う間, the 評価モデル接続 shall 承認済みのrunとinterpret/proposeの操作にのみモデル要求を認め、任意のURL・header・転送要求を受け付けない。 | 仲介候補 |
| ER-07 | While Chromium・対象アプリ・未信頼評価コードを実行する間, the 評価所有者 shall それらへprovider credentialや仲介の接続能力を与えず、仲介への不正要求がprovider接続・credential読取より前に拒否される構成を要求する。 | 評価運用／仲介 |
| ER-08 | When モデルへデータを送るとき, the 評価モデル接続 shall 6.2の許可項目だけを送信し、ページや生成コードの指示による宛先・データ範囲・ツール権限の拡張を拒否する。 | 対象／仲介 |
| ER-09 | While AIが無効、またはAI有効でも有効Encoreだけで全体を完遂する間, the 評価モデル接続 shall 接続生成・providerキー読取・HTTP要求をすべて0に保つ。 | 既存方針／接続 |
| ER-10 | If 認可・通信・期限・応答の確認を完遂できないなら, then the 評価モデル接続 shall 安全でない再送・直接APIへのfallbackをせず、既存の判定不能・停止・計測契約へ失敗を返す。 | 接続／評価運用 |
| ER-11 | When 新構成へ統合するとき, the 導入例 shall 共通コアのAPI・依存方向と標準Page/fixture/reportの意味を維持し、必要な設定差分だけを明示する。 | 導入例 |
| ER-12 | When 独立出力を実行するとき, the 出力セットアップ shall PlayHelmer・仲介・provider credentialを実行依存にせず、再出力前の既存資産を変更しない。 | 対象固有の出力 |
| ER-13 | When 評価結果を記録するとき, the 評価所有者 shall 層別の成否・未実施・欠測を元のrunへ対応付け、後続の成功や条件変更で過去の失敗を上書きしない。 | 評価運用 |

ER-07の「利用できない」は未実装の受入義務。今回証明した保証ではない。同一Nodeプロセスに任意の未信頼コードを置く構成は、この義務を満たす候補にしない。詳細は [モデル境界案](evaluation-model-boundary-options.md)。

## 5. 四つの実行構成

| profile | 現状 | 変更候補・通信・credential | 判定の前提 |
| --- | --- | --- | --- |
| DEV 通常開発 | Dev Container、npm/ブラウザー取得、18765/18766 forwarding、通常Playwright | 開発用ネットワークは維持。評価のnetwork noneや仲介を通常開発の必須条件にしない。credentialは明示許可された開発経路のみ | 評価sandboxやport制限の合格証拠に流用しない |
| OFFLINE モデル呼出しなし評価 | phase1は固定ページの専用スモークのみ。Petclinic統合は未実装 | 使い捨てnetwork none内の専用Petclinic/H2＋Node＋sandbox Chromium。credential/仲介能力なし。lo全許可。既存AI無効・有効Encoreの計数ゼロを検証 | GCP v2＋fixture＋同一Page/report＋ガード・ゼロ計数の統合試験が必要 |
| LIVE 実モデル評価 | 既存例はNodeから直接固定providerへ接続。新offline環境の到達性なし | [設計候補](evaluation-model-boundary-options.md) の信頼された制御主体・限定IPC・外側仲介。browser/target側はnetwork none、providerキーは仲介側だけ。接続方式未採用 | 詳細設計・不正利用拒否・非伝播・計測互換性・費用の承認前は実行不可 |
| EXPORT 独立出力 | 標準Playwright＋固定Petclinic/JDKと旧isolated起動素材 | 新profile採用なら起動素材/依存/文書を明示して再出力。モデル仲介や製品内サービスは不要 | clean環境で正負の試験、キー/HTTPゼロ、hash不変、標準ランナーでの再現が必要 |

準備時の依存取得・JARビルドは本体試験と分離する。OFFLINE/EXPORTにネットワークがないことだけでは「接続生成もキー読取も0」を証明しない。LIVEのIPCを追加すれば「network noneだから外部への通信路が一切ない」という表現は使えない。

## 6. 変更案と受入試験のトレーサビリティ

EA-IDは将来の受入試験候補で、テストファイルを追加済みという意味ではない。

| ER / 差分 | 既存要件・task | EA-ID / 必要な証拠 | 現在の対応・不足 |
| --- | --- | --- | --- |
| ER-01/13、D-07 | 4.1〜4.5、task 5.3 | EA-01 profile/版/原本対応、旧FAIL不変、新runの欠測記録 | GCP台帳・v2・VALIDATIONあり。正式5.3は未実施 |
| ER-02/03、D-01 | 6.1/6.3、task 1.4・5.2、designブラウザー操作境界 | EA-02 raw Node/browserで外部拒否とlo:18765/別ポートの到達性を別観測。routeを外した試験で新保証を明示 | network.mjs／旧spikes/network.ts最終別ポート拒否は同等でない。新fixtureでの別ポート観測は未実装 |
| ER-04、D-02 | 6.1〜6.4、task 1.4/5.2 | EA-03 origin/method/payload/Locationのガード、SW遮断、Worker/WS等の前提違反時停止と観測限界、routeなしの環境試験を分離 | 既存Petclinic統合・openai-model単体を新profileで再実証する必要 |
| ER-05、D-02 | designの実行環境前提、4.3、task 1.4 | EA-04 phase1-v2の外側/renderer/PNS/mask/SSHとHTTPS別検査、証拠欠落の停止 | evidence/namespace-proof/network/isolationのNode試験あり。549136f GCP合格はユーザー報告済み。原本未確認 |
| ER-06/07、D-03/04 | 6.2/6.4、task 5.2の再検証 | EA-05 非認可browser/Java/untrusted Nodeからbroker到達・FD/キー取得を試み拒否。偽run/operation/宛先/リプレイ拒否でprovider呼出0 | 未実装。詳細設計レビューが必要 |
| ER-08、D-04 | 6.2/6.4、task 1.5/3.1/5.2 | EA-06 strict DTO・入力範囲・認証値非ログ、ページ指示やURL変形でもprovider設定不変 | 既存openai-model単体は部分証拠。IPC／主体隔離の証拠ではない |
| ER-09、D-03 | 2.2/2.3、task 3.4/3.5/4.3/5.3 | EA-07 AI無効時のhit/欠落/停止と、AI有効でも有効Encoreだけで完遂した場合は接続生成/credential read/HTTP全0。AI有効の欠落/停止からの許可された引継ぎは正しく呼出を計上する対照試験 | 既存lazy接続回帰を維持。仲介側でも照合する試験が未実装 |
| ER-10、D-03 | 3.6、4.3/4.5、task 2.4/5.2 | EA-08 モデルの期限/EOF/認証失敗/拒否は主に4.3の判定不能へ写像。3.6は業務書込の成否不明をモデル失敗で解消・再送しない対応。停止後要求0、再送なし、利用量欠測保持 | 既存provider試験あり。IPCとライフサイクルの追加設計が必要 |
| ER-11、D-05 | 公開API方針、5.1/5.2 | EA-09 Page/context同一性、fixture/teardown/report、直接・推移依存、既存単体/標準spec互換性 | src/fixture.ts、tests/dependency-boundary.test.ts等。新profile統合未実装 |
| ER-12、D-06 | 5.3/5.4/5.5、task 5.1/5.2 | EA-10 clean出力でPlayHelmer/仲介/キーなし、正常・意図的不一致、全ファイルhash保持 | src/petclinic/export.ts、tests/export.test.ts、既存独立試験あり。新起動素材は未実装 |
| ER-01/09/13、D-07 | task 5.3、tests/mvp-acceptance-plan.md | EA-11 新plan/profile固定、手動・初回・再演・引継ぎ・独立の証跡、費用判断、モデルゼロ・欠測の集計 | 今回の環境スモークは測定値に数えない |

製品の **要件5.3（独立資産の提供）** と **タスク5.3（正式MVP測定）** は異なる。既存task 1.4/5.2の完了は当時の環境の証拠で、新環境の再検証完了を意味しない。

## 7. 次の段階承認と未解決事項

2026-12-29のGCP合格報告、任意未信頼NodeのMVP範囲外の方向、2-A/2-B独立分割と正式5.3の依存は [再レビュー案](phase2-review-split.md) を参照。仲介の詳細設計確定前でも、2-Aは別途承認後に独立して進める候補とする。

1. 要件差分レビュー：ER-01〜13の採否、lo内の到達許容と旧port制限の扱い、未信頼コードの範囲、四profileの条件を確認する。今回の文書化承認を、この採用承認に流用しない。
2. 要件採用後の詳細設計レビュー：接続方式、OS主体・proc/FD/mountの分離、モデル/ブラウザー両チャネル、credentialの出入り、失敗・予算・計測、互換性を固定する。モデル仲介の正式採用はこのレビュー後。
3. 設計採用後に実装タスクと受入計画変更を作成・承認する。spec.jsonの承認メタデータは変更差分の段階を明示して更新し、古いapproved=trueを新案の承認と扱わない。自動承認フラグは使わない。
4. 2-Aと2-Bのタスク・実装は別々に承認を得る。正式5.3は両者の統合完了後とする。実モデル費用・API実行、ホスト設定変更、push/PR/マージはそれぞれ別の承認対象。正式測定の条件は開始前に固定する。

未解決：v2 GCP原本の独立照合、選択する保証profile、broker接続/認可と脅威範囲、標準Playwrightの跨境界接続互換性、既存実モデル例の環境非伝播、独立出力依存、測定条件。これらが未決の間は仲介の不正利用防止を実証済みと記録しない。
