import { describe, it, expect } from 'vitest';
import { createPersonalMemoryHttpPort } from '../../ui/personal-memory-http-port.js';

function response(status, body) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}

describe('personal memory HTTP port boundaries', () => {
  it('normalizes the base path and sends the custom token header on every GET', async () => {
    const requests = [];
    const item = { id: 'a/b #1', text: 'match' };
    const replies = [
      { items: [item, { id: 'b', text: 'other' }] },
      { item },
      { items: [{ id: 'j' }], total: 2 },
      { counts: { b: 3 } },
    ];
    const port = createPersonalMemoryHttpPort({
      basePath: '/custom/memory///',
      tokenHeader: 'x-test-token',
      token: 'test-token',
      fetcher: async (path, init) => {
        requests.push({ path, init });
        return response(200, { status: 'ok', ...replies.shift() });
      },
    });

    expect(await port.listMemories({ query: 'match' })).toEqual({ status: 'ok', items: [item], nextCursor: null });
    expect(await port.readMemory(item.id)).toEqual({ status: 'ok', item });
    expect(await port.listJudgmentsUsing(item.id, 1)).toEqual({ status: 'ok', items: [{ id: 'j' }], total: 2 });
    expect(await port.countJudgmentsUsing()).toEqual({ status: 'ok', counts: { b: 3 } });
    expect(requests).toEqual([
      '/custom/memory',
      '/custom/memory/a%2Fb%20%231',
      '/custom/memory/a%2Fb%20%231/judgments?limit=1',
      '/custom/memory?view=judgment-counts',
    ].map((path) => ({ path, init: { method: 'GET', headers: { 'x-test-token': 'test-token' } } })));
  });

  it('returns not_found only for a matching 404 response', async () => {
    const port = createPersonalMemoryHttpPort({ fetcher: async () => response(404, { status: 'not_found' }) });
    expect(await port.readMemory('missing')).toEqual({ status: 'not_found' });
  });

  it.each([
    [404, {}, 'http_404'],
    [403, { status: 'not_found' }, 'http_403'],
    [503, { reason: 'offline', error: { code: 'busy' } }, 'offline'],
    [403, { error: { code: 'denied' } }, 'denied'],
    [200, { status: 'ok' }, 'http_200'],
  ])('maps HTTP %i with body %j to unavailable (%s)', async (status, body, reason) => {
    const port = createPersonalMemoryHttpPort({ fetcher: async () => response(status, body) });
    expect(await port.readMemory('a')).toEqual({ status: 'unavailable', reason });
  });

  it.each([200, 502])('keeps HTTP %i as the reason for a non-JSON response', async (status) => {
    const port = createPersonalMemoryHttpPort({
      fetcher: async () => new Response('<html>Unexpected response</html>', { status }),
    });
    expect(await port.listMemories()).toEqual({ status: 'unavailable', reason: `http_${status}` });
  });

  it.each([
    [new Error('offline'), 'offline'],
    ['offline', 'request_failed'],
  ])('handles a rejected request (%s) as unavailable (%s)', async (error, reason) => {
    const port = createPersonalMemoryHttpPort({ fetcher: () => Promise.reject(error) });
    expect(await port.countJudgmentsUsing()).toEqual({ status: 'unavailable', reason });
  });

  it('reports fetch_unavailable without an injected or platform fetcher', async () => {
    // The factory selects its transport synchronously. Restore fetch before yielding.
    const original = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
    let port;
    try {
      delete globalThis.fetch;
      port = createPersonalMemoryHttpPort();
    } finally {
      if (original) Object.defineProperty(globalThis, 'fetch', original);
    }
    expect(await port.readMemory('a')).toEqual({ status: 'unavailable', reason: 'fetch_unavailable' });
  });
});
