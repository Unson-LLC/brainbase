import { decodeCompanyAuthorityResponse } from './tools/shareable-person-profile-tools.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  authenticateProject,
  fetchAuthenticatedJson,
  toolError,
  type AuthenticatedApiDependencies,
  type ToolResult,
} from './host-tools/authenticated-api-tool.js';
import {
  handleKnowledgeEventToolCall,
  knowledgeEventTools,
} from './knowledge-event-tools.js';
import {
  handleKnowledgeLookupToolCall as handlePublicKnowledgeLookupToolCall,
  knowledgeLookupTools,
  type KnowledgeLookupDependencies,
} from './knowledge-lookup.js';
import {
  handleGraphRetrievalToolCall,
  retrieveGraphEntityForLookup,
} from './tools/graph-retrieval.js';
import { getPublicType } from './entity-indexer.js';
import { BODY_EVIDENCE_FIELDS } from './retrieval/evidence.js';
import { GraphAPISource, publicProfileString, type GraphEntity } from './sources/graphapi-source.js';

export type KnowledgeResolutionToolDependencies = AuthenticatedApiDependencies & {
  /** Host authentication and transport for the project-scoped resolve and retrieve routes. */
  authenticatedApi?: {
    authenticateProject: typeof authenticateProject;
    fetchAuthenticatedJson: typeof fetchAuthenticatedJson;
  };
  /** Host Graph source for projecting an authorized exact lookup result. */
  graphSourceFactory?: (
    apiUrl: string,
    tokenManager: AuthenticatedApiDependencies['tokenManager'],
    projectCodes?: string[],
  ) => Pick<GraphAPISource, 'convertEntity'>;
  companyAuthorityResponse?: string;
  runtimeApiUrl?: string;
  runtimeServiceToken?: string;
  commonContracts?: {
    normalizeKnowledgeEvent?: (value: unknown) => unknown;
  };
};

const defaultAuthenticatedApi = { authenticateProject, fetchAuthenticatedJson };

const LOOKUP_EXCERPT_LIMIT = 1_000;
const PERSON_LOOKUP_STRING_FIELDS = ['bio', 'display_name', 'org', 'role', 'title', 'department'] as const;
const PERSON_EXTRA_PROJECTED_FIELDS = [
  'bio',
  'display_name',
  'department',
  'raci_roles',
  'project_memberships',
  'membership_roles',
  'sources',
] as const;

/**
 * The body evidence a knowledge lookup reports for one entity. Search and read
 * use the same values, so a read supplies every field a search showed: the
 * non-empty strings, as the excerpt a search shows. An app profile is curated
 * by its projection, so it reports only the summary and description the
 * projection keeps.
 */
function lookupBodyFields(entityType: string, values: Record<string, unknown>): Record<string, string> {
  const publicType = getPublicType(entityType);
  const app = publicType === 'app';
  const fields: Record<string, string> = {};
  for (const field of BODY_EVIDENCE_FIELDS) {
    const value = values[field];
    if (!isNonEmptyString(value)) continue;
    if (app && !(field === 'summary'
      ? publicProfileString(value) !== undefined
      : field === 'description' && value.trim().length <= LOOKUP_EXCERPT_LIMIT)) continue;
    fields[field] = value.length > LOOKUP_EXCERPT_LIMIT ? `${value.slice(0, LOOKUP_EXCERPT_LIMIT - 3)}...` : value;
  }
  if (publicType === 'person') {
    for (const field of PERSON_LOOKUP_STRING_FIELDS) {
      const value = values[field];
      if (!isNonEmptyString(value)) continue;
      fields[field] = value.length > LOOKUP_EXCERPT_LIMIT ? `${value.slice(0, LOOKUP_EXCERPT_LIMIT - 3)}...` : value;
    }
  }
  return fields;
}

/** The display names a search shows; an app profile projects no title. */
function lookupDisplayNames(entityType: string, values: Record<string, unknown>): Record<string, string> {
  const name = isNonEmptyString(values.name) ? values.name : undefined;
  const title = getPublicType(entityType) !== 'app' && isNonEmptyString(values.title) ? values.title : undefined;
  const displayName = title ?? name;
  return { ...(name ? { name } : {}), ...(title ? { title } : {}), ...(displayName ? { display_name: displayName } : {}) };
}

function withLookupFields(result: ToolResult): ToolResult {
  if (result.status !== 'ok' || !isRecord(result.data) || !Array.isArray(result.data.candidates)) return result;
  const candidates = result.data.candidates.map((candidate: unknown) => {
    if (!isRecord(candidate)) return candidate;
    const entityType = String(candidate.entity_type ?? candidate.type ?? '');
    const names = lookupDisplayNames(entityType, candidate);
    return {
      ...candidate,
      name: names.name ?? null,
      title: names.title ?? null,
      display_name: names.display_name ?? null,
      evidence: lookupBodyFields(entityType, isRecord(candidate.evidence) ? candidate.evidence : {}),
    };
  });
  return { ...result, data: { ...result.data, candidates } };
}

/**
 * Adapt the authenticated Graph retrieval implementation to the public,
 * transport-free knowledge lookup contract.  Authentication and tenant scope
 * remain entirely on this side of the package boundary.
 */
function knowledgeLookupDependencies(dependencies: KnowledgeResolutionToolDependencies): KnowledgeLookupDependencies {
  return {
    search: async (input) => {
      const result = await handleGraphRetrievalToolCall('search', {
        query: input.query,
        types: input.entity_types,
        required_fields: input.required_fields,
        inspect_relations: false,
        ...(input.seed_ids ? { seed_ids: input.seed_ids } : {}),
      }, dependencies);
      return result
        ? withLookupFields(result)
        : toolError('unavailable', 'brainbase_knowledge_lookup_unavailable', 'Graph retrieval action was not handled', []);
    },
    read: async (input) => retrieveGraphEntityForLookup({
      id: input.entity_id,
      type: input.entity_type,
      required_fields: input.required_fields,
    }, dependencies),
    followRelation: async (input) => {
      const result = await handleGraphRetrievalToolCall('search', {
        query: input.query,
        types: input.target_types ?? input.entity_types,
        required_fields: input.required_fields,
        inspect_relations: false,
        plan: {
          seed_ids: input.seed_ids,
          steps: [{
            relation: input.relation,
            direction: input.direction,
            ...(input.target_types?.length === 1 ? { target_type: input.target_types[0] } : {}),
          }],
        },
      }, dependencies);
      return result
        ? withLookupFields(result)
        : toolError('unavailable', 'brainbase_knowledge_lookup_unavailable', 'Graph relation action was not handled', []);
    },
    projectEntity: (raw) => {
      const entityId = typeof raw.id === 'string' ? raw.id : String(raw.entity_id ?? '');
      const entityType = typeof raw.entity_type === 'string' ? raw.entity_type : String(raw.type ?? '');
      const graphEntity: GraphEntity = {
        entity_id: entityId,
        entity_type: entityType,
        payload: isRecord(raw.payload) ? raw.payload : {},
        ...(typeof raw.project_code === 'string' ? { project_code: raw.project_code } : {}),
        ...(typeof raw.organization_id === 'string' ? { organization_id: raw.organization_id } : {}),
        ...(typeof raw.tenant_id === 'string' ? { tenant_id: raw.tenant_id } : {}),
        ...(typeof raw.updated_at === 'string' ? { updated_at: raw.updated_at } : {}),
        ...(typeof raw.version === 'number' ? { version: raw.version } : {}),
        ...(typeof raw.lifecycle_status === 'string' ? { lifecycle_status: raw.lifecycle_status } : {}),
        ...(typeof raw.lifecycle_state === 'string' ? { lifecycle_state: raw.lifecycle_state } : {}),
        ...(typeof raw.semantic_state === 'string' ? { semantic_state: raw.semantic_state } : {}),
        ...(isRecord(raw.membership) ? { membership: raw.membership as unknown as GraphEntity['membership'] } : {}),
        ...(isRecord(raw.projectRoles) ? { projectRoles: raw.projectRoles as unknown as GraphEntity['projectRoles'] } : {}),
      };
      const { apiUrl, tokenManager, configuredProjectCodes, graphSourceFactory } = dependencies;
      const source = graphSourceFactory
        ? graphSourceFactory(apiUrl, tokenManager, configuredProjectCodes)
        : new GraphAPISource(apiUrl, tokenManager, configuredProjectCodes);
      const body = source.convertEntity(graphEntity) as unknown as Record<string, unknown>;
      // A read supplies every field a search showed for the same entity, with
      // the same values. Values the projection already returns are kept.
      const lookupFields = {
        ...lookupDisplayNames(entityType, graphEntity.payload),
        ...lookupBodyFields(entityType, graphEntity.payload),
      };
      for (const [field, value] of Object.entries(lookupFields)) {
        if (body[field] === undefined || body[field] === '') body[field] = value;
      }
      if (getPublicType(entityType) === 'person') {
        for (const field of PERSON_EXTRA_PROJECTED_FIELDS) {
          if (body[field] !== undefined && body[field] !== '') continue;
          const candidateValue = raw[field] ?? graphEntity.payload[field];
          if (typeof candidateValue === 'string') {
            if (candidateValue.trim()) body[field] = candidateValue.trim();
          } else if (Array.isArray(candidateValue)) {
            if (candidateValue.length > 0) body[field] = candidateValue;
          } else if (candidateValue !== undefined && candidateValue !== null) {
            body[field] = candidateValue;
          }
        }
      }
      // List fields. A complete read that found nothing answers the question
      // with an empty list; a refused or cut-off read stays missing.
      const confirmedEmpty: string[] = [];
      const confirmEmpty = (field: string, status: unknown) => {
        if (status !== 'none' || body[field] !== undefined) return;
        body[field] = [];
        confirmedEmpty.push(field);
      };
      // An organization or person can also have aliases in separate alias
      // entities; the read sets `aliasesComplete` only after covering those.
      // A recorded value in another shape stays missing.
      const recordedAliases = graphEntity.payload.aliases;
      if ((raw.aliasesComplete === true || !['org', 'person'].includes(getPublicType(entityType)))
        && Array.isArray(body.aliases) && body.aliases.length === 0
        && (recordedAliases === undefined || recordedAliases === null || recordedAliases === ''
          || (Array.isArray(recordedAliases) && recordedAliases.length === 0))) {
        confirmedEmpty.push('aliases');
      }
      if (isRecord(raw.projectRoles)) {
        confirmEmpty('project_memberships', raw.projectRoles.status);
        confirmEmpty('raci_roles', raw.projectRoles.raci_status);
      }
      if (isRecord(raw.relatedOrgs)) {
        if (Array.isArray(raw.relatedOrgs.orgs) && raw.relatedOrgs.orgs.length > 0) body.related_orgs = raw.relatedOrgs.orgs;
        else {
          const recorded = graphEntity.payload.related_orgs;
          if (Array.isArray(recorded) && recorded.length > 0 && recorded.every(isNonEmptyString)) body.related_orgs = recorded;
          else confirmEmpty('related_orgs', raw.relatedOrgs.status);
        }
      }
      return {
        body,
        ...(confirmedEmpty.length > 0 ? { confirmed_empty_fields: confirmedEmpty } : {}),
        ...(typeof body.type === 'string' ? { entity_type: body.type } : {}),
      };
    },
  };
}

const knowledgeResolveTool: Tool = {
  name: 'brainbase_knowledge_resolve',
  description: 'Resolve the canonical knowledge source before searching. Returns an uncertainty-preserving routing receipt; it does not claim that the source was searched.',
  inputSchema: {
    type: 'object',
    properties: {
      project_code: { type: 'string' },
      intent: { type: 'string', minLength: 1 },
      audience: { type: 'string', enum: ['personal', 'team', 'organization'] },
      content_type: { type: 'string', enum: ['canonical_fact', 'team_document', 'source_document', 'personal_knowledge', 'operational_state', 'unknown'] },
    },
    required: ['intent', 'audience', 'content_type'],
    additionalProperties: false,
  },
};

const knowledgeRetrieveTool: Tool = {
  name: 'brainbase_knowledge_retrieve',
  description: 'Retrieve authorized canonical knowledge by exact id and version. Unresolved, inaccessible, stale, or unavailable references remain explicit statuses and are never treated as content.',
  inputSchema: {
    type: 'object',
    properties: {
      project_code: { type: 'string', minLength: 1 },
      refs: {
        type: 'array',
        minItems: 1,
        maxItems: 50,
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', minLength: 1 },
            version: { type: 'string', minLength: 1 },
          },
          required: ['id', 'version'],
          additionalProperties: false,
        },
      },
    },
    required: ['project_code', 'refs'],
    additionalProperties: false,
  },
};

// Keep the existing export name because server.ts already treats this module as
// the complete Knowledge tool family. Resolution and candidate recording remain
// separate handlers and separate authority boundaries.
export const knowledgeResolutionTools: Tool[] = [knowledgeResolveTool, knowledgeRetrieveTool, ...knowledgeLookupTools, ...knowledgeEventTools];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isKnowledgeResolutionReceipt(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || typeof value.resolution_id !== 'string' || typeof value.resolved_at !== 'string') return false;
  if (!Array.isArray(value.searched_scope) || typeof value.absence_confirmed !== 'boolean') return false;
  if (!Array.isArray(value.excluded_sources) || !Array.isArray(value.not_searched)) return false;
  if (typeof value.confidence !== 'number' || typeof value.rationale !== 'string') return false;
  if (value.status === 'resolved') {
    return typeof value.source_class === 'string'
      && isRecord(value.canonical_location)
      && typeof value.retrieval_capability === 'string'
      && typeof value.next_route === 'string';
  }
  if (value.status === 'unconfirmed') {
    return value.source_class === null
      && value.canonical_location === null
      && value.retrieval_capability === null
      && typeof value.next_route === 'string';
  }
  return false;
}

const RETRIEVAL_STATUSES = new Set([
  'resolved', 'insufficient', 'not_applicable', 'version_conflict', 'source_unavailable', 'not_found',
  'source_version_unknown', 'source_version_conflict', 'source_hash_conflict',
]);

function isKnowledgeRetrievalResponse(value: unknown, requestedRefs: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || !isNonEmptyString(value.project_code)
    || !Array.isArray(value.results) || !Array.isArray(requestedRefs)
    || value.results.length !== requestedRefs.length) return false;

  const results = value.results as unknown[];
  const refs = requestedRefs as unknown[];
  return refs.every((requestedRef, index) => {
    if (!isRecord(requestedRef)
      || !isNonEmptyString(requestedRef.id)
      || !isNonEmptyString(requestedRef.version)) return false;
    const result = results[index];
    if (!isRecord(result)
      || !isNonEmptyString(result.id)
      || result.id !== requestedRef.id
      || !isNonEmptyString(result.requested_version)
      || result.requested_version !== requestedRef.version
      || !isNonEmptyString(result.status)
      || !RETRIEVAL_STATUSES.has(result.status)) return false;
    if (result.status !== 'resolved') return true;
    return result.resolved_version === result.requested_version
      && isNonEmptyString(result.content)
      && isRecord(result.source)
      && isNonEmptyString(result.source.kind)
      && isNonEmptyString(result.retrieval_receipt_id);
  });
}

export async function handleKnowledgeResolutionToolCall(
  name: string,
  args: Record<string, unknown>,
  dependencies: KnowledgeResolutionToolDependencies,
): Promise<ToolResult | null> {
  if (name === 'brainbase_knowledge_event_record') {
    return handleKnowledgeEventToolCall(name, args, dependencies);
  }
  if (name === 'brainbase_knowledge_lookup') {
    // The purpose-based lookup currently has only the static Graph adapter.
    // A signed company authority must therefore fail closed here; dispatching
    // it to the adapter below would silently fall back to the static token and
    // cross the authority boundary.
    if (dependencies.companyAuthorityResponse !== undefined) {
      return toolError(
        'error',
        'brainbase_authority_unsupported',
        'Signed company authority is not supported by purpose-based knowledge lookup',
        [],
      );
    }
    return handlePublicKnowledgeLookupToolCall(name, args, knowledgeLookupDependencies(dependencies));
  }
  if (!['brainbase_knowledge_resolve', 'brainbase_knowledge_retrieve'].includes(name)) return null;
  const retrieving = name === 'brainbase_knowledge_retrieve';

  // The trusted transport envelope is never taken from model tool arguments.
  // Any supplied invalid or unsupported authority fails closed; do not fall back
  // to the static token. Both routing and retrieval are performed by the
  // authority-verifying runtime route so the signed company boundary remains
  // intact through content retrieval.
  if (dependencies.companyAuthorityResponse !== undefined) {
    const authority = decodeCompanyAuthorityResponse(dependencies.companyAuthorityResponse);
    if (!authority || !dependencies.runtimeServiceToken || !dependencies.runtimeApiUrl) {
      return toolError('error', 'brainbase_authority_invalid', 'Signed authority transport is unavailable', []);
    }
    try {
      const response = await (dependencies.fetch ?? globalThis.fetch)(
        new URL(retrieving ? '/api/v1/runtime/knowledge:retrieve' : '/api/v1/runtime/knowledge:resolve', dependencies.runtimeApiUrl), {
          method: 'POST',
          headers: { Authorization: `Bearer ${dependencies.runtimeServiceToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...args, company_authority_response: authority }),
          signal: AbortSignal.timeout(10_000),
        },
      );
      const payload: unknown = await response.json();
      if (!response.ok) return toolError(response.status >= 500 ? 'unavailable' : 'error',
        'brainbase_authority_rejected', 'Signed knowledge authority was rejected', [], response.status);
      const valid = retrieving
        ? isKnowledgeRetrievalResponse(payload, args.refs) && payload.project_code === args.project_code
        : isKnowledgeResolutionReceipt(payload) && typeof payload.project_code === 'string'
          && Boolean(payload.project_code)
          && (args.project_code === undefined || payload.project_code === args.project_code);
      if (!valid) {
        return toolError('error', 'brainbase_api_response_invalid',
          retrieving ? 'Invalid authority-bound knowledge retrieval response' : 'Invalid authority-bound routing receipt', []);
      }
      const projectCode = isRecord(payload) && typeof payload.project_code === 'string'
        ? payload.project_code
        : null;
      if (!projectCode) {
        return toolError('error', 'brainbase_api_response_invalid',
          'Authority-bound knowledge response did not include a project code', []);
      }
      return { status: 'ok', scope: { project_codes: [projectCode] }, data: payload };
    } catch {
      return toolError('unavailable', 'brainbase_api_unavailable', 'Knowledge authority service unavailable', []);
    }
  }

  const authenticatedApi = dependencies.authenticatedApi ?? defaultAuthenticatedApi;
  const context = await authenticatedApi.authenticateProject(args, dependencies, { requireProject: retrieving, principalOverridesHost: true });
  if ('status' in context) return context;
  const fetched = await authenticatedApi.fetchAuthenticatedJson(dependencies, context, {
    path: retrieving ? '/api/knowledge/retrieve-principal' : '/api/knowledge/resolve',
    method: 'POST',
    body: args,
  });
  if (!fetched.ok) return fetched.result;
  const { response, payload } = fetched;
  if (!response.ok) {
    const errorPayload = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
    const message = typeof errorPayload?.message === 'string'
      ? errorPayload.message
      : `${response.status} ${response.statusText}`.trim();
    return toolError(
      response.status >= 500 ? 'unavailable' : 'error',
      response.status >= 500 ? 'brainbase_api_unavailable' : 'brainbase_api_error',
      message,
      context.scope,
      response.status,
    );
  }
  const valid = retrieving
    ? isKnowledgeRetrievalResponse(payload, args.refs)
      && (payload as Record<string, unknown>).project_code === args.project_code
    : isKnowledgeResolutionReceipt(payload);
  if (!valid) {
    return toolError(
      'error',
      'brainbase_api_response_invalid',
      retrieving
        ? 'Brainbase API returned an invalid knowledge retrieval response'
        : 'Brainbase API returned an invalid knowledge resolution receipt',
      context.scope,
      response.status,
    );
  }
  return { status: 'ok', scope: { project_codes: context.scope }, data: payload };
}
