import { describe, expect, it } from 'vitest';
import {
  assertFoundationCatalog,
  cloneFoundationCatalog,
  cloneFoundationDefinition,
  createEmptyFoundationCatalog,
  digestFoundationDefinition,
  findFoundationRecord,
  findLatestFoundationRecord,
  foundationCatalogOrEmpty,
  foundationKey,
  nextFoundationRevision
} from '../src/foundation-catalog.js';
import type { ObjectiveDefinition, VariableDefinition } from '../src/ontology-foundation.js';
import type { FoundationCatalog, FoundationCatalogRecord } from '../src/types.js';

function baseDefinition(id: string, type: 'objective' | 'variable', revision = '1') {
  return {
    id,
    type,
    revision,
    meaning: `${type} meaning`,
    adoptionState: 'draft' as const,
    authorizedUses: ['draft', 'judgment', 'evaluation'] as Array<'draft' | 'judgment' | 'evaluation'>,
    acl: {
      ownerId: 'owner-1',
      visibility: 'private' as const,
      readerIds: ['reader-1'],
      writerIds: [] as string[]
    },
    storage: 'ontology' as const,
    provenance: [{ sourceId: 'story-02', sourceKind: 'document' as const, evidenceIds: [] as string[] }],
    scope: { subjectIds: ['org-1'], validFrom: '2026-01-01T00:00:00.000Z' }
  };
}

function variableDefinition(revision = '1'): VariableDefinition {
  return {
    ...baseDefinition('variable-response-time', 'variable', revision),
    subject: 'org-1/front-desk',
    valueKind: 'number',
    unit: 'minutes',
    aggregation: 'sum',
    granularity: 'week',
    measurementMethod: 'ticket and handoff duration'
  };
}

function objectiveDefinition(id = 'objective-reduce-load', revision = '1'): ObjectiveDefinition {
  return {
    ...baseDefinition(id, 'objective', revision),
    beneficiaryIds: ['org-1'],
    desiredState: 'Reduce total front-desk response load without reducing service quality.',
    criteria: [{
      variableRef: { id: 'variable-response-time', type: 'variable', revision: '1' },
      operator: 'at_most',
      target: 120
    }],
    evaluationPeriod: {
      from: '2026-01-01T00:00:00.000Z',
      until: '2026-03-31T23:59:59.000Z'
    },
    accountableId: 'owner-1'
  };
}

function record(definition: ObjectiveDefinition | VariableDefinition): FoundationCatalogRecord {
  return { definition, digest: digestFoundationDefinition(definition) } as FoundationCatalogRecord;
}

/** Variable r1, objective r1 and r2 (latest r2), plus one valid relation. */
function validCatalog(): FoundationCatalog {
  const variable = variableDefinition('1');
  const objective1 = objectiveDefinition('objective-reduce-load', '1');
  const objective2 = objectiveDefinition('objective-reduce-load', '2');
  const parent = objectiveDefinition('objective-parent', '1');
  return {
    version: 1,
    records: [record(variable), record(objective1), record(objective2), record(parent)],
    latest: {
      [foundationKey(variable)]: { id: variable.id, type: 'variable', revision: '1' },
      [foundationKey(objective2)]: { id: objective2.id, type: 'objective', revision: '2' },
      [foundationKey(parent)]: { id: parent.id, type: 'objective', revision: '1' }
    },
    relations: [{
      relation: 'contributes_to',
      source: { id: 'objective-reduce-load', type: 'objective', revision: '2' },
      target: { id: 'objective-parent', type: 'objective', revision: '1' }
    }]
  };
}

describe('foundationKey', () => {
  it('encodes type and id as a tuple so colon-containing ids cannot alias', () => {
    const left = foundationKey({ type: 'objective', id: 'a:b' });
    const right = foundationKey({ type: 'objective', id: 'a' });
    expect(left).toBe(JSON.stringify(['objective', 'a:b']));
    expect(left).not.toBe(right);
    // `${type}:${id}` would collide here; the tuple encoding must not.
    expect(foundationKey({ type: 'objective', id: 'x:variable' }))
      .not.toBe(foundationKey({ type: 'variable', id: 'x' }));
    expect(foundationKey({ type: 'model', id: 'same' })).not.toBe(foundationKey({ type: 'constraint', id: 'same' }));
  });
});

describe('catalog construction and cloning', () => {
  it('creates a fresh empty catalog each call', () => {
    const first = createEmptyFoundationCatalog();
    const second = createEmptyFoundationCatalog();
    expect(first).toEqual({ version: 1, records: [], latest: {}, relations: [] });
    first.records.push(record(variableDefinition()));
    expect(second.records).toHaveLength(0);
  });

  it('deep-clones a catalog independently of the source', () => {
    const source = validCatalog();
    const clone = cloneFoundationCatalog(source);
    expect(clone).toEqual(source);
    clone.records[0]!.definition.acl.readerIds.push('intruder');
    clone.latest['new'] = { id: 'n', type: 'objective', revision: '1' };
    clone.relations.pop();
    expect(source.records[0]!.definition.acl.readerIds).toEqual(['reader-1']);
    expect(source.latest['new']).toBeUndefined();
    expect(source.relations).toHaveLength(1);
  });

  it('deep-clones a definition independently of the source', () => {
    const source = objectiveDefinition();
    const clone = cloneFoundationDefinition(source);
    expect(clone).toEqual(source);
    clone.criteria[0]!.target = 1;
    clone.scope.subjectIds.push('org-2');
    expect(source.criteria[0]!.target).toBe(120);
    expect(source.scope.subjectIds).toEqual(['org-1']);
  });
});

describe('digestFoundationDefinition', () => {
  it('ignores object property order', () => {
    const definition = variableDefinition();
    const reordered = Object.fromEntries(Object.entries(definition).reverse()) as unknown as VariableDefinition;
    reordered.acl = {
      writerIds: [],
      readerIds: ['reader-1'],
      visibility: 'private',
      ownerId: 'owner-1'
    };
    const digest = digestFoundationDefinition(definition);
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(digestFoundationDefinition(reordered)).toBe(digest);
  });

  it('treats array order as significant', () => {
    const definition = variableDefinition();
    const reordered = cloneFoundationDefinition(definition);
    reordered.authorizedUses = [...definition.authorizedUses].reverse();
    expect(digestFoundationDefinition(reordered)).not.toBe(digestFoundationDefinition(definition));
  });

  it('changes when any value changes', () => {
    const definition = variableDefinition();
    const changed = { ...definition, meaning: 'other meaning' };
    expect(digestFoundationDefinition(changed)).not.toBe(digestFoundationDefinition(definition));
  });
});

describe('nextFoundationRevision', () => {
  it('increments positive canonical decimals, including beyond Number precision', () => {
    expect(nextFoundationRevision('1')).toBe('2');
    expect(nextFoundationRevision('9')).toBe('10');
    expect(nextFoundationRevision('9007199254740993')).toBe('9007199254740994');
    expect(nextFoundationRevision('99999999999999999999999')).toBe('100000000000000000000000');
  });

  it.each(['0', '-1', '01', '1.5', 'abc', '', ' 1', '1e3'])('rejects %j', (value) => {
    expect(() => nextFoundationRevision(value)).toThrow(/^FOUNDATION-INVALID-REVISION:/);
  });
});

describe('assertFoundationCatalog / foundationCatalogOrEmpty', () => {
  it('accepts undefined and a valid catalog', () => {
    expect(() => assertFoundationCatalog(undefined)).not.toThrow();
    expect(() => assertFoundationCatalog(validCatalog())).not.toThrow();
    expect(() => assertFoundationCatalog(createEmptyFoundationCatalog())).not.toThrow();
  });

  it('returns an empty catalog for undefined and an independent copy otherwise', () => {
    expect(foundationCatalogOrEmpty(undefined)).toEqual(createEmptyFoundationCatalog());
    const source = validCatalog();
    const result = foundationCatalogOrEmpty(source);
    expect(result).toEqual(source);
    expect(result).not.toBe(source);
    result.records.pop();
    expect(source.records).toHaveLength(4);
  });

  it('rejects a catalog missing required top-level fields', () => {
    expect(() => assertFoundationCatalog({ version: 2, records: [], latest: {}, relations: [] }))
      .toThrow(/^FOUNDATION-CATALOG-CORRUPT: version, records, latest, and relations are required/);
    expect(() => assertFoundationCatalog(null)).toThrow(/^FOUNDATION-CATALOG-CORRUPT:/);
  });

  it('rejects duplicate revisions', () => {
    const catalog = validCatalog();
    catalog.records.push(record(variableDefinition('1')));
    expect(() => assertFoundationCatalog(catalog)).toThrow(/^FOUNDATION-CATALOG-CORRUPT: duplicate revision /);
  });

  it('rejects a digest mismatch', () => {
    const catalog = validCatalog();
    catalog.records[0]!.definition.meaning = 'tampered';
    expect(() => assertFoundationCatalog(catalog)).toThrow(/^FOUNDATION-CATALOG-CORRUPT: digest mismatch for /);

    const malformed = validCatalog();
    malformed.records[0]!.digest = 'sha256:not-hex';
    expect(() => assertFoundationCatalog(malformed)).toThrow(/^FOUNDATION-CATALOG-CORRUPT: digest mismatch for /);
  });

  it('rejects latest pointers that do not match the records', () => {
    const missing = validCatalog();
    delete missing.latest[foundationKey({ type: 'variable', id: 'variable-response-time' })];
    expect(() => assertFoundationCatalog(missing))
      .toThrow(/^FOUNDATION-CATALOG-CORRUPT: latest pointers do not match records/);

    const stale = validCatalog();
    stale.latest[foundationKey({ type: 'objective', id: 'objective-reduce-load' })] = {
      id: 'objective-reduce-load', type: 'objective', revision: '1'
    };
    expect(() => assertFoundationCatalog(stale))
      .toThrow(/^FOUNDATION-CATALOG-CORRUPT: latest pointer mismatch for /);
  });

  it('rejects a relation endpoint without a record', () => {
    const catalog = validCatalog();
    catalog.relations[0]!.target = { id: 'objective-parent', type: 'objective', revision: '7' };
    expect(() => assertFoundationCatalog(catalog))
      .toThrow(/^FOUNDATION-CATALOG-CORRUPT: relation endpoint .*objective-parent.*@7 has no record/);
    expect(() => foundationCatalogOrEmpty(catalog)).toThrow(/^FOUNDATION-CATALOG-CORRUPT:/);
  });
});

describe('findFoundationRecord / findLatestFoundationRecord', () => {
  it('finds an exact revision and returns undefined when absent', () => {
    const catalog = validCatalog();
    const found = findFoundationRecord(catalog, { id: 'objective-reduce-load', type: 'objective', revision: '1' });
    expect(found?.definition.revision).toBe('1');
    expect(found?.definition.id).toBe('objective-reduce-load');
    expect(findFoundationRecord(catalog, { id: 'objective-reduce-load', type: 'objective', revision: '3' })).toBeUndefined();
    expect(findFoundationRecord(catalog, { id: 'objective-reduce-load', type: 'variable', revision: '1' })).toBeUndefined();
  });

  it('rejects an invalid reference', () => {
    expect(() => findFoundationRecord(validCatalog(), { id: 'x', type: 'objective', revision: '0' }))
      .toThrow(/^FOUNDATION-INVALID-REVISION:/);
  });

  it('follows the latest pointer and returns undefined for an unknown logical id', () => {
    const catalog = validCatalog();
    expect(findLatestFoundationRecord(catalog, 'objective', 'objective-reduce-load')?.definition.revision).toBe('2');
    expect(findLatestFoundationRecord(catalog, 'variable', 'variable-response-time')?.definition.type).toBe('variable');
    expect(findLatestFoundationRecord(catalog, 'objective', 'missing')).toBeUndefined();
    expect(findLatestFoundationRecord(catalog, 'variable', 'objective-reduce-load')).toBeUndefined();
  });
});
