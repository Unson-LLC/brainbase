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

  it('rejects terms that are the same after normalization', () => {
    for (const raw of [
      '{"Foo":["a"],"foo":["b"]}',
      '{"foo":["a"],"ｆｏｏ":["b"]}',
      '{"le foo":["a"]," le  foo ":["b"]}',
      '{"foo":["a"],"foo":["b"]}',
      '{"foo":["a"],"\\u0066oo":["b"]}',
    ]) {
      expect(() => readTermEquivalents(raw), raw).toThrowError('more than once');
    }
  });

  it('rejects an empty term', () => {
    for (const raw of ['{"":["a"]}', '{"  ":["a"]}', '{"foo":["a"],"　":["b"]}']) {
      expect(() => readTermEquivalents(raw), raw).toThrowError('empty term');
    }
  });

  it('does not mistake text inside the values for a repeated term', () => {
    const terms = readTermEquivalents('{"foo":["bar","a \\"foo\\": b"],"bar":["foo"]}');
    expect([...terms.keys()]).toEqual(['foo', 'bar']);
    expect(terms.get('foo')).toEqual(['bar', 'a "foo": b']);
  });
});
