import { expect, it, vi } from 'vitest';
import { createMcpEntityIndex } from '../src/server.js';
import type { EntitySource } from '../src/sources/entity-source.js';

function sourceFor(initialize: EntitySource['initialize']): EntitySource {
  const empty = async () => [];
  return {
    initialize, getProjects: empty, getPeople: empty, getOrganizations: empty,
    getBrands: empty, getRACIs: empty, getApps: empty, getCustomers: empty,
    getPartners: empty, getDecisions: empty, getGlossaryTerms: empty, getDocuments: empty,
    getExtensionTypeRegistrations: empty, getExtensionEntities: empty,
  };
}

it('shares the first complete load across concurrent readers and caches it', async () => {
  const initialize = vi.fn(async () => {});
  const index = createMcpEntityIndex(sourceFor(initialize));
  expect(initialize).not.toHaveBeenCalled();
  const [first, second] = await Promise.all([index.read(), index.read()]);
  expect(first).toBe(second);
  expect(await index.read()).toBe(first);
  expect(initialize).toHaveBeenCalledTimes(1);
});

it('rejects all readers on failure and retries the load on a later request', async () => {
  const initialize = vi.fn(async () => {}).mockRejectedValueOnce(new Error('Graph unavailable'));
  const index = createMcpEntityIndex(sourceFor(initialize));
  const callers = await Promise.allSettled([index.read(), index.read()]);
  expect(callers.map((result) => result.status)).toEqual(['rejected', 'rejected']);
  expect(initialize).toHaveBeenCalledTimes(1);
  await index.read();
  expect(initialize).toHaveBeenCalledTimes(2);
});

it('rebuilds when invalidation occurs during a load', async () => {
  let finish!: () => void;
  const firstLoad = new Promise<void>((resolve) => { finish = resolve; });
  const initialize = vi.fn(async () => {}).mockReturnValueOnce(firstLoad);
  const index = createMcpEntityIndex(sourceFor(initialize));
  const reading = index.read();
  index.invalidate();
  finish();
  expect(await reading).toBe(await index.read());
  expect(initialize).toHaveBeenCalledTimes(2);
});

it('keeps separate host scopes isolated', async () => {
  const initialize = vi.fn(async () => {});
  const source = sourceFor(initialize);
  const primary = createMcpEntityIndex(source);
  const secondary = createMcpEntityIndex(source);
  expect(await primary.read()).not.toBe(await secondary.read());
  expect(initialize).toHaveBeenCalledTimes(2);
});
