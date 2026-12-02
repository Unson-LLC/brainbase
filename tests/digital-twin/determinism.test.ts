import { expect, it } from 'vitest';
import { startDigitalTwin } from '../../src/testing/digital-twin/index.js';
import { googleExchange, message, seed, slack } from './fixtures.js';

it('replays the same seed, clock and fault schedule to the same state digest three times', async () => {
  const digests: string[] = [];
  for (let run = 0; run < 3; run += 1) {
    const twin = await startDigitalTwin({ seed });
    try {
      twin.inject({ provider: 'slack', match: 'chat.postMessage', respond: { status: 429, retryAfter: 5 } });
      twin.inject({ provider: 'slack', match: 'users.info', respond: { status: 500 }, times: Infinity });
      expect((await (await slack(twin, 'chat.postMessage', message)).json()).error).toBe('ratelimited');
      twin.advanceClock(5000);
      expect((await (await slack(twin, 'chat.postMessage', message)).json()).ok).toBe(true);
      expect((await (await googleExchange(twin)).json()).access_token).toBeTruthy();
      const digest = twin.state.digest();
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
      digests.push(digest);
    } finally {
      await twin.close();
    }
  }
  expect(new Set(digests).size).toBe(1);
});
