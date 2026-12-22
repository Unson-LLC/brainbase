import { describe, expect, it } from 'vitest';
import golden from './fixtures/factory-stall-sensor/candidate-cases.json';
import sensorFixture from './fixtures/factory-stall-sensor/observation.json';
import { FACTORY_STALL_CANDIDATE_DAG, N1, N2, N3, executeFactoryStallCandidateDAG, focusId, sealStallSensor, stallSensorArtifactIds, type FactoryStallCandidateInput } from '../src/factory-stall-candidate-dag.js';
import type { JudgmentDAGRunRecord } from '../src/judgment-dag-runner.js';
type Input = FactoryStallCandidateInput;
type Json = Record<string, any>;
const caseInput = (suffix: string): Input => structuredClone(golden.cases.find(row => row.event_id.endsWith(suffix))!.input) as unknown as Input;
const g2 = () => caseInput('g2_31095_sender_swap_misattribution');
const out = (record: JudgmentDAGRunRecord, id: string): Json => record.nodes.find(node => node.node_id === id)!.output as Json;
const run = (input: Input) => executeFactoryStallCandidateDAG(input);
function resealSensor(input: Input, patch: (sensor: Json) => void) {
  const { snapshot_artifact_id: _drop, ...body } = input.stall_sensor as Json;
  patch(body);
  input.stall_sensor = sealStallSensor(body as never) as never;
}

describe('実センサーとの契約と N1〜N3 の境界', () => {
  const realInput = (): Input => ({ ...g2(), stall_sensor: structuredClone(sensorFixture) });

  it('実センサー detect() の出力と署名を変更せず受理し N3 を返す', async () => {
    const input = realInput();
    expect(stallSensorArtifactIds(sensorFixture)).toContain(sensorFixture.snapshot_artifact_id);
    const record = await run(input);
    expect(record.nodes.map(n => n.node_id)).toEqual([N1, N2, N3]);
    expect(FACTORY_STALL_CANDIDATE_DAG.nodes.map(n => n.id)).toEqual([N1, N2, N3]);
    expect(out(record, N1).status).toBe('OK');
    expect(out(record, N1).stage_metrics).toHaveLength(10);
    expect(out(record, N2).clusters).toContainEqual({ blocker_code: 'STAGE_SENSOR_BREACH', stage: 'runner_queue', item_count: 3, repeat_ticks: 1, cluster_type: 'STRUCTURAL_GAP' });
    expect(out(record, N3)).toMatchObject({ status: 'OK', focus: { stage: 'runner_queue', source: 'stage_sensor' } });
  });

  it.each(['item', null])('第3ラウンドの再現: oldest_subject=%s を受理する', async subject => {
    const input = g2();
    resealSensor(input, sensor => { sensor.stage_metrics[0].oldest_subject = subject; });
    const record = await run(input);
    expect(out(record, N1).status).toBe('OK');
    expect(out(record, N3).status).toBe('OK');
  });

  it.each([
    ['count missing', (s: Json) => { delete s.stage_metrics[0].count; }],
    ['count unknown', (s: Json) => { s.stage_metrics[0].count = null; }],
    ['timestamp missing', (s: Json) => { delete s.stage_metrics[0].observed_at; }],
    ['timestamp unknown', (s: Json) => { s.stage_metrics[0].observed_at = null; }],
    ['wait missing', (s: Json) => { delete s.stage_metrics[0].oldest_wait_sec; }],
    ['throughput missing', (s: Json) => { delete s.stage_metrics[0].throughput_1h; }],
    ['explicit unknown', (s: Json) => { s.stage_metrics[0].unknown = 'source unavailable'; }],
    ['source errors', (s: Json) => { s.errors.push('source unavailable'); }],
    ['missing stage', (s: Json) => { s.stage_metrics.shift(); }],
    ['duplicate stage', (s: Json) => { s.stage_metrics.push(s.stage_metrics[0]); }],
    ['unobserved breach', (s: Json) => { s.breaches.push({ stage: 'missing' }); }],
    ['future collection', (s: Json) => { s.collected_at_epoch += 1; }],
    ['future row', (s: Json) => { s.stage_metrics[0].observed_at += 1; }],
    ['stale collection', (s: Json) => { s.collected_at_epoch -= 901; }],
    ['stale row', (s: Json) => { s.stage_metrics[0].observed_at -= 901; }],
  ])('実センサー形でも %s は停止する', async (_label, mutate) => {
    const input = realInput();
    resealSensor(input, mutate);
    const record = await run(input);
    expect(out(record, N1).status).toBe('OBSERVATION_BLIND');
    expect(out(record, N2).status).toBe('HALTED_OBSERVATION_BLIND');
    expect(out(record, N3).status).toBe('HALTED_OBSERVATION_BLIND');
  });

  it('900 秒の境界は受理する', async () => {
    const input = realInput();
    resealSensor(input, s => {
      s.collected_at_epoch -= 900;
      for (const row of s.stage_metrics) row.observed_at -= 900;
    });
    expect(out(await run(input), N1).status).toBe('OK');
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
  });
});

describe('N2 cluster_type', () => {
  function withEntities(ids: string[]): Input {
    const input = g2();
    input.incoming_notification = null;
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
  it('実測のある最大影響の entity を選び、同点はコード順にする', async () => {
    const input = g2();
    const at = input.factory_snapshot.observed_at_epoch;
    input.factory_snapshot.entities = ['B', 'A'].map(code => ({
      entity_id: code, entity_kind: 'item', blocker_code: code, blocker_stage: 2,
      stalled_since_epoch: at - 7200, priority_weight: 1,
      outcome_metric: { metric_kind: 'review', verify_passed_count: 0 }, claimed_activity: [],
    }));
    input.stage_bindings = ['A', 'B'].map(code => ({ blocker_code: code, blocker_stage: 2, stage: 'review' }));
    let record = await run(input);
    expect(out(record, N2).circuit_state).toBe('TRIPPED');
    expect(out(record, N3).focus).toEqual({ blocker_code: 'A', stage: 'review', source: 'top_bottleneck' });
    input.factory_snapshot.entities[0].priority_weight = 2;
    record = await run(input);
    expect(out(record, N3).focus.blocker_code).toBe('B');
  });

  it('成果の計測がない entity の文章だけでは TRIPPED にしない', async () => {
    const input = g2();
    input.incoming_notification = null;
    input.factory_snapshot.entities = [{
      entity_id: 'x', entity_kind: 'item', blocker_code: 'REVIEW_WAIT', blocker_stage: 2,
      stalled_since_epoch: input.factory_snapshot.observed_at_epoch - 7200,
      priority_weight: 1, claimed_activity: ['調査中'],
    }];
    resealSensor(input, s => { s.breaches = []; });
    const record = await run(input);
    expect(out(record, N2).clusters).toEqual([]);
    expect(out(record, N3).focus).toBeNull();
  });

  it('履歴と N4 以降の入力を受け付けない', async () => {
    await expect(run({ ...g2(), agent_outputs: {} } as unknown as Input)).rejects.toThrow();
    const input = g2();
    (input.factory_snapshot as Json).previous_run_artifact_id = `sha256:${'0'.repeat(64)}`;
    await expect(run(input)).rejects.toThrow('one tick without history');
  });

  it('does not let a non-top notification replace the top bottleneck', async () => {
    const record = await run(caseInput('g4_manual_urgent_uns15692'));
    expect(out(record, N3)).toMatchObject({
      notification_disposition: 'deferred_not_top', focus: { stage: 'ci_verify', source: 'stage_sensor' },
    });
  });

  it('lets an interrupt reason replace the top, and leaves it to manual handling', async () => {
    const input = caseInput('g4_manual_urgent_uns15692');
    input.incoming_notification = { ...input.incoming_notification!, interrupt_reason: 'PRODUCTION_DOWN' };
    const record = await run(input);
    expect(out(record, N3)).toMatchObject({ notification_disposition: 'interrupt_override', focus: { stage: 'cross_model_review', source: 'interrupt' } });
  });
});
