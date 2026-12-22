import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { bodyEvidenceFields, extractEvidence, hasSubstantiveValue } from '../src/knowledge-retrieval-evidence.js';

describe('knowledge retrieval evidence boundaries', () => {
  it('ignores a cycle containing only empty or non-string leaves', () => {
    const content: Record<string, unknown> = { parts: [[], { text: ' \t\n　' }, true, 42] };
    content.self = content;

    assert.equal(hasSubstantiveValue(content), false);
    const evidence = extractEvidence({ content });
    assert.equal(evidence.content, content);
    assert.deepEqual(bodyEvidenceFields(evidence), []);
  });

  it('continues past a back reference and evaluates shared body values independently', () => {
    const parts: unknown[] = [];
    const nested = { parts };
    parts.push(nested, [], { lines: ['\t', '  Keep the decision  '] });

    assert.equal(hasSubstantiveValue(nested), true);
    const evidence = extractEvidence({ notes: nested, summary: [[], '　'], decision: nested });
    assert.deepEqual(bodyEvidenceFields(evidence), ['decision', 'notes']);
  });

  it('preserves defined own evidence values even when they do not count as body', () => {
    const payload = {
      __proto__: { statement: 'inherited' },
      content: [],
      rationale: ' \n\t',
      markdown: null,
      summary: undefined,
      body: { sections: [[], { text: 'Decision details' }] },
      review_promise: 'Check later',
    };

    const evidence = extractEvidence(payload);
    assert.deepEqual(evidence, {
      content: [],
      rationale: ' \n\t',
      markdown: null,
      body: { sections: [[], { text: 'Decision details' }] },
      review_promise: 'Check later',
    });
    assert.deepEqual(bodyEvidenceFields(evidence), ['body']);
  });
});
