# Stage 3 OSS common contracts specification

## Run receipt

`normalizeRunReceipt(payload)`は、`run_receipt.v1` envelopeを検証し、次を返す。

- `source`: `mana`、`codex_automations`、`github_actions`、`openryoko`、`openclaw`、`orca`、またはホストが足した名前のいずれか。それ以外は`unsupported_source_type`で拒否する。
  - ホストは環境変数`BRAINBASE_RUN_RECEIPT_SOURCE_TYPES`にカンマ区切りで名前を足せる（例: `sample_runner,other_runner`）。既定の名前は減らせない。各名前は小文字で始まる小文字・数字・`_`の1〜64文字とし、前後の空白と空の要素は無視する。形が正しくない時は受領の検証時に例外で止まる。値は`normalizeRunReceipt`を呼ぶたびに読む。
- `run`: project、external run、status、evidence、timestamp、metrics、evidence refsを正規化する。本文、raw log、transcript、customer text、payloadは受け付けない。
- `delivery`: canonical `idempotency_key`、attempt、sent_at。
- `immutable`、`payload_digest`、`identity`、`projection`。

`createRunReceiptIdentity`は`projectId`、`sourceType`、`externalRunId`からrun identityを、workflow idからworkflow identityを決定する。同じexternal runでもprojectまたはsourceが違えばidentityを分離する。OpenClawは完全なcron task run IDとworkflow job IDの一致を要求する。

### Orca の任意フィールド

| フィールド | 許容値 | 拒否時のコード |
| --- | --- | --- |
| `run.metrics.cost_usd`、`run.metrics.cost_usd_24h` | 非負の有限数値、`null`、省略 | `invalid_orca_cost` |
| `run.metrics.staleness_threshold_sec` | 正整数、`null`、省略 | `invalid_orca_staleness_threshold` |
| `run.cost_basis` | `run_estimated`、省略 | `unsupported_orca_cost_basis` |
| `run.observed_at` | 実在する日付と時刻を含む RFC 3339 日時（秒は 00–59、タイムゾーン必須）、省略 | `invalid_timestamp` |
| `run.stall_reason` | 前後に空白のない、制御文字と改行を含まない 1–300 UTF-16 コード単位の文字列、省略 | `missing_string`、`invalid_string`、`string_too_long` |

メトリクスの `null` と 0 は区別して保持する。追加した `run` 直下の 3 キーは Orca 以外では `unknown_field` とする。共通のメトリクス型と禁止名、未知キーの拒否、confirmed 時の証拠必須、状態とアクションの規則、identity の算出は引き続き適用する。Orca 以外のメトリクスは共通規則で検証する。

### Run receipt delivery scheduler — Develop

`@unson/brainbase-mcp/run-receipt-scheduler` は、送信キューからグループごとに最新の受領を優先し、最後に試したグループの次から再開する。1回の件数と送達時間には呼び出し側が上限を指定する。`partitionReceiptQueue` は保管に回す古い受領を選ぶ。呼び出し側が排他、状態の永続化、HTTP、保管、既存IDでの再送を担当する。

- `send` の例外は通信失敗として再試行する。個別の恒久エラーは連続失敗をリセットする。送信先全体の認証拒否などは `{ kind: 'fatal', code }` を返す。この場合、`stop: 'fatal'` と `fatalCode` を呼び出し側へ返し、該当する受領はキューに残す。
- 失敗が閾値に達する前の有効な `Retry-After` は、指定された時刻を保存してその回を終える。閾値に達した場合や試しの送信が失敗した場合は、指数バックオフと受け手が指定した期限の遅い方まで待つ。
- 保存状態が破損している場合は1件の試しの送信を許可し、結果の `recovered: 'corrupt-state'` で知らせる。ファイルがない場合は通常どおり送る。試す前に、再起動後の待機期限を保存する。

この公開出口は開発候補。Released への移行は npm 公開版の確認後に記録する。利用側の取り込みと配備は別途検証する。

## Meeting automation

`assertMeetingCandidatesInput`はTask/Decision候補を各最大5件、タイトル必須、任意文字列の長さ上限付きで検証する。`normalizeTaskCandidates`と`normalizeDecisionCandidates`は候補を`candidate`状態として正規化し、source evidenceを保持する。`normalizeFollowUpDraft`は`draft_only`と`external_send_required_approval: true`を必ず返す。

`verifyMeetingReviewPackage`は議事録、Task候補、Decision候補、フォローアップ、昇格候補を必須出力として検証する。`loop_intent_ids`の全必須keyについてrepositoryから取得し、対象org/project以外のintentを拒否する。外部送信・Graph昇格・Task作成はこの契約の責務ではない。

## Existing canonical and migration state

3bは既存OSS canonicalを再利用し、Personal KGの正本を変更しない。`routines`の`ohayo`、`oyasumi`、`retro`とweekly scheduleを保持する。3c/3dの新subpathはconsumer準備段階であり、公開package publish、本番readback、旧path削除、runtime切替が完了するまで、台帳状態は`migration_pending`である。

## Verification

- `npx vitest run tests/run-receipt.test.ts tests/meeting-automation.test.ts`
- `npm run build`
- `git diff --check`
