import { expect, it } from 'vitest';
import { PRINCIPALS, WORKOS_TWIN_CLIENT as client, multitenantSeed, startDigitalTwin } from '../../src/testing/digital-twin/index.js';
import { googleExchange, message, seed, slack } from './fixtures.js';
import { useLoopbackGuard } from './loopback-guard.js';

useLoopbackGuard();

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

it('replays the WorkOS flows to the same semantic digest, leaving out signatures and ports', async () => {
  const digests: string[] = [];
  const tokens: string[] = [];
  for (let run = 0; run < 3; run += 1) {
    const twin = await startDigitalTwin({ seed: multitenantSeed() });
    try {
      const post = (path: string, body: object, key?: string) => twin.fetch(`https://api.workos.com${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({ client_id: client.id, ...body }),
      });
      twin.inject({ provider: 'workos', match: 'authenticate.authorization_code', respond: { status: 429, retryAfter: 5 } });
      const code = twin.control.workos.authorize({ clientId: client.id, redirectUri: client.redirectUris[0], userId: PRINCIPALS['alpha.ceo'].id });
      const exchange = () => post('/user_management/authenticate', { client_secret: client.apiKey, grant_type: 'authorization_code', code });
      expect((await exchange()).status).toBe(429);
      twin.advanceClock(5000);
      const session = await (await exchange()).json() as { access_token: string; refresh_token: string };
      tokens.push(session.access_token);
      const device = await (await post('/user_management/authorize/device', {})).json() as { device_code: string; user_code: string };
      const poll = () => post('/user_management/authenticate', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: device.device_code });
      expect((await poll()).status).toBe(400);
      expect((await poll()).status).toBe(400);
      twin.control.workos.approveDevice(device.user_code, PRINCIPALS['beta.member'].id);
      expect((await poll()).status).toBe(200);
      twin.control.workos.issueBotToken(PRINCIPALS['gamma.bot'].id);
      const sid = JSON.parse(Buffer.from(session.access_token.split('.')[1], 'base64url').toString()).sid;
      expect((await post('/user_management/sessions/revoke', { session_id: sid }, client.apiKey)).status).toBe(200);
      const snapshot = JSON.stringify(twin.state.snapshot());
      expect(snapshot).not.toContain(twin.origin);
      expect(snapshot).not.toContain(session.access_token.split('.')[2]);
      digests.push(twin.state.digest());
    } finally {
      await twin.close();
    }
  }
  expect(new Set(digests).size).toBe(1);
  expect(new Set(tokens).size).toBe(3);
});
