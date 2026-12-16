/* world-resource-load.v1 (ADR-029): a business's resources in the city details of the world view.
 * The real read pipeline runs with WebGL unavailable; these assertions do not establish browser/canvas
 * visual QA.  The shared contract is the generated ui/world-model-resources.js (from src). */
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../workspace-kit.js', () => import('../../ui/workspace-kit.js'));
import { createWorldView } from '../../ui/world/world-view.js';
import { projectWorldWork } from '../../src/world-extension.js';
import { FakeDocument, findAll, jsonResponse, waitFor } from './world-canvas-harness.mjs';

const businesses = ['alpha', 'beta'].map((code) => ({ id: `id-${code}`, code, name: code, kind: null, status: 'active', purpose: null, summary: `${code} summary`, engagements: [], activity: { decisions: 0, window_days: 30 } }));
const workFor = (business) => projectWorldWork({
  business,
  tasks: { state: 'complete', read_at: '2026-12-10T06:00:00Z', items: [{ id: `task-${business.code}`, title: 'Actual task', status: 'waiting', project_codes: [business.code], source_refs: [], assignee_person_id: null }] },
  persons: { state: 'complete', items: [] }, decisions: { state: 'complete', items: [] }, relations: { state: 'complete', items: [] },
}, { now: new Date('2026-12-10T06:10:00Z') });
const payload = () => ({ status: 'ok', businesses, unplaced: [], excluded: { inactive: 0 }, source: { authority: 'organization_graph', server: 'https://example.test' }, vocabulary: { kinds: [], statuses: [] } });

/** Synthetic values with gaps: the measured 0 must stay 0, the missing ones 未確認. */
const synthetic = {
  contract: 'world-resource-load.v1',
  status: 'partial',
  human_cognitive: { state: 'strained', decision_queue_depth: 0, override_ratio: 0.434, fragmentation_hours: null },
  ai_token: { state: 'overloaded', token_consumed: 52_390_000, shadow_compute_usd: 36430.63, waste_ratio: null, input_output_ratio: 334.5 },
};

const contractImports = { count: 0 };
const loadResourceContract = () => {
  contractImports.count += 1;
  return import('../../ui/world-model-resources.js');
};

const views = [];
afterEach(() => { views.splice(0).forEach((view) => view.dispose()); vi.unstubAllGlobals(); });

function mount(extra = {}) {
  const doc = new FakeDocument();
  const root = doc.createElement('main');
  const rail = doc.createElement('aside');
  doc.body.append(root, rail);
  const fetcher = async (path) => {
    if (path.endsWith('/businesses')) return jsonResponse(200, payload());
    if (path.endsWith('/organization-judgments')) return jsonResponse(200, { status: 'unavailable', reason: 'judgment_journal_not_connected' });
    if (path.endsWith('/work-summary')) return jsonResponse(200, { status: 'ok', as_of: '2026-12-10T06:00:00Z', businesses: Object.fromEntries(businesses.map((business) => [business.code, workFor(business).summary])) });
    const code = path.match(/\/businesses\/([^/]+)\/work$/u)?.[1];
    return jsonResponse(200, workFor(businesses.find((business) => business.code === code)));
  };
  const view = createWorldView({ root, rail, presentation: 'canvas', document: doc, fetcher, selection: { read: () => ({}), write: () => {} }, loadResourceContract, ...extra });
  views.push(view);
  root.querySelector('.bb-world-stage').setRect({ width: 900, height: 600 });
  const choose = (code) => {
    const city = root.querySelector('.bb-world-canvas-city');
    city.value = code;
    city.dispatch('change');
  };
  const details = () => root.querySelector('.bb-world-canvas-rail-body');
  return { doc, root, rail, view, choose, details };
}

const TITLE = '資源（人の認知・AIのトークン）';
const resourceBlock = (container) => findAll(container, (node) => node.tagName === 'SECTION' && node.getAttribute('aria-label') === TITLE)[0];
const line = (container, key) => findAll(container, (node) => node.getAttribute?.('data-resource') === key)[0];
const badgeOf = (node) => findAll(node, (child) => child.classList?.contains('bb-graph-badge'))[0];

function serialize(node) {
  if (!node) return null;
  return {
    tag: node.tagName,
    className: node.className,
    attributes: { ...node.attributes },
    text: node.children?.length ? '' : node.textContent,
    children: (node.children ?? []).map(serialize),
  };
}

async function openCity(app, code = 'alpha') {
  await waitFor(() => app.root.querySelector('.bb-world-canvas-city')?.children.length === 3);
  app.choose(code);
  await waitFor(() => findAll(app.details(), (node) => node.getAttribute?.('aria-label') === '出典と時点').length > 0);
}

describe('businessResources in the city details (world-resource-load.v1)', () => {
  it('draws the city exactly as before and never reads the contract when the host gives no resources', async () => {
    const before = contractImports.count;
    const plain = mount({ loadResourceContract: undefined });
    await openCity(plain);
    const defaulted = mount({ businessResources: null, domainResources: null });
    await openCity(defaulted);
    expect(resourceBlock(plain.details())).toBeUndefined();
    expect(plain.details().textContent).not.toContain('資源');
    expect(serialize(defaulted.details())).toEqual(serialize(plain.details()));
    expect(contractImports.count).toBe(before);
  });

  it('shows the two resource rows with state badges and keeps a measured 0 apart from a missing value', async () => {
    const asked = [];
    const app = mount({ businessResources: async (business) => { asked.push(business.code); return synthetic; } });
    await openCity(app);
    await waitFor(() => line(app.details(), 'human_cognitive'));
    expect(asked).toEqual(['alpha']);
    const block = resourceBlock(app.details());
    const human = line(block, 'human_cognitive');
    const ai = line(block, 'ai_token');
    expect(badgeOf(human).textContent).toBe('注意');
    expect(badgeOf(human).className).toBe('bb-graph-badge is-warning');
    expect(badgeOf(ai).textContent).toBe('逼迫');
    expect(badgeOf(ai).className).toBe('bb-graph-badge is-danger');
    // A measured 0 is 0; a missing value is 未確認, never 0.
    expect(human.textContent).toContain('判断待ち 0件');
    expect(human.textContent).toContain('覆し率 43.4%');
    expect(human.textContent).toContain('判断の散らばり 未確認');
    expect(ai.textContent).toContain('消費 52,390,000 tok');
    expect(ai.textContent).toContain('空振り率 未確認');
    // partial says so out loud.
    expect(block.textContent).toContain('一部未接続');
  });

  it('keeps the list-price attribution on its own row, noted as not money spent and out of every total', async () => {
    const app = mount({ businessResources: () => synthetic });
    await openCity(app);
    await waitFor(() => line(app.details(), 'shadow_compute_usd'));
    const block = resourceBlock(app.details());
    const shadow = line(block, 'shadow_compute_usd');
    expect(shadow.textContent).toContain('$36,430.63');
    expect(shadow.textContent).toContain('API 定価換算（実支出ではない）');
    expect(shadow.textContent).toContain('どの合計にも足しません');
    // The AI row names tokens only; the dollar value is not in it and no row adds it to anything.
    expect(line(block, 'ai_token').textContent).not.toContain('$');
    expect(line(block, 'human_cognitive').textContent).not.toContain('$');
    expect(block.textContent).not.toMatch(/合計\s*\$/u);
    expect(block.textContent.match(/\$[\d,.]+/gu)).toEqual(['$36,430.63']);
  });

  it.each([
    ['throws', () => { throw new Error('host_down'); }, 'host_down'],
    ['rejects', () => Promise.reject(new Error('timeout')), 'timeout'],
    ['answers a malformed value', () => 'nonsense', null],
    ['answers an unsupported contract', () => ({ contract: 'world-resource-load.v0', human_cognitive: { state: 'healthy' } }), null],
    ['answers null', () => null, null],
  ])('shows 未確認 (not hidden, not zero) when the host %s, and does not throw', async (_case, businessResources, reason) => {
    const app = mount({ businessResources });
    await openCity(app);
    await waitFor(() => line(app.details(), 'human_cognitive'));
    const block = resourceBlock(app.details());
    expect(block).toBeDefined();
    for (const key of ['human_cognitive', 'ai_token']) {
      const row = line(block, key);
      expect(badgeOf(row).textContent).toBe('未確認');
      expect(row.textContent).toContain('0 とは確認できません');
    }
    if (reason) expect(block.textContent).toContain(reason);
    // The rest of the city is still drawn.
    expect(findAll(app.details(), (node) => node.getAttribute?.('aria-label') === '出典と時点').length).toBeGreaterThan(0);
  });

  it('downgrades invalid values to 未確認 through the shared validator instead of showing them', async () => {
    const app = mount({ businessResources: () => ({ status: 'complete', human_cognitive: { state: 'calm', decision_queue_depth: -3 }, ai_token: { state: 'healthy', token_consumed: Number.NaN, shadow_compute_usd: '12' } }) });
    await openCity(app);
    await waitFor(() => line(app.details(), 'ai_token'));
    const block = resourceBlock(app.details());
    expect(badgeOf(line(block, 'human_cognitive')).textContent).toBe('未確認');
    expect(line(block, 'human_cognitive').textContent).toContain('判断待ち 未確認');
    expect(badgeOf(line(block, 'ai_token')).textContent).toBe('正常');
    expect(line(block, 'ai_token').textContent).toContain('消費 未確認');
    expect(line(block, 'shadow_compute_usd').textContent).toContain('未確認');
    expect(block.textContent).toContain('一部未接続');
  });
});

describe('the four management domains (optional receiver)', () => {
  const overview = (app) => findAll(app.details(), (node) => node.tagName === 'SECTION' && node.getAttribute('aria-label') === '経営ドメインの資源')[0];

  it('draws nothing without domainResources', async () => {
    const app = mount();
    await waitFor(() => app.root.querySelector('.bb-world-canvas-city')?.children.length === 3);
    expect(app.root.textContent).not.toContain('経営ドメインの資源');
  });

  it('lists the given management domains with their states and drops unknown ones', async () => {
    const app = mount({
      domainResources: async () => ({ domains: [
        { id: 'domain:internal_ops', resources: { status: 'complete', human_cognitive: { state: 'overloaded' }, ai_token: { state: 'strained' } } },
        { id: 'domain:customer_revenue', resources: null },
        { id: 'domain:somewhere_else', resources: synthetic },
      ] }),
    });
    await waitFor(() => app.root.querySelector('.bb-world-canvas-city')?.children.length === 3);
    await waitFor(() => app.root.textContent.includes('社内運用'));
    const text = app.root.textContent;
    expect(text).toContain('経営ドメインの資源');
    expect(text).toContain('社内運用');
    expect(text).toContain('顧客価値・売上');
    expect(text).toContain('未接続');
    expect(text).toContain('扱えない区分 1件');
    expect(text).not.toContain('somewhere_else');
  });
});

describe('the shared contract the world reads', () => {
  it('is the generated ui/world-model-resources.js, served next to workspace-kit.js', async () => {
    const { WORLD_RESOURCE_CONTRACT_URL } = await import('../../ui/world/world-resources.js');
    expect(WORLD_RESOURCE_CONTRACT_URL.endsWith('/world-model-resources.js')).toBe(true);
    // In the local web the world is served at /ui/extensions/world/, so the contract is /ui/world-model-resources.js.
    expect(new URL('../../world-model-resources.js', 'http://127.0.0.1/ui/extensions/world/world-resources.js').pathname).toBe('/ui/world-model-resources.js');
  });

  it('shows 未確認 with the reason when the contract cannot be read', async () => {
    const app = mount({ businessResources: () => synthetic, loadResourceContract: () => Promise.reject(new Error('404')) });
    await openCity(app);
    await waitFor(() => line(app.details(), 'human_cognitive'));
    const block = resourceBlock(app.details());
    expect(badgeOf(line(block, 'human_cognitive')).textContent).toBe('未確認');
    expect(block.textContent).toContain('資源の契約を読めない');
  });
});

describe('R1 regressions (#1284)', () => {
  it('P1-2: shows a positive value below display precision as 未満, never as a measured 0', async () => {
    const app = mount({ businessResources: () => ({
      contract: 'world-resource-load.v1',
      status: 'complete',
      human_cognitive: { state: 'healthy', decision_queue_depth: 0, override_ratio: 0.0004, fragmentation_hours: 0.04 },
      ai_token: { state: 'healthy', token_consumed: 1000, shadow_compute_usd: 0.004, waste_ratio: 0.0004, input_output_ratio: 2 },
    }) });
    await openCity(app);
    await waitFor(() => line(app.details(), 'shadow_compute_usd'));
    const block = resourceBlock(app.details());
    const human = line(block, 'human_cognitive');
    expect(human.textContent).toContain('判断待ち 0件');
    expect(human.textContent).toContain('覆し率 0.1%未満');
    expect(human.textContent).toContain('判断の散らばり 0.1未満時間/日');
    expect(human.textContent).not.toContain('0.0%');
    expect(line(block, 'ai_token').textContent).toContain('空振り率 0.1%未満（下界）');
    const shadow = line(block, 'shadow_compute_usd');
    expect(shadow.textContent).toContain('$0.01未満');
    expect(shadow.textContent).not.toContain('$0.00');
  });
});
