import { createHash } from 'node:crypto';

import {
  JUDGMENT_DAG_LAYERS,
  JUDGMENT_DAG_NODE_TYPES,
  type JudgmentDAG,
  type JudgmentDAGLayer,
  type JudgmentDAGNodeType,
  type JudgmentDAGRunnerType
} from './judgment-dag-core.js';
import {
  executeJudgmentDAG,
  type JudgmentDAGRunnerRegistration,
  type JudgmentDAGJSONValue,
  type JudgmentDAGRunRecord,
  type JudgmentDAGRunRequest
} from './judgment-dag-runner.js';
import {
  computeJudgmentDAGRunArtifactId,
  type JudgmentDAGRunArtifactId
} from './judgment-dag-artifact-store.js';

export const JUDGMENT_DAG_OUTCOME_ATTACHMENT_VERSION = 'judgment-dag-outcome.v1' as const;
export const JUDGMENT_DAG_EVALUATION_EVENT_SET_VERSION = 'judgment-dag-evaluation-event-set.v1' as const;

const ARTIFACT_ID_PATTERN = /^sha256:[0-9a-f]{64}$/u;

export type JudgmentDAGReplayEvaluationErrorCode =
  | 'invalid_request'
  | 'runner_version_mismatch'
  | 'artifact_mismatch'
  | 'context_mismatch'
  | 'outcome_mismatch'
  | 'invalid_score';

export class JudgmentDAGReplayEvaluationError extends Error {
  readonly code: JudgmentDAGReplayEvaluationErrorCode;

  constructor(code: JudgmentDAGReplayEvaluationErrorCode, message: string) {
    super(message);
    this.name = 'JudgmentDAGReplayEvaluationError';
    this.code = code;
  }
}

export interface JudgmentDAGRunArtifactReference {
  readonly artifact_id: JudgmentDAGRunArtifactId;
  readonly record: JudgmentDAGRunRecord;
}

export interface ReplayJudgmentDAGRunRequest {
  readonly source: JudgmentDAGRunArtifactReference;
  readonly replay_run_id: string;
  readonly mode: 'historical' | 'candidate';
  readonly candidate_dag?: JudgmentDAG;
  readonly runners: JudgmentDAGRunRequest['runners'];
}

export interface JudgmentDAGReplayResult {
  readonly source_artifact_id: JudgmentDAGRunArtifactId;
  readonly source_run_id: string;
  readonly mode: 'historical' | 'candidate';
  readonly record: JudgmentDAGRunRecord;
}

export interface JudgmentDAGOutcomeObservation {
  readonly metric_id: string;
  readonly scope: 'run' | 'node';
  readonly node_id?: string;
  readonly value: boolean | number;
}

export interface CreateJudgmentDAGOutcomeAttachmentRequest {
  readonly run_artifact_id: JudgmentDAGRunArtifactId;
  readonly record: JudgmentDAGRunRecord;
  readonly observations: readonly JudgmentDAGOutcomeObservation[];
}

export interface JudgmentDAGOutcomeAttachment {
  readonly attachment_version: typeof JUDGMENT_DAG_OUTCOME_ATTACHMENT_VERSION;
  readonly attachment_id: JudgmentDAGRunArtifactId;
  readonly run_artifact_id: JudgmentDAGRunArtifactId;
  readonly run_id: string;
  readonly observations: readonly JudgmentDAGOutcomeObservation[];
}

export interface JudgmentDAGEvaluationRun {
  readonly artifact_id: JudgmentDAGRunArtifactId;
  readonly record: JudgmentDAGRunRecord;
  readonly outcome: JudgmentDAGOutcomeAttachment;
}

export interface JudgmentDAGEvaluationEvent {
  readonly event_id: string;
  readonly baseline: JudgmentDAGEvaluationRun;
  readonly candidate: JudgmentDAGEvaluationRun;
}

export interface CreateJudgmentDAGEvaluationEventSetRequest {
  readonly events: readonly JudgmentDAGEvaluationEvent[];
}

export interface JudgmentDAGEvaluationEventSet {
  readonly event_set_version: typeof JUDGMENT_DAG_EVALUATION_EVENT_SET_VERSION;
  readonly event_set_id: JudgmentDAGRunArtifactId;
  readonly event_ids: readonly string[];
  readonly events: readonly JudgmentDAGEvaluationEvent[];
}

export type JudgmentDAGEvaluationScoring =
  | {
      readonly kind: 'pass_fail';
      readonly operator: 'eq' | 'gte' | 'lte';
      readonly target: boolean | number;
    }
  | {
      readonly kind: 'numeric';
      readonly direction: 'higher_is_better' | 'lower_is_better';
      readonly aggregator?: 'mean';
    }
  | {
      readonly kind: 'numeric';
      readonly direction: 'higher_is_better' | 'lower_is_better';
      readonly aggregator: 'ratio';
      readonly denominator_metric_id: string;
      readonly zero_denominator_policy?: 'error' | 'zero';
    };

export interface JudgmentDAGEvaluationCriterion {
  readonly criterion_id: string;
  readonly goal: string;
  readonly metric_id: string;
  readonly scoring: JudgmentDAGEvaluationScoring;
}

export interface JudgmentDAGNodeNonRegressionContract {
  readonly contract_id: string;
  /** All supplied selectors must match the same node definition. */
  readonly match: {
    readonly node_ids?: readonly string[];
    readonly layers?: readonly JudgmentDAGLayer[];
    readonly node_types?: readonly JudgmentDAGNodeType[];
  };
  readonly criterion_id: string;
  readonly max_regression?: number;
  readonly missing_observation_policy?: 'fail' | 'skip';
}

export interface JudgmentDAGNodeContractResult {
  readonly node_id: string;
  readonly status: 'pass' | 'fail' | 'skip';
  readonly calibration_status: JudgmentDAGNodeCalibrationStatus;
  /** Positive values always indicate improvement. */
  readonly signed_delta: number | null;
}

export interface JudgmentDAGNodeContractSummary {
  readonly contract_id: string;
  readonly criterion_id: string;
  readonly status: JudgmentDAGNodeContractResult['status'];
  readonly nodes: readonly JudgmentDAGNodeContractResult[];
}

export interface EvaluateJudgmentDAGVersionsRequest {
  readonly event_set: JudgmentDAGEvaluationEventSet;
  readonly criterion: JudgmentDAGEvaluationCriterion;
  readonly node_contracts?: readonly JudgmentDAGNodeNonRegressionContract[];
}

export interface JudgmentDAGScoreSummary {
  readonly baseline: number;
  readonly candidate: number;
  readonly delta: number;
  readonly event_count: number;
}

export type JudgmentDAGNodeCalibrationStatus =
  | 'comparable'
  | 'baseline_only'
  | 'candidate_only'
  | 'no_observation';

export interface JudgmentDAGNodeCalibration {
  readonly node_id: string;
  readonly status: JudgmentDAGNodeCalibrationStatus;
  readonly baseline: number | null;
  readonly candidate: number | null;
  readonly delta: number | null;
  readonly event_count: number;
}

export interface JudgmentDAGVersionComparison {
  readonly event_set_id: JudgmentDAGRunArtifactId;
  readonly event_ids: readonly string[];
  readonly criterion: JudgmentDAGEvaluationCriterion;
  readonly overall: JudgmentDAGScoreSummary;
  readonly node_calibration: readonly JudgmentDAGNodeCalibration[];
  readonly node_contract_summary?: readonly JudgmentDAGNodeContractSummary[];
}

export interface EvaluateJudgmentDAGVersionsBatchRequest {
  readonly event_set: JudgmentDAGEvaluationEventSet;
  readonly criteria: readonly JudgmentDAGEvaluationCriterion[];
  readonly node_contracts?: readonly JudgmentDAGNodeNonRegressionContract[];
}

export interface JudgmentDAGBatchVersionComparison {
  readonly event_set_id: JudgmentDAGRunArtifactId;
  readonly event_ids: readonly string[];
  readonly comparisons: readonly JudgmentDAGVersionComparison[];
  readonly node_contract_summary?: readonly JudgmentDAGNodeContractSummary[];
}

type ObservationIndex = ReadonlyMap<string, JudgmentDAGOutcomeObservation>;

interface IndexedEvent {
  readonly id: string;
  readonly baseline: ObservationIndex;
  readonly candidate: ObservationIndex;
}

interface EvaluationIndex {
  readonly nodeIds: readonly string[];
  readonly baselineNodeIds: ReadonlySet<string>;
  readonly candidateNodeIds: ReadonlySet<string>;
  readonly events: readonly IndexedEvent[];
}

const evaluationIndexes = new WeakMap<JudgmentDAGEvaluationEventSet, EvaluationIndex>();

function fail(code: JudgmentDAGReplayEvaluationErrorCode, message: string): never {
  throw new JudgmentDAGReplayEvaluationError(code, message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function snapshotJSON(
  value: unknown,
  label: string,
  seen = new WeakSet<object>(),
  snapshots?: WeakMap<object, JudgmentDAGJSONValue>
): JudgmentDAGJSONValue {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('invalid_request', `${label} must contain only finite numbers`);
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== 'object') fail('invalid_request', `${label} must be JSON-compatible`);
  if (seen.has(value)) fail('invalid_request', `${label} must not contain cycles`);
  const cached = snapshots?.get(value);
  if (cached !== undefined) return cached;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const result: JudgmentDAGJSONValue[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, index);
        if (descriptor === undefined || !('value' in descriptor)) {
          fail('invalid_request', `${label}[${index}] must be an own data property`);
        }
        result.push(snapshotJSON(descriptor.value, `${label}[${index}]`, seen, snapshots));
      }
      snapshots?.set(value, result);
      return result;
    }
    if (!isPlainObject(value)) fail('invalid_request', `${label} must contain only plain objects`);
    const result: Record<string, JudgmentDAGJSONValue> = {};
    for (const key of Object.keys(value).sort()) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !('value' in descriptor)) {
        fail('invalid_request', `${label}.${key} must be a data property`);
      }
      const child = snapshotJSON(descriptor.value, `${label}.${key}`, seen, snapshots);
      // The v1 JSON round-trip omitted this key when building ordinary objects.
      if (key !== '__proto__') result[key] = child;
    }
    snapshots?.set(value, result);
    return result;
  } finally {
    seen.delete(value);
  }
}

function canonicalJSON(value: unknown, label: string): string {
  return JSON.stringify(snapshotJSON(value, label));
}

function detached<T>(value: T, label: string): T {
  return JSON.parse(canonicalJSON(value, label)) as T;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail('invalid_request', `${label} must be a non-empty string`);
  }
  return value;
}

function requireArtifactId(value: unknown, label: string): JudgmentDAGRunArtifactId {
  if (typeof value !== 'string' || !ARTIFACT_ID_PATTERN.test(value)) {
    fail('invalid_request', `${label} must be a sha256 artifact ID`);
  }
  return value as JudgmentDAGRunArtifactId;
}

function contentId(value: unknown, label: string): JudgmentDAGRunArtifactId {
  const snapshot = snapshotJSON(value, label, new WeakSet(), new WeakMap());
  return `sha256:${createHash('sha256').update(JSON.stringify(snapshot), 'utf8').digest('hex')}`;
}

function verifiedArtifactRecord(
  artifactIdValue: unknown,
  recordValue: JudgmentDAGRunRecord,
  label: string
): { readonly artifactId: JudgmentDAGRunArtifactId; readonly record: JudgmentDAGRunRecord } {
  const artifactId = requireArtifactId(artifactIdValue, `${label}.artifact_id`);
  const record = snapshotJSON(
    recordValue, `${label}.record`, new WeakSet(), new WeakMap()
  ) as unknown as JudgmentDAGRunRecord;
  let expectedArtifactId: JudgmentDAGRunArtifactId;
  try {
    expectedArtifactId = computeJudgmentDAGRunArtifactId(record);
  } catch {
    fail('invalid_request', `${label}.record is not a valid run artifact record`);
  }
  if (artifactId !== expectedArtifactId) {
    fail('artifact_mismatch', `${label}.artifact_id does not match the run record content`);
  }
  // Artifact validation established equality with the run input and prior outputs.
  const outputs = new Map(record.nodes.map((node) => [node.node_id, node.output]));
  const nodes = record.nodes.map((node) => ({
    ...node,
    input: record.input,
    dependency_outputs: node.dependency_outputs.map((dependency) => ({
      ...dependency,
      output: outputs.get(dependency.node_id)!
    }))
  }));
  return { artifactId, record: deepFreeze({ ...record, nodes }) };
}

function requiredHistoricalVersions(record: JudgmentDAGRunRecord): Map<JudgmentDAGRunnerType, string> {
  const versions = new Map<JudgmentDAGRunnerType, string>();
  for (const entry of record.runner_versions) {
    if (versions.has(entry.runner_type)) fail('invalid_request', 'historical runner versions must be unique');
    versions.set(entry.runner_type, requireNonEmptyString(entry.version, 'historical runner version'));
  }
  return versions;
}

function captureRunnerRegistrations(
  request: ReplayJudgmentDAGRunRequest,
  dag: JudgmentDAG,
  expectedVersions?: ReadonlyMap<JudgmentDAGRunnerType, string>
): JudgmentDAGRunRequest['runners'] {
  try {
    const runnersDescriptor = Object.getOwnPropertyDescriptor(request, 'runners');
    if (runnersDescriptor === undefined || !('value' in runnersDescriptor) ||
        !isPlainObject(runnersDescriptor.value)) {
      fail('invalid_request', 'runners must be an own data property containing a plain object');
    }
    const runners = runnersDescriptor.value;
    const captured: Partial<Record<JudgmentDAGRunnerType, JudgmentDAGRunnerRegistration>> = {};
    const runnerTypes = [...new Set(dag.nodes.map((node) => node.runner_type))]
      .sort((left, right) => left.localeCompare(right));
    for (const runnerType of runnerTypes) {
      const registrationDescriptor = Object.getOwnPropertyDescriptor(runners, runnerType);
      if (registrationDescriptor === undefined || !('value' in registrationDescriptor) ||
          !isPlainObject(registrationDescriptor.value)) {
        fail('invalid_request', `runner ${runnerType} must be an own data property`);
      }
      const versionDescriptor = Object.getOwnPropertyDescriptor(registrationDescriptor.value, 'version');
      const runDescriptor = Object.getOwnPropertyDescriptor(registrationDescriptor.value, 'run');
      if (versionDescriptor === undefined || !('value' in versionDescriptor) ||
          runDescriptor === undefined || !('value' in runDescriptor) ||
          typeof runDescriptor.value !== 'function') {
        fail('invalid_request', `runner ${runnerType} must expose version and run as data properties`);
      }
      const version = requireNonEmptyString(versionDescriptor.value, `runner ${runnerType} version`);
      const expectedVersion = expectedVersions?.get(runnerType);
      if (expectedVersion !== undefined && version !== expectedVersion) {
        fail(
          'runner_version_mismatch',
          `historical runner ${runnerType} must use recorded version ${expectedVersion}`
        );
      }
      captured[runnerType] = { version, run: runDescriptor.value };
    }
    return Object.freeze(captured) as JudgmentDAGRunRequest['runners'];
  } catch (error) {
    if (error instanceof JudgmentDAGReplayEvaluationError) throw error;
    fail('invalid_request', 'runner registrations could not be captured safely');
  }
}

export async function replayJudgmentDAGRun(
  request: ReplayJudgmentDAGRunRequest
): Promise<JudgmentDAGReplayResult> {
  if (!isPlainObject(request) || !isPlainObject(request.source)) {
    fail('invalid_request', 'replay request and source must be plain objects');
  }
  const { artifactId, record: sourceRecord } = verifiedArtifactRecord(
    request.source.artifact_id,
    request.source.record,
    'source'
  );
  const replayRunId = requireNonEmptyString(request.replay_run_id, 'replay_run_id');
  if (replayRunId === sourceRecord.run_id) fail('invalid_request', 'replay_run_id must differ from source run_id');
  if (request.mode !== 'historical' && request.mode !== 'candidate') fail('invalid_request', 'mode is invalid');

  let replayDAG: JudgmentDAG;
  let expectedVersions: ReadonlyMap<JudgmentDAGRunnerType, string> | undefined;
  if (request.mode === 'historical') {
    if (request.candidate_dag !== undefined) fail('invalid_request', 'historical replay cannot provide candidate_dag');
    expectedVersions = requiredHistoricalVersions(sourceRecord);
    replayDAG = sourceRecord.dag;
  } else {
    if (request.candidate_dag === undefined) fail('invalid_request', 'candidate replay requires candidate_dag');
    replayDAG = detached(request.candidate_dag, 'candidate_dag');
  }
  const capturedRunners = captureRunnerRegistrations(request, replayDAG, expectedVersions);

  const record = await executeJudgmentDAG({
    run_id: replayRunId,
    dag: replayDAG,
    input: sourceRecord.input,
    runners: capturedRunners
  });
  return deepFreeze({
    source_artifact_id: artifactId,
    source_run_id: sourceRecord.run_id,
    mode: request.mode,
    record
  });
}

function normalizedObservations(
  record: JudgmentDAGRunRecord,
  observations: readonly JudgmentDAGOutcomeObservation[]
): readonly JudgmentDAGOutcomeObservation[] {
  if (!Array.isArray(observations) || observations.length === 0) {
    fail('invalid_request', 'observations must be a non-empty array');
  }
  const nodeIds = new Set(record.nodes.map((node) => node.node_id));
  const identities = new Set<string>();
  return Array.from({ length: observations.length }, (_, index) => {
    const raw = observations[index];
    if (!isPlainObject(raw)) fail('invalid_request', `observations[${index}] must be a plain object`);
    const metricId = requireNonEmptyString(raw.metric_id, `observations[${index}].metric_id`);
    const { scope, value } = raw;
    if (scope !== 'run' && scope !== 'node') fail('invalid_request', 'observation scope is invalid');
    if (typeof value !== 'boolean' && (typeof value !== 'number' || !Number.isFinite(value))) {
      fail('invalid_request', 'observation value must be boolean or a finite number');
    }
    let nodeId: string | undefined;
    if (scope === 'node') {
      nodeId = requireNonEmptyString(raw.node_id, `observations[${index}].node_id`);
      if (!nodeIds.has(nodeId)) fail('invalid_request', `observation references unknown node ${nodeId}`);
    } else if (raw.node_id !== undefined) {
      fail('invalid_request', 'run observation cannot have node_id');
    }
    const identity = `${metricId}\u0000${scope}\u0000${nodeId ?? ''}`;
    if (identities.has(identity)) fail('invalid_request', 'observations must be unique by metric, scope, and node');
    identities.add(identity);
    return nodeId === undefined
      ? { metric_id: metricId, scope, value }
      : { metric_id: metricId, scope, node_id: nodeId, value };
  });
}

export function createJudgmentDAGOutcomeAttachment(
  request: CreateJudgmentDAGOutcomeAttachmentRequest
): JudgmentDAGOutcomeAttachment {
  if (!isPlainObject(request)) fail('invalid_request', 'outcome request must be a plain object');
  const { artifactId, record } = verifiedArtifactRecord(
    request.run_artifact_id,
    request.record,
    'run_artifact'
  );
  return outcomeFor(artifactId, record, request.observations);
}

function outcomeFor(
  artifactId: JudgmentDAGRunArtifactId,
  record: JudgmentDAGRunRecord,
  rawObservations: readonly JudgmentDAGOutcomeObservation[]
): JudgmentDAGOutcomeAttachment {
  const observations = normalizedObservations(record, rawObservations);
  const payload = {
    attachment_version: JUDGMENT_DAG_OUTCOME_ATTACHMENT_VERSION,
    run_artifact_id: artifactId,
    run_id: record.run_id,
    observations
  };
  return deepFreeze({ ...payload, attachment_id: contentId(payload, 'outcome attachment') });
}

function validateOutcome(
  outcome: JudgmentDAGOutcomeAttachment,
  artifactId: JudgmentDAGRunArtifactId,
  record: JudgmentDAGRunRecord,
  label: string,
  denominatorMetrics?: ReadonlySet<string>
): JudgmentDAGOutcomeAttachment {
  // Event sets rebuilt from caller data still need to classify malformed ratio
  // denominators before JSON validation rejects non-finite observation values.
  if (denominatorMetrics?.size && isPlainObject(outcome)) {
    const observations = Object.getOwnPropertyDescriptor(outcome, 'observations')?.value;
    if (Array.isArray(observations)) {
      for (let index = 0; index < observations.length; index += 1) {
        const observation = Object.getOwnPropertyDescriptor(observations, index)?.value;
        if (!isPlainObject(observation)) continue;
        const metric = Object.getOwnPropertyDescriptor(observation, 'metric_id')?.value;
        const value = Object.getOwnPropertyDescriptor(observation, 'value')?.value;
        if (denominatorMetrics.has(metric) && typeof value === 'number' && !Number.isFinite(value)) {
          fail('invalid_score', `${label} denominator must be a finite non-negative number`);
        }
      }
    }
  }
  const snapshot = detached(outcome, label);
  if (!isPlainObject(snapshot)) fail('invalid_request', `${label} must be a plain object`);
  if (snapshot.attachment_version !== JUDGMENT_DAG_OUTCOME_ATTACHMENT_VERSION ||
      snapshot.run_artifact_id !== artifactId || snapshot.run_id !== record.run_id) {
    fail('outcome_mismatch', `${label} does not bind to its run artifact`);
  }
  const normalized = outcomeFor(artifactId, record, snapshot.observations);
  if (normalized.attachment_id !== snapshot.attachment_id) {
    fail('outcome_mismatch', `${label} content identity is invalid`);
  }
  return normalized;
}

function normalizedEvaluationRun(
  value: JudgmentDAGEvaluationRun,
  label: string,
  denominatorMetrics?: ReadonlySet<string>
): JudgmentDAGEvaluationRun {
  if (!isPlainObject(value)) fail('invalid_request', `${label} must be a plain object`);
  const { artifactId, record } = verifiedArtifactRecord(value.artifact_id, value.record, label);
  const outcome = validateOutcome(value.outcome, artifactId, record, `${label}.outcome`, denominatorMetrics);
  return { artifact_id: artifactId, record, outcome };
}

export function createJudgmentDAGEvaluationEventSet(
  request: CreateJudgmentDAGEvaluationEventSetRequest
): JudgmentDAGEvaluationEventSet {
  return buildEventSet(request);
}

function buildEventSet(
  request: CreateJudgmentDAGEvaluationEventSetRequest,
  denominatorMetrics?: ReadonlySet<string>
): JudgmentDAGEvaluationEventSet {
  if (!isPlainObject(request)) fail('invalid_request', 'event set request must be a plain object');
  const sourceEvents = request.events;
  if (!Array.isArray(sourceEvents) || sourceEvents.length === 0) {
    fail('invalid_request', 'evaluation event set requires a non-empty events array');
  }
  const eventIds = new Set<string>();
  const events = Array.from({ length: sourceEvents.length }, (_, index): JudgmentDAGEvaluationEvent => {
    const event = sourceEvents[index];
    if (!isPlainObject(event)) fail('invalid_request', `events[${index}] must be a plain object`);
    const typedEvent = event as unknown as JudgmentDAGEvaluationEvent;
    const eventId = requireNonEmptyString(typedEvent.event_id, `events[${index}].event_id`);
    if (eventIds.has(eventId)) fail('invalid_request', `duplicate event_id ${eventId}`);
    eventIds.add(eventId);
    const baseline = normalizedEvaluationRun(typedEvent.baseline, `events[${index}].baseline`, denominatorMetrics);
    const candidate = normalizedEvaluationRun(typedEvent.candidate, `events[${index}].candidate`, denominatorMetrics);
    if (canonicalJSON(baseline.record.input, 'baseline input') !==
        canonicalJSON(candidate.record.input, 'candidate input')) {
      fail('context_mismatch', `event ${eventId} does not compare the same recorded context`);
    }
    return { event_id: eventId, baseline, candidate };
  });
  const payload = {
    event_set_version: JUDGMENT_DAG_EVALUATION_EVENT_SET_VERSION,
    events
  };
  const eventSet = deepFreeze({
    ...payload,
    event_set_id: contentId(payload, 'evaluation event set'),
    event_ids: events.map((event) => event.event_id)
  });
  const baselineNodeIds = new Set<string>();
  const candidateNodeIds = new Set<string>();
  const indexedEvents = events.map((event): IndexedEvent => {
    for (const node of event.baseline.record.nodes) baselineNodeIds.add(node.node_id);
    for (const node of event.candidate.record.nodes) candidateNodeIds.add(node.node_id);
    return {
      id: event.event_id,
      baseline: indexObservations(event.baseline.outcome),
      candidate: indexObservations(event.candidate.outcome)
    };
  });
  evaluationIndexes.set(eventSet, {
    nodeIds: [...new Set([...baselineNodeIds, ...candidateNodeIds])].sort(),
    baselineNodeIds,
    candidateNodeIds,
    events: indexedEvents
  });
  return eventSet;
}

function validateEventSet(
  eventSet: JudgmentDAGEvaluationEventSet,
  criteria: readonly JudgmentDAGEvaluationCriterion[]
): JudgmentDAGEvaluationEventSet {
  if (!isPlainObject(eventSet)) fail('invalid_request', 'evaluation event set must be a plain object');
  if (evaluationIndexes.has(eventSet)) return eventSet;
  const denominators = new Set<string>();
  for (const { scoring } of criteria) {
    if (scoring.kind === 'numeric' && scoring.aggregator === 'ratio') {
      denominators.add(scoring.denominator_metric_id);
    }
  }
  const rebuilt = buildEventSet({ events: eventSet.events }, denominators);
  if (eventSet.event_set_version !== JUDGMENT_DAG_EVALUATION_EVENT_SET_VERSION ||
      eventSet.event_set_id !== rebuilt.event_set_id ||
      canonicalJSON(eventSet.event_ids, 'event_ids') !== canonicalJSON(rebuilt.event_ids, 'event_ids')) {
    fail('invalid_request', 'evaluation event set identity is invalid');
  }
  if (!Object.isFrozen(eventSet)) fail('invalid_request', 'evaluation event set must be frozen');
  return rebuilt;
}

function validateCriterion(value: JudgmentDAGEvaluationCriterion): JudgmentDAGEvaluationCriterion {
  if (!isPlainObject(value) || !isPlainObject(value.scoring)) {
    fail('invalid_request', 'criterion and scoring must be plain objects');
  }
  const criterionId = requireNonEmptyString(value.criterion_id, 'criterion_id');
  const goal = requireNonEmptyString(value.goal, 'goal');
  const metricId = requireNonEmptyString(value.metric_id, 'metric_id');
  let scoring: JudgmentDAGEvaluationScoring;
  if (value.scoring.kind === 'numeric') {
    if (value.scoring.direction !== 'higher_is_better' && value.scoring.direction !== 'lower_is_better') {
      fail('invalid_request', 'numeric direction is invalid');
    }
    const { aggregator, direction } = value.scoring;
    if (aggregator === 'ratio') {
      const denominator = requireNonEmptyString(value.scoring.denominator_metric_id, 'denominator_metric_id');
      const policy = value.scoring.zero_denominator_policy;
      if (policy !== undefined && policy !== 'error' && policy !== 'zero') {
        fail('invalid_request', 'zero_denominator_policy is invalid');
      }
      scoring = {
        kind: 'numeric', direction, aggregator, denominator_metric_id: denominator,
        ...(policy === undefined ? {} : { zero_denominator_policy: policy })
      };
    } else if (aggregator === undefined || aggregator === 'mean') {
      scoring = aggregator === undefined ? { kind: 'numeric', direction } : { kind: 'numeric', direction, aggregator };
    } else {
      fail('invalid_request', 'numeric aggregator is invalid');
    }
  } else if (value.scoring.kind === 'pass_fail') {
    if (!['eq', 'gte', 'lte'].includes(value.scoring.operator)) fail('invalid_request', 'pass_fail operator is invalid');
    if (typeof value.scoring.target !== 'boolean' &&
        (typeof value.scoring.target !== 'number' || !Number.isFinite(value.scoring.target))) {
      fail('invalid_request', 'pass_fail target must be boolean or a finite number');
    }
    if (typeof value.scoring.target === 'boolean' && value.scoring.operator !== 'eq') {
      fail('invalid_request', 'boolean pass_fail target only supports eq');
    }
    scoring = { kind: 'pass_fail', operator: value.scoring.operator, target: value.scoring.target };
  } else {
    fail('invalid_request', 'scoring kind is invalid');
  }
  return deepFreeze({ criterion_id: criterionId, goal, metric_id: metricId, scoring });
}

function scoreValue(value: boolean | number, scoring: JudgmentDAGEvaluationScoring): number {
  if (scoring.kind === 'numeric') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      fail('invalid_score', 'numeric scoring requires finite number observations');
    }
    return value;
  }
  if (scoring.operator === 'eq') return value === scoring.target ? 1 : 0;
  if (typeof value !== 'number' || typeof scoring.target !== 'number') {
    fail('invalid_score', 'ordered pass_fail scoring requires number observations and target');
  }
  return scoring.operator === 'gte'
    ? (value >= scoring.target ? 1 : 0)
    : (value <= scoring.target ? 1 : 0);
}

function observationKey(metricId: string, scope: 'run' | 'node', nodeId?: string): string {
  return JSON.stringify([metricId, scope, nodeId ?? '']);
}

function indexObservations(outcome: JudgmentDAGOutcomeAttachment): ObservationIndex {
  return new Map(outcome.observations.map((item) => [
    observationKey(item.metric_id, item.scope, item.node_id), item
  ]));
}

type RatioScoring = Extract<JudgmentDAGEvaluationScoring, { aggregator: 'ratio' }>;

function ratioDenominator(
  observations: ObservationIndex,
  key: string,
  eventId: string
): number {
  const observation = observations.get(key);
  if (observation === undefined) {
    fail('outcome_mismatch', `event ${eventId} is missing the denominator observation for ${key}`);
  }
  const value = observation.value;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail('invalid_score', `event ${eventId} denominator must be a finite non-negative number`);
  }
  return value;
}

function aggregate(
  scores: readonly number[],
  denominators: readonly number[],
  ratio: RatioScoring | undefined
): number {
  const numerator = scores.reduce((sum, value) => sum + value, 0);
  if (ratio === undefined) return numerator / scores.length;
  const denominator = denominators.reduce((sum, value) => sum + value, 0);
  if (denominator === 0 && ratio.zero_denominator_policy === 'zero') return 0;
  const score = numerator / denominator;
  if (!Number.isFinite(denominator) || !Number.isFinite(score)) {
    fail('invalid_score', 'ratio requires a positive finite denominator sum and a finite result');
  }
  return score;
}

function normalizeSelector<T extends string>(
  value: readonly T[] | undefined,
  label: string,
  allowed?: readonly T[]
): readonly T[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) fail('invalid_request', `${label} must be an array`);
  return Array.from(value, (item: T) => {
    requireNonEmptyString(item, label);
    if (allowed !== undefined && !allowed.includes(item)) fail('invalid_request', `${label} contains an invalid value`);
    return item;
  });
}

function validateNodeContracts(
  contracts: readonly JudgmentDAGNodeNonRegressionContract[] | undefined,
  criterionIds: ReadonlySet<string>
): readonly JudgmentDAGNodeNonRegressionContract[] | undefined {
  if (contracts === undefined) return undefined;
  if (!Array.isArray(contracts)) fail('invalid_request', 'node_contracts must be an array');
  const ids = new Set<string>();
  return Array.from(contracts, (contract: JudgmentDAGNodeNonRegressionContract) => {
    if (!isPlainObject(contract) || !isPlainObject(contract.match)) {
      fail('invalid_request', 'node contract and match must be plain objects');
    }
    const id = requireNonEmptyString(contract.contract_id, 'contract_id');
    if (ids.has(id)) fail('invalid_request', `duplicate contract_id ${id}`);
    ids.add(id);
    if (!criterionIds.has(contract.criterion_id)) fail('invalid_request', `unknown criterion_id for contract ${id}`);
    const { max_regression = 0, missing_observation_policy = 'fail' } = contract;
    if (typeof max_regression !== 'number' || !Number.isFinite(max_regression) || max_regression < 0) {
      fail('invalid_request', 'max_regression must be a finite non-negative number');
    }
    if (missing_observation_policy !== 'fail' && missing_observation_policy !== 'skip') {
      fail('invalid_request', 'missing_observation_policy is invalid');
    }
    return {
      contract_id: id,
      criterion_id: contract.criterion_id,
      max_regression,
      missing_observation_policy,
      match: {
        node_ids: normalizeSelector(contract.match.node_ids, 'node_ids'),
        layers: normalizeSelector(contract.match.layers, 'layers', JUDGMENT_DAG_LAYERS),
        node_types: normalizeSelector(contract.match.node_types, 'node_types', JUDGMENT_DAG_NODE_TYPES)
      }
    };
  });
}

function summarizeNodeContracts(
  eventSet: JudgmentDAGEvaluationEventSet,
  criterion: JudgmentDAGEvaluationCriterion,
  calibration: readonly JudgmentDAGNodeCalibration[],
  contracts: readonly JudgmentDAGNodeNonRegressionContract[]
): readonly JudgmentDAGNodeContractSummary[] {
  const direction = criterion.scoring.kind === 'numeric' && criterion.scoring.direction === 'lower_is_better' ? -1 : 1;
  return contracts.map((contract) => {
    const { node_ids, layers, node_types } = contract.match;
    const matched = new Set<string>();
    // Include both versions so a removed or reclassified node remains covered.
    for (const event of eventSet.events) {
      for (const run of [event.baseline, event.candidate]) {
        for (const node of run.record.dag.nodes) {
          if ((node_ids === undefined || node_ids.includes(node.id)) &&
              (layers === undefined || layers.includes(node.layer)) &&
              (node_types === undefined || node_types.includes(node.node_type))) {
            matched.add(node.id);
          }
        }
      }
    }
    const missingStatus = contract.missing_observation_policy ?? 'fail';
    const nodes = calibration.filter((node) => matched.has(node.node_id)).map((node): JudgmentDAGNodeContractResult => {
      const delta = node.delta === null ? null : node.delta * direction;
      const signedDelta = delta === 0 ? 0 : delta;
      const status = signedDelta === null
        ? missingStatus
        : signedDelta >= -(contract.max_regression ?? 0) ? 'pass' : 'fail';
      return { node_id: node.node_id, status, calibration_status: node.status, signed_delta: signedDelta };
    });
    const status = nodes.some((node) => node.status === 'fail')
      ? 'fail'
      : nodes.some((node) => node.status === 'pass') ? 'pass' : missingStatus;
    return { contract_id: contract.contract_id, criterion_id: contract.criterion_id, status, nodes };
  });
}

export function evaluateJudgmentDAGVersions(
  request: EvaluateJudgmentDAGVersionsRequest
): JudgmentDAGVersionComparison {
  if (!isPlainObject(request)) fail('invalid_request', 'evaluation request must be a plain object');
  const criterion = validateCriterion(request.criterion);
  const eventSet = validateEventSet(request.event_set, [criterion]);
  const contracts = validateNodeContracts(request.node_contracts, new Set([criterion.criterion_id]));
  return compareVersions(eventSet, criterion, contracts);
}

export function evaluateJudgmentDAGVersionsBatch(
  request: EvaluateJudgmentDAGVersionsBatchRequest
): JudgmentDAGBatchVersionComparison {
  if (!isPlainObject(request)) fail('invalid_request', 'batch evaluation request must be a plain object');
  const sourceCriteria = request.criteria;
  if (!Array.isArray(sourceCriteria) || sourceCriteria.length === 0) {
    fail('invalid_request', 'batch evaluation requires a non-empty criteria array');
  }
  const criterionIds = new Set<string>();
  const criteria = Array.from({ length: sourceCriteria.length }, (_, index) => {
    const criterion = validateCriterion(sourceCriteria[index]);
    if (criterionIds.has(criterion.criterion_id)) fail('invalid_request', 'criterion IDs must be unique');
    criterionIds.add(criterion.criterion_id);
    return criterion;
  });
  const eventSet = validateEventSet(request.event_set, criteria);
  const contracts = validateNodeContracts(request.node_contracts, criterionIds);
  const comparisons = criteria.map((criterion) => compareVersions(
    eventSet, criterion, contracts?.filter((contract) => contract.criterion_id === criterion.criterion_id)
  ));
  const summaries = new Map(comparisons.flatMap((comparison) =>
    (comparison.node_contract_summary ?? []).map((summary) => [summary.contract_id, summary] as const)
  ));
  return deepFreeze({
    event_set_id: eventSet.event_set_id,
    event_ids: eventSet.event_ids,
    comparisons,
    ...(contracts === undefined ? {} : {
      node_contract_summary: contracts.map((contract) => summaries.get(contract.contract_id)!)
    })
  });
}

function compareVersions(
  eventSet: JudgmentDAGEvaluationEventSet,
  criterion: JudgmentDAGEvaluationCriterion,
  contracts?: readonly JudgmentDAGNodeNonRegressionContract[]
): JudgmentDAGVersionComparison {
  const index = evaluationIndexes.get(eventSet)!;
  const runKey = observationKey(criterion.metric_id, 'run');
  const scoring = criterion.scoring;
  const ratio = scoring.kind === 'numeric' && scoring.aggregator === 'ratio' ? scoring : undefined;
  const runDenominatorKey = ratio && observationKey(ratio.denominator_metric_id, 'run');
  const baselineRunDenominators: number[] = [];
  const candidateRunDenominators: number[] = [];
  const baselineOverall: number[] = [];
  const candidateOverall: number[] = [];
  const events = index.events;

  for (const event of events) {
    const baselineRun = event.baseline.get(runKey);
    const candidateRun = event.candidate.get(runKey);
    if (baselineRun === undefined || candidateRun === undefined) {
      fail('outcome_mismatch', `event ${event.id} is missing the run observation for ${criterion.metric_id}`);
    }
    if (runDenominatorKey !== undefined) {
      baselineRunDenominators.push(ratioDenominator(event.baseline, runDenominatorKey, event.id));
      candidateRunDenominators.push(ratioDenominator(event.candidate, runDenominatorKey, event.id));
    }
    baselineOverall.push(scoreValue(baselineRun.value, criterion.scoring));
    candidateOverall.push(scoreValue(candidateRun.value, criterion.scoring));
  }

  const nodeCalibration = index.nodeIds.map((nodeId): JudgmentDAGNodeCalibration => {
    const baselineScores: number[] = [];
    const candidateScores: number[] = [];
    const key = observationKey(criterion.metric_id, 'node', nodeId);
    const denominatorKey = ratio && observationKey(ratio.denominator_metric_id, 'node', nodeId);
    const baselineDenominators: number[] = [];
    const candidateDenominators: number[] = [];
    for (const event of events) {
      const baselineNode = event.baseline.get(key);
      const candidateNode = event.candidate.get(key);
      const baselineDenominator = denominatorKey !== undefined && baselineNode !== undefined
        ? ratioDenominator(event.baseline, denominatorKey, event.id) : undefined;
      const candidateDenominator = denominatorKey !== undefined && candidateNode !== undefined
        ? ratioDenominator(event.candidate, denominatorKey, event.id) : undefined;
      if (baselineNode !== undefined && candidateNode !== undefined) {
        if (baselineDenominator !== undefined && candidateDenominator !== undefined) {
          baselineDenominators.push(baselineDenominator);
          candidateDenominators.push(candidateDenominator);
        }
        baselineScores.push(scoreValue(baselineNode.value, criterion.scoring));
        candidateScores.push(scoreValue(candidateNode.value, criterion.scoring));
      }
    }
    if (!index.baselineNodeIds.has(nodeId)) {
      return { node_id: nodeId, status: 'candidate_only', baseline: null, candidate: null, delta: null, event_count: 0 };
    }
    if (!index.candidateNodeIds.has(nodeId)) {
      return { node_id: nodeId, status: 'baseline_only', baseline: null, candidate: null, delta: null, event_count: 0 };
    }
    if (baselineScores.length === 0) {
      return { node_id: nodeId, status: 'no_observation', baseline: null, candidate: null, delta: null, event_count: 0 };
    }
    const baseline = aggregate(baselineScores, baselineDenominators, ratio);
    const candidate = aggregate(candidateScores, candidateDenominators, ratio);
    return {
      node_id: nodeId,
      status: 'comparable',
      baseline,
      candidate,
      delta: candidate - baseline,
      event_count: baselineScores.length
    };
  });

  const baseline = aggregate(baselineOverall, baselineRunDenominators, ratio);
  const candidate = aggregate(candidateOverall, candidateRunDenominators, ratio);
  return deepFreeze({
    event_set_id: eventSet.event_set_id,
    event_ids: eventSet.event_ids,
    criterion,
    overall: { baseline, candidate, delta: candidate - baseline, event_count: eventSet.events.length },
    node_calibration: nodeCalibration,
    ...(contracts === undefined ? {} : {
      node_contract_summary: summarizeNodeContracts(eventSet, criterion, nodeCalibration, contracts)
    })
  });
}
