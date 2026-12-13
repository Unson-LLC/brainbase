import type { DigitalTwin, DigitalTwinSeed } from '../../src/testing/digital-twin/index.js';

export const now = '2026-12-02T00:00:00.000Z';
export const redirectUri = 'http://127.0.0.1/callback';
export const authorization = {
  email: 'fixture@example.invalid', clientId: 'fixture-client', redirectUri, scopes: ['openid', 'email'],
};
export const clientSecret = 'fixture-client-secret';
const slackCode = { token: 'fixture-slack', clientId: authorization.clientId, clientSecret, redirectUri, nonce: 'fixture-nonce' };
const meeting = { id: 'fixture-meeting', title: 'Fixture meeting', startedAt: now };
const transcript = [{ speaker: 'Speaker 1', text: 'Fixture transcript', startMs: 1000, endMs: 2000 }];
export const calendarEvent = {
  kind: 'calendar#event',
  id: 'fixture-existing-event',
  status: 'confirmed',
  summary: 'Existing meeting',
  start: { dateTime: now },
  end: { dateTime: '2026-12-02T01:00:00Z' },
  etag: '"fixture-existing-etag"',
  description: 'Existing meeting description',
  organizer: { self: true },
  guestsCanModify: false,
  extendedProperties: { private: { brainbase_minutes: 'fixture-publication', fixture_key: 'fixture-value' } },
  htmlLink: 'https://calendar.example.invalid/event?eid=fixture-existing-event',
};
export const seed: DigitalTwinSeed = {
  clock: { now },
  slack: { workspaces: [
    {
      id: 'TFIXTURE', name: 'Fixture team',
      users: [{ id: 'UFIRST', name: 'first', profile: { email: authorization.email } }, { id: 'USECOND', name: 'second' }],
      channels: [{ id: 'CFIXTURE' }],
      tokens: {
        'fixture-slack': { user: 'UFIRST', bot: 'BFIXTURE', scopes: ['chat:write', 'channels:history', 'search:read', 'users:read', 'openid'] },
        'fixture-narrow': { user: 'USECOND', scopes: [] },
      },
      codes: { 'fixture-oidc': slackCode, 'fixture-oauth': slackCode },
    },
    { id: 'TOTHER', users: [{ id: 'UOTHER' }], channels: [{ id: 'COTHER' }], tokens: {} },
  ] },
  google: {
    clients: [{ id: authorization.clientId, secret: clientSecret }],
    accounts: [{
      email: authorization.email, sub: 'fixture-subject',
      messages: [{ id: 'fixture-message', threadId: 'fixture-thread', snippet: 'Fixture mail' }],
      files: [{ id: 'fixture-doc', name: 'Fixture document', mimeType: 'application/vnd.google-apps.document',
        exports: { 'text/plain': 'Fixture document' } }],
      documents: { 'fixture-doc': { title: 'Fixture document', body: { content: [] } } },
      events: { primary: [calendarEvent] },
    }],
  },
  tactiq: { users: [{ id: 'fixture-user', meetings: [meeting], transcripts: { [meeting.id]: transcript }, notes: { [meeting.id]: 'Fixture note' } }] },
  plaud: { users: [{ id: 'fixture-user', files: [meeting], transcripts: { [meeting.id]: transcript }, notes: { [meeting.id]: 'Fixture note' } }] },
};

export function slack(twin: DigitalTwin, operation: string, body?: object, token = 'fixture-slack') {
  return twin.fetch(`https://slack.com/api/${operation}`, {
    method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
}

export const message = { channel: 'CFIXTURE', text: 'Fixture message' };

export function googleToken(twin: DigitalTwin, parameters: Record<string, string>) {
  return twin.fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', body: new URLSearchParams({ client_id: authorization.clientId, client_secret: clientSecret, ...parameters }),
  });
}

export function googleExchange(twin: DigitalTwin, code = twin.control.google.authorize(authorization)) {
  return googleToken(twin, { grant_type: 'authorization_code', code, redirect_uri: redirectUri });
}

export function google(twin: DigitalTwin, url: string, token: string, method = 'GET', body?: object) {
  return twin.fetch(`https://${url}`, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
}
