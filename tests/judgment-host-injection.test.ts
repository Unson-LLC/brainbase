import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  canonicalJson,
  processJudgmentHook,
  readJudgmentFinalArtifact,
  type JudgmentFinalReceipt
} from '../src/judgment-host.js';

const roots: string[] = [];
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function setup() {
  const cwd = await mkdtemp(join(tmpdir(), 'judgment-host-injection-'));
  roots.push(cwd);
  const env = {
    BRAINBASE_JUDGMENT_JOURNAL_DIR: join(cwd, 'journal'),
    BRAINBASE_JUDGMENT_TRANSCRIPT_ROOTS: cwd,
    BRAINBASE_JUDGMENT_AUTONOMY_MODE: 'off'
  };
  const identity = { session_id: 'root-session', turn_id: 'root-turn', cwd };
  const started = await processJudgmentHook({
    ...identity, hook_event_name: 'UserPromptSubmit', prompt: '変更内容を説明して'
  }, { env });
  if (!('hookSpecificOutput' in started)) throw new Error('Expected a started turn');
  const ownerLine = started.hookSpecificOutput?.additionalContext?.split('\n').find((line) => line.startsWith('🧠'));
  const stop = {
    ...identity, hook_event_name: 'Stop',
    last_assistant_message: [
      ownerLine, '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓', '変更を確認しました。'
    ].join('\n')
  };
  return { cwd, env, identity, stop };
}

async function writeTranscript(path: string, records: unknown[]) {
  await writeFile(path, records.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
}

const usage = { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 42 } } } };

it('passes the verified transcript and turn identity to Stop before finalization', async () => {
  const { cwd, env, identity, stop } = await setup();
  const path = join(cwd, 'root.jsonl');
  const records = [
    { type: 'session_meta', payload: { id: identity.session_id } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: identity.turn_id } },
    usage
  ];
  await writeTranscript(path, records);
  const block = { decision: 'block' as const, reason: 'Continue the current turn.' };
  const stopPolicy = vi.fn().mockResolvedValueOnce(block).mockResolvedValue(null);
  expect(await processJudgmentHook({ ...stop, transcript_path: path }, { env, stopPolicy })).toEqual(block);
  expect(stopPolicy).toHaveBeenCalledWith({
    session_id: identity.session_id, session_ref: digest(identity.session_id), turn_id: identity.turn_id,
    stop_hook_active: false, transcript: records
  });

  const final = await processJudgmentHook({ ...stop, stop_hook_active: true }, { env, stopPolicy });
  expect(final).toHaveProperty('final_digest');
  expect(stopPolicy).toHaveBeenLastCalledWith(expect.objectContaining({ stop_hook_active: true, transcript: null }));
  expect(await processJudgmentHook(stop, { env, stopPolicy })).toEqual(final);
  expect(stopPolicy).toHaveBeenCalledTimes(2);
});

it('withholds a transcript whose session binding cannot be verified', async () => {
  const { cwd, env, identity, stop } = await setup();
  const path = join(cwd, 'foreign.jsonl');
  await writeTranscript(path, [
    { type: 'session_meta', payload: { id: 'foreign-session' } },
    { type: 'session_meta', payload: { id: identity.session_id } },
    usage
  ]);
  const stopPolicy = vi.fn().mockReturnValue(null);
  await processJudgmentHook({ ...stop, transcript_path: path }, { env, stopPolicy });
  expect(stopPolicy).toHaveBeenCalledWith(expect.objectContaining({ transcript: null }));
});

it.each(['PostToolUse', 'PostToolUseFailure'] as const)(
  'notifies %s only with a transcript-bound child and verified open parent',
  async (hook_event_name) => {
    const { cwd, env, identity, stop } = await setup();
    const path = join(cwd, 'child.jsonl');
    const child = { session_id: 'child-session', turn_id: 'child-turn' };
    const agentPath = '/root/worker';
    const records = [
      { type: 'session_meta', payload: {
        id: child.session_id, session_id: identity.session_id, cwd,
        source: { subagent: { thread_spawn: { parent_thread_id: identity.session_id, depth: 1, agent_path: agentPath } } }
      } },
      { type: 'turn_context', payload: { turn_id: child.turn_id, root_turn_id: identity.turn_id } },
      { type: 'response_item', payload: {
        type: 'agent_message', author: '/root', recipient: agentPath,
        internal_chat_message_metadata_passthrough: { turn_id: child.turn_id }
      } },
      usage
    ];
    await writeTranscript(path, records);
    const event = { ...child, cwd, hook_event_name, tool_name: 'example_tool', tool_use_id: 'call-1', transcript_path: path };
    const onDelegationEvent = vi.fn(async () => {
      // The observer can acquire the parent lock without deadlocking.
      await processJudgmentHook({
        ...identity, hook_event_name: 'UserPromptSubmit', prompt: '変更内容を説明して'
      }, { env });
    });

    expect(await processJudgmentHook(event, { env })).toEqual({});
    expect(await processJudgmentHook(event, { env, onDelegationEvent })).toEqual({});
    expect(onDelegationEvent).toHaveBeenCalledExactlyOnceWith({
      parent: { session_id: identity.session_id, session_ref: digest(identity.session_id), turn_id: identity.turn_id },
      child, hook_event_name, tool_use_id: 'call-1', transcript: records
    });

    await processJudgmentHook({ ...event, cwd: join(cwd, 'missing') }, { env, onDelegationEvent });
    await writeTranscript(path, records.filter((entry) => entry.type !== 'response_item'));
    await processJudgmentHook(event, { env, onDelegationEvent });
    await writeTranscript(path, records.map((entry) => entry.type === 'turn_context'
      ? { ...entry, payload: { ...entry.payload, root_turn_id: 'unverified-parent' } }
      : entry));
    await processJudgmentHook(event, { env, onDelegationEvent });
    expect(await processJudgmentHook(stop, { env })).toHaveProperty('final_digest');
    await writeTranscript(path, records);
    await processJudgmentHook(event, { env, onDelegationEvent });
    expect(onDelegationEvent).toHaveBeenCalledTimes(1);
  }
);

it('reads the exact committed digest from the local journal or an injected reader', async () => {
  const { env, stop } = await setup();
  const final = await processJudgmentHook(stop, { env }) as JudgmentFinalReceipt;
  const { session_ref, turn_id, final_digest } = final;
  const ref = { session_ref, turn_id, final_digest };
  expect(await readJudgmentFinalArtifact(ref, { env })).toEqual(final);
  const finalArtifactReader = vi.fn().mockResolvedValue(final);
  expect(await readJudgmentFinalArtifact(ref, { finalArtifactReader })).toEqual(final);
  expect(finalArtifactReader).toHaveBeenCalledExactlyOnceWith(ref);

  finalArtifactReader.mockResolvedValue({ ...final, event_count: final.event_count + 1 });
  await expect(readJudgmentFinalArtifact(ref, { finalArtifactReader })).rejects.toThrow('judgment_final_digest_mismatch');

  const { final_digest: _, ...projection } = final;
  const otherRecord = { ...projection, turn_id: 'another-turn' };
  finalArtifactReader.mockResolvedValue({ ...otherRecord, final_digest: digest(canonicalJson(otherRecord)) });
  await expect(readJudgmentFinalArtifact(ref, { finalArtifactReader })).rejects.toThrow('judgment_final_reference_mismatch');

  await expect(readJudgmentFinalArtifact({ ...ref, session_ref: '../invalid' }, { finalArtifactReader }))
    .rejects.toThrow('judgment_final_reference_invalid');
  expect(finalArtifactReader).toHaveBeenCalledTimes(3);
});
