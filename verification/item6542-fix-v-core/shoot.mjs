// Usage: node shoot.mjs <repo-root> <playwright-core path>
// Mounts the real people-and-companies view in Chromium with synthetic fixture responses only
// (synthetic-capture.json: the repo's test fixture graph, with projectRoles=[] / complete on one person).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { createRequire } from 'node:module';
const ROOT = process.argv[2];
const OUT = join(ROOT, 'verification/item6542-fix-v-core');
const { chromium } = createRequire(import.meta.url)(process.argv[3]);
const capture = await readFile(join(OUT, 'synthetic-capture.json'), 'utf8');
const types = { '.js': 'text/javascript', '.css': 'text/css' };
const html = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<link rel=stylesheet href="/brainbase-tokens.css"><link rel=stylesheet href="/workspace-kit.css"><link rel=stylesheet href="/graph-view-shared.css"><link rel=stylesheet href="/people-and-companies-view.css">
<style>body{margin:0;background:var(--bb-color-canvas)}</style><div id=root style="padding:16px"></div>
<script type=module>
import { createPeopleAndCompaniesView } from '/people-and-companies-view.js';
const cap = ${capture};
const fetcher = async (path) => { const key = String(path).split('?')[0]; const body = cap[key]; return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404, headers: { 'content-type': 'application/json' } }); };
const view = createPeopleAndCompaniesView({ root: document.getElementById('root'), page: { crumbs: ['あなたのBrainbase', '人と会社'], source: '手元のGraph' }, document, fetcher, autoLoad: false, now: () => new Date(2026, 8, 26, 12) });
await view.openEntity('person-tanaka');
const t0 = Date.now(); while (!(view.state.detail?.state === 'ok') && Date.now() - t0 < 5000) await new Promise(r => setTimeout(r, 50));
window.__ready = view.state.detail?.state;
</script>`;
const server = createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/') { res.setHeader('content-type', 'text/html'); return res.end(html); }
  try { const b = await readFile(join(ROOT, 'ui', url)); res.setHeader('content-type', types[extname(url)] ?? 'application/octet-stream'); res.end(b); } catch { res.statusCode = 404; res.end(); }
}).listen(0);
const browser = await chromium.launch();
const out = [];
for (const [w, h] of [[1440, 900], [390, 844]]) {
  const page = await (await browser.newContext({ viewport: { width: w, height: h } })).newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.__ready, null, { timeout: 15000 });
  const info = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.bb-pc-empty')].find((n) => n.textContent.includes('関わるプロジェクトの記録はありません'));
    const r = el?.getBoundingClientRect();
    return { text: el?.textContent ?? null, inViewportX: r ? r.left >= 0 && r.right <= innerWidth : null, noHScroll: document.documentElement.scrollWidth <= innerWidth, oldTextGone: !document.body.textContent.includes('関わるプロジェクト・役割の記録はありません') };
  });
  el_scroll: {
    await page.evaluate(() => [...document.querySelectorAll('.bb-pc-empty')].find((n) => n.textContent.includes('関わるプロジェクトの記録はありません'))?.scrollIntoView({ block: 'center' }));
  }
  await page.screenshot({ path: join(OUT, `${w}-empty-roles-complete.png`) });
  out.push({ viewport: w, ...info });
}
await browser.close(); server.close();
console.log(JSON.stringify(out, null, 1));
