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

- Docker 29.10.2の既定JSON・完全な候補JSONは固定タグ `docker-v29.10.2` のソースから作成済み。GCPバイナリのGitCommitとの一致確認とDockerによる候補読込は未実施。
- 対象SeccompパッケージのGoローダーによる追加確認は、Cloudの `go` コマンドが `go mod` を提供せず未実施。今回の検証ツールにGo依存はない。
- Cloudには再利用するDockerイメージがなく、対象版も異なるため、コンテナ実起動・AppArmor enforce・Chromium起動・実効サンドボックス・実通信遮断は未実施。
- GCPでの追加試験は一切行っていない。先行GCP報告のネットワーク隔離成功と、今回の候補検証を混同しない。
- GCPホストのNode.js 24準備状況、rendererのnamespace等を非rootで読めるかは未確認。証拠取得不能は合格にしない。
- 追加7ルールの十分性・厳密な最小性、rev 1260の内部実装との一致、AppArmorが次の拒否原因になるかは未確認。
- Petclinic、既存経路・独立出力統合、再ビルド、再現性、正式5.3：フェーズ1の対象外。

## 完了主張の確認

`kiro-verify-completion` の基準で、Node移植と静的・単体チェックは確認済み。**GCPでの成立性は `MANUAL_VERIFY_REQUIRED`**。Engine GitCommitが固定ソースと一致しない場合は起動前に停止する。ユーザーの実環境結果を受け取るまでフェーズ2へ進まない。ホスト設定、AppArmor、PR、マージ、実モデル接続は変更・実行していない。
