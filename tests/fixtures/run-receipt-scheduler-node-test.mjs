import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  partitionReceiptQueue,
  receiptRetryAfterMs,
  scheduleReceiptDelivery
} from '../../src/run-receipt-scheduler.ts';

const policy = {
  failureThreshold: 3,
  baseCooldownMs: 300_000,
  maxCooldownMs: 1_800_000,
  budgetMs: 90_000,
  attemptMs: 10_000,
  limit: 45
};
const delivered = { kind: 'delivered' };
const retry = { kind: 'retry' };
const entry = (group, window) => ({ group, id: `${group}-${window}`, observedAtMs: window });
const receipts = (groups, windows) => Array.from({ length: groups }, (_, group) =>
  Array.from({ length: windows }, (_, window) => entry(`g${String(group).padStart(2, '0')}`, window))
).flat();

function fixture(entries, { initialState, post = () => delivered, save = () => {} } = {}) {
  let wall = Date.UTC(2026, 0, 1);
  let monotonic = 0;
  let state = initialState;
  let locked = false;
  const queue = new Map(entries.map(item => [item.id, item]));
  const attempts = [];
  const records = [];
  const elapsed = ms => { monotonic += ms; wall += ms; };
  const port = {
    async withExclusive(run) {
      if (locked) return 'busy';
      locked = true;
      try {
        return await run();
      } finally {
        locked = false;
      }
    },
    loadState: () => state,
    saveState: next => { state = JSON.parse(JSON.stringify(next)); save(elapsed); },
    list: () => queue.values(),
    async send(item, signal) {
      attempts.push(item);
      return post({ item, signal, elapsed, wall: () => wall, state: () => state });
    },
    record(item, outcome) {
      records.push(outcome);
      if (outcome.kind !== 'retry') queue.delete(item.id);
    }
  };
  return {
    attempts, records, queue, elapsed,
    jumpWall: ms => { wall += ms; },
    wall: () => wall,
    state: () => state,
    run: (options = {}) => scheduleReceiptDelivery(
      port, { ...policy, ...options }, { wall: () => wall, monotonic: () => monotonic }
    )
  };
}

test('120 queued receipts deliver 45, every group latest first', async () => {
  const f = fixture(receipts(15, 8));
  assert.deepEqual(await f.run(), { attempted: 45, stop: 'limit' });
  assert.deepEqual(f.attempts.map(item => item.observedAtMs), [
    ...Array(15).fill(7), ...Array(15).fill(6), ...Array(15).fill(5)
  ]);
  assert.equal(new Set(f.attempts.slice(0, 15).map(item => item.group)).size, 15);
  assert.equal(f.queue.size, 75);
});

test('partition preserves the original payload and retains 12 entries per group', () => {
  const input = receipts(15, 14);
  const { hot, archive } = partitionReceiptQueue(input, 12);
  assert.equal(hot.size, 15);
  for (const group of hot.values()) {
    assert.equal(group.length, 12);
    assert.equal(group.at(-1).observedAtMs, 2);
  }
  assert.equal(archive.length, 30);
  assert.ok(archive.every(item => input.includes(item) && item.observedAtMs < 2));
});

test('a large group archives every older entry in order without changing the input', () => {
  const input = receipts(1, 150_001);
  const original = input.slice();
  const { hot, archive } = partitionReceiptQueue(input, 1);
  assert.equal(hot.size, 1);
  assert.deepEqual(hot.get('g00'), [original[150_000]]);
  assert.equal(archive.length, 150_000);
  for (let index = 0; index < archive.length; index += 1) {
    assert.strictEqual(archive[index], original[149_999 - index]);
  }
  assert.deepEqual(input, original);
  assert.ok(input.every((item, index) => item.observedAtMs === index));
});

test('90-second monotonic budget rolls priority forward despite new arrivals and wall jump', async () => {
  const f = fixture(receipts(15, 8), {
    post({ elapsed }) {
      elapsed(10_000);
      return delivered;
    }
  });
  assert.deepEqual(await f.run(), { attempted: 9, stop: 'budget' });
  for (const item of receipts(15, 9).filter(item => item.observedAtMs === 8)) {
    f.queue.set(item.id, item);
  }
  f.jumpWall(-3_600_000);
  assert.deepEqual(await f.run(), { attempted: 9, stop: 'budget' });
  assert.equal(new Set(f.attempts.slice(0, 15).map(item => item.group)).size, 15);
});

test('three retry failures open the circuit and half-open failure doubles cooldown up to cap', async () => {
  let outcome = retry;
  const f = fixture(receipts(5, 1), { post: () => outcome });
  assert.deepEqual(await f.run(), { attempted: 3, stop: 'open' });
  assert.equal(f.queue.size, 5);
  for (const delay of [300_000, 600_000, 1_200_000, 1_800_000, 1_800_000]) {
    assert.equal(f.state().retryAtMs - f.wall(), delay);
    f.elapsed(delay - 1);
    assert.deepEqual(await f.run(), { attempted: 0, stop: 'open' });
    f.elapsed(1);
    assert.deepEqual(await f.run(), { attempted: 1, stop: 'open' });
  }
  f.elapsed(1_800_000);
  outcome = delivered;
  assert.deepEqual(await f.run(), { attempted: 5, stop: 'empty' });
  assert.equal(f.state().phase, 'closed');
});

test('Retry-After on the first attempt opens without clipping the server deadline', async () => {
  const f = fixture(receipts(15, 8), { post: () => ({ kind: 'retry', retryAfterMs: 3_600_000 }) });
  assert.deepEqual(await f.run(), { attempted: 1, stop: 'open' });
  assert.equal(f.state().retryAtMs - f.wall(), 3_600_000);
  f.jumpWall(-60_000);
  assert.deepEqual(await f.run(), { attempted: 0, stop: 'open' });
  assert.equal(receiptRetryAfterMs('3600', f.wall()), 3_600_000);
  assert.equal(receiptRetryAfterMs(new Date(f.wall() + 2_000).toUTCString(), f.wall()), 2_000);
  assert.equal(receiptRetryAfterMs('nonsense', f.wall()), undefined);
  assert.equal(receiptRetryAfterMs('-3', f.wall()), undefined);
});

test('corrupt state is diagnosed and admits one probe with a saved deadline', async () => {
  const f = fixture(receipts(15, 8), {
    initialState: { phase: 'open', retryAtMs: 'bad' },
    post({ state }) {
      assert.equal(state().phase, 'open');
      return retry;
    }
  });
  assert.deepEqual(await f.run(), { attempted: 1, stop: 'open', recovered: 'corrupt-state' });
  assert.deepEqual(await f.run(), { attempted: 0, stop: 'open' });
  assert.equal(f.queue.size, 120);
});

test('transport throws count as retryable failures and preserve every receipt', async () => {
  const f = fixture(receipts(5, 1), { post() { throw new Error('connection lost'); } });
  assert.deepEqual(await f.run(), { attempted: 3, stop: 'open' });
  assert.deepEqual(f.records, [retry, retry, retry]);
  assert.equal(f.queue.size, 5);
});

test('policy changes clamp the next cooldown while preserving the saved deadline', async () => {
  const now = Date.UTC(2026, 0, 1);
  const f = fixture(receipts(5, 1), {
    initialState: { phase: 'open', cooldownMs: 1_800_000, retryAtMs: now + 3_600_000, cursor: null },
    post: () => retry
  });
  assert.deepEqual(await f.run({ maxCooldownMs: 900_000 }), { attempted: 0, stop: 'open' });
  f.elapsed(3_600_000);
  assert.deepEqual(await f.run({ maxCooldownMs: 900_000 }), { attempted: 1, stop: 'open' });
  assert.equal(f.state().retryAtMs - f.wall(), 900_000);
});

test('invalid retry delays are ignored and never persisted', async () => {
  const delays = [NaN, -500, Infinity];
  const f = fixture(receipts(5, 1), { post: () => ({ kind: 'retry', retryAfterMs: delays.shift() }) });
  assert.deepEqual(await f.run(), { attempted: 3, stop: 'open' });
  assert.equal(f.state().retryAtMs - f.wall(), 300_000);
  assert.deepEqual(f.records, [retry, retry, retry]);
});

test('asctime HTTP dates are interpreted as UTC with a non-UTC local timezone', () => {
  const priorTz = process.env.TZ;
  process.env.TZ = 'Asia/Tokyo';
  try {
    assert.equal(receiptRetryAfterMs('Sun Nov  6 08:49:37 1994', Date.UTC(1994, 10, 6, 8)), 2_977_000);
  } finally {
    if (priorTz === undefined) delete process.env.TZ;
    else process.env.TZ = priorTz;
  }
});

test('budget expiry during the probe reservation restores the previous cooldown', async () => {
  const previous = { phase: 'open', cooldownMs: 300_000, retryAtMs: Date.UTC(2026, 0, 1), cursor: null };
  const f = fixture(receipts(1, 1), { initialState: previous, save: elapsed => elapsed(100) });
  assert.deepEqual(await f.run({ budgetMs: 100 }), { attempted: 0, stop: 'budget' });
  assert.deepEqual(f.state(), previous);
  assert.deepEqual(f.attempts, []);
});

test('short Retry-After stops this run at its exact delay, then a failed probe backs off', async () => {
  const replies = [{ kind: 'retry', retryAfterMs: 5_000 }, { kind: 'retry', retryAfterMs: 1_000 }];
  const f = fixture(receipts(5, 1), { post: () => replies.shift() });
  assert.deepEqual(await f.run(), { attempted: 1, stop: 'open' });
  assert.equal(f.state().retryAtMs - f.wall(), 5_000);
  f.elapsed(4_999);
  assert.deepEqual(await f.run(), { attempted: 0, stop: 'open' });
  f.elapsed(1);
  assert.deepEqual(await f.run(), { attempted: 1, stop: 'open' });
  assert.equal(f.state().retryAtMs - f.wall(), 600_000);
});

test('threshold uses the later of the exponential and server deadlines', async () => {
  const replies = [retry, retry, { kind: 'retry', retryAfterMs: 1_000 }];
  const f = fixture(receipts(5, 1), { post: () => replies.shift() });
  assert.deepEqual(await f.run(), { attempted: 3, stop: 'open' });
  assert.equal(f.state().retryAtMs - f.wall(), 300_000);
});

test('permanent resets failures, and fatal stops with the unsent queue untouched', async () => {
  const replies = [retry, retry, { kind: 'permanent' }, retry, { kind: 'fatal', code: 'credential_rejected' }];
  const f = fixture(receipts(6, 1), { post: () => replies.shift() });
  assert.deepEqual(await f.run(), { attempted: 5, stop: 'fatal', fatalCode: 'credential_rejected' });
  assert.equal(f.state().failures, 1);
  assert.equal(f.records.length, 4);
  assert.equal(f.queue.size, 5);
});

test('exclusive owner prevents parallel sends and transport receives an abort signal', async () => {
  let started;
  const sending = new Promise(resolve => { started = resolve; });
  const f = fixture(receipts(1, 1), {
    post({ signal }) {
      started();
      return new Promise(resolve => signal.addEventListener('abort', () => resolve(retry), { once: true }));
    }
  });
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const run = f.run({ attemptMs: 20 });
    await sending;
    assert.equal(await f.run(), 'busy');
    assert.deepEqual(await run, { attempted: 1, stop: 'empty' });
    assert.equal(f.queue.size, 1);
    assert.equal(f.state().failures, 1);
  } finally {
    clearTimeout(keepAlive);
  }
});

const killFixture = `
  import fs from 'node:fs';
  import path from 'node:path';
  const [dir, mode, moduleUrl, policyJson] = process.argv.slice(1);
  const { scheduleReceiptDelivery } = await import(moduleUrl);
  const state = path.join(dir, 'state.json');
  const ack = path.join(dir, 'receipt-id');
  const file = path.join(dir, 'pending.json');
  if (mode === 'crash') {
    fs.writeFileSync(file, '{}');
    fs.writeFileSync(state, '{');
  }
  const result = await scheduleReceiptDelivery({
    // flock already owns the lease for this process.
    withExclusive: run => run(),
    loadState() {
      const raw = fs.readFileSync(state, 'utf8');
      try { return JSON.parse(raw); } catch { return null; }
    },
    saveState(next) {
      fs.writeFileSync(state + '.tmp', JSON.stringify(next));
      fs.renameSync(state + '.tmp', state);
    },
    list: () => fs.existsSync(file) ? [{ id: 'receipt-id', group: 'g', observedAtMs: 0 }] : [],
    async send(entry) {
      try {
        fs.writeFileSync(ack, entry.id, { flag: 'wx' });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        console.log('duplicate');
      }
      if (mode === 'crash') {
        console.log('accepted');
        await new Promise(() => setInterval(() => {}, 1000));
      }
      return { kind: 'delivered' };
    },
    record: () => fs.unlinkSync(file)
  }, JSON.parse(policyJson), { wall: () => mode === 'after' ? 301000 : 1000, monotonic: () => 0 });
  console.log(JSON.stringify(result));
`;

test('SIGKILL releases the file lease, preserves cooldown and replays the accepted ID', {
  skip: spawnSync('flock', ['--version']).status !== 0,
  timeout: 8_000
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'receipt-sender-test-'));
  const moduleUrl = new URL('../../src/run-receipt-scheduler.ts', import.meta.url).href;
  const args = mode => [
    '-n', '-F', join(dir, 'sender.lock'), process.execPath, ...process.execArgv,
    '--input-type=module', '-e', killFixture, dir, mode, moduleUrl, JSON.stringify(policy)
  ];
  const child = spawn('flock', args('crash'), { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(child, 'exit');
  try {
    const [accepted] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(3000) });
    assert.match(String(accepted), /accepted/);
    const occupied = spawnSync('flock', args('before'), { timeout: 2_000 });
    assert.equal(occupied.status, 1);
    child.kill('SIGKILL');
    assert.deepEqual(await exited, [null, 'SIGKILL']);

    const before = spawnSync('flock', args('before'), { encoding: 'utf8', timeout: 2_000 });
    assert.equal(before.status, 0, before.stderr);
    assert.deepEqual(JSON.parse(before.stdout), { attempted: 0, stop: 'open' });
    assert.equal(readFileSync(join(dir, 'pending.json'), 'utf8'), '{}');

    const after = spawnSync('flock', args('after'), { encoding: 'utf8', timeout: 2_000 });
    assert.equal(after.status, 0, after.stderr);
    const [duplicate, summary] = after.stdout.trim().split('\n');
    assert.equal(duplicate, 'duplicate');
    assert.deepEqual(JSON.parse(summary), { attempted: 1, stop: 'empty' });
    assert.equal(readFileSync(join(dir, 'receipt-id'), 'utf8'), 'receipt-id');
    assert.throws(() => readFileSync(join(dir, 'pending.json')), { code: 'ENOENT' });
  } finally {
    child.kill('SIGKILL');
    await exited;
    rmSync(dir, { recursive: true, force: true });
  }
});
