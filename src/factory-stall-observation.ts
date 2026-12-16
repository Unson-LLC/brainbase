/**
 * Normal factory observation and the outcome source reference.
 *
 * The harness passes raw factory facts and their provenance only. Brainbase
 * owns the factory ID, comparability, the evaluation target and the reference
 * to the source artifact whose outcome is still open.
 *
 * State per artifact root, DAG scope and factory:
 * - one reference file `outcome-source/<key>.json` holding the open source
 *   artifact ID (or null) and the newest processed observation time;
 * - the existing `outcomes-by-run/<source>.json` binding, which records the
 *   unique run that settled a source. A tick interrupted after binding and
 *   before moving the reference recovers from that binding.
 * Ticks for one reference are serialized by `outcome-source/<key>.lock`.
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { hostname } from 'node:os';
import { basename, join } from 'node:path';
import { z } from 'zod';
import {
  JudgmentDAGArtifactError, loadJudgmentDAGRunArtifact, saveJudgmentDAGRunArtifact,
  type JudgmentDAGRunArtifactId,
} from './judgment-dag-artifact-store.js';
import { type JudgmentDAGRunArtifactReference } from './judgment-dag-replay-evaluation.js';
import { JudgmentDAGExecutionError } from './judgment-dag-runner.js';
import {
  buildFactoryStallJudgmentDAG, executeFactoryStallJudgmentDAG, factoryStallCliResult, FACTORY_STALL_RECOVERY_DAG,
} from './factory-stall-judgment-dag.js';
import {
  attachFactoryStallOutcome, factorySlotRecovery, FactoryStallOutcomeConflictError, requireFactoryStallArtifactRoot,
} from './factory-stall-judgment-dag-eval.js';

const FACTORY = 'FACTORY_RUNNING_ZERO_STOP_FILL';
const STALL = 'judgment.detect_repeated_stall';
const DAG_ID = 'factory-stall-recovery';
const FRESH_SEC = 180;
const LOCK_WAIT_MS = 2000;
const RESPONSE = 'factory-stall-dag.factory-tick.v1' as const;
const REFERENCE = 'factory-stall-dag.outcome-source.v1' as const;
const CLOSURE = 'factory-stall-dag.outcome-closure.v1' as const;
/** An open source that stays incomparable longer than this since its last comparable tick is closed. */
export const FACTORY_UNCOMPARABLE_TTL_SEC = 7200;
/** Consecutive topology mismatches that close a source still stalled under the new topology. */
const TOPOLOGY_CLOSE_TICKS = 2;
const TOPOLOGY_REASONS = new Set([
  'producer_changed', 'flow_map_source_changed', 'flow_map_runner_set_changed', 'flow_map_slots_changed',
]);

/** The minimum provenance a Flow-map running count needs before it can be compared. */
export const FACTORY_FLOW_MAP_REQUIRED_FIELDS = [
  'observation_sources.flow_map.running',
  'observation_sources.flow_map.enabled_slots',
  'observation_sources.flow_map.enabled_runners|enabled_runner_digest',
  'observation_sources.flow_map.collected_at_epoch',
  'observation_sources.flow_map.age_sec',
  'observation_sources.flow_map.source_url',
] as const;

const text = z.string().trim().min(1);
const count = z.number().int().nonnegative();
const epoch = z.number().nonnegative().max(8.64e12);
const sha256 = z.custom<JudgmentDAGRunArtifactId>(
  value => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value),
);

const flowMapInput = z.strictObject({
  running: count.nullish(),
  enabled_slots: count.nullish(),
  enabled_runners: z.array(text).nullish(),
  enabled_runner_digest: sha256.nullish(),
  collected_at_epoch: epoch.nullish(),
  age_sec: z.number().nonnegative().nullish(),
  source_url: text.nullish(),
});

/** Input contract of `judgment:dag:factory-tick`. Absent and null both mean not observed. */
export const factoryObservationSchema = z.strictObject({
  schema_version: z.literal('factory.stall.factory_observation.v1'),
  producer: text,
  collected_at_epoch: z.number().int().nonnegative().max(8.64e12),
  errors: z.array(z.string()),
  maintenance_valid_until_epoch: epoch.nullish(),
  factory_idle: z.strictObject({
    running_now: count.nullish(),
    planned_maintenance: z.boolean().nullish(),
  }),
  shared_box_emergency: z.strictObject({
    stop_fill_active: z.boolean().nullish(),
  }),
  observation_sources: z.strictObject({
    flow_map: flowMapInput.nullish(),
  }).nullish(),
});
export type FactoryObservation = z.input<typeof factoryObservationSchema>;
type Observation = z.output<typeof factoryObservationSchema>;

export class FactoryTickBusyError extends Error {
  constructor() { super('another factory tick holds this outcome source reference'); }
}

function invalid(message: string): never {
  throw new JudgmentDAGExecutionError('invalid_request', message);
}

const digest = (value: unknown): `sha256:${string}` =>
  `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;

export function factoryIdFor(producer: string): string {
  return `factory:${producer}`;
}

function readObservation(input: unknown): Observation {
  const parsed = factoryObservationSchema.safeParse(input);
  if (!parsed.success) {
    invalid(parsed.error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; '));
  }
  return parsed.data;
}

type FlowMap = { running: number; enabled_slots: number; enabled_runner_digest: `sha256:${string}`;
  source_url: string; collected_at_epoch: number; age_sec: number };

/** Normalize the Flow-map source. It returns null with reasons when it cannot be compared. */
function flowMapFor(observation: Observation): { flow: FlowMap | null; missing: string[]; reasons: string[] } {
  const raw = observation.observation_sources?.flow_map ?? null;
  const missing: string[] = [];
  const reasons: string[] = [];
  if (raw === null) {
    return { flow: null, missing: [...FACTORY_FLOW_MAP_REQUIRED_FIELDS], reasons: ['flow_map_missing'] };
  }
  const runners = raw.enabled_runners ?? null;
  if (runners !== null && new Set(runners).size !== runners.length) invalid('flow_map.enabled_runners must be unique');
  const fromList = runners === null ? null : digest([...runners].sort());
  if (fromList !== null && raw.enabled_runner_digest != null && fromList !== raw.enabled_runner_digest) {
    invalid('flow_map.enabled_runners and enabled_runner_digest disagree');
  }
  const runnerDigest = fromList ?? raw.enabled_runner_digest ?? null;
  const fields: Array<[string, unknown]> = [
    ['observation_sources.flow_map.running', raw.running],
    ['observation_sources.flow_map.enabled_slots', raw.enabled_slots],
    ['observation_sources.flow_map.enabled_runners|enabled_runner_digest', runnerDigest],
    ['observation_sources.flow_map.collected_at_epoch', raw.collected_at_epoch],
    ['observation_sources.flow_map.age_sec', raw.age_sec],
    ['observation_sources.flow_map.source_url', raw.source_url],
  ];
  for (const [name, value] of fields) if (value == null) missing.push(name);
  if (missing.length) return { flow: null, missing, reasons: ['flow_map_incomplete'] };
  if (raw.age_sec! > FRESH_SEC || Math.abs(observation.collected_at_epoch - raw.collected_at_epoch!) > FRESH_SEC) {
    reasons.push('flow_map_stale');
  }
  if (raw.running! > raw.enabled_slots!) reasons.push('flow_map_running_exceeds_slots');
  if (reasons.length) return { flow: null, missing, reasons };
  return {
    flow: {
      running: raw.running!, enabled_slots: raw.enabled_slots!, enabled_runner_digest: runnerDigest!,
      source_url: raw.source_url!, collected_at_epoch: raw.collected_at_epoch!, age_sec: raw.age_sec!,
    },
    missing, reasons,
  };
}

/** Planned maintenance counts only while its validity window covers the observation. */
function plannedMaintenance(observation: Observation): { value: boolean | null; reasons: string[] } {
  const planned = observation.factory_idle.planned_maintenance ?? null;
  if (planned === null) return { value: null, reasons: ['planned_maintenance_missing'] };
  const until = observation.maintenance_valid_until_epoch ?? null;
  if (until === null || until <= observation.collected_at_epoch) {
    return { value: null, reasons: ['planned_maintenance_expired'] };
  }
  return { value: planned, reasons: [] };
}

function stopFill(observation: Observation): { value: boolean | null; reasons: string[] } {
  const value = observation.shared_box_emergency.stop_fill_active ?? null;
  if (value === null || observation.errors.includes('shared_box_emergency.stop_fill_active_unavailable') ||
      observation.errors.includes('remote_unavailable')) {
    return { value: null, reasons: ['stop_fill_missing'] };
  }
  return { value, reasons: [] };
}

/** Build the raw snapshot the shared DAG kernel evaluates. */
export function factoryObservationSnapshot(
  input: unknown, previous: JudgmentDAGRunArtifactId | null,
) {
  const observation = readObservation(input);
  const factoryId = factoryIdFor(observation.producer);
  const { flow, missing, reasons: flowReasons } = flowMapFor(observation);
  const planned = plannedMaintenance(observation);
  const fill = stopFill(observation);
  const snapshot = {
    schema_version: 'factory.stall.raw_snapshot.v1' as const,
    observed_at: new Date(observation.collected_at_epoch * 1000).toISOString(),
    observed_at_epoch: observation.collected_at_epoch,
    previous_run_artifact_id: previous,
    factory_metrics: {
      running_now: flow?.running ?? null,
      enabled_slots: flow?.enabled_slots ?? null,
      stop_fill_active: fill.value,
      planned_maintenance: planned.value,
    },
    // Measurement only: no priority or stall start, so this path never trips Branch Cut.
    entities: [{ entity_id: factoryId, entity_kind: 'factory', blocker_code: FACTORY, claimed_activity: [] }],
    source_errors: [...observation.errors],
    factory_observation: {
      factory_id: factoryId,
      producer: observation.producer,
      collected_at_epoch: observation.collected_at_epoch,
      maintenance_valid_until_epoch: observation.maintenance_valid_until_epoch ?? null,
      dispatch_running_now: observation.factory_idle.running_now ?? null,
      flow_map: flow === null ? null : {
        enabled_slots: flow.enabled_slots, enabled_runner_digest: flow.enabled_runner_digest,
        source_url: flow.source_url, collected_at_epoch: flow.collected_at_epoch, age_sec: flow.age_sec,
      },
    },
  };
  return {
    observation, factoryId, snapshot,
    measurable: { missing, reasons: [...flowReasons, ...fill.reasons, ...planned.reasons] },
  };
}

const runInput = z.object({
  observed_at_epoch: epoch,
  previous_run_artifact_id: sha256.nullish(),
  factory_metrics: z.object({
    running_now: count.nullish(), stop_fill_active: z.boolean().nullish(), planned_maintenance: z.boolean().nullish(),
  }),
  factory_observation: z.object({
    factory_id: text, producer: text,
    flow_map: z.object({ enabled_slots: count, enabled_runner_digest: sha256, source_url: text }).nullable(),
  }),
});
type RunInput = z.infer<typeof runInput>;

function factoryInput(run: JudgmentDAGRunArtifactReference, factoryId: string): RunInput {
  const parsed = runInput.safeParse(run.record.input);
  if (!parsed.success || parsed.data.factory_observation.factory_id !== factoryId) {
    invalid(`artifact ${run.artifact_id} is not an observation of ${factoryId}`);
  }
  return parsed.data;
}

/** A source is a measured zero-running stall that a later Flow-map count can settle. */
function isSource(input: RunInput): boolean {
  return input.factory_observation.flow_map !== null && input.factory_metrics.running_now === 0 &&
    input.factory_metrics.stop_fill_active === true && input.factory_metrics.planned_maintenance === false;
}

function factoryDelta(run: JudgmentDAGRunArtifactReference, factoryId: string): number | null {
  const output = z.object({
    observations: z.array(z.object({ entity_id: z.string(), output_delta: z.number().nullable() })),
  }).safeParse(run.record.nodes.find(node => node.node_id === STALL)?.output);
  if (!output.success) invalid('stall detection output is missing');
  return output.data.observations.find(row => row.entity_id === factoryId)?.output_delta ?? null;
}

/** Explain why the current tick cannot be compared with the source. */
function comparisonReasons(source: RunInput, current: RunInput, measurable: string[]): string[] {
  const reasons = [...measurable];
  const before = source.factory_observation;
  const after = current.factory_observation;
  if (after.flow_map !== null && before.flow_map !== null) {
    if (before.producer !== after.producer) reasons.push('producer_changed');
    if (before.flow_map.source_url !== after.flow_map.source_url) reasons.push('flow_map_source_changed');
    if (before.flow_map.enabled_runner_digest !== after.flow_map.enabled_runner_digest) {
      reasons.push('flow_map_runner_set_changed');
    }
    if (before.flow_map.enabled_slots !== after.flow_map.enabled_slots) reasons.push('flow_map_slots_changed');
  }
  if (reasons.length === 0 && current.factory_metrics.running_now === 0) reasons.push('zero_outside_stop_fill_stall');
  if (reasons.length === 0) reasons.push('not_comparable');
  return [...new Set(reasons)];
}

const versionClosure = z.strictObject({
  schema_version: z.literal(CLOSURE), status: z.literal('expired_uncomparable'),
  reason: z.literal('dag_version_changed'), comparable: z.literal(false), warn_for_reflect: z.literal(true),
  run_artifact_id: sha256, source_run_artifact_id: sha256, previous_version: text, current_version: text,
});

const referenceSchema = z.strictObject({
  version_closure: versionClosure.optional(),
  schema_version: z.literal(REFERENCE),
  reference_key: sha256,
  dag_id: z.literal(DAG_ID),
  // The stored ID must match the exact value used to derive the reference key.
  scope_id: z.string().refine(id => id.trim().length > 0),
  factory_id: text,
  source_artifact_id: sha256.nullable(),
  high_water_epoch: epoch,
  // Pending bookkeeping for the open source. Absent means zero / the source tick itself.
  topology_mismatch_ticks: count.positive().optional(),
  last_comparable_epoch: epoch.optional(),
});
type Reference = z.infer<typeof referenceSchema>;

async function referenceDirectory(root: string): Promise<string> {
  await requireFactoryStallArtifactRoot(root);
  const directory = join(root, 'outcome-source');
  await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const details = await lstat(directory);
  if (!details.isDirectory() || (details.mode & 0o777) !== 0o700) {
    throw new JudgmentDAGArtifactError('invalid_artifact', 'outcome-source must be a directory with mode 0700');
  }
  return directory;
}

async function readPrivateJSON(file: string): Promise<unknown> {
  const details = await lstat(file);
  if (!details.isFile() || (details.mode & 0o777) !== 0o600) {
    throw new JudgmentDAGArtifactError('invalid_artifact', `${file} must be a regular file with mode 0600`);
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const source = await handle.readFile('utf8');
    try {
      return JSON.parse(source);
    } catch {
      return invalid(`${file} is not valid JSON`);
    }
  } finally {
    await handle.close();
  }
}

async function writePrivateJSON(directory: string, file: string, value: unknown): Promise<void> {
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(`${JSON.stringify(value)}\n`, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

type LockState = 'missing' | 'foreign' | { identity: string; holder: unknown };

/**
 * Read a lock through one open file. The identity covers the inode and the
 * exact content, and every lock this module publishes carries a random token,
 * so a later lock never has the identity of an earlier one.
 */
async function readLock(file: string): Promise<LockState> {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return 'missing';
    if (code === 'ELOOP') return 'foreign';
    throw error;
  }
  try {
    const details = await handle.stat();
    if (!details.isFile() || (details.mode & 0o777) !== 0o600) return 'foreign';
    const source = await handle.readFile('utf8');
    let holder: unknown = null;
    try { holder = JSON.parse(source); } catch { holder = null; }
    const identity = createHash('sha256').update(`${details.dev}:${details.ino}\0${source}`).digest('hex');
    return { identity, holder };
  } finally {
    await handle.close();
  }
}

function holderLive(holder: unknown): boolean {
  const parsed = z.object({ pid: z.number().int().positive(), host: z.string() }).safeParse(holder);
  return parsed.success && (parsed.data.host !== hostname() || processAlive(parsed.data.pid));
}

/**
 * Publish `file` holding this process, complete or not at all: the holder is
 * written to a private temporary file first and published with link(), which
 * fails with EEXIST while the path exists. Returns false on EEXIST.
 */
async function publishLock(directory: string, file: string): Promise<boolean> {
  const temporary = join(directory, `.${randomUUID()}.lock-tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify({ pid: process.pid, host: hostname(), token: randomUUID() }), 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await link(temporary, file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

/** Claims for one dead lock: `<lock>.break-<identity>.<generation>`. */
function claimPrefix(file: string, identity: string): string {
  return `${file}.break-${identity.slice(0, 32)}.`;
}

/** Highest claim generation published for the dead lock with `identity`; 0 when none. */
async function newestClaim(directory: string, file: string, identity: string): Promise<number> {
  const prefix = basename(claimPrefix(file, identity));
  let newest = 0;
  for (const name of await readdir(directory)) {
    if (!name.startsWith(prefix)) continue;
    const generation = name.slice(prefix.length);
    if (/^[1-9][0-9]{0,15}$/.test(generation)) newest = Math.max(newest, Number(generation));
  }
  return newest;
}

/** Remove every reclaim claim left for `file`, whatever lock it was for. */
async function removeClaims(directory: string, file: string, identity?: string): Promise<void> {
  const prefix = identity === undefined ? `${basename(file)}.break-` : basename(claimPrefix(file, identity));
  for (const name of await readdir(directory)) {
    if (name.startsWith(prefix)) await unlink(join(directory, name)).catch(() => undefined);
  }
}

/**
 * Remove a lock only when its holder on this host has exited. Locks are
 * published complete (see `publishLock`), so a lock without a readable holder
 * can never belong to a live tick and is removed too.
 *
 * The lock path is never moved aside, so a live lock is never out of place.
 * A breaker first takes an exclusive claim for the dead lock's identity,
 * re-reads the lock under that claim and unlinks it only if it is still that
 * same dead lock. Claims for one identity form generations: generation g+1 is
 * published with link() only after generation g is seen with an exited holder,
 * so at most one live breaker holds a claim for that identity, and a breaker
 * that exits while holding one is superseded by the next generation instead of
 * having its claim removed. Any number of exited breakers therefore never stops
 * a later tick. Claims for an identity are removed only once the lock with that
 * identity is gone; a claim for a gone lock can never unlink anything, because
 * every published lock carries a random token and so a new identity.
 * Returns true when the caller should retry at once.
 */
async function breakDeadLock(directory: string, file: string): Promise<boolean> {
  const seen = await readLock(file);
  if (seen === 'missing') return true;
  if (seen === 'foreign' || holderLive(seen.holder)) return false;
  const newest = await newestClaim(directory, file, seen.identity);
  if (newest > 0) {
    const previous = await readLock(`${claimPrefix(file, seen.identity)}${newest}`);
    // Its breaker finished or gave up meanwhile: look at the lock again.
    if (previous === 'missing') return true;
    if (previous === 'foreign' || holderLive(previous.holder)) return false;
  }
  const claim = `${claimPrefix(file, seen.identity)}${newest + 1}`;
  if (!(await publishLock(directory, claim))) return false;
  let gone = false;
  try {
    const current = await readLock(file);
    if (typeof current === 'object' && current.identity === seen.identity) {
      await unlink(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    gone = true;
  } finally {
    if (gone) await removeClaims(directory, file, seen.identity);
    else await unlink(claim).catch(() => undefined);
  }
  return true;
}

async function withLock<T>(directory: string, key: string, work: () => Promise<T>): Promise<T> {
  const file = join(directory, `${key}.lock`);
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (!(await publishLock(directory, file))) {
    if (await breakDeadLock(directory, file)) continue;
    if (Date.now() >= deadline) throw new FactoryTickBusyError();
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  try {
    // This lock is now the one at `file`, so every claim left by a breaker
    // that exited names a lock that is gone and can never unlink anything.
    await removeClaims(directory, file);
    return await work();
  } finally {
    await unlink(file).catch(() => undefined);
  }
}

async function loadRun(root: string, id: string): Promise<JudgmentDAGRunArtifactReference> {
  const artifact_id = id as JudgmentDAGRunArtifactId;
  return { artifact_id, record: await loadJudgmentDAGRunArtifact({ root, artifact_id }) };
}

/**
 * Follow the existing outcome binding of the source, if any. The binding is
 * accepted only after the attach command re-derives the same outcome from the
 * same current run.
 */
async function recoverBinding(root: string, reference: Reference): Promise<{ reference: Reference; recovered: boolean }> {
  const source = reference.source_artifact_id;
  if (source === null) return { reference, recovered: false };
  const binding = join(root, 'outcomes-by-run', `${source.slice(7)}.json`);
  let stored: unknown;
  try {
    stored = await readPrivateJSON(binding);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { reference, recovered: false };
    throw error;
  }
  const envelope = z.object({ run_artifact_id: sha256, source_run_artifact_id: sha256.nullable() }).safeParse(stored);
  if (!envelope.success || envelope.data.run_artifact_id !== source || envelope.data.source_run_artifact_id === null) {
    invalid(`outcome for source ${source} has no verifiable current run`);
  }
  const currentId = envelope.data.source_run_artifact_id;
  const confirmed = await attachFactoryStallOutcome(root, source, { fromRun: currentId });
  if (confirmed.status !== 'existing' || confirmed.run_artifact_id !== source ||
      confirmed.source_run_artifact_id !== currentId) {
    invalid(`outcome for source ${source} cannot be confirmed from ${currentId}`);
  }
  const current = factoryInput(await loadRun(root, currentId), reference.factory_id);
  if (current.previous_run_artifact_id !== source) invalid(`run ${currentId} did not compare with source ${source}`);
  return {
    reference: {
      ...reference,
      source_artifact_id: isSource(current) ? currentId : null,
      high_water_epoch: Math.max(reference.high_water_epoch, current.observed_at_epoch),
    },
    recovered: true,
  };
}

function referenceKey(version: string, scope_id: string, factory_id: string) {
  return digest({ dag_id: DAG_ID, version, scope_id, factory_id });
}

// An older CLI may still hold its version-specific lock. Re-read under that
// lock and recover any committed binding before expiring the remaining source.
// Clearing the pointer and recording why it closed are one atomic rename.
async function expirePreviousVersions(
  root: string, directory: string, active: Reference, current: JudgmentDAGRunArtifactReference, when: number,
) {
  const closures: z.infer<typeof versionClosure>[] = [];
  const { scope_id, factory_id } = active;
  for (const name of (await readdir(directory)).sort()) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    const key = name.slice(0, -5);
    if (key === active.reference_key.slice(7)) continue;
    const file = join(directory, name);
    const read = async () => {
      const raw = await readPrivateJSON(file);
      const identity = z.object({ dag_id: text, scope_id: z.string(), factory_id: text }).safeParse(raw);
      if (identity.success && (identity.data.dag_id !== DAG_ID || identity.data.scope_id !== scope_id ||
          identity.data.factory_id !== factory_id)) return null;
      const parsed = referenceSchema.safeParse(raw);
      if (!parsed.success || parsed.data.reference_key !== `sha256:${key}`) invalid('invalid outcome source reference');
      const ref = parsed.data;
      return ref.source_artifact_id && ref.high_water_epoch < when ? ref : null;
    };
    if (!await read()) continue;
    await withLock(directory, key, async () => {
      const old = await read();
      if (!old) return;
      const verify = async (ref: Reference) => {
        const source = await loadRun(root, ref.source_artifact_id!);
        const dag = source.record.dag;
        const input = factoryInput(source, factory_id);
        if (dag.id !== DAG_ID || !dag.nodes.every(node =>
            node.scope.id === scope_id && node.scope.type === current.record.dag.nodes[0].scope.type) ||
            referenceKey(dag.version, scope_id, factory_id) !== old.reference_key ||
            !isSource(input) || input.observed_at_epoch > ref.high_water_epoch) {
          invalid('previous version reference does not match its factory stall source');
        }
        return dag.version;
      };
      const previous_version = await verify(old);
      // A delayed CLI after a rollout must not retire a newer release.
      const release = /^\d{4}-\d{2}-\d{2}\.\d+$/;
      const current_version = current.record.dag.version;
      if (release.test(previous_version) && release.test(current_version) &&
          previous_version.localeCompare(current_version, 'en', { numeric: true }) >= 0) return;
      const { reference, recovered } = await recoverBinding(root, old);
      const { topology_mismatch_ticks, last_comparable_epoch, ...cleared } = reference;
      if (!reference.source_artifact_id || reference.high_water_epoch >= when) {
        await writePrivateJSON(directory, file, cleared);
        return;
      }
      if (recovered) await verify(reference);
      const closure = versionClosure.parse({
        schema_version: CLOSURE, status: 'expired_uncomparable', reason: 'dag_version_changed',
        comparable: false, warn_for_reflect: true, run_artifact_id: reference.source_artifact_id,
        source_run_artifact_id: current.artifact_id, previous_version, current_version,
      });
      await writePrivateJSON(directory, file, {
        ...cleared, source_artifact_id: null, high_water_epoch: when, version_closure: closure,
      });
      closures.push(closure);
    });
  }
  return closures;
}

export type FactoryTickStatus = 'source_recorded' | 'no_source' | 'pending' | 'attached' | 'stale_observation' |
  'closed_topology_changed' | 'expired_uncomparable';

/**
 * Process one normal factory observation: run the DAG against the open
 * source, bind its outcome only when the Flow-map counts compare, and move the
 * reference only after the stored outcome names this source and this run.
 */
export async function runFactoryTick(root: string, input: unknown, options: { scopeId?: string } = {}) {
  const prepared = factoryObservationSnapshot(input, null);
  const scopeId = options.scopeId ?? FACTORY_STALL_RECOVERY_DAG.nodes[0].scope.id;
  const dag = buildFactoryStallJudgmentDAG(scopeId);
  const reference_key = referenceKey(dag.version, scopeId, prepared.factoryId);
  const directory = await referenceDirectory(root);
  const key = reference_key.slice(7);
  const file = join(directory, `${key}.json`);
  return withLock(directory, key, async () => {
    let stored: Reference | null = null;
    try {
      const parsed = referenceSchema.safeParse(await readPrivateJSON(file));
      if (!parsed.success || parsed.data.reference_key !== reference_key || parsed.data.scope_id !== scopeId ||
          parsed.data.factory_id !== prepared.factoryId) {
        invalid('outcome source reference does not belong to this scope and factory');
      }
      stored = parsed.data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const initial: Reference = stored ?? {
      schema_version: REFERENCE, reference_key, dag_id: DAG_ID, scope_id: scopeId, factory_id: prepared.factoryId,
      source_artifact_id: null, high_water_epoch: 0,
    };
    const { reference, recovered } = await recoverBinding(root, initial);
    const base = {
      schema_version: RESPONSE, factory_id: prepared.factoryId, scope_id: scopeId,
      source_artifact_id_before: initial.source_artifact_id, recovered,
      required_provenance: FACTORY_FLOW_MAP_REQUIRED_FIELDS,
    };
    const save = async (next: Reference) => {
      if (stored === null || JSON.stringify(next) !== JSON.stringify(stored)) await writePrivateJSON(directory, file, next);
    };
    if (prepared.observation.collected_at_epoch <= reference.high_water_epoch) {
      await save(reference);
      return {
        ...base, status: 'stale_observation' as FactoryTickStatus, artifact_id: null,
        source_artifact_id: reference.source_artifact_id,
        comparability: { comparable: false, missing_provenance: [], reasons: ['observation_not_newer'] },
        outcome: null, run: null,
      };
    }
    const sourceId = reference.source_artifact_id;
    const source = sourceId === null ? undefined : await loadRun(root, sourceId);
    const sourceInput = source && factoryInput(source, prepared.factoryId);
    const { snapshot, measurable } = factoryObservationSnapshot(input, sourceId);
    const record = await executeFactoryStallJudgmentDAG(snapshot, { previous: source, scopeId: options.scopeId });
    const receipt = await saveJudgmentDAGRunArtifact({ root, record });
    const current = { artifact_id: receipt.artifact_id, record };
    const currentInput = factoryInput(current, prepared.factoryId);
    const run = factoryStallCliResult(current);
    const versionClosures = await expirePreviousVersions(root, directory, reference, current, currentInput.observed_at_epoch);
    const finish = async (
      status: FactoryTickStatus, next: JudgmentDAGRunArtifactId | null, extra: object,
      pending: Pick<Reference, 'topology_mismatch_ticks' | 'last_comparable_epoch'> = {},
    ) => {
      // Pending bookkeeping belongs to one source and is dropped whenever the source moves.
      const { topology_mismatch_ticks: _ticks, last_comparable_epoch: _comparable, ...kept } = reference;
      const carried = next !== null && next === sourceId ? pending : {};
      await save({ ...kept, source_artifact_id: next, high_water_epoch: currentInput.observed_at_epoch, ...carried });
      return {
        ...base, status, artifact_id: current.artifact_id, source_artifact_id: next, ...extra, run,
        ...(versionClosures.length ? { version_closures: versionClosures } : {}),
      };
    };
    if (!sourceInput) {
      const eligible = isSource(currentInput);
      return finish(eligible ? 'source_recorded' : 'no_source', eligible ? current.artifact_id : null, {
        comparability: {
          comparable: false, missing_provenance: measurable.missing,
          reasons: eligible ? ['no_source'] : measurable.reasons.length ? measurable.reasons : ['not_a_zero_running_stall'],
        },
        outcome: null,
      });
    }
    const delta = factoryDelta(current, prepared.factoryId);
    const slotDelta = delta === null ? factorySlotRecovery(source!, current) : null;
    if (delta === null && slotDelta === null) {
      const reasons = comparisonReasons(sourceInput, currentInput, measurable.reasons);
      const comparability = { comparable: false, missing_provenance: measurable.missing, reasons };
      const closing = closeUncomparable(reference, sourceInput, currentInput, reasons);
      if (closing.status === 'pending') {
        return finish('pending', sourceId, { comparability, outcome: pendingOutcome(source!, current.artifact_id) }, {
          ...(closing.topology_mismatch_ticks > 0 ? { topology_mismatch_ticks: closing.topology_mismatch_ticks } : {}),
          ...(reference.last_comparable_epoch === undefined ? {} : { last_comparable_epoch: reference.last_comparable_epoch }),
        });
      }
      // The closure is never bound as an outcome, so it never enters an effect comparison.
      return finish(closing.status, isSource(currentInput) ? current.artifact_id : null, {
        comparability,
        outcome: closedOutcome(source!, current.artifact_id, closing.status, sourceInput, currentInput),
      });
    }
    const comparability = {
      comparable: true, missing_provenance: [], reasons: [],
      ...(slotDelta === null ? {} : { recovery_observed: true, slot_delta: slotDelta }),
    };
    const outcome = await attachFactoryStallOutcome(root, sourceId!, { fromRun: current.artifact_id });
    if (outcome.status === 'pending') {
      return finish('pending', sourceId, { comparability, outcome }, { last_comparable_epoch: currentInput.observed_at_epoch });
    }
    if (outcome.run_artifact_id !== sourceId || outcome.source_run_artifact_id !== current.artifact_id) {
      throw new FactoryStallOutcomeConflictError();
    }
    return finish('attached', isSource(currentInput) ? current.artifact_id : null, { comparability, outcome });
  });
}

/**
 * Decide whether an incomparable tick ends the open source instead of
 * holding it forever.
 * - closed_topology_changed: the Flow-map topology or producer changed and the
 *   factory has recovered, or the change held for TOPOLOGY_CLOSE_TICKS ticks.
 * - expired_uncomparable: no comparable tick for FACTORY_UNCOMPARABLE_TTL_SEC
 *   since the source or its last comparable tick.
 */
function closeUncomparable(reference: Reference, source: RunInput, current: RunInput, reasons: string[]):
  { status: 'pending'; topology_mismatch_ticks: number } |
  { status: 'closed_topology_changed' | 'expired_uncomparable' } {
  const topology = reasons.some(reason => TOPOLOGY_REASONS.has(reason));
  const mismatches = topology ? (reference.topology_mismatch_ticks ?? 0) + 1 : 0;
  if (topology && (recovered(current) || mismatches >= TOPOLOGY_CLOSE_TICKS)) return { status: 'closed_topology_changed' };
  const anchor = reference.last_comparable_epoch ?? source.observed_at_epoch;
  if (current.observed_at_epoch - anchor > FACTORY_UNCOMPARABLE_TTL_SEC) return { status: 'expired_uncomparable' };
  return { status: 'pending', topology_mismatch_ticks: mismatches };
}

function recovered(input: RunInput): boolean {
  return input.factory_observation.flow_map !== null && (input.factory_metrics.running_now ?? 0) > 0 &&
    input.factory_metrics.stop_fill_active === false;
}

/** Terminal record of a source that can no longer be compared. comparable stays false. */
function closedOutcome(
  source: JudgmentDAGRunArtifactReference, currentId: string,
  status: 'closed_topology_changed' | 'expired_uncomparable', before: RunInput, after: RunInput,
) {
  const slots = [before.factory_observation.flow_map?.enabled_slots, after.factory_observation.flow_map?.enabled_slots];
  return {
    schema_version: CLOSURE, status, comparable: false as const,
    attachment_id: null, run_artifact_id: source.artifact_id, source_run_artifact_id: currentId,
    run_id: source.record.run_id, failed_for_llmops: null,
    recovery_observed: recovered(after),
    slot_delta: slots[0] != null && slots[1] != null ? slots[1] - slots[0] : null,
    warn_for_reflect: status === 'expired_uncomparable',
  };
}

/** Same shape as the pending result of `attach-outcome --from-run`. */
function pendingOutcome(source: JudgmentDAGRunArtifactReference, currentId: string) {
  return {
    schema_version: 'factory-stall-dag.outcome-attachment.v1' as const, status: 'pending' as const,
    attachment_id: null, run_artifact_id: source.artifact_id, source_run_artifact_id: currentId,
    run_id: source.record.run_id, failed_for_llmops: null, warn_for_reflect: null, attachment: null,
  };
}
