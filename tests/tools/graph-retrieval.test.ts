import { describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
function expect(value: any) {
  return {
    toBe: (wanted: unknown) => assert.equal(value, wanted),
    toHaveBeenCalledTimes: (n: number) => assert.equal(value.mock.calls.length, n),
    not: {toHaveBeenCalled: () => assert.equal(value.mock.calls.length, 0)},
    toMatchObject: (wanted: any) => {
      const match = (actual: any, expected: any) => {
        if (expected && typeof expected === 'object') for (const key of Object.keys(expected)) match(actual?.[key], expected[key]);
        else assert.deepEqual(actual, expected);
      };
      match(value, wanted);
    },
  };
}
import { handleGraphRetrievalToolCall, retrieveGraphEntity } from '../../src/tools/graph-retrieval.js';
const entity = (id: string) => ({id, entity_type: 'decision', project_code: 'p', payload: {statement: id}});
function deps(records: unknown[], status = 200) {
  const fetch = vi.fn(async (input: any, init?: RequestInit) => {
    const url = new URL(String(input));
    if (status !== 200) return new Response(JSON.stringify({error: 'fixture outage'}), {status});
    if (url.pathname.endsWith('/search')) {
      return new Response(JSON.stringify({
        records: records.map((record, index) => ({...record as object, score: 0.9 - index / 1000})),
        coverage: records.length >= 500 ? 'partial' : 'complete',
        partial_reasons: records.length >= 500 ? ['entity_limit'] : [],
        index: {model: 'fixture-model', ready: 2, pending: 0},
      }));
    }
    return new Response(JSON.stringify({records: url.pathname.endsWith('/edges') ? [] : records}));
  });
  return {apiUrl: 'https://fixture.invalid', tokenManager: {getToken: async () => `x.${Buffer.from(JSON.stringify({projectCodes:['p']})).toString('base64url')}.x`}, fetch: fetch as typeof globalThis.fetch, embed: async (texts: string[]) => texts.map(() => [1,0])};
}
describe('authenticated Graph retrieval', () => {
  it('rejects lexical mode without an API request or fallback', async () => {
    const d = deps([]);
    const result = await handleGraphRetrievalToolCall('search', {query: 'q', mode: 'lexical'}, d);
    expect(result).toMatchObject({status: 'error', error: {code: 'graph_retrieval_lexical_disabled'}});
    expect(d.fetch).not.toHaveBeenCalled();
  });
  it('denies inaccessible projects before any API request', async () => {
    const d = deps([]); const r = await handleGraphRetrievalToolCall('search', {query:'q', project:'other'},d);
    expect(r?.error?.code).toBe('brainbase_project_not_accessible'); expect(d.fetch).not.toHaveBeenCalled();
  });
  it('returns evidence and observed catalog without asserting sufficiency', async () => {
    const d = deps([entity('a')]); const r = await handleGraphRetrievalToolCall('search', {query:'q',types:['decision']},d);
    expect(r).toMatchObject({status:'ok',data:{sufficiency:'needs_model_verification',absence_confirmed:false,relation_catalog_scope:{inspected:true},candidates:[{id:'a',evidence:{statement:'a'}}]}});
    expect(d.fetch).toHaveBeenCalledTimes(3);
  });
  it('keeps API failure distinct from empty results', async () => {
    expect(await handleGraphRetrievalToolCall('search',{query:'q',types:['decision']},deps([],503))).toMatchObject({status:'unavailable',error:{http_status:503}});
    expect(await handleGraphRetrievalToolCall('search',{query:'q',types:['decision']},deps([]))).toMatchObject({status:'ok',data:{sufficiency:'insufficient',absence_confirmed:false}});
  });

  it('uses the server vector search endpoint and never falls back to the injected embedder on failure', async () => {
    const d = deps([], 503);
    d.embed = async () => { throw new Error('local embedding must not run'); };
    const result = await handleGraphRetrievalToolCall('search', {query:'q',types:['decision']}, d);
    expect(result).toMatchObject({status:'unavailable',error:{http_status:503}});
    expect(d.fetch).toHaveBeenCalledTimes(1);
    const [input, init] = d.fetch.mock.calls[0] as [string, RequestInit];
    expect(String(input)).toBe('https://fixture.invalid/api/info/graph/search');
    expect(init.method).toBe('POST');
  });
  it('marks the API entity cap partial', async () => {
    const r = await handleGraphRetrievalToolCall('search',{query:'q',types:['decision'],inspect_relations:false},deps(Array.from({length:500},(_,i)=>entity(String(i)))));
    expect(r).toMatchObject({status:'ok',data:{coverage:'partial',partial_reasons:['entity_limit']}});
  });
  it('rejects malformed records and oversized plans', async () => {
    expect(await handleGraphRetrievalToolCall('search',{query:'q',types:['decision']},deps([{}]))).toMatchObject({status:'error',error:{code:'graph_retrieval_response_invalid'}});
    const d=deps([]);
    expect(await handleGraphRetrievalToolCall('search',{query:'q',plan:{seed_ids:Array(11).fill('a'),steps:[]}},d)).toMatchObject({status:'error'});
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it('searches with a verified OAuth grant when host project codes omit it', async () => {
    const granted = scopedDeps({ claims: ['brainbase'], configured: ['mana', 'other-host-project'], principal: ['brainbase'] });
    const omitted = await handleGraphRetrievalToolCall('search', { query: 'q', types: ['decision'], inspect_relations: false }, granted);
    expect(omitted).toMatchObject({ status: 'ok', scope: { project_codes: ['brainbase'] } });
    expect(projectHeader(granted.fetch)).toBe('brainbase');

    const named = scopedDeps({ claims: ['brainbase'], configured: ['mana', 'other-host-project'], principal: ['brainbase'] });
    const selected = await handleGraphRetrievalToolCall('search', { query: 'q', project: 'brainbase', types: ['decision'], inspect_relations: false }, named);
    expect(selected).toMatchObject({ status: 'ok', scope: { project_codes: ['brainbase'] } });
    expect(projectHeader(named.fetch)).toBe('brainbase');
  });

  it('rejects a project outside the verified OAuth grant', async () => {
    const d = scopedDeps({ claims: ['brainbase', 'secret'], configured: ['secret'], principal: ['brainbase'] });
    const denied = await handleGraphRetrievalToolCall('search', { query: 'q', project: 'other-project', types: ['decision'] }, d);
    expect(denied).toMatchObject({ status: 'error', error: { code: 'brainbase_project_not_accessible' }, scope: { project_codes: ['brainbase'] } });
    expect(d.fetch).not.toHaveBeenCalled();
    const widened = await handleGraphRetrievalToolCall('search', { query: 'q', project: 'secret', types: ['decision'] }, d);
    expect(widened).toMatchObject({ status: 'error', error: { code: 'brainbase_project_not_accessible' }, scope: { project_codes: ['brainbase'] } });
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it('uses the verified grant when token claims omit project codes', async () => {
    const d = scopedDeps({ claims: [], configured: ['mana'], principal: ['brainbase'] });
    const result = await handleGraphRetrievalToolCall('search', { query: 'q', project: 'brainbase', types: ['decision'], inspect_relations: false }, d);
    expect(result).toMatchObject({ status: 'ok', scope: { project_codes: ['brainbase'] } });
    expect(projectHeader(d.fetch)).toBe('brainbase');
  });

  it('still intersects token and configured scopes when no request principal is present', async () => {
    const d = scopedDeps({ claims: ['brainbase', 'unson'], configured: ['brainbase', 'salestailor'] });
    const result = await handleGraphRetrievalToolCall('search', { query: 'q', types: ['decision'], inspect_relations: false }, d);
    expect(result).toMatchObject({ status: 'ok', scope: { project_codes: ['brainbase'] } });
    expect(projectHeader(d.fetch)).toBe('brainbase');
    const denied = await handleGraphRetrievalToolCall('search', { query: 'q', project: 'unson', types: ['decision'] }, scopedDeps({ claims: ['brainbase', 'unson'], configured: ['brainbase', 'salestailor'] }));
    expect(denied).toMatchObject({ status: 'error', error: { code: 'brainbase_project_not_accessible' }, scope: { project_codes: ['brainbase'] } });
  });

  it('retrieveGraphEntity uses a verified OAuth grant when host project codes omit it', async () => {
    const d = scopedDeps({ claims: ['brainbase'], configured: ['mana', 'other-host-project'], principal: ['brainbase'] });
    const result = await retrieveGraphEntity({ type: 'decision', id: 'dec_fixture' }, d);
    expect(result).toMatchObject({ status: 'ok', scope: { project_codes: ['brainbase'] } });
    expect(projectHeader(d.fetch)).toBe('brainbase');
  });

  it('retrieveGraphEntity rejects a project outside the verified OAuth grant', async () => {
    const d = scopedDeps({ claims: ['brainbase', 'secret'], configured: ['secret'], principal: ['brainbase'] });
    const denied = await retrieveGraphEntity({ type: 'decision', id: 'dec_fixture', project: 'other-project' }, d);
    expect(denied).toMatchObject({ status: 'error', error: { code: 'brainbase_project_not_accessible' }, scope: { project_codes: ['brainbase'] } });
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it('search rejects empty authorized scope before any API request', async () => {
    const d = scopedDeps({ claims: ['only-claim'], configured: ['only-host'] });
    const result = await handleGraphRetrievalToolCall('search', { query: 'q', types: ['decision'], inspect_relations: false }, d);
    expect(result).toMatchObject({ status: 'error', error: { code: 'brainbase_project_not_accessible' } });
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it('retrieveGraphEntity rejects empty authorized scope before any API request', async () => {
    const d = scopedDeps({ claims: ['only-claim'], configured: ['only-host'] });
    const result = await retrieveGraphEntity({ type: 'decision', id: 'dec_empty' }, d);
    expect(result).toMatchObject({ status: 'error', error: { code: 'brainbase_project_not_accessible' } });
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it('retrieveGraphEntity still intersects token and configured scopes when no request principal is present', async () => {
    const d = scopedDeps({ claims: ['brainbase', 'unson'], configured: ['brainbase', 'salestailor'] });
    const result = await retrieveGraphEntity({ type: 'decision', id: 'dec_fixture' }, d);
    expect(result).toMatchObject({ status: 'ok', scope: { project_codes: ['brainbase'] } });
    expect(projectHeader(d.fetch)).toBe('brainbase');
    const denied = await retrieveGraphEntity({ type: 'decision', id: 'dec_fixture', project: 'unson' }, scopedDeps({ claims: ['brainbase', 'unson'], configured: ['brainbase', 'salestailor'] }));
    expect(denied).toMatchObject({ status: 'error', error: { code: 'brainbase_project_not_accessible' }, scope: { project_codes: ['brainbase'] } });
  });
});

/**
 * Growin 3-C: RACI search. The Graph store keeps RACI rows as
 * `raci_assignment`, so the public `raci` type must be translated before it is
 * forwarded, and the reply must stay inside the requested types and the
 * caller's project scope. Synthetic fixture only.
 */
describe('Graph search type translation and upstream checks', () => {
  const raci = (id: string, project_code = 'p') => ({id, entity_type: 'raci_assignment', project_code, payload: {role_code: 'accountable', summary: id}});
  function searchDeps(records: unknown[], edges: unknown[] = []) {
    const fetch = vi.fn(async (input: any, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/search')) {
        const body = JSON.parse(String(init?.body));
        const rows = body.ids ? records.filter((r: any) => body.ids.includes(r.id)) : records;
        return new Response(JSON.stringify({records: rows.map((r: any) => ({...r, score: 0.8})), coverage: 'complete', partial_reasons: [], index: {model: 'fixture-model', ready: rows.length, pending: 0}}));
      }
      if (url.pathname.endsWith('/edges')) return new Response(JSON.stringify({records: url.searchParams.get('from') === 'prj_seed' ? edges : []}));
      const ids = (url.searchParams.get('ids') ?? '').split(',');
      return new Response(JSON.stringify({records: [{id: 'prj_seed', entity_type: 'project', project_code: 'p', payload: {name: 'seed'}}, ...records].filter((r: any) => ids.includes(r.id))}));
    });
    return {apiUrl: 'https://fixture.invalid', tokenManager: {getToken: async () => `x.${Buffer.from(JSON.stringify({projectCodes:['p']})).toString('base64url')}.x`}, fetch: fetch as typeof globalThis.fetch};
  }
  const searchBody = (fetch: any) => JSON.parse(String(fetch.mock.calls.find((call: any) => String(call[0]).endsWith('/search'))[1].body));

  it('forwards the public raci type as the stored raci_assignment type', async () => {
    const d = searchDeps([raci('raci_1')]);
    const result = await handleGraphRetrievalToolCall('search', {query: '責任者', types: ['raci', 'person'], inspect_relations: false}, d);
    assert.deepEqual(searchBody(d.fetch).types, ['raci_assignment', 'person']);
    expect(result).toMatchObject({status: 'ok', data: {searched_scope: {types: ['raci', 'person']}}});
    assert.deepEqual((result as any).data.candidates.map((c: any) => [c.id, c.entity_type]), [['raci_1', 'raci_assignment']]);
  });

  it('sends each stored type once when public and stored names are both given', async () => {
    const d = searchDeps([]);
    await handleGraphRetrievalToolCall('search', {query: 'q', types: ['raci', 'raci_assignment'], inspect_relations: false}, d);
    assert.deepEqual(searchBody(d.fetch).types, ['raci_assignment']);
  });

  it('rejects a reply that holds a type the request did not ask for', async () => {
    const d = searchDeps([{id: 'dec_1', entity_type: 'decision', project_code: 'p', payload: {statement: 'x'}}]);
    const result = await handleGraphRetrievalToolCall('search', {query: 'q', types: ['raci'], inspect_relations: false}, d);
    expect(result).toMatchObject({status: 'error', error: {code: 'graph_retrieval_response_invalid'}});
  });

  it('drops an upstream RACI row from a project outside the caller scope', async () => {
    const d = searchDeps([raci('raci_in'), raci('raci_out', 'other')]);
    const result = await handleGraphRetrievalToolCall('search', {query: 'q', types: ['raci'], inspect_relations: false}, d) as any;
    assert.deepEqual(result.data.candidates.map((c: any) => c.id), ['raci_in']);
    assert.ok(result.data.partial_reasons.includes('inaccessible_node'));
    assert.doesNotMatch(JSON.stringify(result), /raci_out/);
  });

  it('reports a pending index as partial and starts no reindex or full scan from the search', async () => {
    const fetch = vi.fn(async (input: any) => {
      const url = new URL(String(input));
      if (!url.pathname.endsWith('/search')) throw new Error(`no other Graph read may run: ${url.pathname}`);
      return new Response(JSON.stringify({records: [{...raci('raci_1'), score: 0.7}], coverage: 'partial', partial_reasons: ['embedding_index_pending'], index: {model: 'fixture-model', ready: 1, pending: 3}}));
    });
    const d = {apiUrl: 'https://fixture.invalid', tokenManager: {getToken: async () => `x.${Buffer.from(JSON.stringify({projectCodes:['p']})).toString('base64url')}.x`}, fetch: fetch as typeof globalThis.fetch,
      embed: async () => { throw new Error('local embedding must not run'); }};
    const result = await handleGraphRetrievalToolCall('search', {query: 'q', types: ['raci'], inspect_relations: false}, d) as any;
    expect(result).toMatchObject({status: 'ok', data: {coverage: 'partial', absence_confirmed: false, index: {pending: 3}}});
    assert.ok(result.data.partial_reasons.includes('embedding_index_pending'));
    assert.ok(result.data.partial_reasons.includes('index_pending'));
    expect(fetch).toHaveBeenCalledTimes(1);
    assert.equal((fetch.mock.calls[0] as any)[1].method, 'POST');
  });

  it('matches a relation plan target_type of raci against stored raci_assignment nodes', async () => {
    const d = searchDeps([raci('raci_1')], [{id: 'e1', from_id: 'prj_seed', to_id: 'raci_1', rel_type: 'has_raci', lifecycle_status: 'active'}]);
    const result = await handleGraphRetrievalToolCall('search', {query: 'q', types: ['raci'], plan: {seed_ids: ['prj_seed'], steps: [{relation: 'has_raci', direction: 'outgoing', target_type: 'raci'}]}}, d) as any;
    expect(result).toMatchObject({status: 'ok'});
    assert.deepEqual(result.data.candidates.map((c: any) => c.id), ['raci_1']);
    assert.deepEqual(searchBody(d.fetch).types, ['raci_assignment']);
  });
});

function projectHeader(fetch) {
  const init = fetch.mock.calls[0][1];
  return new Headers(init.headers).get('x-brainbase-projects');
}

function scopedDeps({ claims, configured, principal }) {
  const fetch = vi.fn(async () => new Response(JSON.stringify({
    records: [],
    coverage: 'complete',
    partial_reasons: [],
    index: { model: 'fixture-model', ready: 0, pending: 0 },
  })));
  return {
    apiUrl: 'https://fixture.invalid',
    configuredProjectCodes: configured,
    tokenManager: {
      getToken: async () => `x.${Buffer.from(JSON.stringify({ projectCodes: claims })).toString('base64url')}.x`,
      ...(principal ? { getPrincipal: () => ({ projectCodes: principal }) } : {}),
    },
    fetch,
    embed: async (texts) => texts.map(() => [1, 0]),
  };
}
