import { expect, it, vi } from 'vitest';
import { startDigitalTwin, TwinEgressError } from '../../src/testing/digital-twin/index.js';
import { clientSecret, googleExchange, message, seed, slack } from './fixtures.js';
import { useLoopbackGuard } from './loopback-guard.js';

useLoopbackGuard();

it('rejects all unregistered origins before any fetch and masks credential-bearing requests', async () => {
  const twin = await startDigitalTwin({ seed });
  const original = globalThis.fetch;
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    expect(url.origin).toBe(twin.origin);
    expect(init?.redirect).toBe('manual');
    return original(input, init);
  });
  try {
    for (const url of [twin.origin, 'http://slack.com', 'https://sub.slack.com', 'https://slack.com:444', 'https://other.invalid',
      'http://api.workos.com', 'https://sub.api.workos.com', 'https://api.workos.com:444']) {
      await expect(twin.fetch(new Request(url))).rejects.toBeInstanceOf(TwinEgressError);
    }
    expect(transport).not.toHaveBeenCalled();
    await slack(twin, 'chat.postMessage', { ...message, token: 'body-secret', client_secret: 'extra-secret' });
    await twin.fetch(new Request('https://slack.com/api/auth.test?token=query-secret'));
    await googleExchange(twin);
    expect(twin.requests).toHaveLength(3);
    expect(twin.requests[0].authorization).toBe('[redacted]');
    const log = JSON.stringify(twin.requests);
    for (const secret of ['fixture-slack', 'body-secret', 'extra-secret', 'query-secret', clientSecret]) {
      expect(log).not.toContain(secret);
    }
  } finally {
    transport.mockRestore();
    await twin.close();
  }
});
