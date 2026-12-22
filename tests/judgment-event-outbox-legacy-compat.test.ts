import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION,
  JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
  deliverJudgmentKnowledgeEventOutbox as deliverCanonical,
  resolveJudgmentKnowledgeEventOutboxPaths,
  type JudgmentOutboxDeliveryPort,
  type JudgmentOutboxPaths
} from '../src/judgment-event-outbox.js';
import {
  JUDGMENT_EVENT_OUTBOX_LEGACY_FORMAT,
  deliverJudgmentKnowledgeEventOutbox as deliverCompat,
  enqueueJudgmentKnowledgeEvent,
  listJudgmentKnowledgeEventOutboxExceptions,
  resolveJudgmentKnowledgeEventDeliveryReceiptPath,
  resolveJudgmentKnowledgeEventOutboxPath,
  summarizeJudgmentKnowledgeEventOutbox,
  upgradeLegacyJudgmentKnowledgeEventOutbox
} from '../src/judgment-event-outbox-compat.js';
import type { JudgmentKnowledgeEvent } from '../src/judgment-event-adapter.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'judgment-outbox-legacy-'));
  roots.push(root);
  return root;
}

function event(eventId: string, subjectType = 'judgment_episode'): JudgmentKnowledgeEvent {
  return {
    schema_version: 'knowledge_event.v1',
    contract_version: 'knowledge_event.v1',
    event_id: eventId,
    occurred_at: '2026-12-01T00:00:00.000Z',
    captured_at: '2026-12-01T00:00:00.000Z',
    source: { type: 'codex_judgment', ref: `session-1:${eventId}` },
    subject: { type: subjectType, id: `episode-${eventId}` },
    decision_authority: { kind: 'judgment_receipt', authorized: false, graph_promotion_allowed: false },
    applicability_scope: { scope: 'judgment_episode', project_code: 'brainbase' },
    permission_snapshot: { knowledge_registration: true, external_action: false },
    source_pointer: { uri: `codex://threads/session-1#turn=${eventId}` },
    body_hash: `hash-${eventId}`,
    parent_episode_id: `episode-${eventId}`,
    payload: { summary: 'legacy queued judgment' }
  } as JudgmentKnowledgeEvent;
}

/** Exactly what the pre-v1 sender wrote: no schema_version. */
async function writeLegacy(paths: JudgmentOutboxPaths, eventId: string, delivery: unknown, subjectType?: string) {
  await mkdir(paths.outboxDir, { recursive: true });
  const value = event(eventId, subjectType);
  await writeFile(
    join(paths.outboxDir, `${eventId}.json`),
    `${JSON.stringify(delivery === undefined ? { event: value } : { event: value, delivery }, null, 2)}\n`
  );
}

/** HTTP-free receiver that is idempotent per event_id, like the knowledge API. */
function receiver() {
  const posts: string[] = [];
  const reads: string[] = [];
  const candidates = new Map<string, string>();
  const port: JudgmentOutboxDeliveryPort = {
    async post(value) {
      posts.push(value.event_id);
      if (!candidates.has(value.event_id)) candidates.set(value.event_id, `cand-${value.event_id}`);
      return {
        event_id: value.event_id,
        candidate_id: candidates.get(value.event_id) as string,
        http_status: 201,
        received_at: '2026-12-01T00:00:01.000Z'
      };
    },
    async readback({ event: value, post }) {
      reads.push(value.event_id);
      return {
        schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
        event_id: value.event_id,
        candidate_id: post.candidate_id,
        processing_stage: 'retrievable',
        semantic_state: 'active',
        readback_at: '2026-12-01T00:00:02.000Z'
      };
    }
  };
  return { port, posts, reads, candidates };
}

/** HTTP receiver behind the compat sender: idempotent per event_id; records POST and GET. */
function fetchFor({ posts, reads, candidates }: ReturnType<typeof receiver>) {
  return (async (url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      const id = JSON.parse(String(init.body)).event_id as string;
      posts.push(id);
      if (!candidates.has(id)) candidates.set(id, `cand-${id}`);
      return { ok: true, status: 201, json: async () => ({ event_id: id, candidate_id: candidates.get(id) }) };
    }
    const id = decodeURIComponent(new URL(String(url)).pathname.split('/').pop() as string);
    reads.push(id);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
        event_id: id,
        candidate_id: candidates.get(id),
        processing_stage: 'retrievable',
        semantic_state: 'active'
      })
    };
  }) as unknown as typeof fetch;
}

const ENDPOINT = 'http://127.0.0.1:31013/host/knowledge/events';

describe('legacy queue files (AC-1)', () => {
  it('delivers legacy files through the unchanged common core: dead-letter 0, rerun duplicates 0', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    // Never tried, failed earlier (attempt 3), and already posted by the legacy sender.
    await writeLegacy(paths, 'legacy-new', { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z' });
    await writeLegacy(paths, 'legacy-retry', {
      attempt: 3,
      queued_at: '2026-12-01T00:00:00.000Z',
      last_failed_at: '2026-12-01T00:05:00.000Z',
      last_status: 503,
      last_error_code: 'knowledge_event_delivery_http_error'
    });
    await writeLegacy(paths, 'legacy-acked', {
      attempt: 1,
      queued_at: '2026-12-01T00:00:00.000Z',
      phase: 'readback_pending',
      readback_attempt: 2,
      post_ack: { event_id: 'legacy-acked', candidate_id: 'cand-legacy-acked', http_status: 201, received_at: '2026-12-01T00:00:01.000Z' }
    });
    const spy = receiver();
    const { posts, reads, candidates } = spy;
    candidates.set('legacy-acked', 'cand-legacy-acked');

    const first = await deliverCompat({ outboxDir: paths.outboxDir, endpoint: ENDPOINT, serviceToken: 't', organizationFromCredential: true, fetchImpl: fetchFor(spy), env: {} });
    expect(first).toMatchObject({
      status: 'processed', delivered: 3, failed: 0, dead_lettered: 0, pending: 0, legacy_upgraded: 3
    });
    // The already-posted legacy event keeps its post_ack: read back only, never re-posted.
    expect(posts.sort()).toEqual(['legacy-new', 'legacy-retry']);
    expect(reads.sort()).toEqual(['legacy-acked', 'legacy-new', 'legacy-retry']);
    expect(await readdir(paths.deadLetterDir).catch(() => [])).toEqual([]);
    expect((await readdir(paths.deliveryReceiptDir)).sort())
      .toEqual(['legacy-acked.json', 'legacy-new.json', 'legacy-retry.json']);

    const second = await deliverCompat({ outboxDir: paths.outboxDir, endpoint: ENDPOINT, serviceToken: 't', organizationFromCredential: true, fetchImpl: fetchFor(spy), env: {} });
    expect(second).toMatchObject({ delivered: 0, failed: 0, dead_lettered: 0, pending: 0 });
    expect(second.legacy_upgraded).toBeUndefined();
    expect(posts).toHaveLength(2);
    expect(new Set(candidates.values()).size).toBe(3);
  });

  it('upgrades in place, keeping every legacy field; the result is a canonical record the core accepts', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    const delivery = {
      attempt: 2,
      queued_at: '2026-12-01T00:00:00.000Z',
      last_failed_at: '2026-12-01T00:05:00.000Z',
      last_status: 503,
      last_error_code: 'knowledge_event_delivery_http_error',
      consecutive_failures: 2,
      next_attempt_at: '2026-12-01T00:06:00.000Z'
    };
    await writeLegacy(paths, 'legacy-keep', delivery);
    expect(upgradeLegacyJudgmentKnowledgeEventOutbox({ paths, now: () => new Date('2026-12-02T00:00:00.000Z') }))
      .toEqual({ upgraded: 1, quarantined: 0 });
    const stored = JSON.parse(await readFile(join(paths.outboxDir, 'legacy-keep.json'), 'utf8'));
    expect(stored).toEqual({
      schema_version: JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION,
      event: event('legacy-keep'),
      delivery: { ...delivery, legacy_upgraded_at: '2026-12-02T00:00:00.000Z' }
    });
    // Idempotent: a canonical record is never rewritten.
    expect(upgradeLegacyJudgmentKnowledgeEventOutbox({ paths })).toEqual({ upgraded: 0, quarantined: 0 });
    // The unchanged common core delivers it with its own budget semantics.
    const { port, posts } = receiver();
    expect(await deliverCanonical({ paths, delivery: port })).toMatchObject({ delivered: 1, dead_lettered: 0 });
    expect(posts).toEqual(['legacy-keep']);
  });

  it('quarantines a legacy record without a trustworthy delivery state, unsent', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    const invalid: Record<string, unknown> = {
      'no-delivery': undefined,
      'no-attempt': { queued_at: '2026-12-01T00:00:00.000Z' },
      'zero-attempt': { attempt: 0, queued_at: '2026-12-01T00:00:00.000Z' },
      'no-queued-at': { attempt: 1 },
      'bad-readback-attempt': { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', readback_attempt: 0 },
      'unknown-phase': { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', phase: 'posting' },
      'foreign-ack': {
        attempt: 1, queued_at: '2026-12-01T00:00:00.000Z',
        post_ack: { event_id: 'someone-else', candidate_id: 'c' }
      },
      // A legacy sender saved post_ack and this phase together: the phase alone means the ACK was lost.
      'lost-ack': { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', phase: 'readback_pending', readback_attempt: 2 }
    };
    for (const [id, delivery] of Object.entries(invalid)) await writeLegacy(paths, id, delivery);
    const spy = receiver();
    const { posts, reads } = spy;
    const result = await deliverCompat({ outboxDir: paths.outboxDir, endpoint: ENDPOINT, serviceToken: 't', organizationFromCredential: true, fetchImpl: fetchFor(spy), env: {} });
    expect(result).toMatchObject({ delivered: 0, failed: 8, dead_lettered: 8, pending: 0 });
    expect(result.legacy_upgraded).toBeUndefined();
    expect(posts).toEqual([]);
    expect(reads).toEqual([]);
    expect((await readdir(paths.deadLetterDir)).sort()).toEqual(Object.keys(invalid).map((id) => `${id}.json`).sort());
    // Quarantine keeps the original bytes for inspection.
    expect(JSON.parse(await readFile(join(paths.deadLetterDir, 'lost-ack.json'), 'utf8')).schema_version).toBeUndefined();
  });

  it('quarantines a legacy record whose sent-markers survive without the ACK, unsent and byte-identical', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    const base = { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z' };
    const invalid: Record<string, unknown> = {
      'ack-saved-only': { ...base, ack_saved_at: '2026-12-01T00:00:01.000Z' },
      'readback-attempt-only': { ...base, readback_attempt: 1 },
      'markers-without-ack': { ...base, ack_saved_at: '2026-12-01T00:00:01.000Z', readback_attempt: 3 }
    };
    for (const [id, delivery] of Object.entries(invalid)) await writeLegacy(paths, id, delivery);
    const originals = Object.fromEntries(await Promise.all(Object.keys(invalid).map(async (id) =>
      [id, await readFile(join(paths.outboxDir, `${id}.json`), 'utf8')] as const)));
    const spy = receiver();
    const fetchImpl = vi.fn(fetchFor(spy));
    const result = await deliverCompat({ outboxDir: paths.outboxDir, endpoint: ENDPOINT, serviceToken: 't', organizationFromCredential: true, fetchImpl: fetchImpl as unknown as typeof fetch, env: {} });
    expect(result).toMatchObject({ delivered: 0, failed: 3, dead_lettered: 3, pending: 0 });
    expect(result.legacy_upgraded).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await readdir(paths.outboxDir)).toEqual([]);
    for (const [id, original] of Object.entries(originals)) {
      expect(await readFile(join(paths.deadLetterDir, `${id}.json`), 'utf8')).toBe(original);
    }
  });

  it('quarantines a legacy ACK whose candidate the common core would reject, unsent and byte-identical', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    const acked = (id: string, ack: Record<string, unknown>) => ({
      attempt: 1,
      queued_at: '2026-12-01T00:00:00.000Z',
      phase: 'readback_pending',
      readback_attempt: 1,
      ack_saved_at: '2026-12-01T00:00:01.000Z',
      post_ack: { event_id: id, http_status: 201, received_at: '2026-12-01T00:00:01.000Z', ...ack }
    });
    const invalid: Array<[string, Record<string, unknown>, string]> = [
      ['empty-candidate', { candidate_id: '' }, 'episode'],
      ['blank-candidate', { candidate_id: '   ' }, 'episode'],
      ['decision-null-candidate', { candidate_id: null }, 'decision'],
      ['non-episode-null-candidate', { candidate_id: null }, 'judgment_episode'],
      ['episode-null-created', { candidate_id: null, candidate_created: true }, 'episode'],
      ['episode-null-tier', { candidate_id: null, candidate_created: false, target_tier: 'semantic' }, 'episode']
    ];
    for (const [id, ack, subjectType] of invalid) await writeLegacy(paths, id, acked(id, ack), subjectType);
    // Control: a consistent episode null-candidate ACK is valid and only read back.
    await writeLegacy(paths, 'episode-null-ok', acked('episode-null-ok', { candidate_id: null, candidate_created: false, target_tier: 'episode' }), 'episode');
    const originals = Object.fromEntries(await Promise.all(invalid.map(async ([id]) =>
      [id, await readFile(join(paths.outboxDir, `${id}.json`), 'utf8')] as const)));

    expect(upgradeLegacyJudgmentKnowledgeEventOutbox({ paths })).toEqual({ upgraded: 1, quarantined: invalid.length });
    expect(await readdir(paths.outboxDir)).toEqual(['episode-null-ok.json']);
    expect(JSON.parse(await readFile(join(paths.outboxDir, 'episode-null-ok.json'), 'utf8')).schema_version)
      .toBe(JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION);
    for (const [id, original] of Object.entries(originals)) {
      expect(await readFile(join(paths.deadLetterDir, `${id}.json`), 'utf8')).toBe(original);
    }

    // Through the deliver entry point as well: zero network for the quarantined ACKs.
    const root2 = await tempRoot();
    const paths2 = resolveJudgmentKnowledgeEventOutboxPaths({ root: root2 });
    for (const [id, ack, subjectType] of invalid) await writeLegacy(paths2, id, acked(id, ack), subjectType);
    const spy = receiver();
    const fetchImpl = vi.fn(fetchFor(spy));
    const result = await deliverCompat({ outboxDir: paths2.outboxDir, endpoint: ENDPOINT, serviceToken: 't', organizationFromCredential: true, fetchImpl: fetchImpl as unknown as typeof fetch, env: {} });
    expect(result).toMatchObject({ delivered: 0, failed: invalid.length, dead_lettered: invalid.length, pending: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('leaves canonical, unreadable and unknown-schema files to the common core', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    await mkdir(paths.outboxDir, { recursive: true });
    await writeFile(join(paths.outboxDir, 'broken.json'), '{not json');
    await writeFile(join(paths.outboxDir, 'future.json'), JSON.stringify({
      schema_version: 'judgment_event_outbox.v9', event: event('future'), delivery: { attempt: 1 }
    }));
    await writeFile(join(paths.outboxDir, 'renamed.json'), JSON.stringify({
      event: event('other-name'), delivery: { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z' }
    }));
    expect(upgradeLegacyJudgmentKnowledgeEventOutbox({ paths })).toEqual({ upgraded: 0, quarantined: 0 });
    expect((await readdir(paths.outboxDir)).sort()).toEqual(['broken.json', 'future.json', 'renamed.json']);
    // The core's existing policy applies: content no format can carry is dead-lettered.
    const { port, posts } = receiver();
    expect(await deliverCanonical({ paths, delivery: port })).toMatchObject({ delivered: 0, dead_lettered: 3 });
    expect(posts).toEqual([]);
  });

  it('rewrites nothing when no delivery port is configured', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    await writeLegacy(paths, 'idle', { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z' });
    const before = await readFile(join(paths.outboxDir, 'idle.json'), 'utf8');
    expect(await deliverCompat({ outboxDir: paths.outboxDir, endpoint: null, env: {} }))
      .toMatchObject({ status: 'unavailable', pending: 1 });
    expect(await readFile(join(paths.outboxDir, 'idle.json'), 'utf8')).toBe(before);
  });

  it('with an explicit fetchImpl: null, is unavailable with zero network and the file unchanged', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    await writeLegacy(paths, 'no-fetch', { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z' });
    const before = await readFile(join(paths.outboxDir, 'no-fetch.json'), 'utf8');
    const globalFetch = vi.fn(async () => { throw new Error('global fetch must not be called'); });
    vi.stubGlobal('fetch', globalFetch);
    try {
      expect(await deliverCompat({
        outboxDir: paths.outboxDir, endpoint: ENDPOINT, serviceToken: 't', organizationFromCredential: true, fetchImpl: null, env: {}
      })).toMatchObject({ status: 'unavailable', delivered: 0, failed: 0, dead_lettered: 0, pending: 1 });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(globalFetch).not.toHaveBeenCalled();
    expect(await readdir(paths.outboxDir)).toEqual(['no-fetch.json']);
    expect(await readFile(join(paths.outboxDir, 'no-fetch.json'), 'utf8')).toBe(before);
    expect(await readdir(paths.deliveryReceiptDir).catch(() => [])).toEqual([]);
  });

  it('reads legacy files as queued in enqueue, summary and diagnostics (read only)', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    await writeLegacy(paths, 'legacy-only', {
      attempt: 2, queued_at: '2026-12-01T00:00:00.000Z',
      last_failed_at: '2026-12-01T00:05:00.000Z', last_error_code: 'knowledge_event_delivery_http_error'
    });
    const before = await readFile(join(paths.outboxDir, 'legacy-only.json'), 'utf8');
    expect(enqueueJudgmentKnowledgeEvent(event('legacy-only'), { directory: paths.outboxDir }).status).toBe('existing');
    expect(() => enqueueJudgmentKnowledgeEvent({ ...event('legacy-only'), body_hash: 'changed' } as JudgmentKnowledgeEvent, {
      directory: paths.outboxDir
    })).toThrow('knowledge_event_outbox_conflict');
    expect(enqueueJudgmentKnowledgeEvent(event('fresh'), { directory: paths.outboxDir }).status).toBe('queued');
    expect(summarizeJudgmentKnowledgeEventOutbox({ outboxDir: paths.outboxDir, now: () => new Date('2026-12-01T00:06:00.000Z') }))
      .toEqual({ pending: 2, failing: 1, dead_lettered: 0, last_error_code: 'knowledge_event_delivery_http_error' });
    expect((await listJudgmentKnowledgeEventOutboxExceptions({ directory: paths.outboxDir })).map((item) => item.code))
      .toEqual(['knowledge_event_outbox', 'knowledge_event_outbox']);
    expect(await readFile(join(paths.outboxDir, 'legacy-only.json'), 'utf8')).toBe(before);
    expect(JUDGMENT_EVENT_OUTBOX_LEGACY_FORMAT).toBe('judgment_event_outbox.legacy');
  });

  it('with acquireLock: true, upgrade and delivery share the sender lock (busy when held)', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    await writeLegacy(paths, 'locked', { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z' });
    await writeFile(paths.lockPath, JSON.stringify({ pid: 1 }));
    const before = await readFile(join(paths.outboxDir, 'locked.json'), 'utf8');
    const spy = receiver();
    const { posts } = spy;
    const busy = await deliverCompat({
      outboxDir: paths.outboxDir, endpoint: ENDPOINT, serviceToken: 't', organizationFromCredential: true, fetchImpl: fetchFor(spy), env: {}, acquireLock: true
    });
    expect(busy).toMatchObject({ status: 'busy', delivered: 0, pending: 1 });
    expect(posts).toEqual([]);
    expect(await readFile(join(paths.outboxDir, 'locked.json'), 'utf8')).toBe(before);
    await rm(paths.lockPath);
    expect(await deliverCompat({
      outboxDir: paths.outboxDir, endpoint: ENDPOINT, serviceToken: 't', organizationFromCredential: true, fetchImpl: fetchFor(spy), env: {}, acquireLock: true
    })).toMatchObject({ status: 'processed', delivered: 1, legacy_upgraded: 1 });
  });
});

describe('legacy call shape (judgment-event-outbox-compat)', () => {
  it('delivers through the HTTP port with { outboxDir, endpoint, serviceToken } and resolves legacy paths', async () => {
    const root = await tempRoot();
    const varDir = join(root, 'var');
    const outboxDir = resolveJudgmentKnowledgeEventOutboxPath({ env: {}, varDir });
    expect(outboxDir).toBe(join(varDir, 'knowledge-event-outbox', 'codex-judgment'));
    expect(resolveJudgmentKnowledgeEventDeliveryReceiptPath({ env: {}, outboxDir }))
      .toBe(join(varDir, 'knowledge-event-delivery-receipt', 'codex-judgment'));
    expect(resolveJudgmentKnowledgeEventOutboxPath({ env: { BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR: '/custom/q' } }))
      .toBe('/custom/q');

    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ outboxDir });
    await writeLegacy(paths, 'legacy-http', { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z' });
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), method: String(init.method), headers: init.headers as Record<string, string> });
      const body = init.method === 'POST'
        ? { event_id: 'legacy-http', candidate_id: 'cand-1' }
        : {
          schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
          event_id: 'legacy-http',
          candidate_id: 'cand-1',
          processing_stage: 'retrievable',
          semantic_state: 'active'
        };
      return { ok: true, status: init.method === 'POST' ? 201 : 200, json: async () => body };
    }) as unknown as typeof fetch;

    expect(summarizeJudgmentKnowledgeEventOutbox({ outboxDir, now: () => new Date('2026-12-01T00:01:00.000Z') }).pending).toBe(1);
    const result = await deliverCompat({
      outboxDir,
      endpoint: ENDPOINT,
      serviceToken: 'token-1',
      organizationFromCredential: true,
      fetchImpl,
      env: {}
    });
    expect(result).toMatchObject({ status: 'processed', delivered: 1, dead_lettered: 0, pending: 0 });
    expect(calls.map((call) => call.method)).toEqual(['POST', 'GET']);
    expect(calls[0].headers.Authorization).toBe('Bearer token-1');
    expect(calls[1].url).toBe('http://127.0.0.1:31013/host/knowledge/cycles/legacy-http?project_code=brainbase');
  });
});
