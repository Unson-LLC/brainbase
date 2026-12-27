import { describe, expect, it, vi } from 'vitest';

import {
    MeetingAutomationContractError,
    type MeetingReviewPackage,
} from '../src/meeting-automation.js';
import {
    resolveMeetingReviewScope,
    runScopedMeetingReview,
    type MeetingReviewContextPorts,
    type MeetingReviewInput,
} from '../src/meeting-review-context.js';

// Synthetic data and stubbed ports only. The runtime is reached through its
// public ports: an explicit idempotency key makes it look up the ledger with
// the resolved scope first, and the stubbed lookup stops the run there.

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

function input(review_package: MeetingReviewPackage, extra: Record<string, unknown> = {}): MeetingReviewInput {
    return {
        review_package,
        loop_intent_repository: { getLoopIntent: vi.fn() },
        ...extra,
    } as MeetingReviewInput;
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

function expectScopeError<T>(
    run: () => T,
    field: string,
    stateTransition: 'conflicting_project_scope' | 'missing_project_candidate',
) {
    let caught: unknown;
    try {
        run();
    } catch (error) {
        caught = error;
    }
    expect(caught).toBeInstanceOf(MeetingAutomationContractError);
    const contract = caught as MeetingAutomationContractError;
    expect(contract.message).toBe(`Meeting review requires one unambiguous ${field}`);
    expect(contract.code).toBe('validation_error');
    expect(contract.statusCode).toBe(400);
    expect(contract.status).toBe(400);
    expect(contract.details).toEqual({ field, state_transition: stateTransition });
}

async function runAndCatch<Actor>(
    args: MeetingReviewInput,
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

async function expectContractError(
    promise: Promise<unknown>,
    field: string,
    stateTransition: 'conflicting_project_scope' | 'missing_project_candidate',
) {
    const error = await promise;
    expect(error).toBeInstanceOf(MeetingAutomationContractError);
    const contract = error as MeetingAutomationContractError;
    expect(contract.message).toBe(`Meeting review requires one unambiguous ${field}`);
    expect(contract.code).toBe('validation_error');
    expect(contract.status).toBe(400);
    expect(contract.details).toEqual({ field, state_transition: stateTransition });
}

describe('resolveMeetingReviewScope', () => {
    it('resolves the scope from the review package', () => {
        expect(resolveMeetingReviewScope(input(reviewPackage({
            org_id: 'org-package',
            project_id: 'project-package',
        })))).toEqual({
            org_id: 'org-package',
            project_id: 'project-package',
            case_scope: null,
        });
    });

    it('reads camelCase aliases from the review package', () => {
        expect(resolveMeetingReviewScope(input(reviewPackage({
            orgId: 'org-camel',
            projectId: 'project-camel',
        })))).toEqual({
            org_id: 'org-camel',
            project_id: 'project-camel',
            case_scope: null,
        });
    });

    it('prefers snake_case when both spellings are present', () => {
        expect(resolveMeetingReviewScope(input(reviewPackage({
            org_id: 'org-snake',
            orgId: 'org-camel',
            project_id: 'project-snake',
            projectId: 'project-camel',
        })))).toEqual({
            org_id: 'org-snake',
            project_id: 'project-snake',
            case_scope: null,
        });
    });

    it('trims each scope value and collapses agreeing explicit and package candidates', () => {
        expect(resolveMeetingReviewScope(input(reviewPackage({
            org_id: ' org-package ',
            project_id: '\tproject-package\n',
        }), {
            org_id: '  org-package',
            project_id: 'project-package  ',
        }))).toEqual({
            org_id: 'org-package',
            project_id: 'project-package',
            case_scope: null,
        });
    });

    it('uses explicit input scope when the review package has none', () => {
        expect(resolveMeetingReviewScope(input(reviewPackage(), {
            org_id: ' org-input ',
            project_id: ' project-input ',
        }))).toEqual({
            org_id: 'org-input',
            project_id: 'project-input',
            case_scope: null,
        });
    });

    it('falls back to trimmed meeting identity candidates only without explicit scope', () => {
        expect(resolveMeetingReviewScope(input(reviewPackage({
            meeting_identity: {
                candidate_org_id: ' org-fallback ',
                candidateProjectId: ' project-fallback ',
            },
        })))).toEqual({
            org_id: 'org-fallback',
            project_id: 'project-fallback',
            case_scope: null,
        });
    });

    it('ignores differing meeting identity candidates when explicit scope resolves', () => {
        expect(resolveMeetingReviewScope(input(reviewPackage({
            org_id: 'org-explicit',
            project_id: 'project-explicit',
            meeting_identity: {
                candidate_org_id: 'org-fallback',
                candidate_project_id: 'project-fallback',
            },
        })))).toEqual({
            org_id: 'org-explicit',
            project_id: 'project-explicit',
            case_scope: null,
        });
    });

    it('resolves case_scope from explicit input, then package, then meeting identity', () => {
        const scopeFields = { org_id: 'org-package', project_id: 'project-package' };
        expect(resolveMeetingReviewScope(input(reviewPackage({
            ...scopeFields,
            case_scope: 'package-case',
            meeting_identity: { case_scope: 'identity-case' },
        }), { case_scope: 'input-case' })).case_scope).toBe('input-case');
        expect(resolveMeetingReviewScope(input(reviewPackage({
            ...scopeFields,
            case_scope: ' package-case ',
            meeting_identity: { case_scope: 'identity-case' },
        }))).case_scope).toBe('package-case');
        expect(resolveMeetingReviewScope(input(reviewPackage({
            ...scopeFields,
            caseScope: 'packageCamelCase',
        }))).case_scope).toBe('packageCamelCase');
        expect(resolveMeetingReviewScope(input(reviewPackage({
            ...scopeFields,
            meeting_identity: { caseScope: ' identity-camel ' },
        }))).case_scope).toBe('identity-camel');
        expect(resolveMeetingReviewScope(input(reviewPackage(scopeFields)))).toEqual({
            org_id: 'org-package',
            project_id: 'project-package',
            case_scope: null,
        });
    });

    it('rejects conflicting org_id candidates', () => {
        expectScopeError(() => resolveMeetingReviewScope(input(reviewPackage({
            org_id: 'org-package',
            project_id: 'project-package',
        }), { org_id: 'org-input' })), 'org_id', 'conflicting_project_scope');
    });

    it('rejects conflicting project_id candidates', () => {
        expectScopeError(() => resolveMeetingReviewScope(input(reviewPackage({
            org_id: 'org-package',
            project_id: 'project-package',
        }), { project_id: 'project-input' })), 'project_id', 'conflicting_project_scope');
    });

    it('rejects a missing org_id even when the project resolves', () => {
        expectScopeError(() => resolveMeetingReviewScope(input(reviewPackage({
            project_id: 'project-package',
        }))), 'org_id', 'missing_project_candidate');
    });

    it('rejects a missing project_id even when the org resolves', () => {
        expectScopeError(() => resolveMeetingReviewScope(input(reviewPackage({
            org_id: 'org-package',
        }))), 'project_id', 'missing_project_candidate');
    });

    it('treats blank and non-string candidates as missing', () => {
        expectScopeError(() => resolveMeetingReviewScope(input(reviewPackage({
            org_id: 42,
            orgId: '   ',
            project_id: 'project-package',
        }), { org_id: '   ' })), 'org_id', 'missing_project_candidate');
    });

    it('ignores non-object meeting_identity values', () => {
        for (const meeting_identity of [['org-candidate'], 'org-candidate', 42, null]) {
            expectScopeError(() => resolveMeetingReviewScope(input(reviewPackage({
                meeting_identity,
                project_id: 'project-package',
            }))), 'org_id', 'missing_project_candidate');
        }
    });
});

describe('runScopedMeetingReview authorization and scope boundary', () => {
    it('authorizes the resolved scope before touching the runtime ledger', async () => {
        const { ports, authorize, ledger, calls } = stubPorts<string>();
        const error = await runAndCatch(input(reviewPackage({
            org_id: 'org-package',
            project_id: 'project-package',
        }), { idempotency_key: 'synthetic-key' }), 'actor-1', ports);
        expect(error).toBeInstanceOf(StopAtLedger);
        expect((error as StopAtLedger).scope).toEqual({ org_id: 'org-package', project_id: 'project-package' });
        expect(authorize).toHaveBeenCalledTimes(1);
        expect(authorize).toHaveBeenCalledWith({ org_id: 'org-package', project_id: 'project-package' }, 'actor-1');
        expect(ledger.findByIdempotencyKey).toHaveBeenCalledWith('synthetic-key', {
            org_id: 'org-package',
            project_id: 'project-package',
        });
        expect(calls).toEqual(['authorize', 'ledger']);
    });

    it('passes nested actor data through to authorize unchanged', async () => {
        const actor = { user_id: 'synthetic-user', roles: ['reviewer'], metadata: { source: 'stub' } };
        const { ports, authorize } = stubPorts<typeof actor>();
        await runAndCatch(input(reviewPackage({
            org_id: 'org-package',
            project_id: 'project-package',
        }), { idempotency_key: 'synthetic-key' }), actor, ports);
        expect(authorize).toHaveBeenCalledTimes(1);
        expect(authorize.mock.calls[0][1]).toBe(actor);
    });

    it('rejects a contract error before authorization or any runtime port', async () => {
        const { ports, authorize, ledger, calls } = stubPorts<string>();
        const error = await runAndCatch(input(reviewPackage({
            org_id: 'org-package',
            project_id: 'project-package',
        }), {
            org_id: 'org-other',
            idempotency_key: 'synthetic-key',
        }), 'actor', ports);
        expect(error).toBeInstanceOf(MeetingAutomationContractError);
        expect((error as MeetingAutomationContractError).details).toEqual({
            field: 'org_id',
            state_transition: 'conflicting_project_scope',
        });
        expect(calls).toEqual([]);
        expect(authorize).not.toHaveBeenCalled();
        expect(ledger.findByIdempotencyKey).not.toHaveBeenCalled();
        expect(ledger.claimOrReplay).not.toHaveBeenCalled();
        expect(ledger.save).not.toHaveBeenCalled();
        expect(ledger.readback).not.toHaveBeenCalled();
    });

    it('reports a conflict even when the meeting identity names one of the candidates', async () => {
        const { ports } = stubPorts<string>();
        await expectContractError(runAndCatch(input(reviewPackage({
            orgId: 'org-package',
            project_id: 'project-package',
            meeting_identity: { candidate_org_id: 'org-package' },
        }), { org_id: 'org-other' }), 'actor', ports), 'org_id', 'conflicting_project_scope');
    });

    it('reports a missing project_id before authorization', async () => {
        const { ports, authorize } = stubPorts<string>();
        await expectContractError(runAndCatch(input(reviewPackage({
            org_id: 'org-package',
        }), { idempotency_key: 'synthetic-key' }), 'actor', ports),
        'project_id', 'missing_project_candidate');
        expect(authorize).not.toHaveBeenCalled();
    });

    it('propagates an asynchronous authorize rejection without touching the runtime', async () => {
        const denied = new Error('synthetic denial');
        const { ports, ledger, calls } = stubPorts<string>(async () => {
            throw denied;
        });
        const error = await runAndCatch(input(reviewPackage({
            org_id: 'org-package',
            project_id: 'project-package',
        }), { idempotency_key: 'synthetic-key' }), 'intruder', ports);
        expect(error).toBe(denied);
        expect(calls).toEqual(['authorize']);
        expect(ledger.findByIdempotencyKey).not.toHaveBeenCalled();
        expect(ledger.claimOrReplay).not.toHaveBeenCalled();
        expect(ledger.save).not.toHaveBeenCalled();
        expect(ledger.readback).not.toHaveBeenCalled();
    });

    it('propagates a synchronous authorize throw without touching the runtime', async () => {
        const denied = new Error('synchronous denial');
        const ledger = {
            claimOrReplay: vi.fn(),
            save: vi.fn(),
            readback: vi.fn(),
            findByIdempotencyKey: vi.fn(),
        };
        const ports: MeetingReviewContextPorts<string> = {
            authorize: () => {
                throw denied;
            },
            runtime: { ledger },
        };
        const error = await runAndCatch(input(reviewPackage({
            org_id: 'org-package',
            project_id: 'project-package',
        }), { idempotency_key: 'synthetic-key' }), 'intruder', ports);
        expect(error).toBe(denied);
        expect(ledger.findByIdempotencyKey).not.toHaveBeenCalled();
        expect(ledger.claimOrReplay).not.toHaveBeenCalled();
        expect(ledger.save).not.toHaveBeenCalled();
        expect(ledger.readback).not.toHaveBeenCalled();
    });

    it('leaves review package validation to the runtime, after authorization', async () => {
        const { ports, authorize, ledger, calls } = stubPorts<string>();
        const error = await runAndCatch(input(reviewPackage({
            org_id: 'org-package',
            project_id: 'project-package',
            follow_up_draft: {},
        }), { idempotency_key: 'synthetic-key' }), 'actor', ports);
        expect(error).toBeInstanceOf(MeetingAutomationContractError);
        expect((error as MeetingAutomationContractError).message).toBe('follow_up_draft.body must be a string');
        expect(calls).toEqual(['authorize']);
        expect(authorize).toHaveBeenCalledTimes(1);
        expect(ledger.findByIdempotencyKey).not.toHaveBeenCalled();
    });
});
