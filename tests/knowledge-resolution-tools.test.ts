import { describe, it } from 'vitest';
import assert from 'node:assert/strict';

import { handleKnowledgeResolutionToolCall, knowledgeResolutionTools } from '../src/knowledge-resolution-tools.js';
import { fetchAuthenticatedJson } from '../src/host-tools/authenticated-api-tool.js';
import { GraphAPISource } from '../src/sources/graphapi-source.js';

function jwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none' })}.${encode(payload)}.`;
}

it('knowledge.resolveをtool listへ登録しAPI receiptを返す', async () => {
  assert.deepEqual(
    knowledgeResolutionTools.map((tool) => tool.name),
    ['brainbase_knowledge_resolve', 'brainbase_knowledge_retrieve', 'brainbase_knowledge_lookup', 'brainbase_knowledge_event_record'],
  );
  const resolutionTool = knowledgeResolutionTools[0];
  assert.equal('recent_receipts' in (resolutionTool.inputSchema.properties || {}), false);
  assert.equal('repository' in (resolutionTool.inputSchema.properties || {}), false);
  assert.equal('suggested_path' in (resolutionTool.inputSchema.properties || {}), false);
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', {
    project_code: 'brainbase', intent: 'UX知見を探す', audience: 'team', content_type: 'team_document',
  }, {
    apiUrl: 'http://brainbase.test', configuredProjectCodes: ['brainbase'],
    tokenManager: { getToken: async () => jwt({ projectCodes: ['brainbase'] }) },
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({
        resolution_id: 'kr_1', resolved_at: '2026-08-07T00:00:00.000Z', status: 'resolved',
        source_class: 'owning_repo', canonical_location: { repository: 'project:brainbase', path: 'docs/' },
        retrieval_capability: 'repository.read', searched_scope: [], absence_confirmed: false,
        excluded_sources: [], not_searched: [], next_route: 'owning_repo', confidence: 0.95, rationale: 'deterministic',
      }), { status: 200 });
    },
  });
  assert.equal(calls[0].url, 'http://brainbase.test/api/knowledge/resolve');
  const headers = new Headers(calls[0].init?.headers);
  assert.equal(headers.get('x-brainbase-projects'), 'brainbase');
  assert.equal(headers.has('x-brainbase-personal-context'), false);
  assert.equal(result?.status, 'ok');
});

it('uses the host-authenticated scope and personal context header for exact retrieval', async () => {
  const args = { project_code: 'host-project', refs: [{ id: 'decision-1', version: '3' }] };
  const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', args, {
    apiUrl: 'http://brainbase.test',
    configuredProjectCodes: ['static-project'],
    tokenManager: { getToken: async () => { throw new Error('unexpected static token lookup'); } },
    authenticatedApi: {
      authenticateProject: async (input, _dependencies, options) => {
        assert.deepEqual(input, args);
        assert.deepEqual(options, { requireProject: true, principalOverridesHost: true });
        return { token: 'host-token', scope: ['host-project'] };
      },
      fetchAuthenticatedJson: (dependencies, context, request) => fetchAuthenticatedJson(dependencies, context, {
        ...request,
        headers: { 'x-brainbase-personal-context': 'host-context' },
      }),
    },
    fetch: async (url, init) => {
      assert.equal(String(url), 'http://brainbase.test/api/knowledge/retrieve-principal');
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('authorization'), 'Bearer host-token');
      assert.equal(headers.get('x-brainbase-projects'), 'host-project');
      assert.equal(headers.get('x-brainbase-personal-context'), 'host-context');
      return Response.json({
        project_code: 'host-project',
        results: [{ id: 'decision-1', requested_version: '3', status: 'not_found' }],
      });
    },
  });
  assert.equal(result?.status, 'ok');
  assert.deepEqual(result.scope.project_codes, ['host-project']);
});

it('knowledge.retrieveをtool listへ登録し、厳密版の取得結果だけを返す', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', {
    project_code: 'brainbase', refs: [{ id: 'decision-1', version: '3' }],
  }, {
    apiUrl: 'http://brainbase.test', configuredProjectCodes: ['brainbase'],
    tokenManager: { getToken: async () => jwt({ projectCodes: ['brainbase'] }) },
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({
        project_code: 'brainbase',
        results: [{
          id: 'decision-1', status: 'resolved', requested_version: '3', resolved_version: '3',
          content: 'Canonical decision', source: { kind: 'graph_entity', pointer: 'brainbase://graph/decision-1' },
          retrieval_receipt_id: 'graph:decision-1:3',
        }],
      }), { status: 200 });
    },
  });
  assert.equal(calls[0].url, 'http://brainbase.test/api/knowledge/retrieve-principal');
  assert.equal(calls[0].init?.method, 'POST');
  assert.equal(result?.status, 'ok');
});

it('knowledge.retrieveは未解決状態を保持し、不正なresolvedを拒否する', async () => {
  const args = { project_code: 'brainbase', refs: [{ id: 'decision-1', version: '3' }] };
  const dependencies = (payload: unknown) => ({
    apiUrl: 'http://brainbase.test', configuredProjectCodes: ['brainbase'],
    tokenManager: { getToken: async () => jwt({ projectCodes: ['brainbase'] }) },
    fetch: async () => new Response(JSON.stringify(payload), { status: 200 }),
  });
  const unresolved = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', args, dependencies({
    project_code: 'brainbase',
    results: [{ id: 'decision-1', status: 'version_conflict', requested_version: '3', resolved_version: '4' }],
  }));
  assert.equal(unresolved?.status, 'ok');
  const mismatched = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', args, dependencies({
    project_code: 'brainbase',
    results: [{
      id: 'decision-1', status: 'resolved', requested_version: '3', resolved_version: '4',
      content: 'wrong version', retrieval_receipt_id: 'graph:decision-1:4',
    }],
  }));
  assert.equal(mismatched?.status, 'error');
  assert.equal(mismatched?.error?.code, 'brainbase_api_response_invalid');
});

it('knowledge.retrieveは要求refsの件数・順序・ID・版が一致しない応答を拒否する', async () => {
  const args = {
    project_code: 'brainbase',
    refs: [
      { id: 'decision-1', version: '3' },
      { id: 'document-1', version: '2' },
    ],
  };
  const validResults = [
    {
      id: 'decision-1', status: 'resolved', requested_version: '3', resolved_version: '3',
      content: 'Canonical decision', source: { kind: 'graph_entity', pointer: 'brainbase://graph/decision-1' },
      retrieval_receipt_id: 'graph:decision-1:3',
    },
    { id: 'document-1', status: 'not_found', requested_version: '2' },
  ];
  const run = (results: unknown[]) => handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', args, {
    apiUrl: 'http://brainbase.test', configuredProjectCodes: ['brainbase'],
    tokenManager: { getToken: async () => jwt({ projectCodes: ['brainbase'] }) },
    fetch: async () => new Response(JSON.stringify({ project_code: 'brainbase', results }), { status: 200 }),
  });

  const cases: Array<[string, unknown[]]> = [
    ['different_id', [{ ...validResults[0], id: 'other-decision' }, validResults[1]]],
    ['different_requested_version', [validResults[0], { ...validResults[1], requested_version: '1' }]],
    ['missing_result', validResults.slice(0, 1)],
    ['extra_result', [...validResults, { id: 'extra', status: 'not_found', requested_version: '1' }]],
    ['different_order', [validResults[1], validResults[0]]],
  ];
  for (const [label, results] of cases) {
    const result = await run(results);
    assert.equal(result?.status, 'error', label);
    assert.equal(result?.error?.code, 'brainbase_api_response_invalid', label);
  }
});

it('knowledge.retrieveは外部正本の版・hash競合を明示状態のまま返す', async () => {
  const args = { project_code: 'brainbase', refs: [{ id: 'document-1', version: '3' }] };
  for (const status of ['source_version_unknown', 'source_version_conflict', 'source_hash_conflict']) {
    const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', args, {
      apiUrl: 'http://brainbase.test', configuredProjectCodes: ['brainbase'],
      tokenManager: { getToken: async () => jwt({ projectCodes: ['brainbase'] }) },
      fetch: async () => new Response(JSON.stringify({
        project_code: 'brainbase', results: [{ id: 'document-1', status, requested_version: '3' }],
      }), { status: 200 }),
    });
    assert.equal(result?.status, 'ok', status);
    assert.equal((result?.data as { results: Array<{ status: string }> }).results[0].status, status);
  }
});

it('knowledge.retrieveはproject不一致とsourceのないresolvedを拒否する', async () => {
  const args = { project_code: 'brainbase', refs: [{ id: 'decision-1', version: '3' }] };
  const run = (payload: unknown) => handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', args, {
    apiUrl: 'http://brainbase.test', configuredProjectCodes: ['brainbase'],
    tokenManager: { getToken: async () => jwt({ projectCodes: ['brainbase'] }) },
    fetch: async () => new Response(JSON.stringify(payload), { status: 200 }),
  });

  const wrongProject = await run({ project_code: 'other', results: [] });
  assert.equal(wrongProject?.error?.code, 'brainbase_api_response_invalid');

  const missingSource = await run({
    project_code: 'brainbase',
    results: [{
      id: 'decision-1', status: 'resolved', requested_version: '3', resolved_version: '3',
      content: 'Canonical decision', retrieval_receipt_id: 'graph:decision-1:3',
    }],
  });
  assert.equal(missingSource?.error?.code, 'brainbase_api_response_invalid');
});

it('knowledge.retrieveはresolved本文・source.kind・receiptの空白値を成功にしない', async () => {
  const args = { project_code: 'brainbase', refs: [{ id: 'decision-1', version: '3' }] };
  const baseResult = {
    id: 'decision-1', status: 'resolved', requested_version: '3', resolved_version: '3',
    content: 'Canonical decision', source: { kind: 'graph_entity' }, retrieval_receipt_id: 'receipt-1',
  };
  const run = (result: Record<string, unknown>) => handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', args, {
    apiUrl: 'http://brainbase.test', configuredProjectCodes: ['brainbase'],
    tokenManager: { getToken: async () => jwt({ projectCodes: ['brainbase'] }) },
    fetch: async () => new Response(JSON.stringify({ project_code: 'brainbase', results: [result] }), { status: 200 }),
  });

  for (const [field, value] of [
    ['content', ' '],
    ['source', { kind: '  '}],
    ['retrieval_receipt_id', '\t'],
  ] as const) {
    const result = await run({ ...baseResult, [field]: value });
    assert.equal(result?.status, 'error', field);
    assert.equal(result?.error?.code, 'brainbase_api_response_invalid', field);
  }
});

it('knowledge.retrieveはproject_codeなし・scope外をfetch前に拒否する', async () => {
  let fetched = false;
  const dependencies = {
    apiUrl: 'http://brainbase.test', configuredProjectCodes: ['brainbase'],
    tokenManager: { getToken: async () => jwt({ projectCodes: ['brainbase'] }) },
    fetch: async () => { fetched = true; return new Response('{}'); },
  };
  const missing = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', {
    refs: [{ id: 'decision-1', version: '3' }],
  }, dependencies);
  assert.equal(missing?.error?.code, 'brainbase_project_not_accessible');
  const denied = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', {
    project_code: 'salestailor', refs: [{ id: 'decision-1', version: '3' }],
  }, dependencies);
  assert.equal(denied?.error?.code, 'brainbase_project_not_accessible');
  assert.equal(fetched, false);
});

it('scope外projectはfetch前に拒否する', async () => {
  let fetched = false;
  const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', {
    project_code: 'salestailor', intent: 'x', audience: 'team', content_type: 'team_document',
  }, {
    apiUrl: 'http://brainbase.test', configuredProjectCodes: ['brainbase'],
    tokenManager: { getToken: async () => jwt({ projectCodes: ['brainbase'] }) },
    fetch: async () => { fetched = true; return new Response('{}'); },
  });
  assert.equal(fetched, false);
  assert.equal(result?.error?.code, 'brainbase_project_not_accessible');
});

it('invalid JWT contextはfetch前に拒否する', async () => {
  let fetched = false;
  const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', {
    project_code: 'brainbase', intent: 'x', audience: 'team', content_type: 'team_document',
  }, {
    apiUrl: 'http://brainbase.test', configuredProjectCodes: ['brainbase'],
    tokenManager: { getToken: async () => 'invalid-token' },
    fetch: async () => { fetched = true; return new Response('{}'); },
  });
  assert.equal(fetched, false);
  assert.equal(result?.status, 'error');
  assert.equal(result?.error?.code, 'brainbase_auth_context_invalid');
});

it('transport・4xx・5xx・invalid success responseを区別する', async () => {
  const args = { project_code: 'brainbase', intent: 'x', audience: 'team', content_type: 'team_document' };
  const dependencies = (fetch: typeof globalThis.fetch) => ({
    apiUrl: 'http://brainbase.test', configuredProjectCodes: ['brainbase'],
    tokenManager: { getToken: async () => jwt({ projectCodes: ['brainbase'] }) }, fetch,
  });

  const transport = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', args, dependencies(async () => { throw new Error('ECONNREFUSED'); }));
  assert.equal(transport?.status, 'unavailable');
  assert.equal(transport?.error?.code, 'brainbase_api_unavailable');

  const denied = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', args, dependencies(async () => new Response(JSON.stringify({ error: { message: 'denied' } }), { status: 403 })));
  assert.equal(denied?.status, 'error');
  assert.equal(denied?.error?.code, 'brainbase_api_error');
  assert.equal(denied?.error?.http_status, 403);

  const unavailable = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', args, dependencies(async () => new Response(JSON.stringify({ error: { message: 'down' } }), { status: 503 })));
  assert.equal(unavailable?.status, 'unavailable');
  assert.equal(unavailable?.error?.code, 'brainbase_api_unavailable');
  assert.equal(unavailable?.error?.http_status, 503);

  const invalid = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', args, dependencies(async () => new Response(JSON.stringify({ status: 'resolved' }), { status: 200 })));
  assert.equal(invalid?.status, 'error');
  assert.equal(invalid?.error?.code, 'brainbase_api_response_invalid');

  const partial = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', args, dependencies(async () => new Response(JSON.stringify({ resolution_id: 'kr_partial', status: 'resolved' }), { status: 200 })));
  assert.equal(partial?.status, 'error');
  assert.equal(partial?.error?.code, 'brainbase_api_response_invalid');
});

it('signed runtime authority bypasses static scope only through the verifying backend', async () => {
  const args = { project_code: 'example-project', intent: 'lookup', audience: 'team', content_type: 'canonical_fact' };
  const proof = { signed: 'test-envelope' };
  const receipt = {
    resolution_id: 'kr_1', resolved_at: '2026-09-16T00:00:00Z', status: 'resolved', project_code: 'example-project',
    source_class: 'graph', canonical_location: { scope: 'example-project' }, retrieval_capability: 'graph.search',
    searched_scope: [], absence_confirmed: false, excluded_sources: [], not_searched: [],
    next_route: 'graph', confidence: 1, rationale: 'test',
  };
  let calls = 0;
  const dependencies = {
    apiUrl: 'http://static.test', configuredProjectCodes: ['other-project'],
    tokenManager: { getToken: async () => { throw new Error('must not use static authority'); } },
    runtimeApiUrl: 'http://runtime.test', runtimeServiceToken: 'service-test',
    companyAuthorityResponse: Buffer.from(JSON.stringify(proof)).toString('base64url'),
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      calls++;
      assert.equal(String(url), 'http://runtime.test/api/v1/runtime/knowledge:resolve');
      assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer service-test');
      assert.deepEqual(JSON.parse(String(init?.body)), { ...args, company_authority_response: proof });
      return new Response(JSON.stringify(receipt));
    },
  };
  const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', args, dependencies);
  assert.equal(result?.status, 'ok');
  assert.deepEqual(result?.scope, { project_codes: ['example-project'] });
  const bad = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', args,
    { ...dependencies, companyAuthorityResponse: 'invalid!' });
  assert.equal(bad?.status, 'error');
  assert.equal(calls, 1);
  for (const status of [401, 403, 503]) {
    const denied = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', args,
      { ...dependencies, fetch: async () => new Response('{}', { status }) });
    assert.notEqual(denied?.status, 'ok');
  }
  const wrong = await handleKnowledgeResolutionToolCall('brainbase_knowledge_resolve', args,
    { ...dependencies, fetch: async () => new Response(JSON.stringify({ ...receipt, project_code: 'other' })) });
  assert.equal(wrong?.status, 'error');
});

it('signed runtime authority付きretrieveはruntime検証経路を通りstaticへfallbackしない', async () => {
  const args = { project_code: 'example-project', refs: [{ id: 'decision-1', version: '3' }] };
  const proof = { signed: 'test-envelope' };
  let staticTokenCalls = 0;
  let fetchCalls = 0;
  const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', args, {
    apiUrl: 'http://static.test', configuredProjectCodes: [],
    tokenManager: { getToken: async () => {
      staticTokenCalls += 1;
      throw new Error('static token fallback must not run');
    } },
    runtimeApiUrl: 'http://runtime.test', runtimeServiceToken: 'service-test',
    companyAuthorityResponse: Buffer.from(JSON.stringify(proof)).toString('base64url'),
    fetch: async (url, init) => {
      fetchCalls += 1;
      assert.equal(String(url), 'http://runtime.test/api/v1/runtime/knowledge:retrieve');
      assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer service-test');
      assert.deepEqual(JSON.parse(String(init?.body)), { ...args, company_authority_response: proof });
      return new Response(JSON.stringify({
        project_code: 'example-project',
        results: [{
          id: 'decision-1', status: 'resolved', requested_version: '3', resolved_version: '3',
          content: 'authorized content', source: { kind: 'graph_entity' }, retrieval_receipt_id: 'receipt',
        }],
      }), { status: 200 });
    },
  });
  assert.equal(result?.status, 'ok');
  assert.deepEqual(result?.scope, { project_codes: ['example-project'] });
  assert.equal(staticTokenCalls, 0);
  assert.equal(fetchCalls, 1);

  const denied = await handleKnowledgeResolutionToolCall('brainbase_knowledge_retrieve', args, {
    apiUrl: 'http://static.test', configuredProjectCodes: [],
    tokenManager: { getToken: async () => {
      staticTokenCalls += 1;
      throw new Error('static token fallback must not run');
    } },
    runtimeApiUrl: 'http://runtime.test', runtimeServiceToken: 'service-test',
    companyAuthorityResponse: Buffer.from(JSON.stringify(proof)).toString('base64url'),
    fetch: async () => {
      fetchCalls += 1;
      return new Response(JSON.stringify({ error: 'denied' }), { status: 403 });
    },
  });
  assert.equal(denied?.status, 'error');
  assert.equal(denied?.error?.code, 'brainbase_authority_rejected');
  assert.equal(denied?.error?.http_status, 403);
  assert.equal(staticTokenCalls, 0);
  assert.equal(fetchCalls, 2);
});

it('knowledge.lookupはsigned company authorityでstatic tokenへfallbackしない', async () => {
  let staticTokenCalls = 0;
  const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_lookup', {
    question: 'q', target_hint: 'target', required_fields: [],
  }, {
    apiUrl: 'http://static.test', configuredProjectCodes: ['brainbase'],
    tokenManager: { getToken: async () => {
      staticTokenCalls += 1;
      throw new Error('static token fallback');
    } },
    companyAuthorityResponse: Buffer.from(JSON.stringify({ signed: 'company-authority' })).toString('base64url'),
    fetch: async () => { throw new Error('signed authority must not use the static Graph adapter'); },
  });
  assert.equal(result?.status, 'error');
  assert.equal(result?.error?.code, 'brainbase_authority_unsupported');
  assert.equal(staticTokenCalls, 0);
});

function lookupFixture(entity: Record<string, unknown>) {
  return {
    apiUrl: 'http://brainbase.test', configuredProjectCodes: ['brainbase'],
    tokenManager: { getToken: async () => jwt({ projectCodes: ['brainbase'] }) },
    fetch: async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes('/api/info/graph/search')) {
        return new Response(JSON.stringify({
          records: [{ ...entity, score: 0.9 }], coverage: 'complete', partial_reasons: [],
          index: { model: 'fixture', ready: 1, pending: 0 },
        }));
      }
      return new Response(JSON.stringify({ records: target.includes('/api/info/graph/entities') ? [entity] : [] }));
    },
  };
}

async function searchAndRead(entity: Record<string, unknown>, requiredFields: string[]) {
  const dependencies = lookupFixture(entity);
  const base = { question: '登録内容の要点', target_hint: 'fixture', required_fields: requiredFields };
  const search = await handleKnowledgeResolutionToolCall('brainbase_knowledge_lookup', {
    ...base, next_action: { kind: 'search', query: 'fixture' },
  }, dependencies);
  const read = await handleKnowledgeResolutionToolCall('brainbase_knowledge_lookup', {
    ...base, next_action: { kind: 'read', entity_id: entity.entity_id, entity_type: entity.entity_type },
  }, dependencies);
  return {
    search: search?.data as { available_fields: string[] },
    read: read?.data as { outcome: string; missing_fields: string[]; available_fields: string[]; body: Record<string, unknown> },
    text: JSON.stringify([search, read]),
  };
}

it('projects an exact lookup result through the host Graph source factory', async () => {
  const entity = {
    entity_id: 'decision_fixture', entity_type: 'decision', project_code: 'brainbase',
    payload: { title: 'Graph title' },
  };
  const dependencies = lookupFixture(entity);
  const result = await handleKnowledgeResolutionToolCall('brainbase_knowledge_lookup', {
    question: '登録内容の要点', target_hint: 'fixture', required_fields: ['title'],
    next_action: { kind: 'read', entity_id: entity.entity_id, entity_type: entity.entity_type },
  }, {
    ...dependencies,
    graphSourceFactory: (apiUrl, tokenManager, projectCodes) => {
      assert.equal(apiUrl, dependencies.apiUrl);
      assert.equal(tokenManager, dependencies.tokenManager);
      assert.deepEqual(projectCodes, ['brainbase']);
      const source = new GraphAPISource(apiUrl, tokenManager, projectCodes);
      return {
        convertEntity: (raw) => {
          assert.deepEqual(raw, entity);
          return { ...source.convertEntity(raw), title: 'Host projection' };
        },
      };
    },
  });
  assert.equal(result?.status, 'ok');
  assert.equal((result.data as { body: { title: string } }).body.title, 'Host projection');
});

it('story-knowledge-lookup-finish-acceptance:ac:4 knowledge.lookupのreadは、同じ実体のsearchで出た欄を返す', async () => {
  const entities = [
    { entity_id: 'doc_concept', entity_type: 'document', payload: { title: 'Concept', summary: 'Short concept summary.' } },
    { entity_id: 'brand_fixture', entity_type: 'brand', payload: { name: 'Fixture', title: 'Fixture brand', markdown: 'Brand guide.' } },
    { entity_id: 'decision_fixture', entity_type: 'decision', payload: { name: 'Adopt fixtures', statement: 'Use fixtures.' } },
    { entity_id: 'person_fixture', entity_type: 'person', payload: { name: 'Fixture Person', bio: 'Bio text', content: 'Other content' } },
  ].map((entity) => ({ ...entity, project_code: 'brainbase' }));
  for (const entity of entities) {
    const { search, read } = await searchAndRead(entity, ['name']);
    assert.ok(search.available_fields.length > 0, entity.entity_type);
    for (const field of search.available_fields) {
      assert.ok(read.available_fields.includes(field), `${entity.entity_type} read is missing ${field}`);
    }
  }

  // The reported document: one read satisfies both name and summary.
  const document = await searchAndRead(entities[0], ['name', 'summary']);
  assert.equal(document.read.outcome, 'retrieved');
  assert.deepEqual(document.read.missing_fields, []);
  assert.equal(document.read.body.summary, 'Short concept summary.');
  assert.equal(document.read.body.display_name, 'Concept');
  // Values the projection already returns are kept: a person's content is its bio.
  const person = await searchAndRead(entities[3], ['content']);
  assert.equal(person.read.body.content, 'Bio text');
});

it('story-knowledge-lookup-finish-acceptance:ac:4 appはsearchでもreadでも、変換が落とした値を出さない', async () => {
  const app = {
    entity_id: 'app_fixture', entity_type: 'app', project_code: 'brainbase',
    payload: {
      name: 'Fixture app', title: 'Fixture app title',
      summary: 'Rotate the api_key fixture-value quarterly',
      notes: { deploy: { bindings: { secret: 'fixture-nested-value' } } },
      description: 'x'.repeat(1_200),
    },
  };
  const { search, read, text } = await searchAndRead(app, ['name']);
  for (const field of ['summary', 'notes', 'description', 'title']) {
    assert.equal(search.available_fields.includes(field), false, `search shows ${field}`);
    assert.equal(read.available_fields.includes(field), false, `read shows ${field}`);
  }
  for (const field of search.available_fields) assert.ok(read.available_fields.includes(field), field);
  assert.equal(text.includes('fixture-value'), false);
  assert.equal(text.includes('fixture-nested-value'), false);
  assert.equal(read.body.display_name, 'Fixture app');
});
