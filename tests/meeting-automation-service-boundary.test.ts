/**
 * Boundary tests for the meeting automation orchestration core.
 *
 * The orchestration lives in `src/meeting-automation-runtime.ts`
 * (`runMeetingAutomationRuntime` and `runMeetingDraftGeneration`). All host
 * ports are in-memory stubs over synthetic data: no network, database or auth.
 */
import { describe, expect, it } from 'vitest';

import { MEETING_REVIEW_HUMAN_STEP_DEFINITIONS, MEETING_REVIEW_OUTPUT_DEFINITIONS } from '../src/meeting-automation.js';
import {
  MeetingAutomationRuntimeError,
  runMeetingAutomationRuntime,
  runMeetingDraftGeneration,
  type MeetingAutomationRuntimeClaimRequest,
  type MeetingAutomationRuntimeExecution,
  type MeetingAutomationRuntimeInput,
  type MeetingAutomationRuntimePorts,
  type MeetingAutomationRuntimeRecord,
  type MeetingDraftGenerationContext,
  type MeetingDraftGenerationInput,
  type MeetingDraftGenerationPorts,
  type MeetingDraftGenerationReceipt,
} from '../src/meeting-automation-runtime.js';

const ORG = 'org-boundary';
const PROJECT = 'project-boundary';

function loopIntentIds(): Record<string, string> {
  const ids: Record<string, string> = {};
  for (const definition of [...MEETING_REVIEW_OUTPUT_DEFINITIONS, ...MEETING_REVIEW_HUMAN_STEP_DEFINITIONS]) {
    ids[definition.loop_intent_key] = `intent-${definition.loop_intent_key}`;
  }
  return ids;
}

function reviewPackage(overrides: Record<string, unknown> = {}) {
  return {
    meeting_note_summary: { title: 'Synthetic weekly sync' },
    task_candidates: [{ title: 'Draft the proposal', owner_hint: 'owner@example.test' }],
    decision_candidates: [{ title: 'Adopt the new review cadence', decision_type: 'policy' }],
    follow_up_draft: { body: 'Thanks for joining.' },
    promotion_candidates: [{ title: 'Promotion candidate' }],
    loop_intent_ids: loopIntentIds(),
    ...overrides,
  };
}

function runtimeInput(overrides: Partial<MeetingAutomationRuntimeInput> & Record<string, unknown> = {}): MeetingAutomationRuntimeInput {
  return {
    org_id: ORG,
    project_id: PROJECT,
    review_package: reviewPackage() as MeetingAutomationRuntimeInput['review_package'],
    loop_intent_repository: {
      getLoopIntent(id: string) {
        return { id, org_id: ORG, project_id: PROJECT };
      },
    },
    ...overrides,
  } as MeetingAutomationRuntimeInput;
}

interface StubLedgerOptions {
  save?: (record: MeetingAutomationRuntimeRecord) => Promise<MeetingAutomationRuntimeRecord | void>;
  readback?: (recordId: string) => Promise<MeetingAutomationRuntimeRecord | null>;
  findByIdempotencyKey?: (key: string) => Promise<MeetingAutomationRuntimeRecord | null>;
}

function stubRuntime(options: StubLedgerOptions = {}) {
  const records = new Map<string, MeetingAutomationRuntimeRecord>();
  const executions = new Map<string, MeetingAutomationRuntimeExecution>();
  const calls: string[] = [];
  const claims: MeetingAutomationRuntimeClaimRequest[] = [];
  const ledger: MeetingAutomationRuntimePorts['ledger'] = {
    claimOrReplay: async (request) => {
      calls.push('claim');
      claims.push(request);
      const replay = executions.get(request.idempotency_key);
      if (replay) return { status: 'replayed', execution: replay };
      const execution = await request.execute();
      executions.set(request.idempotency_key, execution);
      return { status: 'persisted', execution };
    },
    save: async (record) => {
      calls.push('save');
      if (options.save) return options.save(record);
      records.set(record.record_id, record);
      return record;
    },
    readback: async (recordId) => {
      calls.push('readback');
      if (options.readback) return options.readback(recordId);
      return records.get(recordId) ?? null;
    },
  };
  if (options.findByIdempotencyKey) {
    ledger.findByIdempotencyKey = async (key) => {
      calls.push('find');
      return options.findByIdempotencyKey!(key);
    };
  }
  return { ledger, records, executions, calls, claims };
}

async function captureError(promise: Promise<unknown>): Promise<Error & { code?: string; details?: Record<string, unknown> }> {
  try {
    await promise;
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new Error('expected the promise to reject');
}

describe('runMeetingAutomationRuntime: happy path through stub ports', () => {
  it('normalizes, persists in waiting_human, reads back, and derives a scoped idempotency key', async () => {
    const stub = stubRuntime();
    const result = await runMeetingAutomationRuntime(runtimeInput({
      org_id: `  ${ORG}  `,
      project_id: ` ${PROJECT}`,
      actor_id: 'actor-1',
    }), {
      ledger: stub.ledger,
      now: () => new Date('2026-12-01T00:00:00.000Z'),
      prepareWorkflow: async (input) => ({ workflow_id: 'wf-1', key: input.idempotency_key }),
    });

    expect(result.status).toBe('persisted');
    expect(result.idempotent).toBe(false);
    expect(result.attempts).toBe(1);
    expect(result.readback).toEqual(result.record);
    expect(result.knowledge).toBeNull();
    expect(result.record).toMatchObject({
      org_id: ORG,
      project_id: PROJECT,
      state: 'waiting_human',
      created_at: '2026-12-01T00:00:00.000Z',
      actor_id: 'actor-1',
    });
    expect(result.record.record_id).toBe(`mrev_${result.record.fingerprint.slice(0, 32)}`);
    expect(result.record.idempotency_key).toBe(`meeting-review:${ORG}:${PROJECT}:${result.record.fingerprint}`);
    expect(result.record.input_fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(result.workflow).toEqual({ workflow_id: 'wf-1', key: result.record.idempotency_key });
    expect(stub.claims[0]?.scope).toEqual({ org_id: ORG, project_id: PROJECT });
    expect(new Set(result.record.verified_loop_intents)).toEqual(new Set(Object.values(loopIntentIds())));
    const followUp = (result.record.review_package as Record<string, unknown>).follow_up_draft as Record<string, unknown>;
    expect(followUp).toMatchObject({ status: 'draft_only', external_send_required_approval: true });
    expect(stub.calls).toEqual(['claim', 'save', 'readback']);
  });

  it('produces the same fingerprint for the same input and replays without re-running the workflow', async () => {
    const stub = stubRuntime();
    let prepareCalls = 0;
    const ports: MeetingAutomationRuntimePorts = {
      ledger: stub.ledger,
      prepareWorkflow: async () => {
        prepareCalls += 1;
        return { workflow_id: 'wf-once' };
      },
    };
    const first = await runMeetingAutomationRuntime(runtimeInput(), ports);
    const second = await runMeetingAutomationRuntime(runtimeInput(), ports);
    expect(second.status).toBe('replayed');
    expect(second.idempotent).toBe(true);
    expect(second.attempts).toBe(0);
    expect(second.workflow).toBeNull();
    expect(second.record.record_id).toBe(first.record.record_id);
    expect(prepareCalls).toBe(1);
  });

  it('applies resolved owners to the persisted package and keeps the input fingerprint pre-resolution', async () => {
    const stub = stubRuntime();
    const withoutOwner = await runMeetingAutomationRuntime(runtimeInput(), { ledger: stubRuntime().ledger });
    const result = await runMeetingAutomationRuntime(runtimeInput(), {
      ledger: stub.ledger,
      resolveTaskOwners: async (input, context) => {
        expect(context).toEqual({ org_id: ORG, project_id: PROJECT });
        const tasks = input.task_candidates as Record<string, unknown>[];
        return { task_candidates: tasks.map((task) => ({ ...task, owner_hint: 'resolved-owner' })) };
      },
    });
    const tasks = (result.record.review_package as Record<string, unknown>).task_candidates as Record<string, unknown>[];
    expect(tasks[0]?.owner_hint).toBe('resolved-owner');
    expect(result.record.input_fingerprint).toBe(withoutOwner.record.input_fingerprint);
    expect(result.record.fingerprint).not.toBe(withoutOwner.record.fingerprint);
  });
});

describe('runMeetingAutomationRuntime: missing or malformed input', () => {
  it.each([
    ['org_id', { org_id: '' }],
    ['org_id', { org_id: '   ' }],
    ['project_id', { project_id: undefined }],
    ['project_id', { project_id: 42 }],
  ])('rejects a missing %s with invalid_scope before any port runs', async (field, override) => {
    const stub = stubRuntime();
    const error = await captureError(runMeetingAutomationRuntime(runtimeInput(override as Record<string, unknown>), { ledger: stub.ledger }));
    expect(error).toBeInstanceOf(MeetingAutomationRuntimeError);
    expect(error.code).toBe('invalid_scope');
    expect(error.details).toEqual({ field });
    expect(stub.calls).toEqual([]);
  });

  it('rejects missing ledger ports with invalid_ports', async () => {
    const stub = stubRuntime();
    await expect(runMeetingAutomationRuntime(runtimeInput(), {} as MeetingAutomationRuntimePorts))
      .rejects.toMatchObject({ code: 'invalid_ports' });
    await expect(runMeetingAutomationRuntime(runtimeInput(), {
      ledger: { ...stub.ledger, save: undefined },
    } as unknown as MeetingAutomationRuntimePorts)).rejects.toMatchObject({ code: 'invalid_ports' });
    await expect(runMeetingAutomationRuntime(runtimeInput(), {
      ledger: { ...stub.ledger, claimOrReplay: undefined },
    } as unknown as MeetingAutomationRuntimePorts)).rejects.toMatchObject({ code: 'invalid_ports' });
    await expect(runMeetingAutomationRuntime(runtimeInput(), {
      ledger: { ...stub.ledger, readback: undefined },
    } as unknown as MeetingAutomationRuntimePorts)).rejects.toMatchObject({ code: 'invalid_ports' });
    expect(stub.calls).toEqual([]);
  });

  it.each([
    ['task_candidates missing', { task_candidates: undefined }],
    ['decision candidate without title', { decision_candidates: [{ decision_type: 'policy' }] }],
    ['task candidate that is not an object', { task_candidates: ['just text'] }],
    ['promotion_candidates missing', { promotion_candidates: null }],
    ['loop_intent_ids not an object', { loop_intent_ids: ['intent'] }],
    ['loop_intent_ids missing a required key', { loop_intent_ids: { transcript_to_meeting_note: 'intent-only-one' } }],
  ])('rejects a review package with %s before claiming', async (_label, override) => {
    const stub = stubRuntime();
    const error = await captureError(runMeetingAutomationRuntime(runtimeInput({
      review_package: reviewPackage(override) as MeetingAutomationRuntimeInput['review_package'],
    }), { ledger: stub.ledger }));
    expect(error.code).toBe('validation_error');
    expect(stub.calls).toEqual([]);
  });

  it('rejects loop intents that are unknown or belong to another project', async () => {
    const stub = stubRuntime();
    await expect(runMeetingAutomationRuntime(runtimeInput({
      loop_intent_repository: { getLoopIntent: () => null },
    }), { ledger: stub.ledger })).rejects.toMatchObject({ code: 'validation_error' });
    await expect(runMeetingAutomationRuntime(runtimeInput({
      loop_intent_repository: { getLoopIntent: (id: string) => ({ id, org_id: ORG, project_id: 'other-project' }) },
    }), { ledger: stub.ledger })).rejects.toMatchObject({
      code: 'validation_error',
      details: expect.objectContaining({ state_transition: 'blocked_loop_intent_mismatch' }),
    });
    expect(stub.calls).toEqual([]);
  });
});

describe('runMeetingAutomationRuntime: failure and retry boundaries', () => {
  it('retries a retryable save failure and reports the attempt count', async () => {
    let attempts = 0;
    const stub = stubRuntime({
      save: async (record) => {
        attempts += 1;
        if (attempts < 3) throw Object.assign(new Error('transient'), { retryable: true });
        stub.records.set(record.record_id, record);
        return record;
      },
    });
    const result = await runMeetingAutomationRuntime(runtimeInput(), { ledger: stub.ledger, max_attempts: 3 });
    expect(result.attempts).toBe(3);
    expect(result.status).toBe('persisted');
  });

  it('does not retry a non-retryable save failure and surfaces the original error', async () => {
    let attempts = 0;
    const stub = stubRuntime({
      save: async () => {
        attempts += 1;
        throw new Error('permanent ledger failure');
      },
    });
    await expect(runMeetingAutomationRuntime(runtimeInput(), { ledger: stub.ledger, max_attempts: 5 }))
      .rejects.toThrow('permanent ledger failure');
    expect(attempts).toBe(1);
    expect(stub.calls).not.toContain('readback');
  });

  it('honours is_retryable over the error flag and clamps max_attempts into 1..5', async () => {
    const run = async (maxAttempts: number) => {
      let attempts = 0;
      const stub = stubRuntime({
        save: async () => {
          attempts += 1;
          throw new Error('always failing');
        },
      });
      await expect(runMeetingAutomationRuntime(runtimeInput(), {
        ledger: stub.ledger,
        max_attempts: maxAttempts,
        is_retryable: () => true,
      })).rejects.toThrow('always failing');
      return attempts;
    };
    expect(await run(99)).toBe(5);
    expect(await run(0)).toBe(1);
    expect(await run(2)).toBe(2);
  });

  it('does not save when prepareWorkflow fails inside the claim', async () => {
    const stub = stubRuntime();
    await expect(runMeetingAutomationRuntime(runtimeInput(), {
      ledger: stub.ledger,
      prepareWorkflow: async () => {
        throw new Error('workflow host unavailable');
      },
    })).rejects.toThrow('workflow host unavailable');
    expect(stub.calls).toEqual(['claim']);
    expect(stub.records.size).toBe(0);
  });

  it('fails with readback_mismatch when the durable readback is missing or differs, and skips the knowledge bridge', async () => {
    let bridgeCalls = 0;
    const bridgePorts = {
      bridgeKnowledge: async () => {
        bridgeCalls += 1;
        return { ok: true };
      },
      runOnce: async <T>(_key: string, effect: () => T | Promise<T>) => effect(),
    };
    const missing = stubRuntime({ readback: async () => null });
    await expect(runMeetingAutomationRuntime(runtimeInput(), { ledger: missing.ledger, ...bridgePorts }))
      .rejects.toMatchObject({ code: 'readback_mismatch' });

    const differing = stubRuntime({
      readback: async (recordId) => ({ ...differing.records.get(recordId)!, fingerprint: 'tampered' }),
    });
    await expect(runMeetingAutomationRuntime(runtimeInput(), { ledger: differing.ledger, ...bridgePorts }))
      .rejects.toMatchObject({ code: 'readback_mismatch' });
    expect(bridgeCalls).toBe(0);
  });

  it('rejects a claim that returns an execution for a different input package', async () => {
    const stub = stubRuntime();
    const ledger: MeetingAutomationRuntimePorts['ledger'] = {
      ...stub.ledger,
      claimOrReplay: async (request) => {
        const execution = await request.execute();
        return {
          status: 'replayed',
          execution: { ...execution, record: { ...execution.record, input_fingerprint: 'other-input' } },
        };
      },
    };
    await expect(runMeetingAutomationRuntime(runtimeInput(), { ledger }))
      .rejects.toMatchObject({ code: 'idempotency_conflict' });
  });

  it('requires a durable runOnce port when a knowledge bridge is configured', async () => {
    const stub = stubRuntime();
    let bridgeCalls = 0;
    const error = await captureError(runMeetingAutomationRuntime(runtimeInput(), {
      ledger: stub.ledger,
      bridgeKnowledge: async () => {
        bridgeCalls += 1;
        return {};
      },
    }));
    expect(error.code).toBe('invalid_ports');
    expect(bridgeCalls).toBe(0);
    // Current behaviour: the port check happens after persistence, so the record is already saved.
    expect(stub.records.size).toBe(1);
  });

  it('runs the knowledge bridge once under a key derived from the idempotency key', async () => {
    const stub = stubRuntime();
    const effectKeys: string[] = [];
    const result = await runMeetingAutomationRuntime(runtimeInput({ idempotency_key: '  explicit-key  ' }), {
      ledger: stub.ledger,
      bridgeKnowledge: async (input) => ({ bridged: input.idempotency_key }),
      runOnce: async (key, effect) => {
        effectKeys.push(key);
        return effect();
      },
    });
    expect(result.record.idempotency_key).toBe('explicit-key');
    expect(effectKeys).toEqual(['meeting-review:explicit-key:knowledge-bridge']);
    expect(result.knowledge).toEqual({ bridged: 'explicit-key' });
  });
});

describe('runMeetingAutomationRuntime: early replay by explicit idempotency key', () => {
  async function persistedRecord(key: string) {
    const stub = stubRuntime();
    const result = await runMeetingAutomationRuntime(runtimeInput({ idempotency_key: key }), { ledger: stub.ledger });
    return result.record;
  }

  it('replays an existing record without owner resolution or claiming', async () => {
    const record = await persistedRecord('replay-key');
    let ownerCalls = 0;
    const stub = stubRuntime({
      findByIdempotencyKey: async () => record,
      readback: async () => record,
    });
    const result = await runMeetingAutomationRuntime(runtimeInput({ idempotency_key: 'replay-key' }), {
      ledger: stub.ledger,
      resolveTaskOwners: async () => {
        ownerCalls += 1;
        return {};
      },
    });
    expect(result).toMatchObject({ status: 'replayed', idempotent: true, attempts: 0, workflow: null });
    expect(result.record).toEqual(record);
    expect(ownerCalls).toBe(0);
    expect(stub.calls).toEqual(['find', 'readback']);
  });

  it('does not look up a replay when no explicit key is given', async () => {
    const stub = stubRuntime({ findByIdempotencyKey: async () => null });
    await runMeetingAutomationRuntime(runtimeInput({ idempotency_key: '   ' }), { ledger: stub.ledger });
    expect(stub.calls).not.toContain('find');
  });

  it('fails when the replayed record has no durable readback', async () => {
    const record = await persistedRecord('replay-key');
    const stub = stubRuntime({ findByIdempotencyKey: async () => record, readback: async () => null });
    const error = await captureError(runMeetingAutomationRuntime(runtimeInput({ idempotency_key: 'replay-key' }), { ledger: stub.ledger }));
    expect(error.code).toBe('readback_mismatch');
    expect(error.details).toEqual({ record_id: record.record_id });
    expect(stub.calls).not.toContain('claim');
  });

  it('rejects a replay whose stored input differs or whose key does not match', async () => {
    const record = await persistedRecord('replay-key');
    const differentInput = stubRuntime({ findByIdempotencyKey: async () => record, readback: async () => record });
    await expect(runMeetingAutomationRuntime(runtimeInput({
      idempotency_key: 'replay-key',
      review_package: reviewPackage({ meeting_note_summary: { title: 'Another meeting' } }) as MeetingAutomationRuntimeInput['review_package'],
    }), { ledger: differentInput.ledger })).rejects.toMatchObject({ code: 'idempotency_conflict' });

    const wrongKey = stubRuntime({
      findByIdempotencyKey: async () => record,
      readback: async () => ({ ...record, idempotency_key: 'someone-else' }),
    });
    await expect(runMeetingAutomationRuntime(runtimeInput({ idempotency_key: 'replay-key' }), { ledger: wrongKey.ledger }))
      .rejects.toMatchObject({ code: 'idempotency_conflict' });
    expect(differentInput.calls).not.toContain('claim');
    expect(wrongKey.calls).not.toContain('claim');
  });
});

function generationInput(overrides: Record<string, unknown> = {}): MeetingDraftGenerationInput {
  return {
    owner_id: 'owner-1',
    source_id: 'source-1',
    draft_id: 'draft-1',
    transcript_digest: 'digest-1',
    transcript: 'A: hello\nB: let us ship it',
    claim_token: 'claim-1',
    tenant_id: 'tenant-1',
    org_id: ORG,
    project_id: PROJECT,
    project_code: 'PRJ',
    channel_id: null,
    ...overrides,
  } as MeetingDraftGenerationInput;
}

function stubGeneration(overrides: Partial<MeetingDraftGenerationPorts<{ summary: string }>> = {}) {
  const calls: string[] = [];
  let stored: MeetingDraftGenerationReceipt | null = null;
  const context: MeetingDraftGenerationContext = {
    tenant_id: 'tenant-1',
    org_id: ORG,
    project_id: PROJECT,
    digest: 'context-digest',
    records: [],
  };
  const ports: MeetingDraftGenerationPorts<{ summary: string }> = {
    authorize: () => {
      calls.push('authorize');
      return true;
    },
    resolveContext: () => {
      calls.push('resolveContext');
      return context;
    },
    generate: () => {
      calls.push('generate');
      return { raw: 'output' };
    },
    validate: () => {
      calls.push('validate');
      return { valid: true, draft: { summary: 'Synthetic summary' } };
    },
    saveIfCurrent: (_input, _draft, receipt) => {
      calls.push('saveIfCurrent');
      stored = receipt;
      return receipt;
    },
    readback: () => {
      calls.push('readback');
      return stored;
    },
    ...overrides,
  };
  return { ports, calls, context };
}

describe('runMeetingDraftGeneration: boundaries', () => {
  it('runs authorize → context → generate → validate → save → readback and returns a stable receipt', async () => {
    const first = stubGeneration();
    const receipt = await runMeetingDraftGeneration(generationInput(), first.ports);
    expect(first.calls).toEqual(['authorize', 'resolveContext', 'generate', 'validate', 'saveIfCurrent', 'readback']);
    expect(receipt.input_fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(receipt.draft_fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.isFrozen(receipt)).toBe(true);
    const again = await runMeetingDraftGeneration(generationInput(), stubGeneration().ports);
    expect(again).toEqual(receipt);
  });

  it('passes a frozen copy of the input to host ports', async () => {
    let seen: MeetingDraftGenerationInput | null = null;
    const { ports } = stubGeneration({
      authorize: (input) => {
        seen = input;
        return true;
      },
    });
    const input = generationInput();
    await runMeetingDraftGeneration(input, ports);
    expect(seen).not.toBe(input);
    expect(Object.isFrozen(seen)).toBe(true);
  });

  it.each(['owner_id', 'source_id', 'draft_id', 'transcript_digest', 'transcript', 'claim_token',
    'tenant_id', 'org_id', 'project_id', 'project_code'])('rejects a blank %s with invalid_generation_input', async (field) => {
    const { ports, calls } = stubGeneration();
    await expect(runMeetingDraftGeneration(generationInput({ [field]: ' ' }), ports))
      .rejects.toMatchObject({ code: 'invalid_generation_input', message: `${field} is required` });
    expect(calls).toEqual([]);
  });

  it.each([[''], [undefined], [7]])('rejects channel_id=%j (must be a channel or null)', async (channel) => {
    const { ports } = stubGeneration();
    await expect(runMeetingDraftGeneration(generationInput({ channel_id: channel }), ports))
      .rejects.toMatchObject({ code: 'invalid_generation_input' });
  });

  it('accepts a non-empty channel_id', async () => {
    const { ports } = stubGeneration();
    await expect(runMeetingDraftGeneration(generationInput({ channel_id: 'C123' }), ports)).resolves.toBeDefined();
  });

  it.each(['authorize', 'resolveContext', 'generate', 'validate', 'saveIfCurrent', 'readback'])(
    'rejects a missing %s port with invalid_ports',
    async (name) => {
      const { ports } = stubGeneration();
      const broken = { ...ports, [name]: undefined } as unknown as MeetingDraftGenerationPorts<{ summary: string }>;
      await expect(runMeetingDraftGeneration(generationInput(), broken))
        .rejects.toMatchObject({ code: 'invalid_ports', message: `${name} is required` });
    },
  );

  it.each([[false], ['yes'], [1]])('stops when authorize returns %j (only true authorizes)', async (value) => {
    const { ports, calls } = stubGeneration({ authorize: () => value as boolean });
    await expect(runMeetingDraftGeneration(generationInput(), ports))
      .rejects.toMatchObject({ code: 'generation_not_authorized' });
    expect(calls).toEqual([]);
  });

  it.each([
    ['null context', null],
    ['another project', { tenant_id: 'tenant-1', org_id: ORG, project_id: 'other', digest: 'd', records: [] }],
    ['another tenant', { tenant_id: 'tenant-2', org_id: ORG, project_id: PROJECT, digest: 'd', records: [] }],
    ['blank digest', { tenant_id: 'tenant-1', org_id: ORG, project_id: PROJECT, digest: ' ', records: [] }],
    ['records not an array', { tenant_id: 'tenant-1', org_id: ORG, project_id: PROJECT, digest: 'd', records: {} }],
  ])('rejects %s with context_unavailable before generating', async (_label, context) => {
    const { ports, calls } = stubGeneration({
      resolveContext: () => context as unknown as MeetingDraftGenerationContext,
    });
    await expect(runMeetingDraftGeneration(generationInput(), ports))
      .rejects.toMatchObject({ code: 'context_unavailable' });
    expect(calls).not.toContain('generate');
  });

  it.each([
    ['invalid verdict', { valid: false }],
    ['valid without draft', { valid: true, draft: null }],
    ['no verdict', undefined],
  ])('rejects %s with output_invalid and does not save', async (_label, verdict) => {
    const { ports, calls } = stubGeneration({
      validate: () => verdict as { valid: false },
    });
    await expect(runMeetingDraftGeneration(generationInput(), ports))
      .rejects.toMatchObject({ code: 'output_invalid' });
    expect(calls).not.toContain('saveIfCurrent');
  });

  it('reports generation_stale when the save is refused and skips readback', async () => {
    const { ports, calls } = stubGeneration({ saveIfCurrent: () => null });
    await expect(runMeetingDraftGeneration(generationInput(), ports))
      .rejects.toMatchObject({ code: 'generation_stale' });
    expect(calls).not.toContain('readback');
  });

  it('reports readback_mismatch when the saved or read-back receipt differs', async () => {
    const savedDiffers = stubGeneration({
      saveIfCurrent: (_input, _draft, receipt) => ({ ...receipt, draft_fingerprint: 'other' }),
    });
    await expect(runMeetingDraftGeneration(generationInput(), savedDiffers.ports))
      .rejects.toMatchObject({ code: 'readback_mismatch' });

    const readbackMissing = stubGeneration({ readback: () => null });
    await expect(runMeetingDraftGeneration(generationInput(), readbackMissing.ports))
      .rejects.toMatchObject({ code: 'readback_mismatch' });
  });

  it('propagates host port exceptions unchanged', async () => {
    const { ports } = stubGeneration({
      generate: () => {
        throw new Error('model offline');
      },
    });
    await expect(runMeetingDraftGeneration(generationInput(), ports)).rejects.toThrow('model offline');
  });
});
