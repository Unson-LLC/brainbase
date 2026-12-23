import { AsyncLocalStorage } from 'node:async_hooks';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { join, parse, resolve, sep } from 'node:path';

/** Supplied by the trusted caller after authorization. Never derive this from a hook payload. */
export interface JudgmentJournalScope {
  readonly baseDir: string;
  readonly scopeId: string;
}

const current = new AsyncLocalStorage<string>();

function denied(): never {
  throw new TypeError('judgment_journal_scope_invalid');
}

/** A dedicated, pre-provisioned tree. Its ancestors must be controlled by the caller. */
function requireRoot(root: string): void {
  let path = parse(root).root;
  for (const part of root.slice(path.length).split(sep)) {
    path = join(path, part);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) denied();
  }
}

export function resolveScopedJudgmentJournalRoot(scope: JudgmentJournalScope): string {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) denied();
  const { baseDir, scopeId } = scope;
  if (typeof baseDir !== 'string' || baseDir.includes('\0') || baseDir !== resolve(baseDir)
    || baseDir === parse(baseDir).root || typeof scopeId !== 'string' || !/^[a-f0-9]{64}$/u.test(scopeId)) denied();
  const root = join(baseDir, scopeId);
  requireRoot(root);
  return root;
}

export function scopedRoot(): string | undefined {
  return current.getStore();
}

/** Bind the verified root across awaits without changing the process environment. */
export function withJournalScope<T>(options: { journalScope?: JudgmentJournalScope }, run: () => T): T {
  if (!('journalScope' in options)) return run();
  const root = resolveScopedJudgmentJournalRoot(options.journalScope!);
  if (scopedRoot() && scopedRoot() !== root) denied();
  return current.run(root, run);
}

/** Check each component before descending. A missing suffix may be created by the Host. */
export function journalPath(path: string): string {
  const root = scopedRoot();
  if (!root) return path;
  if (path !== resolve(path) || (path !== root && !path.startsWith(root + sep))) denied();
  requireRoot(root);
  let cursor = root;
  for (const part of path.slice(root.length + 1).split(sep)) {
    cursor = join(cursor, part);
    const stat = lstatSync(cursor, { throwIfNoEntry: false });
    if (!stat) break;
    if (!stat.isDirectory() && !(cursor === path && stat.isFile() && stat.nlink === 1)) denied();
  }
  return path;
}

export function readJournalTextSync(path: string): string {
  if (!scopedRoot()) return readFileSync(path, 'utf8');
  const fd = openSync(journalPath(path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) denied();
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

export async function readJournalText(path: string): Promise<string> {
  if (!scopedRoot()) return readFile(path, 'utf8');
  const file = await open(journalPath(path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1) denied();
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}
