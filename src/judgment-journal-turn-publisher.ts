import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalJson, computeRequestDigest } from './judgment-resolution-contract.js';
import {
  JUDGMENT_JOURNAL_TURN_OUTBOX_DIRNAME,
  createJudgmentJournalTurnOutbox,
  judgmentJournalTurnContentDigest,
  type JudgmentJournalTurnOutboxLimits,
  type SendOutcome,
} from './judgment-journal-turn-outbox.js';

export {
  readJudgmentJournalTurnOutboxCoverage,
  type JudgmentJournalTurnStreamCoverage,
  type JudgmentJournalTurnOutboxEntry,
  type JudgmentJournalTurnAck,
} from './judgment-journal-turn-outbox.js';

export type HostedJudgmentStopHost = 'claude-code' | 'antigravity';

export interface JudgmentJournalTurnInput {
  sessionId: string;
  turnId: string;
  projectCode: string;
  trustedToken: string;
  /** Stop dispatch host, checked against artifacts. Omitted by legacy Claude Code callers. */
  hostedStopHost?: HostedJudgmentStopHost;
  /** Identity verified by the Host JWT boundary, never client body fields. */
  trustedPrincipal: { personId: string; tenantId: string };
}

export interface JudgmentJournalTurnPublisherOptions {
  apiBaseUrl?: string;
  journalRoot: string;
  fetch?: typeof globalThis.fetch;
  /** Receives only a fixed reason code, never exception details or journal data. */
  onError?: (reason: string) => void;
  /**
   * Durable outbox directory. Defaults to `<journalRoot>/turn-publish-outbox`.
   * The outbox stores frozen request bodies and ACK evidence, never credentials.
   */
  outboxRoot?: string;
  outboxLimits?: Partial<JudgmentJournalTurnOutboxLimits>;
  now?: () => number;
}

const SAFE_CODE = /^[a-z0-9_]{1,64}$/u;
const RECORD_ID = /^[a-f0-9]{64}$/u;

/**
 * Classify the receiving API response. Only 201 `saved` or 200 `already_saved`
 * for the same resolution and content digest is an ACK.
 */
export async function classifyJudgmentJournalTurnResponse(response: Response, expected: {
  resolution_id: string; content_digest: string; now?: () => number;
}): Promise<SendOutcome> {
  const status = response.status;
  let parsed: unknown;
  try { parsed = JSON.parse(await response.text()); } catch { parsed = undefined; }
  if (status === 200 || status === 201) {
    if (!object(parsed) || typeof parsed.status !== 'string') return { kind: 'retry', result: 'ack_body_unverified' };
    const wanted = status === 201 ? 'saved' : 'already_saved';
    if (parsed.status !== wanted || parsed.resolution_id !== expected.resolution_id
      || parsed.content_digest !== expected.content_digest
      || typeof parsed.record_id !== 'string' || !RECORD_ID.test(parsed.record_id)) {
      return { kind: 'terminal', state: 'ack_mismatch', result: `ack_mismatch_${status}` };
    }
    return { kind: 'ack', ack: {
      http_status: status, status: wanted, resolution_id: expected.resolution_id,
      content_digest: expected.content_digest, record_id: parsed.record_id,
      acked_at: new Date((expected.now ?? Date.now)()).toISOString(),
    } };
  }
  const errorCode = object(parsed) && object(parsed.error) && typeof parsed.error.code === 'string'
    && SAFE_CODE.test(parsed.error.code) ? parsed.error.code : undefined;
  const result = `http_${status}${errorCode ? `:${errorCode}` : ''}`;
  if (status === 409) return { kind: 'terminal', state: 'conflict', result };
  if (status === 403) return { kind: 'terminal', state: 'scope_denied', result };
  if (status === 400) return { kind: 'terminal', state: 'invalid', result };
  // 401, 404, 408, 429, 5xx and anything else: never an ACK, retried within bounds.
  return { kind: 'retry', result };
}

function reasonFor(outcome: { state: string; result: string | null }): string | undefined {
  if (outcome.state === 'acked') return undefined;
  if (outcome.state === 'conflict') return 'judgment_journal_conflict';
  if (outcome.state === 'evicted') return 'judgment_journal_outcome_evicted';
  if (outcome.state === 'ack_mismatch' || outcome.result === 'ack_body_unverified') return 'judgment_journal_ack_unverified';
  if (outcome.result === 'network_failed') return 'judgment_journal_network_failed';
  return 'judgment_journal_http_failed';
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function journalRuntime(turnInput: unknown): Record<string, unknown> | undefined {
  if (!object(turnInput) || !object(turnInput.conversation_context)) return undefined;
  const runtime = turnInput.conversation_context.runtime;
  return object(runtime) ? runtime : undefined;
}

function receiptMatchesScope(receipt: unknown, input: JudgmentJournalTurnInput): receipt is Record<string, unknown> {
  return object(receipt) && typeof receipt.resolution_id === 'string' && !!receipt.resolution_id
    && receipt.project_code === input.projectCode
    && (receipt.turn_id === undefined || receipt.turn_id === input.turnId)
    && (!('owner_person_id' in receipt) || receipt.owner_person_id === input.trustedPrincipal.personId)
    && (!('tenant_id' in receipt) || receipt.tenant_id === input.trustedPrincipal.tenantId);
}

function validateAntigravityArtifacts(input: JudgmentJournalTurnInput, sessionRef: string,
  episode: Record<string, unknown>, final: Record<string, unknown>, turnInput: Record<string, unknown> | undefined,
  events: { event_sequence: number; event_fingerprint: string; event: Record<string, unknown> }[],
  receipt: Record<string, unknown>, resolvedSequence: number): void {
  const bootstrap = episode.initial_route_receipt;
  const context = turnInput?.conversation_context;
  const runtime = journalRuntime(turnInput);
  if (episode.schema_version !== 'brainbase-judgment-episode-v1' || episode.state !== 'open'
    || final.schema_version !== 'brainbase-judgment-episode-final-v2'
    || !receiptMatchesScope(bootstrap, input)
    || !turnInput || !object(context) || context.session_ref !== sessionRef
    || runtime?.host !== 'antigravity' || runtime.entrypoint !== 'antigravity'
    || runtime.project_binding !== input.projectCode || turnInput.project_code !== input.projectCode
    || turnInput.turn_id !== input.turnId || !object(episode.turn_input)
    || computeRequestDigest(episode.turn_input) !== computeRequestDigest(turnInput)
    || typeof turnInput.request !== 'string' || episode.request_text_digest !== hash(turnInput.request)
    || episode.initial_route_receipt_digest !== computeRequestDigest(bootstrap)
    || bootstrap.request_digest !== computeRequestDigest(turnInput)) throw new Error('invalid');

  for (const { event, event_sequence } of events) {
    // A newer successful resolve was skipped because its contract was missing.
    if (event.schema_version !== 'brainbase-judgment-tool-event-v1'
      || event.event_sequence !== event_sequence
      || (event.session_ref !== undefined && event.session_ref !== sessionRef)
      || (event.turn_id !== undefined && event.turn_id !== input.turnId)
      || typeof event.success !== 'boolean' || !Array.isArray(event.satisfies)
      || (event_sequence > resolvedSequence && event.success
        && event.satisfies.includes('judgment.resolve_turn'))) throw new Error('invalid');
  }

  const contextDigest = computeRequestDigest(context);
  const fingerprints = events.map(({ event_sequence, event_fingerprint }) => ({ event_sequence, event_fingerprint }));
  if (bootstrap.context_digest !== contextDigest || receipt.context_digest !== contextDigest
    || typeof receipt.request_digest !== 'string' || !/^[a-f0-9]{64}$/u.test(receipt.request_digest)
    || receipt.turn_id !== input.turnId || bootstrap.turn_id !== input.turnId
    || (final.resolution_id !== undefined && final.resolution_id !== receipt.resolution_id)
    || final.initial_route_receipt_digest !== computeRequestDigest(receipt)
    || final.event_set_digest !== computeRequestDigest(fingerprints)) throw new Error('invalid');
}

/**
 * Publication of the host's finished canonical journal. The frozen body is kept
 * in a durable outbox and resent with later verified requests of the same person
 * until the receiving API returns a matching ACK.
 */
export function createJudgmentJournalTurnPublisher(options: JudgmentJournalTurnPublisherOptions):
(input: JudgmentJournalTurnInput) => Promise<void> {
  const report = (reason: string) => {
    try { (options.onError ?? console.warn)(reason); } catch { /* Diagnostics must fail open too. */ }
  };
  return async (input) => {
    // The hosted Stop handler stops waiting 1.5s after it calls the publisher; no POST may start
    // after that with this request's token. The margin covers the time before this call.
    const deadline = (options.now ?? Date.now)() + 1300;
    if (!options.apiBaseUrl || !options.journalRoot) {
      report('judgment_journal_not_configured');
      return;
    }
    if (!input.trustedToken) {
      report('judgment_journal_token_missing');
      return;
    }
    let body: Record<string, unknown>;
    try {
      const sessionRef = hash(input.sessionId);
      const prefix = join(options.journalRoot, sessionRef, hash(input.turnId));
      const read = async (path: string, optional = false): Promise<Record<string, unknown> | undefined> => {
        let text: string;
        try { text = await readFile(path, 'utf8'); } catch (error) {
          if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
          throw error;
        }
        const value: unknown = JSON.parse(text);
        if (!object(value)) throw new Error('invalid');
        return value;
      };
      const episode = (await read(`${prefix}.episode.json`))!;
      // Check ownership when supplied; current hosts rely on the receiving API receipt-owner binding.
      if (!input.trustedPrincipal?.personId?.trim() || !input.trustedPrincipal.tenantId?.trim()
        || ('owner_person_id' in episode && episode.owner_person_id !== input.trustedPrincipal.personId)
        || ('tenant_id' in episode && episode.tenant_id !== input.trustedPrincipal.tenantId)) throw new Error('invalid');
      const final = (await read(`${prefix}.final.json`))!;
      if ((episode.turn_id !== undefined && episode.turn_id !== input.turnId)
        || (episode.session_ref !== undefined && episode.session_ref !== sessionRef)
        || (final.turn_id !== undefined && final.turn_id !== input.turnId)
        || (final.session_ref !== undefined && final.session_ref !== sessionRef)
        || typeof final.finalized_at !== 'string'
        || !Number.isFinite(Date.parse(final.finalized_at))) throw new Error('invalid');
      let names: string[];
      try { names = await readdir(`${prefix}.events`); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        names = []; // Hosts need not create a directory for a zero-tool turn.
      }
      const rawEvents = await Promise.all(names.filter(name => name.endsWith('.json'))
        .map(async name => (await read(join(`${prefix}.events`, name)))!));
      const sequence = (event: Record<string, unknown>): number =>
        typeof event.event_sequence === 'number' ? event.event_sequence : Number(event.sequence) - 1;
      rawEvents.sort((a, b) => sequence(a) - sequence(b));
      const events = rawEvents.map((event, index) => {
        if (sequence(event) !== index || index >= 4096
          || typeof event.event_fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(event.event_fingerprint)
          || typeof event.tool_use_id !== 'string' || !event.tool_use_id.trim()) throw new Error('invalid');
        return { event_sequence: index, event_fingerprint: event.event_fingerprint,
          tool_use_id: event.tool_use_id, event };
      });
      if (final.event_count !== events.length) throw new Error('invalid');
      // The Host finalizes against the last successful brainbase_resolve_turn TurnContract,
      // falling back to the episode's bootstrap route receipt; the history reader binds the same way.
      const resolved = [...rawEvents].reverse().find(event => event.success === true
        && Array.isArray(event.satisfies) && event.satisfies.includes('judgment.resolve_turn')
        && object(event.safe_metadata) && object(event.safe_metadata.turn_contract));
      const receipt = resolved ? (resolved.safe_metadata as Record<string, unknown>).turn_contract
        : episode.initial_route_receipt;
      if (!object(receipt) || typeof receipt.resolution_id !== 'string' || !receipt.resolution_id
        || receipt.project_code !== input.projectCode
        || (receipt.turn_id !== undefined && receipt.turn_id !== input.turnId)
        || ('owner_person_id' in receipt && receipt.owner_person_id !== input.trustedPrincipal.personId)
        || ('tenant_id' in receipt && receipt.tenant_id !== input.trustedPrincipal.tenantId)) throw new Error('invalid');
      const turnInput = await read(`${prefix}.turn-input.json`, true);
      const hostedStopHost = input.hostedStopHost;
      if (hostedStopHost !== undefined && hostedStopHost !== 'claude-code' && hostedStopHost !== 'antigravity') {
        throw new Error('invalid');
      }
      const antigravity = hostedStopHost === 'antigravity';
      if (!antigravity && [turnInput, episode.turn_input].some(value => {
        const runtime = journalRuntime(value);
        return runtime?.host === 'antigravity' || runtime?.entrypoint === 'antigravity';
      })) throw new Error('invalid');
      if (antigravity) {
        validateAntigravityArtifacts(input, sessionRef, episode, final, turnInput,
          events, receipt, resolved ? sequence(resolved) : -1);
      }
      const valueProof = await read(`${prefix}.value-proof.json`, true);
      body = {
        resolution_id: receipt.resolution_id, turn_id: input.turnId, project_code: input.projectCode,
        turn_ref: `${sessionRef}/${hash(input.turnId)}`, entrypoint: antigravity ? 'antigravity' : 'claude_code',
        receipt, episode, final, events,
        ...(turnInput ? { turn_input: turnInput } : {}),
        ...(valueProof ? { value_proof: valueProof } : {}), recorded_at: final.finalized_at,
      };
    } catch (error) {
      report((error as NodeJS.ErrnoException).code === 'ENOENT'
        ? 'judgment_journal_files_missing' : 'judgment_journal_files_invalid');
      return;
    }
    const endpoint = `${options.apiBaseUrl.replace(/\/$/, '')}/api/organization/judgment-journal/turns`;
    const token = input.trustedToken;
    const expected = { resolution_id: String(body.resolution_id), content_digest: judgmentJournalTurnContentDigest(body),
      now: options.now };
    const send = async (text: string, target: { resolution_id: string; content_digest: string }): Promise<SendOutcome> => {
      let response: Response;
      try {
        response = await (options.fetch ?? globalThis.fetch)(endpoint, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(1000),
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: text,
        });
      } catch { return { kind: 'retry', result: 'network_failed' }; }
      try {
        return await classifyJudgmentJournalTurnResponse(response, { ...target, now: options.now });
      } catch { return { kind: 'retry', result: 'network_failed' }; }
    };

    const outbox = createJudgmentJournalTurnOutbox({
      root: options.outboxRoot ?? join(options.journalRoot, JUDGMENT_JOURNAL_TURN_OUTBOX_DIRNAME),
      limits: options.outboxLimits, now: options.now,
    });
    let enqueued: Awaited<ReturnType<typeof outbox.enqueue>>;
    try {
      enqueued = await outbox.enqueue({
        source: `hosted_stop:${String(body.entrypoint)}`,
        scope: { tenant_id: input.trustedPrincipal.tenantId, person_id: input.trustedPrincipal.personId,
          project_code: input.projectCode },
        destination: endpoint, body,
      });
    } catch {
      // Without a durable record the turn cannot be retried; send once and say so.
      report('judgment_journal_outbox_unavailable');
      if ((options.now ?? Date.now)() >= deadline) return;
      const outcome = await send(canonicalJson(body), expected);
      const reason = outcome.kind === 'ack' ? undefined
        : reasonFor(outcome.kind === 'terminal' ? outcome : { state: 'pending', result: outcome.result });
      if (reason) report(reason);
      return;
    }
    if (enqueued.kind === 'dropped_capacity') report('judgment_journal_outbox_full');
    if (enqueued.kind === 'local_conflict') report('judgment_journal_outbox_local_conflict');
    try {
      const drained = await outbox.drain({
        tenantId: input.trustedPrincipal.tenantId, personId: input.trustedPrincipal.personId, destination: endpoint,
        prefer: enqueued.kind === 'queued' || enqueued.kind === 'existing'
          ? [{ streamKey: enqueued.streamKey, position: enqueued.position }] : [],
        send: (text, entry) => send(text, entry), deadline,
      });
      const current = drained.outcomes.find(outcome => outcome.streamKey === enqueued.streamKey
        && outcome.position === enqueued.position);
      const reason = current ? reasonFor(current) : undefined;
      if (reason) report(reason);
    } catch { report('judgment_journal_outbox_unavailable'); }
  };
}
