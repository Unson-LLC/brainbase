# Growin Calendar writer の契約根拠

組織版 #2082 の固定リビジョン `d701c933247b226f6548dbdab0e12677aa1fec98` と OSS の `develop`（`08cad02d43d802f36d3249456ee394a6ac5b51d6`）、`main`（`c8adce439d26ab480b7689671c0834c66e54138a`）を突合した。両ブランチの対象スナップショットは同一だった。[組織版の検証記録](https://github.com/Unson-LLC/brainbase-organization/blob/d701c933247b226f6548dbdab0e12677aa1fec98/docs/verification/growin-digital-twin-phase1/README.md)

`events.get` の 200 には、予定の編集可否、議事録リンクの重複確認、既存の説明・private プロパティの保持、予定へのリンク生成に caller が使う項目を収録する。fixture では private を文字列値のマップとして照合する。Google のリソース定義に基づく合成データで検証する。[Events resource](https://developers.google.com/workspace/calendar/api/v3/reference/events) · [組織版の実 caller](https://github.com/Unson-LLC/brainbase-organization/blob/d701c933247b226f6548dbdab0e12677aa1fec98/packages/server-parts/organization-service-connections/personal-meeting-calendar-writer.js)

`events.patch` のエラーは caller が HTTP ステータスで処理する。JSON スナップショットの 401・404・412・500 は現在の Twin が返す `error.code`、`error.message`、`error.status` を照合する。Google のエラーガイドの例では `error.errors[]` に理由が入る。Google の本文例と Twin の本文を同一視せず、根拠を以下に記録する。[Calendar API errors](https://developers.google.com/workspace/calendar/api/guides/errors) · [Twin の Google 実装](../../../src/testing/digital-twin/providers/google.ts)

| HTTP | 実 caller の処理 | Google の資料 | Twin での受け入れ試験 |
| --- | --- | --- | --- |
| 401 | `calendar_permission_missing` | 無効または期限切れの認証情報（`authError`） | 合成 grant の失効後に PATCH |
| 403 | `calendar_permission_missing` | レート制限など複数の理由を掲載。非主催者による共有プロパティ更新の例は `forbiddenForNonOrganizer` | 403 を返す Calendar の経路がなく未収録。この caller の PATCH 入力に対する provider の固有理由も未確認 |
| 404 | 予定なし | リソースが見つからない（`notFound`）。アクセスできない場合もある | 存在しない予定へ PATCH |
| 410 | 予定なし | 無効な同期条件や削除済みイベントの削除を例示。この PATCH に対応する本文例は掲載されていない | 410 を返す Calendar の経路がなく未収録 |
| 412 | 一度だけ再取得して試行 | If-Match の ETag 不一致（`conditionNotMet`） | 更新前の ETag で PATCH し、予定が変わらないことを確認 |
| 500 | `calendar_failed` | 処理中の予期しないエラー（`backendError`） | 既存 FaultRule で PATCH に注入し、予定が変わらないことを確認 |
