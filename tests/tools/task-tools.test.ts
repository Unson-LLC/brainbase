import { afterEach, describe, it, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import {
  callMcpOAuthRegistrationTool,
  mcpOAuthRegistrationTools,
  taskTools,
  agentQueueTools,
  agentQueueToolVisible,
  AGENT_QUEUE_TOOL_NAMES,
  handleTaskToolCall,
  agentCreateTaskTool,
} from '../../src/tools/task-tools.js';

import { annotateToolCapabilities } from "../../src/tools/tool-annotations.js";

const serverTesting = { tools: annotateToolCapabilities(taskTools) };

interface CapturedRequest {
  url: string;
  method?: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function dependencies(overrides: Record<string, unknown> = {}) {
  return {
    apiUrl: 'https://tasks.test',
    token: 'bbsvc_test-token',
    requestId: () => 'fixed-request-id',
    fetch: async () => new Response(
      JSON.stringify({ id: 'ct1.task', version: 1, status: 'pending', title: 'Test task' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ),
    ...overrides,
  };
}

function capturingFetch(captured: CapturedRequest[], response?: Response) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    captured.push({
      url: String(input),
      method: init?.method,
      headers: (init?.headers || {}) as Record<string, string>,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    return response ?? new Response(
      JSON.stringify({ id: 'ct1.task', version: 2, status: 'in_progress' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
}

describe('task tool registration', () => {
  it('exposes exactly the read, write, transition, delete, and approval task tools', () => {
    assert.deepEqual(
      taskTools.map((tool) => tool.name).sort(),
      ['create_task', 'create_task_delegation', 'delete_task', 'get_task', 'get_task_outcome', 'list_tasks', 'read_task_delegation', 'record_approval', 'transition_task', 'update_task'],
    );
  });

  it('marks delete_task as a write that requires expected_version', () => {
    const tool = serverTesting.tools.find((candidate) => candidate.name === 'delete_task');
    assert.equal(tool?.annotations?.readOnlyHint, false);
    assert.deepEqual(tool?.inputSchema.required, ['task_id', 'expected_version']);
  });

  it('exposes execution_mode on create_task and update_task but not transition_task', () => {
    for (const name of ['create_task', 'update_task']) {
      const tool = taskTools.find((candidate) => candidate.name === name);
      const properties = tool?.inputSchema.properties as Record<string, { enum?: string[] }>;
      assert.deepEqual(properties.execution_mode?.enum, ['agent_executable', 'record_only']);
    }
    const transition = taskTools.find((candidate) => candidate.name === 'transition_task');
    const properties = transition?.inputSchema.properties as Record<string, unknown>;
    assert.equal(properties.execution_mode, undefined);
  });

  it('exposes source_refs_append without exposing source_refs replacement on update_task', () => {
    const tool = taskTools.find((candidate) => candidate.name === 'update_task');
    const properties = tool?.inputSchema.properties as Record<string, {
      type?: string;
      items?: { type?: string };
    }>;
    assert.equal(properties.source_refs_append?.type, 'array');
    assert.equal(properties.source_refs_append?.items?.type, 'object');
    assert.equal(properties.source_refs, undefined);
  });

  it('exposes the agent create_task schema with assignment but without approval fields', () => {
    const properties = agentCreateTaskTool.inputSchema.properties as Record<string, unknown>;
    assert.deepEqual(Object.keys(properties).sort(), [
      'assignee', 'description', 'due_at', 'execution_mode', 'idempotency_key', 'priority', 'project_codes', 'requester_person_id', 'source_refs', 'title',
    ]);
    assert.deepEqual((properties.execution_mode as { enum?: string[] }).enum, ['agent_executable', 'record_only']);
    assert.deepEqual(agentCreateTaskTool.inputSchema.required, ['title', 'project_codes']);
  });

  it('registers the task tools on the server tool list', () => {
    const names = serverTesting.tools.map((tool) => tool.name);
    for (const expected of ['get_task', 'get_task_outcome', 'list_tasks', 'create_task', 'update_task', 'transition_task', 'delete_task', 'record_approval']) {
      assert.ok(names.includes(expected), `missing tool: ${expected}`);
    }
  });
});

describe('handleTaskToolCall routing', () => {
  it('returns null for unknown tool names', async () => {
    assert.equal(await handleTaskToolCall('archive_task', {}, dependencies()), null);
    assert.equal(await handleTaskToolCall('get_context', {}, dependencies()), null);
  });

  it('reports unavailable when no token is configured', async () => {
    const result = await handleTaskToolCall('create_task', { title: 'x' }, dependencies({ token: undefined }));
    assert.equal(result?.status, 'unavailable');
    assert.equal(result?.error?.code, 'task_store_not_configured');
  });
});

describe('connection session person', () => {
  // story-mcp-task-tools-person-token:ac:1, story-mcp-task-tools-person-token:ac:2
  it('sends the person token without a Task scope header instead of the service token', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'create_task',
      { title: 'Person task' },
      dependencies({ getPersonToken: async () => 'person-jwt', fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.equal(captured[0].headers.Authorization, 'Bearer person-jwt');
    assert.equal(captured[0].headers['X-Brainbase-Task-Scope'], undefined);
  });

  it('does not fall back to the service token when the person token is unavailable', async () => {
    for (const getPersonToken of [async () => { throw new Error('refresh failed'); }, async () => '  ']) {
      const captured: CapturedRequest[] = [];
      const result = await handleTaskToolCall(
        'get_task',
        { task_id: 'ct1.task' },
        dependencies({ getPersonToken, fetch: capturingFetch(captured) }),
      );
      assert.equal(result?.status, 'unavailable');
      assert.equal(result?.error?.code, 'task_auth_unavailable');
      assert.equal(captured.length, 0);
    }
  });

  // story-mcp-task-tools-person-token:ac:3
  it('keeps the service token without a Task scope header for a service launch', async () => {
    const captured: CapturedRequest[] = [];
    await handleTaskToolCall('create_task', { title: 'Service task' }, dependencies({ fetch: capturingFetch(captured) }));
    assert.equal(captured[0].headers.Authorization, 'Bearer bbsvc_test-token');
    assert.equal(captured[0].headers['X-Brainbase-Task-Scope'], undefined);
  });
});

describe('task reads', () => {
  function readingFetch(calls: Array<{ url: string; init?: RequestInit }>, payload: unknown) {
    return async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
    };
  }

  function outcomePayload(overrides: Record<string, unknown> = {}) {
    return {
      task_id: 'ct1.task/1',
      project_code: 'brainbase & review',
      task_state: { status: 'in_progress', completed_at: null },
      delegation: null,
      submissions: [],
      readback_status: 'complete',
      task_completion: 'unchanged',
      ...overrides,
    };
  }

  it('get_task GETs one task without a body or idempotency key', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const result = await handleTaskToolCall('get_task', { task_id: 'ct1.task/1' }, dependencies({
      fetch: readingFetch(calls, { id: 'ct1.task/1', version: 4 }),
    }));
    assert.equal(result?.status, 'ok');
    assert.equal(result?.task?.version, 4);
    assert.equal(calls[0].url, 'https://tasks.test/api/companion/tasks/ct1.task%2F1');
    assert.equal(calls[0].init?.method, 'GET');
    assert.equal(calls[0].init?.body, undefined);
    const headers = calls[0].init?.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer bbsvc_test-token');
    assert.equal(headers['Idempotency-Key'], undefined);
  });

  it('get_task_outcome reads the scoped outcome endpoint and preserves an empty readback', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const outcome = outcomePayload();
    const result = await handleTaskToolCall('get_task_outcome', {
      task_id: 'ct1.task/1', project_code: 'brainbase & review',
    }, dependencies({ fetch: readingFetch(calls, outcome) }));
    assert.equal(result?.status, 'ok');
    assert.deepEqual(result?.outcome, outcome);
    assert.equal(result?.task, undefined);
    const url = new URL(calls[0].url);
    assert.equal(url.pathname, '/api/companion/tasks/ct1.task%2F1/outcome');
    assert.equal(url.searchParams.get('project_code'), 'brainbase & review');
    assert.equal(calls[0].init?.method, 'GET');
    assert.equal(calls[0].init?.body, undefined);
    const headers = calls[0].init?.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer bbsvc_test-token');
    assert.equal(headers['Idempotency-Key'], undefined);
  });

  it('rejects an outcome readback for another Task', async () => {
    const response = outcomePayload({ task_id: 'ct1.other/1' });
    const result = await handleTaskToolCall('get_task_outcome', {
      task_id: 'ct1.task/1', project_code: 'brainbase & review',
    }, dependencies({ fetch: readingFetch([], response) }));
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.code, 'task_contract_error');
    assert.equal(result?.outcome, undefined);
    assert.deepEqual(result?.error?.details, response);
  });

  it('rejects an outcome readback for another project', async () => {
    const response = outcomePayload({ project_code: 'other-project' });
    const result = await handleTaskToolCall('get_task_outcome', {
      task_id: 'ct1.task/1', project_code: 'brainbase & review',
    }, dependencies({ fetch: readingFetch([], response) }));
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.code, 'task_contract_error');
    assert.equal(result?.outcome, undefined);
    assert.deepEqual(result?.error?.details, response);
  });

  it('rejects an outcome readback with a missing identity field', async () => {
    const response = Object.fromEntries(
      Object.entries(outcomePayload()).filter(([key]) => key !== 'task_id'),
    );
    const result = await handleTaskToolCall('get_task_outcome', {
      task_id: 'ct1.task/1', project_code: 'brainbase & review',
    }, dependencies({ fetch: readingFetch([], response) }));
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.code, 'task_contract_error');
    assert.equal(result?.outcome, undefined);
    assert.deepEqual(result?.error?.details, response);
  });

  it('keeps outcome authorization failures as structured errors', async () => {
    const result = await handleTaskToolCall('get_task_outcome', {
      task_id: 'ct1.task', project_code: 'brainbase',
    }, dependencies({
      fetch: async () => new Response(
        JSON.stringify({ code: 'task_scope_forbidden', message: 'scope denied', details: { project_code: 'other' } }),
        { status: 403, headers: { 'content-type': 'application/json' } },
      ),
    }));
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.code, 'task_scope_forbidden');
    assert.equal(result?.error?.http_status, 403);
    assert.deepEqual(result?.error?.details, {
      code: 'task_scope_forbidden', message: 'scope denied', details: { project_code: 'other' },
    });
  });

  it('list_tasks forwards filters and returns the page with its cursor and count evidence', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const page = { items: [{ id: 'ct1.a' }], totalCount: 3, countStatus: 'exact', nextCursor: 'cur_2' };
    const result = await handleTaskToolCall('list_tasks', {
      statuses: ['pending', 'waiting'], project_codes: ['brainbase'], limit: 1, cursor: 'cur_1',
    }, dependencies({ fetch: readingFetch(calls, page) }));
    assert.equal(result?.status, 'ok');
    assert.deepEqual(result?.page, page);
    const url = new URL(calls[0].url);
    assert.equal(url.pathname, '/api/companion/tasks');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      statuses: 'pending,waiting', projectCodes: 'brainbase', cursor: 'cur_1', limit: '1',
    });
  });

  it('list_tasks with a query uses the search route', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    await handleTaskToolCall('list_tasks', { query: '請求書' }, dependencies({ fetch: readingFetch(calls, { items: [] }) }));
    const url = new URL(calls[0].url);
    assert.equal(url.pathname, '/api/companion/tasks/search');
    assert.equal(url.searchParams.get('q'), '請求書');
  });

  it('list_tasks rejects an out-of-range limit before calling the API', async () => {
    let called = false;
    const fetch = async () => { called = true; return new Response('{}'); };
    const list = await handleTaskToolCall('list_tasks', { limit: 51 }, dependencies({ fetch }));
    const search = await handleTaskToolCall('list_tasks', { query: '請求書', limit: 21 }, dependencies({ fetch }));
    assert.equal(list?.error?.code, 'task_input_invalid');
    assert.equal(search?.error?.code, 'task_input_invalid');
    assert.match(search?.error?.message || '', /1 to 20/);
    assert.equal(called, false);
  });

  it('list_tasks treats a non-page payload as a contract error', async () => {
    const result = await handleTaskToolCall('list_tasks', {}, dependencies({
      fetch: readingFetch([], { id: 'ct1.task' }),
    }));
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.code, 'task_contract_error');
  });
});

describe('delete_task', () => {
  it('DELETEs with expected_version and an idempotency key, returning the receipt with the task id', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall('delete_task', { task_id: 'ct1.task', expected_version: 3, idempotency_key: 'mcp:delete-1' }, dependencies({
      fetch: capturingFetch(captured, new Response(JSON.stringify({ task_id: 'ct1.task', deleted: true, version: 4 }), { status: 200 })),
    }));
    assert.equal(result?.status, 'ok');
    assert.deepEqual(result?.task, { id: 'ct1.task', task_id: 'ct1.task', deleted: true, version: 4 });
    assert.equal(captured[0].url, 'https://tasks.test/api/companion/tasks/ct1.task');
    assert.equal(captured[0].method, 'DELETE');
    assert.deepEqual(captured[0].body, { expected_version: 3 });
    assert.equal(captured[0].headers['Idempotency-Key'], 'mcp:delete-1');
  });

  it('requires expected_version before calling the API', async () => {
    let called = false;
    const result = await handleTaskToolCall('delete_task', { task_id: 'ct1.task' }, dependencies({
      fetch: async () => { called = true; return new Response('{}'); },
    }));
    assert.equal(result?.error?.code, 'task_input_invalid');
    assert.equal(called, false);
  });

  it('preserves a version conflict and rejects a malformed receipt', async () => {
    const conflict = await handleTaskToolCall('delete_task', { task_id: 'ct1.task', expected_version: 1 }, dependencies({
      fetch: async () => new Response(JSON.stringify({ code: 'version_conflict', message: 'stale' }), { status: 409 }),
    }));
    assert.equal(conflict?.status, 'error');
    assert.equal(conflict?.error?.code, 'version_conflict');
    assert.equal(conflict?.error?.http_status, 409);
    const malformed = await handleTaskToolCall('delete_task', { task_id: 'ct1.task', expected_version: 1 }, dependencies({
      fetch: async () => new Response(JSON.stringify({ id: 'ct1.task' }), { status: 200 }),
    }));
    assert.equal(malformed?.error?.code, 'task_contract_error');
  });
});

describe('create_task', () => {
  it('forwards execution_mode when provided, omits it when omitted, and rejects invalid values', async () => {
    const captured: CapturedRequest[] = [];
    const omitted = await handleTaskToolCall('create_task', { title: 'Default mode' }, dependencies({ fetch: capturingFetch(captured) }));
    const recordOnly = await handleTaskToolCall('create_task', { title: 'Record', execution_mode: 'record_only' }, dependencies({ fetch: capturingFetch(captured) }));
    assert.equal(omitted?.status, 'ok');
    assert.equal(recordOnly?.status, 'ok');
    assert.deepEqual(captured[0].body, { title: 'Default mode' });
    assert.deepEqual(captured[1].body, { title: 'Record', execution_mode: 'record_only' });
    let called = false;
    const invalid = await handleTaskToolCall('create_task', { title: 'Invalid', execution_mode: 'manual' }, dependencies({
      fetch: async () => { called = true; return new Response('{}'); },
    }));
    assert.equal(invalid?.error?.code, 'task_input_invalid');
    assert.equal(called, false);
  });

  describe.each(['human', 'agent'])('%s requester_person_id', (path) => {
    const agent = path === 'agent';
    const args = { title: 'Review', project_codes: ['project_a'] };
    const auth = agent ? { getAgentTaskToken: async () => 'bbsvc_agent-token' } : {};

    it('exposes an optional requester and forwards it only when supplied', async () => {
      const tool = agent ? agentCreateTaskTool : taskTools.find((item) => item.name === 'create_task');
      assert.ok(tool?.inputSchema.properties?.requester_person_id);
      assert.ok(!tool.inputSchema.required?.includes('requester_person_id'));
      const captured: CapturedRequest[] = [];
      const task = { id: 'ct1.task', version: 1, status: 'pending', title: args.title };
      for (const input of [args, { ...args, requester_person_id: 'per_requester' }]) {
        const result = await handleTaskToolCall('create_task', input, dependencies({
          ...auth, fetch: capturingFetch(captured, Response.json(agent ? { task } : task)),
        }));
        assert.equal(result?.status, 'ok');
      }
      assert.equal(Object.hasOwn(captured[0].body, 'requester_person_id'), false);
      assert.equal(captured[1].body.requester_person_id, 'per_requester');
    });

    it('rejects invalid requester IDs before calling the API', async () => {
      const captured: CapturedRequest[] = [];
      for (const requester_person_id of ['', '  ', null, 42, 'agent_other', 'per_', 'per_a b']) {
        const result = await handleTaskToolCall('create_task', { ...args, requester_person_id },
          dependencies({ ...auth, fetch: capturingFetch(captured) }));
        assert.equal(result?.error?.code, 'task_input_invalid');
      }
      assert.equal(captured.length, 0);
    });

    it.each(['requester_person_id_required', 'requester_person_id_invalid'])('preserves API error %s', async (code) => {
      const input = code === 'requester_person_id_required' ? args : { ...args, requester_person_id: 'per_unknown' };
      const result = await handleTaskToolCall('create_task', input, dependencies({
        ...auth, fetch: async () => Response.json({ code }, { status: 400 }),
      }));
      assert.equal(result?.error?.http_status, 400);
      assert.equal(result?.error?.code, code);
    });
  });

  it('forwards a completion contract unchanged on create', async () => {
    const captured: CapturedRequest[] = [];
    const completionContract = {
      goal: '  Compare judgment quality  ',
      criteria: [{ id: 'comparison', condition: 'Use the same full context in both cases.' }],
    };
    const result = await handleTaskToolCall(
      'create_task',
      { title: 'Comparison', completion_contract: completionContract },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body, { title: 'Comparison', completion_contract: completionContract });
  });

  it('rejects a malformed completion contract before calling the API', async () => {
    let called = false;
    const result = await handleTaskToolCall(
      'create_task',
      { title: 'Malformed', completion_contract: { goal: 'x', criteria: [] } },
      dependencies({ fetch: async () => { called = true; return new Response('{}'); } }),
    );
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.code, 'task_input_invalid');
    assert.equal(called, false);
  });

  it('POSTs to /api/companion/tasks with auth and generated mcp: idempotency key', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'create_task',
      { title: 'New task', description: 'body', priority: 'high', due_at: '2026-08-01T00:00:00Z' },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, 'https://tasks.test/api/companion/tasks');
    assert.equal(captured[0].method, 'POST');
    assert.equal(captured[0].headers.Authorization, 'Bearer bbsvc_test-token');
    assert.equal(captured[0].headers['Idempotency-Key'], 'mcp:fixed-request-id');
    assert.deepEqual(captured[0].body, {
      title: 'New task',
      description: 'body',
      priority: 'high',
      due_at: '2026-08-01T00:00:00Z',
    });
  });

  it('uses a caller-provided idempotency key verbatim', async () => {
    const captured: CapturedRequest[] = [];
    await handleTaskToolCall(
      'create_task',
      { title: 'New task', idempotency_key: 'mana-roadmap-key' },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(captured[0].headers['Idempotency-Key'], 'mana-roadmap-key');
  });

  it('rejects reserved idempotency key prefixes', async () => {
    for (const key of ['api:x', 'workflow:y']) {
      const result = await handleTaskToolCall(
        'create_task',
        { title: 'New task', idempotency_key: key },
        dependencies(),
      );
      assert.equal(result?.status, 'error');
      assert.equal(result?.error?.code, 'task_input_invalid');
      assert.match(result?.error?.message ?? '', /reserved prefix/);
    }
  });

  it('rejects a missing title and a title over 200 characters', async () => {
    const missing = await handleTaskToolCall('create_task', {}, dependencies());
    assert.equal(missing?.error?.code, 'task_input_invalid');
    const tooLong = await handleTaskToolCall('create_task', { title: 'a'.repeat(201) }, dependencies());
    assert.equal(tooLong?.error?.code, 'task_input_invalid');
    assert.match(tooLong?.error?.message ?? '', /200/);
  });

  it('rejects an invalid priority', async () => {
    const result = await handleTaskToolCall('create_task', { title: 'x', priority: 'asap' }, dependencies());
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.code, 'task_input_invalid');
  });

  it('rejects non-object source_refs entries', async () => {
    const result = await handleTaskToolCall(
      'create_task',
      { title: 'x', source_refs: ['not-an-object'] },
      dependencies(),
    );
    assert.equal(result?.error?.code, 'task_input_invalid');
  });

  it('forwards project_codes so the task belongs to its project', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'create_task',
      { title: 'x', project_codes: [' brainbase '] },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body, { title: 'x', project_codes: ['brainbase'] });
  });

  it('rejects project_codes that are not non-empty strings', async () => {
    for (const projectCodes of ['brainbase', [''], [1]]) {
      const result = await handleTaskToolCall(
        'create_task',
        { title: 'x', project_codes: projectCodes },
        dependencies(),
      );
      assert.equal(result?.error?.code, 'task_input_invalid');
    }
  });

  it('succeeds and reports missing_fields when requester_person_id or assignee is empty', async () => {
    const cases: Array<{ args: Record<string, unknown>; expectedMissing: string[] | undefined }> = [
      { args: { title: 'Both missing' }, expectedMissing: ['requester_person_id', 'assignee'] },
      { args: { title: 'Missing assignee', requester_person_id: 'per_req' }, expectedMissing: ['assignee'] },
      { args: { title: 'Missing requester', assignee: 'per_dev' }, expectedMissing: ['requester_person_id'] },
      { args: { title: 'Null assignee', requester_person_id: 'per_req', assignee: null }, expectedMissing: ['assignee'] },
      { args: { title: 'Complete', requester_person_id: 'per_req', assignee: 'per_dev' }, expectedMissing: undefined },
    ];
    for (const { args, expectedMissing } of cases) {
      const captured: CapturedRequest[] = [];
      const result = await handleTaskToolCall(
        'create_task',
        args,
        dependencies({ getPersonToken: async () => 'person-jwt', fetch: capturingFetch(captured) }),
      );
      assert.equal(result?.status, 'ok');
      assert.equal(captured.length, 1);
      if (args.requester_person_id === undefined) {
        assert.equal(Object.hasOwn(captured[0].body, 'requester_person_id'), false);
      }
      assert.deepEqual(result?.missing_fields, expectedMissing);
    }
  });

  it('succeeds and reports missing_fields on the agent create path when requester_person_id or assignee is empty', async () => {
    const agentPayload = (title: string) => Response.json({
      task: { id: 'ct1.agent', version: 1, status: 'pending', title },
      actor: { member_id: 'agent_worker' },
      operation_id: 'mcp:fixed-request-id',
    }, { status: 201 });
    const bothMissing = await handleTaskToolCall(
      'create_task',
      { title: 'Agent missing both', project_codes: ['proj_a'] },
      dependencies({ getAgentTaskToken: async () => 'agent-token', fetch: async () => agentPayload('Agent missing both') }),
    );
    assert.equal(bothMissing?.status, 'ok');
    assert.deepEqual(bothMissing?.missing_fields, ['requester_person_id', 'assignee']);

    const complete = await handleTaskToolCall(
      'create_task',
      { title: 'Agent complete', project_codes: ['proj_a'], requester_person_id: 'per_req', assignee: 'agent_worker' },
      dependencies({ getAgentTaskToken: async () => 'agent-token', fetch: async () => agentPayload('Agent complete') }),
    );
    assert.equal(complete?.status, 'ok');
    assert.equal(complete?.missing_fields, undefined);
  });

  it('returns only the field names of unused fields on create_task without dropping them silently', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'create_task',
      {
        title: 'Task with extras',
        requester_person_id: 'per_req',
        assignee: 'per_dev',
        extra_secret: 'must-not-appear-in-result',
        status: 'completed',
        ignored_undefined: undefined,
      },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body, {
      title: 'Task with extras',
      requester_person_id: 'per_req',
      assignee_person_id: 'per_dev',
    });
    assert.deepEqual(result?.unused_fields, ['extra_secret', 'status']);
    assert.equal(JSON.stringify(result).includes('must-not-appear-in-result'), false);
  });
});

describe('purpose_label', () => {
  it('forwards a trimmed purpose label on create and omits an empty one', async () => {
    const captured: CapturedRequest[] = [];
    await handleTaskToolCall('create_task', { title: 'x', purpose_label: '  口コミ  ' }, dependencies({ fetch: capturingFetch(captured) }));
    await handleTaskToolCall('create_task', { title: 'y', purpose_label: '' }, dependencies({ fetch: capturingFetch(captured) }));
    assert.deepEqual(captured[0].body, { title: 'x', purpose_label: '口コミ' });
    assert.deepEqual(captured[1].body, { title: 'y' });
  });

  it('PATCHes a new label, and an empty string to clear it', async () => {
    const captured: CapturedRequest[] = [];
    await handleTaskToolCall('update_task', { task_id: 'ct1.task', expected_version: 2, purpose_label: 'Googleマップ強化' }, dependencies({ fetch: capturingFetch(captured) }));
    await handleTaskToolCall('update_task', { task_id: 'ct1.task', expected_version: 3, purpose_label: '' }, dependencies({ fetch: capturingFetch(captured) }));
    assert.deepEqual(captured[0].body, { expected_version: 2, purpose_label: 'Googleマップ強化' });
    assert.deepEqual(captured[1].body, { expected_version: 3, purpose_label: '' });
  });

  it('rejects a label over 30 characters or with a line break before calling the API', async () => {
    for (const label of ['あ'.repeat(31), '口コミ\n清掃', 1]) {
      const result = await handleTaskToolCall('update_task', { task_id: 'ct1.task', expected_version: 2, purpose_label: label }, dependencies());
      assert.equal(result?.error?.code, 'task_input_invalid');
    }
  });
});

describe('update_task', () => {
  it('PATCHes execution_mode as the only update field and rejects invalid values', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'update_task',
      { task_id: 'ct1.task', expected_version: 2, execution_mode: 'record_only' },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body, { expected_version: 2, execution_mode: 'record_only' });
    const invalid = await handleTaskToolCall(
      'update_task',
      { task_id: 'ct1.task', expected_version: 2, execution_mode: 'manual' },
      dependencies(),
    );
    assert.equal(invalid?.error?.code, 'task_input_invalid');
  });

  it('PATCHes a completion contract as the only update field', async () => {
    const captured: CapturedRequest[] = [];
    const completionContract = {
      goal: 'Improve judgment quality',
      criteria: [
        { id: 'context', condition: 'The full context is available.' },
        { id: 'review', condition: 'A human reviews the resulting judgment.' },
      ],
    };
    const result = await handleTaskToolCall(
      'update_task',
      { task_id: 'ct1.task', expected_version: 4, completion_contract: completionContract },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body, { expected_version: 4, completion_contract: completionContract });
  });

  it('PATCHes null to clear a completion contract', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'update_task',
      { task_id: 'ct1.task', expected_version: 5, completion_contract: null },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body, { expected_version: 5, completion_contract: null });
  });

  it('PATCHes the task with expected_version and only provided fields', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'update_task',
      { task_id: 'ct1.task/x', expected_version: 3, title: 'Renamed' },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.equal(captured[0].url, 'https://tasks.test/api/companion/tasks/ct1.task%2Fx');
    assert.equal(captured[0].method, 'PATCH');
    assert.deepEqual(captured[0].body, { expected_version: 3, title: 'Renamed' });
  });

  it('PATCHes source_refs_append as the only update field', async () => {
    const captured: CapturedRequest[] = [];
    const sourceRefs = [{ type: 'development_task', task_id: 'task-1' }];
    const result = await handleTaskToolCall(
      'update_task',
      { task_id: 'ct1.task', expected_version: 4, source_refs_append: sourceRefs },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body, { expected_version: 4, source_refs_append: sourceRefs });
  });

  it('forwards an empty source_refs_append array', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'update_task',
      { task_id: 'ct1.task', expected_version: 5, source_refs_append: [] },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body, { expected_version: 5, source_refs_append: [] });
  });

  it('rejects invalid source_refs_append values before calling the API', async () => {
    let fetchCalls = 0;
    const invalidValues: unknown[] = [
      null,
      { type: 'development_task' },
      'source-ref',
      1,
      [null],
      ['source-ref'],
      [[]],
      [Object.create({ inherited: true })],
    ];
    for (const sourceRefsAppend of invalidValues) {
      const result = await handleTaskToolCall(
        'update_task',
        { task_id: 'ct1.task', expected_version: 6, source_refs_append: sourceRefsAppend },
        dependencies({
          fetch: async () => {
            fetchCalls += 1;
            return new Response('{}', { status: 200 });
          },
        }),
      );
      assert.equal(result?.error?.code, 'task_input_invalid');
    }
    assert.equal(fetchCalls, 0);
  });

  it('rejects source_refs replacement combined with append before calling the API', async () => {
    let fetchCalls = 0;
    const result = await handleTaskToolCall(
      'update_task',
      {
        task_id: 'ct1.task',
        expected_version: 7,
        source_refs: [{ type: 'manual', id: 'replacement' }],
        source_refs_append: [{ type: 'development_task', task_id: 'task-1' }],
      },
      dependencies({
        fetch: async () => {
          fetchCalls += 1;
          return new Response('{}', { status: 200 });
        },
      }),
    );
    assert.equal(result?.error?.code, 'task_input_invalid');
    assert.equal(fetchCalls, 0);
  });

  it('PATCHes a canonical assignee person ID for server-side verification', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'update_task',
      {
        task_id: 'ct1.task',
        expected_version: 2,
        assignee_person_id: 'per_01KGYC7NNS0VXADK7NP48W4VR5',
      },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body, {
      expected_version: 2,
      assignee_person_id: 'per_01KGYC7NNS0VXADK7NP48W4VR5',
    });
  });

  it('PATCHes project_codes as a replacement, and an empty list clears them', async () => {
    const captured: CapturedRequest[] = [];
    for (const projectCodes of [['brainbase', 'mana'], []]) {
      const result = await handleTaskToolCall(
        'update_task',
        { task_id: 'ct1.task', expected_version: 1, project_codes: projectCodes },
        dependencies({ fetch: capturingFetch(captured) }),
      );
      assert.equal(result?.status, 'ok');
    }
    assert.deepEqual(captured[0].body, { expected_version: 1, project_codes: ['brainbase', 'mana'] });
    assert.deepEqual(captured[1].body, { expected_version: 1, project_codes: [] });
  });

  it('requires expected_version to be a positive integer', async () => {
    for (const expectedVersion of [undefined, 0, -1, 1.5, '2']) {
      const result = await handleTaskToolCall(
        'update_task',
        { task_id: 'ct1.task', expected_version: expectedVersion, title: 'x' },
        dependencies(),
      );
      assert.equal(result?.error?.code, 'task_input_invalid');
    }
  });

  it('requires at least one updatable field', async () => {
    const result = await handleTaskToolCall(
      'update_task',
      { task_id: 'ct1.task', expected_version: 1 },
      dependencies(),
    );
    assert.equal(result?.error?.code, 'task_input_invalid');
    assert.match(result?.error?.message ?? '', /at least one/);
  });

  it('exposes optional waiting_on_person_id, PATCHes a person ID or null to clear it, and omits when absent', async () => {
    const updateTool = taskTools.find((item) => item.name === 'update_task');
    assert.ok(updateTool?.inputSchema.properties?.waiting_on_person_id);
    assert.ok(!updateTool.inputSchema.required?.includes('waiting_on_person_id'));

    const captured: CapturedRequest[] = [];
    const setRes = await handleTaskToolCall(
      'update_task',
      { task_id: 'ct1.task', expected_version: 2, waiting_on_person_id: '  per_reviewer  ' },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    const clearRes = await handleTaskToolCall(
      'update_task',
      { task_id: 'ct1.task', expected_version: 3, waiting_on_person_id: null },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    const omittedRes = await handleTaskToolCall(
      'update_task',
      { task_id: 'ct1.task', expected_version: 4, title: 'No waiting person' },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(setRes?.status, 'ok');
    assert.equal(clearRes?.status, 'ok');
    assert.equal(omittedRes?.status, 'ok');
    assert.deepEqual(captured[0].body, { expected_version: 2, waiting_on_person_id: 'per_reviewer' });
    assert.deepEqual(captured[1].body, { expected_version: 3, waiting_on_person_id: null });
    assert.equal(Object.hasOwn(captured[2].body, 'waiting_on_person_id'), false);
  });

  it('rejects invalid waiting_on_person_id values before calling the API', async () => {
    let called = false;
    for (const waiting_on_person_id of ['', '   ', 42, {}]) {
      const result = await handleTaskToolCall(
        'update_task',
        { task_id: 'ct1.task', expected_version: 2, waiting_on_person_id },
        dependencies({ fetch: async () => { called = true; return new Response('{}'); } }),
      );
      assert.equal(result?.status, 'error');
      assert.equal(result?.error?.code, 'task_input_invalid');
    }
    assert.equal(called, false);
  });

  it('returns an older server error as-is without pretending success when waiting_on_person_id is unsupported', async () => {
    for (const waiting_on_person_id of ['per_reviewer', null]) {
      let calls = 0;
      const serverError = {
        code: 'validation_error',
        message: 'Task update contains unsupported fields',
        details: { fields: ['waiting_on_person_id'] },
      };
      const result = await handleTaskToolCall(
        'update_task',
        { task_id: 'ct1.task', expected_version: 2, waiting_on_person_id },
        dependencies({
          fetch: async () => {
            calls += 1;
            return new Response(JSON.stringify(serverError), {
              status: 400,
              headers: { 'content-type': 'application/json' },
            });
          },
        }),
      );
      assert.equal(calls, 1);
      assert.equal(result?.status, 'error');
      assert.equal(result?.error?.code, 'validation_error');
      assert.equal(result?.error?.message, 'Task update contains unsupported fields');
      assert.equal(result?.error?.http_status, 400);
      assert.deepEqual(result?.error?.details, serverError);
    }
  });

  it('returns only the field names of unused fields on update_task and still rejects updates with only unknown fields', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'update_task',
      {
        task_id: 'ct1.task',
        expected_version: 2,
        title: 'Updated title',
        requester_person_id: 'per_cannot_change',
        extra_note: 'secret-unused-value',
        ignored_undefined: undefined,
      },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body, { expected_version: 2, title: 'Updated title' });
    assert.deepEqual(result?.unused_fields, ['requester_person_id', 'extra_note']);
    assert.equal(JSON.stringify(result).includes('secret-unused-value'), false);

    let called = false;
    const onlyUnknown = await handleTaskToolCall(
      'update_task',
      { task_id: 'ct1.task', expected_version: 2, extra_note: 'only-unknown' },
      dependencies({ fetch: async () => { called = true; return new Response('{}'); } }),
    );
    assert.equal(onlyUnknown?.status, 'error');
    assert.equal(onlyUnknown?.error?.code, 'task_input_invalid');
    assert.equal(called, false);
  });
});

describe('transition_task', () => {
  it('does not forward execution_mode on transition requests', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'transition_task',
      { task_id: 'ct1.task', expected_version: 2, to_status: 'in_progress', execution_mode: 'record_only' },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body, { expected_version: 2, to_status: 'in_progress' });
  });

  it('POSTs the transition with expected_version and to_status', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'transition_task',
      { task_id: 'ct1.task', expected_version: 2, to_status: 'waiting', waiting_on: 'review', review_at: '2026-08-02T00:00:00Z' },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.equal(captured[0].url, 'https://tasks.test/api/companion/tasks/ct1.task/transitions');
    assert.equal(captured[0].method, 'POST');
    assert.deepEqual(captured[0].body, {
      expected_version: 2,
      to_status: 'waiting',
      waiting_on: 'review',
      review_at: '2026-08-02T00:00:00Z',
    });
  });

  it('forwards the person a waiting task waits on', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'transition_task',
      { task_id: 'ct1.task', expected_version: 2, to_status: 'waiting', waiting_on: '担当者: 文面の確認', waiting_on_person_id: 'per_reviewer' },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body, {
      expected_version: 2,
      to_status: 'waiting',
      waiting_on: '担当者: 文面の確認',
      waiting_on_person_id: 'per_reviewer',
    });
  });

  it('exposes cancellation as a reversible lifecycle transition', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall(
      'transition_task',
      { task_id: 'ct1.task', expected_version: 2, to_status: 'cancelled' },
      dependencies({ fetch: capturingFetch(captured) }),
    );
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body, { expected_version: 2, to_status: 'cancelled' });
  });

  it('rejects an invalid to_status', async () => {
    const result = await handleTaskToolCall(
      'transition_task',
      { task_id: 'ct1.task', expected_version: 1, to_status: 'deleted' },
      dependencies(),
    );
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.code, 'task_input_invalid');
  });
});

describe('error mapping', () => {
  it('maps API 4xx responses to structured errors with the server code', async () => {
    const result = await handleTaskToolCall(
      'transition_task',
      { task_id: 'ct1.task', expected_version: 1, to_status: 'completed' },
      dependencies({
        fetch: async () => new Response(
          JSON.stringify({ code: 'version_conflict', message: 'expected_version mismatch' }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        ),
      }),
    );
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.code, 'version_conflict');
    assert.equal(result?.error?.http_status, 409);
  });

  it('maps API 5xx responses to unavailable', async () => {
    const result = await handleTaskToolCall(
      'create_task',
      { title: 'x' },
      dependencies({ fetch: async () => new Response('oops', { status: 503, statusText: 'Service Unavailable' }) }),
    );
    assert.equal(result?.status, 'unavailable');
    assert.equal(result?.error?.code, 'task_api_unavailable');
    assert.equal(result?.error?.http_status, 503);
  });

  it('maps network failures to unavailable', async () => {
    const result = await handleTaskToolCall(
      'create_task',
      { title: 'x' },
      dependencies({ fetch: async () => { throw new Error('connect ECONNREFUSED'); } }),
    );
    assert.equal(result?.status, 'unavailable');
    assert.equal(result?.error?.code, 'task_api_unavailable');
  });

  it('flags non-object success payloads as contract errors', async () => {
    const result = await handleTaskToolCall(
      'create_task',
      { title: 'x' },
      dependencies({ fetch: async () => new Response('[]', { status: 200 }) }),
    );
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.code, 'task_contract_error');
  });
});


// These cases own the MCP transport contract. Persistence and Org decisions
// are owned by the companion API; mock receipts only test adapter validation.
describe('human Task delegation transport', () => {
  const resource = { project_code: 'brainbase', resource_id: 'ct1.task' };
  const args = {
    task_id: 'ct1.task', project_code: 'brainbase', agent_member_id: 'agent_test',
    human_owner_id: 'per_test', contract_id: 'contract-test', contract_version: 1,
    allowed_resources: [resource], allowed_actions: ['read', 'write'],
    allowed_tools: ['agent_task_read', 'agent_task_run_bind', 'agent_task_submit_outcome'],
    purpose: 'Verify the formal Task lifecycle', expected_outcome: 'Submit verified evidence',
    reference_refs: [resource], expires_at: '2099-01-01T00:00:00.000Z',
    expected_task_version: 7, idempotency_key: 'human-delegation-retry',
  };
  const persisted = {
    readback_status: 'persisted', task_completion: 'unchanged', task_version: 8, replayed: false,
    delegation: { task_id: 'ct1.task', project_code: 'brainbase', version: 1, status: 'active' },
  };
  const readback = {
    readback_status: 'complete', task_completion: 'unchanged', task_id: 'ct1.task',
    project_code: 'brainbase', task_version: 8, task_state: { status: 'pending', completed_at: null },
    delegation: persisted.delegation,
  };
  function personDeps(payload: unknown, status = 200, captured: CapturedRequest[] = []) {
    return dependencies({
      getPersonToken: async () => 'person-jwt',
      fetch: async (input: string | URL | Request, init?: RequestInit) => {
        captured.push({ url: String(input), method: init?.method,
          headers: (init?.headers || {}) as Record<string, string>,
          body: init?.body ? JSON.parse(String(init.body)) : {} });
        return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
      },
    });
  }

  it('requires the person connection for both operations without contacting the API', async () => {
    for (const name of ['create_task_delegation', 'read_task_delegation']) {
      for (const getPersonToken of [undefined, async () => '', async () => { throw new Error('refresh failed'); }]) {
        let calls = 0;
        const result = await handleTaskToolCall(name, args, dependencies({ getPersonToken,
          fetch: async () => { calls++; return new Response('{}'); } }));
        assert.equal(result?.error?.code, 'task_auth_unavailable');
        assert.equal(calls, 0);
      }
    }
  });

  it('sends the human CAS and retry key to the existing creation route and preserves its receipt', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall('create_task_delegation', args, personDeps(persisted, 201, captured));
    assert.equal(result?.status, 'ok');
    assert.deepEqual(result?.delegation, persisted);
    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, 'https://tasks.test/api/companion/tasks/ct1.task/agent-delegations');
    assert.equal(captured[0].method, 'POST');
    assert.equal(captured[0].headers.Authorization, 'Bearer person-jwt');
    assert.equal(captured[0].headers['X-Brainbase-Task-Scope'], undefined);
    assert.equal(captured[0].headers['Idempotency-Key'], 'human-delegation-retry');
    assert.equal(captured[0].body.expected_task_version, 7);
    assert.deepEqual(captured[0].body.reference_refs, [resource]);
    assert.equal(Object.hasOwn(captured[0].body, 'active_run_id'), false);
    assert.equal(Object.hasOwn(captured[0].body, 'idempotency_key'), false);
  });

  it('accepts an explicit empty tool ceiling and same-project supporting references', async () => {
    const captured: CapturedRequest[] = [];
    const reference = { project_code: 'brainbase', resource_id: 'page-supporting-contract' };
    const result = await handleTaskToolCall('create_task_delegation', {
      ...args, allowed_tools: [], allowed_resources: [resource, reference], reference_refs: [reference],
    }, personDeps(persisted, 201, captured));
    assert.equal(result?.status, 'ok');
    assert.deepEqual(captured[0].body.allowed_tools, []);
    assert.deepEqual(captured[0].body.reference_refs, [reference]);
  });

  it('rejects missing CAS, injected credentials and ungranted references before sending', async () => {
    for (const delta of [
      { expected_task_version: undefined }, { token: 'must-never-forward' },
      { policy_version: 99 }, { active_run_id: 'invented-run' },
      { reference_refs: [{ project_code: 'brainbase', resource_id: 'not-allowed' }] },
      { allowed_resources: [{ project_code: 'other-project', resource_id: 'ct1.task' }] },
    ]) {
      const captured: CapturedRequest[] = [];
      const result = await handleTaskToolCall('create_task_delegation', { ...args, ...delta }, personDeps(persisted, 201, captured));
      assert.equal(result?.error?.code, 'task_input_invalid');
      assert.equal(captured.length, 0);
    }
  });

  it('preserves Org rejection, CAS conflict and idempotency conflict as API errors', async () => {
    for (const [status, code] of [[403, 'delegation_not_authorized'], [409, 'version_conflict'], [409, 'idempotency_conflict']] as const) {
      const result = await handleTaskToolCall('create_task_delegation', args, personDeps({ code, error: code }, status));
      assert.equal(result?.status, 'error');
      assert.equal(result?.error?.http_status, status);
      assert.equal(result?.error?.code, code);
    }
  });

  it('reads independently through the exact Task/project path and preserves a missing delegation', async () => {
    const captured: CapturedRequest[] = [];
    const payload = { ...readback, delegation: null };
    const result = await handleTaskToolCall('read_task_delegation', { task_id: 'ct1.task', project_code: 'brainbase' }, personDeps(payload, 200, captured));
    assert.equal(result?.status, 'ok');
    assert.deepEqual(result?.delegation, payload);
    assert.equal(captured[0].method, 'GET');
    assert.equal(captured[0].url, 'https://tasks.test/api/companion/tasks/ct1.task/agent-delegation?project_code=brainbase');
  });

  it('rejects successful receipts for another Task/project and malformed lifecycle receipts', async () => {
    const cases = [
      ['create_task_delegation', { ...persisted, delegation: { ...persisted.delegation, task_id: 'ct1.other' } }],
      ['create_task_delegation', { ...persisted, delegation: { ...persisted.delegation, project_code: 'other' } }],
      ['create_task_delegation', { ...persisted, task_completion: 'completed' }],
      ['read_task_delegation', { ...readback, task_id: 'ct1.other' }],
      ['read_task_delegation', { ...readback, delegation: { ...persisted.delegation, project_code: 'other' } }],
      ['read_task_delegation', { ...readback, task_version: 0 }],
    ] as const;
    for (const [name, payload] of cases) {
      const input = name === 'create_task_delegation' ? args : { task_id: 'ct1.task', project_code: 'brainbase' };
      const result = await handleTaskToolCall(name, input, personDeps(payload));
      assert.equal(result?.error?.code, 'task_contract_error');
    }
  });
});

describe('create_task with an agent credential', () => {
  function agentDependencies(
    captured: CapturedRequest[],
    response?: Response,
    overrides: Record<string, unknown> = {},
  ) {
    return dependencies({
      token: 'bbsvc_service-token',
      getPersonToken: async () => 'bbsvc_agent-token',
      getAgentTaskToken: async () => 'bbsvc_agent-token',
      fetch: capturingFetch(captured, response),
      ...overrides,
    });
  }

  it('uses the agent Task boundary with the caller token and one project', async () => {
    const captured: CapturedRequest[] = [];
    const response = new Response(JSON.stringify({
      task: {
        id: 'ct1.agent', version: 1, status: 'pending', title: 'Agent task',
        project_codes: ['project_a'], created_at: '2026-10-20T00:00:00Z',
      },
      actor: { member_id: 'agent_worker', owner_person_id: 'per_owner', credential_id: 'credential_a' },
      operation_id: 'mcp:fixed-request-id',
    }), { status: 201, headers: { 'content-type': 'application/json' } });
    const result = await handleTaskToolCall('create_task', {
      title: 'Agent task',
      project_codes: [' project_a '],
      description: 'line one\nline two',
      priority: 'high',
      due_at: '2026-10-21T00:00:00Z',
      source_refs: [{ type: 'plan', id: 'p1' }],
    }, agentDependencies(captured, response));
    assert.equal(result?.status, 'ok');
    assert.equal(result?.task?.id, 'ct1.agent');
    assert.deepEqual(result?.actor, {
      member_id: 'agent_worker', owner_person_id: 'per_owner', credential_id: 'credential_a',
    });
    assert.equal(result?.operation_id, 'mcp:fixed-request-id');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, 'https://tasks.test/api/companion/agent-mcp/tasks');
    assert.equal(captured[0].headers.Authorization, 'Bearer bbsvc_agent-token');
    assert.deepEqual(captured[0].body, {
      operation_id: 'mcp:fixed-request-id',
      project_code: 'project_a',
      title: 'Agent task',
      description: 'line one\nline two',
      priority: 'high',
      due_at: '2026-10-21T00:00:00Z',
      source_refs: [{ type: 'plan', id: 'p1' }],
    });
  });

  it('agent create_task posts to /api/companion/agent-mcp/tasks on the API', async () => {
    const captured: CapturedRequest[] = [];
    const response = new Response(JSON.stringify({
      task: {
        id: 'ct1.agent', version: 1, status: 'pending', title: 'Agent task',
        project_codes: ['project_a'], created_at: '2026-10-21T00:00:00Z',
      },
      actor: { member_id: 'agent_worker', owner_person_id: 'per_owner', credential_id: 'credential_a' },
      operation_id: 'mcp:fixed-request-id',
    }), { status: 201, headers: { 'content-type': 'application/json' } });
    const result = await handleTaskToolCall(
      'create_task',
      { title: 'Agent task', project_codes: ['project_a'] },
      agentDependencies(captured, response),
    );
    assert.equal(result?.status, 'ok');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, 'https://tasks.test/api/companion/agent-mcp/tasks');
    assert.equal(captured[0].method, 'POST');
    assert.equal(captured[0].headers.Authorization, 'Bearer bbsvc_agent-token');
  });

  it('forwards execution_mode on the agent create path and rejects invalid values', async () => {
    const captured: CapturedRequest[] = [];
    const response = new Response(JSON.stringify({
      task: { id: 'ct1.agent', version: 1, status: 'pending', title: 'Agent record' },
      actor: { member_id: 'agent_worker', owner_person_id: 'per_owner', credential_id: 'credential_a' },
      operation_id: 'mcp:fixed-request-id',
    }), { status: 201, headers: { 'content-type': 'application/json' } });
    const result = await handleTaskToolCall(
      'create_task',
      { title: 'Agent record', project_codes: ['project_a'], execution_mode: 'record_only' },
      agentDependencies(captured, response),
    );
    assert.equal(result?.status, 'ok');
    assert.equal(captured[0].body.execution_mode, 'record_only');
    let called = false;
    const invalid = await handleTaskToolCall(
      'create_task',
      { title: 'Bad mode', project_codes: ['project_a'], execution_mode: 'invalid' },
      agentDependencies([], undefined, { fetch: async () => { called = true; return new Response('{}'); } }),
    );
    assert.equal(invalid?.error?.code, 'task_input_invalid');
    assert.equal(called, false);
  });

  it('does not follow redirects with the agent bearer', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const thatFetch = async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(null, { status: 302, headers: { location: 'https://evil.test/' } });
    };
    const result = await handleTaskToolCall(
      'create_task',
      { title: 'Agent task', project_codes: ['project_a'] },
      agentDependencies([], undefined, { fetch: thatFetch }),
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init?.redirect, 'manual');
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.http_status, 302);
  });

  it('refuses multiple or absent projects and forbidden fields before calling the API', async () => {
    const cases = [
      { title: 'x', project_codes: ['a', 'b'] },
      { title: 'x', project_codes: [] },
      { title: 'x', project_codes: ['a'], requester_person_id: 'per_requester', unknown: true },
      { title: 'x', project_codes: ['a'], assignee_person_id: 'per_other' },
      { title: 'x', project_codes: ['a'], completion_contract: { goal: 'g', criteria: [{ id: 'c', condition: 'd' }] } },
      { title: 'x', project_codes: ['a'], purpose_label: 'purpose' },
      { title: 'x', project_codes: ['a'], status: 'completed' },
    ];
    for (const args of cases) {
      let called = false;
      const result = await handleTaskToolCall('create_task', args, dependencies({
        getPersonToken: async () => 'bbsvc_agent-token',
        getAgentTaskToken: async () => 'bbsvc_agent-token',
        fetch: async () => { called = true; return new Response('{}'); },
      }));
      assert.equal(result?.status, 'error');
      assert.equal(result?.error?.code, 'task_input_invalid');
      assert.equal(called, false);
    }
  });

  it('fails closed when the agent token is unavailable instead of using the person token', async () => {
    let called = false;
    const result = await handleTaskToolCall('create_task', { title: 'x', project_codes: ['a'] }, dependencies({
      getPersonToken: async () => 'bbsvc_agent-token',
      getAgentTaskToken: async () => { throw new Error('agent request token is unavailable'); },
      fetch: async () => { called = true; return new Response('{}'); },
    }));
    assert.equal(result?.status, 'unavailable');
    assert.equal(result?.error?.code, 'task_auth_unavailable');
    assert.equal(called, false);
  });

  it('maps the agent boundary error code', async () => {
    const result = await handleTaskToolCall('create_task', { title: 'x', project_codes: ['a'] }, agentDependencies(
      [],
      new Response(JSON.stringify({ error: 'agent_scope_denied' }), {
        status: 403, headers: { 'content-type': 'application/json' },
      }),
    ));
    assert.equal(result?.status, 'error');
    assert.equal(result?.error?.code, 'agent_scope_denied');
    assert.equal(result?.error?.http_status, 403);
  });

  it('keeps the companion path for non-agent callers', async () => {
    const captured: CapturedRequest[] = [];
    await handleTaskToolCall('create_task', { title: 'Human task', project_codes: ['a'] }, dependencies({
      getPersonToken: async () => 'bbsvc_person-token',
      getAgentTaskToken: async () => null,
      fetch: capturingFetch(captured),
    }));
    assert.equal(captured[0].url, 'https://tasks.test/api/companion/tasks');
    assert.equal(captured[0].headers.Authorization, 'Bearer bbsvc_person-token');
    assert.deepEqual(captured[0].body, { title: 'Human task', project_codes: ['a'] });
  });

  it('get_task uses the agent boundary and agent token for reads', async () => {
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall('get_task', { task_id: 'ct1.task' }, dependencies({
      getPersonToken: async () => 'must-not-be-used',
      getAgentTaskToken: async () => 'bbsvc_agent-token',
      fetch: async (input: string | URL | Request, init?: RequestInit) => {
        captured.push({
          url: String(input),
          method: init?.method,
          headers: (init?.headers || {}) as Record<string, string>,
          body: {},
        });
        return new Response(JSON.stringify({ id: 'ct1.task' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      },
    }));
    assert.equal(result?.status, 'ok', JSON.stringify(result));
    assert.equal(captured[0].url, 'https://tasks.test/api/companion/agent-mcp/tasks/ct1.task');
    assert.equal(captured[0].headers.Authorization, 'Bearer bbsvc_agent-token');
  });
});

describe('agent Task queue tools', () => {
  const agentToken = 'agent-token-fake';
  const serviceToken = 'bbsvc_service-token-fake';
  const personToken = 'person-token-fake';

  function queueCapturingFetch(captured: CapturedRequest[], response?: Response) {
    return async (input: string | URL | Request, init?: RequestInit) => {
      captured.push({
        url: String(input),
        method: init?.method,
        headers: (init?.headers || {}) as Record<string, string>,
        body: init?.body === undefined ? {} : JSON.parse(String(init.body)) as Record<string, unknown>,
      });
      return response ?? new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    };
  }

  function queueDependencies(
    captured: CapturedRequest[],
    response?: Response,
    overrides: Record<string, unknown> = {},
  ) {
    return dependencies({
      token: serviceToken,
      getPersonToken: async () => personToken,
      getAgentTaskToken: async () => agentToken,
      fetch: queueCapturingFetch(captured, response),
      ...overrides,
    });
  }

  const queueCases: Array<[string, Record<string, unknown>, string]> = [
    ['list_my_tasks', { statuses: ['pending'], limit: 5, cursor: 'cur_1' }, '/api/companion/agent-mcp/queue/tasks'],
    ['claim_next', { idempotency_key: 'claim-key-1' }, '/api/companion/agent-mcp/queue/claims'],
    ['claim_task', { task_id: 'ct1.task/1', idempotency_key: 'claim-task-key-1' }, '/api/companion/agent-mcp/queue/tasks/ct1.task%2F1/claims'],
    ['renew_claim', { task_id: 'ct1.task/1' }, '/api/companion/agent-mcp/queue/tasks/ct1.task%2F1/renewals'],
    ['update_status', { task_id: 'ct1.task/1', expected_version: 2, to_status: 'started' }, '/api/companion/agent-mcp/queue/tasks/ct1.task%2F1/status'],
    ['attach_evidence', {
      task_id: 'ct1.task/1', expected_version: 2, kind: 'ci', ref: { run: '123' },
    }, '/api/companion/agent-mcp/queue/tasks/ct1.task%2F1/evidence'],
  ];

  it('queue tools use the agent boundary and never the shared token', async () => {
    for (const [name, args, path] of queueCases) {
      const captured: CapturedRequest[] = [];
      const result = await handleTaskToolCall(name, args, queueDependencies(captured));
      assert.equal(result?.status, 'ok', `${name}: ${JSON.stringify(result)}`);
      assert.equal(captured.length, 1);
      const url = new URL(captured[0].url);
      assert.equal(url.pathname, path);
      assert.equal(captured[0].headers.Authorization, `Bearer ${agentToken}`);
      assert.notEqual(captured[0].headers.Authorization, `Bearer ${serviceToken}`);
      assert.notEqual(captured[0].headers.Authorization, `Bearer ${personToken}`);
    }
  });

  it('queue tools without an agent credential are task_auth_unavailable', async () => {
    const credentialCases: Array<Record<string, unknown>> = [
      { getAgentTaskToken: undefined },
      { getAgentTaskToken: async () => '   ' },
      { getAgentTaskToken: async () => { throw new Error('agent token refresh failed'); } },
    ];
    for (const [name, args] of queueCases) {
      for (const credential of credentialCases) {
        let called = false;
        const result = await handleTaskToolCall(name, args, dependencies({
          token: serviceToken,
          getPersonToken: async () => personToken,
          fetch: async () => { called = true; return new Response('{}'); },
          ...credential,
        }));
        assert.equal(result?.status, 'unavailable');
        assert.equal(result?.error?.code, 'task_auth_unavailable');
        assert.equal(called, false);
      }
    }
  });

  it('queue tool input errors are task_input_invalid', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['list_my_tasks', { statuses: ['done'] }],
      ['list_my_tasks', { limit: 51 }],
      ['list_my_tasks', { unexpected: true }],
      ['claim_next', { idempotency_key: 'api:claim' }],
      ['claim_next', { idempotency_key: 'workflow:claim' }],
      ['claim_task', {}],
      ['claim_task', { task_id: '' }],
      ['claim_task', { task_id: 'ct1.task', include_waiting: 'yes' }],
      ['claim_task', { task_id: 'ct1.task', include_hold: 1 }],
      ['claim_task', { task_id: 'ct1.task', unexpected: true }],
      ['claim_task', { task_id: 'ct1.task', idempotency_key: 'api:claim' }],
      ['claim_task', { task_id: 'ct1.task', idempotency_key: 'workflow:claim' }],
      ['renew_claim', {}],
      ['renew_claim', { task_id: 'ct1.task', idempotency_key: 'api:renew' }],
      ['update_status', { task_id: 'ct1.task', expected_version: 0, to_status: 'started' }],
      ['update_status', { task_id: 'ct1.task', expected_version: 2, to_status: 'done', waiting_on: 'ci' }],
      ['update_status', { task_id: 'ct1.task', expected_version: 2, to_status: 'blocked' }],
      ['update_status', { task_id: 'ct1.task', expected_version: 2, to_status: 'started', idempotency_key: 'workflow:update' }],
      ['attach_evidence', { task_id: 'ct1.task', expected_version: 2, kind: 'ci', ref: [] }],
      ['attach_evidence', { task_id: 'ct1.task', expected_version: 2, kind: 'other', ref: {} }],
      ['attach_evidence', { task_id: 'ct1.task', expected_version: 2, ref: {} }],
    ];
    for (const [name, args] of cases) {
      let called = false;
      const result = await handleTaskToolCall(name, args, queueDependencies([], undefined, {
        fetch: async () => { called = true; return new Response('{}'); },
      }));
      assert.equal(result?.status, 'error', `${name}: ${JSON.stringify(result)}`);
      assert.equal(result?.error?.code, 'task_input_invalid');
      assert.equal(called, false);
    }
  });

  it('queue tool HTTP 500 and above is task_api_unavailable with the server code in details', async () => {
    for (const status of [500, 503]) {
      const body = { code: 'task_store_unavailable', message: 'queue store unavailable' };
      const result = await handleTaskToolCall('claim_next', {}, queueDependencies(
        [],
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
      ));
      assert.equal(result?.status, 'unavailable');
      assert.equal(result?.error?.code, 'task_api_unavailable');
      assert.equal(result?.error?.http_status, status);
      assert.deepEqual(result?.error?.details, { server_code: 'task_store_unavailable', body });
    }
  });

  it('queue tool refusals keep the server code', async () => {
    for (const [status, code] of [
      [409, 'budget_unconfigured'],
      [409, 'budget_cap_reached'],
      [409, 'parallel_limit_reached'],
      [403, 'agent_scope_denied'],
    ] as const) {
      const body = { code, message: 'queue refused' };
      const result = await handleTaskToolCall('claim_next', {}, queueDependencies(
        [],
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
      ));
      assert.equal(result?.status, 'error');
      assert.equal(result?.error?.code, code);
      assert.equal(result?.error?.http_status, status);
      assert.deepEqual(result?.error?.details, body);
    }
  });

  it('claim_next sends the idempotency key as operation_id', async () => {
    const captured: CapturedRequest[] = [];
    const claimed = {
      status: 'claimed',
      task: { id: 'ct1.task', version: 1, status: 'pending' },
      claimed_until: '2026-10-20T00:10:00Z',
      replayed: false,
      renew_interval_minutes: 5,
    };
    const result = await handleTaskToolCall('claim_next', { idempotency_key: 'claim-operation-fake' }, queueDependencies(
      captured,
      new Response(JSON.stringify(claimed), { status: 200, headers: { 'content-type': 'application/json' } }),
    ));
    assert.equal(result?.status, 'ok');
    assert.equal(result?.queue?.status, 'claimed');
    assert.deepEqual(result?.queue, claimed);
    assert.equal(captured[0].headers['Idempotency-Key'], 'claim-operation-fake');
    assert.deepEqual(captured[0].body, { operation_id: 'claim-operation-fake' });
    assert.equal(Object.hasOwn(captured[0].body, 'idempotency_key'), false);

    const emptyCaptured: CapturedRequest[] = [];
    const empty = await handleTaskToolCall('claim_next', {}, queueDependencies(
      emptyCaptured,
      new Response(JSON.stringify({ status: 'no_claimable_task' }), {
        status: 200, headers: { 'content-type': 'application/json' },
      }),
    ));
    assert.equal(empty?.status, 'ok');
    assert.equal(empty?.queue?.status, 'no_claimable_task');
    assert.equal(emptyCaptured[0].headers['Idempotency-Key'], 'mcp:fixed-request-id');
    assert.deepEqual(emptyCaptured[0].body, { operation_id: 'mcp:fixed-request-id' });
  });

  it('claim_task posts operation_id and only the given include flags to the claim-by-id route', async () => {
    const claimed = {
      status: 'claimed',
      task: { id: 'ct1.task/1', version: 1, status: 'pending' },
      claimed_until: '2026-10-20T00:10:00Z',
      replayed: false,
      renew_interval_minutes: 5,
    };
    const captured: CapturedRequest[] = [];
    const result = await handleTaskToolCall('claim_task', {
      task_id: 'ct1.task/1', idempotency_key: 'claim-task-op',
    }, queueDependencies(captured, new Response(JSON.stringify(claimed), { status: 200 })));
    assert.equal(result?.status, 'ok');
    assert.deepEqual(result?.queue, claimed);
    assert.equal(new URL(captured[0].url).pathname, '/api/companion/agent-mcp/queue/tasks/ct1.task%2F1/claims');
    assert.equal(captured[0].method, 'POST');
    assert.equal(captured[0].headers['Idempotency-Key'], 'claim-task-op');
    assert.deepEqual(captured[0].body, { operation_id: 'claim-task-op' });

    const flaggedCaptured: CapturedRequest[] = [];
    const flagged = await handleTaskToolCall('claim_task', {
      task_id: 'ct1.task/1', include_waiting: false, include_hold: true,
    }, queueDependencies(flaggedCaptured, new Response(JSON.stringify(claimed), { status: 200 })));
    assert.equal(flagged?.status, 'ok');
    assert.deepEqual(flagged?.queue, claimed);
    assert.equal(new URL(flaggedCaptured[0].url).pathname, '/api/companion/agent-mcp/queue/tasks/ct1.task%2F1/claims');
    assert.equal(flaggedCaptured[0].headers['Idempotency-Key'], 'mcp:fixed-request-id');
    assert.deepEqual(flaggedCaptured[0].body, {
      operation_id: 'mcp:fixed-request-id', include_waiting: false, include_hold: true,
    });
  });

  it('claim_task refusals keep the server code', async () => {
    for (const [status, code] of [
      [409, 'already_claimed'],
      [409, 'not_claimable'],
      [409, 'parallel_limit_reached'],
      [409, 'budget_cap_reached'],
      [409, 'budget_unconfigured'],
      [403, 'claim_not_held'],
      [403, 'agent_scope_denied'],
      [400, 'task_queue_input_invalid'],
    ] as const) {
      const body = { code, message: 'claim refused' };
      const result = await handleTaskToolCall('claim_task', { task_id: 'ct1.task' }, queueDependencies(
        [], new Response(JSON.stringify(body), { status }),
      ));
      assert.equal(result?.status, 'error');
      assert.equal(result?.error?.code, code);
      assert.equal(result?.error?.http_status, status);
      assert.deepEqual(result?.error?.details, body);
    }
    const body = { code: 'task_store_unavailable', message: 'queue store unavailable' };
    const unavailable = await handleTaskToolCall('claim_task', { task_id: 'ct1.task' }, queueDependencies(
      [], new Response(JSON.stringify(body), { status: 503 }),
    ));
    assert.equal(unavailable?.status, 'unavailable');
    assert.equal(unavailable?.error?.code, 'task_api_unavailable');
    assert.equal(unavailable?.error?.http_status, 503);
    assert.deepEqual(unavailable?.error?.details, { server_code: body.code, body });
  });

  it('claim_task is listed only when the credential has claim_next', () => {
    assert.equal(agentQueueToolVisible('claim_task', ['claim_next']), true);
    assert.equal(agentQueueToolVisible('claim_task', ['claim_task']), false);
    assert.equal(agentQueueToolVisible('claim_task', ['list_my_tasks', 'update_status']), false);
    assert.equal(agentQueueToolVisible('claim_next', ['claim_next']), true);
    assert.equal(agentQueueToolVisible('renew_claim', ['claim_next']), false);
  });

  it('update_status maps blocked and requires waiting_on', async () => {
    const captured: CapturedRequest[] = [];
    const body = { task: { id: 'ct1.task/1', version: 4, status: 'blocked' } };
    const result = await handleTaskToolCall('update_status', {
      task_id: 'ct1.task/1', expected_version: 3, to_status: 'blocked', waiting_on: 'CI pipeline',
      idempotency_key: 'status-blocked-1',
    }, queueDependencies(
      captured,
      new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }),
    ));
    assert.equal(result?.status, 'ok');
    assert.deepEqual(result?.queue, body);
    assert.equal(new URL(captured[0].url).pathname, '/api/companion/agent-mcp/queue/tasks/ct1.task%2F1/status');
    assert.deepEqual(captured[0].body, {
      expected_version: 3, to_status: 'blocked', waiting_on: 'CI pipeline',
    });
    assert.equal(captured[0].headers['Idempotency-Key'], 'status-blocked-1');

    let called = false;
    const missing = await handleTaskToolCall('update_status', {
      task_id: 'ct1.task', expected_version: 3, to_status: 'blocked',
    }, queueDependencies([], undefined, {
      fetch: async () => { called = true; return new Response('{}'); },
    }));
    assert.equal(missing?.status, 'error');
    assert.equal(missing?.error?.code, 'task_input_invalid');
    assert.equal(called, false);
  });

  it('record_approval uses the person path and is denied for agent credentials', async () => {
    const captured: CapturedRequest[] = [];
    const approval = {
      approval_id: 'apr_fake', task_id: 'ct1.task/1', recorded_by: 'per_ceo',
      recorded_at: '2026-10-20T00:00:00Z', replayed: false,
    };
    const args = {
      task_id: 'ct1.task/1', id: 'gate:deploy', decision: 'approved',
      intent: 'ship it', what: 'deploy the service', conditions: 'none', source: 'chat:thread-1',
    };
    const result = await handleTaskToolCall('record_approval', args, dependencies({
      token: serviceToken,
      getPersonToken: async () => personToken,
      fetch: queueCapturingFetch(captured, new Response(JSON.stringify(approval), {
        status: 201, headers: { 'content-type': 'application/json' },
      })),
    }));
    assert.equal(result?.status, 'ok');
    assert.deepEqual(result?.approval, approval);
    assert.equal(new URL(captured[0].url).pathname, '/api/companion/tasks/ct1.task%2F1/human-approvals');
    assert.equal(captured[0].method, 'POST');
    assert.equal(captured[0].headers.Authorization, `Bearer ${personToken}`);
    assert.equal(captured[0].headers['Idempotency-Key'], 'mcp:fixed-request-id');
    assert.deepEqual(captured[0].body, {
      id: 'gate:deploy', decision: 'approved', intent: 'ship it',
      what: 'deploy the service', conditions: 'none', source: 'chat:thread-1',
    });
    assert.equal(Object.hasOwn(captured[0].body, 'task_id'), false);
    assert.equal(Object.hasOwn(captured[0].body, 'idempotency_key'), false);

    let called = false;
    const denied = await handleTaskToolCall('record_approval', args, dependencies({
      token: serviceToken,
      getPersonToken: async () => personToken,
      getAgentTaskToken: async () => agentToken,
      fetch: async () => { called = true; return new Response('{}'); },
    }));
    assert.equal(denied?.status, 'error');
    assert.equal(denied?.error?.code, 'agent_tool_denied');
    assert.equal(denied?.error?.message, 'record_approval requires a CEO person session');
    assert.equal(called, false);

    for (const delta of [
      { id: 'not-a-gate' }, { decision: 'rejected' }, { source: 'email:thread-1' },
    ]) {
      const invalid = await handleTaskToolCall('record_approval', { ...args, ...delta }, dependencies({
        getPersonToken: async () => personToken,
        fetch: async () => { called = true; return new Response('{}'); },
      }));
      assert.equal(invalid?.error?.code, 'task_input_invalid');
      assert.equal(called, false);
    }
  });

  it('create_task sends assignee on both paths', async () => {
    const agentCaptured: CapturedRequest[] = [];
    const agentResponse = new Response(JSON.stringify({
      task: { id: 'ct1.agent', version: 1, status: 'pending', title: 'Agent task' },
      actor: { member_id: 'agent_worker', owner_person_id: 'per_owner', credential_id: 'credential_fake' },
      operation_id: 'mcp:fixed-request-id',
    }), { status: 201, headers: { 'content-type': 'application/json' } });
    const agentResult = await handleTaskToolCall('create_task', {
      title: 'Agent task', project_codes: ['project_a'], assignee: 'agent_worker',
    }, dependencies({
      token: serviceToken,
      getAgentTaskToken: async () => agentToken,
      fetch: queueCapturingFetch(agentCaptured, agentResponse),
    }));
    assert.equal(agentResult?.status, 'ok');
    assert.equal(agentCaptured[0].url, 'https://tasks.test/api/companion/agent-mcp/tasks');
    assert.equal(agentCaptured[0].body.assignee, 'agent_worker');
    assert.equal(Object.hasOwn(agentCaptured[0].body, 'assignee_person_id'), false);

    const humanCaptured: CapturedRequest[] = [];
    const humanResult = await handleTaskToolCall('create_task', {
      title: 'Human task', assignee: 'per_ceo',
    }, dependencies({
      token: serviceToken,
      getPersonToken: async () => personToken,
      fetch: queueCapturingFetch(humanCaptured, new Response(JSON.stringify({
        id: 'ct1.human', version: 1, status: 'pending', title: 'Human task',
      }), { status: 201, headers: { 'content-type': 'application/json' } })),
    }));
    assert.equal(humanResult?.status, 'ok');
    assert.equal(humanCaptured[0].url, 'https://tasks.test/api/companion/tasks');
    assert.equal(humanCaptured[0].body.assignee_person_id, 'per_ceo');
    assert.equal(Object.hasOwn(humanCaptured[0].body, 'assignee'), false);

    for (const [getAgentTaskToken, assignee] of [
      [async () => agentToken, 'a'.repeat(201)],
      [undefined, 'a'.repeat(201)],
      [async () => agentToken, ''],
      [undefined, ''],
    ] as const) {
      let called = false;
      const invalid = await handleTaskToolCall('create_task', {
        title: 'Task', project_codes: ['project_a'], assignee,
      }, dependencies({
        getPersonToken: async () => personToken,
        getAgentTaskToken,
        fetch: async () => { called = true; return new Response('{}'); },
      }));
      assert.equal(invalid?.error?.code, 'task_input_invalid');
      assert.equal(called, false);
    }
  });

  it('every new tool is in TASK_TOOL_NAMES', async () => {
    assert.deepEqual(
      [...AGENT_QUEUE_TOOL_NAMES].sort(),
      ['attach_evidence', 'claim_next', 'claim_task', 'list_my_tasks', 'renew_claim', 'update_status'],
    );
    assert.deepEqual(agentQueueTools.map((tool) => tool.name).sort(), [...AGENT_QUEUE_TOOL_NAMES].sort());
    const calls: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ['list_my_tasks', {}, {}],
      ['claim_next', {}, {}],
      ['claim_task', { task_id: 'ct1.task' }, {}],
      ['renew_claim', { task_id: 'ct1.task' }, {}],
      ['update_status', { task_id: 'ct1.task', expected_version: 1, to_status: 'started' }, {}],
      ['attach_evidence', { task_id: 'ct1.task', expected_version: 1, kind: 'ci', ref: { run: '1' } }, {}],
      ['record_approval', {
        task_id: 'ct1.task', id: 'gate:deploy', decision: 'approved', source: 'chat:thread-1',
      }, { getPersonToken: async () => personToken, getAgentTaskToken: undefined }],
    ];
    for (const [name, args, overrides] of calls) {
      const captured: CapturedRequest[] = [];
      const result = await handleTaskToolCall(name, args, queueDependencies(captured, undefined, overrides));
      assert.notEqual(result, null, `missing from TASK_TOOL_NAMES: ${name}`);
      assert.equal(result?.status, 'ok', `${name}: ${JSON.stringify(result)}`);
    }
  });
});

afterEach(() => { vi.restoreAllMocks(); delete process.env.MCP_OAUTH_REGISTRATION_PATH; });
// Story: registration tools return only the canonical registration response.
// Spec: allowlist canonical fields, exclude secret extras, validate fields, and preserve grant expiry.
test('one-door: registration allowlists body fields, preserves delegation token, fixed GET route and errors', async () => {
  const payload = { status: 'grant_issued', principalKind: 'agent', organizationId: 'org_fixture', memberId: 'agent_fixture', personId: null, ownerPersonId: 'per_fixture', subject: null, scopes: ['graph.read'], expiresAt: '2026-12-01T00:00:00.000Z', requestId: null, registrationStatus: 'unknown', workspaceConnectionId: null, externalSubjectId: null };
  const extras = { custom: 17, token: 'fixture-extra-token', accessToken: 'fixture-extra-access-token', delegationToken: 'fixture-extra-delegation-token', secret: 'fixture-extra-secret' };
  const calls: { url: string; init: RequestInit }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: URL, init: RequestInit) => {
    calls.push({ url: String(url), init }); return Response.json({ ...payload, ...extras });
  });
  for (const operation of ['whoami', 'status']) {
    const result = await callMcpOAuthRegistrationTool(`brainbase_registration_${operation}`, 'fixture-owner-delegation', 'https://org.invalid');
    assert.deepEqual(result, payload);
    const output = JSON.stringify(result);
    for (const [key, value] of Object.entries(extras)) {
      assert.equal(Object.hasOwn(result as object, key), false);
      if (typeof value === 'string') assert.equal(output.includes(value), false);
    }
    const last = calls.at(-1)!;
    assert.equal(last.url, 'https://org.invalid/api/auth/mcp/registration');
    assert.equal(last.init.method, 'GET');
    assert.equal(new Headers(last.init.headers).get('Authorization'), 'Bearer fixture-owner-delegation');
    assert.equal(last.init.redirect, 'error');
  }
  for (const override of ['/custom/status', '/api/auth/verify', 'https://other.invalid/status']) {
    process.env.MCP_OAUTH_REGISTRATION_PATH = override;
    await callMcpOAuthRegistrationTool('brainbase_registration_status', 'fixture', 'https://org.invalid');
    assert.equal(calls.at(-1)!.url, 'https://org.invalid/api/auth/mcp/registration');
  }
  delete process.env.MCP_OAUTH_REGISTRATION_PATH;
  for (const key of Object.keys(payload)) {
    const incomplete = { ...payload } as Record<string, unknown>;
    delete incomplete[key];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(incomplete));
    await assert.rejects(callMcpOAuthRegistrationTool('brainbase_registration_status', 'fixture', 'https://org.invalid'), /registration_api_error/);
  }
  for (const invalid of [null, [], { valid: true }, { ...payload, scopes: [7] }, { ...payload, expiresAt: 'invalid' }, { ...payload, principalKind: 'other' }]) {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(invalid));
    await assert.rejects(callMcpOAuthRegistrationTool('brainbase_registration_whoami', 'fixture', 'https://org.invalid'), /registration_api_error/);
  }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('not JSON'));
  await assert.rejects(callMcpOAuthRegistrationTool('brainbase_registration_status', 'fixture', 'https://org.invalid'), /registration_api_error/);
  const nullable = { ...payload, scopes: null, expiresAt: null };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(nullable));
  assert.deepEqual(await callMcpOAuthRegistrationTool('brainbase_registration_status', 'fixture', 'https://org.invalid'), nullable);
  for (const tool of mcpOAuthRegistrationTools) assert.match(tool.description!, /expiresAt.*接続（grant）の期限/);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}, { status: 503 }));
  await assert.rejects(callMcpOAuthRegistrationTool('brainbase_registration_status', 'fixture', 'https://org.invalid'), /503/);
});


test('one-door: all seven Canonical Task tools forward the agent OAuth token without service fallback', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  for (const [name, args, path] of [
    ['list_my_tasks', {}, '/api/companion/agent-mcp/queue/tasks'],
    ['claim_next', { idempotency_key: 'fixture-claim' }, '/api/companion/agent-mcp/queue/claims'],
    ['renew_claim', { task_id: 'ct1.fixture', idempotency_key: 'fixture-renew' }, '/api/companion/agent-mcp/queue/tasks/ct1.fixture/renewals'],
    ['attach_evidence', { task_id: 'ct1.fixture', expected_version: 1, kind: 'ci', ref: { run: 'fixture' }, idempotency_key: 'fixture-evidence' }, '/api/companion/agent-mcp/queue/tasks/ct1.fixture/evidence'],
    ['get_task', { task_id: 'ct1.fixture' }, '/api/companion/agent-mcp/tasks/ct1.fixture'],
    ['create_task', { title: 'fixture', project_codes: ['fixture'], idempotency_key: 'one-door-fixture' }, '/api/companion/agent-mcp/tasks'],
    ['update_status', { task_id: 'ct1.fixture', expected_version: 1, to_status: 'started', idempotency_key: 'one-door-status' }, '/api/companion/agent-mcp/queue/tasks/ct1.fixture/status'],
  ] as const) {
    const result = await handleTaskToolCall(name, args, {
      apiUrl: 'https://org.invalid', token: 'must-not-be-used',
      getPersonToken: async () => 'fixture-oauth', getAgentTaskToken: async () => 'fixture-oauth',
      fetch: async (url, init) => {
        calls.push({ url: String(url), init: init! });
        return Response.json(name === 'create_task' ? { task: { id: 'ct1.fixture' } } : { id: 'ct1.fixture', items: [] });
      },
    });
    assert.equal(result?.status, 'ok', JSON.stringify(result));
    const last = calls.at(-1)!;
    assert.equal(last.url, 'https://org.invalid' + path);
    assert.equal(new Headers(last.init.headers).get('Authorization'), 'Bearer fixture-oauth');
  }
});

test('one-door: update_status preserves a missing-claim rejection without a claimless transition fallback', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const result = await handleTaskToolCall('update_status', {
    task_id: 'ct1.fixture', expected_version: 1, to_status: 'started',
    idempotency_key: 'missing-claim-status',
  }, {
    apiUrl: 'https://org.invalid', token: 'must-not-be-used',
    getPersonToken: async () => { throw new Error('no person fallback'); },
    getAgentTaskToken: async () => 'fixture-oauth',
    fetch: async (url, init) => {
      calls.push({ url: String(url), init: init! });
      return Response.json({ code: 'claim_required', message: 'Active claim required' }, { status: 409 });
    },
  });
  assert.equal(result?.status, 'error');
  assert.equal(result?.error?.code, 'claim_required');
  assert.equal(result?.error?.http_status, 409);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://org.invalid/api/companion/agent-mcp/queue/tasks/ct1.fixture/status');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(new Headers(calls[0].init.headers).get('Authorization'), 'Bearer fixture-oauth');
});
