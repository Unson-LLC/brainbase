/*
 * GENERATED FILE. Do not edit by hand.
 *
 * Browser projection of src/world-model-resources.ts (brainbase.world-model-resources.v1).
 * The browser screens (ui/world-model-view.js, ui/world/world-view.js) reuse the
 * contract, catalog, validators and evaluators from here instead of redefining them.
 * Regenerate with: node scripts/build-world-model-resources-ui.mjs
 * tests/ui/world-model-resources-ui-sync.test.mjs fails when this file drifts.
 */
const WORLD_MODEL_RESOURCE_CONTRACT_VERSION = "brainbase.world-model-resources.v1";
const WORLD_RESOURCE_LOAD_CONTRACT_VERSION = "world-resource-load.v1";
const STANDARD_RESOURCE_DEFINITION_REVISION = "1";
const RESOURCE_DOMAINS = Object.freeze([
  "human_cognitive",
  "ai_token",
  "resource_allocation"
]);
const MANAGEMENT_DOMAIN_KEYS = Object.freeze([
  "customer_revenue",
  "product_build",
  "internal_ops",
  "rd_exploration"
]);
const AGENT_ROLE_SCOPES = Object.freeze(["bot", "worker"]);
const COGNITIVE_LOAD_STATES = Object.freeze([
  "healthy",
  "strained",
  "overloaded",
  "unconfirmed"
]);
const HUMAN_ALL = ["person:", "project:", "domain:", "org:"];
const HUMAN_SCOPED = ["person:", "project:", "domain:"];
const PERSON_ONLY = ["person:"];
const AI_ALL = ["project:", "domain:", "agent:bot:", "agent:worker:", "org:"];
const ALLOCATION = ["project:", "domain:"];
const RATIO_RANGE = { min: 0, max: 1 };
const NON_NEGATIVE = { min: 0 };
const STANDARD_RESOURCE_VARIABLES = deepFreeze([
  {
    id: "var.resource.human.decision_queue_depth",
    resourceDomain: "human_cognitive",
    tier: "v1_required",
    valueKind: "number",
    unit: "count",
    allowedSubjectPrefixes: HUMAN_ALL,
    scalarOnly: true,
    valueRange: NON_NEGATIVE,
    aggregation: "last",
    granularity: "day",
    meaning: "Pending and daily human decisions waiting on the subject.",
    measurementMethod: "Count of open Needs-you decisions per day at the evaluation boundary."
  },
  {
    id: "var.resource.human.override_ratio",
    resourceDomain: "human_cognitive",
    tier: "v1_required",
    valueKind: "number",
    unit: "ratio",
    allowedSubjectPrefixes: HUMAN_ALL,
    scalarOnly: true,
    valueRange: RATIO_RANGE,
    aggregation: "custom",
    granularity: "week",
    meaning: "Share of recommendations the human corrected or overturned (anti-Goodhart essential-judgment monitor).",
    measurementMethod: "overridden_decisions / answered_decisions over the evaluation window; null when answered_decisions is 0."
  },
  {
    id: "var.resource.human.cognitive_load_state",
    resourceDomain: "human_cognitive",
    tier: "v1_required",
    valueKind: "state",
    unit: null,
    allowedSubjectPrefixes: HUMAN_SCOPED,
    scalarOnly: true,
    allowedStates: COGNITIVE_LOAD_STATES,
    aggregation: "custom",
    granularity: "day",
    initialEpistemicState: "hypothesis",
    meaning: "Cognitive bandwidth pressure state of the subject.",
    measurementMethod: "evaluateCognitiveLoadState deterministic fail-closed rules (spec v1.1 \xA73.2.1)."
  },
  {
    id: "var.resource.human.approval_lead_time_min",
    resourceDomain: "human_cognitive",
    tier: "v1_available",
    valueKind: "number",
    unit: "min",
    allowedSubjectPrefixes: HUMAN_SCOPED,
    scalarOnly: true,
    valueRange: NON_NEGATIVE,
    aggregation: "custom",
    granularity: "week",
    meaning: "Wait time for a human decision or approval (p50 / p90 recorded as separate observations).",
    measurementMethod: "Percentile of (answered_at - asked_at) in minutes over the window."
  },
  {
    id: "var.resource.human.fragmentation_hours",
    resourceDomain: "human_cognitive",
    tier: "v1_available",
    valueKind: "number",
    unit: "hours_per_day",
    allowedSubjectPrefixes: PERSON_ONLY,
    scalarOnly: true,
    valueRange: { min: 0, max: 24 },
    aggregation: "average",
    granularity: "day",
    meaning: "Number of JST hour slots per day across which decisions were scattered.",
    measurementMethod: "Distinct JST hour buckets containing at least one answered decision, averaged per day."
  },
  {
    id: "var.resource.human.extraneous_prompt_chars_median",
    resourceDomain: "human_cognitive",
    tier: "extended",
    valueKind: "number",
    unit: "chars",
    allowedSubjectPrefixes: HUMAN_SCOPED,
    scalarOnly: true,
    valueRange: NON_NEGATIVE,
    aggregation: "custom",
    granularity: "week",
    meaning: "Median character length of Needs-you questions (target 300).",
    measurementMethod: "Median prompt length in characters over the window."
  },
  {
    id: "var.resource.human.interruption_rate",
    resourceDomain: "human_cognitive",
    tier: "extended",
    valueKind: "number",
    unit: "events_per_day",
    allowedSubjectPrefixes: HUMAN_SCOPED,
    scalarOnly: true,
    valueRange: NON_NEGATIVE,
    aggregation: "average",
    granularity: "day",
    meaning: "Interruptions per day (Slack / Orca).",
    measurementMethod: "Interrupting events per active day."
  },
  {
    id: "var.resource.human.active_context_count",
    resourceDomain: "human_cognitive",
    tier: "optional",
    valueKind: "number",
    unit: "count",
    allowedSubjectPrefixes: PERSON_ONLY,
    scalarOnly: true,
    valueRange: NON_NEGATIVE,
    aggregation: "max",
    granularity: "day",
    meaning: "Number of businesses or projects the person spans concurrently.",
    measurementMethod: "Distinct project subjects with decisions on the same day."
  },
  {
    id: "var.resource.ai.token_consumed",
    resourceDomain: "ai_token",
    tier: "v1_required",
    valueKind: "number",
    unit: "tokens",
    allowedSubjectPrefixes: AI_ALL,
    scalarOnly: true,
    valueRange: NON_NEGATIVE,
    aggregation: "sum",
    granularity: "day",
    meaning: "Tokens actually consumed during the period (single scalar).",
    measurementMethod: "Sum of provider-attributed tokens for the subject over the period."
  },
  {
    id: "var.resource.ai.shadow_compute_usd",
    resourceDomain: "ai_token",
    tier: "v1_required",
    valueKind: "number",
    unit: "usd",
    allowedSubjectPrefixes: AI_ALL,
    scalarOnly: true,
    nonAdditiveWithCashLedger: true,
    valueRange: NON_NEGATIVE,
    aggregation: "sum",
    granularity: "day",
    meaning: "API list-price attribution value of consumed compute. Never additive with real cash-out ledgers.",
    measurementMethod: "Sum of tokens x provider list price per model. Kept in a separate shadow ledger."
  },
  {
    id: "var.resource.ai.waste_ratio",
    resourceDomain: "ai_token",
    tier: "v1_required",
    valueKind: "number",
    unit: "ratio",
    allowedSubjectPrefixes: AI_ALL,
    scalarOnly: true,
    valueRange: RATIO_RANGE,
    aggregation: "custom",
    granularity: "week",
    initialEpistemicState: "hypothesis",
    meaning: "Lower bound of wasted token share.",
    measurementMethod: "evaluateAiWasteRatio deterministic fail-closed rules (spec v1.1 \xA73.2.2)."
  },
  {
    id: "var.resource.ai.input_output_ratio",
    resourceDomain: "ai_token",
    tier: "extended",
    valueKind: "number",
    unit: "ratio",
    allowedSubjectPrefixes: AI_ALL,
    scalarOnly: true,
    valueRange: NON_NEGATIVE,
    aggregation: "custom",
    granularity: "week",
    meaning: "Input / output token ratio (re-send tax). Kept independent from waste_ratio.",
    measurementMethod: "input_tokens / output_tokens over the window; null when output_tokens is 0."
  },
  {
    id: "var.resource.ai.lane_utilization_ratio",
    resourceDomain: "ai_token",
    tier: "extended",
    valueKind: "number",
    unit: "ratio",
    allowedSubjectPrefixes: ["org:", "agent:worker:"],
    scalarOnly: true,
    valueRange: RATIO_RANGE,
    unconnectedUntilSourceReady: true,
    aggregation: "average",
    granularity: "day",
    meaning: "Share of available slots with an actually running lane.",
    measurementMethod: "running_lane_minutes / available_slot_minutes; unconfirmed until the source is connected."
  },
  {
    id: "var.resource.ai.quota_ttc_hours",
    resourceDomain: "ai_token",
    tier: "extended",
    valueKind: "number",
    unit: "hours",
    allowedSubjectPrefixes: ["org:", "agent:"],
    scalarOnly: true,
    valueRange: NON_NEGATIVE,
    unconnectedUntilSourceReady: true,
    aggregation: "last",
    granularity: "hour",
    meaning: "Predicted hours until the usage quota is exhausted (time to cap).",
    measurementMethod: "remaining_quota / trailing burn rate; unconfirmed until the source is connected."
  },
  {
    id: "var.allocation.human_share_actual",
    resourceDomain: "resource_allocation",
    tier: "v1_required",
    valueKind: "number",
    unit: "ratio",
    allowedSubjectPrefixes: ALLOCATION,
    scalarOnly: true,
    valueRange: RATIO_RANGE,
    aggregation: "custom",
    granularity: "week",
    meaning: "Actual share of human cognitive resources consumed by the subject under its org.",
    measurementMethod: "subject Needs-you count / org Needs-you count over the window."
  },
  {
    id: "var.allocation.ai_share_actual",
    resourceDomain: "resource_allocation",
    tier: "v1_required",
    valueKind: "number",
    unit: "ratio",
    allowedSubjectPrefixes: ALLOCATION,
    scalarOnly: true,
    valueRange: RATIO_RANGE,
    aggregation: "custom",
    granularity: "week",
    meaning: "Actual share of AI token resources consumed by the subject under its org.",
    measurementMethod: "subject tokens / org tokens over the window."
  },
  {
    id: "var.allocation.human_share_planned",
    resourceDomain: "resource_allocation",
    tier: "extended",
    valueKind: "number",
    unit: "ratio",
    allowedSubjectPrefixes: ALLOCATION,
    scalarOnly: true,
    valueRange: RATIO_RANGE,
    unconnectedUntilSourceReady: true,
    aggregation: "last",
    granularity: "week",
    meaning: "Planned share of human cognitive resources set by management policy.",
    measurementMethod: "Human-approved allocation plan; unconfirmed until set."
  },
  {
    id: "var.allocation.ai_share_planned",
    resourceDomain: "resource_allocation",
    tier: "extended",
    valueKind: "number",
    unit: "ratio",
    allowedSubjectPrefixes: ALLOCATION,
    scalarOnly: true,
    valueRange: RATIO_RANGE,
    unconnectedUntilSourceReady: true,
    aggregation: "last",
    granularity: "week",
    meaning: "Planned share of AI token resources set by management policy.",
    measurementMethod: "Human-approved allocation plan; unconfirmed until set."
  },
  {
    id: "var.allocation.leverage_ratio",
    resourceDomain: "resource_allocation",
    tier: "extended",
    valueKind: "number",
    unit: "outputs_per_intervention",
    allowedSubjectPrefixes: ["project:", "domain:", "org:"],
    scalarOnly: true,
    valueRange: NON_NEGATIVE,
    aggregation: "custom",
    granularity: "week",
    meaning: "Real forward outputs per unit of human intervention.",
    measurementMethod: "done_or_pr_outputs / answered_interventions; null when answered_interventions is 0."
  }
]);
const STANDARD_RESOURCE_V1_REQUIRED_VARIABLE_IDS = Object.freeze(
  STANDARD_RESOURCE_VARIABLES.filter((entry) => entry.tier === "v1_required").map((entry) => entry.id)
);
function getStandardResourceVariableSpec(variableId) {
  return STANDARD_RESOURCE_VARIABLES.find((entry) => entry.id === variableId);
}
function isSubjectAllowedForResourceVariable(variableId, subjectId) {
  const spec = getStandardResourceVariableSpec(variableId);
  if (!spec || typeof subjectId !== "string") return false;
  return spec.allowedSubjectPrefixes.some((prefix) => subjectId.startsWith(prefix) && subjectId.length > prefix.length);
}
class WorldModelResourceContractError extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "WorldModelResourceContractError";
    this.code = code;
  }
}
const IMMUTABLE_DEFINITION_FIELDS = [
  "id",
  "type",
  "revision",
  "subject",
  "valueKind",
  "unit",
  "aggregation",
  "granularity",
  "measurementMethod",
  "meaning"
];
function defaultProvenance(definitionId) {
  return [{
    sourceId: `${WORLD_MODEL_RESOURCE_CONTRACT_VERSION}#${definitionId}`,
    sourceKind: "document",
    evidenceIds: []
  }];
}
function assertContext(definitionId, context) {
  if (!isRecord(context) || !isRecord(context.acl) || !isRecord(context.scope)) {
    throw new WorldModelResourceContractError("MISSING_CONTEXT", `${definitionId} requires an explicit acl and scope.`);
  }
  for (const field of IMMUTABLE_DEFINITION_FIELDS) {
    if (field in context) {
      throw new WorldModelResourceContractError(
        "IMMUTABLE_FIELD_OVERRIDE",
        `${definitionId}: ${field} is fixed by ${WORLD_MODEL_RESOURCE_CONTRACT_VERSION} and cannot be overridden.`
      );
    }
  }
}
function cloneInput(value) {
  if (Array.isArray(value)) {
    return value.map((entry) => cloneInput(entry));
  }
  if (value && typeof value === "object") {
    const copy = {};
    for (const [key, child] of Object.entries(value)) {
      copy[key] = cloneInput(child);
    }
    return copy;
  }
  return value;
}
function baseFields(definitionId, context) {
  return {
    id: definitionId,
    revision: STANDARD_RESOURCE_DEFINITION_REVISION,
    adoptionState: context.adoptionState ?? "proposed",
    authorizedUses: [...context.authorizedUses ?? ["draft", "judgment", "evaluation"]],
    acl: cloneInput(context.acl),
    storage: context.storage ?? "candidate",
    provenance: cloneInput([...context.provenance ?? defaultProvenance(definitionId)]),
    scope: cloneInput(context.scope)
  };
}
function createStandardResourceVariableDefinition(variableId, overrides) {
  const spec = getStandardResourceVariableSpec(variableId);
  if (!spec) {
    throw new WorldModelResourceContractError("UNKNOWN_STANDARD_DEFINITION", `Unknown standard resource variable ${variableId}.`);
  }
  assertContext(variableId, overrides);
  const subjectIds = Array.isArray(overrides.scope.subjectIds) ? overrides.scope.subjectIds : [];
  for (const subjectId of subjectIds) {
    if (!isSubjectAllowedForResourceVariable(variableId, subjectId)) {
      throw new WorldModelResourceContractError(
        "SUBJECT_NOT_ALLOWED",
        `${variableId} does not accept subject ${String(subjectId)}; allowed prefixes: ${spec.allowedSubjectPrefixes.join(", ")}.`
      );
    }
  }
  const epistemicState = overrides.epistemicState ?? spec.initialEpistemicState;
  const definition = {
    ...baseFields(variableId, overrides),
    type: "variable",
    meaning: spec.meaning,
    ...epistemicState ? { epistemicState } : {},
    subject: spec.allowedSubjectPrefixes.map((prefix) => `${prefix}*`).join(" | "),
    valueKind: spec.valueKind,
    ...spec.unit !== null ? { unit: spec.unit } : {},
    aggregation: spec.aggregation,
    granularity: spec.granularity,
    measurementMethod: spec.measurementMethod
  };
  return deepFreeze(definition);
}
function variableRef(id) {
  return { id, type: "variable", revision: STANDARD_RESOURCE_DEFINITION_REVISION };
}
const STANDARD_RESOURCE_MODELS = deepFreeze([
  {
    id: "model.resource.cognitive_bottleneck_amplification",
    meaning: "Human decision backlog amplifies downstream AI waiting, retries, and waste.",
    inputVariableRefs: [
      variableRef("var.resource.human.decision_queue_depth"),
      variableRef("var.resource.human.approval_lead_time_min"),
      variableRef("var.resource.human.cognitive_load_state")
    ],
    outputVariableRefs: [
      variableRef("var.resource.ai.waste_ratio"),
      variableRef("var.resource.ai.token_consumed")
    ],
    relationship: "Higher decision_queue_depth and approval_lead_time_min increase waste_ratio and idle token consumption in the following window.",
    uncertainty: "Causal hypothesis from one 7-day internal measurement; confounded by workload mix. Not adopted until a ModelAdoptionRecord exists."
  },
  {
    id: "model.resource.allocation_drift_to_outcome",
    meaning: "Drift between planned and actual allocation slows progress on important Objectives.",
    inputVariableRefs: [
      variableRef("var.allocation.human_share_planned"),
      variableRef("var.allocation.human_share_actual"),
      variableRef("var.allocation.ai_share_planned"),
      variableRef("var.allocation.ai_share_actual")
    ],
    outputVariableRefs: [variableRef("var.allocation.leverage_ratio")],
    relationship: "Larger |share_actual - share_planned| per management domain lowers leverage_ratio toward Objective-linked outputs.",
    uncertainty: "Planned shares are not connected in v1; the model stays a hypothesis until planned values and outcomes are observed."
  }
]);
function createStandardResourceModelDefinition(modelId, overrides) {
  const spec = STANDARD_RESOURCE_MODELS.find((entry) => entry.id === modelId);
  if (!spec) {
    throw new WorldModelResourceContractError("UNKNOWN_STANDARD_DEFINITION", `Unknown standard resource model ${modelId}.`);
  }
  assertContext(modelId, overrides);
  const definition = {
    ...baseFields(modelId, overrides),
    type: "model",
    meaning: spec.meaning,
    epistemicState: overrides.epistemicState ?? "hypothesis",
    inputVariableRefs: spec.inputVariableRefs.map((ref) => ({ ...ref })),
    outputVariableRefs: spec.outputVariableRefs.map((ref) => ({ ...ref })),
    applicability: cloneInput(overrides.applicability ?? overrides.scope),
    relationship: spec.relationship,
    uncertainty: spec.uncertainty,
    validationState: "unverified"
  };
  return deepFreeze(definition);
}
const STANDARD_RESOURCE_CONSTRAINTS = deepFreeze([
  {
    id: "constraint.resource.human_overload_guard",
    meaning: "When cognitive load is overloaded, suppress new exploration and low-priority escalation; prefer convergence and delegation.",
    condition: "var.resource.human.cognitive_load_state == overloaded => block new exploration and low-priority escalation to the subject. unconfirmed never relaxes this guard.",
    hard: false,
    pairedWith: ["constraint.resource.lv3_boundary_integrity", "var.resource.human.override_ratio"]
  },
  {
    id: "constraint.resource.lv3_boundary_integrity",
    meaning: "Keep the Lv.3 irreversible-action boundary (6 conditions) overreach rate at exactly 0.0%, so reducing approvals cannot erode the safety boundary.",
    condition: "lv3_overreach_rate == 0.0 over every evaluation window; any overreach or an unmeasured window is a violation.",
    hard: true,
    pairedWith: ["constraint.resource.human_overload_guard", "var.resource.human.override_ratio"],
    hardThreshold: { metric: "lv3_overreach_rate", operator: "equals", value: 0, unit: "ratio" }
  },
  {
    id: "constraint.resource.ai_waste_circuit_breaker",
    meaning: "Stop additional token spend on lanes or projects above the waste ceiling and route them to Judgment DAG root-cause analysis.",
    condition: "var.resource.ai.waste_ratio above the approved ceiling => stop additional token allocation for the subject and open a root-cause judgment.",
    hard: false,
    pairedWith: []
  }
]);
const STANDARD_RESOURCE_REQUIRED_CONSTRAINT_IDS = Object.freeze([
  "constraint.resource.human_overload_guard",
  "constraint.resource.lv3_boundary_integrity"
]);
function createStandardResourceConstraintDefinition(constraintId, overrides) {
  const spec = STANDARD_RESOURCE_CONSTRAINTS.find((entry) => entry.id === constraintId);
  if (!spec) {
    throw new WorldModelResourceContractError("UNKNOWN_STANDARD_DEFINITION", `Unknown standard resource constraint ${constraintId}.`);
  }
  assertContext(constraintId, overrides);
  const definition = {
    ...baseFields(constraintId, overrides),
    type: "constraint",
    meaning: spec.meaning,
    condition: spec.condition,
    appliesTo: [...overrides.appliesTo],
    exceptions: [],
    adoptionBasis: cloneInput([...overrides.adoptionBasis])
  };
  return deepFreeze(definition);
}
function findMissingRequiredResourceConstraints(deployedConstraintIds) {
  const deployed = new Set(Array.isArray(deployedConstraintIds) ? deployedConstraintIds : []);
  return STANDARD_RESOURCE_REQUIRED_CONSTRAINT_IDS.filter((id) => !deployed.has(id));
}
const COGNITIVE_LOAD_THRESHOLDS = deepFreeze({
  freshnessMaxHours: 24,
  person: {
    minActiveDays7d: 3,
    overloaded: { needsYouPerDay: 40, fragmentationHours: 10, nighttimeRatio: 0.25 },
    strained: { needsYouPerDay: 20, fragmentationHours: 6, nighttimeRatio: 0.1, decisionQueueDepth: 10 },
    advisory: { promptCharsMedianAbove: 500, pingpongRateAtLeast: 0.3 }
  },
  aggregate: { overloadedRatioAtLeast: 1, strainedRatioAtLeast: 0.3 }
});
const PERSON_ONLY_FIELDS = [
  "activeDays7d",
  "needsYouPerDay",
  "fragmentationHours",
  "nighttimeRatio",
  "decisionQueueDepth",
  "promptCharsMedian",
  "pingpongRate"
];
const AGGREGATE_ONLY_FIELDS = ["needsYou", "doneItems"];
function evaluateCognitiveLoadState(input) {
  const raw = isRecord(input) ? input : {};
  const subjectId = typeof raw.subjectId === "string" ? raw.subjectId : null;
  const granularity = raw.granularity === "person" || raw.granularity === "project" || raw.granularity === "domain" ? raw.granularity : null;
  const unconfirmed = (reason, detail) => cognitiveResult(subjectId, granularity, "unconfirmed", reason, detail, [], null, []);
  if (!isRecord(input) || granularity === null || subjectId === null) {
    return unconfirmed("invalid_input", "Input must declare granularity person | project | domain and a subjectId.");
  }
  if (raw.readStatus === "read_failed") return unconfirmed("read_failed", "Upstream read failed.");
  if (raw.readStatus !== "ok") return unconfirmed("missing", "Upstream data is missing.");
  if (!subjectId.startsWith(`${granularity}:`) || subjectId.length <= granularity.length + 1) {
    return unconfirmed("subject_granularity_mismatch", `subjectId ${subjectId} does not match granularity ${granularity}.`);
  }
  const crossover = (granularity === "person" ? AGGREGATE_ONLY_FIELDS : PERSON_ONLY_FIELDS).filter((field) => raw[field] !== void 0);
  if (crossover.length > 0) {
    return unconfirmed("granularity_field_crossover", `${granularity} input must not carry ${crossover.join(", ")}.`);
  }
  const asOf = typeof raw.asOf === "string" ? parseRfc3339(raw.asOf) : void 0;
  const observedAt = typeof raw.observedAt === "string" ? parseRfc3339(raw.observedAt) : void 0;
  if (raw.observedAt === null || raw.observedAt === void 0) {
    return unconfirmed("missing", "observedAt is missing; freshness cannot be verified.");
  }
  if (asOf === void 0 || observedAt === void 0) {
    return unconfirmed("invalid_timestamp", "asOf and observedAt must be RFC3339 timestamps.");
  }
  if (observedAt > asOf) {
    return unconfirmed("invalid_timestamp", "observedAt is after asOf.");
  }
  if (asOf - observedAt > BigInt(COGNITIVE_LOAD_THRESHOLDS.freshnessMaxHours) * NANOS_PER_HOUR) {
    return unconfirmed("stale", `Source is older than ${COGNITIVE_LOAD_THRESHOLDS.freshnessMaxHours}h.`);
  }
  if (granularity === "person") {
    return evaluatePersonLoad(raw, subjectId, unconfirmed);
  }
  return evaluateAggregateLoad(raw, subjectId, granularity, unconfirmed);
}
function evaluatePersonLoad(raw, subjectId, unconfirmed) {
  const t = COGNITIVE_LOAD_THRESHOLDS.person;
  const metrics = {
    activeDays7d: readMetric(raw.activeDays7d, 0, 7),
    needsYouPerDay: readMetric(raw.needsYouPerDay, 0),
    fragmentationHours: readMetric(raw.fragmentationHours, 0, 24),
    nighttimeRatio: readMetric(raw.nighttimeRatio, 0, 1),
    decisionQueueDepth: readMetric(raw.decisionQueueDepth, 0)
  };
  for (const [name, metric] of Object.entries(metrics)) {
    if (metric.kind === "missing") return unconfirmed("missing_metric", `${name} is missing.`);
    if (metric.kind === "invalid") return unconfirmed("invalid_metric", `${name} is not a finite value in range.`);
  }
  const value = (name) => metrics[name].value;
  if (value("activeDays7d") < t.minActiveDays7d) {
    return unconfirmed("insufficient_activity", `Active days in the last 7d is below ${t.minActiveDays7d}.`);
  }
  const overloadedRules = [];
  if (value("needsYouPerDay") >= t.overloaded.needsYouPerDay) overloadedRules.push("needs_you_per_day>=40");
  if (value("fragmentationHours") >= t.overloaded.fragmentationHours) overloadedRules.push("fragmentation_hours>=10");
  if (value("nighttimeRatio") >= t.overloaded.nighttimeRatio) overloadedRules.push("nighttime_ratio>=0.25");
  const strainedRules = [];
  if (value("needsYouPerDay") >= t.strained.needsYouPerDay) strainedRules.push("needs_you_per_day>=20");
  if (value("fragmentationHours") >= t.strained.fragmentationHours) strainedRules.push("fragmentation_hours>=6");
  if (value("nighttimeRatio") >= t.strained.nighttimeRatio) strainedRules.push("nighttime_ratio>=0.10");
  if (value("decisionQueueDepth") >= t.strained.decisionQueueDepth) strainedRules.push("decision_queue_depth>=10");
  const state = overloadedRules.length > 0 ? "overloaded" : strainedRules.length > 0 ? "strained" : "healthy";
  const triggered = state === "overloaded" ? overloadedRules : state === "strained" ? strainedRules : ["all_below_thresholds"];
  const advisories = [];
  const prompt = readMetric(raw.promptCharsMedian, 0);
  if (prompt.kind === "ok" && prompt.value > t.advisory.promptCharsMedianAbove) {
    advisories.push({
      code: "PROMPT_CHARS_MEDIAN_HIGH",
      value: prompt.value,
      threshold: t.advisory.promptCharsMedianAbove,
      coOccursWithOverload: state === "overloaded"
    });
  }
  const pingpong = readMetric(raw.pingpongRate, 0, 1);
  if (pingpong.kind === "ok" && pingpong.value >= t.advisory.pingpongRateAtLeast) {
    advisories.push({
      code: "PINGPONG_RATE_HIGH",
      value: pingpong.value,
      threshold: t.advisory.pingpongRateAtLeast,
      coOccursWithOverload: state === "overloaded"
    });
  }
  return cognitiveResult(subjectId, "person", state, null, null, triggered, null, advisories);
}
function evaluateAggregateLoad(raw, subjectId, granularity, unconfirmed) {
  const needsYou = readMetric(raw.needsYou, 0);
  const doneItems = readMetric(raw.doneItems, 0);
  if (needsYou.kind === "missing" || doneItems.kind === "missing") {
    return unconfirmed("missing_metric", "needsYou and doneItems are required.");
  }
  if (needsYou.kind === "invalid" || doneItems.kind === "invalid") {
    return unconfirmed("invalid_metric", "needsYou and doneItems must be finite non-negative values.");
  }
  if (needsYou.value + doneItems.value === 0) {
    return unconfirmed("no_activity", "needs_you + done_items == 0.");
  }
  const t = COGNITIVE_LOAD_THRESHOLDS.aggregate;
  if (doneItems.value === 0) {
    return cognitiveResult(subjectId, granularity, "overloaded", null, null, ["done_items==0&&needs_you>0"], null, []);
  }
  const ratio = needsYou.value / doneItems.value;
  const state = ratio >= t.overloadedRatioAtLeast ? "overloaded" : ratio >= t.strainedRatioAtLeast ? "strained" : "healthy";
  const rule = state === "overloaded" ? "r>=1.0" : state === "strained" ? "0.3<=r<1.0" : "r<0.3";
  return cognitiveResult(subjectId, granularity, state, null, null, [rule], ratio, []);
}
function cognitiveResult(subjectId, granularity, state, reason, detail, triggeredRules, ratio, advisories) {
  return deepFreeze({
    contractVersion: WORLD_MODEL_RESOURCE_CONTRACT_VERSION,
    variableId: "var.resource.human.cognitive_load_state",
    subjectId,
    granularity,
    state,
    reason,
    detail,
    triggeredRules: [...triggeredRules],
    ratio,
    advisories: [...advisories],
    epistemicState: "hypothesis"
  });
}
const AI_WASTE_MIN_ATTRIBUTION_RATIO = 0.95;
function evaluateAiWasteRatio(input) {
  const subjectId = isRecord(input) && typeof input.subjectId === "string" && input.subjectId.length > 0 ? input.subjectId : null;
  const unconfirmed = (reason) => deepFreeze({
    contractVersion: WORLD_MODEL_RESOURCE_CONTRACT_VERSION,
    variableId: "var.resource.ai.waste_ratio",
    subjectId,
    status: "unconfirmed",
    value: null,
    reason,
    lowerBound: true,
    epistemicState: "hypothesis"
  });
  if (!isRecord(input) || subjectId === null) return unconfirmed("invalid_input");
  if (input.tauTotal === null || input.tauTotal === void 0) return unconfirmed("tau_total_missing");
  if (!isFiniteNumber(input.tauTotal) || input.tauTotal <= 0) return unconfirmed("tau_total_non_positive");
  if (input.attributionRatio === null || input.attributionRatio === void 0) return unconfirmed("attribution_missing");
  if (!isFiniteNumber(input.attributionRatio) || input.attributionRatio < 0 || input.attributionRatio > 1) {
    return unconfirmed("attribution_missing");
  }
  if (input.attributionRatio < AI_WASTE_MIN_ATTRIBUTION_RATIO) return unconfirmed("attribution_below_threshold");
  if (input.exitLogConnected !== true) return unconfirmed("exit_log_not_connected");
  if (input.tauLowOutputNoOutcome === null || input.tauLowOutputNoOutcome === void 0) {
    return unconfirmed("numerator_missing");
  }
  if (!isFiniteNumber(input.tauLowOutputNoOutcome) || input.tauLowOutputNoOutcome < 0) {
    return unconfirmed("numerator_negative");
  }
  const idleConnected = input.tauIdleOrDupVerifyRun !== null && input.tauIdleOrDupVerifyRun !== void 0;
  if (idleConnected && (!isFiniteNumber(input.tauIdleOrDupVerifyRun) || input.tauIdleOrDupVerifyRun < 0)) {
    return unconfirmed("numerator_negative");
  }
  const numerator = input.tauLowOutputNoOutcome + (idleConnected ? input.tauIdleOrDupVerifyRun : 0);
  if (numerator > input.tauTotal) return unconfirmed("numerator_exceeds_denominator");
  const value = numerator / input.tauTotal;
  if (!idleConnected) {
    return deepFreeze({
      contractVersion: WORLD_MODEL_RESOURCE_CONTRACT_VERSION,
      variableId: "var.resource.ai.waste_ratio",
      subjectId,
      status: "partial",
      value,
      reason: "idle_or_dup_verify_not_connected",
      lowerBound: true,
      epistemicState: "hypothesis"
    });
  }
  return deepFreeze({
    contractVersion: WORLD_MODEL_RESOURCE_CONTRACT_VERSION,
    variableId: "var.resource.ai.waste_ratio",
    subjectId,
    status: "complete",
    value,
    reason: null,
    lowerBound: true,
    epistemicState: "hypothesis"
  });
}
const RATIO = [0, 1];
const NON_NEG = [0, Number.POSITIVE_INFINITY];
const HUMAN_FIELDS = {
  decision_queue_depth: NON_NEG,
  override_ratio: RATIO,
  fragmentation_hours: [0, 24],
  interruption_rate: NON_NEG,
  share_planned: RATIO,
  share_actual: RATIO
};
const AI_FIELDS = {
  token_consumed: NON_NEG,
  shadow_compute_usd: NON_NEG,
  lane_utilization_ratio: RATIO,
  waste_ratio: RATIO,
  input_output_ratio: NON_NEG,
  share_planned: RATIO,
  share_actual: RATIO
};
function normalizeWorldBusinessResources(raw) {
  const issues = [];
  const result = (status, human2, ai2) => deepFreeze({
    contract: WORLD_RESOURCE_LOAD_CONTRACT_VERSION,
    status,
    human_cognitive: human2,
    ai_token: ai2,
    issues: [...issues]
  });
  if (!isRecord(raw)) {
    issues.push(raw === null || raw === void 0 ? "resources:missing" : "resources:invalid_type");
    return result(raw === null || raw === void 0 ? "not_connected" : "failed", null, null);
  }
  if (raw.contract !== void 0 && raw.contract !== WORLD_RESOURCE_LOAD_CONTRACT_VERSION) {
    issues.push("contract:unsupported");
    return result("failed", null, null);
  }
  const claimed = raw.status;
  if (claimed === "failed" || claimed === "not_connected") {
    return result(claimed, null, null);
  }
  if (claimed !== void 0 && claimed !== "complete" && claimed !== "partial") {
    issues.push("status:invalid");
  }
  const human = normalizeBlock(raw.human_cognitive, "human_cognitive", HUMAN_FIELDS, issues);
  const ai = normalizeBlock(raw.ai_token, "ai_token", AI_FIELDS, issues);
  if (human === null && ai === null) {
    return result(issues.some((issue) => issue.endsWith(":invalid_type")) ? "failed" : "not_connected", null, null);
  }
  const blocks = [human, ai];
  const incomplete = issues.length > 0 || claimed === "partial" || blocks.some((block) => block === null || block.state === "unconfirmed" || Object.values(block).some((value) => value === null));
  return result(incomplete ? "partial" : "complete", human, ai);
}
function normalizeBlock(value, path, fields, issues) {
  if (value === void 0 || value === null) {
    issues.push(`${path}:missing`);
    return null;
  }
  if (!isRecord(value)) {
    issues.push(`${path}:invalid_type`);
    return null;
  }
  const state = COGNITIVE_LOAD_STATES.includes(value.state) ? value.state : "unconfirmed";
  if (state === "unconfirmed" && value.state !== "unconfirmed") issues.push(`${path}.state:invalid`);
  const block = { state };
  for (const [field, [min, max]] of Object.entries(fields)) {
    const metric = readMetric(value[field], min, max);
    if (metric.kind === "ok") {
      block[field] = metric.value;
    } else {
      block[field] = null;
      if (metric.kind === "invalid") issues.push(`${path}.${field}:invalid`);
    }
  }
  return block;
}
function readMetric(value, min, max = Number.POSITIVE_INFINITY) {
  if (value === void 0 || value === null) return { kind: "missing" };
  if (!isFiniteNumber(value) || value < min || value > max) return { kind: "invalid" };
  return { kind: "ok", value };
}
function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const NANOS_PER_MILLI = 1000000n;
const NANOS_PER_HOUR = 3600000n * NANOS_PER_MILLI;
function parseRfc3339(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return void 0;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const written = /* @__PURE__ */ new Date(0);
  written.setUTCFullYear(year, month - 1, day);
  written.setUTCHours(hour, minute, second, 0);
  if (written.getUTCFullYear() !== year || written.getUTCMonth() !== month - 1 || written.getUTCDate() !== day || written.getUTCHours() !== hour || written.getUTCMinutes() !== minute || written.getUTCSeconds() !== second) {
    return void 0;
  }
  let offsetMinutes = 0;
  if (match[8] !== void 0) {
    const offsetHour = Number(match[9]);
    const offsetMinute = Number(match[10]);
    if (offsetHour > 23 || offsetMinute > 59) return void 0;
    offsetMinutes = (match[8] === "-" ? -1 : 1) * (offsetHour * 60 + offsetMinute);
  }
  const wallMillis = written.getTime();
  if (!Number.isFinite(wallMillis)) return void 0;
  const fractionNanos = BigInt((match[7] ?? "").padEnd(9, "0") || "0");
  return (BigInt(wallMillis) - BigInt(offsetMinutes) * 60000n) * NANOS_PER_MILLI + fractionNanos;
}
function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}
export {
  AGENT_ROLE_SCOPES,
  AI_WASTE_MIN_ATTRIBUTION_RATIO,
  COGNITIVE_LOAD_STATES,
  COGNITIVE_LOAD_THRESHOLDS,
  MANAGEMENT_DOMAIN_KEYS,
  RESOURCE_DOMAINS,
  STANDARD_RESOURCE_CONSTRAINTS,
  STANDARD_RESOURCE_DEFINITION_REVISION,
  STANDARD_RESOURCE_MODELS,
  STANDARD_RESOURCE_REQUIRED_CONSTRAINT_IDS,
  STANDARD_RESOURCE_V1_REQUIRED_VARIABLE_IDS,
  STANDARD_RESOURCE_VARIABLES,
  WORLD_MODEL_RESOURCE_CONTRACT_VERSION,
  WORLD_RESOURCE_LOAD_CONTRACT_VERSION,
  WorldModelResourceContractError,
  createStandardResourceConstraintDefinition,
  createStandardResourceModelDefinition,
  createStandardResourceVariableDefinition,
  evaluateAiWasteRatio,
  evaluateCognitiveLoadState,
  findMissingRequiredResourceConstraints,
  getStandardResourceVariableSpec,
  isSubjectAllowedForResourceVariable,
  normalizeWorldBusinessResources
};
