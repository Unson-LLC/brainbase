/**
 * Judgment frame check at Stop, for the Judgment Host.
 *
 * Without the `judgmentFrame` Host option PostToolUse and Stop are unchanged.
 *
 * With it, the Host keeps each frame tool call (catalog, read, record) of an
 * open turn beside the turn's events, digest-only and outside the event set
 * the final receipt binds. At Stop, when the port's `required` says the turn
 * needs a frame, the turn must hold a complete one (`hasCompleteJudgmentFrame`).
 * An incomplete turn is sent back once; if it is still incomplete, the Stop
 * hook fails with `judgment_frame_incomplete` and no final receipt is written.
 *
 * The journal (paths, lock, episode verification, immutable writes) stays with
 * the Host, which hands this module the few operations it needs.
 */
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

import {
  hasCompleteJudgmentFrame,
  isJudgmentFrameCatalogDigestList,
  judgmentFrameToolEvidence,
  judgmentFrameToolKind,
  type JudgmentFrameToolEventKind,
} from './judgment-frame-evidence.js';
import type { JudgmentReceipt } from './judgment-host.js';

export { judgmentFrameToolKind };
import { journalPath } from './judgment-journal-scope.js';
import { canonicalJson } from './judgment-resolution-contract.js';

/** One frame tool call of a turn, as the Host keeps it: references and digests only. */
export interface JudgmentFrameEvidenceEvent {
  schema_version: 'brainbase-judgment-frame-evidence-event-v1';
  session_ref: string;
  turn_id: string;
  sequence: number;
  recorded_at: string;
  tool_use_id: string;
  tool_name: string;
  event_kind: JudgmentFrameToolEventKind;
  success: boolean;
  safe_metadata: Record<string, unknown>;
  event_fingerprint: string;
}

export interface JudgmentFrameStopContext {
  readonly session_ref: string;
  readonly turn_id: string;
  readonly request: string;
  readonly project_code: string | null;
  /** The turn's adoption receipt, as frozen at UserPromptSubmit. */
  readonly receipt: JudgmentReceipt;
  /** The frame tool calls of this turn, in order. */
  readonly frame_events: readonly JudgmentFrameEvidenceEvent[];
  readonly stop_hook_active: boolean;
}

/**
 * `required` decides whether a turn needs a frame. `sessionCatalogDigests`
 * names the catalog digests this conversation has already been shown, so a
 * turn that did not read the catalog again can still be complete. An adapter
 * that keeps turns on a server passes the server's digests of the same
 * organization, person and conversation. Without it the Host collects them
 * from the other turns of this session in its journal. A list that is not
 * `sha256:` digests fails the Stop hook.
 */
export interface JudgmentFramePort {
  required(context: JudgmentFrameStopContext): boolean | Promise<boolean>;
  sessionCatalogDigests?(context: JudgmentFrameStopContext): readonly string[] | Promise<readonly string[]>;
}

/** The Host's journal operations for one open turn. */
export interface JudgmentFrameTurnJournal {
  readonly session_ref: string;
  readonly turn_id: string;
  /** The session directory; each turn keeps its frame calls in `<turn>.frame-evidence`. */
  readonly directory: string;
  readonly events: string;
  readonly repair: string;
  lock<T>(run: () => Promise<T>): Promise<T>;
  /** True once the turn has a final receipt. */
  finalized(): boolean;
  /** The verified open episode; throws `orphanCode` when the turn has none. */
  episode(orphanCode: string): { request: { request: string; project_code?: string }; receipt: JudgmentReceipt };
  readJson(path: string): Record<string, unknown>;
  writeImmutable(path: string, value: Record<string, unknown>): void;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export const JUDGMENT_FRAME_REPAIR_REASON = 'このターンは判断の枠組み（哲学・目的・世界モデル）の記録が必要ですが、そろっていません。'
  + 'mcp__brainbase__brainbase_judgment_frame_catalogで一覧を読み（同じ会話で読んだ一覧が文脈に残っていれば、そのcatalog_digestを使う）、'
  + '選んだ参照の本文をmcp__brainbase__brainbase_judgment_frame_readで同じcatalog_digestとselectionsを渡して読み、'
  + 'その後にmcp__brainbase__brainbase_judgment_frame_recordで採用案が各参照をどう使ったかを記録してから、回答を終えてください。';

function readFrameEvents(journal: JudgmentFrameTurnJournal): JudgmentFrameEvidenceEvent[] {
  let names: string[];
  try {
    names = readdirSync(journalPath(journal.events)).filter((name) => name.endsWith('.json')).sort();
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  return names.map((name, index) => {
    const value = journal.readJson(join(journal.events, name));
    if (value.schema_version !== 'brainbase-judgment-frame-evidence-event-v1'
      || value.session_ref !== journal.session_ref || value.turn_id !== journal.turn_id
      || value.sequence !== index + 1
      || typeof value.tool_use_id !== 'string' || typeof value.tool_name !== 'string'
      || judgmentFrameToolKind(value.tool_name) !== value.event_kind
      || typeof value.success !== 'boolean'
      || !value.safe_metadata || typeof value.safe_metadata !== 'object' || Array.isArray(value.safe_metadata)
      || typeof value.recorded_at !== 'string' || typeof value.event_fingerprint !== 'string') {
      throw new Error(`judgment_frame_event_invalid:${name}`);
    }
    return value as unknown as JudgmentFrameEvidenceEvent;
  });
}

/**
 * Catalog digests the other turns of this session read successfully. Every
 * path goes through the journal scope checks; a malformed record fails loudly.
 */
function journalSessionCatalogDigests(journal: JudgmentFrameTurnJournal): string[] {
  const digests = new Set<string>();
  const current = basename(journal.events);
  const turns = readdirSync(journalPath(journal.directory))
    .filter((name) => name.endsWith('.frame-evidence') && name !== current).sort();
  for (const turn of turns) {
    const directory = join(journal.directory, turn);
    for (const name of readdirSync(journalPath(directory)).filter((entry) => entry.endsWith('.json')).sort()) {
      const event = journal.readJson(join(directory, name));
      if (event.schema_version !== 'brainbase-judgment-frame-evidence-event-v1' || event.session_ref !== journal.session_ref) {
        throw new Error(`judgment_frame_event_invalid:${name}`);
      }
      const digest = (event.safe_metadata as { judgment_frame_catalog?: { catalog_digest?: unknown } } | undefined)
        ?.judgment_frame_catalog?.catalog_digest;
      if (event.success === true && event.event_kind === 'frame_catalog' && isJudgmentFrameCatalogDigestList([digest])) {
        digests.add(digest as string);
      }
    }
  }
  return [...digests].sort();
}

/**
 * Keeps one frame tool call beside the turn's events. A replay with the same
 * tool_use_id is idempotent; a different call with the same tool_use_id fails
 * with `judgment_frame_event_conflict`.
 */
export async function recordJudgmentFrameToolUse(
  journal: JudgmentFrameTurnJournal,
  call: { toolUseId: unknown; toolName: unknown; input: unknown; response: unknown; failed: boolean },
): Promise<void> {
  const toolUseId = typeof call.toolUseId === 'string' ? call.toolUseId.trim() : '';
  const toolName = typeof call.toolName === 'string' ? call.toolName.trim() : '';
  if (!toolUseId || !toolName) throw new TypeError('PostToolUse requires tool_use_id and tool_name');
  const { input, response, failed } = call;
  const toolResponse = failed ? null : response;
  const evidence = judgmentFrameToolEvidence({ toolName, input, response: toolResponse, failed });
  if (!evidence) return;
  await journal.lock(async () => {
    journal.episode('judgment_orphan_post_tool_use');
    if (journal.finalized()) throw new Error('judgment_episode_already_finalized');
    const fingerprint = sha256(canonicalJson({
      tool_use_id: toolUseId, tool_name: toolName, failed, tool_input: input, tool_response: toolResponse,
    }));
    const events = readFrameEvents(journal);
    const replay = events.find((event) => event.tool_use_id === toolUseId);
    if (replay) {
      if (replay.event_fingerprint !== fingerprint) throw new Error('judgment_frame_event_conflict');
      return;
    }
    const event: JudgmentFrameEvidenceEvent = {
      schema_version: 'brainbase-judgment-frame-evidence-event-v1',
      session_ref: journal.session_ref,
      turn_id: journal.turn_id,
      sequence: events.length + 1,
      recorded_at: new Date().toISOString(),
      tool_use_id: toolUseId,
      tool_name: toolName,
      ...evidence,
      event_fingerprint: fingerprint,
    };
    journal.writeImmutable(
      join(journal.events, `${String(event.sequence).padStart(8, '0')}-${sha256(toolUseId)}.json`),
      event as unknown as Record<string, unknown>,
    );
  });
}

/** A block when the turn needs a frame and does not hold a complete one; null otherwise. */
export async function evaluateJudgmentFrameStop(
  journal: JudgmentFrameTurnJournal,
  port: JudgmentFramePort,
  stopHookActive: boolean,
): Promise<{ decision: 'block'; block_kind: 'judgment_frame'; reason: string } | null> {
  const snapshot = await journal.lock(async () => journal.finalized()
    ? null
    : { episode: journal.episode('judgment_orphan_stop'), events: readFrameEvents(journal) });
  if (!snapshot) return null;
  const { episode, events } = snapshot;
  const context: JudgmentFrameStopContext = Object.freeze({
    session_ref: journal.session_ref,
    turn_id: journal.turn_id,
    request: episode.request.request,
    project_code: episode.request.project_code ?? episode.receipt.project_code ?? null,
    receipt: structuredClone(episode.receipt),
    frame_events: Object.freeze(events.map((event) => structuredClone(event))),
    stop_hook_active: stopHookActive,
  });
  const required = await port.required(context);
  if (typeof required !== 'boolean') throw new Error('judgment_frame_required_invalid');
  if (!required) return null;
  const sessionCatalogDigests = port.sessionCatalogDigests
    ? await port.sessionCatalogDigests(context)
    : journalSessionCatalogDigests(journal);
  if (!isJudgmentFrameCatalogDigestList(sessionCatalogDigests)) {
    throw new Error('judgment_frame_session_catalog_digests_invalid');
  }
  if (hasCompleteJudgmentFrame(events, { sessionCatalogDigests })) return null;
  return journal.lock(async () => {
    if (journal.finalized()) return null;
    // The marker, not stop_hook_active, bounds the send-back: a turn another
    // check sent back still gets its one frame send-back.
    try {
      journal.readJson(journal.repair);
      throw new Error('judgment_frame_incomplete');
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    journal.writeImmutable(journal.repair, {
      schema_version: 'brainbase-judgment-frame-repair-v1',
      session_ref: journal.session_ref,
      turn_id: journal.turn_id,
      requested_at: new Date().toISOString(),
    });
    return { decision: 'block', block_kind: 'judgment_frame', reason: JUDGMENT_FRAME_REPAIR_REASON };
  });
}
