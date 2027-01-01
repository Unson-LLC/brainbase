// Usage: node shoot.mjs <repo-root> <playwright-core path> [before]
// Opens stored drafts with sources, saves them without touching the source, and records what was sent.
// Real knowledge screen in Chromium against a synthetic in-memory API that stores what it is sent.
// The host options match the organization edition (directory presentation, drawer details).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { createRequire } from 'node:module';
const [ROOT, PLAYWRIGHT, MODE] = process.argv.slice(2);
const OUT = join(ROOT, 'verification/knowledge-draft-sources');
const { chromium } = createRequire(import.meta.url)(PLAYWRIGHT);
const types = { '.js': 'text/javascript', '.css': 'text/css' };
const html = `<!doctype html><html lang=ja><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<link rel=stylesheet href="/brainbase-tokens.css"><link rel=stylesheet href="/workspace-kit.css"><link rel=stylesheet href="/outcome-knowledge.css">
<style>body{margin:0;background:var(--bb-color-canvas)}</style><div id=root style="padding:16px"></div>
<script type=module>
import { createKnowledgeOutcomeController } from '/outcome-knowledge.js';
const api = async (path) => { const r = await fetch(path); const body = await r.json(); if (!r.ok) throw Object.assign(new Error('request failed'), { status: r.status, payload: body }); return body; };
const apiMutation = async (path, { method = 'POST', body, key } = {}) => { const r = await fetch(path, { method, headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) }); const payload = await r.json(); if (!r.ok) throw Object.assign(new Error('request failed'), { status: r.status, payload }); return payload; };
window.controller = createKnowledgeOutcomeController({ root: document.getElementById('root'), api, apiMutation, project: { code: 'sample', name: '見本' }, session: () => ({ role: 'owner' }), presentation: 'directory', detailPresentation: 'drawer' });
</script></html>`;
const document = { uri: 'https://example.test/guide', kind: 'document', item_id: 'item-sample' };
const CASES = {
  '1-object': document,
  '2-nested': { uri: document },
  '3-several': [document, 'https://example.test/other'],
  '4-unreadable': { uri: { id: 7 }, kind: 'document' },
};
let draft; let sent;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (url.pathname === '/') { res.setHeader('content-type', 'text/html'); return res.end(html); }
  if (url.pathname.startsWith('/api/')) {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const path = url.pathname.replace('/api/projects/sample/knowledge', '');
    if (path === '/items') return send(200, { state: 'empty', records: [], absence_confirmed: true });
    if (path === '/authority-domains') return send(200, { domains: [{ id: 'product', label: 'プロダクト' }] });
    if (path === '/drafts/draft-sample') {
      if (req.method === 'PATCH') { const body = JSON.parse(raw); sent = body.source_pointer; draft = { ...draft, ...body, revision: draft.revision + 1 }; }
      return send(200, draft);
    }
    return send(404, { error: { code: 'not_found' } });
  }
  try { const body = await readFile(join(ROOT, 'ui', url.pathname)); res.setHeader('content-type', types[extname(url.pathname)] ?? 'application/octet-stream'); res.end(body); } catch { res.statusCode = 404; res.end(); }
}).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/?knowledge_project=sample&knowledge_draft=draft-sample`;
const browser = await chromium.launch();
const report = [];
for (const [width, height] of [[1440, 900], [390, 844]]) {
  for (const [name, stored] of Object.entries(CASES)) {
    if (MODE === 'before' && name !== '1-object') continue;
    draft = { draft_id: 'draft-sample', project_code: 'sample', kind: 'decision', title: '初回提案の前に確認すること', summary: '利用目的と判断期限を先に確認する。', content: '初回提案では、まず利用目的と判断期限を確認する。', applicability: { scope: 'project' }, source_pointer: stored, relations: [], revision: 1, status: 'draft' };
    sent = undefined;
    const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (error) => { console.error('PAGEERROR', error.message); process.exitCode = 1; });
    await page.goto(base);
    await page.waitForFunction(() => window.controller?.state.candidate.state !== 'idle' && window.controller.state.authority.state === 'ready');
    await page.locator('input[name=source_pointer]').evaluate((node) => node.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: join(OUT, `${width}-${MODE === 'before' ? '0-before' : name}.png`) });
    const shown = await page.locator('input[name^=source_]').evaluateAll((nodes) => nodes.map((node) => node.value));
    await page.locator('.knowledge-review-form select[name=scope]').selectOption('project');
    await page.locator('select[name=decision_domain]').selectOption('product');
    await page.locator('input[name=selection][value=create]').check();
    await page.getByRole('button', { name: '下書き保存' }).click();
    await page.waitForFunction(() => window.controller.state.candidate.version === 2);
    report.push({ width, name, shown, stored, sent, noHorizontalScroll: await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth) });
  }
}
await browser.close(); server.close();
console.log(JSON.stringify(report, null, 1));
