import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalEdgeId } from '../src/canonical-graph.js';
import { diagnoseGraph } from '../src/graph-diagnosis.js';
import type { CoreRelation } from '../src/types.js';

const ontology = { id: 'brainbase-personal-os', version: '1', releaseDigest: 'fixture' };
const person = { id: 'p1', type: 'person', name: 'Alex' };
const org = { id: 'o1', type: 'org', name: 'Example' };
const tuple = { fromId: person.id, relation: 'member_of', toId: org.id } as const;
const edge = { ...tuple, id: canonicalEdgeId(tuple) };
const start = '2026-01-01T00:00:00.000Z';
const end = '2026-01-02T00:00:00.000Z';

async function diagnose(edges: unknown[], asOf = start, entities = [person, org]) {
  const dir = await mkdtemp(join(tmpdir(), 'graph-diagnosis-'));
  try {
    await writeFile(join(dir, 'graph.json'), JSON.stringify({ version: 2, ontology, entities, edges }));
    return await diagnoseGraph(dir, asOf);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('diagnoseGraph', () => {
  it('reports a healthy v2 graph with one active edge and no issues', async () => {
    expect(await diagnose([edge])).toEqual({
      status: 'healthy', schemaVersion: 2, ontology, asOf: start, migrationRequired: false,
      counts: {
        entities: 2, edges: 1, activeEdges: 1, danglingEdges: 0, invalidEdges: 0,
        duplicateEdges: 0, duplicateEntities: 0, unresolvedRecords: 0, projections: 0
      },
      issues: []
    });
  });

  it.each(['unknown_relation', 'participates_in'])('rejects %s between a person and an org', async (relation) => {
    // Keep the ID consistent even for a relation outside the registry.
    const candidate = { ...tuple, relation: relation as CoreRelation };
    const id = canonicalEdgeId(candidate);
    expect(await diagnose([{ ...candidate, id }])).toMatchObject({
      status: 'invalid',
      counts: { invalidEdges: 1, activeEdges: 0, danglingEdges: 0, duplicateEdges: 0 },
      issues: [{ class: 'invalid', recordId: id }]
    });
  });

  describe.each(['edge', 'source', 'target'])('%s validity', (subject) => {
    it.each([
      ['2025-12-31T23:59:59.999Z', 0],
      [start, 1],
      ['2026-01-01T23:59:59.999Z', 1],
      [end, 0]
    ] as const)('at %s counts %i active edges', async (asOf, activeEdges) => {
      const interval = { validFrom: start, validTo: end };
      const boundedEdge = subject === 'edge' ? { ...edge, ...interval } : edge;
      const source = subject === 'source' ? { ...person, ...interval } : person;
      const target = subject === 'target' ? { ...org, ...interval } : org;
      expect(await diagnose([boundedEdge], asOf, [source, target])).toMatchObject({
        status: 'healthy', asOf, counts: { edges: 1, activeEdges, invalidEdges: 0 }, issues: []
      });
    });
  });

  it('reports a repeated edge once and counts only its first occurrence as active', async () => {
    expect(await diagnose([edge, edge])).toMatchObject({
      status: 'invalid',
      counts: { edges: 2, duplicateEdges: 1, invalidEdges: 0, activeEdges: 1 },
      issues: [{ class: 'duplicate', recordId: edge.id }]
    });
  });

  it.each([
    ['tuple', { ...edge, id: 'different-id' }],
    ['ID', { ...edge, fromId: 'p2' }]
  ] as const)('detects a duplicate %s even when the other key differs', async (_, second) => {
    const other = { ...person, id: 'p2', name: 'Sam' };
    const result = await diagnose([edge, second], start, [person, org, other]);
    // Changing just one key also breaks the stable ID contract.
    expect(result.status).toBe('invalid');
    expect(result.counts).toMatchObject({ edges: 2, duplicateEdges: 1, invalidEdges: 1, activeEdges: 1 });
    expect(result.issues).toHaveLength(2);
    for (const issueClass of ['duplicate', 'invalid']) {
      expect(result.issues).toContainEqual(expect.objectContaining({ class: issueClass, recordId: second.id }));
    }
  });
});
