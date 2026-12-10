import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';

import {
  canonicalKnowledgeEventJson,
  KNOWLEDGE_EVENT_CONTRACT_VERSION,
  KNOWLEDGE_EVENT_REQUIRED_FIELDS,
  KnowledgeEventContractError,
  knowledgeEventFingerprint,
  knowledgeEventIdentity,
  knowledgeEventSha256,
  normalizeKnowledgeEvent,
  sameKnowledgeEventIdentity
} from '../src/knowledge-event.js';

const BODY_HASH = 'a'.repeat(64);

function validEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: KNOWLEDGE_EVENT_CONTRACT_VERSION,
    event_id: 'evt-1',
    occurred_at: '2026-12-01T00:00:00.000Z',
    captured_at: '2026-12-01T00:05:00+09:00',
    source: { kind: 'meeting', id: 'mtg-1' },
    subject: { type: 'decision', id: 'dec-1' },
    decision_authority: 'owner',
    applicability_scope: { project: 'brainbase' },
    permission_snapshot: { visibility: 'private', grants: ['per_1'] },
    source_pointer: 'mtg-1#L10',
    body_hash: BODY_HASH,
    parent_episode_id: 'ep-1',
    ...overrides
  };
}

function contractError(fn: () => unknown): KnowledgeEventContractError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(KnowledgeEventContractError);
    return error as KnowledgeEventContractError;
  }
  throw new Error('expected KnowledgeEventContractError');
}

describe('knowledge-event contract constants', () => {
  it('exposes the v1 version and the twelve required envelope fields', () => {
    expect(KNOWLEDGE_EVENT_CONTRACT_VERSION).toBe('knowledge_event.v1');
    expect(KNOWLEDGE_EVENT_REQUIRED_FIELDS).toEqual([
      'schema_version',
      'event_id',
      'occurred_at',
      'captured_at',
      'source',
      'subject',
      'decision_authority',
      'applicability_scope',
      'permission_snapshot',
      'source_pointer',
      'body_hash',
      'parent_episode_id'
    ]);
  });
});

describe('KnowledgeEventContractError', () => {
  it('carries code, field, name and a default message', () => {
    const error = new KnowledgeEventContractError('subject');
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('knowledge_event_invalid');
    expect(error.field).toBe('subject');
    expect(error.name).toBe('KnowledgeEventContractError');
    expect(error.message).toBe('knowledge_event.v1 field is required: subject');
  });

  it('accepts a custom message', () => {
    expect(new KnowledgeEventContractError('x', 'custom').message).toBe('custom');
  });
});

describe('canonicalKnowledgeEventJson', () => {
  it('sorts object keys recursively regardless of insertion order', () => {
    const a = { b: 1, a: { d: [1, { z: 1, y: 2 }], c: 'x' } };
    const b = { a: { c: 'x', d: [1, { y: 2, z: 1 }] }, b: 1 };
    expect(canonicalKnowledgeEventJson(a)).toBe('{"a":{"c":"x","d":[1,{"y":2,"z":1}]},"b":1}');
    expect(canonicalKnowledgeEventJson(b)).toBe(canonicalKnowledgeEventJson(a));
  });

  it('keeps array order and serializes primitives like JSON.stringify', () => {
    expect(canonicalKnowledgeEventJson([3, 1, 2])).toBe('[3,1,2]');
    expect(canonicalKnowledgeEventJson('s"q')).toBe('"s\\"q"');
    expect(canonicalKnowledgeEventJson(null)).toBe('null');
    expect(canonicalKnowledgeEventJson(true)).toBe('true');
    expect(canonicalKnowledgeEventJson(1.5)).toBe('1.5');
    expect(canonicalKnowledgeEventJson({})).toBe('{}');
    expect(canonicalKnowledgeEventJson([])).toBe('[]');
  });
});

describe('knowledgeEventSha256', () => {
  it('returns the lowercase hex SHA-256 of the UTF-8 input', () => {
    expect(knowledgeEventSha256('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(knowledgeEventSha256('記憶')).toBe(createHash('sha256').update('記憶', 'utf8').digest('hex'));
    expect(knowledgeEventSha256('abc')).toMatch(/^[a-f0-9]{64}$/u);
  });
});

describe('normalizeKnowledgeEvent', () => {
  it('returns a deep copy of a valid event, extra fields included', () => {
    const input = validEvent({ organization_id: 'org-1', extra: { nested: [1, { k: 'v' }] } });
    const result = normalizeKnowledgeEvent(input);
    expect(result).toEqual(input);
    expect(result).not.toBe(input);
    expect(result.permission_snapshot).not.toBe(input.permission_snapshot);
    expect((result.extra as { nested: unknown[] }).nested).not.toBe((input.extra as { nested: unknown[] }).nested);

    (result.permission_snapshot as { grants: string[] }).grants.push('per_2');
    expect((input.permission_snapshot as { grants: string[] }).grants).toEqual(['per_1']);
  });

  it('accepts a sha256:-prefixed body hash', () => {
    expect(normalizeKnowledgeEvent(validEvent({ body_hash: `sha256:${BODY_HASH}` })).body_hash).toBe(`sha256:${BODY_HASH}`);
  });

  it.each([null, undefined, 'event', 42, [validEvent()]])('rejects a non-object event: %j', (value) => {
    const error = contractError(() => normalizeKnowledgeEvent(value));
    expect(error.field).toBe('event');
    expect(error.message).toBe('knowledge event must be an object');
  });

  describe.each(KNOWLEDGE_EVENT_REQUIRED_FIELDS.map((field) => [field]))('required field %s', (field) => {
    it.each([
      ['missing', undefined],
      ['null', null],
      ['empty string', '']
    ])('rejects %s', (_label, value) => {
      const event = validEvent();
      if (value === undefined) delete event[field];
      else event[field] = value;
      const error = contractError(() => normalizeKnowledgeEvent(event));
      expect(error.field).toBe(field);
      expect(error.message).toBe(`knowledge_event.v1 field is required: ${field}`);
    });
  });

  it('reports the first missing field in declared order', () => {
    const event = validEvent();
    delete event.subject;
    delete event.event_id;
    expect(contractError(() => normalizeKnowledgeEvent(event)).field).toBe('event_id');
  });

  it('treats falsy-but-present values (0, false) as present', () => {
    const result = normalizeKnowledgeEvent(validEvent({ decision_authority: 0, applicability_scope: false }));
    expect(result.decision_authority).toBe(0);
    expect(result.applicability_scope).toBe(false);
  });

  it('rejects an unknown schema_version', () => {
    const error = contractError(() => normalizeKnowledgeEvent(validEvent({ schema_version: 'knowledge_event.v2' })));
    expect(error.field).toBe('schema_version');
    expect(error.message).toBe('schema_version must be knowledge_event.v1');
  });

  it.each([['whitespace', '   '], ['number', 7], ['object', { id: 'x' }]])('rejects event_id that is %s', (_label, value) => {
    const error = contractError(() => normalizeKnowledgeEvent(validEvent({ event_id: value })));
    expect(error.field).toBe('event_id');
    expect(error.message).toBe('event_id must be a non-empty string');
  });

  describe.each([['occurred_at'], ['captured_at']])('%s', (field) => {
    it.each([['unparseable string', 'not-a-date'], ['number', 1733011200000], ['object', { at: 'x' }]])(
      'rejects %s',
      (_label, value) => {
        const error = contractError(() => normalizeKnowledgeEvent(validEvent({ [field]: value })));
        expect(error.field).toBe(field);
        expect(error.message).toBe(`${field} must be an ISO timestamp`);
      }
    );

    it('accepts a date-only ISO string', () => {
      expect(normalizeKnowledgeEvent(validEvent({ [field]: '2026-12-01' }))[field]).toBe('2026-12-01');
    });
  });

  it.each([
    ['too short', 'a'.repeat(63)],
    ['too long', 'a'.repeat(65)],
    ['uppercase hex', 'A'.repeat(64)],
    ['non-hex', 'g'.repeat(64)],
    ['wrong prefix', `sha1:${BODY_HASH}`],
    ['number', 123]
  ])('rejects body_hash that is %s', (_label, value) => {
    const error = contractError(() => normalizeKnowledgeEvent(validEvent({ body_hash: value })));
    expect(error.field).toBe('body_hash');
    expect(error.message).toBe('body_hash must be a SHA-256 digest');
  });
});

describe('knowledgeEventIdentity', () => {
  it('keeps only identity fields that are defined', () => {
    const identity = knowledgeEventIdentity(validEvent({ organization_id: 'org-1', venue: undefined, note: 'ignored' }));
    expect(identity).toEqual({
      body_hash: BODY_HASH,
      source_pointer: 'mtg-1#L10',
      subject: { type: 'decision', id: 'dec-1' },
      decision_authority: 'owner',
      applicability_scope: { project: 'brainbase' },
      permission_snapshot: { visibility: 'private', grants: ['per_1'] },
      parent_episode_id: 'ep-1',
      organization_id: 'org-1'
    });
    expect(identity).not.toHaveProperty('event_id');
    expect(identity).not.toHaveProperty('occurred_at');
    expect(identity).not.toHaveProperty('venue');
  });

  it('keeps optional identity fields that are null', () => {
    expect(knowledgeEventIdentity(validEvent({ sensitivity: null }))).toHaveProperty('sensitivity', null);
  });

  it('throws the same contract error as normalization for invalid input', () => {
    expect(contractError(() => knowledgeEventIdentity(validEvent({ body_hash: 'x' }))).field).toBe('body_hash');
  });
});

describe('knowledgeEventFingerprint', () => {
  it('is the SHA-256 of the canonical identity JSON', () => {
    const event = validEvent();
    expect(knowledgeEventFingerprint(event)).toBe(
      knowledgeEventSha256(canonicalKnowledgeEventJson(knowledgeEventIdentity(event)))
    );
  });

  it('ignores non-identity fields and key order', () => {
    const base = knowledgeEventFingerprint(validEvent());
    const reordered = Object.fromEntries(Object.entries(validEvent()).reverse());
    expect(knowledgeEventFingerprint(reordered)).toBe(base);
    expect(knowledgeEventFingerprint(validEvent({ event_id: 'evt-2', captured_at: '2027-01-01T00:00:00Z' }))).toBe(base);
  });

  it.each([
    ['body_hash', 'b'.repeat(64)],
    ['subject', { type: 'decision', id: 'dec-2' }],
    ['organization_id', 'org-1'],
    ['role_min', 'member']
  ])('changes when identity field %s changes', (field, value) => {
    expect(knowledgeEventFingerprint(validEvent({ [field]: value }))).not.toBe(knowledgeEventFingerprint(validEvent()));
  });
});

describe('sameKnowledgeEventIdentity', () => {
  it('is true for events differing only in non-identity fields or key order', () => {
    const left = validEvent();
    const right = { ...validEvent({ event_id: 'evt-9' }), permission_snapshot: { grants: ['per_1'], visibility: 'private' } };
    expect(sameKnowledgeEventIdentity(left, right)).toBe(true);
  });

  it('is false when an identity field differs', () => {
    expect(sameKnowledgeEventIdentity(validEvent(), validEvent({ source_pointer: 'mtg-1#L11' }))).toBe(false);
    expect(sameKnowledgeEventIdentity(validEvent(), validEvent({ venue: 'slack' }))).toBe(false);
  });

  it('is false instead of throwing when either side is invalid', () => {
    expect(sameKnowledgeEventIdentity(validEvent(), null)).toBe(false);
    expect(sameKnowledgeEventIdentity({}, validEvent())).toBe(false);
    expect(sameKnowledgeEventIdentity(validEvent({ body_hash: 'x' }), validEvent({ body_hash: 'x' }))).toBe(false);
  });
});
