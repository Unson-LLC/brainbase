import { describe, it, expect } from 'vitest';

import {
  CONSTRAINT_FRAME_CAPABILITY,
  JUDGMENT_FRAME_KINDS,
  JUDGMENT_FRAME_ROLE_BY_KIND,
  LEGACY_JUDGMENT_FRAME_KINDS,
} from '../src/judgment-frame-kinds.js';

describe('judgment frame kinds', () => {
  it('keeps the three legacy kinds and adds only constraint', () => {
    expect(LEGACY_JUDGMENT_FRAME_KINDS).toEqual(['philosophy', 'objective', 'model']);
    expect(JUDGMENT_FRAME_KINDS).toEqual([...LEGACY_JUDGMENT_FRAME_KINDS, 'constraint']);
  });

  it('has no duplicate kinds in either list', () => {
    for (const kinds of [LEGACY_JUDGMENT_FRAME_KINDS, JUDGMENT_FRAME_KINDS]) {
      expect(new Set(kinds).size).toBe(kinds.length);
    }
  });

  it('maps every current kind and no other keys', () => {
    expect(new Set(Object.keys(JUDGMENT_FRAME_ROLE_BY_KIND))).toEqual(new Set(JUDGMENT_FRAME_KINDS));
  });

  it('assigns the expected evaluation role to each kind', () => {
    expect(JUDGMENT_FRAME_ROLE_BY_KIND).toStrictEqual({
      philosophy: 'constraint',
      objective: 'criterion',
      model: 'prediction',
      constraint: 'constraint',
    });
  });

  it('exposes the constraint capability identifier', () => {
    expect(CONSTRAINT_FRAME_CAPABILITY).toBe('judgment.frame.constraint');
  });
});
