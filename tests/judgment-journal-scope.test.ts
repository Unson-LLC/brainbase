import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  processJudgmentHook, readJudgmentFinalArtifact, resolveScopedJudgmentJournalRoot, runJudgmentHost,
  type JudgmentJournalScope, type JudgmentFinalReceipt
} from '../src/judgment-host.js';
import { createLocalJudgmentHistorySource } from '../src/judgment-history.js';

// Trace the implementation's real fs calls, including failed opens and descriptor reads.
const trace = vi.hoisted(() => ({ opens: [] as string[], reads: [] as string[], paths: new Map<number, string>() }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    openSync(...args: Parameters<typeof fs.openSync>) {
      trace.opens.push(String(args[0]));
      const fd = fs.openSync(...args);
      trace.paths.set(fd, String(args[0]));
      return fd;
    },
    readFileSync(path: string | number, encoding: BufferEncoding) {
      trace.reads.push(typeof path === 'number' ? trace.paths.get(path)! : path);
      return fs.readFileSync(path, encoding);
    }
  };
});
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return {
    ...fs,
    async open(...args: Parameters<typeof fs.open>) {
      trace.opens.push(String(args[0]));
      const file = await fs.open(...args);
      const read = file.readFile.bind(file);
      vi.spyOn(file, 'readFile').mockImplementation((options) => {
        trace.reads.push(String(args[0]));
        return read(options);
      });
      return file;
    },
    readFile(path: string, encoding: BufferEncoding) {
      trace.reads.push(path);
      return fs.readFile(path, encoding);
    }
  };
});

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
let baseDir: string;
const scope = (id = 'a') => ({ baseDir, scopeId: id.repeat(64) });
const root = (id = 'a') => join(baseDir, scope(id).scopeId);
const env = () => ({ BRAINBASE_JUDGMENT_JOURNAL_DIR: root('b'), BRAINBASE_PERSONAL_OS_DIR: root('b') });
const payload = (i = 0) => ({ cwd: baseDir, session_id: 'same', turn_id: String(i), prompt: 'local ' + i });
function reset() {
  trace.opens.length = trace.reads.length = 0;
  trace.paths.clear();
}
beforeEach(() => {
  baseDir = realpathSync(mkdtempSync(join(tmpdir(), 'journal-scope-')));
  mkdirSync(root());
  mkdirSync(root('b'));
  reset();
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(baseDir, { recursive: true, force: true });
});

it('replays and lists 10/10 matching turns with zero foreign opens or reads, even with colliding identities', async () => {
  const options = { env: env(), journalScope: scope() };
  const turns = Array.from({ length: 10 }, (_, i) => payload(i));
  for (const input of turns) {
    await runJudgmentHost({ ...input, prompt: 'foreign' }, { ...options, journalScope: scope('b') });
  }
  reset();
  for (const input of turns) {
    const started = await runJudgmentHost(input, options);
    const replay = await processJudgmentHook(input, options);
    expect(replay).toMatchObject({ receipt: started.receipt });
  }
  expect([...trace.opens, ...trace.reads].filter(path => !path.startsWith(root() + sep))).toEqual([]);
  reset();
  const source = createLocalJudgmentHistorySource({ journalScope: scope() });
  const snapshot = await source.read();
  expect(snapshot.records).toHaveLength(10);
  for (const input of turns) {
    const path = join(root(), hash('same'), hash(input.turn_id) + '.episode.json');
    expect(trace.opens).toContain(path);
    expect(trace.reads).toContain(path);
  }
  expect([...trace.opens, ...trace.reads].filter(path => !path.startsWith(root() + sep))).toEqual([]);
});

it('binds Stop and final artifact reads to the same scope', async () => {
  const options = { env: env(), journalScope: scope() };
  const start = await runJudgmentHost(payload(), options);
  const audit = start.hookSpecificOutput?.additionalContext.split('\n').find(line => line.startsWith('🧠'));
  const final = await processJudgmentHook({
    ...payload(), hook_event_name: 'Stop', last_assistant_message: audit + '\n📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓\nDone.'
  }, options) as JudgmentFinalReceipt;
  expect(await readJudgmentFinalArtifact(final, options)).toEqual(final);
  expect(trace.reads.some(path => path.endsWith('.final.json'))).toBe(true);
  const alternate = vi.fn();
  await expect(readJudgmentFinalArtifact(final, { ...options, finalArtifactReader: alternate })).rejects.toThrow('scope_invalid');
  expect(alternate).not.toHaveBeenCalled();
  expect([...trace.opens, ...trace.reads].every(path => path.startsWith(root() + sep))).toBe(true);
});

it('rejects missing, unknown, noncanonical and escaping scopes before any body I/O', async () => {
  for (const value of [undefined, null, {}, scope('c'), scope('A'), { ...scope(), baseDir: '.' },
    { ...scope(), baseDir: baseDir + '/..' }, { ...scope(), scopeId: '../' + scope('b').scopeId },
    { ...scope(), scopeId: 'a'.repeat(63) }, { ...scope(), scopeId: 'a'.repeat(65) }]) {
    const journalScope = value as JudgmentJournalScope;
    await expect(processJudgmentHook(payload(), { env: env(), journalScope })).rejects.toThrow('scope_invalid');
    expect(() => createLocalJudgmentHistorySource({ journalScope })).toThrow('scope_invalid');
  }
  expect(trace.opens).toEqual([]);
  expect(trace.reads).toEqual([]);
});

it.each(['root', 'session', 'file', 'hardlink'])('rejects a foreign %s alias before opening the body', async kind => {
  const session = hash('same');
  const name = hash('0') + '.episode.json';
  mkdirSync(join(root('b'), session));
  const foreign = join(root('b'), session, name);
  writeFileSync(foreign, 'foreign');
  if (kind === 'root') {
    rmSync(root(), { recursive: true });
    symlinkSync(root('b'), root());
  } else if (kind === 'session') {
    symlinkSync(join(root('b'), session), join(root(), session));
  } else {
    mkdirSync(join(root(), session));
    (kind === 'file' ? symlinkSync : linkSync)(foreign, join(root(), session, name));
  }
  reset();
  await expect(runJudgmentHost(payload(), { env: env(), journalScope: scope() })).rejects.toThrow();
  if (kind !== 'root') expect((await createLocalJudgmentHistorySource({ journalScope: scope() }).read()).records).toEqual([]);
  expect(trace.opens.filter(path => !path.endsWith('.lock'))).toEqual([]);
  expect(trace.reads).toEqual([]);
});

it('keeps concurrent scopes separate and preserves unscoped env behavior', async () => {
  expect(resolveScopedJudgmentJournalRoot(scope())).toBe(root());
  const [a, b] = await Promise.all(['a', 'b'].map(id =>
    runJudgmentHost({ ...payload(), prompt: id }, { env: env(), journalScope: scope(id) })));
  expect(a.receipt).not.toEqual(b.receipt);
  reset();
  const off = await runJudgmentHost({ ...payload(), prompt: 'b' }, { env: env() });
  expect(off.receipt).toEqual(b.receipt);
  expect(trace.reads.some(path => path.startsWith(root('b') + sep))).toBe(true);
});

it('rechecks the selected directory on every read, even after a cached result', async () => {
  const journalScope = scope();
  await runJudgmentHost(payload(), { env: env(), journalScope });
  const source = createLocalJudgmentHistorySource({ journalScope });
  expect((await source.read()).records).toHaveLength(1);
  rmSync(root(), { recursive: true });
  symlinkSync(root('b'), root());
  reset();
  await expect(source.read()).rejects.toThrow('scope_invalid');
  expect(trace.opens).toEqual([]);
  expect(trace.reads).toEqual([]);
});

it('rejects a conflicting history root, shared cache and aliased ancestor', () => {
  const journalScope = scope();
  const mixed = { journalScope, root: root('b') };
  expect(() => createLocalJudgmentHistorySource(mixed)).toThrow('scope_invalid');
  const cached = { journalScope, cache: undefined };
  expect(() => createLocalJudgmentHistorySource(cached)).toThrow('scope_invalid');
  const alias = join(baseDir, 'alias');
  symlinkSync(baseDir, alias);
  expect(() => resolveScopedJudgmentJournalRoot({ ...journalScope, baseDir: alias })).toThrow('scope_invalid');
  expect(trace.opens).toEqual([]);
  expect(trace.reads).toEqual([]);
});
