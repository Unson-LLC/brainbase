# Stop sends a Personal KG read without an answer record back once (unreleased)

Unreleased; publish needs separate approval.

## Changed behavior

| Kind | Name | Note |
|---|---|---|
| function | `processJudgmentHook` (Stop) from `@unson/brainbase-mcp/judgment-host` | When the turn has a successful `search_personal_kg` event and no accepted `brainbase_personal_kg_answer_record` call, Stop returns `{ decision: 'block', block_kind: 'personal_kg_answer_record', reason }` before finalization. The Host writes `<turn>.personal-kg-repair.json`, so a turn is sent back at most once; a Stop with `stop_hook_active: true` is never sent back. Turns without a Personal KG read, and turns with an answer record, are unchanged. |
| function | `processJudgmentHook` (PostToolUse) | An accepted `brainbase_personal_kg_answer_record` call (any namespaced form, a success result whose text is not `{"status":"error"}`) is kept under `<turn>.personal-kg-answer-records/`. It is not a knowledge event: it adds no audit line and does not change `event_count` or `event_set_digest`. A `PostToolUseFailure` is not kept. |
| type | `JudgmentStopBlock['block_kind']` | Adds `'personal_kg_answer_record'` (additive). |
| adapter | Claude Code judgment hook `handleStop` | A Host block with `block_kind: 'personal_kg_answer_record'` is returned to Claude Code as `{ decision: 'block', reason }`, so the model records its answer judgment before the turn ends. Only the first block of a turn is sent back: a Stop that Claude Code marks `stop_hook_active`, or a turn already blocked once, falls back to the existing notice. Other Host blocks (`audit_repair` and so on) stay a notice. |

`NODES`, `DAGS` and `MANIFEST_DIGEST` are unchanged.
