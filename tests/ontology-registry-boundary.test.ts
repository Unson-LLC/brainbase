// Boundary tests for OntologyRegistry: which entity and relation types a
// registered release exposes, what happens when an unregistered type, relation
// or release is queried, how duplicate registrations resolve, and which
// invariants make the registry refuse a release.
// Everything runs on synthetic releases written to a throwaway directory.
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OntologyError } from '../src/ontology-kernel.js';
import { canonicalJson, sha256 } from '../src/ontology-publication.js';
import { OntologyRegistry } from '../src/ontology-registry.js';

const typeMeta = { description: 'd', identity: 'id', usage: 'u', examples: [], counter_examples: [], owner: 'o' };
const relationMeta = { direction: 'outgoing', cardinality: 'many_to_many', lifecycle: 'active', provenance: 'p', symmetric: false };

function manifest(version = '1.0.0', effectiveAt = '2026-01-01T00:00:00.000Z', overrides: Record<string, unknown> = {}) {
    return {
        version,
        initial_status: 'active',
        effective_at: effectiveAt,
        entity_types: { project: { ...typeMeta }, decision: { ...typeMeta }, note: { ...typeMeta } },
        relation_types: {
            belongs_to_project: { ...relationMeta, from: ['decision', 'note'], to: ['project'] },
            supersedes: { ...relationMeta, from: ['decision'], to: ['decision'] }
        },
        constraints: [],
        inference_rules: [],
        evolution_rules: { history_required_for: ['rename', 'merge'] },
        previous_version: null,
        compatibility: { classification: 'initial' },
        migration: { required: false },
        rollback: { strategy: 'restore_previous_current' },
        governance: {
            decision_id: 'dec_1', scope_entity_id: 'project:demo', proposer_entity_id: 'per_a',
            decider_entity_id: 'per_b', applier_entity_id: 'per_c'
        },
        impact_scope: { graph_scope: 'project:demo' },
        changes: ['initial'],
        ...overrides
    };
}

type ReleaseSpec = {
    version: string;
    effectiveAt?: string;
    signed?: boolean;
    status?: string;
    overrides?: Record<string, unknown>;
    rawBytes?: Buffer;
    entry?: Record<string, unknown>;
};

const temps: string[] = [];
afterEach(() => {
    while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function makeRoot() {
    const rootDir = mkdtempSync(path.join(tmpdir(), 'ontology-registry-boundary-'));
    temps.push(rootDir);
    const configDir = path.join(rootDir, 'config/ontology');
    mkdirSync(path.join(configDir, 'releases'), { recursive: true });
    mkdirSync(path.join(configDir, 'publications'), { recursive: true });
    return { rootDir, configDir };
}

/**
 * Writes a config directory with the given releases. Signed releases get a
 * receipt bound to their bytes and a trust store entry for the signing key.
 */
function writeConfig(releases: ReleaseSpec[], { current }: { current?: unknown } = {}) {
    const { rootDir, configDir } = makeRoot();
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const entries = releases.map((spec, index) => {
        const effectiveAt = spec.effectiveAt ?? '2026-01-01T00:00:00.000Z';
        const release = manifest(spec.version, effectiveAt, spec.overrides);
        const bytes = spec.rawBytes ?? Buffer.from(`${JSON.stringify(release, null, 2)}\n`);
        const fileName = `${spec.version}-${index}.json`;
        writeFileSync(path.join(configDir, 'releases', fileName), bytes);
        const entry: Record<string, unknown> = {
            version: spec.version,
            status: spec.status ?? 'approved',
            effective_at: effectiveAt,
            path: `releases/${fileName}`,
            content_digest_algorithm: 'sha256',
            content_digest: sha256(bytes),
            source_commit_sha: '1'.repeat(40),
            impact_scope: release.impact_scope
        };
        if (spec.signed) {
            const payload = {
                schema_version: '1.0.0',
                release_version: spec.version,
                release_digest: sha256(bytes),
                source_commit_sha: '1'.repeat(40),
                ...release.governance,
                actor_entity_id: release.governance.applier_entity_id,
                impact_scope: release.impact_scope,
                issued_at: effectiveAt
            };
            const receipt = {
                signature_algorithm: 'ed25519',
                key_id: 'test-key',
                payload,
                signature: sign(null, Buffer.from(canonicalJson(payload)), privateKey).toString('base64')
            };
            const receiptBytes = Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`);
            const receiptName = `${spec.version}-${index}.receipt.json`;
            writeFileSync(path.join(configDir, 'publications', receiptName), receiptBytes);
            Object.assign(entry, {
                receipt_path: `publications/${receiptName}`,
                receipt_digest_algorithm: 'sha256',
                receipt_digest: sha256(receiptBytes)
            });
        }
        return { ...entry, ...spec.entry };
    });
    writeFileSync(path.join(configDir, 'index.json'), JSON.stringify({ schema_version: '1.0.0', current, releases: entries }));
    writeFileSync(path.join(configDir, 'trusted-public-keys.json'), JSON.stringify({
        schema_version: '1.0.0',
        keys: { 'test-key': { algorithm: 'ed25519', public_key_pem: publicKey.export({ type: 'spki', format: 'pem' }).toString() } }
    }));
    return { rootDir, configDir };
}

// publicKeyPem is passed explicitly so the result never depends on the
// ONTOLOGY_PUBLICATION_SIGNING_PUBLIC_KEY of the machine running the tests.
function registryFor(rootDir: string) {
    return new OntologyRegistry({ rootDir, publicKeyPem: '' });
}

function caught(fn: () => unknown): any {
    try {
        fn();
    } catch (error) {
        return error;
    }
    throw new Error('expected the call to throw');
}

describe('OntologyRegistry construction boundaries', () => {
    it('refuses an index whose releases are not an array', () => {
        const { rootDir, configDir } = makeRoot();
        writeFileSync(path.join(configDir, 'index.json'), JSON.stringify({ current: '1.0.0', releases: {} }));
        const error = caught(() => registryFor(rootDir));
        expect(error).toBeInstanceOf(OntologyError);
        expect(error.code).toBe('ONTOLOGY_MANIFEST_INVALID');
        expect(error.message).toMatch(/releases must be an array/);
    });

    it('refuses an index that is not valid JSON with a typed error', () => {
        const { rootDir, configDir } = makeRoot();
        writeFileSync(path.join(configDir, 'index.json'), '{ not json');
        const error = caught(() => registryFor(rootDir));
        expect(error).toBeInstanceOf(OntologyError);
        expect(error.code).toBe('ONTOLOGY_MANIFEST_INVALID');
        expect(error.message).toBe('Invalid JSON in ontology index');
        expect(typeof error.details.cause).toBe('string');
    });

    it('refuses a malformed trust store as an invalid manifest', () => {
        const { rootDir, configDir } = makeRoot();
        writeFileSync(path.join(configDir, 'index.json'), JSON.stringify({ releases: [] }));
        writeFileSync(path.join(configDir, 'trusted-public-keys.json'), JSON.stringify({
            schema_version: '1.0.0',
            keys: { 'bad-key': { algorithm: 'rsa', public_key_pem: 'x' } }
        }));
        const error = caught(() => registryFor(rootDir));
        expect(error).toBeInstanceOf(OntologyError);
        expect(error.code).toBe('ONTOLOGY_MANIFEST_INVALID');
        expect(error.message).toMatch(/bad-key/);
    });

    it('surfaces a missing index as a file-system error, not an OntologyError', () => {
        const { rootDir } = makeRoot();
        const error = caught(() => registryFor(rootDir));
        expect(error).not.toBeInstanceOf(OntologyError);
        expect(error.code).toBe('ENOENT');
    });

    it('accepts an empty release list and reports no current release', () => {
        const { rootDir } = writeConfig([]);
        const registry = registryFor(rootDir);
        expect(registry.hasCurrent()).toBe(false);
        const error = caught(() => registry.resolve());
        expect(error.code).toBe('ONTOLOGY_CURRENT_UNAVAILABLE');
    });

    it.each([
        ['missing', undefined],
        ['empty string', ''],
        ['non-string', 1]
    ])('treats a %s current pointer as no current release', (_label, current) => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current });
        const registry = registryFor(rootDir);
        expect(registry.hasCurrent()).toBe(false);
        expect(caught(() => registry.resolve()).code).toBe('ONTOLOGY_CURRENT_UNAVAILABLE');
        // An explicitly requested registered version still resolves.
        expect(registry.resolve({ version: '1.0.0' }).kernel.version).toBe('1.0.0');
    });
});

describe('registered entity and relation types', () => {
    it('exposes the registered entity and relation types of the current release', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true, status: 'active' }], { current: '1.0.0' });
        const { kernel } = registryFor(rootDir).resolve();
        expect(Object.keys(kernel.describe().entity_types).sort()).toEqual(['decision', 'note', 'project']);
        expect(Object.keys(kernel.describe().relation_types).sort()).toEqual(['belongs_to_project', 'supersedes']);
        expect(kernel.getType('note')).toEqual(typeMeta);
        expect(kernel.getRelation('belongs_to_project')).toMatchObject({ from: ['decision', 'note'], to: ['project'] });
    });

    it('returns copies so a caller cannot change the registered definitions', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '1.0.0' });
        const registry = registryFor(rootDir);
        const { kernel, entry } = registry.resolve();
        kernel.getType('note').owner = 'someone-else';
        kernel.getRelation('supersedes').to.push('note');
        entry.version = '9.9.9';
        expect(kernel.getType('note').owner).toBe('o');
        expect(kernel.getRelation('supersedes').to).toEqual(['decision']);
        expect(registry.index.releases[0].version).toBe('1.0.0');
        // Every resolve builds a fresh kernel from the release file.
        expect(registry.resolve().kernel).not.toBe(kernel);
    });

    it('answers an unregistered entity type with ONTOLOGY_TYPE_UNKNOWN', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '1.0.0' });
        const { kernel } = registryFor(rootDir).resolve();
        for (const type of ['task', '', 'Note', 'belongs_to_project']) {
            const error = caught(() => kernel.getType(type));
            expect(error).toBeInstanceOf(OntologyError);
            expect(error.code).toBe('ONTOLOGY_TYPE_UNKNOWN');
            expect(error.details).toEqual({ rule_id: 'entity-type-registered', type });
        }
    });

    it('answers an unregistered relation with ONTOLOGY_RELATION_UNKNOWN', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '1.0.0' });
        const { kernel } = registryFor(rootDir).resolve();
        for (const relation of ['blocks', '', 'note']) {
            const error = caught(() => kernel.getRelation(relation));
            expect(error).toBeInstanceOf(OntologyError);
            expect(error.code).toBe('ONTOLOGY_RELATION_UNKNOWN');
            expect(error.details).toEqual({ rule_id: 'relation-type-registered', relation });
        }
    });

    it('rejects an entity or edge of an unregistered type during validation', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '1.0.0' });
        const { kernel } = registryFor(rootDir).resolve();
        // Validation reports the gap as a violation instead of throwing.
        expect(kernel.validateEntity({ id: 't1', type: 'task', payload: {} })).toEqual({
            valid: false,
            ontology_version: '1.0.0',
            violations: [{ rule_id: 'entity-type-registered', message: 'Unknown ontology type: task', entity_id: 't1', type: 'task' }]
        });
        expect(kernel.validateEdge({ relation: 'blocks', from_type: 'note', to_type: 'project' })).toEqual({
            valid: false,
            ontology_version: '1.0.0',
            violations: [{ rule_id: 'relation-type-registered', message: 'Unknown ontology relation: blocks', relation: 'blocks' }]
        });
        // A registered relation still rejects an endpoint type it was not registered for.
        expect(kernel.validateEdge({ relation: 'supersedes', from_type: 'note', to_type: 'decision' }).violations[0].rule_id)
            .toBe('relation-endpoint-supersedes');
    });

    // Current behaviour, reported as a gap: a name inherited from
    // Object.prototype is not treated as unregistered. The lookup finds the
    // inherited function and structuredClone fails, so the caller gets a
    // DataCloneError instead of ONTOLOGY_TYPE_UNKNOWN.
    it('does not report Object.prototype names as ONTOLOGY_TYPE_UNKNOWN (current behaviour)', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '1.0.0' });
        const { kernel } = registryFor(rootDir).resolve();
        const typeError = caught(() => kernel.getType('toString'));
        expect(typeError).not.toBeInstanceOf(OntologyError);
        expect(typeError.name).toBe('DataCloneError');
        const relationError = caught(() => kernel.getRelation('constructor'));
        expect(relationError).not.toBeInstanceOf(OntologyError);
        expect(relationError.name).toBe('DataCloneError');
    });

    it('keeps the type vocabulary of each registered release separate', () => {
        const { rootDir } = writeConfig([
            { version: '1.0.0', signed: true },
            {
                version: '1.1.0',
                signed: true,
                effectiveAt: '2026-02-01T00:00:00.000Z',
                overrides: { entity_types: { project: { ...typeMeta }, decision: { ...typeMeta }, note: { ...typeMeta }, task: { ...typeMeta } } }
            }
        ], { current: '1.1.0' });
        const registry = registryFor(rootDir);
        expect(registry.resolve().kernel.getType('task')).toEqual(typeMeta);
        expect(caught(() => registry.resolve({ version: '1.0.0' }).kernel.getType('task')).code).toBe('ONTOLOGY_TYPE_UNKNOWN');
        expect(caught(() => registry.resolve({ asOf: '2026-01-15T00:00:00.000Z' }).kernel.getType('task')).code)
            .toBe('ONTOLOGY_TYPE_UNKNOWN');
    });
});

describe('unregistered release lookups', () => {
    it('reports an unknown version with the requested version in the details', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '1.0.0' });
        const error = caught(() => registryFor(rootDir).resolve({ version: '2.0.0' }));
        expect(error).toBeInstanceOf(OntologyError);
        expect(error.code).toBe('ONTOLOGY_VERSION_UNKNOWN');
        expect(error.details).toEqual({ version: '2.0.0', as_of: null });
    });

    it('reports a current pointer to an unregistered version as unknown', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '3.0.0' });
        const registry = registryFor(rootDir);
        expect(registry.hasCurrent()).toBe(true);
        expect(caught(() => registry.resolve()).code).toBe('ONTOLOGY_VERSION_UNKNOWN');
    });

    it('reports an as-of time before every release as unknown', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '1.0.0' });
        const error = caught(() => registryFor(rootDir).resolve({ asOf: '2025-12-31T23:59:59.999Z' }));
        expect(error.code).toBe('ONTOLOGY_VERSION_UNKNOWN');
        expect(error.details).toEqual({ version: null, as_of: '2025-12-31T23:59:59.999Z' });
    });

    it('includes a release effective exactly at the as-of time', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '1.0.0' });
        expect(registryFor(rootDir).resolve({ asOf: '2026-01-01T00:00:00.000Z' }).entry.version).toBe('1.0.0');
    });

    it('rejects an unparseable as-of time as an invalid manifest query', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '1.0.0' });
        const error = caught(() => registryFor(rootDir).resolve({ asOf: 'not-a-date' }));
        expect(error.code).toBe('ONTOLOGY_MANIFEST_INVALID');
        expect(error.message).toBe('Invalid asOf: not-a-date');
    });

    it('lets an explicit version win over an as-of time', () => {
        const { rootDir } = writeConfig([
            { version: '1.0.0', signed: true },
            { version: '1.1.0', signed: true, effectiveAt: '2026-02-01T00:00:00.000Z' }
        ], { current: '1.1.0' });
        expect(registryFor(rootDir).resolve({ version: '1.0.0', asOf: '2026-03-01T00:00:00.000Z' }).entry.version).toBe('1.0.0');
    });

    it('skips unpublished non-current releases when resolving by as-of time', () => {
        const { rootDir } = writeConfig([
            { version: '1.0.0', signed: true },
            { version: '1.1.0', signed: false, effectiveAt: '2026-02-01T00:00:00.000Z' }
        ], { current: '1.0.0' });
        const registry = registryFor(rootDir);
        expect(registry.resolve({ asOf: '2026-03-01T00:00:00.000Z' }).entry.version).toBe('1.0.0');
        // The unpublished release is still reachable by explicit version, as a proposal.
        const proposal = registry.resolve({ version: '1.1.0' });
        expect(proposal.kernel.status).toBe('proposed');
        expect(proposal.publicationVerification).toEqual({ status: 'unverified', reason: 'missing_metadata' });
    });
});

describe('duplicate registrations', () => {
    it('resolves the first index entry when a version is registered twice', () => {
        const { rootDir } = writeConfig([
            { version: '1.0.0', signed: true, overrides: { changes: ['first'] } },
            { version: '1.0.0', signed: true, overrides: { changes: ['second'] } }
        ], { current: '1.0.0' });
        const registry = registryFor(rootDir);
        expect(registry.resolve().kernel.describe().changes).toEqual(['first']);
        expect(registry.resolve({ version: '1.0.0' }).entry.path).toBe('releases/1.0.0-0.json');
    });

    it('keeps the last definition when a release file repeats an entity type key', () => {
        const base = JSON.stringify(manifest(), null, 2);
        const duplicated = base.replace(
            '"entity_types": {',
            `"entity_types": {\n    "note": ${JSON.stringify({ ...typeMeta, owner: 'shadowed' })},`
        );
        expect(duplicated).not.toBe(base);
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true, rawBytes: Buffer.from(duplicated) }], { current: '1.0.0' });
        const { kernel } = registryFor(rootDir).resolve();
        expect(kernel.getType('note').owner).toBe('o');
        expect(Object.keys(kernel.describe().entity_types).filter((type) => type === 'note')).toHaveLength(1);
    });
});

describe('release invariants', () => {
    it('refuses a release whose bytes do not match the registered digest', () => {
        const { rootDir } = writeConfig([
            { version: '1.0.0', signed: true, entry: { content_digest: 'a'.repeat(64) } }
        ], { current: '1.0.0' });
        const error = caught(() => registryFor(rootDir).resolve());
        expect(error.code).toBe('ONTOLOGY_DIGEST_MISMATCH');
        expect(error.details).toMatchObject({ version: '1.0.0', expected: 'a'.repeat(64) });
    });

    it('refuses a digest algorithm other than sha256 even when the digest matches', () => {
        const { rootDir } = writeConfig([
            { version: '1.0.0', signed: true, entry: { content_digest_algorithm: 'SHA256' } }
        ], { current: '1.0.0' });
        expect(caught(() => registryFor(rootDir).resolve()).code).toBe('ONTOLOGY_DIGEST_MISMATCH');
    });

    it.each([
        ['parent traversal', '../index.json'],
        ['a sibling directory', 'publications/1.0.0-0.receipt.json'],
        ['an absolute path', '/etc/hostname']
    ])('refuses a release path outside releases/ (%s)', (_label, releasePath) => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true, entry: { path: releasePath } }], { current: '1.0.0' });
        const error = caught(() => registryFor(rootDir).resolve());
        expect(error.code).toBe('ONTOLOGY_MANIFEST_INVALID');
        expect(error.details).toEqual({ path: releasePath });
    });

    it('refuses a release file whose version or effective time differs from the index', () => {
        const versionMismatch = writeConfig([
            { version: '1.0.0', signed: true, overrides: { version: '1.0.1' } }
        ], { current: '1.0.0' });
        expect(caught(() => registryFor(versionMismatch.rootDir).resolve()).details).toMatchObject({
            index_version: '1.0.0', manifest_version: '1.0.1'
        });
        const timeMismatch = writeConfig([
            { version: '1.0.0', signed: true, overrides: { effective_at: '2026-06-01T00:00:00.000Z' } }
        ], { current: '1.0.0' });
        expect(caught(() => registryFor(timeMismatch.rootDir).resolve()).code).toBe('ONTOLOGY_MANIFEST_INVALID');
    });

    it('refuses a release file that is not valid JSON', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true, rawBytes: Buffer.from('{ broken') }], { current: '1.0.0' });
        const error = caught(() => registryFor(rootDir).resolve());
        expect(error.code).toBe('ONTOLOGY_MANIFEST_INVALID');
        expect(error.message).toBe('Invalid JSON in ontology release 1.0.0');
    });

    it('refuses a release with an empty entity or relation vocabulary', () => {
        const noTypes = writeConfig([{ version: '1.0.0', signed: true, overrides: { entity_types: {} } }], { current: '1.0.0' });
        expect(caught(() => registryFor(noTypes.rootDir).resolve()).message).toMatch(/vocabulary must not be empty/);
        const noRelations = writeConfig([{ version: '1.0.0', signed: true, overrides: { relation_types: {} } }], { current: '1.0.0' });
        expect(caught(() => registryFor(noRelations.rootDir).resolve()).message).toMatch(/vocabulary must not be empty/);
    });

    it('refuses types and relations with incomplete registration metadata', () => {
        const { owner: _owner, ...typeWithoutOwner } = typeMeta;
        const { symmetric: _symmetric, ...relationWithoutDirectionality } = relationMeta;
        const { rootDir } = writeConfig([{
            version: '1.0.0',
            signed: true,
            overrides: {
                entity_types: { project: { ...typeMeta }, note: typeWithoutOwner },
                relation_types: { belongs_to_project: { ...relationWithoutDirectionality, from: ['note'], to: ['project'] } }
            }
        }], { current: '1.0.0' });
        const error = caught(() => registryFor(rootDir).resolve());
        expect(error.code).toBe('ONTOLOGY_MANIFEST_INVALID');
        expect(error.details).toEqual({ invalid_types: ['note'], invalid_relations: ['belongs_to_project'] });
    });

    it('refuses to serve an unsigned current release as published', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: false }], { current: '1.0.0' });
        const error = caught(() => registryFor(rootDir).resolve());
        expect(error.code).toBe('ONTOLOGY_PUBLICATION_UNVERIFIED');
        expect(error.details).toMatchObject({ http_status: 503, version: '1.0.0', reason: 'missing_metadata' });
    });

    it('refuses a retired or receipt-claiming release whose receipt does not verify', () => {
        const retired = writeConfig([{ version: '1.0.0', signed: false, status: 'retired' }]);
        expect(caught(() => registryFor(retired.rootDir).resolve({ version: '1.0.0' })).code).toBe('ONTOLOGY_PUBLICATION_UNVERIFIED');
        const partial = writeConfig([{ version: '1.0.0', signed: false, entry: { receipt_path: 'publications/none.json' } }]);
        expect(caught(() => registryFor(partial.rootDir).resolve({ version: '1.0.0' })).details)
            .toMatchObject({ reason: 'incomplete_metadata' });
    });

    it('derives the effective status from the current pointer and publication', () => {
        const { rootDir } = writeConfig([
            { version: '1.0.0', signed: true, status: 'retired' },
            { version: '1.1.0', signed: true, effectiveAt: '2026-02-01T00:00:00.000Z', status: 'active' },
            { version: '1.2.0', signed: true, effectiveAt: '2026-03-01T00:00:00.000Z', status: 'approved' }
        ], { current: '1.1.0' });
        const registry = registryFor(rootDir);
        expect(registry.resolve({ version: '1.0.0' }).kernel.status).toBe('retired');
        expect(registry.resolve().kernel.status).toBe('active');
        expect(registry.resolve({ version: '1.2.0' }).kernel.status).toBe('approved');
        expect(registry.resolve().publicationVerification).toMatchObject({ status: 'verified', trust_source: 'git_trust_store' });
    });
});

describe('historical interpretation of unregistered versions', () => {
    it('returns an unverified result when no version or as-of time is given', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '1.0.0' });
        const result = registryFor(rootDir).interpretHistory({ entities: [] });
        expect(result).toMatchObject({
            verification: 'unverified',
            ontology_version: null,
            resolved_ontology_version: null,
            unverified_reason: { code: 'ONTOLOGY_HISTORY_VERSION_UNRESOLVED' }
        });
    });

    it('returns an unverified result when the as-of time precedes every release', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '1.0.0' });
        const result = registryFor(rootDir).interpretHistory({}, { asOf: '2025-01-01T00:00:00.000Z' });
        expect(result).toMatchObject({
            verification: 'unverified',
            interpretation_as_of: '2025-01-01T00:00:00.000Z',
            unverified_reason: { code: 'ONTOLOGY_VERSION_UNKNOWN' }
        });
    });

    it('throws when a recorded or requested version is not registered', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '1.0.0' });
        const registry = registryFor(rootDir);
        expect(caught(() => registry.interpretHistory({ ontology_version: '9.0.0' })).code).toBe('ONTOLOGY_VERSION_UNKNOWN');
        expect(caught(() => registry.interpretHistory({}, { version: '9.0.0' })).code).toBe('ONTOLOGY_VERSION_UNKNOWN');
    });

    it('throws when the requested version disagrees with the recorded one', () => {
        const { rootDir } = writeConfig([{ version: '1.0.0', signed: true }], { current: '1.0.0' });
        const error = caught(() => registryFor(rootDir).interpretHistory({ ontology_version: '1.0.0' }, { version: '1.1.0' }));
        expect(error.code).toBe('ONTOLOGY_HISTORY_VERSION_MISMATCH');
        expect(error.details).toEqual({ requested_version: '1.1.0', recorded_version: '1.0.0' });
    });

    it('treats an unpublished recorded version as unverified instead of interpreting it', () => {
        const { rootDir } = writeConfig([
            { version: '1.0.0', signed: true },
            { version: '1.1.0', signed: false, effectiveAt: '2026-02-01T00:00:00.000Z' }
        ], { current: '1.0.0' });
        const result = registryFor(rootDir).interpretHistory({ ontology_version: '1.1.0' });
        expect(result).toMatchObject({
            verification: 'unverified',
            recorded_ontology_version: '1.1.0',
            unverified_reason: { code: 'ONTOLOGY_PUBLICATION_UNVERIFIED' }
        });
    });
});
