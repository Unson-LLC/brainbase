import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  membershipEvidence,
  readSourceReference,
  sourceStatus,
} from '../../src/retrieval/source-reference.js';

describe('readSourceReference', () => {
  it('returns an empty reference for an undefined or empty record', () => {
    assert.deepEqual(readSourceReference(undefined), {});
    assert.deepEqual(readSourceReference({}), {});
  });

  it('keeps non-blank string keys verbatim, including surrounding whitespace', () => {
    assert.deepEqual(readSourceReference({
      source: 'notion',
      source_path: '  docs/a.md  ',
      legacy_source_path: 'old/a.md',
    }), {
      source: 'notion',
      source_path: '  docs/a.md  ',
      legacy_source_path: 'old/a.md',
    });
  });

  it('drops blank strings and non-string values on the string keys', () => {
    assert.deepEqual(readSourceReference({
      source: '',
      source_path: '   \n\t',
      legacy_source_path: 37,
    }), {});
    assert.deepEqual(readSourceReference({ source: null, source_path: true, legacy_source_path: ['a'] }), {});
  });

  it('keeps recorded scalar values on the value keys as they are', () => {
    assert.deepEqual(readSourceReference({
      source_pointer: 'page#3',
      provenance: 37,
      source_refs: false,
    }), {
      source_pointer: 'page#3',
      provenance: 37,
      source_refs: false,
    });
    assert.deepEqual(readSourceReference({ provenance: 0 }), { provenance: 0 });
    assert.deepEqual(readSourceReference({ provenance: -1.5 }), { provenance: -1.5 });
  });

  it('drops non-finite numbers, blank strings, null and undefined on the value keys', () => {
    assert.deepEqual(readSourceReference({
      source_pointer: Number.NaN,
      provenance: Number.POSITIVE_INFINITY,
      source_refs: Number.NEGATIVE_INFINITY,
    }), {});
    assert.deepEqual(readSourceReference({ source_pointer: '  ', provenance: null, source_refs: undefined }), {});
  });

  it('keeps nested arrays and objects that hold at least one recorded value, by identity', () => {
    const sourceRefs = [[], [null, { record: 37 }]];
    const provenance = { tool: { name: '' }, run: { id: 'r-1' } };
    const pointer = [Number.NaN, true];
    const reference = readSourceReference({ source_refs: sourceRefs, provenance, source_pointer: pointer });
    assert.equal(reference.source_refs, sourceRefs);
    assert.equal(reference.provenance, provenance);
    assert.equal(reference.source_pointer, pointer);
  });

  it('drops empty or all-blank arrays and objects on the value keys', () => {
    assert.deepEqual(readSourceReference({
      source_pointer: [],
      provenance: {},
      source_refs: [null, '', ' ', [], {}, { a: Number.NaN }, [undefined]],
    }), {});
  });

  it('terminates on circular references and keeps them only when a recorded value is reachable', () => {
    const emptyLoop: Record<string, unknown> = {};
    emptyLoop.self = emptyLoop;
    const emptyArrayLoop: unknown[] = [];
    emptyArrayLoop.push(emptyArrayLoop);
    assert.deepEqual(readSourceReference({ provenance: emptyLoop, source_refs: emptyArrayLoop }), {});

    const recordedLoop: Record<string, unknown> = { record: 'r-9' };
    recordedLoop.self = recordedLoop;
    const reference = readSourceReference({ provenance: recordedLoop });
    assert.equal(reference.provenance, recordedLoop);
  });

  it('ignores inherited value keys and unrelated keys', () => {
    const record = Object.create({
      source_pointer: 'inherited',
      provenance: 'inherited',
      source_refs: ['inherited'],
    }) as Record<string, unknown>;
    record.title = 'Decision';
    record.content = 'body';
    assert.deepEqual(readSourceReference(record), {});
  });

  it('does not mutate the input record', () => {
    const record = { source: 'notion', provenance: { record: 37 }, source_refs: [] };
    const snapshot = structuredClone(record);
    readSourceReference(record);
    assert.deepEqual(record, snapshot);
  });
});

describe('sourceStatus', () => {
  it('is missing for an empty reference', () => {
    assert.equal(sourceStatus({}), 'missing');
  });

  it('is present when any key is set', () => {
    assert.equal(sourceStatus({ source: 'notion' }), 'present');
    assert.equal(sourceStatus({ provenance: false }), 'present');
    assert.equal(sourceStatus({ source_refs: 0 }), 'present');
  });

  it('agrees with readSourceReference on a record carrying only unrecorded values', () => {
    assert.equal(sourceStatus(readSourceReference({ source: ' ', source_refs: [], provenance: null })), 'missing');
  });
});

describe('membershipEvidence', () => {
  it('returns only the required fields with missing statuses when no payload is given', () => {
    assert.deepEqual(membershipEvidence({ org_id: 'org_1', org_name: 'Unson' }), {
      org_id: 'org_1',
      org_name: 'Unson',
      source_reference: {},
      source_status: 'missing',
      evidence: {},
      evidence_status: 'missing',
    });
  });

  it('adds edge_id, project_code and updated_at only when non-empty', () => {
    const full = membershipEvidence({
      org_id: 'org_1',
      org_name: 'Unson',
      edge_id: 'edge_1',
      project_code: 'brainbase',
      updated_at: '2026-12-10T00:00:00Z',
    });
    assert.equal(full.edge_id, 'edge_1');
    assert.equal(full.project_code, 'brainbase');
    assert.equal(full.updated_at, '2026-12-10T00:00:00Z');

    const blank = membershipEvidence({
      org_id: 'org_1',
      org_name: 'Unson',
      edge_id: '',
      project_code: '',
      updated_at: '',
    });
    assert.equal(Object.hasOwn(blank, 'edge_id'), false);
    assert.equal(Object.hasOwn(blank, 'project_code'), false);
    assert.equal(Object.hasOwn(blank, 'updated_at'), false);
  });

  it('reads the source reference and evidence from the payload', () => {
    const result = membershipEvidence({
      org_id: 'org_1',
      org_name: 'Unson',
      payload: {
        source: 'graph-api',
        provenance: { record: 37 },
        content: 'Member since 2025',
        title: 'ignored',
      },
    });
    assert.deepEqual(result.source_reference, { source: 'graph-api', provenance: { record: 37 } });
    assert.equal(result.source_status, 'present');
    assert.deepEqual(result.evidence, { provenance: { record: 37 }, content: 'Member since 2025' });
    assert.equal(result.evidence_status, 'present');
  });

  it('keeps source_status present while evidence_status is missing when only references are recorded', () => {
    const result = membershipEvidence({
      org_id: 'org_1',
      org_name: 'Unson',
      payload: { source_refs: ['r-1'], content: '   ' },
    });
    assert.equal(result.source_status, 'present');
    assert.equal(result.evidence_status, 'missing');
    assert.deepEqual(result.evidence, { source_refs: ['r-1'], content: '   ' });
  });

  it('reports both statuses missing for a payload holding only blank or empty values', () => {
    const result = membershipEvidence({
      org_id: 'org_1',
      org_name: 'Unson',
      payload: { source: '', source_refs: [], provenance: Number.NaN, content: '' },
    });
    assert.deepEqual(result.source_reference, {});
    assert.equal(result.source_status, 'missing');
    assert.equal(result.evidence_status, 'missing');
  });
});
