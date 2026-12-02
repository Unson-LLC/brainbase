import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const root = process.cwd();

// A field added to an exported type must not break consumers that build the earlier shape (PR #1128:
// `filtered_out_count` made the three-field WorldBusinessProjection fail with TS2741).
describe('@unson/brainbase-mcp/world public types stay backwards compatible', () => {
    it('compiles a consumer of the earlier WorldBusinessProjection shape under strict tsc', async () => {
        const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
        expect(manifest.exports['./world']).toEqual({
            types: './dist/world-extension.d.ts',
            import: './dist/world-extension.js'
        });
        const isolatedRoot = await mkdtemp(path.join(os.tmpdir(), 'brainbase-world-types-'));
        try {
            const packageRoot = path.join(isolatedRoot, 'node_modules', '@unson', 'brainbase-mcp');
            await cp(path.join(root, 'dist'), path.join(packageRoot, 'dist'), { recursive: true });
            await writeFile(path.join(packageRoot, 'package.json'), JSON.stringify(manifest));
            await writeFile(path.join(isolatedRoot, 'package.json'), '{"type":"module"}');
            await writeFile(path.join(isolatedRoot, 'consumer.ts'), `
import { projectWorldFromGraph, type WorldBusinessProjection } from '@unson/brainbase-mcp/world';

// The earlier three-field shape keeps compiling.
const fixture: WorldBusinessProjection = {
  businesses: [],
  unplaced: [],
  excluded: { inactive: 0 },
};
// The runtime projection always states how many the display filter kept off the map.
const count: number = projectWorldFromGraph({ entities: [] }).filtered_out_count;
const consumed: number = fixture.filtered_out_count ?? 0;
void count; void consumed;
`);
            execFileSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'),
                '--noEmit', '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
                'consumer.ts'
            ], { cwd: isolatedRoot, encoding: 'utf8' });
        } finally {
            await rm(isolatedRoot, { recursive: true, force: true });
        }
    // A strict tsc run takes over 30s on the shared CI machine under load.
    }, 60_000);
});
