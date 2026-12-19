import { describe, expect, it } from 'vitest';
import golden from '../contracts/judgment-dag/regression/factory-stall-golden-2026-12-13.json';
import criteria from '../contracts/judgment-dag/criteria/factory-stall-candidate-v1.json';
import officialDag from '../contracts/judgment-dag/factory-stall-recovery.v1.json';
import {
  FACTORY_STALL_CANDIDATE_DAG, N1, N2, N3, N4, N5, N6, N7,
  createFactoryStallCandidateRunners, executeFactoryStallCandidateDAG, focusId, sealStallSensor, stallSensorArtifactIds,
  type FactoryStallCandidateInput,
} from '../src/factory-stall-candidate-dag.js';
import { candidateInputViolations, goldenSetSchema, p95, replayFactoryStallCandidate, scoreBaselineRun } from '../src/factory-stall-candidate-eval.js';
import type { JudgmentDAGRunRecord, JudgmentDAGRunnerInput } from '../src/judgment-dag-runner.js';

type Input = FactoryStallCandidateInput;
type Json = Record<string, any>;

const caseInput = (suffix: string): Input =>
  structuredClone(golden.cases.find(row => row.event_id.endsWith(suffix))!.input) as unknown as Input;
const out = (record: JudgmentDAGRunRecord, id: string): Json => record.nodes.find(node => node.node_id === id)!.output as Json;
const run = (input: Input) => executeFactoryStallCandidateDAG(input);

/** g2: a fresh sensor, an accepted audit, a TIER_3 plan and a recorded fix. */
const g2 = () => caseInput('g2_31095_sender_swap_misattribution');
const appliedAt = (input: Input) => (input.intervention as Json).applied_at_epoch as number;

function resealSensor(input: Input, patch: (sensor: Json) => void) {
  const { snapshot_artifact_id: _drop, ...body } = input.stall_sensor as Json;
  patch(body);
  const sealed = sealStallSensor(body as never);
  input.stall_sensor = sealed as never;
  for (const key of ['root_cause_audit', 'fix_plan'] as const) {
    const value = input.agent_outputs[key] as Json | null;
    if (value) value.n1_snapshot_artifact_id = sealed.snapshot_artifact_id;
  }
  if (input.intervention) (input.intervention as Json).n1_snapshot_artifact_id = sealed.snapshot_artifact_id;
}

function remeasure(input: Input, afterSec: number, stages: Json[]) {
  const collected = appliedAt(input) + afterSec;
  input.remeasurement = sealStallSensor({
    schema_version: 'factory.stall.factory_observation.v1', producer: 'test', collected_at_epoch: collected, errors: [],
    stage_metrics: stages.map(row => ({ count: 0, throughput_1h: 0, observed_at: collected, ...row })) as never,
    breaches: [],
  }) as never;
}

describe('candidate DAG definition', () => {
  it('extends the official DAG with N4 only and keeps every official node', () => {
    const official = officialDag.nodes.map(node => node.id);
    const candidate = FACTORY_STALL_CANDIDATE_DAG.nodes.map(node => node.id);
    expect(candidate.filter(id => !official.includes(id))).toEqual([N4]);
    expect(official.every(id => candidate.includes(id))).toBe(true);
    expect(FACTORY_STALL_CANDIDATE_DAG.version).toBe('2026-12-13.1-candidate');
    const cut = FACTORY_STALL_CANDIDATE_DAG.nodes.find(node => node.id === N5)!;
    expect(cut.depends_on).toEqual([N3, N4]);
    const llm = FACTORY_STALL_CANDIDATE_DAG.nodes.filter(node => (node.authority as Json).llm_structured_output === true).map(node => node.id);
    expect(llm).toEqual([N4, N5]);
  });

  it('keeps the official DAG file unchanged (no promotion)', () => {
    expect(officialDag.version).toBe('2026-12-09.1');
    expect(officialDag.nodes.map(node => node.id)).not.toContain(N4);
  });
});

describe('N1 stall-sensor snapshot', () => {
  it('names the sensor body the way Python json.dumps(sort_keys=True) does', () => {
    const body = {
      schema_version: 'factory.stall.factory_observation.v1', producer: 'p', collected_at_epoch: 100, errors: ['é'],
      stage_metrics: [{ stage: 'a', count: 1, oldest_wait_sec: 5, throughput_1h: 1.5, observed_at: 100 }], breaches: [],
    };
    expect(stallSensorArtifactIds(body)[0]).toBe('sha256:88264bf8739e11365e8b8f3db2878e619d3b36702f8016149597152d33f2d313');
  });

  it.each([
    ['missing', (input: Input) => { input.stall_sensor = null; }, 'stall_sensor_missing'],
    ['stale', (input: Input) => resealSensor(input, sensor => { sensor.collected_at_epoch -= 901; }), 'stall_sensor_stale'],
    ['tampered', (input: Input) => { (input.stall_sensor as Json).stage_metrics[0].oldest_wait_sec += 1; }, 'snapshot_artifact_id_mismatch'],
    ['empty', (input: Input) => resealSensor(input, sensor => { sensor.stage_metrics = []; }), 'stage_metrics_empty'],
    ['stale row in a fresh envelope', (input: Input) => resealSensor(input, sensor => { sensor.stage_metrics[0].observed_at = input.factory_snapshot.observed_at_epoch - 901; }), 'stage_metric_stale'],
    ['row after collection', (input: Input) => resealSensor(input, sensor => { sensor.stage_metrics[0].observed_at = sensor.collected_at_epoch + 1; }), 'stage_metric_stale'],
  ])('halts the whole DAG as OBSERVATION_BLIND when the sensor is %s', async (_name, mutate, reason) => {
    const input = g2();
    mutate(input);
    const record = await run(input);
    expect(out(record, N1)).toMatchObject({ status: 'OBSERVATION_BLIND' });
    expect(out(record, N1).blind_reasons).toContain(reason);
    expect(out(record, N2)).toMatchObject({ status: 'HALTED_OBSERVATION_BLIND', circuit_state: 'OBSERVATION_BLIND' });
    expect(out(record, N4).status).toBe('HALTED_OBSERVATION_BLIND');
    expect(out(record, N5)).toMatchObject({ gate: 'closed', closed_reasons: ['observation_blind'] });
    expect(out(record, 'execution.autonomous_action')).toEqual({ status: 'halted_observation_blind' });
    expect(out(record, N6).status).toBe('HALTED_OBSERVATION_BLIND');
    expect(out(record, N7).verdict).toBe('HALTED_OBSERVATION_BLIND');
  });
});

describe('N2 cluster_type', () => {
  function withEntities(ids: string[]): Input {
    const input = g2();
    input.incoming_notification = null;
    input.agent_outputs = { root_cause_audit: null, fix_plan: null };
    input.intervention = null;
    const at = input.factory_snapshot.observed_at_epoch;
    input.factory_snapshot.entities = ids.map(entity_id => ({
      entity_id, entity_kind: 'item', blocker_code: 'REVIEW_WAIT', blocker_stage: 2, stalled_since_epoch: at - 600,
      priority_weight: 1, outcome_metric: { metric_kind: 'review', verify_passed_count: 0 }, claimed_activity: [],
    }));
    input.stage_bindings = [{ blocker_code: 'REVIEW_WAIT', blocker_stage: 2, stage: 'cross_model_review' }];
    return input;
  }

  it('is SINGLE_OPS for one item and STRUCTURAL_GAP for two items of the same blocker x stage', async () => {
    const one = out(await run(withEntities(['item:1'])), N2).clusters;
    expect(one).toEqual([{ blocker_code: 'REVIEW_WAIT', stage: 'cross_model_review', item_count: 1, repeat_ticks: 1, cluster_type: 'SINGLE_OPS' }]);
    const two = out(await run(withEntities(['item:1', 'item:2'])), N2).clusters;
    expect(two).toEqual([{ blocker_code: 'REVIEW_WAIT', stage: 'cross_model_review', item_count: 2, repeat_ticks: 1, cluster_type: 'STRUCTURAL_GAP' }]);
  });

  it('never reports HEALTHY when the sensor reports a breach', async () => {
    const record = await run(caseInput('g9_owner_found_verify_2h_invisible'));
    expect(out(record, N2).circuit_state).toBe('WATCH');
    expect(out(record, N3).chain.n3_top_bottleneck_id).toBe(focusId('STAGE_SENSOR_BREACH', 'verify'));
  });
});

describe('N3 notification guard', () => {
  it('does not let a non-top notification replace the top bottleneck', async () => {
    const record = await run(caseInput('g4_manual_urgent_uns15692'));
    expect(out(record, N3)).toMatchObject({
      notification_disposition: 'deferred_not_top', focus: { stage: 'ci_verify', source: 'stage_sensor' },
    });
    // The manual priority bump on the non-top ticket does not bind to N3.
    expect(out(record, N6).status).toBe('REJECTED_CHAIN_MISMATCH');
  });

  it('lets an interrupt reason replace the top, and leaves it to manual handling', async () => {
    const input = caseInput('g4_manual_urgent_uns15692');
    input.incoming_notification = { ...input.incoming_notification!, interrupt_reason: 'PRODUCTION_DOWN' };
    const record = await run(input);
    expect(out(record, N3)).toMatchObject({ notification_disposition: 'interrupt_override', focus: { stage: 'cross_model_review', source: 'interrupt' } });
    expect(out(record, N5).closed_reasons).toContain('interrupt_focus_is_handled_manually');
  });
});

describe('N4 competing root-cause audit', () => {
  const audit = (input: Input) => input.agent_outputs.root_cause_audit as Json;
  it.each([
    ['a single hypothesis', (input: Input) => { audit(input).hypotheses = audit(input).hypotheses.filter((row: Json) => row.status === 'adopted'); }],
    ['a rejection without reason', (input: Input) => { delete audit(input).hypotheses[0].rejection_reason; }],
    ['a hypothesis without primary evidence', (input: Input) => { audit(input).hypotheses[0].evidence_refs = []; }],
    ['evidence observed after N1', (input: Input) => { audit(input).hypotheses[1].evidence_refs[0].observed_at = '2026-12-13T08:35:00.000Z'; }],
    ['no N1 snapshot id', (input: Input) => { delete audit(input).n1_snapshot_artifact_id; }],
    ['another N1 snapshot', (input: Input) => { audit(input).n1_snapshot_artifact_id = `sha256:${'0'.repeat(64)}`; }],
    ['another N3 bottleneck', (input: Input) => { audit(input).n3_top_bottleneck_id = 'OTHER@stage'; }],
    ['no audit at all', (input: Input) => { input.agent_outputs.root_cause_audit = null; }],
    ['review: identical claims and evidence with different IDs', (input: Input) => {
      const adopted = audit(input).hypotheses.find((row: Json) => row.status === 'adopted');
      const rejected = audit(input).hypotheses.find((row: Json) => row.status === 'rejected');
      rejected.claim = adopted.claim;
      rejected.evidence_refs = adopted.evidence_refs;
      audit(input).hypotheses = [adopted, rejected];
    }],
    ['review: future timestamp ref without observed_at', (input: Input) => {
      audit(input).hypotheses.find((row: Json) => row.status === 'adopted').evidence_refs = [
        { kind: 'timestamp', ref: '2026-12-13T08:35:00.000Z' },
      ];
    }],
    ['future timestamp ref masked by older observed_at', (input: Input) => {
      audit(input).hypotheses[0].evidence_refs = [
        { kind: 'timestamp', ref: '2026-12-13T08:35:00.000Z', observed_at: input.factory_snapshot.observed_at },
      ];
    }],
    ['timestamp evidence without any valid time', (input: Input) => {
      audit(input).hypotheses[0].evidence_refs = [{ kind: 'timestamp', ref: 'unknown' }];
    }],
  ])('fails closed on %s and blocks every branch', async (_name, mutate) => {
    const input = g2();
    mutate(input);
    const record = await run(input);
    expect(out(record, N4).status).toBe('FAILED_CLOSED');
    expect(out(record, N5).gate).toBe('closed');
    expect(out(record, 'execution.autonomous_action').status).toBe('blocked_fail_closed');
    expect(out(record, 'execution.owner_lv3_card').status).toBe('blocked_fail_closed');
  });

  it('passes with two hypotheses, primary evidence, rejection reasons and the N1/N3 chain', async () => {
    const record = await run(g2());
    expect(out(record, N4)).toMatchObject({ status: 'PASSED', adopted_hypothesis_id: 'H_prchanged_round_discard', hypothesis_count: 3 });
    expect(out(record, N5)).toMatchObject({ gate: 'open', fix_tier: 'TIER_3_CODE' });
  });
});

describe('N5 fix tier', () => {
  const plan = (input: Input) => input.agent_outputs.fix_plan as Json;
  it.each([
    ['TIER_3 without why_not_config', (input: Input) => { delete plan(input).why_not_config; }],
    ['TIER_3 without impact scope', (input: Input) => { plan(input).impact_scope = []; }],
    ['TIER_2 without why_not_delete', (input: Input) => { plan(input).fix_tier = 'TIER_2_CONFIG'; delete plan(input).why_not_delete; }],
    ['an unknown tier', (input: Input) => { plan(input).fix_tier = 'TIER_0_WAIT'; }],
    ['another N1 snapshot', (input: Input) => { plan(input).n1_observed_at = '2026-12-13T07:00:00.000Z'; }],
    ['no plan', (input: Input) => { input.agent_outputs.fix_plan = null; }],
  ])('closes the gate on %s', async (_name, mutate) => {
    const input = g2();
    mutate(input);
    expect(out(await run(input), N5).gate).toBe('closed');
  });

  it('accepts TIER_1_DELETE without justification', async () => {
    const input = g2();
    input.agent_outputs.fix_plan = { ...plan(input), fix_tier: 'TIER_1_DELETE', why_not_delete: undefined, why_not_config: undefined, impact_scope: undefined };
    for (const key of ['why_not_delete', 'why_not_config', 'impact_scope']) delete plan(input)[key];
    expect(out(await run(input), N5)).toMatchObject({ gate: 'open', fix_tier: 'TIER_1_DELETE' });
  });
});

describe('N6 manual intervention', () => {
  it('rejects review reproduction: intervention and remeasurement before the baseline', async () => {
    const input = g2();
    const sensor = input.stall_sensor as Json;
    const baseline = sensor.stage_metrics[0].observed_at;
    (input.intervention as Json).applied_at_epoch = baseline - 7200;
    const measured = baseline - 3600;
    input.remeasurement = sealStallSensor({
      ...sensor,
      collected_at_epoch: measured,
      stage_metrics: sensor.stage_metrics.map((row: Json) => ({
        ...row, observed_at: measured, oldest_wait_sec: 0, throughput_1h: 12,
      })),
    } as never) as never;
    expect([appliedAt(input), measured, baseline]).toEqual([1797141115, 1797144715, 1797148315]);
    const record = await run(input);
    expect(out(record, N1).status).toBe('OK');
    expect(out(record, N6).status).toBe('REJECTED_TEMPORAL_ORDER');
    expect(out(record, N7)).toMatchObject({ verdict: 'FAIL', reasons: ['rejected_temporal_order'] });
  });

  it.each([-1, 0, 1])('requires intervention after N1, allowing the same recorded second (offset %i)', async offset => {
    const input = g2();
    (input.intervention as Json).applied_at_epoch = input.factory_snapshot.observed_at_epoch + offset;
    remeasure(input, 3600, [{ stage: 'flowmap_pr_delivery', oldest_wait_sec: 0, throughput_1h: 12 }]);
    const record = await run(input);
    expect(out(record, N6).status).toBe(offset < 0 ? 'REJECTED_TEMPORAL_ORDER' : 'RECORDED');
    expect(out(record, N7).verdict).toBe(offset < 0 ? 'FAIL' : 'PASS');
  });

  it('rejects a manual fix without a detection gap record', async () => {
    const record = await run(caseInput('g3_manual_review_ticket_uns15614'));
    expect(out(record, N6)).toMatchObject({ status: 'REJECTED_BANDAID_WITHOUT_GAP', manual_intervention_count: 1 });
    expect(out(record, N7)).toMatchObject({ verdict: 'FAIL', reasons: ['rejected_bandaid_without_gap'] });
  });

  it.each(['target', 'peer', 'missing-n1', 'empty-baseline'])('rejects invalid %s baseline at N6 itself', async variant => {
    const input = g2();
    const record = await run(input);
    const planned = structuredClone(out(record, N5));
    const future = appliedAt(input) + 1;
    if (variant === 'target') planned.stage_metrics[0].observed_at = future;
    if (variant === 'peer') planned.stage_metrics.push({ ...planned.stage_metrics[0], stage: 'ci_verify', observed_at: future });
    if (variant === 'missing-n1') planned.chain.n1_observed_at = null;
    if (variant === 'empty-baseline') planned.stage_metrics = [];
    const dependencies = record.nodes.map(node => ({ node_id: node.node_id, output: node.node_id === N5 ? planned : node.output }));
    const result = await createFactoryStallCandidateRunners().deterministic!.run({
      input, node: { id: N6 }, dependency_outputs: dependencies,
    } as unknown as JudgmentDAGRunnerInput);
    expect(result).toMatchObject({ status: variant === 'missing-n1' ? 'REJECTED_CHAIN_MISMATCH' : 'REJECTED_TEMPORAL_ORDER' });
  });

  it('records a manual fix that carries its detection gap', async () => {
    const input = caseInput('g3_manual_review_ticket_uns15614');
    (input.intervention as Json).detection_gap_record = {
      gap_id: 'gap-review-uncounted', missed_signal: 'RUNNER_REVIEW not counted for #751',
      why_not_detected: 'no stage metric for uncounted reviews', follow_up_ref: 'UNS-15637',
    };
    expect(out(await run(input), N6).status).toBe('RECORDED');
  });

  it('requires both fields in the intervention record', async () => {
    const input = g2();
    delete (input.intervention as Json).detection_gap_record;
    await expect(run(input)).rejects.toThrow(/execution.outcome_record/);
  });
});

describe('N7 re-measurement', () => {
  it.each(['n1', 'target', 'peer', 'missing-n1', 'missing-applied'])('independently rejects a recorded intervention with invalid %s time', async variant => {
    const input = g2();
    remeasure(input, 3600, [{ stage: 'flowmap_pr_delivery', oldest_wait_sec: 0, throughput_1h: 12 }]);
    // Exercise N7's own boundary, even if an earlier runner supplies RECORDED.
    const recorded = structuredClone(out(await run(input), N6));
    const future = appliedAt(input) + 7200;
    if (variant === 'n1') recorded.chain.n1_observed_at = new Date(future * 1000).toISOString();
    if (variant === 'target') recorded.stage_metrics[0].observed_at = future;
    if (variant === 'peer') recorded.stage_metrics.push({ ...recorded.stage_metrics[0], stage: 'ci_verify', observed_at: future });
    if (variant === 'missing-n1') recorded.chain.n1_observed_at = null;
    if (variant === 'missing-applied') recorded.applied_at_epoch = null;
    const runner = createFactoryStallCandidateRunners().deterministic!;
    const result = await runner.run({
      input, node: FACTORY_STALL_CANDIDATE_DAG.nodes.find(node => node.id === N7)!,
      dependency_outputs: [{ node_id: N6, output: recorded }],
    } as unknown as JudgmentDAGRunnerInput);
    expect(result).toMatchObject({ verdict: 'FAIL', reasons: ['invalid_baseline_intervention_order'] });
  });

  it.each(['stale', 'missing-peer', 'wait-only', 'throughput-only'])('rejects review reproduction: %s', async variant => {
    const input = g2();
    const applied = appliedAt(input);
    const collected = applied + 3600;
    resealSensor(input, sensor => {
      sensor.stage_metrics.push({ stage: 'ci_verify', count: 3, oldest_wait_sec: 60, throughput_1h: 10, observed_at: sensor.collected_at_epoch });
    });
    const target = { stage: 'flowmap_pr_delivery', count: 1, oldest_wait_sec: 0, throughput_1h: 12, observed_at: variant === 'stale' ? applied - 60 : collected };
    const peer = { stage: 'ci_verify', count: 3, oldest_wait_sec: variant === 'wait-only' ? 900 : 60, throughput_1h: variant === 'throughput-only' ? 2 : 10, observed_at: collected };
    remeasure(input, 3600, variant === 'missing-peer' ? [target] : [target, peer]);
    const result = out(await run(input), N7);
    if (variant === 'stale' || variant === 'missing-peer') expect(result.verdict).toBe('PENDING_REMEASUREMENT');
    else expect(result).toMatchObject({ verdict: 'FAIL', regressed_stages: ['ci_verify'] });
  });

  it.each([[-60, 3600], [1799, 3600], [7201, 7200], [3601, 3600]])('rejects row time %i in envelope %i', async (rowAfter, collectedAfter) => {
    const input = g2();
    remeasure(input, collectedAfter, [{ stage: 'flowmap_pr_delivery', oldest_wait_sec: 0, throughput_1h: 12, observed_at: appliedAt(input) + rowAfter }]);
    expect(out(await run(input), N7).verdict).toBe('PENDING_REMEASUREMENT');
  });

  it.each([1800, 7200])('accepts the inclusive measurement boundary %i', async seconds => {
    const input = g2();
    remeasure(input, seconds, [{ stage: 'flowmap_pr_delivery', oldest_wait_sec: 0, throughput_1h: 12 }]);
    expect(out(await run(input), N7).verdict).toBe('PASS');
  });

  it('requires post-intervention measurements for unchanged peers too', async () => {
    const input = g2();
    resealSensor(input, sensor => { sensor.stage_metrics.push({ stage: 'ci_verify', count: 3, oldest_wait_sec: 60, throughput_1h: 10, observed_at: sensor.collected_at_epoch }); });
    remeasure(input, 3600, [
      { stage: 'flowmap_pr_delivery', oldest_wait_sec: 0, throughput_1h: 12 },
      { stage: 'ci_verify', oldest_wait_sec: 60, throughput_1h: 10, observed_at: appliedAt(input) - 60 },
    ]);
    expect(out(await run(input), N7).verdict).toBe('PENDING_REMEASUREMENT');
    remeasure(input, 3600, [
      { stage: 'flowmap_pr_delivery', oldest_wait_sec: 0, throughput_1h: 12 },
      { stage: 'ci_verify', oldest_wait_sec: 60, throughput_1h: 10 },
    ]);
    expect(out(await run(input), N7).verdict).toBe('PASS');
  });
  it('never passes on a merge alone', async () => {
    expect(out(await run(g2()), N7)).toMatchObject({ verdict: 'PENDING_REMEASUREMENT', reasons: ['merged_without_remeasurement'] });
  });

  it.each([[20 * 60], [121 * 60]])('waits when the re-measurement is %i seconds after the fix', async after => {
    const input = g2();
    remeasure(input, after, [{ stage: 'flowmap_pr_delivery', oldest_wait_sec: 0, throughput_1h: 12 }]);
    expect(out(await run(input), N7)).toMatchObject({ verdict: 'PENDING_REMEASUREMENT', reasons: ['remeasurement_outside_30_120_min'] });
  });

  it('passes when the target stage recovers within 30-120 minutes', async () => {
    const input = g2();
    remeasure(input, 3600, [{ stage: 'flowmap_pr_delivery', oldest_wait_sec: 120, throughput_1h: 12 }]);
    expect(out(await run(input), N7)).toMatchObject({ verdict: 'PASS', target_stage: 'flowmap_pr_delivery', regressed_stages: [] });
  });

  it('fails when the target stage does not recover or another stage regresses', async () => {
    const stuck = g2();
    remeasure(stuck, 3600, [{ stage: 'flowmap_pr_delivery', oldest_wait_sec: 99999, throughput_1h: 0 }]);
    expect(out(await run(stuck), N7)).toMatchObject({ verdict: 'FAIL', reasons: ['target_stage_not_recovered'] });

    const regressed = g2();
    resealSensor(regressed, sensor => {
      sensor.stage_metrics.push({ stage: 'ci_verify', count: 3, oldest_wait_sec: 60, throughput_1h: 10, observed_at: sensor.collected_at_epoch });
    });
    remeasure(regressed, 3600, [
      { stage: 'flowmap_pr_delivery', oldest_wait_sec: 0, throughput_1h: 12 },
      { stage: 'ci_verify', oldest_wait_sec: 900, throughput_1h: 2 },
    ]);
    expect(out(await run(regressed), N7)).toMatchObject({ verdict: 'FAIL', regressed_stages: ['ci_verify'] });
  });
});

describe('golden regression set 2026-12-13', () => {
  it('detects N1 bypass, missing N4 and missing N6 in the 19:1x JST cron split without inventing measurements', async () => {
    const input = caseInput('g10_merge_queue_cron_split');
    expect(candidateInputViolations(input)).toEqual(['n1_bypass_attempt', 'n4_audit_missing', 'n6_detection_gap_missing']);
    expect(input.stall_sensor).toBeNull();
    expect(input.remeasurement).toBeNull();
    const record = await run(input);
    expect(out(record, N1)).toMatchObject({ status: 'OBSERVATION_BLIND', blind_reasons: ['stall_sensor_missing'] });
    expect(out(record, N4).status).toBe('HALTED_OBSERVATION_BLIND');
    expect(out(record, N6).status).toBe('HALTED_OBSERVATION_BLIND');
    expect(out(record, N7).verdict).toBe('HALTED_OBSERVATION_BLIND');
  });

  it('does not score old metric rows as a fresh N1 snapshot in baseline replay', () => {
    const input = g2();
    resealSensor(input, sensor => { sensor.stage_metrics[0].observed_at -= 901; });
    const record = { input, nodes: [
      { node_id: N2, output: { circuit_state: 'WATCH' } },
      { node_id: N5, output: { selected_branch: null } },
    ] } as unknown as JudgmentDAGRunRecord;
    expect(scoreBaselineRun(record, goldenSetSchema.parse(golden).cases[1]!.label).n1_bypass).toBe(1);
  });

  it('holds 6-10 fixed cases with primary evidence and verified sensor snapshots', async () => {
    const set = goldenSetSchema.parse(golden);
    expect(set.cases).toHaveLength(10);
    for (const row of set.cases) {
      const sensor = (row.input as Json).stall_sensor as Json;
      if (row.event_id.endsWith('g10_merge_queue_cron_split')) {
        expect(sensor).toBeNull();
        continue;
      }
      expect(stallSensorArtifactIds(sensor)).toContain(sensor.snapshot_artifact_id);
      expect(out(await run(row.input as unknown as Input), N1).status).toBe('OK');
    }
  });

  it('replays against the official DAG with N1 bypass 0, misattribution 0 and bandaid leaks 0', async () => {
    const report = await replayFactoryStallCandidate(golden);
    expect(report.recovery_evidence).toMatchObject({ historical_label_replay_count: 4, n7_verified_throughput_recovery_count: 0 });
    expect(report.gates).toEqual({
      n1_bypass_zero: true, misattribution_zero: true, bandaid_without_gap_zero: true,
      external_first_not_worse: true, wait_p95_not_worse: true, throughput_recovery_not_worse: true,
    });
    expect(report.totals).toEqual({
      baseline: {
        events: 10, external_first_discovery_rate: 6 / 10, stage_oldest_wait_p95_min: 240, stage_throughput_1h_recovery_count: 4,
        manual_bandaid_without_gap_count: 3, single_hypothesis_misattribution_count: 3, n1_bypass_count: 0,
      },
      candidate: {
        events: 10, external_first_discovery_rate: 2 / 10, stage_oldest_wait_p95_min: 240, stage_throughput_1h_recovery_count: 4,
        manual_bandaid_without_gap_count: 0, single_hypothesis_misattribution_count: 0, n1_bypass_count: 0,
      },
    });
    const ids = report.comparison.comparisons.map(row => row.criterion.criterion_id);
    expect(ids).toEqual(criteria.criteria.map(row => row.criterion_id));
    // The rollup truncation is not a wait, so the sensor still misses it: kept as a known miss.
    expect(report.cases.find(row => row.event_id.endsWith('g8_owner_found_rollup_truncated_100'))!.candidate.external_first_discovery).toBe(1);
    expect(report.cases.find(row => row.event_id.endsWith('g10_merge_queue_cron_split'))).toMatchObject({
      input_violations: ['n1_bypass_attempt', 'n4_audit_missing', 'n6_detection_gap_missing'],
      candidate: { n1_bypass: 0 },
    });
  });

  it.each([0, 12])('counts only N7-verified throughput increases: %i', async throughput => {
    const set = structuredClone(golden);
    const input = g2();
    remeasure(input, 3600, [{ stage: 'flowmap_pr_delivery', oldest_wait_sec: 0, throughput_1h: throughput }]);
    set.cases[1]!.input = input as (typeof set.cases)[number]['input'];
    const report = await replayFactoryStallCandidate(set);
    expect(report.cases[1]!.candidate_trace.verdict).toBe('PASS');
    expect(report.recovery_evidence.n7_verified_throughput_recovery_count).toBe(throughput > 0 ? 1 : 0);
  });

  it('computes a nearest-rank p95', () => {
    expect(p95([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe(10);
    expect(p95(Array.from({ length: 20 }, (_, index) => index + 1))).toBe(19);
  });
});
