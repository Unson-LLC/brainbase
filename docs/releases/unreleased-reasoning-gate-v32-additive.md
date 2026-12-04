# Reasoning gate v3.2 (`compact_non_exposed_v32`) — unreleased (additive, non-breaking)

Unreleased; publish needs separate approval. This change implements RFC-004 PR-1
(#1138). The opt-in v3.2 non-exposed gate is added without changing any
previously published type, signature or default.

## Unchanged public surface (`@unson/brainbase-mcp/judgment-host`)

| Kind | Name | Contract |
|---|---|---|
| type | `ReasoningGateMode` | Stays `'off' \| 'compact_4block_v3' \| 'compact_4block_with_wm'`. Exhaustive consumers such as `Record<ReasoningGateMode, string>` keep compiling (the first PR head failed this with TS2741). |
| const | `REASONING_GATE_MODES` | Unchanged three-entry list. |
| type | `ReasoningGateHostConfig` | Unchanged; `reasoningGateMode?: ReasoningGateMode \| 'compact_4block_v2'`. |
| function | `resolveReasoningGateMode(options, env, projectCode?): ReasoningGateMode` | Unchanged signature and results. It still returns only v3.x modes and still throws `Error('judgment_reasoning_gate_mode_invalid')` for `compact_non_exposed_v32`, as it did before this change. |
| type | `JudgmentHostOptions` | Unchanged fields. Values of this type are still accepted by `runJudgmentHost` and `processJudgmentHook`. |
| type | `ReasoningGateTelemetryEvent` / `onReasoningGateTelemetry` | Unchanged. The legacy observer receives only v3.x modes; it is not called for v3.2 turns. |
| type | `RemoteJudgmentHookDispatchResult` (`/remote-judgment-hook-http`) | Unchanged; `reasoningGateMode?: ReasoningGateMode`. |
| type | `RemoteJudgmentHookRequest` / `RemoteJudgmentHookDispatch` (`/remote-judgment-hook-http`) | Unchanged fields and callback signatures. `onReasoningGateTelemetry` still receives only v3.x modes; it is not called for v3.2 turns. |

## Additive public surface

- `COMPACT_NON_EXPOSED_V32_MODE`, `COMPACT_NON_EXPOSED_GATE_PROMPT_V32`,
  `SUPPORTED_REASONING_GATE_MODES` (v3.x modes plus `compact_non_exposed_v32`).
- `SupportedReasoningGateMode`, `SupportedReasoningGateHostConfig`,
  `resolveSupportedReasoningGateMode()` and `isReasoningGateMode()` (from
  `src/judgment-reasoning-gate-prompt.ts`, used by the Host and CLI).
- `SupportedJudgmentHostOptions` (`JudgmentHostOptions` with
  `reasoningGateMode?: SupportedReasoningGateMode | 'compact_4block_v2'` and
  `onSupportedReasoningGateTelemetry`), and `SupportedReasoningGateTelemetryEvent`.
- `runJudgmentHost` and `processJudgmentHook` take `SupportedJudgmentHostOptions`.
  Every `JudgmentHostOptions` value is assignable to it, so existing callers
  compile unchanged.

- Remote HTTP Hook (`@unson/brainbase-mcp/remote-judgment-hook-http`, RFC-004
  Phase 2 `/host/judgment/hook`): `SupportedRemoteJudgmentHookDispatchResult`,
  `SupportedRemoteJudgmentHookDispatch`, `SupportedRemoteJudgmentHookRequest`
  (adds `onSupportedReasoningGateTelemetry`) and the telemetry detail types
  `RemoteJudgmentHookReasoningGateTelemetry` /
  `SupportedRemoteJudgmentHookReasoningGateTelemetry`.
  `handleRemoteJudgmentHookRequest` takes `SupportedRemoteJudgmentHookRequest`;
  every `RemoteJudgmentHookRequest` value is assignable to it.

## Runtime compatibility

- Default stays `off`; unset output is byte-identical to explicit `off`.
- `compact_4block_v3`, `compact_4block_v2` (alias) and `compact_4block_with_wm`
  still inject the v3.1 prompt through the CLI (`--reasoning-gate-mode`), the
  `BRAINBASE_JUDGMENT_REASONING_GATE_MODE` environment variable and Host options.
- `compact_non_exposed_v32` is selected only when named explicitly on one of
  those paths. Unknown values still throw `judgment_reasoning_gate_mode_invalid`.
- Remote HTTP Hook telemetry stays fail-open. A v3.x mode from the dispatcher
  reaches `onReasoningGateTelemetry` as before and also
  `onSupportedReasoningGateTelemetry`; `compact_non_exposed_v32` reaches only
  `onSupportedReasoningGateTelemetry`. A mode string outside
  `SUPPORTED_REASONING_GATE_MODES` (only possible from an untyped dispatcher)
  reaches neither observer.
- stderr telemetry (`BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY`) reports the
  actual mode, including `compact_non_exposed_v32`.

## Verification

- `tests/judgment-host-public-types-compat.test.ts` copies the built `dist/`
  into an isolated `node_modules/@unson/brainbase-mcp` and compiles, under
  strict `tsc`, the verifier's `Record<ReasoningGateMode, string>` consumer, an
  `assertNever` switch, the legacy resolver/options/telemetry signatures and an
  opt-in v3.2 consumer, plus legacy and v3.2 consumers of the remote HTTP Hook
  request and dispatch result types. A `@ts-expect-error` check pins that
  `compact_non_exposed_v32` is not a `ReasoningGateMode`.

No npm publication, version bump or deployment is included.
