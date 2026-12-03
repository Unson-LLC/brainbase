import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import {
  resolveMcpToolSchemaProfile,
  type McpToolSchemaProfile,
} from '../mcp-tool-schema-portability.js';

/**
 * Per-request / per-session HTTP MCP schema profile resolution for MCP hosts.
 *
 * Schema normalization and portability validation live in the canonical OSS module
 * `mcp-tool-schema-portability`.
 */

type JsonObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export const MCP_SCHEMA_PROFILE_HEADER = 'x-brainbase-schema-profile';
export const MCP_SCHEMA_PROFILE_QUERY_PARAM = 'schema_profile';
export const MCP_SESSION_ID_HEADER = 'mcp-session-id';

const GEMINI_CLIENT_PATTERN = /(?:gemini|antigravity|google[-_]?genai|vertex[-_]?ai)/i;
const STANDARD_CLIENT_PATTERN = /(?:claude|anthropic|codex|openai|chatgpt)/i;
const MCP_HTTP_SESSION_ID_PATTERN = /^bb1\.(g|s)\.[A-Za-z0-9_-]{8,128}$/;

export type ExplicitSchemaProfileParseResult =
  | { ok: true; profile: McpToolSchemaProfile | null }
  | { ok: false; value: string };

export function parseExplicitMcpSchemaProfile(
  raw: string | readonly string[] | undefined,
): ExplicitSchemaProfileParseResult {
  if (raw === undefined) return { ok: true, profile: null };
  const entries = (Array.isArray(raw) ? raw : [raw])
    .flatMap((entry) => entry.split(','))
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) return { ok: true, profile: null };

  let resolved: McpToolSchemaProfile | null = null;
  for (const entry of entries) {
    const normalized = entry.toLowerCase();
    if (normalized !== 'standard' && normalized !== 'gemini') {
      return { ok: false, value: entry };
    }
    if (resolved !== null && resolved !== normalized) {
      return { ok: false, value: entries.join(',') };
    }
    resolved = normalized;
  }
  return { ok: true, profile: resolved };
}

export function detectMcpSchemaProfileFromClientIdentifier(
  value: string | undefined,
): McpToolSchemaProfile | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (GEMINI_CLIENT_PATTERN.test(trimmed)) return 'gemini';
  if (STANDARD_CLIENT_PATTERN.test(trimmed)) return 'standard';
  return null;
}

export function extractInitializeClientName(body: unknown): string | undefined {
  const messages = Array.isArray(body) ? body : [body];
  for (const message of messages) {
    if (!isPlainObject(message) || message.method !== 'initialize') continue;
    const params = message.params;
    if (!isPlainObject(params)) continue;
    const clientInfo = params.clientInfo;
    if (!isPlainObject(clientInfo)) continue;
    if (typeof clientInfo.name === 'string' && clientInfo.name.trim()) {
      return clientInfo.name.trim();
    }
    if (typeof clientInfo.title === 'string' && clientInfo.title.trim()) {
      return clientInfo.title.trim();
    }
  }
  return undefined;
}

export function isInitializeJsonRpcBody(body: unknown): boolean {
  const messages = Array.isArray(body) ? body : [body];
  return messages.some((message) => isPlainObject(message) && message.method === 'initialize');
}

export function createMcpHttpSchemaSessionId(
  profile: McpToolSchemaProfile,
  token: string = randomUUID(),
): string {
  return `bb1.${profile === 'gemini' ? 'g' : 's'}.${token}`;
}

export function decodeMcpHttpSchemaSessionId(
  sessionId: string | undefined,
): McpToolSchemaProfile | null {
  if (typeof sessionId !== 'string') return null;
  const match = MCP_HTTP_SESSION_ID_PATTERN.exec(sessionId.trim());
  if (!match) return null;
  return match[1] === 'g' ? 'gemini' : 'standard';
}

interface SessionProfileEntry {
  profile: McpToolSchemaProfile;
  lastAccessedAt: number;
}

/**
 * Bounded LRU + TTL session store mapping HTTP `mcp-session-id` values to the
 * schema profile determined at `initialize` time.
 */
export class McpHttpSchemaSessionStore {
  private readonly entries = new Map<string, SessionProfileEntry>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: {
    maxEntries?: number;
    ttlMs?: number;
    now?: () => number;
  } = {}) {
    this.maxEntries = options.maxEntries ?? 1024;
    this.ttlMs = options.ttlMs ?? 24 * 60 * 60 * 1000;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  get(sessionId: string | undefined): McpToolSchemaProfile | null {
    if (!sessionId) return null;
    const entry = this.entries.get(sessionId);
    if (!entry) return null;
    const now = this.now();
    if (now - entry.lastAccessedAt > this.ttlMs) {
      this.entries.delete(sessionId);
      return null;
    }
    entry.lastAccessedAt = now;
    return entry.profile;
  }

  set(sessionId: string, profile: McpToolSchemaProfile): void {
    const now = this.now();
    this.evictExpired(now);
    if (!this.entries.has(sessionId) && this.entries.size >= this.maxEntries) {
      let oldestKey: string | undefined;
      let oldestTime = Infinity;
      for (const [key, entry] of this.entries.entries()) {
        if (entry.lastAccessedAt < oldestTime) {
          oldestTime = entry.lastAccessedAt;
          oldestKey = key;
        }
      }
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(sessionId, { profile, lastAccessedAt: now });
  }

  delete(sessionId: string | undefined): void {
    if (!sessionId) return;
    this.entries.delete(sessionId);
  }

  private evictExpired(now: number): void {
    for (const [key, entry] of this.entries.entries()) {
      if (now - entry.lastAccessedAt > this.ttlMs) {
        this.entries.delete(key);
      }
    }
  }
}

export type HttpMcpSchemaProfileSource =
  | 'query'
  | 'header'
  | 'initialize_client_info'
  | 'session'
  | 'user_agent'
  | 'env';

export type HttpMcpSchemaProfileResolution =
  | {
    ok: true;
    profile: McpToolSchemaProfile;
    source: HttpMcpSchemaProfileSource;
    isInitialize: boolean;
    sessionId?: string;
  }
  | {
    ok: false;
    error: 'invalid_schema_profile';
    message: string;
  };

function firstHeaderString(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (Array.isArray(value)) {
    const joined = value.map((item) => item.trim()).filter(Boolean).join(' ');
    return joined || undefined;
  }
  return undefined;
}

/**
 * Resolve the schema profile for a single HTTP MCP request (`/mcp` or `/mcp/agent`).
 *
 * Precedence:
 * 1. Explicit override: `?schema_profile=gemini|standard` > `X-Brainbase-Schema-Profile`
 *    (fail-closed with `invalid_schema_profile` if present and invalid).
 * 2. On `initialize`: `params.clientInfo.name` > `User-Agent` > env fallback.
 *    Binds a stateless + in-memory `mcp-session-id` for subsequent requests.
 * 3. On non-`initialize`: `mcp-session-id` (in-memory store or stateless prefix)
 *    > `User-Agent` > env fallback.
 */
export function resolveHttpMcpSchemaProfile(input: {
  url?: string;
  headers?: IncomingHttpHeaders;
  body?: unknown;
  env?: NodeJS.ProcessEnv;
  sessionStore?: McpHttpSchemaSessionStore;
}): HttpMcpSchemaProfileResolution {
  const headers = input.headers ?? {};
  let queryValues: string[] = [];
  if (typeof input.url === 'string' && input.url.includes('?')) {
    try {
      const parsedUrl = new URL(input.url, 'http://localhost');
      queryValues = parsedUrl.searchParams.getAll(MCP_SCHEMA_PROFILE_QUERY_PARAM);
    } catch {
      queryValues = [];
    }
  }

  const queryParsed = parseExplicitMcpSchemaProfile(queryValues.length > 0 ? queryValues : undefined);
  if (!queryParsed.ok) {
    return {
      ok: false,
      error: 'invalid_schema_profile',
      message: `Invalid ${MCP_SCHEMA_PROFILE_QUERY_PARAM} value "${queryParsed.value}". Expected "standard" or "gemini".`,
    };
  }

  const headerParsed = parseExplicitMcpSchemaProfile(headers[MCP_SCHEMA_PROFILE_HEADER]);
  if (!headerParsed.ok) {
    return {
      ok: false,
      error: 'invalid_schema_profile',
      message: `Invalid ${MCP_SCHEMA_PROFILE_HEADER} header value "${headerParsed.value}". Expected "standard" or "gemini".`,
    };
  }

  const isInitialize = isInitializeJsonRpcBody(input.body);
  const requestSessionId = firstHeaderString(headers[MCP_SESSION_ID_HEADER]);
  const userAgent = firstHeaderString(headers['user-agent']);
  const envProfile = resolveMcpToolSchemaProfile(input.env);

  let profile: McpToolSchemaProfile;
  let source: HttpMcpSchemaProfileSource;

  if (queryParsed.profile !== null) {
    profile = queryParsed.profile;
    source = 'query';
  } else if (headerParsed.profile !== null) {
    profile = headerParsed.profile;
    source = 'header';
  } else if (isInitialize) {
    const clientNameProfile = detectMcpSchemaProfileFromClientIdentifier(extractInitializeClientName(input.body));
    if (clientNameProfile !== null) {
      profile = clientNameProfile;
      source = 'initialize_client_info';
    } else {
      const uaProfile = detectMcpSchemaProfileFromClientIdentifier(userAgent);
      if (uaProfile !== null) {
        profile = uaProfile;
        source = 'user_agent';
      } else {
        profile = envProfile;
        source = 'env';
      }
    }
  } else {
    const sessionProfile =
      input.sessionStore?.get(requestSessionId)
      ?? decodeMcpHttpSchemaSessionId(requestSessionId);
    if (sessionProfile !== null) {
      profile = sessionProfile;
      source = 'session';
    } else {
      const uaProfile = detectMcpSchemaProfileFromClientIdentifier(userAgent);
      if (uaProfile !== null) {
        profile = uaProfile;
        source = 'user_agent';
      } else {
        profile = envProfile;
        source = 'env';
      }
    }
  }

  if (isInitialize && !(Array.isArray(input.body) && input.body.length > 1)) {
    const sessionId = createMcpHttpSchemaSessionId(profile);
    input.sessionStore?.set(sessionId, profile);
    return { ok: true, profile, source, isInitialize: true, sessionId };
  }

  return {
    ok: true,
    profile,
    source,
    isInitialize,
    ...(requestSessionId ? { sessionId: requestSessionId } : {}),
  };
}
