// Usage: node shoot.mjs <repo-root> <playwright-core path> <before|after>
// The capture form in Chromium with and without a source, and after the source is cleared. Synthetic data only.
import { readFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const [ROOT, PLAYWRIGHT, NAME] = process.argv.slice(2);
const OUT = dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(import.meta.url)(PLAYWRIGHT);
const types = { '.js': 'text/javascript', '.css': 'text/css' };
const html = `<!doctype html><html lang=ja><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<link rel=stylesheet href="/brainbase-tokens.css"><link rel=stylesheet href="/workspace-kit.css"><link rel=stylesheet href="/outcome-knowledge.css">
<style>body{margin:0;background:var(--bb-color-canvas)}</style><div id=root style="padding:16px"></div>
<script type=module>
import { createKnowledgeOutcomeController } from '/outcome-knowledge.js';
const api = async (path) => path.endsWith('/authority-domains') ? { domains: [] } : { state: 'empty', records: [], absence_confirmed: true };
window.controller = createKnowledgeOutcomeController({ root: document.getElementById('root'), api, apiMutation: api, project: { code: 'sample', name: '見本' }, session: () => ({ role: 'owner' }), presentation: 'directory', detailPresentation: 'drawer', autoLoad: false });
controller.state.view = 'capture'; controller.render();
</script></html>`;
const browser = await chromium.launch();
const report = [];
for (const [width, height] of [[1440, 900], [390, 844]]) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => { console.error('PAGEERROR', error.message); process.exitCode = 1; });
  await page.route('http://local.test/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    try { return await route.fulfill({ contentType: types[extname(pathname)] ?? 'application/octet-stream', body: await readFile(join(ROOT, 'ui', pathname)) }); } catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto('http://local.test/');
  const note = page.getByText('AIは本文だけを読みます。出典は下書きに残ります。', { exact: true });
  await page.locator('textarea[name=input_text]').fill('初回提案では、まず利用目的と判断期限を確認する。');
  for (const [step, value] of [['1-none', ''], ['2-source', 'https://example.test/guide'], ['3-cleared', '']]) {
    await page.locator('input[name=source_pointer]').fill(value);
    await page.screenshot({ path: join(OUT, `${width}-${step}-${NAME}.png`), fullPage: true });
    report.push({ width, step, note: await note.isVisible(), noHorizontalScroll: await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth) });
  }
}
await browser.close();
console.log(JSON.stringify(report, null, 1));
