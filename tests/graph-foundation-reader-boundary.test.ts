import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createGraphFoundationReaders,
  GRAPH_FOUNDATION_LATEST_SQL,
  GRAPH_FOUNDATION_LIST_SQL,
  GRAPH_PHILOSOPHY_LIST_SQL,
  GRAPH_UNSCOPED_PHILOSOPHY_LIST_SQL,
  type GraphFoundationHistoryRow,
  type GraphFoundationQuery
} from '../src/graph-foundation-reader.js';
import { digestFoundationDefinition } from '../src/foundation-catalog.js';
import type { FoundationDefinition } from '../src/ontology-foundation.js';

// Boundary cases for Graph reads: queries that return nothing, and isolated
// current Graph rows that have no project row joined to them. Every query is an
// in-memory stub; no database or file system is touched.

const validFrom = '2026-01-01T00:00:00.000Z';
const projectScope = { type: 'project' as const, id: 'project-1' };

interface Call {
  readonly text: string;
  readonly values: readonly unknown[];
}

function definition(overrides: Partial<FoundationDefinition> = {}): FoundationDefinition {
  return {
    id: 'objective-1',
    type: 'objective',
    revision: '1',
    meaning: 'Keep the service useful to its operators',
    adoptionState: 'draft',
    authorizedUses: ['draft', 'judgment'],
    acl: { ownerId: 'alice', visibility: 'private', readerIds: [], writerIds: [] },
    storage: 'candidate',
    provenance: [{ sourceId: 'source-1', sourceKind: 'document', evidenceIds: [] }],
    scope: { subjectIds: ['project-1'], validFrom },
    beneficiaryIds: ['team-1'],
    desiredState: 'Operators can continue using the service',
    criteria: [],
    evaluationPeriod: { from: validFrom, until: '2026-12-31T00:00:00.000Z' },
    ...overrides
  } as FoundationDefinition;
}

function storageDigest(payload: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex')}`;
}

/** A history row whose current Graph row has no joined project (LEFT JOIN miss). */
function isolatedRow(foundation: FoundationDefinition = definition()): GraphFoundationHistoryRow {
  const payload = { foundation };
  return {
    entity_id: foundation.id,
    entity_type: foundation.type,
    revision: foundation.revision,
    payload,
    project_id: 'project-1',
    storage_digest: storageDigest(payload),
    storage_digest_valid: true,
    current_entity_id: foundation.id,
    current_entity_type: foundation.type,
    current_payload: { foundation },
    current_project_id: 'project-1',
    current_project_code: null,
    current_lifecycle_status: 'active',
    current_visible: true
  };
}

function recordingQuery(
  result: unknown,
  calls: Call[] = []
): GraphFoundationQuery {
  return (async (text: string, values: readonly unknown[]) => {
    calls.push({ text, values });
    return result;
  }) as GraphFoundationQuery;
}

function context(principal = 'alice') {
  return { principal, scope: { subjectIds: ['project-1', 'org-1'], validFrom } };
}

describe('graph foundation reader: empty results', () => {
  it('returns null from readLatest when the latest query yields no rows', async () => {
    const calls: Call[] = [];
    const { store } = createGraphFoundationReaders({
      context: context(),
      selectedProjectCode: 'project-1',
      query: recordingQuery({ rows: [] }, calls)
    });

    await expect(store.readLatest('objective', 'objective-1', context())).resolves.toBeNull();
    expect(calls).toEqual([{ text: GRAPH_FOUNDATION_LATEST_SQL, values: ['objective-1', 'objective'] }]);
  });

  it('returns an empty list for an empty pg result and for a bare empty array', async () => {
    for (const result of [{ rows: [] }, []]) {
      const calls: Call[] = [];
      const { store } = createGraphFoundationReaders({
        context: context(),
        selectedProjectCode: 'project-1',
        query: recordingQuery(result, calls)
      });

      await expect(store.list(undefined, context())).resolves.toEqual([]);
      expect(calls).toEqual([{ text: GRAPH_FOUNDATION_LIST_SQL, values: [null, 'project-1'] }]);
    }
  });

  it('passes null for both list filters when neither type nor project is selected', async () => {
    const calls: Call[] = [];
    const { store } = createGraphFoundationReaders({ context: context(), query: recordingQuery([], calls) });

    await expect(store.list(undefined, context())).resolves.toEqual([]);
    expect(calls[0]!.values).toEqual([null, null]);
  });

  it('returns empty philosophy lists for the selected project', async () => {
    const calls: Call[] = [];
    const { listPhilosophies, listUnscopedPhilosophies } = createGraphFoundationReaders({
      context: context(),
      selectedProjectCode: 'project-1',
      query: recordingQuery({ rows: [] }, calls)
    });

    await expect(listPhilosophies(context())).resolves.toEqual([]);
    await expect(listUnscopedPhilosophies(context())).resolves.toEqual([]);
    expect(calls).toEqual([
      { text: GRAPH_PHILOSOPHY_LIST_SQL, values: ['project-1'] },
      { text: GRAPH_UNSCOPED_PHILOSOPHY_LIST_SQL, values: ['project-1'] }
    ]);
  });

  it('reports a missing philosophy revision for both canonical and pinned reads', async () => {
    const { philosophyReader } = createGraphFoundationReaders({
      context: context(),
      query: recordingQuery({ rows: [] })
    });

    await expect(philosophyReader.readCanonical!({ id: 'philosophy-1', revision: '1', context: context() })).resolves.toEqual({
      status: 'missing',
      message: 'Philosophy revision was not found'
    });
    await expect(philosophyReader.read({
      reference: {
        kind: 'philosophy',
        id: 'philosophy-1',
        revision: '1',
        digest: `sha256:${'0'.repeat(64)}`,
        scope: projectScope,
        valid_from: validFrom
      },
      phase: 'historical_read',
      context: { principal: 'alice', scope: projectScope }
    })).resolves.toEqual({ status: 'missing', message: 'Philosophy revision was not found' });
  });

  it('refuses philosophy lists without a selected project before issuing any query', async () => {
    const calls: Call[] = [];
    const { listPhilosophies, listUnscopedPhilosophies } = createGraphFoundationReaders({
      context: context(),
      query: recordingQuery({ rows: [] }, calls)
    });

    await expect(listPhilosophies(context())).rejects.toMatchObject({ code: 'scope_violation' });
    await expect(listUnscopedPhilosophies(context())).rejects.toMatchObject({ code: 'scope_violation' });
    expect(calls).toEqual([]);
  });

  it('treats a result that is neither an array nor { rows: [] } as corrupt, not empty', async () => {
    const { store, listPhilosophies, listUnscopedPhilosophies } = createGraphFoundationReaders({
      context: context(),
      selectedProjectCode: 'project-1',
      query: recordingQuery({})
    });

    await expect(store.read({ id: 'objective-1', type: 'objective', revision: '1' }, context())).rejects.toMatchObject({
      code: 'corrupt_catalog',
      message: 'Graph foundation history query returned an invalid result'
    });
    await expect(store.readLatest('objective', 'objective-1', context())).rejects.toMatchObject({
      code: 'corrupt_catalog',
      message: 'Graph foundation latest query returned an invalid result'
    });
    await expect(store.list(undefined, context())).rejects.toMatchObject({
      code: 'corrupt_catalog',
      message: 'Graph foundation list query returned an invalid result'
    });
    await expect(listPhilosophies(context())).rejects.toMatchObject({
      code: 'corrupt_catalog',
      message: 'Graph philosophy list query returned an invalid result'
    });
    await expect(listUnscopedPhilosophies(context())).rejects.toMatchObject({
      code: 'corrupt_catalog',
      message: 'Graph unscoped philosophy list query returned an invalid result'
    });
  });

  it('skips unscoped philosophies that are superseded or have no statement, leaving an empty list', async () => {
    const rows = [
      { status: 'superseded by philosophy-9', statement: 'Old statement' },
      { status: 'active', statement: '   ' },
      { status: 'active' }
    ].map((payload, index) => ({
      current_entity_id: `philosophy-${index + 1}`,
      current_entity_type: 'philosophy',
      current_payload: payload,
      current_project_id: 'project-1',
      current_project_code: 'project-1',
      current_lifecycle_status: 'active',
      current_version: 1
    }));
    const { listUnscopedPhilosophies } = createGraphFoundationReaders({
      context: context(),
      selectedProjectCode: 'project-1',
      query: recordingQuery(rows)
    });

    await expect(listUnscopedPhilosophies(context())).resolves.toEqual([]);
  });
});

describe('graph foundation reader: isolated current rows without a project', () => {
  it('reads a pinned historical revision of an isolated row when no project is selected', async () => {
    const foundation = definition();
    const { store } = createGraphFoundationReaders({ context: context(), query: recordingQuery([isolatedRow(foundation)]) });

    await expect(store.read({ id: 'objective-1', type: 'objective', revision: '1' }, context())).resolves.toEqual({
      definition: foundation,
      digest: digestFoundationDefinition(foundation)
    });
  });

  it('rejects a pinned read of an isolated row once a project is selected', async () => {
    const { store } = createGraphFoundationReaders({
      context: context(),
      selectedProjectCode: 'project-1',
      query: recordingQuery([isolatedRow()])
    });

    await expect(store.read({ id: 'objective-1', type: 'objective', revision: '1' }, context())).rejects.toMatchObject({
      code: 'scope_violation'
    });
  });

  it('fails closed for latest reads and lists that return an isolated row', async () => {
    for (const selectedProjectCode of [undefined, 'project-1']) {
      const { store } = createGraphFoundationReaders({
        context: context(),
        ...(selectedProjectCode === undefined ? {} : { selectedProjectCode }),
        query: recordingQuery([isolatedRow()])
      });

      await expect(store.readLatest('objective', 'objective-1', context())).rejects.toMatchObject({
        code: 'corrupt_catalog',
        message: 'Current Graph project code is missing'
      });
      await expect(store.list('objective', context())).rejects.toMatchObject({
        code: 'corrupt_catalog',
        message: 'Current Graph project code is missing'
      });
    }
  });

  it('does not grant RLS visibility to an isolated project-visible row for a non-owner', async () => {
    const foundation = definition({
      acl: { ownerId: 'alice', visibility: 'project', readerIds: [], writerIds: [] }
    });
    const { store } = createGraphFoundationReaders({
      context: context('bob'),
      trustedRlsVisibility: true,
      query: recordingQuery([isolatedRow(foundation)])
    });

    await expect(store.read({ id: 'objective-1', type: 'objective', revision: '1' }, context('bob'))).rejects.toMatchObject({
      code: 'authorization_denied'
    });
  });

  it('rejects an isolated philosophy row in the selected-project philosophy list', async () => {
    const payload = {
      title: 'Prefer sustainable use',
      judgmentApplicability: { scope: projectScope, validFrom }
    };
    const row: GraphFoundationHistoryRow = {
      entity_id: 'philosophy-1',
      entity_type: 'philosophy',
      revision: '1',
      payload,
      project_id: 'project-1',
      storage_digest: storageDigest(payload),
      storage_digest_valid: true,
      current_entity_id: 'philosophy-1',
      current_entity_type: 'philosophy',
      current_payload: payload,
      current_project_id: 'project-1',
      current_project_code: null,
      current_lifecycle_status: 'active',
      current_visible: true
    };
    const { listPhilosophies } = createGraphFoundationReaders({
      context: context(),
      selectedProjectCode: 'project-1',
      query: recordingQuery([row])
    });

    await expect(listPhilosophies(context())).rejects.toMatchObject({ code: 'scope_violation' });
  });
});
