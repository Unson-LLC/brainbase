import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canonicalJson, sha256 } from '../src/ontology-publication.js';
import { evaluatePreviousReleaseRollback } from '../src/ontology-release-trust.js';

const governance = {
    decision_id: 'decision:demo',
    scope_entity_id: 'project:demo',
    proposer_entity_id: 'person:proposer',
    decider_entity_id: 'person:decider',
    applier_entity_id: 'person:applier'
};
const impact = { graph_scope: 'project:demo', migration_required: false };
const INDEX = 'config/ontology/index.json';
const VIEW = 'config/ontology/brainbase-ontology.v1.json';
const sourceCommit = 'a'.repeat(40);

function buildFixture() {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }) as string;
    const files = new Map<string, Buffer>();
    const releases: any[] = [];
    const specs: Array<[string, string, boolean, any]> = [
        ['1.0.0', 'retired', true, undefined],
        ['1.1.0', 'retired', true, { target_version: '1.0.0' }],
        ['1.2.0', 'active', true, { target_version: '1.1.0', previous_version: '1.1.0' }],
        ['1.3.0', 'proposed', false, undefined]
    ];
    for (const [version, status, signed, rollback] of specs) {
        const releaseBytes = Buffer.from(`${JSON.stringify({ version, governance, impact_scope: impact, rollback })}\n`);
        files.set(`config/ontology/releases/${version}.json`, releaseBytes);
        const entry: any = {
            version, status, path: `releases/${version}.json`,
            content_digest_algorithm: 'sha256', content_digest: sha256(releaseBytes)
        };
        if (signed) {
            const payload = {
                schema_version: '1.0.0', issued_at: '2026-01-02T00:00:00.000Z', release_version: version,
                release_digest: entry.content_digest, source_commit_sha: sourceCommit, ...governance,
                actor_entity_id: governance.applier_entity_id, impact_scope: impact
            };
            const receiptBytes = Buffer.from(`${JSON.stringify({
                payload, signature_algorithm: 'ed25519', key_id: 'demo-key',
                signature: sign(null, Buffer.from(canonicalJson(payload)), privateKey).toString('base64')
            }, null, 2)}\n`);
            files.set(`config/ontology/publications/${version}.receipt.json`, receiptBytes);
            Object.assign(entry, {
                receipt_path: `publications/${version}.receipt.json`, receipt_digest_algorithm: 'sha256',
                receipt_digest: sha256(receiptBytes), source_commit_sha: sourceCommit, impact_scope: impact
            });
        }
        releases.push(entry);
    }
    files.set(VIEW, files.get('config/ontology/releases/1.2.0.json')!);
    const baseIndex = { schema_version: '1.0.0', current: '1.2.0', releases };
    files.set(INDEX, Buffer.from(JSON.stringify(baseIndex)));
    return { files, baseIndex, publicKeyPem, privateKey };
}

// Builds the inputs for a rollback to `target`; `mutate` may tweak head files/index or the changed list.
function run(target = '1.1.0', mutate: (ctx: any) => void = () => {}, extra: any = {}) {
    const fx = buildFixture();
    const head = new Map(fx.files);
    const headIndex = JSON.parse(JSON.stringify(fx.baseIndex));
    headIndex.current = target;
    for (const entry of headIndex.releases) {
        if (entry.version === '1.2.0') entry.status = 'retired';
        if (entry.version === target) entry.status = 'active';
    }
    head.set(VIEW, fx.files.get(`config/ontology/releases/${target}.json`)!);
    const ctx: any = { fx, head, headIndex, changedFiles: [INDEX, VIEW], baseIndex: fx.baseIndex };
    mutate(ctx);
    head.set(INDEX, Buffer.from(JSON.stringify(ctx.headIndex)));
    return evaluatePreviousReleaseRollback({
        baseIndex: ctx.baseIndex,
        headIndex: ctx.headIndex,
        changedFiles: ctx.changedFiles,
        readBaseBytes: (p: string) => fx.files.get(p),
        readHeadBytes: (p: string) => head.get(p),
        ...(extra.useTrustMap
            ? { trustedPublicKeys: { 'demo-key': { public_key_pem: fx.publicKeyPem } } }
            : { publicKeyPem: fx.publicKeyPem, ...extra })
    });
}

describe('evaluatePreviousReleaseRollback', () => {
    it('accepts a rollback to the immediately preceding signed release', () => {
        expect(run()).toEqual({ rollback: true, base_current: '1.2.0', head_current: '1.1.0' });
    });

    it('accepts with a trusted key map instead of an injected key', () => {
        expect(run('1.1.0', () => {}, { useTrustMap: true }).rollback).toBe(true);
    });

    it('does not treat an unchanged current as a rollback', () => {
        expect(run('1.2.0').rollback).toBe(false);
    });

    it('rejects rolling back to an unsigned proposed release', () => {
        expect(() => run('1.3.0')).toThrow(/no signed publication/);
    });

    it('rejects skipping back past the previous release', () => {
        expect(() => run('1.0.0')).toThrow(/not the declared previous release/);
    });

    it('rejects a missing or contradictory rollback declaration', () => {
        const rewrite = (rollback: any) => ({ files }: any) => {
            const release = JSON.parse(files.get('config/ontology/releases/1.2.0.json').toString());
            release.rollback = rollback;
            files.set('config/ontology/releases/1.2.0.json', Buffer.from(`${JSON.stringify(release)}\n`));
        };
        for (const rollback of [undefined, {}, { target_version: '1.1.0', previous_version: '1.0.0' }, { previous_version: '1.0.0' }]) {
            expect(() => run('1.1.0', ({ fx }: any) => rewrite(rollback)(fx))).toThrow(/rollback/);
        }
    });

    it('rejects a top-level previous_version that points further back', () => {
        expect(() => run('1.1.0', ({ fx }: any) => {
            const file = 'config/ontology/releases/1.2.0.json';
            const release = JSON.parse(fx.files.get(file).toString());
            release.previous_version = '1.0.0';
            fx.files.set(file, Buffer.from(`${JSON.stringify(release)}\n`));
        })).toThrow(/not the declared previous release/);
    });

    it('rejects duplicate release versions in either index', () => {
        expect(() => run('1.1.0', (ctx: any) => {
            ctx.headIndex.releases.push({ ...ctx.headIndex.releases[1] });
        })).toThrow(/duplicate release version/);
        expect(() => run('1.1.0', (ctx: any) => {
            ctx.baseIndex = { ...ctx.baseIndex, releases: [...ctx.baseIndex.releases, { ...ctx.baseIndex.releases[0], status: 'active' }] };
        })).toThrow(/duplicate release version/);
    });

    it('rejects rewriting or deleting published objects', () => {
        for (const file of ['config/ontology/releases/1.2.0.json', 'config/ontology/publications/1.2.0.receipt.json']) {
            expect(() => run('1.1.0', (ctx: any) => {
                ctx.head.set(file, Buffer.from('{"tampered":true}\n'));
                ctx.changedFiles = [INDEX, VIEW, file];
            })).toThrow(/changed files outside/);
            expect(() => run('1.1.0', (ctx: any) => {
                ctx.head.delete(file);
                ctx.changedFiles = [INDEX, VIEW, file];
            })).toThrow(/changed files outside/);
        }
    });

    it('rejects a published object that differs even when the file list looks clean', () => {
        expect(() => run('1.1.0', (ctx: any) => {
            ctx.head.set('config/ontology/publications/1.2.0.receipt.json', Buffer.from('{}'));
        })).toThrow(/published object mutated/);
    });

    it('rejects a revert that removes the release entry', () => {
        expect(() => run('1.1.0', (ctx: any) => {
            ctx.headIndex.releases = ctx.headIndex.releases.filter((entry: any) => entry.version !== '1.2.0');
        })).toThrow(/must not add or remove releases/);
    });

    it('rejects changes outside the allowlist', () => {
        expect(() => run('1.1.0', (ctx: any) => { ctx.changedFiles = [INDEX, VIEW, 'config/ontology/notes.md']; }))
            .toThrow(/changed files outside/);
        expect(() => run('1.1.0', (ctx: any) => { ctx.changedFiles = []; })).toThrow(/changed files outside/);
    });

    it('rejects a compatibility view that differs from the target release', () => {
        expect(() => run('1.1.0', (ctx: any) => {
            ctx.head.set(VIEW, ctx.fx.files.get('config/ontology/releases/1.2.0.json'));
        })).toThrow(/compatibility view does not match/);
    });

    it('rejects a target receipt with a broken signature', () => {
        const mutateReceipt = (ctx: any, change: (receipt: any) => void) => {
            const receiptPath = 'config/ontology/publications/1.1.0.receipt.json';
            const receipt = JSON.parse(ctx.fx.files.get(receiptPath).toString());
            change(receipt);
            const bytes = Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`);
            ctx.fx.files.set(receiptPath, bytes);
            ctx.head.set(receiptPath, bytes);
            ctx.baseIndex = JSON.parse(JSON.stringify(ctx.baseIndex));
            ctx.baseIndex.releases.find((e: any) => e.version === '1.1.0').receipt_digest = sha256(bytes);
            ctx.headIndex.releases.find((e: any) => e.version === '1.1.0').receipt_digest = sha256(bytes);
        };
        expect(() => run('1.1.0', (ctx: any) => mutateReceipt(ctx, (r) => { r.signature = Buffer.alloc(64, 1).toString('base64'); })))
            .toThrow(/signature is invalid/);
        expect(() => run('1.1.0', (ctx: any) => mutateReceipt(ctx, (r) => { r.payload.impact_scope = { graph_scope: 'project:other' }; })))
            .toThrow(/governance mismatch|signature is invalid/);
    });

    it('rejects a target receipt whose digest no longer matches the index', () => {
        expect(() => run('1.1.0', (ctx: any) => {
            ctx.head.set('config/ontology/publications/1.1.0.receipt.json', Buffer.from('{}'));
        })).toThrow(/published object mutated/);
    });

    it('rejects when no trusted key is available', () => {
        expect(() => run('1.1.0', () => {}, { publicKeyPem: '' })).toThrow(/trusted public key is unavailable/);
    });

    it('rejects status or binding changes on other releases', () => {
        expect(() => run('1.1.0', (ctx: any) => {
            ctx.headIndex.releases.find((e: any) => e.version === '1.0.0').status = 'active';
        })).toThrow(/allowed lifecycle transition/);
        for (const field of ['content_digest', 'receipt_digest', 'source_commit_sha', 'path', 'receipt_path']) {
            expect(() => run('1.1.0', (ctx: any) => {
                ctx.headIndex.releases.find((e: any) => e.version === '1.0.0')[field] = 'x';
            })).toThrow(/publication binding changed/);
        }
        expect(() => run('1.1.0', (ctx: any) => {
            ctx.headIndex.releases.find((e: any) => e.version === '1.0.0').impact_scope = { graph_scope: 'project:other' };
        })).toThrow(/publication binding changed/);
    });

    it('rejects a source that is not the active published release', () => {
        expect(() => run('1.1.0', (ctx: any) => {
            ctx.baseIndex = JSON.parse(JSON.stringify(ctx.baseIndex));
            ctx.baseIndex.releases.find((e: any) => e.version === '1.2.0').status = 'retired';
        })).toThrow(/source must be the active/);
    });

    it('rejects changes to index fields other than current and lifecycle', () => {
        expect(() => run('1.1.0', (ctx: any) => { ctx.headIndex.schema_version = '9.9.9'; }))
            .toThrow(/index fields other than current/);
    });
});
