import { describe, expect, it, vi } from 'vitest';
import {
  AutomationRuntimeDefaultsService,
  createBrainbaseAliveWorkflow,
  createDefaultWorkflowHandlers
} from '../src/automation-run-core/automation-runtime-defaults-service.js';

const FIXED_ISO = '2026-01-02T03:04:05.678Z';
const fixedClock = () => new Date(FIXED_ISO);

const baseCtx = {
  env: 'test-env',
  workspaceId: 'ws-synthetic',
  projectId: 'proj-synthetic',
  workflowId: 'wf-synthetic',
  runId: 'run-synthetic'
};

describe('createBrainbaseAliveWorkflow', () => {
  it('builds the default workflow with default project and owner', () => {
    const wf = createBrainbaseAliveWorkflow();
    expect(wf).toEqual({
      id: 'brainbase-alive',
      workspace_id: 'default',
      project_id: 'general',
      name: 'Brainbase Alive',
      description: 'Brainbase workflow runner and ledger smoke check',
      enabled: true,
      schedule: null,
      owner_id: 'local-user',
      default_assignee_id: 'local-user',
      default_approver_id: 'local-user',
      execution_env: 'local',
      risk_level: 'low',
      hitl_policy: 'none',
      timeout_ms: 30000,
      implementation_key: 'brainbase-alive',
      context_sources: [{
        id: 'ctx-project',
        source_type: 'project',
        source_ref: 'general',
        scope: 'project',
        permission: 'read',
        required: true,
        preview: 'Project association smoke context'
      }]
    });
  });

  it('propagates projectId and ownerId overrides to all dependent fields', () => {
    const wf = createBrainbaseAliveWorkflow({ projectId: 'proj-x', ownerId: 'owner-y' });
    expect(wf.project_id).toBe('proj-x');
    expect(wf.context_sources[0].source_ref).toBe('proj-x');
    expect(wf.owner_id).toBe('owner-y');
    expect(wf.default_assignee_id).toBe('owner-y');
    expect(wf.default_approver_id).toBe('owner-y');
    expect(wf.workspace_id).toBe('default');
  });

  it('falls back to defaults when overrides are undefined', () => {
    const wf = createBrainbaseAliveWorkflow({ projectId: undefined, ownerId: undefined });
    expect(wf.project_id).toBe('general');
    expect(wf.owner_id).toBe('local-user');
  });

  it('returns a fresh object on each call (no shared mutable state)', () => {
    const a = createBrainbaseAliveWorkflow();
    const b = createBrainbaseAliveWorkflow();
    expect(a).not.toBe(b);
    expect(a.context_sources).not.toBe(b.context_sources);
    a.context_sources[0].source_ref = 'mutated';
    expect(b.context_sources[0].source_ref).toBe('general');
  });
});

describe('createDefaultWorkflowHandlers', () => {
  it('exposes exactly the brainbase-alive and manual-placeholder handlers', () => {
    const handlers = createDefaultWorkflowHandlers({ clock: fixedClock });
    expect(Object.keys(handlers).sort()).toEqual(['brainbase-alive', 'manual-placeholder']);
  });

  it('brainbase-alive handler returns success result using the injected clock', async () => {
    const clock = vi.fn(fixedClock);
    const handlers = createDefaultWorkflowHandlers({ clock });
    const result = await handlers['brainbase-alive'](baseCtx);
    expect(clock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      status: 'success',
      closureState: 'closed',
      actionRequired: 'none',
      outputCount: 1,
      message: 'Brainbase alive. env=test-env',
      data: {
        checkedAt: FIXED_ISO,
        workspaceId: 'ws-synthetic',
        projectId: 'proj-synthetic',
        workflowId: 'wf-synthetic',
        runId: 'run-synthetic'
      }
    });
  });

  it('calls the injected clock per invocation, not at construction time', async () => {
    const times = ['2026-03-01T00:00:00.000Z', '2026-03-01T00:00:01.000Z'];
    const clock = vi.fn(() => new Date(times.shift() as string));
    const handlers = createDefaultWorkflowHandlers({ clock });
    expect(clock).not.toHaveBeenCalled();
    const r1 = await handlers['brainbase-alive'](baseCtx);
    const r2 = await handlers['brainbase-alive'](baseCtx);
    expect(r1.data.checkedAt).toBe('2026-03-01T00:00:00.000Z');
    expect(r2.data.checkedAt).toBe('2026-03-01T00:00:01.000Z');
    expect(clock).toHaveBeenCalledTimes(2);
  });

  it('defaults to the system clock when no clock is injected', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2030-05-06T07:08:09.000Z'));
      const handlers = createDefaultWorkflowHandlers();
      const result = await handlers['brainbase-alive'](baseCtx);
      expect(result.data.checkedAt).toBe('2030-05-06T07:08:09.000Z');
    } finally {
      vi.useRealTimers();
    }
  });

  it('propagates clock errors from the handler (rejects)', async () => {
    const handlers = createDefaultWorkflowHandlers({ clock: () => { throw new Error('clock-down'); } });
    await expect(handlers['brainbase-alive'](baseCtx)).rejects.toThrow('clock-down');
    await expect(handlers['manual-placeholder'](baseCtx, { name: 'W' })).rejects.toThrow('clock-down');
  });

  it('rejects when the clock returns a non-Date value', async () => {
    const handlers = createDefaultWorkflowHandlers({ clock: () => '2026-01-01' as unknown as Date });
    await expect(handlers['brainbase-alive'](baseCtx)).rejects.toThrow(TypeError);
  });

  it('manual-placeholder records without human step resolution', async () => {
    const handlers = createDefaultWorkflowHandlers({ clock: fixedClock });
    const result = await handlers['manual-placeholder'](baseCtx, { name: 'Manual Flow' });
    expect(result).toEqual({
      status: 'success',
      closureState: 'closed',
      actionRequired: 'none',
      outputCount: 1,
      message: 'Manual Flow recorded',
      data: {
        workflowId: 'wf-synthetic',
        projectId: 'proj-synthetic',
        humanStepResolution: null,
        recordedAt: FIXED_ISO
      }
    });
  });

  it('manual-placeholder reports resume after a human step resolution', async () => {
    const handlers = createDefaultWorkflowHandlers({ clock: fixedClock });
    const resolution = { resolution: 'approved', stepId: 'step-1' };
    const result = await handlers['manual-placeholder'](
      { ...baseCtx, humanStepResolution: resolution },
      { name: 'Manual Flow' }
    );
    expect(result.message).toBe('Manual Flow resumed after human step approved');
    expect(result.data.humanStepResolution).toBe(resolution);
    expect(result.data.recordedAt).toBe(FIXED_ISO);
  });

  it('manual-placeholder treats falsy humanStepResolution as absent', async () => {
    const handlers = createDefaultWorkflowHandlers({ clock: fixedClock });
    const result = await handlers['manual-placeholder'](
      { ...baseCtx, humanStepResolution: null },
      { name: 'Manual Flow' }
    );
    expect(result.message).toBe('Manual Flow recorded');
    expect(result.data.humanStepResolution).toBeNull();
  });
});

function createStubRepository(initial: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial));
  const calls: string[] = [];
  const repository = {
    calls,
    store,
    transaction: vi.fn((fn: () => unknown) => {
      calls.push('transaction:start');
      const out = fn();
      calls.push('transaction:end');
      return out;
    }),
    getWorkflow: vi.fn((id: string) => {
      calls.push(`get:${id}`);
      return store.get(id) ?? null;
    }),
    upsertWorkflow: vi.fn((wf: { id: string }) => {
      calls.push(`upsert:${wf.id}`);
      store.set(wf.id, wf);
    })
  };
  return repository;
}

describe('AutomationRuntimeDefaultsService', () => {
  it('stores injected repository and factory', () => {
    const repository = createStubRepository();
    const factory = () => createBrainbaseAliveWorkflow();
    const service = new AutomationRuntimeDefaultsService({ repository, createDefaultWorkflow: factory });
    expect(service.repository).toBe(repository);
    expect(service.createDefaultWorkflow).toBe(factory);
  });

  it('inserts the default workflow inside a transaction when missing', async () => {
    const repository = createStubRepository();
    const factory = vi.fn(() => createBrainbaseAliveWorkflow({ projectId: 'proj-z' }));
    const service = new AutomationRuntimeDefaultsService({ repository, createDefaultWorkflow: factory });

    await service.ensure();

    expect(repository.transaction).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(repository.calls).toEqual([
      'transaction:start',
      'get:brainbase-alive',
      'upsert:brainbase-alive',
      'transaction:end'
    ]);
    expect((repository.store.get('brainbase-alive') as { project_id: string }).project_id).toBe('proj-z');
  });

  it('does not upsert or call the factory when the workflow already exists', async () => {
    const existing = { id: 'brainbase-alive', name: 'existing' };
    const repository = createStubRepository({ 'brainbase-alive': existing });
    const factory = vi.fn(() => createBrainbaseAliveWorkflow());
    const service = new AutomationRuntimeDefaultsService({ repository, createDefaultWorkflow: factory });

    await service.ensure();

    expect(factory).not.toHaveBeenCalled();
    expect(repository.upsertWorkflow).not.toHaveBeenCalled();
    expect(repository.store.get('brainbase-alive')).toBe(existing);
  });

  it('is idempotent across repeated ensure calls', async () => {
    const repository = createStubRepository();
    const factory = vi.fn(() => createBrainbaseAliveWorkflow());
    const service = new AutomationRuntimeDefaultsService({ repository, createDefaultWorkflow: factory });

    await service.ensure();
    await service.ensure();

    expect(repository.transaction).toHaveBeenCalledTimes(2);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(repository.upsertWorkflow).toHaveBeenCalledTimes(1);
  });

  it('returns the transaction result and propagates transaction errors', async () => {
    const repository = {
      transaction: vi.fn(() => 'tx-result'),
      getWorkflow: vi.fn(),
      upsertWorkflow: vi.fn()
    };
    const service = new AutomationRuntimeDefaultsService({ repository, createDefaultWorkflow: vi.fn() });
    await expect(service.ensure()).resolves.toBe('tx-result');

    const failing = {
      transaction: vi.fn(() => { throw new Error('tx-failed'); }),
      getWorkflow: vi.fn(),
      upsertWorkflow: vi.fn()
    };
    const failingService = new AutomationRuntimeDefaultsService({ repository: failing, createDefaultWorkflow: vi.fn() });
    await expect(failingService.ensure()).rejects.toThrow('tx-failed');
  });

  it('propagates factory errors without upserting', async () => {
    const repository = createStubRepository();
    const service = new AutomationRuntimeDefaultsService({
      repository,
      createDefaultWorkflow: () => { throw new Error('factory-failed'); }
    });
    await expect(service.ensure()).rejects.toThrow('factory-failed');
    expect(repository.upsertWorkflow).not.toHaveBeenCalled();
  });
});
