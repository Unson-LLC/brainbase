import {
    MEETING_REVIEW_HUMAN_STEP_DEFINITIONS,
    MEETING_REVIEW_OUTPUT_DEFINITIONS,
} from './meeting-automation.js';
import type {
    MeetingAutomationRuntimePorts,
    MeetingAutomationRuntimeRecord,
} from './meeting-automation-runtime.js';

export function buildMeetingReviewLedgerEntry(record: MeetingAutomationRuntimeRecord) {
    const ids = record.review_package.loop_intent_ids as Record<string, unknown> | undefined;
    const requireVerifiedIntent = (key: string) => {
        const value = ids?.[key];
        const id = typeof value === 'string' ? value.trim() : '';
        if (typeof id !== 'string' || !id || !record.verified_loop_intents.includes(id)) {
            throw new TypeError(`Unverified meeting review loop intent: ${key}`);
        }
        return id;
    };

    return {
        record,
        outputs: MEETING_REVIEW_OUTPUT_DEFINITIONS.map(definition => ({
            ...definition,
            id: `${record.record_id}:${definition.id}`,
            loop_intent_id: requireVerifiedIntent(definition.loop_intent_key),
            status: 'waiting_human' as const,
            payload: record.review_package[definition.package_key],
        })),
        human_steps: MEETING_REVIEW_HUMAN_STEP_DEFINITIONS.map(definition => ({
            ...definition,
            id: `${record.record_id}:${definition.id}`,
            loop_intent_id: requireVerifiedIntent(definition.loop_intent_key),
            status: 'pending' as const,
        })),
    };
}

export type MeetingReviewLedgerEntry = ReturnType<typeof buildMeetingReviewLedgerEntry>;
type RuntimeLedger = MeetingAutomationRuntimePorts['ledger'];

export interface MeetingReviewLedgerRepository extends Omit<RuntimeLedger, 'save'> {
    /** Persist the review, draft outputs and approval steps in one atomic write. */
    saveEntry(entry: MeetingReviewLedgerEntry): ReturnType<RuntimeLedger['save']>;
}

export function createMeetingReviewLedger(repository: MeetingReviewLedgerRepository): RuntimeLedger {
    return {
        claimOrReplay: request => repository.claimOrReplay(request),
        readback: (recordId, scope) => repository.readback(recordId, scope),
        findByIdempotencyKey: repository.findByIdempotencyKey?.bind(repository),
        save: record => repository.saveEntry(buildMeetingReviewLedgerEntry(record)),
    };
}
