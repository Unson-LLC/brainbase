import { describe, expect, it } from 'vitest';
import { detectP12ScopeCollisions, type ComponentScopeClaim } from '../../../packages/pack-contract/src/index.js';

const ORG = 'org-1';

function claim(pack: string, project: string | null, overrides: Partial<ComponentScopeClaim> = {}): ComponentScopeClaim {
  return {
    organization_id: ORG,
    component_id: 'field-ops-core',
    project_id: project,
    pack_id: pack as ComponentScopeClaim['pack_id'],
    ...overrides,
  };
}

describe('detectP12ScopeCollisions', () => {
  it('(a) rejects any new pack where another pack holds the whole organization', () => {
    const existing = [claim('pack:lodging', null)];
    for (const project of ['proj-a', null]) {
      const result = detectP12ScopeCollisions(existing, claim('pack:welfare', project));
      expect(result.ok).toBe(false);
      expect(result.collisions).toEqual([
        {
          code: 'ERR_P12_CROSS_PACK_COLLISION',
          direction: 'existing_org_wide',
          organization_id: ORG,
          component_id: 'field-ops-core',
          candidate_project_id: project,
          existing_project_id: null,
          existing_pack_id: 'pack:lodging',
          candidate_pack_id: 'pack:welfare',
        },
      ]);
    }
  });

  it('(b) rejects a new pack on a project another pack holds', () => {
    const result = detectP12ScopeCollisions([claim('pack:lodging', 'proj-hotel')], claim('pack:welfare', 'proj-hotel'));
    expect(result.ok).toBe(false);
    expect(result.collisions).toEqual([expect.objectContaining({ direction: 'same_project', existing_project_id: 'proj-hotel' })]);
  });

  it('(c) rejects a new organization-wide pack while another pack holds projects, listing each project', () => {
    const existing = [claim('pack:lodging', 'proj-b'), claim('pack:lodging', 'proj-a'), claim('pack:retail', 'proj-c')];
    const result = detectP12ScopeCollisions(existing, claim('pack:welfare', null));
    expect(result.ok).toBe(false);
    expect(result.collisions.map((c) => [c.direction, c.existing_pack_id, c.existing_project_id])).toEqual([
      ['candidate_org_wide', 'pack:lodging', 'proj-a'],
      ['candidate_org_wide', 'pack:lodging', 'proj-b'],
      ['candidate_org_wide', 'pack:retail', 'proj-c'],
    ]);
  });

  it('allows a different pack on a different project', () => {
    expect(detectP12ScopeCollisions([claim('pack:lodging', 'proj-hotel')], claim('pack:welfare', 'proj-welfare'))).toEqual({
      ok: true,
      collisions: [],
    });
  });

  it('never collides within the same pack', () => {
    const existing = [claim('pack:lodging', null), claim('pack:lodging', 'proj-hotel')];
    expect(detectP12ScopeCollisions(existing, claim('pack:lodging', 'proj-hotel')).ok).toBe(true);
    expect(detectP12ScopeCollisions(existing, claim('pack:lodging', null)).ok).toBe(true);
  });

  it('ignores claims in other organizations and on other components', () => {
    const existing = [
      claim('pack:lodging', null, { organization_id: 'org-2' }),
      claim('pack:lodging', 'proj-hotel', { component_id: 'dev-atlas' }),
    ];
    expect(detectP12ScopeCollisions(existing, claim('pack:welfare', 'proj-hotel')).ok).toBe(true);
  });

  it('is independent of the order of existing claims and drops duplicate ledger rows', () => {
    const existing = [claim('pack:retail', 'proj-c'), claim('pack:lodging', 'proj-a'), claim('pack:lodging', 'proj-a')];
    const forward = detectP12ScopeCollisions(existing, claim('pack:welfare', null));
    const backward = detectP12ScopeCollisions([...existing].reverse(), claim('pack:welfare', null));
    expect(forward).toEqual(backward);
    expect(forward.collisions).toHaveLength(2);
  });

  it('reports the re-install case where another pack took the original project', () => {
    const existing = [claim('pack:welfare', 'proj-hotel')];
    const result = detectP12ScopeCollisions(existing, claim('pack:lodging', 'proj-hotel'));
    expect(result.collisions).toEqual([
      expect.objectContaining({ direction: 'same_project', existing_pack_id: 'pack:welfare', candidate_pack_id: 'pack:lodging' }),
    ]);
  });
});
