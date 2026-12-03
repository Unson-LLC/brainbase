const WORKFLOW_CHECKPOINT_SCOPE = 'workflow-task-materialization';

function clone(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
}

function checkpointError(code, message, status = 503, details = {}) {
    const error = new Error(message);
    error.name = 'WorkflowCheckpointError';
    error.code = code;
    error.status = status;
    error.statusCode = status;
    error.details = details;
    return error;
}

function assertFingerprint(record, fingerprint) {
    if (!record) {
        throw checkpointError(
            'workflow_checkpoint_not_found',
            'Workflow checkpoint was not found',
            409
        );
    }
    if (record.fingerprint !== fingerprint) {
        throw checkpointError(
            'idempotency_conflict',
            'Workflow checkpoint key was reused with different input',
            409
        );
    }
}

function canReplaceUnmaterializedClaim(record, recoveryCheckpoint) {
    const current = record?.recovery_checkpoint;
    return record?.state === 'prepared'
        && record?.result_json == null
        && current?.phase === 'human_step_claimed'
        && current?.post_processing_phase === 'not_started'
        && recoveryCheckpoint?.phase === 'human_step_claimed'
        && recoveryCheckpoint?.post_processing_phase === 'not_started'
        && current.workflow_run_id === recoveryCheckpoint.workflow_run_id
        && current.workflow_id === recoveryCheckpoint.workflow_id
        && current.human_step_id === recoveryCheckpoint.human_step_id
        && current.output_id === recoveryCheckpoint.output_id;
}

// The phase an approval moves its checkpoint to just before the first Task
// write. From then on the input is not replaced and the checkpoint is not
// released, so a write and a replacement (or a release) cannot both succeed.
const TASK_WRITE_STARTED_PHASE = 'task_write_started';

function normalizeRow(row) {
    if (!row) return null;
    return {
        ...row,
        authorization_snapshot: clone(row.authorization_snapshot || {}),
        recovery_checkpoint: clone(row.recovery_checkpoint || {}),
        result_json: clone(row.result_json)
    };
}

export class InMemoryWorkflowCheckpointRepository {
    constructor() {
        this.records = new Map();
        this.nextId = 1;
    }

    async prepare({ operationKey, fingerprint, authorizationSnapshot, recoveryCheckpoint }) {
        const existing = this.records.get(operationKey);
        if (existing) {
            if (existing.fingerprint !== fingerprint && canReplaceUnmaterializedClaim(existing, recoveryCheckpoint)) {
                existing.fingerprint = fingerprint;
                existing.authorization_snapshot = clone(authorizationSnapshot || {});
                existing.recovery_checkpoint = clone(recoveryCheckpoint || {});
                existing.updated_at = new Date().toISOString();
                return normalizeRow(existing);
            }
            assertFingerprint(existing, fingerprint);
            return normalizeRow(existing);
        }
        const now = new Date().toISOString();
        const record = {
            id: this.nextId++,
            scope: WORKFLOW_CHECKPOINT_SCOPE,
            operation_key: operationKey,
            fingerprint,
            state: 'prepared',
            result_json: null,
            authorization_snapshot: clone(authorizationSnapshot || {}),
            recovery_checkpoint: clone(recoveryCheckpoint || {}),
            created_at: now,
            updated_at: now
        };
        this.records.set(operationKey, record);
        return normalizeRow(record);
    }

    async saveMaterialization({ operationKey, fingerprint, materialization, recoveryCheckpoint }) {
        const record = this.records.get(operationKey);
        assertFingerprint(record, fingerprint);
        record.result_json = clone(materialization);
        record.recovery_checkpoint = clone(recoveryCheckpoint);
        record.updated_at = new Date().toISOString();
        return normalizeRow(record);
    }

    async markCompleted({ operationKey, fingerprint, recoveryCheckpoint }) {
        const record = this.records.get(operationKey);
        assertFingerprint(record, fingerprint);
        record.state = 'completed';
        record.recovery_checkpoint = clone(recoveryCheckpoint);
        record.updated_at = new Date().toISOString();
        return normalizeRow(record);
    }

    // Records the approval attempt that now holds this checkpoint (a new
    // attempt, or one taking it over after a restart). Only that attempt can
    // then mark the Task write or release the checkpoint. Returns false when
    // the checkpoint is gone, holds another input, or already has a result.
    async claimAttempt({ operationKey, fingerprint, attemptId }) {
        const record = this.records.get(operationKey);
        if (!attemptId || !record || record.fingerprint !== fingerprint
            || record.state !== 'prepared' || record.result_json != null) return false;
        record.recovery_checkpoint = { ...record.recovery_checkpoint, attempt_id: attemptId };
        record.updated_at = new Date().toISOString();
        return true;
    }

    // Marks that the attempt holding this checkpoint is about to write Tasks.
    // Returns false when the checkpoint is gone, holds another input, has a
    // result, or is now held by another attempt; the caller then stops before
    // writing, and nothing is marked. Marking again returns true.
    async markTaskWriteStarted({ operationKey, fingerprint, attemptId }) {
        const record = this.records.get(operationKey);
        if (!attemptId || !record || record.fingerprint !== fingerprint || record.result_json != null
            || record.recovery_checkpoint?.attempt_id !== attemptId) return false;
        if (record.recovery_checkpoint?.phase === 'human_step_claimed') {
            record.recovery_checkpoint = { ...record.recovery_checkpoint, phase: TASK_WRITE_STARTED_PHASE };
            record.updated_at = new Date().toISOString();
        }
        return record.recovery_checkpoint?.phase === TASK_WRITE_STARTED_PHASE;
    }

    // Removes a claim whose approval failed before any Task was written, so the
    // approval can be corrected or rejected. Only the attempt holding the
    // checkpoint can release it; a saved result, another input's claim, or a
    // claim an attempt marked as writing Tasks is kept.
    async release({ operationKey, fingerprint, attemptId }) {
        const record = this.records.get(operationKey);
        if (!attemptId || !record || record.fingerprint !== fingerprint
            || record.state !== 'prepared' || record.result_json != null
            || record.recovery_checkpoint?.phase !== 'human_step_claimed'
            || record.recovery_checkpoint?.attempt_id !== attemptId) return false;
        this.records.delete(operationKey);
        return true;
    }

    async get(operationKey) {
        return normalizeRow(this.records.get(operationKey));
    }

    async list({ runId = null, humanStepId = null } = {}) {
        return [...this.records.values()]
            .filter((record) => !runId || record.recovery_checkpoint?.workflow_run_id === runId)
            .filter((record) => !humanStepId || record.recovery_checkpoint?.human_step_id === humanStepId)
            .map(normalizeRow);
    }
}

export { TASK_WRITE_STARTED_PHASE, WORKFLOW_CHECKPOINT_SCOPE, checkpointError };
