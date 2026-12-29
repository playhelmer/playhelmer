# Seccompプロファイルの出典と変更

Copyright The Moby Authors. Licensed under Apache License 2.0. 全文は同梱の `LICENSE` を参照。

## 固定したソース

- Engineタグ：[`docker-v29.10.2`](https://github.com/moby/moby/tree/docker-v29.10.2)
- タグオブジェクト：`520056c46fcd8d10f49425edcc3a30cb054a5b82`
- タグの指すコミット：`d47b4722349508a1cdad9fe684a649feedec33de`
- [go.mod](https://github.com/moby/moby/blob/d47b4722349508a1cdad9fe684a649feedec33de/go.mod) の依存：`github.com/moby/profiles/seccomp v0.3.0`
- [vendor内の既定JSON](https://github.com/moby/moby/blob/d47b4722349508a1cdad9fe684a649feedec33de/vendor/github.com/moby/profiles/seccomp/default.json) を `docker-29.10.2-default.json` としてバイト列を変更せず保存。
- ライセンス：同コミットの `vendor/github.com/moby/profiles/seccomp/LICENSE` をそのまま保存。

Engineの [daemon/seccomp_linux.go](https://github.com/moby/moby/blob/d47b4722349508a1cdad9fe684a649feedec33de/daemon/seccomp_linux.go) は、組込既定の場合に `seccomp.GetDefaultProfile`、カスタムJSONの場合に `seccomp.LoadProfile` を使う。同じvendor内の `seccomp_linux.go` は `DefaultProfile()` とJSON入力を共通の `setupSeccomp` に渡す。Capability条件等はこの段階で評価される。既定JSONは同じパッケージが提供する既定設定のJSON表現として使用する。

GCPの配布バイナリがこのコミットと一致することはGCPで検査する。Cloudでその一致を確認したとは扱わない。

## PlayHelmerによる変更

`candidate.json` はPlayHelmerのフェーズ1スパイクで変更した派生プロファイル。`policy.mjs` の追加7ルールとJSON整形のみが変更点。`policy.diff` は既定JSONを同じ形式に整形してから比較した差分であり、元の既定ルールには削除・置換を行わない。

- 既定JSON SHA256：`6416b47770785a41ac59073cdc77d9fe98517df2799dc83ef207e622de3053f6`
- 候補JSON SHA256：`4dc81c0d5fd1e5fa16309c06877b5742d1dbff6f74f142966d017e502ad39af0`

追加許可の理由と制限は親ディレクトリのREADMEに記載。GCP未検証であり、サンドボックス起動成功や十分性を主張するものではない。
