import { describe, expect, it } from 'vitest';
import { resolveText } from '../../src/entity-resolution.js';
import { canonicalResolutionGraph } from '../canonical-resolution-fixture.js';

const source = { authority: 'local_graph', status: 'complete', graph: canonicalResolutionGraph } as const;
const asOf = '2026-08-17T00:00:00.000Z';

describe('Graph entity resolver', () => {
  it('resolves project aliases and honors project scope for a shared surname', () => {
    const result = resolveText({
      source,
      text: 'Atlas導入は田中さんが担当する',
      asOf,
      projectScope: { projectIds: ['project-atlas'], policy: 'strict' },
      mentionSpans: [{ start: 8, end: 12 }],
    });
    expect(result.receipt.summary).toEqual({ resolved: 2, ambiguous: 0, unresolved: 0 });
    expect(JSON.stringify(result.mentions)).toContain('person-tanaka-atlas');
    expect(JSON.stringify(result.mentions)).not.toContain('person-tanaka-other');
  });

  it('keeps an unavailable Graph distinct from an unresolved mention', () => {
    const result = resolveText({ source: { authority: 'local_graph', status: 'unavailable' }, text: 'Atlas', asOf });
    expect(result.receipt.resolutionStatus).toBe('blocked');
    expect(result.receipt.summary).toBeNull();
  });
});
