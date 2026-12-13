import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeJudgmentTaskCompletionResult,
  processJudgmentHook,
  type JudgmentStopPolicy,
  type JudgmentTaskCompletionPort,
  type JudgmentTaskCompletionSnapshot
} from '../src/judgment-host.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const UNVERIFIED = {
  required: true,
  verified: false,
  reason: 'readback_unavailable',
  task_ref: 'task-ref-1',
  unmet_criterion_ids: ['criterion-a'],
  repair_instruction: 'get_task_outcomeでTaskの終了条件を読み戻す'
};

async function turn(taskCompletion?: JudgmentTaskCompletionPort, stopPolicies?: readonly JudgmentStopPolicy[]) {
  const root = await mkdtemp(join(tmpdir(), 'task-completion-stop-'));
  dirs.push(root);
  const journal = join(root, 'journal');
  const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal };
  const options = { env, taskCompletion, stopPolicies };
  const identity = { session_id: 'session-task', turn_id: 'turn-1', cwd: root };
  const started = await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, options);
  const owner = (started.hookSpecificOutput?.additionalContext ?? '').split('\n').find((line) => line.startsWith('🧠')) ?? '';
  const recorded = await processJudgmentHook({
    hook_event_name: 'PostToolUse', ...identity, tool_use_id: 'tool-read', tool_name: 'search',
    tool_input: { query: 'Alpha' }, tool_response: { content: [{ type: 'text', text: '{"results":[]}' }] }
  }, options);
  const answer = [owner, String(recorded.systemMessage), '回答'].join('\n');
  const stop = (stopHookActive = false) => processJudgmentHook({
    hook_event_name: 'Stop', ...identity, stop_hook_active: stopHookActive, last_assistant_message: answer
  }, options);
  const finals = async () => (await readdir(journal, { recursive: true })).filter((name) => String(name).endsWith('.final.json'));
  return { stop, finals, answer };
}

describe('Task completion port: not injected', () => {
  it('leaves the Stop hook unchanged', async () => {
    const { stop } = await turn();
    const output = await stop();
    expect(output).toMatchObject({ completion_status: 'complete' });
    expect(output).not.toHaveProperty('systemMessage');
  });
});

describe('Task completion port: injected', () => {
  it('hands the port a Host snapshot, not the Stop payload, and finalizes when it returns null', async () => {
    const evaluate = vi.fn(() => null);
    const { stop, answer } = await turn({ evaluate });
    expect(await stop(false)).toMatchObject({ completion_status: 'complete' });
    expect(evaluate).toHaveBeenCalledOnce();
    const snapshot = evaluate.mock.calls[0][0] as unknown as JudgmentTaskCompletionSnapshot;
    expect(snapshot).toMatchObject({
      turn_id: 'turn-1', request: 'Alphaを検索して', final_answer: answer, repair_requested: false
    });
    expect(snapshot.events.map((event) => event.tool_use_id)).toEqual(['tool-read']);
    expect(snapshot.event_set_digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(Object.keys(snapshot)).not.toContain('stop_hook_active');
    expect(Object.isFrozen(snapshot)).toBe(true);
  });

  it.each([
    { required: true, verified: true, reason: 'canonical_completion_verified', unmet_criterion_ids: [] },
    { required: false, verified: false, reason: 'delegation_not_required', unmet_criterion_ids: [] }
  ])('finalizes without a warning for $reason', async (result) => {
    const { stop } = await turn({ evaluate: () => result });
    const output = await stop();
    expect(output).toMatchObject({ completion_status: 'complete' });
    expect(output).not.toHaveProperty('systemMessage');
  });

  it('sends an unverified required completion back once, then finalizes with a warning and never blocks again', async () => {
    const evaluate = vi.fn(() => UNVERIFIED);
    const { stop, finals } = await turn({ evaluate });
    const first = await stop();
    expect(first).toMatchObject({ decision: 'block', block_kind: 'task_completion' });
    expect((first as { reason: string }).reason).toContain('readback_unavailable');
    expect((first as { reason: string }).reason).toContain(UNVERIFIED.repair_instruction);
    expect((first as { reason: string }).reason).toContain('criterion-a');
    expect(await finals()).toEqual([]);
    // The Host keeps the marker: even without stop_hook_active the turn is not sent back twice.
    const second = await stop(false);
    expect(second).toMatchObject({ completion_status: 'complete' });
    expect((second as { systemMessage: string }).systemMessage).toContain('Task完了未確認（readback_unavailable）');
    expect(evaluate.mock.calls.map((call) => (call[0] as unknown as JudgmentTaskCompletionSnapshot).repair_requested))
      .toEqual([false, true]);
    expect(await finals()).toHaveLength(1);
  });

  it('does not block when Stop is already a continuation (stop_hook_active)', async () => {
    const { stop } = await turn({ evaluate: () => UNVERIFIED });
    const output = await stop(true);
    expect(output).toMatchObject({ completion_status: 'complete' });
    expect(output).toHaveProperty('systemMessage');
  });

  it('passes unverified task evidence to the organization policy before choosing a repair', async () => {
    const evaluate = vi.fn<JudgmentStopPolicy['evaluate']>(() => ({
      action: 'note', message: '⚠️ 監査縮退: judgment_state_record', audit_degraded: true
    }));
    const { stop, finals } = await turn(
      { evaluate: () => ({ ...UNVERIFIED, repair: 'policy' }) },
      [{ id: 'organization', evaluate }]
    );
    const output = {
      completion_status: 'audit_degraded', systemMessage: '⚠️ 監査縮退: judgment_state_record'
    };
    expect(await stop()).toMatchObject(output);
    expect(await stop(true)).toMatchObject(output);
    expect(evaluate).toHaveBeenCalledWith(expect.objectContaining({
      task_completion: expect.objectContaining({ required: true, verified: false })
    }));
    expect(await finals()).toHaveLength(1);
  });

  it('fails closed when task repair is delegated without a policy', async () => {
    const { stop, finals } = await turn({ evaluate: () => ({ ...UNVERIFIED, repair: 'policy' }) });
    await expect(stop()).rejects.toThrow('judgment_task_completion_policy_missing');
    expect(await finals()).toEqual([]);
  });

  it('fails loudly and writes no final receipt when the port throws', async () => {
    const { stop, finals } = await turn({ evaluate: () => { throw new Error('store detail'); } });
    await expect(stop()).rejects.toThrow('judgment_task_completion_unavailable');
    expect(await finals()).toEqual([]);
  });

  it('fails loudly on a malformed result', async () => {
    const { stop } = await turn({ evaluate: () => ({ ...UNVERIFIED, verified: 'no' }) as never });
    await expect(stop()).rejects.toThrow('judgment_task_completion_invalid');
  });

  it('does not ask the port after the turn is finalized', async () => {
    const evaluate = vi.fn(() => null);
    const { stop } = await turn({ evaluate });
    await stop();
    await stop();
    expect(evaluate).toHaveBeenCalledOnce();
  });
});

describe('normalizeJudgmentTaskCompletionResult', () => {
  it('accepts null and a well-formed result', () => {
    expect(normalizeJudgmentTaskCompletionResult(null)).toBeNull();
    expect(normalizeJudgmentTaskCompletionResult(UNVERIFIED)).toEqual(UNVERIFIED);
  });

  it.each([
    ['an unknown key', { ...UNVERIFIED, task_id: 'raw' }],
    ['a free-text reason', { ...UNVERIFIED, reason: 'Readback failed: see https://x' }],
    ['a task_ref with a URL', { ...UNVERIFIED, task_ref: 'https://tasks.example.test/1' }],
    ['non-string unmet ids', { ...UNVERIFIED, unmet_criterion_ids: [1] }],
    ['an empty repair instruction', { ...UNVERIFIED, repair_instruction: ' ' }],
    ['a non-object', 'unverified']
  ])('rejects %s', (_label, value) => {
    expect(() => normalizeJudgmentTaskCompletionResult(value)).toThrow('judgment_task_completion_invalid');
  });
});
