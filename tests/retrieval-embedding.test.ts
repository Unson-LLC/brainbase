import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createLocalEmbeddingProvider,
  EMBEDDING_MODEL_ID,
  EMBEDDING_MODEL_REVISION,
  embedTexts,
} from '../src/retrieval/embedding.js';

const { pipeline, extract } = vi.hoisted(() => {
  const extract = vi.fn(async (texts: string[]) => ({
    data: new Float32Array(texts.length).fill(1),
    dims: [texts.length, 1],
  }));
  return { pipeline: vi.fn(async () => extract), extract };
});

vi.mock('@huggingface/transformers', () => ({ env: {}, pipeline }));

const batchSize = 'BRAINBASE_EMBEDDING_BATCH_SIZE';
const timeout = 'BRAINBASE_EMBEDDING_TIMEOUT_MS';

beforeEach(() => {
  vi.stubEnv(batchSize, '64');
  vi.stubEnv(timeout, '1000');
  vi.stubEnv('BRAINBASE_EMBEDDING_CACHE_DIR', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  pipeline.mockClear();
  extract.mockClear();
});

afterAll(() => {
  // The shared Vitest worker must not retain the cached stub extractor.
  vi.doUnmock('@huggingface/transformers');
  vi.resetModules();
});

describe('local retrieval embeddings', () => {
  it('returns an empty result before reading settings or loading the model', async () => {
    vi.stubEnv(batchSize, '0');
    await expect(embedTexts([], 'query')).resolves.toEqual([]);
    expect(pipeline).not.toHaveBeenCalled();
    expect(extract).not.toHaveBeenCalled();
  });

  it('splits 65 inputs at the 64-input batch limit without dropping the last text', async () => {
    const texts = Array.from({ length: 65 }, (_, i) => `sample-${i}`);
    await expect(embedTexts(texts, 'passage')).resolves.toHaveLength(65);
    expect(pipeline).toHaveBeenCalledWith(
      'feature-extraction',
      EMBEDDING_MODEL_ID,
      expect.objectContaining({ revision: EMBEDDING_MODEL_REVISION }),
    );
    expect(extract.mock.calls.map(([batch]) => batch)).toEqual([
      texts.slice(0, 64).map(text => `passage: ${text}`),
      ['passage: sample-64'],
    ]);
  });

  it.each([
    [batchSize, '0', 1, 64],
    [batchSize, '1.5', 1, 64],
    [batchSize, '65', 1, 64],
    [timeout, '999', 1000, 600000],
    [timeout, '1000.5', 1000, 600000],
    [timeout, '600001', 1000, 600000],
  ] as const)('rejects %s=%s when embedding', async (name, value, min, max) => {
    vi.stubEnv(name, value);
    const provider = createLocalEmbeddingProvider('query');
    await expect(provider.embed(['sample'])).rejects.toThrow(
      new RangeError(`${name} must be an integer between ${min} and ${max}`),
    );
    expect(pipeline).not.toHaveBeenCalled();
    expect(extract).not.toHaveBeenCalled();
  });

  it('pins the local model and revision in both provider identities', () => {
    expect(EMBEDDING_MODEL_ID).toBe('Xenova/multilingual-e5-small');
    expect(EMBEDDING_MODEL_REVISION).toBe('761b726dd34fb83930e26aab4e9ac3899aa1fa78');
    for (const kind of ['query', 'passage'] as const) {
      expect(createLocalEmbeddingProvider(kind).id).toBe(
        `${EMBEDDING_MODEL_ID}@${EMBEDDING_MODEL_REVISION}:${kind}`,
      );
    }
  });
});
