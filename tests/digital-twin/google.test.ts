import { expect, it } from 'vitest';
import { startDigitalTwin } from '../../src/testing/digital-twin/index.js';
import { authorization, google, googleExchange, googleToken, seed } from './fixtures.js';
import { useLoopbackGuard } from './loopback-guard.js';

useLoopbackGuard();

const inbox = 'gmail.googleapis.com/gmail/v1/users/me';
const userinfo = 'openidconnect.googleapis.com/v1/userinfo';

it('consumes codes once, expires and revokes access, and issues fresh credentials', async () => {
  const twin = await startDigitalTwin({ seed });
  try {
    const code = twin.control.google.authorize(authorization);
    const granted = await (await googleExchange(twin, code)).json();
    expect((await googleExchange(twin, code)).status).toBe(400);
    const refresh = () => googleToken(twin, { grant_type: 'refresh_token', refresh_token: granted.refresh_token });

    const ok = await google(twin, userinfo, granted.access_token);
    expect(ok.status).toBe(200);
    twin.advanceClock(granted.expires_in * 1000);
    const expired = await google(twin, userinfo, granted.access_token);
    expect(expired.status).toBe(401);
    expect(await expired.json()).toEqual({
      error: { code: 401, message: 'Request had invalid authentication credentials.', status: 'UNAUTHENTICATED' },
    });

    const { access_token } = await (await refresh()).json();
    twin.control.google.expireAccess(access_token);
    expect((await google(twin, userinfo, access_token)).status).toBe(401);
    const live = await (await refresh()).json();
    twin.control.google.revoke(granted.refresh_token);
    const revoked = await refresh();
    expect(revoked.status).toBe(400);
    expect(await revoked.json()).toEqual({ error: 'invalid_grant' });
    expect((await google(twin, userinfo, live.access_token)).status).toBe(401);

    const reissued = await (await googleExchange(twin)).json();
    expect((await google(twin, userinfo, reissued.access_token)).status).toBe(200);
  } finally {
    await twin.close();
  }
});

it('stores drafts with mailbox isolation and supports paginated readback', async () => {
  const twin = await startDigitalTwin({ seed });
  try {
    const { access_token: token } = await (await googleExchange(twin)).json();
    const raw = Buffer.from('Subject: Fixture mail\r\n\r\nFixture body').toString('base64url');
    const draft = await (await google(twin, `${inbox}/drafts`, token, 'POST', { message: { raw } })).json();
    const first = await (await google(twin, `${inbox}/messages?maxResults=1`, token)).json();
    const next = await (await google(twin, `${inbox}/messages?maxResults=1&pageToken=${first.nextPageToken}`, token)).json();
    const ids = [...first.messages, ...next.messages].map(item => item.id);
    expect(ids).toEqual(expect.arrayContaining(['fixture-message', draft.message.id]));
    expect(await (await google(twin, `${inbox}/messages/${draft.message.id}?format=raw`, token)).json()).toMatchObject({ raw, labelIds: ['DRAFT'] });
    expect((await google(twin, inbox.replace('/me', '/other') + '/messages', token)).status).toBe(404);
  } finally {
    await twin.close();
  }
});
