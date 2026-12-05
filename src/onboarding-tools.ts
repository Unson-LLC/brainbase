import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type {
  FoundationAuthenticatedToolPort,
  FoundationAuthenticatedToolResult,
} from './foundation-authenticated-tools.js';
import {
  authenticateProject,
  fetchAuthenticatedJson,
  toolError,
  type AuthenticatedApiDependencies,
} from './host-tools/authenticated-api-tool.js';
import {
  FIRST_VALUE_PRESENTATION_CONTRACT,
  ONBOARDING_SOURCE_MODES,
  ONBOARDING_OBSERVATION_CLASSES,
  MAX_FIRST_VALUE_ITEMS,
  MAX_FIRST_VALUE_ID_LENGTH,
  matchesFirstValuePresentation,
  normalizeFirstValueRecord,
  normalizeOnboardingSourceReceipt,
} from './onboarding-runtime.js';

const sourceMode = { type: 'string', enum: ONBOARDING_SOURCE_MODES } as const;
const reviewReasonMaxLength = 500;
const firstValueListItemSchema = {
  type: 'string', minLength: 1, maxLength: MAX_FIRST_VALUE_ID_LENGTH,
} as const;
const firstValueListSchema = {
  type: 'array', items: firstValueListItemSchema, maxItems: MAX_FIRST_VALUE_ITEMS,
} as const;
const commonProject = { project_code: { type: 'string', description: 'Authenticated Brainbase project code' } };
const sourceReceiptSchema = {
  type: 'object',
  properties: {
    mode: sourceMode,
    collection_status: { type: 'string', enum: ['collected'] },
    source_id: { type: 'string' },
    evidence_ref: { type: 'string' },
    content_hash: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
    permission_snapshot: {
      type: 'object',
      properties: {
        visibility: { type: 'string' },
        collected_by: { type: 'string' },
        provider: { type: 'string' },
        connection_id: { type: 'string' },
        grant_id: { type: 'string' },
        account_id: { type: 'string' },
        folder_id: { type: 'string' },
        project_code: { type: 'string' },
        role_min: { type: 'string' },
        sensitivity: { type: 'string' },
        scope: { type: 'string' },
        scopes: { type: 'array', items: { type: 'string' }, maxItems: 50 },
        roles: { type: 'array', items: { type: 'string' }, maxItems: 50 },
        clearance: { type: 'array', items: { type: 'string' }, maxItems: 50 },
        authorized_at: { type: 'string' },
        expires_at: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  required: ['mode', 'collection_status', 'source_id', 'evidence_ref', 'content_hash', 'permission_snapshot'],
  additionalProperties: false,
} as const;
const candidateSchema = {
  type: 'object',
  properties: {
    fact: { type: 'string' },
    observation_class: { type: 'string', enum: ONBOARDING_OBSERVATION_CLASSES },
    subject_type: { type: 'string' },
    evidence_id: { type: 'string' },
    // Decision status is optional at ingest so unverified candidates remain reviewable;
    // the runtime requires it before a Decision can be promoted into Graph.
    status: { type: 'string', minLength: 1, maxLength: 100 },
  },
  required: ['fact', 'observation_class', 'subject_type', 'evidence_id'],
  additionalProperties: false,
} as const;

const secretAssignment = /(?:^|[?&#;,\s])(?:access[_-]?token|refresh[_-]?token|id[_-]?token|oauth[_-]?token|api[_-]?key|private[_-]?key|client[_-]?secret|secret|password|credential|authorization|cookie)(?:%[^=:\s&#;,]*)?\s*(?:=|:)\s*[^\s&#;,]+/i;
const secretValue = /(?:^|\s)Bearer\s+[A-Za-z0-9._~+/-]+=*|\bsk-[A-Za-z0-9_-]{16,}\b/;
const uriUserinfo = /^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]*:[^@/?#\s]+@/i;
const secretDecodeLimit = 8;
const secretFieldNames = new Set([
  'accesstoken', 'refreshtoken', 'idtoken', 'oauthtoken', 'apikey',
  'privatekey', 'clientsecret', 'secret', 'password', 'credential',
  'credentials', 'authorization', 'cookie',
]);

function decodeSecretInspectionPass(value: string): string {
  return value
    .replaceAll('+', ' ')
    .replace(/%([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .trim();
}

function containsSecretLikeValue(value: unknown): boolean {
  if (typeof value === 'string') {
    let candidate = value.trim();
    for (let pass = 0; pass < secretDecodeLimit; pass += 1) {
      if (secretValue.test(candidate) || secretAssignment.test(candidate) || uriUserinfo.test(candidate)) return true;
      const decoded = decodeSecretInspectionPass(candidate);
      if (decoded === candidate) return false;
      candidate = decoded;
    }
    return true;
  }
  if (Array.isArray(value)) return value.some(containsSecretLikeValue);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value as Record<string, unknown>).some(([key, nestedValue]) => {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    return secretFieldNames.has(normalizedKey) || containsSecretLikeValue(nestedValue);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isSuccessfulResponseFor(name: string, payload: unknown): boolean {
  if (!isRecord(payload)) return false;
  if (name === 'brainbase_onboarding_review') {
    return isRecord(payload.candidate)
      && typeof payload.candidate.id === 'string'
      && typeof payload.candidate.promotion_status === 'string'
      && (payload.graph_entity_id === null || typeof payload.graph_entity_id === 'string');
  }
  return typeof payload.id === 'string' && typeof payload.status === 'string';
}

export type OnboardingApiDependencies = AuthenticatedApiDependencies;

export const onboardingTools: Tool[] = [
  {
    name: 'brainbase_onboarding_start',
    description: 'Start the 10-minute onboarding flow. Prefer an already connected MCP, Drive, Gmail, or allowlisted local folder; use single_document only as fallback.',
    inputSchema: {
      type: 'object',
      properties: { ...commonProject, value_target: { type: 'string' }, source_mode: sourceMode },
      required: ['project_code', 'value_target', 'source_mode'],
    },
  },
  {
    name: 'brainbase_onboarding_get',
    description: 'Read an onboarding run and its review-safe candidate projection.',
    inputSchema: { type: 'object', properties: { ...commonProject, run_id: { type: 'string' } }, required: ['project_code', 'run_id'] },
  },
  {
    name: 'brainbase_onboarding_ingest',
    description: 'Submit a bounded source receipt and short evidence-bound facts. Never submit connector credentials or raw source bodies.',
    inputSchema: {
      type: 'object',
      properties: { ...commonProject, run_id: { type: 'string' }, source: sourceReceiptSchema, candidates: { type: 'array', items: candidateSchema } },
      required: ['project_code', 'run_id', 'source', 'candidates'],
    },
  },
  {
    name: 'brainbase_onboarding_review',
    description: 'Approve an observed candidate for Graph promotion or reject a candidate. Inferred candidates cannot be approved.',
    inputSchema: {
      type: 'object',
      properties: { ...commonProject, run_id: { type: 'string' }, candidate_id: { type: 'string' }, decision: { type: 'string', enum: ['approve', 'reject'] }, reason: { type: 'string', minLength: 1, maxLength: reviewReasonMaxLength } },
      required: ['project_code', 'run_id', 'candidate_id', 'decision'],
      additionalProperties: false,
    },
  },
  {
    name: 'brainbase_onboarding_first_value',
    description: 'Record a concise Graph-grounded answer receipt using the active three-section presentation contract, or record the human useful/not_useful review. Never store the answer body.',
    inputSchema: {
      type: 'object',
      // Codex code-mode renders allOf/if/then as `unknown`, which hides the whole argument type.
      // Action-specific required fields stay in handleOnboardingToolCall and are described on action.
      properties: {
        ...commonProject,
        run_id: { type: 'string' },
        action: {
          type: 'string',
          enum: ['record', 'review'],
          description: 'record requires answer_hash, used_graph_entity_ids, presentation_contract_version, and presented_sections. review requires verdict.',
        },
        answer_hash: { type: 'string' },
        used_graph_entity_ids: firstValueListSchema,
        missing_context: firstValueListSchema,
        presentation_contract_version: { type: 'string', const: FIRST_VALUE_PRESENTATION_CONTRACT.version },
        presented_sections: {
          type: 'array',
          prefixItems: FIRST_VALUE_PRESENTATION_CONTRACT.sections.map((section) => ({ const: section })),
          // Gemini requires items even when prefixItems covers the entire array.
          items: { type: 'string', enum: FIRST_VALUE_PRESENTATION_CONTRACT.sections },
          minItems: FIRST_VALUE_PRESENTATION_CONTRACT.sections.length,
          maxItems: FIRST_VALUE_PRESENTATION_CONTRACT.sections.length,
        },
        verdict: { type: 'string', enum: ['useful', 'not_useful'] },
      },
      required: ['project_code', 'run_id', 'action'],
    },
  },
];

function requestFor(name: string, args: Record<string, unknown>): { path: string; method: string; body?: unknown } {
  const runId = encodeURIComponent(String(args.run_id || ''));
  if (name === 'brainbase_onboarding_start') {
    return { path: '/api/onboarding/runs', method: 'POST', body: { project_code: args.project_code, value_target: args.value_target, source_mode: args.source_mode } };
  }
  if (name === 'brainbase_onboarding_get') return { path: `/api/onboarding/runs/${runId}`, method: 'GET' };
  if (name === 'brainbase_onboarding_ingest') return { path: `/api/onboarding/runs/${runId}/sources`, method: 'POST', body: { source: args.source, candidates: args.candidates } };
  if (name === 'brainbase_onboarding_review') {
    return { path: `/api/onboarding/runs/${runId}/candidates/${encodeURIComponent(String(args.candidate_id || ''))}/review`, method: 'POST', body: { decision: args.decision, reason: args.reason } };
  }
  const reviewing = args.action === 'review';
  return {
    path: `/api/onboarding/runs/${runId}/first-value${reviewing ? '/review' : ''}`,
    method: 'POST',
    body: reviewing
      ? { verdict: args.verdict }
      : {
        answer_hash: args.answer_hash,
        used_graph_entity_ids: args.used_graph_entity_ids,
        missing_context: args.missing_context,
        presentation_contract_version: args.presentation_contract_version,
        presented_sections: args.presented_sections,
      },
  };
}

export async function handleOnboardingToolCall(name: string, args: Record<string, unknown>, auth: FoundationAuthenticatedToolPort): Promise<FoundationAuthenticatedToolResult | null> {
  if (!onboardingTools.some((tool) => tool.name === name)) return null;
  const context = await auth.authenticateProject(args, { requireProject: true });
  if ('status' in context) return context;
  const { scope } = context;
  if (name === 'brainbase_onboarding_ingest' && containsSecretLikeValue({ source: args.source, candidates: args.candidates })) {
    return auth.toolError('error', 'brainbase_onboarding_input_invalid', 'secret-like values are not accepted by onboarding ingest', scope);
  }
  if (name === 'brainbase_onboarding_ingest') {
    try {
      const source = isRecord(args.source) ? args.source : {};
      const permissionSnapshot = isRecord(source.permission_snapshot) ? source.permission_snapshot : {};
      const commonPermissionInput = Object.fromEntries(Object.entries({
        visibility: permissionSnapshot.visibility,
        collectedBy: permissionSnapshot.collected_by,
        provider: permissionSnapshot.provider,
        connectionId: permissionSnapshot.connection_id,
        grantId: permissionSnapshot.grant_id,
        accountId: permissionSnapshot.account_id,
        folderId: permissionSnapshot.folder_id,
        projectCode: permissionSnapshot.project_code,
        roleMin: permissionSnapshot.role_min,
        sensitivity: permissionSnapshot.sensitivity,
        scope: permissionSnapshot.scope,
        scopes: permissionSnapshot.scopes,
        roles: permissionSnapshot.roles,
        clearance: permissionSnapshot.clearance,
        authorizedAt: permissionSnapshot.authorized_at,
        expiresAt: permissionSnapshot.expires_at,
      }).filter(([, value]) => value !== undefined));
      normalizeOnboardingSourceReceipt({
        sourceId: source.source_id,
        evidencePointer: source.evidence_ref,
        contentHash: source.content_hash,
        collectionStatus: source.collection_status,
        permissionSnapshot: commonPermissionInput,
      });
    } catch (error) {
      return auth.toolError(
        'error',
        'brainbase_onboarding_input_invalid',
        error instanceof Error ? error.message : String(error),
        scope,
      );
    }
  }
  if (name === 'brainbase_onboarding_review' && args.reason !== undefined) {
    const reason = args.reason;
    if (typeof reason !== 'string' || reason.trim().length === 0 || reason.length > reviewReasonMaxLength || containsSecretLikeValue(reason)) {
      return auth.toolError('error', 'brainbase_onboarding_input_invalid', `review reason must be 1..${reviewReasonMaxLength} characters and contain no secret-like value`, scope);
    }
  }
  if (name === 'brainbase_onboarding_first_value') {
    if (args.action === 'review' && args.verdict !== 'useful' && args.verdict !== 'not_useful') {
      return auth.toolError('error', 'brainbase_onboarding_input_invalid', 'review requires a useful or not_useful verdict', scope);
    }
    if (args.action !== 'record' && args.action !== 'review') {
      return auth.toolError('error', 'brainbase_onboarding_input_invalid', 'action must be record or review', scope);
    }
    if (args.action === 'record') {
      try {
        if (!matchesFirstValuePresentation(args.presentation_contract_version, args.presented_sections)) {
          throw new Error('first-value answer must use the active presentation contract');
        }
        const record = normalizeFirstValueRecord({
          answerHash: args.answer_hash,
          usedCanonicalIds: args.used_graph_entity_ids,
          missingContext: args.missing_context,
        });
        if (record.usedCanonicalIds.length === 0) {
          throw new Error('used_graph_entity_ids must not be empty');
        }
      } catch (error) {
        return auth.toolError(
          'error',
          'brainbase_onboarding_input_invalid',
          error instanceof Error ? error.message : String(error),
          scope,
        );
      }
    }
  }
  const fetched = await auth.fetchAuthenticatedJson(context, requestFor(name, args));
  if (!fetched.ok) return fetched.result;
  const { response, payload, payloadParsed } = fetched;
  const credentialBearingPayload = payloadParsed && containsSecretLikeValue(payload);
  if (!response.ok) {
    const unavailable = response.status >= 500;
    if (credentialBearingPayload) {
      return auth.toolError(
        unavailable ? 'unavailable' : 'error',
        unavailable ? 'brainbase_api_unavailable' : 'brainbase_api_response_invalid',
        unavailable ? 'Brainbase API is unavailable' : 'Brainbase API returned credential-bearing data',
        scope,
        response.status,
      );
    }
    const message = typeof (payload as { error?: { message?: unknown } })?.error?.message === 'string'
      ? String((payload as { error: { message: string } }).error.message)
      : `${response.status} ${response.statusText}`.trim();
    return auth.toolError(unavailable ? 'unavailable' : 'error', unavailable ? 'brainbase_api_unavailable' : 'brainbase_api_error', message, scope, response.status);
  }
  if (credentialBearingPayload) {
    return auth.toolError('error', 'brainbase_api_response_invalid', 'Brainbase API returned credential-bearing data', scope, response.status);
  }
  if (response.status !== 204 && !payloadParsed) {
    return auth.toolError('error', 'brainbase_api_response_invalid', 'Brainbase API returned malformed JSON', scope, response.status);
  }
  if (response.status !== 204 && !isSuccessfulResponseFor(name, payload)) {
    return auth.toolError('error', 'brainbase_api_response_invalid', 'Brainbase API returned an invalid onboarding response', scope, response.status);
  }
  return { status: 'ok', scope: { project_codes: scope }, data: payload };
}

/** Wire a connected host's API and token provider to the shared onboarding tools. */
export function createOnboardingToolHandler(dependencies: OnboardingApiDependencies) {
  const auth: FoundationAuthenticatedToolPort = {
    authenticateProject: (args, options) => authenticateProject(args, dependencies, options),
    fetchAuthenticatedJson: (context, request) => fetchAuthenticatedJson(dependencies, context, request),
    toolError,
  };
  return (name: string, args: Record<string, unknown>) => handleOnboardingToolCall(name, args, auth);
}
