import net from 'node:net';
import { afterAll, beforeAll, expect } from 'vitest';

/**
 * While a Digital Twin test file runs, refuse and record every connection that is not IPv4 or IPv6 loopback.
 * It covers ordinary fetch (each redirect hop is checked before it is followed) and every TCP or TLS socket
 * through net.Socket#connect, so a client that uses plain fetch or its own sockets cannot reach the network.
 * Call useLoopbackGuard() at the top level of each test file: Vitest reuses modules between files.
 */
export class LoopbackGuardError extends Error {
  constructor(target: string) {
    super(`Loopback guard refused ${target}`);
    this.name = 'LoopbackGuardError';
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '[::1]', 'localhost', '::ffff:127.0.0.1']);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
// Vitest may evaluate this module once per test file in the same worker. Keep one guard per process so a
// second copy never wraps the first one's patched functions.
interface GuardState {
  refused: string[];
  installed: number;
  fetch?: typeof fetch;
  connect?: typeof net.Socket.prototype.connect;
}
const key = Symbol.for('brainbase.digital-twin.loopback-guard');
const marker = Symbol.for('brainbase.digital-twin.loopback-guard.wrapper');
const state: GuardState = ((globalThis as Record<symbol, GuardState>)[key] ??= { refused: [], installed: 0 });
const isGuard = (value: unknown) => typeof value === 'function' && marker in value;

function refuse(target: string): never {
  state.refused.push(target);
  throw new LoopbackGuardError(target);
}

function checkUrl(url: URL) {
  if (!LOOPBACK.has(url.hostname)) refuse(url.origin);
}

async function guardedFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  let request = new Request(input, init);
  const mode = request.redirect;
  for (let hop = 0; hop < 20; hop += 1) {
    checkUrl(new URL(request.url));
    const response = await state.fetch!(new Request(request, { redirect: 'manual' }));
    const location = response.headers.get('location');
    if (mode === 'manual' || !REDIRECTS.has(response.status) || !location) return response;
    if (mode === 'error') throw new TypeError('fetch failed: redirect mode is error');
    const next = new URL(location, request.url);
    const keepMethod = response.status === 307 || response.status === 308;
    if (keepMethod && request.body) throw new TypeError('Loopback guard does not replay a request body across a redirect');
    request = new Request(next, { method: keepMethod ? request.method : 'GET', headers: request.headers, redirect: mode });
  }
  throw new TypeError('fetch failed: too many redirects');
}

type ConnectArgs = Parameters<typeof net.Socket.prototype.connect>;
function target(args: unknown[]): { host?: string; port?: unknown; path?: string } {
  // net.connect() passes Node's normalized [options, callback] array. Direct calls pass options, a port or a path.
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === 'object') return first as { host?: string; port?: unknown; path?: string };
  if (typeof first === 'string' && !/^\d+$/.test(first)) return { path: first };
  return { port: first, host: typeof args[1] === 'string' ? args[1] : 'localhost' };
}

function guardedConnect(this: net.Socket, ...args: ConnectArgs) {
  const { host = 'localhost', port, path } = target(args);
  if (!path && !LOOPBACK.has(host)) {
    const label = `${host}:${String(port)}`;
    state.refused.push(label);
    process.nextTick(() => this.destroy(new LoopbackGuardError(label)));
    return this;
  }
  return state.connect!.apply(this, args);
}

/** Return and clear the refused targets. A guard self-test uses it to account for the attempts it makes on purpose. */
export function takeRefused() {
  const taken = state.refused;
  state.refused = [];
  return taken;
}

Object.defineProperty(guardedFetch, marker, { value: true });
Object.defineProperty(guardedConnect, marker, { value: true });

export function useLoopbackGuard() {
  beforeAll(() => {
    if (state.installed++ > 0) return;
    state.refused = [];
    // Keep the real functions even when another copy of this module left its wrapper in place.
    if (!isGuard(globalThis.fetch)) state.fetch = globalThis.fetch;
    if (!isGuard(net.Socket.prototype.connect)) state.connect = net.Socket.prototype.connect;
    if (!state.fetch || !state.connect) throw new Error('Loopback guard lost the real fetch or connect');
    globalThis.fetch = guardedFetch as typeof fetch;
    net.Socket.prototype.connect = guardedConnect as typeof net.Socket.prototype.connect;
  });
  afterAll(() => {
    if (--state.installed > 0) return;
    globalThis.fetch = state.fetch!;
    net.Socket.prototype.connect = state.connect!;
    expect(takeRefused(), 'connections outside loopback').toEqual([]);
  });
}
