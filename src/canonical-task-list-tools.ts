import type { Tool } from '@modelcontextprotocol/sdk/types.js';

/**
 * Canonical Task `list_tasks` MCP contract.
 *
 * The host owns authentication, tenant binding, the HTTP client and the
 * handling of non-2xx answers. This module owns the tool schema, the request
 * it maps to on the companion task API, and the check of a page answer, so
 * every host lists Tasks the same way instead of keeping its own copy.
 *
 * Archived Tasks are left out unless the caller passes include_archived: true.
 * Only then is a single `include_archived=true` forwarded to the list or search
 * endpoint; false or omitted sends the same request as before archiving existed.
 */

export const LIST_TASKS_TOOL_NAME = 'list_tasks';
/** The task kernel caps list pages at 50 and full-text search pages at 20. */
export const LIST_TASKS_MAX_LIMIT = 50;
export const SEARCH_TASKS_MAX_LIMIT = 20;

const TASK_STATUSES = ['pending', 'in_progress', 'waiting', 'completed', 'cancelled'] as const;
const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;

export const listTasksTool: Tool = {
  name: LIST_TASKS_TOOL_NAME,
  description:
    `List Canonical Tasks page by page (at most ${LIST_TASKS_MAX_LIMIT} per page, ${SEARCH_TASKS_MAX_LIMIT} when query is set). `
    + 'Follow nextCursor until it is null; totalCount and countStatus report whether the total is exact. '
    + 'Passing query switches to full-text search. '
    + 'Archived Tasks are left out unless include_archived is true; keep the same value while following nextCursor.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Optional full-text search query.' },
      statuses: { type: 'array', items: { type: 'string', enum: [...TASK_STATUSES] } },
      priorities: { type: 'array', items: { type: 'string', enum: [...TASK_PRIORITIES] } },
      project_codes: { type: 'array', items: { type: 'string' } },
      assignee_person_id: { type: 'string' },
      due_after: { type: 'string', description: 'ISO 8601 date-time lower bound.' },
      due_before: { type: 'string', description: 'ISO 8601 date-time upper bound.' },
      limit: { type: 'integer', minimum: 1, maximum: LIST_TASKS_MAX_LIMIT },
      cursor: { type: 'string' },
      include_archived: {
        type: 'boolean',
        description: 'true also returns archived Tasks within the same scope, filters and paging. Omit or false for active Tasks only.',
      },
    },
  },
  // Only readOnlyHint, so a host that merges its own annotations lists the same tool as before.
  annotations: { readOnlyHint: true },
};

export class TaskListArgumentError extends Error {
  readonly code = 'invalid_arguments';
}

export type ListTasksResult =
  | { status: 'ok'; page: Record<string, unknown> }
  | { status: 'error'; error: { code: 'task_contract_error'; message: string } };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function optionalString(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !value.trim()) throw new TaskListArgumentError(`${key} must be a non-empty string`);
  return value.trim();
}

function optionalStringList(args: Record<string, unknown>, key: string): string[] | null {
  const value = args[key];
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new TaskListArgumentError(`${key} must be an array of non-empty strings`);
  }
  return value.length ? value.map((item: string) => item.trim()) : null;
}

/**
 * The HTTP request a host sends for `list_tasks`, relative to the companion
 * task API base URL. Throws TaskListArgumentError before any request is made.
 */
export function listTasksRequest(args: unknown): { method: 'GET'; path: string } {
  const input = record(args);
  if (!input) throw new TaskListArgumentError('arguments must be an object');
  const query = new URLSearchParams();
  const text = optionalString(input, 'query');
  if (text !== null) query.set('q', text);
  const lists: Array<[string, string]> = [
    ['statuses', 'statuses'], ['priorities', 'priorities'], ['project_codes', 'projectCodes'],
  ];
  for (const [key, parameter] of lists) {
    const values = optionalStringList(input, key);
    if (values) query.set(parameter, values.join(','));
  }
  const scalars: Array<[string, string]> = [
    ['assignee_person_id', 'assigneePersonId'], ['due_after', 'dueAfter'], ['due_before', 'dueBefore'], ['cursor', 'cursor'],
  ];
  for (const [key, parameter] of scalars) {
    const value = optionalString(input, key);
    if (value !== null) query.set(parameter, value);
  }
  if (input.limit !== undefined && input.limit !== null) {
    const maxLimit = text !== null ? SEARCH_TASKS_MAX_LIMIT : LIST_TASKS_MAX_LIMIT;
    if (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > maxLimit) {
      throw new TaskListArgumentError(`limit must be an integer from 1 to ${maxLimit}`);
    }
    query.set('limit', String(input.limit));
  }
  if (input.include_archived !== undefined && input.include_archived !== null) {
    if (typeof input.include_archived !== 'boolean') throw new TaskListArgumentError('include_archived must be a boolean');
    // The task API includes archived Tasks only for exactly one include_archived=true.
    if (input.include_archived) query.set('include_archived', 'true');
  }
  const suffix = query.toString();
  return {
    method: 'GET',
    path: `/api/companion/tasks${text !== null ? '/search' : ''}${suffix ? `?${suffix}` : ''}`,
  };
}

/**
 * Checks a 2xx answer is a Task page and passes it through unchanged (archived_at and
 * archive_reason included). Non-2xx answers stay with the host's common Task error mapping.
 */
export function readListTasksResponse(body: unknown): ListTasksResult {
  const page = record(body);
  if (!page) {
    return { status: 'error', error: { code: 'task_contract_error', message: 'Expected a Canonical Task object response' } };
  }
  if (!Array.isArray(page.items)) {
    return { status: 'error', error: { code: 'task_contract_error', message: 'Expected a Canonical Task page response' } };
  }
  return { status: 'ok', page };
}
