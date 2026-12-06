/**
 * GraphAPISource: person affiliation (member_of) and title projection.
 * All inputs are synthetic; no network, no real Graph data.
 */

import { afterEach, describe, it } from 'vitest';
import { mock } from 'node:test';
import assert from 'node:assert';
import {
  GRAPH_EDGE_PAGE_LIMIT,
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

  const edgesFor = (url: URL) => {
    const ids = new Set((url.searchParams.get('from_ids') || '').split(','));
    return Response.json({ records: EDGES.filter(edge => ids.has(edge.from_id)) });
  };

  it('reads member_of for active people only and projects it into get_entity', async () => {
    const fetcher = graphFetch(edgesFor);
    const index = await buildIndex(new GraphAPISource('http://localhost:31013', tokenProvider()));
    const edgeCalls = fetcher.mock.calls.map(call => new URL(String(call.arguments[0])))
      .filter(url => url.pathname === '/api/info/graph/edges');
    assert.strictEqual(edgeCalls.length, 1);
    assert.strictEqual(edgeCalls[0].searchParams.get('type'), 'member_of');
    assert.deepStrictEqual(edgeCalls[0].searchParams.get('from_ids')!.split(',').sort(), PEOPLE.map(p => p.entity_id).sort());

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

  it('rejects a malformed edge response instead of treating it as no membership', async () => {
    graphFetch(() => Response.json({ entities: [] }));
    const source = new GraphAPISource('http://localhost:31013', tokenProvider());
    await assert.rejects(source.initialize(), /member_of response did not include a records array/);
  });

  it('splits a batch whose response fills the page, and fails when one person alone fills it', async () => {
    const full = (from: string) => Array.from({ length: GRAPH_EDGE_PAGE_LIMIT }, (_, i) => ({
      from_id: from, to_id: `org_${i}`, rel_type: 'member_of', lifecycle_status: 'active',
    }));
    let batches: string[][] = [];
    graphFetch((url) => {
      const ids = url.searchParams.get('from_ids')!.split(',');
      batches.push(ids);
      return Response.json({ records: ids.length > 1 ? full(ids[0]) : EDGES.filter(e => e.from_id === ids[0]) });
    });
    const source = new GraphAPISource('http://localhost:31013', tokenProvider());
    await source.initialize();
    assert.ok(batches.some(batch => batch.length === PEOPLE.length));
    assert.strictEqual(batches.filter(batch => batch.length === 1).length, PEOPLE.length);
    const person = (await source.getPeople()).find(p => p.id === 'per_multi')!;
    assert.deepStrictEqual(person.org_ids, ['org_alpha', 'org_beta']);

    batches = [];
    graphFetch((url) => Response.json({ records: full(url.searchParams.get('from_ids')!.split(',')[0]) }));
    const overflowing = new GraphAPISource('http://localhost:31013', tokenProvider());
    await assert.rejects(overflowing.initialize(), /reached the 200-row page limit/);
  });

  it('drops rows for people it did not ask about', async () => {
    graphFetch(() => Response.json({ records: [{ from_id: 'per_other', to_id: 'org_alpha', rel_type: 'member_of' }] }));
    const source = new GraphAPISource('http://localhost:31013', tokenProvider());
    await source.initialize();
    const people = await source.getPeople();
    assert.ok(people.every(person => person.membership_status === 'none'));
  });
});
