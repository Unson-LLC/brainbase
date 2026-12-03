import { assessPromotionContent } from './promotion-gate.js';

const DAILY_LIMIT_DEFAULT = 50;

export interface PrivatePreferenceCandidate {
    cognitive_type: string;
    visibility: string;
    sensitivity: string;
    agency_level: string;
    owner_person_id: string;
    actor_person_id: string;
    redaction_status: string;
    id: string;
    body: string;
    confidence: number;
}

export class PrivatePreferencePolicy {
    readonly name = 'private-preference';
    private readonly dailyCounts = new Map<string, number[]>();
    private readonly dailyLimit: number;

    constructor({ dailyLimit = DAILY_LIMIT_DEFAULT } = {}) {
        this.dailyLimit = dailyLimit;
    }

    applies(candidate: PrivatePreferenceCandidate) {
        if (candidate.cognitive_type !== 'preference') {
            return { applies: false, reason: 'cognitive_type-not-preference' };
        }
        if (candidate.visibility !== 'owner') {
            return { applies: false, reason: 'visibility-not-owner' };
        }
        if (candidate.sensitivity !== 'internal') {
            return { applies: false, reason: 'sensitivity-too-high' };
        }
        if (!['synthesize', 'read-only'].includes(candidate.agency_level)) {
            return { applies: false, reason: 'agency-level-not-allowed' };
        }
        if (!candidate.owner_person_id || candidate.owner_person_id !== candidate.actor_person_id) {
            return { applies: false, reason: 'owner-actor-mismatch' };
        }
        if (candidate.redaction_status !== 'none' || assessPromotionContent(candidate.body).verdict !== 'clear') {
            return { applies: false, reason: 'redaction-required' };
        }
        if (this.currentDailyCount(candidate.owner_person_id) >= this.dailyLimit) {
            return { applies: false, reason: 'daily-rate-limit-exceeded' };
        }
        return { applies: true, reason: 'private-preference-auto-promote' };
    }

    /** Rolling 24-hour count for this owner. */
    currentDailyCount(ownerId: string) {
        const list = this.dailyCounts.get(ownerId) || [];
        const cutoff = Date.now() - 24 * 60 * 60 * 1000;
        const recent = list.filter((t) => t >= cutoff);
        if (recent.length !== list.length) this.dailyCounts.set(ownerId, recent);
        return recent.length;
    }

    recordPromote(ownerId: string) {
        const list = this.dailyCounts.get(ownerId) || [];
        list.push(Date.now());
        this.dailyCounts.set(ownerId, list);
    }

    targetSubjectType() {
        return 'person';
    }

    buildGraphPayload(candidate: PrivatePreferenceCandidate) {
        return {
            type: 'person',
            person_id: candidate.owner_person_id,
            preference_attachment: {
                body: candidate.body,
                source_candidate_id: candidate.id,
                confidence: candidate.confidence,
                attached_at: new Date().toISOString()
            }
        };
    }
}
