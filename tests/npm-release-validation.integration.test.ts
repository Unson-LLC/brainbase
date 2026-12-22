import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { auditProductionDependencies, createReleaseArtifact } from '../scripts/npm-release.mjs';

const NPM_RELEASE_VALIDATION_TIMEOUT_MS = 60_000;
const temporaryRoots: string[] = [];

const quickEndpoint = 'https://registry.npmjs.org/-/npm/v1/security/audits/quick';

describe('production audit retries', () => {
  const badRequest = Object.assign(new Error(), { stderr: `400 Bad Request - POST ${quickEndpoint}` });
  const networkError = Object.assign(new Error(), { stderr: `request to ${quickEndpoint} failed, reason: ` });

  it('retries both quick endpoint errors and returns the actual audit result', async () => {
    const audit = vi.fn()
      .mockImplementationOnce(() => { throw badRequest; })
      .mockImplementationOnce(() => { throw networkError; })
      .mockReturnValue('found 0 vulnerabilities');
    await expect(auditProductionDependencies(audit, async () => {})).resolves.toBe('found 0 vulnerabilities');
    expect(audit).toHaveBeenCalledTimes(3);
  });

  it('fails after three unsuccessful attempts', async () => {
    const audit = vi.fn(() => { throw networkError; });
    await expect(auditProductionDependencies(audit, async () => {})).rejects.toBe(networkError);
    expect(audit).toHaveBeenCalledTimes(3);
  });

  it('propagates vulnerability reports immediately', async () => {
    const report = Object.assign(new Error(), { stdout: '1 high severity vulnerability', stderr: '' });
    const audit = vi.fn(() => { throw report; });
    await expect(auditProductionDependencies(audit)).rejects.toBe(report);
    expect(audit).toHaveBeenCalledTimes(1);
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
    expect(audit).toHaveBeenNthCalledWith(1, {});
    const retryOptions = { NODE_OPTIONS: expect.stringMatching(/--dns-result-order=ipv4first$/u) };
    expect(audit).toHaveBeenNthCalledWith(2, retryOptions);
    expect(audit).toHaveBeenNthCalledWith(3, retryOptions);
    expect(wait.mock.calls).toEqual([[1000], [4000]]);
  });

  it('fails if the endpoint stays unavailable', async () => {
    const audit = vi.fn(() => { throw unavailable; });
    await expect(auditProductionDependencies(audit, async () => {})).rejects.toBe(unavailable);
    expect(audit).toHaveBeenCalledTimes(3);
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
    const execute = (command: string, args: string[], cwd = root, overrides: NodeJS.ProcessEnv = {}): string => execFileSync(command, args, {
      cwd,
      encoding: 'utf8',
      env: { ...environment, ...overrides }
    });

    const audit = await auditProductionDependencies((overrides: NodeJS.ProcessEnv) =>
      execute('npm', ['audit', '--omit=dev', '--fetch-retries=0', '--fetch-timeout=7000'], root, overrides)
    );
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
