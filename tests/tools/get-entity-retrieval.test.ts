import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { formatGraphProfileLines, retrieveGraphEntity, retrieveGraphEntityWithMembership } from '../../src/tools/graph-retrieval.js';
import { GraphAPISource, type GraphEntity } from '../../src/sources/graphapi-source.js';

const canonicalId = 'dec_known_graph_identity';
const args = { type: 'decision', id: canonicalId, include_philosophy: false };
const row = (payload: Record<string, unknown> = { title: 'Known decision', statement: 'The actual decision body.' }) => ({
  id: canonicalId, entity_type: 'decision', project_code: 'p', payload,
});
function fixture(records: unknown[], status = 200, scope = ['p']) {
  const request = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ records }), { status }));
  return {
    apiUrl: 'https://fixture.invalid', configuredProjectCodes: ['p'],
    tokenManager: { getToken: async () => `x.${Buffer.from(JSON.stringify({ projectCodes: scope })).toString('base64url')}.x` },
    fetch: request,
  };
}
test('inaccessible scopes are rejected before fetch and unexpected scope is rejected after fetch', async () => {
  for (const deps of [fixture([], 200, ['other']), fixture([])]) {
    const result = await retrieveGraphEntity({ ...args, project: 'other' }, deps);
    assert.equal(result.error?.code, 'brainbase_project_not_accessible');
    assert.equal(deps.fetch.mock.calls.length, 0);
  }
  const result = await retrieveGraphEntity(args, fixture([{ ...row(), project_code: 'other' }]));
  assert.equal(result.error?.code, 'brainbase_project_not_accessible');
});

test('rejects wrong identities, duplicate rows, and multiple requested IDs', async () => {
  for (const records of [[{ ...row(), id: 'wrong' }], [row(), row()], [{ ...row(), entity_type: 'person' }]]) {
    assert.equal((await retrieveGraphEntity(args, fixture(records))).error?.code, 'graph_retrieval_response_invalid');
  }
  const deps = fixture([]);
  assert.equal((await retrieveGraphEntity({ ...args, id: 'a,b' }, deps)).error?.code, 'graph_retrieval_input_invalid');
  assert.equal(deps.fetch.mock.calls.length, 0);
});

test('maps public raci type to storage type and allows philosophy identities returned by search', async () => {
  const deps = fixture([{ ...row(), entity_type: 'raci_assignment' }]);
  assert.equal((await retrieveGraphEntity({ ...args, type: 'raci' }, deps)).status, 'ok');
  assert.equal(new URL(String(deps.fetch.mock.calls[0][0])).searchParams.get('type'), 'raci_assignment');
  const result = await retrieveGraphEntity({ ...args, type: 'philosophy' }, fixture([{ ...row(), entity_type: 'philosophy' }]));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.data, { entity: { ...row(), entity_type: 'philosophy' }, absence_confirmed: false });
});

test('reads the canonical identity before an index is available', async () => {
  const deps = fixture([row()]);
  const result = await retrieveGraphEntity(args, deps);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.data, { entity: row(), absence_confirmed: false });
  const [url, init] = deps.fetch.mock.calls[0];
  assert.equal(new URL(String(url)).searchParams.get('ids'), canonicalId);
  assert.equal(new URL(String(url)).searchParams.get('limit'), '2');
  assert.equal(new Headers(init?.headers).get('x-brainbase-projects'), 'p');
});

test('distinguishes an empty read from an unavailable API', async () => {
  assert.deepEqual((await retrieveGraphEntity(args, fixture([]))).data, { entity: null, absence_confirmed: false });
  assert.equal((await retrieveGraphEntity(args, fixture([], 503))).status, 'unavailable');
});

const person = {
  id: 'per_fixture', entity_type: 'person', project_code: 'p',
  payload: { name: 'Fixture Person', org: 'Recorded Org', title: 'Staff Engineer', role: 'Maintainer' },
};
const personArgs = { type: 'person', id: person.id, project: 'p' };
const org = {
  id: 'org_visible', entity_type: 'org', project_code: 'p', payload: { name: 'Canonical Org' },
};
const membership = { from_id: person.id, to_id: org.id, rel_type: 'member_of', lifecycle_status: 'active' };

function membershipFixture(edges: unknown[], status = 200, people = [person]) {
  const deps = fixture([]);
  deps.fetch.mockImplementation(async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/edges')) return Response.json({ records: edges }, { status });
    if (url.searchParams.get('ids')) return Response.json({ records: people });
    return Response.json({ records: [
      org,
      { ...org, id: 'prj_visible', entity_type: 'project' },
      { ...org, id: 'org_retired', lifecycle_status: 'retired' },
      { ...org, id: 'org_inaccessible', project_code: 'private' },
    ] });
  });
  return deps;
}

test('exact person read resolves company edges using the same authorized request context', async () => {
  const deps = membershipFixture([
    membership,
    { ...membership, to_id: 'prj_visible' },
    { ...membership, to_id: 'org_retired' },
    { ...membership, to_id: 'org_inaccessible' },
    { ...membership, from_id: 'per_unrequested' },
  ]);
  const result = await retrieveGraphEntityWithMembership(personArgs, deps);
  assert.equal(result.status, 'ok');
  const entity = (result.data as { entity: GraphEntity & { id: string } }).entity;
  assert.equal(entity.id, person.id);
  const source = new GraphAPISource(deps.apiUrl, deps.tokenManager);
  const profile = source.convertEntity({ ...entity, entity_id: entity.id });
  assert.deepEqual(formatGraphProfileLines({ ...profile }), [
    '- **Role**: Maintainer',
    '- **Organization**: Canonical Org',
    '- **Title**: Staff Engineer',
  ]);
  // #1224: member_of evidence is listed only for the visible, current org; the unrequested,
  // retired and inaccessible targets above never surface as evidence.
  assert.deepEqual(entity.membership, {
    status: 'resolved',
    org_ids: [org.id],
    org_names: ['Canonical Org'],
    evidence: [{ org_id: org.id, org_name: 'Canonical Org', evidence: {}, evidence_status: 'missing', source_reference: {}, source_status: 'missing' }],
  });
  const requests = deps.fetch.mock.calls.map(([url, init]) => ({
    url: new URL(String(url)),
    headers: new Headers(init?.headers),
  }));
  assert.equal(requests.length, 3);
  assert.equal(requests[0].url.searchParams.get('ids'), person.id);
  assert.equal(requests[1].url.searchParams.get('type'), 'org');
  assert.equal(requests[2].url.searchParams.get('type'), 'member_of');
  assert.equal(requests[2].url.searchParams.get('from_ids'), person.id);
  assert.equal(requests[2].url.searchParams.get('to_ids'), org.id);
  for (const request of requests) {
    assert.equal(request.url.searchParams.get('project'), 'p');
    assert.equal(request.headers.get('x-brainbase-projects'), 'p');
    assert.equal(request.headers.get('Authorization'), requests[0].headers.get('Authorization'));
  }
});

test.each(['', '  ', null])('exact person read uses role_code when role is %j', async role => {
  const deps = membershipFixture([{ ...membership, payload: { role, role_code: ' engineer ' } }]);
  const result = await retrieveGraphEntityWithMembership(personArgs, deps);
  assert.equal(result.status, 'ok');
  const entity = (result.data as { entity: GraphEntity }).entity;
  assert.deepEqual(entity.membership?.roles, [{ org_id: org.id, org_name: 'Canonical Org', role: 'engineer' }]);
});

test('exact person read projects only current visible company roles and preserves profile fields', async () => {
  const deps = membershipFixture([
    { ...membership, payload: { role: ' Director ', role_code: 'director_code' } },
    { ...membership, payload: { role: 'Expired', valid_to: '2000-01-01' } },
    { ...membership, payload: { role: 'Future', valid_from: '2999-01-01' } },
    { ...membership, to_id: 'org_inaccessible', payload: { role: 'Private' } },
    { ...membership, to_id: 'prj_visible', payload: { role_code: 'project_lead' } },
    { ...membership, rel_type: 'related_to', payload: { role: 'Unrelated', role_code: 'unrelated_code' } },
  ]);
  const result = await retrieveGraphEntityWithMembership(personArgs, deps);
  assert.equal(result.status, 'ok');
  const entity = (result.data as { entity: GraphEntity & { id: string } }).entity;
  const roles = [{ org_id: org.id, org_name: 'Canonical Org', role: 'Director' }];
  const { evidence, ...membershipFields } = entity.membership!;
  assert.deepEqual(membershipFields, {
    status: 'resolved', org_ids: [org.id], org_names: ['Canonical Org'], roles,
  });
  assert.deepEqual(evidence?.map(item => item.org_id), [org.id]);
  assert.deepEqual(entity.payload, person.payload);
  const profile = new GraphAPISource(deps.apiUrl, deps.tokenManager).convertEntity({ ...entity, entity_id: entity.id });
  assert.ok(profile?.type === 'person');
  assert.deepEqual(profile.membership_roles, roles);
  assert.deepEqual(formatGraphProfileLines({ ...profile }), [
    '- **Role**: Maintainer',
    '- **Organization**: Canonical Org',
    '- **Title**: Staff Engineer',
    '- **Membership Role (Canonical Org)**: Director',
  ]);
});

for (const status of [200, 403, 404]) {
  test(`exact person read keeps recorded organization for unmatched membership or HTTP ${status}`, async () => {
    const deps = membershipFixture([{ ...membership, payload: { valid_to: '2000-01-01' } }], status);
    const result = await retrieveGraphEntityWithMembership(personArgs, deps);
    assert.equal(result.status, 'ok');
    const entity = (result.data as { entity: GraphEntity & { id: string } }).entity;
    assert.deepEqual(entity.membership, { status: status === 200 ? 'none' : 'unavailable', org_ids: [], org_names: [], evidence: [] });
    const profile = new GraphAPISource(deps.apiUrl, deps.tokenManager).convertEntity({ ...entity, entity_id: entity.id });
    assert.ok(formatGraphProfileLines({ ...profile }).includes('- **Organization**: Recorded Org'));
  });
}

test('exact person read fails closed on an unexpected edge error or malformed payload', async () => {
  for (const deps of [membershipFixture([], 503), membershipFixture([{ ...membership, payload: null }])]) {
    const result = await retrieveGraphEntityWithMembership(personArgs, deps);
    assert.equal(result.status, 'unavailable');
    assert.equal(result.error?.code, 'graph_source_unavailable');
  }
});

test('exact read leaves missing and replaced identities available for the existing canonical dispatch', async () => {
  const missing = membershipFixture([], 200, []);
  assert.deepEqual((await retrieveGraphEntityWithMembership(personArgs, missing)).data, { entity: null, absence_confirmed: false });
  assert.equal(missing.fetch.mock.calls.length, 1);
  const replaced = membershipFixture([], 200, [{
    ...person, payload: { ...person.payload, status: 'merged', canonical_entity_id: 'per_canonical' },
  }]);
  const result = await retrieveGraphEntityWithMembership(personArgs, replaced);
  assert.equal(result.status, 'ok');
  assert.equal((result.data as { entity: GraphEntity }).entity.payload.canonical_entity_id, 'per_canonical');
  assert.equal(replaced.fetch.mock.calls.length, 1);
});

for (const count of [499, 500]) {
  test(`canonical person remains readable with ${count} visible companies`, async () => {
    const previousId = 'per_previous';
    const previous = {
      ...person, id: previousId, lifecycle_status: 'merged',
      payload: { ...person.payload, canonical_entity_id: person.id },
    };
    const deps = fixture([]);
    deps.fetch.mockImplementation(async input => {
      const { pathname, searchParams } = new URL(String(input));
      if (searchParams.has('ids')) {
        return Response.json({ records: [searchParams.get('ids') === previousId ? previous : person] });
      }
      if (pathname.endsWith('/edges')) {
        const targets = searchParams.get('to_ids')?.split(',');
        return Response.json({ records: targets?.includes(org.id) ? [membership] : [] });
      }
      const otherOrgs = Array.from({ length: count - 1 }, (_, index) => ({ ...org, id: `org_${index}` }));
      return Response.json({ records: [org, ...otherOrgs] });
    });
    const old = await retrieveGraphEntityWithMembership({ ...personArgs, id: previousId }, deps);
    assert.equal(old.status, 'ok');
    const oldEntity = (old.data as { entity: GraphEntity }).entity;
    const result = await retrieveGraphEntityWithMembership({ ...personArgs, id: oldEntity.payload.canonical_entity_id }, deps);
    assert.equal(result.status, 'ok');
    const entity = (result.data as { entity: GraphEntity & { id: string } }).entity;
    assert.equal(entity.id, person.id);
    const profile = new GraphAPISource(deps.apiUrl, deps.tokenManager).convertEntity({ ...entity, entity_id: entity.id });
    assert.deepEqual(entity.membership, count === 500
      ? { status: 'unavailable', org_ids: [], org_names: [], evidence: [] }
      : {
        status: 'resolved',
        org_ids: [org.id],
        org_names: ['Canonical Org'],
        evidence: [{ org_id: org.id, org_name: 'Canonical Org', evidence: {}, evidence_status: 'missing', source_reference: {}, source_status: 'missing' }],
      });
    assert.deepEqual(formatGraphProfileLines({ ...profile }), [
      '- **Role**: Maintainer',
      count === 500 ? '- **Organization**: Recorded Org' : '- **Organization**: Canonical Org',
      '- **Title**: Staff Engineer',
    ]);
    const urls = deps.fetch.mock.calls.map(([url]) => new URL(String(url)));
    assert.deepEqual(urls.slice(0, 3).map(url => url.searchParams.get('ids')), [previousId, person.id, null]);
    assert.equal(urls.filter(url => url.pathname.endsWith('/edges')).length, count === 500 ? 0 : 10);
    const headers = deps.fetch.mock.calls.map(([, init]) => new Headers(init?.headers));
    assert.ok(headers[0].get('Authorization'));
    for (const header of headers) {
      assert.equal(header.get('Authorization'), headers[0].get('Authorization'));
      assert.equal(header.get('x-brainbase-projects'), 'p');
    }
    assert.ok(urls.every(url => url.searchParams.get('project') === 'p'));
  });
}

test('shared profile lines keep non-person display and omit an empty person title', () => {
  const fields = { title: 'Other title', role: 'Role', org: 'Org' };
  const expected = ['- **Role**: Role', '- **Organization**: Org'];
  assert.deepEqual(formatGraphProfileLines({ ...fields, type: 'decision' }), expected);
  assert.deepEqual(formatGraphProfileLines({ ...fields, type: 'person', title: '  ' }), expected);
});
