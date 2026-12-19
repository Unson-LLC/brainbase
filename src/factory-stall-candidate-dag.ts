/**
 * Candidate factory-stall Judgment DAG (2026-12-13.1-candidate).
 *
 * The candidate keeps the official FACTORY_STALL_RECOVERY_DAG nodes and
 * reuses its runners for detection, top-bottleneck selection and the
 * Branch Cut. It only adds the ordering the operator must follow when a
 * stall is repaired:
 *
 *   N1 a fresh, verified stall-sensor snapshot is required (else OBSERVATION_BLIND)
 *   N2 each blocker_code x stage cluster is SINGLE_OPS or STRUCTURAL_GAP
 *   N3 a notification cannot replace the top bottleneck without an interrupt reason
 *   N4 at least two competing root-cause hypotheses with primary evidence (agent + Zod)
 *   N5 a fix tier, delete -> config -> code (agent + Zod)
 *   N6 a manual intervention carries its detection gap record
 *   N7 only a 30-120 min stall-sensor re-measurement can pass
 *
 * N4, N5 and N6 inputs must name the N1 snapshot and the N3 top bottleneck,
 * so N1 cannot be skipped. The only LLM structured outputs are N4 and N5;
 * they are recorded in the run input and validated here, never generated.
 * This module is not wired into production: promotion needs owner approval.
 */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { assertValidJudgmentDAG, type JudgmentDAG } from './judgment-dag-core.js';
import {
  executeJudgmentDAG, JudgmentDAGExecutionError, type JudgmentDAGJSONValue,
  type JudgmentDAGRunRecord, type JudgmentDAGRunRequest, type JudgmentDAGRunnerInput,
} from './judgment-dag-runner.js';
import {
  FACTORY_STALL_RECOVERY_DAG, createFactoryStallJudgmentDAGRunners, type FactoryStallSnapshot,
} from './factory-stall-judgment-dag.js';

const definition = createRequire(import.meta.url)(
  '../contracts/judgment-dag/candidates/factory-stall-recovery.v2-candidate.json',
) as JudgmentDAG;

export const N1 = 'context.normalize_factory_snapshot';
export const N2 = 'judgment.detect_repeated_stall';
export const N3 = 'decision.select_top_bottleneck';
export const N4 = 'judgment.competing_root_cause_audit';
export const N5 = 'resource.authority_and_branch_cut';
const ACTION = 'execution.autonomous_action';
const CARD = 'execution.owner_lv3_card';
export const N6 = 'execution.outcome_record';
export const N7 = 'evaluation.outcome_verify';

export const STALL_SENSOR_MAX_AGE_SEC = 900;
export const REMEASUREMENT_MIN_SEC = 1800;
export const REMEASUREMENT_MAX_SEC = 7200;
export const INTERRUPT_REASONS = ['PRODUCTION_DOWN', 'CUSTOMER_DEADLINE', 'LV3_OWNER'] as const;
export const FIX_TIERS = ['TIER_1_DELETE', 'TIER_2_CONFIG', 'TIER_3_CODE'] as const;
const STAGE_BREACH = 'STAGE_SENSOR_BREACH';

const text = z.string().trim().min(1);
const count = z.number().int().nonnegative();
const epoch = z.number().int().nonnegative().max(8.64e12);
const artifactId = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const isoTime = z.iso.datetime({ offset: true });

// ---- harness stall-sensor (factory.stall.factory_observation.v1) ----------

const stageMetric = z.strictObject({
  stage: text,
  count,
  oldest_wait_sec: z.number().nonnegative(),
  throughput_1h: z.number().nonnegative(),
  observed_at: epoch,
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
type StageMetric = z.infer<typeof stageMetric>;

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

// ---- recorded agent outputs (N4, N5) and the intervention (N6) ------------

const chain = {
  n1_snapshot_artifact_id: artifactId,
  n1_observed_at: isoTime,
  n3_top_bottleneck_id: text,
};
const evidenceRef = z.strictObject({
  kind: z.enum(['log', 'sha', 'timestamp']),
  ref: text,
  observed_at: isoTime.optional(),
}).superRefine((value, ctx) => {
  if (value.kind === 'timestamp' && !isoTime.safeParse(value.ref).success && value.observed_at === undefined) {
    ctx.addIssue({ code: 'custom', message: 'timestamp evidence needs an ISO timestamp ref or observed_at' });
  }
});
const hypothesis = z.strictObject({
  hypothesis_id: text,
  claim: text,
  evidence_refs: z.array(evidenceRef).min(1),
  status: z.enum(['adopted', 'rejected']),
  rejection_reason: text.optional(),
});
export const rootCauseAuditSchema = z.strictObject({
  ...chain,
  hypotheses: z.array(hypothesis).min(2),
  adopted_hypothesis_id: text,
}).superRefine((value, ctx) => {
  const ids = value.hypotheses.map(row => row.hypothesis_id);
  const claims = value.hypotheses.map(row => row.claim.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase());
  const adopted = value.hypotheses.filter(row => row.status === 'adopted');
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'hypothesis ids must be unique' });
  if (new Set(claims).size !== claims.length) ctx.addIssue({ code: 'custom', message: 'hypothesis claims must be distinct' });
  if (adopted.length !== 1 || adopted[0]!.hypothesis_id !== value.adopted_hypothesis_id) {
    ctx.addIssue({ code: 'custom', message: 'exactly one hypothesis must be adopted and match adopted_hypothesis_id' });
  }
  for (const row of value.hypotheses) {
    if (row.status === 'rejected' && row.rejection_reason === undefined) {
      ctx.addIssue({ code: 'custom', path: ['hypotheses', row.hypothesis_id], message: 'a rejected hypothesis needs rejection_reason' });
    }
    if (row.status === 'adopted' && row.rejection_reason !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['hypotheses', row.hypothesis_id], message: 'the adopted hypothesis has no rejection_reason' });
    }
  }
});
export const fixPlanSchema = z.strictObject({
  ...chain,
  fix_tier: z.enum(FIX_TIERS),
  summary: text,
  why_not_delete: text.optional(),
  why_not_config: text.optional(),
  impact_scope: z.array(text).optional(),
}).superRefine((value, ctx) => {
  if (value.fix_tier !== 'TIER_1_DELETE' && value.why_not_delete === undefined) {
    ctx.addIssue({ code: 'custom', message: 'TIER_2 and TIER_3 need why_not_delete' });
  }
  if (value.fix_tier === 'TIER_3_CODE' && (value.why_not_config === undefined || !value.impact_scope?.length)) {
    ctx.addIssue({ code: 'custom', message: 'TIER_3_CODE needs why_not_delete, why_not_config and impact_scope' });
  }
});
const detectionGap = z.strictObject({
  gap_id: text,
  missed_signal: text,
  why_not_detected: text,
  follow_up_ref: text,
});
export const interventionSchema = z.strictObject({
  ...chain,
  applied_at_epoch: epoch,
  manual_intervention_count: count,
  detection_gap_record: detectionGap.nullable(),
  merged_sha: z.string().regex(/^[0-9a-f]{7,40}$/).nullable(),
  pr_url: text.nullable(),
});

const notification = z.strictObject({
  blocker_code: text,
  stage: text,
  interrupt_reason: z.enum(INTERRUPT_REASONS).nullable(),
});
const stageBinding = z.strictObject({ blocker_code: text, blocker_stage: count, stage: text });

export const candidateInputSchema = z.strictObject({
  schema_version: z.literal('factory.stall.candidate_input.v1'),
  factory_snapshot: z.json(),
  stall_sensor: z.json().nullable(),
  stage_bindings: z.array(stageBinding),
  incoming_notification: notification.nullable(),
  agent_outputs: z.strictObject({ root_cause_audit: z.json().nullable(), fix_plan: z.json().nullable() }),
  intervention: z.json().nullable(),
  remeasurement: z.json().nullable(),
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
const n4Output = z.strictObject({
  status: z.enum(['PASSED', 'NOT_REQUIRED', 'FAILED_CLOSED', 'HALTED_OBSERVATION_BLIND']),
  chain: chainOut,
  reasons: z.array(text),
  adopted_hypothesis_id: text.nullable(),
  hypothesis_count: count,
});
const n5Output = z.strictObject({
  gate: z.enum(['open', 'closed', 'not_required']),
  chain: chainOut,
  closed_reasons: z.array(text),
  fix_tier: z.enum(FIX_TIERS).nullable(),
  focus: focusSchema.nullable(),
  stage_metrics: z.array(stageMetric),
  legacy: z.json().nullable(),
});
const n6Output = z.strictObject({
  status: z.enum(['RECORDED', 'NO_INTERVENTION', 'REJECTED_BANDAID_WITHOUT_GAP', 'REJECTED_CHAIN_MISMATCH', 'REJECTED_TEMPORAL_ORDER', 'HALTED_OBSERVATION_BLIND']),
  chain: chainOut,
  manual_intervention_count: count,
  detection_gap_record: detectionGap.nullable(),
  applied_at_epoch: epoch.nullable(),
  merged_sha: z.string().nullable(),
  pr_url: z.string().nullable(),
  focus: focusSchema.nullable(),
  stage_metrics: z.array(stageMetric),
  action: z.json(),
  card: z.json(),
});
const n7Output = z.strictObject({
  verdict: z.enum(['PASS', 'FAIL', 'PENDING_REMEASUREMENT', 'NOT_APPLICABLE', 'HALTED_OBSERVATION_BLIND']),
  chain: chainOut,
  reasons: z.array(text),
  target_stage: text.nullable(),
  before: stageMetric.nullable(),
  after: stageMetric.nullable(),
  regressed_stages: z.array(text),
});
export type CandidateN1Output = z.infer<typeof n1Output>;
export type CandidateN2Output = z.infer<typeof n2Output>;
export type CandidateN3Output = z.infer<typeof n3Output>;
export type CandidateN4Output = z.infer<typeof n4Output>;
export type CandidateN5Output = z.infer<typeof n5Output>;
export type CandidateN6Output = z.infer<typeof n6Output>;
export type CandidateN7Output = z.infer<typeof n7Output>;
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

const legacyRunners = createFactoryStallJudgmentDAGRunners();
const legacyRun = legacyRunners.deterministic!.run as (input: JudgmentDAGRunnerInput) => JudgmentDAGJSONValue;

function dependency(input: JudgmentDAGRunnerInput, id: string): unknown {
  const entry = input.dependency_outputs.find(output => output.node_id === id);
  if (!entry) throw new JudgmentDAGExecutionError('runner_failed', `missing dependency output: ${id}`);
  return entry.output;
}

/** Run an official node on the factory snapshot with the official outputs of its dependencies. */
function legacy(input: JudgmentDAGRunnerInput, raw: CandidateInput, node: string): JudgmentDAGJSONValue {
  const legacyNode = FACTORY_STALL_RECOVERY_DAG.nodes.find(row => row.id === node)!;
  return legacyRun({
    ...input,
    dag: FACTORY_STALL_RECOVERY_DAG,
    node: { ...legacyNode, scope: input.node.scope },
    input: raw.factory_snapshot,
    dependency_outputs: input.dependency_outputs.flatMap(row => {
      const output = row.output as { legacy?: JudgmentDAGJSONValue } | null;
      return output && typeof output === 'object' && 'legacy' in output && output.legacy != null
        ? [{ node_id: row.node_id, output: output.legacy }] : [];
    }),
  });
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
  const snapshot = legacySnapshot.parse(raw.factory_snapshot);
  const reasons: string[] = [];
  const sensor = raw.stall_sensor === null ? null : stallSensorSchema.safeParse(raw.stall_sensor);
  if (sensor === null) reasons.push('stall_sensor_missing');
  else if (!sensor.success) reasons.push('stall_sensor_invalid');
  else {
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
    legacy: legacy(input, raw, N1),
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
  const detection = legacy(input, raw, N2);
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
  const decision = legacy(input, raw, N3);
  const top = legacyTop.parse(decision).top_bottleneck;
  let focus: CandidateN3Output['focus'] = top
    ? { blocker_code: top.blocker_code, stage: stageOf(raw, top.blocker_code, top.blocker_stage), source: 'top_bottleneck' }
    : null;
  if (!focus) {
    // No tracked entity tripped: the breached stage with the largest wait is the bottleneck.
    const breached = n2.stage_metrics.filter(row => n2.breached_stages.includes(row.stage))
      .sort((a, b) => b.oldest_wait_sec * Math.max(1, b.count) - a.oldest_wait_sec * Math.max(1, a.count) || byStage(a, b));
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

type Chain = { n1_snapshot_artifact_id: string; n1_observed_at: string; n3_top_bottleneck_id: string };
function chainMismatch(value: Chain, chain: ChainOut): string[] {
  const reasons: string[] = [];
  if (value.n1_snapshot_artifact_id !== chain.n1_snapshot_artifact_id) reasons.push('n1_snapshot_artifact_id_mismatch');
  if (value.n1_observed_at !== chain.n1_observed_at) reasons.push('n1_observed_at_mismatch');
  if (value.n3_top_bottleneck_id !== chain.n3_top_bottleneck_id) reasons.push('n3_top_bottleneck_id_mismatch');
  return reasons;
}

const issues = (error: z.ZodError) => error.issues.map(issue => `schema:${issue.path.join('.') || 'value'}:${issue.message}`);

function runN4(raw: CandidateInput, input: JudgmentDAGRunnerInput): CandidateN4Output {
  const n3 = n3Output.parse(dependency(input, N3));
  const closed = (reasons: string[], hypothesis_count = 0): CandidateN4Output =>
    ({ status: 'FAILED_CLOSED', chain: n3.chain, reasons, adopted_hypothesis_id: null, hypothesis_count });
  if (n3.status !== 'OK') {
    return { status: 'HALTED_OBSERVATION_BLIND', chain: BLIND_CHAIN, reasons: [], adopted_hypothesis_id: null, hypothesis_count: 0 };
  }
  const audit = raw.agent_outputs.root_cause_audit;
  if (n3.chain.n3_top_bottleneck_id === null) {
    return audit === null
      ? { status: 'NOT_REQUIRED', chain: n3.chain, reasons: [], adopted_hypothesis_id: null, hypothesis_count: 0 }
      : closed(['audit_without_top_bottleneck']);
  }
  if (audit === null) return closed(['root_cause_audit_missing']);
  const parsed = rootCauseAuditSchema.safeParse(audit);
  if (!parsed.success) return closed(issues(parsed.error));
  const decidedAt = Date.parse(n3.chain.n1_observed_at!);
  const late = parsed.data.hypotheses.some(row => row.evidence_refs.some(ref =>
    (ref.observed_at !== undefined && Date.parse(ref.observed_at) > decidedAt) ||
    (ref.kind === 'timestamp' && isoTime.safeParse(ref.ref).success && Date.parse(ref.ref) > decidedAt)));
  const mismatch = [...chainMismatch(parsed.data, n3.chain), ...(late ? ['evidence_after_n1_observed_at'] : [])];
  if (mismatch.length) return closed(mismatch, parsed.data.hypotheses.length);
  return {
    status: 'PASSED', chain: n3.chain, reasons: [],
    adopted_hypothesis_id: parsed.data.adopted_hypothesis_id, hypothesis_count: parsed.data.hypotheses.length,
  };
}

function runN5(raw: CandidateInput, input: JudgmentDAGRunnerInput): CandidateN5Output {
  const n3 = n3Output.parse(dependency(input, N3));
  const n4 = n4Output.parse(dependency(input, N4));
  if (n3.status !== 'OK') {
    return { gate: 'closed', chain: BLIND_CHAIN, closed_reasons: ['observation_blind'], fix_tier: null, focus: null, stage_metrics: [], legacy: null };
  }
  const choice = legacy(input, raw, N5);
  const base = { chain: n3.chain, focus: n3.focus, stage_metrics: n3.stage_metrics, legacy: choice };
  const reasons: string[] = [];
  if (n3.notification_disposition === 'interrupt_override') reasons.push('interrupt_focus_is_handled_manually');
  if (n3.chain.n3_top_bottleneck_id === null) {
    if (raw.agent_outputs.fix_plan !== null) reasons.push('fix_plan_without_top_bottleneck');
    return n5Output.parse({ ...base, gate: reasons.length ? 'closed' : 'not_required', closed_reasons: reasons, fix_tier: null });
  }
  if (n4.status !== 'PASSED') reasons.push(`root_cause_audit_${n4.status.toLowerCase()}`);
  let tier: CandidateN5Output['fix_tier'] = null;
  if (raw.agent_outputs.fix_plan === null) reasons.push('fix_plan_missing');
  else {
    const plan = fixPlanSchema.safeParse(raw.agent_outputs.fix_plan);
    if (!plan.success) reasons.push(...issues(plan.error));
    else {
      tier = plan.data.fix_tier;
      reasons.push(...chainMismatch(plan.data, n3.chain));
    }
  }
  return n5Output.parse({ ...base, gate: reasons.length ? 'closed' : 'open', closed_reasons: reasons, fix_tier: tier });
}

function runGated(raw: CandidateInput, input: JudgmentDAGRunnerInput, node: typeof ACTION | typeof CARD): JudgmentDAGJSONValue {
  const n5 = n5Output.parse(dependency(input, N5));
  if (n5.legacy === null) return { status: 'halted_observation_blind' };
  if (n5.gate === 'closed') return { status: 'blocked_fail_closed', reasons: n5.closed_reasons };
  return legacy(input, raw, node);
}

/** Second-resolution timestamps may coincide, but no baseline may follow the intervention. */
function baselinePrecedesIntervention(
  chain: CandidateN6Output['chain'], metrics: CandidateN6Output['stage_metrics'], appliedAt: number | null,
): boolean {
  if (appliedAt === null || chain.n1_observed_at === null || metrics.length === 0) return false;
  const baselineAt = Date.parse(chain.n1_observed_at) / 1000;
  return baselineAt <= appliedAt && metrics.every(row => row.observed_at <= baselineAt && row.observed_at <= appliedAt);
}

function runN6(raw: CandidateInput, input: JudgmentDAGRunnerInput): CandidateN6Output {
  const n5 = n5Output.parse(dependency(input, N5));
  const base = {
    chain: n5.chain, focus: n5.focus, stage_metrics: n5.stage_metrics,
    action: dependency(input, ACTION) as JudgmentDAGJSONValue, card: dependency(input, CARD) as JudgmentDAGJSONValue,
    applied_at_epoch: null, merged_sha: null, pr_url: null, manual_intervention_count: 0, detection_gap_record: null,
  };
  if (n5.legacy === null) return n6Output.parse({ ...base, status: 'HALTED_OBSERVATION_BLIND' });
  if (raw.intervention === null) return n6Output.parse({ ...base, status: 'NO_INTERVENTION' });
  const record = interventionSchema.safeParse(raw.intervention);
  if (!record.success) {
    throw new JudgmentDAGExecutionError('runner_failed', `intervention record: ${issues(record.error).join('; ')}`);
  }
  const fields = {
    ...base, manual_intervention_count: record.data.manual_intervention_count,
    detection_gap_record: record.data.detection_gap_record, applied_at_epoch: record.data.applied_at_epoch,
    merged_sha: record.data.merged_sha, pr_url: record.data.pr_url,
  };
  if (chainMismatch(record.data, n5.chain).length) return n6Output.parse({ ...fields, status: 'REJECTED_CHAIN_MISMATCH' });
  if (!baselinePrecedesIntervention(n5.chain, n5.stage_metrics, record.data.applied_at_epoch)) {
    return n6Output.parse({ ...fields, status: 'REJECTED_TEMPORAL_ORDER' });
  }
  if (record.data.manual_intervention_count > 0 && record.data.detection_gap_record === null) {
    return n6Output.parse({ ...fields, status: 'REJECTED_BANDAID_WITHOUT_GAP' });
  }
  return n6Output.parse({ ...fields, status: 'RECORDED' });
}

function runN7(raw: CandidateInput, input: JudgmentDAGRunnerInput): CandidateN7Output {
  const n6 = n6Output.parse(dependency(input, N6));
  const stage = n6.focus?.stage ?? null;
  const empty = { chain: n6.chain, target_stage: stage, before: null, after: null, regressed_stages: [] };
  if (n6.status === 'HALTED_OBSERVATION_BLIND') return { ...empty, verdict: 'HALTED_OBSERVATION_BLIND', reasons: [] };
  if (n6.status === 'NO_INTERVENTION') return { ...empty, verdict: 'NOT_APPLICABLE', reasons: ['no_intervention'] };
  if (n6.status !== 'RECORDED') return { ...empty, verdict: 'FAIL', reasons: [n6.status.toLowerCase()] };
  if (!baselinePrecedesIntervention(n6.chain, n6.stage_metrics, n6.applied_at_epoch)) {
    return { ...empty, verdict: 'FAIL', reasons: ['invalid_baseline_intervention_order'] };
  }
  if (stage === null) return { ...empty, verdict: 'NOT_APPLICABLE', reasons: ['no_target_stage'] };
  const before = n6.stage_metrics.find(row => row.stage === stage) ?? null;
  const pending = (reason: string): CandidateN7Output => ({ ...empty, before, verdict: 'PENDING_REMEASUREMENT', reasons: [reason] });
  // A merge is recorded, but it never passes on its own.
  if (raw.remeasurement === null) return pending(n6.merged_sha ? 'merged_without_remeasurement' : 'remeasurement_missing');
  const sensor = stallSensorSchema.safeParse(raw.remeasurement);
  if (!sensor.success) return pending('remeasurement_invalid');
  if (!stallSensorArtifactIds(raw.remeasurement as Record<string, unknown>).includes(sensor.data.snapshot_artifact_id)) {
    return pending('remeasurement_artifact_id_mismatch');
  }
  const elapsed = sensor.data.collected_at_epoch - n6.applied_at_epoch!;
  if (elapsed < REMEASUREMENT_MIN_SEC || elapsed > REMEASUREMENT_MAX_SEC) return pending('remeasurement_outside_30_120_min');
  // The collection envelope cannot make older measurements post-intervention evidence.
  if (sensor.data.stage_metrics.some(row => {
    const measuredAfter = row.observed_at - n6.applied_at_epoch!;
    return measuredAfter < REMEASUREMENT_MIN_SEC || measuredAfter > REMEASUREMENT_MAX_SEC ||
      row.observed_at > sensor.data.collected_at_epoch;
  })) return pending('stage_measurement_outside_30_120_min_or_after_collection');
  const after = sensor.data.stage_metrics.find(row => row.stage === stage) ?? null;
  if (!before || !after) return pending('target_stage_not_measured');
  if (n6.stage_metrics.some(prior => !sensor.data.stage_metrics.some(row => row.stage === prior.stage))) {
    return pending('baseline_stage_not_remeasured');
  }
  const recovered = after.oldest_wait_sec < before.oldest_wait_sec || after.throughput_1h > before.throughput_1h;
  const regressed = sensor.data.stage_metrics.filter(row => {
    if (row.stage === stage) return false;
    const prior = n6.stage_metrics.find(old => old.stage === row.stage);
    return prior !== undefined && (row.oldest_wait_sec > prior.oldest_wait_sec || row.throughput_1h < prior.throughput_1h);
  }).map(row => row.stage).sort();
  const reasons = [...(recovered ? [] : ['target_stage_not_recovered']), ...regressed.map(row => `regressed:${row}`)];
  return n7Output.parse({
    ...empty, verdict: recovered && regressed.length === 0 ? 'PASS' : 'FAIL', reasons, before, after, regressed_stages: regressed,
  });
}

export function createFactoryStallCandidateRunners(): JudgmentDAGRunRequest['runners'] {
  const run = (input: JudgmentDAGRunnerInput): JudgmentDAGJSONValue => {
    const raw = readInput(input.input);
    switch (input.node.id) {
      case N1: return runN1(raw, input) as JudgmentDAGJSONValue;
      case N2: return runN2(raw, input) as JudgmentDAGJSONValue;
      case N3: return runN3(raw, input) as JudgmentDAGJSONValue;
      case N4: return runN4(raw, input) as JudgmentDAGJSONValue;
      case N5: return runN5(raw, input) as JudgmentDAGJSONValue;
      case ACTION: return runGated(raw, input, ACTION);
      case CARD: return runGated(raw, input, CARD);
      case N6: return runN6(raw, input) as JudgmentDAGJSONValue;
      case N7: return runN7(raw, input) as JudgmentDAGJSONValue;
      default: throw new JudgmentDAGExecutionError('runner_failed', `unexpected candidate node: ${input.node.id}`);
    }
  };
  const registration = { version: 'factory-stall-candidate-plan.v1', run };
  return { deterministic: registration, agent: registration, human: registration };
}

/** The official runners on the same recorded input, for baseline replay. */
export function createFactoryStallBaselineRunners(): JudgmentDAGRunRequest['runners'] {
  const run = (input: JudgmentDAGRunnerInput): JudgmentDAGJSONValue =>
    legacyRun({ ...input, input: readInput(input.input).factory_snapshot });
  const registration = { version: 'factory-stall-plan.v1+candidate-input', run };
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

export async function executeFactoryStallBaselineDAG(input: FactoryStallCandidateInput): Promise<JudgmentDAGRunRecord> {
  const raw = readInput(input);
  return executeJudgmentDAG({
    run_id: runId('factory-stall-baseline', raw), dag: FACTORY_STALL_RECOVERY_DAG, input: raw as JudgmentDAGJSONValue,
    runners: createFactoryStallBaselineRunners(),
  });
}
