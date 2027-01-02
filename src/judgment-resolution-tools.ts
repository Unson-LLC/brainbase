import { JudgmentTurnStateError, type JudgmentTurnStateStore } from './judgment-turn-state-store.js';
import { createHash, createHmac } from 'node:crypto';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { CONSTRAINT_FRAME_CAPABILITY, JUDGMENT_FRAME_KINDS, LEGACY_JUDGMENT_FRAME_KINDS } from './judgment-frame-kinds.js';
import { canonicalJson, computeRequestDigest } from './judgment-resolution-contract.js';

const INTENTS = ['answer', 'investigate', 'diagnose', 'design', 'implement', 'review', 'operate'] as const;
const DOMAINS = ['general', 'knowledge', 'personal_judgment', 'engineering', 'organization', 'operations', 'judgment_history', 'personal_knowledge'] as const;
const ACTIONS = ['none', 'read', 'write', 'external'] as const;
const RISKS = ['low', 'medium', 'high', 'critical'] as const;
const CONFIDENCES = ['confirmed', 'inferred', 'unknown'] as const;
const SIGNALS = ['cumulative_effect', 'complexity_growth', 'threshold_proposal', 'parallel_exploration', 'authority_boundary', 'problem_frame_uncertain', 'external_outcome'] as const;
const CONTENT_TYPES = ['canonical_fact', 'team_document', 'source_document', 'personal_knowledge', 'operational_state', 'unknown'] as const;

export type JudgmentResolutionDependencies = {
  bindingSecret: string;
  adapterId: string;
  adapterVersion: string;
  now?: () => Date;
  clientCapabilities?: readonly string[];
  /** Send the bound request through the host's authenticated resolution boundary. */
  resolve: (args: Record<string, unknown>, headers: Record<string, string>) => Promise<JudgmentResolutionToolResult>;
  /** Resolve a host-owned turn reference within the current caller's scope. */
  turnStateStore?: JudgmentTurnStateStore;
  readTurnInput?: (turnRef: string) => Promise<unknown>;
  /** Optional compatibility port for hosts that still accept a journal path. */
  readLegacyTurnInput?: (path: string) => Promise<unknown>;
};

export type JudgmentResolutionToolResult = {
  status: 'ok' | 'error' | 'unavailable';
  scope: { project_codes: string[] };
  data?: unknown;
  error?: { code: string; message: string; http_status?: number; details?: unknown };
};

function toolError(status: 'error' | 'unavailable', code: string, message: string, scope: string[]): JudgmentResolutionToolResult {
  return { status, scope: { project_codes: scope }, error: { code, message } };
}

export type TurnInput = {
  request: string;
  turn_id: string;
  project_code?: string;
  conversation_context: Record<string, unknown>;
};

export type ModelInterpretation = {
  intent: typeof INTENTS[number];
  domains: Array<typeof DOMAINS[number]>;
  action_kind: typeof ACTIONS[number];
  risk: typeof RISKS[number];
  confidence: typeof CONFIDENCES[number];
  signals: Array<typeof SIGNALS[number]>;
};

export type TurnContract = Record<string, unknown> & {
  turn_id: string;
  request_digest: string;
  required_capabilities: Array<Record<string, unknown>>;
};

export type ToolEvidence = {
  tool_name: string;
  tool_use_id: string;
  success: boolean;
  satisfies: string[];
};

export type CompletionReceipt = {
  turn_id: string;
  event_count: number;
  event_set_digest: string;
};

const classificationSchema = {
  type: 'object',
  properties: {
    intent: { type: 'string', enum: INTENTS },
    domains: { type: 'array', items: { type: 'string', enum: DOMAINS }, minItems: 1, uniqueItems: true },
    action_kind: { type: 'string', enum: ACTIONS },
    risk: { type: 'string', enum: RISKS },
    confidence: { type: 'string', enum: CONFIDENCES },
    signals: { type: 'array', items: { type: 'string', enum: SIGNALS }, uniqueItems: true },
  },
  required: ['intent', 'domains', 'action_kind', 'risk', 'confidence', 'signals'],
  additionalProperties: false,
} as const;

export const judgmentResolutionTools: Tool[] = [{
  name: 'brainbase_resolve_turn',
  description: 'Resolve the current turn contract after the model has interpreted the user request. Call exactly once before other work; pass the Hook-provided turn_ref unchanged (preferred; e.g. turn_ref: "<sessionRef>/<turnRef>") and add only model_interpretation. Legacy forms turn_input: {"turn_ref": "..."}, turn_input: {"turn_input_path": "<path>"}, and a full turn_input object are also accepted for older callers.',
  inputSchema: {
    type: 'object',
    properties: {
      turn_ref: {
        type: 'string',
        description: 'The Hook-provided reference "<sessionRef>/<turnRef>" identifying the journal-saved *.turn-input.json; the server loads it itself so the content never passes through the model.',
      },
      turn_input: {
        type: 'object',
        description: 'Legacy: either the full Hook-provided turn_input object, {"turn_ref": "<sessionRef>/<turnRef>"}, or {"turn_input_path": "<absolute path of the Hook-saved *.turn-input.json>"}; the server loads referenced content itself so it never passes through the model.',
      },
      model_interpretation: classificationSchema,
    },
    required: ['model_interpretation'],
    additionalProperties: false,
  },
}];

export { canonicalJson, computeRequestDigest as computeJudgmentRequestDigest };

export function createJudgmentBindingHeaders(
  args: Record<string, unknown>,
  binding: { bindingSecret: string; adapterId: string; adapterVersion: string; issuedAt: string },
): Record<string, string> {
  const turnId = typeof args.turn_id === 'string' ? args.turn_id : '';
  const requestDigest = computeRequestDigest(args);
  const payload = canonicalJson([
    'brainbase-judgment-binding-v1', binding.adapterId, binding.adapterVersion,
    turnId, binding.issuedAt, requestDigest,
  ]);
  return {
    'x-brainbase-judgment-adapter': binding.adapterId,
    'x-brainbase-judgment-version': binding.adapterVersion,
    'x-brainbase-judgment-issued-at': binding.issuedAt,
    'x-brainbase-judgment-request-digest': requestDigest,
    'x-brainbase-judgment-signature': createHmac('sha256', binding.bindingSecret).update(payload).digest('hex'),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isStringArray(value: unknown, { nonEmpty = false, unique = false } = {}): value is string[] {
  return Array.isArray(value)
    && (!nonEmpty || value.length > 0)
    && value.every(isNonEmptyString)
    && (!unique || new Set(value).size === value.length);
}

function ordered(values: string[], order: readonly string[]): string[] {
  return [...values].sort((left, right) => order.indexOf(left) - order.indexOf(right));
}

function isClassification(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || !hasOnlyKeys(value, ['intent', 'domains', 'action_kind', 'risk', 'confidence', 'signals'])) return false;
  const domains = value.domains;
  return INTENTS.includes(value.intent as typeof INTENTS[number])
    && isStringArray(domains, { nonEmpty: true, unique: true })
    && domains.every((domain) => DOMAINS.includes(domain as typeof DOMAINS[number]))
    && ACTIONS.includes(value.action_kind as typeof ACTIONS[number])
    && RISKS.includes(value.risk as typeof RISKS[number])
    && CONFIDENCES.includes(value.confidence as typeof CONFIDENCES[number])
    && isStringArray(value.signals, { unique: true })
    && value.signals.every((signal) => SIGNALS.includes(signal as typeof SIGNALS[number]));
}

function isClassificationEvidence(value: unknown): boolean {
  return isRecord(value)
    && hasOnlyKeys(value, ['source', 'source_turn_ids', 'matcher_ids'])
    && ['current_request', 'prior_receipt', 'prior_message', 'resolver'].includes(String(value.source))
    && isStringArray(value.source_turn_ids, { unique: true })
    && isStringArray(value.matcher_ids, { unique: true });
}

function isHumanApprovalRule(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.length === 0 || keys.some((key) => !['action_kinds', 'risks'].includes(key))) return false;
  if (value.action_kinds !== undefined
    && !(Array.isArray(value.action_kinds) && value.action_kinds.length > 0
      && value.action_kinds.every((kind) => ACTIONS.includes(kind as typeof ACTIONS[number])))) return false;
  if (value.risks !== undefined
    && !(Array.isArray(value.risks) && value.risks.length > 0
      && value.risks.every((risk) => RISKS.includes(risk as typeof RISKS[number])))) return false;
  return true;
}

function isPolicy(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const allowedKeys = [
    'id', 'version', 'priority', 'strength', 'scope', 'visibility', 'owner_person_id',
    'evidence_requirement', 'effect', 'instruction', 'human_approval',
  ];
  const requiredKeys = allowedKeys.filter((key) => key !== 'human_approval');
  const keys = Object.keys(value);
  if (keys.some((key) => !allowedKeys.includes(key)) || !requiredKeys.every((key) => keys.includes(key))) return false;
  if (value.human_approval !== undefined && !isHumanApprovalRule(value.human_approval)) return false;
  if (!isNonEmptyString(value.id) || !isNonEmptyString(value.version) || !Number.isInteger(value.priority)) return false;
  if (!['hard', 'soft'].includes(String(value.strength)) || !['organization', 'owner'].includes(String(value.visibility))) return false;
  if (value.owner_person_id !== null && !isNonEmptyString(value.owner_person_id)) return false;
  if (!isNonEmptyString(value.evidence_requirement) || !isNonEmptyString(value.instruction)) return false;
  if (!isRecord(value.scope) || !hasOnlyKeys(value.scope, ['type', 'id']) || !['global', 'organization', 'project', 'owner'].includes(String(value.scope.type))) return false;
  if (value.scope.type === 'global' ? value.scope.id !== null : !isNonEmptyString(value.scope.id)) return false;
  if (!isRecord(value.effect) || !hasOnlyKeys(value.effect, ['decision', 'target']) || !['require', 'forbid', 'prefer'].includes(String(value.effect.decision)) || !isNonEmptyString(value.effect.target)) return false;
  return value.strength === 'hard' ? ['require', 'forbid'].includes(String(value.effect.decision)) : value.effect.decision === 'prefer';
}

function isSuppressedPolicy(value: unknown): boolean {
  return isRecord(value)
    && hasOnlyKeys(value, ['policy_id', 'suppressed_by_policy_id', 'reason'])
    && isNonEmptyString(value.policy_id)
    && isNonEmptyString(value.suppressed_by_policy_id)
    && ['lower_priority', 'lower_specificity', 'hard_over_soft'].includes(String(value.reason));
}

// Optional receipt capabilities this validator accepts. The resolve request
// declares them so the server never sends one an older client would reject.
export const JUDGMENT_CLIENT_CAPABILITIES = ['judgment.frame', CONSTRAINT_FRAME_CAPABILITY] as const;

// Validate the original ordered list without rewriting a historical receipt's plan digest.
function isFrameKindList(value: unknown): boolean {
  return Array.isArray(value) && [JUDGMENT_FRAME_KINDS, LEGACY_JUDGMENT_FRAME_KINDS].some(
    (kinds) => value.length === kinds.length && kinds.every((kind, index) => value[index] === kind),
  );
}

function isRequiredCapability(value: unknown, projectCode: unknown): boolean {
  if (!isRecord(value) || !hasOnlyKeys(value, ['capability', 'status', 'input', 'receipt_required'])) return false;
  if (value.status !== 'required' || value.receipt_required !== true || !isRecord(value.input)) return false;
  const projectMatches = projectCode === null
    ? value.input.project_code === null
    : isNonEmptyString(value.input.project_code) && value.input.project_code === projectCode;
  if (value.capability === 'judgment.frame') {
    return hasOnlyKeys(value.input, ['kinds', 'project_code'])
      && isFrameKindList(value.input.kinds)
      && projectMatches;
  }
  if (value.capability !== 'knowledge.resolve') return false;
  if (!hasOnlyKeys(value.input, ['intent', 'audience', 'content_type', 'project_code'])) return false;
  const audience = String(value.input.audience);
  const contentType = String(value.input.content_type);
  return value.input.intent === 'lookup'
    && ['personal', 'team', 'organization'].includes(audience)
    && CONTENT_TYPES.includes(contentType as typeof CONTENT_TYPES[number])
    && projectMatches;
}

function isActiveNodeDefinition(value: unknown): boolean {
  return isRecord(value)
    && (hasOnlyKeys(value, ['id', 'kind', 'instruction', 'required_capability_template'])
      || hasOnlyKeys(value, ['id', 'kind', 'instruction', 'required_capability_template', 'execution_contract']))
    && isNonEmptyString(value.id)
    && ['common', 'judgment', 'capability', 'constraint', 'fail_closed'].includes(String(value.kind))
    && isNonEmptyString(value.instruction)
    && (value.required_capability_template === null || isNonEmptyString(value.required_capability_template))
    && (value.kind !== 'capability' || isNonEmptyString(value.required_capability_template))
    && (value.execution_contract === undefined || value.execution_contract === 'judgment-node-evidence-v1');
}

function isAcyclic(nodes: string[], edges: string[][]): boolean {
  const indegree = new Map(nodes.map((node) => [node, 0]));
  const outgoing = new Map(nodes.map((node) => [node, [] as string[]]));
  for (const [from, to] of edges) {
    if (!indegree.has(from) || !indegree.has(to)) return false;
    indegree.set(to, (indegree.get(to) ?? 0) + 1);
    outgoing.get(from)?.push(to);
  }
  const queue = nodes.filter((node) => indegree.get(node) === 0);
  let consumed = 0;
  while (queue.length > 0) {
    const node = queue.shift() as string;
    consumed += 1;
    for (const target of outgoing.get(node) ?? []) {
      indegree.set(target, (indegree.get(target) ?? 0) - 1);
      if (indegree.get(target) === 0) queue.push(target);
    }
  }
  return consumed === nodes.length;
}

function isJudgmentReceipt(
  value: unknown,
  expected: { args: Record<string, unknown>; requestDigest: string; adapterId: string; adapterVersion: string },
): value is Record<string, unknown> {
  const fields = [
    'resolution_id', 'resolved_at', 'turn_id', 'session_ref', 'request_digest', 'context_digest', 'status', 'runtime_version',
    'autonomy_decision', 'autonomy_reason_code', 'allowed_runtime_escalation_reasons', 'autonomy_policy_ids',
    'manifest_digest', 'host_binding', 'project_code', 'classification', 'classification_evidence',
    'classification_assurance', 'reconciliation_reasons', 'selected_dag_ids', 'applicable_policies',
    'suppressed_policies', 'required_capabilities', 'active_nodes', 'active_edges', 'active_node_definitions',
    'unresolved', 'rationale', 'plan_digest',
  ];
  if (!isRecord(value)) return false;
  // Servers before judgment-runtime-2.4.4 omit autonomy_policy_ids entirely.
  // Servers before judgment-runtime-2.4.4 omit autonomy_policy_ids entirely,
  // and servers before the session-bound public relay omit session_ref. Keep
  // both fields optional during the rollout, but validate them whenever the
  // server supplies them.
  const expectedFields = fields.filter((field) => (
    (field !== 'autonomy_policy_ids' || value.autonomy_policy_ids !== undefined)
    && (field !== 'session_ref' || value.session_ref !== undefined)
  ));
  if (!hasOnlyKeys(value, expectedFields)) return false;
  if (!isNonEmptyString(value.resolution_id) || !isNonEmptyString(value.turn_id) || value.turn_id !== expected.args.turn_id) return false;
  if (value.session_ref !== undefined) {
    if (!/^[a-f0-9]{64}$/.test(String(value.session_ref))) return false;
    const expectedSessionRef = isRecord(expected.args.conversation_context)
      ? expected.args.conversation_context.session_ref
      : undefined;
    if (value.session_ref !== expectedSessionRef) return false;
  }
  if (typeof value.resolved_at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.resolved_at)) return false;
  const resolvedAt = new Date(value.resolved_at);
  if (Number.isNaN(resolvedAt.valueOf()) || resolvedAt.toISOString() !== value.resolved_at) return false;
  if (value.request_digest !== expected.requestDigest || !/^[a-f0-9]{64}$/.test(String(value.request_digest))) return false;
  const expectedContextDigest = expected.args.conversation_context === undefined
    ? null
    : createHash('sha256').update(canonicalJson(expected.args.conversation_context)).digest('hex');
  if (value.context_digest !== expectedContextDigest) return false;
  if (!['resolved', 'needs_classification', 'needs_policy_resolution'].includes(String(value.status))) return false;
  if (!['continue', 'escalate'].includes(String(value.autonomy_decision))) return false;
  if (!['routine_in_scope', 'classification_missing', 'policy_conflict', 'risk_or_external'].includes(String(value.autonomy_reason_code))) return false;
  if (!isStringArray(value.allowed_runtime_escalation_reasons, { unique: true })) return false;
  if (!isNonEmptyString(value.runtime_version) || !/^[a-f0-9]{64}$/.test(String(value.manifest_digest)) || !/^[a-f0-9]{64}$/.test(String(value.plan_digest))) return false;
  if (!isRecord(value.host_binding) || !hasOnlyKeys(value.host_binding, ['adapter_id', 'adapter_version', 'status', 'enforcement_level'])) return false;
  if (value.host_binding.status !== 'managed' || value.host_binding.enforcement_level !== 'host_contract'
    || value.host_binding.adapter_id !== expected.adapterId || value.host_binding.adapter_version !== expected.adapterVersion) return false;
  if (value.project_code !== (expected.args.project_code ?? null)) return false;
  if (value.classification !== null && !isClassification(value.classification)) return false;
  // The server-owned manifest is the only place that decides *which* policy
  // triggers a human-approval escalation (policy.human_approval matched against
  // this turn's classification). The client no longer recomputes that decision
  // from risk/action_kind — it only checks the receipt's internal shape is
  // consistent: routine_in_scope iff continue, any other reason iff escalate,
  // and the runtime-escalation-reason allowlist matches the decision.
  if (value.status === 'needs_classification' && value.autonomy_reason_code !== 'classification_missing') return false;
  if (value.status === 'needs_policy_resolution' && value.autonomy_reason_code !== 'policy_conflict') return false;
  const expectedDecision = value.autonomy_reason_code === 'routine_in_scope' ? 'continue' : 'escalate';
  const expectedRuntimeReasons = expectedDecision === 'continue'
    ? ['irreversible_action', 'missing_authority', 'owner_value_choice', 'required_input_unavailable', 'evidenced_terminal_blocker']
    : [];
  if (value.autonomy_decision !== expectedDecision
    || canonicalJson(value.allowed_runtime_escalation_reasons) !== canonicalJson(expectedRuntimeReasons)) return false;
  // Servers before judgment-runtime-2.4.4 do not emit autonomy_policy_ids;
  // treat absence as an empty list so a control-plane rollout lag never
  // blocks every Codex turn with brainbase_api_response_invalid.
  const policyIds = value.autonomy_policy_ids === undefined ? [] : value.autonomy_policy_ids;
  if (!isStringArray(policyIds, { unique: true })) return false;
  if (value.autonomy_decision === 'continue' && policyIds.length !== 0) return false;
  if (value.autonomy_reason_code !== 'risk_or_external' && policyIds.length !== 0) return false;
  if (!isClassificationEvidence(value.classification_evidence)) return false;
  if (!['verified', 'bounded', 'unknown'].includes(String(value.classification_assurance))) return false;
  if (!isStringArray(value.reconciliation_reasons, { unique: true }) || !isStringArray(value.selected_dag_ids, { nonEmpty: true, unique: true })) return false;
  if (!Array.isArray(value.applicable_policies) || !value.applicable_policies.every(isPolicy)) return false;
  if (!Array.isArray(value.suppressed_policies) || !value.suppressed_policies.every(isSuppressedPolicy)) return false;
  if (!Array.isArray(value.required_capabilities)
    || !value.required_capabilities.every((capability) => isRequiredCapability(capability, value.project_code))) return false;
  if (!isStringArray(value.active_nodes, { nonEmpty: true, unique: true })) return false;
  if (!Array.isArray(value.active_node_definitions) || !value.active_node_definitions.every(isActiveNodeDefinition)) return false;
  if (value.active_node_definitions.length !== value.active_nodes.length
    || value.active_node_definitions.some((node, index) => (node as Record<string, unknown>).id !== (value.active_nodes as string[])[index])) return false;
  if (!Array.isArray(value.active_edges) || !value.active_edges.every((edge) => Array.isArray(edge) && edge.length === 2 && edge.every(isNonEmptyString))) return false;
  if (!isAcyclic(value.active_nodes, value.active_edges as string[][])) return false;
  if (!isStringArray(value.unresolved, { unique: true }) || !isStringArray(value.rationale, { nonEmpty: true })) return false;
  if (value.status === 'resolved' && (value.classification === null || value.unresolved.length !== 0)) return false;
  // The server reports why classification is still open (for example
  // model_interpretation_missing on the bootstrap call, or
  // conversation_referent_missing) and mirrors those reasons into unresolved.
  if (value.status === 'needs_classification' && (value.classification !== null || value.classification_assurance !== 'unknown'
    || value.unresolved.length === 0 || canonicalJson(value.unresolved) !== canonicalJson(value.reconciliation_reasons))) return false;
  if (value.status === 'needs_policy_resolution' && (value.classification === null || canonicalJson(value.unresolved) !== canonicalJson(['policy_conflict']))) return false;
  const planValue = { ...value };
  delete planValue.resolution_id;
  delete planValue.resolved_at;
  delete planValue.request_digest;
  delete planValue.plan_digest;
  return createHash('sha256').update(canonicalJson(planValue)).digest('hex') === value.plan_digest;
}

export async function resolveJudgmentBeforeModel(
  args: Record<string, unknown>,
  dependencies: JudgmentResolutionDependencies,
): Promise<JudgmentResolutionToolResult> {
  if (!dependencies.bindingSecret) {
    return toolError('unavailable', 'brainbase_judgment_binding_unavailable', 'Brainbase judgment host binding secret is not configured', []);
  }
  const headers = createJudgmentBindingHeaders(args, {
    bindingSecret: dependencies.bindingSecret,
    adapterId: dependencies.adapterId,
    adapterVersion: dependencies.adapterVersion,
    issuedAt: (dependencies.now?.() ?? new Date()).toISOString(),
  });
  if (dependencies.clientCapabilities?.length) {
    headers['x-brainbase-judgment-client-capabilities'] = dependencies.clientCapabilities.join(',');
  }
  let result: JudgmentResolutionToolResult;
  try {
    result = await dependencies.resolve(args, headers);
  } catch {
    return toolError('unavailable', 'brainbase_api_unavailable', 'Judgment resolution service unavailable', []);
  }
  if (result.status !== 'ok') return result;
  if (!isJudgmentReceipt(result.data, {
    args,
    requestDigest: headers['x-brainbase-judgment-request-digest'],
    adapterId: dependencies.adapterId,
    adapterVersion: dependencies.adapterVersion,
  })) {
    return toolError('error', 'brainbase_api_response_invalid', 'Brainbase API returned an invalid judgment resolution receipt', result.scope.project_codes);
  }
  return result;
}

function parseTurnRef(value: unknown): string | null {
  return typeof value === 'string' && TURN_REF_PATTERN.test(value) ? value : null;
}

export async function handleJudgmentResolutionToolCall(
  name: string,
  args: Record<string, unknown>,
  dependencies: JudgmentResolutionDependencies,
): Promise<JudgmentResolutionToolResult | null> {
  if (name === 'brainbase_resolve_turn') {
    if (!isRecord(args.model_interpretation)) {
      return toolError('error', 'judgment_resolution_input_invalid', 'model_interpretation is required', []);
    }
    // Primary channel: a top-level turn_ref pointer.
    const topLevelTurnRef = parseTurnRef(args.turn_ref);
    // Legacy channel: a cached tool schema that still requires turn_input, whose
    // content may itself be {"turn_ref": "..."}, {"turn_input_path": "..."}, or
    // the full turn_input object.
    const legacyTurnRef = isRecord(args.turn_input) && hasOnlyKeys(args.turn_input, ['turn_ref'])
      ? parseTurnRef(args.turn_input.turn_ref)
      : null;
    const ref = topLevelTurnRef ?? legacyTurnRef;
    let turnInput: unknown;
    try {
      if (ref) {
        const store = dependencies.turnStateStore;
        if (store && args.project_code !== undefined && args.project_code !== store.projectCode) {
          throw new JudgmentTurnStateError(403, 'judgment_journal_forbidden');
        }
        turnInput = store ? await store.readTurnInput(ref) : await dependencies.readTurnInput?.(ref);
      } else if (isRecord(args.turn_input) && hasOnlyKeys(args.turn_input, ['turn_input_path'])) {
        const path = args.turn_input.turn_input_path;
        if (dependencies.turnStateStore?.mode !== 'api' && typeof path === 'string' && path.trim()) {
          turnInput = await dependencies.readLegacyTurnInput?.(path);
        }
      } else {
        turnInput = args.turn_input;
      }
    } catch (error) {
      if (error instanceof JudgmentTurnStateError) {
        return { status: error.status >= 500 ? 'unavailable' : 'error', scope: { project_codes: [] },
          error: { code: error.code, http_status: error.status, message: 'Host could not read turn_input' } };
      }
      return toolError('error', 'judgment_resolution_input_invalid', 'Host could not read turn_input', []);
    }
    if (!isRecord(turnInput)) {
      return toolError('error', 'judgment_resolution_input_invalid', 'Valid turn_ref or turn_input is required', []);
    }
    const projectCode = typeof args.project_code === 'string' ? args.project_code : undefined;
    return resolveJudgmentBeforeModel({
      ...turnInput,
      ...(projectCode === undefined ? {} : { project_code: projectCode }),
      model_interpretation: args.model_interpretation,
    }, dependencies);
  }
  if (name !== 'brainbase_judgment_resolve_internal') return null;
  return resolveJudgmentBeforeModel(args, dependencies);
}

const TOOL_NAME = 'brainbase_judgment_repair_read';
const TURN_REF_PATTERN = /^[a-f0-9]{64}\/[a-f0-9]{64}$/u;
const REPAIR_ID_PATTERN = /^r-[a-f0-9]{16}$/u;

type RepairData = {
  schema_version: 'brainbase-judgment-repair-v1';
  turn_ref: string;
  repair_id: string;
  stop_attempt: number;
  instruction: string;
};

export const judgmentRepairTools: Tool[] = [{
  name: TOOL_NAME,
  description: 'Read the current Host-owned Stop repair instructions. Use the current turn_ref from the UserPromptSubmit context and the repair_id from the short Stop notification, then perform the returned instructions. This read does not count as completing any work.',
  inputSchema: {
    type: 'object',
    properties: {
      turn_ref: { type: 'string', pattern: '^[a-f0-9]{64}/[a-f0-9]{64}$' },
      repair_id: { type: 'string', pattern: '^r-[a-f0-9]{16}$' },
    },
    required: ['turn_ref', 'repair_id'],
    additionalProperties: false,
  },
}];

function validData(value: unknown, turnRef: string, repairId: string): value is RepairData {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  return Object.keys(data).length === 5
    && data.schema_version === 'brainbase-judgment-repair-v1'
    && data.turn_ref === turnRef && data.repair_id === repairId
    && Number.isSafeInteger(data.stop_attempt) && Number(data.stop_attempt) >= 1 && Number(data.stop_attempt) <= 3
    && typeof data.instruction === 'string' && data.instruction.length > 0 && data.instruction.length <= 64 * 1024;
}

export async function handleJudgmentRepairToolCall(
  name: string,
  args: Record<string, unknown>,
  dependencies: { turnStateStore?: JudgmentTurnStateStore; readRepair?: (turnRef: string, repairId: string) => Promise<unknown> },
): Promise<{ status: 'ok'; data: RepairData } | { status: 'error'; error: { code: string; message: string; http_status?: number } } | null> {
  if (name !== TOOL_NAME) return null;
  if (!args || typeof args !== 'object' || Array.isArray(args)
    || Object.keys(args).length !== 2
    || typeof args.turn_ref !== 'string' || !TURN_REF_PATTERN.test(args.turn_ref)
    || typeof args.repair_id !== 'string' || !REPAIR_ID_PATTERN.test(args.repair_id)) {
    return { status: 'error', error: { code: 'judgment_repair_input_invalid', message: 'Valid turn_ref and repair_id are required' } };
  }
  try {
    const parsed = dependencies.turnStateStore
      ? (await dependencies.turnStateStore.read(args.turn_ref)).aux_state.repair
      : await dependencies.readRepair?.(args.turn_ref, args.repair_id);
    if (!validData(parsed, args.turn_ref, args.repair_id)) {
      return { status: 'error', error: { code: 'judgment_repair_response_invalid', message: 'Host returned an invalid repair instruction' } };
    }
    return { status: 'ok', data: parsed };
  } catch (error) {
    if (error instanceof JudgmentTurnStateError) {
      return { status: 'error', error: { code: error.code, http_status: error.status, message: 'Host could not read repair' } };
    }
    return { status: 'error', error: { code: 'judgment_repair_unavailable', message: 'Current Host repair instruction could not be read' } };
  }
}
