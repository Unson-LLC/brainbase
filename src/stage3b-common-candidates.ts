import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface Stage3bMeshQueryRequest {
  queryId: string;
  from: string;
  to: string;
  question: string;
  scope?: string;
}

export interface Stage3bMeshSendReceipt {
  queryId: string;
  status: 'sent';
  receipt_kind: 'send_ack';
  answer_status: 'unknown';
}

export interface Stage3bCandidateModule {
  referenceKey?: (id: unknown, version: unknown) => string;
  validateCaptureProposal?: (value: unknown, options?: unknown) => unknown;
  validatePreviewAnswer?: (value: unknown, options?: unknown) => unknown;
  normalizePromotionPayload?: (value: unknown) => unknown;
  KnowledgePromotionService?: new (...args: any[]) => unknown;
  normalizeKnowledgeEvent?: (value: unknown) => unknown;
  normalizeMeshQueryRequest?: (value: unknown) => Stage3bMeshQueryRequest;
  createMeshSendReceipt?: (value: string) => Stage3bMeshSendReceipt;
  normalizeHonchoConfig?: (value: unknown) => unknown;
  createHonchoRequest?: (value: unknown) => unknown;
  honchoRequestUrl?: (config: unknown, request: unknown) => string;
  normalizeOnboardingPermissionSnapshot?: (value: unknown) => unknown;
  normalizeOnboardingSourceReceipt?: (value: unknown) => unknown;
  normalizeFirstValueRecord?: (value: unknown) => unknown;
  normalizeLocalMcpRuntimeDescriptor?: (value: unknown) => unknown;
  PERSONAL_KNOWLEDGE_CONTEXT_HEADER?: string;
  PERSONAL_KNOWLEDGE_CONTEXT_VERSION_HEADER?: string;
  PERSONAL_KNOWLEDGE_CONTRACT_VERSION?: number;
  validatePersonalKnowledgeContext?: (value: unknown) => unknown;
  encodePersonalKnowledgeContextHeader?: (value: unknown) => string;
  decodePersonalKnowledgeContextHeader?: (value: unknown) => unknown;
  assertPersonalKnowledgeContextMatch?: (expected: unknown, actual: unknown) => unknown;
  normalizePersonalKnowledgeEvent?: (value: unknown) => unknown;
  normalizePersonalKnowledgeSearchInput?: (query: string, limit?: number) => unknown;
  createPersonalKnowledgeClient?: (options: unknown) => unknown;
}

export interface Stage3bCommonCandidates {
  knowledgeCapturePreview: Stage3bCandidateModule;
  knowledgePromotion: Stage3bCandidateModule;
  knowledgeEvent: Stage3bCandidateModule;
  mesh: Stage3bCandidateModule;
  honcho: Stage3bCandidateModule;
  onboarding: Stage3bCandidateModule;
  mcpRuntime: Stage3bCandidateModule;
  personalKnowledge: Stage3bCandidateModule;
}

type CandidateManifest = {
  schema: string;
  package: string;
  version: string;
  gitHead: string | null;
  packSha256: string;
  files: Record<string, string>;
};

const PACKAGE_NAME = '@unson/brainbase-mcp';
const MANIFEST_SCHEMA = 'stage3b.common-candidate-manifest.v1';
const SUBPATHS = [
  'knowledge-capture-preview', 'knowledge-promotion', 'knowledge-event', 'mesh',
  'honcho', 'onboarding-runtime', 'mcp-runtime', 'personal-knowledge',
] as const;

function candidateRoot(env: NodeJS.ProcessEnv): string | undefined {
  const root = env.BRAINBASE_OSS_COMMON_CANDIDATE_ROOT?.trim();
  return root ? resolve(root) : undefined;
}

function candidateManifestPath(env: NodeJS.ProcessEnv): string {
  const manifest = env.BRAINBASE_OSS_COMMON_CANDIDATE_ROOT_MANIFEST?.trim();
  if (!manifest) throw new Error('stage3b_candidate_manifest_required');
  return resolve(manifest);
}

function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
}

function isWithinRoot(root: string, filePath: string): boolean {
  const rootPath = resolve(root);
  const candidatePath = resolve(filePath);
  const rootRelative = relative(rootPath, candidatePath);
  return rootRelative === '' || (!rootRelative.startsWith(`..${sep}`) && rootRelative !== '..' && !isAbsolute(rootRelative));
}

function readCandidateFile(root: string, relativePath: string): Buffer {
  const filePath = resolve(root, relativePath);
  if (!isWithinRoot(root, filePath)) throw new Error('stage3b_candidate_manifest_path_invalid');
  const rootRealPath = realpathSync(root);
  const fileRealPath = realpathSync(filePath);
  if (!isWithinRoot(rootRealPath, fileRealPath) || !lstatSync(fileRealPath).isFile()) {
    throw new Error('stage3b_candidate_manifest_file_invalid');
  }
  return readFileSync(fileRealPath);
}

function verifyCandidateRoot(root: string, manifest: CandidateManifest): void {
  const packageBytes = readCandidateFile(root, 'package.json');
  let packageJson: Record<string, unknown>;
  try {
    packageJson = JSON.parse(packageBytes.toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new Error('stage3b_candidate_package_invalid');
  }
  const packageGitHead = typeof packageJson.gitHead === 'string' ? packageJson.gitHead : null;
  if (packageJson.name !== PACKAGE_NAME || packageJson.version !== manifest.version || packageGitHead !== manifest.gitHead) {
    throw new Error('stage3b_candidate_manifest_metadata_mismatch');
  }
  for (const [relativePath, expectedHash] of Object.entries(manifest.files)) {
    const actualHash = createHash('sha256').update(readCandidateFile(root, relativePath)).digest('hex');
    if (actualHash !== expectedHash) throw new Error('stage3b_candidate_manifest_hash_mismatch');
  }
}

function readCandidateManifest(root: string, env: NodeJS.ProcessEnv): CandidateManifest {
  const manifestPath = candidateManifestPath(env);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
  } catch {
    throw new Error('stage3b_candidate_manifest_invalid');
  }
  const candidate = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  const files = candidate?.files && typeof candidate.files === 'object'
    ? candidate.files as Record<string, unknown>
    : null;
  const gitHead = candidate?.gitHead;
  if (!candidate
    || candidate.schema !== MANIFEST_SCHEMA
    || candidate.package !== PACKAGE_NAME
    || typeof candidate.version !== 'string'
    || !isSha256(candidate.packSha256)
    || (gitHead !== null && typeof gitHead !== 'string')
    || (typeof gitHead === 'string' && !/^[0-9a-f]{40}$/u.test(gitHead))
    || !files) {
    throw new Error('stage3b_candidate_manifest_invalid');
  }
  const expectedFiles = ['package.json', ...SUBPATHS.map((subpath) => `dist/${subpath}.js`)];
  for (const file of expectedFiles) {
    if (!isSha256(files[file])) throw new Error('stage3b_candidate_manifest_incomplete');
  }
  const approvedPackSha256 = env.BRAINBASE_OSS_COMMON_CANDIDATE_PACK_SHA256?.trim();
  if (!isSha256(approvedPackSha256) || approvedPackSha256 !== candidate.packSha256) {
    throw new Error('stage3b_candidate_pack_sha256_mismatch');
  }
  const manifest = {
    schema: candidate.schema as string,
    package: candidate.package as string,
    version: candidate.version as string,
    gitHead: gitHead as string | null,
    packSha256: candidate.packSha256 as string,
    files: Object.fromEntries(Object.entries(files).map(([file, hash]) => [file, hash as string])),
  } satisfies CandidateManifest;
  verifyCandidateRoot(root, manifest);
  return manifest;
}

async function importCandidate(
  subpath: typeof SUBPATHS[number],
  root: string | undefined,
): Promise<Stage3bCandidateModule> {
  if (root) {
    return import(pathToFileURL(`${root}/dist/${subpath}.js`).href) as Promise<Stage3bCandidateModule>;
  }
  return import(`${PACKAGE_NAME}/${subpath}`) as Promise<Stage3bCandidateModule>;
}

/**
 * Load the unpublished OSS candidate only when explicitly enabled by a local
 * pack or migration check. The released package remains the default runtime.
 * A filesystem candidate is accepted only with a matching launch manifest.
 */
export async function loadStage3bCommonCandidates(
  env: NodeJS.ProcessEnv = process.env,
): Promise<Stage3bCommonCandidates | null> {
  if (env.BRAINBASE_OSS_COMMON_CANDIDATE !== '1') return null;
  const root = candidateRoot(env);
  const manifest = root ? readCandidateManifest(root, env) : undefined;
  const [knowledgeCapturePreview, knowledgePromotion, knowledgeEvent, mesh, honcho, onboarding, mcpRuntime, personalKnowledge] = await Promise.all(
    SUBPATHS.map((subpath) => importCandidate(subpath, root)),
  );
  if (root && manifest) verifyCandidateRoot(root, manifest);
  return { knowledgeCapturePreview, knowledgePromotion, knowledgeEvent, mesh, honcho, onboarding, mcpRuntime, personalKnowledge };
}
