import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, appendFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runConsumerSmoke } from './npm-consumer-smoke.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const rootDefault = path.resolve(path.dirname(scriptPath), '..');
export const EXPECTED_PACKAGE_NAME = '@unson/brainbase-mcp';
export const NPM_PUBLISH_GIT_REF = 'refs/heads/main';
export const NPM_PUBLISH_WORKFLOW_REF =
  'Unson-LLC/brainbase/.github/workflows/npm-publish.yml@refs/heads/main';
export const NPM_PUBLISH_TRUSTED_BRANCH_REF = 'origin/main';

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(scriptPath);
  } catch {
    return path.resolve(process.argv[1]) === scriptPath;
  }
}

export function parseSemver(value) {
  const match = `${value}`.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u);
  if (!match) throw new Error(`Invalid SemVer: ${value}`);
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4]?.split('.') ?? []
  };
}

export function compareSemver(leftValue, rightValue) {
  const left = parseSemver(leftValue);
  const right = parseSemver(rightValue);
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1;
  }
  if (!left.prerelease.length && right.prerelease.length) return 1;
  if (left.prerelease.length && !right.prerelease.length) return -1;
  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index += 1) {
    const leftPart = left.prerelease[index];
    const rightPart = right.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumeric = /^\d+$/u.test(leftPart);
    const rightNumeric = /^\d+$/u.test(rightPart);
    if (leftNumeric && rightNumeric) return Number(leftPart) > Number(rightPart) ? 1 : -1;
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return leftPart > rightPart ? 1 : -1;
  }
  return 0;
}

export function npmDistTag(version) {
  const { prerelease } = parseSemver(version);
  if (!prerelease.length) return 'latest';
  const candidate = prerelease[0].toLowerCase();
  const looksLikeSemverRange = candidate === 'x' || /^v\d+(?:\.\d+){0,2}(?:[-+].*)?$/iu.test(candidate);
  return /^[a-z][a-z0-9._-]*$/u.test(candidate) && !looksLikeSemverRange ? candidate : 'next';
}

export function releaseStagingTag(expectedSha) {
  if (!/^[0-9a-f]{40}$/u.test(expectedSha)) throw new Error('release staging tag requires a full lowercase git SHA');
  return `release-${expectedSha.slice(0, 12)}`;
}

export function planRelease(beforeVersion, afterVersion) {
  return {
    releaseRequired: compareSemver(afterVersion, beforeVersion) > 0,
    version: afterVersion
  };
}

export async function isVersionPublishedAtSha(
  packageName,
  version,
  expectedSha,
  metadata = readNpmMetadata,
  root = rootDefault
) {
  const published = await metadata(packageName, version, root);
  return Boolean(published && published.gitHead === expectedSha);
}

export function releaseCommandEnvironment(command, args, env) {
  if (command !== 'npm' || args[0] !== 'audit') return env;
  // On slower networks Node can abandon each registry IP before TCP connects.
  // Give each address time to respond without changing the overall fetch timeout.
  const flag = '--network-family-autoselection-attempt-timeout';
  if (!process.allowedNodeEnvironmentFlags.has(flag) || env.NODE_OPTIONS?.includes(flag)) return env;
  return { ...env, NODE_OPTIONS: [env.NODE_OPTIONS, `${flag}=2000`].filter(Boolean).join(' ') };
}

function run(command, args, cwd = rootDefault) {
  const result = spawnSync(command, args, {
    cwd,
    env: releaseCommandEnvironment(command, args, process.env),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (result.error || result.status !== 0) {
    const error = new Error(result.error?.message ?? `Command failed: ${command} (exit ${result.status ?? 'unknown'})`);
    error.stdout = result.stdout;
    error.stderr = result.stderr;
    throw error;
  }
  const diagnostic = redactCommandDiagnostic(result.stderr).trim();
  if (diagnostic) process.stderr.write(`${diagnostic}\n`);
  return result.stdout.trim();
}

function redactCommandDiagnostic(value) {
  return `${value ?? ''}`
    .replace(/(?:npm|npmrc)_[A-Za-z0-9]{20,}/gu, '[REDACTED_NPM_TOKEN]')
    .replace(/((?:NPM_TOKEN|NODE_AUTH_TOKEN)\s*=\s*)\S+/giu, '$1[REDACTED]')
    .replace(/(\/\/[\w.-]+\/[\w./-]*:_authToken\s*=\s*)\S+/giu, '$1[REDACTED]');
}

export function commandFailureMessage(error) {
  const parts = [error?.message, error?.stdout, error?.stderr]
    .map(redactCommandDiagnostic)
    .map((part) => part.trim())
    .filter(Boolean);
  return [...new Set(parts)].join('\n');
}

function packageAt(root, ref) {
  return JSON.parse(run('git', ['show', `${ref}:package.json`], root));
}

function gitSha(root, ref = 'HEAD') {
  return run('git', ['rev-parse', ref], root);
}

async function currentPackage(root) {
  return JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
}

async function pathExists(file) {
  try {
    await access(file);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

async function stagePackageForPacking(root, stagingDirectory, { includeGenerated = true, gitHead = undefined } = {}) {
  const manifest = await currentPackage(root);
  const packageRoot = path.join(stagingDirectory, 'pack-input');
  const files = includeGenerated ? manifest.files ?? [] : (manifest.files ?? []).filter((entry) => entry !== 'dist');
  const stagedManifest = { ...manifest, files };
  if (gitHead !== undefined) stagedManifest.gitHead = gitHead;
  if (stagedManifest.scripts) {
    stagedManifest.scripts = { ...stagedManifest.scripts };
    // npm may run prepare while packing a local directory even when
    // --ignore-scripts is supplied. Pack input already contains generated
    // output, so lifecycle hooks must not rebuild the repository or staging
    // directory. Keep the source manifest unchanged for git consumers.
    for (const hook of ['prepack', 'prepare', 'postpack']) delete stagedManifest.scripts[hook];
    if (!Object.keys(stagedManifest.scripts).length) delete stagedManifest.scripts;
  }
  await mkdir(packageRoot, { recursive: true });
  await writeFile(path.join(packageRoot, 'package.json'), `${JSON.stringify(stagedManifest, null, 2)}\n`);

  for (const entry of files) {
    const source = path.join(root, entry);
    const destination = path.join(packageRoot, entry);
    if (!(await pathExists(source))) continue;

    // Copy generated output into the package staging area without invoking
    // prepare/build. The repository dist must never be written by packaging;
    // any build that precedes this operation owns the repository output.
    await cp(source, destination, { recursive: true });
  }
  return { packageRoot, manifest: stagedManifest };
}

// Registry reads must revalidate against the registry instead of trusting the
// local npm cache: the pre-publish lookup caches a packument without the new
// version (served as E404 "No match found for version") for its max-age.
export const NPM_REGISTRY_ONLINE_FLAG = '--prefer-online';

export function readNpmMetadata(packageName, version, root = rootDefault, spawn = spawnSync, { bypassCache = false } = {}) {
  const args = ['view', `${packageName}@${version}`, 'version', 'gitHead', 'dist.integrity', '--json', NPM_REGISTRY_ONLINE_FLAG];
  // A throwaway cache directory guarantees no cached pre-publish 404/packument
  // can be replayed, even if revalidation is short-circuited by npm.
  const cacheDirectory = bypassCache ? mkdtempSync(path.join(tmpdir(), 'brainbase-npm-readback-cache-')) : null;
  if (cacheDirectory) args.push('--cache', cacheDirectory);
  let result;
  try {
    result = spawn('npm', args, { cwd: root, encoding: 'utf8' });
  } finally {
    if (cacheDirectory) rmSync(cacheDirectory, { recursive: true, force: true });
  }
  if (result.status !== 0) {
    const diagnostic = `${result.stderr ?? ''}\n${result.stdout ?? ''}`;
    if (/E404|404 Not Found|is not in this registry/iu.test(diagnostic)) return null;
    throw new Error(`npm metadata lookup failed for ${packageName}@${version}: ${diagnostic.trim() || `exit ${result.status}`}`);
  }
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`npm metadata lookup returned invalid JSON: ${error.message}`);
  }
}

function publishedIntegrity(metadata) {
  return metadata?.['dist.integrity'] ?? metadata?.dist?.integrity;
}

export function assertPublishedMetadata(metadata, packageName, version, expectedSha, expectedIntegrity = undefined) {
  if (!metadata || metadata.version !== version || metadata.gitHead !== expectedSha) {
    throw new Error(`${packageName}@${version} does not match expected gitHead ${expectedSha}; published versions are immutable`);
  }
  if (expectedIntegrity && publishedIntegrity(metadata) !== expectedIntegrity) {
    throw new Error(`${packageName}@${version} registry integrity does not match the validated release artifact; published versions are immutable`);
  }
}

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// Window: 24 attempts with 23 waits (1+2+4+8+16 s backoff, then 18x30 s)
// wait 571 s in total. The registry packument is served with
// `Cache-Control: max-age=300`
// (CDN can keep the pre-publish document for up to 300 s), and run
// 38726775296 saw 0.41.6 appear ~96 s after `npm publish` while the old
// 8-attempt window (91 s) had already given up. Run 39350202761 then
// showed that the 15-attempt window (301 s) can still expire before the
// published version is visible. Keep the retry window below the 15-minute
// publish-job timeout while allowing delayed registry propagation to settle.
export const NPM_REGISTRY_CONVERGENCE_ATTEMPTS = 24;
export const NPM_REGISTRY_CONVERGENCE_MAX_DELAY_MS = 30_000;

export function npmRegistryConvergenceDelays(attempts = NPM_REGISTRY_CONVERGENCE_ATTEMPTS) {
  return Array.from({ length: Math.max(attempts - 1, 0) }, (_, index) => Math.min(2 ** index * 1000, NPM_REGISTRY_CONVERGENCE_MAX_DELAY_MS));
}

async function retry(operation, attempts = NPM_REGISTRY_CONVERGENCE_ATTEMPTS, delay = wait) {
  let lastError;
  for (let index = 0; index < attempts; index += 1) {
    try {
      const result = await operation(index);
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    if (index < attempts - 1) {
      await delay(Math.min(2 ** index * 1000, NPM_REGISTRY_CONVERGENCE_MAX_DELAY_MS));
    }
  }
  if (lastError) throw lastError;
  throw new Error(`npm registry did not converge after ${attempts} attempts`);
}

export async function reconcileDistTag(packageName, version, root, execute = run) {
  const tag = npmDistTag(version);
  const versions = JSON.parse(execute('npm', ['view', packageName, 'versions', '--json', NPM_REGISTRY_ONLINE_FLAG], root));
  const list = Array.isArray(versions) ? versions : [versions];
  const eligible = list.filter((candidate) => npmDistTag(candidate) === tag).sort(compareSemver);
  const desired = eligible.at(-1);
  if (!desired) throw new Error(`No published version is eligible for npm dist-tag ${tag}`);
  const currentTags = JSON.parse(execute('npm', ['view', packageName, 'dist-tags', '--json', NPM_REGISTRY_ONLINE_FLAG], root));
  const current = currentTags[tag];
  if (current && npmDistTag(current) === tag && compareSemver(current, desired) >= 0) {
    return { tag, version: current };
  }
  if (current !== desired) {
    execute('npm', ['dist-tag', 'add', `${packageName}@${desired}`, tag], root);
  }
  return { tag, version: desired };
}

async function removeReleaseStagingTag(packageName, version, expectedSha, root, execute = run) {
  const tag = releaseStagingTag(expectedSha);
  const currentTags = JSON.parse(execute('npm', ['view', packageName, 'dist-tags', '--json', NPM_REGISTRY_ONLINE_FLAG], root));
  if (currentTags[tag] !== version) return { status: 'not_present', tag };
  try {
    execute('npm', ['dist-tag', 'rm', packageName, tag], root);
    return { status: 'removed', tag };
  } catch (error) {
    if (/\bE403\b|403 Forbidden/iu.test(commandFailureMessage(error))) {
      return { status: 'blocked', tag, reason: 'registry_permission_denied' };
    }
    throw error;
  }
}

function expectedDistTag(packageName, version, root, execute = run) {
  const tag = npmDistTag(version);
  const versions = JSON.parse(execute('npm', ['view', packageName, 'versions', '--json', NPM_REGISTRY_ONLINE_FLAG], root));
  const list = Array.isArray(versions) ? versions : [versions];
  const eligible = list.filter((candidate) => npmDistTag(candidate) === tag).sort(compareSemver);
  const desired = eligible.at(-1);
  if (!desired) throw new Error(`No published version is eligible for npm dist-tag ${tag}`);
  const currentTags = JSON.parse(execute('npm', ['view', packageName, 'dist-tags', '--json', NPM_REGISTRY_ONLINE_FLAG], root));
  return { tag, desired, current: currentTags[tag] };
}

export function assertTrustedCommit(root, expectedSha, trustedRef, execute = run) {
  if (!trustedRef) throw new Error('publish requires --trusted-ref <reviewed-default-branch-ref>');
  try {
    execute('git', ['merge-base', '--is-ancestor', expectedSha, trustedRef], root);
  } catch {
    throw new Error(`release commit ${expectedSha} is not reachable from trusted ref ${trustedRef}`);
  }
}

export function assertCleanCheckout(root, execute = run) {
  const status = execute('git', ['status', '--porcelain=v1', '--untracked-files=all'], root);
  if (status) throw new Error('release checkout must be clean and identical to git HEAD');
}

async function sha256(file) {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

async function sha512Integrity(file) {
  return `sha512-${createHash('sha512').update(await readFile(file)).digest('base64')}`;
}

function packedResult(output, expectedVersion) {
  const packed = JSON.parse(output);
  const result = Array.isArray(packed) ? packed[0] : packed;
  if (result?.name !== EXPECTED_PACKAGE_NAME || result?.version !== expectedVersion || !result?.filename) {
    throw new Error('npm pack did not produce the expected Brainbase package artifact');
  }
  return result;
}

export async function createReleaseArtifact(root, artifactDirectory, expectedVersion, expectedSha, execute = run) {
  const stagingDirectory = await mkdtemp(path.join(artifactDirectory, '.brainbase-npm-pack-'));
  try {
    const { packageRoot: packInputRoot, manifest: stagedManifest } = await stagePackageForPacking(root, stagingDirectory, {
      gitHead: expectedSha
    });
    if (stagedManifest.name !== EXPECTED_PACKAGE_NAME || stagedManifest.version !== expectedVersion) {
      throw new Error('packed manifest does not match the expected Brainbase package identity');
    }

    const final = packedResult(execute(
      'npm',
      ['pack', packInputRoot, '--ignore-scripts', '--json', '--pack-destination', artifactDirectory],
      root
    ), expectedVersion);
    const tarballPath = path.resolve(artifactDirectory, final.filename);
    if (!tarballPath.startsWith(`${artifactDirectory}${path.sep}`)) {
      throw new Error('npm pack returned an artifact outside the validation directory');
    }

    const finalManifest = JSON.parse(execute('tar', ['-xOf', tarballPath, 'package/package.json'], root));
    if (finalManifest.name !== EXPECTED_PACKAGE_NAME || finalManifest.version !== expectedVersion || finalManifest.gitHead !== expectedSha) {
      throw new Error('release tarball manifest is not bound to the expected package, version, and git HEAD');
    }
    return {
      tarballPath,
      tarballSha256: await sha256(tarballPath),
      tarballIntegrity: await sha512Integrity(tarballPath)
    };
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }
}

export async function packFilesInIsolation(root, execute = run) {
  const stagingDirectory = await mkdtemp(path.join(tmpdir(), 'brainbase-npm-pack-dry-run-'));
  try {
    // Repository hygiene validates the package manifest and public static
    // files. Exclude generated dist from this dry-run so it cannot race with
    // a concurrent root build; release artifact validation copies the current
    // generated dist into its own staging directory below.
    const { packageRoot, manifest } = await stagePackageForPacking(root, stagingDirectory, { includeGenerated: false });
    const packed = packedResult(execute(
      'npm',
      ['pack', packageRoot, '--dry-run', '--ignore-scripts', '--json'],
      root
    ), manifest.version);
    return packed.files.map((file) => file.path);
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }
}

export async function auditProductionDependencies(runAudit, wait = delay) {
  // npm falls back to the retired quick endpoint when the bulk request fails.
  // Space out fresh bulk requests and keep the final failure visible.
  for (const [attempt, backoff] of [1000, 4000].entries()) {
    try {
      return runAudit();
    } catch (error) {
      if (!(error instanceof Error && 'stderr' in error)) throw error;
      const stderr = String(error.stderr);
      const quickEndpoint = 'https://registry.npmjs.org/-/npm/v1/security/audits/quick';
      const quickFailure = stderr.includes(`400 Bad Request - POST ${quickEndpoint}`) ||
        stderr.includes(`request to ${quickEndpoint} failed`);
      if (!quickFailure && (attempt > 0 || !stderr.includes('audit endpoint returned an error'))) throw error;
      await wait(backoff);
    }
  }
  return runAudit();
}

export async function validateRelease(
  root,
  proofFile,
  expectedVersion,
  expectedSha,
  execute = run,
  createArtifact = createReleaseArtifact,
  consumerSmoke = runConsumerSmoke,
  { skipTests = false } = {}
) {
  execute('npm', ['run', 'build'], root);
  if (!skipTests) {
    // Shared self-hosted runners execute several jobs at once. Cap validation at
    // six thread workers with bounded scheduling headroom; dist/ was just built
    // above so consumer smoke tests skip redundant rebuilds.
    const previousSkipBuild = process.env.BRAINBASE_TEST_SKIP_BUILD;
    process.env.BRAINBASE_TEST_SKIP_BUILD = '1';
    try {
      execute('npm', ['test', '--', '--maxWorkers=6', '--testTimeout=30000', '--hookTimeout=30000'], root);
    } finally {
      if (previousSkipBuild === undefined) delete process.env.BRAINBASE_TEST_SKIP_BUILD;
      else process.env.BRAINBASE_TEST_SKIP_BUILD = previousSkipBuild;
    }
  }
  await auditProductionDependencies(() => execute('npm', ['audit', '--omit=dev'], root));
  const artifactDirectory = path.resolve(path.dirname(proofFile));
  const artifact = await createArtifact(root, artifactDirectory, expectedVersion, expectedSha, execute);
  await consumerSmoke(artifact.tarballPath);
  return artifact;
}

export async function validateReleaseCandidate({
  root = rootDefault,
  packageName,
  version,
  expectedSha,
  trustedRef,
  proofFile,
  skipTests = false,
  execute = run,
  validate = validateRelease,
  createArtifact = createReleaseArtifact,
  consumerSmoke = runConsumerSmoke
}) {
  if (packageName !== EXPECTED_PACKAGE_NAME) {
    throw new Error(`publication authority is fixed to ${EXPECTED_PACKAGE_NAME}`);
  }
  const packageJson = await currentPackage(root);
  if (packageJson.name !== packageName) throw new Error(`package name mismatch: expected ${packageName}, found ${packageJson.name}`);
  if (packageJson.version !== version) throw new Error(`package version mismatch: expected ${version}, found ${packageJson.version}`);
  const checkoutSha = gitSha(root);
  if (checkoutSha !== expectedSha) throw new Error(`git HEAD mismatch: expected ${expectedSha}, found ${checkoutSha}`);
  assertTrustedCommit(root, expectedSha, trustedRef, execute);
  assertCleanCheckout(root, execute);
  if (!proofFile) throw new Error('validation requires an external proof file path');
  assertProofOutsideRepository(root, proofFile);
  const artifact = await validate(root, proofFile, version, expectedSha, execute, createArtifact, consumerSmoke, { skipTests });
  assertCleanCheckout(root, execute);
  return { packageName, version, expectedSha, trustedRef, ...artifact };
}

function assertValidationProof(proof, expected) {
  for (const key of ['packageName', 'version', 'expectedSha', 'trustedRef']) {
    if (proof?.[key] !== expected[key]) throw new Error(`validation proof mismatch for ${key}`);
  }
  if (!proof?.tarballPath || !proof?.tarballSha256 || !proof?.tarballIntegrity) {
    throw new Error('validation proof is missing the release artifact digest');
  }
}

async function assertValidatedArtifact(root, proof) {
  assertProofOutsideRepository(root, proof.tarballPath);
  const actualSha256 = await sha256(proof.tarballPath);
  const actualIntegrity = await sha512Integrity(proof.tarballPath);
  if (actualSha256 !== proof.tarballSha256 || actualIntegrity !== proof.tarballIntegrity) {
    throw new Error('validated release artifact digest mismatch');
  }
}

export async function reconcileNpmRelease({
  root = rootDefault,
  packageName,
  version,
  expectedSha,
  trustedRef,
  provenance = false,
  metadata = readNpmMetadata,
  execute = run,
  delay = wait,
  validationProof,
  reconcileTag = reconcileDistTag,
  cleanupStagingTag = removeReleaseStagingTag
}) {
  if (packageName !== EXPECTED_PACKAGE_NAME) {
    throw new Error(`publication authority is fixed to ${EXPECTED_PACKAGE_NAME}`);
  }
  const packageJson = await currentPackage(root);
  if (packageJson.name !== packageName) throw new Error(`package name mismatch: expected ${packageName}, found ${packageJson.name}`);
  if (packageJson.version !== version) throw new Error(`package version mismatch: expected ${version}, found ${packageJson.version}`);
  const checkoutSha = gitSha(root);
  if (checkoutSha !== expectedSha) throw new Error(`git HEAD mismatch: expected ${expectedSha}, found ${checkoutSha}`);
  assertTrustedCommit(root, expectedSha, trustedRef, execute);
  assertCleanCheckout(root, execute);
  assertValidationProof(validationProof, { packageName, version, expectedSha, trustedRef });
  await assertValidatedArtifact(root, validationProof);

  let published = await metadata(packageName, version, root);
  if (published) {
    assertPublishedMetadata(published, packageName, version, expectedSha, validationProof.tarballIntegrity);
  } else {
    const args = ['publish', validationProof.tarballPath, '--ignore-scripts', '--access', 'public', '--tag', releaseStagingTag(expectedSha)];
    if (provenance) args.push('--provenance');
    execute('npm', args, root);
    published = await retry(async (attempt) => {
      // The first readback revalidates online; later attempts also bypass the
      // local cache so a 404 remembered from the pre-publish lookup is never replayed.
      const candidate = await metadata(packageName, version, root, undefined, { bypassCache: attempt > 0 });
      if (!candidate) return null;
      assertPublishedMetadata(candidate, packageName, version, expectedSha, validationProof.tarballIntegrity);
      return candidate;
    }, NPM_REGISTRY_CONVERGENCE_ATTEMPTS, delay);
  }
  const distTag = await reconcileTag(packageName, version, root, execute);
  const stagingTagCleanup = await cleanupStagingTag(packageName, version, expectedSha, root, execute);
  return {
    packageName,
    version,
    gitHead: published.gitHead,
    integrity: publishedIntegrity(published),
    distTag,
    stagingTagCleanup
  };
}

export async function verifyNpmRelease({
  root = rootDefault,
  packageName,
  version,
  expectedSha,
  metadata = readNpmMetadata,
  execute = run
}) {
  if (packageName !== EXPECTED_PACKAGE_NAME) {
    throw new Error(`publication authority is fixed to ${EXPECTED_PACKAGE_NAME}`);
  }
  const packageJson = await currentPackage(root);
  if (packageJson.name !== packageName || packageJson.version !== version) {
    throw new Error(`package identity mismatch: expected ${packageName}@${version}`);
  }
  if (gitSha(root) !== expectedSha) throw new Error(`git HEAD mismatch: expected ${expectedSha}`);
  const published = await metadata(packageName, version, root);
  if (!published) throw new Error(`${packageName}@${version} is not published`);
  assertPublishedMetadata(published, packageName, version, expectedSha);
  const distTag = expectedDistTag(packageName, version, root, execute);
  if (distTag.current !== distTag.desired) {
    throw new Error(`npm dist-tag ${distTag.tag} points to ${distTag.current ?? 'nothing'}, expected ${distTag.desired}`);
  }
  return { packageName, version, gitHead: published.gitHead, distTag: { tag: distTag.tag, version: distTag.desired } };
}

async function writeOutputs(values) {
  const content = Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n') + '\n';
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, content);
  else process.stdout.write(content);
}

function option(args, name, fallback = undefined) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

function assertProofOutsideRepository(root, proofFile) {
  const repository = path.resolve(root) + path.sep;
  const proof = path.resolve(proofFile);
  if (proof === path.resolve(root) || proof.startsWith(repository)) {
    throw new Error('validation proof must be written outside the repository');
  }
}

function decodeJwtPayload(token) {
  const segments = token.split('.');
  if (segments.length !== 3) throw new Error('GitHub Actions OIDC response is not a JWT');
  try {
    return JSON.parse(Buffer.from(segments[1], 'base64url').toString('utf8'));
  } catch {
    throw new Error('GitHub Actions OIDC JWT payload is invalid');
  }
}

export function classifyOidcEndpoint(rawEndpoint) {
  const result = {
    url_present: typeof rawEndpoint === 'string' && rawEndpoint.length > 0,
    parse_ok: false,
    protocol_https: false,
    hostname_trusted: false,
    raw_authority_colon: false,
    userinfo_present: false,
    normalized_nondefault_port: false
  };
  if (!result.url_present) return result;
  try {
    const endpoint = new URL(rawEndpoint);
    const rawAuthority = rawEndpoint.match(/^https?:\/\/([^/?#]*)/iu)?.[1] ?? '';
    result.parse_ok = true;
    result.protocol_https = endpoint.protocol === 'https:';
    result.hostname_trusted = /^[a-z0-9-]+\.actions\.githubusercontent\.com$/u.test(endpoint.hostname);
    result.raw_authority_colon = rawAuthority.includes(':');
    result.userinfo_present = Boolean(endpoint.username || endpoint.password);
    result.normalized_nondefault_port = endpoint.port !== '';
    return result;
  } catch {
    return result;
  }
}

export async function assertSerializedPublicationContext(environment = process.env, request = fetch) {
  if (environment.BRAINBASE_NPM_OIDC_DIAGNOSTIC === 'true') {
    const classification = classifyOidcEndpoint(environment.ACTIONS_ID_TOKEN_REQUEST_URL);
    throw new Error(`GitHub Actions OIDC diagnostic ${JSON.stringify(classification)}`);
  }
  if (
    environment.GITHUB_ACTIONS !== 'true' ||
    environment.GITHUB_REPOSITORY !== 'Unson-LLC/brainbase' ||
    !environment.GITHUB_RUN_ID ||
    environment.BRAINBASE_NPM_PUBLISH_SERIALIZED !== 'true' ||
    !environment.ACTIONS_ID_TOKEN_REQUEST_URL ||
    !environment.ACTIONS_ID_TOKEN_REQUEST_TOKEN
  ) {
    throw new Error('publish is restricted to the serialized GitHub Actions workflow; use `gh workflow run npm-publish.yml --ref develop -f release_ref=<ref>`');
  }
  let oidcUrl;
  try {
    oidcUrl = new URL(environment.ACTIONS_ID_TOKEN_REQUEST_URL);
  } catch {
    throw new Error('GitHub Actions OIDC endpoint is not trusted');
  }
  const rawAuthority = environment.ACTIONS_ID_TOKEN_REQUEST_URL.match(/^https?:\/\/([^/?#]*)/iu)?.[1] ?? '';
  const trustedOidcHostname = /^[a-z0-9-]+\.actions\.githubusercontent\.com$/u;
  if (
    oidcUrl.protocol !== 'https:' ||
    !trustedOidcHostname.test(oidcUrl.hostname) ||
    rawAuthority.includes(':') ||
    oidcUrl.username ||
    oidcUrl.password
  ) {
    throw new Error('GitHub Actions OIDC endpoint is not trusted');
  }
  const audience = 'brainbase-npm-publish';
  oidcUrl.searchParams.set('audience', audience);
  const response = await request(oidcUrl, {
    headers: { Authorization: `Bearer ${environment.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
    redirect: 'error'
  });
  if (!response.ok) throw new Error(`GitHub Actions OIDC attestation failed with HTTP ${response.status}`);
  const body = await response.json();
  if (!body || typeof body.value !== 'string') throw new Error('GitHub Actions OIDC response did not contain a token');
  const claims = decodeJwtPayload(body.value);
  const trustedWorkflowRef = NPM_PUBLISH_WORKFLOW_REF;
  if (
    claims.iss !== 'https://token.actions.githubusercontent.com' ||
    claims.aud !== audience ||
    claims.repository !== environment.GITHUB_REPOSITORY ||
    String(claims.run_id) !== String(environment.GITHUB_RUN_ID) ||
    claims.workflow_ref !== trustedWorkflowRef ||
    claims.ref !== NPM_PUBLISH_GIT_REF
  ) {
    throw new Error('GitHub Actions OIDC claims do not match the serialized npm publication workflow');
  }
}

export async function resolveReleasePlan(
  beforeRef,
  afterRef,
  { root = rootDefault, metadata = readNpmMetadata } = {}
) {
  const beforePackage = packageAt(root, beforeRef);
  const afterPackage = packageAt(root, afterRef);
  if (beforePackage.name !== EXPECTED_PACKAGE_NAME || afterPackage.name !== EXPECTED_PACKAGE_NAME) {
    throw new Error(`publication authority is fixed to ${EXPECTED_PACKAGE_NAME}`);
  }
  const plan = planRelease(beforePackage.version, afterPackage.version);
  const sha = gitSha(root, afterRef);
  let releaseRequired = plan.releaseRequired;
  if (
    releaseRequired &&
    await isVersionPublishedAtSha(EXPECTED_PACKAGE_NAME, plan.version, sha, metadata, root)
  ) {
    releaseRequired = false;
  }
  return {
    release_required: releaseRequired,
    package_name: afterPackage.name,
    version: plan.version,
    sha
  };
}

async function main(args) {
  const [command, ...rest] = args;
  if (command === 'plan') {
    const before = option(rest, '--before');
    const after = option(rest, '--after');
    if (!before || !after) throw new Error('Usage: npm-release.mjs plan --before <git-ref> --after <git-ref>');
    await writeOutputs(await resolveReleasePlan(before, after));
    return;
  }
  if (command === 'already-published') {
    const version = option(rest, '--version');
    const expectedSha = option(rest, '--sha');
    if (!version || !expectedSha) {
      throw new Error('Usage: npm-release.mjs already-published --version <version> --sha <git-sha>');
    }
    const skip = await isVersionPublishedAtSha(EXPECTED_PACKAGE_NAME, version, expectedSha);
    process.exitCode = skip ? 0 : 1;
    return;
  }
  if (command === 'validate' || command === 'publish' || command === 'verify') {
    const packageJson = await currentPackage(rootDefault);
    const version = option(rest, '--version', packageJson.version);
    const expectedSha = gitSha(rootDefault, option(rest, '--sha', 'HEAD'));
    const trustedRef = option(rest, '--trusted-ref');
    if (command === 'validate') {
      const proofFile = option(rest, '--proof-file');
      if (!proofFile) throw new Error('validate requires --proof-file <path-outside-repository>');
      assertProofOutsideRepository(rootDefault, proofFile);
      const result = await validateReleaseCandidate({
        packageName: EXPECTED_PACKAGE_NAME,
        version,
        expectedSha,
        trustedRef,
        proofFile,
        skipTests: rest.includes('--skip-tests')
      });
      await writeFile(proofFile, `${JSON.stringify(result)}\n`, { mode: 0o600 });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return;
    }
    let result;
    if (command === 'verify') {
      result = await verifyNpmRelease({ packageName: EXPECTED_PACKAGE_NAME, version, expectedSha });
    } else {
      await assertSerializedPublicationContext();
      const proofFile = option(rest, '--proof-file');
      if (!proofFile) throw new Error('publish requires --proof-file <validated-release-proof>');
      assertProofOutsideRepository(rootDefault, proofFile);
      const validationProof = JSON.parse(await readFile(proofFile, 'utf8'));
      const tarballFile = option(rest, '--tarball-file');
      if (tarballFile) validationProof.tarballPath = path.resolve(tarballFile);
      result = await reconcileNpmRelease({
          packageName: EXPECTED_PACKAGE_NAME,
          version,
          expectedSha,
          trustedRef,
          provenance: rest.includes('--provenance'),
          validationProof
      });
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  throw new Error('Usage: npm-release.mjs <plan|already-published|validate|publish|verify>');
}

if (isDirectInvocation()) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(commandFailureMessage(error));
    process.exitCode = 1;
  });
}
