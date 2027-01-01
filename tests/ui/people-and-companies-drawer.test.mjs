import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { canonicalEdgeId } from '../../src/canonical-graph.js';
import { EDGES, ENTITIES, writeGraphV2 } from '../graph-web-fixture.js';
import { startGraphApi } from './graph-ui-harness.mjs';

const chrome = process.env.CHROME_BIN ?? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
const ui = new URL('../../ui/', import.meta.url);

it.skipIf(!chrome && !process.env.CI).each([
  [1440, 700, 'person-tanaka'],
  [390, 844, 'org-acme'],
])('keeps the back button below the sticky close bar at %ix%i for %s', async (width, height, id) => {
  if (!chrome) throw new Error('Chrome is required in CI; install Chrome or set CHROME_BIN');
  const temp = await mkdtemp(join(tmpdir(), 'brainbase-directory-layout-'));
  try {
    // Give the company enough members to scroll past the sticky bar even on tall phones.
    const memberships = ['self', 'person-sato'].map(fromId => {
      const edge = { fromId, relation: 'member_of', toId: 'org-acme' };
      return { ...edge, id: canonicalEdgeId(edge) };
    });
    await writeGraphV2(temp, {
      entities: Object.values(ENTITIES),
      edges: [...Object.values(EDGES), ...memberships],
    });
    const api = await startGraphApi(temp);
    const responses = {};
    try {
      for (const path of ['/api/graph/people-and-companies', `/api/graph/entities/${id}`]) {
        responses[path] = await (await api.fetcher(path)).json();
      }
    } finally {
      await api.close();
    }

    // A fixed-size frame gives an exact viewport independent of browser window decorations.
    const page = join(temp, 'index.html');
    await writeFile(page, `<!doctype html><iframe width="${width}" height="${height}" src="directory.html"></iframe>`);
    await writeFile(join(temp, 'directory.html'), `<!doctype html><meta charset="utf-8">
      <base href="${ui}">
      <link rel="stylesheet" href="brainbase-tokens.css">
      <link rel="stylesheet" href="workspace-kit.css">
      <link rel="stylesheet" href="graph-view-shared.css">
      <link rel="stylesheet" href="people-and-companies-view.css">
      <main></main>
      <script type="module">
        import { createPeopleAndCompaniesView } from './people-and-companies-view.js';
        const responses = ${JSON.stringify(responses)};
        const view = createPeopleAndCompaniesView({
          root: document.querySelector('main'), document, presentation: 'directory', autoLoad: false,
          fetcher: async path => Response.json(responses[path]),
        });
        await view.load();
        await view.openEntity('${id}');
        const drawer = document.querySelector('.bb-pc-detail-head').closest('.bb-ws-detail-drawer[open]');
        const bottom = drawer.querySelector('.bb-ws-detail-closebar').getBoundingClientRect().bottom;
        const top = drawer.querySelector('.bb-pc-back').getBoundingClientRect().top;
        parent.document.body.dataset.measurement = [drawer.scrollHeight - drawer.clientHeight, bottom, top].join(',');
      </script>`);
    const { stdout } = await promisify(execFile)(chrome, [
      '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--allow-file-access-from-files',
      `--user-data-dir=${temp}/profile`, '--virtual-time-budget=2000', '--dump-dom', pathToFileURL(page).href,
    ], { timeout: 10000 });
    const [, values] = stdout.match(/data-measurement="([^"]+)"/) ?? [];
    expect(values, stdout).toBeDefined();
    const [overflow, bottom, top] = values.split(',').map(Number);
    expect(overflow).toBeGreaterThan(bottom);
    expect(bottom).toBeGreaterThan(0);
    expect(bottom).toBeLessThanOrEqual(top);
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}, 15000);
