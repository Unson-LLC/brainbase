import { KnowledgeEventConflictError } from './knowledge-event-service.js';

const REQUIRED_FIELDS = [
    'schema_version',
    'event_id',
    'occurred_at',
    'captured_at',
    'source',
    'subject',
    'decision_authority',
    'applicability_scope',
    'permission_snapshot',
    'source_pointer',
    'body_hash',
    'parent_episode_id'
];

export class KnowledgeEventValidationError extends Error {
    constructor(field, message = `knowledge_event.v1 field is required: ${field}`) {
        super(message);
        this.name = 'KnowledgeEventValidationError';
        this.code = 'knowledge_event_invalid';
        this.field = field;
    }
}

export class KnowledgeEventCandidateIdRequiredError extends Error {
    constructor(eventId, subjectType) {
        super(`non-episode knowledge event requires a non-empty candidate_id: ${eventId} (subject.type=${subjectType || 'unknown'})`);
        this.name = 'KnowledgeEventCandidateIdRequiredError';
        this.code = 'knowledge_event_candidate_id_required';
        this.event_id = eventId;
        this.subject_type = subjectType || null;
    }
}

const NON_EPISODE_REQUIRED_CANDIDATE_SUBJECTS = new Set(['decision', 'distilled_candidate']);

export function isRawEpisodeEvent(event) {
    const subjectType = event?.subject?.type;
    if (subjectType === 'episode') return true;
    if (event?.target_tier === 'episode' && !NON_EPISODE_REQUIRED_CANDIDATE_SUBJECTS.has(subjectType)) {
        return true;
    }
    return false;
}

/**
 * RFC-002 PR-3 Contract 1: conditional candidate_id: null verification.
 * Only episode events may legitimately have candidate_id === null (with
 * candidateCreated === false when provided); non-episode subjects (decision,
 * distilled_candidate, etc.) always require a non-empty string candidate_id.
 */
export function isValidKnowledgeEventCandidateIdPair({
    subjectType,
    postCandidateId,
    readbackCandidateId,
    candidateCreated = undefined,
    targetTier = undefined
} = {}) {
    if (postCandidateId !== readbackCandidateId) return false;
    const isEpisode = subjectType === 'episode'
        || (targetTier === 'episode' && !NON_EPISODE_REQUIRED_CANDIDATE_SUBJECTS.has(subjectType));
    if (isEpisode) {
        if (postCandidateId === null) {
            if (candidateCreated !== undefined && candidateCreated !== false) return false;
            return true;
        }
        return typeof postCandidateId === 'string' && postCandidateId.trim().length > 0;
    }
    return typeof postCandidateId === 'string' && postCandidateId.trim().length > 0;
}

export class InMemoryKnowledgeEventRepository {
    constructor() {
        this.events = new Map();
        this.searchDocuments = new Map();
        this.feedback = [];
    }

    async findById(eventId) {
        const event = this.events.get(eventId);
        return event ? structuredClone(event) : null;
    }

    async create(event) {
        if (this.events.has(event.event_id)) {
            throw new KnowledgeEventConflictError(event.event_id);
        }
        const record = {
            ...structuredClone(event),
            project_code: event.applicability_scope?.project_code || null,
            stage_history: []
        };
        this.events.set(event.event_id, record);
        return structuredClone(record);
    }

    async appendStage(eventId, stageEntry) {
        const event = this.events.get(eventId);
        if (!event) throw new Error(`knowledge event not found: ${eventId}`);
        event.stage_history.push(structuredClone(stageEntry));
    }

    async saveResult(eventId, result) {
        const event = this.events.get(eventId);
        if (!event) throw new Error(`knowledge event not found: ${eventId}`);
        event.result = structuredClone(result);
        event.candidate_id = result.candidate_id || null;
    }

    async listFeedback({ projectCode = null, since = null, until = null, eventIds = null } = {}) {
        const eventIdSet = Array.isArray(eventIds) ? new Set(eventIds) : null;
        const sinceEpoch = since ? Date.parse(String(since)) : null;
        const untilEpoch = until ? Date.parse(String(until)) : null;
        return this.feedback.flatMap((feedback) => {
            const event = this.events.get(feedback.event_id);
            if (!event) return [];
            if (projectCode && event.project_code !== projectCode
                && event.applicability_scope?.project_code !== projectCode) return [];
            if (eventIdSet && !eventIdSet.has(feedback.event_id)) return [];
            const createdEpoch = Date.parse(String(feedback.created_at || ''));
            if (sinceEpoch !== null && (!Number.isFinite(createdEpoch) || createdEpoch < sinceEpoch)) return [];
            if (untilEpoch !== null && (!Number.isFinite(createdEpoch) || createdEpoch >= untilEpoch)) return [];
            return [{
                ...structuredClone(feedback),
                created_at: Number.isFinite(createdEpoch)
                    ? new Date(createdEpoch).toISOString()
                    : null,
                event: {
                    event_id: event.event_id,
                    project_code: event.project_code || event.applicability_scope?.project_code || null,
                    source: structuredClone(event.source || {}),
                    source_pointer: structuredClone(event.source_pointer || {}),
                    parent_episode_id: event.parent_episode_id || null,
                    applicability_scope: structuredClone(event.applicability_scope || {})
                }
            }];
        });
    }

    async transaction(work) {
        const snapshot = {
            events: structuredClone(this.events),
            searchDocuments: structuredClone(this.searchDocuments),
            feedback: structuredClone(this.feedback)
        };
        const tx = {
            getEvent: async (id) => this.events.get(id) || null,
            insertEvent: async (event) => {
                if (this.events.has(event.event_id)) throw new KnowledgeEventConflictError(event.event_id);
                const record = { ...structuredClone(event), semantic_state: event.semantic_state || 'active' };
                this.events.set(event.event_id, record);
                return record;
            },
            updateSemanticState: async (id, semanticState) => {
                const event = this.events.get(id);
                if (!event) {
                    const error = new Error(`knowledge event not found: ${id}`);
                    error.code = 'knowledge_event_not_found';
                    throw error;
                }
                event.semantic_state = semanticState;
            },
            replaceSearchDocument: async (oldId, newId) => {
                this.searchDocuments.delete(oldId);
                this.searchDocuments.set(newId, { current: true });
            },
            removeSearchDocument: async (id) => this.searchDocuments.delete(id),
            appendFeedback: async (feedback) => this.feedback.push({
                ...structuredClone(feedback),
                created_at: feedback.created_at || new Date().toISOString()
            })
        };
        try {
            return await work(tx);
        } catch (error) {
            this.events = snapshot.events;
            this.searchDocuments = snapshot.searchDocuments;
            this.feedback = snapshot.feedback;
            throw error;
        }
    }
}

function optionalTrimmedString(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed || null;
}

function normalizeReviewPromise(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'object' || Array.isArray(value)) return undefined;
    const reviewAt = optionalTrimmedString(value.review_at);
    const revisitWhen = optionalTrimmedString(value.revisit_when);
    const owner = optionalTrimmedString(value.owner);
    const successMetric = optionalTrimmedString(value.success_metric);
    if (!reviewAt || !revisitWhen || !owner || !successMetric) return undefined;
    return {
        review_at: reviewAt,
        revisit_when: revisitWhen,
        owner,
        success_metric: successMetric
    };
}

function requireKnowledgeEvent(event) {
    for (const field of REQUIRED_FIELDS) {
        if (event?.[field] === undefined || event?.[field] === null || event?.[field] === '') {
            throw new KnowledgeEventValidationError(field);
        }
    }
    if (event.schema_version !== 'knowledge_event.v1') {
        throw new KnowledgeEventValidationError('schema_version', 'schema_version must be knowledge_event.v1');
    }
    if (event.decision !== undefined && event.decision !== null) {
        if (typeof event.decision !== 'object' || Array.isArray(event.decision)) {
            throw new KnowledgeEventValidationError('decision', 'decision must be an object');
        }
        if (event.decision.title !== undefined && event.decision.title !== null && typeof event.decision.title !== 'string') {
            throw new KnowledgeEventValidationError('decision.title', 'decision.title must be a string or null');
        }
        if (event.decision.rationale !== undefined && event.decision.rationale !== null && typeof event.decision.rationale !== 'string') {
            throw new KnowledgeEventValidationError('decision.rationale', 'decision.rationale must be a string or null');
        }
        if (normalizeReviewPromise(event.decision.review_promise) === undefined) {
            throw new KnowledgeEventValidationError(
                'decision.review_promise',
                'decision.review_promise must be null or { review_at, revisit_when, owner, success_metric }'
            );
        }
    }
}

function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

function sameEventIdentity(existing, incoming) {
    const requiredIdentityFields = [
        'body_hash',
        'source_pointer',
        'subject',
        'decision_authority',
        'applicability_scope',
        'permission_snapshot',
        'parent_episode_id'
    ];
    const hasCompletePersistedInput = existing?.payload?.schema_version === 'knowledge_event.v1'
        && existing.payload.event_id === existing.event_id
        && requiredIdentityFields.every((field) => existing.payload[field] !== undefined);
    const persistedInput = hasCompletePersistedInput
        ? existing.payload
        : existing;
    const identityFields = [
        'body_hash',
        'source_pointer',
        'subject',
        'decision_authority',
        'applicability_scope',
        'permission_snapshot',
        'parent_episode_id',
        'organization_id',
        'sensitivity',
        'role_min',
        'venue'
    ];
    return identityFields.every((field) => persistedInput[field] === undefined
        || canonicalJson(persistedInput[field]) === canonicalJson(incoming[field]));
}

function decisionQuarantineReason(event) {
    if (event.subject?.type !== 'decision') return null;
    if (!event.decision?.statement) return 'decision_statement_missing';
    if (!event.subject?.id) return 'stable_subject_id_missing';
    if (!event.decision_authority?.authorized
        || !event.decision_authority?.decider_id
        || !event.decision_authority?.domain) return 'decision_authority_missing';
    if (!event.applicability_scope?.project_code || !event.applicability_scope?.scope) {
        return 'applicability_scope_missing';
    }
    if (!event.source_pointer?.uri || !event.body_hash) return 'source_evidence_missing';
    if (event.unresolved_conflict) return 'unresolved_conflict';
    if (event.permission_snapshot?.contains_pii) return 'personal_data_detected';
    return null;
}

function candidateInput(event, quarantineReason, authenticatedOwnerPersonId = null) {
    const isDecision = event.subject?.type === 'decision';
    const isDistilledCandidate = event.subject?.type === 'distilled_candidate';
    const autoPromote = isDecision && !quarantineReason;
    const targetTier = autoPromote
        ? 'graph'
        : (isDistilledCandidate ? (event.target_tier || 'ledger') : (event.target_tier || 'episode'));
    return {
        cognitive_type: isDecision ? 'claim' : (isDistilledCandidate ? (event.cognitive_type || 'insight') : 'observation'),
        owner_person_id: authenticatedOwnerPersonId
            || event.decision_authority?.decider_id
            || event.subject?.id
            || 'brainbase',
        actor_person_id: event.decision_authority?.decider_id || event.subject?.id || 'brainbase',
        source_system: event.source?.type || 'knowledge_event',
        source_event_ids: [event.event_id],
        organization_id: event.organization_id,
        project_code: event.applicability_scope?.project_code || null,
        org_ids: event.applicability_scope?.org_ids || [],
        project_ids: event.applicability_scope?.project_code ? [event.applicability_scope.project_code] : [],
        visibility: event.permission_snapshot?.visibility || 'owner',
        sensitivity: event.permission_snapshot?.sensitivity || 'internal',
        role_min: event.role_min || 'member',
        permission_snapshot: event.permission_snapshot,
        evidence_ids: Array.isArray(event.evidence_ids) && event.evidence_ids.length > 0 ? event.evidence_ids : [event.event_id],
        body: event.decision?.statement || event.payload?.summary || event.body || event.body_hash,
        recommended_subject_type: event.subject?.type || null,
        recommended_subject_id: event.subject?.id || null,
        processing_stage: 'received',
        semantic_state: 'active',
        target_tier: targetTier,
        promotion_status: autoPromote ? 'auto_promoted' : 'candidate',
        requires_approval: targetTier === 'episode' ? false : !autoPromote
    };
}

function graphPayload(event, candidateId) {
    const title = optionalTrimmedString(event.decision.title)
        || optionalTrimmedString(event.decision.statement)
        || event.decision.statement;
    const rationale = optionalTrimmedString(event.decision.rationale) ?? null;
    const reviewPromise = normalizeReviewPromise(event.decision.review_promise) ?? null;
    return {
        title,
        statement: event.decision.statement,
        rationale,
        review_promise: reviewPromise,
        // Every Graph decision write requires an explicit status
        // (CON-DECISION-STATUS-001); an authorized decision event is decided.
        status: 'decided',
        version: event.version || '1',
        applicability_scope: event.applicability_scope,
        decision_authority: event.decision_authority,
        occurred_at: event.occurred_at,
        derived_from_event_id: event.event_id,
        derived_from_candidate_id: candidateId,
        source_pointer: event.source_pointer,
        semantic_state: 'active',
        searchable: true
    };
}

export class KnowledgeEventIngestionService {
    constructor({ eventRepository, candidateRepository, graphRepository, externalActions, now = () => new Date().toISOString() }) {
        this.eventRepository = eventRepository;
        this.candidateRepository = candidateRepository;
        this.graphRepository = graphRepository;
        this.externalActions = externalActions;
        this.now = now;
        this.inFlight = new Map();
    }

    async _appendEventOnlyStage(eventRepository, eventId, stage, client) {
        const entry = { stage, occurred_at: this.now() };
        if (client) {
            await eventRepository.appendStage(eventId, entry, { client });
            return;
        }
        await eventRepository.appendStage(eventId, entry);
    }

    async _appendStage(eventRepository, eventId, candidateId, stage, client) {
        if (client) {
            await this.candidateRepository.transitionProcessingStage(candidateId, stage, { client });
            await eventRepository.appendStage(eventId, { stage, occurred_at: this.now() }, { client });
            return;
        }
        await this.candidateRepository.transitionProcessingStage(candidateId, stage);
        await eventRepository.appendStage(eventId, { stage, occurred_at: this.now() });
    }

    async _ingest(event, {
        eventRepository = this.eventRepository,
        client = null,
        access = null,
        skipGraphProjection = false
    } = {}) {
        requireKnowledgeEvent(event);
        const existing = client
            ? await eventRepository.findById(event.event_id, { client })
            : await eventRepository.findById(event.event_id);
        if (existing) {
            if (!sameEventIdentity(existing, event)) throw new KnowledgeEventConflictError(event.event_id);
            return { ...(existing.result || { event_id: event.event_id }), idempotent: true };
        }

        let quarantineReason = decisionQuarantineReason(event);
        if (!quarantineReason && event.subject?.type === 'decision') {
            try {
                const authorityVerification = await this.graphRepository.verifyDecisionAuthority({
                    project_code: event.applicability_scope.project_code,
                    decider_id: event.decision_authority.decider_id,
                    decision_domain: event.decision_authority.domain
                }, { client, access });
                if (authorityVerification === false) quarantineReason = 'decision_authority_unverified';
                if (authorityVerification?.verified === false) {
                    quarantineReason = authorityVerification.reason || 'decision_authority_unverified';
                }
            } catch {
                quarantineReason = 'decision_authority_unverified';
            }
        }
        if (!quarantineReason && event.subject?.type === 'decision'
            && typeof this.graphRepository.findDecisionById === 'function') {
            await eventRepository.lockDecisionSubject?.(event.subject.id, { client });
            const existingDecision = await this.graphRepository.findDecisionById(event.subject.id, { client, access });
            if (existingDecision
                && existingDecision.semantic_state !== 'retracted'
                && existingDecision.payload?.statement !== event.decision.statement
                && !event.corrects_event_id) {
                quarantineReason = 'unresolved_conflict';
            }
        }
        let createdEvent;
        if (client) {
            createdEvent = await eventRepository.create(event, { client });
            if (createdEvent?.idempotent) {
                if (!sameEventIdentity(createdEvent, event)) throw new KnowledgeEventConflictError(event.event_id);
                return { ...(createdEvent.result || { event_id: event.event_id }), idempotent: true };
            }
            await eventRepository.appendStage(
                event.event_id,
                { stage: 'received', occurred_at: this.now() },
                { client }
            );
        } else {
            createdEvent = await eventRepository.create(event);
            if (createdEvent?.idempotent) {
                if (!sameEventIdentity(createdEvent, event)) throw new KnowledgeEventConflictError(event.event_id);
                return { ...(createdEvent.result || { event_id: event.event_id }), idempotent: true };
            }
            await eventRepository.appendStage(event.event_id, { stage: 'received', occurred_at: this.now() });
        }

        if (isRawEpisodeEvent(event)) {
            await this._appendEventOnlyStage(eventRepository, event.event_id, 'indexed', client);
            await this._appendEventOnlyStage(eventRepository, event.event_id, 'retrievable', client);
            const result = {
                event_id: event.event_id,
                candidate_id: null,
                graph_entity_id: null,
                processing_stage: 'retrievable',
                semantic_state: 'active',
                candidate_created: false,
                target_tier: 'episode'
            };
            if (client) await eventRepository.saveResult?.(event.event_id, result, { client });
            else await eventRepository.saveResult?.(event.event_id, result);
            return result;
        }

        const candidate = client
            ? await this.candidateRepository.create(candidateInput(event, quarantineReason, access?.personId), { client })
            : await this.candidateRepository.create(candidateInput(event, quarantineReason, access?.personId));
        if (typeof candidate?.id !== 'string' || candidate.id.trim().length === 0) {
            throw new KnowledgeEventCandidateIdRequiredError(event.event_id, event.subject?.type);
        }
        await this._appendStage(eventRepository, event.event_id, candidate.id, 'queued', client);
        await this._appendStage(eventRepository, event.event_id, candidate.id, 'extracted', client);
        await this._appendStage(eventRepository, event.event_id, candidate.id, 'resolved', client);

        if (quarantineReason) {
            await this.candidateRepository.updateSemanticState(
                candidate.id,
                'quarantined',
                client ? { client, reason: quarantineReason } : { reason: quarantineReason }
            );
            const result = {
                event_id: event.event_id,
                candidate_id: candidate.id,
                processing_stage: 'resolved',
                semantic_state: 'quarantined',
                quarantine_reason: quarantineReason
            };
            if (client) await eventRepository.saveResult?.(event.event_id, result, { client });
            else await eventRepository.saveResult?.(event.event_id, result);
            return result;
        }

        let graphEntityId = null;
        if (!skipGraphProjection && event.subject.type === 'decision') {
            const graphInput = {
                id: event.subject.id,
                payload: graphPayload(event, candidate.id)
            };
            let graphEntity;
            try {
                graphEntity = client
                    ? await this.graphRepository.upsertDecision(graphInput, { client, access })
                    : await this.graphRepository.upsertDecision(graphInput);
            } catch (error) {
                if (error?.code !== 'knowledge_graph_subject_conflict') throw error;
                const conflictReason = 'unresolved_conflict';
                await this.candidateRepository.updateSemanticState(
                    candidate.id,
                    'quarantined',
                    client ? { client, reason: conflictReason } : { reason: conflictReason }
                );
                const result = {
                    event_id: event.event_id,
                    candidate_id: candidate.id,
                    processing_stage: 'resolved',
                    semantic_state: 'quarantined',
                    quarantine_reason: conflictReason
                };
                if (client) await eventRepository.saveResult?.(event.event_id, result, { client });
                else await eventRepository.saveResult?.(event.event_id, result);
                return result;
            }
            graphEntityId = graphEntity.id;
            await this.candidateRepository.transitionWithAudit(
                candidate.id,
                'promoted_to_graph',
                {
                    actor_person_id: event.decision_authority.decider_id,
                    decision_owner_person_id: event.decision_authority.decider_id,
                    decision_reason: 'knowledge_event_graph_promotion',
                    evidence_ids: [event.event_id]
                },
                {
                    ...(client ? { client } : {}),
                    requires_approval: false,
                    promoted_graph_entity_id: graphEntityId
                }
            );
        }
        await this._appendStage(eventRepository, event.event_id, candidate.id, 'indexed', client);
        await this._appendStage(eventRepository, event.event_id, candidate.id, 'retrievable', client);
        const result = {
            event_id: event.event_id,
            candidate_id: candidate.id,
            graph_entity_id: graphEntityId,
            processing_stage: 'retrievable',
            semantic_state: 'active'
        };
        if (client) await eventRepository.saveResult?.(event.event_id, result, { client });
        else await eventRepository.saveResult?.(event.event_id, result);
        return result;
    }

    async ingest(event, context = {}) {
        const organizationId = context.access?.organizationId
            || context.access?.tenantId
            || event.organization_id
            || event.applicability_scope?.organization_id
            || null;
        const scopedEvent = {
            ...event,
            ...(organizationId ? { organization_id: organizationId } : {}),
            ...(event.applicability_scope ? {
                applicability_scope: {
                    ...event.applicability_scope,
                    ...(organizationId ? { organization_id: organizationId } : {})
                }
            } : {})
        };
        const scopedContext = organizationId
            ? {
                ...context,
                access: { ...(context.access || {}), organizationId }
            }
            : context;
        requireKnowledgeEvent(scopedEvent);
        const inFlightKey = canonicalJson([scopedEvent.event_id, scopedContext.access ?? null]);
        const active = this.inFlight.get(inFlightKey);
        if (active) {
            if (!sameEventIdentity(active.event, scopedEvent)) throw new KnowledgeEventConflictError(scopedEvent.event_id);
            const result = await active.promise;
            return { ...result, idempotent: true };
        }
        const operation = this._ingestWithContext(scopedEvent, scopedContext);
        this.inFlight.set(inFlightKey, { event: structuredClone(scopedEvent), promise: operation });
        try {
            return await operation;
        } finally {
            this.inFlight.delete(inFlightKey);
        }
    }

    /**
     * Persist an event inside a caller-owned transaction without opening a
     * second transaction. Promotion flows use this to record the
     * organization review event before their explicit normalized Graph write;
     * the event service must not project the same decision implicitly.
     */
    async ingestInTransaction(event, {
        client,
        access = null,
        skipGraphProjection = false
    } = {}) {
        if (!client) {
            const error = new Error('knowledge_event_transaction_required');
            error.code = 'knowledge_event_transaction_required';
            throw error;
        }
        await this.eventRepository.ensureSchema?.();
        return this._ingest(event, {
            eventRepository: this.eventRepository,
            client,
            access,
            skipGraphProjection
        });
    }

    /**
     * Complete an event-only ingestion after a caller-owned Graph mutation.
     * The candidate transition must use that same transaction client so an
     * organization promotion cannot commit a Graph entity while leaving its
     * Candidate in the pre-projection state.
     */
    async reconcileGraphProjection(candidateId, graphEntityId, {
        client,
        eventId,
        actorPersonId,
        decisionOwnerPersonId,
        access = null
    } = {}) {
        if (!client) {
            const error = new Error('knowledge_event_transaction_required');
            error.code = 'knowledge_event_transaction_required';
            throw error;
        }
        if (!candidateId || !graphEntityId || !eventId || !actorPersonId || !decisionOwnerPersonId) {
            const error = new Error('knowledge_event_graph_projection_reconciliation_invalid');
            error.code = 'knowledge_event_graph_projection_reconciliation_invalid';
            throw error;
        }
        if (typeof this.candidateRepository?.findById !== 'function'
            || typeof this.candidateRepository?.transitionWithAudit !== 'function') {
            const error = new Error('knowledge_event_candidate_repository_unavailable');
            error.code = 'knowledge_event_candidate_repository_unavailable';
            throw error;
        }
        if (typeof this.eventRepository?.saveResult !== 'function') {
            const error = new Error('knowledge_event_repository_unavailable');
            error.code = 'knowledge_event_repository_unavailable';
            throw error;
        }
        const candidate = await this.candidateRepository.findById(candidateId, { client });
        if (!candidate) {
            const error = new Error(`candidate not found: ${candidateId}`);
            error.code = 'knowledge_event_candidate_not_found';
            throw error;
        }
        const transitionPlan = {
            candidate: [
                ['pending_approval', 'knowledge_event_graph_promotion_review_requested'],
                ['approved', 'knowledge_event_graph_promotion_approved'],
                ['promoted_to_graph', 'knowledge_event_graph_promotion']
            ],
            gate_classified: [
                ['pending_approval', 'knowledge_event_graph_promotion_review_requested'],
                ['approved', 'knowledge_event_graph_promotion_approved'],
                ['promoted_to_graph', 'knowledge_event_graph_promotion']
            ],
            pending_approval: [
                ['approved', 'knowledge_event_graph_promotion_approved'],
                ['promoted_to_graph', 'knowledge_event_graph_promotion']
            ],
            approved: [['promoted_to_graph', 'knowledge_event_graph_promotion']],
            auto_promoted: [['promoted_to_graph', 'knowledge_event_graph_promotion']]
        }[candidate.promotion_status];
        if (!transitionPlan) {
            const error = new Error(`knowledge_event_candidate_reconciliation_invalid_status:${candidate.promotion_status}`);
            error.code = 'knowledge_event_candidate_reconciliation_invalid_status';
            throw error;
        }
        let candidateTransition = null;
        for (const [nextStatus, decisionReason] of transitionPlan) {
            candidateTransition = await this.candidateRepository.transitionWithAudit(
                candidateId,
                nextStatus,
                {
                    actor_person_id: actorPersonId,
                    decision_owner_person_id: decisionOwnerPersonId,
                    decision_reason: decisionReason,
                    evidence_ids: [eventId]
                },
                {
                    client,
                    ...(nextStatus === 'promoted_to_graph' ? {
                        requires_approval: false,
                        promoted_graph_entity_id: graphEntityId
                    } : {})
                }
            );
        }
        const event = await this.eventRepository.saveResult(eventId, {
            event_id: eventId,
            candidate_id: candidateId,
            graph_entity_id: graphEntityId,
            processing_stage: 'retrievable',
            semantic_state: 'active'
        }, { client, access });
        if (!event) {
            const error = new Error('knowledge_event_graph_projection_readback_failed');
            error.code = 'knowledge_event_graph_projection_readback_failed';
            throw error;
        }
        return { candidateTransition, event };
    }

    async _ingestWithContext(event, context = {}) {
        await this.eventRepository.ensureSchema?.();
        if (context.transaction) {
            return this._ingest(event, {
                eventRepository: context.transaction,
                client: context.transaction.client || null,
                access: context.access || null
            });
        }
        if (typeof this.eventRepository.withTransaction === 'function') {
            return this.eventRepository.withTransaction((transactionRepository) => this._ingest(event, {
                eventRepository: transactionRepository,
                client: transactionRepository.client,
                access: context.access || null
            }), { access: context.access || null });
        }
        return this._ingest(event, context);
    }
}

export { KnowledgeEventIngestionService as KnowledgeEventService, KnowledgeEventConflictError };
