import { describe, expect, it } from 'vitest';
import {
  createGraphEmbeddingProvider,
  GraphEmbeddingProviderError,
  type GraphEmbeddingFetch,
  type GraphEmbeddingFetchResponse,
} from '../src/graph-embedding-provider.js';

// Boundary cases for empty embedding results and errors raised by the injected
// fetch dependency. Every dependency is an in-memory stub; no network is used.

const DIMENSIONS = 768;

type RecordedCall = { texts: string[]; taskType: string };

function vector(seed: number): number[] {
  return Array.from({ length: DIMENSIONS }, (_, index) => seed + (index % 3));
}

function okResponse(payload: unknown): GraphEmbeddingFetchResponse {
  return { ok: true, status: 200, json: async () => payload };
}

function echoResponse(body: string): GraphEmbeddingFetchResponse {
  const requests = (JSON.parse(body) as { requests: unknown[] }).requests;
  return okResponse({ embeddings: requests.map((_request, index) => ({ values: vector(index + 1) })) });
}

/**
 * In-memory fetch stub. Each call consumes the next handler; when handlers run
 * out it echoes one valid vector per requested text.
 */
function stubFetch(handlers: Array<(body: string) => unknown> = []) {
  const calls: RecordedCall[] = [];
  const fetchImpl: GraphEmbeddingFetch = (_url, init) => {
    const parsed = JSON.parse(init.body) as {
      requests: Array<{ content: { parts: Array<{ text: string }> }; taskType: string }>;
    };
    calls.push({
      texts: parsed.requests.map(request => request.content.parts[0].text),
      taskType: parsed.requests[0]?.taskType ?? '',
    });
    const handler = handlers.shift();
    if (!handler) return echoResponse(init.body);
    return handler(init.body) as GraphEmbeddingFetchResponse | Promise<GraphEmbeddingFetchResponse>;
  };
  return { fetchImpl, calls };
}

async function captureError(promise: Promise<unknown>): Promise<GraphEmbeddingProviderError> {
  const error = await promise.then(
    () => { throw new Error('expected the promise to reject'); },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(GraphEmbeddingProviderError);
  return error as GraphEmbeddingProviderError;
}

describe('graph-embedding-provider empty results', () => {
  it('returns an empty array for an empty passage list without calling fetch', async () => {
    const { fetchImpl, calls } = stubFetch();
    const provider = createGraphEmbeddingProvider({ apiKey: 'key', fetchImpl });

    await expect(provider.embed([], 'passage')).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('rejects an empty embeddings array returned for a non-empty request', async () => {
    for (const kind of ['query', 'passage'] as const) {
      const { fetchImpl, calls } = stubFetch([() => okResponse({ embeddings: [] })]);
      const provider = createGraphEmbeddingProvider({ apiKey: 'key', fetchImpl });

      const error = await captureError(provider.embed([`${kind} text`], kind));

      expect(error.code).toBe('embedding_provider_invalid_response');
      expect(error.message).toBe('Embedding provider returned an invalid response');
      expect(error.status).toBeUndefined();
      expect(calls).toHaveLength(1);
    }
  });

  it('rejects a payload without embeddings, a null payload, and an empty values array', async () => {
    const { fetchImpl } = stubFetch([
      () => okResponse({}),
      () => okResponse(null),
      () => okResponse({ embeddings: [{ values: [] }] }),
      () => okResponse({ embeddings: [{}] }),
    ]);
    const provider = createGraphEmbeddingProvider({ apiKey: 'key', fetchImpl });

    expect((await captureError(provider.embed(['missing'], 'passage'))).message)
      .toBe('Embedding provider returned an invalid response');
    expect((await captureError(provider.embed(['null payload'], 'passage'))).message)
      .toBe('Embedding provider returned an invalid response');
    const emptyValues = await captureError(provider.embed(['empty values'], 'passage'));
    expect(emptyValues.code).toBe('embedding_provider_invalid_response');
    expect(emptyValues.message).toBe('Embedding provider returned an invalid vector');
    const noValues = await captureError(provider.embed(['no values'], 'passage'));
    expect(noValues.message).toBe('Embedding provider returned an invalid vector');
  });

  it('rejects fewer embeddings than requested texts instead of padding the result', async () => {
    const { fetchImpl, calls } = stubFetch([
      () => okResponse({ embeddings: [{ values: vector(1) }] }),
    ]);
    const provider = createGraphEmbeddingProvider({ apiKey: 'key', fetchImpl });

    const error = await captureError(provider.embed(['first', 'second'], 'passage'));

    expect(error.code).toBe('embedding_provider_invalid_response');
    expect(calls).toEqual([{ texts: ['first', 'second'], taskType: 'RETRIEVAL_DOCUMENT' }]);
  });

  it('sends an empty string as one chunk and returns one normalized vector', async () => {
    const { fetchImpl, calls } = stubFetch();
    const provider = createGraphEmbeddingProvider({ apiKey: 'key', fetchImpl });

    const vectors = await provider.embed([''], 'passage');

    expect(calls).toEqual([{ texts: [''], taskType: 'RETRIEVAL_DOCUMENT' }]);
    expect(vectors).toHaveLength(1);
    expect(vectors[0]).toHaveLength(DIMENSIONS);
    expect(Math.hypot(...vectors[0])).toBeCloseTo(1, 10);
  });
});

describe('graph-embedding-provider dependency error propagation', () => {
  it('maps a rejected fetch to request_failed without exposing the lower-level message', async () => {
    const { fetchImpl } = stubFetch([
      () => Promise.reject(new Error('socket closed with key secret-key')),
    ]);
    const provider = createGraphEmbeddingProvider({ apiKey: 'secret-key', fetchImpl });

    const error = await captureError(provider.embed(['passage text'], 'passage'));

    expect(error.code).toBe('embedding_provider_request_failed');
    expect(error.message).toBe('Embedding provider request failed');
    expect(error.message).not.toContain('secret-key');
    expect(error.status).toBeUndefined();
  });

  it('maps a synchronously throwing fetch to request_failed', async () => {
    const { fetchImpl } = stubFetch([
      () => { throw new TypeError('fetch is broken'); },
    ]);
    const provider = createGraphEmbeddingProvider({ apiKey: 'key', fetchImpl });

    const error = await captureError(provider.embed(['query text'], 'query'));

    expect(error.code).toBe('embedding_provider_request_failed');
    expect(error.message).toBe('Embedding provider request failed');
  });

  it('passes a GraphEmbeddingProviderError raised by fetch through unchanged', async () => {
    const original = new GraphEmbeddingProviderError('custom_dependency_error', 'dependency said no', 418);
    const { fetchImpl } = stubFetch([() => Promise.reject(original)]);
    const provider = createGraphEmbeddingProvider({ apiKey: 'key', fetchImpl });

    const error = await captureError(provider.embed(['passage'], 'passage'));

    expect(error).toBe(original);
    expect(error.code).toBe('custom_dependency_error');
    expect(error.status).toBe(418);
  });

  it('maps a rejected response.json() to invalid_response', async () => {
    const { fetchImpl } = stubFetch([
      () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token'); } }),
    ]);
    const provider = createGraphEmbeddingProvider({ apiKey: 'key', fetchImpl });

    const error = await captureError(provider.embed(['passage'], 'passage'));

    expect(error.code).toBe('embedding_provider_invalid_response');
    expect(error.message).toBe('Embedding provider returned an invalid response');
  });

  it('treats a missing response and a response without ok=true as HTTP errors', async () => {
    const { fetchImpl } = stubFetch([
      () => undefined,
      () => ({ status: 200, json: async () => ({ embeddings: [{ values: vector(1) }] }) }),
    ]);
    const provider = createGraphEmbeddingProvider({ apiKey: 'key', fetchImpl });

    const missing = await captureError(provider.embed(['missing response'], 'passage'));
    expect(missing.code).toBe('embedding_provider_http_error');
    expect(missing.message).toBe('Embedding provider request failed (HTTP 0)');
    expect(missing.status).toBeUndefined();
    expect(missing.detail).toBeUndefined();

    const noOk = await captureError(provider.embed(['no ok flag'], 'passage'));
    expect(noOk.code).toBe('embedding_provider_http_error');
    expect(noOk.status).toBe(200);
    // The success-shaped body has no error field, so only the HTTP part is summarized.
    expect(noOk.detail).toBe('HTTP 200');
    expect(noOk.upstreamMessage).toBeUndefined();
    expect(noOk.message).toBe('Embedding provider request failed (HTTP 200): HTTP 200');
  });

  it('stops a multi-batch passage request at the first failing batch', async () => {
    const { fetchImpl, calls } = stubFetch([
      body => echoResponse(body),
      () => ({ ok: false, status: 500, json: async () => ({}) }),
    ]);
    const provider = createGraphEmbeddingProvider({ apiKey: 'key', fetchImpl });
    const texts = Array.from({ length: 33 }, (_, index) => `p-${index}`);

    const error = await captureError(provider.embed(texts, 'passage'));

    expect(error.code).toBe('embedding_provider_http_error');
    expect(error.status).toBe(500);
    expect(calls.map(call => call.texts.length)).toEqual([16, 16]);
  });

  it('rejects every caller sharing a failed query flight and retries on the next call', async () => {
    const { fetchImpl, calls } = stubFetch([
      () => Promise.reject(new Error('boom')),
    ]);
    const provider = createGraphEmbeddingProvider({ apiKey: 'key', fetchImpl });

    const results = await Promise.allSettled([
      provider.embed(['shared query'], 'query'),
      provider.embed(['shared query', 'shared query'], 'query'),
    ]);

    expect(calls).toEqual([{ texts: ['shared query'], taskType: 'RETRIEVAL_QUERY' }]);
    for (const result of results) {
      expect(result.status).toBe('rejected');
      expect((result as PromiseRejectedResult).reason).toMatchObject({
        code: 'embedding_provider_request_failed',
      });
    }
    expect((results[0] as PromiseRejectedResult).reason)
      .toBe((results[1] as PromiseRejectedResult).reason);

    const [values] = await provider.embed(['shared query'], 'query');
    expect(calls).toHaveLength(2);
    expect(values).toHaveLength(DIMENSIONS);
  });

  it('does not cache a query whose batch returned an empty embeddings array', async () => {
    const { fetchImpl, calls } = stubFetch([() => okResponse({ embeddings: [] })]);
    const provider = createGraphEmbeddingProvider({ apiKey: 'key', fetchImpl });

    const error = await captureError(provider.embed(['q-a', 'q-b'], 'query'));
    expect(error.code).toBe('embedding_provider_invalid_response');

    const vectors = await provider.embed(['q-a', 'q-b'], 'query');
    expect(vectors).toHaveLength(2);
    expect(calls).toEqual([
      { texts: ['q-a', 'q-b'], taskType: 'RETRIEVAL_QUERY' },
      { texts: ['q-a', 'q-b'], taskType: 'RETRIEVAL_QUERY' },
    ]);
  });

  it('refuses to construct without a callable fetch dependency', () => {
    expect(() => createGraphEmbeddingProvider({
      apiKey: 'key',
      fetchImpl: 'not a function' as unknown as GraphEmbeddingFetch,
    })).toThrowError(expect.objectContaining({ code: 'embedding_provider_fetch_unavailable' }));
  });
});
