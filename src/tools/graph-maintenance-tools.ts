import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  authenticateProject, fetchAuthenticatedJson, toolError,
  type AuthenticatedApiDependencies as Dependencies, type ToolResult,
} from '../host-tools/authenticated-api-tool.js';

const project = { project_code: { type: 'string', minLength: 1 } } as const;
const operationNames = [
  'patch_entity', 'merge_entities', 'retire_entity', 'reactivate_project', 'move_scope', 'rehome_entity', 'upsert_edge',
  'link_decision_subject', 'materialize_project_subject', 'link_decision_project_subject',
  'retire_edge', 'normalize_alias', 'normalize_merged_lifecycle',
  'create_entity', 'delete_entity', 'delete_edge', 'add_shared_membership',
] as const;
const planId = { plan_id: { type: 'string', minLength: 1 } } as const;
const suppressionReasonCounts = {
  type: 'object',
  properties: {
    noncanonical_cross_tenant_marker: { type: 'integer', minimum: 1 },
    unresolved_or_inaccessible_endpoint: { type: 'integer', minimum: 1 },
  },
  additionalProperties: false,
} as const;
const suppressionSummary = {
  type: 'object',
  properties: {
    edge_count: { type: 'integer', minimum: 0 },
    reasons: suppressionReasonCounts,
  },
  required: ['edge_count', 'reasons'],
  additionalProperties: false,
} as const;
const suppressionSummaryTransition = {
  type: 'object',
  properties: { before: suppressionSummary, after: suppressionSummary },
  required: ['before', 'after'],
  additionalProperties: false,
} as const;
const humanGateOperationScope = {
  oneOf: [
    {
      type: 'object',
      properties: {
        operation: { type: 'string', enum: ['link_decision_subject'] },
        decision_id: { type: 'string', minLength: 1 }, decision_expected_version: { type: 'integer', minimum: 1 },
        subject_entity_id: { type: 'string', minLength: 1 }, subject_expected_version: { type: 'integer', minimum: 1 },
        target_project_code: { type: 'string', minLength: 1 }, expected_version: { type: 'integer', minimum: 0 },
      },
      required: ['operation', 'decision_id', 'decision_expected_version', 'subject_entity_id', 'subject_expected_version', 'target_project_code', 'expected_version'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        operation: { type: 'string', enum: ['link_decision_project_subject'] },
        decision_id: { type: 'string', minLength: 1 }, decision_expected_version: { type: 'integer', minimum: 1 },
        subject_entity_id: { type: 'string', minLength: 1 }, subject_expected_version: { type: 'integer', minimum: 1 },
        target_project_code: { type: 'string', minLength: 1 }, expected_version: { type: 'integer', minimum: 0 },
      },
      required: ['operation', 'decision_id', 'decision_expected_version', 'subject_entity_id', 'subject_expected_version', 'target_project_code', 'expected_version'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        operation: { type: 'string', enum: ['add_shared_membership'] },
        decision_id: { type: 'string', minLength: 1 }, decision_expected_version: { type: 'integer', minimum: 1 },
        subject_entity_id: { type: 'string', minLength: 1 }, subject_expected_version: { type: 'integer', minimum: 1 },
        target_project_code: { type: 'string', minLength: 1 },
        target_project_entity_id: { type: 'string', minLength: 1 }, target_project_expected_version: { type: 'integer', minimum: 1 },
        expected_version: { type: 'integer', minimum: 0, maximum: 0 },
      },
      required: ['operation', 'decision_id', 'decision_expected_version', 'subject_entity_id', 'subject_expected_version', 'target_project_code', 'target_project_entity_id', 'target_project_expected_version', 'expected_version'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        operation: { type: 'string', enum: ['apply_plan'] },
        decision_id: { type: 'string', minLength: 1 },
        decision_ids: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, uniqueItems: true },
        plan_id: { type: 'string', minLength: 1 },
        base_snapshot_hash: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
        after_snapshot_hash: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
        operations_fingerprint: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
        diff_fingerprint: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
        suppression_summary: suppressionSummaryTransition,
      },
      required: ['operation', 'decision_id', 'plan_id', 'base_snapshot_hash', 'after_snapshot_hash', 'operations_fingerprint', 'diff_fingerprint', 'suppression_summary'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        operation: { type: 'string', enum: ['retire_entity', 'delete_entity'] },
        decision_id: { type: 'string', minLength: 1 }, decision_expected_version: { type: 'integer', minimum: 1 },
      },
      required: ['operation', 'decision_id', 'decision_expected_version'],
      additionalProperties: false,
    },
  ],
} as const;

const summary = { summary: { type: 'boolean' } } as const;

export const graphMaintenanceTools: Tool[] = [
  {
    name: 'graph_export_snapshot',
    description: 'Export and persist a tenant/project-scoped Graph Entity/Edge snapshot with versions and a deterministic hash. '
      + 'summary: true returns only snapshot_id, snapshot_hash and counts (use graph_read_page or search to look records up).',
    inputSchema: { type: 'object', properties: { ...project, include_project_codes: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true }, ...summary }, required: ['project_code'], additionalProperties: false },
  },
  {
    name: 'graph_read_page',
    description: 'Read one complete, read-only page of a project Graph collection (entities, edges, external_entities, unscoped_entities) with full attributes. Pages are ordered by id; follow next_cursor until has_more is false and pass the first page snapshot_hash/collection_hash to detect a Graph change between pages. Nothing is persisted.',
    inputSchema: {
      type: 'object',
      properties: {
        ...project,
        include_project_codes: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
        collection: { type: 'string', enum: ['entities', 'edges', 'external_entities', 'unscoped_entities'] },
        cursor: { type: 'string', minLength: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
        entity_type: { type: 'string', minLength: 1 },
        rel_type: { type: 'string', minLength: 1 },
        expected_snapshot_hash: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
        expected_collection_hash: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' },
      },
      required: ['project_code'],
      additionalProperties: false,
    },
  },
  {
    name: 'graph_record_human_gate_receipt',
    description: 'Record a signed human approval receipt for a Decision maintenance operation.',
    inputSchema: {
      type: 'object',
      properties: {
        ...project,
        decision_id: { type: 'string', minLength: 1 },
        receipt_id: { type: 'string', minLength: 1 },
        evidence: {
          type: 'object',
          properties: {
            operation_scope: humanGateOperationScope,
            source: { type: 'string', maxLength: 200 },
            review_ref: { type: 'string', maxLength: 500 },
            reason: { type: 'string', maxLength: 1000 },
          },
          required: ['operation_scope'],
          additionalProperties: false,
        },
      },
      required: ['project_code', 'decision_id', 'receipt_id', 'evidence'], additionalProperties: false,
    },
  },
  {
    name: 'graph_plan_mutations',
    description: 'Dry-run a bounded Graph maintenance plan. This does not mutate Graph state. '
      + 'create_entity (expected_version 0) adds a non-project entity; retire_entity/retire_edge change lifecycle only; '
      + 'delete_entity/delete_edge remove rows physically on apply (an entity must have no remaining edges; delete them in the same plan). '
      + 'Created records must conform to the current Ontology release. Every applied plan can be rolled back from its before image. '
      + 'add_shared_membership adds one member_of from a shared Person (graph_scope shared_person, possibly invisible to this tenant) '
      + 'to an active Project entity of project_code; it needs an active Decision in project_code, a plan Human Gate receipt '
      + '(operation_scope operation add_shared_membership), basis, confirmed_at (YYYY-MM-DD), and an apply_plan receipt before apply. '
      + 'mode: "directory" confines the plan to people, companies and their memberships (create, member_of add/end, listed fields); '
      + 'anything else is refused before the Graph is read. summary: true omits the before/after images from the response.',
    inputSchema: {
      type: 'object',
      properties: {
        ...project,
        snapshot_id: { type: 'string', minLength: 1 },
        idempotency_key: { type: 'string', minLength: 1, maxLength: 200 },
        reason: { type: 'string', minLength: 1, maxLength: 1000 },
        human_gate_receipt: { type: 'string', minLength: 1 },
        mode: { type: 'string', enum: ['directory'] },
        ...summary,
        operations: {
          type: 'array', maxItems: 100,
          items: {
            type: 'object',
            properties: {
              operation: { type: 'string', enum: operationNames },
              entity_id: { type: 'string' }, entity_type: { type: 'string', minLength: 1 }, source_entity_id: { type: 'string' }, target_entity_id: { type: 'string' },
              edge_id: { type: 'string' }, from_id: { type: 'string' }, to_id: { type: 'string' }, rel_type: { type: 'string' },
              expected_version: { type: 'integer', minimum: 0 }, source_expected_version: { type: 'integer', minimum: 1 },
              target_expected_version: { type: 'integer', minimum: 1 }, target_project_code: { type: 'string' },
              target_project_entity_id: { type: 'string', minLength: 1 }, membership_edge_id: { type: 'string', minLength: 1 },
              target_project_expected_version: { type: 'integer', minimum: 1 }, membership_expected_version: { type: 'integer', minimum: 1 },
              decision_id: { type: 'string', minLength: 1 }, subject_entity_id: { type: 'string', minLength: 1 },
              decision_expected_version: { type: 'integer', minimum: 1 }, subject_expected_version: { type: 'integer', minimum: 1 },
              catalog_project_id: { type: 'string', minLength: 1 },
              new_membership_expected_version: { type: 'integer', minimum: 0, maximum: 0 },
              patch: { type: 'object' }, payload: { type: 'object' }, aliases: { type: 'array', items: { type: 'string' } },
              role_min: { type: 'string', enum: ['member', 'gm', 'ceo'] },
              sensitivity: { type: 'string', enum: ['internal', 'restricted', 'finance', 'hr', 'contract'] },
              human_gate_receipt: { type: 'string' },
              basis: { type: 'string', minLength: 1, maxLength: 1000 },
              confirmed_at: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            },
            required: ['operation'], additionalProperties: false,
          },
        },
      },
      required: ['project_code', 'snapshot_id', 'idempotency_key', 'reason', 'operations'], additionalProperties: false,
    },
  },
  {
    name: 'graph_apply_plan', description: 'Idempotently apply an exact dry-run plan. Decision plans require a separate plan-bound Human Gate receipt; the server derives that requirement from the stored plan.',
    inputSchema: { type: 'object', properties: { ...project, ...planId, snapshot_hash: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' }, human_gate_receipt: { type: 'string', minLength: 1 } }, required: ['project_code', 'plan_id', 'snapshot_hash'], additionalProperties: false },
  },
  {
    name: 'graph_get_plan_receipt', description: 'Read immutable apply and rollback receipts for a Graph maintenance plan.',
    inputSchema: { type: 'object', properties: { ...project, ...planId }, required: ['project_code', 'plan_id'], additionalProperties: false },
  },
  {
    name: 'graph_rollback_plan', description: 'Rollback an applied plan using its exact apply receipt and persisted before image.',
    inputSchema: { type: 'object', properties: { ...project, ...planId, apply_receipt_id: { type: 'string', minLength: 1 } }, required: ['project_code', 'plan_id', 'apply_receipt_id'], additionalProperties: false },
  },
  {
    name: 'graph_validate', description: 'Validate ontology, referential integrity, duplicates, orphans, versions, and snapshot hash.',
    inputSchema: { type: 'object', properties: { ...project, include_project_codes: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true }, strict_collection: { type: 'boolean' } }, required: ['project_code'], additionalProperties: false },
  },
];

function requestFor(name: string, args: Record<string, unknown>) {
  const id = encodeURIComponent(String(args.plan_id || ''));
  if (name === 'graph_export_snapshot') return { path: '/api/info/graph/maintenance/snapshots', method: 'POST', body: { project_code: args.project_code, ...(args.include_project_codes ? { include_project_codes: args.include_project_codes } : {}), ...(args.summary === true ? { summary: true } : {}) } };
  if (name === 'graph_read_page') {
    const query = new URLSearchParams({ project_code: String(args.project_code) });
    if (Array.isArray(args.include_project_codes) && args.include_project_codes.length) query.set('include_project_codes', args.include_project_codes.map(String).join(','));
    for (const key of ['collection', 'cursor', 'limit', 'entity_type', 'rel_type', 'expected_snapshot_hash', 'expected_collection_hash']) {
      if (args[key] !== undefined && args[key] !== null && args[key] !== '') query.set(key, String(args[key]));
    }
    return { path: `/api/info/graph/maintenance/pages?${query.toString()}`, method: 'GET' };
  }
  if (name === 'graph_record_human_gate_receipt') return { path: '/api/info/graph/maintenance/human-gate-receipts', method: 'POST', body: { project_code: args.project_code, decision_id: args.decision_id, receipt_id: args.receipt_id, evidence: args.evidence || {} } };
  if (name === 'graph_plan_mutations') return { path: '/api/info/graph/maintenance/plans', method: 'POST', body: args };
  if (name === 'graph_apply_plan') return { path: `/api/info/graph/maintenance/plans/${id}/apply`, method: 'POST', body: { project_code: args.project_code, snapshot_hash: args.snapshot_hash, human_gate_receipt: args.human_gate_receipt } };
  if (name === 'graph_get_plan_receipt') return { path: `/api/info/graph/maintenance/plans/${id}/receipt?project_code=${encodeURIComponent(String(args.project_code))}`, method: 'GET' };
  if (name === 'graph_rollback_plan') return { path: `/api/info/graph/maintenance/plans/${id}/rollback`, method: 'POST', body: { project_code: args.project_code, apply_receipt_id: args.apply_receipt_id } };
  return { path: '/api/info/graph/maintenance/validate', method: 'POST', body: { project_code: args.project_code, ...(args.include_project_codes ? { include_project_codes: args.include_project_codes } : {}), ...(args.strict_collection === true ? { strict_collection: true } : {}) } };
}

// principalOverridesHost: the owner's OAuth directory grant is checked against the
// grant's own projects, not the host BRAINBASE_PROJECT_CODES of the shared runtime.
export async function handleGraphMaintenanceToolCall(
  name: string,
  args: Record<string, unknown>,
  dependencies: Dependencies,
  options: { principalOverridesHost?: boolean } = {},
): Promise<ToolResult | null> {
  if (!graphMaintenanceTools.some((tool) => tool.name === name)) return null;
  const context = await authenticateProject(args, dependencies, {
    requireProject: true,
    principalOverridesHost: options.principalOverridesHost === true,
  });
  if ('status' in context) return context;
  let humanGateTargetProjectCode: string | undefined;
  if (name === 'graph_record_human_gate_receipt' && args.evidence && typeof args.evidence === 'object') {
    const operationScope = (args.evidence as { operation_scope?: unknown }).operation_scope;
    if (operationScope && typeof operationScope === 'object') {
      const targetProjectCode = (operationScope as { target_project_code?: unknown }).target_project_code;
      if (typeof targetProjectCode === 'string' && targetProjectCode) humanGateTargetProjectCode = targetProjectCode;
    }
  }
  const requestedScopes = (name === 'graph_export_snapshot' || name === 'graph_validate' || name === 'graph_read_page') && Array.isArray(args.include_project_codes)
    ? [...new Set([String(args.project_code), ...args.include_project_codes.map(String)])]
    : name === 'graph_plan_mutations' && Array.isArray(args.operations)
      ? [...new Set([String(args.project_code), ...args.operations.flatMap((operation) => {
          if (!operation || typeof operation !== 'object') return [];
          const code = (operation as { target_project_code?: unknown }).target_project_code;
          return typeof code === 'string' && code ? [code] : [];
        })])]
      : name === 'graph_record_human_gate_receipt' && humanGateTargetProjectCode
        ? [...new Set([String(args.project_code), humanGateTargetProjectCode])]
      : [String(args.project_code)];
  const inaccessible = requestedScopes.find((code) => !context.scope.includes(code));
  if (inaccessible) return toolError('error', 'brainbase_project_not_accessible', `Project is not accessible: ${inaccessible}`, context.scope);
  const fetched = await fetchAuthenticatedJson(dependencies, context, requestFor(name, args));
  if (!fetched.ok) return fetched.result;
  if (!fetched.response.ok) {
    const apiError = fetched.payloadParsed && fetched.payload && typeof fetched.payload === 'object'
      ? fetched.payload as { error?: unknown; code?: unknown; details?: unknown }
      : null;
    const message = apiError
      ? String(apiError.error || fetched.response.statusText)
      : fetched.response.statusText;
    const code = typeof apiError?.code === 'string' && apiError.code.trim()
      ? apiError.code
      : 'graph_maintenance_api_error';
    return toolError(
      fetched.response.status >= 500 ? 'unavailable' : 'error',
      code,
      message,
      context.scope,
      fetched.response.status,
      apiError?.details,
    );
  }
  if (!fetched.payloadParsed || !fetched.payload || typeof fetched.payload !== 'object') {
    return toolError('error', 'graph_maintenance_response_invalid', 'Brainbase API returned malformed Graph maintenance data', context.scope, fetched.response.status);
  }
  return { status: 'ok', scope: { project_codes: context.scope }, data: fetched.payload };
}

/**
 * Read-side Ontology tools over the Info SSOT Ontology API.
 *
 * Releases are immutable Git files published through the RACI-authorized
 * publisher (ADR-021). These tools only read, dry-run validate, estimate
 * impact, and audit; none of them changes a release or the Graph.
 */

const releaseSelector = {
  version: { type: 'string', minLength: 1, description: 'Ontology release version. Defaults to the current release.' },
  as_of: { type: 'string', minLength: 1, description: 'ISO 8601 instant used to resolve the effective release.' },
} as const;

export const ontologyTools: Tool[] = [
  {
    name: 'ontology_describe',
    description: 'Read the current (or a specific) Ontology release: types, relations, constraints, inference rules, version, digest, and publication verification. Pass type_id or relation_id to read one definition.',
    inputSchema: {
      type: 'object',
      properties: {
        ...releaseSelector,
        type_id: { type: 'string', minLength: 1 },
        relation_id: { type: 'string', minLength: 1 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ontology_validate',
    description: 'Dry-run validate one entity, one edge, or a caller-supplied Graph snapshot against an Ontology release. Nothing is saved; this is not a canonical Graph audit.',
    inputSchema: {
      type: 'object',
      properties: {
        ...releaseSelector,
        entity: { type: 'object' },
        edge: { type: 'object' },
        snapshot: { type: 'object' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ontology_impact',
    description: 'Estimate the semver class, migration requirement, and matching records of an Ontology change (kind such as add_type, remove_relation, narrow_endpoint; type, relation, or rule_id). Without a snapshot the result is unverified.',
    inputSchema: {
      type: 'object',
      properties: {
        ...releaseSelector,
        change: { type: 'object' },
        snapshot: { type: 'object' },
      },
      required: ['change'],
      additionalProperties: false,
    },
  },
  {
    name: 'ontology_propose_release',
    description: 'Draft an Ontology release from the current (or base) release and a change set of types, relations, constraints, and inference rules, then validate the manifest, check semver, and evaluate the impact on every accessible project Graph. '
      + 'Nothing is saved. The result includes the exact candidate release file and its sha256 digest; it becomes current only through a reviewed pull request and the RACI-authorized publisher.',
    inputSchema: {
      type: 'object',
      properties: {
        base_version: { type: 'string', minLength: 1 },
        next_version: { type: 'string', pattern: '^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)$' },
        summary: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1 },
        changes: {
          type: 'object',
          properties: {
            entity_types: {
          type: 'object',
          properties: {
            upsert: { type: 'object', additionalProperties: { type: 'object' } },
            remove: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
          },
          additionalProperties: false,
        },
            relation_types: {
          type: 'object',
          properties: {
            upsert: { type: 'object', additionalProperties: { type: 'object' } },
            remove: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
          },
          additionalProperties: false,
        },
            constraints: {
          type: 'object',
          properties: {
            upsert: { type: 'array', items: { type: 'object' } },
            remove: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
          },
          additionalProperties: false,
        },
            inference_rules: {
          type: 'object',
          properties: {
            upsert: { type: 'array', items: { type: 'object' } },
            remove: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
          },
          additionalProperties: false,
        },
          },
          additionalProperties: false,
        },
        project_codes: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
        effective_at: { type: 'string', minLength: 1 },
        migration_plan: { type: 'string', minLength: 1 },
        governance: {
          type: 'object',
          properties: {
            decision_id: { type: 'string' }, scope_entity_id: { type: 'string' }, proposer_entity_id: { type: 'string' },
            decider_entity_id: { type: 'string' }, applier_entity_id: { type: 'string' },
          },
          additionalProperties: false,
        },
      },
      required: ['next_version', 'summary', 'changes'],
      additionalProperties: false,
    },
  },
];

const ONTOLOGY_TOOL_NAMES = new Set(ontologyTools.map((tool) => tool.name));

function releaseQuery(args: Record<string, unknown>): string {
  const query = new URLSearchParams();
  if (typeof args.version === 'string' && args.version) query.set('version', args.version);
  if (typeof args.as_of === 'string' && args.as_of) query.set('asOf', args.as_of);
  const text = query.toString();
  return text ? `?${text}` : '';
}

function releaseBody(args: Record<string, unknown>): Record<string, unknown> {
  return {
    ...(typeof args.version === 'string' && args.version ? { version: args.version } : {}),
    ...(typeof args.as_of === 'string' && args.as_of ? { asOf: args.as_of } : {}),
  };
}

function ontologyRequestFor(name: string, args: Record<string, unknown>): { path: string; method: string; body?: unknown } | ToolResult {
  if (name === 'ontology_describe') {
    if (args.type_id && args.relation_id) {
      return toolError('error', 'ontology_input_invalid', 'Pass either type_id or relation_id, not both', []);
    }
    if (typeof args.type_id === 'string' && args.type_id) {
      return { path: `/api/info/ontology/types/${encodeURIComponent(args.type_id)}${releaseQuery(args)}`, method: 'GET' };
    }
    if (typeof args.relation_id === 'string' && args.relation_id) {
      return { path: `/api/info/ontology/relations/${encodeURIComponent(args.relation_id)}${releaseQuery(args)}`, method: 'GET' };
    }
    return { path: `/api/info/ontology${releaseQuery(args)}`, method: 'GET' };
  }
  if (name === 'ontology_validate') {
    const inputs = ['entity', 'edge', 'snapshot'].filter((key) => args[key] !== undefined);
    if (inputs.length !== 1) {
      return toolError('error', 'ontology_input_invalid', 'Pass exactly one of entity, edge, or snapshot', []);
    }
    return { path: '/api/info/ontology/validate', method: 'POST', body: { ...releaseBody(args), [inputs[0]]: args[inputs[0]] } };
  }
  if (name === 'ontology_propose_release') {
    return { path: '/api/info/ontology/proposals/evaluate', method: 'POST', body: args };
  }
  return {
    path: '/api/info/ontology/impact',
    method: 'POST',
    body: { ...releaseBody(args), change: args.change, ...(args.snapshot !== undefined ? { snapshot: args.snapshot } : {}) },
  };
}

export async function handleOntologyToolCall(name: string, args: Record<string, unknown>, dependencies: Dependencies): Promise<ToolResult | null> {
  if (!ONTOLOGY_TOOL_NAMES.has(name)) return null;
  const context = await authenticateProject(args, dependencies);
  if ('status' in context) return context;
  const request = ontologyRequestFor(name, args);
  if ('status' in request) return { ...request, scope: { project_codes: context.scope } };
  const fetched = await fetchAuthenticatedJson(dependencies, context, request);
  if (!fetched.ok) return fetched.result;
  const payload = fetched.payloadParsed && fetched.payload && typeof fetched.payload === 'object'
    ? fetched.payload as Record<string, unknown>
    : null;
  if (!fetched.response.ok) {
    const code = typeof payload?.code === 'string' && payload.code.trim() ? payload.code : 'ontology_api_error';
    return toolError(
      fetched.response.status >= 500 ? 'unavailable' : 'error',
      code,
      String(payload?.error || fetched.response.statusText),
      context.scope,
      fetched.response.status,
      payload?.details,
    );
  }
  if (!payload) {
    return toolError('error', 'ontology_response_invalid', 'Brainbase API returned malformed Ontology data', context.scope, fetched.response.status);
  }
  return { status: 'ok', scope: { project_codes: context.scope }, data: payload };
}
