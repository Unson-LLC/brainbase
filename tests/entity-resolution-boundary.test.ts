import { describe, it, expect } from 'vitest';
import {
  normalizeResolverText,
  resolverVersion,
  resolveText,
  verifyResolutionReceipt
} from '../src/entity-resolution.js';
import type { GraphFileV2 } from '../src/types.js';

const asOf = '2026-01-01T00:00:00.000Z';

function graphWith(...ids: string[]): GraphFileV2 {
  return {
    version: 2,
    ontology: { id: 'brainbase-personal-os', version: '2.0.0', releaseDigest: 'fixture-digest' },
    entities: ids.map(id => ({ id, type: 'person', name: 'Alex' })),
    edges: []
  };
}

function resolve(text: string, graph: GraphFileV2, mentionSpans?: { start: number; end: number }[]) {
  return resolveText({
    text, asOf, mentionSpans,
    source: { authority: 'local_graph', status: 'complete', graph }
  });
}

describe('normalizeResolverText', () => {
  it('applies NFKC, folds case and collapses whitespace', () => {
    expect(normalizeResolverText('　ＡleＸ\t  \nｶﾞｲﾄﾞ  ')).toBe('alex ガイド');
  });

  it('returns an empty string for whitespace alone', () => {
    expect(normalizeResolverText(' \t　\n')).toBe('');
  });
});

describe('resolveText', () => {
  it('does not invent a mention when nothing matches', () => {
    const { mentions, receipt } = resolve('Sam', graphWith('person-a'));
    expect(mentions).toEqual([]);
    expect(receipt.resolutionStatus).toBe('none');
    expect(receipt.summary).toEqual({ resolved: 0, ambiguous: 0, unresolved: 0 });
  });

  it('keeps an explicitly requested span with zero candidates unresolved', () => {
    const span = { start: 0, end: 3 };
    const { mentions, receipt } = resolve('Sam', graphWith('person-a'), [span]);
    expect(mentions).toMatchObject([{ span, status: 'unresolved', candidates: [] }]);
    expect(mentions[0]).not.toHaveProperty('selectedEntityId');
    expect(receipt.resolutionStatus).toBe('none');
    expect(receipt.summary).toEqual({ resolved: 0, ambiguous: 0, unresolved: 1 });
  });

  it('selects a single exact name after normalization and preserves its original span', () => {
    const { mentions, receipt } = resolve(' ＡＬＥＸ ', graphWith('person-a'));
    expect(mentions).toMatchObject([{
      span: { start: 1, end: 5 }, surface: 'ＡＬＥＸ', normalized: 'alex',
      status: 'resolved', selectedEntityId: 'person-a',
      candidates: [{ entityId: 'person-a', score: 100, evidence: expect.arrayContaining([{ kind: 'name_exact' }]) }]
    }]);
    expect(receipt.resolutionStatus).toBe('complete');
    expect(receipt.summary).toEqual({ resolved: 1, ambiguous: 0, unresolved: 0 });
  });

  it('orders tied candidates by ID without choosing a winner', () => {
    const { mentions, receipt } = resolve('Alex', graphWith('person-b', 'person-a'));
    expect(mentions).toMatchObject([{
      status: 'ambiguous',
      candidates: [{ entityId: 'person-a', score: 100 }, { entityId: 'person-b', score: 100 }]
    }]);
    expect(mentions[0]).not.toHaveProperty('selectedEntityId');
    expect(receipt.resolutionStatus).toBe('none');
    expect(receipt.summary).toEqual({ resolved: 0, ambiguous: 1, unresolved: 0 });
  });
});

describe('verifyResolutionReceipt', () => {
  const expected = { text: 'Alex', asOf, sourceStatus: 'complete' as const, graph: graphWith('person-a') };

  it('accepts the original receipt and rejects a changed digest or payload', () => {
    const { receipt } = resolve(expected.text, expected.graph);
    expect(receipt.resolverVersion).toBe(resolverVersion);
    expect(verifyResolutionReceipt(receipt, expected)).toBe(true);
    expect(verifyResolutionReceipt({ ...receipt, digest: '0'.repeat(64) }, expected)).toBe(false);
    expect(verifyResolutionReceipt({ ...receipt, resolutionStatus: 'none' }, expected)).toBe(false);
  });

  it('rejects an intact receipt replayed against different text or candidates', () => {
    const { receipt } = resolve(expected.text, expected.graph);
    expect(verifyResolutionReceipt(receipt, { ...expected, text: 'ALEX' })).toBe(false);
    expect(verifyResolutionReceipt(receipt, { ...expected, graph: graphWith('person-b') })).toBe(false);
  });
});
