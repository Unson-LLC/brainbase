# Local MCP runtime and judgment harness parity (ADR-003 D1, last two host paths)

Unreleased; candidate for Brainbase MCP 0.52.19; publish needs separate
approval. Additive: two new subpaths and optional inputs. No existing export,
default path, error code, or result field changes. No new entity kinds, and no
auth, permission, DB, or workflow changes.

## OAuth protected resource metadata (RFC 9728)

`@unson/brainbase-mcp/mcp-protected-resource` (also re-exported from
`@unson/brainbase-mcp/local-mcp-runtime`):

- `createMcpProtectedResourceConfig({ resource, authorizationServers, scopesSupported?, metadataUrl? })`
  validates the values once at startup (HTTPS, or HTTP on loopback only; no
  credentials, query, or fragment; issuers are origins; scopes are RFC 6749 tokens).
- `resolveMcpProtectedResourceConfigFromEnv(env)` reads `MCP_HTTP_OAUTH_RESOURCE`,
  `MCP_HTTP_OAUTH_ISSUER`, `MCP_HTTP_OAUTH_SCOPES`, `MCP_HTTP_OAUTH_PUBLIC_METADATA_URL`.
  Neither resource nor issuer set returns `null`; only one of them set throws.
- `startMcpHttpServer` / `runServer({ transport: 'http' })` take `protectedResource`.
  Omitted, it is read from env; `null` disables it. When set, an exact `GET` of
  `/.well-known/oauth-protected-resource<resource path>` or the bare
  well-known path returns 200 with `resource`, `authorization_servers`,
  `scopes_supported` (when configured) and `bearer_methods_supported`, before
  authentication. A 401 from `authenticate` carries
  `WWW-Authenticate: Bearer resource_metadata="<metadata URL>"`.
- The package has no default resource or issuer. Without configuration the
  listener behaves as before (404 for the well-known path, `Bearer` challenge).

## Knowledge delivery recovery input

`startLocalKnowledgeDeliveryRecovery` accepts two input forms.

- Drain form (`delivery`): `paths` may be omitted; the queue paths and the
  sender lock (`<outboxDir>.sender.lock`) are derived from `outboxDir` or
  `varDir`. No location at all rejects with a `TypeError`. A failed first
  drain is passed to `onError` and retried on the interval instead of
  rejecting, so `runServer` still starts the listener.
- Host form (`host`, `port`, `authMode`, `env`, `loadHost`): start the
  Judgment Host's own sender (`startKnowledgeSenderRecovery(env)`) only when
  `isOwnerLocalBridge` holds for the host-supplied `ownerBridge` policy (port,
  loopback hosts, auth modes, bearer env, dedicated-connection env), delivery
  is `direct`, and knowledge events are not disabled. The sender receives only
  `KNOWLEDGE_SENDER_ENV_KEYS` (plus `senderEnvKeys`) and
  `BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR` from `ownerKnowledgeOutboxDir`, whose
  journal default the host can replace with `defaultJournalDir`. Without an
  `ownerBridge`, recovery runs nowhere. A Host load failure goes to `onError`
  and the listener keeps serving.

## brainbase_resolve_turn and the delegated turn_input

- `@unson/brainbase-mcp/judgment-turn-input`: `persistJudgmentTurnInput`
  (write once; the same content again is a no-op; different content throws
  `judgment_turn_input_conflict`), `readJudgmentTurnInput(journalRoot, turnRef)`,
  `readJudgmentTurnInputFile` (legacy path form), `createJudgmentTurnInputReaders`,
  `judgmentTurnRef`, `resolveJudgmentJournalRoot`. Reads resolve symlinks and
  refuse anything outside the journal or not named `*.turn-input.json`.
- `brainbase judgment:hook` saves the adopted request as
  `<journal>/<sha256(session_id)>/<sha256(turn_id)>.turn-input.json` at
  `UserPromptSubmit` (and on replay), and restores a removed file at `Stop`
  from the episode.
- `createServer` / the bundled stdio CLI list `brainbase_resolve_turn` when
  `advertiseCompatibilityTools` is set (the stdio CLI sets it) or a host passes
  `judgmentResolution`. With `judgmentResolution` the call reads the turn_input
  by `turn_ref` from the local journal (or the host's `readTurnInput`) and
  sends it through the host's resolution boundary. Without it the call returns
  `{ status: 'unavailable', error: { code: 'judgment_resolution_unavailable' } }`
  instead of an unknown-tool error.

## Consumer verification

`scripts/consumer-contract/adr003-d1-runtime-harness-swap.mjs` installs the
packed tarball into two throwaway copies of the consumer, routes the four
behaviours above through the public package in one copy, runs the consumer's
HTTP contract and Judgment Host entrypoint tests in both, and probes the
installed package directly.

The committed result is evidence for one package, so it is bound to that
package's contents. It lists the sha256 of every packed file in path order.
File modes are not compared, so the umask of the packing host does not matter.
Only a passing run with `--record` writes it:

```bash
# Commit the version change first. --record packs the committed HEAD.
node scripts/consumer-contract/adr003-d1-runtime-harness-swap.mjs --consumer <checkout> --record
node scripts/check-swap-evidence.mjs --base origin/main
```

The full test suite runs the second command against the parent commit, both on
package pull requests and before publication. It always checks the
version, the recorded test results, and the record's own digest. It rebuilds the
package and compares every file when the change sets a new version or touches the
evidence. Other changes do not publish, so they need no new run and the
comparison is reported as N/A. The digest detects an edited record. It is not a
signature and cannot prove who made the record.
