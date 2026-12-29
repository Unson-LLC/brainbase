// Transcript root authorization and conversation structure validation for the
// Antigravity judgment hook.
//
// Resolves both legacy Antigravity brain directories and per-session Orca
// `agy-sessions/<32-hex>/brain/<conversationId>/.system_generated/{logs,steps}`
// paths in O(1) without directory scanning, while preserving strict no-symlink
// and narrowest-root pinning invariants.

import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';

export const ALLOWED_TRANSCRIPT_FILENAMES = new Set(['transcript.jsonl', 'transcript_full.jsonl']);
export const SESSION_HASH_SEGMENT_PATTERN = /^[0-9a-f]{32}$/u;

export function isStrictDescendantPath(canonicalRoot: string, candidatePath: string): boolean {
  if (!isAbsolute(canonicalRoot) || !isAbsolute(candidatePath)) return false;
  const prefix = canonicalRoot === sep ? sep : `${canonicalRoot}${sep}`;
  if (!candidatePath.startsWith(prefix)) return false;
  const rel = relative(canonicalRoot, candidatePath);
  if (!rel || rel === '.' || rel === '..' || isAbsolute(rel)) return false;
  const segments = rel.split(sep);
  return !segments.includes('..') && !segments.includes('.');
}

function hasTraversalSegment(rawPath: string): boolean {
  const parts = rawPath.split(/[/\\]/u);
  return parts.includes('.') || parts.includes('..');
}

function stripTrailingSlashes(rawPath: string): string {
  const stripped = rawPath.replace(/\/+$/u, '');
  return stripped.length > 0 ? stripped : rawPath;
}

function resolveOrcaAgySessionsRoot(env: NodeJS.ProcessEnv): string | null {
  const explicitUserData = (env.ORCA_USER_DATA_PATH ?? '').trim() || (env.ORCA_USER_DATA ?? '').trim();
  if (explicitUserData.length > 0) {
    if (!isAbsolute(explicitUserData) || explicitUserData.includes('\0') || hasTraversalSegment(explicitUserData)) {
      return null;
    }
    return join(stripTrailingSlashes(explicitUserData), 'agy-sessions');
  }
  const home = env.HOME || homedir();
  return join(home, '.config', 'orca', 'agy-sessions');
}

function resolvePinnedAgySessionDir(
  rawAppDataDir: string,
  trustedAgySessionsRoot: string | null,
): string | null {
  if (!trustedAgySessionsRoot || !rawAppDataDir) return null;
  if (!isAbsolute(rawAppDataDir) || rawAppDataDir.includes('\0') || hasTraversalSegment(rawAppDataDir)) {
    return null;
  }
  // Strip trailing slashes before lstatSync so POSIX does not dereference a symlinked leaf dir.
  const normalizedAppDataDir = stripTrailingSlashes(rawAppDataDir);
  const normalizedTrustedRoot = stripTrailingSlashes(trustedAgySessionsRoot);
  if (normalizedAppDataDir === '/' || normalizedTrustedRoot === '/') {
    return null;
  }
  const declaredBase = basename(normalizedAppDataDir);
  if (!SESSION_HASH_SEGMENT_PATTERN.test(declaredBase)) {
    return null;
  }
  try {
    const trustedStat = lstatSync(normalizedTrustedRoot);
    if (trustedStat.isSymbolicLink() || !trustedStat.isDirectory()) {
      return null;
    }
    const canonicalParent = realpathSync(normalizedTrustedRoot);
    if (!canonicalParent || canonicalParent === '/' || canonicalParent === sep) {
      return null;
    }

    const rawParent = dirname(normalizedAppDataDir);
    const rawParentStat = lstatSync(rawParent);
    if (rawParentStat.isSymbolicLink() || !rawParentStat.isDirectory()) {
      return null;
    }
    if (realpathSync(rawParent) !== canonicalParent) {
      return null;
    }

    const appStat = lstatSync(normalizedAppDataDir);
    if (appStat.isSymbolicLink() || !appStat.isDirectory()) {
      return null;
    }
    const canonicalApp = realpathSync(normalizedAppDataDir);
    if (
      dirname(canonicalApp) !== canonicalParent
      || basename(canonicalApp) !== declaredBase
      || !SESSION_HASH_SEGMENT_PATTERN.test(basename(canonicalApp))
      || canonicalApp !== join(canonicalParent, declaredBase)
    ) {
      return null;
    }
    return canonicalApp;
  } catch {
    return null;
  }
}

export function defaultAntigravityTranscriptRoots(env: NodeJS.ProcessEnv): string[] {
  const configured = (env.BRAINBASE_ANTIGRAVITY_TRANSCRIPT_ROOTS ?? '')
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (configured.length > 0) return configured;

  const home = env.HOME || homedir();
  const legacyRoots = [
    join(home, '.gemini', 'antigravity-cli', 'brain'),
    join(home, '.gemini', 'antigravity', 'brain'),
  ];
  const trustedAgySessionsRoot = resolveOrcaAgySessionsRoot(env);

  const rawAppDataDir = (env.ANTIGRAVITY_APP_DATA_DIR ?? '').trim();
  if (rawAppDataDir.length > 0) {
    const pinnedSessionDir = resolvePinnedAgySessionDir(rawAppDataDir, trustedAgySessionsRoot);
    if (pinnedSessionDir !== null) {
      return [pinnedSessionDir];
    }
    // Fail closed for agy-sessions when ANTIGRAVITY_APP_DATA_DIR is set but untrusted:
    // never trust rawAppDataDir and never widen to sibling sessions under agy-sessions.
    return legacyRoots;
  }

  return [
    ...(trustedAgySessionsRoot ? [trustedAgySessionsRoot] : []),
    ...legacyRoots,
  ];
}

export function matchesConversationTranscriptStructure(
  canonicalRoot: string,
  canonicalFile: string,
  conversationId: string,
): boolean {
  if (!isStrictDescendantPath(canonicalRoot, canonicalFile)) {
    return false;
  }
  const rel = relative(canonicalRoot, canonicalFile);
  const segments = rel.split(sep);
  if (segments.length === 4
    && segments[0] === conversationId
    && segments[1] === '.system_generated'
    && segments[2] === 'logs'
    && ALLOWED_TRANSCRIPT_FILENAMES.has(segments[3])) {
    return true;
  }
  if (segments.length === 5
    && segments[0] === 'brain'
    && segments[1] === conversationId
    && segments[2] === '.system_generated'
    && segments[3] === 'logs'
    && ALLOWED_TRANSCRIPT_FILENAMES.has(segments[4])) {
    return true;
  }
  if (segments.length === 6
    && SESSION_HASH_SEGMENT_PATTERN.test(segments[0])
    && segments[1] === 'brain'
    && segments[2] === conversationId
    && segments[3] === '.system_generated'
    && segments[4] === 'logs'
    && ALLOWED_TRANSCRIPT_FILENAMES.has(segments[5])) {
    return true;
  }
  if (segments.length === 2
    && segments[0] === conversationId
    && ALLOWED_TRANSCRIPT_FILENAMES.has(segments[1])) {
    return true;
  }
  if (segments.length === 1 && segments[0] === `${conversationId}.jsonl`) {
    return true;
  }
  return false;
}

export function systemGeneratedPrefixSegmentsForTranscript(
  segments: readonly string[],
  conversationId: string,
): string[] | null {
  if (segments.length === 4
    && segments[0] === conversationId
    && segments[1] === '.system_generated'
    && segments[2] === 'logs') {
    return [conversationId, '.system_generated'];
  }
  if (segments.length === 5
    && segments[0] === 'brain'
    && segments[1] === conversationId
    && segments[2] === '.system_generated'
    && segments[3] === 'logs') {
    return ['brain', conversationId, '.system_generated'];
  }
  if (segments.length === 6
    && SESSION_HASH_SEGMENT_PATTERN.test(segments[0])
    && segments[1] === 'brain'
    && segments[2] === conversationId
    && segments[3] === '.system_generated'
    && segments[4] === 'logs') {
    return [segments[0], 'brain', conversationId, '.system_generated'];
  }
  return null;
}
