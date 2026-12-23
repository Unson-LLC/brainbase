import { describe, expect, it } from 'vitest';
import {
  LIST_TASKS_MAX_LIMIT,
  LIST_TASKS_TOOL_NAME,
  SEARCH_TASKS_MAX_LIMIT,
  TaskListArgumentError,
  listTasksRequest,
  listTasksTool,
  readListTasksResponse,
} from '../src/canonical-task-list-tools.js';

const params = (path: string) => Object.fromEntries(new URL(path, 'http://host.test').searchParams);

function captureArgumentError(run: () => unknown): TaskListArgumentError {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(TaskListArgumentError);
  expect(caught).toBeInstanceOf(Error);
  return caught as TaskListArgumentError;
}

describe('list_tasks boundary contract', () => {
  it('publishes the kernel page limits as constants and in the tool schema', () => {
    expect(LIST_TASKS_TOOL_NAME).toBe('list_tasks');
    expect(LIST_TASKS_MAX_LIMIT).toBe(50);
    expect(SEARCH_TASKS_MAX_LIMIT).toBe(20);
    expect(listTasksTool.name).toBe(LIST_TASKS_TOOL_NAME);
    expect(listTasksTool.inputSchema.properties?.limit).toEqual({
      type: 'integer',
      minimum: 1,
      maximum: LIST_TASKS_MAX_LIMIT,
    });
    expect(listTasksTool.annotations).toEqual({ readOnlyHint: true });
  });

  it('accepts the list limit at its lower and upper bounds and rejects just outside them', () => {
    expect(params(listTasksRequest({ limit: 1 }).path)).toEqual({ limit: '1' });
    expect(params(listTasksRequest({ limit: LIST_TASKS_MAX_LIMIT }).path)).toEqual({ limit: String(LIST_TASKS_MAX_LIMIT) });
    for (const limit of [0, -1, LIST_TASKS_MAX_LIMIT + 1, 100, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '50', false]) {
      const error = captureArgumentError(() => listTasksRequest({ limit }));
      expect(error.code).toBe('invalid_arguments');
      expect(error.message).toBe(`limit must be an integer from 1 to ${LIST_TASKS_MAX_LIMIT}`);
    }
  });

  it('uses the search limit when query is set and rejects values above it', () => {
    const search = listTasksRequest({ query: 'invoice', limit: SEARCH_TASKS_MAX_LIMIT });
    expect(new URL(search.path, 'http://host.test').pathname).toBe('/api/companion/tasks/search');
    expect(params(search.path)).toEqual({ q: 'invoice', limit: String(SEARCH_TASKS_MAX_LIMIT) });
    expect(params(listTasksRequest({ query: 'invoice', limit: 1 }).path)).toEqual({ q: 'invoice', limit: '1' });

    for (const limit of [SEARCH_TASKS_MAX_LIMIT + 1, LIST_TASKS_MAX_LIMIT, 0, 1.5]) {
      const error = captureArgumentError(() => listTasksRequest({ query: 'invoice', limit }));
      expect(error.message).toBe(`limit must be an integer from 1 to ${SEARCH_TASKS_MAX_LIMIT}`);
    }
  });

  it('omits limit when it is omitted or null and keeps search only for a non-empty query', () => {
    expect(listTasksRequest({}).path).toBe('/api/companion/tasks');
    expect(listTasksRequest({ limit: null }).path).toBe('/api/companion/tasks');
    expect(listTasksRequest({ query: '', limit: LIST_TASKS_MAX_LIMIT }).path)
      .toBe(`/api/companion/tasks?limit=${LIST_TASKS_MAX_LIMIT}`);
    const error = captureArgumentError(() => listTasksRequest({ query: '   ' }));
    expect(error.message).toBe('query must be a non-empty string');
  });

  it.each([undefined, null, [], 'list_tasks', 42, true])('rejects non-object arguments %j', (args) => {
    const error = captureArgumentError(() => listTasksRequest(args));
    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toBe('arguments must be an object');
  });

  it.each([
    [{ query: 1 }], [{ query: '   ' }],
    [{ statuses: 'pending' }], [{ statuses: [1] }], [{ statuses: ['pending', ''] }], [{ statuses: ['pending', ' '] }],
    [{ priorities: {} }], [{ priorities: ['high', 2] }], [{ priorities: [' '] }],
    [{ project_codes: 'brainbase' }], [{ project_codes: [null] }], [{ project_codes: [''] }],
    [{ assignee_person_id: 1 }], [{ assignee_person_id: true }],
    [{ due_after: false }], [{ due_after: ' ' }],
    [{ due_before: [] }], [{ due_before: '\t' }],
    [{ cursor: 0 }], [{ cursor: '  ' }],
    [{ include_archived: 'true' }], [{ include_archived: 1 }], [{ include_archived: 0 }],
  ])('refuses malformed argument %j with invalid_arguments', (args) => {
    const error = captureArgumentError(() => listTasksRequest(args));
    expect(error.code).toBe('invalid_arguments');
    expect(error.message.length).toBeGreaterThan(0);
  });

  it('trims string inputs and drops empty optional values', () => {
    expect(params(listTasksRequest({
      query: '  invoice  ',
      statuses: [' pending ', 'waiting'],
      priorities: [],
      project_codes: [' brainbase '],
      assignee_person_id: ' per_1 ',
      due_after: ' 2026-11-01T00:00:00Z ',
      due_before: ' 2026-12-01T00:00:00Z ',
      cursor: ' cur_1 ',
      include_archived: true,
    }).path)).toEqual({
      q: 'invoice',
      statuses: 'pending,waiting',
      projectCodes: 'brainbase',
      assigneePersonId: 'per_1',
      dueAfter: '2026-11-01T00:00:00Z',
      dueBefore: '2026-12-01T00:00:00Z',
      cursor: 'cur_1',
      include_archived: 'true',
    });
    expect(params(listTasksRequest({
      query: '',
      statuses: null,
      priorities: [],
      project_codes: null,
      assignee_person_id: '',
      due_after: '',
      due_before: '',
      cursor: '',
      include_archived: false,
    }).path)).toEqual({});
  });

  it('forwards include_archived only for true on list and search requests', () => {
    for (const include_archived of [undefined, null, false]) {
      const url = new URL(listTasksRequest({ include_archived }).path, 'http://host.test');
      expect(url.searchParams.has('include_archived')).toBe(false);
    }
    for (const args of [{ include_archived: true }, { query: 'invoice', include_archived: true }]) {
      const url = new URL(listTasksRequest(args).path, 'http://host.test');
      expect(url.searchParams.getAll('include_archived')).toEqual(['true']);
    }
  });

  it('passes a valid page through by identity and accepts an empty items array', () => {
    const page = {
      items: [{ id: 'ct1.a', archived_at: '2026-11-01T00:00:00.000Z', archive_reason: 'dormant' }],
      totalCount: 1,
      countStatus: 'exact',
      nextCursor: null,
    };
    const result = readListTasksResponse(page);
    expect(result).toEqual({ status: 'ok', page });
    if (result.status === 'ok') expect(result.page).toBe(page);

    const empty = { items: [], totalCount: 0, countStatus: 'exact', nextCursor: null };
    expect(readListTasksResponse(empty)).toEqual({ status: 'ok', page: empty });
  });

  it.each([null, undefined, [], 'page', 42, true])('rejects non-object response %j as a task object error', (body) => {
    expect(readListTasksResponse(body)).toEqual({
      status: 'error',
      error: { code: 'task_contract_error', message: 'Expected a Canonical Task object response' },
    });
  });

  it.each([{}, { items: null }, { items: 'x' }, { items: {} }, { items: 1 }, { tasks: [] }, { totalCount: 0 }])(
    'rejects object response %j without an items array as a page error',
    (body) => {
      expect(readListTasksResponse(body)).toEqual({
        status: 'error',
        error: { code: 'task_contract_error', message: 'Expected a Canonical Task page response' },
      });
    },
  );
});
