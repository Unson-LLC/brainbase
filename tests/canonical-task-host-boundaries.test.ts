import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { CanonicalTaskOperationRepository } from '../src/canonical-task-operation-repository.js';
import { canonicalTaskVisibilityCondition } from '../src/canonical-task-postgres-repository.js';
import { CanonicalTaskReadiness } from '../src/canonical-task-readiness.js';
import { canonicalTaskIsVisible, type CanonicalTaskVisibilityScope } from '../src/canonical-task-service.js';
import { readCanonicalTaskSql } from '../src/canonical-task-sql.js';
import { createCanonicalTaskStoreConfig } from '../src/canonical-task-store-config.js';

const require = createRequire(import.meta.url);

describe('Canonical Task host boundaries', { timeout: 30_000 }, () => {
  it('publishes independent runtime and declaration entrypoints and both schema assets', async () => {
    const { exports } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    for (const name of ['service', 'operation-repository', 'postgres-repository', 'principal',
      'readiness', 'source-head-guard', 'store-config', 'sql']) {
      const subpath = `canonical-task-${name}`;
      const exported = execFileSync(process.execPath, [
        '--input-type=module', '-e',
        'console.log(Object.keys(await import(process.argv[1])).length)',
        `@unson/brainbase-mcp/${subpath}`,
      ], { encoding: 'utf8' });
      expect(Number(exported)).toBeGreaterThan(0);
      const declaration = new URL(`../${exports[`./${subpath}`].types}`, import.meta.url);
      await expect(readFile(declaration, 'utf8')).resolves.toContain('export');
    }
    for (const asset of ['store-schema', 'tenant-schema'] as const) {
      await expect(readFile(require.resolve(`@unson/brainbase-mcp/canonical-task-${asset}.sql`), 'utf8'))
        .resolves.toEqual(await readCanonicalTaskSql(asset));
    }
  });

  it('applies the task child schema twice alongside the public store schema', async () => {
    const db = new PGlite();
    try {
      await db.exec(await readCanonicalTaskSql('store-schema'));
      const tenantSchema = await readCanonicalTaskSql('tenant-schema');
      await db.exec(tenantSchema);
      await db.exec(tenantSchema);
      const { rows } = await db.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
      );
      expect(rows.map(({ tablename }) => tablename)).toEqual([
        'canonical_task_agent_delegations', 'canonical_task_agent_question_answers',
        'canonical_task_agent_questions', 'canonical_task_agent_refusal_receipts',
        'canonical_task_agent_run_bindings', 'canonical_task_external_approval_receipts',
        'canonical_task_outcome_reviews', 'canonical_task_outcome_submissions', 'canonical_tasks',
      ]);
    } finally {
      await db.close();
    }
  });

  it('matches SQL and service visibility for verified projects and unowned tasks', async () => {
    const db = new PGlite();
    const rows = [
      { project_codes: ['alpha'], assignee_person_id: null },
      { project_codes: ['alpha', 'beta'], assignee_person_id: 'me' },
      { project_codes: ['alpha', 'beta'], assignee_person_id: 'other' },
      { project_codes: ['beta'], assignee_person_id: 'me' },
      { project_codes: ['unknown'], assignee_person_id: 'me' },
      { project_codes: [], assignee_person_id: 'me' },
      { project_codes: null, assignee_person_id: 'me' },
    ];
    try {
      await db.exec('CREATE TABLE canonical_tasks (id integer, project_codes text[], assignee_person_id text)');
      for (const [id, row] of rows.entries()) {
        await db.query('INSERT INTO canonical_tasks VALUES ($1, $2, $3)', [id, row.project_codes, row.assignee_person_id]);
      }
      for (const [mode, expected] of [
        [{}, [0, 1, 2, 4, 5, 6]],
        [{ requireAllProjects: true }, [0, 1]],
        [{ strictProjectScope: true }, [0, 1, 2]],
      ] as const) {
        const scope: CanonicalTaskVisibilityScope = {
          grantedProjectCodes: ['alpha'], ownedProjectCodes: ['alpha', 'beta'], personIds: ['me'], ...mode,
        };
        const params: unknown[] = [];
        const condition = canonicalTaskVisibilityCondition(scope, (value) => `$${params.push(value)}`);
        const result = await db.query<{ id: number }>(`SELECT id FROM canonical_tasks WHERE ${condition} ORDER BY id`, params);
        expect(result.rows.map(({ id }) => id)).toEqual(expected);
        expect(rows.flatMap((row, id) => canonicalTaskIsVisible(row, scope) ? [id] : [])).toEqual(expected);
      }
    } finally {
      await db.close();
    }
  });

  it('checks shared readiness against the store identity and observes a later close', async () => {
    const db = new PGlite();
    try {
      await db.exec(await readCanonicalTaskSql('operation-schema'));
      await db.exec(`INSERT INTO canonical_task_readiness (ready, manifest_hash, schema_version)
                     VALUES (TRUE, 'manifest', '1')`);
      const pool = { query: db.query.bind(db) };
      const first = new CanonicalTaskOperationRepository({ pool, writerEnabled: true, writerMode: 'shared' });
      const second = new CanonicalTaskOperationRepository({ pool, writerEnabled: true, writerMode: 'shared' });
      expect(first.writerToken).not.toBe(second.writerToken);
      for (const operationRepository of [first, second]) {
        const readiness = new CanonicalTaskReadiness({ operationRepository, manifestHash: 'manifest', schemaVersion: '1' });
        await expect(readiness.initialize()).resolves.toMatchObject({ ready: true });
      }
      const readiness = new CanonicalTaskReadiness({ operationRepository: second, manifestHash: 'manifest', schemaVersion: '1' });
      await db.exec('UPDATE canonical_task_readiness SET ready = FALSE');
      await expect(readiness.assertMutationReady()).rejects.toMatchObject({ code: 'canonical_task_mutation_not_ready' });
    } finally {
      await db.close();
    }
  });

  it('waits for a peer operation and reclaims only a stale operation', async () => {
    const db = new PGlite();
    try {
      await db.exec(await readCanonicalTaskSql('operation-schema'));
      const client = { query: db.query.bind(db) };
      const pool = { ...client, connect: async () => client };
      const coordinator = new CanonicalTaskOperationRepository({
        pool, writerMode: 'shared', writerEnabled: true,
        operationReclaimAfterMs: 5_000, operationWaitTimeoutMs: 50,
      });
      await db.query(`INSERT INTO canonical_task_operations (scope, operation_key, fingerprint, state, writer_token)
                      VALUES ('test', 'key', 'same', 'running', 'peer')`);
      let recoveryCalls = 0;
      const request = {
        scope: 'test', operationKey: 'key', fingerprint: 'same',
        recover: async () => { recoveryCalls += 1; return { recovered: true, result: 'recovered' }; },
        run: async () => { throw new Error('Operation must be recovered'); },
      };
      await expect(coordinator.execute(request)).rejects.toMatchObject({ code: 'canonical_task_operation_timeout' });
      expect(recoveryCalls).toBe(0);
      await db.exec("UPDATE canonical_task_operations SET updated_at = NOW() - interval '10 seconds'");
      await expect(coordinator.execute(request)).resolves.toBe('recovered');
      expect(recoveryCalls).toBe(1);
      const { rows } = await db.query('SELECT state, writer_token FROM canonical_task_operations');
      expect(rows).toEqual([{ state: 'completed', writer_token: coordinator.writerToken }]);
    } finally {
      await db.close();
    }
  });

  it('validates host-supplied manifests and rejects identity overrides', () => {
    const options = {
      manifestPath: 'host-manifest.json',
      expectedIdentity: { owner: 'owner-1' },
      readManifest: (path: string) => {
        expect(path).toBe('host-manifest.json');
        return '{"owner":"owner-1","schema_version":"1"}';
      },
      forbiddenEnvOverrides: ['HOST_OWNER'],
    };
    expect(createCanonicalTaskStoreConfig({ ...options, env: {} }).schemaVersion).toBe('1');
    expect(() => createCanonicalTaskStoreConfig({ ...options, env: { HOST_OWNER: '' } })).toThrow(/overrides are forbidden/);
  });
});
