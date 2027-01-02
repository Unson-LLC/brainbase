import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { assertValidJudgmentDAG, type JudgmentDAG } from './judgment-dag-core.js';
import {
  computeJudgmentDAGRunArtifactId, JudgmentDAGArtifactError, loadJudgmentDAGRunArtifact,
  type JudgmentDAGRunArtifactId,
} from './judgment-dag-artifact-store.js';
import {
  createJudgmentDAGOutcomeAttachment, createJudgmentDAGEvaluationEventSet, evaluateJudgmentDAGVersions,
  JudgmentDAGReplayEvaluationError, replayJudgmentDAGRun, type JudgmentDAGOutcomeAttachment,
  type JudgmentDAGRunArtifactReference, type JudgmentDAGEvaluationCriterion,
  type JudgmentDAGEvaluationEventSet, type JudgmentDAGEvaluationEvent, type JudgmentDAGEvaluationRun,
} from './judgment-dag-replay-evaluation.js';
import {
  createFactoryStallJudgmentDAGRunners, factoryStallPreviousArtifactId, factoryStallCliResult,
  isFactoryStallHistoryDAG, factorySourceErrorClassifier, FACTORY_STALL_RECOVERY_DAG,
} from './factory-stall-judgment-dag.js';

const require = createRequire(import.meta.url);
const standardSuite = require('../contracts/judgment-dag/criteria/factory-stall-v1.json') as
  typeof import('../contracts/judgment-dag/criteria/factory-stall-v1.json');
const goldenSuiteV2 = require('../contracts/judgment-dag/criteria/factory-stall-v2.json') as
  typeof import('../contracts/judgment-dag/criteria/factory-stall-v2.json');

const CUT = 'resource.authority_and_branch_cut';
const TOP = 'decision.select_top_bottleneck';
const STALL = 'judgment.detect_repeated_stall';
const CARD = 'execution.owner_lv3_card';
const CORE = [STALL, TOP, CUT] as const;
const SLA = standardSuite.sla_minutes;
const CAP = standardSuite.unresolved_cap_minutes;
const RESOLVED = 'stall_resolved_within_2h';
const OWNER = 'owner_intervention_required';
const FALSE_ESC = 'false_escalation';
const TIME = 'time_to_unblock_minutes';
const COMPOSITE = 'factory_stall_composite_score';
const aliasSource = 'dec_branch_cut_policy';
const outcomeResponseVersion = 'factory-stall-dag.outcome-attachment.v1' as const;
const artifactId = z.custom<JudgmentDAGRunArtifactId>(
  value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value),
);
const nonempty = z.string().min(1);
const booleans = z.enum(['stall_resolved_within_2h', 'false_escalation', 'owner_intervention_required']);
const metric = z.union([
  z.strictObject({ metric_id: booleans, value: z.boolean() }),
  z.strictObject({ metric_id: z.literal('time_to_unblock_minutes'), value: z.number().nonnegative() }),
]);
const scope = z.discriminatedUnion('scope', [
  z.strictObject({ scope: z.literal('run') }),
  z.strictObject({ scope: z.literal('node'), node_id: nonempty }),
]);
// Validate the metric and the scope independently while rejecting surplus keys.
const observation = z.strictObject({
  metric_id: z.union([booleans, z.literal('time_to_unblock_minutes')]), value: z.union([z.boolean(), z.number()]),
  scope: z.enum(['run', 'node']), node_id: nonempty.optional(),
}).transform((item, ctx) => {
  const { metric_id, value, ...location } = item;
  const measured = metric.safeParse({ metric_id, value });
  const scoped = scope.safeParse(location);
  if (!measured.success || !scoped.success) {
    ctx.addIssue({ code: 'custom', message: 'invalid factory outcome metric, value or scope' });
    return z.NEVER;
  }
  return { ...measured.data, ...scoped.data };
});
const observations = z.array(observation).superRefine((items, ctx) => {
  const names = new Set(items.filter(row => row.scope === 'run').map(row => row.metric_id));
  if (names.size !== 4) ctx.addIssue({ code: 'custom', message: 'all four run metrics are required' });
});
const evaluatedObservations = z.array(z.strictObject({
  metric_id: z.literal(COMPOSITE), scope: z.literal('run'), value: z.number().min(0).max(1),
}).or(observation));

const storedAttachment = z.strictObject({
  attachment_version: z.literal('judgment-dag-outcome.v1'),
  attachment_id: artifactId,
  run_artifact_id: artifactId,
  run_id: nonempty,
  observations: z.array(z.unknown()),
});
const envelopeSchema = z.strictObject({
  schema_version: z.literal(outcomeResponseVersion),
  attachment_id: artifactId,
  run_artifact_id: artifactId,
  run_id: nonempty,
  source_run_artifact_id: artifactId.nullable(),
  failed_for_llmops: z.boolean(),
  warn_for_reflect: z.boolean(),
  attachment: storedAttachment,
  // Host epoch seconds when the binding was published. Bindings written before
  // this field existed have no time and are reported as legacy.
  attached_at: z.number().int().nonnegative().max(8.64e12).optional(),
});

function contract(message: string): never {
  throw new JudgmentDAGReplayEvaluationError('invalid_request', message);
}

function validated<S extends z.ZodType>(schema: S, value: unknown, label: string): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) contract(`${label}: ${result.error.issues.map(issue => issue.message).join('; ')}`);
  return result.data;
}

export async function requireFactoryStallArtifactRoot(root: string): Promise<void> {
  const details = await lstat(root);
  if (!details.isDirectory() || (details.mode & 0o777) !== 0o700) {
    throw new JudgmentDAGArtifactError('invalid_request', 'artifact root must be a directory with mode 0700');
  }
}

async function loadRun(root: string, id: string): Promise<JudgmentDAGRunArtifactReference> {
  const artifact_id = validated(artifactId, id, 'artifact ID');
  const record = await loadJudgmentDAGRunArtifact({ root, artifact_id });
  return { artifact_id, record };
}

function standardObservations(metrics: unknown) {
  const parsed = validated(observations, metrics, 'factory outcome');
  const run = new Map(parsed.filter(row => row.scope === 'run').map(row => [row.metric_id, row.value]));
  const minutes = Number(run.get(TIME));
  const resolved = run.get(RESOLVED) === true;
  if (resolved !== (minutes <= SLA)) contract('stall resolution and time_to_unblock_minutes contradict the SLA');
  for (const node of new Set(parsed.flatMap(row => row.scope === 'node' ? [row.node_id] : []))) {
    const entries = parsed.filter(row => row.scope === 'node' && row.node_id === node);
    const time = entries.find(row => row.metric_id === TIME);
    const resolution = entries.find(row => row.metric_id === RESOLVED);
    if (time && resolution && resolution.value !== (Number(time.value) <= SLA)) {
      contract(`node ${node} has inconsistent stall resolution and time`);
    }
  }
  const capped = Math.min(minutes, CAP);
  const weights = standardSuite.weights;
  const score = (run.get(OWNER) === false ? weights[OWNER] : 0) +
    (resolved ? weights[RESOLVED] : 0) + (run.get(FALSE_ESC) === false ? weights[FALSE_ESC] : 0) +
    weights[TIME] * (1 - capped / CAP);
  const normalized = parsed.map(row => row.metric_id === TIME ? { ...row, value: Math.min(row.value, CAP) } : row);
  normalized.sort((left, right) => {
    const a = JSON.stringify([left.scope, left.scope === 'node' ? left.node_id : '', left.metric_id]);
    const b = JSON.stringify([right.scope, right.scope === 'node' ? right.node_id : '', right.metric_id]);
    return a < b ? -1 : a === b ? 0 : 1;
  });
  return [...normalized, { metric_id: COMPOSITE, scope: 'run', value: Number(score.toFixed(6)) } as const];
}

function attach(run: JudgmentDAGRunArtifactReference, metrics: unknown): JudgmentDAGOutcomeAttachment {
  return createJudgmentDAGOutcomeAttachment({
    run_artifact_id: run.artifact_id, record: run.record, observations: standardObservations(metrics),
  });
}

function envelope(attachment: JudgmentDAGOutcomeAttachment, source: JudgmentDAGRunArtifactId | null) {
  const values = new Map(attachment.observations.filter(row => row.scope === 'run').map(row => [row.metric_id, row.value]));
  const failed = values.get(RESOLVED) === false || values.get(OWNER) === true;
  return {
    schema_version: outcomeResponseVersion,
    attachment_id: attachment.attachment_id,
    run_artifact_id: attachment.run_artifact_id,
    source_run_artifact_id: source,
    run_id: attachment.run_id,
    failed_for_llmops: failed,
    warn_for_reflect: !failed && values.get(FALSE_ESC) === true,
    attachment,
  };
}

async function outcomesDirectory(root: string, name: 'outcomes' | 'outcomes-by-run', create: boolean): Promise<string> {
  await requireFactoryStallArtifactRoot(root);
  const directory = join(root, name);
  if (create) {
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
  }
  const details = await lstat(directory);
  if (!details.isDirectory() || (details.mode & 0o777) !== 0o700) {
    throw new JudgmentDAGArtifactError('invalid_artifact', 'outcomes must be a directory with mode 0700');
  }
  return directory;
}

async function readOutcomeFile(file: string): Promise<string> {
  const details = await lstat(file);
  if (!details.isFile() || (details.mode & 0o777) !== 0o600) {
    throw new JudgmentDAGArtifactError('invalid_artifact', 'outcome must be a regular file with mode 0600');
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || (opened.mode & 0o777) !== 0o600) {
      throw new JudgmentDAGArtifactError('invalid_artifact', 'outcome must be a regular file with mode 0600');
    }
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

const runTime = z.object({
  observed_at: z.iso.datetime({ offset: true }), observed_at_epoch: z.number().nonnegative(),
  previous_run_artifact_id: artifactId.nullish(),
}).refine(value => Date.parse(value.observed_at) / 1000 === value.observed_at_epoch, 'inconsistent observation time');

const factoryObservationOf = z.object({ factory_observation: z.object({ factory_id: z.string() }) });
const runEntities = z.object({ entities: z.array(z.object({ entity_id: z.string() })) });
const runTop = z.object({ top_bottleneck: z.object({ affected_entity_ids: z.array(z.string()) }).nullable() });
const runObservations = z.object({
  observations: z.array(z.object({ entity_id: z.string(), output_delta: z.number().nullable() })),
});

// A slot change prevents a capacity comparison, but cannot explain away a
// measured transition from zero to active on the very same runner set.
// Require a single factory target and healthy primary sensors on both runs.
const recoveryInput = z.object({
  observed_at_epoch: z.number(), previous_run_artifact_id: artifactId.nullish(),
  entities: z.tuple([z.object({ entity_id: nonempty, entity_kind: z.literal('factory'),
    blocker_code: z.literal('FACTORY_RUNNING_ZERO_STOP_FILL') })]),
  factory_metrics: z.object({
    running_now: z.number().int().nonnegative(), enabled_slots: z.number().int().nonnegative(),
    stop_fill_active: z.boolean(), planned_maintenance: z.literal(false),
  }),
  factory_observation: z.object({
    factory_id: nonempty, producer: nonempty, maintenance_valid_until_epoch: z.number(),
    flow_map: z.object({ enabled_slots: z.number(), enabled_runner_digest: artifactId, source_url: nonempty }),
  }),
}).refine(input => {
  const { factory_id, producer, flow_map, maintenance_valid_until_epoch } = input.factory_observation;
  return factory_id === `factory:${producer}` && input.entities[0].entity_id === factory_id &&
    maintenance_valid_until_epoch > input.observed_at_epoch &&
    input.factory_metrics.enabled_slots === flow_map.enabled_slots &&
    input.factory_metrics.running_now <= flow_map.enabled_slots;
});

export function factorySlotRecovery(
  previous: JudgmentDAGRunArtifactReference, current: JudgmentDAGRunArtifactReference,
): number | null {
  const before = recoveryInput.safeParse(previous.record.input);
  const after = recoveryInput.safeParse(current.record.input);
  if (!before.success || !after.success) return null;
  const a = before.data, b = after.data;
  const from = a.factory_observation.flow_map, to = b.factory_observation.flow_map;
  if (b.previous_run_artifact_id !== previous.artifact_id || b.observed_at_epoch <= a.observed_at_epoch ||
      a.factory_observation.factory_id !== b.factory_observation.factory_id ||
      from.source_url !== to.source_url || from.enabled_runner_digest !== to.enabled_runner_digest ||
      from.enabled_slots === to.enabled_slots || a.factory_metrics.running_now !== 0 ||
      !a.factory_metrics.stop_fill_active || b.factory_metrics.running_now <= 0 || b.factory_metrics.stop_fill_active) return null;
  // Observation health includes Flow-map freshness and critical sensor errors.
  const start = factoryStallCliResult(previous).observation_health;
  const end = factoryStallCliResult(current).observation_health;
  if ((start !== 'OK_WITH_ACTIVE_STALL' && start !== 'DEGRADED_WITH_ACTIVE_STALL') ||
      (end !== 'OK' && end !== 'DEGRADED_AUXILIARY')) return null;
  return to.enabled_slots - from.enabled_slots;
}

/**
 * Runs from the factory observation path carry Flow-map provenance. When the
 * stall node could not compare the two running counts (another runner set,
 * stale or missing Flow-map), the outcome stays pending however much time has
 * passed, on every attach path.
 */
function incomparableFactoryObservation(
  previous: JudgmentDAGRunArtifactReference, current: JudgmentDAGRunArtifactReference,
): boolean {
  const factories = [previous, current].flatMap(run => {
    const parsed = factoryObservationOf.safeParse(run.record.input);
    return parsed.success ? [parsed.data.factory_observation.factory_id] : [];
  });
  if (factories.length === 0) return false;
  const stall = runObservations.safeParse(current.record.nodes.find(node => node.node_id === STALL)?.output);
  if (!stall.success) return true;
  return factories.some(id => (stall.data.observations.find(row => row.entity_id === id)?.output_delta ?? null) === null);
}

/**
 * Deltas the current run measured for the original run's targets against the
 * original run itself. A run measured without that baseline (a first tick) and
 * an entity that was not observed in the original run are not comparable, so
 * their first-observation zero cannot stand for a measured outcome.
 */
function comparableTargetDeltas(
  previous: JudgmentDAGRunArtifactReference, current: JudgmentDAGRunArtifactReference, baseline: string | null,
): number[] {
  if (baseline !== previous.artifact_id) return [];
  const observed = new Set(validated(runEntities, previous.record.input, 'previous run entities').entities
    .map(row => row.entity_id));
  const top = validated(runTop, previous.record.nodes.find(node => node.node_id === TOP)?.output,
    'previous top bottleneck').top_bottleneck;
  const targets = top ? new Set(top.affected_entity_ids.filter(id => observed.has(id))) : observed;
  return validated(runObservations, current.record.nodes.find(node => node.node_id === STALL)?.output,
    'current stall observations').observations
    .flatMap(row => targets.has(row.entity_id) && row.output_delta !== null ? [row.output_delta] : []);
}

function deriveOutcome(previous: JudgmentDAGRunArtifactReference, current: JudgmentDAGRunArtifactReference) {
  const before = validated(runTime, previous.record.input, 'previous run timestamp');
  const after = validated(runTime, current.record.input, 'current run timestamp');
  const elapsed = (after.observed_at_epoch - before.observed_at_epoch) / 60;
  if (current.artifact_id === previous.artifact_id || elapsed < 0 ||
      (after.previous_run_artifact_id && after.previous_run_artifact_id !== previous.artifact_id) ||
      !isFactoryStallHistoryDAG(previous.record.dag, current.record.dag)) {
    contract('current run must follow the previous artifact in the same DAG scope');
  }
  const slotRecovery = factorySlotRecovery(previous, current) !== null;
  if (!slotRecovery && incomparableFactoryObservation(previous, current)) return undefined;
  const planned = factoryStallCliResult(previous);
  const measured = factoryStallCliResult(current);
  // Elapsed time alone never settles an outcome. Only before/after primary
  // measurements of the original targets can resolve it or record a failure.
  const deltas = comparableTargetDeltas(previous, current, after.previous_run_artifact_id ?? null);
  if (!slotRecovery && deltas.length === 0) return undefined;
  const resolved = slotRecovery || (measured.evaluation.verdict === 'resolved' && deltas.some(value => value > 0));
  if (!resolved && elapsed <= SLA) return undefined;
  const cut = previous.record.nodes.find(node => node.node_id === CUT)?.output;
  const candidates = z.object({ allowed_branches: z.array(z.string()) }).safeParse(cut);
  const owner = planned.selected_branch === 'C_OWNER_LV3_CARD';
  const falseEscalation = owner && (planned.circuit_state !== 'TRIPPED' ||
    (candidates.success && candidates.data.allowed_branches.some(value => value === 'A_BYPASS_EXECUTION' ||
      value === 'B_CONSTRAINT_BREAK_PR')));
  const metrics = [
    { metric_id: RESOLVED, value: resolved && elapsed <= SLA },
    { metric_id: FALSE_ESC, value: falseEscalation },
    { metric_id: OWNER, value: owner || measured.evaluation.next_tick_escalation.force_escalate_to_lv3 },
    { metric_id: TIME, value: elapsed },
  ];
  const nodeMetrics = {
    [STALL]: [RESOLVED, FALSE_ESC, TIME], [TOP]: [RESOLVED, FALSE_ESC], [CUT]: [OWNER, FALSE_ESC, RESOLVED],
  } as const;
  return [
    ...metrics.map(row => ({ ...row, scope: 'run' })),
    ...CORE.flatMap(node_id => previous.record.nodes.some(node => node.node_id === node_id)
      ? metrics.filter(row => (nodeMetrics[node_id] as readonly string[]).includes(row.metric_id))
        .map(row => ({ ...row, scope: 'node', node_id }))
      : []),
  ];
}

type StoredEnvelope = z.infer<typeof envelopeSchema>;
async function readEnvelope(file: string): Promise<StoredEnvelope> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readOutcomeFile(file));
  } catch (error) {
    if (error instanceof SyntaxError) contract('stored outcome is not valid JSON');
    throw error;
  }
  const result = validated(envelopeSchema, raw, 'stored outcome');
  const expected = envelope({
    ...result.attachment,
    observations: validated(evaluatedObservations, result.attachment.observations, 'stored observations'),
  }, result.source_run_artifact_id);
  if (result.attachment_id !== expected.attachment_id || result.run_artifact_id !== expected.run_artifact_id ||
      result.run_id !== expected.run_id || result.failed_for_llmops !== expected.failed_for_llmops ||
      result.warn_for_reflect !== expected.warn_for_reflect) contract('stored outcome metadata differs from its attachment');
  return result;
}

export class FactoryStallOutcomeConflictError extends Error {
  constructor() { super('this run is already bound to a different outcome'); }
}

function checkedOutcome(run: JudgmentDAGRunArtifactReference, value: Omit<z.infer<typeof storedAttachment>, 'observations'> & { observations: readonly unknown[] }) {
  const supplied = validated(evaluatedObservations, value.observations, 'outcome observations');
  const primary = supplied.filter(row => row.metric_id !== COMPOSITE);
  const rebuilt = attach(run, primary);
  const suppliedScore = supplied.filter(row => row.metric_id === COMPOSITE);
  const score = rebuilt.observations.find(row => row.metric_id === COMPOSITE)?.value;
  if (suppliedScore.length > 1 || (suppliedScore.length === 1 && suppliedScore[0].value !== score)) {
    contract('outcome composite score does not match primary metrics');
  }
  const original = createJudgmentDAGOutcomeAttachment({
    run_artifact_id: run.artifact_id, record: run.record, observations: supplied,
  });
  if (original.attachment_id !== value.attachment_id || original.run_artifact_id !== value.run_artifact_id ||
      original.run_id !== value.run_id) {
    throw new JudgmentDAGReplayEvaluationError('outcome_mismatch', 'outcome identity does not bind to this run');
  }
  return rebuilt;
}

/** The binding repeats its content file, plus the time it was published. */
function sameBinding(binding: StoredEnvelope, content: StoredEnvelope): boolean {
  const { attached_at: _published, ...bound } = binding;
  return content.attached_at === undefined && isDeepStrictEqual(bound, content);
}

/**
 * Outcome publication and /correct sealing share one artifact-root lock.
 * Inside it, a binding is stamped with the host time and must be later than the
 * sealed upper bound; a sealed window therefore cannot gain a binding later.
 * Lock order: a caller that holds the factory-tick scope lock may take this
 * lock, never the reverse.
 */
const SEAL_DIRECTORY = 'correct-seal';
const SEAL_LOCK_WAIT_MS = 5000;
const PUBLISH_MARGIN_SEC = 30;
const hostEpoch = () => Math.floor(Date.now() / 1000);

export class FactoryStallSealError extends Error {
  constructor(readonly code: 'busy' | 'sealed', message: string) { super(message); }
}

async function sealDirectory(root: string): Promise<string> {
  await requireFactoryStallArtifactRoot(root);
  const directory = join(root, SEAL_DIRECTORY);
  await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const details = await lstat(directory);
  if (!details.isDirectory() || (details.mode & 0o777) !== 0o700) {
    throw new JudgmentDAGArtifactError('invalid_artifact', 'correct-seal must be a directory with mode 0700');
  }
  return directory;
}

async function readPrivate(file: string): Promise<string> {
  const details = await lstat(file);
  if (!details.isFile() || (details.mode & 0o777) !== 0o600) {
    throw new JudgmentDAGArtifactError('invalid_artifact', `${file} must be a regular file with mode 0600`);
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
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

/**
 * The lock is a sequence of generations. Holding generation g means having
 * created `lock.<g>` with link(2), which fails if the name exists, so each
 * generation has at most one holder. A contender may take g + 1 only when the
 * newest generation g is released (`released.<g>` exists) or its holder on this
 * host has exited. Nothing that names a holder is deleted or renamed while it
 * can matter, so recovering a dead holder never removes a live one, and the
 * record is written to a private temporary file before link publishes it, so a
 * holder that dies at any point leaves either no lock or a complete one.
 */
const lockHolder = z.strictObject({ pid: z.number().int().positive(), host: z.string(), token: z.string().uuid() });
const generationName = /^(lock|released)\.([1-9][0-9]{0,15})$/;
const lockTemporary = /^\.([1-9][0-9]*)\.[0-9a-f-]{36}\.lock\.tmp$/;

type LockState = { newest: number; locks: Set<number>; released: Set<number>; temporaries: string[] };

async function lockState(directory: string): Promise<LockState> {
  const state: LockState = { newest: 0, locks: new Set(), released: new Set(), temporaries: [] };
  for (const name of await readdir(directory)) {
    const match = generationName.exec(name);
    if (match) {
      const generation = Number(match[2]);
      (match[1] === 'lock' ? state.locks : state.released).add(generation);
      if (match[1] === 'lock') state.newest = Math.max(state.newest, generation);
    } else if (lockTemporary.test(name)) {
      state.temporaries.push(name);
    }
  }
  return state;
}

/** True when generation g may be followed: released, or held by an exited process on this host. */
async function generationFree(directory: string, state: LockState, generation: number): Promise<boolean> {
  if (generation === 0 || state.released.has(generation)) return true;
  let holder: unknown;
  try {
    holder = JSON.parse(await readPrivate(join(directory, `lock.${generation}`)));
  } catch (error) {
    // Collected by a later holder: a newer generation exists, and link or the recheck settles it.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    if (error instanceof SyntaxError) {
      throw new JudgmentDAGArtifactError('invalid_artifact', `correct-seal lock.${generation} is not a lock record`);
    }
    throw error;
  }
  const parsed = lockHolder.safeParse(holder);
  if (!parsed.success) throw new JudgmentDAGArtifactError('invalid_artifact', `correct-seal lock.${generation} is not a lock record`);
  return parsed.data.host === hostname() && !processAlive(parsed.data.pid);
}

async function markReleased(directory: string, generation: number): Promise<void> {
  const handle = await open(join(directory, `released.${generation}`), 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EEXIST') return null;
    throw error;
  });
  await handle?.close();
}

/** Drop generations below the newest and temporaries of exited writers; the newest generation always stays. */
async function collectLockGarbage(directory: string, keep: number): Promise<void> {
  const state = await lockState(directory);
  const newest = Math.max(state.newest, keep);
  for (const generation of [...state.locks, ...state.released]) {
    if (generation >= newest) continue;
    await unlink(join(directory, `released.${generation}`)).catch(() => undefined);
    await unlink(join(directory, `lock.${generation}`)).catch(() => undefined);
  }
  for (const name of state.temporaries) {
    const pid = Number(lockTemporary.exec(name)![1]);
    if (pid !== process.pid && !processAlive(pid)) await unlink(join(directory, name)).catch(() => undefined);
  }
}

async function acquireSealLock(directory: string): Promise<number> {
  const record = JSON.stringify({ pid: process.pid, host: hostname(), token: randomUUID() });
  const temporary = join(directory, `.${process.pid}.${randomUUID()}.lock.tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(record, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    const deadline = Date.now() + SEAL_LOCK_WAIT_MS;
    for (;;) {
      const state = await lockState(directory);
      if (await generationFree(directory, state, state.newest)) {
        const generation = state.newest + 1;
        try {
          await link(temporary, join(directory, `lock.${generation}`));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          continue;
        }
        // A contender that read an old newest generation may create a name below the
        // current newest one (after garbage collection). Such a generation never holds.
        if ((await lockState(directory)).newest === generation) return generation;
        await markReleased(directory, generation);
        continue;
      }
      if (Date.now() >= deadline) throw new FactoryStallSealError('busy', 'another publisher or committer holds the artifact-root lock');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

async function withSealLock<T>(root: string, work: (directory: string) => Promise<T>): Promise<T> {
  const directory = await sealDirectory(root);
  const generation = await acquireSealLock(directory);
  try {
    return await work(directory);
  } finally {
    await markReleased(directory, generation);
    await collectLockGarbage(directory, generation).catch(() => undefined);
  }
}

/** The sealed upper bound is one integer; absent means nothing has been sealed. */
async function readSealedUntil(directory: string): Promise<number | null> {
  let text: string;
  try {
    text = await readPrivate(join(directory, 'sealed_until'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!/^(0|[1-9][0-9]{0,12})\n$/.test(text)) {
    throw new JudgmentDAGArtifactError('invalid_artifact', 'sealed_until is not a single epoch-second value');
  }
  return Number(text);
}

async function writeSealedUntil(directory: string, value: number): Promise<void> {
  const tempfile = join(directory, `.${randomUUID()}.sealed.tmp`);
  const handle = await open(tempfile, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(`${value}\n`, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tempfile, join(directory, 'sealed_until'));
  } catch (error) {
    await unlink(tempfile).catch(() => undefined);
    throw error;
  }
  const folder = await open(directory, constants.O_RDONLY);
  try {
    await folder.sync();
  } finally {
    await folder.close();
  }
}

async function publishBinding(root: string, directory: string, binding: string, content: StoredEnvelope): Promise<void> {
  await withSealLock(root, async seal => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const attached_at = hostEpoch();
      const sealed = await readSealedUntil(seal);
      if (sealed !== null && attached_at <= sealed) {
        // Never move the time forward: a sealed window must not gain a binding.
        throw new FactoryStallSealError('sealed', `host time ${attached_at} is not after the sealed bound ${sealed}`);
      }
      const tempfile = join(directory, `.${randomUUID()}.binding.tmp`);
      const handle = await open(tempfile, 'wx', 0o600);
      try {
        try {
          await handle.writeFile(`${JSON.stringify({ ...content, attached_at })}\n`, 'utf8');
          await handle.sync();
        } finally {
          await handle.close();
        }
        const now = hostEpoch();
        if (now < attached_at || now - attached_at > PUBLISH_MARGIN_SEC) continue;
        await link(tempfile, binding);
        return;
      } finally {
        await unlink(tempfile).catch(() => undefined);
      }
    }
    throw new JudgmentDAGArtifactError('storage_io_error', 'host clock moved while publishing the outcome binding');
  });
}

export async function attachFactoryStallOutcome(
  root: string, id: string, input: { metrics: unknown } | { fromRun: string },
) {
  await requireFactoryStallArtifactRoot(root);
  const run = await loadRun(root, id);
  const source = 'fromRun' in input ? await loadRun(root, input.fromRun) : undefined;
  const metrics = 'metrics' in input ? input.metrics : deriveOutcome(run, source!);
  if (source && metrics === undefined) {
    return {
      schema_version: outcomeResponseVersion, status: 'pending' as const, attachment_id: null,
      run_artifact_id: run.artifact_id, source_run_artifact_id: source.artifact_id, run_id: run.record.run_id,
      failed_for_llmops: null, warn_for_reflect: null, attachment: null,
    };
  }
  const result = envelope(attach(run, metrics), source?.artifact_id ?? null);
  const directory = await outcomesDirectory(root, 'outcomes', true);
  const index = await outcomesDirectory(root, 'outcomes-by-run', true);
  const content = join(directory, `${result.attachment_id.slice(7)}.json`);
  const binding = join(index, `${run.artifact_id.slice(7)}.json`);
  const existing = async () => {
    const previous = await readEnvelope(binding);
    checkedOutcome(run, previous.attachment);
    if (previous.attachment_id !== result.attachment_id) throw new FactoryStallOutcomeConflictError();
    const original = await readEnvelope(content);
    if (!sameBinding(previous, original)) contract('outcome index does not match content');
    return { ...previous, status: 'existing' as const };
  };
  try {
    return await existing();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const tempfile = join(directory, `.${randomUUID()}.tmp`);
  const handle = await open(tempfile, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(`${JSON.stringify(result)}
`, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(tempfile, content);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const original = await readEnvelope(content);
      checkedOutcome(run, original.attachment);
      if (original.attachment_id !== result.attachment_id) contract('outcome content address is inconsistent');
    }
    try {
      // This single atomic operation chooses the immutable binding for the run.
      await publishBinding(root, index, binding, await readEnvelope(content));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        return await existing();
      } catch (bindingError) {
        if (bindingError instanceof FactoryStallOutcomeConflictError) {
          await unlink(content).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
        }
        throw bindingError;
      }
    }
    return { ...await readEnvelope(binding), status: 'created' as const };
  } finally {
    await unlink(tempfile);
  }
}

const candidateOutcomes = z.record(artifactId, storedAttachment);
const sinceSchema = z.iso.datetime({ offset: true });
export function factoryStallSince(since?: string): number | null {
  if (since === undefined) return null;
  return Date.parse(validated(sinceSchema, since, '--since must be an ISO-8601 timestamp with timezone')) / 1000;
}

// Closures exist only in factory-tick output. Never infer them from an absent binding.
async function readClosures(path: string, unbound: Set<JudgmentDAGRunArtifactId>) {
  const closed = new Map<JudgmentDAGRunArtifactId, string>();
  const tickSchema = z.object({
    status: nonempty, outcome: z.unknown().optional(),
    source_artifact_id_before: artifactId.nullish(), artifact_id: artifactId.nullish(),
  });
  const closure = z.object({
    schema_version: z.literal('factory-stall-dag.outcome-closure.v1'),
    status: z.string().regex(/^(closed|expired)_.+$/),
    comparable: z.literal(false), attachment_id: z.null(), run_artifact_id: artifactId, source_run_artifact_id: artifactId,
  });
  for (const line of (await readFile(path, 'utf8')).split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const tick = validated(tickSchema, row?.out ?? row, 'factory tick');
    if (!/^(closed|expired)_/.test(tick.status)) continue;
    const outcome = validated(closure, tick.outcome, 'factory tick closure');
    const id = outcome.run_artifact_id;
    if (tick.source_artifact_id_before !== id || tick.artifact_id !== outcome.source_run_artifact_id ||
        outcome.status !== tick.status || (closed.has(id) && closed.get(id) !== tick.status)) {
      contract('conflicting factory tick closure');
    }
    if (unbound.has(id)) closed.set(id, tick.status);
  }
  const byStatus = new Map<string, number>();
  for (const status of closed.values()) byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
  return { count: closed.size, by_status: Object.fromEntries(byStatus) };
}

async function artifactIds(directory: string): Promise<JudgmentDAGRunArtifactId[]> {
  return (await readdir(directory)).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).sort()
    .map(name => `sha256:${name.slice(0, -5)}` as const);
}

// Reporting inventories unbound runs as well. Candidate evidence and sealed
// windows still require each requested ID to have a verified binding.
async function readBaselines(
  root: string, selection: string, since?: string, inventory?: { dag: JudgmentDAG; tickLog?: string },
) {
  const sinceEpoch = factoryStallSince(since);
  await requireFactoryStallArtifactRoot(root);
  const isIds = selection.startsWith('sha256:') || selection.includes(',');
  const indexPath = join(root, 'outcomes-by-run');
  if (!isIds && ![resolve(root), resolve(indexPath)].includes(resolve(selection))) {
    contract('--baseline-artifacts directory must be the artifact root or its outcomes-by-run directory');
  }
  const index = await outcomesDirectory(root, 'outcomes-by-run', false).catch((error: NodeJS.ErrnoException) => {
    if (inventory && error.code === 'ENOENT') return null;
    throw error;
  });
  const bound = new Set(inventory && index ? await artifactIds(index) : []);
  let ids: JudgmentDAGRunArtifactId[];
  if (isIds) {
    ids = validated(z.array(artifactId).nonempty(), selection.split(','), 'baseline-artifacts');
  } else {
    const directory = join(root, 'artifacts');
    const details = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (details && !details.isDirectory()) contract('artifacts must be a directory');
    // Include orphaned bindings so a missing run still raises an integrity error.
    ids = [...bound, ...(details ? await artifactIds(directory) : [])];
  }
  const classify = inventory && factorySourceErrorClassifier(inventory.dag);
  const unbound = new Set<JudgmentDAGRunArtifactId>();
  let irrelevant_error_count = 0;
  let irrelevant_only_count = 0;
  const baselines: JudgmentDAGEvaluationRun[] = [];
  for (const id of new Set(ids)) {
    const run = await loadRun(root, id);
    if (!isIds && !bound.has(id) && run.record.dag.id !== 'factory-stall-recovery') continue;
    const observed = validated(runTime, run.record.input, 'baseline observed_at');
    if (sinceEpoch !== null && observed.observed_at_epoch < sinceEpoch) continue;
    const classes = classify?.(run.record.input);
    if (classes?.irrelevant) {
      irrelevant_error_count += classes.irrelevant;
      if (!classes.critical && !classes.unknown) irrelevant_only_count++;
    }
    if (inventory && !bound.has(id)) {
      unbound.add(id);
      continue;
    }
    if (!index) contract('missing outcome index');
    const saved = await readEnvelope(join(index, `${id.slice(7)}.json`));
    const outcome = checkedOutcome(run, saved.attachment);
    const content = await outcomesDirectory(root, 'outcomes', false);
    const original = await readEnvelope(join(content, `${saved.attachment_id.slice(7)}.json`));
    if (!sameBinding(saved, original)) contract('outcome index does not match content');
    baselines.push({ ...run, outcome });
  }
  const observation_counts = {
    irrelevant_error_count, irrelevant_only_count, unevaluated_count: unbound.size,
    closed_unevaluated: inventory?.tickLog ? await readClosures(inventory.tickLog, unbound) : null,
  };
  return { baselines, observation_counts };
}

export function factoryStallCandidateReplayId(id: JudgmentDAGRunArtifactId): string {
  return `factory-stall-candidate-${id.slice(7)}`;
}

function recordedPlan(run: JudgmentDAGEvaluationRun) {
  const selected = run.record.nodes.find(node => node.node_id === CUT || node.node_id === aliasSource);
  const chosen = run.record.nodes.find(node => node.node_id === TOP);
  const cut = z.object({ selected_branch: z.string().nullable() }).safeParse(selected?.output);
  const top = z.object({
    top_bottleneck: z.object({ blocker_code: nonempty, affected_entity_ids: z.array(nonempty) }).nullable(),
  }).safeParse(chosen?.output);
  return { selected_branch: cut.data?.selected_branch ?? null, top_bottleneck: top.data?.top_bottleneck ?? null };
}

/** Candidate evidence is keyed by baseline ID, and bound to the replay's content ID. */
export async function replayFactoryStallEvaluation(
  root: string, selection: string, candidate: unknown,
  options: { candidateEvidence?: unknown; since?: string; criterion?: unknown } = {},
) {
  return (await replayFactoryStallWithCounts(root, selection, candidate, options)).eventSet;
}

export async function replayFactoryStallWithCounts(
  root: string, selection: string, candidate: unknown,
  options: { candidateEvidence?: unknown; since?: string; criterion?: unknown; tickLog?: string } = {},
) {
  assertValidJudgmentDAG(candidate);
  const dag: JudgmentDAG = candidate;
  const supplied = options.candidateEvidence === undefined ? undefined :
    validated(candidateOutcomes, options.candidateEvidence, 'candidate-outcomes');
  const suite = options.criterion === undefined ? null : criteria(options.criterion).suite;
  const eventIds = new Map(Object.entries(suite?.golden_artifacts ?? {}).map(([eventId, id]) => [id, eventId]));
  const { baselines, observation_counts } = await readBaselines(root, selection, options.since, { dag, tickLog: options.tickLog });
  if (supplied && baselines.some(baseline => !Object.hasOwn(supplied, baseline.artifact_id))) {
    contract('candidate-outcomes must cover the filtered baseline artifacts');
  }
  const events: JudgmentDAGEvaluationEvent[] = [];
  for (const baseline of baselines) {
    const id = baseline.artifact_id;
    const baseScope = baseline.record.dag.nodes[0].scope;
    const scopesMatch = dag.nodes.every(node => node.scope.type === baseScope.type && node.scope.id === baseScope.id);
    if (dag.id !== 'factory-stall-recovery' || baseline.record.dag.id !== dag.id || !scopesMatch) {
      contract('candidate must use the factory-stall contract and baseline scope');
    }
    const previousId = factoryStallPreviousArtifactId(baseline.record.input);
    const previous = previousId ? await loadRun(root, previousId) : undefined;
    const replay = await replayJudgmentDAGRun({
      source: baseline, replay_run_id: factoryStallCandidateReplayId(id), mode: 'candidate',
      candidate_dag: dag, runners: createFactoryStallJudgmentDAGRunners(previous, previous?.record.dag),
    });
    const current = { artifact_id: computeJudgmentDAGRunArtifactId(replay.record), record: replay.record };
    const candidateOutcome = supplied ? checkedOutcome(current, supplied[id]) :
      (await readBaselines(root, current.artifact_id)).baselines[0]?.outcome;
    if (!candidateOutcome) contract('candidate requires an observed outcome bound to its replay artifact');
    events.push({
      event_id: eventIds.get(id) ?? id,
      baseline,
      candidate: { ...current, outcome: candidateOutcome },
    });
  }
  return { eventSet: events.length ? createJudgmentDAGEvaluationEventSet({ events }) : null, observation_counts };
}

const criterionSchema = z.strictObject({
  criterion_id: nonempty, goal: nonempty, metric_id: nonempty,
  scoring: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('numeric'), direction: z.enum(['higher_is_better', 'lower_is_better']) }),
    z.strictObject({ kind: z.literal('pass_fail'), operator: z.enum(['eq', 'gte', 'lte']), target: z.union([z.boolean(), z.number()]) }),
  ]),
});
const eventSetSchema = z.object({
  event_set_version: z.literal('judgment-dag-evaluation-event-set.v1'),
  event_set_id: artifactId, event_ids: z.array(nonempty),
  events: z.array(z.object({
    event_id: nonempty,
    baseline: z.object({ artifact_id: artifactId, record: z.object({}).passthrough(), outcome: storedAttachment }),
    candidate: z.object({ artifact_id: artifactId, record: z.object({}).passthrough(), outcome: storedAttachment }),
  })).nonempty(),
});

const EPSILON = 1e-12;
const suiteSchema = z.strictObject({
  schema_version: z.literal('factory-stall-dag.criterion-suite.v1'),
  suite_id: z.enum([standardSuite.suite_id, goldenSuiteV2.suite_id]),
  weights: z.object({
    [OWNER]: z.literal(standardSuite.weights[OWNER]), [RESOLVED]: z.literal(standardSuite.weights[RESOLVED]),
    [FALSE_ESC]: z.literal(standardSuite.weights[FALSE_ESC]), [TIME]: z.literal(standardSuite.weights[TIME]),
  }).strict(),
  sla_minutes: z.literal(SLA),
  unresolved_cap_minutes: z.literal(CAP),
  criteria: z.array(criterionSchema).length(5),
  min_events: z.union([z.literal(3), z.literal(5)]).default(3),
  mandatory_golden_event_ids: z.array(nonempty).min(3).default(standardSuite.mandatory_golden_event_ids),
  golden_artifacts: z.record(nonempty, artifactId).optional(),
}).superRefine((suite, ctx) => {
  const ids = new Set(suite.mandatory_golden_event_ids);
  const bindings = Object.entries(suite.golden_artifacts ?? {});
  if (ids.size !== suite.mandatory_golden_event_ids.length ||
      new Set(bindings.map(([, id]) => id)).size !== bindings.length ||
      bindings.some(([eventId]) => !ids.has(eventId))) {
    ctx.addIssue({ code: 'custom', message: 'golden event IDs and artifact bindings must be unique and declared' });
  }
  if (suite.suite_id === goldenSuiteV2.suite_id && goldenSuiteV2.mandatory_golden_event_ids.some(id => !ids.has(id))) {
    ctx.addIssue({ code: 'custom', message: 'v2 criterion suite must require every v2 golden event' });
  }
});

function criteria(input: unknown) {
  if (typeof input === 'object' && input !== null && 'criteria' in input) {
    const suite = validated(suiteSchema, input, 'criterion suite');
    if (!isDeepStrictEqual(suite.criteria.map(item => [item.criterion_id, item.metric_id, item.scoring]),
      standardSuite.criteria.map(item => [item.criterion_id, item.metric_id, item.scoring]))) {
      contract('criterion suite must contain the official five criteria in order');
    }
    return { list: suite.criteria, suite };
  }
  return { list: [validated(criterionSchema, input, 'criterion')], suite: null };
}

function failed(row: JudgmentDAGOutcomeAttachment['observations'][number]) {
  return (row.metric_id === OWNER && row.value === true) || (row.metric_id === RESOLVED && row.value === false);
}

function summarize(baselines: readonly JudgmentDAGEvaluationRun[]) {
  const failures = [];
  const warnings = [];
  let resolvedCount = 0;
  let ownerCount = 0;
  let escalationCount = 0;
  let minutes = 0;
  for (const run of baselines) {
    const observations = run.outcome.observations;
    const values = new Map(observations.filter(row => row.scope === 'run').map(row => [row.metric_id, row.value]));
    resolvedCount += Number(values.get(RESOLVED) === true);
    ownerCount += Number(values.get(OWNER) === true);
    escalationCount += Number(values.get(FALSE_ESC) === true);
    minutes += Number(values.get(TIME));
    const plan = recordedPlan(run);
    const when = validated(runTime, run.record.input, 'observed_at');
    const metadata = {
      artifact_id: run.artifact_id,
      attachment_id: run.outcome.attachment_id,
      run_id: run.record.run_id,
      observed_at: when.observed_at,
      blocker_code: plan.top_bottleneck?.blocker_code ?? null,
      selected_branch: plan.selected_branch,
    };
    const reasons = [];
    if (values.get(OWNER) === true) reasons.push(OWNER);
    if (values.get(RESOLVED) === false) reasons.push('stall_resolved_not_within_2h');
    if (reasons.length) {
      const nodes = [...new Set(observations.flatMap(row => row.scope === 'node' && row.node_id && failed(row) ? [row.node_id] : []))].sort();
      failures.push({
        ...metadata,
        failed_node_ids: nodes.length ? nodes : run.record.nodes.some(node => node.node_id === CUT) ? [CUT] : [],
        failure_reasons: reasons,
      });
    } else if (values.get(FALSE_ESC) === true) {
      warnings.push({ ...metadata, warn_for_reflect: true });
    }
  }
  const n = baselines.length;
  return {
    summary_metrics: {
      evaluated_count: n, failure_count: failures.length, warning_count: warnings.length,
      stall_resolved_within_2h: resolvedCount, false_escalation: escalationCount,
      owner_intervention_required: ownerCount, time_to_unblock_minutes: n ? minutes / n : null,
    },
    failures, warnings,
  };
}

function promotionBoundary(events: readonly JudgmentDAGEvaluationEvent[]) {
  const protectedNodes = new Set<string>();
  for (const event of events) {
    const before = new Map(event.baseline.record.dag.nodes.map(node => [node.id, node]));
    const after = new Map(event.candidate.record.dag.nodes.map(node => [node.id, node]));
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const left = before.get(id);
      const right = after.get(id);
      if (!isDeepStrictEqual(left?.authority, right?.authority) ||
          ((left?.layer === 'resource' || right?.layer === 'resource' || id === CARD) &&
            !isDeepStrictEqual(left, right))) protectedNodes.add(id);
    }
    const gateEdges = (run: JudgmentDAGEvaluationRun) =>
      run.record.dag.edges.filter(edge => [CUT, CARD].includes(edge.from) || [CUT, CARD].includes(edge.to))
        .map(edge => JSON.stringify(edge)).sort();
    if (!isDeepStrictEqual(gateEdges(event.baseline), gateEdges(event.candidate))) protectedNodes.add(CUT);
    const oldPlan = recordedPlan(event.baseline);
    const newPlan = recordedPlan(event.candidate);
    const sameBlocker = oldPlan.top_bottleneck?.blocker_code === newPlan.top_bottleneck?.blocker_code;
    const changedOwnerGate = (oldPlan.selected_branch === 'C_OWNER_LV3_CARD') !==
      (newPlan.selected_branch === 'C_OWNER_LV3_CARD');
    if (changedOwnerGate || (sameBlocker && oldPlan.selected_branch && newPlan.selected_branch &&
        oldPlan.selected_branch !== newPlan.selected_branch)) protectedNodes.add(CUT);
  }
  const requires = protectedNodes.size > 0;
  return {
    requires_lv3_approval: requires,
    changed_node_ids: [...protectedNodes].sort(),
    required_labels: requires ? ['no-automerge', 'requires-lv3-owner-approval'] : [],
  };
}

function renameBaseline(run: JudgmentDAGEvaluationRun): JudgmentDAGEvaluationRun {
  const rename = (id: string) => id === aliasSource ? CUT : id;
  if (!run.record.dag.nodes.some(node => node.id === aliasSource)) return run;
  if (run.record.dag.nodes.some(node => node.id === CUT)) contract('node alias would collide with the official branch node');
  const record = {
    ...run.record,
    dag: {
      ...run.record.dag,
      nodes: run.record.dag.nodes.map(node => ({ ...node, id: rename(node.id), depends_on: node.depends_on.map(rename) })),
      edges: run.record.dag.edges.map(edge => ({ ...edge, from: rename(edge.from), to: rename(edge.to) })),
    },
    execution_order: run.record.execution_order.map(rename),
    nodes: run.record.nodes.map(node => ({
      ...node, node_id: rename(node.node_id),
      dependency_outputs: node.dependency_outputs.map(entry => ({ ...entry, node_id: rename(entry.node_id) })),
    })),
  };
  const artifact_id = computeJudgmentDAGRunArtifactId(record);
  const outcome = createJudgmentDAGOutcomeAttachment({
    run_artifact_id: artifact_id, record,
    observations: run.outcome.observations.map(row => row.node_id ? { ...row, node_id: rename(row.node_id) } : row),
  });
  return { artifact_id, record, outcome };
}

function normalizeEventRun(run: JudgmentDAGEvaluationRun): JudgmentDAGEvaluationRun {
  return { ...run, outcome: checkedOutcome(run, run.outcome) };
}

function verifiedEvaluationEventSet(eventSet: unknown): JudgmentDAGEvaluationEventSet | null {
  if (eventSet === null) return null;
  validated(eventSetSchema, eventSet, 'event set');
  const supplied = eventSet as JudgmentDAGEvaluationEventSet;
  const verified = createJudgmentDAGEvaluationEventSet({ events: supplied.events });
  if (verified.event_set_id !== supplied.event_set_id || !isDeepStrictEqual(verified.event_ids, supplied.event_ids)) {
    contract('evaluation event set identity is invalid');
  }
  return verified;
}

function observedAt(event: JudgmentDAGEvaluationEvent) {
  return validated(runTime, event.baseline.record.input, 'baseline observed_at').observed_at_epoch;
}

function compareEvaluationEvents(eventSet: JudgmentDAGEvaluationEventSet, criterion: JudgmentDAGEvaluationCriterion) {
  const comparison = evaluateJudgmentDAGVersions({ event_set: eventSet, criterion });
  const direction = criterion.scoring.kind === 'numeric' && criterion.scoring.direction === 'lower_is_better' ? -1 : 1;
  const delta = direction * comparison.overall.delta || 0;
  if (!Number.isFinite(delta)) throw new JudgmentDAGReplayEvaluationError('invalid_score', 'overall score overflow');
  return { comparison, direction, delta };
}

function missingNodeObservations(baseline: JudgmentDAGEvaluationRun, candidate: JudgmentDAGEvaluationRun) {
  const observed = new Set(candidate.outcome.observations.filter(row => row.scope === 'node')
    .map(row => nodeMetricKey(row.node_id!, row.metric_id)));
  return baseline.outcome.observations.filter(row => row.scope === 'node' &&
    !observed.has(nodeMetricKey(row.node_id!, row.metric_id)));
}

function nodeMetricKey(nodeId: string, metricId: string) {
  return JSON.stringify([nodeId, metricId]);
}

const calibrationMetrics = new Map<string, readonly string[]>([
  [STALL, [RESOLVED, FALSE_ESC, TIME]],
  [TOP, [RESOLVED, FALSE_ESC]],
  [CUT, [OWNER, FALSE_ESC, RESOLVED]],
  ['execution.autonomous_action', [RESOLVED, TIME]],
  [CARD, [FALSE_ESC, OWNER]],
]);

// The caller must obtain this pin from the same trusted source used by CI.
const calibrationPin = z.strictObject({
  event_set_id: artifactId,
  baseline_dag_version: nonempty,
  candidate_dag_version: nonempty,
  case_3b_event_id: nonempty,
  min_events: z.union([z.literal(3), z.literal(5)]),
  since: sinceSchema,
  until: sinceSchema,
});

export interface FactoryStallReportComparison {
  eventSet: unknown;
  trustedPin: z.input<typeof calibrationPin>;
}

type CalibrationReason = 'COMPARISON_UNAVAILABLE' | 'INSUFFICIENT_EVENTS' | 'MISSING_GOLDEN_EVENTS' |
  'MISSING_REQUIRED_NODE_CALIBRATION';

function reportNodeCalibration(since: string | undefined, comparison?: FactoryStallReportComparison) {
  const unavailable = (reason: CalibrationReason, scope: {
    event_set_id: JudgmentDAGRunArtifactId | null;
    event_ids: string[];
    baseline_dag_version: string | null;
    candidate_dag_version: string | null;
    since: string | null;
    until: string | null;
  }) => ({ regression_count: null, disappeared_count: null, coverage_drop_count: null, reason, scope });
  if (!comparison) return unavailable('COMPARISON_UNAVAILABLE', {
    event_set_id: null, event_ids: [], baseline_dag_version: null, candidate_dag_version: null,
    since: since ?? null, until: null,
  });

  const pin = validated(calibrationPin, comparison.trustedPin, 'trusted calibration pin');
  const lower = Date.parse(pin.since) / 1000;
  const upper = Date.parse(pin.until) / 1000;
  if (lower > upper || (since !== undefined && factoryStallSince(since) !== lower)) {
    contract('calibration comparison window does not match the report');
  }
  if (standardSuite.mandatory_golden_event_ids.includes(pin.case_3b_event_id)) {
    contract('Case 3-b must have a distinct event ID');
  }
  const verified = verifiedEvaluationEventSet(comparison.eventSet);
  if (verified?.event_set_id !== pin.event_set_id) {
    contract('calibration event set does not match trusted pin');
  }
  for (const { baseline, candidate } of verified.events) {
    if (baseline.record.dag.id !== 'factory-stall-recovery' || candidate.record.dag.id !== 'factory-stall-recovery' ||
        baseline.record.dag.version !== pin.baseline_dag_version || candidate.record.dag.version !== pin.candidate_dag_version) {
      contract('calibration DAG versions do not match trusted pin');
    }
  }
  const selected = verified.events.filter(event => {
    const epoch = observedAt(event);
    return epoch >= lower && epoch <= upper;
  });
  const scope = {
    event_set_id: pin.event_set_id, event_ids: selected.map(event => event.event_id),
    baseline_dag_version: pin.baseline_dag_version, candidate_dag_version: pin.candidate_dag_version,
    since: pin.since, until: pin.until,
  };
  if (selected.length < pin.min_events) return unavailable('INSUFFICIENT_EVENTS', scope);
  if ([...standardSuite.mandatory_golden_event_ids, pin.case_3b_event_id].some(id => !scope.event_ids.includes(id))) {
    return unavailable('MISSING_GOLDEN_EVENTS', scope);
  }
  if (selected.length !== verified.events.length) {
    contract('trusted calibration event set must already match the comparison window');
  }

  const events = selected.map(event => ({
    ...event, baseline: normalizeEventRun(event.baseline), candidate: normalizeEventRun(event.candidate),
  }));
  const eventSet = createJudgmentDAGEvaluationEventSet({ events });
  const comparable = new Set<string>();
  let regression_count = 0;
  let disappeared_count = 0;
  const coverageDrops = new Set<string>();
  for (const { baseline, candidate } of events) {
    for (const row of missingNodeObservations(baseline, candidate)) {
      if (calibrationMetrics.get(row.node_id!)?.includes(row.metric_id)) {
        coverageDrops.add(nodeMetricKey(row.node_id!, row.metric_id));
      }
    }
  }
  for (const criterion of criteria(standardSuite).list) {
    const { comparison: result, direction } = compareEvaluationEvents(eventSet, criterion);
    for (const node of result.node_calibration) {
      if (!calibrationMetrics.get(node.node_id)?.includes(criterion.metric_id)) continue;
      if (node.status === 'baseline_only') disappeared_count++;
      if (node.status !== 'comparable' || node.delta === null) continue;
      comparable.add(node.node_id);
      if (!Number.isFinite(node.delta)) throw new JudgmentDAGReplayEvaluationError('invalid_score', 'node score overflow');
      if (direction * node.delta < 0) regression_count++;
    }
  }
  const missingRequired = CORE.some(id => !comparable.has(id));
  return {
    regression_count: missingRequired ? null : regression_count,
    disappeared_count, coverage_drop_count: coverageDrops.size,
    reason: missingRequired ? 'MISSING_REQUIRED_NODE_CALIBRATION' as const : null, scope,
  };
}

export async function reportFactoryStallOutcomes(
  root: string, selection: string, inputCriterion: unknown, since?: string, comparison?: FactoryStallReportComparison,
  tickLog?: string,
) {
  criteria(inputCriterion);
  const { baselines, observation_counts } = await readBaselines(root, selection, since, { dag: FACTORY_STALL_RECOVERY_DAG, tickLog });
  return {
    schema_version: 'factory-stall-dag.eval-result.v1',
    passed: true, gate_verdict: 'REPORT_ONLY', since: since ?? null, overall_signed_delta: null,
    regressed_nodes: [], block_reasons: [], comparison: null, comparisons: [],
    authority_boundary_diff: promotionBoundary([]),
    node_calibration: reportNodeCalibration(since, comparison),
    observation_counts, ...summarize(baselines),
  };
}

export const FACTORY_STALL_ATTACHED_SETTLE_SEC = 120;
export const FACTORY_STALL_ATTACHED_INITIAL_SEC = 7 * 24 * 3600;
const epochSeconds = z.string().regex(/^(0|[1-9][0-9]{0,12})$/);
const attachedSinceSchema = z.union([z.literal('initial'), epochSeconds]);

/**
 * REPORT_ONLY failures for /correct, windowed by the time Brainbase published
 * each outcome binding: (watermark, until] with until = query time - 120 s,
 * ordered by (attached_at, artifact_id). The caller advances its watermark to
 * next_watermark only after its own run finishes. Bindings without a time are
 * counted; the initial window also lists them with legacy_untimed.
 */
export async function reportFactoryStallAttachedFailures(
  root: string, selection: string, inputCriterion: unknown, attachedSince: string,
  options: { until?: string; now?: number } = {},
) {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  criteria(inputCriterion);
  const since = validated(attachedSinceSchema, attachedSince, '--attached-since must be epoch seconds or initial');
  const watermark = since === 'initial' ? null : Number(since);
  if (!Number.isSafeInteger(now) || now < 0) contract('query time is invalid');
  const ceiling = now - FACTORY_STALL_ATTACHED_SETTLE_SEC;
  // A retry of an unfinished window passes that window's until so the range stays fixed.
  const until = options.until === undefined ? ceiling
    : Number(validated(epochSeconds, options.until, '--attached-until must be epoch seconds'));
  if (until > ceiling) contract('--attached-until must not be later than the query time minus the settle margin');
  if (watermark !== null && until <= watermark) {
    contract('attached window is empty or the host clock moved backward: until must be after the watermark');
  }
  await requireFactoryStallArtifactRoot(root);
  if (selection.startsWith('sha256:') || selection.includes(',') ||
      ![resolve(root), resolve(join(root, 'outcomes-by-run'))].includes(resolve(selection))) {
    contract('--attached-since requires --baseline-artifacts to be the artifact root or its outcomes-by-run directory');
  }
  const index = await outcomesDirectory(root, 'outcomes-by-run', false).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const names = index === null ? [] : (await readdir(index)).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).sort();
  const lower = watermark ?? until - FACTORY_STALL_ATTACHED_INITIAL_SEC;
  const timed: Array<{ id: JudgmentDAGRunArtifactId; attached_at: number }> = [];
  const legacy: JudgmentDAGRunArtifactId[] = [];
  let untimed_failure_count = 0;
  for (const name of names) {
    const saved = await readEnvelope(join(index!, name));
    const id = `sha256:${name.slice(0, -5)}` as const;
    if (saved.run_artifact_id !== id) contract('outcome index name does not match its run');
    // Every timed binding, failed or not, proves the clock had reached its time.
    if (saved.attached_at !== undefined && saved.attached_at > now) {
      contract('an outcome binding is newer than the query time: the host clock moved backward');
    }
    if (!saved.failed_for_llmops) continue;
    if (saved.attached_at === undefined) {
      untimed_failure_count++;
      if (watermark === null) legacy.push(id);
      continue;
    }
    if (saved.attached_at > lower && saved.attached_at <= until) timed.push({ id, attached_at: saved.attached_at });
  }
  timed.sort((a, b) => a.attached_at - b.attached_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const ordered = [...timed.map(row => row.id), ...legacy];
  const runs = ordered.length ? (await readBaselines(root, ordered.join(','))).baselines : [];
  const times = new Map(timed.map(row => [row.id, row.attached_at]));
  const failures = summarize(runs).failures.map(row => times.has(row.artifact_id)
    ? { ...row, attached_at: times.get(row.artifact_id)!, legacy_untimed: false }
    : { ...row, attached_at: null, legacy_untimed: true });
  if (failures.length !== ordered.length) contract('stored failure flags differ from their outcomes');
  return {
    schema_version: 'factory-stall-dag.attached-failures.v1' as const,
    passed: true, gate_verdict: 'REPORT_ONLY' as const,
    watermark, until, next_watermark: until,
    window: { after_exclusive: lower, until_inclusive: until, initial: watermark === null },
    untimed_failure_count, failure_count: failures.length, failures,
  };
}

const handledIds = z.array(artifactId).refine(ids => new Set(ids).size === ids.length, 'IDs must be unique');

/**
 * Seal a /correct window. Under the publication lock it queries the window
 * again, requires every failure to be in the handled IDs, and only then raises
 * the sealed upper bound to max(previous, until). It never lowers the bound.
 */
export async function sealFactoryStallAttachedWindow(
  root: string, selection: string, inputCriterion: unknown, attachedSince: string, handled: unknown,
  options: { until?: string; now?: () => number } = {},
) {
  const ids = new Set(validated(handledIds, handled, '--seal-handled-artifacts-json must be a JSON array of artifact IDs'));
  return withSealLock(root, async directory => {
    const previous = await readSealedUntil(directory);
    const report = await reportFactoryStallAttachedFailures(root, selection, inputCriterion, attachedSince, {
      until: options.until, now: (options.now ?? hostEpoch)(),
    });
    const unhandled = report.failures.filter(row => !ids.has(row.artifact_id)).map(row => row.artifact_id);
    if (unhandled.length) contract(`window has failures that were not handled: ${unhandled.join(',')}`);
    const sealed_until = Math.max(previous ?? 0, report.until);
    if (previous === null || sealed_until !== previous) await writeSealedUntil(directory, sealed_until);
    return { ...report, schema_version: 'factory-stall-dag.attached-seal.v1' as const, sealed_until, previous_sealed_until: previous };
  });
}

export function evaluateFactoryStallJudgmentDAG(
  eventSet: unknown, inputCriterion: unknown, options: { since?: string; nodeAliases?: unknown } = {},
) {
  const config = criteria(inputCriterion);
  const sinceEpoch = factoryStallSince(options.since);
  const alias = options.nodeAliases !== undefined;
  if (alias) validated(z.strictObject({ [aliasSource]: z.literal(CUT) }), options.nodeAliases, 'node aliases');
  const originals = (verifiedEvaluationEventSet(eventSet)?.events ?? []).filter(event => sinceEpoch === null ||
    observedAt(event) >= sinceEpoch);
  const prepared = originals.map(event => ({
    event_id: event.event_id, baseline: normalizeEventRun(event.baseline), candidate: normalizeEventRun(event.candidate),
  }));
  const events = prepared.map(event => ({
    ...event, baseline: alias ? renameBaseline(event.baseline) : event.baseline,
  }));
  const checked = events.length ? createJudgmentDAGEvaluationEventSet({ events }) : null;
  const regressions = new Set<string>();
  const reasons = new Set<string>();
  const comparable = new Set<string>();
  const comparisons = checked ? config.list.map(criterion => {
    const { comparison, direction, delta } = compareEvaluationEvents(checked, criterion);
    for (const node of comparison.node_calibration) {
      if (node.status !== 'comparable' || node.delta === null) continue;
      comparable.add(node.node_id);
      if (!Number.isFinite(node.delta)) throw new JudgmentDAGReplayEvaluationError('invalid_score', 'node score overflow');
      if (direction * node.delta < -EPSILON) regressions.add(node.node_id);
    }
    return { ...comparison, overall_signed_delta: delta };
  }) : [];
  const overall = comparisons.at(-1)?.overall_signed_delta ?? null;
  if (regressions.size) reasons.add('NODE_REGRESSION_BLOCKED');
  if (comparisons.some(row => row.overall_signed_delta < -EPSILON)) reasons.add('METRIC_REGRESSION_BLOCKED');
  if (config.suite) {
    if (events.length < config.suite.min_events) reasons.add('INSUFFICIENT_SAMPLE_SIZE');
    if (originals.length > 0 && originals.every(event =>
      isDeepStrictEqual(event.baseline.record.dag, event.candidate.record.dag))) reasons.add('IDENTICAL_DAG');

    const present = new Map(originals.map(event => [event.event_id, event.baseline.artifact_id]));
    const expectedArtifacts = new Map(Object.entries(config.suite.golden_artifacts ?? {}));
    if (config.suite.mandatory_golden_event_ids.some(id => {
      const expected = expectedArtifacts.get(id);
      return !present.has(id) || (expected !== undefined && present.get(id) !== expected);
    })) reasons.add('MISSING_GOLDEN_EVENTS');
    for (const { baseline, candidate } of events) {
      const before = new Map(baseline.outcome.observations.filter(row => row.scope === 'run').map(row => [row.metric_id, row.value]));
      const after = new Map(candidate.outcome.observations.filter(row => row.scope === 'run').map(row => [row.metric_id, row.value]));
      if ([OWNER, FALSE_ESC].some(metric => before.get(metric) === false && after.get(metric) === true)) {
        reasons.add('SAFETY_METRIC_REGRESSION_BLOCKED');
      }
      const realTime = Number(before.get(TIME));
      const timeLoss = Number(after.get(TIME)) - realTime;
      if (timeLoss > 15 && timeLoss > realTime * 0.25) reasons.add('EVENT_TAIL_REGRESSION_BLOCKED');
      const candidateNodes = new Set(candidate.record.nodes.map(node => node.node_id));
      const oldNodeMetrics = baseline.outcome.observations.filter(row => row.scope === 'node');
      for (const id of [...CORE, ...oldNodeMetrics.map(row => row.node_id!)]) {
        if (!candidateNodes.has(id)) reasons.add('NODE_DISAPPEARED_BLOCKED');
      }
      if (missingNodeObservations(baseline, candidate).length) reasons.add('NODE_OBSERVATION_COVERAGE_DROP');
    }
    if (CORE.some(id => !comparable.has(id))) reasons.add('MISSING_REQUIRED_NODE_CALIBRATION');
    const time = comparisons.find(row => row.criterion.metric_id === TIME)?.overall_signed_delta ?? 0;
    const boolTied = comparisons.filter(row => [OWNER, RESOLVED, FALSE_ESC].includes(row.criterion.metric_id))
      .every(row => Math.abs(row.overall_signed_delta) <= EPSILON);
    if (boolTied && time > EPSILON && time < 5) reasons.add('BELOW_MIN_EFFECT_SIZE');
  }
  const regressionReasons = [
    'NODE_REGRESSION_BLOCKED', 'METRIC_REGRESSION_BLOCKED', 'SAFETY_METRIC_REGRESSION_BLOCKED',
    'EVENT_TAIL_REGRESSION_BLOCKED', 'NODE_DISAPPEARED_BLOCKED', 'NODE_OBSERVATION_COVERAGE_DROP',
  ];
  const regression = regressionReasons.some(reason => reasons.has(reason)) ||
    (events.length >= (config.suite?.min_events ?? 1) && reasons.has('MISSING_REQUIRED_NODE_CALIBRATION'));
  if (overall === null) reasons.add('NO_COMPARABLE_EVENTS');
  else if (overall <= EPSILON) reasons.add('NO_STRICT_IMPROVEMENT');
  const gate = reasons.size === 0 ? 'PASS' : regression ? 'REGRESSION_BLOCKED' : 'NO_IMPROVEMENT';
  return {
    schema_version: 'factory-stall-dag.eval-result.v1',
    passed: gate === 'PASS', gate_verdict: gate, since: options.since ?? null, overall_signed_delta: overall,
    regressed_nodes: [...regressions].sort(), block_reasons: [...reasons].sort(),
    comparison: comparisons.at(-1) ?? null, comparisons,
    authority_boundary_diff: promotionBoundary(originals),
    ...summarize(originals.map(event => event.baseline)),
  };
}
