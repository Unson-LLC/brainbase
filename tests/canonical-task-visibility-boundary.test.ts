import { describe, expect, it } from 'vitest';
import { canonicalTaskIsVisible, type CanonicalTaskVisibilityScope } from '../src/canonical-task-visibility.js';

describe('canonicalTaskIsVisible', () => {
  const tasks = [
    { id: 'both-granted', project_codes: ['alpha', 'gamma'], assignee_person_id: 'other' },
    { id: 'mixed-other', project_codes: ['beta', 'alpha'], assignee_person_id: 'other' },
    { id: 'mixed-mine', project_codes: ['beta', 'alpha'], assignee_person_id: 'me' },
    { id: 'owned-and-unknown', project_codes: ['unknown', 'beta'], assignee_person_id: 'me' },
    { id: 'unowned', project_codes: ['unknown'], assignee_person_id: 'me' },
    { id: 'no-project', assignee_person_id: 'me' },
  ];

  function visibleIds(scope: CanonicalTaskVisibilityScope) {
    return tasks.filter((task) => canonicalTaskIsVisible(task, scope)).map((task) => task.id);
  }

  const scope = {
    grantedProjectCodes: ['alpha', 'gamma'],
    ownedProjectCodes: ['alpha', 'beta', 'gamma'],
    personIds: ['me'],
  };

  it('keeps only personal tasks without any owned project when grants are empty', () => {
    expect(visibleIds({ ...scope, grantedProjectCodes: [] })).toEqual(['unowned', 'no-project']);
  });

  it('uses only project grants when the caller has no person IDs', () => {
    expect(visibleIds({ ...scope, personIds: [] })).toEqual(['both-granted', 'mixed-other', 'mixed-mine']);
  });

  it('shows nothing when all scope sets are empty', () => {
    expect(visibleIds({ grantedProjectCodes: [], ownedProjectCodes: [], personIds: [] })).toEqual([]);
  });

  it('requires a grant even for personal tasks when both project flags are set', () => {
    expect(visibleIds({ ...scope, strictProjectScope: true, requireAllProjects: true }))
      .toEqual(['both-granted', 'mixed-mine']);
  });
});
