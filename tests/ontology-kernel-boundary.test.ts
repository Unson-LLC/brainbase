import { describe, expect, it } from 'vitest';
import { OntologyKernel } from '../src/ontology-kernel.js';

const typeMeta = {
    description: 'Test entity', identity: 'id', usage: 'test', examples: [], counter_examples: [], owner: 'test'
};
const kernel = new OntologyKernel({
    manifest: {
        version: '1.0.0',
        initial_status: 'active',
        effective_at: '2026-01-01T00:00:00.000Z',
        entity_types: { note: typeMeta, project: typeMeta },
        relation_types: {
            belongs_to_project: {
                from: ['note'], to: ['project'], direction: 'outgoing', cardinality: 'many_to_many',
                lifecycle: 'active', provenance: 'test', symmetric: false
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
        changes: ['initial']
    }
});

describe('OntologyKernel.validateSnapshot edge references', () => {
    const note = { id: 'note:1', type: 'note' };
    const project = { id: 'project:1', type: 'project' };
    const edge = { id: 'edge:1', relation: 'belongs_to_project', from_id: note.id, to_id: project.id };

    it('resolves both endpoint types from the referenced entities', () => {
        expect(kernel.validateSnapshot({ entities: [project, note], edges: [edge] })).toEqual({
            valid: true, verification: 'verified', ontology_version: '1.0.0', violations: []
        });
    });

    it.each([
        { missing: 'source', entities: [project], ids: [note.id] },
        { missing: 'target', entities: [note], ids: [project.id] },
        { missing: 'source and target', entities: [], ids: [note.id, project.id] }
    ])('reports only the missing $missing IDs and skips endpoint type validation', ({ entities, ids }) => {
        expect(kernel.validateSnapshot({ entities, edges: [edge] })).toEqual({
            valid: false,
            verification: 'verified',
            ontology_version: '1.0.0',
            violations: [{
                rule_id: 'edge-reference-integrity',
                message: 'Edge endpoints must reference entities in the snapshot',
                edge_id: edge.id,
                missing_endpoint_ids: ids
            }]
        });
    });

    it('reports a type violation when both IDs resolve in the wrong direction', () => {
        const reversed = { ...edge, from_id: project.id, to_id: note.id };
        const result = kernel.validateSnapshot({ entities: [note, project], edges: [reversed] });
        expect(result.valid).toBe(false);
        expect(result.violations).toEqual([{
            rule_id: 'relation-endpoint-belongs_to_project',
            message: 'Invalid belongs_to_project endpoint',
            relation: edge.relation,
            from_type: 'project',
            to_type: 'note'
        }]);
    });
});
