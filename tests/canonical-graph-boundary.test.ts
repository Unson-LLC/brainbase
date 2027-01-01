import { describe, it, expect } from 'vitest';
import { canonicalEdgeId, isActiveAt, validateCanonicalGraph } from '../src/canonical-graph.js';
import type { GraphFileV2 } from '../src/types.js';

const membership = { fromId: 'alice', relation: 'member_of', toId: 'acme' } as const;

describe('canonicalEdgeId', () => {
  it('keeps the same ID across calls and property orders', () => {
    const expected = 'edge-3dd4d88e4e7cb6df8a3b24bf';
    expect(canonicalEdgeId(membership)).toBe(expected);
    expect(canonicalEdgeId({ toId: 'acme', relation: 'member_of', fromId: 'alice' })).toBe(expected);
  });

  it('distinguishes tuples that would collide when joined with a colon', () => {
    const left = { ...membership, fromId: 'alice:member_of:bob' };
    const right = { ...membership, toId: 'bob:member_of:acme' };
    expect(canonicalEdgeId(left)).not.toBe(canonicalEdgeId(right));
  });
});

function graph(): GraphFileV2 {
  return {
    version: 2,
    ontology: { id: 'brainbase-personal-os', version: '1', releaseDigest: 'test' },
    entities: [
      { id: 'alice', type: 'person', name: 'Alice' },
      { id: 'acme', type: 'org', name: 'Acme' }
    ],
    edges: [{ ...membership, id: canonicalEdgeId(membership) }]
  };
}

describe('validateCanonicalGraph', () => {
  it('accepts a membership with both endpoints present', () => {
    expect(() => validateCanonicalGraph(graph())).not.toThrow();
  });

  it.each(['alice', 'acme'])('rejects a missing endpoint %s', (id) => {
    const value = graph();
    value.entities = value.entities.filter(entity => entity.id !== id);
    expect(() => validateCanonicalGraph(value)).toThrow('GRAPH-EDGE-ENDPOINT-EXISTS');
  });

  it('rejects duplicate entity IDs', () => {
    const value = graph();
    value.entities.push({ id: 'alice', type: 'person', name: 'Another Alice' });
    expect(() => validateCanonicalGraph(value)).toThrow('GRAPH-ENTITY-ID-UNIQUE');
  });

  it('rejects an edge ID reused for a different tuple', () => {
    const value = graph();
    value.entities.push({ id: 'bob', type: 'person', name: 'Bob' });
    value.edges.push({ ...membership, fromId: 'bob', id: canonicalEdgeId(membership) });
    expect(() => validateCanonicalGraph(value)).toThrow('GRAPH-EDGE-ID-UNIQUE');
  });

  it('rejects a repeated tuple even with a different ID', () => {
    const value = graph();
    value.edges.push({ ...membership, id: 'another-id' });
    expect(() => validateCanonicalGraph(value)).toThrow('GRAPH-EDGE-TUPLE-UNIQUE');
  });

  it.each([
    ['missing version', { entities: [] }, 'GRAPH-SHAPE-VALID'],
    ['non-array entities', { version: 2, entities: {} }, 'GRAPH-SHAPE-VALID'],
    ['non-array edges', { ...graph(), edges: {} }, 'GRAPH-SHAPE-VALID'],
    ['null entity', { ...graph(), entities: [null] }, 'GRAPH-ENTITY-SHAPE'],
    ['null edge', { ...graph(), edges: [null] }, 'GRAPH-EDGE-SHAPE']
  ] as const)('rejects %s', (_, value, error) => {
    expect(() => validateCanonicalGraph(value)).toThrow(error);
  });
});

describe('isActiveAt', () => {
  const before = '2026-01-01T00:00:00.999Z';
  const validFrom = '2026-01-01T00:00:01Z';
  const last = '2026-01-01T00:00:01.999Z';
  const validTo = '2026-01-01T00:00:02Z';

  it.each([
    [before, false],
    [validFrom, true],
    [last, true],
    [validTo, false],
    ['2026-01-01T00:00:02.001Z', false],
    ['2026-01-01T09:00:02+09:00', false]
  ] as const)('uses an inclusive start and exclusive end at %s', (asOf, expected) => {
    expect(isActiveAt({ validFrom, validTo }, asOf)).toBe(expected);
  });

  it('leaves only the omitted bounds open', () => {
    expect(isActiveAt({ validTo }, before)).toBe(true);
    expect(isActiveAt({ validTo }, validTo)).toBe(false);
    expect(isActiveAt({ validFrom }, before)).toBe(false);
    expect(isActiveAt({ validFrom }, validTo)).toBe(true);
    expect(isActiveAt({}, validFrom)).toBe(true);
  });
});
