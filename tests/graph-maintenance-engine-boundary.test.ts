import { describe, expect, it } from 'vitest';
import {
    applyGraphOperations,
    buildGraphPlan,
    hashGraphSnapshot,
    type GraphOperation,
    type GraphSnapshot
} from '../src/graph-maintenance-engine.js';

// Hash of { project_code: 'brainbase', entities: [], edges: [] }; the same value is
// pinned by the legacy compatibility case in graph-maintenance-engine.test.ts.
const EMPTY_GRAPH_HASH = 'sha256:dcf222d0c4dfb351d591e4041ca4d56906632ab9d5588813e4107b100048024d';

function emptyGraph(): GraphSnapshot {
    return { project_code: 'brainbase', entities: [], edges: [] };
}

function graphWithOneDecision(): GraphSnapshot {
    return {
        project_code: 'brainbase',
        entities: [{
            id: 'dec_boundary', entity_type: 'decision', project_code: 'brainbase',
            payload: { title: 'Boundary', aliases: ['B'] },
            role_min: 'member', sensitivity: 'internal', lifecycle_status: 'active', version: 1
        }],
        edges: []
    };
}

// An empty operation list that records how many elements the engine reads and
// how many times it starts iterating, without mocking any module.
function countingEmptyOperations(): { operations: GraphOperation[]; reads: () => number; iterations: () => number } {
    let reads = 0;
    let iterations = 0;
    const target: GraphOperation[] = [];
    const operations = new Proxy(target, {
        get(obj, key, receiver) {
            if (key === Symbol.iterator) iterations += 1;
            if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
            return Reflect.get(obj, key, receiver);
        }
    });
    return { operations, reads: () => reads, iterations: () => iterations };
}

describe('graph maintenance with nothing to maintain', () => {
    it('applyGraphOperations with no operations returns a hashed copy and leaves the input untouched', () => {
        const input = graphWithOneDecision();
        const original = structuredClone(input);

        const result = applyGraphOperations(input, [], { projectCode: 'brainbase' });

        expect(result).not.toBe(input);
        expect(input).toEqual(original);
        expect(result.hash).toBe(hashGraphSnapshot(original));
        expect(result.entities).toEqual(original.entities);
        expect(result.entities[0]).not.toBe(input.entities[0]);
        expect(result.entities[0].version).toBe(1);
        expect(result.edges).toEqual([]);
    });

    it('applyGraphOperations on an empty graph with no operations yields the known empty-graph hash', () => {
        const result = applyGraphOperations(emptyGraph(), [], { projectCode: 'brainbase' });

        expect(result).toEqual({ ...emptyGraph(), hash: EMPTY_GRAPH_HASH });
    });

    it('applyGraphOperations still enforces project scope when there are no operations', () => {
        expect(() => applyGraphOperations(emptyGraph(), [], { projectCode: 'other' }))
            .toThrow('project scope mismatch');
        expect(() => applyGraphOperations(emptyGraph(), []))
            .toThrow('project scope mismatch');
    });

    it('an empty operation list is iterated once and no element is ever read', () => {
        const counter = countingEmptyOperations();

        applyGraphOperations(emptyGraph(), counter.operations, { projectCode: 'brainbase' });

        expect(counter.iterations()).toBe(1);
        expect(counter.reads()).toBe(0);
    });

    it('buildGraphPlan with an empty operation list reports zero operations and an unchanged hash', () => {
        const snapshot = graphWithOneDecision();
        const original = structuredClone(snapshot);
        const expectedHash = hashGraphSnapshot(original);

        const plan = buildGraphPlan(snapshot, {
            project_code: 'brainbase', idempotency_key: 'empty-1', reason: '  nothing to do  ', operations: []
        });

        expect(plan.dry_run).toBe(true);
        expect(plan.project_code).toBe('brainbase');
        expect(plan.idempotency_key).toBe('empty-1');
        expect(plan.reason).toBe('nothing to do');
        expect(plan.operations).toEqual([]);
        expect(plan.operation_count).toBe(0);
        expect(plan.before_hash).toBe(expectedHash);
        expect(plan.after_hash).toBe(expectedHash);
        expect(plan.after).toEqual(plan.before);
        expect(plan.validation).toEqual({
            valid: true,
            counts: { entities: 1, edges: 0, issues: 0, duplicates: 0, orphans: 0 },
            issues: []
        });
        expect(snapshot).toEqual(original);
    });

    it('buildGraphPlan on an empty graph with no operations returns the empty-graph hash on both sides', () => {
        const plan = buildGraphPlan(emptyGraph(), {
            project_code: 'brainbase', idempotency_key: 'empty-2', reason: 'empty graph'
        });

        expect(plan.operation_count).toBe(0);
        expect(plan.before_hash).toBe(EMPTY_GRAPH_HASH);
        expect(plan.after_hash).toBe(EMPTY_GRAPH_HASH);
        expect(plan.validation).toEqual({
            valid: true,
            counts: { entities: 0, edges: 0, issues: 0, duplicates: 0, orphans: 0 },
            issues: []
        });
    });

    it('buildGraphPlan treats a missing or non-array operations field as an empty list', () => {
        const base = { project_code: 'brainbase', idempotency_key: 'empty-3', reason: 'no list' };
        for (const operations of [undefined, null, 'patch_entity', { operation: 'patch_entity' }, 3]) {
            const plan = buildGraphPlan(graphWithOneDecision(), { ...base, operations });
            expect(plan.operations).toEqual([]);
            expect(plan.operation_count).toBe(0);
            expect(plan.after_hash).toBe(plan.before_hash);
        }
    });

    it('buildGraphPlan accepts an empty list when max_operations is 0 or not a number (falls back to the default limit)', () => {
        for (const max_operations of [0, 'none', undefined]) {
            const plan = buildGraphPlan(emptyGraph(), {
                project_code: 'brainbase', idempotency_key: 'empty-4', reason: 'limit edge', operations: [], max_operations
            });
            expect(plan.operation_count).toBe(0);
        }
    });

    it('buildGraphPlan rejects even an empty list when max_operations is negative (current behavior)', () => {
        expect(() => buildGraphPlan(emptyGraph(), {
            project_code: 'brainbase', idempotency_key: 'empty-4n', reason: 'negative limit', operations: [], max_operations: -1
        })).toThrow('bulk operation limit exceeded');
    });

    it('buildGraphPlan reads no element of an empty operation list and returns that same list', () => {
        const counter = countingEmptyOperations();

        const plan = buildGraphPlan(emptyGraph(), {
            project_code: 'brainbase', idempotency_key: 'empty-5', reason: 'count', operations: counter.operations
        });

        expect(plan.operations).toBe(counter.operations);
        expect(counter.iterations()).toBe(1);
        expect(counter.reads()).toBe(0);
    });

    it('repeated empty plans for the same snapshot give the same hashes every time', () => {
        const snapshot = graphWithOneDecision();
        const hashes = [1, 2, 3].map((n) => {
            const plan = buildGraphPlan(snapshot, {
                project_code: 'brainbase', idempotency_key: `empty-repeat-${n}`, reason: 'repeat', operations: []
            });
            return [plan.before_hash, plan.after_hash];
        });

        expect(new Set(hashes.flat()).size).toBe(1);
    });

    it('buildGraphPlan still rejects a stale snapshot hash when there are no operations', () => {
        const snapshot = { ...emptyGraph(), hash: 'sha256:stale' };

        expect(() => buildGraphPlan(snapshot, {
            project_code: 'brainbase', idempotency_key: 'empty-6', reason: 'stale', operations: []
        })).toThrow('snapshot hash mismatch');
    });

    it('buildGraphPlan still requires idempotency_key when there are no operations', () => {
        expect(() => buildGraphPlan(emptyGraph(), {
            project_code: 'brainbase', idempotency_key: '   ', reason: 'missing key', operations: []
        })).toThrow('idempotency_key is required');
    });
});
