# Unrated authority changes require an explicit judgment stop (unreleased, breaking)

In the public `@unson/brainbase-mcp/judgment-state-tools` export
(`./judgment-state-tools`), `evaluateJudgmentStopStatePolicy` changes its
result for partial receipts in `implicit_completed` mode when a stop state is
required and no stop has been recorded. This affects receipts with
`classification.risk === undefined`, `classification.action_kind` set to
`'write'` or `'external'`, and `'authority_boundary'` in
`classification.signals`.

These receipts previously completed implicitly. The policy now returns
`explicit_required: true`, `reason: 'high_risk_turn'`,
`high_risk_category: 'schema_or_authority_change'`, and
`implicit_record: null`.

## Migrate callers before upgrading

When the policy returns `explicit_required: true`, route the turn through
your explicit stop-state recording flow. Keep the turn pending until the
stop is recorded, and only consume an implicit record when
`implicit_record` is present. Add a regression case for both `write` and
`external` receipts with an omitted risk and an `authority_boundary` signal
if your integration produces either kind of receipt.
