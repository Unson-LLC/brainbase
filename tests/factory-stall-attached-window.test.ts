import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, readdir, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attachFactoryStallOutcome, executeFactoryStallJudgmentDAG, FACTORY_STALL_ATTACHED_INITIAL_SEC,
  FactoryStallOutcomeConflictError, reportFactoryStallAttachedFailures, reportFactoryStallOutcomes,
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
    const ticks = [NOW - 500, NOW - 400, NOW - 390, NOW - 390];
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => (ticks.length > 1 ? ticks.shift()! : ticks[0]) * 1000);
    expect(await attachFactoryStallOutcome(root, id, { metrics: metrics(true) })).toMatchObject({ attached_at: NOW - 390 });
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
