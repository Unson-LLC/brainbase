import { describe, expect, it } from 'vitest';
import {
    hasCompleteReceiptMetadata,
    hasReceiptMetadata,
    verifyPublishedReceipt
} from '../src/ontology-release-trust.js';

describe('publication receipt metadata', () => {
    const release = { version: '1.0.0', source_commit_sha: '1'.repeat(40) };
    const metadata = {
        receipt_path: 'publications/1.0.0.receipt.json',
        receipt_digest_algorithm: 'sha256',
        receipt_digest: 'a'.repeat(64)
    };

    it('recognizes all three receipt fields as present and complete', () => {
        const entry = { ...release, ...metadata };
        expect(hasReceiptMetadata(entry)).toBe(true);
        expect(hasCompleteReceiptMetadata(entry)).toBe(true);
    });

    it.each(['receipt_path', 'receipt_digest_algorithm', 'receipt_digest'] as const)(
        'reports incomplete metadata when only %s is missing',
        (field) => {
            const entry = { ...release, ...metadata };
            Reflect.deleteProperty(entry, field);
            expect(hasReceiptMetadata(entry)).toBe(true);
            expect(hasCompleteReceiptMetadata(entry)).toBe(false);
            expect(verifyPublishedReceipt({ entry })).toEqual({
                verified: false, reason: 'incomplete_metadata', details: {}
            });
        }
    );

    it('reports missing metadata when the release has no receipt fields', () => {
        expect(hasReceiptMetadata(release)).toBe(false);
        expect(hasCompleteReceiptMetadata(release)).toBe(false);
        expect(verifyPublishedReceipt({ entry: release })).toEqual({
            verified: false, reason: 'missing_metadata', details: {}
        });
    });
});
