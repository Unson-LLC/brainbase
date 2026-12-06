import { describe, expect, it } from 'vitest';
import {
  LIST_TASKS_TOOL_NAME,
  TaskListArgumentError,
  listTasksRequest,
  listTasksTool,
  readListTasksResponse,
} from '../src/canonical-task-list-tools.js';
import { validateMcpToolSchemaPortability } from '../src/mcp-tool-schema-portability.js';

const params = (path: string) => Object.fromEntries(new URL(path, 'http://host.test').searchParams);

describe('list_tasks contract', () => {
  it('publishes one read-only list_tasks tool with a boolean include_archived', () => {
    expect(listTasksTool.name).toBe(LIST_TASKS_TOOL_NAME);
    expect(listTasksTool.inputSchema.properties).toMatchObject({ include_archived: { type: 'boolean' } });
    expect(listTasksTool.annotations).toEqual({ readOnlyHint: true });
    // Same text the brainbase-unson host lists today, plus the archive sentence, so callers see one list_tasks.
    expect(listTasksTool.description).toBe(
      'List Canonical Tasks page by page (at most 50 per page, 20 when query is set). Follow nextCursor until it is null; '
      + 'totalCount and countStatus report whether the total is exact. Passing query switches to full-text search. '
      + 'Archived Tasks are left out unless include_archived is true; keep the same value while following nextCursor.',
    );
    expect(Object.keys(listTasksTool.inputSchema.properties ?? {})).toEqual([
      'query', 'statuses', 'priorities', 'project_codes', 'assignee_person_id', 'due_after', 'due_before', 'limit', 'cursor', 'include_archived',
    ]);
    expect(listTasksTool.inputSchema).not.toHaveProperty('additionalProperties');
    expect(validateMcpToolSchemaPortability(listTasksTool)).toEqual([]);
  });

  it('keeps the existing list and search requests when include_archived is omitted or false', () => {
    expect(listTasksRequest({})).toEqual({ method: 'GET', path: '/api/companion/tasks' });
    expect(listTasksRequest({ project_codes: ['brainbase'], include_archived: false }).path)
      .toBe('/api/companion/tasks?projectCodes=brainbase');
    expect(listTasksRequest({ query: ' 請求書 ', include_archived: null }).path)
      .toBe(`/api/companion/tasks/search?q=${encodeURIComponent('請求書')}`);
    expect(params(listTasksRequest({
      statuses: ['pending', 'waiting'], priorities: ['high'], assignee_person_id: 'per_1',
      due_after: '2026-11-01T00:00:00Z', due_before: '2026-12-01T00:00:00Z', cursor: 'cur_1', limit: 50,
    }).path)).toEqual({
      statuses: 'pending,waiting', priorities: 'high', assigneePersonId: 'per_1',
      dueAfter: '2026-11-01T00:00:00Z', dueBefore: '2026-12-01T00:00:00Z', cursor: 'cur_1', limit: '50',
    });
  });

  it('forwards exactly one include_archived=true on list, paging and search only when it is true', () => {
    const page = listTasksRequest({ project_codes: ['brainbase'], statuses: ['pending'], limit: 1, cursor: 'cur_1', include_archived: true });
    const url = new URL(page.path, 'http://host.test');
    expect(url.pathname).toBe('/api/companion/tasks');
    expect(params(page.path)).toEqual({ statuses: 'pending', projectCodes: 'brainbase', cursor: 'cur_1', limit: '1', include_archived: 'true' });
    expect(url.searchParams.getAll('include_archived')).toEqual(['true']);
    expect(url.searchParams.has('includeArchived')).toBe(false);
    const search = listTasksRequest({ query: '請求書', include_archived: true });
    expect(new URL(search.path, 'http://host.test').pathname).toBe('/api/companion/tasks/search');
    expect(params(search.path)).toEqual({ q: '請求書', include_archived: 'true' });
  });

  it.each([
    [null], [[]], [{ include_archived: 'true' }], [{ include_archived: 1 }], [{ limit: 0 }], [{ limit: 51 }],
    [{ query: 'x', limit: 21 }], [{ limit: 1.5 }], [{ statuses: 'pending' }], [{ project_codes: [''] }], [{ cursor: ' ' }],
  ])('refuses %j before any request', (args) => {
    expect(() => listTasksRequest(args)).toThrow(TaskListArgumentError);
  });

  it('passes a Task page through unchanged, archived rows included, and rejects a non-page', () => {
    const page = {
      items: [{ id: 'ct1.a', archived_at: '2026-11-01T00:00:00.000Z', archive_reason: 'dormant' }],
      totalCount: 1, countStatus: 'exact', nextCursor: null,
    };
    expect(readListTasksResponse(page)).toEqual({ status: 'ok', page });
    for (const bad of [null, [], 'items']) {
      expect(readListTasksResponse(bad)).toEqual({
        status: 'error', error: { code: 'task_contract_error', message: 'Expected a Canonical Task object response' },
      });
    }
    for (const bad of [{ items: 'x' }, { tasks: [] }]) {
      expect(readListTasksResponse(bad)).toEqual({
        status: 'error', error: { code: 'task_contract_error', message: 'Expected a Canonical Task page response' },
      });
    }
  });
});
