import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalEdgeId } from '../src/canonical-graph.js';
import { diagnoseGraph } from '../src/graph-diagnosis.js';

const asOf = '2026-08-17T00:00:00.000Z';
const ontology = { id: 'brainbase-personal-os', version: '1.0.0', releaseDigest: 'sha256:test' };

const entities = [
  { id: 'person-alice', type: 'person', name: 'Alice' },
  { id: 'org-acme', type: 'org', name: 'Acme' },
  { id: 'project-apollo', type: 'project', name: 'Apollo' }
];

function edge(fromId: string, relation: string, toId: string, extra: Record<string, unknown> = {}) {
  return { id: canonicalEdgeId({ fromId, relation: relation as never, toId }), fromId, relation, toId, ...extra };
}

describe('diagnoseGraph', () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'graph-diagnosis-'));
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  async function writeGraph(graph: unknown): Promise<void> {
    await writeFile(join(dataDir, 'graph.json'), typeof graph === 'string' ? graph : JSON.stringify(graph), 'utf8');
  }

  it('reports unavailable when graph.json is missing', async () => {
    const diagnosis = await diagnoseGraph(dataDir, asOf);

    expect(diagnosis.status).toBe('unavailable');
    expect(diagnosis.issues.map((issue) => issue.class)).toContain('unavailable');
  });

  it('reports invalid when graph.json is not valid JSON', async () => {
    await writeGraph('{ "version": 2,');

    const diagnosis = await diagnoseGraph(dataDir, asOf);

    expect(diagnosis.status).toBe('invalid');
    expect(diagnosis.issues.map((issue) => issue.class)).toContain('invalid');
  });

  it('requires migration for a version 1 graph', async () => {
    await writeGraph({ version: 1, entities: [{ id: 'person-alice', type: 'person', name: 'Alice' }] });

    const diagnosis = await diagnoseGraph(dataDir, asOf);

    expect(diagnosis.status).toBe('migration_required');
    expect(diagnosis.migrationRequired).toBe(true);
    expect(diagnosis.schemaVersion).toBe(1);
    expect(diagnosis.issues.map((issue) => issue.class)).toContain('migration');
  });

  it('reports a valid Graph v2 as healthy with matching counts', async () => {
    await writeGraph({
      version: 2,
      ontology,
      entities,
      edges: [edge('person-alice', 'member_of', 'org-acme'), edge('project-apollo', 'owned_by', 'org-acme')]
    });

    const diagnosis = await diagnoseGraph(dataDir, asOf);

    expect(diagnosis.status).toBe('healthy');
    expect(diagnosis.migrationRequired).toBe(false);
    expect(diagnosis.counts).toMatchObject({ entities: 3, edges: 2, activeEdges: 2 });
    expect(diagnosis.issues).toEqual([]);
  });

  it('counts duplicate entities, duplicate edges, dangling edges, and invalid edges', async () => {
    const memberOf = edge('person-alice', 'member_of', 'org-acme');
    await writeGraph({
      version: 2,
      ontology,
      entities: [...entities, { id: 'person-alice', type: 'person', name: 'Alice Duplicate' }],
      edges: [
        memberOf,
        { ...memberOf },
        edge('person-alice', 'participates_in', 'project-missing'),
        edge('person-alice', 'unknown_relation', 'project-apollo'),
        { ...edge('project-apollo', 'owned_by', 'org-acme'), id: 'edge-not-canonical' }
      ]
    });

    const diagnosis = await diagnoseGraph(dataDir, asOf);

    expect(diagnosis.status).toBe('invalid');
    expect(diagnosis.counts).toMatchObject({
      entities: 4,
      edges: 5,
      activeEdges: 1,
      duplicateEntities: 1,
      duplicateEdges: 1,
      danglingEdges: 1,
      invalidEdges: 2
    });
    const classes = diagnosis.issues.map((issue) => issue.class);
    expect(classes).toEqual(expect.arrayContaining(['duplicate', 'dangling', 'invalid']));
    expect(diagnosis.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ class: 'duplicate', recordId: memberOf.id }),
      expect.objectContaining({ class: 'dangling', recordId: canonicalEdgeId({ fromId: 'person-alice', relation: 'participates_in', toId: 'project-missing' }) }),
      expect.objectContaining({ class: 'invalid', recordId: 'edge-not-canonical' })
    ]));
  });

  it('excludes edges outside their validity interval from activeEdges', async () => {
    await writeGraph({
      version: 2,
      ontology,
      entities,
      edges: [
        edge('person-alice', 'member_of', 'org-acme', { validFrom: '2026-01-01T00:00:00Z', validTo: '2026-12-31T00:00:00Z' }),
        edge('person-alice', 'participates_in', 'project-apollo', { validFrom: '2025-01-01T00:00:00Z', validTo: '2026-01-01T00:00:00Z' }),
        edge('project-apollo', 'owned_by', 'org-acme', { validFrom: '2027-01-01T00:00:00Z' })
      ]
    });

    const diagnosis = await diagnoseGraph(dataDir, asOf);

    expect(diagnosis.status).toBe('healthy');
    expect(diagnosis.counts).toMatchObject({ edges: 3, activeEdges: 1, invalidEdges: 0 });
    expect(diagnosis.issues).toEqual([]);
  });
});
