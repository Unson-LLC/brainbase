import { describe, expect, it } from 'vitest';

import {
    InMemoryWorkflowCheckpointRepository,
    TASK_WRITE_STARTED_PHASE,
    WORKFLOW_CHECKPOINT_SCOPE
} from '../src/automation-run-core/workflow-checkpoint-repository.js';

const OPERATION_KEY = 'op-1';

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

async function captureError(action: () => Promise<unknown>) {
    try {
        await action();
    } catch (error) {
        return error as Error & { code?: string; status?: number };
    }
    throw new Error('expected the call to throw');
}

describe('InMemoryWorkflowCheckpointRepository.prepare', () => {
    it('creates a prepared checkpoint and returns a copy that does not share state', async () => {
        const repository = new InMemoryWorkflowCheckpointRepository();

        const prepared = await repository.prepare({
            operationKey: OPERATION_KEY,
            fingerprint: 'fp-a',
            authorizationSnapshot: { actor: 'user-1' },
            recoveryCheckpoint: claimCheckpoint()
        });

        expect(prepared).toMatchObject({
            scope: WORKFLOW_CHECKPOINT_SCOPE,
            operation_key: OPERATION_KEY,
            fingerprint: 'fp-a',
            state: 'prepared',
            result_json: null,
            authorization_snapshot: { actor: 'user-1' },
            recovery_checkpoint: claimCheckpoint()
        });
        expect(WORKFLOW_CHECKPOINT_SCOPE).toBe('workflow-task-materialization');

        prepared.authorization_snapshot.actor = 'tampered';
        prepared.recovery_checkpoint.phase = 'tampered';

        const stored = await repository.get(OPERATION_KEY);
        expect(stored.authorization_snapshot).toEqual({ actor: 'user-1' });
        expect(stored.recovery_checkpoint).toEqual(claimCheckpoint());
    });

    it('returns the same checkpoint when prepared again with the same fingerprint', async () => {
        const repository = new InMemoryWorkflowCheckpointRepository();
        const input = {
            operationKey: OPERATION_KEY,
            fingerprint: 'fp-a',
            authorizationSnapshot: { actor: 'user-1' },
            recoveryCheckpoint: claimCheckpoint()
        };

        const first = await repository.prepare(input);
        const second = await repository.prepare(input);

        expect(second).toEqual(first);
        expect(await repository.list()).toHaveLength(1);
    });

    it('rejects a different fingerprint with idempotency_conflict when the claim cannot be replaced', async () => {
        const repository = new InMemoryWorkflowCheckpointRepository();
        await repository.prepare({
            operationKey: OPERATION_KEY,
            fingerprint: 'fp-a',
            recoveryCheckpoint: claimCheckpoint()
        });

        const error = await captureError(() => repository.prepare({
            operationKey: OPERATION_KEY,
            fingerprint: 'fp-b',
            recoveryCheckpoint: claimCheckpoint({ output_id: 'out-2' })
        }));

        expect(error.name).toBe('WorkflowCheckpointError');
        expect(error.code).toBe('idempotency_conflict');
        expect(error.status).toBe(409);
        expect((await repository.get(OPERATION_KEY)).fingerprint).toBe('fp-a');
    });

    it('replaces an unmaterialized claim on the same human step with the new fingerprint and checkpoint', async () => {
        const repository = new InMemoryWorkflowCheckpointRepository();
        const original = await repository.prepare({
            operationKey: OPERATION_KEY,
            fingerprint: 'fp-a',
            authorizationSnapshot: { actor: 'user-1' },
            recoveryCheckpoint: claimCheckpoint({ note: 'first' })
        });

        const replaced = await repository.prepare({
            operationKey: OPERATION_KEY,
            fingerprint: 'fp-b',
            authorizationSnapshot: { actor: 'user-2' },
            recoveryCheckpoint: claimCheckpoint({ note: 'second' })
        });

        expect(replaced.id).toBe(original.id);
        expect(replaced.state).toBe('prepared');
        expect(replaced.fingerprint).toBe('fp-b');
        expect(replaced.recovery_checkpoint).toEqual(claimCheckpoint({ note: 'second' }));
        expect(replaced.authorization_snapshot).toEqual({ actor: 'user-2' });
        expect(await repository.get(OPERATION_KEY)).toEqual(replaced);
    });

    it('refuses to replace the claim once the Task write has started', async () => {
        const repository = new InMemoryWorkflowCheckpointRepository();
        await repository.prepare({
            operationKey: OPERATION_KEY,
            fingerprint: 'fp-a',
            recoveryCheckpoint: claimCheckpoint()
        });
        expect(await repository.claimAttempt({
            operationKey: OPERATION_KEY,
            fingerprint: 'fp-a',
            attemptId: 'attempt-1'
        })).toBe(true);
        expect(await repository.markTaskWriteStarted({
            operationKey: OPERATION_KEY,
            fingerprint: 'fp-a',
            attemptId: 'attempt-1'
        })).toBe(true);
        expect((await repository.get(OPERATION_KEY)).recovery_checkpoint.phase).toBe(TASK_WRITE_STARTED_PHASE);

        const error = await captureError(() => repository.prepare({
            operationKey: OPERATION_KEY,
            fingerprint: 'fp-b',
            recoveryCheckpoint: claimCheckpoint()
        }));

        expect(error.code).toBe('idempotency_conflict');
        expect(error.status).toBe(409);
        expect((await repository.get(OPERATION_KEY)).fingerprint).toBe('fp-a');
    });

    it('reports workflow_checkpoint_not_found for an unknown key', async () => {
        const repository = new InMemoryWorkflowCheckpointRepository();

        expect(await repository.get('missing')).toBeNull();
        const error = await captureError(() => repository.saveMaterialization({
            operationKey: 'missing',
            fingerprint: 'fp-a',
            materialization: { tasks: [] },
            recoveryCheckpoint: claimCheckpoint()
        }));

        expect(error.name).toBe('WorkflowCheckpointError');
        expect(error.code).toBe('workflow_checkpoint_not_found');
        expect(error.status).toBe(409);
    });
});
