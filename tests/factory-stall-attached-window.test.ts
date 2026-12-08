import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attachFactoryStallOutcome, executeFactoryStallJudgmentDAG, FACTORY_STALL_ATTACHED_INITIAL_SEC,
  FactoryStallOutcomeConflictError, FactoryStallSealError, reportFactoryStallAttachedFailures, reportFactoryStallOutcomes,
  sealFactoryStallAttachedWindow,
  saveJudgmentDAGRunArtifact, type JudgmentDAGRunArtifactId,
} from '../src/judgment-dag.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const suitePath = fileURLToPath(new URL('../contracts/judgment-dag/criteria/factory-stall-v1.json', import.meta.url));
const suite = createRequire(import.meta.url)(suitePath) as unknown;
const observed = 1796749544;
const NOW = 1796760000;
const DAY = 24 * 3600;

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'attached-window-')); });
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

const metrics = (failed: boolean) => [
  { metric_id: 'stall_resolved_within_2h', scope: 'run', value: !failed },
  { metric_id: 'false_escalation', scope: 'run', value: false },
  { metric_id: 'owner_intervention_required', scope: 'run', value: false },
  { metric_id: 'time_to_unblock_minutes', scope: 'run', value: failed ? 180 : 30 },
];

/** A saved run whose observation time is fixed; only the binding time varies. */
async function savedRun(offset: number): Promise<JudgmentDAGRunArtifactId> {
  const when = observed + offset;
  const record = await executeFactoryStallJudgmentDAG({
    schema_version: 'factory.stall.raw_snapshot.v1', observed_at: new Date(when * 1000).toISOString(),
    observed_at_epoch: when, previous_run_artifact_id: null, previous_run_summary: null,
    factory_metrics: { running_now: 0, stop_fill_active: true, planned_maintenance: false },
    entities: [], source_errors: [],
  });
  return (await saveJudgmentDAGRunArtifact({ root, record })).artifact_id;
}

/** Publish an outcome binding while the host clock reads `at`. */
async function attachAt(at: number, id: JudgmentDAGRunArtifactId, failed = true) {
  const spy = vi.spyOn(Date, 'now').mockReturnValue(at * 1000);
  try {
    return await attachFactoryStallOutcome(root, id, { metrics: metrics(failed) });
  } finally {
    spy.mockRestore();
  }
}

const bindingPath = (id: string) => join(root, 'outcomes-by-run', `${id.slice(7)}.json`);
const report = (since: string, now = NOW, until?: string) =>
  reportFactoryStallAttachedFailures(root, root, suite, since, { now, until });
const ids = (result: { failures: Array<{ artifact_id: string }> }) => result.failures.map(row => row.artifact_id);

/** Rewrite a binding as the pre-attached_at format: a copy of its content file. */
async function makeLegacy(id: string) {
  const binding = JSON.parse(await readFile(bindingPath(id), 'utf8'));
  await unlink(bindingPath(id));
  await copyFile(join(root, 'outcomes', `${binding.attachment_id.slice(7)}.json`), bindingPath(id));
}

describe('attached_at on outcome bindings', () => {
  it('stores the host time once and keeps the content address and idempotency', async () => {
    const id = await savedRun(0);
    const created = await attachAt(NOW - 600, id);
    expect(created).toMatchObject({ status: 'created', attached_at: NOW - 600 });
    const bytes = await readFile(bindingPath(id));
    const retried = await attachAt(NOW - 60, id);
    expect(retried).toEqual({ ...created, status: 'existing' });
    expect(await readFile(bindingPath(id))).toEqual(bytes);
    const content = JSON.parse(await readFile(join(root, 'outcomes', `${created.attachment_id!.slice(7)}.json`), 'utf8'));
    expect(content).not.toHaveProperty('attached_at');
    expect(content.attachment_id).toBe(created.attachment_id);
    expect((await stat(bindingPath(id))).mode & 0o777).toBe(0o600);
    await expect(attachFactoryStallOutcome(root, id, { metrics: metrics(false) }))
      .rejects.toBeInstanceOf(FactoryStallOutcomeConflictError);
    expect(await readFile(bindingPath(id))).toEqual(bytes);
  });

  it('republishes with a fresh time after a stop between the content file and the binding', async () => {
    const id = await savedRun(0);
    await attachAt(NOW - 9000, id);
    await unlink(bindingPath(id));
    const resumed = await attachAt(NOW - 300, id);
    expect(resumed).toMatchObject({ status: 'created', attached_at: NOW - 300 });
    expect(ids(await report(String(NOW - 1000)))).toEqual([id]);
  });

  it('restamps when the clock moves during publication and fails without a binding if it keeps moving', async () => {
    const id = await savedRun(0);
    // Lock deadline, stamp, late check, restamp, check.
    const ticks = [NOW - 500, NOW - 500, NOW - 465, NOW - 400, NOW - 399];
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => (ticks.length > 1 ? ticks.shift()! : ticks[0]) * 1000);
    expect(await attachFactoryStallOutcome(root, id, { metrics: metrics(true) })).toMatchObject({ attached_at: NOW - 400 });
    spy.mockRestore();

    const other = await savedRun(60);
    let clock = NOW;
    vi.spyOn(Date, 'now').mockImplementation(() => { clock -= 5; return clock * 1000; });
    await expect(attachFactoryStallOutcome(root, other, { metrics: metrics(true) })).rejects.toThrow(/clock moved/);
    await expect(stat(bindingPath(other))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reads legacy bindings without attached_at', async () => {
    const id = await savedRun(0);
    await attachAt(NOW - 600, id);
    await makeLegacy(id);
    const again = await attachFactoryStallOutcome(root, id, { metrics: metrics(true) });
    expect(again.status).toBe('existing');
    expect(again).not.toHaveProperty('attached_at');
    const legacyReport = await reportFactoryStallOutcomes(root, root, suite);
    expect(legacyReport.failures.map(row => row.artifact_id)).toEqual([id]);
  });
});

describe('judgment:dag:eval --attached-since window', () => {
  it('returns the initial seven days and every legacy failure, then only their count', async () => {
    const recent = await savedRun(0);
    const old = await savedRun(60);
    const legacy = await savedRun(120);
    const success = await savedRun(180);
    await attachAt(NOW - 3600, recent);
    await attachAt(NOW - 120 - FACTORY_STALL_ATTACHED_INITIAL_SEC, old);
    await attachAt(NOW - 5 * DAY, legacy);
    await makeLegacy(legacy);
    await attachAt(NOW - 1800, success, false);

    const initial = await report('initial');
    expect(initial).toMatchObject({
      schema_version: 'factory-stall-dag.attached-failures.v1', gate_verdict: 'REPORT_ONLY',
      watermark: null, until: NOW - 120, next_watermark: NOW - 120, untimed_failure_count: 1, failure_count: 2,
    });
    expect(initial.failures).toEqual([
      expect.objectContaining({ artifact_id: recent, attached_at: NOW - 3600, legacy_untimed: false }),
      expect.objectContaining({ artifact_id: legacy, attached_at: null, legacy_untimed: true }),
    ]);
    const later = await report(String(initial.next_watermark), NOW + 600);
    expect(later).toMatchObject({ watermark: NOW - 120, untimed_failure_count: 1, failures: [] });
  });

  it('uses (watermark, until] and orders equal times by artifact ID', async () => {
    const atWatermark = await savedRun(0);
    const tied = [await savedRun(60), await savedRun(120)];
    const atUntil = await savedRun(180);
    const settling = await savedRun(240);
    const watermark = NOW - 1000;
    await attachAt(watermark, atWatermark);
    for (const id of tied) await attachAt(watermark + 10, id);
    await attachAt(NOW - 120, atUntil);
    await attachAt(NOW - 119, settling);

    const first = await report(String(watermark));
    expect(ids(first)).toEqual([...[...tied].sort(), atUntil]);
    expect(first.failures.map(row => row.attached_at)).toEqual([watermark + 10, watermark + 10, NOW - 120]);
    // A rerun after a failed /correct reads the same window again.
    expect(await report(String(watermark))).toEqual(first);
    // The binding stamped inside the settle margin arrives in the next window.
    expect(ids(await report(String(first.next_watermark), NOW + 300))).toEqual([settling]);
  });

  it('replays an unfinished window with a fixed until and keeps later bindings out', async () => {
    const inside = await savedRun(0);
    const later = await savedRun(60);
    const legacy = await savedRun(120);
    await attachAt(NOW - 600, inside);
    await attachAt(NOW - 5 * DAY, legacy);
    await makeLegacy(legacy);
    const first = await report('initial');
    expect(ids(first)).toEqual([inside, legacy]);
    // /correct did not finish. A later binding lands after the window closed.
    await attachAt(NOW + 100, later);
    const replay = await report('initial', NOW + 3600, String(first.until));
    expect(replay).toEqual(first);
    expect(replay.window.after_exclusive).toBe(first.until - FACTORY_STALL_ATTACHED_INITIAL_SEC);
    const watermark = String(NOW - 7200);
    const fixed = await report(watermark, NOW + 3600, String(NOW - 120));
    expect(fixed).toMatchObject({ watermark: NOW - 7200, until: NOW - 120, next_watermark: NOW - 120 });
    expect(ids(fixed)).toEqual([inside]);
    expect(ids(await report(String(fixed.next_watermark), NOW + 3600))).toEqual([later]);
    await expect(report(watermark, NOW, String(NOW - 119))).rejects.toThrow(/settle margin/);
    await expect(report(watermark, NOW, String(NOW + 10))).rejects.toThrow(/settle margin/);
    await expect(report(watermark, NOW, String(NOW - 7200))).rejects.toThrow(/after the watermark/);
    for (const bad of ['1.5', '-1', 'x', '']) await expect(report(watermark, NOW, bad)).rejects.toThrow(/--attached-until/);
  });

  it('refuses an empty window, a backward clock and invalid watermarks', async () => {
    const id = await savedRun(0);
    await attachAt(NOW - 300, id);
    await expect(report(String(NOW - 120))).rejects.toThrow(/until must be after the watermark/);
    await expect(report(String(NOW), NOW - 60)).rejects.toThrow(/until must be after the watermark/);
    await expect(report('initial', NOW - 400)).rejects.toThrow(/newer than the query time/);
    // A successful binding proves the clock as well: it is not skipped before the check.
    await attachAt(NOW + 60, await savedRun(60), false);
    await expect(report('initial', NOW)).rejects.toThrow(/newer than the query time/);
    for (const bad of ['-1', '1.5', 'abc', '', '01']) {
      await expect(report(bad)).rejects.toThrow(/--attached-since/);
    }
    await expect(reportFactoryStallAttachedFailures(root, id, suite, 'initial', { now: NOW })).rejects.toThrow(/artifact root/);
  });

  it('keeps --since and candidate options apart through the CLI', async () => {
    const id = await savedRun(0);
    await attachFactoryStallOutcome(root, id, { metrics: metrics(true) });
    const base = ['--artifact-root', root, '--baseline-artifacts', root, '--criterion-suite', suitePath];
    const invoke = (extra: string[]) => spawnSync(process.execPath, [cli, 'judgment:dag:eval', ...base, ...extra],
      { encoding: 'utf8', timeout: 10000 });
    const initial = invoke(['--attached-since', 'initial']);
    expect(initial.status, initial.stderr).toBe(0);
    const body = JSON.parse(initial.stdout);
    expect(body).toMatchObject({ watermark: null, untimed_failure_count: 0, failure_count: 0 });
    expect(body.until).toBe(body.next_watermark);
    const nowSec = Math.floor(Date.now() / 1000);
    expect(Math.abs(body.until - (nowSec - 120))).toBeLessThanOrEqual(5);
    for (const extra of [
      ['--attached-since', 'initial', '--since', '2026-12-01T00:00:00Z'],
      ['--attached-since', 'initial', '--candidate-dag', suitePath],
      ['--attached-since', 'initial', '--candidate-outcomes', suitePath],
      ['--attached-since', '-1'],
      ['--attached-since', String(nowSec)],
      ['--attached-until', String(nowSec - 600)],
      ['--attached-since', 'initial', '--attached-until', String(nowSec + 60)],
      ['--attached-since', 'initial', '--attached-until', '1.5'],
    ]) {
      const rejected = invoke(extra);
      expect(rejected.status, extra.join(' ')).toBe(2);
      expect(rejected.stdout).toBe('');
    }
    const fixedUntil = invoke(['--attached-since', 'initial', '--attached-until', String(nowSec - 600)]);
    expect(fixedUntil.status, fixedUntil.stderr).toBe(0);
    expect(JSON.parse(fixedUntil.stdout)).toMatchObject({ until: nowSec - 600, next_watermark: nowSec - 600 });
    const observedWindow = invoke(['--since', '2026-12-01T00:00:00Z']);
    expect(observedWindow.status, observedWindow.stderr).toBe(0);
    expect(JSON.parse(observedWindow.stdout)).toMatchObject({ gate_verdict: 'REPORT_ONLY', since: '2026-12-01T00:00:00Z' });
    expect(JSON.parse(observedWindow.stdout)).not.toHaveProperty('watermark');
    expect((await readdir(join(root, 'outcomes-by-run'))).length).toBe(1);
    await writeFile(join(root, 'unrelated'), '');
  });
});

describe('sealing a /correct window under the publication lock', () => {
  const sealPath = () => join(root, 'correct-seal', 'sealed_until');
  const seal = (since: string, handled: unknown, until?: string, now = NOW) =>
    sealFactoryStallAttachedWindow(root, root, suite, since, handled, { until, now: () => now });
  const sealedValue = async () => readFile(sealPath(), 'utf8').catch(() => null);

  it('seals only when every failure is handled, and later publications must be newer', async () => {
    const a = await savedRun(0);
    const b = await savedRun(60);
    await attachAt(NOW - 600, a);
    const window = await report('initial');
    await expect(seal('initial', [], String(window.until))).rejects.toThrow(/not handled/);
    expect(await sealedValue()).toBeNull();
    const sealed = await seal('initial', [a], String(window.until));
    expect(sealed).toMatchObject({ sealed_until: NOW - 120, until: NOW - 120, previous_sealed_until: null });
    expect(await readFile(sealPath(), 'utf8')).toBe(`${NOW - 120}\n`);
    expect((await stat(sealPath())).mode & 0o777).toBe(0o600);

    // A clock that reads at or below the bound (rollback, or a writer resuming late) cannot publish.
    for (const at of [NOW - 120, NOW - 300]) {
      await expect(attachAt(at, b)).rejects.toMatchObject({ code: 'sealed' });
      await expect(stat(bindingPath(b))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(await attachAt(NOW - 119, b)).toMatchObject({ status: 'created', attached_at: NOW - 119 });
    // Re-reading or re-sealing the sealed window does not change it, and the bound never moves down.
    expect(await report('initial', NOW, String(window.until))).toEqual(window);
    expect(await seal('initial', [a], String(window.until))).toMatchObject({ sealed_until: NOW - 120 });
    expect(await seal('initial', [], String(NOW - 4000), NOW)).toMatchObject({ sealed_until: NOW - 120, until: NOW - 4000 });
    expect(await sealedValue()).toBe(`${NOW - 120}\n`);
  });

  it('refuses a seal when a binding published after the first read lands in the window', async () => {
    const a = await savedRun(0);
    const late = await savedRun(60);
    await attachAt(NOW - 600, a);
    const window = await report('initial');
    // A publisher that held its time while /correct ran: its binding belongs to the window.
    await attachAt(NOW - 200, late);
    await expect(seal('initial', [a], String(window.until), NOW + 900)).rejects.toThrow(late.slice(7));
    expect(await sealedValue()).toBeNull();
    expect(await seal('initial', [a, late], String(window.until), NOW + 900)).toMatchObject({ sealed_until: window.until });
  });

  it('keeps the bound on invalid input, rollback and damaged state', async () => {
    const a = await savedRun(0);
    await attachAt(NOW - 600, a);
    await seal('initial', [a], String(NOW - 120));
    for (const bad of [{}, [a, a], ['sha256:xyz'], 'x']) {
      await expect(seal(String(NOW - 120), bad, undefined, NOW + 600)).rejects.toThrow(/--seal-handled-artifacts-json/);
    }
    await expect(seal(String(NOW - 120), [], undefined, NOW - 60)).rejects.toThrow(/after the watermark/);
    expect(await sealedValue()).toBe(`${NOW - 120}\n`);
    // An interrupted replace leaves only a temporary file; the bound is either old or new.
    await writeFile(join(root, 'correct-seal', '.left.sealed.tmp'), '1\n', { mode: 0o600 });
    expect(await seal(String(NOW - 120), [], undefined, NOW + 600)).toMatchObject({ sealed_until: NOW + 480 });
    await writeFile(sealPath(), '12 ', { mode: 0o600 });
    await expect(seal(String(NOW + 480), [], undefined, NOW + 900)).rejects.toThrow(/single epoch-second/);
    await unlink(sealPath());
    await symlink(join(root, 'outside'), sealPath());
    await expect(attachAt(NOW + 2000, await savedRun(60))).rejects.toThrow(/regular file/);
  });

  it('serializes publishers and committers and recovers a lock left by an exited process', async () => {
    const dir = join(root, 'correct-seal');
    const a = await savedRun(0);
    await attachAt(NOW - 600, a);
    const exited = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    const deadPid = Number(exited.stdout);
    const holder = (pid: number) => JSON.stringify({ pid, host: hostname(), token: randomUUID() });
    const newest = async () => Math.max(0, ...(await readdir(dir)).filter(name => /^lock\.\d+$/.test(name)).map(name => Number(name.slice(5))));
    // A holder that exited inside its generation: the next generation follows it.
    const dead = await newest() + 1;
    await writeFile(join(dir, `lock.${dead}`), holder(deadPid), { mode: 0o600 });
    expect(await seal('initial', [a], String(NOW - 120))).toMatchObject({ sealed_until: NOW - 120 });
    expect(await newest()).toBe(dead + 1);
    expect((await readdir(dir)).filter(name => /^(lock|released)\./.test(name)).sort()).toEqual([`lock.${dead + 1}`, `released.${dead + 1}`]);

    const runs = await Promise.all([savedRun(60), savedRun(120), savedRun(180)]);
    const results = await Promise.allSettled([
      ...runs.map(id => attachFactoryStallOutcome(root, id, { metrics: metrics(true) })),
      sealFactoryStallAttachedWindow(root, root, suite, String(NOW - 120), [a]),
    ]);
    const sealResult = results[3];
    const bindings = await Promise.all(runs.map(async id => JSON.parse(await readFile(bindingPath(id), 'utf8')).attached_at as number));
    expect(results.slice(0, 3).every(result => result.status === 'fulfilled')).toBe(true);
    if (sealResult.status === 'fulfilled') {
      expect(bindings.every(at => at > sealResult.value.sealed_until)).toBe(true);
    } else {
      expect(String(sealResult.reason)).toMatch(/not handled/);
    }

    // A live holder blocks; a damaged newest record is refused rather than taken over.
    const live = await newest() + 1;
    await writeFile(join(dir, `lock.${live}`), holder(process.pid), { mode: 0o600 });
    await expect(attachFactoryStallOutcome(root, await savedRun(240), { metrics: metrics(true) }))
      .rejects.toBeInstanceOf(FactoryStallSealError);
    await writeFile(join(dir, `released.${live}`), '', { mode: 0o600 });
    await writeFile(join(dir, `lock.${live + 1}`), '', { mode: 0o600 });
    await expect(attachFactoryStallOutcome(root, await savedRun(300), { metrics: metrics(true) })).rejects.toThrow(/not a lock record/);
    await unlink(join(dir, `lock.${live + 1}`));
  }, 20000);

  it('never lets two committers hold the lock when both recover the same exited holder', async () => {
    const a = await savedRun(0);
    await attachAt(Math.floor(Date.now() / 1000) - 600, a);
    const dir = join(root, 'correct-seal');
    // No bound yet, so a lower bound written after a higher one would show.
    const exited = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    const generations = (await readdir(dir)).filter(name => /^lock\.\d+$/.test(name)).map(name => Number(name.slice(5)));
    const dead = Math.max(0, ...generations) + 1;
    await writeFile(join(dir, `lock.${dead}`), JSON.stringify({ pid: Number(exited.stdout), host: hostname(), token: randomUUID() }), { mode: 0o600 });
    // Each child pauses after deciding the exited holder may be followed and before taking the
    // next generation; both are released together, so both race for the same name.
    const preload = (marker: string) => `
      import fs from 'node:fs/promises';
      import { syncBuiltinESMExports } from 'node:module';
      const link = fs.link;
      fs.link = async (from, to) => {
        if (String(to).endsWith('/correct-seal/lock.${dead + 1}')) {
          await fs.writeFile(${JSON.stringify(marker)}, '');
          while (!(await fs.stat(${JSON.stringify(join(root, 'go'))}).catch(() => null))) await new Promise(r => setTimeout(r, 10));
        }
        return link(from, to);
      };
      // If both ever held the lock, the lower bound would be written last: "one" writes only after
      // "two" has exited, and "two" waits briefly for "one" to reach its write.
      const rename = fs.rename;
      const exists = name => fs.stat(${JSON.stringify(root)} + '/' + name).then(() => true, () => false);
      fs.rename = async (from, to) => {
        if (String(to).endsWith('/correct-seal/sealed_until')) {
          if (${JSON.stringify(marker)}.endsWith('/one')) {
            await fs.writeFile(${JSON.stringify(root)} + '/one-at-write', '');
            while (!(await exists('two-done'))) await new Promise(r => setTimeout(r, 10));
          } else {
            for (let i = 0; i < 300 && !(await exists('one-at-write')); i++) await new Promise(r => setTimeout(r, 10));
          }
        }
        return rename(from, to);
      };
      syncBuiltinESMExports();
    `;
    const handled = join(root, '..', `${root.split('/').pop()}-race.json`);
    await writeFile(handled, JSON.stringify([a]));
    const nowSec = Math.floor(Date.now() / 1000);
    const start = (name: string, until: number) => new Promise<{ code: number | null; stdout: string; stderr: string }>(done => {
      const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload(join(root, name))),
        cli, 'judgment:dag:eval', '--artifact-root', root, '--baseline-artifacts', root, '--criterion-suite', suitePath,
        '--attached-since', 'initial', '--attached-until', String(until), '--seal-handled-artifacts-json', handled], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', data => { stdout += data; });
      child.stderr.on('data', data => { stderr += data; });
      child.on('close', code => done({ code, stdout, stderr }));
    });
    const waitFor = async (name: string) => {
      for (let i = 0; i < 3000; i++) {
        if (await stat(join(root, name)).catch(() => null)) return;
        await new Promise(r => setTimeout(r, 10));
      }
      throw new Error(`checkpoint ${name} not reached`);
    };
    const earlier = start('one', nowSec - 300);
    const later = start('two', nowSec - 180);
    await Promise.all([waitFor('one'), waitFor('two')]);
    await writeFile(join(root, 'go'), '');
    const second = await later;
    await writeFile(join(root, 'two-done'), '');
    const outcomes = [await earlier, second];
    await rm(handled, { force: true });
    // On a loaded host the second may give up waiting (busy, exit 3); it must never run alongside.
    for (const outcome of outcomes) expect([0, 3], outcome.stderr).toContain(outcome.code);
    for (const outcome of outcomes) if (outcome.code === 3) expect(outcome.stderr).toMatch(/^busy: /);
    const sealed = outcomes.filter(outcome => outcome.code === 0).map(outcome => JSON.parse(outcome.stdout).until as number);
    expect(sealed.length).toBeGreaterThan(0);
    // Serialized: the higher bound stays whichever order they ran in.
    expect(await readFile(join(dir, 'sealed_until'), 'utf8')).toBe(`${Math.max(...sealed)}\n`);
  }, 30000);

  it('recovers from a holder killed before or right after publishing its lock record', async () => {
    const a = await savedRun(0);
    const nowSec = Math.floor(Date.now() / 1000);
    await attachAt(nowSec - 600, a);
    const handled = join(root, '..', `${root.split('/').pop()}-killed.json`);
    await writeFile(handled, JSON.stringify([a]));
    const sealArgs = ['judgment:dag:eval', '--artifact-root', root, '--baseline-artifacts', root, '--criterion-suite', suitePath,
      '--attached-since', 'initial', '--seal-handled-artifacts-json', handled];
    const killedAt = (hook: 'open' | 'link') => spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(`
      import fs from 'node:fs/promises';
      import { syncBuiltinESMExports } from 'node:module';
      const open = fs.open;
      const link = fs.link;
      fs.open = async (path, flags, ...rest) => {
        const handle = await open(path, flags, ...rest);
        if (${hook === 'open'} && flags === 'wx' && String(path).endsWith('.lock.tmp')) process.kill(process.pid, 'SIGKILL');
        return handle;
      };
      fs.link = async (from, to) => {
        await link(from, to);
        if (${hook === 'link'} && String(to).includes('/correct-seal/lock.')) process.kill(process.pid, 'SIGKILL');
      };
      syncBuiltinESMExports();
    `), cli, ...sealArgs], { encoding: 'utf8', timeout: 15000 });
    for (const hook of ['open', 'link'] as const) {
      const killed = killedAt(hook);
      expect(killed.signal, `${killed.status} ${killed.stderr} ${killed.error}`).toBe('SIGKILL');
      const retry = spawnSync(process.execPath, [cli, ...sealArgs], { encoding: 'utf8', timeout: 15000 });
      expect(retry.status, retry.stderr).toBe(0);
      const attach = spawnSync(process.execPath, [cli, 'judgment:dag:attach-outcome', '--artifact-id', await savedRun(hook === 'open' ? 60 : 120),
        '--artifact-root', root, '--outcome-json', 'stdin'], { encoding: 'utf8', input: JSON.stringify(metrics(true)), timeout: 15000 });
      expect(attach.status, attach.stderr).toBe(0);
    }
    // Temporaries left by the killed writers are collected once their process is gone.
    expect((await readdir(join(root, 'correct-seal'))).filter(name => name.endsWith('.lock.tmp'))).toEqual([]);
    await rm(handled, { force: true });
  }, 30000);

  it('leaves ordinary reports outside the lock and the bound, and maps CLI exit codes', async () => {
    const a = await savedRun(0);
    await attachAt(Math.floor(Date.now() / 1000) - 600, a);
    await reportFactoryStallOutcomes(root, root, suite);
    await reportFactoryStallAttachedFailures(root, root, suite, 'initial');
    expect((await readdir(join(root, 'correct-seal'))).filter(name => !name.startsWith('.') && !/^(lock|released)\.\d+$/.test(name))).toEqual([]);

    const handled = join(root, '..', `${root.split('/').pop()}-handled.json`);
    const nowSec = Math.floor(Date.now() / 1000);
    const run = (ids: unknown, extra: string[] = []) =>
      writeFile(handled, JSON.stringify(ids)).then(() => spawnSync(process.execPath, [cli, 'judgment:dag:eval',
        '--artifact-root', root, '--baseline-artifacts', root, '--criterion-suite', suitePath,
        '--attached-since', 'initial', '--seal-handled-artifacts-json', handled, ...extra], { encoding: 'utf8', timeout: 15000 }));
    const until = String(nowSec - 120);
    expect((await run([], ['--attached-until', until])).status).toBe(2);
    const ok = await run([a], ['--attached-until', until]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(JSON.parse(ok.stdout)).toMatchObject({ sealed_until: Number(until), until: Number(until) });
    expect((await run([a], ['--since', '2026-12-01T00:00:00Z'])).status).toBe(2);
    await writeFile(join(root, 'correct-seal', 'sealed_until'), `${nowSec + 3600}\n`, { mode: 0o600 });
    const blocked = spawnSync(process.execPath, [cli, 'judgment:dag:attach-outcome', '--artifact-id', await savedRun(60),
      '--artifact-root', root, '--outcome-json', 'stdin'], { encoding: 'utf8', input: JSON.stringify(metrics(true)), timeout: 15000 });
    expect(blocked.status).toBe(3);
    expect(blocked.stderr).toMatch(/^sealed: /);
    await rm(handled, { force: true });
  });
});
