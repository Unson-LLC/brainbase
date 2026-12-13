import {
  normalizePersonalKnowledgeSearchInput,
  type PersonalKnowledgeContext,
  type PersonalKnowledgeSearchEnvelope,
} from './personal-knowledge.js';

/** The host projects legacy storage rows and their canonical linkage. */
export interface LegacyPersonalKnowledgeCandidate {
  id: string;
  owner_person_id: string;
  organization_id: string;
  body: string;
  semantic_state: string;
  visibility: string;
  redaction_status: string;
  promotion_status: string;
  expires_at?: string | null;
  /** Canonical event IDs from the persisted legacy-to-canonical linkage. */
  linkedEventIds?: readonly string[];
}

export interface LegacyPersonalKnowledgeReadback {
  search(input: {
    query: string;
    limit: number;
    context: PersonalKnowledgeContext;
  }): Promise<readonly LegacyPersonalKnowledgeCandidate[]>;
  /** Resolve reverse links on the authorized canonical search results. */
  linkedCandidateIds(canonical: PersonalKnowledgeSearchEnvelope): readonly string[];
  /** True for any canonical state, including withdrawn events. False requires verified absence. */
  hasCanonicalEvent(eventId: string, context: PersonalKnowledgeContext): Promise<boolean>;
}

export async function reconcileLegacyPersonalKnowledge(
  canonical: PersonalKnowledgeSearchEnvelope,
  query: string,
  limit: number | undefined,
  readback: LegacyPersonalKnowledgeReadback,
): Promise<PersonalKnowledgeSearchEnvelope & { legacy_results?: Array<{ id: string; body: string }> }> {
  const { context, results } = canonical;
  if (context.scope !== 'organization_private') return canonical;

  const search = normalizePersonalKnowledgeSearchInput(query, limit);
  if (results.length >= search.limit) return canonical;
  const linked = new Set([...results.map(({ event_id }) => event_id), ...readback.linkedCandidateIds(canonical)]);
  const candidates = await readback.search({ ...search, context });
  const now = Date.now();
  const checks = new Map<string, Promise<boolean>>();
  const legacy_results = [];
  for (const candidate of candidates) {
    const { id, body, linkedEventIds = [] } = candidate;
    if (!id?.trim() || id.trim() !== id || linkedEventIds.some((value) => !value?.trim() || value.trim() !== value)) {
      throw new Error('Legacy Personal Knowledge candidate provenance is invalid.');
    }
    if (candidate.owner_person_id !== context.owner_person_id
      || candidate.organization_id !== context.organization_id
      || candidate.semantic_state !== 'active'
      || !['owner', 'private'].includes(candidate.visibility)
      || candidate.redaction_status !== 'none'
      || typeof candidate.promotion_status !== 'string' || !candidate.promotion_status
      || ['rejected', 'expired'].includes(candidate.promotion_status)
      || (candidate.expires_at != null && !(Date.parse(candidate.expires_at) > now))
      || typeof body !== 'string' || !body.trim()) continue;

    const eventIds = new Set([id, ...linkedEventIds]);
    if ([...eventIds].some((eventId) => linked.has(eventId))) continue;
    let migrated = false;
    for (const eventId of eventIds) {
      let lookup = checks.get(eventId);
      if (!lookup) {
        lookup = readback.hasCanonicalEvent(eventId, context);
        checks.set(eventId, lookup);
      }
      const exists = await lookup;
      if (typeof exists !== 'boolean') {
        throw new Error('Legacy Personal Knowledge canonical readback is invalid.');
      }
      if (exists) {
        migrated = true;
        break;
      }
    }
    if (migrated) continue;
    legacy_results.push({ id, body });
    linked.add(id);
    if (results.length + legacy_results.length >= search.limit) break;
  }
  return { ...canonical, legacy_results };
}
