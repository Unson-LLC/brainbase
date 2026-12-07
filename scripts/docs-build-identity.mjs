#!/usr/bin/env node
// Pins the one identity of a docs build (Item #1843): the 40-character SHA that
// the checkout really holds, and the branch it was taken from. The build footer,
// the built-site check, the public readback, and the next run's order check all
// use this value. The event SHA and ref stay in the summary for audit only.
//
// - push: the checkout must be the event SHA.
// - workflow_dispatch: the checkout is main at run time, and must equal origin/main.
// - pull_request: the checkout is the merge ref the event names.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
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
  throw new Error('Usage: docs-build-identity.mjs pin | check-dist --dist DIR --sha SHA --branch BRANCH');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main();
}
