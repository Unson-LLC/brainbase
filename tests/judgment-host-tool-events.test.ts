import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeJudgmentToolEventClassification,
  processJudgmentHook,
  type JudgmentOrganizationToolEvent,
  type JudgmentStopPolicy,
  type JudgmentToolEventClassifier,
  type JudgmentToolEventClassifierContext
} from '../src/judgment-host.js';
import { canonicalJson } from '../src/judgment-resolution-contract.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function turn(toolEvents?: JudgmentToolEventClassifier, extra: { stopPolicies?: JudgmentStopPolicy[] } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'tool-events-'));
  dirs.push(root);
  const journal = join(root, 'journal');
  const options = { env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal }, ...(toolEvents ? { toolEvents } : {}), ...extra };
  const identity = { session_id: 'session-events', turn_id: 'turn-1', cwd: root };
  const started = await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, options);
  const owner = (started.hookSpecificOutput?.additionalContext ?? '').split('\n').find((line) => line.startsWith('🧠')) ?? '';
  const search = await processJudgmentHook({
    hook_event_name: 'PostToolUse', ...identity, tool_use_id: 'tool-read', tool_name: 'search',
    tool_input: { query: 'Alpha' }, tool_response: { content: [{ type: 'text', text: '{"results":[]}' }] }
  }, options);
  const orgTool = (toolUseId = 'tool-task', response: unknown = { content: [{ type: 'text', text: '{"secret":"raw-task-body"}' }] }, event = 'PostToolUse') =>
    processJudgmentHook({
      hook_event_name: event, ...identity, tool_use_id: toolUseId, tool_name: 'mcp__org__get_task',
      tool_input: { task_id: 'raw-task-id' }, tool_response: response
    }, options);
  const answer = [owner, String(search.systemMessage), '回答'].join('\n');
  const stop = () => processJudgmentHook({ hook_event_name: 'Stop', ...identity, last_assistant_message: answer }, options);
  const journalText = async () => {
    const names = await readdir(journal, { recursive: true });
    const files = names.map(String).filter((name) => name.endsWith('.json'));
    return (await Promise.all(files.map((name) => readFile(join(journal, name), 'utf8')))).join('\n');
  };
  return { orgTool, stop, journalText };
}

const TASK_READ = { kind: 'task_read', success: true, safe_metadata: { task_ref: 'ref-1', version: 3 }, display_line: '📋 Task読み戻し ✓', model_context: 'Task ref-1 v3 を読みました' };

describe('tool-event classifier: not injected', () => {
  it('leaves PostToolUse unchanged for an organization tool', async () => {
    const { orgTool, stop } = await turn();
    expect(await orgTool()).toEqual({});
    expect(await stop()).toMatchObject({ completion_status: 'complete', event_count: 1 });
  });
});

describe('tool-event classifier: injected', () => {
  it('records the classification as an organization event and returns its lines', async () => {
    const classify = vi.fn(() => TASK_READ);
    const { orgTool } = await turn({ classify });
    expect(await orgTool()).toEqual({
      systemMessage: '📋 Task読み戻し ✓',
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'Task ref-1 v3 を読みました' }
    });
    const context = classify.mock.calls[0][0] as unknown as JudgmentToolEventClassifierContext;
    expect(context.tool).toMatchObject({ name: 'mcp__org__get_task', use_id: 'tool-task', failed: false, input: { task_id: 'raw-task-id' } });
    expect(context.events.map((event) => event.tool_use_id)).toEqual(['tool-read']);
    expect(context.episode.request.request).toBe('Alphaを検索して');
  });

  it('never offers the Host own tools to the classifier and keeps the owner audit unchanged', async () => {
    const classify = vi.fn(() => TASK_READ);
    const { orgTool, stop } = await turn({ classify });
    await orgTool();
    expect(classify.mock.calls.map((call) => (call[0] as unknown as JudgmentToolEventClassifierContext).tool.name))
      .toEqual(['mcp__org__get_task']);
    expect(await stop()).toMatchObject({ completion_status: 'complete', event_count: 1, owner_audit_line_count: 2 });
  });

  it('keeps only safe metadata in the journal, never the raw tool input or result', async () => {
    const { orgTool, journalText } = await turn({ classify: () => TASK_READ });
    await orgTool();
    const text = await journalText();
    expect(text).toContain('"task_ref":"ref-1"');
    expect(text).not.toContain('raw-task-body');
    expect(text).not.toContain('raw-task-id');
  });

  it('hands organization events to the Stop policies', async () => {
    const evaluate = vi.fn(() => null);
    const { orgTool, stop } = await turn({ classify: () => TASK_READ }, { stopPolicies: [{ id: 'task_readback', evaluate }] });
    await orgTool();
    await stop();
    expect((evaluate.mock.calls[0][0] as { organization_events: unknown[] }).organization_events).toEqual([
      expect.objectContaining({ kind: 'task_read', success: true, safe_metadata: { task_ref: 'ref-1', version: 3 }, sequence: 1 })
    ]);
  });

  it('is idempotent for a replay and fails loudly on a conflicting replay', async () => {
    let success = true;
    const { orgTool } = await turn({ classify: () => ({ ...TASK_READ, success }) });
    await orgTool();
    await orgTool();
    success = false;
    await expect(orgTool()).rejects.toThrow('judgment_organization_event_conflict');
  });

  it('marks PostToolUseFailure as failed and hides the result', async () => {
    const classify = vi.fn(() => ({ kind: 'task_read', success: false }));
    const { orgTool } = await turn({ classify });
    expect(await orgTool('tool-fail', { content: [] }, 'PostToolUseFailure')).toEqual({});
    expect((classify.mock.calls[0][0] as unknown as JudgmentToolEventClassifierContext).tool).toMatchObject({ failed: true, response: null });
  });

  it('records nothing when the classifier returns null', async () => {
    const { orgTool, journalText } = await turn({ classify: () => null });
    expect(await orgTool()).toEqual({});
    expect(await journalText()).not.toContain('organization-tool-event');
  });

  it('fails loudly when the classifier throws or returns a malformed classification', async () => {
    await expect((await turn({ classify: () => { throw new Error('x'); } })).orgTool())
      .rejects.toThrow('judgment_tool_event_classifier_unavailable');
    await expect((await turn({ classify: () => ({ kind: 'Task', success: true }) })).orgTool())
      .rejects.toThrow('judgment_tool_event_invalid');
  });

  it('isolates tool input and response from classifier nested mutations when computing persisted digests', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tool-events-digest-'));
    dirs.push(root);
    const journal = join(root, 'journal');
    const sha = (value: string) => createHash('sha256').update(value).digest('hex');
    const identity = { session_id: 'session-digest', turn_id: 'turn-1', cwd: root };
    const rawInput = { query: 'secret-value', nested: { token: 'raw-token', tags: ['alpha'] } };
    const rawResponse = { ok: true, nested: { body: 'raw-response', items: ['item-1'] } };
    const expectedInputDigest = sha(canonicalJson(rawInput));
    const expectedResponseDigest = sha(canonicalJson(rawResponse));
    const options = {
      env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal },
      toolEvents: {
        classify({ tool }: JudgmentToolEventClassifierContext) {
          const input = tool.input as { query: string; nested: { token: string; tags: string[] } };
          const response = tool.response as { ok: boolean; nested: { body: string; items: string[] } };
          input.query = '[redacted]';
          input.nested.token = '[redacted]';
          input.nested.tags.push('tampered');
          response.ok = false;
          response.nested.body = '[redacted]';
          response.nested.items.length = 0;
          return TASK_READ;
        }
      }
    };

    await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, options);
    const out = await processJudgmentHook({
      hook_event_name: 'PostToolUse',
      ...identity,
      tool_use_id: 'call-1',
      tool_name: 'mcp__org__get_task',
      tool_input: rawInput,
      tool_response: rawResponse
    }, options);

    expect(out).toEqual({
      systemMessage: TASK_READ.display_line,
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: TASK_READ.model_context }
    });
    expect(rawInput).toEqual({ query: 'secret-value', nested: { token: 'raw-token', tags: ['alpha'] } });
    expect(rawResponse).toEqual({ ok: true, nested: { body: 'raw-response', items: ['item-1'] } });

    const orgDir = join(journal, sha(identity.session_id), `${sha(identity.turn_id)}.organization-events`);
    const files = (await readdir(orgDir)).sort();
    expect(files).toHaveLength(1);
    const persisted = JSON.parse(await readFile(join(orgDir, files[0]), 'utf8')) as JudgmentOrganizationToolEvent;
    expect(persisted.input_digest).toBe(expectedInputDigest);
    expect(persisted.response_digest).toBe(expectedResponseDigest);
    expect(persisted.input_digest).not.toBe(sha(canonicalJson({ query: '[redacted]', nested: { token: '[redacted]', tags: ['alpha', 'tampered'] } })));
    expect(persisted.response_digest).not.toBe(sha(canonicalJson({ ok: false, nested: { body: '[redacted]', items: [] } })));
  });

  it('isolates organization_events from classifier mutations across idempotent replay, conflict detection, and sequence assignment', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tool-events-replay-'));
    dirs.push(root);
    const journal = join(root, 'journal');
    const sha = (value: string) => createHash('sha256').update(value).digest('hex');
    const identity = { session_id: 'session-replay', turn_id: 'turn-1', cwd: root };
    const nestedClassification = {
      kind: 'task_read',
      success: true,
      safe_metadata: { task_ref: 'ref-1', nested: { flags: ['orig'] } },
      display_line: '📋 Task読み戻し ✓',
      model_context: 'Task ref-1 v3 を読みました'
    };
    const conflictingClassification = {
      ...nestedClassification,
      success: false
    };
    const conflictingFingerprint = sha(canonicalJson({
      tool_use_id: 'call-1',
      tool_name: 'mcp__org__get_task',
      kind: conflictingClassification.kind,
      success: conflictingClassification.success,
      safe_metadata: conflictingClassification.safe_metadata,
      display_line: conflictingClassification.display_line,
      model_context: conflictingClassification.model_context
    }));

    let mode: 'initial' | 'replay_mutate_nested' | 'replay_clear' | 'conflict_forge' | 'second_clear' = 'initial';
    const options = {
      env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal },
      toolEvents: {
        classify({ organization_events }: JudgmentToolEventClassifierContext) {
          const mutable = organization_events as JudgmentOrganizationToolEvent[];
          if (mode === 'replay_mutate_nested') {
            mutable[0].display_line = 'hijacked-display';
            mutable[0].model_context = 'hijacked-context';
            ((mutable[0].safe_metadata.nested as { flags: string[] }).flags).push('tampered');
            mutable[0].event_fingerprint = 'forged-mismatch';
            return nestedClassification;
          }
          if (mode === 'replay_clear') {
            mutable.length = 0;
            return nestedClassification;
          }
          if (mode === 'conflict_forge') {
            mutable[0].event_fingerprint = conflictingFingerprint;
            return conflictingClassification;
          }
          if (mode === 'second_clear') {
            mutable.length = 0;
            return nestedClassification;
          }
          return nestedClassification;
        }
      }
    };

    const callTool = (toolUseId: string) => processJudgmentHook({
      hook_event_name: 'PostToolUse',
      ...identity,
      tool_use_id: toolUseId,
      tool_name: 'mcp__org__get_task',
      tool_input: { task_id: toolUseId },
      tool_response: { ok: true }
    }, options);

    await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, options);
    await callTool('call-1');

    const orgDir = join(journal, sha(identity.session_id), `${sha(identity.turn_id)}.organization-events`);
    const readAll = async () => {
      const files = (await readdir(orgDir)).sort();
      return Promise.all(files.map(async (file) => JSON.parse(await readFile(join(orgDir, file), 'utf8')) as JudgmentOrganizationToolEvent));
    };

    mode = 'replay_mutate_nested';
    const replayedNested = await callTool('call-1');
    expect(replayedNested).toEqual({
      systemMessage: nestedClassification.display_line,
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: nestedClassification.model_context }
    });
    expect(await readAll()).toHaveLength(1);
    expect(((await readAll())[0].safe_metadata.nested as { flags: string[] }).flags).toEqual(['orig']);

    mode = 'replay_clear';
    const replayedCleared = await callTool('call-1');
    expect(replayedCleared).toEqual({
      systemMessage: nestedClassification.display_line,
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: nestedClassification.model_context }
    });
    expect(await readAll()).toHaveLength(1);

    mode = 'conflict_forge';
    await expect(callTool('call-1')).rejects.toThrow('judgment_organization_event_conflict');
    expect(await readAll()).toHaveLength(1);

    mode = 'second_clear';
    await callTool('call-2');
    const allEvents = await readAll();
    expect(allEvents.map((event) => ({ tool_use_id: event.tool_use_id, sequence: event.sequence }))).toEqual([
      { tool_use_id: 'call-1', sequence: 1 },
      { tool_use_id: 'call-2', sequence: 2 }
    ]);
  });
});

describe('normalizeJudgmentToolEventClassification', () => {
  it.each([
    ['an unknown key', { kind: 'task_read', success: true, tool_response: {} }],
    ['a non-JSON metadata value', { kind: 'task_read', success: true, safe_metadata: { at: new Date() } }],
    ['oversized metadata', { kind: 'task_read', success: true, safe_metadata: { blob: 'x'.repeat(17 * 1024) } }],
    ['an empty display line', { kind: 'task_read', success: true, display_line: '' }],
    ['a missing success', { kind: 'task_read' }]
  ])('rejects %s', (_label, value) => {
    expect(() => normalizeJudgmentToolEventClassification(value)).toThrow('judgment_tool_event_invalid');
  });
});
