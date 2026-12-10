import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
    ONTOLOGY_PUBLICATION_RECEIPT_SCHEMA_VERSION,
    canonicalJson,
    canonicalize,
    publicationReceiptContractErrors,
    sha256,
    verifyPublicationReceipt
} from '../src/ontology-publication.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });

function validPayload(overrides: Record<string, unknown> = {}) {
    return {
        schema_version: ONTOLOGY_PUBLICATION_RECEIPT_SCHEMA_VERSION,
        actor_entity_id: 'per_publisher',
        issued_at: '2026-01-02T03:04:05.678Z',
        release_digest: 'a'.repeat(64),
        ...overrides
    };
}

function signedReceipt(payload: Record<string, unknown> = validPayload()) {
    return {
        signature_algorithm: 'ed25519',
        key_id: 'test-key',
        payload,
        signature: sign(null, Buffer.from(canonicalJson(payload)), privateKey).toString('base64')
    };
}

describe('sha256', () => {
    it('returns the lowercase hex digest of strings and buffers', () => {
        expect(sha256('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
        expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
        expect(sha256(Buffer.from('abc'))).toBe(sha256('abc'));
    });

    it('throws for input that is not bytes or a string', () => {
        expect(() => sha256(undefined)).toThrow();
        expect(() => sha256(42)).toThrow();
    });
});

describe('canonicalize', () => {
    it('sorts object keys recursively, including objects inside arrays', () => {
        const result = canonicalize({ b: { y: 1, x: 2 }, a: [{ d: 1, c: 2 }, 3] });
        expect(Object.keys(result)).toEqual(['a', 'b']);
        expect(Object.keys(result.b)).toEqual(['x', 'y']);
        expect(Object.keys(result.a[0])).toEqual(['c', 'd']);
    });

    it('keeps array order and returns primitives and null unchanged', () => {
        expect(canonicalize([3, 1, 2])).toEqual([3, 1, 2]);
        expect(canonicalize(null)).toBeNull();
        expect(canonicalize(undefined)).toBeUndefined();
        expect(canonicalize('text')).toBe('text');
        expect(canonicalize(0)).toBe(0);
        expect(canonicalize(false)).toBe(false);
    });

    it('does not mutate its input', () => {
        const input = { b: 1, a: { d: 1, c: 2 } };
        canonicalize(input);
        expect(Object.keys(input)).toEqual(['b', 'a']);
        expect(Object.keys(input.a)).toEqual(['d', 'c']);
    });
});

describe('canonicalJson', () => {
    it('gives the same string for objects that differ only in key order', () => {
        expect(canonicalJson({ b: 1, a: { d: [1, { f: 1, e: 2 }], c: null } }))
            .toBe('{"a":{"c":null,"d":[1,{"e":2,"f":1}]},"b":1}');
        expect(canonicalJson({ x: 1, y: 2 })).toBe(canonicalJson({ y: 2, x: 1 }));
    });

    it('follows JSON.stringify for primitives and empty containers', () => {
        expect(canonicalJson('s')).toBe('"s"');
        expect(canonicalJson(1)).toBe('1');
        expect(canonicalJson(null)).toBe('null');
        expect(canonicalJson([])).toBe('[]');
        expect(canonicalJson({})).toBe('{}');
        expect(canonicalJson(undefined)).toBeUndefined();
        expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
    });
});

describe('publicationReceiptContractErrors', () => {
    it('returns no errors for a valid payload', () => {
        expect(publicationReceiptContractErrors({ payload: validPayload() })).toEqual([]);
    });

    it('reports every field when the receipt or payload is missing', () => {
        const all = ['schema_version', 'actor_entity_id', 'issued_at'];
        expect(publicationReceiptContractErrors(undefined)).toEqual(all);
        expect(publicationReceiptContractErrors(null)).toEqual(all);
        expect(publicationReceiptContractErrors({})).toEqual(all);
        expect(publicationReceiptContractErrors({ payload: {} })).toEqual(all);
    });

    it('rejects a schema_version other than the current one', () => {
        expect(publicationReceiptContractErrors({ payload: validPayload({ schema_version: '2.0.0' }) }))
            .toEqual(['schema_version']);
        expect(publicationReceiptContractErrors({ payload: validPayload({ schema_version: 1 }) }))
            .toEqual(['schema_version']);
    });

    it.each([
        ['empty', ''],
        ['whitespace only', '  \t'],
        ['a number', 123],
        ['null', null]
    ])('rejects actor_entity_id that is %s', (_label, actor) => {
        expect(publicationReceiptContractErrors({ payload: validPayload({ actor_entity_id: actor }) }))
            .toEqual(['actor_entity_id']);
    });

    it.each([
        ['without milliseconds', '2026-01-02T03:04:05Z'],
        ['with a timezone offset', '2026-01-02T03:04:05.678+09:00'],
        ['date only', '2026-01-02'],
        ['an impossible month', '2026-13-02T03:04:05.678Z'],
        ['a rolled-over day', '2026-02-30T03:04:05.678Z'],
        ['an hour of 24', '2026-01-02T24:00:00.000Z'],
        ['not a string', Date.parse('2026-01-02T03:04:05.678Z')],
        ['not a date', 'bad']
    ])('rejects issued_at %s', (_label, issuedAt) => {
        expect(publicationReceiptContractErrors({ payload: validPayload({ issued_at: issuedAt }) }))
            .toEqual(['issued_at']);
    });

    it('accepts a leap day and reports several problems in a fixed order', () => {
        expect(publicationReceiptContractErrors({ payload: validPayload({ issued_at: '2024-02-29T00:00:00.000Z' }) }))
            .toEqual([]);
        expect(publicationReceiptContractErrors({
            payload: validPayload({ schema_version: 'x', actor_entity_id: ' ', issued_at: 'x' })
        })).toEqual(['schema_version', 'actor_entity_id', 'issued_at']);
    });
});

describe('verifyPublicationReceipt', () => {
    it('accepts a receipt signed over the canonical payload', () => {
        expect(verifyPublicationReceipt(signedReceipt(), publicKeyPem)).toBe(true);
    });

    it('accepts the signature regardless of payload key order', () => {
        const receipt = signedReceipt();
        const reordered = Object.fromEntries(Object.entries(receipt.payload).reverse());
        expect(verifyPublicationReceipt({ ...receipt, payload: reordered }, publicKeyPem)).toBe(true);
    });

    it('rejects a payload changed after signing', () => {
        const receipt = signedReceipt();
        expect(verifyPublicationReceipt({ ...receipt, payload: { ...receipt.payload, release_digest: 'b'.repeat(64) } }, publicKeyPem))
            .toBe(false);
    });

    it('rejects a receipt checked with a different public key', () => {
        const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
        expect(verifyPublicationReceipt(signedReceipt(), other)).toBe(false);
    });

    it.each([
        ['signature_algorithm is not ed25519', { signature_algorithm: 'rsa' }],
        ['signature_algorithm is missing', { signature_algorithm: undefined }],
        ['payload is missing', { payload: undefined }],
        ['signature is empty', { signature: '' }],
        ['key_id is missing', { key_id: undefined }],
        ['key_id is empty', { key_id: '' }]
    ])('rejects a receipt whose %s', (_label, change) => {
        expect(verifyPublicationReceipt({ ...signedReceipt(), ...change }, publicKeyPem)).toBe(false);
    });

    it('rejects missing receipts without throwing', () => {
        expect(verifyPublicationReceipt(undefined, publicKeyPem)).toBe(false);
        expect(verifyPublicationReceipt(null, publicKeyPem)).toBe(false);
    });

    it('rejects a correctly signed payload that breaks the receipt contract', () => {
        const receipt = signedReceipt(validPayload({ issued_at: '2026-01-02T03:04:05Z' }));
        expect(verifyPublicationReceipt(receipt, publicKeyPem)).toBe(false);
    });

    it('rejects a signature that is not a valid signature for the payload', () => {
        const receipt = signedReceipt();
        expect(verifyPublicationReceipt({ ...receipt, signature: Buffer.alloc(64).toString('base64') }, publicKeyPem))
            .toBe(false);
    });

    it('throws when the public key cannot be parsed', () => {
        expect(() => verifyPublicationReceipt(signedReceipt(), 'not a pem')).toThrow();
    });
});
