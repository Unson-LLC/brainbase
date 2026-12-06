import { Server } from 'node:http';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import type { FaultRule } from '../../src/testing/digital-twin/index.js';
import { startDigitalTwin } from '../../src/testing/digital-twin/index.js';
import { message, seed, slack } from './fixtures.js';

// Observe the Twin's own http.Server instead of re-binding its port: on shared runners another process may
// take the ephemeral port between our close and a re-listen, so port probing cannot prove this listener released it.
// The spy is on the shared prototype, so it also sees servers when Vitest reuses the module graph (isolate: false).
function serverFor(servers: unknown[], origin: string) {
  const port = Number(new URL(origin).port);
  const matches = servers.filter((server): server is Server => server instanceof Server).filter(server => {
    const address = server.address();
    return address !== null && typeof address !== 'string' && address.port === port;
  });
  expect(matches).toHaveLength(1);
  return matches[0];
}

it('binds independent listeners, isolates mutable state and releases the listening port', async () => {
  const listen = vi.spyOn(Server.prototype, 'listen');
  const listened: unknown[] = [];
  const [a, b] = await Promise.all([startDigitalTwin({ seed, host: '127.0.0.1' }), startDigitalTwin({ seed })])
    .finally(() => {
      listened.push(...listen.mock.contexts);
      listen.mockRestore();
    });
  try {
    expect(a.origin).not.toBe(b.origin);
    expect(a.nonce).not.toBe(b.nonce);
    const [first, second] = await Promise.all([
      slack(a, 'chat.postMessage', message),
      slack(b, 'chat.postMessage', { ...message, text: 'Independent content' }),
    ]);
    expect((await first.json()).ts).toBe((await second.json()).ts);
    expect(a.control.slack.history(message.channel).map(message => message.text)).toEqual(['Fixture message']);
    expect(b.control.slack.history(message.channel).map(message => message.text)).toEqual(['Independent content']);
    expect(seed.slack!.workspaces[0].channels[0].messages).toBeUndefined();

    const [serverA, serverB] = [serverFor(listened, a.origin), serverFor(listened, b.origin)];
    expect(serverA).not.toBe(serverB);
    expect(serverA.listening).toBe(true);
    const closed = once(serverA, 'close');
    await Promise.all([a.close(), a.close()]);
    await closed;
    expect(serverA.listening).toBe(false);
    expect(serverA.address()).toBeNull();
    expect(serverB.listening).toBe(true);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

it('requires each instance nonce for all control routes', async () => {
  const twin = await startDigitalTwin({ seed });
  try {
    const controls = [
      ['seed', 'POST', {}], ['faults', 'POST', { provider: 'slack', match: 'chat.postMessage', respond: { status: 500 } }],
      ['state', 'GET'], ['reset', 'POST', {}],
    ] as const;
    for (const [path, method, body] of controls) {
      const url = `${twin.origin}/__twin/${path}`;
      const options = { method, body: JSON.stringify(body) };
      expect((await fetch(url, options)).status).toBe(403);
      expect((await fetch(url, { ...options, headers: { 'x-twin-nonce': 'wrong' } })).status).toBe(403);
      expect((await fetch(url, { ...options, headers: { 'x-twin-nonce': twin.nonce } })).status).toBe(200);
    }
    expect((await (await slack(twin, 'auth.test')).json()).ok).toBe(true);
  } finally {
    await twin.close();
  }
});

it('rejects malformed fault rules through HTTP and direct injection without changing state', async () => {
  const twin = await startDigitalTwin({ seed });
  try {
    const rule = { provider: 'slack', match: 'chat.postMessage', respond: { status: 500 } };
    const install = (body: object) => fetch(`${twin.origin}/__twin/faults`, {
      method: 'POST', headers: { 'x-twin-nonce': twin.nonce, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    for (const invalid of [
      { ...rule, provider: 'unknown' },
      { ...rule, match: '' },
      { ...rule, respond: undefined },
      { ...rule, respond: null },
      { ...rule, respond: { status: 429 } },
      { ...rule, respond: { status: 429, retryAfter: -1 } },
      { ...rule, respond: { status: 500, slackError: 'invalid_auth' } },
      { ...rule, respond: { slackError: '' } },
      { ...rule, respond: { duplicateIds: true } },
      { ...rule, times: 0 },
    ]) {
      const response = await install(invalid);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'invalid_request' });
      expect(() => twin.inject(invalid as FaultRule)).toThrow();
    }
    expect(twin.state.snapshot().faults).toEqual([]);
    expect((await install(rule)).status).toBe(200);
    expect((await slack(twin, 'chat.postMessage', message)).status).toBe(500);
  } finally {
    await twin.close();
  }
});
