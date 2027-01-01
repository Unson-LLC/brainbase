import { describe, expect, it } from 'vitest';
import {
  createJudgmentProblemGraphReferenceResolver,
  graphRevisionDigest,
  isGraphRevisionReference,
  type GraphRevisionReadRequest,
  type GraphRevisionReadResult,
  type GraphRevisionRecord,
  type GraphRevisionReference,
  type GraphRevisionScope
} from '../src/graph-revision-reader.js';
import type { JudgmentProblemReference } from '../src/judgment-problem-snapshot.js';
import type { CanonicalEntity } from '../src/types.js';

/*
 * Boundary checks for revision selection in the Graph revision reader:
 * the endpoints of the accepted revision format and how a revision that does
 * not exist (or is not the one requested) is reported.  Everything runs on
 * in-memory reader stubs; no storage or network is involved.
 */

const scope: GraphRevisionScope = { type: 'project', id: 'sample-project' };
const payload: CanonicalEntity = { id: 'person-sample', type: 'person', name: 'Sample' };

function recordAt(revision: string): GraphRevisionRecord {
  const identity = { kind: 'entity' as const, id: payload.id, revision, payload };
  return {
    ...identity,
    digest: graphRevisionDigest(identity),
    currentAcl: { ownerId: 'reader-a', visibility: 'private', readerIds: [], writerIds: [] },
    currentScope: scope
  };
}

function referenceOf(record: GraphRevisionRecord, overrides: Partial<JudgmentProblemReference> = {}): JudgmentProblemReference {
  return {
    kind: record.kind,
    id: record.id,
    revision: record.revision,
    digest: record.digest,
    scope,
    valid_from: '2026-01-01T00:00:00.000Z',
    ...overrides
  };
}

function graphReferenceOf(record: GraphRevisionRecord, overrides: Partial<GraphRevisionReference> = {}): GraphRevisionReference {
  return {
    kind: record.kind,
    id: record.id,
    revision: record.revision,
    digest: record.digest,
    scope,
    ...overrides
  };
}

/** In-memory reader backed by a fixed set of stored revisions. */
function memoryReader(records: readonly GraphRevisionRecord[]) {
  const calls: GraphRevisionReadRequest[] = [];
  const reader = {
    read(input: GraphRevisionReadRequest): GraphRevisionReadResult {
      calls.push(input);
      const found = records.find((record) => record.kind === input.reference.kind &&
        record.id === input.reference.id && record.revision === input.reference.revision);
      return found ? { status: 'resolved', record: found } : { status: 'missing' };
    }
  };
  return { reader, calls };
}

function resolverFor(records: readonly GraphRevisionRecord[]) {
  const { reader, calls } = memoryReader(records);
  return { resolve: createJudgmentProblemGraphReferenceResolver({ reader }), calls };
}

describe('graph revision format endpoints', () => {
  it('accepts "1" as the lowest revision for references and digests', () => {
    const record = recordAt('1');
    expect(record.digest).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(isGraphRevisionReference(graphReferenceOf(record))).toBe(true);
  });

  it('accepts a revision beyond the safe integer range because revisions stay strings', () => {
    const revision = '9007199254740993';
    const record = recordAt(revision);
    expect(record.revision).toBe(revision);
    expect(isGraphRevisionReference(graphReferenceOf(record))).toBe(true);
    expect(record.digest).not.toBe(recordAt('9007199254740992').digest);
  });

  it.each(['0', '00', '01', '-1', '+1', '1.0', '1e3', ' 1', '1 ', '', '１'])(
    'rejects revision %j in isGraphRevisionReference and graphRevisionDigest',
    (revision) => {
      const base = recordAt('1');
      expect(isGraphRevisionReference(graphReferenceOf(base, { revision }))).toBe(false);
      expect(() => graphRevisionDigest({ kind: 'entity', id: payload.id, revision, payload }))
        .toThrow(/positive revision/u);
    }
  );

  it('rejects a numeric revision that is not a string', () => {
    const base = recordAt('1');
    expect(isGraphRevisionReference({ ...graphReferenceOf(base), revision: 1 })).toBe(false);
    expect(() => graphRevisionDigest({
      kind: 'entity',
      id: payload.id,
      revision: 1 as unknown as string,
      payload
    })).toThrow(TypeError);
  });

  it('gives each revision of the same payload its own digest', () => {
    expect(recordAt('1').digest).not.toBe(recordAt('2').digest);
    expect(recordAt('10').digest).not.toBe(recordAt('1').digest);
  });
});

describe('revision selection through the JudgmentProblem resolver', () => {
  it.each(['0', '01', '-1', '1.5', ''])(
    'returns unresolved for revision %j without calling the reader',
    async (revision) => {
      const stored = recordAt('1');
      const { resolve, calls } = resolverFor([stored]);

      await expect(resolve({
        reference: referenceOf(stored, { revision }),
        phase: 'historical_read',
        context: { principal: 'reader-a' }
      })).resolves.toEqual({ status: 'unresolved', message: 'Graph revision reference is invalid' });
      expect(calls).toHaveLength(0);
    }
  );

  it('resolves the first and the latest stored revisions and passes each revision to the reader', async () => {
    const first = recordAt('1');
    const latest = recordAt('3');
    const { resolve, calls } = resolverFor([first, recordAt('2'), latest]);

    await expect(resolve({ reference: referenceOf(first), phase: 'historical_read', context: { principal: 'reader-a' } }))
      .resolves.toEqual({ status: 'resolved', digest: first.digest });
    await expect(resolve({ reference: referenceOf(latest), phase: 'historical_read', context: { principal: 'reader-a' } }))
      .resolves.toEqual({ status: 'resolved', digest: latest.digest });
    expect(calls.map((call) => call.reference.revision)).toEqual(['1', '3']);
  });

  it('reports a revision past the latest stored one as missing with the default message', async () => {
    const latest = recordAt('3');
    const future = recordAt('4');
    const { resolve, calls } = resolverFor([recordAt('1'), latest]);

    await expect(resolve({ reference: referenceOf(future), phase: 'historical_read', context: { principal: 'reader-a' } }))
      .resolves.toEqual({ status: 'missing', message: 'Graph revision was not found' });
    expect(calls).toHaveLength(1);
    expect(calls[0].reference).toMatchObject({ revision: '4', digest: future.digest });
  });

  it('reports a gap between stored revisions as missing', async () => {
    const { resolve } = resolverFor([recordAt('1'), recordAt('3')]);

    await expect(resolve({ reference: referenceOf(recordAt('2')), phase: 'historical_read', context: { principal: 'reader-a' } }))
      .resolves.toMatchObject({ status: 'missing' });
  });

  it('keeps the reader message when a revision is missing', async () => {
    const resolve = createJudgmentProblemGraphReferenceResolver({
      reader: { read: () => ({ status: 'missing', message: 'revision 9 was never written' }) }
    });

    await expect(resolve({ reference: referenceOf(recordAt('9')), phase: 'historical_read', context: { principal: 'reader-a' } }))
      .resolves.toEqual({ status: 'missing', message: 'revision 9 was never written' });
  });

  it('does not accept a different stored revision in place of the requested one', async () => {
    const requested = recordAt('2');
    const resolve = createJudgmentProblemGraphReferenceResolver({
      // A faulty host that falls back to the latest revision instead of reporting missing.
      reader: { read: () => ({ status: 'resolved', record: recordAt('3') }) }
    });

    await expect(resolve({ reference: referenceOf(requested), phase: 'historical_read', context: { principal: 'reader-a' } }))
      .resolves.toEqual({
        status: 'unresolved',
        message: 'Graph revision identity does not match the requested reference'
      });
  });

  it('does not accept a stored revision whose digest differs from the requested digest', async () => {
    const stored = recordAt('2');
    const otherDigest = recordAt('5').digest;
    const resolve = createJudgmentProblemGraphReferenceResolver({
      reader: { read: () => ({ status: 'resolved', record: stored }) }
    });

    await expect(resolve({
      reference: referenceOf(stored, { digest: otherDigest }),
      phase: 'historical_read',
      context: { principal: 'reader-a' }
    })).resolves.toEqual({
      status: 'unresolved',
      message: 'Graph revision digest does not match the requested reference'
    });
  });
});
