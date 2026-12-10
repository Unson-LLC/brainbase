import {
  closeSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync
} from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION,
  JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
  deliverJudgmentKnowledgeEventOutbox,
  enqueueJudgmentKnowledgeEvent,
  listJudgmentKnowledgeEventOutboxExceptions,
  resolveJudgmentKnowledgeEventOutboxPaths,
  summarizeJudgmentKnowledgeEventOutbox,
  type JudgmentOutboxDeliveryPort,
  type JudgmentOutboxStorage,
  type JudgmentOutboxPaths
} from '../src/judgment-event-outbox.js';
import {
  deliverJudgmentKnowledgeEventOutbox as deliverLegacyShape,
  resolveJudgmentKnowledgeEventDeliveryReceiptPath,
  resolveJudgmentKnowledgeEventOutboxPath,
  summarizeJudgmentKnowledgeEventOutbox as summarizeLegacyShape
} from '../src/judgment-event-outbox-compat.js';
import type { JudgmentKnowledgeEvent } from '../src/judgment-event-adapter.js';
import { createJudgmentKnowledgeEventOssDeliveryPort } from '../src/judgment-event-outbox-http.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'judgment-outbox-legacy-'));
  roots.push(root);
  return root;
}

function event(eventId: string): JudgmentKnowledgeEvent {
  return {
    schema_version: 'knowledge_event.v1',
    contract_version: 'knowledge_event.v1',
    event_id: eventId,
    occurred_at: '2026-12-01T00:00:00.000Z',
    captured_at: '2026-12-01T00:00:00.000Z',
    source: { type: 'codex_judgment', ref: `session-1:${eventId}` },
    subject: { type: 'judgment_episode', id: `episode-${eventId}` },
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
async function writeLegacy(paths: JudgmentOutboxPaths, eventId: string, delivery: Record<string, unknown>) {
  await mkdir(paths.outboxDir, { recursive: true });
  await writeFile(
    join(paths.outboxDir, `${eventId}.json`),
    `${JSON.stringify({ event: event(eventId), delivery }, null, 2)}\n`
  );
}

/** A receiver that is idempotent per event_id, like the knowledge API. */
function receiver() {
  const posts: string[] = [];
  const candidates = new Map<string, string>();
  const port: JudgmentOutboxDeliveryPort = {
    organizationId: 'org_test',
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
  return { port, posts, candidates };
}

/** Node fs storage whose unlink of `target` fails with EIO while `failing()` is true. */
function eioStorage(target: string, failing: () => boolean): JudgmentOutboxStorage {
  return {
    mkdir: (path, options) => { mkdirSync(path, options); },
    readFile: (path) => readFileSync(path, 'utf8'),
    readdir: (path) => readdirSync(path),
    rename: (from, to) => renameSync(from, to),
    unlink: (path) => {
      if (path === target && failing()) throw Object.assign(new Error('EIO: injected'), { code: 'EIO' });
      unlinkSync(path);
    },
    writeFile: (path, value, options) => writeFileSync(path, value, options),
    writeExclusive: (path, value, mode) => {
      const fd = openSync(path, 'wx', mode);
      try { writeFileSync(fd, value); } finally { closeSync(fd); }
    },
    link: (from, to) => linkSync(from, to),
    stat: (path) => statSync(path)
  };
}

describe('legacy queue compatibility (AC-1)', () => {
  it('delivers legacy-format queue files, dead-letters none, and never delivers twice on rerun', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    // LEGACY_PENDING (never tried), LEGACY_PENDING (failed earlier, attempt 3),
    // and LEGACY READBACK_PENDING (legacy sender already posted).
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
      post_ack: {
        event_id: 'legacy-acked',
        candidate_id: 'cand-legacy-acked',
        http_status: 201,
        received_at: '2026-12-01T00:00:01.000Z'
      }
    });
    const { port, posts, candidates } = receiver();
    candidates.set('legacy-acked', 'cand-legacy-acked');

    // Diagnostics read legacy files as queued, not corrupt.
    expect((await listJudgmentKnowledgeEventOutboxExceptions({ directory: paths.outboxDir })).map((item) => item.code))
      .toEqual(['knowledge_event_outbox', 'knowledge_event_outbox', 'knowledge_event_outbox']);

    const first = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port });
    expect(first).toMatchObject({
      status: 'processed', delivered: 3, failed: 0, dead_lettered: 0, pending: 0, legacy_upgraded: 3
    });
    // Already-posted legacy event is only read back, not re-posted.
    expect(posts.sort()).toEqual(['legacy-new', 'legacy-retry']);
    expect(await readdir(paths.deadLetterDir).catch(() => [])).toEqual([]);

    const receipts = (await readdir(paths.deliveryReceiptDir)).sort();
    expect(receipts).toEqual(['legacy-acked.json', 'legacy-new.json', 'legacy-retry.json']);
    for (const file of receipts) {
      const receipt = JSON.parse(await readFile(join(paths.deliveryReceiptDir, file), 'utf8'));
      expect(receipt).toMatchObject({ schema_version: 'knowledge_event_delivery_receipt.v1', status: 'confirmed' });
    }

    // Rerun: nothing left, nothing posted again.
    const second = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port });
    expect(second).toMatchObject({ delivered: 0, failed: 0, dead_lettered: 0, pending: 0 });
    expect(posts).toHaveLength(2);

    // A legacy producer re-queues already confirmed events. A receipt alone
    // never settles a legacy record: it is confirmed by GET readback to the
    // destination and only then removed. The receiver is idempotent per
    // event_id, so no second candidate is created.
    let reads = 0;
    const counting: JudgmentOutboxDeliveryPort = {
      organizationId: port.organizationId,
      post: (value) => port.post(value),
      readback: (input) => { reads += 1; return port.readback(input); }
    };
    await writeLegacy(paths, 'legacy-new', { attempt: 1, queued_at: '2026-12-01T00:10:00.000Z' });
    await writeLegacy(paths, 'legacy-acked', {
      attempt: 1,
      queued_at: '2026-12-01T00:10:00.000Z',
      phase: 'readback_pending',
      readback_attempt: 1,
      post_ack: {
        event_id: 'legacy-acked',
        candidate_id: 'cand-legacy-acked',
        http_status: 201,
        received_at: '2026-12-01T00:00:01.000Z'
      }
    });
    const third = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: counting });
    expect(third).toMatchObject({ delivered: 2, failed: 0, dead_lettered: 0, pending: 0 });
    // Without post_ack: POST (idempotent) + GET. With post_ack: GET only.
    expect(posts).toHaveLength(3);
    expect(posts.filter((id) => id === 'legacy-acked')).toEqual([]);
    expect(reads).toBe(2);
    expect(new Set(candidates.values()).size).toBe(3);
    expect(await readdir(paths.deadLetterDir).catch(() => [])).toEqual([]);
  });

  it('a re-queued legacy record without post_ack and past its POST budget is dead-lettered by the budget, never by its format', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    const { port, posts } = receiver();
    await writeLegacy(paths, 'legacy-budget', { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z' });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port })).toMatchObject({ delivered: 1 });
    // A receipt exists, but a legacy record is never settled by a receipt.
    await writeLegacy(paths, 'legacy-budget', { attempt: 99, queued_at: '2026-12-01T00:10:00.000Z' });
    const result = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port });
    expect(result).toMatchObject({ delivered: 0, failed: 1, dead_lettered: 1, pending: 0, legacy_upgraded: 1 });
    expect(posts).toEqual(['legacy-budget']);
    const stored = JSON.parse(await readFile(join(paths.deadLetterDir, 'legacy-budget.json'), 'utf8'));
    expect(stored.schema_version).toBe(JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION);
    expect(stored.delivery.attempt).toBe(99);
  });

  it('does not treat a receipt for a different project as confirmation', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    await mkdir(paths.deliveryReceiptDir, { recursive: true });
    await writeFile(join(paths.deliveryReceiptDir, 'legacy-other.json'), JSON.stringify({
      schema_version: 'knowledge_event_delivery_receipt.v1',
      status: 'confirmed',
      event_id: 'legacy-other',
      candidate_id: 'cand-x',
      project_code: 'other-project',
      post: { event_id: 'legacy-other', candidate_id: 'cand-x', received_at: '2026-12-01T00:00:01.000Z' },
      readback: {
        schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
        event_id: 'legacy-other',
        candidate_id: 'cand-x',
        processing_stage: 'retrievable',
        semantic_state: 'active',
        readback_at: '2026-12-01T00:00:02.000Z'
      }
    }));
    await writeLegacy(paths, 'legacy-other', { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z' });
    const { port, posts } = receiver();
    const result = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port });
    expect(result).toMatchObject({ delivered: 1, dead_lettered: 0 });
    expect(posts).toEqual(['legacy-other']);
  });

  it('treats a legacy record without a valid delivery state as corrupt and never sends it', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    await mkdir(paths.outboxDir, { recursive: true });
    const invalid: Record<string, unknown> = {
      'no-delivery': { event: event('no-delivery') },
      'no-attempt': { event: event('no-attempt'), delivery: { queued_at: '2026-12-01T00:00:00.000Z' } },
      'zero-attempt': { event: event('zero-attempt'), delivery: { attempt: 0, queued_at: '2026-12-01T00:00:00.000Z' } },
      'no-queued-at': { event: event('no-queued-at'), delivery: { attempt: 1 } },
      'bad-ack': {
        event: event('bad-ack'),
        delivery: { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', post_ack: { event_id: 'someone-else', candidate_id: 'c' } }
      }
    };
    for (const [id, value] of Object.entries(invalid)) {
      await writeFile(join(paths.outboxDir, `${id}.json`), JSON.stringify(value));
    }
    let calls = 0;
    const spy: JudgmentOutboxDeliveryPort = {
      async post() { calls += 1; throw new Error('must not post'); },
      async readback() { calls += 1; throw new Error('must not read back'); }
    };
    const result = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: spy });
    expect(result).toMatchObject({ delivered: 0, dead_lettered: 5, pending: 0 });
    expect(result.legacy_upgraded).toBeUndefined();
    expect(calls).toBe(0);
    expect((await listJudgmentKnowledgeEventOutboxExceptions({ directory: paths.outboxDir }))).toEqual([]);
    expect((await readdir(paths.deadLetterDir)).sort()).toEqual(Object.keys(invalid).map((id) => `${id}.json`).sort());
  });

  it('upgrades a legacy file to canonical form when delivery fails, keeping counters, and is readable by enqueue', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    await writeLegacy(paths, 'legacy-down', { attempt: 2, queued_at: '2026-12-01T00:00:00.000Z' });
    const transportDown: JudgmentOutboxDeliveryPort = {
      async post() {
        const error = Object.assign(new Error('offline'), { code: 'knowledge_event_delivery_transport_failed', transport: true });
        throw error;
      },
      async readback() { throw new Error('unreachable'); }
    };
    const result = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: transportDown });
    expect(result).toMatchObject({ delivered: 0, retryable: 1, dead_lettered: 0, pending: 1, legacy_upgraded: 1 });
    const stored = JSON.parse(await readFile(join(paths.outboxDir, 'legacy-down.json'), 'utf8'));
    expect(stored.schema_version).toBe(JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION);
    expect(stored.delivery).toMatchObject({ attempt: 2, queued_at: '2026-12-01T00:00:00.000Z' });
    expect(typeof stored.delivery.legacy_upgraded_at).toBe('string');
    // Same event body is idempotent against both shapes.
    expect(enqueueJudgmentKnowledgeEvent(event('legacy-down'), { directory: paths.outboxDir }).status).toBe('existing');
  });

  it('accepts a legacy file as existing on enqueue and in the summary', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    await writeLegacy(paths, 'legacy-only', { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z' });
    expect(enqueueJudgmentKnowledgeEvent(event('legacy-only'), { directory: paths.outboxDir }).status).toBe('existing');
    expect(() => enqueueJudgmentKnowledgeEvent({ ...event('legacy-only'), body_hash: 'changed' } as JudgmentKnowledgeEvent, {
      directory: paths.outboxDir
    })).toThrow('knowledge_event_outbox_conflict');
    expect(summarizeJudgmentKnowledgeEventOutbox({
      paths,
      now: () => new Date('2026-12-01T00:01:00.000Z')
    })).toEqual({ pending: 1, failing: 0, dead_lettered: 0, last_error_code: null });
  });

  it('still dead-letters content neither format can carry', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    await mkdir(paths.outboxDir, { recursive: true });
    await writeFile(join(paths.outboxDir, 'broken.json'), '{not json');
    await writeFile(join(paths.outboxDir, 'no-event.json'), JSON.stringify({ delivery: { attempt: 1 } }));
    await writeFile(join(paths.outboxDir, 'future.json'), JSON.stringify({
      schema_version: 'judgment_event_outbox.v9', event: event('future'), delivery: { attempt: 1 }
    }));
    const { port, posts } = receiver();
    const result = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port });
    expect(result).toMatchObject({ delivered: 0, dead_lettered: 3 });
    expect(posts).toEqual([]);
  });
});

describe('legacy call shape (judgment-event-outbox-compat)', () => {
  it('delivers through the HTTP port with { outboxDir, endpoint, serviceToken } and summarizes with { outboxDir }', async () => {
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

    expect(summarizeLegacyShape({ outboxDir, now: () => new Date('2026-12-01T00:01:00.000Z') }).pending).toBe(1);
    const result = await deliverLegacyShape({
      outboxDir,
      endpoint: 'http://127.0.0.1:31013/host/knowledge/events',
      serviceToken: 'token-1',
      organizationFromCredential: true,
      fetchImpl,
      env: {}
    });
    expect(result).toMatchObject({ status: 'processed', delivered: 1, dead_lettered: 0, pending: 0 });
    expect(calls.map((call) => call.method)).toEqual(['POST', 'GET']);
    expect(calls[0].headers.Authorization).toBe('Bearer token-1');
    expect(calls[1].url).toBe('http://127.0.0.1:31013/host/knowledge/cycles/legacy-http?project_code=brainbase');

    const unavailable = await deliverLegacyShape({ outboxDir, endpoint: null, env: {} });
    expect(unavailable).toMatchObject({ status: 'unavailable', pending: 0 });
  });
});

describe('review R2 regressions', () => {
  function fetchSpy() {
    const calls: Array<{ method: string; organization: string | undefined }> = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      calls.push({ method: String(init.method), organization: headers['x-brainbase-organization-id'] });
      const id = 'shared-event';
      const body = init.method === 'POST'
        ? { event_id: id, candidate_id: 'cand-shared' }
        : {
          schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
          event_id: id,
          candidate_id: 'cand-shared',
          processing_stage: 'retrievable',
          semantic_state: 'active'
        };
      return { ok: true, status: 200, json: async () => body };
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }

  it('a receipt confirmed for organization A never settles the same event_id queued for organization B', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    const { calls, fetchImpl } = fetchSpy();
    const portFor = (organizationId: string) => createJudgmentKnowledgeEventOssDeliveryPort({
      endpoint: 'https://brainbase.example/api/knowledge/events', organizationId, fetchImpl
    });

    enqueueJudgmentKnowledgeEvent(event('shared-event'), { directory: paths.outboxDir });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('org_a') }))
      .toMatchObject({ delivered: 1, dead_lettered: 0 });
    expect(calls).toEqual([{ method: 'POST', organization: 'org_a' }, { method: 'GET', organization: 'org_a' }]);

    // Same event_id and project_code, now queued for organization B.
    enqueueJudgmentKnowledgeEvent(event('shared-event'), { directory: paths.outboxDir });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('org_b') }))
      .toMatchObject({ delivered: 1, dead_lettered: 0, pending: 0 });
    expect(calls.slice(2)).toEqual([{ method: 'POST', organization: 'org_b' }, { method: 'GET', organization: 'org_b' }]);

    // Same event re-queued for B again without post_ack: a receipt never
    // settles a record without its own post_ack, so B is asked again.
    enqueueJudgmentKnowledgeEvent(event('shared-event'), { directory: paths.outboxDir });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('org_b') }))
      .toMatchObject({ delivered: 1, pending: 0 });
    expect(calls.slice(4)).toEqual([{ method: 'POST', organization: 'org_b' }, { method: 'GET', organization: 'org_b' }]);

    // An event that names its own organization is delivered to it.
    enqueueJudgmentKnowledgeEvent({ ...event('shared-event'), organization_id: 'org_c' } as JudgmentKnowledgeEvent, {
      directory: paths.outboxDir
    });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('org_c') }))
      .toMatchObject({ delivered: 1, pending: 0 });
    expect(calls.slice(6)).toEqual([{ method: 'POST', organization: 'org_c' }, { method: 'GET', organization: 'org_c' }]);
  });

  it('a failed cleanup of a confirmed record is only retried: no POST, no budget change, no dead-letter (attempt 6)', async () => {
    for (const origin of ['legacy', 'canonical'] as const) {
      const root = await tempRoot();
      const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
      const { port, posts, candidates } = receiver();
      candidates.set('cleanup-1', 'cand-cleanup-1');
      let reads = 0;
      const counting: JudgmentOutboxDeliveryPort = {
        organizationId: port.organizationId,
        post: (value) => port.post(value),
        readback: (input) => { reads += 1; return port.readback(input); }
      };
      // POST budget already past maxAttempts (attempt 6), last readback allowed.
      const delivery = {
        attempt: 6,
        queued_at: '2026-12-01T00:00:00.000Z',
        phase: 'readback_pending',
        readback_attempt: 5,
        post_ack: { event_id: 'cleanup-1', candidate_id: 'cand-cleanup-1', http_status: 201, received_at: '2026-12-01T00:00:01.000Z' }
      };
      if (origin === 'legacy') await writeLegacy(paths, 'cleanup-1', delivery);
      else {
        await mkdir(paths.outboxDir, { recursive: true });
        await writeFile(join(paths.outboxDir, 'cleanup-1.json'), JSON.stringify({
          schema_version: JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION, event: event('cleanup-1'), delivery
        }));
      }
      const target = join(paths.outboxDir, 'cleanup-1.json');
      let failUnlink = true;
      const storage = eioStorage(target, () => failUnlink);
      const failed = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: counting, storage, maxAttempts: 5 });
      expect(failed).toMatchObject({
        delivered: 0, failed: 0, retryable: 1, dead_lettered: 0, pending: 1,
        last_error_code: 'knowledge_event_outbox_cleanup_failed'
      });
      expect(reads).toBe(1);
      const kept = JSON.parse(await readFile(target, 'utf8'));
      expect(kept.delivery).toMatchObject({ attempt: 6, readback_attempt: 5 });
      expect(kept.delivery.last_error_code).toBeUndefined();

      failUnlink = false;
      const retried = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: counting, storage, maxAttempts: 5 });
      expect(retried).toMatchObject({ delivered: 1, dead_lettered: 0, pending: 0 });
      expect(posts).toEqual([]);
      // Canonical origin: own post_ack + exact scope reuse the receipt.
      // Legacy origin: confirmed again by GET readback before removal.
      expect(reads).toBe(origin === 'legacy' ? 2 : 1);
      expect(await readdir(paths.deadLetterDir).catch(() => [])).toEqual([]);
    }
  });

  it('a legacy record in readback_pending without post_ack is corrupt and never sent', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    await writeLegacy(paths, 'lost-ack', {
      attempt: 1,
      queued_at: '2026-12-01T00:00:00.000Z',
      phase: 'readback_pending',
      readback_attempt: 2
    });
    let calls = 0;
    const spy: JudgmentOutboxDeliveryPort = {
      async post() { calls += 1; throw new Error('must not post'); },
      async readback() { calls += 1; throw new Error('must not read back'); }
    };
    const result = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: spy });
    expect(result).toMatchObject({ delivered: 0, dead_lettered: 1, pending: 0 });
    expect(calls).toBe(0);
    expect(await readdir(paths.deadLetterDir)).toEqual(['lost-ack.json']);
  });
});

describe('review R3: fail-closed receipt scope and a single cleanup state', () => {
  function bearerFetch() {
    const calls: Array<{ method: string; authorization: string | undefined }> = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      calls.push({ method: String(init.method), authorization: headers.Authorization });
      const body = init.method === 'POST'
        ? { event_id: 'cred-event', candidate_id: 'cand-cred' }
        : {
          schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
          event_id: 'cred-event',
          candidate_id: 'cand-cred',
          processing_stage: 'retrievable',
          semantic_state: 'active'
        };
      return { ok: true, status: 200, json: async () => body };
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }

  it('organizationFromCredential A then B: B still gets POST and GET (unproven organization never short-circuits)', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    const { calls, fetchImpl } = bearerFetch();
    const portFor = (token: string) => createJudgmentKnowledgeEventOssDeliveryPort({
      endpoint: 'https://brainbase.example/api/knowledge/events',
      serviceToken: token,
      organizationFromCredential: true,
      fetchImpl
    });
    enqueueJudgmentKnowledgeEvent(event('cred-event'), { directory: paths.outboxDir });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('token-org-a') }))
      .toMatchObject({ delivered: 1, pending: 0 });
    enqueueJudgmentKnowledgeEvent(event('cred-event'), { directory: paths.outboxDir });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('token-org-b') }))
      .toMatchObject({ delivered: 1, dead_lettered: 0, pending: 0 });
    expect(calls).toEqual([
      { method: 'POST', authorization: 'Bearer token-org-a' },
      { method: 'GET', authorization: 'Bearer token-org-a' },
      { method: 'POST', authorization: 'Bearer token-org-b' },
      { method: 'GET', authorization: 'Bearer token-org-b' }
    ]);
    const receipt = JSON.parse(await readFile(join(paths.deliveryReceiptDir, 'cred-event.json'), 'utf8'));
    expect(receipt.delivery_scope.organization_id).toBeNull();
  });

  it('unlink EIO right after a new receipt at readback_attempt=5: kept pending, no dead-letter, next run re-reads and removes it', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    await writeLegacy(paths, 'last-readback', {
      attempt: 1,
      queued_at: '2026-12-01T00:00:00.000Z',
      phase: 'readback_pending',
      readback_attempt: 5,
      post_ack: {
        event_id: 'last-readback',
        candidate_id: 'cand-last-readback',
        http_status: 201,
        received_at: '2026-12-01T00:00:01.000Z'
      }
    });
    const { port, posts, candidates } = receiver();
    candidates.set('last-readback', 'cand-last-readback');
    let reads = 0;
    const counting: JudgmentOutboxDeliveryPort = {
      organizationId: port.organizationId,
      post: (value) => port.post(value),
      readback: (input) => { reads += 1; return port.readback(input); }
    };
    const target = join(paths.outboxDir, 'last-readback.json');
    let failUnlink = true;
    const storage: JudgmentOutboxStorage = {
      mkdir: (path, options) => { mkdirSync(path, options); },
      readFile: (path) => readFileSync(path, 'utf8'),
      readdir: (path) => readdirSync(path),
      rename: (from, to) => renameSync(from, to),
      unlink: (path) => {
        if (path === target && failUnlink) throw Object.assign(new Error('EIO: injected'), { code: 'EIO' });
        unlinkSync(path);
      },
      writeFile: (path, value, options) => writeFileSync(path, value, options),
      writeExclusive: (path, value, mode) => {
        const fd = openSync(path, 'wx', mode);
        try { writeFileSync(fd, value); } finally { closeSync(fd); }
      },
      link: (from, to) => linkSync(from, to),
      stat: (path) => statSync(path)
    };
    const first = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: counting, storage, maxAttempts: 5 });
    expect(first).toMatchObject({
      delivered: 0, failed: 0, retryable: 1, dead_lettered: 0, pending: 1,
      last_error_code: 'knowledge_event_outbox_cleanup_failed'
    });
    expect(posts).toEqual([]);
    expect(reads).toBe(1);
    const kept = JSON.parse(await readFile(target, 'utf8'));
    expect(kept.delivery.readback_attempt).toBe(5);
    expect(kept.delivery.last_error_code).toBeUndefined();
    expect(JSON.parse(await readFile(join(paths.deliveryReceiptDir, 'last-readback.json'), 'utf8')).status).toBe('confirmed');

    failUnlink = false;
    const second = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: counting, storage, maxAttempts: 5 });
    expect(second).toMatchObject({ delivered: 1, dead_lettered: 0, pending: 0 });
    // Legacy origin: confirmed once more by GET readback, never posted.
    expect(posts).toEqual([]);
    expect(reads).toBe(2);
    expect(await readdir(paths.deadLetterDir).catch(() => [])).toEqual([]);
  });

  it('legacy CLEANUP_PENDING whose re-check GET fails at readback_attempt=5 is only retried, never dead-lettered', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    await writeLegacy(paths, 'recheck', {
      attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', phase: 'readback_pending', readback_attempt: 5,
      post_ack: { event_id: 'recheck', candidate_id: 'cand-recheck', http_status: 201, received_at: '2026-12-01T00:00:01.000Z' }
    });
    const { port, candidates } = receiver();
    candidates.set('recheck', 'cand-recheck');
    const target = join(paths.outboxDir, 'recheck.json');
    let failUnlink = true;
    const storage = eioStorage(target, () => failUnlink);
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port, storage, maxAttempts: 5 }))
      .toMatchObject({ delivered: 0, retryable: 1, dead_lettered: 0, pending: 1 });
    failUnlink = false;
    let posts = 0;
    const down: JudgmentOutboxDeliveryPort = {
      organizationId: port.organizationId,
      async post() { posts += 1; throw new Error('must not post'); },
      async readback() {
        throw Object.assign(new Error('readback 503'), { code: 'knowledge_event_readback_http_error', phase: 'readback', status: 503 });
      }
    };
    const recheck = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: down, storage, maxAttempts: 5 });
    expect(recheck).toMatchObject({ delivered: 0, failed: 1, retryable: 1, dead_lettered: 0, pending: 1 });
    expect(posts).toBe(0);
    expect(JSON.parse(await readFile(target, 'utf8')).delivery.readback_attempt).toBe(5);
    // The destination answers again: GET confirms, then the file is removed.
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port, storage, maxAttempts: 5 }))
      .toMatchObject({ delivered: 1, dead_lettered: 0, pending: 0 });
    expect(await readdir(paths.deadLetterDir).catch(() => [])).toEqual([]);
  });

  it('without a proven organization a re-queued event is delivered normally, never short-circuited', async () => {
    const root = await tempRoot();
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root });
    const { port, posts } = receiver();
    const unscoped: JudgmentOutboxDeliveryPort = { post: (v) => port.post(v), readback: (i) => port.readback(i) };
    await writeLegacy(paths, 'no-org', { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z' });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: unscoped })).toMatchObject({ delivered: 1 });
    await writeLegacy(paths, 'no-org', { attempt: 1, queued_at: '2026-12-01T00:10:00.000Z' });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: unscoped })).toMatchObject({ delivered: 1 });
    expect(posts).toEqual(['no-org', 'no-org']);
  });
});

describe('review R4: uniform scoped-receipt match and fail-closed organization conflict', () => {
  const ENDPOINT = 'https://brainbase.example/api/knowledge/events';
  function spy() {
    const calls: Array<{ method: string; organization: string | undefined }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      calls.push({ method: String(init.method), organization: headers['x-brainbase-organization-id'] });
      const id = init.method === 'POST'
        ? JSON.parse(String(init.body)).event_id
        : decodeURIComponent(new URL(String(url)).pathname.split('/').pop() as string);
      const body = init.method === 'POST'
        ? { event_id: id, candidate_id: `cand-${id}` }
        : {
          schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
          event_id: id,
          candidate_id: `cand-${id}`,
          processing_stage: 'retrievable',
          semantic_state: 'active'
        };
      return { ok: true, status: 200, json: async () => body };
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }

  async function confirmedFor(paths: JudgmentOutboxPaths, value: JudgmentKnowledgeEvent, organizationId: string) {
    const { fetchImpl } = spy();
    enqueueJudgmentKnowledgeEvent(value, { directory: paths.outboxDir });
    const result = await deliverJudgmentKnowledgeEventOutbox({
      paths, delivery: createJudgmentKnowledgeEventOssDeliveryPort({ endpoint: ENDPOINT, organizationId, fetchImpl })
    });
    expect(result).toMatchObject({ delivered: 1 });
    const receiptPath = join(paths.deliveryReceiptDir, `${value.event_id}.json`);
    return { receiptPath, receipt: JSON.parse(await readFile(receiptPath, 'utf8')) };
  }

  async function requeueWithAck(paths: JudgmentOutboxPaths, value: JudgmentKnowledgeEvent, postAck: unknown) {
    await writeFile(join(paths.outboxDir, `${value.event_id}.json`), JSON.stringify({
      schema_version: JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION,
      event: value,
      delivery: { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', post_ack: postAck, phase: 'readback_pending' }
    }));
  }

  it('① with post_ack, a scoped receipt whose organization differs does not short-circuit', async () => {
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root: await tempRoot() });
    const value = event('ack-org');
    const { receipt } = await confirmedFor(paths, value, 'org_a');
    expect(receipt.delivery_scope.organization_id).toBe('org_a');
    await requeueWithAck(paths, value, receipt.post);
    const { calls, fetchImpl } = spy();
    const result = await deliverJudgmentKnowledgeEventOutbox({
      paths, delivery: createJudgmentKnowledgeEventOssDeliveryPort({ endpoint: ENDPOINT, organizationId: 'org_b', fetchImpl })
    });
    expect(result).toMatchObject({ delivered: 1, dead_lettered: 0 });
    expect(calls).toEqual([{ method: 'GET', organization: 'org_b' }]);
  });

  it('① with post_ack, a scoped receipt whose event digest differs does not short-circuit and is never replaced', async () => {
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root: await tempRoot() });
    const value = event('ack-digest');
    const { receipt, receiptPath } = await confirmedFor(paths, value, 'org_a');
    await writeFile(receiptPath, JSON.stringify({
      ...receipt, delivery_scope: { ...receipt.delivery_scope, event_digest: 'f'.repeat(64) }
    }));
    await requeueWithAck(paths, value, receipt.post);
    const { calls, fetchImpl } = spy();
    const result = await deliverJudgmentKnowledgeEventOutbox({
      paths, delivery: createJudgmentKnowledgeEventOssDeliveryPort({ endpoint: ENDPOINT, organizationId: 'org_a', fetchImpl })
    });
    // GET goes to the real destination, but a receipt for another body is
    // never replaced: not confirmed, normal readback budget, file kept.
    expect(result).toMatchObject({
      delivered: 0, failed: 1, retryable: 1, dead_lettered: 0, pending: 1,
      last_error_code: 'knowledge_event_receipt_body_mismatch'
    });
    expect(calls).toEqual([{ method: 'GET', organization: 'org_a' }]);
    const kept = JSON.parse(await readFile(join(paths.outboxDir, 'ack-digest.json'), 'utf8'));
    expect(kept.delivery.readback_attempt).toBe(2);
    expect(JSON.parse(await readFile(receiptPath, 'utf8')).delivery_scope.event_digest).toBe('f'.repeat(64));
  });

  it('② event organization A × port organization B with an existing receipt: never delivered, conflict (with and without post_ack)', async () => {
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root: await tempRoot() });
    const value = { ...event('org-conflict'), organization_id: 'org_a' } as JudgmentKnowledgeEvent;
    const { receipt } = await confirmedFor(paths, value, 'org_a');
    expect(receipt.delivery_scope.organization_id).toBe('org_a');

    for (const withAck of [false, true]) {
      if (withAck) await requeueWithAck(paths, value, receipt.post);
      else enqueueJudgmentKnowledgeEvent(value, { directory: paths.outboxDir });
      const { calls, fetchImpl } = spy();
      const result = await deliverJudgmentKnowledgeEventOutbox({
        paths, delivery: createJudgmentKnowledgeEventOssDeliveryPort({ endpoint: ENDPOINT, organizationId: 'org_b', fetchImpl })
      });
      expect(result).toMatchObject({
        delivered: 0, failed: 1, pending: 1, last_error_code: 'knowledge_event_organization_context_conflict'
      });
      expect(calls).toEqual([]);
      await rm(join(paths.outboxDir, 'org-conflict.json'));
    }
  });
});

describe('review R5: receipts need the record\'s own ACK and the same destination; conflict stops first', () => {
  const ENDPOINT = 'https://brainbase.example/api/knowledge/events';
  function bearerSpy() {
    const calls: Array<{ method: string; authorization: string | undefined }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      calls.push({ method: String(init.method), authorization: headers.Authorization });
      const id = init.method === 'POST'
        ? JSON.parse(String(init.body)).event_id
        : decodeURIComponent(new URL(String(url)).pathname.split('/').pop() as string);
      if (headers.Authorization === 'Bearer token-org-b' && init.method === 'GET') {
        return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
      }
      const body = init.method === 'POST'
        ? { event_id: id, candidate_id: `cand-${id}` }
        : {
          schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
          event_id: id,
          candidate_id: `cand-${id}`,
          processing_stage: 'retrievable',
          semantic_state: 'active'
        };
      return { ok: true, status: 200, json: async () => body };
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }

  async function requeueCanonical(paths: JudgmentOutboxPaths, value: JudgmentKnowledgeEvent, delivery: Record<string, unknown>) {
    await mkdir(paths.outboxDir, { recursive: true });
    await writeFile(join(paths.outboxDir, `${value.event_id}.json`), JSON.stringify({
      schema_version: JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION, event: value, delivery
    }));
  }

  it('P1-1: null organization + own ACK + receipt from Bearer A; Bearer B still gets the GET readback', async () => {
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root: await tempRoot() });
    const value = event('bearer-switch');
    const { calls, fetchImpl } = bearerSpy();
    const portFor = (token: string) => createJudgmentKnowledgeEventOssDeliveryPort({
      endpoint: ENDPOINT, serviceToken: token, organizationFromCredential: true, fetchImpl
    });
    enqueueJudgmentKnowledgeEvent(value, { directory: paths.outboxDir });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('token-org-a') }))
      .toMatchObject({ delivered: 1 });
    const receipt = JSON.parse(await readFile(join(paths.deliveryReceiptDir, 'bearer-switch.json'), 'utf8'));
    expect(receipt.delivery_scope.organization_id).toBeNull();
    expect(receipt.delivery_scope.destination_key).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(receipt)).not.toContain('token-org-a');
    const ackDelivery = { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', post_ack: receipt.post, phase: 'readback_pending' };

    // Same Bearer: the same destination, own ACK, exact scope -> receipt reused, no network.
    await requeueCanonical(paths, value, ackDelivery);
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('token-org-a') }))
      .toMatchObject({ delivered: 1, pending: 0 });
    expect(calls).toHaveLength(2);

    // Bearer B: a different destination. GET readback to B decides; B answers 404.
    await requeueCanonical(paths, value, ackDelivery);
    const switched = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('token-org-b') });
    expect(switched).toMatchObject({ delivered: 0, failed: 1, retryable: 1, dead_lettered: 0, pending: 1 });
    expect(calls.slice(2)).toEqual([{ method: 'GET', authorization: 'Bearer token-org-b' }]);
  });

  it('P1-2: event organization A × injected port organization B stops before POST, receipt and budget (any attempt)', async () => {
    for (const delivery of [
      { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z' },
      { attempt: 6, queued_at: '2026-12-01T00:00:00.000Z' },
      {
        attempt: 6, queued_at: '2026-12-01T00:00:00.000Z', phase: 'readback_pending', readback_attempt: 6,
        post_ack: { event_id: 'inj-conflict', candidate_id: 'cand-inj-conflict', received_at: '2026-12-01T00:00:01.000Z' }
      }
    ]) {
      for (const legacy of [false, true]) {
        const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root: await tempRoot() });
        const value = { ...event('inj-conflict'), organization_id: 'org_a' } as JudgmentKnowledgeEvent;
        if (legacy) {
          await mkdir(paths.outboxDir, { recursive: true });
          await writeFile(join(paths.outboxDir, 'inj-conflict.json'), JSON.stringify({ event: value, delivery }));
        } else {
          await requeueCanonical(paths, value, delivery);
        }
        let calls = 0;
        const port: JudgmentOutboxDeliveryPort = {
          organizationId: 'org_b',
          async post() { calls += 1; throw new Error('must not post'); },
          async readback() { calls += 1; throw new Error('must not read back'); }
        };
        const result = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port, maxAttempts: 5 });
        expect(result).toMatchObject({
          delivered: 0, failed: 1, retryable: 1, dead_lettered: 0, pending: 1,
          last_error_code: 'knowledge_event_organization_context_conflict'
        });
        expect(calls).toBe(0);
        expect(await readdir(paths.deadLetterDir).catch(() => [])).toEqual([]);
        const kept = JSON.parse(await readFile(join(paths.outboxDir, 'inj-conflict.json'), 'utf8'));
        expect(kept.delivery.attempt).toBe(delivery.attempt);
        expect(kept.delivery.last_error_code).toBeUndefined();
      }
    }
  });

  it('P1-3: a post_ack for a different event never lets an unscoped receipt confirm the record', async () => {
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root: await tempRoot() });
    const value = event('foreign-ack');
    await mkdir(paths.deliveryReceiptDir, { recursive: true });
    const post = { event_id: 'foreign-ack', candidate_id: 'cand-x', received_at: '2026-12-01T00:00:01.000Z' };
    await writeFile(join(paths.deliveryReceiptDir, 'foreign-ack.json'), JSON.stringify({
      schema_version: 'knowledge_event_delivery_receipt.v1',
      status: 'confirmed',
      event_id: 'foreign-ack',
      candidate_id: 'cand-x',
      project_code: 'brainbase',
      post,
      readback: {
        schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
        event_id: 'foreign-ack',
        candidate_id: 'cand-x',
        processing_stage: 'retrievable',
        semantic_state: 'active',
        readback_at: '2026-12-01T00:00:02.000Z'
      }
    }));
    let calls = 0;
    const port: JudgmentOutboxDeliveryPort = {
      async post() { calls += 1; throw new Error('must not post'); },
      async readback() { calls += 1; throw new Error('must not read back'); }
    };
    await requeueCanonical(paths, value, {
      attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', phase: 'readback_pending',
      post_ack: { ...post, event_id: 'someone-else' }
    });
    const foreign = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port });
    expect(foreign).toMatchObject({
      delivered: 0, failed: 1, pending: 1, last_error_code: 'knowledge_event_delivery_ack_identity_mismatch'
    });
    expect(calls).toBe(0);

    // The record's own valid ACK + a receipt written before scopes existed:
    // no short-circuit. GET readback confirms, then the file is removed.
    let reads = 0;
    const answering: JudgmentOutboxDeliveryPort = {
      async post() { calls += 1; throw new Error('must not post'); },
      async readback({ event: e, post: p }) {
        reads += 1;
        return {
          schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION, event_id: e.event_id, candidate_id: p.candidate_id,
          processing_stage: 'retrievable', semantic_state: 'active', readback_at: '2026-12-01T00:00:02.000Z'
        };
      }
    };
    await requeueCanonical(paths, value, {
      attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', phase: 'readback_pending', post_ack: post
    });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: answering }))
      .toMatchObject({ delivered: 1, failed: 0, pending: 0 });
    expect(calls).toBe(0);
    expect(reads).toBe(1);

    // A legacy-origin record with the same ACK and receipt is read back too.
    await writeLegacy(paths, 'foreign-ack', {
      attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', phase: 'readback_pending', post_ack: post
    });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: answering }))
      .toMatchObject({ delivered: 1, failed: 0, pending: 0, dead_lettered: 0 });
    expect(calls).toBe(0);
    expect(reads).toBe(2);
  });
});

describe('review (b) R1: exact scope only; a confirmed record is never dead-lettered across a destination change', () => {
  const ENDPOINT = 'https://brainbase.example/api/knowledge/events';
  function bearerSpy() {
    const calls: Array<{ method: string; authorization: string | undefined }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      calls.push({ method: String(init.method), authorization: headers.Authorization });
      const id = init.method === 'POST'
        ? JSON.parse(String(init.body)).event_id
        : decodeURIComponent(new URL(String(url)).pathname.split('/').pop() as string);
      if (headers.Authorization === 'Bearer token-org-b') {
        return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
      }
      const body = init.method === 'POST'
        ? { event_id: id, candidate_id: `cand-${id}` }
        : {
          schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
          event_id: id,
          candidate_id: `cand-${id}`,
          processing_stage: 'retrievable',
          semantic_state: 'active'
        };
      return { ok: true, status: 200, json: async () => body };
    }) as unknown as typeof fetch;
    const portFor = (token: string) => createJudgmentKnowledgeEventOssDeliveryPort({
      endpoint: ENDPOINT, serviceToken: token, organizationFromCredential: true, fetchImpl
    });
    return { calls, portFor };
  }

  it('P1-1: a receipt without delivery_scope (Bearer A) never deletes a canonical record for Bearer B with no network', async () => {
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root: await tempRoot() });
    const value = event('unscoped-switch');
    const { calls, portFor } = bearerSpy();
    enqueueJudgmentKnowledgeEvent(value, { directory: paths.outboxDir });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('token-org-a') }))
      .toMatchObject({ delivered: 1 });
    const receiptPath = join(paths.deliveryReceiptDir, 'unscoped-switch.json');
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    const { delivery_scope: _scope, ...unscoped } = receipt;
    await writeFile(receiptPath, JSON.stringify(unscoped));
    await writeFile(join(paths.outboxDir, 'unscoped-switch.json'), JSON.stringify({
      schema_version: JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION,
      event: value,
      delivery: { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', post_ack: receipt.post, phase: 'readback_pending' }
    }));
    const switched = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('token-org-b') });
    expect(switched).toMatchObject({ delivered: 0, failed: 1, retryable: 1, dead_lettered: 0, pending: 1 });
    expect(calls.slice(2)).toEqual([{ method: 'GET', authorization: 'Bearer token-org-b' }]);
    // Same Bearer A, still unscoped: GET confirms, then delete (no POST).
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('token-org-a') }))
      .toMatchObject({ delivered: 1, dead_lettered: 0, pending: 0 });
    expect(calls.slice(3)).toEqual([{ method: 'GET', authorization: 'Bearer token-org-a' }]);
  });

  it('P1-1: a partial scope without destination_key never matches, even for a port without a key', async () => {
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root: await tempRoot() });
    const { port, candidates } = receiver();
    let reads = 0;
    const keyless: JudgmentOutboxDeliveryPort = {
      organizationId: port.organizationId,
      post: async () => { throw new Error('must not post'); },
      readback: (input) => { reads += 1; return port.readback(input); }
    };
    candidates.set('partial-scope', 'cand-partial-scope');
    enqueueJudgmentKnowledgeEvent(event('partial-scope'), { directory: paths.outboxDir });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port })).toMatchObject({ delivered: 1 });
    const receiptPath = join(paths.deliveryReceiptDir, 'partial-scope.json');
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    expect(receipt.delivery_scope).toEqual({
      organization_id: 'org_test', destination_key: null, event_digest: expect.stringMatching(/^[0-9a-f]{64}$/)
    });
    const ackRecord = JSON.stringify({
      schema_version: JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION,
      event: event('partial-scope'),
      delivery: { attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', post_ack: receipt.post, phase: 'readback_pending' }
    });
    // Exact three-field scope: receipt reused, 0 network.
    await writeFile(join(paths.outboxDir, 'partial-scope.json'), ackRecord);
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: keyless })).toMatchObject({ delivered: 1 });
    expect(reads).toBe(0);
    // destination_key missing: not an exact match -> GET readback.
    const { destination_key: _key, ...partial } = receipt.delivery_scope;
    await writeFile(receiptPath, JSON.stringify({ ...receipt, delivery_scope: partial }));
    await writeFile(join(paths.outboxDir, 'partial-scope.json'), ackRecord);
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: keyless })).toMatchObject({ delivered: 1 });
    expect(reads).toBe(1);
  });

  it('P1-2: confirmed legacy record, unlink EIO, then Bearer B GET 404 at readback_attempt=5: no budget, no dead-letter, only retried', async () => {
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root: await tempRoot() });
    const { calls, portFor } = bearerSpy();
    await writeLegacy(paths, 'confirmed-switch', {
      attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', phase: 'readback_pending', readback_attempt: 5,
      post_ack: { event_id: 'confirmed-switch', candidate_id: 'cand-confirmed-switch', http_status: 201, received_at: '2026-12-01T00:00:01.000Z' }
    });
    const target = join(paths.outboxDir, 'confirmed-switch.json');
    let failUnlink = true;
    const storage = eioStorage(target, () => failUnlink);
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('token-org-a'), storage, maxAttempts: 5 }))
      .toMatchObject({ delivered: 0, retryable: 1, dead_lettered: 0, pending: 1, last_error_code: 'knowledge_event_outbox_cleanup_failed' });
    const before = await readFile(target, 'utf8');
    failUnlink = false;
    for (let run = 0; run < 3; run += 1) {
      const switched = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('token-org-b'), storage, maxAttempts: 5 });
      expect(switched).toMatchObject({ delivered: 0, failed: 1, retryable: 1, dead_lettered: 0, pending: 1 });
      expect(await readFile(target, 'utf8')).toBe(before);
    }
    expect(calls.map((call) => call.method)).toEqual(['GET', 'GET', 'GET', 'GET']);
    expect(calls.slice(1).every((call) => call.authorization === 'Bearer token-org-b')).toBe(true);
    expect(await readdir(paths.deadLetterDir).catch(() => [])).toEqual([]);
    // Back on Bearer A: GET confirms, then the file is removed. Never POSTed.
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: portFor('token-org-a'), storage, maxAttempts: 5 }))
      .toMatchObject({ delivered: 1, dead_lettered: 0, pending: 0 });
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
  });
});

describe('review (b) R2: protection needs the same body; confirmed re-checks never starve unsent events', () => {
  function readbackOk(value: JudgmentKnowledgeEvent, candidateId: string | null) {
    return {
      schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
      event_id: value.event_id,
      candidate_id: candidateId,
      processing_stage: 'retrievable' as const,
      semantic_state: 'active' as const,
      readback_at: '2026-12-01T00:00:02.000Z'
    };
  }

  async function confirmBodyA(paths: JudgmentOutboxPaths, id: string) {
    const { port } = receiver();
    enqueueJudgmentKnowledgeEvent(event(id), { directory: paths.outboxDir });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port })).toMatchObject({ delivered: 1 });
    const receiptPath = join(paths.deliveryReceiptDir, `${id}.json`);
    return { receiptPath, receipt: JSON.parse(await readFile(receiptPath, 'utf8')) };
  }

  async function queueBodyBWithAckOfA(paths: JudgmentOutboxPaths, id: string, post: unknown, readbackAttempt: number) {
    const bodyB = { ...event(id), body_hash: `hash-${id}-B`, payload: { summary: 'body B, never posted' } } as JudgmentKnowledgeEvent;
    await writeFile(join(paths.outboxDir, `${id}.json`), JSON.stringify({
      schema_version: JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION,
      event: bodyB,
      delivery: { attempt: 5, queued_at: '2026-12-01T00:00:00.000Z', post_ack: post, phase: 'readback_pending', readback_attempt: readbackAttempt }
    }));
  }

  it('P1-1: a receipt for body A gives body B no budget exemption: GET 404 charges the budget and dead-letters at the limit', async () => {
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root: await tempRoot() });
    const { receipt, receiptPath } = await confirmBodyA(paths, 'body-swap');
    await queueBodyBWithAckOfA(paths, 'body-swap', receipt.post, 5);
    let posts = 0;
    const notFound: JudgmentOutboxDeliveryPort = {
      organizationId: 'org_test',
      async post() { posts += 1; throw new Error('must not post'); },
      async readback() {
        throw Object.assign(new Error('not found'), { code: 'knowledge_event_readback_http_error', phase: 'readback', status: 404 });
      }
    };
    const result = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: notFound, maxAttempts: 5 });
    expect(result).toMatchObject({ delivered: 0, failed: 1, dead_lettered: 1, pending: 0 });
    expect(posts).toBe(0);
    expect(JSON.parse(await readFile(join(paths.deadLetterDir, 'body-swap.json'), 'utf8')).delivery.readback_attempt).toBe(6);
    expect(JSON.parse(await readFile(receiptPath, 'utf8'))).toEqual(receipt);
  });

  it('P1-1: GET 200 for the candidate of body A never confirms body B nor replaces the receipt', async () => {
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root: await tempRoot() });
    const { receipt, receiptPath } = await confirmBodyA(paths, 'body-swap-ok');
    await queueBodyBWithAckOfA(paths, 'body-swap-ok', receipt.post, 1);
    let posts = 0;
    let reads = 0;
    const answering: JudgmentOutboxDeliveryPort = {
      organizationId: 'org_test',
      async post() { posts += 1; throw new Error('must not post'); },
      async readback({ event: value, post }) { reads += 1; return readbackOk(value, post.candidate_id); }
    };
    const result = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: answering, maxAttempts: 5 });
    expect(result).toMatchObject({
      delivered: 0, failed: 1, retryable: 1, dead_lettered: 0, pending: 1,
      last_error_code: 'knowledge_event_receipt_body_mismatch'
    });
    expect(posts).toBe(0);
    expect(reads).toBe(1);
    expect(JSON.parse(await readFile(receiptPath, 'utf8'))).toEqual(receipt);
    const kept = JSON.parse(await readFile(join(paths.outboxDir, 'body-swap-ok.json'), 'utf8'));
    expect(kept.event.body_hash).toBe('hash-body-swap-ok-B');
    expect(kept.delivery.readback_attempt).toBe(2);
  });

  it('P1-2: 20 confirmed records failing their re-check never use the 20 delivery slots ahead of an unsent event (3 runs)', async () => {
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root: await tempRoot() });
    const { port } = receiver();
    const confirmedIds = Array.from({ length: 20 }, (_, index) => `a-${String(index).padStart(2, '0')}`);
    for (const id of confirmedIds) enqueueJudgmentKnowledgeEvent(event(id), { directory: paths.outboxDir });
    expect(await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port, limit: 20 })).toMatchObject({ delivered: 20 });
    // Back as cleanup-pending legacy-origin records: own ACK, receipt, GET needed.
    for (const id of confirmedIds) {
      const receipt = JSON.parse(await readFile(join(paths.deliveryReceiptDir, `${id}.json`), 'utf8'));
      await writeFile(join(paths.outboxDir, `${id}.json`), JSON.stringify({
        schema_version: JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION,
        event: event(id),
        delivery: {
          attempt: 1, queued_at: '2026-12-01T00:00:00.000Z', post_ack: receipt.post, phase: 'readback_pending',
          readback_attempt: 5, legacy_upgraded_at: '2026-12-01T00:00:00.000Z'
        }
      }));
    }
    const before = new Map<string, string>();
    for (const id of confirmedIds) before.set(id, await readFile(join(paths.outboxDir, `${id}.json`), 'utf8'));
    let gets = 0;
    const posted: string[] = [];
    const switched: JudgmentOutboxDeliveryPort = {
      organizationId: 'org_test',
      async post(value) { posted.push(value.event_id); return port.post(value); },
      async readback(input) {
        gets += 1;
        if (input.event.event_id.startsWith('a-')) {
          throw Object.assign(new Error('not found'), { code: 'knowledge_event_readback_http_error', phase: 'readback', status: 404 });
        }
        return port.readback(input);
      }
    };
    const fresh = ['z-new-1', 'z-new-2', 'z-new-3'];
    for (const [run, id] of fresh.entries()) {
      enqueueJudgmentKnowledgeEvent(event(id), { directory: paths.outboxDir });
      const getsBefore = gets;
      const result = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: switched, limit: 20, maxAttempts: 5 });
      // The unsent event goes first (1 POST + 1 GET), the re-checks use the 19 slots left.
      expect(result).toMatchObject({ delivered: 1, dead_lettered: 0, pending: 20 });
      expect(posted).toEqual(fresh.slice(0, run + 1));
      expect(gets - getsBefore).toBe(20);
    }
    for (const id of confirmedIds) expect(await readFile(join(paths.outboxDir, `${id}.json`), 'utf8')).toBe(before.get(id));
    expect(await readdir(paths.deadLetterDir).catch(() => [])).toEqual([]);
  });

  it('P1-2: held organization conflicts and receipt cleanups use no delivery slot', async () => {
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ root: await tempRoot() });
    const { port, posts } = receiver();
    await mkdir(paths.outboxDir, { recursive: true });
    for (const id of ['a-held-1', 'a-held-2', 'a-held-3']) {
      enqueueJudgmentKnowledgeEvent({ ...event(id), organization_id: 'org_other' } as JudgmentKnowledgeEvent, { directory: paths.outboxDir });
    }
    enqueueJudgmentKnowledgeEvent(event('z-unsent'), { directory: paths.outboxDir });
    const result = await deliverJudgmentKnowledgeEventOutbox({ paths, delivery: port, limit: 1 });
    expect(result).toMatchObject({ delivered: 1, retryable: 3, pending: 3, last_error_code: 'knowledge_event_organization_context_conflict' });
    expect(posts).toEqual(['z-unsent']);
  });
});
