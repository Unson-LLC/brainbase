import { once } from 'node:events';
import { expect, it } from 'vitest';
import { createServer, startMcpHttpServer } from '../src/server.js';

it('reports an occupied port and permits a fresh start after it is released', async () => {
  const open = await startMcpHttpServer({ port: 0, createServer: () => createServer() });
  const address = open.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
  const { port } = address;
  try {
    await expect(startMcpHttpServer({ port, createServer: () => createServer() }))
      .rejects.toMatchObject({ code: 'EADDRINUSE' });
  } finally {
    const closed = once(open, 'close');
    open.close();
    await closed;
  }
  const restarted = await startMcpHttpServer({ port, createServer: () => createServer() });
  try {
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });
  } finally {
    const closed = once(restarted, 'close');
    restarted.close();
    await closed;
  }
});
