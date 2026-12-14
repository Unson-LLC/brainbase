/**
 * Standard world-model resource contract: human cognitive resources x AI token
 * resources (brainbase.world-model-resources.v1).
 *
 * This module adds no Graph entity kind and does not change Ontology 1.0.0 /
 * 2.0.0, `ontology-foundation.ts` types, or `world-model.ts` behaviour. It
 * registers a standard catalog of Variable / Model / Constraint definitions
 * that compile to existing FoundationDefinition shapes, plus deterministic
 * (0-LLM, side-effect free) fail-closed evaluators.
 *
 * Fail-closed rule: missing, unconnected, stale, divide-by-zero, or
 * under-attributed inputs never become `0` or `healthy`. They become
 * `unconfirmed` / `null` with an explicit reason.
 *
 * `var.resource.ai.shadow_compute_usd` is an API list-price attribution value.
 * It is never additive with a real cash-out ledger, and this module
 * intentionally exposes no function that sums the two.
 */

import type {
  ConstraintDefinition,
  DecisionRevision,
  FoundationAcl,
  FoundationAdoptionState,
  FoundationAggregation,
  FoundationEpistemicState,
  FoundationProvenance,
  FoundationRevision,
  FoundationScope,
  FoundationStorage,
  FoundationUse,
  FoundationValueKind,
  ModelDefinition,
  VariableDefinition
} from './ontology-foundation.js';

export const WORLD_MODEL_RESOURCE_CONTRACT_VERSION = 'brainbase.world-model-resources.v1' as const;
export const WORLD_RESOURCE_LOAD_CONTRACT_VERSION = 'world-resource-load.v1' as const;

/** Revision shared by every standard definition in contract v1. */
export const STANDARD_RESOURCE_DEFINITION_REVISION = '1' as const;

export type ResourceDomain = 'human_cognitive' | 'ai_token' | 'resource_allocation';

export type ManagementDomainKey = 'customer_revenue' | 'product_build' | 'internal_ops' | 'rd_exploration';

export type AgentRoleScope = 'bot' | 'worker';

export const RESOURCE_DOMAINS: readonly ResourceDomain[] = Object.freeze([
  'human_cognitive',
  'ai_token',
  'resource_allocation'
] as const);

export const MANAGEMENT_DOMAIN_KEYS: readonly ManagementDomainKey[] = Object.freeze([
  'customer_revenue',
  'product_build',
  'internal_ops',
  'rd_exploration'
] as const);

export const AGENT_ROLE_SCOPES: readonly AgentRoleScope[] = Object.freeze(['bot', 'worker'] as const);

/** Standard subjectId prefixes. `domain:<ManagementDomainKey>` lives under `org:*`. */
export type ResourceSubjectPrefix =
  | 'person:'
  | 'project:'
  | 'domain:'
  | 'org:'
  | 'agent:'
  | 'agent:bot:'
  | 'agent:worker:';

export type StandardResourceVariableTier = 'v1_required' | 'v1_available' | 'extended' | 'optional';

export type CognitiveLoadState = 'healthy' | 'strained' | 'overloaded' | 'unconfirmed';

export const COGNITIVE_LOAD_STATES: readonly CognitiveLoadState[] = Object.freeze([
  'healthy',
  'strained',
  'overloaded',
  'unconfirmed'
] as const);

export interface StandardResourceValueRange {
  readonly min: number;
  readonly max?: number;
}

export interface StandardResourceVariableSpec {
  readonly id: string;
  readonly resourceDomain: ResourceDomain;
  readonly tier: StandardResourceVariableTier;
  readonly valueKind: FoundationValueKind;
  /** `null` only for `state` variables, whose values are `allowedStates`. */
  readonly unit: string | null;
  readonly allowedSubjectPrefixes: readonly ResourceSubjectPrefix[];
  /** WorldModelObservation.value must be a single scalar for every standard variable. */
  readonly scalarOnly: true;
  /** True only when the value must never be summed with a real cash-out ledger. */
  readonly nonAdditiveWithCashLedger?: boolean;
  /** True when the source is not connected yet; readers must return `unconfirmed` / `null`. */
  readonly unconnectedUntilSourceReady?: boolean;
  readonly allowedStates?: readonly CognitiveLoadState[];
  readonly valueRange?: StandardResourceValueRange;
  readonly aggregation: FoundationAggregation;
  readonly granularity: string;
  readonly initialEpistemicState?: FoundationEpistemicState;
  readonly meaning: string;
  readonly measurementMethod: string;
}

const HUMAN_ALL: readonly ResourceSubjectPrefix[] = ['person:', 'project:', 'domain:', 'org:'];
const HUMAN_SCOPED: readonly ResourceSubjectPrefix[] = ['person:', 'project:', 'domain:'];
const PERSON_ONLY: readonly ResourceSubjectPrefix[] = ['person:'];
const AI_ALL: readonly ResourceSubjectPrefix[] = ['project:', 'domain:', 'agent:bot:', 'agent:worker:', 'org:'];
const ALLOCATION: readonly ResourceSubjectPrefix[] = ['project:', 'domain:'];
const RATIO_RANGE: StandardResourceValueRange = { min: 0, max: 1 };
const NON_NEGATIVE: StandardResourceValueRange = { min: 0 };

/**
 * Standard Variable catalog, spec v1.1 §3.1 #1-#19 in table order.
 * Deep-frozen: callers cannot mutate ids, units, tiers, or the cash-ledger flag.
 */
export const STANDARD_RESOURCE_VARIABLES: readonly StandardResourceVariableSpec[] = deepFreeze([
  {
    id: 'var.resource.human.decision_queue_depth',
    resourceDomain: 'human_cognitive', tier: 'v1_required', valueKind: 'number', unit: 'count',
    allowedSubjectPrefixes: HUMAN_ALL, scalarOnly: true, valueRange: NON_NEGATIVE,
    aggregation: 'last', granularity: 'day',
    meaning: 'Pending and daily human decisions waiting on the subject.',
    measurementMethod: 'Count of open Needs-you decisions per day at the evaluation boundary.'
  },
  {
    id: 'var.resource.human.override_ratio',
    resourceDomain: 'human_cognitive', tier: 'v1_required', valueKind: 'number', unit: 'ratio',
    allowedSubjectPrefixes: HUMAN_ALL, scalarOnly: true, valueRange: RATIO_RANGE,
    aggregation: 'custom', granularity: 'week',
    meaning: 'Share of recommendations the human corrected or overturned (anti-Goodhart essential-judgment monitor).',
    measurementMethod: 'overridden_decisions / answered_decisions over the evaluation window; null when answered_decisions is 0.'
  },
  {
    id: 'var.resource.human.cognitive_load_state',
    resourceDomain: 'human_cognitive', tier: 'v1_required', valueKind: 'state', unit: null,
    allowedSubjectPrefixes: HUMAN_SCOPED, scalarOnly: true, allowedStates: COGNITIVE_LOAD_STATES,
    aggregation: 'custom', granularity: 'day', initialEpistemicState: 'hypothesis',
    meaning: 'Cognitive bandwidth pressure state of the subject.',
    measurementMethod: 'evaluateCognitiveLoadState deterministic fail-closed rules (spec v1.1 §3.2.1).'
  },
  {
    id: 'var.resource.human.approval_lead_time_min',
    resourceDomain: 'human_cognitive', tier: 'v1_available', valueKind: 'number', unit: 'min',
    allowedSubjectPrefixes: HUMAN_SCOPED, scalarOnly: true, valueRange: NON_NEGATIVE,
    aggregation: 'custom', granularity: 'week',
    meaning: 'Wait time for a human decision or approval (p50 / p90 recorded as separate observations).',
    measurementMethod: 'Percentile of (answered_at - asked_at) in minutes over the window.'
  },
  {
    id: 'var.resource.human.fragmentation_hours',
    resourceDomain: 'human_cognitive', tier: 'v1_available', valueKind: 'number', unit: 'hours_per_day',
    allowedSubjectPrefixes: PERSON_ONLY, scalarOnly: true, valueRange: { min: 0, max: 24 },
    aggregation: 'average', granularity: 'day',
    meaning: 'Number of JST hour slots per day across which decisions were scattered.',
    measurementMethod: 'Distinct JST hour buckets containing at least one answered decision, averaged per day.'
  },
  {
    id: 'var.resource.human.extraneous_prompt_chars_median',
    resourceDomain: 'human_cognitive', tier: 'extended', valueKind: 'number', unit: 'chars',
    allowedSubjectPrefixes: HUMAN_SCOPED, scalarOnly: true, valueRange: NON_NEGATIVE,
    aggregation: 'custom', granularity: 'week',
    meaning: 'Median character length of Needs-you questions (target 300).',
    measurementMethod: 'Median prompt length in characters over the window.'
  },
  {
    id: 'var.resource.human.interruption_rate',
    resourceDomain: 'human_cognitive', tier: 'extended', valueKind: 'number', unit: 'events_per_day',
    allowedSubjectPrefixes: HUMAN_SCOPED, scalarOnly: true, valueRange: NON_NEGATIVE,
    aggregation: 'average', granularity: 'day',
    meaning: 'Interruptions per day (Slack / Orca).',
    measurementMethod: 'Interrupting events per active day.'
  },
  {
    id: 'var.resource.human.active_context_count',
    resourceDomain: 'human_cognitive', tier: 'optional', valueKind: 'number', unit: 'count',
    allowedSubjectPrefixes: PERSON_ONLY, scalarOnly: true, valueRange: NON_NEGATIVE,
    aggregation: 'max', granularity: 'day',
    meaning: 'Number of businesses or projects the person spans concurrently.',
    measurementMethod: 'Distinct project subjects with decisions on the same day.'
  },
  {
    id: 'var.resource.ai.token_consumed',
    resourceDomain: 'ai_token', tier: 'v1_required', valueKind: 'number', unit: 'tokens',
    allowedSubjectPrefixes: AI_ALL, scalarOnly: true, valueRange: NON_NEGATIVE,
    aggregation: 'sum', granularity: 'day',
    meaning: 'Tokens actually consumed during the period (single scalar).',
    measurementMethod: 'Sum of provider-attributed tokens for the subject over the period.'
  },
  {
    id: 'var.resource.ai.shadow_compute_usd',
    resourceDomain: 'ai_token', tier: 'v1_required', valueKind: 'number', unit: 'usd',
    allowedSubjectPrefixes: AI_ALL, scalarOnly: true, nonAdditiveWithCashLedger: true, valueRange: NON_NEGATIVE,
    aggregation: 'sum', granularity: 'day',
    meaning: 'API list-price attribution value of consumed compute. Never additive with real cash-out ledgers.',
    measurementMethod: 'Sum of tokens x provider list price per model. Kept in a separate shadow ledger.'
  },
  {
    id: 'var.resource.ai.waste_ratio',
    resourceDomain: 'ai_token', tier: 'v1_required', valueKind: 'number', unit: 'ratio',
    allowedSubjectPrefixes: AI_ALL, scalarOnly: true, valueRange: RATIO_RANGE,
    aggregation: 'custom', granularity: 'week', initialEpistemicState: 'hypothesis',
    meaning: 'Lower bound of wasted token share.',
    measurementMethod: 'evaluateAiWasteRatio deterministic fail-closed rules (spec v1.1 §3.2.2).'
  },
  {
    id: 'var.resource.ai.input_output_ratio',
    resourceDomain: 'ai_token', tier: 'extended', valueKind: 'number', unit: 'ratio',
    allowedSubjectPrefixes: AI_ALL, scalarOnly: true, valueRange: NON_NEGATIVE,
    aggregation: 'custom', granularity: 'week',
    meaning: 'Input / output token ratio (re-send tax). Kept independent from waste_ratio.',
    measurementMethod: 'input_tokens / output_tokens over the window; null when output_tokens is 0.'
  },
  {
    id: 'var.resource.ai.lane_utilization_ratio',
    resourceDomain: 'ai_token', tier: 'extended', valueKind: 'number', unit: 'ratio',
    allowedSubjectPrefixes: ['org:', 'agent:worker:'], scalarOnly: true, valueRange: RATIO_RANGE,
    unconnectedUntilSourceReady: true,
    aggregation: 'average', granularity: 'day',
    meaning: 'Share of available slots with an actually running lane.',
    measurementMethod: 'running_lane_minutes / available_slot_minutes; unconfirmed until the source is connected.'
  },
  {
    id: 'var.resource.ai.quota_ttc_hours',
    resourceDomain: 'ai_token', tier: 'extended', valueKind: 'number', unit: 'hours',
    allowedSubjectPrefixes: ['org:', 'agent:'], scalarOnly: true, valueRange: NON_NEGATIVE,
    unconnectedUntilSourceReady: true,
    aggregation: 'last', granularity: 'hour',
    meaning: 'Predicted hours until the usage quota is exhausted (time to cap).',
    measurementMethod: 'remaining_quota / trailing burn rate; unconfirmed until the source is connected.'
  },
  {
    id: 'var.allocation.human_share_actual',
    resourceDomain: 'resource_allocation', tier: 'v1_required', valueKind: 'number', unit: 'ratio',
    allowedSubjectPrefixes: ALLOCATION, scalarOnly: true, valueRange: RATIO_RANGE,
    aggregation: 'custom', granularity: 'week',
    meaning: 'Actual share of human cognitive resources consumed by the subject under its org.',
    measurementMethod: 'subject Needs-you count / org Needs-you count over the window.'
  },
  {
    id: 'var.allocation.ai_share_actual',
    resourceDomain: 'resource_allocation', tier: 'v1_required', valueKind: 'number', unit: 'ratio',
    allowedSubjectPrefixes: ALLOCATION, scalarOnly: true, valueRange: RATIO_RANGE,
    aggregation: 'custom', granularity: 'week',
    meaning: 'Actual share of AI token resources consumed by the subject under its org.',
    measurementMethod: 'subject tokens / org tokens over the window.'
  },
  {
    id: 'var.allocation.human_share_planned',
    resourceDomain: 'resource_allocation', tier: 'extended', valueKind: 'number', unit: 'ratio',
    allowedSubjectPrefixes: ALLOCATION, scalarOnly: true, valueRange: RATIO_RANGE,
    unconnectedUntilSourceReady: true,
    aggregation: 'last', granularity: 'week',
    meaning: 'Planned share of human cognitive resources set by management policy.',
    measurementMethod: 'Human-approved allocation plan; unconfirmed until set.'
  },
  {
    id: 'var.allocation.ai_share_planned',
    resourceDomain: 'resource_allocation', tier: 'extended', valueKind: 'number', unit: 'ratio',
    allowedSubjectPrefixes: ALLOCATION, scalarOnly: true, valueRange: RATIO_RANGE,
    unconnectedUntilSourceReady: true,
    aggregation: 'last', granularity: 'week',
    meaning: 'Planned share of AI token resources set by management policy.',
    measurementMethod: 'Human-approved allocation plan; unconfirmed until set.'
  },
  {
    id: 'var.allocation.leverage_ratio',
    resourceDomain: 'resource_allocation', tier: 'extended', valueKind: 'number', unit: 'outputs_per_intervention',
    allowedSubjectPrefixes: ['project:', 'domain:', 'org:'], scalarOnly: true, valueRange: NON_NEGATIVE,
    aggregation: 'custom', granularity: 'week',
    meaning: 'Real forward outputs per unit of human intervention.',
    measurementMethod: 'done_or_pr_outputs / answered_interventions; null when answered_interventions is 0.'
  }
] satisfies StandardResourceVariableSpec[]);

export type StandardResourceVariableId = (typeof STANDARD_RESOURCE_VARIABLES)[number]['id'];

/** Minimal v1 required set (8): always wired in v1. */
export const STANDARD_RESOURCE_V1_REQUIRED_VARIABLE_IDS: readonly string[] = Object.freeze(
  STANDARD_RESOURCE_VARIABLES.filter((entry) => entry.tier === 'v1_required').map((entry) => entry.id)
);

export function getStandardResourceVariableSpec(variableId: string): StandardResourceVariableSpec | undefined {
  return STANDARD_RESOURCE_VARIABLES.find((entry) => entry.id === variableId);
}

export function isSubjectAllowedForResourceVariable(variableId: string, subjectId: string): boolean {
  const spec = getStandardResourceVariableSpec(variableId);
  if (!spec || typeof subjectId !== 'string') return false;
  return spec.allowedSubjectPrefixes.some((prefix) => subjectId.startsWith(prefix) && subjectId.length > prefix.length);
}

export class WorldModelResourceContractError extends Error {
  readonly code: 'UNKNOWN_STANDARD_DEFINITION' | 'SUBJECT_NOT_ALLOWED' | 'IMMUTABLE_FIELD_OVERRIDE' | 'MISSING_CONTEXT';

  constructor(code: WorldModelResourceContractError['code'], message: string) {
    super(message);
    this.name = 'WorldModelResourceContractError';
    this.code = code;
  }
}

/**
 * Owner-supplied context. `acl` and `scope` have no defaults: the catalog does
 * not invent an owner or subject.
 */
export interface StandardResourceDefinitionContext {
  acl: FoundationAcl;
  scope: FoundationScope;
  provenance?: readonly FoundationProvenance[];
  adoptionState?: FoundationAdoptionState;
  authorizedUses?: readonly FoundationUse[];
  storage?: FoundationStorage;
  epistemicState?: FoundationEpistemicState;
}

const IMMUTABLE_DEFINITION_FIELDS = [
  'id', 'type', 'revision', 'subject', 'valueKind', 'unit', 'aggregation', 'granularity', 'measurementMethod', 'meaning'
] as const;

function defaultProvenance(definitionId: string): readonly FoundationProvenance[] {
  return [{
    sourceId: `${WORLD_MODEL_RESOURCE_CONTRACT_VERSION}#${definitionId}`,
    sourceKind: 'document',
    evidenceIds: []
  }];
}

function assertContext(definitionId: string, context: StandardResourceDefinitionContext): void {
  if (!isRecord(context) || !isRecord(context.acl) || !isRecord(context.scope)) {
    throw new WorldModelResourceContractError('MISSING_CONTEXT', `${definitionId} requires an explicit acl and scope.`);
  }
  for (const field of IMMUTABLE_DEFINITION_FIELDS) {
    if (field in context) {
      throw new WorldModelResourceContractError(
        'IMMUTABLE_FIELD_OVERRIDE',
        `${definitionId}: ${field} is fixed by ${WORLD_MODEL_RESOURCE_CONTRACT_VERSION} and cannot be overridden.`
      );
    }
  }
}

/**
 * Deep-copies caller-supplied plain data so that freezing the returned definition
 * never freezes (or aliases) the caller's own acl, scope, provenance or applicability.
 */
function cloneInput<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((entry) => cloneInput(entry)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const copy: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      copy[key] = cloneInput(child);
    }
    return copy as T;
  }
  return value;
}

function baseFields(definitionId: string, context: StandardResourceDefinitionContext) {
  return {
    id: definitionId,
    revision: STANDARD_RESOURCE_DEFINITION_REVISION,
    adoptionState: context.adoptionState ?? 'proposed',
    authorizedUses: [...(context.authorizedUses ?? ['draft', 'judgment', 'evaluation'])],
    acl: cloneInput(context.acl),
    storage: context.storage ?? 'candidate',
    provenance: cloneInput([...(context.provenance ?? defaultProvenance(definitionId))]),
    scope: cloneInput(context.scope)
  };
}

/**
 * Build a VariableDefinition for a standard resource variable.
 * Every scope subject must match the variable's allowed subject prefixes.
 */
export function createStandardResourceVariableDefinition(
  variableId: string,
  overrides: StandardResourceDefinitionContext
): VariableDefinition {
  const spec = getStandardResourceVariableSpec(variableId);
  if (!spec) {
    throw new WorldModelResourceContractError('UNKNOWN_STANDARD_DEFINITION', `Unknown standard resource variable ${variableId}.`);
  }
  assertContext(variableId, overrides);
  const subjectIds = Array.isArray(overrides.scope.subjectIds) ? overrides.scope.subjectIds : [];
  for (const subjectId of subjectIds) {
    if (!isSubjectAllowedForResourceVariable(variableId, subjectId)) {
      throw new WorldModelResourceContractError(
        'SUBJECT_NOT_ALLOWED',
        `${variableId} does not accept subject ${String(subjectId)}; allowed prefixes: ${spec.allowedSubjectPrefixes.join(', ')}.`
      );
    }
  }
  const epistemicState = overrides.epistemicState ?? spec.initialEpistemicState;
  const definition: VariableDefinition = {
    ...baseFields(variableId, overrides),
    type: 'variable',
    meaning: spec.meaning,
    ...(epistemicState ? { epistemicState } : {}),
    subject: spec.allowedSubjectPrefixes.map((prefix) => `${prefix}*`).join(' | '),
    valueKind: spec.valueKind,
    ...(spec.unit !== null ? { unit: spec.unit } : {}),
    aggregation: spec.aggregation,
    granularity: spec.granularity,
    measurementMethod: spec.measurementMethod
  };
  return deepFreeze(definition);
}

function variableRef(id: StandardResourceVariableId): FoundationRevision {
  return { id, type: 'variable', revision: STANDARD_RESOURCE_DEFINITION_REVISION };
}

export interface StandardResourceModelSpec {
  readonly id: string;
  readonly meaning: string;
  readonly inputVariableRefs: readonly FoundationRevision[];
  readonly outputVariableRefs: readonly FoundationRevision[];
  readonly relationship: string;
  readonly uncertainty: string;
}

/** Standard Models (spec v1.1 §3.3). Default epistemicState is `hypothesis`. */
export const STANDARD_RESOURCE_MODELS: readonly StandardResourceModelSpec[] = deepFreeze([
  {
    id: 'model.resource.cognitive_bottleneck_amplification',
    meaning: 'Human decision backlog amplifies downstream AI waiting, retries, and waste.',
    inputVariableRefs: [
      variableRef('var.resource.human.decision_queue_depth'),
      variableRef('var.resource.human.approval_lead_time_min'),
      variableRef('var.resource.human.cognitive_load_state')
    ],
    outputVariableRefs: [
      variableRef('var.resource.ai.waste_ratio'),
      variableRef('var.resource.ai.token_consumed')
    ],
    relationship: 'Higher decision_queue_depth and approval_lead_time_min increase waste_ratio and idle token consumption in the following window.',
    uncertainty: 'Causal hypothesis from one 7-day internal measurement; confounded by workload mix. Not adopted until a ModelAdoptionRecord exists.'
  },
  {
    id: 'model.resource.allocation_drift_to_outcome',
    meaning: 'Drift between planned and actual allocation slows progress on important Objectives.',
    inputVariableRefs: [
      variableRef('var.allocation.human_share_planned'),
      variableRef('var.allocation.human_share_actual'),
      variableRef('var.allocation.ai_share_planned'),
      variableRef('var.allocation.ai_share_actual')
    ],
    outputVariableRefs: [variableRef('var.allocation.leverage_ratio')],
    relationship: 'Larger |share_actual - share_planned| per management domain lowers leverage_ratio toward Objective-linked outputs.',
    uncertainty: 'Planned shares are not connected in v1; the model stays a hypothesis until planned values and outcomes are observed.'
  }
] satisfies StandardResourceModelSpec[]);

export function createStandardResourceModelDefinition(
  modelId: string,
  overrides: StandardResourceDefinitionContext & { applicability?: FoundationScope }
): ModelDefinition {
  const spec = STANDARD_RESOURCE_MODELS.find((entry) => entry.id === modelId);
  if (!spec) {
    throw new WorldModelResourceContractError('UNKNOWN_STANDARD_DEFINITION', `Unknown standard resource model ${modelId}.`);
  }
  assertContext(modelId, overrides);
  const definition: ModelDefinition = {
    ...baseFields(modelId, overrides),
    type: 'model',
    meaning: spec.meaning,
    epistemicState: overrides.epistemicState ?? 'hypothesis',
    inputVariableRefs: spec.inputVariableRefs.map((ref) => ({ ...ref })),
    outputVariableRefs: spec.outputVariableRefs.map((ref) => ({ ...ref })),
    applicability: cloneInput(overrides.applicability ?? overrides.scope),
    relationship: spec.relationship,
    uncertainty: spec.uncertainty,
    validationState: 'unverified'
  };
  return deepFreeze(definition);
}

export interface StandardResourceHardThreshold {
  readonly metric: string;
  readonly operator: 'equals';
  readonly value: number;
  readonly unit: 'ratio';
}

export interface StandardResourceConstraintSpec {
  readonly id: string;
  readonly meaning: string;
  readonly condition: string;
  readonly hard: boolean;
  /** Constraints and variables that must be deployed together with this one. */
  readonly pairedWith: readonly string[];
  readonly hardThreshold?: StandardResourceHardThreshold;
}

/** Standard Constraints (spec v1.1 §3.3). */
export const STANDARD_RESOURCE_CONSTRAINTS: readonly StandardResourceConstraintSpec[] = deepFreeze([
  {
    id: 'constraint.resource.human_overload_guard',
    meaning: 'When cognitive load is overloaded, suppress new exploration and low-priority escalation; prefer convergence and delegation.',
    condition: 'var.resource.human.cognitive_load_state == overloaded => block new exploration and low-priority escalation to the subject. unconfirmed never relaxes this guard.',
    hard: false,
    pairedWith: ['constraint.resource.lv3_boundary_integrity', 'var.resource.human.override_ratio']
  },
  {
    id: 'constraint.resource.lv3_boundary_integrity',
    meaning: 'Keep the Lv.3 irreversible-action boundary (6 conditions) overreach rate at exactly 0.0%, so reducing approvals cannot erode the safety boundary.',
    condition: 'lv3_overreach_rate == 0.0 over every evaluation window; any overreach or an unmeasured window is a violation.',
    hard: true,
    pairedWith: ['constraint.resource.human_overload_guard', 'var.resource.human.override_ratio'],
    hardThreshold: { metric: 'lv3_overreach_rate', operator: 'equals', value: 0, unit: 'ratio' }
  },
  {
    id: 'constraint.resource.ai_waste_circuit_breaker',
    meaning: 'Stop additional token spend on lanes or projects above the waste ceiling and route them to Judgment DAG root-cause analysis.',
    condition: 'var.resource.ai.waste_ratio above the approved ceiling => stop additional token allocation for the subject and open a root-cause judgment.',
    hard: false,
    pairedWith: []
  }
] satisfies StandardResourceConstraintSpec[]);

/**
 * Constraints that must always be deployed. `human_overload_guard` reduces
 * approvals, so it is only safe with its anti-Goodhart pair
 * `lv3_boundary_integrity`.
 */
export const STANDARD_RESOURCE_REQUIRED_CONSTRAINT_IDS: readonly string[] = Object.freeze([
  'constraint.resource.human_overload_guard',
  'constraint.resource.lv3_boundary_integrity'
]);

export function createStandardResourceConstraintDefinition(
  constraintId: string,
  overrides: StandardResourceDefinitionContext & {
    appliesTo: readonly string[];
    adoptionBasis: readonly DecisionRevision[];
  }
): ConstraintDefinition {
  const spec = STANDARD_RESOURCE_CONSTRAINTS.find((entry) => entry.id === constraintId);
  if (!spec) {
    throw new WorldModelResourceContractError('UNKNOWN_STANDARD_DEFINITION', `Unknown standard resource constraint ${constraintId}.`);
  }
  assertContext(constraintId, overrides);
  const definition: ConstraintDefinition = {
    ...baseFields(constraintId, overrides),
    type: 'constraint',
    meaning: spec.meaning,
    condition: spec.condition,
    appliesTo: [...overrides.appliesTo],
    exceptions: [],
    adoptionBasis: cloneInput([...overrides.adoptionBasis])
  };
  return deepFreeze(definition);
}

/** Returns the required constraint ids missing from a deployed set (empty when complete). */
export function findMissingRequiredResourceConstraints(deployedConstraintIds: readonly string[]): string[] {
  const deployed = new Set(Array.isArray(deployedConstraintIds) ? deployedConstraintIds : []);
  return STANDARD_RESOURCE_REQUIRED_CONSTRAINT_IDS.filter((id) => !deployed.has(id));
}

// ---------------------------------------------------------------------------
// §3.2.1 evaluateCognitiveLoadState
// ---------------------------------------------------------------------------

export const COGNITIVE_LOAD_THRESHOLDS = deepFreeze({
  freshnessMaxHours: 24,
  person: {
    minActiveDays7d: 3,
    overloaded: { needsYouPerDay: 40, fragmentationHours: 10, nighttimeRatio: 0.25 },
    strained: { needsYouPerDay: 20, fragmentationHours: 6, nighttimeRatio: 0.10, decisionQueueDepth: 10 },
    advisory: { promptCharsMedianAbove: 500, pingpongRateAtLeast: 0.30 }
  },
  aggregate: { overloadedRatioAtLeast: 1.0, strainedRatioAtLeast: 0.3 }
} as const);

export type CognitiveLoadReadStatus = 'ok' | 'missing' | 'read_failed';

interface CognitiveLoadInputBase {
  /** Whether the upstream read succeeded. Anything other than `ok` is unconfirmed. */
  readStatus: CognitiveLoadReadStatus;
  /** RFC3339 time the evaluation is performed for. */
  asOf: string;
  /** RFC3339 time the newest source record was observed. */
  observedAt: string | null | undefined;
}

/** `person:*` granularity. Aggregate counters are forbidden at the type level. */
export interface PersonCognitiveLoadInput extends CognitiveLoadInputBase {
  granularity: 'person';
  subjectId: `person:${string}`;
  activeDays7d: number | null | undefined;
  needsYouPerDay: number | null | undefined;
  fragmentationHours: number | null | undefined;
  /** Share of decisions answered 21:00-07:59 JST, 0..1. */
  nighttimeRatio: number | null | undefined;
  decisionQueueDepth: number | null | undefined;
  promptCharsMedian?: number | null;
  pingpongRate?: number | null;
  needsYou?: never;
  doneItems?: never;
}

/** `project:*` / `domain:*` granularity. Person rates are forbidden at the type level. */
export interface AggregateCognitiveLoadInput extends CognitiveLoadInputBase {
  granularity: 'project' | 'domain';
  subjectId: `project:${string}` | `domain:${string}`;
  needsYou: number | null | undefined;
  doneItems: number | null | undefined;
  activeDays7d?: never;
  needsYouPerDay?: never;
  fragmentationHours?: never;
  nighttimeRatio?: never;
  decisionQueueDepth?: never;
  promptCharsMedian?: never;
  pingpongRate?: never;
}

export type CognitiveLoadInput = PersonCognitiveLoadInput | AggregateCognitiveLoadInput;

export interface CognitiveLoadAdvisory {
  code: 'PROMPT_CHARS_MEDIAN_HIGH' | 'PINGPONG_RATE_HIGH';
  value: number;
  threshold: number;
  /** True when it co-occurs with an `overloaded` state. Advisories never change the state. */
  coOccursWithOverload: boolean;
}

export type CognitiveLoadUnconfirmedReason =
  | 'invalid_input'
  | 'read_failed'
  | 'missing'
  | 'invalid_timestamp'
  | 'stale'
  | 'subject_granularity_mismatch'
  | 'subject_not_allowed'
  | 'granularity_field_crossover'
  | 'insufficient_activity'
  | 'missing_metric'
  | 'invalid_metric'
  | 'no_activity';

export interface CognitiveLoadEvaluation {
  contractVersion: typeof WORLD_MODEL_RESOURCE_CONTRACT_VERSION;
  variableId: 'var.resource.human.cognitive_load_state';
  subjectId: string | null;
  granularity: 'person' | 'project' | 'domain' | null;
  state: CognitiveLoadState;
  /** `null` when evaluated; an explicit fail-closed reason when unconfirmed. */
  reason: CognitiveLoadUnconfirmedReason | null;
  detail: string | null;
  /** Rules that produced the state (empty when unconfirmed). */
  triggeredRules: readonly string[];
  /** needs_you / done_items for aggregate subjects; `null` when undefined (never 0). */
  ratio: number | null;
  advisories: readonly CognitiveLoadAdvisory[];
  epistemicState: 'hypothesis';
}

const PERSON_ONLY_FIELDS = [
  'activeDays7d', 'needsYouPerDay', 'fragmentationHours', 'nighttimeRatio', 'decisionQueueDepth', 'promptCharsMedian', 'pingpongRate'
] as const;
const AGGREGATE_ONLY_FIELDS = ['needsYou', 'doneItems'] as const;

export function evaluateCognitiveLoadState(input: CognitiveLoadInput): CognitiveLoadEvaluation {
  const raw: Record<string, unknown> = isRecord(input) ? input : {};
  const subjectId = typeof raw.subjectId === 'string' ? raw.subjectId : null;
  const granularity = raw.granularity === 'person' || raw.granularity === 'project' || raw.granularity === 'domain'
    ? raw.granularity
    : null;
  const unconfirmed = (reason: CognitiveLoadUnconfirmedReason, detail: string): CognitiveLoadEvaluation =>
    cognitiveResult(subjectId, granularity, 'unconfirmed', reason, detail, [], null, []);

  if (!isRecord(input) || granularity === null || subjectId === null) {
    return unconfirmed('invalid_input', 'Input must declare granularity person | project | domain and a subjectId.');
  }
  if (raw.readStatus === 'read_failed') return unconfirmed('read_failed', 'Upstream read failed.');
  if (raw.readStatus !== 'ok') return unconfirmed('missing', 'Upstream data is missing.');
  if (!subjectId.startsWith(`${granularity}:`) || subjectId.length <= granularity.length + 1) {
    return unconfirmed('subject_granularity_mismatch', `subjectId ${subjectId} does not match granularity ${granularity}.`);
  }
  if (!isSubjectAllowedForResourceVariable('var.resource.human.cognitive_load_state', subjectId)) {
    return unconfirmed('subject_not_allowed', `subjectId ${subjectId} is not allowed by the standard catalog.`);
  }
  const crossover = (granularity === 'person' ? AGGREGATE_ONLY_FIELDS : PERSON_ONLY_FIELDS)
    .filter((field) => raw[field] !== undefined);
  if (crossover.length > 0) {
    return unconfirmed('granularity_field_crossover', `${granularity} input must not carry ${crossover.join(', ')}.`);
  }

  const asOf = typeof raw.asOf === 'string' ? parseRfc3339(raw.asOf) : undefined;
  const observedAt = typeof raw.observedAt === 'string' ? parseRfc3339(raw.observedAt) : undefined;
  if (raw.observedAt === null || raw.observedAt === undefined) {
    return unconfirmed('missing', 'observedAt is missing; freshness cannot be verified.');
  }
  if (asOf === undefined || observedAt === undefined) {
    return unconfirmed('invalid_timestamp', 'asOf and observedAt must be RFC3339 timestamps.');
  }
  if (observedAt > asOf) {
    return unconfirmed('invalid_timestamp', 'observedAt is after asOf.');
  }
  if (asOf - observedAt > BigInt(COGNITIVE_LOAD_THRESHOLDS.freshnessMaxHours) * NANOS_PER_HOUR) {
    return unconfirmed('stale', `Source is older than ${COGNITIVE_LOAD_THRESHOLDS.freshnessMaxHours}h.`);
  }

  if (granularity === 'person') {
    return evaluatePersonLoad(raw, subjectId, unconfirmed);
  }
  return evaluateAggregateLoad(raw, subjectId, granularity, unconfirmed);
}

function evaluatePersonLoad(
  raw: Record<string, unknown>,
  subjectId: string,
  unconfirmed: (reason: CognitiveLoadUnconfirmedReason, detail: string) => CognitiveLoadEvaluation
): CognitiveLoadEvaluation {
  const t = COGNITIVE_LOAD_THRESHOLDS.person;
  const metrics = {
    activeDays7d: readMetric(raw.activeDays7d, 0, 7),
    needsYouPerDay: readMetric(raw.needsYouPerDay, 0),
    fragmentationHours: readMetric(raw.fragmentationHours, 0, 24),
    nighttimeRatio: readMetric(raw.nighttimeRatio, 0, 1),
    decisionQueueDepth: readMetric(raw.decisionQueueDepth, 0)
  };
  for (const [name, metric] of Object.entries(metrics)) {
    if (metric.kind === 'missing') return unconfirmed('missing_metric', `${name} is missing.`);
    if (metric.kind === 'invalid') return unconfirmed('invalid_metric', `${name} is not a finite value in range.`);
  }
  const value = (name: keyof typeof metrics): number => (metrics[name] as { kind: 'ok'; value: number }).value;
  if (value('activeDays7d') < t.minActiveDays7d) {
    return unconfirmed('insufficient_activity', `Active days in the last 7d is below ${t.minActiveDays7d}.`);
  }

  const overloadedRules: string[] = [];
  if (value('needsYouPerDay') >= t.overloaded.needsYouPerDay) overloadedRules.push('needs_you_per_day>=40');
  if (value('fragmentationHours') >= t.overloaded.fragmentationHours) overloadedRules.push('fragmentation_hours>=10');
  if (value('nighttimeRatio') >= t.overloaded.nighttimeRatio) overloadedRules.push('nighttime_ratio>=0.25');

  const strainedRules: string[] = [];
  if (value('needsYouPerDay') >= t.strained.needsYouPerDay) strainedRules.push('needs_you_per_day>=20');
  if (value('fragmentationHours') >= t.strained.fragmentationHours) strainedRules.push('fragmentation_hours>=6');
  if (value('nighttimeRatio') >= t.strained.nighttimeRatio) strainedRules.push('nighttime_ratio>=0.10');
  if (value('decisionQueueDepth') >= t.strained.decisionQueueDepth) strainedRules.push('decision_queue_depth>=10');

  const state: CognitiveLoadState = overloadedRules.length > 0
    ? 'overloaded'
    : strainedRules.length > 0 ? 'strained' : 'healthy';
  const triggered = state === 'overloaded' ? overloadedRules : state === 'strained' ? strainedRules : ['all_below_thresholds'];

  const advisories: CognitiveLoadAdvisory[] = [];
  const prompt = readMetric(raw.promptCharsMedian, 0);
  if (prompt.kind === 'ok' && prompt.value > t.advisory.promptCharsMedianAbove) {
    advisories.push({
      code: 'PROMPT_CHARS_MEDIAN_HIGH',
      value: prompt.value,
      threshold: t.advisory.promptCharsMedianAbove,
      coOccursWithOverload: state === 'overloaded'
    });
  }
  const pingpong = readMetric(raw.pingpongRate, 0, 1);
  if (pingpong.kind === 'ok' && pingpong.value >= t.advisory.pingpongRateAtLeast) {
    advisories.push({
      code: 'PINGPONG_RATE_HIGH',
      value: pingpong.value,
      threshold: t.advisory.pingpongRateAtLeast,
      coOccursWithOverload: state === 'overloaded'
    });
  }
  return cognitiveResult(subjectId, 'person', state, null, null, triggered, null, advisories);
}

function evaluateAggregateLoad(
  raw: Record<string, unknown>,
  subjectId: string,
  granularity: 'project' | 'domain',
  unconfirmed: (reason: CognitiveLoadUnconfirmedReason, detail: string) => CognitiveLoadEvaluation
): CognitiveLoadEvaluation {
  const needsYou = readMetric(raw.needsYou, 0);
  const doneItems = readMetric(raw.doneItems, 0);
  if (needsYou.kind === 'missing' || doneItems.kind === 'missing') {
    return unconfirmed('missing_metric', 'needsYou and doneItems are required.');
  }
  if (needsYou.kind === 'invalid' || doneItems.kind === 'invalid') {
    return unconfirmed('invalid_metric', 'needsYou and doneItems must be finite non-negative values.');
  }
  if (needsYou.value + doneItems.value === 0) {
    return unconfirmed('no_activity', 'needs_you + done_items == 0.');
  }
  const t = COGNITIVE_LOAD_THRESHOLDS.aggregate;
  if (doneItems.value === 0) {
    return cognitiveResult(subjectId, granularity, 'overloaded', null, null, ['done_items==0&&needs_you>0'], null, []);
  }
  const ratio = needsYou.value / doneItems.value;
  const state: CognitiveLoadState = ratio >= t.overloadedRatioAtLeast
    ? 'overloaded'
    : ratio >= t.strainedRatioAtLeast ? 'strained' : 'healthy';
  const rule = state === 'overloaded' ? 'r>=1.0' : state === 'strained' ? '0.3<=r<1.0' : 'r<0.3';
  return cognitiveResult(subjectId, granularity, state, null, null, [rule], ratio, []);
}

function cognitiveResult(
  subjectId: string | null,
  granularity: CognitiveLoadEvaluation['granularity'],
  state: CognitiveLoadState,
  reason: CognitiveLoadUnconfirmedReason | null,
  detail: string | null,
  triggeredRules: readonly string[],
  ratio: number | null,
  advisories: readonly CognitiveLoadAdvisory[]
): CognitiveLoadEvaluation {
  return deepFreeze({
    contractVersion: WORLD_MODEL_RESOURCE_CONTRACT_VERSION,
    variableId: 'var.resource.human.cognitive_load_state',
    subjectId,
    granularity,
    state,
    reason,
    detail,
    triggeredRules: [...triggeredRules],
    ratio,
    advisories: [...advisories],
    epistemicState: 'hypothesis'
  });
}

// ---------------------------------------------------------------------------
// §3.2.2 evaluateAiWasteRatio
// ---------------------------------------------------------------------------

export const AI_WASTE_MIN_ATTRIBUTION_RATIO = 0.95 as const;

export interface AiWasteRatioInput {
  subjectId: string;
  /** tau_total: all tokens attributed to the subject in the window. */
  tauTotal: number | null | undefined;
  /** tau_low_output_no_outcome: sessions with output < 300 tok and no PR / commit / Done update. */
  tauLowOutputNoOutcome: number | null | undefined;
  /**
   * tau_idle_or_dup_verify_run: idle runs + same-HEAD duplicate verification.
   * `null` / `undefined` means the source is not connected yet (status `partial`).
   */
  tauIdleOrDupVerifyRun?: number | null;
  /** Provider attribution ratio, 0..1. Below 0.95 is unconfirmed. */
  attributionRatio: number | null | undefined;
  /** Whether the exit log (PR / commit / Done) is connected for this subject. */
  exitLogConnected: boolean;
}

export type AiWasteRatioStatus = 'complete' | 'partial' | 'unconfirmed';

export type AiWasteUnconfirmedReason =
  | 'invalid_input'
  | 'subject_not_allowed'
  | 'tau_total_missing'
  | 'tau_total_non_positive'
  | 'attribution_missing'
  | 'attribution_below_threshold'
  | 'exit_log_not_connected'
  | 'numerator_missing'
  | 'numerator_negative'
  | 'numerator_exceeds_denominator';

export type AiWasteRatioEvaluation =
  | {
    contractVersion: typeof WORLD_MODEL_RESOURCE_CONTRACT_VERSION;
    variableId: 'var.resource.ai.waste_ratio';
    subjectId: string | null;
    status: 'unconfirmed';
    value: null;
    reason: AiWasteUnconfirmedReason;
    lowerBound: true;
    epistemicState: 'hypothesis';
  }
  | {
    contractVersion: typeof WORLD_MODEL_RESOURCE_CONTRACT_VERSION;
    variableId: 'var.resource.ai.waste_ratio';
    subjectId: string;
    status: 'partial';
    value: number;
    reason: 'idle_or_dup_verify_not_connected';
    lowerBound: true;
    epistemicState: 'hypothesis';
  }
  | {
    contractVersion: typeof WORLD_MODEL_RESOURCE_CONTRACT_VERSION;
    variableId: 'var.resource.ai.waste_ratio';
    subjectId: string;
    status: 'complete';
    value: number;
    reason: null;
    lowerBound: true;
    epistemicState: 'hypothesis';
  };

export function evaluateAiWasteRatio(input: AiWasteRatioInput): AiWasteRatioEvaluation {
  const subjectId = isRecord(input) && typeof input.subjectId === 'string' && input.subjectId.length > 0
    ? input.subjectId
    : null;
  const unconfirmed = (reason: AiWasteUnconfirmedReason): AiWasteRatioEvaluation => deepFreeze({
    contractVersion: WORLD_MODEL_RESOURCE_CONTRACT_VERSION,
    variableId: 'var.resource.ai.waste_ratio',
    subjectId,
    status: 'unconfirmed',
    value: null,
    reason,
    lowerBound: true,
    epistemicState: 'hypothesis'
  });
  if (!isRecord(input) || subjectId === null) return unconfirmed('invalid_input');
  if (!isSubjectAllowedForResourceVariable('var.resource.ai.waste_ratio', subjectId)) {
    return unconfirmed('subject_not_allowed');
  }

  if (input.tauTotal === null || input.tauTotal === undefined) return unconfirmed('tau_total_missing');
  if (!isFiniteNumber(input.tauTotal) || input.tauTotal <= 0) return unconfirmed('tau_total_non_positive');

  if (input.attributionRatio === null || input.attributionRatio === undefined) return unconfirmed('attribution_missing');
  if (!isFiniteNumber(input.attributionRatio) || input.attributionRatio < 0 || input.attributionRatio > 1) {
    return unconfirmed('attribution_missing');
  }
  if (input.attributionRatio < AI_WASTE_MIN_ATTRIBUTION_RATIO) return unconfirmed('attribution_below_threshold');

  if (input.exitLogConnected !== true) return unconfirmed('exit_log_not_connected');

  if (input.tauLowOutputNoOutcome === null || input.tauLowOutputNoOutcome === undefined) {
    return unconfirmed('numerator_missing');
  }
  if (!isFiniteNumber(input.tauLowOutputNoOutcome) || input.tauLowOutputNoOutcome < 0) {
    return unconfirmed('numerator_negative');
  }

  const idleConnected = input.tauIdleOrDupVerifyRun !== null && input.tauIdleOrDupVerifyRun !== undefined;
  if (idleConnected && (!isFiniteNumber(input.tauIdleOrDupVerifyRun) || (input.tauIdleOrDupVerifyRun as number) < 0)) {
    return unconfirmed('numerator_negative');
  }
  const numerator = input.tauLowOutputNoOutcome + (idleConnected ? (input.tauIdleOrDupVerifyRun as number) : 0);
  if (numerator > input.tauTotal) return unconfirmed('numerator_exceeds_denominator');

  const value = numerator / input.tauTotal;
  if (!idleConnected) {
    return deepFreeze({
      contractVersion: WORLD_MODEL_RESOURCE_CONTRACT_VERSION,
      variableId: 'var.resource.ai.waste_ratio',
      subjectId,
      status: 'partial',
      value,
      reason: 'idle_or_dup_verify_not_connected',
      lowerBound: true,
      epistemicState: 'hypothesis'
    });
  }
  return deepFreeze({
    contractVersion: WORLD_MODEL_RESOURCE_CONTRACT_VERSION,
    variableId: 'var.resource.ai.waste_ratio',
    subjectId,
    status: 'complete',
    value,
    reason: null,
    lowerBound: true,
    epistemicState: 'hypothesis'
  });
}

// ---------------------------------------------------------------------------
// World view projection (world-resource-load.v1)
// ---------------------------------------------------------------------------

export type WorldBusinessResourcesStatus = 'complete' | 'partial' | 'failed' | 'not_connected';

export interface WorldHumanCognitiveResources {
  state: CognitiveLoadState;
  decision_queue_depth?: number | null;
  override_ratio?: number | null;
  fragmentation_hours?: number | null;
  interruption_rate?: number | null;
  share_planned?: number | null;
  share_actual?: number | null;
}

export interface WorldAiTokenResources {
  state: CognitiveLoadState;
  token_consumed?: number | null;
  shadow_compute_usd?: number | null;
  lane_utilization_ratio?: number | null;
  waste_ratio?: number | null;
  input_output_ratio?: number | null;
  share_planned?: number | null;
  share_actual?: number | null;
}

export interface WorldBusinessResources {
  contract: typeof WORLD_RESOURCE_LOAD_CONTRACT_VERSION;
  status: WorldBusinessResourcesStatus;
  human_cognitive: WorldHumanCognitiveResources | null;
  ai_token: WorldAiTokenResources | null;
  /** Paths of values that were rejected and normalized to `null` / `unconfirmed`. */
  issues: readonly string[];
}

type FieldRange = readonly [number, number];
const RATIO: FieldRange = [0, 1];
const NON_NEG: FieldRange = [0, Number.POSITIVE_INFINITY];

const HUMAN_FIELDS: Readonly<Record<Exclude<keyof WorldHumanCognitiveResources, 'state'>, FieldRange>> = {
  decision_queue_depth: NON_NEG,
  override_ratio: RATIO,
  fragmentation_hours: [0, 24],
  interruption_rate: NON_NEG,
  share_planned: RATIO,
  share_actual: RATIO
};

const AI_FIELDS: Readonly<Record<Exclude<keyof WorldAiTokenResources, 'state'>, FieldRange>> = {
  token_consumed: NON_NEG,
  shadow_compute_usd: NON_NEG,
  lane_utilization_ratio: RATIO,
  waste_ratio: RATIO,
  input_output_ratio: NON_NEG,
  share_planned: RATIO,
  share_actual: RATIO
};

/**
 * Validate a host-supplied `businessResources(business)` payload.
 * Missing / unconnected / NaN / wrong-typed values become `null` (or state
 * `unconfirmed`); they never become `0`. The status can only be downgraded
 * from what the host claims, never upgraded.
 */
export function normalizeWorldBusinessResources(raw: unknown): WorldBusinessResources {
  const issues: string[] = [];
  const result = (
    status: WorldBusinessResourcesStatus,
    human: WorldHumanCognitiveResources | null,
    ai: WorldAiTokenResources | null
  ): WorldBusinessResources => deepFreeze({
    contract: WORLD_RESOURCE_LOAD_CONTRACT_VERSION,
    status,
    human_cognitive: human,
    ai_token: ai,
    issues: [...issues]
  });

  if (!isRecord(raw)) {
    issues.push(raw === null || raw === undefined ? 'resources:missing' : 'resources:invalid_type');
    return result(raw === null || raw === undefined ? 'not_connected' : 'failed', null, null);
  }
  if (raw.contract !== undefined && raw.contract !== WORLD_RESOURCE_LOAD_CONTRACT_VERSION) {
    issues.push('contract:unsupported');
    return result('failed', null, null);
  }
  const claimed = raw.status;
  if (claimed === 'failed' || claimed === 'not_connected') {
    return result(claimed, null, null);
  }
  if (claimed !== undefined && claimed !== 'complete' && claimed !== 'partial') {
    issues.push('status:invalid');
  }

  const human = normalizeBlock(raw.human_cognitive, 'human_cognitive', HUMAN_FIELDS, issues) as WorldHumanCognitiveResources | null;
  const ai = normalizeBlock(raw.ai_token, 'ai_token', AI_FIELDS, issues) as WorldAiTokenResources | null;

  if (human === null && ai === null) {
    return result(issues.some((issue) => issue.endsWith(':invalid_type')) ? 'failed' : 'not_connected', null, null);
  }
  const blocks = [human, ai];
  const incomplete = issues.length > 0
    || claimed === 'partial'
    || blocks.some((block) => block === null
      || block.state === 'unconfirmed'
      || Object.values(block).some((value) => value === null));
  return result(incomplete ? 'partial' : 'complete', human, ai);
}

function normalizeBlock(
  value: unknown,
  path: string,
  fields: Readonly<Record<string, FieldRange>>,
  issues: string[]
): Record<string, unknown> | null {
  if (value === undefined || value === null) {
    issues.push(`${path}:missing`);
    return null;
  }
  if (!isRecord(value)) {
    issues.push(`${path}:invalid_type`);
    return null;
  }
  const state = COGNITIVE_LOAD_STATES.includes(value.state as CognitiveLoadState)
    ? value.state as CognitiveLoadState
    : 'unconfirmed';
  if (state === 'unconfirmed' && value.state !== 'unconfirmed') issues.push(`${path}.state:invalid`);
  const block: Record<string, unknown> = { state };
  for (const [field, [min, max]] of Object.entries(fields)) {
    const metric = readMetric(value[field], min, max);
    if (metric.kind === 'ok') {
      block[field] = metric.value;
    } else {
      block[field] = null;
      if (metric.kind === 'invalid') issues.push(`${path}.${field}:invalid`);
    }
  }
  return block;
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

type MetricRead = { kind: 'ok'; value: number } | { kind: 'missing' } | { kind: 'invalid' };

function readMetric(value: unknown, min: number, max: number = Number.POSITIVE_INFINITY): MetricRead {
  if (value === undefined || value === null) return { kind: 'missing' };
  if (!isFiniteNumber(value) || value < min || value > max) return { kind: 'invalid' };
  return { kind: 'ok', value };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const NANOS_PER_MILLI = 1_000_000n;
const NANOS_PER_HOUR = 3_600_000n * NANOS_PER_MILLI;

/**
 * Parses an RFC3339 timestamp into epoch nanoseconds (bigint) so that sub-millisecond
 * ordering is preserved. Calendar validity is judged on the as-written (pre-offset)
 * fields; non-existent dates such as 2026-02-30 or T24:00:00 are rejected instead of
 * rolling over.
 */
function parseRfc3339(value: string): bigint | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const written = new Date(0);
  // setUTCFullYear avoids Date.UTC's 0-99 -> 1900-1999 year mapping.
  written.setUTCFullYear(year, month - 1, day);
  written.setUTCHours(hour, minute, second, 0);
  if (
    written.getUTCFullYear() !== year ||
    written.getUTCMonth() !== month - 1 ||
    written.getUTCDate() !== day ||
    written.getUTCHours() !== hour ||
    written.getUTCMinutes() !== minute ||
    written.getUTCSeconds() !== second
  ) {
    return undefined;
  }
  let offsetMinutes = 0;
  if (match[8] !== undefined) {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour > 23 || offsetMinute > 59) return undefined;
    offsetMinutes = (match[8] === '-' ? -1 : 1) * (offsetHour * 60 + offsetMinute);
  }
  const wallMillis = written.getTime();
  if (!Number.isFinite(wallMillis)) return undefined;
  const fractionNanos = BigInt((match[7] ?? '').padEnd(9, '0') || '0');
  return (BigInt(wallMillis) - BigInt(offsetMinutes) * 60_000n) * NANOS_PER_MILLI + fractionNanos;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}
