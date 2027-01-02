import { describe, expect, it, vi } from 'vitest';
import { readTermEquivalents, tokenizeEntityQuery } from '../src/indexer/index.js';

describe('host-supplied term equivalents', () => {
  it('ships none and adds the ones a host passes', async () => {
    expect(tokenizeEntityQuery('SampleCo')).not.toContain('サンプル社');
    vi.stubEnv('BRAINBASE_TERM_EQUIVALENTS', '{"SampleCo":["サンプル社"]}');
    vi.resetModules();
    try {
      const configured = await import('../src/indexer/index.js');
      expect(configured.tokenizeEntityQuery('sampleco')).toContain('サンプル社');
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('rejects a malformed setting instead of ignoring it', () => {
    for (const raw of ['{', '[]', '{"a":"b"}', '{"a":[""]}']) {
      expect(() => readTermEquivalents(raw), raw).toThrowError('BRAINBASE_TERM_EQUIVALENTS');
    }
  });
});
