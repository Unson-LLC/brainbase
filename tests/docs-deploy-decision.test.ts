import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classifyPushRange, withoutReleaseSections } from '../scripts/docs-deploy-decision.mjs';

// Item #1843: an npm release push must keep the full docs validation and must not
// redeploy Cloudflare Pages. Every other deploy decision stays as it was.
// The legacy step is the "Decide whether to deploy" step at main aeaa023
// (the base of the 0.52.7 release PR #1207, head 851fefc).

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(repoRoot, 'tests/fixtures/docs-deploy-decision');
const fixture = (name: string) => readFileSync(join(fixtureDir, name), 'utf8');
const LEGACY_BASE_SHA = 'aeaa02325ac2f0d1d0b80462fe83981f4a8f0011';
const ZERO_SHA = '0'.repeat(40);

type Workflow = { jobs: Record<string, { steps: Array<{ name?: string; if?: string; run?: string; uses?: string }> }> };
const workflowText = readFileSync(join(repoRoot, '.github/workflows/docs-cloudflare-pages.yml'), 'utf8');
const workflow = yaml.load(workflowText) as Workflow;
const steps = workflow.jobs['validate-and-publish'].steps;
const decideStep = steps.find((step) => step.name === 'Decide whether to deploy');
const legacyDecideRun = fixture('legacy-decide-step.sh');

function pkg(version: string, extra: Record<string, unknown> = {}) {
  return `${JSON.stringify({ name: '@unson/brainbase-mcp', version, license: 'MIT', ...extra }, null, 2)}\n`;
}
function lock(version: string, rootVersion = version) {
  return `${JSON.stringify({
    name: '@unson/brainbase-mcp',
    version,
    lockfileVersion: 3,
    requires: true,
    packages: { '': { name: '@unson/brainbase-mcp', version: rootVersion, license: 'MIT' }, 'node_modules/a': { version: '1.0.0' } }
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
const pr1207 = {
  ...versionBump,
  'docs/manual/guide/status.md': fixture('status.after.md'),
  'docs/manual/reference/version-history.md': fixture('version-history.after.md')
};

function rangeOf(after: Record<string, string>, before: Record<string, string> = base) {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return {
    files: paths
      .filter((path) => before[path] !== after[path])
      .map((path) => ({ path, before: before[path] ?? null, after: after[path] ?? null }))
  };
}

describe('classifyPushRange', () => {
  it('treats the #1207 diff (version bump plus the candidate and released sections) as release-only', () => {
    expect(classifyPushRange(rangeOf({ ...base, ...pr1207 })).kind).toBe('release-only');
  });

  it('treats a bare version bump as release-only', () => {
    expect(classifyPushRange(rangeOf({ ...base, ...versionBump })).kind).toBe('release-only');
  });

  it('keeps an ordinary docs change as a deploying change', () => {
    const range = rangeOf({ ...base, 'docs/manual/guide/architecture.md': '# システム構成\n\n更新した本文\n' });
    expect(classifyPushRange(range)).toMatchObject({ kind: 'other' });
  });

  it('keeps a release that also changes another docs page as a deploying change', () => {
    const range = rangeOf({ ...base, ...pr1207, 'docs/manual/guide/architecture.md': '# システム構成\n\n更新\n' });
    expect(classifyPushRange(range)).toMatchObject({ kind: 'other', reason: expect.stringContaining('architecture.md') });
  });

  it('keeps a release that also changes source code as a deploying change', () => {
    const range = rangeOf({ ...base, ...versionBump, 'src/index.ts': 'export const value = 2;\n' });
    expect(classifyPushRange(range).kind).toBe('other');
  });

  it('keeps a release that edits status text outside the two release sections as a deploying change', () => {
    const status = fixture('status.after.md').replace('境界表です。', '境界を示す表です。');
    const range = rangeOf({ ...base, ...pr1207, 'docs/manual/guide/status.md': status });
    expect(classifyPushRange(range)).toMatchObject({ kind: 'other', reason: expect.stringContaining('status.md') });
  });

  it('keeps a release that edits an older released section as a deploying change', () => {
    const history = fixture('version-history.after.md').replace('肩書を明示する', '肩書を表示する');
    const range = rangeOf({ ...base, ...pr1207, 'docs/manual/reference/version-history.md': history });
    expect(classifyPushRange(range).kind).toBe('other');
  });

  it('keeps a version bump that also changes dependencies as a deploying change', () => {
    const range = rangeOf({ ...base, ...versionBump, 'package.json': pkg('0.52.7', { dependencies: { a: '1.0.0' } }) });
    expect(classifyPushRange(range)).toMatchObject({ kind: 'other', reason: expect.stringContaining('more than its version') });
  });

  it('keeps a package.json change without a version change as a deploying change', () => {
    const range = rangeOf({ ...base, 'package.json': pkg('0.52.6', { description: 'x' }) });
    expect(classifyPushRange(range).kind).toBe('other');
  });

  it('does not deploy a version downgrade', () => {
    const range = rangeOf({ ...base, 'package.json': pkg('0.52.5'), 'package-lock.json': lock('0.52.5') });
    expect(classifyPushRange(range)).toMatchObject({ kind: 'indeterminate', reason: expect.stringContaining('not an increase') });
  });

  it('does not deploy when package.json and the lock disagree', () => {
    const range = rangeOf({ ...base, 'package.json': pkg('0.52.7'), 'package-lock.json': lock('0.52.8') });
    expect(classifyPushRange(range).kind).toBe('indeterminate');
    const split = rangeOf({ ...base, 'package.json': pkg('0.52.7'), 'package-lock.json': lock('0.52.7', '0.52.6') });
    expect(classifyPushRange(split).kind).toBe('indeterminate');
  });

  it('does not deploy when a version file is not valid JSON', () => {
    const range = rangeOf({ ...base, ...versionBump, 'package-lock.json': '{ broken' });
    expect(classifyPushRange(range).kind).toBe('indeterminate');
  });

  it('strips only the sections of the two release versions', () => {
    const text = '# t\n\n## Candidate — v1.0.1（npm公開前）\n\na\n\n## Released — v1.0.0（npm公開済み）\n\nb\n\n## Released — v0.9.0（npm公開済み）\n\nc\n';
    expect(withoutReleaseSections(text, ['1.0.0', '1.0.1'])).toBe('# t\n\n## Released — v0.9.0（npm公開済み）\n\nc\n');
    expect(withoutReleaseSections('## 10.0.0 — npm公開済み\n\nx\n', ['0.0.0'])).toBe('## 10.0.0 — npm公開済み\n\nx\n');
  });
});

describe('docs workflow deploy decision, legacy step versus this step (no deploy is performed)', () => {
  let repo: string;
  let server: Server;
  let siteUrl = '';
  let servedSha: string | null = null;
  const shas: Record<string, string> = {};

  function git(...args: string[]) {
    return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  }
  function commit(name: string, files: Record<string, string>) {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), content);
    }
    git('add', '-A', '--', '.', ':!scripts/docs-deploy-decision.mjs', ':!.github-output', ':!.summary');
    git('commit', '-q', '--allow-empty', '-m', name);
    shas[name] = git('rev-parse', 'HEAD');
  }
  function from(name: string) {
    git('checkout', '-q', '--detach', shas[name]);
  }
  // The public site prints `Build <12 hex> · main`, as docs/.vitepress/config.mjs writes it.
  function serve(name: string | null) {
    servedSha = name === null ? null : name.startsWith('raw:') ? name.slice(4) : shas[name];
  }
  function runStep(run: string, env: Record<string, string>, checkout?: string) {
    if (checkout) git('checkout', '-q', '--detach', checkout);
    const output = join(repo, '.github-output');
    writeFileSync(output, '');
    writeFileSync(join(repo, '.summary'), '');
    return new Promise<{ status: number | null; output: string; stderr: string }>((done) => {
      const child = spawn('bash', ['-e', '-c', run], {
        cwd: repo,
        env: { PATH: process.env.PATH ?? '', HOME: repo, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(repo, '.summary'), MANUAL_DEPLOY: '', BEFORE_SHA: '', PUSHED_SHA: '', PUBLISHED_URL: siteUrl, ...env }
      });
      let stderr = '';
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('close', (status) => done({ status, output: readFileSync(output, 'utf8').trim(), stderr }));
    });
  }
  async function bothSteps(env: Record<string, string>, checkout?: string) {
    const legacy = await runStep(legacyDecideRun, env, checkout);
    expect(legacy.status, legacy.stderr).toBe(0);
    const current = await runStep(decideStep?.run ?? '', env, checkout);
    return { legacy: legacy.output, current: current.status === 0 ? current.output : `failed:${current.output || 'no output'}` };
  }
  const push = (ref: string, before: string, after: string) => ({ EVENT_NAME: 'push', GITHUB_REF: ref, BEFORE_SHA: before, PUSHED_SHA: after });
  const mainPush = (before: string, after: string) => push('refs/heads/main', shas[before] ?? before, shas[after]);
  const docsEdit = (text: string) => ({ 'docs/manual/guide/architecture.md': `# システム構成\n\n${text}\n` });

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (servedSha === null) {
        response.writeHead(503).end('unavailable');
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html' }).end(`<footer>Build ${servedSha.slice(0, 12)} · main · Released under the MIT License.</footer>`);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    siteUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

    repo = mkdtempSync(join(tmpdir(), 'docs-deploy-decision-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'docs deploy decision test');
    git('config', 'commit.gpgsign', 'false');
    const script = join(repo, 'scripts/docs-deploy-decision.mjs');
    mkdirSync(dirname(script), { recursive: true });
    copyFileSync(join(repoRoot, 'scripts/docs-deploy-decision.mjs'), script);
    commit('base', base);
    commit('npmOnly', { ...base, ...versionBump });
    from('base');
    commit('pr1207', { ...base, ...pr1207 });
    from('base');
    commit('docs', { ...base, ...docsEdit('更新した本文') });
    from('base');
    commit('mixed', { ...base, ...pr1207, ...docsEdit('更新') });
    from('base');
    commit('unrelated', { ...base, 'src/index.ts': 'export const value = 2;\n' });
    // Z and A are ordinary docs pushes, B is the npm-only push right after A, C is a later docs push.
    from('base');
    commit('Z', { ...base, ...docsEdit('Z') });
    commit('A', { ...base, ...docsEdit('A') });
    commit('B', { ...base, ...docsEdit('A'), ...pr1207 });
    commit('C', { ...base, ...docsEdit('C'), ...pr1207 });
    git('checkout', '-q', '--orphan', 'other');
    commit('orphan', { ...base, ...pr1207 });
  });

  afterAll(async () => {
    await new Promise((done) => server.close(done));
    rmSync(repo, { recursive: true, force: true });
  });

  it('runs the legacy step taken verbatim from main at the release PR base', () => {
    const atBase = spawnSync('git', ['show', `${LEGACY_BASE_SHA}:.github/workflows/docs-cloudflare-pages.yml`], { cwd: repoRoot, encoding: 'utf8' });
    if (atBase.status === 0) {
      const legacy = yaml.load(atBase.stdout) as Workflow;
      const step = legacy.jobs['validate-and-publish'].steps.find((s) => s.name === 'Decide whether to deploy');
      expect(step?.run).toBe(legacyDecideRun);
    }
    expect(legacyDecideRun).toContain('SHOULD_DEPLOY=true');
    expect(decideStep?.run).toContain('node scripts/docs-deploy-decision.mjs --before "$BEFORE_SHA" --after "$PUSHED_SHA" --published-url "$PUBLISHED_URL"');
  });

  it('the #1207-equivalent push deployed before and is now held back', async () => {
    serve('base');
    expect(await bothSteps(mainPush('base', 'pr1207'), shas.pr1207)).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=false' });
    expect(readFileSync(join(repo, '.summary'), 'utf8')).toContain('Classification: release-only');
  });

  it('an npm-only push deployed before and is now held back', async () => {
    serve('base');
    expect(await bothSteps(mainPush('base', 'npmOnly'), shas.npmOnly)).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=false' });
  });

  it('ordinary, mixed and unrelated main pushes still deploy, without reading the site', async () => {
    serve(null);
    for (const name of ['docs', 'mixed', 'unrelated']) {
      expect(await bothSteps(mainPush('base', name), shas[name]), name).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=true' });
    }
  });

  // Reproduces the review finding on 5ec855f: both runs share one concurrency group, so B
  // cancels A while A runs, or replaces A while A waits behind Z. A never deploys.
  it('A docs then B npm-only: the event range alone would drop A', () => {
    const git2 = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
    const files = git2('diff', '--name-only', shas.A, shas.B).split('\n').filter(Boolean);
    const range = { files: files.map((path) => ({ path, before: git2('show', `${shas.A}:${path}`), after: git2('show', `${shas.B}:${path}`) })) };
    expect(classifyPushRange(range).kind).toBe('release-only');
  });

  it('A docs then B npm-only, A cancelled while running: B deploys and carries A', async () => {
    serve('Z');
    expect(await bothSteps(mainPush('A', 'B'), shas.B)).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=true' });
    expect(readFileSync(join(repo, '.summary'), 'utf8')).toContain(`Compared from: \`${shas.Z}\``);
  });

  it('A docs then B npm-only, A replaced while waiting behind Z: B deploys and carries A', async () => {
    serve('base');
    expect(await bothSteps(mainPush('A', 'B'), shas.B)).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=true' });
  });

  it('A docs deployed, then B npm-only: B is held back', async () => {
    serve('A');
    expect(await bothSteps(mainPush('A', 'B'), shas.B)).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=false' });
  });

  it('an npm-only run that starts after a newer docs deploy does not roll the site back', async () => {
    serve('C');
    expect(await bothSteps(mainPush('A', 'B'), shas.B)).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=false' });
    expect(readFileSync(join(repo, '.summary'), 'utf8')).toContain('Classification: superseded');
  });

  it('a release push with no previous commit is compared from the site', async () => {
    serve('base');
    expect(await bothSteps(mainPush(ZERO_SHA, 'pr1207'), shas.pr1207)).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=false' });
  });

  it('a release push that cannot be compared fails the step and does not deploy', async () => {
    const cases: Array<[string | null, Record<string, string>, string]> = [
      [null, mainPush('base', 'pr1207'), shas.pr1207],
      ['raw:abcdefabcdef0000000000000000000000000000', mainPush('base', 'pr1207'), shas.pr1207],
      ['orphan', mainPush('base', 'pr1207'), shas.pr1207],
      ['base', mainPush('base', 'pr1207'), shas.docs],
      ['base', mainPush('base', 'orphan'), shas.orphan]
    ];
    for (const [site, env, checkout] of cases) {
      serve(site);
      const result = await bothSteps(env, checkout);
      expect(result.legacy, JSON.stringify(env)).toBe('should_deploy=true');
      expect(result.current, `${site} ${JSON.stringify(env)}`).toMatch(/^failed:/u);
    }
  }, 60_000);

  it('a develop push, a pull request, and a validation-only manual run do not deploy, before or now', async () => {
    serve(null);
    expect(await bothSteps(push('refs/heads/develop', shas.base, shas.docs), shas.docs)).toEqual({ legacy: 'should_deploy=false', current: 'should_deploy=false' });
    expect(await bothSteps({ EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/1207/merge' }, shas.pr1207)).toEqual({ legacy: 'should_deploy=false', current: 'should_deploy=false' });
    expect(await bothSteps({ EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', MANUAL_DEPLOY: 'false' }, shas.pr1207)).toEqual({ legacy: 'should_deploy=false', current: 'should_deploy=false' });
  });

  it('an explicit manual deploy still deploys, also for a release-only commit', async () => {
    serve(null);
    expect(await bothSteps({ EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', MANUAL_DEPLOY: 'true' }, shas.pr1207)).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=true' });
  });
});

describe('docs workflow shape', () => {
  const index = (name: string) => steps.findIndex((step) => step.name === name);
  const decideIndex = index('Decide whether to deploy');

  it('runs every validation step unconditionally before the deploy decision', () => {
    const validation = [
      ['Install dependencies', 'npm ci --ignore-scripts'],
      ['Validate public-message projections and documentation', 'npm run docs:check'],
      ['Run publication contract tests', 'npx vitest run tests/public-message-promotion.test.ts tests/repo-hygiene.test.ts'],
      ['Build VitePress site', 'npm run docs:build'],
      ['Validate public readback expectations against the VitePress build', 'npm run docs:smoke']
    ];
    for (const [name, run] of validation) {
      const step = steps[index(name)];
      expect(step?.run, name).toBe(run);
      expect(step?.if, name).toBeUndefined();
      expect(index(name)).toBeLessThan(decideIndex);
    }
  });

  it('gates every Cloudflare step after the decision on its output', () => {
    for (const step of steps.slice(decideIndex + 1, -1)) {
      expect(step.if, step.name).toBe("${{ steps.deployment.outputs.should_deploy == 'true' }}");
    }
    expect(steps.at(-1)?.name).toBe('Summarize failed or cancelled documentation validation');
  });

  it('checks out the pushed SHA on a push, not the moving branch ref', () => {
    const checkout = workflowText.match(/^\s+ref: (.*)$/mu)?.[1];
    expect(checkout).toBe("${{ github.event_name == 'workflow_dispatch' && 'main' || github.event_name == 'push' && github.sha || github.ref }}");
  });

  it('passes the push range from the event and rejects any decision other than true or false', () => {
    expect(workflowText).toContain('BEFORE_SHA: ${{ github.event.before }}');
    expect(workflowText).toContain('PUSHED_SHA: ${{ github.sha }}');
    expect(workflowText).toContain('PUBLISHED_URL: https://brainbase.pages.dev/');
    expect(decideStep?.run).toContain('set -euo pipefail');
    expect(decideStep?.run).toMatch(/case "\$SHOULD_DEPLOY" in\n\s+true\|false\) ;;/u);
  });
});
