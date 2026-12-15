import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import suite from '../contracts/judgment-dag/criteria/factory-stall-v2.json';
import {
  FACTORY_STALL_RECOVERY_DAG, createFactoryStallJudgmentDAGRunners, createJudgmentDAGEvaluationEventSet,
  executeFactoryStallJudgmentDAG, executeJudgmentDAG, factoryStallCliResult,
  loadJudgmentDAGRunArtifact, saveJudgmentDAGRunArtifact,
  type FactoryStallSnapshot, type JudgmentDAGRunArtifactReference, type JudgmentDAGOutcomeAttachment,
} from '../src/judgment-dag.js';

const A = 'A_BYPASS_EXECUTION';
const B = 'B_CONSTRAINT_BREAK_PR';
const C = 'C_OWNER_LV3_CARD';
const STALL = 'judgment.detect_repeated_stall';
const TOP = 'decision.select_top_bottleneck';
const CUT = 'resource.authority_and_branch_cut';
const VERIFY = 'evaluation.outcome_verify';
const FACTORY = 'FACTORY_RUNNING_ZERO_STOP_FILL';
const legacyAt = 1796731544;
const at = 1796817944;
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const suitePath = fileURLToPath(new URL('../contracts/judgment-dag/criteria/factory-stall-v2.json', import.meta.url));

type Row = FactoryStallSnapshot['entities'][number];
type Run = JudgmentDAGRunArtifactReference;
type Case = {
  id: string;
  input: FactoryStallSnapshot;
  previous?: FactoryStallSnapshot;
  branch: typeof A | typeof B | typeof C;
  target?: Record<string, string>;
  recover: (row: Row) => Row;
};

function snapshot(entities: Row[], when = at): FactoryStallSnapshot {
  return {
    schema_version: 'factory.stall.raw_snapshot.v1',
    observed_at: new Date(when * 1000).toISOString(), observed_at_epoch: when,
    factory_metrics: { running_now: 0, stop_fill_active: true, planned_maintenance: false },
    entities, source_errors: [],
  };
}

function row(entity_id: string, blocker_code: string, blocker_stage: number, age: number, outcome_metric: Row['outcome_metric'], when = at): Row {
  return {
    entity_id, entity_kind: entity_id.split(':')[0], blocker_code, blocker_stage,
    stalled_since_epoch: when - age, priority_weight: 1, outcome_metric,
    claimed_activity: ['Waiting for a response'],
  };
}

function capabilities(lane?: string, target?: string, targetRepo = 'example-org/repo-a'): NonNullable<Row['capabilities']> {
  return {
    lv0_bypass_lanes: lane ? [{ lane_id: lane, reversible: true, capacity: 1 }] : [],
    lv0_constraint_break: target ? { available: true, target_id: target, target_repo: targetRepo } : { available: false },
    lv3_owner_exception: { available: false },
  };
}

function countMetric(metric_kind: string, verify_passed_count = 0) {
  return { metric_kind, verify_passed_count };
}

const verified = (value: Row): Row => ({
  ...value, blocker_code: null,
  outcome_metric: value.outcome_metric && { ...value.outcome_metric, verify_passed_count: 1 },
});

const staging = [
  'pr:example-org/repo-b#101', 'item:201', 'track:project-a',
].map((id, index) => ({
  ...row(id, 'STAGING_AUTH_403_401', 4, 48 * 3600, index === 0 ? countMetric('pr_merge_or_verify') : null, legacyAt),
  capabilities: capabilities(undefined, 'digital_twin_default_verify', 'example-org/repo-d'),
}));
const review = [
  [301, '1111111111111111111111111111111111111111'],
  [302, '2222222222222222222222222222222222222222'],
  [303, '3333333333333333333333333333333333333333'],
  [304, '4444444444444444444444444444444444444444'],
].map(([number, head]) => ({
  ...row(`pr:example-org/repo-c#${number}`, 'SHARED_BOX_REVIEW_GATE_BLOCKED', 5, 7800,
    { metric_kind: 'remaining_files', remaining_files_count: 69 }, legacyAt),
  capabilities: {
    ...capabilities(),
    lv3_owner_exception: {
      available: true as const, category: '4. 重要な決まりの変更（オーナー特例マージ）', primary_evidence_shas: [String(head)],
    },
  },
}));
const factory = [{ ...row('track:factory', FACTORY, 4, 3600, null, legacyAt), capabilities: capabilities('non_shared_box_reversible_lane') }];

function immediate(
  id: string, observed: Row, lane: string, target: string, recover = verified,
  ownerException: NonNullable<Row['capabilities']>['lv3_owner_exception'] = { available: false },
): Case {
  return {
    id, input: snapshot([{
      ...observed, capabilities: { ...capabilities(lane, target), lv3_owner_exception: ownerException },
    }]),
    branch: A, target: { target_lane: lane }, recover,
  };
}

// These are replay inputs at the normalized producer boundary. The producer
// derives the active blocker from the raw incident measurements.
const cases: Case[] = [
  {
    id: 'golden_20261208_case1_staging_403', input: snapshot(staging, legacyAt), previous: snapshot(staging, legacyAt - 47.5 * 3600),
    branch: B, target: { target_id: 'digital_twin_default_verify' }, recover: verified,
  },
  {
    id: 'golden_20261208_case2_shared_box_4pr', input: snapshot(review, legacyAt), branch: C,
    recover: value => ({ ...value, blocker_code: null, outcome_metric: { metric_kind: 'remaining_files', remaining_files_count: 0 } }),
  },
  {
    id: 'golden_20261208_case3a_idle_zero_justified_wait', input: snapshot(factory, legacyAt), previous: snapshot(factory, legacyAt - 1800),
    branch: A, target: { target_lane: 'non_shared_box_reversible_lane' }, recover: verified,
  },
  immediate('golden_20261209_case4_watchdog_orphan_rate_limited_chat',
    { ...row('item:202', 'WATCHDOG_ORPHAN_OR_RATE_LIMITED_CHAT', 6, 1800, countMetric('recovery_guard_count')), owner_bot: 'factory-owner' },
    'queue:a:new-chat-redispatch', 'queue:b:watchdog-zero-invariant'),
  immediate('golden_20261209_case5_shared_box_load67_unable',
    row('pr:example-org/repo-b#102', 'SHARED_BOX_LOAD_OVERLOAD_UNABLE', 4, 0, countMetric('verify_pass_count')),
    'runner:low-load-verify:host-b', 'queue:b:verify-dispatch-load-gate'),
  immediate('golden_20261209_case6_github_api_403_quota_skew',
    row('host:host-a', 'GITHUB_API_QUOTA_SKEW_403', 3, 0, countMetric('healthy_quota_hosts')),
    'github-read:shared-box-graphql-cache', 'queue:b:github-graphql-batch-budget', verified,
    { available: true, category: '5. 本番鍵・権限受渡' }),
  immediate('golden_20261209_case7_duplicate_pin_pr_4x',
    row('pin_family:repo-c:develop:org-pin', 'DUPLICATE_PIN_PR_PROLIFERATION', 5, 0,
      { metric_kind: 'duplicate_pin_pr_excess', remaining_files_count: 3 }),
    'github:supersede-duplicate-pin-prs', 'queue:b:api-pin-gate-single-open-invariant',
    value => ({ ...value, blocker_code: null,
      outcome_metric: { metric_kind: 'duplicate_pin_pr_excess', remaining_files_count: 0 } })),
];

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'factory-stall-v2-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function invoke(command: string, args: string[], input?: unknown) {
  const result = spawnSync(process.execPath, [cli, command, ...args], {
    encoding: 'utf8', input: input === undefined ? undefined : JSON.stringify(input),
  });
  if (result.error) throw result.error;
  return result;
}

function ok(result: ReturnType<typeof invoke>) {
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe('');
  return JSON.parse(result.stdout);
}

async function save(record: Run['record']): Promise<Run> {
  const { artifact_id } = await saveJudgmentDAGRunArtifact({ root, record });
  return { artifact_id, record };
}

function linked(input: FactoryStallSnapshot, previous?: Run) {
  return { ...input, previous_run_artifact_id: previous?.artifact_id ?? null };
}

async function run(input: FactoryStallSnapshot, previous?: Run) {
  return save(await executeFactoryStallJudgmentDAG(linked(input, previous), { previous }));
}

const legacy = {
  ...FACTORY_STALL_RECOVERY_DAG, version: '2026-12-08.1',
  nodes: FACTORY_STALL_RECOVERY_DAG.nodes.map(node => {
    if (node.id !== STALL && node.id !== CUT) return node;
    const evaluation = Object.fromEntries(Object.entries(node.evaluation ?? {})
      .filter(([key]) => key !== 'stall_thresholds_by_blocker' && key !== 'staged_recovery_for'));
    return { ...node, evaluation };
  }),
};

async function runLegacy(input: FactoryStallSnapshot, runId: string, previous?: Run) {
  return save(await executeJudgmentDAG({
    run_id: runId, dag: legacy, input: linked(input, previous),
    runners: createFactoryStallJudgmentDAGRunners(previous, previous?.record.dag),
  }));
}

function observeOutcome(plan: Run, next: Run): JudgmentDAGOutcomeAttachment {
  return ok(invoke('judgment:dag:attach-outcome', ['--artifact-root', root,
    '--artifact-id', plan.artifact_id, '--from-run', next.artifact_id])).attachment;
}

function successMetrics(outcome: JudgmentDAGOutcomeAttachment) {
  const metrics = Object.fromEntries(outcome.observations.filter(value => value.scope === 'run')
    .map(value => [value.metric_id, value.value]));
  expect(metrics).toMatchObject({ owner_intervention_required: false, false_escalation: false, stall_resolved_within_2h: true });
  return metrics;
}

// The original case 2 is a planned review exception. The Golden fixture
// models recovery within the SLA without exercising the proposed exception.
function reviewFixtureOutcome(plan: Run): JudgmentDAGOutcomeAttachment {
  const observations = [
    { metric_id: 'owner_intervention_required', value: false },
    { metric_id: 'false_escalation', value: false },
    { metric_id: 'stall_resolved_within_2h', value: true },
    { metric_id: 'time_to_unblock_minutes', value: 30 },
  ];
  const generatedFor = {
    [STALL]: ['false_escalation', 'stall_resolved_within_2h', 'time_to_unblock_minutes'],
    [TOP]: ['false_escalation', 'stall_resolved_within_2h'],
    [CUT]: ['owner_intervention_required', 'false_escalation', 'stall_resolved_within_2h'],
  };
  return ok(invoke('judgment:dag:attach-outcome', ['--artifact-root', root, '--artifact-id', plan.artifact_id,
    '--outcome-json', '-'], [
    ...observations.map(observation => ({ ...observation, scope: 'run' })),
    ...Object.entries(generatedFor).flatMap(([node_id, ids]) => observations
      .filter(observation => ids.includes(observation.metric_id)).map(observation => ({ ...observation, scope: 'node', node_id }))),
  ])).attachment;
}

const recovery = (entry: Case, minutes = 30) => {
  const input = snapshot(entry.input.entities.map(entry.recover), entry.input.observed_at_epoch + minutes * 60);
  if (entry.input.entities[0].blocker_code === FACTORY) input.factory_metrics.running_now = 1;
  return input;
};

it('replays all seven mandatory cases through the built CLI and rejects an incomplete sample', async () => {
  expect(cases.map(entry => entry.id)).toEqual(suite.mandatory_golden_event_ids);
  expect(cases).toHaveLength(7);
  const events = [];
  const results = [];
  for (const entry of cases) {
    const prior = entry.previous && await run(entry.previous);
    const plan = ok(invoke('judgment:dag:run', ['--dag', 'factory-stall-recovery', '--input', 'stdin',
      '--artifact-root', root], linked(entry.input, prior)));
    const candidate = { artifact_id: plan.artifact_id, record: await loadJudgmentDAGRunArtifact({ root, artifact_id: plan.artifact_id }) };
    expect(plan).toMatchObject({
      schema_version: 'factory-stall-dag.cli-result.v1', circuit_state: 'TRIPPED', selected_branch: entry.branch,
      top_bottleneck: { blocker_code: entry.input.entities[0].blocker_code },
      context_sanitation: { chat_mode: 'new', carry_over_chat_history: false },
    });
    if (entry.target) expect(plan.autonomous_action.dispatch).toMatchObject(entry.target);
    else expect(plan.owner_lv3_card).toMatchObject({ card_count: 1, status: 'card_issued' });

    const base = await runLegacy(entry.input, `legacy-${entry.id}`, prior);
    const newBlocker = entry.id.startsWith('golden_20261209');
    expect(factoryStallCliResult(base).circuit_state).toBe(newBlocker ? 'WATCH' : 'TRIPPED');
    if (newBlocker) {
      expect(candidate.record.nodes.find(node => node.node_id === STALL)?.output).toMatchObject({ consecutive_stalled_ticks: 1 });
    }
    const baselineNext = newBlocker ? snapshot(entry.input.entities, at + 150 * 60) : recovery(entry);
    const baselineOutcome = entry.branch === C ? reviewFixtureOutcome(base) :
      observeOutcome(base, await runLegacy(baselineNext, `legacy-followup-${entry.id}`, base));
    const next = await run(recovery(entry), candidate);
    expect(factoryStallCliResult(next)).toMatchObject({ selected_branch: null, evaluation: { verdict: 'resolved' } });
    const outcome = entry.branch === C ? reviewFixtureOutcome(candidate) : observeOutcome(candidate, next);
    const metrics = successMetrics(outcome);
    events.push({ event_id: entry.id, baseline: { ...base, outcome: baselineOutcome }, candidate: { ...candidate, outcome } });
    results.push({ event_id: entry.id, artifact_id: candidate.artifact_id, branch: plan.selected_branch, ...metrics, verdict: 'PASS' });
  }

  const eventPath = join(root, 'golden-event-set.json');
  await writeFile(eventPath, JSON.stringify(createJudgmentDAGEvaluationEventSet({ events })));
  const gateArgs = ['--criterion-suite', suitePath, '--event-set', eventPath];
  const gateRun = invoke('judgment:dag:eval', gateArgs);
  const gate = ok(gateRun);
  expect(gate).toMatchObject({
    gate_verdict: 'PASS', passed: true, block_reasons: [], regressed_nodes: [],
    summary_metrics: { evaluated_count: 7 },
  });
  expect(gate.comparisons).toHaveLength(5);
  for (const comparison of gate.comparisons) expect(comparison.overall_signed_delta).toBeGreaterThanOrEqual(0);
  const reportRun = invoke('judgment:dag:eval', ['--criterion-suite', suitePath, '--artifact-root', root,
    '--baseline-artifacts', results.map(result => result.artifact_id).join(',')]);
  const report = ok(reportRun);
  expect(report).toMatchObject({
    summary_metrics: {
      evaluated_count: 7, owner_intervention_required: 0, false_escalation: 0, stall_resolved_within_2h: 7,
      failure_count: 0, warning_count: 0,
    },
    failures: [], warnings: [],
  });
  await writeFile(eventPath, JSON.stringify(createJudgmentDAGEvaluationEventSet({ events: events.slice(0, -1) })));
  const incomplete = invoke('judgment:dag:eval', gateArgs);
  expect(incomplete.status, incomplete.stderr).toBe(4);
  expect(JSON.parse(incomplete.stdout).block_reasons).toContain('MISSING_GOLDEN_EVENTS');

  if (process.env.FACTORY_STALL_V2_EVIDENCE_DIR) {
    const evidence = process.env.FACTORY_STALL_V2_EVIDENCE_DIR;
    await mkdir(evidence, { recursive: true });
    await writeFile(join(evidence, 'golden-eval.json'), JSON.stringify({
      case_ids: cases.map(entry => entry.id), executed_count: results.length, results,
      gate: { exit_code: gateRun.status, stdout: gateRun.stdout, stderr: gateRun.stderr },
      report: { exit_code: reportRun.status, stdout: reportRun.stdout, stderr: reportRun.stderr },
    }, null, 2) + '\n');
  }
}, 30_000);

it.each(cases.slice(3))('changes to the constraint break on measured recurrence for $id', async entry => {
  const [affected] = entry.input.entities;
  const options = affected.capabilities!;
  const initial = await run(entry.input);
  const alternativeLane = { ...options.lv0_bypass_lanes[0], lane_id: 'alternative-reversible-lane' };
  const retry = await run(snapshot([{ ...affected, capabilities: {
    ...options, lv0_bypass_lanes: [...options.lv0_bypass_lanes, alternativeLane],
  } }], at + 60), initial);
  const target = options.lv0_constraint_break;
  expect(target.available).toBe(true);
  expect(factoryStallCliResult(retry)).toMatchObject({
    selected_branch: B, output_delta: 0,
    autonomous_action: { dispatch: { target_id: target.target_id, target_repo: target.target_repo,
      chat_mode: 'new', carry_over_chat_history: false } },
    evaluation: {
      verdict: 'ineffective',
      emitted_edges: [{ from: VERIFY, to: TOP, relation: 'contradicts' }, { from: VERIFY, to: CUT, relation: 'triggers' }],
      next_tick_escalation: { force_escalate_to_lv3: false },
    },
  });
});

it('selects the constraint break for two concurrent watchdog orphans', async () => {
  const first = cases[3].input.entities[0];
  const plan = factoryStallCliResult(await run(snapshot([first, { ...first, entity_id: 'item:201' }])));
  expect(plan).toMatchObject({
    selected_branch: B, top_bottleneck: { affected_entity_count: 2 },
    autonomous_action: { dispatch: { target_id: 'queue:b:watchdog-zero-invariant' } },
  });
});

it('issues one quota card after A and B fail, and scores the expected escalation separately', async () => {
  const input = { ...cases[5].input, source_errors: [{ source: 'github', reason: 'github_unavailable' }] };
  const first = await run(input);
  const row = input.entities[0];
  const second = await run(snapshot([row], at + 60), first);
  const third = await run(snapshot([row], at + 120), second);
  const plans = [first, second, third].map(factoryStallCliResult);
  expect(plans.map(plan => plan.selected_branch)).toEqual([A, B, C]);
  for (const plan of plans.slice(1)) {
    expect(plan.evaluation).toMatchObject({
      verdict: 'ineffective',
      emitted_edges: [{ from: VERIFY, to: TOP, relation: 'contradicts' }, { from: VERIFY, to: CUT, relation: 'triggers' }],
    });
  }
  expect(plans[2]).toMatchObject({
    authority_level: 'Lv.3', autonomous_action: { status: 'skipped_requires_lv3' },
    owner_lv3_card: { card_count: 1, lv3_header: '【Lv.3 該当: 5. 本番鍵・権限受渡】' },
    evaluation: { next_tick_escalation: { force_escalate_to_lv3: true } },
  });
  const retry = snapshot([row], at + 180);
  const nextTick = factoryStallCliResult(await run(retry, third));
  expect(nextTick.owner_lv3_card).toMatchObject({
    card_id: (plans[2].owner_lv3_card as { card_id: string }).card_id,
    primary_evidence: { observed_at: retry.observed_at },
  });
  const recovered = await run(recovery(cases[5]), third);
  const outcome = observeOutcome(third, recovered);
  expect(outcome.observations).toEqual(expect.arrayContaining([
    { metric_id: 'owner_intervention_required', scope: 'run', value: true },
    { metric_id: 'false_escalation', scope: 'run', value: false },
  ]));
  if (process.env.FACTORY_STALL_V2_EVIDENCE_DIR) {
    await mkdir(process.env.FACTORY_STALL_V2_EVIDENCE_DIR, { recursive: true });
    await writeFile(join(process.env.FACTORY_STALL_V2_EVIDENCE_DIR, 'expected-quota-escalation.json'),
      JSON.stringify({ plans, next_tick: nextTick, outcome }, null, 2) + '\n');
  }
});

it('does not infer a trip from prose, a recovery, or an incomparable measurement', async () => {
  const input = cases[5].input;
  const row = input.entities[0];
  const noEvidence = await run(snapshot([{ ...row, outcome_metric: null }]));
  expect(factoryStallCliResult(noEvidence)).toMatchObject({ circuit_state: 'HEALTHY', selected_branch: null });
  const prior = await run(input);
  const noComparison = await run(snapshot([{ ...row, outcome_metric: countMetric('different_metric') }], at + 60), prior);
  expect(factoryStallCliResult(noComparison)).toMatchObject({
    circuit_state: 'HEALTHY', selected_branch: null, output_delta: null,
    evaluation: { verdict: 'insufficient_evidence', emitted_edges: [] },
  });
  const healthy = await run(snapshot([{ ...row, blocker_code: null, outcome_metric: countMetric('healthy_quota_hosts', 1) }], at + 60), prior);
  expect(factoryStallCliResult(healthy)).toMatchObject({
    circuit_state: 'HEALTHY', selected_branch: null, output_delta: 1, evaluation: { verdict: 'resolved', emitted_edges: [] },
  });
});

it('fails closed when a new blocker has no authorized route or only A has failed', async () => {
  const row = cases[5].input.entities[0];
  const onlyA = { ...row, capabilities: {
    ...row.capabilities!, lv0_constraint_break: { available: false as const },
  } };
  await expect(run(snapshot([{ ...onlyA, capabilities: { ...onlyA.capabilities, lv0_bypass_lanes: [] } }]))).rejects
    .toMatchObject({ cause: { message: 'Lv.3 card requires measured failure of both Lv.0 branches' } });
  const first = await run(snapshot([onlyA]));
  await expect(run(snapshot([onlyA], at + 60), first)).rejects
    .toMatchObject({ cause: { message: 'Lv.3 card requires measured failure of both Lv.0 branches' } });
});

it('uses the declared override, rejects malformed limits, and retains the default time boundary', async () => {
  const input = cases[5].input;
  const code = input.entities[0].blocker_code!;
  const configured = (ticks: number, seconds: number) => ({
    ...FACTORY_STALL_RECOVERY_DAG, nodes: FACTORY_STALL_RECOVERY_DAG.nodes.map(node => node.id !== STALL ? node : {
      ...node, evaluation: { stall_thresholds_by_blocker: { [code]: { ticks, seconds } } },
    }),
  });
  const execute = (dag: typeof FACTORY_STALL_RECOVERY_DAG) => executeJudgmentDAG({
    run_id: 'custom-threshold', dag, input, runners: createFactoryStallJudgmentDAGRunners(),
  });
  expect(factoryStallCliResult(await save(await execute(configured(2, 1800)))).circuit_state).toBe('WATCH');
  await expect(execute(configured(0, 1800))).rejects.toMatchObject({ cause: { message: 'invalid stall detection thresholds' } });
  await expect(execute(configured(1, -1))).rejects.toMatchObject({ cause: { message: 'invalid stall detection thresholds' } });
  const legacyRow = { ...factory[0], stalled_since_epoch: at - 7199 };
  expect(factoryStallCliResult(await run(snapshot([legacyRow]))).circuit_state).toBe('WATCH');
  expect(factoryStallCliResult(await run(snapshot([{ ...legacyRow, stalled_since_epoch: at - 7200 }]))).circuit_state).toBe('TRIPPED');
});

it('preserves consecutive history and outcome attachment across the contract rollout', async () => {
  const oldWatch = await runLegacy(snapshot(factory, legacyAt - 1800), 'old-factory-watch');
  const plan = await run(snapshot(factory, legacyAt), oldWatch);
  expect(factoryStallCliResult(plan)).toMatchObject({ selected_branch: A, circuit_state: 'TRIPPED' });
  const oldPlan = await runLegacy(snapshot(staging, legacyAt), 'old-staging-plan');
  const recovered = await run(recovery(cases[0]), oldPlan);
  successMetrics(observeOutcome(oldPlan, recovered));

  const altered = await save(await executeJudgmentDAG({
    run_id: 'altered-old-factory',
    dag: { ...legacy, nodes: legacy.nodes.map(node => ({ ...node, scope: { ...node.scope, id: 'other-scope' } })) },
    input: snapshot(factory, legacyAt - 1800), runners: createFactoryStallJudgmentDAGRunners(),
  }));
  await expect(run(snapshot(factory, legacyAt), altered)).rejects.toThrow('previous artifact identity or DAG scope/version does not match');
});

it('accepts the exact pre-registry contract at the same version and rejects altered registries', async () => {
  const prior = async (registry?: string[]) => {
    const dag = {
      ...FACTORY_STALL_RECOVERY_DAG,
      nodes: FACTORY_STALL_RECOVERY_DAG.nodes.map(node => {
        if (node.id !== STALL) return node;
        const evaluation = Object.fromEntries(Object.entries(node.evaluation ?? {})
          .filter(([key]) => key !== 'irrelevant_source_errors'));
        if (registry) evaluation.irrelevant_source_errors = registry;
        return { ...node, evaluation };
      }),
    };
    return save(await executeJudgmentDAG({
      run_id: 'pre-registry', dag, input: snapshot(factory, legacyAt - 1800),
      runners: createFactoryStallJudgmentDAGRunners(),
    }));
  };
  const plan = await run(snapshot(factory, legacyAt), await prior());
  expect(factoryStallCliResult(plan).circuit_state).toBe('TRIPPED');
  await expect(run(snapshot(factory, legacyAt), await prior(['extra']))).rejects.toThrow('DAG scope/version');
});
