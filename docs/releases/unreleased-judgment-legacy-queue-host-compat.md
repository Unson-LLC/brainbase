# Legacy knowledge-event queue and Host compatibility port (ADR-003 D1 Phase 1)

Unreleased; publish needs separate approval. Additive only: no existing export,
default path, error code, or result field changes. No new entity kinds, and no
auth, permission, DB, or workflow changes.

## Legacy queue files (RQ-1)

The public outbox now reads queue files written by the pre-`judgment_event_outbox.v1`
sender (`{ event, delivery }` with no `schema_version`).

Each run takes every record through these guards, in this order. The
state charts and their TLA+ models are in
[`docs/specs/statecharts/judgment-event-outbox/`](../specs/statecharts/judgment-event-outbox/).

| Guard | Rule |
|---|---|
| G0 parse | Unreadable content, or a legacy record without a valid delivery state, goes to `DEAD_LETTER` and is never sent. A valid legacy record is rewritten in canonical form (`schema_version`, `delivery.legacy_upgraded_at`; counters, `post_ack` and backoff unchanged). From then on it is **legacy-origin**. |
| G1 organization | If the event and the delivery port both name an organization and they differ, the record is held with `knowledge_event_organization_context_conflict`: before any receipt, budget, POST, GET or dead-letter decision, for every port and every attempt count. The file is not changed. |
| G2/G3 receipt | A receipt confirms a record without a GET (short-circuit) only when all of these hold: the record is canonical-origin; it carries its own `post_ack` whose `event_id` is this event and whose candidate is valid for the subject type; the receipt is `confirmed` for the same event, candidate and project; and its `delivery_scope` has all three fields and each equals the current scope (`organization_id`, `destination_key`, event-body SHA-256; `null` equals only `null`). A receipt with no or a partial `delivery_scope` (for example one written before scopes existed, or for another destination) never short-circuits: GET readback confirms. Records without their own `post_ack` and legacy-origin records are never confirmed by a receipt. |
| G4 POST budget | A record without `post_ack` past `maxAttempts` goes to `DEAD_LETTER`. |
| POST / GET | No `post_ack`: POST, save `post_ack` (`READBACK_PENDING`), then GET readback. With `post_ack`: GET readback only, never POST again. A confirming GET writes the receipt (`CONFIRMED`). |
| G5 budgets | Failures charge the POST or readback budget as before, except for a record that was already confirmed once for **this body**: its own `post_ack` has a confirmed receipt whose `delivery_scope.event_digest` equals the queued body's digest, for any destination. Whatever its re-check GET returns, the file is left as it is, no budget is charged, it is never dead-lettered, and it is reported as `retryable`. A receipt for another body, or one without scope, gives no exemption. With an ACK carried over from the queue file, a confirmed receipt for another body is never replaced: a GET that answers is reported as `knowledge_event_receipt_body_mismatch` on the readback budget. |
| G6 fairness | The delivery `limit` counts only records whose attempt changes their state (POST/GET with a budget, or success) and unreadable files. Held organization conflicts and no-network receipt cleanups take no slot. Re-checks of already confirmed records run in a second pass with only the slots left, so they never starve an unsent event. |
| Cleanup | `CONFIRMED`: unlink ok means delivered; unlink fails means `CLEANUP_PENDING`: the file is kept as is (no write, no budget change, never dead-lettered), reported as `retryable` with `knowledge_event_outbox_cleanup_failed`. The next run takes the `READBACK_PENDING` path: a canonical-origin record whose receipt scope still equals the current destination is removed with no network call; otherwise (legacy origin, or the destination changed) GET readback confirms and then the file is removed. A failing re-check is covered by G5. Neither path posts again. |

- The legacy shape is never a reason to dead-letter. A legacy record without a
  valid delivery state cannot say whether it was already posted, so it is
  corrupt: dead-lettered, never sent. Content neither format can carry (not
  JSON, no event object, unsafe `event_id`, filename mismatch, an unknown
  `schema_version`) is dead-lettered as before.
- `enqueueJudgmentKnowledgeEvent`, `summarizeJudgmentKnowledgeEventOutbox`,
  `listJudgmentKnowledgeEventOutboxExceptions`, and `listKnowledgeEventDeadLetters`
  read legacy records as queued instead of corrupt. Enqueueing the same event over
  a legacy record returns `existing`; a different body is still a conflict.
- A producer that re-queues an already confirmed event without `post_ack` gets
  a normal POST and GET; the receiver is idempotent per `event_id`, so no
  second candidate is created. A re-queued record that is already past its
  POST budget is dead-lettered by the budget, as for any canonical record.
- Delivery results add `legacy_upgraded` when a run upgraded records.
- Rollback-safe: canonical records keep every legacy field, and the shared
  `<outboxDir>.sender.lock` keeps legacy and public senders exclusive.

## Added public surface (RQ-2)

| Kind | Name | Note |
|---|---|---|
| subpath | `@unson/brainbase-mcp/judgment-event-outbox-compat` | Legacy option shape over the common core: `deliverJudgmentKnowledgeEventOutbox({ outboxDir, endpoint, serviceToken, internalApiKey, organizationId, organizationFromCredential, fetchImpl, limit, backoff, ... })`, `summarizeJudgmentKnowledgeEventOutbox({ outboxDir })`, `resolveJudgmentKnowledgeEventOutboxPath`, `resolveJudgmentKnowledgeEventDeliveryReceiptPath`, plus re-exported enqueue/list functions. Credentials and organization ids are caller inputs only; nothing is read from env except the existing path variables. Delivery keeps the legacy default `acquireLock: false` because existing Hosts already hold `<outboxDir>.sender.lock`; a caller that does not hold it must pass `acquireLock: true`. |
| subpath | `@unson/brainbase-mcp/judgment-host-compat` | `createJudgmentHostCompatPort({ readEpisodeAudit, readEpisodeRepair, deliverQueuedJudgmentKnowledgeEvents })` and `runJudgmentHostCompatCommand(argv, { port })` keep the Host's `--read-audit <turn_ref>`, `--read-repair <turn_ref> <repair_id>`, and `--deliver-knowledge-events` process contract (one JSON line on stdout; `judgment_audit_read_failed` / `judgment_repair_read_failed` on stderr with exit 1; silent delivery, exit 1 only when the sender throws). Arguments and Host records are validated and fail loudly; only the contract fields are printed. |
| field | receipt `delivery_scope` | New receipts record `{ organization_id, destination_key, event_digest }`. Additive. An older receipt without it still protects its record from dead-letter (G5), but the record is confirmed by GET readback, never by the receipt alone. |
| port | `JudgmentOutboxDeliveryPort.organizationId` (optional) | The organization the port delivers to explicitly. An event naming another organization is held (G1). `createJudgmentKnowledgeEventOssDeliveryPort` sets it from its `organizationId` option. |
| port | `JudgmentOutboxDeliveryPort.destinationKey` (optional) | Opaque destination identity. `createJudgmentKnowledgeEventOssDeliveryPort` sets it to a SHA-256 of endpoint, credential and organization options, so a receipt never stores a credential and a different Bearer token is a different destination. A port that declares neither field is one fixed destination. |
| constant | `KNOWLEDGE_EVENT_ORGANIZATION_CONTEXT_CONFLICT` | The existing error code, exported by name. |
| constant | `JUDGMENT_EVENT_OUTBOX_LEGACY_FORMAT` | Name for the legacy record format in docs and diagnostics. |

Journal readers, workspace layout, credentials, and organization context stay
with the consumer Host; the port only fixes the call shape.

## Evidence

- AC-1: `tests/judgment-event-outbox-legacy-compat.test.ts`.
- AC-2: `scripts/consumer-contract/judgment-legacy-host-compat-swap.mjs` and its
  recorded result `tests/fixtures/consumer-contract/judgment-legacy-host-compat-swap.result.json`.
