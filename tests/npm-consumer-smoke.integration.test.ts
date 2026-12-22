import { execFileSync } from 'node:child_process';
import { access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureBuiltPackage, getConsumerReleaseArtifact } from './helpers/consumer-build-guard.js';

// The fresh install starts with an empty npm cache and may retry registry requests.
const NPM_CONSUMER_SMOKE_TIMEOUT_MS = 300_000;
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('npm tarball consumer smoke', () => {
  it('runs the public CLI and MCP tools/list plus the public runner API from a fresh installed consumer', async () => {
    const root = process.cwd();
    const artifactRoot = await mkdtemp(path.join(tmpdir(), 'brainbase-consumer-artifact-'));
    temporaryRoots.push(artifactRoot);
    const npmUserConfig = path.join(artifactRoot, 'user-npmrc');
    const npmGlobalConfig = path.join(artifactRoot, 'global-npmrc');
    const npmCache = path.join(artifactRoot, 'cache');
    await writeFile(npmUserConfig, '');
    await writeFile(npmGlobalConfig, '');
    const environment = {
      ...process.env,
      NPM_TOKEN: undefined,
      NODE_AUTH_TOKEN: undefined,
      NPM_CONFIG_USERCONFIG: npmUserConfig,
      NPM_CONFIG_GLOBALCONFIG: npmGlobalConfig,
      NPM_CONFIG_CACHE: npmCache
    };
    const execute = (command: string, args: string[], cwd = root): string => execFileSync(command, args, {
      cwd,
      encoding: 'utf8',
      env: environment
    });
    ensureBuiltPackage(root, execute);
    const sha = execute('git', ['rev-parse', 'HEAD']).trim();
    const version = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
    const artifact = await getConsumerReleaseArtifact(root, artifactRoot, version, sha, execute);

    const packageDirectory = path.join(artifactRoot, 'node_modules/@unson/brainbase-mcp');
    const consumerSource = path.join(artifactRoot, 'judgment-runtime-package-consumer.mts');
    await mkdir(packageDirectory, { recursive: true });
    await copyFile(path.join(root, 'tests/fixtures/judgment-runtime-package-consumer.mts'), consumerSource);
    execute('tar', ['-xzf', artifact.tarballPath, '-C', packageDirectory, '--strip-components=1']);
    execute(process.execPath, [
      path.join(root, 'node_modules/typescript/bin/tsc'),
      '--strict', '--target', 'es2022', '--module', 'nodenext', consumerSource
    ]);
    execute(process.execPath, [path.join(artifactRoot, 'judgment-runtime-package-consumer.mjs')]);

    const smokeEnvironment = {
      ...environment,
      npm_execpath: undefined,
      PATH: path.join(root, 'node_modules', '.bin'),
      NODE_PATH: path.join(root, 'node_modules'),
      NODE_OPTIONS: '--no-warnings',
      NPM_CONFIG_REGISTRY: 'https://registry-user:registry-password@example.invalid/',
      HTTPS_PROXY: 'http://proxy-user:proxy-password@example.invalid:8080'
    };
    const smokeOutput = execFileSync(process.execPath, [
      path.join(root, 'scripts/npm-consumer-smoke.mjs'), artifact.tarballPath
    ], {
      cwd: root,
      encoding: 'utf8',
      env: smokeEnvironment
    });
    const result = JSON.parse(smokeOutput);

    expect(result).toMatchObject({
      packageName: '@unson/brainbase-mcp',
      version,
      cli: {
        help: 'passed',
        start: 'passed',
        seed: 'passed',
        doctor: 'passed'
      },
      mcp: {
        toolsList: 'passed',
        authToolCases: 17,
        contextReadback: 'passed'
      },
      ontologyFoundation: {
        subpathImport: 'passed',
        moduleResolution: 'dist/ontology-foundation.js'
      },
      judgmentDag: {
        subpathImport: 'passed',
        legacyDeepImport: 'passed',
        canonicalTask: {
          subpathImport: 'passed',
          create: 'passed',
          list: 'passed',
          moduleResolution: expect.stringMatching(/^dist\/canonical-task-service\.js$/u)
        },
        organizationConnection: {
          subpathImport: 'passed',
          start: 'passed',
          complete: 'passed',
          readback: 'passed',
          replay: 'passed',
          moduleResolution: expect.stringMatching(/^dist\/organization-connection\.js$/u)
        },
        contractArtifacts: {
          schema: 'passed',
          fixture: 'passed',
          sourceLock: 'passed',
          digest: 'passed'
        },
        contractVerification: {
          sourceLockSources: 2,
          digestFiles: 6,
          aggregateDigest: expect.stringMatching(/^[a-f0-9]{64}$/u)
        },
        executionOrder: [
          'context.account', 'context.customer', 'judgment.fit', 'resource.scope',
          'execution.proposal', 'execution.outcome', 'evaluation.result'
        ],
        runnerExecution: {
          executionOrder: ['context.alpha', 'context.zeta', 'judgment.answer'],
          runnerVersions: [
            { runner_type: 'deterministic', version: 'consumer-deterministic-v1' }
          ],
          nodeRecords: [
            {
              node_id: 'context.alpha',
              runner_type: 'deterministic',
              runner_version: 'consumer-deterministic-v1',
              input_contract: 'consumer.runner.input.v1',
              output_contract: 'consumer.runner.output.v1',
              input: { source: 'consumer' },
              dependency_outputs: [],
              output: { node_id: 'context.alpha', source: 'consumer' }
            },
            {
              node_id: 'context.zeta',
              runner_type: 'deterministic',
              runner_version: 'consumer-deterministic-v1',
              input_contract: 'consumer.runner.input.v1',
              output_contract: 'consumer.runner.output.v1',
              input: { source: 'consumer' },
              dependency_outputs: [],
              output: { node_id: 'context.zeta', source: 'consumer' }
            },
            {
              node_id: 'judgment.answer',
              runner_type: 'deterministic',
              runner_version: 'consumer-deterministic-v1',
              input_contract: 'consumer.runner.input.v1',
              output_contract: 'consumer.runner.output.v1',
              input: { source: 'consumer' },
              dependency_outputs: [
                { node_id: 'context.alpha', output: { node_id: 'context.alpha', source: 'consumer' } },
                { node_id: 'context.zeta', output: { node_id: 'context.zeta', source: 'consumer' } }
              ],
              output: { node_id: 'judgment.answer', source: 'consumer' }
            }
          ],
          directDependencyOutputs: [
            { node_id: 'context.alpha', output: { node_id: 'context.alpha', source: 'consumer' } },
            { node_id: 'context.zeta', output: { node_id: 'context.zeta', source: 'consumer' } }
          ],
          immutable: true
        },
        runArtifact: {
          artifactId: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
          artifactVersion: 'judgment-dag-run-artifact.v1',
          saveStatus: 'created',
          saveProcessExited: true,
          freshProcessReload: 'passed',
          immutable: true,
          runnerInvocations: 0,
          moduleResolution: {
            saver: 'node_modules/@unson/brainbase-mcp/dist/judgment-dag.js',
            loader: 'node_modules/@unson/brainbase-mcp/dist/judgment-dag.js'
          }
        },
        replayEvaluation: {
          historicalReplay: 'passed',
          candidateReplay: 'passed',
          recordedContext: { source: 'consumer' },
          outcomeAttachmentIds: [
            expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
            expect.stringMatching(/^sha256:[a-f0-9]{64}$/u)
          ],
          eventSetId: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
          comparison: { baseline: 60, candidate: 80, delta: 20, event_count: 1 },
          immutable: true
        },
        negativeBoundaries: {
          missing_dependency: { status: 'passed', errorCode: 'missing_dependency' },
          cycle: { status: 'passed', errorCode: 'cycle' },
          mirror_mismatch: { status: 'passed', errorCode: 'invalid_contract' },
          scope_boundary_violation: { status: 'passed', errorCode: 'scope_boundary_violation' },
          invalid_contract: { status: 'passed', errorCode: 'invalid_contract' }
        }
      },
      runtime: {
        command: process.execPath,
        cliTarget: 'dist/cli.js',
        mcpTarget: 'dist/index.js'
      }
    });
    expect(result.consumerRoot).not.toContain(root);
    await expect(access(result.consumerRoot)).rejects.toMatchObject({ code: 'ENOENT' });
  }, NPM_CONSUMER_SMOKE_TIMEOUT_MS);
});
