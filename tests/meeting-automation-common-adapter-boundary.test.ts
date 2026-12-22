import { describe, expect, it, vi } from 'vitest';
import {
    createMeetingAutomationCommonAdapter,
    type MeetingAutomationCommonCore,
} from '../src/meeting-automation-common-adapter.js';
import {
    MeetingAutomationRuntimeError,
    type MeetingAutomationRuntimeInput,
    type MeetingAutomationRuntimePorts,
} from '../src/meeting-automation-runtime.js';

// Synthetic data only: no ledger, repository or network is touched.
const repository = { getLoopIntent: vi.fn() } as unknown as MeetingAutomationRuntimeInput['loop_intent_repository'];
const input = {
    org_id: 'org-synthetic',
    project_id: 'project-synthetic',
    review_package: { org_id: 'org-synthetic', project_id: 'project-synthetic' },
    loop_intent_repository: repository,
    actor_id: 'actor-synthetic',
    idempotency_key: 'idem-synthetic',
} as unknown as MeetingAutomationRuntimeInput;
const ports = {
    ledger: { claimOrReplay: vi.fn(), save: vi.fn(), readback: vi.fn() },
} as unknown as MeetingAutomationRuntimePorts;

function stubCore(impl: (...args: unknown[]) => unknown) {
    const runMeetingAutomationRuntime = vi.fn(impl);
    const core = { runMeetingAutomationRuntime } as unknown as MeetingAutomationCommonCore;
    return { core, runMeetingAutomationRuntime };
}

describe('createMeetingAutomationCommonAdapter delegation boundary', () => {
    it('exposes only a frozen run operation', () => {
        const { core } = stubCore(() => undefined);
        const adapter = createMeetingAutomationCommonAdapter(core);
        expect(Object.keys(adapter)).toEqual(['run']);
        expect(typeof adapter.run).toBe('function');
        expect(Object.isFrozen(adapter)).toBe(true);
    });

    it('delegates run to the core exactly once with the same input and ports references', async () => {
        const result = { status: 'persisted', record: { record_id: 'r-1' } };
        const { core, runMeetingAutomationRuntime } = stubCore(async () => result);
        const adapter = createMeetingAutomationCommonAdapter(core);

        await expect(adapter.run(input, ports)).resolves.toBe(result);
        expect(runMeetingAutomationRuntime).toHaveBeenCalledTimes(1);
        const [passedInput, passedPorts] = runMeetingAutomationRuntime.mock.calls[0];
        expect(passedInput).toBe(input);
        expect(passedPorts).toBe(ports);
    });

    it('does not call the core until run is invoked', () => {
        const { core, runMeetingAutomationRuntime } = stubCore(() => undefined);
        createMeetingAutomationCommonAdapter(core);
        expect(runMeetingAutomationRuntime).not.toHaveBeenCalled();
    });

    it('returns the core return value as-is without awaiting or wrapping it', () => {
        const sentinel = Promise.resolve({ marker: 'sentinel' });
        const { core } = stubCore(() => sentinel);
        const adapter = createMeetingAutomationCommonAdapter(core);
        expect(adapter.run(input, ports)).toBe(sentinel);
    });

    it('reads the core method at call time (late binding)', async () => {
        const first = vi.fn(async () => 'first');
        const second = vi.fn(async () => 'second');
        const core = { runMeetingAutomationRuntime: first } as unknown as MeetingAutomationCommonCore;
        const adapter = createMeetingAutomationCommonAdapter(core);
        (core as { runMeetingAutomationRuntime: unknown }).runMeetingAutomationRuntime = second;

        await expect(adapter.run(input, ports)).resolves.toBe('second');
        expect(first).not.toHaveBeenCalled();
        expect(second).toHaveBeenCalledTimes(1);
    });

    it('propagates a rejected core promise unchanged', async () => {
        const failure = new MeetingAutomationRuntimeError('readback_mismatch', 'synthetic failure', { field: 'x' });
        const { core } = stubCore(async () => { throw failure; });
        const adapter = createMeetingAutomationCommonAdapter(core);

        const caught = await adapter.run(input, ports).catch((error: unknown) => error);
        expect(caught).toBe(failure);
        expect(caught).toMatchObject({ code: 'readback_mismatch', details: { field: 'x' } });
    });

    it('propagates a synchronous core throw unchanged', () => {
        const failure = new Error('synchronous synthetic failure');
        const { core } = stubCore(() => { throw failure; });
        const adapter = createMeetingAutomationCommonAdapter(core);
        expect(() => adapter.run(input, ports)).toThrow(failure);
    });

    it.each([
        ['null', null],
        ['an empty object', {}],
        ['a non-function runMeetingAutomationRuntime', { runMeetingAutomationRuntime: 'not-a-function' }],
    ])('rejects %s as core with a TypeError', (_label, badCore) => {
        expect(() => createMeetingAutomationCommonAdapter(badCore as unknown as MeetingAutomationCommonCore))
            .toThrow(new TypeError('meeting automation common core is required'));
    });

    it('falls back to the real runtime when no core is given (undefined)', async () => {
        const adapter = createMeetingAutomationCommonAdapter();
        const blank = { ...input, org_id: '   ' } as MeetingAutomationRuntimeInput;

        const caught = await adapter.run(blank, ports).catch((error: unknown) => error);
        expect(caught).toBeInstanceOf(MeetingAutomationRuntimeError);
        expect(caught).toMatchObject({ code: 'invalid_scope', details: { field: 'org_id' } });
        expect(ports.ledger.claimOrReplay).not.toHaveBeenCalled();
    });
});
