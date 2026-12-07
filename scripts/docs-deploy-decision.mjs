#!/usr/bin/env node
// Decides whether a push to main deploys the public manual to Cloudflare Pages.
//
// A push whose only change is an npm release bump must not redeploy the manual:
// npm publication and Pages publication are separate decisions (Item #1843).
// Every other push keeps the previous rule, which deploys a main push.
//
// Invariants:
// - A push whose own range (event before..after) changes anything beyond the
//   release shape deploys, as before, without any other input.
// - A push that would skip the deploy is measured again from the commit the
//   public site serves, not from the event's previous commit. A run that the
//   concurrency group cancelled or replaced never deployed, so its docs are
//   still in that wider range and this push deploys them.
// - When that comparison cannot be made exactly (the site SHA cannot be read or
//   resolved, it is not an ancestor, the checkout is not the pushed SHA, JSON is
//   unreadable, or the version does not increase), nothing deploys and the step
//   fails, so a person sees it and can run the manual deploy.
// - This script only reads git and the public site. It never decides pull
//   requests, develop pushes, or workflow_dispatch runs; the workflow keeps those
//   rules in shell.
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

function isAncestor(root, ancestor, descendant) {
  try {
    git(root, ['merge-base', '--is-ancestor', ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
}

function checkoutIs(root, afterSha) {
  if (!FULL_SHA.test(afterSha ?? '')) return 'the pushed SHA is not a full SHA';
  let head;
  try {
    head = git(root, ['rev-parse', 'HEAD']).trim();
  } catch {
    return 'the checkout has no HEAD';
  }
  return head === afterSha ? null : `the checkout ${head} is not the pushed SHA`;
}

/**
 * Reads the exact range base..after from git. Returns null with a reason when
 * the range cannot be compared.
 */
export function readRange(root, baseSha, afterSha) {
  if (!FULL_SHA.test(baseSha ?? '') || ZERO_SHA.test(baseSha)) {
    return { range: null, reason: 'there is no previous commit to compare' };
  }
  try {
    git(root, ['cat-file', '-e', `${baseSha}^{commit}`]);
  } catch {
    return { range: null, reason: `${baseSha} is not a commit in this checkout` };
  }
  if (!isAncestor(root, baseSha, afterSha)) {
    return { range: null, reason: `${baseSha} is not an ancestor of the pushed SHA` };
  }
  let names;
  try {
    names = git(root, ['diff', '--no-renames', '--name-only', '-z', baseSha, afterSha]).split('\0').filter(Boolean);
  } catch {
    return { range: null, reason: 'git could not list the changed files' };
  }
  const files = names.map((path) => ({
    path,
    before: fileAt(root, baseSha, path),
    after: fileAt(root, afterSha, path)
  }));
  return { range: { files }, reason: null };
}

/** Resolves the 12-character build SHA that the public site prints. */
export function resolvePublishedSha(root, shortSha) {
  if (!/^[0-9a-f]{12}$/u.test(shortSha ?? '')) return { sha: null, reason: 'the public site shows no build SHA' };
  let full;
  try {
    full = git(root, ['rev-parse', '--verify', '--quiet', `${shortSha}^{commit}`]).trim();
  } catch {
    return { sha: null, reason: `the published build ${shortSha} is missing or ambiguous in this checkout` };
  }
  return FULL_SHA.test(full) ? { sha: full, reason: null } : { sha: null, reason: `the published build ${shortSha} did not resolve` };
}

export function publishedShortShaFromHtml(html) {
  const match = /Build ([0-9a-f]{12}) · /u.exec(html ?? '');
  return match ? match[1] : null;
}

/**
 * @param {string} root
 * @param {{ before: string, after: string, publishedShortSha: string | null }} input
 */
export function decideMainPush(root, { before, after, publishedShortSha }) {
  const checkout = checkoutIs(root, after);
  if (checkout) return { deploy: false, kind: 'indeterminate', base: null, reason: checkout };

  const event = readRange(root, before, after);
  if (event.range) {
    const eventClass = classifyPushRange(event.range);
    if (eventClass.kind === 'other') return { deploy: true, base: before, ...eventClass };
  }

  const published = resolvePublishedSha(root, publishedShortSha);
  if (!published.sha) return { deploy: false, kind: 'indeterminate', base: null, reason: published.reason };
  if (published.sha !== after && isAncestor(root, after, published.sha)) {
    return { deploy: false, kind: 'superseded', base: published.sha, reason: 'the public site already serves a newer commit' };
  }
  if (published.sha === after) {
    return { deploy: true, kind: 'other', base: published.sha, reason: 'the public site already serves this commit; redeploying it changes nothing' };
  }
  const fromPublished = readRange(root, published.sha, after);
  if (!fromPublished.range) return { deploy: false, kind: 'indeterminate', base: published.sha, reason: fromPublished.reason };
  const classification = classifyPushRange(fromPublished.range);
  return { deploy: shouldDeployMainPush(classification), base: published.sha, ...classification };
}

export async function fetchPublishedShortSha(url, { attempts = 3, delayMs = 2000, timeoutMs = 10000 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(timeoutMs) });
      if (response.ok) {
        const short = publishedShortShaFromHtml(await response.text());
        if (short) return short;
      }
    } catch {
      // Try again below; the caller treats a final miss as "cannot compare".
    }
    if (attempt < attempts) await new Promise((done) => setTimeout(done, delayMs));
  }
  return null;
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    if (!['--before', '--after', '--published-url'].includes(key)) throw new Error(`Unknown argument: ${key}`);
    args[key.slice(2)] = argv[index + 1] ?? '';
  }
  return args;
}

async function main() {
  const { before = '', after = '', 'published-url': publishedUrl = '' } = parseArgs(process.argv.slice(2));
  if (!publishedUrl) throw new Error('--published-url is required');
  const root = process.cwd();
  // Read the site only when the push's own range would not deploy.
  const event = readRange(root, before, after);
  const needsSite = !(event.range && classifyPushRange(event.range).kind === 'other');
  const publishedShortSha = needsSite ? await fetchPublishedShortSha(publishedUrl) : null;
  const decision = decideMainPush(root, { before, after, publishedShortSha });
  const summary = [
    '## Public docs deploy decision',
    '',
    `- Push range: \`${before || '(none)'}\` -> \`${after || '(none)'}\``,
    `- Compared from: \`${decision.base ?? '(none)'}\``,
    `- Classification: ${decision.kind}`,
    `- Reason: ${decision.reason}`,
    `- Deploy to Cloudflare Pages: ${decision.deploy}`
  ];
  if (!decision.deploy) {
    summary.push('- Validation still ran in full. To publish this commit, run this workflow manually on main with deploy enabled.');
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
  if (decision.kind === 'indeterminate') {
    console.error(`::error::Docs deploy not run because the push cannot be compared: ${decision.reason}`);
    process.stdout.write('false');
    process.exitCode = 3;
    return;
  }
  console.error(`Docs deploy ${decision.deploy ? 'proceeds' : 'skipped'}: ${decision.reason}`);
  process.stdout.write(decision.deploy ? 'true' : 'false');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
