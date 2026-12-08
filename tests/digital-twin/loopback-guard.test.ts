import { createServer } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { LoopbackGuardError, takeRefused, useLoopbackGuard } from './loopback-guard.js';

useLoopbackGuard();

it('refuses ordinary fetch, redirect hops and raw sockets outside loopback, and records each one', async () => {
  // Documentation-only addresses (RFC 2606, RFC 5737): nothing would answer even without the guard.
  await expect(fetch('https://api.workos.com/user_management/users/x')).rejects.toBeInstanceOf(LoopbackGuardError);
  await expect(fetch('http://example.invalid/')).rejects.toBeInstanceOf(LoopbackGuardError);

  const server = createServer((request, response) => {
    if (request.url === '/ok') return response.end('ok');
    response.writeHead(302, { location: 'http://example.invalid/next' }).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    expect(await (await fetch(`${origin}/ok`)).text()).toBe('ok');
    expect((await fetch(`${origin}/redirect`, { redirect: 'manual' })).status).toBe(302);
    await expect(fetch(`${origin}/redirect`)).rejects.toBeInstanceOf(LoopbackGuardError);
  } finally {
    server.close();
  }

  const socket = connect({ host: '192.0.2.1', port: 443 });
  const [failure] = await once(socket, 'error');
  expect(failure).toBeInstanceOf(LoopbackGuardError);
  const byPort = connect(443, '198.51.100.7');
  expect((await once(byPort, 'error'))[0]).toBeInstanceOf(LoopbackGuardError);

  expect(takeRefused()).toEqual([
    'https://api.workos.com', 'http://example.invalid', 'http://example.invalid', '192.0.2.1:443', '198.51.100.7:443',
  ]);
});
