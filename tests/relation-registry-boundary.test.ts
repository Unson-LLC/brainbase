import { describe, expect, it } from 'vitest';
import { canonicalRelationRegistry, getCanonicalRelation } from '../src/relation-registry.js';

// Boundary cases for getCanonicalRelation that tests/relation-registry.test.ts does not cover:
// the empty string, whitespace and case variants of known IDs, and the exact error message.
describe('getCanonicalRelation boundary inputs', () => {
  it('rejects the empty string and names it as "" in the error', () => {
    expect(() => getCanonicalRelation('')).toThrow(
      new Error('ONTOLOGY-RELATION-UNKNOWN: unsupported canonical relation ""')
    );
  });

  it('rejects whitespace-only input without trimming it to empty', () => {
    expect(() => getCanonicalRelation(' ')).toThrow(
      new Error('ONTOLOGY-RELATION-UNKNOWN: unsupported canonical relation " "')
    );
    expect(() => getCanonicalRelation('\t\n')).toThrow(
      new Error('ONTOLOGY-RELATION-UNKNOWN: unsupported canonical relation "\\t\\n"')
    );
  });

  it('does not trim surrounding whitespace from a known relation ID', () => {
    for (const input of [' member_of', 'member_of ', ' governs\n']) {
      expect(() => getCanonicalRelation(input)).toThrow(/^ONTOLOGY-RELATION-UNKNOWN: /);
    }
  });

  it('matches relation IDs case-sensitively', () => {
    for (const input of ['MEMBER_OF', 'Member_Of', 'Supersedes', 'OWNED_BY']) {
      expect(() => getCanonicalRelation(input)).toThrow(/^ONTOLOGY-RELATION-UNKNOWN: /);
    }
  });

  it('does not accept dashed or spaced spellings of underscore IDs', () => {
    for (const input of ['member-of', 'member of', 'participatesin', 'related_to_']) {
      expect(() => getCanonicalRelation(input)).toThrow(/^ONTOLOGY-RELATION-UNKNOWN: /);
    }
  });

  it('JSON-quotes unknown values in the message so quotes and backslashes stay readable', () => {
    expect(() => getCanonicalRelation('say "hi"')).toThrow(
      new Error('ONTOLOGY-RELATION-UNKNOWN: unsupported canonical relation "say \\"hi\\""')
    );
    expect(() => getCanonicalRelation('a\\b')).toThrow(
      new Error('ONTOLOGY-RELATION-UNKNOWN: unsupported canonical relation "a\\\\b"')
    );
  });

  it('keeps the registry unchanged after rejecting unknown and empty IDs', () => {
    const before = Object.keys(canonicalRelationRegistry).sort();
    for (const input of ['', ' ', 'unknown_relation']) {
      expect(() => getCanonicalRelation(input)).toThrow();
    }
    expect(Object.keys(canonicalRelationRegistry).sort()).toEqual(before);
    expect(Object.prototype.hasOwnProperty.call(canonicalRelationRegistry, '')).toBe(false);
  });

  it('returns the same frozen definition object for every exact known ID', () => {
    for (const [id, definition] of Object.entries(canonicalRelationRegistry)) {
      const resolved = getCanonicalRelation(id);
      expect(resolved).toBe(definition);
      expect(resolved.id).toBe(id);
      expect(Object.isFrozen(resolved)).toBe(true);
    }
  });
});
