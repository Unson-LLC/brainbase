import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateFoundationGraphRetirement } from '../src/foundation-graph-write.js';

/**
 * Real PostgreSQL regression for retiring incomplete Foundation Drafts.
 *
 * With FOUNDATION_HISTORY_PG_TEST_ADMIN_URL (or the package CI's
 * CANONICAL_TASK_PG_TEST_ADMIN_URL) each scenario creates and drops a
 * disposable database.  Without a URL the PostgreSQL scenarios are skipped
 * unless CANONICAL_TASK_PG_TEST_REQUIRED=1 or FOUNDATION_HISTORY_PG_TEST_REQUIRED=1.
 */
const { Client } = pg;
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = resolve(repoRoot, 'contracts/foundation/graph-history.migrations.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
  migrations: Array<{ id: string; path: string; sha256: string; requires?: string[] }>;
};
const v1Sql = await readFile(resolve(repoRoot, 'contracts/foundation/graph-history.sql'), 'utf8');
const retiredDraftSql = await readFile(
  resolve(repoRoot, 'contracts/foundation/graph-history-retired-draft-candidate.sql'),
  'utf8'
);

const V1_ID = 'foundation-graph-history.v1';
const V1_SHA256 = '8da97266ffaac2a99e212d4212b32cd42150bfda33d0a8f6aaf1d88aacd0cae5';
const RETIRED_DRAFT_ID = 'foundation-graph-history.retired-draft-candidate.v1';

const adminUrl = process.env.FOUNDATION_HISTORY_PG_TEST_ADMIN_URL || process.env.CANONICAL_TASK_PG_TEST_ADMIN_URL;
const required = process.env.FOUNDATION_HISTORY_PG_TEST_REQUIRED === '1'
  || process.env.CANONICAL_TASK_PG_TEST_REQUIRED === '1';
if (adminUrl && !new Set(['localhost', '127.0.0.1', '::1']).has(new URL(adminUrl).hostname.toLowerCase())) {
  throw new Error('The Foundation history PostgreSQL test URL must point to localhost, 127.0.0.1, or ::1');
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const assertFunctionBody = (sql: string) => {
  const match = sql.match(/CREATE OR REPLACE FUNCTION public\.assert_graph_foundation_payload\([\s\S]*?\n\$assert_graph_foundation_payload\$;/u);
  if (!match) throw new Error('assert_graph_foundation_payload is missing');
  return match[0];
};

type FoundationType = 'objective' | 'variable' | 'model' | 'constraint';
const TYPES: readonly FoundationType[] = ['objective', 'variable', 'model', 'constraint'];
const PROJECT = 'project-a';
const OWNER = 'person-owner';

/** A Draft exactly as the canonical draft writer stores it, with no type-specific fields. */
const incompleteDraft = (type: FoundationType, id: string) => ({
  id,
  type,
  revision: '1',
  meaning: `${type} draft`,
  adoptionState: 'draft',
  authorizedUses: ['draft'],
  storage: 'candidate',
  provenance: [{ sourceId: 'source-1', sourceKind: 'candidate', evidenceIds: [] }],
  scope: { subjectIds: [PROJECT], validFrom: '2026-01-01T00:00:00.000Z' },
  acl: { ownerId: OWNER, visibility: 'project', readerIds: [], writerIds: [] },
  ...(type === 'model' ? { epistemicState: 'hypothesis' } : {}),
});

/** The retired row the OSS retirement contract produces for the current row. */
const retiredPayload = (definition: Record<string, unknown>) => {
  const result = validateFoundationGraphRetirement({
    context: { principal: OWNER, projectCode: PROJECT },
    row: { id: definition.id, type: definition.type, revision: definition.revision, projectCode: PROJECT, payload: { foundation: definition } },
    expected: { revision: definition.revision },
    retirement: { authorityRef: 'grant-1', retiredAt: '2026-12-12T00:00:00Z', reason: 'regression' },
  });
  expect(result.issues).toEqual([]);
  return result.normalized!.row.payload;
};

const SETUP_SQL = `
  CREATE TABLE public.graph_entities (
    id text PRIMARY KEY,
    entity_type text NOT NULL,
    project_id text,
    payload jsonb,
    role_min text,
    sensitivity text,
    lifecycle_status text,
    version integer NOT NULL DEFAULT 1
  );
  CREATE TABLE public.brainbase_schema_migrations (
    migration_id text PRIMARY KEY,
    schema_sha256 text NOT NULL,
    applied_at timestamptz NOT NULL,
    applied_by text NOT NULL
  );
`;

/** Host-style apply: SQL, ledger record and ledger readback in one transaction. */
const applyRecorded = async (client: pg.Client, id: string, sql: string) => {
  await client.query('BEGIN');
  try {
    await client.query(sql);
    await client.query(
      `INSERT INTO public.brainbase_schema_migrations (migration_id, schema_sha256, applied_at, applied_by)
       VALUES ($1, $2, now(), 'regression-test')
       ON CONFLICT (migration_id) DO UPDATE
       SET schema_sha256 = EXCLUDED.schema_sha256, applied_at = EXCLUDED.applied_at, applied_by = EXCLUDED.applied_by`,
      [id, sha256(sql)]
    );
    const { rows } = await client.query(
      'SELECT schema_sha256 FROM public.brainbase_schema_migrations WHERE migration_id = $1',
      [id]
    );
    expect(rows).toEqual([{ schema_sha256: sha256(sql) }]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
};

const insertRow = (client: pg.Client, id: string, type: string, payload: unknown) =>
  client.query(
    `INSERT INTO public.graph_entities
      (id, entity_type, project_id, payload, role_min, sensitivity, lifecycle_status, version)
     VALUES ($1, $2, $3, $4::jsonb, 'reader', 'normal', 'active', 1)`,
    [id, type, PROJECT, JSON.stringify(payload)]
  );

const updatePayload = (client: pg.Client, id: string, payload: unknown) =>
  client.query('UPDATE public.graph_entities SET payload = $2::jsonb, version = version + 1 WHERE id = $1', [
    id,
    JSON.stringify(payload),
  ]);

const fieldsInvalid = (type: string) => new RegExp(`GRAPH_FOUNDATION_HISTORY_${type.toUpperCase()}_FIELDS_INVALID`, 'u');

describe('Foundation history migration manifest', () => {
  it('pins v1 unchanged and records the additive retired-draft migration by SHA-256', () => {
    expect(manifest.migrations.map(({ id }) => id)).toEqual([V1_ID, RETIRED_DRAFT_ID]);
    expect(sha256(v1Sql)).toBe(V1_SHA256);
    for (const entry of manifest.migrations) {
      const text = entry.path.endsWith('graph-history.sql') ? v1Sql : retiredDraftSql;
      expect(entry.sha256).toBe(sha256(text));
    }
    expect(manifest.migrations[1]!.requires).toEqual([V1_ID]);
  });

  it('changes only the draft_candidate condition of assert_graph_foundation_payload', () => {
    const before = assertFunctionBody(v1Sql);
    const after = assertFunctionBody(retiredDraftSql);
    const condition = /\n {2}draft_candidate := foundation ->> 'adoptionState' [^\n]*\n/u;
    const comment = /\n {2}\/\*\n {3}\* Keep history capture aligned[\s\S]*?\*\/\n/u;
    expect(before.match(condition)?.[0]).toContain("= 'draft'");
    expect(after.match(condition)?.[0]).toContain("IN ('draft', 'retired')");
    const strip = (body: string) => body.replace(condition, '\n').replace(comment, '\n');
    expect(strip(after)).toBe(strip(before));
    expect(after).toContain("AND foundation ->> 'storage' = 'candidate'\n    AND (foundation -> 'authorizedUses') = '[\"draft\"]'::jsonb;");
    expect(retiredDraftSql).not.toMatch(/^\s*(BEGIN|COMMIT)\s*;/mu);
  });
});

if (required && !adminUrl) {
  describe('Required PostgreSQL test configuration', () => {
    it('requires a PostgreSQL admin URL', () => {
      throw new Error('PostgreSQL is required but no FOUNDATION_HISTORY_PG_TEST_ADMIN_URL or CANONICAL_TASK_PG_TEST_ADMIN_URL is set');
    });
  });
}

describe.skipIf(!adminUrl)('Foundation history retired Draft on PostgreSQL', () => {
  const TIMEOUT = 60_000;
  let admin: pg.Client | undefined;
  const databases: string[] = [];

  beforeAll(async () => {
    admin = new Client({ connectionString: adminUrl });
    await admin.connect();
  });

  afterAll(async () => {
    for (const name of databases) {
      await admin?.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    }
    await admin?.end();
  });

  const freshDatabase = async () => {
    const name = `foundation_history_it_${process.pid}_${randomBytes(6).toString('hex')}`;
    await admin!.query(`CREATE DATABASE "${name}"`);
    databases.push(name);
    const url = new URL(adminUrl!);
    url.pathname = `/${name}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    await client.query(SETUP_SQL);
    return client;
  };

  const seedDrafts = async (client: pg.Client) => {
    const drafts = new Map<FoundationType, Record<string, unknown>>();
    for (const type of TYPES) {
      const draft = incompleteDraft(type, `${type}-draft`);
      await insertRow(client, draft.id, type, { foundation: draft });
      drafts.set(type, draft);
    }
    return drafts;
  };

  const expectRetiredHistory = async (client: pg.Client) => {
    const { rows } = await client.query(
      `SELECT entity_id, revision, payload #>> '{foundation,adoptionState}' AS adoption_state
       FROM public.graph_foundation_revisions
       WHERE entity_id LIKE '%-draft'
       ORDER BY entity_id, revision::int`
    );
    expect(rows).toEqual(
      [...TYPES].sort().flatMap((type) => [
        { entity_id: `${type}-draft`, revision: '1', adoption_state: 'draft' },
        { entity_id: `${type}-draft`, revision: '2', adoption_state: 'retired' },
      ])
    );
  };

  /** Rows that must stay on the strict type-specific checks after the update. */
  const expectStrictBoundaries = async (client: pg.Client) => {
    for (const type of TYPES) {
      const draft = incompleteDraft(type, `${type}-strict`);
      const strictCases: Array<[string, Record<string, unknown>]> = [
        ['approved-ontology', { adoptionState: 'approved', storage: 'ontology', authorizedUses: ['judgment'] }],
        ['retired-ontology', { adoptionState: 'retired', storage: 'ontology', authorizedUses: ['draft'] }],
        ['retired-candidate-judgment', { adoptionState: 'retired', storage: 'candidate', authorizedUses: ['judgment'] }],
        ['retired-candidate-mixed', { adoptionState: 'retired', storage: 'candidate', authorizedUses: ['draft', 'judgment'] }],
        ['proposed-candidate', { adoptionState: 'proposed', storage: 'candidate', authorizedUses: ['draft'] }],
      ];
      for (const [label, overrides] of strictCases) {
        const id = `${type}-${label}`;
        await expect(insertRow(client, id, type, { foundation: { ...draft, id, ...overrides } }))
          .rejects.toMatchObject({ code: '23514', message: expect.stringMatching(fieldsInvalid(type)) });
      }
      // A retired candidate Draft still type-checks the fields it carries.
      const badField = { objective: { criteria: {} }, variable: { subject: [] }, model: { inputVariableRefs: {} }, constraint: { condition: [] } }[type];
      const id = `${type}-retired-bad-field`;
      await expect(insertRow(client, id, type, { foundation: { ...draft, id, adoptionState: 'retired', ...badField } }))
        .rejects.toMatchObject({ code: '23514', message: expect.stringMatching(fieldsInvalid(type)) });
    }

    // Retiring an approved ontology row keeps storage='ontology' and stays strict.
    const approved = {
      ...incompleteDraft('constraint', 'constraint-approved'),
      adoptionState: 'approved',
      storage: 'ontology',
      authorizedUses: ['draft', 'judgment'],
      condition: 'condition',
      appliesTo: [],
      exceptions: [],
      adoptionBasis: [],
    };
    await insertRow(client, approved.id, 'constraint', { foundation: approved });
    const retired = retiredPayload(approved);
    expect(retired.foundation).toMatchObject({ adoptionState: 'retired', storage: 'ontology', authorizedUses: ['draft'] });
    await updatePayload(client, approved.id, retired);
    const { condition: _dropped, ...withoutCondition } = retired.foundation as unknown as Record<string, unknown>;
    await expect(updatePayload(client, approved.id, {
      ...retired,
      foundation: { ...withoutCondition, revision: '3' },
    })).rejects.toMatchObject({ code: '23514', message: expect.stringMatching(fieldsInvalid('constraint')) });
  };

  it('reproduces the v1 rejection, then retires every type after updating an applied v1', { timeout: TIMEOUT }, async () => {
    const client = await freshDatabase();
    try {
      await applyRecorded(client, V1_ID, v1Sql);
      const drafts = await seedDrafts(client);

      for (const type of TYPES) {
        await expect(updatePayload(client, `${type}-draft`, retiredPayload(drafts.get(type)!)))
          .rejects.toMatchObject({ code: '23514', message: expect.stringMatching(fieldsInvalid(type)) });
      }

      await applyRecorded(client, RETIRED_DRAFT_ID, retiredDraftSql);
      const ledger = await client.query(
        'SELECT migration_id, schema_sha256 FROM public.brainbase_schema_migrations ORDER BY migration_id'
      );
      expect(ledger.rows).toEqual([
        { migration_id: RETIRED_DRAFT_ID, schema_sha256: sha256(retiredDraftSql) },
        { migration_id: V1_ID, schema_sha256: V1_SHA256 },
      ]);

      for (const type of TYPES) {
        await updatePayload(client, `${type}-draft`, retiredPayload(drafts.get(type)!));
      }
      await expectRetiredHistory(client);
      await expectStrictBoundaries(client);
    } finally {
      await client.end();
    }
  });

  it('applies v1 and the follow-up to a new database and re-runs both idempotently', { timeout: TIMEOUT }, async () => {
    const client = await freshDatabase();
    try {
      await applyRecorded(client, V1_ID, v1Sql);
      await applyRecorded(client, RETIRED_DRAFT_ID, retiredDraftSql);
      const drafts = await seedDrafts(client);

      // Re-run in manifest order, then the follow-up alone.
      await applyRecorded(client, V1_ID, v1Sql);
      await applyRecorded(client, RETIRED_DRAFT_ID, retiredDraftSql);
      await applyRecorded(client, RETIRED_DRAFT_ID, retiredDraftSql);

      for (const type of TYPES) {
        await updatePayload(client, `${type}-draft`, retiredPayload(drafts.get(type)!));
      }
      await expectRetiredHistory(client);
      await expectStrictBoundaries(client);

      const ledger = await client.query('SELECT count(*)::int AS count FROM public.brainbase_schema_migrations');
      expect(ledger.rows).toEqual([{ count: 2 }]);
    } finally {
      await client.end();
    }
  });

  it('refuses the follow-up before v1 is applied', { timeout: TIMEOUT }, async () => {
    const client = await freshDatabase();
    try {
      await expect(applyRecorded(client, RETIRED_DRAFT_ID, retiredDraftSql))
        .rejects.toThrow(/GRAPH_FOUNDATION_HISTORY_RETIRED_DRAFT_REQUIRES_V1/u);
      const ledger = await client.query('SELECT count(*)::int AS count FROM public.brainbase_schema_migrations');
      expect(ledger.rows).toEqual([{ count: 0 }]);
    } finally {
      await client.end();
    }
  });
});
