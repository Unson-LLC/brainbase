#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTRACT_ARTIFACT_NAMES = ['schema', 'fixture', 'sourceLock', 'digest'];

function run(command, args, cwd, environment) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (result.error || result.status !== 0) {
    throw new Error([
      result.error?.message ?? `Command failed: ${command} ${args.join(' ')} (exit ${result.status ?? 'unknown'})`,
      result.stdout,
      result.stderr
    ].filter(Boolean).join('\n'));
  }
  return result.stdout.trim();
}

function credentialFreeEnvironment(environment) {
  const allowedNames = [
    'LANG', 'LC_ALL', 'LC_CTYPE',
    'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT'
  ];
  return Object.fromEntries(allowedNames.flatMap((name) => (
    typeof environment[name] === 'string' && environment[name] !== '' ? [[name, environment[name]]] : []
  )));
}

function assertIncludes(output, expected, command) {
  if (!output.includes(expected)) throw new Error(`${command} did not include ${JSON.stringify(expected)}`);
}

function consumerProbeSource(hostToolContract) {
  return `import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  createJudgmentDAGEvaluationEventSet,
  createJudgmentDAGOutcomeAttachment,
  evaluateJudgmentDAGVersions,
  JudgmentDAGValidationError,
  executeJudgmentDAG,
  replayJudgmentDAGRun,
  saveJudgmentDAGRunArtifact,
  validateJudgmentDAG
} from '@unson/brainbase-mcp/judgment-dag';
import { CanonicalTaskService } from '@unson/brainbase-mcp/canonical-task-service';
import { OrganizationConnectionService } from '@unson/brainbase-mcp/organization-connection';
import {
  JUDGMENT_FOUNDATION_CONTRACT_VERSION,
  judgmentFoundationContract
} from '@unson/brainbase-mcp/ontology-foundation';

import { createMcpProtectedResourceConfig, runServer, toolsForMcpHttpAuth } from '@unson/brainbase-mcp/local-mcp-runtime';
import { toolInMcpToolProfile } from '@unson/brainbase-mcp/mcp-tool-profile';

const httpServer = await runServer({
  transport: 'http',
  port: 0,
  authenticate: () => null,
  createServer: () => { throw new Error('unauthenticated request reached the host server factory'); }
});
try {
  const { port } = httpServer.address();
  const denied = await fetch('http://127.0.0.1:' + port + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  });
  assert.equal(denied.status, 401);
  await denied.text();
} finally {
  await new Promise((resolve, reject) => httpServer.close(error => error ? reject(error) : resolve()));
}

// RFC 9728 discovery: metadata before authentication, and a 401 that points at it.
const protectedResource = createMcpProtectedResourceConfig({
  resource: 'https://mcp.example.test/runtime/mcp',
  authorizationServers: ['https://auth.example.test'],
  scopesSupported: ['brainbase.read']
});
const oauthServer = await runServer({
  transport: 'http',
  port: 0,
  protectedResource,
  authenticate: () => null,
  createServer: () => { throw new Error('unauthenticated request reached the host server factory'); }
});
try {
  const { port } = oauthServer.address();
  const metadata = await fetch('http://127.0.0.1:' + port + '/.well-known/oauth-protected-resource/runtime/mcp');
  assert.equal(metadata.status, 200);
  assert.deepEqual(await metadata.json(), {
    resource: 'https://mcp.example.test/runtime/mcp',
    authorization_servers: ['https://auth.example.test'],
    scopes_supported: ['brainbase.read'],
    bearer_methods_supported: ['header']
  });
  const challenged = await fetch('http://127.0.0.1:' + port + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  });
  assert.equal(challenged.status, 401);
  assert.equal(challenged.headers.get('www-authenticate'),
    'Bearer resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/runtime/mcp"');
  await challenged.text();
} finally {
  await new Promise((resolve, reject) => oauthServer.close(error => error ? reject(error) : resolve()));
}
const hostContract = ${JSON.stringify(hostToolContract)};
const definitions = (names) => names.map(name => ({
  name,
  inputSchema: { type: 'object', properties: {} }
}));
const { catalog, cases } = hostContract;
const botAllowed = new Set(catalog.botAllowed);
const hostCatalog = {
  publishedTools: definitions(catalog.published),
  oauthAdditionalTools: definitions(catalog.oauthAdditional),
  botAdditionalTools: definitions(catalog.botAdditional),
  oauthToolNames(scopes, contract) {
    const input = cases.find(entry => entry.kind === 'oauth' &&
      isDeepStrictEqual(scopes, entry.scopes) && contract === entry.contract);
    return new Set(input?.scopeNames);
  },
  toolInProfile(name, profile) {
    if (name === catalog.botTranscript) return profile === null || profile.has(name);
    return toolInMcpToolProfile(name, profile);
  },
  selectBotTools(tools, explicitlyIncluded) {
    return [
      ...tools,
      ...definitions([catalog.botTranscript]).filter(explicitlyIncluded),
      ...definitions(catalog.botComments)
    ].filter(tool => botAllowed.has(tool.name));
  }
};
for (const test of cases) {
  const profile = test.profile === null ? null : new Set(test.profile);
  const actual = toolsForMcpHttpAuth(hostCatalog, test.kind, test.scopes, 'standard', profile, test.contract);
  const expected = test.expected === 'published' ? catalog.published : test.expected;
  assert.deepEqual(actual.map(tool => tool.name).sort(), expected, JSON.stringify(test));
}

const legacyOntology = await import('@unson/brainbase-mcp/dist/ontology.js');
if (Object.keys(legacyOntology).length === 0) {
  throw new Error('legacy dist/ontology.js deep import returned no exports');
}
const contractArtifactPaths = {
  schema: '@unson/brainbase-mcp/contracts/judgment-dag/schema.json',
  fixture: '@unson/brainbase-mcp/contracts/judgment-dag/fixture.json',
  sourceLock: '@unson/brainbase-mcp/contracts/judgment-dag/source-lock.json',
  digest: '@unson/brainbase-mcp/contracts/judgment-dag/digest.json'
};
const contractArtifacts = {};
const artifactContents = {};
for (const [name, packagePath] of Object.entries(contractArtifactPaths)) {
  const resolved = await import.meta.resolve(packagePath);
  const contents = await readFile(new URL(resolved), 'utf8');
  artifactContents[name] = JSON.parse(contents);
  contractArtifacts[name] = { packagePath, resolved, bytes: Buffer.byteLength(contents) };
}

const sourceLockPath = fileURLToPath(contractArtifacts.sourceLock.resolved);
const packageRoot = path.resolve(path.dirname(sourceLockPath), '../..');
const ontologyFoundationModulePath = fileURLToPath(
  await import.meta.resolve('@unson/brainbase-mcp/ontology-foundation')
);
if (!ontologyFoundationModulePath.startsWith(packageRoot + path.sep)) {
  throw new Error('ontology-foundation subpath resolved outside the installed package');
}
if (JUDGMENT_FOUNDATION_CONTRACT_VERSION !== '0.1.0' ||
    judgmentFoundationContract.graphActivation !== 'deferred' ||
    judgmentFoundationContract.canonicalStoreAdoption !== 'future-story-02-plus') {
  throw new Error('ontology-foundation contract manifest is not readable from the public subpath');
}
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const snapshot = (value) => JSON.stringify(value, (key, entry) => (
  entry === undefined ? '__undefined__' : entry
));
function packageRelativeFile(relativePath) {
  const windowsAbsolute = typeof relativePath === 'string' && relativePath.length >= 3 &&
    relativePath[1] === ':' && (relativePath[2] === '/' || relativePath.charCodeAt(2) === 92);
  if (typeof relativePath !== 'string' || relativePath.length === 0 || path.isAbsolute(relativePath) ||
      windowsAbsolute || relativePath.indexOf(String.fromCharCode(92)) !== -1 ||
      relativePath.split('/').includes('..')) {
    throw new Error('contract hash path is not a package-relative file: ' + String(relativePath));
  }
  const resolved = path.resolve(packageRoot, relativePath);
  const packageBoundary = packageRoot + path.sep;
  if (resolved !== packageRoot && !resolved.startsWith(packageBoundary)) {
    throw new Error('contract hash path escapes the package root: ' + relativePath);
  }
  return resolved;
}
async function verifyFileHash(file) {
  const actual = sha256(await readFile(packageRelativeFile(file.path)));
  if (actual !== file.sha256) {
    throw new Error('contract hash mismatch for ' + file.path);
  }
}
const sourceLock = artifactContents.sourceLock;
if (sourceLock.repository !== 'https://github.com/Unson-LLC/brainbase' ||
    !/^[0-9a-f]{40}$/.test(sourceLock.accepted_base_commit)) {
  throw new Error('source-lock immutable source identity is incomplete');
}
if (!Array.isArray(sourceLock.sources) ||
    new Set(sourceLock.sources.map((source) => source.path)).size !== sourceLock.sources.length) {
  throw new Error('source-lock contains duplicate or invalid source paths');
}
for (const source of sourceLock.sources) await verifyFileHash(source);

const digest = artifactContents.digest;
if (!Array.isArray(digest.files)) throw new Error('digest does not contain file hashes');
const digestPaths = digest.files.map((file) => file.path);
if (new Set(digestPaths).size !== digestPaths.length ||
    JSON.stringify(digestPaths) !== JSON.stringify([...digestPaths].sort((left, right) => left.localeCompare(right)))) {
  throw new Error('digest file paths are not unique and canonically ordered');
}
for (const file of digest.files) await verifyFileHash(file);
const canonicalDigest = digest.files.map((file) => (
  file.path + String.fromCharCode(0) + file.sha256 + String.fromCharCode(10)
)).join('');
if (sha256(canonicalDigest) !== digest.digest) {
  throw new Error('digest aggregate does not match its canonical file hashes');
}

const canonicalTaskModulePath = fileURLToPath(import.meta.resolve('@unson/brainbase-mcp/canonical-task-service'));
if (!canonicalTaskModulePath.startsWith(packageRoot + path.sep)) {
  throw new Error('canonical task service subpath resolved outside the installed package');
}
const consumerTasks = new Map();
const consumerRepository = {
  async list() {
    return { items: [...consumerTasks.values()], totalCount: consumerTasks.size };
  },
  async search() {
    return { items: [...consumerTasks.values()], totalCount: consumerTasks.size };
  },
  async get(id) { return consumerTasks.get(id) ?? null; },
  async findByIdempotencyKey(key) {
    return [...consumerTasks.values()].find((task) => task.idempotency_key === key) ?? null;
  },
  async create(input) {
    const task = { ...input, id: 'consumer-task-1', version: 1 };
    consumerTasks.set(task.id, task);
    return task;
  },
  async update(id, patch) {
    const task = { ...consumerTasks.get(id), ...patch };
    consumerTasks.set(id, task);
    return task;
  },
  async delete(id) { consumerTasks.delete(id); }
};
const consumerTaskService = new CanonicalTaskService({
  repository: consumerRepository,
  policy: { authorize() {} },
  baseUrl: 'https://consumer.example.test'
});
const consumerTaskContext = {
  principal: { type: 'person', id: 'consumer-user' },
  authSource: 'bearer',
  idempotencyKey: 'consumer-task-create'
};
const consumerTask = await consumerTaskService.createTask(
  { title: 'consumer subpath task' }, consumerTaskContext
);
const consumerTaskList = await consumerTaskService.listTasks({}, consumerTaskContext);
if (consumerTask.id !== 'consumer-task-1' || consumerTaskList.items.length !== 1) {
  throw new Error('canonical task service consumer fixture did not read back its task');
}

const organizationConnectionModulePath = fileURLToPath(
  import.meta.resolve('@unson/brainbase-mcp/organization-connection')
);
if (!organizationConnectionModulePath.startsWith(packageRoot + path.sep)) {
  throw new Error('organization connection subpath resolved outside the installed package');
}
const organizationStates = new Map();
const organizationStateRepository = {
  async save(record) {
    organizationStates.set(record.stateHash, { record: structuredClone(record) });
  },
  async consume({ stateHash, now }) {
    const entry = organizationStates.get(stateHash);
    if (!entry) return { status: 'missing' };
    if (entry.consumedAt) return { status: 'replayed', record: structuredClone(entry.record) };
    if (Date.parse(now) >= Date.parse(entry.record.expiresAt)) {
      return { status: 'expired', record: structuredClone(entry.record) };
    }
    entry.consumedAt = now;
    return { status: 'consumed', record: structuredClone(entry.record), consumedAt: now };
  }
};
const organizationConnectionService = new OrganizationConnectionService({
  stateRepository: organizationStateRepository,
  providerAdapter: {
    async createAuthorization({ state }) {
      return { authorizationUrl: 'https://consumer.example.test/provider/authorize?state=' + state };
    },
    async exchangeAuthorizationCode() {
      return {
        provider: 'slack',
        connectionId: 'consumer-connection-1',
        status: 'active',
        displayName: 'Consumer workspace',
        scopes: ['channels:read']
      };
    },
    async readConnection() {
      return {
        provider: 'slack',
        connectionId: 'consumer-connection-1',
        status: 'active',
        displayName: 'Consumer workspace',
        scopes: ['channels:read']
      };
    }
  },
  policy: { authorize() {} },
  clock: () => new Date('2026-09-22T00:00:00.000Z')
});
const organizationBinding = { tenantId: 'consumer-tenant', personId: 'consumer-user' };
const organizationStarted = await organizationConnectionService.startAuthorization({
  provider: 'slack',
  binding: organizationBinding,
  intent: { returnRef: 'connections' }
});
const organizationCompleted = await organizationConnectionService.completeAuthorization({
  provider: 'slack',
  binding: organizationBinding,
  state: organizationStarted.state,
  code: 'consumer-authorization-code'
});
const organizationReadback = await organizationConnectionService.readConnection({
  provider: 'slack',
  binding: organizationBinding,
  connectionId: organizationCompleted.connection.connectionId
});
if (organizationReadback?.connectionId !== 'consumer-connection-1' ||
    organizationReadback.status !== 'active') {
  throw new Error('organization connection consumer fixture did not read back its connection');
}
let organizationReplay = 'failed';
try {
  await organizationConnectionService.completeAuthorization({
    provider: 'slack',
    binding: organizationBinding,
    state: organizationStarted.state,
    code: 'consumer-authorization-code'
  });
} catch (error) {
  if (error?.code === 'oauth_state_replayed' && error?.status === 409) organizationReplay = 'passed';
}
if (organizationReplay !== 'passed') throw new Error('organization connection state replay was not rejected');
const organizationConnection = {
  subpathImport: 'passed',
  start: 'passed',
  complete: 'passed',
  readback: 'passed',
  replay: organizationReplay,
  moduleResolution: path.relative(packageRoot, organizationConnectionModulePath).split(path.sep).join('/')
};

const fixture = artifactContents.fixture;
const expectedExecutionOrder = [
  'context.account', 'context.customer', 'judgment.fit', 'resource.scope',
  'execution.proposal', 'execution.outcome', 'evaluation.result'
];
function cloneFixture() {
  return structuredClone(fixture);
}
function expectValidationCode(label, candidate, expectedCode) {
  const before = snapshot(candidate);
  let error;
  try {
    validateJudgmentDAG(candidate);
  } catch (caught) {
    error = caught;
  }
  if (!(error instanceof JudgmentDAGValidationError) || error.code !== expectedCode) {
    throw new Error(label + ' returned ' + (error?.code ?? 'no error') + ', expected ' + expectedCode);
  }
  if (snapshot(candidate) !== before) throw new Error(label + ' mutated its input');
  return error.code;
}
const fixtureBefore = snapshot(fixture);
const fixtureResult = validateJudgmentDAG(fixture);
if (JSON.stringify(fixtureResult.execution_order) !== JSON.stringify(expectedExecutionOrder)) {
  throw new Error('canonical fixture execution order was not read back');
}
if (snapshot(fixture) !== fixtureBefore) throw new Error('valid fixture validation mutated its input');
const reorderedFixture = cloneFixture();
reorderedFixture.nodes.reverse();
reorderedFixture.edges.reverse();
if (JSON.stringify(validateJudgmentDAG(reorderedFixture).execution_order) !== JSON.stringify(expectedExecutionOrder)) {
  throw new Error('canonical fixture execution order is not stable under input ordering');
}
const missingDependency = cloneFixture();
missingDependency.nodes.find((node) => node.id === 'judgment.fit').depends_on = ['context.missing'];
const missingDependencyCode = expectValidationCode('missing dependency', missingDependency, 'missing_dependency');
const cycle = cloneFixture();
cycle.nodes.find((node) => node.id === 'context.account').depends_on = ['context.customer'];
cycle.nodes.find((node) => node.id === 'context.customer').depends_on = ['context.account'];
cycle.edges.push(
  { from: 'context.account', to: 'context.customer', relation: 'depends_on' },
  { from: 'context.customer', to: 'context.account', relation: 'depends_on' }
);
const cycleCode = expectValidationCode('cycle', cycle, 'cycle');
const mirrorMismatch = cloneFixture();
mirrorMismatch.edges.shift();
const mirrorMismatchCode = expectValidationCode('depends_on mirror mismatch', mirrorMismatch, 'invalid_contract');
const scopeBoundary = cloneFixture();
scopeBoundary.nodes.find((node) => node.id === 'context.customer').scope = {
  type: 'project', id: 'project-outside-j0-fixture'
};
const scopeBoundaryCode = expectValidationCode(
  'scope boundary', scopeBoundary, 'scope_boundary_violation'
);
const invalidMetadata = cloneFixture();
invalidMetadata.nodes.find((node) => node.id === 'context.account').authority = {
  owner: { displayName: undefined }
};
const invalidMetadataCode = expectValidationCode('invalid recursive metadata', invalidMetadata, 'invalid_contract');

const runnerNode = (id, nodeType, layer, dependsOn) => ({
  id,
  node_type: nodeType,
  layer,
  scope: { type: 'project', id: 'j0-consumer-smoke' },
  version: '1.0.0',
  description: 'consumer runner node ' + id,
  depends_on: dependsOn,
  input_contract: 'consumer.runner.input.v1',
  output_contract: 'consumer.runner.output.v1',
  runner_type: 'deterministic'
});
const runnerDag = {
  id: 'j0-consumer-smoke-runner',
  version: '2026-08-21.1',
  nodes: [
    runnerNode('context.alpha', 'observation', 'context', []),
    runnerNode('context.zeta', 'observation', 'context', []),
    runnerNode('judgment.answer', 'judgment', 'judgment', ['context.zeta', 'context.alpha'])
  ],
  edges: [
    { from: 'context.alpha', to: 'judgment.answer', relation: 'depends_on' },
    { from: 'context.zeta', to: 'judgment.answer', relation: 'depends_on' }
  ]
};
const runnerRecord = await executeJudgmentDAG({
  run_id: 'consumer-smoke-run',
  dag: runnerDag,
  input: { source: 'consumer' },
  runners: {
    deterministic: {
      version: 'consumer-deterministic-v1',
      run: ({ node }) => ({
        node_id: node.id,
        source: 'consumer'
      })
    }
  }
});
function isDeeplyFrozen(value, seen = new Set()) {
  if (value === null || typeof value !== 'object' || seen.has(value)) return true;
  seen.add(value);
  return Object.isFrozen(value) && Object.values(value).every((child) => isDeeplyFrozen(child, seen));
}
if (!isDeeplyFrozen(runnerRecord)) throw new Error('executeJudgmentDAG did not return an immutable record');
const runnerAnswer = runnerRecord.nodes.find((node) => node.node_id === 'judgment.answer');
const expectedRunnerDependencyOutputs = [
  { node_id: 'context.alpha', output: { node_id: 'context.alpha', source: 'consumer' } },
  { node_id: 'context.zeta', output: { node_id: 'context.zeta', source: 'consumer' } }
];
if (JSON.stringify(runnerRecord.execution_order) !== JSON.stringify([
  'context.alpha', 'context.zeta', 'judgment.answer'
])) {
  throw new Error('executeJudgmentDAG did not preserve stable consumer execution order');
}
if (JSON.stringify(runnerRecord.runner_versions) !== JSON.stringify([
  { runner_type: 'deterministic', version: 'consumer-deterministic-v1' }
])) {
  throw new Error('executeJudgmentDAG did not read back the deterministic runner version');
}
if (JSON.stringify(runnerAnswer?.dependency_outputs) !== JSON.stringify(expectedRunnerDependencyOutputs)) {
  throw new Error('executeJudgmentDAG did not expose stable direct dependency outputs');
}
const expectedRunnerNodeRecords = [
  {
    node_id: 'context.alpha',
    runner_type: 'deterministic',
    runner_version: 'consumer-deterministic-v1',
    input_contract: 'consumer.runner.input.v1',
    output_contract: 'consumer.runner.output.v1',
    input: { source: 'consumer' },
    dependency_outputs: [],
    output: { node_id: 'context.alpha', source: 'consumer' }
  },
  {
    node_id: 'context.zeta',
    runner_type: 'deterministic',
    runner_version: 'consumer-deterministic-v1',
    input_contract: 'consumer.runner.input.v1',
    output_contract: 'consumer.runner.output.v1',
    input: { source: 'consumer' },
    dependency_outputs: [],
    output: { node_id: 'context.zeta', source: 'consumer' }
  },
  {
    node_id: 'judgment.answer',
    runner_type: 'deterministic',
    runner_version: 'consumer-deterministic-v1',
    input_contract: 'consumer.runner.input.v1',
    output_contract: 'consumer.runner.output.v1',
    input: { source: 'consumer' },
    dependency_outputs: expectedRunnerDependencyOutputs,
    output: { node_id: 'judgment.answer', source: 'consumer' }
  }
];
if (JSON.stringify(runnerRecord.nodes) !== JSON.stringify(expectedRunnerNodeRecords)) {
  throw new Error('executeJudgmentDAG did not preserve exact node record contracts and inputs');
}

const runArtifactRoot = await mkdtemp(path.join(tmpdir(), 'brainbase-j0-run-artifact-'));
const consumerRoot = path.dirname(fileURLToPath(import.meta.url));
const installedPackageRoot = path.join(consumerRoot, 'node_modules/@unson/brainbase-mcp');
const freshSaverPath = path.join(consumerRoot, 'fresh-run-artifact-saver.mjs');
const freshLoaderPath = path.join(consumerRoot, 'fresh-run-artifact-loader.mjs');
const runRecordInputPath = path.join(consumerRoot, 'fresh-run-artifact-record.json');
let runArtifact;
let replayEvaluation;
try {
  const saverSource = [
    "import { readFile } from 'node:fs/promises';",
    "import { fileURLToPath } from 'node:url';",
    "import { saveJudgmentDAGRunArtifact } from '@unson/brainbase-mcp/judgment-dag';",
    "const [root, recordPath] = process.argv.slice(2);",
    "const record = JSON.parse(await readFile(recordPath, 'utf8'));",
    "const receipt = await saveJudgmentDAGRunArtifact({ root, record });",
    "const modulePath = fileURLToPath(import.meta.resolve('@unson/brainbase-mcp/judgment-dag'));",
    "process.stdout.write(JSON.stringify({ receipt, modulePath }));"
  ].join('\\n');
  const loaderSource = [
    "import { fileURLToPath } from 'node:url';",
    "import { loadJudgmentDAGRunArtifact } from '@unson/brainbase-mcp/judgment-dag';",
    "const [root, artifact_id] = process.argv.slice(2);",
    "const record = await loadJudgmentDAGRunArtifact({ root, artifact_id });",
    "const isDeeplyFrozen = (value, seen = new Set()) => {",
    "  if (value === null || typeof value !== 'object' || seen.has(value)) return true;",
    "  seen.add(value);",
    "  return Object.isFrozen(value) && Object.values(value).every((child) => isDeeplyFrozen(child, seen));",
    "};",
    "const modulePath = fileURLToPath(import.meta.resolve('@unson/brainbase-mcp/judgment-dag'));",
    "process.stdout.write(JSON.stringify({ record, immutable: isDeeplyFrozen(record), runnerInvocations: 0, modulePath }));"
  ].join('\\n');
  await writeFile(runRecordInputPath, JSON.stringify(runnerRecord));
  await writeFile(freshSaverPath, saverSource);
  await writeFile(freshLoaderPath, loaderSource);
  const freshSaveProcess = spawnSync(process.execPath, [freshSaverPath, runArtifactRoot, runRecordInputPath], {
    cwd: path.dirname(fileURLToPath(import.meta.url)),
    encoding: 'utf8',
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (freshSaveProcess.error || freshSaveProcess.status !== 0) {
    throw new Error([
      freshSaveProcess.error?.message ?? 'fresh artifact saver failed with exit ' + String(freshSaveProcess.status),
      freshSaveProcess.stdout,
      freshSaveProcess.stderr
    ].filter(Boolean).join('\\n'));
  }
  const saved = JSON.parse(freshSaveProcess.stdout);
  const receipt = saved.receipt;
  const freshProcess = spawnSync(process.execPath, [freshLoaderPath, runArtifactRoot, receipt.artifact_id], {
    cwd: path.dirname(fileURLToPath(import.meta.url)),
    encoding: 'utf8',
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (freshProcess.error || freshProcess.status !== 0) {
    throw new Error([
      freshProcess.error?.message ?? 'fresh artifact loader failed with exit ' + String(freshProcess.status),
      freshProcess.stdout,
      freshProcess.stderr
    ].filter(Boolean).join('\\n'));
  }
  const reloaded = JSON.parse(freshProcess.stdout);
  const installedPackageBoundary = path.resolve(installedPackageRoot) + path.sep;
  for (const [label, modulePath] of [['saver', saved.modulePath], ['loader', reloaded.modulePath]]) {
    if (typeof modulePath !== 'string' || !path.resolve(modulePath).startsWith(installedPackageBoundary)) {
      throw new Error(label + ' resolved Judgment DAG outside the fresh tarball installation');
    }
  }
  if (!isDeepStrictEqual(reloaded.record, runnerRecord)) {
    throw new Error('fresh process did not reload the exact run record');
  }
  if (reloaded.immutable !== true || reloaded.runnerInvocations !== 0) {
    throw new Error('fresh process reload did not preserve immutability without runner execution');
  }
  runArtifact = {
    artifactId: receipt.artifact_id,
    artifactVersion: receipt.artifact_version,
    saveStatus: receipt.status,
    saveProcessExited: true,
    freshProcessReload: 'passed',
    immutable: reloaded.immutable,
    runnerInvocations: reloaded.runnerInvocations,
    moduleResolution: {
      saver: path.relative(consumerRoot, saved.modulePath).split(path.sep).join('/'),
      loader: path.relative(consumerRoot, reloaded.modulePath).split(path.sep).join('/')
    }
  };

  const historicalReplay = await replayJudgmentDAGRun({
    source: { artifact_id: receipt.artifact_id, record: reloaded.record },
    replay_run_id: 'consumer-smoke-historical-replay',
    mode: 'historical',
    runners: {
      deterministic: {
        version: 'consumer-deterministic-v1',
        run: ({ node }) => ({ node_id: node.id, source: 'consumer' })
      }
    }
  });
  const candidateDag = structuredClone(runnerDag);
  candidateDag.version = '2026-08-21.2';
  for (const node of candidateDag.nodes) node.version = '2.0.0';
  const candidateReplay = await replayJudgmentDAGRun({
    source: { artifact_id: receipt.artifact_id, record: reloaded.record },
    replay_run_id: 'consumer-smoke-candidate-replay',
    mode: 'candidate',
    candidate_dag: candidateDag,
    runners: {
      deterministic: {
        version: 'consumer-deterministic-v2',
        run: ({ node }) => ({ node_id: node.id, source: 'consumer' })
      }
    }
  });
  const candidateReceipt = await saveJudgmentDAGRunArtifact({
    root: runArtifactRoot,
    record: candidateReplay.record
  });
  const baselineOutcome = createJudgmentDAGOutcomeAttachment({
    run_artifact_id: receipt.artifact_id,
    record: reloaded.record,
    observations: [{ metric_id: 'quality', scope: 'run', value: 60 }]
  });
  const candidateOutcome = createJudgmentDAGOutcomeAttachment({
    run_artifact_id: candidateReceipt.artifact_id,
    record: candidateReplay.record,
    observations: [{ metric_id: 'quality', scope: 'run', value: 80 }]
  });
  const eventSet = createJudgmentDAGEvaluationEventSet({
    events: [{
      event_id: 'consumer-smoke-event',
      baseline: {
        artifact_id: receipt.artifact_id,
        record: reloaded.record,
        outcome: baselineOutcome
      },
      candidate: {
        artifact_id: candidateReceipt.artifact_id,
        record: candidateReplay.record,
        outcome: candidateOutcome
      }
    }]
  });
  const comparison = evaluateJudgmentDAGVersions({
    event_set: eventSet,
    criterion: {
      criterion_id: 'consumer-quality',
      goal: 'increase consumer smoke quality',
      metric_id: 'quality',
      scoring: { kind: 'numeric', direction: 'higher_is_better' }
    }
  });
  if (!isDeepStrictEqual(historicalReplay.record.input, runnerRecord.input) ||
      !isDeepStrictEqual(candidateReplay.record.input, runnerRecord.input)) {
    throw new Error('R1 replay did not preserve the recorded consumer context');
  }
  if (!isDeepStrictEqual(comparison.overall, {
    baseline: 60, candidate: 80, delta: 20, event_count: 1
  })) {
    throw new Error('R1 installed-package evaluation returned an unexpected comparison');
  }
  replayEvaluation = {
    historicalReplay: 'passed',
    candidateReplay: 'passed',
    recordedContext: candidateReplay.record.input,
    outcomeAttachmentIds: [baselineOutcome.attachment_id, candidateOutcome.attachment_id],
    eventSetId: eventSet.event_set_id,
    comparison: comparison.overall,
    immutable: isDeeplyFrozen(historicalReplay) && isDeeplyFrozen(candidateReplay) &&
      isDeeplyFrozen(eventSet) && isDeeplyFrozen(comparison)
  };
} finally {
  await rm(freshSaverPath, { force: true });
  await rm(freshLoaderPath, { force: true });
  await rm(runRecordInputPath, { force: true });
  await rm(runArtifactRoot, { recursive: true, force: true });
}

const [serverEntrypoint, dataDir] = process.argv.slice(2);
for (const forbiddenName of ['NODE_OPTIONS', 'NODE_PATH', 'HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY']) {
  if (process.env[forbiddenName]) throw new Error(\`consumer environment leaked \${forbiddenName}\`);
}
if (process.env.NPM_CONFIG_REGISTRY !== 'https://registry.npmjs.org/') {
  throw new Error('consumer environment did not force the public npm registry');
}
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverEntrypoint],
  env: { ...process.env, BRAINBASE_PERSONAL_OS_DIR: dataDir },
  stderr: 'pipe'
});
const client = new Client({ name: 'brainbase-release-consumer-smoke', version: '1.0.0' });
try {
  await client.connect(transport);
  const result = await client.listTools();
  if (!Array.isArray(result.tools) || result.tools.length === 0) {
    throw new Error('tools/list returned no tools');
  }
  const toolNames = new Set(result.tools.map(tool => tool.name));
  for (const name of ['brainbase_knowledge_event_record', 'brainbase_knowledge_retrieve', 'list_my_tasks']) {
    assert.ok(toolNames.has(name), 'brainbase-mcp tools/list omitted ' + name);
    const call = await client.callTool({ name, arguments: {} });
    assert.ok(!call.isError);
    assert.equal(JSON.parse(call.content[0].text).status, 'unavailable');
  }
  const contextResult = await client.callTool({ name: 'get_context', arguments: { dataDir } });
  if (contextResult.isError) throw new Error('get_context returned an MCP tool error');
  const contextText = contextResult.content
    .filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('');
  const context = JSON.parse(contextText);
  const projectReadback = context.projects?.some((project) => project.name === 'Atlas');
  const relationshipReadback = context.relationships?.some((relationship) => relationship.person === '田中');
  const decisionReadback = context.decisions?.some((decision) => decision.decision === '正規エンティティ同士をIDで接続する');
  if (!projectReadback || !relationshipReadback || !decisionReadback) {
    throw new Error('get_context did not read back the seeded Atlas, 田中, and decision principle facts');
  }
  process.stdout.write(JSON.stringify({
    authToolCases: cases.length,
    toolCount: result.tools.length,
    toolNames: result.tools.map((tool) => tool.name),
    contextReadback: { project: 'Atlas', relationship: '田中', decisionPrinciple: '正規エンティティ同士をIDで接続する' },
    legacyDeepImport: 'passed',
    ontologyFoundation: {
      subpathImport: 'passed',
      moduleResolution: path.relative(packageRoot, ontologyFoundationModulePath).split(path.sep).join('/')
    },
    contractArtifacts: Object.fromEntries(Object.keys(contractArtifacts).map((name) => [name, 'passed'])),
    judgmentDag: {
      canonicalTask: {
        subpathImport: 'passed',
        create: 'passed',
        list: 'passed',
        moduleResolution: path.relative(packageRoot, canonicalTaskModulePath).split(path.sep).join('/')
      },
      organizationConnection,
      contractVerification: {
        sourceLockSources: sourceLock.sources.length,
        digestFiles: digest.files.length,
        aggregateDigest: digest.digest
      },
      executionOrder: fixtureResult.execution_order,
      negativeBoundaries: {
        missing_dependency: { status: 'passed', errorCode: missingDependencyCode },
        cycle: { status: 'passed', errorCode: cycleCode },
        mirror_mismatch: { status: 'passed', errorCode: mirrorMismatchCode },
        scope_boundary_violation: { status: 'passed', errorCode: scopeBoundaryCode },
        invalid_contract: { status: 'passed', errorCode: invalidMetadataCode }
      },
      runnerExecution: {
        executionOrder: runnerRecord.execution_order,
        runnerVersions: runnerRecord.runner_versions,
        nodeRecords: runnerRecord.nodes,
        directDependencyOutputs: runnerAnswer?.dependency_outputs ?? [],
        immutable: isDeeplyFrozen(runnerRecord)
      },
      runArtifact,
      replayEvaluation
    }
  }));
} finally {
  await client.close();
}
`;
}

function packageBinTarget(manifest, installedPackageRoot, name) {
  const target = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[name];
  if (typeof target !== 'string') throw new Error(`installed Brainbase package does not define the ${name} bin`);
  const resolved = path.resolve(installedPackageRoot, target);
  const packageBoundary = `${path.resolve(installedPackageRoot)}${path.sep}`;
  if (!resolved.startsWith(packageBoundary)) throw new Error(`installed Brainbase ${name} bin escapes the package root`);
  return { resolved, target: target.replaceAll('\\', '/') };
}

function isolatedConsumerEnvironment(environment, consumerRoot) {
  const systemPaths = process.platform === 'win32'
    ? [path.dirname(process.execPath), path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')]
    : [path.dirname(process.execPath), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin'];
  return {
    ...credentialFreeEnvironment(environment),
    HOME: consumerRoot,
    USERPROFILE: consumerRoot,
    TMPDIR: path.join(consumerRoot, 'tmp'),
    TEMP: path.join(consumerRoot, 'tmp'),
    TMP: path.join(consumerRoot, 'tmp'),
    PATH: [path.join(consumerRoot, 'node_modules', '.bin'), ...systemPaths].join(path.delimiter),
    NPM_CONFIG_USERCONFIG: path.join(consumerRoot, 'user-npmrc'),
    NPM_CONFIG_GLOBALCONFIG: path.join(consumerRoot, 'global-npmrc'),
    // Share downloads only within one Vitest run. Standalone smoke stays isolated.
    NPM_CONFIG_CACHE: path.join(environment.BRAINBASE_TEST_FIXTURE_ROOT || consumerRoot, 'npm-cache'),
    // Keep both retries inside the consumer test deadline during registry stalls.
    NPM_CONFIG_FETCH_RETRY_MINTIMEOUT: '1000',
    NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT: '5000',
    // Limit registry connections per install when smoke suites run in parallel.
    NPM_CONFIG_MAXSOCKETS: '4',
    NPM_CONFIG_REGISTRY: 'https://registry.npmjs.org/'
  };
}

function resolveNpmEntrypoint(environment) {
  const executableDirectory = path.dirname(process.execPath);
  const launcherCandidates = [
    environment.npm_execpath,
    path.join(executableDirectory, 'npm'),
    path.join(executableDirectory, 'npm.cmd'),
    ...(process.platform === 'win32'
      ? [path.join(executableDirectory, 'node_modules', 'npm', 'bin', 'npm-cli.js')]
      : ['/usr/local/bin/npm', '/opt/homebrew/bin/npm', '/usr/bin/npm'])
  ].filter((candidate) => typeof candidate === 'string' && path.isAbsolute(candidate));
  const cliCandidates = launcherCandidates.flatMap((launcher) => {
    const resolved = existsSync(launcher) ? realpathSync(launcher) : launcher;
    return [
      resolved,
      path.join(path.dirname(launcher), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      path.resolve(path.dirname(launcher), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
    ];
  });
  const npmEntrypoint = cliCandidates.find((candidate) => (
    path.basename(candidate).toLowerCase() === 'npm-cli.js' && existsSync(candidate)
  ));
  if (!npmEntrypoint) {
    throw new Error('consumer smoke could not resolve npm-cli.js from Node or the system npm installation');
  }
  return npmEntrypoint;
}

// On busy runners the default 250ms can expire for every registry address
// before a TCP connection succeeds. Keep npm's overall fetch deadline intact.
export function npmRegistryEnvironment(env) {
  const flag = '--network-family-autoselection-attempt-timeout';
  if (!process.allowedNodeEnvironmentFlags.has(flag) || env.NODE_OPTIONS?.includes(flag)) return env;
  return { ...env, NODE_OPTIONS: [env.NODE_OPTIONS, flag + '=1500'].filter(Boolean).join(' ') };
}

function installTarball(tarballPath, consumerRoot, environment) {
  const npmEntrypoint = resolveNpmEntrypoint(environment);
  run(process.execPath, [
    npmEntrypoint,
    'install', '--prefer-offline', '--ignore-scripts', '--no-audit', '--no-fund', tarballPath
  ], consumerRoot, npmRegistryEnvironment(environment));
}

export async function runConsumerSmoke(tarballPath, options = {}) {
  const absoluteTarball = path.resolve(tarballPath);
  const consumerRoot = await mkdtemp(path.join(tmpdir(), 'brainbase-npm-consumer-'));
  try {
    const npmUserConfig = path.join(consumerRoot, 'user-npmrc');
    const npmGlobalConfig = path.join(consumerRoot, 'global-npmrc');
    await mkdir(path.join(consumerRoot, 'tmp'));
    await writeFile(npmUserConfig, '');
    await writeFile(npmGlobalConfig, '');
    const environment = isolatedConsumerEnvironment(options.environment ?? process.env, consumerRoot);
    await writeFile(path.join(consumerRoot, 'package.json'), `${JSON.stringify({
      name: 'brainbase-release-consumer-smoke',
      version: '1.0.0',
      private: true,
      type: 'module'
    }, null, 2)}\n`);
    installTarball(absoluteTarball, consumerRoot, environment);

    const installedPackageRoot = path.join(consumerRoot, 'node_modules/@unson/brainbase-mcp');
    const manifest = JSON.parse(await readFile(path.join(installedPackageRoot, 'package.json'), 'utf8'));
    await access(path.join(installedPackageRoot, 'dist'));
    await access(path.join(installedPackageRoot, 'dist/judgment-dag.js'));
    await access(path.join(installedPackageRoot, 'dist/judgment-dag.d.ts'));
    await access(path.join(installedPackageRoot, 'contracts/judgment-dag/schema.json'));
    await access(path.join(installedPackageRoot, 'src')).then(
      () => { throw new Error('installed Brainbase package unexpectedly contains repository source files'); },
      () => undefined
    );
    const brainbase = packageBinTarget(manifest, installedPackageRoot, 'brainbase');
    const brainbaseMcp = packageBinTarget(manifest, installedPackageRoot, 'brainbase-mcp');
    const dataDir = path.join(consumerRoot, 'personal-os');

    const help = run(process.execPath, [brainbase.resolved, '--help'], consumerRoot, environment);
    assertIncludes(help, 'brainbase onboard:start', 'brainbase --help');
    const start = run(process.execPath, [brainbase.resolved, 'onboard:start', '--target', 'codex', '--dir', dataDir, '--format', 'json'], consumerRoot, environment);
    const startResult = JSON.parse(start);
    if (!startResult.initialized) throw new Error('brainbase onboard:start did not initialize the consumer data directory');
    const seed = run(process.execPath, [brainbase.resolved,
      'onboard:seed', '--dir', dataDir,
      '--name', 'Release Consumer',
      '--value', '正規Graphを先に確認する',
      '--project', 'Atlas',
      '--decision-principle', '正規エンティティ同士をIDで接続する',
      '--relationship', '田中|最終判断者|Atlas導入の判断を担当'
    ], consumerRoot, environment);
    assertIncludes(seed, 'Brainbaseへ保存しました', 'brainbase onboard:seed');
    const doctor = JSON.parse(run(process.execPath, [brainbase.resolved, 'doctor', '--dir', dataDir], consumerRoot, environment));
    if (doctor.localBackend?.connected !== true || doctor.valueDemo?.ready !== true) {
      throw new Error('brainbase doctor did not report the seeded consumer data as ready');
    }

    const probePath = path.join(consumerRoot, 'mcp-tools-list.mjs');
    const hostToolContract = JSON.parse(await readFile(
      new URL('../tests/fixtures/brainbase-unson-http-tool-contract.json', import.meta.url), 'utf8'
    ));
    await writeFile(probePath, consumerProbeSource(hostToolContract));
    const mcp = JSON.parse(run(process.execPath, [probePath, brainbaseMcp.resolved, dataDir], consumerRoot, environment));
    if (!mcp.toolNames.includes('get_context')) throw new Error('brainbase-mcp tools/list omitted get_context');
    if (!mcp.contextReadback) throw new Error('brainbase-mcp get_context readback was not verified');
    if (mcp.legacyDeepImport !== 'passed') throw new Error('legacy dist/ontology.js deep import was not verified');
    if (!CONTRACT_ARTIFACT_NAMES.every((name) => mcp.contractArtifacts?.[name] === 'passed')) {
      throw new Error('all Judgment DAG contract artifacts were not read through package subpaths');
    }

    return {
      packageName: manifest.name,
      version: manifest.version,
      consumerRoot,
      cli: { help: 'passed', start: 'passed', seed: 'passed', doctor: 'passed' },
      mcp: { toolsList: 'passed', contextReadback: 'passed', toolCount: mcp.toolCount, authToolCases: mcp.authToolCases },
      ontologyFoundation: mcp.ontologyFoundation,
      judgmentDag: {
        canonicalTask: mcp.judgmentDag.canonicalTask,
        subpathImport: 'passed',
        legacyDeepImport: mcp.legacyDeepImport,
        contractArtifacts: Object.fromEntries(CONTRACT_ARTIFACT_NAMES.map((name) => [name, mcp.contractArtifacts[name]])),
        ...mcp.judgmentDag
      },
      runtime: { command: process.execPath, cliTarget: brainbase.target, mcpTarget: brainbaseMcp.target }
    };
  } finally {
    await rm(consumerRoot, { recursive: true, force: true });
  }
}

function isDirectInvocation() {
  return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

if (isDirectInvocation()) {
  const tarballPath = process.argv[2];
  if (!tarballPath) {
    console.error('Usage: npm-consumer-smoke.mjs <release-tarball.tgz>');
    process.exitCode = 1;
  } else {
    runConsumerSmoke(tarballPath)
      .then((result) => process.stdout.write(`${JSON.stringify(result)}\n`))
      .catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      });
  }
}
