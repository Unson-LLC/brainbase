import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
    CanonicalDocumentWriterAdapter,
    type CanonicalDocumentProvider,
    type CanonicalDocumentReadResult,
    type CanonicalDocumentWriteRequest,
} from '../src/canonical-document-writer.js';

// Boundary cases for the document body: trailing newlines and empty bodies.
// The existing suite only saves '# Guide\n' and compares it with a fully
// different body. These cases pin down that the body is written byte-for-byte
// (never trimmed or newline-normalized), that a readback differing only in its
// trailing newline is rejected, and that empty or whitespace-only bodies never
// reach the provider.

function sha256(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
}

function resolution() {
    return {
        status: 'resolved',
        project_code: 'alpha',
        content_type: 'team_document',
        source_class: 'owning_repo',
        canonical_location: { repository: 'project:alpha', path: 'docs/' },
    };
}

function input(content: unknown, overrides: Record<string, unknown> = {}) {
    return {
        project_code: 'alpha',
        path: 'docs/guide.md',
        content,
        base_hash: 'hash-v1',
        base_revision: '1',
        idempotency_key: 'save-1',
        resolution: resolution(),
        ...overrides,
    };
}

/**
 * In-memory provider. By default it stores the written body and reads it back
 * unchanged; `transform` lets a test simulate a store that rewrites the body.
 */
function memoryProvider(transform: (content: string) => string = (content) => content) {
    const writes: CanonicalDocumentWriteRequest[] = [];
    const reads: number[] = [];
    const files = new Map<string, string>();
    const provider: CanonicalDocumentProvider = {
        write(request) {
            writes.push(request);
            files.set(request.path, transform(request.content));
            return { path: request.path, revision: String(writes.length + 1) };
        },
        read({ path }): CanonicalDocumentReadResult {
            reads.push(1);
            return { path, content: files.get(path), revision: String(writes.length + 1) };
        },
    };
    return { provider, writes, reads, files };
}

describe('canonical-document-writer: trailing newline in the body', () => {
    it.each([
        ['no trailing newline', '# Guide'],
        ['one trailing newline', '# Guide\n'],
        ['two trailing newlines', '# Guide\n\n'],
        ['CRLF trailing newline', '# Guide\r\n'],
        ['leading and trailing spaces', '  # Guide  \n'],
    ])('writes the body verbatim and hashes the exact bytes (%s)', async (_label, content) => {
        const memory = memoryProvider();
        const adapter = new CanonicalDocumentWriterAdapter({ provider: memory.provider });

        const result = await adapter.save(input(content));

        expect(memory.writes).toHaveLength(1);
        expect(memory.writes[0].content).toBe(content);
        expect(memory.writes[0].content_hash).toBe(sha256(content));
        expect(memory.files.get('docs/guide.md')).toBe(content);
        expect(result.status).toBe('saved');
        expect(result.content_hash).toBe(sha256(content));
        expect(result.readback.content_hash).toBe(sha256(content));
    });

    it('gives bodies that differ only in the trailing newline different hashes', async () => {
        const withoutNewline = await new CanonicalDocumentWriterAdapter({ provider: memoryProvider().provider })
            .save(input('# Guide'));
        const withNewline = await new CanonicalDocumentWriterAdapter({ provider: memoryProvider().provider })
            .save(input('# Guide\n'));

        expect(withoutNewline.content_hash).toBe(sha256('# Guide'));
        expect(withNewline.content_hash).toBe(sha256('# Guide\n'));
        expect(withoutNewline.content_hash).not.toBe(withNewline.content_hash);
        expect(withoutNewline.request_fingerprint).not.toBe(withNewline.request_fingerprint);
    });

    it('rejects a readback whose trailing newline was stripped by the store', async () => {
        const memory = memoryProvider((content) => content.replace(/\n+$/, ''));
        const adapter = new CanonicalDocumentWriterAdapter({ provider: memory.provider });

        await expect(adapter.save(input('# Guide\n'))).rejects.toMatchObject({
            name: 'CanonicalDocumentWriterError',
            code: 'canonical_document_readback_mismatch',
            status: 502,
            details: {
                path: 'docs/guide.md',
                expected_content_hash: sha256('# Guide\n'),
                actual_content_hash: sha256('# Guide'),
                actual_path: 'docs/guide.md',
            },
        });
    });

    it('rejects a readback where the store appended a trailing newline', async () => {
        const memory = memoryProvider((content) => `${content}\n`);
        const adapter = new CanonicalDocumentWriterAdapter({ provider: memory.provider });

        await expect(adapter.save(input('# Guide'))).rejects.toMatchObject({
            code: 'canonical_document_readback_mismatch',
            status: 502,
            details: {
                expected_content_hash: sha256('# Guide'),
                actual_content_hash: sha256('# Guide\n'),
            },
        });
    });

    it('rejects a readback where the store converted LF to CRLF', async () => {
        const memory = memoryProvider((content) => content.replace(/\n/g, '\r\n'));
        const adapter = new CanonicalDocumentWriterAdapter({ provider: memory.provider });

        await expect(adapter.save(input('# Guide\n'))).rejects.toMatchObject({
            code: 'canonical_document_readback_mismatch',
            status: 502,
            details: { actual_content_hash: sha256('# Guide\r\n') },
        });
    });

    it('treats a trailing-newline-only change under the same idempotency key as a conflict', async () => {
        const memory = memoryProvider();
        const adapter = new CanonicalDocumentWriterAdapter({ provider: memory.provider });

        await adapter.save(input('# Guide\n'));

        await expect(adapter.save(input('# Guide\n\n'))).rejects.toMatchObject({
            code: 'canonical_document_idempotency_conflict',
            status: 409,
            details: { idempotency_key: 'save-1' },
        });
        expect(memory.writes).toHaveLength(1);
    });
});

describe('canonical-document-writer: empty body', () => {
    it.each([
        ['empty string', ''],
        ['single newline', '\n'],
        ['several newlines', '\n\n\n'],
        ['CRLF only', '\r\n'],
        ['spaces and tabs', ' \t  '],
    ])('rejects a body that is empty after trimming before calling the provider (%s)', async (_label, content) => {
        const memory = memoryProvider();
        const adapter = new CanonicalDocumentWriterAdapter({ provider: memory.provider });

        await expect(adapter.save(input(content))).rejects.toMatchObject({
            name: 'CanonicalDocumentWriterError',
            code: 'canonical_document_input_invalid',
            message: 'content is required',
            status: 400,
            details: { field: 'content' },
        });
        expect(memory.writes).toHaveLength(0);
        expect(memory.reads).toHaveLength(0);
    });

    it.each([
        ['missing', undefined],
        ['null', null],
        ['number', 0],
        ['array of lines', ['# Guide\n']],
    ])('rejects a non-string body (%s)', async (_label, content) => {
        const memory = memoryProvider();
        const adapter = new CanonicalDocumentWriterAdapter({ provider: memory.provider });

        await expect(adapter.save(input(content))).rejects.toMatchObject({
            code: 'canonical_document_input_invalid',
            status: 400,
            details: { field: 'content' },
        });
        expect(memory.writes).toHaveLength(0);
    });

    it('checks the body before the provider is configured, so an empty body is a 400 even without a provider', async () => {
        const adapter = new CanonicalDocumentWriterAdapter();

        await expect(adapter.save(input(''))).rejects.toMatchObject({
            code: 'canonical_document_input_invalid',
            status: 400,
            details: { field: 'content' },
        });
    });

    it('rejects a readback that comes back empty after a non-empty write', async () => {
        const memory = memoryProvider(() => '');
        const adapter = new CanonicalDocumentWriterAdapter({ provider: memory.provider });

        await expect(adapter.save(input('# Guide\n'))).rejects.toMatchObject({
            code: 'canonical_document_readback_mismatch',
            status: 502,
            details: {
                expected_content_hash: sha256('# Guide\n'),
                actual_content_hash: sha256(''),
            },
        });
    });

    it('rejects a readback with no body at all as unavailable', async () => {
        const memory = memoryProvider();
        const provider: CanonicalDocumentProvider = {
            write: memory.provider.write,
            read: ({ path }) => ({ path, revision: '2' }),
        };
        const adapter = new CanonicalDocumentWriterAdapter({ provider });

        await expect(adapter.save(input('# Guide\n'))).rejects.toMatchObject({
            code: 'canonical_document_readback_unavailable',
            status: 503,
        });
    });

    it('does not record an empty-body rejection, so the same key can still save a real body', async () => {
        const memory = memoryProvider();
        const adapter = new CanonicalDocumentWriterAdapter({ provider: memory.provider });

        await expect(adapter.save(input('\n'))).rejects.toMatchObject({ code: 'canonical_document_input_invalid' });
        const saved = await adapter.save(input('# Guide\n'));

        expect(saved).toMatchObject({ status: 'saved', idempotency_replayed: false });
        expect(memory.writes).toHaveLength(1);
        expect(memory.writes[0].content).toBe('# Guide\n');
    });
});
