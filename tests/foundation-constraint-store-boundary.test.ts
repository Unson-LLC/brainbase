import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConstraintProjection, ConstraintStore } from '../src/constraint-resolution.js';
import {
  createFoundationConstraintStore,
  FoundationConstraintStore,
  type FoundationConstraintStoreOptions,
} from '../src/foundation-constraint-store.js';
import { createFoundationRevisionStore } from '../src/foundation-store.js';
import { initializePersonalOs } from '../src/ssot.js';

const context = { actorId: 'owner-a', ownerId: 'owner-a' };
const first: ConstraintProjection = {
  id: 'constraint-a',
  type: 'constraint',
  revision: '1',
  meaning: 'Avoid duplicate entry',
  adoptionState: 'draft',
  authorizedUses: ['draft', 'judgment'],
  acl: { ownerId: context.ownerId, visibility: 'private', readerIds: [], writerIds: [] },
  storage: 'ontology',
  provenance: [{ sourceId: 'doc-a', sourceKind: 'document', evidenceIds: [] }],
  scope: { subjectIds: ['project-a'], validFrom: '2026-09-01T00:00:00.000Z' },
  condition: 'During pilot',
  appliesTo: ['solution-selection'],
  exceptions: [],
  adoptionBasis: [],
};
const second = { ...first, revision: '2', condition: 'During rollout' };

describe('Foundation constraint projection boundaries', () => {
  let options: FoundationConstraintStoreOptions;
  let store: ConstraintStore;

  beforeEach(async ({ onTestFinished }) => {
    const dataDir = await mkdtemp(join(tmpdir(), 'constraint-boundary-'));
    onTestFinished(() => rm(dataDir, { recursive: true, force: true }));
    await initializePersonalOs(dataDir);
    options = {
      foundationStore: createFoundationRevisionStore({ dataDir }),
      exceptionStore: { append: vi.fn(), list: vi.fn() },
    };
    store = createFoundationConstraintStore(options);
  });

  it('starts empty and never substitutes an existing record for an unknown id', async () => {
    await expect(store.list({}, context)).resolves.toEqual([]);
    await store.append({ record: first, expectedPreviousRevision: null }, context);
    const missing = { id: 'unknown', revision: '1' };
    await expect(store.get(missing, context)).resolves.toBeNull();
    await expect(store.getLatest(missing.id, context)).resolves.toBeNull();
    await expect(store.list(missing, context)).resolves.toEqual([]);
    await expect(store.get({ id: first.id, revision: '2' }, context)).resolves.toBeNull();
  });

  it('preserves historical projections while advancing the latest pointer across adapters', async () => {
    await store.append({ record: first, expectedPreviousRevision: null }, context);
    await store.append({ record: second, expectedPreviousRevision: first.revision }, context);

    const reader = new FoundationConstraintStore(options);
    await expect(reader.get(first, context)).resolves.toEqual(first);
    await expect(reader.getLatest(first.id, context)).resolves.toEqual(second);
    await expect(reader.list({}, context)).resolves.toEqual([second]);
    await expect(reader.list({ revision: '1' }, context)).resolves.toEqual([second]);
  });

  it('intersects owner and id filters for latest and exact historical reads', async () => {
    await store.append({ record: first, expectedPreviousRevision: null }, context);
    await store.append({ record: second, expectedPreviousRevision: first.revision }, context);
    await store.append({ record: { ...first, id: 'constraint-b' }, expectedPreviousRevision: null }, context);

    const id = first.id;
    await expect(store.list({ id, ownerId: context.ownerId }, context)).resolves.toEqual([second]);
    await expect(store.list({ ownerId: 'owner-b' }, context)).resolves.toEqual([]);
    await expect(store.list({ id, revision: '1', ownerId: context.ownerId }, context)).resolves.toEqual([first]);
    await expect(store.list({ id, revision: '1', ownerId: 'owner-b' }, context)).resolves.toEqual([]);
  });

  it('distinguishes an omitted precondition from explicit creation and rejects stale updates', async () => {
    await expect(store.append({ record: first }, context))
      .rejects.toMatchObject({ code: 'revision_conflict', status: 409 });
    await expect(store.getLatest(first.id, context)).resolves.toBeNull();
    await store.append({ record: first, expectedPreviousRevision: null }, context);
    await store.append({ record: second, expectedPreviousRevision: '1' }, context);
    await expect(store.append({ record: { ...second, condition: 'Stale' }, expectedPreviousRevision: '1' }, context))
      .rejects.toMatchObject({ code: 'revision_conflict', status: 409, details: { currentRevision: '2' } });
    await expect(store.getLatest(first.id, context)).resolves.toEqual(second);
  });

  it.each([
    { id: '', revision: '1' },
    { id: first.id, revision: '0' },
    { id: first.id, revision: '01' },
  ])('reports invalid references as input errors for $id@$revision', async (ref) => {
    await expect(store.list(ref, context)).rejects.toMatchObject({
      code: 'invalid_constraint', status: 400, details: { id: ref.id },
    });
  });
});
