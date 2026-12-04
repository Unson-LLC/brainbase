import { describe, expect, it, vi } from 'vitest';
import { resolveGraphEntityPhilosophyProject } from '../../src/tools/graph-retrieval.js';

function fixture(claims: string[] = ['alpha', 'beta'], grant: string[] = ['alpha', 'beta']) {
  return {
    apiUrl: 'https://fixture.invalid',
    tokenManager: {
      getToken: async () => `x.${Buffer.from(JSON.stringify({ projectCodes: claims })).toString('base64url')}.x`,
      getPrincipal: () => ({ projectCodes: grant }),
    },
    fetch: vi.fn<typeof fetch>(),
  };
}

describe('entity Philosophy Context project selection', () => {
  it('skips project-specific context within a verified multi-project organization', async () => {
    const deps = fixture();
    await expect(resolveGraphEntityPhilosophyProject({}, deps, 'org_verified')).resolves.toBeUndefined();
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('keeps multi-project requests ambiguous without a verified organization route', async () => {
    const deps = fixture();
    await expect(resolveGraphEntityPhilosophyProject({ tenant: 'org_requested' }, deps))
      .rejects.toMatchObject({ code: 'ambiguous_tenant', candidateGrantCount: 2 });
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('rejects projects outside the intersection of the token claims and verified grant', async () => {
    const deps = fixture(['alpha', 'beta'], ['alpha', 'gamma']);
    for (const project of ['beta', 'gamma', 'other']) {
      await expect(resolveGraphEntityPhilosophyProject({ project }, deps, 'org_verified'))
        .rejects.toMatchObject({ code: 'unknown_project' });
    }
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('uses an explicitly authorized project even with multiple authorized projects', async () => {
    await expect(resolveGraphEntityPhilosophyProject({ project: 'beta' }, fixture(), 'org_verified'))
      .resolves.toBe('beta');
  });

  it('keeps the existing single-project fallback and rejects an empty scope', async () => {
    await expect(resolveGraphEntityPhilosophyProject({}, fixture(['beta'])))
      .resolves.toBe('beta');
    await expect(resolveGraphEntityPhilosophyProject({}, fixture(['other']), 'org_verified'))
      .rejects.toMatchObject({ code: 'unknown_project' });
  });

  it('preserves the project_code alias and rejects conflicting selectors', async () => {
    const deps = fixture();
    await expect(resolveGraphEntityPhilosophyProject({ project_code: 'beta' }, deps))
      .resolves.toBe('beta');
    await expect(resolveGraphEntityPhilosophyProject({ project: 'alpha', project_code: 'beta' }, deps, 'org_verified'))
      .rejects.toMatchObject({ code: 'conflicting_project' });
  });
});
