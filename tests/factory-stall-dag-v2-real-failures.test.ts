/**
 * Regression for the Judgment DAG v2 blind-green and permanent-pending fixes.
 *
 * The four fixtures are real failures copied from the exp29 follow-up
 * (`tests/fixtures/factory-stall-real-failure-fixtures-20261213.json`). Each
 * fixture input is replayed through the real `runFactoryTick` path. Tests
 * named with M1-M4 are the negative tests: each one fails if the matching
 * mutation (blind HEALTHY, shadow leaking into a live action, permanent
 * pending, ignored critical sensor error) is reintroduced.
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import suite from '../contracts/judgment-dag/criteria/factory-stall-v2.json';
import bundle from './fixtures/factory-stall-real-failure-fixtures-20261213.json';
import {
  executeFactoryStallJudgmentDAG, factoryStallCliResult, loadJudgmentDAGRunArtifact, runFactoryTick, reportFactoryStallOutcomes,
  saveJudgmentDAGRunArtifact, type FactoryObservation, type FactoryStallSnapshot,
} from '../src/judgment-dag.js';

const STALL = 'judgment.detect_repeated_stall';
const MIN = 60;
const RUNNERS = ['mac-mini-1', 'lightsail-a'];

type FixtureInput = {
  observed_at_epoch: number;
  factory_metrics: { running_now: number | null; enabled_slots: number | null; stop_fill_active: boolean | null; planned_maintenance: boolean | null };
  flow_map_present: boolean;
  source_errors: string[];
};
type Tick = {
  observed_at_epoch: number; running_now: number | null; enabled_slots: number | null;
  stop_fill_active: boolean | null; flow_map_present: boolean; source_errors: string[];
};

const byId = Object.fromEntries(bundle.fixtures.map(fixture => [fixture.fixture_id, fixture])) as Record<string, any>;
const FX01 = byId['FX-01-REAL-STOP-FILL-BLIND-HEALTHY'];
const FX02 = byId['FX-02-SLOTS-CHANGED-PENDING-DEADLOCK'];
const FX03 = byId['FX-03-FLOW-MAP-MISSING-BLIND-HEALTHY'];
const FX04 = byId['FX-04-HEALTHY-CONTROL'];

/** Convert one fixture tick into the producer's factory observation contract. */
function observation(tick: Tick, planned: boolean | null = false): FactoryObservation {
  const when = tick.observed_at_epoch;
  return {
    schema_version: 'factory.stall.factory_observation.v1',
    producer: 'dev-stall-watch',
    collected_at_epoch: when,
    errors: tick.source_errors,
    maintenance_valid_until_epoch: when + 3600,
    factory_idle: { running_now: null, planned_maintenance: planned },
    shared_box_emergency: { stop_fill_active: tick.stop_fill_active },
    observation_sources: {
      flow_map: tick.flow_map_present ? {
        running: tick.running_now, enabled_slots: tick.enabled_slots, enabled_runners: RUNNERS,
        collected_at_epoch: when - 20, age_sec: 20, source_url: 'http://127.0.0.1:31095/data.json',
      } : null,
    },
  };
}

function fromInput(input: FixtureInput, patch: Partial<Tick> = {}): FactoryObservation {
  const metrics = input.factory_metrics;
  return observation({
    observed_at_epoch: input.observed_at_epoch, running_now: metrics.running_now, enabled_slots: metrics.enabled_slots,
    stop_fill_active: metrics.stop_fill_active, flow_map_present: input.flow_map_present,
    source_errors: input.source_errors, ...patch,
  }, metrics.planned_maintenance);
}

let root: string;
beforeEach(async () => { root = join(await mkdtemp(join(tmpdir(), 'factory-dag-v2-')), 'root'); await mkdir(root, { mode: 0o700 }); });
afterEach(async () => { await rm(join(root, '..'), { recursive: true, force: true }); });

async function stallOutput(artifactId: string) {
  const record = await loadJudgmentDAGRunArtifact({ root, artifact_id: artifactId as `sha256:${string}` });
  return record.nodes.find(node => node.node_id === STALL)?.output as Record<string, unknown>;
}

async function bindings(): Promise<string[]> {
  return readdir(join(root, 'outcomes-by-run')).catch(() => []);
}

describe('Judgment DAG v2: no blind HEALTHY on real factory failures', () => {
  it('T01/M1 FX-01 real STOP_FILL stop opens WATCH with shadow suppression, never HEALTHY', async () => {
    const tick = await runFactoryTick(root, fromInput(FX01.input));
    expect(tick.run?.circuit_state).not.toBe('HEALTHY');
    expect(tick.run).toMatchObject({
      circuit_state: FX01.v2_expected.circuit_state,
      observation_health: FX01.v2_expected.observation_health,
      selected_branch: null, authority_level: null,
      autonomous_action: { status: FX01.v2_expected.autonomous_action, entity_ids: ['factory:dev-stall-watch'] },
    });
    expect(tick.status).toBe('source_recorded');
  });

  it('T02/M2 the second stalled tick trips TRIPPED while shadow mode still suppresses the action', async () => {
    await runFactoryTick(root, fromInput(FX01.input));
    const second = await runFactoryTick(root, fromInput({ ...FX01.input, observed_at_epoch: FX01.input.observed_at_epoch + 30 * MIN }));
    expect(second.run).toMatchObject({
      circuit_state: 'TRIPPED', selected_branch: null,
      autonomous_action: { status: 'suppressed_shadow_mode', circuit_state: 'TRIPPED' },
    });
    expect(await stallOutput(second.artifact_id!)).toMatchObject({
      consecutive_stalled_ticks: 2, tripped_entity_ids: [], shadow_entity_ids: ['factory:dev-stall-watch'],
    });
  });

  it('T03 a prioritized (live) factory entity plans a dispatch only on TRIPPED, never on WATCH', async () => {
    const at = FX01.input.observed_at_epoch;
    const live = (when: number, previous?: `sha256:${string}`): FactoryStallSnapshot => ({
      schema_version: 'factory.stall.raw_snapshot.v1', observed_at: new Date(when * 1000).toISOString(),
      observed_at_epoch: when, previous_run_artifact_id: previous ?? null,
      factory_metrics: { running_now: 0, enabled_slots: 55, stop_fill_active: true, planned_maintenance: false },
      entities: [{
        entity_id: 'factory:dev-stall-watch', entity_kind: 'factory', blocker_code: 'FACTORY_RUNNING_ZERO_STOP_FILL',
        priority_weight: 1, blocker_stage: 1, stalled_since_epoch: at, claimed_activity: [],
        capabilities: {
          lv0_bypass_lanes: [{ lane_id: 'lane-a', reversible: true, capacity: 1 }],
          lv0_constraint_break: { available: false }, lv3_owner_exception: { available: false },
        },
      }],
      source_errors: [],
    });
    const first = await executeFactoryStallJudgmentDAG(live(at));
    const saved = await saveJudgmentDAGRunArtifact({ root, record: first });
    const watch = factoryStallCliResult({ artifact_id: saved.artifact_id, record: first });
    expect(watch).toMatchObject({ circuit_state: 'WATCH', autonomous_action: { status: 'skipped_no_trip' } });
    const second = await executeFactoryStallJudgmentDAG(live(at + 30 * MIN, saved.artifact_id), {
      previous: { artifact_id: saved.artifact_id, record: first },
    });
    const tripped = factoryStallCliResult({ artifact_id: saved.artifact_id, record: second });
    expect(tripped).toMatchObject({ circuit_state: 'TRIPPED', autonomous_action: { status: 'planned_dispatch' } });
    expect(tripped).not.toHaveProperty('observation_health');
  });

  it('T07/M1 FX-03 missing Flow-map returns OBSERVATION_BLIND, never HEALTHY', async () => {
    const tick = await runFactoryTick(root, fromInput(FX03.input));
    expect(tick.run?.circuit_state).toBe(FX03.v2_expected.circuit_state);
    expect(tick.run).toMatchObject({ observation_health: 'BLIND_PRIMARY_SENSOR_MISSING', autonomous_action: { status: 'skipped_no_trip' } });
    expect(tick.status).toBe('no_source');
  });

  it('T08 FX-04 healthy control stays HEALTHY with zero false alerts', async () => {
    const tick = await runFactoryTick(root, fromInput(FX04.input));
    expect(tick.run).toMatchObject({
      circuit_state: FX04.v2_expected.circuit_state, observation_health: 'OK',
      autonomous_action: { status: FX04.v2_expected.autonomous_action },
    });
  });

  it('T09 auxiliary producer gaps on a running factory stay HEALTHY as DEGRADED_AUXILIARY', async () => {
    const tick = await runFactoryTick(root, fromInput(FX04.input, {
      source_errors: ['fuel_shortage.eligible_todo_count_unavailable', 'factory_idle.free_slots_unavailable'],
    }));
    expect(tick.run).toMatchObject({ circuit_state: 'HEALTHY', observation_health: 'DEGRADED_AUXILIARY' });
  });

  it('T10 planned maintenance does not open the circuit on running_now=0', async () => {
    const tick = await runFactoryTick(root, fromInput({
      ...FX01.input, factory_metrics: { ...FX01.input.factory_metrics, planned_maintenance: true },
    }));
    expect(tick.run).toMatchObject({ circuit_state: 'HEALTHY', autonomous_action: { status: 'skipped_no_trip' } });
  });

  it.each([
    ['critical Flow-map collection error', { source_errors: ['observation_sources.flow_map.collection_error'] }],
    ['STOP_FILL unavailable', { source_errors: ['shared_box_emergency.stop_fill_active_unavailable'] }],
    ['remote unavailable', { source_errors: ['remote_unavailable'] }],
    ['STOP_FILL not observed', { stop_fill_active: null }],
    ['running count not observed', { running_now: null }],
  ] as const)('M4 %s on an otherwise healthy tick is OBSERVATION_BLIND', async (_name, patch) => {
    const tick = await runFactoryTick(root, fromInput(FX04.input, patch as Partial<Tick>));
    expect(tick.run?.circuit_state).toBe('OBSERVATION_BLIND');
  });
});

describe('Judgment DAG v2: an open outcome source is never held forever', () => {
  it('T04/M3 FX-02 slot change 55->53 with recovery attaches a measured outcome', async () => {
    const statuses = [];
    for (const tick of FX02.sequence as Tick[]) statuses.push(await runFactoryTick(root, observation(tick)));
    const [first, second, third] = statuses;
    expect(first.status).toBe('source_recorded');
    expect(second).toMatchObject({
      status: FX02.v2_expected.outcome_status, source_artifact_id_before: first.artifact_id, source_artifact_id: null,
      comparability: { comparable: true, recovery_observed: FX02.v2_expected.recovery_observed, slot_delta: -2 },
      outcome: {
        status: 'created', failed_for_llmops: false, run_artifact_id: first.artifact_id, source_run_artifact_id: second.artifact_id,
      },
    });
    expect(third).toMatchObject({ status: 'no_source', source_artifact_id_before: null });
    expect(await bindings()).toEqual([`${first.artifact_id!.slice(7)}.json`]);
  });

  it('a topology change that persists for two stalled ticks closes the source and restarts from the new stop', async () => {
    const at = FX02.sequence[0].observed_at_epoch;
    const stop = (when: number, slots: number): Tick => ({
      observed_at_epoch: when, running_now: 0, enabled_slots: slots, stop_fill_active: true, flow_map_present: true, source_errors: [],
    });
    const source = await runFactoryTick(root, observation(stop(at, 55)));
    const once = await runFactoryTick(root, observation(stop(at + 30 * MIN, 53)));
    expect(once).toMatchObject({ status: 'pending', source_artifact_id: source.artifact_id });
    const twice = await runFactoryTick(root, observation(stop(at + 60 * MIN, 53)));
    expect(twice).toMatchObject({
      status: 'closed_topology_changed', source_artifact_id: twice.artifact_id,
      outcome: { comparable: false, recovery_observed: false, slot_delta: -2 },
    });
    expect(await bindings()).toEqual([]);
  });

  it('T05 a source incomparable for more than 7200s expires with warn_for_reflect', async () => {
    const at = FX02.sequence[0].observed_at_epoch;
    const missing = (when: number): Tick => ({
      observed_at_epoch: when, running_now: null, enabled_slots: null, stop_fill_active: false, flow_map_present: false,
      source_errors: ['observation_sources.flow_map.collection_error'],
    });
    const source = await runFactoryTick(root, observation({ ...FX02.sequence[0] }));
    expect(await runFactoryTick(root, observation(missing(at + 30 * MIN)))).toMatchObject({ status: 'pending' });
    const boundary = await runFactoryTick(root, observation(missing(at + 7200)));
    expect(boundary).toMatchObject({ status: 'pending', source_artifact_id: source.artifact_id });
    const expired = await runFactoryTick(root, observation(missing(at + 7201)));
    expect(expired).toMatchObject({
      status: 'expired_uncomparable', source_artifact_id: null,
      comparability: { comparable: false },
      outcome: { status: 'expired_uncomparable', comparable: false, warn_for_reflect: true, slot_delta: null },
    });
    expect(expired.run?.circuit_state).toBe('OBSERVATION_BLIND');
    expect(await bindings()).toEqual([]);
  });

  it('T06 recovery under the same slot count still attaches a comparable outcome', async () => {
    const at = FX02.sequence[0].observed_at_epoch;
    const source = await runFactoryTick(root, observation({
      observed_at_epoch: at, running_now: 0, enabled_slots: 53, stop_fill_active: true, flow_map_present: true, source_errors: [],
    }));
    const back = await runFactoryTick(root, observation({
      observed_at_epoch: at + 30 * MIN, running_now: 9, enabled_slots: 53, stop_fill_active: false, flow_map_present: true, source_errors: [],
    }));
    expect(back).toMatchObject({
      status: 'attached', source_artifact_id: null,
      comparability: { comparable: true }, outcome: { run_artifact_id: source.artifact_id },
    });
    expect(await bindings()).toEqual([`${source.artifact_id!.slice(7)}.json`]);
  });
});

describe('Dec 15–16 observation cuts', () => {
  const dispatch = ['consecutive_low_running_ticks', 'consecutive_zero_delegated_ticks', 'free_slots', 'running_now']
    .map(field => `factory_idle.${field}_unavailable`);
  const newlyIrrelevant = [
    'shared_box_emergency.root_drop_gb_per_hour_unavailable', 'fuel_shortage.all_skipped_consecutive_ticks_unavailable',
    'fuel_shortage.todo_total_count_unavailable', 'github_list_truncated',
  ];

  it.each([2, 5])('uses Flow-map running=%i despite four dispatch gaps', async running_now => {
    const tick = await runFactoryTick(root, fromInput(FX04.input, { running_now, source_errors: dispatch }));
    expect(tick.run).toMatchObject({
      circuit_state: 'HEALTHY', source_error_classes: { critical: 0, irrelevant: 4, unknown: 0 },
    });
  });

  it('counts irrelevant errors apart from outcomes even with no outcome index', async () => {
    const tick = await runFactoryTick(root, fromInput(FX04.input, { source_errors: newlyIrrelevant }));
    expect(tick.run).toMatchObject({ circuit_state: 'HEALTHY', observation_health: 'DEGRADED_AUXILIARY' });
    expect(await reportFactoryStallOutcomes(root, root, suite)).toMatchObject({
      summary_metrics: { evaluated_count: 0, stall_resolved_within_2h: 0 },
      observation_counts: {
        irrelevant_error_count: 4, irrelevant_only_count: 1, unevaluated_count: 1, closed_unevaluated: null,
      },
    });
  });

  it.each([null, false])('fails closed for a maintenance error even with planned=%s', async planned => {
    const tick = await runFactoryTick(root, fromInput({
      ...FX04.input, factory_metrics: { ...FX04.input.factory_metrics, planned_maintenance: planned },
      source_errors: ['factory_idle.planned_maintenance_unavailable', 'github_list_truncated'],
    }));
    expect(tick.run).toMatchObject({
      circuit_state: 'OBSERVATION_BLIND', source_error_classes: { critical: 1, irrelevant: 1, unknown: 0 },
    });
  });

  it('does not infer a STOP_FILL stall from null maintenance without an error code', async () => {
    const tick = await runFactoryTick(root, observation(FX02.sequence[0], null));
    expect(tick.run?.circuit_state).toBe('OBSERVATION_BLIND');
  });

  it('rejects unregistered errors on a running factory', async () => {
    const tick = await runFactoryTick(root, fromInput(FX04.input, { source_errors: ['github_list_truncated_v2'] }));
    expect(tick.run).toMatchObject({
      circuit_state: 'OBSERVATION_BLIND', observation_health: 'BLIND_UNKNOWN_SOURCE_ERROR',
      source_error_classes: { critical: 0, irrelevant: 0, unknown: 1 },
    });
  });

  it('keeps WATCH and TRIPPED for measured stalls despite an unknown error', async () => {
    for (const [index, state] of ['WATCH', 'TRIPPED'].entries()) {
      const tick = await runFactoryTick(root, fromInput(FX01.input, {
        observed_at_epoch: FX01.input.observed_at_epoch + index * 1800, source_errors: ['new_error'],
      }));
      expect(tick.run?.circuit_state).toBe(state);
    }
  });

  it('preserves the clean control and all ten blind sensor patterns in the 44 rows', async () => {
    const inconsistent = 'observation_sources.flow_map.runner_configuration_inconsistent';
    const collection = 'observation_sources.flow_map.collection_error';
    const remote = ['remote_unavailable', 'shared_box_emergency.stop_fill_active_unavailable'];
    const patterns: [number | null, string[]][] = [
      [8, []], [null, [inconsistent]], [null, [inconsistent]], [null, [inconsistent]],
      [null, [collection]], [null, [inconsistent]], [null, [collection, ...remote]],
      [null, [collection, ...remote]], [11, remote], [9, remote], [4, remote],
    ];
    for (const [index, [running_now, errors]] of patterns.entries()) {
      const tick = await runFactoryTick(root, fromInput(FX04.input, {
        observed_at_epoch: FX04.input.observed_at_epoch + index * 1800, running_now,
        flow_map_present: running_now !== null, stop_fill_active: errors.includes('remote_unavailable') ? null : false,
        source_errors: index ? [...dispatch, ...errors] : [],
      }));
      expect(tick.run?.circuit_state).toBe(index ? 'OBSERVATION_BLIND' : 'HEALTHY');
    }
  });

  it.each(['closed_topology_changed', 'expired_uncomparable'])('counts a repeated %s once without scoring it', async status => {
    const start = FX02.sequence[0];
    const first = await runFactoryTick(root, observation(start));
    const end = status === 'closed_topology_changed' ? FX02.sequence[1] : {
      ...start, observed_at_epoch: start.observed_at_epoch + 7201, running_now: null, flow_map_present: false,
    };
    const next = observation(end);
    // FX-02 recovery on the same runners is comparable even when slots change.
    if (status === 'closed_topology_changed') {
      next.observation_sources!.flow_map!.enabled_runners = [...RUNNERS, 'new-runner'];
    }
    const tick = await runFactoryTick(root, next);
    expect(tick.status).toBe(status);
    const log = join(root, 'ticks.jsonl');
    await writeFile(log, [tick, { out: tick }].map(row => JSON.stringify(row)).join('\n'));
    expect(await reportFactoryStallOutcomes(root, first.artifact_id!, suite, undefined, undefined, log)).toMatchObject({
      summary_metrics: { evaluated_count: 0, stall_resolved_within_2h: 0 },
      observation_counts: { unevaluated_count: 1, closed_unevaluated: { count: 1, by_status: { [status]: 1 } } },
    });
  });
});
