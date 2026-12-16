import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../src/ontology-publication.js';
import { OntologyRegistry } from '../src/ontology-registry.js';

describe('OntologyRegistry explicit version lookup', () => {
    let configDir: string;

    beforeEach(() => {
        configDir = mkdtempSync(join(tmpdir(), 'ontology-registry-'));
        mkdirSync(join(configDir, 'releases'));
    });

    afterEach(() => rmSync(configDir, { recursive: true, force: true }));

    function release(version: string, label: string) {
        const effective_at = '2026-01-01T00:00:00.000Z';
        const bytes = Buffer.from(JSON.stringify({
            version, effective_at, initial_status: 'proposed',
            entity_types: {
                note: { description: label, identity: 'id', usage: 'test', examples: [], counter_examples: [], owner: 'test' }
            },
            relation_types: {
                related: { from: ['note'], to: ['note'], direction: 'outgoing', cardinality: 'many_to_many',
                    lifecycle: 'active', provenance: 'test', symmetric: true }
            },
            constraints: [], inference_rules: [], evolution_rules: {}, previous_version: null,
            compatibility: { classification: 'initial' }, migration: { required: false },
            rollback: { strategy: 'restore_previous_current' }, governance: {}, impact_scope: {}, changes: [label]
        }));
        const path = `releases/${label}.json`;
        writeFileSync(join(configDir, path), bytes);
        return { version, effective_at, path, content_digest_algorithm: 'sha256', content_digest: sha256(bytes) };
    }

    function registry(releases: ReturnType<typeof release>[]) {
        writeFileSync(join(configDir, 'index.json'), JSON.stringify({ releases }));
        return new OntologyRegistry({ configDir, publicKeyPem: '' });
    }

    it('selects the requested version even when it is not first', () => {
        const target = release('2.0.0', 'target');
        const result = registry([release('1.0.0', 'other'), target]).resolve({ version: '2.0.0' });
        expect(result.entry).toEqual(target);
        expect(result.kernel.version).toBe('2.0.0');
    });

    it('uses the first matching entry when a version occurs twice', () => {
        const first = release('1.0.0', 'first');
        const second = release('1.0.0', 'second');
        const result = registry([first, second]).resolve({ version: '1.0.0' });
        expect(result.entry).toEqual(first);
        expect(result.kernel.describe().changes).toEqual(['first']);
    });

    it('reports the missing version without falling back to another entry', () => {
        const subject = registry([release('1.0.0', 'known')]);
        expect(() => subject.resolve({ version: '9.0.0' })).toThrow(expect.objectContaining({
            name: 'OntologyError',
            code: 'ONTOLOGY_VERSION_UNKNOWN',
            details: { version: '9.0.0', as_of: null }
        }));
    });
});
