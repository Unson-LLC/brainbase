import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGES_PUSH_PATHS, classifyRange, publishedOrder } from '../scripts/docs-deploy-decision.mjs';
import { buildMarker, checkDist, packSite, pinIdentity, verifySite } from '../scripts/docs-build-identity.mjs';

// Item #1843: a push to main that only raises the npm version keeps the full
// docs validation and never reaches the Pages write. Every other docs deploy
// decision stays as it was. Nothing here deploys: the workflow conditions are
// evaluated from the workflow file, and the scripts run against temporary git
// repositories.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(repoRoot, 'tests/fixtures/docs-deploy-decision');
const fixture = (name: string) => readFileSync(join(fixtureDir, name), 'utf8');
const ZERO_SHA = '0'.repeat(40);

type Step = { name?: string; id?: string; if?: string; run?: string; uses?: string; env?: Record<string, string>; with?: Record<string, string> };
type Job = { if?: string; needs?: string | string[]; concurrency?: { group: string; 'cancel-in-progress': boolean | string; queue?: string }; steps: Step[] };
type Workflow = { concurrency: { group: string; 'cancel-in-progress': boolean | string; queue?: string }; permissions: Record<string, string>; jobs: Record<string, Job> };
const workflowText = readFileSync(join(repoRoot, '.github/workflows/docs-cloudflare-pages.yml'), 'utf8');
const workflow = yaml.load(workflowText) as Workflow;
const jobs = workflow.jobs;
const stepOf = (job: string, name: string) => {
  const step = jobs[job].steps.find((candidate) => candidate.name === name);
  if (!step) throw new Error(`no step ${name} in ${job}`);
  return step;
};
const decideRun = stepOf('classify', 'Decide whether to deploy').run ?? '';
const legacyDecideRun = fixture('legacy-decide-step.sh');

// The concurrency of main aeaa023 (the base of the release PR #1207).
const LEGACY_CONCURRENCY = { group: 'brainbase-public-docs-${{ github.ref }}', 'cancel-in-progress': true };

// ---- A small evaluator for the GitHub expressions this workflow uses. ----
type Value = string | number | boolean | null | Record<string, unknown>;
type Context = Record<string, unknown>;

function tokenize(source: string) {
  const tokens: string[] = [];
  const pattern = /\s*(\|\||&&|==|!=|!|\(|\)|,|'(?:[^']|'')*'|[A-Za-z_][A-Za-z0-9_.-]*|\d+)/yu;
  let index = 0;
  while (index < source.trim().length + (source.length - source.trimEnd().length) && index < source.length) {
    pattern.lastIndex = index;
    const match = pattern.exec(source);
    if (!match) {
      if (source.slice(index).trim() === '') break;
      throw new Error(`cannot read the expression at: ${source.slice(index)}`);
    }
    tokens.push(match[1]);
    index = pattern.lastIndex;
  }
  return tokens;
}

function truthy(value: Value) {
  return !(value === false || value === null || value === 0 || value === '' || value === undefined);
}

function looseEqual(left: Value, right: Value) {
  if (typeof left === 'string' && typeof right === 'string') return left.toLowerCase() === right.toLowerCase();
  if (typeof left === 'boolean' && typeof right === 'string') return String(left) === right.toLowerCase();
  if (typeof right === 'boolean' && typeof left === 'string') return String(right) === left.toLowerCase();
  return left === right;
}

function evaluate(source: string, context: Context): Value {
  const tokens = tokenize(source);
  let position = 0;
  const peek = () => tokens[position];
  const take = () => tokens[position++];
  function or(): Value {
    let left = and();
    while (peek() === '||') {
      take();
      const right = and();
      left = truthy(left) ? left : right;
    }
    return left;
  }
  function and(): Value {
    let left = equality();
    while (peek() === '&&') {
      take();
      const right = equality();
      left = truthy(left) ? right : left;
    }
    return left;
  }
  function equality(): Value {
    const left = unary();
    if (peek() === '==' || peek() === '!=') {
      const operator = take();
      const right = unary();
      return operator === '==' ? looseEqual(left, right) : !looseEqual(left, right);
    }
    return left;
  }
  function unary(): Value {
    if (peek() === '!') {
      take();
      return !truthy(unary());
    }
    return primary();
  }
  function primary(): Value {
    const token = take();
    if (token === '(') {
      const value = or();
      if (take() !== ')') throw new Error('missing )');
      return value;
    }
    if (token.startsWith("'")) return token.slice(1, -1).replace(/''/gu, "'");
    if (/^\d+$/u.test(token)) return Number(token);
    if (token === 'true' || token === 'false') return token === 'true';
    if (token === 'null') return null;
    if (peek() === '(') {
      take();
      const args: Value[] = [];
      while (peek() !== ')') {
        args.push(or());
        if (peek() === ',') take();
      }
      take();
      if (token === 'format') return String(args[0]).replace(/\{(\d+)\}/gu, (_, index) => String(args[Number(index) + 1] ?? ''));
      if (token === 'fromJSON') return JSON.parse(String(args[0]));
      throw new Error(`unsupported function ${token}`);
    }
    let value: unknown = context;
    for (const part of token.split('.')) value = value && typeof value === 'object' ? (value as Record<string, unknown>)[part] : undefined;
    return (value ?? null) as Value;
  }
  const value = or();
  if (position !== tokens.length) throw new Error(`unread tokens in ${source}`);
  return value;
}

function template(source: string | boolean | undefined, context: Context): Value {
  if (source === undefined) return true;
  if (typeof source === 'boolean') return source;
  const whole = /^\s*\$\{\{([\s\S]*)\}\}\s*$/u.exec(source);
  if (whole && !whole[1].includes('}}')) return evaluate(whole[1], context);
  if (!source.includes('${{')) return source;
  return source.replace(/\$\{\{([\s\S]*?)\}\}/gu, (_, expression) => String(evaluate(expression, context)));
}
const condition = (source: string | undefined, context: Context) => truthy(template(source, context));

// ---- Events, as GitHub would deliver them. ----
const REPO = 'Unson-LLC/brainbase';
function event(name: 'mainPush' | 'developPush' | 'pullRequest' | 'forkPullRequest' | 'dispatch', extra: { deploy?: boolean; sync?: boolean; runId?: number; ref?: string } = {}): Context {
  const runId = extra.runId ?? 100;
  const base = { repository: REPO, run_id: String(runId), run_attempt: '1', sha: 'f'.repeat(40) };
  if (name === 'mainPush') return { github: { ...base, event_name: 'push', ref: 'refs/heads/main' }, inputs: {} };
  if (name === 'developPush') return { github: { ...base, event_name: 'push', ref: 'refs/heads/develop' }, inputs: {} };
  if (name === 'dispatch') {
    return { github: { ...base, event_name: 'workflow_dispatch', ref: extra.ref ?? 'refs/heads/main' }, inputs: { deploy: extra.deploy ?? false, sync_service_jwt: extra.sync ?? false } };
  }
  const head = name === 'forkPullRequest' ? 'someone/brainbase' : REPO;
  return { github: { ...base, event_name: 'pull_request', ref: 'refs/pull/1208/merge', event: { pull_request: { head: { repo: { full_name: head } } } } }, inputs: {} };
}

/** Which jobs and secret-reading steps a run reaches, given the classify output. */
function reach(context: Context, pages: string | null, validateResult = 'success') {
  const withNeeds = { ...context, needs: { classify: { outputs: { pages, reason: 'r' } }, 'validate-and-publish': { result: validateResult, outputs: { sha: 'a'.repeat(40), branch: 'main', digest: 'd' } } } };
  const ran = Object.fromEntries(Object.entries(jobs).map(([name, job]) => [name, condition(job.if, withNeeds)]));
  const secretSteps: string[] = [];
  for (const [name, job] of Object.entries(jobs)) {
    if (!ran[name]) continue;
    for (const step of job.steps) {
      const text = JSON.stringify(step);
      // In the deploy job, steps after the newer-candidate check run only when it says write; assume it does.
      const stepContext = { ...withNeeds, steps: { newer: { outputs: { write: 'true' } }, published: { outputs: { write: 'true' } }, pack: { outcome: 'success' } } };
      if (text.includes('secrets.') && condition(step.if, stepContext)) secretSteps.push(`${name}/${step.name}`);
    }
  }
  const deploy = jobs['deploy-pages'].concurrency!;
  return {
    ran,
    secretSteps,
    workflowGroup: String(template(workflow.concurrency.group, context)),
    workflowCancels: truthy(template(workflow.concurrency['cancel-in-progress'], context)),
    deployGroup: String(template(deploy.group, withNeeds)),
    deployCancels: truthy(template(deploy['cancel-in-progress'], withNeeds)),
    deployQueue: deploy.queue
  };
}

// GitHub concurrency for one group: cancel-in-progress cancels the running and
// pending entries; otherwise `queue: max` appends, and without it a new entry
// replaces the pending one. A queue runs in the order entries arrived.
type Entry = { id: string; group: string; cancel: boolean; queueMax: boolean };
function simulate(arrivals: Entry[]) {
  const state = new Map<string, { running: string | null; pending: string[] }>();
  const cancelled: string[] = [];
  for (const entry of arrivals) {
    const group = state.get(entry.group) ?? { running: null, pending: [] };
    if (entry.cancel) {
      if (group.running) cancelled.push(group.running);
      cancelled.push(...group.pending);
      group.running = entry.id;
      group.pending = [];
    } else if (!group.running) {
      group.running = entry.id;
    } else if (entry.queueMax) {
      group.pending.push(entry.id);
    } else {
      cancelled.push(...group.pending);
      group.pending = [entry.id];
    }
    state.set(entry.group, group);
  }
  return { cancelled, state };
}

// ---- Manifests ----
function pkg(version: string, extra: Record<string, unknown> = {}) {
  return `${JSON.stringify({ name: '@unson/brainbase-mcp', version, license: 'MIT', description: 'Brainbase', ...extra }, null, 2)}\n`;
}
function lock(version: string, rootVersion = version, dependency = '1.0.0') {
  return `${JSON.stringify({
    name: '@unson/brainbase-mcp',
    version,
    lockfileVersion: 3,
    requires: true,
    packages: { '': { name: '@unson/brainbase-mcp', version: rootVersion, license: 'MIT' }, 'node_modules/a': { version: dependency } }
  }, null, 2)}\n`;
}
const base = {
  'package.json': pkg('0.52.6'),
  'package-lock.json': lock('0.52.6'),
  'docs/manual/guide/status.md': fixture('status.before.md'),
  'docs/manual/reference/version-history.md': fixture('version-history.before.md'),
  'docs/manual/guide/architecture.md': '# システム構成\n\n本文\n',
  'src/index.ts': 'export const value = 1;\n'
};
const versionBump = { 'package.json': pkg('0.52.7'), 'package-lock.json': lock('0.52.7') };
const manuals1207 = {
  'docs/manual/guide/status.md': fixture('status.after.md'),
  'docs/manual/reference/version-history.md': fixture('version-history.after.md')
};
const candidateLine = fixture('status.after.md').replace('## Candidate — v0.52.7（npm公開前）\n', '## Candidate — v0.52.7（npm公開前）\n\n運用の注意を1行足す。\n');

function rangeOf(after: Record<string, string>, before: Record<string, string> = base) {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return {
    files: paths.filter((path) => before[path] !== after[path]).map((path) => ({ path, before: before[path] ?? null, after: after[path] ?? null })),
    manifests: {
      before: [before['package.json'] ?? null, before['package-lock.json'] ?? null] as [string | null, string | null],
      after: [after['package.json'] ?? null, after['package-lock.json'] ?? null] as [string | null, string | null]
    }
  };
}

describe('classifyRange: only the three version fields make a push npm-only', () => {
  const cases: Array<[string, Record<string, string>, string]> = [
    ['the three version fields only, going up', { ...base, ...versionBump }, 'npm-only'],
    ['a prerelease going up', { ...base, 'package.json': pkg('0.52.7-rc.1'), 'package-lock.json': lock('0.52.7-rc.1') }, 'npm-only'],
    ['a prerelease below the current release', { ...base, 'package.json': pkg('0.52.6-rc.1'), 'package-lock.json': lock('0.52.6-rc.1') }, 'stopped'],
    ['ordinary docs', { ...base, 'docs/manual/guide/architecture.md': '# システム構成\n\n更新\n' }, 'write'],
    ['#1207 as it is (manuals and version)', { ...base, ...versionBump, ...manuals1207 }, 'write'],
    ['the manuals first, without the version', { ...base, ...manuals1207 }, 'write'],
    ['one line inside the Candidate section, with the version', { ...base, ...versionBump, ...manuals1207, 'docs/manual/guide/status.md': candidateLine }, 'write'],
    ['a dependency only', { ...base, 'package-lock.json': lock('0.52.6', '0.52.6', '1.0.1') }, 'write'],
    ['a dependency with the version', { ...base, 'package.json': pkg('0.52.7'), 'package-lock.json': lock('0.52.7', '0.52.7', '1.0.1') }, 'write'],
    ['the description with the version', { ...base, 'package.json': pkg('0.52.7', { description: 'changed' }), 'package-lock.json': lock('0.52.7') }, 'write'],
    ['another manifest field', { ...base, 'package.json': pkg('0.52.6', { scripts: { x: 'y' } }) }, 'write'],
    ['mixed with source code', { ...base, ...versionBump, 'src/index.ts': 'export const value = 2;\n' }, 'write'],
    ['formatting only', { ...base, 'package.json': pkg('0.52.6').replace(/\n {2}/gu, '\n    ') }, 'write'],
    ['package.json without the lock', { ...base, 'package.json': pkg('0.52.7') }, 'stopped'],
    ['the lock root left behind', { ...base, 'package.json': pkg('0.52.7'), 'package-lock.json': lock('0.52.7', '0.52.6') }, 'stopped'],
    ['a version going down', { ...base, 'package.json': pkg('0.52.5'), 'package-lock.json': lock('0.52.5') }, 'stopped'],
    ['a manifest that is not JSON', { ...base, ...versionBump, 'package-lock.json': '{ broken' }, 'stopped'],
    ['a manifest that is deleted', { ...base, ...versionBump, 'package-lock.json': undefined as unknown as string }, 'stopped'],
    ['a version that is not semver', { ...base, 'package.json': pkg('next'), 'package-lock.json': lock('next') }, 'stopped'],
    ['a docs push on top of disagreeing manifests', { ...base, 'docs/manual/guide/architecture.md': 'x\n' }, 'write']
  ];
  for (const [name, after, expected] of cases) {
    it(`${name} -> ${expected}`, () => {
      const files = Object.fromEntries(Object.entries(after).filter(([, value]) => value !== undefined));
      expect(classifyRange(rangeOf(files)).pages).toBe(expected);
    });
  }

  it('stops when the previous manifests already disagree', () => {
    const before = { ...base, 'package-lock.json': lock('0.52.6', '0.52.5') };
    expect(classifyRange(rangeOf({ ...before, 'docs/manual/guide/architecture.md': 'x\n' }, before)).pages).toBe('stopped');
  });
});

describe('the workflow conditions for each event (evaluated from the workflow file)', () => {
  it('a normal main push validates and reaches the deploy job in the shared production queue', () => {
    const run = reach(event('mainPush'), 'write');
    expect(run.ran).toEqual({ classify: true, 'validate-and-publish': true, 'pages-write-stopped': false, 'deploy-pages': true });
    expect(run.deployGroup).toBe('brainbase-public-docs-production-pages');
    expect(run.deployCancels).toBe(false);
    expect(run.deployQueue).toBe('max');
    expect(run.workflowGroup).toBe('brainbase-public-docs-run-100');
    expect(run.workflowCancels).toBe(false);
  });

  it('an npm-only main push validates, never reaches the deploy job, a secret, or the production queue', () => {
    const run = reach(event('mainPush', { runId: 200 }), 'npm-only');
    expect(run.ran).toEqual({ classify: true, 'validate-and-publish': true, 'pages-write-stopped': false, 'deploy-pages': false });
    expect(run.secretSteps).toEqual([]);
    expect(run.deployGroup).toBe('brainbase-public-docs-no-write-200-1');
    expect(run.workflowGroup).toBe('brainbase-public-docs-run-200');
  });

  it('a push whose range cannot be read stops the write in its own job and keeps validation separate', () => {
    const run = reach(event('mainPush'), 'stopped');
    expect(run.ran).toEqual({ classify: true, 'validate-and-publish': true, 'pages-write-stopped': true, 'deploy-pages': false });
    expect(run.secretSteps).toEqual([]);
    const stop = stepOf('pages-write-stopped', 'Report the stopped write and the manual route').run ?? '';
    expect(stop).toContain('gh workflow run docs-cloudflare-pages.yml --ref main -f deploy=true');
    expect(stop).toContain('Its result is separate from this stop');
  });

  it('a failed classify job or failed validation does not reach the deploy job', () => {
    expect(reach(event('mainPush'), null).ran['deploy-pages']).toBe(false);
    expect(reach(event('mainPush'), 'write', 'failure').ran['deploy-pages']).toBe(false);
  });

  it('pull requests and develop pushes validate only and keep cancelling their own older run', () => {
    for (const [name, group] of [['pullRequest', 'refs/pull/1208/merge'], ['developPush', 'refs/heads/develop']] as const) {
      const run = reach(event(name), 'none');
      expect(run.ran['validate-and-publish']).toBe(true);
      expect(run.ran['deploy-pages']).toBe(false);
      expect(run.secretSteps).toEqual([]);
      expect(run.workflowGroup).toBe(`brainbase-public-docs-${group}`);
      expect(run.workflowCancels).toBe(true);
    }
  });

  it('a pull request from a fork runs no job', () => {
    const run = reach(event('forkPullRequest'), null);
    expect(Object.values(run.ran).some(Boolean)).toBe(false);
  });

  it('a manual run without deploy validates only; with deploy it writes main through the same queue', () => {
    const verify = reach(event('dispatch'), 'none');
    expect(verify.ran['deploy-pages']).toBe(false);
    expect(verify.secretSteps).toEqual([]);
    const deploy = reach(event('dispatch', { deploy: true }), 'write');
    expect(deploy.ran['deploy-pages']).toBe(true);
    expect(deploy.deployGroup).toBe('brainbase-public-docs-production-pages');
    expect(deploy.workflowCancels).toBe(false);
  });

  it('the Worker secret sync keeps its explicit input and account check, and runs only in a manual run', () => {
    const sync = reach(event('dispatch', { sync: true }), 'none');
    expect(sync.secretSteps).toEqual(['validate-and-publish/Validate bounded Worker secret target', 'validate-and-publish/Sync and verify Worker service token']);
    expect(stepOf('validate-and-publish', 'Validate bounded Worker secret target').run).toContain('test "$CLOUDFLARE_ACCOUNT_ID" = "$EXPECTED_ACCOUNT_ID"');
    for (const name of ['mainPush', 'developPush', 'pullRequest'] as const) {
      expect(reach(event(name), 'write').secretSteps.filter((step) => step.includes('Worker'))).toEqual([]);
    }
  });

  it('only the deploy job reads the Cloudflare deploy secrets', () => {
    const run = reach(event('mainPush'), 'write');
    expect(run.secretSteps).toEqual([
      'deploy-pages/Require Cloudflare deployment credentials',
      'deploy-pages/Confirm Cloudflare Pages production branch',
      'deploy-pages/Deploy verified build to Cloudflare Pages'
    ]);
    expect(workflow.permissions).toEqual({ contents: 'read' });
  });

  it('the deploy job writes only the validated pack of the pinned commit and reads it back', () => {
    const deploy = jobs['deploy-pages'];
    expect(deploy.steps.map((step) => step.name)).toEqual([
      'Check out the validated commit',
      'Set up Node.js',
      'Download the validated site',
      'Check the site comes from this run, attempt and commit',
      'Stop when main holds a later Pages change',
      'Stop unless the build descends from the published build',
      'Require Cloudflare deployment credentials',
      'Confirm Cloudflare Pages production branch',
      'Deploy verified build to Cloudflare Pages',
      'Read back the public site'
    ]);
    expect(stepOf('deploy-pages', 'Check out the validated commit').with?.ref).toBe('${{ needs.validate-and-publish.outputs.sha }}');
    expect(stepOf('deploy-pages', 'Download the validated site').with?.name).toBe('docs-site-${{ github.run_id }}-${{ github.run_attempt }}');
    expect(stepOf('deploy-pages', 'Check the site comes from this run, attempt and commit').run).toContain('--digest "${{ needs.validate-and-publish.outputs.digest }}"');
    expect(stepOf('deploy-pages', 'Deploy verified build to Cloudflare Pages').with?.command).toBe(
      'pages deploy docs/.vitepress/dist --project-name=brainbase --branch=main --commit-hash=${{ needs.validate-and-publish.outputs.sha }} --commit-dirty=true'
    );
    expect(stepOf('deploy-pages', 'Read back the public site').env?.EXPECTED_BUILD_SHA).toBe('${{ needs.validate-and-publish.outputs.sha }}');
    expect(stepOf('deploy-pages', 'Stop unless the build descends from the published build').if).toBe("${{ steps.newer.outputs.write == 'true' }}");
    for (const name of ['Require Cloudflare deployment credentials', 'Confirm Cloudflare Pages production branch', 'Deploy verified build to Cloudflare Pages', 'Read back the public site']) {
      expect(stepOf('deploy-pages', name).if).toBe("${{ steps.newer.outputs.write == 'true' && steps.published.outputs.write == 'true' }}");
    }
    expect(workflowText).not.toMatch(/docs-pages-ledger|Record Pages write intent|--order|published-url/u);
  });

  it('the validation job pins the commit, builds it, and packs that build only for a possible write', () => {
    const validate = jobs['validate-and-publish'];
    expect(validate.steps.filter((step) => step.uses?.startsWith('actions/checkout@'))).toHaveLength(1);
    expect(stepOf('validate-and-publish', 'Check out repository').with?.ref).toBe(
      "${{ github.event_name == 'workflow_dispatch' && 'main' || github.event_name == 'push' && github.sha || github.ref }}"
    );
    expect(stepOf('validate-and-publish', 'Build VitePress site').env).toEqual({
      CF_PAGES_COMMIT_SHA: '${{ steps.identity.outputs.sha }}',
      CF_PAGES_BRANCH: '${{ steps.identity.outputs.branch }}'
    });
    const pack = stepOf('validate-and-publish', 'Pack the validated site for the deploy job');
    expect(condition(pack.if, event('mainPush'))).toBe(true);
    expect(condition(pack.if, event('dispatch', { deploy: true }))).toBe(true);
    expect(condition(pack.if, event('dispatch'))).toBe(false);
    expect(condition(pack.if, event('pullRequest'))).toBe(false);
    expect(condition(pack.if, event('developPush'))).toBe(false);
  });

  it('the footer, both order checks, the deploy and the readback all use the checked-out SHA, never the event SHA', () => {
    const checkedOut = '${{ needs.validate-and-publish.outputs.sha }}';
    expect(jobs['validate-and-publish'].outputs).toMatchObject({ sha: '${{ steps.identity.outputs.sha }}' });
    expect(stepOf('validate-and-publish', 'Build VitePress site').env?.CF_PAGES_COMMIT_SHA).toBe('${{ steps.identity.outputs.sha }}');
    expect(stepOf('deploy-pages', 'Stop when main holds a later Pages change').env?.BUILD_SHA).toBe(checkedOut);
    expect(stepOf('deploy-pages', 'Stop unless the build descends from the published build').env?.BUILD_SHA).toBe(checkedOut);
    expect(stepOf('deploy-pages', 'Read back the public site').env?.EXPECTED_BUILD_SHA).toBe(checkedOut);
    // github.sha is read only to choose a push checkout, to check that checkout, and to classify the pushed range.
    const uses = [...workflowText.matchAll(/^.*github\.sha.*$/gmu)].map((match) => match[0].trim());
    expect(uses).toEqual([
      'ref: ${{ github.sha }}',
      'PUSHED_SHA: ${{ github.sha }}',
      "ref: ${{ github.event_name == 'workflow_dispatch' && 'main' || github.event_name == 'push' && github.sha || github.ref }}",
      'EVENT_SHA: ${{ github.sha }}'
    ]);
  });
});

describe('timelines: A is a normal docs write, B an npm-only push', () => {
  function entries(id: string, run: ReturnType<typeof reach>, level: 'workflow' | 'deploy'): Entry[] {
    if (level === 'workflow') return [{ id, group: run.workflowGroup, cancel: run.workflowCancels, queueMax: false }];
    // GitHub may evaluate a job's concurrency before its `if`, so B's group is checked even though B's deploy job is skipped.
    return [{ id, group: run.deployGroup, cancel: run.deployCancels, queueMax: run.deployQueue === 'max' }];
  }

  it('B arriving while A writes or waits cancels nothing and displaces nothing', () => {
    const A = reach(event('mainPush', { runId: 1 }), 'write');
    const A2 = reach(event('mainPush', { runId: 2 }), 'write');
    const B = reach(event('mainPush', { runId: 3 }), 'npm-only');
    for (const level of ['workflow', 'deploy'] as const) {
      const { cancelled, state } = simulate([...entries('A', A, level), ...entries('A2', A2, level), ...entries('B', B, level)]);
      expect(cancelled, level).toEqual([]);
      if (level === 'deploy') expect(state.get('brainbase-public-docs-production-pages')).toEqual({ running: 'A', pending: ['A2'] });
    }
    expect(B.ran['deploy-pages']).toBe(false);
    expect(B.secretSteps).toEqual([]);
  });

  it('the legacy workflow lets B cancel A while A writes (the defect this change removes)', () => {
    const legacy = (runId: number) => {
      const context = event('mainPush', { runId });
      return { id: String(runId), group: String(template(LEGACY_CONCURRENCY.group, context)), cancel: LEGACY_CONCURRENCY['cancel-in-progress'], queueMax: false };
    };
    expect(simulate([legacy(1), legacy(3)]).cancelled).toEqual(['1']);
  });

  it('normal writes queue one after another in arrival order, not push order', () => {
    const older = reach(event('mainPush', { runId: 10 }), 'write');
    const newer = reach(event('mainPush', { runId: 11 }), 'write');
    // The newer push finishes validation first and enters the queue first.
    const { cancelled, state } = simulate([...entries('newer', newer, 'deploy'), ...entries('older', older, 'deploy')]);
    expect(cancelled).toEqual([]);
    expect(state.get('brainbase-public-docs-production-pages')).toEqual({ running: 'newer', pending: ['older'] });
    // The older build then stops at the later-change check below, so it cannot roll the site back.
  });
});

describe('the real step and CLIs against a temporary repository (no deploy)', () => {
  let repo: string;
  const shas: Record<string, string> = {};
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  function commit(name: string, files: Record<string, string | null>) {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) {
        rmSync(join(repo, path), { force: true });
        continue;
      }
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), content);
    }
    git('add', '-A', '--', '.', ':!scripts', ':!.out');
    git('commit', '-q', '--allow-empty', '-m', name);
    shas[name] = git('rev-parse', 'HEAD');
  }
  function bash(run: string, env: Record<string, string>, checkout: string) {
    git('checkout', '-q', '--detach', checkout);
    const out = join(repo, '.out');
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'output'), '');
    writeFileSync(join(out, 'summary'), '');
    const result = spawnSync('bash', ['-e', '-c', run], {
      cwd: repo,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: repo, GITHUB_OUTPUT: join(out, 'output'), GITHUB_STEP_SUMMARY: join(out, 'summary'), MANUAL_DEPLOY: '', BEFORE_SHA: '', PUSHED_SHA: '', ...env }
    });
    const outputs = Object.fromEntries(readFileSync(join(out, 'output'), 'utf8').trim().split('\n').filter(Boolean).map((line) => line.split(/=(.*)/su).slice(0, 2)));
    return { status: result.status, outputs, stderr: result.stderr };
  }
  const push = (before: string, after: string) => ({ EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', BEFORE_SHA: before, PUSHED_SHA: after });
  const decide = (before: string, after: string, checkout = after) => bash(decideRun, push(before, after), checkout);
  const legacy = (before: string, after: string) => bash(legacyDecideRun, push(before, after), after).outputs.should_deploy;
  const newer = (build: string, main: string) => {
    git('update-ref', 'refs/remotes/origin/main', main);
    return bash('node scripts/docs-deploy-decision.mjs newer --build "$BUILD_SHA" --main refs/remotes/origin/main', { BUILD_SHA: build }, build);
  };

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'docs-deploy-decision-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'docs deploy decision test');
    git('config', 'commit.gpgsign', 'false');
    cpSync(join(repoRoot, 'scripts'), join(repo, 'scripts'), { recursive: true });
    commit('base', base);
    commit('A', { 'docs/manual/guide/architecture.md': '# システム構成\n\nA\n' });
    commit('srcAfterA', { 'src/index.ts': 'export const value = 3;\n' });
    git('checkout', '-q', '--detach', shas.A);
    commit('B', versionBump);
    commit('srcAfterB', { 'src/index.ts': 'export const value = 2;\n' });
    commit('C', { 'docs/manual/guide/architecture.md': '# システム構成\n\nC\n' });
    commit('candidate', { ...manuals1207, 'docs/manual/guide/status.md': candidateLine, 'package.json': pkg('0.52.8'), 'package-lock.json': lock('0.52.8') });
    commit('deps', { 'package-lock.json': lock('0.52.8', '0.52.8', '1.0.1') });
    commit('description', { 'package.json': pkg('0.52.8', { description: 'changed' }) });
    commit('mixed', { 'package.json': pkg('0.52.9', { description: 'changed' }), 'package-lock.json': lock('0.52.9', '0.52.9', '1.0.1'), 'src/index.ts': 'export const value = 9;\n' });
    commit('inconsistent', { 'package.json': pkg('0.53.0') });
    commit('B2', { 'package.json': pkg('0.53.1', { description: 'changed' }), 'package-lock.json': lock('0.53.1', '0.53.1', '1.0.1') });
    git('checkout', '-q', '--detach', shas.A);
    commit('docsChange', { 'docs/manual/guide/architecture.md': '# システム構成\n\nC2\n' });
    commit('docsRevert', { 'docs/manual/guide/architecture.md': '# システム構成\n\nA\n' });
    git('checkout', '-q', '--detach', shas.A);
    commit('versionAndSrc', { 'package.json': pkg('0.52.7'), 'package-lock.json': lock('0.52.7'), 'src/runtime.txt': 'runtime\n' });
    git('checkout', '-q', '--detach', shas.A);
    commit('side', { 'docs/manual/guide/architecture.md': '# システム構成\n\nside\n' });
    git('checkout', '-q', '--detach', shas.srcAfterA);
    git('merge', '-q', '--no-ff', '-m', 'merge side', shas.side);
    shas.mergedSide = git('rev-parse', 'HEAD');
    git('checkout', '-q', '--orphan', 'unrelated');
    commit('orphan', base);
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('classifies each push with the real Decide step, and shows what the legacy step did', () => {
    const rows = [
      ['normal docs', 'base', 'A', 'write'],
      ['npm-only', 'A', 'B', 'npm-only'],
      ['a line inside the Candidate section with a version', 'C', 'candidate', 'write'],
      ['a dependency only', 'candidate', 'deps', 'write'],
      ['a manifest field other than the version', 'deps', 'description', 'write'],
      ['mixed', 'description', 'mixed', 'write'],
      ['manifests that disagree', 'mixed', 'inconsistent', 'stopped']
    ] as const;
    for (const [label, before, after, expected] of rows) {
      const result = decide(shas[before], shas[after]);
      expect(result.status, `${label}: ${result.stderr}`).toBe(0);
      expect(result.outputs.pages, label).toBe(expected);
      // The legacy step deployed every main push, the npm-only one included.
      expect(legacy(shas[before], shas[after]), label).toBe('true');
    }
  });

  it('stops the write when the range cannot be read, and prints the manual route', () => {
    for (const [label, before, after, checkout] of [
      ['no previous commit', ZERO_SHA, shas.A, shas.A],
      ['a previous commit outside the history', shas.orphan, shas.A, shas.A],
      ['a checkout that is not the pushed SHA', shas.A, shas.B, shas.A]
    ]) {
      const result = decide(before, after, checkout);
      expect(result.status, label).toBe(0);
      expect(result.outputs.pages, label).toBe('stopped');
      expect(result.stderr, label).toContain('gh workflow run docs-cloudflare-pages.yml --ref main -f deploy=true');
    }
  });

  it('develop, pull request and manual runs decide without reading the repository', () => {
    const none = bash(decideRun, { EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/develop' }, shas.A);
    expect(none.outputs.pages).toBe('none');
    expect(bash(decideRun, { EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/1/merge' }, shas.A).outputs.pages).toBe('none');
    expect(bash(decideRun, { EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/develop', MANUAL_DEPLOY: 'false' }, shas.A).outputs.pages).toBe('none');
    expect(bash(decideRun, { EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', MANUAL_DEPLOY: 'true' }, shas.A).outputs.pages).toBe('write');
  });

  it('A still writes when only an npm-only push followed it on main', () => {
    const result = newer(shas.A, shas.B);
    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs.write).toBe('true');
    expect(newer(shas.A, shas.A).outputs.write).toBe('true');
  });

  it('A still writes when main only gained pushes outside the Pages paths (src only), with or without an npm-only push', () => {
    const srcOnly = newer(shas.A, shas.srcAfterA);
    expect(srcOnly.status, srcOnly.stderr).toBe(0);
    expect(srcOnly.outputs.write).toBe('true');
    const npmThenSrc = newer(shas.A, shas.srcAfterB);
    expect(npmThenSrc.status, npmThenSrc.stderr).toBe(0);
    expect(npmThenSrc.outputs.write).toBe('true');
  });

  it('an older build that runs after a later Pages change stops visibly, never writes over it, and points to the manual route', () => {
    // C entered the queue first; A runs last and must not roll the site back,
    // and must not assume that C's run wrote.
    const result = newer(shas.A, shas.C);
    expect(result.status).toBe(3);
    expect(result.outputs.write).toBe('false');
    expect(result.stderr).toContain('later Pages change');
    expect(result.stderr).toContain('gh workflow run docs-cloudflare-pages.yml --ref main -f deploy=true');
  });

  it('an older build stops after a later docs change and its revert, though the net diff is empty', () => {
    expect(git('diff', '--name-only', shas.A, shas.docsRevert)).toBe('');
    const result = newer(shas.A, shas.docsRevert);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain(shas.docsChange);
  });

  it('reads a later commit with the version fields and src/ the same way as the classify job: a write that stops the older build', () => {
    const entrance = decide(shas.A, shas.versionAndSrc);
    expect(entrance.outputs.pages).toBe('write');
    const later = newer(shas.A, shas.versionAndSrc);
    expect(later.status).toBe(3);
    expect(later.stderr).toContain(shas.versionAndSrc);
  });

  it('stops when the range from the build cannot be closed on the first-parent history of main', () => {
    // The build is a commit of a merged side branch: the first tracked commit's first parent is not the build.
    const result = newer(shas.side, shas.mergedSide);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain('is not the first parent');
  });

  it('a re-run of an old candidate stops once main holds later docs', () => {
    expect(newer(shas.base, shas.description).status).toBe(3);
  });

  // The public site footer, as buildMarker writes it.
  const site = (sha: string, branch = 'main') => `<footer><p>${buildMarker({ sha, branch })}2026-12-11</p></footer>`;
  const checkoutAt = (sha: string) => git('checkout', '-q', '--detach', sha);

  describe('one SHA from checkout to readback, in the four ways a run starts', () => {
    it('a normal push: builds the pushed SHA, and writes over the older published build', () => {
      expect(decide(shas.srcAfterB, shas.C).outputs.pages).toBe('write');
      checkoutAt(shas.C);
      const identity = pinIdentity(repo, { eventName: 'push', eventSha: shas.C, eventRef: 'refs/heads/main', refName: 'main' });
      expect(identity).toEqual({ sha: shas.C, branch: 'main' });
      expect(newer(identity.sha, shas.C).outputs.write).toBe('true');
      expect(publishedOrder(repo, { build: identity.sha, html: site(shas.A) })).toMatchObject({ write: true });
      expect(publishedOrder(repo, { build: identity.sha, html: site(shas.C) })).toMatchObject({ write: true });
    });

    it('a manual run on the latest main: the footer shows the checked-out main, not the SHA the event recorded', () => {
      expect(bash(decideRun, { EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', MANUAL_DEPLOY: 'true' }, shas.C).outputs.pages).toBe('write');
      git('update-ref', 'refs/remotes/origin/main', shas.C);
      checkoutAt(shas.C);
      // A re-run of an earlier dispatch keeps its old event SHA (A); main has moved to C.
      const identity = pinIdentity(repo, { eventName: 'workflow_dispatch', eventSha: shas.A, eventRef: 'refs/heads/main', refName: 'main' });
      expect(identity).toEqual({ sha: shas.C, branch: 'main' });
      expect(buildMarker(identity)).toContain(shas.C.slice(0, 12));
      expect(buildMarker(identity)).not.toContain(shas.A.slice(0, 12));
      expect(newer(identity.sha, shas.C).outputs.write).toBe('true');
      expect(publishedOrder(repo, { build: identity.sha, html: site(shas.A) })).toMatchObject({ write: true });
    });

    it('a re-run of an old push event: builds the old SHA and never replaces the newer published build', () => {
      // The re-run classifies its own old range as before, then the deploy job stops it.
      expect(decide(shas.base, shas.A).outputs.pages).toBe('write');
      checkoutAt(shas.A);
      const identity = pinIdentity(repo, { eventName: 'push', eventSha: shas.A, eventRef: 'refs/heads/main', refName: 'main' });
      expect(identity.sha).toBe(shas.A);
      expect(newer(identity.sha, shas.C).status).toBe(3);
      const order = publishedOrder(repo, { build: identity.sha, html: site(shas.C) });
      expect(order.write).toBeNull();
      expect(order.reason).toContain('older than the published build');
      // Even when main itself was rewound, the published build still stops it.
      expect(newer(identity.sha, shas.A).outputs.write).toBe('true');
      expect(publishedOrder(repo, { build: identity.sha, html: site(shas.C) }).write).toBeNull();
    });

    it('a dispatch from develop: a deploy stops in the classify job, and no build of develop is pinned as main', () => {
      const stopped = bash(decideRun, { EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/develop', MANUAL_DEPLOY: 'true' }, shas.A);
      expect(stopped.status).toBe(0);
      expect(stopped.outputs.pages).toBe('stopped');
      expect(stopped.outputs.reason).toContain('refs/heads/develop');
      expect(stopped.stderr).toContain('--ref main -f deploy=true');
      expect(reach(event('dispatch', { deploy: true, ref: 'refs/heads/develop' }), 'stopped').ran).toMatchObject({ 'pages-write-stopped': true, 'deploy-pages': false });
      git('update-ref', 'refs/remotes/origin/main', shas.C);
      checkoutAt(shas.side);
      expect(() => pinIdentity(repo, { eventName: 'workflow_dispatch', eventSha: shas.side, eventRef: 'refs/heads/develop', refName: 'develop' })).toThrow(/not main at run time/u);
      // A build that diverged from the published build is not written either.
      expect(publishedOrder(repo, { build: shas.side, html: site(shas.C) }).reason).toContain('does not descend from the published build');
    });
  });

  it('stops the write when the published build cannot be known exactly', () => {
    const cases: Array<[string, string | null, string]> = [
      ['an unreadable site', null, 'cannot be read'],
      ['no footer', '<p>no footer</p>', 'no build marker'],
      ['two footers', site(shas.A) + site(shas.C), 'several build markers'],
      ['a build of develop', site(shas.A, 'develop'), 'not main'],
      ['a commit this checkout does not hold', site('1234567890ab' + '0'.repeat(28)), 'not a single commit']
    ];
    for (const [label, html, reason] of cases) {
      const order = publishedOrder(repo, { build: shas.C, html });
      expect(order.write, label).toBeNull();
      expect(order.reason, label).toContain(reason);
    }
    expect(publishedOrder(repo, { build: 'HEAD', html: site(shas.A) }).write).toBeNull();
  });

  it('keeps the later-change check on the same paths that start a Pages run', () => {
    const push = (yaml.load(workflowText) as { on: { push: { paths: string[] } } }).on.push.paths;
    expect(PAGES_PUSH_PATHS).toEqual(push);
  });

  it('stops before the write when the commits after the build cannot be read exactly', () => {
    const notOnMain = newer(shas.orphan, shas.A);
    expect(notOnMain.status).toBe(3);
    expect(notOnMain.stderr).toContain('-f deploy=true');
    const inconsistent = newer(shas.mixed, shas.inconsistent);
    expect(inconsistent.status).toBe(3);
  });
});

describe('the site pack between the validation and deploy jobs', () => {
  let dir: string;
  const sha = 'a'.repeat(40);
  const identity = { sha, branch: 'main' };
  const run = { repository: REPO, runId: '100', runAttempt: '1' };
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'docs-site-pack-'));
    mkdirSync(join(dir, 'dist/guide'), { recursive: true });
    writeFileSync(join(dir, 'dist/index.html'), `<footer>Build ${sha.slice(0, 12)} · main · 2026</footer>`);
    writeFileSync(join(dir, 'dist/guide/status.html'), '<p>status</p>');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('accepts only the pack of this run, attempt, repository, commit and digest', () => {
    const digest = packSite(join(dir, 'dist'), join(dir, 'pack'), identity, run);
    expect(digest).toBe(packSite(join(dir, 'dist'), join(dir, 'pack-again'), identity, run));
    const expected = { ...run, ...identity, digest };
    verifySite(join(dir, 'pack'), join(dir, 'out'), expected);
    expect(readFileSync(join(dir, 'out/guide/status.html'), 'utf8')).toBe('<p>status</p>');
    for (const [key, value] of [['runId', '101'], ['runAttempt', '2'], ['repository', 'someone/brainbase'], ['sha', 'b'.repeat(40)], ['branch', 'develop'], ['digest', '0'.repeat(64)]]) {
      expect(() => verifySite(join(dir, 'pack'), join(dir, `out-${key}`), { ...expected, [key]: value }), key).toThrow();
    }
  });

  it('unpacks only into an empty directory', () => {
    const digest = packSite(join(dir, 'dist'), join(dir, 'pack-busy'), identity, run);
    mkdirSync(join(dir, 'busy'), { recursive: true });
    writeFileSync(join(dir, 'busy/old.html'), 'left over');
    expect(() => verifySite(join(dir, 'pack-busy'), join(dir, 'busy'), { ...run, ...identity, digest })).toThrow(/not empty/u);
  });

  it('rejects a pack whose content changed after it was packed', () => {
    const digest = packSite(join(dir, 'dist'), join(dir, 'tampered'), identity, run);
    writeFileSync(join(dir, 'tampered/site.tar'), 'not the site');
    expect(() => verifySite(join(dir, 'tampered'), join(dir, 'out-tampered'), { ...run, ...identity, digest })).toThrow(/digest/u);
  });

  it('refuses to pack a site that shows another build', () => {
    expect(() => packSite(join(dir, 'dist'), join(dir, 'other'), { sha: 'b'.repeat(40), branch: 'main' }, run)).toThrow(/not b{12}/u);
    expect(() => checkDist(join(dir, 'dist'), { sha, branch: 'develop' })).toThrow();
  });
});
