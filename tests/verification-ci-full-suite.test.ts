import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  JOB_NAME,
  MAX_WAIT_MS,
  MIN_INTERVAL_MS,
  REQUIRED_STEPS,
  WORKFLOW_PATH,
  decide,
  exitCode,
  formatDecision,
  resolveCi,
  workflowRunsFullSuite,
} from '../verification/ci-full-suite.mjs';

const REPO = 'Unson-LLC/brainbase';
const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const WORKFLOW = readFileSync(WORKFLOW_PATH, 'utf8');

function run(overrides: Record<string, unknown> = {}) {
  return {
    id: 100,
    run_number: 7,
    run_attempt: 1,
    head_sha: HEAD,
    path: WORKFLOW_PATH,
    event: 'pull_request',
    status: 'completed',
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
    ...overrides,
  };
}

function job(overrides: Record<string, unknown> = {}) {
  const runId = (overrides.run_id as number | undefined) ?? 100;
  return {
    id: 900,
    run_id: runId,
    run_attempt: 1,
    name: JOB_NAME,
    head_sha: HEAD,
    status: 'completed',
    conclusion: 'success',
    html_url: `https://github.com/${REPO}/actions/runs/${runId}/job/900`,
    steps: REQUIRED_STEPS.map((name) => ({ name, status: 'completed', conclusion: 'success' })),
    ...overrides,
  };
}

function pull(files: string[] = ['tests/new.test.ts']) {
  return { head: { sha: HEAD, repo: { full_name: REPO } }, changed_files_list: files };
}

function clock() {
  let t = 0;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
  };
}

function resolver(overrides: Record<string, unknown> = {}) {
  const c = clock();
  return {
    clock: c,
    call: () =>
      resolveCi({
        repository: REPO,
        pr: '1277',
        head: HEAD,
        readPull: async () => pull(),
        readWorkflow: async () => WORKFLOW,
        readRuns: async () => [run()],
        readJobs: async () => [job()],
        sleep: c.sleep,
        now: c.now,
        ...overrides,
      }),
  };
}

describe('verification CI full suite reuse', () => {
  it('passes with the CI job URL when the same head, workflow and job succeeded', async () => {
    const decision = await resolver().call();
    expect(decision).toEqual({
      state: 'pass',
      url: `https://github.com/${REPO}/actions/runs/100/job/900`,
      conclusion: 'success',
    });
    expect(formatDecision(decision, HEAD)).toBe(
      `PASS: CI https://github.com/${REPO}/actions/runs/100/job/900 head=${HEAD} conclusion=success`,
    );
    expect(exitCode(decision)).toBe(0);
  });

  it('accepts the repository workflow as running the full suite', () => {
    expect(workflowRunsFullSuite(WORKFLOW)).toBe(true);
  });

  it.each([
    ['another head', { head_sha: OTHER }],
    ['another workflow', { path: '.github/workflows/adr-index.yml' }],
    ['another repository', { repository: { full_name: 'someone/brainbase' } }],
    ['a fork head', { head_repository: { full_name: 'someone/brainbase' } }],
    ['a merge group run', { event: 'merge_group' }],
  ])('does not reuse %s', (_label, overrides) => {
    const decision = decide({ repository: REPO, head: HEAD, runs: [run(overrides)], jobsByRun: { 100: [job()] } });
    expect(decision.state).toBe('fallback');
  });

  it.each([
    ['another job name', { name: 'build-and-test (20, representative)' }],
    ['a job for another head', { head_sha: OTHER }],
    ['a job from another run', { run_id: 101 }],
  ])('does not reuse %s', (_label, overrides) => {
    const decision = decide({ repository: REPO, head: HEAD, runs: [run()], jobsByRun: { 100: [job(overrides)] } });
    expect(decision.state).toBe('fallback');
  });

  it('fails when the CI job failed, without running the suite on the runner', async () => {
    const decision = await resolver({ readJobs: async () => [job({ conclusion: 'failure' })] }).call();
    expect(decision.state).toBe('fail');
    expect(exitCode(decision)).toBe(1);
    expect(formatDecision(decision, HEAD)).toMatch(/^FAIL: CI https:\/\/github.com\/.+ conclusion=failure$/);
  });

  it('fails when a required step failed even if the job is reported otherwise', () => {
    const steps = [
      { name: REQUIRED_STEPS[0], status: 'completed', conclusion: 'failure' },
      { name: REQUIRED_STEPS[1], status: 'completed', conclusion: 'success' },
    ];
    const decision = decide({ repository: REPO, head: HEAD, runs: [run()], jobsByRun: { 100: [job({ steps })] } });
    expect(decision.state).toBe('fail');
  });

  it('falls back when a required step was skipped', () => {
    const steps = [{ name: REQUIRED_STEPS[0], status: 'completed', conclusion: 'success' }];
    const decision = decide({ repository: REPO, head: HEAD, runs: [run()], jobsByRun: { 100: [job({ steps })] } });
    expect(decision.state).toBe('fallback');
  });

  it.each(['cancelled', 'timed_out', 'skipped'])('falls back to the full suite when the job is %s', async (conclusion) => {
    const decision = await resolver({ readJobs: async () => [job({ conclusion })] }).call();
    expect(decision.state).toBe('fallback');
    expect(exitCode(decision)).toBe(3);
    expect(formatDecision(decision, HEAD)).toMatch(/^N\/A: .+; run the full suite on this host$/);
  });

  it('falls back when there is no run or GitHub cannot be read', async () => {
    expect((await resolver({ readRuns: async () => [] }).call()).state).toBe('fallback');
    const unreadable = await resolver({
      readRuns: async () => {
        throw new Error('HTTP 401');
      },
    }).call();
    expect(unreadable).toEqual({ state: 'fallback', reason: 'cannot read CI: HTTP 401' });
  });

  it('uses the newest run and job attempt for the head', () => {
    const decision = decide({
      repository: REPO,
      head: HEAD,
      runs: [run({ id: 100, run_number: 7 }), run({ id: 200, run_number: 8 })],
      jobsByRun: {
        100: [job({ run_id: 100 })],
        200: [job({ run_id: 200, conclusion: 'cancelled' })],
      },
    });
    expect(decision.state).toBe('fallback');
  });

  it('waits at least 30 seconds between reads and passes when CI finishes in time', async () => {
    let reads = 0;
    const r = resolver({
      intervalMs: 1000,
      readJobs: async () => {
        reads += 1;
        return [reads < 3 ? job({ status: 'in_progress', conclusion: null }) : job()];
      },
    });
    const decision = await r.call();
    expect(decision.state).toBe('pass');
    expect(r.clock.sleeps).toEqual([MIN_INTERVAL_MS, MIN_INTERVAL_MS]);
  });

  it('falls back after 20 minutes of pending CI, even when asked to wait longer', async () => {
    const r = resolver({
      maxWaitMs: 60 * 60 * 1000,
      readJobs: async () => [job({ status: 'queued', conclusion: null })],
    });
    const decision = await r.call();
    expect(decision.state).toBe('fallback');
    expect(decision.reason).toMatch(/pending after 20 minutes/);
    expect(r.clock.sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(MAX_WAIT_MS);
    expect(r.clock.sleeps.every((ms) => ms >= MIN_INTERVAL_MS)).toBe(true);
  });

  it('treats a run without jobs yet as pending, and a completed run without the job as fallback', () => {
    expect(decide({ repository: REPO, head: HEAD, runs: [run({ status: 'queued' })], jobsByRun: { 100: [] } }).state).toBe('pending');
    expect(decide({ repository: REPO, head: HEAD, runs: [run()], jobsByRun: { 100: [] } }).state).toBe('fallback');
  });

  it('falls back when the PR head moved or the PR changes the CI workflow', async () => {
    const moved = await resolver({ readPull: async () => ({ ...pull(), head: { sha: OTHER, repo: { full_name: REPO } } }) }).call();
    expect(moved.state).toBe('fallback');
    const changed = await resolver({ readPull: async () => pull([WORKFLOW_PATH]) }).call();
    expect(changed.state).toBe('fallback');
  });

  it('falls back when the head workflow no longer runs the full suite strictly', async () => {
    const weakened = WORKFLOW.replace(
      'npm test -- --exclude tests/git-commit-consumer-smoke.integration.test.ts',
      'npm test -- --exclude tests/git-commit-consumer-smoke.integration.test.ts || true',
    );
    expect(workflowRunsFullSuite(weakened)).toBe(false);
    expect((await resolver({ readWorkflow: async () => weakened }).call()).state).toBe('fallback');
    const dropped = WORKFLOW.replace('npm test -- --exclude', 'echo skipped -- --exclude');
    expect(workflowRunsFullSuite(dropped)).toBe(false);
  });
});
