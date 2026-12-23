import { describe, expect, it } from 'vitest';

import {
  JUDGMENT_FRAME_KINDS,
  JUDGMENT_FRAME_ROLE_BY_KIND,
  LEGACY_JUDGMENT_FRAME_KINDS,
} from '../src/judgment-frame-kinds.js';

describe('judgment frame kinds are frozen', () => {
  it.each([
    ['LEGACY_JUDGMENT_FRAME_KINDS', LEGACY_JUDGMENT_FRAME_KINDS],
    ['JUDGMENT_FRAME_KINDS', JUDGMENT_FRAME_KINDS],
    ['JUDGMENT_FRAME_ROLE_BY_KIND', JUDGMENT_FRAME_ROLE_BY_KIND],
  ])('%s', (_name, value) => {
    expect(Object.isFrozen(value)).toBe(true);
  });
});
