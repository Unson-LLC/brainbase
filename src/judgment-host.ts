import {
  isJudgmentHostCompatRepairId,
  isJudgmentHostCompatTurnRef,
  type JudgmentHostCompatRepairRead
} from './judgment-host-compat.js';
import {
  normalizeJudgmentPostToolUseResult,
  type JudgmentPostToolUseEvent,
  type JudgmentPostToolUsePort
} from './judgment-post-tool-use.js';
export type {
  JudgmentPostToolUseContext,
  JudgmentPostToolUseEvent,
  JudgmentPostToolUsePort,
  JudgmentPostToolUseResult
} from './judgment-post-tool-use.js';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  constants as fsConstants,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  evaluateJudgmentAutonomy,
  renderJudgmentAutonomyContinuation,
  type JudgmentAutonomyEvaluation,
  type JudgmentAutonomyResolver
} from './judgment-autonomy.js';
import {
  normalizeJudgmentEventProjectCode,
  toKnowledgeEventFromJudgmentEpisode,
  type JudgmentKnowledgeEvent
} from './judgment-event-adapter.js';
import type { JudgmentKnowledgeEventSink } from './judgment-event-outbox.js';
import { containsJudgmentFrameCredential } from './judgment-frame.js';
import { canonicalJson } from './judgment-resolution-contract.js';
import {
  AUDIT_LINE_STRIP_PREFIX,
  COMPACT_FOUR_BLOCK_GATE_PROMPT_V2,
  COMPACT_FOUR_BLOCK_GATE_PROMPT_V3,
  COMPACT_NON_EXPOSED_GATE_PROMPT_V32,
  COMPACT_NON_EXPOSED_V32_MODE,
  REASONING_GATE_MODES,
  SUPPORTED_REASONING_GATE_MODES,
  isReasoningGateMode,
  reasoningGatePrompt,
  resolveReasoningGateMode,
  resolveSupportedReasoningGateMode,
  shouldApplyReasoningGate,
  type ReasoningGateHostConfig,
  type ReasoningGateMode,
  type SupportedReasoningGateHostConfig,
  type SupportedReasoningGateMode
} from './judgment-reasoning-gate-prompt.js';
import {
  DEFAULT_SESSION_WORLD_MODEL_UPDATE_TIMEOUT_MS,
  SESSION_MINI_WORLD_MODEL_SCHEMA_VERSION_V2,
  SESSION_WORLD_MODEL_FILENAME,
  SESSION_WORLD_MODEL_LOCK_FILENAME,
  WM_V2_LIMITS,
  parseSessionMiniWorldModelV2,
  readSessionMiniWorldModelV2,
  renderSessionMiniWorldModelPinV2,
  sessionWorldModelPaths,
  toLearningCandidateEvidenceDraftFromSessionWMV2,
  withSessionWorldModelLock,
  writeSessionMiniWorldModelV2,
  type SessionMiniWorldModelV2,
  type SessionWMLearningEvidenceDraftResultV2,
  type SessionWMLearningEvidenceDraftV2,
  type SessionWorldModelPaths,
  type SessionWorldModelUpdateEventV2,
  type SessionWorldModelUpdaterV2,
  type SessionWorldModelWriteResult
} from './judgment-session-world-model.js';

import { taskProgressScopeSchema, taskProgressObservationSchema, type JudgmentTaskProgressAdapter } from './judgment-task-progress.js';
import {
  assertJudgmentFinalizeObservers,
  judgmentFinalizeObserverFailureNotice,
  judgmentHookTelemetryEvent,
  normalizeJudgmentFinalizeObserverResult,
  type JudgmentFinalizeObserver,
  type JudgmentHookTelemetryEvent
} from './judgment-finalize-observers.js';
import {
  normalizeJudgmentToolEventClassification,
  type JudgmentOrganizationToolEvent,
  type JudgmentToolEventClassifier
} from './judgment-tool-events.js';
import {
  MAX_STOP_POLICY_SEND_BACKS,
  assertJudgmentStopPolicies,
  judgmentStopInterrupted,
  judgmentStopPolicyExhaustedWarning,
  judgmentStopPolicyLimit,
  normalizeJudgmentStopPolicyDecision,
  type JudgmentStopPolicy
} from './judgment-stop-policy.js';
import { withJournalLock, writeImmutableJsonFile } from './judgment-journal-records.js';
import {
  JUDGMENT_SUBAGENT_CONTEXT,
  JUDGMENT_SUBAGENT_CONTROL_DENIAL,
  completionPayload,
  judgmentControlToolCall,
  normalizeJudgmentSubagentBinding,
  normalizeJudgmentToolCompletions,
  normalizeJudgmentTurnRequest,
  type JudgmentSubagentBinding,
  type JudgmentSubagentPort,
  type JudgmentToolCompletionPort,
  type JudgmentTranscriptContext,
  type JudgmentTurnRequestPort
} from './judgment-delegation.js';
import {
  JUDGMENT_START_FAILED_STOP_WARNING,
  judgmentHookContinueWarning,
  judgmentHookFailureReasonCode,
  normalizeJudgmentHookFailureAction,
  normalizeJudgmentTurnInstructions,
  type JudgmentHookFailurePort,
  type JudgmentStartFailureDiagnostic,
  type JudgmentTurnContextPort
} from './judgment-hook-failure.js';
import {
  judgmentTaskCompletionMessage,
  judgmentTaskCompletionUnverified,
  judgmentTaskCompletionWarning,
  normalizeJudgmentTaskCompletionResult,
  type JudgmentTaskCompletionPort,
  type JudgmentTaskCompletionResult
} from './judgment-task-completion.js';
import {
  degradedJudgmentPreToolUseOutput,
  judgmentPreToolUseOutput,
  normalizeJudgmentPreToolUseDecision,
  type JudgmentPreToolUseOutput,
  type JudgmentPreToolUsePort
} from './judgment-pre-tool-use.js';
import {
  assertExplicitOrResolvedJournalRoot,
  DEFAULT_JUDGMENT_HOST_BINDING,
  normalizeExpectedHostBinding,
  resolveJudgmentCoreConfig,
  resolveJudgmentJournalRoot,
  resolveJudgmentJournalRootWithSource,
  resolvePersonalOsJournalRootWithSource,
  resolveTranscriptRootCandidates,
  type JudgmentAutonomyMode,
  type JudgmentHostBinding,
  type JudgmentJournalRootResolution,
  type JudgmentJournalRootSource,
  type JudgmentRuntimeCoreConfig,
  type JudgmentRuntimeCoreConfigOptions,
  type JudgmentRuntimeEnvironment,
  type ResolveJudgmentJournalRootOptions
} from './judgment-runtime-config.js';

export {
  assertExplicitOrResolvedJournalRoot,
  DEFAULT_JUDGMENT_HOST_BINDING,
  normalizeExpectedHostBinding,
  resolveJudgmentCoreConfig,
  resolveJudgmentJournalRoot,
  resolveJudgmentJournalRootWithSource,
  resolvePersonalOsJournalRootWithSource,
  resolveTranscriptRootCandidates,
  type JudgmentAutonomyMode,
  type JudgmentHostBinding,
  type JudgmentJournalRootResolution,
  type JudgmentJournalRootSource,
  type JudgmentRuntimeCoreConfig,
  type JudgmentRuntimeCoreConfigOptions,
  type JudgmentRuntimeEnvironment,
  type ResolveJudgmentJournalRootOptions
};

export {
  AUDIT_LINE_STRIP_PREFIX,
  COMPACT_FOUR_BLOCK_GATE_PROMPT_V2,
  COMPACT_FOUR_BLOCK_GATE_PROMPT_V3,
  COMPACT_NON_EXPOSED_GATE_PROMPT_V32,
  COMPACT_NON_EXPOSED_V32_MODE,
  DEFAULT_SESSION_WORLD_MODEL_UPDATE_TIMEOUT_MS,
  REASONING_GATE_MODES,
  SUPPORTED_REASONING_GATE_MODES,
  SESSION_MINI_WORLD_MODEL_SCHEMA_VERSION_V2,
  SESSION_WORLD_MODEL_FILENAME,
  SESSION_WORLD_MODEL_LOCK_FILENAME,
  WM_V2_LIMITS,
  parseSessionMiniWorldModelV2,
  readSessionMiniWorldModelV2,
  renderSessionMiniWorldModelPinV2,
  isReasoningGateMode,
  resolveReasoningGateMode,
  resolveSupportedReasoningGateMode,
  sessionWorldModelPaths,
  shouldApplyReasoningGate,
  toLearningCandidateEvidenceDraftFromSessionWMV2,
  withSessionWorldModelLock,
  writeSessionMiniWorldModelV2,
  type ReasoningGateHostConfig,
  type ReasoningGateMode,
  type SupportedReasoningGateHostConfig,
  type SupportedReasoningGateMode,
  type SessionMiniWorldModelV2,
  type SessionWMLearningEvidenceDraftResultV2,
  type SessionWMLearningEvidenceDraftV2,
  type SessionWorldModelPaths,
  type SessionWorldModelUpdateEventV2,
  type SessionWorldModelUpdaterV2,
  type SessionWorldModelWriteResult
};

export {
  openJudgmentScopeRecords,
  openJudgmentTurnRecords,
  type JudgmentRecordStore
} from './judgment-journal-records.js';

export {
  judgmentTaskCompletionMessage,
  judgmentTaskCompletionUnverified,
  judgmentTaskCompletionWarning,
  normalizeJudgmentTaskCompletionResult,
  type JudgmentTaskCompletionPort,
  type JudgmentTaskCompletionResult,
  type JudgmentTaskCompletionSnapshot
} from './judgment-task-completion.js';

export {
  degradedJudgmentPreToolUseOutput,
  judgmentPreToolUseOutput,
  normalizeJudgmentPreToolUseDecision,
  type JudgmentPreToolUseContext,
  type JudgmentPreToolUseDecision,
  type JudgmentPreToolUseOutput,
  type JudgmentPreToolUsePort
} from './judgment-pre-tool-use.js';

export {
  MAX_STOP_POLICY_SEND_BACKS,
  assertJudgmentStopPolicies,
  judgmentStopInterrupted,
  judgmentStopPolicyExhaustedWarning,
  normalizeJudgmentStopPolicyDecision,
  type JudgmentStopPolicy,
  type JudgmentStopPolicyDecision,
  type JudgmentStopPolicySnapshot
} from './judgment-stop-policy.js';

export {
  JUDGMENT_START_FAILED_STOP_WARNING,
  MAX_TURN_INSTRUCTIONS_LENGTH,
  judgmentHookContinueWarning,
  judgmentHookFailureReasonCode,
  normalizeJudgmentHookFailureAction,
  normalizeJudgmentTurnInstructions,
  type JudgmentHookFailureAction,
  type JudgmentHookFailureContext,
  type JudgmentHookFailurePort,
  type JudgmentStartFailureDiagnostic,
  type JudgmentTurnContextInput,
  type JudgmentTurnContextPort
} from './judgment-hook-failure.js';

export {
  JUDGMENT_SUBAGENT_CONTEXT,
  JUDGMENT_SUBAGENT_CONTROL_DENIAL,
  judgmentControlToolCall,
  normalizeJudgmentSubagentBinding,
  normalizeJudgmentToolCompletions,
  normalizeJudgmentTurnRequest,
  type JudgmentSubagentBinding,
  type JudgmentSubagentPort,
  type JudgmentToolCompletion,
  type JudgmentToolCompletionContext,
  type JudgmentToolCompletionPort,
  type JudgmentTranscriptContext,
  type JudgmentTurnRequestPort
} from './judgment-delegation.js';

export {
  MAX_ORGANIZATION_EVENT_METADATA_BYTES,
  normalizeJudgmentToolEventClassification,
  type JudgmentOrganizationToolEvent,
  type JudgmentToolEventClassification,
  type JudgmentToolEventClassifier,
  type JudgmentToolEventClassifierContext
} from './judgment-tool-events.js';

export {
  assertJudgmentFinalizeObservers,
  judgmentFinalizeObserverFailureNotice,
  judgmentHookTelemetryEvent,
  normalizeJudgmentFinalizeObserverResult,
  type JudgmentFinalizeObserver,
  type JudgmentFinalizeObserverContext,
  type JudgmentFinalizeObserverResult,
  type JudgmentHookTelemetryEvent,
  type JudgmentHookTelemetryStage
} from './judgment-finalize-observers.js';

type Environment = Record<string, string | undefined>;

export interface ConversationMessage {
  sequence?: number;
  turn_id?: string | null;
  role: 'user' | 'assistant';
  phase?: string | null;
  text: string;
}

export interface JudgmentHookPayload {
  hook_event_name?: string;
  hookEventName?: string;
  prompt?: string;
  session_id?: string;
  turn_id?: string;
  transcript_path?: string;
  cwd?: string;
  model?: string;
  permission_mode?: string;
  tool_use_id?: string;
  tool_name?: string;
  toolName?: string;
  tool_input?: unknown;
  tool_response?: unknown;
  last_assistant_message?: string;
  stop_hook_active?: boolean;
  /** Stop only: the agent reports that the person interrupted the turn. */
  is_interrupt?: boolean;
  isInterrupt?: boolean;
  /** Stop only: why the agent stopped, e.g. `cancelled`. */
  stop_reason?: string;
  stopReason?: string;
}

export interface JudgmentRequest {
  request: string;
  turn_id: string;
  project_code?: string;
  conversation_context: {
    schema_version: 'brainbase-conversation-context-v1';
    session_ref: string;
    messages: Required<ConversationMessage>[];
    prior_receipts: Array<Record<string, unknown>>;
    runtime: {
      host: string;
      model: string | null;
      permission_mode: string | null;
      project_binding: string | null;
    };
    instruction_bindings: Array<{ scope: string; source_ref: string; digest: string }>;
    completeness: 'complete' | 'partial';
    source_digest: string;
  };
}

export interface JudgmentClassification {
  intent: 'answer' | 'investigate' | 'diagnose' | 'design' | 'implement' | 'review' | 'operate';
  domains: Array<'general' | 'knowledge' | 'engineering' | 'organization' | 'operations' | 'personal_judgment'>;
  confidence: 'confirmed' | 'inferred';
}

export interface JudgmentNodeDefinition {
  id: string;
  kind: 'common' | 'judgment' | 'constraint' | 'clarification';
  instruction: string;
}

const DEFAULT_HOST_BINDING: JudgmentHostBinding = DEFAULT_JUDGMENT_HOST_BINDING;

export interface JudgmentReceipt {
  resolution_id: string;
  resolved_at: string;
  turn_id: string;
  request_digest: string;
  context_digest: string;
  plan_digest: string;
  status: 'resolved' | 'needs_clarification';
  runtime_version: string;
  manifest_digest: string;
  host_binding: JudgmentHostBinding;
  project_code?: string;
  classification: JudgmentClassification | null;
  classification_evidence: {
    source: 'current_request' | 'prior_message' | 'prior_receipt' | 'resolver';
    source_turn_ids: string[];
    matcher_ids: string[];
  };
  reconciliation_reasons: string[];
  selected_dag_ids: string[];
  applicable_policies: Array<{ id: string; instruction: string }>;
  active_nodes: string[];
  active_edges: Array<[string, string]>;
  active_node_definitions: JudgmentNodeDefinition[];
  unresolved: string[];
  rationale: string[];
}

export interface JudgmentHookOutput {
  continue: true;
  suppressOutput: true;
  receipt: JudgmentReceipt;
  hookSpecificOutput: {
    hookEventName: 'UserPromptSubmit';
    additionalContext: string;
  };
}

/**
 * Non-digest runtime telemetry emitted on `UserPromptSubmit` for Dogfooding Layer 1
 * observability (`reasoningGateApplied / eligibleTurns`). Never included in
 * `episode_digest`, `receipt_digest`, or hook stdout contracts.
 */
export interface ReasoningGateTelemetryEvent {
  readonly event: 'judgment_reasoning_gate_evaluated';
  readonly session_ref: string;
  readonly turn_id: string;
  readonly project_code: string | null;
  readonly replay: boolean;
  readonly reasoning_gate_mode: ReasoningGateMode;
  readonly reasoning_gate_applied: boolean;
  readonly reasoning_gate_eligible: boolean;
  readonly session_wm_injected: boolean;
}

export interface JudgmentResolutionFailure {
  readonly session_ref: string;
  readonly turn_id: string;
  readonly stage: 'resolver' | 'receipt_verification';
}

/**
 * Additive telemetry shape whose `reasoning_gate_mode` may also be the opt-in
 * v3.2 gate. `ReasoningGateTelemetryEvent` keeps the published v3.x union.
 */
export interface SupportedReasoningGateTelemetryEvent extends Omit<ReasoningGateTelemetryEvent, 'reasoning_gate_mode'> {
  readonly reasoning_gate_mode: SupportedReasoningGateMode;
}

export interface JudgmentHostOptions extends JudgmentRuntimeCoreConfigOptions {
  /** Environment overrides for Host settings. Injected core config takes precedence for core settings. */
  env?: Environment;
  /** Pre-resolved core config for journal, project, transcript roots and binding. */
  runtimeConfig?: JudgmentRuntimeCoreConfig;
  taskProgress?: JudgmentTaskProgressAdapter;
  resolver?: (request: JudgmentRequest) => Promise<JudgmentReceipt>;
  /** Optional host audit observer. A failed observer preserves the original resolution error. */
  onResolutionFailure?: (failure: JudgmentResolutionFailure) => void | Promise<void>;
  /** Expected resolver binding; defaults to the built-in local adapter. */
  expectedHostBinding?: JudgmentHostBinding;
  autonomyResolver?: JudgmentAutonomyResolver;
  autonomyMode?: JudgmentAutonomyMode;
  autonomyCanaryProjects?: readonly string[];
  reasoningGateMode?: ReasoningGateMode | 'compact_4block_v2';
  reasoningGateCanaryProjects?: readonly string[];
  /** Optional non-digest reasoning gate telemetry callback (fail-open). */
  onReasoningGateTelemetry?: (event: ReasoningGateTelemetryEvent) => void;
  /**
   * Optional PR-B ephemeral session mini world model v2 updater.
   * Invoked strictly AFTER `withTurnLock` releases on audited `Stop` completions.
   */
  sessionWorldModelUpdater?: SessionWorldModelUpdaterV2;
  /** Fail-open timeout in ms for `sessionWorldModelUpdater.enqueue()`. Defaults to 1500 ms. */
  sessionWorldModelUpdateTimeoutMs?: number;
  trustedConversationMessages?: ConversationMessage[];
  /** Optional adapter-owned queue. The default Host lifecycle remains unchanged. */
  knowledgeEventSink?: JudgmentKnowledgeEventSink;
  /**
   * Optional organization Task completion check at Stop. Without it the Stop
   * hook is unchanged. By default an unverified completion can send the turn
   * back once. A check may explicitly leave repair and warning to Stop policies.
   */
  taskCompletion?: JudgmentTaskCompletionPort;
  /**
   * Optional PreToolUse port for agent hook surfaces. Without it PreToolUse
   * returns `{}`. It may deny, ask, or add context, never allow; a failure
   * returns a non-denying warning.
   */
  preToolUse?: JudgmentPreToolUsePort;
  /**
   * Optional ordered organization Stop policies, run after the Host's own Stop
   * checks. Each policy sends a turn back at most once; without policies the
   * Stop hook is unchanged.
   */
  stopPolicies?: readonly JudgmentStopPolicy[];
  /**
   * Optional PostToolUse classifier for organization tools. The Host's own
   * tools are never offered to it; its events are kept in a separate stream
   * with only bounded safe metadata. Without it PostToolUse is unchanged.
   */
  toolEvents?: JudgmentToolEventClassifier;
  /**
   * Optional observers run in order after a final receipt is written (after
   * `knowledgeEventSink`). They must be idempotent by `final_digest`; a failure
   * becomes a warning line and never changes the final receipt.
   */
  finalizeObservers?: readonly JudgmentFinalizeObserver[];
  /** Optional fail-open hook telemetry with fixed stage names and reason codes only. */
  onHookTelemetry?: (event: JudgmentHookTelemetryEvent) => void;
  /** Evaluates a reported tool call after verified events are recorded. */
  postToolUse?: JudgmentPostToolUsePort;
  /**
   * Optional request of a delegated or automated turn, read from the
   * transcript by an adapter. Without it, or on `null`, the prompt is the
   * request. A failure fails UserPromptSubmit.
   */
  turnRequest?: JudgmentTurnRequestPort;
  /**
   * Optional completed tool calls the agent did not report through
   * PostToolUse. The Host records each one through the ordinary PostToolUse
   * path before the reporting call; a replay is idempotent and a conflicting
   * one fails.
   */
  toolCompletions?: JudgmentToolCompletionPort;
  /**
   * Optional binding of a child agent's hooks to its parent's open turn. A
   * bound child is denied the Host's control tools, its tool calls become
   * delegated evidence of the parent turn, and its Stop never finalizes.
   */
  subagent?: JudgmentSubagentPort;
  /**
   * Optional organization instruction block appended to the UserPromptSubmit
   * context after the Host's own lines.
   */
  turnContext?: JudgmentTurnContextPort;
  /**
   * Optional choice between blocking the turn (the default) and continuing it
   * without Brainbase when a hook fails. Used by `handleJudgmentHookFailure`.
   */
  hookFailure?: JudgmentHookFailurePort;
}

/**
 * Additive Host options that may select the opt-in v3.2 non-exposed gate.
 * Every `JudgmentHostOptions` value is assignable to this type. The legacy
 * `onReasoningGateTelemetry` observer only receives v3.x modes; use
 * `onSupportedReasoningGateTelemetry` to observe every supported mode.
 */
export interface SupportedJudgmentHostOptions extends Omit<JudgmentHostOptions, 'reasoningGateMode'> {
  reasoningGateMode?: SupportedReasoningGateMode | 'compact_4block_v2';
  onSupportedReasoningGateTelemetry?: (event: SupportedReasoningGateTelemetryEvent) => void;
}

interface LocalResolverOptions {
  now?: () => Date;
  id?: () => string;
}

export interface JudgmentOwnerAudit {
  schema_version: 'brainbase-owner-audit-v1';
  renderer_version: '1';
  locale: 'ja-JP';
  historical_exact: boolean;
  source_receipt_digest: string;
  source_kind: 'current_request' | 'prior_turn' | 'prior_turn_fallback' | 'prior_turn_unavailable';
  source_turn_ids: string[];
  source_excerpt: string;
  decision: string;
  display_line: string;
  text_digest: string;
}

interface JudgmentAdoptionEntry {
  schema_version: 'brainbase-judgment-adoption-v1' | 'brainbase-judgment-adoption-v2';
  accepted_at: string;
  request_text_digest: string;
  request: JudgmentRequest;
  receipt: JudgmentReceipt;
  receipt_digest?: string;
  owner_audit: JudgmentOwnerAudit;
}

export interface JudgmentEpisode {
  schema_version: 'brainbase-judgment-episode-v1';
  session_ref: string;
  turn_id: string;
  started_at: string;
  request_text_digest: string;
  initial_receipt_digest: string;
  adoption: JudgmentAdoptionEntry;
  audit_contract: {
    schema_version: 'brainbase-owner-audit-contract-v1';
    repair_body_policy: 'preserve';
    zero_call_display_line: string | null;
    zero_call_display_line_digest: string | null;
  };
  task_progress_scope?: ReturnType<typeof taskProgressScopeSchema.parse>;
  episode_digest: string;
}

export interface JudgmentToolEvent {
  schema_version: 'brainbase-judgment-tool-event-v1';
  session_ref: string;
  turn_id: string;
  sequence: number;
  recorded_at: string;
  tool_use_id: string;
  tool_name: string;
  tool_input: unknown;
  tool_response: unknown;
  audit_kind: 'routing' | 'search' | 'retrieval';
  success: boolean;
  satisfies: string[];
  display_line: string;
  event_fingerprint: string;
  event_digest: string;
}

export interface JudgmentFinalReceipt {
  schema_version: 'brainbase-judgment-final-v1';
  session_ref: string;
  turn_id: string;
  finalized_at: string;
  initial_receipt_digest: string;
  event_count: number;
  event_set_digest: string;
  answer_digest: string;
  completion_status?: 'complete' | 'audit_degraded';
  audit_warnings?: readonly string[];
  owner_audit_complete?: boolean;
  owner_audit_line_count?: number;
  final_digest: string;
}

interface JudgmentContinuation {
  schema_version: 'brainbase-judgment-continuation-v1';
  requested_at: string;
  missing_capabilities: string[];
  expected_audit_lines_digest: string;
  answer_body_binding?: {
    schema_version: 'brainbase-answer-body-binding-v1';
    body_digest: string;
    character_count: number;
  };
  continuation_digest: string;
}

export interface JudgmentAutonomyReceipt {
  schema_version: 'brainbase-judgment-autonomy-receipt-v1';
  session_ref: string;
  turn_id: string;
  recorded_at: string;
  mode: Exclude<JudgmentAutonomyMode, 'off'>;
  project_code: string | null;
  case_id: string;
  verdict: JudgmentAutonomyEvaluation['verdict'];
  reason_code: JudgmentAutonomyEvaluation['reason_code'];
  source: JudgmentAutonomyEvaluation['source'];
  question_digest: string | null;
  basis_entity_ids: string[];
  autonomy_digest: string;
}

export interface JudgmentPostToolUseOutput {
  decision?: 'block';
  reason?: string;
  systemMessage?: string;
  hookSpecificOutput?: { hookEventName: 'PostToolUse'; additionalContext: string };
}

export interface JudgmentStopBlock {
  decision: 'block';
  block_kind?: 'autonomy_continue' | 'audit_repair' | 'semantic_replan' | 'personal_kg_answer_record' | 'task_completion' | 'stop_policy';
  /** Set when `block_kind` is `stop_policy`. */
  policy_id?: string;
  /** Turn-scoped readback reference for a Stop policy repair. */
  repair_id?: string;
  reason: string;
}

const RUNTIME_VERSION = 'portable-judgment-runtime-1.0.0';
const ZERO_CALL_DISPLAY_LINE = '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓';
const PORTABLE_KNOWLEDGE_TOOLS = {
  get_context: { auditKind: 'routing', label: 'Brainbase参照先' },
  search: { auditKind: 'search', label: 'Brainbase検索' },
  search_personal_kg: { auditKind: 'retrieval', label: 'Brainbase取得' }
} as const;
const PERSONAL_KG_ANSWER_RECORD_TOOL = 'brainbase_personal_kg_answer_record';

const NODES: Record<string, JudgmentNodeDefinition> = {
  entry: { id: 'entry', kind: 'common', instruction: 'Enter once for this managed turn.' },
  reconcile: { id: 'reconcile', kind: 'common', instruction: 'Classify the current request from canonical conversation context.' },
  goal: { id: 'goal', kind: 'judgment', instruction: 'Fix the actual goal and success condition.' },
  'direct-answer': { id: 'direct-answer', kind: 'judgment', instruction: 'Answer the bounded question directly.' },
  'source-intent': { id: 'source-intent', kind: 'judgment', instruction: 'Identify the required knowledge and its trustworthy local source.' },
  'knowledge-handoff': { id: 'knowledge-handoff', kind: 'judgment', instruction: 'Retrieve only the knowledge needed for this turn.' },
  'problem-frame': { id: 'problem-frame', kind: 'judgment', instruction: 'Test whether the stated problem is only a symptom.' },
  observe: { id: 'observe', kind: 'judgment', instruction: 'Separate observed evidence from explanations.' },
  hypothesis: { id: 'hypothesis', kind: 'judgment', instruction: 'Form a causal hypothesis that the evidence can test.' },
  verify: { id: 'verify', kind: 'judgment', instruction: 'Try to falsify the hypothesis before changing code.' },
  implement: { id: 'implement', kind: 'judgment', instruction: 'Make the smallest change that satisfies the verified intent.' },
  'organization-context': { id: 'organization-context', kind: 'judgment', instruction: 'Identify actors, incentives, and decision ownership.' },
  'current-state': { id: 'current-state', kind: 'judgment', instruction: 'Verify the current operational state.' },
  runbook: { id: 'runbook', kind: 'judgment', instruction: 'Select the current local runbook or explicit recovery procedure.' },
  evidence: { id: 'evidence', kind: 'judgment', instruction: 'Define evidence for success and failure.' },
  'personal-context': { id: 'personal-context', kind: 'judgment', instruction: 'Use only owner-approved local context and decision principles.' },
  'authority-check': { id: 'authority-check', kind: 'constraint', instruction: 'Identify actor, scope, and approval authority separately from judgment.' },
  'enforcement-point': { id: 'enforcement-point', kind: 'constraint', instruction: 'Use the host or workflow permission boundary to enforce action authority.' },
  clarification: { id: 'clarification', kind: 'clarification', instruction: 'Ask only for the missing referent or context, then continue normally.' },
  merge: { id: 'merge', kind: 'common', instruction: 'Join only the selected judgment branches.' },
  receipt: { id: 'receipt', kind: 'common', instruction: 'Use this request-bound receipt for the current turn only.' }
};

const DAGS: Record<string, string[]> = {
  'direct.v1': ['goal', 'direct-answer'],
  'knowledge.v1': ['source-intent', 'knowledge-handoff'],
  'engineering.v1': ['goal', 'problem-frame', 'observe', 'hypothesis', 'verify', 'implement'],
  'organization.v1': ['goal', 'organization-context'],
  'operations.v1': ['current-state', 'runbook', 'evidence'],
  'personal-judgment.v1': ['goal', 'personal-context'],
  'authority.v1': ['authority-check', 'enforcement-point'],
  'clarification.v1': ['clarification']
};

const MANIFEST_DIGEST = sha256(canonicalJson({ runtime_version: RUNTIME_VERSION, nodes: NODES, dags: DAGS }));

const INTENT_TERMS: Array<[JudgmentClassification['intent'], string[]]> = [
  ['operate', ['deploy', 'publish', 'restart', 'デプロイ', '公開', '再起動', '復旧', '運用']],
  ['implement', ['implement', 'fix', 'change', 'update', 'delete', 'create', '実装', '修正', '変更', '更新', '削除', '作って']],
  ['diagnose', ['why', 'cause', 'diagnose', 'なぜ', '原因', '診断', '何が問題', '欠陥']],
  ['investigate', ['investigate', 'search', 'inspect', '調べ', '検索', '探して', '確認して', 'ログを見']],
  ['design', ['design', 'derive', '設計', '考えて', 'どうすべき', '演繹']],
  ['review', ['review', 'audit', 'レビュー', '評価して', '監査']],
  ['answer', ['explain', 'what is', '説明', '教えて', '答えて', 'とは', '意味']]
];

const DOMAIN_TERMS: Array<[JudgmentClassification['domains'][number], string[]]> = [
  ['operations', ['deploy', 'restart', 'runbook', 'incident', 'デプロイ', '再起動', '復旧', '運用', '障害']],
  ['engineering', ['implementation', 'code', 'api', 'bug', 'test', 'architecture', 'refactor', '実装', 'コード', 'api', 'バグ', 'テスト', '設計', 'pr', 'リファクタ', 'resolver', 'host']],
  ['knowledge', ['search', 'knowledge', 'source', '調べ', '検索', '資料', '情報', '知識']],
  ['organization', ['organization', 'hiring', 'authority', '組織', '採用', '人事', '権限構造', 'インセンティブ']],
  ['personal_judgment', ['my judgment', 'decision principle', '俺の判断', '私の判断', '判断基準', '思考アルゴリズム']]
];

const FOLLOW_UP_TERMS = ['that', 'it', 'continue', 'do that', 'それ', 'その形', 'これ', 'こちら', '続けて', 'もう一度', 'では', 'それでいい', 'そうして'];
const AUTHORITY_INTENTS = new Set<JudgmentClassification['intent']>(['implement', 'operate']);

// canonicalJson is the shared judgment resolution contract; re-exported so existing importers keep working.
export { canonicalJson };

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((item) => {
    if (typeof item === 'string') return item;
    const block = record(item);
    if (!block || !['input_text', 'output_text', 'text'].includes(String(block.type))) return '';
    return typeof block.text === 'string' ? block.text : '';
  }).filter(Boolean).join('\n');
}

function isInjectedHostEnvelope(text: string): boolean {
  const trimmed = text.trimStart();
  return trimmed.startsWith('<hook_prompt')
    || trimmed.startsWith('<recommended_plugins>')
    || trimmed.startsWith('# AGENTS.md instructions for ')
    || trimmed.startsWith('<environment_context>')
    || trimmed.startsWith('<app-context>');
}

function pathInside(path: string, root: string): boolean {
  const delta = relative(root, path);
  return delta === '' || (!delta.startsWith(`..${sep}`) && delta !== '..' && !isAbsolute(delta));
}

function transcriptRoots(runtimeConfig: JudgmentRuntimeCoreConfig): string[] {
  return runtimeConfig.transcriptRootCandidates
    .flatMap((path) => {
      try {
        return [realpathSync(path)];
      } catch {
        return [];
      }
    });
}

function normalizeMessages(messages: ConversationMessage[]): Required<ConversationMessage>[] {
  return messages.flatMap((message, sequence) => {
    if (!message || !['user', 'assistant'].includes(message.role) || typeof message.text !== 'string' || !message.text.trim()) return [];
    if (isInjectedHostEnvelope(message.text)) return [];
    return [{
      sequence,
      turn_id: typeof message.turn_id === 'string' ? message.turn_id : null,
      role: message.role,
      phase: typeof message.phase === 'string' ? message.phase : null,
      text: message.text
    }];
  });
}

function readCanonicalTranscript(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig,
  trustedConversationMessages?: ConversationMessage[]
): { messages: Required<ConversationMessage>[]; complete: boolean } {
  if (Array.isArray(trustedConversationMessages)) {
    return { messages: normalizeMessages(trustedConversationMessages), complete: true };
  }
  if (!payload.transcript_path) return { messages: [], complete: false };

  let canonicalPath: string;
  try {
    canonicalPath = realpathSync(payload.transcript_path);
    if (!statSync(canonicalPath).isFile()) return { messages: [], complete: false };
  } catch {
    return { messages: [], complete: false };
  }
  const roots = transcriptRoots(runtimeConfig);
  if (roots.length === 0 || !roots.some((root) => pathInside(canonicalPath, root))) {
    return { messages: [], complete: false };
  }

  const messages: ConversationMessage[] = [];
  let sessionMatched = false;
  let truncatedTail = false;
  try {
    const lines = readFileSync(canonicalPath, 'utf8').split('\n');
    let lastNonEmptyIndex = -1;
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      if (lines[index].trim()) {
        lastNonEmptyIndex = index;
        break;
      }
    }
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        if (index === lastNonEmptyIndex) {
          truncatedTail = true;
          break;
        }
        throw new Error(`judgment_transcript_corrupt_line_${index + 1}`, { cause: error });
      }
      const envelope = record(parsed);
      const eventPayload = record(envelope?.payload);
      if (!envelope || !eventPayload) continue;
      if (envelope.type === 'session_meta') {
        const ids = [eventPayload.id, eventPayload.session_id].filter((value): value is string => typeof value === 'string');
        sessionMatched = sessionMatched || !payload.session_id || ids.includes(payload.session_id);
        continue;
      }
      if (envelope.type !== 'response_item' || eventPayload.type !== 'message') continue;
      if (eventPayload.role !== 'user' && eventPayload.role !== 'assistant') continue;
      const text = contentText(eventPayload.content);
      if (!text.trim()) continue;
      const metadata = record(eventPayload.internal_chat_message_metadata_passthrough) ?? record(eventPayload.metadata);
      messages.push({
        role: eventPayload.role,
        turn_id: typeof metadata?.turn_id === 'string'
          ? metadata.turn_id
          : typeof eventPayload.turn_id === 'string' ? eventPayload.turn_id : null,
        phase: typeof metadata?.phase === 'string'
          ? metadata.phase
          : typeof eventPayload.phase === 'string' ? eventPayload.phase : null,
        text
      });
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('judgment_transcript_corrupt_line_')) throw error;
    return { messages: [], complete: false };
  }
  return {
    messages: sessionMatched ? normalizeMessages(messages) : [],
    complete: sessionMatched && !truncatedTail
  };
}

function findRepoRoot(start: string): string | null {
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    return execFileSync('git', ['-C', resolve(start), 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      env: { ...env, LC_ALL: 'C' },
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'pipe']
    }).replace(/\r?\n$/u, '') || null;
  } catch (error) {
    const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr) : '';
    const reason = stderr.includes('dubious ownership') ? 'unsafe_repository'
      : error instanceof Error && 'code' in error && error.code === 'ETIMEDOUT' ? 'timeout' : null;
    if (reason) {
      process.stderr.write(`${JSON.stringify({ event: 'judgment_repository_discovery_failed', reason })}\n`);
    }
    return null;
  }
}

function instructionBindings(cwd: string, discoveredRoot: string | null): Array<{ scope: string; source_ref: string; digest: string }> {
  if (!discoveredRoot) return [];
  const root = realpathSync(discoveredRoot);
  const workingDirectory = realpathSync(resolve(cwd));
  if (!pathInside(workingDirectory, root)) return [];
  const paths = [join(root, 'AGENTS.md')];
  const segments = relative(root, workingDirectory).split(sep).filter(Boolean);
  let current = root;
  for (const segment of segments) {
    current = join(current, segment);
    paths.push(join(current, 'AGENTS.md'));
  }
  const seen = new Set<string>();
  return paths.flatMap((path, index) => {
    try {
      const canonical = realpathSync(path);
      if (seen.has(canonical) || !statSync(canonical).isFile()) return [];
      seen.add(canonical);
      return [{
        scope: index === 0 ? 'repository' : 'directory',
        source_ref: relative(root, canonical).replaceAll(sep, '/') || 'AGENTS.md',
        digest: sha256(readFileSync(canonical))
      }];
    } catch {
      return [];
    }
  });
}

function journalPaths(sessionRef: string, turnId: string, journalRootPath: string): {
  directory: string;
  target: string;
  episode: string;
  events: string;
  final: string;
  continuation: string;
  autonomy: string;
  answerRecords: string;
  personalKgRepair: string;
  taskCompletionRepair: string;
  organizationEvents: string;
  lock: string;
} {
  const directory = join(journalRootPath, sessionRef);
  const turnRef = sha256(turnId);
  return {
    directory,
    target: join(directory, `${turnRef}.json`),
    episode: join(directory, `${turnRef}.episode.json`),
    events: join(directory, `${turnRef}.events`),
    final: join(directory, `${turnRef}.final.json`),
    continuation: join(directory, `${turnRef}.continuation.json`),
    autonomy: join(directory, `${turnRef}.autonomy`),
    answerRecords: join(directory, `${turnRef}.personal-kg-answer-records`),
    personalKgRepair: join(directory, `${turnRef}.personal-kg-repair.json`),
    taskCompletionRepair: join(directory, `${turnRef}.task-completion-repair.json`),
    organizationEvents: join(directory, `${turnRef}.organization-events`),
    lock: join(directory, `${turnRef}.lock`)
  };
}

function acceptedProjection(receipt: JudgmentReceipt): Record<string, unknown> {
  return {
    turn_id: receipt.turn_id,
    resolution_id: receipt.resolution_id,
    request_digest: receipt.request_digest,
    context_digest: receipt.context_digest,
    plan_digest: receipt.plan_digest,
    status: receipt.status,
    classification: receipt.classification,
    classification_evidence: receipt.classification_evidence,
    selected_dag_ids: receipt.selected_dag_ids
  };
}

function readAdoptionEntry(
  path: string,
  expectedHostBinding: JudgmentHostBinding = DEFAULT_HOST_BINDING
): JudgmentAdoptionEntry {
  const expectedBinding = normalizeExpectedHostBinding(expectedHostBinding);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw error;
    throw new Error(`judgment_journal_corrupt:${basename(path)}`, { cause: error });
  }
  const entry = record(parsed);
  const request = record(entry?.request) as unknown as JudgmentRequest | null;
  const receipt = record(entry?.receipt) as unknown as JudgmentReceipt | null;
  const supportedSchema = entry?.schema_version === 'brainbase-judgment-adoption-v1'
    || entry?.schema_version === 'brainbase-judgment-adoption-v2';
  if (!supportedSchema
    || typeof entry.accepted_at !== 'string'
    || typeof entry.request_text_digest !== 'string'
    || !request
    || typeof request.request !== 'string'
    || typeof request.turn_id !== 'string'
    || !record(request.conversation_context)
    || !receipt) {
    throw new Error(`judgment_journal_invalid:${basename(path)}`);
  }
  if (entry.request_text_digest !== sha256(request.request)) {
    throw new Error(`judgment_journal_request_digest_mismatch:${basename(path)}`);
  }
  const verifiedReceipt = verifyReceipt(receipt, request, expectedBinding);
  if (entry.schema_version === 'brainbase-judgment-adoption-v2') {
    if (typeof entry.receipt_digest !== 'string'
      || entry.receipt_digest !== sha256(canonicalJson(verifiedReceipt))) {
      throw new Error(`judgment_adoption_receipt_digest_mismatch:${basename(path)}`);
    }
    return {
      schema_version: 'brainbase-judgment-adoption-v2',
      accepted_at: entry.accepted_at,
      request_text_digest: entry.request_text_digest,
      request,
      receipt: verifiedReceipt,
      receipt_digest: entry.receipt_digest,
      owner_audit: verifyOwnerAudit(entry.owner_audit, verifiedReceipt)
    };
  }
  return {
    schema_version: 'brainbase-judgment-adoption-v1',
    accepted_at: entry.accepted_at,
    request_text_digest: entry.request_text_digest,
    request,
    receipt: verifiedReceipt,
    owner_audit: buildOwnerAudit(request, verifiedReceipt, { historicalExact: false })
  };
}

function priorReceipts(
  sessionRef: string,
  currentTurnId: string,
  runtimeConfig: JudgmentRuntimeCoreConfig
): Array<Record<string, unknown>> {
  const { directory, target } = journalPaths(sessionRef, currentTurnId, runtimeConfig.journalRoot);
  let names: string[];
  try {
    names = readdirSync(directory).filter((name) => /^[a-f0-9]{64}\.json$/u.test(name));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  return names.filter((name) => name !== basename(target)).map((name) => {
    const entry = readAdoptionEntry(join(directory, name), runtimeConfig.expectedHostBinding);
    if (entry.request.conversation_context.session_ref !== sessionRef) {
      throw new Error(`judgment_journal_session_mismatch:${name}`);
    }
    return { accepted_at: entry.accepted_at, projection: acceptedProjection(entry.receipt) };
  }).sort((left, right) => left.accepted_at.localeCompare(right.accepted_at))
    .map((entry) => entry.projection);
}

function buildJudgmentRequestWithCoreConfig(
  payload: JudgmentHookPayload,
  resolvedConfig: JudgmentRuntimeCoreConfig,
  trustedConversationMessages?: ConversationMessage[]
): JudgmentRequest {
  const request = typeof payload.prompt === 'string' && payload.prompt.trim() ? payload.prompt : '';
  const turnId = typeof payload.turn_id === 'string' ? payload.turn_id.trim() : '';
  const sessionId = typeof payload.session_id === 'string' ? payload.session_id : '';
  if (!request || !turnId || !sessionId) throw new TypeError('UserPromptSubmit requires prompt, turn_id, and session_id');

  const sessionRef = sha256(sessionId);
  const transcript = readCanonicalTranscript(payload, resolvedConfig, trustedConversationMessages);
  const messages = transcript.messages.filter((message) => !(
    message.role === 'user' && message.turn_id === turnId && message.text === request
  ));
  const trailingMessage = messages.at(-1);
  if (trailingMessage?.role === 'user' && trailingMessage.turn_id === null && trailingMessage.text === request) {
    trailingMessage.turn_id = turnId;
  } else {
    messages.push({ sequence: messages.length, turn_id: turnId, role: 'user', phase: null, text: request });
  }
  const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
  const repoRoot = findRepoRoot(cwd);
  const projectBinding = resolvedConfig.projectCode
    ?? (repoRoot ? basename(repoRoot).replace(/\.git$/u, '') : null);
  const contextWithoutDigest = {
    schema_version: 'brainbase-conversation-context-v1' as const,
    session_ref: sessionRef,
    messages: messages.map((message, sequence) => ({ ...message, sequence })),
    prior_receipts: priorReceipts(sessionRef, turnId, resolvedConfig),
    runtime: {
      host: 'codex' as const,
      model: typeof payload.model === 'string' && payload.model ? payload.model : null,
      permission_mode: typeof payload.permission_mode === 'string' && payload.permission_mode ? payload.permission_mode : null,
      project_binding: projectBinding
    },
    instruction_bindings: instructionBindings(cwd, repoRoot),
    completeness: transcript.complete ? 'complete' as const : 'partial' as const
  };
  return {
    request,
    turn_id: turnId,
    ...(projectBinding ? { project_code: projectBinding } : {}),
    conversation_context: {
      ...contextWithoutDigest,
      source_digest: sha256(canonicalJson(contextWithoutDigest))
    }
  };
}

export function buildJudgmentRequest(
  payload: JudgmentHookPayload,
  {
    env = process.env,
    trustedConversationMessages,
    expectedHostBinding,
    runtimeConfig
  }: {
    env?: Environment;
    trustedConversationMessages?: ConversationMessage[];
    expectedHostBinding?: JudgmentHostBinding;
    runtimeConfig?: JudgmentRuntimeCoreConfig;
  } = {}
): JudgmentRequest {
  const resolvedConfig = resolveJudgmentCoreConfig({ runtimeConfig, expectedHostBinding }, env);
  return buildJudgmentRequestWithCoreConfig(payload, resolvedConfig, trustedConversationMessages);
}

function includesTerm(text: string, terms: string[]): boolean {
  const normalized = text.toLocaleLowerCase();
  return terms.some((term) => {
    const normalizedTerm = term.toLocaleLowerCase();
    if (!/^[a-z0-9_-]+$/u.test(normalizedTerm)) return normalized.includes(normalizedTerm);
    const escaped = normalizedTerm.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    return new RegExp(`(^|[^a-z0-9_])${escaped}([^a-z0-9_]|$)`, 'u').test(normalized);
  });
}

function matchIntent(text: string): JudgmentClassification['intent'] | null {
  return INTENT_TERMS.find(([, terms]) => includesTerm(text, terms))?.[0] ?? null;
}

function matchDomains(text: string): JudgmentClassification['domains'] {
  return DOMAIN_TERMS.filter(([, terms]) => includesTerm(text, terms)).map(([domain]) => domain);
}

function priorClassification(request: JudgmentRequest): { classification: JudgmentClassification; source: 'prior_receipt' | 'prior_message'; turnIds: string[] } | null {
  const receipts = request.conversation_context.prior_receipts;
  for (let index = receipts.length - 1; index >= 0; index -= 1) {
    const projection = record(receipts[index]);
    const classification = record(projection?.classification) as unknown as JudgmentClassification | null;
    if (classification && Array.isArray(classification.domains) && typeof classification.intent === 'string') {
      return {
        classification,
        source: 'prior_receipt',
        turnIds: typeof projection?.turn_id === 'string' ? [projection.turn_id] : []
      };
    }
  }

  const priorUsers = request.conversation_context.messages
    .filter((message) => message.role === 'user' && message.turn_id !== request.turn_id)
    .reverse();
  for (const message of priorUsers) {
    const intent = matchIntent(message.text);
    const domains = matchDomains(message.text);
    if (intent || domains.length > 0) {
      return {
        classification: {
          intent: intent ?? 'answer',
          domains: domains.length > 0 ? domains : ['general'],
          confidence: 'inferred'
        },
        source: 'prior_message',
        turnIds: message.turn_id ? [message.turn_id] : []
      };
    }
  }
  return null;
}

function dagForDomain(domain: JudgmentClassification['domains'][number]): string {
  return {
    general: 'direct.v1',
    knowledge: 'knowledge.v1',
    engineering: 'engineering.v1',
    organization: 'organization.v1',
    operations: 'operations.v1',
    personal_judgment: 'personal-judgment.v1'
  }[domain];
}

function buildActiveGraph(dagIds: string[]): { active_nodes: string[]; active_edges: Array<[string, string]>; active_node_definitions: JudgmentNodeDefinition[] } {
  const activeNodes = ['entry', 'reconcile'];
  const edges: Array<[string, string]> = [['entry', 'reconcile']];
  for (const dagId of dagIds) {
    const path = DAGS[dagId];
    if (!path) throw new Error(`unknown judgment DAG: ${dagId}`);
    if (path[0]) edges.push(['reconcile', path[0]]);
    for (let index = 0; index < path.length; index += 1) {
      const node = path[index];
      if (!activeNodes.includes(node)) activeNodes.push(node);
      const next = path[index + 1];
      if (next) edges.push([node, next]);
    }
    if (path.at(-1)) edges.push([path.at(-1) as string, 'merge']);
  }
  activeNodes.push('merge', 'receipt');
  edges.push(['merge', 'receipt']);
  return {
    active_nodes: activeNodes,
    active_edges: edges,
    active_node_definitions: activeNodes.map((id) => NODES[id])
  };
}

export async function resolveLocalJudgment(request: JudgmentRequest, options: LocalResolverOptions = {}): Promise<JudgmentReceipt> {
  const now = options.now ?? (() => new Date());
  const id = options.id ?? randomUUID;
  const followsPrior = includesTerm(request.request, FOLLOW_UP_TERMS);
  const prior = followsPrior ? priorClassification(request) : null;
  const detectedIntent = matchIntent(request.request);
  const detectedDomains = matchDomains(request.request);

  if (followsPrior && !prior && detectedDomains.length === 0) {
    return makeReceipt(request, {
      id: id(),
      now: now(),
      status: 'needs_clarification',
      classification: null,
      evidence: { source: 'resolver', source_turn_ids: [], matcher_ids: [] },
      reasons: ['conversation_referent_missing'],
      dagIds: ['clarification.v1'],
      unresolved: ['conversation_referent'],
      rationale: ['The Host kept the turn managed and selected a clarification instead of refusing the response.']
    });
  }

  const inheritedDomains = detectedDomains.length === 0 && prior ? prior.classification.domains : [];
  const domains: JudgmentClassification['domains'] = detectedDomains.length > 0
    ? detectedDomains
    : inheritedDomains.length > 0 ? inheritedDomains : ['general'];
  const intent = detectedIntent ?? prior?.classification.intent ?? 'answer';
  const inherited = detectedDomains.length === 0 && Boolean(prior);
  const classification: JudgmentClassification = {
    intent,
    domains,
    confidence: inherited ? 'inferred' : 'confirmed'
  };
  const dagIds = [...new Set(domains.map(dagForDomain))];
  if (AUTHORITY_INTENTS.has(intent)) dagIds.push('authority.v1');
  const matcherIds = [
    ...(detectedIntent ? [`intent:${detectedIntent}`] : []),
    ...detectedDomains.map((domain) => `domain:${domain}`)
  ];

  return makeReceipt(request, {
    id: id(),
    now: now(),
    status: 'resolved',
    classification,
    evidence: {
      source: inherited && prior ? prior.source : 'current_request',
      source_turn_ids: inherited && prior ? prior.turnIds : [request.turn_id],
      matcher_ids: matcherIds
    },
    reasons: inherited ? ['classification_inherited_from_prior_turn'] : [],
    dagIds,
    unresolved: [],
    rationale: ['The local Resolver selected only the judgment branches required by this turn.']
  });
}

function makeReceipt(request: JudgmentRequest, input: {
  id: string;
  now: Date;
  status: JudgmentReceipt['status'];
  classification: JudgmentClassification | null;
  evidence: JudgmentReceipt['classification_evidence'];
  reasons: string[];
  dagIds: string[];
  unresolved: string[];
  rationale: string[];
}): JudgmentReceipt {
  const graph = buildActiveGraph(input.dagIds);
  const receiptWithoutPlan = {
    resolution_id: input.id,
    resolved_at: input.now.toISOString(),
    turn_id: request.turn_id,
    request_digest: sha256(canonicalJson(request)),
    context_digest: sha256(canonicalJson(request.conversation_context)),
    status: input.status,
    runtime_version: RUNTIME_VERSION,
    manifest_digest: MANIFEST_DIGEST,
    host_binding: {
      adapter_id: 'brainbase-local' as const,
      adapter_version: '1' as const,
      status: 'managed' as const,
      enforcement_level: 'host_contract' as const
    },
    ...(request.project_code ? { project_code: request.project_code } : {}),
    classification: input.classification,
    classification_evidence: input.evidence,
    reconciliation_reasons: input.reasons,
    selected_dag_ids: input.dagIds,
    applicable_policies: [{
      id: 'portable.action-authorization-separate.v1',
      instruction: 'A judgment receipt never authorizes a write or external action.'
    }],
    ...graph,
    unresolved: input.unresolved,
    rationale: input.rationale
  };
  return {
    ...receiptWithoutPlan,
    plan_digest: receiptPlanDigest(receiptWithoutPlan)
  };
}

function receiptPlanDigest(receipt: Record<string, unknown>): string {
  const planValue = { ...receipt };
  delete planValue.resolution_id;
  delete planValue.resolved_at;
  delete planValue.request_digest;
  delete planValue.plan_digest;
  return sha256(canonicalJson(planValue));
}

export { verifyReceipt as verifyLocalJudgmentReceipt };

function verifyReceipt(
  receipt: JudgmentReceipt,
  request: JudgmentRequest,
  expectedHostBinding: JudgmentHostBinding = DEFAULT_HOST_BINDING
): JudgmentReceipt {
  const expectedBinding = normalizeExpectedHostBinding(expectedHostBinding);
  if (!record(receipt) || receipt.turn_id !== request.turn_id) throw new Error('judgment_receipt_turn_mismatch');
  if (receipt.request_digest !== sha256(canonicalJson(request))) throw new Error('judgment_receipt_request_mismatch');
  if (receipt.context_digest !== sha256(canonicalJson(request.conversation_context))) throw new Error('judgment_receipt_context_mismatch');
  if (receipt.runtime_version !== RUNTIME_VERSION || receipt.manifest_digest !== MANIFEST_DIGEST) {
    throw new Error('judgment_receipt_runtime_mismatch');
  }
  if (receipt.host_binding?.adapter_id !== expectedBinding.adapter_id
    || receipt.host_binding.adapter_version !== expectedBinding.adapter_version
    || receipt.host_binding.status !== expectedBinding.status
    || receipt.host_binding.enforcement_level !== expectedBinding.enforcement_level) {
    throw new Error('judgment_receipt_binding_unmanaged');
  }
  if (!Array.isArray(receipt.active_node_definitions) || receipt.active_node_definitions.length === 0) {
    throw new Error('judgment_receipt_active_nodes_missing');
  }
  if (receipt.plan_digest !== receiptPlanDigest(receipt as unknown as Record<string, unknown>)) {
    throw new Error('judgment_receipt_plan_mismatch');
  }
  return receipt;
}

function existingAdoption(
  request: JudgmentRequest,
  runtimeConfig: JudgmentRuntimeCoreConfig
): JudgmentAdoptionEntry | null {
  const { target } = journalPaths(request.conversation_context.session_ref, request.turn_id, runtimeConfig.journalRoot);
  try {
    const entry = readAdoptionEntry(target, runtimeConfig.expectedHostBinding);
    if (entry.request_text_digest !== sha256(request.request)
      || entry.request.turn_id !== request.turn_id
      || entry.request.conversation_context.session_ref !== request.conversation_context.session_ref) {
      throw new Error('judgment_turn_receipt_conflict');
    }
    return entry;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

function existingAdoptionForPayload(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig
): JudgmentAdoptionEntry | null {
  const request = typeof payload.prompt === 'string' && payload.prompt.trim() ? payload.prompt : '';
  const turnId = typeof payload.turn_id === 'string' ? payload.turn_id.trim() : '';
  const sessionId = typeof payload.session_id === 'string' ? payload.session_id : '';
  if (!request || !turnId || !sessionId) return null;
  const sessionRef = sha256(sessionId);
  const { target } = journalPaths(sessionRef, turnId, runtimeConfig.journalRoot);
  try {
    const entry = readAdoptionEntry(target, runtimeConfig.expectedHostBinding);
    if (entry.request_text_digest !== sha256(request)
      || entry.request.turn_id !== turnId
      || entry.request.conversation_context.session_ref !== sessionRef) {
      throw new Error('judgment_turn_receipt_conflict');
    }
    return entry;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

function adoptReceipt(
  request: JudgmentRequest,
  receipt: JudgmentReceipt,
  runtimeConfig: JudgmentRuntimeCoreConfig
): JudgmentAdoptionEntry {
  const { directory, target } = journalPaths(request.conversation_context.session_ref, request.turn_id, runtimeConfig.journalRoot);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const ownerAudit = buildOwnerAudit(request, receipt);
  const entry: JudgmentAdoptionEntry = {
    schema_version: 'brainbase-judgment-adoption-v2',
    accepted_at: new Date().toISOString(),
    request_text_digest: sha256(request.request),
    request,
    receipt,
    receipt_digest: sha256(canonicalJson(receipt)),
    owner_audit: ownerAudit
  };
  const temp = join(directory, `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
  let descriptor: number | null = null;
  try {
    descriptor = openSync(temp, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
    writeFileSync(descriptor, `${JSON.stringify(entry)}\n`);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = null;
    try {
      linkSync(temp, target);
      return entry;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      return existingAdoption(request, runtimeConfig) as JudgmentAdoptionEntry;
    }
  } finally {
    if (descriptor !== null) {
      try {
        closeSync(descriptor);
      } catch {
        // Preserve the primary write error.
      }
    }
    try {
      unlinkSync(temp);
    } catch {
      // The target link is authoritative; temporary cleanup is best effort.
    }
  }
}

function artifactDigest(value: Record<string, unknown>, digestKey: string): string {
  const projection = { ...value };
  delete projection[digestKey];
  return sha256(canonicalJson(projection));
}

function readJsonArtifact(path: string): Record<string, unknown> {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (!record(value)) throw new Error('not an object');
    return value;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw error;
    throw new Error(`judgment_journal_corrupt:${basename(path)}`, { cause: error });
  }
}

const writeImmutableJson = writeImmutableJsonFile;
const withTurnLock = withJournalLock;

function readEpisode(path: string): JudgmentEpisode {
  const value = readJsonArtifact(path);
  if (value.schema_version !== 'brainbase-judgment-episode-v1'
    || typeof value.session_ref !== 'string'
    || typeof value.turn_id !== 'string'
    || typeof value.started_at !== 'string'
    || typeof value.request_text_digest !== 'string'
    || typeof value.initial_receipt_digest !== 'string'
    || !record(value.adoption)
    || !record(value.audit_contract)
    || typeof value.episode_digest !== 'string') {
    throw new Error(`judgment_journal_invalid:${basename(path)}`);
  }
  if (value.episode_digest !== artifactDigest(value, 'episode_digest')) {
    throw new Error(`judgment_episode_digest_mismatch:${basename(path)}`);
  }
  const adoption = value.adoption as unknown as JudgmentAdoptionEntry;
  const auditContract = value.audit_contract as Record<string, unknown>;
  if (auditContract.schema_version !== 'brainbase-owner-audit-contract-v1'
    || auditContract.repair_body_policy !== 'preserve'
    || (auditContract.zero_call_display_line !== null && typeof auditContract.zero_call_display_line !== 'string')
    || (auditContract.zero_call_display_line_digest !== null && typeof auditContract.zero_call_display_line_digest !== 'string')
    || (typeof auditContract.zero_call_display_line === 'string'
      && auditContract.zero_call_display_line_digest !== sha256(auditContract.zero_call_display_line))
    || (auditContract.zero_call_display_line === null && auditContract.zero_call_display_line_digest !== null)) {
    throw new Error(`judgment_owner_audit_contract_invalid:${basename(path)}`);
  }
  if (value.initial_receipt_digest !== sha256(canonicalJson(adoption.receipt))) {
    throw new Error(`judgment_episode_receipt_digest_mismatch:${basename(path)}`);
  }
  return value as unknown as JudgmentEpisode;
}

function verifyEpisodeAdoption(
  episode: JudgmentEpisode,
  adoptionPath: string,
  expectedHostBinding: JudgmentHostBinding = DEFAULT_HOST_BINDING
): void {
  const adoption = readAdoptionEntry(adoptionPath, expectedHostBinding);
  if (sha256(canonicalJson(adoption.receipt)) !== episode.initial_receipt_digest
    || adoption.request.turn_id !== episode.turn_id
    || adoption.request.conversation_context.session_ref !== episode.session_ref) {
    throw new Error('judgment_episode_adoption_mismatch');
  }
}

function readToolEvent(path: string): JudgmentToolEvent {
  const value = readJsonArtifact(path);
  if (value.schema_version !== 'brainbase-judgment-tool-event-v1'
    || typeof value.session_ref !== 'string'
    || typeof value.turn_id !== 'string'
    || typeof value.sequence !== 'number'
    || typeof value.recorded_at !== 'string'
    || typeof value.tool_use_id !== 'string'
    || typeof value.tool_name !== 'string'
    || !['routing', 'search', 'retrieval'].includes(String(value.audit_kind))
    || typeof value.success !== 'boolean'
    || !Array.isArray(value.satisfies)
    || !value.satisfies.every((capability) => typeof capability === 'string')
    || typeof value.display_line !== 'string'
    || typeof value.event_fingerprint !== 'string'
    || typeof value.event_digest !== 'string') {
    throw new Error(`judgment_journal_invalid:${basename(path)}`);
  }
  if (value.event_digest !== artifactDigest(value, 'event_digest')) {
    throw new Error(`judgment_tool_event_digest_mismatch:${basename(path)}`);
  }
  return value as unknown as JudgmentToolEvent;
}

function readEvents(directory: string): JudgmentToolEvent[] {
  let names: string[];
  try {
    names = readdirSync(directory).filter((name) => name.endsWith('.json')).sort();
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  const events = names.map((name) => readToolEvent(join(directory, name)));
  events.forEach((event, index) => {
    if (event.sequence !== index + 1) throw new Error('judgment_tool_event_sequence_invalid');
  });
  return events;
}

function readOrganizationEvents(directory: string): JudgmentOrganizationToolEvent[] {
  let names: string[];
  try {
    names = readdirSync(directory).filter((name) => name.endsWith('.json')).sort();
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  return names.map((name, index) => {
    const value = readJsonArtifact(join(directory, name));
    if (value.schema_version !== 'brainbase-organization-tool-event-v1'
      || value.sequence !== index + 1
      || typeof value.tool_use_id !== 'string'
      || typeof value.kind !== 'string'
      || typeof value.success !== 'boolean'
      || !record(value.safe_metadata)
      || typeof value.event_fingerprint !== 'string') {
      throw new Error(`judgment_journal_invalid:${name}`);
    }
    if ((value.input_digest !== undefined && !SHA256_HEX.test(String(value.input_digest)))
      || (value.response_digest !== undefined && value.response_digest !== null && !SHA256_HEX.test(String(value.response_digest)))) {
      throw new Error(`judgment_journal_invalid:${name}`);
    }
    if (value.event_digest !== artifactDigest(value, 'event_digest')) {
      throw new Error(`judgment_organization_event_digest_mismatch:${name}`);
    }
    return value as unknown as JudgmentOrganizationToolEvent;
  });
}

function readFinal(path: string): JudgmentFinalReceipt {
  const value = readJsonArtifact(path);
  if (value.schema_version !== 'brainbase-judgment-final-v1'
    || typeof value.session_ref !== 'string'
    || typeof value.turn_id !== 'string'
    || typeof value.finalized_at !== 'string'
    || typeof value.initial_receipt_digest !== 'string'
    || typeof value.event_count !== 'number'
    || typeof value.event_set_digest !== 'string'
    || typeof value.answer_digest !== 'string'
    || typeof value.final_digest !== 'string'
    || (value.completion_status !== undefined && !['complete', 'audit_degraded'].includes(String(value.completion_status)))
    || (value.completion_status === 'audit_degraded'
      ? !Array.isArray(value.audit_warnings) || value.audit_warnings.length === 0
        || !value.audit_warnings.every((line) => typeof line === 'string' && line.trim().length > 0)
      : value.audit_warnings !== undefined)) {
    throw new Error(`judgment_journal_invalid:${basename(path)}`);
  }
  if (value.final_digest !== artifactDigest(value, 'final_digest')) {
    throw new Error(`judgment_final_digest_mismatch:${basename(path)}`);
  }
  return value as unknown as JudgmentFinalReceipt;
}

const SHA256_HEX = /^[a-f0-9]{64}$/u;

export interface JudgmentTurnJournal {
  /** `null` when the turn has no episode. */
  readonly episode: JudgmentEpisode | null;
  readonly events: readonly JudgmentToolEvent[];
  readonly organization_events: readonly JudgmentOrganizationToolEvent[];
  /** `null` until the turn is finalized. */
  readonly final: JudgmentFinalReceipt | null;
}

/**
 * Reads one turn's journal for an adapter, with the same checks the Host
 * uses: every digest, the event sequence, and the episode's adoption against
 * the expected binding. A malformed artifact fails loudly; a missing turn is
 * an empty journal. Read-only and lock-free: every artifact is immutable.
 */
export function readJudgmentTurnJournal(input: {
  readonly journalRoot: string;
  readonly session_ref: string;
  readonly turn_id: string;
  readonly expectedHostBinding?: JudgmentHostBinding;
}): JudgmentTurnJournal {
  if (!isAbsolute(input.journalRoot)) throw new TypeError('judgment_turn_journal_root_invalid');
  if (!SHA256_HEX.test(input.session_ref)) throw new TypeError('judgment_turn_journal_session_ref_invalid');
  const turnId = typeof input.turn_id === 'string' ? input.turn_id.trim() : '';
  if (!turnId) throw new TypeError('judgment_turn_journal_turn_id_invalid');
  const paths = journalPaths(input.session_ref, turnId, input.journalRoot);
  if (!existsSync(paths.episode)) {
    return Object.freeze({ episode: null, events: [], organization_events: [], final: null });
  }
  const episode = readEpisode(paths.episode);
  verifyEpisodeAdoption(episode, paths.target, input.expectedHostBinding ?? DEFAULT_HOST_BINDING);
  if (episode.session_ref !== input.session_ref || episode.turn_id !== turnId) {
    throw new Error('judgment_episode_binding_mismatch');
  }
  return Object.freeze({
    episode,
    events: Object.freeze(readEvents(paths.events)),
    organization_events: Object.freeze(readOrganizationEvents(paths.organizationEvents)),
    final: existsSync(paths.final) ? readFinal(paths.final) : null
  });
}

function readContinuation(path: string): JudgmentContinuation {
  const value = readJsonArtifact(path);
  if (value.schema_version !== 'brainbase-judgment-continuation-v1'
    || typeof value.requested_at !== 'string'
    || !Array.isArray(value.missing_capabilities)
    || typeof value.expected_audit_lines_digest !== 'string'
    || typeof value.continuation_digest !== 'string') {
    throw new Error(`judgment_journal_invalid:${basename(path)}`);
  }
  if (value.continuation_digest !== artifactDigest(value, 'continuation_digest')) {
    throw new Error(`judgment_continuation_digest_mismatch:${basename(path)}`);
  }
  if (value.answer_body_binding !== undefined) {
    const binding = record(value.answer_body_binding);
    if (!binding || binding.schema_version !== 'brainbase-answer-body-binding-v1'
      || typeof binding.body_digest !== 'string'
      || typeof binding.character_count !== 'number') {
      throw new Error(`judgment_answer_body_binding_invalid:${basename(path)}`);
    }
  }
  return value as unknown as JudgmentContinuation;
}

function requiredAuditLines(episode: JudgmentEpisode, events: JudgmentToolEvent[]): string[] {
  return [
    episode.adoption.owner_audit.display_line,
    ...(events.length === 0 && episode.audit_contract.zero_call_display_line
      ? [episode.audit_contract.zero_call_display_line]
      : []),
    ...events.map((event) => event.display_line)
  ];
}

function answerContainsExactAuditPrefix(answer: string, expectedLines: string[]): boolean {
  const lines = answer.replaceAll('\r\n', '\n').split('\n').map((line) => line.replace(/[ \t]+$/u, ''));
  const expected = expectedLines.map((line) => line.replace(/[ \t]+$/u, ''));
  if (!expected.every((line, index) => lines[index] === line)) return false;
  const counts = new Map(expected.map((line) => [line, expected.filter((candidate) => candidate === line).length]));
  return [...counts].every(([line, count]) => lines.filter((candidate) => candidate === line).length === count);
}

function normalizedAnswerBody(answer: string, expectedLines: string[]): string {
  const auditLines = new Set(expectedLines.map((line) => line.replace(/[ \t]+$/u, '')));
  const bodyLines = answer.replaceAll('\r\n', '\n').split('\n')
    .map((line) => line.replace(/[ \t]+$/u, ''))
    .filter((line) => !auditLines.has(line));
  while (bodyLines.length > 0 && (
    bodyLines[0] === '' || AUDIT_LINE_STRIP_PREFIX.test(bodyLines[0])
  )) bodyLines.shift();
  while (bodyLines.at(-1) === '') bodyLines.pop();
  return bodyLines.join('\n');
}

const OWNER_EXCERPT_LIMIT = 26;
const PRIOR_EVIDENCE_SOURCES = new Set<JudgmentReceipt['classification_evidence']['source']>([
  'prior_receipt',
  'prior_message'
]);

function sanitizeOwnerExcerpt(value: unknown): string {
  const redacted = String(value ?? '')
    .replace(/\b(token|api[_-]?key|secret|password)\s*=\s*[^\s]+/giu, '$1=[秘密情報]')
    .replace(/\b(?:sk-[a-z0-9_-]{8,}|ghp_[a-z0-9_]{8,}|github_pat_[a-z0-9_]{8,}|xox[a-z]-[a-z0-9-]{8,}|AIza[a-z0-9_-]{8,})\b/giu, '[秘密情報]')
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ')
    .replace(/[「」]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const points = Array.from(redacted);
  return points.length > OWNER_EXCERPT_LIMIT
    ? `${points.slice(0, OWNER_EXCERPT_LIMIT).join('')}…`
    : redacted;
}

function ownerEvidenceSource(request: JudgmentRequest, receipt: JudgmentReceipt): {
  sourceKind: JudgmentOwnerAudit['source_kind'];
  text: string;
  sourceTurnIds: string[];
} {
  const sourceTurnIds = Array.isArray(receipt.classification_evidence?.source_turn_ids)
    ? receipt.classification_evidence.source_turn_ids.filter((turnId) => typeof turnId === 'string')
    : [];
  const inherited = receipt.reconciliation_reasons?.includes('classification_inherited_from_prior_turn');
  const prior = PRIOR_EVIDENCE_SOURCES.has(receipt.classification_evidence?.source) || inherited;
  if (!prior) {
    return { sourceKind: 'current_request', text: request.request, sourceTurnIds };
  }

  const messages = Array.isArray(request.conversation_context?.messages)
    ? request.conversation_context.messages
    : [];
  const exact = [...messages].reverse().find((message) => (
    message.role === 'user'
    && message.turn_id !== request.turn_id
    && typeof message.turn_id === 'string'
    && sourceTurnIds.includes(message.turn_id)
  ));
  const fallback = sourceTurnIds.length === 0
    ? [...messages].reverse().find((message) => message.role === 'user' && message.turn_id !== request.turn_id)
    : undefined;
  return {
    sourceKind: exact ? 'prior_turn' : fallback ? 'prior_turn_fallback' : 'prior_turn_unavailable',
    text: exact?.text ?? fallback?.text ?? '',
    sourceTurnIds
  };
}

function ownerDecision(receipt: JudgmentReceipt): string {
  if (receipt.selected_dag_ids?.includes('knowledge.v1')) return 'Brainbase内検索が必要と判断';
  const byIntent: Partial<Record<JudgmentClassification['intent'], string>> = {
    implement: '実装依頼として継続',
    investigate: '調査として確認',
    diagnose: '原因診断として確認',
    review: 'レビューとして確認',
    design: '設計として検討',
    answer: '質問として回答',
    operate: '運用依頼として対応'
  };
  return receipt.classification?.intent
    ? byIntent[receipt.classification.intent] ?? '回答方針を確認'
    : '回答方針を確認';
}

function verifyOwnerAudit(ownerAuditValue: unknown, receipt: JudgmentReceipt): JudgmentOwnerAudit {
  const ownerAudit = record(ownerAuditValue) as unknown as JudgmentOwnerAudit | null;
  if (!ownerAudit || ownerAudit.schema_version !== 'brainbase-owner-audit-v1') {
    throw new Error('judgment_owner_audit_missing');
  }
  if (ownerAudit.source_receipt_digest !== sha256(canonicalJson(receipt))) {
    throw new Error('judgment_owner_audit_receipt_mismatch');
  }
  if (typeof ownerAudit.display_line !== 'string'
    || ownerAudit.text_digest !== sha256(ownerAudit.display_line)) {
    throw new Error('judgment_owner_audit_digest_mismatch');
  }
  return ownerAudit;
}

export function buildOwnerAudit(
  request: JudgmentRequest,
  receipt: JudgmentReceipt,
  { historicalExact = true }: { historicalExact?: boolean } = {}
): JudgmentOwnerAudit {
  const evidence = ownerEvidenceSource(request, receipt);
  const excerpt = sanitizeOwnerExcerpt(evidence.text);
  let decision = ownerDecision(receipt);
  let displayLine: string;

  if (receipt.status === 'needs_clarification' || receipt.selected_dag_ids.includes('clarification.v1')) {
    decision = '確認質問';
    displayLine = `⚠️ 判断参照: 「${excerpt || '現在の依頼'}」の対象を特定できず → ${decision}`;
  } else if (evidence.sourceKind === 'prior_turn_unavailable') {
    decision = '判断証跡を要確認';
    displayLine = `⚠️ 判断参照: 参照元の会話を確認できず → ${decision}`;
  } else {
    const prefix = evidence.sourceKind.startsWith('prior_turn') ? '直前の' : '';
    displayLine = `🧠 判断参照: ${prefix}「${excerpt || '現在の依頼'}」を参照 → ${decision} ✓`;
  }

  return {
    schema_version: 'brainbase-owner-audit-v1',
    renderer_version: '1',
    locale: 'ja-JP',
    historical_exact: historicalExact,
    source_receipt_digest: sha256(canonicalJson(receipt)),
    source_kind: evidence.sourceKind,
    source_turn_ids: evidence.sourceTurnIds,
    source_excerpt: excerpt,
    decision,
    display_line: displayLine,
    text_digest: sha256(displayLine)
  };
}

export function buildOwnerReferenceLine(request: JudgmentRequest, receipt: JudgmentReceipt): string {
  return buildOwnerAudit(request, receipt).display_line;
}

function invokeFailOpenObserver<T>(observer: ((event: T) => void) | undefined, event: T): void {
  if (!observer) return;
  try {
    const result: unknown = observer(event);
    if (result !== null && (typeof result === 'object' || typeof result === 'function')
      && typeof (result as PromiseLike<unknown>).then === 'function') {
      Promise.resolve(result).catch(() => {
        // Non-digest telemetry must never affect hook output or emit unhandled rejections.
      });
    }
  } catch {
    // Non-digest telemetry must never affect hook output.
  }
}

function emitReasoningGateTelemetry(
  options: SupportedJudgmentHostOptions,
  env: Environment,
  telemetry: SupportedReasoningGateTelemetryEvent
): void {
  const legacyMode = telemetry.reasoning_gate_mode;
  if (isReasoningGateMode(legacyMode)) {
    invokeFailOpenObserver(options.onReasoningGateTelemetry, { ...telemetry, reasoning_gate_mode: legacyMode });
  }
  invokeFailOpenObserver(options.onSupportedReasoningGateTelemetry, telemetry);
  const stderrMode = env.BRAINBASE_JUDGMENT_REASONING_GATE_TELEMETRY?.trim().toLowerCase();
  const shouldWriteStderr = stderrMode === 'stderr'
    || (telemetry.reasoning_gate_mode !== 'off' && stderrMode !== 'off');
  if (shouldWriteStderr) {
    try {
      process.stderr.write(`${JSON.stringify(telemetry)}\n`);
    } catch {
      // Non-digest telemetry must never affect hook output.
    }
  }
}

function successOutput(
  request: JudgmentRequest,
  receipt: JudgmentReceipt,
  ownerAudit: JudgmentOwnerAudit = buildOwnerAudit(request, receipt),
  options: SupportedJudgmentHostOptions = {},
  env: Environment = {},
  coreConfig: JudgmentRuntimeCoreConfig,
  { replay = false }: { replay?: boolean } = {}
): JudgmentHookOutput {
  const ownerReferenceLine = ownerAudit.display_line;
  const projectCode = request.project_code ?? receipt.project_code;
  const reasoningGateMode = resolveSupportedReasoningGateMode(options, env, projectCode);
  const reasoningGateEligible = shouldApplyReasoningGate(receipt);
  const applyReasoningGate = reasoningGateMode !== 'off' && reasoningGateEligible;
  let sessionWmPin: string | null = null;
  if (applyReasoningGate && reasoningGateMode === 'compact_4block_with_wm') {
    const wmState = readSessionMiniWorldModelV2(
      coreConfig.journalRoot,
      request.conversation_context.session_ref
    );
    if (wmState) {
      sessionWmPin = renderSessionMiniWorldModelPinV2(wmState, containsJudgmentFrameCredential);
    }
  }
  emitReasoningGateTelemetry(options, env, {
    event: 'judgment_reasoning_gate_evaluated',
    session_ref: request.conversation_context.session_ref,
    turn_id: request.turn_id,
    project_code: projectCode ?? null,
    replay,
    reasoning_gate_mode: reasoningGateMode,
    reasoning_gate_applied: applyReasoningGate,
    reasoning_gate_eligible: reasoningGateEligible,
    session_wm_injected: sessionWmPin !== null
  });
  const executionPlan = {
    status: receipt.status,
    active_edges: receipt.active_edges,
    active_node_definitions: receipt.active_node_definitions,
    unresolved: receipt.unresolved
  };
  const auditContract = {
    schema_version: 'brainbase-audit-contract-v1',
    owner_line: ownerReferenceLine,
    zero_call_line: receipt.selected_dag_ids.includes('knowledge.v1') ? null : ZERO_CALL_DISPLAY_LINE,
    portable_knowledge_tools: Object.keys(PORTABLE_KNOWLEDGE_TOOLS),
    required_order: ['judgment', 'knowledge', 'warning'],
    exact_once: true
  };
  const context = [
    'Brainbase Judgment Resolver Host contract completed before model generation.',
    'This is the only accepted receipt for the current turn. Do not call a resolver again or reclassify the turn.',
    'Use active_node_definitions in active_edges order. A clarification receipt means ask only the clarification selected by the receipt and continue the response.',
    'A judgment receipt is not action authorization. Normal host permissions and approval boundaries remain in force.',
    `The first line of every user-facing response must be exactly this Host-generated line:\n${ownerReferenceLine}`,
    'Do not alter, translate, summarize, omit, or repeat that owner-visible line. It reports judgment evidence, not action authorization or completed knowledge retrieval.',
    'After a portable Brainbase MCP call, preserve each Host-generated PostToolUse systemMessage after the judgment line in journal order. A success line proves only that call; a warning does not satisfy required knowledge retrieval.',
    receipt.selected_dag_ids.includes('knowledge.v1')
      ? 'This route requires a successful portable knowledge call; do not claim a zero-call completion.'
      : `If no portable Brainbase MCP call occurs, put this exact line immediately after the judgment line:\n${ZERO_CALL_DISPLAY_LINE}`,
    `Execution plan: ${JSON.stringify(executionPlan)}`,
    `audit_contract: ${JSON.stringify(auditContract)}`,
    ...(applyReasoningGate ? ['', reasoningGatePrompt(reasoningGateMode)] : []),
    ...(sessionWmPin ? ['', sessionWmPin] : [])
  ].join('\n');
  return {
    continue: true,
    suppressOutput: true,
    receipt,
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context }
  };
}

export async function runJudgmentHost(payload: JudgmentHookPayload, options: SupportedJudgmentHostOptions = {}): Promise<JudgmentHookOutput> {
  const env = options.env ?? process.env;
  const coreConfig = resolveJudgmentCoreConfig(options, env);
  const sessionId = typeof payload.session_id === 'string' ? payload.session_id : '';
  const turnId = typeof payload.turn_id === 'string' ? payload.turn_id.trim() : '';
  if (!sessionId || !turnId) throw new TypeError('UserPromptSubmit requires prompt, turn_id, and session_id');
  const paths = journalPaths(sha256(sessionId), turnId, coreConfig.journalRoot);
  return withTurnLock(paths.lock, async () => {
    try {
      const episode = readEpisode(paths.episode);
      verifyEpisodeAdoption(episode, paths.target, coreConfig.expectedHostBinding);
      const requestText = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
      if (!requestText || episode.request_text_digest !== sha256(requestText)) {
        throw new Error('judgment_episode_binding_mismatch');
      }
      return successOutput(episode.adoption.request, episode.adoption.receipt, episode.adoption.owner_audit, options, env, coreConfig, { replay: true });
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }

    const adopted = existingAdoptionForPayload(payload, coreConfig);
    const request = adopted?.request ?? buildJudgmentRequestWithCoreConfig(
      payload,
      coreConfig,
      options.trustedConversationMessages
    );
    const existing = adopted ?? existingAdoption(request, coreConfig);
    let adoption = existing;
    if (!adoption) {
      let stage: JudgmentResolutionFailure['stage'] = 'resolver';
      let verifiedReceipt: JudgmentReceipt;
      try {
        const receipt = await (options.resolver ?? resolveLocalJudgment)(request);
        stage = 'receipt_verification';
        verifiedReceipt = verifyReceipt(receipt, request, coreConfig.expectedHostBinding);
      } catch (error) {
        try {
          await options.onResolutionFailure?.({
            session_ref: request.conversation_context.session_ref,
            turn_id: request.turn_id,
            stage
          });
        } catch {
          // Preserve the original resolution error.
        }
        throw error;
      }
      adoption = adoptReceipt(request, verifiedReceipt, coreConfig);
    }
    const episodeWithoutDigest = {
      schema_version: 'brainbase-judgment-episode-v1' as const,
      session_ref: request.conversation_context.session_ref,
      turn_id: request.turn_id,
      started_at: new Date().toISOString(),
      request_text_digest: sha256(request.request),
      initial_receipt_digest: sha256(canonicalJson(adoption.receipt)),
      adoption,
      ...(options.taskProgress ? { task_progress_scope: taskProgressScopeSchema.parse(options.taskProgress.scope) } : {}),
      audit_contract: {
        schema_version: 'brainbase-owner-audit-contract-v1' as const,
        repair_body_policy: 'preserve' as const,
        zero_call_display_line: adoption.receipt.selected_dag_ids.includes('knowledge.v1')
          ? null
          : ZERO_CALL_DISPLAY_LINE,
        zero_call_display_line_digest: adoption.receipt.selected_dag_ids.includes('knowledge.v1')
          ? null
          : sha256(ZERO_CALL_DISPLAY_LINE)
      }
    };
    const episode: JudgmentEpisode = {
      ...episodeWithoutDigest,
      episode_digest: sha256(canonicalJson(episodeWithoutDigest))
    };
    writeImmutableJson(paths.episode, episode as unknown as Record<string, unknown>);
    return successOutput(adoption.request, adoption.receipt, adoption.owner_audit, options, env, coreConfig);
  });
}

function hookIdentity(payload: JudgmentHookPayload): { sessionRef: string; turnId: string } {
  const sessionId = typeof payload.session_id === 'string' ? payload.session_id : '';
  const turnId = typeof payload.turn_id === 'string' ? payload.turn_id.trim() : '';
  if (!sessionId || !turnId) throw new TypeError('Judgment lifecycle hook requires turn_id and session_id');
  return { sessionRef: sha256(sessionId), turnId };
}

type PortableKnowledgeTool = keyof typeof PORTABLE_KNOWLEDGE_TOOLS;

function normalizedToolName(toolName: string): string {
  return toolName.split(/__|[/.]/u).filter(Boolean).at(-1) ?? '';
}

function portableKnowledgeTool(toolName: string): PortableKnowledgeTool | null {
  const normalized = normalizedToolName(toolName);
  return normalized in PORTABLE_KNOWLEDGE_TOOLS ? normalized as PortableKnowledgeTool : null;
}

function validContentBlock(value: unknown): boolean {
  const block = record(value);
  if (!block || typeof block.type !== 'string') return false;
  if (block.type === 'text') return typeof block.text === 'string';
  if (block.type === 'image' || block.type === 'audio') {
    return typeof block.data === 'string' && typeof block.mimeType === 'string';
  }
  if (block.type === 'resource') return record(block.resource) !== null;
  if (block.type === 'resource_link') return typeof block.uri === 'string';
  return false;
}

function callResultStatus(response: unknown): 'success' | 'failure' | 'malformed' | 'empty' {
  const result = record(response);
  if (!result
    || !Array.isArray(result.content)
    || !result.content.every(validContentBlock)
    || (result.isError !== undefined && typeof result.isError !== 'boolean')) {
    return 'malformed';
  }
  if (result.isError === true) return 'failure';
  if (result.content.length === 0) return 'empty';
  const hasMeaningfulContent = result.content.some((value) => {
    const block = record(value);
    return block && (block.type !== 'text' || (typeof block.text === 'string' && block.text.trim().length > 0));
  });
  return hasMeaningfulContent ? 'success' : 'empty';
}

function sourceSelection(response: unknown): { selected: string[]; excluded: Array<{ source: string; reason: string }> } | null {
  const result = record(response);
  if (!result || !Array.isArray(result.content)) return null;
  for (const value of result.content) {
    const block = record(value);
    if (!block || block.type !== 'text' || typeof block.text !== 'string') continue;
    try {
      const parsed = JSON.parse(block.text);
      const parsedRecord = record(parsed);
      const selection = record(parsedRecord?.source_selection);
      if (!selection) continue;
      const selected = Array.isArray(selection.selected)
        ? selection.selected.filter((item): item is string => typeof item === 'string')
        : [];
      const excluded = Array.isArray(selection.excluded)
        ? selection.excluded.flatMap((item) => {
          const excludedItem = record(item);
          if (!excludedItem || typeof excludedItem.source !== 'string' || typeof excludedItem.reason !== 'string') return [];
          return [{ source: excludedItem.source, reason: excludedItem.reason }];
        })
        : [];
      if (selected.length > 0 || excluded.length > 0) return { selected, excluded };
    } catch {
      // Text content is not required to be JSON.
    }
  }
  return null;
}

function toolDisplayLine(
  tool: PortableKnowledgeTool,
  input: unknown,
  response: unknown,
  status: ReturnType<typeof callResultStatus>
): string {
  const contract = PORTABLE_KNOWLEDGE_TOOLS[tool];
  const target = contract.auditKind === 'routing'
    ? tool
    : sanitizeOwnerExcerpt(record(input)?.query ?? tool);
  if (status !== 'success') {
    const result = status === 'failure' ? '失敗応答' : status === 'malformed' ? '不正な応答形式' : '空応答';
    return `⚠️ ${contract.label}: 「${target}」→ ${result}を記録`;
  }
  const selection = sourceSelection(response);
  const selectionParts = selection ? [
    ...(selection.selected.length > 0 ? [`採用: ${selection.selected.map(sanitizeOwnerExcerpt).join('・')}`] : []),
    ...(selection.excluded.length > 0 ? [`除外: ${selection.excluded.map((item) => `${sanitizeOwnerExcerpt(item.source)}（${sanitizeOwnerExcerpt(item.reason)}）`).join('・')}`] : [])
  ] : [];
  const result = selectionParts.length > 0 ? selectionParts.join('／') : '正常応答を確認';
  return `📚 ${contract.label}: 「${target}」→ ${result} ✓`;
}

async function recordToolUse(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig
): Promise<JudgmentToolEvent | null> {
  const { sessionRef, turnId } = hookIdentity(payload);
  const paths = journalPaths(sessionRef, turnId, runtimeConfig.journalRoot);
  const toolUseId = typeof payload.tool_use_id === 'string' ? payload.tool_use_id.trim() : '';
  const rawToolName = payload.tool_name ?? payload.toolName;
  const toolName = typeof rawToolName === 'string' ? rawToolName.trim() : '';
  if (!toolUseId || !toolName) throw new TypeError('PostToolUse requires tool_use_id and tool_name');
  const eventName = payload.hook_event_name ?? payload.hookEventName;
  const resolverFailure = eventName === 'PostToolUseFailure'
    && (toolName === 'brainbase_resolve_turn' || toolName === 'mcp__brainbase__brainbase_resolve_turn');
  if (normalizedToolName(toolName) === PERSONAL_KG_ANSWER_RECORD_TOOL) {
    if (eventName !== 'PostToolUseFailure') await recordPersonalKgAnswer(paths, sessionRef, turnId, toolUseId, payload, runtimeConfig.expectedHostBinding);
    return null;
  }
  const portableTool = portableKnowledgeTool(toolName);
  if (!portableTool && !resolverFailure) return null;
  return withTurnLock(paths.lock, async () => {
    let episode: JudgmentEpisode;
    try {
      episode = readEpisode(paths.episode);
      verifyEpisodeAdoption(episode, paths.target, runtimeConfig.expectedHostBinding);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        throw new Error('judgment_orphan_post_tool_use');
      }
      throw error;
    }
    if (episode.session_ref !== sessionRef || episode.turn_id !== turnId) {
      throw new Error('judgment_episode_binding_mismatch');
    }
    try {
      readFinal(paths.final);
      throw new Error('judgment_episode_already_finalized');
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const toolInput = resolverFailure ? null : payload.tool_input ?? null;
    const toolResponse = eventName === 'PostToolUseFailure'
      ? { isError: true, content: [] }
      : payload.tool_response ?? null;
    const responseStatus = callResultStatus(toolResponse);
    const eventFingerprint = sha256(canonicalJson({ tool_use_id: toolUseId, tool_name: toolName, tool_input: toolInput, tool_response: toolResponse }));
    const events = readEvents(paths.events);
    const replay = events.find((event) => event.tool_use_id === toolUseId);
    if (replay) {
      if (replay.event_fingerprint !== eventFingerprint) throw new Error('judgment_tool_event_conflict');
      return replay;
    }
    const eventWithoutDigest = {
      schema_version: 'brainbase-judgment-tool-event-v1' as const,
      session_ref: sessionRef,
      turn_id: turnId,
      sequence: events.length + 1,
      recorded_at: new Date().toISOString(),
      tool_use_id: toolUseId,
      tool_name: toolName,
      tool_input: toolInput,
      tool_response: toolResponse,
      audit_kind: portableTool ? PORTABLE_KNOWLEDGE_TOOLS[portableTool].auditKind : 'routing' as const,
      success: responseStatus === 'success',
      satisfies: responseStatus === 'success' ? ['knowledge.resolve'] : [],
      display_line: portableTool
        ? toolDisplayLine(portableTool, toolInput, toolResponse, responseStatus)
        : '⚠️ Brainbase呼出: brainbase_resolve_turn → 失敗',
      event_fingerprint: eventFingerprint
    };
    const event: JudgmentToolEvent = {
      ...eventWithoutDigest,
      event_digest: sha256(canonicalJson(eventWithoutDigest))
    };
    const name = `${String(event.sequence).padStart(8, '0')}-${sha256(toolUseId)}.json`;
    writeImmutableJson(join(paths.events, name), event as unknown as Record<string, unknown>);
    return event;
  });
}

function resolveAutonomyMode(options: SupportedJudgmentHostOptions, env: Environment): {
  mode: JudgmentAutonomyMode;
  canaryProjects: string[];
} {
  const rawMode = options.autonomyMode ?? env.BRAINBASE_JUDGMENT_AUTONOMY_MODE ?? 'off';
  if (!['off', 'canary', 'on'].includes(rawMode)) {
    throw new Error('judgment_autonomy_mode_invalid');
  }
  const configuredProjects = options.autonomyCanaryProjects
    ?? (env.BRAINBASE_JUDGMENT_AUTONOMY_CANARY_PROJECTS ?? '').split(',');
  const canaryProjects = [...new Set(configuredProjects.map((value) => value.trim()).filter(Boolean))];
  if (rawMode === 'canary' && canaryProjects.length === 0) {
    throw new Error('judgment_autonomy_canary_project_missing');
  }
  return { mode: rawMode as JudgmentAutonomyMode, canaryProjects };
}

/** A tool result that the answer-record tool rejected (`{"status":"error"}` text) is not a record. */
function answerRecordAccepted(response: unknown): boolean {
  if (callResultStatus(response) !== 'success') return false;
  const result = record(response);
  return !(result?.content as unknown[]).some((value) => {
    const block = record(value);
    if (!block || block.type !== 'text' || typeof block.text !== 'string') return false;
    try {
      return record(JSON.parse(block.text))?.status === 'error';
    } catch {
      return false;
    }
  });
}

/**
 * Keeps an accepted `brainbase_personal_kg_answer_record` call beside the turn's
 * events. It is not a knowledge event: it adds no audit line and does not change
 * the event set that the final receipt binds.
 */
async function recordPersonalKgAnswer(
  paths: ReturnType<typeof journalPaths>,
  sessionRef: string,
  turnId: string,
  toolUseId: string,
  payload: JudgmentHookPayload,
  expectedHostBinding: JudgmentHostBinding
): Promise<void> {
  if (!answerRecordAccepted(payload.tool_response)) return;
  await withTurnLock(paths.lock, async () => {
    let episode: JudgmentEpisode;
    try {
      episode = readEpisode(paths.episode);
      verifyEpisodeAdoption(episode, paths.target, expectedHostBinding);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        throw new Error('judgment_orphan_post_tool_use');
      }
      throw error;
    }
    if (episode.session_ref !== sessionRef || episode.turn_id !== turnId) {
      throw new Error('judgment_episode_binding_mismatch');
    }
    const target = join(paths.answerRecords, `${sha256(toolUseId)}.json`);
    if (existsSync(target)) return;
    writeImmutableJson(target, {
      schema_version: 'brainbase-personal-kg-answer-record-event-v1',
      session_ref: sessionRef,
      turn_id: turnId,
      tool_use_id: toolUseId,
      recorded_at: new Date().toISOString()
    });
  });
}

function hasPersonalKgAnswerRecord(directory: string): boolean {
  try {
    return readdirSync(directory).some((name) => name.endsWith('.json'));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * When the turn actually read the Personal KG and no answer record was kept,
 * the answer is sent back to the model once, so it records its judgment of
 * whether the records answer the question. The Host marks the repair, so a
 * turn is sent back at most once, whatever the adapter reports.
 */
async function evaluatePersonalKgAnswerStop(
  payload: JudgmentHookPayload,
  coreConfig: JudgmentRuntimeCoreConfig
): Promise<JudgmentStopBlock | null> {
  if (payload.stop_hook_active === true) return null;
  const { sessionRef, turnId } = hookIdentity(payload);
  const paths = journalPaths(sessionRef, turnId, coreConfig.journalRoot);
  if (!existsSync(paths.episode) || existsSync(paths.final) || existsSync(paths.personalKgRepair)) return null;
  return withTurnLock(paths.lock, async () => {
    if (existsSync(paths.final) || existsSync(paths.personalKgRepair)) return null;
    const read = readEvents(paths.events).some((event) => event.success
      && portableKnowledgeTool(event.tool_name) === 'search_personal_kg');
    if (!read || hasPersonalKgAnswerRecord(paths.answerRecords)) return null;
    writeImmutableJson(paths.personalKgRepair, {
      schema_version: 'brainbase-personal-kg-answer-repair-v1',
      session_ref: sessionRef,
      turn_id: turnId,
      requested_at: new Date().toISOString()
    });
    return {
      decision: 'block',
      block_kind: 'personal_kg_answer_record',
      reason: 'このターンではsearch_personal_kgでPersonal KGを読みましたが、brainbase_personal_kg_answer_recordが記録されていません。'
        + 'brainbase_personal_kg_answer_recordを呼び、読んだ記録が質問に直接答えているか（resolved / ambiguous / no_answer / conflicting / stale / unavailable）と参照したreference_idsを記録してから、回答を終えてください。'
    };
  });
}

async function evaluateTaskCompletionStop(
  payload: JudgmentHookPayload,
  paths: ReturnType<typeof journalPaths>,
  episode: JudgmentEpisode,
  events: readonly JudgmentToolEvent[],
  organizationEvents: readonly JudgmentOrganizationToolEvent[],
  port: JudgmentTaskCompletionPort | undefined
): Promise<JudgmentTaskCompletionResult | null> {
  if (!port) return null;
  let raw: unknown;
  try {
    raw = await port.evaluate(Object.freeze({
      session_ref: episode.session_ref,
      turn_id: episode.turn_id,
      episode_digest: episode.episode_digest,
      event_set_digest: sha256(canonicalJson(events)),
      request: episode.adoption.request.request,
      project_code: episode.adoption.request.project_code ?? episode.adoption.receipt.project_code ?? null,
      final_answer: typeof payload.last_assistant_message === 'string' ? payload.last_assistant_message : '',
      events,
      organization_events: organizationEvents,
      repair_requested: existsSync(paths.taskCompletionRepair)
    }));
  } catch {
    throw new Error('judgment_task_completion_unavailable');
  }
  return normalizeJudgmentTaskCompletionResult(raw);
}

type StopPolicyChainResult =
  | { kind: 'block'; block: JudgmentStopBlock }
  | { kind: 'finalize'; notes: string[]; auditWarnings: string[] };

/** The marker of a policy's `count`-th send-back; the first keeps the v1 name. */
function stopPolicyMarkerPath(directory: string, turnId: string, policyId: string, count = 1): string {
  return join(directory, `${sha256(turnId)}.stop-policy.${policyId}${count === 1 ? '' : `.${count}`}.json`);
}

function stopPolicyRepairPaths(directory: string, turnHash: string): string[] {
  const prefix = `${turnHash}.stop-policy.`;
  return readdirSync(directory)
    .filter((name) => name.startsWith(prefix) && /^[a-z][a-z0-9_]{1,39}(?:\.\d+)?\.json$/u.test(name.slice(prefix.length)))
    .map((name) => join(directory, name));
}

function stopPolicyRepairId(turnRef: string, instruction: string): string {
  return `r-${sha256(canonicalJson({ turn_ref: turnRef, instruction })).slice(0, 16)}`;
}

/** Read the latest compatible Stop policy repair of a verified, open turn. */
export async function readJudgmentStopPolicyRepair(
  turnRef: string,
  repairId: string,
  options: SupportedJudgmentHostOptions = {}
): Promise<JudgmentHostCompatRepairRead> {
  if (!isJudgmentHostCompatTurnRef(turnRef) || !isJudgmentHostCompatRepairId(repairId)) {
    throw new Error('judgment_repair_reference_invalid');
  }
  const config = resolveJudgmentCoreConfig(options, options.env ?? process.env);
  const root = realpathSync(config.journalRoot);
  const [sessionRef, turnHash] = turnRef.split('/');
  const directory = join(root, sessionRef);
  if (realpathSync(directory) !== directory) throw new Error('judgment_repair_path_outside_journal');
  const path = `${join(directory, turnHash)}.episode.json`;
  return withTurnLock(join(directory, `${turnHash}.lock`), async () => {
    if (realpathSync(path) !== path) throw new Error('judgment_repair_path_outside_journal');
    const episode = readEpisode(path);
    const paths = journalPaths(sessionRef, episode.turn_id, root);
    if (episode.session_ref !== sessionRef || sha256(episode.turn_id) !== turnHash) {
      throw new Error('judgment_repair_turn_binding_invalid');
    }
    if (realpathSync(paths.target) !== paths.target) throw new Error('judgment_repair_path_outside_journal');
    verifyEpisodeAdoption(episode, paths.target, config.expectedHostBinding);
    if (existsSync(paths.final)) throw new Error('judgment_repair_already_finalized');
    const latest = stopPolicyRepairPaths(directory, turnHash).map((marker) => {
      if (realpathSync(marker) !== marker) throw new Error('judgment_repair_path_outside_journal');
      return readJsonArtifact(marker);
    }).filter((marker) => marker.stop_attempt !== undefined)
      .sort((left, right) => Number(right.stop_attempt) - Number(left.stop_attempt))[0];
    if (!latest || latest.schema_version !== 'brainbase-stop-policy-repair-v1'
      || latest.session_ref !== sessionRef || latest.turn_id !== episode.turn_id
      || latest.episode_digest !== episode.episode_digest
      || !Number.isSafeInteger(latest.stop_attempt) || Number(latest.stop_attempt) < 1
      || typeof latest.instruction !== 'string' || sha256(latest.instruction) !== latest.reason_digest
      || latest.repair_id !== repairId || stopPolicyRepairId(turnRef, latest.instruction) !== repairId) {
      throw new Error('judgment_repair_binding_invalid');
    }
    return {
      schema_version: 'brainbase-judgment-repair-v1',
      turn_ref: turnRef,
      repair_id: repairId,
      stop_attempt: Number(latest.stop_attempt),
      instruction: latest.instruction
    };
  });
}

function stopPolicySendBacks(directory: string, turnId: string, policyId: string): number {
  let count = 0;
  while (count < MAX_STOP_POLICY_SEND_BACKS && existsSync(stopPolicyMarkerPath(directory, turnId, policyId, count + 1))) count += 1;
  return count;
}

/**
 * Runs the injected Stop policies in order. The first policy that asks to
 * continue and has not sent this turn back yet blocks once; the Host keeps a
 * marker per policy so a policy cannot loop the Stop hook.
 */
async function evaluateStopPolicyChain(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig,
  options: SupportedJudgmentHostOptions
): Promise<StopPolicyChainResult | null> {
  const policies = options.stopPolicies === undefined ? [] : assertJudgmentStopPolicies(options.stopPolicies);
  if (policies.length === 0 && !options.taskCompletion) return null;
  const { sessionRef, turnId } = hookIdentity(payload);
  const paths = journalPaths(sessionRef, turnId, runtimeConfig.journalRoot);
  if (!existsSync(paths.episode)) return null;
  return withTurnLock(paths.lock, async () => {
    const episode = readEpisode(paths.episode);
    verifyEpisodeAdoption(episode, paths.target, runtimeConfig.expectedHostBinding);
    if (episode.session_ref !== sessionRef || episode.turn_id !== turnId) {
      throw new Error('judgment_episode_binding_mismatch');
    }
    try {
      readFinal(paths.final);
      return null;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const events = readEvents(paths.events);
    const organizationEvents = readOrganizationEvents(paths.organizationEvents);
    const taskCompletion = await evaluateTaskCompletionStop(payload, paths, episode, events, organizationEvents, options.taskCompletion);
    if (taskCompletion?.repair === 'policy' && policies.length === 0) {
      throw new Error('judgment_task_completion_policy_missing');
    }
    const continuation = payload.stop_hook_active === true;
    const notes: string[] = [];
    const auditWarnings: string[] = [];
    const interrupted = judgmentStopInterrupted(payload as unknown as Record<string, unknown>);
    for (const policy of policies) {
      const counts = Object.fromEntries(policies
        .map((candidate) => [candidate.id, stopPolicySendBacks(paths.directory, turnId, candidate.id)] as const)
        .filter(([, count]) => count > 0));
      const sentBack = Object.keys(counts);
      const sentBackCount = counts[policy.id] ?? 0;
      let raw: unknown;
      try {
        raw = await policy.evaluate(Object.freeze({
          session_ref: sessionRef,
          turn_id: turnId,
          episode_digest: episode.episode_digest,
          event_set_digest: sha256(canonicalJson(events)),
          request: episode.adoption.request.request,
          project_code: episode.adoption.request.project_code ?? episode.adoption.receipt.project_code ?? null,
          selected_dag_ids: Object.freeze([...episode.adoption.receipt.selected_dag_ids]),
          final_answer: typeof payload.last_assistant_message === 'string' ? payload.last_assistant_message : '',
          events,
          organization_events: organizationEvents,
          task_completion: taskCompletion,
          sent_back: Object.freeze(sentBack),
          sent_back_counts: Object.freeze(counts),
          continuation,
          receipt: episode.adoption.receipt,
          interrupted
        }));
      } catch {
        throw new Error('judgment_stop_policy_unavailable');
      }
      const decision = normalizeJudgmentStopPolicyDecision(raw);
      if (decision === null) continue;
      if (decision.action === 'note') {
        (decision.audit_degraded ? auditWarnings : notes).push(decision.message);
        continue;
      }
      const limit = judgmentStopPolicyLimit(policy);
      if (sentBackCount >= limit || (limit === 1 && continuation)) {
        notes.push(judgmentStopPolicyExhaustedWarning(policy.id, decision.reason));
        continue;
      }
      const turnHash = sha256(turnId);
      const repairId = stopPolicyRepairId(`${sessionRef}/${turnHash}`, decision.reason);
      const stopAttempt = stopPolicyRepairPaths(paths.directory, turnHash).length + 1;
      writeImmutableJson(stopPolicyMarkerPath(paths.directory, turnId, policy.id, sentBackCount + 1), {
        schema_version: 'brainbase-stop-policy-repair-v1',
        session_ref: sessionRef,
        turn_id: turnId,
        policy_id: policy.id,
        send_back: sentBackCount + 1,
        stop_attempt: stopAttempt,
        episode_digest: episode.episode_digest,
        repair_id: repairId,
        instruction: decision.reason,
        requested_at: new Date().toISOString(),
        reason_digest: sha256(decision.reason)
      });
      return {
        kind: 'block',
        block: {
          decision: 'block', block_kind: 'stop_policy', policy_id: policy.id, repair_id: repairId,
          reason: `作業を継続します（${repairId}）。\n${decision.reason}`
        }
      };
    }
    if (taskCompletion && judgmentTaskCompletionUnverified(taskCompletion) && taskCompletion.repair !== 'policy') {
      if (!continuation && !existsSync(paths.taskCompletionRepair)) {
        writeImmutableJson(paths.taskCompletionRepair, {
          schema_version: 'brainbase-task-completion-repair-v1',
          session_ref: sessionRef,
          turn_id: turnId,
          requested_at: new Date().toISOString(),
          task_completion_check: taskCompletion
        });
        return {
          kind: 'block',
          block: { decision: 'block', block_kind: 'task_completion', reason: judgmentTaskCompletionMessage(taskCompletion) }
        };
      }
      notes.push(judgmentTaskCompletionWarning(taskCompletion));
    }
    return { kind: 'finalize', notes, auditWarnings };
  });
}

interface JudgmentAutonomyStopSnapshot {
  episode_digest: string;
  event_set_digest: string;
  context: {
    turn_id: string;
    request: string;
    final_answer: string;
    project_code?: string;
    selected_dag_ids: string[];
  };
}

function readAutonomyReceipt(path: string): JudgmentAutonomyReceipt {
  const value = readJsonArtifact(path);
  if (value.schema_version !== 'brainbase-judgment-autonomy-receipt-v1'
    || typeof value.session_ref !== 'string'
    || typeof value.turn_id !== 'string'
    || typeof value.recorded_at !== 'string'
    || !['canary', 'on'].includes(String(value.mode))
    || (value.project_code !== null && typeof value.project_code !== 'string')
    || typeof value.case_id !== 'string'
    || !['continue', 'human_required', 'not_applicable'].includes(String(value.verdict))
    || typeof value.reason_code !== 'string'
    || !['deterministic', 'same_codex', 'independent_resolver'].includes(String(value.source))
    || (value.question_digest !== null && typeof value.question_digest !== 'string')
    || !Array.isArray(value.basis_entity_ids)
    || !value.basis_entity_ids.every((entry) => typeof entry === 'string')
    || typeof value.autonomy_digest !== 'string') {
    throw new Error(`judgment_journal_invalid:${basename(path)}`);
  }
  if (value.autonomy_digest !== artifactDigest(value, 'autonomy_digest')) {
    throw new Error(`judgment_autonomy_receipt_digest_mismatch:${basename(path)}`);
  }
  return value as unknown as JudgmentAutonomyReceipt;
}

function autonomyReceiptProjection(receipt: JudgmentAutonomyReceipt): Record<string, unknown> {
  const { recorded_at: _recordedAt, autonomy_digest: _digest, ...projection } = receipt;
  return projection;
}

function persistAutonomyReceipt(
  paths: ReturnType<typeof journalPaths>,
  sessionRef: string,
  snapshot: JudgmentAutonomyStopSnapshot,
  evaluation: JudgmentAutonomyEvaluation,
  mode: Exclude<JudgmentAutonomyMode, 'off'>
): JudgmentAutonomyReceipt {
  const path = join(paths.autonomy, `${evaluation.case_id}.json`);
  const basisEntityIds = evaluation.resolver_decision?.basis.map((entry) => entry.entity_id) ?? [];
  const receiptWithoutDigest = {
    schema_version: 'brainbase-judgment-autonomy-receipt-v1' as const,
    session_ref: sessionRef,
    turn_id: snapshot.context.turn_id,
    recorded_at: new Date().toISOString(),
    mode,
    project_code: snapshot.context.project_code ?? null,
    case_id: evaluation.case_id,
    verdict: evaluation.verdict,
    reason_code: evaluation.reason_code,
    source: evaluation.source,
    question_digest: evaluation.question ? sha256(evaluation.question) : null,
    basis_entity_ids: basisEntityIds
  };
  const receipt: JudgmentAutonomyReceipt = {
    ...receiptWithoutDigest,
    autonomy_digest: artifactDigest(receiptWithoutDigest, 'autonomy_digest')
  };
  try {
    const existing = readAutonomyReceipt(path);
    if (canonicalJson(autonomyReceiptProjection(existing)) !== canonicalJson(autonomyReceiptProjection(receipt))) {
      throw new Error('judgment_autonomy_receipt_conflict');
    }
    return existing;
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  writeImmutableJson(path, receipt as unknown as Record<string, unknown>);
  return receipt;
}

async function autonomyStopSnapshot(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig
): Promise<JudgmentAutonomyStopSnapshot | null> {
  const answer = typeof payload.last_assistant_message === 'string' ? payload.last_assistant_message : '';
  if (!answer.trim()) return null;
  const { sessionRef, turnId } = hookIdentity(payload);
  const paths = journalPaths(sessionRef, turnId, runtimeConfig.journalRoot);
  return withTurnLock(paths.lock, async () => {
    let episode: JudgmentEpisode;
    try {
      episode = readEpisode(paths.episode);
      verifyEpisodeAdoption(episode, paths.target, runtimeConfig.expectedHostBinding);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        throw new Error('judgment_orphan_stop');
      }
      throw error;
    }
    if (episode.session_ref !== sessionRef || episode.turn_id !== turnId) {
      throw new Error('judgment_episode_binding_mismatch');
    }
    try {
      readFinal(paths.final);
      return null;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const events = readEvents(paths.events);
    return {
      episode_digest: episode.episode_digest,
      event_set_digest: sha256(canonicalJson(events)),
      context: {
        turn_id: turnId,
        request: episode.adoption.request.request,
        final_answer: answer,
        ...(episode.adoption.receipt.project_code
          ? { project_code: episode.adoption.receipt.project_code }
          : {}),
        selected_dag_ids: [...episode.adoption.receipt.selected_dag_ids]
      }
    };
  });
}

async function evaluateTaskProgressStop(
  payload: JudgmentHookPayload, runtimeConfig: JudgmentRuntimeCoreConfig, options: SupportedJudgmentHostOptions
): Promise<JudgmentStopBlock | null> {
  const { sessionRef, turnId } = hookIdentity(payload);
  const paths = journalPaths(sessionRef, turnId, runtimeConfig.journalRoot);
  return withTurnLock(paths.lock, async () => {
    let episode: JudgmentEpisode;
    try { episode = readEpisode(paths.episode); } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        throw new Error('judgment_orphan_stop');
      }
      throw error;
    }
    verifyEpisodeAdoption(episode, paths.target, runtimeConfig.expectedHostBinding);
    if (!episode.task_progress_scope) return null;
    const scope = taskProgressScopeSchema.parse(episode.task_progress_scope);
    const adapter = options.taskProgress;
    if (!adapter || canonicalJson(taskProgressScopeSchema.parse(adapter.scope)) !== canonicalJson(scope)) {
      throw new Error('judgment_task_progress_binding_changed');
    }
    try { readFinal(paths.final); return null; } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const events = readEvents(paths.events);
    const snapshot = {
      episode_digest: episode.episode_digest,
      event_set_digest: sha256(canonicalJson(events)),
      request: episode.adoption.request.request,
      events
    };
    const scopeRef = sha256(canonicalJson(scope));
    const directory = join(runtimeConfig.journalRoot, 'task-progress', scopeRef);
    return withTurnLock(`${directory}.lock`, async () => {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const entries = readdirSync(directory).sort().map((name) => {
        const entry = readJsonArtifact(join(directory, name));
        if (entry.entry_digest !== artifactDigest(entry, 'entry_digest')) {
          throw new Error('judgment_task_progress_journal_corrupt');
        }
        return entry;
      });
      let preparationCount = 0;
      let previousDigest: unknown = null;
      for (const entry of entries) {
        if (entry.scope_ref !== scopeRef || entry.previous_digest !== previousDigest) {
          throw new Error('judgment_task_progress_chain_corrupt');
        }
        const observation = taskProgressObservationSchema.parse(entry.observation);
        if (observation.kind === 'preparation_only') preparationCount += 1;
        if (observation.kind === 'verified_outcome') preparationCount = 0;
        previousDigest = entry.entry_digest;
      }
      const snapshotRef = sha256(canonicalJson({ episode: snapshot.episode_digest, events: snapshot.event_set_digest }));
      const replay = entries.find((entry) => entry.snapshot_ref === snapshotRef);
      if (replay) {
        if (replay.replan_required !== true) return null;
        throw new Error('judgment_task_progress_replan_requires_new_evidence');
      }
      const successfulIds = new Set(events.filter((event) => event.success).map((event) => event.tool_use_id));
      const observation = taskProgressObservationSchema.parse(await adapter.assess(snapshot));
      if (observation.kind !== 'waiting'
        && !observation.evidence_tool_use_ids.every((id) => successfulIds.has(id))) {
        throw new Error('judgment_task_progress_evidence_not_in_episode');
      }
      if (observation.kind === 'verified_outcome') {
        if (entries.some((entry) => {
          const prior = taskProgressObservationSchema.parse(entry.observation);
          return prior.kind === 'verified_outcome' && prior.verification_ref === observation.verification_ref;
        })) throw new Error('judgment_task_progress_outcome_repeated');
        if (!await adapter.verifyOutcome({ ...snapshot, observation })) {
          throw new Error('judgment_task_progress_outcome_unverified');
        }
        preparationCount = 0;
      }
      if (observation.kind === 'preparation_only') preparationCount += 1;
      const replanRequired = observation.kind === 'preparation_only' && preparationCount >= 2;
      const entry = {
        scope_ref: scopeRef, snapshot_ref: snapshotRef, previous_digest: previousDigest,
        observation, replan_required: replanRequired
      };
      writeImmutableJson(join(directory, `${String(entries.length + 1).padStart(8, '0')}.json`), {
        ...entry, entry_digest: sha256(canonicalJson(entry))
      });
      return replanRequired ? {
        decision: 'block', block_kind: 'semantic_replan',
        reason: '同じ完了条件について準備だけの反復を検出しました。資料を増やす継続を止め、業務成果または新しい否定結果を検証できる方針へ切り替えてください。完了・本人受入とは扱いません。'
      } : null;
    });
  });
}

async function evaluateAutonomyStop(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig,
  options: SupportedJudgmentHostOptions
): Promise<JudgmentStopBlock | null> {
  const autonomy = resolveAutonomyMode(options, options.env ?? process.env);
  if (autonomy.mode === 'off') return null;
  const snapshot = await autonomyStopSnapshot(payload, runtimeConfig);
  if (!snapshot) return null;
  if (autonomy.mode === 'canary'
    && (!snapshot.context.project_code || !autonomy.canaryProjects.includes(snapshot.context.project_code))) {
    return null;
  }

  // A resumed Stop must not invoke an independent LLM twice. Reclassify with
  // the pure fallback only; repeated routine/semantic escalation fails loud.
  const evaluation = await evaluateJudgmentAutonomy(
    snapshot.context,
    payload.stop_hook_active === true ? undefined : options.autonomyResolver
  );

  const { sessionRef, turnId } = hookIdentity(payload);
  const paths = journalPaths(sessionRef, turnId, runtimeConfig.journalRoot);
  const stillActive = await withTurnLock(paths.lock, async () => {
    const episode = readEpisode(paths.episode);
    verifyEpisodeAdoption(episode, paths.target, runtimeConfig.expectedHostBinding);
    if (episode.episode_digest !== snapshot.episode_digest) {
      throw new Error('judgment_autonomy_episode_changed');
    }
    const events = readEvents(paths.events);
    if (sha256(canonicalJson(events)) !== snapshot.event_set_digest) {
      throw new Error('judgment_autonomy_event_set_changed');
    }
    try {
      readFinal(paths.final);
      return false;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return true;
      throw error;
    }
  });
  if (!stillActive) return null;
  if (evaluation.verdict === 'continue' && payload.stop_hook_active === true) {
    throw new Error('judgment_autonomy_continuation_exhausted');
  }
  if (evaluation.verdict !== 'not_applicable') {
    await withTurnLock(paths.lock, async () => {
      persistAutonomyReceipt(paths, sessionRef, snapshot, evaluation, autonomy.mode as Exclude<JudgmentAutonomyMode, 'off'>);
    });
  }
  if (evaluation.verdict !== 'continue') return null;
  return {
    decision: 'block',
    block_kind: 'autonomy_continue',
    reason: renderJudgmentAutonomyContinuation(evaluation)
  };
}

interface SessionWorldModelFinalizeCandidate {
  readonly projectCode: string | undefined;
  readonly userPrompt: string;
  readonly finalAnswer: string;
  readonly priorReceiptsCount: number;
  readonly ownerAuditComplete: boolean;
}

async function enqueueSessionWorldModelUpdateFailOpen(input: {
  runtimeConfig: JudgmentRuntimeCoreConfig;
  options: SupportedJudgmentHostOptions;
  sessionRef: string;
  turnId: string;
  candidate: SessionWorldModelFinalizeCandidate;
}): Promise<void> {
  const updater = input.options.sessionWorldModelUpdater;
  if (!updater || !input.candidate.ownerAuditComplete) return;
  let mode: SupportedReasoningGateMode;
  try {
    mode = resolveSupportedReasoningGateMode(input.options, input.options.env ?? process.env, input.candidate.projectCode);
  } catch {
    return;
  }
  if (mode !== 'compact_4block_with_wm') return;

  const previousState = readSessionMiniWorldModelV2(input.runtimeConfig.journalRoot, input.sessionRef);
  if (previousState?.updated_after_turn_id === input.turnId) return;

  const turnSequence = Math.max(
    input.candidate.priorReceiptsCount + 1,
    (previousState?.turn_sequence ?? 0) + 1
  );
  const event: SessionWorldModelUpdateEventV2 = {
    session_ref: input.sessionRef,
    turn_id: input.turnId,
    turn_sequence: turnSequence,
    user_prompt: input.candidate.userPrompt,
    final_answer: input.candidate.finalAnswer,
    previous_state: previousState
  };

  const configuredTimeout = input.options.sessionWorldModelUpdateTimeoutMs;
  const timeoutMs = typeof configuredTimeout === 'number' && Number.isFinite(configuredTimeout) && configuredTimeout > 0
    ? configuredTimeout
    : DEFAULT_SESSION_WORLD_MODEL_UPDATE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(() => updater.enqueue(event)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('session_world_model_update_timeout')), timeoutMs);
      })
    ]);
  } catch {
    // Complete fail-open: exceptions or timeouts must never fail finalizeEpisode().
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function finalizeEpisode(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig,
  options: SupportedJudgmentHostOptions,
  auditWarnings: readonly string[]
): Promise<JudgmentFinalReceipt | JudgmentStopBlock> {
  const knowledgeEventSink = options.knowledgeEventSink;
  const { sessionRef, turnId } = hookIdentity(payload);
  const paths = journalPaths(sessionRef, turnId, runtimeConfig.journalRoot);
  const answer = typeof payload.last_assistant_message === 'string' ? payload.last_assistant_message : '';
  const answerDigest = sha256(answer);
  const lockedResult = await withTurnLock<{
    output: JudgmentFinalReceipt | JudgmentStopBlock;
    wmCandidate: SessionWorldModelFinalizeCandidate | null;
  }>(paths.lock, async () => {
    let episode: JudgmentEpisode;
    try {
      episode = readEpisode(paths.episode);
      verifyEpisodeAdoption(episode, paths.target, runtimeConfig.expectedHostBinding);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new Error('judgment_orphan_stop');
      throw error;
    }
    if (episode.session_ref !== sessionRef || episode.turn_id !== turnId) {
      throw new Error('judgment_episode_binding_mismatch');
    }
    const events = readEvents(paths.events);
    const eventSetDigest = sha256(canonicalJson(events));
    const expectedAuditLines = requiredAuditLines(episode, events);
    const body = normalizedAnswerBody(answer, expectedAuditLines);
    const projectCode = episode.adoption.request.project_code ?? episode.adoption.receipt.project_code;
    const priorReceiptsCount = episode.adoption.request.conversation_context.prior_receipts.length;
    try {
      const existing = readFinal(paths.final);
      if (existing.initial_receipt_digest !== episode.initial_receipt_digest
        || existing.event_count !== events.length
        || existing.event_set_digest !== eventSetDigest
        || existing.answer_digest !== answerDigest) {
        throw new Error('judgment_final_conflict');
      }
      await enqueueFinalizedKnowledgeEvent(
        knowledgeEventSink,
        sessionRef,
        turnId,
        existing,
        answer,
        projectCode
      );
      return {
        output: existing,
        wmCandidate: {
          projectCode,
          userPrompt: episode.adoption.request.request,
          finalAnswer: body,
          priorReceiptsCount,
          ownerAuditComplete: existing.owner_audit_complete === true
        }
      };
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const expectedAuditLinesDigest = sha256(canonicalJson(expectedAuditLines));
    const missingKnowledge = episode.adoption.receipt.selected_dag_ids.includes('knowledge.v1')
      && !events.some((event) => event.success && event.satisfies.includes('knowledge.resolve'));
    const missingOwnerAudit = !answerContainsExactAuditPrefix(answer, expectedAuditLines);
    let continuation: JudgmentContinuation | null = null;
    try {
      continuation = readContinuation(paths.continuation);
      if (continuation.expected_audit_lines_digest !== expectedAuditLinesDigest) {
        throw new Error('judgment_continuation_audit_lines_mismatch');
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const binding = continuation?.answer_body_binding;
    const missingAnswerBody = Boolean(binding) && (
      binding?.character_count !== body.length || binding.body_digest !== sha256(body)
    );
    if (missingKnowledge || missingOwnerAudit || missingAnswerBody) {
      const missingCapabilities = [
        ...(missingKnowledge ? ['knowledge.resolve'] : []),
        ...(missingOwnerAudit ? ['owner.audit.display'] : []),
        ...(missingAnswerBody ? ['answer.body.preservation'] : [])
      ];
      if (!continuation) {
        const continuationWithoutDigest = {
          schema_version: 'brainbase-judgment-continuation-v1' as const,
          requested_at: new Date().toISOString(),
          missing_capabilities: missingCapabilities,
          expected_audit_lines_digest: expectedAuditLinesDigest,
          ...(!missingKnowledge && missingOwnerAudit ? {
            answer_body_binding: {
              schema_version: 'brainbase-answer-body-binding-v1' as const,
              body_digest: sha256(body),
              character_count: body.length
            }
          } : {})
        };
        continuation = {
          ...continuationWithoutDigest,
          continuation_digest: sha256(canonicalJson(continuationWithoutDigest))
        };
        writeImmutableJson(paths.continuation, continuation as unknown as Record<string, unknown>);
      }
      const reasons = [
        ...(missingKnowledge ? ['required capability knowledge.resolveを実行し、成功した結果をepisodeへ記録する'] : []),
        ...(missingOwnerAudit ? [`最終回答の先頭に次の監査行をそのまま、この順番で各1回だけ表示する:\n${expectedAuditLines.join('\n')}`] : []),
        ...((missingAnswerBody || continuation.answer_body_binding) ? [
          '最初に差し戻された回答の監査行以外の本文を、削除・要約・置換せずそのまま残す'
        ] : [])
      ];
      return {
        output: {
          decision: 'block',
          block_kind: 'audit_repair',
          reason: `Brainbase judgment episodeを完了する前に${reasons.join('。その後')}。監査行の後に、元の回答本文をそのまま続けてください。`
        },
        wmCandidate: null
      };
    }
    const finalWithoutDigest = {
      schema_version: 'brainbase-judgment-final-v1' as const,
      session_ref: sessionRef,
      turn_id: turnId,
      finalized_at: new Date().toISOString(),
      initial_receipt_digest: episode.initial_receipt_digest,
      event_count: events.length,
      event_set_digest: eventSetDigest,
      answer_digest: answerDigest,
      completion_status: auditWarnings.length > 0 ? 'audit_degraded' as const : 'complete' as const,
      ...(auditWarnings.length > 0 ? { audit_warnings: auditWarnings } : {}),
      owner_audit_complete: true,
      owner_audit_line_count: expectedAuditLines.length
    };
    const final: JudgmentFinalReceipt = {
      ...finalWithoutDigest,
      final_digest: sha256(canonicalJson(finalWithoutDigest))
    };
    writeImmutableJson(paths.final, final as unknown as Record<string, unknown>);
    await enqueueFinalizedKnowledgeEvent(knowledgeEventSink, sessionRef, turnId, final, answer, projectCode);
    return {
      output: final,
      wmCandidate: {
        projectCode,
        userPrompt: episode.adoption.request.request,
        finalAnswer: body,
        priorReceiptsCount,
        ownerAuditComplete: final.owner_audit_complete === true
      }
    };
  });

  // Strictly AFTER withTurnLock has released: fail-open PR-B session mini WM v2 enqueue.
  if (lockedResult.wmCandidate) {
    await enqueueSessionWorldModelUpdateFailOpen({
      runtimeConfig,
      options,
      sessionRef,
      turnId,
      candidate: lockedResult.wmCandidate
    });
  }
  return lockedResult.output;
}

async function enqueueFinalizedKnowledgeEvent(
  sink: JudgmentKnowledgeEventSink | undefined,
  sessionRef: string,
  turnId: string,
  final: JudgmentFinalReceipt,
  answer: string,
  projectCode?: string
): Promise<JudgmentKnowledgeEvent | null> {
  if (!sink || final.completion_status === 'audit_degraded') return null;
  const hasExplicitProjectCode = typeof projectCode === 'string' && projectCode.trim().length > 0;
  const normalizedProjectCode = hasExplicitProjectCode
    ? normalizeJudgmentEventProjectCode(projectCode)
    : undefined;
  if (hasExplicitProjectCode && !normalizedProjectCode) return null;
  const event = toKnowledgeEventFromJudgmentEpisode({
    episode_id: `${sessionRef}:${turnId}`,
    session_id: sessionRef,
    turn_id: turnId,
    finalized_at: final.finalized_at,
    answer_digest: final.answer_digest,
    completion_status: 'complete',
    final_answer: answer,
    ...(normalizedProjectCode ? { project_code: normalizedProjectCode } : {})
  });
  if (event) await sink.enqueue(event);
  return event;
}

/**
 * Reads the turn without taking its lock: PreToolUse must not wait on a
 * resolver or a finalization. A missing episode is passed on as `null`.
 */
async function evaluatePreToolUse(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig,
  port: JudgmentPreToolUsePort
): Promise<JudgmentPreToolUseOutput | Record<string, never>> {
  let context: Parameters<JudgmentPreToolUsePort['decide']>[0];
  try {
    const { sessionRef, turnId } = hookIdentity(payload);
    const paths = journalPaths(sessionRef, turnId, runtimeConfig.journalRoot);
    let episode: JudgmentEpisode | null = null;
    try {
      episode = readEpisode(paths.episode);
      verifyEpisodeAdoption(episode, paths.target, runtimeConfig.expectedHostBinding);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      episode = null;
    }
    const toolName = typeof payload.tool_name === 'string' ? payload.tool_name
      : typeof payload.toolName === 'string' ? payload.toolName : '';
    context = Object.freeze({
      session_ref: sessionRef,
      turn_id: turnId,
      cwd: typeof payload.cwd === 'string' ? payload.cwd : null,
      tool: Object.freeze({
        name: toolName,
        use_id: typeof payload.tool_use_id === 'string' ? payload.tool_use_id : null,
        input: payload.tool_input
      }),
      episode: episode ? Object.freeze({
        episode_digest: episode.episode_digest,
        request: episode.adoption.request,
        receipt: episode.adoption.receipt
      }) : null,
      events: episode ? readEvents(paths.events) : [],
      organization_events: episode ? readOrganizationEvents(paths.organizationEvents) : []
    });
  } catch {
    return degradedJudgmentPreToolUseOutput('judgment_episode_unavailable');
  }
  let decision: unknown;
  try {
    decision = await port.decide(context);
  } catch {
    return degradedJudgmentPreToolUseOutput('judgment_pre_tool_use_port_failed');
  }
  try {
    return judgmentPreToolUseOutput(normalizeJudgmentPreToolUseDecision(decision));
  } catch {
    return degradedJudgmentPreToolUseOutput('judgment_pre_tool_use_decision_invalid');
  }
}

/**
 * Offers an organization tool to the injected classifier and keeps the
 * classification as an organization event of the turn. The Host's own tools
 * never reach this path.
 */
async function recordOrganizationToolEvent(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig,
  classifier: JudgmentToolEventClassifier
): Promise<JudgmentOrganizationToolEvent | null> {
  const { sessionRef, turnId } = hookIdentity(payload);
  const toolUseId = typeof payload.tool_use_id === 'string' ? payload.tool_use_id.trim() : '';
  const rawToolName = payload.tool_name ?? payload.toolName;
  const toolName = typeof rawToolName === 'string' ? rawToolName.trim() : '';
  if (!toolUseId || !toolName) return null;
  const paths = journalPaths(sessionRef, turnId, runtimeConfig.journalRoot);
  if (!existsSync(paths.episode) || existsSync(paths.final)) return null;
  return withTurnLock(paths.lock, async () => {
    if (existsSync(paths.final)) return null;
    const episode = readEpisode(paths.episode);
    verifyEpisodeAdoption(episode, paths.target, runtimeConfig.expectedHostBinding);
    const failed = (payload.hook_event_name ?? payload.hookEventName) === 'PostToolUseFailure';
    const organizationEvents = readOrganizationEvents(paths.organizationEvents);
    let raw: unknown;
    try {
      raw = await classifier.classify(Object.freeze({
        session_ref: sessionRef,
        session_id: payload.session_id as string,
        turn_id: turnId,
        cwd: typeof payload.cwd === 'string' ? payload.cwd : null,
        tool: Object.freeze({
          name: toolName,
          use_id: toolUseId,
          input: payload.tool_input ?? null,
          response: failed ? null : payload.tool_response ?? null,
          failed
        }),
        episode: Object.freeze({
          episode_digest: episode.episode_digest,
          request: episode.adoption.request,
          receipt: episode.adoption.receipt
        }),
        events: readEvents(paths.events),
        organization_events: organizationEvents
      }));
    } catch {
      throw new Error('judgment_tool_event_classifier_unavailable');
    }
    const classification = normalizeJudgmentToolEventClassification(raw);
    if (!classification) return null;
    const content = {
      tool_use_id: toolUseId,
      tool_name: toolName,
      kind: classification.kind,
      success: classification.success,
      safe_metadata: classification.safe_metadata ?? {},
      display_line: classification.display_line ?? null,
      model_context: classification.model_context ?? null
    };
    const eventFingerprint = sha256(canonicalJson(content));
    const replay = organizationEvents.find((event) => event.tool_use_id === toolUseId);
    if (replay) {
      if (replay.event_fingerprint !== eventFingerprint) throw new Error('judgment_organization_event_conflict');
      return replay;
    }
    const eventWithoutDigest = {
      schema_version: 'brainbase-organization-tool-event-v1' as const,
      session_ref: sessionRef,
      turn_id: turnId,
      sequence: organizationEvents.length + 1,
      recorded_at: new Date().toISOString(),
      ...content,
      // Outside the fingerprint, so a replay of an event recorded before the
      // digests existed is still the same event.
      input_digest: sha256(canonicalJson(payload.tool_input ?? null)),
      response_digest: failed ? null : sha256(canonicalJson(payload.tool_response ?? null)),
      event_fingerprint: eventFingerprint
    };
    const event: JudgmentOrganizationToolEvent = {
      ...eventWithoutDigest,
      event_digest: sha256(canonicalJson(eventWithoutDigest))
    };
    writeImmutableJson(
      join(paths.organizationEvents, `${String(event.sequence).padStart(8, '0')}-${sha256(toolUseId)}.json`),
      event as unknown as Record<string, unknown>
    );
    return event;
  });
}

function hostRecordsTool(payload: JudgmentHookPayload): boolean {
  const rawToolName = payload.tool_name ?? payload.toolName;
  const toolName = typeof rawToolName === 'string' ? rawToolName.trim() : '';
  return portableKnowledgeTool(toolName) !== null
    || normalizedToolName(toolName) === PERSONAL_KG_ANSWER_RECORD_TOOL
    || normalizedToolName(toolName) === 'brainbase_resolve_turn';
}

async function runFinalizeObservers(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig,
  configured: readonly JudgmentFinalizeObserver[] | undefined,
  final: JudgmentFinalReceipt
): Promise<string[]> {
  if (configured === undefined) return [];
  const observers = assertJudgmentFinalizeObservers(configured);
  if (observers.length === 0) return [];
  const { sessionRef, turnId } = hookIdentity(payload);
  const paths = journalPaths(sessionRef, turnId, runtimeConfig.journalRoot);
  const episode = readEpisode(paths.episode);
  const context = Object.freeze({
    session_ref: sessionRef,
    session_id: payload.session_id as string,
    cwd: typeof payload.cwd === 'string' ? payload.cwd : null,
    turn_id: turnId,
    final: Object.freeze({ ...final }),
    request: episode.adoption.request.request,
    project_code: episode.adoption.request.project_code ?? episode.adoption.receipt.project_code ?? null,
    final_answer: typeof payload.last_assistant_message === 'string' ? payload.last_assistant_message : '',
    events: readEvents(paths.events),
    organization_events: readOrganizationEvents(paths.organizationEvents)
  });
  const notices: string[] = [];
  for (const observer of observers) {
    try {
      const notice = normalizeJudgmentFinalizeObserverResult(await observer.observe(context));
      if (notice) notices.push(notice);
    } catch {
      notices.push(judgmentFinalizeObserverFailureNotice(observer.id));
    }
  }
  return notices;
}

type ProcessJudgmentHookOutput = Awaited<ReturnType<typeof processJudgmentHookEvent>>;

export async function processJudgmentHook(
  payload: JudgmentHookPayload,
  options: SupportedJudgmentHostOptions = {}
): Promise<ProcessJudgmentHookOutput> {
  const telemetry = options.onHookTelemetry;
  if (!telemetry) return processJudgmentHookEvent(payload, options);
  const hookEventName = payload.hook_event_name ?? payload.hookEventName ?? 'UserPromptSubmit';
  invokeFailOpenObserver(telemetry, judgmentHookTelemetryEvent({ hookEventName, stage: 'arrived', turnId: payload.turn_id }));
  let output: ProcessJudgmentHookOutput;
  try {
    output = await processJudgmentHookEvent(payload, options);
  } catch (error) {
    invokeFailOpenObserver(telemetry, judgmentHookTelemetryEvent({ hookEventName, stage: 'failed', turnId: payload.turn_id, reason: error }));
    throw error;
  }
  const blocked = record(output) && 'decision' in output && output.decision === 'block';
  invokeFailOpenObserver(telemetry, judgmentHookTelemetryEvent({
    hookEventName,
    stage: blocked ? 'blocked' : 'completed',
    turnId: payload.turn_id,
    reason: blocked ? (output as JudgmentStopBlock).block_kind : undefined
  }));
  return output;
}

function startFailurePath(journalRoot: string, sessionRef: string, turnId: string): string {
  return join(journalRoot, 'diagnostics', sessionRef, `${sha256(turnId)}.start-failure.json`);
}

function startFailed(payload: JudgmentHookPayload, runtimeConfig: JudgmentRuntimeCoreConfig): boolean {
  const sessionId = typeof payload.session_id === 'string' ? payload.session_id : '';
  const turnId = typeof payload.turn_id === 'string' ? payload.turn_id.trim() : '';
  if (!sessionId || !turnId) return false;
  const sessionRef = sha256(sessionId);
  if (existsSync(journalPaths(sessionRef, turnId, runtimeConfig.journalRoot).episode)) return false;
  try {
    const diagnostic = readJsonArtifact(startFailurePath(runtimeConfig.journalRoot, sessionRef, turnId));
    if (diagnostic.schema_version !== 'brainbase-judgment-start-failure-v1'
      || diagnostic.session_ref !== sessionRef || diagnostic.turn_id !== turnId
      || typeof diagnostic.failed_at !== 'string' || !Number.isFinite(Date.parse(diagnostic.failed_at))
      || typeof diagnostic.reason_code !== 'string' || !/^judgment_[a-z0-9_]{1,80}$/u.test(diagnostic.reason_code)) {
      throw new Error('judgment_start_failure_diagnostic_invalid');
    }
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

async function appendTurnInstructions(
  payload: JudgmentHookPayload,
  output: JudgmentHookOutput,
  port: JudgmentTurnContextPort
): Promise<JudgmentHookOutput> {
  const { sessionRef, turnId } = hookIdentity(payload);
  let raw: unknown;
  try {
    raw = await port.instructions(Object.freeze({
      session_id: payload.session_id as string,
      session_ref: sessionRef,
      turn_id: turnId,
      cwd: typeof payload.cwd === 'string' ? payload.cwd : null,
      request: typeof payload.prompt === 'string' ? payload.prompt.trim() : '',
      receipt: output.receipt
    }));
  } catch {
    throw new Error('judgment_turn_context_unavailable');
  }
  const instructions = normalizeJudgmentTurnInstructions(raw);
  if (!instructions) return output;
  return {
    ...output,
    hookSpecificOutput: {
      ...output.hookSpecificOutput,
      additionalContext: `${output.hookSpecificOutput.additionalContext}\n${instructions}`
    }
  };
}

export type JudgmentHookFailureResult =
  | { readonly kind: 'output'; readonly output: Record<string, unknown> }
  | { readonly kind: 'exit'; readonly code: 1; readonly stderr: string };

/**
 * What a hook entry point does with an error from `processJudgmentHook`.
 * Without `hookFailure` (or when it answers `block`) this is the default:
 * block the turn, or exit 1 for a Stop that is already a continuation. On
 * `continue` the turn goes on with a warning; a failed UserPromptSubmit also
 * leaves a start-failure diagnostic so the rest of the turn neither records
 * nor finalizes a judgment.
 */
export async function handleJudgmentHookFailure(
  payload: JudgmentHookPayload,
  error: unknown,
  options: SupportedJudgmentHostOptions = {}
): Promise<JudgmentHookFailureResult> {
  const reason = error instanceof Error ? error.message : String(error);
  const eventName = payload.hook_event_name ?? payload.hookEventName ?? 'UserPromptSubmit';
  const blocked = (): JudgmentHookFailureResult => (eventName === 'Stop' && payload.stop_hook_active === true
    ? { kind: 'exit', code: 1, stderr: `${reason}\n` }
    : { kind: 'output', output: blockedJudgmentOutput(reason) });
  if (!options.hookFailure) return blocked();
  const reasonCode = judgmentHookFailureReasonCode(error);
  if (eventName === 'Stop' && (reasonCode.startsWith('judgment_stop_policy_')
    || reasonCode === 'judgment_task_completion_policy_missing')) return blocked();
  const sessionId = typeof payload.session_id === 'string' && payload.session_id ? payload.session_id : null;
  const turnId = typeof payload.turn_id === 'string' && payload.turn_id.trim() ? payload.turn_id.trim() : null;
  const sessionRef = sessionId ? sha256(sessionId) : null;
  let action: unknown;
  try {
    action = await options.hookFailure.decide(Object.freeze({
      hook_event_name: eventName,
      reason_code: reasonCode,
      session_ref: sessionRef,
      turn_id: turnId
    }));
  } catch {
    return blocked();
  }
  if (normalizeJudgmentHookFailureAction(action) === 'block') return blocked();
  if (eventName === 'UserPromptSubmit') {
    // Without an identity or a journal root there is nowhere to keep the
    // diagnostic, and the rest of the turn could not see it: block instead.
    if (!sessionRef || !turnId) return blocked();
    let path: string;
    try {
      path = startFailurePath(resolveJudgmentCoreConfig(options, options.env ?? process.env).journalRoot, sessionRef, turnId);
      if (!existsSync(path)) {
        const diagnostic: JudgmentStartFailureDiagnostic = {
          schema_version: 'brainbase-judgment-start-failure-v1',
          session_ref: sessionRef,
          turn_id: turnId,
          failed_at: new Date().toISOString(),
          reason_code: reasonCode
        };
        writeImmutableJson(path, diagnostic as unknown as Record<string, unknown>);
      }
    } catch (diagnosticError) {
      if (!(diagnosticError instanceof Error && 'code' in diagnosticError && diagnosticError.code === 'EEXIST')) return blocked();
    }
    return { kind: 'output', output: { systemMessage: judgmentHookContinueWarning(eventName, reasonCode) } };
  }
  if (eventName === 'PreToolUse') {
    return { kind: 'output', output: degradedJudgmentPreToolUseOutput(reasonCode) as unknown as Record<string, unknown> };
  }
  return { kind: 'output', output: { systemMessage: judgmentHookContinueWarning(eventName, reasonCode) } };
}

/** The transcript path, only when it is a file inside the configured roots. */
function verifiedTranscriptPath(payload: JudgmentHookPayload, runtimeConfig: JudgmentRuntimeCoreConfig): string | null {
  if (typeof payload.transcript_path !== 'string' || !payload.transcript_path) return null;
  try {
    const canonicalPath = realpathSync(payload.transcript_path);
    if (!statSync(canonicalPath).isFile()) return null;
    return transcriptRoots(runtimeConfig).some((root) => pathInside(canonicalPath, root)) ? canonicalPath : null;
  } catch {
    return null;
  }
}

function transcriptContext(payload: JudgmentHookPayload, runtimeConfig: JudgmentRuntimeCoreConfig): JudgmentTranscriptContext {
  const { sessionRef, turnId } = hookIdentity(payload);
  return Object.freeze({
    hook_event_name: payload.hook_event_name ?? payload.hookEventName ?? 'UserPromptSubmit',
    session_id: payload.session_id as string,
    session_ref: sessionRef,
    turn_id: turnId,
    transcript_path: verifiedTranscriptPath(payload, runtimeConfig),
    cwd: typeof payload.cwd === 'string' ? payload.cwd : null
  });
}

async function resolveTurnRequest(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig,
  port: JudgmentTurnRequestPort
): Promise<JudgmentHookPayload> {
  const prompt = typeof payload.prompt === 'string' ? payload.prompt : '';
  let raw: unknown;
  try {
    raw = await port.resolve(Object.freeze({ ...transcriptContext(payload, runtimeConfig), prompt }));
  } catch {
    throw new Error('judgment_turn_request_unavailable');
  }
  const request = normalizeJudgmentTurnRequest(raw);
  return request === null ? payload : { ...payload, prompt: request };
}

/**
 * Binds a child agent's hook to its parent's turn. The parent turn must have
 * a verified episode and no final receipt; the child must have no turn of its
 * own. Returns `null` when the port does not bind the hook.
 */
async function bindSubagent(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig,
  port: JudgmentSubagentPort
): Promise<JudgmentSubagentBinding | null> {
  const context = transcriptContext(payload, runtimeConfig);
  let raw: unknown;
  try {
    raw = await port.bind(context);
  } catch {
    throw new Error('judgment_subagent_binding_unavailable');
  }
  const binding = normalizeJudgmentSubagentBinding(raw, { session_id: context.session_id, turn_id: context.turn_id });
  if (!binding) return null;
  if (existsSync(journalPaths(context.session_ref, context.turn_id, runtimeConfig.journalRoot).episode)) {
    throw new Error('judgment_subagent_binding_conflict');
  }
  const parent = journalPaths(sha256(binding.parent_session_id), binding.parent_turn_id, runtimeConfig.journalRoot);
  try {
    const episode = readEpisode(parent.episode);
    verifyEpisodeAdoption(episode, parent.target, runtimeConfig.expectedHostBinding);
  } catch {
    throw new Error('judgment_subagent_parent_unavailable');
  }
  if (existsSync(parent.final)) throw new Error('judgment_subagent_parent_unavailable');
  return binding;
}

/**
 * Keeps a bound child's tool call as delegated evidence of the parent turn:
 * the tool name, success and an input digest only, never the child's output.
 */
async function recordDelegatedToolEvent(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig,
  binding: JudgmentSubagentBinding
): Promise<JudgmentOrganizationToolEvent> {
  const { turnId: childTurnId } = hookIdentity(payload);
  const toolUseId = typeof payload.tool_use_id === 'string' ? payload.tool_use_id.trim() : '';
  const rawToolName = payload.tool_name ?? payload.toolName;
  const toolName = typeof rawToolName === 'string' ? rawToolName.trim() : '';
  if (!toolUseId || !toolName) throw new TypeError('PostToolUse requires tool_use_id and tool_name');
  const parentSessionRef = sha256(binding.parent_session_id);
  const paths = journalPaths(parentSessionRef, binding.parent_turn_id, runtimeConfig.journalRoot);
  return withTurnLock(paths.lock, async () => {
    if (existsSync(paths.final)) throw new Error('judgment_subagent_parent_unavailable');
    const episode = readEpisode(paths.episode);
    verifyEpisodeAdoption(episode, paths.target, runtimeConfig.expectedHostBinding);
    const failed = (payload.hook_event_name ?? payload.hookEventName) === 'PostToolUseFailure';
    const delegatedId = `delegated:${binding.child_ref}:${sha256(childTurnId).slice(0, 16)}:${toolUseId}`;
    const content = {
      tool_use_id: delegatedId,
      tool_name: `delegated.${toolName}`,
      kind: 'delegated',
      success: !failed,
      safe_metadata: {
        child_ref: binding.child_ref,
        input_digest: sha256(canonicalJson(payload.tool_input ?? null))
      },
      display_line: null,
      model_context: null
    };
    const eventFingerprint = sha256(canonicalJson(content));
    const organizationEvents = readOrganizationEvents(paths.organizationEvents);
    const replay = organizationEvents.find((event) => event.tool_use_id === delegatedId);
    if (replay) {
      if (replay.event_fingerprint !== eventFingerprint) throw new Error('judgment_organization_event_conflict');
      return replay;
    }
    const eventWithoutDigest = {
      schema_version: 'brainbase-organization-tool-event-v1' as const,
      session_ref: parentSessionRef,
      turn_id: binding.parent_turn_id,
      sequence: organizationEvents.length + 1,
      recorded_at: new Date().toISOString(),
      ...content,
      input_digest: content.safe_metadata.input_digest,
      response_digest: null,
      event_fingerprint: eventFingerprint
    };
    const event: JudgmentOrganizationToolEvent = {
      ...eventWithoutDigest,
      event_digest: sha256(canonicalJson(eventWithoutDigest))
    };
    writeImmutableJson(
      join(paths.organizationEvents, `${String(event.sequence).padStart(8, '0')}-${sha256(delegatedId)}.json`),
      event as unknown as Record<string, unknown>
    );
    return event;
  });
}

async function processSubagentHook(
  eventName: string,
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig,
  binding: JudgmentSubagentBinding
): Promise<JudgmentPreToolUseOutput | Record<string, never>> {
  if (eventName === 'PreToolUse') {
    const toolName = typeof payload.tool_name === 'string' ? payload.tool_name
      : typeof payload.toolName === 'string' ? payload.toolName : '';
    return judgmentPreToolUseOutput(judgmentControlToolCall(toolName, payload.tool_input)
      ? { decision: 'deny', reason: JUDGMENT_SUBAGENT_CONTROL_DENIAL }
      : { context: JUDGMENT_SUBAGENT_CONTEXT });
  }
  if (eventName === 'PostToolUse' || eventName === 'PostToolUseFailure') {
    await recordDelegatedToolEvent(payload, runtimeConfig, binding);
  }
  return {};
}

async function recordPostToolUse(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig,
  options: SupportedJudgmentHostOptions
): Promise<JudgmentPostToolUseEvent | null> {
  const event = await recordToolUse(payload, runtimeConfig);
  if (event || !options.toolEvents || hostRecordsTool(payload)) return event;
  return recordOrganizationToolEvent(payload, runtimeConfig, options.toolEvents);
}

async function renderPostToolUse(
  payload: JudgmentHookPayload,
  coreConfig: JudgmentRuntimeCoreConfig,
  event: JudgmentPostToolUseEvent | null,
  promoted: readonly JudgmentPostToolUseEvent[],
  port: JudgmentPostToolUsePort | undefined
): Promise<JudgmentPostToolUseOutput> {
  const events = event ? [...promoted, event] : promoted;
  const notices = events.flatMap((item) => item.display_line ? [item.display_line] : []);
  const contexts = events.flatMap((item) => 'model_context' in item && item.model_context ? [item.model_context] : []);
  let block: { decision: 'block'; reason: string } | undefined;
  if (port) {
    const { sessionRef, turnId } = hookIdentity(payload);
    const journal = readJudgmentTurnJournal({
      journalRoot: coreConfig.journalRoot,
      expectedHostBinding: coreConfig.expectedHostBinding,
      session_ref: sessionRef,
      turn_id: turnId
    });
    if (journal.episode && !journal.final) {
      let raw: unknown;
      try {
        raw = await port.evaluate(Object.freeze({
          hook_event_name: (payload.hook_event_name ?? payload.hookEventName) === 'PostToolUseFailure'
            ? 'PostToolUseFailure' : 'PostToolUse',
          tool_use_id: (payload.tool_use_id as string).trim(),
          episode: journal.episode,
          event,
          promoted_events: Object.freeze([...promoted]),
          journal
        }));
      } catch {
        throw new Error('judgment_post_tool_use_unavailable');
      }
      const result = normalizeJudgmentPostToolUseResult(raw);
      if (result?.action === 'block') block = { decision: 'block', reason: result.reason };
      if (result?.action === 'context') {
        contexts.push(result.additionalContext);
        if (result.systemMessage) notices.push(result.systemMessage);
      }
    }
  }
  return {
    ...block,
    ...(notices.length ? { systemMessage: notices.join('\n') } : {}),
    ...(contexts.length ? { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: contexts.join('\n') } } : {})
  };
}

/**
 * Records the completed calls the agent never reported, through the ordinary
 * PostToolUse path, before the reporting call. Runs only for a turn with an
 * episode and no final receipt. Returns the recorded completions.
 */
async function reconcileToolCompletions(
  payload: JudgmentHookPayload,
  runtimeConfig: JudgmentRuntimeCoreConfig,
  options: SupportedJudgmentHostOptions,
  port: JudgmentToolCompletionPort
): Promise<JudgmentPostToolUseEvent[]> {
  const context = transcriptContext(payload, runtimeConfig);
  const paths = journalPaths(context.session_ref, context.turn_id, runtimeConfig.journalRoot);
  if (!existsSync(paths.episode) || existsSync(paths.final)) return [];
  const currentToolUseId = typeof payload.tool_use_id === 'string' ? payload.tool_use_id.trim() : '';
  const recorded = [
    ...readEvents(paths.events).map((event) => event.tool_use_id),
    ...readOrganizationEvents(paths.organizationEvents).map((event) => event.tool_use_id)
  ];
  let raw: unknown;
  try {
    raw = await port.reconcile(Object.freeze({
      ...context,
      current_tool_use_id: currentToolUseId,
      recorded_tool_use_ids: Object.freeze([...new Set(recorded)])
    }));
  } catch {
    throw new Error('judgment_tool_completion_unavailable');
  }
  const events: JudgmentPostToolUseEvent[] = [];
  for (const completion of normalizeJudgmentToolCompletions(raw, currentToolUseId)) {
    const output = await recordPostToolUse(completionPayload(payload, completion), runtimeConfig, options);
    if (output) events.push(output);
  }
  return events;
}

async function processJudgmentHookEvent(
  payload: JudgmentHookPayload,
  options: SupportedJudgmentHostOptions = {}
): Promise<JudgmentHookOutput | JudgmentFinalReceipt | (JudgmentFinalReceipt & { systemMessage: string }) | JudgmentStopBlock | JudgmentPreToolUseOutput | JudgmentPostToolUseOutput | { systemMessage: string } | Record<string, never>> {
  const eventName = payload.hook_event_name ?? payload.hookEventName ?? 'UserPromptSubmit';
  if (eventName === 'UserPromptSubmit') {
    if (!options.turnRequest && !options.turnContext) return runJudgmentHost(payload, options);
    const coreConfig = resolveJudgmentCoreConfig(options, options.env ?? process.env);
    const request = options.turnRequest ? await resolveTurnRequest(payload, coreConfig, options.turnRequest) : payload;
    const output = await runJudgmentHost(request, options);
    return options.turnContext ? appendTurnInstructions(request, output, options.turnContext) : output;
  }
  const coreConfig = resolveJudgmentCoreConfig(options, options.env ?? process.env);
  if (['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop'].includes(eventName)) {
    try {
      if (startFailed(payload, coreConfig)) {
        return eventName === 'Stop' ? { systemMessage: JUDGMENT_START_FAILED_STOP_WARNING } : {};
      }
    } catch (error) {
      if (eventName === 'PreToolUse') return degradedJudgmentPreToolUseOutput('judgment_start_failure_diagnostic_invalid');
      throw error;
    }
  }
  if (options.subagent && ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop'].includes(eventName)) {
    let binding: JudgmentSubagentBinding | null;
    try {
      binding = await bindSubagent(payload, coreConfig, options.subagent);
    } catch (error) {
      if (eventName === 'PreToolUse') return degradedJudgmentPreToolUseOutput('judgment_subagent_binding_unavailable');
      throw error;
    }
    if (binding) return processSubagentHook(eventName, payload, coreConfig, binding);
  }
  if (options.turnRequest && (eventName === 'PreToolUse' || eventName === 'Stop')) {
    try {
      const context = transcriptContext(payload, coreConfig);
      const paths = journalPaths(context.session_ref, context.turn_id, coreConfig.journalRoot);
      if (context.transcript_path && !existsSync(paths.episode)) {
        const request = await resolveTurnRequest(payload, coreConfig, options.turnRequest);
        if (request !== payload) {
          const start = { ...request, hook_event_name: 'UserPromptSubmit' };
          let output = await runJudgmentHost(start, options);
          if (options.turnContext) output = await appendTurnInstructions(start, output, options.turnContext);
          if (eventName === 'PreToolUse') {
            return judgmentPreToolUseOutput({
              decision: 'deny',
              reason: 'Brainbase recovered this turn from its verified transcript. Review the turn context before retrying the tool.',
              context: output.hookSpecificOutput.additionalContext
            });
          }
        }
      }
    } catch (error) {
      if (eventName === 'PreToolUse') return degradedJudgmentPreToolUseOutput('judgment_turn_request_unavailable');
      throw error;
    }
  }
  if (eventName === 'PreToolUse') {
    if (options.toolCompletions) {
      try {
        await reconcileToolCompletions(payload, coreConfig, options, options.toolCompletions);
      } catch {
        return degradedJudgmentPreToolUseOutput('judgment_tool_completion_unavailable');
      }
    }
    return options.preToolUse ? evaluatePreToolUse(payload, coreConfig, options.preToolUse) : {};
  }
  if (eventName === 'PostToolUse' || eventName === 'PostToolUseFailure') {
    const reconciled = options.toolCompletions
      ? await reconcileToolCompletions(payload, coreConfig, options, options.toolCompletions)
      : [];
    const event = await recordPostToolUse(payload, coreConfig, options);
    return renderPostToolUse(payload, coreConfig, event, reconciled, options.postToolUse);
  }
  if (eventName === 'Stop') {
    if (options.toolCompletions) await reconcileToolCompletions(payload, coreConfig, options, options.toolCompletions);
    const progressBlock = await evaluateTaskProgressStop(payload, coreConfig, options);
    if (progressBlock) return progressBlock;
    const autonomyBlock = await evaluateAutonomyStop(payload, coreConfig, options);
    if (autonomyBlock) return autonomyBlock;
    const personalKgBlock = await evaluatePersonalKgAnswerStop(payload, coreConfig);
    if (personalKgBlock) return personalKgBlock;
    const policyChain = await evaluateStopPolicyChain(payload, coreConfig, options);
    if (policyChain?.kind === 'block') return policyChain.block;
    const output = await finalizeEpisode(payload, coreConfig, options, policyChain?.auditWarnings ?? []);
    if ('decision' in output && output.decision === 'block' && payload.stop_hook_active === true) {
      throw new Error('judgment_stop_repair_exhausted');
    }
    const warnings = [
      ...(policyChain?.kind === 'finalize' ? policyChain.notes : []),
      ...('decision' in output ? [] : [
        ...(output.audit_warnings ?? []),
        ...await runFinalizeObservers(payload, coreConfig, options.finalizeObservers, output)
      ])
    ];
    if (warnings.length > 0 && !('decision' in output)) {
      return { ...output, systemMessage: warnings.join('\n') };
    }
    return output;
  }
  return {};
}

export function blockedJudgmentOutput(reason: string): { continue: false; suppressOutput: false; stopReason: string } {
  return {
    continue: false,
    suppressOutput: false,
    stopReason: `Brainbase Judgment Host failed before the turn (${reason}).`
  };
}
