import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  judgmentControlToolCall,
  normalizeJudgmentSubagentBinding,
  normalizeJudgmentToolCompletions,
  normalizeJudgmentTurnRequest,
  processJudgmentHook,
  type JudgmentHostOptions,
  type JudgmentToolEventClassifier
} from '../src/judgment-host.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const SEARCH_RESPONSE = { content: [{ type: 'text', text: '{"results":[]}' }] };

async function workspace(extra: Partial<JudgmentHostOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'delegation-'));
  dirs.push(root);
  const journal = join(root, 'journal');
  const sessions = join(root, 'sessions');
  await mkdir(sessions, { recursive: true });
  const transcript = join(sessions, 'rollout.jsonl');
  await writeFile(transcript, `${JSON.stringify({ type: 'session_meta', payload: { id: 'session-parent' } })}\n`);
  const options: JudgmentHostOptions = {
    env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal, BRAINBASE_JUDGMENT_TRANSCRIPT_ROOTS: sessions },
    ...extra
  };
  const parent = { session_id: 'session-parent', turn_id: 'turn-1', cwd: root, transcript_path: transcript };
  const start = (prompt = 'Alphaを検索して') => processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt, ...parent }, options);
  const journalText = async () => {
    const names = await readdir(journal, { recursive: true });
    const files = names.map(String).filter((name) => name.endsWith('.json'));
    return (await Promise.all(files.map((name) => readFile(join(journal, name), 'utf8')))).join('\n');
  };
  return { root, journal, transcript, options, parent, start, journalText };
}

describe('delegation answers are validated', () => {
  it('accepts a request, trims it, and rejects an empty or oversized one', () => {
    expect(normalizeJudgmentTurnRequest(null)).toBeNull();
    expect(normalizeJudgmentTurnRequest('  委任の依頼  ')).toBe('委任の依頼');
    expect(() => normalizeJudgmentTurnRequest('  ')).toThrow('judgment_turn_request_invalid');
    expect(() => normalizeJudgmentTurnRequest('x'.repeat(64 * 1024 + 1))).toThrow('judgment_turn_request_invalid');
  });

  it('drops the reporting call, deduplicates, and fails on a conflicting duplicate', () => {
    const item = { tool_name: 'search', tool_use_id: 'inner-1', tool_input: { query: 'A' }, tool_response: SEARCH_RESPONSE, failed: false };
    expect(normalizeJudgmentToolCompletions([item, item, { ...item, tool_use_id: 'outer' }], 'outer')).toEqual([item]);
    expect(() => normalizeJudgmentToolCompletions([item, { ...item, tool_input: { query: 'B' } }], 'outer'))
      .toThrow('judgment_tool_completion_conflict');
    expect(() => normalizeJudgmentToolCompletions([{ ...item, extra: 1 }], 'outer')).toThrow('judgment_tool_completion_invalid');
    expect(() => normalizeJudgmentToolCompletions([{ ...item, failed: 'no' }], 'outer')).toThrow('judgment_tool_completion_invalid');
  });

  it('rejects a binding of a child to itself or with an unsafe reference', () => {
    const child = { session_id: 's', turn_id: 't' };
    expect(normalizeJudgmentSubagentBinding({ parent_session_id: 'p', parent_turn_id: 't', child_ref: 'c-1' }, child))
      .toEqual({ parent_session_id: 'p', parent_turn_id: 't', child_ref: 'c-1' });
    expect(() => normalizeJudgmentSubagentBinding({ parent_session_id: 's', parent_turn_id: 't', child_ref: 'c' }, child))
      .toThrow('judgment_subagent_binding_invalid');
    expect(() => normalizeJudgmentSubagentBinding({ parent_session_id: 'p', parent_turn_id: 't', child_ref: 'a b' }, child))
      .toThrow('judgment_subagent_binding_invalid');
  });

  it('recognizes control tools by name and inside wrapped code', () => {
    expect(judgmentControlToolCall('mcp__brainbase__brainbase_resolve_turn', {})).toBe(true);
    expect(judgmentControlToolCall('exec', { code: 'await tools.brainbase_judgment_state_record({})' })).toBe(true);
    expect(judgmentControlToolCall('search', { query: 'brainbase' })).toBe(false);
  });
});

describe('turnRequest port', () => {
  it('uses the delegated request from the transcript instead of the prompt', async () => {
    const resolve = vi.fn(() => '委任されたAlphaの調査');
    const { start, transcript } = await workspace({ turnRequest: { resolve } });
    const output = await start('<subagent_notification>');
    expect(output.receipt).toBeDefined();
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({
      hook_event_name: 'UserPromptSubmit', session_id: 'session-parent', turn_id: 'turn-1', prompt: '<subagent_notification>'
    }));
    expect(resolve.mock.calls[0][0].transcript_path).toMatch(/rollout\.jsonl$/u);
    expect(resolve.mock.calls[0][0].transcript_path.endsWith(transcript.split('/').at(-1) as string)).toBe(true);
  });

  it('keeps the prompt on null and fails the turn when the port fails', async () => {
    const kept = await workspace({ turnRequest: { resolve: () => null } });
    expect((await kept.start()).receipt).toBeDefined();
    const failing = await workspace({ turnRequest: { resolve: () => { throw new Error('raw transcript text'); } } });
    await expect(failing.start()).rejects.toThrow('judgment_turn_request_unavailable');
  });

  it('never offers a transcript path outside the configured roots', async () => {
    const resolve = vi.fn(() => null);
    const { start, root } = await workspace({ turnRequest: { resolve } });
    const outside = join(root, 'outside.jsonl');
    await writeFile(outside, '\n');
    await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'x', session_id: 'session-other', turn_id: 'turn-9', transcript_path: outside }, {
      env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'journal'), BRAINBASE_JUDGMENT_TRANSCRIPT_ROOTS: join(root, 'sessions') },
      turnRequest: { resolve }
    });
    expect(resolve.mock.calls[0][0].transcript_path).toBeNull();
    void start;
  });
});

describe('toolCompletions port', () => {
  it('records an unreported native search before the reporting call, once', async () => {
    const inner = { tool_name: 'search', tool_use_id: 'inner-1', tool_input: { query: 'Alpha' }, tool_response: SEARCH_RESPONSE, failed: false };
    const reconcile = vi.fn(() => [inner]);
    const { start, options, parent } = await workspace({ toolCompletions: { reconcile } });
    const started = await start();
    const outer = { hook_event_name: 'PostToolUse', ...parent, tool_use_id: 'outer-1', tool_name: 'exec', tool_input: { code: '...' }, tool_response: 'done' };
    const first = await processJudgmentHook(outer, options);
    expect(String((first as { systemMessage?: string }).systemMessage)).toContain('Alpha');
    await processJudgmentHook({ ...outer, tool_use_id: 'outer-2' }, options);
    expect(reconcile.mock.calls[1][0].recorded_tool_use_ids).toEqual(['inner-1']);
    expect(reconcile.mock.calls[0][0]).toMatchObject({ current_tool_use_id: 'outer-1', session_id: 'session-parent' });
    const owner = (started.hookSpecificOutput?.additionalContext ?? '').split('\n').find((line) => line.startsWith('🧠')) ?? '';
    const final = await processJudgmentHook({
      hook_event_name: 'Stop', ...parent, last_assistant_message: [owner, String((first as { systemMessage?: string }).systemMessage), '回答'].join('\n')
    }, options);
    expect(final).toMatchObject({ completion_status: 'complete', event_count: 1 });
  });

  it('fails on a completion that conflicts with the recorded call', async () => {
    const inner = { tool_name: 'search', tool_use_id: 'inner-1', tool_input: { query: 'Alpha' }, tool_response: SEARCH_RESPONSE, failed: false };
    let answer = [inner];
    const { start, options, parent } = await workspace({ toolCompletions: { reconcile: () => answer } });
    await start();
    const outer = { hook_event_name: 'PostToolUse', ...parent, tool_use_id: 'outer-1', tool_name: 'exec', tool_input: {}, tool_response: 'done' };
    await processJudgmentHook(outer, options);
    answer = [{ ...inner, tool_input: { query: 'Beta' } }];
    await expect(processJudgmentHook({ ...outer, tool_use_id: 'outer-2' }, options)).rejects.toThrow('judgment_tool_event_conflict');
  });

  it('records a failed organization call through the classifier and fails loudly when the port fails', async () => {
    const classify = vi.fn(() => ({ kind: 'task_read', success: false, safe_metadata: {} }));
    const toolEvents: JudgmentToolEventClassifier = { classify };
    const failedCall = { tool_name: 'mcp__org__get_task', tool_use_id: 'inner-2', tool_input: {}, tool_response: null, failed: true };
    const { start, options, parent } = await workspace({ toolEvents, toolCompletions: { reconcile: () => [failedCall] } });
    await start();
    await processJudgmentHook({ hook_event_name: 'PostToolUse', ...parent, tool_use_id: 'outer-1', tool_name: 'exec', tool_input: {}, tool_response: 'done' }, options);
    expect(classify.mock.calls.map(([context]) => context.tool.use_id)).toEqual(['inner-2', 'outer-1']);
    expect(classify.mock.calls[0][0].tool.failed).toBe(true);
    const broken = await workspace({ toolCompletions: { reconcile: () => { throw new Error('sqlite'); } } });
    await broken.start();
    await expect(processJudgmentHook({ hook_event_name: 'PostToolUse', ...broken.parent, tool_use_id: 'o', tool_name: 'exec', tool_input: {}, tool_response: 'x' }, broken.options))
      .rejects.toThrow('judgment_tool_completion_unavailable');
  });
});

describe('subagent port', () => {
  const child = { session_id: 'session-child', turn_id: 'child-turn' };
  const bindTo = (parentTurn = 'turn-1') => ({ bind: vi.fn(({ session_id }: { session_id: string }) => (
    session_id === 'session-child' ? { parent_session_id: 'session-parent', parent_turn_id: parentTurn, child_ref: 'child-1' } : null
  )) });

  it('denies control tools to a bound child and adds context to other tools', async () => {
    const { start, options } = await workspace({ subagent: bindTo() });
    await start();
    const deny = await processJudgmentHook({ hook_event_name: 'PreToolUse', ...child, tool_name: 'mcp__brainbase__brainbase_resolve_turn', tool_input: {} }, options);
    expect(deny).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    const wrapped = await processJudgmentHook({ hook_event_name: 'PreToolUse', ...child, tool_name: 'exec', tool_input: { code: 'brainbase_judgment_audit_read()' } }, options);
    expect(wrapped).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    const allowed = await processJudgmentHook({ hook_event_name: 'PreToolUse', ...child, tool_name: 'Read', tool_input: {} }, options);
    expect(JSON.stringify(allowed)).toContain('委任範囲内');
    expect(JSON.stringify(allowed)).not.toContain('"allow"');
  });

  it('keeps a child tool call as delegated evidence of the parent turn without its output', async () => {
    const { start, options, journalText } = await workspace({ subagent: bindTo() });
    await start();
    const post = { hook_event_name: 'PostToolUse', ...child, tool_use_id: 'c-1', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: 'raw-child-output' };
    expect(await processJudgmentHook(post, options)).toEqual({});
    expect(await processJudgmentHook(post, options)).toEqual({});
    const text = await journalText();
    expect(text).toContain('"tool_name":"delegated.Bash"');
    expect(text).toContain('delegated:child-1:');
    expect(text).not.toContain('raw-child-output');
    expect(text.match(/delegated\.Bash/gu)).toHaveLength(1);
    expect(await processJudgmentHook({ hook_event_name: 'Stop', ...child, last_assistant_message: 'done' }, options)).toEqual({});
  });

  it('fails when the parent turn is missing or finalized, and degrades at PreToolUse', async () => {
    const { start, options } = await workspace({ subagent: bindTo('turn-missing') });
    await start();
    await expect(processJudgmentHook({ hook_event_name: 'PostToolUse', ...child, tool_use_id: 'c', tool_name: 'Bash', tool_input: {}, tool_response: '' }, options))
      .rejects.toThrow('judgment_subagent_parent_unavailable');
    const pre = await processJudgmentHook({ hook_event_name: 'PreToolUse', ...child, tool_name: 'Read', tool_input: {} }, options);
    expect(JSON.stringify(pre)).not.toContain('deny');
    expect(JSON.stringify(pre)).toContain('judgment_subagent_binding_unavailable');
  });

  it('leaves unbound hooks on the ordinary path', async () => {
    const subagent = bindTo();
    const { start, options, parent } = await workspace({ subagent });
    await start();
    const output = await processJudgmentHook({ hook_event_name: 'PostToolUse', ...parent, tool_use_id: 't', tool_name: 'search', tool_input: { query: 'Alpha' }, tool_response: SEARCH_RESPONSE }, options);
    expect(String((output as { systemMessage?: string }).systemMessage)).toContain('Alpha');
    expect(subagent.bind).toHaveBeenCalled();
  });
});

describe('PostToolUse policy and transcript bootstrap', () => {
  it('denies the first tool and starts only once from a verified transcript', async () => {
    const { options, parent, journalText } = await workspace({
      turnRequest: { resolve: ({ transcript_path }) => transcript_path ? '委任された調査' : null }
    });
    const payload = { ...parent, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 'first' };
    await expect(processJudgmentHook(payload, options)).resolves.toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' }
    });
    await expect(processJudgmentHook(payload, options)).resolves.toEqual({});
    expect(await journalText()).toContain('委任された調査');
  });

  it('combines promoted context and can block a Host-owned tool', async () => {
    const evaluate = vi.fn(({ event, promoted_events }: import('../src/judgment-host.js').JudgmentPostToolUseContext) => {
      expect(event?.tool_use_id).toBe('outer');
      expect(promoted_events.map((item) => item.tool_use_id)).toEqual(['inner']);
      return { action: 'block', reason: 'proof missing' } as const;
    });
    const { options, parent, start } = await workspace({
      toolEvents: { classify: () => ({ kind: 'task_read', success: true, model_context: 'promoted context' }) },
      toolCompletions: { reconcile: () => [
        { tool_name: 'mcp__org__get_task', tool_use_id: 'inner', tool_input: {}, tool_response: {}, failed: false }
      ] },
      postToolUse: { evaluate }
    });
    await start();
    const payload = {
      ...parent, hook_event_name: 'PostToolUse', tool_name: 'search', tool_use_id: 'outer',
      tool_input: { query: 'Alpha' }, tool_response: SEARCH_RESPONSE
    };
    const output = await processJudgmentHook(payload, options);
    expect(output).toMatchObject({
      decision: 'block', reason: 'proof missing',
      hookSpecificOutput: { additionalContext: 'promoted context' }
    });
    expect(evaluate).toHaveBeenCalledOnce();
    await expect(processJudgmentHook(payload, {
      ...options, postToolUse: { evaluate: () => ({ action: 'context', additionalContext: '' }) }
    })).rejects.toThrow('judgment_post_tool_use_result_invalid');
  });
});
