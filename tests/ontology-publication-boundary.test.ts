import { describe, expect, it } from 'vitest';
import {
    canonicalize,
    canonicalJson,
    publicationReceiptContractErrors
} from '../src/ontology-publication.js';

describe('ontology publication canonicalization', () => {
    it('sorts keys recursively across insertion orders while preserving array order and scalar values', () => {
        const input = { z: null, a: { tags: ['z', 'a'], data: [{ y: false, x: 0 }, null] } };
        const reordered = { a: { data: [{ x: 0, y: false }, null], tags: ['z', 'a'] }, z: null };
        const expected = '{"a":{"data":[{"x":0,"y":false},null],"tags":["z","a"]},"z":null}';

        expect(JSON.stringify(canonicalize(input))).toBe(expected);
        expect(canonicalJson(input)).toBe(expected);
        expect(canonicalJson(reordered)).toBe(expected);
    });
});

describe('publication receipt contract errors', () => {
    const payload = {
        schema_version: '1.0.0',
        actor_entity_id: 'per_test',
        issued_at: '2024-02-29T12:34:56.000Z'
    };

    it('accepts a complete payload with a valid leap day', () => {
        expect(publicationReceiptContractErrors({ payload })).toEqual([]);
    });

    it.each(['schema_version', 'actor_entity_id', 'issued_at'] as const)('reports only the missing %s', (field) => {
        const partial: Partial<typeof payload> = { ...payload };
        delete partial[field];
        expect(publicationReceiptContractErrors({ payload: partial })).toEqual([field]);
    });

    it('reports all missing fields in contract order when the payload is absent', () => {
        expect(publicationReceiptContractErrors({})).toEqual(['schema_version', 'actor_entity_id', 'issued_at']);
    });

    it('rejects a different patch version even with valid metadata', () => {
        expect(publicationReceiptContractErrors({ payload: { ...payload, schema_version: '1.0.1' } }))
            .toEqual(['schema_version']);
    });

    it('rejects a whitespace-only actor', () => {
        expect(publicationReceiptContractErrors({ payload: { ...payload, actor_entity_id: ' \t' } }))
            .toEqual(['actor_entity_id']);
    });

    it.each([
        '2024-02-29T12:34:56Z',
        '2024-13-01T12:34:56.000Z',
        '2023-02-29T12:34:56.000Z'
    ])('rejects a noncanonical or invalid timestamp %s', (issued_at) => {
        expect(publicationReceiptContractErrors({ payload: { ...payload, issued_at } })).toEqual(['issued_at']);
    });
});
