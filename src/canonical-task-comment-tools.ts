import type { Tool } from '@modelcontextprotocol/sdk/types.js';

/**
 * Canonical Task comment MCP contract (read side).
 *
 * The host owns authentication, tenant binding and the HTTP client. This
 * module owns the tool schema, the request it maps to, and the check of the
 * answer, so every host lists and reads comments the same way.
 *
 * Writing comments is not part of this contract yet: the Canonical Task comment
 * API requires a ledger role for the writer, and no host defines where that
 * role comes from. Until it does, `add_task_comment` is not published.
 */

export const LIST_TASK_COMMENTS_TOOL_NAME = 'list_task_comments';
export const LIST_TASK_COMMENTS_DEFAULT_LIMIT = 100;
export const LIST_TASK_COMMENTS_MAX_LIMIT = 200;

const TASK_ID_MAX_LENGTH = 200;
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

export type TaskCommentToolError = { code: string; message: string; http_status?: number };

export type ListTaskCommentsResult =
  | { status: 'ok'; page: TaskCommentPage }
  | { status: 'error'; error: TaskCommentToolError };

export class TaskCommentArgumentError extends Error {
  readonly code = 'invalid_arguments';
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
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

/**
 * Checks the API answer for the requested Task. An error answer keeps only its
 * code; any other body detail is dropped so a store message cannot reach the agent.
 */
export function readListTaskCommentsResponse(taskId: string, httpStatus: number, body: unknown): ListTaskCommentsResult {
  const payload = record(body);
  if (httpStatus < 200 || httpStatus >= 300) {
    const nested = record(payload?.error);
    const code = typeof payload?.code === 'string' ? payload.code
      : typeof nested?.code === 'string' ? nested.code : 'task_comments_unavailable';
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
