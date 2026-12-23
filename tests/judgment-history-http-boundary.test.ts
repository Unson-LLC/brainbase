import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, it, expect } from 'vitest';
import {
  JUDGMENT_HISTORY_HTTP_VERSION,
  JUDGMENT_HISTORY_HTTP_PREFIX,
  JUDGMENT_HISTORY_FEEDBACK_BODY_LIMIT_BYTES,
  createJudgmentHistoryHttpHandler,
  createJudgmentHistoryHttpReader
} from '../src/judgment-history-http.js';
import {
  JUDGMENT_HISTORY_CONTRACT_VERSION,
  JudgmentHistoryReaderError,
  type JudgmentHistoryCoverage,
  type JudgmentHistoryReader,
  type JudgmentHistorySource
} from '../src/judgment-history.js';

interface FakeRequestInit {
  readonly method?: string;
  readonly url?: string;
  readonly headers?: Record<string, string>;
  readonly chunks?: readonly (string | Buffer)[];
}

function fakeRequest(init: FakeRequestInit = {}): IncomingMessage {
  const stream = Readable.from((init.chunks ?? []).map((chunk) => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))));
  return Object.assign(stream, {
    method: init.method ?? 'GET',
    url: init.url,
    headers: init.headers ?? {}
  }) as unknown as IncomingMessage;
}

interface FakeResponse {
  readonly response: ServerResponse;
  readonly headers: Map<string, unknown>;
  status: () => number;
  ended: () => boolean;
  json: () => any;
}

function fakeResponse(): FakeResponse {
  const headers = new Map<string, unknown>();
  let body: string | null = null;
  const target = {
    statusCode: 200,
    headersSent: false,
    setHeader(name: string, value: unknown) {
      headers.set(name.toLowerCase(), value);
      return target;
    },
    end(chunk?: string) {
      body = chunk ?? '';
      target.headersSent = true;
      return target;
    }
  };
  return {
    response: target as unknown as ServerResponse,
    headers,
    status: () => target.statusCode,
    ended: () => body !== null,
    json: () => (body === null ? undefined : JSON.parse(body))
  };
}

const COVERAGE: JudgmentHistoryCoverage = {
  complete: true,
  storage: 'local',
  reason: null,
  sources: [],
  total: 0
};

interface StubCalls {
  home: unknown[];
  detail: string[];
  batch: (readonly string[])[];
}

function stubReader(overrides: Partial<JudgmentHistoryReader> = {}): { reader: JudgmentHistoryReader; calls: StubCalls } {
  const calls: StubCalls = { home: [], detail: [], batch: [] };
  const reader: JudgmentHistoryReader = {
    async home(query) {
      calls.home.push(query);
      return {
        contract_version: JUDGMENT_HISTORY_CONTRACT_VERSION,
        status: 'available',
        records: [],
        coverage: COVERAGE,
        pagination: { cursor: null, next_cursor: null, limit: 20, has_more: false },
        filters: { period: 'week', project: null, entrypoint: null }
      } as unknown as Awaited<ReturnType<JudgmentHistoryReader['home']>>;
    },
    async detail(recordId) {
      calls.detail.push(recordId);
      return {
        contract_version: JUDGMENT_HISTORY_CONTRACT_VERSION,
        status: 'available',
        record: { record_id: recordId } as never,
        coverage: COVERAGE
      };
    },
    async findByResolutionIds(ids) {
      calls.batch.push(ids);
      return {
        contract_version: JUDGMENT_HISTORY_CONTRACT_VERSION,
        status: 'available',
        records: ids.map(() => null),
        coverage: COVERAGE
      };
    },
    timings: () => null,
    ...overrides
  };
  return { reader, calls };
}

async function run(
  handler: ReturnType<typeof createJudgmentHistoryHttpHandler>,
  init: FakeRequestInit
): Promise<{ handled: boolean; res: FakeResponse }> {
  const res = fakeResponse();
  const handled = await handler(fakeRequest(init), res.response);
  return { handled, res };
}

describe('judgment-history-http exported constants', () => {
  it('pins the version, prefix, and feedback body limit', () => {
    expect(JUDGMENT_HISTORY_HTTP_VERSION).toBe('judgment-history-http.v1');
    expect(JUDGMENT_HISTORY_HTTP_PREFIX).toBe('/api/judgment-history');
    expect(JUDGMENT_HISTORY_FEEDBACK_BODY_LIMIT_BYTES).toBe(64 * 1024);
  });
});

describe('createJudgmentHistoryHttpHandler construction', () => {
  it('rejects a missing or incomplete reader', () => {
    expect(() => createJudgmentHistoryHttpHandler(undefined as never)).toThrow(TypeError);
    expect(() => createJudgmentHistoryHttpHandler({ reader: null as never })).toThrow('reader is required');
    expect(() => createJudgmentHistoryHttpHandler({ reader: { home: async () => ({}) } as never })).toThrow('reader is required');
    expect(() => createJudgmentHistoryHttpHandler({ reader: { detail: async () => ({}) } as never })).toThrow('reader is required');
  });
});

describe('createJudgmentHistoryHttpHandler path matching', () => {
  it('returns false and writes nothing for paths outside its base path', async () => {
    const { reader, calls } = stubReader();
    const handler = createJudgmentHistoryHttpHandler({ reader });
    for (const url of ['/', '/api/other', '/api/judgment-history', '/api/judgment-history/', '/api/judgment-history/home/extra', '/api/judgment-history/records/', '/api/judgment-history/records/a/b', '/api/judgment-historyx/home']) {
      const { handled, res } = await run(handler, { url });
      expect(handled, url).toBe(false);
      expect(res.ended(), url).toBe(false);
    }
    expect(calls.home).toHaveLength(0);
    expect(calls.detail).toHaveLength(0);
  });

  it('treats a missing request url as the root path', async () => {
    const { reader } = stubReader();
    const { handled } = await run(createJudgmentHistoryHttpHandler({ reader }), {});
    expect(handled).toBe(false);
  });

  it('serves the home route and ignores trailing slashes on a custom base path', async () => {
    const { reader, calls } = stubReader();
    const handler = createJudgmentHistoryHttpHandler({ reader, basePath: '/custom/history///' });
    const { handled, res } = await run(handler, { url: '/custom/history/home?period=all&limit=5' });
    expect(handled).toBe(true);
    expect(res.status()).toBe(200);
    expect(res.json().contract_version).toBe(JUDGMENT_HISTORY_CONTRACT_VERSION);
    expect(calls.home).toEqual([{ period: 'all', limit: 5 }]);
    expect(String(res.headers.get('server-timing'))).toMatch(/^total;dur=\d+\.\d, order;desc="newest-first"$/u);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');

    const defaultPath = await run(handler, { url: '/api/judgment-history/home' });
    expect(defaultPath.handled).toBe(false);
  });

  it('decodes percent-encoded record ids and rejects malformed encoding with 400', async () => {
    const { reader, calls } = stubReader();
    const handler = createJudgmentHistoryHttpHandler({ reader });
    const ok = await run(handler, { url: '/api/judgment-history/records/rec%3A1' });
    expect(ok.handled).toBe(true);
    expect(ok.res.status()).toBe(200);
    expect(calls.detail).toEqual(['rec:1']);

    const bad = await run(handler, { url: '/api/judgment-history/records/%E0%A4%A' });
    expect(bad.handled).toBe(true);
    expect(bad.res.status()).toBe(400);
    expect(bad.res.json()).toEqual({ error: { code: 'invalid_record_id', message: 'record_id is not valid percent-encoding' } });
    expect(bad.res.headers.has('server-timing')).toBe(true);
    expect(calls.detail).toEqual(['rec:1']);
  });
});

describe('createJudgmentHistoryHttpHandler GET routes', () => {
  it('rejects non-GET methods on read routes with 405', async () => {
    const { reader, calls } = stubReader();
    const handler = createJudgmentHistoryHttpHandler({ reader });
    for (const url of ['/api/judgment-history/home', '/api/judgment-history/records/r1', '/api/judgment-history/resolutions?id=a']) {
      const { res } = await run(handler, { method: 'POST', url });
      expect(res.status(), url).toBe(405);
      expect(res.json().error.code, url).toBe('method_not_allowed');
    }
    expect(calls.home.length + calls.detail.length + calls.batch.length).toBe(0);
  });

  it('rejects unknown and invalid home query parameters before reading', async () => {
    const { reader, calls } = stubReader();
    const handler = createJudgmentHistoryHttpHandler({ reader });
    const cases: [string, string][] = [
      ['?owner=me', 'unknown_query'],
      ['?period=year', 'invalid_period'],
      ['?entrypoint=nope', 'invalid_entrypoint'],
      ['?limit=-1', 'invalid_limit'],
      ['?limit=1.5', 'invalid_limit'],
      ['?limit=', 'invalid_limit']
    ];
    for (const [query, code] of cases) {
      const { res } = await run(handler, { url: `/api/judgment-history/home${query}` });
      expect(res.status(), query).toBe(400);
      expect(res.json().error.code, query).toBe(code);
    }
    expect(calls.home).toHaveLength(0);
  });

  it('passes only supplied home query parameters to the reader', async () => {
    const { reader, calls } = stubReader();
    const handler = createJudgmentHistoryHttpHandler({ reader });
    await run(handler, { url: '/api/judgment-history/home' });
    await run(handler, { url: '/api/judgment-history/home?period=past30days&project=p1&cursor=c1&limit=10' });
    expect(calls.home).toEqual([{}, { period: 'past30days', project: 'p1', cursor: 'c1', limit: 10 }]);
  });

  it('maps detail results: unavailable is 200, available without a record is 404', async () => {
    const unavailable = stubReader({
      detail: async () => ({ contract_version: JUDGMENT_HISTORY_CONTRACT_VERSION, status: 'unavailable', record: null, coverage: COVERAGE })
    });
    const u = await run(createJudgmentHistoryHttpHandler({ reader: unavailable.reader }), { url: '/api/judgment-history/records/r1' });
    expect(u.res.status()).toBe(200);
    expect(u.res.json().status).toBe('unavailable');

    const missing = stubReader({
      detail: async () => ({ contract_version: JUDGMENT_HISTORY_CONTRACT_VERSION, status: 'available', record: null, coverage: COVERAGE })
    });
    const m = await run(createJudgmentHistoryHttpHandler({ reader: missing.reader }), { url: '/api/judgment-history/records/r1' });
    expect(m.res.status()).toBe(404);
    expect(m.res.json().error.code).toBe('judgment_history_not_found');
  });

  it('validates resolution ids and reports 501 when the reader has no batch lookup', async () => {
    const { reader, calls } = stubReader();
    const handler = createJudgmentHistoryHttpHandler({ reader });
    const ok = await run(handler, { url: '/api/judgment-history/resolutions?id=a&id=b' });
    expect(ok.res.status()).toBe(200);
    expect(calls.batch).toEqual([['a', 'b']]);

    const none = await run(handler, { url: '/api/judgment-history/resolutions' });
    expect(none.res.status()).toBe(400);
    expect(none.res.json().error.code).toBe('invalid_resolution_ids');

    const tooMany = await run(handler, { url: `/api/judgment-history/resolutions?${Array.from({ length: 101 }, (_, i) => `id=r${i}`).join('&')}` });
    expect(tooMany.res.status()).toBe(400);
    expect(tooMany.res.json().error.code).toBe('invalid_resolution_ids');

    const unknown = await run(handler, { url: '/api/judgment-history/resolutions?id=a&x=1' });
    expect(unknown.res.status()).toBe(400);
    expect(unknown.res.json().error.code).toBe('unknown_query');
    expect(calls.batch).toHaveLength(1);

    const noBatch = stubReader({ findByResolutionIds: undefined as never });
    const nb = await run(createJudgmentHistoryHttpHandler({ reader: noBatch.reader }), { url: '/api/judgment-history/resolutions?id=a' });
    expect(nb.res.status()).toBe(501);
    expect(nb.res.json().error.code).toBe('resolution_batch_unavailable');
  });

  it('keeps statusCode/code from reader errors and turns other throws into 500', async () => {
    const typed = stubReader({
      home: async () => { throw new JudgmentHistoryReaderError(403, 'project_scope_forbidden', 'outside scope'); }
    });
    const t = await run(createJudgmentHistoryHttpHandler({ reader: typed.reader }), { url: '/api/judgment-history/home' });
    expect(t.res.status()).toBe(403);
    expect(t.res.json()).toEqual({ error: { code: 'project_scope_forbidden', message: 'outside scope' } });

    const plain = stubReader({ home: async () => { throw new Error('disk gone'); } });
    const p = await run(createJudgmentHistoryHttpHandler({ reader: plain.reader }), { url: '/api/judgment-history/home' });
    expect(p.res.status()).toBe(500);
    expect(p.res.json()).toEqual({ error: { code: 'judgment_history_failed', message: 'disk gone' } });

    const nonError = stubReader({ home: async () => { throw 'boom'; } });
    const n = await run(createJudgmentHistoryHttpHandler({ reader: nonError.reader }), { url: '/api/judgment-history/home' });
    expect(n.res.status()).toBe(500);
    expect(n.res.json().error.message).toBe('Judgment history read failed');
  });

  it('uses request-scoped timings for Server-Timing and never falls back to reader.timings()', async () => {
    let stubTimingsCalls = 0;
    const stub = stubReader({
      timings: () => {
        stubTimingsCalls += 1;
        return { total_ms: 3, journal_ms: 1.25, page_ms: 0.5, cache_hits: 2, cache_misses: 1, parallel_limit: 4, scanned_files: 3 };
      }
    });
    const s = await run(createJudgmentHistoryHttpHandler({ reader: stub.reader }), { url: '/api/judgment-history/home' });
    expect(String(s.res.headers.get('server-timing'))).not.toContain('journal;');
    expect(stubTimingsCalls).toBe(0);

    const reader = createJudgmentHistoryHttpReader({
      source: {
        storage: 'local',
        read: async () => ({
          status: 'available',
          records: [],
          coverage: COVERAGE,
          timings: { total_ms: 3, journal_ms: 1.25, page_ms: 0, cache_hits: 2, cache_misses: 1, parallel_limit: 4, scanned_files: 3 }
        })
      }
    });
    const { res } = await run(createJudgmentHistoryHttpHandler({ reader }), { url: '/api/judgment-history/home' });
    const header = String(res.headers.get('server-timing'));
    expect(header).toContain('journal;dur=1.3');
    expect(header).toMatch(/page;dur=\d+\.\d/u);
    expect(header).toContain('cache;desc="hits=2,misses=1"');
    expect(header).toContain('parallel;desc="4"');
  });
});

describe('createJudgmentHistoryHttpHandler feedback route', () => {
  const feedbackUrl = '/api/judgment-history/feedback';
  const jsonHeaders = { 'content-type': 'application/json' };

  it('requires POST, a write guard, and a writer, in that order', async () => {
    const { reader } = stubReader();
    const get = await run(createJudgmentHistoryHttpHandler({ reader }), { method: 'GET', url: feedbackUrl });
    expect(get.res.status()).toBe(405);

    const noGuard = await run(createJudgmentHistoryHttpHandler({ reader, writeFeedback: async () => { throw new Error('unreached'); } }), { method: 'POST', url: feedbackUrl });
    expect(noGuard.res.status()).toBe(403);
    expect(noGuard.res.json().error.code).toBe('feedback_write_unconfigured');

    const noWriter = await run(createJudgmentHistoryHttpHandler({ reader, assertWriteAllowed: () => undefined }), { method: 'POST', url: feedbackUrl });
    expect(noWriter.res.status()).toBe(503);
    expect(noWriter.res.json().error.code).toBe('feedback_write_unavailable');
  });

  it('stops before reading the body when the write guard rejects', async () => {
    const { reader } = stubReader();
    let written = 0;
    const handler = createJudgmentHistoryHttpHandler({
      reader,
      assertWriteAllowed: () => { throw Object.assign(new Error('not allowed'), { statusCode: 403, code: 'write_forbidden' }); },
      writeFeedback: async () => { written += 1; throw new Error('unreached'); }
    });
    const { res } = await run(handler, { method: 'POST', url: feedbackUrl, headers: jsonHeaders, chunks: ['{}'] });
    expect(res.status()).toBe(403);
    expect(res.json().error.code).toBe('write_forbidden');
    expect(written).toBe(0);
  });

  function feedbackHandler(): { handler: ReturnType<typeof createJudgmentHistoryHttpHandler>; inputs: unknown[] } {
    const { reader } = stubReader();
    const inputs: unknown[] = [];
    const handler = createJudgmentHistoryHttpHandler({
      reader,
      assertWriteAllowed: async () => undefined,
      writeFeedback: async (input) => {
        inputs.push(input);
        return { status: 'recorded', created: true, event: { event_id: 'e1' } } as never;
      }
    });
    return { handler, inputs };
  }

  it('rejects a body over the limit with 413 without calling the writer', async () => {
    const { handler, inputs } = feedbackHandler();
    const oversized = Buffer.alloc(JUDGMENT_HISTORY_FEEDBACK_BODY_LIMIT_BYTES + 1, 0x20);
    const { res } = await run(handler, { method: 'POST', url: feedbackUrl, headers: jsonHeaders, chunks: [oversized] });
    expect(res.status()).toBe(413);
    expect(res.json().error.code).toBe('payload_too_large');
    expect(inputs).toHaveLength(0);
  });

  it('accepts a body exactly at the limit', async () => {
    const { handler, inputs } = feedbackHandler();
    const prefix = '{"summary":"';
    const suffix = '"}';
    const filler = 'x'.repeat(JUDGMENT_HISTORY_FEEDBACK_BODY_LIMIT_BYTES - prefix.length - suffix.length);
    const body = `${prefix}${filler}${suffix}`;
    expect(Buffer.byteLength(body)).toBe(JUDGMENT_HISTORY_FEEDBACK_BODY_LIMIT_BYTES);
    const { res } = await run(handler, { method: 'POST', url: feedbackUrl, headers: jsonHeaders, chunks: [body.slice(0, 1000), body.slice(1000)] });
    expect(res.status()).toBe(201);
    expect(inputs).toHaveLength(1);
  });

  it('rejects a non-JSON content type with 415', async () => {
    const { handler, inputs } = feedbackHandler();
    const { res } = await run(handler, { method: 'POST', url: feedbackUrl, headers: { 'content-type': 'text/plain' }, chunks: ['{}'] });
    expect(res.status()).toBe(415);
    expect(res.json().error.code).toBe('unsupported_media_type');
    expect(inputs).toHaveLength(0);
  });

  it('answers 400 invalid_json for malformed JSON and for non-object JSON', async () => {
    for (const body of ['{"summary":', 'not json', '[]', 'null', '"text"', '42']) {
      const { handler, inputs } = feedbackHandler();
      const { res } = await run(handler, { method: 'POST', url: feedbackUrl, headers: jsonHeaders, chunks: [body] });
      expect(res.status(), body).toBe(400);
      expect(res.json().error.code, body).toBe('invalid_json');
      expect(inputs, body).toHaveLength(0);
    }
  });

  it('writes 201 for a created event and 200 for a replayed one', async () => {
    const created = feedbackHandler();
    const first = await run(created.handler, { method: 'POST', url: feedbackUrl, headers: { 'content-type': 'application/json; charset=utf-8' }, chunks: ['{"summary":"ok"}'] });
    expect(first.res.status()).toBe(201);
    expect(first.res.json()).toEqual({ status: 'recorded', saved: true, created: true, feedback_event: { event_id: 'e1' }, event_id: 'e1' });
    expect(created.inputs).toEqual([{ summary: 'ok' }]);

    const { reader } = stubReader();
    const replay = createJudgmentHistoryHttpHandler({
      reader,
      assertWriteAllowed: () => undefined,
      writeFeedback: async () => ({ status: 'recorded', created: false, event: { event_id: 'e1' } }) as never
    });
    const second = await run(replay, { method: 'POST', url: feedbackUrl, headers: jsonHeaders, chunks: ['{}'] });
    expect(second.res.status()).toBe(200);
    expect(second.res.json().created).toBe(false);
  });
});

describe('createJudgmentHistoryHttpReader boundaries', () => {
  function source(snapshot: Awaited<ReturnType<JudgmentHistorySource['read']>>): JudgmentHistorySource {
    return { storage: 'local', read: async () => snapshot };
  }

  it('requires a source with a read function', () => {
    expect(() => createJudgmentHistoryHttpReader(undefined as never)).toThrow('source is required');
    expect(() => createJudgmentHistoryHttpReader({ source: {} as never })).toThrow('source is required');
  });

  it('rejects invalid query values before touching the source', async () => {
    let reads = 0;
    const reader = createJudgmentHistoryHttpReader({
      source: { storage: 'local', read: async () => { reads += 1; return { status: 'available', records: [], coverage: COVERAGE }; } }
    });
    await expect(reader.home({ period: 'year' as never })).rejects.toMatchObject({ statusCode: 400, code: 'invalid_period' });
    await expect(reader.home({ limit: 0 })).rejects.toMatchObject({ statusCode: 400, code: 'invalid_limit' });
    await expect(reader.home({ limit: 101 })).rejects.toMatchObject({ statusCode: 400, code: 'invalid_limit' });
    await expect(reader.findByResolutionIds([])).rejects.toMatchObject({ statusCode: 400, code: 'invalid_resolution_ids' });
    await expect(reader.findByResolutionIds(Array.from({ length: 101 }, (_, i) => `r${i}`))).rejects.toMatchObject({ statusCode: 400, code: 'invalid_resolution_ids' });
    expect(reads).toBe(0);
  });

  it('returns unavailable shapes without records when the source is unavailable', async () => {
    const unavailableCoverage: JudgmentHistoryCoverage = { ...COVERAGE, complete: false, reason: 'source_missing', total: null };
    const reader = createJudgmentHistoryHttpReader({
      source: source({ status: 'unavailable', records: null, coverage: unavailableCoverage })
    });
    const home = await reader.home();
    expect(home.status).toBe('unavailable');
    expect(home.records).toBeNull();
    expect(home.pagination.has_more).toBe(false);

    const detail = await reader.detail('r1');
    expect(detail).toMatchObject({ status: 'unavailable', record: null });

    const batch = await reader.findByResolutionIds(['a', 'b']);
    expect(batch.records).toEqual([null, null]);
    expect(reader.timings()).not.toBeNull();
  });

  it('denies a project outside the trusted scope with 403', async () => {
    const reader = createJudgmentHistoryHttpReader({
      source: source({ status: 'available', records: [], coverage: COVERAGE }),
      authorizeProject: (project) => project === 'allowed'
    });
    await expect(reader.home({ project: 'other' })).rejects.toMatchObject({ statusCode: 403, code: 'project_scope_forbidden' });
    await expect(reader.home({ project: 'allowed' })).resolves.toMatchObject({ status: 'available', records: [] });
  });

  it('propagates source read failures through the HTTP handler as 500', async () => {
    const reader = createJudgmentHistoryHttpReader({
      source: { storage: 'local', read: async () => { throw new Error('source read failed'); } }
    });
    const { res } = await run(createJudgmentHistoryHttpHandler({ reader }), { url: '/api/judgment-history/home' });
    expect(res.status()).toBe(500);
    expect(res.json()).toEqual({ error: { code: 'judgment_history_failed', message: 'source read failed' } });
  });
});
