import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeJudgmentDAGRunArtifactId,
  createJudgmentDAGEvaluationEventSet,
  createJudgmentDAGOutcomeAttachment,
  evaluateJudgmentDAGVersions,
  evaluateJudgmentDAGVersionsBatch,
  executeJudgmentDAG,
  loadJudgmentDAGRunArtifact,
  replayJudgmentDAGRun,
  saveJudgmentDAGRunArtifact,
  type JudgmentDAG,
  type JudgmentDAGEvaluationCriterion,
  type JudgmentDAGEvaluationEventSet,
  type JudgmentDAGRunRecord
} from '../src/judgment-dag.js';
import * as replayEvaluation from '../src/judgment-dag-replay-evaluation.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'brainbase-r1-replay-'));
  roots.push(root);
  return root;
}

function dag(version: string, includeCandidateOnly = false): JudgmentDAG {
  return {
    id: 'r1-evaluation-test',
    version,
    nodes: [
      {
        id: 'context',
        node_type: 'observation',
        layer: 'context',
        scope: { type: 'project', id: 'r1-evaluation-test' },
        version: '1.0.0',
        description: 'recorded context',
        depends_on: [],
        input_contract: 'r1.input.v1',
        output_contract: 'r1.context.v1',
        runner_type: 'deterministic'
      },
      {
        id: 'judgment',
        node_type: 'judgment',
        layer: 'judgment',
        scope: { type: 'project', id: 'r1-evaluation-test' },
        version,
        description: 'versioned judgment',
        depends_on: ['context'],
        input_contract: 'r1.input.v1',
        output_contract: 'r1.judgment.v1',
        runner_type: 'deterministic'
      },
      ...(includeCandidateOnly ? [{
        id: 'candidate-only',
        node_type: 'evaluation' as const,
        layer: 'evaluation' as const,
        scope: { type: 'project' as const, id: 'r1-evaluation-test' },
        version,
        description: 'candidate-only calibration node',
        depends_on: ['judgment'],
        input_contract: 'r1.input.v1',
        output_contract: 'r1.evaluation.v1',
        runner_type: 'deterministic' as const
      }] : [])
    ],
    edges: [
      { from: 'context', to: 'judgment', relation: 'depends_on' },
      ...(includeCandidateOnly
        ? [{ from: 'judgment', to: 'candidate-only', relation: 'depends_on' as const }]
        : [])
    ]
  };
}

async function runRecord(
  runId: string,
  version: string,
  input: { prompt: string },
  includeCandidateOnly = false
): Promise<JudgmentDAGRunRecord> {
  return executeJudgmentDAG({
    run_id: runId,
    dag: dag(version, includeCandidateOnly),
    input,
    runners: {
      deterministic: {
        version: `runner-${version}`,
        run: ({ node, input: recordedInput }) => ({ node_id: node.id, input: recordedInput, version })
      }
    }
  });
}

function expectDeeplyFrozen(value: unknown): void {
  if (value === null || typeof value !== 'object') return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const child of Object.values(value as Record<string, unknown>)) expectDeeplyFrozen(child);
}

describe('R1 replay and evaluation primitives', () => {
  it('replays a fresh-loaded historical record with its exact context and runner version', async () => {
    const root = await temporaryRoot();
    const historical = await runRecord('run-baseline', 'v1', { prompt: 'recorded context' });
    const saved = await saveJudgmentDAGRunArtifact({ root, record: historical });
    const loaded = await loadJudgmentDAGRunArtifact({ root, artifact_id: saved.artifact_id });
    const runner = vi.fn(({ node, input }) => ({ node_id: node.id, input, version: 'v1' }));

    const replay = await replayJudgmentDAGRun({
      source: { artifact_id: saved.artifact_id, record: loaded },
      replay_run_id: 'run-historical-replay',
      mode: 'historical',
      runners: { deterministic: { version: 'runner-v1', run: runner } }
    });

    expect(replay.source_artifact_id).toBe(saved.artifact_id);
    expect(replay.source_run_id).toBe('run-baseline');
    expect(replay.record.run_id).toBe('run-historical-replay');
    expect(replay.record.dag).toEqual(loaded.dag);
    expect(replay.record.input).toEqual({ prompt: 'recorded context' });
    expect(runner).toHaveBeenCalledTimes(2);
    expectDeeplyFrozen(replay);

    const mismatched = vi.fn(() => ({ ok: true }));
    await expect(replayJudgmentDAGRun({
      source: { artifact_id: saved.artifact_id, record: loaded },
      replay_run_id: 'run-mismatch',
      mode: 'historical',
      runners: { deterministic: { version: 'runner-v2', run: mismatched } }
    })).rejects.toMatchObject({ code: 'runner_version_mismatch' });
    expect(mismatched).not.toHaveBeenCalled();
  });

  it('creates separate immutable outcomes and compares versions on one immutable event set', async () => {
    const root = await temporaryRoot();
    const input = { prompt: 'same historical context' };
    const baseline = await runRecord('run-baseline', 'v1', input);
    const baselineSaved = await saveJudgmentDAGRunArtifact({ root, record: baseline });
    const candidateReplay = await replayJudgmentDAGRun({
      source: { artifact_id: baselineSaved.artifact_id, record: baseline },
      replay_run_id: 'run-candidate',
      mode: 'candidate',
      candidate_dag: dag('v2', true),
      runners: {
        deterministic: {
          version: 'runner-v2',
          run: ({ node, input: recordedInput }) => ({ node_id: node.id, input: recordedInput, version: 'v2' })
        }
      }
    });
    const candidateSaved = await saveJudgmentDAGRunArtifact({ root, record: candidateReplay.record });
    expect(candidateReplay.record.input).toEqual(input);

    const baselineOutcome = createJudgmentDAGOutcomeAttachment({
      run_artifact_id: baselineSaved.artifact_id,
      record: baseline,
      observations: [
        { metric_id: 'quality', scope: 'run', value: 60 },
        { metric_id: 'quality', scope: 'node', node_id: 'judgment', value: 0.6 }
      ]
    });
    const candidateOutcome = createJudgmentDAGOutcomeAttachment({
      run_artifact_id: candidateSaved.artifact_id,
      record: candidateReplay.record,
      observations: [
        { metric_id: 'quality', scope: 'run', value: 80 },
        { metric_id: 'quality', scope: 'node', node_id: 'judgment', value: 0.8 },
        { metric_id: 'quality', scope: 'node', node_id: 'candidate-only', value: 0.9 }
      ]
    });
    expect(baselineOutcome.run_id).toBe('run-baseline');
    expect(baselineOutcome.attachment_id).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expectDeeplyFrozen(baselineOutcome);

    const mutableEvents = [{
      event_id: 'event-1',
      baseline: { artifact_id: baselineSaved.artifact_id, record: baseline, outcome: baselineOutcome },
      candidate: { artifact_id: candidateSaved.artifact_id, record: candidateReplay.record, outcome: candidateOutcome }
    }];
    const eventSet = createJudgmentDAGEvaluationEventSet({ events: mutableEvents });
    mutableEvents[0]!.event_id = 'caller-mutation';
    expect(eventSet.event_ids).toEqual(['event-1']);
    expect(eventSet.event_set_id).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expectDeeplyFrozen(eventSet);

    const comparison = evaluateJudgmentDAGVersions({
      event_set: eventSet,
      criterion: {
        criterion_id: 'quality-score',
        goal: 'increase judgment quality',
        metric_id: 'quality',
        scoring: { kind: 'numeric', direction: 'higher_is_better' }
      }
    });

    expect(comparison.event_set_id).toBe(eventSet.event_set_id);
    expect(comparison.overall).toEqual({ baseline: 60, candidate: 80, delta: 20, event_count: 1 });
    expect(comparison.node_calibration).toMatchObject([
      { node_id: 'candidate-only', status: 'candidate_only', baseline: null, candidate: null, delta: null, event_count: 0 },
      { node_id: 'context', status: 'no_observation', baseline: null, candidate: null, delta: null, event_count: 0 },
      { node_id: 'judgment', status: 'comparable', baseline: 0.6, candidate: 0.8, event_count: 1 }
    ]);
    expect(comparison.node_calibration[2]!.delta).toBeCloseTo(0.2);
    expectDeeplyFrozen(comparison);

    expect(await loadJudgmentDAGRunArtifact({ root, artifact_id: baselineSaved.artifact_id })).toEqual(baseline);
    expect(await loadJudgmentDAGRunArtifact({ root, artifact_id: candidateSaved.artifact_id }))
      .toEqual(candidateReplay.record);
    expect('outcome' in baseline).toBe(false);
  });

  it('uses a data-only pass/fail criterion without callbacks', async () => {
    const root = await temporaryRoot();
    const input = { prompt: 'pass/fail context' };
    const baseline = await runRecord('run-pass-baseline', 'v1', input);
    const candidate = await runRecord('run-pass-candidate', 'v2', input);
    const artifactA = (await saveJudgmentDAGRunArtifact({ root, record: baseline })).artifact_id;
    const artifactB = (await saveJudgmentDAGRunArtifact({ root, record: candidate })).artifact_id;
    const baselineOutcome = createJudgmentDAGOutcomeAttachment({
      run_artifact_id: artifactA,
      record: baseline,
      observations: [{ metric_id: 'accepted', scope: 'run', value: false }]
    });
    const candidateOutcome = createJudgmentDAGOutcomeAttachment({
      run_artifact_id: artifactB,
      record: candidate,
      observations: [{ metric_id: 'accepted', scope: 'run', value: true }]
    });
    const eventSet = createJudgmentDAGEvaluationEventSet({
      events: [{
        event_id: 'pass-fail-event',
        baseline: { artifact_id: artifactA, record: baseline, outcome: baselineOutcome },
        candidate: { artifact_id: artifactB, record: candidate, outcome: candidateOutcome }
      }]
    });

    const comparison = evaluateJudgmentDAGVersions({
      event_set: eventSet,
      criterion: {
        criterion_id: 'accepted-criterion',
        goal: 'accept the recorded judgment',
        metric_id: 'accepted',
        scoring: { kind: 'pass_fail', operator: 'eq', target: true }
      }
    });

    expect(comparison.overall).toEqual({ baseline: 0, candidate: 1, delta: 1, event_count: 1 });
  });

  it('fails closed for context/outcome mismatch, duplicate events, and invalid observations', async () => {
    const root = await temporaryRoot();
    const baseline = await runRecord('run-a', 'v1', { prompt: 'A' });
    const candidate = await runRecord('run-b', 'v2', { prompt: 'B' });
    const artifactA = (await saveJudgmentDAGRunArtifact({ root, record: baseline })).artifact_id;
    const artifactB = (await saveJudgmentDAGRunArtifact({ root, record: candidate })).artifact_id;
    const outcomeA = createJudgmentDAGOutcomeAttachment({
      run_artifact_id: artifactA,
      record: baseline,
      observations: [{ metric_id: 'pass', scope: 'run', value: true }]
    });
    const outcomeB = createJudgmentDAGOutcomeAttachment({
      run_artifact_id: artifactB,
      record: candidate,
      observations: [{ metric_id: 'pass', scope: 'run', value: true }]
    });

    await expect(Promise.resolve().then(() => createJudgmentDAGEvaluationEventSet({
      events: [{
        event_id: 'different-context',
        baseline: { artifact_id: artifactA, record: baseline, outcome: outcomeA },
        candidate: { artifact_id: artifactB, record: candidate, outcome: outcomeB }
      }]
    }))).rejects.toMatchObject({ code: 'context_mismatch' });

    const sameContextCandidate = await runRecord('run-c', 'v2', { prompt: 'A' });
    const sameContextArtifact = (await saveJudgmentDAGRunArtifact({
      root,
      record: sameContextCandidate
    })).artifact_id;
    const sameContextOutcome = createJudgmentDAGOutcomeAttachment({
      run_artifact_id: sameContextArtifact,
      record: sameContextCandidate,
      observations: [{ metric_id: 'pass', scope: 'run', value: true }]
    });
    const repeatedEvent = {
      event_id: 'duplicate',
      baseline: { artifact_id: artifactA, record: baseline, outcome: outcomeA },
      candidate: {
        artifact_id: sameContextArtifact,
        record: sameContextCandidate,
        outcome: sameContextOutcome
      }
    };
    expect(() => createJudgmentDAGEvaluationEventSet({
      events: [repeatedEvent, repeatedEvent]
    })).toThrow(expect.objectContaining({ code: 'invalid_request' }));

    const tamperedOutcome = { ...sameContextOutcome, attachment_id: `sha256:${'e'.repeat(64)}` };
    expect(() => createJudgmentDAGEvaluationEventSet({
      events: [{ ...repeatedEvent, event_id: 'tampered-outcome', candidate: {
        ...repeatedEvent.candidate,
        outcome: tamperedOutcome
      } }]
    })).toThrow(expect.objectContaining({ code: 'outcome_mismatch' }));

    expect(() => createJudgmentDAGOutcomeAttachment({
      run_artifact_id: artifactA,
      record: baseline,
      observations: [{ metric_id: 'quality', scope: 'run', value: Number.NaN }]
    })).toThrow(expect.objectContaining({ code: 'invalid_request' }));

    expect(() => createJudgmentDAGOutcomeAttachment({
      run_artifact_id: artifactA,
      record: baseline,
      observations: [{ metric_id: 'quality', scope: 'node', node_id: 'missing', value: 1 }]
    })).toThrow(expect.objectContaining({ code: 'invalid_request' }));
  });

  it('rejects an artifact id that does not address the supplied record', async () => {
    const root = await temporaryRoot();
    const baseline = await runRecord('run-artifact-binding', 'v1', { prompt: 'bound content' });
    const saved = await saveJudgmentDAGRunArtifact({ root, record: baseline });
    const fakeArtifactId = `sha256:${'f'.repeat(64)}`;

    expect(() => createJudgmentDAGOutcomeAttachment({
      run_artifact_id: fakeArtifactId,
      record: baseline,
      observations: [{ metric_id: 'quality', scope: 'run', value: 1 }]
    })).toThrow(expect.objectContaining({ code: 'artifact_mismatch' }));

    const runner = vi.fn(() => ({ ok: true }));
    await expect(replayJudgmentDAGRun({
      source: { artifact_id: fakeArtifactId, record: baseline },
      replay_run_id: 'run-fake-artifact-replay',
      mode: 'historical',
      runners: { deterministic: { version: 'runner-v1', run: runner } }
    })).rejects.toMatchObject({ code: 'artifact_mismatch' });
    expect(runner).not.toHaveBeenCalled();

    const outcome = createJudgmentDAGOutcomeAttachment({
      run_artifact_id: saved.artifact_id,
      record: baseline,
      observations: [{ metric_id: 'quality', scope: 'run', value: 1 }]
    });
    expect(() => createJudgmentDAGEvaluationEventSet({
      events: [{
        event_id: 'fake-artifact-event',
        baseline: { artifact_id: fakeArtifactId, record: baseline, outcome },
        candidate: { artifact_id: saved.artifact_id, record: baseline, outcome }
      }]
    })).toThrow(expect.objectContaining({ code: 'artifact_mismatch' }));
  });

  it('captures runner registrations once and rejects accessor-based substitutions', async () => {
    const root = await temporaryRoot();
    const historical = await runRecord('run-runner-capture', 'v1', { prompt: 'stable runner' });
    const saved = await saveJudgmentDAGRunArtifact({ root, record: historical });
    const runner = vi.fn(() => ({ ok: true }));
    let getterReads = 0;
    const runners = {} as Record<string, { version: string; run: typeof runner }>;
    Object.defineProperty(runners, 'deterministic', {
      enumerable: true,
      configurable: true,
      get() {
        getterReads += 1;
        return { version: getterReads === 1 ? 'runner-v1' : 'runner-v2', run: runner };
      }
    });

    await expect(replayJudgmentDAGRun({
      source: { artifact_id: saved.artifact_id, record: historical },
      replay_run_id: 'run-runner-substitution',
      mode: 'historical',
      runners
    })).rejects.toMatchObject({ code: 'invalid_request' });
    expect(getterReads).toBe(0);
    expect(runner).not.toHaveBeenCalled();
  });

  it('scores a batch in criterion order and validates event sets outside the cache', async () => {
    const record = await runRecord('batch-run', 'v1', { prompt: 'same context' }, true);
    const artifactId = computeJudgmentDAGRunArtifactId(record);
    const outcome = createJudgmentDAGOutcomeAttachment({
      record,
      run_artifact_id: artifactId,
      observations: [
        { metric_id: 'quality', scope: 'run', value: 8 },
        { metric_id: 'quality', scope: 'node', node_id: 'judgment', value: 7 },
        { metric_id: 'accepted', scope: 'run', value: true }
      ]
    });
    const run = { record, artifact_id: artifactId, outcome };
    const eventSet = createJudgmentDAGEvaluationEventSet({
      events: [{ event_id: 'batch-event', baseline: run, candidate: run }]
    });
    const criteria: readonly JudgmentDAGEvaluationCriterion[] = [
      { criterion_id: 'numeric', goal: 'quality', metric_id: 'quality',
        scoring: { kind: 'numeric', direction: 'higher_is_better' } },
      { criterion_id: 'boolean', goal: 'acceptance', metric_id: 'accepted',
        scoring: { kind: 'pass_fail', operator: 'eq', target: true } }
    ];
    const expected = criteria.map((criterion) => evaluateJudgmentDAGVersions({ event_set: eventSet, criterion }));
    const comparison = evaluateJudgmentDAGVersionsBatch({ event_set: eventSet, criteria });
    expect(comparison.comparisons).toStrictEqual(expected);
    expect(comparison.event_ids).toEqual(['batch-event']);
    expect(comparison.event_set_id).toBe(eventSet.event_set_id);
    expectDeeplyFrozen(comparison);
    const normalized = eventSet.events[0]!.baseline.record;
    expect(normalized.nodes[1]!.input).toBe(normalized.input);
    expect(normalized.nodes[1]!.dependency_outputs[0]!.output).toBe(normalized.nodes[0]!.output);

    const detached: JudgmentDAGEvaluationEventSet = JSON.parse(JSON.stringify(eventSet));
    expect(() => evaluateJudgmentDAGVersionsBatch({ event_set: detached, criteria }))
      .toThrow(expect.objectContaining({ code: 'invalid_request' }));
    expect(evaluateJudgmentDAGVersionsBatch({ event_set: Object.freeze(detached), criteria }))
      .toStrictEqual(comparison);

    const tampered = JSON.parse(JSON.stringify(eventSet));
    tampered.events[0].baseline.outcome.observations[0].value = 0;
    for (const event_set of [tampered, Object.freeze(tampered)]) {
      expect(() => evaluateJudgmentDAGVersions({ event_set, criterion: criteria[0]! }))
        .toThrow(expect.objectContaining({ code: 'outcome_mismatch' }));
      expect(() => evaluateJudgmentDAGVersionsBatch({ event_set, criteria }))
        .toThrow(expect.objectContaining({ code: 'outcome_mismatch' }));
    }
    for (const invalid of [[], [criteria[0]!, criteria[0]!], new Array(1), null]) {
      expect(() => evaluateJudgmentDAGVersionsBatch({
        event_set: eventSet,
        criteria: invalid as readonly JudgmentDAGEvaluationCriterion[]
      })).toThrow(expect.objectContaining({ code: 'invalid_request' }));
    }
  });

  it('exports the R1 implementation from the public judgment-dag subpath', () => {
    expect(replayJudgmentDAGRun).toBe(replayEvaluation.replayJudgmentDAGRun);
    expect(createJudgmentDAGOutcomeAttachment).toBe(replayEvaluation.createJudgmentDAGOutcomeAttachment);
    expect(createJudgmentDAGEvaluationEventSet).toBe(replayEvaluation.createJudgmentDAGEvaluationEventSet);
    expect(evaluateJudgmentDAGVersions).toBe(replayEvaluation.evaluateJudgmentDAGVersions);
    expect(evaluateJudgmentDAGVersionsBatch).toBe(replayEvaluation.evaluateJudgmentDAGVersionsBatch);
  });
});

describe('ratio aggregation and node contracts', () => {
  const criterion = {
    criterion_id: 'rate',
    goal: 'reduce the rate',
    metric_id: 'count',
    scoring: { kind: 'numeric', direction: 'lower_is_better', aggregator: 'ratio', denominator_metric_id: 'total' }
  } as const satisfies JudgmentDAGEvaluationCriterion;

  async function event(
    id: string,
    baseline: readonly [number, number | boolean | undefined],
    candidate: readonly [number, number | boolean | undefined],
    scope: 'run' | 'node' = 'run'
  ) {
    async function evaluationRun(side: 'baseline' | 'candidate', [count, total]: typeof baseline) {
      const record = await runRecord(id + '-' + side, side, { prompt: id }, side === 'candidate');
      const artifact_id = computeJudgmentDAGRunArtifactId(record);
      const denominator = total === undefined ? [] : [{ metric_id: 'total', scope: 'run' as const, value: total }];
      const observations = [
        { metric_id: 'count', scope: 'run' as const, value: count },
        ...(scope === 'run' ? denominator : [{ metric_id: 'total', scope: 'run' as const, value: 10 }]),
        { metric_id: 'count', scope: 'node' as const, node_id: 'judgment', value: count },
        ...denominator.map((observation) => ({ ...observation, scope: 'node' as const, node_id: 'judgment' }))
      ];
      return { artifact_id, record, outcome: createJudgmentDAGOutcomeAttachment({
        run_artifact_id: artifact_id, record, observations
      }) };
    }
    return {
      event_id: id,
      baseline: await evaluationRun('baseline', baseline),
      candidate: await evaluationRun('candidate', candidate)
    };
  }

  it('aggregates the sums at both scopes and preserves the legacy result shape', async () => {
    const event_set = createJudgmentDAGEvaluationEventSet({
      events: [await event('small', [1, 2], [0, 0]), await event('large', [2, 8], [2, 10])]
    });
    const result = evaluateJudgmentDAGVersions({ event_set, criterion });
    expect(result.overall).toMatchObject({ baseline: 0.3, candidate: 0.2, event_count: 2 });
    expect(result.node_calibration.find((node) => node.node_id === 'judgment')).toMatchObject({
      baseline: 0.3, candidate: 0.2, event_count: 2
    });
    expect(result).not.toHaveProperty('node_contract_summary');
    const { aggregator, denominator_metric_id, ...scoring } = criterion.scoring;
    const legacy = evaluateJudgmentDAGVersionsBatch({ event_set, criteria: [{ ...criterion, scoring }] });
    expect(legacy).not.toHaveProperty('node_contract_summary');
    expect(legacy.comparisons[0]).not.toHaveProperty('node_contract_summary');
    expect(legacy.comparisons[0]!.criterion.scoring).toStrictEqual(scoring);
    expect(legacy.comparisons[0]!.overall.baseline).toBe(1.5);
    const mean = evaluateJudgmentDAGVersions({
      event_set, criterion: { ...criterion, scoring: { ...scoring, aggregator: 'mean' } }
    });
    expect(mean.overall).toEqual(legacy.comparisons[0]!.overall);
    expect(mean.criterion.scoring).toHaveProperty('aggregator', 'mean');
  });

  it.each(['run', 'node'] as const)('validates %s denominators and applies the zero policy', async (scope) => {
    for (const [total, code] of [
      [undefined, 'outcome_mismatch'], [-1, 'invalid_score'], [true, 'invalid_score'], [0, 'invalid_score']
    ] as const) {
      const event_set = createJudgmentDAGEvaluationEventSet({ events: [await event('invalid', [1, total], [1, 5], scope)] });
      expect(() => evaluateJudgmentDAGVersions({ event_set, criterion })).toThrow(expect.objectContaining({ code }));
    }
    const event_set = createJudgmentDAGEvaluationEventSet({ events: [await event('zero', [1, 0], [1, 5], scope)] });
    const result = evaluateJudgmentDAGVersions({
      event_set, criterion: { ...criterion, scoring: { ...criterion.scoring, zero_denominator_policy: 'zero' } }
    });
    expect(scope === 'run' ? result.overall.baseline : result.node_calibration.find(
      (node) => node.node_id === 'judgment'
    )!.baseline).toBe(0);
  });

  it.each(['run', 'node'] as const)('classifies non-finite %s denominators on rebuilt event sets', async (scope) => {
    const event_set = createJudgmentDAGEvaluationEventSet({ events: [await event('finite', [1, 5], [1, 5])] });
    const supplied = structuredClone(event_set);
    const denominator = supplied.events[0]!.baseline.outcome.observations.find(
      (item) => item.metric_id === 'total' && item.scope === scope
    )!;
    Object.assign(denominator, { value: Number.POSITIVE_INFINITY });
    Object.freeze(supplied);
    expect(() => evaluateJudgmentDAGVersions({ event_set: supplied, criterion })).toThrow(
      expect.objectContaining({ code: 'invalid_score' })
    );
  });

  it('combines selectors, signs the delta, applies tolerances and reports missing observations in batch order', async () => {
    const event_set = createJudgmentDAGEvaluationEventSet({ events: [await event('contracts', [1, 4], [2, 4])] });
    const second = { ...criterion, criterion_id: 'higher', scoring: { ...criterion.scoring, direction: 'higher_is_better' as const } };
    const match = { node_ids: ['context', 'judgment'], layers: ['judgment'], node_types: ['judgment'] } as const;
    const node_contracts = [
      { contract_id: 'higher', criterion_id: 'higher', match },
      { contract_id: 'strict', criterion_id: 'rate', match },
      { contract_id: 'tolerated', criterion_id: 'rate', match, max_regression: 0.25 },
      { contract_id: 'missing', criterion_id: 'rate', match: { layers: ['context'] } },
      { contract_id: 'skipped', criterion_id: 'rate', match: { layers: ['evaluation'] }, missing_observation_policy: 'skip' },
      { contract_id: 'no-match', criterion_id: 'rate', match: { ...match, node_types: ['observation'] } }
    ] as const;
    const result = evaluateJudgmentDAGVersionsBatch({ event_set, criteria: [criterion, second], node_contracts });
    expect(result.node_contract_summary).toMatchObject([
      { contract_id: 'higher', status: 'pass', nodes: [{ node_id: 'judgment', signed_delta: 0.25 }] },
      { contract_id: 'strict', status: 'fail', nodes: [{ node_id: 'judgment', signed_delta: -0.25 }] },
      { contract_id: 'tolerated', status: 'pass', nodes: [{ node_id: 'judgment', signed_delta: -0.25 }] },
      { contract_id: 'missing', status: 'fail', nodes: [{ node_id: 'context', signed_delta: null }] },
      { contract_id: 'skipped', status: 'skip', nodes: [{ node_id: 'candidate-only', signed_delta: null }] },
      { contract_id: 'no-match', status: 'fail', nodes: [] }
    ]);
    const single = evaluateJudgmentDAGVersions({ event_set, criterion, node_contracts: node_contracts.slice(1) });
    expect(single).toStrictEqual(result.comparisons[0]);
    expectDeeplyFrozen(result);
    expect(() => evaluateJudgmentDAGVersions({ event_set, criterion, node_contracts })).toThrow(
      expect.objectContaining({ code: 'invalid_request' })
    );
  });
});
