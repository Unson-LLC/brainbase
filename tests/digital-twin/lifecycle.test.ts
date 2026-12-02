import { createServer } from 'node:net';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { startDigitalTwin } from '../../src/testing/digital-twin/index.js';
import { message, seed, slack } from './fixtures.js';

it('binds independent listeners, isolates mutable state and releases the listening port', async () => {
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
    const listener = createServer();
    try {
      const listening = once(listener, 'listening');
      listener.listen(Number(new URL(a.origin).port), '127.0.0.1');
      await listening;
    } finally {
      listener.close();
    }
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
