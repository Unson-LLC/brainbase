import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  judgmentHookTelemetryEvent,
  normalizeJudgmentFinalizeObserverResult,
  processJudgmentHook,
  type JudgmentFinalizeObserver,
  type JudgmentFinalizeObserverContext,
  type JudgmentHookTelemetryEvent,
  type JudgmentStopPolicy
} from '../src/judgment-host.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Extra {
  finalizeObservers?: JudgmentFinalizeObserver[];
  onHookTelemetry?: (event: JudgmentHookTelemetryEvent) => void;
  stopPolicies?: JudgmentStopPolicy[];
}

async function turn(extra: Extra = {}) {
  const root = await mkdtemp(join(tmpdir(), 'finalize-observers-'));
  dirs.push(root);
  const options = { env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'journal') }, ...extra };
  const identity = { session_id: 'session-observe', turn_id: 'turn-1', cwd: root };
  const started = await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して 秘密の依頼文', ...identity }, options);
  const owner = (started.hookSpecificOutput?.additionalContext ?? '').split('\n').find((line) => line.startsWith('🧠')) ?? '';
  const search = await processJudgmentHook({
    hook_event_name: 'PostToolUse', ...identity, tool_use_id: 'tool-read', tool_name: 'search',
    tool_input: { query: 'Alpha' }, tool_response: { content: [{ type: 'text', text: '{"results":[]}' }] }
  }, options);
  const answer = [owner, String(search.systemMessage), '回答'].join('\n');
  const stop = (message = answer) => processJudgmentHook({ hook_event_name: 'Stop', ...identity, last_assistant_message: message }, options);
  return { stop, answer };
}

const observer = (id: string, observe: JudgmentFinalizeObserver['observe']): JudgmentFinalizeObserver => ({ id, observe });

describe('finalize observers: not injected', () => {
  it('leaves Stop unchanged', async () => {
    const output = await (await turn()).stop();
    expect(output).toMatchObject({ completion_status: 'complete' });
    expect(output).not.toHaveProperty('systemMessage');
  });
});

describe('finalize observers: injected', () => {
  it('runs in order after the final receipt with a Host context, and shows notices', async () => {
    const calls: string[] = [];
    const relay = vi.fn((context: JudgmentFinalizeObserverContext) => { calls.push('relay'); return { notice: `中継済み ${context.final.final_digest.slice(0, 8)}` }; });
    const sender = vi.fn(() => { calls.push('sender'); return null; });
    const { stop, answer } = await turn({ finalizeObservers: [observer('relay', relay), observer('sender', sender)] });
    const output = await stop() as Record<string, unknown>;
    expect(calls).toEqual(['relay', 'sender']);
    const context = relay.mock.calls[0][0];
    expect(context).toMatchObject({ turn_id: 'turn-1', final_answer: answer, final: { completion_status: 'complete' } });
    expect(context.events.map((event) => event.tool_use_id)).toEqual(['tool-read']);
    expect(output.systemMessage).toBe(`中継済み ${String(output.final_digest).slice(0, 8)}`);
  });

  it('does not run after a block', async () => {
    const observe = vi.fn(() => null);
    const { stop } = await turn({
      finalizeObservers: [observer('relay', observe)],
      stopPolicies: [{ id: 'autonomy', evaluate: () => ({ action: 'continue', reason: '続ける' }) }]
    });
    expect(await stop()).toMatchObject({ decision: 'block' });
    expect(observe).not.toHaveBeenCalled();
  });

  it('runs again with the same final_digest when Stop replays the final', async () => {
    const digests: string[] = [];
    const { stop } = await turn({ finalizeObservers: [observer('relay', (context) => { digests.push(context.final.final_digest); return null; })] });
    await stop();
    await stop();
    expect(digests).toHaveLength(2);
    expect(digests[0]).toBe(digests[1]);
  });

  it('turns a failing or malformed observer into a fixed warning and keeps the final receipt', async () => {
    const after = vi.fn(() => ({ notice: '後続は実行済み' }));
    const { stop } = await turn({ finalizeObservers: [
      observer('relay', () => { throw new Error('token=abc'); }),
      observer('sender', () => ({ notice: 'two\nlines' })),
      observer('notice', after)
    ] });
    const output = await stop() as Record<string, unknown>;
    expect(output).toMatchObject({ completion_status: 'complete' });
    expect(String(output.systemMessage).split('\n')).toEqual([
      '⚠️ finalize後処理（relay）に失敗しました。判断の記録は完了しています。',
      '⚠️ finalize後処理（sender）に失敗しました。判断の記録は完了しています。',
      '後続は実行済み'
    ]);
    expect(String(output.systemMessage)).not.toContain('token=abc');
  });

  it('rejects a list with duplicate ids', async () => {
    const { stop } = await turn({ finalizeObservers: [observer('relay', () => null), observer('relay', () => null)] });
    await expect(stop()).rejects.toThrow('judgment_finalize_observer_config_invalid');
  });
});

describe('hook telemetry', () => {
  it('is not called when not injected, and the hook output is unchanged when it is', async () => {
    const events: JudgmentHookTelemetryEvent[] = [];
    const plain = await (await turn()).stop();
    const observed = await (await turn({ onHookTelemetry: (event) => events.push(event) })).stop();
    expect(Object.keys(observed).sort()).toEqual(Object.keys(plain).sort());
    expect(events.map((event) => `${event.hook_event_name}:${event.stage}`)).toEqual([
      'UserPromptSubmit:arrived', 'UserPromptSubmit:completed',
      'PostToolUse:arrived', 'PostToolUse:completed',
      'Stop:arrived', 'Stop:completed'
    ]);
  });

  it('carries no prompt, answer or tool text', async () => {
    const events: JudgmentHookTelemetryEvent[] = [];
    await (await turn({ onHookTelemetry: (event) => events.push(event) })).stop();
    const text = JSON.stringify(events);
    expect(text).not.toContain('秘密の依頼文');
    expect(text).not.toContain('Alpha');
    expect(text).not.toContain('回答');
  });

  it('reports a block kind and a fixed failure code', async () => {
    const events: JudgmentHookTelemetryEvent[] = [];
    const blocked = await turn({
      onHookTelemetry: (event) => events.push(event),
      stopPolicies: [{ id: 'autonomy', evaluate: () => ({ action: 'continue', reason: '続ける' }) }]
    });
    await blocked.stop();
    expect(events.at(-1)).toMatchObject({ hook_event_name: 'Stop', stage: 'blocked', reason_code: 'stop_policy' });
    const failing = await turn({
      onHookTelemetry: (event) => events.push(event),
      stopPolicies: [{ id: 'autonomy', evaluate: () => { throw new Error('secret detail'); } }]
    });
    await expect(failing.stop()).rejects.toThrow();
    expect(events.at(-1)).toMatchObject({ stage: 'failed', reason_code: 'judgment_stop_policy_unavailable' });
  });

  it('never affects the hook when telemetry throws or rejects', async () => {
    const throwing = await turn({ onHookTelemetry: () => { throw new Error('sink down'); } });
    expect(await throwing.stop()).toMatchObject({ completion_status: 'complete' });
    const rejecting = await turn({ onHookTelemetry: (() => Promise.reject(new Error('sink down'))) as never });
    expect(await rejecting.stop()).toMatchObject({ completion_status: 'complete' });
  });

  it('maps an unexpected failure message to a fixed code', () => {
    expect(judgmentHookTelemetryEvent({ hookEventName: 'Stop', stage: 'failed', turnId: 't', reason: new Error('/home/x secret') }))
      .toMatchObject({ reason_code: 'judgment_unknown_failure' });
    expect(judgmentHookTelemetryEvent({ hookEventName: 'Custom', stage: 'arrived', turnId: ' ' }))
      .toMatchObject({ hook_event_name: 'unknown', turn_id: null, reason_code: null });
  });
});

describe('normalizeJudgmentFinalizeObserverResult', () => {
  it.each([
    ['an extra key', { notice: 'x', final: {} }],
    ['an empty notice', { notice: ' ' }],
    ['a multi-line notice', { notice: 'a\nb' }],
    ['a string', 'notice']
  ])('rejects %s', (_label, value) => {
    expect(() => normalizeJudgmentFinalizeObserverResult(value)).toThrow('judgment_finalize_observer_invalid');
  });
});
