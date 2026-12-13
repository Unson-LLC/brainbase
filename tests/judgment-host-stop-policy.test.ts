import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeJudgmentStopPolicyDecision,
  processJudgmentHook,
  readJudgmentStopPolicyRepair,
  type JudgmentStopPolicy,
  type JudgmentStopPolicySnapshot
} from '../src/judgment-host.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function turn(stopPolicies?: readonly JudgmentStopPolicy[]) {
  const root = await mkdtemp(join(tmpdir(), 'stop-policy-'));
  dirs.push(root);
  const journal = join(root, 'journal');
  const options = { env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal }, ...(stopPolicies ? { stopPolicies } : {}) };
  const identity = { session_id: 'session-policy', turn_id: 'turn-1', cwd: root };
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
  return { stop, finals, answer, identity, options };
}

const policy = (id: string, evaluate: JudgmentStopPolicy['evaluate']): JudgmentStopPolicy => ({ id, evaluate });

describe('Stop policy chain: not injected', () => {
  it('leaves the Stop hook unchanged', async () => {
    const output = await (await turn()).stop();
    expect(output).toMatchObject({ completion_status: 'complete' });
    expect(output).not.toHaveProperty('systemMessage');
  });

  it('leaves the Stop hook unchanged with an empty chain', async () => {
    expect(await (await turn([])).stop()).toMatchObject({ completion_status: 'complete' });
  });
});

describe('Stop policy chain: injected', () => {
  it('hands each policy a Host snapshot and finalizes when all return null', async () => {
    const evaluate = vi.fn(() => null);
    const { stop, answer } = await turn([policy('knowledge_lookup', evaluate)]);
    expect(await stop()).toMatchObject({ completion_status: 'complete' });
    const snapshot = evaluate.mock.calls[0][0] as unknown as JudgmentStopPolicySnapshot;
    expect(snapshot).toMatchObject({
      turn_id: 'turn-1', request: 'Alphaを検索して', final_answer: answer, sent_back: [], continuation: false
    });
    expect(snapshot.selected_dag_ids.length).toBeGreaterThan(0);
    expect(snapshot.events.map((event) => event.tool_use_id)).toEqual(['tool-read']);
    expect(Object.isFrozen(snapshot)).toBe(true);
  });

  it('sends the turn back once per policy, then finalizes with a warning', async () => {
    const evaluate = vi.fn(() => ({ action: 'continue' as const, reason: '確認せずに続けられる作業が残っています' }));
    const { stop, finals, options } = await turn([policy('autonomy', evaluate)]);
    const output = await stop();
    expect(output).toMatchObject({
      decision: 'block', block_kind: 'stop_policy', policy_id: 'autonomy',
      repair_id: expect.stringMatching(/^r-[a-f0-9]{16}$/u),
      reason: expect.stringContaining('確認せずに続けられる作業が残っています')
    });
    if (!('repair_id' in output) || !output.repair_id) throw new Error('missing repair id');
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const turnRef = `${hash('session-policy')}/${hash('turn-1')}`;
    expect(output.reason).toContain(output.repair_id);
    await expect(readJudgmentStopPolicyRepair(turnRef, output.repair_id, options)).resolves.toMatchObject({
      turn_ref: turnRef, repair_id: output.repair_id, stop_attempt: 1,
      instruction: '確認せずに続けられる作業が残っています'
    });
    expect(await finals()).toEqual([]);
    const second = await stop(false);
    expect(second).toMatchObject({ completion_status: 'complete' });
    expect((second as { systemMessage: string }).systemMessage).toContain('Stop方針（autonomy）');
    expect((evaluate.mock.calls[1][0] as unknown as JudgmentStopPolicySnapshot).sent_back).toEqual(['autonomy']);
  });

  it('lets a later policy send the turn back after an earlier one used its send-back', async () => {
    const first = policy('knowledge_lookup', () => ({ action: 'continue', reason: '検索を終える' }));
    const second = policy('value_proof', () => ({ action: 'continue', reason: '証拠を記録する' }));
    const { stop } = await turn([first, second]);
    expect(await stop()).toMatchObject({ policy_id: 'knowledge_lookup' });
    expect(await stop()).toMatchObject({ policy_id: 'value_proof' });
    const final = await stop();
    expect(final).toMatchObject({ completion_status: 'complete' });
    expect((final as { systemMessage: string }).systemMessage.split('\n')).toHaveLength(2);
  });

  it('does not block while Stop is already a continuation', async () => {
    const { stop } = await turn([policy('autonomy', () => ({ action: 'continue', reason: '続ける' }))]);
    const output = await stop(true);
    expect(output).toMatchObject({ completion_status: 'complete' });
    expect(output).toHaveProperty('systemMessage');
  });

  it('shows a note on the final receipt without blocking', async () => {
    const { stop } = await turn([policy('relay', () => ({ action: 'note', message: '公開中継は保留中です' }))]);
    expect(await stop()).toMatchObject({ completion_status: 'complete', systemMessage: '公開中継は保留中です' });
  });

  it('fails loudly and writes no final receipt when a policy throws', async () => {
    const { stop, finals } = await turn([policy('autonomy', () => { throw new Error('model detail'); })]);
    await expect(stop()).rejects.toThrow('judgment_stop_policy_unavailable');
    expect(await finals()).toEqual([]);
  });

  it('fails loudly on a malformed decision', async () => {
    const { stop } = await turn([policy('autonomy', () => ({ action: 'block', reason: 'x' }) as never)]);
    await expect(stop()).rejects.toThrow('judgment_stop_policy_invalid');
  });

  it.each([
    ['duplicate ids', [policy('autonomy', () => null), policy('autonomy', () => null)]],
    ['an invalid id', [policy('Autonomy', () => null)]]
  ])('rejects a chain with %s', async (_label, policies) => {
    const { stop } = await turn(policies);
    await expect(stop()).rejects.toThrow('judgment_stop_policy_config_invalid');
  });
});

describe('normalizeJudgmentStopPolicyDecision', () => {
  it.each([
    ['an unknown action', { action: 'allow', reason: 'x' }],
    ['an empty reason', { action: 'continue', reason: ' ' }],
    ['an extra key', { action: 'note', message: 'x', block: true }],
    ['a string', 'continue']
  ])('rejects %s', (_label, value) => {
    expect(() => normalizeJudgmentStopPolicyDecision(value)).toThrow('judgment_stop_policy_invalid');
  });
});
