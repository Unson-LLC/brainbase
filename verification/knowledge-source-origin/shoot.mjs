// Usage: node shoot.mjs <repo-root> <playwright-core path> [chrome executable]
// The knowledge detail source section in Chromium at 1440px and 390px, with a long source.origin pointer,
// an origin without a kind, and no origin. Synthetic data only; no shared environment or database.
import { readFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const [ROOT, PLAYWRIGHT, CHROME] = process.argv.slice(2);
const OUT = dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(import.meta.url)(PLAYWRIGHT);
const types = { '.js': 'text/javascript', '.css': 'text/css' };
const LONG = `https://example.test/${'synthetic-meeting-notes-'.repeat(8)}?ref=${'a'.repeat(120)}`;
const graph = { kind: 'graph_entity', pointer: `brainbase://graph/${'ent_synthetic_'.repeat(10)}`, content_state: 'fetched', excerpt: '架空の判断本文。' };
const cases = {
  '1-origin': { ...graph, origin: { pointer: LONG, kind: 'meeting' } },
  '2-no-origin': { ...graph },
  '3-origin-no-kind': { ...graph, origin: { pointer: `架空の社内メモ/${'とても長い参照先'.repeat(20)}` } },
};
const html = (name) => `<!doctype html><html lang=ja><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<link rel=stylesheet href="/brainbase-tokens.css"><link rel=stylesheet href="/workspace-kit.css"><link rel=stylesheet href="/outcome-knowledge.css">
<style>body{margin:0;background:var(--bb-color-canvas)}</style><div id=root style="padding:16px"></div>
<script type=module>
import { createKnowledgeOutcomeController, normalizeKnowledgeItem } from '/outcome-knowledge.js';
const record = { id: 'k-synthetic', title: '架空の判断', kind: 'decision', version: 1, content: '架空の判断本文。', source: ${JSON.stringify(cases[name])} };
const api = async (path) => path.endsWith('/authority-domains') ? { domains: [] } : path.includes('/k-synthetic') ? { item: record } : { state: 'ready', records: [record], absence_confirmed: true };
window.controller = createKnowledgeOutcomeController({ root: document.getElementById('root'), api, apiMutation: api, project: { code: 'sample', name: '見本' }, session: () => ({ role: 'owner' }), presentation: 'directory', detailPresentation: 'drawer', autoLoad: false });
await controller.loadItems(); await controller.selectItem(normalizeKnowledgeItem(record));
</script></html>`;
const browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
const report = [];
for (const [width, height] of [[1440, 900], [390, 844]]) {
  for (const name of Object.keys(cases)) {
    const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (error) => { console.error('PAGEERROR', error.message); process.exitCode = 1; });
    await page.route('http://local.test/**', async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html(name) });
      try { return await route.fulfill({ contentType: types[extname(pathname)] ?? 'application/octet-stream', body: await readFile(join(ROOT, 'ui', pathname)) }); } catch { return route.fulfill({ status: 404 }); }
    });
    await page.goto('http://local.test/');
    const section = page.locator('section.knowledge-subsection', { has: page.locator('h4', { hasText: '出典' }) }).first();
    await section.waitFor({ state: 'visible' });
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(OUT, `${width}-${name}.png`), fullPage: true });
    report.push({
      width, name,
      sourceText: (await section.innerText()).replace(/\s+/g, ' ').slice(0, 120),
      noHorizontalScroll: await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      sectionFits: await section.evaluate((node) => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth),
    });
  }
}
await browser.close();
console.log(JSON.stringify(report, null, 1));
