// Item 6574: renders workspaceLedger with the kit CSS (and the screen CSS of the
// existing callers) at 1440px and 390px, saves screenshots, and prints the
// measured row heights, smallest font size and horizontal overflow per ledger.
// Usage: node shoot.mjs <repo root> <path to playwright-core> <chrome path>
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { createRequire } from 'node:module';
const [ROOT, PW, CHROME] = process.argv.slice(2);
const OUT = join(ROOT, 'verification/item6574-workspace-ledger');
const { chromium } = createRequire(import.meta.url)(PW);
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };
const css = ['brainbase-tokens.css', 'workspace-kit.css', 'graph-view-shared.css', 'graph-ontology-view.css', 'world-model-view.css'];
const page_html = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
${css.map((f) => `<link rel=stylesheet href="/${f}">`).join('')}
<style>body{margin:0;padding:16px;font-family:var(--bb-font-sans, sans-serif)}h2{font-size:14px;margin:24px 0 6px}</style>
<main id=root></main>
<script type=module>
import { workspaceLedger } from '/workspace-kit.js';
const root = document.getElementById('root');
const add = (id, title, ledger, wrap) => { const h = document.createElement('h2'); h.textContent = title; const box = document.createElement('section'); box.id = id; if (wrap) box.className = wrap; box.append(ledger); root.append(h, box); };
const noop = () => {};
add('one-line', '1行の一覧（共通部品の既定）', workspaceLedger(document, { ariaLabel: '1行', columns: ['名前', '状態', '更新'],
  rows: ['アルファ事業', 'ベータ事業のとても長い名前がここに入って省略されるかを確かめる行', 'ガンマ事業'].map((n, i) => ({ key: 'k' + i, cells: [n, i ? '進行中' : '待ち', '2027-01-0' + (i + 1)], selected: i === 0, onSelect: noop })) }));
add('two-line', '2行の一覧（主文＋2行目）', workspaceLedger(document, { ariaLabel: '2行', columns: ['対象', '種類', '件数'],
  rows: ['顧客', '案件', '会議'].map((n, i) => ({ key: 't' + i, cells: [{ primary: n, secondary: 'entity.type.' + ['customer', 'deal', 'meeting'][i] }, '種類', String(10 + i)], onSelect: noop })) }));
add('ontology', 'Graph 定義（bb-go-type-ledger）', workspaceLedger(document, { className: 'bb-go-type-ledger is-counted', ariaLabel: '種類', columns: ['種類', '説明', '件数'],
  rows: ['Person', 'Organization', 'Project'].map((n, i) => ({ key: 'o' + i, cells: [n, n + ' の説明文。長めの文を入れて折り返しと省略を確かめる。', String(i * 7)] })) }), 'bb-graph');
add('world-model', '世界モデル（bb-wm-view-ledger）', workspaceLedger(document, { className: 'bb-wm-view-ledger', ariaLabel: '変数', columns: ['名前', '種類', '認識の状態', '版'],
  rows: ['売上見込み', '解約率', '採用計画'].map((n, i) => ({ key: 'w' + i, cells: [n, '変数', i ? '観測済み' : '未確認', 'v' + (i + 1)], onSelect: noop })) }), 'bb-wm');
window.__ready = true;
</script>`;
const server = createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/') { res.setHeader('content-type', 'text/html'); return res.end(page_html); }
  try { const b = await readFile(join(ROOT, 'ui', url)); res.setHeader('content-type', types[extname(url)] ?? 'application/octet-stream'); res.end(b); } catch { res.statusCode = 404; res.end(); }
}).listen(0);
const port = server.address().port;
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const results = [];
for (const [w, h] of [[1440, 900], [390, 844]]) {
  const page = await (await browser.newContext({ viewport: { width: w, height: h } })).newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await page.goto(`http://127.0.0.1:${port}/`); await page.waitForFunction(() => window.__ready);
  await page.screenshot({ path: join(OUT, `${w}-all.png`), fullPage: true });
  for (const id of ['one-line', 'two-line', 'ontology', 'world-model']) {
    await page.locator('#' + id).screenshot({ path: join(OUT, `${w}-${id}.png`) });
    results.push({ viewport: w, ledger: id, ...(await page.evaluate((id) => {
      const box = document.getElementById(id);
      const rows = [...box.querySelectorAll('.bb-ws-ledger-row')];
      const sizes = [...box.querySelectorAll('.bb-ws-ledger-row, .bb-ws-ledger-row *')].filter((n) => n.textContent.trim()).map((n) => parseFloat(getComputedStyle(n).fontSize));
      const ledger = box.querySelector('.bb-ws-ledger');
      return { headHeight: rows[0].getBoundingClientRect().height, rowHeights: rows.slice(1).map((r) => Math.round(r.getBoundingClientRect().height * 10) / 10), minFontPx: Math.min(...sizes),
        ledgerScrollsInside: ledger.scrollWidth > ledger.clientWidth, pageHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth };
    }, id)) });
  }
}
await browser.close(); server.close();
console.log(JSON.stringify(results, null, 1));
