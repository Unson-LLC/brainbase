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
