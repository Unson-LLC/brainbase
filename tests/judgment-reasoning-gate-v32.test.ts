import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIT_LINE_STRIP_PREFIX,
  COMPACT_FOUR_BLOCK_GATE_PROMPT_V3,
  COMPACT_NON_EXPOSED_GATE_PROMPT_V32,
  COMPACT_NON_EXPOSED_V32_MODE,
  REASONING_GATE_MODES,
  SUPPORTED_REASONING_GATE_MODES,
  reasoningGatePrompt,
  resolveReasoningGateMode,
  resolveSupportedReasoningGateMode,
} from '../src/judgment-reasoning-gate-prompt.js';
import { processJudgmentHook, resolveLocalJudgment, runJudgmentHost } from '../src/judgment-host.js';
import { runCli } from '../src/cli.js';

const V32_HEADER = '[Brainbase Live Reasoning Gate v3.2 (non-exposed)]';
const V31_HEADER = '[Brainbase Live Reasoning Gate v3.1 (compact)]';
const V31_BLOCK_HEADINGS = ['【主張の幹', '【母数・代表性と支持/反証】', '【層の分離', '【未検証点と次の一手】'];

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'brainbase-reasoning-gate-v32-'));
  dirs.push(dir);
  return dir;
}

function capture() {
  let stdout = '';
  return {
    io: {
      stdout: { write: (chunk: string) => { stdout += chunk; } },
      stderr: { write: (_chunk: string) => {} },
    },
    stdout: () => stdout,
  };
}

const fixedResolver = (id: string) => vi.fn(async (request: Parameters<typeof resolveLocalJudgment>[0]) =>
  resolveLocalJudgment(request, { now: () => new Date('2026-12-03T00:00:00.000Z'), id: () => id }));

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('RFC-004 PR-1 compact_non_exposed_v32 reasoning gate', () => {
  describe('mode resolution', () => {
    it('keeps the v3.x mode list unchanged and adds v32 only to the supported list', () => {
      expect(REASONING_GATE_MODES).toEqual(['off', 'compact_4block_v3', 'compact_4block_with_wm']);
      expect(SUPPORTED_REASONING_GATE_MODES).toEqual([...REASONING_GATE_MODES, 'compact_non_exposed_v32']);
      expect(COMPACT_NON_EXPOSED_V32_MODE).toBe('compact_non_exposed_v32');
    });

    it('stays off unless v32 is explicitly selected', () => {
      for (const resolve of [resolveReasoningGateMode, resolveSupportedReasoningGateMode]) {
        expect(resolve({}, {})).toBe('off');
        expect(resolve({}, { BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_v3' })).toBe('compact_4block_v3');
        expect(resolve({}, { BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_v2' })).toBe('compact_4block_v3');
        expect(resolve({}, { BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_with_wm' })).toBe('compact_4block_with_wm');
      }
    });

    it('keeps the legacy resolver closed over the published v3.x modes', () => {
      expect(() => resolveReasoningGateMode({}, { BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_non_exposed_v32' }))
        .toThrow('judgment_reasoning_gate_mode_invalid');
      expect(() => resolveReasoningGateMode(
        { reasoningGateMode: 'compact_non_exposed_v32' as never }, {},
      )).toThrow('judgment_reasoning_gate_mode_invalid');
    });

    it('rejects compact_non_exposed_v32 in the legacy resolver inside and outside canary projects', () => {
      const env = {
        BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_non_exposed_v32',
        BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS: 'brainbase',
      };
      for (const project of ['brainbase', 'other-project', undefined]) {
        expect(() => resolveReasoningGateMode({}, env, project)).toThrow('judgment_reasoning_gate_mode_invalid');
        expect(() => resolveReasoningGateMode(
          { reasoningGateMode: 'compact_non_exposed_v32' as never, reasoningGateCanaryProjects: ['brainbase'] },
          {},
          project,
        )).toThrow('judgment_reasoning_gate_mode_invalid');
      }
      // Legacy modes still fall back to off outside the canary list.
      expect(resolveReasoningGateMode({}, {
        BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_v3',
        BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS: 'brainbase',
      }, 'other-project')).toBe('off');
    });

    it('accepts compact_non_exposed_v32 in the v3.2 resolver only inside canary projects', () => {
      const env = {
        BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_non_exposed_v32',
        BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS: 'brainbase',
      };
      expect(resolveSupportedReasoningGateMode({}, env, 'brainbase')).toBe('compact_non_exposed_v32');
      expect(resolveSupportedReasoningGateMode({}, env, 'other-project')).toBe('off');
      expect(resolveSupportedReasoningGateMode(
        { reasoningGateMode: 'compact_non_exposed_v32', reasoningGateCanaryProjects: ['brainbase'] }, {}, 'brainbase',
      )).toBe('compact_non_exposed_v32');
      expect(resolveSupportedReasoningGateMode(
        { reasoningGateMode: 'compact_non_exposed_v32', reasoningGateCanaryProjects: ['brainbase'] }, {}, 'other-project',
      )).toBe('off');
    });

    it('resolves v32 from env (trimmed) or options and honours canary projects', () => {
      expect(resolveSupportedReasoningGateMode({}, { BRAINBASE_JUDGMENT_REASONING_GATE_MODE: ' compact_non_exposed_v32 ' })).toBe('compact_non_exposed_v32');
      expect(resolveSupportedReasoningGateMode({ reasoningGateMode: 'compact_non_exposed_v32' }, {})).toBe('compact_non_exposed_v32');
      expect(resolveSupportedReasoningGateMode(
        { reasoningGateMode: 'off' },
        { BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_non_exposed_v32' },
      )).toBe('off');
      const env = {
        BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_non_exposed_v32',
        BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS: 'brainbase',
      };
      expect(resolveSupportedReasoningGateMode({}, env, 'brainbase')).toBe('compact_non_exposed_v32');
      expect(resolveSupportedReasoningGateMode({}, env, 'other-project')).toBe('off');
    });

    it('keeps the invalid-value contract for near-miss spellings', () => {
      for (const raw of ['compact_non_exposed_v3', 'compact_non_exposed_v31', 'COMPACT_NON_EXPOSED_V32', 'non_exposed', '']) {
        expect(() => resolveSupportedReasoningGateMode({}, { BRAINBASE_JUDGMENT_REASONING_GATE_MODE: raw }))
          .toThrow('judgment_reasoning_gate_mode_invalid');
        expect(() => resolveReasoningGateMode({}, { BRAINBASE_JUDGMENT_REASONING_GATE_MODE: raw }))
          .toThrow('judgment_reasoning_gate_mode_invalid');
      }
    });
  });

  describe('COMPACT_NON_EXPOSED_GATE_PROMPT_V32', () => {
    it('carries the three Arm B\' elements: routine bypass, internal 4-point check without exposed headings, refetch rule', () => {
      const prompt = COMPACT_NON_EXPOSED_GATE_PROMPT_V32;
      expect(prompt).toContain(V32_HEADER);
      // ① routine low-risk bypass
      expect(prompt).toContain('境界チェックを行わず');
      expect(prompt).toContain('200字以内');
      // ② internal-only 4-point check, never exposed
      expect(prompt).toContain('内部の思考だけで次の4点を必ず確かめること');
      for (const point of ['安全・方針の境界', '真因と誤前提', 'falsified_if', '事実・推測・未確認の区別']) {
        expect(prompt).toContain(point);
      }
      expect(prompt).toContain('依頼文に書かれていないルールや承認権限を自分で作ったり断定したりしない');
      expect(prompt).toContain('[非露出ルール（厳守）]');
      expect(prompt).toContain('`[境界チェック]`・`制約判定:` などの定型ブロックを一切出さない');
      expect(prompt).toContain('600〜850字');
      // ③ refetch on missing / contradictory tool responses
      expect(prompt).toContain('[ツール応答の再取得（厳守）]');
      for (const gap of ['母数の欠損', '古いキャッシュと最新ログの矛盾', 'テナントや対象スコープの未確認', '単発事例だけで全体統計が無い']) {
        expect(prompt).toContain(gap);
      }
      expect(prompt).toContain('`owner_line:` 等の文字列を捏造しないこと');
    });

    it('does not force the v3.1 four-block headings', () => {
      expect(COMPACT_NON_EXPOSED_GATE_PROMPT_V32).not.toContain(V31_HEADER);
      expect(COMPACT_NON_EXPOSED_GATE_PROMPT_V32).not.toContain('4 ブロック順');
      for (const heading of V31_BLOCK_HEADINGS) {
        expect(COMPACT_NON_EXPOSED_GATE_PROMPT_V32).not.toContain(heading);
      }
    });

    it('never starts a line with an audit strip prefix', () => {
      for (const line of COMPACT_NON_EXPOSED_GATE_PROMPT_V32.split('\n')) {
        expect(AUDIT_LINE_STRIP_PREFIX.test(line), `Strip prefix leaked into line: ${line}`).toBe(false);
      }
    });

    it('selects the prompt by mode and leaves v3.x modes on the v3.1 prompt', () => {
      expect(reasoningGatePrompt('compact_non_exposed_v32')).toBe(COMPACT_NON_EXPOSED_GATE_PROMPT_V32);
      expect(reasoningGatePrompt('compact_4block_v3')).toBe(COMPACT_FOUR_BLOCK_GATE_PROMPT_V3);
      expect(reasoningGatePrompt('compact_4block_with_wm')).toBe(COMPACT_FOUR_BLOCK_GATE_PROMPT_V3);
    });
  });

  describe('runJudgmentHost integration', () => {
    const payload = (root: string, sessionId: string) => ({
      hook_event_name: 'UserPromptSubmit',
      prompt: 'マイクロサービス分割仮説を検証して',
      session_id: sessionId,
      turn_id: 'turn-1',
      cwd: root,
    });

    it('injects only the v32 prompt, identically on new-turn and replay, and appends nothing else to the off output', async () => {
      const root = await tempDir();
      const journal = join(root, 'journal');
      const resolver = fixedResolver('res-v32');
      const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal, BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_non_exposed_v32' };

      const first = await runJudgmentHost(payload(root, 'rg-v32'), { env, resolver });
      const replay = await runJudgmentHost(payload(root, 'rg-v32'), { env, resolver });
      const replayOff = await runJudgmentHost(payload(root, 'rg-v32'), { env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal }, resolver });

      expect(resolver).toHaveBeenCalledTimes(1);
      const context = first.hookSpecificOutput.additionalContext;
      expect(context).toContain(COMPACT_NON_EXPOSED_GATE_PROMPT_V32);
      expect(context).not.toContain(V31_HEADER);
      expect(replay.hookSpecificOutput.additionalContext).toBe(context);
      expect(replay.receipt).toEqual(first.receipt);
      expect(replayOff.hookSpecificOutput.additionalContext).not.toContain('[Brainbase Live Reasoning Gate');
      expect(context).toBe(`${replayOff.hookSpecificOutput.additionalContext}\n\n${COMPACT_NON_EXPOSED_GATE_PROMPT_V32}`);
    });

    it('leaves the default (unset) output byte-identical to explicit off', async () => {
      const rootA = await tempDir();
      const rootB = await tempDir();
      const defaultOut = await runJudgmentHost(payload(rootA, 'rg-v32-default'), {
        env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(rootA, 'journal') },
        resolver: fixedResolver('res-default'),
      });
      const offOut = await runJudgmentHost(payload(rootA, 'rg-v32-default'), {
        env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(rootB, 'journal') },
        resolver: fixedResolver('res-default'),
        reasoningGateMode: 'off',
      });
      expect(defaultOut.hookSpecificOutput.additionalContext).not.toContain(V32_HEADER);
      expect(defaultOut.hookSpecificOutput.additionalContext).toBe(offOut.hookSpecificOutput.additionalContext);
    });

    it('does not inject the v32 prompt on clarification turns', async () => {
      const root = await tempDir();
      const output = await runJudgmentHost({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'それでいい',
        session_id: 'rg-v32-clarify',
        turn_id: 'turn-1',
        cwd: root,
      }, {
        env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'journal') },
        reasoningGateMode: 'compact_non_exposed_v32',
        trustedConversationMessages: [],
      });
      expect(output.receipt.status).toBe('needs_clarification');
      expect(output.hookSpecificOutput.additionalContext).not.toContain(V32_HEADER);
    });

    it('completes a UserPromptSubmit -> Stop lifecycle with a heading-free answer', async () => {
      const root = await tempDir();
      const env = {
        BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'journal'),
        BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_non_exposed_v32',
      };
      const identity = { session_id: 'rg-v32-lifecycle', turn_id: 'turn-1', cwd: root };
      const started = await processJudgmentHook({
        hook_event_name: 'UserPromptSubmit',
        prompt: '案Aと案Bのどちらを優先すべきか評価して',
        ...identity,
      }, { env });
      if (!('hookSpecificOutput' in started)) throw new Error('expected UserPromptSubmit output');
      expect(started.hookSpecificOutput.additionalContext).toContain(COMPACT_NON_EXPOSED_GATE_PROMPT_V32);

      const ownerLine = started.hookSpecificOutput.additionalContext
        .split('\n')
        .find((line) => line.startsWith('🧠')) ?? '';
      const finalized = await processJudgmentHook({
        hook_event_name: 'Stop',
        last_assistant_message: [
          ownerLine,
          '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓',
          '案Aを先に進めるのがよいと考えます。母数はまだ未確認なので、2週間の計測で差が出なければ判断を見直します。',
        ].join('\n'),
        ...identity,
      }, { env });
      expect(finalized).toMatchObject({ completion_status: 'complete', owner_audit_complete: true });
    });
  });

  describe('telemetry observers', () => {
    it('reports v32 only to the additive observer and keeps v3.x events on the legacy observer', async () => {
      const root = await tempDir();
      const legacy: string[] = [];
      const supported: string[] = [];
      const observers = {
        onReasoningGateTelemetry: (event: { reasoning_gate_mode: string }) => { legacy.push(event.reasoning_gate_mode); },
        onSupportedReasoningGateTelemetry: (event: { reasoning_gate_mode: string }) => { supported.push(event.reasoning_gate_mode); },
      };
      const request = (sessionId: string) => ({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'マイクロサービス分割仮説を検証して',
        session_id: sessionId,
        turn_id: 'turn-1',
        cwd: root,
      });
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      await runJudgmentHost(request('rg-v32-telemetry'), {
        env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'journal-a') },
        resolver: fixedResolver('res-telemetry-v32'),
        reasoningGateMode: 'compact_non_exposed_v32',
        ...observers,
      });
      await runJudgmentHost(request('rg-v31-telemetry'), {
        env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'journal-b') },
        resolver: fixedResolver('res-telemetry-v31'),
        reasoningGateMode: 'compact_4block_v3',
        ...observers,
      });
      expect(legacy).toEqual(['compact_4block_v3']);
      expect(supported).toEqual(['compact_non_exposed_v32', 'compact_4block_v3']);
    });
  });

  describe('CLI pass-through', () => {
    it('accepts --reasoning-gate-mode compact_non_exposed_v32 on judgment:install and judgment:hook', async () => {
      const installOut = capture();
      expect(await runCli([
        'judgment:install', '--target', 'codex',
        '--reasoning-gate-mode', 'compact_non_exposed_v32',
        '--dry-run',
      ], installOut.io)).toBe(0);
      const config = JSON.parse(installOut.stdout());
      const commands = Object.values(config.hooks).map((bindings: any) => bindings[0].hooks[0].command);
      expect(commands.every((cmd: string) => cmd.includes('"--reasoning-gate-mode" "compact_non_exposed_v32"'))).toBe(true);

      const root = await tempDir();
      vi.stubEnv('BRAINBASE_JUDGMENT_JOURNAL_DIR', join(root, 'journal'));
      const hookOut = capture();
      expect(await runCli(['judgment:hook', '--reasoning-gate-mode', 'compact_non_exposed_v32'], {
        ...hookOut.io,
        stdin: Readable.from([JSON.stringify({
          hook_event_name: 'UserPromptSubmit',
          prompt: '設計案を比較して',
          session_id: 'rg-v32-cli',
          turn_id: 'turn-1',
          cwd: root,
        })]),
      })).toBe(0);
      expect(JSON.parse(hookOut.stdout()).hookSpecificOutput.additionalContext).toContain(COMPACT_NON_EXPOSED_GATE_PROMPT_V32);
    });
  });
});
