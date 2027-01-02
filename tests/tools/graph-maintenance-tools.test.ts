import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import Ajv from 'ajv';
import {
  graphMaintenanceTools, handleGraphMaintenanceToolCall, ontologyTools, handleOntologyToolCall,
} from '../../src/tools/graph-maintenance-tools.js';

import { annotateToolCapabilities } from '../../src/tools/tool-annotations.js';
const serverTesting = { tools: annotateToolCapabilities([...graphMaintenanceTools, ...ontologyTools]) };

function jwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none' })}.${encode(payload)}.`;
}

const deps = (fetch: typeof globalThis.fetch, projectCodes = ['brainbase']) => ({
  apiUrl: 'http://brainbase.test', configuredProjectCodes: projectCodes, fetch,
  tokenManager: { getToken: async () => jwt({ sub: 'per_owner', projectCodes, organizationId: 'org_unson' }) },
});

describe('Graph maintenance MCP tools', () => {
  it('8つの保守toolをproduction serverへ登録する', () => {
    const names = serverTesting.tools.map((tool) => tool.name);
    assert.deepEqual(graphMaintenanceTools.map((tool) => tool.name), [
      'graph_export_snapshot', 'graph_read_page', 'graph_record_human_gate_receipt', 'graph_plan_mutations', 'graph_apply_plan',
      'graph_get_plan_receipt', 'graph_rollback_plan', 'graph_validate',
    ]);
    for (const tool of graphMaintenanceTools) assert.ok(names.includes(tool.name), `missing tool: ${tool.name}`);
  });

  // The shared runtime's host list is mana only; the owner's directory grant carries its own projects.
  it('directoryの許可はホストのproject一覧ではなく許可のprojectで照合する', async () => {
    const ownerDeps = (fetch: typeof globalThis.fetch) => ({
      apiUrl: 'http://brainbase.test', configuredProjectCodes: ['mana'], fetch,
      tokenManager: {
        getToken: async () => jwt({ sub: 'per_owner', projectCodes: ['mana', 'contoso'], organizationId: 'org_unson' }),
        getPrincipal: () => ({ projectCodes: ['mana', 'contoso'] }),
      },
    });
    let calledProjects: string | null = null;
    const fetch = (async (_url: unknown, init?: RequestInit) => {
      calledProjects = new Headers(init?.headers).get('x-brainbase-projects');
      return new Response(JSON.stringify({ snapshot_id: 'gms_1' }), { status: 201 });
    }) as typeof globalThis.fetch;
    const granted = await handleGraphMaintenanceToolCall('graph_export_snapshot', { project_code: 'contoso' }, ownerDeps(fetch), { principalOverridesHost: true });
    assert.equal(granted?.status, 'ok');
    assert.equal(calledProjects, 'mana,contoso');
    const hostOnly = await handleGraphMaintenanceToolCall('graph_export_snapshot', { project_code: 'contoso' }, ownerDeps(fetch));
    assert.equal(hostOnly?.status, 'error');
    assert.equal(hostOnly?.error?.code, 'brainbase_project_not_accessible');
  });

  it('Bearerとproject scopeを付けてsnapshot APIを呼ぶ', async () => {
    let request: { url: string; init?: RequestInit } | undefined;
    const result = await handleGraphMaintenanceToolCall('graph_export_snapshot', { project_code: 'brainbase' }, deps(async (url, init) => {
      request = { url: String(url), init };
      return new Response(JSON.stringify({ snapshot_id: 'gms_1', snapshot_hash: `sha256:${'a'.repeat(64)}`, entities: [], edges: [] }), { status: 201 });
    }));
    assert.equal(result?.status, 'ok');
    assert.equal(request?.url, 'http://brainbase.test/api/info/graph/maintenance/snapshots');
    assert.match(new Headers(request?.init?.headers).get('authorization') || '', /^Bearer /);
    assert.equal(new Headers(request?.init?.headers).get('x-brainbase-projects'), 'brainbase');
  });

  it('7つのtoolをREST契約どおりのmethod/path/bodyで呼ぶ', async () => {
    const snapshotHash = `sha256:${'a'.repeat(64)}`;
    const cases: Array<{
      name: string;
      args: Record<string, unknown>;
      method: string;
      path: string;
      body?: Record<string, unknown>;
      status: number;
      payload: Record<string, unknown>;
    }> = [
      {
        name: 'graph_export_snapshot',
        args: { project_code: 'brainbase' },
        method: 'POST',
        path: '/api/info/graph/maintenance/snapshots',
        body: { project_code: 'brainbase' },
        status: 201,
        payload: { snapshot_id: 'gms_1', snapshot_hash: snapshotHash, entities: [], edges: [] },
      },
      {
        name: 'graph_record_human_gate_receipt',
        args: { project_code: 'brainbase', decision_id: 'dec_1', receipt_id: 'gate_1', evidence: { operation_scope: { operation: 'link_decision_subject', decision_id: 'dec_1', decision_expected_version: 1, subject_entity_id: 'product_1', subject_expected_version: 1, target_project_code: 'sampleapp', expected_version: 0 }, source: 'human-review' } },
        method: 'POST',
        path: '/api/info/graph/maintenance/human-gate-receipts',
        body: { project_code: 'brainbase', decision_id: 'dec_1', receipt_id: 'gate_1', evidence: { operation_scope: { operation: 'link_decision_subject', decision_id: 'dec_1', decision_expected_version: 1, subject_entity_id: 'product_1', subject_expected_version: 1, target_project_code: 'sampleapp', expected_version: 0 }, source: 'human-review' } },
        status: 201,
        payload: { receipt_id: 'gate_1', decision_id: 'dec_1', status: 'approved' },
      },
      {
        name: 'graph_plan_mutations',
        args: {
          project_code: 'brainbase', snapshot_id: 'gms_1', idempotency_key: 'phase0-1',
          reason: 'contract test', operations: [],
        },
        method: 'POST',
        path: '/api/info/graph/maintenance/plans',
        body: {
          project_code: 'brainbase', snapshot_id: 'gms_1', idempotency_key: 'phase0-1',
          reason: 'contract test', operations: [],
        },
        status: 201,
        payload: { plan_id: 'gmp_1', status: 'planned', dry_run: true },
      },
      {
        name: 'graph_apply_plan',
        args: { project_code: 'brainbase', plan_id: 'gmp_1', snapshot_hash: snapshotHash },
        method: 'POST',
        path: '/api/info/graph/maintenance/plans/gmp_1/apply',
        body: { project_code: 'brainbase', snapshot_hash: snapshotHash },
        status: 200,
        payload: { receipt_id: 'gmr_apply_1', receipt_type: 'apply', status: 'completed' },
      },
      {
        name: 'graph_get_plan_receipt',
        args: { project_code: 'brainbase', plan_id: 'gmp_1' },
        method: 'GET',
        path: '/api/info/graph/maintenance/plans/gmp_1/receipt?project_code=brainbase',
        status: 200,
        payload: { plan_id: 'gmp_1', receipts: [] },
      },
      {
        name: 'graph_rollback_plan',
        args: { project_code: 'brainbase', plan_id: 'gmp_1', apply_receipt_id: 'gmr_apply_1' },
        method: 'POST',
        path: '/api/info/graph/maintenance/plans/gmp_1/rollback',
        body: { project_code: 'brainbase', apply_receipt_id: 'gmr_apply_1' },
        status: 200,
        payload: { receipt_id: 'gmr_rollback_1', receipt_type: 'rollback', status: 'completed' },
      },
      {
        name: 'graph_validate',
        args: { project_code: 'brainbase' },
        method: 'POST',
        path: '/api/info/graph/maintenance/validate',
        body: { project_code: 'brainbase' },
        status: 200,
        payload: { valid: true, snapshot_hash: snapshotHash },
      },
    ];
    for (const testCase of cases) {
      const projectCodes = testCase.name === 'graph_record_human_gate_receipt' ? ['brainbase', 'sampleapp'] : ['brainbase'];
      const expectedToken = await deps(async () => new Response('{}'), projectCodes).tokenManager.getToken();
      let request: { url: string; init?: RequestInit } | undefined;
      const result = await handleGraphMaintenanceToolCall(testCase.name, testCase.args, deps(async (url, init) => {
        request = { url: String(url), init };
        return new Response(JSON.stringify(testCase.payload), { status: testCase.status });
      }, projectCodes));

      assert.deepEqual(result, {
        status: 'ok',
        scope: { project_codes: projectCodes },
        data: testCase.payload,
      });
      assert.equal(request?.url, `http://brainbase.test${testCase.path}`);
      assert.equal(request?.init?.method, testCase.method);
      assert.equal(new Headers(request?.init?.headers).get('authorization'), `Bearer ${expectedToken}`);
      assert.equal(new Headers(request?.init?.headers).get('x-brainbase-projects'), projectCodes.join(','));
      if (testCase.body) {
        assert.equal(new Headers(request?.init?.headers).get('content-type'), 'application/json');
        assert.deepEqual(JSON.parse(String(request?.init?.body)), testCase.body);
      } else {
        assert.equal(request?.init?.body, undefined);
        assert.equal(new Headers(request?.init?.headers).get('content-type'), null);
      }
    }
  });

  it('全件取得pageをGETで読み、cursorとhashを透過しscope外を拒否する', async () => {
    const collectionHash = `sha256:${'b'.repeat(64)}`;
    let requestUrl = '';
    let method = '';
    const result = await handleGraphMaintenanceToolCall('graph_read_page', {
      project_code: 'brainbase', include_project_codes: ['vibepro'], collection: 'edges', cursor: 'edg_1',
      limit: 50, rel_type: 'owns', expected_collection_hash: collectionHash,
    }, deps(async (url, init) => {
      requestUrl = String(url);
      method = String(init?.method);
      return new Response(JSON.stringify({ collection: 'edges', records: [], page: { returned: 0 } }), { status: 200 });
    }, ['brainbase', 'vibepro']));
    assert.equal(result?.status, 'ok');
    assert.equal(method, 'GET');
    const url = new URL(requestUrl);
    assert.equal(url.pathname, '/api/info/graph/maintenance/pages');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      project_code: 'brainbase', include_project_codes: 'vibepro', collection: 'edges', cursor: 'edg_1',
      limit: '50', rel_type: 'owns', expected_collection_hash: collectionHash,
    });

    let called = false;
    const denied = await handleGraphMaintenanceToolCall('graph_read_page', {
      project_code: 'brainbase', include_project_codes: ['sampleapp'],
    }, deps(async () => { called = true; return new Response('{}'); }));
    assert.equal(denied?.status, 'error');
    assert.equal(denied?.error?.code, 'brainbase_project_not_accessible');
    assert.equal(called, false);
    assert.equal(graphMaintenanceTools.find((tool) => tool.name === 'graph_read_page') !== undefined, true);
    assert.equal(serverTesting.tools.find((tool) => tool.name === 'graph_read_page')?.annotations?.readOnlyHint, true);
  });

  it('Apply receiptは公開schema上任意でDecision Planだけserverが必須化する', () => {
    const applyTool = graphMaintenanceTools.find((tool) => tool.name === 'graph_apply_plan');
    assert.ok(applyTool);
    assert.deepEqual(applyTool.inputSchema.required, ['project_code', 'plan_id', 'snapshot_hash']);
    assert.ok('human_gate_receipt' in applyTool.inputSchema.properties);
  });

  it('作成・物理削除の操作とDecision削除のHuman Gate scopeを公開schemaで受け付ける', () => {
    const planTool = graphMaintenanceTools.find((tool) => tool.name === 'graph_plan_mutations');
    const validatePlan = new Ajv({ strict: false }).compile(planTool?.inputSchema as object);
    const base = { project_code: 'brainbase', snapshot_id: 'gms_1', idempotency_key: 'crud', reason: 'CRUD' };
    assert.equal(validatePlan({ ...base, operations: [
      { operation: 'create_entity', entity_id: 'term_1', entity_type: 'glossary_term', payload: { term: 'T' }, expected_version: 0 },
      { operation: 'delete_edge', edge_id: 'edg_1', expected_version: 1 },
      { operation: 'delete_entity', entity_id: 'term_2', expected_version: 3 },
    ] }), true);
    assert.equal(validatePlan({ ...base, operations: [{ operation: 'create_entity', entity_id: 'x', entity_type: '', expected_version: 0 }] }), false);
    assert.equal(validatePlan({ ...base, operations: [{ operation: 'drop_everything' }] }), false);

    const receiptTool = graphMaintenanceTools.find((tool) => tool.name === 'graph_record_human_gate_receipt');
    const validateScope = new Ajv({ strict: false }).compile(receiptTool?.inputSchema.properties?.evidence?.properties?.operation_scope as object);
    assert.equal(validateScope({ operation: 'delete_entity', decision_id: 'dec_1', decision_expected_version: 2 }), true);
  });

  it('Apply receiptのsuppression_summaryはzero-count reasonを拒否する', () => {
    const receiptTool = graphMaintenanceTools.find((tool) => tool.name === 'graph_record_human_gate_receipt');
    const scopeSchema = receiptTool?.inputSchema.properties?.evidence?.properties?.operation_scope;
    assert.ok(scopeSchema && 'oneOf' in scopeSchema);
    const applyScopeSchema = scopeSchema.oneOf.find((variant: any) => (
      variant.properties.operation.enum[0] === 'apply_plan'
    ));
    assert.ok(applyScopeSchema);
    const suppressionSummarySchema = applyScopeSchema.properties.suppression_summary;
    const validate = new Ajv({ strict: false }).compile(suppressionSummarySchema);

    assert.equal(validate({
      before: { edge_count: 1, reasons: { noncanonical_cross_tenant_marker: 0 } },
      after: { edge_count: 0, reasons: {} },
    }), false);
  });

  it('RESTの非2xx応答をstatus/error/http_statusへ変換する', async () => {
    const cases = [
      { name: 'graph_export_snapshot', args: { project_code: 'brainbase' } },
      { name: 'graph_record_human_gate_receipt', args: { project_code: 'brainbase', decision_id: 'dec_1', receipt_id: 'gate_1' } },
      { name: 'graph_plan_mutations', args: { project_code: 'brainbase', snapshot_id: 'gms_1', idempotency_key: 'k', reason: 'r', operations: [] } },
      { name: 'graph_apply_plan', args: { project_code: 'brainbase', plan_id: 'gmp_1', snapshot_hash: `sha256:${'a'.repeat(64)}` } },
      { name: 'graph_get_plan_receipt', args: { project_code: 'brainbase', plan_id: 'gmp_1' } },
      { name: 'graph_rollback_plan', args: { project_code: 'brainbase', plan_id: 'gmp_1', apply_receipt_id: 'gmr_1' } },
      { name: 'graph_validate', args: { project_code: 'brainbase' } },
    ];

    for (const testCase of cases) {
      const result = await handleGraphMaintenanceToolCall(testCase.name, testCase.args, deps(async () => (
        new Response(JSON.stringify({ error: 'snapshot hash conflict' }), { status: 409, statusText: 'Conflict' })
      )));
      assert.deepEqual(result, {
        status: 'error',
        scope: { project_codes: ['brainbase'] },
        error: {
          code: 'graph_maintenance_api_error',
          message: 'snapshot hash conflict',
          http_status: 409,
        },
      });
    }
  });

  it('RESTの構造化codeとdetailsをMCP利用者へ保持する', async () => {
    const details = { expected_operation_scope: { operation: 'link_decision_subject', decision_id: 'dec_1' } };
    const result = await handleGraphMaintenanceToolCall('graph_plan_mutations', {
      project_code: 'brainbase', snapshot_id: 'gms_1', idempotency_key: 'k', reason: 'r', operations: [],
    }, deps(async () => new Response(JSON.stringify({
      error: 'Human Gate receipt does not approve this Decision subject operation',
      code: 'GRAPH_HUMAN_GATE_SCOPE_MISMATCH',
      details,
    }), { status: 409, statusText: 'Conflict' })));

    assert.deepEqual(result, {
      status: 'error',
      scope: { project_codes: ['brainbase'] },
      error: {
        code: 'GRAPH_HUMAN_GATE_SCOPE_MISMATCH',
        message: 'Human Gate receipt does not approve this Decision subject operation',
        http_status: 409,
        details,
      },
    });
  });

  it('JSONでないREST応答を成功として扱わない', async () => {
    const result = await handleGraphMaintenanceToolCall('graph_validate', { project_code: 'brainbase' }, deps(async () => (
      new Response('upstream unavailable', { status: 200 })
    )));
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.code, 'graph_maintenance_response_invalid');
    assert.equal(result?.error?.http_status, 200);
  });

  it('strict Graph抑止失敗を識別子なしでMCP利用者へ伝播する', async () => {
    let body;
    const payload = {
      collection_complete: false,
      valid: false,
      validation_scope: { strict_collection: true },
      snapshot_hash: `sha256:${'b'.repeat(64)}`,
      suppression_summary: { edge_count: 1, reasons: { unresolved_or_inaccessible_endpoint: 1 } },
    };
    const result = await handleGraphMaintenanceToolCall('graph_validate', {
      project_code: 'brainbase', strict_collection: true,
    }, deps(async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify(payload), { status: 200 });
    }));

    assert.deepEqual(body, { project_code: 'brainbase', strict_collection: true });
    assert.deepEqual(result, {
      status: 'ok', scope: { project_codes: ['brainbase'] }, data: payload,
    });
    assert.equal(JSON.stringify(result).includes('hidden_entity'), false);
  });

  it('scope外projectはHTTPへ到達する前に拒否する', async () => {
    let fetched = false;
    const result = await handleGraphMaintenanceToolCall('graph_validate', { project_code: 'other' }, deps(async () => {
      fetched = true;
      return new Response('{}');
    }));
    assert.equal(fetched, false);
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.code, 'brainbase_project_not_accessible');
  });

  it('Human Gateのtarget project scope外はHTTPへ到達する前にstructured scope errorを返す', async () => {
    let fetched = false;
    const result = await handleGraphMaintenanceToolCall('graph_record_human_gate_receipt', {
      project_code: 'brainbase', decision_id: 'dec_1', receipt_id: 'gate_1',
      evidence: { operation_scope: {
        operation: 'link_decision_subject', decision_id: 'dec_1', decision_expected_version: 1,
        subject_entity_id: 'product_sampleapp', subject_expected_version: 1,
        target_project_code: 'sampleapp', expected_version: 0,
      } },
    }, deps(async () => {
      fetched = true;
      return new Response('{}', { status: 201 });
    }));

    assert.equal(fetched, false);
    assert.deepEqual(result, {
      status: 'error',
      scope: { project_codes: ['brainbase'] },
      error: {
        code: 'brainbase_project_not_accessible',
        message: 'Project is not accessible: sampleapp',
      },
    });
  });

  it('cross-scope snapshotとrehome targetは全scopeのpreflightを要求する', async () => {
    let body;
    const ok = await handleGraphMaintenanceToolCall('graph_export_snapshot', {
      project_code: 'brainbase', include_project_codes: ['vibepro'],
    }, deps(async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ snapshot_id: 'gms_cross' }), { status: 201 });
    }, ['brainbase', 'vibepro']));
    assert.equal(ok?.status, 'ok');
    assert.deepEqual(body, { project_code: 'brainbase', include_project_codes: ['vibepro'] });

    let validateBody;
    const validated = await handleGraphMaintenanceToolCall('graph_validate', {
      project_code: 'brainbase', include_project_codes: ['vibepro'],
    }, deps(async (_url, init) => {
      validateBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({
        valid: true,
        required_relation_scope_summary: {
          included: { active_local_entities: 3 },
          excluded: { retired_local_entities: 1, superseded_local_entities: 1, external_metadata_entities: 2 },
        },
      }));
    }, ['brainbase', 'vibepro']));
    assert.equal(validated?.status, 'ok');
    assert.deepEqual(validateBody, { project_code: 'brainbase', include_project_codes: ['vibepro'] });
    assert.deepEqual(validated?.data.required_relation_scope_summary, {
      included: { active_local_entities: 3 },
      excluded: { retired_local_entities: 1, superseded_local_entities: 1, external_metadata_entities: 2 },
    });

    let fetched = false;
    const denied = await handleGraphMaintenanceToolCall('graph_plan_mutations', {
      project_code: 'brainbase', snapshot_id: 'gms_cross', idempotency_key: 'rehome-1', reason: 'rehome',
      operations: [{ operation: 'rehome_entity', entity_id: 'dec_1', expected_version: 1,
        target_project_code: 'sampleapp', target_project_entity_id: 'prj_sampleapp', target_project_expected_version: 1,
        membership_edge_id: 'edg_old', membership_expected_version: 1, new_membership_expected_version: 0 }],
    }, deps(async () => { fetched = true; return new Response('{}'); }));
    assert.equal(fetched, false);
    assert.equal(denied?.status, 'error');
    assert.equal(denied?.error?.code, 'brainbase_project_not_accessible');
  });

  it('Decision subject linkはtarget project scopeをHTTP前に要求する', async () => {
    const receiptTool = graphMaintenanceTools.find((tool) => tool.name === 'graph_record_human_gate_receipt');
    const evidenceSchema = receiptTool?.inputSchema.properties?.evidence;
    assert.ok(evidenceSchema && 'additionalProperties' in evidenceSchema);
    assert.equal(evidenceSchema.additionalProperties, false);
    assert.deepEqual(evidenceSchema.required, ['operation_scope']);
    assert.deepEqual(Object.keys(evidenceSchema.properties).sort(), ['operation_scope', 'reason', 'review_ref', 'source']);
    const scopeSchema = evidenceSchema.properties.operation_scope;
    assert.ok(scopeSchema && 'oneOf' in scopeSchema);
    assert.deepEqual(scopeSchema.oneOf.map((variant: any) => variant.properties.operation.enum[0]), [
      'link_decision_subject', 'link_decision_project_subject', 'add_shared_membership', 'apply_plan', 'retire_entity',
    ]);
    const applyScopeSchema = scopeSchema.oneOf.find((variant: any) => (
      variant.properties.operation.enum[0] === 'apply_plan'
    ));
    assert.ok(applyScopeSchema);
    assert.equal(applyScopeSchema.required.includes('decision_ids'), false);
    assert.deepEqual(applyScopeSchema.properties.decision_ids, {
      type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, uniqueItems: true,
    });
    assert.ok(applyScopeSchema.required.includes('suppression_summary'));
    assert.deepEqual(applyScopeSchema.properties.suppression_summary, {
      type: 'object',
      properties: {
        before: {
          type: 'object',
          properties: {
            edge_count: { type: 'integer', minimum: 0 },
            reasons: {
              type: 'object',
              properties: {
                noncanonical_cross_tenant_marker: { type: 'integer', minimum: 1 },
                unresolved_or_inaccessible_endpoint: { type: 'integer', minimum: 1 },
              },
              additionalProperties: false,
            },
          },
          required: ['edge_count', 'reasons'],
          additionalProperties: false,
        },
        after: {
          type: 'object',
          properties: {
            edge_count: { type: 'integer', minimum: 0 },
            reasons: {
              type: 'object',
              properties: {
                noncanonical_cross_tenant_marker: { type: 'integer', minimum: 1 },
                unresolved_or_inaccessible_endpoint: { type: 'integer', minimum: 1 },
              },
              additionalProperties: false,
            },
          },
          required: ['edge_count', 'reasons'],
          additionalProperties: false,
        },
      },
      required: ['before', 'after'],
      additionalProperties: false,
    });
    assert.equal(applyScopeSchema.additionalProperties, false);

    const planTool = graphMaintenanceTools.find((tool) => tool.name === 'graph_plan_mutations');
    const operationSchema = planTool?.inputSchema.properties?.operations?.items;
    assert.ok(operationSchema && 'properties' in operationSchema);
    assert.ok(operationSchema.properties.operation.enum.includes('link_decision_subject'));
    assert.ok(operationSchema.properties.operation.enum.includes('reactivate_project'));

    let fetched = false;
    const denied = await handleGraphMaintenanceToolCall('graph_plan_mutations', {
      project_code: 'brainbase', snapshot_id: 'gms_cross', idempotency_key: 'subject-1', reason: 'subject link',
      operations: [{ operation: 'link_decision_subject', decision_id: 'dec_1', decision_expected_version: 1,
        subject_entity_id: 'product_sampleapp', subject_expected_version: 1, target_project_code: 'sampleapp', expected_version: 0 }],
    }, deps(async () => { fetched = true; return new Response('{}'); }));
    assert.equal(fetched, false);
    assert.equal(denied?.status, 'error');
    assert.equal(denied?.error?.code, 'brainbase_project_not_accessible');

    let body: Record<string, unknown> | undefined;
    const operation = {
      operation: 'link_decision_subject', decision_id: 'dec_1', decision_expected_version: 2,
      subject_entity_id: 'product_sampleapp', subject_expected_version: 4,
      target_project_code: 'sampleapp', expected_version: 0,
    };
    const allowed = await handleGraphMaintenanceToolCall('graph_plan_mutations', {
      project_code: 'brainbase', snapshot_id: 'gms_cross', idempotency_key: 'subject-2',
      reason: 'subject link', human_gate_receipt: 'gate_1', operations: [operation],
    }, deps(async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ plan_id: 'gmp_subject', status: 'planned', dry_run: true }), { status: 201 });
    }, ['brainbase', 'sampleapp']));
    assert.equal(allowed?.status, 'ok');
    assert.deepEqual(body, {
      project_code: 'brainbase', snapshot_id: 'gms_cross', idempotency_key: 'subject-2',
      reason: 'subject link', human_gate_receipt: 'gate_1', operations: [operation],
    });
  });

  it('Project subject materialize/linkを必要fieldとHuman Gate scope付きで公開する', async () => {
    const receiptTool = graphMaintenanceTools.find((tool) => tool.name === 'graph_record_human_gate_receipt');
    const scopeSchema = receiptTool?.inputSchema.properties?.evidence?.properties?.operation_scope;
    assert.ok(scopeSchema && 'oneOf' in scopeSchema);
    assert.ok(scopeSchema.oneOf.some((variant: any) => (
      variant.properties.operation.enum[0] === 'link_decision_project_subject'
      && variant.required.includes('target_project_code')
      && variant.required.includes('subject_expected_version')
    )));

    const planTool = graphMaintenanceTools.find((tool) => tool.name === 'graph_plan_mutations');
    const operationSchema = planTool?.inputSchema.properties?.operations?.items;
    assert.ok(operationSchema && 'properties' in operationSchema);
    assert.ok(operationSchema.properties.operation.enum.includes('materialize_project_subject'));
    assert.ok(operationSchema.properties.operation.enum.includes('link_decision_project_subject'));
    assert.ok('catalog_project_id' in operationSchema.properties);
    for (const serverOwnedField of ['catalog_version', 'name', 'source_ref']) {
      assert.ok(!(serverOwnedField in operationSchema.properties), `server-owned field leaked: ${serverOwnedField}`);
    }

    let fetched = false;
    const denied = await handleGraphMaintenanceToolCall('graph_record_human_gate_receipt', {
      project_code: 'brainbase', decision_id: 'dec_ua', receipt_id: 'gate_ua',
      evidence: { operation_scope: {
        operation: 'link_decision_project_subject', decision_id: 'dec_ua', decision_expected_version: 1,
        subject_entity_id: 'brainbase-universal-arts-ai-support', subject_expected_version: 1,
        target_project_code: 'universal-arts', expected_version: 0,
      } },
    }, deps(async () => { fetched = true; return new Response('{}', { status: 201 }); }));
    assert.equal(fetched, false);
    assert.equal(denied?.status, 'error');
    assert.equal(denied?.error?.code, 'brainbase_project_not_accessible');

    const operations = [{
      operation: 'materialize_project_subject',
      catalog_project_id: 'brainbase-universal-arts-ai-support', expected_version: 0,
    }, {
      operation: 'link_decision_project_subject',
      decision_id: 'dec_ua', decision_expected_version: 1,
      subject_entity_id: 'brainbase-universal-arts-ai-support', subject_expected_version: 1,
      target_project_code: 'brainbase', edge_id: 'edge_ua_subject', expected_version: 0,
      human_gate_receipt: 'gate_ua',
    }];
    let body: Record<string, unknown> | undefined;
    const allowed = await handleGraphMaintenanceToolCall('graph_plan_mutations', {
      project_code: 'brainbase', snapshot_id: 'gms_ua', idempotency_key: 'ua-subject-1',
      reason: 'materialize and link project subject', human_gate_receipt: 'gate_ua', operations,
    }, deps(async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ plan_id: 'gmp_ua', status: 'planned', dry_run: true }), { status: 201 });
    }));
    assert.equal(allowed?.status, 'ok');
    assert.deepEqual(body, {
      project_code: 'brainbase', snapshot_id: 'gms_ua', idempotency_key: 'ua-subject-1',
      reason: 'materialize and link project subject', human_gate_receipt: 'gate_ua', operations,
    });
  });

  it('共有の人物の所属追加をplan入力とHuman Gate scopeで受け付け、body をそのままRESTへ渡す', async () => {
    const receiptTool = graphMaintenanceTools.find((tool) => tool.name === 'graph_record_human_gate_receipt');
    const validateScope = new Ajv({ strict: false }).compile(receiptTool?.inputSchema.properties?.evidence?.properties?.operation_scope as object);
    const scope = {
      operation: 'add_shared_membership', decision_id: 'dec_tk', decision_expected_version: 1,
      subject_entity_id: 'per_shared', subject_expected_version: 3, target_project_code: 'northwind',
      target_project_entity_id: 'prj_northwind', target_project_expected_version: 1, expected_version: 0,
    };
    assert.equal(validateScope(scope), true);
    assert.equal(validateScope({ ...scope, expected_version: 1 }), false);
    const { target_project_entity_id: _omitted, ...missingProject } = scope;
    assert.equal(validateScope(missingProject), false);

    const planTool = graphMaintenanceTools.find((tool) => tool.name === 'graph_plan_mutations');
    const validatePlan = new Ajv({ strict: false }).compile(planTool?.inputSchema as object);
    const operation = {
      ...scope, basis: '2026-10-02 佐藤承認', confirmed_at: '2026-10-02', human_gate_receipt: 'gate_tk_plan',
    };
    const args = {
      project_code: 'northwind', snapshot_id: 'gms_northwind', idempotency_key: 'northwind-shared-1',
      reason: 'shared person membership', operations: [operation],
    };
    assert.equal(validatePlan(args), true);
    assert.equal(validatePlan({ ...args, operations: [{ ...operation, confirmed_at: '2026/10/02' }] }), false);

    let body: Record<string, unknown> | undefined;
    const result = await handleGraphMaintenanceToolCall('graph_plan_mutations', args, deps(async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ plan_id: 'gmp_tk', status: 'planned', dry_run: true }), { status: 201 });
    }, ['northwind', 'sample-site']));
    assert.equal(result?.status, 'ok');
    assert.deepEqual(body, args);
  });

  it('写しと計画の summary と、計画の mode: directory を受け付けて REST へ渡す', async () => {
    const snapshotTool = graphMaintenanceTools.find((tool) => tool.name === 'graph_export_snapshot');
    const validateSnapshot = new Ajv({ strict: false }).compile(snapshotTool?.inputSchema as object);
    assert.equal(validateSnapshot({ project_code: 'brainbase', summary: true }), true);
    assert.equal(validateSnapshot({ project_code: 'brainbase', summary: 'yes' }), false);

    const planTool = graphMaintenanceTools.find((tool) => tool.name === 'graph_plan_mutations');
    const validatePlan = new Ajv({ strict: false }).compile(planTool?.inputSchema as object);
    const args = {
      project_code: 'brainbase', snapshot_id: 'gms_1', idempotency_key: 'dir-1', reason: '10/28 評議会',
      mode: 'directory', summary: true,
      operations: [{ operation: 'create_entity', entity_id: 'per_new', entity_type: 'person', expected_version: 0, payload: { name: '新しい人' } }],
    };
    assert.equal(validatePlan(args), true);
    assert.equal(validatePlan({ ...args, mode: 'maintenance' }), false);

    const bodies: Array<Record<string, unknown>> = [];
    const fetch = async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ snapshot_id: 'gms_1', plan_id: 'gmp_1' }), { status: 201 });
    };
    await handleGraphMaintenanceToolCall('graph_export_snapshot', { project_code: 'brainbase', summary: true }, deps(fetch as typeof globalThis.fetch));
    await handleGraphMaintenanceToolCall('graph_export_snapshot', { project_code: 'brainbase' }, deps(fetch as typeof globalThis.fetch));
    await handleGraphMaintenanceToolCall('graph_plan_mutations', args, deps(fetch as typeof globalThis.fetch));
    assert.deepEqual(bodies[0], { project_code: 'brainbase', summary: true });
    assert.deepEqual(bodies[1], { project_code: 'brainbase' });
    assert.deepEqual(bodies[2], args);
  });

  it('rejects graph maintenance outside the host list for a JWT principal', async () => {
    const principal = {
      personId: 'per_member',
      organizationId: 'org_unson',
      projectCodes: ['brainbase'],
      clearance: ['internal'],
      role: 'member',
    };
    const cases = [
      {
        name: 'graph_plan_mutations',
        args: { project_code: 'brainbase', snapshot_id: 'gms_1', idempotency_key: 'k', reason: 'r', operations: [] },
      },
      {
        name: 'graph_apply_plan',
        args: { project_code: 'brainbase', plan_id: 'gmp_1', snapshot_hash: `sha256:${'a'.repeat(64)}` },
      },
      {
        name: 'graph_rollback_plan',
        args: { project_code: 'brainbase', plan_id: 'gmp_1', apply_receipt_id: 'gmr_1' },
      },
    ];
    for (const testCase of cases) {
      let fetched = false;
      const result = await handleGraphMaintenanceToolCall(testCase.name, testCase.args, {
        apiUrl: 'http://brainbase.test',
        configuredProjectCodes: ['mana', 'other-host-project'],
        fetch: async () => { fetched = true; return new Response('{}'); },
        tokenManager: {
          getToken: async () => jwt({
            sub: 'per_member',
            role: 'member',
            projectCodes: ['brainbase', 'mana'],
            organizationId: 'org_unson',
          }),
          getPrincipal: () => principal,
        },
      });
      assert.equal(fetched, false, testCase.name);
      assert.equal(result?.status, 'error', testCase.name);
      assert.equal(result?.error?.code, 'brainbase_project_not_accessible', testCase.name);
      assert.deepEqual(result?.scope.project_codes, ['mana'], testCase.name);
    }
  });
});

type Call = { url: string; method: string; body?: unknown };

function ontologyDeps(calls: Call[], response: { status?: number; payload?: unknown } = {}) {
  return {
    apiUrl: 'http://brainbase.test',
    tokenManager: { getToken: async () => jwt({ sub: 'per_owner', projectCodes: ['brainbase'], organizationId: 'org_unson' }) },
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), method: String(init?.method), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify(response.payload ?? { ok: true }), { status: response.status ?? 200 });
    },
  };
}

describe('Ontology MCP tools', () => {
  it('公開catalogへ読取り専用として登録する', () => {
    const byName = new Map(serverTesting.tools.map((tool) => [tool.name, tool]));
    assert.deepEqual(ontologyTools.map((tool) => tool.name), ['ontology_describe', 'ontology_validate', 'ontology_impact', 'ontology_propose_release']);
    for (const tool of ontologyTools) assert.equal(byName.get(tool.name)?.annotations?.readOnlyHint, true, tool.name);
  });

  it('describeはcurrent・version・型・関係のREST routeを選ぶ', async () => {
    const calls: Call[] = [];
    await handleOntologyToolCall('ontology_describe', {}, ontologyDeps(calls));
    await handleOntologyToolCall('ontology_describe', { version: '1.1.0', as_of: '2026-09-01T00:00:00Z' }, ontologyDeps(calls));
    await handleOntologyToolCall('ontology_describe', { type_id: 'decision' }, ontologyDeps(calls));
    await handleOntologyToolCall('ontology_describe', { relation_id: 'owns', version: '1.0.0' }, ontologyDeps(calls));
    assert.deepEqual(calls.map((call) => `${call.method} ${call.url}`), [
      'GET http://brainbase.test/api/info/ontology',
      'GET http://brainbase.test/api/info/ontology?version=1.1.0&asOf=2026-09-01T00%3A00%3A00Z',
      'GET http://brainbase.test/api/info/ontology/types/decision',
      'GET http://brainbase.test/api/info/ontology/relations/owns?version=1.0.0',
    ]);
  });

  it('validateは入力を1つだけ受け付け、HTTP前に曖昧な指定を拒否する', async () => {
    const calls: Call[] = [];
    const ok = await handleOntologyToolCall('ontology_validate', { edge: { rel_type: 'owns' }, version: '1.1.0' }, ontologyDeps(calls));
    const ambiguous = await handleOntologyToolCall('ontology_validate', { edge: {}, entity: {} }, ontologyDeps(calls));
    assert.equal(ok?.status, 'ok');
    assert.deepEqual(calls[0], { url: 'http://brainbase.test/api/info/ontology/validate', method: 'POST', body: { version: '1.1.0', edge: { rel_type: 'owns' } } });
    assert.equal(ambiguous?.status, 'error');
    assert.equal(ambiguous?.error?.code, 'ontology_input_invalid');
    assert.equal(calls.length, 1);
  });

  it('impactのbodyを透過し、テナント文脈が必要なauditは公開しない', async () => {
    const calls: Call[] = [];
    await handleOntologyToolCall('ontology_impact', { change: { kind: 'remove_relation', relation: 'owns' } }, ontologyDeps(calls));
    assert.deepEqual(calls[0].body, { change: { kind: 'remove_relation', relation: 'owns' } });
    assert.equal(await handleOntologyToolCall('ontology_audit', { limit: 200 }, ontologyDeps(calls)), null);
    assert.equal(serverTesting.tools.some((tool) => tool.name === 'ontology_audit'), false);

    const failed = await handleOntologyToolCall('ontology_describe', { version: '9.9.9' }, ontologyDeps([], {
      status: 404, payload: { error: 'Unknown ontology version', code: 'ONTOLOGY_VERSION_UNKNOWN' },
    }));
    assert.equal(failed?.status, 'error');
    assert.equal(failed?.error?.code, 'ONTOLOGY_VERSION_UNKNOWN');
    assert.equal(failed?.error?.http_status, 404);
  });

  it('release提案をそのまま評価APIへ渡し、semverと変更セットをschemaで検査する', async () => {
    const calls: Call[] = [];
    const proposal = {
      next_version: '1.2.0', summary: ['add mentions relation'], project_codes: ['brainbase'],
      changes: { relation_types: { upsert: { mentions: { from: ['decision'], to: ['glossary_term'] } } } },
    };
    await handleOntologyToolCall('ontology_propose_release', proposal, ontologyDeps(calls));
    assert.deepEqual(calls[0], { url: 'http://brainbase.test/api/info/ontology/proposals/evaluate', method: 'POST', body: proposal });

    const tool = ontologyTools.find((candidate) => candidate.name === 'ontology_propose_release');
    const validate = new Ajv({ strict: false }).compile(tool?.inputSchema as object);
    assert.equal(validate(proposal), true);
    assert.equal(validate({ ...proposal, next_version: '1.2' }), false);
    assert.equal(validate({ ...proposal, summary: [] }), false);
    assert.equal(validate({ ...proposal, changes: { relation_types: { rename: {} } } }), false);
  });

  it('対象外のtool名は処理しない', async () => {
    assert.equal(await handleOntologyToolCall('graph_validate', {}, ontologyDeps([])), null);
  });
});
