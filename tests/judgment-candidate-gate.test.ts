import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CANDIDATE_DAG_PATH, CONFIG_SCHEMA_VERSION, DECISIONS, TRUSTED_CONFIG_PATH,
  collectStaticFacts, decideBeforeEval, decideCandidatePromotion, gitBlobSha, runCandidateEval, sha256,
} from '../scripts/judgment-candidate-gate.mjs';
import {
  FACTORY_STALL_RECOVERY_DAG, attachFactoryStallOutcome, createFactoryStallJudgmentDAGRunners,
  executeFactoryStallJudgmentDAG, factoryStallCandidateReplayId, replayJudgmentDAGRun, saveJudgmentDAGRunArtifact,
  type FactoryStallSnapshot, type JudgmentDAG,
} from '../src/judgment-dag.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const officialSuite = fileURLToPath(new URL('../contracts/judgment-dag/criteria/factory-stall-v1.json', import.meta.url));
const SUITE_PATH = 'contracts/judgment-dag/criteria/factory-stall-v1.json';
const ROOT_PATH = 'contracts/judgment-dag/promotion-fixture/artifacts';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

// ---- Pure decisions: one synthetic counter-example per stop reason. ----

const config = {
  schema_version: CONFIG_SCHEMA_VERSION, candidate_dag_path: CANDIDATE_DAG_PATH,
  criterion_suite: { path: SUITE_PATH, sha256: '1'.repeat(64) },
  artifact_root: ROOT_PATH, baseline_artifacts: [`sha256:${'2'.repeat(64)}`], event_ids: ['event-1'],
};
const passing = {
  schema_version: 'factory-stall-dag.eval-result.v1', passed: true, gate_verdict: 'PASS', block_reasons: [],
  overall_signed_delta: 0.5,
  comparisons: [{ event_set_id: `sha256:${'3'.repeat(64)}`, event_ids: ['event-1'] }],
  authority_boundary_diff: { requires_lv3_approval: false, changed_node_ids: [], required_labels: [] },
};
function facts(change: Record<string, unknown> = {}, run: Record<string, unknown> = {}) {
  return {
    base_sha: A, changed_paths: [CANDIDATE_DAG_PATH],
    pull_request: { repository: 'Unson-LLC/brainbase', number: 42, head_sha: B, labels: [] },
    candidate: { blob_sha: C, sha256: '4'.repeat(64) },
    base_has_candidate: true, trusted_config: config, observed_head_sha: B, observed_labels: [],
    eval: {
      exit_code: 0, result: passing, candidate_sha256: '4'.repeat(64), candidate_blob_sha: C,
      criterion_suite_sha256: '1'.repeat(64), ...run,
    },
    ...change,
  };
}

describe('candidate promotion decision', () => {
  it('passes only pull requests outside contracts/judgment-dag/, and holds bootstrap with a non-zero exit', () => {
    for (const paths of [
      ['src/cli.ts'], [], ['contracts/brainbase-public-contract.v1.json'],
      ['contracts/judgment-dag.json', 'contracts/judgment-dagx/a.json', 'docs/contracts/judgment-dag/a.json'],
    ]) {
      expect(decideCandidatePromotion(facts({ changed_paths: paths })))
        .toMatchObject({ decision: DECISIONS.NOT_APPLICABLE, exit_code: 0, required_labels: [], auto_promotion: false });
    }
    for (const [change, reason] of [
      [{ trusted_config: null }, 'TRUSTED_BASELINE_NOT_PROVISIONED'],
      [{ base_has_candidate: false }, 'BASE_HAS_NO_PROMOTED_DAG'],
    ] as const) {
      expect(decideCandidatePromotion(facts(change))).toMatchObject({
        decision: DECISIONS.BOOTSTRAP_HELD, exit_code: 6, auto_promotion: false,
        stop_reasons: [reason], required_labels: ['no-automerge'],
      });
    }
  });

  it('promotes only when every gate passes and the authority boundary is unchanged', () => {
    expect(decideCandidatePromotion(facts())).toMatchObject({
      decision: DECISIONS.AUTO_PROMOTION_ELIGIBLE, exit_code: 0, auto_promotion: true, stop_reasons: [],
      binding: {
        repository: 'Unson-LLC/brainbase', pull_request_number: 42, base_sha: A, head_sha: B,
        candidate_blob_sha: C, candidate_dag_sha256: '4'.repeat(64), criterion_suite_sha256: '1'.repeat(64),
        event_set_id: `sha256:${'3'.repeat(64)}`, event_ids: ['event-1'],
      },
    });
  });

  it.each([
    ['missing changed paths', facts({ changed_paths: null }), 'CHANGED_PATHS_UNAVAILABLE'],
    ['missing PR number', facts({ pull_request: { repository: 'Unson-LLC/brainbase', head_sha: B } }), 'MISSING_PROVENANCE'],
    ['missing candidate blob', facts({ candidate: { sha256: '4'.repeat(64) } }), 'MISSING_PROVENANCE'],
    ['deleted candidate', facts({ candidate: { deleted: true } }), 'CANDIDATE_DELETED'],
    ['invalid trusted config', facts({ trusted_config: { ...config, criterion_suite: { path: '../x' } } }), 'TRUSTED_CONFIG_INVALID'],
    ['eval never ran', facts({ eval: undefined }), 'MISSING_VERDICT'],
    ['unparseable eval output', facts({}, { result: null }), 'MISSING_VERDICT'],
    ['eval exit 4', facts({}, { exit_code: 4, result: { ...passing, passed: false, gate_verdict: 'NO_IMPROVEMENT' } }), 'EVAL_NONZERO'],
    ['eval exit 2', facts({}, { exit_code: 2, result: null }), 'EVAL_NONZERO'],
    ['head moved during eval', facts({ observed_head_sha: A }), 'HEAD_MISMATCH'],
    ['head unreadable after eval', facts({ observed_head_sha: null }), 'HEAD_MISMATCH'],
    ['labels unreadable after eval', facts({ observed_labels: null }), 'LABELS_UNREADABLE'],
    ['malformed labels after eval', facts({ observed_labels: [{}] }), 'LABELS_UNREADABLE'],
    ['eval consumed other bytes', facts({}, { candidate_sha256: '5'.repeat(64) }), 'CANDIDATE_HASH_MISMATCH'],
    ['eval consumed another blob', facts({}, { candidate_blob_sha: A }), 'CANDIDATE_BLOB_MISMATCH'],
    ['criterion suite drifted', facts({}, { criterion_suite_sha256: '6'.repeat(64) }), 'CRITERION_SUITE_HASH_MISMATCH'],
    ['no event set', facts({}, { result: { ...passing, comparisons: [] } }), 'MISSING_EVENT_SET'],
    ['trusted events dropped', facts({}, { result: { ...passing, comparisons: [{ ...passing.comparisons[0], event_ids: ['other'] }] } }), 'TRUSTED_EVENTS_NOT_COVERED'],
    ['authority diff missing', facts({}, { result: { ...passing, authority_boundary_diff: undefined } }), 'MISSING_AUTHORITY_BOUNDARY'],
  ])('blocks on %s', (_label, input, reason) => {
    const result = decideCandidatePromotion(input);
    expect(result).toMatchObject({ decision: DECISIONS.BLOCKED, exit_code: 4, auto_promotion: false, required_labels: ['no-automerge'] });
    expect(result.stop_reasons).toContain(reason);
  });

  it('stops auto-promotion for requires_lv3_approval and for an existing no-automerge label', () => {
    const lv3 = decideCandidatePromotion(facts({}, { result: { ...passing, authority_boundary_diff: {
      requires_lv3_approval: true, changed_node_ids: ['execution.owner_lv3_card'],
      required_labels: ['no-automerge', 'requires-lv3-owner-approval'],
    } } }));
    expect(lv3).toMatchObject({
      decision: DECISIONS.OWNER_APPROVAL_REQUIRED, exit_code: 5, auto_promotion: false,
      stop_reasons: ['NO_AUTOMERGE', 'REQUIRES_LV3_APPROVAL'],
      required_labels: ['no-automerge', 'requires-lv3-owner-approval'],
    });
    const labelled = facts();
    labelled.pull_request.labels = ['no-automerge'];
    expect(decideCandidatePromotion(labelled)).toMatchObject({
      decision: DECISIONS.OWNER_APPROVAL_REQUIRED, stop_reasons: ['NO_AUTOMERGE'],
    });
    // A hold added while the eval ran is read with the head afterwards and counts.
    expect(decideCandidatePromotion(facts({ observed_labels: [{ name: 'no-automerge' }] }))).toMatchObject({
      decision: DECISIONS.OWNER_APPROVAL_REQUIRED, exit_code: 5, auto_promotion: false, stop_reasons: ['NO_AUTOMERGE'],
    });
  });

  it.each([
    ['criterion only', [SUITE_PATH], 'CONTRACT_CHANGE_OUTSIDE_CANDIDATE'],
    ['schema only', ['contracts/judgment-dag/schema.json'], 'CONTRACT_CHANGE_OUTSIDE_CANDIDATE'],
    ['digest and source lock', ['contracts/judgment-dag/digest.json', 'contracts/judgment-dag/source-lock.json'], 'CONTRACT_CHANGE_OUTSIDE_CANDIDATE'],
    ['a new file', ['contracts/judgment-dag/criteria/other.json'], 'CONTRACT_CHANGE_OUTSIDE_CANDIDATE'],
    ['gate config change', [TRUSTED_CONFIG_PATH], 'TRUSTED_CONFIG_CHANGE'],
  ])('holds a contract change the eval cannot judge: %s', (_label, paths, reason) => {
    for (const trusted of [config, null]) {
      const result = decideCandidatePromotion(facts({ changed_paths: ['src/x.ts', ...paths], trusted_config: trusted, eval: undefined }));
      const expected = reason === 'TRUSTED_CONFIG_CHANGE' && trusted === null ? 'TRUSTED_CONFIG_SUPPLY' : reason;
      expect(result).toMatchObject({
        decision: DECISIONS.OWNER_APPROVAL_REQUIRED, exit_code: 5, auto_promotion: false, stop_reasons: [expected],
        required_labels: ['no-automerge', 'requires-lv3-owner-approval'],
      });
      expect(result.binding.contract_paths).toEqual([...paths].sort());
    }
  });

  it('keeps the first supply of trusted config out of automatic promotion', () => {
    expect(decideCandidatePromotion(facts({ changed_paths: [TRUSTED_CONFIG_PATH], trusted_config: null }))).toMatchObject({
      decision: DECISIONS.OWNER_APPROVAL_REQUIRED, exit_code: 5, auto_promotion: false, stop_reasons: ['TRUSTED_CONFIG_SUPPLY'],
    });
    expect(decideCandidatePromotion(facts({ changed_paths: [CANDIDATE_DAG_PATH, TRUSTED_CONFIG_PATH], trusted_config: null }))).toMatchObject({
      decision: DECISIONS.BOOTSTRAP_HELD, exit_code: 6, auto_promotion: false,
      stop_reasons: ['TRUSTED_BASELINE_NOT_PROVISIONED', 'TRUSTED_CONFIG_SUPPLY'],
    });
  });

  it('holds a passing candidate that also changes the contract, and blocks a contract change without provenance', () => {
    expect(decideCandidatePromotion(facts({ changed_paths: [CANDIDATE_DAG_PATH, SUITE_PATH] }))).toMatchObject({
      decision: DECISIONS.OWNER_APPROVAL_REQUIRED, exit_code: 5, eval: { gate_verdict: 'PASS' },
      stop_reasons: ['CONTRACT_CHANGE_OUTSIDE_CANDIDATE'],
    });
    expect(decideCandidatePromotion(facts({ changed_paths: [SUITE_PATH], pull_request: { repository: 'Unson-LLC/brainbase', head_sha: B } })))
      .toMatchObject({ decision: DECISIONS.BLOCKED, exit_code: 4, stop_reasons: ['MISSING_PROVENANCE'] });
  });

  it('asks for the eval only once the Git facts and trusted config are complete', () => {
    expect(decideBeforeEval(facts())).toBeNull();
    expect(decideBeforeEval(facts({ trusted_config: null }))?.decision).toBe(DECISIONS.BOOTSTRAP_HELD);
  });
});

// ---- Real Git objects and the compiled eval. ----

const at = 1796731544;
const snapshot = (observed: number, code: string): FactoryStallSnapshot => ({
  schema_version: 'factory.stall.raw_snapshot.v1',
  observed_at: new Date(observed * 1000).toISOString(), observed_at_epoch: observed,
  previous_run_artifact_id: null, previous_run_summary: null,
  factory_metrics: {
    running_now: 0, enabled_slots: 60, delegated_last_tick: 0, stop_fill_active: true,
    planned_maintenance: false, root_free_gb: 67.65, root_free_pct: 10.18,
  },
  entities: [{
    entity_id: `pr:Unson-LLC/brainbase#${observed % 1000}`, entity_kind: 'pr',
    blocker_code: code, blocker_stage: 4, priority_weight: 2, stalled_since_epoch: observed - 48 * 3600,
    outcome_metric: { metric_kind: 'pr_merge_or_verify', merged_sha: null, staging_deployed_sha: null, verify_passed_count: 0 },
    claimed_activity: [],
    capabilities: {
      lv0_bypass_lanes: [],
      lv0_constraint_break: { available: true, target_id: 'digital_twin_default_verify', target_repo: 'Unson-LLC/brainbase' },
      lv3_owner_exception: { available: false },
    },
  }],
  source_errors: [],
} as unknown as FactoryStallSnapshot);

const STALL = 'judgment.detect_repeated_stall';
const TOP = 'decision.select_top_bottleneck';
const CUT = 'resource.authority_and_branch_cut';
function telemetry(owner: boolean, minutes: number) {
  const run = [
    { metric_id: 'owner_intervention_required', value: owner },
    { metric_id: 'stall_resolved_within_2h', value: minutes <= 120 },
    { metric_id: 'false_escalation', value: false },
    { metric_id: 'time_to_unblock_minutes', value: minutes },
  ];
  const nodes: Record<string, string[]> = {
    [STALL]: ['stall_resolved_within_2h', 'false_escalation', 'time_to_unblock_minutes'],
    [TOP]: ['stall_resolved_within_2h', 'false_escalation'],
    [CUT]: ['owner_intervention_required', 'false_escalation', 'stall_resolved_within_2h'],
  };
  return [
    ...run.map(row => ({ ...row, scope: 'run' })),
    ...Object.entries(nodes).flatMap(([node_id, ids]) => run.filter(row => ids.includes(row.metric_id))
      .map(row => ({ ...row, scope: 'node', node_id }))),
  ];
}

const official = FACTORY_STALL_RECOVERY_DAG as JudgmentDAG;
const improved: JudgmentDAG = { ...official, version: `${official.version}-gate-improved` };
const regressed: JudgmentDAG = { ...official, version: `${official.version}-gate-regressed` };
const relaxed: JudgmentDAG = {
  ...official, version: `${official.version}-gate-relaxed`,
  nodes: official.nodes.map(node => node.id === 'execution.owner_lv3_card'
    ? { ...node, authority: { level: 'Lv.0', owner_approval_required: false } } as typeof node : node),
};

let repo: string;
let base: string;
const heads: Record<string, string> = {};
const EVENTS = ['gate-event-1', 'gate-event-2', 'gate-event-3'];

function sh(args: string[], cwd = repo) {
  const out = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (out.status !== 0) throw new Error(`git ${args.join(' ')}: ${out.stderr}`);
  return out.stdout.trim();
}
async function put(path: string, content: string) {
  await mkdir(dirname(join(repo, path)), { recursive: true });
  await writeFile(join(repo, path), content);
}
function commit(message: string) {
  sh(['add', '-A']);
  sh(['-c', 'user.name=gate', '-c', 'user.email=gate@example.invalid', 'commit', '-q', '-m', message]);
  return sh(['rev-parse', 'HEAD']);
}
function branch(name: string, from: string) {
  sh(['checkout', '-q', '-B', name, from]);
}

beforeAll(async () => {
  repo = await mkdtemp(join(tmpdir(), 'judgment-candidate-gate-repo-'));
  sh(['init', '-q', '-b', 'develop']);
  const root = join(repo, ROOT_PATH);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const baselines: string[] = [];
  for (const [index, code] of ['STAGING_AUTH_403_401', 'SHARED_BOX_REVIEW_GATE_BLOCKED', 'STAGING_AUTH_403_401'].entries()) {
    const record = await executeFactoryStallJudgmentDAG(snapshot(at + index * 3600, code), {});
    const { artifact_id } = await saveJudgmentDAGRunArtifact({ root, record });
    await attachFactoryStallOutcome(root, artifact_id, { metrics: telemetry(true, 240) });
    baselines.push(artifact_id);
    // The trusted fixture carries each candidate's observed outcome, bound to its replay.
    for (const [dag, owner, minutes] of [[improved, false, 35], [regressed, true, 240], [relaxed, false, 35], [official, false, 35]] as const) {
      const replay = await replayJudgmentDAGRun({
        source: { artifact_id, record }, replay_run_id: factoryStallCandidateReplayId(artifact_id),
        mode: 'candidate', candidate_dag: dag, runners: createFactoryStallJudgmentDAGRunners(undefined, undefined),
      });
      const saved = await saveJudgmentDAGRunArtifact({ root, record: replay.record }).catch(() => null);
      if (saved) await attachFactoryStallOutcome(root, saved.artifact_id, { metrics: telemetry(owner, minutes) }).catch(() => null);
    }
  }
  const suite = JSON.parse(await readFile(officialSuite, 'utf8'));
  const boundSuite = `${JSON.stringify({
    ...suite, mandatory_golden_event_ids: EVENTS,
    golden_artifacts: Object.fromEntries(EVENTS.map((id, index) => [id, baselines[index]])),
  }, null, 2)}\n`;
  await put(SUITE_PATH, boundSuite);
  await put(CANDIDATE_DAG_PATH, `${JSON.stringify(official, null, 2)}\n`);
  await put('README.md', 'fixture\n');
  const bootstrap = commit('base without trusted config');
  await put(TRUSTED_CONFIG_PATH, `${JSON.stringify({
    schema_version: CONFIG_SCHEMA_VERSION, candidate_dag_path: CANDIDATE_DAG_PATH,
    criterion_suite: { path: SUITE_PATH, sha256: sha256(Buffer.from(boundSuite)) },
    artifact_root: ROOT_PATH, baseline_artifacts: baselines, event_ids: EVENTS,
  }, null, 2)}\n`);
  base = commit('pin trusted gate data');
  heads.bootstrapBase = bootstrap;
  for (const [name, dag] of [['improved', improved], ['regressed', regressed], ['relaxed', relaxed]] as const) {
    branch(name, base);
    await put(CANDIDATE_DAG_PATH, `${JSON.stringify(dag, null, 2)}\n`);
    heads[name] = commit(name);
  }
  branch('reformatted', base);
  await put(CANDIDATE_DAG_PATH, `${JSON.stringify(official)}\n`);
  heads.reformatted = commit('same DAG, new bytes');
  branch('unrelated', base);
  await put('README.md', 'changed\n');
  heads.unrelated = commit('unrelated');
  branch('criterion-only', base);
  await put(SUITE_PATH, boundSuite.replace('"sla_minutes": 120', '"sla_minutes": 121'));
  heads['criterion-only'] = commit('criterion only');
  branch('schema-deleted', base);
  sh(['rm', '-q', SUITE_PATH]);
  heads['schema-deleted'] = commit('delete a contract file');
  branch('candidate-renamed-out', base);
  sh(['mv', CANDIDATE_DAG_PATH, 'moved-dag.json']);
  heads['candidate-renamed-out'] = commit('rename the official DAG out');
  branch('renamed-in', base);
  sh(['mv', 'README.md', 'contracts/judgment-dag/README.md']);
  heads['renamed-in'] = commit('rename a file into the scope');
  branch('lookalike', base);
  await put('contracts/judgment-dag-notes.md', 'outside\n');
  await put('contracts/judgment-dagx/a.json', '{}\n');
  heads.lookalike = commit('look-alike paths outside the scope');
  branch('config-supply', bootstrap);
  await put(TRUSTED_CONFIG_PATH, '{}\n');
  heads['config-supply'] = commit('first supply of trusted config');
  branch('bootstrap', bootstrap);
  await put(CANDIDATE_DAG_PATH, `${JSON.stringify(improved, null, 2)}\n`);
  heads.bootstrap = commit('candidate before trusted data');
}, 120_000);

afterAll(async () => { await rm(repo, { recursive: true, force: true }); });

const pullRequest = { repository: 'Unson-LLC/brainbase', number: 7, labels: [] as string[] };
async function gate(name: string, observed?: string, baseSha = base, observedLabels: unknown = []) {
  const collected = collectStaticFacts({ repo, baseSha, headSha: heads[name], pullRequest });
  if (decideBeforeEval(collected)) return decideCandidatePromotion(collected);
  await runCandidateEval({ repo, cli, facts: collected, observeHead: async () => ({ head_sha: observed ?? heads[name], labels: observedLabels }) });
  return decideCandidatePromotion(collected);
}

describe('candidate promotion gate over Git objects and the compiled eval', () => {
  it('skips unrelated changes and holds a candidate before trusted data exists', async () => {
    expect(await gate('unrelated')).toMatchObject({ decision: DECISIONS.NOT_APPLICABLE, exit_code: 0 });
    expect(await gate('lookalike')).toMatchObject({ decision: DECISIONS.NOT_APPLICABLE, exit_code: 0 });
    expect(await gate('bootstrap', undefined, heads.bootstrapBase)).toMatchObject({
      decision: DECISIONS.BOOTSTRAP_HELD, exit_code: 6, stop_reasons: ['TRUSTED_BASELINE_NOT_PROVISIONED'],
    });
  });

  it('closes the scope over every change under contracts/judgment-dag/', async () => {
    for (const [name, reason] of [
      ['criterion-only', 'CONTRACT_CHANGE_OUTSIDE_CANDIDATE'], ['schema-deleted', 'CONTRACT_CHANGE_OUTSIDE_CANDIDATE'],
      ['renamed-in', 'CONTRACT_CHANGE_OUTSIDE_CANDIDATE'],
    ] as const) {
      const result = await gate(name);
      expect(result, name).toMatchObject({ decision: DECISIONS.OWNER_APPROVAL_REQUIRED, exit_code: 5, stop_reasons: [reason] });
      expect(result.eval, name).toBeUndefined();
    }
    expect(await gate('candidate-renamed-out')).toMatchObject({
      decision: DECISIONS.BLOCKED, exit_code: 4, stop_reasons: ['CANDIDATE_DELETED'],
    });
    expect(await gate('config-supply', undefined, heads.bootstrapBase)).toMatchObject({
      decision: DECISIONS.OWNER_APPROVAL_REQUIRED, exit_code: 5, auto_promotion: false, stop_reasons: ['TRUSTED_CONFIG_SUPPLY'],
    });
  });

  it('binds an improving candidate to its blob, head, suite, and event set', async () => {
    const result = await gate('improved');
    expect(result.eval).toMatchObject({ exit_code: 0, gate_verdict: 'PASS' });
    expect(result).toMatchObject({ decision: DECISIONS.AUTO_PROMOTION_ELIGIBLE, exit_code: 0, stop_reasons: [] });
    const blob = sh(['rev-parse', `${heads.improved}:${CANDIDATE_DAG_PATH}`]);
    const bytes = Buffer.from(sh(['cat-file', 'blob', blob]) + '\n');
    expect(result.binding).toMatchObject({
      repository: 'Unson-LLC/brainbase', pull_request_number: 7, base_sha: base, head_sha: heads.improved,
      candidate_blob_sha: blob, candidate_dag_sha256: sha256(bytes), event_ids: EVENTS,
    });
    expect(gitBlobSha(bytes)).toBe(blob);
    expect(result.binding.event_set_id).toMatch(/^sha256:[0-9a-f]{64}$/);
  }, 60_000);

  it('stops on regression, on an identical DAG, on an authority change, and on a moved head', async () => {
    const regression = await gate('regressed');
    expect(regression).toMatchObject({ decision: DECISIONS.BLOCKED, eval: { exit_code: 4 } });
    expect(regression.stop_reasons).toEqual(expect.arrayContaining(['EVAL_NONZERO', 'EVAL_GATE_NOT_PASS']));
    const same = await gate('reformatted');
    expect(same).toMatchObject({ decision: DECISIONS.BLOCKED });
    expect(same.eval.block_reasons).toContain('IDENTICAL_DAG');
    const authority = await gate('relaxed');
    expect(authority).toMatchObject({
      decision: DECISIONS.OWNER_APPROVAL_REQUIRED, exit_code: 5, eval: { exit_code: 0 },
      required_labels: ['no-automerge', 'requires-lv3-owner-approval'],
      authority_boundary_diff: { requires_lv3_approval: true },
    });
    const moved = await gate('improved', heads.regressed);
    expect(moved).toMatchObject({ decision: DECISIONS.BLOCKED, stop_reasons: ['HEAD_MISMATCH'] });
    const heldDuringEval = await gate('improved', undefined, base, [{ name: 'no-automerge' }]);
    expect(heldDuringEval).toMatchObject({
      decision: DECISIONS.OWNER_APPROVAL_REQUIRED, exit_code: 5, auto_promotion: false, stop_reasons: ['NO_AUTOMERGE'],
    });
  }, 120_000);
});
