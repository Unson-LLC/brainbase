import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalEdgeId } from '../src/canonical-graph.js';
import { GRAPH_CORRECTIONS_FILE, graphRecordDigest } from '../src/graph-corrections.js';
import { createGraphWebHttpHandler } from '../src/graph-web-http.js';
import type { CanonicalEdge, CoreRelation } from '../src/types.js';
import { EDGES, ENTITIES, FIXTURE_NOW, writeGraphV2 } from './graph-web-fixture.js';

/**
 * Boundary: a Graph v2 whose relation points to an entity that is not in the
 * Graph. The display data must not be served with the relation silently
 * dropped; every read answers 503 graph_unavailable and names the broken rule.
 *
 * The handler is called directly with in-memory request/response stubs, so no
 * server or network is involved.
 */

interface CapturedResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: unknown;
}

function fakeRequest(method: string, url: string, body?: string, headers: Record<string, string> = {}): IncomingMessage {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(body, 'utf8')]);
  return Object.assign(stream, { method, url, headers }) as unknown as IncomingMessage;
}

function fakeResponse(): { response: ServerResponse; captured: Promise<CapturedResponse> } {
  const headers: Record<string, string> = {};
  let resolve!: (value: CapturedResponse) => void;
  const captured = new Promise<CapturedResponse>((done) => { resolve = done; });
  const response = {
    statusCode: 200,
    headersSent: false,
    setHeader(name: string, value: string) { headers[name.toLowerCase()] = String(value); },
    end(chunk?: string) {
      this.headersSent = true;
      resolve({ statusCode: this.statusCode, headers, body: chunk === undefined ? undefined : JSON.parse(chunk) });
    }
  };
  return { response: response as unknown as ServerResponse, captured };
}

let root: string;
let dataDir: string;

function handler() {
  return createGraphWebHttpHandler({ dataDir, now: () => FIXTURE_NOW, assertWriteAllowed: () => undefined });
}

async function call(method: string, path: string, body?: string, headers: Record<string, string> = {}): Promise<CapturedResponse> {
  const { response, captured } = fakeResponse();
  const handled = await handler()(fakeRequest(method, path, body, headers), response);
  expect(handled).toBe(true);
  return captured;
}

function dangling(fromId: string, relation: CoreRelation, toId: string, extra: Partial<CanonicalEdge> = {}): CanonicalEdge {
  return { id: canonicalEdgeId({ fromId, relation, toId }), fromId, relation, toId, ...extra };
}

const READ_PATHS = [
  'status',
  'projects',
  'projects/project-atlas',
  'projects/project-beta',
  'entities/person-tanaka',
  'entities/org-acme',
  'people-and-companies',
  'search?q=Atlas',
  'ontology'
];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'brainbase-graph-web-http-boundary-'));
  dataDir = join(root, 'personal-os');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('graph web HTTP display data when a related entity is missing', () => {
  it('answers 503 graph_unavailable on every read route when a participant no longer exists', async () => {
    const ghost = dangling('person-ghost', 'participates_in', 'project-atlas', { role: '担当' });
    await writeGraphV2(dataDir, { entities: Object.values(ENTITIES), edges: [...Object.values(EDGES), ghost] });

    for (const path of READ_PATHS) {
      const result = await call('GET', `/api/graph/${path}`);
      expect(result.statusCode, path).toBe(503);
      expect(result.headers['content-type']).toBe('application/json; charset=utf-8');
      expect(result.headers['cache-control']).toBe('no-store');
      expect(result.headers['x-content-type-options']).toBe('nosniff');
      const error = (result.body as { error: { code: string; message: string } }).error;
      expect(error.code, path).toBe('graph_unavailable');
      expect(error.message).toContain('GRAPH-EDGE-ENDPOINT-EXISTS');
      expect(error.message).toContain('person-ghost');
      // No partial display data (participants, results, counts) is mixed into the error.
      expect(Object.keys(result.body as object)).toEqual(['error']);
    }
  });

  it('treats a missing target the same way, even for an ended relation and an as_of in the past', async () => {
    const ghost = dangling('person-tanaka', 'member_of', 'org-ghost', { validTo: '2026-01-01T00:00:00Z' });
    await writeGraphV2(dataDir, { entities: Object.values(ENTITIES), edges: [...Object.values(EDGES), ghost] });

    for (const path of ['entities/person-tanaka', 'projects/project-atlas?as_of=2025-06-01T00:00:00Z', 'people-and-companies?as_of=2025-06-01T00:00:00Z']) {
      const result = await call('GET', `/api/graph/${path}`);
      expect(result.statusCode, path).toBe(503);
      expect(result.body).toMatchObject({ error: { code: 'graph_unavailable', message: expect.stringContaining('org-ghost') } });
    }
  });

  it('reports the broken Graph before deciding that a requested id does not exist', async () => {
    const ghost = dangling('person-ghost', 'participates_in', 'project-atlas');
    await writeGraphV2(dataDir, { entities: Object.values(ENTITIES), edges: [...Object.values(EDGES), ghost] });

    for (const path of ['projects/project-none', 'entities/person-none']) {
      const result = await call('GET', `/api/graph/${path}`);
      expect(result.statusCode, path).toBe(503);
      expect(result.body).toMatchObject({ error: { code: 'graph_unavailable' } });
    }
  });

  it('serves the same reads normally once the relation to the missing entity is gone', async () => {
    await writeGraphV2(dataDir);

    const project = await call('GET', '/api/graph/projects/project-atlas');
    expect(project.statusCode).toBe(200);
    const participants = (project.body as { participants: Array<{ counterpart: { id: string } }> }).participants;
    expect(participants.map((edge) => edge.counterpart.id).sort()).toEqual(['person-sato', 'person-tanaka']);

    const entity = await call('GET', '/api/graph/entities/person-tanaka');
    expect(entity.statusCode).toBe(200);
    expect((entity.body as { outgoing: Array<{ counterpart: { id: string } }> }).outgoing.map((edge) => edge.counterpart.id))
      .toEqual(['org-acme', 'project-atlas']);
  });

  it('refuses a correction with 500 graph_operation_failed and leaves graph.json and the history untouched', async () => {
    const ghost = dangling('person-ghost', 'participates_in', 'project-atlas');
    await writeGraphV2(dataDir, { entities: Object.values(ENTITIES), edges: [...Object.values(EDGES), ghost] });
    const before = await readFile(join(dataDir, 'graph.json'), 'utf8');

    const result = await call('POST', '/api/graph/corrections', JSON.stringify({
      kind: 'update_edge',
      edgeId: EDGES.tanakaAtlas.id,
      expectedDigest: graphRecordDigest(EDGES.tanakaAtlas),
      reason: '役割を直す。',
      changes: { role: '技術顧問' }
    }), { 'content-type': 'application/json' });

    expect(result.statusCode).toBe(500);
    expect(result.body).toMatchObject({
      error: { code: 'graph_operation_failed', message: expect.stringContaining('GRAPH-EDGE-ENDPOINT-EXISTS') }
    });
    expect(await readFile(join(dataDir, 'graph.json'), 'utf8')).toBe(before);
    await expect(readFile(join(dataDir, GRAPH_CORRECTIONS_FILE), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
