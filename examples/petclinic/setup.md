# Petclinic 実モデル試験の実行

対応環境、Petclinic の起動条件、Cookie 限定のセッション追跡は `spikes/README.md` と `examples/petclinic/fixtures.ts` を参照する。Node.js 24 と lockfile で固定した依存を使う。

実モデル試験は明示的に有効にしたときだけ起動する。`OPENAI_API_KEY` は Node.js のプロセス環境へ直接設定し、ソース、Playwright 添付、run 証跡に保存しない。

```sh
NODE_OPTIONS=--use-env-proxy PLAYHELMER_REAL_MODEL=1 npx playwright test examples/petclinic/openai-model.spec.ts
```

同じ自然言語の登録・姓検索・詳細照合を通常経路と代替ナビゲーションで実行する。各 run は新しい Petclinic / H2 を使い、キャッシュを読まない。要求先は `https://api.openai.com/v1/responses`、モデルは `gpt-6-luna`。要求は `store: false`、strict JSON Schema、API 側ツールなし、HTTP 再試行なしで送信する。1 run あたり最大 40 要求、各要求は最大 20 秒で、run の停止時は進行中要求を abort する。

この試験は外部 API を呼び、利用料が生じる。既定では 2 件とも skip し、API key を読み取らない。`NODE_OPTIONS=--use-env-proxy` は Node.js に環境の HTTPS proxy を使わせる。proxy のない環境でも指定できる。モデル利用量・応答 ID・応答分類と、必要な場合の静的な構造診断コードは本文を含めず `openai-model-metrics` 添付へ出力する。HTTP 応答本文や認証情報はログに含めない。
