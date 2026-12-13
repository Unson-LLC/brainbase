import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { createEmptyIndex } from '../src/entity-indexer.js';
import { resolveEntities } from '../src/indexer/index.js';
import { applyPersonMembership } from '../src/sources/graphapi-source.js';
import type { GraphEdgeRecord, GraphEntity } from '../src/sources/graphapi-source.js';

const root = process.cwd();

// Growin 3-C (#1224) added the source reference to two exported types. A consumer
// that builds the earlier shape must keep compiling: before this fix it failed with
// TS2739 (EntityResolverCandidate.source_reference / source_status) and TS2741
// (GraphPersonMembership.evidence), while b87ee375 compiled the same code.
describe('@unson/brainbase-mcp indexer and graphapi-source public types stay backwards compatible', () => {
    it('compiles a consumer of the earlier candidate and membership shapes under strict tsc', async () => {
        const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
        expect(manifest.exports['./indexer']).toEqual({ types: './dist/indexer/index.d.ts', import: './dist/indexer/index.js' });
        expect(manifest.exports['./sources/graphapi-source']).toEqual({
            types: './dist/sources/graphapi-source.d.ts',
            import: './dist/sources/graphapi-source.js'
        });
        const isolatedRoot = await mkdtemp(path.join(os.tmpdir(), 'brainbase-provenance-types-'));
        try {
            const packageRoot = path.join(isolatedRoot, 'node_modules', '@unson', 'brainbase-mcp');
            await cp(path.join(root, 'dist'), path.join(packageRoot, 'dist'), { recursive: true });
            await writeFile(path.join(packageRoot, 'package.json'), JSON.stringify(manifest));
            await writeFile(path.join(isolatedRoot, 'package.json'), '{"type":"module"}');
            await writeFile(path.join(isolatedRoot, 'consumer.ts'), `
import type { EntityResolverCandidate } from '@unson/brainbase-mcp/indexer';
import type { GraphPersonMembership } from '@unson/brainbase-mcp/sources/graphapi-source';

// The shapes published before the source reference keep compiling.
const candidate: EntityResolverCandidate = {
  entity_id: 'person:fixture-a', type: 'person', name: 'Fixture A', aliases: [],
  matched_terms: ['fixture'], matched_fields: ['name'], score: 85, confidence: 'medium', why: 'fixture',
};
const membership: GraphPersonMembership = { status: 'none', org_ids: [], org_names: [] };
// A consumer that reads the new fields handles their absence.
const status: string = candidate.source_status ?? 'missing';
const evidenceCount: number = (membership.evidence ?? []).length;
void status; void evidenceCount;
`);
            let diagnostics = '';
            try {
                execFileSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'),
                    '--noEmit', '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
                    'consumer.ts'
                ], { cwd: isolatedRoot, encoding: 'utf8' });
            } catch (error) {
                diagnostics = String((error as { stdout?: string }).stdout ?? error);
            }
            // Name the TS2739 / TS2741 diagnostics when the earlier shapes stop compiling.
            expect(diagnostics).toBe('');
        } finally {
            await rm(isolatedRoot, { recursive: true, force: true });
        }
    // A strict tsc run takes over 30s on the shared CI machine under load.
    }, 60_000);

    it('still sets the source reference and membership evidence at runtime', () => {
        const people: GraphEntity[] = [
            { entity_id: 'org_fixture', entity_type: 'org', payload: { name: 'Fixture Org' } },
            {
                entity_id: 'per_fixture', entity_type: 'person',
                payload: { name: 'Fixture Person', provenance: 37 },
            },
            { entity_id: 'per_bare', entity_type: 'person', payload: { name: 'Fixture Person' } },
        ] as GraphEntity[];
        const edges: GraphEdgeRecord[] = [{
            id: 'edge_fixture', from_id: 'per_fixture', to_id: 'org_fixture', rel_type: 'member_of',
            payload: { description: 'Fixture roster lists the person.', source_refs: [37] },
        } as GraphEdgeRecord];
        const [, withEdge, bare] = applyPersonMembership(people, edges, Date.parse('2026-12-08T00:00:00Z'));
        expect(withEdge.membership?.evidence).toEqual([expect.objectContaining({
            org_id: 'org_fixture', edge_id: 'edge_fixture', source_status: 'present', evidence_status: 'present',
            source_reference: { source_refs: [37] },
        })]);
        expect(bare.membership).toEqual({ status: 'none', org_ids: [], org_names: [], evidence: [] });

        const index = createEmptyIndex();
        index.people.set('per_fixture', {
            id: 'per_fixture', type: 'person', name: 'Fixture Person', org_tags: [], projects: [], aliases: [],
            source_reference: { provenance: 37 }, source_status: 'present',
        } as never);
        index.people.set('per_bare', {
            id: 'per_bare', type: 'person', name: 'Fixture Person', org_tags: [], projects: [], aliases: [],
        } as never);
        const candidates = resolveEntities(index, { query: 'Fixture Person' }).candidates;
        expect(candidates.map(item => [item.entity_id, item.source_status, item.source_reference])).toEqual([
            ['per_bare', 'missing', {}],
            ['per_fixture', 'present', { provenance: 37 }],
        ]);
        for (const item of candidates) {
            expect(item.source_reference).toBeDefined();
            expect(item.source_status).toMatch(/^(present|missing)$/);
        }
    });
});
