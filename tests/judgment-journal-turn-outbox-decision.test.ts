import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Lets a test make chosen unlinks fail, as a full disk, a lock held by another program, or EIO would. */
const gate = vi.hoisted(() => ({ failUnlink: undefined as undefined | ((path: string) => boolean), failed: [] as string[] }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    unlink: async (path: string) => {
      if (gate.failUnlink?.(String(path))) {
        gate.failed.push(String(path));
        throw Object.assign(new Error('injected unlink failure'), { code: 'EIO' });
      }
      return actual.unlink(path);
    },
  };
});

const { createJudgmentJournalTurnOutbox, judgmentJournalTurnContentDigest } = await import('../src/judgment-journal-turn-outbox.js');

const roots: string[] = [];
afterEach(async () => {
  gate.failUnlink = undefined; gate.failed = [];
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const scope = { tenant_id: 'tenant', person_id: 'per_owner', project_code: 'project' };
const DEST = 'https://api.example.test/api/organization/judgment-journal/turns';
const DRAIN = { tenantId: 'tenant', personId: 'per_owner', destination: DEST };
const body = (id: string) => ({ turn_ref: `turn-${id}`, resolution_id: `resolution-${id}`, episode: { id }, final: { id }, entrypoint: 'stop' });
const ackFor = (b: Record<string, unknown>) => ({ kind: 'ack' as const, ack: {
  http_status: 201 as const, status: 'saved' as const, resolution_id: String(b.resolution_id),
  content_digest: judgmentJournalTurnContentDigest(b), record_id: 'f'.repeat(64), acked_at: '2026-12-08T00:00:00.000Z' } });
const deferred = <T = void>() => { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
const limits = { leaseMs: 1_000, reservedStaleMs: 5_000, maxAttempts: 1, baseBackoffMs: 0 };
const RECENT = 8;
const TURNS = 30;
type Hook = (point: string, detail: Record<string, unknown>) => Promise<void>;

/** Sender A holds a matched 201 but is paused; its lease lapses and drain B expires position 0. */
async function pausedMatchedSender(testHook?: Hook) {
  const root = await mkdtemp(join(tmpdir(), 'journal-outbox-decision-'));
  roots.push(root);
  const time = { clock: Date.parse('2026-12-08T00:00:00.000Z') };
  // A short exact-outcome window keeps the eviction case to a few dozen fsynced turns, so it
  // does not depend on how fast a shared CI disk syncs (300 turns took 17 s on an idle ext4 disk).
  const open = (hook?: Hook) => createJudgmentJournalTurnOutbox({ root, limits, now: () => time.clock, testHook: hook,
    recentOutcomes: RECENT });
  const outbox = open(testHook);
  const b0 = body('0');
  const queued = await outbox.enqueue({ source: 'hook', scope, destination: DEST, body: b0 });
  const entryFile = join(root, 'streams', queued.streamKey, 'positions', '000000000000.json');
  const matched = deferred();
  const sending = deferred();
  const drainA = outbox.drain({ ...DRAIN, send: async () => { sending.resolve(); await matched.promise; return ackFor(b0); } });
  await sending.promise;
  // What A's drain wrote for the reservation before sending: a stale copy of the same reservation.
  const staleEntry = await readFile(entryFile, 'utf8');
  time.clock += limits.leaseMs + 1;
  const b = await outbox.drain({ ...DRAIN, send: async () => { throw new Error('B must not send'); } });
  expect(b.outcomes.map(o => o.state)).toEqual(['expired']);
  const ledger = async () => (await open().coverage())[0];
  return { root, time, open, outbox, queued, entryFile, staleEntry, matched, drainA, ledger };
}

describe('one durable decision per position', () => {
  it('a failed entry and decision unlink during the fold does not let a late sender ACK', async () => {
    const t = await pausedMatchedSender();
    gate.failUnlink = path => /positions[/\\]000000000000\.(?:json|decision\.json)$/u.test(path);
    await t.outbox.compact(t.queued.streamKey);
    expect(gate.failed.length).toBeGreaterThan(0);
    gate.failUnlink = undefined;
    t.matched.resolve();
    const a = await t.drainA;
    expect(a.acked).toBe(0);
    expect(a.outcomes.map(o => o.state)).toEqual(['expired']);
    expect(await t.ledger()).toMatchObject({ compacted_through: 0, local_ack_prefix: -1, counts: { expired: 1 } });
    // The leftovers are reclaimed by the next fold.
    await t.open().compact(t.queued.streamKey);
    expect((await readdir(join(t.root, 'streams', t.queued.streamKey, 'positions'))).filter(n => n.startsWith('000000000000'))).toEqual([]);
  });

  it('a stale drain that renames the same reservation back after the fold does not let a late sender ACK', async () => {
    const t = await pausedMatchedSender();
    await t.outbox.compact(t.queued.streamKey);
    await writeFile(`${t.entryFile}.late.tmp`, t.staleEntry);
    await rename(`${t.entryFile}.late.tmp`, t.entryFile);
    t.matched.resolve();
    const a = await t.drainA;
    expect(a.outcomes.map(o => o.state)).toEqual(['expired']);
    expect(await t.ledger()).toMatchObject({ compacted_through: 0, local_ack_prefix: -1, counts: { expired: 1 } });
  });

  it('a decision file a late writer recreates at a covered number is never believed', async () => {
    const t = await pausedMatchedSender();
    const decisionFile = t.entryFile.replace(/\.json$/u, '.decision.json');
    const expired = await readFile(decisionFile, 'utf8');
    await t.outbox.compact(t.queued.streamKey);
    // An ACK decision for the same reservation appears after the fold (a writer that was stopped mid-write).
    await writeFile(decisionFile, JSON.stringify({ ...JSON.parse(expired), state: 'acked', last_result: 'saved', ack: ackFor(body('0')).ack }));
    await rename(`${t.entryFile}`, `${t.entryFile}.x`).catch(() => undefined);
    await writeFile(t.entryFile, t.staleEntry);
    t.matched.resolve();
    expect((await t.drainA).outcomes.map(o => o.state)).toEqual(['expired']);
    expect(await t.ledger()).toMatchObject({ local_ack_prefix: -1, counts: { expired: 1 } });
  });

  it('a compactor whose lock lapsed does not publish a summary from decisions a late writer recreated', async () => {
    // C2 reads the summary, then stops. C1 folds position 0 as expired and removes its files; a late
    // writer then puts the entry and an ACK decision back. C2 resumes and must not fold that ACK.
    const t = await pausedMatchedSender();
    const decisionFile = t.entryFile.replace(/\.json$/u, '.decision.json');
    const expired = JSON.parse(await readFile(decisionFile, 'utf8'));
    const paused = deferred();
    const resume = deferred();
    const points: string[] = [];
    const c2 = t.open(async (point) => {
      points.push(point);
      if (point === 'compact:afterBase') { paused.resolve(); await resume.promise; }
    });
    const running = c2.compact(t.queued.streamKey);
    await paused.promise;
    t.time.clock += limits.leaseMs + 1; // C2's enqueue lock lapses
    await t.open().compact(t.queued.streamKey);
    expect(await readdir(join(t.root, 'streams', t.queued.streamKey, 'positions'))).toEqual([]);
    await writeFile(t.entryFile, t.staleEntry);
    await writeFile(decisionFile, JSON.stringify({ ...expired, state: 'acked', last_result: 'saved', ack: ackFor(body('0')).ack }));
    resume.resolve();
    await running;
    const summary = JSON.parse(await readFile(join(t.root, 'streams', t.queued.streamKey, 'summaries', '000000000000.json'), 'utf8'));
    expect(summary).toMatchObject({ settled_through: 0, acked_prefix: -1, counts: { expired: 1 } });
    expect(await readdir(join(t.root, 'streams', t.queued.streamKey, 'summaries'))).toEqual(['000000000000.json']);
    t.matched.resolve();
    expect((await t.drainA).outcomes.map(o => o.state)).toEqual(['expired']);
    expect(await t.ledger()).toMatchObject({ compacted_through: 0, local_ack_prefix: -1, counts: { expired: 1 } });
  });

  it('a matched ACK written before a process restart stays the decision, and a later expiry cannot replace it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'journal-outbox-decision-'));
    roots.push(root);
    let clock = Date.parse('2026-12-08T00:00:00.000Z');
    const b0 = body('0');
    const first = createJudgmentJournalTurnOutbox({ root, limits, now: () => clock,
      // The process dies right after the decision is durable and before anything else runs.
      testHook: async (point) => { if (point === 'finalize:afterDecision') throw new Error('process_killed'); } });
    await first.enqueue({ source: 'hook', scope, destination: DEST, body: b0 });
    await expect(first.drain({ ...DRAIN, send: async () => ackFor(b0) })).rejects.toThrow('process_killed');
    clock += 24 * 60 * 60 * 1000;
    const second = createJudgmentJournalTurnOutbox({ root, limits, now: () => clock });
    expect((await second.coverage())[0]).toMatchObject({ local_ack_prefix: 0, counts: { acked: 1 } });
    const again = await second.drain({ ...DRAIN, send: async () => { throw new Error('must not resend'); } });
    expect(again.outcomes).toEqual([]);
    await second.compact((await second.coverage())[0].stream_key);
    expect((await second.coverage())[0]).toMatchObject({ compacted_through: 0, local_ack_prefix: 0, counts: { acked: 1 } });
  });

  it('a sender far behind the fold gets an explicit eviction, never an ACK, and the ledger stays bounded', async () => {
    const t = await pausedMatchedSender();
    const outbox = t.open();
    for (let i = 1; i <= TURNS; i += 1) {
      const q = await outbox.enqueue({ source: 'hook', scope, destination: DEST, body: body(String(i)) });
      if (q.position === null) throw new Error('unexpected ledger overflow');
      await outbox.drain({ ...DRAIN, prefer: [{ streamKey: q.streamKey, position: q.position }], send: async () => ackFor(body(String(i))) });
      if (i % 4 === 0) await outbox.compact(q.streamKey);
    }
    await outbox.compact(t.queued.streamKey);
    t.matched.resolve();
    const a = await t.drainA;
    expect(a.acked).toBe(0);
    expect(a.outcomes.map(o => o.state)).toEqual(['evicted']);
    const ledger = await t.ledger();
    expect(ledger).toMatchObject({ compacted_through: TURNS, local_ack_prefix: -1, counts: { expired: 1, acked: TURNS } });
    const summary = JSON.parse(await readFile(join(t.root, 'streams', t.queued.streamKey, 'summaries', `${String(TURNS).padStart(12, '0')}.json`), 'utf8'));
    expect(summary.recent).toHaveLength(RECENT);
    expect(summary.recent_from).toBe(TURNS + 1 - RECENT);
    expect(await readdir(join(t.root, 'streams', t.queued.streamKey, 'summaries'))).toHaveLength(2);
    // The late sender's own decision file was swept or is swept by the next fold; nothing else stays.
    await outbox.compact(t.queued.streamKey);
    expect(await readdir(join(t.root, 'streams', t.queued.streamKey, 'positions'))).toEqual([]);
  });

  it('refuses the unreleased seal layout instead of guessing its outcomes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'journal-outbox-decision-'));
    roots.push(root);
    const outbox = createJudgmentJournalTurnOutbox({ root });
    const q = await outbox.enqueue({ source: 'hook', scope, destination: DEST, body: body('0') });
    await writeFile(join(root, 'streams', q.streamKey, 'positions', '000000000000.seal.json'), '{}');
    await expect(outbox.coverage()).rejects.toThrow('judgment_journal_outbox_legacy_layout');
  });
});
