#!/usr/bin/env node
// Keeps one Cloudflare Pages write in flight at a time, using only the
// GitHub Actions run records this workflow already leaves (Item #1843).
//
// Each deploying attempt runs a step named "Record Pages write intent <sha>"
// before it writes, and confirms through the REST API that GitHub stored that
// step before the Cloudflare step starts. The same attempt's "Read back the
// public site" step is the only proof that the write landed.
//
// A later candidate deploys only when every earlier write is proven:
// - It lists every push-to-main and workflow_dispatch run of this workflow and
//   checks that the listing is complete (the count matches total_count).
// - It reads the jobs of every attempt whose run changed after the newest
//   confirmed write started, ordered by step timestamps, not by run order.
// - A write without a successful readback in the same run and attempt blocks
//   every later candidate, unless that attempt ended before a later confirmed
//   write began. Running, failed, cancelled, timed-out and unreadable writes
//   all block. So do missing timestamps, an incomplete listing, an API error,
//   and finding no confirmed write at all.
// Limit: a run that an administrator deletes is gone from the API, so this
// check cannot see a write that run made.
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKFLOW_PATH = '.github/workflows/docs-cloudflare-pages.yml';
export const JOB_NAME = 'validate-and-publish';
export const INTENT_PREFIX = 'Record Pages write intent ';
export const LEGACY_WRITE_STEP = 'Deploy verified build to Cloudflare Pages';
export const READBACK_STEP = 'Read back the public site';
const FULL_SHA = /^[0-9a-f]{40}$/u;

function time(value) {
  const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Reads one attempt's job into a write record, or null when it never wrote.
 * Throws when the record cannot be read exactly.
 */
export function writeRecordOf(run, attempt, jobs) {
  const job = jobs.filter((candidate) => candidate.name === JOB_NAME);
  if (job.length !== 1) throw new Error(`run ${run.id} attempt ${attempt} has ${job.length} ${JOB_NAME} jobs`);
  const steps = job[0].steps ?? [];
  const intents = steps.filter((step) => step.name?.startsWith(INTENT_PREFIX));
  if (intents.length > 1) throw new Error(`run ${run.id} attempt ${attempt} records more than one write intent`);
  let writeStep = intents[0] ?? null;
  let sha = null;
  if (writeStep) {
    sha = writeStep.name.slice(INTENT_PREFIX.length).trim();
    if (!FULL_SHA.test(sha)) throw new Error(`run ${run.id} attempt ${attempt} records an intent without a full SHA`);
  } else {
    // A run of the workflow before this change: its deploy step started means it wrote.
    const legacy = steps.find((step) => step.name === LEGACY_WRITE_STEP);
    if (legacy && legacy.status !== 'queued' && legacy.status !== 'pending' && legacy.conclusion !== 'skipped') writeStep = legacy;
  }
  if (!writeStep) return null;
  if (writeStep.conclusion === 'skipped' || writeStep.status === 'queued' || writeStep.status === 'pending') return null;
  const started = time(writeStep.started_at);
  if (started === null) throw new Error(`run ${run.id} attempt ${attempt} wrote without a start time`);
  const readback = steps.find((step) => step.name === READBACK_STEP);
  const confirmed = readback?.status === 'completed' && readback.conclusion === 'success';
  const ended = job[0].status === 'completed' ? time(job[0].completed_at) : null;
  if (job[0].status === 'completed' && ended === null) throw new Error(`run ${run.id} attempt ${attempt} ended without an end time`);
  return { runId: run.id, attempt, sha, started, confirmed, ended, legacy: !intents.length };
}

/**
 * Decides from complete write records whether a new write may start.
 * @param {Array<{ runId: number, attempt: number, started: number, confirmed: boolean, ended: number | null }>} writes
 */
export function evaluateWrites(writes) {
  const confirmed = writes.filter((write) => write.confirmed);
  if (confirmed.length === 0) return { allow: false, reason: 'no confirmed Pages write was found, so there is no proven baseline' };
  const baseline = confirmed.reduce((latest, write) => (write.started > latest.started ? write : latest));
  const blocking = writes.filter((write) => !write.confirmed && !(write.ended !== null && write.ended < baseline.started));
  if (blocking.length > 0) {
    const list = blocking.map((write) => `run ${write.runId} attempt ${write.attempt}`).join(', ');
    return { allow: false, reason: `an earlier Pages write is not confirmed by its own readback: ${list}`, baseline };
  }
  return { allow: true, reason: `the newest confirmed write is run ${baseline.runId} attempt ${baseline.attempt}`, baseline };
}

async function getJson(fetchImpl, url, token) {
  const headers = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`GET ${url} returned HTTP ${response.status}`);
  return response.json();
}

async function listRuns(fetchImpl, api, repo, token, query) {
  const runs = [];
  let total = null;
  for (let page = 1; page <= 10; page += 1) {
    const body = await getJson(fetchImpl, `${api}/repos/${repo}/actions/workflows/docs-cloudflare-pages.yml/runs?${query}&per_page=100&page=${page}`, token);
    if (!Number.isInteger(body.total_count) || !Array.isArray(body.workflow_runs)) throw new Error('the run listing is malformed');
    total ??= body.total_count;
    if (body.total_count !== total) throw new Error('the run listing changed while it was read');
    runs.push(...body.workflow_runs);
    if (runs.length >= total || body.workflow_runs.length === 0) break;
  }
  if (runs.length !== total) throw new Error(`the run listing for ${query} is incomplete (${runs.length} of ${total})`);
  return runs;
}

/**
 * Reads every write record that can affect the decision.
 * @param {{ api: string, repo: string, token?: string, currentRunId: number, currentAttempt: number, fetchImpl?: typeof fetch }} input
 */
export async function readWrites({ api, repo, token, currentRunId, currentAttempt, fetchImpl = fetch }) {
  const runs = [
    ...(await listRuns(fetchImpl, api, repo, token, 'event=push&branch=main')),
    ...(await listRuns(fetchImpl, api, repo, token, 'event=workflow_dispatch'))
  ];
  for (const run of runs) {
    if (run.path !== WORKFLOW_PATH || run.repository?.full_name !== repo) throw new Error(`run ${run.id} is not from ${repo} ${WORKFLOW_PATH}`);
    if (!Number.isInteger(run.run_attempt) || run.run_attempt < 1 || time(run.updated_at) === null) throw new Error(`run ${run.id} has no attempt count or update time`);
  }
  runs.sort((left, right) => time(right.updated_at) - time(left.updated_at));
  const writes = [];
  let baselineStart = null;
  for (const run of runs) {
    // A run that has not changed since the newest confirmed write started cannot hold a later write.
    if (baselineStart !== null && time(run.updated_at) < baselineStart) break;
    for (let attempt = run.run_attempt; attempt >= 1; attempt -= 1) {
      if (run.id === currentRunId && attempt === currentAttempt) continue;
      const body = await getJson(fetchImpl, `${api}/repos/${repo}/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`, token);
      if (!Array.isArray(body.jobs)) throw new Error(`run ${run.id} attempt ${attempt} has no job listing`);
      const write = writeRecordOf(run, attempt, body.jobs);
      if (!write) continue;
      writes.push(write);
      if (write.confirmed && (baselineStart === null || write.started > baselineStart)) baselineStart = write.started;
    }
  }
  return writes;
}

/** Confirms that GitHub stored this attempt's write intent step. */
export async function intentIsRecorded({ api, repo, token, runId, attempt, sha, fetchImpl = fetch, tries = 6, delayMs = 5000 }) {
  for (let index = 1; index <= tries; index += 1) {
    try {
      const body = await getJson(fetchImpl, `${api}/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`, token);
      const job = (body.jobs ?? []).filter((candidate) => candidate.name === JOB_NAME);
      const step = job.length === 1 ? job[0].steps?.find((candidate) => candidate.name === `${INTENT_PREFIX}${sha}`) : null;
      if (step?.status === 'completed' && step.conclusion === 'success' && time(step.started_at) !== null) return true;
    } catch {
      // Read again below; a final miss stops the write.
    }
    if (index < tries) await new Promise((done) => setTimeout(done, delayMs));
  }
  return false;
}

function arg(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] ?? '' : '';
}

async function main() {
  const [command, ...argv] = process.argv.slice(2);
  const api = process.env.GITHUB_API_URL ?? 'https://api.github.com';
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const token = process.env.GITHUB_TOKEN ?? '';
  const runId = Number(process.env.GITHUB_RUN_ID);
  const attempt = Number(process.env.GITHUB_RUN_ATTEMPT);
  if (!repo || !Number.isInteger(runId) || !Number.isInteger(attempt)) throw new Error('GITHUB_REPOSITORY, GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT are required');
  if (command === 'gate') {
    let decision;
    try {
      decision = evaluateWrites(await readWrites({ api, repo, token, currentRunId: runId, currentAttempt: attempt }));
    } catch (error) {
      decision = { allow: false, reason: `the run records cannot be read completely: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Earlier Pages writes\n\n- Allow this write: ${decision.allow}\n- Reason: ${decision.reason}\n`);
    if (!decision.allow) {
      console.error(`::error::Pages write refused: ${decision.reason}`);
      process.exitCode = 3;
      return;
    }
    console.error(`Pages write allowed: ${decision.reason}`);
    return;
  }
  if (command === 'confirm-intent') {
    const sha = arg(argv, '--sha');
    if (!FULL_SHA.test(sha)) throw new Error('--sha must be a full SHA');
    if (!(await intentIsRecorded({ api, repo, token, runId, attempt, sha }))) {
      console.error(`::error::GitHub has not stored the write intent for ${sha} in run ${runId} attempt ${attempt}; not writing.`);
      process.exitCode = 3;
      return;
    }
    console.error(`Write intent for ${sha} is stored in run ${runId} attempt ${attempt}.`);
    return;
  }
  throw new Error('Usage: docs-pages-ledger.mjs gate | confirm-intent --sha <sha>');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
