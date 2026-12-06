import type { Tool } from '@modelcontextprotocol/sdk/types.js';

export type JudgmentValueProofBasisLayer = 'philosophy' | 'objective' | 'world_model' | 'method' | 'constraint' | 'other';

export type JudgmentValueProofInheritanceInput = {
  sources: Array<{ kind: 'judgment' | 'method' | 'decision' | 'other'; ref: string; version: string | null; label: string }>;
  same_conditions: string[];
  rechecked_conditions: string[];
};

export type JudgmentValueProofInputV1 = {
  schema_version: 'brainbase-judgment-value-proof-input-v1';
  interruption: {
    resolution: 'continued_without_human' | 'human_required';
    question_display_text: string | null;
    reason_code: string | null;
  };
  decision: {
    summary: string | null;
    work_impact: string | null;
    basis: Array<{ entity_id: string; application: string; layer?: JudgmentValueProofBasisLayer; version?: string | null }>;
    judgment_kind?: { key: string; label: string } | null;
    inheritance?: JudgmentValueProofInheritanceInput | null;
  };
  execution: {
    summary: string | null;
    artifact_refs: Array<{ kind: string; ref: string; label?: string }>;
  };
  outcome: {
    status: 'outcome_verified' | 'unconfirmed' | 'not_applicable';
    summary: string | null;
    evidence_refs: Array<{
      kind: 'tool_event' | 'artifact' | 'canonical_readback';
      tool_use_id: string;
      subject_ref: string;
      label: string;
    }>;
  };
  human_decision: null | {
    question: string;
    why_human: string;
    options: Array<{ id: string; label: string; impact: string }>;
  };
  feedback_requested: boolean;
};

const TEXT_LIMITS = Object.freeze({
  question: 240,
  summary: 500,
  basis: 500,
  id: 160,
  ref: 800,
  label: 200,
  impact: 500,
  condition: 200,
  version: 64,
});
const BASIS_LAYERS = Object.freeze(['philosophy', 'objective', 'world_model', 'method', 'constraint', 'other']);
const INHERITANCE_SOURCE_KINDS = Object.freeze(['judgment', 'method', 'decision', 'other']);
const JUDGMENT_KIND_KEY = /^[a-z0-9_]{1,64}$/u;
const MAX_ITEMS = 12;
const SECRET_PATTERN = /\b(?:api[_-]?key|password|passwd|secret|token)\s*[:=]\s*\S+|\b(?:sk-[a-z0-9_-]{8,}|ghp_[a-z0-9_]{8,}|github_pat_[a-z0-9_]{8,}|xox[a-z]-[a-z0-9-]{8,})\b/iu;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** Only a string can match an enum; String(['x']) would let an array through. */
function isOneOf(value: unknown, allowed: readonly string[]): value is string {
  return typeof value === 'string' && allowed.includes(value);
}

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

function keysWithin(value: Record<string, unknown>, required: string[], optional: string[]): boolean {
  const keys = Object.keys(value);
  return required.every((key) => keys.includes(key)) && keys.every((key) => required.includes(key) || optional.includes(key));
}

function normalizeNullableString(value: unknown): unknown {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '') ? null : value;
}

function cleanText(value: unknown, limit: number, nullable = false): string | null | undefined {
  if (nullable && (value === undefined || value === null || (typeof value === 'string' && value.trim() === ''))) return null;
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (!text || Array.from(text).length > limit || SECRET_PATTERN.test(text)) return undefined;
  return text;
}

function optionalLabel(value: unknown): string | undefined | null {
  if (value === undefined) return null;
  return cleanText(value, TEXT_LIMITS.label) ?? undefined;
}

function parseBasis(value: unknown): JudgmentValueProofInputV1['decision']['basis'] | null {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return null;
  const result: JudgmentValueProofInputV1['decision']['basis'] = [];
  for (const item of value) {
    const entry = record(item);
    if (!entry || !keysWithin(entry, ['entity_id', 'application'], ['layer', 'version'])) return null;
    const entityId = cleanText(entry.entity_id, TEXT_LIMITS.id);
    const application = cleanText(entry.application, TEXT_LIMITS.basis);
    if (!entityId || !application) return null;
    if (entry.layer !== undefined && !isOneOf(entry.layer, BASIS_LAYERS)) return null;
    const version = entry.version === undefined ? undefined : cleanText(entry.version, TEXT_LIMITS.version, true);
    if (entry.version !== undefined && version === undefined) return null;
    result.push({
      entity_id: entityId,
      application,
      ...(entry.layer !== undefined ? { layer: entry.layer as JudgmentValueProofBasisLayer } : {}),
      ...(entry.version !== undefined ? { version: version ?? null } : {}),
    });
  }
  return result;
}

function parseArtifacts(value: unknown): JudgmentValueProofInputV1['execution']['artifact_refs'] | null {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return null;
  const result: JudgmentValueProofInputV1['execution']['artifact_refs'] = [];
  for (const item of value) {
    const entry = record(item);
    if (!entry || !['kind,ref', 'kind,label,ref'].includes(Object.keys(entry).sort().join(','))) return null;
    const kind = cleanText(entry.kind, TEXT_LIMITS.id);
    const ref = cleanText(entry.ref, TEXT_LIMITS.ref);
    const label = optionalLabel(entry.label);
    if (!kind || !ref || label === undefined) return null;
    result.push({ kind, ref, ...(label ? { label } : {}) });
  }
  return result;
}

function parseEvidence(value: unknown): JudgmentValueProofInputV1['outcome']['evidence_refs'] | null {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return null;
  const result: JudgmentValueProofInputV1['outcome']['evidence_refs'] = [];
  for (const item of value) {
    const entry = record(item);
    if (!entry || !exactKeys(entry, ['kind', 'tool_use_id', 'subject_ref', 'label'])) return null;
    if (!isOneOf(entry.kind, ['tool_event', 'artifact', 'canonical_readback'])) return null;
    const toolUseId = cleanText(entry.tool_use_id, TEXT_LIMITS.id);
    const subjectRef = cleanText(entry.subject_ref, TEXT_LIMITS.ref);
    const label = cleanText(entry.label, TEXT_LIMITS.label);
    if (!toolUseId || !subjectRef || !label) return null;
    result.push({
      kind: entry.kind as JudgmentValueProofInputV1['outcome']['evidence_refs'][number]['kind'],
      tool_use_id: toolUseId,
      subject_ref: subjectRef,
      label,
    });
  }
  return result;
}

/** `undefined` means invalid; the caller treats an absent field separately. */
function parseJudgmentKind(value: unknown): { key: string; label: string } | null | undefined {
  if (value === null) return null;
  const kind = record(value);
  if (!kind || !exactKeys(kind, ['key', 'label']) || typeof kind.key !== 'string' || !JUDGMENT_KIND_KEY.test(kind.key)) return undefined;
  const label = cleanText(kind.label, TEXT_LIMITS.label);
  return label ? { key: kind.key, label } : undefined;
}

function parseConditions(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return null;
  const result: string[] = [];
  for (const item of value) {
    const condition = cleanText(item, TEXT_LIMITS.condition);
    if (!condition) return null;
    result.push(condition);
  }
  return result;
}

/** `undefined` means invalid; the caller treats an absent field separately. */
function parseInheritance(value: unknown): JudgmentValueProofInheritanceInput | null | undefined {
  if (value === null) return null;
  const inheritance = record(value);
  if (!inheritance || !exactKeys(inheritance, ['sources', 'same_conditions', 'rechecked_conditions'])
    || !Array.isArray(inheritance.sources) || inheritance.sources.length > MAX_ITEMS) return undefined;
  const sources: JudgmentValueProofInheritanceInput['sources'] = [];
  for (const item of inheritance.sources) {
    const rawSource = record(item);
    const source: Record<string, unknown> | null = rawSource ? { ...rawSource, version: normalizeNullableString(rawSource.version) } : null;
    if (!source || !exactKeys(source, ['kind', 'ref', 'version', 'label'])
      || !isOneOf(source.kind, INHERITANCE_SOURCE_KINDS)) return undefined;
    const ref = cleanText(source.ref, TEXT_LIMITS.id);
    const version = cleanText(source.version, TEXT_LIMITS.version, true);
    const label = cleanText(source.label, TEXT_LIMITS.label);
    if (!ref || version === undefined || !label) return undefined;
    sources.push({ kind: source.kind as JudgmentValueProofInheritanceInput['sources'][number]['kind'], ref, version, label });
  }
  const same = parseConditions(inheritance.same_conditions);
  const rechecked = parseConditions(inheritance.rechecked_conditions);
  if (!same || !rechecked) return undefined;
  return { sources, same_conditions: same, rechecked_conditions: rechecked };
}

function parseHumanDecision(value: unknown): JudgmentValueProofInputV1['human_decision'] | undefined {
  if (value === null) return null;
  const decision = record(value);
  if (!decision || !exactKeys(decision, ['question', 'why_human', 'options'])) return undefined;
  const question = cleanText(decision.question, TEXT_LIMITS.summary);
  const whyHuman = cleanText(decision.why_human, TEXT_LIMITS.summary);
  if (!question || !whyHuman || !Array.isArray(decision.options)
    || decision.options.length === 0 || decision.options.length > MAX_ITEMS) {
    return undefined;
  }
  const options: NonNullable<JudgmentValueProofInputV1['human_decision']>['options'] = [];
  for (const item of decision.options) {
    const option = record(item);
    if (!option || !exactKeys(option, ['id', 'label', 'impact'])) return undefined;
    const id = cleanText(option.id, TEXT_LIMITS.id);
    const label = cleanText(option.label, TEXT_LIMITS.label);
    const impact = cleanText(option.impact, TEXT_LIMITS.impact);
    if (!id || !label || !impact) return undefined;
    options.push({ id, label, impact });
  }
  return { question, why_human: whyHuman, options };
}

export function normalizeJudgmentValueProofInput(args: Record<string, unknown>): JudgmentValueProofInputV1 | null {
  const root = record(args);
  if (!root) return null;
  const normalizedArgs: Record<string, unknown> = { ...root, human_decision: root.human_decision === undefined ? null : root.human_decision };
  if (!exactKeys(normalizedArgs, ['interruption', 'decision', 'execution', 'outcome', 'human_decision', 'feedback_requested'])) return null;
  const rawInterruption = record(normalizedArgs.interruption);
  const rawDecision = record(normalizedArgs.decision);
  const rawExecution = record(normalizedArgs.execution);
  const rawOutcome = record(normalizedArgs.outcome);
  const interruption: Record<string, unknown> | null = rawInterruption ? { ...rawInterruption, question_display_text: normalizeNullableString(rawInterruption.question_display_text), reason_code: normalizeNullableString(rawInterruption.reason_code) } : null;
  const decision: Record<string, unknown> | null = rawDecision ? { ...rawDecision, summary: normalizeNullableString(rawDecision.summary), work_impact: normalizeNullableString(rawDecision.work_impact) } : null;
  const execution: Record<string, unknown> | null = rawExecution ? { ...rawExecution, summary: normalizeNullableString(rawExecution.summary) } : null;
  const outcome: Record<string, unknown> | null = rawOutcome ? { ...rawOutcome, summary: normalizeNullableString(rawOutcome.summary) } : null;
  if (!interruption || !decision || !execution || !outcome
    || !exactKeys(interruption, ['resolution', 'question_display_text', 'reason_code'])
    || !keysWithin(decision, ['summary', 'work_impact', 'basis'], ['judgment_kind', 'inheritance'])
    || !exactKeys(execution, ['summary', 'artifact_refs'])
    || !exactKeys(outcome, ['status', 'summary', 'evidence_refs'])
    || typeof normalizedArgs.feedback_requested !== 'boolean') return null;

  if (!isOneOf(interruption.resolution, ['continued_without_human', 'human_required'])
    || !isOneOf(outcome.status, ['outcome_verified', 'unconfirmed', 'not_applicable'])) return null;

  const questionDisplayText = cleanText(interruption.question_display_text, TEXT_LIMITS.question, true);
  const reasonCode = cleanText(interruption.reason_code, TEXT_LIMITS.id, true);
  const decisionSummary = cleanText(decision.summary, TEXT_LIMITS.summary, true);
  const workImpact = cleanText(decision.work_impact, TEXT_LIMITS.summary, true);
  const executionSummary = cleanText(execution.summary, TEXT_LIMITS.summary, true);
  const outcomeSummary = cleanText(outcome.summary, TEXT_LIMITS.summary, true);
  const basis = parseBasis(decision.basis);
  const artifactRefs = parseArtifacts(execution.artifact_refs);
  const evidenceRefs = parseEvidence(outcome.evidence_refs);
  const humanDecision = parseHumanDecision(normalizedArgs.human_decision);
  const judgmentKind = decision.judgment_kind === undefined ? undefined : parseJudgmentKind(decision.judgment_kind);
  const inheritance = decision.inheritance === undefined ? undefined : parseInheritance(decision.inheritance);
  if ((decision.judgment_kind !== undefined && judgmentKind === undefined)
    || (decision.inheritance !== undefined && inheritance === undefined)) return null;
  if (questionDisplayText === undefined || reasonCode === undefined || decisionSummary === undefined
    || workImpact === undefined || executionSummary === undefined || outcomeSummary === undefined
    || !basis || !artifactRefs || !evidenceRefs || humanDecision === undefined) return null;

  const resolution = interruption.resolution as JudgmentValueProofInputV1['interruption']['resolution'];
  const outcomeStatus = outcome.status as JudgmentValueProofInputV1['outcome']['status'];
  if (resolution === 'continued_without_human' && (!questionDisplayText || !decisionSummary)) return null;
  if (resolution === 'continued_without_human' && outcomeStatus === 'not_applicable') return null;
  if (resolution === 'human_required' && !humanDecision) return null;
  if (resolution !== 'human_required' && humanDecision !== null) return null;
  if (outcomeStatus === 'outcome_verified' && (!outcomeSummary || evidenceRefs.length === 0)) return null;

  return {
    schema_version: 'brainbase-judgment-value-proof-input-v1',
    interruption: { resolution, question_display_text: questionDisplayText, reason_code: reasonCode },
    decision: {
      summary: decisionSummary, work_impact: workImpact, basis,
      ...(judgmentKind !== undefined ? { judgment_kind: judgmentKind } : {}),
      ...(inheritance !== undefined ? { inheritance } : {}),
    },
    execution: { summary: executionSummary, artifact_refs: artifactRefs },
    outcome: { status: outcomeStatus, summary: outcomeSummary, evidence_refs: evidenceRefs },
    human_decision: humanDecision,
    feedback_requested: normalizedArgs.feedback_requested,
  };
}

export const judgmentValueProofTools: Tool[] = [{
  name: 'brainbase_judgment_value_proof_record',
  description: 'Record a compact human-facing proof only when Brainbase resolved a real choice, avoided a user interruption, or a real human decision is required. Call after execution/verification and before brainbase_judgment_state_record; the state record must remain the final tool call. Do not include raw tool responses, secrets, or internal logs.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['interruption', 'decision', 'execution', 'outcome', 'human_decision', 'feedback_requested'],
    // Codex code-mode renders allOf/not/if as `unknown`, which hides the whole argument type.
    // Cross-field rules stay in normalizeJudgmentValueProofInput and are described per property.
    properties: {
      interruption: {
        type: 'object', additionalProperties: false,
        required: ['resolution', 'question_display_text', 'reason_code'],
        properties: {
          resolution: { type: 'string', enum: ['continued_without_human', 'human_required'] },
          question_display_text: { type: ['string', 'null'], maxLength: TEXT_LIMITS.question },
          reason_code: { type: ['string', 'null'], maxLength: TEXT_LIMITS.id },
        },
      },
      decision: {
        type: 'object', additionalProperties: false,
        required: ['summary', 'work_impact', 'basis'],
        properties: {
          summary: { type: ['string', 'null'], maxLength: TEXT_LIMITS.summary },
          work_impact: { type: ['string', 'null'], maxLength: TEXT_LIMITS.summary },
          basis: {
            type: 'array', maxItems: MAX_ITEMS,
            items: {
              type: 'object', additionalProperties: false,
              required: ['entity_id', 'application'],
              properties: {
                entity_id: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.id },
                application: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.basis },
                layer: {
                  type: 'string',
                  enum: [...BASIS_LAYERS],
                  description: 'Which part of the organization\'s judgment this basis is: philosophy (what we value), objective (what this work aims for), world_model (how we understand the current situation), method (how this kind of judgment is made), constraint, or other.',
                },
                version: { type: ['string', 'null'], maxLength: TEXT_LIMITS.version, description: 'Version of the referenced entity actually used, if known.' },
              },
            },
          },
          judgment_kind: {
            anyOf: [
              { type: 'null' },
              {
                type: 'object', additionalProperties: false,
                required: ['key', 'label'],
                properties: {
                  key: {
                    type: 'string', pattern: '^[a-z0-9_]{1,64}$',
                    description: 'Stable snake_case kind that groups what the owner delegates. Prefer: production_release, daily_routine, meeting_task_extraction, local_reversible_change, external_send, payment, other.',
                  },
                  label: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.label },
                },
              },
            ],
          },
          inheritance: {
            description: 'An earlier judgment or method you actually reused for this decision, with the conditions you judged the same and the ones you checked again. Omit it when nothing was reused; never reconstruct it afterwards.',
            anyOf: [
              { type: 'null' },
              {
                type: 'object', additionalProperties: false,
                required: ['sources', 'same_conditions', 'rechecked_conditions'],
                properties: {
                  sources: {
                    type: 'array', maxItems: MAX_ITEMS,
                    items: {
                      type: 'object', additionalProperties: false,
                      required: ['kind', 'ref', 'version', 'label'],
                      properties: {
                        kind: { type: 'string', enum: [...INHERITANCE_SOURCE_KINDS] },
                        ref: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.id },
                        version: { type: ['string', 'null'], maxLength: TEXT_LIMITS.version },
                        label: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.label },
                      },
                    },
                  },
                  same_conditions: { type: 'array', maxItems: MAX_ITEMS, items: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.condition } },
                  rechecked_conditions: { type: 'array', maxItems: MAX_ITEMS, items: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.condition } },
                },
              },
            ],
          },
        },
      },
      execution: {
        type: 'object', additionalProperties: false,
        required: ['summary', 'artifact_refs'],
        properties: {
          summary: { type: ['string', 'null'], maxLength: TEXT_LIMITS.summary },
          artifact_refs: {
            type: 'array', maxItems: MAX_ITEMS,
            items: {
              type: 'object', additionalProperties: false,
              required: ['kind', 'ref'],
              properties: {
                kind: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.id },
                ref: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.ref },
                label: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.label },
              },
            },
          },
        },
      },
      outcome: {
        type: 'object', additionalProperties: false,
        required: ['status', 'summary', 'evidence_refs'],
        properties: {
          status: {
            type: 'string',
            enum: ['outcome_verified', 'unconfirmed', 'not_applicable'],
            description: 'not_applicable is accepted only when interruption.resolution is human_required.',
          },
          summary: { type: ['string', 'null'], maxLength: TEXT_LIMITS.summary },
          evidence_refs: {
            type: 'array', maxItems: MAX_ITEMS,
            items: {
              type: 'object', additionalProperties: false,
              required: ['kind', 'tool_use_id', 'subject_ref', 'label'],
              properties: {
                kind: { type: 'string', enum: ['tool_event', 'artifact', 'canonical_readback'] },
                tool_use_id: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.id },
                subject_ref: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.ref },
                label: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.label },
              },
            },
          },
        },
      },
      human_decision: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object', additionalProperties: false,
            required: ['question', 'why_human', 'options'],
            properties: {
              question: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.summary },
              why_human: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.summary },
              options: {
                type: 'array', minItems: 1, maxItems: MAX_ITEMS,
                items: {
                  type: 'object', additionalProperties: false,
                  required: ['id', 'label', 'impact'],
                  properties: {
                    id: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.id },
                    label: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.label },
                    impact: { type: 'string', minLength: 1, maxLength: TEXT_LIMITS.impact },
                  },
                },
              },
            },
          },
        ],
      },
      feedback_requested: { type: 'boolean' },
    },
  },
}];

const VALUE_PROOF_INPUT_KEYS = Object.freeze([
  'interruption', 'decision', 'execution', 'outcome', 'human_decision', 'feedback_requested',
]);
const MAX_REPORTED_ISSUES = 12;

/** Key names are the caller's own input, but keep them short and never echo secret-like text. */
function reportedKey(key: string): string {
  return SECRET_PATTERN.test(key) ? '(hidden)' : Array.from(key).slice(0, 64).join('');
}

/** Returned with every rejection so the caller can rebuild the whole input in one retry. */
export const JUDGMENT_VALUE_PROOF_INPUT_EXPECTED_SHAPE = Object.freeze({
  interruption: { resolution: 'continued_without_human | human_required', question_display_text: 'string | null', reason_code: 'string | null' },
  decision: {
    summary: 'string | null',
    work_impact: 'string | null',
    basis: [{ entity_id: 'string', application: 'string', 'layer?': BASIS_LAYERS.join(' | '), 'version?': 'string | null' }],
    'judgment_kind?': '{ key: snake_case, label: string } | null',
    'inheritance?': '{ sources: [{ kind, ref, version, label }], same_conditions: string[], rechecked_conditions: string[] } | null',
  },
  execution: { summary: 'string | null', artifact_refs: [{ kind: 'string', ref: 'string', 'label?': 'string' }] },
  outcome: {
    status: 'outcome_verified | unconfirmed | not_applicable',
    summary: 'string | null',
    evidence_refs: [{ kind: 'tool_event | artifact | canonical_readback', tool_use_id: 'string', subject_ref: 'string', label: 'string' }],
  },
  human_decision: 'null | { question: string, why_human: string, options: [{ id, label, impact }] }',
  feedback_requested: 'boolean',
});

/**
 * Explains a rejected input field by field. Best effort only: normalizeJudgmentValueProofInput
 * stays the single authority on what is accepted.
 */
export function describeJudgmentValueProofInputIssues(args: Record<string, unknown>): string[] {
  const issues: string[] = [];
  const input = record(args) ?? {};
  const keys = Object.keys(input);
  const missing = VALUE_PROOF_INPUT_KEYS.filter((key) => key !== 'human_decision' && !keys.includes(key));
  const unexpected = keys.filter((key) => !VALUE_PROOF_INPUT_KEYS.includes(key));
  if (missing.length > 0) issues.push(`missing top-level fields: ${missing.join(', ')}`);
  if (unexpected.length > 0) issues.push(`unexpected top-level fields, remove them: ${unexpected.map(reportedKey).join(', ')}`);

  const objectAt = (path: string, value: unknown, required: string[], optional: string[] = [], shapeHint = required) => {
    if (value === undefined) return null;
    const entry = record(value);
    if (!entry) { issues.push(`${path} must be an object with ${shapeHint.join(', ')}`); return null; }
    const absent = required.filter((key) => !(key in entry));
    const extra = Object.keys(entry).filter((key) => !required.includes(key) && !optional.includes(key));
    if (absent.length > 0) issues.push(`${path} is missing: ${absent.join(', ')}`);
    if (extra.length > 0) issues.push(`${path} has unexpected fields: ${extra.map(reportedKey).join(', ')}`);
    return entry;
  };
  const text = (path: string, value: unknown, limit: number, nullable: boolean) => {
    if (value === undefined || (nullable && (value === null || (typeof value === 'string' && value.trim() === '')))) return;
    if (cleanText(value, limit) === undefined) issues.push(`${path} must be ${nullable ? 'null or ' : ''}a non-empty string of at most ${limit} characters without secrets`);
  };
  const oneOf = (path: string, value: unknown, allowed: readonly string[]) => {
    if (value !== undefined && (typeof value !== 'string' || !allowed.includes(value))) issues.push(`${path} must be one of: ${allowed.join(', ')}`);
  };
  const list = (path: string, value: unknown, each: (itemPath: string, item: unknown) => void) => {
    if (value === undefined) return;
    if (!Array.isArray(value)) { issues.push(`${path} must be an array`); return; }
    if (value.length > MAX_ITEMS) issues.push(`${path} must have at most ${MAX_ITEMS} items`);
    value.forEach((item, index) => each(`${path}[${index}]`, item));
  };

  const interruption = objectAt('interruption', input.interruption, ['resolution'], ['question_display_text', 'reason_code'], ['resolution', 'question_display_text', 'reason_code']);
  if (interruption) {
    oneOf('interruption.resolution', interruption.resolution, ['continued_without_human', 'human_required']);
    text('interruption.question_display_text', interruption.question_display_text, TEXT_LIMITS.question, true);
    text('interruption.reason_code', interruption.reason_code, TEXT_LIMITS.id, true);
  }
  const decision = objectAt('decision', input.decision, ['basis'], ['summary', 'work_impact', 'judgment_kind', 'inheritance'], ['summary', 'work_impact', 'basis']);
  if (decision) {
    text('decision.summary', decision.summary, TEXT_LIMITS.summary, true);
    text('decision.work_impact', decision.work_impact, TEXT_LIMITS.summary, true);
    list('decision.basis', decision.basis, (path, item) => {
      const entry = objectAt(path, item, ['entity_id', 'application'], ['layer', 'version']);
      if (!entry) return;
      text(`${path}.entity_id`, entry.entity_id, TEXT_LIMITS.id, false);
      text(`${path}.application`, entry.application, TEXT_LIMITS.basis, false);
      oneOf(`${path}.layer`, entry.layer, BASIS_LAYERS);
      text(`${path}.version`, entry.version, TEXT_LIMITS.version, true);
    });
    if (decision.judgment_kind !== undefined && parseJudgmentKind(decision.judgment_kind) === undefined) issues.push('decision.judgment_kind must be null or { key: snake_case, label: string }');
    if (decision.inheritance !== undefined && parseInheritance(decision.inheritance) === undefined) issues.push('decision.inheritance must be null or { sources: [{ kind, ref, version, label }], same_conditions, rechecked_conditions }');
  }
  const execution = objectAt('execution', input.execution, ['artifact_refs'], ['summary'], ['summary', 'artifact_refs']);
  if (execution) {
    text('execution.summary', execution.summary, TEXT_LIMITS.summary, true);
    list('execution.artifact_refs', execution.artifact_refs, (path, item) => {
      const entry = objectAt(path, item, ['kind', 'ref'], ['label']);
      if (!entry) return;
      text(`${path}.kind`, entry.kind, TEXT_LIMITS.id, false);
      text(`${path}.ref`, entry.ref, TEXT_LIMITS.ref, false);
      text(`${path}.label`, entry.label, TEXT_LIMITS.label, false);
    });
  }
  const outcome = objectAt('outcome', input.outcome, ['status', 'evidence_refs'], ['summary'], ['status', 'summary', 'evidence_refs']);
  if (outcome) {
    oneOf('outcome.status', outcome.status, ['outcome_verified', 'unconfirmed', 'not_applicable']);
    text('outcome.summary', outcome.summary, TEXT_LIMITS.summary, true);
    list('outcome.evidence_refs', outcome.evidence_refs, (path, item) => {
      const entry = objectAt(path, item, ['kind', 'tool_use_id', 'subject_ref', 'label']);
      if (!entry) return;
      oneOf(`${path}.kind`, entry.kind, ['tool_event', 'artifact', 'canonical_readback']);
      text(`${path}.tool_use_id`, entry.tool_use_id, TEXT_LIMITS.id, false);
      text(`${path}.subject_ref`, entry.subject_ref, TEXT_LIMITS.ref, false);
      text(`${path}.label`, entry.label, TEXT_LIMITS.label, false);
    });
  }
  if (input.human_decision !== undefined && parseHumanDecision(input.human_decision) === undefined) issues.push('human_decision must be null or { question, why_human, options: [{ id, label, impact }] } with 1 to 12 options');
  if (input.feedback_requested !== undefined && typeof input.feedback_requested !== 'boolean') issues.push('feedback_requested must be a boolean');

  // Cross-field rules are checked even alongside other issues, so one retry can fix everything.
  const resolution = interruption?.resolution;
  if (resolution === 'continued_without_human' && decision
    && (normalizeNullableString(interruption?.question_display_text) === null || normalizeNullableString(decision.summary) === null)) {
    issues.push('continued_without_human requires interruption.question_display_text and decision.summary');
  }
  if (resolution === 'continued_without_human' && outcome?.status === 'not_applicable') issues.push('outcome.status not_applicable is allowed only when interruption.resolution is human_required');
  if (resolution === 'human_required' && (input.human_decision === null || input.human_decision === undefined)) issues.push('human_required requires human_decision');
  if (resolution === 'continued_without_human' && input.human_decision !== null && input.human_decision !== undefined) issues.push('human_decision must be null unless interruption.resolution is human_required');
  if (outcome?.status === 'outcome_verified'
    && (normalizeNullableString(outcome.summary) === null || !Array.isArray(outcome.evidence_refs) || outcome.evidence_refs.length === 0)) {
    issues.push('outcome_verified requires outcome.summary and at least one outcome.evidence_refs item');
  }
  if (issues.length === 0) issues.push('a field value was rejected: check empty text, length limits and secret-like text');
  return issues.slice(0, MAX_REPORTED_ISSUES);
}

export async function handleJudgmentValueProofToolCall(
  name: string,
  args: Record<string, unknown>,
): Promise<
  | { status: 'ok'; data: JudgmentValueProofInputV1 }
  | { status: 'error'; error: { code: string; message: string; issues?: string[]; expected_shape?: unknown } }
  | null
> {
  if (name !== 'brainbase_judgment_value_proof_record') return null;
  const normalized = normalizeJudgmentValueProofInput(args);
  if (!normalized) {
    return {
      status: 'error',
      error: {
        code: 'judgment_value_proof_invalid',
        message: 'Judgment value proof does not match brainbase-judgment-value-proof-input-v1. Fix every listed issue and call once more with the whole input.',
        issues: describeJudgmentValueProofInputIssues(args),
        expected_shape: JUDGMENT_VALUE_PROOF_INPUT_EXPECTED_SHAPE,
      },
    };
  }
  return { status: 'ok', data: normalized };
}

// Owner feedback on a recorded judgment (OSS P13). Validation only; the Codex judgment Host saves it.
export type JudgmentValueProofFeedbackStatus = 'accepted' | 'corrected' | 'next_time_ask' | 'reverted';
export type JudgmentValueProofFeedbackLayer = 'delegation' | 'method' | 'objective' | 'world_model' | 'philosophy' | 'other';

export type JudgmentValueProofFeedbackInputV1 = {
  schema_version: 'brainbase-judgment-value-proof-feedback-input-v1';
  target_turn_ref: string | null;
  status: JudgmentValueProofFeedbackStatus;
  summary: string | null;
  target_layer: JudgmentValueProofFeedbackLayer | null;
};

const FEEDBACK_STATUSES = Object.freeze(['accepted', 'corrected', 'next_time_ask', 'reverted']);
const FEEDBACK_LAYERS = Object.freeze(['delegation', 'method', 'objective', 'world_model', 'philosophy', 'other']);
// The rules mirror OSS recordJudgmentValueProofFeedback so a validated input is never rejected by the Host store.
const FEEDBACK_SUMMARY_REQUIRED = Object.freeze(['corrected', 'reverted']);
const FEEDBACK_SUMMARY_LIMIT = 500;
const FEEDBACK_TURN_REF_PATTERN = /^[0-9a-f]{64}\/[0-9a-f]{64}$/u;


/** `undefined` means invalid for the status. */
function normalizeFeedbackLayer(status: JudgmentValueProofFeedbackStatus, value: unknown): JudgmentValueProofFeedbackLayer | null | undefined {
  if (value !== null && (typeof value !== 'string' || !FEEDBACK_LAYERS.includes(value))) return undefined;
  const layer = value as JudgmentValueProofFeedbackLayer | null;
  if (status === 'next_time_ask') return layer === null || layer === 'delegation' ? 'delegation' : undefined;
  if (status === 'corrected') return layer ?? undefined;
  return layer === null ? null : undefined;
}

export function normalizeJudgmentValueProofFeedbackInput(args: Record<string, unknown>): JudgmentValueProofFeedbackInputV1 | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const normalized: Record<string, unknown> = {
    ...args,
    target_turn_ref: normalizeNullableString(args.target_turn_ref),
    summary: normalizeNullableString(args.summary),
    target_layer: normalizeNullableString(args.target_layer),
  };
  if (!exactKeys(normalized, ['target_turn_ref', 'status', 'summary', 'target_layer'])) return null;
  const targetTurnRef = normalized.target_turn_ref;
  if (targetTurnRef !== null && (typeof targetTurnRef !== 'string' || !FEEDBACK_TURN_REF_PATTERN.test(targetTurnRef))) return null;
  if (typeof normalized.status !== 'string' || !FEEDBACK_STATUSES.includes(normalized.status)) return null;
  const status = normalized.status as JudgmentValueProofFeedbackStatus;
  const summary = cleanText(normalized.summary, FEEDBACK_SUMMARY_LIMIT, true);
  if (summary === undefined || (summary === null && FEEDBACK_SUMMARY_REQUIRED.includes(status))) return null;
  const targetLayer = normalizeFeedbackLayer(status, normalized.target_layer);
  if (targetLayer === undefined) return null;
  return { schema_version: 'brainbase-judgment-value-proof-feedback-input-v1', target_turn_ref: targetTurnRef, status, summary, target_layer: targetLayer };
}

export const judgmentValueProofFeedbackTools: Tool[] = [{
  name: 'brainbase_judgment_value_proof_feedback_record',
  description: 'Record the owner\'s own evaluation of a judgment Brainbase made, typically when the owner replies to a Brainbase judgment receipt with 「判断を修正: …」 or 「次回は確認」. Call it only for what the owner actually said; never evaluate a judgment on the owner\'s behalf. This tool only validates the input: the Codex judgment Host saves the evaluation to the same record as the owner\'s review page and reports whether it was saved. Do not tell the owner it was saved unless the Host reports it.',
  annotations: { readOnlyHint: false },
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['target_turn_ref', 'status', 'summary', 'target_layer'],
    // Codex code-mode renders allOf/not/if as `unknown`; cross-field rules stay in the normalizer and are described per property.
    properties: {
      target_turn_ref: {
        type: ['string', 'null'],
        pattern: '^[0-9a-f]{64}/[0-9a-f]{64}$',
        description: 'turn_ref of the turn whose judgment the owner evaluates, exactly as the Host gave it for that turn. Use null for the most recent judgment recorded in this thread.',
      },
      status: {
        type: 'string',
        enum: [...FEEDBACK_STATUSES],
        description: 'accepted: continuing without asking was right. corrected: the judgment itself was wrong. next_time_ask: the owner wants to be asked about this kind of judgment next time. reverted: the owner undid the result.',
      },
      summary: {
        type: ['string', 'null'],
        maxLength: FEEDBACK_SUMMARY_LIMIT,
        description: 'One sentence in the owner\'s words: what was wrong (required for corrected), what was undone (required for reverted), or in which condition to ask (optional for next_time_ask).',
      },
      target_layer: {
        anyOf: [{ type: 'null' }, { type: 'string', enum: [...FEEDBACK_LAYERS] }],
        description: 'What the evaluation asks to change: delegation (what may proceed without asking), method, objective, world_model (understanding of the situation), philosophy, or other. Required for corrected. For next_time_ask use null or delegation. Must be null for accepted and reverted.',
      },
    },
  },
}];

export async function handleJudgmentValueProofFeedbackToolCall(
  name: string,
  args: Record<string, unknown>,
): Promise<{ status: 'ok'; data: JudgmentValueProofFeedbackInputV1 } | { status: 'error'; error: { code: string; message: string } } | null> {
  if (name !== 'brainbase_judgment_value_proof_feedback_record') return null;
  const normalized = normalizeJudgmentValueProofFeedbackInput(args);
  if (!normalized) {
    return {
      status: 'error',
      error: {
        code: 'judgment_value_proof_feedback_invalid',
        message: 'Judgment value proof feedback does not match brainbase-judgment-value-proof-feedback-input-v1',
      },
    };
  }
  return { status: 'ok', data: normalized };
}
