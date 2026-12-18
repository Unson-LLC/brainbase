import { describe, it, expect, vi } from 'vitest';
import {
    QUEUE_REFERENCE_CODES,
    createQueueReferenceBackend,
    createQueueReferenceSeed,
    type QueueReferenceState,
} from '../src/testing/queue-task-reference-backend.js';

const ctx = (agentId: string, credential: unknown = 'synthetic-credential') => ({ agentId, credential });
const anyBackend = (state: QueueReferenceState = createQueueReferenceSeed(), options = {}) =>
    createQueueReferenceBackend(state, options) as any;
const errorOf = (code: string) => ({ status: 'error', error: { code, message: code } });

describe('QUEUE_REFERENCE_CODES', () => {
    it('maps exactly the seven contract error codes to themselves', () => {
        expect(Object.keys(QUEUE_REFERENCE_CODES).sort()).toEqual(
            [
                'agent_scope_denied',
                'claim_not_held',
                'completion_gate_unmet',
                'idempotency_conflict',
                'task_already_completed',
                'task_not_found',
                'version_conflict',
            ].sort(),
        );
        for (const [key, value] of Object.entries(QUEUE_REFERENCE_CODES)) expect(value).toBe(key);
    });
});

describe('createQueueReferenceSeed', () => {
    it('creates four pending synthetic tasks, t4 assigned to B and the rest to A, with empty collections', () => {
        const seed = createQueueReferenceSeed();
        expect(seed.tasks).toEqual([
            { id: 't1', version: 1, status: 'pending', assignee: 'A', title: 'synthetic-task-1' },
            { id: 't2', version: 1, status: 'pending', assignee: 'A', title: 'synthetic-task-2' },
            { id: 't3', version: 1, status: 'pending', assignee: 'A', title: 'synthetic-task-3' },
            { id: 't4', version: 1, status: 'pending', assignee: 'B', title: 'synthetic-task-4' },
        ]);
        expect(seed).toMatchObject({
            assignable: {},
            claims: {},
            evidence: [],
            completions: [],
            audit: [],
            calls: [],
            operations: {},
            scripted: [],
        });
    });

    it('returns an independent object on every call', () => {
        const a = createQueueReferenceSeed();
        a.tasks[0].status = 'completed';
        a.calls.push({ operation: 'x', agentId: 'A', credentialMatchesAgent: false, input: {} });
        const b = createQueueReferenceSeed();
        expect(b.tasks[0].status).toBe('pending');
        expect(b.calls).toEqual([]);
    });
});

describe('createQueueReferenceBackend state isolation', () => {
    it('does not mutate the initial state and snapshot returns copies', async () => {
        const seed = createQueueReferenceSeed();
        const backend = anyBackend(seed);
        await backend.claim(ctx('A'), { mode: 'task', task_id: 't1', idempotency_key: 'k1' });
        expect(seed.claims).toEqual({});
        expect(seed.calls).toEqual([]);
        const snap = backend.snapshot();
        expect(snap.claims.t1).toEqual({ agent: 'A', claimed_until: '2026-01-01T00:30:00.000Z' });
        snap.tasks[0].status = 'completed';
        snap.claims = {};
        expect(backend.snapshot().tasks[0].status).toBe('pending');
        expect(backend.snapshot().claims.t1).toBeDefined();
    });

    it('records every call with a cloned input and the credential match flag', async () => {
        const backend = anyBackend(createQueueReferenceSeed(), { expectedAgentCredentials: { A: 'cred-a' } });
        const input = { task_id: 't1' };
        await backend.get(ctx('A', 'cred-a'), input);
        await backend.get(ctx('A', 'wrong'), input);
        await backend.get(ctx('B', 'cred-a'), { task_id: 't4' });
        input.task_id = 'mutated';
        const calls = backend.snapshot().calls;
        expect(calls.map((c: any) => c.credentialMatchesAgent)).toEqual([true, false, false]);
        expect(calls[0]).toEqual({ operation: 'get', agentId: 'A', credentialMatchesAgent: true, input: { task_id: 't1' } });
    });

    it('treats every credential as unmatched when no expected credentials are given', async () => {
        const backend = anyBackend();
        await backend.get(ctx('A', undefined), { task_id: 't1' });
        expect(backend.snapshot().calls[0].credentialMatchesAgent).toBe(false);
    });

    it('notifies onChange with a snapshot after successful and failed operations', async () => {
        const onChange = vi.fn();
        const backend = anyBackend(createQueueReferenceSeed(), { onChange });
        await backend.get(ctx('A'), { task_id: 'missing' });
        await backend.get(ctx('A'), { task_id: 't1' });
        expect(onChange).toHaveBeenCalledTimes(2);
        const last = onChange.mock.calls[1][0];
        expect(last.calls).toHaveLength(2);
        last.calls.length = 0;
        expect(backend.snapshot().calls).toHaveLength(2);
    });
});

describe('missing ids and scope', () => {
    it.each(['get', 'claim', 'renew', 'evidence', 'status'])('%s on an unknown task_id returns task_not_found', async (op) => {
        const backend = anyBackend();
        const result = await backend[op](ctx('A'), { task_id: 'no-such-task', expected_version: 1, idempotency_key: `k-${op}` });
        expect(result).toEqual(errorOf(QUEUE_REFERENCE_CODES.task_not_found));
        expect(backend.snapshot().operations).toEqual({});
    });

    it('denies access to a task assigned to another agent unless it is assignable', async () => {
        const seed = createQueueReferenceSeed();
        expect(await anyBackend(seed).get(ctx('A'), { task_id: 't4' })).toEqual(
            errorOf(QUEUE_REFERENCE_CODES.agent_scope_denied),
        );
        seed.assignable.t4 = ['A'];
        const result = await anyBackend(seed).get(ctx('A'), { task_id: 't4' });
        expect(result.status).toBe('ok');
        expect(result.queue.task.id).toBe('t4');
    });

    it('returns no_claimable_task when next-claim finds nothing visible', async () => {
        const result = await anyBackend().claim(ctx('C'), { mode: 'next', idempotency_key: 'n1' });
        expect(result).toEqual({ status: 'ok', queue: { status: 'no_claimable_task' } });
    });

    it('next-claim skips claimed tasks and picks the first free visible one', async () => {
        const backend = anyBackend();
        const first = await backend.claim(ctx('A'), { mode: 'next', idempotency_key: 'n1' });
        const second = await backend.claim(ctx('A'), { mode: 'next', idempotency_key: 'n2' });
        expect(first.queue.task.id).toBe('t1');
        expect(second.queue.task.id).toBe('t2');
        expect(first.queue).toMatchObject({ status: 'claimed', replayed: false, renew_interval_minutes: 10 });
    });
});

describe('list', () => {
    it('filters by visibility and status and paginates with an opaque cursor', async () => {
        const backend = anyBackend();
        const page1 = await backend.list(ctx('A'), { limit: 2 });
        expect(page1.queue.items.map((t: any) => t.id)).toEqual(['t1', 't2']);
        expect(page1.queue.next_cursor).toBe('page/opaque:2');
        const page2 = await backend.list(ctx('A'), { limit: 2, cursor: page1.queue.next_cursor });
        expect(page2.queue.items.map((t: any) => t.id)).toEqual(['t3']);
        expect(page2.queue.next_cursor).toBeNull();
        const none = await backend.list(ctx('A'), { statuses: ['completed'] });
        expect(none.queue).toEqual({ items: [], next_cursor: null });
        const b = await backend.list(ctx('B'), {});
        expect(b.queue.items.map((t: any) => t.id)).toEqual(['t4']);
    });
});

describe('claim and state transition errors', () => {
    it('requires a held claim for renew, evidence and status', async () => {
        const backend = anyBackend();
        for (const op of ['renew', 'evidence', 'status'])
            expect(await backend[op](ctx('A'), { task_id: 't1', expected_version: 1 })).toEqual(
                errorOf(QUEUE_REFERENCE_CODES.claim_not_held),
            );
    });

    it('rejects operations by an agent that does not hold the claim', async () => {
        const seed = createQueueReferenceSeed();
        seed.assignable.t1 = ['B'];
        const backend = anyBackend(seed);
        await backend.claim(ctx('A'), { mode: 'task', task_id: 't1', idempotency_key: 'a1' });
        expect(await backend.claim(ctx('B'), { mode: 'task', task_id: 't1', idempotency_key: 'b1' })).toEqual(
            errorOf(QUEUE_REFERENCE_CODES.claim_not_held),
        );
        expect(await backend.status(ctx('B'), { task_id: 't1', expected_version: 1, to_status: 'started' })).toEqual(
            errorOf(QUEUE_REFERENCE_CODES.claim_not_held),
        );
    });

    it('treats a claim expiring at or before the reference clock as not held', async () => {
        const seed = createQueueReferenceSeed();
        seed.claims.t1 = { agent: 'A', claimed_until: '2026-01-01T00:00:00Z' };
        const backend = anyBackend(seed);
        expect(await backend.renew(ctx('A'), { task_id: 't1' })).toEqual(errorOf(QUEUE_REFERENCE_CODES.claim_not_held));
    });

    it('renew extends the claim by ten minutes', async () => {
        const backend = anyBackend();
        await backend.claim(ctx('A'), { mode: 'task', task_id: 't1', idempotency_key: 'c' });
        const renewed = await backend.renew(ctx('A'), { task_id: 't1', idempotency_key: 'r' });
        expect(renewed.queue.claimed_until).toBe('2026-01-01T00:40:00.000Z');
    });

    it('returns version_conflict without bumping the version', async () => {
        const backend = anyBackend();
        await backend.claim(ctx('A'), { mode: 'task', task_id: 't1', idempotency_key: 'c' });
        expect(await backend.status(ctx('A'), { task_id: 't1', expected_version: 99, to_status: 'started' })).toEqual(
            errorOf(QUEUE_REFERENCE_CODES.version_conflict),
        );
        expect(backend.snapshot().tasks[0].version).toBe(1);
    });

    it('gates done on evidence, then completes and rejects further changes', async () => {
        const backend = anyBackend();
        await backend.claim(ctx('A'), { mode: 'task', task_id: 't1', idempotency_key: 'c' });
        expect(await backend.status(ctx('A'), { task_id: 't1', expected_version: 1, to_status: 'done' })).toEqual(
            errorOf(QUEUE_REFERENCE_CODES.completion_gate_unmet),
        );
        const ev = await backend.evidence(ctx('A'), {
            task_id: 't1',
            expected_version: 1,
            kind: 'synthetic',
            ref: { url: 'synthetic://ref' },
            idempotency_key: 'e',
        });
        expect(ev.queue.task.version).toBe(2);
        const done = await backend.status(ctx('A'), { task_id: 't1', expected_version: 2, to_status: 'done', idempotency_key: 'd' });
        expect(done.queue.task).toMatchObject({ status: 'completed', version: 3 });
        const snap = backend.snapshot();
        expect(snap.completions).toEqual(['t1']);
        expect(snap.audit).toEqual(['t1']);
        expect(snap.evidence).toEqual([{ task_id: 't1', kind: 'synthetic', ref: { url: 'synthetic://ref' } }]);
        expect(await backend.status(ctx('A'), { task_id: 't1', expected_version: 3, to_status: 'started' })).toEqual(
            errorOf(QUEUE_REFERENCE_CODES.task_already_completed),
        );
        expect(await backend.claim(ctx('A'), { mode: 'task', task_id: 't1' })).toEqual(
            errorOf(QUEUE_REFERENCE_CODES.task_already_completed),
        );
    });

    it('maps non-done target statuses to in_progress or waiting', async () => {
        const backend = anyBackend();
        await backend.claim(ctx('A'), { mode: 'task', task_id: 't1', idempotency_key: 'c' });
        const started = await backend.status(ctx('A'), { task_id: 't1', expected_version: 1, to_status: 'started' });
        expect(started.queue.task.status).toBe('in_progress');
        const waiting = await backend.status(ctx('A'), { task_id: 't1', expected_version: 2, to_status: 'blocked' });
        expect(waiting.queue.task.status).toBe('waiting');
    });
});

describe('idempotency', () => {
    it('replays the same claim with replayed=true and rejects a different payload under the same key', async () => {
        const backend = anyBackend();
        const input = { mode: 'task', task_id: 't1', idempotency_key: 'same' };
        const first = await backend.claim(ctx('A'), input);
        const replay = await backend.claim(ctx('A'), input);
        expect(first.queue.replayed).toBe(false);
        expect(replay.queue.replayed).toBe(true);
        expect(await backend.claim(ctx('A'), { ...input, task_id: 't2' })).toEqual(
            errorOf(QUEUE_REFERENCE_CODES.idempotency_conflict),
        );
    });

    it('scopes idempotency keys per agent', async () => {
        const backend = anyBackend();
        await backend.claim(ctx('A'), { mode: 'task', task_id: 't1', idempotency_key: 'shared' });
        const b = await backend.claim(ctx('B'), { mode: 'task', task_id: 't4', idempotency_key: 'shared' });
        expect(b.queue).toMatchObject({ status: 'claimed', replayed: false });
    });
});

describe('scripted responses', () => {
    it('returns a scripted result or throws exception-sentinel at the given call index', async () => {
        const seed = createQueueReferenceSeed();
        seed.scripted = [
            { at: 1, type: 'result', result: { status: 'ok', queue: { synthetic: true } } },
            { at: 2, type: 'reject' },
            { at: 3, type: 'malformed', result: 'not-an-envelope' },
        ];
        const onChange = vi.fn();
        const backend = anyBackend(seed, { onChange });
        expect(await backend.get(ctx('A'), { task_id: 'missing' })).toEqual({ status: 'ok', queue: { synthetic: true } });
        await expect(backend.get(ctx('A'), { task_id: 't1' })).rejects.toThrow('exception-sentinel');
        expect(await backend.list(ctx('A'), {})).toBe('not-an-envelope');
        expect(onChange).toHaveBeenCalledTimes(3);
        expect(backend.snapshot().calls).toHaveLength(3);
    });
});
