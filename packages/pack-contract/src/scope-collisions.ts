import type { ComponentId, PackId } from './types.js';

/**
 * One row of the per-organization component occupancy ledger.
 * `project_id: null` means the pack occupies the component organization-wide.
 */
export interface ComponentScopeClaim {
  organization_id: string;
  component_id: ComponentId;
  project_id: string | null;
  pack_id: PackId;
}

/**
 * The three ways a different pack can collide on the same organization and component (P12).
 * - `existing_org_wide`: another pack already holds the whole organization.
 * - `same_project`: another pack already holds the same project.
 * - `candidate_org_wide`: the candidate asks for the whole organization while another
 *   pack holds one or more projects.
 */
export type P12CollisionDirection = 'existing_org_wide' | 'same_project' | 'candidate_org_wide';

export interface P12Collision {
  code: 'ERR_P12_CROSS_PACK_COLLISION';
  direction: P12CollisionDirection;
  organization_id: string;
  component_id: ComponentId;
  /** Project the candidate asked for (`null` for organization-wide). */
  candidate_project_id: string | null;
  /** Project the existing claim holds (`null` for organization-wide). */
  existing_project_id: string | null;
  existing_pack_id: PackId;
  candidate_pack_id: PackId;
}

export type P12CheckResult =
  | { ok: true; collisions: [] }
  | { ok: false; collisions: P12Collision[] };

function compare(a: string | null, b: string | null): number {
  const left = a ?? '';
  const right = b ?? '';
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Checks a candidate claim against the existing ledger and returns every P12 collision.
 * Claims of the same pack never collide, so several modules of one pack can share a
 * project. The result is sorted, so the order of `existingClaims` does not matter.
 */
export function detectP12ScopeCollisions(
  existingClaims: readonly ComponentScopeClaim[],
  candidateClaim: ComponentScopeClaim,
): P12CheckResult {
  const collisions: P12Collision[] = [];
  const seen = new Set<string>();

  for (const existing of existingClaims) {
    if (existing.organization_id !== candidateClaim.organization_id) continue;
    if (existing.component_id !== candidateClaim.component_id) continue;
    if (existing.pack_id === candidateClaim.pack_id) continue;

    let direction: P12CollisionDirection | undefined;
    if (existing.project_id === null) {
      direction = 'existing_org_wide';
    } else if (candidateClaim.project_id === null) {
      direction = 'candidate_org_wide';
    } else if (existing.project_id === candidateClaim.project_id) {
      direction = 'same_project';
    }
    if (!direction) continue;

    const dedupeKey = `${direction}\u0000${existing.pack_id}\u0000${existing.project_id ?? ''}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    collisions.push({
      code: 'ERR_P12_CROSS_PACK_COLLISION',
      direction,
      organization_id: candidateClaim.organization_id,
      component_id: candidateClaim.component_id,
      candidate_project_id: candidateClaim.project_id,
      existing_project_id: existing.project_id,
      existing_pack_id: existing.pack_id,
      candidate_pack_id: candidateClaim.pack_id,
    });
  }

  collisions.sort(
    (a, b) =>
      compare(a.direction, b.direction) ||
      compare(a.existing_pack_id, b.existing_pack_id) ||
      compare(a.existing_project_id, b.existing_project_id),
  );
  if (collisions.length > 0) return { ok: false, collisions };
  return { ok: true, collisions: [] };
}
