/**
 * Item 5827 (BB-131): a lookup read returns the relation-derived fields its
 * contract accepts. All rows are synthetic; no network, no real data.
 */
import { describe, expect, it } from 'vitest';

import { createKnowledgeLookup, prepareKnowledgeAction, recordKnowledgeResult } from '../src/knowledge-continuation.js';
import { handleKnowledgeLookupToolCall, type KnowledgeLookupDependencies } from '../src/knowledge-lookup.js';
import { handleKnowledgeResolutionToolCall } from '../src/knowledge-resolution-tools.js';

type Row = Record<string, unknown> & { id: string };
const PERSON: Row = { id: 'per_a', entity_type: 'person', project_code: 'alpha', payload: { name: 'Person A' } };
const ORG: Row = { id: 'org_main', entity_type: 'org', project_code: 'alpha', payload: { name: 'Main Org', description: 'Partner.' } };
const ENTITIES: Row[] = [
  PERSON,
  { id: 'per_none', entity_type: 'person', project_code: 'alpha', payload: { name: 'Person None' } },
  ORG,
  { id: 'org_lab', entity_type: 'org', project_code: 'alpha', payload: { name: 'Lab Org' } },
  { id: 'org_alone', entity_type: 'org', project_code: 'alpha', payload: { name: 'Alone Org' } },
  { id: 'org_aliased', entity_type: 'org', project_code: 'alpha', payload: { name: 'Aliased Org' } },
  { id: 'org_legacy', entity_type: 'org_alias', project_code: 'alpha', payload: { canonical_entity_id: 'org_aliased' } },
  { id: 'org_retired_alias', entity_type: 'org_alias', project_code: 'alpha', lifecycle_status: 'retired', payload: { canonical_entity_id: 'org_main' } },
  { id: 'per_aliased', entity_type: 'person', project_code: 'alpha', payload: { name: 'Aliased Person' } },
  { id: 'per_legacy', entity_type: 'person_alias', project_code: 'alpha', payload: { canonical_entity_id: 'per_aliased' } },
  { id: 'org_odd', entity_type: 'org', project_code: 'alpha', payload: { name: 'Odd Org', aliases: { ja: 'Odd' } } },
  { id: 'org_hidden', entity_type: 'org', project_code: 'secret', payload: { name: 'Hidden Org' } },
  { id: 'org_ended', entity_type: 'org', project_code: 'alpha', lifecycle_status: 'retired', payload: { name: 'Ended Org' } },
  { id: 'ent_alpha', entity_type: 'project', project_id: 'scope_alpha', project_code: 'alpha', payload: { code: 'alpha', name: 'Alpha' } },
  { id: 'ent_beta', entity_type: 'project', project_id: 'scope_beta', project_code: 'beta', payload: { code: 'beta', name: 'Beta' } },
  // Scope id on the row, person in the payload.
  { id: 'rac_payload', entity_type: 'raci_assignment', project_id: 'scope_alpha', project_code: 'alpha', payload: { person_id: 'per_a', role_code: 'A', authority_scope: 'Final approval', source: 'ledger' } },
  // Person named only by the assigned_to edge.
  { id: 'rac_edge', entity_type: 'raci_assignment', project_id: 'ent_beta', project_code: 'beta', payload: { role_code: 'R' } },
  { id: 'rac_ended', entity_type: 'raci_assignment', project_id: 'ent_beta', project_code: 'beta', payload: { person_id: 'per_a', role_code: 'I', valid_to: '2020-01-01' } },
  { id: 'rac_other', entity_type: 'raci_assignment', project_id: 'ent_beta', project_code: 'beta', payload: { person_id: 'per_x', role_code: 'C' } },
  { id: 'rac_hidden', entity_type: 'raci_assignment', project_id: 'ent_secret', project_code: 'secret', payload: { person_id: 'per_a', role_code: 'A' } },
];
const EDGES = [
  { id: 'e_member', from_id: 'per_a', to_id: 'ent_alpha', rel_type: 'member_of', payload: { source: 'roster' } },
  { id: 'e_assigned', from_id: 'rac_edge', to_id: 'per_a', rel_type: 'assigned_to', payload: {} },
  // The other organization records the edge, as BAAO Labs -> BAAO does.
  { id: 'e_lab', from_id: 'org_lab', to_id: 'org_main', rel_type: 'related_to', payload: { role: 'Subsidiary' } },
  { id: 'e_project', from_id: 'org_main', to_id: 'ent_beta', rel_type: 'related_to', payload: { role: 'Partner' } },
  { id: 'e_hidden', from_id: 'org_hidden', to_id: 'org_main', rel_type: 'related_to', payload: {} },
  { id: 'e_ended', from_id: 'org_main', to_id: 'org_ended', rel_type: 'related_to', payload: {} },
  { id: 'e_expired', from_id: 'org_main', to_id: 'org_lab', rel_type: 'related_to', payload: { valid_to: '2020-01-01' } },
];

const jwt = `x.${Buffer.from(JSON.stringify({ projectCodes: ['alpha', 'beta'] })).toString('base64url')}.x`;

/** Serves rows the way the Graph API filters them; `fail` overrides one read. */
function lookup(entityType: string, entityId: string, requiredFields: string[],
  fail: (url: URL) => Response | undefined = () => undefined) {
  const urls: URL[] = [];
  const result = handleKnowledgeResolutionToolCall('brainbase_knowledge_lookup', {
    question: 'Synthetic question', target_hint: 'Synthetic target', required_fields: requiredFields,
    next_action: { kind: 'read', entity_id: entityId, entity_type: entityType },
  }, {
    apiUrl: 'https://graph.example.test',
    configuredProjectCodes: ['alpha', 'beta'],
    tokenManager: { getToken: async () => jwt },
    fetch: async input => {
      const url = new URL(String(input));
      urls.push(url);
      const failed = fail(url);
      if (failed) return failed;
      const get = (key: string) => url.searchParams.get(key);
      const list = (key: string) => get(key)?.split(',');
      if (url.pathname.endsWith('/edges')) {
        return Response.json({ records: EDGES.filter(edge => (!get('type') || edge.rel_type === get('type'))
          && (!get('from') || edge.from_id === get('from')) && (!get('to') || edge.to_id === get('to'))
          && (!list('from_ids') || list('from_ids')!.includes(edge.from_id))
          && (!list('to_ids') || list('to_ids')!.includes(edge.to_id))) });
      }
      return Response.json({ records: ENTITIES.filter(row => (!get('type') || row.entity_type === get('type'))
        && (!list('ids') || list('ids')!.includes(row.id))) });
    },
  });
  return result.then(value => ({ urls, result: value!, data: value!.data as {
    outcome: string; missing_fields: string[]; available_fields: string[]; coverage: string;
    references: { id: string; evidence_fields: string[] }[]; body: Record<string, any>;
  } }));
}

const isEntityList = (url: URL, type: string) => url.pathname.endsWith('/entities')
  && url.searchParams.get('type') === type && !url.searchParams.has('ids');
const isEdgeRead = (url: URL, type: string) => url.pathname.endsWith('/edges') && url.searchParams.get('type') === type;

describe('person lookup returns project memberships and RACI roles', () => {
  const fields = ['name', 'raci_roles', 'project_memberships'];

  it('retrieves both when they are required', async () => {
    const { data } = await lookup('person', 'per_a', fields);
    expect(data).toMatchObject({ outcome: 'retrieved', missing_fields: [], coverage: 'complete' });
    expect(data.body.project_memberships).toEqual([expect.objectContaining({ project_id: 'ent_alpha', project_code: 'alpha', project_name: 'Alpha', source: 'roster' })]);
    expect(data.body.raci_roles.map((role: Row) => [role.raci_id, role.project_id, role.role_code])).toEqual([
      ['rac_payload', 'ent_alpha', 'A'], ['rac_edge', 'ent_beta', 'R'],
    ]);
    expect(JSON.stringify(data.body)).not.toMatch(/rac_hidden|rac_other|rac_ended/);
    expect(data.references[0].evidence_fields).toEqual(expect.arrayContaining(fields));
  });

  it('answers with empty lists when a complete read finds none', async () => {
    const { data } = await lookup('person', 'per_none', fields);
    expect(data).toMatchObject({ outcome: 'retrieved', missing_fields: [], body: { project_memberships: [], raci_roles: [] } });
  });

  it.each([403, 404])('keeps refused reads (HTTP %i) missing instead of empty', async status => {
    const { data } = await lookup('person', 'per_none', fields, url => isEntityList(url, 'project') || isEntityList(url, 'raci_assignment')
      ? new Response('{}', { status }) : undefined);
    expect(data).toMatchObject({ outcome: 'incomplete', coverage: 'partial', missing_fields: ['raci_roles', 'project_memberships'] });
    expect(data.body.raci_roles).toBeUndefined();
  });

  it('does not report none from a full page', async () => {
    const full = Array.from({ length: 500 }, (_, index) => ({ id: `rac_${index}`, entity_type: 'raci_assignment', project_code: 'alpha', payload: { person_id: 'per_x', role_code: 'R' } }));
    const { data } = await lookup('person', 'per_none', fields, url => isEntityList(url, 'raci_assignment') ? Response.json({ records: full }) : undefined);
    expect(data).toMatchObject({ outcome: 'incomplete', missing_fields: ['raci_roles'], coverage: 'partial' });
  });

  it('reports a server failure as retryable only when a relation field is required', async () => {
    const fail = (url: URL) => isEntityList(url, 'raci_assignment') ? new Response('{}', { status: 503 }) : undefined;
    const required = await lookup('person', 'per_a', fields, fail);
    expect(required.result.status).toBe('unavailable');
    expect(required.data.outcome).toBe('transport_error');
    const optional = await lookup('person', 'per_a', ['name'], fail);
    expect(optional.data).toMatchObject({ outcome: 'retrieved', missing_fields: [], coverage: 'partial' });
  });
});

describe('organization lookup returns related organizations', () => {
  const fields = ['name', 'description', 'related_orgs'];

  it('follows related_to from either side and shows only current, readable organizations', async () => {
    const { data } = await lookup('org', 'org_main', fields);
    expect(data).toMatchObject({ outcome: 'retrieved', missing_fields: [], coverage: 'complete' });
    expect(data.body.related_orgs).toEqual([
      { org_id: 'org_lab', org_name: 'Lab Org', relation: 'related_to', direction: 'incoming', role: 'Subsidiary', edge_id: 'e_lab' },
    ]);
  });

  it('answers with an empty list when a complete read finds none', async () => {
    const { data } = await lookup('org', 'org_alone', ['name', 'related_orgs']);
    expect(data).toMatchObject({ outcome: 'retrieved', missing_fields: [], body: { related_orgs: [] } });
  });

  it('keeps a refused read missing and a failed read retryable', async () => {
    const refused = await lookup('org', 'org_alone', ['name', 'related_orgs'], url => isEdgeRead(url, 'related_to') ? new Response('{}', { status: 403 }) : undefined);
    expect(refused.data).toMatchObject({ outcome: 'incomplete', missing_fields: ['related_orgs'] });
    const failed = await lookup('org', 'org_main', fields, url => isEdgeRead(url, 'related_to') ? new Response('{}', { status: 500 }) : undefined);
    expect(failed.data.outcome).toBe('transport_error');
  });

  it('reads no relations for other types', async () => {
    const { urls } = await lookup('project', 'ent_alpha', ['name']);
    expect(urls).toHaveLength(1);
  });
});

describe('lookup evidence contract', () => {
  it.each([['org', 'org_aliased', 'org_legacy'], ['person', 'per_aliased', 'per_legacy']])('returns %s aliases recorded as separate alias entities', async (type, id, alias) => {
    const { data } = await lookup(type, id, ['name', 'aliases']);
    expect(data).toMatchObject({ outcome: 'retrieved', missing_fields: [], body: { aliases: [alias] } });
  });

  it('keeps aliases missing when alias entities are refused or cut off, and retryable when the read fails', async () => {
    const fail = (response: () => Response) => lookup('org', 'org_main', ['name', 'aliases'], url => isEntityList(url, 'org_alias') ? response() : undefined);
    const full = Array.from({ length: 500 }, (_, index) => ({ id: `alias_${index}`, entity_type: 'org_alias', project_code: 'alpha', payload: { canonical_entity_id: 'org_x' } }));
    for (const response of [() => new Response('{}', { status: 403 }), () => Response.json({ records: full })]) {
      const { data } = await fail(response);
      expect(data).toMatchObject({ outcome: 'incomplete', missing_fields: ['aliases'], coverage: 'partial' });
    }
    expect((await fail(() => new Response('{}', { status: 503 }))).result.status).toBe('unavailable');
  });

  it.each([['org', 'org_main'], ['person', 'per_a'], ['project', 'ent_alpha']])('answers required aliases with an empty list when the %s record has none', async (type, id) => {
    const { data } = await lookup(type, id, ['name', 'aliases']);
    expect(data).toMatchObject({ outcome: 'retrieved', missing_fields: [], body: { aliases: [] } });
  });

  it('answers a required organization summary with the recorded text, and only when there is one', async () => {
    const { data } = await lookup('org', 'org_main', ['name', 'content', 'summary']);
    expect(data).toMatchObject({ outcome: 'retrieved', missing_fields: [], body: { summary: 'Partner.' } });
    const { data: bare } = await lookup('org', 'org_lab', ['name', 'summary']);
    expect(bare).toMatchObject({ outcome: 'incomplete', missing_fields: ['summary'] });
  });

  it('keeps aliases missing when the recorded value cannot be read', async () => {
    const { data } = await lookup('org', 'org_odd', ['name', 'aliases']);
    expect(data).toMatchObject({ outcome: 'incomplete', missing_fields: ['aliases'] });
  });

  const run = (projection: ReturnType<KnowledgeLookupDependencies['projectEntity']>, requiredFields: string[]) =>
    handleKnowledgeLookupToolCall('brainbase_knowledge_lookup', {
      question: 'Synthetic question', target_hint: 'Synthetic', required_fields: requiredFields,
      next_action: { kind: 'read', entity_id: 'per_a', entity_type: 'person' },
    }, {
      search: async () => { throw new Error('unused'); },
      followRelation: async () => { throw new Error('unused'); },
      read: async () => ({ status: 'ok', scope: { project_codes: ['alpha'] }, data: { entity: { id: 'per_a', entity_type: 'person' } } }),
      projectEntity: () => projection,
    });

  it('does not count an unconfirmed empty list as retrieved', async () => {
    const result = await run({ body: { name: 'A', raci_roles: [], projects: [] }, confirmed_empty_fields: ['projects'] }, ['raci_roles', 'projects']);
    expect(result?.data?.missing_fields).toEqual(['raci_roles']);
  });

  it('stays within the continuation host evidence limit and can be finished', async () => {
    const memberships = Array.from({ length: 400 }, (_, index) => ({ project_id: `p${index}`, project_code: `c${index}`, project_name: `n${index}` }));
    const deep = 'project_memberships.399.project_name';
    const input = {
      lookup_id: 'l', revision: 0, question: 'Synthetic question', target_hint: 'Synthetic', required_fields: ['project_memberships', deep],
      next_action: { kind: 'read', entity_id: 'per_a', entity_type: 'person' },
    };
    const result = await run({ body: { name: 'A', project_memberships: memberships } }, input.required_fields);
    expect(result?.data?.outcome).toBe('retrieved');
    expect(result?.data?.references[0].evidence_fields).toHaveLength(1_000);
    const planned = prepareKnowledgeAction(createKnowledgeLookup({ lookupId: 'l', question: input.question, now: 0 }), input, 'read-1', 1);
    const state = recordKnowledgeResult(planned.state, input, result, 'read-1', 2);
    expect(state.status).toBe('awaiting_replan');
    const finish = { ...input, revision: state.revision, next_action: { kind: 'finish', status: 'satisfied', assessment: 'sufficient', reference_ids: ['per_a'],
      field_evidence: input.required_fields.map(field => ({ field, reference_id: 'per_a', attempt_id: 'read-1' })), unresolved_items: [], termination_reason: 'read' } };
    expect(prepareKnowledgeAction(state, finish, 'finish-1', 3).allowed).toBe(true);
  });
});
