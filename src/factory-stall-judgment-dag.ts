import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { assertValidJudgmentDAG, type JudgmentDAG } from './judgment-dag-core.js';
import {
  computeJudgmentDAGRunArtifactId, type JudgmentDAGRunArtifactId,
} from './judgment-dag-artifact-store.js';
import { type JudgmentDAGRunArtifactReference } from './judgment-dag-replay-evaluation.js';
import {
  executeJudgmentDAG, JudgmentDAGExecutionError, type JudgmentDAGJSONValue,
  type JudgmentDAGRunRequest, type JudgmentDAGRunnerInput,
} from './judgment-dag-runner.js';

const definition = createRequire(import.meta.url)('../contracts/judgment-dag/factory-stall-recovery.v1.json') as
  typeof import('../contracts/judgment-dag/factory-stall-recovery.v1.json');

const CONTEXT = 'context.normalize_factory_snapshot';
const STALL = 'judgment.detect_repeated_stall';
const TOP = 'decision.select_top_bottleneck';
const CUT = 'resource.authority_and_branch_cut';
const ACTION = 'execution.autonomous_action';
const CARD = 'execution.owner_lv3_card';
const OUTCOME = 'execution.outcome_record';
const VERIFY = 'evaluation.outcome_verify';
const FACTORY = 'FACTORY_RUNNING_ZERO_STOP_FILL';
const A = 'A_BYPASS_EXECUTION';
const B = 'B_CONSTRAINT_BREAK_PR';
const C = 'C_OWNER_LV3_CARD';

const text = z.string().trim().min(1);
const count = z.number().int().nonnegative();
const epoch = z.number().nonnegative().max(8.64e12);
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const artifactId = z.custom<JudgmentDAGRunArtifactId>(
  value => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value),
);
const branch = z.enum([A, B, C]);
type Branch = z.infer<typeof branch>;

const factoryMetrics = z.strictObject({
  running_now: count.nullish(),
  enabled_slots: count.nullish(),
  delegated_last_tick: count.nullish(),
  stop_fill_active: z.boolean().nullish(),
  planned_maintenance: z.boolean().nullish(),
  root_free_gb: z.number().nonnegative().nullish(),
  root_free_pct: z.number().min(0).max(100).nullish(),
});
const outcomeMetric = z.strictObject({
  metric_kind: text,
  merged_sha: sha.nullish(),
  verify_passed_count: count.nullish(),
  remaining_files_count: count.nullish(),
  staging_deployed_sha: sha.nullish(),
});
const lane = z.strictObject({ lane_id: text, reversible: z.boolean(), capacity: count });
const constraint = z.discriminatedUnion('available', [
  z.strictObject({ available: z.literal(false), target_id: z.null().optional(), target_repo: z.null().optional(), summary: z.null().optional() }),
  z.strictObject({ available: z.literal(true), target_id: text, target_repo: text, summary: text.optional() }),
]);
const category = z.string().regex(/^[1-6]\. [^\r\n【】]+$/);
const decisionAsk = z.strictObject({
  theme: text, options: z.array(text).min(2).max(3), recommended_index: count,
}).refine(ask => ask.recommended_index < ask.options.length && new Set(ask.options).size === ask.options.length,
  'decision requires distinct options and a valid recommended index');
const exception = z.discriminatedUnion('available', [
  z.strictObject({ available: z.literal(false), category: z.null().optional(), summary: z.null().optional() }),
  z.strictObject({
    available: z.literal(true), category: text, summary: text.optional(),
    primary_evidence_shas: z.array(sha).optional(), decision_ask: decisionAsk.optional(),
  }),
]);
const entity = z.strictObject({
  entity_id: text,
  entity_kind: text,
  track_id: text.nullish(),
  owner_bot: text.nullish(),
  priority_weight: z.number().positive().max(Number.MAX_SAFE_INTEGER).nullish(),
  blocker_code: text.nullish(),
  blocker_stage: count.nullish(),
  stalled_since_epoch: epoch.nullish(),
  outcome_metric: outcomeMetric.nullish(),
  claimed_activity: z.array(text).default([]),
  capabilities: z.strictObject({
    lv0_bypass_lanes: z.array(lane),
    lv0_constraint_break: constraint,
    lv3_owner_exception: exception,
  }).nullish(),
});
const consecutive = z.strictObject({
  ticks: count, first_seen_epoch: epoch, last_outcome_digest: artifactId,
});
const summary = z.strictObject({
  run_id: text,
  top_bottleneck_code: text.nullable(),
  selected_branch: branch.nullable(),
  consecutive_by_blocker: z.record(text, consecutive),
});
// Provenance of the factory running count. Only the explicit factory
// observation path writes it, so existing snapshots and their artifact IDs stay
// unchanged. The count comes from the Flow-map observation source only.
const flowMapProvenance = z.strictObject({
  enabled_slots: count,
  enabled_runner_digest: artifactId,
  source_url: text,
  collected_at_epoch: epoch,
  age_sec: z.number().nonnegative(),
});
const factoryProvenance = z.strictObject({
  factory_id: text,
  producer: text,
  collected_at_epoch: epoch,
  maintenance_valid_until_epoch: epoch.nullable(),
  dispatch_running_now: count.nullable(),
  flow_map: flowMapProvenance.nullable(),
});
const snapshot = z.strictObject({
  schema_version: z.literal('factory.stall.raw_snapshot.v1'),
  observed_at: z.iso.datetime({ offset: true }),
  observed_at_epoch: epoch,
  previous_run_artifact_id: artifactId.nullish(),
  previous_run_summary: summary.nullish(),
  factory_metrics: factoryMetrics,
  entities: z.array(entity),
  source_errors: z.array(z.json()),
  factory_observation: factoryProvenance.optional(),
}).superRefine((value, ctx) => {
  if (value.factory_observation && value.factory_observation.collected_at_epoch !== value.observed_at_epoch) {
    ctx.addIssue({ code: 'custom', path: ['factory_observation', 'collected_at_epoch'], message: 'must match observed_at_epoch' });
  }
  if (Date.parse(value.observed_at) / 1000 !== value.observed_at_epoch) {
    ctx.addIssue({ code: 'custom', path: ['observed_at_epoch'], message: 'must match observed_at' });
  }
  const ids = new Set<string>();
  for (const [index, row] of value.entities.entries()) {
    if (ids.has(row.entity_id) || (row.stalled_since_epoch ?? 0) > value.observed_at_epoch) {
      ctx.addIssue({ code: 'custom', path: ['entities', index], message: 'duplicate entity or future stall timestamp' });
    }
    ids.add(row.entity_id);
  }
});

const sanitation = z.strictObject({
  required: z.literal(true),
  chat_mode: z.literal('new'),
  carry_over_chat_history: z.literal(false),
  allowed_context_fields: z.tuple([
    z.literal('run_id'), z.literal('top_bottleneck'), z.literal('selected_branch'),
    z.literal('evidence_refs'), z.literal('constraints'),
  ]),
});
const contextSanitation = sanitation.parse({
  required: true, chat_mode: 'new', carry_over_chat_history: false,
  allowed_context_fields: ['run_id', 'top_bottleneck', 'selected_branch', 'evidence_refs', 'constraints'],
});
const topBottleneck = z.strictObject({
  blocker_code: text,
  blocker_stage: count,
  affected_entity_ids: z.array(text).nonempty(),
  affected_entity_count: count.positive(),
  max_stalled_duration_sec: epoch,
  impact_score: z.number().nonnegative(),
  previous_branch_failed: z.boolean(),
});
const cutSchema = z.strictObject({
  allowed_branches: z.array(branch),
  selected_branch: branch.nullable(),
  authority_level: z.enum(['Lv.0', 'Lv.3']).nullable(),
  context_sanitation: sanitation,
}).superRefine((value, ctx) => {
  const { allowed_branches: allowed, selected_branch: selected, authority_level: authority } = value;
  const expectedAuthority = selected === null ? null : selected === C ? 'Lv.3' : 'Lv.0';
  if (authority !== expectedAuthority || new Set(allowed).size !== allowed.length ||
      (selected === null ? allowed.length !== 0 : !allowed.includes(selected) || !allowed.includes(C)) ||
      (selected === C && allowed.length !== 1)) {
    ctx.addIssue({ code: 'custom', message: 'Branch Cut candidates, selection and authority disagree' });
  }
});
const primaryEvidence = z.strictObject({
  observed_at: z.iso.datetime({ offset: true }),
  entity_ids: z.array(text).nonempty(),
  measurements: z.array(z.strictObject({
    entity_id: text,
    metric: z.union([z.strictObject({ metric_kind: z.literal('factory_running_now'), running_now: count }), outcomeMetric]),
  })).nonempty(),
  fixed_shas: z.array(sha),
});
const cardSchema = z.strictObject({
  status: z.literal('card_issued'),
  card_count: z.literal(1),
  card_id: artifactId,
  lv3_header: z.string().regex(/^【Lv\.3 該当: [1-6]\. [^\r\n【】]+】$/),
  primary_evidence: primaryEvidence,
  decision_ask: decisionAsk,
  night_push_guard: z.strictObject({
    suppress_external_push: z.boolean(), orca_needs_you: z.literal(true),
  }),
}).superRefine((value, ctx) => {
  const { primary_evidence: evidence, night_push_guard: guard } = value;
  const declared = new Set(evidence.entity_ids);
  const measured = new Set(evidence.measurements.map(row => row.entity_id));
  if (declared.size !== evidence.entity_ids.length || measured.size !== evidence.measurements.length ||
      declared.size !== measured.size || [...declared].some(id => !measured.has(id)) ||
      evidence.measurements.some(row => !('running_now' in row.metric) && !hasMetric(row.metric)) ||
      guard.suppress_external_push !== isNight(evidence.observed_at)) {
    ctx.addIssue({ code: 'custom', message: 'Lv.3 decision, primary evidence or night guard is incomplete' });
  }
});

export type FactoryStallSnapshot = z.input<typeof snapshot>;
export const factoryStallLv3CardSchema = cardSchema;

type Snapshot = z.output<typeof snapshot>;
type Entity = z.infer<typeof entity>;
type Metric = z.infer<typeof outcomeMetric>;
type ActionTarget = { branch: typeof A; target_lane: string } |
  { branch: typeof B; target_id: string; target_repo: string };
const targetSchema = z.discriminatedUnion('branch', [
  z.strictObject({ branch: z.literal(A), target_lane: text }),
  z.strictObject({ branch: z.literal(B), target_id: text, target_repo: text }),
]);

export function buildFactoryStallJudgmentDAG(scopeId: string): JudgmentDAG {
  const dag = structuredClone(definition);
  for (const node of dag.nodes) node.scope.id = scopeId;
  assertValidJudgmentDAG(dag);
  return dag;
}

export const FACTORY_STALL_RECOVERY_DAG = buildFactoryStallJudgmentDAG(definition.nodes[0].scope.id);

function readSnapshot(input: unknown): Snapshot {
  const parsed = snapshot.safeParse(input);
  if (!parsed.success) {
    const detail = parsed.error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ');
    throw new JudgmentDAGExecutionError('invalid_request', detail);
  }
  return parsed.data;
}

const digest = (value: unknown): JudgmentDAGRunArtifactId => {
  const json = JSON.stringify(value, (_key, entry: unknown) =>
    entry !== null && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => lexical(left, right)))
      : entry);
  return `sha256:${createHash('sha256').update(json).digest('hex')}`;
};

const factoryRunId = (raw: Snapshot, scopeId: string): string => `factory-stall-${digest({ raw, scopeId }).slice(7)}`;
const lexical = (left: string, right: string): number => left < right ? -1 : left === right ? 0 : 1;
const readOutput = (record: JudgmentDAGRunArtifactReference['record'], id: string): unknown =>
  record.nodes.find(node => node.node_id === id)?.output;

/** Accept the exact predecessor for the threshold rollout, including its scope. */
export function isFactoryStallHistoryDAG(previous: JudgmentDAG, current: JudgmentDAG): boolean {
  if (digest(previous) === digest(current)) return true;
  if (current.version !== '2026-12-09.1') return false;
  const canonical = buildFactoryStallJudgmentDAG(current.nodes[0].scope.id);
  if (digest(current) !== digest(canonical)) return false;
  const predecessor = {
    ...canonical, version: '2026-12-08.1',
    nodes: canonical.nodes.map(node => {
      if (node.id !== STALL && node.id !== CUT) return node;
      const evaluation = Object.fromEntries(Object.entries(node.evaluation ?? {})
        .filter(([key]) => key !== 'stall_thresholds_by_blocker' && key !== 'staged_recovery_for'));
      return { ...node, evaluation };
    }),
  };
  // The registry rollout keeps the reference key. Only accept exact prior contracts.
  const prior = previous.version === current.version ? canonical : predecessor;
  if (digest(previous) === digest(prior)) return true;
  return digest(previous) === digest({
    ...prior,
    nodes: prior.nodes.map(node => node.id !== STALL ? node : {
      ...node, evaluation: Object.fromEntries(Object.entries(node.evaluation ?? {})
        .filter(([key]) => key !== 'irrelevant_source_errors')),
    }),
  });
}

function hasMetric(metric: Metric | null | undefined): boolean {
  return metric != null && (
    metric.merged_sha != null || metric.verify_passed_count != null ||
    metric.remaining_files_count != null || metric.staging_deployed_sha != null
  );
}

function normalize(raw: Snapshot) {
  const errors = [...raw.source_errors];
  const factory = Object.fromEntries(
    Object.keys(factoryMetrics.shape).map(key => [key, raw.factory_metrics[key as keyof typeof factoryMetrics.shape] ?? null]),
  );
  for (const [key, value] of Object.entries(factory)) {
    if (value === null) errors.push({ path: `factory_metrics.${key}`, reason: 'missing_observation' });
  }
  const entities = raw.entities.map(row => {
    const metric = row.outcome_metric;
    if (!hasMetric(metric) && (row.blocker_code !== FACTORY || raw.factory_metrics.running_now == null)) {
      errors.push({ entity_id: row.entity_id, path: 'outcome_metric', reason: 'missing_observation' });
    }
    return {
      ...row,
      track_id: row.track_id ?? null,
      owner_bot: row.owner_bot ?? null,
      priority_weight: row.priority_weight ?? null,
      blocker_code: row.blocker_code ?? null,
      blocker_stage: row.blocker_stage ?? null,
      stalled_since_epoch: row.stalled_since_epoch ?? null,
      outcome_metric: metric == null ? null : {
        metric_kind: metric.metric_kind,
        merged_sha: metric.merged_sha ?? null,
        verify_passed_count: metric.verify_passed_count ?? null,
        remaining_files_count: metric.remaining_files_count ?? null,
        staging_deployed_sha: metric.staging_deployed_sha ?? null,
      },
      capabilities: row.capabilities ?? null,
    };
  });
  return { observed_at: raw.observed_at, observed_at_epoch: raw.observed_at_epoch, factory_metrics: factory, entities, errors };
}

/**
 * A Flow-map runner count, an issue-states executing count and a dispatch count
 * are different measurements. Running counts compare only when both ticks carry
 * a fresh Flow-map observation (age and read time within 180 seconds of the
 * tick) of the same factory, producer, source URL,
 * enabled runner set and slot count. Snapshots without provenance keep the
 * original behavior between themselves.
 */
const FLOW_MAP_FRESH_SEC = 180;

/** A Flow-map count is usable only when it is young and was read near the tick it belongs to. */
function freshFlowMap(snapshot: Snapshot): boolean {
  const flow = snapshot.factory_observation?.flow_map;
  return flow != null && flow.age_sec <= FLOW_MAP_FRESH_SEC &&
    Math.abs(snapshot.observed_at_epoch - flow.collected_at_epoch) <= FLOW_MAP_FRESH_SEC;
}

function sameFactoryMethod(raw: Snapshot, prior: Snapshot | undefined): boolean {
  const now = raw.factory_observation;
  const before = prior?.factory_observation;
  if (now === undefined) return before === undefined;
  if (now.flow_map === null || !freshFlowMap(raw)) return false;
  if (prior === undefined) return true;
  return before?.flow_map != null && freshFlowMap(prior!) &&
    before.factory_id === now.factory_id && before.producer === now.producer &&
    before.flow_map.source_url === now.flow_map.source_url &&
    before.flow_map.enabled_runner_digest === now.flow_map.enabled_runner_digest &&
    before.flow_map.enabled_slots === now.flow_map.enabled_slots;
}

function measure(current: Entity, before: Entity | undefined, raw: Snapshot, prior: Snapshot | undefined): number | null {
  if (current.blocker_code === FACTORY || before?.blocker_code === FACTORY) {
    if (!sameFactoryMethod(raw, prior)) return null;
    const running = raw.factory_metrics.running_now;
    if (running == null) return null;
    if (running > 0) return prior?.factory_metrics.running_now === 0 ? running : null;
    if (raw.factory_metrics.stop_fill_active !== true || raw.factory_metrics.planned_maintenance !== false) return null;
    return prior && prior.factory_metrics.running_now == null ? null : 0;
  }
  const metric = current.outcome_metric;
  if (!metric || !hasMetric(metric)) return null;
  const old = before?.outcome_metric;
  // An observed baseline can start the first tick. A missing prior field cannot establish a change.
  if (!before) return 0;
  if (!old || metric.metric_kind !== old.metric_kind) return null;
  let comparable = false;
  let progress = 0;
  for (const key of ['verify_passed_count', 'remaining_files_count'] as const) {
    const value = metric[key];
    const previous = old[key];
    if (value == null || previous == null) continue;
    comparable = true;
    progress += Math.max(0, key === 'verify_passed_count' ? value - previous : previous - value);
  }
  for (const key of ['merged_sha', 'staging_deployed_sha'] as const) {
    if (metric[key] == null || old[key] === undefined) continue;
    comparable = true;
    if (key === 'merged_sha' ? old[key] === null : metric[key] !== old[key]) progress += 1;
  }
  return comparable ? progress : null;
}

/**
 * OBSERVATION_BLIND: the primary factory sensors of a factory observation are
 * missing, so the tick cannot claim HEALTHY. Detection (WATCH / TRIPPED) and
 * the authority to act are separate: a measurement-only factory entity can
 * open the circuit, while the action node suppresses it in shadow mode.
 */
const circuit = z.enum(['HEALTHY', 'WATCH', 'TRIPPED', 'OBSERVATION_BLIND']);
const observationHealth = z.enum([
  'OK', 'OK_WITH_ACTIVE_STALL', 'DEGRADED_AUXILIARY', 'DEGRADED_WITH_ACTIVE_STALL', 'BLIND_PRIMARY_SENSOR_MISSING',
  'BLIND_UNKNOWN_SOURCE_ERROR',
]);
const detectionSchema = z.strictObject({
  circuit_state: circuit, output_delta: z.number().nullable(), consecutive_stalled_ticks: count,
  ignored_claimed_activity_count: count, justified_wait_ignored: z.boolean(),
  consecutive_by_blocker: z.record(text, consecutive),
  observations: z.array(z.strictObject({ entity_id: text, blocker_code: text.nullable(), output_delta: z.number().nullable() })),
  tripped_entity_ids: z.array(text),
  // Present only for factory observation snapshots, so other artifacts keep their shape.
  observation_health: observationHealth.optional(),
  shadow_entity_ids: z.array(text).optional(),
  source_error_classes: z.strictObject({ critical: count, irrelevant: count, unknown: count }).optional(),
});
type Detection = z.infer<typeof detectionSchema>;

const verdictSchema = z.strictObject({
  attempted_targets: z.array(targetSchema),
  blocker_code: text.nullable(),
  verdict: z.enum(['resolved', 'first_action_issued', 'ineffective', 'no_action', 'insufficient_evidence']),
  emitted_edges: z.array(z.strictObject({ from: text, to: text, relation: z.enum(['contradicts', 'triggers']) })),
  next_tick_escalation: z.strictObject({ force_escalate_to_lv3: z.boolean() }),
  outcome_observations: z.array(z.union([
    z.strictObject({ metric_id: z.literal('output_delta'), scope: z.literal('run'), value: z.number() }),
    z.strictObject({ metric_id: z.literal('waiting_option_blocked'), scope: z.literal('node'), node_id: z.literal(CUT), value: z.literal(true) }),
  ])),
});

function invalidHistory(message: string): never {
  throw new JudgmentDAGExecutionError('invalid_request', message);
}

function resolveHistory(raw: Snapshot, dag: JudgmentDAG, previous?: JudgmentDAGRunArtifactReference) {
  if ((raw.previous_run_artifact_id ?? null) !== (previous?.artifact_id ?? null)) {
    invalidHistory('previous_run_artifact_id does not match the supplied artifact');
  }
  if (!previous) {
    if (raw.previous_run_summary) invalidHistory('previous_run_summary requires a verified artifact');
    return undefined;
  }
  if (computeJudgmentDAGRunArtifactId(previous.record) !== previous.artifact_id ||
      !isFactoryStallHistoryDAG(previous.record.dag, dag)) {
    invalidHistory('previous artifact identity or DAG scope/version does not match');
  }
  const input = readSnapshot(previous.record.input);
  if (input.observed_at_epoch >= raw.observed_at_epoch) invalidHistory('previous artifact must be strictly earlier');
  const detection = detectionSchema.parse(readOutput(previous.record, STALL));
  const decision = z.strictObject({ top_bottleneck: topBottleneck.nullable() }).parse(readOutput(previous.record, TOP));
  const cut = choiceSchema.parse(readOutput(previous.record, CUT));
  const evaluation = verdictSchema.parse(readOutput(previous.record, VERIFY));
  const expected = {
    run_id: previous.record.run_id,
    top_bottleneck_code: decision.top_bottleneck?.blocker_code ?? null,
    selected_branch: cut.selected_branch,
    consecutive_by_blocker: detection.consecutive_by_blocker,
  };
  if (raw.previous_run_summary && !isDeepStrictEqual(raw.previous_run_summary, expected)) {
    invalidHistory('previous_run_summary conflicts with verified artifact');
  }
  return { input, detection, decision, cut, evaluation };
}

type History = ReturnType<typeof resolveHistory>;

const ticks = count.positive();
const seconds = z.number().positive().max(8.64e12);
const thresholdsSchema = z.strictObject({ ticks, seconds });
const thresholdSettings = z.object({
  stall_thresholds: z.strictObject({ ticks: ticks.default(2), seconds: seconds.default(7200) }).default({ ticks: 2, seconds: 7200 }),
  irrelevant_source_errors: z.array(text).default([]),
  stall_thresholds_by_blocker: z.record(text, thresholdsSchema).optional(),
});

function thresholds(dag: JudgmentDAG) {
  const metadata = dag.nodes.find(node => node.id === STALL)?.evaluation;
  const settings = thresholdSettings.safeParse(metadata ?? {});
  if (!settings.success) invalidHistory('invalid stall detection thresholds');
  return {
    irrelevant: new Set(settings.data.irrelevant_source_errors),
    default: settings.data.stall_thresholds,
    by_blocker: new Map(Object.entries(settings.data.stall_thresholds_by_blocker ?? {})),
  };
}

/** Source errors that mean a primary factory sensor was not read. */
export const FACTORY_CRITICAL_SENSOR_ERRORS: readonly string[] = [
  'observation_sources.flow_map.collection_error',
  'shared_box_emergency.stop_fill_active_unavailable',
  'remote_unavailable',
  'factory_idle.planned_maintenance_unavailable',
];

export function factorySourceErrorClassifier(dag: JudgmentDAG) {
  const { irrelevant } = thresholds(dag);
  return (input: unknown) => {
    const raw = readSnapshot(input);
    return raw.factory_observation && classifyFactorySourceErrors(raw.source_errors, irrelevant);
  };
}

function classifyFactorySourceErrors(errors: readonly unknown[], irrelevant: ReadonlySet<string>) {
  const classes = { critical: 0, irrelevant: 0, unknown: 0 };
  for (const error of errors) {
    if (typeof error === 'string' && FACTORY_CRITICAL_SENSOR_ERRORS.includes(error)) classes.critical++;
    else if (typeof error === 'string' && irrelevant.has(error)) classes.irrelevant++;
    else classes.unknown++;
  }
  return classes;
}

function factorySensors(raw: Snapshot, irrelevant: ReadonlySet<string>) {
  const observation = raw.factory_observation;
  if (observation === undefined) return null;
  const classes = classifyFactorySourceErrors(raw.source_errors, irrelevant);
  const metrics = raw.factory_metrics;
  const primaryBlind = observation.flow_map === null || !freshFlowMap(raw) || metrics.running_now == null ||
    metrics.stop_fill_active == null || metrics.planned_maintenance == null || classes.critical > 0;
  const stalled = !primaryBlind && metrics.running_now === 0 && metrics.stop_fill_active === true &&
    metrics.planned_maintenance === false;
  const blind = primaryBlind || (!stalled && classes.unknown > 0);
  const health: z.infer<typeof observationHealth> = primaryBlind ? 'BLIND_PRIMARY_SENSOR_MISSING' :
    blind ? 'BLIND_UNKNOWN_SOURCE_ERROR' :
    stalled ? raw.source_errors.length ? 'DEGRADED_WITH_ACTIVE_STALL' : 'OK_WITH_ACTIVE_STALL' :
    classes.irrelevant ? 'DEGRADED_AUXILIARY' : 'OK';
  return { factory_id: observation.factory_id, blind, stalled, health, classes };
}

function detect(raw: Snapshot, history: History, limits: ReturnType<typeof thresholds>): Detection {
  const priorRows = new Map(history?.input.entities.map(row => [row.entity_id, row]));
  const groups = new Map<string, Entity[]>();
  const observations = raw.entities.map(row => {
    const previous = priorRows.get(row.entity_id);
    const output_delta = measure(row, previous, raw, history?.input);
    if (row.blocker_code && row.priority_weight != null && row.blocker_stage != null &&
        row.stalled_since_epoch != null && output_delta === 0) {
      const rows = groups.get(row.blocker_code) ?? [];
      rows.push(row);
      groups.set(row.blocker_code, rows);
    }
    return { entity_id: row.entity_id, blocker_code: row.blocker_code ?? null, output_delta };
  });
  const tripped = new Set<string>();
  const entries = [...groups].map(([code, rows]) => {
    const limit = limits.by_blocker.get(code) ?? limits.default;
    const previous = Object.hasOwn(history?.detection.consecutive_by_blocker ?? {}, code)
      ? history?.detection.consecutive_by_blocker[code] : undefined;
    const priorObservations = history?.detection.observations ?? [];
    const continuous = rows.some(row => priorObservations.some(prior =>
      prior.entity_id === row.entity_id && prior.blocker_code === code && prior.output_delta === 0 &&
      row.stalled_since_epoch! <= history!.input.observed_at_epoch));
    const ticks = continuous && previous ? previous.ticks + 1 : 1;
    for (const row of rows) {
      if (ticks >= limit.ticks || raw.observed_at_epoch - row.stalled_since_epoch! >= limit.seconds) tripped.add(row.entity_id);
    }
    const first_seen_epoch = continuous && previous ? previous.first_seen_epoch : raw.observed_at_epoch;
    const last_outcome_digest = digest(rows.slice().sort((a, b) => lexical(a.entity_id, b.entity_id))
      .map(row => [row.entity_id, row.outcome_metric ?? null, code === FACTORY ? raw.factory_metrics.running_now : null]));
    return [code, { ticks, first_seen_epoch, last_outcome_digest }] as const;
  });
  // A measurement-only factory entity (no priority, stage or stall start) is
  // never a Branch Cut candidate, but a measured STOP_FILL stall still opens
  // the circuit. Its trip is reported in shadow_entity_ids only.
  const sensors = factorySensors(raw, limits.irrelevant);
  const shadow = sensors?.stalled && !groups.has(FACTORY)
    ? raw.entities.find(row => row.entity_id === sensors.factory_id && row.blocker_code === FACTORY)
    : undefined;
  let shadowTripped = false;
  if (shadow) {
    const limit = limits.by_blocker.get(FACTORY) ?? limits.default;
    const previous = Object.hasOwn(history?.detection.consecutive_by_blocker ?? {}, FACTORY)
      ? history?.detection.consecutive_by_blocker[FACTORY] : undefined;
    const continuous = previous !== undefined && history!.detection.shadow_entity_ids?.includes(shadow.entity_id) === true;
    const ticks = continuous ? previous.ticks + 1 : 1;
    const first_seen_epoch = continuous ? previous.first_seen_epoch : raw.observed_at_epoch;
    shadowTripped = ticks >= limit.ticks || raw.observed_at_epoch - first_seen_epoch >= limit.seconds;
    entries.push([FACTORY, {
      ticks, first_seen_epoch,
      last_outcome_digest: digest([[shadow.entity_id, shadow.outcome_metric ?? null, raw.factory_metrics.running_now]]),
    }] as const);
  }
  const metrics = observations.flatMap(row => row.output_delta === null ? [] : [row.output_delta]);
  const ignored = raw.entities.reduce((sum, row) => sum + row.claimed_activity.length, 0);
  return {
    // Fail closed: a factory observation without its primary sensors is never HEALTHY.
    circuit_state: tripped.size > 0 || shadowTripped ? 'TRIPPED' : groups.size > 0 || shadow ? 'WATCH' :
      sensors?.blind ? 'OBSERVATION_BLIND' : 'HEALTHY',
    output_delta: metrics.length ? metrics.reduce((sum, value) => sum + value, 0) : null,
    consecutive_stalled_ticks: Math.max(0, ...entries.map(([, row]) => row.ticks)),
    ignored_claimed_activity_count: ignored,
    justified_wait_ignored: ignored > 0 && groups.size > 0,
    consecutive_by_blocker: Object.fromEntries(entries),
    observations,
    tripped_entity_ids: [...tripped].sort(lexical),
    ...(sensors ? { observation_health: sensors.health, source_error_classes: sensors.classes,
      shadow_entity_ids: shadow ? [shadow.entity_id] : [] } : {}),
  };
}

function priorResult(stall: Detection, history: History) {
  const top = history?.decision.top_bottleneck;
  if (!top || !history?.cut.selected_branch) return 'none';
  const affected = new Set(top.affected_entity_ids);
  const observed = new Set(history.detection.observations.filter(row =>
    affected.has(row.entity_id) && row.output_delta === 0).map(row => row.entity_id));
  const rows = stall.observations.filter(row => affected.has(row.entity_id));
  if (rows.some(row => (row.output_delta ?? 0) > 0)) return 'resolved';
  const comparable = rows.filter(row => observed.has(row.entity_id));
  if (observed.size > 0 && comparable.length === observed.size && comparable.every(row =>
    row.blocker_code === top.blocker_code && row.output_delta === 0)) return 'ineffective';
  return 'insufficient_evidence';
}

function selectTop(raw: Snapshot, stall: Detection, history: History): { top_bottleneck: z.infer<typeof topBottleneck> | null } {
  const tripped = new Set(stall.tripped_entity_ids);
  const codes = new Set(raw.entities.filter(row => tripped.has(row.entity_id)).map(row => row.blocker_code!));
  const failedAB = priorResult(stall, history) === 'ineffective' &&
    (history?.cut.selected_branch === A || history?.cut.selected_branch === B);
  const candidates = [...codes].map(code => {
    // Primary evidence opens the circuit. Other known members of the
    // same blocker explain its impact even if their metrics are missing.
    const impacted = new Set(stall.observations.filter(row => row.blocker_code === code &&
      (row.output_delta === null || row.output_delta === 0)).map(row => row.entity_id));
    const rows = raw.entities.filter(row => impacted.has(row.entity_id) &&
      row.stalled_since_epoch != null && row.blocker_stage != null && row.priority_weight != null);
    const duration = Math.max(...rows.map(row => raw.observed_at_epoch - row.stalled_since_epoch!));
    return {
      blocker_code: code,
      blocker_stage: Math.max(...rows.map(row => row.blocker_stage!)),
      affected_entity_ids: rows.map(row => row.entity_id).sort(lexical),
      affected_entity_count: rows.length,
      max_stalled_duration_sec: duration,
      impact_score: rows.length * duration * Math.max(...rows.map(row => row.priority_weight!)),
      previous_branch_failed: failedAB && history?.decision.top_bottleneck?.blocker_code === code,
    };
  });
  candidates.sort((a, b) => b.impact_score - a.impact_score || b.affected_entity_count - a.affected_entity_count ||
    b.max_stalled_duration_sec - a.max_stalled_duration_sec || lexical(a.blocker_code, b.blocker_code));
  return { top_bottleneck: candidates[0] ?? null };
}

function availableTargets(rows: Entity[], attempts: ActionTarget[]): ActionTarget[] {
  const targets: ActionTarget[] = [];
  for (const row of rows) {
    const capability = row.capabilities;
    if (!capability) continue;
    for (const entry of capability.lv0_bypass_lanes) {
      if (entry.reversible && entry.capacity > 0) targets.push({ branch: A, target_lane: entry.lane_id });
    }
    const change = capability.lv0_constraint_break;
    if (change.available) targets.push({ branch: B, target_id: change.target_id, target_repo: change.target_repo });
  }
  return targets.filter(target => !attempts.some(attempt => isDeepStrictEqual(attempt, target)))
    .sort((left, right) => lexical(JSON.stringify(left), JSON.stringify(right)));
}

type Top = ReturnType<typeof selectTop>['top_bottleneck'];
function affectedRows(raw: Snapshot, top: Top): Entity[] {
  const ids = new Set(top?.affected_entity_ids);
  return raw.entities.filter(row => ids.has(row.entity_id)).sort((a, b) => lexical(a.entity_id, b.entity_id));
}

const escalationSettings = z.object({ staged_recovery_for: z.array(text).optional() });

function escalationPolicy(dag: JudgmentDAG): readonly string[] {
  const metadata = dag.nodes.find(node => node.id === CUT)?.evaluation;
  const settings = escalationSettings.safeParse(metadata ?? {});
  if (!settings.success) invalidHistory('invalid Branch Cut escalation policy');
  return settings.data.staged_recovery_for ?? [];
}

function choose(raw: Snapshot, top: Top, stall: Detection, history: History, dag: JudgmentDAG) {
  const sameBlocker = top !== null && history?.evaluation.blocker_code === top.blocker_code;
  const result = sameBlocker ? priorResult(stall, history) : 'none';
  if (result === 'insufficient_evidence') {
    throw new JudgmentDAGExecutionError('runner_failed', 'previous plan outcome cannot be verified for the selected blocker');
  }
  const attempts = result === 'ineffective' ? history?.evaluation.attempted_targets ?? [] : [];
  const targets = availableTargets(affectedRows(raw, top), attempts);
  const bypass = targets.find(target => target.branch === A);
  const change = targets.find(target => target.branch === B);
  const stagedRecovery = top !== null && escalationPolicy(dag).includes(top.blocker_code);
  const failedBypass = attempts.some(attempt => attempt.branch === A);
  const failedChange = attempts.some(attempt => attempt.branch === B);
  const preferChange = top && (top.affected_entity_count >= 2 || (stagedRecovery && failedBypass));
  const target = preferChange && change ? change : bypass ?? change ?? null;
  const selected = top ? target?.branch ?? C : null;
  if (selected === C && stagedRecovery && !(failedBypass && failedChange)) {
    throw new JudgmentDAGExecutionError('runner_failed', 'Lv.3 card requires measured failure of both Lv.0 branches');
  }
  const allowed: Branch[] = [];
  if (bypass) allowed.push(A);
  if (change) allowed.push(B);
  if (top) allowed.push(C);
  return {
    ...cutSchema.parse({
      allowed_branches: allowed, selected_branch: selected,
      authority_level: top ? selected === C ? 'Lv.3' : 'Lv.0' : null,
      context_sanitation: contextSanitation,
    }),
    target, top_bottleneck: top, attempted_targets: attempts,
  };
}

function isNight(observedAt: string): boolean {
  const jst = new Date(Date.parse(observedAt) + 9 * 60 * 60 * 1000);
  const minute = jst.getUTCHours() * 60 + jst.getUTCMinutes();
  return minute >= 21 * 60 || minute < 8 * 60 + 30;
}

function issueCard(raw: Snapshot, choice: ReturnType<typeof choose>, previousCard?: unknown): JudgmentDAGJSONValue {
  if (choice.selected_branch === null) return { status: 'skipped_no_trip' };
  if (choice.selected_branch !== C) return { status: 'skipped_handled_at_lv0' };
  const top = topBottleneck.parse(choice.top_bottleneck);
  const rows = affectedRows(raw, top);
  const exceptions = rows.flatMap(row => {
    const value = row.capabilities?.lv3_owner_exception;
    return value?.available ? [value] : [];
  });
  const ownerCategory = exceptions[0]?.category;
  if (!category.safeParse(ownerCategory).success || exceptions.some(value => value.category !== ownerCategory)) {
    throw new JudgmentDAGExecutionError('runner_failed', 'Lv.3 card requires a consistent owner exception category');
  }
  const fixedShas = [...new Set(exceptions.flatMap(value => value.primary_evidence_shas ?? []))].sort(lexical);
  if (top.blocker_code === 'SHARED_BOX_REVIEW_GATE_BLOCKED' && rows.some(row =>
    row.entity_kind === 'pr' && !row.capabilities?.lv3_owner_exception.available)) {
    throw new JudgmentDAGExecutionError('runner_failed', 'Lv.3 review exception requires evidence for each PR');
  }
  if (top.blocker_code === 'SHARED_BOX_REVIEW_GATE_BLOCKED' && rows.some(row => {
    const proof = row.capabilities?.lv3_owner_exception;
    return row.entity_kind === 'pr' && proof?.available && !proof.primary_evidence_shas?.length;
  })) {
    throw new JudgmentDAGExecutionError('runner_failed', 'Lv.3 review exception requires each fixed PR head');
  }
  const evidence = rows.map(row => ({
    entity_id: row.entity_id,
    metric: row.blocker_code === FACTORY && raw.factory_metrics.running_now != null
      ? { metric_kind: 'factory_running_now', running_now: raw.factory_metrics.running_now }
      : row.outcome_metric,
  }));
  const suppliedAsks = exceptions.flatMap(value => value.decision_ask ? [value.decision_ask] : []);
  if (suppliedAsks.some(ask => !isDeepStrictEqual(ask, suppliedAsks[0]))) {
    throw new JudgmentDAGExecutionError('runner_failed', 'Lv.3 card requires one consistent owner decision');
  }
  const body = {
    lv3_header: `【Lv.3 該当: ${ownerCategory}】`,
    primary_evidence: {
      observed_at: raw.observed_at, entity_ids: top.affected_entity_ids,
      measurements: evidence,
      fixed_shas: fixedShas,
    },
    decision_ask: suppliedAsks[0] ?? {
      theme: exceptions[0]?.summary ?? top.blocker_code,
      options: ['Approve the proposed exception', 'Decline the proposed exception'],
      recommended_index: 0,
    },
    night_push_guard: { suppress_external_push: isNight(raw.observed_at), orca_needs_you: true },
  };
  const prior = cardSchema.safeParse(previousCard);
  // Keep the delivery identity for the same decision while refreshing the
  // evidence timestamp and the guard for the current tick.
  const sameDecision = prior.success &&
    prior.data.lv3_header === body.lv3_header &&
    isDeepStrictEqual(prior.data.decision_ask, body.decision_ask) &&
    isDeepStrictEqual(prior.data.primary_evidence.entity_ids, body.primary_evidence.entity_ids) &&
    isDeepStrictEqual(prior.data.primary_evidence.fixed_shas, body.primary_evidence.fixed_shas);
  const card_id = sameDecision ? prior.data.card_id : digest(body);
  return cardSchema.parse({ status: 'card_issued', card_count: 1, card_id, ...body });
}

const choiceSchema = cutSchema.safeExtend({
  target: targetSchema.nullable(),
  top_bottleneck: topBottleneck.nullable(),
  attempted_targets: z.array(targetSchema),
}).superRefine((value, ctx) => {
  const selected = value.selected_branch;
  const autonomous = selected === A || selected === B;
  const expected = value.top_bottleneck === null ? null :
    value.top_bottleneck.affected_entity_count >= 2 && value.allowed_branches.includes(B) ? B :
    value.allowed_branches.includes(A) ? A : value.allowed_branches.includes(B) ? B : C;
  const changeAfterBypass = expected === A && selected === B && value.allowed_branches.includes(B) &&
    value.attempted_targets.some(target => target.branch === A);
  if ((selected !== expected && !changeAfterBypass) || (autonomous ? value.target?.branch !== selected : value.target !== null)) {
    ctx.addIssue({ code: 'custom', message: 'Branch Cut plan disagrees with its selection' });
  }
});

export const factoryStallBranchCutSchema = choiceSchema;
export type FactoryStallBranchCut = z.infer<typeof choiceSchema>;

function buildAction(raw: Snapshot, scopeId: string, choice: ReturnType<typeof choose>): JudgmentDAGJSONValue {
  if (choice.selected_branch === null) return { status: 'skipped_no_trip' } as const;
  if (choice.selected_branch === C) return { status: 'skipped_requires_lv3' } as const;
  const target = targetSchema.parse(choice.target);
  const { branch: selected_branch, ...destination } = target;
  return {
    status: 'planned_dispatch',
    dispatch: {
      ...destination, chat_mode: 'new', carry_over_chat_history: false,
      context: {
        run_id: factoryRunId(raw, scopeId), top_bottleneck: topBottleneck.parse(choice.top_bottleneck), selected_branch,
        evidence_refs: [raw.previous_run_artifact_id ?? null].filter(id => id !== null),
        constraints: ['plan_only', 'Lv.0'],
      },
    },
  } as const;
}

function evaluate(raw: Snapshot, stall: Detection, choice: ReturnType<typeof choose>, history: History) {
  const result = priorResult(stall, history);
  const previousTop = history?.decision.top_bottleneck;
  const attempts = [...choice.attempted_targets, ...(choice.target ? [choice.target] : [])];
  const previousAttempts = history?.evaluation.attempted_targets ?? [];
  const priorRows = affectedRows(raw, previousTop ?? null);
  const force = result === 'ineffective' &&
    (history?.cut.selected_branch === A || history?.cut.selected_branch === B) &&
    availableTargets(priorRows, previousAttempts).length === 0;
  const verdict = result !== 'none' ? result :
    choice.selected_branch !== null ? 'first_action_issued' :
    (stall.output_delta ?? 0) > 0 ? 'resolved' :
    stall.output_delta === null ? 'insufficient_evidence' : 'no_action';
  const emitted = result === 'ineffective' ? [
    { from: VERIFY, to: TOP, relation: 'contradicts' },
    { from: VERIFY, to: CUT, relation: 'triggers' },
  ] : [];
  return verdictSchema.parse({
    attempted_targets: attempts,
    blocker_code: choice.top_bottleneck?.blocker_code ?? null,
    verdict,
    emitted_edges: emitted,
    next_tick_escalation: { force_escalate_to_lv3: force },
    outcome_observations: [
      ...(stall.output_delta === null ? [] : [{ metric_id: 'output_delta', scope: 'run', value: stall.output_delta }]),
      { metric_id: 'waiting_option_blocked', scope: 'node', node_id: CUT, value: true },
    ],
  });
}

const observationSchema = z.strictObject({
  observed_at: z.iso.datetime({ offset: true }), observed_at_epoch: epoch,
  factory_metrics: factoryMetrics, entities: z.array(entity), errors: z.array(z.json()),
});

function dependency(input: JudgmentDAGRunnerInput, id: string): JudgmentDAGJSONValue {
  const entry = input.dependency_outputs.find(output => output.node_id === id);
  if (!entry) throw new JudgmentDAGExecutionError('runner_failed', `missing dependency output: ${id}`);
  return entry.output;
}

/** Registrations are local plan functions, including the agent and human typed nodes. */
export function createFactoryStallJudgmentDAGRunners(
  previous?: JudgmentDAGRunArtifactReference,
  historicalDAG?: JudgmentDAG,
): JudgmentDAGRunRequest['runners'] {
  const historyArtifact = previous && structuredClone(previous);
  const historyDAG = historicalDAG && structuredClone(historicalDAG);
  const run = (input: JudgmentDAGRunnerInput): JudgmentDAGJSONValue => {
    const raw = readSnapshot(input.input);
    switch (input.node.id) {
      case CONTEXT:
        thresholds(input.dag);
        escalationPolicy(input.dag);
        resolveHistory(raw, historyDAG ?? input.dag, historyArtifact);
        return normalize(raw);
      case STALL: {
        const normalized = observationSchema.parse(dependency(input, CONTEXT));
        return detectionSchema.parse(detect({ ...raw, entities: normalized.entities }, resolveHistory(raw, historyDAG ?? input.dag, historyArtifact), thresholds(input.dag)));
      }
      case TOP:
        return selectTop(raw, detectionSchema.parse(dependency(input, STALL)), resolveHistory(raw, historyDAG ?? input.dag, historyArtifact));
      case CUT: {
        const top = z.strictObject({ top_bottleneck: topBottleneck.nullable() }).parse(dependency(input, TOP));
        const history = resolveHistory(raw, historyDAG ?? input.dag, historyArtifact);
        return choiceSchema.parse(choose(raw, top.top_bottleneck, detect(raw, history, thresholds(input.dag)), history, input.dag));
      }
      case ACTION: {
        const choice = choiceSchema.parse(dependency(input, CUT));
        if (choice.selected_branch === null && raw.factory_observation !== undefined) {
          // Detection stays live; acting on a measurement-only trip is suppressed here.
          const stall = detect(raw, resolveHistory(raw, historyDAG ?? input.dag, historyArtifact), thresholds(input.dag));
          if (stall.shadow_entity_ids?.length) {
            return { status: 'suppressed_shadow_mode', circuit_state: stall.circuit_state, entity_ids: stall.shadow_entity_ids };
          }
        }
        return buildAction(raw, input.node.scope.id, choice);
      }
      case CARD: {
        const choice = choiceSchema.parse(dependency(input, CUT));
        const code = choice.top_bottleneck?.blocker_code;
        if (!historyArtifact || choice.selected_branch !== C || !code || !escalationPolicy(input.dag).includes(code)) {
          return issueCard(raw, choice);
        }
        const history = resolveHistory(raw, historyDAG ?? input.dag, historyArtifact);
        const continuing = history?.decision.top_bottleneck?.blocker_code === code;
        return issueCard(raw, choice, continuing ? readOutput(historyArtifact.record, CARD) : undefined);
      }
      case OUTCOME: {
        const action = dependency(input, ACTION);
        const card = dependency(input, CARD);
        const verifiedCard = cardSchema.safeParse(card);
        return {
          merged_sha: null, pr_url: null, dispatch_ref: null, running_workers_after: null,
          output_delta_immediate: null,
          lv3_card_id: verifiedCard.success ? verifiedCard.data.card_id : null,
          action, card,
        };
      }
      case VERIFY: {
        // Feedback uses the observed tick, not the plan's issued status.
        const history = resolveHistory(raw, historyDAG ?? input.dag, historyArtifact);
        const stall = detect(raw, history, thresholds(input.dag));
        return evaluate(raw, stall, choose(raw, selectTop(raw, stall, history).top_bottleneck, stall, history, input.dag), history);
      }
      default:
        throw new JudgmentDAGExecutionError('runner_failed', `unexpected factory DAG node: ${input.node.id}`);
    }
  };
  const registration = { version: 'factory-stall-plan.v1', run };
  return { deterministic: registration, agent: registration, human: registration };
}

/** Execute exactly one observation in plan mode using the shared kernel. */
export async function executeFactoryStallJudgmentDAG(
  input: unknown,
  options: { scopeId?: string; previous?: JudgmentDAGRunArtifactReference } = {},
) {
  const raw = readSnapshot(input);
  const scopeId = options.scopeId ?? definition.nodes[0].scope.id;
  const dag = buildFactoryStallJudgmentDAG(scopeId);
  resolveHistory(raw, dag, options.previous);
  return executeJudgmentDAG({
    run_id: factoryRunId(raw, scopeId), dag, input: raw,
    runners: createFactoryStallJudgmentDAGRunners(options.previous),
  });
}

export function factoryStallCliResult(artifact: JudgmentDAGRunArtifactReference) {
  const { artifact_id, record } = artifact;
  const stall = detectionSchema.parse(readOutput(record, STALL));
  const choice = choiceSchema.parse(readOutput(record, CUT));
  const evaluation = verdictSchema.parse(readOutput(record, VERIFY));
  return {
    schema_version: 'factory-stall-dag.cli-result.v1',
    artifact_id,
    run_id: record.run_id,
    circuit_state: stall.circuit_state,
    ...(stall.source_error_classes ? { source_error_classes: stall.source_error_classes } : {}),
    ...(stall.observation_health ? { observation_health: stall.observation_health } : {}),
    authority_level: choice.authority_level,
    selected_branch: choice.selected_branch,
    top_bottleneck: choice.top_bottleneck,
    output_delta: stall.output_delta,
    context_sanitation: choice.context_sanitation,
    autonomous_action: readOutput(record, ACTION),
    owner_lv3_card: readOutput(record, CARD),
    evaluation,
  };
}

export function factoryStallPreviousArtifactId(input: unknown, flag?: string): JudgmentDAGRunArtifactId | null {
  const snapshotId = readSnapshot(input).previous_run_artifact_id ?? null;
  const cliId = artifactId.optional().safeParse(flag);
  if (!cliId.success) invalidHistory('--previous-artifact-id must be a sha256 artifact ID');
  if (snapshotId && cliId.data && snapshotId !== cliId.data) invalidHistory('previous artifact references disagree');
  return cliId.data ?? snapshotId;
}
