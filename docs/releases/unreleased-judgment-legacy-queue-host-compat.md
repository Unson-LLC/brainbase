# Legacy knowledge-event queue upgrade and Host compatibility port (ADR-003 D1 Phase 1)

Unreleased; candidate for Brainbase MCP 0.52.17 together with #1281 (local MCP
runtime compatibility); publish needs separate approval. Additive only: two new subpaths.
No existing export, default path, error code, result field, or delivery
behaviour of `@unson/brainbase-mcp/judgment-event-outbox` changes. No new
entity kinds, and no auth, permission, DB, or workflow changes.

## Legacy queue files (RQ-1)

`@unson/brainbase-mcp/judgment-event-outbox-compat` reads queue files written
by the pre-`judgment_event_outbox.v1` sender (`{ event, delivery }` with no
`schema_version`) and upgrades them in place to the canonical form. After the
upgrade, the common core (`judgment-event-outbox`) delivers them with its
existing, unchanged delivery, idempotency, receipt, budget and limit rules.

| State | Meaning | Next |
|---|---|---|
| `LEGACY_PENDING` | legacy record with a valid delivery state: `delivery.attempt` >= 1, parseable `delivery.queued_at`, `readback_attempt` (if any) >= 1, and either no sent-marker at all (never posted) or a `post_ack` naming the same event with a candidate the common core accepts (a non-blank string, or `null` only for an `episode` subject whose `candidate_created` / `target_tier`, when present, are `false` / `'episode'`) | rewritten in canonical form: `schema_version` added, `delivery.legacy_upgraded_at` set, every other field kept |
| `LEGACY_CORRUPT` | legacy record whose delivery state cannot say whether it was already posted, or says so untrustworthily: missing `delivery`, invalid counters or time, `post_ack` for another event, a sent-marker (`phase`, `readback_attempt` or `ack_saved_at`, which the legacy sender saved together with `post_ack`) without `post_ack`, or a `post_ack` candidate the common core would reject (empty or blank string, `null` for a non-`episode` subject, `null` with inconsistent `candidate_created` / `target_tier`) | moved to dead-letter byte-identical, with no network call; never posted again |
| canonical `PENDING` / `READBACK_PENDING` | upgraded record | the common core's delivery, unchanged: an event with a saved `post_ack` is only read back, never posted again |

- The legacy shape itself is never a reason to dead-letter.
- Canonical files, unreadable files and unknown `schema_version` values are
  not touched by the upgrade; the common core's existing policy applies.
- `deliverJudgmentKnowledgeEventOutbox` (compat) runs the upgrade and the
  common core's delivery under one sender lock: the caller's lock by default
  (`acquireLock: false`, as the legacy Host already holds
  `<outboxDir>.sender.lock`), or `<outboxDir>.sender.lock` with
  `acquireLock: true`. Without a delivery port (no `endpoint`, or an
  explicit `fetchImpl: null`) the result is `unavailable`, with no network
  call and nothing rewritten; an omitted `fetchImpl` uses `globalThis.fetch`.
  Quarantined legacy records count as `failed` and `dead_lettered`;
  `legacy_upgraded` is added when records were upgraded.
- `upgradeLegacyJudgmentKnowledgeEventOutbox({ paths })` is exported for
  callers of the common core that hold the sender lock themselves.
- The compat `enqueueJudgmentKnowledgeEvent`,
  `summarizeJudgmentKnowledgeEventOutbox` and
  `listJudgmentKnowledgeEventOutboxExceptions` read a valid legacy record as
  queued (read only), instead of corrupt. Enqueueing the same event over a
  legacy record returns `existing`; a different body is a conflict.
- Rollback-safe: an upgraded record keeps every legacy field.

## Added public surface (RQ-2)

| Kind | Name | Note |
|---|---|---|
| subpath | `@unson/brainbase-mcp/judgment-event-outbox-compat` | Legacy upgrade (above) and the legacy option shape over the common core: `deliverJudgmentKnowledgeEventOutbox({ outboxDir, endpoint, serviceToken, internalApiKey, organizationId, organizationFromCredential, fetchImpl, limit, backoff, ... })`, `summarizeJudgmentKnowledgeEventOutbox({ outboxDir })`, `resolveJudgmentKnowledgeEventOutboxPath`, `resolveJudgmentKnowledgeEventDeliveryReceiptPath`, `enqueueJudgmentKnowledgeEvent`, `listJudgmentKnowledgeEventOutboxExceptions`, `listKnowledgeEventDeadLetters`, `upgradeLegacyJudgmentKnowledgeEventOutbox`, `JUDGMENT_EVENT_OUTBOX_LEGACY_FORMAT`. Credentials and organization ids are caller inputs only; nothing is read from env except the existing path variables. |
| subpath | `@unson/brainbase-mcp/judgment-host-compat` | `createJudgmentHostCompatPort({ readEpisodeAudit, readEpisodeRepair, deliverQueuedJudgmentKnowledgeEvents })` and `runJudgmentHostCompatCommand(argv, { port })` keep the Host's `--read-audit <turn_ref>`, `--read-repair <turn_ref> <repair_id>`, and `--deliver-knowledge-events` process contract (one JSON line on stdout; `judgment_audit_read_failed` / `judgment_repair_read_failed` on stderr with exit 1; silent delivery, exit 1 only when the sender throws). Arguments and Host records are validated and fail loudly; only the contract fields are printed. |

Journal readers, workspace layout, credentials, and organization context stay
with the consumer Host; the port only fixes the call shape.

## Evidence

- AC-1: `tests/judgment-event-outbox-legacy-compat.test.ts`.
- AC-2: `scripts/consumer-contract/judgment-legacy-host-compat-swap.mjs` and its
  recorded result `tests/fixtures/consumer-contract/judgment-legacy-host-compat-swap.result.json`.
