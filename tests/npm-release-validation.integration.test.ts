import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { auditProduction, createReleaseArtifact } from '../scripts/npm-release.mjs';

const NPM_RELEASE_VALIDATION_TIMEOUT_MS = 180_000;
const temporaryRoots: string[] = [];

it('retries only audit endpoint failures with bounded backoff', async () => {
  const unavailable = Object.assign(new Error('npm failed'), {
    stderr: 'npm error audit endpoint returned an error'
  });
  const delay = vi.fn(async () => {});
  const recovered = vi.fn(() => 'found 0 vulnerabilities')
    .mockImplementationOnce(() => { throw unavailable; })
    .mockImplementationOnce(() => { throw unavailable; });
  await expect(auditProduction(recovered, delay)).resolves.toBe('found 0 vulnerabilities');
  expect(recovered).toHaveBeenCalledTimes(3);
  expect(delay.mock.calls).toEqual([[1000], [4000]]);
  delay.mockClear();
  const audit = vi.fn(() => { throw unavailable; });
  await expect(auditProduction(audit, delay)).rejects.toBe(unavailable);
  expect(audit).toHaveBeenCalledTimes(6);
  expect(delay.mock.calls).toEqual([[1000], [4000], [8000], [16000], [30000]]);
  delay.mockClear();
  const finding = new Error('1 high severity vulnerability');
  const report = vi.fn(() => { throw finding; });
  await expect(auditProduction(report, delay)).rejects.toBe(finding);
  expect(report).toHaveBeenCalledTimes(1);
  expect(delay).not.toHaveBeenCalled();
});

describe('production audit retries', () => {
  const quickEndpoint = 'https://registry.npmjs.org/-/npm/v1/security/audits/quick';
  const unavailable = Object.assign(new Error('audit failed'), {
    stderr: `npm warn audit 400 Bad Request - POST ${quickEndpoint}`
  });

  it('recovers after two failed bulk requests', async () => {
    const wait = vi.fn(async () => {});
    const disconnected = Object.assign(new Error('audit failed'), {
      stderr: 'npm warn audit request to https://registry.npmjs.org/-/npm/v1/security/audits/quick failed, reason: '
    });
    const audit = vi.fn(() => 'found 0 vulnerabilities')
      .mockImplementationOnce(() => { throw unavailable; })
      .mockImplementationOnce(() => { throw disconnected; });
    await expect(auditProduction(audit, wait)).resolves.toBe('found 0 vulnerabilities');
    expect(wait.mock.calls).toEqual([[1000], [4000]]);
  });

  it('retries a quick endpoint transport failure with an empty reason', async () => {
    const failure = Object.assign(new Error('audit failed'), {
      stderr: `npm warn audit request to ${quickEndpoint} failed, reason: `
    });
    const wait = vi.fn(async () => {});
    const audit = vi.fn(() => 'found 0 vulnerabilities').mockImplementationOnce(() => { throw failure; });
    await expect(auditProduction(audit, wait)).resolves.toBe('found 0 vulnerabilities');
    expect(audit).toHaveBeenCalledTimes(2);
    expect(wait.mock.calls).toEqual([[1000]]);
  });

  it('fails if the endpoint stays unavailable', async () => {
    const audit = vi.fn(() => { throw unavailable; });
    await expect(auditProduction(audit, async () => {})).rejects.toBe(unavailable);
    expect(audit).toHaveBeenCalledTimes(6);
  });

  it('propagates vulnerability findings immediately', async () => {
    const finding = Object.assign(new Error('audit failed'), { stdout: '1 high severity vulnerability', stderr: '' });
    const audit = vi.fn(() => { throw finding; });
    await expect(auditProduction(audit, async () => {})).rejects.toBe(finding);
    expect(audit).toHaveBeenCalledTimes(1);
  });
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

    const audit = await auditProduction(() => execute('npm', ['audit', '--omit=dev', '--fetch-retries=0', '--fetch-timeout=7000']));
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
