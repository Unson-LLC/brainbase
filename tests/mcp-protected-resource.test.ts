import type { ServerResponse } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMcpProtectedResourceConfig,
  handleMcpProtectedResourceMetadataRequest,
  isMcpProtectedResourceMetadataEndpoint,
  mcpBearerChallenge,
  resolveMcpProtectedResourceConfigFromEnv,
  runServer,
  startMcpHttpServer,
} from '../src/server.js';

const RESOURCE = 'https://mcp.example.test/runtime-mcp/mcp';
const ISSUER = 'https://auth.example.test';
const METADATA_PATH = '/.well-known/oauth-protected-resource/runtime-mcp/mcp';
const config = createMcpProtectedResourceConfig({
  resource: RESOURCE,
  authorizationServers: [ISSUER],
  scopesSupported: ['brainbase.read', 'brainbase.tasks'],
});

const servers: HttpServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

function capture() {
  const calls: Array<{ kind: string; status?: number; headers?: Record<string, string>; body?: string }> = [];
  const response = {
    writeHead(status: number, headers: Record<string, string>) { calls.push({ kind: 'writeHead', status, headers }); },
    end(body: string) { calls.push({ kind: 'end', body }); },
  } as unknown as Pick<ServerResponse, 'writeHead' | 'end'>;
  return { calls, response };
}

async function listen(options: Partial<Parameters<typeof startMcpHttpServer>[0]> = {}): Promise<string> {
  const server = await startMcpHttpServer({
    port: 0,
    authenticate: () => null,
    createServer: () => { throw new Error('unauthenticated request reached the server factory'); },
    ...options,
  });
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return `http://127.0.0.1:${address.port}`;
}

describe('MCP OAuth protected resource metadata (RFC 9728)', () => {
  it('publishes only the configured discovery values with a fixed content type and cache policy', () => {
    const { calls, response } = capture();
    expect(handleMcpProtectedResourceMetadataRequest({ method: 'GET', url: METADATA_PATH }, response, config)).toBe(true);
    expect(calls).toEqual([
      {
        kind: 'writeHead',
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
      },
      {
        kind: 'end',
        body: JSON.stringify({
          resource: RESOURCE,
          authorization_servers: [ISSUER],
          scopes_supported: ['brainbase.read', 'brainbase.tasks'],
          bearer_methods_supported: ['header'],
        }),
      },
    ]);
    expect(mcpBearerChallenge(config)).toBe(`Bearer resource_metadata="https://mcp.example.test${METADATA_PATH}"`);
  });

  it('serves the path-insertion and bare well-known paths for an exact GET only', () => {
    expect(config.metadataPaths).toEqual([METADATA_PATH, '/.well-known/oauth-protected-resource']);
    expect(isMcpProtectedResourceMetadataEndpoint('GET', '/.well-known/oauth-protected-resource', config)).toBe(true);
    for (const request of [
      { method: 'POST', url: METADATA_PATH },
      { method: 'GET', url: `${METADATA_PATH}?v=1` },
      { method: 'GET', url: '/.well-known/oauth-protected-resource/mcp' },
    ]) {
      const { calls, response } = capture();
      expect(handleMcpProtectedResourceMetadataRequest(request, response, config)).toBe(false);
      expect(calls).toEqual([]);
    }
  });

  it('omits scopes_supported when none are configured and accepts an explicit public metadata URL', () => {
    const bare = createMcpProtectedResourceConfig({
      resource: 'https://mcp.example.test',
      authorizationServers: [ISSUER],
      metadataUrl: 'https://public.example.test/.well-known/oauth-protected-resource',
    });
    expect(bare.metadataPaths).toEqual(['/.well-known/oauth-protected-resource']);
    expect(mcpBearerChallenge(bare)).toBe('Bearer resource_metadata="https://public.example.test/.well-known/oauth-protected-resource"');
    const { calls, response } = capture();
    handleMcpProtectedResourceMetadataRequest({ method: 'GET', url: '/.well-known/oauth-protected-resource' }, response, bare);
    expect(JSON.parse(calls[1].body!)).toEqual({
      resource: 'https://mcp.example.test',
      authorization_servers: [ISSUER],
      bearer_methods_supported: ['header'],
    });
  });

  it('fails loudly on malformed configuration', () => {
    for (const input of [
      { resource: 'http://mcp.example.test/mcp', authorizationServers: [ISSUER] },
      { resource: 'https://user:pw@mcp.example.test/mcp', authorizationServers: [ISSUER] },
      { resource: 'https://mcp.example.test/mcp?x=1', authorizationServers: [ISSUER] },
      { resource: RESOURCE, authorizationServers: [] },
      { resource: RESOURCE, authorizationServers: ['https://auth.example.test/path'] },
      { resource: RESOURCE, authorizationServers: [ISSUER], scopesSupported: ['bad scope'] },
      { resource: RESOURCE, authorizationServers: [ISSUER], metadataUrl: 'ftp://x' },
    ]) {
      expect(() => createMcpProtectedResourceConfig(input)).toThrow();
    }
    expect(createMcpProtectedResourceConfig({ resource: 'http://127.0.0.1:3000/mcp', authorizationServers: ['http://localhost:4000'] }).resource)
      .toBe('http://127.0.0.1:3000/mcp');
  });

  it('reads the configuration from env, carries no default, and rejects half configuration', () => {
    expect(resolveMcpProtectedResourceConfigFromEnv({})).toBeNull();
    expect(resolveMcpProtectedResourceConfigFromEnv({
      MCP_HTTP_OAUTH_RESOURCE: RESOURCE,
      MCP_HTTP_OAUTH_ISSUER: ISSUER,
      MCP_HTTP_OAUTH_SCOPES: 'brainbase.read brainbase.tasks',
    })).toEqual(config);
    expect(() => resolveMcpProtectedResourceConfigFromEnv({ MCP_HTTP_OAUTH_RESOURCE: RESOURCE })).toThrow(/MCP_HTTP_OAUTH_ISSUER/u);
    expect(() => resolveMcpProtectedResourceConfigFromEnv({ MCP_HTTP_OAUTH_ISSUER: ISSUER })).toThrow(/MCP_HTTP_OAUTH_RESOURCE/u);
    expect(() => resolveMcpProtectedResourceConfigFromEnv({ MCP_HTTP_OAUTH_RESOURCE: 'nope', MCP_HTTP_OAUTH_ISSUER: ISSUER })).toThrow();
  });

  it('returns the metadata and an RFC 9728 challenge through the running HTTP server', async () => {
    const baseUrl = await listen({ protectedResource: config });
    const metadata = await fetch(`${baseUrl}${METADATA_PATH}`);
    expect(metadata.status).toBe(200);
    expect(metadata.headers.get('content-type')).toMatch(/^application\/json/u);
    expect(metadata.headers.get('cache-control')).toBe('public, max-age=300');
    expect(await metadata.json()).toEqual({
      resource: RESOURCE,
      authorization_servers: [ISSUER],
      scopes_supported: ['brainbase.read', 'brainbase.tasks'],
      bearer_methods_supported: ['header'],
    });
    expect((await fetch(`${baseUrl}/.well-known/oauth-protected-resource`)).status).toBe(200);
    expect((await fetch(`${baseUrl}${METADATA_PATH}?v=1`)).status).toBe(404);

    const unauthorized = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get('www-authenticate')).toBe(mcpBearerChallenge(config));
    await unauthorized.text();
  });

  it('reads env when no explicit configuration is given, and serves nothing when disabled', async () => {
    const env = { MCP_HTTP_OAUTH_RESOURCE: RESOURCE, MCP_HTTP_OAUTH_ISSUER: ISSUER };
    const fromEnv = await listen({ env });
    expect((await fetch(`${fromEnv}${METADATA_PATH}`)).status).toBe(200);

    const disabled = await listen({ env, protectedResource: null });
    expect((await fetch(`${disabled}${METADATA_PATH}`)).status).toBe(404);
    const plain = await fetch(`${disabled}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(plain.headers.get('www-authenticate')).toBe('Bearer');
    await plain.text();

    await expect(startMcpHttpServer({
      port: 0,
      env: { MCP_HTTP_OAUTH_RESOURCE: RESOURCE },
      createServer: () => { throw new Error('unreachable'); },
    })).rejects.toThrow(/MCP_HTTP_OAUTH_ISSUER/u);
  });

  it('runServer passes the metadata through the HTTP transport', async () => {
    const server = await runServer({
      transport: 'http',
      port: 0,
      protectedResource: config,
      authenticate: () => null,
      createServer: () => { throw new Error('unreachable'); },
    });
    servers.push(server);
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    expect((await fetch(`http://127.0.0.1:${address.port}${METADATA_PATH}`)).status).toBe(200);
  });
});
