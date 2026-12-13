import dns from 'node:dns';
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

it('checks every resolved address and the positional connect forms (R3)', async () => {
  const server = createServer((_request, response) => response.end('ok'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  // DNS stub: nothing reaches a resolver or the network. A single-address answer would pick the loopback entry.
  const asked: boolean[] = [];
  const mixed = (_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    asked.push(Boolean(options.all));
    return options.all
      ? callback(null, [{ address: '127.0.0.1', family: 4 }, { address: '203.0.113.5', family: 4 }])
      : callback(null, '127.0.0.1', 4);
  };
  const loopbackOnly = (_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) =>
    options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4);
  const realLookup = dns.lookup;
  const realAutoSelect = net.getDefaultAutoSelectFamily();
  try {
    // Mixed answer on the single-address path (family 4): refused although the picked address is loopback.
    const single = connect({ host: 'localhost', port, family: 4, lookup: mixed } as net.NetConnectOpts);
    expect((await once(single, 'error'))[0]).toBeInstanceOf(LoopbackGuardError);
    expect(asked).toEqual([true]);
    // All-loopback answer still connects, in the single-address shape Node asked for.
    const allowed = connect({ host: 'localhost', port, family: 4, lookup: loopbackOnly } as net.NetConnectOpts);
    await once(allowed, 'connect');
    expect(allowed.remoteAddress).toBe('127.0.0.1');
    allowed.destroy();

    // Positional Socket#connect(port, host): the guarded lookup reaches Node, so the stubbed default lookup is checked.
    net.setDefaultAutoSelectFamily(false);
    (dns as { lookup: unknown }).lookup = mixed;
    const positional = new net.Socket().connect(port, 'localhost');
    expect((await once(positional, 'error'))[0]).toBeInstanceOf(LoopbackGuardError);
    const positionalSpaced = new net.Socket().connect(` ${port} ` as unknown as number, 'localhost');
    expect((await once(positionalSpaced, 'error'))[0]).toBeInstanceOf(LoopbackGuardError);
  } finally {
    (dns as { lookup: unknown }).lookup = realLookup;
    net.setDefaultAutoSelectFamily(realAutoSelect);
    server.close();
  }

  // A numeric port string with spaces is a port, not a Unix socket path: other host names are refused before DNS.
  const spaced = new net.Socket().connect(' 443 ' as unknown as number, 'example.invalid');
  expect((await once(spaced, 'error'))[0]).toBeInstanceOf(LoopbackGuardError);
  const spacedOptions = connect({ port: ' 443 ' as unknown as number, host: '192.0.2.1' });
  expect((await once(spacedOptions, 'error'))[0]).toBeInstanceOf(LoopbackGuardError);

  expect(takeRefused()).toEqual([
    'localhost -> 203.0.113.5', 'localhost -> 203.0.113.5', 'localhost -> 203.0.113.5',
    'example.invalid: 443 ', '192.0.2.1: 443 ',
  ]);
});
