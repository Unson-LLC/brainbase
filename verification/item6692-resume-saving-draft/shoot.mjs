// Usage: node shoot.mjs <repo-root> <playwright-core path> [before]
// Real knowledge screen in Chromium against a synthetic in-memory API that follows the save contract.
// The host options match the organization edition (directory presentation, drawer details).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { createRequire } from 'node:module';
const [ROOT, PLAYWRIGHT, MODE] = process.argv.slice(2);
const OUT = join(ROOT, 'verification/item6692-resume-saving-draft');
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
const STORED = { key: 'stored-key', domain: 'product' };
let draft; let failNext; let hold; let log; let saves;
const reset = () => {
  draft = { draft_id: 'draft-sample', project_code: 'sample', kind: 'decision', title: '初回提案の前に確認すること', summary: '利用目的と判断期限を先に確認する。', content: '顧客への初回提案では、まず利用目的と判断期限を確認する。', applicability: { scope: 'project' }, source_pointer: null, relations: [], revision: 2, status: 'saving', save_idempotency_key: STORED.key, save_decision_domain: STORED.domain };
  failNext = false; hold = null; log = []; saves = new Map();
};
const item = () => ({ id: 'decision-sample', type: 'decision', title: draft.title, summary: draft.summary, canonical_content: draft.content, scope: 'project', version: '2', content_hash: 'sha256:sample', source: { content_state: 'fetched', kind: 'draft' }, relations: [], lifecycle: { status: 'active' } });
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (url.pathname === '/') { res.setHeader('content-type', 'text/html'); return res.end(html); }
  if (url.pathname.startsWith('/api/')) {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const path = url.pathname.replace('/api/projects/sample/knowledge', '');
    const note = (status) => { if (path.startsWith('/drafts') || path.startsWith('/items/')) log.push(`${req.method} ${path} -> ${status}${path.endsWith('/save') ? ` (stored key: ${req.headers['idempotency-key'] === STORED.key})` : ''}`); };
    const reply = (status, body) => { note(status); send(status, body); };
    if (path === '/items') return reply(200, { state: 'empty', records: [], absence_confirmed: true });
    if (path === '/authority-domains') return reply(200, { domains: [{ id: 'product', label: 'プロダクト' }] });
    if (path === '/drafts/draft-sample' && req.method === 'GET') return reply(200, draft);
    if (path === '/drafts/draft-sample' && req.method === 'PATCH') return draft.status === 'draft' ? reply(200, draft) : reply(409, { error: { code: 'knowledge_draft_not_editable' } });
    if (path === '/drafts/draft-sample/save') {
      const body = JSON.parse(raw); const key = req.headers['idempotency-key'];
      if (hold) await hold;
      if (failNext) { failNext = false; return reply(500, { error: { code: 'upstream_unavailable' } }); }
      if (key !== STORED.key || body.decision_domain !== STORED.domain || body.revision !== draft.revision) return reply(409, { error: { code: 'knowledge_save_in_progress' } });
      draft.status = 'saved';
      if (!saves.has(key)) saves.set(key, { status: 'saved', canonical: { id: 'decision-sample', version: '2' }, expected_version: '2', canonical_content_hash: 'sha256:sample', persistence: { event_saved: true, graph_saved: true, readback_verified: true } });
      return reply(200, saves.get(key));
    }
    if (path === '/items/decision-sample') return reply(200, { item: item(), content_hash: 'sha256:sample', canonical_saved: true, graph_saved: true });
    return reply(404, { error: { code: 'not_found' } });
  }
  try { const body = await readFile(join(ROOT, 'ui', url.pathname)); res.setHeader('content-type', types[extname(url.pathname)] ?? 'application/octet-stream'); res.end(body); } catch { res.statusCode = 404; res.end(); }
}).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/?knowledge_project=sample&knowledge_draft=draft-sample`;
const browser = await chromium.launch();
const report = [];
for (const [width, height] of [[1440, 900], [390, 844]]) {
  reset();
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  page.on('pageerror', (error) => { console.error('PAGEERROR', error.message); process.exitCode = 1; });
  const open = async () => { await page.goto(base); await page.waitForFunction(() => window.controller?.state.candidate.state !== 'idle' && window.controller.state.authority.state === 'ready'); };
  const commit = (state) => page.waitForFunction((expected) => window.controller.state.commit.state === expected, state);
  const shot = async (name, focus) => {
    if (focus) await page.getByRole('button', { name: focus, exact: true }).last().scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(OUT, `${width}-${name}.png`) });
    report.push({ name: `${width}-${name}`, noHorizontalScroll: await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth) });
  };
  await open();
  if (MODE === 'before') {
    await page.locator('input[name=selection][value=create]').check();
    await page.locator('select[name=decision_domain]').selectOption('product');
    await page.locator('.knowledge-review-form select[name=scope]').selectOption('project');
    await page.getByRole('button', { name: '確認して正本へ保存' }).click();
    await commit('conflict');
    await shot('0-before');
    await page.getByRole('button', { name: '再試行（入力を保持）' }).click();
    await page.waitForFunction(() => window.controller.state.commit.pending_draft_update?.latest_revision);
    await page.getByRole('button', { name: '保持した内容を再適用して保存' }).click();
    await page.waitForFunction(() => window.controller.state.commit.state === 'conflict' && window.controller.state.commit.pending_draft_update?.latest_revision === null);
  } else {
    await shot('1-stopped-top');
    await shot('1-stopped', '保存を続ける');
    failNext = true;
    await page.getByRole('button', { name: '保存を続ける' }).click();
    await commit('error_retryable');
    await shot('2-failed');
    // Read the page again: the same stored save must still be available.
    await open();
    let release; hold = new Promise((resolve) => { release = resolve; });
    await page.getByRole('button', { name: '保存を続ける' }).dblclick();
    await commit('saving');
    // On the wide layout the second click lands on the backdrop and closes the panel.
    await page.waitForTimeout(400);
    const result = page.locator('[data-knowledge-save-result]');
    if (!await page.getByRole('heading', { name: '正本への保存' }).isVisible()) await result.click();
    await shot('3-resending');
    release();
    await commit('verified');
    await page.getByRole('heading', { name: '正本への保存' }).scrollIntoViewIfNeeded();
    await page.locator('.knowledge-success-copy').scrollIntoViewIfNeeded();
    await shot('4-saved');
  }
  report.push({ width, requests: log, saved: saves.size });
}
await browser.close(); server.close();
console.log(JSON.stringify(report, null, 1));
