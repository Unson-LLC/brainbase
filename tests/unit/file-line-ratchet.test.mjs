import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = join(root, 'scripts/check-file-line-ratchet.mjs');

function run(cwd, ...args) {
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
}

it('passes on the repository', () => {
  const result = run(root);
  expect(result.status, result.stderr).toBe(0);
});

describe('file line ratchet', () => {
  let dir;
  function git(...args) {
    execFileSync('git', args, { cwd: dir });
  }

  function write(path, text) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'line-ratchet-'));
    git('init', '-q');
    write('config/file-line-ratchet-baseline.json', JSON.stringify({
      maxLines: 1000, files: { 'legacy.js': 1100 },
    }));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('allows 1000 lines and counts an unterminated last line', () => {
    write('new.ts', 'x\r\n'.repeat(1000));
    expect(run(dir).status).toBe(0);
    write('new.ts', 'x\r\n'.repeat(1000) + 'x');
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('new.ts: 1001');
  });

  it('rejects growth by one line but permits maintenance, reduction and deletion', () => {
    write('legacy.js', 'x\n'.repeat(1101));
    git('add', 'legacy.js');
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('legacy.js: 1101');
    for (const lines of [1100, 1099]) {
      write('legacy.js', 'x\n'.repeat(lines));
      expect(run(dir).status).toBe(0);
    }
    rmSync(join(dir, 'legacy.js'));
    expect(run(dir).status).toBe(0);
  });

  it('skips tests, generated files, dependencies, docs, declarations and constants', () => {
    for (const path of [
      'tests/a.py', 'src/__tests__/a.js', 'fixtures/a.sh', 'a.spec.jsx', 'a.test.tsx',
      'vendor/a.js', 'ui/world/world-vendor.js', 'dist/a.js', 'build/a.css', 'node_modules/a.cjs', '.vibepro/a.js',
      'a.json', 'docs/a.mjs', 'a.d.ts', 'constants.ts', 'theme.constants.js',
    ]) write(path, 'x\n'.repeat(1001));
    expect(run(dir).status).toBe(0);
  });

  it('reports only files over 500 lines changed at least three times in 14 days without blocking', () => {
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.org');
    write('warm.py', 'x\n'.repeat(501));
    git('add', '.');
    execFileSync('git', ['commit', '-qm', 'old'], {
      cwd: dir, env: { ...process.env, GIT_COMMITTER_DATE: '2001-01-01T00:00:00Z' },
    });
    for (let i = 0; i < 3; i++) {
      for (const [path, lines] of [
        ['hot file.js', 1001], ['small.css', 500], ['tests/hot.js', 501], ['warm.py', 501],
      ]) {
        if (path !== 'warm.py' || i < 2) write(path, String(i) + '\nx'.repeat(lines - 1));
      }
      git('add', '.');
      git('commit', '-qm', String(i));
    }
    const result = run(dir, '--hotspots');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('hot file.js: 1001 × 3 = 3003');
    expect(result.stdout).not.toMatch(/small.css|warm.py|tests\/hot.js/);
  });
});
