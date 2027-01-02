import { describe, expect, it } from 'vitest';
import {
    applyGraphOperations,
    buildGraphPlan,
    hashGraphSnapshot,
    validateGraphSnapshot
} from '../src/graph-maintenance-engine.js';

const snapshot = {
    project_code: 'brainbase',
    entities: [{
        id: 'dec_phase0', entity_type: 'decision', project_code: 'brainbase',
        payload: { title: 'Phase 0', status: 'draft', aliases: ['P0'] },
        role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1
    }],
    edges: []
};

describe('Graph maintenance Phase 0 contract', () => {
    it('external_entitiesを持たないlegacy snapshotのhash互換性を維持する', () => {
        const legacy = { project_code: 'brainbase', entities: [], edges: [] };
        expect(hashGraphSnapshot(legacy)).toBe('sha256:dcf222d0c4dfb351d591e4041ca4d56906632ab9d5588813e4107b100048024d');
    });

    it('Snapshot → Dry Run → Patch → Validation → Rollbackで元状態へ戻る', () => {
        const before = structuredClone(snapshot);
        before.hash = hashGraphSnapshot(before);
        const plan = buildGraphPlan(before, {
            project_code: 'brainbase',
            idempotency_key: 'phase0-acceptance-1',
            reason: 'Phase 0 acceptance test',
            operations: [{
                operation: 'patch_entity', entity_id: 'dec_phase0', expected_version: 1,
                patch: { status: 'approved' }
            }]
        });

        expect(plan.dry_run).toBe(true);
        expect(plan.before_hash).toBe(before.hash);
        expect(plan.after.entities[0]).toMatchObject({ version: 2, payload: { status: 'approved' } });
        expect(validateGraphSnapshot(plan.after).valid).toBe(true);

        const rolledBack = structuredClone(plan.before);
        rolledBack.hash = hashGraphSnapshot(rolledBack);
        expect(rolledBack).toEqual(before);
    });

    it('理由、件数上限、expected_version、scopeを必須ガードにする', () => {
        expect(() => buildGraphPlan(snapshot, { project_code: 'brainbase', idempotency_key: 'x', operations: [] }))
            .toThrow('reason is required');
        expect(() => buildGraphPlan(snapshot, {
            project_code: 'other', idempotency_key: 'x', reason: 'test', operations: []
        })).toThrow('project scope mismatch');
        expect(() => buildGraphPlan(snapshot, {
            project_code: 'brainbase', idempotency_key: 'x', reason: 'test', max_operations: 1,
            operations: [
                { operation: 'patch_entity', entity_id: 'dec_phase0', expected_version: 1, patch: {} },
                { operation: 'patch_entity', entity_id: 'dec_phase0', expected_version: 1, patch: {} }
            ]
        })).toThrow('bulk operation limit exceeded');
        expect(() => applyGraphOperations(snapshot, [{
            operation: 'patch_entity', entity_id: 'dec_phase0', expected_version: 2, patch: {}
        }], { projectCode: 'brainbase' })).toThrow('expected_version conflict');
    });

    it('Sensitivity引き下げとActive DecisionのGateなしRetireを拒否する', () => {
        const restricted = structuredClone(snapshot);
        restricted.entities[0].sensitivity = 'restricted';
        expect(() => applyGraphOperations(restricted, [{
            operation: 'patch_entity', entity_id: 'dec_phase0', expected_version: 1,
            sensitivity: 'internal', patch: {}
        }], { projectCode: 'brainbase' })).toThrow('sensitivity cannot be lowered');
        expect(() => applyGraphOperations(snapshot, [{
            operation: 'retire_entity', entity_id: 'dec_phase0', expected_version: 1
        }], { projectCode: 'brainbase' })).toThrow('human_gate_receipt is required');
    });

    it('retired Projectだけを復元し、正本メタデータを保持する', () => {
        const project = {
            id: 'brainbase', entity_type: 'project', project_code: 'brainbase',
            payload: {
                name: 'Brainbase', catalog_project_id: 'brainbase', catalog_version: 1,
                source_ref: 'project-catalog:brainbase@1'
            },
            role_min: 'member', sensitivity: 'internal', lifecycle_status: 'retired', version: 3
        };
        const retired = { project_code: 'brainbase', entities: [project], edges: [] };
        const originalPayload = structuredClone(project.payload);

        const after = applyGraphOperations(retired, [{
            operation: 'reactivate_project', entity_id: project.id, expected_version: 3
        }], { projectCode: 'brainbase' });

        expect(after.entities[0]).toMatchObject({ lifecycle_status: 'active', version: 4 });
        expect(after.entities[0].payload).toEqual(originalPayload);
        expect(() => applyGraphOperations(after, [{
            operation: 'reactivate_project', entity_id: project.id, expected_version: 4
        }], { projectCode: 'brainbase' })).toThrow('requires a retired Project');

        const retiredPerson = structuredClone(retired);
        retiredPerson.entities[0].entity_type = 'person';
        expect(() => applyGraphOperations(retiredPerson, [{
            operation: 'reactivate_project', entity_id: project.id, expected_version: 3
        }], { projectCode: 'brainbase' })).toThrow('requires a Project entity');
    });

    it('edge version、edge ID重複、endpoint key重複を検証し、top-level validを常に返す', () => {
        const entities = [
            { id: 'entity_a', entity_type: 'person', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 },
            { id: 'entity_b', entity_type: 'person', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }
        ];
        const invalid = {
            project_code: 'brainbase', entities,
            edges: [
                { id: 'edge_duplicate', from_id: 'entity_a', to_id: 'entity_b', rel_type: 'reports_to', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 0 },
                { id: 'edge_duplicate', from_id: 'entity_a', to_id: 'entity_b', rel_type: 'reports_to', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }
            ]
        };
        const validation = validateGraphSnapshot(invalid);
        expect(validation.valid).toBe(false);
        expect(validation).toMatchObject({ valid: false, counts: { issues: 3 } });
        expect(validation.issues.map((issue) => issue.category)).toEqual(expect.arrayContaining(['edge_version', 'duplicate_edge_id', 'duplicate_edge']));
        expect(() => buildGraphPlan(invalid, {
            project_code: 'brainbase', idempotency_key: 'invalid-edge', reason: 'reject invalid edge state', operations: []
        })).not.toThrow();
    });

    it('既存のorphanを増やさない保守planを許可し、新しい違反は拒否する', () => {
        const existingOrphan = {
            project_code: 'brainbase',
            entities: [
                { id: 'person_bad', entity_type: 'person', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 },
                { id: 'person_good', entity_type: 'person', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }
            ],
            edges: [
                { id: 'edge_orphan', from_id: 'missing', to_id: 'person_good', rel_type: 'knows', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }
            ]
        };
        const plan = buildGraphPlan(existingOrphan, {
            project_code: 'brainbase', idempotency_key: 'cleanup-existing-invalid', reason: 'quarantine malformed person',
            operations: [
                { operation: 'retire_entity', entity_id: 'person_bad', expected_version: 1 },
                { operation: 'upsert_edge', edge_id: 'edge_superseded', from_id: 'person_bad', to_id: 'person_good', rel_type: 'superseded_by', expected_version: 0 }
            ]
        });
        expect(plan.validation).toMatchObject({ valid: false, counts: { orphans: 1 } });
        expect(plan.after.edges).toHaveLength(2);

        expect(() => applyGraphOperations(existingOrphan, [{
            operation: 'upsert_edge', edge_id: 'edge_new_orphan', from_id: 'person_bad', to_id: 'missing',
            rel_type: 'knows', expected_version: 0
        }], { projectCode: 'brainbase' })).toThrow('Unknown entity: missing');
    });

    it('cross-scope edge IDを再利用せず、endpoint scopeと既存edge IDの取り違えを拒否する', () => {
        const crossScope = {
            project_code: 'brainbase',
            entities: [
                { id: 'entity_a', entity_type: 'person', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 },
                { id: 'entity_b', entity_type: 'person', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 },
                { id: 'entity_other', entity_type: 'person', project_code: 'other', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }
            ],
            edges: [{ id: 'edge_from_other_tenant', from_id: 'entity_other', to_id: 'entity_a', rel_type: 'knows', project_code: 'other', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }]
        };
        expect(() => applyGraphOperations(crossScope, [{
            operation: 'upsert_edge', edge_id: 'edge_from_other_tenant', from_id: 'entity_a', to_id: 'entity_b',
            rel_type: 'knows', expected_version: 0
        }], { projectCode: 'brainbase' })).toThrow('edge id conflict');
        expect(() => applyGraphOperations(crossScope, [{
            operation: 'upsert_edge', from_id: 'entity_a', to_id: 'entity_other', rel_type: 'knows', expected_version: 0,
            edge_id: 'edge_new'
        }], { projectCode: 'brainbase' })).toThrow('edge endpoint project scope mismatch');
    });

    it('同一組織external OrgへのApp所有関係だけを跨Projectで許可する', () => {
        const ownerSnapshot = {
            project_code: 'sampleapp',
            entities: [{
                id: 'app_sampleapp', entity_type: 'app', project_code: 'sampleapp', payload: {},
                role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1
            }],
            external_entities: [{
                id: 'org_northwind', entity_type: 'org', project_code: 'northwind',
                reference_scope: 'same_organization', role_min: 'member', sensitivity: 'internal',
                lifecycle_status: 'active', version: 1
            }],
            edges: []
        };
        const ownerEdge = {
            operation: 'upsert_edge', edge_id: 'edge_sampleapp_owner', from_id: 'app_sampleapp',
            to_id: 'org_northwind', rel_type: 'owned_by', expected_version: 0
        };
        const applied = applyGraphOperations(ownerSnapshot, [ownerEdge], { projectCode: 'sampleapp' });
        expect(applied.edges[0]).toMatchObject({
            from_id: 'app_sampleapp', to_id: 'org_northwind', rel_type: 'owned_by', project_code: 'sampleapp'
        });
        expect(validateGraphSnapshot(applied).valid).toBe(true);

        for (const changed of [
            { rel_type: 'related_to' },
            { to_id: 'missing' }
        ]) {
            expect(() => applyGraphOperations(ownerSnapshot, [{ ...ownerEdge, ...changed }], { projectCode: 'sampleapp' })).toThrow();
        }
        for (const changed of [
            { reference_scope: 'cross_tenant' },
            { entity_type: 'person' },
            { lifecycle_status: 'retired' }
        ]) {
            const invalid = structuredClone(ownerSnapshot);
            Object.assign(invalid.external_entities[0], changed);
            expect(() => applyGraphOperations(invalid, [ownerEdge], { projectCode: 'sampleapp' }))
                .toThrow('edge endpoint project scope mismatch');
        }
    });

    it('同一組織の人→会社の所属（member_of）だけを跨Projectで許可する', () => {
        const entity = (id: string, entityType: string, projectCode: string, extra: Record<string, unknown> = {}) => ({
            id, entity_type: entityType, project_code: projectCode, payload: {},
            role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1, ...extra
        });
        const reference = (id: string, entityType: string, projectCode: string, extra: Record<string, unknown> = {}) => ({
            id, entity_type: entityType, project_code: projectCode, reference_scope: 'same_organization',
            role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1, ...extra
        });
        const membershipSnapshot = {
            project_code: 'unson',
            entities: [
                entity('org_unson', 'org', 'unson'),
                entity('per_local', 'person', 'shared_people'),
                entity('proj_unson', 'project', 'unson')
            ],
            external_entities: [
                reference('per_sato', 'person', 'brainbase'),
                reference('org_partner', 'org', 'partner_project'),
                reference('app_other', 'app', 'other')
            ],
            edges: []
        };
        const membership = (fromId: string, toId: string, extra: Record<string, unknown> = {}) => ({
            operation: 'upsert_edge', edge_id: `edge_${fromId}_${toId}`, from_id: fromId, to_id: toId,
            rel_type: 'member_of', expected_version: 0, ...extra
        });

        // A local person of another project, and a same-organization reference person, join a local company.
        const local = applyGraphOperations(membershipSnapshot, [membership('per_local', 'org_unson')], { projectCode: 'unson' });
        expect(local.edges[0]).toMatchObject({ from_id: 'per_local', to_id: 'org_unson', rel_type: 'member_of', project_code: 'unson', lifecycle_status: 'active' });
        expect(validateGraphSnapshot(local).valid).toBe(true);
        const referenced = applyGraphOperations(membershipSnapshot, [membership('per_sato', 'org_unson')], { projectCode: 'unson' });
        expect(referenced.edges[0]).toMatchObject({ from_id: 'per_sato', to_id: 'org_unson', project_code: 'unson' });
        expect(validateGraphSnapshot(referenced).valid).toBe(true);
        // A same-organization company of another project; the edge stays with the local person.
        const otherCompany = applyGraphOperations(membershipSnapshot, [membership('per_local', 'org_partner')], { projectCode: 'unson' });
        expect(otherCompany.edges[0]).toMatchObject({ to_id: 'org_partner', project_code: 'shared_people' });

        // Not a membership of a person in a company: refused as before.
        expect(() => applyGraphOperations(membershipSnapshot, [membership('per_sato', 'org_unson', { rel_type: 'knows' })], { projectCode: 'unson' }))
            .toThrow('Unknown entity: per_sato');
        expect(() => applyGraphOperations(membershipSnapshot, [membership('per_local', 'org_partner', { rel_type: 'related_to' })], { projectCode: 'unson' }))
            .toThrow('edge endpoint project scope mismatch');
        expect(() => applyGraphOperations(membershipSnapshot, [membership('per_local', 'proj_unson')], { projectCode: 'unson' }))
            .toThrow('edge endpoint project scope mismatch');
        expect(() => applyGraphOperations(membershipSnapshot, [membership('per_local', 'app_other')], { projectCode: 'unson' }))
            .toThrow('edge endpoint project scope mismatch');
        expect(() => applyGraphOperations(membershipSnapshot, [membership('app_other', 'org_unson')], { projectCode: 'unson' }))
            .toThrow('Unknown entity: app_other');

        // Another organization's person or company, or an ended one, is never a membership endpoint.
        for (const [id, changed, message] of [
            ['per_sato', { reference_scope: 'cross_tenant' }, 'Unknown entity: per_sato'],
            ['per_sato', { lifecycle_status: 'retired' }, 'Unknown entity: per_sato'],
            ['org_partner', { reference_scope: 'cross_tenant' }, 'edge endpoint project scope mismatch'],
            ['org_partner', { lifecycle_status: 'retired' }, 'edge endpoint project scope mismatch']
        ] as const) {
            const invalid = structuredClone(membershipSnapshot);
            Object.assign(invalid.external_entities.find((item) => item.id === id)!, changed);
            const operation = id === 'per_sato' ? membership('per_sato', 'org_unson') : membership('per_local', 'org_partner');
            expect(() => applyGraphOperations(invalid, [operation], { projectCode: 'unson' })).toThrow(message);
        }
    });

    it('同一組織の会社→計画対象Projectのrelated_toとProject→Appのdepends_onだけを跨Projectで許可する', () => {
        const local = (id: string, entityType: string, projectCode: string) => ({
            id, entity_type: entityType, project_code: projectCode, payload: { name: 'LOCAL_SECRET_NAME' },
            role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1
        });
        const reference = (id: string, entityType: string, projectCode: string, extra: Record<string, unknown> = {}) => ({
            id, entity_type: entityType, project_code: projectCode, reference_scope: 'same_organization',
            role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1, ...extra
        });
        const base = {
            project_code: 'plan',
            entities: [local('proj_a', 'project', 'plan'), local('proj_b', 'project', 'plan'), local('app_local', 'app', 'plan'),
                local('init_local', 'initiative', 'plan')],
            external_entities: [
                reference('org_x', 'org', 'other'), reference('org_y', 'org', 'other'),
                reference('app_x', 'app', 'other'), reference('proj_ext', 'project', 'other'),
                reference('prod_x', 'product', 'other'), reference('init_x', 'initiative', 'other')
            ],
            edges: [] as any[]
        };
        const edge = (fromId: string, toId: string, relType: string, extra: Record<string, unknown> = {}) => ({
            operation: 'upsert_edge', edge_id: `edge_${fromId}_${toId}_${relType}`, from_id: fromId, to_id: toId,
            rel_type: relType, expected_version: 0, ...extra
        });
        const apply = (snapshot: any, operations: any[]) => applyGraphOperations(snapshot, operations, { projectCode: 'plan' });
        const messageOf = (run: () => unknown): string => {
            try { run(); } catch (error: any) { return JSON.stringify({ message: error.message, ...error }); }
            throw new Error('expected rejection');
        };

        // 3 related_to (org -> project) and 2 depends_on (project -> app), planned, applied, read back and reverted.
        const lines = [
            edge('org_x', 'proj_a', 'related_to'), edge('org_x', 'proj_b', 'related_to'), edge('org_y', 'proj_a', 'related_to'),
            edge('proj_a', 'app_x', 'depends_on'), edge('proj_b', 'app_x', 'depends_on')
        ];
        const plan = buildGraphPlan(base, { project_code: 'plan', reason: 'cross project lines', idempotency_key: 'k1', operations: lines });
        expect(plan.validation.valid).toBe(true);
        expect(plan.after.edges).toHaveLength(5);
        expect(plan.after.edges.filter((item: any) => item.rel_type === 'related_to').every((item: any) => item.project_code === 'plan')).toBe(true);
        expect(plan.after.edges.every((item: any) => item.lifecycle_status === 'active')).toBe(true);
        const byId = (items: any[]) => [...items].sort((a, b) => a.id.localeCompare(b.id));
        expect(byId(plan.after.external_entities)).toEqual(byId(base.external_entities));
        const applied = apply(base, lines);
        expect(applied.hash).toBe(plan.after_hash);
        expect(validateGraphSnapshot(applied).valid).toBe(true);

        // Ending (retire) and reverting (delete) a line work on the same lines.
        const retired = apply(applied, [{ operation: 'retire_edge', edge_id: 'edge_org_x_proj_a_related_to', expected_version: 1 }]);
        expect(retired.edges.find((item: any) => item.id === 'edge_org_x_proj_a_related_to')).toMatchObject({ lifecycle_status: 'retired', version: 2 });
        const reverted = apply(applied, lines.map((line) => ({ operation: 'delete_edge', edge_id: line.edge_id, expected_version: 1 })));
        expect(reverted.edges).toEqual([]);
        expect(validateGraphSnapshot(reverted).valid).toBe(true);

        // Refusals keep the old fixed wording and never carry the counterpart's name or payload.
        const mismatch = 'edge endpoint project scope mismatch';
        const cases: Array<[string, any, any]> = [
            ['reverse related_to', base, edge('proj_a', 'org_x', 'related_to')],
            ['reverse depends_on', base, edge('app_x', 'proj_a', 'depends_on')],
            ['other rel_type org -> project', base, edge('org_x', 'proj_a', 'knows')],
            ['related_to from a non-org', base, edge('app_x', 'proj_a', 'related_to')],
            ['related_to to an external project', base, edge('org_x', 'proj_ext', 'related_to')],
            ['related_to to a non-project', base, edge('org_x', 'app_local', 'related_to')],
            ['depends_on to a product', base, edge('proj_a', 'prod_x', 'depends_on')],
            ['depends_on to a project', base, edge('proj_a', 'proj_ext', 'depends_on')],
            ['depends_on to an initiative', base, edge('proj_a', 'init_x', 'depends_on')],
            ['depends_on from a non-project', base, edge('init_local', 'app_x', 'depends_on')]
        ];
        for (const [label, snapshot, operation] of cases) {
            const text = messageOf(() => apply(snapshot, [operation]));
            expect(text, label).toMatch(/Unknown entity|edge endpoint project scope mismatch/);
            expect(text, label).not.toContain('LOCAL_SECRET_NAME');
        }
        for (const [relType, fromId, toId] of [['related_to', 'org_x', 'proj_a'], ['depends_on', 'proj_a', 'app_x']]) {
            const operation = edge(fromId, toId, relType);
            const counterpart = relType === 'related_to' ? 'org_x' : 'app_x';
            for (const changed of [
                { reference_scope: 'cross_tenant' }, { reference_scope: undefined },
                { lifecycle_status: 'retired' }, { entity_type: 'person' }
            ]) {
                const invalid = structuredClone(base);
                Object.assign(invalid.external_entities.find((item) => item.id === counterpart)!, changed);
                const text = messageOf(() => apply(invalid, [operation]));
                expect(text).toMatch(/Unknown entity|edge endpoint project scope mismatch/);
            }
            // Counterpart absent (missing or no access) reads the same as any other missing id.
            const absent = structuredClone(base);
            absent.external_entities = absent.external_entities.filter((item) => item.id !== counterpart);
            const absentText = messageOf(() => apply(absent, [operation]));
            expect(absentText).not.toContain('LOCAL_SECRET_NAME');
            // A retired local endpoint is refused too.
            const localRetired = structuredClone(base);
            localRetired.entities.find((item) => item.id === 'proj_a')!.lifecycle_status = 'retired';
            expect(() => apply(localRetired, [operation])).toThrow(/Unknown entity|edge endpoint project scope mismatch/);
        }
        // Existing exceptions stay as they were: uses_app still works, an external project is not an owner.
        expect(apply(base, [edge('proj_a', 'app_x', 'uses_app')]).edges).toHaveLength(1);
        expect(() => apply(base, [edge('org_x', 'app_local', 'owned_by')])).toThrow('Unknown entity: org_x');
    });

    it('mergeでsourceのsensitivityをtargetの低い水準へ落とさず、rewire後のduplicate keyを拒否する', () => {
        const mergeSnapshot = {
            project_code: 'brainbase',
            entities: [
                { id: 'source', entity_type: 'person', project_code: 'brainbase', payload: {}, role_min: 'gm', sensitivity: 'restricted', lifecycle_status: 'active', version: 1 },
                { id: 'target', entity_type: 'person', project_code: 'brainbase', payload: {}, role_min: 'gm', sensitivity: 'internal', lifecycle_status: 'active', version: 1 },
                { id: 'peer', entity_type: 'person', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }
            ],
            edges: []
        };
        expect(() => applyGraphOperations(mergeSnapshot, [{
            operation: 'merge_entities', source_entity_id: 'source', target_entity_id: 'target',
            source_expected_version: 1, target_expected_version: 1
        }], { projectCode: 'brainbase' })).toThrow('sensitivity cannot be lowered');

        const duplicateKeySnapshot = structuredClone(mergeSnapshot);
        duplicateKeySnapshot.entities.find((entity) => entity.id === 'target').sensitivity = 'restricted';
        duplicateKeySnapshot.edges = [
            { id: 'edge_source', from_id: 'source', to_id: 'peer', rel_type: 'knows', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 },
            { id: 'edge_target', from_id: 'target', to_id: 'peer', rel_type: 'knows', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }
        ];
        expect(() => applyGraphOperations(duplicateKeySnapshot, [{
            operation: 'merge_entities', source_entity_id: 'source', target_entity_id: 'target',
            source_expected_version: 1, target_expected_version: 1
        }], { projectCode: 'brainbase' })).toThrow('duplicate_edge');
    });
    it('旧APIでmergedになった統合済みノードだけをsupersededへ正規化する', () => {
        const legacyMergedSnapshot = {
            project_code: 'smart-front',
            entities: [
                { id: 'legacy', entity_type: 'project', project_code: 'smart-front', payload: { canonical_entity_id: 'smart-front' }, role_min: 'gm', sensitivity: 'internal', lifecycle_status: 'merged', version: 4 },
                { id: 'smart-front', entity_type: 'project', project_code: 'smart-front', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 3 }
            ],
            edges: []
        };

        const after = applyGraphOperations(legacyMergedSnapshot, [{
            operation: 'normalize_merged_lifecycle', entity_id: 'legacy', expected_version: 4,
            target_entity_id: 'smart-front', target_expected_version: 3
        }], { projectCode: 'smart-front' });

        expect(after.entities.find((entity) => entity.id === 'legacy')).toMatchObject({
            lifecycle_status: 'superseded', version: 5,
            payload: { canonical_entity_id: 'smart-front' }
        });
        expect(after.entities.find((entity) => entity.id === 'smart-front')).toMatchObject({ lifecycle_status: 'active', version: 3 });
        expect(validateGraphSnapshot(after)).toMatchObject({ valid: true });

        const mismatched = structuredClone(legacyMergedSnapshot);
        mismatched.entities.find((entity) => entity.id === 'legacy').payload.canonical_entity_id = 'other';
        expect(() => applyGraphOperations(mismatched, [{
            operation: 'normalize_merged_lifecycle', entity_id: 'legacy', expected_version: 4,
            target_entity_id: 'smart-front', target_expected_version: 3
        }], { projectCode: 'smart-front' })).toThrow('canonical_entity_id mismatch');

        const stillLinked = structuredClone(legacyMergedSnapshot);
        stillLinked.edges.push({
            id: 'legacy_link', from_id: 'legacy', to_id: 'smart-front', rel_type: 'related_to',
            project_code: 'smart-front', payload: {}, role_min: 'member', sensitivity: 'internal',
            lifecycle_status: 'active', version: 1
        });
        expect(() => applyGraphOperations(stillLinked, [{
            operation: 'normalize_merged_lifecycle', entity_id: 'legacy', expected_version: 4,
            target_entity_id: 'smart-front', target_expected_version: 3
        }], { projectCode: 'smart-front' })).toThrow('source still has active edges');
    });

    it('rehomeは旧所属をretireし、新所属をactiveで作成し、無関係edgeを変更しない', () => {
        const rehomeSnapshot = {
            project_code: 'brainbase',
            entities: [
                { id: 'decision_vibepro', entity_type: 'decision', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 3 },
                { id: 'project_brainbase', entity_type: 'project', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 2 },
                { id: 'project_vibepro', entity_type: 'project', project_code: 'vibepro', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 4 },
                { id: 'incident', entity_type: 'incident', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }
            ],
            edges: [
                { id: 'belongs_old', from_id: 'decision_vibepro', to_id: 'project_brainbase', rel_type: 'belongs_to_project', project_code: 'brainbase', payload: { source: 'legacy' }, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 5 },
                { id: 'incident_edge', from_id: 'decision_vibepro', to_id: 'incident', rel_type: 'triggered_by', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 7 }
            ]
        };

        const after = applyGraphOperations(rehomeSnapshot, [{
            operation: 'rehome_entity', entity_id: 'decision_vibepro', expected_version: 3,
            target_project_code: 'vibepro', target_project_entity_id: 'project_vibepro', target_project_expected_version: 4,
            membership_edge_id: 'belongs_old', membership_expected_version: 5,
            new_membership_edge_id: 'belongs_new', new_membership_expected_version: 0
        }], { projectCode: 'brainbase' });

        expect(after.entities.find((entity) => entity.id === 'decision_vibepro')).toMatchObject({ project_code: 'vibepro', version: 4 });
        expect(after.edges.find((edge) => edge.id === 'belongs_old')).toMatchObject({
            to_id: 'project_brainbase', project_code: 'brainbase', lifecycle_status: 'retired', version: 6
        });
        expect(after.edges.find((edge) => edge.id === 'belongs_new')).toMatchObject({
            from_id: 'decision_vibepro', to_id: 'project_vibepro', rel_type: 'belongs_to_project',
            project_code: 'vibepro', lifecycle_status: 'active', version: 1
        });
        expect(after.edges.find((edge) => edge.id === 'incident_edge')).toEqual(rehomeSnapshot.edges[1]);
        expect(validateGraphSnapshot(after)).toMatchObject({ valid: true });
    });

    it('rehomeはversion、target Project、旧所属、新edgeの事前条件をfail closedにする', () => {
        const rehomeSnapshot = {
            project_code: 'brainbase',
            entities: [
                { id: 'decision', entity_type: 'decision', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 },
                { id: 'project_old', entity_type: 'project', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 },
                { id: 'project_new', entity_type: 'project', project_code: 'vibepro', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 2 }
            ],
            edges: [{ id: 'belongs_old', from_id: 'decision', to_id: 'project_old', rel_type: 'belongs_to_project', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 3 }]
        };
        const operation = {
            operation: 'rehome_entity', entity_id: 'decision', expected_version: 1,
            target_project_code: 'vibepro', target_project_entity_id: 'project_new', target_project_expected_version: 2,
            membership_edge_id: 'belongs_old', membership_expected_version: 3,
            new_membership_edge_id: 'belongs_new', new_membership_expected_version: 0
        };

        expect(() => applyGraphOperations(rehomeSnapshot, [{ ...operation, expected_version: 2 }], { projectCode: 'brainbase' })).toThrow('expected_version conflict');
        expect(() => applyGraphOperations(rehomeSnapshot, [{ ...operation, target_project_entity_id: 'missing' }], { projectCode: 'brainbase' })).toThrow('Unknown entity: missing');
        expect(() => applyGraphOperations(rehomeSnapshot, [{ ...operation, target_project_expected_version: 1 }], { projectCode: 'brainbase' })).toThrow('expected_version conflict');
        expect(() => applyGraphOperations(rehomeSnapshot, [{ ...operation, membership_expected_version: 2 }], { projectCode: 'brainbase' })).toThrow('expected_version conflict');
        expect(() => applyGraphOperations(rehomeSnapshot, [{ ...operation, new_membership_expected_version: 1 }], { projectCode: 'brainbase' })).toThrow('expected_version conflict');
        expect(() => applyGraphOperations(rehomeSnapshot, [{ ...operation, target_project_code: 'other' }], { projectCode: 'brainbase' })).toThrow('target Project scope mismatch');

        const inactiveTarget = structuredClone(rehomeSnapshot);
        inactiveTarget.entities.find((entity) => entity.id === 'project_new').lifecycle_status = 'retired';
        expect(() => applyGraphOperations(inactiveTarget, [operation], { projectCode: 'brainbase' })).toThrow('target Project must be active');
    });

    it('active belongs_to_projectのsource・edge・target scope不一致を検出する', () => {
        const invalidMembership = {
            project_code: 'brainbase',
            entities: [
                { id: 'decision', entity_type: 'decision', project_code: 'vibepro', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 },
                { id: 'project_old', entity_type: 'project', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }
            ],
            edges: [{ id: 'belongs', from_id: 'decision', to_id: 'project_old', rel_type: 'belongs_to_project', project_code: 'vibepro', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }]
        };

        expect(validateGraphSnapshot(invalidMembership).issues).toContainEqual({ category: 'membership_scope', id: 'belongs' });
        const validMembership = structuredClone(invalidMembership);
        validMembership.entities[0].project_code = 'brainbase';
        validMembership.edges[0].project_code = 'brainbase';
        expect(() => buildGraphPlan(validMembership, {
            project_code: 'brainbase', idempotency_key: 'invalid-membership', reason: 'reject introduced membership mismatch',
            operations: [{ operation: 'move_scope', entity_id: 'decision', expected_version: 1, target_project_code: 'vibepro' }]
        })).toThrow('Graph operations introduced invalid state: membership_scope');
    });

    it('AC-003 INV-001 source-owned governs edge only', () => {
        const snapshot = {
            project_code: 'brainbase',
            entities: [{ id: 'decision', entity_type: 'decision', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 2 }],
            external_entities: [{ id: 'product_sampleapp', entity_type: 'product', project_code: 'sampleapp', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 4 }],
            edges: []
        };
        const operation = {
            operation: 'link_decision_subject', decision_id: 'decision', decision_expected_version: 2,
            subject_entity_id: 'product_sampleapp', subject_expected_version: 4, target_project_code: 'sampleapp',
            edge_id: 'edge_subject', expected_version: 0, human_gate_receipt: 'gate_1'
        };
        const after = applyGraphOperations(snapshot, [operation], { projectCode: 'brainbase' });
        expect(after.entities).toEqual(snapshot.entities);
        expect(after.external_entities).toEqual(snapshot.external_entities);
        expect(after.edges).toEqual([expect.objectContaining({
            id: 'edge_subject', from_id: 'decision', to_id: 'product_sampleapp', rel_type: 'governs',
            project_code: 'brainbase', role_min: 'ceo', sensitivity: 'restricted', version: 1,
            payload: { target_project_code: 'sampleapp', cross_tenant: true }
        })]);
        expect(validateGraphSnapshot(after).valid).toBe(true);
    });

    it('cross-tenant Decision subjectは型、version、Human Gateをfail closedにする', () => {
        const snapshot = {
            project_code: 'brainbase',
            entities: [{ id: 'decision', entity_type: 'decision', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 2 }],
            external_entities: [{ id: 'product_sampleapp', entity_type: 'product', project_code: 'sampleapp', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 4 }],
            edges: []
        };
        const operation = {
            operation: 'link_decision_subject', decision_id: 'decision', decision_expected_version: 2,
            subject_entity_id: 'product_sampleapp', subject_expected_version: 4, target_project_code: 'sampleapp',
            edge_id: 'edge_subject', expected_version: 0
        };
        expect(() => applyGraphOperations(snapshot, [operation], { projectCode: 'brainbase' })).toThrow('human_gate_receipt is required');
        expect(() => applyGraphOperations(snapshot, [{ ...operation, human_gate_receipt: 'gate_1', subject_expected_version: 3 }], { projectCode: 'brainbase' })).toThrow('expected_version conflict');
        expect(() => applyGraphOperations(snapshot, [{ ...operation, human_gate_receipt: 'gate_1', target_project_code: 'wrong' }], { projectCode: 'brainbase' })).toThrow('Product target scope mismatch');
        const wrongType = structuredClone(snapshot);
        wrongType.external_entities[0].entity_type = 'person';
        expect(() => applyGraphOperations(wrongType, [{ ...operation, human_gate_receipt: 'gate_1' }], { projectCode: 'brainbase' })).toThrow('active Product subject is required');

        const malformed = structuredClone(snapshot);
        malformed.edges = [{
            id: 'edge_malformed', from_id: 'decision', to_id: 'product_sampleapp', rel_type: 'related_to',
            project_code: 'brainbase', payload: { target_project_code: 'wrong' }, role_min: 'gm',
            sensitivity: 'internal', lifecycle_status: 'active', version: 1
        }];
        expect(validateGraphSnapshot(malformed).issues).toContainEqual({ category: 'cross_tenant_edge', id: 'edge_malformed' });
    });

    it.each([
        ['source type', { entity_type: 'person' }, {}],
        ['source lifecycle', { lifecycle_status: 'retired' }, {}],
        ['target type', {}, { entity_type: 'person' }],
        ['target reference scope', {}, { reference_scope: 'same_organization' }],
        ['target lifecycle', {}, { lifecycle_status: 'retired' }]
    ])('existing canonical cross-tenant Edge requires active Decision to active Product (%s)', (_caseName, sourcePatch, targetPatch) => {
        const invalid = {
            project_code: 'brainbase',
            entities: [{
                id: 'decision', entity_type: 'decision', project_code: 'brainbase', payload: {},
                role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1,
                ...sourcePatch
            }],
            external_entities: [{
                id: 'product_sampleapp', entity_type: 'product', project_code: 'sampleapp',
                role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1,
                ...targetPatch
            }],
            edges: [{
                id: 'edge_existing_canonical', from_id: 'decision', to_id: 'product_sampleapp', rel_type: 'governs',
                project_code: 'brainbase', payload: { cross_tenant: true, target_project_code: 'sampleapp' },
                role_min: 'ceo', sensitivity: 'restricted', lifecycle_status: 'active', version: 1
            }]
        };

        expect(validateGraphSnapshot(invalid).issues).toContainEqual({
            category: 'cross_tenant_edge', id: 'edge_existing_canonical'
        });
    });

    it('same-organization external endpointは通常の跨project Edgeを孤立扱いしない', () => {
        const sameOrganization = {
            project_code: 'brainbase',
            entities: [{
                id: 'project_brainbase', entity_type: 'project', project_code: 'brainbase', payload: {},
                role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1
            }],
            external_entities: [{
                id: 'per_mori_makoto', entity_type: 'person', project_code: 'northwind',
                reference_scope: 'same_organization', role_min: 'member', sensitivity: 'internal',
                lifecycle_status: 'active', version: 3
            }],
            edges: [{
                id: 'edge_mori_member_of', from_id: 'per_mori_makoto', to_id: 'project_brainbase',
                rel_type: 'member_of', project_code: 'brainbase', payload: {}, role_min: 'member',
                sensitivity: 'internal', lifecycle_status: 'active', version: 1
            }, {
                id: 'edge_brainbase_related_mori', from_id: 'project_brainbase', to_id: 'per_mori_makoto',
                rel_type: 'related_to', project_code: 'brainbase', payload: {}, role_min: 'member',
                sensitivity: 'internal', lifecycle_status: 'active', version: 1
            }]
        };

        expect(validateGraphSnapshot(sameOrganization)).toMatchObject({
            valid: true,
            counts: { orphans: 0 }
        });
    });

    it('cross-tenant markerとmarkerなし旧Snapshotは非canonical Edgeを拒否する', () => {
        const base = {
            project_code: 'brainbase',
            entities: [{
                id: 'decision', entity_type: 'decision', project_code: 'brainbase', payload: {},
                role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1
            }],
            edges: [{
                id: 'edge_noncanonical', from_id: 'decision', to_id: 'product_sampleapp', rel_type: 'related_to',
                project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal',
                lifecycle_status: 'active', version: 1
            }]
        };
        const endpoint = {
            id: 'product_sampleapp', entity_type: 'product', project_code: 'sampleapp', role_min: 'member',
            sensitivity: 'internal', lifecycle_status: 'active', version: 4
        };

        for (const external of [{ ...endpoint, reference_scope: 'cross_tenant' }, endpoint]) {
            expect(validateGraphSnapshot({ ...base, external_entities: [external] }).issues)
                .toContainEqual({ category: 'cross_tenant_edge', id: 'edge_noncanonical' });
        }
    });

    it('Catalog Projectを最小projectionとして生成し同一PlanでDecision subjectへ接続する', () => {
        const before = {
            project_code: 'brainbase',
            entities: [{
                id: 'decision_ua', entity_type: 'decision', project_code: 'brainbase', payload: {},
                role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1
            }],
            edges: []
        };
        const after = applyGraphOperations(before, [{
            operation: 'materialize_project_subject',
            entity_id: 'brainbase-universal-arts-ai-support',
            catalog_project_id: 'brainbase-universal-arts-ai-support',
            catalog_version: 1,
            name: 'Universal Arts 3ヶ月AIコンサル',
            source_ref: 'project-catalog:brainbase-universal-arts-ai-support@1',
            expected_version: 0
        }, {
            operation: 'link_decision_project_subject',
            decision_id: 'decision_ua', decision_expected_version: 1,
            subject_entity_id: 'brainbase-universal-arts-ai-support', subject_expected_version: 1,
            edge_id: 'edge_ua_subject', expected_version: 0,
            human_gate_receipt: 'gate_ua'
        }], { projectCode: 'brainbase' });

        expect(after.entities).toContainEqual({
            id: 'brainbase-universal-arts-ai-support', entity_type: 'project', project_code: 'brainbase',
            payload: {
                name: 'Universal Arts 3ヶ月AIコンサル',
                catalog_project_id: 'brainbase-universal-arts-ai-support',
                catalog_version: 1,
                source_ref: 'project-catalog:brainbase-universal-arts-ai-support@1'
            },
            role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1
        });
        expect(after.edges).toContainEqual(expect.objectContaining({
            id: 'edge_ua_subject', from_id: 'decision_ua',
            to_id: 'brainbase-universal-arts-ai-support', rel_type: 'governs',
            project_code: 'brainbase', lifecycle_status: 'active', version: 1
        }));
        expect(validateGraphSnapshot(after).valid).toBe(true);
    });

    it('Universal Arts 4判断だけをProject subjectへ接続しbaseline違反を増やさない', () => {
        const decisionIds = [
            'dec_01KQW6BNXFYPJ1M0DP5VBXG58X',
            'dec_01KQW6BP19XHPQ97861JS3HGV1',
            'dec_01KQW6BP45FN8JEZBGFR54S6BA',
            'dec_01KQW6BP6S5NN2G2F909JE6QV1'
        ];
        const before = {
            project_code: 'brainbase',
            entities: decisionIds.map((id) => ({
                id, entity_type: 'decision', project_code: 'brainbase', payload: {},
                role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1
            })),
            edges: []
        };
        const targetId = 'brainbase-universal-arts-ai-support';
        const operations = [{
            operation: 'materialize_project_subject', entity_id: targetId,
            catalog_project_id: targetId, catalog_version: 1,
            name: 'Universal Arts 3ヶ月AIコンサル',
            source_ref: `project-catalog:${targetId}@1`, expected_version: 0
        }, ...decisionIds.map((decisionId, index) => ({
            operation: 'link_decision_project_subject',
            decision_id: decisionId, decision_expected_version: 1,
            subject_entity_id: targetId, subject_expected_version: 1,
            edge_id: `edge_ua_subject_${index + 1}`, expected_version: 0,
            human_gate_receipt: `gate_ua_${index + 1}`
        }))];

        const plan = buildGraphPlan(before, {
            project_code: 'brainbase', idempotency_key: 'ua-four-decisions',
            reason: 'Universal Arts 4判断をProject subjectへ接続する', operations
        });

        expect(plan.after.entities).toHaveLength(before.entities.length + 1);
        expect(plan.after.edges).toHaveLength(4);
        expect(plan.after.edges.map((edge) => edge.from_id).sort()).toEqual([...decisionIds].sort());
        expect(plan.after.edges.every((edge) => edge.to_id === targetId && edge.rel_type === 'governs')).toBe(true);
        expect(plan.validation.counts.issues).toBe(validateGraphSnapshot(before).counts.issues);
        expect(plan.validation.counts.orphans).toBe(validateGraphSnapshot(before).counts.orphans);
        expect(plan.after.entities.filter((entity) => entity.entity_type === 'decision')).toEqual(before.entities);
    });

    it('Project subject materializeはidentity・型・version・Human Gateをfail closedにする', () => {
        const before = {
            project_code: 'brainbase',
            entities: [{ id: 'decision', entity_type: 'decision', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }],
            edges: []
        };
        const materialize = {
            operation: 'materialize_project_subject', entity_id: 'project_ua',
            catalog_project_id: 'project_ua', catalog_version: 1, name: 'UA',
            source_ref: 'project-catalog:project_ua@1', expected_version: 0
        };
        expect(() => applyGraphOperations(before, [{ ...materialize, catalog_project_id: 'other' }], { projectCode: 'brainbase' }))
            .toThrow('Catalog Project ID must match Graph Entity ID');
        expect(() => applyGraphOperations(before, [{ ...materialize, expected_version: 1 }], { projectCode: 'brainbase' }))
            .toThrow('expected_version conflict');
        expect(() => applyGraphOperations(before, [{ ...materialize, catalog_version: 0 }], { projectCode: 'brainbase' }))
            .toThrow('catalog_version must be a positive integer');
        expect(() => applyGraphOperations(before, [{ ...materialize, source_ref: 'project-catalog:other@1' }], { projectCode: 'brainbase' }))
            .toThrow('source_ref must match Catalog Project identity and version');

        const withProject = applyGraphOperations(before, [materialize], { projectCode: 'brainbase' });
        const link = {
            operation: 'link_decision_project_subject', decision_id: 'decision', decision_expected_version: 1,
            subject_entity_id: 'project_ua', subject_expected_version: 1,
            edge_id: 'edge_subject', expected_version: 0
        };
        expect(() => applyGraphOperations(withProject, [link], { projectCode: 'brainbase' }))
            .toThrow('human_gate_receipt is required for Decision project subject link');
        const wrongType = structuredClone(withProject);
        wrongType.entities.find((entity) => entity.id === 'project_ua').entity_type = 'person';
        expect(() => applyGraphOperations(wrongType, [{ ...link, human_gate_receipt: 'gate' }], { projectCode: 'brainbase' }))
            .toThrow('active Project subject is required');

        const provenanceCases = [
            ['catalog_project_id', (payload) => { payload.catalog_project_id = 'forged-project'; }, 'Project subject catalog_project_id must match Graph Entity ID'],
            ['catalog_version', (payload) => { payload.catalog_version = 0; }, 'Project subject catalog_version must be a positive integer'],
            ['source_ref', (payload) => { payload.source_ref = 'project-catalog:forged-project@1'; }, 'Project subject source_ref must match Catalog Project identity and version'],
            ['name', (payload) => { delete payload.name; }, 'Project subject Catalog name is required']
        ];
        for (const [, mutate, message] of provenanceCases) {
            const malformed = structuredClone(withProject);
            mutate(malformed.entities.find((entity) => entity.id === 'project_ua').payload);
            expect(() => applyGraphOperations(malformed, [{ ...link, human_gate_receipt: 'gate' }], { projectCode: 'brainbase' }))
                .toThrow(message);
        }
    });
});

describe('Graph maintenance create and physical delete', () => {
    const base = {
        project_code: 'brainbase',
        entities: [
            { id: 'prj_bb', entity_type: 'project', project_code: 'brainbase', payload: { name: 'Brainbase' }, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 },
            { id: 'term_a', entity_type: 'glossary_term', project_code: 'brainbase', payload: { term: 'A' }, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 2 },
            { id: 'dec_live', entity_type: 'decision', project_code: 'brainbase', payload: { title: 'Live', status: 'decided' }, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }
        ],
        edges: [
            { id: 'edg_term_prj', from_id: 'term_a', to_id: 'prj_bb', rel_type: 'belongs_to_project', project_code: 'brainbase', payload: {}, role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1 }
        ]
    };
    const plan = (operations, extra = {}) => buildGraphPlan(structuredClone(base), {
        project_code: 'brainbase', idempotency_key: 'crud', reason: 'CRUD contract', operations, ...extra
    });

    it('create_entityは既定のアクセス区分でversion 1のactive entityを追加する', () => {
        const result = plan([{ operation: 'create_entity', entity_id: 'term_new', entity_type: 'glossary_term', payload: { term: 'New' }, expected_version: 0 }]);
        expect(result.after.entities.find((entity) => entity.id === 'term_new')).toEqual({
            id: 'term_new', entity_type: 'glossary_term', project_code: 'brainbase', payload: { term: 'New' },
            role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1
        });
    });

    it.each([
        [{ entity_id: 'term_x', entity_type: 'glossary_term', expected_version: 1 }, 'expected_version conflict'],
        [{ entity_type: 'glossary_term', expected_version: 0 }, 'entity_id is required'],
        [{ entity_id: 'term_x', expected_version: 0 }, 'entity_type is required'],
        [{ entity_id: 'prj_x', entity_type: 'project', expected_version: 0 }, 'materialize_project_subject'],
        [{ entity_id: 'term_a', entity_type: 'glossary_term', expected_version: 0 }, 'entity id conflict'],
        [{ entity_id: 'term_x', entity_type: 'glossary_term', payload: [], expected_version: 0 }, 'payload must be an object'],
        [{ entity_id: 'term_x', entity_type: 'glossary_term', sensitivity: 'finance', expected_version: 0 }, 'Sensitive data requires role_min gm or ceo']
    ])('create_entityの不正入力を拒否する %#', (operation, message) => {
        expect(() => plan([{ operation: 'create_entity', ...operation }])).toThrow(message);
    });

    it('delete_edgeとdelete_entityは同じplanで行を物理的に取り除く', () => {
        const result = plan([
            { operation: 'delete_edge', edge_id: 'edg_term_prj', expected_version: 1 },
            { operation: 'delete_entity', entity_id: 'term_a', expected_version: 2 }
        ]);
        expect(result.after.edges).toEqual([]);
        expect(result.after.entities.map((entity) => entity.id).sort()).toEqual(['dec_live', 'prj_bb']);
        expect(result.before.entities.some((entity) => entity.id === 'term_a')).toBe(true);
    });

    it('Edgeが残るentity、project、version不一致、Human Gateなしの有効Decisionは削除しない', () => {
        expect(() => plan([{ operation: 'delete_entity', entity_id: 'term_a', expected_version: 2 }]))
            .toThrow('entity still has edges');
        expect(() => plan([{ operation: 'delete_entity', entity_id: 'prj_bb', expected_version: 1 }]))
            .toThrow('Project entities cannot be physically deleted');
        expect(() => plan([{ operation: 'delete_edge', edge_id: 'edg_term_prj', expected_version: 3 }]))
            .toThrow('expected_version conflict');
        expect(() => plan([{ operation: 'delete_entity', entity_id: 'dec_live', expected_version: 1 }]))
            .toThrow('human_gate_receipt is required for Active Decision');
        expect(plan([{ operation: 'delete_entity', entity_id: 'dec_live', expected_version: 1 }], { human_gate_receipt: 'gate_1' })
            .after.entities.some((entity) => entity.id === 'dec_live')).toBe(false);
    });
});
