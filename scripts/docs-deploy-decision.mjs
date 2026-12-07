#!/usr/bin/env node
// Decides whether a push to main deploys the public manual to Cloudflare Pages.
//
// A push whose only change is an npm release bump must not redeploy the manual:
// npm publication and Pages publication are separate decisions (Item #1843).
//
// Invariants, checked in this order. A later rule never overrides an earlier one.
// 1. Version mismatch never deploys. At both ends of the push, package.json
//    "version", package-lock.json "version" and package-lock.json
//    packages[""].version must be one valid version. Otherwise the step fails.
//    This is read from the two commits, not from the list of changed files.
// 2. A push that cannot be compared never deploys. No previous commit, a
//    previous commit that is missing or not an ancestor, or a checkout that is
//    not the pushed SHA fails the step.
// 3. An npm-only push never deploys. The push is measured only over its own
//    event range (before..after). The public site is not read for it, so an
//    older published build or a site outage cannot turn it into a deploy.
// 4. An older build never writes. Run with --order, only by a run that may
//    write Pages (an ordinary main push or a manual deploy), right before the
//    write: it writes only when the site serves this build or an ancestor of
//    it, skips when the site serves a newer commit, and fails the step when the
//    site SHA cannot be read or related.
// 5. Otherwise an ordinary push is a Pages write candidate, as before.
//
// Docs from an earlier push are not carried by a later npm-only push. The
// workflow keeps them alive by queueing write candidates instead of cancelling
// or replacing them, and scripts/docs-pages-ledger.mjs refuses a write while an
// earlier write is unconfirmed.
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
 * Reads the release version at one commit. All three version fields must agree.
 * @returns {{ version: string | null, reason: string | null }}
 */
export function releaseVersionAt(root, sha) {
  const pkgText = fileAt(root, sha, 'package.json');
  const lockText = fileAt(root, sha, 'package-lock.json');
  if (pkgText === null || lockText === null) return { version: null, reason: `package.json or package-lock.json is missing at ${sha}` };
  const pkg = parseJson(pkgText);
  const lock = parseJson(lockText);
  if (!pkg.ok || !lock.ok) return { version: null, reason: `package.json or package-lock.json is not valid JSON at ${sha}` };
  const manifest = pkg.value?.version;
  const lockVersion = lock.value?.version;
  const lockRoot = lock.value?.packages?.['']?.version;
  if (!parseVersion(manifest)) return { version: null, reason: `package.json has no valid version at ${sha}` };
  if (manifest !== lockVersion || manifest !== lockRoot) {
    return {
      version: null,
      reason: `package.json and package-lock.json disagree on the version at ${sha} (package.json ${manifest}, package-lock.json ${lockVersion}, packages[""] ${lockRoot})`
    };
  }
  return { version: manifest, reason: null };
}

/**
 * Classifies a main push from its own event range only. Never reads the site.
 * @returns {{ kind: 'release-only' | 'other' | 'indeterminate' | 'version-mismatch', reason: string }}
 */
export function classifyMainPush(root, { before, after }) {
  const checkout = checkoutIs(root, after);
  if (checkout) return { kind: 'indeterminate', reason: checkout };
  // Invariant 1 runs before the range shape is read, so no later rule can override it.
  const afterVersion = releaseVersionAt(root, after);
  if (!afterVersion.version) return { kind: 'version-mismatch', reason: afterVersion.reason };
  const event = readRange(root, before, after);
  if (!event.range) return { kind: 'indeterminate', reason: event.reason };
  const beforeVersion = releaseVersionAt(root, before);
  if (!beforeVersion.version) return { kind: 'version-mismatch', reason: beforeVersion.reason };
  return classifyPushRange(event.range);
}

/**
 * Invariant 4: an ordinary push deploys only when the site serves this commit or an ancestor.
 * @returns {{ deploy: boolean, kind: 'other' | 'superseded' | 'indeterminate', base: string | null, reason: string }}
 */
export function checkNotOlderThanPublished(root, after, publishedShortSha) {
  const published = resolvePublishedSha(root, publishedShortSha);
  if (!published.sha) return { deploy: false, kind: 'indeterminate', base: null, reason: `cannot confirm that this push is not older than the public site: ${published.reason}` };
  if (published.sha === after) {
    return { deploy: true, kind: 'other', base: published.sha, reason: 'the public site already serves this commit; redeploying it changes nothing' };
  }
  if (isAncestor(root, after, published.sha)) {
    return { deploy: false, kind: 'superseded', base: published.sha, reason: 'the public site already serves a newer commit; deploying this one would roll it back' };
  }
  if (!isAncestor(root, published.sha, after)) {
    return { deploy: false, kind: 'indeterminate', base: published.sha, reason: `the published build ${published.sha} is not an ancestor of the pushed SHA` };
  }
  return { deploy: true, kind: 'other', base: published.sha, reason: 'the public site serves an ancestor of this commit' };
}

/**
 * @param {string} root
 * @param {{ before: string, after: string, publishedShortSha?: string | null }} input
 * publishedShortSha is read only for an ordinary push (invariant 4).
 */
export function decideMainPush(root, { before, after, publishedShortSha = null }) {
  const classification = classifyMainPush(root, { before, after });
  if (classification.kind !== 'other') return { deploy: false, base: before || null, ...classification };
  const guard = checkNotOlderThanPublished(root, after, publishedShortSha);
  return { ...guard, reason: `${classification.reason}; ${guard.reason}` };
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
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === '--order') {
      args.order = true;
      continue;
    }
    if (!['--before', '--after', '--published-url'].includes(key)) throw new Error(`Unknown argument: ${key}`);
    args[key.slice(2)] = argv[index + 1] ?? '';
    index += 1;
  }
  return args;
}

function summarize(lines) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
}

// --order: run only by a run that may write Pages, just before the write. It reads
// the public site and keeps an older build from rolling the site back.
async function mainOrder({ after = '', 'published-url': publishedUrl = '' }) {
  if (!publishedUrl) throw new Error('--published-url is required');
  const publishedShortSha = await fetchPublishedShortSha(publishedUrl);
  const guard = checkNotOlderThanPublished(process.cwd(), after, publishedShortSha);
  summarize([
    '## Public docs write order',
    '',
    `- Build: \`${after || '(none)'}\``,
    `- Public site build: \`${publishedShortSha ?? '(unreadable)'}\``,
    `- Classification: ${guard.kind}`,
    `- Reason: ${guard.reason}`,
    `- Write to Cloudflare Pages: ${guard.deploy}`
  ]);
  if (guard.kind === 'indeterminate') {
    console.error(`::error::Pages write not run: ${guard.reason}`);
    process.stdout.write('false');
    process.exitCode = 3;
    return;
  }
  console.error(`Pages write ${guard.deploy ? 'proceeds' : 'skipped'}: ${guard.reason}`);
  process.stdout.write(guard.deploy ? 'true' : 'false');
}

// Default: classify a main push from its own event range. Never reads the site.
function mainClassify({ before = '', after = '' }) {
  const classification = classifyMainPush(process.cwd(), { before, after });
  const candidate = classification.kind === 'other';
  summarize([
    '## Public docs deploy decision',
    '',
    `- Push range: \`${before || '(none)'}\` -> \`${after || '(none)'}\``,
    `- Classification: ${classification.kind}`,
    `- Reason: ${classification.reason}`,
    `- Pages write candidate: ${candidate}`,
    ...(candidate ? [] : ['- Validation still ran in full. To publish the manual from main, run this workflow manually on main with deploy enabled.'])
  ]);
  if (classification.kind === 'indeterminate' || classification.kind === 'version-mismatch') {
    console.error(`::error::Docs deploy not run (${classification.kind}): ${classification.reason}`);
    process.stdout.write('false');
    process.exitCode = 3;
    return;
  }
  console.error(`Docs deploy ${candidate ? 'is a candidate' : 'skipped'}: ${classification.reason}`);
  process.stdout.write(candidate ? 'true' : 'false');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.order) await mainOrder(args);
  else mainClassify(args);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
