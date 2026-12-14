/* The browser screens reuse brainbase.world-model-resources.v1 through a generated projection of
 * src/world-model-resources.ts.  It must never drift from the source or be edited by hand. */
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { WORLD_MODEL_RESOURCES_UI, renderWorldModelResourcesUi } from '../../scripts/build-world-model-resources-ui.mjs';
import * as browser from '../../ui/world-model-resources.js';
import * as source from '../../src/world-model-resources.ts';

describe('ui/world-model-resources.js', () => {
  it('is exactly the generated projection of src/world-model-resources.ts', async () => {
    expect(await readFile(WORLD_MODEL_RESOURCES_UI, 'utf8')).toBe(await renderWorldModelResourcesUi());
  });

  it('exports the same contract, catalog and functions as the source', () => {
    expect(Object.keys(browser).sort()).toEqual(Object.keys(source).sort());
    expect(browser.WORLD_RESOURCE_LOAD_CONTRACT_VERSION).toBe('world-resource-load.v1');
    expect(browser.STANDARD_RESOURCE_VARIABLES).toEqual(source.STANDARD_RESOURCE_VARIABLES);
    const raw = { status: 'complete', human_cognitive: { state: 'healthy', decision_queue_depth: 0 }, ai_token: { state: 'strained', token_consumed: 'x' } };
    expect(browser.normalizeWorldBusinessResources(raw)).toEqual(source.normalizeWorldBusinessResources(raw));
  });
});
