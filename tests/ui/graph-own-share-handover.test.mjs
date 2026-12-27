import { describe, expect, it } from 'vitest';
import { ownShareHandoverText } from '../../ui/graph-own-share.js';

describe('ownShareHandoverText', () => {
  it('returns null without a handover or a nonblank graph ID', () => {
    expect(ownShareHandoverText(null)).toBeNull();
    expect(ownShareHandoverText({ createdAt: '2026-03-04T05:06:07' })).toBeNull();
    expect(ownShareHandoverText({ graphId: '  ' })).toBeNull();
  });

  it('shows an unknown date when createdAt is missing', () => {
    expect(ownShareHandoverText({ graphId: 'snapshot-1' })).toBe(
      '日時不明 に自分のBrainbaseから持ち込み',
    );
  });

  it('shows the local handover date and time to the minute', () => {
    const handover = { graphId: 'snapshot-1', createdAt: '2026-03-04T05:06:07' };
    expect(ownShareHandoverText(handover)).toBe(
      '2026-03-04 05:06 に自分のBrainbaseから持ち込み',
    );
  });
});
