import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  attachFactoryStallOutcome, executeFactoryStallJudgmentDAG, factoryObservationSnapshot, FactoryTickBusyError,
  loadJudgmentDAGRunArtifact, runFactoryTick, saveJudgmentDAGRunArtifact, type FactoryObservation,
  type JudgmentDAGRunArtifactId,
} from '../src/judgment-dag.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const at = 1796749544;
const MIN = 60;

let root: string;
beforeEach(async () => { root = join(await mkdtemp(join(tmpdir(), 'factory-tick-')), 'root'); await mkdir(root, { mode: 0o700 }); });
afterEach(async () => { await rm(join(root, '..'), { recursive: true, force: true }); });

type Flow = NonNullable<NonNullable<FactoryObservation['observation_sources']>['flow_map']>;
type Options = {
  running?: number | null; stopFill?: boolean | null; planned?: boolean | null; until?: number | null;
  dispatch?: number | null; errors?: string[]; flow?: Partial<Flow> | null;
};

/** A normal tick. The Flow-map runner count is the only compared value. */
function observation(when: number, options: Options = {}): FactoryObservation {
  const flow = options.flow === null ? null : {
    running: options.running === undefined ? 0 : options.running,
    enabled_slots: 60,
    enabled_runners: ['mac-mini-1', 'lightsail-a'],
    collected_at_epoch: when - 20,
    age_sec: 20,
    source_url: 'http://127.0.0.1:8787/api/flow-map',
    ...options.flow,
  };
  return {
    schema_version: 'factory.stall.factory_observation.v1',
    producer: 'unson-dev-stall-watch',
    collected_at_epoch: when,
    errors: options.errors ?? [],
    maintenance_valid_until_epoch: options.until === undefined ? when + 3600 : options.until,
    factory_idle: { running_now: options.dispatch ?? null, planned_maintenance: options.planned === undefined ? false : options.planned },
    shared_box_emergency: { stop_fill_active: options.stopFill === undefined ? true : options.stopFill },
    observation_sources: { flow_map: flow },
  };
}

async function referenceFile(): Promise<{ path: string; body: Record<string, unknown> }> {
  const directory = join(root, 'outcome-source');
  const [name] = (await readdir(directory)).filter(entry => entry.endsWith('.json'));
  const path = join(directory, name);
  return { path, body: JSON.parse(await readFile(path, 'utf8')) };
}

async function bindings(): Promise<string[]> {
  return readdir(join(root, 'outcomes-by-run')).catch(() => []);
}

function runMetric(outcome: { attachment: { observations: Array<{ metric_id: string; scope: string; value: unknown }> } }, id: string) {
  return outcome.attachment.observations.find(row => row.scope === 'run' && row.metric_id === id)?.value;
}

describe('factory-tick: Flow-map observation and the outcome source reference', () => {
  it('binds a slots-only recovery 50 -> 33 exactly once without crediting a missed SLA', async () => {
    const first = await runFactoryTick(root, observation(at, { flow: { enabled_slots: 50 } }));
    const second = await runFactoryTick(root, observation(at + 8991, {
      running: 10, stopFill: false, flow: { enabled_slots: 33 },
    }));
    expect(second).toMatchObject({
      status: 'attached', source_artifact_id: null,
      comparability: { comparable: true, recovery_observed: true, slot_delta: -17 },
      outcome: { status: 'created', failed_for_llmops: true },
    });
    const retry = await attachFactoryStallOutcome(root, first.artifact_id!, { fromRun: second.artifact_id! });
    expect(retry.status).toBe('existing');
    expect(runMetric(retry as Parameters<typeof runMetric>[0], 'time_to_unblock_minutes')).toBe(149.85);
    expect(await bindings()).toEqual([`${first.artifact_id!.slice(7)}.json`]);
  });

  it.each([
    ['runner set', { flow: { enabled_runners: ['another'] } }],
    ['source URL', { flow: { source_url: 'https://other.example' } }],
    ['stale count', { flow: { age_sec: 181 } }],
    ['missing maintenance', { planned: null }],
    ['STOP_FILL still active', { stopFill: true }],
    ['blind sensor', { errors: ['observation_sources.flow_map.collection_error'] }],
  ] as [string, Options][])('does not bind a slots change with %s, even by direct attachment', async (_, options) => {
    const first = await runFactoryTick(root, observation(at));
    const second = await runFactoryTick(root, observation(at + 9000, {
      running: 10, stopFill: false, ...options, flow: { enabled_slots: 33, ...options.flow },
    }));
    expect(second.comparability.comparable).toBe(false);
    expect(await attachFactoryStallOutcome(root, first.artifact_id!, { fromRun: second.artifact_id! }))
      .toMatchObject({ status: 'pending' });
    expect(await bindings()).toEqual([]);
  });

  it.each(['2026-12-08.1', '2026-12-09.10'])('expires only earlier releases and persists closure once (%s)', async version => {
    const { snapshot, factoryId } = factoryObservationSnapshot(observation(at), null);
    const record = await executeFactoryStallJudgmentDAG(snapshot);
    const old = await saveJudgmentDAGRunArtifact({ root, record: { ...record, dag: { ...record.dag, version } } });
    const identity = { dag_id: record.dag.id, version, scope_id: record.dag.nodes[0].scope.id, factory_id: factoryId };
    const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    const directory = join(root, 'outcome-source');
    await mkdir(directory, { mode: 0o700 });
    const file = join(directory, `${key}.json`);
    await writeFile(file, JSON.stringify({
      schema_version: 'factory-stall-dag.outcome-source.v1', reference_key: `sha256:${key}`,
      dag_id: identity.dag_id, scope_id: identity.scope_id, factory_id: factoryId,
      source_artifact_id: old.artifact_id, high_water_epoch: at,
    }), { mode: 0o600 });
    await runFactoryTick(root, observation(at + MIN), { scopeId: 'different' });
    await runFactoryTick(root, { ...observation(at + MIN), producer: 'another' });
    expect(JSON.parse(await readFile(file, 'utf8')).source_artifact_id).toBe(old.artifact_id);
    const next = await runFactoryTick(root, observation(at + MIN));
    if (version === '2026-12-09.10') {
      expect(next).not.toHaveProperty('version_closures');
      expect(JSON.parse(await readFile(file, 'utf8')).source_artifact_id).toBe(old.artifact_id);
      return;
    }
    const closure = {
      status: 'expired_uncomparable', reason: 'dag_version_changed', comparable: false,
      run_artifact_id: old.artifact_id, source_run_artifact_id: next.artifact_id,
      previous_version: version, current_version: record.dag.version,
    };
    expect(next).toMatchObject({ status: 'source_recorded', version_closures: [closure] });
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ source_artifact_id: null, version_closure: closure });
    expect(await runFactoryTick(root, observation(at + 2 * MIN))).not.toHaveProperty('version_closures');
    expect(await bindings()).toEqual([]);
  });

  it('records a measured STOP_FILL stall and settles it when the same Flow-map count recovers', async () => {
    const first = await runFactoryTick(root, observation(at));
    expect(first).toMatchObject({
      status: 'source_recorded', factory_id: 'factory:unson-dev-stall-watch', source_artifact_id_before: null,
    });
    expect(first.source_artifact_id).toBe(first.artifact_id);
    const second = await runFactoryTick(root, observation(at + 30 * MIN, { running: 3 }));
    expect(second).toMatchObject({ status: 'attached', source_artifact_id_before: first.artifact_id, source_artifact_id: null });
    expect(second.comparability).toEqual({ comparable: true, missing_provenance: [], reasons: [] });
    const outcome = second.outcome as Parameters<typeof runMetric>[0] & Record<string, unknown>;
    expect(outcome).toMatchObject({ status: 'created', run_artifact_id: first.artifact_id, source_run_artifact_id: second.artifact_id });
    expect(runMetric(outcome, 'stall_resolved_within_2h')).toBe(true);
    expect(runMetric(outcome, 'time_to_unblock_minutes')).toBe(30);
    expect(await bindings()).toEqual([`${first.artifact_id!.slice(7)}.json`]);
    const reference = await referenceFile();
    expect(reference.body).toMatchObject({ source_artifact_id: null, high_water_epoch: at + 30 * MIN });
    expect((await lstat(reference.path)).mode & 0o777).toBe(0o600);
    expect((await lstat(join(root, 'outcome-source'))).mode & 0o777).toBe(0o700);
  });

  it('keeps STOP_FILL without a Flow-map value as missing and never falls back to the dispatch count', async () => {
    const masked = await runFactoryTick(root, observation(at, {
      flow: null, dispatch: null, errors: ['factory_idle.running_now_unavailable'],
    }));
    expect(masked).toMatchObject({ status: 'no_source', source_artifact_id: null });
    expect(masked.comparability).toMatchObject({ comparable: false, reasons: ['flow_map_missing'] });
    expect(masked.comparability.missing_provenance).toContain('observation_sources.flow_map.source_url');
    expect(masked.run?.output_delta).toBeNull();
    const dispatchOnly = await runFactoryTick(root, observation(at + 30 * MIN, { flow: null, dispatch: 0 }));
    expect(dispatchOnly).toMatchObject({ status: 'no_source', source_artifact_id: null });
    const record = await loadJudgmentDAGRunArtifact({ root, artifact_id: dispatchOnly.artifact_id! });
    expect(record.input).toMatchObject({
      factory_metrics: { running_now: null }, factory_observation: { dispatch_running_now: 0, flow_map: null },
    });
  });

  it('distinguishes a measured zero from a missing value', async () => {
    const missing = await runFactoryTick(root, observation(at, { running: null }));
    expect(missing).toMatchObject({ status: 'no_source' });
    expect(missing.comparability.missing_provenance).toEqual(['observation_sources.flow_map.running']);
    const zero = await runFactoryTick(root, observation(at + MIN));
    expect(zero).toMatchObject({ status: 'source_recorded' });
    expect(zero.run?.output_delta).toBe(0);
  });

  it('keeps the source while pending and records a failure only after a comparable count passes the SLA', async () => {
    const source = await runFactoryTick(root, observation(at));
    const early = await runFactoryTick(root, observation(at + 30 * MIN));
    expect(early).toMatchObject({ status: 'pending', source_artifact_id: source.artifact_id });
    expect(early.outcome).toMatchObject({
      schema_version: 'factory-stall-dag.outcome-attachment.v1', status: 'pending', attachment_id: null,
      run_artifact_id: source.artifact_id, source_run_artifact_id: early.artifact_id,
    });
    const lateMissing = await runFactoryTick(root, observation(at + 150 * MIN, { running: null }));
    expect(lateMissing).toMatchObject({ status: 'pending', source_artifact_id: source.artifact_id });
    expect(lateMissing.outcome).toMatchObject({ status: 'pending' });
    expect(await bindings()).toEqual([]);
    const late = await runFactoryTick(root, observation(at + 151 * MIN));
    expect(late).toMatchObject({ status: 'attached', source_artifact_id: late.artifact_id });
    const outcome = late.outcome as Parameters<typeof runMetric>[0] & { failed_for_llmops: boolean };
    expect(runMetric(outcome, 'stall_resolved_within_2h')).toBe(false);
    expect(outcome.failed_for_llmops).toBe(true);
  });

  it.each([
    ['runner set', { flow: { enabled_runners: ['mac-mini-1', 'lightsail-b'] } }, 'flow_map_runner_set_changed'],
    ['slot count', { flow: { enabled_slots: 59 } }, 'flow_map_slots_changed'],
    ['source URL', { flow: { source_url: 'http://127.0.0.1:9999/api/flow-map' } }, 'flow_map_source_changed'],
    ['stale Flow-map age', { flow: { age_sec: 181 } }, 'flow_map_stale'],
    ['Flow-map far from the tick', { flow: { collected_at_epoch: at + 30 * MIN - 400 } }, 'flow_map_stale'],
    ['missing source URL', { flow: { source_url: null } }, 'flow_map_incomplete'],
    ['expired maintenance window', { until: at + 30 * MIN }, 'planned_maintenance_expired'],
    ['planned maintenance', { planned: true }, 'zero_outside_stop_fill_stall'],
  ] as const)('holds the outcome when the %s makes the counts incomparable', async (_name, options, reason) => {
    // One incomparable tick of a still stalled factory within the TTL holds the source.
    const source = await runFactoryTick(root, observation(at));
    const later = await runFactoryTick(root, observation(at + 30 * MIN, options as Options));
    expect(later).toMatchObject({ status: 'pending', source_artifact_id: source.artifact_id });
    expect(later.comparability.reasons).toContain(reason);
    expect(await bindings()).toEqual([]);
  });

  it('does not count a positive count measured with another runner set as recovery', async () => {
    const source = await runFactoryTick(root, observation(at));
    const moved = await runFactoryTick(root, observation(at + 30 * MIN, {
      running: 5, flow: { enabled_runners: ['other-runner'] },
    }));
    expect(moved).toMatchObject({ status: 'pending', source_artifact_id: source.artifact_id });
    expect(moved.run?.output_delta).toBeNull();
  });

  it('keeps an incomparable tick pending when its run is passed to attach-outcome --from-run', async () => {
    const source = await runFactoryTick(root, observation(at));
    const moved = await runFactoryTick(root, observation(at + 100 * MIN, {
      running: 0, flow: { enabled_runners: ['other-runner'] },
    }));
    expect(moved).toMatchObject({ status: 'pending', source_artifact_id: source.artifact_id });
    const shared = await attachFactoryStallOutcome(root, source.artifact_id!, { fromRun: moved.artifact_id! });
    expect(shared).toMatchObject({ status: 'pending', attachment_id: null, failed_for_llmops: null });
    expect(await bindings()).toEqual([]);
    const back = await runFactoryTick(root, observation(at + 122 * MIN, { running: 2 }));
    expect(back).toMatchObject({ status: 'attached', recovered: false, source_artifact_id_before: source.artifact_id });
    expect(runMetric(back.outcome as Parameters<typeof runMetric>[0], 'time_to_unblock_minutes')).toBe(122);
  });

  it.each([
    ['current count is old', { age_sec: 181 }, 'current'],
    ['current count was read far from the tick', { collected_at_epoch: at + 10 * MIN - 400 }, 'current'],
    ['source count is old', { age_sec: 181 }, 'source'],
  ] as const)('does not settle through the raw snapshot route when the %s', async (_name, flow, side) => {
    const source = await runFactoryTick(root, observation(at));
    let previous = { artifact_id: source.artifact_id!, record: await loadJudgmentDAGRunArtifact({ root, artifact_id: source.artifact_id! }) };
    if (side === 'source') {
      const stale = factoryObservationSnapshot(observation(at), null).snapshot;
      stale.factory_observation.flow_map = { ...stale.factory_observation.flow_map!, ...flow };
      const saved = await saveJudgmentDAGRunArtifact({ root, record: await executeFactoryStallJudgmentDAG(stale) });
      previous = { artifact_id: saved.artifact_id, record: await loadJudgmentDAGRunArtifact({ root, artifact_id: saved.artifact_id }) };
    }
    const snapshot = factoryObservationSnapshot(observation(at + 10 * MIN, { running: 2 }), previous.artifact_id).snapshot;
    if (side === 'current') snapshot.factory_observation.flow_map = { ...snapshot.factory_observation.flow_map!, ...flow };
    const record = await executeFactoryStallJudgmentDAG(snapshot, { previous });
    const saved = await saveJudgmentDAGRunArtifact({ root, record });
    const result = await attachFactoryStallOutcome(root, previous.artifact_id, { fromRun: saved.artifact_id });
    expect(result.status).toBe('pending');
    expect(await bindings()).toEqual([]);
  });

  it('treats duplicate retries and older observations as no-ops', async () => {
    const source = await runFactoryTick(root, observation(at));
    const before = await referenceFile();
    const artifacts = await readdir(join(root, 'artifacts'));
    for (const when of [at, at - 30 * MIN]) {
      const repeated = await runFactoryTick(root, observation(when));
      expect(repeated).toMatchObject({ status: 'stale_observation', artifact_id: null, source_artifact_id: source.artifact_id });
      expect(repeated.comparability.reasons).toEqual(['observation_not_newer']);
    }
    expect((await referenceFile()).body).toEqual(before.body);
    expect(await readdir(join(root, 'artifacts'))).toEqual(artifacts);
  });

  it('resumes a tick that saved its run but stopped before binding, under the same artifact ID', async () => {
    const source = await runFactoryTick(root, observation(at));
    const next = observation(at + 30 * MIN, { running: 2 });
    const { snapshot } = factoryObservationSnapshot(next, source.artifact_id);
    const previous = { artifact_id: source.artifact_id!, record: await loadJudgmentDAGRunArtifact({ root, artifact_id: source.artifact_id! }) };
    const saved = await saveJudgmentDAGRunArtifact({ root, record: await executeFactoryStallJudgmentDAG(snapshot, { previous }) });
    const resumed = await runFactoryTick(root, next);
    expect(resumed).toMatchObject({ status: 'attached', artifact_id: saved.artifact_id, recovered: false });
  });

  it('recovers from an existing outcome when a tick stopped after binding and before moving the reference', async () => {
    const source = await runFactoryTick(root, observation(at));
    const next = observation(at + 151 * MIN);
    const { snapshot } = factoryObservationSnapshot(next, source.artifact_id);
    const previous = { artifact_id: source.artifact_id!, record: await loadJudgmentDAGRunArtifact({ root, artifact_id: source.artifact_id! }) };
    const saved = await saveJudgmentDAGRunArtifact({ root, record: await executeFactoryStallJudgmentDAG(snapshot, { previous }) });
    await attachFactoryStallOutcome(root, source.artifact_id!, { fromRun: saved.artifact_id });
    expect((await referenceFile()).body).toMatchObject({ source_artifact_id: source.artifact_id });

    const retry = await runFactoryTick(root, next);
    expect(retry).toMatchObject({
      status: 'stale_observation', recovered: true, source_artifact_id_before: source.artifact_id,
      source_artifact_id: saved.artifact_id,
    });
    expect((await referenceFile()).body).toMatchObject({ source_artifact_id: saved.artifact_id, high_water_epoch: at + 151 * MIN });
    const following = await runFactoryTick(root, observation(at + 181 * MIN, { running: 4 }));
    expect(following).toMatchObject({ status: 'attached', source_artifact_id_before: saved.artifact_id, recovered: false });
  });

  it('fails loudly when the source outcome was bound without a verifiable current run', async () => {
    const source = await runFactoryTick(root, observation(at));
    await attachFactoryStallOutcome(root, source.artifact_id!, {
      metrics: [
        { metric_id: 'stall_resolved_within_2h', scope: 'run', value: true },
        { metric_id: 'false_escalation', scope: 'run', value: false },
        { metric_id: 'owner_intervention_required', scope: 'run', value: false },
        { metric_id: 'time_to_unblock_minutes', scope: 'run', value: 10 },
      ],
    });
    const before = await referenceFile();
    await expect(runFactoryTick(root, observation(at + 30 * MIN, { running: 1 }))).rejects.toThrow(/no verifiable current run/);
    expect((await referenceFile()).body).toEqual(before.body);
  });

  it('serializes concurrent ticks so one source gets one outcome', async () => {
    const source = await runFactoryTick(root, observation(at));
    const results = await Promise.all([
      runFactoryTick(root, observation(at + 30 * MIN, { running: 2 })),
      runFactoryTick(root, observation(at + 31 * MIN, { running: 3 })),
      runFactoryTick(root, observation(at + 30 * MIN, { running: 2 })),
    ]);
    const statuses = results.map(result => result.status).sort();
    expect(statuses.filter(status => status === 'attached')).toHaveLength(1);
    expect(await bindings()).toEqual([`${source.artifact_id!.slice(7)}.json`]);
    expect(await readdir(join(root, 'outcome-source'))).toHaveLength(1);
    expect((await referenceFile()).body).toMatchObject({ source_artifact_id: null });
  });

  it('reports busy while a live tick holds the lock, and clears a lock left by an exited tick', async () => {
    await runFactoryTick(root, observation(at));
    const { path } = await referenceFile();
    const lock = path.replace(/\.json$/, '.lock');
    await writeFile(lock, JSON.stringify({ pid: process.pid, host: hostname() }), { mode: 0o600 });
    await expect(runFactoryTick(root, observation(at + 30 * MIN))).rejects.toBeInstanceOf(FactoryTickBusyError);
    const exited = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    await writeFile(lock, JSON.stringify({ pid: Number(exited.stdout), host: hostname() }), { mode: 0o600 });
    expect(await runFactoryTick(root, observation(at + 30 * MIN))).toMatchObject({ status: 'pending' });
    await expect(lstat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps a live lock in place while a slower tick reclaims the same exited lock', async () => {
    await runFactoryTick(root, observation(at));
    const { path } = await referenceFile();
    const lock = path.replace(/\.json$/, '.lock');
    const exited = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    await writeFile(lock, JSON.stringify({ pid: Number(exited.stdout), host: hostname() }), { mode: 0o600 });

    // B judges the exited lock dead and stops before its claim; A reclaims the
    // same lock and holds its own; then B resumes. C must still see A's lock.
    const tick = new AsyncLocalStorage<string>();
    const bAtClaim = Promise.withResolvers<void>();
    const bMayClaim = Promise.withResolvers<void>();
    const aHasLock = Promise.withResolvers<void>();
    const aMayContinue = Promise.withResolvers<void>();
    const originalLink = fs.link;
    fs.link = (async (from: Parameters<typeof fs.link>[0], to: Parameters<typeof fs.link>[1]) => {
      const name = String(to);
      if (tick.getStore() === 'B' && name.includes('.lock.break-')) {
        bAtClaim.resolve();
        await bMayClaim.promise;
      }
      await originalLink(from, to);
      if (tick.getStore() === 'A' && name.endsWith('.lock')) {
        aHasLock.resolve();
        await aMayContinue.promise;
      }
    }) as typeof fs.link;
    syncBuiltinESMExports();
    try {
      const b = tick.run('B', () => runFactoryTick(root, observation(at + 10 * MIN)));
      b.catch(() => undefined);
      await bAtClaim.promise;
      const a = tick.run('A', () => runFactoryTick(root, observation(at + 20 * MIN)));
      await aHasLock.promise;
      bMayClaim.resolve();
      const holder = JSON.parse(await readFile(lock, 'utf8'));
      expect(holder).toMatchObject({ pid: process.pid, host: hostname() });
      await expect(tick.run('C', () => runFactoryTick(root, observation(at + 30 * MIN))))
        .rejects.toBeInstanceOf(FactoryTickBusyError);
      expect(JSON.parse(await readFile(lock, 'utf8'))).toEqual(holder);
      expect((await referenceFile()).body).toMatchObject({ high_water_epoch: at });
      // B waited behind A's live lock longer than the wait limit. Settle B
      // before A lets go: B's next poll could otherwise land after A unlocks
      // and take the lock, which makes this order depend on CI load.
      await expect(b).rejects.toBeInstanceOf(FactoryTickBusyError);
      aMayContinue.resolve();
      expect(await a).toMatchObject({ status: 'pending' });
    } finally {
      fs.link = originalLink;
      syncBuiltinESMExports();
      bMayClaim.resolve();
      aMayContinue.resolve();
    }
    await expect(lstat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await readdir(join(root, 'outcome-source'))).filter(name => !name.endsWith('.json'))).toEqual([]);
  }, 15000);

  it('takes over a reclaim claim left by a breaker that exited', async () => {
    await runFactoryTick(root, observation(at));
    const { path } = await referenceFile();
    const lock = path.replace(/\.json$/, '.lock');
    const exited = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    const dead = JSON.stringify({ pid: Number(exited.stdout), host: hostname() });
    await writeFile(lock, dead, { mode: 0o600 });
    const { dev, ino } = await lstat(lock);
    const identity = createHash('sha256').update(`${dev}:${ino}\0${dead}`).digest('hex');
    await writeFile(`${lock}.break-${identity.slice(0, 32)}.1`, dead, { mode: 0o600 });
    expect(await runFactoryTick(root, observation(at + 10 * MIN))).toMatchObject({ status: 'pending' });
    expect((await readdir(join(root, 'outcome-source'))).filter(name => !name.endsWith('.json'))).toEqual([]);
  });

  it('recovers after any number of ticks and breakers exited right after publishing their lock or claim', async () => {
    const child = join(root, '..', 'crash.mjs');
    const module = new URL('../dist/judgment-dag.js', import.meta.url).href;
    await writeFile(child, [
      "import fs from 'node:fs/promises';",
      "import { syncBuiltinESMExports } from 'node:module';",
      'const [root, step, input] = process.argv.slice(2);',
      'const link = fs.link;',
      'fs.link = async (from, to) => {',
      '  await link(from, to);',
      "  if (step === '1' ? String(to).endsWith('.lock') : String(to).includes('.lock.break-')) process.exit(71);",
      '};',
      'syncBuiltinESMExports();',
      `const { runFactoryTick } = await import(${JSON.stringify(module)});`,
      'await runFactoryTick(root, JSON.parse(input));',
    ].join('\n'));
    const input = JSON.stringify(observation(at));
    for (let step = 1; step <= 6; step++) {
      const run = spawnSync(process.execPath, [child, root, String(step), input], { encoding: 'utf8' });
      expect(run.status, run.stderr).toBe(71);
    }
    const left = (await readdir(join(root, 'outcome-source'))).filter(name => /\.lock(\.break-|$)/.test(name));
    expect(left.filter(name => name.includes('.lock.break-'))).toHaveLength(5);
    const retry = spawnSync(process.execPath, [cli, 'judgment:dag:factory-tick', '--observation', 'stdin', '--artifact-root', root],
      { input, encoding: 'utf8' });
    expect(retry.status, retry.stderr).toBe(0);
    expect(JSON.parse(retry.stdout)).toMatchObject({ status: 'source_recorded' });
    expect((await readdir(join(root, 'outcome-source'))).filter(name => /\.lock(\.break-|$)/.test(name))).toEqual([]);
    expect(await runFactoryTick(root, observation(at + 10 * MIN))).toMatchObject({ status: 'pending' });
  }, 30000);

  it('waits behind a live or other-host reclaim claim and leaves the dead lock to its breaker', async () => {
    await runFactoryTick(root, observation(at));
    const { path } = await referenceFile();
    const lock = path.replace(/\.json$/, '.lock');
    const exited = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    const dead = JSON.stringify({ pid: Number(exited.stdout), host: hostname() });
    await writeFile(lock, dead, { mode: 0o600 });
    const { dev, ino } = await lstat(lock);
    const claim = `${lock}.break-${createHash('sha256').update(`${dev}:${ino}\0${dead}`).digest('hex').slice(0, 32)}`;
    await writeFile(`${claim}.1`, dead, { mode: 0o600 });
    for (const holder of [{ pid: process.pid, host: hostname() }, { pid: 1, host: `${hostname()}-other` }]) {
      await writeFile(`${claim}.2`, JSON.stringify(holder), { mode: 0o600 });
      await expect(runFactoryTick(root, observation(at + 10 * MIN))).rejects.toBeInstanceOf(FactoryTickBusyError);
      expect(await readFile(lock, 'utf8')).toBe(dead);
    }
    // A different scope has its own lock and is not held up.
    expect(await runFactoryTick(root, observation(at + 10 * MIN), { scopeId: 'other-scope' }))
      .toMatchObject({ status: 'source_recorded' });
    await writeFile(`${claim}.2`, dead, { mode: 0o600 });
    const results = await Promise.all([1, 2, 3, 4].map(n => runFactoryTick(root, observation(at + n * 10 * MIN, { running: 2 }))));
    expect(results.filter(result => result.status === 'attached')).toHaveLength(1);
    expect((await readdir(join(root, 'outcome-source'))).filter(name => /\.lock(\.break-|$)/.test(name))).toEqual([]);
  }, 30000);

  it('clears a lock that never got its holder written, and leaves no partial lock behind', async () => {
    await runFactoryTick(root, observation(at));
    const { path } = await referenceFile();
    const lock = path.replace(/\.json$/, '.lock');
    await writeFile(lock, '', { mode: 0o600 });
    expect(await runFactoryTick(root, observation(at + 10 * MIN, { running: 2 }))).toMatchObject({ status: 'attached' });
    await expect(lstat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await readdir(join(root, 'outcome-source'))).filter(name => !name.endsWith('.json'))).toEqual([]);
  });

  it('keeps scopes apart and does not use a symlinked or widened location', async () => {
    const first = await runFactoryTick(root, observation(at));
    const other = await runFactoryTick(root, observation(at + 30 * MIN, { running: 1 }), { scopeId: 'other-scope' });
    expect(other).toMatchObject({ status: 'no_source', source_artifact_id_before: null });
    expect((await readdir(join(root, 'outcome-source'))).filter(name => name.endsWith('.json'))).toHaveLength(2);
    expect(await bindings()).toEqual([]);
    expect(first.status).toBe('source_recorded');

    const { path } = await referenceFile();
    const outside = join(root, '..', 'outside.json');
    await writeFile(outside, '{}', { mode: 0o600 });
    const fresh = join(root, '..', 'fresh');
    await mkdir(join(fresh, 'outcome-source'), { recursive: true, mode: 0o700 });
    await chmod(fresh, 0o700);
    await symlink(outside, join(fresh, 'outcome-source', path.split('/').pop()!));
    await expect(runFactoryTick(fresh, observation(at))).rejects.toThrow(/regular file/);

    const widened = join(root, '..', 'widened');
    await mkdir(join(widened, 'outcome-source'), { recursive: true, mode: 0o700 });
    await chmod(widened, 0o700);
    await chmod(join(widened, 'outcome-source'), 0o755);
    await expect(runFactoryTick(widened, observation(at))).rejects.toThrow(/mode 0700/);

    const linked = join(root, '..', 'linked-root');
    await symlink(root, linked);
    await expect(runFactoryTick(linked, observation(at + 60 * MIN))).rejects.toThrow(/0700/);
  });

  it('rejects malformed observations instead of guessing', async () => {
    await expect(runFactoryTick(root, { ...observation(at), factory_id: 'factory:x' })).rejects.toThrow(/invalid_request|Unrecognized/);
    await expect(runFactoryTick(root, observation(at, {
      flow: { enabled_runner_digest: `sha256:${'0'.repeat(64)}` as JudgmentDAGRunArtifactId },
    }))).rejects.toThrow(/disagree/);
    await expect(readdir(join(root, 'artifacts'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('runs through the CLI with stable exit codes', () => {
    const tick = (input: unknown, args: string[] = []) => spawnSync(process.execPath,
      [cli, 'judgment:dag:factory-tick', '--observation', 'stdin', '--artifact-root', root, ...args],
      { encoding: 'utf8', input: JSON.stringify(input), timeout: 10000 });
    const recorded = tick(observation(at));
    expect(recorded.status, recorded.stderr).toBe(0);
    expect(JSON.parse(recorded.stdout)).toMatchObject({ schema_version: 'factory-stall-dag.factory-tick.v1', status: 'source_recorded' });
    const repeated = tick(observation(at));
    expect(JSON.parse(repeated.stdout)).toMatchObject({ status: 'stale_observation' });
    const malformed = tick({ ...observation(at + 60), extra: true });
    expect(malformed.status).toBe(2);
    expect(malformed.stderr).toMatch(/^invalid_request: /);
    const unknown = tick(observation(at + 60), ['--dag', 'factory-stall-recovery']);
    expect(unknown.status).toBe(2);
  });

  it('reloads an explicit scope with surrounding spaces and keeps it separate from the unpadded scope', () => {
    const tick = (scopeId: string) => spawnSync(process.execPath,
      [cli, 'judgment:dag:factory-tick', '--observation', 'stdin', '--artifact-root', root, '--scope-id', scopeId],
      { encoding: 'utf8', input: JSON.stringify(observation(at)), timeout: 10000 });

    const recorded = tick(' scope ');
    expect(recorded.status, recorded.stderr).toBe(0);
    const source = JSON.parse(recorded.stdout);
    expect(source).toMatchObject({ status: 'source_recorded', scope_id: ' scope ' });

    const repeated = tick(' scope ');
    expect(repeated.status, repeated.stderr).toBe(0);
    expect(JSON.parse(repeated.stdout)).toMatchObject({
      status: 'stale_observation', scope_id: ' scope ', source_artifact_id: source.source_artifact_id,
    });

    const separate = tick('scope');
    expect(separate.status, separate.stderr).toBe(0);
    expect(JSON.parse(separate.stdout)).toMatchObject({
      status: 'source_recorded', scope_id: 'scope', source_artifact_id_before: null,
    });
  }, 35000);
});
