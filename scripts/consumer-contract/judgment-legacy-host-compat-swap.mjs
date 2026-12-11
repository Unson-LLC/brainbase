#!/usr/bin/env node
/**
 * AC-2 consumer contract: legacy queue + Host compatibility port.
 *
 * Given a local brainbase-unson checkout (with node_modules installed) and a
 * tarball built by `npm pack --ignore-scripts` from this repository, build two
 * throwaway copies of the consumer:
 *
 *   baseline: unchanged consumer code, packed public package installed.
 *   swapped:  same, but the org-side outbox module is replaced by a re-export of
 *             `@unson/brainbase-mcp/judgment-event-outbox-compat` (keeping only
 *             its org-only auth/organization helpers), and the resolver Host's
 *             `--read-audit` / `--read-repair` / `--deliver-knowledge-events`
 *             CLI entry is routed through `@unson/brainbase-mcp/judgment-host-compat`.
 *
 * It then runs the consumer's own audit/repair readback, delivery CLI, and
 * outbox tests in both copies plus direct CLI probes, and fails unless every
 * result is identical. Nothing is written to the source checkout, committed,
 * or pushed.
 *
 * Usage:
 *   node scripts/consumer-contract/judgment-legacy-host-compat-swap.mjs \
 *     --consumer <brainbase-unson checkout> --tarball <unson-brainbase-mcp-*.tgz> [--work <dir>] [--out <file.json>]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const TESTS = [
  'tests/unit/judgment-knowledge-event-outbox.test.js',
  'tests/unit/judgment-outbox-delivery-context.test.js',
  'tests/unit/judgment-knowledge-direct-delivery.test.js',
  'tests/unit/judgment-resolver-host.test.js',
  'tests/unit/judgment-resolver-host-native-mcp-failure.test.js',
  'tests/integration/judgment-resolver-host-entrypoint.test.js',
  'tests/integration/judgment-history-antigravity-host-wiring.test.js'
];

const OUTBOX_MODULE = 'server/services/routine-runtime/judgment-event-outbox.js';
const HOST_SCRIPT = 'scripts/codex-hooks/judgment-resolver-host.mjs';

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const consumer = resolve(argument('--consumer', ''));
const tarball = resolve(argument('--tarball', ''));
const work = resolve(argument('--work', mkdtempSync(join(tmpdir(), 'brainbase-legacy-host-compat-'))));
const out = argument('--out', null);
if (!existsSync(join(consumer, 'package.json')) || !existsSync(join(consumer, 'node_modules'))) {
  throw new Error('--consumer must be a brainbase-unson checkout with node_modules installed');
}
if (!existsSync(tarball)) throw new Error('--tarball must be an npm pack tarball');

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

function prepare(name) {
  const root = join(work, name);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  // Copy sources; hard-link node_modules (rm below only removes links).
  execFileSync('rsync', ['-a', '--exclude', 'node_modules', '--exclude', '.git', `${consumer}/`, `${root}/`]);
  try {
    execFileSync('cp', ['-al', join(consumer, 'node_modules'), join(root, 'node_modules')], { stdio: 'pipe' });
  } catch {
    // Hard links fail across filesystems (EXDEV, e.g. a /dev/shm work dir); copy instead.
    rmSync(join(root, 'node_modules'), { recursive: true, force: true });
    execFileSync('cp', ['-a', join(consumer, 'node_modules'), join(root, 'node_modules')]);
  }
  const packageDirectory = join(root, 'node_modules/@unson/brainbase-mcp');
  rmSync(packageDirectory, { recursive: true, force: true });
  mkdirSync(packageDirectory, { recursive: true });
  execFileSync('tar', ['-xzf', tarball, '-C', packageDirectory, '--strip-components=1']);
  return root;
}

function replaceOnce(source, from, to, label) {
  const index = source.indexOf(from);
  if (index < 0 || source.indexOf(from, index + from.length) >= 0) throw new Error(`swap anchor not unique: ${label}`);
  return source.slice(0, index) + to + source.slice(index + from.length);
}

function swap(root) {
  // 1. Outbox module: public compat for every shared function. Only the
  //    org-owned credential/organization helpers stay in the consumer.
  const outboxPath = join(root, OUTBOX_MODULE);
  const original = readFileSync(outboxPath, 'utf8');
  const start = original.indexOf('export function resolveJudgmentKnowledgeEventDeliveryAuth(');
  const end = original.indexOf('function jsonFiles(');
  if (start < 0 || end < 0) throw new Error('swap anchor missing: org outbox helpers');
  writeFileSync(outboxPath, [
    "import { dirname, resolve } from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    "import {",
    "    deliverJudgmentKnowledgeEventOutbox,",
    "    resolveJudgmentKnowledgeEventOutboxPath as resolvePublicOutboxPath,",
    "    resolveJudgmentKnowledgeEventDeliveryReceiptPath as resolvePublicReceiptPath",
    "} from '@unson/brainbase-mcp/judgment-event-outbox-compat';",
    "import { resolveRuntimePaths } from '../../../lib/runtime-paths.js';",
    "export {",
    "    enqueueJudgmentKnowledgeEvent,",
    "    deliverJudgmentKnowledgeEventOutbox,",
    "    summarizeJudgmentKnowledgeEventOutbox,",
    "    listJudgmentKnowledgeEventOutboxExceptions,",
    "    listKnowledgeEventDeadLetters",
    "} from '@unson/brainbase-mcp/judgment-event-outbox-compat';",
    '',
    '// Org-owned workspace layout: the public resolver receives it as varDir.',
    "const DEFAULT_REPO_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');",
    'const orgVarDir = ({ env = process.env, varDir = env.BRAINBASE_VAR_DIR, repoDir = DEFAULT_REPO_DIR } = {}) =>',
    '    varDir || (env.BRAINBASE_JUDGMENT_JOURNAL_DIR ? undefined : resolveRuntimePaths({ repoDir, env }).varDir);',
    'export function resolveJudgmentKnowledgeEventOutboxPath(options = {}) {',
    '    return resolvePublicOutboxPath({ ...options, varDir: orgVarDir(options) });',
    '}',
    'export function resolveJudgmentKnowledgeEventDeliveryReceiptPath(options = {}) {',
    '    return resolvePublicReceiptPath({ ...options, varDir: orgVarDir(options) });',
    '}',
    '',
    '// Org-owned credential and organization-context helpers (unchanged).',
    original.slice(start, end).trimEnd(),
    ''
  ].join('\n'));

  // 2. Host CLI entry: the public compatibility port owns argument handling,
  //    result validation, stdout/stderr and exit codes.
  const hostPath = join(root, HOST_SCRIPT);
  let host = readFileSync(hostPath, 'utf8');
  host = replaceOnce(host,
    "import { cancelKnowledgeLookup,",
    "import { createJudgmentHostCompatPort, runJudgmentHostCompatCommand } from '@unson/brainbase-mcp/judgment-host-compat';\nimport { cancelKnowledgeLookup,",
    'host import');
  const mainStart = host.indexOf('async function main() {\n');
  const hookStart = host.indexOf('    const startedAt = Date.now();\n    const input = readFileSync(0', mainStart);
  if (mainStart < 0 || hookStart < 0) throw new Error('swap anchor missing: host main');
  host = `${host.slice(0, mainStart)}async function main() {
    const compat = await runJudgmentHostCompatCommand(process.argv, {
        port: createJudgmentHostCompatPort({ readEpisodeAudit, readEpisodeRepair, deliverQueuedJudgmentKnowledgeEvents })
    });
    if (compat.handled) {
        if (compat.exitCode !== 0) process.exitCode = compat.exitCode;
        return;
    }
${host.slice(hookStart)}`;
  writeFileSync(hostPath, host);
}

function runTests(root, name) {
  // Consumer tests derive the receipt directory from dirname(dirname(outboxDir)),
  // i.e. the parent of os.tmpdir(). Give each copy a fresh TMPDIR so receipts
  // from one run never confirm events in the other.
  const isolatedTmp = join(work, `${name}-tmp`);
  rmSync(isolatedTmp, { recursive: true, force: true });
  mkdirSync(join(isolatedTmp, 'tmp'), { recursive: true });
  const report = join(work, `${name}.vitest.json`);
  const result = spawnSync(process.execPath, [
    join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--maxWorkers=1',
    '--reporter=json', `--outputFile=${report}`, ...TESTS
  ], { cwd: root, encoding: 'utf8', env: { ...process.env, CI: 'true', TMPDIR: join(isolatedTmp, 'tmp') }, maxBuffer: 64 * 1024 * 1024 });
  if (!existsSync(report)) throw new Error(`${name}: vitest produced no report\n${result.stderr.slice(-4000)}`);
  const json = JSON.parse(readFileSync(report, 'utf8'));
  const tests = {};
  for (const file of json.testResults) {
    const relativeFile = file.name.slice(root.length + 1);
    for (const test of file.assertionResults) tests[`${relativeFile} > ${test.fullName}`] = test.status;
  }
  return {
    exit_code: result.status,
    total: json.numTotalTests,
    passed: json.numPassedTests,
    failed: json.numFailedTests,
    skipped: json.numPendingTests + json.numTodoTests,
    tests
  };
}

function probeCli(root) {
  const turnRef = `${'0'.repeat(64)}/${'1'.repeat(64)}`;
  const env = {
    PATH: process.env.PATH,
    HOME: join(root, '.probe-home'),
    BRAINBASE_VAR_DIR: join(root, '.probe-var'),
    BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, '.probe-var/judgment-journal')
  };
  mkdirSync(env.BRAINBASE_JUDGMENT_JOURNAL_DIR, { recursive: true });
  const cases = {
    read_audit_unknown_turn: ['--read-audit', turnRef],
    read_audit_invalid_ref: ['--read-audit', 'invalid'],
    read_audit_extra_argument: ['--read-audit', turnRef, 'extra'],
    read_repair_unknown_turn: ['--read-repair', turnRef, 'r-0123456789abcdef'],
    read_repair_missing_argument: ['--read-repair', turnRef],
    deliver_knowledge_events_disabled: ['--deliver-knowledge-events']
  };
  return Object.fromEntries(Object.entries(cases).map(([name, args]) => {
    const result = spawnSync(process.execPath, [join(root, HOST_SCRIPT), ...args], { cwd: root, encoding: 'utf8', env });
    // Node prints its own pid in runtime warnings; nothing else is normalized.
    const stderr = result.stderr.replace(/\(node:\d+\)/gu, '(node:<pid>)');
    return [name, { exit_code: result.status, stdout: result.stdout, stderr }];
  }));
}

const baselineRoot = prepare('baseline');
const swappedRoot = prepare('swapped');
swap(swappedRoot);

const baseline = { tests: runTests(baselineRoot, 'baseline'), cli: probeCli(baselineRoot) };
const swapped = { tests: runTests(swappedRoot, 'swapped'), cli: probeCli(swappedRoot) };

const differingTests = [...new Set([...Object.keys(baseline.tests.tests), ...Object.keys(swapped.tests.tests)])]
  .filter((name) => baseline.tests.tests[name] !== swapped.tests.tests[name])
  .map((name) => ({ name, baseline: baseline.tests.tests[name] ?? null, swapped: swapped.tests.tests[name] ?? null }));
const differingCli = Object.keys(baseline.cli)
  .filter((name) => JSON.stringify(baseline.cli[name]) !== JSON.stringify(swapped.cli[name]));

const consumerHead = spawnSync('git', ['-C', consumer, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim() || null;
const summary = {
  schema_version: 'brainbase-legacy-host-compat-swap.v1',
  consumer_head: consumerHead,
  tarball: { file: tarball.split('/').pop(), sha256: sha256(tarball) },
  swapped_files: [OUTBOX_MODULE, HOST_SCRIPT],
  tests: TESTS,
  baseline: { ...baseline.tests, tests: undefined, cli: baseline.cli },
  swapped: { ...swapped.tests, tests: undefined, cli: swapped.cli },
  differing_tests: differingTests,
  differing_cli: differingCli,
  differing_exit_code: baseline.tests.exit_code !== swapped.tests.exit_code,
  identical: differingTests.length === 0 && differingCli.length === 0
    && baseline.tests.exit_code === swapped.tests.exit_code
    && baseline.tests.failed === swapped.tests.failed
    && baseline.tests.total === swapped.tests.total && baseline.tests.total > 0
};
const text = `${JSON.stringify(summary, null, 2)}\n`;
if (out) writeFileSync(out, text);
process.stdout.write(text);
if (!summary.identical) process.exitCode = 1;
