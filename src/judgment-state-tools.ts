import type { Tool } from '@modelcontextprotocol/sdk/types.js';

import {
  judgmentNodeEvidenceHighRiskCategory,
  type JudgmentNodeEvidenceHighRiskCategory,
} from './judgment-node-evidence.js';

export type JudgmentStopState = {
  schema_version: 'brainbase-stop-state-v1';
  status: 'completed' | 'pending' | 'waiting_human';
  pending_safe_work: boolean;
  runtime_reason_code: string | null;
  remaining_work?: JudgmentRemainingWork;
  continuation_assessment?: ContinuationAssessment;
};

export type JudgmentRemainingWork = {
  question: string;
  next_action: string;
  expected_evidence: string;
};

export type ContinuationAssessment = {
  schema_version: 'brainbase-continuation-assessment-v1';
  kg: ContinuationKnowledgeAssessment;
  authority: ContinuationAuthorityAssessment;
  remaining_work: { status: 'none' | 'pending' | 'blocked'; reason: string };
  execution_event_ids: string[];
  readback_event_ids: string[];
};

export type ContinuationKnowledgeAssessment = {
  required: boolean;
  search_tool_use_id: string | null;
  answer_tool_use_id: string | null;
  question_digest: string | null;
  status: 'not_required' | 'resolved' | 'unavailable' | 'ambiguous' | 'conflicting' | 'stale' | 'no_answer';
  application: 'applied' | 'not_applicable' | 'uncertain';
  reason: string;
};

export type ContinuationAuthorityAssessment = {
  basis: 'request_and_existing_authority';
  receipt_digest: string;
  scope_summary: string;
  evidence_tool_use_ids: string[];
};

export const judgmentStateTools: Tool[] = [{
  name: 'brainbase_judgment_state_record',
  description: 'Record the current judgment episode execution state out of band. Call exactly once as the final tool call for runtime 2.4 implementation or operation turns and engineering or operations answer, investigate, or diagnose turns when requested by the Host. When safe work remains, include remaining_work with the concrete question, next action, and expected evidence; never copy this state into the user-facing answer. A Personal KG answer cannot substitute for the person\'s input or acceptance operation: when only the person\'s approval or acceptance remains, use status=waiting_human, pending_safe_work=false, and missing_authority; use required_input_unavailable only for genuinely unavailable input or evidence after the existing Personal KG preflight, unless the Host supplied another confirmed reason. Retain the existing Task, result, and readback evidence. Do not invent a runtime reason outside the Host contract, and do not auto-approve or mutate input or state.',
  inputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['completed', 'pending', 'waiting_human'] },
      pending_safe_work: { type: 'boolean' },
      runtime_reason_code: {
        type: ['string', 'null'],
        description: 'Use the Host-confirmed reason when supplied. A Personal KG answer cannot substitute for the person\'s approval or acceptance: use missing_authority for that person-only operation, and use required_input_unavailable only for genuinely unavailable input or evidence after the existing Personal KG preflight. Retain Task, result, and readback evidence; do not invent a runtime reason outside the Host contract or auto-approve or mutate input or state.',
      },
      remaining_work: {
        type: 'object',
        properties: {
          question: { type: 'string', minLength: 1, maxLength: 1200 },
          next_action: { type: 'string', minLength: 1, maxLength: 1200 },
          expected_evidence: { type: 'string', minLength: 1, maxLength: 1200 },
        },
        required: ['question', 'next_action', 'expected_evidence'],
        additionalProperties: false,
      },
      continuation_assessment: {
        type: 'object',
        properties: {
          schema_version: { type: 'string', const: 'brainbase-continuation-assessment-v1' },
          kg: {
            type: 'object',
            properties: {
              required: { type: 'boolean' },
              search_tool_use_id: { type: ['string', 'null'], maxLength: 240 },
              answer_tool_use_id: { type: ['string', 'null'], maxLength: 240 },
              question_digest: { type: ['string', 'null'], pattern: '^sha256:[a-f0-9]{64}$' },
              status: { type: 'string', enum: ['not_required', 'resolved', 'unavailable', 'ambiguous', 'conflicting', 'stale', 'no_answer'] },
              application: { type: 'string', enum: ['applied', 'not_applicable', 'uncertain'] },
              reason: { type: 'string', minLength: 1, maxLength: 1200 },
            },
            required: ['required', 'search_tool_use_id', 'answer_tool_use_id', 'question_digest', 'status', 'application', 'reason'],
            additionalProperties: false,
          },
          authority: {
            type: 'object',
            properties: {
              basis: { type: 'string', const: 'request_and_existing_authority' },
              receipt_digest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
              scope_summary: { type: 'string', minLength: 1, maxLength: 1200 },
              evidence_tool_use_ids: { type: 'array', maxItems: 32, items: { type: 'string', minLength: 1, maxLength: 240 } },
            },
            required: ['basis', 'receipt_digest', 'scope_summary', 'evidence_tool_use_ids'],
            additionalProperties: false,
          },
          remaining_work: {
            type: 'object',
            properties: {
              status: { type: 'string', enum: ['none', 'pending', 'blocked'] },
              reason: { type: 'string', minLength: 1, maxLength: 1200 },
            },
            required: ['status', 'reason'],
            additionalProperties: false,
          },
          execution_event_ids: { type: 'array', maxItems: 32, items: { type: 'string', minLength: 1, maxLength: 240 } },
          readback_event_ids: { type: 'array', maxItems: 32, items: { type: 'string', minLength: 1, maxLength: 240 } },
        },
        required: ['schema_version', 'kg', 'authority', 'remaining_work', 'execution_event_ids', 'readback_event_ids'],
        additionalProperties: false,
      },
    },
    required: ['status', 'pending_safe_work', 'runtime_reason_code'],
    additionalProperties: false,
  },
}];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeNullableString(value: unknown): unknown {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '') ? null : value;
}

function isValidState(args: Record<string, unknown>): boolean {
  const keys = Object.keys(args).sort();
  const baseKeys = ['pending_safe_work', 'runtime_reason_code', 'status'];
  const hasRemainingWork = Object.hasOwn(args, 'remaining_work');
  const hasContinuationAssessment = Object.hasOwn(args, 'continuation_assessment');
  const expectedKeys = [...baseKeys, ...(hasRemainingWork ? ['remaining_work'] : []), ...(hasContinuationAssessment ? ['continuation_assessment'] : [])].sort();
  if (keys.join(',') !== expectedKeys.join(',')
    || !['completed', 'pending', 'waiting_human'].includes(String(args.status))
    || typeof args.pending_safe_work !== 'boolean'
    || !(args.runtime_reason_code === null || (typeof args.runtime_reason_code === 'string' && args.runtime_reason_code.trim() !== ''))) return false;
  if (hasContinuationAssessment && !isValidContinuationAssessment(args.continuation_assessment)) return false;
  if (!hasRemainingWork) return true;
  if (!isPlainObject(args.remaining_work)) return false;
  const work = args.remaining_work;
  return Object.keys(work).sort().join(',') === 'expected_evidence,next_action,question'
    && Object.values(work).every((value) => typeof value === 'string' && value.trim() === value && value.length >= 1 && value.length <= 1200)
    && args.status === 'pending' && args.pending_safe_work === true && args.runtime_reason_code === null;
}

const continuationIdPattern = /^[A-Za-z0-9._:-]{1,240}$/u;

function isValidContinuationIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 32 && new Set(value).size === value.length
    && value.every((id) => typeof id === 'string' && continuationIdPattern.test(id));
}

function isValidContinuationAssessment(value: unknown): value is ContinuationAssessment {
  if (!isPlainObject(value)
    || Object.keys(value).sort().join(',') !== 'authority,execution_event_ids,kg,readback_event_ids,remaining_work,schema_version'
    || value.schema_version !== 'brainbase-continuation-assessment-v1'
    || !isPlainObject(value.kg) || !isPlainObject(value.authority) || !isPlainObject(value.remaining_work)) return false;
  const { kg, authority, remaining_work: remaining } = value;
  if (Object.keys(kg).sort().join(',') !== 'answer_tool_use_id,application,question_digest,reason,required,search_tool_use_id,status'
    || typeof kg.required !== 'boolean'
    || !['not_required', 'resolved', 'unavailable', 'ambiguous', 'conflicting', 'stale', 'no_answer'].includes(String(kg.status))
    || !['applied', 'not_applicable', 'uncertain'].includes(String(kg.application))
    || typeof kg.reason !== 'string' || kg.reason.trim() !== kg.reason || kg.reason.length < 1 || kg.reason.length > 1200
    || !(kg.search_tool_use_id === null || (typeof kg.search_tool_use_id === 'string' && continuationIdPattern.test(kg.search_tool_use_id)))
    || !(kg.answer_tool_use_id === null || (typeof kg.answer_tool_use_id === 'string' && continuationIdPattern.test(kg.answer_tool_use_id)))
    || !(kg.question_digest === null || (typeof kg.question_digest === 'string' && /^sha256:[a-f0-9]{64}$/u.test(kg.question_digest)))) return false;
  if (Object.keys(authority).sort().join(',') !== 'basis,evidence_tool_use_ids,receipt_digest,scope_summary'
    || authority.basis !== 'request_and_existing_authority'
    || typeof authority.receipt_digest !== 'string' || !/^[a-f0-9]{64}$/u.test(authority.receipt_digest)
    || typeof authority.scope_summary !== 'string' || authority.scope_summary.trim() !== authority.scope_summary
    || authority.scope_summary.length < 1 || authority.scope_summary.length > 1200
    || !isValidContinuationIds(authority.evidence_tool_use_ids)) return false;
  if (Object.keys(remaining).sort().join(',') !== 'reason,status'
    || typeof remaining.reason !== 'string' || remaining.reason.trim() !== remaining.reason
    || remaining.reason.length < 1 || remaining.reason.length > 1200
    || !['none', 'pending', 'blocked'].includes(String(remaining.status))) return false;
  return isValidContinuationIds(value.execution_event_ids) && isValidContinuationIds(value.readback_event_ids);
}

// Parse JSON-text continuation_assessment from stale-schema clients and normalize omitted/whitespace nullable fields to null.
function parseStringifiedContinuationAssessment(args: Record<string, unknown>): Record<string, unknown> {
  if (typeof args.continuation_assessment !== 'string') return args;
  try { return { ...args, continuation_assessment: JSON.parse(args.continuation_assessment) }; } catch { return args; }
}

export function normalizeStateToolArgs(rawArgs: Record<string, unknown>): Record<string, unknown> {
  const args = parseStringifiedContinuationAssessment(rawArgs);
  const normalized: Record<string, unknown> = { ...args, runtime_reason_code: normalizeNullableString(args.runtime_reason_code) };
  if (Object.hasOwn(args, 'continuation_assessment') && isPlainObject(args.continuation_assessment) && isPlainObject(args.continuation_assessment.kg)) {
    const kg = args.continuation_assessment.kg;
    normalized.continuation_assessment = {
      ...args.continuation_assessment,
      kg: {
        ...kg,
        search_tool_use_id: normalizeNullableString(kg.search_tool_use_id),
        answer_tool_use_id: normalizeNullableString(kg.answer_tool_use_id),
        question_digest: normalizeNullableString(kg.question_digest),
      },
    };
  }
  return normalized;
}

export async function handleJudgmentStateToolCall(
  name: string,
  rawArgs: Record<string, unknown>,
): Promise<{ status: 'ok'; data: JudgmentStopState } | { status: 'error'; error: { code: string; message: string } } | null> {
  if (name !== 'brainbase_judgment_state_record') return null;
  const args = normalizeStateToolArgs(rawArgs);
  if (!isValidState(args)) {
    return {
      status: 'error',
      error: {
        code: 'judgment_state_invalid',
        message: 'Judgment state does not match brainbase-stop-state-v1. remaining_work is allowed only with status=pending, pending_safe_work=true, and runtime_reason_code=null; waiting_human must omit remaining_work and use pending_safe_work=false with an allowed reason.',
      },
    };
  }
  return {
    status: 'ok',
    data: {
      schema_version: 'brainbase-stop-state-v1',
      status: args.status as JudgmentStopState['status'],
      pending_safe_work: args.pending_safe_work as boolean,
      runtime_reason_code: args.runtime_reason_code as string | null,
      ...(Object.hasOwn(args, 'remaining_work') ? { remaining_work: args.remaining_work as JudgmentRemainingWork } : {}),
      ...(Object.hasOwn(args, 'continuation_assessment') ? { continuation_assessment: args.continuation_assessment as ContinuationAssessment } : {}),
    },
  };
}

/*
 * RFC-004B stage 1: whether a Host Stop may record a routine completion itself.
 *
 * `BRAINBASE_JUDGMENT_STOP_STATE` is read after trimming and lower-casing.
 *   strict              every required turn needs an explicit state record
 *                       (default; unset, empty and unknown values too)
 *   implicit_completed  ordinary turns may be stamped completed by the Host;
 *                       high-risk turns, escalations and confirmation
 *                       markers still need an explicit state record
 *
 * These helpers are pure and never change the state record tool itself.
 */

export type JudgmentStopStateMode = 'strict' | 'implicit_completed';

export const JUDGMENT_STOP_STATE_ENV = 'BRAINBASE_JUDGMENT_STOP_STATE';

const CONFIRMATION_MARKER = '⚠️ 確認が必要[';

export function resolveJudgmentStopStateMode(
  env: Record<string, string | undefined> = process.env,
): JudgmentStopStateMode {
  const value = env[JUDGMENT_STOP_STATE_ENV];
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return text === 'implicit_completed' ? 'implicit_completed' : 'strict';
}

export type ImplicitCompletedStopStateRecord = {
  schema_version: 'brainbase-stop-state-v1';
  status: 'completed';
  pending_safe_work: false;
  runtime_reason_code: null;
  implicit: true;
};

export type JudgmentStopStatePolicyReason =
  | 'not_required'
  | 'already_recorded'
  | 'strict_mode'
  | 'high_risk_turn'
  | 'autonomy_escalate'
  | 'confirmation_marker'
  | 'implicit_completed';

export type JudgmentStopStatePolicyEvaluation = {
  mode: JudgmentStopStateMode;
  explicit_required: boolean;
  reason: JudgmentStopStatePolicyReason;
  high_risk_category: JudgmentNodeEvidenceHighRiskCategory | null;
  implicit_record: ImplicitCompletedStopStateRecord | null;
};

export function evaluateJudgmentStopStatePolicy(input: {
  receipt: unknown;
  baseStateRequired: boolean;
  hasExplicitStateRecord: boolean;
  assistantText?: string | null;
  mode?: JudgmentStopStateMode;
  env?: Record<string, string | undefined>;
}): JudgmentStopStatePolicyEvaluation {
  const mode = input.mode ?? resolveJudgmentStopStateMode(input.env);
  if (!input.baseStateRequired) {
    return { mode, explicit_required: false, reason: 'not_required', high_risk_category: null, implicit_record: null };
  }
  if (input.hasExplicitStateRecord) {
    return { mode, explicit_required: false, reason: 'already_recorded', high_risk_category: null, implicit_record: null };
  }
  const highRiskCategory = judgmentNodeEvidenceHighRiskCategory(input.receipt);
  const explicit = (
    reason: JudgmentStopStatePolicyReason,
    category = highRiskCategory,
  ): JudgmentStopStatePolicyEvaluation => ({
    mode,
    explicit_required: true,
    reason,
    high_risk_category: category,
    implicit_record: null,
  });
  if (mode === 'strict') return explicit('strict_mode');
  if (highRiskCategory !== null) return explicit('high_risk_turn');
  const receipt = input.receipt;
  const classification = isPlainObject(receipt) ? receipt.classification : null;
  // A partial receipt can mark an authority change without a risk rating.
  // Require a stop record here while keeping scoped evidence calibration intact.
  if (
    isPlainObject(classification)
    && classification.risk === undefined
    && (classification.action_kind === 'write' || classification.action_kind === 'external')
    && Array.isArray(classification.signals)
    && classification.signals.includes('authority_boundary')
  ) return explicit('high_risk_turn', 'schema_or_authority_change');
  if (
    typeof receipt === 'object'
    && receipt !== null
    && (receipt as Record<string, unknown>).autonomy_decision === 'escalate'
  ) return explicit('autonomy_escalate');
  if (typeof input.assistantText === 'string' && input.assistantText.includes(CONFIRMATION_MARKER)) {
    return explicit('confirmation_marker');
  }
  return {
    mode,
    explicit_required: false,
    reason: 'implicit_completed',
    high_risk_category: null,
    implicit_record: {
      schema_version: 'brainbase-stop-state-v1',
      status: 'completed',
      pending_safe_work: false,
      runtime_reason_code: null,
      implicit: true,
    },
  };
}
