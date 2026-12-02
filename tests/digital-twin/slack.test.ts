import { createPublicKey, verify } from 'node:crypto';
import { expect, it } from 'vitest';
import { startDigitalTwin } from '../../src/testing/digital-twin/index.js';
import { authorization, clientSecret, message, redirectUri, seed, slack } from './fixtures.js';

it('reads back a posted Slack message and thread, paginates users and enforces workspace permissions', async () => {
  const twin = await startDigitalTwin({ seed });
  try {
    const { ts } = await (await slack(twin, 'chat.postMessage', message)).json();
    const { ts: reply } = await (await slack(twin, 'chat.postMessage', { ...message, text: 'Fixture reply', thread_ts: ts })).json();
    expect(await (await slack(twin, 'conversations.history?channel=CFIXTURE')).json())
      .toMatchObject({ messages: [{ ts, text: message.text }] });
    expect(await (await slack(twin, `conversations.replies?channel=CFIXTURE&ts=${ts}`)).json())
      .toMatchObject({ messages: [{ ts }, { ts: reply, thread_ts: ts }] });
    expect(await (await slack(twin, 'search.messages?query=reply')).json())
      .toMatchObject({ messages: { total: 1, matches: [{ ts: reply }] } });

    const first = await (await slack(twin, 'users.list?limit=1')).json();
    expect(first.members).toEqual([expect.objectContaining({ id: 'UFIRST' })]);
    const next = first.response_metadata.next_cursor;
    expect(await (await slack(twin, `users.list?limit=1&cursor=${next}`)).json())
      .toMatchObject({ members: [{ id: 'USECOND' }], response_metadata: { next_cursor: '' } });

    expect(await (await slack(twin, 'chat.postMessage', message, 'unknown')).json()).toEqual({ ok: false, error: 'invalid_auth' });
    expect(await (await slack(twin, 'chat.postMessage', message, 'fixture-narrow')).json()).toEqual({ ok: false, error: 'missing_scope' });
    expect(await (await slack(twin, 'chat.postMessage', { ...message, channel: 'COTHER' })).json()).toEqual({ ok: false, error: 'channel_not_found' });
    expect(twin.control.slack.history('COTHER')).toEqual([]);
  } finally {
    await twin.close();
  }
});

it('signs Slack ID tokens with the published JWKS and consumes codes once', async () => {
  const twin = await startDigitalTwin({ seed });
  try {
    const body = { code: 'fixture-oidc', client_id: authorization.clientId, client_secret: clientSecret, redirect_uri: redirectUri };
    const { id_token } = await (await slack(twin, 'openid.connect.token', body)).json();
    const [header, payload, signature] = id_token.split('.');
    const { keys } = await (await twin.fetch('https://slack.com/openid/connect/keys')).json();
    const { kid } = JSON.parse(Buffer.from(header, 'base64url').toString());
    const key = createPublicKey({ key: keys.find((item: { kid: string }) => item.kid === kid), format: 'jwk' });
    expect(verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, 'base64url'))).toBe(true);
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toMatchObject({
      aud: authorization.clientId, iss: 'https://slack.com', sub: 'UFIRST', nonce: 'fixture-nonce',
      iat: Date.parse(seed.clock!.now) / 1000, 'https://slack.com/team_id': 'TFIXTURE',
    });
    expect(await (await slack(twin, 'openid.connect.token', body)).json()).toEqual({ ok: false, error: 'invalid_code' });
  } finally {
    await twin.close();
  }
});
