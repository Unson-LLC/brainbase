import { describe, expect, it } from 'vitest';
import {
  LIST_TASK_COMMENTS_TOOL_NAME,
  TaskCommentArgumentError,
  listTaskCommentsRequest,
  listTaskCommentsTool,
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
});
