/** Single-tick N1–N3 primitives extracted from #1320's base implementation.
 * No history, action capabilities, intervention or recovery evaluation.
 */
import { z } from 'zod';
import type { JudgmentDAG } from './judgment-dag-core.js';

const text = z.string().trim().min(1);
const count = z.number().int().nonnegative();
const epoch = z.number().int().nonnegative().max(8.64e12);
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const outcomeMetric = z.strictObject({
  metric_kind: text,
  merged_sha: sha.nullish(),
  verify_passed_count: count.nullish(),
  remaining_files_count: count.nullish(),
  staging_deployed_sha: sha.nullish(),
});
const entity = z.strictObject({
  entity_id: text, entity_kind: text,
  track_id: text.nullish(), owner_bot: text.nullish(),
  priority_weight: z.number().positive().max(Number.MAX_SAFE_INTEGER).nullish(),
  blocker_code: text.nullish(), blocker_stage: count.nullish(),
  stalled_since_epoch: epoch.nullish(), outcome_metric: outcomeMetric.nullish(),
  claimed_activity: z.array(text).default([]),
});
export const factorySnapshotSchema = z.strictObject({
  schema_version: z.literal('factory.stall.raw_snapshot.v1'),
  observed_at: z.iso.datetime({ offset: true }), observed_at_epoch: epoch,
  factory_metrics: z.strictObject({
    running_now: count.nullish(), enabled_slots: count.nullish(),
    delegated_last_tick: count.nullish(), stop_fill_active: z.boolean().nullish(),
    planned_maintenance: z.boolean().nullish(), root_free_gb: z.number().nonnegative().nullish(),
    root_free_pct: z.number().min(0).max(100).nullish(),
  }),
  entities: z.array(entity), source_errors: z.array(z.json()),
}).superRefine((value, ctx) => {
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
export type FactoryStallSnapshot = z.input<typeof factorySnapshotSchema>;
type Snapshot = z.output<typeof factorySnapshotSchema>;
type Entity = Snapshot['entities'][number];

// With no prior tick, an observed outcome starts a baseline at zero;
// prose-only activity cannot establish progress. This never claims recovery.
function measure(row: Entity, raw: Snapshot): number | null {
  if (row.blocker_code === 'FACTORY_RUNNING_ZERO_STOP_FILL') {
    return raw.factory_metrics.running_now === 0 && raw.factory_metrics.stop_fill_active === true &&
      raw.factory_metrics.planned_maintenance === false ? 0 : null;
  }
  const metric = row.outcome_metric;
  return metric && (metric.merged_sha != null || metric.verify_passed_count != null ||
    metric.remaining_files_count != null || metric.staging_deployed_sha != null) ? 0 : null;
}

export function detectSnapshot(raw: Snapshot, dag: JudgmentDAG) {
  const settings = z.object({
    stall_thresholds_by_blocker: z.record(text, z.strictObject({ ticks: count.positive(), seconds: epoch.positive() })).optional(),
  }).parse(dag.nodes.find(n => n.id === 'judgment.detect_repeated_stall')?.evaluation ?? {});
  const groups = new Map<string, Entity[]>();
  const observations = raw.entities.map(row => {
    const output_delta = measure(row, raw);
    if (row.blocker_code && row.priority_weight != null && row.blocker_stage != null &&
        row.stalled_since_epoch != null && output_delta === 0) {
      const rows = groups.get(row.blocker_code) ?? [];
      rows.push(row);
      groups.set(row.blocker_code, rows);
    }
    return { entity_id: row.entity_id, blocker_code: row.blocker_code ?? null, output_delta };
  });
  const tripped = [...groups].flatMap(([code, rows]) => {
    const limit = settings.stall_thresholds_by_blocker?.[code] ?? { ticks: 2, seconds: 7200 };
    return rows.filter(row => limit.ticks <= 1 || raw.observed_at_epoch - row.stalled_since_epoch! >= limit.seconds)
      .map(row => row.entity_id);
  });
  return {
    circuit_state: tripped.length ? 'TRIPPED' : groups.size ? 'WATCH' : 'HEALTHY',
    consecutive_by_blocker: Object.fromEntries([...groups.keys()].map(code => [code, { ticks: 1 }])),
    observations, tripped_entity_ids: tripped.sort(),
  };
}

export function selectSnapshotTop(raw: Snapshot, stall: ReturnType<typeof detectSnapshot>) {
  const tripped = new Set(stall.tripped_entity_ids);
  const codes = new Set(raw.entities.filter(row => tripped.has(row.entity_id)).map(row => row.blocker_code!));
  const candidates = [...codes].map(code => {
    const impacted = new Set(stall.observations.filter(row => row.blocker_code === code &&
      (row.output_delta === null || row.output_delta === 0)).map(row => row.entity_id));
    const rows = raw.entities.filter(row => impacted.has(row.entity_id) && row.stalled_since_epoch != null &&
      row.blocker_stage != null && row.priority_weight != null);
    const duration = Math.max(...rows.map(row => raw.observed_at_epoch - row.stalled_since_epoch!));
    return {
      blocker_code: code, blocker_stage: Math.max(...rows.map(row => row.blocker_stage!)),
      affected_entity_count: rows.length, max_stalled_duration_sec: duration,
      impact_score: rows.length * duration * Math.max(...rows.map(row => row.priority_weight!)),
    };
  });
  candidates.sort((a, b) => b.impact_score - a.impact_score || b.affected_entity_count - a.affected_entity_count ||
    b.max_stalled_duration_sec - a.max_stalled_duration_sec || (a.blocker_code < b.blocker_code ? -1 : a.blocker_code > b.blocker_code ? 1 : 0));
  return { top_bottleneck: candidates[0] ?? null };
}
