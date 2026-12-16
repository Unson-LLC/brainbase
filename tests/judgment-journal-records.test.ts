import { createHash } from 'node:crypto';
import { existsSync, unlinkSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsMock = vi.hoisted(() => ({
  writeFileSyncFailure: null as (() => Error | null) | null
}));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      const error = fsMock.writeFileSyncFailure?.();
      if (error) throw error;
      return actual.writeFileSync(...args);
    }
  };
});

import {
  openJudgmentScopeRecords,
  openJudgmentTurnRecords,
  processJudgmentHook,
  withJournalLock,
  type JudgmentRecordStore
} from '../src/judgment-host.js';

const dirs: string[] = [];
afterEach(async () => {
  fsMock.writeFileSyncFailure = null;
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const SESSION_REF = digest('session-1');

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'judgment-records-'));
  dirs.push(dir);
  return dir;
}

/** A store a host could inject instead of the local journal. */
function memoryStore(): JudgmentRecordStore {
  const records = new Map<string, string>();
  let chain = Promise.resolve();
  return {
    read: (name) => (records.has(name) ? JSON.parse(records.get(name)!) : null),
    writeOnce: (name, value) => {
      const text = JSON.stringify(value);
      if (!records.has(name)) { records.set(name, text); return 'created'; }
      if (records.get(name) === text) return 'unchanged';
      throw new Error('judgment_record_conflict');
    },
    replace: (name, value) => { records.set(name, JSON.stringify(value)); },
    list: () => [...records.keys()].sort(),
    withLock: (operation) => {
      const run = chain.then(operation);
      chain = run.then(() => undefined, () => undefined);
      return run;
    }
  };
}

const implementations: Array<[string, () => Promise<JudgmentRecordStore>]> = [
  ['default local journal store', async () => openJudgmentTurnRecords({
    journalRoot: await root(), session_ref: SESSION_REF, turn_id: 'turn-1', namespace: 'org-approvals'
  })],
  ['injected store', async () => memoryStore()]
];

describe.each(implementations)('JudgmentRecordStore contract: %s', (_label, open) => {
  it('reads null before a write, then the written record', async () => {
    const store = await open();
    expect(await store.read('approval')).toBeNull();
    expect(await store.writeOnce('approval', { decided: true })).toBe('created');
    expect(await store.read('approval')).toEqual({ decided: true });
  });

  it('never changes a write-once record: same value is unchanged, a different one conflicts', async () => {
    const store = await open();
    await store.writeOnce('approval', { decided: true });
    expect(await store.writeOnce('approval', { decided: true })).toBe('unchanged');
    await expect(Promise.resolve().then(() => store.writeOnce('approval', { decided: false })))
      .rejects.toThrow('judgment_record_conflict');
    expect(await store.read('approval')).toEqual({ decided: true });
  });

  it('replaces a mutable record and lists names in order', async () => {
    const store = await open();
    await store.replace('budget', { used: 1 });
    await store.replace('budget', { used: 2 });
    await store.writeOnce('approval', { decided: true });
    expect(await store.read('budget')).toEqual({ used: 2 });
    expect(await store.list()).toEqual(['approval', 'budget']);
  });

  it('serializes withLock callers', async () => {
    const store = await open();
    const order: string[] = [];
    await Promise.all([1, 2, 3].map((n) => store.withLock(async () => {
      order.push(`start-${n}`);
      await new Promise((resolveWait) => setTimeout(resolveWait, 5));
      order.push(`end-${n}`);
    })));
    for (let index = 0; index < order.length; index += 2) {
      expect(order[index].replace('start', 'end')).toBe(order[index + 1]);
    }
  });
});

describe('default local journal store', () => {
  it('keeps records beside the turn, under the namespace, never over Host files', async () => {
    const journalRoot = await root();
    const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: journalRoot };
    await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Evaluate', session_id: 'session-1', turn_id: 'turn-1' }, { env });
    const before = (await readdir(join(journalRoot, SESSION_REF))).sort();
    const store = openJudgmentTurnRecords({ journalRoot, session_ref: SESSION_REF, turn_id: 'turn-1', namespace: 'org-approvals' });
    await store.writeOnce('approval', { decided: true });
    const after = (await readdir(join(journalRoot, SESSION_REF))).sort();
    expect(after).toEqual([...before, `${digest('turn-1')}.records`].sort());
    expect(await readdir(join(journalRoot, SESSION_REF, `${digest('turn-1')}.records`, 'org-approvals'))).toEqual(['approval.json']);
  });

  it('shares scope records across turns and keeps the raw scope key off the file system', async () => {
    const journalRoot = await root();
    const first = openJudgmentScopeRecords({ journalRoot, scope_ref: 'task:raw-id-123', namespace: 'org-budget' });
    const second = openJudgmentScopeRecords({ journalRoot, scope_ref: 'task:raw-id-123', namespace: 'org-budget' });
    await first.replace('budget', { used: 1 });
    expect(await second.read('budget')).toEqual({ used: 1 });
    const paths = await readdir(journalRoot, { recursive: true });
    expect(paths.join('\n')).not.toContain('raw-id-123');
  });

  it('fails loudly on a corrupt record', async () => {
    const journalRoot = await root();
    const store = openJudgmentScopeRecords({ journalRoot, scope_ref: 's', namespace: 'org-budget' });
    await store.replace('budget', { used: 1 });
    await writeFile(join(journalRoot, 'records', 'org-budget', digest('s'), 'budget.json'), '[1]');
    expect(() => store.read('budget')).toThrow('judgment_record_corrupt');
  });

  it.each([
    ['a path-like name', { name: '../final' }],
    ['an uppercase name', { name: 'Final' }],
    ['a dotted name', { name: 'turn.final' }]
  ])('rejects %s', async (_label, { name }) => {
    const store = openJudgmentScopeRecords({ journalRoot: await root(), scope_ref: 's', namespace: 'org-budget' });
    expect(() => store.read(name)).toThrow('judgment_record_name_invalid');
  });

  it.each([
    ['a relative journal root', { journalRoot: 'journal', session_ref: SESSION_REF, turn_id: 't', namespace: 'org-a' }, 'judgment_record_root_invalid'],
    ['a raw session id', { journalRoot: '/tmp/x', session_ref: 'session-1', turn_id: 't', namespace: 'org-a' }, 'judgment_record_session_ref_invalid'],
    ['a path-like namespace', { journalRoot: '/tmp/x', session_ref: SESSION_REF, turn_id: 't', namespace: '../org' }, 'judgment_record_namespace_invalid'],
    ['an empty turn id', { journalRoot: '/tmp/x', session_ref: SESSION_REF, turn_id: ' ', namespace: 'org-a' }, 'judgment_record_turn_id_invalid']
  ])('rejects %s when opening a turn store', (_label, options, reason) => {
    expect(() => openJudgmentTurnRecords(options)).toThrow(reason);
  });

  it('rejects a non-object value', async () => {
    const store = openJudgmentScopeRecords({ journalRoot: await root(), scope_ref: 's', namespace: 'org-budget' });
    expect(() => store.replace('budget', [1] as never)).toThrow('judgment_record_value_invalid');
  });
});

describe('withJournalLock', () => {
  it('closes and unlinks the lock file when PID write fails after exclusive creation, allowing recovery', async () => {
    const dir = await root();
    const lockPath = join(dir, 'turn.lock');
    let failOnce = true;
    fsMock.writeFileSyncFailure = () => {
      if (!failOnce) return null;
      failOnce = false;
      return Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    };

    await expect(withJournalLock(lockPath, () => 'never', { timeoutMs: 20 })).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(existsSync(lockPath)).toBe(false);

    await expect(withJournalLock(lockPath, () => 'recovered', { timeoutMs: 20 })).resolves.toBe('recovered');
    expect(existsSync(lockPath)).toBe(false);
  });

  it('does not treat a post-create write EEXIST error as lock contention and releases the lock', async () => {
    const dir = await root();
    const lockPath = join(dir, 'turn-eexist.lock');
    fsMock.writeFileSyncFailure = () => Object.assign(new Error('unexpected write eexist'), { code: 'EEXIST' });

    await expect(withJournalLock(lockPath, () => 'never', { timeoutMs: 20 })).rejects.toThrow('unexpected write eexist');
    expect(existsSync(lockPath)).toBe(false);
  });

  it('retries after waiting when configured with the minimum timeoutMs (10 ms)', async () => {
    const dir = await root();
    const lockPath = join(dir, 'turn-min-timeout.lock');
    await writeFile(lockPath, 'held\n');
    const released = new Promise<void>((resolveRelease) => {
      setTimeout(() => {
        unlinkSync(lockPath);
        resolveRelease();
      }, 5);
    });

    await expect(withJournalLock(lockPath, () => 'acquired', { timeoutMs: 10 })).resolves.toBe('acquired');
    await released;
    expect(existsSync(lockPath)).toBe(false);
  });

  it('still times out at the minimum timeoutMs (10 ms) when the lock stays held', async () => {
    const dir = await root();
    const lockPath = join(dir, 'turn-min-timeout-held.lock');
    await writeFile(lockPath, 'held\n');

    await expect(withJournalLock(lockPath, () => 'never', { timeoutMs: 10 })).rejects.toThrow('judgment_episode_lock_timeout');
  });
});
