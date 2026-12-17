/**
 * Contract tests for the journal lifecycle port and the turn lock wait.
 *
 * Each step first shows that its default (no port, an empty port, or a step
 * that does nothing) leaves the hook exactly as before, then fixes what the
 * step may change and how a failure stops the hook.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  processJudgmentHook,
  runJudgmentHost,
  type JudgmentAuditLineContext,
  type JudgmentEpisodeStartContext,
  type JudgmentFinalizeContext,
  type JudgmentHostOptions,
  type JudgmentJournalLifecyclePort
} from '../src/judgment-host.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const identity = { session_id: 'session-lifecycle-1', turn_id: 'turn-1' };

async function journal() {
  const root = await mkdtemp(join(tmpdir(), 'journal-lifecycle-'));
  dirs.push(root);
  const journalRoot = join(root, 'journal');
  const directory = join(journalRoot, sha256(identity.session_id));
  const turnRef = sha256(identity.turn_id);
  return {
    root,
    journalRoot,
    episode: join(directory, `${turnRef}.episode.json`),
    final: join(directory, `${turnRef}.final.json`),
    lock: join(directory, `${turnRef}.lock`),
    directory
  };
}

async function turn(options: Omit<JudgmentHostOptions, 'env'> = {}) {
  const paths = await journal();
  const hostOptions: JudgmentHostOptions = { env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: paths.journalRoot }, ...options };
  const payload = { ...identity, cwd: paths.root };
  const start = () => processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...payload }, hostOptions);
  const started = await start();
  const owner = (started.hookSpecificOutput?.additionalContext ?? '').split('\n').find((line) => line.startsWith('🧠')) ?? '';
  const search = await processJudgmentHook({
    hook_event_name: 'PostToolUse', ...payload, tool_use_id: 'tool-read', tool_name: 'search',
    tool_input: { query: 'Alpha' }, tool_response: { content: [{ type: 'text', text: '{"results":[]}' }] }
  }, hostOptions);
  const hostLines = [owner, String(search.systemMessage)];
  const stop = (lines: string[] = hostLines, extra: Record<string, unknown> = {}) => processJudgmentHook({
    hook_event_name: 'Stop', ...payload, last_assistant_message: [...lines, '回答'].join('\n'), ...extra
  }, hostOptions);
  return { paths, started, start, hostLines, stop };
}

/** The parts of a Stop output that do not depend on time. */
function stable(output: unknown) {
  const value = output as Record<string, unknown>;
  if (value.decision === 'block') return { decision: value.decision, block_kind: value.block_kind, reason: value.reason };
  return {
    completion_status: value.completion_status,
    event_count: value.event_count,
    owner_audit_complete: value.owner_audit_complete,
    owner_audit_line_count: value.owner_audit_line_count,
    systemMessage: value.systemMessage
  };
}

async function journey(options: Omit<JudgmentHostOptions, 'env'> = {}) {
  const t = await turn(options);
  const missing = await t.stop([t.hostLines[1]]);
  const final = await t.stop();
  const replay = await t.stop();
  return [stable(missing), stable(final), stable(replay), (t.started.hookSpecificOutput?.additionalContext ?? '').split('\n').length];
}

describe('default no-op keeps the hooks unchanged', () => {
  it('no port, an empty port, and steps that do nothing give the same journey', async () => {
    const baseline = await journey();
    expect(baseline[0]).toMatchObject({ decision: 'block', block_kind: 'audit_repair' });
    expect(baseline[1]).toMatchObject({ completion_status: 'complete', owner_audit_line_count: 2 });
    const noop: JudgmentJournalLifecyclePort = {
      episodeStarted: () => undefined,
      auditLines: () => null,
      beforeFinalize: () => undefined,
      episodeFinalized: async () => undefined
    };
    expect(await journey({ journalLifecycle: {} })).toEqual(baseline);
    expect(await journey({ journalLifecycle: noop })).toEqual(baseline);
    expect(await journey({ journalLifecycle: { auditLines: () => [] } })).toEqual(baseline);
    expect(await journey({ turnLockTimeoutMs: 5_000 })).toEqual(baseline);
  });

  it('rejects a malformed port before it runs', async () => {
    await expect(turn({ journalLifecycle: { episodeStarted: 'yes' } as unknown as JudgmentJournalLifecyclePort }))
      .rejects.toThrow('judgment_journal_lifecycle_config_invalid');
  });
});

describe('episodeStarted', () => {
  it('runs once, before the episode is written, and never on a replay', async () => {
    const calls: Array<{ context: JudgmentEpisodeStartContext; episodeWritten: boolean }> = [];
    let episodePath = '';
    const t = await turn({
      journalLifecycle: {
        episodeStarted(context) {
          calls.push({ context, episodeWritten: existsSync(episodePath) });
        }
      }
    });
    episodePath = t.paths.episode;
    await t.start();
    expect(calls).toHaveLength(1);
    expect(calls[0].context).toMatchObject({
      session_ref: sha256(identity.session_id),
      session_id: identity.session_id,
      cwd: t.paths.root,
      turn_id: identity.turn_id,
      request: 'Alphaを検索して'
    });
    expect(calls[0].context.episode.episode_digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(Object.isFrozen(calls[0].context)).toBe(true);
  });

  it('a failure fails UserPromptSubmit without an episode, and a retry starts it', async () => {
    const paths = await journal();
    let fail = true;
    let calls = 0;
    const options: JudgmentHostOptions = {
      env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: paths.journalRoot },
      journalLifecycle: {
        episodeStarted() {
          calls += 1;
          if (fail) throw new Error('adapter down');
        }
      }
    };
    const payload = { hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity };
    await expect(runJudgmentHost(payload, options)).rejects.toThrow('judgment_journal_episode_start_failed');
    expect(existsSync(paths.episode)).toBe(false);
    fail = false;
    await runJudgmentHost(payload, options);
    expect(existsSync(paths.episode)).toBe(true);
    expect(calls).toBe(2);
  });

  it('isolates nested episode fields so callback mutations do not corrupt the persisted episode or replay digest', async () => {
    const paths = await journal();
    const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: paths.journalRoot };
    const payload = { hook_event_name: 'UserPromptSubmit', prompt: 'Alphaを検索して', ...identity };
    const first = await processJudgmentHook(payload, {
      env,
      journalLifecycle: {
        episodeStarted({ episode }) {
          episode.adoption.request.request = '[redacted]';
          episode.adoption.receipt.selected_dag_ids.length = 0;
        }
      }
    });
    expect(first.continue).toBe(true);
    const persisted = JSON.parse(readFileSync(paths.episode, 'utf8')) as {
      adoption: { request: { request: string }; receipt: { selected_dag_ids: string[] } };
    };
    expect(persisted.adoption.request.request).toBe('Alphaを検索して');
    expect(persisted.adoption.receipt.selected_dag_ids).toContain('knowledge.v1');
    const replay1 = await processJudgmentHook(payload, { env });
    const replay2 = await processJudgmentHook(payload, { env });
    expect(replay1.continue).toBe(true);
    expect(replay2.continue).toBe(true);
  });
});

describe('auditLines', () => {
  const extraLine = '🏢 組織ジャーナル: 記録済み';

  it('requires the extra lines after the Host lines and counts them', async () => {
    const seen: JudgmentAuditLineContext[] = [];
    const t = await turn({
      journalLifecycle: {
        auditLines(context) {
          seen.push(context);
          return [extraLine];
        }
      }
    });
    const missing = await t.stop();
    expect(missing).toMatchObject({ decision: 'block', block_kind: 'audit_repair' });
    expect(String((missing as { reason: string }).reason)).toContain([...t.hostLines, extraLine].join('\n'));
    const final = await t.stop([...t.hostLines, extraLine], { stop_hook_active: true });
    expect(final).toMatchObject({ completion_status: 'complete', owner_audit_line_count: 3 });
    expect(seen[0].host_lines).toEqual(t.hostLines);
    expect(seen[0].events).toHaveLength(1);
  });

  it('rejects malformed lines and reports a failing step by its own code', async () => {
    for (const lines of [['two\nlines'], [''], ['x'.repeat(301)], ['a', 'a'], Array.from({ length: 9 }, (_, i) => `l${i}`), 'line']) {
      const t = await turn({ journalLifecycle: { auditLines: () => lines as string[] } });
      await expect(t.stop()).rejects.toThrow('judgment_journal_audit_lines_invalid');
    }
    const duplicate = await turn({ journalLifecycle: { auditLines: (context) => [context.host_lines[0]] } });
    await expect(duplicate.stop()).rejects.toThrow('judgment_journal_audit_lines_invalid');
    const failing = await turn({ journalLifecycle: { auditLines: () => { throw new Error('down'); } } });
    await expect(failing.stop()).rejects.toThrow('judgment_journal_audit_lines_failed');
  });

  it('isolates nested event fields so callback mutations do not alter completion checks or finalize contexts', async () => {
    const beforeSatisfies: string[][] = [];
    const afterSatisfies: string[][] = [];
    const t = await turn({
      journalLifecycle: {
        auditLines({ events }) {
          events[0].satisfies.length = 0;
          events[0].success = false;
          return null;
        },
        beforeFinalize({ events }) {
          beforeSatisfies.push([...events[0].satisfies]);
          events[0].satisfies.length = 0;
        },
        episodeFinalized({ events }) {
          afterSatisfies.push([...events[0].satisfies]);
        }
      }
    });
    const final = await t.stop();
    expect(final).toMatchObject({ completion_status: 'complete', owner_audit_complete: true });
    expect(beforeSatisfies).toEqual([['knowledge.resolve']]);
    expect(afterSatisfies).toEqual([['knowledge.resolve']]);
  });
});

describe('beforeFinalize and episodeFinalized', () => {
  it('run around the final receipt, never on a send-back, and episodeFinalized again on a replay', async () => {
    const steps: Array<{ step: string; finalWritten: boolean; digest: string }> = [];
    let finalPath = '';
    const record = (step: string) => (context: JudgmentFinalizeContext) => {
      steps.push({ step, finalWritten: existsSync(finalPath), digest: context.final.final_digest });
    };
    const t = await turn({
      journalLifecycle: { beforeFinalize: record('before'), episodeFinalized: record('after') }
    });
    finalPath = t.paths.final;
    await t.stop([t.hostLines[1]]);
    expect(steps).toEqual([]);
    const final = await t.stop() as { final_digest: string };
    await t.stop();
    expect(steps).toEqual([
      { step: 'before', finalWritten: false, digest: final.final_digest },
      { step: 'after', finalWritten: true, digest: final.final_digest },
      { step: 'after', finalWritten: true, digest: final.final_digest }
    ]);
  });

  it('a beforeFinalize failure fails Stop without a final receipt', async () => {
    let fail = true;
    const t = await turn({ journalLifecycle: { beforeFinalize: () => { if (fail) throw new Error('down'); } } });
    await expect(t.stop()).rejects.toThrow('judgment_journal_before_finalize_failed');
    expect(existsSync(t.paths.final)).toBe(false);
    fail = false;
    expect(await t.stop()).toMatchObject({ completion_status: 'complete' });
  });

  it('an episodeFinalized failure keeps the final receipt and the next Stop retries with the same digest', async () => {
    const digests: string[] = [];
    let fail = true;
    const t = await turn({
      journalLifecycle: {
        episodeFinalized(context) {
          digests.push(context.final.final_digest);
          if (fail) throw new Error('down');
        }
      }
    });
    await expect(t.stop()).rejects.toThrow('judgment_journal_episode_finalize_failed');
    expect(existsSync(t.paths.final)).toBe(true);
    fail = false;
    const final = await t.stop() as { final_digest: string };
    expect(digests).toEqual([final.final_digest, final.final_digest]);
  });
});

describe('turnLockTimeoutMs', () => {
  function holdLock(path: string, releaseAfterMs: number) {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, 'held\n');
    return new Promise<void>((done) => setTimeout(() => { unlinkSync(path); done(); }, releaseAfterMs));
  }

  it('rejects an invalid wait', async () => {
    for (const turnLockTimeoutMs of [0, 9, 600_001, 1.5, Number.NaN]) {
      await expect(turn({ turnLockTimeoutMs })).rejects.toThrow('judgment_lock_timeout_invalid');
    }
  });

  it('a held lock times out after the configured wait', async () => {
    const t = await turn({ turnLockTimeoutMs: 50 });
    const released = holdLock(t.paths.lock, 400);
    const started = Date.now();
    await expect(t.stop()).rejects.toThrow('judgment_episode_lock_timeout');
    expect(Date.now() - started).toBeLessThan(350);
    await released;
    expect(await t.stop()).toMatchObject({ completion_status: 'complete' });
  });

  it('a longer wait outlasts a lock held past the default second', async () => {
    const defaultTurn = await turn();
    const releasedDefault = holdLock(defaultTurn.paths.lock, 1_600);
    await expect(defaultTurn.stop()).rejects.toThrow('judgment_episode_lock_timeout');
    await releasedDefault;
    const t = await turn({ turnLockTimeoutMs: 5_000 });
    const released = holdLock(t.paths.lock, 1_600);
    expect(await t.stop()).toMatchObject({ completion_status: 'complete' });
    await released;
  });
});
