import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeJudgmentPreToolUseDecision,
  processJudgmentHook,
  type JudgmentPreToolUseContext,
  type JudgmentPreToolUsePort
} from '../src/judgment-host.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

async function setup(preToolUse?: JudgmentPreToolUsePort, { start = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pre-tool-use-'));
  dirs.push(root);
  const journal = join(root, 'journal');
  const options = { env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal }, ...(preToolUse ? { preToolUse } : {}) };
  const identity = { session_id: 'session-pre', turn_id: 'turn-1', cwd: root };
  if (start) {
    await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, options);
    await processJudgmentHook({
      hook_event_name: 'PostToolUse', ...identity, tool_use_id: 'tool-read', tool_name: 'search',
      tool_input: { query: 'Alpha' }, tool_response: { content: [{ type: 'text', text: '{"results":[]}' }] }
    }, options);
  }
  const preTool = () => processJudgmentHook({
    hook_event_name: 'PreToolUse', ...identity, tool_use_id: 'tool-edit', tool_name: 'apply_patch',
    tool_input: { patch: '*** Begin Patch' }
  }, options);
  return { preTool, journal, identity };
}

describe('PreToolUse port: not injected', () => {
  it('returns no Host output, as before', async () => {
    const { preTool } = await setup();
    expect(await preTool()).toEqual({});
  });
});

describe('PreToolUse port: injected', () => {
  it('hands the port the adopted turn and recorded events, and returns {} for null', async () => {
    const decide = vi.fn(() => null);
    const { preTool, identity } = await setup({ decide });
    expect(await preTool()).toEqual({});
    const context = decide.mock.calls[0][0] as unknown as JudgmentPreToolUseContext;
    expect(context).toMatchObject({
      session_ref: digest(identity.session_id),
      turn_id: 'turn-1',
      cwd: identity.cwd,
      tool: { name: 'apply_patch', use_id: 'tool-edit', input: { patch: '*** Begin Patch' } }
    });
    expect(context.episode?.request.request).toBe('Alphaを検索して');
    expect(context.episode?.receipt.turn_id).toBe('turn-1');
    expect(context.events.map((event) => event.tool_use_id)).toEqual(['tool-read']);
    expect(Object.isFrozen(context)).toBe(true);
  });

  it('passes episode null when the turn has not started', async () => {
    const decide = vi.fn(() => null);
    const { preTool } = await setup({ decide }, { start: false });
    await preTool();
    expect(decide.mock.calls[0][0]).toMatchObject({ episode: null, events: [] });
  });

  it.each(['deny', 'ask'] as const)('maps a %s decision to the hook permission output', async (decision) => {
    const { preTool } = await setup({ decide: () => ({ decision, reason: '採用済みの判断の範囲外です', context: '先に正本を読む' }) });
    expect(await preTool()).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: decision,
        permissionDecisionReason: '採用済みの判断の範囲外です',
        additionalContext: '先に正本を読む'
      }
    });
  });

  it('adds model context without a permission decision', async () => {
    const { preTool } = await setup({ decide: () => ({ context: 'この変更は判断ノードXに従う' }) });
    expect(await preTool()).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'この変更は判断ノードXに従う' }
    });
  });

  it('never grants authority: an allow decision becomes a non-denying warning', async () => {
    const { preTool } = await setup({ decide: () => ({ decision: 'allow', reason: 'ok' }) as never });
    const output = await preTool() as Record<string, any>;
    expect(output.hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(output.systemMessage).toContain('judgment_pre_tool_use_decision_invalid');
  });

  it('does not deny when the port throws', async () => {
    const { preTool } = await setup({ decide: () => { throw new Error('internal detail'); } });
    const output = await preTool() as Record<string, any>;
    expect(output.hookSpecificOutput).not.toHaveProperty('permissionDecision');
    expect(output.systemMessage).toContain('judgment_pre_tool_use_port_failed');
    expect(JSON.stringify(output)).not.toContain('internal detail');
  });

  it('does not deny and does not call the port when the journal is unreadable', async () => {
    const decide = vi.fn(() => ({ decision: 'deny' as const, reason: 'x' }));
    const { preTool, journal, identity } = await setup({ decide });
    await writeFile(join(journal, digest(identity.session_id), `${digest('turn-1')}.episode.json`), '{broken');
    const output = await preTool() as Record<string, any>;
    expect(decide).not.toHaveBeenCalled();
    expect(output.hookSpecificOutput).not.toHaveProperty('permissionDecision');
    expect(output.systemMessage).toContain('judgment_episode_unavailable');
  });
});

describe('normalizeJudgmentPreToolUseDecision', () => {
  it.each([
    ['allow', { decision: 'allow', reason: 'x' }],
    ['a missing reason', { decision: 'deny' }],
    ['an extra key', { decision: 'deny', reason: 'x', updatedInput: {} }],
    ['empty context', { context: ' ' }],
    ['context with an extra key', { context: 'x', permissionDecision: 'allow' }],
    ['a string', 'deny']
  ])('rejects %s', (_label, value) => {
    expect(() => normalizeJudgmentPreToolUseDecision(value)).toThrow('judgment_pre_tool_use_decision_invalid');
  });
});
