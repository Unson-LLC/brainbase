import { describe, it, expect } from 'vitest';

import {
  OBJECTIVE_READBACK_CONTRACT_VERSION,
  normalizeObjectiveReadback,
} from '../../ui/objective-readback-contract.js';

function readback(status) {
  return {
    contract_version: OBJECTIVE_READBACK_CONTRACT_VERSION,
    checked_at: '2026-01-02T00:00:00.000Z',
    status,
    source: null,
    record: null,
    objective: null,
    reason: { code: 'unavailable', message: 'Objective unavailable' },
  };
}

function ready() {
  const digest = `sha256:${'a'.repeat(64)}`;
  const definition = {
    type: 'objective',
    id: 'objective-1',
    revision: '1',
    meaning: 'Reduce response time',
    adoptionState: 'draft',
    authorizedUses: ['draft'],
    storage: 'ontology',
    acl: { ownerId: 'owner-1', visibility: 'private', readerIds: [], writerIds: [] },
    scope: { subjectIds: ['subject-1'], validFrom: '2026-01-01T00:00:00Z' },
    provenance: [{ sourceKind: 'document', sourceId: 'doc-1', evidenceIds: ['evidence-1'] }],
  };
  const record = { definition, digest };
  return {
    ...readback('ready'),
    reason: null,
    record,
    objective: structuredClone(record),
    source: {
      source_type: 'foundation_revision_store',
      source_id: definition.id,
      source_version: definition.revision,
      digest,
      provenance: definition.provenance,
    },
  };
}

describe('Objective readback normalization boundaries', () => {
  it('accepts only the supported contract version', () => {
    expect(OBJECTIVE_READBACK_CONTRACT_VERSION).toBe('brainbase.objective-readback.v1');
    expect(normalizeObjectiveReadback({ ...ready(), contract_version: 'v2' })).toBeNull();
  });

  it.each([[null], [undefined], [[]], [[ready(), null]]])('rejects non-object input %#', (input) => {
    expect(normalizeObjectiveReadback(input)).toBeNull();
  });

  it('preserves extra fields and the original ready response', () => {
    const payload = { ...ready(), extra: [null, 1] };
    payload.record.definition.note = 'Additional context';
    const original = structuredClone(payload);
    expect(normalizeObjectiveReadback(payload)).toBe(payload);
    expect(payload).toStrictEqual(original);
  });

  it.each(['contract_version', 'status', 'checked_at', 'source', 'record', 'objective', 'reason'])(
    'rejects a ready response missing %s',
    (field) => {
      const payload = ready();
      delete payload[field];
      expect(normalizeObjectiveReadback(payload)).toBeNull();
    },
  );

  it.each(['error', 'unknown'])('requires explicit nulls and a complete reason for %s', (status) => {
    const payload = readback(status);
    expect(normalizeObjectiveReadback(payload)).toBe(payload);
    for (const field of ['source', 'record', 'objective', 'reason']) {
      const incomplete = { ...payload };
      delete incomplete[field];
      expect(normalizeObjectiveReadback(incomplete)).toBeNull();
    }
    expect(normalizeObjectiveReadback({ ...payload, reason: { code: 'unavailable' } })).toBeNull();
  });

  it.each([
    ['authorizedUses', (d) => d.authorizedUses.push(null)],
    ['readerIds', (d) => d.acl.readerIds.push('reader-1', 1)],
    ['writerIds', (d) => d.acl.writerIds.push('writer-1', ' ')],
    ['subjectIds', (d) => d.scope.subjectIds.push(['subject-2'])],
    ['provenance', (d) => d.provenance.push(null)],
    ['evidenceIds', (d) => d.provenance[0].evidenceIds.push(false)],
  ])('rejects the whole response when %s contains an invalid entry', (_, invalidate) => {
    const payload = ready();
    invalidate(payload.objective.definition);
    expect(normalizeObjectiveReadback(payload)).toBeNull();
  });
});
