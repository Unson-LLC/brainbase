import { describe, expect, it } from 'vitest';
import {
  createFoundationGraphHttpHandler,
  FOUNDATION_GRAPH_READY_SQL,
  type FoundationGraphQueryClient,
  type FoundationGraphQueryResult,
  type FoundationGraphTrustedIdentity
} from '../src/foundation-graph-http.js';
import {
  GRAPH_FOUNDATION_LIST_SQL,
  GRAPH_PHILOSOPHY_LIST_SQL,
  GRAPH_UNSCOPED_PHILOSOPHY_LIST_SQL
} from '../src/graph-foundation-reader.js';

/*
 * Boundary tests for the Graph Foundation HTTP adapter: how an empty value
 * differs from a missing one in the identity, the scope selector, the readiness
 * probe result, and empty Graph query results. Everything runs on in-memory
 * stubs; no network, database, or module mocking is involved.
 */

const identity: FoundationGraphTrustedIdentity = {
  principal: 'alice',
  organizationId: 'org-a',
  projectScopeIds: ['project-a']
};

interface Recorded {
  readonly text: string;
  readonly values: readonly unknown[] | undefined;
}

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`https://foundation.test${path}`, init);
}

function harness(options: {
  resolve?: (request: Request) => FoundationGraphTrustedIdentity | null | Promise<FoundationGraphTrustedIdentity | null>;
  ready?: () => FoundationGraphQueryResult;
  rows?: (text: string, values: readonly unknown[] | undefined) => FoundationGraphQueryResult;
  withAccessContext?: <T>(
    trusted: FoundationGraphTrustedIdentity,
    callback: (client: FoundationGraphQueryClient) => Promise<T>
  ) => Promise<T>;
} = {}) {
  const queries: Recorded[] = [];
  let contexts = 0;
  const client: FoundationGraphQueryClient = {
    query(text, values) {
      queries.push({ text, values });
      if (text === FOUNDATION_GRAPH_READY_SQL) return options.ready ? options.ready() : { rows: [{ ready: true }] };
      return options.rows ? options.rows(text, values) : { rows: [] };
    }
  };
  const handler = createFoundationGraphHttpHandler({
    resolveTrustedIdentity: options.resolve ?? (() => identity),
    withAccessContext: options.withAccessContext ?? (async (_trusted, callback) => {
      contexts += 1;
      return callback(client);
    }),
    csrf: { verify: () => true }
  });
  return { handler, queries, contexts: () => contexts };
}

async function errorCode(response: Response): Promise<unknown> {
  return ((await response.json()) as { error?: { code?: unknown } }).error?.code;
}

describe('foundation-graph-http boundary: empty versus missing scope_id', () => {
  it.each([
    ['missing', '/api/foundation/contract'],
    ['empty', '/api/foundation/contract?scope_id='],
    ['whitespace only', '/api/foundation/contract?scope_id=%20%20'],
    ['key without "="', '/api/foundation/contract?scope_id']
  ])('answers a %s scope_id with the same 400 scope_id_required', async (_label, path) => {
    const h = harness();
    const response = await h.handler.handle(request(path));

    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual({ error: { code: 'scope_id_required' } });
    expect(h.contexts()).toBe(0);
  });

  it('rejects a padded granted scope_id instead of trimming it into the granted project', async () => {
    const h = harness();
    const response = await h.handler.handle(request('/api/foundation/contract?scope_id=%20project-a'));

    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe('scope_id_required');
    expect(h.contexts()).toBe(0);
  });

  it('treats an empty duplicate scope_id as a second selector, not as absent', async () => {
    const h = harness();
    const response = await h.handler.handle(request('/api/foundation/contract?scope_id=project-a&scope_id='));

    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe('scope_id_required');
    expect(h.contexts()).toBe(0);
  });

  it('distinguishes a present-but-ungranted scope (403) from an empty one (400)', async () => {
    const h = harness();
    const ungranted = await h.handler.handle(request('/api/foundation/contract?scope_id=project-z'));
    const empty = await h.handler.handle(request('/api/foundation/contract?scope_id='));

    expect([ungranted.status, await errorCode(ungranted)]).toEqual([403, 'scope_not_allowed']);
    expect([empty.status, await errorCode(empty)]).toEqual([400, 'scope_id_required']);
  });

  it('accepts any non-empty scope for a wildcard grant but still rejects an empty one', async () => {
    const h = harness({ resolve: () => ({ ...identity, projectScopeIds: ['*'] }) });
    const empty = await h.handler.handle(request('/api/foundation/catalog?scope_id='));
    expect(empty.status).toBe(400);
    expect(h.contexts()).toBe(0);

    const granted = await h.handler.handle(request('/api/foundation/catalog?scope_id=project-z'));
    expect(granted.status).toBe(200);
    expect(h.contexts()).toBe(1);
  });

  it('denies every scope when the identity grants an empty project list', async () => {
    const h = harness({ resolve: () => ({ ...identity, projectScopeIds: [] }) });
    const response = await h.handler.handle(request('/api/foundation/contract?scope_id=project-a'));

    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe('scope_not_allowed');
    expect(h.contexts()).toBe(0);
  });
});

describe('foundation-graph-http boundary: missing or blank trusted identity', () => {
  it.each<[string, () => FoundationGraphTrustedIdentity | null]>([
    ['null identity', () => null],
    ['empty principal', () => ({ ...identity, principal: '' })],
    ['blank principal', () => ({ ...identity, principal: '   ' })],
    ['empty organizationId', () => ({ ...identity, organizationId: '' })],
    ['missing projectScopeIds', () => ({ principal: 'alice', organizationId: 'org-a' }) as unknown as FoundationGraphTrustedIdentity],
    ['resolver throws', () => { throw new Error('session store unavailable'); }]
  ])('fails closed with 403 for %s', async (_label, resolve) => {
    const h = harness({ resolve });
    const response = await h.handler.handle(request('/api/foundation/contract?scope_id=project-a'));

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: { code: 'foundation_trusted_context_required' } });
    expect(h.contexts()).toBe(0);
  });

  it('checks the identity before the scope selector, so missing both yields the identity error', async () => {
    const h = harness({ resolve: () => null });
    const response = await h.handler.handle(request('/api/foundation/contract'));

    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe('foundation_trusted_context_required');
  });
});

describe('foundation-graph-http boundary: readiness probe rows', () => {
  it.each<[string, FoundationGraphQueryResult]>([
    ['no rows', { rows: [] }],
    ['a row without ready', { rows: [{}] }],
    ['ready = null', { rows: [{ ready: null }] }],
    ['ready = "true" (string)', { rows: [{ ready: 'true' }] }],
    ['ready = 1 (number)', { rows: [{ ready: 1 }] }]
  ])('treats %s as an unapplied migration (503 foundation_migration_required)', async (_label, result) => {
    const h = harness({ ready: () => result });
    const response = await h.handler.handle(request('/api/foundation/contract?scope_id=project-a'));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: 'foundation_migration_required' } });
    expect(h.queries.map((q) => q.text)).toEqual([FOUNDATION_GRAPH_READY_SQL]);
  });

  it('reads only the first row of the probe result', async () => {
    const h = harness({ ready: () => ({ rows: [{ ready: false }, { ready: true }] }) });
    const response = await h.handler.handle(request('/api/foundation/contract?scope_id=project-a'));

    expect(response.status).toBe(503);
    expect(await errorCode(response)).toBe('foundation_migration_required');
  });

  it('reports a failing probe as provider unavailable, distinct from a missing migration', async () => {
    const h = harness({ ready: () => { throw new Error('connection refused'); } });
    const response = await h.handler.handle(request('/api/foundation/contract?scope_id=project-a'));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: 'foundation_provider_unavailable' } });
  });

  it('runs the probe without bind values', async () => {
    const h = harness();
    await h.handler.handle(request('/api/foundation/catalog?scope_id=project-a'));

    expect(h.queries[0]).toEqual({ text: FOUNDATION_GRAPH_READY_SQL, values: undefined });
  });
});

describe('foundation-graph-http boundary: empty Graph results versus missing responses', () => {
  it('returns an empty catalog with every collection present as [] when Graph has no rows', async () => {
    const h = harness();
    const response = await h.handler.handle(request('/api/foundation/catalog?scope_id=project-a'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      contractVersion: 'foundation-overview.v1',
      scopeId: 'project-a',
      objectives: [],
      variables: [],
      models: [],
      philosophies: [],
      philosophies_without_applicability: []
    });
    expect(h.queries).toEqual([
      { text: FOUNDATION_GRAPH_READY_SQL, values: undefined },
      { text: GRAPH_FOUNDATION_LIST_SQL, values: ['objective', 'project-a'] },
      { text: GRAPH_FOUNDATION_LIST_SQL, values: ['variable', 'project-a'] },
      { text: GRAPH_FOUNDATION_LIST_SQL, values: ['model', 'project-a'] },
      { text: GRAPH_PHILOSOPHY_LIST_SQL, values: ['project-a'] },
      { text: GRAPH_UNSCOPED_PHILOSOPHY_LIST_SQL, values: ['project-a'] }
    ]);
  });

  it('ignores an empty trailing query separator on the catalog', async () => {
    const h = harness();
    const response = await h.handler.handle(request('/api/foundation/catalog?scope_id=project-a&'));

    expect(response.status).toBe(200);
  });

  it('rejects an extra catalog key even when its value is empty', async () => {
    const h = harness();
    const response = await h.handler.handle(request('/api/foundation/catalog?scope_id=project-a&filter='));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: { code: 'unknown_query_parameter' } });
    expect(h.contexts()).toBe(0);
  });

  it('reports an empty Objective list as state "empty" with confirmed absence, not as ready or an error', async () => {
    const h = harness();
    const response = await h.handler.handle(request('/api/foundation/objectives?scope_id=project-a'));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: 'empty', absence_confirmed: true, records: [] });
  });

  it.each<[string, () => Promise<unknown>]>([
    ['undefined', async () => undefined],
    ['a plain object', async () => ({ status: 200 })]
  ])('replaces a non-Response (%s) from the host transaction with 503', async (_label, produce) => {
    const h = harness({
      withAccessContext: (async () => produce()) as <T>(
        trusted: FoundationGraphTrustedIdentity,
        callback: (client: FoundationGraphQueryClient) => Promise<T>
      ) => Promise<T>
    });
    const response = await h.handler.handle(request('/api/foundation/contract?scope_id=project-a'));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: 'foundation_provider_unavailable' } });
  });
});
