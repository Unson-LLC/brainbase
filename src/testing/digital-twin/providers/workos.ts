import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { bearer, field, json, readBody, record } from '../http.js';
import type { Body } from '../http.js';
import type { JwtSigner } from '../jwt.js';
import type { FaultResponse, TwinState, WorkosApiKeySeed, WorkosGrant, WorkosSeed, WorkosUserSeed } from '../state.js';

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const ACCESS_TTL_MS = 300_000;
const CODE_TTL_MS = 600_000;
const DEVICE_TTL_MS = 300_000;
const DEVICE_INTERVAL_S = 5;

/** Map a request to a WorkOS operation. The authenticate operation is named after its grant type. */
function resolve(path: string): { method: string; operation: string | ((body: Body) => string); id?: string } | undefined {
  if (path === '/user_management/authorize') return { method: 'GET', operation: 'authorize' };
  if (path === '/user_management/authorize/device') return { method: 'POST', operation: 'authorize.device' };
  if (path === '/user_management/authenticate') {
    return {
      method: 'POST',
      operation: body => {
        const grant = field(body, 'grant_type');
        if (grant === 'authorization_code' || grant === 'refresh_token') return `authenticate.${grant}`;
        return grant === DEVICE_GRANT ? 'authenticate.device_code' : 'authenticate';
      },
    };
  }
  if (path === '/user_management/sessions/revoke') return { method: 'POST', operation: 'sessions.revoke' };
  if (path === '/user_management/organization_memberships') return { method: 'GET', operation: 'organization_memberships.list' };
  let match = /^\/user_management\/users\/([^/]+)(?:\/(identities|sessions))?$/.exec(path);
  if (match) {
    const operation = match[2] === 'identities' ? 'users.identities' : match[2] === 'sessions' ? 'sessions.list' : 'users.get';
    return { method: 'GET', operation, id: decodeURIComponent(match[1]) };
  }
  match = /^\/organizations\/([^/]+)$/.exec(path);
  if (match) return { method: 'GET', operation: 'organizations.get', id: decodeURIComponent(match[1]) };
  match = /^\/sso\/jwks\/([^/]+)$/.exec(path);
  if (match) return { method: 'GET', operation: 'jwks', id: decodeURIComponent(match[1]) };
  return undefined;
}

export function isWorkosPath(path: string) {
  return path.startsWith('/user_management/') || path.startsWith('/organizations/') || path.startsWith('/sso/jwks/');
}

function seedOf(state: TwinState): WorkosSeed {
  const seed = state.seed.workos;
  if (!seed) throw new Error('The Twin seed has no WorkOS section');
  return seed;
}

function iso(state: TwinState, at?: number) {
  return new Date(at ?? Date.parse(state.seed.clock?.now ?? '2026-12-02T00:00:00Z')).toISOString();
}

function activeMembership(seed: WorkosSeed, userId: string, organizationId: string) {
  return seed.memberships.find(item => item.user_id === userId && item.organization_id === organizationId
    && (item.status ?? 'active') === 'active');
}

function isBot(seed: WorkosSeed, userId: string) {
  return seed.memberships.some(item => item.user_id === userId && (seed.bot_roles ?? []).includes(item.role));
}

/** Loopback redirect URIs match on any port (RFC 8252 section 7.3). Others match exactly. */
function redirectAllowed(registered: string[], requested: string) {
  let target: URL;
  try { target = new URL(requested); } catch { return false; }
  return registered.some(uri => {
    if (uri === requested) return true;
    const known = new URL(uri);
    return known.protocol === 'http:' && target.protocol === 'http:' && known.hostname === '127.0.0.1'
      && target.hostname === '127.0.0.1' && known.pathname === target.pathname && known.search === target.search;
  });
}

function userObject(state: TwinState, user: WorkosUserSeed) {
  return {
    object: 'user', id: user.id, email: user.email, email_verified: user.email_verified === true,
    first_name: user.first_name ?? null, last_name: user.last_name ?? null, profile_picture_url: null,
    created_at: iso(state), updated_at: iso(state),
  };
}

export class WorkosControlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkosControlError';
  }
}

export function createWorkosProvider(signer: JwtSigner) {
  const issuer = (origin: string, clientId: string) => `${origin}/user_management/${clientId}`;

  function permissionsFor(seed: WorkosSeed, grant: WorkosGrant) {
    const role = grant.organizationId ? activeMembership(seed, grant.userId, grant.organizationId)?.role : undefined;
    return { role, permissions: grant.permissions ?? (role ? seed.roles[role] ?? [] : []) };
  }

  function accessToken(state: TwinState, origin: string, sessionId: string) {
    const session = state.workos.sessions.get(sessionId)!;
    const { role, permissions } = permissionsFor(seedOf(state), session);
    const jti = state.next('jti');
    const iat = Math.floor(state.now / 1000);
    state.workos.access.set(jti, { session: sessionId, expiresAt: state.now + ACCESS_TTL_MS });
    return signer.sign({
      iss: issuer(origin, session.clientId), client_id: session.clientId, sub: session.userId, sid: sessionId,
      ...(session.organizationId ? { org_id: session.organizationId, role } : {}),
      permissions: [...permissions], iat, exp: iat + ACCESS_TTL_MS / 1000, jti,
    });
  }

  function startSession(state: TwinState, origin: string, grant: WorkosGrant & { publicClient: boolean }) {
    const sessionId = state.next('session_twin');
    const refresh = state.next('refresh_twin');
    state.workos.sessions.set(sessionId, { ...grant, status: 'active', refresh, createdAt: state.now });
    state.workos.refresh.set(refresh, { session: sessionId, active: true });
    const user = seedOf(state).users.find(item => item.id === grant.userId)!;
    return {
      user: userObject(state, user),
      ...(grant.organizationId ? { organization_id: grant.organizationId } : {}),
      access_token: accessToken(state, origin, sessionId),
      refresh_token: refresh,
      authentication_method: grant.authenticationMethod,
    };
  }

  function defaultGrant(state: TwinState, userId: string, organizationId?: string): Omit<WorkosGrant, 'clientId'> {
    const seed = seedOf(state);
    const user = seed.users.find(item => item.id === userId);
    if (!user) throw new WorkosControlError('Unknown Twin WorkOS user');
    if (isBot(seed, userId)) throw new WorkosControlError('A bot cannot sign in or approve a device');
    const active = seed.memberships.filter(item => item.user_id === userId && (item.status ?? 'active') === 'active');
    if (organizationId && !activeMembership(seed, userId, organizationId)) {
      throw new WorkosControlError('The user has no active membership in that organization');
    }
    return {
      userId,
      organizationId: organizationId ?? (active.length === 1 ? active[0].organization_id : null),
      authenticationMethod: user.identities?.some(item => item.provider === 'SlackOAuth') ? 'SlackOAuth' : 'Password',
    };
  }

  function deviceByUserCode(state: TwinState, userCode: string) {
    for (const [code, device] of state.workos.devices) if (device.userCode === userCode) return { code, device };
    throw new WorkosControlError('Unknown Twin device user code');
  }

  /** Test-side controls. They stand in for the person in the browser and for the WorkOS dashboard. */
  function control(current: () => TwinState, origin: () => string) {
    return {
      issuer: (clientId: string) => issuer(origin(), clientId),
      /** Queue the person who completes the next GET /user_management/authorize. */
      signInAs(userId: string, options: { organizationId?: string } = {}) {
        current().workos.signIns.push(defaultGrant(current(), userId, options.organizationId));
      },
      /** Issue an authorization code without the HTTP redirect. */
      authorize(input: { clientId: string; redirectUri: string; userId: string; organizationId?: string; codeChallenge?: string }) {
        const state = current();
        const client = seedOf(state).clients.find(item => item.id === input.clientId);
        if (!client || !redirectAllowed(client.redirect_uris, input.redirectUri)) throw new WorkosControlError('Invalid Twin client or redirect URI');
        const code = state.next('code_twin');
        state.workos.codes.set(code, {
          clientId: input.clientId, ...defaultGrant(state, input.userId, input.organizationId), redirectUri: input.redirectUri,
          ...(input.codeChallenge ? { challenge: input.codeChallenge } : {}), expiresAt: state.now + CODE_TTL_MS,
        });
        return code;
      },
      approveDevice(userCode: string, userId: string, options: { organizationId?: string } = {}) {
        const state = current();
        const { device } = deviceByUserCode(state, userCode);
        if (device.status !== 'pending' || state.now >= device.expiresAt) throw new WorkosControlError('The device code is not pending');
        device.grant = { clientId: device.clientId, ...defaultGrant(state, userId, options.organizationId) };
        device.status = 'authorized';
      },
      denyDevice(userCode: string) {
        const state = current();
        const { device } = deviceByUserCode(state, userCode);
        if (device.status !== 'pending' || state.now >= device.expiresAt) throw new WorkosControlError('The device code is not pending');
        device.status = 'denied';
      },
      revokeSession(sessionId: string) {
        const state = current();
        const session = state.workos.sessions.get(sessionId);
        if (!session) throw new WorkosControlError('Unknown Twin session');
        revoke(state, sessionId);
      },
      /** Issue tokens to a bot. The permissions may narrow the bot role but never widen it. */
      issueBotToken(userId: string, options: { clientId?: string; permissions?: string[] } = {}) {
        const state = current();
        const seed = seedOf(state);
        const membership = seed.memberships.find(item => item.user_id === userId && (item.status ?? 'active') === 'active');
        if (!membership || !(seed.bot_roles ?? []).includes(membership.role)) throw new WorkosControlError('Not a Twin bot principal');
        const allowed = seed.roles[membership.role] ?? [];
        const permissions = options.permissions ?? allowed;
        if (permissions.some(item => !allowed.includes(item))) throw new WorkosControlError('Bot permissions exceed the bot role');
        const clientId = options.clientId ?? seed.clients[0]?.id;
        if (!seed.clients.some(item => item.id === clientId)) throw new WorkosControlError('Unknown Twin client');
        return startSession(state, origin(), {
          clientId: clientId!, userId, organizationId: membership.organization_id, authenticationMethod: 'Bot',
          permissions: [...permissions], publicClient: false,
        });
      },
    };
  }

  function revoke(state: TwinState, sessionId: string) {
    const session = state.workos.sessions.get(sessionId)!;
    session.status = 'revoked';
    const refresh = state.workos.refresh.get(session.refresh);
    if (refresh) refresh.active = false;
  }

  function applyFault(fault: FaultResponse, req: IncomingMessage, res: ServerResponse) {
    if ('timeout' in fault) {
      // Close the connection without a response. The caller sees a network error at once, with no wait.
      req.socket.destroy();
      return;
    }
    if ('tokenExpired' in fault) return json(res, { code: 'token_expired', message: 'The access token has expired' }, 401);
    if (!('status' in fault)) throw new TypeError('Unsupported WorkOS fault');
    if (fault.status === 429) {
      return json(res, { code: 'rate_limited', message: 'Rate limit exceeded' }, 429, { 'retry-after': String(fault.retryAfter) });
    }
    if (fault.status === 403) return json(res, { error: { code: fault.code } }, 403);
    if (fault.status === 401) return json(res, { code: 'unauthorized', message: 'Unauthorized' }, 401);
    return json(res, { code: 'service_unavailable', message: 'Service unavailable' }, 503);
  }

  async function handle(state: TwinState, origin: string, url: URL, req: IncomingMessage, res: ServerResponse) {
    const route = resolve(url.pathname);
    if (!route || !state.seed.workos) return json(res, { code: 'not_found', message: 'Not found' }, 404);
    if (req.method !== route.method) return json(res, { code: 'method_not_allowed', message: 'Method not allowed' }, 405);
    const body = { ...Object.fromEntries(url.searchParams), ...await readBody(req) };
    const operation = typeof route.operation === 'string' ? route.operation : route.operation(body);
    record(state, 'workos', operation, req);
    // Order: route, record, fault, authentication, then state changes. A fault never consumes a code or token.
    const fault = state.takeFault('workos', operation);
    if (fault) return applyFault(fault, req, res);

    const seed = seedOf(state);
    const oauthError = (error: string, description: string, status = 400) =>
      json(res, { error, error_description: description }, status);

    if (operation === 'jwks') {
      return seed.clients.some(item => item.id === route.id)
        ? json(res, { keys: [signer.jwk] }) : json(res, { code: 'entity_not_found', message: 'Client not found' }, 404);
    }

    if (operation === 'authorize') {
      const client = seed.clients.find(item => item.id === field(body, 'client_id'));
      if (!client) return oauthError('invalid_client', 'Unknown client');
      const redirectUri = field(body, 'redirect_uri');
      if (!redirectAllowed(client.redirect_uris, redirectUri)) return oauthError('invalid_redirect_uri', 'Redirect URI is not registered');
      const target = new URL(redirectUri);
      const redirect = (params: Record<string, string>) => {
        for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
        if (field(body, 'state')) target.searchParams.set('state', field(body, 'state'));
        res.writeHead(302, { location: target.toString() });
        res.end();
      };
      if (field(body, 'response_type') !== 'code') return redirect({ error: 'unsupported_response_type' });
      const challenge = field(body, 'code_challenge');
      if (challenge && field(body, 'code_challenge_method') !== 'S256') return redirect({ error: 'invalid_request' });
      const signIn = state.workos.signIns.shift();
      if (!signIn) return redirect({ error: 'access_denied', error_description: 'No Twin sign-in is queued' });
      const requestedOrganization = field(body, 'organization_id');
      if (requestedOrganization && requestedOrganization !== signIn.organizationId) {
        if (!activeMembership(seed, signIn.userId, requestedOrganization)) {
          return redirect({ error: 'access_denied', error_description: 'Not a member of the organization' });
        }
        signIn.organizationId = requestedOrganization;
      }
      const code = state.next('code_twin');
      state.workos.codes.set(code, {
        clientId: client.id, ...signIn, redirectUri, ...(challenge ? { challenge } : {}), expiresAt: state.now + CODE_TTL_MS,
      });
      return redirect({ code });
    }

    if (operation === 'authorize.device') {
      const client = seed.clients.find(item => item.id === field(body, 'client_id'));
      if (!client) return oauthError('invalid_client', 'Unknown client');
      const deviceCode = state.next('device_code_twin');
      const userCode = `TWIN-${String(state.sequence).padStart(4, '0')}`;
      state.workos.devices.set(deviceCode, {
        clientId: client.id, userCode, status: 'pending', expiresAt: state.now + DEVICE_TTL_MS, interval: DEVICE_INTERVAL_S,
      });
      const verification = `${origin}/device`;
      return json(res, {
        device_code: deviceCode, user_code: userCode, verification_uri: verification,
        verification_uri_complete: `${verification}?user_code=${userCode}`,
        expires_in: DEVICE_TTL_MS / 1000, interval: DEVICE_INTERVAL_S,
      });
    }

    if (operation.startsWith('authenticate')) {
      const clientId = field(body, 'client_id');
      if (!seed.clients.some(item => item.id === clientId)) return oauthError('invalid_client', 'Unknown client', 401);
      const secret = field(body, 'client_secret');
      // Client authentication runs before any lookup, so a caller without the key cannot consume a code.
      // Only an environment-wide key authenticates a client. Tenant-scoped keys serve the management API alone,
      // so a key for one tenant can never exchange a code or refresh token issued to another.
      if (secret && !seed.api_keys.some(item => item.key === secret && item.client_id === clientId && !item.organizations)) {
        return oauthError('invalid_client', 'Client authentication failed', 401);
      }
      if (operation === 'authenticate') return oauthError('unsupported_grant_type', 'Unsupported grant type');

      if (operation === 'authenticate.authorization_code') {
        const value = field(body, 'code');
        const code = state.workos.codes.get(value);
        if (!code || code.clientId !== clientId) return oauthError('invalid_grant', 'Invalid authorization code');
        if (!secret && !code.challenge) return oauthError('invalid_client', 'Client authentication required', 401);
        // Consume before the remaining checks: a code that meets a wrong verifier or redirect URI is spent (RFC 6749 section 10.5).
        state.workos.codes.delete(value);
        if (state.now >= code.expiresAt) return oauthError('invalid_grant', 'The authorization code has expired');
        const redirectUri = field(body, 'redirect_uri');
        if (redirectUri && redirectUri !== code.redirectUri) return oauthError('invalid_grant', 'Redirect URI mismatch');
        if (code.challenge) {
          const verifier = field(body, 'code_verifier');
          if (!verifier || createHash('sha256').update(verifier).digest('base64url') !== code.challenge) {
            return oauthError('invalid_grant', 'PKCE verification failed');
          }
        }
        const { redirectUri: _redirect, challenge: _challenge, expiresAt: _expires, ...grant } = code;
        return json(res, startSession(state, origin, { ...grant, publicClient: !secret }));
      }

      if (operation === 'authenticate.refresh_token') {
        const value = field(body, 'refresh_token');
        const refresh = state.workos.refresh.get(value);
        const session = refresh && state.workos.sessions.get(refresh.session);
        if (!refresh || !session || session.clientId !== clientId) return oauthError('invalid_grant', 'Invalid refresh token');
        if (!secret && !session.publicClient) return oauthError('invalid_client', 'Client authentication required', 401);
        if (!refresh.active || session.status !== 'active') return oauthError('invalid_grant', 'Invalid refresh token');
        const organizationId = field(body, 'organization_id');
        if (organizationId && organizationId !== session.organizationId) {
          // Switching organization needs an active membership. Narrowed (bot) sessions never switch.
          if (session.permissions || !activeMembership(seed, session.userId, organizationId)) {
            return oauthError('invalid_grant', 'Organization switch is not allowed');
          }
          session.organizationId = organizationId;
        }
        refresh.active = false;
        const next = state.next('refresh_twin');
        session.refresh = next;
        state.workos.refresh.set(next, { session: refresh.session, active: true });
        const user = seed.users.find(item => item.id === session.userId)!;
        return json(res, {
          user: userObject(state, user), ...(session.organizationId ? { organization_id: session.organizationId } : {}),
          access_token: accessToken(state, origin, refresh.session), refresh_token: next,
          authentication_method: session.authenticationMethod,
        });
      }

      // Device code. Order of answers: consumed, denied, expired, authorized, then the pending poll rate.
      const device = state.workos.devices.get(field(body, 'device_code'));
      if (!device || device.clientId !== clientId) return oauthError('invalid_grant', 'Invalid device code');
      if (device.status === 'consumed') return oauthError('invalid_grant', 'The device code was already used');
      if (device.status === 'denied') return oauthError('access_denied', 'The user denied the request');
      if (state.now >= device.expiresAt) return oauthError('expired_token', 'The device code has expired');
      if (device.status === 'authorized') {
        device.status = 'consumed';
        return json(res, startSession(state, origin, { ...device.grant!, publicClient: true }));
      }
      const early = device.lastPoll !== undefined && state.now - device.lastPoll < device.interval * 1000;
      device.lastPoll = state.now;
      if (early) {
        device.interval += 5;
        return oauthError('slow_down', 'Poll less often');
      }
      return oauthError('authorization_pending', 'The user has not finished');
    }

    // Management API: a synthetic API key in the Authorization header.
    const key: WorkosApiKeySeed | undefined = seed.api_keys.find(item => item.key === bearer(req));
    if (!key) return json(res, { code: 'unauthorized', message: 'Unauthorized' }, 401);
    const visibleOrganization = (id: string) => !key.organizations || key.organizations.includes(id);
    const visibleUser = (id: string) => seed.users.some(user => user.id === id) && (!key.organizations
      || seed.memberships.some(item => item.user_id === id && key.organizations!.includes(item.organization_id)));
    // A session belongs to the organization it was issued for. A session without one is visible only to an environment key.
    const visibleSession = (organizationId: string | null) => organizationId ? visibleOrganization(organizationId) : !key.organizations;
    const notFound = (what: string) => json(res, { code: 'entity_not_found', message: `${what} not found` }, 404);

    switch (operation) {
      case 'users.get':
      case 'users.identities': {
        if (!visibleUser(route.id!)) return notFound('User');
        const user = seed.users.find(item => item.id === route.id)!;
        return json(res, operation === 'users.get' ? userObject(state, user)
          : (user.identities ?? []).map(item => ({ idp_id: item.idp_id, type: item.type, provider: item.provider })));
      }
      case 'sessions.list': {
        if (!visibleUser(route.id!)) return notFound('User');
        const data = [...state.workos.sessions].filter(([, session]) => session.userId === route.id
          && visibleSession(session.organizationId)).map(([id, session]) => ({
          object: 'session', id, user_id: session.userId, organization_id: session.organizationId, status: session.status,
          auth_method: session.authenticationMethod, created_at: iso(state, session.createdAt),
        }));
        return json(res, { data, list_metadata: { before: null, after: null } });
      }
      case 'sessions.revoke': {
        const sessionId = field(body, 'session_id');
        const session = state.workos.sessions.get(sessionId);
        if (!session || !visibleUser(session.userId) || !visibleSession(session.organizationId)) return notFound('Session');
        revoke(state, sessionId);
        return json(res, {});
      }
      case 'organizations.get': {
        const organization = seed.organizations.find(item => item.id === route.id);
        if (!organization || !visibleOrganization(organization.id)) return notFound('Organization');
        return json(res, {
          object: 'organization', id: organization.id, name: organization.name, domains: [],
          created_at: iso(state), updated_at: iso(state),
        });
      }
      default: {
        const userId = field(body, 'user_id');
        const organizationId = field(body, 'organization_id');
        if (!userId && !organizationId) {
          return json(res, { code: 'invalid_request_parameters', message: 'Either user_id or organization_id is required' }, 422);
        }
        const statuses = field(body, 'statuses') ? field(body, 'statuses').split(',') : undefined;
        const limit = field(body, 'limit') ? Number(field(body, 'limit')) : 10;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
          return json(res, { code: 'invalid_request_parameters', message: 'limit must be 1 to 100' }, 422);
        }
        const rows = seed.memberships
          .filter(item => (!userId || item.user_id === userId) && (!organizationId || item.organization_id === organizationId)
            && visibleOrganization(item.organization_id) && (!statuses || statuses.includes(item.status ?? 'active')))
          .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        const after = field(body, 'after');
        const start = after ? rows.findIndex(item => item.id === after) + 1 : 0;
        if (after && start === 0) return json(res, { code: 'invalid_request_parameters', message: 'Unknown cursor' }, 422);
        const page = rows.slice(start, start + limit);
        const more = start + limit < rows.length;
        return json(res, {
          data: page.map(item => ({
            object: 'organization_membership', id: item.id, user_id: item.user_id, organization_id: item.organization_id,
            organization_name: seed.organizations.find(organization => organization.id === item.organization_id)?.name ?? null,
            role: { slug: item.role }, status: item.status ?? 'active', created_at: iso(state), updated_at: iso(state),
          })),
          list_metadata: { before: null, after: more ? page[page.length - 1].id : null },
        });
      }
    }
  }

  return { handle, control };
}
