import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  canonicalTaskIsVisible,
  canonicalTaskVisibilityCondition,
  type CanonicalTaskVisibilityScope,
} from '../src/canonical-task-visibility.js';

type Row = {
  id: string;
  project_codes?: readonly string[] | null;
  assignee_person_id?: string | null;
  archived?: boolean;
  visibility?: 'public' | 'private';
};

// Synthetic tasks. `archived` and `visibility` are not part of the visibility
// contract; they are included to pin that the judgment ignores them.
const rows: Row[] = [
  { id: 'granted', project_codes: ['alpha'], assignee_person_id: 'other' },
  { id: 'granted-archived', project_codes: ['alpha'], assignee_person_id: 'other', archived: true },
  { id: 'granted-private', project_codes: ['alpha'], assignee_person_id: 'other', visibility: 'private' },
  { id: 'owned-other', project_codes: ['beta'], assignee_person_id: 'other' },
  { id: 'owned-mine', project_codes: ['beta'], assignee_person_id: 'me' },
  { id: 'owned-mine-private', project_codes: ['beta'], assignee_person_id: 'me', visibility: 'private' },
  { id: 'mixed-mine', project_codes: ['alpha', 'beta'], assignee_person_id: 'me' },
  { id: 'mixed-other', project_codes: ['alpha', 'beta'], assignee_person_id: 'other' },
  { id: 'unowned-mine', project_codes: ['unknown'], assignee_person_id: 'me' },
  { id: 'unowned-mine-archived', project_codes: ['unknown'], assignee_person_id: 'me', archived: true },
  { id: 'unowned-other', project_codes: ['unknown'], assignee_person_id: 'other' },
  { id: 'empty-codes-mine', project_codes: [], assignee_person_id: 'me' },
  { id: 'null-codes-mine', project_codes: null, assignee_person_id: 'me' },
  { id: 'missing-codes-mine', assignee_person_id: 'me' },
  { id: 'unowned-empty-assignee', project_codes: ['unknown'], assignee_person_id: '' },
  { id: 'unowned-null-assignee', project_codes: ['unknown'], assignee_person_id: null },
  { id: 'unowned-missing-assignee', project_codes: ['unknown'] },
  { id: 'missing-everything' },
];

const base: CanonicalTaskVisibilityScope = {
  grantedProjectCodes: ['alpha'],
  ownedProjectCodes: ['alpha', 'beta'],
  personIds: ['me'],
};

const functionScopes: Array<[string, CanonicalTaskVisibilityScope, string[]]> = [
  ['default', base, [
    'granted', 'granted-archived', 'granted-private', 'mixed-mine', 'mixed-other',
    'unowned-mine', 'unowned-mine-archived', 'empty-codes-mine', 'null-codes-mine', 'missing-codes-mine',
  ]],
  ['strictProjectScope', { ...base, strictProjectScope: true }, [
    'granted', 'granted-archived', 'granted-private', 'mixed-mine', 'mixed-other',
  ]],
  ['requireAllProjects', { ...base, requireAllProjects: true }, [
    'granted', 'granted-archived', 'granted-private', 'mixed-mine',
  ]],
];

const sqlScopes: Array<[string, CanonicalTaskVisibilityScope]> = [
  ...functionScopes.map(([name, scope]) => [name, scope] as [string, CanonicalTaskVisibilityScope]),
  ['both flags', { ...base, strictProjectScope: true, requireAllProjects: true }],
  ['empty string person id', { ...base, personIds: [''] }],
  ['empty grants', { ...base, grantedProjectCodes: [] }],
  ['empty person ids', { ...base, personIds: [] }],
  ['all sets empty', { grantedProjectCodes: [], ownedProjectCodes: [], personIds: [] }],
];

function visibleInMemory(scope: CanonicalTaskVisibilityScope) {
  return rows.filter((row) => canonicalTaskIsVisible(row, scope)).map((row) => row.id);
}

describe('canonicalTaskIsVisible fields and markers', () => {
  it.each(functionScopes)('%s scope keeps the expected tasks', (_name, scope, expected) => {
    expect(visibleInMemory(scope)).toEqual(expected);
  });

  it('ignores archived and private markers on otherwise identical tasks', () => {
    for (const [, scope] of functionScopes) {
      for (const marker of [{ archived: true }, { archived: false }, { visibility: 'private' as const }, { visibility: 'public' as const }]) {
        for (const row of rows) {
          expect(canonicalTaskIsVisible({ ...row, ...marker }, scope)).toBe(canonicalTaskIsVisible(row, scope));
        }
      }
    }
  });

  it('treats missing, null and empty project codes the same way', () => {
    for (const [, scope] of functionScopes) {
      const results = [undefined, null, []].map((project_codes) =>
        canonicalTaskIsVisible({ project_codes, assignee_person_id: 'me' }, scope));
      expect(new Set(results).size).toBe(1);
    }
  });

  it('treats missing, null and empty assignee ids as having no assignee', () => {
    for (const [, scope] of functionScopes) {
      for (const assignee_person_id of [undefined, null, '']) {
        expect(canonicalTaskIsVisible({ project_codes: ['unknown'], assignee_person_id }, scope)).toBe(false);
        expect(canonicalTaskIsVisible({ project_codes: ['alpha'], assignee_person_id }, scope)).toBe(true);
      }
      expect(canonicalTaskIsVisible({}, scope)).toBe(false);
    }
  });
});

describe('canonicalTaskVisibilityCondition fields and markers', () => {
  function build(scope: CanonicalTaskVisibilityScope) {
    const params: unknown[] = [];
    const sql = canonicalTaskVisibilityCondition(scope, (value) => `$${params.push(value)}`);
    return { sql, params };
  }

  it('binds only the granted codes for strictProjectScope alone', () => {
    const { sql, params } = build({ ...base, strictProjectScope: true });
    expect(params).toEqual([['alpha']]);
    expect(sql).toBe('(canonical_tasks.project_codes && $1::text[])');
  });

  it('binds granted codes and person ids, but not owned codes, for requireAllProjects', () => {
    for (const strictProjectScope of [false, true]) {
      const { sql, params } = build({ ...base, requireAllProjects: true, strictProjectScope });
      expect(params).toEqual([['alpha'], ['me']]);
      expect(sql).toContain('<@ $1::text[]');
      expect(sql).not.toContain('$3');
    }
  });

  it('binds granted codes, person ids and owned codes in order for the default scope', () => {
    const { sql, params } = build(base);
    expect(params).toEqual([['alpha'], ['me'], ['alpha', 'beta']]);
    expect(sql).toContain("canonical_tasks.assignee_person_id <> ''");
    expect(sql).toContain('COALESCE(canonical_tasks.project_codes && $3::text[], FALSE)');
  });

  it('passes the scope arrays to the binder without copying or filtering', () => {
    const scope = { grantedProjectCodes: [], ownedProjectCodes: [], personIds: [] };
    expect(build(scope).params).toEqual([[], [], []]);
  });
});

describe('canonicalTaskVisibilityCondition matches canonicalTaskIsVisible in PGlite', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec('CREATE TABLE canonical_tasks (id text, project_codes text[], assignee_person_id text)');
    for (const row of rows) {
      await db.query('INSERT INTO canonical_tasks VALUES ($1, $2, $3)', [
        row.id, row.project_codes ?? null, row.assignee_person_id ?? null,
      ]);
    }
  });

  afterAll(async () => {
    await db.close();
  });

  it.each(sqlScopes)('%s scope', async (_name, scope) => {
    const params: unknown[] = [];
    const condition = canonicalTaskVisibilityCondition(scope, (value) => `$${params.push(value)}`);
    const result = await db.query<{ id: string }>(`SELECT id FROM canonical_tasks WHERE ${condition}`, params);
    const order = rows.map((row) => row.id);
    const ids = result.rows.map(({ id }) => id).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    expect(ids).toEqual(visibleInMemory(scope));
  });
});
