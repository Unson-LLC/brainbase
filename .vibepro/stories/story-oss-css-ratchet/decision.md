# Item #930 — 共通 UI の CSS 差分検査

PR を出す担当者として、今回の差分で増えた CSS 違反を、修正箇所と使うべき共通部品・トークンとともに知りたい。既存ページに違反が残っていても無関係な修正を進めたい。

Brainbase OSS が共通 UI と検査 CLI を所有する。組織の UI は正式 npm の exact pin で共通部品を使う。公開前に CLI を取り込む場合はマージ済み OSS の不変 SHA を使う。組織・Unson の runtime、vendor、既存 CSS の一括修正はこの作業の範囲外。

受け入れ条件は [Spec](../../spec/story-oss-css-ratchet/spec.json) を参照。

Item #929 / #930、クラピカ #496（12/02 16:33 JST 承認 1a）。

Canonical Task ID: `ct1.eyJ2IjoiMS4wLjAiLCJzIjoicG9zdGdyZXMiLCJyIjoiNmYyMDZkNGUtMWU1Mi00NzBlLThhMWMtMjg1NmVlZWRiOTQ1In0.n5-mnlyvt1KMHh0oq9B2SFjIJNXdkwizYxq8ZEYwNWM`
