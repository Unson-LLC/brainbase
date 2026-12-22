import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * OAuth 2.0 Protected Resource Metadata (RFC 9728) for an HTTP MCP listener.
 *
 * The metadata is unauthenticated, so every advertised value comes from
 * startup configuration and never from the request (Host header, path, query).
 * This module carries no deployment default: an embedding host passes its own
 * resource and authorization server, or sets them in the environment.
 */

/** RFC 9728 well-known prefix; also the full metadata path when the resource has no path. */
export const MCP_PROTECTED_RESOURCE_WELL_KNOWN_PATH = '/.well-known/oauth-protected-resource';

export interface McpProtectedResourceInput {
  /** Protected resource identifier (token audience), an absolute HTTPS URL. */
  resource: string;
  /** Authorization server issuer origins a client uses to obtain a token for the resource. */
  authorizationServers: readonly string[];
  /** Scopes advertised for discovery. Omit or pass an empty list to leave scopes_supported out. */
  scopesSupported?: readonly string[];
  /**
   * Absolute HTTPS URL placed in the 401 challenge's resource_metadata parameter.
   * Defaults to the resource origin plus the RFC 9728 path-insertion location.
   */
  metadataUrl?: string;
}

export interface McpProtectedResourceConfig {
  resource: string;
  authorizationServers: readonly string[];
  scopesSupported: readonly string[];
  /** Paths served unauthenticated: the RFC 9728 path-insertion path, then the bare well-known path. */
  metadataPaths: readonly string[];
  metadataUrl: string;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const SCOPE_PATTERN = /^[\x21\x23-\x5B\x5D-\x7E]+$/u;

function absoluteUrl(value: string, { originOnly = false } = {}): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  // HTTP is accepted only on loopback, for a local listener behind no TLS terminator.
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
  if (!secure || url.username || url.password || url.search || url.hash) return null;
  if (originOnly) return url.pathname === '/' && !value.endsWith('/') ? url.origin : null;
  return url.pathname === '/' && !value.endsWith('/') ? url.origin : url.href;
}

/** RFC 9728 §3.1: https://host/path is described at https://host/.well-known/oauth-protected-resource/path. */
export function mcpProtectedResourceMetadataPath(resource: string): string {
  const { pathname } = new URL(resource);
  return pathname && pathname !== '/'
    ? `${MCP_PROTECTED_RESOURCE_WELL_KNOWN_PATH}${pathname}`
    : MCP_PROTECTED_RESOURCE_WELL_KNOWN_PATH;
}

/** Validate explicit configuration. A malformed value stops startup instead of advertising a wrong flow. */
export function createMcpProtectedResourceConfig(input: McpProtectedResourceInput): McpProtectedResourceConfig {
  const resource = absoluteUrl(String(input.resource ?? '').trim());
  if (!resource) {
    throw new Error('protected resource must be an absolute HTTPS URL without credentials, query, or fragment');
  }
  const issuers = [...(input.authorizationServers ?? [])].map((issuer) => absoluteUrl(String(issuer).trim(), { originOnly: true }));
  if (issuers.length === 0 || issuers.some((issuer) => !issuer)) {
    throw new Error('authorization servers must be absolute HTTPS origins without path, credentials, query, or fragment');
  }
  const scopes = [...(input.scopesSupported ?? [])];
  if (scopes.some((scope) => typeof scope !== 'string' || !SCOPE_PATTERN.test(scope)) || new Set(scopes).size !== scopes.length) {
    throw new Error('protected resource scopes must be unique RFC 6749 scope tokens');
  }
  const metadataPath = mcpProtectedResourceMetadataPath(resource);
  let metadataUrl = `${new URL(resource).origin}${metadataPath}`;
  if (input.metadataUrl !== undefined) {
    const validated = absoluteUrl(String(input.metadataUrl).trim());
    if (!validated) {
      throw new Error('protected resource metadata URL must be an absolute HTTPS URL without credentials, query, or fragment');
    }
    metadataUrl = validated;
  }
  // MCP clients try both the path-insertion location and the bare well-known location.
  const metadataPaths = metadataPath === MCP_PROTECTED_RESOURCE_WELL_KNOWN_PATH
    ? [metadataPath]
    : [metadataPath, MCP_PROTECTED_RESOURCE_WELL_KNOWN_PATH];
  return Object.freeze({
    resource,
    authorizationServers: Object.freeze(issuers as string[]),
    scopesSupported: Object.freeze(scopes),
    metadataPaths: Object.freeze(metadataPaths),
    metadataUrl,
  });
}

function splitScopes(value: string | undefined): string[] {
  return (value ?? '').split(/[\s,]+/u).filter(Boolean);
}

/**
 * Read the configuration from MCP_HTTP_OAUTH_RESOURCE, MCP_HTTP_OAUTH_ISSUER
 * (one or more origins), MCP_HTTP_OAUTH_SCOPES and
 * MCP_HTTP_OAUTH_PUBLIC_METADATA_URL. Returns null when neither the resource
 * nor the issuer is set; setting only one of them is a configuration error.
 */
export function resolveMcpProtectedResourceConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): McpProtectedResourceConfig | null {
  const resource = env.MCP_HTTP_OAUTH_RESOURCE?.trim();
  const issuers = splitScopes(env.MCP_HTTP_OAUTH_ISSUER);
  if (!resource && issuers.length === 0) return null;
  if (!resource) throw new Error('MCP_HTTP_OAUTH_ISSUER requires MCP_HTTP_OAUTH_RESOURCE');
  if (issuers.length === 0) throw new Error('MCP_HTTP_OAUTH_RESOURCE requires MCP_HTTP_OAUTH_ISSUER');
  const metadataUrl = env.MCP_HTTP_OAUTH_PUBLIC_METADATA_URL?.trim();
  return createMcpProtectedResourceConfig({
    resource,
    authorizationServers: issuers,
    scopesSupported: splitScopes(env.MCP_HTTP_OAUTH_SCOPES),
    ...(metadataUrl ? { metadataUrl } : {}),
  });
}

/** Only an exact GET of a configured path is metadata; a query string or other method is not. */
export function isMcpProtectedResourceMetadataEndpoint(
  method: string | undefined,
  url: string | undefined,
  config: McpProtectedResourceConfig,
): boolean {
  return method === 'GET' && url !== undefined && config.metadataPaths.includes(url);
}

/** The metadata document, with keys in RFC 9728 order. */
export function mcpProtectedResourceMetadata(config: McpProtectedResourceConfig): Record<string, unknown> {
  return {
    resource: config.resource,
    authorization_servers: [...config.authorizationServers],
    ...(config.scopesSupported.length > 0 ? { scopes_supported: [...config.scopesSupported] } : {}),
    bearer_methods_supported: ['header'],
  };
}

/** Serve the metadata and return true, or return false without touching the response. */
export function handleMcpProtectedResourceMetadataRequest(
  request: Pick<IncomingMessage, 'method' | 'url'>,
  response: Pick<ServerResponse, 'writeHead' | 'end'>,
  config: McpProtectedResourceConfig,
): boolean {
  if (!isMcpProtectedResourceMetadataEndpoint(request.method, request.url, config)) return false;
  response.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=300',
  });
  response.end(JSON.stringify(mcpProtectedResourceMetadata(config)));
  return true;
}

/** RFC 9728 §5.1 discovery pointer for an unauthenticated MCP request. */
export function mcpBearerChallenge(config: McpProtectedResourceConfig): string {
  return `Bearer resource_metadata="${config.metadataUrl}"`;
}
