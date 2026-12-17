import { describe, expect, it } from 'vitest';

import {
  CONSTRAINT_FRAME_CAPABILITY,
  JUDGMENT_FRAME_KINDS,
  JUDGMENT_FRAME_ROLE_BY_KIND,
  LEGACY_JUDGMENT_FRAME_KINDS,
} from '../src/judgment-frame-kinds.js';

const VALID_ROLES = ['constraint', 'criterion', 'prediction'] as const;

describe('judgment-frame-kinds', () => {
  it('フレーム種別の定数と能力名を公開する', () => {
    expect(CONSTRAINT_FRAME_CAPABILITY).toBe('judgment.frame.constraint');
    expect(LEGACY_JUDGMENT_FRAME_KINDS).toEqual(['philosophy', 'objective', 'model']);
    expect(JUDGMENT_FRAME_KINDS).toEqual(['philosophy', 'objective', 'model', 'constraint']);
  });

  it('レガシー種別と現行種別の関係を保ち、重複を含まない', () => {
    const legacyKinds = [...LEGACY_JUDGMENT_FRAME_KINDS];
    const currentKinds = [...JUDGMENT_FRAME_KINDS];

    expect(legacyKinds.length).toBeGreaterThan(0);
    expect(new Set(legacyKinds).size).toBe(legacyKinds.length);
    expect(new Set(currentKinds).size).toBe(currentKinds.length);

    expect(currentKinds.slice(0, legacyKinds.length)).toEqual(legacyKinds);
    expect(currentKinds.length).toBe(legacyKinds.length + 1);
    expect(currentKinds.filter((kind) => !legacyKinds.includes(kind))).toEqual(['constraint']);
    expect(legacyKinds).not.toContain('constraint');

    for (const kind of legacyKinds) {
      expect(currentKinds).toContain(kind);
    }
  });

  it('全フレーム種別がロール対応表に過不足なく載る', () => {
    const mappedKinds = Object.keys(JUDGMENT_FRAME_ROLE_BY_KIND);

    expect(mappedKinds).toHaveLength(JUDGMENT_FRAME_KINDS.length);
    expect(new Set(mappedKinds).size).toBe(mappedKinds.length);
    expect([...mappedKinds].sort()).toEqual([...JUDGMENT_FRAME_KINDS].sort());

    for (const kind of JUDGMENT_FRAME_KINDS) {
      expect(Object.prototype.hasOwnProperty.call(JUDGMENT_FRAME_ROLE_BY_KIND, kind)).toBe(true);
      expect(VALID_ROLES).toContain(JUDGMENT_FRAME_ROLE_BY_KIND[kind]);
    }
  });

  it('フレーム種別ごとのロールを固定する', () => {
    expect(JUDGMENT_FRAME_ROLE_BY_KIND).toEqual({
      philosophy: 'constraint',
      objective: 'criterion',
      model: 'prediction',
      constraint: 'constraint',
    });
    expect(LEGACY_JUDGMENT_FRAME_KINDS.map((kind) => JUDGMENT_FRAME_ROLE_BY_KIND[kind]))
      .toEqual(['constraint', 'criterion', 'prediction']);
    expect(JUDGMENT_FRAME_ROLE_BY_KIND.constraint).toBe(JUDGMENT_FRAME_ROLE_BY_KIND.philosophy);
  });

  it('定義済みの一覧と対応表は凍結されている', () => {
    expect(Object.isFrozen(LEGACY_JUDGMENT_FRAME_KINDS)).toBe(true);
    expect(Object.isFrozen(JUDGMENT_FRAME_KINDS)).toBe(true);
    expect(Object.isFrozen(JUDGMENT_FRAME_ROLE_BY_KIND)).toBe(true);
  });
});
