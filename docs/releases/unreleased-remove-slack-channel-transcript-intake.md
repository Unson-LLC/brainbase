# Slack channel transcript intake removed — unreleased

**Breaking change.** The next release removes the public subpath introduced
in #1350. Importing it will fail with `ERR_PACKAGE_PATH_NOT_EXPORTED`.
Published npm packages from `0.52.34` through `0.52.41` remain available
and unchanged. Publication requires separate approval.

## Removed public surface

| Kind | Name | Note |
|---|---|---|
| package export | `@unson/brainbase-mcp/slack-channel-transcript-intake` | Removed `exports["./slack-channel-transcript-intake"]` from `package.json` |
| source | `src/slack-channel-transcript-intake.ts` | Removed the implementation |
| build output | `dist/slack-channel-transcript-intake.js`, `dist/slack-channel-transcript-intake.d.ts` | Removed the JavaScript module and its TypeScript declarations |

**Functions**

- `getSlackChannelTranscriptExtension`
- `isSlackChannelTranscriptFile`
- `isSlackChannelTranscriptSizeAllowed`
- `toJstDateString`
- `parseSlackChannelTranscriptFileName`
- `normalizeSlackChannelMeetingTitle`
- `normalizeSlackChannelTranscriptText`
- `computeNormalizedTranscriptSha256`
- `wordprocessingXmlToPlainText`
- `extractDocxPlainText`
- `decodeSlackChannelTranscriptBytes`
- `prepareSlackChannelTranscript`
- `escapeSlackText`
- `toSlackChannelTranscriptFailureReason`
- `formatSlackChannelTranscriptReply`

**Error class**

- `SlackChannelTranscriptIntakeError`

**Constants**

- `SLACK_CHANNEL_TRANSCRIPT_INTAKE_VERSION`
- `SLACK_CHANNEL_TRANSCRIPT_MAX_BYTES`
- `SLACK_CHANNEL_TRANSCRIPT_MAX_PAST_DAYS`
- `SLACK_CHANNEL_TRANSCRIPT_EXTENSIONS`
- `SLACK_CHANNEL_TRANSCRIPT_FAILURE_REASONS`
- `SLACK_CHANNEL_TRANSCRIPT_ERROR_REASON`
- `DEFAULT_DOCX_EXTRACTION_LIMITS`

**Interfaces**

- `SlackChannelTranscriptFileNameInput`
- `SlackChannelTranscriptFileNameResult`
- `DocxExtractionLimits`
- `SlackChannelTranscriptPrepareInput`
- `PreparedSlackChannelTranscript`

**Type aliases**

- `SlackChannelTranscriptExtension`
- `SlackChannelTranscriptFailureReason`
- `SlackChannelTranscriptErrorCode`
- `SlackChannelTranscriptInstant`
- `SlackChannelTranscriptReplyInput`

The package no longer depends directly on `entities`. It remains a transitive
development dependency through VitePress.

## Consumers checked (2026-12-20)

The OSS repository has no remaining imports of the removed subpath.
External consumers should check their imports before upgrading.

## Migration

The owner retired this module on 2026-12-17 (Item #2932, `e111162`).
For meeting minutes, ask Orca Bot directly in the Slack channel it has joined.
This workflow does not provide a replacement JavaScript API.

If your application still imports the module, pin `@unson/brainbase-mcp` to
exactly `0.52.41` or an earlier published version that includes it (starting
with `0.52.34`). Remove those imports before upgrading.

No npm publication, version bump or deployment is included.
