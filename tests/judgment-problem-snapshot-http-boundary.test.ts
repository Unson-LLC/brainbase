import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  JUDGMENT_PROBLEM_SNAPSHOT_VERSION,
  type JudgmentProblemReference,
  type JudgmentProblemReferenceProvider,
  type JudgmentProblemSnapshot,
} from '../src/judgment-problem-snapshot.js';
import {
  createJudgmentProblemSnapshotHttpHandler,
  type JudgmentProblemSnapshotHttpOptions,
  type TrustedJudgmentProblemSnapshotRequestContext,
} from '../src/judgment-problem-snapshot-http.js';

// Boundary cases for optional fields that are absent: optional reference fields
// in the snapshot, optional request context fields, and optional request
// properties. Requests and responses are in-memory stubs (no sockets); the
// snapshot store writes only to a throwaway temporary directory.

const directories: string[] = [];

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'brainbase-problem-snapshot-http-boundary-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const KINDS = ['objective', 'criterion', 'observation', 'model', 'constraint', 'authority', 'resource', 'deadline'] as const;
const VERIFIED: TrustedJudgmentProblemSnapshotRequestContext = { principal: 'owner-a', verifiedMutationOrigin: 'https://host.example.test' };

function minimalReferences(extra: Record<string, unknown> = {}): JudgmentProblemReference[] {
  return KINDS.map((kind, index) => ({
    kind,
    id: `${kind}-a`,
    revision: '1',
    digest: `sha256:${(index + 1).toString(16).padStart(2, '0').repeat(32)}` as `sha256:${string}`,
    scope: { type: 'project', id: 'scope-a' },
    valid_from: '2026-01-01T00:00:00.000Z',
    ...extra,
  }) as JudgmentProblemReference);
}

function snapshot(overrides: Partial<JudgmentProblemSnapshot> = {}): JudgmentProblemSnapshot {
  return {
    snapshot_version: JUDGMENT_PROBLEM_SNAPSHOT_VERSION,
    problem_id: 'problem-boundary',
    revision: '1',
    question: 'Which plan should run?',
    owner_scope: { type: 'project', id: 'scope-a' },
    references: minimalReferences(),
    read_policy: { ownerId: 'owner-a', visibility: 'private', readerIds: [], writerIds: [] },
    execution_permission: 'none',
    created_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const resolvedReferences: JudgmentProblemReferenceProvider = {
  resolve: ({ reference }) => ({ status: 'resolved', digest: reference.digest }),
};

interface StubRequestInit {
  method?: string;
  url?: string;
  body?: string;
}

function stubRequest(init: StubRequestInit): IncomingMessage {
  const chunks = init.body === undefined ? [] : [Buffer.from(init.body, 'utf8')];
  const stream = Readable.from(chunks) as unknown as IncomingMessage;
  Object.assign(stream, {
    method: init.method,
    url: init.url,
    headers: init.body === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(init.body)) },
  });
  return stream;
}

interface CapturedResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string | undefined;
  json(): any;
}

function stubResponse(): { response: ServerResponse; captured: CapturedResponse } {
  const captured: CapturedResponse = {
    statusCode: 200,
    headers: {},
    body: undefined,
    json() {
      return JSON.parse(captured.body ?? 'null');
    },
  };
  const response = {
    headersSent: false,
    set statusCode(value: number) {
      captured.statusCode = value;
    },
    get statusCode() {
      return captured.statusCode;
    },
    setHeader(name: string, value: string) {
      captured.headers[name.toLowerCase()] = value;
    },
    end(body?: string) {
      captured.body = body;
      (response as { headersSent: boolean }).headersSent = true;
    },
  };
  return { response: response as unknown as ServerResponse, captured };
}

function makeHandler(options: Partial<JudgmentProblemSnapshotHttpOptions> & { root: string }) {
  return createJudgmentProblemSnapshotHttpHandler({
    providerFactory: () => ({ referenceProvider: resolvedReferences }),
    ...options,
  });
}

async function call(
  handler: ReturnType<typeof makeHandler>,
  init: StubRequestInit,
  context: TrustedJudgmentProblemSnapshotRequestContext | null = VERIFIED,
): Promise<{ handled: boolean; captured: CapturedResponse }> {
  const { response, captured } = stubResponse();
  const handled = await handler(stubRequest(init), response, context);
  return { handled, captured };
}

const save = (handler: ReturnType<typeof makeHandler>, body: unknown, context?: TrustedJudgmentProblemSnapshotRequestContext | null) =>
  call(handler, { method: 'POST', url: '/judgment-problem-snapshots', body: typeof body === 'string' ? body : JSON.stringify(body) }, context);

const read = (handler: ReturnType<typeof makeHandler>, snapshotId: string) =>
  call(handler, { method: 'GET', url: `/judgment-problem-snapshots/${encodeURIComponent(snapshotId)}` });

describe('judgment problem snapshot HTTP handler: optional snapshot fields absent', () => {
  it('saves references without valid_to, measurement or evidence and answers with an exact receipt envelope', async () => {
    const handler = makeHandler({ root: await tempDir() });
    const { handled, captured } = await save(handler, { snapshot: snapshot() });

    expect(handled).toBe(true);
    expect(captured.statusCode).toBe(201);
    expect(captured.headers['content-type']).toBe('application/json');
    const body = captured.json();
    expect(Object.keys(body).sort()).toEqual(['action', 'result']);
    expect(body.action).toBe('save');
    expect(Object.keys(body.result).sort()).toEqual(['problem_id', 'revision', 'snapshot_id', 'snapshot_version', 'status']);
    expect(body.result).toMatchObject({
      problem_id: 'problem-boundary',
      revision: '1',
      snapshot_version: JUDGMENT_PROBLEM_SNAPSHOT_VERSION,
      status: 'created',
    });
    expect(body.result.snapshot_id).toMatch(/^sha256:[0-9a-f]{64}$/u);
  });

  it('reads back a snapshot whose references keep only the required keys, with no null placeholders', async () => {
    const handler = makeHandler({ root: await tempDir() });
    const snapshotId = (await save(handler, { snapshot: snapshot() })).captured.json().result.snapshot_id;

    const { captured } = await read(handler, snapshotId);
    expect(captured.statusCode).toBe(200);
    const body = captured.json();
    expect(Object.keys(body).sort()).toEqual(['action', 'result', 'snapshotId']);
    expect(body.action).toBe('read');
    expect(body.snapshotId).toBe(snapshotId);
    expect(Object.keys(body.result).sort()).toEqual([
      'created_at', 'execution_permission', 'owner_scope', 'problem_id', 'question',
      'read_policy', 'references', 'revision', 'snapshot_version',
    ]);
    expect(body.result.references).toHaveLength(KINDS.length);
    for (const reference of body.result.references) {
      expect(Object.keys(reference).sort()).toEqual(['digest', 'id', 'kind', 'revision', 'scope', 'valid_from']);
      expect(reference).not.toHaveProperty('valid_to');
      expect(reference).not.toHaveProperty('measurement');
      expect(reference).not.toHaveProperty('evidence');
    }
    expect(body.result.read_policy).toEqual({ ownerId: 'owner-a', visibility: 'private', readerIds: [], writerIds: [] });
  });

  it('treats valid_to: null the same as an absent valid_to (same id, existing receipt, no key on read)', async () => {
    const handler = makeHandler({ root: await tempDir() });
    const first = (await save(handler, { snapshot: snapshot() })).captured.json().result;

    const withNull = await save(handler, { snapshot: snapshot({ references: minimalReferences({ valid_to: null }) }) });
    expect(withNull.captured.statusCode).toBe(200);
    expect(withNull.captured.json()).toEqual({
      action: 'save',
      result: { ...first, status: 'existing' },
    });

    const readBack = (await read(handler, first.snapshot_id)).captured.json();
    for (const reference of readBack.result.references) expect(reference).not.toHaveProperty('valid_to');
  });

  it('does not treat a present valid_to as equivalent to an absent one: same problem revision conflicts with 409', async () => {
    const handler = makeHandler({ root: await tempDir() });
    expect((await save(handler, { snapshot: snapshot() })).captured.statusCode).toBe(201);

    const bounded = await save(handler, {
      snapshot: snapshot({ references: minimalReferences({ valid_to: '2026-12-31T00:00:00.000Z' }) }),
    });
    expect(bounded.captured.statusCode).toBe(409);
    const body = bounded.captured.json();
    expect(Object.keys(body)).toEqual(['error']);
    expect(Object.keys(body.error).sort()).toEqual(['code', 'message']);
    expect(body.error.code).toBe('conflict');
  });

  it('answers 400 invalid_request with only the error envelope when a required snapshot field is missing, and stores nothing', async () => {
    const root = await tempDir();
    const handler = makeHandler({ root });
    const { question: _omitted, ...withoutQuestion } = snapshot();

    const { captured } = await save(handler, { snapshot: withoutQuestion });
    expect(captured.statusCode).toBe(400);
    expect(captured.headers['content-type']).toBe('application/json');
    expect(captured.json()).toEqual({ error: { code: 'invalid_request', message: 'snapshot shape or version is invalid' } });
    expect(await readdir(root)).toEqual([]);
  });
});

describe('judgment problem snapshot HTTP handler: missing request body parts', () => {
  it.each([
    ['an empty body', undefined, 'Request body must be a JSON object'],
    ['an object without snapshot', '{}', 'Request body must contain only snapshot'],
    ['a null snapshot', '{"snapshot":null}', 'snapshot must be a JSON object'],
    ['an array body', '[]', 'Request body must be a JSON object'],
  ])('rejects %s with 400 before consulting providers or mutation verification', async (_label, body, message) => {
    const providerFactory = vi.fn(() => ({ referenceProvider: resolvedReferences }));
    const verifyMutationRequest = vi.fn(() => true);
    const handler = makeHandler({ root: await tempDir(), providerFactory, verifyMutationRequest });

    // No verifiedMutationOrigin: body validation must still win over the 403 path.
    const { captured } = await call(handler, { method: 'POST', url: '/judgment-problem-snapshots', body }, { principal: 'owner-a' });
    expect(captured.statusCode).toBe(400);
    expect(captured.json()).toEqual({ error: { code: 'invalid_request', message } });
    expect(providerFactory).not.toHaveBeenCalled();
    expect(verifyMutationRequest).not.toHaveBeenCalled();
  });
});

describe('judgment problem snapshot HTTP handler: optional context and request properties absent', () => {
  it('refuses a whitespace-only verifiedMutationOrigin when no verifier is configured', async () => {
    const handler = makeHandler({ root: await tempDir() });
    const { captured } = await save(handler, { snapshot: snapshot() }, { principal: 'owner-a', verifiedMutationOrigin: '   ' });
    expect(captured.statusCode).toBe(403);
    expect(captured.json()).toEqual({ error: { code: 'mutation_origin_unverified', message: 'Mutation origin could not be verified' } });
  });

  it.each([
    ['a truthy non-true value', () => 'yes' as unknown as boolean],
    ['a thrown error', () => { throw new Error('verifier failed'); }],
  ])('refuses when the verifier returns %s instead of true', async (_label, verifyMutationRequest) => {
    const handler = makeHandler({ root: await tempDir(), verifyMutationRequest });
    const { captured } = await save(handler, { snapshot: snapshot() }, { principal: 'owner-a' });
    expect(captured.statusCode).toBe(403);
    expect(captured.json().error.code).toBe('mutation_origin_unverified');
  });

  it('treats a missing request method as GET (405 with Allow: POST on the save route)', async () => {
    const handler = makeHandler({ root: await tempDir() });
    const { handled, captured } = await call(handler, { url: '/judgment-problem-snapshots' });
    expect(handled).toBe(true);
    expect(captured.statusCode).toBe(405);
    expect(captured.headers.allow).toBe('POST');
    expect(captured.json().error.code).toBe('method_not_allowed');
  });

  it('treats a missing request url as "/" and leaves it to the host without writing a response', async () => {
    const handler = makeHandler({ root: await tempDir() });
    const { handled, captured } = await call(handler, { method: 'GET' });
    expect(handled).toBe(false);
    expect(captured.body).toBeUndefined();
  });
});
