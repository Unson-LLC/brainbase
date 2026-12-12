/**
 * Resolver transport and authentication ports for the Judgment Host.
 *
 * The Judgment Host accepts any `resolver` function. This module supplies two
 * ready-made ones that an organization host can assemble without copying the
 * transport rules:
 *
 * - `createRemoteJudgmentResolver` posts the canonical request to a remote
 *   Resolver endpoint. Credentials come only from an injected
 *   `JudgmentHostAuthPort`; the default port sends no Authorization header.
 * - `createInlineJudgmentResolver` calls an in-process callback once, with a
 *   timeout and no retry.
 *
 * Authorization rules (checked with a TLC model before implementation):
 * - A credential is sent only over https, or over http to a loopback host.
 * - When the auth port throws or returns a malformed credential, the request
 *   is not sent at all. It never falls back to an unauthenticated request.
 * - The auth port is asked again on every attempt, so a refreshed credential
 *   is used for a retry.
 * - 401 and 403 are terminal and are not retried.
 * - Redirects are refused, so a credential never follows a redirect.
 * - Errors carry fixed reason codes only, never credential or URL values.
 *
 * Receipt verification stays in the Host: these resolvers only return the
 * receipt the Resolver reported as managed.
 */
import type { JudgmentReceipt, JudgmentRequest } from './judgment-host.js';

type MaybePromise<T> = T | PromiseLike<T>;

export interface JudgmentHostAuthorization {
  readonly scheme: 'bearer';
  readonly token: string;
}

export interface JudgmentHostAuthContext {
  /** The Resolver endpoint the credential would be sent to. */
  readonly endpoint: URL;
  /** 1-based attempt number. */
  readonly attempt: number;
}

/**
 * Supplies the credential for one Resolver attempt.
 *
 * Return `null` to send the request without an Authorization header. Throw
 * when a credential is required but unavailable: the request is then not sent.
 */
export interface JudgmentHostAuthPort {
  authorize(context: JudgmentHostAuthContext): MaybePromise<JudgmentHostAuthorization | null>;
}

/** Default auth port: never sends an Authorization header. */
export const NO_JUDGMENT_HOST_AUTH: JudgmentHostAuthPort = Object.freeze({
  authorize: () => null
});

export type JudgmentResolver = (request: JudgmentRequest) => Promise<JudgmentReceipt>;

export const DEFAULT_JUDGMENT_RESOLVER_TIMEOUT_MS = 15_000;
export const DEFAULT_JUDGMENT_RESOLVER_MAX_ATTEMPTS = 3;
const MAX_JUDGMENT_RESOLVER_ATTEMPTS = 5;

/** Reasons a remote Resolver may report that are worth one more attempt. */
export const TRANSIENT_JUDGMENT_RESOLVER_REASONS: ReadonlySet<string> = new Set([
  'brainbase_api_unavailable',
  'judgment_host_bridge_failed',
  'judgment_host_transport_failed'
]);
const TRANSIENT_HTTP_STATUSES = new Set([429, 502, 503, 504]);
const REPORTED_REASON_PATTERN = /^(?:judgment_|brainbase_)[a-z0-9_]{1,100}$/u;
const HEADER_SAFE_TOKEN = /^[\x21-\x7e]+$/u;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export class JudgmentResolverError extends Error {
  readonly reason: string;
  readonly transient: boolean;
  readonly httpStatus?: number;

  constructor(reason: string, { transient = false, httpStatus }: { transient?: boolean; httpStatus?: number } = {}) {
    super(reason);
    this.name = 'JudgmentResolverError';
    this.reason = reason;
    this.transient = transient;
    if (httpStatus !== undefined) this.httpStatus = httpStatus;
  }
}

/** https anywhere, or plain http only to a loopback host. */
export function isCredentialTransportSafe(endpoint: URL): boolean {
  if (endpoint.protocol === 'https:') return true;
  return endpoint.protocol === 'http:' && LOOPBACK_HOSTS.has(endpoint.hostname);
}

export interface RemoteJudgmentResolverOptions {
  endpoint: string | URL;
  /** Defaults to `NO_JUDGMENT_HOST_AUTH`. */
  auth?: JudgmentHostAuthPort;
  fetch?: typeof globalThis.fetch;
  /** Per-attempt timeout. Defaults to 15000 ms. */
  timeoutMs?: number;
  /** 1 to 5. Defaults to 3. Only transient failures are retried. */
  maxAttempts?: number;
}

function parseEndpoint(endpoint: string | URL): URL {
  try {
    const url = new URL(String(endpoint));
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('unsupported protocol');
    return url;
  } catch {
    throw new JudgmentResolverError('judgment_host_endpoint_invalid');
  }
}

function positiveInteger(value: number | undefined, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > max) throw new TypeError('judgment_resolver_option_invalid');
  return value;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function authorizationHeader(
  auth: JudgmentHostAuthPort,
  endpoint: URL,
  attempt: number
): Promise<string | null> {
  let authorization: JudgmentHostAuthorization | null;
  try {
    authorization = await auth.authorize({ endpoint: new URL(endpoint.href), attempt });
  } catch {
    throw new JudgmentResolverError('judgment_host_auth_unavailable');
  }
  if (authorization === null || authorization === undefined) return null;
  if (!record(authorization)
    || authorization.scheme !== 'bearer'
    || typeof authorization.token !== 'string'
    || !HEADER_SAFE_TOKEN.test(authorization.token)) {
    throw new JudgmentResolverError('judgment_host_auth_invalid');
  }
  if (!isCredentialTransportSafe(endpoint)) throw new JudgmentResolverError('judgment_host_auth_transport_unsafe');
  return `Bearer ${authorization.token}`;
}

async function remoteAttempt(
  request: JudgmentRequest,
  endpoint: URL,
  auth: JudgmentHostAuthPort,
  fetchImpl: typeof globalThis.fetch,
  timeoutMs: number,
  attempt: number
): Promise<JudgmentReceipt> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const authorization = await authorizationHeader(auth, endpoint, attempt);
  if (authorization) headers.authorization = authorization;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response: Response;
    try {
      response = await fetchImpl(endpoint.href, {
        method: 'POST',
        headers,
        redirect: 'error',
        body: JSON.stringify(request),
        signal: controller.signal
      });
    } catch {
      throw new JudgmentResolverError(
        controller.signal.aborted ? 'judgment_host_timeout' : 'judgment_host_transport_failed',
        { transient: true }
      );
    }
    const httpStatus = response.status;
    // Authentication failures stay identifiable even when a proxy returns HTML.
    if (httpStatus === 401) throw new JudgmentResolverError('judgment_host_unauthorized', { httpStatus });
    if (httpStatus === 403) throw new JudgmentResolverError('judgment_host_forbidden', { httpStatus });
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new JudgmentResolverError('judgment_host_response_invalid', { httpStatus });
    }
    if (response.ok && record(payload) && payload.management_status === 'managed' && record(payload.receipt)) {
      return payload.receipt as unknown as JudgmentReceipt;
    }
    const reported = record(payload) && typeof payload.reason === 'string' && REPORTED_REASON_PATTERN.test(payload.reason)
      ? payload.reason
      : 'judgment_host_response_invalid';
    throw new JudgmentResolverError(reported, {
      httpStatus,
      transient: TRANSIENT_HTTP_STATUSES.has(httpStatus) && TRANSIENT_JUDGMENT_RESOLVER_REASONS.has(reported)
    });
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * A Resolver that posts the canonical request to a remote endpoint. The
 * response must be `{ management_status: 'managed', receipt }`.
 */
export function createRemoteJudgmentResolver(options: RemoteJudgmentResolverOptions): JudgmentResolver {
  const endpoint = parseEndpoint(options.endpoint);
  const auth = options.auth ?? NO_JUDGMENT_HOST_AUTH;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new TypeError('judgment_resolver_fetch_unavailable');
  const timeoutMs = positiveInteger(options.timeoutMs, DEFAULT_JUDGMENT_RESOLVER_TIMEOUT_MS);
  const maxAttempts = positiveInteger(options.maxAttempts, DEFAULT_JUDGMENT_RESOLVER_MAX_ATTEMPTS, MAX_JUDGMENT_RESOLVER_ATTEMPTS);
  return async (request) => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await remoteAttempt(request, endpoint, auth, fetchImpl, timeoutMs, attempt);
      } catch (error) {
        lastError = error;
        if (!(error instanceof JudgmentResolverError) || !error.transient) throw error;
      }
    }
    throw lastError;
  };
}

export type InlineJudgmentResolverCallback = (
  request: JudgmentRequest,
  context: { signal: AbortSignal }
) => MaybePromise<unknown>;

export interface InlineJudgmentResolverOptions {
  /** Per-call timeout. Defaults to 15000 ms. */
  timeoutMs?: number;
  /** Reasons the callback may report as-is. Others become `judgment_host_bridge_failed`. */
  allowedReasons?: Iterable<string>;
}

/**
 * A Resolver that calls an in-process callback exactly once. The callback may
 * still be finishing after a timeout, so it is never retried and never falls
 * back to another transport: that would create a second resolution.
 */
export function createInlineJudgmentResolver(
  callback: InlineJudgmentResolverCallback,
  options: InlineJudgmentResolverOptions = {}
): JudgmentResolver {
  if (typeof callback !== 'function') throw new TypeError('judgment_resolver_callback_invalid');
  const timeoutMs = positiveInteger(options.timeoutMs, DEFAULT_JUDGMENT_RESOLVER_TIMEOUT_MS);
  const allowedReasons = new Set(options.allowedReasons ?? []);
  const reasonOf = (value: unknown): string | null => {
    const reason = record(value) ? value.reason ?? value.message : null;
    return typeof reason === 'string' && (reason === 'judgment_host_timeout' || allowedReasons.has(reason)) ? reason : null;
  };
  return async (request) => {
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const payload = await Promise.race([
        Promise.resolve().then(() => callback(request, { signal: controller.signal })),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            reject(new JudgmentResolverError('judgment_host_timeout'));
            controller.abort();
          }, timeoutMs);
        })
      ]);
      if (record(payload) && payload.management_status === 'managed' && record(payload.receipt)) {
        return payload.receipt as unknown as JudgmentReceipt;
      }
      throw new JudgmentResolverError(reasonOf(payload) ?? 'judgment_host_bridge_failed');
    } catch (error) {
      throw new JudgmentResolverError(reasonOf(error) ?? 'judgment_host_bridge_failed');
    } finally {
      clearTimeout(timeout);
    }
  };
}
