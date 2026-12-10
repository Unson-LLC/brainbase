# Legacy knowledge-event queue and Host compatibility port (ADR-003 D1 Phase 1)

Unreleased; publish needs separate approval. Additive only: no existing export,
default path, error code, or result field changes. No new entity kinds, and no
auth, permission, DB, or workflow changes.

## Legacy queue files (RQ-1)

The public outbox now reads queue files written by the pre-`judgment_event_outbox.v1`
sender (`{ event, delivery }` with no `schema_version`).

| State | Meaning | Next |
|---|---|---|
| `LEGACY_PENDING` | legacy record with a valid delivery state (`delivery.attempt` ≥ 1, parseable `delivery.queued_at`, any `post_ack` naming the same event, and no `phase: readback_pending` without `post_ack`) | the sender holding the outbox lock rewrites it in canonical form (`schema_version` added, `delivery.legacy_upgraded_at` set, counters/`post_ack`/backoff unchanged) |
| `PENDING` | canonical, no `post_ack` | confirmed-receipt check, then attempt budget, then POST and save `post_ack` |
| `READBACK_PENDING` | `post_ack` saved | confirmed-receipt check, then readback only; never POSTs again |
| `CONFIRMED` | receipt persisted (just written, or an existing receipt matched) | checked first for every record, before any POST and before the attempt-budget dead-letter, with one rule. (a) If the event and the delivery port both name an organization and they differ, the destination is a **conflict**: never matched; normal delivery fails with `knowledge_event_organization_context_conflict`. (b) A receipt that records `delivery_scope` must match it strictly (`organization_id` and event-body SHA-256), with or without the record's own `post_ack`. (c) Without its own `post_ack`, the record also needs a proven (non-null) organization, so `organizationFromCredential` without an id never short-circuits. (d) A receipt without `delivery_scope` (written before scopes existed) matches only through the record's own valid `post_ack`. In every case `event_id`, `project_code`, subject type and candidate must match too. Then: unlink ok means delivered; unlink fails means `CLEANUP_PENDING`. |
| `CLEANUP_PENDING` | receipt persisted, queue file removal failed (both after a new receipt and after a match) | file kept as is (no write, no attempt or readback budget change, never dead-lettered), reported as `retryable` with `last_error_code: knowledge_event_outbox_cleanup_failed`; the next run matches the receipt through the saved `post_ack` and only unlinks, with no network call. |
| `DEAD_LETTER` | unchanged policy (409, attempt budgets) | — |

- The legacy shape is never a reason to dead-letter. A legacy record without a
  valid delivery state cannot say whether it was already posted, so it is
  corrupt: dead-lettered, never sent. Content neither format can carry (not
  JSON, no event object, unsafe `event_id`, filename mismatch, an unknown
  `schema_version`) is dead-lettered as before.
- `enqueueJudgmentKnowledgeEvent`, `summarizeJudgmentKnowledgeEventOutbox`,
  `listJudgmentKnowledgeEventOutboxExceptions`, and `listKnowledgeEventDeadLetters`
  read legacy records as queued instead of corrupt. Enqueueing the same event over
  a legacy record returns `existing`; a different body is still a conflict.
- A producer that re-queues an already confirmed event (with or without
  `post_ack`) now settles it from the receipt instead of posting again. This
  also applies to canonical records.
- Delivery results add `legacy_upgraded` when a run upgraded records.
- Rollback-safe: canonical records keep every legacy field, and the shared
  `<outboxDir>.sender.lock` keeps legacy and public senders exclusive.

## Added public surface (RQ-2)

| Kind | Name | Note |
|---|---|---|
| subpath | `@unson/brainbase-mcp/judgment-event-outbox-compat` | Legacy option shape over the common core: `deliverJudgmentKnowledgeEventOutbox({ outboxDir, endpoint, serviceToken, internalApiKey, organizationId, organizationFromCredential, fetchImpl, limit, backoff, ... })`, `summarizeJudgmentKnowledgeEventOutbox({ outboxDir })`, `resolveJudgmentKnowledgeEventOutboxPath`, `resolveJudgmentKnowledgeEventDeliveryReceiptPath`, plus re-exported enqueue/list functions. Credentials and organization ids are caller inputs only; nothing is read from env except the existing path variables. Delivery keeps the legacy default `acquireLock: false` because existing Hosts already hold `<outboxDir>.sender.lock`; a caller that does not hold it must pass `acquireLock: true`. |
| subpath | `@unson/brainbase-mcp/judgment-host-compat` | `createJudgmentHostCompatPort({ readEpisodeAudit, readEpisodeRepair, deliverQueuedJudgmentKnowledgeEvents })` and `runJudgmentHostCompatCommand(argv, { port })` keep the Host's `--read-audit <turn_ref>`, `--read-repair <turn_ref> <repair_id>`, and `--deliver-knowledge-events` process contract (one JSON line on stdout; `judgment_audit_read_failed` / `judgment_repair_read_failed` on stderr with exit 1; silent delivery, exit 1 only when the sender throws). Arguments and Host records are validated and fail loudly; only the contract fields are printed. |
| field | receipt `delivery_scope` | New receipts record `{ organization_id, event_digest }`. Additive; older receipts stay valid for records that carry their own `post_ack`. |
| port | `JudgmentOutboxDeliveryPort.organizationId` (optional) | The destination organization used to scope receipts; `createJudgmentKnowledgeEventOssDeliveryPort` sets it from its `organizationId` option. |
| constant | `JUDGMENT_EVENT_OUTBOX_LEGACY_FORMAT` | Name for the legacy record format in docs and diagnostics. |

Journal readers, workspace layout, credentials, and organization context stay
with the consumer Host; the port only fixes the call shape.

## Evidence

- AC-1: `tests/judgment-event-outbox-legacy-compat.test.ts`.
- AC-2: `scripts/consumer-contract/judgment-legacy-host-compat-swap.mjs` and its
  recorded result `tests/fixtures/consumer-contract/judgment-legacy-host-compat-swap.result.json`.
