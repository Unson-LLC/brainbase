import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  JUDGMENT_HISTORY_CONTRACT_VERSION,
  JUDGMENT_HISTORY_ENTRYPOINTS,
  JUDGMENT_HISTORY_RECORD_SCHEMA,
} from './judgment-history.js';
import type { LocalMcpRuntimeTool } from './mcp-runtime.js';
import type { VerifiedOrganizationMeetingSession } from './organization-meeting-minutes-mcp.js';
import { MCP_OPTIONAL_TOOL_CATEGORIES, toolInMcpToolProfile, type McpToolProfile } from './tools/mcp-tool-profile.js';

export interface VerifiedOrganizationJudgmentHistorySession extends VerifiedOrganizationMeetingSession {
  tenantId: string;
}

export interface OrganizationJudgmentHistoryOptions {
  verifiedSession?: VerifiedOrganizationJudgmentHistorySession;
  startupProfile: McpToolProfile;
  requestProfile: McpToolProfile;
  /** Host-owned transport bound to the verified human's credentials and organization API origin. */
  get: (session: VerifiedOrganizationJudgmentHistorySession, path: string) => Promise<Pick<Response, 'status' | 'json'>>;
}

const BASE_PATH = '/api/organization/judgment-history';
const [LIST, DETAIL] = MCP_OPTIONAL_TOOL_CATEGORIES.judgment_history;
const DEFINITIONS: readonly Tool[] = [
  {
    name: LIST,
    description: 'List your own organization judgment history. Search matches public summaries, reasons and execution summaries in each page. Follow next_cursor even when a searched page is empty.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 256, description: 'Case-insensitive keyword.' },
        project_code: { type: 'string', minLength: 1, maxLength: 256, description: 'Exact authorized project code.' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        cursor: { type: 'string', minLength: 1, maxLength: 256 },
      },
    },
  },
  {
    name: DETAIL,
    description: 'Read one record from your own organization judgment history.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { record_id: { type: 'string', pattern: '^[a-f0-9]{64}$' } },
      required: ['record_id'],
    },
  },
];

const identifier = z.string().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/u)
  .refine((value) => value.trim() === value);
const projectCode = identifier.refine((value) => value !== '*');
const recordId = z.string().regex(/^[a-f0-9]{64}$/u);
const cursor = identifier.nullable();
const limit = z.number().int().min(1).max(100);
const listArgs = z.strictObject({
  query: z.string().trim().min(1).max(256).optional(),
  project_code: projectCode.optional(),
  limit: limit.optional(),
  cursor: identifier.optional(),
});
const detailArgs = z.strictObject({ record_id: recordId });
const scope = z.object({
  organization_id: identifier,
  tenant_id: identifier,
  person_id: identifier,
  project_codes: z.array(projectCode),
});
const status = z.enum(['available', 'partial']);
const coverage = z.object({
  complete: z.boolean(),
  storage: z.enum(['local', 'server']),
  reason: z.string().nullable(),
  sources: z.array(z.object({
    entrypoint: z.enum(JUDGMENT_HISTORY_ENTRYPOINTS),
    status: z.enum(['available', 'partial', 'unavailable']),
    reason: z.string().nullable(),
  })),
  total: z.number().int().nonnegative().nullable(),
});
const nullableText = z.string().nullable();
const record = z.object({
  schema_version: z.literal(JUDGMENT_HISTORY_RECORD_SCHEMA),
  record_id: recordId,
  entrypoint: z.enum(JUDGMENT_HISTORY_ENTRYPOINTS),
  recorded_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  project_code: projectCode.nullable(),
  turn_ref: z.string().regex(/^[a-f0-9]{64}\/[a-f0-9]{64}$/u),
  judgment: z.object({
    status: z.enum(['resolved', 'needs_clarification', 'unknown']),
    summary: nullableText,
    reason: nullableText,
    selected_references: z.array(z.object({
      ref: identifier,
      kind: nullableText,
      version: nullableText,
      digest: nullableText,
      why: nullableText,
      usage: nullableText,
      availability: z.enum(['recorded', 'permission_denied', 'unavailable', 'unknown']),
    })).nullable(),
    alternatives: z.array(z.object({
      label: z.string(),
      evaluation: nullableText,
      adopted: z.boolean().nullable(),
    })).nullable(),
  }),
  execution: z.object({
    status: z.enum(['pending', 'completed', 'failed', 'held', 'cancelled', 'unknown']),
    result_summary: nullableText,
    outcome_status: z.enum(['unconfirmed', 'confirmed', 'unknown']),
  }),
  missing_fields: z.array(identifier),
});
const envelope = z.object({
  contract_version: z.literal(JUDGMENT_HISTORY_CONTRACT_VERSION),
  status,
  scope,
  coverage,
});
const home = envelope.extend({
  records: z.array(record),
  pagination: z.object({
    cursor,
    next_cursor: cursor,
    limit,
    returned: z.number().int().nonnegative(),
    has_more: z.boolean(),
  }),
  filters: z.object({
    period: z.enum(['week', 'past30days', 'all']),
    project: projectCode.nullable(),
    entrypoint: z.enum(JUDGMENT_HISTORY_ENTRYPOINTS).nullable(),
  }),
  ingest_freshness: z.object({
    last_recorded_at: nullableText,
    stale_after_hours: z.number(),
    stale: z.boolean(),
    reason: nullableText,
  }).optional(),
});
const detail = envelope.extend({ record: record.nullable() });
const unavailable = z.object({
  contract_version: z.literal(JUDGMENT_HISTORY_CONTRACT_VERSION),
  status: z.literal('unavailable'),
  coverage: z.object({ complete: z.literal(false), total: z.null() }),
});
const unavailableHome = unavailable.extend({ records: z.tuple([]) });
const unavailableDetail = unavailable.extend({ record: z.null() });

function failure(code: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: { code } }) }] };
}

function success(payload: object): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

/** Build optional, request-scoped tools. The host owns authentication and the GET transport. */
export function organizationJudgmentHistoryRuntimeTools(options: OrganizationJudgmentHistoryOptions): LocalMcpRuntimeTool[] {
  const verified = options.verifiedSession;
  if (verified?.authKind !== 'brainbase-jwt' || verified.principalKind !== 'human') return [];
  const parsedScope = scope.safeParse({
    organization_id: verified.organizationId,
    tenant_id: verified.tenantId,
    person_id: verified.personId,
    project_codes: verified.projectCodes,
  });
  if (!parsedScope.success || !verified.personId.startsWith('per_')) return [];
  const projectCodes = new Set(parsedScope.data.project_codes);
  if (projectCodes.size !== parsedScope.data.project_codes.length) return [];
  const session = { ...verified, projectCodes: [...projectCodes] };

  function sameScope(actual: z.infer<typeof scope>): boolean {
    return actual.person_id === session.personId && actual.organization_id === session.organizationId
      && actual.tenant_id === session.tenantId && new Set(actual.project_codes).size === projectCodes.size
      && actual.project_codes.length === projectCodes.size && actual.project_codes.every((code) => projectCodes.has(code));
  }

  function projectAllowed(entry: z.infer<typeof record>): boolean {
    // The organization reader can return owner-bound records without a project.
    return entry.project_code === null || projectCodes.has(entry.project_code);
  }

  return DEFINITIONS.filter(({ name }) => toolInMcpToolProfile(name, options.startupProfile)
    && toolInMcpToolProfile(name, options.requestProfile)).map((definition) => ({
    definition,
    async handler(args) {
      const invalid = () => failure('judgment_history_invalid_response');
      const isList = definition.name === LIST;
      const selectedList = isList ? listArgs.safeParse(args) : undefined;
      const selectedDetail = isList ? undefined : detailArgs.safeParse(args);
      if (!selectedList?.success && !selectedDetail?.success) return failure('judgment_history_invalid_arguments');
      const list = selectedList?.data;
      const id = selectedDetail?.data?.record_id;
      if (list?.project_code && !projectCodes.has(list.project_code)) {
        return failure('judgment_history_project_denied');
      }

      const params = new URLSearchParams({ period: 'all' });
      if (list?.project_code) params.set('project', list.project_code);
      if (list?.limit !== undefined) params.set('limit', String(list.limit));
      if (list?.cursor) params.set('cursor', list.cursor);
      const path = id ? `${BASE_PATH}/records/${id}` : `${BASE_PATH}/home?${params}`;
      let upstream;
      try {
        upstream = await options.get(session, path);
      } catch {
        return failure('judgment_history_unavailable');
      }
      if (upstream.status === 401 || upstream.status === 403) return failure('judgment_history_access_denied');
      if (upstream.status === 404 && id) return failure('judgment_history_record_not_found');
      if (upstream.status === 400) return failure('judgment_history_invalid_arguments');
      if (upstream.status !== 200) return failure('judgment_history_unavailable');
      let payload: unknown;
      try {
        payload = await upstream.json();
      } catch {
        return invalid();
      }
      if ((isList ? unavailableHome : unavailableDetail).safeParse(payload).success) {
        return failure('judgment_history_unavailable');
      }
      if (id) {
        const parsed = detail.safeParse(payload);
        if (!parsed.success || !sameScope(parsed.data.scope)) return invalid();
        const entry = parsed.data.record;
        if (entry ? entry.record_id !== id || !projectAllowed(entry) : parsed.data.status !== 'partial') return invalid();
        if (parsed.data.coverage.complete !== (parsed.data.status === 'available')) return invalid();
        return success(parsed.data);
      }

      const parsed = home.safeParse(payload);
      if (!parsed.success || !sameScope(parsed.data.scope)) return invalid();
      const { records, filters, pagination, coverage } = parsed.data;
      if (filters.project !== (list?.project_code ?? null) || filters.period !== 'all' || filters.entrypoint !== null
        || pagination.cursor !== (list?.cursor ?? null) || pagination.returned !== records.length
        || records.length > pagination.limit || (list?.limit !== undefined && pagination.limit !== list.limit)
        || pagination.has_more !== (pagination.next_cursor !== null)
        || (pagination.has_more && pagination.cursor === pagination.next_cursor)
        || coverage.complete !== (parsed.data.status === 'available')
        || records.some((entry) => !projectAllowed(entry) || (filters.project !== null && entry.project_code !== filters.project))) {
        return invalid();
      }
      if (!list?.query) return success(parsed.data);
      const query = list.query.toLowerCase();
      const matches = records.filter(({ judgment, execution }) =>
        [judgment.summary, judgment.reason, execution.result_summary].some((value) => value?.toLowerCase().includes(query)));
      return success({
        ...parsed.data,
        records: matches,
        filters: { ...filters, query: list.query },
        coverage: { ...coverage, total: null },
        pagination: { ...pagination, returned: matches.length },
      });
    },
  }));
}
