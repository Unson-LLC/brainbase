import { describe, expect, it } from 'vitest';
import {
  detectSnapshot,
  factorySnapshotSchema,
  selectSnapshotTop,
  type FactoryStallSnapshot,
} from '../src/factory-stall-measurement.js';
import type { JudgmentDAG } from '../src/judgment-dag-core.js';

// Synthetic data only: no network, no DB, no real factory state.
const OBSERVED_AT = '2026-12-18T00:00:00Z';
const OBSERVED_EPOCH = Date.parse(OBSERVED_AT) / 1000;
const SHA = 'a'.repeat(40);

type RawEntity = FactoryStallSnapshot['entities'][number];

function stalled(id: string, code: string, ageSec: number, extra: Partial<RawEntity> = {}): RawEntity {
  return {
    entity_id: id,
    entity_kind: 'issue',
    blocker_code: code,
    blocker_stage: 1,
    priority_weight: 1,
    stalled_since_epoch: OBSERVED_EPOCH - ageSec,
    outcome_metric: { metric_kind: 'verify', verify_passed_count: 0 },
    ...extra,
  };
}

function rawSnapshot(entities: RawEntity[] = [], patch: Record<string, unknown> = {}): FactoryStallSnapshot {
  return {
    schema_version: 'factory.stall.raw_snapshot.v1',
    observed_at: OBSERVED_AT,
    observed_at_epoch: OBSERVED_EPOCH,
    factory_metrics: {},
    entities,
    source_errors: [],
    ...patch,
  } as FactoryStallSnapshot;
}

const parse = (raw: FactoryStallSnapshot) => factorySnapshotSchema.parse(raw);

function dagWith(evaluation?: Record<string, unknown>): JudgmentDAG {
  const nodes = evaluation === undefined ? [] : [{ id: 'judgment.detect_repeated_stall', evaluation }];
  return { id: 'test.factory-stall', version: '1', nodes, edges: [] } as unknown as JudgmentDAG;
}
const DEFAULT_DAG = dagWith();

function run(entities: RawEntity[], dag: JudgmentDAG = DEFAULT_DAG, patch: Record<string, unknown> = {}) {
  const snap = parse(rawSnapshot(entities, patch));
  const stall = detectSnapshot(snap, dag);
  return { snap, stall, top: selectSnapshotTop(snap, stall).top_bottleneck };
}

describe('factorySnapshotSchema', () => {
  it('accepts an empty snapshot and defaults claimed_activity to []', () => {
    expect(parse(rawSnapshot()).entities).toEqual([]);
    const parsed = parse(rawSnapshot([{ entity_id: 'e1', entity_kind: 'issue' }]));
    expect(parsed.entities[0].claimed_activity).toEqual([]);
  });

  it('accepts an offset datetime whose epoch matches', () => {
    const at = '2026-12-18T09:00:00+09:00';
    expect(factorySnapshotSchema.safeParse(rawSnapshot([], { observed_at: at, observed_at_epoch: OBSERVED_EPOCH })).success).toBe(true);
  });

  it('rejects a wrong schema_version and unknown keys (strict)', () => {
    expect(factorySnapshotSchema.safeParse(rawSnapshot([], { schema_version: 'factory.stall.raw_snapshot.v2' })).success).toBe(false);
    expect(factorySnapshotSchema.safeParse(rawSnapshot([], { extra: true })).success).toBe(false);
    expect(factorySnapshotSchema.safeParse(rawSnapshot([{ entity_id: 'e1', entity_kind: 'issue', unknown: 1 } as RawEntity])).success).toBe(false);
    expect(factorySnapshotSchema.safeParse(rawSnapshot([], { factory_metrics: { surprise: 1 } })).success).toBe(false);
  });

  it('rejects observed_at_epoch that does not match observed_at', () => {
    const result = factorySnapshotSchema.safeParse(rawSnapshot([], { observed_at_epoch: OBSERVED_EPOCH + 1 }));
    expect(result.success).toBe(false);
    expect(result.error!.issues.map(i => i.path)).toContainEqual(['observed_at_epoch']);
  });

  it('flags only the second occurrence of a duplicate entity_id', () => {
    const e = { entity_id: 'dup', entity_kind: 'issue' };
    const result = factorySnapshotSchema.safeParse(rawSnapshot([e, { entity_id: 'ok', entity_kind: 'issue' }, e]));
    expect(result.success).toBe(false);
    expect(result.error!.issues.map(i => i.path)).toEqual([['entities', 2]]);
  });

  it('allows stalled_since_epoch equal to observed_at_epoch but not one second later', () => {
    const at = (s: number) => rawSnapshot([{ entity_id: 'e', entity_kind: 'issue', stalled_since_epoch: s }]);
    expect(factorySnapshotSchema.safeParse(at(OBSERVED_EPOCH)).success).toBe(true);
    const future = factorySnapshotSchema.safeParse(at(OBSERVED_EPOCH + 1));
    expect(future.success).toBe(false);
    expect(future.error!.issues.map(i => i.path)).toEqual([['entities', 0]]);
  });

  it('enforces numeric and text boundaries', () => {
    const ok = (patch: Record<string, unknown>) => factorySnapshotSchema.safeParse(rawSnapshot([], patch)).success;
    const okEntity = (patch: Partial<RawEntity>) =>
      factorySnapshotSchema.safeParse(rawSnapshot([{ entity_id: 'e', entity_kind: 'issue', ...patch }])).success;
    expect(ok({ factory_metrics: { root_free_pct: 0 } })).toBe(true);
    expect(ok({ factory_metrics: { root_free_pct: 100 } })).toBe(true);
    expect(ok({ factory_metrics: { root_free_pct: 100.01 } })).toBe(false);
    expect(ok({ factory_metrics: { running_now: -1 } })).toBe(false);
    expect(ok({ factory_metrics: { running_now: 1.5 } })).toBe(false);
    expect(okEntity({ priority_weight: 0 })).toBe(false);
    expect(okEntity({ priority_weight: 0.5 })).toBe(true);
    expect(okEntity({ entity_id: '   ' })).toBe(false);
    expect(okEntity({ outcome_metric: { metric_kind: 'merge', merged_sha: SHA } })).toBe(true);
    expect(okEntity({ outcome_metric: { metric_kind: 'merge', merged_sha: SHA.toUpperCase() } })).toBe(false);
    expect(okEntity({ outcome_metric: { metric_kind: 'merge', merged_sha: SHA.slice(1) } })).toBe(false);
  });
});

describe('detectSnapshot', () => {
  it('returns HEALTHY with no observations for an empty snapshot', () => {
    const { stall, top } = run([]);
    expect(stall).toEqual({ circuit_state: 'HEALTHY', consecutive_by_blocker: {}, observations: [], tripped_entity_ids: [] });
    expect(top).toBeNull();
  });

  it('does not group entities without an observed outcome (output_delta null)', () => {
    const { stall } = run([
      stalled('no-metric', 'B', 9999, { outcome_metric: null }),
      stalled('empty-metric', 'B', 9999, { outcome_metric: { metric_kind: 'verify' } }),
      stalled('prose-only', 'B', 9999, { outcome_metric: undefined, claimed_activity: ['worked on it'] }),
    ]);
    expect(stall.observations.map(o => o.output_delta)).toEqual([null, null, null]);
    expect(stall.circuit_state).toBe('HEALTHY');
  });

  it('does not group entities missing priority, stage, stall time or blocker code', () => {
    const { stall } = run([
      stalled('a', 'B', 9999, { priority_weight: null }),
      stalled('b', 'B', 9999, { blocker_stage: null }),
      stalled('c', 'B', 9999, { stalled_since_epoch: null }),
      stalled('d', 'B', 9999, { blocker_code: null }),
    ]);
    expect(stall.circuit_state).toBe('HEALTHY');
    expect(stall.observations.find(o => o.entity_id === 'd')!.blocker_code).toBeNull();
  });

  it('measures FACTORY_RUNNING_ZERO_STOP_FILL only when running=0, stop_fill=true, maintenance=false', () => {
    const code = 'FACTORY_RUNNING_ZERO_STOP_FILL';
    const delta = (metrics: Record<string, unknown>) =>
      run([stalled('f', code, 0, { outcome_metric: null })], DEFAULT_DAG, { factory_metrics: metrics }).stall.observations[0].output_delta;
    expect(delta({ running_now: 0, stop_fill_active: true, planned_maintenance: false })).toBe(0);
    expect(delta({ running_now: 1, stop_fill_active: true, planned_maintenance: false })).toBeNull();
    expect(delta({ running_now: 0, stop_fill_active: false, planned_maintenance: false })).toBeNull();
    expect(delta({ running_now: 0, stop_fill_active: true, planned_maintenance: true })).toBeNull();
    expect(delta({ running_now: 0, stop_fill_active: true })).toBeNull();
  });

  it('uses the default 7200s threshold: 7199s is WATCH, 7200s is TRIPPED', () => {
    const watch = run([stalled('e', 'B', 7199)]).stall;
    expect(watch.circuit_state).toBe('WATCH');
    expect(watch.tripped_entity_ids).toEqual([]);
    expect(watch.consecutive_by_blocker).toEqual({ B: { ticks: 1 } });
    const tripped = run([stalled('e', 'B', 7200)]).stall;
    expect(tripped.circuit_state).toBe('TRIPPED');
    expect(tripped.tripped_entity_ids).toEqual(['e']);
  });

  it('applies per-blocker thresholds from the DAG node and trips immediately when ticks <= 1', () => {
    const dag = dagWith({ stall_thresholds_by_blocker: { FAST: { ticks: 1, seconds: 99999 }, SLOW: { ticks: 3, seconds: 60 } } });
    const { stall } = run([stalled('f', 'FAST', 0), stalled('s1', 'SLOW', 59), stalled('s2', 'SLOW', 60), stalled('d', 'OTHER', 7199)], dag);
    expect(stall.tripped_entity_ids).toEqual(['f', 's2']);
    expect(stall.circuit_state).toBe('TRIPPED');
  });

  it('rejects invalid DAG threshold settings', () => {
    expect(() => run([], dagWith({ stall_thresholds_by_blocker: { B: { ticks: 0, seconds: 1 } } }))).toThrow();
    expect(() => run([], dagWith({ stall_thresholds_by_blocker: { B: { ticks: 1, seconds: 0 } } }))).toThrow();
  });

  it('sorts tripped entity ids', () => {
    const { stall } = run([stalled('z', 'B', 7200), stalled('a', 'C', 7200), stalled('m', 'B', 7200)]);
    expect(stall.tripped_entity_ids).toEqual(['a', 'm', 'z']);
  });
});

describe('selectSnapshotTop', () => {
  it('returns null when nothing is tripped (WATCH only)', () => {
    expect(run([stalled('e', 'B', 10)]).top).toBeNull();
  });

  it('computes impact as count * max duration * max priority and ignores non-tripped codes', () => {
    const { top } = run([
      stalled('a', 'B', 8000, { priority_weight: 2, blocker_stage: 3 }),
      stalled('b', 'B', 100, { priority_weight: 5, blocker_stage: 1 }),
      stalled('w', 'WATCH_ONLY', 10, { priority_weight: 1000 }),
    ]);
    expect(top).toEqual({
      blocker_code: 'B', blocker_stage: 3, affected_entity_count: 2,
      max_stalled_duration_sec: 8000, impact_score: 2 * 8000 * 5,
    });
  });

  it('counts unmeasured entities of a tripped code when they carry stall fields', () => {
    const { top } = run([stalled('t', 'B', 7200), stalled('u', 'B', 9000, { outcome_metric: null })]);
    expect(top).toMatchObject({ affected_entity_count: 2, max_stalled_duration_sec: 9000, impact_score: 2 * 9000 });
  });

  it('breaks an impact tie by affected entity count', () => {
    const { top } = run([
      stalled('a1', 'A', 7200, { priority_weight: 2 }),
      stalled('b1', 'B', 7200), stalled('b2', 'B', 7200),
    ]);
    expect(top).toMatchObject({ blocker_code: 'B', impact_score: 14400, affected_entity_count: 2 });
  });

  it('breaks an impact and count tie by longer stall duration', () => {
    const { top } = run([stalled('a1', 'A', 7200, { priority_weight: 2 }), stalled('b1', 'B', 14400)]);
    expect(top).toMatchObject({ blocker_code: 'B', impact_score: 14400, max_stalled_duration_sec: 14400 });
  });

  it('breaks a full tie by blocker_code ascending regardless of input order', () => {
    const { top } = run([stalled('z1', 'ZED', 7200), stalled('a1', 'ALPHA', 7200), stalled('m1', 'MID', 7200)]);
    expect(top!.blocker_code).toBe('ALPHA');
  });
});
