import { describe, expect, it } from 'vitest';
import { evaluateMemoryScope } from '../src/memory-scope-policy.js';
import {
  calculateDraftExpiry, evaluateTierReads, shadowTierReads, type TierReadInput
} from '../src/tier-ttl-ai-read-gate.js';

const now = '2026-01-01T00:00:00.000Z';
function active(id = 'a'): TierReadInput {
  return { id, status: 'active', promotion_tier: 3, integrityPassed: true, scope: { id, allowed: true } };
}
const draft = { ...active(), status: 'draft', promotion_tier: 4, expires_at: now };
function decide(patch: Record<string, unknown>, time = now) {
  return evaluateTierReads([{ ...active(), ...patch }], time)[0];
}

describe('draft expiry', () => {
  it('uses provisional 30 and 90 day durations and accepts per-kind overrides', () => {
    expect(calculateDraftExpiry(now, 'personal_trial')).toEqual({ expires_at: '2026-01-31T00:00:00.000Z' });
    expect(calculateDraftExpiry(now, 'organization_promotion_pending')).toEqual({ expires_at: '2026-04-01T00:00:00.000Z' });
    expect(calculateDraftExpiry(now, 'personal_trial', { personal_trial: 1 }))
      .toEqual({ expires_at: '2026-01-02T00:00:00.000Z' });
  });

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, undefined, null])('rejects override %s', days => {
    expect(calculateDraftExpiry(now, 'personal_trial', { personal_trial: days as number }))
      .toEqual({ reason: 'invalid_ttl' });
  });

  it('rejects unknown kinds', () => {
    expect(calculateDraftExpiry(now, 'unknown' as never)).toEqual({ reason: 'invalid_kind' });
  });

  it.each([
    ['2025-12-31T23:59:59.999Z', 'draft'],
    [now, 'expired'],
    ['2026-01-01T09:00:00+09:00', 'expired'],
    ['2026-01-01T00:00:00.001Z', 'expired']
  ])('keeps both draft tiers unreadable at %s', (time, reason) => {
    for (const promotion_tier of [4, 5]) {
      expect(decide({ ...draft, promotion_tier, ai_readable: true }, time))
        .toMatchObject({ ai_readable: false, candidate: false, reason });
    }
  });

  it.each([null, undefined, NaN, 0, '', 'bad', '2026-02-30T00:00:00Z', '2026-01-01T00:00:00',
    '2026-01-01T00:00:00.0001Z'])('rejects invalid timestamps %s', value => {
    expect(calculateDraftExpiry(value as string, 'personal_trial')).toEqual({ reason: 'invalid_created_at' });
    expect(evaluateTierReads([active()], value as string)[0]).toMatchObject({ candidate: false, reason: 'invalid_now' });
    expect(decide({ ...draft, expires_at: value })).toMatchObject({ candidate: false, reason: 'invalid_expires_at' });
  });
});

describe('tier and authority', () => {
  it.each([undefined, null, NaN, 'unknown', false, 0, '3', 1.5, 6, Infinity])('rejects invalid metadata %s', value => {
    expect(decide({ status: value })).toMatchObject({ candidate: false, reason: 'invalid_status' });
    expect(decide({ promotion_tier: value })).toMatchObject({ candidate: false, reason: 'invalid_tier' });
    expect(decide({ integrityPassed: value })).toMatchObject({ candidate: false, reason: 'integrity_unverified' });
    expect(decide({ promotion_tier: 1, publicationOrAdoptionVerified: value }))
      .toMatchObject({ candidate: false, reason: 'approval_unverified' });
  });

  it('requires consistent status and permanent active records', () => {
    expect(decide({ status: 'retired' }).reason).toBe('retired');
    expect(decide({ status: 'draft' }).reason).toBe('tier_status_mismatch');
    expect(decide({ promotion_tier: 5 }).reason).toBe('tier_status_mismatch');
    expect(decide({ expires_at: now }).reason).toBe('unexpected_expiry');
    expect(decide({})).toMatchObject({ ai_readable: true, candidate: true });
  });

  it.each([1, 2])('requires verified adoption or publication for tier %i', promotion_tier => {
    expect(decide({ promotion_tier }).candidate).toBe(false);
    expect(decide({ promotion_tier, publicationOrAdoptionVerified: true }).candidate).toBe(true);
  });

  it.each([null, undefined, {}, { id: 'other', allowed: true },
    ...[null, undefined, NaN, 1, 'true'].map(allowed => ({ id: 'a', allowed }))])('rejects unverifiable scope %j', scope => {
    expect(decide({ scope })).toMatchObject({ ai_readable: true, baseline: false, candidate: false, reason: 'scope_unverified' });
  });

  it('respects the existing scope policy', () => {
    const row = { id: 'a', payload: { visibility: 'team' } };
    const context = { person_id: 'p', roles: ['member'], project_codes: ['project'], clearance: ['internal'] };
    expect(decide({ scope: evaluateMemoryScope(row, context) }).candidate).toBe(true);
    expect(decide({ scope: evaluateMemoryScope(row) }))
      .toMatchObject({ ai_readable: true, candidate: false, reason: 'scope_denied' });
  });
});

describe('revision snapshot and opt-in shadow evaluation', () => {
  it('denies every replaced record even when the newest revision is outside scope', () => {
    const rows = [{ ...active('c'), supersedes: ['b'], scope: { id: 'c', allowed: false } },
      active(), { ...active('b'), supersedes: ['a'] }];
    expect(evaluateTierReads(rows, now).map(d => d.reason)).toEqual(['scope_denied', 'superseded', 'superseded']);
  });

  it.each([null, 'a', 42, [''], ['missing'], [null], [NaN]].map(supersedes => ({ supersedes })))(
    'rejects invalid links $supersedes', patch => {
      expect(decide(patch)).toMatchObject({ candidate: false, reason: 'invalid_supersedes' });
    });

  it('rejects duplicate targets but accepts a single replacement of multiple records', () => {
    const rows = [active(), active('b')];
    const replacement = { ...active('c'), supersedes: ['a', 'b'] };
    expect(evaluateTierReads([...rows, replacement], now).map(d => d.reason))
      .toEqual(['superseded', 'superseded', 'eligible']);
    replacement.supersedes.push('a');
    expect(evaluateTierReads([...rows, replacement], now).every(d => d.reason === 'invalid_supersedes')).toBe(true);
  });

  it('rejects self-references, ambiguous identities and cycles', () => {
    expect(decide({ supersedes: ['a'] }).reason).toBe('self_supersedes');
    expect(evaluateTierReads([active(), active()], now)[0].reason).toBe('invalid_id');
    expect(evaluateTierReads([{ ...active(), supersedes: ['b'] }, { ...active('b'), supersedes: ['a'] }], now)
      .every(d => !d.candidate)).toBe(true);
  });

  it('defaults off and counts only new blocks without changing baseline or input', () => {
    const rows = [active('allowed'), draft, { ...draft, id: 'b', scope: { id: 'b', allowed: true } },
      { ...active('c'), status: 'retired' }, { ...active('d'), scope: { id: 'd', allowed: false } }];
    const before = structuredClone(rows);
    expect(shadowTierReads(rows, now)).toEqual({ decisions: [], blocked: 0, byReason: {} });
    const result = shadowTierReads(rows, now, true);
    expect(result).toMatchObject({ blocked: 3, byReason: { expired: 2, retired: 1 } });
    expect(result.decisions.map(d => d.baseline)).toEqual([true, true, true, true, false]);
    expect(result.decisions.map(d => d.candidate)).toEqual([true, false, false, false, false]);
    expect(rows).toEqual(before);
  });
});
