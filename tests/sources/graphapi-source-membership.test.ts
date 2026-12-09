/**
 * GraphAPISource: person affiliation (member_of) and title projection.
 * All inputs are synthetic; no network, no real Graph data.
 */

import { afterEach, describe, it } from 'vitest';
import { mock } from 'node:test';
import assert from 'node:assert';
import {
  GRAPH_EDGE_PAGE_LIMIT,
  GRAPH_ENTITY_PAGE_LIMIT,
  GraphAPISource,
  GraphSourceUnavailableError,
  applyPersonMembership,
  isActiveGraphEdge,
} from '../../src/sources/graphapi-source.js';
import type { GraphEdgeRecord, GraphEntity, TokenProvider } from '../../src/sources/graphapi-source.js';
import { buildIndex, getEntity } from '../../src/indexer/index.js';
import type { Person } from '../../src/entity-indexer.js';

const NOW = Date.parse('2026-12-06T00:00:00Z');

const ORGS: GraphEntity[] = [
  { entity_id: 'org_alpha', entity_type: 'org', payload: { org_id: 'alpha', name: 'アルファ株式会社' } },
  { entity_id: 'org_beta', entity_type: 'org', payload: { org_id: 'beta', name: 'ベータ合同会社' } },
  { entity_id: 'org_closed', entity_type: 'org', lifecycle_status: 'retired', payload: { name: '解散商事' } },
];

const PEOPLE: GraphEntity[] = [
  { entity_id: 'per_conflict', entity_type: 'person', payload: { name: '例示 一郎', role: 'member', title: '営業部長', org: '旧社名商事' } },
  { entity_id: 'per_none', entity_type: 'person', payload: { name: '例示 二郎', org: '記録だけの会社' } },
  { entity_id: 'per_multi', entity_type: 'person', payload: { name: '例示 三郎' } },
  { entity_id: 'per_hidden', entity_type: 'person', payload: { name: '例示 四郎', org: '見える記録' } },
  { entity_id: 'per_ended', entity_type: 'person', payload: { name: '例示 五郎', org: '前職' } },
  { entity_id: 'per_same', entity_type: 'person', payload: { name: '例示 六郎', org: 'アルファ株式会社' } },
];

const EDGES: GraphEdgeRecord[] = [
  { from_id: 'per_conflict', to_id: 'org_alpha', rel_type: 'member_of', lifecycle_status: 'active' },
  { from_id: 'per_multi', to_id: 'org_beta', rel_type: 'member_of', lifecycle_status: 'active' },
  { from_id: 'per_multi', to_id: 'org_alpha', rel_type: 'member_of', lifecycle_status: 'active' },
  { from_id: 'per_multi', to_id: 'org_alpha', rel_type: 'member_of', lifecycle_status: 'active', payload: { note: 'duplicate' } },
  // An org outside this snapshot (not visible to the caller) must not leak.
  { from_id: 'per_hidden', to_id: 'org_invisible', rel_type: 'member_of', lifecycle_status: 'active' },
  { from_id: 'per_ended', to_id: 'org_alpha', rel_type: 'member_of', lifecycle_status: 'active', payload: { valid_to: '2026-01-01T00:00:00Z' } },
  { from_id: 'per_ended', to_id: 'org_beta', rel_type: 'member_of', lifecycle_status: 'retired' },
  { from_id: 'per_ended', to_id: 'org_closed', rel_type: 'member_of', lifecycle_status: 'active' },
  { from_id: 'per_same', to_id: 'org_alpha', rel_type: 'member_of', lifecycle_status: 'active' },
];

const tokenProvider = () => ({
  getToken: mock.fn(async () => 'mock-token'),
  refresh: mock.fn(async () => {}),
}) as unknown as TokenProvider;

function project(entities: GraphEntity[], edges: GraphEdgeRecord[] | null): Map<string, Person> {
  const source = new GraphAPISource('http://localhost:31013', tokenProvider());
  const applied = applyPersonMembership(structuredClone(entities), edges, NOW);
  return new Map(applied.filter(e => e.entity_type === 'person').map(e => [e.entity_id, source.convertEntity(e) as Person]));
}

describe('GraphAPISource person projection', () => {
  it('does not fail on a stored org that is not a string when member_of resolves', () => {
    const odd: GraphEntity = { entity_id: 'per_odd', entity_type: 'person', payload: { name: '例示 七郎', org: ['旧社名商事'] } };
    const person = project([...ORGS, odd], [{ from_id: 'per_odd', to_id: 'org_alpha', rel_type: 'member_of', lifecycle_status: 'active' }]).get('per_odd')!;
    assert.strictEqual(person.org, 'アルファ株式会社');
    assert.strictEqual(person.org_source, 'member_of');
    assert.strictEqual('org_note' in person, false);
  });

  it('keeps title and role as separate fields', () => {
    const person = project([...ORGS, ...PEOPLE], EDGES).get('per_conflict')!;
    assert.strictEqual(person.title, '営業部長');
    assert.strictEqual(person.role, 'member');
  });

  it('omits title when none is recorded and keeps the legacy role contract', () => {
    const person = project([...ORGS, ...PEOPLE], EDGES).get('per_none')!;
    assert.strictEqual('title' in person, false);
    assert.strictEqual(person.role, '');
  });

  it('shows the member_of org when payload.org contradicts it, keeping the text only as a note', () => {
    const person = project([...ORGS, ...PEOPLE], EDGES).get('per_conflict')!;
    assert.strictEqual(person.org, 'アルファ株式会社');
    assert.strictEqual(person.org_source, 'member_of');
    assert.deepStrictEqual(person.org_ids, ['org_alpha']);
    assert.strictEqual(person.membership_status, 'resolved');
    assert.strictEqual(person.org_note, '旧社名商事');
  });

  it('adds no note when payload.org agrees with member_of', () => {
    const person = project([...ORGS, ...PEOPLE], EDGES).get('per_same')!;
    assert.strictEqual(person.org, 'アルファ株式会社');
    assert.strictEqual('org_note' in person, false);
  });

  it('keeps the recorded text when no member_of exists, marked as payload', () => {
    const person = project([...ORGS, ...PEOPLE], EDGES).get('per_none')!;
    assert.strictEqual(person.org, '記録だけの会社');
    assert.strictEqual(person.org_source, 'payload');
    assert.strictEqual(person.membership_status, 'none');
    assert.deepStrictEqual(person.org_ids, []);
  });

  it('lists every active member_of org once, in name order', () => {
    const person = project([...ORGS, ...PEOPLE], EDGES).get('per_multi')!;
    assert.deepStrictEqual(person.org_ids, ['org_alpha', 'org_beta']);
    assert.strictEqual(person.org, 'アルファ株式会社、ベータ合同会社');
    assert.strictEqual(person.org_source, 'member_of');
  });

  it('never reveals an org that is not in the caller snapshot', () => {
    const person = project([...ORGS, ...PEOPLE], EDGES).get('per_hidden')!;
    assert.strictEqual(person.org, '見える記録');
    assert.strictEqual(person.org_source, 'payload');
    assert.deepStrictEqual(person.org_ids, []);
    assert.doesNotMatch(JSON.stringify(person), /org_invisible/);
  });

  it('ignores ended, retired, and inactive-org memberships', () => {
    const person = project([...ORGS, ...PEOPLE], EDGES).get('per_ended')!;
    assert.strictEqual(person.org, '前職');
    assert.strictEqual(person.membership_status, 'none');
  });

  it('marks the read as unavailable and keeps the legacy text when edges could not be read', () => {
    const person = project([...ORGS, ...PEOPLE], null).get('per_conflict')!;
    assert.strictEqual(person.org, '旧社名商事');
    assert.strictEqual(person.org_source, 'payload');
    assert.strictEqual(person.membership_status, 'unavailable');
  });

  it('reports none as the source when neither edge nor text exists', () => {
    const person = project([...ORGS, ...PEOPLE], []).get('per_multi')!;
    assert.strictEqual(person.org, '');
    assert.strictEqual(person.org_source, 'none');
  });

  it('treats an unreadable end date as not current', () => {
    const edge: GraphEdgeRecord = { from_id: 'a', to_id: 'b', rel_type: 'member_of', payload: { valid_to: 'someday' } };
    assert.strictEqual(isActiveGraphEdge(edge, NOW), false);
    assert.strictEqual(isActiveGraphEdge({ ...edge, payload: { valid_to: '2027-01-01T00:00:00Z' } }, NOW), true);
  });
});

describe('GraphAPISource member_of read', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  function graphFetch(edgeResponse: (url: URL) => Response) {
    const fetcher = mock.fn(async (input: string) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/info/graph/edges') return edgeResponse(url);
      const type = url.searchParams.get('type');
      const entities = type === 'org' ? ORGS : type === 'person' ? PEOPLE : [];
      return Response.json({ entities });
    });
    global.fetch = fetcher as unknown as typeof fetch;
    return fetcher;
  }

  // Honours from_ids and to_ids the way the upstream edge list does.
  const edgesFor = (url: URL, edges: GraphEdgeRecord[] = EDGES) => {
    const from = new Set((url.searchParams.get('from_ids') || '').split(','));
    const to = url.searchParams.get('to_ids');
    const toIds = to === null ? null : new Set(to.split(','));
    return Response.json({ records: edges.filter(edge => from.has(edge.from_id) && (!toIds || toIds.has(edge.to_id))) });
  };

  it('reads member_of for active people only and projects it into get_entity', async () => {
    const fetcher = graphFetch(edgesFor);
    const index = await buildIndex(new GraphAPISource('http://localhost:31013', tokenProvider()));
    const edgeCalls = fetcher.mock.calls.map(call => new URL(String(call.arguments[0])))
      .filter(url => url.pathname === '/api/info/graph/edges');
    assert.strictEqual(edgeCalls.length, 1);
    assert.strictEqual(edgeCalls[0].searchParams.get('type'), 'member_of');
    assert.deepStrictEqual(edgeCalls[0].searchParams.get('from_ids')!.split(',').sort(), PEOPLE.map(p => p.entity_id).sort());
    // Only active orgs from the caller's own snapshot are asked for.
    assert.deepStrictEqual(edgeCalls[0].searchParams.get('to_ids')!.split(',').sort(), ['org_alpha', 'org_beta']);

    const person = getEntity(index, 'person', 'per_conflict') as Person;
    assert.strictEqual(person.org, 'アルファ株式会社');
    assert.strictEqual(person.org_note, '旧社名商事');
    assert.strictEqual(person.title, '営業部長');
    assert.strictEqual(person.role, 'member');
  });

  for (const status of [403, 404]) {
    it(`keeps the legacy projection when the edge read returns ${status}`, async () => {
      graphFetch(() => new Response('', { status }));
      const source = new GraphAPISource('http://localhost:31013', tokenProvider());
      await source.initialize();
      const person = (await source.getPeople()).find(p => p.id === 'per_conflict')!;
      assert.strictEqual(person.org, '旧社名商事');
      assert.strictEqual(person.membership_status, 'unavailable');
    });
  }

  it('fails the snapshot loudly on any other edge read failure', async () => {
    graphFetch(() => new Response('', { status: 503 }));
    const source = new GraphAPISource('http://localhost:31013', tokenProvider());
    await assert.rejects(source.initialize(), (error: unknown) => {
      assert.ok(error instanceof GraphSourceUnavailableError);
      assert.strictEqual(error.entityType, 'member_of');
      return true;
    });
  });

  it('sends the member_of read with the same host-resolved scope headers as the entity reads', async () => {
    const fetcher = graphFetch(edgesFor);
    const source = new GraphAPISource('http://localhost:31013', tokenProvider(), ['alpha-project'], {
      resolveRequestScope: (token, defaults) => {
        assert.strictEqual(token, 'mock-token');
        assert.strictEqual(defaults.projects, 'alpha-project');
        return { projects: 'scoped-project', role: 'viewer', clearance: 'internal' };
      },
    });
    await source.initialize();
    const seen = fetcher.mock.calls.map(call => {
      const init = call.arguments[1] as RequestInit | undefined;
      const headers = new Headers(init?.headers);
      return {
        path: new URL(String(call.arguments[0])).pathname,
        auth: headers.get('authorization'),
        projects: headers.get('x-brainbase-projects'),
        role: headers.get('x-brainbase-role'),
        clearance: headers.get('x-brainbase-clearance'),
        redirect: init?.redirect,
      };
    });
    const edgeReads = seen.filter(call => call.path === '/api/info/graph/edges');
    assert.strictEqual(edgeReads.length, 1);
    for (const call of seen) {
      assert.deepStrictEqual(
        { auth: call.auth, projects: call.projects, role: call.role, clearance: call.clearance, redirect: call.redirect },
        { auth: 'Bearer mock-token', projects: 'scoped-project', role: 'viewer', clearance: 'internal', redirect: 'error' },
      );
    }
  });

  it('restarts the whole snapshot once after a 401 on the member_of read, and fails on a second 401', async () => {
    let edgeStatus = 401;
    let edgeReads = 0;
    graphFetch(url => {
      edgeReads += 1;
      if (edgeReads === 1) return new Response('', { status: 401 });
      return edgeStatus === 401 ? new Response('', { status: 401 }) : edgesFor(url);
    });
    const tokens = tokenProvider();
    edgeStatus = 200;
    const source = new GraphAPISource('http://localhost:31013', tokens);
    await source.initialize();
    assert.strictEqual((tokens.refresh as unknown as ReturnType<typeof mock.fn>).mock.callCount(), 1);
    assert.strictEqual(edgeReads, 2);
    assert.strictEqual((await source.getPeople()).find(p => p.id === 'per_conflict')!.org, 'アルファ株式会社');

    edgeReads = 0;
    edgeStatus = 401;
    const rejected = tokenProvider();
    const failing = new GraphAPISource('http://localhost:31014', rejected);
    await assert.rejects(failing.initialize(), (error: unknown) => {
      assert.ok(error instanceof GraphSourceUnavailableError);
      assert.strictEqual(error.status, 401);
      return true;
    });
    assert.strictEqual((rejected.refresh as unknown as ReturnType<typeof mock.fn>).mock.callCount(), 1);
    assert.strictEqual(edgeReads, 2);
  });

  it('rejects a malformed edge response instead of treating it as no membership', async () => {
    graphFetch(() => Response.json({ entities: [] }));
    const source = new GraphAPISource('http://localhost:31013', tokenProvider());
    await assert.rejects(source.initialize(), /member_of response did not include a records array/);
  });

  it('splits a batch whose response fills the page, and fails only when one person and one org fill it', async () => {
    const full = (from: string, to: string) => Array.from({ length: GRAPH_EDGE_PAGE_LIMIT }, () => ({
      from_id: from, to_id: to, rel_type: 'member_of', lifecycle_status: 'active',
    }));
    let batches: Array<{ people: string[]; orgs: string[] }> = [];
    graphFetch((url) => {
      const people = url.searchParams.get('from_ids')!.split(',');
      const orgs = url.searchParams.get('to_ids')!.split(',');
      batches.push({ people, orgs });
      return people.length > 1 || orgs.length > 1 ? Response.json({ records: full(people[0], orgs[0]) }) : edgesFor(url);
    });
    const source = new GraphAPISource('http://localhost:31013', tokenProvider());
    await source.initialize();
    assert.ok(batches.some(batch => batch.people.length === PEOPLE.length && batch.orgs.length === 2));
    // Every person/org pair ends up read on its own, so nothing is truncated.
    assert.strictEqual(batches.filter(batch => batch.people.length === 1 && batch.orgs.length === 1).length, PEOPLE.length * 2);
    const person = (await source.getPeople()).find(p => p.id === 'per_multi')!;
    assert.deepStrictEqual(person.org_ids, ['org_alpha', 'org_beta']);

    batches = [];
    graphFetch((url) => Response.json({
      records: full(url.searchParams.get('from_ids')!.split(',')[0], url.searchParams.get('to_ids')!.split(',')[0]),
    }));
    const overflowing = new GraphAPISource('http://localhost:31013', tokenProvider());
    await assert.rejects(overflowing.initialize(), /reached the 200-row page limit/);
  });

  it('keeps the index available when one person has 200 member_of edges to projects', async () => {
    // Review on #1188 @0f3f35b: project memberships filled the page before
    // the org filter ran and stopped the whole index.
    const projects = Array.from({ length: GRAPH_EDGE_PAGE_LIMIT }, (_, i) => ({
      entity_id: `prj_${i}`, entity_type: 'project', payload: { name: `案件${i}` },
    }));
    const edges: GraphEdgeRecord[] = [
      ...projects.map(p => ({ from_id: 'per_conflict', to_id: p.entity_id, rel_type: 'member_of', lifecycle_status: 'active' })),
      { from_id: 'per_conflict', to_id: 'org_alpha', rel_type: 'member_of', lifecycle_status: 'active' },
    ];
    const fetcher = mock.fn(async (input: string) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/info/graph/edges') return edgesFor(url, edges);
      const type = url.searchParams.get('type');
      const entities = type === 'org' ? ORGS : type === 'person' ? PEOPLE : type === 'project' ? projects : [];
      return Response.json({ entities });
    });
    global.fetch = fetcher as unknown as typeof fetch;
    const source = new GraphAPISource('http://localhost:31013', tokenProvider());
    await source.initialize();
    assert.strictEqual((await source.getProjects()).length, GRAPH_EDGE_PAGE_LIMIT);
    const person = (await source.getPeople()).find(p => p.id === 'per_conflict')!;
    assert.deepStrictEqual(person.org_ids, ['org_alpha']);
  });

  it('skips the edge read when the snapshot has no active org', async () => {
    const fetcher = mock.fn(async (input: string) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/info/graph/edges') throw new Error('edge read must not run');
      const type = url.searchParams.get('type');
      return Response.json({ entities: type === 'person' ? PEOPLE : type === 'org' ? [ORGS[2]] : [] });
    });
    global.fetch = fetcher as unknown as typeof fetch;
    const source = new GraphAPISource('http://localhost:31013', tokenProvider());
    await source.initialize();
    const person = (await source.getPeople()).find(p => p.id === 'per_conflict')!;
    assert.strictEqual(person.org, '旧社名商事');
    assert.strictEqual(person.membership_status, 'none');
  });

  for (const payload of [[{ valid_to: '2020-01-01T00:00:00Z' }], 'ended', 0, null]) {
    it(`rejects an edge whose payload is ${JSON.stringify(payload)} instead of treating it as current`, async () => {
      graphFetch(() => Response.json({
        records: [{ from_id: 'per_conflict', to_id: 'org_alpha', rel_type: 'member_of', lifecycle_status: 'active', payload }],
      }));
      const source = new GraphAPISource('http://localhost:31013', tokenProvider());
      await assert.rejects(source.initialize(), /member_of response included an invalid payload at index 0/);
    });
  }

  it('drops rows for orgs it did not ask about', async () => {
    graphFetch(() => Response.json({ records: [{ from_id: 'per_conflict', to_id: 'org_unasked', rel_type: 'member_of' }] }));
    const source = new GraphAPISource('http://localhost:31013', tokenProvider());
    await source.initialize();
    assert.strictEqual((await source.getPeople()).find(p => p.id === 'per_conflict')!.membership_status, 'none');
  });

  it('drops rows for people it did not ask about', async () => {
    graphFetch(() => Response.json({ records: [{ from_id: 'per_other', to_id: 'org_alpha', rel_type: 'member_of' }] }));
    const source = new GraphAPISource('http://localhost:31013', tokenProvider());
    await source.initialize();
    const people = await source.getPeople();
    assert.ok(people.every(person => person.membership_status === 'none'));
  });
});

/**
 * Growin 3-C: MCP must agree with the organization Web "人と会社" rule on which
 * memberships are current, and must keep "no edge" apart from "could not read
 * every org". Synthetic fixture only.
 */
describe('GraphAPISource member_of validity (organization Web parity)', () => {
  const member = (to: string, payload?: Record<string, unknown>): GraphEdgeRecord => ({
    from_id: 'per_probe', to_id: to, rel_type: 'member_of', lifecycle_status: 'active', ...(payload ? { payload } : {}),
  });
  const probe: GraphEntity = { entity_id: 'per_probe', entity_type: 'person', payload: { name: '検証 相手', org: '記録だけの会社' } };
  const one = (edges: GraphEdgeRecord[] | null, entities: GraphEntity[] = [...ORGS, probe]) => project(entities, edges).get('per_probe')!;

  it('shows the org of a visible current member_of edge, not the recorded text', () => {
    const person = one([member('org_beta')]);
    assert.strictEqual(person.org, 'ベータ合同会社');
    assert.strictEqual(person.org_source, 'member_of');
    assert.strictEqual(person.membership_status, 'resolved');
    assert.deepStrictEqual(person.org_ids, ['org_beta']);
    assert.strictEqual(person.org_note, '記録だけの会社');
  });

  it('keeps a person with no member_of edge apart from an unreadable affiliation', () => {
    const noEdge = one([]);
    assert.strictEqual(noEdge.membership_status, 'none');
    assert.deepStrictEqual(noEdge.org_ids, []);
    assert.strictEqual(noEdge.org_source, 'payload');
    const unreadable = one(null);
    assert.strictEqual(unreadable.membership_status, 'unavailable');
    assert.deepStrictEqual(unreadable.org_ids, []);
  });

  it('does not count a membership that starts in the future', () => {
    for (const key of ['valid_from', 'validFrom', 'effective_at', 'started_at']) {
      assert.strictEqual(one([member('org_alpha', { [key]: '2027-01-01T00:00:00Z' })]).membership_status, 'none', key);
      assert.deepStrictEqual(one([member('org_alpha', { [key]: '2026-01-01' })]).org_ids, ['org_alpha'], key);
    }
  });

  it('honours every end-date key the Web reads', () => {
    for (const key of ['valid_to', 'validTo', 'valid_until', 'expires_at', 'ended_at', 'retired_at', 'superseded_at']) {
      assert.strictEqual(one([member('org_alpha', { [key]: '2026-12-01T00:00:00Z' })]).membership_status, 'none', key);
      assert.deepStrictEqual(one([member('org_alpha', { [key]: '2027-01-01T00:00:00Z' })]).org_ids, ['org_alpha'], key);
    }
  });

  it('treats an unreadable start date as not current', () => {
    assert.strictEqual(isActiveGraphEdge({ ...member('org_alpha'), payload: { valid_from: 'soon' } }, NOW), false);
    assert.strictEqual(isActiveGraphEdge({ ...member('org_alpha'), payload: { started_at: 20260101 } }, NOW), false);
  });

  it('does not show an org whose own validity has ended or not begun', () => {
    const ended: GraphEntity = { entity_id: 'org_ended', entity_type: 'org', payload: { name: '終了商事', valid_to: '2026-06-01T00:00:00Z' } };
    const future: GraphEntity = { entity_id: 'org_future', entity_type: 'org', payload: { name: '設立前商事', valid_from: '2027-04-01T00:00:00Z' } };
    const person = one([member('org_ended'), member('org_future'), member('org_alpha')], [...ORGS, ended, future, probe]);
    assert.deepStrictEqual(person.org_ids, ['org_alpha']);
  });

  it('gives a person whose own validity has ended no membership', () => {
    const left: GraphEntity = { ...probe, payload: { ...probe.payload, valid_to: '2026-06-01T00:00:00Z' } };
    assert.strictEqual(one([member('org_alpha')], [...ORGS, left]).membership_status, 'none');
  });
});

describe('GraphAPISource member_of read with a full org page', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('marks affiliation unavailable instead of none when the org list fills the page', async () => {
    const orgs = Array.from({ length: GRAPH_ENTITY_PAGE_LIMIT }, (_, i) => ({
      entity_id: `org_${i}`, entity_type: 'org', payload: { name: `会社${i}` },
    }));
    const fetcher = mock.fn(async (input: string) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/info/graph/edges') throw new Error('edge read must not run on an incomplete org list');
      const type = url.searchParams.get('type');
      return Response.json({ entities: type === 'org' ? orgs : type === 'person' ? PEOPLE : [] });
    });
    global.fetch = fetcher as unknown as typeof fetch;
    const source = new GraphAPISource('http://localhost:31013', tokenProvider());
    await source.initialize();
    const person = (await source.getPeople()).find(p => p.id === 'per_conflict')!;
    assert.strictEqual(person.membership_status, 'unavailable');
    assert.strictEqual(person.org, '旧社名商事');
    assert.strictEqual(person.org_source, 'payload');
  });
});
