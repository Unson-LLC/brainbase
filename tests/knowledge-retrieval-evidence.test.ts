import { describe, expect, it } from 'vitest';

import {
  BODY_EVIDENCE_FIELDS,
  bodyEvidenceFields,
  extractEvidence,
  hasSubstantiveValue,
  type RetrievalEvidence,
} from '../src/knowledge-retrieval-evidence.js';

const META_EVIDENCE_FIELDS = ['source_pointer', 'provenance', 'review_promise'] as const;

describe('BODY_EVIDENCE_FIELDS', () => {
  it('keeps the declared body field order', () => {
    expect([...BODY_EVIDENCE_FIELDS]).toEqual([
      'content', 'statement', 'decision', 'rationale', 'body',
      'markdown', 'body_summary', 'summary', 'description', 'notes', 'fact',
    ]);
  });
});

describe('hasSubstantiveValue', () => {
  it('accepts non-empty strings, including ones with surrounding whitespace', () => {
    expect(hasSubstantiveValue('x')).toBe(true);
    expect(hasSubstantiveValue('  decision  ')).toBe(true);
  });

  it('rejects empty and whitespace-only strings', () => {
    for (const value of ['', ' ', '\n\t  ', '\u3000']) {
      expect(hasSubstantiveValue(value)).toBe(false);
    }
  });

  it('rejects null and undefined', () => {
    expect(hasSubstantiveValue(null)).toBe(false);
    expect(hasSubstantiveValue(undefined)).toBe(false);
  });

  it('rejects numbers and booleans, including truthy ones', () => {
    for (const value of [0, 1, 123, -1, Number.NaN, Number.POSITIVE_INFINITY, true, false]) {
      expect(hasSubstantiveValue(value)).toBe(false);
    }
  });

  it('rejects empty arrays and objects', () => {
    expect(hasSubstantiveValue([])).toBe(false);
    expect(hasSubstantiveValue({})).toBe(false);
  });

  it('accepts nested arrays and objects that contain a substantive string at any depth', () => {
    expect(hasSubstantiveValue(['', 'kept'])).toBe(true);
    expect(hasSubstantiveValue({ a: { b: [[' ', { c: 'deep' }]] } })).toBe(true);
  });

  it('rejects nested arrays and objects holding only blank strings, numbers, booleans or null', () => {
    expect(hasSubstantiveValue([['  '], [], [null]])).toBe(false);
    expect(hasSubstantiveValue({ a: { b: [1, true, undefined] }, c: '' })).toBe(false);
  });

  it('terminates on cyclic objects and arrays without a substantive string', () => {
    const cyclic: Record<string, unknown> = { blank: '  ' };
    cyclic.self = cyclic;
    expect(hasSubstantiveValue(cyclic)).toBe(false);

    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray, { back: cyclicArray });
    expect(hasSubstantiveValue(cyclicArray)).toBe(false);
  });

  it('still finds a substantive string reachable from a cyclic object', () => {
    const a: Record<string, unknown> = {};
    const b: Record<string, unknown> = { a };
    a.b = b;
    b.text = 'found';
    expect(hasSubstantiveValue(a)).toBe(true);
  });

  it('treats an object already in the seen set as non-substantive', () => {
    const shared = { text: 'shared' };
    expect(hasSubstantiveValue(shared, new Set<object>([shared]))).toBe(false);
  });
});

describe('extractEvidence', () => {
  it('extracts every body and meta evidence field that is an own defined property', () => {
    const payload: Record<string, unknown> = {};
    for (const field of [...BODY_EVIDENCE_FIELDS, ...META_EVIDENCE_FIELDS]) payload[field] = `v:${field}`;
    const evidence = extractEvidence(payload);
    expect(Object.keys(evidence)).toEqual([...BODY_EVIDENCE_FIELDS, ...META_EVIDENCE_FIELDS]);
    expect(evidence).toEqual(payload);
  });

  it('drops unknown fields', () => {
    expect(extractEvidence({ title: 'Policy', id: 'x', statement: 'Use Graph' })).toEqual({ statement: 'Use Graph' });
  });

  it('drops fields whose value is undefined but keeps other falsy values as-is', () => {
    const evidence = extractEvidence({ content: undefined, statement: null, notes: '', summary: 0, decision: false });
    expect(evidence).toEqual({ statement: null, notes: '', summary: 0, decision: false });
    expect(Object.hasOwn(evidence, 'content')).toBe(false);
  });

  it('ignores evidence fields inherited through the prototype chain', () => {
    const proto = { content: 'inherited', source_pointer: 'inherited://ptr' };
    const payload = Object.create(proto) as Record<string, unknown>;
    payload.rationale = 'own';
    expect(payload.content).toBe('inherited');
    expect(extractEvidence(payload)).toEqual({ rationale: 'own' });
  });

  it('keeps the original value references without copying', () => {
    const provenance = { by: 'agent' };
    const evidence = extractEvidence({ provenance });
    expect(evidence.provenance).toBe(provenance);
  });

  it('returns an empty object for an empty payload', () => {
    expect(extractEvidence({})).toEqual({});
  });
});

describe('bodyEvidenceFields', () => {
  it('returns substantive body fields in BODY_EVIDENCE_FIELDS order, not insertion order', () => {
    const evidence: RetrievalEvidence = { notes: 'n', content: 'c', summary: 's', statement: 't' };
    expect(bodyEvidenceFields(evidence)).toEqual(['content', 'statement', 'summary', 'notes']);
  });

  it('returns every body field when all are substantive', () => {
    const evidence: RetrievalEvidence = {};
    for (const field of BODY_EVIDENCE_FIELDS) evidence[field] = 'x';
    expect(bodyEvidenceFields(evidence)).toEqual([...BODY_EVIDENCE_FIELDS]);
  });

  it('never counts source_pointer, provenance or review_promise as body', () => {
    const evidence: RetrievalEvidence = {
      source_pointer: 'https://example.test/x',
      provenance: { by: 'agent' },
      review_promise: 'review next week',
    };
    expect(bodyEvidenceFields(evidence)).toEqual([]);
  });

  it('excludes whitespace-only, empty, null, number and boolean body values', () => {
    const evidence: RetrievalEvidence = {
      content: '   ', statement: '', decision: null, rationale: 42, body: true,
      markdown: [], body_summary: {}, summary: { nested: ['\t'] }, description: 'kept',
    };
    expect(bodyEvidenceFields(evidence)).toEqual(['description']);
  });

  it('accepts nested structured body values and handles cyclic ones', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const evidence: RetrievalEvidence = { decision: { items: ['adopt'] }, rationale: cyclic };
    expect(bodyEvidenceFields(evidence)).toEqual(['decision']);
  });

  it('works end to end with extractEvidence output', () => {
    const evidence = extractEvidence({
      statement: 'Use Graph as SSOT', rationale: '  ', source_pointer: 'https://example.test/d', title: 'Policy',
    });
    expect(bodyEvidenceFields(evidence)).toEqual(['statement']);
  });
});
