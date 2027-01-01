import { journalPath, readJournalTextSync } from './judgment-journal-scope.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { canonicalJson } from './judgment-resolution-contract.js';

/**
 * The Host saves each turn's turn_input in its journal so a delegated
 * `brainbase_resolve_turn` call carries only a "<sessionRef>/<turnRef>"
 * pointer: the turn content never passes through the model or a tool argument.
 */
export const JUDGMENT_TURN_INPUT_SUFFIX = '.turn-input.json';
export const JUDGMENT_TURN_REF_PATTERN = /^[a-f0-9]{64}\/[a-f0-9]{64}$/u;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Same default as the public Judgment Host: BRAINBASE_JUDGMENT_JOURNAL_DIR, else the personal OS journal. */
export function resolveJudgmentJournalRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env.BRAINBASE_JUDGMENT_JOURNAL_DIR) return resolve(env.BRAINBASE_JUDGMENT_JOURNAL_DIR);
  const personalOs = resolve(env.BRAINBASE_PERSONAL_OS_DIR ?? join(homedir(), '.brainbase', 'personal-os'));
  return join(personalOs, 'judgment-journal');
}

/** "<sha256(session_id)>/<sha256(turn_id)>" */
export function judgmentTurnRef(sessionId: string, turnId: string): string {
  return `${sha256(sessionId)}/${sha256(turnId)}`;
}

export function judgmentTurnInputPath(journalRoot: string, turnRef: string): string {
  if (!JUDGMENT_TURN_REF_PATTERN.test(turnRef)) throw new Error('judgment_turn_ref_invalid');
  const [sessionRef, turnHash] = turnRef.split('/');
  return join(resolve(journalRoot), sessionRef, `${turnHash}${JUDGMENT_TURN_INPUT_SUFFIX}`);
}

function writeImmutable(path: string, text: string): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temp = join(directory, `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
  let descriptor: number | null = null;
  try {
    descriptor = openSync(temp, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
    writeFileSync(descriptor, text);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = null;
    linkSync(journalPath(temp), journalPath(path));
  } finally {
    if (descriptor !== null) {
      try { closeSync(descriptor); } catch { /* keep the primary error */ }
    }
    try { unlinkSync(join(journalPath(directory), basename(temp))); } catch { /* the linked target is authoritative */ }
  }
}

/**
 * Save the turn_input once. Saving the same content again is a no-op, so a
 * Stop or replay can restore a missing file; different content for the same
 * turn fails with judgment_turn_input_conflict. Returns the turn_ref.
 */
export function persistJudgmentTurnInput(input: {
  journalRoot: string;
  turnRef: string;
  turnInput: Record<string, unknown>;
}): string {
  if (!isRecord(input.turnInput)) throw new Error('judgment_turn_input_invalid');
  const path = judgmentTurnInputPath(input.journalRoot, input.turnRef);
  const text = `${JSON.stringify(input.turnInput)}\n`;
  try {
    writeImmutable(journalPath(path), text);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    let existing: unknown;
    try {
      existing = JSON.parse(readJournalTextSync(path));
    } catch {
      throw new Error('judgment_turn_input_conflict');
    }
    if (canonicalJson(existing) !== canonicalJson(input.turnInput)) throw new Error('judgment_turn_input_conflict');
  }
  return input.turnRef;
}

function inside(path: string, root: string): boolean {
  const delta = relative(root, path);
  return delta === '' || (!delta.startsWith(`..${sep}`) && delta !== '..' && !isAbsolute(delta));
}

function readContained(journalRoot: string, requested: string): Record<string, unknown> {
  const root = resolve(journalRoot);
  let canonicalRoot = root;
  try { canonicalRoot = realpathSync(root); } catch { /* keep the configured root */ }
  let canonical: string;
  try {
    canonical = realpathSync(requested);
  } catch {
    throw new Error('judgment_turn_input_missing');
  }
  // A symlink must not lead the reader outside the journal or to another file kind.
  if (!inside(canonical, canonicalRoot) || !canonical.endsWith(JUDGMENT_TURN_INPUT_SUFFIX)) {
    throw new Error('judgment_turn_input_outside_journal');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(canonical, 'utf8'));
  } catch {
    throw new Error('judgment_turn_input_invalid');
  }
  if (!isRecord(parsed)) throw new Error('judgment_turn_input_invalid');
  return parsed;
}

/** Read a Host-saved turn_input by its "<sessionRef>/<turnRef>" pointer. */
export function readJudgmentTurnInput(journalRoot: string, turnRef: string): Record<string, unknown> {
  return readContained(journalRoot, judgmentTurnInputPath(journalRoot, turnRef));
}

/** Legacy callers pass the saved file path; it must still be a *.turn-input.json inside the journal. */
export function readJudgmentTurnInputFile(journalRoot: string, path: string): Record<string, unknown> {
  return readContained(journalRoot, resolve(path));
}

/** The readTurnInput / readLegacyTurnInput ports of brainbase_resolve_turn for a local journal. */
export function createJudgmentTurnInputReaders(journalRoot: string): {
  readTurnInput: (turnRef: string) => Promise<Record<string, unknown>>;
  readLegacyTurnInput: (path: string) => Promise<Record<string, unknown>>;
} {
  return {
    readTurnInput: async (turnRef) => readJudgmentTurnInput(journalRoot, turnRef),
    readLegacyTurnInput: async (path) => readJudgmentTurnInputFile(journalRoot, path),
  };
}
