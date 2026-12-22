import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createReleaseArtifact } from '../scripts/npm-release.mjs';

const NPM_RELEASE_VALIDATION_TIMEOUT_MS = 60_000;
const temporaryRoots: string[] = [];

// A failed bulk request can fall back to the retired quick endpoint. Retry
// the whole audit once, never a vulnerability report or a persistent outage.
async function auditProduction(audit: () => string): Promise<string> {
  try {
    return audit();
  } catch (error) {
    if (!(error instanceof Error && 'stderr' in error &&
      String(error.stderr).includes('audit endpoint returned an error'))) throw error;
    await delay(1000);
    return audit();
  }
}

it('retries only audit endpoint failures and propagates a second failure', async () => {
  const unavailable = Object.assign(new Error('npm audit failed'), { stderr: 'npm error audit endpoint returned an error' });
  const finding = new Error('1 high severity vulnerability');
  const audit = vi.fn(() => { throw unavailable; });
  await expect(auditProduction(audit)).rejects.toBe(unavailable);
  expect(audit).toHaveBeenCalledTimes(2);
  const report = vi.fn(() => { throw finding; });
  await expect(auditProduction(report)).rejects.toBe(finding);
  expect(report).toHaveBeenCalledTimes(1);
});

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('npm release validation evidence', () => {
  it('audits production dependencies and hashes a real tarball without publication credentials', async () => {
    const root = process.cwd();
    const evidenceRoot = await mkdtemp(path.join(tmpdir(), 'brainbase-release-evidence-'));
    temporaryRoots.push(evidenceRoot);
    const npmUserConfig = path.join(evidenceRoot, 'user-npmrc');
    const npmGlobalConfig = path.join(evidenceRoot, 'global-npmrc');
    const npmCache = path.join(evidenceRoot, 'cache');
    await writeFile(npmUserConfig, '');
    await writeFile(npmGlobalConfig, '');

    const {
      NPM_TOKEN: _npmToken,
      NODE_AUTH_TOKEN: _nodeAuthToken,
      ...credentialFreeEnvironment
    } = process.env;
    const environment = {
      ...credentialFreeEnvironment,
      NPM_CONFIG_USERCONFIG: npmUserConfig,
      NPM_CONFIG_GLOBALCONFIG: npmGlobalConfig,
      NPM_CONFIG_CACHE: npmCache
    };
    const execute = (command: string, args: string[], cwd = root): string => execFileSync(command, args, {
      cwd,
      encoding: 'utf8',
      env: environment
    });

    expect(await auditProduction(() => execute('npm', ['audit', '--omit=dev', '--fetch-retries=0', '--fetch-timeout=10000']))).toMatch(/found 0 vulnerabilities/u);
    const sha = execute('git', ['rev-parse', 'HEAD']).trim();
    const currentVersion = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
    const artifact = await createReleaseArtifact(root, evidenceRoot, currentVersion, sha, execute);
    const bytes = await readFile(artifact.tarballPath);
    expect(artifact.tarballSha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(artifact.tarballIntegrity).toBe(`sha512-${createHash('sha512').update(bytes).digest('base64')}`);

    const manifest = JSON.parse(execute('tar', ['-xOf', artifact.tarballPath, 'package/package.json']));
    expect(manifest).toMatchObject({
      name: '@unson/brainbase-mcp',
      version: currentVersion,
      gitHead: sha,
      repository: {
        type: 'git',
        url: 'git+https://github.com/Unson-LLC/brainbase.git'
      }
    });
  }, NPM_RELEASE_VALIDATION_TIMEOUT_MS);
});
