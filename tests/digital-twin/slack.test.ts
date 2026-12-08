import { createPublicKey, verify } from 'node:crypto';
import { expect, it } from 'vitest';
import { startDigitalTwin } from '../../src/testing/digital-twin/index.js';
import { authorization, clientSecret, message, redirectUri, seed, slack } from './fixtures.js';
import { useLoopbackGuard } from './loopback-guard.js';

useLoopbackGuard();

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
    expect(await (await slack(twin, 'chat.postMessage', message, 'fixture-narrow')).json()).toEqual({ ok: false, error: 'missing_scope', needed: 'chat:write', provided: '' });
    expect(await (await slack(twin, 'chat.postMessage', { ...message, channel: 'COTHER' })).json()).toEqual({ ok: false, error: 'channel_not_found' });
    expect(twin.control.slack.history('COTHER')).toEqual([]);
  } finally {
    await twin.close();
  }
});

it('opens one workspace-local DM and reads its history and replies through either ID', async () => {
  const twin = await startDigitalTwin({ seed });
  try {
    const userId = 'UFIRST';
    const dmId = 'DUFIRST';
    const postTo = (channel: string, thread_ts?: string) =>
      slack(twin, 'chat.postMessage', { ...message, channel, thread_ts });
    const posted = await (await postTo(userId)).json();
    expect(posted).toMatchObject({ ok: true, channel: dmId });
    const reply = await (await postTo(dmId, posted.ts)).json();
    expect(reply).toMatchObject({ ok: true, channel: dmId });

    const history = async (channel: string) =>
      (await slack(twin, `conversations.history?channel=${channel}`)).json();
    const replies = async (channel: string) =>
      (await slack(twin, `conversations.replies?channel=${channel}&ts=${posted.ts}`)).json();
    const readback = await history(userId);
    expect(readback).toMatchObject({ ok: true, messages: [{ ts: posted.ts, text: message.text }] });
    expect(await history(dmId)).toEqual(readback);
    const thread = await replies(userId);
    expect(thread).toMatchObject({ ok: true, messages: [{ ts: posted.ts }, { ts: reply.ts, thread_ts: posted.ts }] });
    expect(await replies(dmId)).toEqual(thread);

    for (const unknown of ['UOTHER', 'UUNKNOWN']) {
      const notFound = { ok: false, error: 'channel_not_found' };
      expect(await (await postTo(unknown)).json()).toEqual(notFound);
      expect(await history(unknown)).toEqual(notFound);
      expect(await replies(unknown)).toEqual(notFound);
    }
    expect(twin.state.snapshot().seed.slack?.workspaces[0].channels.map(channel => channel.id)).toEqual(['CFIXTURE', dmId]);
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
