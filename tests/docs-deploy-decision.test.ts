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

type Workflow = { jobs: Record<string, { steps: Array<{ name?: string; if?: string; run?: string; uses?: string; env?: Record<string, string> }> }> };
const workflowText = readFileSync(join(repoRoot, '.github/workflows/docs-cloudflare-pages.yml'), 'utf8');
const workflow = yaml.load(workflowText) as Workflow;
const steps = workflow.jobs['validate-and-publish'].steps;
const stepNamed = (name: string) => {
  const step = steps.find((candidate) => candidate.name === name);
  if (!step) throw new Error(`no step ${name}`);
  return step;
};
const decideStep = stepNamed('Decide whether to deploy');
const identityStep = stepNamed('Pin the build identity');
const orderStep = stepNamed('Skip a build older than the public site');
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
    git('add', '-A', '--', '.', ':!scripts', ':!.github-output', ':!.summary');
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
  function runStep(run: string, env: Record<string, string>, checkout?: string, keep = false) {
    if (checkout) git('checkout', '-q', '--detach', checkout);
    const output = join(repo, '.github-output');
    if (!keep) {
      writeFileSync(output, '');
      writeFileSync(join(repo, '.summary'), '');
    }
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
    return { legacy: legacy.output, current: await currentSteps(env, checkout) };
  }
  // Runs this workflow's own steps in order: pin the build identity, decide, and
  // for a write candidate, check the order against the public site. The result
  // is should_deploy=true only when the run would go on to write Pages.
  async function currentSteps(env: Record<string, string>, checkout?: string) {
    const stepEnv = { EVENT_NAME: env.EVENT_NAME, EVENT_SHA: env.PUSHED_SHA ?? '', EVENT_REF: env.GITHUB_REF, EVENT_REF_NAME: (env.GITHUB_REF ?? '').replace(/^refs\/(heads|pull)\//u, ''), ...env };
    if (env.EVENT_NAME === 'pull_request') stepEnv.EVENT_REF_NAME = '1207/merge';
    const pinned = await runStep(identityStep.run ?? '', stepEnv, checkout);
    if (pinned.status !== 0) return `failed:${pinned.output || 'no output'}`;
    const buildSha = /sha=([0-9a-f]{40})/u.exec(pinned.output)?.[1] ?? '';
    const decided = await runStep(decideStep.run ?? '', { ...env, BUILD_SHA: buildSha }, undefined);
    if (decided.status !== 0) return `failed:${decided.output || 'no output'}`;
    if (decided.output !== 'should_deploy=true') return decided.output;
    const ordered = await runStep(orderStep.run ?? '', { BUILD_SHA: buildSha }, undefined, true);
    if (ordered.status !== 0) return `failed:${decided.output}`;
    return ordered.output.includes('write=true') ? 'should_deploy=true' : 'should_deploy=false';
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
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    for (const name of ['docs-deploy-decision.mjs', 'docs-build-identity.mjs', 'docs-pages-ledger.mjs']) {
      copyFileSync(join(repoRoot, 'scripts', name), join(repo, 'scripts', name));
    }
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
    // R2 review cases: from A, a manifest-only bump and a bump whose lock disagrees.
    from('A');
    commit('manifestOnly', { ...base, ...docsEdit('A'), 'package.json': pkg('0.52.7') });
    from('A');
    commit('mismatch', { ...base, ...docsEdit('A'), 'package.json': pkg('0.52.7'), 'package-lock.json': lock('0.52.8') });
    commit('afterMismatch', { ...base, ...docsEdit('after mismatch'), 'package.json': pkg('0.52.8'), 'package-lock.json': lock('0.52.8') });
    from('A');
    commit('manifestOnly1207', { ...base, ...docsEdit('A'), 'package.json': pkg('0.52.7'), 'docs/manual/guide/status.md': fixture('status.after.md'), 'docs/manual/reference/version-history.md': fixture('version-history.after.md') });
    // P1-1: W3 changes source outside the docs push paths, then an npm-only push follows.
    from('A');
    commit('W3', { ...base, ...docsEdit('A'), 'src/index.ts': 'export const value = 3;\n' });
    commit('npmAfterW3', { ...base, ...docsEdit('A'), 'src/index.ts': 'export const value = 3;\n', ...pr1207 });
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
    expect(decideStep.run).toContain('node scripts/docs-deploy-decision.mjs --before "$BEFORE_SHA" --after "$BUILD_SHA"');
    expect(decideStep.run).not.toContain('published-url');
    expect(orderStep.run).toContain('node scripts/docs-deploy-decision.mjs --order --after "$BUILD_SHA" --published-url "$PUBLISHED_URL"');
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

  it('an npm-only push never reads the site: an outage or an unknown build does not change it', async () => {
    for (const site of [null, 'raw:abcdefabcdef0000000000000000000000000000', 'orphan', 'C']) {
      serve(site);
      expect(await bothSteps(mainPush('base', 'pr1207'), shas.pr1207), String(site)).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=false' });
      expect(readFileSync(join(repo, '.summary'), 'utf8')).toContain('Pages write candidate: false');
    }
  });

  // P1-1 on 92b23cb: the site served an older build, and an earlier source-only push (W3) sat
  // between it and this npm-only push. Measured from the site, the range held W3 and deployed.
  it('an npm-only push after a source-only push does not deploy, even when the site is older', async () => {
    for (const site of ['base', 'Z', 'A', 'W3']) {
      serve(site);
      expect(await bothSteps(mainPush('W3', 'npmAfterW3'), shas.npmAfterW3), site).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=false' });
    }
  });

  it('ordinary, mixed and unrelated main pushes still deploy when the site serves an ancestor', async () => {
    serve('base');
    for (const name of ['docs', 'mixed', 'unrelated']) {
      expect(await bothSteps(mainPush('base', name), shas[name]), name).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=true' });
    }
    serve('docs');
    expect(await bothSteps(mainPush('base', 'docs'), shas.docs)).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=true' });
  });

  // R2 P1-2: a re-run of an older ordinary push checks out that old SHA.
  it('a re-run of an older ordinary push does not roll back a newer published site', async () => {
    serve('C');
    expect(await bothSteps(mainPush('Z', 'A'), shas.A)).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=false' });
    expect(readFileSync(join(repo, '.summary'), 'utf8')).toContain('Classification: superseded');
  });

  it('an ordinary push fails closed when the site build cannot be read or related', async () => {
    for (const site of [null, 'raw:abcdefabcdef0000000000000000000000000000', 'orphan', 'docs']) {
      serve(site);
      expect((await bothSteps(mainPush('Z', 'A'), shas.A)).current, String(site)).toMatch(/^failed:/u);
    }
  });

  // R2 P1-1: the version check runs on both ends before the range shape or the site.
  it('a version mismatch never deploys, whatever the site serves', async () => {
    for (const site of ['A', 'base', 'Z', null]) {
      serve(site);
      for (const name of ['manifestOnly', 'mismatch', 'manifestOnly1207']) {
        const result = await bothSteps(mainPush('A', name), shas[name]);
        expect(result.legacy, `${name} ${site}`).toBe('should_deploy=true');
        expect(result.current, `${name} ${site}`).toMatch(/^failed:/u);
        expect(readFileSync(join(repo, '.summary'), 'utf8')).toContain('Classification: version-mismatch');
      }
    }
  }, 60_000);

  it('a version mismatch at the previous commit also never deploys', async () => {
    serve('A');
    const result = await bothSteps(mainPush('mismatch', 'afterMismatch'), shas.afterMismatch);
    expect(result.current).toMatch(/^failed:/u);
    expect(readFileSync(join(repo, '.summary'), 'utf8')).toContain('Classification: version-mismatch');
  });

  // A docs then B npm-only. B never deploys, so A must deploy in its own run. The workflow queues
  // main runs (queue: max, no cancel), so B neither cancels A nor replaces A while A waits.
  it('A docs then B npm-only: A deploys in its own run and B does not', async () => {
    const git2 = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
    const files = git2('diff', '--name-only', shas.A, shas.B).split('\n').filter(Boolean);
    const range = { files: files.map((path) => ({ path, before: git2('show', `${shas.A}:${path}`), after: git2('show', `${shas.B}:${path}`) })) };
    expect(classifyPushRange(range).kind).toBe('release-only');
    serve('Z');
    expect(await bothSteps(mainPush('Z', 'A'), shas.A)).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=true' });
    for (const site of ['Z', 'A', 'C']) {
      serve(site);
      expect(await bothSteps(mainPush('A', 'B'), shas.B), site).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=false' });
    }
  });

  it('a main push that cannot be compared fails the step and does not deploy', async () => {
    serve('base');
    const cases: Array<[Record<string, string>, string]> = [
      [mainPush(ZERO_SHA, 'pr1207'), shas.pr1207],
      [mainPush(ZERO_SHA, 'docs'), shas.docs],
      [mainPush('base', 'pr1207'), shas.docs],
      [mainPush('base', 'orphan'), shas.orphan]
    ];
    for (const [env, checkout] of cases) {
      const result = await bothSteps(env, checkout);
      expect(result.legacy, JSON.stringify(env)).toBe('should_deploy=true');
      expect(result.current, JSON.stringify(env)).toMatch(/^failed:/u);
    }
  }, 60_000);

  it('a develop push, a pull request, and a validation-only manual run do not deploy, before or now', async () => {
    serve(null);
    git('update-ref', 'refs/remotes/origin/main', shas.pr1207);
    expect(await bothSteps(push('refs/heads/develop', shas.base, shas.docs), shas.docs)).toEqual({ legacy: 'should_deploy=false', current: 'should_deploy=false' });
    expect(await bothSteps({ EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/1207/merge' }, shas.pr1207)).toEqual({ legacy: 'should_deploy=false', current: 'should_deploy=false' });
    expect(await bothSteps({ EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', MANUAL_DEPLOY: 'false' }, shas.pr1207)).toEqual({ legacy: 'should_deploy=false', current: 'should_deploy=false' });
  });

  it('an explicit manual deploy still deploys, also for a release-only commit', async () => {
    serve('base');
    git('update-ref', 'refs/remotes/origin/main', shas.pr1207);
    expect(await bothSteps({ EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', MANUAL_DEPLOY: 'true' }, shas.pr1207)).toEqual({ legacy: 'should_deploy=true', current: 'should_deploy=true' });
  });

  it('a manual deploy started from develop or from an old main event builds main as it is at run time', async () => {
    serve('base');
    git('update-ref', 'refs/remotes/origin/main', shas.C);
    // The run started from develop, or is a re-run of an older main event. The checkout is main now (C).
    const fromDevelop = await currentSteps({ EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/develop', PUSHED_SHA: shas.docs, MANUAL_DEPLOY: 'true' }, shas.C);
    expect(fromDevelop).toBe('should_deploy=true');
    const pinned = await runStep(identityStep.run ?? '', { EVENT_NAME: 'workflow_dispatch', EVENT_SHA: shas.docs, EVENT_REF: 'refs/heads/develop', EVENT_REF_NAME: 'develop' }, shas.C);
    expect(pinned.output).toBe(`sha=${shas.C}\nbranch=main`);
    // A checkout that is not main at run time is refused.
    expect(await currentSteps({ EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', PUSHED_SHA: shas.A, MANUAL_DEPLOY: 'true' }, shas.A)).toMatch(/^failed:/u);
    // A later ordinary main push goes on from the main build the manual deploy published.
    serve('C');
    expect(await currentSteps(mainPush('B', 'C'), shas.C)).toBe('should_deploy=true');
    // An older main push re-run after it is not written.
    expect(await currentSteps(mainPush('Z', 'A'), shas.A)).toBe('should_deploy=false');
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

  it('gates every Cloudflare step after the decision on its output, and every write step on the order check', () => {
    const orderIndex = index('Skip a build older than the public site');
    for (const step of steps.slice(decideIndex + 1, orderIndex + 1)) {
      expect(step.if, step.name).toBe("${{ steps.deployment.outputs.should_deploy == 'true' }}");
    }
    for (const step of steps.slice(orderIndex + 1, -1)) {
      expect(step.if, step.name).toBe("${{ steps.deployment.outputs.should_deploy == 'true' && steps.order.outputs.write == 'true' }}");
    }
    expect(steps.slice(decideIndex + 1, -1).map((step) => step.name)).toEqual([
      'Refuse while an earlier Pages write is unconfirmed',
      'Require Cloudflare deployment credentials',
      'Confirm Cloudflare Pages production branch',
      'Skip a build older than the public site',
      'Record Pages write intent ${{ steps.identity.outputs.sha }}',
      'Confirm GitHub stored the write intent',
      'Deploy verified build to Cloudflare Pages',
      'Read back the public site'
    ]);
    expect(steps.at(-1)?.name).toBe('Summarize failed or cancelled documentation validation');
  });

  it('puts every run that may write production Pages in one queue that never cancels or replaces', () => {
    const loaded = yaml.load(workflowText) as { concurrency: Record<string, unknown>; permissions: Record<string, string> };
    expect(loaded.concurrency).toEqual({
      group: "brainbase-public-docs-${{ ((github.event_name == 'push' && github.ref == 'refs/heads/main') || (github.event_name == 'workflow_dispatch' && inputs.deploy)) && 'production-pages' || github.ref }}",
      'cancel-in-progress': false,
      queue: 'max'
    });
    expect(loaded.permissions).toEqual({ contents: 'read', actions: 'read' });
  });

  it('passes the one pinned build identity to the build, the built-site check and the readback', () => {
    expect(stepNamed('Build VitePress site')).toMatchObject({ env: { CF_PAGES_COMMIT_SHA: '${{ steps.identity.outputs.sha }}', CF_PAGES_BRANCH: '${{ steps.identity.outputs.branch }}' } });
    expect(stepNamed('Check the built site shows the pinned build identity').run).toContain('--sha "${{ steps.identity.outputs.sha }}" --branch "${{ steps.identity.outputs.branch }}"');
    expect(stepNamed('Read back the public site')).toMatchObject({ env: { EXPECTED_BUILD_SHA: '${{ steps.identity.outputs.sha }}' } });
    expect(stepNamed('Confirm GitHub stored the write intent').run).toContain('--sha "${{ steps.identity.outputs.sha }}"');
    expect(index('Pin the build identity')).toBeLessThan(index('Build VitePress site'));
    expect(workflowText.match(/actions\/checkout@/gu)).toHaveLength(1);
  });

  it('checks out the pushed SHA on a push, not the moving branch ref', () => {
    const checkout = workflowText.match(/^\s+ref: (.*)$/mu)?.[1];
    expect(checkout).toBe("${{ github.event_name == 'workflow_dispatch' && 'main' || github.event_name == 'push' && github.sha || github.ref }}");
  });

  it('passes the push range from the event and rejects any decision other than true or false', () => {
    expect(workflowText).toContain('BEFORE_SHA: ${{ github.event.before }}');
    expect(workflowText).toContain('EVENT_SHA: ${{ github.sha }}');
    expect(workflowText).toContain('BUILD_SHA: ${{ steps.identity.outputs.sha }}');
    expect(workflowText).toContain('PUBLISHED_URL: https://brainbase.pages.dev/');
    expect(decideStep?.run).toContain('set -euo pipefail');
    expect(decideStep?.run).toMatch(/case "\$SHOULD_DEPLOY" in\n\s+true\|false\) ;;/u);
  });
});

describe('built site identity', () => {
  it('accepts only the pinned SHA and branch in every build marker of the built home page', async () => {
    const { checkDist } = await import('../scripts/docs-build-identity.mjs');
    const dist = mkdtempSync(join(tmpdir(), 'docs-dist-'));
    const sha = 'c045b653214a'.padEnd(40, '0');
    const write = (html: string) => writeFileSync(join(dist, 'index.html'), html);
    write('<footer>Build c045b653214a · main · Released under the MIT License.</footer>');
    expect(() => checkDist(dist, { sha, branch: 'main' })).not.toThrow();
    write('<footer>Build c045b653214a · develop · Released under the MIT License.</footer>');
    expect(() => checkDist(dist, { sha, branch: 'main' })).toThrow(/develop/u);
    write('<footer>Build local · local · Released under the MIT License.</footer>');
    expect(() => checkDist(dist, { sha, branch: 'main' })).toThrow();
    write('<p>no marker</p>');
    expect(() => checkDist(dist, { sha, branch: 'main' })).toThrow(/no build marker/u);
    rmSync(dist, { recursive: true, force: true });
  });
});
