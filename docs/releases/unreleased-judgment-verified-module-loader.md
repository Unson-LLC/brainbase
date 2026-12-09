# Judgment harness verified module loader and consumer `varDir` input

Unreleased; publish needs separate approval. Additive only: no existing export,
default path, or error code changes.

## Added public surface

| Kind | Name | Note |
|---|---|---|
| subpath | `@unson/brainbase-mcp/judgment-verified-module-loader` | New package export. |
| function | `loadVerifiedPackageModule` | Loads one module from a SHA-256 pinned `npm pack` tarball (`packageTarball` or `packageBytes`). The pin is bound to the extracted bytes; module specifiers and package-relative files come only from explicit allowlists; link, special, duplicate, and escaping tar entries are rejected; the required export contract is checked before return. |
| port | `verifier` (optional) | Extra artifact check (signature, manifest, provenance). Throwing, rejecting, or returning `false` fails closed with `judgment_event_oss_package_verifier_rejected`; nothing is extracted or imported. |
| port | `importModule` (optional) | Replaces the default dynamic `import()` of the extracted file. |
| constant | `JUDGMENT_HARNESS_VERIFIED_MODULES` | Manifest of the judgment harness subpaths (`judgment-event-outbox`, `judgment-host`, `judgment-runtime-resolution`, `judgment-lifecycle-core`), their `dist/` files, and minimum required exports. |
| function | `loadVerifiedJudgmentHarnessModule` | Uses the manifest (or an injected `manifest`) as the only allowlist. |
| option | `createJudgmentKnowledgeEventOssConsumer({ varDir \| root \| outboxDir \| env, ... })` | When `paths` is omitted, the consumer resolves them once with `resolveJudgmentKnowledgeEventOssPaths` and fails at construction when no state directory is available. Passing `paths` behaves exactly as before. |

Error codes keep the `judgment_event_oss_*` names already used by consumer
adapters so they can switch to this loader without changing their failure
contract. The loader never reads environment variables, runs install hooks, or
downloads anything; selecting a tarball and digest stays with the consumer.

## Path precedence fix

`resolveJudgmentKnowledgeEventOssPaths` (and the consumer when `paths` is
omitted) now treats a caller-supplied `varDir` or `root` as authoritative:
`BRAINBASE_VAR_DIR`, `BRAINBASE_JUDGMENT_JOURNAL_DIR`, and
`BRAINBASE_KNOWLEDGE_EVENT_{OUTBOX,DELIVERY_RECEIPT,DELIVERY_RECEIPTS}_DIR`
apply only when neither is given. Explicit `outboxDir` / `deliveryReceiptDir`
still win, and `repoDir`-only or env-only callers resolve exactly as before.
Previously an explicit `root` could be redirected by those env variables.
