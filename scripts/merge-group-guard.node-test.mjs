import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  GuardError,
  runGuard,
  selectGroupEntries,
  validateGroupEntries,
  validateMergeGroupEvent,
} from './merge-group-guard.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'Unson-LLC/brainbase';
const BASE = '380387fbc80638b734a49e1be1c4dfec1c01b33c';
const HEAD1 = '1111111111111111111111111111111111111111';
const HEAD2 = '2ffea6db159f6b6c47a24e778fb9ef40cf6b1c7d';
const QUEUE_BASE = '929f8209d40f77f4abc622a499c93a83babdbe64';

// Shape follows the GitHub docs / octokit example for merge_group checks_requested.
function event(overrides = {}) {
  return {
    action: 'checks_requested',
    merge_group: {
      head_sha: HEAD2,
      head_ref: `refs/heads/gh-readonly-queue/develop/pr-104-${QUEUE_BASE}`,
      base_sha: BASE,
      base_ref: 'refs/heads/develop',
      head_commit: { id: HEAD2, message: 'Merge pull request #104' },
      ...overrides,
    },
    repository: { full_name: REPO },
  };
}

function entry(position, number, oid, pr = {}) {
  return {
    position,
    headCommit: { oid },
    pullRequest: {
      number,
      isCrossRepository: false,
      baseRefName: 'develop',
      body: 'Brainbase: RQ-125',
      headRepository: { nameWithOwner: REPO },
      author: { __typename: 'User', login: 'someone' },
      ...pr,
    },
  };
}

function queue(nodes, hasNextPage = false) {
  return { entries: { pageInfo: { hasNextPage }, nodes } };
}

const rejects = (fn, pattern) => assert.throws(fn, (error) => error instanceof GuardError && pattern.test(error.message));

test('accepts a well-formed develop merge group', () => {
  assert.deepEqual(validateMergeGroupEvent(event(), { repository: REPO, githubSha: HEAD2 }), {
    baseBranch: 'develop', baseSha: BASE, headSha: HEAD2, lastPullRequest: 104,
  });
});

test('rejects other actions, bases, refs, repositories and SHAs', () => {
  rejects(() => validateMergeGroupEvent({ ...event(), action: 'destroyed' }, { repository: REPO }), /action/);
  rejects(() => validateMergeGroupEvent({ action: 'checks_requested', repository: { full_name: REPO } }, { repository: REPO }), /merge_group object/);
  rejects(() => validateMergeGroupEvent(event({ base_ref: 'refs/heads/release' }), { repository: REPO }), /not an allowed base/);
  rejects(() => validateMergeGroupEvent(event({ base_ref: 'refs/heads/main', head_ref: `refs/heads/gh-readonly-queue/main/pr-104-${QUEUE_BASE}` }), { repository: REPO }), /not an allowed base/);
  rejects(() => validateMergeGroupEvent(event({ base_ref: 'refs/tags/develop' }), { repository: REPO }), /not a branch ref/);
  rejects(() => validateMergeGroupEvent(event({ head_ref: 'refs/heads/feature/x' }), { repository: REPO }), /merge queue ref/);
  rejects(() => validateMergeGroupEvent(event({ head_ref: `refs/heads/gh-readonly-queue/main/pr-104-${QUEUE_BASE}` }), { repository: REPO }), /different base/);
  assert.equal(validateMergeGroupEvent(event({ base_ref: 'refs/heads/main', head_ref: `refs/heads/gh-readonly-queue/main/pr-104-${QUEUE_BASE}` }), { repository: REPO, allowedBases: ['main'] }).baseBranch, 'main');
  rejects(() => validateMergeGroupEvent(event({ head_sha: 'abc' }), { repository: REPO }), /head_sha/);
  rejects(() => validateMergeGroupEvent(event({ base_sha: undefined }), { repository: REPO }), /base_sha/);
  rejects(() => validateMergeGroupEvent(event({ head_sha: BASE }), { repository: REPO }), /no changes/);
  rejects(() => validateMergeGroupEvent(event(), { repository: 'someone/fork' }), /repository/);
  rejects(() => validateMergeGroupEvent(event(), { repository: REPO, githubSha: HEAD1 }), /GITHUB_SHA/);
});

test('does not let untrusted ref text pass as a branch', () => {
  const injected = `refs/heads/gh-readonly-queue/develop/pr-104-${QUEUE_BASE}$(touch /tmp/x)`;
  rejects(() => validateMergeGroupEvent(event({ head_ref: injected }), { repository: REPO }), /merge queue ref/);
  rejects(() => validateMergeGroupEvent(event({ base_ref: 'refs/heads/develop;id' }), { repository: REPO }), /not an allowed base/);
});

test('selects the matching entry and every entry ahead of it', () => {
  const q = queue([entry(2, 105, '3'.repeat(40)), entry(1, 104, HEAD2), entry(0, 103, HEAD1)]);
  assert.deepEqual(selectGroupEntries(q, HEAD2).map((e) => e.pullRequest.number), [103, 104]);
});

test('fails closed when the group is gone, missing or paged out', () => {
  rejects(() => selectGroupEntries(queue([entry(0, 103, HEAD1)]), HEAD2), /destroyed/);
  rejects(() => selectGroupEntries(queue([entry(0, 103, HEAD1)], true), HEAD2), /first 100/);
  rejects(() => selectGroupEntries(null, HEAD2), /could not be read/);
});

const opts = { repository: REPO, baseBranch: 'develop', lastPullRequest: 104 };

test('accepts same-repository pull requests', () => {
  assert.deepEqual(validateGroupEntries([entry(0, 103, HEAD1), entry(1, 104, HEAD2)], opts), [103, 104]);
});

test('rejects a fork anywhere in the group', () => {
  const fork = entry(0, 103, HEAD1, { isCrossRepository: true, headRepository: { nameWithOwner: 'someone/brainbase' } });
  rejects(() => validateGroupEntries([fork, entry(1, 104, HEAD2)], opts), /#103: the head is not in/);
  const deleted = entry(0, 103, HEAD1, { isCrossRepository: true, headRepository: null });
  rejects(() => validateGroupEntries([deleted, entry(1, 104, HEAD2)], opts), /#103/);
  const unknown = entry(0, 103, HEAD1, { isCrossRepository: undefined });
  rejects(() => validateGroupEntries([unknown, entry(1, 104, HEAD2)], opts), /#103/);
});

test('rejects wrong base, duplicates, missing PRs and a ref/entry mismatch', () => {
  rejects(() => validateGroupEntries([entry(0, 104, HEAD2, { baseRefName: 'main' })], opts), /base is "main"/);
  rejects(() => validateGroupEntries([entry(0, 104, HEAD1), entry(1, 104, HEAD2)], opts), /twice/);
  rejects(() => validateGroupEntries([{ position: 0, headCommit: { oid: HEAD2 }, pullRequest: null }], opts), /no pull request/);
  rejects(() => validateGroupEntries([entry(0, 105, HEAD2)], opts), /names #104/);
  rejects(() => validateGroupEntries([], opts), /empty/);
});

test('requires a Brainbase line on every grouped PR when asked', () => {
  const missing = entry(0, 103, HEAD1, { body: 'no line' });
  const ok = [entry(0, 103, HEAD1), entry(1, 104, HEAD2)];
  assert.deepEqual(validateGroupEntries(ok, { ...opts, checkBrainbaseLine: true }), [103, 104]);
  assert.deepEqual(validateGroupEntries([missing, entry(1, 104, HEAD2)], opts), [103, 104]);
  rejects(() => validateGroupEntries([missing, entry(1, 104, HEAD2)], { ...opts, checkBrainbaseLine: true }), /#103: Add Brainbase/);
  const nullBody = entry(1, 104, HEAD2, { body: null });
  rejects(() => validateGroupEntries([nullBody], { ...opts, checkBrainbaseLine: true }), /#104: Add Brainbase/);
  const bot = entry(1, 104, HEAD2, { body: '', author: { __typename: 'Bot', login: 'dependabot' } });
  assert.deepEqual(validateGroupEntries([bot], { ...opts, checkBrainbaseLine: true }), [104]);
  const impostor = entry(1, 104, HEAD2, { body: '', author: { __typename: 'User', login: 'dependabot' } });
  rejects(() => validateGroupEntries([impostor], { ...opts, checkBrainbaseLine: true }), /#104/);
});

function withEvent(payload, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-group-guard-'));
  const file = path.join(dir, 'event.json');
  fs.writeFileSync(file, JSON.stringify(payload));
  return fn(file).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

function fakeFetch(body, status = 200, seen = []) {
  return async (url, init) => {
    seen.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
}

const env = (file, extra = {}) => ({
  GITHUB_EVENT_NAME: 'merge_group', GITHUB_EVENT_PATH: file, GITHUB_REPOSITORY: REPO,
  GITHUB_SHA: HEAD2, GITHUB_TOKEN: 'test-token', ...extra,
});

test('runGuard reads the event file and queries the base branch queue', () => withEvent(event(), async (file) => {
  const seen = [];
  const body = { data: { repository: { mergeQueue: queue([entry(0, 103, HEAD1), entry(1, 104, HEAD2)]) } } };
  const result = await runGuard({ env: env(file), argv: ['--check-brainbase-line'], fetchImpl: fakeFetch(body, 200, seen) });
  assert.deepEqual(result.pullRequests, [103, 104]);
  assert.equal(seen.length, 1);
  assert.deepEqual(JSON.parse(seen[0].init.body).variables, { owner: 'Unson-LLC', name: 'brainbase', branch: 'develop' });
  assert.equal(seen[0].init.headers.authorization, 'Bearer test-token');
}));

test('runGuard fails closed on missing context and API failures', () => withEvent(event(), async (file) => {
  const ok = { data: { repository: { mergeQueue: queue([entry(0, 104, HEAD2)]) } } };
  const cases = [
    [{ GITHUB_EVENT_NAME: 'pull_request' }, ok, 200, /only runs for merge_group/],
    [{ GITHUB_EVENT_PATH: '' }, ok, 200, /GITHUB_EVENT_PATH/],
    [{ GITHUB_EVENT_PATH: `${file}.missing` }, ok, 200, /could not be read/],
    [{ GITHUB_TOKEN: '' }, ok, 200, /GITHUB_TOKEN/],
    [{}, ok, 403, /HTTP 403/],
    [{}, { errors: [{ message: 'Resource not accessible by integration' }] }, 200, /not accessible/],
    [{}, { data: { repository: { mergeQueue: null } } }, 200, /No merge queue/],
  ];
  for (const [extra, body, status, pattern] of cases) {
    await assert.rejects(runGuard({ env: env(file, extra), fetchImpl: fakeFetch(body, status) }), pattern);
  }
  const throwing = async () => { throw new Error('network down'); };
  await assert.rejects(runGuard({ env: env(file), fetchImpl: throwing }), /network down/);
}));

test('the guard never prints the token', () => withEvent(event(), async (file) => {
  const body = { errors: [{ message: 'Bad credentials' }] };
  await assert.rejects(runGuard({ env: env(file, { GITHUB_TOKEN: 'secret-value' }), fetchImpl: fakeFetch(body) }), (error) => !error.message.includes('secret-value'));
}));

// Wiring checks: the four workflows that carry required or protective checks must
// trigger on merge_group, gate self-hosted jobs on the guard, and keep PR triggers.
const WORKFLOWS = {
  'test.yml': { jobs: ['build-and-test'], runner: 'ubuntu-latest', pr: /pull_request:\n    branches:\n      - develop\n      - main/ },
  'vibepro-producer-contract.yml': { jobs: ['producer-contract'], runner: '[self-hosted, Linux, X64, unson-ci-light]', pr: /\n  pull_request:\n  push:\n    branches: \[develop, main\]\n  workflow_dispatch:/ },
  'adr-index.yml': { jobs: ['adr-index'], runner: '[self-hosted, Linux, X64, unson-ci-light]', pr: /\n  pull_request:\n  push:\n    branches: \[main, develop\]/ },
  'pr-brainbase-line.yml': { jobs: ['check-pr-brainbase-line'], runner: "${{ fromJSON(vars.CI_RUNNER_BACKUP == 'on' && '\"ubuntu-latest\"' || '[\"self-hosted\",\"Linux\",\"X64\",\"unson-ci-linux\"]') }}", pr: /pull_request:\n    branches: \[develop, main\]\n    types: \[opened, edited, synchronize, reopened\]/ },
};

function jobBlock(text, job) {
  const start = text.indexOf(`\n  ${job}:\n`);
  assert.ok(start >= 0, `job ${job} exists`);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n  [A-Za-z0-9_-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

for (const [name, spec] of Object.entries(WORKFLOWS)) {
  test(`${name} runs on merge_group with the guard`, () => {
    const text = fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8');
    assert.match(text, spec.pr, 'existing pull_request trigger is unchanged');
    assert.match(text, /\n  merge_group:\n    types: \[checks_requested\]\n    # Only develop is in scope for the merge queue.\n    branches: \[develop\]\n/);
    const guard = jobBlock(text, 'merge-group-guard');
    assert.match(guard, /if: \$\{\{ github\.event_name == 'merge_group' \}\}/);
    assert.match(guard, /runs-on: \[self-hosted, Linux, X64, unson-ci-light\]/);
    // The guard only checks out the trusted base; the group's code never reaches it.
    assert.equal(guard.match(/actions\/checkout@/g).length, 1);
    assert.doesNotMatch(guard, /head_sha|head_ref|github\.sha/);
    assert.match(guard, /sparse-checkout: \|\n            scripts\/merge-group-guard\.mjs\n            scripts\/check-pr-brainbase-line\.mjs\n/);
    assert.match(guard, /ref: \$\{\{ github\.event\.merge_group\.base_sha \}\}/);
    assert.match(guard, /pull-requests: read/);
    assert.doesNotMatch(guard, /write/);
    assert.match(guard, /run: node scripts\/merge-group-guard\.mjs/);
    for (const job of spec.jobs) {
      const block = jobBlock(text, job);
      assert.match(block, /needs: merge-group-guard/);
      assert.match(block, /if: \$\{\{ !cancelled\(\)/);
      assert.match(block, /GUARD_RESULT: \$\{\{ needs\.merge-group-guard\.result \}\}/);
      assert.match(block, /test "\$GUARD_RESULT" = success/);
      assert.match(block, /MERGE_GROUP_HEAD_SHA: \$\{\{ github\.event\.merge_group\.head_sha \}\}/);
      assert.match(block, /test "\$\(git rev-parse HEAD\)" = "\$MERGE_GROUP_HEAD_SHA"/);
      assert.ok(block.split('\n').includes(`    runs-on: ${spec.runner}`), `${job}: runs on ${spec.runner}`);
      // The guard check precedes checkout so a rejected group never reaches the workspace.
      assert.ok(block.indexOf('GUARD_RESULT') < block.indexOf('actions/checkout'), `${job}: guard before checkout`);
    }
  });

  test(`${name} keeps event values out of run scripts`, () => {
    const lines = fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8').split('\n');
    let runIndent = -1;
    for (const [index, line] of lines.entries()) {
      const indent = line.search(/\S/);
      if (runIndent >= 0 && line.trim() && indent <= runIndent) runIndent = -1;
      const runMatch = /^(\s*)(?:- )?run:(.*)$/.exec(line);
      if (runMatch) {
        runIndent = runMatch[1].length;
        assert.doesNotMatch(runMatch[2], /\$\{\{/, `${name}:${index + 1} inline run uses an expression`);
        continue;
      }
      if (runIndent >= 0 && /\$\{\{\s*github\.event\./.test(line)) {
        assert.fail(`${name}:${index + 1} run script interpolates an event value`);
      }
    }
  });
}

test('pr-brainbase-line checks every grouped PR body in the guard', () => {
  const text = fs.readFileSync(path.join(root, '.github/workflows/pr-brainbase-line.yml'), 'utf8');
  assert.match(jobBlock(text, 'merge-group-guard'), /run: node scripts\/merge-group-guard\.mjs --check-brainbase-line/);
  const block = jobBlock(text, 'check-pr-brainbase-line');
  assert.match(block, /- name: Check current PR Brainbase task line and RQ-ID\n        if: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(block, /CSS_BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.merge_group\.base_sha \}\}/);
  assert.match(block, /CSS_HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.event\.merge_group\.head_sha \}\}/);
});

test('test.yml merge group runs do not share concurrency with PR runs or other groups', () => {
  const text = fs.readFileSync(path.join(root, '.github/workflows/test.yml'), 'utf8');
  assert.match(text, /group: \$\{\{ github\.event_name == 'merge_group' && format\('brainbase-merge-group-test-\{0\}', github\.event\.merge_group\.head_sha\) \|\| format\('brainbase-pr-test-\{0\}', github\.ref\) \}\}/);
  assert.match(text, /cancel-in-progress: \$\{\{ github\.event_name != 'merge_group' \}\}/);
});
