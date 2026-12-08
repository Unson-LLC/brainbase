import { describe, expect, it } from 'vitest';

import {
  handleKnowledgeResolutionToolCall,
  isKnowledgeResolutionReceipt,
  isKnowledgeRetrievalResponse,
  knowledgeResolutionTools,
  knowledgeResolveTool,
  knowledgeRetrieveTool,
  type KnowledgeResolutionToolDependencies,
} from '../src/knowledge-resolution-tools.js';

const PROJECT = 'sample';
const API_URL = 'https://api.example.test';
const RUNTIME_URL = 'https://runtime.example.test';

type Call = { url: string; init: RequestInit };

function token(projectCodes: string[] = [PROJECT]): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ projectCodes })}.sig`;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function deps(
  respond: (call: Call) => Response | Promise<Response>,
  overrides: Partial<KnowledgeResolutionToolDependencies> = {},
): KnowledgeResolutionToolDependencies & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    apiUrl: `${API_URL}/`,
    tokenManager: { getToken: async () => token() },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const call = { url: String(input), init: init ?? {} };
      calls.push(call);
      return respond(call);
    }) as typeof fetch,
    ...overrides,
    calls,
  };
}

const resolvedReceipt = {
  resolution_id: 'res-1',
  resolved_at: '2026-12-08T00:00:00Z',
  status: 'resolved',
  source_class: 'canonical_fact',
  canonical_location: { kind: 'graph', id: 'entity-1' },
  retrieval_capability: 'exact',
  next_route: 'brainbase_knowledge_retrieve',
  searched_scope: [],
  absence_confirmed: false,
  excluded_sources: [],
  not_searched: [],
  confidence: 0.9,
  rationale: 'canonical fact',
};

const unconfirmedReceipt = {
  ...resolvedReceipt,
  status: 'unconfirmed',
  source_class: null,
  canonical_location: null,
  retrieval_capability: null,
  next_route: 'ask_owner',
};

const refs = [{ id: 'k-1', version: 'v1' }, { id: 'k-2', version: 'v2' }];

const resolvedResult = {
  id: 'k-1',
  requested_version: 'v1',
  status: 'resolved',
  resolved_version: 'v1',
  content: 'The canonical fact.',
  source: { kind: 'graph' },
  retrieval_receipt_id: 'rr-1',
};

const retrieval = {
  project_code: PROJECT,
  results: [resolvedResult, { id: 'k-2', requested_version: 'v2', status: 'not_found' }],
};

const retrieveArgs = { project_code: PROJECT, refs };
const resolveArgs = { intent: 'find the fact', audience: 'team', content_type: 'canonical_fact' };

describe('knowledge resolution tool definitions', () => {
  it('exposes resolve and retrieve with closed input schemas', () => {
    expect(knowledgeResolutionTools.map((tool) => tool.name)).toEqual([
      'brainbase_knowledge_resolve',
      'brainbase_knowledge_retrieve',
    ]);
    expect(knowledgeResolveTool.inputSchema).toMatchObject({
      required: ['intent', 'audience', 'content_type'],
      additionalProperties: false,
    });
    expect(knowledgeRetrieveTool.inputSchema).toMatchObject({
      required: ['project_code', 'refs'],
      additionalProperties: false,
      properties: { refs: { minItems: 1, maxItems: 50 } },
    });
  });
});

describe('isKnowledgeResolutionReceipt', () => {
  it('accepts resolved and unconfirmed receipts', () => {
    expect(isKnowledgeResolutionReceipt(resolvedReceipt)).toBe(true);
    expect(isKnowledgeResolutionReceipt(unconfirmedReceipt)).toBe(true);
  });

  it.each([
    ['non-object', null],
    ['array', []],
    ['missing resolution_id', { ...resolvedReceipt, resolution_id: undefined }],
    ['missing resolved_at', { ...resolvedReceipt, resolved_at: 1 }],
    ['searched_scope not array', { ...resolvedReceipt, searched_scope: 'all' }],
    ['absence_confirmed not boolean', { ...resolvedReceipt, absence_confirmed: 'no' }],
    ['excluded_sources not array', { ...resolvedReceipt, excluded_sources: null }],
    ['not_searched not array', { ...resolvedReceipt, not_searched: {} }],
    ['confidence not number', { ...resolvedReceipt, confidence: '0.9' }],
    ['rationale not string', { ...resolvedReceipt, rationale: null }],
    ['resolved without canonical_location', { ...resolvedReceipt, canonical_location: null }],
    ['resolved without source_class', { ...resolvedReceipt, source_class: null }],
    ['resolved without retrieval_capability', { ...resolvedReceipt, retrieval_capability: null }],
    ['resolved without next_route', { ...resolvedReceipt, next_route: null }],
    ['unconfirmed claiming a source', { ...unconfirmedReceipt, source_class: 'canonical_fact' }],
    ['unconfirmed claiming a location', { ...unconfirmedReceipt, canonical_location: {} }],
    ['unconfirmed claiming a capability', { ...unconfirmedReceipt, retrieval_capability: 'exact' }],
    ['unconfirmed without next_route', { ...unconfirmedReceipt, next_route: undefined }],
    ['unknown status', { ...resolvedReceipt, status: 'searched' }],
  ])('rejects %s', (_label, value) => {
    expect(isKnowledgeResolutionReceipt(value)).toBe(false);
  });
});

describe('isKnowledgeRetrievalResponse', () => {
  it('accepts a response that answers every ref in order', () => {
    expect(isKnowledgeRetrievalResponse(retrieval, refs)).toBe(true);
  });

  it('accepts every non-resolved status without content', () => {
    for (const status of [
      'insufficient', 'not_applicable', 'version_conflict', 'source_unavailable', 'not_found',
      'source_version_unknown', 'source_version_conflict', 'source_hash_conflict',
    ]) {
      expect(isKnowledgeRetrievalResponse({
        project_code: PROJECT,
        results: [{ id: 'k-1', requested_version: 'v1', status }],
      }, [refs[0]])).toBe(true);
    }
  });

  const withFirst = (patch: Record<string, unknown>) => ({
    ...retrieval,
    results: [{ ...resolvedResult, ...patch }, retrieval.results[1]],
  });

  it.each([
    ['non-object', null, refs],
    ['missing project_code', { ...retrieval, project_code: '' }, refs],
    ['results not array', { ...retrieval, results: {} }, refs],
    ['refs not array', retrieval, 'k-1'],
    ['fewer results than refs', { ...retrieval, results: [resolvedResult] }, refs],
    ['more results than refs', retrieval, [refs[0]]],
    ['malformed requested ref', retrieval, [{ id: 'k-1' }, refs[1]]],
    ['result not object', { ...retrieval, results: ['k-1', retrieval.results[1]] }, refs],
    ['result for another id', withFirst({ id: 'k-9' }), refs],
    ['result for another version', withFirst({ requested_version: 'v9' }), refs],
    ['unknown status', withFirst({ status: 'stale' }), refs],
    ['resolved to another version', withFirst({ resolved_version: 'v2' }), refs],
    ['resolved without resolved_version', withFirst({ resolved_version: undefined }), refs],
    ['resolved without content', withFirst({ content: ' ' }), refs],
    ['resolved without source', withFirst({ source: null }), refs],
    ['resolved without source.kind', withFirst({ source: {} }), refs],
    ['resolved without retrieval_receipt_id', withFirst({ retrieval_receipt_id: '' }), refs],
  ])('rejects %s', (_label, value, requested) => {
    expect(isKnowledgeRetrievalResponse(value, requested)).toBe(false);
  });
});

describe('handleKnowledgeResolutionToolCall', () => {
  it('returns null for tool names it does not own', async () => {
    const dependencies = deps(() => jsonResponse(200, {}));
    await expect(handleKnowledgeResolutionToolCall('brainbase_knowledge_lookup', {}, dependencies)).resolves.toBeNull();
    await expect(handleKnowledgeResolutionToolCall('brainbase_knowledge_event_record', {}, dependencies)).resolves.toBeNull();
    expect(dependencies.calls).toHaveLength(0);
  });

  describe('authenticated API route', () => {
    it('resolves through the authenticated API', async () => {
      const dependencies = deps(() => jsonResponse(200, resolvedReceipt));
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', resolveArgs, dependencies);
      expect(result).toEqual({ status: 'ok', scope: { project_codes: [PROJECT] }, data: resolvedReceipt });
      expect(dependencies.calls[0].url).toBe(`${API_URL}/api/knowledge/resolve`);
      expect(dependencies.calls[0].init.method).toBe('POST');
      expect(JSON.parse(String(dependencies.calls[0].init.body))).toEqual(resolveArgs);
      expect((dependencies.calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${token()}`);
    });

    it('retrieves through the principal route', async () => {
      const dependencies = deps(() => jsonResponse(200, retrieval));
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', retrieveArgs, dependencies);
      expect(result).toEqual({ status: 'ok', scope: { project_codes: [PROJECT] }, data: retrieval });
      expect(dependencies.calls[0].url).toBe(`${API_URL}/api/knowledge/retrieve-principal`);
    });

    it('requires a project for retrieve', async () => {
      const dependencies = deps(() => jsonResponse(200, retrieval));
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', { refs }, dependencies);
      expect(result?.error?.code).toBe('brainbase_project_not_accessible');
      expect(dependencies.calls).toHaveLength(0);
    });

    it('rejects a project outside the token scope before calling the API', async () => {
      const dependencies = deps(() => jsonResponse(200, retrieval));
      const result = await handleKnowledgeResolutionToolCall(
        'brainbase_knowledge_retrieve', { ...retrieveArgs, project_code: 'other' }, dependencies);
      expect(result?.error?.code).toBe('brainbase_project_not_accessible');
      expect(dependencies.calls).toHaveLength(0);
    });

    it('reports an unavailable token', async () => {
      const dependencies = deps(() => jsonResponse(200, resolvedReceipt), {
        tokenManager: { getToken: async () => { throw new Error('no token'); } },
      });
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', resolveArgs, dependencies);
      expect(result).toMatchObject({ status: 'unavailable', error: { code: 'brainbase_auth_unavailable' } });
    });

    it('reports a network failure', async () => {
      const dependencies = deps(() => { throw new Error('ECONNREFUSED'); });
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', resolveArgs, dependencies);
      expect(result).toMatchObject({ status: 'unavailable', error: { code: 'brainbase_api_unavailable' } });
    });

    it('passes a 4xx API error message through', async () => {
      const dependencies = deps(() => jsonResponse(403, { error: { message: 'denied' } }));
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', resolveArgs, dependencies);
      expect(result).toEqual({
        status: 'error',
        scope: { project_codes: [PROJECT] },
        error: { code: 'brainbase_api_error', message: 'denied', http_status: 403 },
      });
    });

    it('reports a 5xx without an error body as unavailable', async () => {
      const dependencies = deps(() => new Response('oops', { status: 502, statusText: 'Bad Gateway' }));
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', resolveArgs, dependencies);
      expect(result).toMatchObject({
        status: 'unavailable',
        error: { code: 'brainbase_api_unavailable', message: '502 Bad Gateway', http_status: 502 },
      });
    });

    it('rejects an invalid resolution receipt', async () => {
      const dependencies = deps(() => jsonResponse(200, { ...resolvedReceipt, status: 'searched' }));
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', resolveArgs, dependencies);
      expect(result).toMatchObject({
        status: 'error',
        error: { code: 'brainbase_api_response_invalid', message: 'Brainbase API returned an invalid knowledge resolution receipt' },
      });
    });

    it.each([
      ['another project', { ...retrieval, project_code: 'other' }],
      ['a missing result', { ...retrieval, results: [resolvedResult] }],
      ['resolved without content', { ...retrieval, results: [{ ...resolvedResult, content: undefined }, retrieval.results[1]] }],
      ['resolved without resolved_version', { ...retrieval, results: [{ ...resolvedResult, resolved_version: undefined }, retrieval.results[1]] }],
      ['resolved without source.kind', { ...retrieval, results: [{ ...resolvedResult, source: {} }, retrieval.results[1]] }],
      ['resolved without retrieval_receipt_id', { ...retrieval, results: [{ ...resolvedResult, retrieval_receipt_id: undefined }, retrieval.results[1]] }],
      ['a non-JSON body', null],
    ])('rejects a retrieval response with %s', async (_label, body) => {
      const dependencies = deps(() => body === null ? new Response('not json', { status: 200 }) : jsonResponse(200, body));
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', retrieveArgs, dependencies);
      expect(result).toMatchObject({
        status: 'error',
        scope: { project_codes: [PROJECT] },
        error: { code: 'brainbase_api_response_invalid', message: 'Brainbase API returned an invalid knowledge retrieval response' },
      });
    });
  });

  describe('signed company authority route', () => {
    const decoded = { authority: 'decoded' };
    const authority = (
      respond: (call: Call) => Response | Promise<Response>,
      overrides: Partial<KnowledgeResolutionToolDependencies> = {},
    ) => {
      const decodes: string[] = [];
      const tokenReads: number[] = [];
      const dependencies = deps(respond, {
        companyAuthorityResponse: 'encoded-authority',
        decodeCompanyAuthorityResponse: (encoded) => { decodes.push(encoded); return decoded; },
        runtimeApiUrl: RUNTIME_URL,
        runtimeServiceToken: 'runtime-token',
        tokenManager: { getToken: async () => { tokenReads.push(1); return token(); } },
        ...overrides,
      });
      return { dependencies, decodes, tokenReads };
    };

    it('resolves through the runtime route with the decoded authority', async () => {
      const { dependencies, decodes, tokenReads } = authority(() => jsonResponse(200, { ...resolvedReceipt, project_code: PROJECT }));
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', resolveArgs, dependencies);
      expect(result).toEqual({
        status: 'ok',
        scope: { project_codes: [PROJECT] },
        data: { ...resolvedReceipt, project_code: PROJECT },
      });
      expect(decodes).toEqual(['encoded-authority']);
      expect(tokenReads).toHaveLength(0);
      expect(dependencies.calls[0].url).toBe(`${RUNTIME_URL}/api/v1/runtime/knowledge:resolve`);
      expect((dependencies.calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer runtime-token');
      expect(JSON.parse(String(dependencies.calls[0].init.body))).toEqual({ ...resolveArgs, company_authority_response: decoded });
    });

    it('retrieves through the runtime route', async () => {
      const { dependencies } = authority(() => jsonResponse(200, retrieval));
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', retrieveArgs, dependencies);
      expect(result).toEqual({ status: 'ok', scope: { project_codes: [PROJECT] }, data: retrieval });
      expect(dependencies.calls[0].url).toBe(`${RUNTIME_URL}/api/v1/runtime/knowledge:retrieve`);
    });

    it.each([
      ['no decoder', { decodeCompanyAuthorityResponse: undefined }],
      ['an authority the decoder rejects', { decodeCompanyAuthorityResponse: () => null }],
      ['an empty authority', { companyAuthorityResponse: '', decodeCompanyAuthorityResponse: () => null }],
      ['no runtime token', { runtimeServiceToken: undefined }],
      ['no runtime URL', { runtimeApiUrl: undefined }],
    ])('fails closed with %s and never uses the static token', async (_label, overrides) => {
      const { dependencies, tokenReads } = authority(() => jsonResponse(200, resolvedReceipt), overrides);
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', resolveArgs, dependencies);
      expect(result).toEqual({
        status: 'error',
        scope: { project_codes: [] },
        error: { code: 'brainbase_authority_invalid', message: 'Signed authority transport is unavailable' },
      });
      expect(dependencies.calls).toHaveLength(0);
      expect(tokenReads).toHaveLength(0);
    });

    it.each([
      ['brainbase_knowledge_resolve', resolveArgs],
      ['brainbase_knowledge_retrieve', retrieveArgs],
    ] as const)('fails closed when the decoder throws for %s', async (tool, args) => {
      const { dependencies, tokenReads } = authority(() => jsonResponse(200, resolvedReceipt), {
        companyAuthorityResponse: '{',
        decodeCompanyAuthorityResponse: (encoded) => JSON.parse(encoded),
      });
      const result = await handleKnowledgeResolutionToolCall(tool, args, dependencies);
      expect(result).toEqual({
        status: 'error',
        scope: { project_codes: [] },
        error: { code: 'brainbase_authority_invalid', message: 'Signed authority transport is unavailable' },
      });
      expect(dependencies.calls).toHaveLength(0);
      expect(tokenReads).toHaveLength(0);
    });

    it.each([
      [403, 'error'],
      [500, 'unavailable'],
    ] as const)('fails closed when the runtime rejects with %i', async (status, kind) => {
      const { dependencies, tokenReads } = authority(() => new Response('denied', { status }));
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', retrieveArgs, dependencies);
      expect(result).toEqual({
        status: kind,
        scope: { project_codes: [] },
        error: { code: 'brainbase_authority_rejected', message: 'Signed knowledge authority was rejected', http_status: status },
      });
      expect(dependencies.calls).toHaveLength(1);
      expect(tokenReads).toHaveLength(0);
    });

    it('fails closed when the runtime is unreachable', async () => {
      const { dependencies, tokenReads } = authority(() => { throw new Error('timeout'); });
      const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', resolveArgs, dependencies);
      expect(result).toMatchObject({ status: 'unavailable', error: { code: 'brainbase_api_unavailable' } });
      expect(tokenReads).toHaveLength(0);
    });

    it.each([
      ['an invalid receipt', 'brainbase_knowledge_resolve', resolveArgs, { ...resolvedReceipt, project_code: PROJECT, confidence: 'high' }],
      ['a receipt without a project', 'brainbase_knowledge_resolve', resolveArgs, resolvedReceipt],
      ['a receipt for another project', 'brainbase_knowledge_resolve', { ...resolveArgs, project_code: PROJECT }, { ...resolvedReceipt, project_code: 'other' }],
      ['a retrieval for another project', 'brainbase_knowledge_retrieve', retrieveArgs, { ...retrieval, project_code: 'other' }],
      ['a retrieval missing a result', 'brainbase_knowledge_retrieve', retrieveArgs, { ...retrieval, results: [resolvedResult] }],
      ['a resolved retrieval without content', 'brainbase_knowledge_retrieve', retrieveArgs,
        { ...retrieval, results: [{ ...resolvedResult, content: '' }, retrieval.results[1]] }],
      ['a non-JSON body', 'brainbase_knowledge_resolve', resolveArgs, null],
    ])('fails closed on %s', async (_label, tool, args, body) => {
      const { dependencies, tokenReads } = authority(() => body === null ? new Response('not json', { status: 200 }) : jsonResponse(200, body));
      const result = await handleKnowledgeResolutionToolCall(tool, args, dependencies);
      expect(result).toMatchObject({
        status: 'error',
        scope: { project_codes: [] },
        error: { code: 'brainbase_api_response_invalid' },
      });
      expect(dependencies.calls).toHaveLength(1);
      expect(tokenReads).toHaveLength(0);
    });

    it('does not read authority from tool arguments', async () => {
      const dependencies = deps(() => jsonResponse(200, resolvedReceipt), { runtimeApiUrl: RUNTIME_URL, runtimeServiceToken: 'runtime-token' });
      const result = await handleKnowledgeResolutionToolCall(
        'brainbase_knowledge_resolve', { ...resolveArgs, company_authority_response: 'from-model' }, dependencies);
      expect(result?.status).toBe('ok');
      expect(dependencies.calls[0].url).toBe(`${API_URL}/api/knowledge/resolve`);
    });
  });
});
