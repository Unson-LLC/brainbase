import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  reconcileLegacyPersonalKnowledge,
  type LegacyPersonalKnowledgeCandidate,
  type LegacyPersonalKnowledgeReadback,
} from '../src/legacy-personal-knowledge-readback.js';
import type { PersonalKnowledgeSearchEnvelope } from '../src/personal-knowledge.js';

const context = {
  contract_version: 1,
  scope: 'organization_private',
  owner_person_id: 'person-a',
  organization_id: 'org-a',
  source_id: 'source-a',
} as const;

function candidate(id: string, overrides: Partial<LegacyPersonalKnowledgeCandidate> = {}): LegacyPersonalKnowledgeCandidate {
  return {
    id,
    body: `Decision ${id}`,
    owner_person_id: context.owner_person_id,
    organization_id: context.organization_id,
    semantic_state: 'active',
    visibility: 'private',
    redaction_status: 'none',
    promotion_status: 'candidate',
    ...overrides,
  };
}

function readback(...rows: LegacyPersonalKnowledgeCandidate[]) {
  return {
    search: vi.fn<LegacyPersonalKnowledgeReadback['search']>().mockResolvedValue(rows),
    linkedCandidateIds: vi.fn<LegacyPersonalKnowledgeReadback['linkedCandidateIds']>().mockReturnValue([]),
    hasCanonicalEvent: vi.fn<LegacyPersonalKnowledgeReadback['hasCanonicalEvent']>().mockResolvedValue(false),
  };
}

const canonical: PersonalKnowledgeSearchEnvelope = {
  context,
  results: [{ event_id: 'current', body: 'Current decision', body_hash: 'fixture-hash' }],
};

describe('reconcileLegacyPersonalKnowledge', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    { name: 'personal scope', input: {
      context: { ...context, scope: 'personal_owned' as const, organization_id: null },
      results: [],
    } },
    { name: 'full canonical page', input: canonical },
  ])('returns the original envelope without readback for $name', async ({ input }) => {
    const host = readback();
    expect(await reconcileLegacyPersonalKnowledge(input, 'decision', 1, host)).toBe(input);
    expect(host.linkedCandidateIds).not.toHaveBeenCalled();
    expect(host.search).not.toHaveBeenCalled();
    expect(host.hasCanonicalEvent).not.toHaveBeenCalled();
  });

  it.each([
    candidate(''),
    candidate(' padded'),
    candidate('blank-link', { linkedEventIds: ['valid', ' '] }),
    candidate('padded-link', { linkedEventIds: ['event '] }),
  ])('rejects invalid provenance for "$id" before event lookup', async (row) => {
    const host = readback(row);
    await expect(reconcileLegacyPersonalKnowledge(canonical, 'decision', 2, host))
      .rejects.toThrow('Legacy Personal Knowledge candidate provenance is invalid.');
    expect(host.hasCanonicalEvent).not.toHaveBeenCalled();
  });

  it.each([0, 'false'])('rejects a non-boolean canonical response (%j)', async (response) => {
    const host = readback(candidate('legacy'));
    host.hasCanonicalEvent.mockResolvedValueOnce(response as unknown as boolean);
    await expect(reconcileLegacyPersonalKnowledge(canonical, 'decision', 2, host))
      .rejects.toThrow('Legacy Personal Knowledge canonical readback is invalid.');
  });

  it('filters unauthorized or invalid rows before lookup and requires expiry strictly after now', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2030-01-01T00:00:00.000Z'));
    const host = readback(
      candidate('other-owner', { owner_person_id: 'person-b' }),
      candidate('other-org', { organization_id: 'org-b' }),
      candidate('inactive', { semantic_state: 'withdrawn' }),
      candidate('shared', { visibility: 'public' }),
      candidate('hidden', { redaction_status: 'redacted' }),
      candidate('rejected', { promotion_status: 'rejected' }),
      candidate('expired', { promotion_status: 'expired' }),
      candidate('unknown', { promotion_status: '' }),
      candidate('past', { expires_at: '2029-12-31T23:59:59.999Z' }),
      candidate('now', { expires_at: '2030-01-01T00:00:00.000Z' }),
      candidate('invalid', { expires_at: 'invalid-date' }),
      candidate('empty', { body: '  ' }),
      candidate('valid', { visibility: 'owner', expires_at: '2030-01-01T00:00:00.001Z' }),
    );
    const result = await reconcileLegacyPersonalKnowledge(canonical, 'decision', 20, host);
    expect(result.legacy_results).toEqual([{ id: 'valid', body: 'Decision valid' }]);
    expect(host.hasCanonicalEvent.mock.calls).toEqual([['valid', context]]);
  });

  it('skips known links and checks shared events once for both present and absent events', async () => {
    const host = readback(
      candidate('current'),
      candidate('reverse'),
      candidate('forward', { linkedEventIds: ['current'] }),
      candidate('migrated'),
      candidate('first', { linkedEventIds: ['shared', 'withdrawn', 'unused'] }),
      candidate('second', { linkedEventIds: ['withdrawn'] }),
      candidate('keep', { linkedEventIds: ['shared', 'shared'] }),
      candidate('keep', { body: 'Duplicate' }),
    );
    host.linkedCandidateIds.mockReturnValue(['reverse']);
    host.hasCanonicalEvent.mockImplementation(async (id) => id === 'migrated' || id === 'withdrawn');

    const result = await reconcileLegacyPersonalKnowledge(canonical, 'decision', undefined, host);
    expect(result.legacy_results).toEqual([{ id: 'keep', body: 'Decision keep' }]);
    expect(host.linkedCandidateIds).toHaveBeenCalledWith(canonical);
    expect(host.hasCanonicalEvent.mock.calls).toEqual(
      ['migrated', 'first', 'shared', 'withdrawn', 'second', 'keep'].map((id) => [id, context]),
    );
  });

  it('counts canonical and unique legacy results together and stops at the limit', async () => {
    const host = readback(candidate('a'), candidate('a'), candidate('b'), candidate('extra'));
    const result = await reconcileLegacyPersonalKnowledge(canonical, '  decision  ', 3, host);
    expect(host.search).toHaveBeenCalledExactlyOnceWith({ query: 'decision', limit: 3, context });
    expect(result).toEqual({
      ...canonical,
      legacy_results: [{ id: 'a', body: 'Decision a' }, { id: 'b', body: 'Decision b' }],
    });
    expect(host.hasCanonicalEvent.mock.calls).toEqual([['a', context], ['b', context]]);
  });
});
