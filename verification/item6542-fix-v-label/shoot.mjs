// Usage: node shoot.mjs <repo-root> <playwright-core path>
// Real people-and-companies view in Chromium, synthetic fixture responses only (synthetic-capture.json),
// with personProjectLabel: '所属プロジェクト', in the table presentation and the directory presentation.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { createRequire } from 'node:module';
const ROOT = process.argv[2];
const OUT = join(ROOT, 'verification/item6542-fix-v-label');
const { chromium } = createRequire(import.meta.url)(process.argv[3]);
const capture = await readFile(join(OUT, 'synthetic-capture.json'), 'utf8');
const types = { '.js': 'text/javascript', '.css': 'text/css' };
const html = (presentation, label) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<link rel=stylesheet href="/brainbase-tokens.css"><link rel=stylesheet href="/workspace-kit.css"><link rel=stylesheet href="/graph-view-shared.css"><link rel=stylesheet href="/people-and-companies-view.css">
<style>body{margin:0;background:var(--bb-color-canvas)}</style><div id=root style="padding:16px"></div>
<script type=module>
import { createPeopleAndCompaniesView } from '/people-and-companies-view.js';
const cap = ${capture};
const fetcher = async (path) => { const body = cap[String(path).split('?')[0]]; return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404, headers: { 'content-type': 'application/json' } }); };
const view = createPeopleAndCompaniesView({ root: document.getElementById('root'), page: { crumbs: ['あなたのBrainbase', '人と会社'], source: '手元のGraph' }, document, fetcher, autoLoad: true, ${presentation ? `presentation: '${presentation}',` : ''} ${label ? `personProjectLabel: '${label}',` : ''} now: () => new Date(2026, 8, 26, 12) });
const t0 = Date.now(); while (view.state.list?.state !== 'ok' && Date.now() - t0 < 5000) await new Promise(r => setTimeout(r, 50));
window.__ready = view.state.list?.state;
</script>`;
let current = '';
const server = createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/') { res.setHeader('content-type', 'text/html'); return res.end(current); }
  try { const b = await readFile(join(ROOT, 'ui', url)); res.setHeader('content-type', types[extname(url)] ?? 'application/octet-stream'); res.end(b); } catch { res.statusCode = 404; res.end(); }
}).listen(0);
const browser = await chromium.launch();
const out = [];
for (const presentation of [null, 'directory']) {
  for (const label of ['所属プロジェクト', null]) {
    if (!label && presentation) continue;
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      current = html(presentation, label);
      const page = await (await browser.newContext({ viewport: { width: w, height: h } })).newPage();
      page.on('pageerror', (e) => console.log('PAGEERR', e.message));
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      await page.waitForFunction(() => window.__ready, null, { timeout: 15000 });
      const info = await page.evaluate(() => ({
        headings: [...document.querySelectorAll('[role=columnheader]')].map((n) => n.textContent),
        projectCells: [...document.querySelectorAll('.bb-pc-directory-cell')].map((n) => n.textContent),
        noHScroll: document.documentElement.scrollWidth <= innerWidth,
        allInside: [...document.querySelectorAll('#root *')].every((n) => { const r = n.getBoundingClientRect(); return !r.width || (r.left >= -0.5 && r.right <= innerWidth + 0.5) || n.closest('[role=table]') != null; }),
      }));
      const name = `${w}-${presentation ?? 'table'}-${label ? 'label' : 'default'}`;
      await page.screenshot({ path: join(OUT, `${name}.png`) });
      out.push({ name, ...info });
    }
  }
}
await browser.close(); server.close();
console.log(JSON.stringify(out, null, 1));
