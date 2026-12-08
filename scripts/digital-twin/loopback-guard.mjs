// @ts-check
/**
 * Refuse and record every connection that does not end at a loopback address. Shared by the Digital Twin
 * tests (Vitest setupFiles) and by scripts run with `node --import ./scripts/digital-twin/loopback-guard.register.mjs`.
 *
 * - fetch: each hop, redirects included, must name a loopback IP or `localhost`. Redirects are followed by hand.
 * - net.Socket#connect (TCP and TLS): an IP must be loopback. `localhost` is resolved and every resolved address
 *   must be loopback. Any other host name is refused before a DNS lookup, so no resolver traffic happens either.
 * - Unix sockets are local and pass.
 *
 * The state is process-wide (Symbol.for), so a second copy of this module never wraps the first one's patches.
 */
import dns from 'node:dns';
import net from 'node:net';

export class LoopbackGuardError extends Error {
  /** @param {string} target */
  constructor(target) {
    super(`Loopback guard refused ${target}`);
    this.name = 'LoopbackGuardError';
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const LOOPBACK_NAMES = new Set(['localhost']);
const stateKey = Symbol.for('brainbase.digital-twin.loopback-guard');
const marker = Symbol.for('brainbase.digital-twin.loopback-guard.wrapper');

/** @type {{ refused: string[], fetch?: typeof fetch, connect?: typeof net.Socket.prototype.connect }} */
const state = (/** @type {any} */ (globalThis))[stateKey] ??= { refused: [] };

/** @param {string} address */
export function isLoopbackAddress(address) {
  const bare = address.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIPv4(bare)) return bare.startsWith('127.');
  if (net.isIPv6(bare)) return bare === '::1' || /^::ffff:127\./.test(bare);
  return false;
}

/** @param {string} target */
function refuse(target) {
  state.refused.push(target);
  return new LoopbackGuardError(target);
}

/** @param {string} host IP literal or host name */
function hostAllowed(host) {
  return net.isIP(host.replace(/^\[|\]$/g, '')) ? isLoopbackAddress(host) : LOOPBACK_NAMES.has(host.toLowerCase());
}

/** @param {string | URL | Request} input @param {RequestInit} [init] */
async function guardedFetch(input, init) {
  let request = new Request(input, init);
  const mode = request.redirect;
  for (let hop = 0; hop < 20; hop += 1) {
    const url = new URL(request.url);
    if (!hostAllowed(url.hostname)) throw refuse(url.origin);
    const response = await /** @type {typeof fetch} */ (state.fetch)(new Request(request, { redirect: 'manual' }));
    const location = response.headers.get('location');
    if (mode === 'manual' || !REDIRECTS.has(response.status) || !location) return response;
    if (mode === 'error') throw new TypeError('fetch failed: redirect mode is error');
    const keepMethod = response.status === 307 || response.status === 308;
    if (keepMethod && request.body) throw new TypeError('Loopback guard does not replay a request body across a redirect');
    request = new Request(new URL(location, request.url), { method: keepMethod ? request.method : 'GET', headers: request.headers, redirect: mode });
  }
  throw new TypeError('fetch failed: too many redirects');
}

/**
 * Wrap a lookup so that only loopback results reach the socket. The wrapped lookup is always asked for every
 * resolved address (all: true), and the connection passes only when all of them are loopback. The answer is then
 * returned in the shape Node asked for: the list for all: true, otherwise the first address and its family.
 * @param {string} host @param {Function} lookup
 */
function guardedLookup(host, lookup) {
  return (/** @type {string} */ hostname, /** @type {any} */ options, /** @type {Function} */ callback) => {
    if (typeof options === 'function') [callback, options] = [options, {}];
    const asked = typeof options === 'number' ? { family: options } : { ...options };
    lookup(hostname, { ...asked, all: true }, (/** @type {Error | null} */ error, /** @type {any} */ found) => {
      if (error) return callback(error);
      /** @type {{ address: string, family: number }[]} */
      const entries = Array.isArray(found) ? found : [];
      if (!entries.length) return callback(refuse(`${host} -> (no address)`));
      const outside = entries.map(item => item.address).filter(item => !isLoopbackAddress(item));
      if (outside.length) return callback(refuse(`${host} -> ${outside.join(',')}`));
      if (asked.all) return callback(null, entries);
      return callback(null, entries[0].address, entries[0].family);
    });
  };
}

/**
 * Turn connect's arguments into one options object and callback, the way Node's normalizeArgs does: an object is
 * the options, a string that is not a number (Number(' 80 ') is a port) is a Unix socket path, anything else is
 * a port with an optional host. net.connect() passes Node's already normalized [options, callback] array.
 * @param {unknown[]} args
 * @returns {{ options: Record<string, any>, callback: Function | null }}
 */
function connectArguments(args) {
  if (Array.isArray(args[0])) return { options: { ...args[0][0] }, callback: typeof args[0][1] === 'function' ? args[0][1] : null };
  const last = args[args.length - 1];
  const callback = typeof last === 'function' ? last : null;
  const first = args[0];
  if (first && typeof first === 'object') return { options: { ...first }, callback };
  if (typeof first === 'string' && !(Number(first) >= 0)) return { options: { path: first }, callback };
  return { options: { port: first, ...(typeof args[1] === 'string' ? { host: args[1] } : {}) }, callback };
}

/**
 * Node receives exactly the options checked here, with the guarded lookup on them, whatever argument form was used.
 * @this {net.Socket} @param {...any} args
 */
function guardedConnect(...args) {
  const { options, callback } = connectArguments(args);
  if (!options.path) {
    const host = String(options.host ?? 'localhost');
    if (!hostAllowed(host)) {
      const error = refuse(`${host}:${String(options.port)}`);
      process.nextTick(() => this.destroy(error));
      return this;
    }
    if (!net.isIP(host)) options.lookup = guardedLookup(host, options.lookup ?? dns.lookup);
  }
  return /** @type {Function} */ (state.connect).call(this, options, callback);
}
Object.defineProperty(guardedFetch, marker, { value: true });
Object.defineProperty(guardedConnect, marker, { value: true });
/** @param {unknown} value */
const isGuard = value => typeof value === 'function' && marker in value;

export function installLoopbackGuard() {
  if (!isGuard(globalThis.fetch)) state.fetch = globalThis.fetch;
  if (!isGuard(net.Socket.prototype.connect)) state.connect = net.Socket.prototype.connect;
  if (!state.fetch || !state.connect) throw new Error('Loopback guard lost the real fetch or connect');
  globalThis.fetch = /** @type {typeof fetch} */ (guardedFetch);
  net.Socket.prototype.connect = /** @type {any} */ (guardedConnect);
}

export function uninstallLoopbackGuard() {
  if (state.fetch) globalThis.fetch = state.fetch;
  if (state.connect) net.Socket.prototype.connect = state.connect;
}

/** Return and clear the refused targets. */
export function takeRefused() {
  const taken = state.refused;
  state.refused = [];
  return taken;
}
