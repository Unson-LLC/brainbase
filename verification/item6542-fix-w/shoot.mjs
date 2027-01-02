import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { createRequire } from 'node:module';
const ROOT = process.argv[2];
const OUT = join(ROOT, 'verification/item6542-fix-w');
const { chromium } = createRequire(import.meta.url)(process.argv[3]);
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };
const page_html = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<link rel=stylesheet href="/brainbase-tokens.css"><link rel=stylesheet href="/world/world-view.css">
<style>html,body{margin:0;height:100%}.bb-world{position:relative;height:100vh}.bb-world-stage{position:absolute;inset:0;background:#cfe3d6}</style>
<div class="bb-world bb-world--canvas" id=wrap><div class=bb-world-stage id=stage><canvas tabindex=0></canvas></div></div>
<script type=module>
import { createWorldCanvasUI } from '/world/world-canvas-ui.js';
import { createPulsePanel } from '/world/world-work-rail.js';
const stage = document.getElementById('stage');
const ui = createWorldCanvasUI({ doc: document, stage, questLimit: 3 });
const pulse = createPulsePanel(document, {});
stage.append(pulse.node);
pulse.showWorld({ connected: true, world: { read: 4, active: 2, rows: ['アルファ事業','ベータ事業','ガンマ事業','デルタ事業'].map((name,i)=>({ code:'c'+i, name, pulse: { work: 3, active: i%2 } })) } });
const nodes = [];
for (let i = 1; i <= 9; i++) { const p = document.createElement('p'); p.textContent = '凡例 ' + i + '：事業を都市、案件を区画として描いています。色は状態を表し、記録から分かる範囲だけを出します。'; nodes.push(p); }
const last = document.createElement('p'); last.id = 'last-line'; last.textContent = '最後の行：ここまで読めれば、説明は欠けていません。'; nodes.push(last);
ui.setHelp(nodes);
window.__ready = true;
</script>`;
const server = createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/') { res.setHeader('content-type', 'text/html'); return res.end(page_html); }
  try { const b = await readFile(join(ROOT, 'ui', url)); res.setHeader('content-type', types[extname(url)] ?? 'application/octet-stream'); res.end(b); } catch { res.statusCode = 404; res.end(); }
}).listen(0);
const port = server.address().port;
const browser = await chromium.launch();
const results = [];
for (const [w, h] of [[1440, 900], [390, 844]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('PAGEERR', e.message)); await page.goto(`http://127.0.0.1:${port}/`); await page.waitForFunction(() => window.__ready);
  const rect = (sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; }, sel);
  const vis = (sel) => page.evaluate((s) => getComputedStyle(document.querySelector(s)).visibility, sel);
  const overlap = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
  for (const folded of [false, true]) {
    const tag = `${w}-${folded ? 'folded' : 'open'}`;
    if (folded) await page.click('.bb-world-pulse-fold');
    const base = await page.evaluate(() => ({ cls: document.querySelector('.bb-world-pulse').className, bodyHidden: document.querySelector('.bb-world-pulse-body').hidden, pr: (r => [r.left, r.top, r.width, r.height])(document.querySelector('.bb-world-pulse').getBoundingClientRect()) }));
    await page.screenshot({ path: join(OUT, `${tag}-1-pulse-before-help.png`) });
    await page.click('.bb-world-canvas-help-button'); await page.waitForTimeout(450);
    await page.evaluate(() => { const b = document.querySelector('.bb-world-canvas-help-body'); b.scrollTop = b.scrollHeight; });
    const helpR = await rect('.bb-world-canvas-help'), lastR = await rect('#last-line'), pulseR = await rect('.bb-world-pulse');
    const pv = await vis('.bb-world-pulse');
    const bodyR = await rect('.bb-world-canvas-help-body');
    const lastReadable = lastR.t >= bodyR.t - 0.5 && lastR.b <= bodyR.b + 0.5;
    await page.screenshot({ path: join(OUT, `${tag}-2-help-open.png`) });
    await page.click('.bb-world-canvas-help-button'); await page.waitForTimeout(450);
    const after = await page.evaluate(() => ({ cls: document.querySelector('.bb-world-pulse').className, bodyHidden: document.querySelector('.bb-world-pulse-body').hidden, pr: (r => [r.left, r.top, r.width, r.height])(document.querySelector('.bb-world-pulse').getBoundingClientRect()), vis: getComputedStyle(document.querySelector('.bb-world-pulse')).visibility }));
    await page.screenshot({ path: join(OUT, `${tag}-3-pulse-restored.png`) });
    const noHScroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    results.push({ viewport: `${w}px`, pulse: folded ? 'folded' : 'open', helpLastLineReadable: lastReadable, helpOverlapsVisiblePulse: pv !== 'hidden' && overlap(helpR, pulseR), pulseVisibilityWhileHelpOpen: pv, restoredSameShape: JSON.stringify(base) === JSON.stringify({ cls: after.cls, bodyHidden: after.bodyHidden, pr: after.pr }), restoredVisible: after.vis, noHorizontalScroll: noHScroll, helpInsideViewport: helpR.l >= 0 && helpR.t >= 0 && helpR.r <= w && helpR.b <= h });
    if (folded) await page.click('.bb-world-pulse-fold');
  }
  await ctx.close();
}
await browser.close(); server.close();
console.log(JSON.stringify(results, null, 1));
