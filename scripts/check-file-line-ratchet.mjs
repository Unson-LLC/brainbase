import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const baselinePath = 'config/file-line-ratchet-baseline.json';
const maxLines = 1000;
const args = new Set(process.argv.slice(2));
const hotspots = args.has('--hotspots');

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function isProduction(path) {
  const name = path.split('/').at(-1);
  return (
    /\.(?:[cm]?[jt]s|[jt]sx|css|py|sh)$/.test(name) &&
    !/(^|\/)(tests?|__tests__|fixtures|dist|build|node_modules|vendor|\.vibepro|docs)\//.test(path) &&
    !/\.(test|spec)\.|\.d\.[cm]?ts$/.test(name) &&
    !/(^|[._-])(constants?|types|vendor|generated|min)\.[^.]+$/i.test(name)
  );
}

function scan(threshold) {
  const files = [];
  for (const path of git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0')) {
    if (!isProduction(path)) continue;
    let source;
    try {
      if (!lstatSync(path).isFile()) continue;
      source = readFileSync(path, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') continue; // Unstaged deletion
      throw error;
    }
    const lines = source.split('\n').length - Number(source.endsWith('\n'));
    if (lines > threshold) files.push([path, lines]);
  }
  return files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function reportHotspots() {
  const counts = new Map();
  const history = git('log', '--since=14 days ago', '--format=', '--name-only', '-z');
  for (const path of history.split('\0')) {
    if (path) counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  const rows = scan(500)
    .map(([path, lines]) => ({ path, lines, changes: counts.get(path) ?? 0 }))
    .filter((row) => row.changes >= 3)
    .sort((a, b) => b.lines * b.changes - a.lines * a.changes);
  if (args.has('--json')) return console.log(JSON.stringify(rows));
  console.log('Hotspots (>500 lines, >=3 changes in 14 days)');
  for (const { path, lines, changes } of rows) {
    console.log(`${path}: ${lines} × ${changes} = ${lines * changes}`);
  }
}

function check() {
  const current = scan(maxLines);
  if (args.has('--write-baseline')) {
    mkdirSync('config', { recursive: true });
    const baseline = { maxLines, files: Object.fromEntries(current) };
    writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + '\n');
    return;
  }
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  if (
    baseline.maxLines !== maxLines ||
    !baseline.files ||
    Array.isArray(baseline.files) ||
    typeof baseline.files !== 'object' ||
    Object.values(baseline.files).some((n) => !Number.isSafeInteger(n) || n <= maxLines)
  ) {
    throw new Error(`Invalid baseline: ${baselinePath}`);
  }
  for (const [path, lines] of current) {
    const limit = baseline.files[path] ?? maxLines;
    if (lines > limit) {
      console.error(`${path}: ${lines} lines exceeds limit ${limit} (+${lines - limit})`);
      process.exitCode = 1;
    }
  }
  if (!process.exitCode) console.log('File line ratchet passed');
}

try {
  if (hotspots) reportHotspots();
  else check();
} catch (error) {
  console.error(error.message);
  if (!hotspots) process.exitCode = 1;
}
