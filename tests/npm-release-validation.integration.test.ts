import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { npmRegistryEnvironment } from '../scripts/npm-consumer-smoke.mjs';
import { auditProduction, createReleaseArtifact } from '../scripts/npm-release.mjs';

const NPM_RELEASE_VALIDATION_TIMEOUT_MS = 120_000;
const temporaryRoots: string[] = [];

it('retries only audit endpoint failures with bounded backoff', async () => {
  const unavailable = Object.assign(new Error('npm failed'), {
    stderr: 'npm warn audit request to https://registry.npmjs.org/-/npm/v1/security/audits/quick failed, reason: '
  });
  const delay = vi.fn(async () => {});
  const recovered = vi.fn(() => 'found 0 vulnerabilities')
    .mockImplementationOnce(() => {
      throw Object.assign(new Error('npm failed'), {
        stderr: 'npm warn audit 400 Bad Request - POST https://registry.npmjs.org/-/npm/v1/security/audits/quick'
      });
    })
    .mockImplementationOnce(() => { throw unavailable; });
  await expect(auditProduction(recovered, delay)).resolves.toBe('found 0 vulnerabilities');
  expect(recovered).toHaveBeenCalledTimes(3);
  expect(delay.mock.calls).toEqual([[1000], [4000]]);
  delay.mockClear();
  const finding = new Error('1 high severity vulnerability');
  const endpointError = Object.assign(new Error('npm failed'), {
    stderr: 'npm error audit endpoint returned an error'
  });
  const audit = vi.fn(() => { throw endpointError; });
  await expect(auditProduction(audit, delay)).rejects.toBe(endpointError);
  expect(audit).toHaveBeenCalledTimes(4);
  expect(delay.mock.calls).toEqual([[1000], [4000], [16000]]);
  delay.mockClear();
  const report = vi.fn(() => { throw finding; });
  await expect(auditProduction(report, delay)).rejects.toBe(finding);
  expect(report).toHaveBeenCalledTimes(1);
  expect(delay).not.toHaveBeenCalled();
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
      env: command === 'npm' && args[0] === 'audit' ? npmRegistryEnvironment(environment) : environment
    });

    const audit = await auditProduction(() => execute('npm', ['audit', '--omit=dev', '--fetch-retries=0', '--fetch-timeout=10000']));
    expect(audit).toMatch(/found 0 vulnerabilities/u);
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
