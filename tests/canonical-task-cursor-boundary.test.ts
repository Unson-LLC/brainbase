import { describe, expect, it } from 'vitest';
import { decodeCanonicalTaskCursor, encodeCanonicalTaskCursor } from '../src/canonical-task-cursor.js';
import { CanonicalTaskPostgresRepository } from '../src/canonical-task-postgres.js';

describe('Canonical Task list cursors', () => {
  it('round-trips an explicit zero offset at the start of the list', () => {
    const cursor = encodeCanonicalTaskCursor(0);
    expect(cursor).toBeTruthy();
    expect(decodeCanonicalTaskCursor(cursor)).toBe(0);
  });

  it('returns each task once across a page boundary at the same creation time', async () => {
    const created_at = '2026-07-28T00:00:00.000Z';
    const rows = [1, 2].map((n) => ({
      id: `00000000-0000-4000-8000-00000000000${n}`,
      created_at,
      record_kind: 'work',
      status: 'pending',
      priority: 'medium',
    }));
    const repo = new CanonicalTaskPostgresRepository({
      schemaVersion: '1.0.0',
      idSecret: 'test-secret',
      pool: {
        async query(sql, values = []) {
          if (sql.includes('COUNT(*)')) return { rows: [{ count: rows.length }] };
          expect(sql).toMatch(/ORDER BY created_at ASC, id ASC\s+LIMIT \$1 OFFSET \$2/);
          const [limit, offset] = values.map(Number);
          return { rows: rows.slice(offset, offset + limit) };
        },
      },
    });

    const first = await repo.list({ limit: 1 });
    expect(first.items).toMatchObject([{ id: repo.encodeTaskId(rows[0]), created_at }]);
    expect(decodeCanonicalTaskCursor(first.nextCursor)).toBe(1);

    const second = await repo.list({ limit: 1, cursor: first.nextCursor });
    expect(second.items).toMatchObject([{ id: repo.encodeTaskId(rows[1]), created_at }]);
    expect(second.nextCursor).toBeNull();
  });
});
