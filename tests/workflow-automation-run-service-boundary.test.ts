import { describe, expect, it } from 'vitest';

import {
  AutomationRunService,
  createAutomationRunService,
  type AutomationReceiptPort,
  type AutomationRunClaim,
  type AutomationRunPhase,
  type AutomationRunPorts,
  type AutomationRunRequest,
  type AutomationRunStorePort,
  type AutomationRunStoredState,
  type AutomationRunnerPort,
  type AutomationWorkflowLifecyclePort
} from '../src/automation-run.js';
import { createRunReceiptIdentity } from '../src/run-receipt.js';
import type { NormalizedRunReceipt } from '../src/run-receipt.js';

// Boundary tests for the workflow automation run service. Every port is an
// in-memory stub, so the file needs no filesystem, cwd change, or module mock.

const PROJECT_ID = 'boundary-project';
const SOURCE_TYPE = 'github_actions';

function makeReceipt(externalRunId: string) {
  const workflowId = `${SOURCE_TYPE}:boundary-workflow`;
  const identity = createRunReceiptIdentity({
    projectId: PROJECT_ID,
    sourceType: SOURCE_TYPE,
    externalRunId,
    sourceWorkflowId: workflowId
  });
  return {
    contract_version: 'run_receipt.v1',
    source: { type: SOURCE_TYPE, workflow_id: workflowId, runtime_target: 'test' },
    run: {
      project_id: PROJECT_ID,
      external_run_id: externalRunId,
      status: 'success',
      evidence_state: 'confirmed',
      started_at: '2026-12-01T09:00:00+09:00',
      finished_at: '2026-12-01T09:01:00+09:00',
      evidence_refs: [{ kind: 'log_ref', ref: 'test:run' }]
    },
    delivery: {
      idempotency_key: identity.idempotency_key,
      attempt: 1,
      sent_at: '2026-12-01T09:01:01+09:00'
    }
  };
}

function hostPorts() {
  return {
    storageRoot: { resolve: () => '/in-memory/storage' },
    clock: { now: () => new Date('2026-12-01T00:00:00.000Z') },
    tenant: { resolve: () => 'tenant-a' },
    identity: {
      resolve: ({ tenantId }: { tenantId: string }) => ({
        tenantId,
        organizationId: 'org-a',
        actorId: 'actor-a'
      })
    },
    auth: { authorize: () => true as const },
    graph: { resolve: () => ({ graphRevision: 'rev-1' }) }
  };
}

function baseRequest(overrides: Partial<AutomationRunRequest> = {}): AutomationRunRequest {
  return {
    workflowId: 'boundary-workflow',
    automationId: 'boundary-automation',
    projectId: PROJECT_ID,
    organizationId: 'org-a',
    actorId: 'actor-a',
    externalRunId: 'run-1',
    ...overrides
  };
}

type StoredRecord = {
  status: 'in_progress' | 'retryable' | 'uncertain' | 'completed';
  phase: AutomationRunPhase;
  fingerprint: string;
  operation: string;
  claimToken?: string;
  attempt: number;
  payload?: unknown;
  normalized?: NormalizedRunReceipt;
  runnerResult?: unknown;
  persistedReceipt?: unknown;
};

/** Minimal atomic in-memory run store that records each call it receives. */
function memoryRunStore() {
  const records = new Map<string, StoredRecord>();
  const calls: string[] = [];
  const releases: Array<{ outcome: string; phase: AutomationRunPhase }> = [];
  let sequence = 0;

  const owned = (key: string, claimToken: string) => {
    const record = records.get(key);
    if (!record || record.status !== 'in_progress' || record.claimToken !== claimToken) {
      throw new Error(`claim token mismatch for ${key}`);
    }
    return record;
  };

  const store: AutomationRunStorePort = {
    claim: ({ key, fingerprint, operation }): AutomationRunClaim => {
      calls.push('claim');
      const existing = records.get(key);
      if (existing && (existing.fingerprint !== fingerprint || existing.operation !== operation)) {
        return { status: 'conflict', reason: 'identity_mismatch', phase: existing.phase };
      }
      if (existing?.status === 'completed') {
        return { status: 'replay', payload: existing.payload, phase: 'completed' };
      }
      if (existing?.status === 'uncertain') {
        return { status: 'conflict', reason: 'uncertain', phase: existing.phase };
      }
      if (existing?.status === 'in_progress') {
        return { status: 'in_progress', attempt: existing.attempt, phase: 'claimed' };
      }
      const attempt = (existing?.attempt ?? 0) + 1;
      const claimToken = `claim-${++sequence}`;
      records.set(key, { status: 'in_progress', phase: 'claimed', fingerprint, operation, claimToken, attempt });
      return { status: 'claimed', claimToken, attempt, phase: 'claimed' };
    },
    markRunnerStarted: ({ key, claimToken }) => {
      calls.push('markRunnerStarted');
      owned(key, claimToken).phase = 'runner_started';
    },
    markReceiptPersisted: ({ key, claimToken, payload, normalized, runnerResult, persistedReceipt }) => {
      calls.push('markReceiptPersisted');
      Object.assign(owned(key, claimToken), {
        phase: 'receipt_persisted',
        payload,
        normalized,
        runnerResult,
        persistedReceipt
      });
    },
    complete: ({ key, claimToken }) => {
      calls.push('complete');
      Object.assign(owned(key, claimToken), { status: 'completed', phase: 'completed' });
    },
    release: ({ key, claimToken, outcome, phase }) => {
      calls.push(`release:${outcome}`);
      releases.push({ outcome, phase });
      const record = records.get(key);
      if (record && record.claimToken === claimToken) {
        record.status = outcome;
        record.phase = phase;
      }
    },
    read: ({ key }): AutomationRunStoredState => {
      calls.push('read');
      const record = records.get(key);
      if (!record) return { status: 'missing', phase: 'unknown' };
      if (record.status === 'completed') {
        return {
          status: 'completed',
          phase: 'completed',
          payload: record.payload,
          normalized: record.normalized,
          runnerResult: record.runnerResult,
          persistedReceipt: record.persistedReceipt
        };
      }
      return {
        status: record.status,
        phase: record.phase === 'completed' ? 'unknown' : record.phase,
        attempt: record.attempt
      };
    }
  };
  return { store, records, calls, releases };
}

/** In-memory receipt port whose query lists receipts for the requested run id. */
function memoryReceiptPort() {
  const persisted: NormalizedRunReceipt[] = [];
  const port: AutomationReceiptPort = {
    persist: ({ normalized }) => {
      persisted.push(normalized);
      return { stored: normalized.run.external_run_id };
    },
    query: ({ request }) => persisted
      .filter((entry) => entry.run.external_run_id === request.externalRunId)
      .map((entry) => entry.run.external_run_id)
  };
  return { port, persisted };
}

function countingRunner(overrides: Partial<AutomationRunnerPort> = {}) {
  const idempotencyKeys: string[] = [];
  let calls = 0;
  const runner: AutomationRunnerPort = {
    start: ({ request, idempotencyKey }) => {
      calls += 1;
      idempotencyKeys.push(idempotencyKey);
      return { receipt: makeReceipt(request.externalRunId), result: { calls } };
    },
    ...overrides
  };
  return { runner, idempotencyKeys, get calls() { return calls; } };
}

function buildService(options: {
  runner?: AutomationRunnerPort;
  runStore?: AutomationRunStorePort;
  receipt?: AutomationReceiptPort;
  lifecycle?: AutomationWorkflowLifecyclePort;
} = {}) {
  const memory = memoryRunStore();
  const receipts = memoryReceiptPort();
  const runner = countingRunner();
  const ports: AutomationRunPorts = {
    ...hostPorts(),
    runner: options.runner ?? runner.runner,
    receipt: options.receipt ?? receipts.port,
    runStore: options.runStore ?? memory.store,
    ...(options.lifecycle ? { lifecycle: options.lifecycle } : {})
  };
  return { service: new AutomationRunService(ports), memory, receipts, runner };
}

describe('AutomationRunService port validation', () => {
  it('rejects a run store that lacks any phase checkpoint method', () => {
    const { store } = memoryRunStore();
    const { markReceiptPersisted: _omitted, ...partial } = store;
    expect(() => new AutomationRunService({
      ...hostPorts(),
      runner: countingRunner().runner,
      receipt: memoryReceiptPort().port,
      runStore: partial as unknown as AutomationRunStorePort
    })).toThrow('automation runStore port with atomic claim');
  });

  it('rejects a runner without start and a non-function lifecycle hook', () => {
    const { store } = memoryRunStore();
    const base = { ...hostPorts(), receipt: memoryReceiptPort().port, runStore: store };
    expect(() => new AutomationRunService({
      ...base,
      runner: {} as unknown as AutomationRunnerPort
    })).toThrow('automation runner port with start is required');
    expect(() => new AutomationRunService({
      ...base,
      runner: countingRunner().runner,
      lifecycle: { transition: 'not-a-function' } as unknown as AutomationWorkflowLifecyclePort
    })).toThrow('automation lifecycle port transition must be a function');
  });

  it('createAutomationRunService returns a service instance', () => {
    const { store } = memoryRunStore();
    const service = createAutomationRunService({
      ...hostPorts(),
      runner: countingRunner().runner,
      receipt: memoryReceiptPort().port,
      runStore: store
    });
    expect(service).toBeInstanceOf(AutomationRunService);
  });
});

describe('AutomationRunService run registration', () => {
  it('rejects blank workflowId or externalRunId before touching the run store', async () => {
    const { service, memory, runner } = buildService();
    await expect(service.start(baseRequest({ workflowId: '  ' })))
      .rejects.toThrow('workflowId must be a non-empty string');
    await expect(service.start(baseRequest({ externalRunId: '' })))
      .rejects.toThrow('externalRunId must be a non-empty string');
    expect(memory.calls).toEqual([]);
    expect(runner.calls).toBe(0);
  });

  it('refuses to register a run whose namespace projectId is not explicit', async () => {
    const { service, memory } = buildService();
    await expect(service.start(baseRequest({ projectId: undefined })))
      .rejects.toThrow('automation run namespace projectId must be explicit');
    expect(memory.calls).toEqual([]);
  });

  it('walks the store through every phase in order and records a completed run', async () => {
    const { service, memory, runner, receipts } = buildService();
    const result = await service.start(baseRequest());

    expect(memory.calls).toEqual(['claim', 'markRunnerStarted', 'markReceiptPersisted', 'complete', 'read']);
    expect(memory.releases).toEqual([]);
    const [record] = [...memory.records.values()];
    expect(record).toMatchObject({ status: 'completed', phase: 'completed', attempt: 1, operation: 'automation.start' });
    expect(result.replayed).toBeUndefined();
    expect(result.normalizedReceipt.run.external_run_id).toBe('run-1');
    expect(result.runnerResult).toEqual({ calls: 1 });
    expect(result.persistedReceipt).toEqual({ stored: 'run-1' });
    expect(receipts.persisted).toHaveLength(1);
    expect(runner.idempotencyKeys).toEqual([`automation-run:${record.fingerprint}`]);
  });

  it('replays a completed run without invoking the runner a second time', async () => {
    const { service, runner, receipts } = buildService();
    await service.start(baseRequest());
    const replay = await service.run(baseRequest());

    expect(replay.replayed).toBe(true);
    expect(replay.normalizedReceipt.run.external_run_id).toBe('run-1');
    expect(runner.calls).toBe(1);
    expect(receipts.persisted).toHaveLength(1);
  });

  it('rejects the same externalRunId with a different payload as an identity conflict', async () => {
    const { service, runner } = buildService();
    await service.start(baseRequest({ payload: { value: 1 } }));
    await expect(service.start(baseRequest({ payload: { value: 2 } })))
      .rejects.toMatchObject({ code: 'automation_run_identity_conflict', status: 409, externalRunId: 'run-1' });
    expect(runner.calls).toBe(1);
  });

  it('registers distinct externalRunIds as independent store records', async () => {
    const { service, memory } = buildService();
    await service.start(baseRequest({ externalRunId: 'run-a' }));
    await service.start(baseRequest({ externalRunId: 'run-b' }));
    expect(memory.records.size).toBe(2);
  });
});

describe('AutomationRunService listing and unknown run ids', () => {
  it('lists only receipts for the requested run and returns an empty list for an unknown run id', async () => {
    const { service, memory } = buildService();
    await service.start(baseRequest({ externalRunId: 'run-a' }));
    await service.start(baseRequest({ externalRunId: 'run-b' }));
    const callsBefore = memory.calls.length;

    expect(await service.history(baseRequest({ externalRunId: 'run-a' }))).toEqual(['run-a']);
    expect(await service.getRun(baseRequest({ externalRunId: 'run-b' }))).toEqual(['run-b']);
    expect(await service.getRun(baseRequest({ externalRunId: 'does-not-exist' }))).toEqual([]);
    // Listing is read-only: it never claims or mutates the run store.
    expect(memory.calls.length).toBe(callsBefore);
  });

  it('rejects a history lookup with a blank run id', async () => {
    const { service } = buildService();
    await expect(service.history(baseRequest({ externalRunId: ' ' })))
      .rejects.toThrow('externalRunId must be a non-empty string');
  });

  it('fails a replay claim whose readback finds no record', async () => {
    const memory = memoryRunStore();
    const runStore: AutomationRunStorePort = {
      ...memory.store,
      claim: () => ({ status: 'replay', payload: null, phase: 'completed' })
    };
    const { service, runner } = buildService({ runStore });
    await expect(service.start(baseRequest({ externalRunId: 'ghost-run' })))
      .rejects.toThrow('automation runStore replay readback was not completed for ghost-run');
    expect(runner.calls).toBe(0);
  });

  it('reports an in-progress claim with a missing record as a conflict, not a fresh run', async () => {
    const memory = memoryRunStore();
    const runStore: AutomationRunStorePort = {
      ...memory.store,
      claim: () => ({ status: 'in_progress', phase: 'claimed' })
    };
    const { service, runner } = buildService({ runStore });
    await expect(service.start(baseRequest({ externalRunId: 'ghost-run' })))
      .rejects.toMatchObject({ code: 'automation_run_in_progress', status: 409, phase: 'unknown' });
    expect(runner.calls).toBe(0);
  });

  it('rejects malformed claim responses as an invalid store state', async () => {
    for (const claim of [null, { status: 'claimed', phase: 'claimed', claimToken: '  ' }, { status: 'weird' }]) {
      const memory = memoryRunStore();
      const runStore: AutomationRunStorePort = {
        ...memory.store,
        claim: () => claim as unknown as AutomationRunClaim
      };
      const { service, runner } = buildService({ runStore });
      await expect(service.start(baseRequest()))
        .rejects.toThrow('automation runStore claim returned an invalid state');
      expect(runner.calls).toBe(0);
    }
  });
});

describe('AutomationRunService state transition boundaries', () => {
  it('releases as retryable when the host checkpoint fails before the runner, then accepts a second attempt', async () => {
    let failCheckpoint = true;
    const { service, memory, runner } = buildService({
      lifecycle: {
        checkpoint: () => {
          if (failCheckpoint) throw new Error('checkpoint unavailable');
        }
      }
    });

    await expect(service.start(baseRequest())).rejects.toThrow('checkpoint unavailable');
    expect(memory.releases).toEqual([{ outcome: 'retryable', phase: 'retryable' }]);
    expect(runner.calls).toBe(0);

    failCheckpoint = false;
    const result = await service.start(baseRequest());
    expect(result.normalizedReceipt.run.external_run_id).toBe('run-1');
    expect([...memory.records.values()][0]).toMatchObject({ status: 'completed', attempt: 2 });
    expect(runner.calls).toBe(1);
  });

  it('fails closed as uncertain when the runner-started marker cannot be written', async () => {
    const memory = memoryRunStore();
    const runStore: AutomationRunStorePort = {
      ...memory.store,
      markRunnerStarted: () => { throw new Error('marker write lost'); }
    };
    const { service, runner } = buildService({ runStore });

    await expect(service.start(baseRequest())).rejects.toThrow('marker write lost');
    expect(memory.releases).toEqual([{ outcome: 'uncertain', phase: 'unknown' }]);
    expect(runner.calls).toBe(0);
    await expect(service.start(baseRequest()))
      .rejects.toMatchObject({ code: 'automation_run_uncertain', status: 409, phase: 'unknown' });
  });

  it('fails closed as uncertain at runner_started when the runner returns no receipt', async () => {
    const { service, memory } = buildService({
      runner: { start: () => ({ result: 'no receipt' }) as never }
    });
    await expect(service.start(baseRequest()))
      .rejects.toThrow('automation runner automation.start must return a receipt');
    expect(memory.releases).toEqual([{ outcome: 'uncertain', phase: 'runner_started' }]);
  });

  it('treats a completion readback that is not completed as uncertain', async () => {
    const memory = memoryRunStore();
    const runStore: AutomationRunStorePort = {
      ...memory.store,
      read: () => ({ status: 'in_progress', phase: 'receipt_persisted' })
    };
    const { service } = buildService({ runStore });
    await expect(service.start(baseRequest()))
      .rejects.toMatchObject({ code: 'automation_run_uncertain', phase: 'receipt_persisted' });
    expect(memory.releases).toEqual([{ outcome: 'uncertain', phase: 'unknown' }]);
  });

  it('emits lifecycle transitions in the documented order', async () => {
    const transitions: string[] = [];
    const { service } = buildService({
      lifecycle: {
        transition: ({ from, to }) => { transitions.push(`${from}->${to}`); }
      }
    });
    await service.start(baseRequest());
    expect(transitions).toEqual([
      'claimed->runner_started',
      'runner_started->receipt_persisted',
      'receipt_persisted->completed'
    ]);
  });

  it('stops before claiming when lookup or a gate denies the run', async () => {
    const denied = [
      { lifecycle: { lookup: () => null }, code: 'automation_workflow_lookup_failed' },
      {
        lifecycle: { lookup: () => ({ id: 'wf' }), designGate: () => ({ allowed: false, reason: 'unsafe step' }) },
        code: 'automation_workflow_design_gate_denied'
      },
      { lifecycle: { humanGate: () => false }, code: 'automation_workflow_human_gate_denied' }
    ] satisfies Array<{ lifecycle: AutomationWorkflowLifecyclePort; code: string }>;

    for (const { lifecycle, code } of denied) {
      const { service, memory, runner } = buildService({ lifecycle });
      await expect(service.start(baseRequest())).rejects.toMatchObject({ code, status: 409 });
      expect(memory.calls).toEqual([]);
      expect(runner.calls).toBe(0);
    }

    const { service } = buildService({
      lifecycle: { designGate: () => ({ allowed: false, reason: 'unsafe step' }) }
    });
    await expect(service.start(baseRequest()))
      .rejects.toThrow('automation_workflow_design_gate_denied: unsafe step');
  });
});

describe('AutomationRunService retry boundaries', () => {
  it('requires a non-empty previousRunId and a retry port', async () => {
    const { service } = buildService();
    await expect(service.retry(baseRequest(), '  ')).rejects.toThrow('previousRunId must be a non-empty string');
    await expect(service.rerun(baseRequest(), 'run-0')).rejects.toThrow('automation runner retry port is required');
  });

  it('registers a retry under its own operation key, separate from the original start', async () => {
    const retryInputs: string[] = [];
    const { service, memory } = buildService({
      runner: {
        start: ({ request }) => ({ receipt: makeReceipt(request.externalRunId) }),
        retry: ({ request, previousRunId }) => {
          retryInputs.push(previousRunId);
          return { receipt: makeReceipt(request.externalRunId) };
        }
      }
    });

    await service.start(baseRequest());
    const retried = await service.retry(baseRequest(), 'run-0');

    expect(retried.normalizedReceipt.run.external_run_id).toBe('run-1');
    expect(retryInputs).toEqual(['run-0']);
    const operations = [...memory.records.values()].map((record) => record.operation).sort();
    expect(operations).toEqual(['automation.retry', 'automation.start']);
  });
});
