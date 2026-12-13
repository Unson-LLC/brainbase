import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { processJudgmentHook } from '../src/judgment-host.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const answerRecordResponse = (status: 'ok' | 'error') => ({
  content: [{ type: 'text', text: JSON.stringify(status === 'ok'
    ? { status: 'ok', data: { schema_version: 'brainbase-personal-kg-answer-v1', status: 'no_answer' } }
    : { status: 'error', error: { code: 'personal_kg_answer_invalid' } }) }]
});

async function turn(read: 'personal_kg' | 'search' | 'none') {
  const root = await mkdtemp(join(tmpdir(), 'personal-kg-stop-'));
  dirs.push(root);
  const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'journal') };
  const identity = { session_id: `session-${read}`, turn_id: 'turn-1', cwd: root };
  const started = await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, { env });
  const owner = (started.hookSpecificOutput?.additionalContext ?? '').split('\n').find((line) => line.startsWith('🧠')) ?? '';
  const audit: string[] = [owner];
  if (read !== 'none') {
    const recorded = await processJudgmentHook({
      hook_event_name: 'PostToolUse', ...identity, tool_use_id: 'tool-read',
      tool_name: read === 'personal_kg' ? 'mcp__brainbase__search_personal_kg' : 'search',
      tool_input: { query: 'Alpha' }, tool_response: { content: [{ type: 'text', text: '{"results":[]}' }] }
    }, { env });
    audit.push(String(recorded.systemMessage));
  } else {
    audit.push('📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓');
  }
  const answerRecord = (toolUseId: string, status: 'ok' | 'error' = 'ok', event = 'PostToolUse') => processJudgmentHook({
    hook_event_name: event, ...identity, tool_use_id: toolUseId,
    tool_name: 'mcp__brainbase__brainbase_personal_kg_answer_record',
    tool_input: { status: 'no_answer' }, tool_response: answerRecordResponse(status)
  }, { env });
  const stop = (stopHookActive = false) => processJudgmentHook({
    hook_event_name: 'Stop', ...identity, stop_hook_active: stopHookActive,
    last_assistant_message: [...audit, '回答'].join('\n')
  }, { env });
  return { stop, answerRecord };
}

describe('Stop sends a Personal KG read without an answer record back once', () => {
  it('blocks once when the Personal KG was read and no answer record was kept, then completes', async () => {
    const { stop } = await turn('personal_kg');
    expect(await stop()).toMatchObject({ decision: 'block', block_kind: 'personal_kg_answer_record' });
    // The Host marks the repair: a second Stop is not blocked even when the adapter does not say so.
    expect(await stop()).toMatchObject({ completion_status: 'complete' });
  });

  it('does not block on the second Stop of a turn (stop_hook_active)', async () => {
    const { stop } = await turn('personal_kg');
    expect(await stop(true)).toMatchObject({ completion_status: 'complete' });
  });

  it('completes after the model records the answer following the block', async () => {
    const { stop, answerRecord } = await turn('personal_kg');
    expect(await stop()).toMatchObject({ block_kind: 'personal_kg_answer_record' });
    expect(await answerRecord('tool-record')).toEqual({});
    expect(await stop(true)).toMatchObject({ completion_status: 'complete', owner_audit_line_count: 2 });
  });

  it('does not block when the turn did not read the Personal KG', async () => {
    expect(await (await turn('search')).stop()).toMatchObject({ completion_status: 'complete' });
    // A knowledge turn with no read at all gets the existing audit repair, never this one.
    expect(await (await turn('none')).stop()).not.toHaveProperty('block_kind', 'personal_kg_answer_record');
  });

  it('does not block when an answer record was kept', async () => {
    const { stop, answerRecord } = await turn('personal_kg');
    expect(await answerRecord('tool-record')).toEqual({});
    expect(await answerRecord('tool-record')).toEqual({});
    expect(await stop()).toMatchObject({ completion_status: 'complete', event_count: 1 });
  });

  it('does not count a rejected or failed answer record', async () => {
    const { stop, answerRecord } = await turn('personal_kg');
    await answerRecord('tool-rejected', 'error');
    await answerRecord('tool-failed', 'ok', 'PostToolUseFailure');
    expect(await stop()).toMatchObject({ decision: 'block', block_kind: 'personal_kg_answer_record' });
  });
});
