import { createRequire } from 'node:module';

/** The common core every Brainbase deployment takes from npm (brainbase-project ADR-009). */
export const CORE_PACKAGE_NAME = '@unson/brainbase-mcp';

export type CorePackageVersion = {
  package: typeof CORE_PACKAGE_NAME;
  version: string;
  git_head: string | null;
};

export type RuntimeVersionReadback = {
  status: 200 | 503;
  body: {
    ready: boolean;
    reason?: 'runtime_version_unavailable';
    runtime?: {
      git: { sha: string; dirty: boolean };
      pid: number;
      started_at: string;
      core: CorePackageVersion;
    };
  };
};

type CoreManifest = { name?: unknown; version?: unknown; gitHead?: unknown };

const requireFromHere = createRequire(import.meta.url);

/**
 * The version of the common core this process loaded, read from the installed
 * package's manifest. A version published to npm carries the release commit as
 * `gitHead`; any other install reports null. ADR-009 V2 compares these across
 * deployments to find one that fell behind.
 */
export function readCorePackageVersion(
  readManifest: () => CoreManifest = () => requireFromHere(`${CORE_PACKAGE_NAME}/package.json`) as CoreManifest,
): CorePackageVersion {
  const manifest = readManifest();
  if (manifest?.name !== CORE_PACKAGE_NAME || typeof manifest.version !== 'string' || !manifest.version) {
    throw new Error(`${CORE_PACKAGE_NAME} manifest is missing its name or version`);
  }
  return {
    package: CORE_PACKAGE_NAME,
    version: manifest.version,
    git_head: typeof manifest.gitHead === 'string' && /^[0-9a-f]{40}$/.test(manifest.gitHead) ? manifest.gitHead : null,
  };
}

// Read once at startup: the manifest on disk can change under a running process.
const LOADED_CORE = readCorePackageVersion();

export function readRuntimeVersion(
  env: NodeJS.ProcessEnv = process.env,
  pid: number = process.pid,
  core: CorePackageVersion = LOADED_CORE,
): RuntimeVersionReadback {
  const gitSha = env.BRAINBASE_RUNTIME_GIT_SHA || '';
  const startedAt = env.BRAINBASE_RUNTIME_STARTED_AT || '';
  if (!/^[a-f0-9]{40}$/.test(gitSha) || !Number.isFinite(Date.parse(startedAt))) {
    return {
      status: 503,
      body: { ready: false, reason: 'runtime_version_unavailable' },
    };
  }

  return {
    status: 200,
    body: {
      ready: true,
      runtime: {
        git: { sha: gitSha, dirty: env.BRAINBASE_RUNTIME_GIT_DIRTY !== 'false' },
        pid,
        started_at: startedAt,
        core,
      },
    },
  };
}
