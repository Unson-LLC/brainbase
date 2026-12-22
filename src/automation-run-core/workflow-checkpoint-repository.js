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

    /** @param {{ runId?: string | null, humanStepId?: string | null }} [filters] */
    async list({ runId = null, humanStepId = null } = {}) {
        return [...this.records.values()]
            .filter((record) => !runId || record.recovery_checkpoint?.workflow_run_id === runId)
            .filter((record) => !humanStepId || record.recovery_checkpoint?.human_step_id === humanStepId)
            .map(normalizeRow);
    }
}

export class PostgresWorkflowCheckpointRepository {
    /**
     * @param {{ operationRepository?: {
     *   pool: { connect(): Promise<any>, query(...args: any[]): Promise<any> },
     *   writerToken: string,
     *   assertWriter(client?: any): unknown
     * } | null }} [options]
     */
    constructor({ operationRepository = null } = {}) {
        this.operationRepository = operationRepository;
        this.pool = operationRepository?.pool || null;
        this.writerToken = operationRepository?.writerToken || null;
    }

    assertConfigured() {
        if (!this.pool || !this.writerToken || !this.operationRepository) {
            throw checkpointError(
                'workflow_checkpoint_unavailable',
                'Workflow checkpoint coordination database is not configured'
            );
        }
    }

    async assertWriter() {
        this.assertConfigured();
        await this.operationRepository.assertWriter();
    }

    async _withWriterTransaction(callback) {
        this.assertConfigured();
        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');
            await this.operationRepository.assertWriter(client);
            const result = await callback(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    async prepare({ operationKey, fingerprint, authorizationSnapshot, recoveryCheckpoint }) {
        return this._withWriterTransaction(async (client) => {
            const inserted = await client.query(
                `INSERT INTO canonical_task_operations (
                    scope, operation_key, fingerprint, state, writer_token,
                    authorization_snapshot, recovery_checkpoint
                 ) VALUES ($1, $2, $3, 'prepared', $4, $5::jsonb, $6::jsonb)
                 ON CONFLICT (scope, operation_key) DO NOTHING
                 RETURNING id, scope, operation_key, fingerprint, state, result_json,
                           authorization_snapshot, recovery_checkpoint, created_at, updated_at`,
                [
                    WORKFLOW_CHECKPOINT_SCOPE,
                    operationKey,
                    fingerprint,
                    this.writerToken,
                    JSON.stringify(authorizationSnapshot || {}),
                    JSON.stringify(recoveryCheckpoint || {})
                ]
            );
            if (inserted.rowCount) return normalizeRow(inserted.rows[0]);

            const existing = await client.query(
                `SELECT id, scope, operation_key, fingerprint, state, result_json,
                        authorization_snapshot, recovery_checkpoint, created_at, updated_at
                 FROM canonical_task_operations
                 WHERE scope = $1 AND operation_key = $2 FOR UPDATE`,
                [WORKFLOW_CHECKPOINT_SCOPE, operationKey]
            );
            const record = normalizeRow(existing.rows[0]);
            if (record?.fingerprint !== fingerprint && canReplaceUnmaterializedClaim(record, recoveryCheckpoint)) {
                const replaced = await client.query(
                    `UPDATE canonical_task_operations
                     SET fingerprint = $3, writer_token = $4,
                         authorization_snapshot = $5::jsonb,
                         recovery_checkpoint = $6::jsonb,
                         error_json = NULL, updated_at = NOW()
                     WHERE scope = $1 AND operation_key = $2
                       AND fingerprint = $7 AND state = 'prepared'
                       AND result_json IS NULL
                       AND recovery_checkpoint->>'phase' = 'human_step_claimed'
                       AND recovery_checkpoint->>'post_processing_phase' = 'not_started'
                     RETURNING id, scope, operation_key, fingerprint, state, result_json,
                               authorization_snapshot, recovery_checkpoint, created_at, updated_at`,
                    [
                        WORKFLOW_CHECKPOINT_SCOPE,
                        operationKey,
                        fingerprint,
                        this.writerToken,
                        JSON.stringify(authorizationSnapshot || {}),
                        JSON.stringify(recoveryCheckpoint || {}),
                        record.fingerprint
                    ]
                );
                if (replaced.rowCount) return normalizeRow(replaced.rows[0]);
            }
            assertFingerprint(record, fingerprint);
            return record;
        });
    }

    async saveMaterialization({ operationKey, fingerprint, materialization, recoveryCheckpoint }) {
        return this._withWriterTransaction(async (client) => {
            const result = await client.query(
                `UPDATE canonical_task_operations
                 SET state = 'prepared', writer_token = $4, result_json = $5::jsonb,
                     recovery_checkpoint = $6::jsonb, error_json = NULL, updated_at = NOW()
                 WHERE scope = $1 AND operation_key = $2 AND fingerprint = $3
                 RETURNING id, scope, operation_key, fingerprint, state, result_json,
                           authorization_snapshot, recovery_checkpoint, created_at, updated_at`,
                [
                    WORKFLOW_CHECKPOINT_SCOPE,
                    operationKey,
                    fingerprint,
                    this.writerToken,
                    JSON.stringify(materialization),
                    JSON.stringify(recoveryCheckpoint)
                ]
            );
            if (result.rowCount) return normalizeRow(result.rows[0]);
            throw checkpointError(
                'workflow_checkpoint_update_failed',
                'Workflow materialization checkpoint could not be saved',
                409
            );
        });
    }

    async markCompleted({ operationKey, fingerprint, recoveryCheckpoint }) {
        return this._withWriterTransaction(async (client) => {
            const result = await client.query(
                `UPDATE canonical_task_operations
                 SET state = 'completed', writer_token = $4, recovery_checkpoint = $5::jsonb,
                     error_json = NULL, updated_at = NOW()
                 WHERE scope = $1 AND operation_key = $2 AND fingerprint = $3
                 RETURNING id, scope, operation_key, fingerprint, state, result_json,
                           authorization_snapshot, recovery_checkpoint, created_at, updated_at`,
                [
                    WORKFLOW_CHECKPOINT_SCOPE,
                    operationKey,
                    fingerprint,
                    this.writerToken,
                    JSON.stringify(recoveryCheckpoint)
                ]
            );
            if (result.rowCount) return normalizeRow(result.rows[0]);
            throw checkpointError(
                'workflow_checkpoint_update_failed',
                'Workflow checkpoint completion could not be saved',
                409
            );
        });
    }

    // Each of these is one conditional UPDATE or DELETE, so checking which
    // attempt holds the checkpoint and changing it happen under one row lock,
    // serialized with prepare's replacement and with each other.
    async claimAttempt({ operationKey, fingerprint, attemptId }) {
        if (!attemptId) return false;
        return this._withWriterTransaction(async (client) => {
            const result = await client.query(
                `UPDATE canonical_task_operations
                 SET recovery_checkpoint = jsonb_set(recovery_checkpoint, '{attempt_id}', to_jsonb($4::text)),
                     updated_at = NOW()
                 WHERE scope = $1 AND operation_key = $2 AND fingerprint = $3
                   AND state = 'prepared' AND result_json IS NULL
                 RETURNING id`,
                [WORKFLOW_CHECKPOINT_SCOPE, operationKey, fingerprint, attemptId]
            );
            return result.rowCount > 0;
        });
    }

    async markTaskWriteStarted({ operationKey, fingerprint, attemptId }) {
        if (!attemptId) return false;
        return this._withWriterTransaction(async (client) => {
            const result = await client.query(
                `UPDATE canonical_task_operations
                 SET recovery_checkpoint = jsonb_set(recovery_checkpoint, '{phase}', to_jsonb($4::text)),
                     updated_at = NOW()
                 WHERE scope = $1 AND operation_key = $2 AND fingerprint = $3
                   AND result_json IS NULL
                   AND recovery_checkpoint->>'attempt_id' = $5
                   AND recovery_checkpoint->>'phase' IN ('human_step_claimed', $4)
                 RETURNING id`,
                [WORKFLOW_CHECKPOINT_SCOPE, operationKey, fingerprint, TASK_WRITE_STARTED_PHASE, attemptId]
            );
            return result.rowCount > 0;
        });
    }

    async release({ operationKey, fingerprint, attemptId }) {
        if (!attemptId) return false;
        return this._withWriterTransaction(async (client) => {
            const result = await client.query(
                `DELETE FROM canonical_task_operations
                 WHERE scope = $1 AND operation_key = $2 AND fingerprint = $3
                   AND state = 'prepared' AND result_json IS NULL
                   AND recovery_checkpoint->>'phase' = 'human_step_claimed'
                   AND recovery_checkpoint->>'attempt_id' = $4`,
                [WORKFLOW_CHECKPOINT_SCOPE, operationKey, fingerprint, attemptId]
            );
            return result.rowCount > 0;
        });
    }

    async get(operationKey) {
        this.assertConfigured();
        const result = await this.pool.query(
            `SELECT id, scope, operation_key, fingerprint, state, result_json,
                    authorization_snapshot, recovery_checkpoint, created_at, updated_at
             FROM canonical_task_operations
             WHERE scope = $1 AND operation_key = $2`,
            [WORKFLOW_CHECKPOINT_SCOPE, operationKey]
        );
        return normalizeRow(result.rows[0]);
    }

    /** @param {{ runId?: string | null, humanStepId?: string | null }} [filters] */
    async list({ runId = null, humanStepId = null } = {}) {
        this.assertConfigured();
        const values = [WORKFLOW_CHECKPOINT_SCOPE];
        const filters = ['scope = $1'];
        if (runId) {
            values.push(runId);
            filters.push(`recovery_checkpoint->>'workflow_run_id' = $${values.length}`);
        }
        if (humanStepId) {
            values.push(humanStepId);
            filters.push(`recovery_checkpoint->>'human_step_id' = $${values.length}`);
        }
        const result = await this.pool.query(
            `SELECT id, scope, operation_key, fingerprint, state, result_json,
                    authorization_snapshot, recovery_checkpoint, created_at, updated_at
             FROM canonical_task_operations
             WHERE ${filters.join(' AND ')}
             ORDER BY id ASC`,
            values
        );
        return result.rows.map(normalizeRow);
    }
}

export { TASK_WRITE_STARTED_PHASE, WORKFLOW_CHECKPOINT_SCOPE, checkpointError };
