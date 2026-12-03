import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createServer, startMcpHttpServer } from '../src/server.js';

it('starts a stateless MCP listener with separate host routing and request authentication', async () => {
  const authenticate = vi.fn((request) =>
    request.headers.authorization === 'Bearer test-token' ? { tenant: 'test' } : null
  );
  const createRequestServer = vi.fn(() => createServer());
  const server = await startMcpHttpServer({
    port: 0,
    authenticate,
    createServer: createRequestServer,
    handleHostRoute(request, response) {
      if (request.url !== '/dedicated') return false;
      response.writeHead(204).end();
      return true;
    },
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
    expect(address.address).toBe('127.0.0.1');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    expect((await fetch(`${baseUrl}/dedicated`)).status).toBe(204);
    expect(authenticate).not.toHaveBeenCalled();
    expect((await fetch(`${baseUrl}/mcp`, { method: 'POST' })).status).toBe(401);

    const initialize = {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    };
    for (const message of [initialize, { jsonrpc: '2.0', id: 2, method: 'tools/list' }]) {
      const response = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          Accept: 'application/json, text/event-stream',
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-token',
        },
        body: JSON.stringify(message),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('mcp-session-id')).toBeNull();
      expect((await response.json()).id).toBe(message.id);
    }
    expect(createRequestServer).toHaveBeenCalledTimes(2);
    expect(createRequestServer).toHaveBeenLastCalledWith(expect.objectContaining({ auth: { tenant: 'test' } }));
  } finally {
    const closed = once(server, 'close');
    server.close();
    await closed;
  }
});
