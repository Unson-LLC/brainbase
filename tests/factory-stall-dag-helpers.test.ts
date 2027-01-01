import { describe, expect, it } from 'vitest';
import {
  buildFactoryStallJudgmentDAG,
  factorySourceErrorClassifier,
  factoryStallPreviousArtifactId,
  isFactoryStallHistoryDAG,
  type FactoryStallSnapshot,
} from '../src/factory-stall-judgment-dag.js';

const current = buildFactoryStallJudgmentDAG('test-factory');
const snapshot: FactoryStallSnapshot = {
  schema_version: 'factory.stall.raw_snapshot.v1',
  observed_at: '2026-12-09T00:00:00Z',
  observed_at_epoch: Date.parse('2026-12-09T00:00:00Z') / 1000,
  factory_metrics: {},
  entities: [],
  source_errors: [],
};

describe('isFactoryStallHistoryDAG', () => {
  // Before per-blocker thresholds, staged recovery and the source error registry.
  const previous = {
    ...current,
    version: '2026-12-08.1',
    nodes: current.nodes.map(node => {
      if (node.id === 'judgment.detect_repeated_stall') {
        return { ...node, evaluation: { criteria: ['output_delta_zero_for_prose_only', 'trip_at_2_ticks_or_7200s'] } };
      }
      if (node.id === 'resource.authority_and_branch_cut') {
        return { ...node, evaluation: { criteria: ['continue_waiting_absent', 'chat_mode_new_enforced', 'lv3_boundary_respected'] } };
      }
      return node;
    }),
  };

  it('accepts equal digests with reordered keys on the older release', () => {
    const { version, ...rest } = previous;
    expect(isFactoryStallHistoryDAG({ version, ...rest }, previous)).toBe(true);
  });

  it('accepts the exact 2026-12-08.1 to 2026-12-09.1 transition only forwards', () => {
    expect(current.version).toBe('2026-12-09.1');
    expect(isFactoryStallHistoryDAG(previous, current)).toBe(true);
    expect(isFactoryStallHistoryDAG(current, previous)).toBe(false);
  });

  it('also accepts the predecessor with the canonical source error registry only', () => {
    const withRegistry = {
      ...previous,
      nodes: previous.nodes.map(node => {
        if (node.id !== 'judgment.detect_repeated_stall') return node;
        const stall = current.nodes.find(candidate => candidate.id === node.id)!;
        const evaluation = Object.fromEntries(Object.entries(stall.evaluation ?? {})
          .filter(([key]) => key !== 'stall_thresholds_by_blocker'));
        return { ...node, evaluation };
      }),
    };
    expect(isFactoryStallHistoryDAG(withRegistry, current)).toBe(true);
  });

  it('accepts an omitted registry on the same release but rejects a modified one', () => {
    const withRegistry = (errors?: string[]) => ({
      ...current,
      nodes: current.nodes.map(node => {
        if (node.id !== 'judgment.detect_repeated_stall') return node;
        const evaluation = Object.fromEntries(Object.entries(node.evaluation ?? {})
          .filter(([key]) => key !== 'irrelevant_source_errors'));
        if (errors) evaluation.irrelevant_source_errors = errors;
        return { ...node, evaluation };
      }),
    });
    expect(isFactoryStallHistoryDAG(withRegistry(), current)).toBe(true);
    expect(isFactoryStallHistoryDAG(withRegistry(['remote_unavailable']), current)).toBe(false);
  });

  it('rejects another release, a relabeled DAG and a different scope', () => {
    expect(isFactoryStallHistoryDAG({ ...previous, version: '2026-12-08.2' }, current)).toBe(false);
    expect(isFactoryStallHistoryDAG({ ...current, version: previous.version }, current)).toBe(false);
    expect(isFactoryStallHistoryDAG(previous, buildFactoryStallJudgmentDAG('other-factory'))).toBe(false);
  });

  it('rejects changes to either contract even with the expected versions', () => {
    const tamper = (dag: typeof current) => ({
      ...dag,
      nodes: dag.nodes.map(node => node.id === 'judgment.detect_repeated_stall'
        ? { ...node, evaluation: { criteria: ['changed'] } } : node),
    });
    expect(isFactoryStallHistoryDAG(tamper(previous), current)).toBe(false);
    expect(isFactoryStallHistoryDAG(previous, tamper(current))).toBe(false);
    expect(isFactoryStallHistoryDAG(tamper(current), current)).toBe(false);
  });
});

describe('factorySourceErrorClassifier', () => {
  const classify = factorySourceErrorClassifier(current);
  const observed = {
    ...snapshot,
    factory_observation: {
      factory_id: 'test-factory', producer: 'test', collected_at_epoch: snapshot.observed_at_epoch,
      maintenance_valid_until_epoch: null, dispatch_running_now: null, flow_map: null,
    },
  };

  it('counts critical, irrelevant and unrecognized strings separately', () => {
    expect(classify({ ...observed, source_errors: [
      'remote_unavailable', 'observation_sources.flow_map.collection_error',
      'shared_box_emergency.stop_fill_active_unavailable', 'factory_idle.planned_maintenance_unavailable',
      'github_unavailable', 'worker_evidence_unavailable', 'unlisted_error',
    ] })).toEqual({ critical: 4, irrelevant: 2, unknown: 1 });
  });

  it('counts non-string errors as unknown without coercion', () => {
    expect(classify({ ...observed, source_errors: [null, 42, ['remote_unavailable'], { code: 'github_unavailable' }] }))
      .toEqual({ critical: 0, irrelevant: 0, unknown: 4 });
  });

  it('distinguishes missing observation from an observation without errors', () => {
    expect(classify({ ...snapshot, source_errors: ['remote_unavailable'] })).toBeUndefined();
    expect(classify(observed)).toEqual({ critical: 0, irrelevant: 0, unknown: 0 });
  });
});

describe('factoryStallPreviousArtifactId', () => {
  const id = `sha256:${'a'.repeat(64)}`;
  const linked = { ...snapshot, previous_run_artifact_id: id };

  it('resolves absent, snapshot-only, CLI-only and matching references', () => {
    expect(factoryStallPreviousArtifactId(snapshot)).toBeNull();
    expect(factoryStallPreviousArtifactId(linked)).toBe(id);
    expect(factoryStallPreviousArtifactId(snapshot, id)).toBe(id);
    expect(factoryStallPreviousArtifactId(linked, id)).toBe(id);
  });

  it('rejects conflicting valid references', () => {
    expect(() => factoryStallPreviousArtifactId(linked, `sha256:${'b'.repeat(64)}`))
      .toThrow('previous artifact references disagree');
  });

  it.each([id.slice(7), id.slice(0, -1), id + '0', `sha256:${'A'.repeat(64)}`, `sha256:${'g'.repeat(64)}`])(
    'rejects malformed ID %s from either source even when the other is valid', invalid => {
      expect(() => factoryStallPreviousArtifactId(linked, invalid)).toThrow('--previous-artifact-id must be a sha256 artifact ID');
      expect(() => factoryStallPreviousArtifactId({ ...snapshot, previous_run_artifact_id: invalid }, id))
        .toThrow('previous_run_artifact_id');
    },
  );
});
