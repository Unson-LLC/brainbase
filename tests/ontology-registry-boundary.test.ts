import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OntologyError } from '../src/ontology-kernel.js';
import { sha256 } from '../src/ontology-publication.js';
import { OntologyRegistry } from '../src/ontology-registry.js';

// Synthetic, unsigned releases in a throwaway config dir. No receipts and no
// trust store, so every resolved release is "proposed" and nothing touches the
// network, a database, or the repository's real config/ontology.
const EFFECTIVE_AT = '2026-01-01T00:00:00.000Z';

let configDir: string;

beforeEach(() => {
    configDir = mkdtempSync(join(tmpdir(), 'ontology-registry-boundary-'));
    mkdirSync(join(configDir, 'releases'));
});

afterEach(() => rmSync(configDir, { recursive: true, force: true }));

function writeRelease(version: string, file: string, { effectiveAt = EFFECTIVE_AT, corruptDigest = false } = {}) {
    const bytes = Buffer.from(JSON.stringify({
        version,
        effective_at: effectiveAt,
        initial_status: 'proposed',
        entity_types: {
            note: { description: file, identity: 'id', usage: 'u', examples: [], counter_examples: [], owner: 'o' }
        },
        relation_types: {
            related: {
                from: ['note'], to: ['note'], direction: 'outgoing', cardinality: 'many_to_many',
                lifecycle: 'active', provenance: 'p', symmetric: true
            }
        },
        constraints: [],
        inference_rules: [],
        evolution_rules: {},
        previous_version: null,
        compatibility: { classification: 'initial' },
        migration: { required: false },
        rollback: { strategy: 'restore_previous_current' },
        governance: {},
        impact_scope: {},
        changes: [file]
    }));
    const relPath = `releases/${file}.json`;
    writeFileSync(join(configDir, relPath), bytes);
    return {
        version,
        effective_at: effectiveAt,
        path: relPath,
        content_digest_algorithm: 'sha256',
        content_digest: corruptDigest ? '0'.repeat(64) : sha256(bytes)
    };
}

function registryWith(index: Record<string, unknown>) {
    writeFileSync(join(configDir, 'index.json'), JSON.stringify(index));
    return new OntologyRegistry({ configDir, publicKeyPem: '' });
}

function caught(fn: () => unknown): OntologyError {
    try {
        fn();
    } catch (error) {
        return error as OntologyError;
    }
    throw new Error('expected an OntologyError to be thrown');
}

describe('OntologyRegistry: same version registered twice', () => {
    it('resolves the first entry and ignores the later duplicate', () => {
        const first = writeRelease('1.0.0', 'first');
        const second = writeRelease('1.0.0', 'second');
        const result = registryWith({ releases: [first, second] }).resolve({ version: '1.0.0' });

        expect(result.entry).toEqual(first);
        expect(result.entry).not.toEqual(second);
        expect(result.digest).toBe(first.content_digest);
        expect(result.kernel.version).toBe('1.0.0');
        expect(result.kernel.status).toBe('proposed');
        expect(result.kernel.describe().changes).toEqual(['first']);
        expect(result.publicationVerification.status).toBe('unverified');
    });

    it('does not fall back to a valid duplicate when the first entry is corrupt', () => {
        const broken = writeRelease('1.0.0', 'broken', { corruptDigest: true });
        const valid = writeRelease('1.0.0', 'valid');
        const registry = registryWith({ releases: [broken, valid] });

        const error = caught(() => registry.resolve({ version: '1.0.0' }));
        expect(error).toBeInstanceOf(OntologyError);
        expect(error.code).toBe('ONTOLOGY_DIGEST_MISMATCH');
        expect(error.details).toMatchObject({ version: '1.0.0', expected: '0'.repeat(64) });
        expect(error.details.actual).not.toBe(broken.content_digest);
    });

    it('resolves the duplicated version given by index.current to the first entry', () => {
        // The current release claims publication; without a receipt it must be refused
        // and the error names the first entry, not the second.
        const first = writeRelease('1.0.0', 'first');
        const second = writeRelease('1.0.0', 'second');
        const registry = registryWith({ current: '1.0.0', releases: [first, second] });

        const error = caught(() => registry.resolve());
        expect(error.code).toBe('ONTOLOGY_PUBLICATION_UNVERIFIED');
        expect(error.details).toMatchObject({ http_status: 503, version: '1.0.0' });
    });
});

describe('OntologyRegistry: lookups of unregistered keys', () => {
    it('reports an unknown explicit version with typed details and no fallback', () => {
        const registry = registryWith({ releases: [writeRelease('1.0.0', 'known')] });

        const error = caught(() => registry.resolve({ version: '9.9.9' }));
        expect(error).toBeInstanceOf(OntologyError);
        expect(error.code).toBe('ONTOLOGY_VERSION_UNKNOWN');
        expect(error.message).toBe('Ontology release was not found: 9.9.9');
        expect(error.details).toEqual({ version: '9.9.9', as_of: null });
    });

    it('treats version lookup as exact (no prefix or loose match)', () => {
        const registry = registryWith({ releases: [writeRelease('1.0.0', 'known')] });

        expect(caught(() => registry.resolve({ version: '1.0' })).code).toBe('ONTOLOGY_VERSION_UNKNOWN');
        expect(caught(() => registry.resolve({ version: '1.0.0 ' })).code).toBe('ONTOLOGY_VERSION_UNKNOWN');
        expect(registry.resolve({ version: '1.0.0' }).entry.version).toBe('1.0.0');
    });

    it('reports an unknown version when index.current names an unregistered release', () => {
        const registry = registryWith({ current: '2.0.0', releases: [writeRelease('1.0.0', 'known')] });

        expect(registry.hasCurrent()).toBe(true);
        const error = caught(() => registry.resolve());
        expect(error.code).toBe('ONTOLOGY_VERSION_UNKNOWN');
        expect(error.details).toEqual({ version: null, as_of: null });
    });

    it('distinguishes a missing current pointer from an unregistered one', () => {
        const releases = [writeRelease('1.0.0', 'known')];

        for (const current of [undefined, '']) {
            const registry = registryWith({ current, releases });
            expect(registry.hasCurrent()).toBe(false);
            const error = caught(() => registry.resolve());
            expect(error.code).toBe('ONTOLOGY_CURRENT_UNAVAILABLE');
            expect(error.message).toBe('No current ontology release has been published');
        }
    });

    it('reports an unknown as-of time that predates every release', () => {
        const registry = registryWith({ current: '1.0.0', releases: [writeRelease('1.0.0', 'known')] });
        const asOf = '2025-12-31T23:59:59.999Z';

        const error = caught(() => registry.resolve({ asOf }));
        expect(error.code).toBe('ONTOLOGY_VERSION_UNKNOWN');
        expect(error.message).toBe(`Ontology release was not found: ${asOf}`);
        expect(error.details).toEqual({ version: null, as_of: asOf });
    });

    it('rethrows an unknown recorded version from interpretHistory', () => {
        const registry = registryWith({ releases: [writeRelease('1.0.0', 'known')] });

        const error = caught(() => registry.interpretHistory({ ontology_version: '9.9.9' }));
        expect(error.code).toBe('ONTOLOGY_VERSION_UNKNOWN');
        expect(error.details).toEqual({ version: '9.9.9', as_of: null });
    });

    it('downgrades an unresolvable as-of to an unverified history result', () => {
        const registry = registryWith({ current: '1.0.0', releases: [writeRelease('1.0.0', 'known')] });
        const snapshot = { fact_id: 'fact-1', evolution_events: [] };
        const asOf = '2025-06-01T00:00:00.000Z';

        expect(registry.interpretHistory(snapshot, { asOf })).toEqual({
            fact_id: 'fact-1',
            evolution_events: [],
            ontology_version: null,
            recorded_ontology_version: null,
            resolved_ontology_version: null,
            interpretation_as_of: asOf,
            verification: 'unverified',
            unverified_reason: {
                code: 'ONTOLOGY_VERSION_UNKNOWN',
                message: `Ontology release was not found: ${asOf}`
            }
        });
    });
});
