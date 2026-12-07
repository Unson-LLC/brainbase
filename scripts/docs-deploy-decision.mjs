#!/usr/bin/env node
// Decides whether a push to main deploys the public manual to Cloudflare Pages.
//
// A push whose only change is an npm release bump must not redeploy the manual:
// npm publication and Pages publication are separate decisions (Item #1843).
// Every other push keeps the previous rule, which deploys a main push.
//
// Invariants:
// - Only a push whose whole range is the release shape skips the deploy.
//   Any other file, or any other change inside an allowed file, deploys as before.
// - A range that cannot be compared exactly never deploys: a missing or zero
//   before SHA, a checkout that is not the pushed SHA, a non-ancestor before SHA
//   (a force push), unreadable JSON, or a version that does not increase.
// - This script only reads git. It never decides pull requests, develop pushes,
//   or workflow_dispatch runs; the workflow keeps those rules in shell.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RELEASE_VERSION_FILES = Object.freeze(['package.json', 'package-lock.json']);
export const RELEASE_STATUS_FILES = Object.freeze([
  'docs/manual/guide/status.md',
  'docs/manual/reference/version-history.md'
]);

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const ZERO_SHA = /^0{40}$/u;
const FULL_SHA = /^[0-9a-f]{40}$/u;

function parseVersion(value) {
  const match = typeof value === 'string' ? SEMVER.exec(value) : null;
  return match ? match.slice(1, 4).map(Number) : null;
}

export function isVersionIncrease(beforeVersion, afterVersion) {
  const before = parseVersion(beforeVersion);
  const after = parseVersion(afterVersion);
  if (!before || !after) return false;
  for (let index = 0; index < 3; index += 1) {
    if (after[index] !== before[index]) return after[index] > before[index];
  }
  return false;
}

function withoutReleaseVersion(path, value) {
  const copy = structuredClone(value);
  delete copy.version;
  if (path === 'package-lock.json') {
    if (!copy.packages || typeof copy.packages !== 'object' || !copy.packages['']) return null;
    delete copy.packages[''].version;
  }
  return copy;
}

function releaseVersionOf(path, value) {
  if (path === 'package-lock.json') {
    const rootVersion = value.packages?.['']?.version;
    return rootVersion === value.version ? value.version : null;
  }
  return value.version;
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

// Removes the level-2 sections that describe the two release versions, so the
// rest of the page must stay byte-identical for the change to count as release metadata.
export function withoutReleaseSections(text, versions) {
  const titles = versions.flatMap((version) => {
    const v = escapeRegExp(version);
    return [
      `Candidate — v${v}（npm公開前）`,
      `Released — v${v}（npm公開済み）`,
      `${v} candidate — npm公開前`,
      `${v} — npm公開済み`
    ];
  });
  const heading = new RegExp(`^## (?:${titles.join('|')})$`, 'u');
  const kept = [];
  let skipping = false;
  for (const line of text.split('\n')) {
    if (/^#{1,2} /u.test(line)) skipping = heading.test(line);
    if (!skipping) kept.push(line);
  }
  return kept.join('\n');
}

/**
 * Classifies one push range.
 * @param {{ files: Array<{ path: string, before: string | null, after: string | null }> }} range
 * @returns {{ kind: 'release-only' | 'other' | 'indeterminate', reason: string }}
 */
export function classifyPushRange({ files }) {
  if (files.length === 0) return { kind: 'other', reason: 'the range changes no file' };
  const byPath = new Map(files.map((file) => [file.path, file]));
  const allowed = new Set([...RELEASE_VERSION_FILES, ...RELEASE_STATUS_FILES]);
  const outside = files.filter((file) => !allowed.has(file.path)).map((file) => file.path);
  if (outside.length > 0) return { kind: 'other', reason: `the range also changes ${outside.join(', ')}` };
  if (!byPath.has('package.json')) return { kind: 'other', reason: 'package.json is unchanged' };

  const versions = {};
  for (const path of RELEASE_VERSION_FILES) {
    const file = byPath.get(path);
    if (!file) {
      if (path === 'package-lock.json') return { kind: 'other', reason: 'package-lock.json is unchanged' };
      continue;
    }
    if (file.before === null || file.after === null) return { kind: 'other', reason: `${path} is added or deleted` };
    const before = parseJson(file.before);
    const after = parseJson(file.after);
    if (!before.ok || !after.ok) return { kind: 'indeterminate', reason: `${path} is not valid JSON on both sides` };
    const beforeRest = withoutReleaseVersion(path, before.value);
    const afterRest = withoutReleaseVersion(path, after.value);
    if (!beforeRest || !afterRest) return { kind: 'indeterminate', reason: `${path} has no root package entry` };
    if (!sameJson(beforeRest, afterRest)) return { kind: 'other', reason: `${path} changes more than its version` };
    const beforeVersion = releaseVersionOf(path, before.value);
    const afterVersion = releaseVersionOf(path, after.value);
    if (!beforeVersion || !afterVersion) return { kind: 'indeterminate', reason: `${path} has mismatched root versions` };
    versions[path] = { before: beforeVersion, after: afterVersion };
  }

  const pkg = versions['package.json'];
  const lock = versions['package-lock.json'];
  if (pkg.before === pkg.after) return { kind: 'other', reason: 'package.json version is unchanged' };
  if (lock.before !== pkg.before || lock.after !== pkg.after) {
    return { kind: 'indeterminate', reason: 'package.json and package-lock.json disagree on the version' };
  }
  if (!isVersionIncrease(pkg.before, pkg.after)) {
    return { kind: 'indeterminate', reason: `version ${pkg.before} -> ${pkg.after} is not an increase` };
  }

  for (const path of RELEASE_STATUS_FILES) {
    const file = byPath.get(path);
    if (!file) continue;
    if (file.before === null || file.after === null) return { kind: 'other', reason: `${path} is added or deleted` };
    const releaseVersions = [pkg.before, pkg.after];
    if (withoutReleaseSections(file.before, releaseVersions) !== withoutReleaseSections(file.after, releaseVersions)) {
      return { kind: 'other', reason: `${path} changes outside the ${pkg.before} and ${pkg.after} sections` };
    }
  }
  return { kind: 'release-only', reason: `npm release ${pkg.before} -> ${pkg.after} with only its release metadata` };
}

export function shouldDeployMainPush(classification) {
  return classification.kind === 'other';
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function fileAt(root, sha, path) {
  try {
    return git(root, ['show', `${sha}:${path}`]);
  } catch {
    return null;
  }
}

/**
 * Reads the exact push range from git. Returns null with a reason when the
 * range cannot be compared, so the caller does not deploy.
 */
export function readPushRange(root, beforeSha, afterSha) {
  if (!FULL_SHA.test(beforeSha ?? '') || ZERO_SHA.test(beforeSha)) {
    return { range: null, reason: 'the push has no previous commit to compare' };
  }
  if (!FULL_SHA.test(afterSha ?? '')) return { range: null, reason: 'the pushed SHA is not a full SHA' };
  let head;
  try {
    head = git(root, ['rev-parse', 'HEAD']).trim();
  } catch {
    return { range: null, reason: 'the checkout has no HEAD' };
  }
  if (head !== afterSha) return { range: null, reason: `the checkout ${head} is not the pushed SHA` };
  try {
    git(root, ['cat-file', '-e', `${beforeSha}^{commit}`]);
    git(root, ['merge-base', '--is-ancestor', beforeSha, afterSha]);
  } catch {
    return { range: null, reason: 'the previous commit is missing or is not an ancestor of the pushed SHA' };
  }
  let names;
  try {
    names = git(root, ['diff', '--no-renames', '--name-only', '-z', beforeSha, afterSha]).split('\0').filter(Boolean);
  } catch {
    return { range: null, reason: 'git could not list the changed files' };
  }
  const files = names.map((path) => ({
    path,
    before: fileAt(root, beforeSha, path),
    after: fileAt(root, afterSha, path)
  }));
  return { range: { files }, reason: null };
}

export function decideMainPush(root, beforeSha, afterSha) {
  const { range, reason } = readPushRange(root, beforeSha, afterSha);
  if (!range) return { deploy: false, kind: 'indeterminate', reason };
  const classification = classifyPushRange(range);
  return { deploy: shouldDeployMainPush(classification), ...classification };
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    if (key !== '--before' && key !== '--after') throw new Error(`Unknown argument: ${key}`);
    args[key.slice(2)] = argv[index + 1] ?? '';
  }
  return args;
}

function main() {
  const { before = '', after = '' } = parseArgs(process.argv.slice(2));
  const decision = decideMainPush(process.cwd(), before, after);
  const summary = [
    '## Public docs deploy decision',
    '',
    `- Push range: \`${before || '(none)'}\` -> \`${after || '(none)'}\``,
    `- Classification: ${decision.kind}`,
    `- Reason: ${decision.reason}`,
    `- Deploy to Cloudflare Pages: ${decision.deploy}`
  ];
  if (!decision.deploy) {
    summary.push('- Validation still ran in full. To publish this commit, run this workflow manually on main with deploy enabled.');
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
  if (decision.kind === 'indeterminate') console.error(`::warning::Docs deploy skipped: ${decision.reason}`);
  else console.error(`Docs deploy ${decision.deploy ? 'proceeds' : 'skipped'}: ${decision.reason}`);
  process.stdout.write(decision.deploy ? 'true' : 'false');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main();
}
