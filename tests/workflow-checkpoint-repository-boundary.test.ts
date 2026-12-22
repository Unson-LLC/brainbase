import { describe, expect, it } from 'vitest';

import {
    InMemoryWorkflowCheckpointRepository,
    TASK_WRITE_STARTED_PHASE,
    WORKFLOW_CHECKPOINT_SCOPE,
    checkpointError
} from '../src/automation-run-core/workflow-checkpoint-repository.js';

// Synthetic data only: no network, no database, no real credentials.
const KEY = 'op-boundary-1';
const FP = 'fp-a';
const OTHER_FP = 'fp-b';
const ATTEMPT = 'attempt-1';

type CheckpointError = Error & {
    code?: string;
    status?: number;
    statusCode?: number;
    details?: Record<string, unknown>;
};

function claimCheckpoint(overrides: Record<string, unknown> = {}) {
    return {
        phase: 'human_step_claimed',
        post_processing_phase: 'not_started',
        workflow_run_id: 'run-1',
        workflow_id: 'wf-1',
        human_step_id: 'step-1',
        output_id: 'out-1',
        ...overrides
    };
}

async function captureError(action: () => Promise<unknown>): Promise<CheckpointError> {
    try {
        await action();
    } catch (error) {
        return error as CheckpointError;
    }
    throw new Error('expected the call to throw');
}

async function preparedRepository(recoveryCheckpoint = claimCheckpoint()) {
    const repository = new InMemoryWorkflowCheckpointRepository();
    await repository.prepare({
        operationKey: KEY,
        fingerprint: FP,
        authorizationSnapshot: { actor: 'user-1' },
        recoveryCheckpoint
    });
    return repository;
}

describe('checkpointError', () => {
    it('builds a WorkflowCheckpointError with 503 and empty details by default', () => {
        const error = checkpointError('some_code', 'something failed') as CheckpointError;

        expect(error).toBeInstanceOf(Error);
        expect(error.name).toBe('WorkflowCheckpointError');
        expect(error.message).toBe('something failed');
        expect(error.code).toBe('some_code');
        expect(error.status).toBe(503);
        expect(error.statusCode).toBe(503);
        expect(error.details).toEqual({});
    });

    it('keeps the given status on both status and statusCode, and the given details', () => {
        const details = { operationKey: KEY };
        const error = checkpointError('conflict', 'conflict', 409, details) as CheckpointError;

        expect(error.status).toBe(409);
        expect(error.statusCode).toBe(409);
        expect(error.details).toBe(details);
    });
});

describe('save and read back', () => {
    it('stores a prepared record with scope, ids and null result, and get returns copies', async () => {
        const repository = await preparedRepository();

        const stored = await repository.get(KEY);
        expect(stored).toMatchObject({
            id: 1,
            scope: WORKFLOW_CHECKPOINT_SCOPE,
            operation_key: KEY,
            fingerprint: FP,
            state: 'prepared',
            result_json: null,
            authorization_snapshot: { actor: 'user-1' },
            recovery_checkpoint: claimCheckpoint()
        });
        expect(stored.created_at).toBe(stored.updated_at);

        stored.recovery_checkpoint.phase = 'tampered';
        stored.authorization_snapshot.actor = 'tampered';
        const again = await repository.get(KEY);
        expect(again.recovery_checkpoint.phase).toBe('human_step_claimed');
        expect(again.authorization_snapshot.actor).toBe('user-1');
    });

    it('defaults missing snapshot and checkpoint to empty objects', async () => {
        const repository = new InMemoryWorkflowCheckpointRepository();

        const prepared = await repository.prepare({ operationKey: KEY, fingerprint: FP });

        expect(prepared.authorization_snapshot).toEqual({});
        expect(prepared.recovery_checkpoint).toEqual({});
    });

    it('returns null for an unknown key', async () => {
        const repository = new InMemoryWorkflowCheckpointRepository();

        expect(await repository.get('missing')).toBeNull();
    });

    it('gives each new key the next id', async () => {
        const repository = await preparedRepository();
        const second = await repository.prepare({
            operationKey: 'op-boundary-2',
            fingerprint: FP,
            recoveryCheckpoint: claimCheckpoint()
        });

        expect(second.id).toBe(2);
    });

    it('does not keep a reference to the caller input', async () => {
        const repository = new InMemoryWorkflowCheckpointRepository();
        const checkpoint = claimCheckpoint();
        await repository.prepare({ operationKey: KEY, fingerprint: FP, recoveryCheckpoint: checkpoint });

        checkpoint.phase = 'mutated';

        expect((await repository.get(KEY)).recovery_checkpoint.phase).toBe('human_step_claimed');
    });

    it('saves a materialization and its checkpoint as copies, keeping state prepared', async () => {
        const repository = await preparedRepository();
        const materialization = { tasks: [{ id: 'task-1' }] };
        const checkpoint = claimCheckpoint({ phase: 'materialized', post_processing_phase: 'pending' });

        const saved = await repository.saveMaterialization({
            operationKey: KEY,
            fingerprint: FP,
            materialization,
            recoveryCheckpoint: checkpoint
        });
        materialization.tasks[0].id = 'mutated';

        expect(saved.state).toBe('prepared');
        expect(saved.result_json).toEqual({ tasks: [{ id: 'task-1' }] });
        expect(saved.recovery_checkpoint).toEqual(checkpoint);
        expect((await repository.get(KEY)).result_json).toEqual({ tasks: [{ id: 'task-1' }] });
    });

    it('marks completed and keeps the saved result', async () => {
        const repository = await preparedRepository();
        await repository.saveMaterialization({
            operationKey: KEY,
            fingerprint: FP,
            materialization: { tasks: [] },
            recoveryCheckpoint: claimCheckpoint({ phase: 'materialized' })
        });

        const completed = await repository.markCompleted({
            operationKey: KEY,
            fingerprint: FP,
            recoveryCheckpoint: claimCheckpoint({ phase: 'completed', post_processing_phase: 'done' })
        });

        expect(completed.state).toBe('completed');
        expect(completed.result_json).toEqual({ tasks: [] });
        expect(completed.recovery_checkpoint.phase).toBe('completed');
    });
});

describe('fingerprint and missing-record errors', () => {
    it.each([
        ['saveMaterialization', (r: InMemoryWorkflowCheckpointRepository, fp: string, key = KEY) =>
            r.saveMaterialization({ operationKey: key, fingerprint: fp, materialization: {}, recoveryCheckpoint: {} })],
        ['markCompleted', (r: InMemoryWorkflowCheckpointRepository, fp: string, key = KEY) =>
            r.markCompleted({ operationKey: key, fingerprint: fp, recoveryCheckpoint: {} })]
    ])('%s rejects an unknown key with workflow_checkpoint_not_found (409)', async (_name, call) => {
        const repository = await preparedRepository();

        const error = await captureError(() => call(repository, FP, 'missing'));

        expect(error.name).toBe('WorkflowCheckpointError');
        expect(error.code).toBe('workflow_checkpoint_not_found');
        expect(error.status).toBe(409);
    });

    it.each([
        ['saveMaterialization', (r: InMemoryWorkflowCheckpointRepository, fp: string) =>
            r.saveMaterialization({ operationKey: KEY, fingerprint: fp, materialization: { x: 1 }, recoveryCheckpoint: {} })],
        ['markCompleted', (r: InMemoryWorkflowCheckpointRepository, fp: string) =>
            r.markCompleted({ operationKey: KEY, fingerprint: fp, recoveryCheckpoint: {} })]
    ])('%s rejects another fingerprint with idempotency_conflict and leaves the record as is', async (_name, call) => {
        const repository = await preparedRepository();
        const before = await repository.get(KEY);

        const error = await captureError(() => call(repository, OTHER_FP));

        expect(error.code).toBe('idempotency_conflict');
        expect(error.status).toBe(409);
        expect(await repository.get(KEY)).toEqual(before);
    });

    it('rejects a different fingerprint on prepare once a result is saved', async () => {
        const repository = await preparedRepository();
        await repository.saveMaterialization({
            operationKey: KEY,
            fingerprint: FP,
            materialization: { tasks: [] },
            recoveryCheckpoint: claimCheckpoint()
        });

        const error = await captureError(() => repository.prepare({
            operationKey: KEY,
            fingerprint: OTHER_FP,
            recoveryCheckpoint: claimCheckpoint()
        }));

        expect(error.code).toBe('idempotency_conflict');
    });

    it('rejects a different fingerprint on prepare once completed', async () => {
        const repository = await preparedRepository();
        await repository.markCompleted({ operationKey: KEY, fingerprint: FP, recoveryCheckpoint: claimCheckpoint() });

        const error = await captureError(() => repository.prepare({
            operationKey: KEY,
            fingerprint: OTHER_FP,
            recoveryCheckpoint: claimCheckpoint()
        }));

        expect(error.code).toBe('idempotency_conflict');
    });

    it('returns the completed record unchanged when prepared again with the same fingerprint', async () => {
        const repository = await preparedRepository();
        await repository.markCompleted({ operationKey: KEY, fingerprint: FP, recoveryCheckpoint: claimCheckpoint({ phase: 'completed' }) });

        const again = await repository.prepare({
            operationKey: KEY,
            fingerprint: FP,
            recoveryCheckpoint: claimCheckpoint()
        });

        expect(again.state).toBe('completed');
        expect(again.recovery_checkpoint.phase).toBe('completed');
    });
});

describe('replacing an unmaterialized claim', () => {
    it.each([
        ['workflow_run_id', { workflow_run_id: 'run-2' }],
        ['workflow_id', { workflow_id: 'wf-2' }],
        ['human_step_id', { human_step_id: 'step-2' }],
        ['output_id', { output_id: 'out-2' }],
        ['incoming phase', { phase: TASK_WRITE_STARTED_PHASE }],
        ['incoming post_processing_phase', { post_processing_phase: 'pending' }]
    ])('rejects replacement when %s differs', async (_label, overrides) => {
        const repository = await preparedRepository();

        const error = await captureError(() => repository.prepare({
            operationKey: KEY,
            fingerprint: OTHER_FP,
            recoveryCheckpoint: claimCheckpoint(overrides)
        }));

        expect(error.code).toBe('idempotency_conflict');
        expect((await repository.get(KEY)).fingerprint).toBe(FP);
    });

    it('rejects replacement when the stored post_processing_phase has moved on', async () => {
        const repository = await preparedRepository(claimCheckpoint({ post_processing_phase: 'pending' }));

        const error = await captureError(() => repository.prepare({
            operationKey: KEY,
            fingerprint: OTHER_FP,
            recoveryCheckpoint: claimCheckpoint()
        }));

        expect(error.code).toBe('idempotency_conflict');
    });

    it('replaces fingerprint, snapshot and checkpoint but keeps id, state and created_at', async () => {
        const repository = await preparedRepository();
        const before = await repository.get(KEY);

        const replaced = await repository.prepare({
            operationKey: KEY,
            fingerprint: OTHER_FP,
            authorizationSnapshot: { actor: 'user-2' },
            recoveryCheckpoint: claimCheckpoint({ note: 'corrected' })
        });

        expect(replaced).toMatchObject({
            id: before.id,
            state: 'prepared',
            created_at: before.created_at,
            fingerprint: OTHER_FP,
            authorization_snapshot: { actor: 'user-2' },
            recovery_checkpoint: claimCheckpoint({ note: 'corrected' })
        });
    });
});

describe('claimAttempt', () => {
    it('records the attempt id on a prepared claim and keeps the rest of the checkpoint', async () => {
        const repository = await preparedRepository();

        expect(await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(true);

        expect((await repository.get(KEY)).recovery_checkpoint).toEqual({ ...claimCheckpoint(), attempt_id: ATTEMPT });
    });

    it('lets a later attempt take over the claim', async () => {
        const repository = await preparedRepository();
        await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT });

        expect(await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: 'attempt-2' })).toBe(true);
        expect((await repository.get(KEY)).recovery_checkpoint.attempt_id).toBe('attempt-2');
    });

    it.each([
        ['an empty attempt id', { attemptId: '' }],
        ['an unknown key', { operationKey: 'missing' }],
        ['another fingerprint', { fingerprint: OTHER_FP }]
    ])('returns false for %s', async (_label, overrides) => {
        const repository = await preparedRepository();

        const claimed = await repository.claimAttempt({
            operationKey: KEY,
            fingerprint: FP,
            attemptId: ATTEMPT,
            ...overrides
        });

        expect(claimed).toBe(false);
        expect((await repository.get(KEY)).recovery_checkpoint.attempt_id).toBeUndefined();
    });

    it('returns false once a result is saved', async () => {
        const repository = await preparedRepository();
        await repository.saveMaterialization({
            operationKey: KEY,
            fingerprint: FP,
            materialization: { tasks: [] },
            recoveryCheckpoint: claimCheckpoint()
        });

        expect(await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(false);
    });

    it('returns false once completed', async () => {
        const repository = await preparedRepository();
        await repository.markCompleted({ operationKey: KEY, fingerprint: FP, recoveryCheckpoint: claimCheckpoint() });

        expect(await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(false);
    });
});

describe('markTaskWriteStarted', () => {
    it('moves human_step_claimed to task_write_started for the holding attempt, and is idempotent', async () => {
        const repository = await preparedRepository();
        await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT });

        expect(await repository.markTaskWriteStarted({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(true);
        expect((await repository.get(KEY)).recovery_checkpoint.phase).toBe(TASK_WRITE_STARTED_PHASE);

        expect(await repository.markTaskWriteStarted({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(true);
        expect((await repository.get(KEY)).recovery_checkpoint.phase).toBe(TASK_WRITE_STARTED_PHASE);
    });

    it('returns false without marking when another attempt holds the claim', async () => {
        const repository = await preparedRepository();
        await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT });
        await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: 'attempt-2' });

        expect(await repository.markTaskWriteStarted({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(false);
        expect((await repository.get(KEY)).recovery_checkpoint.phase).toBe('human_step_claimed');
    });

    it.each([
        ['an empty attempt id', { attemptId: '' }],
        ['an unknown key', { operationKey: 'missing' }],
        ['another fingerprint', { fingerprint: OTHER_FP }]
    ])('returns false for %s', async (_label, overrides) => {
        const repository = await preparedRepository();
        await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT });

        const marked = await repository.markTaskWriteStarted({
            operationKey: KEY,
            fingerprint: FP,
            attemptId: ATTEMPT,
            ...overrides
        });

        expect(marked).toBe(false);
        expect((await repository.get(KEY)).recovery_checkpoint.phase).toBe('human_step_claimed');
    });

    it('returns false when no attempt has claimed the checkpoint', async () => {
        const repository = await preparedRepository();

        expect(await repository.markTaskWriteStarted({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(false);
    });

    it('returns false once a result is saved, even for the holding attempt', async () => {
        const repository = await preparedRepository();
        await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT });
        await repository.saveMaterialization({
            operationKey: KEY,
            fingerprint: FP,
            materialization: { tasks: [] },
            recoveryCheckpoint: claimCheckpoint({ attempt_id: ATTEMPT })
        });

        expect(await repository.markTaskWriteStarted({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(false);
    });

    it('returns false and does not overwrite a phase other than human_step_claimed', async () => {
        const repository = await preparedRepository(claimCheckpoint({ phase: 'post_processing', attempt_id: ATTEMPT }));

        expect(await repository.markTaskWriteStarted({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(false);
        expect((await repository.get(KEY)).recovery_checkpoint.phase).toBe('post_processing');
    });
});

describe('release', () => {
    it('deletes the claim for the holding attempt before any Task write', async () => {
        const repository = await preparedRepository();
        await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT });

        expect(await repository.release({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(true);
        expect(await repository.get(KEY)).toBeNull();
        expect(await repository.list()).toEqual([]);
    });

    it('allows a fresh prepare with another fingerprint after release', async () => {
        const repository = await preparedRepository();
        await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT });
        await repository.release({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT });

        const fresh = await repository.prepare({
            operationKey: KEY,
            fingerprint: OTHER_FP,
            recoveryCheckpoint: claimCheckpoint({ workflow_run_id: 'run-9' })
        });

        expect(fresh.fingerprint).toBe(OTHER_FP);
        expect(fresh.id).toBe(2);
    });

    it('keeps the claim once the Task write has started', async () => {
        const repository = await preparedRepository();
        await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT });
        await repository.markTaskWriteStarted({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT });

        expect(await repository.release({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(false);
        expect((await repository.get(KEY)).recovery_checkpoint.phase).toBe(TASK_WRITE_STARTED_PHASE);
    });

    it('keeps the claim when another attempt holds it', async () => {
        const repository = await preparedRepository();
        await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: 'attempt-2' });

        expect(await repository.release({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(false);
        expect(await repository.get(KEY)).not.toBeNull();
    });

    it.each([
        ['an empty attempt id', { attemptId: '' }],
        ['an unknown key', { operationKey: 'missing' }],
        ['another fingerprint', { fingerprint: OTHER_FP }]
    ])('returns false for %s', async (_label, overrides) => {
        const repository = await preparedRepository();
        await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT });

        const released = await repository.release({
            operationKey: KEY,
            fingerprint: FP,
            attemptId: ATTEMPT,
            ...overrides
        });

        expect(released).toBe(false);
        expect(await repository.get(KEY)).not.toBeNull();
    });

    it('keeps a claim with a saved result', async () => {
        const repository = await preparedRepository();
        await repository.claimAttempt({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT });
        await repository.saveMaterialization({
            operationKey: KEY,
            fingerprint: FP,
            materialization: { tasks: [] },
            recoveryCheckpoint: claimCheckpoint({ attempt_id: ATTEMPT })
        });

        expect(await repository.release({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(false);
    });

    it('keeps a completed checkpoint', async () => {
        const repository = await preparedRepository();
        await repository.markCompleted({
            operationKey: KEY,
            fingerprint: FP,
            recoveryCheckpoint: claimCheckpoint({ attempt_id: ATTEMPT })
        });

        expect(await repository.release({ operationKey: KEY, fingerprint: FP, attemptId: ATTEMPT })).toBe(false);
        expect((await repository.get(KEY)).state).toBe('completed');
    });
});

describe('list', () => {
    async function seeded() {
        const repository = new InMemoryWorkflowCheckpointRepository();
        await repository.prepare({ operationKey: 'k1', fingerprint: FP, recoveryCheckpoint: claimCheckpoint() });
        await repository.prepare({
            operationKey: 'k2',
            fingerprint: FP,
            recoveryCheckpoint: claimCheckpoint({ human_step_id: 'step-2' })
        });
        await repository.prepare({
            operationKey: 'k3',
            fingerprint: FP,
            recoveryCheckpoint: claimCheckpoint({ workflow_run_id: 'run-2' })
        });
        return repository;
    }

    it('returns every record in insertion order without filters', async () => {
        const repository = await seeded();

        expect((await repository.list()).map((row) => row.operation_key)).toEqual(['k1', 'k2', 'k3']);
    });

    it('filters by run id, human step id, and both', async () => {
        const repository = await seeded();

        expect((await repository.list({ runId: 'run-1' })).map((row) => row.operation_key)).toEqual(['k1', 'k2']);
        expect((await repository.list({ humanStepId: 'step-2' })).map((row) => row.operation_key)).toEqual(['k2']);
        expect((await repository.list({ runId: 'run-2', humanStepId: 'step-1' })).map((row) => row.operation_key))
            .toEqual(['k3']);
        expect(await repository.list({ runId: 'run-x' })).toEqual([]);
    });

    it('returns copies that do not change the stored records', async () => {
        const repository = await seeded();

        const [first] = await repository.list();
        first.recovery_checkpoint.workflow_run_id = 'tampered';

        expect((await repository.list({ runId: 'run-1' })).length).toBe(2);
    });
});
