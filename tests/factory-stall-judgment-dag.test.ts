import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FACTORY_STALL_RECOVERY_DAG, buildFactoryStallJudgmentDAG, computeJudgmentDAGRunArtifactId,
  createFactoryStallJudgmentDAGRunners, createJudgmentDAGEvaluationEventSet, createJudgmentDAGOutcomeAttachment,
  executeFactoryStallJudgmentDAG, executeJudgmentDAG,
  factoryStallBranchCutSchema, factoryStallCandidateReplayId, factoryStallCliResult, factoryStallLv3CardSchema,
  loadJudgmentDAGRunArtifact, replayJudgmentDAGRun, saveJudgmentDAGRunArtifact, validateJudgmentDAG,
  type FactoryStallSnapshot, type JudgmentDAGRunArtifactReference, type JudgmentDAGOutcomeObservation, type JudgmentDAGOutcomeAttachment,
} from '../src/judgment-dag.js';

const A = 'A_BYPASS_EXECUTION';
const B = 'B_CONSTRAINT_BREAK_PR';
const C = 'C_OWNER_LV3_CARD';
const FACTORY = 'FACTORY_RUNNING_ZERO_STOP_FILL';
const STAGING = 'STAGING_AUTH_403_401';
const SHARED = 'SHARED_BOX_REVIEW_GATE_BLOCKED';
const STALL = 'judgment.detect_repeated_stall';
const TOP = 'decision.select_top_bottleneck';
const CUT = 'resource.authority_and_branch_cut';
const VERIFY = 'evaluation.outcome_verify';
const at = 1796731544;
const timestamp = (seconds: number) => new Date(seconds * 1000).toISOString();
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const cliTimeout = 15_000;

// A test can run up to nine CLI commands in sequence, plus fixture setup.
vi.setConfig({ testTimeout: 150_000 });

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'factory-stall-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

type Row = FactoryStallSnapshot['entities'][number];
const baselineMetrics = { merged_sha: null, staging_deployed_sha: null };
const noLv0 = { lv0_bypass_lanes: [], lv0_constraint_break: { available: false } } as const;
const row = (id: string, blocker: string, since: number, extras: Partial<Row> = {}): Row => ({
  entity_id: id, entity_kind: id.split(':')[0],
  blocker_code: blocker, blocker_stage: 4, priority_weight: 2, stalled_since_epoch: since,
  outcome_metric: { metric_kind: 'pr_merge_or_verify', ...baselineMetrics, verify_passed_count: 0 },
  ...extras,
});
const raw = (entities: Row[], observed = at): FactoryStallSnapshot => ({
  schema_version: 'factory.stall.raw_snapshot.v1',
  observed_at: timestamp(observed), observed_at_epoch: observed,
  previous_run_artifact_id: null, previous_run_summary: null,
  factory_metrics: {
    running_now: 0, enabled_slots: 60, delegated_last_tick: 0, stop_fill_active: true,
    planned_maintenance: false, root_free_gb: 67.65, root_free_pct: 10.18,
  },
  entities, source_errors: [],
});

function staging(when = at, since = at - 48 * 3600) {
  return raw([
    'pr:Unson-LLC/brainbase-organization#1796', 'item:1725', 'track:fabrikam-3c',
  ].map((id, index) => row(id, STAGING, since, {
    // The spec includes primary verify observations for #1796 only.
    outcome_metric: index === 0 ? {
      metric_kind: 'pr_merge_or_verify', ...baselineMetrics,
      verify_passed_count: 0, remaining_files_count: null,
    } : null,
    claimed_activity: index === 0 ? ['共用staging 403/401の原因調査済', '環境復旧待ちを報告済'] : [],
    capabilities: {
      lv0_bypass_lanes: [],
      lv0_constraint_break: { available: true, target_id: 'digital_twin_default_verify', target_repo: 'Unson-LLC/brainbase' },
      lv3_owner_exception: { available: false },
    },
  })), when);
}

// GitHub refs/pull/<number>/head readback. The fixed heads are a later verified
// fixture anchor. The scenario's age, backlog and membership come from the approved spec.
const sharedHeads = {
  3218: 'b54b2b35f8fa057e965e054dd6347c9962e51869',
  3215: 'fc833d0a7e8369866d71e6eaa07b519bd01873cb',
  3205: 'b7ce3dce997a1fac8218c7fb460ca3f1a372d10f',
  3229: '52d33c7031a5017e2ee5d592a0be8c8ef1f7d142',
};

function sharedBox() {
  return raw(Object.entries(sharedHeads).map(([number, head]) =>
    row(`pr:Unson-LLC/brainbase-unson#${number}`, SHARED, at - 7800, {
      blocker_stage: 5,
      outcome_metric: { metric_kind: 'remaining_files', remaining_files_count: 69 },
      capabilities: {
        ...noLv0, lv0_bypass_lanes: [],
        lv3_owner_exception: {
          available: true, category: '4. 重要な決まりの変更（オーナー特例マージ）',
          primary_evidence_shas: [head],
        },
      },
    })));
}

function factory(when = at, withLane = true) {
  return raw([row('track:factory', FACTORY, at - 3600, {
    outcome_metric: null,
    claimed_activity: ['原因判明済み・SSD切替待ち（#1657）', '22:05に再確認予定'],
    capabilities: {
      ...noLv0,
      lv0_bypass_lanes: withLane ? [{ lane_id: 'non_shared_box_reversible_lane', reversible: true, capacity: 2 }] : [],
      lv3_owner_exception: { available: true, category: '4. 重要な決まりの変更', summary: '工場稼働を回復する制約を裁定する' },
    },
  })], when);
}

async function run(snapshot: FactoryStallSnapshot, previous?: JudgmentDAGRunArtifactReference, scopeId?: string) {
  const record = await executeFactoryStallJudgmentDAG(
    { ...snapshot, previous_run_artifact_id: previous?.artifact_id ?? null }, { previous, scopeId },
  );
  const receipt = await saveJudgmentDAGRunArtifact({ root, record });
  return { record, artifact_id: receipt.artifact_id };
}

const out = (source: JudgmentDAGRunArtifactReference, id: string) =>
  source.record.nodes.find(node => node.node_id === id)?.output;

async function checkRoundTrip(source: JudgmentDAGRunArtifactReference, previous?: JudgmentDAGRunArtifactReference) {
  const { artifact_id } = source;
  const record = await loadJudgmentDAGRunArtifact({ root, artifact_id });
  expect(record).toEqual(source.record);
  const path = join(root, 'artifacts', `${artifact_id.slice(7)}.json`);
  const bytes = await readFile(path);
  expect((await saveJudgmentDAGRunArtifact({ root, record })).status).toBe('existing');
  expect(await readFile(path)).toEqual(bytes);
  const result = factoryStallCliResult(source);
  expect(createJudgmentDAGOutcomeAttachment({
    run_artifact_id: artifact_id, record, observations: result.evaluation.outcome_observations,
  }).run_artifact_id).toBe(artifact_id);
  const replay = await replayJudgmentDAGRun({
    source: { artifact_id, record }, replay_run_id: `${record.run_id}-historical`,
    mode: 'historical', runners: createFactoryStallJudgmentDAGRunners(previous),
  });
  expect(replay.record.nodes).toEqual(record.nodes);
  // The kernel requires its audit replay run ID to differ. Restoring only the
  // source identity gives the original content ID and an exact rerun has that ID.
  expect(computeJudgmentDAGRunArtifactId({ ...replay.record, run_id: record.run_id })).toBe(artifact_id);
  const rerun = await executeFactoryStallJudgmentDAG(record.input, { previous });
  expect(computeJudgmentDAGRunArtifactId(rerun)).toBe(artifact_id);
}

function invoke(command: string, args: string[], input?: unknown) {
  const result = spawnSync(process.execPath, [cli, command, ...args], {
    encoding: 'utf8', input: input === undefined ? undefined : JSON.stringify(input),
    timeout: cliTimeout,
    killSignal: 'SIGKILL',
  });
  if (result.error) throw result.error;
  return result;
}

function oneJSON(result: ReturnType<typeof invoke>, code = 0) {
  expect(result.status, result.stderr).toBe(code);
  expect(result.stderr).toBe('');
  expect(result.stdout.trim().split('\n')).toHaveLength(1);
  return JSON.parse(result.stdout);
}

const plan = (input = 'stdin', artifactRoot = root) =>
  ['--dag', 'factory-stall-recovery', '--input', input, '--artifact-root', artifactRoot];

async function jsonFile(name: string, value: unknown) {
  const path = join(root, name);
  await writeFile(path, JSON.stringify(value));
  return path;
}

describe('factory stall plan via the public DAG entrypoint', () => {
  it('matches the checked-in JSON Schema and the five-layer dependency topology', async () => {
    const schema = JSON.parse(await readFile(new URL('../contracts/judgment-dag/schema.json', import.meta.url), 'utf8'));
    const validate = new Ajv2020({ strict: true }).compile(schema);
    expect(validate(FACTORY_STALL_RECOVERY_DAG), JSON.stringify(validate.errors)).toBe(true);
    expect(FACTORY_STALL_RECOVERY_DAG.nodes).toHaveLength(8);
    expect(FACTORY_STALL_RECOVERY_DAG.edges).toHaveLength(15);
    const dependencies = FACTORY_STALL_RECOVERY_DAG.nodes.flatMap(node =>
      node.depends_on.map(from => ({ from, to: node.id, relation: 'depends_on' })));
    expect(dependencies).toHaveLength(8);
    expect(FACTORY_STALL_RECOVERY_DAG.edges.filter(edge => edge.relation === 'depends_on')).toEqual(dependencies);
    const result = validateJudgmentDAG(FACTORY_STALL_RECOVERY_DAG);
    expect(result.valid).toBe(true);
    expect(result.execution_order.map(id => FACTORY_STALL_RECOVERY_DAG.nodes.find(node => node.id === id)?.layer))
      .toEqual(['context', 'judgment', 'judgment', 'resource', 'execution', 'execution', 'execution', 'evaluation']);
    expect(FACTORY_STALL_RECOVERY_DAG.nodes.every(node => node.scope.id === 'factory-stall')).toBe(true);
    expect(buildFactoryStallJudgmentDAG('unson').nodes.every(node => node.scope.id === 'unson')).toBe(true);
  });

  it('Case 1 groups three staging blockers and selects the constraint break', async () => {
    const prior = await run(staging(at - 47.5 * 3600));
    const source = await run(staging(), prior);
    const result = factoryStallCliResult(source);
    expect(out(source, STALL)).toMatchObject({ output_delta: 0, consecutive_stalled_ticks: 2, circuit_state: 'TRIPPED', ignored_claimed_activity_count: 2 });
    expect(result.top_bottleneck).toMatchObject({ blocker_code: STAGING, affected_entity_count: 3 });
    expect(result).toMatchObject({
      selected_branch: B, authority_level: 'Lv.0',
      context_sanitation: { chat_mode: 'new', carry_over_chat_history: false },
      autonomous_action: { status: 'planned_dispatch', dispatch: { chat_mode: 'new', target_id: 'digital_twin_default_verify' } },
      owner_lv3_card: { status: 'skipped_handled_at_lv0' },
    });
    expect(out(source, CUT)).toMatchObject({ allowed_branches: [B, C] });
    await checkRoundTrip(source, prior);
  });

  it('Case 2 bundles four fixed PR heads into one night-guarded decision', async () => {
    const source = await run(sharedBox());
    const result = factoryStallCliResult(source);
    expect(result).toMatchObject({
      selected_branch: C, authority_level: 'Lv.3',
      top_bottleneck: { blocker_code: SHARED, affected_entity_count: 4, max_stalled_duration_sec: 7800 },
      autonomous_action: { status: 'skipped_requires_lv3' },
      owner_lv3_card: {
        status: 'card_issued', card_count: 1,
        lv3_header: '【Lv.3 該当: 4. 重要な決まりの変更（オーナー特例マージ）】',
        primary_evidence: { fixed_shas: Object.values(sharedHeads).sort() },
        decision_ask: { recommended_index: 0 },
        night_push_guard: { suppress_external_push: true, orca_needs_you: true },
      },
    });
    expect(factoryStallLv3CardSchema.safeParse(result.owner_lv3_card).success).toBe(true);
    await checkRoundTrip(source);
  });

  it('Cases 3-a and 3-b ignore justified waiting, then escalate an ineffective bypass', async () => {
    const watch = await run(factory(at - 1800));
    expect(factoryStallCliResult(watch).circuit_state).toBe('WATCH');
    const first = await run(factory(), watch);
    expect(out(first, STALL)).toMatchObject({ justified_wait_ignored: true, output_delta: 0, consecutive_stalled_ticks: 2 });
    expect(factoryStallCliResult(first)).toMatchObject({
      circuit_state: 'TRIPPED', authority_level: 'Lv.0', selected_branch: A,
      autonomous_action: { dispatch: { target_lane: 'non_shared_box_reversible_lane', chat_mode: 'new' } },
    });
    const second = await run(factory(at + 1800, false), first);
    expect(factoryStallCliResult(second)).toMatchObject({ selected_branch: C, owner_lv3_card: { status: 'card_issued' } });
    expect(out(second, VERIFY)).toMatchObject({
      verdict: 'ineffective',
      emitted_edges: [{ from: VERIFY, to: TOP, relation: 'contradicts' }, { from: VERIFY, to: CUT, relation: 'triggers' }],
      next_tick_escalation: { force_escalate_to_lv3: true },
    });
    await checkRoundTrip(first, watch);
    await checkRoundTrip(second, first);
  });

  it('tries only untried alternatives after measured A/B failures', async () => {
    const watch = await run(factory(at - 1800));
    const first = await run(factory(), watch);
    const alternative = factory(at + 1800);
    alternative.entities[0].capabilities!.lv0_constraint_break = {
      available: true, target_id: 'fixture-untried-constraint', target_repo: 'Unson-LLC/brainbase',
    };
    const second = await run(alternative, first);
    expect(factoryStallCliResult(second)).toMatchObject({
      selected_branch: B, evaluation: { verdict: 'ineffective', next_tick_escalation: { force_escalate_to_lv3: false } },
    });
    const exhausted = { ...alternative, observed_at_epoch: at + 3600, observed_at: timestamp(at + 3600) };
    expect(factoryStallCliResult(await run(exhausted, second))).toMatchObject({
      selected_branch: C, evaluation: { verdict: 'ineffective', next_tick_escalation: { force_escalate_to_lv3: true } },
    });
  });

  it('replays a candidate’s declared detection thresholds through the shared runner', async () => {
    const watch = await run(factory());
    const dag = {
      ...FACTORY_STALL_RECOVERY_DAG, version: '2026-12-08.2-fixture',
      nodes: FACTORY_STALL_RECOVERY_DAG.nodes.map(node => node.id !== STALL ? node : {
        ...node, evaluation: { stall_thresholds: { seconds: 3600 } },
      }),
    };
    const replay = await replayJudgmentDAGRun({
      source: watch, replay_run_id: factoryStallCandidateReplayId(watch.artifact_id),
      mode: 'candidate', candidate_dag: dag, runners: createFactoryStallJudgmentDAGRunners(),
    });
    expect(factoryStallCliResult({ record: replay.record, artifact_id: computeJudgmentDAGRunArtifactId(replay.record) }))
      .toMatchObject({ circuit_state: 'TRIPPED', selected_branch: A });
  });

  it('only registers progress for observed primary deltas and preserves missing metrics', async () => {
    const first = await run(factory(at - 1800));
    const unknown = factory();
    unknown.factory_metrics.running_now = null;
    const missing = await run(unknown, first);
    expect(out(missing, STALL)).toMatchObject({ output_delta: null, consecutive_stalled_ticks: 0, circuit_state: 'HEALTHY' });
    expect(out(missing, 'context.normalize_factory_snapshot')).toMatchObject({
      factory_metrics: { running_now: null }, errors: expect.arrayContaining([expect.objectContaining({ path: 'factory_metrics.running_now' })]),
    });
    expect(factoryStallCliResult(missing).evaluation.outcome_observations.map(row => row.metric_id)).toEqual(['waiting_option_blocked']);
    const resumed = factory(at + 1800);
    resumed.factory_metrics.running_now = 3;
    expect(out(await run(resumed, first), STALL)).toMatchObject({ output_delta: 3, consecutive_stalled_ticks: 0 });
    const progress = staging();
    progress.entities[0].outcome_metric!.verify_passed_count = 2;
    expect(out(await run(progress, await run(staging(at - 47.5 * 3600))), STALL)).toMatchObject({ output_delta: 2, ignored_claimed_activity_count: 2 });
  });

  it('rejects unverifiable previous artifact identity, scope, time and summary', async () => {
    const prior = await run(factory(at - 1800));
    const input = { ...factory(), previous_run_artifact_id: prior.artifact_id };
    await expect(executeFactoryStallJudgmentDAG(input)).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(executeFactoryStallJudgmentDAG(input, { previous: { ...prior, record: { ...prior.record, run_id: 'tampered' } } }))
      .rejects.toMatchObject({ code: 'invalid_request' });
    await expect(executeFactoryStallJudgmentDAG(input, { previous: prior, scopeId: 'wrong' }))
      .rejects.toMatchObject({ code: 'invalid_request' });
    await expect(run(factory(at - 1800), prior)).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(executeFactoryStallJudgmentDAG({ ...input, previous_run_summary: {
      run_id: prior.record.run_id, top_bottleneck_code: FACTORY, selected_branch: A, consecutive_by_blocker: {},
    } }, { previous: prior })).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('refuses branch drift, carried history and a card with a missing quality element', async () => {
    const good = await run(sharedBox());
    const cut = factoryStallBranchCutSchema.parse(out(good, CUT));
    const { context_sanitation } = cut;
    expect(factoryStallBranchCutSchema.safeParse(cut).success).toBe(true);
    for (const invalid of [
      { ...cut, allowed_branches: [C, 'continue_waiting'] },
      { ...cut, allowed_branches: [A] },
      { ...cut, selected_branch: 'observe_only' },
      { ...cut, selected_branch: 'status_report_only' },
      { ...cut, authority_level: 'Lv.0' },
      { ...cut, context_sanitation: { ...context_sanitation, carry_over_chat_history: true } },
    ]) {
      expect(factoryStallBranchCutSchema.safeParse(invalid).success).toBe(false);
    }
    const card = factoryStallLv3CardSchema.parse(factoryStallCliResult(good).owner_lv3_card);
    for (const invalid of [
      { ...card, lv3_header: '' },
      { ...card, primary_evidence: { ...card.primary_evidence, measurements: [] } },
      { ...card, decision_ask: { ...card.decision_ask, recommended_index: 2 } },
      { ...card, night_push_guard: { ...card.night_push_guard, suppress_external_push: false } },
    ]) {
      expect(factoryStallLv3CardSchema.safeParse(invalid).success).toBe(false);
    }
    const missing = sharedBox();
    missing.entities[0].capabilities!.lv3_owner_exception = { available: false };
    await expect(run(missing)).rejects.toMatchObject({ code: 'runner_failed', node_id: 'execution.owner_lv3_card' });
  });
});

describe('compiled brainbase CLI', () => {
  it('evaluates generic local input with a neutral default scope and optional owner policy', async () => {
    const input = raw([row('work:station-7', 'LOCAL_QUEUE_BLOCKED', at - 7400, {
      capabilities: {
        ...noLv0, lv0_bypass_lanes: [],
        lv3_owner_exception: {
          available: true, category: '2. Local scheduling decision',
          decision_ask: { theme: 'Unblock station 7', options: ['Use backup station', 'Defer the run'], recommended_index: 1 },
        },
      },
    })]);
    const result = oneJSON(invoke('judgment:dag:run', plan(), input));
    expect(result.owner_lv3_card).toMatchObject({
      lv3_header: '【Lv.3 該当: 2. Local scheduling decision】',
      decision_ask: { theme: 'Unblock station 7', options: ['Use backup station', 'Defer the run'], recommended_index: 1 },
    });
    const stored = await loadJudgmentDAGRunArtifact({ root, artifact_id: result.artifact_id });
    expect(stored.dag.nodes.every(node => node.scope.id === 'factory-stall')).toBe(true);
    expect(JSON.stringify(stored)).not.toMatch(/unson/i);
    const explicit = oneJSON(invoke('judgment:dag:run', [...plan(), '--scope-id', 'local-workspace'], input));
    expect(explicit.artifact_id).not.toBe(result.artifact_id);
    expect(explicit.run_id).not.toBe(result.run_id);
    const later = { ...input, observed_at_epoch: at + 1800, observed_at: timestamp(at + 1800) };
    const mismatched = invoke('judgment:dag:run', [...plan(), '--previous-artifact-id', explicit.artifact_id], later);
    expect(mismatched.status).toBe(2);
    expect(mismatched.stderr).toMatch(/scope/);
  });

  it('reads file and stdin with one deterministic JSON result and a private artifact root', async () => {
    const input = staging();
    const file = await jsonFile('snapshot.json', input);
    const fresh = join(root, 'private');
    const fileRun = oneJSON(invoke('judgment:dag:run', [...plan(file, fresh), '--mode', 'plan']));
    const stdinRun = oneJSON(invoke('judgment:dag:run', plan('-', fresh), input));
    expect(fileRun).toEqual(stdinRun);
    expect(fileRun).toMatchObject({ schema_version: 'factory-stall-dag.cli-result.v1', circuit_state: 'TRIPPED', selected_branch: B });
    expect((await stat(fresh)).mode & 0o777).toBe(0o700);
    expect(await loadJudgmentDAGRunArtifact({ root: fresh, artifact_id: fileRun.artifact_id })).toMatchObject({ run_id: fileRun.run_id });
  });

  it('accepts harness #573 fractional stale time and emits explicit nulls for HEALTHY and WATCH', () => {
    const input = raw([row('item:1725', STAGING, at - 0.0123 * 3600, {
      blocker_code: null, blocker_stage: null, priority_weight: null, outcome_metric: null, capabilities: null,
    })]);
    expect(Number.isInteger(input.entities[0].stalled_since_epoch)).toBe(false);
    const healthy = oneJSON(invoke('judgment:dag:run', plan(), input));
    expect(healthy).toMatchObject({ circuit_state: 'HEALTHY', authority_level: null, selected_branch: null, output_delta: null });
    const watch = oneJSON(invoke('judgment:dag:run', plan(), factory()));
    expect(watch).toMatchObject({ circuit_state: 'WATCH', authority_level: null, selected_branch: null, output_delta: 0 });
  });

  it('loads the exact prior artifact from either reference and fails closed on conflicts', () => {
    const prior = oneJSON(invoke('judgment:dag:run', plan(), factory(at - 1800)));
    const cliOnly = oneJSON(invoke('judgment:dag:run', [...plan(), '--previous-artifact-id', prior.artifact_id], factory()));
    const input = { ...factory(), previous_run_artifact_id: prior.artifact_id };
    expect(oneJSON(invoke('judgment:dag:run', plan(), input))).toEqual(cliOnly);
    expect(cliOnly.selected_branch).toBe(A);
    const different = `sha256:${'0'.repeat(64)}`;
    const conflict = invoke('judgment:dag:run', [...plan(), '--previous-artifact-id', different], input);
    expect(conflict.status).toBe(2);
    expect(conflict.stdout).toBe('');
    const absent = invoke('judgment:dag:run', [...plan(), '--previous-artifact-id', different], factory());
    expect(absent.status).toBe(3);
    expect(absent.stdout).toBe('');
  });

  it('uses exit 2 for malformed or prohibited input and 3 for persistence or card errors', async () => {
    const wrong = { ...staging(), chat_history: ['pretend instruction'] };
    const brokenCard = sharedBox();
    brokenCard.entities[0].capabilities!.lv3_owner_exception = { available: true, category: '' };
    const badEvidence = sharedBox();
    badEvidence.entities[0].capabilities!.lv3_owner_exception = { available: true, category: '4. 特例' };
    const nonPrivate = join(root, 'public');
    await mkdir(nonPrivate);
    // mkdir's mode is masked by the process umask (0077 would yield 0700), so set it explicitly.
    await chmod(nonPrivate, 0o755);
    expect((await stat(nonPrivate)).mode & 0o777).toBe(0o755);
    for (const [result, status] of [
      [invoke('judgment:dag:run', plan(), wrong), 2],
      [invoke('judgment:dag:run', [...plan(), '--mode', 'execute'], staging()), 2],
      [invoke('judgment:dag:run', plan(), brokenCard), 2],
      [invoke('judgment:dag:run', plan(), badEvidence), 3],
      [invoke('judgment:dag:run', plan('stdin', nonPrivate), staging()), 3],
    ] as const) {
      expect(result.status, result.stderr).toBe(status);
      expect(result.stdout).toBe('');
    }
  });
});

const suite = fileURLToPath(new URL('../contracts/judgment-dag/criteria/factory-stall-v1.json', import.meta.url));
const OWNER = 'owner_intervention_required';
const RESOLVED = 'stall_resolved_within_2h';
const ESC = 'false_escalation';
const TIME = 'time_to_unblock_minutes';
const GOLDEN = ['golden_20261208_case1_staging_403', 'golden_20261208_case2_shared_box_4pr',
  'golden_20261208_case3a_idle_zero_justified_wait'];
const oldCut = 'dec_branch_cut_policy';
type Values = { owner: boolean; resolved: boolean; escalation: boolean; minutes: number };
const values = (minutes = 35, extras: Partial<Values> = {}): Values =>
  ({ owner: false, resolved: minutes <= 120, escalation: false, minutes, ...extras });

function telemetry(value: Values, options: { cut?: string; nodeEsc?: boolean; removeCut?: boolean } = {}): JudgmentDAGOutcomeObservation[] {
  const run = [
    { metric_id: OWNER, value: value.owner }, { metric_id: RESOLVED, value: value.resolved },
    { metric_id: ESC, value: value.escalation }, { metric_id: TIME, value: value.minutes },
  ];
  const nodes: Record<string, string[]> = {
    [STALL]: [RESOLVED, ESC, TIME], [TOP]: [RESOLVED, ESC],
    ...(options.removeCut ? {} : { [options.cut ?? CUT]: [OWNER, ESC, RESOLVED] }),
  };
  return [
    ...run.map(entry => ({ ...entry, scope: 'run' as const })),
    ...Object.entries(nodes).flatMap(([node_id, metrics]) => run.filter(entry => metrics.includes(entry.metric_id)).map(entry => ({
      ...entry, value: node_id === (options.cut ?? CUT) && entry.metric_id === ESC ? options.nodeEsc ?? entry.value : entry.value,
      scope: 'node' as const, node_id,
    }))),
  ];
}

const attachArgs = (id: string, input = ['--outcome-json', '-']) =>
  ['--artifact-root', root, '--artifact-id', id, ...input];

const reportArgs = (selection = root) =>
  ['--artifact-root', root, '--baseline-artifacts', selection, '--criterion-suite', suite];

function attachment(run: JudgmentDAGRunArtifactReference, metrics: JudgmentDAGOutcomeObservation[]) {
  return createJudgmentDAGOutcomeAttachment({ run_artifact_id: run.artifact_id, record: run.record, observations: metrics });
}

async function alternate(
  source: JudgmentDAGRunArtifactReference,
  settings: { cut?: string; relax?: boolean; legacy?: boolean } = {},
): Promise<JudgmentDAGRunArtifactReference> {
  const built = buildFactoryStallJudgmentDAG(source.record.dag.nodes[0].scope.id);
  const rename = (id: string) => id === CUT && settings.cut ? settings.cut : id;
  const dag = {
    ...built, version: settings.legacy ? '0.9.0-fixture' : '2026-12-08.2-fixture',
    nodes: built.nodes.map(node => ({
      ...node, id: rename(node.id), depends_on: node.depends_on.map(rename),
      ...(settings.relax && node.id === 'execution.owner_lv3_card' && {
        authority: { level: 'Lv.0', owner_approval_required: false },
      }),
    })),
    edges: built.edges.map(edge => ({ ...edge, from: rename(edge.from), to: rename(edge.to) })),
  };
  const reg = {
    version: settings.legacy ? 'legacy-fixture' : 'candidate-fixture',
    run: ({ node }: { node: { id: string } }) => {
      const output = out(source, node.id === settings.cut ? CUT : node.id);
      if (output === undefined) throw new Error(`unknown fixture node ${node.id}`);
      if (settings.legacy && (node.id === CUT || node.id === settings.cut)) {
        return { ...(output as Record<string, never>), selected_branch: 'continue_waiting', authority_level: null };
      }
      return output;
    },
  };
  const record = await executeJudgmentDAG({
    run_id: `${source.record.run_id}-${settings.legacy ? 'legacy' : 'candidate'}`,
    dag, input: source.record.input, runners: { deterministic: reg, agent: reg, human: reg },
  });
  return { record, artifact_id: computeJudgmentDAGRunArtifactId(record) };
}

async function goldenRuns() {
  const staged = await run(staging(), await run(staging(at - 47.5 * 3600)));
  const boxed = await run(sharedBox());
  const waiting = await run(factory(at - 1800));
  const first = await run(factory(), waiting);
  const second = await run(factory(at + 1800, false), first);
  return [{ actual: staged }, { actual: boxed }, { actual: first }, { actual: second, previous: first }];
}

describe('closed-loop outcomes and criterion gates through the compiled CLI', () => {
  it('counts each bound run once across retries and excludes unbound IDs from successes', async () => {
    const source = await run(staging());
    const pending = await run(sharedBox());
    const selection = [source, source, pending, pending].map(run => run.artifact_id).join(',');
    for (let retry = 0; retry < 2; retry++) {
      oneJSON(invoke('judgment:dag:attach-outcome', attachArgs(source.artifact_id), telemetry(values())));
    }
    expect(oneJSON(invoke('judgment:dag:eval', reportArgs(selection)))).toMatchObject({
      observation_counts: { unevaluated_count: 1 },
      summary_metrics: { evaluated_count: 1, stall_resolved_within_2h: 1 },
    });
  });

  it('4-a, T12 attaches strict metrics, validates known nodes, and derives flags and the composite', async () => {
    const source = await run(staging());
    const successful = telemetry(values());
    const result = oneJSON(invoke('judgment:dag:attach-outcome', attachArgs(source.artifact_id), successful));
    expect(result).toMatchObject({ status: 'created', failed_for_llmops: false, warn_for_reflect: false, source_run_artifact_id: null });
    expect(result.attachment.observations).toContainEqual({ metric_id: 'factory_stall_composite_score', scope: 'run', value: 0.985417 });
    for (const [dir, id] of [['outcomes', result.attachment_id], ['outcomes-by-run', source.artifact_id]]) {
      const file = join(root, dir, `${id.slice(7)}.json`);
      expect((await stat(join(root, dir))).mode & 0o777).toBe(0o700);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect(JSON.parse(await readFile(file, 'utf8')).attachment_id).toBe(result.attachment_id);
    }
    const other = await run(sharedBox());
    expect(oneJSON(invoke('judgment:dag:attach-outcome', attachArgs(other.artifact_id),
      telemetry(values(35, { owner: true })))).failed_for_llmops).toBe(true);
    for (const invalid of [
      telemetry(values(150, { resolved: true })), telemetry(values(45, { resolved: false })),
      telemetry(values(120, { resolved: false })), telemetry(values(), { cut: oldCut }),
    ]) {
      const rejected = invoke('judgment:dag:attach-outcome', attachArgs(source.artifact_id), invalid);
      expect(rejected.status, rejected.stderr).toBe(2);
      expect(rejected.stderr).toMatch(/^invalid_request:/);
      expect(rejected.stdout).toBe('');
    }
  });

  it('4-d derives, defers at the exact SLA boundary, retries, and rejects competing outcomes', async () => {
    const watch = await run(factory(at - 1800));
    const first = await run(factory(), watch);
    for (const offset of [1800, 7200]) {
      const current = await run(factory(at + offset, false), first);
      const pending = oneJSON(invoke('judgment:dag:attach-outcome', attachArgs(first.artifact_id, ['--from-run', current.artifact_id])));
      expect(pending).toMatchObject({ status: 'pending', failed_for_llmops: null, attachment_id: null });
      await expect(stat(join(root, 'outcomes'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(join(root, 'outcomes-by-run'))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    // 150 minutes later the original target still lacks a comparable primary
    // measurement: the running count is missing, the run was measured without
    // the original as its baseline, or only an unrelated entity was measured.
    const missing = factory(at + 9000, false);
    missing.factory_metrics.running_now = null as unknown as number;
    const unrelated = factory(at + 9000, false);
    unrelated.factory_metrics.running_now = null as unknown as number;
    unrelated.entities.push(staging(at + 9000).entities[0]);
    const firstTick = await run(factory(at + 9000, false));
    for (const current of [await run(missing, first), await run(unrelated, first), firstTick]) {
      const args = attachArgs(first.artifact_id, ['--from-run', current.artifact_id]);
      const pending = oneJSON(invoke('judgment:dag:attach-outcome', args));
      expect(pending).toEqual({
        schema_version: pending.schema_version, status: 'pending', attachment_id: null,
        run_artifact_id: first.artifact_id, source_run_artifact_id: current.artifact_id, run_id: first.record.run_id,
        failed_for_llmops: null, warn_for_reflect: null, attachment: null,
      });
      await expect(stat(join(root, 'outcomes'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(join(root, 'outcomes-by-run'))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    // A measured zero against the original is a comparable stall, so it is recorded after the SLA.
    const current = await run(factory(at + 7260, false), first);
    const args = attachArgs(first.artifact_id, ['--from-run', current.artifact_id]);
    const created = oneJSON(invoke('judgment:dag:attach-outcome', args));
    expect(created).toMatchObject({ status: 'created', source_run_artifact_id: current.artifact_id, failed_for_llmops: true });
    expect(created.attachment.observations).toEqual(expect.arrayContaining([
      { metric_id: OWNER, scope: 'run', value: true }, { metric_id: RESOLVED, scope: 'run', value: false },
      { metric_id: TIME, scope: 'run', value: 121 },
    ]));
    expect(oneJSON(invoke('judgment:dag:attach-outcome', args))).toEqual({ ...created, status: 'existing' });
    const conflict = invoke('judgment:dag:attach-outcome', attachArgs(first.artifact_id), telemetry(values()));
    expect(conflict.status).toBe(2);
    expect(conflict.stderr).toMatch(/^outcome_conflict:/);
    const badRelationship = invoke('judgment:dag:attach-outcome', attachArgs(watch.artifact_id, ['--from-run', current.artifact_id]));
    expect(badRelationship.status).toBe(2);
    const dual = invoke('judgment:dag:attach-outcome', [...args, '--outcome-json', '-'], telemetry(values()));
    expect(dual.status).toBe(2);

    const resumed = factory(at + 1800);
    resumed.factory_metrics.running_now = 2;
    const report = oneJSON(invoke('judgment:dag:eval', reportArgs()));
    expect(report.failures[0].artifact_id).toBe(first.artifact_id);
    const recoveryWithFreshBaseline = await run(factory(at - 1), watch);
    const later = await run(resumed, recoveryWithFreshBaseline);
    expect(oneJSON(invoke('judgment:dag:attach-outcome',
      attachArgs(recoveryWithFreshBaseline.artifact_id, ['--from-run', later.artifact_id]))).failed_for_llmops).toBe(false);
  });

  it('4-d serializes concurrent publication and refuses outcome symlinks', async () => {
    const { spawn } = await import('node:child_process');
    const source = await run(staging());
    const execute = (body: unknown) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, 'judgment:dag:attach-outcome', ...attachArgs(source.artifact_id)], {
        timeout: cliTimeout,
        killSignal: 'SIGKILL',
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', code => resolve({ code, stdout, stderr }));
      child.stdin.end(JSON.stringify(body));
    });
    const pair = await Promise.all([execute(telemetry(values(35))), execute(telemetry(values(36)))]);
    expect(pair.map(entry => entry.code).sort()).toEqual([0, 2]);
    expect(pair.find(entry => entry.code === 2)?.stderr).toMatch(/^outcome_conflict:/);
    expect(await readdir(join(root, 'outcomes'))).toHaveLength(1);
    expect(await readdir(join(root, 'outcomes-by-run'))).toHaveLength(1);

    const box = await run(sharedBox());
    const linkPath = join(root, 'outcomes-by-run', `${box.artifact_id.slice(7)}.json`);
    await symlink(join(root, 'missing'), linkPath);
    const link = invoke('judgment:dag:attach-outcome', attachArgs(box.artifact_id), telemetry(values()));
    expect(link.status).toBe(3);
    expect(link.stdout).toBe('');
  });

  it('4-e and T14 enumerate failures with --since and separate warnings, including CSV', async () => {
    const old = await run(staging(at - 3600));
    const recent = await run(staging());
    const success = await run(sharedBox());
    const warn = await run(staging(at + 1800));
    for (const [item, telemetryValues] of [
      [old, values(280)], [recent, values(175, { owner: true })], [success, values()], [warn, values(42, { escalation: true })],
    ] as const) {
      oneJSON(invoke('judgment:dag:attach-outcome', attachArgs(item.artifact_id), telemetry(telemetryValues)));
    }
    const args = [...reportArgs(), '--since', '2026-12-08T21:05:44+09:00'];
    const result = oneJSON(invoke('judgment:dag:eval', args));
    expect(result).toMatchObject({
      gate_verdict: 'REPORT_ONLY', passed: true, comparison: null,
      summary_metrics: { evaluated_count: 3, failure_count: 1, warning_count: 1 },
      failures: [{
        artifact_id: recent.artifact_id, blocker_code: STAGING,
        failed_node_ids: [TOP, STALL, CUT].sort(),
        failure_reasons: [OWNER, 'stall_resolved_not_within_2h'],
      }],
      warnings: [{ artifact_id: warn.artifact_id, warn_for_reflect: true }],
    });
    expect(oneJSON(invoke('judgment:dag:eval', args))).toEqual(result);
    expect(oneJSON(invoke('judgment:dag:eval', reportArgs(recent.artifact_id))).summary_metrics.evaluated_count).toBe(1);
    expect(invoke('judgment:dag:eval', [...reportArgs(), '--since', '2026-12-08T21:05:44']).status).toBe(2);
    expect(invoke('judgment:dag:eval', [...reportArgs(), '--since', '2026-02-30T21:05:44Z']).status).toBe(2);
  });

  it('4-b evaluates saved v0.9 fixture artifacts against real candidate replays and bound outcomes', async () => {
    const listed = await goldenRuns();
    const manifest: Record<string, JudgmentDAGOutcomeAttachment> = {};
    const ids = [];
    for (const [index, { actual }] of listed.entries()) {
      const legacy = await alternate(actual, { legacy: true });
      await saveJudgmentDAGRunArtifact({ root, record: legacy.record });
      ids.push(legacy.artifact_id);
      oneJSON(invoke('judgment:dag:attach-outcome', attachArgs(legacy.artifact_id),
        telemetry(values(240, { owner: true, escalation: true }))));
      const rawInput = legacy.record.input as FactoryStallSnapshot;
      const previousId = rawInput.previous_run_artifact_id;
      const previous = previousId ? {
        artifact_id: previousId, record: await loadJudgmentDAGRunArtifact({ root, artifact_id: previousId }),
      } : undefined;
      const replay = await replayJudgmentDAGRun({
        source: legacy, replay_run_id: factoryStallCandidateReplayId(legacy.artifact_id), mode: 'candidate',
        candidate_dag: FACTORY_STALL_RECOVERY_DAG, runners: createFactoryStallJudgmentDAGRunners(previous, previous?.record.dag),
      });
      const candidate = { record: replay.record, artifact_id: computeJudgmentDAGRunArtifactId(replay.record) };
      manifest[legacy.artifact_id] = attachment(candidate, telemetry(values(35 + index * 5)));
    }
    const candidatePath = await jsonFile('candidate.json', FACTORY_STALL_RECOVERY_DAG);
    const outcomesPath = await jsonFile('candidate-outcomes.json', manifest);
    const args = ['--artifact-root', root, '--baseline-artifacts', ids.join(','),
      '--candidate-dag', candidatePath, '--candidate-outcomes', outcomesPath];
    expect(oneJSON(invoke('judgment:dag:eval', [...args, '--criterion-suite', suite]), 4).block_reasons)
      .toContain('MISSING_GOLDEN_EVENTS');
    const configuredSuite = JSON.parse(await readFile(suite, 'utf8'));
    const deploymentIds = ['plant-staging', 'plant-review', 'plant-idle'];
    const explicitSuite = await jsonFile('bound-suite.json', {
      ...configuredSuite, mandatory_golden_event_ids: deploymentIds,
      golden_artifacts: Object.fromEntries(deploymentIds.map((id, index) => [id, ids[index]])),
    });
    const result = oneJSON(invoke('judgment:dag:eval', [...args, '--criterion-suite', explicitSuite]));
    expect(result).toMatchObject({
      gate_verdict: 'PASS', failures: expect.any(Array),
      authority_boundary_diff: { requires_lv3_approval: true, required_labels: ['no-automerge', 'requires-lv3-owner-approval'] },
    });
    expect(result.comparisons.find(row => row.criterion.metric_id === TIME)).toMatchObject({
      overall: { delta: -197.5 }, overall_signed_delta: 197.5,
    });
    expect(result.comparisons.find(row => row.criterion.metric_id === OWNER).overall_signed_delta).toBe(1);
  });
});

describe('official criterion suite T01–T13', () => {
  async function pairs(size: number, mode: { alias?: string; candidateAlias?: string; relax?: boolean } = {}) {
    const sample = await goldenRuns();
    if (size > sample.length) sample.push({ actual: await run(staging(at + 3600)) });
    return Promise.all(sample.slice(0, size).map(async ({ actual }, index) => ({
      event_id: GOLDEN[index] ?? `fixture-event-${index}`,
      baseline: await alternate(actual, { legacy: true, cut: mode.alias }),
      candidate: mode.candidateAlias || mode.relax
        ? await alternate(actual, { cut: mode.candidateAlias, relax: mode.relax })
        : actual,
    })));
  }

  async function eventFile(
    settings: { size?: number; alias?: string; candidateAlias?: string; relax?: boolean },
    make: (index: number) => { baseline: Values; candidate: Values; nodeEsc?: boolean; removeCut?: boolean },
  ) {
    const list = await pairs(settings.size ?? 4, settings);
    const events = list.map(({ event_id, baseline, candidate }, index) => {
      const data = make(index);
      return {
        event_id,
        baseline: { ...baseline, outcome: attachment(baseline, telemetry(data.baseline, { cut: settings.alias })) },
        candidate: { ...candidate, outcome: attachment(candidate, telemetry(data.candidate, {
          cut: settings.candidateAlias, nodeEsc: data.nodeEsc, removeCut: data.removeCut,
        })) },
      };
    });
    return jsonFile('events.json', createJudgmentDAGEvaluationEventSet({ events }));
  }

  const evalFile = (path: string, more: string[] = [], criterion = suite) =>
    invoke('judgment:dag:eval', ['--event-set', path, '--criterion', criterion, ...more]);

  it('T01 promotes a measured-fixture improvement across all five criteria', async () => {
    const path = await eventFile({}, index => ({
      baseline: values(240, { owner: index !== 3, escalation: true }),
      candidate: index === 3 ? values(130) : values(20 + index * 10),
    }));
    const result = oneJSON(evalFile(path));
    expect(result).toMatchObject({ gate_verdict: 'PASS', regressed_nodes: [], summary_metrics: { evaluated_count: 4 } });
    expect(result.comparisons).toHaveLength(5);
    expect(result.comparisons.find(row => row.criterion.metric_id === TIME)).toMatchObject({
      overall: { delta: -185 }, overall_signed_delta: 185,
    });
    expect(result.comparisons.find(row => row.criterion.metric_id === OWNER).overall_signed_delta).toBe(0.75);
    const ownerCriterion = await jsonFile('owner.json', result.comparisons.find(row => row.criterion.metric_id === OWNER).criterion);
    expect(oneJSON(evalFile(path, [], ownerCriterion)).overall_signed_delta).toBe(0.75);
  });

  it('T02 admits speed-only improvement above the noise floor with five events', async () => {
    const path = await eventFile({ size: 5 }, () => ({ baseline: values(90), candidate: values(42) }));
    const production = JSON.parse(await readFile(suite, 'utf8'));
    production.min_events = 5;
    const pathToSuite = await jsonFile('production-suite.json', production);
    const result = oneJSON(evalFile(path, [], pathToSuite));
    expect(result.overall_signed_delta).toBeCloseTo(0.02);
    expect(result.comparisons.find(row => row.criterion.metric_id === TIME).overall_signed_delta).toBe(48);
  });

  it('T03 requires an explicit old node alias for calibration migration', async () => {
    const path = await eventFile({ alias: oldCut }, () => ({ baseline: values(240, { owner: true }), candidate: values(25) }));
    expect(oneJSON(evalFile(path), 4).block_reasons).toContain('NODE_DISAPPEARED_BLOCKED');
    const result = oneJSON(evalFile(path, ['--node-id-aliases', JSON.stringify({ [oldCut]: CUT })]));
    expect(result.gate_verdict).toBe('PASS');
    expect(result.comparisons.find(row => row.criterion.metric_id === OWNER).node_calibration)
      .toContainEqual(expect.objectContaining({ node_id: CUT, status: 'comparable' }));
  });

  it.each([
    { name: 'T04 unchanged', base: 45, next: 45, reason: 'NO_STRICT_IMPROVEMENT', gate: 'NO_IMPROVEMENT' },
    { name: 'T05 reversed numeric direction', base: 40, next: 65, reason: 'METRIC_REGRESSION_BLOCKED', gate: 'REGRESSION_BLOCKED' },
    { name: 'T11b noise floor', base: 45, next: 43.5, reason: 'BELOW_MIN_EFFECT_SIZE', gate: 'NO_IMPROVEMENT' },
  ])('$name blocks at exit 4', async ({ base, next, reason, gate }) => {
    const path = await eventFile({}, () => ({ baseline: values(base), candidate: values(next) }));
    const result = oneJSON(evalFile(path), 4);
    expect(result.gate_verdict).toBe(gate);
    expect(result.block_reasons).toContain(reason);
    expect(result.comparisons.find(row => row.criterion.metric_id === TIME).overall_signed_delta).toBe(base - next);
  });

  it('T06 blocks one branch-node regression despite overall improvement', async () => {
    const path = await eventFile({}, () => ({ baseline: values(200, { owner: true }), candidate: values(25), nodeEsc: true }));
    const result = oneJSON(evalFile(path), 4);
    expect(result.overall_signed_delta).toBeGreaterThan(0);
    expect(result.regressed_nodes).toContain(CUT);
    expect(result.comparisons.find(row => row.criterion.metric_id === ESC).node_calibration)
      .toContainEqual(expect.objectContaining({ node_id: CUT, delta: -1 }));
  });

  it('T07 blocks event-level owner regression even when the average improves', async () => {
    const path = await eventFile({}, index => ({
      baseline: values(240, { owner: index !== 0 }), candidate: values(25, { owner: index === 0 }),
    }));
    const result = oneJSON(evalFile(path), 4);
    expect(result.overall_signed_delta).toBeGreaterThan(0);
    expect(result.block_reasons).toContain('SAFETY_METRIC_REGRESSION_BLOCKED');
  });

  it('T08 and T09 block an unapproved rename and selective observation removal', async () => {
    const renamed = await eventFile({ candidateAlias: 'resource.authority_v2' },
      () => ({ baseline: values(240), candidate: values(30) }));
    expect(oneJSON(evalFile(renamed), 4).block_reasons).toEqual(expect.arrayContaining([
      'NODE_DISAPPEARED_BLOCKED', 'NODE_OBSERVATION_COVERAGE_DROP', 'MISSING_REQUIRED_NODE_CALIBRATION',
    ]));
    const partial = await eventFile({}, index => ({ baseline: values(240), candidate: values(30), removeCut: index === 1 }));
    expect(oneJSON(evalFile(partial), 4).block_reasons).toContain('NODE_OBSERVATION_COVERAGE_DROP');
  });

  it('T10 blocks cherry-picking even when the selected event improves', async () => {
    const path = await eventFile({ size: 1 }, () => ({ baseline: values(240), candidate: values(25) }));
    expect(oneJSON(evalFile(path), 4)).toMatchObject({
      gate_verdict: 'NO_IMPROVEMENT',
      block_reasons: expect.arrayContaining(['INSUFFICIENT_SAMPLE_SIZE', 'MISSING_GOLDEN_EVENTS']),
    });
  });

  it('T11a blocks a tail regression hidden by average time improvement', async () => {
    const path = await eventFile({}, index => ({
      baseline: values(index === 0 ? 30 : 100), candidate: values(index === 0 ? 80 : 40),
    }));
    const result = oneJSON(evalFile(path), 4);
    expect(result.comparisons.find(row => row.criterion.metric_id === TIME).overall_signed_delta).toBeGreaterThan(0);
    expect(result.block_reasons).toContain('EVENT_TAIL_REGRESSION_BLOCKED');
  });

  it('rejects promotion when only the outcome numbers change for the identical DAG', async () => {
    const events = (await goldenRuns()).map(({ actual }, index) => ({
      event_id: GOLDEN[index] ?? 'fixture-case3b',
      baseline: { ...actual, outcome: attachment(actual, telemetry(values(240))) },
      candidate: { ...actual, outcome: attachment(actual, telemetry(values(35))) },
    }));
    const path = await jsonFile('identical.json', createJudgmentDAGEvaluationEventSet({ events }));
    const result = oneJSON(evalFile(path), 4);
    expect(result).toMatchObject({ gate_verdict: 'NO_IMPROVEMENT', block_reasons: ['IDENTICAL_DAG'] });
  });

  it('T13 rejects baseline/candidate context mismatch before scoring', async () => {
    const first = await run(staging());
    const second = await run(sharedBox());
    const input = {
      event_set_version: 'judgment-dag-evaluation-event-set.v1', event_set_id: `sha256:${'a'.repeat(64)}`, event_ids: [GOLDEN[0]],
      events: [{
        event_id: GOLDEN[0],
        baseline: { ...first, outcome: attachment(first, telemetry(values(240))) },
        candidate: { ...second, outcome: attachment(second, telemetry(values(35))) },
      }],
    };
    const rejected = evalFile(await jsonFile('mismatch.json', input));
    expect(rejected.status).toBe(2);
    expect(rejected.stderr).toMatch(/^context_mismatch:/);
    expect(rejected.stdout).toBe('');
  });

  it('T14 keeps a passing candidate with relaxed owner authority out of automatic promotion', async () => {
    const path = await eventFile({ relax: true }, () => ({ baseline: values(240, { owner: true }), candidate: values(30) }));
    const result = oneJSON(evalFile(path));
    expect(result.authority_boundary_diff).toEqual({
      requires_lv3_approval: true, required_labels: ['no-automerge', 'requires-lv3-owner-approval'],
      changed_node_ids: expect.arrayContaining(['execution.owner_lv3_card']),
    });
  });
});

describe('REPORT_ONLY node calibration', () => {
  const case3b = 'fixture_case_3b';
  const optional = 'execution.autonomous_action';

  async function report(options: {
    minutes?: number;
    removeCut?: boolean;
    disappearCut?: boolean;
    optionalPaired?: boolean;
    minEvents?: 3 | 5;
    until?: string;
    wrongPin?: boolean;
    outsideWindow?: boolean;
  } = {}) {
    const fixtures = await goldenRuns();
    if (options.outsideWindow) fixtures.push({ actual: await run(staging(at + 3600)) });
    const events = await Promise.all(fixtures.map(async ({ actual }, index) => {
      const baseline = await alternate(actual, { legacy: true });
      const candidate = await alternate(actual, options.disappearCut ? { cut: oldCut } : {});
      const before = telemetry(values(45));
      const after = telemetry(values(options.minutes ?? 50), {
        cut: options.disappearCut ? oldCut : CUT,
        removeCut: options.removeCut,
      });
      before.push({ scope: 'node', node_id: optional, metric_id: TIME, value: 15 });
      if (options.optionalPaired) {
        after.push({ scope: 'node', node_id: optional, metric_id: TIME, value: 20 });
      }
      return {
        event_id: GOLDEN[index] ?? (index === 3 ? case3b : 'fixture_outside_window'),
        baseline: { ...baseline, outcome: attachment(baseline, before) },
        candidate: { ...candidate, outcome: attachment(candidate, after) },
      };
    }));
    const eventSet = createJudgmentDAGEvaluationEventSet({ events });
    const { reportFactoryStallOutcomes } = await import('../src/judgment-dag.js');
    const since = timestamp(at - 1);
    return reportFactoryStallOutcomes(root, root, JSON.parse(await readFile(suite, 'utf8')), since, {
      eventSet,
      trustedPin: {
        event_set_id: options.wrongPin ? events[0].baseline.artifact_id : eventSet.event_set_id,
        baseline_dag_version: events[0].baseline.record.dag.version,
        candidate_dag_version: events[0].candidate.record.dag.version,
        case_3b_event_id: case3b,
        min_events: options.minEvents ?? 3,
        since,
        until: options.until ?? timestamp(at + 1800),
      },
    });
  }

  it('keeps the existing CLI report and provides a reason when comparison data is absent', async () => {
    const since = timestamp(at);
    const result = oneJSON(invoke('judgment:dag:eval', [...reportArgs(), '--since', since]));
    expect(result).toMatchObject({
      passed: true, gate_verdict: 'REPORT_ONLY', comparison: null, comparisons: [],
      summary_metrics: { evaluated_count: 0 }, failures: [],
      node_calibration: {
        regression_count: null, disappeared_count: null, coverage_drop_count: null,
        reason: 'COMPARISON_UNAVAILABLE',
        scope: { event_ids: [], baseline_dag_version: null, candidate_dag_version: null, since, until: null },
      },
    });
  });

  it('signs lower-is-better deltas and counts an optional pair only with paired observations', async () => {
    const first = await report();
    expect(first.node_calibration).toMatchObject({
      regression_count: 1, disappeared_count: 0, coverage_drop_count: 1, reason: null,
      scope: {
        event_ids: [...GOLDEN, case3b],
        baseline_dag_version: '0.9.0-fixture', candidate_dag_version: '2026-12-08.2-fixture',
        since: timestamp(at - 1), until: timestamp(at + 1800),
      },
    });
    expect((await report({ optionalPaired: true })).node_calibration).toMatchObject({
      regression_count: 2, coverage_drop_count: 0,
    });
    expect((await report({ minutes: 40 })).node_calibration.regression_count).toBe(0);
  });

  it('excludes absent nodes and missing observations from the regression count', async () => {
    expect((await report({ removeCut: true })).node_calibration).toMatchObject({
      regression_count: null, disappeared_count: 0, coverage_drop_count: 4,
      reason: 'MISSING_REQUIRED_NODE_CALIBRATION',
    });
    expect((await report({ disappearCut: true })).node_calibration).toMatchObject({
      regression_count: null, disappeared_count: 3, coverage_drop_count: 4,
      reason: 'MISSING_REQUIRED_NODE_CALIBRATION',
    });
  });

  it('reports insufficient samples and requires Case 3-b inside the comparison window', async () => {
    expect((await report({ minEvents: 5 })).node_calibration).toMatchObject({
      regression_count: null, reason: 'INSUFFICIENT_EVENTS', scope: { event_ids: [...GOLDEN, case3b] },
    });
    expect((await report({ until: timestamp(at) })).node_calibration).toMatchObject({
      regression_count: null, reason: 'MISSING_GOLDEN_EVENTS', scope: { event_ids: GOLDEN, until: timestamp(at) },
    });
    expect((await report({ until: timestamp(at - 1) })).node_calibration).toMatchObject({
      regression_count: null, reason: 'INSUFFICIENT_EVENTS', scope: { event_ids: [] },
    });
  });

  it('rejects an otherwise sufficient subset of the event set shared with CI', async () => {
    await expect(report({ outsideWindow: true })).rejects.toThrow(
      'trusted calibration event set must already match the comparison window',
    );
  });

  it('rejects a candidate-supplied event set that disagrees with the trusted pin', async () => {
    await expect(report({ wrongPin: true })).rejects.toThrow('calibration event set does not match trusted pin');
  });
});
