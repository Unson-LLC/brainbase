import { describe, it, expect } from 'vitest';
import { applyCanonicalWrites, buildCanonicalEdge } from '../src/canonical-edge-builder.js';
import { canonicalEdgeId } from '../src/canonical-graph.js';
import type { GraphFileV2 } from '../src/types.js';

const participation = (toId: string) => ({
  fromId: 'person-a',
  relation: 'participates_in' as const,
  toId
});

function graph(): GraphFileV2 {
  return {
    version: 2,
    ontology: { id: 'brainbase-personal-os', version: '1.0.0', releaseDigest: 'sha256:test' },
    entities: [
      { id: 'person-a', type: 'person', name: 'Alex' },
      { id: 'project-a', type: 'project', name: 'Project A' },
      { id: 'project-b', type: 'project', name: 'Project B' }
    ],
    edges: [buildCanonicalEdge(participation('project-a'))]
  };
}

describe('buildCanonicalEdge', () => {
  it('adds the canonical ID without changing the input or including metadata in the ID', () => {
    const tuple = participation('project-a');
    const input = {
      ...tuple,
      role: 'reviewer',
      provenance: { sourceKind: 'import' as const, sourceId: 'record-a' }
    };
    const before = structuredClone(input);
    const id = canonicalEdgeId(tuple);

    expect(buildCanonicalEdge(tuple)).toStrictEqual({ ...tuple, id });
    expect(buildCanonicalEdge(input)).toStrictEqual({ ...before, id });
    expect(input).toStrictEqual(before);
  });
});

describe('applyCanonicalWrites batch boundaries', () => {
  it('keeps the first position and last value for both existing and newly added IDs', () => {
    const original = graph();
    const a = participation('project-a');
    const b = participation('project-b');
    const writes = {
      entities: [],
      edges: [
        buildCanonicalEdge({ ...b, context: 'Initial' }),
        buildCanonicalEdge({ ...a, role: 'reviewer' }),
        buildCanonicalEdge({ ...b, role: 'editor' }),
        buildCanonicalEdge({ ...a, context: 'Revised' })
      ]
    };
    const before = structuredClone({ original, writes });

    const result = applyCanonicalWrites(original, writes);

    expect(result.edges).toStrictEqual([before.writes.edges[3], before.writes.edges[2]]);
    expect({ original, writes }).toStrictEqual(before);
  });

  it('returns equal content in fresh arrays for an empty batch', () => {
    const original = graph();
    const before = structuredClone(original);

    const result = applyCanonicalWrites(original, { entities: [], edges: [] });

    expect(result).toStrictEqual(before);
    expect(result.entities).not.toBe(original.entities);
    expect(result.edges).not.toBe(original.edges);
    expect(original).toStrictEqual(before);
  });

  it('rejects a missing endpoint without applying earlier updates to the input', () => {
    const original = graph();
    const before = structuredClone(original);
    const writes = {
      entities: [{ id: 'person-a', type: 'person' as const, name: 'Updated' }],
      edges: [
        buildCanonicalEdge(participation('project-b')),
        buildCanonicalEdge(participation('missing'))
      ]
    };

    expect(() => applyCanonicalWrites(original, writes)).toThrow(/GRAPH-EDGE-ENDPOINT-EXISTS/);
    expect(original).toStrictEqual(before);
  });
});
