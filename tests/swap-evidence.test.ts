import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  changeBase, checkSwapEvidence, contentsProblems, describeContents, EVIDENCE_PATH, EVIDENCE_SCHEMA, sealEvidence, tarballContents,
} from '../scripts/lib/swap-evidence.mjs';

type Json = Record<string, any>;
let work: string;
beforeEach(() => { work = mkdtempSync(join(tmpdir(), 'swap-evidence-test-')); });
afterEach(() => { rmSync(work, { recursive: true, force: true }); });

function write(root: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

function tarball(files: Record<string, string>, fileMode = 0o644) {
  const directory = mkdtempSync(join(work, 'tar-'));
  write(join(directory, 'package'), files);
  for (const path of Object.keys(files)) chmodSync(join(directory, 'package', path), fileMode);
  execFileSync('tar', ['-czf', join(directory, 'package.tgz'), '-C', directory, 'package']);
  return join(directory, 'package.tgz');
}

/** A record as --record writes it for a passing run on `files`. */
function recordedRun(version: string, files: Record<string, string>, startedAt: string): Json {
  const result = { exit_code: 0, total: 3, passed: 3, failed: 0, compared: 3 };
  return sealEvidence({
    schema_version: EVIDENCE_SCHEMA,
    run: { id: randomUUID(), started_at: startedAt, finished_at: new Date(Date.parse(startedAt) + 60_000).toISOString() },
    tarball: { file: 'package.tgz', version, ...describeContents(tarballContents(tarball(files))) },
    baseline: { http: result, entry: result },
    swapped: { http: result, entry: result },
    differing_tests: { http: [], entry: [] },
    public_package_probes: {
      ok: true,
      http_protected_resource: { metadata_status: 200, challenge_matches_consumer: true },
      host_recovery: { started: 1 },
      stdio_resolve_turn: { listed: true, call_status: 'unavailable', call_code: 'judgment_resolution_unavailable' },
      cli_turn_input: { written: true, equals_episode_request: true },
    },
    passed: true,
  });
}

const packageAt = (version: string, code: string) => ({ 'package.json': JSON.stringify({ version }), 'dist/index.js': code });

describe('consumer swap evidence', () => {
  let root: string;
  let base: string;
  let packs: number;
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, encoding: 'utf8' }).trim();
  const commit = (files: Record<string, string>, evidence?: Json) => {
    write(root, evidence ? { ...files, [EVIDENCE_PATH]: JSON.stringify(evidence, null, 2) } : files);
    git('add', '-A');
    git('commit', '-qm', 'change');
    return git('rev-parse', 'HEAD');
  };
  const committed = (): Json => JSON.parse(readFileSync(join(root, EVIDENCE_PATH), 'utf8'));
  const check = (baseRef: string | undefined = base) => checkSwapEvidence({
    root,
    baseRef,
    pack: async () => {
      packs += 1;
      return tarball({ 'package.json': readFileSync(join(root, 'package.json'), 'utf8'), 'dist/index.js': readFileSync(join(root, 'dist/index.js'), 'utf8') });
    },
  });

  beforeEach(() => {
    root = join(work, 'repo');
    mkdirSync(root);
    packs = 0;
    git('init', '-q');
    base = commit(packageAt('1.0.0', 'one'), recordedRun('1.0.0', packageAt('1.0.0', 'one'), '2026-01-01T00:00:00.000Z'));
  });

  it('accepts the same contents packed under a different umask', () => {
    const files = packageAt('1.0.0', 'one');
    const [open, closed] = [tarball(files, 0o644), tarball(files, 0o600)];
    expect(readFileSync(open).equals(readFileSync(closed))).toBe(false);
    expect(contentsProblems(tarballContents(open), tarballContents(closed))).toEqual([]);
    expect(Object.keys(tarballContents(open))).toEqual(['dist/index.js', 'package.json']);
  });

  it('accepts a new version with a new run on its contents', async () => {
    commit(packageAt('1.0.1', 'two'), recordedRun('1.0.1', packageAt('1.0.1', 'two'), '2026-01-02T00:00:00.000Z'));
    expect(await check()).toMatchObject({ contents: 'required', problems: [] });
    expect(packs).toBe(1);
  });

  it('does not stop a change that keeps the version and the evidence, and says the match was not checked', async () => {
    commit(packageAt('1.0.0', 'two'));
    expect(await check()).toMatchObject({ contents: 'not_applicable', problems: [] });
    expect(packs).toBe(0);
  });

  it('requires the match when no usable base is given', async () => {
    commit(packageAt('1.0.0', 'two'));
    for (const baseRef of ['', 'HEAD']) {
      expect(await check(baseRef)).toMatchObject({ contents: 'required', problems: ['dist/index.js: content differs from the tested package'] });
    }
    await expect(check('missing-ref')).rejects.toThrow();
  });

  it('fails a new version that keeps the old evidence', async () => {
    commit(packageAt('1.0.1', 'one'));
    expect((await check()).problems).toEqual(expect.arrayContaining([
      'evidence is for version 1.0.0, package.json is 1.0.1', 'package.json: content differs from the tested package',
    ]));
  });

  it('fails when only the version and sha256 values are rewritten', async () => {
    const evidence = committed();
    evidence.tarball = { ...evidence.tarball, version: '1.0.1', ...describeContents(tarballContents(tarball(packageAt('1.0.1', 'two')))) };
    commit(packageAt('1.0.1', 'two'), evidence);
    expect((await check()).problems).toEqual([
      'the evidence was edited after the run (evidence_sha256 mismatch)', 'the evidence changed but still names the previous run',
    ]);

    // Recomputing the seal as well does not turn the old run into a new one.
    commit({}, sealEvidence(evidence));
    expect((await check()).problems).toEqual(['the evidence changed but still names the previous run']);
  });

  it('fails when a package file is changed, added, or removed after the run', async () => {
    const tested = { ...packageAt('1.0.1', 'before'), 'dist/removed.js': 'x' };
    commit(packageAt('1.0.1', 'after'), recordedRun('1.0.1', tested, '2026-01-02T00:00:00.000Z'));
    expect((await check()).problems).toEqual([
      'dist/index.js: content differs from the tested package', 'dist/removed.js: no longer in the package',
    ]);
    expect(contentsProblems({}, { a: '1' })).toEqual(['a: not in the tested package']);
  });

  it.each<[string, (evidence: Json) => void, string]>([
    ['a failed run', (e) => { e.passed = false; }, 'the recorded run did not pass'],
    ['a failed test', (e) => { e.swapped = { ...e.swapped, entry: { ...e.swapped.entry, passed: 2, failed: 1 } }; }, 'entry: baseline and swapped results differ'],
    ['a differing test', (e) => { e.differing_tests.http = [{ name: 'x' }]; }, 'http: differing tests are recorded'],
    ['no tests', (e) => { for (const side of ['baseline', 'swapped']) e[side] = { ...e[side], http: { ...e[side].http, total: 0, passed: 0 } }; }, 'http: the swapped consumer tests did not all pass'],
    ['a failed probe', (e) => { e.public_package_probes.cli_turn_input.written = false; }, 'the public package probes did not all pass'],
    ['no run identity', (e) => { delete e.run; }, 'the run identity is missing'],
    ['the previous format', (e) => { e.schema_version = 'brainbase-adr003-d1-runtime-harness-swap.v1'; }, 'unsupported evidence schema: brainbase-adr003-d1-runtime-harness-swap.v1'],
  ])('fails a new version recorded with %s', async (_name, change, problem) => {
    const evidence = structuredClone(recordedRun('1.0.1', packageAt('1.0.1', 'two'), '2026-01-02T00:00:00.000Z'));
    change(evidence);
    commit(packageAt('1.0.1', 'two'), sealEvidence(evidence));
    expect((await check()).problems).toContain(problem);
  });

  describe('with the base taken from where the change left the target branch', () => {
    const checkChange = () => check(changeBase(root, 'target'));
    /** The target releases 1.0.1, then changes the package without a release. */
    const moveTarget = () => {
      git('checkout', '-q', 'target');
      commit(packageAt('1.0.1', 'two'), recordedRun('1.0.1', packageAt('1.0.1', 'two'), '2026-01-02T00:00:00.000Z'));
      const tip = commit(packageAt('1.0.1', 'three'));
      git('checkout', '-q', 'change');
      return tip;
    };

    beforeEach(() => {
      git('branch', 'target');
      git('checkout', '-qb', 'change');
      commit({ 'notes.md': 'change' });
    });

    it('does not count a release merged in from the target as part of the change', async () => {
      const tip = moveTarget();
      git('merge', '-q', '--no-edit', 'target');
      expect(changeBase(root, 'target')).toBe(tip);
      expect(await checkChange()).toMatchObject({ contents: 'not_applicable', problems: [] });
      // The first parent is the change before the merge, so it blames the release on the change.
      expect(await check('HEAD^1')).toMatchObject({ contents: 'required', problems: ['dist/index.js: content differs from the tested package'] });
    });

    it('gives the same base in the merge commit of a pull request', async () => {
      const tip = moveTarget();
      git('checkout', '-q', '--detach', 'target');
      git('merge', '-q', '--no-edit', 'change');
      expect(changeBase(root, 'target')).toBe(tip);
      expect(await checkChange()).toMatchObject({ contents: 'not_applicable', problems: [] });
    });

    it.each(['before', 'after'])('still fails contents the run did not test when the change releases %s the merge', async (order) => {
      const release = () => commit(
        packageAt('1.0.2', 'not tested'), recordedRun('1.0.2', packageAt('1.0.2', 'tested'), '2026-01-03T00:00:00.000Z'),
      );
      moveTarget();
      if (order === 'before') release();
      git('merge', '-q', '--no-edit', '-X', 'ours', 'target');
      if (order === 'after') release();
      commit({ 'notes.md': 'a later commit does not hide the release' });
      expect(await checkChange()).toMatchObject({ contents: 'required', problems: ['dist/index.js: content differs from the tested package'] });
    });

    it('compares a release on the target with the previous target commit', async () => {
      git('checkout', '-q', 'target');
      commit(packageAt('1.0.1', 'not tested'), recordedRun('1.0.1', packageAt('1.0.1', 'tested'), '2026-01-02T00:00:00.000Z'));
      expect(changeBase(root, 'target')).toBe(base);
      expect(await checkChange()).toMatchObject({ contents: 'required', problems: ['dist/index.js: content differs from the tested package'] });
    });

    it('falls back to the first parent, then to no base', () => {
      expect(changeBase(root, 'missing')).toBe(base);
      git('checkout', '-q', '--detach', base);
      expect(changeBase(root, 'missing')).toBeUndefined();
    });
  });

  it('fails when the evidence is deleted', async () => {
    rmSync(join(root, EVIDENCE_PATH));
    commit({});
    expect((await check()).problems).toEqual([`${EVIDENCE_PATH} is not committed`]);
  });

  it('lets only --record write the committed evidence', () => {
    const consumer = join(work, 'consumer');
    write(consumer, { 'package.json': '{}', 'mcp/brainbase/package.json': '{}' });
    for (const path of ['node_modules', 'mcp/brainbase/node_modules']) mkdirSync(join(consumer, path));
    const run = (...args: string[]) => spawnSync(process.execPath, [
      'scripts/consumer-contract/adr003-d1-runtime-harness-swap.mjs', '--consumer', consumer, '--work', join(work, 'run'), ...args,
    ], { encoding: 'utf8' });
    const before = readFileSync(EVIDENCE_PATH);
    expect(run('--tarball', 'x.tgz', '--out', EVIDENCE_PATH).stderr).toContain('only --record may write the committed evidence');
    expect(run('--tarball', 'x.tgz', '--record').stderr).toContain('--record packs HEAD');
    expect(readFileSync(EVIDENCE_PATH).equals(before)).toBe(true);
    const mentions = readdirSync('scripts', { recursive: true, encoding: 'utf8' })
      .filter((path) => /\.m?[jt]s$/u.test(path) && readFileSync(join('scripts', path), 'utf8').includes('writeFileSync(evidenceFile'));
    expect(mentions).toEqual([join('consumer-contract', 'adr003-d1-runtime-harness-swap.mjs')]);
  });
});
