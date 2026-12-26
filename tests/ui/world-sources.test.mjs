import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../workspace-kit.js', () => import('../../ui/workspace-kit.js'));
vi.mock('../../workspace-kit.js?capability=workspace-skeleton-v1', () => import('../../ui/workspace-kit.js'));
vi.mock('../../surface-cache.js', () => import('../../ui/surface-cache.js'));

import * as view from '../../ui/world/world-view.js';
import {
  endsSession, fetchWorldAgents, readJson, readMemoryStatus, readWaitingQueues, readWorldAgents,
  rejectionEndsSession, rejectionStatus, WORLD_AGENTS_READ_TIMEOUT_MS, worldBusinessesPath,
} from '../../ui/world/world-sources.js';
import { createWorldExtension } from '../../src/world-extension.js';

const response = (status, body = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

afterEach(() => vi.useRealTimers());

describe('world-view exports after moving the host reads out', () => {
  it('keeps exactly the public names it had', () => {
    expect(Object.keys(view).sort()).toEqual([
      'WORLD_AGENTS_READ_TIMEOUT_MS', 'WORLD_CANVAS_PRESENTATION_VERSION', 'WORLD_LOCAL_SCOPE', 'WORLD_VIEW_CONTRACT_VERSION',
      'createWorldSurface', 'createWorldView', 'fetchWorldAgents', 'layoutWorld', 'screen', 'worldBusinessesPath',
    ]);
  });

  it('re-exports the moved names unchanged', () => {
    expect(view.fetchWorldAgents).toBe(fetchWorldAgents);
    expect(view.worldBusinessesPath).toBe(worldBusinessesPath);
    expect(view.WORLD_AGENTS_READ_TIMEOUT_MS).toBe(15000);
    expect(WORLD_AGENTS_READ_TIMEOUT_MS).toBe(15000);
  });

  it('is served by the local web host with the view', () => {
    expect(createWorldExtension().uiFiles).toEqual(expect.arrayContaining(['world-sources.js', 'world-scene.js']));
  });
});

describe('readJson', () => {
  it('answers the data of an ok response and the status of a failed one', async () => {
    expect(await readJson(async () => response(200, { a: 1 }), '/x')).toEqual({ ok: true, data: { a: 1 } });
    expect(await readJson(async () => response(503), '/x')).toEqual({ ok: false, error: 'HTTP 503', status: 503 });
  });

  it('keeps the HTTP status a rejecting fetcher carries, and drops it otherwise', async () => {
    expect(await readJson(async () => { throw Object.assign(new Error('nope'), { response: { status: 401 } }); }, '/x'))
      .toEqual({ ok: false, error: 'HTTP 401', status: 401 });
    expect(await readJson(async () => { throw new Error('offline'); }, '/x')).toEqual({ ok: false, error: 'offline' });
    expect(await readJson(async () => { throw 'odd'; }, '/x')).toEqual({ ok: false, error: 'request_failed' });
  });
});

describe('session end', () => {
  it('reads 401 and 403 as the end of the session, nothing else', () => {
    expect([401, 403, 404, 500, undefined].map((status) => endsSession({ status }))).toEqual([true, true, false, false, false]);
    expect(rejectionStatus({ status: 0 })).toBeNull();
    expect(rejectionStatus({ status: 1.5 })).toBeNull();
    expect(rejectionEndsSession({ status: 403 })).toBe(true);
    expect(rejectionEndsSession(new Error('x'))).toBe(false);
  });
});

describe('optional host readers', () => {
  it('says memory is not connected without a reader and never throws', async () => {
    expect(await readMemoryStatus(null)).toEqual({ status: 'not_connected' });
    expect(await readMemoryStatus(() => 'text')).toEqual({ status: 'failed', reason: 'invalid_answer' });
    const onSessionEnd = vi.fn();
    expect(await readMemoryStatus(async () => { throw Object.assign(new Error('gone'), { status: 401 }); }, onSessionEnd))
      .toEqual({ status: 'failed', reason: 'gone' });
    expect(onSessionEnd).toHaveBeenCalledTimes(1);
  });

  it('gives no waiting queues without a reader, and an answer as given', async () => {
    expect(await readWaitingQueues(undefined)).toBeNull();
    const answer = { status: 'available', queues: [] };
    expect(await readWaitingQueues(() => answer)).toBe(answer);
    const onSessionEnd = vi.fn();
    expect(await readWaitingQueues(() => { throw new Error('down'); }, onSessionEnd)).toEqual({ status: 'failed', reason: 'down' });
    expect(onSessionEnd).not.toHaveBeenCalled();
  });

  it('says agents that never answer as failed after the timeout, and still ends a session on a late 403', async () => {
    expect(await readWorldAgents(null)).toBeNull();
    vi.useFakeTimers();
    let reject;
    const onSessionEnd = vi.fn();
    const pending = readWorldAgents(() => new Promise((_, no) => { reject = no; }), { timeoutMs: 50, onSessionEnd });
    await vi.advanceTimersByTimeAsync(50);
    const answer = await pending;
    expect(answer).toMatchObject({ read: 'unavailable', reason: 'timeout', agents: [] });
    reject(Object.assign(new Error('forbidden'), { status: 403 }));
    await vi.waitFor(() => expect(onSessionEnd).toHaveBeenCalledTimes(1));
  });
});

describe('paths', () => {
  it('forwards include_test only when it is on', () => {
    expect(worldBusinessesPath('?include_test=1')).toBe('/api/extensions/world/businesses?include_test=1');
    expect(worldBusinessesPath('?include_test=off')).toBe('/api/extensions/world/businesses');
    expect(worldBusinessesPath('')).toBe('/api/extensions/world/businesses');
  });

  it('reads a 404 agents projection as none and throws other failures with their status', async () => {
    expect(await fetchWorldAgents(async () => response(404))()).toBeNull();
    await expect(fetchWorldAgents(async () => response(401))()).rejects.toMatchObject({ status: 401, message: 'HTTP 401' });
    expect(await fetchWorldAgents(async (path) => response(200, { path }), '/agents')()).toEqual({ path: '/agents' });
  });
});
