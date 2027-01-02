import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stagePackageForPacking } from '../npm-release.mjs';

// Evidence of the ADR-003 D1 consumer swap. Only
// scripts/consumer-contract/adr003-d1-runtime-harness-swap.mjs --record writes it.
export const EVIDENCE_PATH = 'tests/fixtures/consumer-contract/adr003-d1-runtime-harness-swap.result.json';
export const EVIDENCE_SCHEMA = 'brainbase-adr003-d1-runtime-harness-swap.v2';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const byPath = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/** sha256 of every file under a directory, in path order. File modes are not part of the result. */
export function directoryContents(root) {
  const files = {};
  const visit = (relative) => {
    for (const name of readdirSync(join(root, relative))) {
      const path = relative ? `${relative}/${name}` : name;
      const stat = lstatSync(join(root, path));
      if (stat.isDirectory()) visit(path);
      else if (stat.isFile()) files[path] = sha256(readFileSync(join(root, path)));
      else throw new Error(`package contains something other than a regular file: ${path}`);
    }
  };
  visit('');
  return Object.fromEntries(Object.entries(files).sort(([left], [right]) => byPath(left, right)));
}

/** Contents of an npm tarball. The tarball's own sha256 depends on the umask of the packing host; this does not. */
export function tarballContents(tarball) {
  const directory = mkdtempSync(join(tmpdir(), 'brainbase-package-contents-'));
  try {
    execFileSync('tar', ['-xzf', tarball, '-C', directory, '--strip-components=1']);
    return directoryContents(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** One digest over the path-ordered list, in `sha256sum` format. */
export const contentsDigest = (files) => sha256(Object.keys(files).sort(byPath).map((path) => `${files[path]}  ${path}\n`).join(''));

export function describeContents(files) {
  return { file_count: Object.keys(files).length, contents_sha256: contentsDigest(files), files };
}

/** Digest over everything else in the record, so no field can be edited alone. */
export function sealEvidence(record) {
  const { evidence_sha256: _previous, ...body } = record;
  return { ...body, evidence_sha256: sha256(JSON.stringify(body)) };
}

/**
 * Build and pack the committed HEAD in the form the release packs, apart from
 * the gitHead field that only the release commit can have. It works in a copy,
 * so files left in the checkout's dist/ cannot enter the package.
 */
export async function packCommittedHead(root, directory) {
  const source = join(directory, 'source');
  mkdirSync(source, { recursive: true });
  const archive = join(directory, 'source.tar');
  execFileSync('git', ['archive', '--format=tar', '-o', archive, 'HEAD'], { cwd: root });
  execFileSync('tar', ['-xf', archive, '-C', source]);
  // Real directories, not a symlink: the bundler writes resolved dependency paths into its output.
  const modules = [`${join(root, 'node_modules')}/.`, join(source, 'node_modules')];
  if (spawnSync('cp', ['-al', ...modules], { stdio: 'ignore' }).status !== 0) {
    rmSync(modules[1], { recursive: true, force: true });
    execFileSync('cp', ['-a', ...modules]);
  }
  execFileSync('npm', ['run', 'build'], { cwd: source, stdio: ['ignore', 'ignore', 'inherit'] });
  const { packageRoot } = await stagePackageForPacking(source, directory);
  const packed = JSON.parse(execFileSync(
    'npm', ['pack', packageRoot, '--ignore-scripts', '--json', '--pack-destination', directory],
    { cwd: directory, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  ));
  return join(directory, packed[0].filename);
}

function resultProblems(evidence) {
  const problems = [];
  const expect = (condition, message) => { if (!condition) problems.push(message); };
  expect(evidence.passed === true, 'the recorded run did not pass');
  for (const kind of ['http', 'entry']) {
    const baseline = evidence.baseline?.[kind];
    const swapped = evidence.swapped?.[kind];
    expect(sameJson(baseline, swapped), `${kind}: baseline and swapped results differ`);
    expect(swapped?.exit_code === 0 && swapped?.failed === 0 && swapped?.total > 0 && swapped?.passed === swapped?.total && swapped?.compared > 0,
      `${kind}: the swapped consumer tests did not all pass`);
    expect(sameJson(evidence.differing_tests?.[kind], []), `${kind}: differing tests are recorded`);
  }
  const probes = evidence.public_package_probes;
  expect(probes?.ok === true
    && probes.http_protected_resource?.metadata_status === 200 && probes.http_protected_resource?.challenge_matches_consumer === true
    && probes.host_recovery?.started === 1
    && probes.stdio_resolve_turn?.listed === true && probes.stdio_resolve_turn?.call_status === 'unavailable'
    && probes.stdio_resolve_turn?.call_code === 'judgment_resolution_unavailable'
    && probes.cli_turn_input?.written === true && probes.cli_turn_input?.equals_episode_request === true,
  'the public package probes did not all pass');
  return problems;
}

/** Problems visible in the record itself, without packing anything. */
export function evidenceProblems(evidence, packageVersion) {
  if (evidence?.schema_version !== EVIDENCE_SCHEMA) return [`unsupported evidence schema: ${evidence?.schema_version}`];
  const problems = [];
  const { version, file_count: count, contents_sha256: digest, files } = evidence.tarball ?? {};
  if (version !== packageVersion) problems.push(`evidence is for version ${version}, package.json is ${packageVersion}`);
  if (!files || count !== Object.keys(files).length || digest !== contentsDigest(files)) problems.push('the package file list does not match its own digest');
  const started = Date.parse(evidence.run?.started_at);
  if (!evidence.run?.id || !(Date.parse(evidence.run?.finished_at) > started)) problems.push('the run identity is missing');
  if (evidence.evidence_sha256 !== sealEvidence(evidence).evidence_sha256) problems.push('the evidence was edited after the run (evidence_sha256 mismatch)');
  return [...problems, ...resultProblems(evidence)];
}

export function contentsProblems(recorded = {}, actual) {
  return [...new Set([...Object.keys(recorded), ...Object.keys(actual)])].sort(byPath)
    .filter((path) => recorded[path] !== actual[path])
    .map((path) => `${path}: ${!(path in recorded) ? 'not in the tested package' : !(path in actual) ? 'no longer in the package' : 'content differs from the tested package'}`);
}

/** A changed record must come from a new run, not from new numbers on an old one. */
export function staleRunProblems(evidence, baseEvidence) {
  if (!baseEvidence?.run || sameJson(evidence, baseEvidence)) return [];
  const isNew = evidence.run?.id !== baseEvidence.run.id && Date.parse(evidence.run?.started_at) > Date.parse(baseEvidence.run.finished_at);
  return isNew ? [] : ['the evidence changed but still names the previous run'];
}

function show(root, ref, path) {
  const result = spawnSync('git', ['show', `${ref}:${path}`], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  return result.status === 0 ? result.stdout : null;
}

/**
 * The commit this change starts from: where HEAD left the target branch. A
 * merge of the target into the change must not decide it, because the first
 * parent is then an older commit of the change and everything the target did
 * since would count as this change. HEAD^1 is used when HEAD is already on the
 * target (npm-publish.yml validates a release there) and when the target is
 * not available. Returns undefined when neither exists.
 */
export function changeBase(root, targetRef) {
  const read = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (result.error) throw result.error;
    return result.status === 0 ? result.stdout.trim() : '';
  };
  const fork = read('merge-base', 'HEAD', targetRef);
  if (fork && fork !== read('rev-parse', 'HEAD')) return fork;
  return read('rev-parse', '--verify', '--quiet', 'HEAD^1') || undefined;
}

/**
 * The package contents must match when the change sets a new version or touches
 * the evidence. Any other change keeps the evidence of the version it started
 * from: it does not publish, and the next version change needs a new run.
 * An absent or unusable base means the match is required.
 */
export function contentsScope(root, baseRef) {
  if (!baseRef) return { required: true, reason: 'no base commit given', baseEvidence: null };
  const rev = (ref) => execFileSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], { cwd: root, encoding: 'utf8' }).trim();
  const [base, head] = [rev(baseRef), rev('HEAD')];
  const baseText = show(root, base, EVIDENCE_PATH);
  const baseEvidence = baseText ? JSON.parse(baseText) : null;
  const ancestor = spawnSync('git', ['merge-base', '--is-ancestor', base, head], { cwd: root }).status === 0;
  const version = (ref) => JSON.parse(show(root, ref, 'package.json') ?? '{}').version;
  const [before, after] = [version(base), version(head)];
  let reason = null;
  if (base === head || !ancestor) reason = 'the base is not an earlier commit of this change';
  else if (before !== after) reason = `version changes from ${before} to ${after}`;
  else if (baseText === null || baseText !== show(root, head, EVIDENCE_PATH)) reason = 'the evidence changes';
  return { required: reason !== null, reason: reason ?? `version stays ${after} and the evidence is unchanged`, baseEvidence };
}

/** Full check of the committed HEAD. `pack` returns a tarball path for HEAD. */
export async function checkSwapEvidence({ root, baseRef, pack = packCommittedHead }) {
  const text = show(root, 'HEAD', EVIDENCE_PATH);
  if (text === null) return { contents: 'required', reason: 'no evidence', problems: [`${EVIDENCE_PATH} is not committed`] };
  const evidence = JSON.parse(text);
  const scope = contentsScope(root, baseRef);
  const problems = evidenceProblems(evidence, JSON.parse(show(root, 'HEAD', 'package.json')).version);
  problems.push(...staleRunProblems(evidence, scope.baseEvidence));
  if (scope.required) {
    const directory = mkdtempSync(join(tmpdir(), 'brainbase-swap-evidence-'));
    try {
      problems.push(...contentsProblems(evidence.tarball?.files, tarballContents(await pack(root, directory))));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  return { contents: scope.required ? 'required' : 'not_applicable', reason: scope.reason, problems };
}
