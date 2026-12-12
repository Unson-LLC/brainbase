#!/usr/bin/env node
// Decide whether the runner may take the full package suite from GitHub Actions
// instead of running it again (verification/SKILL.md step 3).
//
// Usage: node verification/ci-full-suite.mjs --repository <owner/repo> --pr <number> --head <sha>
//
// Prints one line and exits:
//   0  PASS: CI <job URL> head=<sha> conclusion=success
//   1  FAIL: CI <job URL> head=<sha> conclusion=failure
//   3  N/A: <reason>; run the full suite on this host
//
// Only the same head, the same workflow file, the same repository and the same job
// count. Anything else, including a pending run past the wait limit, is N/A so the
// runner falls back to the full suite.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const WORKFLOW_PATH = '.github/workflows/test.yml';
export const JOB_NAME = 'build-and-test (22, complete)';
export const REQUIRED_STEPS = [
  'Build and run complete package suite on Node 22',
  'Run exact-commit consumer smoke test on Node 22',
];
// The head's workflow must still run the full suite and the consumer smoke in that job.
export const WORKFLOW_FINGERPRINTS = [
  `- name: ${REQUIRED_STEPS[0]}`,
  'npm test -- --exclude tests/git-commit-consumer-smoke.integration.test.ts',
  `- name: ${REQUIRED_STEPS[1]}`,
  'run: npx vitest run tests/git-commit-consumer-smoke.integration.test.ts',
];
export const MAX_WAIT_MS = 20 * 60 * 1000;
export const MIN_INTERVAL_MS = 30 * 1000;

const SHA = /^[0-9a-f]{40}$/;

export function workflowRunsFullSuite(text) {
  if (typeof text !== 'string') return false;
  if (!WORKFLOW_FINGERPRINTS.every((line) => text.includes(line))) return false;
  // The complete-suite step must not be allowed to fail quietly.
  const start = text.indexOf(WORKFLOW_FINGERPRINTS[0]);
  const end = text.indexOf('- name:', start + WORKFLOW_FINGERPRINTS[0].length);
  const step = text.slice(start, end === -1 ? undefined : end);
  return !/continue-on-error|\|\||;\s*true|exit 0/.test(step);
}

// Pure decision over what GitHub returned. Returns one of
// { state: 'pass' | 'fail', url, conclusion } | { state: 'pending', reason } | { state: 'fallback', reason }.
export function decide({ repository, head, runs, jobsByRun }) {
  const matching = (runs || []).filter((run) =>
    run.head_sha === head &&
    run.path === WORKFLOW_PATH &&
    run.event === 'pull_request' &&
    run.repository?.full_name === repository &&
    run.head_repository?.full_name === repository);
  if (matching.length === 0) return { state: 'fallback', reason: 'no test.yml run for this head' };
  const run = [...matching].sort((a, b) =>
    (b.run_number - a.run_number) || (b.run_attempt - a.run_attempt) || (b.id - a.id))[0];
  const jobs = (jobsByRun?.[run.id] || []).filter((job) =>
    job.name === JOB_NAME && job.head_sha === head && job.run_id === run.id);
  if (jobs.length === 0) {
    if (run.status === 'completed') return { state: 'fallback', reason: `run ${run.id} has no ${JOB_NAME} job` };
    return { state: 'pending', reason: `run ${run.id} ${run.status}` };
  }
  const job = [...jobs].sort((a, b) => (b.run_attempt - a.run_attempt) || (b.id - a.id))[0];
  if (job.status !== 'completed') return { state: 'pending', reason: `job ${job.id} ${job.status}` };
  if (job.conclusion === 'failure') return { state: 'fail', url: job.html_url, conclusion: 'failure' };
  if (job.conclusion !== 'success') {
    return { state: 'fallback', reason: `job ${job.id} conclusion=${job.conclusion}` };
  }
  const steps = new Map((job.steps || []).map((step) => [step.name, step]));
  for (const name of REQUIRED_STEPS) {
    const step = steps.get(name);
    if (step?.conclusion === 'failure') return { state: 'fail', url: job.html_url, conclusion: 'failure' };
    if (step?.status !== 'completed' || step.conclusion !== 'success') {
      return { state: 'fallback', reason: `step "${name}" ${step ? step.conclusion : 'missing'}` };
    }
  }
  if (typeof job.html_url !== 'string' || !job.html_url.startsWith(`https://github.com/${repository}/actions/runs/${run.id}/job/`)) {
    return { state: 'fallback', reason: `job ${job.id} URL is not a ${repository} Actions job` };
  }
  return { state: 'pass', url: job.html_url, conclusion: 'success' };
}

// Polls GitHub until the job settles or the wait limit passes. All I/O is injected.
export async function resolveCi({
  repository, pr, head, readPull, readRuns, readJobs, readWorkflow,
  sleep, now = Date.now, maxWaitMs = MAX_WAIT_MS, intervalMs = MIN_INTERVAL_MS,
}) {
  const interval = Math.max(intervalMs, MIN_INTERVAL_MS);
  const wait = Math.min(maxWaitMs, MAX_WAIT_MS);
  try {
    const pull = await readPull();
    if (pull?.head?.sha !== head) return { state: 'fallback', reason: 'PR head is not the tested head' };
    if (pull?.head?.repo?.full_name !== repository) return { state: 'fallback', reason: 'PR head is not in this repository' };
    if (!workflowRunsFullSuite(await readWorkflow())) {
      return { state: 'fallback', reason: `${WORKFLOW_PATH} at this head does not run the full suite as expected` };
    }
    const files = pull.changed_files_list || [];
    if (files.includes(WORKFLOW_PATH)) return { state: 'fallback', reason: `PR #${pr} changes ${WORKFLOW_PATH}` };
  } catch (error) {
    return { state: 'fallback', reason: `cannot read PR or workflow: ${error.message}` };
  }
  const deadline = now() + wait;
  for (;;) {
    let decision;
    try {
      const runs = await readRuns();
      const jobsByRun = {};
      for (const run of runs) {
        if (run.head_sha === head && run.path === WORKFLOW_PATH) jobsByRun[run.id] = await readJobs(run.id);
      }
      decision = decide({ repository, head, runs, jobsByRun });
    } catch (error) {
      return { state: 'fallback', reason: `cannot read CI: ${error.message}` };
    }
    if (decision.state !== 'pending') return decision;
    if (now() + interval > deadline) {
      return { state: 'fallback', reason: `CI still pending after ${Math.round(wait / 60000)} minutes (${decision.reason})` };
    }
    await sleep(interval);
  }
}

export function formatDecision(decision, head) {
  if (decision.state === 'pass') return `PASS: CI ${decision.url} head=${head} conclusion=success`;
  if (decision.state === 'fail') return `FAIL: CI ${decision.url} head=${head} conclusion=${decision.conclusion}`;
  return `N/A: ${decision.reason}; run the full suite on this host`;
}

export function exitCode(decision) {
  return decision.state === 'pass' ? 0 : decision.state === 'fail' ? 1 : 3;
}

function ghJson(path) {
  const out = execFileSync('gh', ['api', '-H', 'Accept: application/vnd.github+json', path], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000,
  });
  return JSON.parse(out);
}

function ghPaged(path, key) {
  const rows = [];
  for (let page = 1; page <= 30; page += 1) {
    const body = ghJson(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    const items = key ? body[key] : body;
    rows.push(...items);
    if (items.length < 100) return rows;
  }
  throw new Error(`too many pages for ${path}`);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!['--repository', '--pr', '--head'].includes(key) || value === undefined) {
      throw new Error(`unexpected argument ${key}`);
    }
    args[key.slice(2)] = value;
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(args.repository || '')) throw new Error('--repository owner/repo is required');
  if (!/^[1-9][0-9]*$/.test(args.pr || '')) throw new Error('--pr <number> is required');
  if (!SHA.test(args.head || '')) throw new Error('--head <40-hex sha> is required');
  return args;
}

async function main() {
  let decision;
  let head = '';
  try {
    const { repository, pr, head: tested } = parseArgs(process.argv.slice(2));
    head = tested;
    if (process.env.BRAINBASE_VERIFY_CI === 'runner') {
      decision = { state: 'fallback', reason: 'BRAINBASE_VERIFY_CI=runner' };
    } else {
      decision = await resolveCi({
        repository, pr, head,
        readPull: async () => ({
          ...ghJson(`repos/${repository}/pulls/${pr}`),
          changed_files_list: ghPaged(`repos/${repository}/pulls/${pr}/files`).map((file) => file.filename),
        }),
        readWorkflow: async () => {
          if (execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== head) {
            throw new Error('checkout is not the tested head');
          }
          return readFileSync(WORKFLOW_PATH, 'utf8');
        },
        readRuns: async () => ghPaged(
          `repos/${repository}/actions/workflows/test.yml/runs?head_sha=${head}&event=pull_request`, 'workflow_runs'),
        readJobs: async (runId) => ghPaged(`repos/${repository}/actions/runs/${runId}/jobs?filter=latest`, 'jobs'),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });
    }
  } catch (error) {
    decision = { state: 'fallback', reason: error.message };
  }
  console.log(formatDecision(decision, head));
  process.exitCode = exitCode(decision);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main();
