import { describe, expect, it } from 'vitest';
import {
  createJudgmentProblemPhilosophyReferenceResolver,
  philosophyRevisionDigest,
  type PhilosophyRevisionReadRequest,
  type PhilosophyRevisionReadResult,
  type PhilosophyRevisionReader,
  type PhilosophyRevisionRecord,
  type PhilosophyRevisionScope
} from '../src/philosophy-revision-reader.js';
import type { JudgmentProblemReference } from '../src/judgment-problem-snapshot.js';

const scope: PhilosophyRevisionScope = { type: 'project', id: 'boundary-project' };

function philosophyRecord(): PhilosophyRevisionRecord {
  const identity = {
    kind: 'philosophy' as const,
    id: 'philosophy-boundary',
    revision: '2',
    payload: { principle: 'example principle' },
    applicability: { scope, validFrom: '2026-01-01T00:00:00.000Z' }
  };
  return {
    ...identity,
    digest: philosophyRevisionDigest(identity),
    currentAcl: { ownerId: 'alice', visibility: 'private', readerIds: [], writerIds: [] },
    currentScope: scope
  };
}

function referenceFor(record: PhilosophyRevisionRecord): JudgmentProblemReference {
  return {
    kind: 'philosophy' as unknown as JudgmentProblemReference['kind'],
    id: record.id,
    revision: record.revision,
    digest: record.digest,
    scope,
    valid_from: '2026-02-01T00:00:00.000Z'
  } as JudgmentProblemReference;
}

function resolveInput(record: PhilosophyRevisionRecord, principal = 'alice') {
  return {
    reference: referenceFor(record),
    phase: 'historical_read' as const,
    context: { principal }
  };
}

/** In-memory reader that records every request and answers with a fixed behavior. */
function stubReader(answer: (input: PhilosophyRevisionReadRequest) => unknown) {
  const calls: PhilosophyRevisionReadRequest[] = [];
  const reader: PhilosophyRevisionReader = {
    read(input) {
      calls.push(input);
      return answer(input) as PhilosophyRevisionReadResult | Promise<PhilosophyRevisionReadResult>;
    }
  };
  return { reader, calls };
}

describe('Philosophy revision reader: missing revision vs dependency failure', () => {
  it('reports a missing revision as missing with the default message when the reader gives none', async () => {
    const record = philosophyRecord();
    const { reader, calls } = stubReader(() => ({ status: 'missing' }));
    const resolver = createJudgmentProblemPhilosophyReferenceResolver({ reader });

    await expect(resolver(resolveInput(record))).resolves.toEqual({
      status: 'missing',
      message: 'Philosophy revision was not found'
    });
    expect(calls).toHaveLength(1);
  });

  it('passes the reader message through for a missing revision', async () => {
    const record = philosophyRecord();
    const { reader } = stubReader(async () => ({ status: 'missing', message: 'revision 2 is not in the source' }));
    const resolver = createJudgmentProblemPhilosophyReferenceResolver({ reader });

    await expect(resolver(resolveInput(record))).resolves.toEqual({
      status: 'missing',
      message: 'revision 2 is not in the source'
    });
  });

  it.each([
    ['a rejected promise', () => Promise.reject(new Error('storage unavailable: secret-host:5432'))],
    ['a synchronous throw', () => { throw new Error('storage unavailable: secret-host:5432'); }],
    ['a non-Error throw', () => { throw 'connection reset'; }]
  ] as const)('reports %s from the reader as unresolved, not missing, without leaking the cause', async (_label, answer) => {
    const record = philosophyRecord();
    const { reader, calls } = stubReader(answer);
    const resolver = createJudgmentProblemPhilosophyReferenceResolver({ reader });

    const result = await resolver(resolveInput(record));
    expect(result).toEqual({ status: 'unresolved', message: 'Philosophy revision reader failed closed' });
    expect(result.status).not.toBe('missing');
    expect(JSON.stringify(result)).not.toMatch(/secret-host|connection reset/u);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'missing'],
    ['an array', [{ status: 'missing' }]],
    ['an object without status', { message: 'not found' }],
    ['a non-string status', { status: 404 }]
  ] as const)('reports %s from the reader as an invalid result, not as missing', async (_label, value) => {
    const record = philosophyRecord();
    const { reader } = stubReader(() => value);
    const resolver = createJudgmentProblemPhilosophyReferenceResolver({ reader });

    await expect(resolver(resolveInput(record))).resolves.toEqual({
      status: 'unresolved',
      message: 'Philosophy revision reader returned an invalid result'
    });
  });

  it.each([
    ['an unknown status', { status: 'not_found' }],
    ['resolved without a record', { status: 'resolved' }],
    ['resolved with a non-plain record', { status: 'resolved', record: [] }]
  ] as const)('reports %s as an invalid resolved record, not as missing', async (_label, value) => {
    const record = philosophyRecord();
    const { reader } = stubReader(() => value);
    const resolver = createJudgmentProblemPhilosophyReferenceResolver({ reader });

    await expect(resolver(resolveInput(record))).resolves.toEqual({
      status: 'unresolved',
      message: 'Philosophy revision reader returned an invalid resolved record'
    });
  });

  it('keeps a corrupt revision unresolved with the default or reader message', async () => {
    const record = philosophyRecord();
    const defaultResolver = createJudgmentProblemPhilosophyReferenceResolver({
      reader: stubReader(() => ({ status: 'corrupt' })).reader
    });
    await expect(defaultResolver(resolveInput(record))).resolves.toEqual({
      status: 'unresolved',
      message: 'Philosophy revision failed integrity validation'
    });

    const messageResolver = createJudgmentProblemPhilosophyReferenceResolver({
      reader: stubReader(() => ({ status: 'corrupt', message: 'checksum mismatch' })).reader
    });
    await expect(messageResolver(resolveInput(record))).resolves.toEqual({
      status: 'unresolved',
      message: 'checksum mismatch'
    });
  });

  it('uses the default unauthorized message when the reader gives none', async () => {
    const record = philosophyRecord();
    const resolver = createJudgmentProblemPhilosophyReferenceResolver({
      reader: stubReader(() => ({ status: 'unauthorized' })).reader
    });

    await expect(resolver(resolveInput(record))).resolves.toEqual({
      status: 'unauthorized',
      message: 'Philosophy revision is not readable'
    });
  });

  it('does not call the reader when the principal is blank', async () => {
    const record = philosophyRecord();
    const { reader, calls } = stubReader(() => ({ status: 'missing' }));
    const resolver = createJudgmentProblemPhilosophyReferenceResolver({ reader });

    await expect(resolver(resolveInput(record, '   '))).resolves.toEqual({
      status: 'unauthorized',
      message: 'A trusted principal is required for philosophy revision reads'
    });
    expect(calls).toHaveLength(0);
  });

  it('does not call the reader for a structurally invalid reference', async () => {
    const record = philosophyRecord();
    const { reader, calls } = stubReader(() => ({ status: 'missing' }));
    const resolver = createJudgmentProblemPhilosophyReferenceResolver({ reader });

    await expect(resolver({
      ...resolveInput(record),
      reference: { ...referenceFor(record), revision: '0' } as JudgmentProblemReference
    })).resolves.toEqual({ status: 'unresolved', message: 'Philosophy revision reference is invalid' });
    expect(calls).toHaveLength(0);
  });

  it('rejects a missing or malformed reader at construction time', () => {
    const create = createJudgmentProblemPhilosophyReferenceResolver as (options: unknown) => unknown;
    expect(() => create(undefined)).toThrow(new TypeError('A PhilosophyRevisionReader is required'));
    expect(() => create({})).toThrow(TypeError);
    expect(() => create({ reader: { read: 'not a function' } })).toThrow(TypeError);
  });
});
