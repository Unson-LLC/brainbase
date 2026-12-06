import {
    KNOWLEDGE_EVENT_CONTRACT_VERSION,
    knowledgeEventSha256,
    normalizeKnowledgeEvent,
    type KnowledgeEventRecord,
} from './knowledge-event.js';

interface IdentifiedCandidate {
    id: string;
}

interface DecisionCandidate extends IdentifiedCandidate {
    statement: string;
    decision_authority: unknown;
    applicability_scope: unknown;
}

export interface MeetingKnowledgeBridgeInput<Access> {
    packageId: string;
    runId: string;
    projectCode: string;
    access: Access;
    sourceEvent: { event_id: string; occurred_at: string; source_pointer: unknown };
    permissionSnapshot: Record<string, unknown>;
    reviewPackage: {
        decision_candidates: readonly DecisionCandidate[];
        task_candidates?: readonly (IdentifiedCandidate & { title: string })[];
        follow_up_draft?: (IdentifiedCandidate & { body: string }) | null;
    };
    runnerResult: {
        status?: string;
        decision_candidates: readonly IdentifiedCandidate[];
        task_candidates?: readonly IdentifiedCandidate[];
        follow_up_draft?: IdentifiedCandidate | null;
    };
}

export interface MeetingKnowledgeCandidate {
    id: string;
    source_event_ids: readonly string[];
    evidence_ids: readonly string[];
    project_code: string;
    permission_snapshot: Record<string, unknown>;
    recommended_subject_type: 'task' | 'follow_up';
    recommended_subject_id: string;
    body: string;
    target_tier: 'ledger';
    requires_approval: true;
}

export interface MeetingKnowledgeBridgePorts<Access, Result> {
    /** Replay by event_id and reject attempts to change its identity. */
    ingestEvent(event: KnowledgeEventRecord, access: Access): Promise<Result>;
    /** Atomically insert or replay by id and reject conflicting candidate content. */
    putCandidate(candidate: MeetingKnowledgeCandidate, access: Access): Promise<void>;
    now?: () => string;
    /** Preserve the host's persisted IDs when moving an existing bridge to this implementation. */
    makeId?: (prefix: string, ...parts: string[]) => string;
}

function stableId(prefix: string, ...parts: string[]): string {
    return `${prefix}_${knowledgeEventSha256(JSON.stringify(parts)).slice(0, 24)}`;
}

/** ID generation used by hosts whose existing rows were keyed by colon-joined inputs. */
export function legacyMeetingKnowledgeId(prefix: string, ...parts: string[]): string {
    return `${prefix}_${knowledgeEventSha256(parts.join(':')).slice(0, 24)}`;
}

function candidateIdSet(candidates: readonly IdentifiedCandidate[]): Set<string> | null {
    const ids = candidates.map(candidate => candidate?.id);
    const set = new Set(ids);
    return ids.every(id => typeof id === 'string' && id.trim()) && set.size === ids.length ? set : null;
}

export class MeetingKnowledgeEventBridge<Access, Result> {
    constructor(private readonly ports: MeetingKnowledgeBridgePorts<Access, Result>) {}

    preflight(input: MeetingKnowledgeBridgeInput<Access>) {
        const { reviewPackage, runnerResult } = input;
        if (!Array.isArray(reviewPackage?.decision_candidates) || !Array.isArray(runnerResult?.decision_candidates)) {
            return { status: 'partial', failure_reason: 'decision_candidates_missing' } as const;
        }
        const groups = [
            [reviewPackage.decision_candidates, runnerResult.decision_candidates],
            [reviewPackage.task_candidates ?? [], runnerResult.task_candidates ?? []],
            [reviewPackage.follow_up_draft ? [reviewPackage.follow_up_draft] : [],
                runnerResult.follow_up_draft ? [runnerResult.follow_up_draft] : []],
        ] as const;
        for (const [reviewed, generated] of groups) {
            const reviewedIds = candidateIdSet(reviewed);
            const generatedIds = candidateIdSet(generated);
            if (!reviewedIds || !generatedIds) {
                return { status: 'partial', failure_reason: 'candidate_id_invalid' } as const;
            }
            if (reviewedIds.size !== generatedIds.size || [...reviewedIds].some(id => !generatedIds.has(id))) {
                return { status: 'partial', failure_reason: 'candidate_id_set_mismatch' } as const;
            }
        }
        if (runnerResult.status && runnerResult.status !== 'completed') {
            return { status: 'partial', failure_reason: 'runner_incomplete' } as const;
        }
        return null;
    }

    async ingest(input: MeetingKnowledgeBridgeInput<Access>) {
        const failure = this.preflight(input);
        if (failure) return failure;

        const { packageId, runId, access, sourceEvent, permissionSnapshot, reviewPackage } = input;
        const makeId = this.ports.makeId ?? stableId;
        const episodeId = makeId('episode', packageId, runId);
        const capturedAt = (this.ports.now ?? (() => new Date().toISOString()))();
        const events = reviewPackage.decision_candidates.map(decision => normalizeKnowledgeEvent({
            schema_version: KNOWLEDGE_EVENT_CONTRACT_VERSION,
            event_id: makeId('kev', packageId, runId, decision.id),
            occurred_at: sourceEvent.occurred_at,
            captured_at: capturedAt,
            source: { type: 'meeting_review_package', id: packageId, run_id: runId },
            subject: { type: 'decision', id: decision.id },
            decision_authority: decision.decision_authority,
            applicability_scope: decision.applicability_scope,
            permission_snapshot: permissionSnapshot,
            source_pointer: sourceEvent.source_pointer,
            body_hash: `sha256:${knowledgeEventSha256(decision.statement)}`,
            parent_episode_id: episodeId,
            decision: { statement: decision.statement },
        }));
        const draft = reviewPackage.follow_up_draft;
        const candidates = [
            ...(reviewPackage.task_candidates ?? []).map(task => ({ ...task, body: task.title, type: 'task' as const })),
            ...(draft ? [{ ...draft, type: 'follow_up' as const }] : []),
        ];
        if (candidates.some(candidate => typeof candidate.body !== 'string' || !candidate.body.trim())) {
            return { status: 'partial', failure_reason: 'candidate_body_invalid' } as const;
        }
        const results: Result[] = [];
        for (const event of events) {
            results.push(await this.ports.ingestEvent(event, access));
        }
        for (const candidate of candidates) {
            const sourceId = makeId(`meeting_${candidate.type}`, packageId, runId, candidate.id);
            await this.ports.putCandidate({
                id: makeId('cand', sourceId),
                source_event_ids: [sourceId],
                evidence_ids: [sourceEvent.event_id],
                project_code: input.projectCode,
                permission_snapshot: permissionSnapshot,
                recommended_subject_type: candidate.type,
                recommended_subject_id: candidate.id,
                body: candidate.body,
                target_tier: 'ledger',
                requires_approval: true,
            }, access);
        }
        return {
            status: 'completed' as const,
            parent_episode_id: episodeId,
            decision_count: results.length,
            decision_results: results,
            task_candidates: (reviewPackage.task_candidates ?? []).map(task => ({ ...task, status: 'approval_required' as const })),
            follow_up_draft: draft ? { ...draft, status: 'draft_only' as const, external_send_required_approval: true as const } : null,
        };
    }
}
