import { describe, expect, it } from 'vitest';
import {
  FOUNDATION_GRAPH_WRITE_CONTRACT_VERSION,
  FoundationGraphWriteError,
  normalizeFoundationGraphWrite,
  validateFoundationGraphWrite,
  type FoundationGraphWriteResult
} from '../src/foundation-graph-write.js';

// Boundary cases for the Foundation Graph draft write contract that the main
// contract test does not cover: empty inputs (top level, empty context/row
// objects, empty currentDefinition, empty arrays inside an update), how many
// times an in-memory writer is reached for them, and that the caller's input
// is left untouched by normalization.

const projectCode = 'project-1';
const owner = 'person-owner';

function draft(revision: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'foundation-1',
    type: 'variable',
    revision,
    meaning: 'variable draft',
    adoptionState: 'draft',
    authorizedUses: ['draft'],
    storage: 'candidate',
    provenance: [{ sourceId: 'source-1', sourceKind: 'candidate', evidenceIds: [] }],
    scope: { subjectIds: [projectCode], validFrom: '2026-01-01T00:00:00.000Z' },
    acl: { ownerId: owner, visibility: 'project', readerIds: [], writerIds: [] },
    ...overrides
  };
}

function updateInput(
  candidate: Record<string, unknown>,
  currentDefinition: unknown
): Record<string, unknown> {
  return {
    context: { principal: owner, projectCode },
    row: {
      id: candidate.id,
      type: candidate.type,
      revision: candidate.revision,
      projectCode,
      payload: { foundation: candidate }
    },
    expectedNextRevision: candidate.revision,
    currentDefinition
  };
}

/** In-memory stand-in for the Host Graph writer: records every row it receives. */
function memoryWriter() {
  const rows: FoundationGraphWriteResult['row'][] = [];
  return {
    rows,
    /** Hand the candidate to the writer only when the contract normalizes it. */
    submit(input: unknown): { written: boolean; error?: FoundationGraphWriteError } {
      try {
        rows.push(normalizeFoundationGraphWrite(input).row);
        return { written: true };
      } catch (error) {
        if (error instanceof FoundationGraphWriteError) return { written: false, error };
        throw error;
      }
    }
  };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

describe('foundation graph write: empty inputs', () => {
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an empty array', []],
    ['an empty string', ''],
    ['zero', 0]
  ])('rejects %s as the whole input with one INVALID_INPUT issue and no write', (_label, value) => {
    const result = validateFoundationGraphWrite(value);

    expect(result).toEqual({
      valid: false,
      status: 'invalid',
      issues: [{
        code: 'INVALID_INPUT',
        path: 'input',
        message: 'Foundation Graph write input must be an object.'
      }]
    });

    const writer = memoryWriter();
    const outcome = writer.submit(value);
    expect(outcome.written).toBe(false);
    expect(outcome.error?.code).toBe('INVALID_INPUT');
    expect(outcome.error?.message).toBe('Foundation Graph write input must be an object.');
    expect(writer.rows).toHaveLength(0);
  });

  it.each([
    ['an empty object', {}],
    ['array context and row', { context: [], row: [] }],
    ['null context and row', { context: null, row: null }]
  ])('reports both missing context and row for %s before any other check', (_label, value) => {
    const result = validateFoundationGraphWrite(value);

    expect(result.valid).toBe(false);
    expect(result).not.toHaveProperty('operation');
    expect(result).not.toHaveProperty('normalized');
    expect(result.issues.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: 'INVALID_INPUT', path: 'context' },
      { code: 'INVALID_INPUT', path: 'row' }
    ]);
  });

  it('lists every required field, in order, for empty context and row objects', () => {
    const result = validateFoundationGraphWrite({ context: {}, row: {} });

    expect(result.valid).toBe(false);
    expect(result).not.toHaveProperty('operation');
    expect(result.issues.map(({ code, path }) => `${code} ${path}`)).toEqual([
      'INVALID_INPUT context.principal',
      'INVALID_INPUT context.projectCode',
      'INVALID_IDENTITY row.id',
      'INVALID_IDENTITY row.type',
      'INVALID_IDENTITY row.revision',
      'INVALID_INPUT row.projectCode',
      'INVALID_INPUT row.payload.foundation',
      'INVALID_IDENTITY expectedNextRevision'
    ]);
  });

  it('treats whitespace-only context values as empty', () => {
    const value = updateInput(draft('1'), undefined);
    value.context = { principal: '   ', projectCode: '\t' };

    expect(validateFoundationGraphWrite(value).issues.map(({ path }) => path)).toEqual([
      'context.principal',
      'context.projectCode'
    ]);
  });

  it.each([
    ['null', null],
    ['an empty object', {}],
    ['an empty wrapper', { foundation: {} }]
  ])('treats a %s currentDefinition as an update that needs the current definition', (_label, current) => {
    const value = updateInput(draft('2', { meaning: 'updated draft' }), current);
    const result = validateFoundationGraphWrite(value);

    expect(result).toEqual({
      valid: false,
      status: 'invalid',
      operation: 'update',
      issues: [{
        code: 'CURRENT_DEFINITION_REQUIRED',
        path: 'currentDefinition',
        message: 'An update requires the current Foundation definition.'
      }]
    });

    const writer = memoryWriter();
    expect(writer.submit(value)).toMatchObject({ written: false, error: { code: 'CURRENT_DEFINITION_REQUIRED' } });
    expect(writer.rows).toHaveLength(0);
  });

  it.each([
    ['provenance', { provenance: [] }, 'PROVENANCE_REQUIRED', 'row.payload.foundation.provenance'],
    [
      'scope.subjectIds',
      { scope: { subjectIds: [], validFrom: '2026-01-01T00:00:00.000Z' } },
      'SCOPE_VIOLATION',
      'row.payload.foundation.scope.subjectIds'
    ]
  ])('rejects an update with an empty %s as an update with one issue and no write', (_label, overrides, code, path) => {
    const value = updateInput(draft('2', overrides), draft('1'));
    const result = validateFoundationGraphWrite(value);

    expect(result.valid).toBe(false);
    expect(result.operation).toBe('update');
    expect(result.normalized).toBeUndefined();
    expect(result.issues.map((issue) => ({ code: issue.code, path: issue.path }))).toEqual([{ code, path }]);

    const writer = memoryWriter();
    expect(writer.submit(value)).toMatchObject({ written: false, error: { code } });
    expect(writer.rows).toHaveLength(0);
  });

  it('stops an update with empty authorizedUses at the definition check, before an operation is chosen', () => {
    const value = updateInput(draft('2', { authorizedUses: [] }), draft('1'));
    const result = validateFoundationGraphWrite(value);

    expect(result).toEqual({
      valid: false,
      status: 'invalid',
      issues: [{
        code: 'DEFINITION_INVALID',
        path: 'row.payload.foundation.authorizedUses',
        message: 'Definition foundation-1 is not authorized for draft use.'
      }]
    });

    const writer = memoryWriter();
    expect(writer.submit(value).written).toBe(false);
    expect(writer.rows).toHaveLength(0);
  });
});

describe('foundation graph write: write count and input preservation', () => {
  it('reaches the writer exactly once per valid update and never for empty inputs in the same batch', () => {
    const writer = memoryWriter();
    const valid = updateInput(draft('2', { meaning: 'updated draft' }), draft('1'));
    const batch: unknown[] = [undefined, {}, { context: {}, row: {} }, valid, updateInput(draft('2'), null)];

    const outcomes = batch.map((value) => writer.submit(value).written);

    expect(outcomes).toEqual([false, false, false, true, false]);
    expect(writer.rows).toHaveLength(1);
    expect(writer.rows[0]).toMatchObject({ id: 'foundation-1', type: 'variable', revision: '2', projectCode });
  });

  it('normalizes a deeply frozen update without mutating or sharing the caller input', () => {
    const value = deepFreeze(updateInput(draft('2', { meaning: 'updated draft' }), draft('1')));
    const before = structuredClone(value);

    const result = validateFoundationGraphWrite(value);

    expect(result.valid).toBe(true);
    expect(value).toEqual(before);
    const normalized = result.normalized!;
    expect(normalized.contractVersion).toBe(FOUNDATION_GRAPH_WRITE_CONTRACT_VERSION);
    expect(normalized.operation).toBe('update');
    const row = value.row as { payload: { foundation: Record<string, unknown> } };
    expect(normalized.definition).toEqual(row.payload.foundation);
    expect(normalized.definition).not.toBe(row.payload.foundation);
    expect(normalized.row.payload.foundation).toBe(normalized.definition);
    expect(Object.isFrozen(normalized.definition)).toBe(false);
    expect(normalized.definition.authorizedUses).not.toBe(row.payload.foundation.authorizedUses);
  });

  it('keeps the caller input intact when the written row is later changed', () => {
    const value = updateInput(draft('2', { meaning: 'updated draft' }), draft('1'));
    const before = structuredClone(value);
    const writer = memoryWriter();

    expect(writer.submit(value).written).toBe(true);
    const written = writer.rows[0]!.payload.foundation as unknown as Record<string, unknown>;
    written.meaning = 'changed by the writer';
    (written.authorizedUses as string[]).push('judgment');
    (written.acl as { writerIds: string[] }).writerIds.push('person-intruder');

    expect(value).toEqual(before);
    expect(validateFoundationGraphWrite(value).valid).toBe(true);
  });

  it('does not mutate a frozen empty input while rejecting it', () => {
    const value = deepFreeze({ context: {}, row: {}, currentDefinition: {} });

    expect(() => validateFoundationGraphWrite(value)).not.toThrow();
    expect(value).toEqual({ context: {}, row: {}, currentDefinition: {} });
  });
});
