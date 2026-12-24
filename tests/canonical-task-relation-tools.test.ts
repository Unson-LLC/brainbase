import { describe, expect, it } from 'vitest';
import {
  LINK_TASKS_TOOL_NAME,
  TaskRelationArgumentError,
  linkTasksRequest,
  linkTasksTool,
  readLinkTasksResponse,
} from '../src/canonical-task-relation-tools.js';
import { validateMcpToolSchemaPortability } from '../src/mcp-tool-schema-portability.js';
import { toolInVerifiedBotMcpProfile } from '../src/tools/mcp-tool-profile.js';
import { annotateToolCapabilities } from '../src/tools/tool-annotations.js';

const args = { task_id: 'ct1.child', related_task_id: 'ct1.parent', kind: 'parent', action: 'add' };
const relation = { id: 'rel-1', from_task_id: 'ct1.child', to_task_id: 'ct1.parent', kind: 'parent' };
const add = { action: 'add', kind: 'parent' } as const;
const remove = { action: 'remove', kind: 'parent' } as const;

describe('link_tasks contract', () => {
  it('publishes one portable write tool with a closed schema', () => {
    expect(linkTasksTool.name).toBe(LINK_TASKS_TOOL_NAME);
    expect(linkTasksTool.inputSchema).toMatchObject({ required: ['task_id', 'related_task_id', 'kind', 'action'], additionalProperties: false });
    expect(validateMcpToolSchemaPortability(linkTasksTool)).toEqual([]);
    expect(annotateToolCapabilities([linkTasksTool])[0].annotations).toMatchObject({ readOnlyHint: false });
  });

  it('is not opened to any bot profile', () => {
    expect(toolInVerifiedBotMcpProfile(LINK_TASKS_TOOL_NAME, 'bot_mcp_v1')).toBe(false);
    expect(toolInVerifiedBotMcpProfile(LINK_TASKS_TOOL_NAME, 'bot_mcp_read_v1')).toBe(false);
  });

  it('maps add to POST and remove to DELETE without a body', () => {
    expect(linkTasksRequest({ ...args, task_id: 'a/b' })).toEqual({
      method: 'POST', path: '/api/companion/tasks/a%2Fb/relations', action: 'add', kind: 'parent',
      body: { related_task_id: 'ct1.parent', kind: 'parent' },
    });
    expect(linkTasksRequest({ ...args, related_task_id: 'x&kind=parent', kind: 'blocks', action: 'remove' })).toEqual({
      method: 'DELETE', path: '/api/companion/tasks/ct1.child/relations?related_task_id=x%26kind%3Dparent&kind=blocks',
      action: 'remove', kind: 'blocks',
    });
  });

  it.each([
    { task_id: '' }, { task_id: '..' }, { task_id: 'x\n' }, { related_task_id: undefined }, { related_task_id: 'x'.repeat(201) },
    { kind: 'depends_on' }, { kind: ['parent'] }, { action: undefined }, { action: 'delete' }, { note: 'x' },
  ])('refuses invalid arguments %j before any request', (overrides) => {
    expect(() => linkTasksRequest({ ...args, ...overrides })).toThrow(TaskRelationArgumentError);
  });

  it('accepts only a receipt that matches the requested change', () => {
    expect(readLinkTasksResponse(add, 201, { relation: { ...relation, created_by: 'per_x' }, replayed: false }))
      .toEqual({ status: 'ok', action: 'add', relation, replayed: false });
    expect(readLinkTasksResponse(add, 200, { relation, replayed: true })).toMatchObject({ status: 'ok', replayed: true });
    expect(readLinkTasksResponse(remove, 200, { removed: true, relation })).toEqual({ status: 'ok', action: 'remove', relation });
    for (const [request, status, body] of [
      [add, 201, { relation, replayed: true }],
      [add, 201, { relation: { ...relation, kind: 'blocks' }, replayed: false }],
      [add, 200, { removed: true, relation }],
      [add, 201, null],
      [remove, 200, { relation }],
      [remove, 200, { removed: true, relation: { ...relation, id: '' } }],
    ] as const) {
      expect(readLinkTasksResponse(request, status, body)).toMatchObject({ status: 'error', error: { code: 'task_contract_error' } });
    }
  });

  it('keeps only the error code of a refused change', () => {
    expect(readLinkTasksResponse(add, 409, { code: 'relation_invalid', details: { path: ['secret'] } })).toEqual({
      status: 'error', error: { code: 'relation_invalid', message: 'Task relation could not be changed (relation_invalid)', http_status: 409 },
    });
    expect(readLinkTasksResponse(remove, 404, { code: 'task_not_found' })).toMatchObject({ error: { code: 'task_not_found', http_status: 404 } });
    expect(readLinkTasksResponse(add, 503, 'connect ECONNREFUSED 10.0.0.1')).toMatchObject({ error: { code: 'task_relations_unavailable' } });
  });
});
