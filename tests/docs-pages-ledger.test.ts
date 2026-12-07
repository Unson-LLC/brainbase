import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { evaluateWrites, intentIsRecorded, readWrites } from '../scripts/docs-pages-ledger.mjs';

// Item #1843: a Pages write may start only when every earlier write is proven by
// the readback of its own run and attempt. The records are the GitHub Actions run
// and job records this workflow already leaves, served here by a fake API.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'Unson-LLC/brainbase';
const PATH = '.github/workflows/docs-cloudflare-pages.yml';
const SHA = (n: number) => n.toString(16).padStart(40, 'a');
const at = (minute: number) => new Date(Date.UTC(2026, 11, 7, 10, minute)).toISOString();

type Step = { name: string; status: string; conclusion: string | null; started_at: string | null; completed_at?: string | null };
type Attempt = { status: string; completed_at: string | null; steps: Step[] };
type Run = { id: number; event: string; created: number; updated: number; attempts: Attempt[]; path?: string };

function confirmedWrite(sha: string, start: number, legacy = false): Attempt {
  return {
    status: 'completed',
    completed_at: at(start + 3),
    steps: [
      legacy
        ? { name: 'Deploy verified build to Cloudflare Pages', status: 'completed', conclusion: 'success', started_at: at(start) }
        : { name: `Record Pages write intent ${sha}`, status: 'completed', conclusion: 'success', started_at: at(start) },
      { name: 'Read back the public site', status: 'completed', conclusion: 'success', started_at: at(start + 2) }
    ]
  };
}
function unconfirmedWrite(sha: string, start: number, readback: Partial<Step>, job: Partial<Attempt> = {}): Attempt {
  return {
    status: 'completed',
    completed_at: at(start + 3),
    ...job,
    steps: [
      { name: `Record Pages write intent ${sha}`, status: 'completed', conclusion: 'success', started_at: at(start) },
      { name: 'Read back the public site', status: 'completed', conclusion: 'failure', started_at: at(start + 2), ...readback }
    ]
  };
}
const noWrite = (minute: number): Attempt => ({
  status: 'completed',
  completed_at: at(minute),
  steps: [{ name: 'Deploy verified build to Cloudflare Pages', status: 'completed', conclusion: 'skipped', started_at: at(minute) }]
});

let server: Server;
let api = '';
let runs: Run[] = [];
let failPath: RegExp | null = null;
let totalOverride: number | null = null;

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://local');
    if (failPath?.test(url.pathname)) {
      response.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ message: 'API rate limit exceeded' }));
      return;
    }
    const list = /^\/repos\/Unson-LLC\/brainbase\/actions\/workflows\/docs-cloudflare-pages\.yml\/runs$/u.exec(url.pathname);
    if (list) {
      const event = url.searchParams.get('event');
      const page = Number(url.searchParams.get('page'));
      const matching = runs.filter((run) => run.event === event).sort((a, b) => b.created - a.created);
      const slice = matching.slice((page - 1) * 100, page * 100).map((run) => ({
        id: run.id,
        path: run.path ?? PATH,
        repository: { full_name: REPO },
        run_attempt: run.attempts.length,
        created_at: at(run.created),
        updated_at: at(run.updated)
      }));
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ total_count: totalOverride ?? matching.length, workflow_runs: slice }));
      return;
    }
    const jobs = /^\/repos\/Unson-LLC\/brainbase\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/u.exec(url.pathname);
    const run = jobs ? runs.find((candidate) => candidate.id === Number(jobs[1])) : undefined;
    const attempt = run?.attempts[Number(jobs?.[2]) - 1];
    if (!attempt) {
      response.writeHead(404).end('{}');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      total_count: 1,
      jobs: [{ name: 'validate-and-publish', status: attempt.status, completed_at: attempt.completed_at, steps: attempt.steps }]
    }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((done) => server.close(done));
});

beforeEach(() => {
  failPath = null;
  totalOverride = null;
  // The last write before the switch: run 47716128878 attempt 1 published c045b653214a with a readback success.
  runs = [{ id: 47716128878, event: 'push', created: 0, updated: 4, attempts: [confirmedWrite(SHA(1), 1, true)] }];
});

const CURRENT = { currentRunId: 9000, currentAttempt: 1 };
async function decide() {
  try {
    return evaluateWrites(await readWrites({ api, repo: REPO, ...CURRENT }));
  } catch (error) {
    return { allow: false, reason: `unreadable: ${error instanceof Error ? error.message : String(error)}` };
  }
}

// Runs the CLI in a new process, as the next workflow run would, reading only the records.
function gateInNewProcess(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'docs-pages-ledger-'));
  const summary = join(dir, 'summary.md');
  writeFileSync(summary, '');
  return new Promise<{ status: number | null; summary: string }>((done) => {
    const child = spawn(process.execPath, [join(repoRoot, 'scripts/docs-pages-ledger.mjs'), 'gate'], {
      env: { PATH: process.env.PATH ?? '', GITHUB_API_URL: api, GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: '9000', GITHUB_RUN_ATTEMPT: '1', GITHUB_TOKEN: 'fake', GITHUB_STEP_SUMMARY: summary, ...env }
    });
    child.on('close', (status) => {
      const text = readFileSync(summary, 'utf8');
      rmSync(dir, { recursive: true, force: true });
      done({ status, summary: text });
    });
  });
}

describe('earlier Pages writes, read from the run records', () => {
  it('allows a write after the confirmed write recorded before the switch', async () => {
    expect(await decide()).toMatchObject({ allow: true });
    expect((await gateInNewProcess()).status).toBe(0);
  });

  it('refuses after a write whose readback failed', async () => {
    runs.push({ id: 100, event: 'push', created: 10, updated: 14, attempts: [unconfirmedWrite(SHA(2), 11, { conclusion: 'failure' })] });
    expect(await decide()).toMatchObject({ allow: false, reason: expect.stringContaining('run 100 attempt 1') });
    expect((await gateInNewProcess()).status).toBe(3);
  });

  it('refuses after a write whose readback timed out or was cancelled', async () => {
    runs.push({ id: 101, event: 'push', created: 10, updated: 14, attempts: [unconfirmedWrite(SHA(2), 11, { conclusion: 'cancelled' })] });
    expect(await decide()).toMatchObject({ allow: false });
  });

  it('refuses after a run that was cancelled while it wrote: a new process sees only the old site build', async () => {
    runs.push({
      id: 102,
      event: 'push',
      created: 10,
      updated: 12,
      attempts: [unconfirmedWrite(SHA(2), 11, { status: 'completed', conclusion: 'skipped', started_at: null }, { status: 'completed', completed_at: at(12) })]
    });
    expect((await gateInNewProcess()).status).toBe(3);
  });

  it('refuses while an earlier write is still running', async () => {
    runs.push({ id: 103, event: 'workflow_dispatch', created: 10, updated: 12, attempts: [unconfirmedWrite(SHA(2), 11, { status: 'in_progress', conclusion: null }, { status: 'in_progress', completed_at: null })] });
    expect(await decide()).toMatchObject({ allow: false });
  });

  it('goes on only after the same attempt confirms its own readback', async () => {
    const pending = unconfirmedWrite(SHA(2), 11, { status: 'in_progress', conclusion: null }, { status: 'in_progress', completed_at: null });
    runs.push({ id: 104, event: 'push', created: 10, updated: 12, attempts: [pending] });
    expect(await decide()).toMatchObject({ allow: false });
    // Another attempt's success does not confirm it.
    runs.push({ id: 105, event: 'push', created: 9, updated: 9, attempts: [confirmedWrite(SHA(3), 5)] });
    expect(await decide()).toMatchObject({ allow: false });
    runs[1].attempts[0] = confirmedWrite(SHA(2), 11);
    runs[1].updated = 14;
    expect(await decide()).toMatchObject({ allow: true, reason: expect.stringContaining('run 104 attempt 1') });
  });

  it('refuses a re-run of an older run that began writing after a newer confirmed write', async () => {
    // Run 200 is older by creation. Its attempt 2 re-ran later and did not confirm.
    runs.push({ id: 200, event: 'push', created: 5, updated: 31, attempts: [noWrite(6), unconfirmedWrite(SHA(4), 28, { conclusion: 'failure' })] });
    runs.push({ id: 201, event: 'push', created: 20, updated: 25, attempts: [confirmedWrite(SHA(5), 21)] });
    expect(await decide()).toMatchObject({ allow: false, reason: expect.stringContaining('run 200 attempt 2') });
  });

  it('does not count an earlier attempt of the same run as proof for a later attempt', async () => {
    runs.push({ id: 300, event: 'push', created: 10, updated: 30, attempts: [confirmedWrite(SHA(6), 11), unconfirmedWrite(SHA(6), 25, { conclusion: 'failure' })] });
    expect(await decide()).toMatchObject({ allow: false, reason: expect.stringContaining('run 300 attempt 2') });
  });

  it('treats an unconfirmed write as resolved only when it ended before a later confirmed write began', async () => {
    runs.push({ id: 400, event: 'push', created: 10, updated: 14, attempts: [unconfirmedWrite(SHA(7), 11, { conclusion: 'failure' })] });
    runs.push({ id: 401, event: 'workflow_dispatch', created: 20, updated: 24, attempts: [confirmedWrite(SHA(8), 21)] });
    expect(await decide()).toMatchObject({ allow: true });
    // If it had still been running when the later write began, it blocks.
    runs[1].attempts[0].completed_at = at(22);
    runs[1].updated = 22;
    expect(await decide()).toMatchObject({ allow: false });
  });

  it('refuses when the records cannot be read: an API error or a rate limit', async () => {
    failPath = /\/attempts\//u;
    expect(await decide()).toMatchObject({ allow: false });
    failPath = /\/runs$/u;
    const result = await gateInNewProcess();
    expect(result.status).toBe(3);
    expect(result.summary).toContain('cannot be read completely');
  });

  it('refuses when the run listing is incomplete', async () => {
    totalOverride = 5;
    expect(await decide()).toMatchObject({ allow: false, reason: expect.stringContaining('incomplete') });
  });

  it('refuses a run from another workflow file', async () => {
    runs.push({ id: 500, event: 'push', created: 10, updated: 11, attempts: [noWrite(10)], path: '.github/workflows/other.yml' });
    expect(await decide()).toMatchObject({ allow: false });
  });

  it('refuses when no confirmed write exists or a write has no start time', async () => {
    runs = [];
    expect(await decide()).toMatchObject({ allow: false, reason: expect.stringContaining('no confirmed Pages write') });
    runs = [{ id: 600, event: 'push', created: 1, updated: 4, attempts: [unconfirmedWrite(SHA(9), 1, { conclusion: 'success' })] }];
    runs[0].attempts[0].steps[0].started_at = null;
    expect(await decide()).toMatchObject({ allow: false });
  });

  it('skips only the current attempt, not earlier attempts of the current run', async () => {
    runs.push({ id: 9000, event: 'workflow_dispatch', created: 10, updated: 14, attempts: [unconfirmedWrite(SHA(10), 11, { conclusion: 'failure' }), noWrite(13)] });
    expect(evaluateWrites(await readWrites({ api, repo: REPO, currentRunId: 9000, currentAttempt: 2 }))).toMatchObject({ allow: false });
  });
});

describe('the write intent of this attempt', () => {
  it('is confirmed only when GitHub returns the same SHA step as completed for this run and attempt', async () => {
    runs.push({ id: 700, event: 'push', created: 10, updated: 12, attempts: [unconfirmedWrite(SHA(11), 11, { status: 'queued', conclusion: null, started_at: null }, { status: 'in_progress', completed_at: null })] });
    expect(await intentIsRecorded({ api, repo: REPO, runId: 700, attempt: 1, sha: SHA(11), tries: 1, delayMs: 1 })).toBe(true);
    expect(await intentIsRecorded({ api, repo: REPO, runId: 700, attempt: 1, sha: SHA(12), tries: 2, delayMs: 1 })).toBe(false);
    expect(await intentIsRecorded({ api, repo: REPO, runId: 700, attempt: 2, sha: SHA(11), tries: 2, delayMs: 1 })).toBe(false);
    failPath = /\/attempts\//u;
    expect(await intentIsRecorded({ api, repo: REPO, runId: 700, attempt: 1, sha: SHA(11), tries: 2, delayMs: 1 })).toBe(false);
  });
});
