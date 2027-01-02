import { createHash, createPublicKey, verify } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PRINCIPALS, ROLE_PERMISSIONS, TENANTS, TwinEgressError, WORKOS_TWIN_CLIENT, WorkosControlError, multitenantSeed, startDigitalTwin,
} from '../../src/testing/digital-twin/index.js';
import type { DigitalTwin, FaultRule } from '../../src/testing/digital-twin/index.js';

const client = WORKOS_TWIN_CLIENT;
const api = 'https://api.workos.com';
const callback = 'http://127.0.0.1:4100/api/auth/workos/callback';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

async function withTwin(run: (twin: DigitalTwin) => Promise<void>) {
  const twin = await startDigitalTwin({ seed: multitenantSeed() });
  try {
    await run(twin);
  } finally {
    await twin.close();
  }
}

function post(twin: DigitalTwin, path: string, body: object, key?: string) {
  return twin.fetch(`${api}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(body),
  });
}
const get = (twin: DigitalTwin, path: string, key = client.apiKey) =>
  twin.fetch(`${api}${path}`, { headers: { authorization: `Bearer ${key}` } });
const authenticate = (twin: DigitalTwin, body: object) =>
  post(twin, '/user_management/authenticate', { client_id: client.id, ...body });
const exchange = (twin: DigitalTwin, code: string, extra: object = { client_secret: client.apiKey }) =>
  authenticate(twin, { grant_type: 'authorization_code', code, ...extra });
const refresh = (twin: DigitalTwin, token: string, extra: object = {}) =>
  authenticate(twin, { grant_type: 'refresh_token', client_secret: client.apiKey, refresh_token: token, ...extra });
const poll = (twin: DigitalTwin, device: string, clientId = client.id) =>
  post(twin, '/user_management/authenticate', { client_id: clientId, grant_type: DEVICE_GRANT, device_code: device });
const startDevice = async (twin: DigitalTwin) =>
  await (await post(twin, '/user_management/authorize/device', { client_id: client.id })).json() as { device_code: string; user_code: string };
const error = async (response: Response) => [response.status, (await response.json() as { error?: string }).error] as const;

/** Verify an access token the way a client must: alg, kid from JWKS, signature, issuer and expiry on the Twin clock. */
async function verifyAccessToken(twin: DigitalTwin, token: string, nowMs: number, clientId: string = client.id) {
  const [header64, claims64, signature] = token.split('.');
  const header = JSON.parse(Buffer.from(header64, 'base64url').toString());
  const claims = JSON.parse(Buffer.from(claims64, 'base64url').toString());
  expect(header).toMatchObject({ alg: 'RS256', typ: 'JWT' });
  const { keys } = await (await fetch(twin.urls.workosJwks(clientId))).json() as { keys: (JsonWebKey & { kid: string })[] };
  const jwk = keys.find(key => key.kid === header.kid);
  if (!jwk) throw new Error('unknown kid');
  const valid = verify('RSA-SHA256', Buffer.from(`${header64}.${claims64}`), createPublicKey({ key: jwk, format: 'jwk' }),
    Buffer.from(signature, 'base64url'));
  if (!valid) throw new Error('bad signature');
  if (claims.iss !== twin.control.workos.issuer(clientId)) throw new Error('bad issuer');
  if (claims.client_id !== clientId) throw new Error('bad client_id');
  if ('aud' in claims) throw new Error('unexpected aud');
  if (Math.floor(nowMs / 1000) >= claims.exp) throw new Error('expired');
  return claims as { client_id: string; sub: string; sid: string; org_id?: string; role?: string; permissions: string[]; iat: number; exp: number; jti: string };
}

function signIn(twin: DigitalTwin, userId: string, query: Record<string, string> = {}) {
  twin.control.workos.signInAs(userId);
  return twin.fetch(`${api}/user_management/authorize?${new URLSearchParams({
    client_id: client.id, redirect_uri: callback, response_type: 'code', provider: 'authkit', state: 'synthetic-state', ...query,
  })}`);
}
async function signInCode(twin: DigitalTwin, userId: string, query: Record<string, string> = {}) {
  const response = await signIn(twin, userId, query);
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get('location')!);
  expect(location.searchParams.get('state')).toBe('synthetic-state');
  return location.searchParams.get('code')!;
}

describe('standard multitenant seed', () => {
  it('has 3 tenants x 4 roles, one active membership each, and is the same value on every call', () => {
    const seed = multitenantSeed();
    expect(seed).toEqual(multitenantSeed());
    expect(seed).not.toBe(multitenantSeed());
    const principals = Object.values(PRINCIPALS);
    expect(principals).toHaveLength(12);
    expect(new Set(principals.map(item => item.organizationId))).toEqual(new Set(Object.values(TENANTS).map(item => item.id)));
    for (const principal of principals) {
      expect(principal.email).toMatch(/\.example\.invalid$/);
      expect(seed.workos!.memberships.filter(item => item.user_id === principal.id)).toHaveLength(1);
      expect(principal.slackUserId === null).toBe(principal.role === 'bot');
    }
    for (const role of ['ceo', 'gm', 'member'] as const) {
      expect(ROLE_PERMISSIONS.bot.every(item => ROLE_PERMISSIONS[role].includes(item))).toBe(true);
    }
    expect(ROLE_PERMISSIONS.bot).toEqual(['meetings:read']);
  });
});

describe('authentication boundary', () => {
  it('serves the organization client paths: loopback base with fetch, and the default base with twin.fetch', () => withTwin(async twin => {
    const human = PRINCIPALS['beta.gm'];
    // Path A: apiBaseUrl = twin.urls.workosApi with ordinary fetch, as the organization client builds its URLs.
    twin.control.workos.signInAs(human.id);
    const authorizeUrl = new URL(`${twin.urls.workosApi}/user_management/authorize`);
    for (const [key, value] of Object.entries({ client_id: client.id, redirect_uri: callback, response_type: 'code', provider: 'authkit', state: 's' })) {
      authorizeUrl.searchParams.set(key, value);
    }
    const redirect = await fetch(authorizeUrl, { redirect: 'manual' });
    const code = new URL(redirect.headers.get('location')!).searchParams.get('code')!;
    // The organization client sends no PKCE and no redirect_uri, authenticates with the API key, and drops the tokens.
    const exchanged = await fetch(`${twin.urls.workosApi}/user_management/authenticate`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: client.id, client_secret: client.apiKey, grant_type: 'authorization_code', code }),
    });
    const body = await exchanged.json() as { user: { id: string; email_verified: boolean }; organization_id: string; access_token: string };
    expect(exchanged.status).toBe(200);
    expect(body).toMatchObject({ user: { id: human.id, email_verified: true }, organization_id: human.organizationId, authentication_method: 'SlackOAuth' });
    const identities = await fetch(`${twin.urls.workosApi}/user_management/users/${human.id}/identities`, {
      headers: { Authorization: `Bearer ${client.apiKey}` },
    });
    expect(await identities.json()).toEqual([{ idp_id: human.slackUserId, type: 'OAuth', provider: 'SlackOAuth' }]);
    const memberships = new URL('/user_management/organization_memberships', twin.urls.workosApi);
    memberships.searchParams.set('user_id', human.id);
    memberships.searchParams.set('statuses', 'active');
    const listed = await (await fetch(memberships, { headers: { authorization: `Bearer ${client.apiKey}` }, redirect: 'error' })).json();
    expect(listed).toMatchObject({ data: [{ organization_id: human.organizationId, status: 'active' }], list_metadata: { after: null } });

    // Path B: the default https://api.workos.com with twin.fetch.
    const claims = await verifyAccessToken(twin, (await (await exchange(twin, await signInCode(twin, human.id))).json()).access_token, twin.state.snapshot().now);
    expect(claims).toMatchObject({ sub: human.id, org_id: human.organizationId, role: 'gm', permissions: [...ROLE_PERMISSIONS.gm] });
    expect(claims.exp - claims.iat).toBe(300);
    expect(claims.sid).toMatch(/^session_twin-/);

    // twin.fetch accepts only provider origins. Pairing it with the loopback base fails closed.
    await expect(twin.fetch(`${twin.urls.workosApi}/user_management/users/${human.id}`)).rejects.toBeInstanceOf(TwinEgressError);
  }));

  it('separates client authentication, PKCE, redirect checks and code expiry, and says which failures spend the code', () => withTwin(async twin => {
    const user = PRINCIPALS['alpha.member'].id;
    let code = await signInCode(twin, user);
    // Client authentication fails before lookup: the code survives.
    expect(await error(await exchange(twin, code, { client_secret: 'wrong-key' }))).toEqual([401, 'invalid_client']);
    expect(await error(await exchange(twin, code, { client_secret: client.tenantApiKeys.alpha, client_id: 'client_unknown' }))).toEqual([401, 'invalid_client']);
    expect(await error(await exchange(twin, code, {}))).toEqual([401, 'invalid_client']);
    expect((await exchange(twin, code)).status).toBe(200);

    // A wrong redirect URI spends the code.
    code = await signInCode(twin, user);
    expect(await error(await exchange(twin, code, { client_secret: client.apiKey, redirect_uri: 'http://127.0.0.1/other' }))).toEqual([400, 'invalid_grant']);
    expect(await error(await exchange(twin, code))).toEqual([400, 'invalid_grant']);

    // PKCE: a public client needs the verifier. A wrong verifier spends the code.
    const verifier = 'synthetic_verifier_for_fixture_12345678901234';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    code = await signInCode(twin, user, { code_challenge: challenge, code_challenge_method: 'S256' });
    expect(await error(await exchange(twin, code, { code_verifier: 'wrong' }))).toEqual([400, 'invalid_grant']);
    expect(await error(await exchange(twin, code, { code_verifier: verifier }))).toEqual([400, 'invalid_grant']);
    code = await signInCode(twin, user, { code_challenge: challenge, code_challenge_method: 'S256' });
    const pkce = await exchange(twin, code, { code_verifier: verifier, redirect_uri: callback });
    expect(pkce.status).toBe(200);
    expect(await error(await refresh(twin, (await pkce.json()).refresh_token, { client_secret: undefined }))).toEqual([200, undefined]);

    // A code expires at 600 s on the Twin clock.
    code = await signInCode(twin, user);
    twin.advanceClock(600_000);
    expect(await error(await exchange(twin, code))).toEqual([400, 'invalid_grant']);

    // No queued sign-in: access_denied.
    const empty = await twin.fetch(`${api}/user_management/authorize?${new URLSearchParams({ client_id: client.id, redirect_uri: callback, response_type: 'code' })}`);
    expect(new URL(empty.headers.get('location')!).searchParams.get('error')).toBe('access_denied');
    // Redirect URI registration: loopback matches on any port, other hosts do not.
    expect((await signIn(twin, user, { redirect_uri: 'http://127.0.0.1:9/api/auth/workos/callback' })).status).toBe(302);
    expect(await error(await signIn(twin, user, { redirect_uri: 'http://evil.invalid/api/auth/workos/callback' }))).toEqual([400, 'invalid_redirect_uri']);
    // A request refused before sign-in leaves the queued person for the next valid request.
    expect((await twin.fetch(`${api}/user_management/authorize?${new URLSearchParams({ client_id: client.id, redirect_uri: callback, response_type: 'code' })}`)).headers.get('location')).toContain('code=');
  }));

  it('lets at most one of parallel exchanges, polls and refreshes succeed', () => withTwin(async twin => {
    const user = PRINCIPALS['gamma.ceo'].id;
    const code = await signInCode(twin, user);
    const codes = await Promise.all(Array.from({ length: 5 }, () => exchange(twin, code)));
    expect(codes.map(item => item.status).sort()).toEqual([200, 400, 400, 400, 400]);
    const granted = await codes.find(item => item.status === 200)!.json() as { refresh_token: string };

    const device = await startDevice(twin);
    twin.control.workos.approveDevice(device.user_code, user);
    const polls = await Promise.all(Array.from({ length: 5 }, () => poll(twin, device.device_code)));
    expect(polls.map(item => item.status).sort()).toEqual([200, 400, 400, 400, 400]);

    const refreshes = await Promise.all(Array.from({ length: 5 }, () => refresh(twin, granted.refresh_token)));
    expect(refreshes.map(item => item.status).sort()).toEqual([200, 400, 400, 400, 400]);
    const rotated = await refreshes.find(item => item.status === 200)!.json() as { refresh_token: string };
    expect(rotated.refresh_token).not.toBe(granted.refresh_token);
    expect(await error(await refresh(twin, granted.refresh_token))).toEqual([400, 'invalid_grant']);
    expect((await refresh(twin, rotated.refresh_token)).status).toBe(200);
  }));

  it('keeps tenants apart for scoped keys and never lists memberships without a filter', () => withTwin(async twin => {
    const alphaKey = client.tenantApiKeys.alpha;
    const beta = PRINCIPALS['beta.ceo'];
    for (const path of [`/user_management/users/${beta.id}`, `/user_management/users/${beta.id}/identities`,
      `/user_management/users/${beta.id}/sessions`, `/organizations/${TENANTS.beta.id}`]) {
      const response = await get(twin, path, alphaKey);
      expect(response.status, path).toBe(404);
      expect(await response.text(), path).not.toContain(beta.email);
    }
    for (const query of [`user_id=${beta.id}`, `organization_id=${TENANTS.beta.id}`]) {
      const response = await get(twin, `/user_management/organization_memberships?${query}`, alphaKey);
      expect(await response.json()).toEqual({ data: [], list_metadata: { before: null, after: null } });
    }
    const all = await get(twin, '/user_management/organization_memberships', client.apiKey);
    expect(all.status).toBe(422);
    expect(await all.text()).not.toContain('om_');
    expect((await get(twin, '/user_management/organization_memberships?limit=0&user_id=x')).status).toBe(422);
    expect((await get(twin, `/user_management/users/${beta.id}`, 'unknown-key')).status).toBe(401);
    expect((await get(twin, `/user_management/users/${beta.id}`)).status).toBe(200);

    // A scoped key cannot revoke another tenant's session.
    const session = await (await exchange(twin, await signInCode(twin, beta.id))).json() as { refresh_token: string; access_token: string };
    const sid = (await verifyAccessToken(twin, session.access_token, twin.state.snapshot().now)).sid;
    expect((await post(twin, '/user_management/sessions/revoke', { session_id: sid }, alphaKey)).status).toBe(404);
    expect((await refresh(twin, session.refresh_token)).status).toBe(200);

    // Pagination is stable and walks every membership of a tenant.
    const ids: string[] = [];
    let after = '';
    do {
      const page = await (await get(twin, `/user_management/organization_memberships?organization_id=${TENANTS.alpha.id}&limit=3${after ? `&after=${after}` : ''}`)).json() as { data: { id: string }[]; list_metadata: { after: string | null } };
      ids.push(...page.data.map(item => item.id));
      after = page.list_metadata.after ?? '';
    } while (after);
    expect(ids).toEqual(['om_alpha_bot', 'om_alpha_ceo', 'om_alpha_gm', 'om_alpha_member']);
  }));

  it('rejects organization switches without membership, and revocation ends the session', () => withTwin(async twin => {
    const member = PRINCIPALS['alpha.member'];
    const session = await (await exchange(twin, await signInCode(twin, member.id))).json() as { refresh_token: string; access_token: string };
    expect(await error(await refresh(twin, session.refresh_token, { organization_id: TENANTS.beta.id }))).toEqual([400, 'invalid_grant']);
    const sid = (await verifyAccessToken(twin, session.access_token, twin.state.snapshot().now)).sid;
    expect((await post(twin, '/user_management/sessions/revoke', { session_id: sid }, client.apiKey)).status).toBe(200);
    expect((await post(twin, '/user_management/sessions/revoke', { session_id: sid }, client.apiKey)).status).toBe(200);
    expect(await error(await refresh(twin, session.refresh_token))).toEqual([400, 'invalid_grant']);
    const listed = await (await get(twin, `/user_management/users/${member.id}/sessions`)).json() as { data: { id: string; status: string }[] };
    expect(listed.data).toEqual([expect.objectContaining({ id: sid, status: 'revoked' })]);
    expect(() => twin.control.workos.revokeSession('session_unknown')).toThrow(WorkosControlError);
  }));

  it('limits bots to scoped tokens and never widens them', () => withTwin(async twin => {
    const bot = PRINCIPALS['beta.bot'];
    expect(() => twin.control.workos.signInAs(bot.id)).toThrow(WorkosControlError);
    expect(() => twin.control.workos.issueBotToken(bot.id, { permissions: ['meetings:read', 'meetings:write'] })).toThrow(WorkosControlError);
    expect(() => twin.control.workos.issueBotToken(PRINCIPALS['beta.gm'].id)).toThrow(WorkosControlError);
    const device = await startDevice(twin);
    expect(() => twin.control.workos.approveDevice(device.user_code, bot.id)).toThrow(WorkosControlError);

    const issued = twin.control.workos.issueBotToken(bot.id);
    const now = twin.state.snapshot().now;
    expect(await verifyAccessToken(twin, issued.access_token, now)).toMatchObject({ sub: bot.id, org_id: TENANTS.beta.id, role: 'bot', permissions: ['meetings:read'] });
    const narrowed = twin.control.workos.issueBotToken(bot.id, { permissions: [] });
    expect((await verifyAccessToken(twin, narrowed.access_token, now)).permissions).toEqual([]);
    const renewed = await (await refresh(twin, narrowed.refresh_token, { scope: 'meetings:write', permissions: ['organization:admin'] })).json() as { access_token: string; refresh_token: string };
    expect((await verifyAccessToken(twin, renewed.access_token, now)).permissions).toEqual([]);
    expect(await error(await refresh(twin, renewed.refresh_token, { organization_id: TENANTS.alpha.id }))).toEqual([400, 'invalid_grant']);
    expect(await error(await refresh(twin, renewed.refresh_token, { organization_id: TENANTS.beta.id }))).toEqual([200, undefined]);
  }));
});

describe('device code states', () => {
  it('follows the transition table, including the expiry boundary and early polls after approval', () => withTwin(async twin => {
    const user = PRINCIPALS['alpha.gm'].id;
    // pending: first poll waits, an early poll slows down by 5 s, a poll after the new interval waits again.
    const pending = await startDevice(twin);
    expect(await error(await poll(twin, pending.device_code))).toEqual([400, 'authorization_pending']);
    expect(await error(await poll(twin, pending.device_code))).toEqual([400, 'slow_down']);
    twin.advanceClock(9_999);
    expect(await error(await poll(twin, pending.device_code))).toEqual([400, 'slow_down']);
    twin.advanceClock(15_000);
    expect(await error(await poll(twin, pending.device_code))).toEqual([400, 'authorization_pending']);
    // An early poll right after approval gets the tokens: approval wins over the poll rate.
    twin.control.workos.approveDevice(pending.user_code, user);
    expect((await poll(twin, pending.device_code)).status).toBe(200);
    expect(await error(await poll(twin, pending.device_code))).toEqual([400, 'invalid_grant']);
    expect(() => twin.control.workos.approveDevice(pending.user_code, user)).toThrow(WorkosControlError);

    // Another client cannot poll or spend the code.
    const other = await startDevice(twin);
    expect(await error(await poll(twin, other.device_code, 'client_unknown'))).toEqual([401, 'invalid_client']);
    twin.control.workos.approveDevice(other.user_code, user);
    expect((await poll(twin, other.device_code)).status).toBe(200);

    // Expiry boundary: 1 ms before is still alive, at exactly 300 s it is expired, and approve or deny is refused.
    const edge = await startDevice(twin);
    twin.advanceClock(299_999);
    expect(await error(await poll(twin, edge.device_code))).toEqual([400, 'authorization_pending']);
    twin.advanceClock(1);
    expect(await error(await poll(twin, edge.device_code))).toEqual([400, 'expired_token']);
    expect(() => twin.control.workos.approveDevice(edge.user_code, user)).toThrow(WorkosControlError);
    expect(() => twin.control.workos.denyDevice(edge.user_code)).toThrow(WorkosControlError);

    // Approved but not polled before expiry: expired, never issued.
    const late = await startDevice(twin);
    twin.control.workos.approveDevice(late.user_code, user);
    twin.advanceClock(300_000);
    expect(await error(await poll(twin, late.device_code))).toEqual([400, 'expired_token']);

    // Denied stays denied after expiry: terminal order is consumed, denied, expired.
    const denied = await startDevice(twin);
    twin.control.workos.denyDevice(denied.user_code);
    twin.advanceClock(300_000);
    expect(await error(await poll(twin, denied.device_code))).toEqual([400, 'access_denied']);
    expect(() => twin.control.workos.denyDevice(denied.user_code)).toThrow(WorkosControlError);
  }));
});

describe('workos fault rules', () => {
  afterEach(() => { vi.useRealTimers(); });

  const faults = [
    [{ status: 401 }, 401, 'unauthorized'],
    [{ status: 403, code: 'organization_request_scope_unsupported' }, 403, 'organization_request_scope_unsupported'],
    [{ status: 429, retryAfter: 7 }, 429, 'rate_limited'],
    [{ status: 503 }, 503, 'service_unavailable'],
    [{ tokenExpired: true }, 401, 'token_expired'],
  ] as const;

  it.each(faults)('injects %j before authentication and without spending the code', (respond, status, code) => withTwin(async twin => {
    const authorization = await signInCode(twin, PRINCIPALS['alpha.ceo'].id);
    twin.inject({ provider: 'workos', match: 'authenticate.authorization_code', respond } as FaultRule);
    const faulted = await exchange(twin, authorization, { client_secret: 'wrong-key' });
    expect(faulted.status).toBe(status);
    const body = await faulted.json() as { code?: string; error?: { code: string } };
    expect(body.code ?? body.error?.code).toBe(code);
    if (status === 429) expect(faulted.headers.get('retry-after')).toBe('7');
    expect((await exchange(twin, authorization)).status).toBe(200);
  }));

  it('matches the first rule, counts down its uses and leaves other operations alone', () => withTwin(async twin => {
    const path = `/user_management/users/${PRINCIPALS['alpha.ceo'].id}`;
    twin.inject({ provider: 'workos', match: 'users.get', respond: { status: 503 }, times: 2 });
    twin.inject({ provider: 'workos', match: 'users.get', respond: { status: 401 } });
    twin.inject({ provider: 'workos', match: 'organizations.get', respond: { status: 503 } });
    expect((await get(twin, path)).status).toBe(503);
    expect((await get(twin, `/user_management/users/${PRINCIPALS['alpha.ceo'].id}/identities`)).status).toBe(200);
    expect((await get(twin, path)).status).toBe(503);
    expect((await get(twin, path)).status).toBe(401);
    expect((await get(twin, path)).status).toBe(200);
    expect(twin.state.snapshot().faults).toHaveLength(1);
  }));

  it('tells an immediate disconnect apart from a token that really expired', () => withTwin(async twin => {
    twin.inject({ provider: 'workos', match: 'users.get', respond: { timeout: true } });
    // Timers never fire here, so a disconnect that waits for one would hang instead of passing late.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const failure = await get(twin, `/user_management/users/${PRINCIPALS['gamma.member'].id}`).then(() => undefined, (reason: unknown) => reason);
    vi.useRealTimers();
    // The peer closed the connection; a client-side timeout has another code.
    expect((failure as { cause?: { code?: string } } | undefined)?.cause?.code).toMatch(/^(?:UND_ERR_SOCKET|ECONNRESET)$/u);
    expect((await get(twin, `/user_management/users/${PRINCIPALS['gamma.member'].id}`)).status).toBe(200);

    const session = await (await exchange(twin, await signInCode(twin, PRINCIPALS['gamma.member'].id))).json() as { access_token: string };
    const issuedAt = twin.state.snapshot().now;
    await expect(verifyAccessToken(twin, session.access_token, issuedAt + 299_999)).resolves.toMatchObject({ role: 'member' });
    twin.advanceClock(300_000);
    await expect(verifyAccessToken(twin, session.access_token, twin.state.snapshot().now)).rejects.toThrow('expired');
  }));

  it('rejects WorkOS fault shapes it does not support', () => withTwin(async twin => {
    for (const respond of [{ status: 500 }, { status: 403 }, { status: 403, code: 'other' }, { timeout: false }, { slackError: 'x' }]) {
      expect(() => twin.inject({ provider: 'workos', match: 'users.get', respond } as FaultRule)).toThrow();
    }
    expect(twin.state.snapshot().faults).toEqual([]);
  }));
});

describe('tenant and client scope', () => {
  async function withSeed(edit: (seed: ReturnType<typeof multitenantSeed>) => void, run: (twin: DigitalTwin) => Promise<void>) {
    const seed = multitenantSeed();
    edit(seed);
    const twin = await startDigitalTwin({ seed });
    try {
      await run(twin);
    } finally {
      await twin.close();
    }
  }

  it('scopes session lists and revocation by the session organization, not only by the user', () => withSeed(seed => {
    seed.workos!.memberships.push({ id: 'om_alpha_gm_in_beta', user_id: PRINCIPALS['alpha.gm'].id, organization_id: TENANTS.beta.id, role: 'member' });
  }, async twin => {
    const user = PRINCIPALS['alpha.gm'].id;
    const issue = async (organizationId: string) => {
      const code = twin.control.workos.authorize({ clientId: client.id, redirectUri: callback, userId: user, organizationId });
      const body = await (await exchange(twin, code)).json() as { access_token: string; organization_id: string };
      expect(body.organization_id).toBe(organizationId);
      return (await verifyAccessToken(twin, body.access_token, twin.state.snapshot().now)).sid;
    };
    const alphaSession = await issue(TENANTS.alpha.id);
    const betaSession = await issue(TENANTS.beta.id);
    const list = async (key: string) => (await (await get(twin, `/user_management/users/${user}/sessions`, key)).json() as { data: { id: string }[] }).data.map(item => item.id);
    expect(await list(client.tenantApiKeys.alpha)).toEqual([alphaSession]);
    expect(await list(client.tenantApiKeys.beta)).toEqual([betaSession]);
    expect(await list(client.apiKey)).toEqual([alphaSession, betaSession]);
    const listed = await (await get(twin, `/user_management/users/${user}/sessions`, client.tenantApiKeys.alpha)).text();
    expect(listed).not.toContain(TENANTS.beta.id);
    expect((await post(twin, '/user_management/sessions/revoke', { session_id: betaSession }, client.tenantApiKeys.alpha)).status).toBe(404);
    expect(twin.state.snapshot().workos!.sessions.find(([id]) => id === betaSession)![1].status).toBe('active');
    expect((await post(twin, '/user_management/sessions/revoke', { session_id: betaSession }, client.tenantApiKeys.beta)).status).toBe(200);
    expect((await post(twin, '/user_management/sessions/revoke', { session_id: alphaSession }, client.tenantApiKeys.beta)).status).toBe(404);
  }));

  it('never lets a tenant key authenticate an exchange, so another tenant cannot spend a code or refresh token', () => withTwin(async twin => {
    const beta = PRINCIPALS['beta.member'];
    const code = await signInCode(twin, beta.id);
    for (const key of [client.tenantApiKeys.alpha, client.tenantApiKeys.gamma, client.tenantApiKeys.beta]) {
      expect(await error(await exchange(twin, code, { client_secret: key }))).toEqual([401, 'invalid_client']);
    }
    const session = await (await exchange(twin, code)).json() as { refresh_token: string };
    expect(await error(await refresh(twin, session.refresh_token, { client_secret: client.tenantApiKeys.alpha }))).toEqual([401, 'invalid_client']);
    expect(await error(await refresh(twin, session.refresh_token, { client_secret: client.tenantApiKeys.alpha, organization_id: TENANTS.alpha.id }))).toEqual([401, 'invalid_client']);
    expect((await refresh(twin, session.refresh_token)).status).toBe(200);
  }));

  it('signs client_id into tokens and a verifier rejects a token issued to another client', () => withSeed(seed => {
    seed.workos!.clients.push({ id: 'client_twin_other', redirect_uris: [callback] });
    seed.workos!.api_keys.push({ key: 'twin_api_key_other', client_id: 'client_twin_other' });
  }, async twin => {
    const code = twin.control.workos.authorize({ clientId: 'client_twin_other', redirectUri: callback, userId: PRINCIPALS['gamma.gm'].id });
    expect(await error(await exchange(twin, code))).toEqual([400, 'invalid_grant']);
    const other = await (await authenticate(twin, {
      client_id: 'client_twin_other', client_secret: 'twin_api_key_other', grant_type: 'authorization_code', code,
    })).json() as { access_token: string };
    const now = twin.state.snapshot().now;
    await expect(verifyAccessToken(twin, other.access_token, now, 'client_twin_other')).resolves.toMatchObject({ client_id: 'client_twin_other' });
    await expect(verifyAccessToken(twin, other.access_token, now)).rejects.toThrow(/bad (issuer|client_id)/);
    const forged = JSON.parse(Buffer.from(other.access_token.split('.')[1], 'base64url').toString());
    expect(forged.client_id).toBe('client_twin_other');
    expect(forged).not.toHaveProperty('aud');
  }));
});
