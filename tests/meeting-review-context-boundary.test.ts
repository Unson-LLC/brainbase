import { describe, expect, it, vi } from 'vitest';

import { MeetingAutomationContractError, type MeetingReviewPackage } from '../src/meeting-automation.js';
import { runScopedMeetingReview, type MeetingReviewContextPorts } from '../src/meeting-review-context.js';

// Synthetic data and stubbed ports only. The runtime is reached through its
// public ports: an explicit idempotency key makes it look up the ledger with the
// resolved scope first, and the stubbed lookup stops the run there.

class StopAtLedger extends Error {
    constructor(readonly scope: { org_id: string; project_id: string }) {
        super('stopped at ledger lookup');
    }
}

function reviewPackage(extra: Record<string, unknown> = {}): MeetingReviewPackage {
    return {
        meeting_note_summary: {},
        task_candidates: [],
        decision_candidates: [],
        follow_up_draft: { body: '' },
        promotion_candidates: [],
        loop_intent_ids: {},
        ...extra,
    } as MeetingReviewPackage;
}

function stubPorts<Actor>(authorize?: MeetingReviewContextPorts<Actor>['authorize']) {
    const calls: string[] = [];
    const ledger = {
        claimOrReplay: vi.fn(),
        save: vi.fn(),
        readback: vi.fn(),
        findByIdempotencyKey: vi.fn(async (_key: string, scope: { org_id: string; project_id: string }) => {
            calls.push('ledger');
            throw new StopAtLedger(scope);
        }),
    };
    const authorizeSpy = vi.fn(async (scope: { org_id: string; project_id: string }, actor: Actor) => {
        calls.push('authorize');
        await authorize?.(scope, actor);
    });
    const ports: MeetingReviewContextPorts<Actor> = { authorize: authorizeSpy, runtime: { ledger } };
    return { ports, ledger, authorize: authorizeSpy, calls };
}

function input(review_package: MeetingReviewPackage, extra: Record<string, unknown> = {}) {
    return {
        review_package,
        loop_intent_repository: { getLoopIntent: vi.fn() },
        idempotency_key: 'synthetic-key',
        ...extra,
    };
}

async function runAndCatch<Actor>(
    args: ReturnType<typeof input>,
    actor: Actor,
    ports: MeetingReviewContextPorts<Actor>,
): Promise<unknown> {
    try {
        await runScopedMeetingReview(args, actor, ports);
    } catch (error) {
        return error;
    }
    throw new Error('expected runScopedMeetingReview to throw');
}

async function expectContractError(promise: Promise<unknown>, field: string, transition: string) {
    const error = await promise;
    expect(error).toBeInstanceOf(MeetingAutomationContractError);
    const contract = error as MeetingAutomationContractError;
    expect(contract.message).toBe(`Meeting review requires one unambiguous ${field}`);
    expect(contract.code).toBe('validation_error');
    expect(contract.status).toBe(400);
    expect(contract.details).toEqual({ field, state_transition: transition });
}

describe('runScopedMeetingReview scope resolution', () => {
    it('takes the scope from the review package and passes the same scope to authorize and the runtime', async () => {
        const { ports, authorize, ledger, calls } = stubPorts<string>();
        const error = await runAndCatch(input(reviewPackage({ org_id: 'org-a', project_id: 'proj-a' })), 'actor-1', ports);
        expect(error).toBeInstanceOf(StopAtLedger);
        expect((error as StopAtLedger).scope).toEqual({ org_id: 'org-a', project_id: 'proj-a' });
        expect(authorize).toHaveBeenCalledTimes(1);
        expect(authorize).toHaveBeenCalledWith({ org_id: 'org-a', project_id: 'proj-a' }, 'actor-1');
        expect(ledger.findByIdempotencyKey).toHaveBeenCalledWith('synthetic-key', { org_id: 'org-a', project_id: 'proj-a' });
        expect(calls).toEqual(['authorize', 'ledger']);
    });

    it('reads camelCase orgId and projectId from the review package', async () => {
        const { ports, authorize } = stubPorts<string>();
        await runAndCatch(input(reviewPackage({ orgId: 'org-c', projectId: 'proj-c' })), 'actor', ports);
        expect(authorize).toHaveBeenCalledWith({ org_id: 'org-c', project_id: 'proj-c' }, 'actor');
    });

    it('prefers the snake_case key when both spellings are present in the review package', async () => {
        const { ports, authorize } = stubPorts<string>();
        await runAndCatch(input(reviewPackage({
            org_id: 'org-snake', orgId: 'org-camel', project_id: 'proj-snake', projectId: 'proj-camel',
        })), 'actor', ports);
        expect(authorize).toHaveBeenCalledWith({ org_id: 'org-snake', project_id: 'proj-snake' }, 'actor');
    });

    it('trims values and accepts an explicit input scope that agrees with the review package', async () => {
        const { ports, authorize, ledger } = stubPorts<string>();
        await runAndCatch(input(reviewPackage({ org_id: ' org-a ', project_id: 'proj-a\t' }), {
            org_id: '  org-a', project_id: 'proj-a  ',
        }), 'actor', ports);
        expect(authorize).toHaveBeenCalledWith({ org_id: 'org-a', project_id: 'proj-a' }, 'actor');
        expect(ledger.findByIdempotencyKey).toHaveBeenCalledWith('synthetic-key', { org_id: 'org-a', project_id: 'proj-a' });
    });

    it('uses the explicit input scope alone when the review package carries none', async () => {
        const { ports, authorize } = stubPorts<string>();
        await runAndCatch(input(reviewPackage(), { org_id: 'org-in', project_id: 'proj-in' }), 'actor', ports);
        expect(authorize).toHaveBeenCalledWith({ org_id: 'org-in', project_id: 'proj-in' }, 'actor');
    });

    it('falls back to the meeting identity candidates only when no explicit scope exists', async () => {
        const { ports, authorize } = stubPorts<string>();
        await runAndCatch(input(reviewPackage({
            meeting_identity: { candidate_org_id: 'org-m', candidateProjectId: ' proj-m ' },
        })), 'actor', ports);
        expect(authorize).toHaveBeenCalledWith({ org_id: 'org-m', project_id: 'proj-m' }, 'actor');
    });

    it('ignores a differing meeting identity candidate when an explicit scope exists', async () => {
        const { ports, authorize } = stubPorts<string>();
        await runAndCatch(input(reviewPackage({
            org_id: 'org-a',
            project_id: 'proj-a',
            meeting_identity: { candidate_org_id: 'org-other', candidate_project_id: 'proj-other' },
        })), 'actor', ports);
        expect(authorize).toHaveBeenCalledWith({ org_id: 'org-a', project_id: 'proj-a' }, 'actor');
    });

    it('passes the actor object through to authorize unchanged', async () => {
        const actor = { user_id: 'synthetic-user', roles: ['reviewer'] };
        const { ports, authorize } = stubPorts<typeof actor>();
        await runAndCatch(input(reviewPackage({ org_id: 'org-a', project_id: 'proj-a' })), actor, ports);
        expect(authorize.mock.calls[0][1]).toBe(actor);
    });
});

describe('runScopedMeetingReview contract error boundary', () => {
    it('rejects an org_id that conflicts between input and review package before authorizing', async () => {
        const { ports, authorize, ledger } = stubPorts<string>();
        await expectContractError(runAndCatch(input(reviewPackage({ org_id: 'org-a', project_id: 'proj-a' }), {
            org_id: 'org-b',
        }), 'actor', ports), 'org_id', 'conflicting_project_scope');
        expect(authorize).not.toHaveBeenCalled();
        expect(ledger.findByIdempotencyKey).not.toHaveBeenCalled();
        expect(ledger.claimOrReplay).not.toHaveBeenCalled();
    });

    it('rejects a project_id that conflicts between input and review package', async () => {
        const { ports, authorize } = stubPorts<string>();
        await expectContractError(runAndCatch(input(reviewPackage({ org_id: 'org-a', project_id: 'proj-a' }), {
            project_id: 'proj-b',
        }), 'actor', ports), 'project_id', 'conflicting_project_scope');
        expect(authorize).not.toHaveBeenCalled();
    });

    it('reports a conflict even when the meeting identity names one of the candidates', async () => {
        const { ports } = stubPorts<string>();
        await expectContractError(runAndCatch(input(reviewPackage({
            orgId: 'org-a',
            project_id: 'proj-a',
            meeting_identity: { candidate_org_id: 'org-a' },
        }), { org_id: 'org-b' }), 'actor', ports), 'org_id', 'conflicting_project_scope');
    });

    it('rejects a missing org_id with missing_project_candidate', async () => {
        const { ports, authorize, ledger } = stubPorts<string>();
        await expectContractError(runAndCatch(input(reviewPackage({ project_id: 'proj-a' })), 'actor', ports),
            'org_id', 'missing_project_candidate');
        expect(authorize).not.toHaveBeenCalled();
        expect(ledger.findByIdempotencyKey).not.toHaveBeenCalled();
    });

    it('rejects a missing project_id after org_id resolves', async () => {
        const { ports, authorize } = stubPorts<string>();
        await expectContractError(runAndCatch(input(reviewPackage({ org_id: 'org-a' })), 'actor', ports),
            'project_id', 'missing_project_candidate');
        expect(authorize).not.toHaveBeenCalled();
    });

    it('treats whitespace-only and non-string scope values as missing', async () => {
        const { ports } = stubPorts<string>();
        await expectContractError(runAndCatch(input(reviewPackage({ org_id: 42, orgId: '   ', project_id: 'proj-a' }), {
            org_id: '   ',
        }), 'actor', ports), 'org_id', 'missing_project_candidate');
    });

    it('ignores a meeting identity that is not a plain object', async () => {
        for (const meeting_identity of [['org-a'], 'org-a', null]) {
            const { ports, authorize } = stubPorts<string>();
            await expectContractError(runAndCatch(input(reviewPackage({ meeting_identity, project_id: 'proj-a' })),
                'actor', ports), 'org_id', 'missing_project_candidate');
            expect(authorize).not.toHaveBeenCalled();
        }
    });

    it('propagates an authorize rejection without touching any runtime ledger port', async () => {
        const denied = new Error('synthetic denial');
        const { ports, ledger, calls } = stubPorts<string>(async () => {
            throw denied;
        });
        const error = await runAndCatch(input(reviewPackage({ org_id: 'org-a', project_id: 'proj-a' })), 'intruder', ports);
        expect(error).toBe(denied);
        expect(calls).toEqual(['authorize']);
        expect(ledger.findByIdempotencyKey).not.toHaveBeenCalled();
        expect(ledger.claimOrReplay).not.toHaveBeenCalled();
        expect(ledger.save).not.toHaveBeenCalled();
        expect(ledger.readback).not.toHaveBeenCalled();
    });

    it('leaves review package validation to the runtime, after authorization', async () => {
        const { ports, authorize, ledger } = stubPorts<string>();
        const error = await runAndCatch(input(reviewPackage({
            org_id: 'org-a', project_id: 'proj-a', follow_up_draft: {},
        })), 'actor', ports);
        expect(error).toBeInstanceOf(MeetingAutomationContractError);
        expect((error as MeetingAutomationContractError).message).toBe('follow_up_draft.body must be a string');
        expect(authorize).toHaveBeenCalledTimes(1);
        expect(ledger.findByIdempotencyKey).not.toHaveBeenCalled();
    });

    it('propagates a synchronous authorize throw the same way', async () => {
        const ledger = { claimOrReplay: vi.fn(), save: vi.fn(), readback: vi.fn(), findByIdempotencyKey: vi.fn() };
        const ports: MeetingReviewContextPorts<string> = {
            authorize: () => {
                throw new Error('sync denial');
            },
            runtime: { ledger },
        };
        await expect(runScopedMeetingReview(input(reviewPackage({ org_id: 'org-a', project_id: 'proj-a' })), 'x', ports))
            .rejects.toThrow('sync denial');
        expect(ledger.findByIdempotencyKey).not.toHaveBeenCalled();
        expect(ledger.claimOrReplay).not.toHaveBeenCalled();
    });
});
