import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    writeFileSync: vi.fn(actual.writeFileSync),
    closeSync: vi.fn(actual.closeSync),
    unlinkSync: vi.fn(actual.unlinkSync),
  };
});

const { JOURNAL_LOCK_STALE_MS, JOURNAL_LOCK_TAKEOVER_STALE_MS, removeStaleJournalLock, withJournalLock } =
  await import('../src/judgment-journal-records.js');
const realFs = await vi.importActual<typeof import('node:fs')>('node:fs');

const dirs: string[] = [];
afterEach(() => {
  vi.mocked(fs.writeFileSync).mockClear();
  vi.mocked(fs.closeSync).mockClear();
  vi.mocked(fs.unlinkSync).mockReset().mockImplementation(realFs.unlinkSync);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function lockPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journal-lock-'));
  dirs.push(dir);
  return join(dir, 'turn.lock');
}

/** The pid of a process that has already exited. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', '']);
  expect(child.pid).toBeGreaterThan(0);
  return child.pid!;
}

const owner = (pid: number, host = hostname(), acquiredAt = new Date()) =>
  `${JSON.stringify({ pid, hostname: host, acquired_at: acquiredAt.toISOString() })}\n`;
const longAgo = () => new Date(Date.now() - JOURNAL_LOCK_STALE_MS - 60_000);

describe('withJournalLock owner records and stale locks', () => {
  it('writes its pid, host and time, and removes the lock after the operation', async () => {
    const path = lockPath();
    const seen = await withJournalLock(path, () => JSON.parse(readFileSync(path, 'utf8')));
    expect(seen).toMatchObject({ pid: process.pid, hostname: hostname() });
    expect(Date.parse(seen.acquired_at)).not.toBeNaN();
    expect(existsSync(path)).toBe(false);
  });

  it.each([
    ['a lock whose local owner has exited', () => owner(deadPid())],
    ['a legacy pid-only lock whose owner has exited', () => `${deadPid()}\n`],
  ])('takes over %s', async (_label, content) => {
    const path = lockPath();
    writeFileSync(path, content());
    expect(await withJournalLock(path, () => 'ran', { timeoutMs: 50 })).toBe('ran');
    expect(readdirSync(join(path, '..'))).toEqual([]);
  });

  it('never removes a lock whose local owner is alive, however old', async () => {
    const path = lockPath();
    const live = owner(process.pid, hostname(), longAgo());
    writeFileSync(path, live);
    await expect(withJournalLock(path, () => 'ran', { timeoutMs: 50 })).rejects.toThrow('judgment_episode_lock_timeout');
    expect(readFileSync(path, 'utf8')).toBe(live);
  });

  it('removes an unverifiable lock only after it was held past the stale limit', async () => {
    const foreign = lockPath();
    writeFileSync(foreign, owner(process.pid, 'other-host'));
    await expect(withJournalLock(foreign, () => 'ran', { timeoutMs: 50 })).rejects.toThrow('judgment_episode_lock_timeout');
    writeFileSync(foreign, owner(process.pid, 'other-host', longAgo()));
    expect(await withJournalLock(foreign, () => 'ran', { timeoutMs: 50 })).toBe('ran');

    const unreadable = lockPath();
    writeFileSync(unreadable, 'held\n');
    await expect(withJournalLock(unreadable, () => 'ran', { timeoutMs: 50 })).rejects.toThrow('judgment_episode_lock_timeout');
    utimesSync(unreadable, longAgo(), longAgo());
    expect(await withJournalLock(unreadable, () => 'ran', { timeoutMs: 50 })).toBe('ran');
  });

  it('removes the lock and closes its descriptor when writing the owner fails', async () => {
    const path = lockPath();
    const failure = Object.assign(new Error('no space'), { code: 'ENOSPC' });
    vi.mocked(fs.writeFileSync).mockImplementationOnce(() => { throw failure; });
    await expect(withJournalLock(path, () => 'ran')).rejects.toBe(failure);
    expect(existsSync(path)).toBe(false);
    const descriptor = vi.mocked(fs.writeFileSync).mock.calls[0][0];
    expect(typeof descriptor).toBe('number');
    expect(fs.closeSync).toHaveBeenCalledWith(descriptor);
    expect(await withJournalLock(path, () => 'ran', { timeoutMs: 50 })).toBe('ran');
  });

  it('does not remove a lock that another owner took over meanwhile', async () => {
    const path = lockPath();
    const other = owner(process.pid, 'other-host');
    const run = withJournalLock(path, () => {
      fs.unlinkSync(path);
      writeFileSync(path, other);
    });
    await expect(run).rejects.toThrow('judgment_episode_lock_release_failed');
    await run.catch((error: Error) => expect((error.cause as Error).message).toBe('judgment_episode_lock_lost'));
    expect(readFileSync(path, 'utf8')).toBe(other);
  });

  it('lets only one waiter judge and remove a stale lock at a time', async () => {
    const path = lockPath();
    writeFileSync(path, owner(deadPid()));
    const stale = fs.statSync(path).ino;
    let nested = false;
    // The first waiter has judged the lock stale and is about to remove it. A second waiter runs now:
    // it must neither remove the lock nor take it, so no newer lock can be removed by the first waiter.
    vi.mocked(fs.unlinkSync).mockImplementation((target) => {
      if (target === path && !nested) {
        nested = true;
        removeStaleJournalLock(path);
        expect(fs.statSync(path).ino).toBe(stale);
        expect(existsSync(`${path}.takeover`)).toBe(true);
      }
      realFs.unlinkSync(target);
    });
    removeStaleJournalLock(path);
    expect(nested).toBe(true);
    expect(readdirSync(join(path, '..'))).toEqual([]);
  });

  it('waits behind a recent takeover and clears one left by a stopped process', async () => {
    const path = lockPath();
    writeFileSync(path, owner(deadPid()));
    writeFileSync(`${path}.takeover`, '');
    await expect(withJournalLock(path, () => 'ran', { timeoutMs: 50 })).rejects.toThrow('judgment_episode_lock_timeout');
    expect(existsSync(path)).toBe(true);
    const old = new Date(Date.now() - JOURNAL_LOCK_TAKEOVER_STALE_MS - 1_000);
    utimesSync(`${path}.takeover`, old, old);
    expect(await withJournalLock(path, () => 'ran', { timeoutMs: 50 })).toBe('ran');
    expect(readdirSync(join(path, '..'))).toEqual([]);
  });
});
