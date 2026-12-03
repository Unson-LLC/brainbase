import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  projectJudgmentValueProofAttention,
  renderJudgmentHumanDecisionRequest,
  renderJudgmentValueProofCompletion,
  validateJudgmentValueProof,
} from './judgment-value-proof.js';

const INPUT_SCHEMA = 'brainbase-judgment-value-proof-input-v1';
const EVIDENCE_KINDS = new Set(['tool_event', 'artifact', 'canonical_readback']);
const OUTCOME_STATUSES = new Set(['outcome_verified', 'unconfirmed', 'not_applicable']);
const RESOLUTIONS = new Set(['continued_without_human', 'human_required']);
const MAX_ITEMS = 12;
const BASIS_LAYERS = new Set(['philosophy', 'objective', 'world_model', 'method', 'constraint', 'other']);
const INHERITANCE_SOURCE_KINDS = new Set(['judgment', 'method', 'decision', 'other']);
const JUDGMENT_KIND_KEY = /^[a-z0-9_]{1,64}$/u;
const SECRET_PATTERN = /\b(?:api[_-]?key|password|passwd|secret|token)\s*[:=]\s*\S+|\b(?:sk-[a-z0-9_-]{8,}|ghp_[a-z0-9_]{8,}|github_pat_[a-z0-9_]{8,}|xox[a-z]-[a-z0-9-]{8,})\b/iu;
const FEEDBACK_INPUT_SCHEMA = 'brainbase-judgment-value-proof-feedback-input-v1';
const FEEDBACK_STATUS_LABELS = Object.freeze({
  accepted: '採用', corrected: '訂正', next_time_ask: '次回は聞く', reverted: '取り消し',
});
const FEEDBACK_LAYER_LABELS = Object.freeze({
  delegation: '任せる範囲', method: '判断方法', objective: '目的', world_model: '現状認識', philosophy: '哲学', other: 'その他',
});
const TURN_REF_PATTERN = /^[0-9a-f]{64}\/[0-9a-f]{64}$/u;
const SESSION_REF_PATTERN = /^[0-9a-f]{64}$/u;
const VALUE_PROOF_FILE_SUFFIX = '.value-proof.json';

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function exactKeys(value, keys) {
  return record(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

function keysWithin(value, required, optional) {
  const keys = record(value) ? Object.keys(value) : null;
  return Boolean(keys) && required.every((key) => keys.includes(key))
    && keys.every((key) => required.includes(key) || optional.includes(key));
}

function validBasisEntry(entry) {
  return keysWithin(entry, ['entity_id', 'application'], ['layer', 'version'])
    && validText(entry.entity_id, 160) && validText(entry.application, 500)
    && (entry.layer === undefined || BASIS_LAYERS.has(entry.layer))
    && (entry.version === undefined || validText(entry.version, 64, true));
}

function validJudgmentKind(kind) {
  return kind === undefined || kind === null
    || (exactKeys(kind, ['key', 'label']) && typeof kind.key === 'string'
      && JUDGMENT_KIND_KEY.test(kind.key) && validText(kind.label, 200));
}

function validInheritance(inheritance) {
  if (inheritance === undefined || inheritance === null) return true;
  return exactKeys(inheritance, ['sources', 'same_conditions', 'rechecked_conditions'])
    && validList(inheritance.sources, (source) => exactKeys(source, ['kind', 'ref', 'version', 'label'])
      && INHERITANCE_SOURCE_KINDS.has(source.kind)
      && validText(source.ref, 160) && validText(source.version, 64, true) && validText(source.label, 200))
    && validList(inheritance.same_conditions, (condition) => validText(condition, 200))
    && validList(inheritance.rechecked_conditions, (condition) => validText(condition, 200));
}

function validText(value, limit, nullable = false) {
  if (value === null && nullable) return true;
  return typeof value === 'string'
    && value.trim().length > 0
    && Array.from(value).length <= limit
    && !SECRET_PATTERN.test(value);
}

function validList(value, validator) {
  return Array.isArray(value) && value.length <= MAX_ITEMS && value.every(validator);
}

function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('canonical JSON only supports finite numbers');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  throw new TypeError(`canonical JSON does not support ${typeof value}`);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function isJsonContainerText(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.startsWith('{') || text.startsWith('[');
}

function nestedRecords(value, depth = 0) {
  if (depth > 5) return [];
  if (Array.isArray(value)) {
    return value.flatMap((entry) => nestedRecords(entry, depth + 1));
  }
  if (isJsonContainerText(value)) {
    try { return nestedRecords(JSON.parse(value), depth + 1); } catch { return []; }
  }
  const item = record(value);
  if (!item) return [];
  const direct = [item];
  for (const key of ['Ok', 'data', 'structuredContent', 'result', 'receipt']) {
    if (record(item[key])) direct.push(...nestedRecords(item[key], depth + 1));
  }
  if (Array.isArray(item.content)) {
    for (const block of item.content) {
      const text = record(block)?.text;
      if (!isJsonContainerText(text)) continue;
      try { direct.push(...nestedRecords(JSON.parse(text), depth + 1)); } catch {}
    }
  }
  if (isJsonContainerText(item.text)) {
    try { direct.push(...nestedRecords(JSON.parse(item.text), depth + 1)); } catch {}
  }
  return direct;
}

function validInput(value) {
  const input = record(value);
  if (!input || input.schema_version !== INPUT_SCHEMA || !exactKeys(input, [
    'schema_version', 'interruption', 'decision', 'execution', 'outcome',
    'human_decision', 'feedback_requested',
  ]) || typeof input.feedback_requested !== 'boolean') return null;
  const { interruption, decision, execution, outcome, human_decision: humanDecision } = input;
  if (!exactKeys(interruption, ['resolution', 'question_display_text', 'reason_code'])
    || !RESOLUTIONS.has(interruption.resolution)
    || !validText(interruption.question_display_text, 240, true)
    || !validText(interruption.reason_code, 160, true)
    || !keysWithin(decision, ['summary', 'work_impact', 'basis'], ['judgment_kind', 'inheritance'])
    || !validText(decision.summary, 500, true)
    || !validText(decision.work_impact, 500, true)
    || !validList(decision.basis, validBasisEntry)
    || !validJudgmentKind(decision.judgment_kind)
    || !validInheritance(decision.inheritance)
    || !exactKeys(execution, ['summary', 'artifact_refs'])
    || !validText(execution.summary, 500, true)
    || !validList(execution.artifact_refs, (entry) => {
      const artifact = record(entry);
      return artifact && exactKeys(artifact, artifact.label === undefined
        ? ['kind', 'ref'] : ['kind', 'ref', 'label'])
        && validText(artifact.kind, 160) && validText(artifact.ref, 800)
        && (artifact.label === undefined || validText(artifact.label, 200));
    })
    || !exactKeys(outcome, ['status', 'summary', 'evidence_refs'])
    || !OUTCOME_STATUSES.has(outcome.status)
    || !validText(outcome.summary, 500, true)
    || !validList(outcome.evidence_refs, (entry) => exactKeys(entry, ['kind', 'tool_use_id', 'subject_ref', 'label'])
      && EVIDENCE_KINDS.has(entry.kind)
      && validText(entry.tool_use_id, 160) && validText(entry.subject_ref, 800)
      && validText(entry.label, 200))) return null;
  if (interruption.resolution === 'continued_without_human'
    && (!interruption.question_display_text || !decision.summary || humanDecision !== null)) return null;
  if (interruption.resolution === 'continued_without_human'
    && outcome.status === 'not_applicable') return null;
  if (outcome.status === 'outcome_verified'
    && (!outcome.summary || outcome.evidence_refs.length === 0)) return null;
  if (interruption.resolution === 'human_required') {
    if (!exactKeys(humanDecision, ['question', 'why_human', 'options'])
      || !validText(humanDecision.question, 500)
      || !validText(humanDecision.why_human, 500)
      || !validList(humanDecision.options, (entry) => exactKeys(entry, ['id', 'label', 'impact'])
        && validText(entry.id, 160) && validText(entry.label, 200) && validText(entry.impact, 500))
      || humanDecision.options.length === 0) return null;
  } else if (humanDecision !== null) return null;
  return input;
}

export function extractJudgmentValueProofInput(response) {
  for (const item of nestedRecords(response)) {
    const input = validInput(item);
    if (input) return input;
  }
  return null;
}

export function latestJudgmentValueProofEvent(events) {
  if (!Array.isArray(events)) return null;
  const successful = events.filter((event) => (
    event?.event_kind === 'value_proof'
    && event.success === true
    && validInput(event.safe_metadata?.value_proof)
  ));
  if (successful.length > 1) throw new Error('judgment_value_proof_multiple');
  return successful[0] ?? null;
}

function relativeFileRef(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.replaceAll('\\', '/').replace(/^\.\//u, '');
  if (!normalized || normalized.startsWith('/') || normalized === '..'
    || normalized.startsWith('../') || normalized.includes('/../')) return null;
  return normalized;
}

function sameSubjectRef(left, right) {
  if (left === right) return true;
  const normalizedLeft = typeof left === 'string' ? left.replaceAll('\\', '/') : '';
  const normalizedRight = typeof right === 'string' ? right.replaceAll('\\', '/') : '';
  const leftRelative = relativeFileRef(normalizedLeft);
  const rightRelative = relativeFileRef(normalizedRight);
  return (leftRelative && normalizedRight.startsWith('/')
      && normalizedRight.endsWith(`/${leftRelative}`))
    || (rightRelative && normalizedLeft.startsWith('/')
      && normalizedLeft.endsWith(`/${rightRelative}`));
}

function eventDigestBound(source) {
  return /^[0-9a-f]{64}$/u.test(String(source?.input_digest ?? ''))
    && /^[0-9a-f]{64}$/u.test(String(source?.response_digest ?? ''));
}

// Host-observed facts that make one recorded tool event citable as value-proof
// evidence. The Host announces these to the model so it can cite the Host's
// tool_use_id; the model chooses which event to cite but cannot add subjects.
// Citing a candidate is still only a pointer: verifiedEvidence re-checks it.
export function judgmentValueProofEvidenceCandidate(event) {
  if (event?.success !== true || typeof event.tool_use_id !== 'string' || !event.tool_use_id
    || !eventDigestBound(event)) return null;
  if (['execution', 'write'].includes(event.event_kind)) {
    const subjectRefs = Array.isArray(event.safe_metadata?.artifact_refs)
      ? [...new Set(event.safe_metadata.artifact_refs.filter((ref) => typeof ref === 'string' && ref))]
      : [];
    return subjectRefs.length > 0
      ? { tool_use_id: event.tool_use_id, kind: 'tool_event', subject_refs: subjectRefs }
      : null;
  }
  const subjectRef = event.safe_metadata?.subject_ref;
  if (['search', 'retrieve'].includes(event.event_kind)
    && event.safe_metadata?.retrieval_outcome === 'result'
    && typeof subjectRef === 'string' && subjectRef
    && sameSubjectRef(event.query_excerpt, subjectRef)) {
    return { tool_use_id: event.tool_use_id, kind: 'canonical_readback', subject_refs: [subjectRef] };
  }
  return null;
}

function verifiedEvidence(input, events, valueProofEvent) {
  const byToolUseId = new Map(events.map((event) => [event.tool_use_id, event]));
  const valueProofSequence = Number.isSafeInteger(valueProofEvent?.event_sequence)
    ? valueProofEvent.event_sequence
    : null;
  return input.outcome.evidence_refs.map((evidence) => {
    const source = byToolUseId.get(evidence.tool_use_id);
    const sourceSequence = Number.isSafeInteger(source?.event_sequence) ? source.event_sequence : null;
    const artifactBound = input.execution.artifact_refs.some((artifact) => (
      sameSubjectRef(artifact.ref, evidence.subject_ref)
    ));
    const digestBound = eventDigestBound(source);
    const retrievalBound = sameSubjectRef(source?.query_excerpt, evidence.subject_ref)
      && sameSubjectRef(source?.safe_metadata?.subject_ref, evidence.subject_ref)
      && source?.safe_metadata?.retrieval_outcome === 'result'
      && digestBound;
    const executionBound = ['execution', 'write'].includes(source?.event_kind)
      && Array.isArray(source?.safe_metadata?.artifact_refs)
      && source.safe_metadata.artifact_refs.some((ref) => sameSubjectRef(ref, evidence.subject_ref))
      && digestBound;
    const evidenceBound = evidence.kind === 'canonical_readback'
      ? ['search', 'retrieve'].includes(source?.event_kind) && retrievalBound
      : evidence.kind === 'tool_event'
        ? executionBound
        : false;
    const eligible = source?.success === true
      && artifactBound
      && evidenceBound
      && !['state', 'value_proof'].includes(source.event_kind)
      && (valueProofSequence === null || (sourceSequence !== null && sourceSequence < valueProofSequence));
    return {
      kind: evidence.kind,
      ref: source && digestBound
        ? `judgment-tool-event:sha256:${sha256(canonicalJson({
          tool_use_id: evidence.tool_use_id,
          input_digest: source.input_digest,
          response_digest: source.response_digest,
          subject_ref: evidence.subject_ref,
        }))}`
        : `judgment-tool-event:sha256:${sha256(evidence.tool_use_id)}`,
      status: eligible ? 'verified' : 'unconfirmed',
      label: evidence.label,
    };
  });
}

function executionStatus(stopState) {
  if (stopState?.status === 'completed') return 'completed';
  if (stopState?.status === 'waiting_human') return 'not_started';
  if (stopState?.status === 'pending') return 'executing';
  return 'blocked';
}

function verifiedInterruptionCandidate(input, candidate, stopState) {
  const source = record(candidate);
  if (!source) throw new Error('judgment_value_proof_interruption_unbound');
  const resolution = input.interruption.resolution;
  if (source.resolution !== resolution) {
    throw new Error('judgment_value_proof_interruption_mismatch');
  }
  const sourceQuestion = typeof source.question_display_text === 'string'
    ? source.question_display_text.trim()
    : '';
  const inputQuestion = typeof input.interruption.question_display_text === 'string'
    ? input.interruption.question_display_text.trim()
    : '';
  if (!sourceQuestion || sourceQuestion !== inputQuestion) {
    throw new Error('judgment_value_proof_interruption_mismatch');
  }
  if (source.question_digest && source.question_digest !== `sha256:${sha256(sourceQuestion)}`) {
    throw new Error('judgment_value_proof_interruption_digest_mismatch');
  }
  if (resolution === 'human_required') {
    if (stopState?.status !== 'waiting_human'
      || input.human_decision?.question.trim() !== sourceQuestion) {
      throw new Error('judgment_value_proof_human_decision_mismatch');
    }
  }
  return {
    resolution,
    question_display_text: sourceQuestion,
    question_digest: `sha256:${sha256(sourceQuestion)}`,
    reason_code: typeof source.reason_code === 'string' ? source.reason_code : null,
  };
}

/**
 * @param {{
 *   turnRef: string,
 *   valueProofEvent: unknown,
 *   events: readonly unknown[],
 *   stopState?: unknown,
 *   finalizedAt: string,
 *   interruptionCandidate?: unknown
 * }} options
 */
export function buildJudgmentValueProofProjection({
  turnRef,
  valueProofEvent,
  events,
  stopState,
  finalizedAt,
  interruptionCandidate,
}) {
  const input = validInput(valueProofEvent?.safe_metadata?.value_proof);
  if (!input) return null;
  const interruption = verifiedInterruptionCandidate(input, interruptionCandidate, stopState);
  const evidenceRefs = verifiedEvidence(input, events, valueProofEvent);
  const requestedOutcomeStatus = input.outcome.status;
  const eventSequenceByToolUseId = new Map(events.map((event) => [
    event?.tool_use_id,
    Number.isSafeInteger(event?.event_sequence) ? event.event_sequence : null,
  ]));
  const everyArtifactHasExecutionAndReadback = input.execution.artifact_refs.length > 0
    && input.execution.artifact_refs.every((artifact) => {
      const refs = input.outcome.evidence_refs
        .map((evidence, index) => ({ evidence, projected: evidenceRefs[index] }))
        .filter(({ evidence, projected }) => (
          sameSubjectRef(evidence.subject_ref, artifact.ref) && projected?.status === 'verified'
        ));
      const executions = refs.filter(({ evidence }) => evidence.kind === 'tool_event');
      const readbacks = refs.filter(({ evidence }) => evidence.kind === 'canonical_readback');
      return executions.some(({ evidence: executionEvidence }) => {
        const executionSequence = eventSequenceByToolUseId.get(executionEvidence.tool_use_id);
        return Number.isSafeInteger(executionSequence) && readbacks.some(({ evidence: readbackEvidence }) => {
          const readbackSequence = eventSequenceByToolUseId.get(readbackEvidence.tool_use_id);
          return Number.isSafeInteger(readbackSequence) && executionSequence < readbackSequence;
        });
      });
    });
  const outcomeStatus = requestedOutcomeStatus === 'outcome_verified'
    && evidenceRefs.length > 0
    && evidenceRefs.every((evidence) => evidence.status === 'verified')
    && everyArtifactHasExecutionAndReadback
    ? 'outcome_verified'
    : requestedOutcomeStatus === 'not_applicable'
      ? 'not_applicable'
      : 'unconfirmed';
  const execution = executionStatus(stopState);
  const resolution = interruption.resolution;
  const state = resolution === 'human_required'
    ? 'waiting_human'
    : execution === 'completed'
      ? outcomeStatus === 'outcome_verified' ? 'outcome_verified' : 'unconfirmed'
      : execution === 'executing' ? 'executing' : 'blocked';
  const proof = {
    schema_version: 'brainbase-judgment-value-proof-v1',
    intent_id: `intent_${turnRef}`,
    decision_attempt_id: `decision_${sha256(valueProofEvent.tool_use_id)}`,
    recorded_at: finalizedAt,
    state,
    interruption: {
      resolution,
      question_display_text: interruption.question_display_text,
      question_digest: interruption.question_digest,
      reason_code: interruption.reason_code,
      human_reason: input.human_decision?.why_human ?? null,
    },
    decision: {
      summary: input.decision.summary,
      work_impact: input.decision.work_impact,
      basis: input.decision.basis,
      // Reuse is claimed only when the judgment recorded what it reused; otherwise it stays unconfirmed.
      prior_learning_reused: input.decision.inheritance?.sources?.length > 0 ? true : 'unconfirmed',
      ...(input.decision.judgment_kind !== undefined ? { judgment_kind: input.decision.judgment_kind } : {}),
      ...(input.decision.inheritance !== undefined ? { inheritance: input.decision.inheritance } : {}),
    },
    execution: {
      status: execution,
      summary: input.execution.summary,
      artifact_refs: input.execution.artifact_refs,
    },
    outcome: {
      status: outcomeStatus,
      summary: input.outcome.summary,
      evidence_refs: evidenceRefs,
    },
    human_decision: input.human_decision,
    feedback: {
      status: input.feedback_requested ? 'pending' : 'none',
      summary: null,
      evidence_ref: null,
    },
  };
  return validateJudgmentValueProof(proof);
}

export function judgmentValueProofDigest(proof) {
  return `sha256:${sha256(canonicalJson(validateJudgmentValueProof(proof)))}`;
}

export function renderJudgmentValueProofSurface(proof) {
  if (!proof) return null;
  const surface = proof.interruption.resolution === 'human_required'
    ? renderJudgmentHumanDecisionRequest(proof)
    : renderJudgmentValueProofCompletion(proof);
  if (!surface || proof.interruption.resolution !== 'continued_without_human') return surface;
  const lines = surface.split('\n');
  if (proof.state === 'unconfirmed') {
    lines[0] = 'Brainbase判断結果（確認待ち）';
  }
  const correctionIndex = lines.findIndex((line) => line.startsWith('修正する場合:'));
  const insertionIndex = correctionIndex >= 0 ? correctionIndex : lines.length;
  lines.splice(
    insertionIndex,
    0,
    `聞かずに進めた確認: ${proof.interruption.question_display_text}`,
    `実行範囲: ${proof.execution.summary ?? '記録なし'}`,
  );
  return lines.join('\n');
}

export function renderJudgmentValueProofAttentionSurface(attention) {
  if (!attention) return null;
  // The human-decision surface already contains the question, reason, options,
  // and their impacts. Keep the immutable attention artifact for audit/replay,
  // but do not render a second, less detailed copy to the user.
  if (attention.kind === 'human_decision') return null;
  return [
    `要確認: ${attention.title}`,
    `内容: ${attention.summary}`,
    ...(attention.suggested_actions.length > 0
      ? [`次の対応: ${attention.suggested_actions.join(' / ')}`]
      : []),
  ].join('\n');
}

export function projectJudgmentValueProofCompanionAttention(proof) {
  return proof ? projectJudgmentValueProofAttention(proof) : null;
}

// Owner feedback given in conversation. The MCP tool only validates; the Host
// appends it to the same record the owner's review page reads (OSS P13).
function validFeedbackInput(value) {
  const input = record(value);
  if (!input || input.schema_version !== FEEDBACK_INPUT_SCHEMA
    || !exactKeys(input, ['schema_version', 'target_turn_ref', 'status', 'summary', 'target_layer'])
    || !(input.target_turn_ref === null
      || (typeof input.target_turn_ref === 'string' && TURN_REF_PATTERN.test(input.target_turn_ref)))
    || typeof input.status !== 'string' || !Object.hasOwn(FEEDBACK_STATUS_LABELS, input.status)
    || !validText(input.summary, 500, true)
    || !(input.target_layer === null
      || (typeof input.target_layer === 'string' && Object.hasOwn(FEEDBACK_LAYER_LABELS, input.target_layer)))) return null;
  if (['corrected', 'reverted'].includes(input.status) && input.summary === null) return null;
  if (input.status === 'corrected' && input.target_layer === null) return null;
  if (input.status === 'next_time_ask' && input.target_layer !== 'delegation') return null;
  if (['accepted', 'reverted'].includes(input.status) && input.target_layer !== null) return null;
  return input;
}

export function extractJudgmentValueProofFeedbackInput(response) {
  for (const item of nestedRecords(response)) {
    const input = validFeedbackInput(item);
    if (input) return input;
  }
  return null;
}

async function readSavedValueProof(path) {
  try {
    return validateJudgmentValueProof(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    return null;
  }
}

async function resolveFeedbackTarget(targetTurnRef, sessionRef, journalRoot) {
  if (targetTurnRef) {
    const proof = await readSavedValueProof(join(journalRoot, `${targetTurnRef}${VALUE_PROOF_FILE_SUFFIX}`));
    return proof ? { turn_ref: targetTurnRef, proof } : null;
  }
  if (typeof sessionRef !== 'string' || !SESSION_REF_PATTERN.test(sessionRef)) return null;
  let names;
  try {
    names = await readdir(join(journalRoot, sessionRef));
  } catch {
    return null;
  }
  let latest = null;
  for (const name of names.filter((entry) => entry.endsWith(VALUE_PROOF_FILE_SUFFIX)).sort()) {
    const proof = await readSavedValueProof(join(journalRoot, sessionRef, name));
    if (proof && (!latest || proof.recorded_at >= latest.proof.recorded_at)) {
      latest = { turn_ref: `${sessionRef}/${name.slice(0, -VALUE_PROOF_FILE_SUFFIX.length)}`, proof };
    }
  }
  return latest;
}

/**
 * Saves owner feedback for a judgment in the Host journal. The journal files are
 * never modified. The OSS store is loaded here, not at module load, so an older
 * runtime package only disables feedback instead of every hook event.
 *
 * @param {{
 *   input: unknown,
 *   sessionRef?: string | null,
 *   journalRoot: string,
 *   dataDir?: string | null,
 *   now?: Date,
 *   loadReviewModule?: () => Promise<Pick<typeof import('./judgment-value-proof-review.js'), 'recordJudgmentValueProofFeedback'>>
 * }} options
 */
export async function recordJudgmentValueProofFeedbackFromHost({
  input,
  sessionRef,
  journalRoot,
  dataDir = null,
  now = undefined,
  loadReviewModule = () => import('./judgment-value-proof-review.js'),
}) {
  const feedback = validFeedbackInput(input);
  if (!feedback) return { status: 'rejected', feedback: null, target: null, record: null };
  const found = await resolveFeedbackTarget(feedback.target_turn_ref, sessionRef, journalRoot);
  if (!found) return { status: 'target_not_found', feedback, target: null, record: null };
  const target = {
    turn_ref: found.turn_ref,
    question_display_text: found.proof.interruption.question_display_text
      ?? found.proof.human_decision?.question ?? null,
  };
  let review = null;
  try {
    review = await loadReviewModule();
  } catch {}
  if (typeof review?.recordJudgmentValueProofFeedback !== 'function') {
    return { status: 'store_unavailable', feedback, target, record: null };
  }
  try {
    const { record: saved, created } = await review.recordJudgmentValueProofFeedback({
      ...(dataDir ? { dataDir } : {}),
      intent_id: found.proof.intent_id,
      decision_attempt_id: found.proof.decision_attempt_id,
      status: feedback.status,
      summary: feedback.summary,
      target_layer: feedback.target_layer,
      ...(now ? { now } : {}),
    });
    return { status: created ? 'recorded' : 'already_recorded', feedback, target, record: saved };
  } catch {
    return { status: 'rejected', feedback, target, record: null };
  }
}

export function renderJudgmentValueProofFeedbackResult(result) {
  const question = result?.target?.question_display_text ?? '質問の記録なし';
  if (['recorded', 'already_recorded'].includes(result?.status)) {
    const { status, target_layer: layer } = result.feedback;
    const evaluation = `${FEEDBACK_STATUS_LABELS[status]}${layer ? `（直す層: ${FEEDBACK_LAYER_LABELS[layer]}）` : ''}`;
    return {
      systemMessage: `📝 Brainbase判断の評価を記録: 「${question}」への判断 → ${evaluation}${result.status === 'already_recorded' ? '（同じ評価は記録済み）' : ''}`,
      modelContext: `Hostが所有者の評価を保存した（${result.status}）。対象: turn_ref=${result.target.turn_ref}、確認「${question}」。評価=${status}、層=${layer ?? 'なし'}。見返し画面（review:serve）にも同じ評価が表示される。`,
    };
  }
  const code = `judgment_value_proof_feedback_${result?.status ?? 'rejected'}`;
  const reason = {
    target_not_found: result?.feedback?.target_turn_ref
      ? '指定したturn_refに判断価値記録が無い'
      : 'このスレッドに判断価値記録が無い',
    store_unavailable: 'hookの稼働環境で評価の保存先（OSS judgment-value-proof-review）を読み込めない',
  }[result?.status] ?? '評価の形式が保存先の規則に合わない';
  return {
    systemMessage: `⚠️ Brainbase判断の評価を記録できませんでした（${code}）: ${reason}`,
    modelContext: `評価は保存されていない（${code}: ${reason}）。所有者に保存済みと答えない。対象の判断や評価の内容を所有者に確かめる。`,
  };
}
