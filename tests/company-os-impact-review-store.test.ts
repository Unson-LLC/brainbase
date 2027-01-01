import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AtomicCompanyOsImpactReviewNotificationStore,
  COMPANY_OS_IMPACT_REVIEW_NOTIFICATION_SIDECAR,
  COMPANY_OS_IMPACT_REVIEW_VERSION,
  CompanyOsImpactReviewError,
  computeImpactReviewNotificationId,
  computeImpactReviewRejudgmentOperationId,
  type ImpactReviewChange,
  type ImpactReviewNotificationInput,
  type ImpactReviewPlan,
  type ImpactReviewReference,
} from '../src/company-os-impact-review.js';

// Synthetic data only. The store writes to a per-test temporary directory and
// nothing is ever sent anywhere.

const dataDirs: string[] = [];

afterEach(async () => {
  await Promise.all(dataDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function makeDataDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'brainbase-impact-review-store-'));
  dataDirs.push(directory);
  return directory;
}

const FIXED_NOW = '2026-10-01T00:00:00.000Z';
const fixedClock = () => new Date(FIXED_NOW);

function reference(overrides: Partial<ImpactReviewReference> = {}): ImpactReviewReference {
  return {
    kind: 'model',
    id: 'model-synthetic-1',
    revision: '2',
    digest: `sha256:${'a'.repeat(64)}`,
    scope: { type: 'project', id: 'project-synthetic' },
    ...overrides,
  };
}

function notification(overrides: Partial<ImpactReviewNotificationInput> = {}): ImpactReviewNotificationInput {
  return {
    plan_id: 'plan-synthetic-1',
    disposition: 'hold',
    change_ids: ['change-1'],
    reason: 'A material premise changed.',
    references: [reference()],
    ...overrides,
  };
}

function plan(overrides: Partial<ImpactReviewPlan> = {}): ImpactReviewPlan {
  return {
    plan_id: 'plan-synthetic-1',
    owner_scope: { type: 'project', id: 'project-synthetic' },
    read_policy: { ownerId: 'person-synthetic', visibility: 'private', readerIds: [], writerIds: [] },
    problem_snapshot: { snapshot_id: `sha256:${'b'.repeat(64)}`, problem_id: 'problem-synthetic-1', revision: '1' },
    run_id: 'run-synthetic-1',
    execution_state: 'planned',
    authority_state: 'valid',
    constraint_state: 'valid',
    responsible: { principal: 'person-synthetic-2' },
    ...overrides,
  };
}

function change(overrides: Partial<ImpactReviewChange> = {}): ImpactReviewChange {
  return {
    change_id: 'change-1',
    source: 'world_model',
    current: reference(),
    significance: 'material',
    reason: 'A material model revision was adopted.',
    ...overrides,
  };
}

function operationInput(overrides: Partial<Parameters<typeof computeImpactReviewRejudgmentOperationId>[0]> = {}) {
  return {
    access: { principal: 'person-synthetic' },
    plan: plan(),
    changes: [change()],
    reason: 'Re-judge with the new premise.',
    wait_id: 'impact-review-wait-synthetic',
    ...overrides,
  };
}

function sidecarFile(dataDir: string): string {
  return join(dataDir, COMPANY_OS_IMPACT_REVIEW_NOTIFICATION_SIDECAR);
}

describe('computeImpactReviewNotificationId', () => {
  it('is reproducible for the same input and ignores order, duplicates, and surrounding whitespace', () => {
    const base = notification({ change_ids: ['change-2', 'change-1'], created_at: FIXED_NOW });
    const first = computeImpactReviewNotificationId(base);
    expect(first).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(computeImpactReviewNotificationId(base)).toBe(first);
    expect(computeImpactReviewNotificationId({
      ...base,
      plan_id: '  plan-synthetic-1 ',
      reason: ' A material premise changed.  ',
      change_ids: ['change-1', ' change-2 ', 'change-1'],
    })).toBe(first);

    const refA = reference({ id: 'model-a' });
    const refB = reference({ id: 'model-b', kind: 'constraint' });
    expect(computeImpactReviewNotificationId(notification({ references: [refA, refB] })))
      .toBe(computeImpactReviewNotificationId(notification({ references: [refB, refA] })));
  });

  it('differs when the identified content differs', () => {
    const baseId = computeImpactReviewNotificationId(notification());
    const variants: ImpactReviewNotificationInput[] = [
      notification({ plan_id: 'plan-synthetic-2' }),
      notification({ disposition: 'stop' }),
      notification({ change_ids: ['change-1', 'change-2'] }),
      notification({ reason: 'A different reason.' }),
      notification({ references: [reference({ revision: '3' })] }),
      notification({ wait_id: 'impact-review-wait-synthetic' }),
      notification({ created_at: FIXED_NOW }),
    ];
    const ids = variants.map(computeImpactReviewNotificationId);
    expect(new Set([baseId, ...ids]).size).toBe(variants.length + 1);
  });
});

describe('computeImpactReviewRejudgmentOperationId', () => {
  it('is reproducible for the same input and independent of change order and reason padding', () => {
    const first = computeImpactReviewRejudgmentOperationId(operationInput());
    expect(first).toMatch(/^impact-review-rejudgment-[0-9a-f]{64}$/u);
    expect(computeImpactReviewRejudgmentOperationId(operationInput())).toBe(first);
    expect(computeImpactReviewRejudgmentOperationId(operationInput({ reason: '  Re-judge with the new premise. ' }))).toBe(first);

    const two = [change({ change_id: 'change-1' }), change({ change_id: 'change-2' })];
    expect(computeImpactReviewRejudgmentOperationId(operationInput({ changes: two })))
      .toBe(computeImpactReviewRejudgmentOperationId(operationInput({ changes: [...two].reverse() })));
  });

  it('differs when the rejudged target differs', () => {
    const baseId = computeImpactReviewRejudgmentOperationId(operationInput());
    const variants = [
      operationInput({ access: { principal: 'person-synthetic-other' } }),
      operationInput({ plan: plan({ plan_id: 'plan-synthetic-2' }) }),
      operationInput({ plan: plan({ run_id: 'run-synthetic-2' }) }),
      operationInput({ plan: plan({ problem_snapshot: { ...plan().problem_snapshot, revision: '2' } }) }),
      operationInput({ wait_id: undefined }),
      operationInput({ wait_id: 'impact-review-wait-other' }),
      operationInput({ changes: [change({ significance: 'premise_refuted' })] }),
      operationInput({ changes: [change({ current: reference({ revision: '3' }) })] }),
      operationInput({ changes: [change({ previous: reference({ revision: '1' }) })] }),
      operationInput({ reason: 'Another reassessment reason.' }),
    ];
    const ids = variants.map(computeImpactReviewRejudgmentOperationId);
    expect(new Set([baseId, ...ids]).size).toBe(variants.length + 1);
  });

  it('ignores plan fields outside the identity such as execution state and responsible', () => {
    const baseId = computeImpactReviewRejudgmentOperationId(operationInput());
    expect(computeImpactReviewRejudgmentOperationId(operationInput({
      plan: plan({ execution_state: 'running', responsible: { principal: 'someone-else' }, due_at: FIXED_NOW }),
    }))).toBe(baseId);
  });

  it('rejects input without plan, run, or reason', () => {
    for (const input of [
      operationInput({ plan: plan({ plan_id: ' ' }) }),
      operationInput({ plan: plan({ run_id: '' }) }),
      operationInput({ reason: '   ' }),
    ]) {
      expect(() => computeImpactReviewRejudgmentOperationId(input)).toThrow(CompanyOsImpactReviewError);
    }
  });
});

describe('AtomicCompanyOsImpactReviewNotificationStore', () => {
  it('requires a dataDir', () => {
    expect(() => new AtomicCompanyOsImpactReviewNotificationStore({ dataDir: '  ' })).toThrowError(
      expect.objectContaining({ code: 'invalid_request' }),
    );
  });

  it('returns an empty list before anything is recorded', async () => {
    const store = new AtomicCompanyOsImpactReviewNotificationStore({ dataDir: await makeDataDir(), clock: fixedClock });
    expect(await store.read()).toEqual([]);
    expect(await store.list()).toEqual([]);
  });

  it('saves a normalized record and reads it back from a fresh store instance', async () => {
    const dataDir = await makeDataDir();
    const store = new AtomicCompanyOsImpactReviewNotificationStore({ dataDir, clock: fixedClock });
    const receipt = await store.record(notification({ change_ids: ['change-2', 'change-1', 'change-2'], reason: '  padded  ' }));

    expect(receipt.status).toBe('created');
    expect(receipt.record).toMatchObject({
      version: COMPANY_OS_IMPACT_REVIEW_VERSION,
      plan_id: 'plan-synthetic-1',
      change_ids: ['change-1', 'change-2'],
      reason: 'padded',
      created_at: FIXED_NOW,
    });
    expect(receipt.record.notification_id).toBe(computeImpactReviewNotificationId({ ...receipt.record }));

    const persisted = JSON.parse(await readFile(sidecarFile(dataDir), 'utf8'));
    expect(persisted).toEqual({ version: COMPANY_OS_IMPACT_REVIEW_VERSION, notifications: [receipt.record] });

    const reopened = new AtomicCompanyOsImpactReviewNotificationStore({ dataDir });
    expect(await reopened.read()).toEqual([receipt.record]);
    expect(await reopened.list()).toEqual([receipt.record]);
  });

  it('returns defensive copies that cannot mutate the ledger', async () => {
    const store = new AtomicCompanyOsImpactReviewNotificationStore({ dataDir: await makeDataDir(), clock: fixedClock });
    const { record } = await store.record(notification());
    (record.change_ids as string[]).push('tampered');
    const [read] = await store.read();
    (read.change_ids as string[]).push('tampered');
    expect((await store.read())[0].change_ids).toEqual(['change-1']);
  });

  it('treats a repeated identical record as existing without duplicating it', async () => {
    const dataDir = await makeDataDir();
    const store = new AtomicCompanyOsImpactReviewNotificationStore({ dataDir, clock: fixedClock });
    const first = await store.record(notification());
    const again = await store.record(notification({ change_ids: [' change-1 ', 'change-1'] }));

    expect(again.status).toBe('existing');
    expect(again.record).toEqual(first.record);
    expect(await store.read()).toHaveLength(1);
  });

  it('records a different notification id for the same content at a different time (created_at is part of the id)', async () => {
    const dataDir = await makeDataDir();
    const early = new AtomicCompanyOsImpactReviewNotificationStore({ dataDir, clock: fixedClock });
    const late = new AtomicCompanyOsImpactReviewNotificationStore({ dataDir, clock: () => new Date('2026-10-02T00:00:00.000Z') });
    const a = await early.record(notification());
    const b = await late.record(notification());

    expect(b.status).toBe('created');
    expect(b.record.notification_id).not.toBe(a.record.notification_id);
    expect(await early.read()).toHaveLength(2);
  });

  it('keeps distinct notifications sorted by id and survives reload', async () => {
    const dataDir = await makeDataDir();
    const store = new AtomicCompanyOsImpactReviewNotificationStore({ dataDir, clock: fixedClock });
    await store.record(notification({ plan_id: 'plan-a' }));
    await store.record(notification({ plan_id: 'plan-b', disposition: 'continue' }));
    await store.record(notification({ plan_id: 'plan-c', disposition: 'stop', wait_id: 'impact-review-wait-c' }));

    const records = await new AtomicCompanyOsImpactReviewNotificationStore({ dataDir }).read();
    expect(records.map((item) => item.plan_id).sort()).toEqual(['plan-a', 'plan-b', 'plan-c']);
    const ids = records.map((item) => item.notification_id);
    expect(ids).toEqual([...ids].sort((left, right) => left.localeCompare(right, 'en')));
    expect(records.find((item) => item.plan_id === 'plan-c')?.wait_id).toBe('impact-review-wait-c');
  });

  it('honours a custom sidecar path', async () => {
    const dataDir = await makeDataDir();
    const store = new AtomicCompanyOsImpactReviewNotificationStore({ dataDir, clock: fixedClock, sidecarPath: 'impact-review/custom.json' });
    await store.record(notification());
    expect(JSON.parse(await readFile(join(dataDir, 'impact-review/custom.json'), 'utf8')).notifications).toHaveLength(1);
    expect(await new AtomicCompanyOsImpactReviewNotificationStore({ dataDir }).read()).toEqual([]);
  });

  it('rejects invalid input without writing anything', async () => {
    const dataDir = await makeDataDir();
    const store = new AtomicCompanyOsImpactReviewNotificationStore({ dataDir, clock: fixedClock });
    const invalid: ImpactReviewNotificationInput[] = [
      notification({ plan_id: ' ' }),
      notification({ reason: '' }),
      notification({ change_ids: [] }),
      notification({ change_ids: ['  '] }),
      notification({ disposition: 'pause' as never }),
      notification({ references: [reference({ digest: 'sha256:short' })] }),
      notification({ created_at: 'not-a-date' }),
    ];
    for (const input of invalid) {
      await expect(store.record(input)).rejects.toMatchObject({ code: 'invalid_request' });
    }
    expect(await store.read()).toEqual([]);
  });

  describe('corrupt or tampered sidecar', () => {
    async function seeded() {
      const dataDir = await makeDataDir();
      const store = new AtomicCompanyOsImpactReviewNotificationStore({ dataDir, clock: fixedClock });
      const { record } = await store.record(notification());
      return { dataDir, store, record };
    }

    it('rejects non-JSON content', async () => {
      const { dataDir, store } = await seeded();
      await writeFile(sidecarFile(dataDir), '{not json', 'utf8');
      await expect(store.read()).rejects.toMatchObject({ code: 'corrupt_sidecar' });
      await expect(store.record(notification({ plan_id: 'plan-other' }))).rejects.toMatchObject({ code: 'corrupt_sidecar' });
    });

    it('rejects a wrong envelope version or missing notifications array', async () => {
      const { dataDir, store } = await seeded();
      await writeFile(sidecarFile(dataDir), JSON.stringify({ version: 'other', notifications: [] }), 'utf8');
      await expect(store.read()).rejects.toMatchObject({ code: 'corrupt_sidecar' });
      await writeFile(sidecarFile(dataDir), JSON.stringify({ version: COMPANY_OS_IMPACT_REVIEW_VERSION }), 'utf8');
      await expect(store.read()).rejects.toMatchObject({ code: 'corrupt_sidecar' });
    });

    it('rejects a duplicated record', async () => {
      const { dataDir, store, record } = await seeded();
      await writeFile(sidecarFile(dataDir), JSON.stringify({ version: COMPANY_OS_IMPACT_REVIEW_VERSION, notifications: [record, record] }), 'utf8');
      await expect(store.read()).rejects.toMatchObject({ code: 'corrupt_sidecar', message: expect.stringContaining('duplicate') });
    });

    it('rejects a record whose id no longer matches its payload', async () => {
      const { dataDir, store, record } = await seeded();
      await writeFile(sidecarFile(dataDir), JSON.stringify({
        version: COMPANY_OS_IMPACT_REVIEW_VERSION,
        notifications: [{ ...record, reason: 'tampered reason' }],
      }), 'utf8');
      await expect(store.read()).rejects.toMatchObject({ code: 'corrupt_sidecar', message: expect.stringContaining('invalid id') });
    });

    it.each([
      ['notification_id', 'invalid id'],
      ['created_at', 'invalid version or created_at'],
      ['version', 'invalid version or created_at'],
      ['plan_id', 'invalid payload'],
      ['change_ids', 'invalid payload'],
      ['references', 'invalid payload'],
    ] as const)('rejects a record missing %s', async (field, message) => {
      const { dataDir, store, record } = await seeded();
      const broken: Record<string, unknown> = { ...record };
      delete broken[field];
      await writeFile(sidecarFile(dataDir), JSON.stringify({ version: COMPANY_OS_IMPACT_REVIEW_VERSION, notifications: [broken] }), 'utf8');
      await expect(store.read()).rejects.toMatchObject({ code: 'corrupt_sidecar', message: expect.stringContaining(message) });
    });

    it('treats an empty sidecar file as an empty ledger', async () => {
      const { dataDir, store } = await seeded();
      await writeFile(sidecarFile(dataDir), '   \n', 'utf8');
      expect(await store.read()).toEqual([]);
    });
  });
});
