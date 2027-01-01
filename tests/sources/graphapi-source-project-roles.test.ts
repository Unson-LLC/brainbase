/**
 * Growin 3-C: the Graph MCP projects `raci_assignment` roles and a person's
 * project memberships and RACI roles, read only from rows the Graph API
 * returned for the caller. All inputs are synthetic; no network, no real data.
 * Shapes follow what brainbase-organization returns for
 * `/api/info/graph/entities?type=raci_assignment` and person -> project
 * `member_of` edges (payload `role_code`).
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGraphMcpServer, createMcpEntityIndex } from '../../src/server.js';
import { GraphAPISource, GraphSourceUnavailableError } from '../../src/sources/graphapi-source.js';
import type { TokenProvider } from '../../src/sources/graphapi-source.js';

const ORGS = [{ entity_id: 'org_company', entity_type: 'org', payload: { name: 'Synthetic Company' } }];

// `prj_hidden` is not returned to this caller; only an edge points at it.
const PROJECTS = [
  { entity_id: 'prj_alpha', entity_type: 'project', project_code: 'alpha', payload: { code: 'alpha', name: 'Alpha Project' } },
  { entity_id: 'prj_beta', entity_type: 'project', project_code: 'beta', payload: { code: 'beta', name: 'Beta Project' } },
  { entity_id: 'prj_closed', entity_type: 'project', project_code: 'closed', payload: { code: 'closed', name: 'Closed', valid_to: '2020-01-01T00:00:00Z' } },
];

const PEOPLE = [
  { entity_id: 'per_blue', entity_type: 'person', payload: { name: '試験姓 青' } },
  { entity_id: 'per_green', entity_type: 'person', payload: { name: '試験姓 緑' } },
  { entity_id: 'per_multi', entity_type: 'person', payload: { name: 'Multi Member' } },
  { entity_id: 'per_none', entity_type: 'person', payload: { name: 'No Project' } },
  { entity_id: 'per_left', entity_type: 'person', payload: { name: 'Left Member', valid_to: '2020-01-01T00:00:00Z' } },
  { entity_id: 'per_json_ref', entity_type: 'person', payload: { name: 'Json Reference Member' } },
  { entity_id: 'per_numeric_ref', entity_type: 'person', payload: { name: 'Numeric Reference Member' } },
  { entity_id: 'per_empty_ref', entity_type: 'person', payload: { name: 'Empty Reference Member' } },
];

const RACI = [
  {
    id: 'rac_blue_r',
    entity_type: 'raci_assignment',
    project_id: 'prj_alpha',
    project_code: 'alpha',
    updated_at: '2026-12-01T00:00:00Z',
    lifecycle_status: 'active',
    payload: { source: 'fixture-source-raci-r', person_id: 'per_blue', role_code: 'R', authority_scope: '照合の実行' },
  },
  {
    id: 'rac_green_a',
    entity_type: 'raci_assignment',
    project_id: 'prj_alpha',
    project_code: 'alpha',
    lifecycle_status: 'active',
    payload: { source: 'fixture-source-raci-a', person_id: 'per_green', role_code: 'A', authority_scope: '判定の承認' },
  },
  // Retired assignment: must not appear as a current role.
  {
    id: 'rac_blue_retired',
    entity_type: 'raci_assignment',
    project_id: 'prj_alpha',
    project_code: 'alpha',
    lifecycle_status: 'retired',
    payload: { source: 'fixture-source-raci-old', person_id: 'per_blue', role_code: 'C', authority_scope: '旧い助言' },
  },
  // Older RACI document: keeps its previous shape and gains no role fields.
  {
    id: 'rac_legacy',
    entity_type: 'raci_assignment',
    payload: { name: 'Legacy RACI', org_id: 'org_company', members: ['per_blue'], positions: [{ person: 'per_blue', assets: 'a', authority: 'b' }] },
  },
  // Recorded nulls: nothing is filled in.
  {
    id: 'rac_nulls',
    entity_type: 'raci_assignment',
    payload: { role_code: null, person_id: null, authority_scope: null, source: null },
  },
  // Role without a person: projected on the RACI, attached to nobody.
  {
    id: 'rac_unassigned',
    entity_type: 'raci_assignment',
    project_id: 'prj_beta',
    project_code: 'beta',
    payload: { role_code: 'I', authority_scope: '結果を受領' },
  },
];

const EDGES = [
  { id: 'edg_blue_org', from_id: 'per_blue', to_id: 'org_company', rel_type: 'member_of', lifecycle_status: 'active' },
  { id: 'edg_green_org', from_id: 'per_green', to_id: 'org_company', rel_type: 'member_of', lifecycle_status: 'active' },
  {
    id: 'edg_blue_alpha',
    project_code: 'alpha',
    updated_at: '2026-12-01T00:00:00Z',
    from_id: 'per_blue',
    to_id: 'prj_alpha',
    rel_type: 'member_of',
    lifecycle_status: 'active',
    payload: { role_code: 'R' },
  },
  {
    id: 'edg_green_alpha',
    project_code: 'alpha',
    from_id: 'per_green',
    to_id: 'prj_alpha',
    rel_type: 'member_of',
    lifecycle_status: 'active',
    payload: { role_code: 'A', description: 'Synthetic kickoff note names green as approver.', source: 'fixture-kickoff' },
  },
  // Ended membership and membership of an ended project: not current.
  { id: 'edg_green_alpha_old', from_id: 'per_green', to_id: 'prj_alpha', rel_type: 'member_of', lifecycle_status: 'active', payload: { role_code: 'C', valid_to: '2020-01-01T00:00:00Z' } },
  { id: 'edg_blue_closed', from_id: 'per_blue', to_id: 'prj_closed', rel_type: 'member_of', lifecycle_status: 'active', payload: { role_code: 'R' } },
  // Edge to a project the caller cannot read.
  { id: 'edg_blue_hidden', from_id: 'per_blue', to_id: 'prj_hidden', rel_type: 'member_of', lifecycle_status: 'active', payload: { role_code: 'R', description: 'HIDDEN-PROJECT-NOTE' } },
  { id: 'edg_multi_beta', from_id: 'per_multi', to_id: 'prj_beta', rel_type: 'member_of', lifecycle_status: 'active', payload: {} },
  { id: 'edg_multi_alpha', from_id: 'per_multi', to_id: 'prj_alpha', rel_type: 'member_of', lifecycle_status: 'active', payload: { role_code: 'I' } },
  // Body and JSON references only, no string `source` (organization writer shape, #1226 P1).
  {
    id: 'edg_json_ref_beta',
    from_id: 'per_json_ref',
    to_id: 'prj_beta',
    rel_type: 'member_of',
    lifecycle_status: 'active',
    payload: {
      role_code: 'C',
      description: 'GROWIN-FIXTURE-PROJECT-EDGE-B: synthetic kickoff names the consultant.',
      source_pointer: { uri: 'https://fixture.invalid/kickoff-b' },
      provenance: 42,
      source_refs: ['fixture-source-project-b'],
    },
  },
  // A record number nested in a reference counts as recorded.
  {
    id: 'edg_numeric_ref_beta',
    from_id: 'per_numeric_ref',
    to_id: 'prj_beta',
    rel_type: 'member_of',
    lifecycle_status: 'active',
    payload: { role_code: 'I', source_pointer: { record: 37 }, source_refs: [37] },
  },
  // Blank and empty references are not recorded.
  {
    id: 'edg_empty_ref_beta',
    from_id: 'per_empty_ref',
    to_id: 'prj_beta',
    rel_type: 'member_of',
    lifecycle_status: 'active',
    payload: { role_code: 'I', source: '  ', source_pointer: {}, provenance: null, source_refs: [], description: '' },
  },
  { id: 'edg_left_alpha', from_id: 'per_left', to_id: 'prj_alpha', rel_type: 'member_of', lifecycle_status: 'active', payload: { role_code: 'R' } },
];

const tokenProvider = () => ({
  getToken: vi.fn(async () => 'mock-token'),
  refresh: vi.fn(async () => {}),
}) as unknown as TokenProvider;

/** `edgeStatus(targets)` lets a test refuse the org or the project edge read. */
function mockGraph(edgeStatus: (targets: string[]) => number = () => 200) {
  const fetcher = vi.fn(async (input: string) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/info/graph/edges') {
      const to = (url.searchParams.get('to_ids') || '').split(',');
      const status = edgeStatus(to);
      if (status !== 200) return new Response('', { status });
      const from = new Set((url.searchParams.get('from_ids') || '').split(','));
      const toIds = new Set(to);
      return Response.json({ records: EDGES.filter(edge => from.has(edge.from_id) && toIds.has(edge.to_id)) });
    }
    const type = url.searchParams.get('type');
    const entities = type === 'org' ? ORGS
      : type === 'project' ? PROJECTS
        : type === 'person' ? PEOPLE
          : type === 'raci_assignment' ? RACI
            : [];
    return Response.json({ records: entities });
  });
  global.fetch = fetcher as unknown as typeof fetch;
  return fetcher;
}

async function withClient<T>(run: (call: (name: string, args: Record<string, unknown>) => Promise<any>) => Promise<T>) {
  const source = new GraphAPISource('http://localhost:31013', tokenProvider());
  const server = createGraphMcpServer({ index: createMcpEntityIndex(source) });
  const client = new Client({ name: 'project-roles-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    return await run(async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBeUndefined();
      return JSON.parse((result.content as Array<{ text: string }>)[0].text);
    });
  } finally {
    await client.close();
    await server.close();
  }
}

const BLUE_ALPHA_MEMBERSHIP = {
  project_id: 'prj_alpha',
  project_code: 'alpha',
  project_name: 'Alpha Project',
  edge_id: 'edg_blue_alpha',
  updated_at: '2026-12-01T00:00:00Z',
  source_status: 'missing',
  evidence: {},
  evidence_status: 'missing',
};

const BLUE_RACI_ROLE = {
  raci_id: 'rac_blue_r',
  project_id: 'prj_alpha',
  project_code: 'alpha',
  role_code: 'R',
  authority_scope: '照合の実行',
  source: 'fixture-source-raci-r',
  source_status: 'present',
  updated_at: '2026-12-01T00:00:00Z',
  evidence: {},
  evidence_status: 'missing',
};

describe('MCP RACI assignment projection (Graph source)', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('get_entity returns the role, person and scope of a raci_assignment with its source', async () => {
    mockGraph();
    const raci = await withClient(call => call('get_entity', { type: 'raci', id: 'rac_blue_r' }));
    expect(raci).toMatchObject({
      id: 'rac_blue_r',
      type: 'raci',
      role_code: 'R',
      person_id: 'per_blue',
      authority_scope: '照合の実行',
      project_id: 'prj_alpha',
      project_code: 'alpha',
      source: 'fixture-source-raci-r',
      members: [],
      positions: [],
    });
  });

  it('keeps an older RACI document as it was and fills nothing in from nulls', async () => {
    mockGraph();
    const [legacy, nulls, unassigned] = await withClient(async call => [
      await call('get_entity', { type: 'raci', id: 'org_company' }),
      await call('get_entity', { type: 'raci', id: 'rac_nulls' }),
      await call('get_entity', { type: 'raci', id: 'rac_unassigned' }),
    ]);
    expect(legacy).toMatchObject({ id: 'rac_legacy', org_id: 'org_company', name: 'Legacy RACI', members: ['per_blue'] });
    expect(legacy.positions).toEqual([{ person: 'per_blue', assets: 'a', authority: 'b' }]);
    for (const record of [legacy, nulls]) {
      for (const key of ['role_code', 'person_id', 'authority_scope', 'project_id']) {
        expect(record).not.toHaveProperty(key);
      }
    }
    expect(nulls.source).toBeNull();
    expect(unassigned).toMatchObject({ role_code: 'I', authority_scope: '結果を受領', project_id: 'prj_beta' });
    expect(unassigned).not.toHaveProperty('person_id');
  });

  it('resolve_entity finds a RACI assignment by its person and scope and returns them', async () => {
    mockGraph();
    const [byScope, byPerson] = await withClient(async call => [
      await call('resolve_entity', { query: '照合の実行', types: ['raci'] }),
      await call('resolve_entity', { query: 'per_green', types: ['raci'] }),
    ]);
    expect(byScope.candidates).toHaveLength(1);
    expect(byScope.candidates[0]).toMatchObject({
      entity_id: 'rac_blue_r',
      role_code: 'R',
      person_id: 'per_blue',
      authority_scope: '照合の実行',
      matched_fields: expect.arrayContaining(['authority_scope']),
    });
    expect(byPerson.candidates.map((candidate: { entity_id: string }) => candidate.entity_id)).toEqual(['rac_green_a']);
    expect(byPerson.candidates[0]).toMatchObject({ role_code: 'A', person_id: 'per_green', authority_scope: '判定の承認' });
  });

  it('list_entities, resolve_entity, and get_entity handle multiple active RACI entities under the same org_id without duplicate id errors', async () => {
    const extra = [
      {
        id: 'rac_acme_core',
        entity_type: 'raci_assignment',
        lifecycle_status: 'active',
        payload: { org_id: 'org_acme', name: 'Acme Core RACI', role_code: 'A', person_id: 'per_blue', authority_scope: 'core scope' },
      },
      {
        id: 'rac_acme_ops',
        entity_type: 'raci_assignment',
        lifecycle_status: 'active',
        payload: { org_id: 'org_acme', name: 'Acme Ops RACI', role_code: 'R', person_id: 'per_green', authority_scope: 'ops scope' },
      },
      {
        id: 'rac_acme_sales',
        entity_type: 'raci_assignment',
        lifecycle_status: 'active',
        payload: { org_id: 'org_acme', name: 'Acme Sales RACI', role_code: 'C', authority_scope: 'sales scope' },
      },
    ];
    RACI.push(...(extra as typeof RACI));
    try {
      mockGraph();
      const [listed, byOrg, byEntityId, coreEntity, opsEntity, ambiguousOrg, uniqueOrg] = await withClient(async call => [
        await call('list_entities', { type: 'raci' }),
        await call('resolve_entity', { query: 'org_acme', types: ['raci'] }),
        await call('resolve_entity', { query: 'rac_acme_ops', types: ['raci'] }),
        await call('get_entity', { type: 'raci', id: 'rac_acme_core' }),
        await call('get_entity', { type: 'raci', id: 'rac_acme_ops' }),
        await call('get_entity', { type: 'raci', id: 'org_acme' }),
        await call('get_entity', { type: 'raci', id: 'org_company' }),
      ]);
      const acmeListed = listed.filter((item: { org_id: string }) => item.org_id === 'org_acme');
      expect(acmeListed.map((item: { id: string }) => item.id).sort()).toEqual([
        'rac_acme_core',
        'rac_acme_ops',
        'rac_acme_sales',
      ]);
      expect(byOrg.candidates.map((candidate: { entity_id: string }) => candidate.entity_id)).toEqual([
        'rac_acme_core',
        'rac_acme_ops',
        'rac_acme_sales',
      ]);
      expect(byOrg.candidates.every((candidate: { matched_fields: string[] }) => candidate.matched_fields.includes('org_id'))).toBe(true);
      expect(byEntityId.candidates.map((candidate: { entity_id: string }) => candidate.entity_id)).toEqual(['rac_acme_ops']);
      expect(coreEntity).toMatchObject({ id: 'rac_acme_core', org_id: 'org_acme', role_code: 'A', authority_scope: 'core scope' });
      expect(opsEntity).toMatchObject({ id: 'rac_acme_ops', org_id: 'org_acme', role_code: 'R', authority_scope: 'ops scope' });
      expect(ambiguousOrg).toBeNull();
      expect(uniqueOrg).toMatchObject({ id: 'rac_legacy', org_id: 'org_company', name: 'Legacy RACI' });
    } finally {
      for (const row of extra) RACI.splice(RACI.indexOf(row as typeof RACI[number]), 1);
    }
  });
});

describe('MCP person project roles (Graph source)', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('get_entity shows two people on the same project with their own role and basis, keeping the org affiliation', async () => {
    const fetcher = mockGraph();
    const [blue, green] = await withClient(async call => [
      await call('get_entity', { type: 'person', id: 'per_blue' }),
      await call('get_entity', { type: 'person', id: 'per_green' }),
    ]);
    // Org affiliation keeps its meaning: org edges only.
    for (const person of [blue, green]) {
      expect(person.org).toBe('Synthetic Company');
      expect(person.org_ids).toEqual(['org_company']);
      expect(person.membership_status).toBe('resolved');
      expect(person.project_membership_status).toBe('resolved');
    }
    expect(blue.project_memberships).toEqual([BLUE_ALPHA_MEMBERSHIP]);
    expect(blue.project_memberships[0]).not.toHaveProperty('role_code');
    expect(blue.raci_roles).toEqual([BLUE_RACI_ROLE]);
    expect(green.project_memberships).toEqual([{
      project_id: 'prj_alpha',
      project_code: 'alpha',
      project_name: 'Alpha Project',
      edge_id: 'edg_green_alpha',
      source: 'fixture-kickoff',
      source_status: 'present',
      evidence: { description: 'Synthetic kickoff note names green as approver.' },
      evidence_status: 'present',
    }]);
    expect(green.project_memberships[0]).not.toHaveProperty('role_code');
    expect(green.raci_roles).toEqual([{
      raci_id: 'rac_green_a',
      project_id: 'prj_alpha',
      project_code: 'alpha',
      role_code: 'A',
      authority_scope: '判定の承認',
      source: 'fixture-source-raci-a',
      source_status: 'present',
      evidence: {},
      evidence_status: 'missing',
    }]);
    // The project read asks only for projects in the caller's own snapshot.
    const projectTargets = fetcher.mock.calls
      .map(call => new URL(String(call[0])))
      .filter(url => url.pathname === '/api/info/graph/edges' && url.searchParams.get('to_ids')!.startsWith('prj_'))
      .map(url => url.searchParams.get('to_ids')!.split(',').sort());
    // The expired prj_closed (valid_to 2020) is not asked for.
    expect(projectTargets).toEqual([['prj_alpha', 'prj_beta']]);
  });

  it('never shows an invisible project, an ended membership, an ended project or a retired assignment', async () => {
    mockGraph();
    const [blue, green] = await withClient(async call => [
      await call('get_entity', { type: 'person', id: 'per_blue' }),
      await call('get_entity', { type: 'person', id: 'per_green' }),
    ]);
    const text = JSON.stringify([blue, green]);
    for (const leaked of ['prj_hidden', 'HIDDEN-PROJECT-NOTE', 'edg_blue_hidden', 'edg_green_alpha_old', 'prj_closed', 'edg_blue_closed', 'rac_blue_retired', '旧い助言']) {
      expect(text).not.toContain(leaked);
    }
  });

  it('asks only for current projects: neither an ended nor a not-yet-started project is in the edge read', async () => {
    const future = { entity_id: 'prj_future', entity_type: 'project', project_code: 'future', payload: { code: 'future', name: 'Future', valid_from: '2099-01-01T00:00:00Z' } };
    PROJECTS.push(future as typeof PROJECTS[number]);
    try {
      const fetcher = mockGraph();
      const blue = await withClient(call => call('get_entity', { type: 'person', id: 'per_blue' }));
      const projectTargets = fetcher.mock.calls
        .map(call => new URL(String(call[0])))
        .filter(url => url.pathname === '/api/info/graph/edges' && url.searchParams.get('to_ids')!.startsWith('prj_'))
        .map(url => url.searchParams.get('to_ids')!.split(',').sort());
      expect(projectTargets).toEqual([['prj_alpha', 'prj_beta']]);
      expect(JSON.stringify(blue)).not.toContain('prj_future');
      expect(JSON.stringify(blue)).not.toContain('prj_closed');
    } finally {
      PROJECTS.splice(PROJECTS.indexOf(future as typeof PROJECTS[number]), 1);
    }
  });

  it('lists only RACI roles on current projects: an ended or not-yet-started project drops the role', async () => {
    const future = { entity_id: 'prj_future', entity_type: 'project', project_code: 'future', payload: { code: 'future', name: 'Future', valid_from: '2099-01-01T00:00:00Z' } };
    const extra = [
      { id: 'rac_blue_closed_a', entity_type: 'raci_assignment', project_id: 'prj_closed', project_code: 'closed', lifecycle_status: 'active', payload: { person_id: 'per_blue', role_code: 'A', source: 'fixture-source-closed' } },
      { id: 'rac_blue_future_c', entity_type: 'raci_assignment', project_id: 'prj_future', project_code: 'future', lifecycle_status: 'active', payload: { person_id: 'per_blue', role_code: 'C', source: 'fixture-source-future' } },
      { id: 'rac_blue_beta_i', entity_type: 'raci_assignment', project_id: 'prj_beta', project_code: 'beta', lifecycle_status: 'active', payload: { person_id: 'per_blue', role_code: 'I', source_refs: ['fixture-ref-beta'] } },
    ];
    PROJECTS.push(future as typeof PROJECTS[number]);
    RACI.push(...(extra as typeof RACI));
    try {
      mockGraph();
      const [blue, resolved] = await withClient(async call => [
        await call('get_entity', { type: 'person', id: 'per_blue' }),
        await call('resolve_entity', { query: '試験姓 青', types: ['person'] }),
      ]);
      const roleIds = (roles: Array<{ raci_id: string }> | undefined) => (roles ?? []).map(role => role.raci_id).sort();
      expect(roleIds(blue.raci_roles)).toEqual(['rac_blue_beta_i', 'rac_blue_r']);
      const candidate = resolved.candidates.find((item: { entity_id: string }) => item.entity_id === 'per_blue');
      expect(roleIds(candidate.raci_roles)).toEqual(['rac_blue_beta_i', 'rac_blue_r']);
      // A current project's role keeps its JSON-only source reference.
      expect(blue.raci_roles.find((role: { raci_id: string }) => role.raci_id === 'rac_blue_beta_i').source_status).toBe('present');
      for (const leaked of ['rac_blue_closed_a', 'rac_blue_future_c', 'fixture-source-closed', 'fixture-source-future']) {
        expect(JSON.stringify([blue, candidate])).not.toContain(leaked);
      }
    } finally {
      for (const row of extra) RACI.splice(RACI.indexOf(row as typeof RACI[number]), 1);
      PROJECTS.splice(PROJECTS.indexOf(future as typeof PROJECTS[number]), 1);
    }
  });

  it('lists every current project of one person in project order and leaves people without one bare', async () => {
    mockGraph();
    const [multi, none, left] = await withClient(async call => [
      await call('get_entity', { type: 'person', id: 'per_multi' }),
      await call('get_entity', { type: 'person', id: 'per_none' }),
      await call('get_entity', { type: 'person', id: 'per_left' }),
    ]);
    expect(multi.project_memberships.map((m: { project_code: string }) => m.project_code))
      .toEqual(['alpha', 'beta']);
    for (const membership of multi.project_memberships) {
      expect(membership).not.toHaveProperty('role_code');
    }
    expect(multi).not.toHaveProperty('raci_roles');
    expect(none.project_membership_status).toBe('none');
    expect(none).not.toHaveProperty('project_memberships');
    expect(none).not.toHaveProperty('raci_roles');
    // A person whose own validity has ended gets no current project.
    expect(left?.project_membership_status ?? 'none').toBe('none');
    expect(left?.project_memberships).toBeUndefined();
  });

  it('resolve_entity keeps two people with one surname apart, each with their own roles', async () => {
    mockGraph();
    const result = await withClient(call => call('resolve_entity', { query: '試験姓', types: ['person'] }));
    expect(result.candidates.map((c: { entity_id: string; score: number }) => [c.entity_id, c.score]))
      .toEqual([['per_blue', 85], ['per_green', 85]]);
    const [blue, green] = result.candidates;
    expect(blue.project_membership_status).toBe('resolved');
    expect(blue.project_memberships).toEqual([BLUE_ALPHA_MEMBERSHIP]);
    expect(blue.project_memberships[0]).not.toHaveProperty('role_code');
    expect(blue.raci_roles).toEqual([BLUE_RACI_ROLE]);
    expect(green.project_memberships.map((m: { project_code: string }) => m.project_code)).toEqual(['alpha']);
    expect(green.project_memberships[0]).not.toHaveProperty('role_code');
    expect(green.raci_roles.map((r: { raci_id: string }) => r.raci_id)).toEqual(['rac_green_a']);
  });

  it('counts JSON-only and numeric references as a recorded source, and blank ones as missing', async () => {
    mockGraph();
    const [json, numeric, empty] = await withClient(async call => [
      await call('get_entity', { type: 'person', id: 'per_json_ref' }),
      await call('get_entity', { type: 'person', id: 'per_numeric_ref' }),
      await call('get_entity', { type: 'person', id: 'per_empty_ref' }),
    ]);
    expect(json.project_memberships).toHaveLength(1);
    expect(json.project_memberships[0]).toMatchObject({
      project_id: 'prj_beta',
      edge_id: 'edg_json_ref_beta',
      source_status: 'present',
      evidence: {
        description: 'GROWIN-FIXTURE-PROJECT-EDGE-B: synthetic kickoff names the consultant.',
        source_pointer: { uri: 'https://fixture.invalid/kickoff-b' },
        provenance: 42,
      },
      evidence_status: 'present',
    });
    expect(json.project_memberships[0]).not.toHaveProperty('role_code');
    expect(json.project_memberships[0]).not.toHaveProperty('source');
    expect(numeric.project_memberships[0]).toMatchObject({ source_status: 'present', evidence_status: 'missing' });
    expect(empty.project_memberships[0]).toMatchObject({ source_status: 'missing', evidence_status: 'missing' });
    expect(empty.project_memberships[0]).not.toHaveProperty('source');
  });

  for (const status of [403, 404]) {
    it(`returns no project membership basis when the project edge read returns ${status}, keeping the org affiliation`, async () => {
      mockGraph(targets => targets[0]?.startsWith('prj_') ? status : 200);
      const [person, resolved] = await withClient(async call => [
        await call('get_entity', { type: 'person', id: 'per_green' }),
        await call('resolve_entity', { query: '試験姓 緑', types: ['person'] }),
      ]);
      expect(person.membership_status).toBe('resolved');
      expect(person.org_ids).toEqual(['org_company']);
      expect(person.project_membership_status).toBe('unavailable');
      expect(person).not.toHaveProperty('project_memberships');
      expect(JSON.stringify(person)).not.toContain('edg_green_alpha');
      expect(JSON.stringify(person)).not.toContain('Synthetic kickoff note');
      // The RACI row itself was returned by the entity read, so it stays.
      expect(person.raci_roles.map((r: { raci_id: string }) => r.raci_id)).toEqual(['rac_green_a']);
      expect(resolved.candidates[0].project_membership_status).toBe('unavailable');
      expect(resolved.candidates[0]).not.toHaveProperty('project_memberships');
    });
  }

  it('returns no edge basis at all when every edge read is refused', async () => {
    mockGraph(() => 403);
    const person = await withClient(call => call('get_entity', { type: 'person', id: 'per_blue' }));
    expect(person.membership_status).toBe('unavailable');
    expect(person.project_membership_status).toBe('unavailable');
    expect(person).not.toHaveProperty('project_memberships');
    expect(JSON.stringify(person)).not.toContain('edg_');
  });

  it('fails the snapshot loudly on any other project edge read failure', async () => {
    mockGraph(targets => targets[0]?.startsWith('prj_') ? 503 : 200);
    const source = new GraphAPISource('http://localhost:31013', tokenProvider());
    await expect(source.initialize()).rejects.toBeInstanceOf(GraphSourceUnavailableError);
  });

  it('lists no RACI role on a project past the 500-row project page: only a project read as current counts', async () => {
    // UNS-13134: the project list stops at 500 rows, so the 501st project and
    // after are unknown. An assignment on such a project must not count as a
    // current role, whether that project has ended, not started, or is current.
    const filler = Array.from({ length: 498 }, (_, index) => ({
      entity_id: `prj_fill_${index}`, entity_type: 'project', payload: { name: `Filler ${index}` },
    }));
    const beyond = [
      { entity_id: 'prj_beyond_expired', entity_type: 'project', project_code: 'beyond-expired', payload: { code: 'beyond-expired', name: 'Beyond Expired', valid_to: '2020-01-01T00:00:00Z' } },
      { entity_id: 'prj_beyond_future', entity_type: 'project', project_code: 'beyond-future', payload: { code: 'beyond-future', name: 'Beyond Future', valid_from: '2099-01-01T00:00:00Z' } },
      { entity_id: 'prj_beyond_current', entity_type: 'project', project_code: 'beyond-current', payload: { code: 'beyond-current', name: 'Beyond Current' } },
    ];
    // prj_alpha and prj_beta come first, so they and 498 fillers fill the page.
    const projects = [...PROJECTS.filter(project => project.entity_id !== 'prj_closed'), ...filler, PROJECTS.find(project => project.entity_id === 'prj_closed')!, ...beyond];
    const extra = [
      { id: 'rac_blue_beyond_expired_a', entity_type: 'raci_assignment', project_id: 'prj_beyond_expired', project_code: 'beyond-expired', lifecycle_status: 'active', payload: { person_id: 'per_blue', role_code: 'A', source: 'fixture-source-beyond-expired' } },
      { id: 'rac_blue_beyond_future_c', entity_type: 'raci_assignment', project_id: 'prj_beyond_future', project_code: 'beyond-future', lifecycle_status: 'active', payload: { person_id: 'per_blue', role_code: 'C', source: 'fixture-source-beyond-future' } },
      { id: 'rac_blue_beyond_current_i', entity_type: 'raci_assignment', project_id: 'prj_beyond_current', project_code: 'beyond-current', lifecycle_status: 'active', payload: { person_id: 'per_blue', role_code: 'I', source: 'fixture-source-beyond-current' } },
      { id: 'rac_blue_closed_a', entity_type: 'raci_assignment', project_id: 'prj_closed', project_code: 'closed', lifecycle_status: 'active', payload: { person_id: 'per_blue', role_code: 'A', source: 'fixture-source-closed' } },
    ];
    RACI.push(...(extra as typeof RACI));
    try {
      const fetcher = mockGraph();
      const base = fetcher.getMockImplementation()!;
      fetcher.mockImplementation(async (input: string) => {
        const url = new URL(String(input));
        if (url.pathname !== '/api/info/graph/edges' && url.searchParams.get('type') === 'project') {
          return Response.json({ records: projects.slice(0, Number(url.searchParams.get('limit'))) });
        }
        return base(input);
      });
      const [blue, resolved, raci] = await withClient(async call => [
        await call('get_entity', { type: 'person', id: 'per_blue' }),
        await call('resolve_entity', { query: '試験姓 青', types: ['person'] }),
        await call('get_entity', { type: 'raci', id: 'rac_blue_beyond_expired_a' }),
      ]);
      const candidate = resolved.candidates.find((item: { entity_id: string }) => item.entity_id === 'per_blue');
      for (const person of [blue, candidate]) {
        expect(person.project_membership_status).toBe('unavailable');
        expect(person).not.toHaveProperty('project_memberships');
        // rac_blue_r is on prj_alpha, which the page read as current.
        expect(person.raci_roles).toEqual([BLUE_RACI_ROLE]);
      }
      for (const leaked of ['rac_blue_beyond_expired_a', 'rac_blue_beyond_future_c', 'rac_blue_beyond_current_i', 'rac_blue_closed_a', 'fixture-source-beyond', 'fixture-source-closed']) {
        expect(JSON.stringify([blue, candidate])).not.toContain(leaked);
      }
      // The assignment row itself is still read directly, unchanged.
      expect(raci).toMatchObject({ role_code: 'A', person_id: 'per_blue' });
    } finally {
      for (const row of extra) RACI.splice(RACI.indexOf(row as typeof RACI[number]), 1);
    }
  });

  it('lists no RACI role on a project the caller cannot read, even when the project list is complete', async () => {
    const extra = [
      { id: 'rac_blue_hidden_r', entity_type: 'raci_assignment', project_id: 'prj_hidden', lifecycle_status: 'active', payload: { person_id: 'per_blue', role_code: 'R', source: 'fixture-source-hidden' } },
    ];
    RACI.push(...(extra as typeof RACI));
    try {
      mockGraph();
      const blue = await withClient(call => call('get_entity', { type: 'person', id: 'per_blue' }));
      expect(blue.project_membership_status).toBe('resolved');
      expect(blue.raci_roles).toEqual([BLUE_RACI_ROLE]);
      expect(JSON.stringify(blue)).not.toContain('rac_blue_hidden_r');
    } finally {
      for (const row of extra) RACI.splice(RACI.indexOf(row as typeof RACI[number]), 1);
    }
  });

  it('shows no RACI role for a person the caller cannot read', async () => {
    mockGraph();
    const result = await withClient(call => call('resolve_entity', { query: 'per_hidden_person', types: ['person'] }));
    expect(result.candidates).toEqual([]);
  });
});
