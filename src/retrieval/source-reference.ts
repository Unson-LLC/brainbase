import { bodyEvidenceFields, extractEvidence } from './evidence.js';
import type { MembershipEvidence, SourceReference, SourceStatus } from '../entity-indexer.js';

export type { MembershipEvidence, SourceReference, SourceStatus } from '../entity-indexer.js';

const STRING_REFERENCE_KEYS = ['source', 'source_path', 'legacy_source_path'] as const;
const VALUE_REFERENCE_KEYS = ['source_pointer', 'provenance', 'source_refs'] as const;

/**
 * A recorded reference value: a non-blank string, a finite number, a boolean,
 * or an array/object holding at least one of them. A record number such as
 * `37` or `{ record: 37 }` counts; `null`, `''`, `[]` and `{}` do not.
 */
function isRecordedReference(value: unknown, seen = new Set<object>()): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value).some(item => isRecordedReference(item, seen));
}

/** Read the source reference a record carries, keeping recorded JSON values as they are. */
export function readSourceReference(record: Record<string, unknown> | undefined): SourceReference {
  const reference: SourceReference = {};
  if (!record) return reference;
  for (const key of STRING_REFERENCE_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) reference[key] = value;
  }
  for (const key of VALUE_REFERENCE_KEYS) {
    const value = record[key];
    if (Object.hasOwn(record, key) && isRecordedReference(value)) reference[key] = value;
  }
  return reference;
}

export function sourceStatus(reference: SourceReference): SourceStatus {
  return Object.keys(reference).length > 0 ? 'present' : 'missing';
}

export function membershipEvidence(input: {
  org_id: string;
  org_name: string;
  edge_id?: string;
  project_code?: string;
  updated_at?: string;
  payload?: Record<string, unknown>;
}): MembershipEvidence {
  const payload = input.payload ?? {};
  const evidence = extractEvidence(payload);
  const sourceReference = readSourceReference(payload);
  return {
    org_id: input.org_id,
    org_name: input.org_name,
    ...(input.edge_id ? { edge_id: input.edge_id } : {}),
    ...(input.project_code ? { project_code: input.project_code } : {}),
    ...(input.updated_at ? { updated_at: input.updated_at } : {}),
    source_reference: sourceReference,
    source_status: sourceStatus(sourceReference),
    evidence,
    evidence_status: bodyEvidenceFields(evidence).length > 0 ? 'present' : 'missing',
  };
}
