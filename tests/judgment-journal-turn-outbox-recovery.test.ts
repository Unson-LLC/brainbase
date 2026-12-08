import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createJudgmentJournalTurnOutbox,
  judgmentJournalTurnContentDigest,
  type JudgmentJournalTurnOutboxLimits,
  type SendOutcome,
} from '../src/judgment-journal-turn-outbox.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const DEST = 'https://api.example.test/api/organization/judgment-journal/turns';
const DAY = 24 * 60 * 60 * 1000;
const scopeOf = (person: string, tenant = 'tenant') => ({ tenant_id: tenant, person_id: person, project_code: 'project' });
const body = (id: string) => ({ turn_ref: `turn-${id}`, resolution_id: `resolution-${id}`, episode: { id }, final: { id }, entrypoint: 'claude_code' });
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };
type Hook = (point: string, detail: Record<string, unknown>) => Promise<void>;

async function setup(limits: Partial<JudgmentJournalTurnOutboxLimits> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'journal-outbox-recovery-'));
  roots.push(root);
  const time = { clock: Date.parse('2026-12-08T00:00:00.000Z') };
  const open = (testHook?: Hook) => createJudgmentJournalTurnOutbox({ root, limits, now: () => time.clock, testHook });
  const outbox = open();
  const posts: { person: string; turn: string }[] = [];
  /** A receiver that saves every body and answers with a matching 201. */
  const ack = (person: string) => async (payload: string): Promise<SendOutcome> => {
    const b = JSON.parse(payload) as Record<string, unknown>;
    posts.push({ person, turn: String(b.turn_ref) });
    return { kind: 'ack', ack: { http_status: 201, status: 'saved', resolution_id: String(b.resolution_id),
      content_digest: judgmentJournalTurnContentDigest(b), record_id: 'f'.repeat(64), acked_at: new Date(time.clock).toISOString() } };
  };
  const retry = (person: string) => async (payload: string): Promise<SendOutcome> => {
    posts.push({ person, turn: String((JSON.parse(payload) as Record<string, unknown>).turn_ref) });
    return { kind: 'retry', result: 'network_failed' };
  };
  const enqueue = (person: string, id: string, o = outbox) => o.enqueue({ source: 'hosted_stop:claude_code', scope: scopeOf(person), destination: DEST, body: body(id) });
  const drain = (person: string, send: (payload: string) => Promise<SendOutcome>, o = outbox) =>
    o.drain({ tenantId: 'tenant', personId: person, destination: DEST, send });
  const byPerson = async () => Object.fromEntries((await outbox.coverage()).map(s => [s.scope.person_id, s]));
  return { root, time, open, outbox, posts, ack, retry, enqueue, drain, byPerson };
}

describe('expired pending entries of another stream release the shared capacity', () => {
  it('a turn of person B is queued and sent once A\'s unsendable entry passed its age limit, with no POST for A', async () => {
    const t = await setup({ maxPendingEntries: 1 });
    expect((await t.enqueue('A', 'a1')).kind).toBe('queued');
    await t.drain('A', t.retry('A'));
    // Within the age limit A still holds the only slot: B is dropped, as before.
    t.time.clock += 3 * DAY;
    expect((await t.enqueue('B', 'b3')).kind).toBe('dropped_capacity');
    // Past the 7-day limit A can never be sent again. Old: B stayed dropped on day 8, 9 and 10.
    t.time.clock += 5 * DAY;
    expect((await t.enqueue('B', 'b8')).kind).toBe('queued');
    const drained = await t.drain('B', t.ack('B'));
    expect(drained.acked).toBe(1);
    expect(t.posts).toEqual([{ person: 'A', turn: 'turn-a1' }, { person: 'B', turn: 'turn-b8' }]);
    const streams = await t.byPerson();
    expect(streams.A.counts).toEqual({ expired: 1 });
    expect(streams.B.counts).toEqual({ dropped_capacity: 1, acked: 1 });
    // A's later drain finds nothing to resend: the expiry is the decision, not a retry.
    expect((await t.drain('A', t.ack('A'))).outcomes).toEqual([]);
    expect(t.posts).toHaveLength(2);
  });

  it('an entry at its attempt limit frees its slot without waiting for the age limit', async () => {
    const t = await setup({ maxPendingEntries: 1, maxAttempts: 1, baseBackoffMs: 1_000 });
    await t.enqueue('A', 'a1');
    await t.drain('A', t.retry('A'));
    expect((await t.enqueue('B', 'b1')).kind).toBe('dropped_capacity'); // backoff not over yet
    t.time.clock += 1_001;
    expect((await t.enqueue('B', 'b2')).kind).toBe('queued');
    expect((await t.byPerson()).A.counts).toEqual({ expired: 1 });
  });

  it('does not expire an entry another drain is sending under its lease', async () => {
    const t = await setup({ maxPendingEntries: 1, leaseMs: 60 * DAY });
    await t.enqueue('A', 'a1');
    const sending = deferred();
    const release = deferred();
    const slow = t.drain('A', async payload => { sending.resolve(); await release.promise; return t.ack('A')(payload); });
    await sending.promise;
    t.time.clock += 8 * DAY;
    expect((await t.enqueue('B', 'b8')).kind).toBe('dropped_capacity');
    release.resolve();
    expect((await slow).acked).toBe(1);
    expect((await t.byPerson()).A.counts).toEqual({ acked: 1 });
  });

  it('keeps tenants apart: an expiry never sends another tenant\'s body or lets B drain it', async () => {
    const t = await setup({ maxPendingEntries: 1 });
    await t.outbox.enqueue({ source: 'hosted_stop:claude_code', scope: scopeOf('A', 'other'), destination: DEST, body: body('a1') });
    t.time.clock += 8 * DAY;
    expect((await t.enqueue('B', 'b8')).kind).toBe('queued');
    await t.drain('B', t.ack('B'));
    expect(t.posts).toEqual([{ person: 'B', turn: 'turn-b8' }]);
  });

  it('a full ledger recovers by folding expired entries of other streams', async () => {
    const t = await setup({ maxPendingEntries: 10, maxLedgerEntries: 1 });
    await t.enqueue('A', 'a1');
    t.time.clock += 8 * DAY;
    const queued = await t.enqueue('B', 'b8');
    expect(queued).toMatchObject({ kind: 'queued', position: 0 });
    const streams = await t.byPerson();
    expect(streams.A).toMatchObject({ compacted_through: 0, counts: { expired: 1 }, overflow_unpositioned: 0 });
    expect(t.posts).toEqual([]);
  });
});

describe('#1215 review case: scope A fails once with 503 and never returns', () => {
  // https://github.com/Unson-LLC/brainbase/pull/1215#issuecomment-7526691424 : after the age limit and
  // the stale window, five turns of scope B were all dropped (B POSTs: 0) under either cap.
  const caps: [string, Partial<JudgmentJournalTurnOutboxLimits>][] = [
    ['the ledger cap', { maxPendingEntries: 1, maxLedgerEntries: 1 }],
    ['the pending entry cap', { maxPendingEntries: 1, maxLedgerEntries: 4 }],
    ['the pending byte cap', { maxPendingEntries: 100, maxPendingBytes: 200 }],
  ];
  for (const [name, limits] of caps) {
    it(`five turns of B are sent and ACKed under ${name}, with no further POST for A`, async () => {
      const t = await setup(limits);
      expect(await t.enqueue('A', 'a')).toMatchObject({ kind: 'queued', position: 0 });
      await t.drain('A', async payload => { t.posts.push({ person: 'A', turn: String(JSON.parse(payload).turn_ref) });
        return { kind: 'retry', result: 'http_503' }; });
      t.time.clock += t.outbox.limits.maxAgeMs + t.outbox.limits.reservedStaleMs + 1;
      for (const turn of ['b1', 'b2', 'b3', 'b4', 'b5']) {
        expect((await t.enqueue('B', turn)).kind).toBe('queued');
        expect((await t.drain('B', t.ack('B'))).acked).toBe(1);
      }
      expect(t.posts.filter(p => p.person === 'A')).toEqual([{ person: 'A', turn: 'turn-a' }]);
      expect(t.posts.filter(p => p.person === 'B').map(p => p.turn)).toEqual(['turn-b1', 'turn-b2', 'turn-b3', 'turn-b4', 'turn-b5']);
      const streams = await t.byPerson();
      expect(streams.A.counts).toEqual({ expired: 1 });
      expect(streams.B).toMatchObject({ counts: { acked: 5 }, local_ack_prefix: 4, overflow_unpositioned: 0 });
      // A's own later drain still sends nothing: the expiry stands and the scope check is unchanged.
      expect((await t.drain('A', t.ack('A'))).attempted).toBe(0);
    });
  }
  it('the byte cap test really binds: one frozen body fills it before expiry', async () => {
    const t = await setup({ maxPendingEntries: 100, maxPendingBytes: 200 });
    await t.enqueue('A', 'a');
    expect((await t.enqueue('B', 'b0')).kind).toBe('dropped_capacity');
  });
});

describe('a reservation interrupted after its payload and index is recovered by the next turn', () => {
  /** Reserve turn t1 and stop the process after payload and index, before the entry turns pending. */
  async function interrupted(t: Awaited<ReturnType<typeof setup>>) {
    const crashing = t.open(async point => { if (point === 'enqueue:beforePending') throw new Error('process_killed'); });
    await expect(t.enqueue('A', 't1', crashing)).rejects.toThrow('process_killed');
    const [stream] = await t.outbox.coverage();
    expect(stream.counts).toEqual({ reserved: 1 });
    const dir = join(t.root, 'streams', stream.stream_key);
    return { key: stream.stream_key, dir, entryFile: join(dir, 'positions', '000000000000.json'),
      payloadFile: join(dir, 'positions', '000000000000.payload.json') };
  }

  it('sends t1 with the Stop of a different turn t2 and keeps it after the fold', async () => {
    const t = await setup();
    await interrupted(t);
    t.time.clock += 31_000; // the crashed writer's enqueue lock has lapsed
    const next = await t.enqueue('A', 't2');
    expect(next).toMatchObject({ kind: 'queued', position: 1 });
    await t.drain('A', t.ack('A'));
    // Old: only t2 was sent, and the fold turned t1 into a crash hole.
    expect(t.posts.map(p => p.turn).sort()).toEqual(['turn-t1', 'turn-t2']);
    t.time.clock += 600_001;
    await t.outbox.compact(next.streamKey);
    const [stream] = await t.outbox.coverage();
    expect(stream).toMatchObject({ compacted_through: 1, local_ack_prefix: 1, counts: { acked: 2 }, gap_count: 0 });
  });

  it('counts the recovered turn against the capacity before the new turn', async () => {
    const t = await setup({ maxPendingEntries: 1 });
    await interrupted(t);
    t.time.clock += 31_000;
    expect((await t.enqueue('A', 't2')).kind).toBe('dropped_capacity');
    await t.drain('A', t.ack('A'));
    expect(t.posts.map(p => p.turn)).toEqual(['turn-t1']);
  });

  const failClosed: [string, (paths: Awaited<ReturnType<typeof interrupted>>) => Promise<void>][] = [
    ['a missing payload', async ({ payloadFile }) => { await rm(payloadFile); }],
    ['a payload that no longer hashes to its digest', async ({ payloadFile }) => {
      await writeFile(payloadFile, (await readFile(payloadFile, 'utf8')).replace('turn-t1', 'turn-tX'));
    }],
    ['an index that names another digest', async ({ dir }) => {
      const keys = join(dir, 'keys');
      const [name] = await readdir(keys);
      const index = JSON.parse(await readFile(join(keys, name), 'utf8'));
      await writeFile(join(keys, name), JSON.stringify({ ...index, payload_digest: '0'.repeat(64) }));
    }],
    ['an unreadable index', async ({ dir }) => {
      const keys = join(dir, 'keys');
      const [name] = await readdir(keys);
      await writeFile(join(keys, name), '{');
    }],
    ['an entry whose scope is another person', async ({ entryFile }) => {
      const entry = JSON.parse(await readFile(entryFile, 'utf8'));
      await writeFile(entryFile, JSON.stringify({ ...entry, scope: { ...entry.scope, person_id: 'B' } }));
    }],
  ];
  for (const [name, damage] of failClosed) {
    it(`never sends ${name}, and folds it as a crash hole`, async () => {
      const t = await setup();
      const paths = await interrupted(t);
      await damage(paths);
      t.time.clock += 31_000;
      await t.enqueue('A', 't2');
      await t.drain('A', t.ack('A'));
      await t.drain('B', t.ack('B'));
      expect(t.posts.map(p => p.turn)).toEqual(['turn-t2']);
      t.time.clock += 600_001;
      await t.outbox.compact(paths.key);
      const [stream] = await t.outbox.coverage();
      expect(stream.gaps).toEqual([{ position: 0, state: 'reserved' }]);
    });
  }
});

describe('a summary read while compactions move it twice', () => {
  it('returns the newest complete version instead of ENOENT, and never a lower watermark', async () => {
    const t = await setup();
    const fold = async (id: string) => {
      const q = await t.enqueue('A', id);
      await t.drain('A', t.ack('A'));
      await t.outbox.compact(q.streamKey);
    };
    await fold('0');
    const listed = deferred();
    const resume = deferred();
    const points: string[] = [];
    let paused = false;
    const reader = t.open(async (point, detail) => {
      points.push(`${point}:${String(detail.version ?? '')}`);
      if (point === 'summary:listed' && !paused) { paused = true; listed.resolve(); await resume.promise; }
    });
    const reading = reader.coverage();
    await listed.promise;
    await fold('1');
    await fold('2');
    const summaries = (await readdir(join(t.root, 'streams', (await t.outbox.coverage())[0].stream_key, 'summaries'))).sort();
    expect(summaries).toEqual(['000000000001.json', '000000000002.json']);
    resume.resolve();
    // Old: the read of 000000000000.json failed with ENOENT.
    const [stream] = await reading;
    expect(points).toContain('summary:vanished:0');
    expect(stream).toMatchObject({ compacted_through: 2, local_ack_prefix: 2, counts: { acked: 3 }, gap_count: 0 });
  });
});
