import type { Tool } from '@modelcontextprotocol/sdk/types.js';

/**
 * Canonical Task comment MCP contract.
 *
 * The host owns authentication, tenant binding and the HTTP client. This
 * module owns the tool schema, the request it maps to, and the check of the
 * answer, so hosts handle comment requests consistently.
 */

export const ADD_TASK_COMMENT_TOOL_NAME = 'add_task_comment';
export const LIST_TASK_COMMENTS_TOOL_NAME = 'list_task_comments';
export const LIST_TASK_COMMENTS_DEFAULT_LIMIT = 100;
export const LIST_TASK_COMMENTS_MAX_LIMIT = 200;

const TASK_ID_MAX_LENGTH = 200;
const MAX_COMMENT_BODY_LENGTH = 20000;
const BODY_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const ADD_TASK_COMMENT_FIELDS = ['task_id', 'body', 'reply_to', 'idempotency_key'] as const;
type AddTaskCommentField = typeof ADD_TASK_COMMENT_FIELDS[number];

const CONTROL = /[\u0000-\u001f\u007f]/u;

export const listTaskCommentsTool: Tool = {
  name: LIST_TASK_COMMENTS_TOOL_NAME,
  description: 'Read the comments on one Canonical Task, oldest first, with edits applied. '
    + 'Returns only what the caller\'s verified project scope can see; a Task outside it is task_not_found. '
    + 'This read never writes and does not notify anyone.',
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', minLength: 1, maxLength: TASK_ID_MAX_LENGTH, description: 'Canonical Task ID (ct1....).' },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: LIST_TASK_COMMENTS_MAX_LIMIT,
        description: `Newest comments to return, at most ${LIST_TASK_COMMENTS_MAX_LIMIT} (default ${LIST_TASK_COMMENTS_DEFAULT_LIMIT}).`,
      },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

export const addTaskCommentTool: Tool = {
  name: ADD_TASK_COMMENT_TOOL_NAME,
  description: 'Post a comment on a Canonical Task. Reuse the same idempotency key when retrying.',
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', minLength: 1, maxLength: TASK_ID_MAX_LENGTH },
      body: { type: 'string', minLength: 1, maxLength: MAX_COMMENT_BODY_LENGTH },
      reply_to: { type: 'string', minLength: 1, maxLength: TASK_ID_MAX_LENGTH },
      idempotency_key: { type: 'string', minLength: 1, maxLength: TASK_ID_MAX_LENGTH },
    },
    required: ['task_id', 'body', 'idempotency_key'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

export type TaskComment = {
  id: string;
  body: string;
  reply_to: string | null;
  author: string | null;
  created_at: string | null;
  edited_at: string | null;
  version: number;
};

export type TaskCommentPage = {
  task_id: string;
  comments: TaskComment[];
  total_count: number;
  truncated: boolean;
};

export type TaskCommentToolError = { code: string; message: string; http_status?: number; field?: AddTaskCommentField };

export type ListTaskCommentsResult =
  | { status: 'ok'; page: TaskCommentPage }
  | { status: 'error'; error: TaskCommentToolError };

export class TaskCommentArgumentError extends Error {
  readonly code = 'invalid_arguments';
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function requiredIdentifier(value: unknown, field: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (typeof value !== 'string' || !trimmed || value.length > TASK_ID_MAX_LENGTH || CONTROL.test(value)) {
    throw new TaskCommentArgumentError(`${field} is invalid`);
  }
  return trimmed;
}

export function addTaskCommentRequest(args: unknown): {
  method: 'POST';
  path: string;
  taskId: string;
  body: { body: string; idempotency_key: string; reply_to?: string };
} {
  const input = record(args);
  if (!input) throw new TaskCommentArgumentError('arguments must be an object');
  const unsupported = Object.keys(input).filter(key => !ADD_TASK_COMMENT_FIELDS.some(field => field === key));
  if (unsupported.length) throw new TaskCommentArgumentError(`unsupported argument: ${unsupported.join(', ')}`);
  const taskId = requiredIdentifier(input.task_id, 'task_id');
  if (taskId === '.' || taskId === '..') throw new TaskCommentArgumentError('task_id is invalid');
  if (typeof input.body !== 'string' || !input.body.trim()
    || input.body.length > MAX_COMMENT_BODY_LENGTH || BODY_CONTROL.test(input.body)) {
    throw new TaskCommentArgumentError('body is invalid');
  }
  const idempotencyKey = requiredIdentifier(input.idempotency_key, 'idempotency_key');
  return {
    method: 'POST',
    path: `/api/companion/tasks/${encodeURIComponent(taskId)}/comments`,
    taskId,
    body: {
      body: input.body,
      idempotency_key: idempotencyKey,
      ...(input.reply_to === undefined ? {} : { reply_to: requiredIdentifier(input.reply_to, 'reply_to') }),
    },
  };
}

/** The HTTP request a host sends for `list_task_comments`. Throws TaskCommentArgumentError on bad input. */
export function listTaskCommentsRequest(args: unknown): { method: 'GET'; path: string; taskId: string } {
  const input = record(args);
  if (!input) throw new TaskCommentArgumentError('arguments must be an object');
  const unknown = Object.keys(input).filter((key) => key !== 'task_id' && key !== 'limit');
  if (unknown.length) throw new TaskCommentArgumentError(`unsupported argument: ${unknown.join(', ')}`);
  const raw = typeof input.task_id === 'string' ? input.task_id : '';
  const taskId = raw.trim();
  if (!taskId || taskId.length > TASK_ID_MAX_LENGTH || CONTROL.test(raw)) throw new TaskCommentArgumentError('task_id is required');
  let query = '';
  if (input.limit !== undefined) {
    const limit = input.limit;
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > LIST_TASK_COMMENTS_MAX_LIMIT) {
      throw new TaskCommentArgumentError(`limit must be an integer from 1 to ${LIST_TASK_COMMENTS_MAX_LIMIT}`);
    }
    query = `?limit=${limit}`;
  }
  return { method: 'GET', path: `/api/companion/tasks/${encodeURIComponent(taskId)}/comments${query}`, taskId };
}

function comment(value: unknown): TaskComment | null {
  const item = record(value);
  if (!item) return null;
  const optionalText = (key: string) => item[key] === null || typeof item[key] === 'string';
  if (typeof item.id !== 'string' || !item.id || typeof item.body !== 'string'
    || !optionalText('reply_to') || !optionalText('author') || !optionalText('created_at') || !optionalText('edited_at')
    || typeof item.version !== 'number' || !Number.isSafeInteger(item.version) || item.version < 0) return null;
  return {
    id: item.id,
    body: item.body,
    reply_to: item.reply_to as string | null,
    author: item.author as string | null,
    created_at: item.created_at as string | null,
    edited_at: item.edited_at as string | null,
    version: item.version,
  };
}

function responseErrorCode(payload: Record<string, unknown> | null, fallback: string): string {
  const nested = record(payload?.error);
  return typeof payload?.code === 'string' ? payload.code
    : typeof nested?.code === 'string' ? nested.code : fallback;
}

/**
 * Checks the API answer for the requested Task. An error answer keeps only its
 * code; any other body detail is dropped so a store message cannot reach the agent.
 */
export function readListTaskCommentsResponse(taskId: string, httpStatus: number, body: unknown): ListTaskCommentsResult {
  const payload = record(body);
  if (httpStatus < 200 || httpStatus >= 300) {
    const code = responseErrorCode(payload, 'task_comments_unavailable');
    return { status: 'error', error: { code, message: `Task comments could not be read (${code})`, http_status: httpStatus } };
  }
  const comments = Array.isArray(payload?.comments) ? payload.comments.map(comment) : null;
  if (!payload || payload.task_id !== taskId || !comments || comments.some((item) => item === null)
    || typeof payload.total_count !== 'number' || !Number.isSafeInteger(payload.total_count) || payload.total_count < comments.length
    || typeof payload.truncated !== 'boolean') {
    return { status: 'error', error: { code: 'task_contract_error', message: 'Task comment response does not match the requested Task' } };
  }
  return {
    status: 'ok',
    page: { task_id: taskId, comments: comments as TaskComment[], total_count: payload.total_count, truncated: payload.truncated },
  };
}

export type AddTaskCommentResult =
  | {
    status: 'ok';
    comment: TaskComment;
    replayed: boolean;
    notification: { status: 'not_delivered'; reason: 'notification_delivery_not_configured' };
  }
  | { status: 'error'; error: TaskCommentToolError };

export function readAddTaskCommentResponse(httpStatus: number, body: unknown): AddTaskCommentResult {
  const payload = record(body);
  if (httpStatus < 200 || httpStatus >= 300) {
    const code = responseErrorCode(payload, 'task_comment_post_unavailable');
    const error: TaskCommentToolError = { code, message: `Task comment could not be posted (${code})`, http_status: httpStatus };
    if (httpStatus === 400 || httpStatus === 422) {
      const nested = record(payload?.error);
      const reportedField = record(payload?.details)?.field ?? record(nested?.details)?.field ?? payload?.field ?? nested?.field;
      const field = ADD_TASK_COMMENT_FIELDS.find(name => name === reportedField);
      if (field) error.field = field;
    }
    return { status: 'error', error };
  }
  const saved = comment(payload?.comment);
  const notification = record(payload?.notification);
  if (!payload || !saved || (httpStatus !== 200 && httpStatus !== 201) || payload?.replayed !== (httpStatus === 200)
    || notification?.status !== 'not_delivered' || notification.reason !== 'notification_delivery_not_configured') {
    return { status: 'error', error: { code: 'task_contract_error', message: 'Task comment response is invalid' } };
  }
  return {
    status: 'ok',
    comment: saved,
    replayed: payload.replayed,
    notification: { status: notification.status, reason: notification.reason },
  };
}
