import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = resolve('scripts/check-file-line-ratchet.mjs');

function run(cwd, ...args) {
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
}

it('passes on the current repository', () => {
  const result = run(process.cwd());
  expect(result.status, result.stderr).toBe(0);
});

describe('file line ratchet', () => {
  let cwd;
  function git(...args) {
    return gitWithEnv({}, ...args);
  }

  function gitWithEnv(env, ...args) {
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args],
      { cwd, env: { ...process.env, ...env } },
    );
  }

  function write(path, lines, value = 'x') {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), (value + '\n').repeat(lines - 1) + value);
  }

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'line-ratchet-'));
    git('init', '-q');
    write('legacy.ts', 1002);
    expect(run(cwd, '--write-baseline').status).toBe(0);
  });

  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it('allows exactly 1000 lines and counts an unterminated last line', () => {
    write('new.js', 1000);
    expect(run(cwd).status).toBe(0);
    write('new.js', 1001);
    const result = run(cwd);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('new.js: 1001');
  });

  it('rejects one line of growth above an existing limit', () => {
    write('legacy.ts', 1003);
    const result = run(cwd);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('legacy.ts: 1003 lines exceeds limit 1002');
  });

  it('allows unchanged, reduced and deleted files', () => {
    expect(run(cwd).status).toBe(0);
    write('legacy.ts', 1001);
    expect(run(cwd).status).toBe(0);
    git('add', 'legacy.ts');
    rmSync(join(cwd, 'legacy.ts'));
    expect(run(cwd).status).toBe(0);
  });

  it('ignores tests, generated files, dependencies, docs, declarations and constants', () => {
    for (const dir of [
      'tests',
      '__tests__',
      'fixtures',
      'dist',
      'build',
      'node_modules',
      'vendor',
      '.vibepro',
      'docs',
    ])
      write(`src/${dir}/large.js`, 1001);
    for (const name of [
      'a.test.ts',
      'b.spec.jsx',
      'c.json',
      'd.md',
      'e.d.ts',
      'constants.ts',
      'app-constants.js',
      'world-vendor.js',
      'types.ts',
    ])
      write(name, 1001);
    expect(run(cwd).status).toBe(0);
  });

  it('reports only recent hotspots, even with a hard limit violation', () => {
    for (let i = 0; i < 4; i++) {
      write('hot file.ts', 1001, String(i));
      write('small.js', 500, String(i));
      write('tests/ignored.js', 501, String(i));
      if (i < 3) write('cold.py', 501, String(i));
      git('add', '.');
      const date = new Date(Date.now() - (i ? 0 : 20 * 86400000)).toISOString();
      gitWithEnv({ GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date }, 'commit', '-qm', String(i));
    }
    const result = run(cwd, '--hotspots');
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split('\n').slice(1)).toEqual(['hot file.ts: 1001 × 3 = 3003']);
  });
});
