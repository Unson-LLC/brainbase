import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Lets a test hold the compactor right before it publishes a summary version. */
const gate = vi.hoisted(() => ({
  hold: undefined as undefined | { reached: () => void; release: Promise<void> },
  /** Runs around each unlink: `before` may never return to simulate a stopped process, `after` may hold the caller. */
  unlink: undefined as undefined | { before?: (path: string) => Promise<void> | void; after?: (path: string) => Promise<void> | void },
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    link: async (from: string, to: string) => {
      const hold = gate.hold;
      if (hold && /[/\\]summaries[/\\]\d{12}\.json$/u.test(String(to))) {
        gate.hold = undefined;
        hold.reached();
        await hold.release;
      }
      return actual.link(from, to);
    },
    unlink: async (path: string) => {
      await gate.unlink?.before?.(String(path));
      const result = await actual.unlink(path);
      await gate.unlink?.after?.(String(path));
      return result;
    },
  };
});

const { createJudgmentJournalTurnOutbox, judgmentJournalTurnContentDigest } = await import('../src/judgment-journal-turn-outbox.js');

const roots: string[] = [];
afterEach(async () => { gate.hold = undefined; gate.unlink = undefined; await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const scope = { tenant_id: 'tenant', person_id: 'per_owner', project_code: 'project' };
const DEST = 'https://api.example.test/api/organization/judgment-journal/turns';
const body = (id: string) => ({ turn_ref: `turn-${id}`, resolution_id: `resolution-${id}`, episode: { id }, final: { id }, entrypoint: 'stop' });
const ackFor = (b: Record<string, unknown>) => ({ kind: 'ack' as const, ack: {
  http_status: 201 as const, status: 'saved' as const, resolution_id: String(b.resolution_id),
  content_digest: judgmentJournalTurnContentDigest(b), record_id: 'rec', acked_at: '2026-12-08T00:00:00.000Z' } });
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };

const DRAIN = { tenantId: 'tenant', personId: 'per_owner', destination: DEST };
const limits = { leaseMs: 1_000, reservedStaleMs: 5_000, maxAttempts: 1, maxLedgerEntries: 1, baseBackoffMs: 0 };

/** Matched sender A is paused with a 201 in hand; its lease lapses and B expires position 0. */
async function pausedMatchedSender() {
  const root = await mkdtemp(join(tmpdir(), 'journal-outbox-fold-'));
  roots.push(root);
  const time = { clock: Date.parse('2026-12-08T00:00:00.000Z') };
  const outbox = createJudgmentJournalTurnOutbox({ root, limits, now: () => time.clock });
  const b0 = body('0');
  await outbox.enqueue({ source: 'hook', scope, destination: DEST, body: b0 });
  const matched = deferred();
  const sending = deferred();
  const drainA = outbox.drain({ ...DRAIN, send: async () => { sending.resolve(); await matched.promise; return ackFor(b0); } });
  await sending.promise;
  time.clock += limits.leaseMs + 1;
  const b = await outbox.drain({ ...DRAIN, send: async () => { throw new Error('B must not send'); } });
  expect(b.outcomes.map(o => o.state)).toEqual(['expired']);
  time.clock += limits.reservedStaleMs + 1;
  const reopen = () => createJudgmentJournalTurnOutbox({ root, limits, now: () => time.clock });
  const prefix = async (o = outbox) => (await o.coverage())[0].local_ack_prefix;
  return { root, time, outbox, b0, matched, drainA, reopen, prefix };
}

describe('ACK publication vs. fold of an expired position', () => {
  it('A resuming after the compactor read the expiry: the ACK prefix never moves back, before or after restart', async () => {
    const { outbox, matched, drainA, reopen, prefix } = await pausedMatchedSender();
    const reached = deferred();
    const release = deferred();
    gate.hold = { reached: reached.resolve, release: release.promise };
    const enqueue1 = outbox.enqueue({ source: 'hook', scope, destination: DEST, body: body('1') });
    await reached.promise; // compactor has read `expired` and is about to publish its summary
    matched.resolve();
    const a = await drainA;
    const observed = await prefix();
    release.resolve();
    await enqueue1;
    const after = await prefix();
    const restarted = await prefix(reopen());
    expect(after).toBeGreaterThanOrEqual(observed);
    expect(restarted).toBeGreaterThanOrEqual(observed);
    // The compactor sealed first, so A must not claim an ACK that is not kept.
    expect(observed).toBe(-1);
    expect(a.acked).toBe(0);
    expect(a.outcomes.map(o => o.state)).toEqual(['expired']);
  });

  it('A resuming before the compactor seals: the ACK holds the seal, folds as acked and survives restart', async () => {
    const { outbox, matched, drainA, reopen, prefix } = await pausedMatchedSender();
    matched.resolve();
    const a = await drainA;
    expect(a.acked).toBe(1);
    expect(await prefix()).toBe(0);
    await outbox.enqueue({ source: 'hook', scope, destination: DEST, body: body('1') }); // compacts position 0
    const [stream] = await outbox.coverage();
    expect(stream.compacted_through).toBe(0);
    expect(stream.local_ack_prefix).toBe(0);
    expect(await prefix(reopen())).toBe(0);
  });

  it('ACK evidence left by a sender that stopped before its seal is not shown as acked, then sealed without a resend', async () => {
    const { root, outbox, b0, matched, drainA, reopen, prefix } = await pausedMatchedSender();
    // Simulate a crash between ACK evidence and seal: write the evidence only.
    const key = (await outbox.coverage())[0].stream_key;
    const { writeFile } = await import('node:fs/promises');
    const { judgmentJournalTurnPayloadDigest } = await import('../src/judgment-journal-turn-outbox.js');
    await writeFile(join(root, 'streams', key, 'positions', '000000000000.ack.json'), JSON.stringify({
      state: 'acked', last_result: 'saved', ack: ackFor(b0).ack, at: '2026-12-08T00:00:00.000Z',
      payload_digest: judgmentJournalTurnPayloadDigest(b0) }));
    expect(await prefix()).toBe(-1);
    const sends = vi.fn(async () => ackFor(b0));
    const resumed = await reopen().drain({ ...DRAIN, send: sends });
    expect(sends).not.toHaveBeenCalled();
    // The next drain finishes the seal; the ACK evidence wins over the unsealed expiry.
    expect(resumed.acked).toBe(1);
    expect(await prefix()).toBe(0);
    await outbox.compact(key);
    expect(await prefix()).toBe(0);
    matched.resolve();
    await drainA;
    expect(await prefix(reopen())).toBe(0);
  });

  it('A resuming after the fold finished: no phantom ACK is reported and no stray outcome file stays', async () => {
    const { root, outbox, matched, drainA, reopen, prefix } = await pausedMatchedSender();
    await outbox.enqueue({ source: 'hook', scope, destination: DEST, body: body('1') }); // folds position 0 as expired
    const [stream] = await outbox.coverage();
    expect(stream).toMatchObject({ compacted_through: 0, local_ack_prefix: -1 });
    matched.resolve();
    const a = await drainA;
    expect(a.acked).toBe(0);
    expect(a.outcomes).toEqual([expect.objectContaining({ position: 0, state: 'expired', result: 'compacted_before_ack' })]);
    const left = await readdir(join(root, 'streams', stream.stream_key, 'positions'));
    expect(left.filter(name => name.startsWith('000000000000.'))).toEqual([]);
    expect(await prefix(reopen())).toBe(-1);
  });

  it('recovering an interrupted fold keeps the seal while the entry is there, so a late sender gets no phantom ACK', async () => {
    const { time, outbox, matched, drainA, reopen, prefix } = await pausedMatchedSender();
    // C1 seals `expired`, publishes its summary, then stops for good before deleting the entry.
    const stopped = deferred();
    gate.unlink = { before: (path) => {
      if (!/000000000000\.json$/u.test(path)) return undefined;
      gate.unlink = undefined;
      stopped.resolve();
      return new Promise<void>(() => undefined);
    } };
    void outbox.enqueue({ source: 'hook', scope, destination: DEST, body: body('1') });
    await stopped.promise;
    const [interrupted] = await outbox.coverage();
    expect(interrupted).toMatchObject({ compacted_through: 0, local_ack_prefix: -1 });
    // C2 recovers. A resumes right after C2 removed the seal at position 0.
    const resumed = deferred();
    gate.unlink = { after: async (path) => {
      if (/000000000000\.seal\.json$/u.test(path)) {
        gate.unlink = undefined;
        matched.resolve();
        await drainA;
        resumed.resolve();
      }
    } };
    time.clock += limits.leaseMs + 1; // C1's enqueue lock lapses; C2 takes it over
    await outbox.compact(interrupted.stream_key);
    await resumed.promise;
    const a = await drainA;
    // What the sender reports must agree with the durable ledger, now and after a restart.
    expect(a.acked).toBe(0);
    expect(a.outcomes.map(o => o.state)).toEqual(['expired']);
    expect(await prefix()).toBe(-1);
    expect(await prefix(reopen())).toBe(-1);
  });
});
