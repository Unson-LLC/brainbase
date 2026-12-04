import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const root = process.cwd();

// PR #1138 verification: widening the published `ReasoningGateMode` union with
// `compact_non_exposed_v32` broke consumers that map every mode exhaustively
// (`Record<ReasoningGateMode, string>` failed with TS2741). The v3.2 gate is
// selected through additive `Supported*` types instead.
describe('@unson/brainbase-mcp/judgment-host reasoning gate types stay backwards compatible', () => {
  it('compiles a v3.x exhaustive consumer and an opt-in v3.2 consumer against packaged declarations under strict tsc', async () => {
    const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    expect(manifest.exports['./judgment-host']).toEqual({
      types: './dist/judgment-host.d.ts',
      import: './dist/judgment-host.js'
    });
    expect(manifest.exports['./remote-judgment-hook-http']).toEqual({
      types: './dist/remote-judgment-hook-http.d.ts',
      import: './dist/remote-judgment-hook-http.js'
    });
    const isolatedRoot = await mkdtemp(path.join(os.tmpdir(), 'brainbase-judgment-host-types-'));
    try {
      const packageRoot = path.join(isolatedRoot, 'node_modules', '@unson', 'brainbase-mcp');
      await cp(path.join(root, 'dist'), path.join(packageRoot, 'dist'), { recursive: true });
      await writeFile(path.join(packageRoot, 'package.json'), JSON.stringify(manifest));
      await writeFile(path.join(isolatedRoot, 'package.json'), '{"type":"module"}');
      await writeFile(path.join(isolatedRoot, 'consumer.ts'), `
import {
  REASONING_GATE_MODES,
  resolveReasoningGateMode,
  resolveSupportedReasoningGateMode,
  runJudgmentHost,
  type JudgmentHostOptions,
  type ReasoningGateHostConfig,
  type ReasoningGateMode,
  type ReasoningGateTelemetryEvent,
  type SupportedJudgmentHostOptions,
  type SupportedReasoningGateMode,
} from '@unson/brainbase-mcp/judgment-host';
import {
  handleRemoteJudgmentHookRequest,
  type RemoteJudgmentHookDispatchResult,
  type RemoteJudgmentHookRequest,
  type SupportedRemoteJudgmentHookDispatchResult,
  type SupportedRemoteJudgmentHookRequest,
} from '@unson/brainbase-mcp/remote-judgment-hook-http';

// Verifier reproduction (issuecomment-7366701881): exhaustive v3.x mapping keeps compiling.
export const descriptions: Record<ReasoningGateMode, string> = {
  off: 'off',
  compact_4block_v3: 'v3',
  compact_4block_with_wm: 'world model',
};

function assertNever(value: never): never { throw new Error(String(value)); }
export function label(mode: ReasoningGateMode): string {
  switch (mode) {
    case 'off': return 'off';
    case 'compact_4block_v3': return 'v3';
    case 'compact_4block_with_wm': return 'wm';
    default: return assertNever(mode);
  }
}

// Prior exported signatures still return the closed v3.x union.
const config: ReasoningGateHostConfig = { reasoningGateMode: 'compact_4block_v2' };
const legacyMode: ReasoningGateMode = resolveReasoningGateMode(config, {});
const listed: readonly ReasoningGateMode[] = REASONING_GATE_MODES;
const legacyOptions: JudgmentHostOptions = {
  reasoningGateMode: 'compact_4block_v3',
  onReasoningGateTelemetry: (event: ReasoningGateTelemetryEvent) => { void descriptions[event.reasoning_gate_mode]; },
};
const legacyRun: Promise<unknown> = runJudgmentHost({ prompt: 'x', session_id: 's', turn_id: 't' }, legacyOptions);
const remote: RemoteJudgmentHookDispatchResult = { output: {}, reasoningGateMode: legacyMode };

// v3.2 is opt-in through the additive types.
const supported: SupportedReasoningGateMode = resolveSupportedReasoningGateMode({ reasoningGateMode: 'compact_non_exposed_v32' }, {});
const v32Options: SupportedJudgmentHostOptions = {
  reasoningGateMode: 'compact_non_exposed_v32',
  onSupportedReasoningGateTelemetry: (event) => { const mode: SupportedReasoningGateMode = event.reasoning_gate_mode; void mode; },
};
const v32Run: Promise<unknown> = runJudgmentHost({ prompt: 'x', session_id: 's', turn_id: 't' }, v32Options);

// Remote HTTP Hook: legacy request/callback signatures still compile and are
// accepted by the handler; v3.2 is opt-in through the additive Supported* types.
const legacyRemoteRequest: RemoteJudgmentHookRequest = {
  body: undefined as unknown as RemoteJudgmentHookRequest['body'],
  bearerToken: 'token',
  isAuthorized: () => true,
  dispatch: async (): Promise<RemoteJudgmentHookDispatchResult> => ({ output: {}, reasoningGateMode: 'compact_4block_v3' }),
  onReasoningGateTelemetry: (details) => { void descriptions[details.reasoning_gate_mode]; },
};
const legacyRemoteRun: Promise<unknown> = handleRemoteJudgmentHookRequest(legacyRemoteRequest);
const widenedRequest: SupportedRemoteJudgmentHookRequest = legacyRemoteRequest;
const widenedResult: SupportedRemoteJudgmentHookDispatchResult = remote;
const v32RemoteRequest: SupportedRemoteJudgmentHookRequest = {
  ...legacyRemoteRequest,
  dispatch: async () => ({ output: {}, reasoningGateApplied: true, reasoningGateMode: 'compact_non_exposed_v32' }),
  onSupportedReasoningGateTelemetry: (details) => { const mode: SupportedReasoningGateMode = details.reasoning_gate_mode; void mode; },
};
const v32RemoteRun: Promise<unknown> = handleRemoteJudgmentHookRequest(v32RemoteRequest);
void listed; void legacyRun; void remote; void supported; void v32Run;
void legacyRemoteRun; void widenedRequest; void widenedResult; void v32RemoteRun;
`);
      await writeFile(path.join(isolatedRoot, 'v32-not-legacy.ts'), `
import type { ReasoningGateMode } from '@unson/brainbase-mcp/judgment-host';
import type { RemoteJudgmentHookDispatchResult } from '@unson/brainbase-mcp/remote-judgment-hook-http';
// @ts-expect-error The published v3.x union must not include the opt-in v3.2 gate.
export const notLegacy: ReasoningGateMode = 'compact_non_exposed_v32';
// @ts-expect-error The published remote dispatch result must not accept the opt-in v3.2 gate.
export const notLegacyRemote: RemoteJudgmentHookDispatchResult = { output: {}, reasoningGateMode: 'compact_non_exposed_v32' };
`);
      execFileSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'),
        '--noEmit', '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
        'consumer.ts', 'v32-not-legacy.ts'
      ], { cwd: isolatedRoot, encoding: 'utf8' });
    } finally {
      await rm(isolatedRoot, { recursive: true, force: true });
    }
  // A strict tsc run takes over 30s on the shared CI machine under load.
  }, 60_000);
});
