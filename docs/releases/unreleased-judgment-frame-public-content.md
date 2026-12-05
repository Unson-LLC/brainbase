# New judgment frames require a summary and reason (unreleased, breaking)

The public MCP tool `brainbase_judgment_frame_record` now requires
`public_frame.summary` and `public_frame.reason` on every new record. Calls
that previously omitted `public_frame` no longer record a judgment. The tool
handler returns `judgment_frame_invalid` for missing or invalid public content.

## Migrate callers before upgrading

Update MCP clients and judgment hooks to supply both fields explicitly:

```json
{
  "public_frame": {
    "summary": "Use the existing review queue for this request.",
    "reason": "The queue already tracks who owns the review and when it is due."
  }
}
```

Include this object alongside the existing record arguments. Each field must
be a non-blank string of at most 2,000 characters. The tool rejects control
characters and credential-like values. Write for the owner-facing judgment
history and omit private source text and internal reasoning. Send only `summary` and `reason` inside `public_frame`. The server
preserves both strings as submitted and computes the public frame digest
and full record digest.

Existing stored records without `public_frame` remain readable and require
no backfill.
