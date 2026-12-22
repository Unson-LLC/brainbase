/** The host resolves these grants from authenticated membership and project ownership. */
export interface CanonicalTaskVisibilityScope {
  grantedProjectCodes: readonly string[];
  /** All projects with a known owner, including projects outside the caller's grants. */
  ownedProjectCodes: readonly string[];
  personIds: readonly string[];
  requireAllProjects?: boolean;
  strictProjectScope?: boolean;
}

export function canonicalTaskIsVisible(task: {
  project_codes?: readonly string[] | null;
  assignee_person_id?: string | null;
}, scope: CanonicalTaskVisibilityScope): boolean {
  const codes = task.project_codes ?? [];
  const granted = (code: string) => scope.grantedProjectCodes.includes(code);
  const anyGranted = codes.some(granted);
  const ownTask = Boolean(task.assignee_person_id && scope.personIds.includes(task.assignee_person_id));

  if (scope.requireAllProjects) {
    return anyGranted && (ownTask || codes.every(granted));
  }
  return anyGranted || (ownTask && !scope.strictProjectScope
    && !codes.some((code) => scope.ownedProjectCodes.includes(code)));
}

/** PostgreSQL counterpart of canonicalTaskIsVisible for list and search scope ports. */
export function canonicalTaskVisibilityCondition(
  scope: CanonicalTaskVisibilityScope,
  param: (value: unknown) => string,
): string {
  const granted = param(scope.grantedProjectCodes);
  const codes = 'canonical_tasks.project_codes';
  const overlaps = `${codes} && ${granted}::text[]`;
  if (scope.strictProjectScope && !scope.requireAllProjects) return `(${overlaps})`;

  const people = param(scope.personIds);
  const assignee = `canonical_tasks.assignee_person_id <> ''
    AND canonical_tasks.assignee_person_id = ANY(${people}::text[])`;
  if (scope.requireAllProjects) {
    return `(${overlaps} AND ((${assignee}) OR ${codes} <@ ${granted}::text[]))`;
  }
  const owned = param(scope.ownedProjectCodes);
  return `(${overlaps} OR ((${assignee}) AND NOT COALESCE(${codes} && ${owned}::text[], FALSE)))`;
}
