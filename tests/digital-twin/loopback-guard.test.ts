import { createServer } from 'node:http';
import net, { connect } from 'node:net';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { LoopbackGuardError, isLoopbackAddress, takeRefused } from '../../scripts/digital-twin/loopback-guard.mjs';

const marker = Symbol.for('brainbase.digital-twin.loopback-guard.wrapper');
// Read while this module is evaluated: the setup file must already have installed the guard.
const atImport = { fetch: globalThis.fetch, connect: net.Socket.prototype.connect };

it('is installed before test modules are evaluated', () => {
  expect(marker in atImport.fetch).toBe(true);
  expect(marker in atImport.connect).toBe(true);
});

it('treats only loopback IPs as loopback', () => {
  for (const address of ['127.0.0.1', '127.8.9.10', '::1', '[::1]', '::ffff:127.0.0.1']) expect(isLoopbackAddress(address), address).toBe(true);
  for (const address of ['10.0.0.1', '192.0.2.1', '::', '2001:db8::1', '::ffff:192.0.2.1', 'localhost']) expect(isLoopbackAddress(address), address).toBe(false);
});

it('refuses ordinary fetch, redirect hops, raw sockets and non-loopback name resolution, and records each one', async () => {
  // Documentation-only names and addresses (RFC 2606, RFC 5737): nothing would answer even without the guard.
  await expect(fetch('https://api.workos.com/user_management/users/x')).rejects.toBeInstanceOf(LoopbackGuardError);
  await expect(fetch('http://example.invalid/')).rejects.toBeInstanceOf(LoopbackGuardError);

  const server = createServer((request, response) => {
    if (request.url === '/ok') return response.end('ok');
    response.writeHead(302, { location: 'http://example.invalid/next' }).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  const origin = `http://127.0.0.1:${port}`;
  try {
    expect(await (await fetch(`${origin}/ok`)).text()).toBe('ok');
    expect((await fetch(`${origin}/redirect`, { redirect: 'manual' })).status).toBe(302);
    await expect(fetch(`${origin}/redirect`)).rejects.toBeInstanceOf(LoopbackGuardError);

    // localhost passes only when every resolved address is loopback.
    const local = connect({ host: 'localhost', port, family: 4 });
    await once(local, 'connect');
    local.destroy();
    const lookup = (_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) =>
      options.all ? callback(null, [{ address: '203.0.113.5', family: 4 }]) : callback(null, '203.0.113.5', 4);
    const poisoned = connect({ host: 'localhost', port, lookup } as net.NetConnectOpts);
    expect((await once(poisoned, 'error'))[0]).toBeInstanceOf(LoopbackGuardError);
  } finally {
    server.close();
  }

  // Other names are refused before any DNS lookup; IPs outside loopback are refused by address.
  const named = connect({ host: 'example.invalid', port: 443 });
  expect((await once(named, 'error'))[0]).toBeInstanceOf(LoopbackGuardError);
  const socket = connect({ host: '192.0.2.1', port: 443 });
  expect((await once(socket, 'error'))[0]).toBeInstanceOf(LoopbackGuardError);
  const byPort = connect(443, '198.51.100.7');
  expect((await once(byPort, 'error'))[0]).toBeInstanceOf(LoopbackGuardError);

  expect(takeRefused()).toEqual([
    'https://api.workos.com', 'http://example.invalid', 'http://example.invalid', 'localhost -> 203.0.113.5',
    'example.invalid:443', '192.0.2.1:443', '198.51.100.7:443',
  ]);
});
