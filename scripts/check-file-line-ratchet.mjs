import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';

const maxLines = 1000;
const baselinePath = 'config/file-line-ratchet-baseline.json';
const excluded = /(^|\/)(tests?|__tests__|fixtures|__fixtures__|dist|build|node_modules|vendor|\.vibepro|docs|coverage)\//;

function isProduction(path) {
  if (excluded.test(path) || !/\.(?:[cm]?[jt]s|[jt]sx|css|py|sh)$/.test(path)) return false;
  // Generated bundles live beside the UI sources, outside vendor/.
  if (path === 'ui/world/world-vendor.js' || path === 'ui/project-graph-vendor.js') return false;
  const name = path.split('/').at(-1);
  return !/\.(?:test|spec|generated)\.|\.d\.[cm]?ts$|(?:^|[._-])(?:constants?|types)\.[^.]+$/i.test(name);
}

function gitPaths(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter(Boolean);
}

function* sources() {
  for (const path of gitPaths('ls-files', '-z', '--cached', '--others', '--exclude-standard')) {
    if (!isProduction(path) || !lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
    const text = readFileSync(path, 'utf8');
    const lines = text.split('\n').length - Number(text.endsWith('\n'));
    yield { path, lines };
  }
}

function check() {
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  if (baseline.maxLines !== maxLines || !baseline.files || typeof baseline.files !== 'object'
      || Array.isArray(baseline.files) || Object.values(baseline.files).some(n => !Number.isSafeInteger(n) || n <= maxLines)) {
    throw new Error(`Invalid baseline: ${baselinePath}`);
  }

  for (const { path, lines } of sources()) {
    const limit = baseline.files[path] ?? maxLines;
    if (lines > limit) {
      console.error(`${path}: ${lines} lines exceeds ${limit} (+${lines - limit})`);
      process.exitCode = 1;
    }
  }
  if (!process.exitCode) console.log('File line ratchet passed.');
}

function hotspots() {
  const changes = new Map();
  for (const path of gitPaths('log', '--since=14 days ago', '--format=', '--name-only', '-z')) {
    changes.set(path, (changes.get(path) ?? 0) + 1);
  }

  console.log('Hotspots (last 14 days): lines × changes');
  for (const { path, lines } of sources()) {
    const count = changes.get(path) ?? 0;
    if (lines > 500 && count >= 3) console.log(`${path}: ${lines} × ${count} = ${lines * count}`);
  }
}

if (process.argv.includes('--hotspots')) {
  try {
    hotspots();
  } catch (error) {
    console.warn('Hotspot report unavailable:', error.message);
  }
} else {
  check();
}
