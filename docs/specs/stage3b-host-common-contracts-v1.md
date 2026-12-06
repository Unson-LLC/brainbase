# 段3b 共通契約最小Spec

## 契約一覧

| export | 役割 | hostが差し込むもの |
| --- | --- | --- |
| `knowledge-event` | `knowledge_event.v1`の必須フィールド、canonical identity、fingerprint | tenant、actor、decision verification、candidate/Graph repository |
| `mesh` | envelope、node profile、query送信受付 | node identity、認証、暗号、WebSocket/relay、project path |
| `honcho` | Honcho v3 URL、workspace、request構築、fetch注入式client（`HonchoClient`） | fetch関数、API secret、peer identity、保存 |
| `onboarding-runtime` | source、permission、candidate受領、first-value record | connector、個人identity、canonical write、promotion、scheduler |
| `mcp-runtime` | local stdio descriptor、tool call、receipt | MCP SDK server、認証、transport process、client configuration |

## 入力制約

- knowledge eventは `schema_version=knowledge_event.v1`、12必須フィールド、ISO timestamp、SHA-256 body hashを要求する。raw bodyとsecretはhostが保存前に排除する。
- meshは許可された6種類のtype、from/to/id/nonce、正のtimestampを要求する。`parseMeshEnvelope` はHost実装と同じくJSON文字列またはオブジェクトを受け、payload省略時は `null` に正規化する。送信受付receiptの `answer_status` は `unknown` 固定で、受信・回答・保存を成功扱いしない。
- Honcho URLは絶対HTTP(S) URLで、userinfo、query、hashを許可しない。secretはrequest本体に含めない。
- `HonchoClient` は workspace・peer・session・message の get-or-create、一覧、検索、context、dream、queue status、health を、hostが渡す `fetch(url, init)` だけで呼ぶ。client自身は通信ライブラリもsecretも持たない。認証ヘッダー、再試行、timeout、proxyはhostのfetchが付ける。
- peer identityはhostが決めた文字列をそのまま渡す。clientはSlack ID・メールなどへの対応付けをしない。
- clientはworkspace idとpeerをインスタンス内に覚えるだけで、何も保存しない。会話の永続化・監査・削除の判断はhostとHonchoサーバー側の責務とする。
- HTTPの非2xxは `HonchoApiError`（status、応答本文）で返す。入力不備は `HonchoContractError` で、fetchを呼ぶ前に止める。
- 対象は Honcho v3.0.0。workspace・peer・session の id と、`addMessages`・`saveConversationTurn` の `peer_id`、`scheduleDream` の `observer`・`observed`、`queueStatus` の `observer_id` は、英数字・`_`・`-` だけの100文字以内でなければ、workspace 作成を含む最初の fetch より前に `HonchoContractError` で止める（v3.0.0 の上限100。v3.7.0 以降の512より狭く、どちらの版でも通る）。一括送信は100件まで。本文の大きさ、metadata、peer や session が実在するかはサーバーが判断する。
- onboardingのpermission snapshotは許可キーだけを受け、source receiptのcontent hashは `sha256:<64 hex>`、first-value answer hashも同形式とする。
- local MCPはstdio/local/hostedDependency=falseを要求する。tool receiptの `verified` は必須booleanとする。

## 段階適用

Unson consumerは候補loaderを介してlocal packを実行時テストへ差し込む。現行公開版にsubpathがない間は、デフォルト経路を候補へ切り替えず、従来実装と同じhost portを使う。候補実装のlocal検証、npm publish、package versionのreadback、live cutoverは個別に記録する。
