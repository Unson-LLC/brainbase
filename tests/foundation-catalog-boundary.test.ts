import { describe, it, expect } from 'vitest';
import {
  assertFoundationCatalog,
  assertFoundationRevision,
  createEmptyFoundationCatalog,
  digestFoundationDefinition,
  findFoundationRecord,
  findLatestFoundationRecord,
  foundationKey,
  nextFoundationRevision
} from '../src/foundation-catalog.js';
import type { VariableDefinition } from '../src/ontology-foundation.js';

const reference = { type: 'variable', id: 'room:air:temperature', revision: '10' } as const;

function variable(revision: string): VariableDefinition {
  return {
    ...reference,
    revision,
    meaning: 'Room air temperature',
    adoptionState: 'draft',
    authorizedUses: ['draft'],
    acl: { ownerId: 'owner', visibility: 'private', readerIds: ['a', 'b'], writerIds: [] },
    storage: 'candidate',
    provenance: [{ sourceId: 'sensor', sourceKind: 'observation', evidenceIds: [] }],
    scope: { subjectIds: ['room'], validFrom: '2026-01-01T00:00:00Z' },
    subject: 'room',
    valueKind: 'number',
    unit: 'C',
    aggregation: 'average',
    granularity: 'hour',
    measurementMethod: 'Thermometer'
  };
}

function record(revision: string) {
  const definition = variable(revision);
  return { definition, digest: digestFoundationDefinition(definition) };
}

describe('foundationKey', () => {
  it('preserves colon boundaries and distinguishes types independently of revision', () => {
    const key = foundationKey(reference);
    expect(JSON.parse(key)).toEqual(['variable', 'room:air:temperature']);
    expect(key).not.toBe(foundationKey({ type: 'variable', id: 'room:airtemperature' }));
    expect(key).not.toBe(foundationKey({ type: 'model', id: reference.id }));
    expect(key).toBe(foundationKey(variable('9')));
  });
});

describe('digestFoundationDefinition', () => {
  it('ignores property order at the root and inside objects and arrays', () => {
    const definition = variable('1');
    const { acl, provenance, ...rest } = definition;
    const digest = digestFoundationDefinition(definition);
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(digestFoundationDefinition({
      provenance: provenance.map(({ sourceId, sourceKind, evidenceIds }) => ({ evidenceIds, sourceKind, sourceId })),
      acl: { writerIds: acl.writerIds, readerIds: acl.readerIds, visibility: acl.visibility, ownerId: acl.ownerId },
      ...rest
    })).toBe(digest);
  });

  it('preserves array order', () => {
    const definition = variable('1');
    const reversed = { ...definition, acl: { ...definition.acl, readerIds: ['b', 'a'] } };
    expect(digestFoundationDefinition(reversed)).not.toBe(digestFoundationDefinition(definition));
  });
});

describe('foundation revisions', () => {
  it.each([
    ['1', '2'],
    ['9', '10'],
    ['99', '100'],
    ['9007199254740992', '9007199254740993']
  ])('increments %s exactly', (revision, expected) => {
    expect(() => assertFoundationRevision({ ...reference, revision })).not.toThrow();
    expect(nextFoundationRevision(revision)).toBe(expected);
  });

  it.each(['', '0', '01', '-1', '+1', '1.5', '1e2', ' 1', '1 ', '1\n', 'abc'])(
    'rejects noncanonical revision %j', (revision) => {
      expect(() => nextFoundationRevision(revision)).toThrow(/FOUNDATION-INVALID-REVISION/);
      expect(() => assertFoundationRevision({ ...reference, revision })).toThrow(/FOUNDATION-INVALID-REVISION/);
    }
  );

  it.each([
    null, {}, { id: 'x', type: 'variable' }, { ...reference, id: '' },
    { ...reference, id: 1 }, { ...reference, type: 'decision' }, { ...reference, revision: 1 }
  ])('rejects malformed reference %j', (value) => {
    expect(() => assertFoundationRevision(value)).toThrow(/FOUNDATION-INVALID-REFERENCE/);
  });
});

describe('foundation catalog validation and lookup', () => {
  it('accepts absent and empty catalogs and reports misses in an empty catalog', () => {
    const empty = createEmptyFoundationCatalog();
    expect(() => assertFoundationCatalog(undefined)).not.toThrow();
    expect(() => assertFoundationCatalog(empty)).not.toThrow();
    expect(findFoundationRecord(empty, reference)).toBeUndefined();
    expect(findLatestFoundationRecord(empty, reference.type, reference.id)).toBeUndefined();
  });

  it.each([
    null, { version: 1, records: [], latest: {} },
    ...[{ version: 2 }, { records: {} }, { latest: [] }, { relations: null }, { records: [{}] }]
      .map(fields => ({ ...createEmptyFoundationCatalog(), ...fields }))
  ])('rejects malformed catalog %j', (value) => {
    expect(() => assertFoundationCatalog(value)).toThrow(/FOUNDATION-CATALOG-CORRUPT/);
  });

  it('distinguishes exact revisions from the numeric latest and unrelated records', () => {
    const latest = record('10');
    const earlier = record('9');
    const catalog = {
      ...createEmptyFoundationCatalog(),
      records: [record('1'), latest, earlier],
      latest: { [foundationKey(reference)]: reference }
    };
    expect(() => assertFoundationCatalog(catalog)).not.toThrow();
    expect(findFoundationRecord(catalog, earlier.definition)).toEqual(earlier);
    expect(findLatestFoundationRecord(catalog, reference.type, reference.id)).toEqual(latest);
    expect(findFoundationRecord(catalog, { ...reference, revision: '11' })).toBeUndefined();
    expect(findFoundationRecord(catalog, { ...reference, type: 'model' })).toBeUndefined();
    expect(findFoundationRecord(catalog, { ...reference, id: 'other' })).toBeUndefined();
    expect(findLatestFoundationRecord(catalog, 'model', reference.id)).toBeUndefined();
    expect(findLatestFoundationRecord(catalog, reference.type, 'other')).toBeUndefined();
    expect(() => assertFoundationCatalog({ ...catalog, latest: {} })).toThrow(/latest pointers/);
  });

  it('validates both direct references and latest pointers before searching', () => {
    const catalog = createEmptyFoundationCatalog();
    const invalid = { ...reference, revision: '0' };
    catalog.latest[foundationKey(reference)] = invalid;
    expect(() => findFoundationRecord(catalog, invalid)).toThrow(/FOUNDATION-INVALID-REVISION/);
    expect(() => findLatestFoundationRecord(catalog, reference.type, reference.id))
      .toThrow(/FOUNDATION-INVALID-REVISION/);
  });
});
