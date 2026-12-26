/*
 * The world's reads from its host (extracted from world-view.js without changing behaviour).
 *
 * `readJson` turns a fetch into `{ ok, data }` or `{ ok: false, error, status? }`, keeping the HTTP
 * status of an injected fetcher that rejects with one, so a 401/403 is read as the end of the session
 * (INV-1) whichever way it arrives.  The optional host readers (memory, waiting queues, AI agents)
 * never throw: a failure is an answer the view says as unknown, never as zero (P9).  Nothing here
 * draws or keeps state; world-view.js re-exports the public names it always had.
 */

import { normalizeWorldAgents } from './world-work-rail.js';

export async function readJson(fetcher, path) {
  try {
    const response = await fetcher(path);
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}`, status: response.status };
    return { ok: true, data: await response.json() };
  } catch (error) {
    // An injected fetcher may reject with the HTTP status it got: keep it, so a 401/403 is read as
    // the end of the session like a response answering 401/403 (INV-1).
    const status = rejectionStatus(error);
    const failure = { ok: false, error: error instanceof Error ? error.message : 'request_failed' };
    return status ? { ...failure, error: `HTTP ${status}`, status } : failure;
  }
}

/** The HTTP status a rejected read carries (`error.status` or `error.response.status`), or null. */
export function rejectionStatus(error) {
  const status = error?.status ?? error?.response?.status;
  return Number.isInteger(status) && status > 0 ? status : null;
}

export const endsSession = (result) => result?.status === 401 || result?.status === 403;
/** A host reader (agents, memory, queues, exits) that rejected with 401/403 ends the session too (INV-1). */
export const rejectionEndsSession = (error) => endsSession({ status: rejectionStatus(error) });

export async function readMemoryStatus(memoryStatus, onSessionEnd = null) {
  if (typeof memoryStatus !== 'function') return { status: 'not_connected' };
  try {
    const answer = await memoryStatus();
    return answer && typeof answer === 'object' ? answer : { status: 'failed', reason: 'invalid_answer' };
  } catch (error) {
    if (rejectionEndsSession(error)) onSessionEnd?.();
    return { status: 'failed', reason: error instanceof Error ? error.message : 'request_failed' };
  }
}

/**
 * @param {() => (WaitingQueuesAnswer | Promise<WaitingQueuesAnswer>)} [options.waitingQueues] Other queues of things
 *   the owner decides, listed next to the waiting judgments (story-world-waiting-queues-v1, ledger P17 / D9).  The
 *   world knows nothing about them beyond `{ status: 'available', queues: [{ id, label, count, href, link_label? }] }`.
 *   A queue with zero is not shown; an unreadable one is never shown as zero.  `href` must be `https:` or a link
 *   inside the host (`/…`, `?…`); others get no link.  Without it the world is drawn exactly as before.
 * @typedef {{ status: string, reason?: string, queues?: object[] }} WaitingQueuesAnswer
 */
export async function readWaitingQueues(waitingQueues, onSessionEnd = null) {
  if (typeof waitingQueues !== 'function') return null;
  try {
    const answer = await waitingQueues();
    return answer && typeof answer === 'object' ? answer : { status: 'failed', reason: 'invalid_answer' };
  } catch (error) {
    if (rejectionEndsSession(error)) onSessionEnd?.();
    return { status: 'failed', reason: error instanceof Error ? error.message : 'request_failed' };
  }
}

/**
 * @param {() => (object | null | Promise<object | null>)} [options.worldAgents] The AI agents a host projects onto
 *   the world (story-world-agents-step1-v1): a `world-agents.v1` answer (see `WorldAgentsResponse` in
 *   world-extension).  Without it, or when it answers null (the host's feature flag is off or it has no such
 *   projection, e.g. a 404), the world is drawn exactly as before.  A failed read is said as 稼働未確認, never 0.
 */
export async function readWorldAgents(worldAgents, { timeoutMs = WORLD_AGENTS_READ_TIMEOUT_MS, onSessionEnd = null } = {}) {
  if (typeof worldAgents !== 'function') return null;
  let timer = null;
  try {
    // A read that never answers is said as unconfirmed after a while, never left as nothing (P9).
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); });
    const read = Promise.resolve().then(() => worldAgents());
    // A 401/403 ends the session even when it comes after the timeout (INV-1): the agents' read is not a
    // failure to draw as 稼働未確認 while the world of the ended session stays on the screen and in the cache.
    read.catch((error) => { if (rejectionEndsSession(error)) onSessionEnd?.(); });
    return normalizeWorldAgents(await Promise.race([read, timeout]));
  } catch (error) {
    return normalizeWorldAgents({ status: 'failed', reason: error instanceof Error ? error.message : 'request_failed' });
  } finally {
    clearTimeout(timer);
  }
}

/** How long the optional agents' read may take before it is said as unconfirmed (the world never waits for it). */
export const WORLD_AGENTS_READ_TIMEOUT_MS = 15000;

/**
 * The path of the world's businesses.  `?include_test=1` on the page (an owner checking the display filter)
 * is forwarded to the API, so the filtered projects are drawn too; without it the path is unchanged.
 */
export function worldBusinessesPath(search = globalThis.location?.search ?? '') {
  let value = null;
  try {
    value = new URLSearchParams(search ?? '').get('include_test');
  } catch {
    value = null;
  }
  const on = value !== null && !['', '0', 'false', 'no', 'off'].includes(value.trim().toLowerCase());
  return on ? '/api/extensions/world/businesses?include_test=1' : '/api/extensions/world/businesses';
}

/**
 * A `worldAgents` for a host that serves the projection at `path` (an organization web's
 * `GET /api/extensions/world/agents`): 404 means the host has none (null: the world stays as before);
 * any other failure is thrown, so the world says the agents are unconfirmed.
 */
export function fetchWorldAgents(fetcher, path = '/api/extensions/world/agents') {
  return async () => {
    const response = await fetcher(path);
    if (response.status === 404) return null;
    // The status is kept on the error, so a 401/403 ends the session like the world's other reads (INV-1).
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    return response.json();
  };
}
