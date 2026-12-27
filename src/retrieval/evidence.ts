export const BODY_EVIDENCE_FIELDS = ['content', 'statement', 'decision', 'rationale', 'body',
  'markdown', 'body_summary', 'summary', 'description', 'notes',
  // Onboarding promotion writes its one-line body to `fact`. Body only: `fact` never counts as a source.
  'fact'] as const;
export type BodyEvidenceField = (typeof BODY_EVIDENCE_FIELDS)[number];
export const PERSON_IDENTITY_EVIDENCE_FIELDS = ['name', 'display_name'] as const;
export const PERSON_PROFILE_EVIDENCE_FIELDS = [
  'org',
  'role',
  'title',
  'department',
  'projects',
  'project_memberships',
  'raci_roles',
  'membership_roles',
  'aliases',
] as const;
export const PERSON_EVIDENCE_FIELDS = [
  'bio',
  ...PERSON_IDENTITY_EVIDENCE_FIELDS,
  ...PERSON_PROFILE_EVIDENCE_FIELDS,
] as const;
export type PersonEvidenceField = (typeof PERSON_EVIDENCE_FIELDS)[number];
export type EntityEvidenceField = BodyEvidenceField | PersonEvidenceField;

const EVIDENCE_FIELDS = [...BODY_EVIDENCE_FIELDS, 'source_pointer', 'provenance', 'source_refs', 'review_promise'] as const;
const PERSON_EXTRACTED_EVIDENCE_FIELDS = [...EVIDENCE_FIELDS, ...PERSON_EVIDENCE_FIELDS] as const;
export type RetrievalEvidence = Partial<Record<(typeof PERSON_EXTRACTED_EVIDENCE_FIELDS)[number], unknown>>;

export function hasSubstantiveValue(value: unknown, seen = new Set<object>()): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value).some((item) => hasSubstantiveValue(item, seen));
}

export function extractEvidence(payload: Record<string, unknown>): RetrievalEvidence {
  return Object.fromEntries(EVIDENCE_FIELDS.filter((field) => Object.hasOwn(payload, field)
    && payload[field] !== undefined).map((field) => [field, payload[field]]));
}

export function extractEntityEvidence(
  payload: Record<string, unknown>,
  entityType?: string,
): RetrievalEvidence {
  if (entityType !== 'person') return extractEvidence(payload);
  return Object.fromEntries(PERSON_EXTRACTED_EVIDENCE_FIELDS.filter((field) => Object.hasOwn(payload, field)
    && payload[field] !== undefined).map((field) => [field, payload[field]]));
}

export function bodyEvidenceFields(evidence: RetrievalEvidence): BodyEvidenceField[] {
  return BODY_EVIDENCE_FIELDS.filter((field) => hasSubstantiveValue(evidence[field]));
}

export function personEvidenceFields(evidence: Record<string, unknown>): EntityEvidenceField[] {
  const fields: EntityEvidenceField[] = [...bodyEvidenceFields(evidence as RetrievalEvidence)];
  if (hasSubstantiveValue(evidence.bio)) fields.push('bio');
  const identityFields = PERSON_IDENTITY_EVIDENCE_FIELDS.filter((field) => hasSubstantiveValue(evidence[field]));
  const profileFields = PERSON_PROFILE_EVIDENCE_FIELDS.filter((field) => hasSubstantiveValue(evidence[field]));
  if (identityFields.length > 0 && profileFields.length > 0) {
    fields.push(...identityFields, ...profileFields);
  }
  return fields;
}

export function entityEvidenceFields(
  entityType: string | undefined,
  evidence: Record<string, unknown>,
): EntityEvidenceField[] {
  if (entityType === 'person') return personEvidenceFields(evidence);
  return bodyEvidenceFields(evidence as RetrievalEvidence);
}
