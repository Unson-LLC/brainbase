import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';

import { loadStage3bCommonCandidates } from '../src/stage3b-common-candidates.js';

const candidatesBySubpath = {
  knowledgeCapturePreview: 'knowledge-capture-preview',
  knowledgePromotion: 'knowledge-promotion',
  knowledgeEvent: 'knowledge-event',
  mesh: 'mesh',
  honcho: 'honcho',
  onboarding: 'onboarding-runtime',
  mcpRuntime: 'mcp-runtime',
  personalKnowledge: 'personal-knowledge',
} as const;

let fixtureDirectory: string | undefined;

afterEach(() => {
  if (fixtureDirectory) rmSync(fixtureDirectory, { recursive: true, force: true });
  fixtureDirectory = undefined;
});

function writeCandidateFixture() {
  fixtureDirectory = mkdtempSync(join(tmpdir(), 'brainbase-stage3b-'));
  const root = join(fixtureDirectory, 'package');
  mkdirSync(join(root, 'dist'), { recursive: true });
  const packageName = '@unson/brainbase-mcp';
  const version = '0.0.0';
  const gitHead = 'a'.repeat(40);
  const packSha256 = 'b'.repeat(64);
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: packageName, version, gitHead, type: 'module' }),
  };

  for (const subpath of Object.values(candidatesBySubpath)) {
    files[`dist/${subpath}.js`] = `export const subpath = ${JSON.stringify(subpath)};\n`;
  }
  for (const [path, contents] of Object.entries(files)) {
    writeFileSync(join(root, path), contents);
  }
  const manifest = join(fixtureDirectory, 'manifest.json');
  writeFileSync(manifest, JSON.stringify({
    schema: 'stage3b.common-candidate-manifest.v1',
    package: packageName,
    version,
    gitHead,
    packSha256,
    files: Object.fromEntries(Object.entries(files).map(([path, contents]) => [
      path,
      createHash('sha256').update(contents).digest('hex'),
    ])),
  }));

  return {
    BRAINBASE_OSS_COMMON_CANDIDATE: '1',
    BRAINBASE_OSS_COMMON_CANDIDATE_ROOT: root,
    BRAINBASE_OSS_COMMON_CANDIDATE_ROOT_MANIFEST: manifest,
    BRAINBASE_OSS_COMMON_CANDIDATE_PACK_SHA256: packSha256,
  };
}

test('leaves the runtime unchanged without explicit opt-in', async () => {
  await expect(loadStage3bCommonCandidates({
    BRAINBASE_OSS_COMMON_CANDIDATE_ROOT: '/unused-stage3b-root',
  })).resolves.toBeNull();
});

test('loads all eight subpaths from a matching candidate manifest', async () => {
  const expected = Object.fromEntries(Object.entries(candidatesBySubpath).map(([key, subpath]) => [
    key, { subpath },
  ]));
  await expect(loadStage3bCommonCandidates(writeCandidateFixture())).resolves.toMatchObject(expected);
});

test('requires a manifest for an external candidate root', async () => {
  await expect(loadStage3bCommonCandidates({
    BRAINBASE_OSS_COMMON_CANDIDATE: '1',
    BRAINBASE_OSS_COMMON_CANDIDATE_ROOT: '/unused-stage3b-root',
  })).rejects.toThrow('stage3b_candidate_manifest_required');
});

test('requires the approved pack SHA to match the manifest', async () => {
  await expect(loadStage3bCommonCandidates({
    ...writeCandidateFixture(),
    BRAINBASE_OSS_COMMON_CANDIDATE_PACK_SHA256: '0'.repeat(64),
  })).rejects.toThrow('stage3b_candidate_pack_sha256_mismatch');
});

test('rejects changed candidate files before evaluating them', async () => {
  const env = writeCandidateFixture();
  writeFileSync(
    join(env.BRAINBASE_OSS_COMMON_CANDIDATE_ROOT, 'dist/mesh.js'),
    'throw new Error("candidate evaluated");',
  );
  await expect(loadStage3bCommonCandidates(env)).rejects.toThrow('stage3b_candidate_manifest_hash_mismatch');
});

test.skipIf(
  !process.env.STAGE3B_OSS_CANDIDATE_ROOT
    || !process.env.STAGE3B_OSS_CANDIDATE_MANIFEST
    || !process.env.STAGE3B_OSS_CANDIDATE_PACK_SHA256,
)('loads the public contracts from an externally built candidate', async () => {
  const env = {
    ...process.env,
    BRAINBASE_OSS_COMMON_CANDIDATE: '1',
    BRAINBASE_OSS_COMMON_CANDIDATE_ROOT: process.env.STAGE3B_OSS_CANDIDATE_ROOT,
    BRAINBASE_OSS_COMMON_CANDIDATE_ROOT_MANIFEST: process.env.STAGE3B_OSS_CANDIDATE_MANIFEST,
    BRAINBASE_OSS_COMMON_CANDIDATE_PACK_SHA256: process.env.STAGE3B_OSS_CANDIDATE_PACK_SHA256,
  };
  const candidates = await loadStage3bCommonCandidates(env);

  assert.ok(candidates);
  assert.equal(candidates.knowledgeCapturePreview.validateCaptureProposal instanceof Function, true);
  assert.equal(candidates.knowledgeCapturePreview.validatePreviewAnswer instanceof Function, true);
  assert.equal(candidates.knowledgePromotion.normalizePromotionPayload instanceof Function, true);
  assert.equal(candidates.knowledgeEvent.normalizeKnowledgeEvent instanceof Function, true);
  assert.equal(candidates.mesh.normalizeMeshQueryRequest instanceof Function, true);
  assert.equal(candidates.mesh.createMeshSendReceipt instanceof Function, true);
  assert.equal(candidates.honcho.normalizeHonchoConfig instanceof Function, true);
  assert.equal(candidates.onboarding.normalizeOnboardingPermissionSnapshot instanceof Function, true);
  assert.equal(candidates.mcpRuntime.normalizeLocalMcpRuntimeDescriptor instanceof Function, true);
  assert.equal(candidates.personalKnowledge.PERSONAL_KNOWLEDGE_CONTEXT_HEADER, 'X-Brainbase-Personal-Context');
  assert.equal(candidates.personalKnowledge.PERSONAL_KNOWLEDGE_CONTEXT_VERSION_HEADER, 'X-Brainbase-Personal-Context-Version');
  assert.equal(candidates.personalKnowledge.encodePersonalKnowledgeContextHeader instanceof Function, true);
  assert.equal(candidates.personalKnowledge.decodePersonalKnowledgeContextHeader instanceof Function, true);
  assert.equal(candidates.personalKnowledge.assertPersonalKnowledgeContextMatch instanceof Function, true);
  assert.equal(candidates.personalKnowledge.validatePersonalKnowledgeContext instanceof Function, true);
  assert.equal(candidates.personalKnowledge.normalizePersonalKnowledgeEvent instanceof Function, true);
  assert.equal(candidates.personalKnowledge.normalizePersonalKnowledgeSearchInput instanceof Function, true);
  assert.equal(candidates.personalKnowledge.createPersonalKnowledgeClient instanceof Function, true);
});
