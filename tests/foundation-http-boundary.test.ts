import { describe, expect, it } from 'vitest';
import {
  createObjectiveFoundationHttpHandler,
  FoundationHttpError,
  isObjectiveReadbackPayload,
  type FoundationHttpRouter,
  type ObjectiveFoundationHttpRouteOptions,
} from '../src/foundation-http.js';
import { digestFoundationDefinition } from '../src/foundation-catalog.js';
import { FoundationStoreError } from '../src/foundation-store.js';
import type { ObjectiveDefinition } from '../src/ontology-foundation.js';
import type { FoundationCatalogRecord } from '../src/types.js';

/*
 * Boundary between "the canonical store confirmed there is no such target"
 * and "the canonical store could not be read".  A client must be able to
 * tell these apart from the HTTP status, the envelope and the reason code,
 * so an outage or a denied read is never displayed as an empty / missing
 * Objective.  All dependencies are in-memory stubs; nothing is mocked.
 */

const context = { principal: 'trusted-principal', scope: { subjectIds: ['project-1'], validFrom: '2026-09-01T00:00:00.000Z' } };
const CHECKED_AT = '2026-10-12T03:04:05.000Z';

type Objectives = ObjectiveFoundationHttpRouteOptions['objectives'];
type ReadObjective = Objectives['readObjective'];

function objectiveDefinition(id = 'objective-1', revision = '1'): ObjectiveDefinition {
  return {
    id,
    type: 'objective',
    revision,
    meaning: 'reduce total support load',
    adoptionState: 'draft',
    authorizedUses: ['draft', 'judgment'],
    acl: { ownerId: 'trusted-principal', visibility: 'private', readerIds: [], writerIds: [] },
    storage: 'ontology',
    provenance: [{ sourceId: 'objective-editor', sourceKind: 'document', evidenceIds: [] }],
    scope: { subjectIds: ['project-1'], validFrom: '2026-09-01T00:00:00.000Z' },
    beneficiaryIds: ['project-1'],
    desiredState: 'support load is lower while quality is kept',
    criteria: [],
    evaluationPeriod: { from: '2026-09-01T00:00:00.000Z', until: '2026-12-31T23:59:59.000Z' },
  };
}

function canonicalRecord(definition = objectiveDefinition()): FoundationCatalogRecord {
  return { definition, digest: digestFoundationDefinition(definition) } as FoundationCatalogRecord;
}

function unexpected(name: string) {
  return async (): Promise<never> => {
    throw new Error(`${name} must not be called in this test`);
  };
}

interface StubOptions {
  readObjective?: ReadObjective;
  list?: Objectives['list'];
  checkObjectiveReadiness?: Objectives['checkObjectiveReadiness'];
  listStoryObjectiveLinks?: ObjectiveFoundationHttpRouteOptions['listStoryObjectiveLinks'];
  listObjectiveConstraintRefs?: ObjectiveFoundationHttpRouteOptions['listObjectiveConstraintRefs'];
}

function handlerWith(stub: StubOptions): { handler: FoundationHttpRouter; calls: string[] } {
  const calls: string[] = [];
  const objectives: Objectives = {
    readObjective: stub.readObjective ?? (async () => null),
    checkObjectiveReadiness: stub.checkObjectiveReadiness ?? (async () => ({ ready: true, issues: [] })),
    createObjective: unexpected('createObjective'),
    updateObjective: unexpected('updateObjective'),
    ...(stub.list ? { list: stub.list } : {}),
  };
  const listObjectiveConstraintRefs = stub.listObjectiveConstraintRefs;
  const handler = createObjectiveFoundationHttpHandler({
    objectives,
    resolveContext: async () => context,
    clock: () => new Date(CHECKED_AT),
    listStoryObjectiveLinks: stub.listStoryObjectiveLinks,
    listObjectiveConstraintRefs: listObjectiveConstraintRefs
      ? async (reference, ctx) => {
        calls.push('listObjectiveConstraintRefs');
        return listObjectiveConstraintRefs(reference, ctx);
      }
      : undefined,
  });
  return { handler, calls };
}

async function get(handler: FoundationHttpRouter, path: string) {
  const response = await handler.handle(new Request(`http://localhost${path}`));
  return { status: response.status, body: await response.json() as Record<string, any> };
}

describe('foundation-http: absent target vs failed read (Objective detail readback)', () => {
  it('maps a store-raised not_found to the same unknown/404 readback as a null record', async () => {
    const absent = handlerWith({ readObjective: async () => null });
    const raised = handlerWith({
      readObjective: async () => {
        throw new FoundationStoreError('not_found', 'Objective objective-9 is not in the catalog');
      },
    });

    const fromNull = await get(absent.handler, '/api/foundation/objectives/objective-9');
    const fromThrow = await get(raised.handler, '/api/foundation/objectives/objective-9');

    for (const result of [fromNull, fromThrow]) {
      expect(result.status).toBe(404);
      expect(result.body).toMatchObject({
        contract_version: 'brainbase.objective-readback.v1',
        status: 'unknown',
        checked_at: CHECKED_AT,
        source: null,
        record: null,
        objective: null,
        reason: { code: 'not_found' },
      });
      expect(result.body).not.toHaveProperty('state');
      expect(result.body).not.toHaveProperty('error');
      expect(isObjectiveReadbackPayload(result.body)).toBe(true);
    }
    // The null path writes its own message; the thrown path keeps the store's message.
    expect(fromNull.body.reason.message).toBe('Objective objective-9 was not found');
    expect(fromThrow.body.reason.message).toBe('Objective objective-9 is not in the catalog');
  });

  it('treats a host-raised 404 FoundationHttpError with a non not_found code as unknown, keeping its code', async () => {
    const { handler } = handlerWith({
      readObjective: async () => {
        throw new FoundationHttpError(404, 'objective_retired', 'Objective was retired');
      },
    });

    const result = await get(handler, '/api/foundation/objectives/objective-1');
    expect(result.status).toBe(404);
    expect(result.body).toMatchObject({ status: 'unknown', reason: { code: 'objective_retired', message: 'Objective was retired' } });
    expect(isObjectiveReadbackPayload(result.body)).toBe(true);
  });

  it('reports a denied read as error/403, never as an absent (unknown) Objective', async () => {
    for (const code of ['authorization_denied', 'scope_violation'] as const) {
      const { handler } = handlerWith({
        readObjective: async () => {
          throw new FoundationStoreError(code, `read refused: ${code}`);
        },
      });

      const result = await get(handler, '/api/foundation/objectives/objective-1');
      expect(result.status).toBe(403);
      expect(result.body).toMatchObject({
        status: 'error',
        checked_at: CHECKED_AT,
        source: null,
        record: null,
        objective: null,
        reason: { code, message: `read refused: ${code}` },
      });
      expect(isObjectiveReadbackPayload(result.body)).toBe(true);
    }
  });

  it('reports an unexpected adapter exception as error/500 without leaking its message', async () => {
    const { handler } = handlerWith({
      readObjective: async () => {
        throw new Error('connection reset by upstream db-host-7');
      },
    });

    const result = await get(handler, '/api/foundation/objectives/objective-1');
    expect(result.status).toBe(500);
    expect(result.body).toMatchObject({
      status: 'error',
      source: null,
      record: null,
      objective: null,
      reason: { code: 'internal_error', message: 'Foundation request failed' },
    });
    expect(JSON.stringify(result.body)).not.toContain('db-host-7');
    expect(isObjectiveReadbackPayload(result.body)).toBe(true);
  });

  it('maps store readback_mismatch to error/500 and an unknown store code to error/400', async () => {
    const mismatch = handlerWith({
      readObjective: async () => {
        throw new FoundationStoreError('readback_mismatch', 'stored digest differs');
      },
    });
    const invalid = handlerWith({
      readObjective: async () => {
        throw new FoundationStoreError('invalid_input', 'bad identifier');
      },
    });

    const mismatchResult = await get(mismatch.handler, '/api/foundation/objectives/objective-1');
    expect(mismatchResult.status).toBe(500);
    expect(mismatchResult.body).toMatchObject({ status: 'error', reason: { code: 'readback_mismatch' } });

    const invalidResult = await get(invalid.handler, '/api/foundation/objectives/objective-1');
    expect(invalidResult.status).toBe(400);
    expect(invalidResult.body).toMatchObject({ status: 'error', reason: { code: 'invalid_input', message: 'bad identifier' } });
  });
});

describe('foundation-http: absent target vs failed read (Objective collection)', () => {
  it('confirms absence for an empty list but returns an error envelope when the list read throws', async () => {
    const empty = handlerWith({ list: async () => [] });
    const failing = handlerWith({
      list: async () => {
        throw new FoundationStoreError('unsupported_graph', 'graph backend is unavailable');
      },
    });

    const emptyResult = await get(empty.handler, '/api/foundation/objectives');
    expect(emptyResult.status).toBe(200);
    expect(emptyResult.body).toEqual({ state: 'empty', records: [], absence_confirmed: true });

    const failingResult = await get(failing.handler, '/api/foundation/objectives');
    expect(failingResult.status).toBe(503);
    expect(failingResult.body).toEqual({ error: { code: 'unsupported_graph', message: 'graph backend is unavailable' } });
    expect(failingResult.body).not.toHaveProperty('absence_confirmed');
    expect(failingResult.body).not.toHaveProperty('records');
  });

  it('returns 501 api_unavailable, not an empty list, when no list adapter is configured', async () => {
    const { handler } = handlerWith({});

    const result = await get(handler, '/api/foundation/objectives');
    expect(result.status).toBe(501);
    expect(result.body).toEqual({ error: { code: 'api_unavailable', message: 'Objective list API is not configured' } });
  });
});

describe('foundation-http: absent target vs failed read (relation reads)', () => {
  it('confirms absence only for an empty array of Story links, not for an object without absence_confirmed', async () => {
    const asArray = handlerWith({ listStoryObjectiveLinks: async () => [] });
    const asObject = handlerWith({ listStoryObjectiveLinks: async () => ({ links: [] }) });
    const asUnknownObject = handlerWith({ listStoryObjectiveLinks: async () => ({ links: [], absence_confirmed: 'yes' }) });

    const arrayResult = await get(asArray.handler, '/api/foundation/stories/story-1/objectives');
    expect(arrayResult.status).toBe(200);
    expect(arrayResult.body).toEqual({ state: 'empty', links: [], absence_confirmed: true });

    const objectResult = await get(asObject.handler, '/api/foundation/stories/story-1/objectives');
    expect(objectResult.status).toBe(200);
    expect(objectResult.body).toEqual({ links: [], absence_confirmed: false });

    const unknownResult = await get(asUnknownObject.handler, '/api/foundation/stories/story-1/objectives');
    expect(unknownResult.body.absence_confirmed).toBe(false);
  });

  it('returns an error envelope when the Story link adapter throws', async () => {
    const { handler } = handlerWith({
      listStoryObjectiveLinks: async () => {
        throw new FoundationStoreError('scope_violation', 'story is outside the trusted scope');
      },
    });

    const result = await get(handler, '/api/foundation/stories/story-1/objectives');
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: { code: 'scope_violation', message: 'story is outside the trusted scope' } });
  });

  it('separates a missing Objective (404 not_found) from a failed Objective read (503) before listing constraints', async () => {
    const missing = handlerWith({
      readObjective: async () => null,
      listObjectiveConstraintRefs: async () => [],
    });
    const failing = handlerWith({
      readObjective: async () => {
        throw new FoundationStoreError('unsupported_graph', 'graph backend is unavailable');
      },
      listObjectiveConstraintRefs: async () => [],
    });

    const missingResult = await get(missing.handler, '/api/foundation/objectives/objective-9/constraints');
    expect(missingResult.status).toBe(404);
    expect(missingResult.body).toEqual({ error: { code: 'not_found', message: 'Objective objective-9 was not found' } });
    expect(missing.calls).toEqual([]);

    const failingResult = await get(failing.handler, '/api/foundation/objectives/objective-1/constraints');
    expect(failingResult.status).toBe(503);
    expect(failingResult.body).toEqual({ error: { code: 'unsupported_graph', message: 'graph backend is unavailable' } });
    expect(failing.calls).toEqual([]);
  });

  it('confirms an empty constraint set only after the Objective itself was read', async () => {
    const definition = objectiveDefinition('objective-1', '3');
    const { handler, calls } = handlerWith({
      readObjective: async () => canonicalRecord(definition),
      listObjectiveConstraintRefs: async () => [],
    });

    const result = await get(handler, '/api/foundation/objectives/objective-1/constraints');
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ state: 'empty', refs: [], absence_confirmed: true });
    expect(calls).toEqual(['listObjectiveConstraintRefs']);
  });

  it('returns an error envelope when the constraint adapter throws after the Objective was found', async () => {
    const { handler, calls } = handlerWith({
      readObjective: async () => canonicalRecord(),
      listObjectiveConstraintRefs: async () => {
        throw new Error('relation index offline');
      },
    });

    const result = await get(handler, '/api/foundation/objectives/objective-1/constraints');
    expect(calls).toEqual(['listObjectiveConstraintRefs']);
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: { code: 'internal_error', message: 'Foundation request failed' } });
  });
});

describe('foundation-http: absent target vs failed read (readiness)', () => {
  it('returns 404 not_found for a missing Objective and 503 for an unavailable graph', async () => {
    const missing = handlerWith({
      checkObjectiveReadiness: async () => {
        throw new FoundationStoreError('not_found', 'Objective objective-9 was not found');
      },
    });
    const failing = handlerWith({
      checkObjectiveReadiness: async () => {
        throw new FoundationStoreError('unsupported_graph', 'graph backend is unavailable');
      },
    });

    const missingResult = await get(missing.handler, '/api/foundation/objectives/objective-9/readiness');
    expect(missingResult.status).toBe(404);
    expect(missingResult.body).toEqual({ error: { code: 'not_found', message: 'Objective objective-9 was not found' } });

    const failingResult = await get(failing.handler, '/api/foundation/objectives/objective-1/readiness');
    expect(failingResult.status).toBe(503);
    expect(failingResult.body).toEqual({ error: { code: 'unsupported_graph', message: 'graph backend is unavailable' } });
    expect(failingResult.body).not.toHaveProperty('ready');
  });
});
