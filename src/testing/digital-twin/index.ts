import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { createTwinFetch } from './egress.js';
import { json, readBody } from './http.js';
import { authorizeGoogle, handleGoogle } from './providers/google.js';
import { authorizeMeeting, handleMeeting, issueMeetingTokens } from './providers/meeting-mcp.js';
import { createJwtSigner } from './jwt.js';
import { createSlackHandler } from './providers/slack.js';
import { createWorkosProvider, isWorkosPath } from './providers/workos.js';
import { digest, TwinState } from './state.js';
import type { DigitalTwinSeed, FaultRule, GoogleAuthorization, MeetingProvider } from './state.js';

export { TwinEgressError } from './egress.js';
export { WorkosControlError } from './providers/workos.js';
export {
  MULTITENANT_CLOCK, PRINCIPALS, ROLE_PERMISSIONS, ROLES, TENANTS, WORKOS_TWIN_CLIENT, multitenantSeed,
} from './seeds/multitenant.js';
export type { Principal, RoleKey, TenantKey } from './seeds/multitenant.js';
export type {
  DigitalTwinSeed, FaultResponse, FaultRule, GoogleAccountSeed, GoogleAuthorization, MeetingProvider, MeetingSeed,
  MeetingUserSeed, SlackMessage, SlackUserSeed, SlackWorkspaceSeed, TwinProvider, TwinRequestLog,
  WorkosApiKeySeed, WorkosIdentitySeed, WorkosMembershipSeed, WorkosOrganizationSeed, WorkosSeed, WorkosUserSeed,
} from './state.js';
/** Loopback test fixture. See {@link startDigitalTwin} for clock and routing details. */
export type DigitalTwin = Awaited<ReturnType<typeof startDigitalTwin>>;

/**
 * Start an isolated, loopback-only HTTP fixture. Use synthetic provider credentials.
 * Slack ID token iat/exp use the Twin clock. Set the JWT verifier's wall clock
 * to the Twin clock when testing age and expiry.
 * Use twin.urls.tactiqMcp or twin.urls.plaudMcp with ordinary fetch for MCP OAuth
 * discovery, which returns loopback URLs.
 * Phase 1 routes fail closed for unsupported services such as Google Meet.
 */
export async function startDigitalTwin({ seed = {}, host = '127.0.0.1' }: {
  seed?: DigitalTwinSeed;
  host?: '127.0.0.1';
} = {}) {
  if (host !== '127.0.0.1') throw new Error('Digital Twin requires IPv4 loopback');
  const initial = structuredClone(seed);
  let state = new TwinState(initial);
  const nonce = randomBytes(24).toString('base64url');
  const slack = await createSlackHandler();
  const workos = createWorkosProvider(await createJwtSigner());
  let origin: string;
  const reset = (replacement = initial) => { state = new TwinState(replacement); };
  const inject = (rule: FaultRule) => state.inject(rule);
  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', origin);
    const path = url.pathname;
    if (path.startsWith('/__twin/')) {
      if (req.socket.remoteAddress !== host || req.headers['x-twin-nonce'] !== nonce) {
        return json(res, { error: 'forbidden' }, 403);
      }
      if (path === '/__twin/state' && req.method === 'GET') return json(res, state.snapshot());
      if (req.method === 'POST') {
        const body = await readBody(req);
        if (path === '/__twin/seed') reset(body as DigitalTwinSeed);
        else if (path === '/__twin/reset') reset();
        else if (path === '/__twin/faults') state.inject({ ...body, times: body.times === 'Infinity' ? Infinity : body.times });
        else return json(res, { error: 'not_found' }, 404);
        return json(res, { ok: true });
      }
      return json(res, { error: 'not_found' }, 404);
    }
    const current = state;
    if (path.startsWith('/slack/')) return slack(current, url, req, res);
    if (path.startsWith('/google/')) return handleGoogle(current, url, req, res);
    if (isWorkosPath(path)) return workos.handle(current, origin, url, req, res);
    const provider = /^\/(?:\.well-known\/[^/]+\/)?(tactiq|plaud)(?:\/|$)/.exec(path)?.[1] as MeetingProvider | undefined;
    if (provider) return handleMeeting(current, provider, origin, url, req, res);
    return json(res, { error: 'not_found' }, 404);
  }
  const server = createServer((request, response) => {
    void route(request, response).catch(error => {
      if (response.headersSent) response.destroy();
      else if (error instanceof SyntaxError || error instanceof RangeError || error instanceof URIError || error instanceof TypeError) {
        json(response, { error: 'invalid_request' }, 400);
      } else json(response, { error: 'internal_error' }, 500);
    });
  });
  const listening = once(server, 'listening');
  server.listen(0, host);
  await listening;
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing Twin listener address');
  origin = `http://${host}:${address.port}`;

  let closing: Promise<void> | undefined;
  return {
    origin, nonce,
    urls: {
      slackApi: `${origin}/slack/api`,
      slackOpenIdKeys: `${origin}/slack/openid/connect/keys`,
      slackOpenIdToken: `${origin}/slack/api/openid.connect.token`,
      slackOpenIdUserInfo: `${origin}/slack/api/openid.connect.userInfo`,
      googleOAuthToken: `${origin}/google/oauth2/token`,
      googleUserInfo: `${origin}/google/openid/v1/userinfo`,
      googleGmail: `${origin}/google/gmail/gmail/v1`,
      googleDocs: `${origin}/google/docs/v1`,
      googleDrive: `${origin}/google/www/drive/v3`,
      googleCalendar: `${origin}/google/www/calendar/v3`,
      tactiqMcp: `${origin}/tactiq/mcp`,
      plaudMcp: `${origin}/plaud/mcp`,
      /**
       * Base URL for a WorkOS client that uses ordinary fetch (path A). With twin.fetch, keep https://api.workos.com
       * instead (path B), and send the browser-side GET /user_management/authorize through twin.fetch as well.
       * Mixing workosApi with twin.fetch is refused as an unregistered origin.
       */
      workosApi: origin,
      workosJwks: (clientId: string) => `${origin}/sso/jwks/${encodeURIComponent(clientId)}`,
    },
    fetch: createTwinFetch(origin),
    inject,
    advanceClock(ms: number) {
      if (!Number.isSafeInteger(ms) || ms < 0 || !Number.isFinite(new Date(state.now + ms).getTime())) {
        throw new RangeError('Invalid Twin clock advance');
      }
      state.now += ms;
    },
    get requests() { return structuredClone(state.requests) as ReadonlyArray<(typeof state.requests)[number]>; },
    control: {
      google: {
        authorize: (authorization: GoogleAuthorization) => authorizeGoogle(state, authorization),
        revoke(refresh: string) {
          const grant = state.googleGrants.get(refresh);
          if (grant) grant.active = false;
        },
        expireAccess(token: string) {
          const access = state.googleAccess.get(token);
          if (access) access.expiresAt = state.now;
        },
      },
      workos: workos.control(() => state, () => origin),
      slack: {
        history: (channel: string) => structuredClone(state.seed.slack?.workspaces
          .flatMap(workspace => workspace.channels).find(item => item.id === channel)?.messages ?? []),
      },
      meetings: {
        authorize: (provider: MeetingProvider, user: string, clientId: string, redirectUri: string, challenge: string) =>
          authorizeMeeting(state, provider, user, clientId, redirectUri, challenge),
        issueTokens: (provider: MeetingProvider, user: string, clientId?: string) => issueMeetingTokens(state, provider, user, clientId),
        revokeTokens(provider: MeetingProvider, user: string) {
          for (const grant of state.meetingGrants.values()) {
            if (grant.provider === provider && grant.user === user) grant.active = false;
          }
        },
      },
    },
    state: {
      snapshot: () => state.snapshot(),
      digest: () => digest(state.snapshot()),
    },
    reset,
    close() {
      return closing ??= new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}
