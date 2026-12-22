import { describe, expect, it, vi } from 'vitest';
import { searchPersonalKgWithLegacy, type PersonalKgHit } from '../src/personal-kg-search.js';

const created_at = '2026-01-01T00:00:00Z';

function legacyHit(id: string): PersonalKgHit {
  return { id, cognitive_type: 'fact', body: id, confidence: 0.8, source_system: 'notes', created_at };
}

describe('searchPersonalKgWithLegacy', () => {
  it('passes an empty query and filters through unchanged on legacy-only hosts', async () => {
    const hit = legacyHit('first');
    const searchLegacy = vi.fn().mockResolvedValue([hit]);

    const result = await searchPersonalKgWithLegacy('', { cognitiveType: 'fact', limit: 1 }, { searchLegacy });

    expect(searchLegacy).toHaveBeenCalledWith('', { cognitiveType: 'fact', limit: 1 });
    expect(result).toEqual({ hits: [hit], notices: [] });
  });

  it('keeps canonical and equal-confidence legacy order, removing duplicates before truncation', async () => {
    const search = vi.fn().mockResolvedValue({
      results: ['d', 'c'].map(event_id => ({ event_id, body: event_id, created_at })),
    });
    const searchLegacy = vi.fn().mockResolvedValue(['c', 'z', 'z', 'a', 'b'].map(legacyHit));

    const result = await searchPersonalKgWithLegacy('notes', { limit: 4 }, { canonical: { search }, searchLegacy });

    expect(search).toHaveBeenCalledWith('notes', 4);
    expect(searchLegacy).toHaveBeenCalledWith('notes', { limit: 4 });
    expect(result).toEqual({
      hits: [
        { id: 'd', cognitive_type: 'event', body: 'd', confidence: null, source_system: 'personal_knowledge', created_at },
        { id: 'c', cognitive_type: 'event', body: 'c', confidence: null, source_system: 'personal_knowledge', created_at },
        { ...legacyHit('z'), source_system: 'legacy:notes' },
        { ...legacyHit('a'), source_system: 'legacy:notes' },
      ],
      notices: [],
    });
  });

  it('forwards an empty query to both sources and defaults to ten combined hits', async () => {
    const search = vi.fn().mockResolvedValue({ results: [{ event_id: 'first' }] });
    const searchLegacy = vi.fn().mockResolvedValue(
      Array.from({ length: 10 }, (_, i) => legacyHit(String(i))),
    );

    const { hits, notices } = await searchPersonalKgWithLegacy('', {}, { canonical: { search }, searchLegacy });

    expect(search).toHaveBeenCalledWith('', undefined);
    expect(searchLegacy).toHaveBeenCalledWith('', { limit: undefined });
    expect(hits.map(hit => hit.id)).toEqual(['first', '0', '1', '2', '3', '4', '5', '6', '7', '8']);
    expect(notices).toEqual([]);
  });

  it('honors a zero limit even when sources return hits', async () => {
    const canonical = { search: vi.fn().mockResolvedValue({ results: [{ event_id: 'first' }] }) };
    const searchLegacy = vi.fn().mockResolvedValue([legacyHit('second')]);

    await expect(searchPersonalKgWithLegacy('notes', { limit: 0 }, { canonical, searchLegacy }))
      .resolves.toEqual({ hits: [], notices: [] });
  });
});
