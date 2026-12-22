import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server as HttpServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createServer,
  LOCAL_GRAPH_SCOPE,
  listBrainbaseTools,
  startMcpHttpServer,
  type BrainbaseServerOptions,
  type BrainbaseToolCallContext
} from '../src/server.js';
import { StreamableHttpRejection } from '../src/streamable-http.js';

interface Caller { personId: string; organizationId: string; scopes: string[] }
interface OrgScope { organizationId: string; projectCodes: string[] }

const orgTool: Tool = {
  name: 'org_echo',
  description: 'Echo the caller and scope.',
  inputSchema: { type: 'object', properties: { project: { type: 'string' } } }
};

async function connect<Auth, Scope>(options: BrainbaseServerOptions<Auth, Scope> = {}) {
  const server = createServer(options);
  const client = new Client({ name: 'host-injection-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

function textOf(result: { content?: unknown }): string {
  const [first] = (result.content ?? []) as Array<{ type: string; text?: string }>;
  return first?.text ?? '';
}

const tempDirs: string[] = [];

/** A v1 Graph makes resolve_entity answer migration_required without reading any other data. */
async function v1DataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'brainbase-host-injection-'));
  tempDirs.push(dir);
  await writeFile(join(dir, 'graph.json'), JSON.stringify({ version: 1, owner: { name: 'Owner' }, entities: [] }), 'utf8');
  return dir;
}

const coreCall = (dataDir: string) => ({
  name: 'resolve_entity',
  arguments: { dataDir, text: 'Atlas', asOf: '2026-08-17T00:00:00.000Z' }
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('createServer without host injection', () => {
  it('keeps the OSS tool list and built-in dispatch', async () => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'local');
    const { client, close } = await connect();
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual(listBrainbaseTools().map((tool) => tool.name));
      expect(listed.tools.some((tool) => tool.name === 'org_echo')).toBe(false);
      const core = await client.callTool(coreCall(await v1DataDir()));
      expect(JSON.parse(textOf(core))).toMatchObject({ status: 'migration_required' });
      await expect(client.callTool({ name: 'resolve_entity', arguments: {} })).rejects.toThrow();
      // Without injection a host tool name falls into the built-in dispatch and fails there.
      await expect(client.callTool({ name: 'org_echo', arguments: {} })).rejects.toThrow();
    } finally {
      await close();
    }
  });

  it('reports the OSS server identity', async () => {
    const { client, close } = await connect();
    try {
      expect(client.getServerVersion()).toEqual({ name: 'brainbase-mcp', version: '0.1.0' });
    } finally {
      await close();
    }
  });
});

describe('createServer with host injection', () => {
  const caller: Caller = { personId: 'person-a', organizationId: 'org-a', scopes: ['graph:read'] };

  it('lists organization tools next to the core tools and passes the caller and resolved scope', async () => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'local');
    const contexts: Array<BrainbaseToolCallContext<Caller, OrgScope>> = [];
    const scopeLog: string[] = [];
    const { client, close } = await connect<Caller, OrgScope>({
      serverInfo: { name: 'host-mcp', version: '9.9.9' },
      auth: { principal: caller },
      organizationTools: {
        list: ({ auth }) => (auth?.scopes.includes('graph:read') ? [orgTool] : []),
        call: (name, args, context) => {
          if (name !== 'org_echo') return undefined;
          contexts.push(context);
          return { content: [{ type: 'text', text: JSON.stringify({ args, scope: context.graphScope }) }] };
        }
      },
      graphScope: {
        resolve: ({ auth, args }) => ({
          organizationId: auth?.organizationId ?? 'none',
          projectCodes: typeof args.project === 'string' ? [args.project] : []
        }),
        run: async (scope, dispatch) => {
          scopeLog.push(`enter:${scope.organizationId}`);
          try {
            return await dispatch();
          } finally {
            scopeLog.push(`exit:${scope.organizationId}`);
          }
        }
      }
    });
    try {
      expect(client.getServerVersion()).toEqual({ name: 'host-mcp', version: '9.9.9' });
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      expect(names).toContain('org_echo');
      expect(names).toContain('get_ontology');

      const echoed = await client.callTool({ name: 'org_echo', arguments: { project: 'alpha' } });
      expect(echoed.isError).not.toBe(true);
      expect(JSON.parse(textOf(echoed))).toEqual({
        args: { project: 'alpha' },
        scope: { organizationId: 'org-a', projectCodes: ['alpha'] }
      });
      expect(contexts[0]?.auth).toEqual(caller);
      expect(scopeLog).toEqual(['enter:org-a', 'exit:org-a']);

      const core = await client.callTool(coreCall(await v1DataDir()));
      expect(JSON.parse(textOf(core))).toMatchObject({ status: 'migration_required' });
      // A built-in tool failure keeps the uninjected JSON-RPC error contract.
      await expect(client.callTool({ name: 'resolve_entity', arguments: {} })).rejects.toThrow();
      expect(scopeLog.slice(0, 4)).toEqual(['enter:org-a', 'exit:org-a', 'enter:org-a', 'exit:org-a']);
    } finally {
      await close();
    }
  });

  it('hides the core tools when the host excludes them', async () => {
    const { client, close } = await connect<Caller, OrgScope>({
      auth: { principal: caller },
      organizationTools: {
        coreTools: 'exclude',
        list: () => [orgTool],
        call: () => undefined
      }
    });
    try {
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['org_echo']);
      const core = await client.callTool({ name: 'get_ontology', arguments: {} });
      expect(core).toMatchObject({ isError: true, content: [{ text: 'Unknown tool: get_ontology' }] });
    } finally {
      await close();
    }
  });

  it('uses the local owner scope when the host injects tools without a scope resolver', async () => {
    let seen: unknown;
    const { client, close } = await connect<Caller, OrgScope>({
      organizationTools: {
        list: () => [orgTool],
        call: (_name, _args, context) => {
          seen = context;
          return { content: [{ type: 'text', text: 'ok' }] };
        }
      }
    });
    try {
      await client.callTool({ name: 'org_echo', arguments: {} });
      expect(seen).toMatchObject({ auth: undefined, graphScope: LOCAL_GRAPH_SCOPE });
    } finally {
      await close();
    }
  });

  it('denies a call before scope resolution and dispatch when authorization fails', async () => {
    const resolve = vi.fn(() => ({ organizationId: 'org-a', projectCodes: [] }));
    const call = vi.fn(() => ({ content: [{ type: 'text' as const, text: 'ran' }] }));
    const { client, close } = await connect<Caller, OrgScope>({
      auth: {
        principal: caller,
        authorizeToolCall: ({ name, auth }) => {
          if (!auth.scopes.includes(`call:${name}`)) throw new Error('tool_denied');
        }
      },
      organizationTools: { list: () => [orgTool], call },
      graphScope: { resolve },
      toolErrorResult: (error, { name }) => ({
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ status: 'error', tool: name, code: (error as Error).message }) }]
      })
    });
    try {
      const denied = await client.callTool({ name: 'org_echo', arguments: {} });
      expect(denied.isError).toBe(true);
      expect(JSON.parse(textOf(denied))).toEqual({ status: 'error', tool: 'org_echo', code: 'tool_denied' });
      expect(resolve).not.toHaveBeenCalled();
      expect(call).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  it('denies a call whose requested scope the caller cannot read', async () => {
    const call = vi.fn(() => ({ content: [{ type: 'text' as const, text: 'ran' }] }));
    const { client, close } = await connect<Caller, OrgScope>({
      auth: { principal: caller },
      organizationTools: { list: () => [orgTool], call },
      graphScope: {
        resolve: ({ args, auth }) => {
          if (args.organization && args.organization !== auth?.organizationId) throw new Error('organization_access_denied');
          return { organizationId: auth?.organizationId ?? '', projectCodes: [] };
        }
      }
    });
    try {
      const denied = await client.callTool({ name: 'org_echo', arguments: { organization: 'org-b' } });
      expect(denied).toMatchObject({ isError: true, content: [{ text: 'Error: organization_access_denied' }] });
      expect(call).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });
});

describe('startMcpHttpServer host injection', () => {
  const servers: HttpServer[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(async (server) => {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }));
  });

  async function listen<Auth, Scope>(options: Parameters<typeof startMcpHttpServer<Auth, Scope>>[0]) {
    const server = await startMcpHttpServer<Auth, Scope>(options);
    servers.push(server);
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
    return `http://127.0.0.1:${address.port}`;
  }

  async function post(baseUrl: string, path: string, body: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body)
    });
    const text = await response.text();
    return { response, body: text ? JSON.parse(text) as Record<string, any> : undefined };
  }

  const listRequest = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
  const callRequest = (name: string, args: Record<string, unknown> = {}) =>
    ({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } });

  it('serves the OSS tools anonymously without injection', async () => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'local');
    const baseUrl = await listen({ port: 0, createServer: () => createServer() });
    const listed = await post(baseUrl, '/mcp', listRequest);
    expect(listed.response.status).toBe(200);
    expect(listed.body?.result?.tools.map((tool: Tool) => tool.name)).toEqual(listBrainbaseTools().map((tool) => tool.name));
    const elsewhere = await post(baseUrl, '/other', listRequest);
    expect(elsewhere.response.status).toBe(404);
  });

  describe('throwing host hooks answer once and keep the listener alive', () => {
    const malformedPath = '/%E0%A4%A';
    const decodingIsMcpPath = (path: string) => decodeURIComponent(path) === '/mcp';

    it('answers 500 when isMcpPath throws and serves the next request', async () => {
      vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'local');
      const reported: unknown[] = [];
      const baseUrl = await listen({
        port: 0,
        isMcpPath: decodingIsMcpPath,
        onError: (error) => { reported.push(error); },
        createServer: () => createServer()
      });
      const failed = await post(baseUrl, malformedPath, listRequest);
      expect(failed.response.status).toBe(500);
      expect(failed.body).toEqual({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
      expect(reported).toHaveLength(1);
      expect(reported[0]).toBeInstanceOf(URIError);
      expect(servers[0]?.listening).toBe(true);
      const next = await post(baseUrl, '/mcp', listRequest);
      expect(next.response.status).toBe(200);
    });

    it('falls back to the Bearer challenge when authChallenge throws or returns an invalid header value', async () => {
      vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'local');
      let mode: 'throw' | 'invalid' = 'throw';
      const baseUrl = await listen<Caller, OrgScope>({
        port: 0,
        authenticate: (request) => (request.headers.authorization === 'Bearer member'
          ? { personId: 'person-a', organizationId: 'org-a', scopes: [] }
          : null),
        authChallenge: () => {
          if (mode === 'throw') throw new Error('challenge boom');
          return 'Bearer resource_metadata="x"\r\nSet-Cookie: injected=1';
        },
        createServer: () => createServer()
      });
      for (const next of ['throw', 'invalid'] as const) {
        mode = next;
        const get = await fetch(`${baseUrl}/mcp`, { headers: { Accept: 'application/json, text/event-stream' } });
        expect(get.status).toBe(401);
        expect(get.headers.get('www-authenticate')).toBe('Bearer');
        expect(get.headers.get('set-cookie')).toBeNull();
        const posted = await post(baseUrl, '/mcp', listRequest);
        expect(posted.response.status).toBe(401);
        expect(posted.response.headers.get('www-authenticate')).toBe('Bearer');
      }
      expect(servers[0]?.listening).toBe(true);
      const authenticated = await post(baseUrl, '/mcp', listRequest, { Authorization: 'Bearer member' });
      expect(authenticated.response.status).toBe(200);
    });

    it('keeps the original response when onError throws and serves the next request', async () => {
      vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'local');
      let failServer = true;
      const onError = vi.fn(() => { throw new Error('onError boom'); });
      const baseUrl = await listen({
        port: 0,
        isMcpPath: decodingIsMcpPath,
        onError,
        createServer: () => {
          if (failServer) throw new Error('server boom');
          return createServer();
        }
      });
      const badPath = await post(baseUrl, malformedPath, listRequest);
      expect(badPath.response.status).toBe(500);
      const badServer = await post(baseUrl, '/mcp', listRequest);
      expect(badServer.response.status).toBe(500);
      expect(badServer.body).toEqual({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
      expect(onError).toHaveBeenCalledTimes(2);
      expect(servers[0]?.listening).toBe(true);
      failServer = false;
      const next = await post(baseUrl, '/mcp', listRequest);
      expect(next.response.status).toBe(200);
    });
  });

  it('answers 405 to GET /mcp without injected authentication, as before', async () => {
    const baseUrl = await listen({ port: 0, createServer: () => createServer() });
    const response = await fetch(`${baseUrl}/mcp`, { headers: { Accept: 'application/json, text/event-stream' } });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST, DELETE');
    expect(response.headers.get('www-authenticate')).toBeNull();
    expect(await response.json()).toEqual({ jsonrpc: '2.0', error: { code: -32000, message: 'GET is not supported' }, id: null });
  });

  it('answers 401 with the resource_metadata challenge to unauthenticated GET and POST /mcp when authentication is injected', async () => {
    const challenge = 'Bearer resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"';
    const createHostServer = vi.fn(() => createServer());
    const baseUrl = await listen<Caller, OrgScope>({
      port: 0,
      authenticate: (request) => (request.headers.authorization === 'Bearer member'
        ? { personId: 'person-a', organizationId: 'org-a', scopes: [] }
        : null),
      authChallenge: () => challenge,
      createServer: createHostServer
    });
    const get = await fetch(`${baseUrl}/mcp`, { headers: { Accept: 'application/json, text/event-stream' } });
    expect(get.status).toBe(401);
    expect(get.headers.get('www-authenticate')).toBe(challenge);
    const posted = await post(baseUrl, '/mcp', listRequest);
    expect(posted.response.status).toBe(401);
    expect(posted.response.headers.get('www-authenticate')).toBe(challenge);
    expect(createHostServer).not.toHaveBeenCalled();
    // An authenticated GET still gets the stateless method answer.
    const authenticatedGet = await fetch(`${baseUrl}/mcp`, {
      headers: { Accept: 'application/json, text/event-stream', Authorization: 'Bearer member' }
    });
    expect(authenticatedGet.status).toBe(405);
  });

  it('echoes a host-chosen session ID in stateless mode without keeping the session', async () => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'local');
    const created: string[] = [];
    const baseUrl = await listen({
      port: 0,
      statelessSessionId: (_scope, body) =>
        (body as { method?: string } | undefined)?.method === 'initialize' ? 'host-session-1' : undefined,
      createServer: (scope) => {
        created.push(scope.requestId);
        return createServer();
      }
    });
    const initialize = {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'host-injection-test', version: '1.0.0' } }
    };
    const initialized = await post(baseUrl, '/mcp', initialize);
    expect(initialized.response.status).toBe(200);
    expect(initialized.response.headers.get('mcp-session-id')).toBe('host-session-1');
    const listed = await post(baseUrl, '/mcp', listRequest);
    expect(listed.response.status).toBe(200);
    expect(created).toHaveLength(2);
  });

  it('issues the host session ID only on initialize and keeps later echoed-ID POSTs stateless', async () => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'local');
    const asked: string[] = [];
    const baseUrl = await listen({
      port: 0,
      // A host that returns the same ID on every request (echoEveryRequest=true).
      statelessSessionId: (_scope, body) => {
        asked.push(String((body as { method?: string } | undefined)?.method));
        return 'host-session-1';
      }
    });
    const send = (payload: object, sessionId?: string) => fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {})
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...payload })
    });
    const init = await send({
      id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'host-injection-test', version: '1.0.0' } }
    });
    const sessionId = init.headers.get('mcp-session-id') ?? undefined;
    await init.text();
    expect(init.status).toBe(200);
    expect(sessionId).toBe('host-session-1');
    const ready = await send({ method: 'notifications/initialized' }, sessionId);
    await ready.text();
    expect(ready.status).toBe(202);
    const listed = await send({ id: 2, method: 'tools/list', params: {} }, sessionId);
    const result = await listed.json() as { error?: { message?: string }; result?: { tools?: unknown[] } };
    expect(listed.status).toBe(200);
    expect(result.error).toBeUndefined();
    expect(result.result?.tools?.length).toBeGreaterThan(0);
    expect(asked).toEqual(['initialize']);
  });

  it('authenticates, authorizes, routes, and scopes requests through the injected hooks', async () => {
    vi.stubEnv('BRAINBASE_PERSONAL_KNOWLEDGE_MODE', 'local');
    const requestScopes: string[] = [];
    const baseUrl = await listen<Caller, OrgScope>({
      port: 0,
      isMcpPath: (path) => path === '/mcp' || /^\/t\/[a-z-]+\/mcp$/u.test(path),
      authenticate: (request) => {
        const header = request.headers.authorization;
        if (header === 'Bearer member') return { personId: 'person-a', organizationId: 'org-a', scopes: ['graph:read'] };
        if (header === 'Bearer expired') {
          throw new StreamableHttpRejection(401, { error: 'token_expired' }, { 'WWW-Authenticate': 'Bearer error="invalid_token"' });
        }
        return null;
      },
      authorize: ({ path, auth }) => {
        const tenant = /^\/t\/([a-z-]+)\/mcp$/u.exec(path)?.[1];
        if (tenant && tenant !== auth?.organizationId) {
          throw new StreamableHttpRejection(403, { error: 'tenant_scope_mismatch' });
        }
      },
      handleAuthenticatedHostRoute: (request, response, auth) => {
        if (request.url !== '/host/whoami') return false;
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ personId: auth?.personId }));
        return true;
      },
      runRequest: async (scope, handle) => {
        requestScopes.push(`${scope.auth?.organizationId}:${scope.path}`);
        await handle();
      },
      serverOptions: () => ({
        organizationTools: {
          coreTools: 'exclude',
          list: ({ auth }) => (auth ? [orgTool] : []),
          call: (name, _args, context) => name === 'org_echo'
            ? { content: [{ type: 'text', text: JSON.stringify({ auth: context.auth, scope: context.graphScope }) }] }
            : undefined
        },
        graphScope: { resolve: ({ auth }) => ({ organizationId: auth?.organizationId ?? '', projectCodes: [] }) }
      })
    });

    const anonymous = await post(baseUrl, '/mcp', listRequest);
    expect(anonymous.response.status).toBe(401);

    const expired = await post(baseUrl, '/mcp', listRequest, { Authorization: 'Bearer expired' });
    expect(expired.response.status).toBe(401);
    expect(expired.response.headers.get('www-authenticate')).toBe('Bearer error="invalid_token"');
    expect(expired.body).toEqual({ error: 'token_expired' });

    const mismatch = await post(baseUrl, '/t/org-b/mcp', listRequest, { Authorization: 'Bearer member' });
    expect(mismatch.response.status).toBe(403);
    expect(mismatch.body).toEqual({ error: 'tenant_scope_mismatch' });

    const listed = await post(baseUrl, '/t/org-a/mcp', listRequest, { Authorization: 'Bearer member' });
    expect(listed.response.status).toBe(200);
    expect(listed.body?.result?.tools.map((tool: Tool) => tool.name)).toEqual(['org_echo']);

    const called = await post(baseUrl, '/mcp', callRequest('org_echo'), { Authorization: 'Bearer member' });
    expect(called.response.status).toBe(200);
    expect(JSON.parse(called.body?.result?.content[0].text)).toEqual({
      auth: { personId: 'person-a', organizationId: 'org-a', scopes: ['graph:read'] },
      scope: { organizationId: 'org-a', projectCodes: [] }
    });
    expect(requestScopes).toEqual(['org-a:/t/org-a/mcp', 'org-a:/mcp']);

    const whoami = await fetch(`${baseUrl}/host/whoami`, { headers: { Authorization: 'Bearer member' } });
    expect(whoami.status).toBe(200);
    expect(await whoami.json()).toEqual({ personId: 'person-a' });
    const whoamiAnonymous = await fetch(`${baseUrl}/host/whoami`);
    expect(whoamiAnonymous.status).toBe(401);
    const missingRoute = await fetch(`${baseUrl}/host/missing`, { headers: { Authorization: 'Bearer member' } });
    expect(missingRoute.status).toBe(404);
  });
});
