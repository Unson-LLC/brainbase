import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { json } from './http.js';
import { authorizeMeeting, handleMeeting } from './providers/meeting-mcp.js';
import { hostedMeetingSeed } from './seeds/hosted.js';
import { TwinState } from './state.js';
import type { DigitalTwinSeed, MeetingProvider } from './state.js';

/**
 * The hosted Digital Twin: the Tactiq and Plaud Twins behind one listener, for a single Cloud Run service.
 *
 * startDigitalTwin stays the loopback-only test fixture. This entry serves only the meeting MCP providers, keeps
 * the control plane (/__twin/*) closed, and builds every OAuth URL from one configured public origin. The origin
 * is never read from Host or X-Forwarded-* headers.
 *
 * Routes, with <p> = tactiq | plaud:
 *   GET  /.well-known/oauth-protected-resource/<p>/mcp   protected resource metadata (RFC 9728)
 *   GET  /.well-known/oauth-authorization-server/<p>     authorization server metadata (RFC 8414)
 *   POST /<p>/register                                    dynamic client registration
 *   GET  /<p>/authorize                                   signs in the provider's one synthetic user, redirects
 *   POST /<p>/token                                       authorization_code and refresh_token grants
 *   POST /<p>/mcp                                         MCP over streamable HTTP, Bearer token
 *   GET  /healthz
 *
 * OAuth state per provider. Each step reads and writes only the state named here:
 *   client  (none) --POST /register--> registered
 *   code    (none) --GET /authorize (registered client, registered redirect_uri, S256 challenge)--> issued
 *           issued --POST /token (same client, redirect_uri and PKCE verifier)--> consumed (deleted)
 *           issued --POST /token that does not match--> issued (unchanged)
 *   grant   (none) --code consumed--> active; there is no revoke route, so a grant stays active for the process
 *   access  (none) --code consumed or refresh on an active grant--> valid
 *           valid --wall clock reaches expiresAt (1 hour)--> expired
 * All state lives in memory. A restart forgets every client, code, grant and token.
 */

export interface HostedTwinConfig {
  /** The https origin clients reach, such as the Cloud Run URL. Omitted: http://127.0.0.1:<port>, loopback only. */
  publicOrigin?: string;
  /** Listen address. 0.0.0.0 only with an https publicOrigin. */
  host: '0.0.0.0' | '127.0.0.1';
  port: number;
}

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const REQUEST_LOG_LIMIT = 500;

function parsePort(value: string | undefined): number {
  const text = value === undefined || value === '' ? '8080' : value;
  const port = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(port) || port > 65535) {
    throw new RangeError(`PORT must be an integer from 0 to 65535, got ${JSON.stringify(value)}`);
  }
  return port;
}

/** Validates an origin given by configuration and returns it in canonical form. */
export function parsePublicOrigin(value: string): { origin: string; loopback: boolean } {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(`TWIN_PUBLIC_ORIGIN is not a URL: ${JSON.stringify(value)}`);
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new TypeError('TWIN_PUBLIC_ORIGIN must be an origin only, without a path, query, fragment or user');
  }
  const loopback = LOOPBACK_NAMES.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new TypeError('TWIN_PUBLIC_ORIGIN must use https (http only for localhost or 127.0.0.1)');
  }
  return { origin: url.origin, loopback };
}

/**
 * Reads the hosted Twin configuration from environment variables.
 * - PORT: listen port (Cloud Run sets it). Default 8080.
 * - TWIN_PUBLIC_ORIGIN: the https origin, such as https://twin-xxxx.a.run.app. Required on Cloud Run (K_SERVICE set).
 *   Without it the Twin binds 127.0.0.1 and names itself http://127.0.0.1:<port>.
 */
export function resolveHostedTwinConfig(env: Record<string, string | undefined>): HostedTwinConfig {
  const port = parsePort(env.PORT);
  const raw = env.TWIN_PUBLIC_ORIGIN;
  if (raw === undefined || raw === '') {
    if (env.K_SERVICE) throw new Error('TWIN_PUBLIC_ORIGIN is required on Cloud Run; the Twin does not guess its origin');
    return { host: '127.0.0.1', port };
  }
  const { origin, loopback } = parsePublicOrigin(raw);
  return { publicOrigin: origin, host: loopback ? '127.0.0.1' : '0.0.0.0', port };
}

function soleUser(seed: DigitalTwinSeed, provider: MeetingProvider): string {
  const users = seed[provider]?.users ?? [];
  if (users.length !== 1) throw new Error(`Hosted Twin needs exactly one ${provider} user to sign in, found ${users.length}`);
  return users[0].id;
}

function authorize(
  state: TwinState, provider: MeetingProvider, user: string, origin: string, url: URL, res: ServerResponse,
) {
  const query = url.searchParams;
  const issuer = `${origin}/${provider}`;
  const redirectUri = query.get('redirect_uri') ?? '';
  const resource = query.get('resource');
  if (query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256'
    || (resource !== null && resource !== `${issuer}/mcp`)) {
    return json(res, { error: 'invalid_request' }, 400, { 'cache-control': 'no-store' });
  }
  let code: string;
  try {
    // Checks the client, its registered redirect_uri, the user and the challenge before it issues a code.
    code = authorizeMeeting(state, provider, user, query.get('client_id') ?? '', redirectUri, query.get('code_challenge') ?? '');
  } catch {
    // An unverified redirect_uri gets no redirect.
    return json(res, { error: 'invalid_request' }, 400, { 'cache-control': 'no-store' });
  }
  const target = new URL(redirectUri);
  target.searchParams.set('code', code);
  const clientState = query.get('state');
  if (clientState !== null) target.searchParams.set('state', clientState);
  target.searchParams.set('iss', issuer);
  res.writeHead(302, { location: target.toString(), 'cache-control': 'no-store' });
  res.end();
}

/** Starts the hosted Twin. `seed` defaults to the synthetic hosted seed; `clock` to the wall clock. */
export async function startHostedTwin(config: HostedTwinConfig & { seed?: DigitalTwinSeed; clock?: () => number }) {
  const { host, port } = config;
  if (host === '0.0.0.0' && !config.publicOrigin?.startsWith('https://')) {
    throw new Error('Hosted Twin listens beyond loopback only with an https public origin');
  }
  const clock = config.clock ?? Date.now;
  const seed = config.seed ?? hostedMeetingSeed(new Date(clock()));
  const users = { tactiq: soleUser(seed, 'tactiq'), plaud: soleUser(seed, 'plaud') };
  const state = new TwinState(seed);
  let origin = config.publicOrigin ?? '';

  async function route(req: IncomingMessage, res: ServerResponse) {
    // The Twin clock follows the wall clock, so access tokens expire and refresh as they do at the provider.
    state.now = Math.max(state.now, clock());
    const url = new URL(req.url ?? '/', origin);
    const path = url.pathname;
    if (path === '/healthz' && req.method === 'GET') return json(res, { ok: true });
    const provider = /^\/(?:\.well-known\/[^/]+\/)?(tactiq|plaud)(?:\/|$)/.exec(path)?.[1] as MeetingProvider | undefined;
    if (!provider) return json(res, { error: 'not_found' }, 404);
    if (path === `/${provider}/authorize` && req.method === 'GET') {
      return authorize(state, provider, users[provider], origin, url, res);
    }
    return handleMeeting(state, provider, origin, url, req, res);
  }

  const server = createServer((request, response) => {
    void route(request, response).catch(error => {
      if (response.headersSent) response.destroy();
      else if (error instanceof SyntaxError || error instanceof RangeError || error instanceof URIError || error instanceof TypeError) {
        json(response, { error: 'invalid_request' }, 400);
      } else json(response, { error: 'internal_error' }, 500);
    }).finally(() => {
      // The request log only names routes. Keep the newest entries so a long-running service stays bounded.
      if (state.requests.length > REQUEST_LOG_LIMIT) state.requests.splice(0, state.requests.length - REQUEST_LOG_LIMIT);
    });
  });
  const listening = once(server, 'listening');
  server.listen(port, host);
  await listening;
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing hosted Twin listener address');
  origin ||= `http://127.0.0.1:${address.port}`;

  let closing: Promise<void> | undefined;
  return {
    origin,
    port: address.port,
    urls: { tactiqMcp: `${origin}/tactiq/mcp`, plaudMcp: `${origin}/plaud/mcp` },
    /** Read-only view for tests and logs. */
    snapshot: () => state.snapshot(),
    close() {
      return closing ??= new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}
export type HostedTwin = Awaited<ReturnType<typeof startHostedTwin>>;
