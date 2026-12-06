import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { retrieveGraphEntity } from '../../src/tools/graph-retrieval.js';

const canonicalId = 'dec_known_graph_identity';
const args = { type: 'decision', id: canonicalId, include_philosophy: false };
const row = (payload: Record<string, unknown> = { title: 'Known decision', statement: 'The actual decision body.' }) => ({
  id: canonicalId, entity_type: 'decision', project_code: 'p', payload,
});
function fixture(records: unknown[], status = 200, scope = ['p']) {
  const request = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ records }), { status }));
  return {
    apiUrl: 'https://fixture.invalid', configuredProjectCodes: ['p'],
    tokenManager: { getToken: async () => `x.${Buffer.from(JSON.stringify({ projectCodes: scope })).toString('base64url')}.x` },
    fetch: request,
  };
}
test('inaccessible scopes are rejected before fetch and unexpected scope is rejected after fetch', async () => {
  for (const deps of [fixture([], 200, ['other']), fixture([])]) {
    const result = await retrieveGraphEntity({ ...args, project: 'other' }, deps);
    assert.equal(result.error?.code, 'brainbase_project_not_accessible');
    assert.equal(deps.fetch.mock.calls.length, 0);
  }
  const result = await retrieveGraphEntity(args, fixture([{ ...row(), project_code: 'other' }]));
  assert.equal(result.error?.code, 'brainbase_project_not_accessible');
});

test('rejects wrong identities, duplicate rows, and multiple requested IDs', async () => {
  for (const records of [[{ ...row(), id: 'wrong' }], [row(), row()], [{ ...row(), entity_type: 'person' }]]) {
    assert.equal((await retrieveGraphEntity(args, fixture(records))).error?.code, 'graph_retrieval_response_invalid');
  }
  const deps = fixture([]);
  assert.equal((await retrieveGraphEntity({ ...args, id: 'a,b' }, deps)).error?.code, 'graph_retrieval_input_invalid');
  assert.equal(deps.fetch.mock.calls.length, 0);
});

test('maps public raci type to storage type and allows philosophy identities returned by search', async () => {
  const deps = fixture([{ ...row(), entity_type: 'raci_assignment' }]);
  assert.equal((await retrieveGraphEntity({ ...args, type: 'raci' }, deps)).status, 'ok');
  assert.equal(new URL(String(deps.fetch.mock.calls[0][0])).searchParams.get('type'), 'raci_assignment');
  const result = await retrieveGraphEntity({ ...args, type: 'philosophy' }, fixture([{ ...row(), entity_type: 'philosophy' }]));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.data, { entity: { ...row(), entity_type: 'philosophy' }, absence_confirmed: false });
});

test('reads the canonical identity before an index is available', async () => {
  const deps = fixture([row()]);
  const result = await retrieveGraphEntity(args, deps);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.data, { entity: row(), absence_confirmed: false });
  const [url, init] = deps.fetch.mock.calls[0];
  assert.equal(new URL(String(url)).searchParams.get('ids'), canonicalId);
  assert.equal(new URL(String(url)).searchParams.get('limit'), '2');
  assert.equal(new Headers(init?.headers).get('x-brainbase-projects'), 'p');
});

test('distinguishes an empty read from an unavailable API', async () => {
  assert.deepEqual((await retrieveGraphEntity(args, fixture([]))).data, { entity: null, absence_confirmed: false });
  assert.equal((await retrieveGraphEntity(args, fixture([], 503))).status, 'unavailable');
});
