import { describe, it, expect } from 'vitest';

import {
  createCanonicalTaskPrincipal,
  normalizeCanonicalTaskPrincipal,
  principalNamespace,
} from '../src/canonical-task-principal.js';

describe('normalizeCanonicalTaskPrincipal', () => {
  it.each(['person', 'service', 'internal'])('lowercases %s and preserves ID case and spaces', (type) => {
    const principal = normalizeCanonicalTaskPrincipal({ type: type.toUpperCase(), id: ' Cafe\u0301 ' });
    expect(principal).toEqual({ type, id: ' Café ' });
  });

  it.each([' person', 'person ', '', 'unknown'])('rejects type "%s" without trimming', (type) => {
    expect(() => normalizeCanonicalTaskPrincipal({ type, id: 'a' })).toThrow('type is invalid');
  });

  it.each([null, undefined, {}])('rejects missing type in %j', (input) => {
    expect(() => normalizeCanonicalTaskPrincipal(input)).toThrow('type is invalid');
  });

  it.each(['', null, undefined])('rejects empty ID %j', (id) => {
    expect(() => normalizeCanonicalTaskPrincipal({ type: 'person', id })).toThrow('id is required');
  });

  it('preserves a space-only ID but rejects a tab', () => {
    expect(normalizeCanonicalTaskPrincipal({ type: 'person', id: ' ' }).id).toBe(' ');
    expect(() => normalizeCanonicalTaskPrincipal({ type: 'person', id: '\t' })).toThrow('control characters');
  });
});

describe('createCanonicalTaskPrincipal', () => {
  const ids = { personId: ' Person ', serviceId: ' Service ', internalId: ' Internal ' };

  it.each([
    ['bearer', 'person', ' Person '],
    ['session', 'person', ' Person '],
    ['service-token', 'service', ' Service '],
    ['internal', 'internal', ' Internal '],
  ])('selects only the ID for %s', (authSource, type, id) => {
    expect(createCanonicalTaskPrincipal({ authSource, ...ids })).toEqual({ type, id });
  });

  it.each(['Bearer', ' session', 'service-token ', '', undefined])('rejects auth source %j', (authSource) => {
    expect(() => createCanonicalTaskPrincipal({ authSource, ...ids })).toThrow('trusted authentication');
  });

  it.each([
    { authSource: 'bearer', personId: '' },
    { authSource: 'service-token', serviceId: '' },
    { authSource: 'internal', internalId: '' },
  ])('does not fall back to another ID for $authSource', (input) => {
    expect(() => createCanonicalTaskPrincipal({ ...ids, ...input })).toThrow('id is required');
  });

  it('requires a person ID for session authentication', () => {
    expect(() => createCanonicalTaskPrincipal({ authSource: 'session', personId: '' }))
      .toThrow('trusted authentication');
  });
});

describe('principalNamespace', () => {
  it.each(['person', 'service', 'internal'] as const)('encodes the %s type and NFC ID in the v1 namespace', (type) => {
    const namespace = principalNamespace({ type, id: 'Cafe\u0301' });
    expect(namespace).toBe(principalNamespace({ type, id: 'Café' }));
    expect(namespace).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    const payload = Buffer.from(namespace.slice(3), 'base64url').toString('utf8');
    expect(JSON.parse(payload)).toEqual({ type, id: 'Café' });
  });

  it('distinguishes case and surrounding spaces in IDs', () => {
    const namespaces = ['A', 'a', ' A', 'A '].map(id => principalNamespace({ type: 'person', id }));
    expect(new Set(namespaces).size).toBe(namespaces.length);
  });

  it('rejects an empty ID before encoding', () => {
    expect(() => principalNamespace({ type: 'person', id: '' })).toThrow('id is required');
  });
});
