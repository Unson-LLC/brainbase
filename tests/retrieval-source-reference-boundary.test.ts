import { describe, it, expect } from 'vitest';
import {
  membershipEvidence,
  readSourceReference,
  sourceStatus,
} from '../src/retrieval/source-reference.js';

describe('readSourceReference', () => {
  it('returns an empty reference for an absent record', () => {
    expect(readSourceReference(undefined)).toStrictEqual({});
  });

  it.each(['source', 'source_path', 'legacy_source_path'])('requires non-blank text for %s', key => {
    expect(readSourceReference({ [key]: ' \t\n' })).toStrictEqual({});
    expect(readSourceReference({ [key]: 37 })).toStrictEqual({});
    expect(readSourceReference({ [key]: ' notes ' })).toStrictEqual({ [key]: ' notes ' });
  });

  it.each([0, 37, true, false])('keeps the recorded value %s', value => {
    expect(readSourceReference({ source_pointer: value })).toStrictEqual({ source_pointer: value });
  });

  it.each([
    { value: NaN }, { value: Infinity }, { value: -Infinity },
    { value: null }, { value: '  ' }, { value: [] }, { value: {} },
    { value: [null, { records: ['', {}, NaN] }] },
  ])('ignores unrecorded values ($value)', ({ value }) => {
    expect(readSourceReference({ source_refs: value })).toStrictEqual({});
  });

  it('preserves nested references including their empty siblings', () => {
    const record = { provenance: { record: 0 }, source_refs: [null, {}, { verified: false }] };
    expect(readSourceReference(record)).toStrictEqual(record);
  });

  it('stops at a cycle and still checks subsequent fields', () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(readSourceReference({ provenance: cycle })).toStrictEqual({});
    cycle.record = 37;
    expect(readSourceReference({ provenance: cycle }).provenance).toBe(cycle);
  });
});

describe('sourceStatus', () => {
  it('distinguishes an empty reference from a recorded false value', () => {
    expect(sourceStatus({})).toBe('missing');
    expect(sourceStatus({ source_pointer: false })).toBe('present');
  });
});

describe('membershipEvidence', () => {
  const org = { org_id: 'org-1', org_name: 'Example' };

  it('omits absent optional fields and defaults both statuses when payload is omitted', () => {
    expect(membershipEvidence(org)).toStrictEqual({
      ...org,
      source_reference: {}, source_status: 'missing',
      evidence: {}, evidence_status: 'missing',
    });
  });

  it('keeps a pointer as evidence without counting it as body text', () => {
    const payload = { source_pointer: 0 };
    expect(membershipEvidence({ ...org, edge_id: 'edge-1', project_code: '', payload })).toStrictEqual({
      ...org, edge_id: 'edge-1',
      source_reference: { source_pointer: 0 }, source_status: 'present',
      evidence: { source_pointer: 0 }, evidence_status: 'missing',
    });
  });

  it('reports body text independently of a blank source and excludes unrelated fields', () => {
    const payload = { fact: 'Joined the team', source: ' ', extra: 'ignored' };
    expect(membershipEvidence({ ...org, project_code: 'P1', payload })).toStrictEqual({
      ...org, project_code: 'P1',
      source_reference: {}, source_status: 'missing',
      evidence: { fact: 'Joined the team' }, evidence_status: 'present',
    });
  });

  it('retains all optional metadata when both source and body are present', () => {
    const metadata = { ...org, edge_id: 'edge-1', project_code: 'P1', updated_at: '2025-01-01T00:00:00Z' };
    const payload = { source_path: 'notes.md', body: 'Joined the team' };
    expect(membershipEvidence({ ...metadata, payload })).toStrictEqual({
      ...metadata,
      source_reference: { source_path: 'notes.md' }, source_status: 'present',
      evidence: { body: 'Joined the team' }, evidence_status: 'present',
    });
  });
});
