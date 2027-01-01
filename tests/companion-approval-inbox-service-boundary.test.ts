import { describe, expect, it, vi } from 'vitest';
import { CompanionApprovalInboxService } from '../src/automation-run-core/companion-approval-inbox-service.js';

const actor = { id: 'reviewer' };
const pending = { id: 'step-1', status: 'pending' };
const second = { id: 'step-2', status: 'PENDING' };

type Run = {
  id: string;
  project_id?: string;
  status?: string;
  closure_state?: string;
  human_waiting?: boolean;
  action_required?: string;
  steps?: Array<{ id: string; status: string; write_back_target?: string; metadata?: { write_back_target: string } }>;
  outputs?: Array<{ id: string; preview?: string; payload?: unknown; metadata?: { write_back_target: string } }>;
};

function setup(fixtures: Run[]) {
  const runs = fixtures.map(({ steps, outputs, ...run }) => ({
    project_id: 'alpha', status: 'waiting_human', workflow_id: 'review', ...run
  }));
  const policy = {
    prepare: vi.fn(),
    assertProjectAccess: vi.fn(),
    canAccessProject: vi.fn((id: string) => id !== 'hidden')
  };
  const repository = {
    sync: vi.fn(),
    listRuns: vi.fn(({ projectId }: { projectId: string | null }) =>
      runs.filter(run => !projectId || run.project_id === projectId)),
    listHumanSteps: vi.fn((id: string) => fixtures.find(run => run.id === id)?.steps ?? [pending]),
    listOutputs: vi.fn((id: string) => fixtures.find(run => run.id === id)?.outputs ?? []),
    getWorkflow: () => null,
    listAuditLogs: () => [],
    listContextSnapshots: () => []
  };
  // The JS default projectId = null narrows inference even though list accepts string IDs.
  const service: {
    list(options?: { projectId?: string | null; limit?: number }, actor?: object):
      ReturnType<CompanionApprovalInboxService['list']>;
  } = new CompanionApprovalInboxService({ repository, projectAccessPolicy: policy });
  return { service, policy, repository };
}

describe('CompanionApprovalInboxService.list', () => {
  it('checks project access before reading a scoped inbox', async () => {
    const { service, policy, repository } = setup([{ id: 'a' }, { id: 'b', project_id: 'beta' }]);
    const result = await service.list({ projectId: 'beta' }, actor);
    expect(policy.prepare).toHaveBeenCalledWith(actor);
    expect(policy.assertProjectAccess).toHaveBeenCalledWith('beta', actor);
    expect(repository.listRuns).toHaveBeenCalledWith({ projectId: 'beta', limit: null });
    expect(result.items.map(item => item.run_id)).toEqual(['b']);
  });

  it('stops before reading runs when project access is denied', async () => {
    const { service, policy, repository } = setup([]);
    policy.assertProjectAccess.mockImplementation(() => { throw new Error('denied'); });
    await expect(service.list({ projectId: 'hidden' }, actor)).rejects.toThrow('denied');
    expect(repository.listRuns).not.toHaveBeenCalled();
  });

  it('checks each project in the unscoped inbox before reading its steps', async () => {
    const { service, policy, repository } = setup([
      { id: 'private', project_id: 'hidden' },
      { id: 'a', status: 'running', human_waiting: true },
      { id: 'b', project_id: 'beta', status: 'running', action_required: 'review' }
    ]);
    const result = await service.list({}, actor);
    expect(policy.prepare).toHaveBeenCalledWith(actor);
    expect(policy.assertProjectAccess).not.toHaveBeenCalled();
    expect(policy.canAccessProject).toHaveBeenCalledWith('hidden', actor);
    expect(repository.listHumanSteps).not.toHaveBeenCalledWith('private');
    expect(result.items.map(item => item.run_id)).toEqual(['a', 'b']);
  });

  it('excludes terminal runs even when a waiting flag is stale', async () => {
    const terminal = ['success', 'SUCCEEDED', 'cancelled', 'canceled', 'resolved', 'skipped', 'closed'];
    const { service } = setup([
      ...terminal.map(status => ({ id: status, status, human_waiting: true })),
      { id: 'closed-by-state', closure_state: 'closed' },
      { id: 'idle', status: 'running', action_required: 'none' },
      { id: 'empty', steps: [] },
      { id: 'done', steps: [{ id: 'approved', status: 'approved' }] }
    ]);
    expect(await service.list()).toEqual({ items: [], count: 0, has_more: false, omitted_count: 0 });
  });

  it('counts only pending steps and gives failure precedence over multiple approvals', async () => {
    const { service } = setup([
      { id: 'one', steps: [pending, { ...second, status: 'approved', write_back_target: 'task_store' }] },
      { id: 'two', steps: [pending, second] },
      { id: 'failure', status: 'failed', human_waiting: true, steps: [pending, second] }
    ]);
    const { items } = await service.list();
    expect(items).toMatchObject([
      { run_id: 'one', priority: 'low', summary: '1件の承認待ち、0件のoutput', pending_human_steps: [pending] },
      { run_id: 'two', priority: 'medium', summary: '2件の承認待ち、0件のoutput' },
      { run_id: 'failure', priority: 'high' }
    ]);
  });

  it.each([
    { id: 'draft', steps: [pending, { ...second, metadata: { write_back_target: 'external_message_draft' } }] },
    { id: 'decision', steps: [{ ...pending, write_back_target: 'graph_ssot_decision' }] },
    { id: 'candidate', outputs: [{ id: 'out', metadata: { write_back_target: 'candidate_store' } }] },
    { id: 'task', outputs: [{ id: 'first' }, { id: 'out', metadata: { write_back_target: 'task_store' } }] }
  ])('raises priority for protected write-back ($id)', async run => {
    const { service } = setup([run]);
    expect((await service.list()).items).toMatchObject([{ priority: 'high' }]);
  });

  it('trims previews before truncation and summarizes payloads when previews are blank', async () => {
    const prefix = 'あ'.repeat(240);
    const preview = '  ' + prefix + '末尾  ';
    const { service } = setup([{ id: 'summaries', outputs: [
      { id: 'preview', preview, payload: 'unused' },
      { id: 'text', preview: '  ', payload: prefix + '末尾' },
      { id: 'array', payload: [1, 2] },
      { id: 'object', payload: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 } }
    ] }]);
    expect((await service.list()).items).toMatchObject([{
      summary: '1件の承認待ち、4件のoutput',
      outputs: [{ summary: prefix, preview }, { summary: prefix }, { summary: '2件' }, { summary: 'a, b, c, d, e, f' }]
    }]);
  });

  it.each([
    { limit: 0, ids: [], count: 0, has_more: true, omitted_count: 2 },
    { limit: 1, ids: ['a'], count: 1, has_more: true, omitted_count: 1 },
    { limit: 2, ids: ['a', 'b'], count: 2, has_more: false, omitted_count: 0 }
  ])('applies limit $limit after filtering and preserves repository order', async ({ limit, ids, ...counts }) => {
    const { service, repository } = setup([
      { id: 'private', project_id: 'hidden' }, { id: 'empty', steps: [] },
      { id: 'a' }, { id: 'b', status: 'failed', human_waiting: true }
    ]);
    const result = await service.list({ limit }, actor);
    expect(repository.listRuns).toHaveBeenCalledWith({ projectId: null, limit: null });
    expect(result.items.map(item => item.run_id)).toEqual(ids);
    expect(result).toMatchObject(counts);
  });
});
