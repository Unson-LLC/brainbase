import { connect, createServer, type AddressInfo } from 'node:net';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import type { FaultRule } from '../../src/testing/digital-twin/index.js';
import { multitenantSeed, startDigitalTwin } from '../../src/testing/digital-twin/index.js';
import { reopenReleasedPort } from '../helpers/reopen-released-port.js';
import { message, seed, slack } from './fixtures.js';

async function listenOn(port: number) {
  const listener = createServer();
  const listening = once(listener, 'listening');
  listener.listen(port, '127.0.0.1');
  await listening;
  return listener;
}

/** The port a twin released must be open to a new listener. */
async function expectPortReleased(release: () => Promise<number>) {
  const { port, reopened } = await reopenReleasedPort(release, listenOn);
  try {
    expect((reopened.address() as AddressInfo).port).toBe(port);
  } finally {
    await new Promise(resolve => reopened.close(resolve));
  }
}

it('binds independent listeners, isolates mutable state and releases the listening port', async () => {
  await expectPortReleased(async () => {
    const [a, b] = await Promise.all([startDigitalTwin({ seed, host: '127.0.0.1' }), startDigitalTwin({ seed })]);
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

      await Promise.all([a.close(), a.close()]);
      return Number(new URL(a.origin).port);
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  });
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

it('closes with unfinished connections open and frees the port for a new listener', async () => {
  await expectPortReleased(async () => {
    const twin = await startDigitalTwin({ seed: multitenantSeed() });
    const port = Number(new URL(twin.origin).port);
    // An unfinished request (headers never end) and an idle keep-alive connection.
    const partial = connect(port, '127.0.0.1');
    await once(partial, 'connect');
    partial.write('GET /user_management/users/user_alpha_ceo HTTP/1.1\r\nHost: 127.0.0.1\r\n');
    const idle = connect(port, '127.0.0.1');
    await once(idle, 'connect');
    twin.inject({ provider: 'workos', match: 'users.get', respond: { timeout: true } });
    await expect(fetch(`${twin.origin}/user_management/users/user_alpha_ceo`)).rejects.toThrow();
    const closedSockets = Promise.all([once(partial, 'close'), once(idle, 'close')]);
    await twin.close();
    await closedSockets;
    return port;
  });
});
