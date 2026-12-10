import { createHash } from 'node:crypto';
import { JUDGMENT_EVENT_READBACK_SCHEMA_VERSION as READBACK_SCHEMA_VERSION } from './judgment-event-outbox.js';

const TRANSPORT_FAILURE_CODE = 'knowledge_event_delivery_transport_failed';

function responseRecord(body) {
    const candidates = [
        body,
        body?.result,
        body?.data,
        body?.receipt,
        body?.cycle
    ];
    return candidates.find((candidate) => candidate
        && typeof candidate === 'object'
        && !Array.isArray(candidate)
        && ('event_id' in candidate || 'candidate_id' in candidate || 'schema_version' in candidate))
        || candidates.find((candidate) => candidate
            && typeof candidate === 'object'
            && !Array.isArray(candidate))
        || null;
}

function deliveryProjectCode(event) {
    return event?.project_code || event?.applicability_scope?.project_code || null;
}

function cycleEndpoint(endpoint, eventId, projectCode) {
    let url;
    try {
        url = new URL(endpoint);
    } catch {
        const error = new Error('knowledge_event_readback_endpoint_invalid');
        error.code = 'knowledge_event_readback_endpoint_invalid';
        error.phase = 'readback';
        throw error;
    }
    const pathname = url.pathname.replace(/\/+$/u, '');
    const cyclePath = pathname.endsWith('/events')
        ? `${pathname.slice(0, -'/events'.length)}/cycles/${encodeURIComponent(eventId)}`
        : `${pathname}/cycles/${encodeURIComponent(eventId)}`;
    url.pathname = cyclePath || `/cycles/${encodeURIComponent(eventId)}`;
    url.searchParams.set('project_code', projectCode);
    return url.toString();
}

function deliveryHeaders({ internalApiKey, serviceToken, organizationId }) {
    const headers = { 'Content-Type': 'application/json' };
    if (internalApiKey) headers['x-internal-api-key'] = internalApiKey;
    else if (serviceToken) headers.Authorization = `Bearer ${serviceToken}`;
    if (organizationId) headers['x-brainbase-organization-id'] = organizationId;
    return headers;
}

function errorWithCode(message, code, phase, extra = {}) {
    const error = new Error(message);
    error.code = code;
    error.phase = phase;
    Object.assign(error, extra);
    return error;
}

async function requestOrTransportFailure(fetchImpl, url, init, phase) {
    if (typeof fetchImpl !== 'function') {
        throw errorWithCode(
            'knowledge event delivery transport failed',
            TRANSPORT_FAILURE_CODE,
            phase,
            { transport: true }
        );
    }
    try {
        return await fetchImpl(url, init);
    } catch (cause) {
        throw errorWithCode(
            'knowledge event delivery transport failed',
            TRANSPORT_FAILURE_CODE,
            phase,
            { transport: true, cause }
        );
    }
}

async function responseJson(response, code, phase) {
    if (typeof response?.json !== 'function') {
        throw errorWithCode(code, code, phase, { httpStatus: response?.status ?? null });
    }
    try {
        return await response.json();
    } catch (cause) {
        throw errorWithCode(code, code, phase, {
            httpStatus: response?.status ?? null,
            cause
        });
    }
}

function responseStatus(response) {
    return Number.isInteger(response?.status) ? response.status : null;
}

function resolveOrganization(event, organizationId, organizationFromCredential) {
    const eventOrganizationId = event?.organization_id
        || event?.applicability_scope?.organization_id
        || null;
    if (eventOrganizationId && organizationId && eventOrganizationId !== organizationId) {
        throw errorWithCode(
            'knowledge_event_organization_context_conflict',
            'knowledge_event_organization_context_conflict',
            'post'
        );
    }
    const deliveryOrganizationId = eventOrganizationId || organizationId || null;
    if (!deliveryOrganizationId && !organizationFromCredential) {
        throw errorWithCode(
            'knowledge_event_organization_context_required',
            'knowledge_event_organization_context_required',
            'post'
        );
    }
    return deliveryOrganizationId;
}

function validateEventContext(event, organizationId, organizationFromCredential, phase) {
    if (!event?.event_id) {
        throw errorWithCode(
            'knowledge_event_event_id_required',
            'knowledge_event_event_id_required',
            phase
        );
    }
    const projectCode = deliveryProjectCode(event);
    if (!projectCode) {
        throw errorWithCode(
            'knowledge_event_project_code_required',
            'knowledge_event_project_code_required',
            phase
        );
    }
    try {
        return { organizationId: resolveOrganization(event, organizationId, organizationFromCredential), projectCode };
    } catch (error) {
        error.phase = phase;
        throw error;
    }
}

/**
 * Adapt the existing runtime HTTP/auth/org boundary to the OSS delivery port.
 * The common core never receives credentials, tenant context, or fetch.
 *
 * @param {{
 *   endpoint?: string,
 *   organizationId?: string | null,
 *   internalApiKey?: string | null,
 *   serviceToken?: string | null,
 *   organizationFromCredential?: boolean,
 *   fetchImpl?: typeof fetch
 * }} [options]
 * @returns {import('./judgment-event-outbox.js').JudgmentOutboxDeliveryPort}
 */
export function createJudgmentKnowledgeEventOssDeliveryPort({
    endpoint,
    organizationId = null,
    internalApiKey = null,
    serviceToken = null,
    organizationFromCredential = false,
    fetchImpl = globalThis.fetch
} = {}) {
    const headersFor = (event, phase) => {
        const context = validateEventContext(
            event,
            organizationId,
            organizationFromCredential,
            phase
        );
        return {
            ...context,
            headers: deliveryHeaders({
                internalApiKey,
                serviceToken,
                organizationId: context.organizationId
            })
        };
    };

    // Opaque destination identity: endpoint, credential and explicit
    // organization. A one-way digest, so a receipt never stores a credential,
    // yet a different Bearer token (e.g. organizationFromCredential) is a
    // different destination and its receipt is never reused.
    const destinationKey = createHash('sha256')
        .update(JSON.stringify([
            'brainbase.knowledge_event_destination.v1',
            endpoint ?? null,
            internalApiKey ? 'internal_api_key' : serviceToken ? 'service_token' : 'none',
            internalApiKey || serviceToken || null,
            organizationId ?? null,
            Boolean(organizationFromCredential)
        ]))
        .digest('hex');

    return {
        organizationId: organizationId ?? null,
        destinationKey,
        async post(event) {
            const context = headersFor(event, 'post');
            const response = await requestOrTransportFailure(fetchImpl, endpoint, {
                method: 'POST',
                headers: context.headers,
                body: JSON.stringify(event)
            }, 'post');
            const status = responseStatus(response);
            if (!response?.ok) {
                throw errorWithCode(
                    'knowledge event delivery failed',
                    status === 409 ? 'knowledge_event_conflict' : 'knowledge_event_delivery_http_error',
                    'post',
                    { httpStatus: status }
                );
            }
            const body = await responseJson(response, 'knowledge_event_delivery_ack_missing', 'post');
            const record = responseRecord(body);
            if (record?.event_id !== event.event_id) {
                throw errorWithCode(
                    'knowledge_event_delivery_ack_identity_mismatch',
                    'knowledge_event_delivery_ack_identity_mismatch',
                    'post',
                    { httpStatus: status }
                );
            }
            if (typeof record?.candidate_id !== 'string' || record.candidate_id.length === 0) {
                throw errorWithCode(
                    'knowledge_event_delivery_ack_missing_candidate',
                    'knowledge_event_delivery_ack_missing_candidate',
                    'post',
                    { httpStatus: status }
                );
            }
            const ack = {
                event_id: event.event_id,
                candidate_id: record.candidate_id,
                http_status: status,
                received_at: new Date().toISOString()
            };
            if (typeof record.processing_stage === 'string') ack.processing_stage = record.processing_stage;
            if (typeof record.semantic_state === 'string') ack.semantic_state = record.semantic_state;
            if (record.idempotent === true) ack.idempotent = true;
            return ack;
        },

        async readback({ event, post }) {
            const context = headersFor(event, 'readback');
            const url = cycleEndpoint(endpoint, event.event_id, context.projectCode);
            const response = await requestOrTransportFailure(fetchImpl, url, {
                method: 'GET',
                headers: context.headers
            }, 'readback');
            const status = responseStatus(response);
            if (!response?.ok) {
                throw errorWithCode(
                    'knowledge event readback failed',
                    'knowledge_event_readback_http_error',
                    'readback',
                    { httpStatus: status }
                );
            }
            const body = await responseJson(response, 'knowledge_event_readback_body_missing', 'readback');
            const record = responseRecord(body);
            if (record?.schema_version !== READBACK_SCHEMA_VERSION) {
                throw errorWithCode(
                    'knowledge_event_readback_schema_mismatch',
                    'knowledge_event_readback_schema_mismatch',
                    'readback',
                    { httpStatus: status }
                );
            }
            if (record.event_id !== event.event_id || record.candidate_id !== post.candidate_id) {
                throw errorWithCode(
                    'knowledge_event_readback_identity_mismatch',
                    'knowledge_event_readback_identity_mismatch',
                    'readback',
                    { httpStatus: status }
                );
            }
            if (record.processing_stage !== 'retrievable' || record.semantic_state !== 'active') {
                throw errorWithCode(
                    'knowledge_event_readback_not_retrievable',
                    'knowledge_event_readback_not_retrievable',
                    'readback',
                    { httpStatus: status }
                );
            }
            const readback = {
                schema_version: READBACK_SCHEMA_VERSION,
                event_id: event.event_id,
                candidate_id: post.candidate_id,
                processing_stage: record.processing_stage,
                semantic_state: record.semantic_state,
                readback_at: new Date().toISOString()
            };
            if (typeof record.retrievable_at === 'string') readback.retrievable_at = record.retrievable_at;
            return readback;
        }
    };
}
