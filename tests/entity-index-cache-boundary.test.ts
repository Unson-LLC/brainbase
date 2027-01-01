import { describe, it, expect } from 'vitest';
import { createEntityIndexCache, EntityIndexUnstableError } from '../src/entity-index-cache.js';

describe('entity index cache boundaries', () => {
    it('reuses an empty index until the exact TTL and reloads after invalidation', async () => {
        let now = 0;
        const cache = createEntityIndexCache({
            ttlMs: 10,
            now: () => now,
            build: async (): Promise<string[]> => [],
        });

        expect(cache.peek()).toBeNull();
        const empty = await cache.get();
        expect(empty).toEqual([]);
        now = 9;
        expect(await cache.get()).toBe(empty);
        now = 10;
        const refreshed = await cache.get();
        expect(refreshed).not.toBe(empty);
        expect(cache.peek()).toEqual({ value: [], builtAt: 10 });

        cache.invalidate();
        expect(cache.peek()).toBeNull();
        expect(await cache.get()).not.toBe(refreshed);
        expect(cache.stats()).toEqual({ builds: 3, hits: 1, invalidations: 1 });
    });

    it('commits only the third build when its revision finally matches', async () => {
        let revision = 0;
        let builds = 0;
        const cache = createEntityIndexCache({
            ttlMs: 10,
            now: () => 0,
            revision: async () => String(revision),
            build: async () => {
                if (++builds < 3) revision++;
                return builds;
            },
        });

        expect(await cache.get()).toBe(3);
        expect(cache.peek()).toEqual({ value: 3, builtAt: 0, revision: '2' });
        expect(await cache.get()).toBe(3);
        expect(cache.stats()).toEqual({ builds: 3, hits: 1, invalidations: 0 });
    });

    it('evicts a previous index after three revision mismatches and recovers on the next get', async () => {
        let revision = 0;
        let changing = false;
        const cache = createEntityIndexCache({
            ttlMs: 10,
            now: () => 0,
            revision: async () => String(revision),
            build: async () => {
                if (changing) revision++;
                return revision;
            },
        });

        expect(await cache.get()).toBe(0);
        revision = 1;
        changing = true;
        const pending = cache.get();
        await expect(pending).rejects.toBeInstanceOf(EntityIndexUnstableError);
        await expect(pending).rejects.toMatchObject({
            name: 'EntityIndexUnstableError',
            code: 'entity_index_unstable',
        });
        expect(cache.stats().builds).toBe(4);
        expect(cache.peek()).toBeNull();

        changing = false;
        expect(await cache.get()).toBe(4);
        expect(await cache.get()).toBe(4);
        expect(cache.stats()).toEqual({ builds: 5, hits: 1, invalidations: 0 });
    });

    it.each([2, 3])('resolves at most three times with %i mid-build invalidations', async (interruptions) => {
        let builds = 0;
        const cache = createEntityIndexCache({
            ttlMs: 10,
            now: () => 0,
            build: async (): Promise<number> => {
                if (++builds <= interruptions) cache.invalidate();
                return builds;
            },
        });

        if (interruptions === 2) {
            expect(await cache.get()).toBe(3);
            expect(cache.peek()?.value).toBe(3);
        } else {
            await expect(cache.get()).rejects.toBeInstanceOf(EntityIndexUnstableError);
            expect(cache.peek()).toBeNull();
        }
        expect(cache.stats()).toEqual({ builds: 3, hits: 0, invalidations: interruptions });
        expect(await cache.get()).toBe(interruptions + 1);
    });
});
