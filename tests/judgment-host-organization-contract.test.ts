/**
 * Contract tests for the organization adapter's switch to the Host ports.
 *
 * Each test fixes one behaviour the organization host has today, rebuilt only
 * from OSS ports, so the switch can be checked against these before it lands:
 * (a) how many times a knowledge continuation sends one Stop back,
 * (b) the Stop snapshot's frozen receipt and interruption flag,
 * (c) the raw session id and cwd that let a classifier and a finalize
 *     observer match the call against the agent's local Desktop records.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  processJudgmentHook,
  type JudgmentFinalizeObserverContext,
  type JudgmentHostOptions,
  type JudgmentStopPolicy,
  type JudgmentStopPolicySnapshot,
  type JudgmentToolEventClassifierContext
} from '../src/judgment-host.js';
import {
  cancelKnowledgeLookup,
  createKnowledgeLookup,
  stopKnowledgeLookup,
  type KnowledgeLookupState
} from '../src/knowledge-continuation.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function turn(options: Omit<JudgmentHostOptions, 'env'>) {
  const root = await mkdtemp(join(tmpdir(), 'organization-contract-'));
  dirs.push(root);
  const hostOptions: JudgmentHostOptions = { env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'journal') }, ...options };
  const identity = { session_id: 'session-desktop-1', turn_id: 'turn-1', cwd: root };
  const started = await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity }, hostOptions);
  const owner = (started.hookSpecificOutput?.additionalContext ?? '').split('\n').find((line) => line.startsWith('🧠')) ?? '';
  const search = await processJudgmentHook({
    hook_event_name: 'PostToolUse', ...identity, tool_use_id: 'tool-read', tool_name: 'search',
    tool_input: { query: 'Alpha' }, tool_response: { content: [{ type: 'text', text: '{"results":[]}' }] }
  }, hostOptions);
  const answer = [owner, String(search.systemMessage), '回答'].join('\n');
  const stop = (extra: Record<string, unknown> = {}) => processJudgmentHook({
    hook_event_name: 'Stop', ...identity, last_assistant_message: answer, ...extra
  }, hostOptions);
  return { root, identity, started, stop, options: hostOptions };
}

/**
 * The organization's knowledge continuation at Stop, on the OSS core: an open
 * lookup sends the turn back until it is terminal; an interrupted turn cancels
 * the lookup and never sends back.
 */
function knowledgeContinuation(): JudgmentStopPolicy & { state: () => KnowledgeLookupState | null } {
  let state: KnowledgeLookupState | null = null;
  return {
    id: 'knowledge_continuation',
    max_send_backs: 8,
    state: () => state,
    evaluate(snapshot) {
      state ??= createKnowledgeLookup({ lookupId: 'lookup-1', question: snapshot.request, now: 0 });
      if (snapshot.interrupted) {
        state = cancelKnowledgeLookup(state);
        return null;
      }
      const decision = stopKnowledgeLookup(state, 0);
      state = decision.state;
      return decision.block ? { action: 'continue', reason: decision.reason } : null;
    }
  };
}

describe('(a) knowledge continuation Stop send-back count', () => {
  it('sends one turn back once per allowed replan, across stop_hook_active, then finalizes', async () => {
    const policy = knowledgeContinuation();
    const { stop } = await turn({ stopPolicies: [policy] });
    const outputs = [];
    for (let index = 0; index < 6; index += 1) {
      const output = await stop({ stop_hook_active: index > 0 });
      outputs.push(output);
      if (!('decision' in output)) break;
    }
    // Default core limits: four replans, so four send-backs and a fifth Stop that finalizes.
    expect(outputs.slice(0, 4).map((output) => (output as { block_kind?: string }).block_kind))
      .toEqual(['stop_policy', 'stop_policy', 'stop_policy', 'stop_policy']);
    expect(outputs).toHaveLength(5);
    expect(outputs[4]).toMatchObject({ completion_status: 'complete' });
    expect(policy.state()).toMatchObject({ status: 'unresolved', termination_reason: 'model_did_not_produce_executable_plan', stop_requests: 5 });
  });

  it('stops at the policy limit even if the lookup is still open', async () => {
    const policy = { ...knowledgeContinuation(), max_send_backs: 2 };
    const { stop } = await turn({ stopPolicies: [policy] });
    expect(await stop()).toMatchObject({ decision: 'block' });
    expect(await stop({ stop_hook_active: true })).toMatchObject({ decision: 'block' });
    const final = await stop({ stop_hook_active: true });
    expect(final).toMatchObject({ completion_status: 'complete' });
    expect(String((final as { systemMessage?: string }).systemMessage)).toContain('Stop方針（knowledge_continuation）');
  });

  it('keeps the one-send-back default for a policy without a limit', async () => {
    const { max_send_backs: _limit, ...policy } = knowledgeContinuation();
    const { stop } = await turn({ stopPolicies: [policy as JudgmentStopPolicy] });
    expect(await stop()).toMatchObject({ decision: 'block' });
    expect(await stop({ stop_hook_active: true })).toMatchObject({ completion_status: 'complete' });
  });

  it('rejects a limit outside 1..16', async () => {
    for (const max_send_backs of [0, 17, 1.5]) {
      const { stop } = await turn({ stopPolicies: [{ id: 'bad_limit', max_send_backs, evaluate: () => null }] });
      await expect(stop()).rejects.toThrow('judgment_stop_policy_config_invalid');
    }
  });
});

describe('(b) Stop snapshot receipt and interruption flag', () => {
  it('gives the frozen adoption receipt and reports interruption', async () => {
    const snapshots: JudgmentStopPolicySnapshot[] = [];
    const policy: JudgmentStopPolicy = { id: 'observe', evaluate: (snapshot) => { snapshots.push(snapshot); return null; } };
    const flags = [];
    for (const extra of [{}, { is_interrupt: true }, { isInterrupt: true }, { stop_reason: 'user_cancelled' }, { stopReason: 'Canceled' }, { stop_reason: 'end_turn' }]) {
      const { started, stop } = await turn({ stopPolicies: [policy] });
      await stop(extra);
      const snapshot = snapshots.at(-1) as JudgmentStopPolicySnapshot;
      expect(snapshot.receipt).toEqual(started.receipt);
      expect(Object.isFrozen(snapshot)).toBe(true);
      flags.push(snapshot.interrupted);
    }
    expect(flags).toEqual([false, true, true, true, true, false]);
  });

  it('lets an interrupted turn cancel the knowledge continuation instead of sending back', async () => {
    const policy = knowledgeContinuation();
    const { stop } = await turn({ stopPolicies: [policy] });
    expect(await stop({ is_interrupt: true })).toMatchObject({ completion_status: 'complete' });
    expect(policy.state()).toMatchObject({ status: 'cancelled', termination_reason: 'user_cancelled' });
  });

  it('counts send-backs per policy in the snapshot', async () => {
    const seen: Array<Readonly<Record<string, number>>> = [];
    const policy = knowledgeContinuation();
    const observer: JudgmentStopPolicy = { id: 'observe', evaluate: (snapshot) => { seen.push(snapshot.sent_back_counts); return null; } };
    const { stop } = await turn({ stopPolicies: [observer, policy] });
    await stop();
    await stop({ stop_hook_active: true });
    expect(seen).toEqual([{}, { knowledge_continuation: 1 }]);
  });
});

describe('(c) raw session id and cwd for Desktop matching', () => {
  function desktopDatabase(root: string) {
    const path = join(root, 'thread_history_1.sqlite');
    const database = new DatabaseSync(path);
    database.exec('CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, item_id TEXT, status TEXT, artifact_path TEXT)');
    database.prepare('INSERT INTO thread_items VALUES (?, ?, ?, ?, ?)')
      .run('session-desktop-1', 'turn-1', 'tool-desktop', 'completed', join(root, 'out', 'report.md'));
    database.close();
    return path;
  }

  it('lets a classifier find the call in the Desktop thread history and an observer see the same identity', async () => {
    let databasePath = '';
    const classified: JudgmentToolEventClassifierContext[] = [];
    const observed: JudgmentFinalizeObserverContext[] = [];
    const { root, identity, stop, options } = await turn({
      toolEvents: {
        classify(context) {
          classified.push(context);
          const database = new DatabaseSync(databasePath, { readOnly: true });
          try {
            const row = database.prepare('SELECT status, artifact_path FROM thread_items WHERE thread_id = ? AND turn_id = ? AND item_id = ?')
              .get(context.session_id, context.turn_id, context.tool.use_id) as { status: string; artifact_path: string } | undefined;
            if (!row || context.cwd === null) return null;
            return { kind: 'desktop_tool', success: row.status === 'completed', safe_metadata: { artifact_refs: [relative(context.cwd, row.artifact_path)] } };
          } finally {
            database.close();
          }
        }
      },
      finalizeObservers: [{ id: 'desktop_match', observe: (context) => { observed.push(context); } }]
    });
    databasePath = desktopDatabase(root);
    const output = await processJudgmentHook({
      hook_event_name: 'PostToolUse', ...identity, tool_use_id: 'tool-desktop', tool_name: 'mcp__desktop__render', tool_input: {}, tool_response: { content: [] }
    }, options);
    expect(output).toEqual({});
    expect(classified[0]).toMatchObject({ session_id: 'session-desktop-1', turn_id: 'turn-1', cwd: root });
    await stop();
    expect(observed[0]).toMatchObject({ session_id: 'session-desktop-1', turn_id: 'turn-1', cwd: root });
    expect(observed[0].organization_events).toEqual([
      expect.objectContaining({ tool_use_id: 'tool-desktop', kind: 'desktop_tool', success: true, safe_metadata: { artifact_refs: ['out/report.md'] } })
    ]);
    expect(observed[0].session_ref).not.toBe('session-desktop-1');
  });
});
