import {
  judgmentTurnRef, JudgmentTurnStateError,
  type JudgmentTurnStateStore, type JudgmentTurnStart, type JudgmentTurnFinal,
} from './judgment-turn-state-store.js';
import type { HostedJudgmentStopHost, JudgmentJournalTurnInput } from './judgment-journal-turn-publisher.js';
import {
  isReasoningGateMode,
  SUPPORTED_REASONING_GATE_MODES,
  type ReasoningGateMode,
  type SupportedReasoningGateMode,
} from './judgment-reasoning-gate-prompt.js';
import type { SessionWorldModelUpdaterV2 } from './judgment-session-world-model.js';

/** Minimal identity verified by the consuming host's authentication boundary. */
export interface RemoteJudgmentHookPrincipal {
  personId: string;
  organizationId: string;
  tenantId?: string;
  projectCodes: string[];
}

export const REMOTE_JUDGMENT_HOOK_PATH = '/host/judgment/hook';
export const REMOTE_JUDGMENT_HOOK_MAX_BODY_BYTES = 1024 * 1024;

export interface RemoteJudgmentHookDispatchResult {
  output: Record<string, unknown>;
  /**
   * Canonical artifacts from the host, never taken from the incoming hook payload.
   * `turnStart` is required on UserPromptSubmit. A dispatcher may return it on
   * Stop as well; the handler then makes sure the turn state is started before
   * it is finalized, which repairs a start the store missed.
   */
  turnStart?: JudgmentTurnStart;
  turnFinal?: JudgmentTurnFinal;
  receiptId?: string;
  routeResolutionSha256?: string;
  /** Optional non-digest reasoning gate telemetry surfaced by the Host dispatcher. */
  reasoningGateApplied?: boolean;
  reasoningGateMode?: ReasoningGateMode;
}

/**
 * Additive `RemoteJudgmentHookDispatchResult` that may also report the opt-in
 * v3.2 gate (`compact_non_exposed_v32`). Every `RemoteJudgmentHookDispatchResult`
 * is assignable to it.
 */
export interface SupportedRemoteJudgmentHookDispatchResult
  extends Omit<RemoteJudgmentHookDispatchResult, 'reasoningGateMode'> {
  reasoningGateMode?: SupportedReasoningGateMode;
}

/**
 * `remote`: a remote runtime. `claude-code` / `antigravity`: interactive CLI
 * hosts on the owner's loopback bridge or authenticated with a person's hosted JWT.
 */
export type RemoteJudgmentHookHost = 'remote' | HostedJudgmentStopHost;

/**
 * Authentication context verified by the Host before it reaches the hook
 * dispatcher.  A shared bearer intentionally has no trusted principal or
 * auth kind and therefore is not represented here.
 */
export type RemoteJudgmentHookAuthKind = 'brainbase-jwt' | 'company-authority';

/** Derive flags from verified authentication and the host's owner-loopback check. */
export function remoteJudgmentHookHostFlags(
  authKind: RemoteJudgmentHookAuthKind | 'shared-bearer',
  isOwnerLocalBridge: boolean,
): { personHostedClaudeCodeAllowed: boolean; localClaudeCodeAllowed: boolean } {
  return {
    personHostedClaudeCodeAllowed: authKind === 'brainbase-jwt',
    localClaudeCodeAllowed: authKind === 'shared-bearer' && isOwnerLocalBridge === true,
  };
}

export interface RemoteJudgmentHookDispatchOptions {
  turnStateStore?: JudgmentTurnStateStore;
  host: RemoteJudgmentHookHost;
  /** Principal verified by the Host authentication boundary, when available. */
  trustedPrincipal?: RemoteJudgmentHookPrincipal;
  /** The verified caller token, kept inside the dispatch boundary for canonical readback. */
  trustedToken?: string;
  /** Authentication kind verified by the Host authentication boundary. */
  trustedAuthKind?: RemoteJudgmentHookAuthKind;
  /** Raw encoded Company Authority response verified by the canonical API. */
  companyAuthorityResponse?: string;
  /** Optional PR-B ephemeral session mini world model v2 updater forwarded to the Host. */
  sessionWorldModelUpdater?: SessionWorldModelUpdaterV2;
}

export type RemoteJudgmentHookDispatch = (
  payload: Record<string, unknown>,
  projectCode: string | undefined,
  options: RemoteJudgmentHookDispatchOptions,
) => Promise<RemoteJudgmentHookDispatchResult>;

/** Additive dispatcher that may report `SupportedReasoningGateMode`. */
export type SupportedRemoteJudgmentHookDispatch = (
  payload: Record<string, unknown>,
  projectCode: string | undefined,
  options: RemoteJudgmentHookDispatchOptions,
) => Promise<SupportedRemoteJudgmentHookDispatchResult>;

/** Reasoning gate telemetry passed to the legacy `onReasoningGateTelemetry`. */
export interface RemoteJudgmentHookReasoningGateTelemetry {
  eventName: string;
  sessionId: string;
  turnId: string;
  projectCode?: string;
  reasoning_gate_applied: boolean;
  reasoning_gate_mode: ReasoningGateMode;
}

/** Reasoning gate telemetry for every supported mode, including v3.2. */
export interface SupportedRemoteJudgmentHookReasoningGateTelemetry
  extends Omit<RemoteJudgmentHookReasoningGateTelemetry, 'reasoning_gate_mode'> {
  reasoning_gate_mode: SupportedReasoningGateMode;
}

export interface RemoteJudgmentHookRequest {
  turnStateStore?: JudgmentTurnStateStore;
  method?: string;
  url?: string;
  authorization?: string;
  body: Buffer;
  bearerToken: string;
  projectCode?: string;
  /** Principal verified by the Host authentication boundary, never by request body fields. */
  trustedPrincipal?: RemoteJudgmentHookPrincipal;
  /** Verified caller token; never included in the response or diagnostic payload. */
  trustedToken?: string;
  /** Authentication kind verified by the Host authentication boundary. */
  trustedAuthKind?: RemoteJudgmentHookAuthKind;
  /** Raw encoded Company Authority response verified by the canonical API. */
  companyAuthorityResponse?: string;
  /** The x-brainbase-judgment-host header, when the caller declared one. */
  declaredHost?: string;
  /** True only on the owner's loopback bridge for a shared-bearer request. */
  localClaudeCodeAllowed?: boolean;
  /** True only for a person authenticated by the hosted MCP's JWT boundary. */
  personHostedClaudeCodeAllowed?: boolean;
  /**
   * The x-brainbase-repository header of a person-hosted Claude Code turn.
   * Caller-declared, so it is only a lookup key for `resolveProjectCode`;
   * the resolved project must still be inside the verified principal scope.
   */
  repository?: string;
  /**
   * Host-owned repository-to-project mapping, consulted only when a
   * person-hosted Claude Code turn sent no project code. Return undefined
   * when the host has no mapping for the repository.
   */
  resolveProjectCode?: (input: {
    repository: string;
    principal: RemoteJudgmentHookPrincipal;
  }) => Promise<string | undefined> | string | undefined;
  isAuthorized: (authorization: string | undefined, expectedToken: string) => boolean;
  dispatch: RemoteJudgmentHookDispatch;
  /** Optional HTTP publisher for person-authenticated hosted interactive Stop events. */
  journalTurnPublisher?: (input: JudgmentJournalTurnInput) => Promise<void>;
  /** Optional PR-B ephemeral session mini world model v2 updater forwarded to dispatch. */
  sessionWorldModelUpdater?: SessionWorldModelUpdaterV2;
  /** Optional non-digest reasoning gate telemetry observer (fail-open). */
  onReasoningGateTelemetry?: (details: {
    eventName: string;
    sessionId: string;
    turnId: string;
    projectCode?: string;
    reasoning_gate_applied: boolean;
    reasoning_gate_mode: ReasoningGateMode;
  }) => void;
  onDispatchError?: (details: {
    eventName: string;
    reason: string;
    errorName: string;
    errorCode?: string;
    causeReasonCode?: string;
  }) => void;
}

/**
 * Additive request accepted by `handleRemoteJudgmentHookRequest`. Every
 * `RemoteJudgmentHookRequest` is assignable to it. The legacy
 * `onReasoningGateTelemetry` still receives only `ReasoningGateMode`; use
 * `onSupportedReasoningGateTelemetry` to observe `compact_non_exposed_v32`.
 */
export interface SupportedRemoteJudgmentHookRequest extends Omit<RemoteJudgmentHookRequest, 'dispatch'> {
  dispatch: SupportedRemoteJudgmentHookDispatch;
  /** Optional non-digest telemetry observer for every supported mode (fail-open). */
  onSupportedReasoningGateTelemetry?: (details: SupportedRemoteJudgmentHookReasoningGateTelemetry) => void;
}

export interface RemoteJudgmentHookResponse {
  status: number;
  headers?: Record<string, string>;
  body: Record<string, unknown>;
}

const PROJECT_CODE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SUPPORTED_HOOK_EVENTS = new Set(['UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure', 'Stop']);
// The owner's Claude Code also sends a knowledge lookup's PreToolUse, so the
// Host can reserve the attempt it later records. A remote runtime keeps the
// events above.
const CLAUDE_CODE_HOOK_EVENTS = new Set([...SUPPORTED_HOOK_EVENTS, 'PreToolUse']);
const SAFE_REASON_CODE = /^[a-z][a-z0-9_]{1,80}$/;
const FORBIDDEN_SCOPE_REASON_CODES = new Set([
  'judgment_history_scope_mismatch',
  'judgment_history_project_denied',
  'judgment_history_shared_bearer_denied',
  // Current scope binder wording; retain the explicit deny classification if
  // the binder has not yet adopted the shorter reason code above.
  'judgment_history_scope_shared_bearer_rejected',
]);

/** Delays before the second and third attempt of a turn state write. */
const TURN_STATE_RETRY_DELAYS_MS = [100, 300] as const;

/** A store failure that another attempt may clear: a timeout, an unreachable or overloaded API, or a busy local lock. */
function transientTurnStateFailure(error: unknown): boolean {
  if (error instanceof JudgmentTurnStateError) {
    return error.status === 429 || error.status === 502 || error.status === 504
      || (error.status >= 500 && (error.code === 'judgment_turn_state_timeout' || error.code === 'judgment_turn_state_unavailable'));
  }
  return error instanceof Error && error.message === 'judgment_episode_lock_timeout';
}

/**
 * Writes turn state after the Host has written its own journal. Every write is
 * idempotent (`already_saved` for the same content), so a transient failure is
 * retried; a write that still fails answers the hook with an error, which a
 * runtime that resends the event repairs the same way.
 */
async function writeTurnState<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await write();
    } catch (error) {
      const delay = TURN_STATE_RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !transientTurnStateFailure(error)) throw error;
      await new Promise((resolveWait) => setTimeout(resolveWait, delay));
    }
  }
}

function isInternalJudgmentControlTool(payload: Record<string, unknown>): boolean {
  const toolName = payload.tool_name ?? payload.toolName;
  return typeof toolName === 'string'
    && ['mcp__brainbase__brainbase_judgment_state_record',
      'mcp__brainbase__brainbase_judgment_audit_read',
      'mcp__brainbase__brainbase_judgment_repair_read'].includes(toolName);
}

function invokeFailOpenObserver<T>(observer: ((details: T) => void) | undefined, details: T): void {
  if (!observer) return;
  try {
    const result: unknown = observer(details);
    if (result !== null && (typeof result === 'object' || typeof result === 'function')
      && typeof (result as PromiseLike<unknown>).then === 'function') {
      Promise.resolve(result).catch(() => {
        /* Fail-open observer cannot affect the hook response or emit unhandled rejections. */
      });
    }
  } catch {
    /* Fail-open observer cannot affect the hook response. */
  }
}

function safeCauseReasonCode(error: unknown): string | undefined {
  let current = typeof error === 'object' && error && 'cause' in error ? error.cause : undefined;
  const visited = new Set<unknown>();
  for (let depth = 0; depth < 6 && current && !visited.has(current); depth += 1) {
    visited.add(current);
    if (current instanceof Error && SAFE_REASON_CODE.test(current.message)) return current.message;
    current = typeof current === 'object' && 'cause' in current ? current.cause : undefined;
  }
  return undefined;
}

const REPOSITORY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

type HostedProjectResolution =
  | { kind: 'resolved'; projectCode: string }
  | { kind: 'unresolved' }
  | { kind: 'lookup_failed' };

async function resolveHostedProjectCode(
  request: SupportedRemoteJudgmentHookRequest,
  principal: RemoteJudgmentHookPrincipal,
): Promise<HostedProjectResolution> {
  const repository = request.repository?.trim();
  if (repository && REPOSITORY_PATTERN.test(repository) && request.resolveProjectCode) {
    let mapped: string | undefined;
    try {
      mapped = await request.resolveProjectCode({ repository, principal });
    } catch {
      // A failed lookup is not "no mapping": the repository may belong to a
      // project outside the person's scope. Record nothing; the caller retries.
      return { kind: 'lookup_failed' };
    }
    if (typeof mapped === 'string' && mapped) return { kind: 'resolved', projectCode: mapped };
  }
  const projects = [...new Set(principal.projectCodes)];
  return projects.length === 1
    ? { kind: 'resolved', projectCode: projects[0] }
    : { kind: 'unresolved' };
}

export async function handleRemoteJudgmentHookRequest(
  request: SupportedRemoteJudgmentHookRequest,
): Promise<RemoteJudgmentHookResponse | null> {
  if (request.method !== 'POST' || request.url !== REMOTE_JUDGMENT_HOOK_PATH) return null;

  if (!request.isAuthorized(request.authorization, request.bearerToken)) {
    return {
      status: 401,
      headers: { 'WWW-Authenticate': 'Bearer' },
      body: { error: 'unauthorized' },
    };
  }
  if (request.body.length > REMOTE_JUDGMENT_HOOK_MAX_BODY_BYTES) {
    return { status: 413, body: { error: 'judgment_hook_payload_too_large' } };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(request.body.toString('utf8'));
  } catch {
    return { status: 400, body: { error: 'invalid_json' } };
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 400, body: { error: 'invalid_hook_payload' } };
  }
  const hookPayload = payload as Record<string, unknown>;
  const eventName = hookPayload.hook_event_name ?? hookPayload.hookEventName;
  if (typeof eventName !== 'string' || !CLAUDE_CODE_HOOK_EVENTS.has(eventName)) {
    return { status: 400, body: { error: 'unsupported_hook_event' } };
  }

  const store = request.turnStateStore;
  if (store?.mode === 'api') {
    try { store.assertCaller(request); } catch (error) {
      if (error instanceof JudgmentTurnStateError) return { status: error.status, body: { error: error.code } };
      return { status: 503, body: { error: 'judgment_turn_state_person_auth_required' } };
    }
  }
  const personHostedClaudeCode = request.personHostedClaudeCodeAllowed === true
    && request.trustedAuthKind === 'brainbase-jwt';
  let host: RemoteJudgmentHookHost;
  if (request.declaredHost === undefined || request.declaredHost === '') {
    host = 'remote';
  } else if (request.declaredHost === 'claude-code' || request.declaredHost === 'antigravity') {
    host = request.declaredHost;
  } else {
    return { status: 400, body: { error: 'judgment_hook_host_unsupported' } };
  }
  const isInteractiveHost = host === 'claude-code' || host === 'antigravity';
  if (isInteractiveHost && (request.localClaudeCodeAllowed !== true && !personHostedClaudeCode)) {
    return { status: 400, body: { error: 'judgment_hook_host_unsupported' } };
  }
  if (host === 'remote' && !SUPPORTED_HOOK_EVENTS.has(eventName)) {
    return { status: 400, body: { error: 'unsupported_hook_event' } };
  }
  // A local interactive turn may leave the project to the Host, which derives
  // it from the turn's cwd exactly as for Codex.
  const requiresProjectScope = host === 'remote' || (isInteractiveHost && personHostedClaudeCode);
  if (isInteractiveHost && personHostedClaudeCode
    && !request.trustedPrincipal?.tenantId?.trim()) {
    return { status: 403, body: { error: 'authenticated_history_principal_unavailable' } };
  }
  let projectCode = request.projectCode;
  if (isInteractiveHost && personHostedClaudeCode && request.trustedPrincipal
    && (projectCode === undefined || projectCode === '')) {
    // A person's Claude Code need not name the project. The Host decides it:
    // its own repository mapping first, then the person's only project. When
    // neither decides, nothing is recorded and the caller is told why.
    const resolution = await resolveHostedProjectCode(request, request.trustedPrincipal);
    if (resolution.kind === 'lookup_failed') {
      return { status: 503, body: { error: 'judgment_project_lookup_failed' } };
    }
    if (resolution.kind === 'unresolved') {
      return { status: 400, body: { error: 'judgment_project_unresolved' } };
    }
    projectCode = resolution.projectCode;
  }
  if ((requiresProjectScope || projectCode !== undefined)
    && (!projectCode || !PROJECT_CODE_PATTERN.test(projectCode))) {
    return { status: 400, body: { error: 'invalid_project_code' } };
  }
  if (requiresProjectScope && request.trustedPrincipal
    && (!projectCode || !request.trustedPrincipal.projectCodes.includes(projectCode))) {
    return { status: 403, body: { error: 'project_not_authorized' } };
  }
  if (request.trustedPrincipal && !request.trustedPrincipal.tenantId?.trim()) {
    return { status: 403, body: { error: 'authenticated_history_principal_unavailable' } };
  }
  const sessionId = hookPayload.session_id;
  const turnId = hookPayload.turn_id;
  if (typeof sessionId !== 'string' || !sessionId || typeof turnId !== 'string' || !turnId) {
    return { status: 400, body: { error: 'invalid_hook_identity' } };
  }
  try {
    const dispatchOptions: RemoteJudgmentHookDispatchOptions = request.trustedPrincipal
      ? {
        host,
        trustedPrincipal: request.trustedPrincipal,
        ...(request.trustedToken ? { trustedToken: request.trustedToken } : {}),
        ...(request.trustedAuthKind ? { trustedAuthKind: request.trustedAuthKind } : {}),
        ...(request.companyAuthorityResponse
          ? { companyAuthorityResponse: request.companyAuthorityResponse }
          : {}),
        ...(request.sessionWorldModelUpdater
          ? { sessionWorldModelUpdater: request.sessionWorldModelUpdater }
          : {}),
      }
      : {
        host,
        ...(request.sessionWorldModelUpdater
          ? { sessionWorldModelUpdater: request.sessionWorldModelUpdater }
          : {}),
      };
    const ref = judgmentTurnRef(sessionId, turnId);
    if (store) {
      if (projectCode && store.projectCode !== projectCode) {
        return { status: 403, body: { error: 'project_not_authorized' } };
      }
      dispatchOptions.turnStateStore = store;
      if (eventName === 'UserPromptSubmit') await writeTurnState(() => store.bindScope(ref, turnId));
    }
    const dispatchResult = await request.dispatch(hookPayload, projectCode, dispatchOptions);
    const { output } = dispatchResult;
    if (!output || typeof output !== 'object' || Array.isArray(output)) {
      return { status: 503, body: { error: 'judgment_hook_output_invalid' } };
    }
    // Observers only see modes this package defines; an untyped dispatcher's
    // unknown mode string reaches neither of them.
    if (typeof dispatchResult.reasoningGateApplied === 'boolean'
      && dispatchResult.reasoningGateMode !== undefined
      && (SUPPORTED_REASONING_GATE_MODES as readonly string[]).includes(dispatchResult.reasoningGateMode)) {
      const telemetry: SupportedRemoteJudgmentHookReasoningGateTelemetry = {
        eventName,
        sessionId,
        turnId,
        ...(projectCode ? { projectCode } : {}),
        reasoning_gate_applied: dispatchResult.reasoningGateApplied,
        reasoning_gate_mode: dispatchResult.reasoningGateMode,
      };
      const legacyMode = telemetry.reasoning_gate_mode;
      if (isReasoningGateMode(legacyMode)) {
        invokeFailOpenObserver(request.onReasoningGateTelemetry, { ...telemetry, reasoning_gate_mode: legacyMode });
      }
      invokeFailOpenObserver(request.onSupportedReasoningGateTelemetry, telemetry);
    }
    // The remote runtime's stream validator needs an audit line per tool. A
    // local Claude Code turn has no such validator; the Host decides alone.
    if (host === 'remote' && (eventName === 'PostToolUse' || eventName === 'PostToolUseFailure')
      && !isInternalJudgmentControlTool(hookPayload)
      && (typeof output.systemMessage !== 'string' || !output.systemMessage.trim())) {
      return { status: 503, body: { error: 'judgment_hook_audit_not_recorded' } };
    }
    if (eventName === 'UserPromptSubmit'
      && (typeof dispatchResult.receiptId !== 'string' || !dispatchResult.receiptId.trim()
        || typeof dispatchResult.routeResolutionSha256 !== 'string'
        || !/^[a-f0-9]{64}$/.test(dispatchResult.routeResolutionSha256))) {
      return { status: 503, body: { error: 'judgment_hook_route_receipt_missing' } };
    }
    if (store && eventName === 'UserPromptSubmit') {
      if (!dispatchResult.turnStart || dispatchResult.turnStart.resolution_id !== dispatchResult.receiptId) {
        return { status: 503, body: { error: 'judgment_turn_state_start_missing' } };
      }
      const turnStart = dispatchResult.turnStart;
      await writeTurnState(() => store.start(ref, turnStart));
    }
    if (store && eventName === 'Stop' && output.decision !== 'block') {
      if (!dispatchResult.turnFinal) return { status: 503, body: { error: 'judgment_turn_state_final_missing' } };
      const { turnStart, turnFinal } = dispatchResult;
      if (turnStart) {
        const current = await writeTurnState(() => store.read(ref));
        if (current.state === 'open' && current.episode === null) await writeTurnState(() => store.start(ref, turnStart));
      }
      await writeTurnState(() => store.finalize(ref, turnFinal));
    }
    if (store?.mode !== 'api' && eventName === 'Stop' && host !== 'remote' && personHostedClaudeCode
      && request.localClaudeCodeAllowed !== true) {
      const hostedStopHost = host;
      const report = (reason: string) => {
        try { console.warn(reason); } catch { /* Logging cannot affect the hook response. */ }
      };
      if (!request.journalTurnPublisher) report('judgment_journal_not_configured');
      else if (!request.trustedToken) report('judgment_journal_token_missing');
      else {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.resolve().then(() => request.journalTurnPublisher!({
              sessionId, turnId, projectCode: projectCode!, hostedStopHost, trustedToken: request.trustedToken!,
              trustedPrincipal: { personId: request.trustedPrincipal!.personId, tenantId: request.trustedPrincipal!.tenantId! },
            })),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(new Error()), 1500);
            }),
          ]);
        } catch { report('judgment_journal_publish_failed'); }
        finally { if (timer) clearTimeout(timer); }
      }
    }
    const hasRouteReceipt = typeof dispatchResult.receiptId === 'string'
      && dispatchResult.receiptId.trim().length > 0
      && typeof dispatchResult.routeResolutionSha256 === 'string'
      && /^[a-f0-9]{64}$/.test(dispatchResult.routeResolutionSha256);
    return {
      status: 200,
      body: {
        schema_version: '1', accepted: true,
        hook_event_name: eventName, session_id: sessionId, turn_id: turnId,
        ...((eventName === 'UserPromptSubmit' || eventName === 'Stop') && hasRouteReceipt ? {
          receipt_id: dispatchResult.receiptId,
          route_resolution_sha256: dispatchResult.routeResolutionSha256,
        } : {}),
        output,
      },
    };
  } catch (error) {
    const reason = error instanceof Error
      && /^judgment_[a-z0-9_]{1,80}$/.test(error.message)
      ? error.message
      : 'judgment_hook_unavailable';
    const errorCode = error && typeof error === 'object'
      && 'code' in error && typeof error.code === 'string'
      && /^[A-Z0-9_]{1,80}$/.test(error.code)
      ? error.code
      : undefined;
    const causeReasonCode = safeCauseReasonCode(error);
    invokeFailOpenObserver(request.onDispatchError, {
      eventName,
      reason,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      ...(errorCode ? { errorCode } : {}),
      ...(causeReasonCode && causeReasonCode !== reason ? { causeReasonCode } : {}),
    });
    const status = error instanceof JudgmentTurnStateError ? error.status
      : FORBIDDEN_SCOPE_REASON_CODES.has(reason) ? 403 : 503;
    return { status, body: { error: reason } };
  }
}
