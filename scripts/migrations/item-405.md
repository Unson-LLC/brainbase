# Item #405 哲学カタログ整理

## Story

判断のたびに参照する全社原則を13件に絞り、佐藤さんが Tier 1/2 の先行反映と一括整理を選べるようにする。運用側は変更前の状態に戻せる。

## Spec

- 承認済み census の51 IDを突合する。欠落・重複・想定外の ID または旧 tier/status は失敗とする。
- `tier-only` は先頭13件だけを更新する。`full-retire` はさらに7件の配置先を限定し、31件を親へ対応づけて retired にする。先行反映済みのエクスポートも一括整理に進める。
- デフォルトは dry-run。明示確認がある場合に限り、手元の Graph エクスポートを更新する。復元前に更新後の内容を照合し、元のファイルをバイト単位で復元する。
- 既存の判断フレーム記録ツールで両エスカレーションを検証する。データベーススキーマ、既存履歴、権限の扱い、ランタイムの判定契約は維持する。

## 保存先と既存の判定

組織ホストの `loadJudgmentFrameRecords` は `GET /api/info/graph/entities?type=philosophy` から既存ストアの `graph_entities` を読む。所有プロジェクトは `project_id` で参照し、一覧には `project_code` が投影される。正本はホスト側の Graph で、OSS はカタログ投影と記録の照合を担当する。

`src/judgment-frame.ts` は、選択案の constraint に記録された `violated` / `tension` を対応する escalation として返す。判定は tier に依存せず、記録した verdict を使う。MCP 応答を受けた呼び出し側が人間へ判断を戻す。

## ローカルコピーでの操作

入力は対象51件を含む一覧エクスポート（`{"records":[...]}`）。`item-405-mapping.json` は承認済み表 #1–#51 の旧 tier/status と移行先を同順に収録する。出力の `changes` は各 ID の状態差分と統合先 ID を返す。#29 は親が2件。状態差分には本文や ACL を出力しない。スナップショットは入力の全内容を含むため、アクセス制限された作業ディレクトリに保管する。

`domains.json` には Tier 3 の論理ドメイン別に、同じ組織内で確認済みの移管先 `{"project_id":"…","project_code":"…"}` を指定する。キーは `baao`、`marketing-pr`、`new-product-validation`、`demand-validation`、`product-strategy`、`product-ux`、`crm-design`。これらはドメイン名で、`baao` のほかは実際の project code を承認時に確定する。

```sh
node scripts/migrations/item-405.mjs --input export.json
node scripts/migrations/item-405.mjs --input export.json --mode full-retire --domains domains.json
node scripts/migrations/item-405.mjs --input export.json --mode full-retire --domains domains.json \
  --apply --confirm ITEM-405-LOCAL-EXPORT --snapshot before.json
node scripts/migrations/item-405.mjs --input export.json --rollback before.json
node scripts/migrations/item-405.mjs --input export.json --rollback before.json \
  --apply --confirm ITEM-405-LOCAL-EXPORT
```

先行反映では apply 行のモードを `tier-only` にし、`--domains` を省く。続けて一括整理する場合は別のスナップショットを指定する。両段階を戻す場合は新しい順に復元する。確認用ハッシュが一致する入力ファイルで復元する。エクスポートには作業中の編集を入れず、プロセス停止でロックが残った場合は実行プロセスがないことを確認してから解放する。

## Lv.3 承認・ホスト反映の前提

- 最新の51件とローカル dry-run を照合し、適用モードと移管先を確定する。Tier 3 の継承権限、`member_of` による横断可視性、履歴参照、親2件の統合先を確認する。
- 統合先の本文へ吸収する文言と運用規約への移管内容を確定する。このパックは元の本文を保存し、親対応をマッピングと差分に記録する。
- ホスト反映は既存の書き込み契約で行う。エクスポートの行を直接上書きする手順として使うと、ACL、改訂、履歴ピン、競合制御を損なう。ホスト側では current version を照合し、復元も履歴を保持する改訂として準備する。
- 組織ホストの `resolvePhilosophyContext` は `priority` と固定 ID リストを使用する。固定 ID が retired 済みでも候補に含まれる経路があるため、MCP カタログに加えて組織ホストのプロンプトも照合し、残留がある場合は整理してから切り替える。
- 先行反映時は7件の移管と31件の引退を保留する。旧 Tier 1 の制約も残るため、5件だけを強制する状態にはならない。既存の両 escalation は人間への判断返却の合図であり、ホストの実行停止や `owner_value_choice` への振り分けは別途実測する。
