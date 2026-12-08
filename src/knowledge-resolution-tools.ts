import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  authenticateProject,
  fetchAuthenticatedJson,
  toolError,
  type AuthenticatedApiDependencies,
  type ToolResult,
} from './knowledge-event-transport.js';

/**
 * Host ports for the signed company authority route. A host that accepts a
 * signed company authority supplies the encoded response, the decoder that
 * verifies its envelope, and the runtime route that checks the authority.
 * The handler never decodes or verifies an authority itself.
 */
export type KnowledgeResolutionAuthorityPorts = {
  companyAuthorityResponse?: string;
  decodeCompanyAuthorityResponse?: (encoded: string) => unknown | null;
  runtimeApiUrl?: string;
  runtimeServiceToken?: string;
};

export type KnowledgeResolutionToolDependencies = AuthenticatedApiDependencies & KnowledgeResolutionAuthorityPorts;

export const KNOWLEDGE_RESOLVE_TOOL_NAME = 'brainbase_knowledge_resolve';
export const KNOWLEDGE_RETRIEVE_TOOL_NAME = 'brainbase_knowledge_retrieve';

const AUTHORITY_TIMEOUT_MS = 10_000;

export const knowledgeResolveTool: Tool = {
  name: KNOWLEDGE_RESOLVE_TOOL_NAME,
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

export const knowledgeRetrieveTool: Tool = {
  name: KNOWLEDGE_RETRIEVE_TOOL_NAME,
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

export const knowledgeResolutionTools: readonly Tool[] = [knowledgeResolveTool, knowledgeRetrieveTool];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isKnowledgeResolutionReceipt(value: unknown): value is Record<string, unknown> {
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

const RETRIEVAL_STATUSES: ReadonlySet<string> = new Set([
  'resolved', 'insufficient', 'not_applicable', 'version_conflict', 'source_unavailable', 'not_found',
  'source_version_unknown', 'source_version_conflict', 'source_hash_conflict',
]);

/**
 * A retrieval response answers every requested ref, in order, with an explicit
 * status. Only a `resolved` result carries content, and it must name the
 * version, source and receipt it was read from.
 */
export function isKnowledgeRetrievalResponse(value: unknown, requestedRefs: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || !isNonEmptyString(value.project_code)
    || !Array.isArray(value.results) || !Array.isArray(requestedRefs)
    || value.results.length !== requestedRefs.length) return false;

  const results: unknown[] = value.results;
  return requestedRefs.every((requestedRef: unknown, index) => {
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

function isValidPayload(retrieving: boolean, payload: unknown, args: Record<string, unknown>): payload is Record<string, unknown> {
  if (retrieving) {
    return isKnowledgeRetrievalResponse(payload, args.refs) && payload.project_code === args.project_code;
  }
  return isKnowledgeResolutionReceipt(payload);
}

async function readJson(response: Response): Promise<{ parsed: true; payload: unknown } | { parsed: false }> {
  try {
    return { parsed: true, payload: await response.json() };
  } catch {
    return { parsed: false };
  }
}

async function callWithCompanyAuthority(
  retrieving: boolean,
  args: Record<string, unknown>,
  dependencies: KnowledgeResolutionToolDependencies,
  encodedAuthority: string,
): Promise<ToolResult> {
  // Any supplied authority that cannot be decoded or carried fails closed. The
  // static token route is never used as a fallback, so the signed company
  // boundary holds through both routing and content retrieval.
  let authority: unknown;
  try {
    authority = dependencies.decodeCompanyAuthorityResponse?.(encodedAuthority) ?? null;
  } catch {
    // A host decoder that throws on malformed input is the same as one that
    // returns null: fail closed with the structured error, never reject.
    authority = null;
  }
  if (authority === null || !dependencies.runtimeServiceToken || !dependencies.runtimeApiUrl) {
    return toolError('error', 'brainbase_authority_invalid', 'Signed authority transport is unavailable', []);
  }

  let response: Response;
  try {
    response = await (dependencies.fetch ?? globalThis.fetch)(
      new URL(retrieving ? '/api/v1/runtime/knowledge:retrieve' : '/api/v1/runtime/knowledge:resolve', dependencies.runtimeApiUrl),
      {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: `Bearer ${dependencies.runtimeServiceToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...args, company_authority_response: authority }),
        signal: AbortSignal.timeout(AUTHORITY_TIMEOUT_MS),
      },
    );
  } catch {
    return toolError('unavailable', 'brainbase_api_unavailable', 'Knowledge authority service unavailable', []);
  }

  if (!response.ok) {
    return toolError(
      response.status >= 500 ? 'unavailable' : 'error',
      'brainbase_authority_rejected',
      'Signed knowledge authority was rejected',
      [],
      response.status,
    );
  }

  const body = await readJson(response);
  const payload = body.parsed ? body.payload : null;
  const valid = isValidPayload(retrieving, payload, args)
    && isNonEmptyString(payload.project_code)
    && (args.project_code === undefined || payload.project_code === args.project_code);
  if (!valid) {
    return toolError(
      'error',
      'brainbase_api_response_invalid',
      retrieving ? 'Invalid authority-bound knowledge retrieval response' : 'Invalid authority-bound routing receipt',
      [],
      response.status,
    );
  }
  return { status: 'ok', scope: { project_codes: [payload.project_code as string] }, data: payload };
}

/**
 * Handle `brainbase_knowledge_resolve` and `brainbase_knowledge_retrieve`.
 * Returns null for any other tool name so a host can chain tool families.
 */
export async function handleKnowledgeResolutionToolCall(
  name: string,
  args: Record<string, unknown>,
  dependencies: KnowledgeResolutionToolDependencies,
): Promise<ToolResult | null> {
  if (name !== KNOWLEDGE_RESOLVE_TOOL_NAME && name !== KNOWLEDGE_RETRIEVE_TOOL_NAME) return null;
  const retrieving = name === KNOWLEDGE_RETRIEVE_TOOL_NAME;

  // The trusted transport envelope comes from the host, never from model tool
  // arguments.
  if (dependencies.companyAuthorityResponse !== undefined) {
    return callWithCompanyAuthority(retrieving, args, dependencies, dependencies.companyAuthorityResponse);
  }

  const context = await authenticateProject(args, dependencies, { requireProject: retrieving, principalOverridesHost: true });
  if ('status' in context) return context;
  const fetched = await fetchAuthenticatedJson(dependencies, context, {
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
  if (!isValidPayload(retrieving, payload, args)) {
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
