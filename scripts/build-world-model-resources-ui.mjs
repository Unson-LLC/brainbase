import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const WORLD_MODEL_RESOURCES_SOURCE = resolve(repoRoot, 'src/world-model-resources.ts');
export const WORLD_MODEL_RESOURCES_UI = resolve(repoRoot, 'ui/world-model-resources.js');

const HEADER = [
  '/*',
  ' * GENERATED FILE. Do not edit by hand.',
  ' *',
  ' * Browser projection of src/world-model-resources.ts (brainbase.world-model-resources.v1).',
  ' * The browser screens (ui/world-model-view.js, ui/world/world-view.js) reuse the',
  ' * contract, catalog, validators and evaluators from here instead of redefining them.',
  ' * Regenerate with: node scripts/build-world-model-resources-ui.mjs',
  ' * tests/ui/world-model-resources-ui-sync.test.mjs fails when this file drifts.',
  ' */',
  '',
].join('\n');

/** The browser module text for the current TypeScript source (types stripped, logic untouched). */
export async function renderWorldModelResourcesUi() {
  const source = await readFile(WORLD_MODEL_RESOURCES_SOURCE, 'utf8');
  const { code } = await transform(source, {
    loader: 'ts',
    format: 'esm',
    target: 'es2022',
    legalComments: 'none',
    sourcefile: 'src/world-model-resources.ts',
  });
  return `${HEADER}${code}`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await writeFile(WORLD_MODEL_RESOURCES_UI, await renderWorldModelResourcesUi());
}
