/**
 * Growin 3-C: MCP get_entity / resolve_entity carry each record's own source
 * reference, and a person's current member_of edges carry their body and
 * reference. All inputs are synthetic; no network, no real Graph data.
 * The person and membership payloads follow the organization contract
 * fixture `tests/fixtures/graph/person-membership-evidence.json`.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGraphMcpServer, createMcpEntityIndex } from '../../src/server.js';
import { GraphAPISource } from '../../src/sources/graphapi-source.js';
import type { TokenProvider } from '../../src/sources/graphapi-source.js';

const ORGS = [
  { entity_id: 'org_company', entity_type: 'org', payload: { name: 'Synthetic Company', source: 'registry_import' } },
  { entity_id: 'org_other', entity_type: 'org', payload: { name: 'Other Company' } },
  { entity_id: 'org_closed', entity_type: 'org', payload: { name: 'Closed Company', valid_to: '2020-01-01T00:00:00Z' } },
];

const PEOPLE = [
  {
    entity_id: 'per_synthetic_evidence',
    entity_type: 'person',
    payload: {
      name: 'Synthetic Person',
      title: 'Delivery Lead',
      description: 'The synthetic appointment record states the title Delivery Lead.',
      source_pointer: { uri: 'https://fixture.invalid/appointments/1' },
      provenance: { sourceKind: 'document', sourceId: 'synthetic-appointment-1' },
      source_refs: ['https://fixture.invalid/appointments/1'],
    },
  },
  // Same name, no recorded source: must stay a separate candidate marked missing.
  { entity_id: 'per_same_name', entity_type: 'person', payload: { name: 'Synthetic Person', source: null } },
  { entity_id: 'per_no_basis', entity_type: 'person', payload: { name: 'Bare Member' } },
  // Numeric record references (organization contract #1859 keeps JSON values as is).
  {
    entity_id: 'per_numbered',
    entity_type: 'person',
    payload: { name: 'Numbered Member', source_pointer: { record: 37 }, provenance: 37, source_refs: [37] },
  },
];

const RACI = [
  {
    entity_id: 'rac_with_source',
    entity_type: 'raci_assignment',
    payload: { name: 'Delivery RACI', org_id: 'org_company', source: 'slack_import' },
  },
  { entity_id: 'rac_without_source', entity_type: 'raci_assignment', payload: { name: 'Legacy RACI', org_id: 'org_other', source: null } },
];

const EDGES = [
  {
    id: 'edge_roster_2',
    project_code: 'alpha',
    updated_at: '2026-12-01T00:00:00Z',
    from_id: 'per_synthetic_evidence',
    to_id: 'org_company',
    rel_type: 'member_of',
    lifecycle_status: 'active',
    payload: {
      description: 'The synthetic roster lists the person as a member of the company.',
      source_pointer: { uri: 'https://fixture.invalid/rosters/2' },
      provenance: { sourceKind: 'document', sourceId: 'synthetic-roster-2' },
      source_refs: ['https://fixture.invalid/rosters/2'],
    },
  },
  // Ended edge: its basis must not be shown as current evidence.
  {
    id: 'edge_ended',
    from_id: 'per_synthetic_evidence',
    to_id: 'org_other',
    rel_type: 'member_of',
    lifecycle_status: 'active',
    payload: { valid_to: '2020-01-01T00:00:00Z', description: 'Old roster.', source_refs: ['https://fixture.invalid/old'] },
  },
  // Edge to an org the caller cannot read: neither the org nor its basis may leak.
  {
    id: 'edge_hidden',
    from_id: 'per_synthetic_evidence',
    to_id: 'org_invisible',
    rel_type: 'member_of',
    lifecycle_status: 'active',
    payload: { description: 'Hidden roster.', source_refs: ['https://fixture.invalid/hidden'] },
  },
  // A current edge with no body and no reference (what most writers store today).
  { id: 'edge_bare', from_id: 'per_no_basis', to_id: 'org_other', rel_type: 'member_of', lifecycle_status: 'active', payload: {} },
  {
    id: 'edge_numbered',
    from_id: 'per_numbered',
    to_id: 'org_company',
    rel_type: 'member_of',
    lifecycle_status: 'active',
    payload: { description: 'roster', source_pointer: { record: 37 }, provenance: 37, source_refs: [37] },
  },
];

const tokenProvider = () => ({
  getToken: vi.fn(async () => 'mock-token'),
  refresh: vi.fn(async () => {}),
}) as unknown as TokenProvider;

function mockGraph(edgeStatus = 200) {
  global.fetch = vi.fn(async (input: string) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/info/graph/edges') {
      if (edgeStatus !== 200) return new Response('', { status: edgeStatus });
      const from = new Set((url.searchParams.get('from_ids') || '').split(','));
      const to = new Set((url.searchParams.get('to_ids') || '').split(','));
      return Response.json({ records: EDGES.filter(edge => from.has(edge.from_id) && to.has(edge.to_id)) });
    }
    const type = url.searchParams.get('type');
    const entities = type === 'org' ? ORGS : type === 'person' ? PEOPLE : type === 'raci_assignment' ? RACI : [];
    return Response.json({ entities });
  }) as unknown as typeof fetch;
}

async function withClient<T>(run: (call: (name: string, args: Record<string, unknown>) => Promise<any>) => Promise<T>) {
  const source = new GraphAPISource('http://localhost:31013', tokenProvider());
  const server = createGraphMcpServer({ index: createMcpEntityIndex(source) });
  const client = new Client({ name: 'provenance-test', version: '1.0.0' });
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

describe('MCP source reference and member_of basis (Graph source)', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('get_entity returns the person reference and each current member_of edge with its body and reference', async () => {
    mockGraph();
    const person = await withClient(call => call('get_entity', { type: 'person', id: 'per_synthetic_evidence' }));
    expect(person.source_status).toBe('present');
    expect(person.source_reference).toEqual({
      source_pointer: { uri: 'https://fixture.invalid/appointments/1' },
      provenance: { sourceKind: 'document', sourceId: 'synthetic-appointment-1' },
      source_refs: ['https://fixture.invalid/appointments/1'],
    });
    expect(person.retrieval_evidence.description).toBe('The synthetic appointment record states the title Delivery Lead.');
    expect(person.org_ids).toEqual(['org_company']);
    expect(person.member_of_evidence).toEqual([{
      org_id: 'org_company',
      org_name: 'Synthetic Company',
      edge_id: 'edge_roster_2',
      project_code: 'alpha',
      updated_at: '2026-12-01T00:00:00Z',
      source_reference: {
        source_pointer: { uri: 'https://fixture.invalid/rosters/2' },
        provenance: { sourceKind: 'document', sourceId: 'synthetic-roster-2' },
        source_refs: ['https://fixture.invalid/rosters/2'],
      },
      source_status: 'present',
      evidence: {
        description: 'The synthetic roster lists the person as a member of the company.',
        source_pointer: { uri: 'https://fixture.invalid/rosters/2' },
        provenance: { sourceKind: 'document', sourceId: 'synthetic-roster-2' },
        source_refs: ['https://fixture.invalid/rosters/2'],
      },
      evidence_status: 'present',
    }]);
    // Ended and invisible edges leave no trace in the response.
    const text = JSON.stringify(person);
    for (const leaked of ['edge_ended', 'edge_hidden', 'org_invisible', 'Hidden roster', 'Old roster']) {
      expect(text).not.toContain(leaked);
    }
  });

  it('marks a current edge with no body or reference as missing instead of filling it in', async () => {
    mockGraph();
    const person = await withClient(call => call('get_entity', { type: 'person', id: 'per_no_basis' }));
    expect(person.membership_status).toBe('resolved');
    expect(person.source_status).toBe('missing');
    expect(person.source_reference).toEqual({});
    expect(person.member_of_evidence).toEqual([{
      org_id: 'org_other',
      org_name: 'Other Company',
      edge_id: 'edge_bare',
      source_reference: {},
      source_status: 'missing',
      evidence: {},
      evidence_status: 'missing',
    }]);
  });

  it('keeps numeric record references on the person and the edge, matching the edge evidence', async () => {
    mockGraph();
    const [person, resolved] = await withClient(async call => [
      await call('get_entity', { type: 'person', id: 'per_numbered' }),
      await call('resolve_entity', { query: 'Numbered Member', types: ['person'] }),
    ]);
    const numbered = { source_pointer: { record: 37 }, provenance: 37, source_refs: [37] };
    expect(person).toMatchObject({ source_reference: numbered, source_status: 'present' });
    expect(resolved.candidates[0]).toMatchObject({ entity_id: 'per_numbered', source_reference: numbered, source_status: 'present' });
    expect(person.member_of_evidence).toEqual([{
      org_id: 'org_company',
      org_name: 'Synthetic Company',
      edge_id: 'edge_numbered',
      source_reference: numbered,
      source_status: 'present',
      evidence: { description: 'roster', ...numbered },
      evidence_status: 'present',
    }]);
  });

  for (const status of [403, 404]) {
    it(`returns no member_of basis when the edge read returns ${status}`, async () => {
      mockGraph(status);
      const person = await withClient(call => call('get_entity', { type: 'person', id: 'per_synthetic_evidence' }));
      expect(person.membership_status).toBe('unavailable');
      expect(person.member_of_evidence).toEqual([]);
      // The person's own reference does not depend on the edge read.
      expect(person.source_status).toBe('present');
    });
  }

  it('resolve_entity keeps two people with one name apart, each with its own reference, in id order', async () => {
    mockGraph();
    const result = await withClient(call => call('resolve_entity', { query: 'Synthetic Person', types: ['person'] }));
    const people = result.candidates.filter((candidate: { type: string; name: string }) =>
      candidate.type === 'person' && candidate.name === 'Synthetic Person');
    expect(people.map((candidate: { entity_id: string }) => candidate.entity_id)).toEqual(['per_same_name', 'per_synthetic_evidence']);
    expect(people[0].score).toBe(people[1].score);
    expect(people[0]).toMatchObject({ source_status: 'missing', source_reference: {} });
    expect(people[0]).not.toHaveProperty('member_of_evidence');
    expect(people[1].source_status).toBe('present');
    expect(people[1].source_reference.source_refs).toEqual(['https://fixture.invalid/appointments/1']);
    expect(people[1].member_of_evidence.map((item: { edge_id: string }) => item.edge_id)).toEqual(['edge_roster_2']);
    // Existing candidate fields are unchanged.
    expect(people[1]).toMatchObject({ name: 'Synthetic Person', confidence: 'high', matched_fields: expect.arrayContaining(['name']) });
  });

  it('resolve_entity and get_entity keep a stored RACI source and never invent one for a null source', async () => {
    mockGraph();
    const [withSource, withoutSource, resolved] = await withClient(async call => [
      await call('get_entity', { type: 'raci', id: 'org_company' }),
      await call('get_entity', { type: 'raci', id: 'org_other' }),
      await call('resolve_entity', { query: 'Delivery RACI', types: ['raci'] }),
    ]);
    expect(withSource).toMatchObject({ source: 'slack_import', source_reference: { source: 'slack_import' }, source_status: 'present' });
    expect(withoutSource.source_status).toBe('missing');
    expect(withoutSource.source_reference).toEqual({});
    expect(resolved.candidates[0]).toMatchObject({ entity_id: 'rac_with_source', source_reference: { source: 'slack_import' }, source_status: 'present' });
  });
});

describe('search evidence', () => {
  it('carries payload.source_refs as a reference without counting it as body', async () => {
    const { bodyEvidenceFields, extractEvidence } = await import('../../src/retrieval/evidence.js');
    const evidence = extractEvidence({ source_refs: ['https://fixture.invalid/rosters/2'], name: 'ignored' });
    expect(evidence).toEqual({ source_refs: ['https://fixture.invalid/rosters/2'] });
    expect(bodyEvidenceFields(evidence)).toEqual([]);
  });
});
