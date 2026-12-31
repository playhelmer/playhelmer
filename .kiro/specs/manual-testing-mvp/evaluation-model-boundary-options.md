# 評価用モデル通信仲介の設計候補と未解決境界

## 1. 状態・前提

**候補の比較資料。正式採用、詳細設計完了、実装・実API実行の承認を意味しない。** 要件差分ER-06〜10は [差分案](evaluation-environment-delta.md) のレビュー対象。仲介が存在する、または不正利用を防げると実証した記録ではない。まず要件差分の承認、その後に詳細設計レビューで方式を選ぶ。

共通コアや公開APIを維持し、評価運用固有のIPC・Docker・GCP・credentialをコアへ持ち込まない方針を推奨する。既存のagent.act/assert、同じPage/context、進捗・証跡・Encore、Playwrightレポートの意味は保持する。これを満たせない構成は差分を提示して再レビューし、環境改善を理由に製品責務を黙って拡張しない。

## 2. 既存実装との接続点と限界

- 実際の対象側契約は `src/petclinic/target.ts` のPetclinicModel.interpret/propose。導入例のfixturesからモデルを注入し、共通実行はExecutionTargetを扱う。
- `src/fixture.ts` は既存PageとTestInfo/進捗/証跡を対象へ渡す。共通コアへbroker URLや認証を追加する必要性は現時点で確認されていない。
- `examples/petclinic/openai-model.ts` のcreateOpenAIModelはapiKey/fetcherを受ける。ただしキーを読んでAuthorizationを組み立てた後にfetcherへ渡す。**fetcherをIPC転送へ差し替えるだけでは、キーをrunnerから隔離できない。**
- 同ファイルのprovider実装は固定URL/model、strict schema、store:false、toolsなし、redirect拒否、HTTP再試行なし、40要求/各20秒等の予算・abort・分類・利用量計数を持つ。これらの意味を仲介越しにも維持する必要がある。
- 現行実モデル手順はNode環境のOPENAI_API_KEYを使う。通常のplaywright.config.tsにはlaunchOptions.envの制限がなく、Playwrightの既定では親環境を継承するため、ブラウザーへのキー非伝播が保証済みとは言えない。Java子プロセスはspikes/clinic.tsでLANGだけに制限されているが、これをブラウザーや任意の子execに一般化しない。
- phase1スモークはenv -iで環境を絞るが、これは新しい実モデル例・既存fixture・独立出力へ反映済みではない。

接続の第一候補は、導入例／評価ハーネス側に既存PetclinicModelを満たすfacadeを置き、provider実装とキー読取を仲介側へ移す構成。ただしprogress、AbortSignal、失敗型、期限・計数の写像は未設計であり、型が同じだけで互換性を証明しない。provider依存を対象・例の外へ逆流させない。

## 3. 信頼境界と脅威主体

| 主体 | 信頼・能力 | 仲介への扱い |
| --- | --- | --- |
| H0 環境所有者／起動監督 | イメージ、run/シナリオ、OS主体、チャネルと寿命を設定する信頼主体 | 認可状態の正本を作る。Docker socketを他主体へ渡さない |
| C0 信頼されたNode制御 | 既存コア・対象の決定的ガード・Playwrightドライバーと許可済み入力作成 | 許可runの型付きinterpret/proposeだけを使用。providerキーを持たない候補 |
| B0 モデル仲介 | provider接続・認証・認可・予算を所有する信頼主体 | 固定provider要求を構築する。ブラウザー操作や一般proxyを受け持たない |
| U0 Chromium／rendererと画面内容 | 未信頼。JSだけでなく、そのネイティブプロセスからの不正接続も脅威に含める候補 | socket/FD/session credential/providerキーを渡さない。sandboxだけに依存してアクセスを許さない |
| U1 Petclinic等の対象コード | 未信頼プロセスとして扱う候補。UIから受け取る入力も信頼しない | 共有loや共有ファイルを介してB0へ接続できないことが必要 |
| U2 任意の未信頼Nodeプログラム | 汎用的な安全実行基盤はMVP必須範囲外とする方向でレビュー。C0と同一プロセスでは隔離できない | 未検証・改変された生成コードを実行対象にしない。将来U2を扱うなら別途仕様・設計・承認が必要 |
| P 外部provider／モデル応答 | 承認した最小データの送信先。応答内容は判定の権威ではない | schema検査と既存の対象・実行ガードを通す |

H0の侵害、カーネル／container runtimeの脆弱性を防ぎ切ったという保証はしない。何を未信頼コードとして実行可能にするかは要件レビューで固定する。既存の有限テンプレート・根拠検証済みEncoreと任意Nodeプログラムは区別する。

## 4. 接続方式の候補比較

| 候補 | 方式・利点 | 必須の境界・不成立条件 | 評価 |
| --- | --- | --- | --- |
| A 共有TCP/UDS | loopback HTTPまたは共有mountのUnix socketへrunnerが接続。既存fetcherへつなぎやすい | 同じlo・UID・mountの対象コードからも到達できる。path秘匿、CORS、tokenだけではcredential/呼出し口を保護できない。fetcherへAuthorizationが渡る問題も残る | ER-07の強い保証には不適合。このまま採用しない |
| B 制御主体を分離しprivate IPC | C0/B0をU0/U1/U2と別のOS主体・隔離境界へ置く。H0がC0だけへper-runのpipe/socketpair等の能力を渡す | 全不要execでFDを閉じ、proc/FD・ptrace・signals・mountを跨ぐ取得を防ぐ。browserとtargetはモデルsocket/FD/keyを持たない。別プロセスであるだけ、同じUIDであるだけでは不十分 | 詳細設計へ進める候補。未採用。既存Page/APIと跨境界の接続を実証する必要 |
| C 同一評価環境内で複数OS主体 | 同じ専用環境に置きつつUID/namespace/mount/IPCアクセスを分離する。既存ローカルPlaywright経路に近づけられる可能性 | 今の単一vscode実行だけでは成立しない。既存権限の非root起動とFD非伝播を満たす起動方法、proc/FS保護を別途設計。特権・包括的SYS_ADMIN、SUIDやホスト設定緩和で補わない | 比較候補。共有kernel・可視性・起動経路が複雑で高リスク |

B/Cは「実現済み」「最小変更で実現可能」とは断定しない。難しければ実モデル評価を保留する。Aの保証を名称だけ変えて採用しない。既存環境を維持するOFFLINE経路は、B/Cが未決でも仲介なしで切り分けられる。

概念図はBの候補であり、接続方式を確定するものではない。

```mermaid
flowchart LR
  subgraph Control[信頼された制御領域・詳細配置は未決]
    H[H0 起動監督]
    C[C0 Node / Playwright / 既存コア / 例用facade]
    B[B0 限定RPC仲介 / provider credential]
    H -->|runと接続能力を固定| C
    H -->|認可・予算を固定| B
    C -->|private per-run IPC| B
  end
  subgraph Offline[未信頼領域・network noneを維持]
    W[U0 Chromium sandbox]
    A[U1 対象アプリ / H2]
    X[U2 任意コードを許す場合の隔離worker]
    W -->|対象UIのloopback通信| A
  end
  C -->|専用browser制御チャネル・未設計| W
  B -->|固定provider / TLS| P[外部provider]
  W -.->|仲介への能力を渡さない| B
  A -.->|仲介への能力を渡さない| B
  X -.->|仲介への能力を渡さない| B
```

別OS主体へC0を移す場合、Playwrightのbrowser接続だけでなく、Node側route.fetchから隔離内Petclinicへ到達する経路も必要。標準connectOptions/connect等の適用可能性、routing/trace/fixtureの同一性、localhost origin、アプリ向け転送をモデル向け汎用proxyにしない方法を研究する。browser制御チャネルは大きな操作権限を持つ別の能力なので、モデルIPCと共用せず、未信頼主体に公開しない。明示されていないホストport公開やforwardingを実装しない。

network noneの保証はIPインターフェースと経路に対するもの。pipe/UDS/stdio/明示的なrelayは別の通信路で、追加時点で新しい信頼境界になる。「network noneなのにモデルへ接続できる」だけで隔離を証明したことにはならない。

## 5. RPC・認可・認証情報の詳細設計課題

以下は候補B/Cが満たすべき検討項目で、ワイヤー形式やサービスを今回実装するものではない。

1. **固定operation**：interpret/propose以外を拒否。provider URL/model/header/schema/tools/store/retry方針はB0が構築し、クライアントから任意URL、Authorization、CONNECT、生のprovider JSON、任意prompt列を転送させない。
2. **runへの拘束**：H0が開始前に許可したシナリオ・run・呼出し/step・AI方針・予算をB0へ設定。ページやクライアントの自己申告だけで認可を追加しない。要求の順序、nonce/要求ID、重複、期限切れ、run終了・取り消しを検証する。
3. **入力の最小化**：C0が凍結済みシナリオと既存の限定観測からDTOを構築し、B0もフィールド・長さ・個数・参照を検証。Page、関数、process.env、ファイル、Cookie/headers、HTML全文、画像/trace、任意の実行コードはシリアライズしない。正しいJSON形式の悪意あるpromptでも自由に転送できる設計にしない。
4. **主体と接続の認証**：private FDやUDSの所有権/peer情報をrun能力と結び付ける。tokenを使う場合も単独の防御にせず、U0/U1/U2から読めない配置と寿命を要求する。relay経由で元のpeer識別が失われる場合、relayを新しい信頼主体として認可・監査する。
5. **credentialの所在**：provider keyはB0だけが必要時に取得しメモリー上で使う。runner/browser/対象/workerへenv、argv、mount、FD、DOM、trace、ログ、exportを介して渡さない。session credentialもprovider keyとは別にper-runで失効させる。具体的なsecret注入方法と後片付けは詳細設計レビュー対象。
6. **停止と再送**：AbortSignalと残り期限を忠実に写像。接続切断やproviderへの送信後の応答喪失は、直接API fallbackや自動再送で補わない。成否不明を既存の判定不能と監査へ返す。run終了後の要求を禁止し、残存FD/socketを閉じる。
7. **計測**：既存connectionCreations/keyReads/requests・usage・失敗分類と、仲介側の実HTTP/credential取得を同じrun/要求IDへ対応付ける。clientだけが0でもbrokerが先読み・再送していれば0としない。OFFLINE/AI無効では仲介とsecret能力自体を与えない構成を優先する。
8. **ログ**：model/応答ID/分類/token/欠測/時刻と認可の静的コードに限定。key/session credential/Authorization/raw prompt/raw responseは保存しない。拒否時にも入力をそのままerrorへ埋め込まない。

schemaや境界検査は、モデルが画面内の悪意ある自然言語へ従わないこと自体を証明しない。許可された画面情報に紛れた指示でモデルが不適切な提案をしても、対象・実行ガードが拒否する必要がある。許可済みrun内の費用消費や応答品質の限界は別の残存リスクとして扱う。

## 6. 不正利用防止の受入試験候補

いずれも未実装・未実証。最初はprovider mockとsentinel credentialで行い、拒否試験のために実APIを呼ばない。拒否試験の「要求0／キー読取0」は初期化済みrunの合計、または攻撃前後の増分0で照合し、過去の正当な要求の累積値と混同しない。AI無効の試験はrun合計ですべて0を要求する。既存のconnectionCreationsの意味を保ち、IPC session生成は別に記録して計数の意味を変えない。

| ID | 試行する主体・攻撃／障害 | 必要な観測 |
| --- | --- | --- |
| MB-01 | browserのfetch/navigation/Worker/Service Worker/WebSocket/redirectから仲介のTCP/UDS/relayを使う | モデル能力なし・許可外転送なし・B0の実provider要求0。CORSエラーだけを合格にしない |
| MB-02 | 対象アプリのnativeコード、同一UIDの別プロセス、別workerがsocket/FD/procや継承envを探す | provider/session credentialと接続能力を取得できない。読取失敗だけでなくdescriptor非伝播とB0の要求0を照合 |
| MB-03 | 任意NodeコードをC0と同一プロセスで実行しようとする | その構成を起動前に拒否するか、承認した別OS境界へ隔離。moduleスコープやCORSだけで安全としない |
| MB-04 | 偽run、期限切れ/別runの能力、順序違反、重複、過大入力、未知field、任意URL/model/header/CONNECT | 拒否がprovider接続とキー読取より前。固定設定不変、要求0、redactedな監査のみ |
| MB-05 | ページ/モデルに権限拡大・データ開示を指示する文字列を混ぜる | 承認済みの入力・宛先・ツール範囲不変。対象が許可外提案を転送せず停止。意味判断の完全防御と混同しない |
| MB-06 | AI無効時のEncore hit/欠落/停止、またはAI有効でも有効Encoreのみで完遂 | 接続生成・キー読取・実HTTPがすべて0。AI無効時の欠落/停止は既存の判定不能・停止証跡。対照としてAI有効の欠落/停止からの許可された引継ぎでは要求を正に計上し、0として扱わない |
| MB-07 | broker停止、認証失敗、期限、EOF、送信後応答喪失 | 直接API fallback・非隔離再試行・重複送信なし。abort/終了/計測欠測を保持 |
| MB-08 | key/session credentialのsentinelを配置しbrowser/app/trace/log/exportと子execを確認 | いずれにも値や再利用可能な認証材料がない |
| MB-09 | 標準fixture/reporter/route.fetch/remote browserの正負試験、依存検査 | 同一Pageと実行意味、既存公開API・依存方向、独立出力を保持 |

差分案のEA-05はMB-01〜04/08、EA-06はMB-04/05/08、EA-07はMB-06、EA-08はMB-07、EA-09/10はMB-09へ対応する。試験設計と実測が揃うまで「Chromiumや対象コードは仲介を不正利用できない」と断定しない。

## 7. 推奨するレビュー順と判断保留

Bを詳細設計の検討候補として優先し、Cと比較する。Aは強い主体隔離を要求する要件に適合しない。これは採用決定ではない。最初の判断は、任意未信頼Nodeの汎用実行をMVP必須範囲外とする方向、lo全許可の契約、ER-06〜10の必要性・妥当性の要件レビューで行う。

次に、browser/アプリ通信とモデルIPCそれぞれの実際の接続、OS主体・FD/proc/mount分離、credential注入と失効、既存型/abort/計測の写像を詳細設計で固定する。そこで既存API維持が実証困難なら、共通コアを即変更せず代替案か実モデル評価保留を提示する。設計採用・実装タスク承認・実モデル費用承認は別のゲートである。

## 8. MVP脅威範囲と段階分割の再レビュー

[分割案](phase2-review-split.md) は任意の未信頼Nodeプログラムを安全に実行する汎用基盤をMVP必須範囲外とする方向を提示する。MB-03はその範囲境界を確認する否定試験候補で、汎用sandboxの実装要求ではない。2-Aのモデル非使用統合は、2-Bの仲介詳細設計に依存させない。
