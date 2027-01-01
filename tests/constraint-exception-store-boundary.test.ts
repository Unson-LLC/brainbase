import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ConstraintExceptionRecord } from '../src/constraint-resolution.js';
import {
  AtomicConstraintExceptionStore,
  CONSTRAINT_EXCEPTION_EVIDENCE_PATH,
  createAtomicConstraintExceptionStore,
} from '../src/constraint-exception-store.js';
import { initializePersonalOs } from '../src/ssot.js';

const context = { actorId: 'owner-1', ownerId: 'owner-1' } as const;
const dataDirs: string[] = [];

afterEach(async () => {
  await Promise.all(dataDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function createDataDir(): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), 'brainbase-constraint-evidence-boundary-'));
  dataDirs.push(dataDir);
  await initializePersonalOs(dataDir);
  return dataDir;
}

function evidenceFile(dataDir: string, path: string = CONSTRAINT_EXCEPTION_EVIDENCE_PATH): string {
  return join(dataDir, path);
}

async function writeEvidence(dataDir: string, content: string): Promise<void> {
  const path = evidenceFile(dataDir);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf8');
}

function createException(overrides: Partial<ConstraintExceptionRecord> = {}): ConstraintExceptionRecord {
  return {
    id: 'exception-1',
    constraintRef: { id: 'constraint-1', revision: '1' },
    decisionRef: { id: 'decision-1', type: 'decision', revision: '1' },
    approverId: 'owner-1',
    scope: {
      subjectIds: ['project-1'],
      validFrom: '2026-09-10T00:00:00.000Z',
      validUntil: '2026-09-20T00:00:00.000Z',
    },
    expiresAt: '2026-09-20T00:00:00.000Z',
    rationale: '合成データによる境界確認',
    ...overrides,
  };
}

describe('AtomicConstraintExceptionStore boundaries', () => {
  it('rejects a missing dataDir at construction time through both entry points', () => {
    expect(() => new AtomicConstraintExceptionStore({ dataDir: '' }))
      .toThrowError(expect.objectContaining({ code: 'constraint_store_unavailable', status: 503 }));
    expect(() => createAtomicConstraintExceptionStore({ dataDir: '' }))
      .toThrowError(expect.objectContaining({ code: 'constraint_store_unavailable', status: 503 }));
  });

  it('returns an empty list from a fresh SSOT without creating the evidence file', async () => {
    const dataDir = await createDataDir();
    const store = createAtomicConstraintExceptionStore({ dataDir });

    expect(store).toBeInstanceOf(AtomicConstraintExceptionStore);
    await expect(store.list({}, context)).resolves.toEqual([]);
    await expect(readFile(evidenceFile(dataDir), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('treats an existing but blank evidence file as empty', async () => {
    const dataDir = await createDataDir();
    await writeEvidence(dataDir, '\n  \r\n\t\n');
    const store = new AtomicConstraintExceptionStore({ dataDir });

    await expect(store.list({}, context)).resolves.toEqual([]);
  });

  it('keeps appended records sorted by id in JSONL and reads them back equal across instances', async () => {
    const dataDir = await createDataDir();
    const writer = new AtomicConstraintExceptionStore({ dataDir });
    const second = createException({ id: 'exception-b', constraintRef: { id: 'constraint-2', revision: '1' } });
    const first = createException({ id: 'exception-a' });
    const third = createException({ id: 'exception-c', constraintRef: { id: 'constraint-1', revision: '2' } });

    await writer.append(second, context);
    await writer.append(first, context);
    await writer.append(third, context);

    const raw = await readFile(evidenceFile(dataDir), 'utf8');
    expect(raw.endsWith('\n')).toBe(true);
    const lines = raw.trimEnd().split('\n');
    expect(lines.map((line) => (JSON.parse(line) as ConstraintExceptionRecord).id))
      .toEqual(['exception-a', 'exception-b', 'exception-c']);

    const reader = createAtomicConstraintExceptionStore({ dataDir });
    await expect(reader.list({}, context)).resolves.toEqual([first, second, third]);
    await expect(reader.list({ constraintId: 'constraint-1' }, context)).resolves.toEqual([first, third]);
    await expect(reader.list({ constraintId: 'constraint-1', constraintRevision: '2' }, context))
      .resolves.toEqual([third]);
    await expect(reader.list({ constraintRevision: '1' }, context)).resolves.toEqual([first, second]);
    await expect(reader.list({ constraintId: 'constraint-missing' }, context)).resolves.toEqual([]);
  });

  it('isolates the stored record from later mutation of the input and of returned values', async () => {
    const dataDir = await createDataDir();
    const store = new AtomicConstraintExceptionStore({ dataDir });
    const input = createException();
    const expected = createException();

    const returned = await store.append(input, context);
    (input.scope.subjectIds as string[]).push('mutated-after-append');
    (returned.scope.subjectIds as string[]).push('mutated-return');

    const listed = await store.list({}, context);
    expect(listed).toEqual([expected]);
    (listed[0].scope.subjectIds as string[]).push('mutated-list');
    await expect(store.list({}, context)).resolves.toEqual([expected]);
  });

  it('lets exactly one of two concurrent appends with the same id win and persists only the winner', async () => {
    const dataDir = await createDataDir();
    const store = new AtomicConstraintExceptionStore({ dataDir });
    const left = createException({ rationale: 'left writer' });
    const right = createException({ rationale: 'right writer' });

    const results = await Promise.allSettled([store.append(left, context), store.append(right, context)]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({ code: 'revision_conflict', status: 409 });
    const winner = (fulfilled[0] as PromiseFulfilledResult<ConstraintExceptionRecord>).value;
    await expect(store.list({}, context)).resolves.toEqual([winner]);
  });

  it('serializes concurrent appends with distinct ids without losing any record', async () => {
    const dataDir = await createDataDir();
    const store = new AtomicConstraintExceptionStore({ dataDir });
    const records = Array.from({ length: 5 }, (_, index) => createException({ id: `exception-${index}` }));

    await Promise.all(records.map((record) => store.append(record, context)));

    await expect(store.list({}, context)).resolves.toEqual(records);
  });

  it('rejects invalid input before writing and leaves existing evidence byte-identical', async () => {
    const dataDir = await createDataDir();
    const store = new AtomicConstraintExceptionStore({ dataDir });
    await store.append(createException(), context);
    const before = await readFile(evidenceFile(dataDir), 'utf8');

    const invalidInputs: ReadonlyArray<readonly [unknown, string]> = [
      [null, 'exception_invalid'],
      ['not-an-object', 'exception_invalid'],
      [createException({ id: '' }), 'invalid_constraint'],
      [createException({ id: 'exception-2', rationale: '   ' }), 'invalid_constraint'],
      [createException({ id: 'exception-3', approverId: 'owner\u0000' }), 'invalid_constraint'],
      [createException({ id: 'exception-4', expiresAt: 'not-a-timestamp' }), 'invalid_scope'],
    ];
    for (const [invalid, code] of invalidInputs) {
      await expect(store.append(invalid as ConstraintExceptionRecord, context))
        .rejects.toMatchObject({ code, status: 400 });
    }

    await expect(readFile(evidenceFile(dataDir), 'utf8')).resolves.toBe(before);
  });

  it('reports a non-JSON stored line as corrupt on read and append without rewriting the file', async () => {
    const dataDir = await createDataDir();
    const valid = JSON.stringify(createException());
    const corrupt = `${valid}\n{not json\n`;
    await writeEvidence(dataDir, corrupt);
    const store = new AtomicConstraintExceptionStore({ dataDir });

    await expect(store.list({}, context))
      .rejects.toMatchObject({ code: 'constraint_store_corrupt', status: 500, message: expect.stringContaining('line 2') });
    await expect(store.append(createException({ id: 'exception-2' }), context))
      .rejects.toMatchObject({ code: 'constraint_store_corrupt', status: 500 });
    await expect(readFile(evidenceFile(dataDir), 'utf8')).resolves.toBe(corrupt);
  });

  it('counts line numbers after skipping blank lines when reporting corruption', async () => {
    const dataDir = await createDataDir();
    await writeEvidence(dataDir, `\n\n${JSON.stringify(createException())}\n\n[broken\n`);
    const store = new AtomicConstraintExceptionStore({ dataDir });

    await expect(store.list({}, context))
      .rejects.toMatchObject({ code: 'constraint_store_corrupt', message: expect.stringContaining('line 2') });
  });

  it('surfaces a structurally invalid stored record with the validation error of the current spec', async () => {
    const dataDir = await createDataDir();
    const stored = { ...createException(), approverId: '' };
    await writeEvidence(dataDir, `${JSON.stringify(stored)}\n`);
    const store = new AtomicConstraintExceptionStore({ dataDir });

    // Current behaviour: the ConstraintError from validation is rethrown as-is (400),
    // not wrapped as constraint_store_corrupt (500).
    await expect(store.list({}, context)).rejects.toMatchObject({ code: 'invalid_constraint', status: 400 });
    await expect(store.append(createException({ id: 'exception-2' }), context))
      .rejects.toMatchObject({ code: 'invalid_constraint', status: 400 });
  });

  it('reports duplicate stored ids as corrupt on read and append', async () => {
    const dataDir = await createDataDir();
    const record = JSON.stringify(createException());
    const duplicated = `${record}\n${record}\n`;
    await writeEvidence(dataDir, duplicated);
    const store = new AtomicConstraintExceptionStore({ dataDir });

    await expect(store.list({}, context))
      .rejects.toMatchObject({ code: 'constraint_store_corrupt', status: 500, details: { id: 'exception-1' } });
    await expect(store.append(createException({ id: 'exception-2' }), context))
      .rejects.toMatchObject({ code: 'constraint_store_corrupt' });
    await expect(readFile(evidenceFile(dataDir), 'utf8')).resolves.toBe(duplicated);
  });

  it('accepts CRLF line endings and surrounding whitespace in stored evidence', async () => {
    const dataDir = await createDataDir();
    const first = createException({ id: 'exception-a' });
    const second = createException({ id: 'exception-b' });
    await writeEvidence(dataDir, `  ${JSON.stringify(first)}  \r\n\t${JSON.stringify(second)}\r\n`);
    const store = new AtomicConstraintExceptionStore({ dataDir });

    await expect(store.list({}, context)).resolves.toEqual([first, second]);
  });

  it('honours a custom evidencePath and keeps it separate from the default path', async () => {
    const dataDir = await createDataDir();
    const customPath = 'evidence/custom-constraint-exceptions.jsonl';
    const custom = new AtomicConstraintExceptionStore({ dataDir, evidencePath: customPath });
    const defaults = new AtomicConstraintExceptionStore({ dataDir });
    const exception = createException();

    await custom.append(exception, context);

    await expect(readFile(evidenceFile(dataDir, customPath), 'utf8')).resolves.toContain('exception-1');
    await expect(custom.list({}, context)).resolves.toEqual([exception]);
    await expect(defaults.list({}, context)).resolves.toEqual([]);
  });

  it.each(['../outside.jsonl', '/absolute/evidence.jsonl', 'evidence\\windows.jsonl', 'evidence//double.jsonl'])(
    'wraps an unsafe evidencePath %j as constraint_store_unavailable on append and list',
    async (evidencePath) => {
      const dataDir = await createDataDir();
      const store = new AtomicConstraintExceptionStore({ dataDir, evidencePath });

      await expect(store.append(createException(), context))
        .rejects.toMatchObject({ code: 'constraint_store_unavailable', status: 503 });
      await expect(store.list({}, context))
        .rejects.toMatchObject({ code: 'constraint_store_unavailable', status: 503 });
    },
  );

  it('wraps a dataDir without an initialized SSOT as constraint_store_unavailable', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'brainbase-constraint-evidence-uninitialized-'));
    dataDirs.push(dataDir);
    await writeFile(join(dataDir, 'placeholder.txt'), 'synthetic', 'utf8');
    const store = new AtomicConstraintExceptionStore({ dataDir });

    await expect(store.list({}, context))
      .rejects.toMatchObject({ code: 'constraint_store_unavailable', status: 503 });
    await expect(store.append(createException(), context))
      .rejects.toMatchObject({ code: 'constraint_store_unavailable', status: 503 });
    await expect(readFile(evidenceFile(dataDir), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
