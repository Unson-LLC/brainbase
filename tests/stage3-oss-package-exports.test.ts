import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

const root = process.cwd();

async function importExport(manifest: { exports: Record<string, { import: string }> }, subpath: string) {
    return import(pathToFileURL(path.join(root, manifest.exports[subpath].import)).href);
}

describe('Stage 3 common contract package exports', () => {
    it('publishes the stage 3b host-common contracts as independent subpaths', async () => {
        const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
        for (const subpath of [
            './knowledge-capture-preview', './knowledge-promotion', './knowledge-event', './mesh',
            './honcho', './onboarding-runtime', './mcp-runtime'
        ]) {
            expect(manifest.exports[subpath]).toEqual({
                types: `./dist/${subpath.slice(2)}.d.ts`,
                import: `./dist/${subpath.slice(2)}.js`
            });
            const module = await importExport(manifest, subpath);
            expect(Object.keys(module).length).toBeGreaterThan(0);
        }
        const capture = await importExport(manifest, './knowledge-capture-preview');
        expect(typeof capture.validateCaptureProposal).toBe('function');
        expect(typeof capture.validatePreviewAnswer).toBe('function');
        const promotion = await importExport(manifest, './knowledge-promotion');
        expect(typeof promotion.normalizePromotionPayload).toBe('function');
        expect(typeof promotion.KnowledgePromotionService).toBe('function');
        const mesh = await importExport(manifest, './mesh');
        for (const name of [
            'createMeshEnvelope', 'normalizeMeshEnvelope', 'parseMeshEnvelope',
            'normalizeMeshNodeProfile', 'normalizeMeshQueryRequest', 'createMeshSendReceipt'
        ]) {
            expect(typeof mesh[name]).toBe('function');
        }
        const honcho = await importExport(manifest, './honcho');
        for (const name of [
            'normalizeHonchoConfig', 'honchoWorkspacePath', 'createHonchoRequest', 'honchoRequestUrl',
            'normalizeHonchoMessages', 'HonchoContractError', 'HonchoClient', 'HonchoApiError', 'createHonchoClient'
        ]) {
            expect(typeof honcho[name]).toBe('function');
        }
        expect(honcho.HONCHO_CONTRACT_VERSION).toBe('honcho.v1');
        expect(honcho.HONCHO_MAX_RESOURCE_ID_LENGTH).toBe(100);
    }, 30_000);

    it('publishes run receipt and meeting automation as independent subpaths', async () => {
        const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

        expect(manifest.exports['./run-receipt']).toEqual({
            types: './dist/run-receipt.d.ts',
            import: './dist/run-receipt.js'
        });
        expect(manifest.exports['./run-receipt-port']).toEqual({
            types: './dist/run-receipt-port.d.ts',
            import: './dist/run-receipt-port.js'
        });
        expect(manifest.exports['./run-receipt-scheduler']).toEqual({
            types: './dist/run-receipt-scheduler.d.ts',
            import: './dist/run-receipt-scheduler.js'
        });
        expect(manifest.exports['./routines']).toEqual({
            types: './dist/routines.d.ts',
            import: './dist/routines.js'
        });
        expect(manifest.exports['./automation-run']).toEqual({
            types: './dist/automation-run.d.ts',
            import: './dist/automation-run.js'
        });
        expect(manifest.exports['./meeting-automation']).toEqual({
            types: './dist/meeting-automation.d.ts',
            import: './dist/meeting-automation.js'
        });
        expect(manifest.exports['./meeting-automation-runtime']).toEqual({
            types: './dist/meeting-automation-runtime.d.ts',
            import: './dist/meeting-automation-runtime.js'
        });
        expect(manifest.exports['./meeting-minutes-context-receipt']).toEqual({
            types: './dist/meeting-minutes-context-receipt.d.ts',
            import: './dist/meeting-minutes-context-receipt.js'
        });
        expect(manifest.exports['./meeting-source-sync']).toEqual({
            types: './dist/meeting-source-sync.d.ts',
            import: './dist/meeting-source-sync.js'
        });
        expect(manifest.exports['./meeting-source-mcp-adapters']).toEqual({
            types: './dist/meeting-source-mcp-adapters.d.ts',
            import: './dist/meeting-source-mcp-adapters.js'
        });
        expect(manifest.exports['./meeting-source-sync-common-adapter']).toEqual({
            types: './dist/meeting-source-sync-common-adapter.d.ts',
            import: './dist/meeting-source-sync-common-adapter.js'
        });

        const runReceipt = await importExport(manifest, './run-receipt');
        expect(typeof runReceipt.normalizeRunReceipt).toBe('function');
        expect(typeof runReceipt.createRunReceiptIdentity).toBe('function');

        const runReceiptPort = await importExport(manifest, './run-receipt-port');
        expect(typeof runReceiptPort.assertRunReceiptPort).toBe('function');

        const scheduler = await importExport(manifest, './run-receipt-scheduler');
        expect(typeof scheduler.scheduleReceiptDelivery).toBe('function');
        expect(typeof scheduler.partitionReceiptQueue).toBe('function');
        expect(typeof scheduler.receiptRetryAfterMs).toBe('function');
        const declarations = await readFile(path.join(root, 'dist/run-receipt-scheduler.d.ts'), 'utf8');
        expect(declarations).toContain('export type ReceiptSendResult');
        expect(declarations).toContain('export interface ReceiptSenderPort');
        expect(declarations).not.toMatch(/(?:from\s*|import\s*\()\s*['"]/);

        const routines = await importExport(manifest, './routines');
        expect(typeof routines.buildRoutines).toBe('function');
        expect(typeof routines.parseRoutineExpectations).toBe('function');
        expect(typeof routines.createRoutineRuntime).toBe('function');

        const automationRun = await importExport(manifest, './automation-run');
        expect(typeof automationRun.AutomationRunService).toBe('function');
        expect(typeof automationRun.createAutomationRunService).toBe('function');

        const meetingAutomation = await importExport(manifest, './meeting-automation');
        expect(typeof meetingAutomation.assertMeetingCandidatesInput).toBe('function');
        expect(typeof meetingAutomation.verifyMeetingReviewPackage).toBe('function');

        const meetingAutomationRuntime = await importExport(manifest, './meeting-automation-runtime');
        expect(typeof meetingAutomationRuntime.runMeetingAutomationRuntime).toBe('function');
        const contextReceipt = await importExport(manifest, './meeting-minutes-context-receipt');
        expect(typeof contextReceipt.createMeetingMinutesContextReceipt).toBe('function');
        expect(typeof contextReceipt.readMeetingMinutesContextReceipt).toBe('function');
        const sourceSync = await importExport(manifest, './meeting-source-sync');
        expect(typeof sourceSync.normalizeMeetingSourceArtifact).toBe('function');
        expect(typeof sourceSync.runMeetingSourceSync).toBe('function');
        const sourceAdapters = await importExport(manifest, './meeting-source-mcp-adapters');
        expect(typeof sourceAdapters.MeetingSourceMcpAdapter).toBe('function');
        expect(typeof sourceAdapters.createMeetingSourceMcpAdapter).toBe('function');
        const commonAdapter = await importExport(manifest, './meeting-source-sync-common-adapter');
        expect(typeof commonAdapter.createMeetingSourceSyncCommonAdapter).toBe('function');
    });

    it('publishes the entity indexer as an independent subpath with a self-contained declaration closure', async () => {
        const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
        expect(manifest.exports['./entity-indexer']).toEqual({
            types: './dist/entity-indexer.d.ts',
            import: './dist/entity-indexer.js'
        });
        expect(typeof (await importExport(manifest, './entity-indexer')).buildIndex).toBe('function');
        const isolatedRoot = await mkdtemp(path.join(os.tmpdir(), 'brainbase-indexer-'));
        try {
            // npm 10 (bundled with Node 22) runs the `prepare` lifecycle (= full `npm run build`)
            // from pacote's DirFetcher even with --ignore-scripts; npm 11 honours the flag.
            // That rebuild took ~9s of this test, rewrote dist/ under concurrently running
            // tests, and exceeded the 30s timeout on loaded CI runners. `--script-shell true`
            // turns that lifecycle into a no-op so the pack list is read from the dist/ the
            // CI build step already produced, without changing which files are packed.
            const distEntryMtime = (await stat(path.join(root, 'dist/entity-indexer.js'))).mtimeMs;
            const packed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts', '--script-shell', 'true', '--offline', '--cache', path.join(isolatedRoot, 'cache')], { cwd: root, encoding: 'utf8' }));
            expect((await stat(path.join(root, 'dist/entity-indexer.js'))).mtimeMs).toBe(distEntryMtime);
            const files = packed[0].files.map((file: { path: string }) => file.path);
            expect(files).toContain('dist/entity-indexer.js');
            expect(files).toContain('dist/entity-indexer.d.ts');
            expect(files.some((file: string) => /^(src|tests|\.[^/]*ref)\//.test(file))).toBe(false);
            expect(packed[0].version).toBe(manifest.version);
            const packageRoot = path.join(isolatedRoot, 'node_modules', '@unson', 'brainbase-mcp');
            await cp(path.join(root, 'dist'), path.join(packageRoot, 'dist'), { recursive: true });
            await writeFile(path.join(packageRoot, 'package.json'), JSON.stringify(manifest));
            await writeFile(path.join(isolatedRoot, 'package.json'), '{"type":"module"}');
            const declaration = await readFile(path.join(packageRoot, 'dist/entity-indexer.d.ts'), 'utf8');
            expect(declaration).not.toMatch(/retrieval\/evidence|TokenProvider|GraphAPISource|organization_id|tenant_id|(?:src|tests)\//);
            expect(declaration).not.toMatch(/(?:from\s*|import\s*\()\s*['"]/);
            await writeFile(path.join(isolatedRoot, 'consumer.ts'), `
import { buildIndex, type EntitySource, type EntityIndex, type RetrievalEvidence } from '@unson/brainbase-mcp/entity-indexer';
const source: EntitySource = {
  initialize: async () => {},
  getProjects: async () => [], getPeople: async () => [], getOrganizations: async () => [],
  getBrands: async () => [], getRACIs: async () => [], getApps: async () => [],
  getCustomers: async () => [], getPartners: async () => [], getDecisions: async () => [],
  getGlossaryTerms: async () => [], getDocuments: async () => [],
  getExtensionTypeRegistrations: async () => [], getExtensionEntities: async () => [],
};
const evidence: RetrievalEvidence = { content: 'Example' };
const index: EntityIndex = await buildIndex(source);
void evidence; void index;
`);
            execFileSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'),
                '--noEmit', '--strict', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
                'consumer.ts'
            ], { cwd: isolatedRoot, encoding: 'utf8' });
            const isolated = await import(pathToFileURL(path.join(packageRoot, 'dist/entity-indexer.js')).href);
            expect(typeof isolated.buildIndex).toBe('function');
        } finally {
            await rm(isolatedRoot, { recursive: true, force: true });
        }
    // npm pack and a strict tsc run take over 30s on the shared CI machine under load.
    }, 60_000);

    it('publishes the entity index cache as an independent subpath', async () => {
        const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
        expect(manifest.exports['./entity-index-cache']).toEqual({
            types: './dist/entity-index-cache.d.ts',
            import: './dist/entity-index-cache.js'
        });
        const module = await importExport(manifest, './entity-index-cache');
        expect(typeof module.createEntityIndexCache).toBe('function');
    });

    it('keeps onboarding-runtime importable from an isolated package tree', async () => {
        const isolatedRoot = await mkdtemp(path.join(os.tmpdir(), 'brainbase-stage3b-onboarding-'));
        try {
            await cp(path.join(root, 'dist'), path.join(isolatedRoot, 'dist'), { recursive: true });
            await writeFile(path.join(isolatedRoot, 'package.json'), '{"type":"module"}\n');

            const onboarding = await import(
                pathToFileURL(path.join(isolatedRoot, 'dist/onboarding-runtime.js')).href,
            );
            expect(typeof onboarding.normalizeFirstValueRecord).toBe('function');
        } finally {
            await rm(isolatedRoot, { recursive: true, force: true });
        }
    }, 30_000);
});
