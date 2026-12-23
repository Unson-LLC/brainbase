import { describe, it, expect } from 'vitest';
import {
  JUDGMENT_PROBLEM_SNAPSHOT_VERSION,
  computeJudgmentProblemSnapshotId,
  defaultJudgmentProblemSnapshotAccessProvider,
  validateJudgmentProblemSnapshot,
  type JudgmentProblemReference,
  type JudgmentProblemSnapshot
} from '../src/judgment-problem-snapshot.js';

function snapshot(): JudgmentProblemSnapshot {
  const kinds = [
    'objective', 'criterion', 'observation', 'model',
    'constraint', 'authority', 'resource', 'deadline'
  ] as const;
  const scope = { type: 'project', id: 'demo' } as const;
  const timestamp = '2026-01-01T00:00:00.000Z';
  return {
    snapshot_version: JUDGMENT_PROBLEM_SNAPSHOT_VERSION,
    problem_id: 'release',
    revision: '1',
    question: 'Which release should we test?',
    owner_scope: scope,
    references: kinds.map((kind, index): JudgmentProblemReference => ({
      kind,
      id: kind + '-1',
      revision: '1',
      digest: `sha256:${String(index).repeat(64)}`,
      scope,
      valid_from: timestamp
    })),
    read_policy: {
      ownerId: 'alice',
      visibility: 'private',
      readerIds: ['bob'],
      writerIds: ['alice']
    },
    execution_permission: 'none',
    created_at: timestamp
  };
}

function validate(value: JudgmentProblemSnapshot, principal = 'bob') {
  return validateJudgmentProblemSnapshot({
    snapshot: value,
    access: { principal },
    accessProvider: defaultJudgmentProblemSnapshotAccessProvider,
    referenceProvider: {
      resolve: ({ reference }) => ({ status: 'resolved', digest: reference.digest })
    }
  });
}

describe('judgment problem snapshot ID', () => {
  it('is stable across equivalent inputs regardless of property order', () => {
    const id = computeJudgmentProblemSnapshotId(snapshot());
    const { question, ...rest } = snapshot();
    expect(id).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(computeJudgmentProblemSnapshotId(snapshot())).toBe(id);
    expect(computeJudgmentProblemSnapshotId({ ...rest, question })).toBe(id);
  });

  it('changes when only the question changes', () => {
    const original = snapshot();
    expect(computeJudgmentProblemSnapshotId({ ...original, question: 'When should we test?' }))
      .not.toBe(computeJudgmentProblemSnapshotId(original));
  });
});

describe('judgment problem snapshot validation', () => {
  it('accepts a complete snapshot for a listed reader', async () => {
    await expect(validate(snapshot())).resolves.toBeUndefined();
  });

  it('denies an unlisted reader under the default private policy', async () => {
    await expect(validate(snapshot(), 'eve')).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it.each(Object.keys(snapshot()))('rejects a missing %s', async (field) => {
    const incomplete = snapshot();
    Reflect.deleteProperty(incomplete, field);
    await expect(validate(incomplete)).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('rejects an unsupported snapshot version', async () => {
    const unsupported = { ...snapshot(), snapshot_version: 'judgment-problem-snapshot.v0' };
    await expect(validate(unsupported as JudgmentProblemSnapshot))
      .rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('distinguishes an empty reference list from an absent field', async () => {
    await expect(validate({ ...snapshot(), references: [] }))
      .rejects.toMatchObject({ code: 'missing_reference' });
  });
});
