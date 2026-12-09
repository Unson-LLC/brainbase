// Promotion gate for a candidate factory-stall Judgment DAG in a pull request.
//
// The gate runs from the trusted base commit. It reads the pull request's
// candidate DAG as one Git blob (data only), runs the base commit's own
// `brainbase judgment:dag:eval --candidate-dag` with the criterion suite and
// baselines that the base commit pins, and binds the eval result to the
// repository, pull request number, pinned head SHA, candidate blob, candidate
// digest, and event set. It consumes the eval's own authority_boundary_diff
// and never writes labels: `required_labels` is what a trusted writer must
// apply.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const GATE_SCHEMA_VERSION = 'factory-stall-dag.candidate-promotion-gate.v1';
export const CONFIG_SCHEMA_VERSION = 'factory-stall-dag.candidate-promotion-config.v1';
// Every change under this directory needs the gate (design §3). Only the
// official DAG can be evaluated; any other change there is held for approval.
export const JUDGMENT_DAG_SCOPE = 'contracts/judgment-dag/';
export const CANDIDATE_DAG_PATH = 'contracts/judgment-dag/factory-stall-recovery.v1.json';
export const TRUSTED_CONFIG_PATH = 'contracts/judgment-dag/candidate-promotion-gate.v1.json';
export const NO_AUTOMERGE = 'no-automerge';
export const OWNER_APPROVAL_LABEL = 'requires-lv3-owner-approval';

export const DECISIONS = Object.freeze({
  NOT_APPLICABLE: 'NOT_APPLICABLE',
  BOOTSTRAP_HELD: 'BOOTSTRAP_HELD',
  BLOCKED: 'BLOCKED',
  OWNER_APPROVAL_REQUIRED: 'OWNER_APPROVAL_REQUIRED',
  AUTO_PROMOTION_ELIGIBLE: 'AUTO_PROMOTION_ELIGIBLE',
});

const EXIT = Object.freeze({
  // Only these two may succeed. A hold must never read as success, so that a
  // later required check cannot pass a held change.
  NOT_APPLICABLE: 0, AUTO_PROMOTION_ELIGIBLE: 0,
  BLOCKED: 4, OWNER_APPROVAL_REQUIRED: 5, BOOTSTRAP_HELD: 6,
});

const SHA1 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ARTIFACT = /^sha256:[0-9a-f]{64}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function repoPath(value) {
  return typeof value === 'string' && value.length > 0 && !value.startsWith('/') &&
    !value.split('/').some(part => part === '' || part === '.' || part === '..');
}

/**
 * Validates the base commit's pinned gate data. Returns the list of problems;
 * an empty list means the config can drive an evaluation.
 */
export function configProblems(config) {
  if (!isRecord(config)) return ['config must be an object'];
  const problems = [];
  const keys = ['schema_version', 'candidate_dag_path', 'criterion_suite', 'artifact_root', 'baseline_artifacts', 'event_ids'];
  for (const key of Object.keys(config)) if (!keys.includes(key)) problems.push(`unknown key ${key}`);
  if (config.schema_version !== CONFIG_SCHEMA_VERSION) problems.push('schema_version mismatch');
  if (config.candidate_dag_path !== CANDIDATE_DAG_PATH) problems.push('candidate_dag_path must be the official DAG path');
  const suite = config.criterion_suite;
  if (!isRecord(suite) || !repoPath(suite.path) || !SHA256.test(suite.sha256 ?? '')) {
    problems.push('criterion_suite needs a repository path and sha256');
  }
  if (!repoPath(config.artifact_root)) problems.push('artifact_root must be a repository path');
  const baselines = config.baseline_artifacts;
  if (!Array.isArray(baselines) || baselines.length === 0 || baselines.some(id => !ARTIFACT.test(id)) ||
      new Set(baselines).size !== baselines.length) {
    problems.push('baseline_artifacts must be unique sha256 artifact IDs');
  }
  const events = config.event_ids;
  if (!Array.isArray(events) || events.length === 0 || events.some(id => typeof id !== 'string' || !id) ||
      new Set(events).size !== events.length) {
    problems.push('event_ids must be unique non-empty strings');
  }
  return problems;
}

function boundary(result) {
  const diff = isRecord(result) ? result.authority_boundary_diff : undefined;
  if (!isRecord(diff) || typeof diff.requires_lv3_approval !== 'boolean' || !Array.isArray(diff.required_labels)) {
    return null;
  }
  return diff;
}

function eventSet(result) {
  const comparisons = isRecord(result) && Array.isArray(result.comparisons) ? result.comparisons : [];
  const ids = new Set(comparisons.map(row => (isRecord(row) ? row.event_set_id : undefined)));
  if (ids.size !== 1) return null;
  const [id] = ids;
  const eventIds = comparisons[0].event_ids;
  if (!ARTIFACT.test(id ?? '') || !Array.isArray(eventIds)) return null;
  return { event_set_id: id, event_ids: eventIds };
}

/** Git's object ID for a blob, so the eval input is tied to the PR's Git blob. */
export function gitBlobSha(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function newBinding(facts) {
  const pr = isRecord(facts.pull_request) ? facts.pull_request : {};
  return {
    repository: REPO.test(pr.repository ?? '') ? pr.repository : null,
    pull_request_number: Number.isSafeInteger(pr.number) && pr.number > 0 ? pr.number : null,
    base_sha: SHA1.test(facts.base_sha ?? '') ? facts.base_sha : null,
    head_sha: SHA1.test(pr.head_sha ?? '') ? pr.head_sha : null,
    candidate_path: CANDIDATE_DAG_PATH, contract_paths: null,
    candidate_blob_sha: null, candidate_dag_sha256: null,
    criterion_suite_sha256: null, event_set_id: null, event_ids: null,
  };
}

function finish(decision, reasons, binding, extra = {}) {
  const owner = decision === DECISIONS.OWNER_APPROVAL_REQUIRED;
  const held = decision !== DECISIONS.NOT_APPLICABLE && decision !== DECISIONS.AUTO_PROMOTION_ELIGIBLE;
  return {
    schema_version: GATE_SCHEMA_VERSION,
    decision, auto_promotion: decision === DECISIONS.AUTO_PROMOTION_ELIGIBLE,
    exit_code: EXIT[decision], stop_reasons: [...reasons].sort(), binding,
    required_labels: held ? (owner ? [NO_AUTOMERGE, OWNER_APPROVAL_LABEL] : [NO_AUTOMERGE]) : [],
    label_writer: 'none: no trusted label write path is wired; a trusted writer must apply required_labels',
    ...extra,
  };
}

/**
 * Reasons a change under the scope needs human approval besides the eval.
 * Supplying the trusted config for the first time is kept apart from a later
 * change to it: the first supply is the precondition of the approval route
 * and never counts as an automatic promotion.
 */
export function contractReasons(scoped, facts) {
  const reasons = new Set();
  for (const path of scoped) {
    if (path === CANDIDATE_DAG_PATH) continue;
    if (path === TRUSTED_CONFIG_PATH) {
      reasons.add(facts.trusted_config === null || facts.trusted_config === undefined
        ? 'TRUSTED_CONFIG_SUPPLY' : 'TRUSTED_CONFIG_CHANGE');
    } else {
      reasons.add('CONTRACT_CHANGE_OUTSIDE_CANDIDATE');
    }
  }
  return reasons;
}

/**
 * Checks that need only Git facts. Returns a final decision, or null when the
 * base commit's eval must run. Nothing here reads files or the network.
 */
export function decideBeforeEval(facts, binding = newBinding(facts)) {
  const reasons = new Set();
  if (!Array.isArray(facts.changed_paths)) {
    reasons.add('CHANGED_PATHS_UNAVAILABLE');
    return finish(DECISIONS.BLOCKED, reasons, binding);
  }
  const scoped = [...new Set(facts.changed_paths.filter(path => typeof path === 'string' && path.startsWith(JUDGMENT_DAG_SCOPE)))].sort();
  if (!scoped.length) return finish(DECISIONS.NOT_APPLICABLE, reasons, binding);
  binding.contract_paths = scoped;
  const candidateChanged = scoped.includes(CANDIDATE_DAG_PATH);
  const approval = contractReasons(scoped, facts);
  if (!binding.repository || !binding.pull_request_number || !binding.head_sha || !binding.base_sha) {
    reasons.add('MISSING_PROVENANCE');
  }
  const candidate = isRecord(facts.candidate) ? facts.candidate : null;
  if (!candidateChanged) {
    // A contract change the eval cannot judge: criterion, schema, digest,
    // fixture, source lock, or the gate's own trusted config.
    if (reasons.size) return finish(DECISIONS.BLOCKED, reasons, binding);
    return finish(DECISIONS.OWNER_APPROVAL_REQUIRED, approval, binding);
  }
  if (candidate?.deleted) {
    reasons.add('CANDIDATE_DELETED');
  } else if (!candidate || !SHA1.test(candidate.blob_sha ?? '') || !SHA256.test(candidate.sha256 ?? '')) {
    reasons.add('MISSING_PROVENANCE');
  } else {
    binding.candidate_blob_sha = candidate.blob_sha;
    binding.candidate_dag_sha256 = candidate.sha256;
  }
  if (reasons.size) return finish(DECISIONS.BLOCKED, reasons, binding);
  // Bootstrap: the base commit pins no trusted gate data yet, or carries no
  // official DAG to promote from. The candidate cannot be judged, so it is held
  // with a non-zero exit.
  if (facts.base_has_candidate === false) reasons.add('BASE_HAS_NO_PROMOTED_DAG');
  if (facts.trusted_config === null || facts.trusted_config === undefined) reasons.add('TRUSTED_BASELINE_NOT_PROVISIONED');
  if (reasons.size) {
    for (const reason of approval) reasons.add(reason);
    return finish(DECISIONS.BOOTSTRAP_HELD, reasons, binding);
  }
  const problems = configProblems(facts.trusted_config);
  if (problems.length) {
    reasons.add('TRUSTED_CONFIG_INVALID');
    return finish(DECISIONS.BLOCKED, reasons, binding, { config_problems: problems });
  }
  binding.criterion_suite_sha256 = facts.trusted_config.criterion_suite.sha256;
  return null;
}

/** Full decision over the Git facts plus the eval run. */
export function decideCandidatePromotion(facts) {
  const binding = newBinding(facts);
  const early = decideBeforeEval(facts, binding);
  if (early) return early;
  const reasons = new Set();
  const config = facts.trusted_config;
  const candidate = facts.candidate;
  const pr = facts.pull_request;
  const run = isRecord(facts.eval) ? facts.eval : null;
  if (!run) {
    reasons.add('MISSING_VERDICT');
    return finish(DECISIONS.BLOCKED, reasons, binding);
  }
  if (run.criterion_suite_sha256 !== config.criterion_suite.sha256) reasons.add('CRITERION_SUITE_HASH_MISMATCH');
  if (run.candidate_sha256 !== candidate.sha256) reasons.add('CANDIDATE_HASH_MISMATCH');
  if (run.candidate_blob_sha !== candidate.blob_sha) reasons.add('CANDIDATE_BLOB_MISMATCH');
  if (facts.observed_head_sha !== binding.head_sha) reasons.add('HEAD_MISMATCH');
  // Labels read with the head after the eval: a hold added while the eval ran
  // must count. Unreadable labels fail closed.
  const observedLabels = labelNames(facts.observed_labels);
  if (!observedLabels) reasons.add('LABELS_UNREADABLE');
  if (run.exit_code !== 0) reasons.add('EVAL_NONZERO');
  const output = isRecord(run.result) ? run.result : null;
  if (!output || typeof output.passed !== 'boolean' || typeof output.gate_verdict !== 'string') {
    reasons.add('MISSING_VERDICT');
  } else if (!output.passed || output.gate_verdict !== 'PASS') {
    reasons.add('EVAL_GATE_NOT_PASS');
  }
  const events = eventSet(output);
  if (!events) {
    reasons.add('MISSING_EVENT_SET');
  } else {
    binding.event_set_id = events.event_set_id;
    binding.event_ids = events.event_ids;
    if (config.event_ids.some(id => !events.event_ids.includes(id))) reasons.add('TRUSTED_EVENTS_NOT_COVERED');
  }
  const diff = boundary(output);
  if (!diff) reasons.add('MISSING_AUTHORITY_BOUNDARY');
  const extra = {
    eval: {
      exit_code: Number.isInteger(run.exit_code) ? run.exit_code : null,
      gate_verdict: output?.gate_verdict ?? null,
      block_reasons: Array.isArray(output?.block_reasons) ? output.block_reasons : [],
      overall_signed_delta: typeof output?.overall_signed_delta === 'number' ? output.overall_signed_delta : null,
    },
    authority_boundary_diff: diff,
  };
  if (reasons.size) return finish(DECISIONS.BLOCKED, reasons, binding, extra);
  // Keep a hold that was already on the event and add any hold seen after the eval.
  const labels = [...(labelNames(pr.labels) ?? []), ...observedLabels];
  for (const reason of contractReasons(binding.contract_paths, facts)) reasons.add(reason);
  if (diff.requires_lv3_approval) reasons.add('REQUIRES_LV3_APPROVAL');
  if (diff.required_labels.includes(NO_AUTOMERGE) || labels.includes(NO_AUTOMERGE)) reasons.add('NO_AUTOMERGE');
  if (reasons.size) return finish(DECISIONS.OWNER_APPROVAL_REQUIRED, reasons, binding, extra);
  return finish(DECISIONS.AUTO_PROMOTION_ELIGIBLE, reasons, binding, extra);
}

// ---- Runner: Git and the base commit's compiled CLI. ----

function git(cwd, args, options = {}) {
  const out = spawnSync('git', args, { cwd, encoding: options.encoding ?? 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (out.status !== 0) {
    if (options.allowFailure) return null;
    throw new Error(`git ${args.join(' ')} failed: ${String(out.stderr).trim()}`);
  }
  return out.stdout;
}

function blobAt(cwd, commit, path) {
  const id = git(cwd, ['rev-parse', '--verify', '--quiet', `${commit}:${path}`], { allowFailure: true });
  if (!id) return null;
  const blob = id.trim();
  return { blob_sha: blob, bytes: git(cwd, ['cat-file', 'blob', blob], { encoding: 'buffer' }) };
}

/** Facts that need only Git. `plan` stops here; it never builds or evaluates. */
export function collectStaticFacts({ repo, baseSha, headSha, pullRequest }) {
  const facts = { base_sha: baseSha, pull_request: { ...pullRequest, head_sha: headSha } };
  if (!SHA1.test(baseSha ?? '') || !SHA1.test(headSha ?? '')) {
    facts.changed_paths = null;
    return facts;
  }
  const mergeBase = git(repo, ['merge-base', baseSha, headSha], { allowFailure: true })?.trim();
  facts.changed_paths = mergeBase
    ? git(repo, ['diff', '-z', '--name-only', '--no-renames', mergeBase, headSha]).split('\0').filter(Boolean)
    : null;
  const candidate = blobAt(repo, headSha, CANDIDATE_DAG_PATH);
  facts.candidate = candidate
    ? { blob_sha: candidate.blob_sha, sha256: sha256(candidate.bytes), bytes: candidate.bytes }
    : { deleted: true };
  facts.base_has_candidate = blobAt(repo, baseSha, CANDIDATE_DAG_PATH) !== null;
  const config = blobAt(repo, baseSha, TRUSTED_CONFIG_PATH);
  if (config) {
    try { facts.trusted_config = JSON.parse(config.bytes.toString('utf8')); } catch { facts.trusted_config = 'unparseable'; }
  } else {
    facts.trusted_config = null;
  }
  return facts;
}

/** Writes a base-commit tree into a fresh 0700/0600 directory; symlinks are refused. */
export function materializeTree(repo, commit, path, target) {
  const listing = git(repo, ['ls-tree', '-r', '-z', '--full-tree', commit, '--', path]);
  const entries = listing.split('\0').filter(Boolean);
  if (!entries.length) throw new Error(`${path} is absent at ${commit}`);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    const [meta, file] = entry.split('\t');
    const [mode, type, object] = meta.split(' ');
    if (type !== 'blob' || !['100644', '100755'].includes(mode)) throw new Error(`${file} is not a regular file`);
    const relative = file === path ? '' : file.slice(path.length + 1);
    if (!relative) throw new Error(`${path} must be a directory`);
    const destination = join(target, relative);
    let directory = target;
    for (const part of relative.split('/').slice(0, -1)) {
      directory = join(directory, part);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      chmodSync(directory, 0o700);
    }
    writeFileSync(destination, git(repo, ['cat-file', 'blob', object], { encoding: 'buffer' }), { mode: 0o600 });
  }
  chmodSync(target, 0o700);
}

/**
 * Runs the base commit's own eval. `cli` is dist/cli.js built from base_sha;
 * the trusted suite and artifact root come from base_sha's Git objects, and
 * the PR contributes only the candidate bytes.
 */
export async function runCandidateEval({ repo, cli, facts, observeHead }) {
  const config = facts.trusted_config;
  const work = mkdtempSync(join(tmpdir(), 'judgment-candidate-gate-'));
  try {
    const candidatePath = join(work, 'candidate-dag.json');
    writeFileSync(candidatePath, facts.candidate.bytes, { mode: 0o600 });
    const suite = blobAt(repo, facts.base_sha, config.criterion_suite.path);
    const suitePath = join(work, 'criterion-suite.json');
    if (suite) writeFileSync(suitePath, suite.bytes, { mode: 0o600 });
    const root = join(work, 'artifacts');
    materializeTree(repo, facts.base_sha, config.artifact_root, root);
    const out = spawnSync(process.execPath, [
      cli, 'judgment:dag:eval', '--criterion-suite', suitePath, '--artifact-root', root,
      '--baseline-artifacts', config.baseline_artifacts.join(','), '--candidate-dag', candidatePath,
    ], { cwd: work, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 5 * 60 * 1000 });
    let parsed = null;
    try { parsed = JSON.parse(String(out.stdout).trim().split('\n').at(-1)); } catch { parsed = null; }
    const consumed = readFileSync(candidatePath);
    facts.eval = {
      exit_code: out.status, result: parsed, stderr: String(out.stderr ?? '').slice(0, 4000),
      candidate_sha256: sha256(consumed), candidate_blob_sha: gitBlobSha(consumed),
      criterion_suite_sha256: suite ? sha256(readFileSync(suitePath)) : null,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  // Read the pull request head again after the eval, so a head that moved
  // while the eval ran is caught.
  // The labels come from the same response, so a hold added while the eval
  // ran reaches the final decision.
  const observed = await observeHead();
  facts.observed_head_sha = observed?.head_sha ?? null;
  facts.observed_labels = observed?.labels ?? null;
  return facts;
}

/** Label names from a GitHub labels array or a list of names; null when unreadable. */
export function labelNames(labels) {
  if (!Array.isArray(labels)) return null;
  const names = labels.map(label => (typeof label === 'string' ? label : label?.name));
  return names.every(name => typeof name === 'string') ? names : null;
}

/** Read-only lookup of the pull request's current head and labels, from one response. */
async function currentHead(repository, number) {
  const token = process.env.GITHUB_TOKEN;
  if (!token || !REPO.test(repository ?? '') || !Number.isSafeInteger(number)) return null;
  const response = await fetch(`https://api.github.com/repos/${repository}/pulls/${number}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
  });
  if (!response.ok) return null;
  const body = await response.json();
  if (!SHA1.test(body?.head?.sha ?? '')) return null;
  return { head_sha: body.head.sha, labels: labelNames(body.labels) };
}

function publicFacts(facts) {
  const { candidate, ...rest } = facts;
  return { ...rest, candidate: candidate && { ...candidate, bytes: undefined } };
}

function parseArgs(argv) {
  const args = { phase: argv[0] };
  for (let index = 1; index < argv.length; index += 2) args[argv[index].replace(/^--/, '')] = argv[index + 1];
  return args;
}

async function main(argv) {
  const args = parseArgs(argv);
  if (!['plan', 'decide'].includes(args.phase)) {
    process.stderr.write('usage: judgment-candidate-gate.mjs plan|decide --base <sha> --head <sha> [--repo <dir>] [--cli <dist/cli.js>]\n');
    return 2;
  }
  const labels = JSON.parse(process.env.PR_LABELS_JSON || '[]');
  const pullRequest = {
    repository: process.env.GITHUB_REPOSITORY ?? null,
    number: Number(process.env.PR_NUMBER),
    labels: Array.isArray(labels) ? labels.map(label => (typeof label === 'string' ? label : label?.name)) : [],
  };
  const repo = args.repo ?? '.';
  const facts = collectStaticFacts({ repo, baseSha: args.base, headSha: args.head, pullRequest });
  const early = decideBeforeEval(facts);
  if (args.phase === 'plan') {
    process.stdout.write(`${JSON.stringify({ needs_eval: early === null, decision: early })}\n`);
    return 0;
  }
  if (!early) {
    if (!args.cli) throw new Error('decide needs --cli built from the base commit');
    await runCandidateEval({
      repo, cli: resolve(args.cli), facts,
      observeHead: () => currentHead(pullRequest.repository, pullRequest.number),
    });
  }
  const decision = early ?? decideCandidatePromotion(facts);
  if (args.facts) writeFileSync(args.facts, `${JSON.stringify(publicFacts(facts))}\n`);
  process.stdout.write(`${JSON.stringify(decision)}\n`);
  return decision.exit_code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => {
    process.stderr.write(`execution_error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 3;
  });
}
