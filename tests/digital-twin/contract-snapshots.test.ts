import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { PRINCIPALS, WORKOS_TWIN_CLIENT, multitenantSeed, startDigitalTwin } from '../../src/testing/digital-twin/index.js';
import type { DigitalTwin, MeetingProvider } from '../../src/testing/digital-twin/index.js';
import { digest } from '../../src/testing/digital-twin/state.js';
import { authorization, calendarEvent, clientSecret, google, googleExchange, googleToken, message, now, redirectUri, seed, slack } from './fixtures.js';

type Shape = string | [Shape] | { [key: string]: Shape };
interface Contract {
  schema: string;
  provider: string;
  method: string;
  source: string;
  source_url: string;
  captured_at: string;
  masking: string;
  request: { content_type: string; required: string[] };
  responses: Record<string, { shape: Shape; headers?: string[]; wire?: 'text' }>;
  sha256: string;
}

const root = resolve(import.meta.dirname, '../../contracts/digital-twin');
const providers = ['slack', 'google', 'tactiq', 'plaud', 'workos'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function matches(value: unknown, shape: Shape, location: string) {
  if (Array.isArray(shape)) {
    expect(Array.isArray(value), location).toBe(true);
    (value as unknown[]).forEach((item, index) => matches(item, shape[0], `${location}[${index}]`));
  } else if (typeof shape === 'object') {
    if ('json' in shape) {
      expect(typeof value, location).toBe('string');
      matches(JSON.parse(value as string), shape.json, `${location} (JSON)`);
      return;
    }
    expect(isRecord(value), location).toBe(true);
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      expect(Object.hasOwn(shape, key) || Object.hasOwn(shape, `${key}?`), `${location} unexpected field ${key}`).toBe(true);
    }
    for (const [key, child] of Object.entries(shape)) {
      const optional = key.endsWith('?');
      const name = optional ? key.slice(0, -1) : key;
      if (optional && !Object.hasOwn(record, name)) continue;
      expect(Object.hasOwn(record, name), `${location} missing field ${name}`).toBe(true);
      matches(record[name], child, `${location}.${name}`);
    }
  } else if (shape.startsWith('enum:')) {
    expect(shape.slice(5).split('|'), location).toContain(value);
  } else if (shape.startsWith('string:/')) {
    expect(typeof value, location).toBe('string');
    expect(value, location).toMatch(new RegExp(shape.slice(8, -1)));
  } else if (shape.startsWith('literal:')) {
    expect(value, location).toEqual(JSON.parse(shape.slice(8)));
  } else if (shape === 'empty') {
    expect(value, location).toBe('');
  } else if (shape === 'true' || shape === 'false') {
    expect(value, location).toBe(shape === 'true');
  } else if (value === null) {
    expect(shape.split('|'), location).toContain('null');
  } else if (shape === 'object') {
    expect(isRecord(value), location).toBe(true);
  } else {
    expect(shape.split('|'), location).toContain(typeof value);
  }
}

type Check = (method: string, response: Promise<Response>, variant?: string) => Promise<unknown>;
type Exercise = (twin: DigitalTwin, check: Check) => Promise<void>;

const slackContracts: Exercise = async (twin, check) => {
  const posted = await check('chat.postMessage', slack(twin, 'chat.postMessage', message)) as { ts: string };
  const dm = await check('chat.postMessage', slack(twin, 'chat.postMessage', { ...message, channel: 'UFIRST' }));
  expect(dm).toMatchObject({ channel: 'DUFIRST' });
  for (const [error, token, channel] of [
    ['invalid_auth', 'unknown', message.channel], ['missing_scope', 'fixture-narrow', message.channel],
    ['channel_not_found', 'fixture-slack', 'COTHER'],
  ]) {
    await check('chat.postMessage', slack(twin, 'chat.postMessage', { ...message, channel }, token), `200:${error}`);
  }
  for (const [variant, respond] of [
    ['429', { status: 429, retryAfter: 11 }], ['500', { status: 500 }], ['200:slackError', { slackError: 'not_in_channel' }],
  ] as const) {
    twin.inject({ provider: 'slack', match: 'chat.postMessage', respond });
    await check('chat.postMessage', slack(twin, 'chat.postMessage', message), variant);
  }
  for (const endpoint of ['conversations.history?channel=CFIXTURE', `conversations.replies?channel=CFIXTURE&ts=${posted.ts}`,
    'search.messages?query=fixture', 'users.list?limit=1', 'users.info?user=UFIRST', 'auth.test', 'openid.connect.userInfo']) {
    await check(endpoint.split('?')[0], slack(twin, endpoint));
  }
  for (const [method, code] of [['openid.connect.token', 'fixture-oidc'], ['oauth.v2.access', 'fixture-oauth']]) {
    const body = new URLSearchParams({ code, client_id: authorization.clientId, client_secret: clientSecret, redirect_uri: redirectUri });
    await check(method, twin.fetch(`https://slack.com/api/${method}`, { method: 'POST', body }));
  }
  await check('openid.connect.keys', twin.fetch('https://slack.com/openid/connect/keys'));
};

const googleContracts: Exercise = async (twin, check) => {
  const grant = await check('token.authorization_code', googleExchange(twin)) as { access_token: string; refresh_token: string };
  const refresh = () => googleToken(twin, { grant_type: 'refresh_token', refresh_token: grant.refresh_token });
  await check('token.refresh_token', refresh());
  const get = (url: string) => google(twin, url, grant.access_token);
  const userinfo = 'openidconnect.googleapis.com/v1/userinfo';
  await check('userinfo', get(userinfo));
  for (const respond of [{ status: 429, retryAfter: 11 }, { status: 500 }] as const) {
    twin.inject({ provider: 'google', match: 'userinfo', respond });
    await check('userinfo', get(userinfo), String(respond.status));
  }
  const mailbox = 'gmail.googleapis.com/gmail/v1/users/me';
  await check('drafts.create', google(twin, `${mailbox}/drafts`, grant.access_token, 'POST', { message: { raw: 'c3ludGhldGlj' } }));
  await check('messages.list', get(`${mailbox}/messages?maxResults=1`));
  await check('messages.get', get(`${mailbox}/messages/fixture-message`));
  const drive = 'www.googleapis.com/drive/v3/files';
  await check('files.list', get(drive));
  expect(await check('files.export', get(`${drive}/fixture-doc/export?mimeType=text%2Fplain`))).toBe('Fixture document');
  await check('documents.get', get('docs.googleapis.com/v1/documents/fixture-doc'));

  const calendar = 'www.googleapis.com/calendar/v3';
  const events = `${calendar}/calendars/primary/events`;
  const write = (url: string, method: string, body?: object) => google(twin, url, grant.access_token, method, body);
  const event = { summary: 'Fixture event', start: { dateTime: now }, end: { dateTime: '2026-12-02T01:00:00Z' } };
  const inserted = await check('events.insert', write(events, 'POST', event)) as { id: string; etag: string };
  const eventUrl = `${events}/${inserted.id}`;
  await check('events.get', get(eventUrl));
  expect(await check('events.get', get(`${events}/${calendarEvent.id}`))).toEqual(calendarEvent);
  const updated = await check('events.patch', write(eventUrl, 'PATCH', { summary: 'Updated event' }));
  expect(updated).toMatchObject({ summary: 'Updated event', start: event.start });

  const rejectedEdit = { summary: 'Rejected update' };
  await check('events.patch', twin.fetch(`https://${eventUrl}?sendUpdates=none`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${grant.access_token}`,
      'content-type': 'application/json',
      'if-match': inserted.etag,
    },
    body: JSON.stringify(rejectedEdit),
  }), '412');
  twin.inject({ provider: 'google', match: 'events.patch', respond: { status: 500 } });
  await check('events.patch', write(eventUrl, 'PATCH', rejectedEdit), '500');
  await check('events.patch', write(`${events}/fixture-missing-event`, 'PATCH', rejectedEdit), '404');
  expect(await check('events.get', get(eventUrl))).toEqual(updated);
  await check('events.list', get(`${events}?q=Updated%20event`));
  await check('calendarList.list', get(`${calendar}/users/me/calendarList`));
  twin.control.google.revoke(grant.refresh_token);
  await check('token.refresh_token', refresh(), '400');
  await check('userinfo', get(userinfo), '401');
  await check('events.patch', write(eventUrl, 'PATCH', rejectedEdit), '401');
};

function meetingContracts(provider: MeetingProvider): Exercise {
  return async (twin, check) => {
    const issuer = `${twin.origin}/${provider}`;
    const mcp = `${issuer}/mcp`;
    const remote = provider === 'tactiq' ? 'https://mcp.tactiq.io' : 'https://mcp.plaud.ai';
    const resource = await check('oauth.resource', twin.fetch(`${remote}/.well-known/oauth-protected-resource`));
    expect(resource).toMatchObject({ resource: mcp, authorization_servers: [issuer] });
    await check('oauth.metadata', twin.fetch(`${remote}/.well-known/oauth-authorization-server`));
    const registered = await check('oauth.register', fetch(`${issuer}/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [redirectUri] }),
    }), '201') as { client_id: string };
    const verifier = 'synthetic_challenge_for_fixture_123456789012';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const code = twin.control.meetings.authorize(provider, 'fixture-user', registered.client_id, redirectUri, challenge);
    const token = (parameters: Record<string, string>) => fetch(`${issuer}/token`, {
      method: 'POST', body: new URLSearchParams({ client_id: registered.client_id, ...parameters }),
    });
    const exchange = () => token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier });
    const grant = await check('oauth.token', exchange()) as { access_token: string; refresh_token: string };
    await check('oauth.token', exchange(), '400');
    const refresh = await check('oauth.token', token({ grant_type: 'refresh_token', refresh_token: grant.refresh_token })) as { access_token: string };
    expect(refresh.access_token).not.toBe(grant.access_token);

    const tool = (name: string, args = {}) => fetch(mcp, {
      method: 'POST',
      headers: { authorization: `Bearer ${refresh.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const listing = provider === 'tactiq' ? 'search_meetings' : 'list_files';
    if (provider === 'tactiq') {
      await check('list_recent_meetings', tool('list_recent_meetings'));
      await check('get_meeting', tool('get_meeting', { meetingId: 'fixture-meeting' }));
      await check('get_access_options', tool('get_access_options'));
      twin.inject({ provider, match: 'tool:get_transcript', respond: { mcpToolError: 'access_required' } });
      await check('get_transcript', tool('get_transcript', { meetingId: 'fixture-meeting' }), '200:access_required');
    } else {
      await check('get_note', tool('get_note', { file_id: 'fixture-meeting' }));
    }
    await check('get_transcript', tool('get_transcript', { meetingId: 'fixture-meeting', file_id: 'fixture-meeting' }));
    await check(listing, tool(listing));
    twin.inject({ provider, match: `tool:${listing}`, respond: { duplicateIds: true } });
    const duplicated = await check(listing, tool(listing)) as { result: { content: [{ text: string }] } };
    const records = Object.values(JSON.parse(duplicated.result.content[0].text) as Record<string, { id: string }[]>)[0];
    expect(records.map(item => item.id)).toEqual(['fixture-meeting', 'fixture-meeting']);
    twin.inject({ provider, match: `tool:${listing}`, respond: { status: 500 } });
    await check(listing, tool(listing), '500');
    twin.inject({ provider, match: `tool:${listing}`, respond: { status: 429, retryAfter: 11 } });
    await check(listing, tool(listing), '429');
    twin.inject({ provider, match: `tool:${listing}`, respond: { status: 401 } });
    await check('mcp.unauthorized', tool(listing), '401');
    twin.control.meetings.revokeTokens(provider, 'fixture-user');
    await check('mcp.unauthorized', tool(listing), '401');
    await check('oauth.token', token({ grant_type: 'refresh_token', refresh_token: grant.refresh_token }), '400');
  };
}

const workosContracts: Exercise = async (twin, check) => {
  const client = WORKOS_TWIN_CLIENT;
  const api = 'https://api.workos.com';
  const callback = 'http://127.0.0.1:4100/api/auth/workos/callback';
  const post = (path: string, body: object) => twin.fetch(`${api}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const get = (path: string, key = client.apiKey) => twin.fetch(`${api}${path}`, { headers: { authorization: `Bearer ${key}` } });
  const human = PRINCIPALS['alpha.ceo'];
  const authorize = (query: Record<string, string>) => twin.fetch(`${api}/user_management/authorize?${new URLSearchParams(query)}`);
  twin.control.workos.signInAs(human.id);
  const redirect = await authorize({ client_id: client.id, redirect_uri: callback, response_type: 'code', state: 'synthetic-state' });
  await check('authorize', Promise.resolve(redirect), '302');
  await check('authorize', authorize({ client_id: 'client_unknown', redirect_uri: callback, response_type: 'code' }), '400');
  const code = new URL(redirect.headers.get('location')!).searchParams.get('code')!;
  const exchange = (secret: string) => post('/user_management/authenticate', { client_id: client.id, client_secret: secret, grant_type: 'authorization_code', code });
  await check('authenticate.authorization_code', exchange('wrong-key'), '401');
  const session = await check('authenticate.authorization_code', exchange(client.apiKey)) as { refresh_token: string };
  await check('authenticate.authorization_code', exchange(client.apiKey), '400');
  const refresh = (token: string) => post('/user_management/authenticate', { client_id: client.id, client_secret: client.apiKey, grant_type: 'refresh_token', refresh_token: token });
  await check('authenticate.refresh_token', refresh(session.refresh_token));
  await check('authenticate.refresh_token', refresh(session.refresh_token), '400');

  await check('authorize.device', post('/user_management/authorize/device', { client_id: 'client_unknown' }), '400');
  const startDevice = async () => await check('authorize.device', post('/user_management/authorize/device', { client_id: client.id })) as { device_code: string; user_code: string };
  const poll = (device: string) => post('/user_management/authenticate', { client_id: client.id, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: device });
  const device = await startDevice();
  await check('authenticate.device_code', poll(device.device_code), '400:authorization_pending');
  await check('authenticate.device_code', poll(device.device_code), '400:slow_down');
  twin.control.workos.approveDevice(device.user_code, human.id);
  await check('authenticate.device_code', poll(device.device_code));
  await check('authenticate.device_code', poll(device.device_code), '400:invalid_grant');
  const denied = await startDevice();
  twin.control.workos.denyDevice(denied.user_code);
  await check('authenticate.device_code', poll(denied.device_code), '400:access_denied');
  const expired = await startDevice();
  twin.advanceClock(300_000);
  await check('authenticate.device_code', poll(expired.device_code), '400:expired_token');

  await check('jwks', twin.fetch(`${api}/sso/jwks/${client.id}`));
  await check('jwks', twin.fetch(`${api}/sso/jwks/client_unknown`), '404');
  await check('users.get', get(`/user_management/users/${human.id}`));
  await check('users.get', get(`/user_management/users/${human.id}`, 'unknown-key'), '401');
  await check('users.get', get('/user_management/users/user_unknown'), '404');
  await check('users.identities', get(`/user_management/users/${human.id}/identities`));
  await check('users.identities', get('/user_management/users/user_unknown/identities'), '404');
  const sessions = await check('sessions.list', get(`/user_management/users/${human.id}/sessions`)) as { data: { id: string }[] };
  await check('sessions.list', get('/user_management/users/user_unknown/sessions'), '404');
  const revoke = (id: string) => twin.fetch(`${api}/user_management/sessions/revoke`, {
    method: 'POST', headers: { authorization: `Bearer ${client.apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ session_id: id }),
  });
  await check('sessions.revoke', revoke(sessions.data[0].id));
  await check('sessions.revoke', revoke('session_unknown'), '404');
  await check('organization_memberships.list', get(`/user_management/organization_memberships?user_id=${human.id}&statuses=active&limit=100`));
  await check('organization_memberships.list', get('/user_management/organization_memberships'), '422');
  twin.inject({ provider: 'workos', match: 'organization_memberships.list', respond: { status: 429, retryAfter: 11 } });
  await check('organization_memberships.list', get(`/user_management/organization_memberships?user_id=${human.id}`), '429');
  await check('organizations.get', get(`/organizations/${human.organizationId}`));
  await check('organizations.get', get('/organizations/org_unknown'), '404');
};

const exercises = {
  slack: slackContracts, google: googleContracts, tactiq: meetingContracts('tactiq'), plaud: meetingContracts('plaud'), workos: workosContracts,
};

it.each(providers)('%s agrees with every masked contract and response variant', async provider => {
  const directory = resolve(root, provider);
  const files = readdirSync(directory).filter(file => file.endsWith('.v1.json'));
  expect(files.length).toBeGreaterThan(0);
  const contracts = new Map<string, Contract>();
  const remaining = new Set<string>();
  for (const file of files) {
    const contract: Contract = JSON.parse(readFileSync(resolve(directory, file), 'utf8'));
    const { sha256, ...body } = contract;
    expect(sha256, file).toBe(digest(body));
    expect(contract).toMatchObject({ provider, schema: 'brainbase.digital-twin.contract.v1', source: 'vendor-docs', masking: 'v1' });
    expect(new URL(contract.source_url).protocol).toBe('https:');
    expect(file).toBe(`${contract.method}.v1.json`);
    const captured = Date.parse(contract.captured_at);
    expect(Number.isFinite(captured), file).toBe(true);
    expect(captured, file).toBeLessThanOrEqual(Date.now());
    if (Date.now() - captured > 90 * 86_400_000) {
      console.warn(`${provider}/${file}: vendor-docs baseline is over 90 days old and unverified against the live provider`);
    }
    contracts.set(contract.method, contract);
    for (const variant of Object.keys(contract.responses)) remaining.add(`${contract.method} ${variant}`);
  }

  const twin = await startDigitalTwin({ seed: provider === 'workos' ? multitenantSeed() : seed });
  try {
    await exercises[provider](twin, async (method, pending, variant = '200') => {
      const response = await pending;
      const location = `${provider}/${method} ${variant}`;
      const spec = contracts.get(method)?.responses[variant];
      if (!spec) throw new Error(`Missing contract response for ${location}`);
      expect(response.status, location).toBe(Number(variant.split(':')[0]));
      for (const header of spec.headers ?? []) expect(response.headers.has(header), `${location} header ${header}`).toBe(true);
      if (spec.headers?.includes('retry-after')) expect(response.headers.get('retry-after')).toBe('11');
      if (spec.headers?.includes('www-authenticate')) {
        expect(response.headers.get('www-authenticate')).toBe(`Bearer error="invalid_token", resource_metadata="${twin.origin}/.well-known/oauth-protected-resource/${provider}/mcp"`);
      }
      const body = spec.wire === 'text' ? await response.text() : await response.json();
      matches(body, spec.shape, location);
      remaining.delete(`${method} ${variant}`);
      return body;
    });
    expect([...remaining]).toEqual([]);
  } finally {
    await twin.close();
  }
}, 10_000);
