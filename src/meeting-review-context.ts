import { MeetingAutomationContractError, type MeetingReviewPackage } from './meeting-automation.js';
import {
    runMeetingAutomationRuntime,
    type MeetingAutomationRuntimeInput,
    type MeetingAutomationRuntimePorts,
} from './meeting-automation-runtime.js';

export type MeetingReviewInput = Omit<MeetingAutomationRuntimeInput, 'org_id' | 'project_id' | 'review_package'> & {
    org_id?: string;
    project_id?: string;
    review_package: MeetingReviewPackage;
};

export interface MeetingReviewContextPorts<Actor> {
    authorize(scope: { org_id: string; project_id: string }, actor: Actor): void | Promise<void>;
    runtime: MeetingAutomationRuntimePorts;
}

function readString(record: Record<string, unknown>, snake: string, camel: string) {
    const value = record[snake] ?? record[camel];
    return typeof value === 'string' ? value.trim() : '';
}

function resolveId(field: string, values: readonly string[], fallback: string) {
    const candidates = [...new Set(values.filter(Boolean))];
    if (candidates.length === 0 && fallback) return fallback;
    if (candidates.length !== 1) {
        throw new MeetingAutomationContractError(`Meeting review requires one unambiguous ${field}`, {
            field,
            state_transition: candidates.length ? 'conflicting_project_scope' : 'missing_project_candidate',
        });
    }
    return candidates[0];
}

export function resolveMeetingReviewScope(input: MeetingReviewInput) {
    const review = input.review_package;
    const identity = review.meeting_identity;
    const meeting = identity && typeof identity === 'object' && !Array.isArray(identity)
        ? identity as Record<string, unknown>
        : {};
    const org_id = resolveId('org_id', [
        input.org_id?.trim() ?? '',
        readString(review, 'org_id', 'orgId'),
    ], readString(meeting, 'candidate_org_id', 'candidateOrgId'));
    const project_id = resolveId('project_id', [
        input.project_id?.trim() ?? '',
        readString(review, 'project_id', 'projectId'),
    ], readString(meeting, 'candidate_project_id', 'candidateProjectId'));
    return {
        org_id,
        project_id,
        case_scope: input.case_scope ?? (readString(review, 'case_scope', 'caseScope') ||
            readString(meeting, 'case_scope', 'caseScope') || null),
    };
}

/** Authenticate the resolved scope before reading any ledger state or running host ports. */
export async function runScopedMeetingReview<Actor>(
    input: MeetingReviewInput,
    actor: Actor,
    ports: MeetingReviewContextPorts<Actor>,
) {
    const scope = resolveMeetingReviewScope(input);
    await ports.authorize({ org_id: scope.org_id, project_id: scope.project_id }, actor);
    return runMeetingAutomationRuntime({ ...input, ...scope }, ports.runtime);
}
