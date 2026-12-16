import { z } from 'zod';
import type { MemoryScopeEvaluation } from './memory-scope-policy.js';

// Provisional policy for new drafts only. Never infer a missing stored expiry at read time.
export const DEFAULT_DRAFT_TTL_DAYS = {
  personal_trial: 30,
  organization_promotion_pending: 90
} as const;

type DraftKind = keyof typeof DEFAULT_DRAFT_TTL_DAYS;
const instant = z.iso.datetime({ offset: true });

function milliseconds(value: unknown): number {
  // Require seconds and at most millisecond precision so the boundary is exact.
  if (typeof value !== 'string' || !/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
      || !instant.safeParse(value).success) return NaN;
  return Date.parse(value);
}

export function calculateDraftExpiry(
  createdAt: string,
  kind: DraftKind,
  overrides: Partial<Record<DraftKind, number>> = {}
) {
  const start = milliseconds(createdAt);
  if (!Number.isFinite(start)) return { reason: 'invalid_created_at' } as const;
  if (typeof kind !== 'string' || !Object.hasOwn(DEFAULT_DRAFT_TTL_DAYS, kind)) return { reason: 'invalid_kind' } as const;
  const days = Object.hasOwn(overrides, kind) ? overrides[kind] : DEFAULT_DRAFT_TTL_DAYS[kind];
  if (typeof days !== 'number' || !Number.isSafeInteger(days) || days <= 0) {
    return { reason: 'invalid_ttl' } as const;
  }
  const expiry = new Date(start + days * 86_400_000);
  if (!Number.isFinite(expiry.getTime()) || expiry.getUTCFullYear() > 9999) {
    return { reason: 'invalid_ttl' } as const;
  }
  return { expires_at: expiry.toISOString() } as const;
}

// Untrusted metadata. Verification results must come from the caller for this revision.
export interface TierReadInput {
  id: string;
  status: unknown;
  promotion_tier: unknown;
  expires_at?: unknown;
  supersedes?: readonly string[];
  integrityPassed?: boolean;
  // All required checks and approvals for an adopted Foundation or signed publication.
  publicationOrAdoptionVerified?: boolean;
  scope: Pick<MemoryScopeEvaluation, 'id' | 'allowed'> | null;
}

function validId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.trim() === id;
}

// A malformed link can hide which older revision it invalidates. Reject ambiguous snapshots.
function replacementIndex(rows: readonly TierReadInput[]) {
  const ids = new Set<string>();
  for (const row of rows) {
    if (!validId(row?.id) || ids.has(row.id)) return 'invalid_id';
    ids.add(row.id);
  }
  const replaced = new Set<string>();
  for (const { id, supersedes } of rows) {
    if (supersedes === undefined) continue;
    if (!Array.isArray(supersedes) || new Set(supersedes).size !== supersedes.length) {
      return 'invalid_supersedes';
    }
    for (const target of supersedes) {
      if (target === id) return 'self_supersedes';
      if (!ids.has(target)) return 'invalid_supersedes';
      replaced.add(target);
    }
  }
  return replaced;
}

function tierReason(row: TierReadInput, now: number, index: ReturnType<typeof replacementIndex>) {
  if (!Number.isFinite(now)) return 'invalid_now';
  if (typeof index === 'string') return index;
  const { status, promotion_tier: tier, expires_at } = row;
  if (status !== 'active' && status !== 'draft' && status !== 'retired') return 'invalid_status';
  if (typeof tier !== 'number' || !Number.isInteger(tier) || tier < 1 || tier > 5) return 'invalid_tier';
  if (status === 'retired') return 'retired';
  if ((status === 'draft') !== (tier >= 4)) return 'tier_status_mismatch';
  if (status === 'draft') {
    const expiry = milliseconds(expires_at);
    if (!Number.isFinite(expiry)) return 'invalid_expires_at';
    return now >= expiry ? 'expired' : 'draft';
  }
  if (expires_at !== undefined) return 'unexpected_expiry';
  if (index.has(row.id)) return 'superseded';
  if (row.integrityPassed !== true) return 'integrity_unverified';
  if (tier <= 2 && row.publicationOrAdoptionVerified !== true) return 'approval_unverified';
  return 'eligible';
}

/** Pass the complete revision set, before filtering by scope. No runtime enforcement. */
export function evaluateTierReads(rows: readonly TierReadInput[], now: string) {
  const time = milliseconds(now);
  const index = replacementIndex(rows);
  return rows.map(row => {
    const scope = row?.scope;
    const verified = validId(row?.id) && scope?.id === row.id && typeof scope.allowed === 'boolean';
    const baseline = verified && scope.allowed;
    const tier = tierReason(row, time, index);
    const ai_readable = tier === 'eligible';
    const reason = !verified ? 'scope_unverified' : !baseline ? 'scope_denied' : tier;
    return { id: row?.id, baseline, ai_readable, candidate: baseline && ai_readable, reason } as const;
  });
}

/** Opt-in diagnostics only. Count losses among previously permitted reads. */
export function shadowTierReads(rows: readonly TierReadInput[], now: string, enabled = false) {
  const decisions = enabled === true ? evaluateTierReads(rows, now) : [];
  const byReason: Partial<Record<(typeof decisions)[number]['reason'], number>> = {};
  let blocked = 0;
  for (const { baseline, candidate, reason } of decisions) {
    if (baseline && !candidate) {
      blocked++;
      byReason[reason] = (byReason[reason] ?? 0) + 1;
    }
  }
  return { decisions, blocked, byReason };
}
