import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { auditProductionDependencies, createReleaseArtifact, releaseCommandEnvironment } from '../scripts/npm-release.mjs';

const NPM_RELEASE_VALIDATION_TIMEOUT_MS = 60_000;
const temporaryRoots: string[] = [];

describe('production audit retries', () => {
  it('limits the registry connection timeout override to audit and respects existing options', () => {
    const env = { NODE_OPTIONS: '--enable-source-maps' };
    expect(releaseCommandEnvironment('npm', ['pack'], env)).toBe(env);
    const auditEnv = releaseCommandEnvironment('npm', ['audit'], env);
    if (process.allowedNodeEnvironmentFlags.has('--network-family-autoselection-attempt-timeout')) {
      expect(auditEnv.NODE_OPTIONS).toBe('--enable-source-maps --network-family-autoselection-attempt-timeout=2000');
    }
    expect(releaseCommandEnvironment('npm', ['audit'], auditEnv)).toBe(auditEnv);
  });

  const unavailable = Object.assign(new Error('audit failed'), {
    stderr: 'npm warn audit 400 Bad Request - POST https://registry.npmjs.org/-/npm/v1/security/audits/quick'
  });

  it('recovers after two failed bulk requests', async () => {
    const wait = vi.fn(async () => {});
    const disconnected = Object.assign(new Error('audit failed'), {
      stderr: 'npm warn audit request to https://registry.npmjs.org/-/npm/v1/security/audits/quick failed, reason: '
    });
    const audit = vi.fn(() => 'found 0 vulnerabilities')
      .mockImplementationOnce(() => { throw unavailable; })
      .mockImplementationOnce(() => { throw disconnected; });
    await expect(auditProductionDependencies(audit, wait)).resolves.toBe('found 0 vulnerabilities');
    expect(wait.mock.calls).toEqual([[1000], [4000]]);
  });

  it('fails if the endpoint stays unavailable', async () => {
    const audit = vi.fn(() => { throw unavailable; });
    await expect(auditProductionDependencies(audit, async () => {})).rejects.toBe(unavailable);
    expect(audit).toHaveBeenCalledTimes(3);
  });

  it('retries other audit endpoint failures only once', async () => {
    const failure = Object.assign(new Error('npm audit failed'), { stderr: 'npm error audit endpoint returned an error' });
    const audit = vi.fn(() => { throw failure; });
    await expect(auditProductionDependencies(audit, async () => {})).rejects.toBe(failure);
    expect(audit).toHaveBeenCalledTimes(2);
  });

  it('propagates vulnerability findings immediately', async () => {
    const finding = Object.assign(new Error('audit failed'), { stdout: '1 high severity vulnerability', stderr: '' });
    const audit = vi.fn(() => { throw finding; });
    await expect(auditProductionDependencies(audit, async () => {})).rejects.toBe(finding);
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
      env: releaseCommandEnvironment(command, args, environment)
    });

    const audit = await auditProductionDependencies(() => execute('npm', ['audit', '--omit=dev', '--fetch-retries=0', '--fetch-timeout=7000']));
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
