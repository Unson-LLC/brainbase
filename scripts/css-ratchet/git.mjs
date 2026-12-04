import { execFileSync } from 'node:child_process';

const oid = /^[0-9a-f]{40}$/;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function readDiff(repo, base, head) {
  const git = (...args) => decoder.decode(execFileSync('git', [
    '--no-replace-objects', '-C', repo, ...args,
  ], { maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
  if (!oid.test(base) || !oid.test(head)) throw new Error('base and head must be full commit SHAs');
  if (git('rev-parse', '--show-prefix').trim()) throw new Error('--repo must point at the Git worktree root');
  if (git('rev-parse', '--is-shallow-repository').trim() !== 'false') {
    throw new Error('Git history is shallow. Fetch full history before checking the diff.');
  }
  for (const ref of [base, head]) {
    if (git('cat-file', '-t', ref).trim() !== 'commit') throw new Error(`Not a commit: ${ref}`);
  }
  const mergeBase = git('merge-base', '--all', base, head).trim();
  if (!oid.test(mergeBase)) throw new Error('Expected exactly one Git merge base');

  const diffArgs = ['diff', '--no-ext-diff', '--no-textconv'];
  const entries = git(...diffArgs, '--raw', '--no-relative', '-z', '--no-abbrev', '--find-renames', '-l0', mergeBase, head, '--').split('\0');
  if (entries.pop() !== '') throw new Error('Malformed Git diff records');
  const changes = [];
  for (let index = 0; index < entries.length;) {
    const entry = /^:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([ADMRT])(?:\d{1,3})?$/.exec(entries[index++]);
    if (!entry || !entries[index]) throw new Error('Unexpected Git diff record');
    const [, oldMode, mode, oldBlob, blob, status] = entry;
    const oldPath = entries[index++];
    const path = status === 'R' ? entries[index++] : oldPath;
    if (!path) throw new Error('Missing rename destination');
    if (status !== 'D') changes.push({ oldMode, mode, oldBlob, blob, status, oldPath, path });
  }

  function read(change, wholeFile) {
    const { path, mode, oldMode, oldBlob, blob } = change;
    if (!/^100(?:644|755)$/.test(mode)) throw new Error(`Expected a regular source file: ${path}`);
    const source = git('cat-file', 'blob', blob);
    if (source.includes('\0')) throw new Error(`Binary source file: ${path}`);
    if (wholeFile || !/^100(?:644|755)$/.test(oldMode)) return { source, ranges: [[1, Infinity]] };
    if (oldBlob === blob) return { source, ranges: [] };

    // Diff the blobs directly to avoid pathspec, attribute and file name parsing.
    const patch = git(...diffArgs, '--text', '--no-color', '--no-relative',
      '--diff-algorithm=myers', '--no-indent-heuristic', '-U0', oldBlob, blob);
    const ranges = [];
    let inHunk = false;
    for (const line of patch.split('\n')) {
      if (!line.startsWith('@@')) continue;
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!hunk) throw new Error(`Unexpected Git diff hunk: ${path}`);
      const first = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      if (count) ranges.push([first, first + count - 1]);
      inHunk = true;
    }
    if (!inHunk) throw new Error(`Missing Git diff hunks for changed blobs: ${path}`);
    return { source, ranges };
  }

  function hasAncestor(commit) {
    if (!oid.test(commit)) throw new Error('Invalid ancestry anchor');
    try {
      git('rev-parse', '--verify', '--quiet', `${commit}^{commit}`);
    } catch (error) {
      if (error.status === 1) return false;
      throw error;
    }
    try {
      return git('merge-base', '--all', mergeBase, commit).trim() === commit;
    } catch (error) {
      if (error.status === 1) return false;
      throw error;
    }
  }

  return { mergeBase, changes, read, hasAncestor };
}
