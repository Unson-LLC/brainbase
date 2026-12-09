import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createJudgmentJournalTurnPublisher,
  readJudgmentJournalTurnOutboxCoverage,
  type JudgmentJournalTurnInput,
} from '../src/judgment-journal-turn-publisher.js';
import { canonicalJson } from '../src/judgment-resolution-contract.js';
import { createJudgmentJournalTurnOutbox, judgmentJournalTurnContentDigest } from '../src/judgment-journal-turn-outbox.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const orgDigest = (value: unknown) => `sha256:${hash(canonicalJson(value))}`;
const API = 'https://api.example.test';
const ENDPOINT = `${API}/api/organization/judgment-journal/turns`;
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const principal = { personId: 'per_owner', tenantId: 'tenant' };
const turn = (turnId: string, extra: Partial<JudgmentJournalTurnInput> = {}): JudgmentJournalTurnInput => ({
  sessionId: 'session', turnId, projectCode: 'project', trustedToken: `jwt-${turnId}`, trustedPrincipal: principal, ...extra,
});

async function journal() {
  const root = await mkdtemp(join(tmpdir(), 'journal-outbox-'));
  roots.push(root);
  return root;
}

async function writeTurn(root: string, turnId: string, note = 'private journal content') {
  const prefix = join(root, hash('session'), hash(turnId));
  await mkdir(`${prefix}.events`, { recursive: true });
  const files = {
    '.episode.json': { owner_person_id: principal.personId, tenant_id: principal.tenantId,
      initial_route_receipt: { resolution_id: `resolution-${turnId}`, project_code: 'project', turn_id: turnId } },
    '.final.json': { event_count: 1, finalized_at: '2026-12-08T00:00:00.000Z', note },
    '.events/event.json': { event_sequence: 0, event_fingerprint: 'a'.repeat(64), tool_use_id: 'tool-1' },
  };
  for (const [suffix, value] of Object.entries(files)) await writeFile(`${prefix}${suffix}`, JSON.stringify(value));
}

/**
 * Mirrors the receiving route of brainbase-organization judgment-journal-db
 * (http.js + store.recordTurn): flag/pool 503 codes, person-only scope,
 * idempotent saved/already_saved, and 409 for the same id with other content.
 */
function receiver(mode: { enabled: boolean; pool: boolean; projects?: string[] }) {
  const rows = new Map<string, { content: string; events: string }>();
  const calls: { token: string; body: string }[] = [];
  const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    expect(url).toBe(ENDPOINT);
    const token = String((init?.headers as Record<string, string>).Authorization).replace(/^Bearer /u, '');
    calls.push({ token, body: String(init?.body) });
    if (!mode.enabled || !mode.pool) {
      return json(503, { error: { code: mode.enabled ? 'judgment_journal_db_not_connected' : 'judgment_journal_db_not_enabled' } });
    }
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (!(mode.projects ?? ['project']).includes(String(body.project_code))) {
      return json(403, { error: { code: 'judgment_journal_scope_denied' } });
    }
    const content = orgDigest({ episode: body.episode, final: body.final, turn_input: body.turn_input ?? null,
      value_proof: body.value_proof ?? null, entrypoint: body.entrypoint, turn_ref: body.turn_ref });
    const events = orgDigest(body.events);
    const recordId = hash(`organization/${principal.personId}/${String(body.project_code)}/${String(body.turn_ref)}`);
    const key = recordId;
    const existing = rows.get(key);
    if (existing) {
      if (existing.content !== content || existing.events !== events) return json(409, { error: { code: 'judgment_journal_conflict' } });
      return json(200, { status: 'already_saved', resolution_id: body.resolution_id, content_digest: content, record_id: recordId });
    }
    rows.set(key, { content, events });
    return json(201, { status: 'saved', resolution_id: body.resolution_id, content_digest: content, record_id: recordId });
  });
  return { fetch, rows, calls, mode };
}

/** Entry record with its immutable final outcome applied, as the outbox reads it. */
async function effective(root: string, streamKey: string, position: number) {
  const dir = join(root, 'turn-publish-outbox', 'streams', streamKey, 'positions');
  const name = String(position).padStart(12, '0');
  const entry = JSON.parse(await readFile(join(dir, `${name}.json`), 'utf8'));
  try {
    const done = JSON.parse(await readFile(join(dir, `${name}.decision.json`), 'utf8'));
    return { ...entry, state: done.state, last_result: done.last_result, ack: done.ack };
  } catch { return entry; }
}

async function files(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out.push(join(entry.parentPath, entry.name));
  }
  return out;
}

describe('judgment journal turn outbox', () => {
  it('does not ACK a DB=0 or pool-less 503 and keeps the diagnosis separate', async () => {
    for (const [enabled, code] of [[false, 'judgment_journal_db_not_enabled'], [true, 'judgment_journal_db_not_connected']] as const) {
      const root = await journal();
      await writeTurn(root, 't1');
      const server = receiver({ enabled, pool: false });
      const onError = vi.fn();
      await createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: server.fetch, onError })(turn('t1'));
      expect(onError.mock.calls).toEqual([['judgment_journal_http_failed']]);
      const [stream] = await readJudgmentJournalTurnOutboxCoverage(join(root, 'turn-publish-outbox'));
      expect(stream).toMatchObject({ source: 'hosted_stop:claude_code', next_position: 1, local_ack_prefix: -1,
        counts: { pending: 1 }, gaps: [{ position: 0, state: 'pending' }], complete: false,
        scope: { tenant_id: 'tenant', person_id: 'per_owner', project_code: 'project' }, destination: ENDPOINT });
      const entry = await effective(root, stream.stream_key, 0);
      expect(entry).toMatchObject({ state: 'pending', attempts: 1, last_result: `http_503:${code}` });
      expect(entry.ack).toBeUndefined();
    }
  });

  it('resends the frozen body with a later verified request and ACKs only a matching 201', async () => {
    const root = await journal();
    await writeTurn(root, 't1');
    const server = receiver({ enabled: false, pool: false });
    let clock = Date.parse('2026-12-08T00:00:00Z');
    const options = { apiBaseUrl: API, journalRoot: root, fetch: server.fetch, now: () => clock, onError: () => undefined };
    await createJudgmentJournalTurnPublisher(options)(turn('t1'));
    const frozen = server.calls[0].body;

    // Restart with a new publisher instance; the operator enables the DB.
    server.mode.enabled = true;
    server.mode.pool = true;
    await writeTurn(root, 't2');
    clock += 5 * 60 * 1000;
    await createJudgmentJournalTurnPublisher(options)(turn('t2'));
    expect(server.calls.map(call => call.token)).toEqual(['jwt-t1', 'jwt-t2', 'jwt-t2']);
    expect(server.calls[2].body).toBe(frozen);
    const [stream] = await readJudgmentJournalTurnOutboxCoverage(join(root, 'turn-publish-outbox'));
    expect(stream).toMatchObject({ next_position: 2, local_ack_prefix: 1, counts: { acked: 2 }, gaps: [] });
    // Credentials are never persisted and ACKed payloads are released.
    for (const path of await files(join(root, 'turn-publish-outbox'))) {
      const text = await readFile(path, 'utf8');
      expect(text).not.toContain('jwt-');
      expect(path).not.toMatch(/payload/u);
    }
  });

  it('ACKs an already-saved body after a timeout and never ACKs an unverified 2xx', async () => {
    const root = await journal();
    await writeTurn(root, 't1');
    const server = receiver({ enabled: true, pool: true });
    let clock = Date.parse('2026-12-08T00:00:00Z');
    let mode: 'timeout' | 'empty' | 'mismatch' | 'real' = 'timeout';
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      const response = await server.fetch(url, init);
      if (mode === 'timeout') throw new DOMException('timeout', 'TimeoutError');
      if (mode === 'empty') return new Response(null, { status: 201 });
      if (mode === 'mismatch') return new Response(JSON.stringify({ status: 'already_saved', resolution_id: 'resolution-t1',
        content_digest: 'sha256:other', record_id: 'f'.repeat(64) }), { status: 200 });
      return response;
    });
    const onError = vi.fn();
    const publish = createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch, onError, now: () => clock });
    await publish(turn('t1'));
    mode = 'empty';
    clock += 60 * 60 * 1000;
    await publish(turn('t1'));
    mode = 'real';
    clock += 60 * 60 * 1000;
    await publish(turn('t1'));
    expect(onError.mock.calls).toEqual([['judgment_journal_network_failed'], ['judgment_journal_ack_unverified']]);
    const [stream] = await readJudgmentJournalTurnOutboxCoverage(join(root, 'turn-publish-outbox'));
    expect(stream).toMatchObject({ next_position: 1, local_ack_prefix: 0, counts: { acked: 1 } });
    const entry = await effective(root, stream.stream_key, 0);
    expect(entry.ack).toMatchObject({ http_status: 200, status: 'already_saved', resolution_id: 'resolution-t1' });

    const other = await journal();
    await writeTurn(other, 't1');
    mode = 'mismatch';
    const onMismatch = vi.fn();
    await createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: other, fetch, onError: onMismatch })(turn('t1'));
    expect(onMismatch.mock.calls).toEqual([['judgment_journal_ack_unverified']]);
    const [mismatch] = await readJudgmentJournalTurnOutboxCoverage(join(other, 'turn-publish-outbox'));
    expect(mismatch).toMatchObject({ local_ack_prefix: -1, gaps: [{ position: 0, state: 'ack_mismatch' }] });
  });

  it('quarantines a different-content 409 and a revoked-scope 403 without ACK or retry', async () => {
    const root = await journal();
    await writeTurn(root, 't1', 'first content');
    const server = receiver({ enabled: true, pool: true });
    // The receiver already holds a different body for the same turn id.
    const seeded = await journal();
    await writeTurn(seeded, 't1', 'other content');
    await createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: seeded, fetch: server.fetch })(turn('t1'));
    const onError = vi.fn();
    const publish = createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: server.fetch, onError });
    await publish(turn('t1'));
    await publish(turn('t1'));
    expect(onError.mock.calls).toEqual([['judgment_journal_conflict']]);
    expect(server.calls).toHaveLength(2);

    const revoked = await journal();
    await writeTurn(revoked, 't3');
    server.mode.projects = [];
    const onRevoked = vi.fn();
    await createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: revoked, fetch: server.fetch, onError: onRevoked })(turn('t3'));
    expect(onRevoked.mock.calls).toEqual([['judgment_journal_http_failed']]);
    const [stream] = await readJudgmentJournalTurnOutboxCoverage(join(revoked, 'turn-publish-outbox'));
    expect(stream.gaps).toEqual([{ position: 0, state: 'scope_denied' }]);
  });

  it('keeps another person, tenant, and destination out of a drain', async () => {
    const root = await journal();
    await writeTurn(root, 't1');
    const server = receiver({ enabled: false, pool: false });
    await createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: server.fetch, onError: () => undefined })(turn('t1'));
    server.mode.enabled = true;
    server.mode.pool = true;
    const outbox = createJudgmentJournalTurnOutbox({ root: join(root, 'turn-publish-outbox'), now: () => Date.now() + 3_600_000 });
    const send = vi.fn(async () => ({ kind: 'retry' as const, result: 'unexpected' }));
    for (const scope of [{ tenantId: 'tenant', personId: 'per_other', destination: ENDPOINT },
      { tenantId: 'other', personId: 'per_owner', destination: ENDPOINT },
      { tenantId: 'tenant', personId: 'per_owner', destination: 'https://elsewhere.test/api/organization/judgment-journal/turns' }]) {
      expect((await outbox.drain({ ...scope, send })).attempted).toBe(0);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('records capacity drops and crash holes as explicit gaps', async () => {
    const root = await journal();
    await writeTurn(root, 't1');
    await writeTurn(root, 't2');
    const server = receiver({ enabled: false, pool: false });
    const onError = vi.fn();
    const publish = createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: server.fetch, onError,
      outboxLimits: { maxPendingEntries: 1 } });
    await publish(turn('t1'));
    await publish(turn('t2'));
    // t2 is dropped; t1 is still inside its backoff window and is not resent.
    expect(onError.mock.calls).toEqual([['judgment_journal_http_failed'], ['judgment_journal_outbox_full']]);
    expect(server.calls).toHaveLength(1);
    let [stream] = await readJudgmentJournalTurnOutboxCoverage(join(root, 'turn-publish-outbox'));
    expect(stream.gaps).toEqual([{ position: 0, state: 'pending' }, { position: 1, state: 'dropped_capacity' }]);

    // Crash after reserving a position: the entry stays `reserved` without payload or index.
    const positions = join(root, 'turn-publish-outbox', 'streams', stream.stream_key, 'positions');
    const entry = JSON.parse(await readFile(join(positions, '000000000000.json'), 'utf8'));
    await writeFile(join(positions, '000000000002.json'), JSON.stringify({ ...entry, position: 2, state: 'reserved',
      artifact_id: 'crashed', next_attempt_at: null }));
    // A deleted position file is reported as missing, never skipped.
    await writeFile(join(positions, '000000000004.json'), JSON.stringify({ ...entry, position: 4, state: 'acked' }));
    [stream] = await readJudgmentJournalTurnOutboxCoverage(join(root, 'turn-publish-outbox'));
    expect(stream).toMatchObject({ next_position: 5, local_ack_prefix: -1 });
    expect(stream.gaps.map(gap => gap.state)).toEqual(['pending', 'dropped_capacity', 'reserved', 'missing']);
  });

  it('expires after bounded attempts and never ACKs', async () => {
    const root = await journal();
    await writeTurn(root, 't1');
    const server = receiver({ enabled: false, pool: false });
    let clock = Date.parse('2026-12-08T00:00:00Z');
    const publish = createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: server.fetch,
      onError: () => undefined, now: () => clock, outboxLimits: { maxAttempts: 2 } });
    for (let i = 0; i < 4; i += 1) {
      await publish(turn('t1'));
      clock += 24 * 60 * 60 * 1000;
    }
    expect(server.calls).toHaveLength(2);
    const [stream] = await readJudgmentJournalTurnOutboxCoverage(join(root, 'turn-publish-outbox'));
    expect(stream.gaps).toEqual([{ position: 0, state: 'expired' }]);
  });

  it('keeps the first frozen body when the same turn is re-finalized with other content', async () => {
    const root = await journal();
    await writeTurn(root, 't1', 'first');
    const server = receiver({ enabled: false, pool: false });
    const onError = vi.fn();
    const publish = createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: server.fetch, onError });
    await publish(turn('t1'));
    await writeTurn(root, 't1', 'second');
    await publish(turn('t1'));
    expect(onError.mock.calls).toContainEqual(['judgment_journal_outbox_local_conflict']);
    expect(new Set(server.calls.map(call => call.body)).size).toBe(1);
    expect(server.calls[0].body).toContain('first');
  });

  it('separates Claude Code and Antigravity streams with their own generation', async () => {
    const outbox = createJudgmentJournalTurnOutbox({ root: join(await journal(), 'outbox') });
    const scope = { tenant_id: 'tenant', person_id: 'per_owner', project_code: 'project' };
    const body = (entrypoint: string) => ({ resolution_id: 'r', turn_ref: `${'a'.repeat(64)}/${'b'.repeat(64)}`,
      entrypoint, episode: {}, final: {}, events: [] });
    const a = await outbox.enqueue({ source: 'hosted_stop:claude_code', scope, destination: ENDPOINT, body: body('claude_code') });
    const b = await outbox.enqueue({ source: 'hosted_stop:antigravity', scope, destination: ENDPOINT, body: body('antigravity') });
    expect(a.streamKey).not.toBe(b.streamKey);
    const coverage = await outbox.coverage();
    expect(coverage.map(stream => stream.source).sort()).toEqual(['hosted_stop:antigravity', 'hosted_stop:claude_code']);
    expect(new Set(coverage.map(stream => stream.generation)).size).toBe(2);
    // Losing a stream directory starts a new generation instead of reusing positions silently.
    await rm(join(outbox.root, 'streams', a.streamKey), { recursive: true });
    await outbox.enqueue({ source: 'hosted_stop:claude_code', scope, destination: ENDPOINT, body: body('claude_code') });
    const after = (await outbox.coverage()).find(stream => stream.source === 'hosted_stop:claude_code');
    expect(after?.generation).not.toBe(coverage.find(stream => stream.source === 'hosted_stop:claude_code')?.generation);
  });

  it('serializes concurrent drains of one entry with a lease', async () => {
    const root = await journal();
    await writeTurn(root, 't1');
    const server = receiver({ enabled: true, pool: true });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => { await gate; return server.fetch(url, init); });
    const publish = createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch });
    const first = publish(turn('t1'));
    await new Promise(resolve => setTimeout(resolve, 20));
    const second = publish(turn('t1'));
    await new Promise(resolve => setTimeout(resolve, 20));
    release();
    await Promise.all([first, second]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('bounds the ledger: compacts settled prefixes and counts overflow instead of growing', async () => {
    const root = await journal();
    const server = receiver({ enabled: false, pool: false });
    const outboxRoot = join(root, 'turn-publish-outbox');
    const publish = createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: server.fetch,
      onError: () => undefined, outboxLimits: { maxPendingEntries: 2, maxLedgerEntries: 6 } });
    for (let i = 0; i < 20; i += 1) {
      await writeTurn(root, `t${i}`);
      await publish(turn(`t${i}`));
    }
    const positionsOnDisk = (await files(outboxRoot)).filter(path => /positions\/\d{12}\.json$/u.test(path));
    expect(positionsOnDisk.length).toBeLessThanOrEqual(6);
    const [stream] = await readJudgmentJournalTurnOutboxCoverage(outboxRoot);
    // 2 pending + dropped markers; once the cap is hit, only the counter moves.
    expect(stream.counts.pending).toBe(2);
    expect(stream.next_position + stream.overflow_unpositioned).toBe(20);
    expect(stream.overflow_unpositioned).toBeGreaterThan(0);
    expect(stream.local_ack_prefix).toBe(-1);
    expect(stream.gap_count).toBe(stream.next_position);

    // Enabling the DB acks the pending pair; compaction then frees the ledger and positions stay monotonic.
    server.mode.enabled = true;
    server.mode.pool = true;
    const later = createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: server.fetch,
      onError: () => undefined, now: () => Date.now() + 3_600_000, outboxLimits: { maxPendingEntries: 2, maxLedgerEntries: 6 } });
    await writeTurn(root, 'next');
    await later(turn('next'));
    // The ledger was still full (pending at the head blocks compaction), so `next` only moved the counter.
    const [mid] = await readJudgmentJournalTurnOutboxCoverage(outboxRoot);
    expect(mid).toMatchObject({ next_position: stream.next_position, counts: { acked: 2 },
      overflow_unpositioned: stream.overflow_unpositioned + 1 });
    await writeTurn(root, 'after');
    await later(turn('after'));
    const [after] = await readJudgmentJournalTurnOutboxCoverage(outboxRoot);
    expect(after.counts.acked).toBe(3);
    expect(after.next_position).toBe(stream.next_position + 1);
    expect(after.compacted_through).toBe(stream.next_position - 1);
    expect(after.local_ack_prefix).toBe(1);
    expect(after.gap_count).toBe(after.next_position - 3);
  });

  it('compacts an acked prefix without losing the prefix or reusing positions', async () => {
    const root = await journal();
    const server = receiver({ enabled: true, pool: true });
    const outboxRoot = join(root, 'turn-publish-outbox');
    const publish = createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: server.fetch,
      outboxLimits: { maxLedgerEntries: 3 } });
    for (let i = 0; i < 7; i += 1) {
      await writeTurn(root, `t${i}`);
      await publish(turn(`t${i}`));
    }
    const [stream] = await readJudgmentJournalTurnOutboxCoverage(outboxRoot);
    expect(stream).toMatchObject({ next_position: 7, local_ack_prefix: 6, gap_count: 0, overflow_unpositioned: 0 });
    expect(stream.compacted_through).toBeGreaterThanOrEqual(2);
    // Re-publishing a compacted turn is resolved by the receiver's idempotency, not by a stale index.
    await publish(turn('t0'));
    const [again] = await readJudgmentJournalTurnOutboxCoverage(outboxRoot);
    expect(again).toMatchObject({ next_position: 8, local_ack_prefix: 7 });
    expect(server.rows.size).toBe(7);
  });

  it('does not let a drain with an expired lease overwrite a newer ACK', async () => {
    const root = await journal();
    await writeTurn(root, 't1');
    const server = receiver({ enabled: true, pool: true });
    let clock = Date.parse('2026-12-08T00:00:00Z');
    const outbox = createJudgmentJournalTurnOutbox({ root: join(root, 'turn-publish-outbox'), now: () => clock });
    const body = JSON.parse(JSON.stringify({ resolution_id: 'r', turn_ref: `${'a'.repeat(64)}/${'b'.repeat(64)}`,
      entrypoint: 'claude_code', episode: {}, final: {}, events: [] }));
    const queued = await outbox.enqueue({ source: 'hosted_stop:claude_code',
      scope: { tenant_id: 'tenant', person_id: 'per_owner', project_code: 'project' }, destination: ENDPOINT, body });
    let releaseSlow!: () => void;
    let slowSending!: () => void;
    const sending = new Promise<void>(resolve => { slowSending = resolve; });
    const slow = outbox.drain({ tenantId: 'tenant', personId: 'per_owner', destination: ENDPOINT,
      send: () => new Promise(resolve => { releaseSlow = () => resolve({ kind: 'retry', result: 'network_failed' }); slowSending(); }) });
    await sending; // the slow drain holds the lease and is mid-send
    clock += 60_000; // lease expired while the slow send is still in flight
    const fast = await outbox.drain({ tenantId: 'tenant', personId: 'per_owner', destination: ENDPOINT,
      send: async () => ({ kind: 'ack', ack: { http_status: 201, status: 'saved', resolution_id: 'r',
        content_digest: judgmentJournalTurnContentDigest(body), record_id: 'f'.repeat(64),
        acked_at: new Date(clock).toISOString() } }) });
    expect(fast.acked).toBe(1);
    releaseSlow();
    await slow;
    const [stream] = await outbox.coverage();
    expect(stream).toMatchObject({ local_ack_prefix: queued.position, counts: { acked: 1 } });
    expect(server.calls).toHaveLength(0);
  });

  it('serializes concurrent enqueues so the ledger cap and accounting hold', async () => {
    const root = join(await journal(), 'outbox');
    // Nine fsynced enqueues queue behind one lock; on a busy shared disk that exceeds the 2 s
    // production wait, and this case checks serialization, not latency.
    const outboxes = [0, 1, 2].map(() => createJudgmentJournalTurnOutbox({ root,
      limits: { maxLedgerEntries: 3, maxPendingEntries: 100, lockWaitMs: 60_000 } }));
    const scope = { tenant_id: 'tenant', person_id: 'per_owner', project_code: 'project' };
    await Promise.all(Array.from({ length: 9 }, (_, i) => outboxes[i % 3].enqueue({
      source: 'hosted_stop:claude_code', scope, destination: ENDPOINT,
      body: { resolution_id: `r${i}`, turn_ref: `${'a'.repeat(64)}/${hash(String(i))}`, entrypoint: 'claude_code',
        episode: {}, final: {}, events: [] } })));
    const [stream] = await outboxes[0].coverage();
    expect(stream.next_position).toBe(3);
    expect(stream.next_position + stream.overflow_unpositioned).toBe(9);
  });

  it('recovers a crash between indexing and pending on the next Stop, and ignores leftover temp files', async () => {
    const root = await journal();
    await writeTurn(root, 't1');
    const server = receiver({ enabled: true, pool: true });
    const outboxRoot = join(root, 'turn-publish-outbox');
    const offline = receiver({ enabled: false, pool: false });
    await createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: offline.fetch,
      onError: () => undefined })(turn('t1'));
    const [stream] = await readJudgmentJournalTurnOutboxCoverage(outboxRoot);
    const dir = join(outboxRoot, 'streams', stream.stream_key);
    const entry = JSON.parse(await readFile(join(dir, 'positions', '000000000000.json'), 'utf8'));
    // Simulate the crash window: indexed and frozen, but never marked pending; plus a torn temp file.
    await writeFile(join(dir, 'positions', '000000000000.json'), JSON.stringify({ ...entry, state: 'reserved', attempts: 0 }));
    await writeFile(join(dir, 'stream.json.torn.tmp'), '');
    await createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: server.fetch })(turn('t1'));
    const [after] = await readJudgmentJournalTurnOutboxCoverage(outboxRoot);
    expect(after).toMatchObject({ next_position: 1, local_ack_prefix: 0 });
    expect(server.rows.size).toBe(1);
  });

  it('counts an attempt before the POST, so a crash mid-send still consumes it', async () => {
    let clock = Date.parse('2026-12-08T00:00:00Z');
    const outbox = createJudgmentJournalTurnOutbox({ root: join(await journal(), 'outbox'), now: () => clock,
      limits: { maxAttempts: 1 } });
    await outbox.enqueue({ source: 'hosted_stop:claude_code',
      scope: { tenant_id: 'tenant', person_id: 'per_owner', project_code: 'project' }, destination: ENDPOINT,
      body: { resolution_id: 'r', turn_ref: `${'a'.repeat(64)}/${'b'.repeat(64)}`, entrypoint: 'claude_code',
        episode: {}, final: {}, events: [] } });
    const drainInput = { tenantId: 'tenant', personId: 'per_owner', destination: ENDPOINT };
    // The process "dies" during the POST: the send never settles.
    let posting!: () => void;
    const posted = new Promise<void>(resolve => { posting = resolve; });
    void outbox.drain({ ...drainInput, send: () => { posting(); return new Promise<never>(() => undefined); } });
    await posted;
    clock += 24 * 60 * 60 * 1000;
    const send = vi.fn(async () => ({ kind: 'retry' as const, result: 'unexpected' }));
    const result = await outbox.drain({ ...drainInput, send });
    expect(send).not.toHaveBeenCalled();
    expect(result.outcomes).toEqual([expect.objectContaining({ state: 'expired' })]);
  });

  it('starts no POST after the drain deadline', async () => {
    const outbox = createJudgmentJournalTurnOutbox({ root: join(await journal(), 'outbox') });
    await outbox.enqueue({ source: 'hosted_stop:claude_code',
      scope: { tenant_id: 'tenant', person_id: 'per_owner', project_code: 'project' }, destination: ENDPOINT,
      body: { resolution_id: 'r', turn_ref: `${'a'.repeat(64)}/${'b'.repeat(64)}`, entrypoint: 'claude_code',
        episode: {}, final: {}, events: [] } });
    const send = vi.fn(async () => ({ kind: 'retry' as const, result: 'late' }));
    await outbox.drain({ tenantId: 'tenant', personId: 'per_owner', destination: ENDPOINT, send, deadline: Date.now() - 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it('reclaims files left by a compaction interrupted after its summary write', async () => {
    const root = await journal();
    const server = receiver({ enabled: true, pool: true });
    const outboxRoot = join(root, 'turn-publish-outbox');
    const publish = createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: server.fetch });
    for (const id of ['t0', 't1']) { await writeTurn(root, id); await publish(turn(id)); }
    const [stream] = await readJudgmentJournalTurnOutboxCoverage(outboxRoot);
    const dir = join(outboxRoot, 'streams', stream.stream_key);
    await mkdir(join(dir, 'summaries'), { recursive: true });
    await writeFile(join(dir, 'summaries', '000000000001.json'), JSON.stringify({ settled_through: 1, acked_prefix: 1,
      counts: { acked: 2 }, gap_count: 0, gap_sample: [], recent_from: 0,
      recent: [{ state: 'acked', last_result: 'saved' }, { state: 'acked', last_result: 'saved' }] }));
    await createJudgmentJournalTurnOutbox({ root: outboxRoot }).compact(stream.stream_key);
    expect((await readdir(join(dir, 'positions'))).filter(name => name.endsWith('.json'))).toEqual([]);
    const [after] = await readJudgmentJournalTurnOutboxCoverage(outboxRoot);
    expect(after).toMatchObject({ next_position: 2, local_ack_prefix: 1, compacted_through: 1 });
  });

  it('reports a verified ACK that lands after another drain expired the entry as expired, like the ledger', async () => {
    let clock = Date.parse('2026-12-08T00:00:00Z');
    const outbox = createJudgmentJournalTurnOutbox({ root: join(await journal(), 'outbox'), now: () => clock,
      limits: { maxAttempts: 1 } });
    const body = { resolution_id: 'r', turn_ref: `${'a'.repeat(64)}/${'b'.repeat(64)}`, entrypoint: 'claude_code',
      episode: {}, final: {}, events: [] };
    await outbox.enqueue({ source: 'hosted_stop:claude_code',
      scope: { tenant_id: 'tenant', person_id: 'per_owner', project_code: 'project' }, destination: ENDPOINT, body });
    const drainInput = { tenantId: 'tenant', personId: 'per_owner', destination: ENDPOINT };
    let deliver!: () => void;
    let sending!: () => void;
    const inFlight = new Promise<void>(resolve => { sending = resolve; });
    const slow = outbox.drain({ ...drainInput, send: () => new Promise(resolve => {
      sending();
      deliver = () => resolve({ kind: 'ack', ack: { http_status: 201, status: 'saved', resolution_id: 'r',
        content_digest: judgmentJournalTurnContentDigest(body), record_id: 'f'.repeat(64),
        acked_at: new Date(clock).toISOString() } });
    }) });
    await inFlight;
    clock += 24 * 60 * 60 * 1000;
    const expiring = await outbox.drain({ ...drainInput, send: vi.fn() });
    expect(expiring.outcomes).toEqual([expect.objectContaining({ state: 'expired' })]);
    deliver();
    // The first decision stays; the late sender reports it instead of an ACK nobody else will see.
    const late = await slow;
    expect(late.acked).toBe(0);
    expect(late.outcomes).toEqual([expect.objectContaining({ state: 'expired' })]);
    const [stream] = await outbox.coverage();
    expect(stream).toMatchObject({ local_ack_prefix: -1, counts: { expired: 1 }, gap_count: 1 });
    const restarted = await readJudgmentJournalTurnOutboxCoverage(outbox.root);
    expect(restarted[0]).toMatchObject({ local_ack_prefix: -1, counts: { expired: 1 } });
  });

  it('does not resend within the backoff window when the same turn stops again', async () => {
    const root = await journal();
    await writeTurn(root, 't1');
    const server = receiver({ enabled: false, pool: false });
    const publish = createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: server.fetch,
      onError: () => undefined, now: () => Date.parse('2026-12-08T00:00:00Z') });
    for (let i = 0; i < 5; i += 1) await publish(turn('t1'));
    expect(server.calls).toHaveLength(1);
  });

  it('compaction keeps the index of an artifact re-registered at a later position', async () => {
    let clock = Date.parse('2026-12-08T00:00:00Z');
    const root = join(await journal(), 'outbox');
    const outbox = createJudgmentJournalTurnOutbox({ root, now: () => clock });
    const scope = { tenant_id: 'tenant', person_id: 'per_owner', project_code: 'project' };
    const body = (note: string) => ({ resolution_id: 'r', turn_ref: `${'a'.repeat(64)}/${'b'.repeat(64)}`,
      entrypoint: 'claude_code', episode: { note }, final: {}, events: [] });
    const first = await outbox.enqueue({ source: 'hosted_stop:claude_code', scope, destination: ENDPOINT, body: body('one') });
    const dir = join(root, 'streams', first.streamKey);
    // Crash window before indexing: position 0 stays reserved and unindexed.
    const entry = JSON.parse(await readFile(join(dir, 'positions', '000000000000.json'), 'utf8'));
    await writeFile(join(dir, 'positions', '000000000000.json'), JSON.stringify({ ...entry, state: 'reserved' }));
    await rm(join(dir, 'keys'), { recursive: true });
    await mkdir(join(dir, 'keys'));
    const second = await outbox.enqueue({ source: 'hosted_stop:claude_code', scope, destination: ENDPOINT, body: body('one') });
    expect(second).toMatchObject({ kind: 'queued', position: 1 });
    clock += 60 * 60 * 1000; // position 0 is now a stale crash hole
    await outbox.compact(first.streamKey);
    const third = await outbox.enqueue({ source: 'hosted_stop:claude_code', scope, destination: ENDPOINT, body: body('two') });
    expect(third).toMatchObject({ kind: 'local_conflict', position: 1 });
    const [stream] = await outbox.coverage();
    expect(stream).toMatchObject({ compacted_through: 0, next_position: 2, gaps: [{ position: 0, state: 'reserved' },
      { position: 1, state: 'pending' }] });
  });

  it('folds a decided non-ACK outcome at once, and a late ACK for it still reads expired', async () => {
    let clock = Date.parse('2026-12-08T00:00:00Z');
    const outbox = createJudgmentJournalTurnOutbox({ root: join(await journal(), 'outbox'), now: () => clock,
      limits: { maxAttempts: 0 } });
    const queued = await outbox.enqueue({ source: 'hosted_stop:claude_code',
      scope: { tenant_id: 'tenant', person_id: 'per_owner', project_code: 'project' }, destination: ENDPOINT,
      body: { resolution_id: 'r', turn_ref: `${'a'.repeat(64)}/${'b'.repeat(64)}`, entrypoint: 'claude_code',
        episode: {}, final: {}, events: [] } });
    await outbox.drain({ tenantId: 'tenant', personId: 'per_owner', destination: ENDPOINT, send: vi.fn() });
    expect((await outbox.coverage())[0]).toMatchObject({ compacted_through: -1, gaps: [{ position: 0, state: 'expired' }] });
    await outbox.compact(queued.streamKey);
    expect((await outbox.coverage())[0]).toMatchObject({ compacted_through: 0, gap_count: 1, local_ack_prefix: -1 });
    clock += 60 * 60 * 1000;
    expect((await outbox.coverage())[0]).toMatchObject({ compacted_through: 0, gap_count: 1, local_ack_prefix: -1 });
  });

  it('never applies an ACK marker recorded for another body at the same position', async () => {
    const root = join(await journal(), 'outbox');
    const outbox = createJudgmentJournalTurnOutbox({ root });
    const queued = await outbox.enqueue({ source: 'hosted_stop:claude_code',
      scope: { tenant_id: 'tenant', person_id: 'per_owner', project_code: 'project' }, destination: ENDPOINT,
      body: { resolution_id: 'r', turn_ref: `${'a'.repeat(64)}/${'b'.repeat(64)}`, entrypoint: 'claude_code',
        episode: {}, final: {}, events: [] } });
    const entry = JSON.parse(await readFile(join(root, 'streams', queued.streamKey, 'positions', '000000000000.json'), 'utf8'));
    await writeFile(join(root, 'streams', queued.streamKey, 'positions', '000000000000.decision.json'), JSON.stringify({
      state: 'acked', last_result: 'saved', at: new Date().toISOString(), payload_digest: 'f'.repeat(64),
      reservation_id: entry.reservation_id,
      ack: { http_status: 201, status: 'saved', resolution_id: 'other', content_digest: 'sha256:other',
        record_id: 'f'.repeat(64), acked_at: new Date().toISOString() } }));
    const [stream] = await outbox.coverage();
    expect(stream).toMatchObject({ local_ack_prefix: -1, gaps: [{ position: 0, state: 'missing' }] });
    expect(stream.counts.acked).toBeUndefined();
  });

  it('ignores a stale compactor summary older than the newest version', async () => {
    const root = await journal();
    const server = receiver({ enabled: true, pool: true });
    const outboxRoot = join(root, 'turn-publish-outbox');
    const publish = createJudgmentJournalTurnPublisher({ apiBaseUrl: API, journalRoot: root, fetch: server.fetch });
    for (const id of ['t0', 't1']) { await writeTurn(root, id); await publish(turn(id)); }
    const outbox = createJudgmentJournalTurnOutbox({ root: outboxRoot });
    const [stream] = await outbox.coverage();
    await outbox.compact(stream.stream_key);
    // A compactor that paused after folding only position 0 writes its older summary late.
    await writeFile(join(outboxRoot, 'streams', stream.stream_key, 'summaries', '000000000000.json'),
      JSON.stringify({ settled_through: 0, acked_prefix: 0, counts: { acked: 1 }, gap_count: 0, gap_sample: [],
        recent_from: 0, recent: [{ state: 'acked', last_result: 'saved' }] }));
    expect((await outbox.coverage())[0]).toMatchObject({ compacted_through: 1, local_ack_prefix: 1, counts: { acked: 2 } });
  });
});
