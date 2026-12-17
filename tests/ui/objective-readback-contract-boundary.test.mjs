import { describe, expect, it } from 'vitest';

import {
  OBJECTIVE_READBACK_CONTRACT_VERSION,
  normalizeObjectiveReadback,
} from '../../ui/objective-readback-contract.js';

const DIGEST = `sha256:${'a'.repeat(64)}`;
const CHECKED_AT = '2026-10-12T01:02:03.000Z';

function definition(overrides = {}) {
  return {
    id: 'objective-1',
    type: 'objective',
    revision: '1',
    meaning: '対応負荷を減らす',
    adoptionState: 'draft',
    authorizedUses: ['draft'],
    acl: {
      ownerId: 'owner-1',
      visibility: 'private',
      readerIds: [],
      writerIds: [],
    },
    storage: 'ontology',
    provenance: [],
    scope: {
      subjectIds: ['project-1'],
      validFrom: '2026-01-01T00:00:00.000Z',
    },
    ...overrides,
  };
}

function record(overrides = {}) {
  return { definition: definition(overrides), digest: DIGEST };
}

function source(recordValue, overrides = {}) {
  return {
    source_type: 'foundation_revision_store',
    source_id: recordValue.definition.id,
    source_version: recordValue.definition.revision,
    digest: recordValue.digest,
    provenance: recordValue.definition.provenance,
    ...overrides,
  };
}

function readyPayload(recordValue = record(), overrides = {}) {
  return {
    contract_version: OBJECTIVE_READBACK_CONTRACT_VERSION,
    status: 'ready',
    checked_at: CHECKED_AT,
    source: source(recordValue),
    record: recordValue,
    objective: recordValue,
    reason: null,
    ...overrides,
  };
}

function nonReadyPayload(status, overrides = {}) {
  return {
    contract_version: OBJECTIVE_READBACK_CONTRACT_VERSION,
    status,
    checked_at: CHECKED_AT,
    source: null,
    record: null,
    objective: null,
    reason: { code: 'not_ready', message: 'not ready yet' },
    ...overrides,
  };
}

describe('objective-readback-contract normalization boundaries', () => {
  it('exposes the v1 contract version', () => {
    expect(OBJECTIVE_READBACK_CONTRACT_VERSION).toBe('brainbase.objective-readback.v1');
  });

  it('rejects null, undefined, and non-object payloads', () => {
    expect(normalizeObjectiveReadback(null)).toBeNull();
    expect(normalizeObjectiveReadback(undefined)).toBeNull();
    expect(normalizeObjectiveReadback(0)).toBeNull();
    expect(normalizeObjectiveReadback('ready')).toBeNull();
    expect(normalizeObjectiveReadback(true)).toBeNull();
    expect(normalizeObjectiveReadback([])).toBeNull();
  });

  it('rejects missing or malformed top-level envelope fields', () => {
    const base = readyPayload();
    for (const key of ['contract_version', 'status', 'checked_at']) {
      const { [key]: _omitted, ...missing } = base;
      expect(normalizeObjectiveReadback(missing)).toBeNull();
    }
    expect(normalizeObjectiveReadback(readyPayload(record(), { contract_version: 'v2' }))).toBeNull();
    expect(normalizeObjectiveReadback(readyPayload(record(), { status: 'pending' }))).toBeNull();
    expect(normalizeObjectiveReadback(readyPayload(record(), { checked_at: '2026-10-12T01:02:03Z' }))).toBeNull();
    expect(normalizeObjectiveReadback(readyPayload(record(), { checked_at: 'not-a-date' }))).toBeNull();
    expect(normalizeObjectiveReadback(readyPayload(record(), { checked_at: 1700000000000 }))).toBeNull();
  });

  it('preserves extra fields on a ready payload and its nested records', () => {
    const recordValue = record({
      meaning: '対応負荷を減らす',
      extraDefinitionField: { nested: true },
    });
    recordValue.extraRecordField = 'kept';
    const payload = readyPayload(recordValue, {
      extraTopLevel: ['left', 'as-is'],
    });
    payload.source.extraSourceField = 42;

    expect(normalizeObjectiveReadback(payload)).toBe(payload);
    expect(payload.extraTopLevel).toEqual(['left', 'as-is']);
    expect(payload.record.extraRecordField).toBe('kept');
    expect(payload.record.definition.extraDefinitionField).toEqual({ nested: true });
    expect(payload.source.extraSourceField).toBe(42);
  });

  it('rejects missing or null required ready members and a non-null ready reason', () => {
    const base = readyPayload();
    for (const key of ['record', 'objective', 'source']) {
      const { [key]: _omitted, ...missing } = base;
      expect(normalizeObjectiveReadback(missing)).toBeNull();
      expect(normalizeObjectiveReadback({ ...base, [key]: null })).toBeNull();
    }
    expect(normalizeObjectiveReadback({ ...base, record: [] })).toBeNull();
    expect(normalizeObjectiveReadback({ ...base, objective: 'record' })).toBeNull();
    expect(normalizeObjectiveReadback({ ...base, reason: { code: 'x', message: 'y' } })).toBeNull();
    expect(normalizeObjectiveReadback({ ...base, reason: undefined })).toBeNull();
  });

  it('rejects each missing definition field individually', () => {
    const required = [
      'id',
      'type',
      'revision',
      'meaning',
      'adoptionState',
      'authorizedUses',
      'acl',
      'storage',
      'provenance',
      'scope',
    ];
    for (const key of required) {
      const def = definition();
      delete def[key];
      const recordValue = { definition: def, digest: DIGEST };
      expect(normalizeObjectiveReadback(readyPayload(recordValue))).toBeNull();
    }
  });

  it('rejects definition collection fields that are null, wrong type, or arrays with mixed entries', () => {
    const invalidAuthorizedUses = [
      null,
      'draft',
      [],
      ['judgment'],
      ['draft', 1],
      ['draft', null],
      ['draft', 'draft', 'unknown'],
      {
        length: 1,
        0: 'draft',
      },
    ];
    for (const authorizedUses of invalidAuthorizedUses) {
      expect(normalizeObjectiveReadback(readyPayload(record({ authorizedUses })))).toBeNull();
    }

    const invalidProvenance = [
      null,
      {},
      [null],
      ['candidate'],
      [{}],
      [
        { sourceId: 'source-1', sourceKind: 'candidate', evidenceIds: [] },
        null,
      ],
      [
        { sourceId: 'source-1', sourceKind: 'candidate', evidenceIds: [] },
        { sourceId: 'source-2', sourceKind: 'candidate', evidenceIds: [''] },
      ],
      [
        { sourceId: 'source-1', sourceKind: 'candidate', evidenceIds: [] },
        { sourceId: 'source-2', sourceKind: 'candidate', evidenceIds: 'evidence-1' },
      ],
      [
        { sourceId: 'source-1', sourceKind: 'candidate', evidenceIds: [] },
        { sourceId: 'source-2', sourceKind: 'mystery', evidenceIds: [] },
      ],
    ];
    for (const provenance of invalidProvenance) {
      expect(normalizeObjectiveReadback(readyPayload(record({ provenance })))).toBeNull();
    }
  });

  it('rejects mixed or malformed scope, ACL, and provenance arrays', () => {
    const invalidScopes = [
      null,
      [],
      {},
      { subjectIds: null, validFrom: '2026-01-01T00:00:00.000Z' },
      { subjectIds: ['project-1', 2], validFrom: '2026-01-01T00:00:00.000Z' },
      { subjectIds: ['project-1', null], validFrom: '2026-01-01T00:00:00.000Z' },
      { subjectIds: ['project-1', ''], validFrom: '2026-01-01T00:00:00.000Z' },
      { subjectIds: ['project-1'], validFrom: null },
      { subjectIds: ['project-1'], validFrom: '2026-01-01T00:00:00+0900' },
      { subjectIds: ['project-1'], validFrom: '2026-01-01T00:00:00.000Z', validUntil: null },
      { subjectIds: ['project-1'], validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-01-01T00:00:00.000Z' },
      { subjectIds: ['project-1'], validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2025-12-31T23:59:59.999Z' },
      { subjectIds: ['project-1'], validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-02-30T00:00:00.000Z' },
    ];
    for (const scope of invalidScopes) {
      expect(normalizeObjectiveReadback(readyPayload(record({ scope })))).toBeNull();
    }

    const invalidAcls = [
      null,
      [],
      {},
      { ownerId: 'owner-1', visibility: 'private', readerIds: [], writerIds: [null] },
      { ownerId: 'owner-1', visibility: 'private', readerIds: ['reader-1', 3], writerIds: [] },
      { ownerId: 'owner-1', visibility: 'secret', readerIds: [], writerIds: [] },
      { ownerId: '   ', visibility: 'private', readerIds: [], writerIds: [] },
      { ownerId: 'owner-1', visibility: 'private', readerIds: null, writerIds: [] },
    ];
    for (const acl of invalidAcls) {
      expect(normalizeObjectiveReadback(readyPayload(record({ acl })))).toBeNull();
    }
  });

  it('rejects malformed scalar definition fields and invalid enum values', () => {
    const invalidOverrides = [
      { id: '' },
      { id: '   ' },
      { id: 123 },
      { type: 'goal' },
      { type: null },
      { revision: '0' },
      { revision: '01' },
      { revision: 1 },
      { revision: null },
      { meaning: '' },
      { meaning: '  \n\t  ' },
      { adoptionState: 'accepted' },
      { adoptionState: null },
      { storage: 'memory' },
      { storage: null },
      { epistemicState: 'guess' },
      { epistemicState: null },
    ];
    for (const overrides of invalidOverrides) {
      expect(normalizeObjectiveReadback(readyPayload(record(overrides)))).toBeNull();
    }
  });

  it('rejects malformed digests and missing record or objective definitions', () => {
    const invalidDigests = [
      null,
      '',
      123,
      `sha256:${'A'.repeat(64)}`,
      `sha256:${'a'.repeat(63)}`,
      `sha512:${'a'.repeat(64)}`,
      'a'.repeat(64),
    ];
    for (const digest of invalidDigests) {
      const recordValue = { definition: definition(), digest };
      expect(normalizeObjectiveReadback(readyPayload(recordValue))).toBeNull();
    }
    const base = readyPayload();
    expect(normalizeObjectiveReadback({ ...base, record: { digest: DIGEST } })).toBeNull();
    expect(normalizeObjectiveReadback({ ...base, record: { definition: null, digest: DIGEST } })).toBeNull();
    expect(normalizeObjectiveReadback({ ...base, record: { definition: [], digest: DIGEST } })).toBeNull();
    expect(normalizeObjectiveReadback({ ...base, objective: { digest: DIGEST } })).toBeNull();
  });

  it('requires source metadata to match the canonical record exactly', () => {
    const recordValue = record();
    const mismatches = [
      { source_type: 'other_store' },
      { source_type: null },
      { source_id: 'objective-2' },
      { source_id: '' },
      { source_version: '2' },
      { source_version: '' },
      { digest: `sha256:${'b'.repeat(64)}` },
      { digest: 'sha256:short' },
      { provenance: null },
      { provenance: [null] },
      { provenance: [{ sourceId: 's-1', sourceKind: 'document', evidenceIds: [] }] },
    ];
    for (const overrides of mismatches) {
      expect(normalizeObjectiveReadback(readyPayload(recordValue, { source: source(recordValue, overrides) }))).toBeNull();
    }
    expect(normalizeObjectiveReadback(readyPayload(recordValue, { source: null }))).toBeNull();
    expect(normalizeObjectiveReadback(readyPayload(recordValue, { source: [] }))).toBeNull();
  });

  it('requires the objective record to share identity with the canonical record', () => {
    const canonical = record();
    const objectiveVariants = [
      { definition: definition({ id: 'objective-2' }), digest: DIGEST },
      { definition: definition({ revision: '2' }), digest: DIGEST },
      { definition: definition(), digest: `sha256:${'b'.repeat(64)}` },
    ];
    for (const objective of objectiveVariants) {
      expect(normalizeObjectiveReadback(readyPayload(canonical, { objective }))).toBeNull();
    }
  });

  it('applies expected identity matching only when expected is a non-null object with an id', () => {
    const payload = readyPayload();
    expect(normalizeObjectiveReadback(payload, undefined)).toBe(payload);
    expect(normalizeObjectiveReadback(payload, null)).toBe(payload);
    expect(normalizeObjectiveReadback(payload, { id: 'objective-1' })).toBe(payload);
    expect(normalizeObjectiveReadback(payload, { id: 'objective-1', revision: undefined })).toBe(payload);
    expect(normalizeObjectiveReadback(payload, { id: 'objective-1', revision: null })).toBe(payload);

    const invalidExpected = [
      'objective-1',
      [],
      {},
      { id: '' },
      { id: '   ' },
      { id: 'objective-2' },
      { id: 'objective-1', revision: '2' },
      { id: 'objective-1', revision: 1 },
    ];
    for (const expected of invalidExpected) {
      expect(normalizeObjectiveReadback(payload, expected)).toBeNull();
    }
  });

  it('accepts unknown and error statuses only with null members and a complete reason', () => {
    for (const status of ['error', 'unknown']) {
      const payload = nonReadyPayload(status);
      expect(normalizeObjectiveReadback(payload)).toBe(payload);
      expect(normalizeObjectiveReadback(payload, { id: 'ignored-for-non-ready' })).toBe(payload);
    }

    for (const status of ['error', 'unknown']) {
      const base = nonReadyPayload(status);
      for (const key of ['source', 'record', 'objective', 'reason']) {
        const { [key]: _omitted, ...missing } = base;
        expect(normalizeObjectiveReadback(missing)).toBeNull();
      }
      for (const key of ['source', 'record', 'objective']) {
        expect(normalizeObjectiveReadback({ ...base, [key]: {} })).toBeNull();
        expect(normalizeObjectiveReadback({ ...base, [key]: [] })).toBeNull();
      }
      expect(normalizeObjectiveReadback({ ...base, reason: null })).toBeNull();
      expect(normalizeObjectiveReadback({ ...base, reason: {} })).toBeNull();
      expect(normalizeObjectiveReadback({ ...base, reason: { code: '', message: 'x' } })).toBeNull();
      expect(normalizeObjectiveReadback({ ...base, reason: { code: 'x', message: '   ' } })).toBeNull();
      expect(normalizeObjectiveReadback({ ...base, reason: { code: 1, message: 'x' } })).toBeNull();
      expect(normalizeObjectiveReadback({ ...base, reason: [] })).toBeNull();
      expect(normalizeObjectiveReadback({ ...base, extraField: 'ignored' })).toEqual({
        ...base,
        extraField: 'ignored',
      });
    }
  });
});
