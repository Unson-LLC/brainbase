import { describe, expect, it } from 'vitest';
import {
  ADD_TASK_COMMENT_TOOL_NAME,
  LIST_TASK_COMMENTS_TOOL_NAME,
  TaskCommentArgumentError,
  addTaskCommentRequest,
  addTaskCommentTool,
  listTaskCommentsRequest,
  listTaskCommentsTool,
  readAddTaskCommentResponse,
  readListTaskCommentsResponse,
} from '../src/canonical-task-comment-tools.js';
import { validateMcpToolSchemaPortability } from '../src/mcp-tool-schema-portability.js';

const comment = { id: 'c-1', body: 'Hello', reply_to: null, author: 'per_owner', created_at: '2026-11-29T00:00:00.000Z', edited_at: null, version: 0 };

describe('list_task_comments contract', () => {
  it('publishes one read-only tool with a closed schema', () => {
    expect(listTaskCommentsTool.name).toBe(LIST_TASK_COMMENTS_TOOL_NAME);
    expect(listTaskCommentsTool.inputSchema).toMatchObject({ required: ['task_id'], additionalProperties: false });
    expect(listTaskCommentsTool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(validateMcpToolSchemaPortability(listTaskCommentsTool)).toEqual([]);
  });

  it('maps arguments to the comment collection GET and encodes the Task ID', () => {
    expect(listTaskCommentsRequest({ task_id: 'ct1.abc' })).toEqual({ method: 'GET', path: '/api/companion/tasks/ct1.abc/comments', taskId: 'ct1.abc' });
    expect(listTaskCommentsRequest({ task_id: 'a/b', limit: 5 }).path).toBe('/api/companion/tasks/a%2Fb/comments?limit=5');
  });

  it.each([
    [null], [{}], [{ task_id: '' }], [{ task_id: 'x\n' }], [{ task_id: 'x', limit: 0 }], [{ task_id: 'x', limit: 201 }],
    [{ task_id: 'x', limit: 1.5 }], [{ task_id: 'x', limit: '5' }], [{ task_id: 'x', body: 'write' }],
  ])('refuses %j before any request', (args) => {
    expect(() => listTaskCommentsRequest(args)).toThrow(TaskCommentArgumentError);
  });

  it('returns the page only when it is for the requested Task and well formed', () => {
    const page = { task_id: 'ct1.abc', comments: [comment], total_count: 1, truncated: false };
    expect(readListTaskCommentsResponse('ct1.abc', 200, page)).toEqual({ status: 'ok', page });
    for (const bad of [
      { ...page, task_id: 'ct1.other' },
      { ...page, comments: [{ ...comment, version: -1 }] },
      { ...page, total_count: 0 },
      { ...page, truncated: 'no' },
      { task_id: 'ct1.abc' },
    ]) {
      expect(readListTaskCommentsResponse('ct1.abc', 200, bad)).toMatchObject({ status: 'error', error: { code: 'task_contract_error' } });
    }
  });

  it('keeps only the error code of a refused read', () => {
    expect(readListTaskCommentsResponse('ct1.abc', 403, { error: { code: 'bot_mcp_route_denied', reason: 'x' } }))
      .toEqual({ status: 'error', error: { code: 'bot_mcp_route_denied', message: 'Task comments could not be read (bot_mcp_route_denied)', http_status: 403 } });
    expect(readListTaskCommentsResponse('ct1.abc', 404, { code: 'task_not_found' })).toMatchObject({ error: { code: 'task_not_found', http_status: 404 } });
    const hidden = readListTaskCommentsResponse('ct1.abc', 503, { message: 'connect ECONNREFUSED 10.0.0.1' });
    expect(hidden).toMatchObject({ error: { code: 'task_comments_unavailable' } });
    expect(JSON.stringify(hidden)).not.toContain('10.0.0.1');
  });

  it('reports only the rejected field name for invalid input', () => {
    const fieldOf = (args: unknown) => {
      try {
        listTaskCommentsRequest(args);
        throw new Error('expected TaskCommentArgumentError');
      } catch (error) {
        expect(error).toBeInstanceOf(TaskCommentArgumentError);
        return error as TaskCommentArgumentError;
      }
    };
    expect(fieldOf({ task_id: '' })).toMatchObject({ code: 'invalid_arguments', field: 'task_id' });
    expect(fieldOf({ task_id: 'x', limit: 201 })).toMatchObject({ code: 'invalid_arguments', field: 'limit' });
    const unsupported = fieldOf({ task_id: 'x', private_note: 'secret-value' });
    expect(unsupported).toMatchObject({ code: 'invalid_arguments', field: null });
    expect(JSON.stringify(unsupported)).not.toContain('private_note');
    expect(JSON.stringify(unsupported)).not.toContain('secret-value');
    expect(String(unsupported.message)).not.toContain('private_note');
  });
});

describe('add_task_comment contract', () => {
  const args = { task_id: 'ct1.abc', body: ' 本文\n ', idempotency_key: 'first-post' };
  const notification = { status: 'not_delivered', reason: 'notification_delivery_not_configured' };

  it('publishes the portable write schema', () => {
    expect(addTaskCommentTool.name).toBe(ADD_TASK_COMMENT_TOOL_NAME);
    expect(validateMcpToolSchemaPortability(addTaskCommentTool)).toEqual([]);
    expect(addTaskCommentTool.inputSchema.required).toEqual(['task_id', 'body', 'idempotency_key']);
    expect(addTaskCommentTool.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: true });
  });

  it('maps a post to the shared comment collection and keeps the body and retry key', () => {
    expect(addTaskCommentRequest({ ...args, task_id: 'a/b', reply_to: 'c-1' })).toEqual({
      method: 'POST', path: '/api/companion/tasks/a%2Fb/comments', taskId: 'a/b',
      body: { body: args.body, idempotency_key: 'first-post', reply_to: 'c-1' },
    });
    expect(addTaskCommentRequest(args).body).not.toHaveProperty('reply_to');
  });

  it.each([
    { task_id: '..' }, { body: '\t' }, { body: '\u0000' }, { body: '語'.repeat(20001) },
    { idempotency_key: undefined }, { idempotency_key: 'x\n' }, { reply_to: '' }, { author: 'other' },
  ])('refuses invalid arguments %j', (overrides) => {
    expect(() => addTaskCommentRequest({ ...args, ...overrides })).toThrow(TaskCommentArgumentError);
  });

  it('checks the write receipt and suppresses server error details', () => {
    const saved = { comment, replayed: false, notification };
    expect(readAddTaskCommentResponse(201, saved)).toEqual({ status: 'ok', ...saved });
    expect(readAddTaskCommentResponse(200, { ...saved, replayed: true })).toMatchObject({ status: 'ok', replayed: true });
    for (const invalid of [saved, { ...saved, replayed: true, comment: null }, { ...saved, replayed: true, notification: null }]) {
      expect(readAddTaskCommentResponse(200, invalid)).toMatchObject({ status: 'error', error: { code: 'task_contract_error' } });
    }
    expect(readAddTaskCommentResponse(403, { error: { code: 'bot_mcp_route_denied', reason: 'internal' } })).toEqual({
      status: 'error', error: { code: 'bot_mcp_route_denied', message: 'Task comment could not be posted (bot_mcp_route_denied)', http_status: 403 },
    });
    const hidden = readAddTaskCommentResponse(503, { message: 'connect ECONNREFUSED 10.0.0.1' });
    expect(hidden).toEqual({
      status: 'error', error: { code: 'task_comment_unavailable', message: 'Task comment could not be posted (task_comment_unavailable)', http_status: 503 },
    });
    expect(JSON.stringify(hidden)).not.toContain('10.0.0.1');
    expect(readListTaskCommentsResponse('ct1.abc', 503, {})).toMatchObject({
      status: 'error', error: { code: 'task_comments_unavailable' },
    });
  });

  it('reports only the rejected field name for invalid input', () => {
    const fieldOf = (overrides: unknown) => {
      try {
        addTaskCommentRequest(overrides);
        throw new Error('expected TaskCommentArgumentError');
      } catch (error) {
        expect(error).toBeInstanceOf(TaskCommentArgumentError);
        return error as TaskCommentArgumentError;
      }
    };
    expect(fieldOf({ ...args, task_id: '..' })).toMatchObject({ code: 'invalid_arguments', field: 'task_id' });
    expect(fieldOf({ ...args, body: '\u0000' })).toMatchObject({ code: 'invalid_arguments', field: 'body' });
    expect(fieldOf({ ...args, idempotency_key: undefined })).toMatchObject({ code: 'invalid_arguments', field: 'idempotency_key' });
    expect(fieldOf({ ...args, reply_to: '' })).toMatchObject({ code: 'invalid_arguments', field: 'reply_to' });
    const unsupported = fieldOf({ ...args, private_note: 'secret-value' });
    expect(unsupported).toMatchObject({ code: 'invalid_arguments', field: null });
    expect(JSON.stringify(unsupported)).not.toContain('private_note');
    expect(JSON.stringify(unsupported)).not.toContain('secret-value');
    expect(String(unsupported.message)).not.toContain('private_note');
  });
});
