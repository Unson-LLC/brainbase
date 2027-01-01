import { once } from 'node:events';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { reopenReleasedPort } from './helpers/reopen-released-port.js';

const servers: Server[] = [];

async function listen(port: number): Promise<Server> {
  const server = createServer();
  const listening = once(server, 'listening');
  server.listen(port, '127.0.0.1');
  await listening;
  servers.push(server);
  return server;
}

const portOf = (server: Server) => (server.address() as AddressInfo).port;
// A port that is still occupied when reopen runs, as if another test had just taken it.
const takenPort = async () => portOf(await listen(0));
const freePort = async () => {
  const server = await listen(0);
  const port = portOf(server);
  await new Promise(resolve => server.close(resolve));
  return port;
};

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))));
});

it('starts over with a new port when the released port was taken by someone else', async () => {
  let taken: number | undefined;
  const release = vi.fn(async () => taken === undefined ? (taken = await takenPort()) : freePort());
  const { port, reopened } = await reopenReleasedPort(release, listen);
  expect(release.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(port).not.toBe(taken);
  expect(portOf(reopened)).toBe(port);
});

it('fails with EADDRINUSE when the port is never free', async () => {
  const release = vi.fn(takenPort);
  await expect(reopenReleasedPort(release, listen)).rejects.toMatchObject({ code: 'EADDRINUSE' });
  expect(release).toHaveBeenCalledTimes(5);
});

it('does not retry other failures', async () => {
  const release = vi.fn(async () => 1);
  for (const error of [
    Object.assign(new Error('denied'), { code: 'EACCES', port: 1 }),
    Object.assign(new Error('another port'), { code: 'EADDRINUSE', port: 2 }),
  ]) {
    release.mockClear();
    await expect(reopenReleasedPort(release, async () => { throw error; })).rejects.toBe(error);
    expect(release).toHaveBeenCalledTimes(1);
  }
});
