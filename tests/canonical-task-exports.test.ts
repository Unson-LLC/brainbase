import { describe, expect, it } from 'vitest';
import { decodeCanonicalTaskCursor, encodeCanonicalTaskCursor } from '../src/canonical-task-cursor.js';
import { CanonicalTaskOperationRepository } from '../src/canonical-task-operation-repository.js';
import * as operations from '../src/canonical-task-operations.js';
import { CanonicalTaskPostgresRepository } from '../src/canonical-task-postgres-repository.js';
import * as postgres from '../src/canonical-task-postgres.js';
import { CanonicalTaskReadiness, CanonicalTaskReadinessError } from '../src/canonical-task-readiness.js';
import { createCanonicalTaskSourceHeadGuard } from '../src/canonical-task-source-head-guard.js';
import { readCanonicalTaskSql, type CanonicalTaskSqlAsset } from '../src/canonical-task-sql.js';
import { CanonicalTaskUnavailableRepository } from '../src/canonical-task-unavailable-repository.js';

describe('Canonical Task package entrypoints', () => {
  it('shares the same implementations with existing callers', () => {
    expect(decodeCanonicalTaskCursor).toBe(postgres.decodeCanonicalTaskCursor);
    expect(decodeCanonicalTaskCursor(encodeCanonicalTaskCursor(25))).toBe(25);
    expect(CanonicalTaskPostgresRepository).toBe(postgres.CanonicalTaskPostgresRepository);
    expect(CanonicalTaskUnavailableRepository).toBe(postgres.CanonicalTaskUnavailableRepository);
    expect(CanonicalTaskOperationRepository).toBe(operations.CanonicalTaskOperationRepository);
    expect(CanonicalTaskReadiness).toBe(operations.CanonicalTaskReadiness);
    expect(CanonicalTaskReadinessError).toBe(operations.CanonicalTaskReadinessError);
    expect(createCanonicalTaskSourceHeadGuard).toBe(operations.createCanonicalTaskSourceHeadGuard);
  });

  it.each([
    ['store-schema', 'CREATE TABLE IF NOT EXISTS canonical_tasks'],
    ['operation-schema', 'CREATE TABLE IF NOT EXISTS canonical_task_operations'],
    ['search-indexes', 'CREATE INDEX CONCURRENTLY IF NOT EXISTS canonical_tasks_title_trgm_idx'],
  ] as const)('reads the %s asset', async (asset, sql) => {
    await expect(readCanonicalTaskSql(asset)).resolves.toContain(sql);
  });

  it('rejects unknown assets', async () => {
    await expect(readCanonicalTaskSql('unknown' as CanonicalTaskSqlAsset)).rejects.toThrow(RangeError);
  });
});
