#!/usr/bin/env node
// Decides whether a push to main writes Cloudflare Pages (Item #1843).
//
// The docs workflow validates every push. Only the Pages write is decided here,
// before the run reaches the production Pages queue.
//
// 1. classify (a push to main, from the pushed range alone):
//    - npm-only: only package.json and package-lock.json change, and the only
//      change is the version in package.json `version`, the lock `version` and
//      the lock `packages[""].version`. All three agree before and after, and
//      the version goes up. Pages is not written.
//    - write: any other change, including docs inside a release section,
//      dependencies, description, other manifest fields, and mixed pushes.
//      This is the same as before this change.
//    - stopped: the range or a manifest cannot be read exactly (no previous
//      commit, a rewritten history, a checkout that is not the pushed SHA,
//      invalid JSON, versions that disagree or go down). The automatic write
//      stops and the run prints the manual route for normal docs.
// 2. newer (the deploy job, right before it writes): the queue runs writes in
//    the order they entered it, not the push order. A candidate writes only
//    when no first-parent commit on main after it changes a file that starts a
//    Pages run (the push paths below), other than the three version fields.
//    Each commit is checked on its own, so a change and its revert still stop
//    an older build. A commit that touches a Pages path is classified on its
//    full diff, the same way the classify job reads a push. Commits are not
//    pushes: when one push to main holds several first-parent commits, git
//    alone cannot recover the push boundary, so an npm-only commit and a
//    source-only commit pushed together are read as two commits here while
//    the classify job read them as one write push. Changes outside those
//    paths start no Pages run and do not stop it. When main does hold a later
//    Pages change, this build is not written and the step fails visibly: the
//    later run may have written, failed, or never started, so it points to the
//    approved manual route instead of assuming. A later commit is never
//    written in this build's place.
// 3. published (the deploy job, after newer): the build must be the commit the
//    public site shows now, or a descendant of it. An older or diverged build
//    is not written.
// Manual runs deploy only from main; a manual deploy from another ref stops in
// the classify job. Every SHA here is the commit the validation job checked
// out, never the event SHA, which a re-run or a manual run does not build.
import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// The same SemVer reading and order that the npm release uses.
import { compareSemver, parseSemver } from './npm-release.mjs';

const FULL_SHA = /^[0-9a-f]{40}$/u;
const ZERO_SHA = /^0{40}$/u;
export const MANIFEST_FILES = ['package.json', 'package-lock.json'];
// The push paths of .github/workflows/docs-cloudflare-pages.yml (a test keeps them equal).
export const PAGES_PUSH_PATHS = [
  'docs/manual/**',
  'docs/.vitepress/**',
  'docs/publication/public-message.json',
  'docs/publication/organization-teaser.json',
  'package.json',
  'package-lock.json',
  '.github/workflows/docs-cloudflare-pages.yml'
];

export function startsPagesRun(path) {
  return PAGES_PUSH_PATHS.some((pattern) => (pattern.endsWith('/**') ? path.startsWith(pattern.slice(0, -2)) : path === pattern));
}
export const MANUAL_ROUTE =
  'After review, publish normal docs with: gh workflow run docs-cloudflare-pages.yml --ref main -f deploy=true (it builds main as it is at run time).';

/**
 * Reads the three version fields and the rest of both manifests.
 * Throws when a manifest is missing, is not JSON, or its versions disagree.
 */
export function readManifests(packageText, lockText) {
  if (packageText === null || lockText === null) throw new Error('package.json or package-lock.json is missing');
  let pkg;
  let lock;
  try {
    pkg = JSON.parse(packageText);
    lock = JSON.parse(lockText);
  } catch (error) {
    throw new Error(`a manifest is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const root = lock?.packages?.[''];
  const versions = [pkg?.version, lock?.version, root?.version];
  for (const version of versions) {
    if (typeof version !== 'string') throw new Error('package.json version, package-lock.json version and packages[""].version must all be strings');
    parseSemver(version);
  }
  if (new Set(versions).size !== 1) {
    throw new Error(`the manifest versions disagree: package.json ${versions[0]}, lock ${versions[1]}, packages[""] ${versions[2]}`);
  }
  const restPkg = { ...pkg };
  delete restPkg.version;
  const restLock = { ...lock, packages: { ...lock.packages, '': { ...root } } };
  delete restLock.version;
  delete restLock.packages[''].version;
  return { version: versions[0], rest: JSON.stringify([restPkg, restLock]) };
}

/**
 * @param {{ files: Array<{ path: string, before: string | null, after: string | null }>,
 *           manifests: { before: [string | null, string | null], after: [string | null, string | null] } }} range
 * @returns {{ pages: 'write' | 'npm-only' | 'stopped', reason: string }}
 */
export function classifyRange({ files, manifests }) {
  let before;
  let after;
  try {
    before = readManifests(...manifests.before);
    after = readManifests(...manifests.after);
  } catch (error) {
    return { pages: 'stopped', reason: error instanceof Error ? error.message : String(error) };
  }
  const others = files.filter((file) => !MANIFEST_FILES.includes(file.path)).map((file) => file.path);
  if (others.length > 0) return { pages: 'write', reason: `the push changes ${others.join(', ')}` };
  if (files.length === 0) return { pages: 'write', reason: 'the push changes no file' };
  if (before.rest !== after.rest) return { pages: 'write', reason: 'the manifests change more than the three version fields' };
  if (before.version === after.version) return { pages: 'write', reason: 'the manifests change only in formatting' };
  if (compareSemver(after.version, before.version) <= 0) return { pages: 'stopped', reason: `the version goes from ${before.version} to ${after.version}, not up` };
  return { pages: 'npm-only', reason: `npm release ${before.version} -> ${after.version}: only the three version fields change` };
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

/** Reads base..after from git, or returns the reason it cannot be read exactly. */
export function readRange(root, baseSha, afterSha) {
  if (!FULL_SHA.test(baseSha ?? '') || ZERO_SHA.test(baseSha)) return { range: null, reason: 'there is no previous commit to compare' };
  if (!FULL_SHA.test(afterSha ?? '')) return { range: null, reason: 'the pushed SHA is not a full SHA' };
  for (const sha of [baseSha, afterSha]) {
    try {
      git(root, ['cat-file', '-e', `${sha}^{commit}`]);
    } catch {
      return { range: null, reason: `${sha} is not a commit in this checkout` };
    }
  }
  if (!isAncestor(root, baseSha, afterSha)) return { range: null, reason: `${baseSha} is not an ancestor of ${afterSha}` };
  let names;
  try {
    names = git(root, ['diff', '--no-renames', '--name-only', '-z', baseSha, afterSha]).split('\0').filter(Boolean);
  } catch {
    return { range: null, reason: 'git could not list the changed files' };
  }
  const files = names.map((path) => ({ path, before: fileAt(root, baseSha, path), after: fileAt(root, afterSha, path) }));
  const manifests = {
    before: MANIFEST_FILES.map((path) => fileAt(root, baseSha, path)),
    after: MANIFEST_FILES.map((path) => fileAt(root, afterSha, path))
  };
  return { range: { files, manifests }, reason: null };
}

function head(root) {
  try {
    return git(root, ['rev-parse', 'HEAD']).trim();
  } catch {
    return null;
  }
}

/** Classifies a push to main. The checkout must be the pushed SHA. */
export function classifyPush(root, { before, after }) {
  const checkout = head(root);
  if (checkout !== after) return { pages: 'stopped', reason: `the checkout ${checkout ?? '(none)'} is not the pushed SHA ${after}` };
  const { range, reason } = readRange(root, before, after);
  if (!range) return { pages: 'stopped', reason };
  return classifyRange(range);
}

/**
 * Decides, right before the write, whether this build is still the newest
 * Pages content on main.
 * @returns {{ write: true | null, reason: string }} null stops the write
 */
export function newerCandidate(root, { build, main }) {
  if (!FULL_SHA.test(build ?? '')) return { write: null, reason: 'the build SHA is not a full SHA' };
  let tip;
  try {
    tip = git(root, ['rev-parse', '--verify', `${main}^{commit}`]).trim();
  } catch {
    return { write: null, reason: `${main} cannot be read` };
  }
  if (tip === build) return { write: true, reason: `the build ${build} is main` };
  const { range, reason } = readRange(root, build, tip);
  if (!range) return { write: null, reason: `main ${tip} cannot be compared with the build: ${reason}` };
  // Each first-parent commit is checked on its own, so a change and its revert
  // still count as a later Pages change even when the net diff is empty.
  let commits;
  try {
    commits = git(root, ['rev-list', '--first-parent', '--reverse', `${build}..${tip}`]).split('\n').filter(Boolean);
  } catch {
    return { write: null, reason: `the commits from ${build} to ${tip} cannot be listed` };
  }
  // The range is closed only when the first tracked commit's first parent is
  // exactly the build; otherwise some commits between them are not checked.
  let firstParent = null;
  try {
    firstParent = commits.length ? git(root, ['rev-parse', '--verify', `${commits[0]}^1`]).trim() : null;
  } catch {
    firstParent = null;
  }
  if (firstParent !== build) {
    return { write: null, reason: `the build ${build} is not the first parent of the first commit after it on main ${tip}` };
  }
  for (const commit of commits) {
    const parent = git(root, ['rev-parse', `${commit}^1`]).trim();
    const step = readRange(root, parent, commit);
    if (!step.range) return { write: null, reason: `commit ${commit} cannot be read: ${step.reason}` };
    // A commit with no Pages path starts no Pages run. A commit with one is
    // classified on its full diff, exactly as the classify job does.
    if (!step.range.files.some((file) => startsPagesRun(file.path))) continue;
    const later = classifyRange(step.range);
    if (later.pages === 'npm-only') continue;
    return {
      write: null,
      reason: `commit ${commit} on main after the build holds a later Pages change (${later.reason}); this older build is not written. Check that the later run wrote and read back Pages`
    };
  }
  return { write: true, reason: `main ${tip} adds no Pages change after the build other than npm releases` };
}

// The footer VitePress writes from CF_PAGES_COMMIT_SHA and CF_PAGES_BRANCH
// (scripts/docs-build-identity.mjs buildMarker).
const BUILD_MARKER = /Build ([0-9a-z]{5,12}) · ([^ <]+) · /gu;

/**
 * Decides, right before the write, whether the build may replace the build the
 * public site shows now. The build is the commit the validation job checked
 * out (never the event SHA). It writes only when it is the published commit or
 * a descendant of it, so a re-run of an old event, or a build of a branch that
 * diverged from main, never replaces a newer published build.
 * @param {string} root
 * @param {{ build: string, html: string | null }} input
 * @returns {{ write: true | null, reason: string }} null stops the write
 */
export function publishedOrder(root, { build, html }) {
  if (!FULL_SHA.test(build ?? '')) return { write: null, reason: 'the build SHA is not a full SHA' };
  if (typeof html !== 'string') return { write: null, reason: 'the public site cannot be read, so the published build is unknown' };
  const markers = [...new Set([...html.matchAll(BUILD_MARKER)].map((match) => `${match[1]}|${match[2]}`))];
  if (markers.length !== 1) {
    return { write: null, reason: `the public site shows ${markers.length === 0 ? 'no build marker' : `several build markers (${markers.join(', ')})`}, so the published build is unknown` };
  }
  const [short, branch] = markers[0].split('|');
  if (branch !== 'main') return { write: null, reason: `the public site shows a build of ${branch}, not main` };
  let published;
  try {
    published = git(root, ['rev-parse', '--verify', '--quiet', `${short}^{commit}`]).trim();
  } catch {
    return { write: null, reason: `the published build ${short} is not a single commit in this checkout` };
  }
  if (published === build) return { write: true, reason: `the build ${build} is the published build` };
  if (isAncestor(root, published, build)) return { write: true, reason: `the build ${build} descends from the published build ${published}` };
  if (isAncestor(root, build, published)) {
    return { write: null, reason: `the build ${build} is older than the published build ${published}; it would roll the site back` };
  }
  return { write: null, reason: `the build ${build} does not descend from the published build ${published}` };
}

async function fetchSite(url) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { 'cache-control': 'no-cache' }, redirect: 'follow' });
      if (response.ok) return await response.text();
      console.error(`reading ${url}: HTTP ${response.status} (attempt ${attempt})`);
    } catch (error) {
      console.error(`reading ${url}: ${error instanceof Error ? error.message : String(error)} (attempt ${attempt})`);
    }
    await new Promise((done) => setTimeout(done, 2000 * attempt));
  }
  return null;
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (!name.startsWith('--')) throw new Error(`unexpected argument ${name}`);
    args[name.slice(2)] = argv[index + 1] ?? '';
    index += 1;
  }
  return args;
}

function output(lines) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
}

function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const root = process.cwd();
  if (command === 'classify') {
    const decision = classifyPush(root, { before: args.before, after: args.after });
    output([`pages=${decision.pages}`, `reason=${decision.reason.replace(/\n/gu, ' ')}`]);
    summary(`## Pages write decision\n\n- Decision: ${decision.pages}\n- Reason: ${decision.reason}\n`);
    if (decision.pages === 'stopped') {
      console.error(`::warning::Automatic Pages write stopped: ${decision.reason}. ${MANUAL_ROUTE}`);
    } else {
      console.error(`Pages write decision: ${decision.pages} (${decision.reason})`);
    }
    process.stdout.write(`${decision.pages}\n`);
    return;
  }
  if (command === 'newer') {
    const decision = newerCandidate(root, { build: args.build, main: args.main || 'refs/remotes/origin/main' });
    summary(`## Newest write candidate\n\n- Write this build: ${decision.write}\n- Reason: ${decision.reason}\n`);
    if (decision.write === null) {
      output(['write=false']);
      console.error(`::error::Pages write stopped: ${decision.reason}. ${MANUAL_ROUTE}`);
      process.exitCode = 3;
      return;
    }
    output(['write=true']);
    console.error(`Pages write proceeds: ${decision.reason}`);
    process.stdout.write('true\n');
    return;
  }
  if (command === 'published') {
    const url = args.url || 'https://brainbase.pages.dev/';
    const html = await fetchSite(url);
    const decision = publishedOrder(root, { build: args.build, html });
    summary(`## Published build order\n\n- Write this build: ${decision.write}\n- Reason: ${decision.reason}\n`);
    if (decision.write === null) {
      output(['write=false']);
      console.error(`::error::Pages write stopped: ${decision.reason}. ${MANUAL_ROUTE}`);
      process.exitCode = 3;
      return;
    }
    output(['write=true']);
    console.error(`Pages write proceeds: ${decision.reason}`);
    process.stdout.write('true\n');
    return;
  }
  throw new Error('Usage: docs-deploy-decision.mjs classify --before SHA --after SHA | newer --build SHA [--main REF] | published --build SHA [--url URL]');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
