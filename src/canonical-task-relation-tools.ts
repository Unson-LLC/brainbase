import type { Tool } from '@modelcontextprotocol/sdk/types.js';

/**
 * Canonical Task relation MCP contract.
 *
 * As with the comment tools, the host owns authentication, tenant binding and
 * the HTTP client. Visibility, cycle and depth checks stay in the task API;
 * this module owns the tool schema, the request and the check of the answer.
 */

export const LINK_TASKS_TOOL_NAME = 'link_tasks';

const TASK_ID_MAX_LENGTH = 200;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const KINDS = ['parent', 'blocks'] as const;
const ACTIONS = ['add', 'remove'] as const;

export type TaskRelationKind = typeof KINDS[number];
export type TaskRelationAction = typeof ACTIONS[number];

export const linkTasksTool: Tool = {
  name: LINK_TASKS_TOOL_NAME,
  description: 'Add or remove one relation between two Canonical Tasks in the same project. '
    + 'kind=parent: related_task_id is the parent of task_id (a Task has at most one parent). '
    + 'kind=blocks: related_task_id blocks task_id, so task_id waits for it. '
    + 'Adding an existing relation is a replay, not an error. Read current relations with get_task.',
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', minLength: 1, maxLength: TASK_ID_MAX_LENGTH, description: 'Canonical Task ID (ct1....) of the child or blocked Task.' },
      related_task_id: { type: 'string', minLength: 1, maxLength: TASK_ID_MAX_LENGTH, description: 'Canonical Task ID (ct1....) of the parent or blocking Task.' },
      kind: { type: 'string', enum: [...KINDS] },
      action: { type: 'string', enum: [...ACTIONS] },
    },
    required: ['task_id', 'related_task_id', 'kind', 'action'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
};

export type TaskRelation = {
  id: string;
  from_task_id: string;
  to_task_id: string;
  kind: TaskRelationKind;
};

export type LinkTasksRequest = {
  method: 'POST' | 'DELETE';
  path: string;
  action: TaskRelationAction;
  kind: TaskRelationKind;
  body?: { related_task_id: string; kind: TaskRelationKind };
};

export type LinkTasksResult =
  | { status: 'ok'; action: 'add'; relation: TaskRelation; replayed: boolean }
  | { status: 'ok'; action: 'remove'; relation: TaskRelation }
  | { status: 'error'; error: { code: string; message: string; http_status?: number } };

export class TaskRelationArgumentError extends Error {
  readonly code = 'invalid_arguments';
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function taskIdentifier(value: unknown, field: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (typeof value !== 'string' || !trimmed || trimmed === '.' || trimmed === '..'
    || value.length > TASK_ID_MAX_LENGTH || CONTROL.test(value)) {
    throw new TaskRelationArgumentError(`${field} is invalid`);
  }
  return trimmed;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  const found = allowed.find((item) => item === value);
  if (!found) throw new TaskRelationArgumentError(`${field} must be one of: ${allowed.join(', ')}`);
  return found;
}

/** The HTTP request a host sends for `link_tasks`. Throws TaskRelationArgumentError on bad input. */
export function linkTasksRequest(args: unknown): LinkTasksRequest {
  const input = record(args);
  if (!input) throw new TaskRelationArgumentError('arguments must be an object');
  const unsupported = Object.keys(input).filter((key) => !['task_id', 'related_task_id', 'kind', 'action'].includes(key));
  if (unsupported.length) throw new TaskRelationArgumentError(`unsupported argument: ${unsupported.join(', ')}`);
  const taskId = taskIdentifier(input.task_id, 'task_id');
  const relatedTaskId = taskIdentifier(input.related_task_id, 'related_task_id');
  const kind = oneOf(input.kind, KINDS, 'kind');
  const action = oneOf(input.action, ACTIONS, 'action');
  const path = `/api/companion/tasks/${encodeURIComponent(taskId)}/relations`;
  const target = { related_task_id: relatedTaskId, kind };
  return action === 'add'
    ? { method: 'POST', path, action, kind, body: target }
    // Query, not a body: a DELETE body can be dropped between the host and the API.
    : { method: 'DELETE', path: `${path}?${new URLSearchParams(target)}`, action, kind };
}

/**
 * Checks the API receipt. An error answer keeps only its code. The returned
 * Task IDs are the API's own form, which can differ from the ID that was sent
 * (one Task can have two valid encoded IDs), so they are not compared.
 */
export function readLinkTasksResponse(
  request: Pick<LinkTasksRequest, 'action' | 'kind'>,
  httpStatus: number,
  body: unknown,
): LinkTasksResult {
  const payload = record(body);
  if (httpStatus < 200 || httpStatus >= 300) {
    const nested = record(payload?.error);
    const code = typeof payload?.code === 'string' ? payload.code
      : typeof nested?.code === 'string' ? nested.code : 'task_relations_unavailable';
    return { status: 'error', error: { code, message: `Task relation could not be changed (${code})`, http_status: httpStatus } };
  }
  const saved = record(payload?.relation);
  const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
  if (saved && text(saved.id) && text(saved.from_task_id) && text(saved.to_task_id) && saved.kind === request.kind) {
    const relation: TaskRelation = { id: saved.id, from_task_id: saved.from_task_id, to_task_id: saved.to_task_id, kind: request.kind };
    if (request.action === 'add' && (httpStatus === 200 || httpStatus === 201) && payload?.replayed === (httpStatus === 200)) {
      return { status: 'ok', action: 'add', relation, replayed: payload.replayed };
    }
    if (request.action === 'remove' && httpStatus === 200 && payload?.removed === true) {
      return { status: 'ok', action: 'remove', relation };
    }
  }
  return { status: 'error', error: { code: 'task_contract_error', message: 'Task relation response is invalid; read the Task again before retrying' } };
}
