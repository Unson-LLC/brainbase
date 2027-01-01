#!/usr/bin/env node
/**
 * ADR-003 D1 consumer contract for the last two host-owned paths:
 *   - local MCP runtime  (consumer mcp/brainbase/src/server.ts)
 *   - judgment harness   (consumer scripts/codex-hooks/judgment-resolver-host.mjs)
 *
 * Given a brainbase-unson checkout (node_modules installed at the root and in
 * mcp/brainbase) and a tarball from `npm pack --ignore-scripts`, build two
 * throwaway copies with the packed package installed:
 *
 *   baseline: consumer code unchanged.
 *   swapped:  the consumer's own implementations of the four behaviors this
 *             release adds are replaced by the public package:
 *             1. RFC 9728 protected-resource metadata and 401 challenge
 *                (`@unson/brainbase-mcp/mcp-protected-resource`), fed with the
 *                consumer's own resource, issuer, and scopes;
 *             2. owner-bridge knowledge delivery recovery
 *                (`startLocalKnowledgeDeliveryRecovery` Host form), with the
 *                consumer's port and journal default passed in;
 *             3. reading the Host-saved turn_input by turn_ref
 *                (`@unson/brainbase-mcp/judgment-turn-input`);
 *             4. writing the delegated turn_input (`persistJudgmentTurnInput`).
 *
 * It runs the consumer's two contract files in both copies and fails unless
 * every test result is identical and passing. It also probes the installed
 * public package directly: the HTTP listener serves the consumer's metadata,
 * the public stdio MCP lists and answers brainbase_resolve_turn, and the
 * public judgment CLI writes *.turn-input.json. Nothing is written to the
 * source checkout, committed, or pushed.
 *
 * Usage:
 *   node scripts/consumer-contract/adr003-d1-runtime-harness-swap.mjs \
 *     --consumer <brainbase-unson checkout> --tarball <unson-brainbase-mcp-*.tgz> [--work <dir>] [--out <file.json>]
 *
 * To record the committed evidence, commit the change first and replace
 * --tarball with --record. That packs HEAD, runs everything above, and writes
 * tests/fixtures/consumer-contract/adr003-d1-runtime-harness-swap.result.json
 * only when the run passes. Nothing else may write that file;
 * scripts/check-swap-evidence.mjs compares it with the package in the test suite.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  contentsProblems, describeContents, directoryContents, EVIDENCE_PATH, EVIDENCE_SCHEMA, evidenceProblems, packCommittedHead, sealEvidence, tarballContents
} from '../lib/swap-evidence.mjs';

const HTTP_TEST = 'mcp/brainbase/tests/server-http-contract.test.ts';
const ENTRY_TEST = 'tests/integration/judgment-resolver-host-entrypoint.test.js';
const SERVER = 'mcp/brainbase/src/server.ts';
const HTTP_AUTH = 'mcp/brainbase/src/host-auth/http-auth.ts';
const RESOLUTION_TOOLS = 'mcp/brainbase/src/tools/judgment-resolution-tools.ts';
const HOST_SCRIPT = 'scripts/codex-hooks/judgment-resolver-host.mjs';

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const consumer = resolve(argument('--consumer', ''));
const repository = fileURLToPath(new URL('../..', import.meta.url));
const evidenceFile = join(repository, EVIDENCE_PATH);
const record = process.argv.includes('--record');
const work = resolve(argument('--work', mkdtempSync(join(tmpdir(), 'brainbase-d1-swap-'))));
const out = argument('--out', null);
if (record && (out || process.argv.includes('--tarball'))) throw new Error('--record packs HEAD and writes the evidence itself; drop --tarball and --out');
if (out && resolve(out) === evidenceFile) throw new Error('only --record may write the committed evidence');
for (const directory of [consumer, join(consumer, 'mcp/brainbase')]) {
  if (!existsSync(join(directory, 'package.json')) || !existsSync(join(directory, 'node_modules'))) {
    throw new Error('--consumer must be a brainbase-unson checkout with node_modules installed at the root and in mcp/brainbase');
  }
}
if (record && execFileSync('git', ['status', '--porcelain', '--untracked-files=no', '--', '.', `:!${EVIDENCE_PATH}`], { cwd: repository, encoding: 'utf8' })) {
  throw new Error('--record tests the committed HEAD; commit the changes first');
}
const run = { id: randomUUID(), started_at: new Date().toISOString() };
mkdirSync(work, { recursive: true });
const tarball = record ? await packCommittedHead(repository, mkdtempSync(join(work, 'pack-'))) : resolve(argument('--tarball', ''));
if (!existsSync(tarball)) throw new Error('--tarball must be an npm pack tarball');
const packageFiles = tarballContents(tarball);

function installPackage(root, relativeModules) {
  const packageDirectory = join(root, relativeModules, '@unson/brainbase-mcp');
  rmSync(packageDirectory, { recursive: true, force: true });
  mkdirSync(packageDirectory, { recursive: true });
  execFileSync('tar', ['-xzf', tarball, '-C', packageDirectory, '--strip-components=1']);
}

function prepare(name) {
  const root = join(work, name);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  // Keep .git: consumer Host tests bind repository instructions through it.
  execFileSync('rsync', ['-a', '--exclude', 'node_modules', `${consumer}/`, `${root}/`]);
  for (const modules of ['node_modules', 'mcp/brainbase/node_modules']) {
    try {
      execFileSync('cp', ['-al', join(consumer, modules), join(root, modules)], { stdio: 'pipe' });
    } catch {
      rmSync(join(root, modules), { recursive: true, force: true });
      execFileSync('cp', ['-a', join(consumer, modules), join(root, modules)]);
    }
    installPackage(root, modules);
  }
  return root;
}

function replaceOnce(source, from, to, label) {
  const index = source.indexOf(from);
  if (index < 0 || source.indexOf(from, index + from.length) >= 0) throw new Error(`swap anchor not unique: ${label}`);
  return source.slice(0, index) + to + source.slice(index + from.length);
}

function replaceBetween(source, startAnchor, endAnchor, replacement, label) {
  const start = source.indexOf(startAnchor);
  const end = source.indexOf(endAnchor, start + 1);
  if (start < 0 || end < 0) throw new Error(`swap anchor missing: ${label}`);
  return source.slice(0, start) + replacement + source.slice(end);
}

function edit(root, relative, transform) {
  const path = join(root, relative);
  writeFileSync(path, transform(readFileSync(path, 'utf8')));
}

function swap(root) {
  // 1. RFC 9728 metadata + challenge: the consumer keeps its values, the public package serves them.
  edit(root, HTTP_AUTH, (source) => {
    source = replaceOnce(source,
      "import { createLocalMcpServer } from '@unson/brainbase-mcp/mcp-runtime';",
      "import { createLocalMcpServer } from '@unson/brainbase-mcp/mcp-runtime';\nimport * as publicProtectedResource from '@unson/brainbase-mcp/mcp-protected-resource';",
      'http-auth import');
    return replaceBetween(source,
      'export function isMcpProtectedResourceMetadataEndpoint(',
      'const TENANT_PROTECTED_RESOURCE_METADATA_PREFIX',
      `const publicConfig = (config: McpProtectedResourceConfig) => publicProtectedResource.createMcpProtectedResourceConfig({
  resource: config.resource,
  authorizationServers: config.authorizationServers,
  scopesSupported: MCP_PROTECTED_RESOURCE_SCOPES,
  metadataUrl: config.metadataUrl,
});

export function isMcpProtectedResourceMetadataEndpoint(
  method: string | undefined,
  url: string | undefined,
  config: McpProtectedResourceConfig = MCP_PROTECTED_RESOURCE_CONFIG,
): boolean {
  return publicProtectedResource.isMcpProtectedResourceMetadataEndpoint(method, url, publicConfig(config));
}

export function handleMcpProtectedResourceMetadataRequest(
  req: Pick<IncomingMessage, 'method' | 'url'>,
  res: Pick<ServerResponse, 'writeHead' | 'end'>,
  config: McpProtectedResourceConfig = MCP_PROTECTED_RESOURCE_CONFIG,
): boolean {
  return publicProtectedResource.handleMcpProtectedResourceMetadataRequest(req, res, publicConfig(config));
}

export function mcpBearerChallenge(
  config: McpProtectedResourceConfig = MCP_PROTECTED_RESOURCE_CONFIG,
): string {
  return publicProtectedResource.mcpBearerChallenge(publicConfig(config));
}

`, 'http-auth metadata');
  });

  // 2. Owner-bridge recovery: the public Host form with the consumer's port and journal default.
  edit(root, SERVER, (source) => {
    source = replaceOnce(source,
      "import { homedir } from 'node:os';",
      "import { homedir } from 'node:os';\nimport * as publicRuntime from '@unson/brainbase-mcp/local-mcp-runtime';",
      'server import');
    return replaceBetween(source,
      'export function isOwnerLocalBridge(',
      '/**\n * A remote (container) host such as Mana',
      `const OWNER_BRIDGE = { port: 39002 };
const codexJournalDir = (env: NodeJS.ProcessEnv) => join(env.HOME || homedir(), '.codex', 'var', 'judgment-resolver');

export function isOwnerLocalBridge(input: { host: string; port: number; authMode: string; env?: NodeJS.ProcessEnv }): boolean {
  return publicRuntime.isOwnerLocalBridge(input, OWNER_BRIDGE);
}

function ownerKnowledgeOutboxDir(env: NodeJS.ProcessEnv): string {
  return publicRuntime.ownerKnowledgeOutboxDir(env, codexJournalDir);
}

export async function startLocalKnowledgeDeliveryRecovery({
  loadHost = async () => import(new URL('../../../scripts/codex-hooks/judgment-resolver-host.mjs', import.meta.url).href) as Promise<KnowledgeRecoveryHost>,
  ...input
}: {
  host: string;
  port: number;
  authMode: string;
  env?: NodeJS.ProcessEnv;
  loadHost?: () => Promise<KnowledgeRecoveryHost>;
}): Promise<() => void> {
  return publicRuntime.startLocalKnowledgeDeliveryRecovery({
    ...input, loadHost, ownerBridge: OWNER_BRIDGE, defaultJournalDir: codexJournalDir,
  });
}

`, 'server recovery');
  });

  // 3. Read the Host-saved turn_input through the public journal reader.
  edit(root, RESOLUTION_TOOLS, (source) => {
    source = replaceOnce(source,
      "import { decodeCompanyAuthorityResponse } from '@unson/brainbase-mcp/shareable-person-profile-tools';",
      "import { decodeCompanyAuthorityResponse } from '@unson/brainbase-mcp/shareable-person-profile-tools';\nimport { readJudgmentTurnInput, readJudgmentTurnInputFile } from '@unson/brainbase-mcp/judgment-turn-input';",
      'resolution import');
    return replaceBetween(source,
      'function loadTurnInputReference(',
      'function resolveWithHostPorts(',
      `function journalRootOf(dependencies: JudgmentResolutionDependencies): string {
  return resolve(dependencies.judgmentJournalRoot ?? join(homedir(), '.codex', 'var', 'judgment-resolver'));
}

function loadTurnInputReference(
  requested: string,
  dependencies: JudgmentResolutionDependencies,
): { turnInput?: Record<string, unknown>; error?: string } {
  try {
    return { turnInput: readJudgmentTurnInputFile(journalRootOf(dependencies), requested) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'judgment_turn_input_invalid' };
  }
}

function loadTurnInputByRef(
  ref: string,
  dependencies: JudgmentResolutionDependencies,
): { turnInput?: Record<string, unknown>; error?: string } {
  try {
    return { turnInput: readJudgmentTurnInput(journalRootOf(dependencies), ref) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'judgment_turn_input_invalid' };
  }
}

`, 'resolution loaders');
  });

  // 4. Write the delegated turn_input through the public journal writer.
  edit(root, HOST_SCRIPT, (source) => {
    source = replaceOnce(source,
      "import { cancelKnowledgeLookup,",
      "import { persistJudgmentTurnInput } from '@unson/brainbase-mcp/judgment-turn-input';\nimport { cancelKnowledgeLookup,",
      'host import');
    return replaceBetween(source,
      'function persistTurnInput(payload, episode, env) {',
      'async function bootstrapDelegatedEpisode(',
      `function persistTurnInput(payload, episode, env) {
    const identity = payloadIdentity(payload);
    if (!identity || !record(episode?.turn_input)) return null;
    const paths = journalPaths(identity.sessionRef, identity.turnId, env);
    return persistJudgmentTurnInput({
        journalRoot: dirname(paths.directory),
        turnRef: \`\${identity.sessionRef}/\${paths.turnRef}\`,
        turnInput: episode.turn_input
    });
}

`, 'host persistTurnInput');
  });
}

function parseNodeTest(output) {
  const tests = {};
  const stack = [];
  for (const line of output.split('\n')) {
    const match = /^(\s*)([✔✖﹣])\s(.+?)(?:\s\([\d.]+m?s\))?(?:\s#\s.*)?$/u.exec(line);
    if (!match) continue;
    const depth = match[1].length / 2;
    stack.length = depth;
    stack[depth] = match[3];
    tests[stack.slice(0, depth + 1).join(' > ')] = match[2] === '✔' ? 'passed' : match[2] === '✖' ? 'failed' : 'skipped';
  }
  return tests;
}

function runHttpContract(root) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', '--test-reporter=spec', 'tests/server-http-contract.test.ts'], {
    cwd: join(root, 'mcp/brainbase'), encoding: 'utf8', env: { ...process.env, CI: 'true' }, maxBuffer: 64 * 1024 * 1024
  });
  const summary = (key) => Number(new RegExp(`^ℹ ${key} (\\d+)$`, 'mu').exec(result.stdout)?.[1] ?? NaN);
  // Keep only leaf results; suites repeat their children's status.
  const all = parseNodeTest(result.stdout);
  const tests = Object.fromEntries(Object.entries(all).filter(([name]) => !Object.keys(all).some((other) => other.startsWith(`${name} > `))));
  return { exit_code: result.status, total: summary('tests'), passed: summary('pass'), failed: summary('fail'), tests };
}

function runEntryContract(root, name) {
  const report = join(work, `${name}.entry.vitest.json`);
  const result = spawnSync(process.execPath, [
    join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--maxWorkers=1', '--reporter=json', `--outputFile=${report}`, ENTRY_TEST
  ], { cwd: root, encoding: 'utf8', env: { ...process.env, CI: 'true' }, maxBuffer: 64 * 1024 * 1024 });
  if (!existsSync(report)) throw new Error(`${name}: vitest produced no report\n${result.stderr.slice(-4000)}`);
  const json = JSON.parse(readFileSync(report, 'utf8'));
  const tests = {};
  for (const file of json.testResults) {
    for (const test of file.assertionResults) tests[test.fullName] = test.status;
  }
  return { exit_code: result.status, total: json.numTotalTests, passed: json.numPassedTests, failed: json.numFailedTests, tests };
}

/** Direct probes of the installed public package: the four behaviors the consumer reported missing. */
function probePublicPackage(root) {
  const script = join(work, 'probe-public-package.mjs');
  writeFileSync(script, `
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createMcpProtectedResourceConfig, mcpBearerChallenge, startMcpHttpServer, startLocalKnowledgeDeliveryRecovery } from '@unson/brainbase-mcp/local-mcp-runtime';
import { MCP_RESOURCE, MCP_AUTHORIZATION_SERVER, MCP_PROTECTED_RESOURCE_METADATA_PATH, MCP_PROTECTED_RESOURCE_SCOPES, mcpBearerChallenge as consumerChallenge } from './mcp/brainbase/src/host-auth/http-auth.ts';
const results = {};
const pkg = join(process.cwd(), 'node_modules/@unson/brainbase-mcp');

// 1. The public HTTP listener serves the consumer's metadata and challenge.
const config = createMcpProtectedResourceConfig({ resource: MCP_RESOURCE, authorizationServers: [MCP_AUTHORIZATION_SERVER], scopesSupported: MCP_PROTECTED_RESOURCE_SCOPES });
const server = await startMcpHttpServer({ port: 0, protectedResource: config, authenticate: () => null, createServer: () => { throw new Error('unreachable'); } });
try {
  const base = 'http://127.0.0.1:' + server.address().port;
  const metadata = await fetch(base + MCP_PROTECTED_RESOURCE_METADATA_PATH);
  assert.equal(metadata.status, 200);
  assert.deepEqual(await metadata.json(), { resource: MCP_RESOURCE, authorization_servers: [MCP_AUTHORIZATION_SERVER], scopes_supported: [...MCP_PROTECTED_RESOURCE_SCOPES], bearer_methods_supported: ['header'] });
  const denied = await fetch(base + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('www-authenticate'), consumerChallenge());
  assert.equal(mcpBearerChallenge(config), consumerChallenge());
  results.http_protected_resource = { metadata_status: 200, challenge_matches_consumer: true };
} finally {
  await new Promise((resolve) => server.close(resolve));
}

// 2. The Host-shaped recovery input starts the Host sender instead of failing on lockPath.
const started = [];
const stop = await startLocalKnowledgeDeliveryRecovery({ host: '127.0.0.1', port: 39002, authMode: 'shared-bearer', env: { MCP_HTTP_BEARER_TOKEN: 'probe', HOME: '/probe-home' }, ownerBridge: { port: 39002 }, loadHost: async () => ({ startKnowledgeSenderRecovery(env) { started.push(env); return () => {}; } }) });
stop();
assert.equal(started.length, 1);
results.host_recovery = { started: started.length, outbox_dir: started[0].BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR };

// 3. The public stdio MCP lists brainbase_resolve_turn and answers it.
const client = new Client({ name: 'd1-probe', version: '1.0.0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(pkg, 'dist/index.js')], env: { ...process.env, BRAINBASE_PERSONAL_KNOWLEDGE_MODE: 'local' } }));
try {
  const names = (await client.listTools()).tools.map(({ name }) => name);
  assert.ok(names.includes('brainbase_resolve_turn'));
  const call = await client.callTool({ name: 'brainbase_resolve_turn', arguments: { turn_ref: 'a'.repeat(64) + '/' + 'b'.repeat(64), model_interpretation: { intent: 'answer', domains: ['general'], action_kind: 'none', risk: 'low', confidence: 'confirmed', signals: [] } } });
  const body = JSON.parse(call.content[0].text);
  assert.notEqual(call.isError, true);
  results.stdio_resolve_turn = { listed: true, call_status: body.status, call_code: body.error?.code ?? null };
} finally {
  await client.close();
}

// 4. The public judgment CLI writes the delegation turn_input.
const journal = mkdtempSync(join(tmpdir(), 'd1-probe-journal-'));
const hook = spawnSync(process.execPath, [join(pkg, 'dist/cli.js'), 'judgment:hook'], {
  input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '設計して', session_id: 'probe-session', turn_id: 'probe-turn', cwd: process.cwd() }),
  encoding: 'utf8', env: { ...process.env, BRAINBASE_JUDGMENT_JOURNAL_DIR: journal }
});
assert.equal(hook.status, 0, hook.stderr);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const turnInputPath = join(journal, hash('probe-session'), hash('probe-turn') + '.turn-input.json');
assert.ok(existsSync(turnInputPath));
const turnInput = JSON.parse(readFileSync(turnInputPath, 'utf8'));
const episode = JSON.parse(readFileSync(join(journal, hash('probe-session'), hash('probe-turn') + '.episode.json'), 'utf8'));
assert.deepEqual(turnInput, episode.adoption.request);
results.cli_turn_input = { written: true, equals_episode_request: true };
process.stdout.write(JSON.stringify(results));
`);
  const copy = join(root, 'd1-probe.mjs');
  writeFileSync(copy, readFileSync(script));
  const result = spawnSync(process.execPath, ['--import', 'tsx', copy], { cwd: root, encoding: 'utf8', env: { ...process.env, NODE_PATH: join(root, 'mcp/brainbase/node_modules') } });
  rmSync(copy, { force: true });
  if (result.status !== 0) return { ok: false, exit_code: result.status, stderr: result.stderr.slice(-4000) };
  return { ok: true, ...JSON.parse(result.stdout) };
}

const baselineRoot = prepare('baseline');
const swappedRoot = prepare('swapped');
swap(swappedRoot);

const baseline = { http: runHttpContract(baselineRoot), entry: runEntryContract(baselineRoot, 'baseline') };
const swapped = { http: runHttpContract(swappedRoot), entry: runEntryContract(swappedRoot, 'swapped') };
const probes = probePublicPackage(baselineRoot);
// The packages the tests ran against must still be the listed one.
for (const root of [baselineRoot, swappedRoot]) {
  for (const modules of ['node_modules', 'mcp/brainbase/node_modules']) {
    const changed = contentsProblems(packageFiles, directoryContents(join(root, modules, '@unson/brainbase-mcp')));
    if (changed.length) throw new Error(`the installed package changed during the run:\n${changed.join('\n')}`);
  }
}

const differing = (left, right) => [...new Set([...Object.keys(left.tests), ...Object.keys(right.tests)])]
  .filter((name) => left.tests[name] !== right.tests[name])
  .map((name) => ({ name, baseline: left.tests[name] ?? null, swapped: right.tests[name] ?? null }));
const summarize = (run) => ({ exit_code: run.exit_code, total: run.total, passed: run.passed, failed: run.failed, compared: Object.keys(run.tests).length });
const differingHttp = differing(baseline.http, swapped.http);
const differingEntry = differing(baseline.entry, swapped.entry);

const consumerHead = spawnSync('git', ['-C', consumer, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim() || null;
const packageVersion = JSON.parse(readFileSync(join(baselineRoot, 'node_modules/@unson/brainbase-mcp/package.json'), 'utf8')).version;
const summary = sealEvidence({
  schema_version: EVIDENCE_SCHEMA,
  run: { ...run, finished_at: new Date().toISOString(), node: process.version },
  consumer_head: consumerHead,
  tarball: { file: tarball.split('/').pop(), version: packageVersion, ...describeContents(packageFiles) },
  swapped_files: [HTTP_AUTH, SERVER, RESOLUTION_TOOLS, HOST_SCRIPT],
  tests: [HTTP_TEST, ENTRY_TEST],
  baseline: { http: summarize(baseline.http), entry: summarize(baseline.entry) },
  swapped: { http: summarize(swapped.http), entry: summarize(swapped.entry) },
  differing_tests: { http: differingHttp, entry: differingEntry },
  public_package_probes: probes,
  passed: differingHttp.length === 0 && differingEntry.length === 0
    && [baseline.http, swapped.http, baseline.entry, swapped.entry].every((run) => run.exit_code === 0 && run.failed === 0 && run.total > 0)
    && probes.ok === true
});
const text = `${JSON.stringify(summary, null, 2)}\n`;
if (out) writeFileSync(out, text);
if (record) {
  const problems = evidenceProblems(summary, JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8')).version);
  if (problems.length) {
    process.stderr.write(`evidence not written:\n${problems.join('\n')}\n`);
    process.exitCode = 1;
  } else writeFileSync(evidenceFile, text);
}
process.stdout.write(text);
if (!summary.passed) process.exitCode = 1;
