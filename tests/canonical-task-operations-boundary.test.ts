import { describe, expect, it, vi } from 'vitest';
import {
  CanonicalTaskOperationRepository,
  CanonicalTaskReadiness,
  createCanonicalTaskSourceHeadGuard,
} from '../src/canonical-task-operations.js';
import type { CanonicalTaskPgPool } from '../src/canonical-task-postgres.js';

// Boundary cases where the target of an operation is missing. Each case must
// fail closed with a specific result and must not reach the injected
// dependency (git, the coordination pool, or the operation repository).

function recordingPool() {
  const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
  const connect = vi.fn(async () => ({ query, release: vi.fn() }));
  return { pool: { query, connect } as unknown as CanonicalTaskPgPool, query, connect };
}

describe('createCanonicalTaskSourceHeadGuard: missing target', () => {
  it('refuses the rebind without calling git when the repository directory is missing', async () => {
    for (const repoDir of [undefined, null, '']) {
      const execFile = vi.fn(async () => ({ stdout: '' }));
      const guard = createCanonicalTaskSourceHeadGuard({ repoDir, guardedPaths: ['src/a.ts'], guardedPackages: ['pkg-a'], execFile });

      await expect(guard({ fromHead: 'old', toHead: 'new' })).resolves.toEqual({
        allowed: false,
        reason: 'source_head_guard_repo_missing',
      });
      expect(execFile).not.toHaveBeenCalled();
    }
  });

  it('refuses the rebind without calling git when either head is missing', async () => {
    const execFile = vi.fn(async () => ({ stdout: '' }));
    const guard = createCanonicalTaskSourceHeadGuard({ repoDir: '/repo', guardedPaths: ['src/a.ts'], guardedPackages: ['pkg-a'], execFile });

    const missingHeads = [
      { fromHead: null, toHead: 'new' },
      { fromHead: 'old', toHead: null },
      { fromHead: '', toHead: 'new' },
      { fromHead: 'old', toHead: '' },
      { fromHead: undefined, toHead: undefined },
    ];
    for (const heads of missingHeads) {
      await expect(guard(heads)).resolves.toEqual({ allowed: false, reason: 'source_head_guard_head_missing' });
    }
    await expect(guard({})).resolves.toEqual({ allowed: false, reason: 'source_head_guard_head_missing' });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('checks the repository before the heads', async () => {
    const execFile = vi.fn(async () => ({ stdout: '' }));
    const guard = createCanonicalTaskSourceHeadGuard({ repoDir: null, guardedPaths: ['src/a.ts'], execFile });

    await expect(guard({ fromHead: null, toHead: null })).resolves.toEqual({
      allowed: false,
      reason: 'source_head_guard_repo_missing',
    });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('allows the same head without calling git', async () => {
    const execFile = vi.fn(async () => ({ stdout: 'src/a.ts\n' }));
    const guard = createCanonicalTaskSourceHeadGuard({ repoDir: '/repo', guardedPaths: ['src/a.ts'], guardedPackages: ['pkg-a'], execFile });

    await expect(guard({ fromHead: 'same', toHead: 'same' })).resolves.toEqual({ allowed: true, changedPaths: [] });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('rejects construction when no usable guarded path is given', () => {
    const execFile = vi.fn(async () => ({ stdout: '' }));
    const invalid: unknown[] = [[], [''], ['src/a.ts', ''], ['src/a.ts', 42], undefined, 'src/a.ts'];
    for (const guardedPaths of invalid) {
      expect(() => createCanonicalTaskSourceHeadGuard({ repoDir: '/repo', guardedPaths: guardedPaths as string[], execFile }))
        .toThrow('Canonical Task source head guard requires guarded paths');
    }
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe('CanonicalTaskOperationRepository: missing coordination target', () => {
  it('does not touch the pool when the writer token is missing', async () => {
    const { pool, query, connect } = recordingPool();
    const operations = new CanonicalTaskOperationRepository({ pool, writerEnabled: true });
    const unavailable = { code: 'canonical_task_coordination_unavailable', status: 503 };

    await expect(operations.claimWriter({ sourceHead: 'head' })).rejects.toMatchObject(unavailable);
    await expect(operations.assertWriter()).rejects.toMatchObject(unavailable);
    await expect(operations.readReadiness()).rejects.toMatchObject(unavailable);
    await expect(operations.reconcileReadiness({ sourceHead: 'head' })).rejects.toMatchObject(unavailable);
    await expect(operations.rebindReadinessSourceHead({ fromHead: 'old', toHead: 'new' })).rejects.toMatchObject(unavailable);

    expect(query).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('does not run the mutation when the coordination pool is missing', async () => {
    const operations = new CanonicalTaskOperationRepository({ writerToken: 'writer-token', writerEnabled: true });
    const run = vi.fn(async () => ({ ok: true }));
    const recover = vi.fn(async () => ({ recovered: true, result: { ok: true } }));

    await expect(operations.execute({ scope: 'task-create', operationKey: 'op-1', fingerprint: 'fp-1', run, recover }))
      .rejects.toMatchObject({ code: 'canonical_task_coordination_unavailable', status: 503 });
    expect(run).not.toHaveBeenCalled();
    expect(recover).not.toHaveBeenCalled();
    expect(operations.activeOperations).toBe(0);
  });

  it('does not prepare, find, or remove a task when the coordination pool is missing', async () => {
    const operations = new CanonicalTaskOperationRepository({ writerToken: 'writer-token', writerEnabled: true });
    const prepare = vi.fn();
    const findTask = vi.fn();
    const removeTask = vi.fn();
    const authorizeReplay = vi.fn();

    await expect(operations.executePreparedDelete({
      operationKey: 'delete-1',
      versionClaimKey: 'version-1',
      fingerprint: 'delete-fp',
      versionFingerprint: 'version-fp',
      principalNamespace: 'principal-1',
      prepare,
      findTask,
      removeTask,
      authorizeReplay,
    })).rejects.toMatchObject({ code: 'canonical_task_coordination_unavailable', status: 503 });
    for (const dependency of [prepare, findTask, removeTask, authorizeReplay]) {
      expect(dependency).not.toHaveBeenCalled();
    }
    expect(operations.activeOperations).toBe(0);
  });

  it('skips the release query when there is no writer token or no claimed writer', async () => {
    const withoutToken = recordingPool();
    const tokenless = new CanonicalTaskOperationRepository({ pool: withoutToken.pool, writerEnabled: true });
    tokenless.writerClaimed = true;
    await expect(tokenless.releaseWriter()).resolves.toBe(false);
    expect(withoutToken.query).not.toHaveBeenCalled();

    const unclaimed = recordingPool();
    const notClaimed = new CanonicalTaskOperationRepository({ pool: unclaimed.pool, writerToken: 'writer-token', writerEnabled: true });
    await expect(notClaimed.releaseWriter()).resolves.toBe(false);
    expect(unclaimed.query).not.toHaveBeenCalled();
  });
});

describe('CanonicalTaskReadiness: missing collaborator', () => {
  it('reports the missing repository on initialize and stays closed', async () => {
    const readiness = new CanonicalTaskReadiness({ manifestHash: 'manifest', schemaVersion: '1', sourceHead: 'head', logger: null });

    await expect(readiness.initialize()).resolves.toEqual({ ready: false, reason: 'coordination_repository_unavailable' });
    expect(readiness.ready).toBe(false);
    expect(readiness.reason).toBe('coordination_repository_unavailable');
    expect(readiness.evidence).toBeNull();
  });

  it('does not read readiness when no source head rebind guard is configured', async () => {
    const readReadiness = vi.fn();
    const rebindReadinessSourceHead = vi.fn();
    const operationRepository = { writerToken: 'writer-token', readReadiness, rebindReadinessSourceHead } as unknown as CanonicalTaskOperationRepository;
    const readiness = new CanonicalTaskReadiness({ operationRepository, sourceHead: 'head', logger: null });

    await expect(readiness.attemptSourceHeadRebind()).resolves.toBe(false);
    expect(readReadiness).not.toHaveBeenCalled();
    expect(rebindReadinessSourceHead).not.toHaveBeenCalled();
  });

  it('does not call the guard when the repository is missing', async () => {
    const sourceHeadRebindGuard = vi.fn(async () => ({ allowed: true }));
    const readiness = new CanonicalTaskReadiness({ sourceHeadRebindGuard, sourceHead: 'head', logger: null });

    await expect(readiness.attemptSourceHeadRebind()).resolves.toBe(false);
    expect(sourceHeadRebindGuard).not.toHaveBeenCalled();
  });
});
