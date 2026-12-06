import type { PersonalKnowledgeSearchEnvelope } from './personal-knowledge.js';

export interface PersonalKgHit {
  id: string;
  cognitive_type: string;
  body: string;
  confidence: number | null;
  source_system: string;
  created_at: string;
}

export interface PersonalKgSearchOptions {
  cognitiveType?: string;
  limit?: number;
}

export interface PersonalKgSearchDependencies {
  /** A client bound to the verified requester. Omit for legacy-only hosts. */
  canonical?: {
    search(query: string, limit?: number): Promise<PersonalKnowledgeSearchEnvelope>;
  };
  /** The host must bind this read-only port to the same verified requester. */
  searchLegacy(query: string, options: PersonalKgSearchOptions): Promise<PersonalKgHit[]>;
}

function nonEmptyText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export async function searchPersonalKgWithLegacy(
  query: string,
  options: PersonalKgSearchOptions,
  { canonical, searchLegacy }: PersonalKgSearchDependencies,
): Promise<{ hits: PersonalKgHit[]; notices: string[] }> {
  if (!canonical) return { hits: await searchLegacy(query, options), notices: [] };
  if (options.cognitiveType?.trim()) {
    throw new Error('Personal KG cognitive_type filtering is unavailable in canonical storage mode.');
  }

  const { results } = await canonical.search(query, options.limit);
  const hits: PersonalKgHit[] = results.map((event) => ({
    id: event.event_id,
    cognitive_type: 'event',
    body: nonEmptyText(event.body) ?? '',
    confidence: null,
    source_system: nonEmptyText((event.source as { type?: unknown } | undefined)?.type) ?? 'personal_knowledge',
    created_at: nonEmptyText(event.created_at)
      ?? nonEmptyText(event.occurred_at)
      ?? nonEmptyText(event.captured_at)
      ?? '',
  }));

  const notices: string[] = [];
  try {
    const legacy = await searchLegacy(query, { limit: options.limit });
    const seen = new Set(hits.map((hit) => hit.id));
    for (const hit of legacy) {
      if (seen.has(hit.id)) continue;
      seen.add(hit.id);
      hits.push({ ...hit, source_system: `legacy:${hit.source_system}` });
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    notices.push(`Legacy memory_candidates were not searched: ${reason}`);
  }
  return { hits: hits.slice(0, options.limit ?? 10), notices };
}
