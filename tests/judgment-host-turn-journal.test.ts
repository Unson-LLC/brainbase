import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { processJudgmentHook, readJudgmentTurnJournal } from '../src/judgment-host.js';
import { canonicalJson } from '../src/judgment-resolution-contract.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

async function turn() {
  const root = await mkdtemp(join(tmpdir(), 'turn-journal-'));
  dirs.push(root);
  const journal = join(root, 'journal');
  const options = {
    env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal },
    toolEvents: { classify: () => ({ kind: 'task_read', success: true, safe_metadata: { task_ref: 'ref-1' } }) }
  };
  const identity = { session_id: 'session-journal', turn_id: 'turn-1', cwd: root };
  const started = await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, options);
  const search = await processJudgmentHook({
    hook_event_name: 'PostToolUse', ...identity, tool_use_id: 'tool-read', tool_name: 'search',
    tool_input: { query: 'Alpha' }, tool_response: { content: [{ type: 'text', text: '{"results":[]}' }] }
  }, options);
  const orgInput = { task_id: 'raw-task-id' };
  const orgResponse = { content: [{ type: 'text', text: '{"secret":"raw-task-body"}' }] };
  await processJudgmentHook({
    hook_event_name: 'PostToolUse', ...identity, tool_use_id: 'tool-task', tool_name: 'mcp__org__get_task', tool_input: orgInput, tool_response: orgResponse
  }, options);
  await processJudgmentHook({
    hook_event_name: 'PostToolUseFailure', ...identity, tool_use_id: 'tool-task-2', tool_name: 'mcp__org__get_task', tool_input: orgInput
  }, options);
  const owner = (started.hookSpecificOutput?.additionalContext ?? '').split('\n').find((line) => line.startsWith('🧠')) ?? '';
  const stop = () => processJudgmentHook({
    hook_event_name: 'Stop', ...identity, last_assistant_message: [owner, String(search.systemMessage), '回答'].join('\n')
  }, options);
  return { journal, stop, orgInput, orgResponse, sessionRef: sha256('session-journal') };
}

describe('organization event digests', () => {
  it('keeps Host-computed digests of the input and response, never the raw values', async () => {
    const { journal, sessionRef, orgInput, orgResponse } = await turn();
    const read = readJudgmentTurnJournal({ journalRoot: journal, session_ref: sessionRef, turn_id: 'turn-1' });
    const [ok, failed] = read.organization_events;
    expect(ok).toMatchObject({
      tool_use_id: 'tool-task',
      input_digest: sha256(canonicalJson(orgInput)),
      response_digest: sha256(canonicalJson(orgResponse))
    });
    expect(failed).toMatchObject({ tool_use_id: 'tool-task-2', input_digest: sha256(canonicalJson(orgInput)), response_digest: null });
    const names = (await readdir(journal, { recursive: true })).map(String).filter((name) => name.endsWith('.json'));
    const text = (await Promise.all(names.map((name) => readFile(join(journal, name), 'utf8')))).join('\n');
    expect(text).not.toContain('raw-task-body');
  });
});

describe('readJudgmentTurnJournal', () => {
  it('reads the episode, both event streams and the final receipt', async () => {
    const { journal, sessionRef, stop } = await turn();
    const open = readJudgmentTurnJournal({ journalRoot: journal, session_ref: sessionRef, turn_id: 'turn-1' });
    expect(open.episode?.turn_id).toBe('turn-1');
    expect(open.events.map((event) => event.tool_use_id)).toEqual(['tool-read']);
    expect(open.organization_events.map((event) => event.tool_use_id)).toEqual(['tool-task', 'tool-task-2']);
    expect(open.final).toBeNull();
    const final = await stop();
    const closed = readJudgmentTurnJournal({ journalRoot: journal, session_ref: sessionRef, turn_id: 'turn-1' });
    expect(closed.final?.final_digest).toBe((final as { final_digest: string }).final_digest);
  });

  it('returns an empty journal for an unknown turn and fails on bad input or a tampered event', async () => {
    const { journal, sessionRef } = await turn();
    expect(readJudgmentTurnJournal({ journalRoot: journal, session_ref: sessionRef, turn_id: 'other' }))
      .toEqual({ episode: null, events: [], organization_events: [], final: null });
    expect(() => readJudgmentTurnJournal({ journalRoot: 'relative', session_ref: sessionRef, turn_id: 't' })).toThrow('judgment_turn_journal_root_invalid');
    expect(() => readJudgmentTurnJournal({ journalRoot: journal, session_ref: 'raw-session', turn_id: 't' })).toThrow('judgment_turn_journal_session_ref_invalid');
    const names = (await readdir(journal, { recursive: true })).map(String)
      .filter((name) => name.includes('organization') && name.endsWith('.json'));
    expect(names.length).toBeGreaterThan(0);
    const path = join(journal, names[0]);
    const value = JSON.parse(await readFile(path, 'utf8'));
    await rm(path, { force: true });
    await writeFile(path, JSON.stringify({ ...value, input_digest: 'not-a-digest' }));
    expect(() => readJudgmentTurnJournal({ journalRoot: journal, session_ref: sessionRef, turn_id: 'turn-1' })).toThrow('judgment_journal_invalid');
  });
});
