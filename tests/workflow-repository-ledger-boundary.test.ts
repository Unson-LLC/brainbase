import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createEmptyWorkflowLedger,
    InMemoryWorkflowRepository,
    normalizeWorkflowLedger,
    workflowLedgerOwnerError,
    workflowLockKey
} from '../src/automation-run-core/workflow-repository.js';

// All data is synthetic. The timestamps below are only compared with each other,
// so no result depends on the date the suite runs.
const T1 = '2001-01-01T00:00:00.000Z';
const T2 = '2001-01-02T00:00:00.000Z';
const T3 = '2001-01-03T00:00:00.000Z';

const COLLECTIONS = [
    'workflows',
    'workflow_context_sources',
    'runs',
    'latest_run_receipts',
    'run_steps',
    'context_snapshots',
    'human_steps',
    'outputs',
    'audit_logs',
    'workflow_locks',
    'role_agent_instances',
    'workflow_templates',
    'workflow_bindings',
    'workflow_triggers',
    'loop_intents',
    'company_authority_approval_receipts'
];
const EMPTY = { schema_version: '0.1.0', ...Object.fromEntries(COLLECTIONS.map((name) => [name, []])) };

type ReceiptOptions = {
    project_id?: string;
    type?: string;
    workflow_id?: string;
    source_status?: string;
    evidence_state?: string;
    contract_version?: string;
    observed_at?: string;
    finished_at?: string;
    started_at?: string;
    created_at?: string;
};

function receiptRun(id: string, options: ReceiptOptions = {}) {
    const {
        project_id = 'project-a',
        type = 'schedule',
        workflow_id = 'workflow-a',
        source_status = 'completed',
        evidence_state = 'verified',
        contract_version = 'run_receipt.v1',
        observed_at,
        ...times
    } = options;
    return {
        id,
        project_id,
        created_at: T1,
        ...times,
        metadata: {
            contract_version,
            run_receipt: {
                source: { type, workflow_id },
                source_status,
                evidence_state,
                ...(observed_at ? { observed_at } : {})
            }
        }
    };
}

const ids = (runs: Array<{ id: string }>) => runs.map((run) => run.id).sort();

describe('workflowLockKey', () => {
    it('hashes default:unknown with SHA-256 when both identifiers are omitted', () => {
        const digest = '7a14a1c88274969db02f82483ec6d9372adf07fba0109fd4e3fbccdf01c4754d';

        expect(workflowLockKey({} as never)).toBe(digest);
        expect(workflowLockKey({ workspace_id: 'default', workflow_id: 'unknown' })).toBe(digest);
        expect(workflowLockKey({ workspace_id: 'other' } as never)).not.toBe(digest);
        expect(workflowLockKey({ workflow_id: 'other' } as never)).not.toBe(digest);
    });
});

describe('createEmptyWorkflowLedger', () => {
    it('returns every collection empty and does not leak mutations into later calls', () => {
        const first = createEmptyWorkflowLedger();
        expect(first).toStrictEqual(EMPTY);

        for (const name of COLLECTIONS) first[name].push({ id: 'leak' });
        first.schema_version = 'changed';

        expect(createEmptyWorkflowLedger()).toStrictEqual(EMPTY);
        expect(new InMemoryWorkflowRepository().ledger).toStrictEqual(EMPTY);
    });
});

describe('normalizeWorkflowLedger', () => {
    it.each([
        ['null', null],
        ['undefined', undefined],
        ['an array', [{ id: 'not-a-ledger' }]],
        ['a string', 'not-a-ledger'],
        ['a number', 42],
        ['a boolean', true]
    ])('falls back to an empty ledger for %s', (_label, input) => {
        expect(normalizeWorkflowLedger(input)).toStrictEqual(EMPTY);
    });

    it('fills in missing collections', () => {
        expect(normalizeWorkflowLedger({})).toStrictEqual(EMPTY);
    });

    it.each(COLLECTIONS)('replaces a non-array %s with an empty array', (name) => {
        expect(normalizeWorkflowLedger({ [name]: { id: 'not-an-array' } })).toStrictEqual(EMPTY);
    });

    it('keeps valid collections, the stored schema version and unknown fields', () => {
        const stored = {
            schema_version: 'stored',
            extra: 'kept',
            ...Object.fromEntries(COLLECTIONS
                .filter((name) => name !== 'latest_run_receipts')
                .map((name) => [name, [{ id: `${name}-1` }]]))
        };

        expect(normalizeWorkflowLedger(stored)).toStrictEqual({ ...stored, latest_run_receipts: [] });
    });
});

describe('latest run receipt projection', () => {
    it('replaces a stale stored projection with one rebuilt from the runs', () => {
        const older = receiptRun('older');
        const newer = receiptRun('newer', { observed_at: T3 });

        const ledger = normalizeWorkflowLedger({ runs: [older, newer], latest_run_receipts: [older] });

        expect(ledger.runs).toEqual([older, newer]);
        expect(ledger.latest_run_receipts).toEqual([newer]);
    });

    it('keeps one receipt per project, source type and source workflow', () => {
        const ledger = normalizeWorkflowLedger({
            runs: [
                receiptRun('superseded'),
                receiptRun('base', { observed_at: T2 }),
                receiptRun('other-project', { project_id: 'project-b' }),
                receiptRun('other-type', { type: 'manual' }),
                receiptRun('other-workflow', { workflow_id: 'workflow-b' })
            ]
        });

        expect(ids(ledger.latest_run_receipts)).toEqual(['base', 'other-project', 'other-type', 'other-workflow']);
    });

    // In each row the loser wins if the field under test is skipped.
    it.each([
        ['observed_at before finished_at', { observed_at: T2, finished_at: T1 }, { observed_at: T1, finished_at: T3 }],
        ['finished_at before started_at', { finished_at: T2, started_at: T1 }, { finished_at: T1, started_at: T3 }],
        ['started_at before created_at', { started_at: T2, created_at: T1 }, { started_at: T1, created_at: T3 }],
        ['created_at when no other time is set', { created_at: T2 }, { created_at: T1 }],
        ['created_at when the effective times tie', { observed_at: T3, created_at: T2 }, { observed_at: T3, created_at: T1 }],
        ['a readable time over an unreadable one', { observed_at: T1 }, { observed_at: 'not-a-date', created_at: T3 }]
    ])('ranks by %s, in either input order', (_rule, winning, losing) => {
        const winner = receiptRun('a', winning);
        const loser = receiptRun('z', losing);

        expect(normalizeWorkflowLedger({ runs: [winner, loser] }).latest_run_receipts).toEqual([winner]);
        expect(normalizeWorkflowLedger({ runs: [loser, winner] }).latest_run_receipts).toEqual([winner]);
    });

    it('falls back to the larger id when every time ties, in either input order', () => {
        const a = receiptRun('a');
        const z = receiptRun('z');

        expect(normalizeWorkflowLedger({ runs: [a, z] }).latest_run_receipts).toEqual([z]);
        expect(normalizeWorkflowLedger({ runs: [z, a] }).latest_run_receipts).toEqual([z]);
    });

    it.each([
        ['another contract version', { contract_version: 'run_receipt.v0' }],
        ['no project_id', { project_id: '' }],
        ['no source.type', { type: '' }],
        ['no source.workflow_id', { workflow_id: '' }],
        ['no source_status', { source_status: '' }],
        ['no evidence_state', { evidence_state: '' }]
    ])('leaves out a newer run with %s but keeps it in runs', (_label, missing) => {
        const valid = receiptRun('valid');
        const invalid = receiptRun('invalid', { observed_at: T3, ...missing });

        const ledger = normalizeWorkflowLedger({ runs: [valid, invalid] });

        expect(ledger.runs).toEqual([valid, invalid]);
        expect(ledger.latest_run_receipts).toEqual([valid]);
    });

    it('tolerates runs without metadata, a receipt or a source', () => {
        const runs = [
            null,
            { id: 'plain', project_id: 'project-a' },
            { id: 'no-receipt', project_id: 'project-a', metadata: { contract_version: 'run_receipt.v1' } },
            { id: 'no-source', project_id: 'project-a', metadata: { contract_version: 'run_receipt.v1', run_receipt: {} } }
        ];

        expect(normalizeWorkflowLedger({ runs }).latest_run_receipts).toEqual([]);
    });

    it('follows createRun without letting a late-arriving older receipt win', () => {
        const repository = new InMemoryWorkflowRepository();
        repository.createRun(receiptRun('first', { observed_at: T2 }));
        repository.createRun(receiptRun('older', { observed_at: T1 }));
        expect(ids(repository.listLatestRunReceipts())).toEqual(['first']);

        repository.createRun(receiptRun('newer', { observed_at: T3 }));
        repository.createRun(receiptRun('other-project', { project_id: 'project-b' }));
        expect(ids(repository.listLatestRunReceipts())).toEqual(['newer', 'other-project']);
        expect(ids(repository.listLatestRunReceipts({ projectId: 'project-b' as never }))).toEqual(['other-project']);
    });

    it('rebuilds after updateRun changes which receipt is the latest', () => {
        const repository = new InMemoryWorkflowRepository();
        repository.createRun(receiptRun('a', { finished_at: T1 }));
        repository.createRun(receiptRun('b', { finished_at: T2 }));

        repository.updateRun('a', { finished_at: T3 });
        expect(ids(repository.listLatestRunReceipts())).toEqual(['a']);

        repository.updateRun('a', { metadata: {} });
        expect(ids(repository.listLatestRunReceipts())).toEqual(['b']);
    });

    it('returns copies, so callers cannot change the stored projection', () => {
        const runs = [receiptRun('a')];
        const ledger = normalizeWorkflowLedger({ runs });
        ledger.latest_run_receipts[0].metadata.run_receipt.source_status = 'changed';
        expect(runs[0].metadata.run_receipt.source_status).toBe('completed');

        const repository = new InMemoryWorkflowRepository();
        repository.createRun(receiptRun('a'));
        repository.listLatestRunReceipts()[0].metadata.run_receipt.source_status = 'changed';
        expect(repository.listLatestRunReceipts()[0].metadata.run_receipt.source_status).toBe('completed');
    });
});

describe('workflowLedgerOwnerError', () => {
    it.each(['missing', 'mismatch'])('carries the code and the reason %s', (reason) => {
        const error = workflowLedgerOwnerError(reason);

        expect(error).toBeInstanceOf(Error);
        expect(error).toMatchObject({
            message: `Workflow ledger owner check failed: ${reason}`,
            code: 'workflow_ledger_organization_mismatch',
            reason
        });
    });
});

describe('InMemoryWorkflowRepository workflow locks', () => {
    const target = { workspace_id: 'workspace-a', workflow_id: 'workflow-a' };
    const lockAs = (locked_by: string, ttl_ms = 1000) => ({ ...target, locked_by, ttl_ms });

    // The clock is frozen at the real current time and only moved by advanceTimersByTime.
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('blocks every owner until the lock expires, then lets another one take over', () => {
        const repository = new InMemoryWorkflowRepository();
        const startedAt = Date.now();

        expect(repository.acquireWorkflowLock(lockAs('owner-a'))).toEqual({
            ...target,
            locked_by: 'owner-a',
            locked_at: new Date(startedAt).toISOString(),
            expires_at: new Date(startedAt + 1000).toISOString()
        });

        vi.advanceTimersByTime(999);
        expect(repository.acquireWorkflowLock(lockAs('owner-a'))).toBeNull();
        expect(repository.acquireWorkflowLock(lockAs('owner-b'))).toBeNull();

        // A lock is already expired at exactly expires_at.
        vi.advanceTimersByTime(1);
        expect(repository.acquireWorkflowLock(lockAs('owner-b'))).toMatchObject({ locked_by: 'owner-b' });
    });

    it('holds a lock for five minutes when no TTL is given', () => {
        const repository = new InMemoryWorkflowRepository();
        repository.acquireWorkflowLock({ ...target, locked_by: 'owner-a' });

        vi.advanceTimersByTime(5 * 60 * 1000 - 1);
        expect(repository.acquireWorkflowLock(lockAs('owner-b'))).toBeNull();
        vi.advanceTimersByTime(1);
        expect(repository.acquireWorkflowLock(lockAs('owner-b'))).not.toBeNull();
    });

    it('refuses release by another owner and keeps the lock held', () => {
        const repository = new InMemoryWorkflowRepository();
        repository.acquireWorkflowLock(lockAs('owner-a'));

        expect(repository.releaseWorkflowLock(lockAs('owner-b'))).toBe(false);
        expect(repository.acquireWorkflowLock(lockAs('owner-b'))).toBeNull();

        expect(repository.releaseWorkflowLock(lockAs('owner-a'))).toBe(true);
        expect(repository.releaseWorkflowLock(lockAs('owner-a'))).toBe(false);
        expect(repository.acquireWorkflowLock(lockAs('owner-b'))).not.toBeNull();
    });

    it('stops the previous owner from releasing a lock that was taken over', () => {
        const repository = new InMemoryWorkflowRepository();
        repository.acquireWorkflowLock(lockAs('owner-a'));
        vi.advanceTimersByTime(1000);
        repository.acquireWorkflowLock(lockAs('owner-b'));

        expect(repository.releaseWorkflowLock(lockAs('owner-a'))).toBe(false);
        expect(repository.acquireWorkflowLock(lockAs('owner-c'))).toBeNull();
    });

    it('scopes a lock to its workspace and workflow', () => {
        const repository = new InMemoryWorkflowRepository();
        repository.acquireWorkflowLock(lockAs('owner-a'));

        expect(repository.acquireWorkflowLock({ ...lockAs('owner-b'), workspace_id: 'workspace-b' })).not.toBeNull();
        expect(repository.acquireWorkflowLock({ ...lockAs('owner-b'), workflow_id: 'workflow-b' })).not.toBeNull();
    });
});
