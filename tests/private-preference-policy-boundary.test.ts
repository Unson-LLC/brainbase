import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivatePreferencePolicy, type PrivatePreferenceCandidate } from '../src/private-preference-policy.js';

function candidate(owner: string): PrivatePreferenceCandidate {
  return {
    cognitive_type: 'preference',
    visibility: 'owner',
    sensitivity: 'internal',
    agency_level: 'read-only',
    owner_person_id: owner,
    actor_person_id: owner,
    redaction_status: 'none',
    id: `preference-${owner}`,
    body: 'Use short paragraphs.',
    confidence: 1,
  };
}

const allowed = { applies: true, reason: 'private-preference-auto-promote' };
const limited = { applies: false, reason: 'daily-rate-limit-exceeded' };

describe('PrivatePreferencePolicy rolling 24-hour limit', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('allows the last slot and restores only the oldest slot just past 24 hours', () => {
    const policy = new PrivatePreferencePolicy({ dailyLimit: 2 });
    const preference = candidate('alice');
    policy.recordPromote('alice');

    vi.setSystemTime(new Date('2026-01-01T13:00:00.000Z'));
    expect(policy.applies(preference)).toEqual(allowed);
    policy.recordPromote('alice');
    expect(policy.currentDailyCount('alice')).toBe(2);
    expect(policy.applies(preference)).toEqual(limited);

    vi.setSystemTime(new Date('2026-01-02T12:00:00.000Z'));
    expect(policy.applies(preference)).toEqual(limited);

    vi.setSystemTime(new Date('2026-01-02T12:00:00.001Z'));
    expect(policy.currentDailyCount('alice')).toBe(1);
    expect(policy.applies(preference)).toEqual(allowed);
    policy.recordPromote('alice');
    expect(policy.applies(preference)).toEqual(limited);
  });

  it('keeps another owner eligible while the first owner is at the limit', () => {
    const policy = new PrivatePreferencePolicy({ dailyLimit: 1 });
    policy.recordPromote('alice');

    expect(policy.applies(candidate('alice'))).toEqual(limited);
    expect(policy.currentDailyCount('bob')).toBe(0);
    expect(policy.applies(candidate('bob'))).toEqual(allowed);
    policy.recordPromote('bob');
    expect(policy.currentDailyCount('alice')).toBe(1);
    expect(policy.applies(candidate('bob'))).toEqual(limited);
  });
});
