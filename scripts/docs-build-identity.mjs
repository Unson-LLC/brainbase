#!/usr/bin/env node
// Pins the one identity of a docs build (Item #1843): the 40-character SHA that
// the checkout really holds, and the branch it was taken from. The build footer,
// the built-site check, the public readback, and the next run's order check all
// use this value. The event SHA and ref stay in the summary for audit only.
//
// - push: the checkout must be the event SHA.
// - workflow_dispatch: the checkout is main at run time, and must equal origin/main.
// - pull_request: the checkout is the merge ref the event names.
//
// The validation job packs the built site with this identity, and the deploy
// job checks the pack before it writes: same run, same attempt, same
// repository, same SHA and branch, the digest the validation job reported, and
// the build marker inside the site.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FULL_SHA = /^[0-9a-f]{40}$/u;

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/**
 * @param {string} root
 * @param {{ eventName: string, eventSha: string, eventRef: string, refName: string }} event
 * @returns {{ sha: string, branch: string }}
 */
export function pinIdentity(root, { eventName, eventSha, eventRef, refName }) {
  const sha = git(root, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (!FULL_SHA.test(sha)) throw new Error(`the checkout SHA ${sha} is not a full SHA`);
  if (eventName === 'push') {
    if (sha !== eventSha) throw new Error(`the checkout ${sha} is not the pushed SHA ${eventSha}`);
    if (!/^refs\/heads\/[A-Za-z0-9._/-]+$/u.test(eventRef)) throw new Error(`the push ref ${eventRef} is not a branch`);
    return { sha, branch: eventRef.slice('refs/heads/'.length) };
  }
  if (eventName === 'workflow_dispatch') {
    const main = git(root, ['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}']);
    if (sha !== main) throw new Error(`the checkout ${sha} is not main at run time (${main})`);
    return { sha, branch: 'main' };
  }
  if (eventName === 'pull_request') {
    if (!refName) throw new Error('the pull request run has no ref name');
    return { sha, branch: refName };
  }
  throw new Error(`unsupported event ${eventName}`);
}

/** The footer VitePress writes from CF_PAGES_COMMIT_SHA and CF_PAGES_BRANCH. */
export function buildMarker({ sha, branch }) {
  return `Build ${sha.slice(0, 12)} · ${branch} · `;
}

export function checkDist(dist, identity) {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const markers = [...html.matchAll(/Build ([0-9a-z]{5,12}) · ([^ <]+) · /gu)].map((match) => `${match[1]}|${match[2]}`);
  const expected = `${identity.sha.slice(0, 12)}|${identity.branch}`;
  if (markers.length === 0 || markers.some((marker) => marker !== expected)) {
    throw new Error(`the built site shows ${[...new Set(markers)].join(', ') || 'no build marker'}, not ${expected}`);
  }
}

function digestOf(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** Packs dist into out/site.tar and out/identity.json. Returns the tar digest. */
export function packSite(dist, out, identity, run) {
  checkDist(dist, identity);
  mkdirSync(out, { recursive: true });
  const tar = join(out, 'site.tar');
  execFileSync('tar', ['--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '-cf', tar, '-C', dist, '.']);
  const digest = digestOf(tar);
  writeFileSync(join(out, 'identity.json'), `${JSON.stringify({ ...identity, ...run, digest }, null, 2)}\n`);
  return digest;
}

/**
 * Checks a downloaded pack against what the validation job reported, then
 * unpacks it into dist. Throws on any difference.
 */
export function verifySite(pack, dist, expected) {
  const identity = JSON.parse(readFileSync(join(pack, 'identity.json'), 'utf8'));
  for (const key of ['repository', 'runId', 'runAttempt', 'sha', 'branch', 'digest']) {
    if (String(identity[key] ?? '') !== String(expected[key] ?? '') || !expected[key]) {
      throw new Error(`the site pack ${key} is ${identity[key] ?? '(none)'}, not ${expected[key] || '(none)'}`);
    }
  }
  const digest = digestOf(join(pack, 'site.tar'));
  if (digest !== expected.digest) throw new Error(`the site pack digest is ${digest}, not ${expected.digest}`);
  if (existsSync(dist) && readdirSync(dist).length > 0) throw new Error(`${dist} is not empty; the site is unpacked only into an empty directory`);
  mkdirSync(dist, { recursive: true });
  execFileSync('tar', ['-xf', join(pack, 'site.tar'), '-C', dist]);
  checkDist(dist, { sha: expected.sha, branch: expected.branch });
}

function runOf(env) {
  return { repository: env.GITHUB_REPOSITORY ?? '', runId: env.GITHUB_RUN_ID ?? '', runAttempt: env.GITHUB_RUN_ATTEMPT ?? '' };
}

function arg(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] ?? '' : '';
}

function main() {
  const [command, ...argv] = process.argv.slice(2);
  if (command === 'pin') {
    const event = {
      eventName: process.env.EVENT_NAME ?? '',
      eventSha: process.env.EVENT_SHA ?? '',
      eventRef: process.env.EVENT_REF ?? '',
      refName: process.env.EVENT_REF_NAME ?? ''
    };
    const identity = pinIdentity(process.cwd(), event);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sha=${identity.sha}\nbranch=${identity.branch}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Docs build identity\n\n- Build: \`${identity.sha}\` from \`${identity.branch}\`\n- Event (audit only): ${event.eventName} \`${event.eventSha}\` on \`${event.eventRef}\`\n`);
    }
    process.stdout.write(`${identity.sha} ${identity.branch}\n`);
    return;
  }
  if (command === 'check-dist') {
    checkDist(resolve(arg(argv, '--dist')), { sha: arg(argv, '--sha'), branch: arg(argv, '--branch') });
    process.stdout.write('the built site shows the pinned build identity\n');
    return;
  }
  if (command === 'pack-site') {
    const identity = { sha: arg(argv, '--sha'), branch: arg(argv, '--branch') };
    const digest = packSite(resolve(arg(argv, '--dist')), resolve(arg(argv, '--out')), identity, runOf(process.env));
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `digest=${digest}\n`);
    process.stdout.write(`${digest}\n`);
    return;
  }
  if (command === 'verify-site') {
    const expected = { ...runOf(process.env), sha: arg(argv, '--sha'), branch: arg(argv, '--branch'), digest: arg(argv, '--digest') };
    verifySite(resolve(arg(argv, '--pack')), resolve(arg(argv, '--dist')), expected);
    process.stdout.write(`the site pack is from run ${expected.runId} attempt ${expected.runAttempt} at ${expected.sha}\n`);
    return;
  }
  throw new Error('Usage: docs-build-identity.mjs pin | check-dist --dist DIR --sha SHA --branch BRANCH | pack-site --dist DIR --out DIR --sha SHA --branch BRANCH | verify-site --pack DIR --dist DIR --sha SHA --branch BRANCH --digest HEX');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main();
}
