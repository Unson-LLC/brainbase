import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { computeRequestDigest } from './judgment-resolution-contract.js';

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

/** HTTP-only, best-effort publication of the host's finished canonical journal. */
export function createJudgmentJournalTurnPublisher(options: JudgmentJournalTurnPublisherOptions):
(input: JudgmentJournalTurnInput) => Promise<void> {
  const report = (reason: string) => {
    try { (options.onError ?? console.warn)(reason); } catch { /* Diagnostics must fail open too. */ }
  };
  return async (input) => {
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
    try {
      const response = await (options.fetch ?? globalThis.fetch)(
        `${options.apiBaseUrl.replace(/\/$/, '')}/api/organization/judgment-journal/turns`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(1000),
          headers: { Authorization: `Bearer ${input.trustedToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
      if (response.status !== 200 && response.status !== 201) {
        report(response.status === 409 ? 'judgment_journal_conflict' : 'judgment_journal_http_failed');
      }
    } catch { report('judgment_journal_network_failed'); }
  };
}
