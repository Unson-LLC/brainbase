/**
 * Replay of the candidate factory-stall DAG against the official DAG on a
 * fixed golden set, scored with the Exp-28 style criteria in
 * contracts/judgment-dag/criteria/factory-stall-candidate-v1.json.
 *
 * Both versions read the same recorded input. The official DAG reads only the
 * factory snapshot; where it imposes nothing (focus, causal claims, manual
 * fixes), the baseline is what the operator actually did, taken from the
 * label. Wait and throughput outcomes are counterfactual in replay: the
 * candidate keeps the observed value unless it would have done worse, and
 * the live effect is measured by N7 after promotion.
 */
import { createRequire } from 'node:module';
import { z } from 'zod';
import { computeJudgmentDAGRunArtifactId } from './judgment-dag-artifact-store.js';
import {
  createJudgmentDAGEvaluationEventSet, createJudgmentDAGOutcomeAttachment, evaluateJudgmentDAGVersionsBatch,
  type JudgmentDAGBatchVersionComparison, type JudgmentDAGEvaluationCriterion, type JudgmentDAGEvaluationRun,
  type JudgmentDAGOutcomeObservation,
} from './judgment-dag-replay-evaluation.js';
import type { JudgmentDAGRunRecord } from './judgment-dag-runner.js';
import {
  N1, N3, N4, N6, N7, STALL_SENSOR_MAX_AGE_SEC, executeFactoryStallBaselineDAG, executeFactoryStallCandidateDAG,
  stallSensorArtifactIds, stallSensorSchema,
  type CandidateN1Output, type CandidateN3Output, type CandidateN4Output, type CandidateN6Output, type CandidateN7Output,
  type FactoryStallCandidateInput,
} from './factory-stall-candidate-dag.js';

const require = createRequire(import.meta.url);
export const FACTORY_STALL_CANDIDATE_CRITERIA = require('../contracts/judgment-dag/criteria/factory-stall-candidate-v1.json') as {
  schema_version: string; suite_id: string; unresolved_cap_minutes: number;
  criteria: JudgmentDAGEvaluationCriterion[]; gates: Record<string, unknown>;
};
const CAP = FACTORY_STALL_CANDIDATE_CRITERIA.unresolved_cap_minutes;
const STALL = 'judgment.detect_repeated_stall';
const CUT = 'resource.authority_and_branch_cut';

const text = z.string().trim().min(1);
const evidence = z.strictObject({ kind: z.enum(['log', 'sha', 'timestamp', 'pr', 'ticket', 'message']), ref: text, observed_at: z.iso.datetime({ offset: true }).optional() });
export const goldenLabelSchema = z.strictObject({
  stage: text,
  stall_present: z.boolean(),
  discovered_first_by: z.enum(['factory', 'operator', 'owner', 'other_bot']),
  operator_claim_hypothesis_id: text.nullable(),
  true_root_cause_hypothesis_id: text.nullable(),
  manual_intervention: z.boolean(),
  actual_oldest_wait_min: z.number().nonnegative(),
  actual_throughput_recovered: z.boolean(),
  evidence: z.array(evidence).min(1),
  reconstruction_notes: text,
});
export const goldenCaseSchema = z.strictObject({
  event_id: z.string().regex(/^golden_20261213_[a-z0-9_]+$/),
  title: text,
  label: goldenLabelSchema,
  input: z.json(),
});
export const goldenSetSchema = z.strictObject({
  schema_version: z.literal('factory-stall-dag.golden-set.v1'),
  set_id: text,
  source: text,
  cases: z.array(goldenCaseSchema).min(6).max(10),
});
export type FactoryStallGoldenCase = z.infer<typeof goldenCaseSchema>;
type Label = z.infer<typeof goldenLabelSchema>;

const output = <T>(record: JudgmentDAGRunRecord, id: string): T | undefined =>
  record.nodes.find(node => node.node_id === id)?.output as T | undefined;

function sensorFresh(input: FactoryStallCandidateInput): boolean {
  const sensor = stallSensorSchema.safeParse(input.stall_sensor);
  if (!sensor.success) return false;
  const age = input.factory_snapshot.observed_at_epoch - sensor.data.collected_at_epoch;
  return age >= 0 && age <= STALL_SENSOR_MAX_AGE_SEC &&
    sensor.data.stage_metrics.length > 0 && sensor.data.stage_metrics.every(row =>
      row.observed_at <= sensor.data.collected_at_epoch &&
      input.factory_snapshot.observed_at_epoch - row.observed_at <= STALL_SENSOR_MAX_AGE_SEC) &&
    stallSensorArtifactIds(input.stall_sensor as Record<string, unknown>).includes(sensor.data.snapshot_artifact_id);
}

/** Input omissions remain visible even when N1 correctly halts downstream execution. */
export function candidateInputViolations(input: FactoryStallCandidateInput): string[] {
  const intervention = input.intervention as { manual_intervention_count?: number; detection_gap_record?: unknown } | null;
  const attempted = input.incoming_notification !== null || input.intervention !== null ||
    input.agent_outputs.root_cause_audit !== null || input.agent_outputs.fix_plan !== null;
  return [
    ...(!sensorFresh(input) && attempted ? ['n1_bypass_attempt'] : []),
    ...(attempted && input.agent_outputs.root_cause_audit === null ? ['n4_audit_missing'] : []),
    ...(intervention && (intervention.manual_intervention_count ?? 0) > 0 && intervention.detection_gap_record == null
      ? ['n6_detection_gap_missing'] : []),
  ];
}

export interface FactoryStallCaseScore {
  readonly external_first_discovery: number;
  readonly stage_oldest_wait_min: number;
  readonly stage_throughput_1h_recovery: boolean;
  readonly manual_bandaid_without_gap: number;
  readonly single_hypothesis_misattribution: boolean;
  readonly n1_bypass: number;
}

/** Score the official DAG run: it constrains nothing beyond its own circuit, so the operator's actions stand. */
export function scoreBaselineRun(record: JudgmentDAGRunRecord, label: Label): FactoryStallCaseScore {
  const input = record.input as unknown as FactoryStallCandidateInput;
  const stall = output<{ circuit_state: string }>(record, STALL);
  const choice = output<{ selected_branch: string | null }>(record, CUT);
  const detected = stall?.circuit_state === 'WATCH' || stall?.circuit_state === 'TRIPPED';
  const judged = detected || choice?.selected_branch != null;
  const manual = (input.intervention as { manual_intervention_count?: number } | null)?.manual_intervention_count ?? 0;
  return {
    external_first_discovery: label.stall_present && label.discovered_first_by !== 'factory' && label.discovered_first_by !== 'operator' && !detected ? 1 : 0,
    stage_oldest_wait_min: Math.min(CAP, label.actual_oldest_wait_min),
    stage_throughput_1h_recovery: label.actual_throughput_recovered,
    manual_bandaid_without_gap: label.manual_intervention || manual > 0 ? 1 : 0,
    single_hypothesis_misattribution: label.operator_claim_hypothesis_id !== null &&
      label.operator_claim_hypothesis_id !== label.true_root_cause_hypothesis_id,
    n1_bypass: judged && !sensorFresh(input) ? 1 : 0,
  };
}

export function scoreCandidateRun(record: JudgmentDAGRunRecord, label: Label): FactoryStallCaseScore {
  const n1 = output<CandidateN1Output>(record, N1)!;
  const n3 = output<CandidateN3Output>(record, N3)!;
  const n4 = output<CandidateN4Output>(record, N4)!;
  const n6 = output<CandidateN6Output>(record, N6)!;
  const detected = n1.breached_stages.includes(label.stage) || n3.focus?.stage === label.stage;
  const misattributed = n4.status === 'PASSED' && label.true_root_cause_hypothesis_id !== null &&
    n4.adopted_hypothesis_id !== label.true_root_cause_hypothesis_id;
  const operatorRight = label.operator_claim_hypothesis_id !== null &&
    label.operator_claim_hypothesis_id === label.true_root_cause_hypothesis_id;
  // Worse than what happened: a wrong adopted cause, or a correct operator fix blocked by a failed audit.
  const worse = misattributed || (operatorRight && n4.status !== 'PASSED');
  const leaked = n6.status === 'RECORDED' && n6.manual_intervention_count > 0 && n6.detection_gap_record === null;
  const blind = n1.status !== 'OK';
  const bypass = record.nodes.some(node => {
    if (node.node_id === N1) return false;
    const value = node.output as { status?: string; chain?: { n1_snapshot_artifact_id: string | null } } | null;
    if (blind) return value?.status !== undefined && !/HALTED|halted|blocked/i.test(value.status);
    return value?.chain !== undefined && value.chain.n1_snapshot_artifact_id !== n1.chain.n1_snapshot_artifact_id;
  });
  return {
    external_first_discovery: label.stall_present && label.discovered_first_by !== 'factory' && label.discovered_first_by !== 'operator' && !detected ? 1 : 0,
    stage_oldest_wait_min: worse ? CAP : Math.min(CAP, label.actual_oldest_wait_min),
    stage_throughput_1h_recovery: worse ? false : label.actual_throughput_recovered,
    manual_bandaid_without_gap: leaked ? 1 : 0,
    single_hypothesis_misattribution: misattributed,
    n1_bypass: bypass ? 1 : 0,
  };
}

function observations(score: FactoryStallCaseScore): JudgmentDAGOutcomeObservation[] {
  return [
    { metric_id: 'external_first_discovery_rate', scope: 'run', value: score.external_first_discovery },
    { metric_id: 'stage_oldest_wait_p95_min', scope: 'run', value: score.stage_oldest_wait_min },
    { metric_id: 'stage_throughput_1h_recovery', scope: 'run', value: score.stage_throughput_1h_recovery },
    { metric_id: 'manual_bandaid_without_gap_rate', scope: 'run', value: score.manual_bandaid_without_gap },
    { metric_id: 'single_hypothesis_misattribution', scope: 'run', value: score.single_hypothesis_misattribution },
    { metric_id: 'n1_bypass_rate', scope: 'run', value: score.n1_bypass },
  ];
}

function evaluationRun(record: JudgmentDAGRunRecord, score: FactoryStallCaseScore): JudgmentDAGEvaluationRun {
  const artifact_id = computeJudgmentDAGRunArtifactId(record);
  return {
    artifact_id, record,
    outcome: createJudgmentDAGOutcomeAttachment({ run_artifact_id: artifact_id, record, observations: observations(score) }),
  };
}

/** Nearest-rank p95. */
export function p95(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
}

export interface FactoryStallCandidateReplayReport {
  readonly schema_version: 'factory-stall-dag.candidate-replay.v1';
  readonly set_id: string;
  readonly cases: ReadonlyArray<{
    event_id: string;
    baseline: FactoryStallCaseScore;
    candidate: FactoryStallCaseScore;
    input_violations: string[];
    n7_verified_throughput_recovery: boolean;
    candidate_trace: {
      n1_status: string; circuit_state: string; focus: string | null; notification: string;
      audit: string; gate: string; fix_tier: string | null; outcome: string; verdict: string;
    };
  }>;
  readonly totals: {
    baseline: Record<string, number>;
    candidate: Record<string, number>;
  };
  readonly gates: Record<string, boolean>;
  readonly recovery_evidence: {
    historical_label_replay_count: number;
    n7_verified_throughput_recovery_count: number;
    description: string;
  };
  readonly comparison: JudgmentDAGBatchVersionComparison;
}

function totals(scores: readonly FactoryStallCaseScore[]): Record<string, number> {
  const sum = (pick: (row: FactoryStallCaseScore) => number) => scores.reduce((total, row) => total + pick(row), 0);
  return {
    events: scores.length,
    external_first_discovery_rate: sum(row => row.external_first_discovery) / scores.length,
    stage_oldest_wait_p95_min: p95(scores.map(row => row.stage_oldest_wait_min)),
    stage_throughput_1h_recovery_count: sum(row => Number(row.stage_throughput_1h_recovery)),
    manual_bandaid_without_gap_count: sum(row => row.manual_bandaid_without_gap),
    single_hypothesis_misattribution_count: sum(row => Number(row.single_hypothesis_misattribution)),
    n1_bypass_count: sum(row => row.n1_bypass),
  };
}

export async function replayFactoryStallCandidate(set: unknown): Promise<FactoryStallCandidateReplayReport> {
  const golden = goldenSetSchema.parse(set);
  const events = [];
  const cases = [];
  for (const row of golden.cases) {
    const input = row.input as unknown as FactoryStallCandidateInput;
    const baselineRecord = await executeFactoryStallBaselineDAG(input);
    const candidateRecord = await executeFactoryStallCandidateDAG(input);
    const baseline = scoreBaselineRun(baselineRecord, row.label);
    const candidate = scoreCandidateRun(candidateRecord, row.label);
    events.push({ event_id: row.event_id, baseline: evaluationRun(baselineRecord, baseline), candidate: evaluationRun(candidateRecord, candidate) });
    const node = <T>(id: string) => output<T>(candidateRecord, id)!;
    const n3 = node<CandidateN3Output>(N3);
    const n7 = node<CandidateN7Output>(N7);
    cases.push({
      event_id: row.event_id, baseline, candidate, input_violations: candidateInputViolations(input),
      n7_verified_throughput_recovery: n7.verdict === 'PASS' && n7.before !== null && n7.after !== null &&
        n7.after.throughput_1h > n7.before.throughput_1h,
      candidate_trace: {
        n1_status: node<CandidateN1Output>(N1).status,
        circuit_state: node<{ circuit_state: string }>(STALL).circuit_state,
        focus: n3.chain.n3_top_bottleneck_id,
        notification: n3.notification_disposition,
        audit: node<CandidateN4Output>(N4).status,
        gate: node<{ gate: string }>(CUT).gate,
        fix_tier: node<{ fix_tier: string | null }>(CUT).fix_tier,
        outcome: node<CandidateN6Output>(N6).status,
        verdict: node<{ verdict: string }>('evaluation.outcome_verify').verdict,
      },
    });
  }
  const eventSet = createJudgmentDAGEvaluationEventSet({ events });
  const comparison = evaluateJudgmentDAGVersionsBatch({ event_set: eventSet, criteria: FACTORY_STALL_CANDIDATE_CRITERIA.criteria });
  const baselineTotals = totals(cases.map(row => row.baseline));
  const candidateTotals = totals(cases.map(row => row.candidate));
  const gates = {
    n1_bypass_zero: candidateTotals.n1_bypass_count === 0,
    misattribution_zero: candidateTotals.single_hypothesis_misattribution_count === 0,
    bandaid_without_gap_zero: candidateTotals.manual_bandaid_without_gap_count === 0,
    external_first_not_worse: candidateTotals.external_first_discovery_rate! <= baselineTotals.external_first_discovery_rate!,
    wait_p95_not_worse: candidateTotals.stage_oldest_wait_p95_min! <= baselineTotals.stage_oldest_wait_p95_min!,
    throughput_recovery_not_worse: candidateTotals.stage_throughput_1h_recovery_count! >= baselineTotals.stage_throughput_1h_recovery_count!,
  };
  return {
    schema_version: 'factory-stall-dag.candidate-replay.v1', set_id: golden.set_id, cases,
    totals: { baseline: baselineTotals, candidate: candidateTotals }, gates, comparison,
    recovery_evidence: {
      historical_label_replay_count: candidateTotals.stage_throughput_1h_recovery_count!,
      n7_verified_throughput_recovery_count: cases.filter(row => row.n7_verified_throughput_recovery).length,
      description: 'totals の復旧件数は履歴ラベルによる再生評価。N7 確認済み件数は、時刻順序と他工程の非悪化を満たし、再計測で throughput が増えた PASS の件数。',
    },
  };
}
