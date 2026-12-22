/** N1–N3 candidate: measure, classify, select. No execution or recovery claims. */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { assertValidJudgmentDAG, type JudgmentDAG } from './judgment-dag-core.js';
import {
  executeJudgmentDAG, JudgmentDAGExecutionError, type JudgmentDAGJSONValue,
  type JudgmentDAGRunRecord, type JudgmentDAGRunRequest, type JudgmentDAGRunnerInput,
} from './judgment-dag-runner.js';
import {
  factorySnapshotSchema, detectSnapshot, selectSnapshotTop, type FactoryStallSnapshot,
} from './factory-stall-measurement.js';

const definition = createRequire(import.meta.url)(
  '../contracts/judgment-dag/candidates/factory-stall-measure-classify.v1-candidate.json',
) as JudgmentDAG;

export const N1 = 'context.normalize_factory_snapshot';
export const N2 = 'judgment.detect_repeated_stall';
export const N3 = 'decision.select_top_bottleneck';
export const STALL_SENSOR_MAX_AGE_SEC = 900;
export const INTERRUPT_REASONS = ['PRODUCTION_DOWN', 'CUSTOMER_DEADLINE', 'LV3_OWNER'] as const;
const STAGE_BREACH = 'STAGE_SENSOR_BREACH';
const HARNESS_STAGES = ['quota_stop', 'routing', 'runner_queue', 'ci_queue', 'ci_display',
  'review_dispatch', 'merge_queue', 'verify_env', 'ci_judgment', 'flow_map'];

const text = z.string().trim().min(1);
const count = z.number().int().nonnegative();
const epoch = z.number().int().nonnegative().max(8.64e12);
const artifactId = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const isoTime = z.iso.datetime({ offset: true });

// ---- harness stall-sensor (factory.stall.factory_observation.v1) ----------

const stageMetric = z.strictObject({
  stage: text,
  count,
  // The sensor uses null for no timed wait and for unmeasured throughput.
  // Missing keys remain invalid; unknown/count/timestamp guard observation coverage.
  oldest_wait_sec: z.number().nonnegative().nullable(),
  throughput_1h: z.number().nonnegative().nullable(),
  observed_at: epoch,
  oldest_subject: z.string().nullable().optional(),
  note: z.string().optional(),
  unknown: z.string().optional(),
});
const breach = z.looseObject({ stage: text });
export const stallSensorSchema = z.looseObject({
  schema_version: z.literal('factory.stall.factory_observation.v1'),
  producer: text,
  collected_at_epoch: epoch,
  errors: z.array(z.string()),
  stage_metrics: z.array(stageMetric),
  breaches: z.array(breach),
  snapshot_artifact_id: artifactId,
});
export type StallSensorObservation = z.infer<typeof stallSensorSchema>;

const sortKeys = (value: unknown): unknown => Array.isArray(value) ? value.map(sortKeys)
  : value !== null && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys((value as Record<string, unknown>)[key])]))
    : value;

/** Python json.dumps(sort_keys=True) with its default separators and ensure_ascii. */
function pythonDumps(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : JSON.stringify(value);
  if (typeof value === 'string') {
    return JSON.stringify(value).replace(/[\u007f-￿]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  }
  if (Array.isArray(value)) return `[${value.map(pythonDumps).join(', ')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${pythonDumps(key)}: ${pythonDumps(record[key])}`).join(', ')}}`;
}

const sha256 = (body: string) => `sha256:${createHash('sha256').update(body).digest('hex')}`;

/**
 * The sensor names its own body: the sha256 of the sort_keys JSON without
 * snapshot_artifact_id. Both the Python default and the compact form verify.
 */
export function stallSensorArtifactIds(sensor: Record<string, unknown>): string[] {
  const { snapshot_artifact_id: _self, ...body } = sensor;
  return [sha256(pythonDumps(body)), sha256(JSON.stringify(sortKeys(body)))];
}

export function sealStallSensor(body: Omit<StallSensorObservation, 'snapshot_artifact_id'>): StallSensorObservation {
  return { ...body, snapshot_artifact_id: stallSensorArtifactIds(body)[0]! } as StallSensorObservation;
}

const notification = z.strictObject({
  blocker_code: text,
  stage: text,
  interrupt_reason: z.enum(INTERRUPT_REASONS).nullable(),
});
const stageBinding = z.strictObject({ blocker_code: text, blocker_stage: count, stage: text });

export const candidateInputSchema = z.strictObject({
  schema_version: z.literal('factory.stall.measure_classify_input.v1'),
  factory_snapshot: z.json(),
  stall_sensor: z.json().nullable(),
  stage_bindings: z.array(stageBinding),
  incoming_notification: notification.nullable(),
});
export type FactoryStallCandidateInput = Omit<z.input<typeof candidateInputSchema>, 'factory_snapshot'> & {
  factory_snapshot: FactoryStallSnapshot;
};
type CandidateInput = z.output<typeof candidateInputSchema>;

// ---- node outputs ---------------------------------------------------------

/** The type chain every node after N1 carries. Nulls only while observation is blind. */
const chainOut = z.strictObject({
  n1_snapshot_artifact_id: artifactId.nullable(),
  n1_observed_at: isoTime.nullable(),
  n3_top_bottleneck_id: text.nullable(),
});
const focusSchema = z.strictObject({
  blocker_code: text, stage: text, source: z.enum(['top_bottleneck', 'stage_sensor', 'notification', 'interrupt']),
});
const n1Output = z.strictObject({
  status: z.enum(['OK', 'OBSERVATION_BLIND']),
  blind_reasons: z.array(text),
  chain: chainOut,
  stage_metrics: z.array(stageMetric),
  breached_stages: z.array(text),
  legacy: z.json().nullable(),
});
const cluster = z.strictObject({
  blocker_code: text,
  stage: text,
  item_count: count,
  repeat_ticks: count,
  cluster_type: z.enum(['SINGLE_OPS', 'STRUCTURAL_GAP']),
});
const n2Output = z.strictObject({
  status: z.enum(['OK', 'HALTED_OBSERVATION_BLIND']),
  chain: chainOut,
  circuit_state: z.enum(['HEALTHY', 'WATCH', 'TRIPPED', 'OBSERVATION_BLIND']),
  clusters: z.array(cluster),
  stage_metrics: z.array(stageMetric),
  breached_stages: z.array(text),
  legacy: z.json().nullable(),
});
const n3Output = z.strictObject({
  status: z.enum(['OK', 'HALTED_OBSERVATION_BLIND']),
  chain: chainOut,
  focus: focusSchema.nullable(),
  notification_disposition: z.enum(['none', 'is_top', 'accepted_no_top', 'deferred_not_top', 'interrupt_override']),
  stage_metrics: z.array(stageMetric),
  legacy: z.json().nullable(),
});
export type CandidateN1Output = z.infer<typeof n1Output>;
export type CandidateN2Output = z.infer<typeof n2Output>;
export type CandidateN3Output = z.infer<typeof n3Output>;
type ChainOut = z.infer<typeof chainOut>;
const BLIND_CHAIN: ChainOut = { n1_snapshot_artifact_id: null, n1_observed_at: null, n3_top_bottleneck_id: null };

// ---- DAG ------------------------------------------------------------------

export function buildFactoryStallCandidateDAG(scopeId: string): JudgmentDAG {
  const dag = structuredClone(definition) as { nodes: Array<{ scope: { id: string } }> } & JudgmentDAG;
  for (const node of dag.nodes) node.scope.id = scopeId;
  assertValidJudgmentDAG(dag);
  return dag;
}

export const FACTORY_STALL_CANDIDATE_DAG = buildFactoryStallCandidateDAG(definition.nodes[0]!.scope.id);

function readInput(value: unknown): CandidateInput {
  const parsed = candidateInputSchema.safeParse(value);
  if (!parsed.success) {
    throw new JudgmentDAGExecutionError('invalid_request',
      parsed.error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; '));
  }
  return parsed.data;
}

function dependency(input: JudgmentDAGRunnerInput, id: string): unknown {
  const entry = input.dependency_outputs.find(output => output.node_id === id);
  if (!entry) throw new JudgmentDAGExecutionError('runner_failed', `missing dependency output: ${id}`);
  return entry.output;
}

const legacySnapshot = z.looseObject({ observed_at: isoTime, observed_at_epoch: epoch });
const legacyDetection = z.looseObject({
  circuit_state: z.enum(['HEALTHY', 'WATCH', 'TRIPPED', 'OBSERVATION_BLIND']),
  consecutive_by_blocker: z.record(z.string(), z.looseObject({ ticks: count })),
  observations: z.array(z.looseObject({ entity_id: z.string(), blocker_code: z.string().nullable(), output_delta: z.number().nullable() })),
});
const legacyTop = z.looseObject({
  top_bottleneck: z.looseObject({ blocker_code: text, blocker_stage: count }).nullable(),
});
const entityStage = z.looseObject({
  factory_snapshot: z.looseObject({ entities: z.array(z.looseObject({ entity_id: z.string(), blocker_stage: count.nullish() })) }),
});

function stageOf(raw: CandidateInput, code: string, blockerStage: number): string {
  return raw.stage_bindings.find(row => row.blocker_code === code && row.blocker_stage === blockerStage)?.stage ??
    `blocker_stage:${blockerStage}`;
}

export const focusId = (code: string, stage: string) => `${code}@${stage}`;
const byStage = (a: { stage: string }, b: { stage: string }) => a.stage < b.stage ? -1 : a.stage > b.stage ? 1 : 0;

function runN1(raw: CandidateInput, input: JudgmentDAGRunnerInput): CandidateN1Output {
  const snapshot = factorySnapshotSchema.parse(raw.factory_snapshot);
  const reasons: string[] = snapshot.source_errors.length ? ['factory_snapshot_errors'] : [];
  const sensor = raw.stall_sensor === null ? null : stallSensorSchema.safeParse(raw.stall_sensor);
  if (sensor === null) reasons.push('stall_sensor_missing');
  else if (!sensor.success) reasons.push('stall_sensor_invalid');
  else {
    if (sensor.data.errors.length > 0) reasons.push('stall_sensor_errors');
    const stages = new Set(sensor.data.stage_metrics.map(row => row.stage));
    if (stages.size !== sensor.data.stage_metrics.length) reasons.push('duplicate_stage');
    if (sensor.data.breaches.some(row => !stages.has(row.stage))) reasons.push('breach_stage_missing');
    if (sensor.data.producer === 'harness/scripts/flow-map/stall/stall_sensor.py' &&
        HARNESS_STAGES.some(stage => !stages.has(stage))) reasons.push('harness_stage_missing');
    if (sensor.data.stage_metrics.some(row => row.unknown !== undefined)) reasons.push('stage_metric_unknown');
    const age = snapshot.observed_at_epoch - sensor.data.collected_at_epoch;
    if (age < 0) reasons.push('stall_sensor_from_future');
    if (age > STALL_SENSOR_MAX_AGE_SEC) reasons.push('stall_sensor_stale');
    if (sensor.data.stage_metrics.length === 0) reasons.push('stage_metrics_empty');
    if (sensor.data.stage_metrics.some(row => snapshot.observed_at_epoch - row.observed_at > STALL_SENSOR_MAX_AGE_SEC ||
        row.observed_at > sensor.data.collected_at_epoch)) reasons.push('stage_metric_stale');
    if (!stallSensorArtifactIds(raw.stall_sensor as Record<string, unknown>).includes(sensor.data.snapshot_artifact_id)) {
      reasons.push('snapshot_artifact_id_mismatch');
    }
  }
  if (reasons.length || !sensor?.success) {
    return n1Output.parse({
      status: 'OBSERVATION_BLIND', blind_reasons: reasons, chain: BLIND_CHAIN,
      stage_metrics: [], breached_stages: [], legacy: null,
    });
  }
  return n1Output.parse({
    status: 'OK', blind_reasons: [],
    chain: { n1_snapshot_artifact_id: sensor.data.snapshot_artifact_id, n1_observed_at: snapshot.observed_at, n3_top_bottleneck_id: null },
    stage_metrics: [...sensor.data.stage_metrics].sort(byStage),
    breached_stages: [...new Set(sensor.data.breaches.map(row => row.stage))].sort(),
    legacy: snapshot,
  });
}

function runN2(raw: CandidateInput, input: JudgmentDAGRunnerInput): CandidateN2Output {
  const n1 = n1Output.parse(dependency(input, N1));
  if (n1.status !== 'OK') {
    return {
      status: 'HALTED_OBSERVATION_BLIND', chain: BLIND_CHAIN, circuit_state: 'OBSERVATION_BLIND',
      clusters: [], stage_metrics: [], breached_stages: [], legacy: null,
    };
  }
  const detection = detectSnapshot(factorySnapshotSchema.parse(raw.factory_snapshot), input.dag);
  const parsed = legacyDetection.parse(detection);
  const entities = entityStage.parse(raw).factory_snapshot.entities;
  const groups = new Map<string, { blocker_code: string; stage: string; item_count: number; repeat_ticks: number }>();
  for (const row of parsed.observations) {
    if (row.blocker_code === null || row.output_delta !== 0) continue;
    const blockerStage = entities.find(entity => entity.entity_id === row.entity_id)?.blocker_stage;
    if (blockerStage == null) continue;
    const stage = stageOf(raw, row.blocker_code, blockerStage);
    const key = focusId(row.blocker_code, stage);
    const group = groups.get(key) ?? {
      blocker_code: row.blocker_code, stage, item_count: 0,
      repeat_ticks: parsed.consecutive_by_blocker[row.blocker_code]?.ticks ?? 1,
    };
    group.item_count += 1;
    groups.set(key, group);
  }
  for (const stage of n1.breached_stages) {
    const metric = n1.stage_metrics.find(row => row.stage === stage);
    const key = focusId(STAGE_BREACH, stage);
    if (!groups.has(key)) groups.set(key, { blocker_code: STAGE_BREACH, stage, item_count: metric?.count ?? 0, repeat_ticks: 1 });
  }
  const clusters = [...groups.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, row]) => ({
    ...row, cluster_type: row.item_count >= 2 || row.repeat_ticks >= 2 ? 'STRUCTURAL_GAP' as const : 'SINGLE_OPS' as const,
  }));
  // A sensor breach is never HEALTHY, even when no entity is tracked yet.
  const circuit = parsed.circuit_state === 'HEALTHY' && n1.breached_stages.length > 0 ? 'WATCH' : parsed.circuit_state;
  return n2Output.parse({
    status: 'OK', chain: n1.chain, circuit_state: circuit, clusters,
    stage_metrics: n1.stage_metrics, breached_stages: n1.breached_stages, legacy: detection,
  });
}

function runN3(raw: CandidateInput, input: JudgmentDAGRunnerInput): CandidateN3Output {
  const n2 = n2Output.parse(dependency(input, N2));
  if (n2.status !== 'OK') {
    return { status: 'HALTED_OBSERVATION_BLIND', chain: BLIND_CHAIN, focus: null, notification_disposition: 'none', stage_metrics: [], legacy: null };
  }
  const decision = selectSnapshotTop(factorySnapshotSchema.parse(raw.factory_snapshot), n2.legacy as ReturnType<typeof detectSnapshot>);
  const top = legacyTop.parse(decision).top_bottleneck;
  let focus: CandidateN3Output['focus'] = top
    ? { blocker_code: top.blocker_code, stage: stageOf(raw, top.blocker_code, top.blocker_stage), source: 'top_bottleneck' }
    : null;
  if (!focus) {
    // No tracked entity tripped: the breached stage with the largest wait is the bottleneck.
    const breached = n2.stage_metrics.filter(row => n2.breached_stages.includes(row.stage))
      .sort((a, b) => (b.oldest_wait_sec ?? 0) * Math.max(1, b.count) - (a.oldest_wait_sec ?? 0) * Math.max(1, a.count) || byStage(a, b));
    if (breached[0]) focus = { blocker_code: STAGE_BREACH, stage: breached[0].stage, source: 'stage_sensor' };
  }
  const notice = raw.incoming_notification;
  let disposition: CandidateN3Output['notification_disposition'] = 'none';
  if (notice) {
    if (focus && notice.blocker_code === focus.blocker_code && notice.stage === focus.stage) disposition = 'is_top';
    else if (!focus) {
      // Nothing is stalled above it, so the notification does not displace a bottleneck.
      disposition = 'accepted_no_top';
      focus = { blocker_code: notice.blocker_code, stage: notice.stage, source: 'notification' };
    } else if (notice.interrupt_reason !== null) {
      disposition = 'interrupt_override';
      focus = { blocker_code: notice.blocker_code, stage: notice.stage, source: 'interrupt' };
    } else disposition = 'deferred_not_top';
  }
  return n3Output.parse({
    status: 'OK', chain: { ...n2.chain, n3_top_bottleneck_id: focus ? focusId(focus.blocker_code, focus.stage) : null },
    focus, notification_disposition: disposition, stage_metrics: n2.stage_metrics, legacy: decision,
  });
}

export function createFactoryStallCandidateRunners(): JudgmentDAGRunRequest['runners'] {
  const run = (input: JudgmentDAGRunnerInput): JudgmentDAGJSONValue => {
    const raw = readInput(input.input);
    switch (input.node.id) {
      case N1: return runN1(raw, input) as JudgmentDAGJSONValue;
      case N2: return runN2(raw, input) as JudgmentDAGJSONValue;
      case N3: return runN3(raw, input) as JudgmentDAGJSONValue;
      default: throw new JudgmentDAGExecutionError('runner_failed', `unexpected candidate node: ${input.node.id}`);
    }
  };
  const registration = { version: 'factory-stall-candidate-plan.v1', run };
  return { deterministic: registration, agent: registration, human: registration };
}

const runId = (prefix: string, input: unknown) =>
  `${prefix}-${createHash('sha256').update(JSON.stringify(sortKeys(input))).digest('hex').slice(0, 32)}`;

export async function executeFactoryStallCandidateDAG(input: FactoryStallCandidateInput): Promise<JudgmentDAGRunRecord> {
  const raw = readInput(input);
  if (legacySnapshot.extend({ previous_run_artifact_id: z.unknown().optional() }).parse(raw.factory_snapshot).previous_run_artifact_id != null) {
    throw new JudgmentDAGExecutionError('invalid_request', 'the candidate DAG replays one tick without history');
  }
  return executeJudgmentDAG({
    run_id: runId('factory-stall-candidate', raw), dag: FACTORY_STALL_CANDIDATE_DAG, input: raw as JudgmentDAGJSONValue,
    runners: createFactoryStallCandidateRunners(),
  });
}
