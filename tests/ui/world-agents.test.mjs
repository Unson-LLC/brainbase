/* story-world-agents-step1-v1: AI agents from a host's execution-state projection (world-agents.v1) stand at
 * their business's entrance or in the common headquarters, never in the plaza.  needs_you is the strongest
 * sign, blocked the second (another colour and shape), working a low dot, idle quiet; a stale needs_you or
 * blocked keeps its sign with a freshness caution; anything unconfirmed is said, never drawn as idle or 0.
 * Without the host's projection (unset, null / 404, flag off) the world is drawn as before.  The standing
 * limits of the top banner gather behind one chip that opens in one press (Tier B), and at most three
 * actionable rows stand at the top (Tier A).  WebGL is unavailable here; the scene has its own test. */
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../workspace-kit.js', () => import('../../ui/workspace-kit.js'));
vi.mock('../../workspace-kit.js?capability=workspace-skeleton-v1', () => import('../../ui/workspace-kit.js'));
vi.mock('../../surface-cache.js', () => import('../../ui/surface-cache.js'));
import { createWorldView, fetchWorldAgents, layoutWorld, worldBusinessesPath, WORLD_CANVAS_PRESENTATION_VERSION } from '../../ui/world/world-view.js';
import { createWorldCanvasUI } from '../../ui/world/world-canvas-ui.js';
import {
  normalizeWorldAgents, placeWorldAgents, worldAgentBlockerText, worldAgentCardBlocks, worldAgentCityCode, worldAgentCounts, worldAgentLook, worldAgentPulseLine,
  worldAgentStateText, worldAgentAvatar, WORLD_AGENT_BLOCKER_LABELS, WORLD_AGENT_LOOKS, WORLD_AGENT_SOURCE_TEXT,
} from '../../ui/world/world-work-rail.js';
import { FakeDocument, findAll, jsonResponse, waitFor } from './world-canvas-harness.mjs';

const CHECKED_AT = '2026-12-01T02:15:00.000Z';
function agent(id, state, extra = {}) {
  return {
    agent_id: `agent_${id}`, slug: id, display_name: `${id}｜役割`, role_summary: `${id}の役割`,
    zone: 'hq', home_project_code: 'unson', current_project_code: null,
    state, freshness: 'fresh', observed_at: '2026-12-01T02:10:05.000Z', age_sec: 295,
    summary_line: '稼働ワーカー 1体', blocker_code: null,
    metrics: { active_workers: 1, needs_you_count: null, open_items_count: null },
    drilldown: { available: false, href: null, unavailable_reason: 'Step 1は読み取り投影のみ（Orcaアプリで確認）' },
    ...extra,
  };
}
function answer(agents, extra = {}) {
  return {
    contract_version: 'world-agents.v1', organization_id: 'org', viewer_scope: 'owner', source: 'orca_run_receipt_projection',
    is_canonical_judgment: false, snapshot_interval_sec: 300, stale_threshold_sec: 305, read_state: 'confirmed', checked_at: CHECKED_AT,
    agents, ...extra,
  };
}

describe('the four states and the asymmetric freshness (AC-04, AC-05)', () => {
  it('keeps a stale needs_you or blocked as its strong sign with a caution, and greys a stale working agent', () => {
    expect(worldAgentLook({ state: 'needs_you', freshness: 'stale' })).toEqual({ look: 'needs_you', caution: true });
    expect(worldAgentLook({ state: 'blocked', freshness: 'stale' })).toEqual({ look: 'blocked', caution: true });
    expect(worldAgentLook({ state: 'blocked', freshness: 'unconfirmed' })).toEqual({ look: 'blocked', caution: true });
    expect(worldAgentLook({ state: 'working', freshness: 'stale' })).toEqual({ look: 'stale', caution: false });
    expect(worldAgentLook({ state: 'working', freshness: 'fresh' })).toEqual({ look: 'working', caution: false });
    expect(worldAgentLook({ state: 'idle', freshness: 'fresh' })).toEqual({ look: 'idle', caution: false });
  });

  it('never turns unconfirmed, an unknown state or an unknown freshness into idle', () => {
    for (const entry of [{ state: 'unconfirmed', freshness: 'fresh' }, { state: 'idle', freshness: 'unconfirmed' }, { state: 'working', freshness: 'unconfirmed' }, { state: 'sleeping', freshness: 'fresh' }, {}]) {
      expect(worldAgentLook(entry).look).toBe('unconfirmed');
    }
  });

  it('keeps the explicit stale / unconfirmed freshness apart from an unknown one, which fails closed and is not counted', () => {
    const projection = normalizeWorldAgents(answer([
      agent('fresh', 'needs_you', { freshness: 'fresh' }),
      agent('stale', 'needs_you', { freshness: 'stale' }),
      agent('unconf', 'needs_you', { freshness: 'unconfirmed' }),
      agent('future', 'needs_you', { freshness: 'future-value' }),
    ]));
    const by = Object.fromEntries(projection.agents.map((entry) => [entry.slug, entry]));
    // 1. fresh: a normal needs_you, counted.
    expect([by.fresh.look, by.fresh.caution]).toEqual(['needs_you', false]);
    expect(worldAgentStateText(by.fresh)).toBe('要決裁（AI の動き・4分前）');
    // 2. stale: the strong sign kept, with the freshness caution (decision table).
    expect([by.stale.look, by.stale.caution]).toEqual(['needs_you', true]);
    expect(worldAgentStateText(by.stale)).toContain('要決裁（鮮度注意');
    // 3. explicit unconfirmed freshness: the same row of the decision table (stale / unconfirmed).
    expect([by.unconf.look, by.unconf.caution]).toEqual(['needs_you', true]);
    // 4. an unknown freshness: grey dashed unconfirmed, no caution, never counted as waiting.
    expect([by.future.look, by.future.caution]).toEqual(['unconfirmed', false]);
    expect(worldAgentStateText(by.future)).toBe('稼働未確認／0件とは確認できません');
    expect(worldAgentStateText(by.future)).not.toContain('要決裁');
    expect(worldAgentCounts(projection)).toMatchObject({ needs_you: 3, unconfirmed: 1 });
    expect(worldAgentPulseLine(projection).text).toBe('AI の動き: 稼働中 0 / 4（要確認 3・未確認 1）');
    for (const freshness of [undefined, null, '', 'STALE', 42]) {
      expect(worldAgentLook({ state: 'needs_you', freshness })).toEqual({ look: 'unconfirmed', caution: false });
      expect(worldAgentLook({ state: 'blocked', freshness })).toEqual({ look: 'unconfirmed', caution: false });
    }
  });

  it('says the age and the caution in words, and unconfirmed as not zero', () => {
    const projection = normalizeWorldAgents(answer([
      agent('a', 'needs_you', { freshness: 'stale', age_sec: 900 }),
      agent('b', 'working', { freshness: 'stale', age_sec: 720 }),
      agent('c', 'unconfirmed', { freshness: 'unconfirmed', age_sec: null, observed_at: null }),
    ]));
    const by = Object.fromEntries(projection.agents.map((entry) => [entry.slug, entry]));
    const doc = new FakeDocument();
    const text = (entry) => worldAgentCardBlocks(doc, entry).map((node) => node.textContent).join(' ');
    expect(text(by.a)).toContain('要決裁（鮮度注意：15分前時点・最新未確認）');
    expect(text(by.b)).toContain('稼働期限切れ（最終確認 12分前・最新未確認）');
    expect(text(by.c)).toContain('稼働未確認／0件とは確認できません');
  });

  it('reads a failed or off-contract answer as unavailable, and no answer as off', () => {
    expect(normalizeWorldAgents(null)).toBeNull();
    expect(normalizeWorldAgents(undefined)).toBeNull();
    expect(normalizeWorldAgents({ status: 'failed', reason: 'HTTP 500' })).toMatchObject({ read: 'unavailable', reason: 'HTTP 500', agents: [] });
    expect(normalizeWorldAgents({ ...answer([]), contract_version: 'world-agents.v0' })).toMatchObject({ read: 'unavailable', reason: 'contract_mismatch' });
    expect(normalizeWorldAgents({ ...answer([]), is_canonical_judgment: true })).toMatchObject({ read: 'unavailable' });
    expect(worldAgentPulseLine(normalizeWorldAgents({ status: 'failed' })).text).toBe('AI の動き: 稼働未確認／0件とは確認できません');
    expect(WORLD_AGENT_SOURCE_TEXT).not.toContain('Orca');
    expect(WORLD_AGENT_SOURCE_TEXT).not.toContain('投影');
  });
});

describe('the avatar pin', () => {
  it('uses distinct signs for needs_you and blocked', () => {
    expect(WORLD_AGENT_LOOKS.needs_you.badge).toBe('?');
    expect(WORLD_AGENT_LOOKS.blocked.badge).toBe('!');
  });

  it('keeps old and new v1 projections compatible and uses one safe fallback', () => {
    const doc = new FakeDocument();
    doc.location = { origin: 'https://world.example' };
    const fallback = { text: 'BO', className: expect.stringContaining('is-tone-') };
    const avatar = (extra) => worldAgentAvatar(doc, normalizeWorldAgents(answer([agent('bot', 'idle', extra)])).agents[0]);
    const expectFallback = (node) => {
      expect(node.textContent).toBe(fallback.text);
      expect(node.className).toEqual(fallback.className);
      expect(node.querySelector('img')).toBeNull();
    };
    for (const extra of [{}, { avatar_url: null }, ...[
      'javascript:alert(1)', 'data:image/png,abc', '/icons/world-agents/bot.SVG', '/icons/world-agents/%2e/bot.png',
      '/icons/world-agents/../bot.png', '/other/bot.png', '//other.example/icons/world-agents/bot.png',
      'https://avatars.slack-edge.com.evil.example/bot.png', 'https://avatars.slack-edge.com@other.example/bot.png',
    ].map((avatar_url) => ({ avatar_url }))]) expectFallback(avatar(extra));

    for (const [url, expected] of [
      ['/icons/world-agents/bot.webp', 'https://world.example/icons/world-agents/bot.webp'],
      ['https://avatars.slack-edge.com/bot.png', 'https://avatars.slack-edge.com/bot.png'],
    ]) {
      const node = avatar({ avatar_url: url });
      const image = node.querySelector('img');
      expect(image.src).toBe(expected);
      image.dispatch('error');
      expectFallback(node);
    }
  });

  it('lists the strongest first', () => {
    const projection = normalizeWorldAgents(answer([agent('i', 'idle'), agent('w', 'working'), agent('b', 'blocked'), agent('n', 'needs_you')]));
    expect(projection.agents.map((entry) => entry.look)).toEqual(['needs_you', 'blocked', 'working', 'idle']);
  });
});

describe('where the agents stand: never in the plaza (AC-03)', () => {
  const cities = [
    { id: 'z', code: 'zeims', name: 'Zeims', kind: null, status: 'active', engagements: [] },
    { id: 'b', code: 'brainbase', name: 'Brainbase', kind: null, status: 'active', engagements: [{ id: 'e', code: 'brainbase-medical-project', name: '医療', status: 'active' }] },
  ];
  const layout = layoutWorld(cities);
  const projection = normalizeWorldAgents(answer([
    agent('zeims-pdm', 'working', { zone: 'business', home_project_code: 'zeims' }),
    agent('pito', 'idle', { zone: 'business', home_project_code: 'brainbase-medical-project' }),
    agent('fabrikam', 'idle', { zone: 'business', home_project_code: 'fabrikam-project' }),
    agent('bot', 'needs_you'),
    agent('ci', 'blocked'),
  ]));
  const places = placeWorldAgents(projection, layout, { plazaRadius: 7, cityRing: 30 });
  const at = (slug) => places.placed.find((place) => place.agent.slug === slug);

  it('stands an agent of a business at its city entrance, on the side facing the plaza', () => {
    const city = layout.cities.find((entry) => entry.business.code === 'zeims');
    const place = at('zeims-pdm');
    expect(place.zone).toBe('business');
    expect(Math.hypot(place.x - city.x, place.z - city.z)).toBeLessThan(city.size);
    expect(Math.hypot(place.x, place.z)).toBeLessThan(Math.hypot(city.x, city.z));
    expect(at('pito').city).toBe('brainbase');
  });

  it('stands an agent of a sub-project at its parent city, by the same rule the card uses', () => {
    expect(worldAgentCityCode('brainbase-medical-project', cities)).toBe('brainbase');
    expect(worldAgentCityCode('zeims', cities)).toBe('zeims');
    expect(worldAgentCityCode('fabrikam-project', cities)).toBeNull();
    expect(worldAgentCityCode(null, cities)).toBeNull();
    expect(at('pito')).toMatchObject({ zone: 'business', city: 'brainbase', fallback: null });
  });

  it('falls back to the headquarters, saying why, when the business is not on the map', () => {
    expect(at('fabrikam')).toMatchObject({ zone: 'hq', fallback: 'business_not_on_map' });
  });

  it('puts the headquarters outside the ring of cities, far from the plaza, and grows the land to it', () => {
    const plazaRadius = 7;
    for (const slug of ['bot', 'ci', 'fabrikam']) expect(Math.hypot(at(slug).x, at(slug).z)).toBeGreaterThan(plazaRadius + 20);
    for (const place of places.placed) expect(Math.hypot(place.x, place.z)).toBeGreaterThan(plazaRadius + 1);
    for (const city of layout.cities) expect(Math.hypot(places.hq.x - city.x, places.hq.z - city.z)).toBeGreaterThan(city.size * 0.75 + Math.max(places.hq.width, places.hq.depth) / 2);
    expect(places.extent).toBeGreaterThan(layout.extent);
  });
});

describe('the minimal card (AC-07)', () => {
  const doc = new FakeDocument();
  it('shows at most five items, one way down only when it is available and safe, and the source line', () => {
    const projection = normalizeWorldAgents(answer([
      agent('open', 'needs_you', { drilldown: { available: true, href: 'https://orca.example/items/1', unavailable_reason: null } }),
      agent('unsafe', 'blocked', { drilldown: { available: true, href: 'javascript:alert(1)', unavailable_reason: null } }),
      agent('closed', 'idle'),
    ]));
    const by = Object.fromEntries(projection.agents.map((entry) => [entry.slug, entry]));
    for (const entry of projection.agents) {
      const blocks = worldAgentCardBlocks(doc, entry);
      expect(blocks.length).toBeLessThanOrEqual(5);
      const nodes = blocks.flatMap((block) => [block, ...findAll(block, () => true)]);
      expect(nodes.filter((node) => node.tagName === 'BUTTON')).toHaveLength(0);
      expect(blocks.at(-1).textContent).toBe(WORLD_AGENT_SOURCE_TEXT);
    }
    const link = (entry) => worldAgentCardBlocks(doc, entry).flatMap((block) => findAll(block, (node) => node.tagName === 'A'));
    expect(link(by.open).map((node) => node.getAttribute('href'))).toEqual(['https://orca.example/items/1']);
    expect(link(by.unsafe)).toHaveLength(0);
    const closed = worldAgentCardBlocks(doc, by.closed).map((node) => node.textContent).join(' ');
    expect(closed).toContain('開けません：Step 1は読み取り投影のみ（Orcaアプリで確認）');
    expect(closed).toContain('共通本部');
  });

  it('translates blocker_code into plain Japanese for stopped agents and never leaks raw codes', () => {
    expect(WORLD_AGENT_BLOCKER_LABELS).toEqual({});
    expect(Object.isFrozen(WORLD_AGENT_BLOCKER_LABELS)).toBe(true);
    // Direct code inputs: empty, unknown, prototype key, and custom dictionary.
    for (const empty of [null, undefined, '', '   ']) {
      expect(worldAgentBlockerText(empty)).toBe('止まった訳は記録されていません');
    }
    expect(worldAgentBlockerText('RAW_UNKNOWN_CODE')).toBe('止まった訳を読み取れません');
    expect(worldAgentBlockerText('toString')).toBe('止まった訳を読み取れません');
    expect(worldAgentBlockerText('approval_needed', { approval_needed: '承認を待っています' })).toBe('承認を待っています');
    expect(worldAgentBlockerText('blank_entry', { blank_entry: '   ' })).toBe('止まった訳を読み取れません');

    const projection = normalizeWorldAgents(answer([
      agent('stopped-empty', 'blocked', { blocker_code: null }),
      agent('stopped-unknown', 'blocked', { blocker_code: 'INTERNAL_RAW_ERR_42' }),
      agent('stopped-mapped', 'blocked', { blocker_code: 'quota_wait' }),
      agent('running', 'working', { blocker_code: 'SHOULD_NOT_SHOW' }),
    ]));
    const by = Object.fromEntries(projection.agents.map((entry) => [entry.slug, entry]));
    expect(worldAgentBlockerText(by['stopped-empty'])).toBe('止まった訳は記録されていません');
    expect(worldAgentBlockerText(by['stopped-unknown'])).toBe('止まった訳を読み取れません');
    expect(worldAgentBlockerText(by['stopped-mapped'], { quota_wait: '利用上限の回復待ち' })).toBe('利用上限の回復待ち');
    expect(worldAgentBlockerText(by.running)).toBeNull();

    const cardText = (entry, opts) => worldAgentCardBlocks(doc, entry, opts).map((node) => node.textContent).join(' ');
    expect(cardText(by['stopped-empty'])).toContain('止まった訳は記録されていません');
    const unknownCard = cardText(by['stopped-unknown']);
    expect(unknownCard).toContain('止まった訳を読み取れません');
    expect(unknownCard).not.toContain('INTERNAL_RAW_ERR_42');
    const mappedCard = cardText(by['stopped-mapped'], { blockerLabels: { quota_wait: '利用上限の回復待ち' } });
    expect(mappedCard).toContain('利用上限の回復待ち');
    expect(mappedCard).not.toContain('quota_wait');
    expect(cardText(by.running)).not.toContain('止まった訳');
    expect(cardText(by.running)).not.toContain('SHOULD_NOT_SHOW');
  });
});

describe('Tier A and the Tier B chip on the top banner (AC-09)', () => {
  function ui() {
    const doc = new FakeDocument();
    const stage = doc.createElement('div').setRect({ width: 1200, height: 740 });
    doc.body.append(stage);
    const canvas = createWorldCanvasUI({ doc, stage, questLimit: 3 });
    const quests = () => stage.querySelector('.bb-world-canvas-quests');
    const chip = () => stage.querySelector('.bb-world-canvas-constraints');
    return { canvas, quests, chip, stage };
  }

  it('gathers the standing limits behind one folded chip that opens every row in one press', () => {
    const { canvas, quests, chip } = ui();
    canvas.addNote({ summary: 'あなたを待っている判断 2件', tone: 'attention' });
    canvas.addNote({ summary: '判断の記録：未接続', tone: 'warning', tier: 'constraint', reason: '各メンバーのMacにあり' });
    canvas.addNote({ summary: '記憶の整理：未接続', tone: 'info', tier: 'constraint' });
    const top = quests().children.filter((node) => node.classList.contains('bb-world-canvas-quest'));
    expect(top.map((node) => node.getAttribute('aria-label'))).toEqual(['あなたを待っている判断 2件']);
    const toggle = chip().querySelector('.bb-world-canvas-constraints-toggle');
    expect(toggle.textContent).toBe('計器の制約 2件 ▾');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const list = chip().querySelector('.bb-world-canvas-constraints-list');
    expect(list.hidden).toBe(true);
    // Folded, never removed: the rows and their reasons stay in the page (P9).
    expect(list.textContent).toContain('判断の記録：未接続');
    expect(list.textContent).toContain('各メンバーのMacにあり');
    toggle.dispatch('click');
    expect(list.hidden).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent).toBe('計器の制約 2件 ▴');
  });

  it('opens the chip by itself when a read fails now, until the viewer folds it', () => {
    const { canvas, chip } = ui();
    canvas.addNote({ summary: '判断の記録：未接続', tone: 'warning', tier: 'constraint' });
    canvas.addNote({ summary: '事業：読めない（0件とは確認できません）', tone: 'warning', incident: true });
    const toggle = chip().querySelector('.bb-world-canvas-constraints-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    toggle.dispatch('click');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps at most three actionable rows at the top and counts the rest on the chip', () => {
    const { canvas, quests, chip } = ui();
    for (const n of [1, 2, 3, 4, 5]) canvas.addNote({ summary: `例外 ${n}`, tone: 'attention' });
    expect(quests().children.filter((node) => node.classList.contains('bb-world-canvas-quest'))).toHaveLength(3);
    expect(chip().querySelector('.bb-world-canvas-constraints-toggle').textContent).toBe('ほかの確認 2件 ▾');
    expect(chip().querySelector('.bb-world-canvas-constraints-list').textContent).toContain('例外 5');
  });

  it('adds no chip without tiers (the component as before)', () => {
    const doc = new FakeDocument();
    const stage = doc.createElement('div').setRect({ width: 1200, height: 740 });
    doc.body.append(stage);
    const canvas = createWorldCanvasUI({ doc, stage });
    for (const n of [1, 2, 3, 4, 5]) canvas.addNote({ summary: `例外 ${n}`, tone: 'attention' });
    expect(stage.querySelector('.bb-world-canvas-quests').children).toHaveLength(5);
    expect(stage.querySelector('.bb-world-canvas-constraints')).toBeNull();
  });
});

// The view itself, with WebGL unavailable (the list fallback stands in for the scene).
const businesses = [{ id: 'id-zeims', code: 'zeims', name: 'Zeims', kind: null, status: 'active', purpose: null, summary: null, engagements: [{ id: 'id-eng-1', code: 'eng-1', name: 'エンジニアリング', summary: null, status: 'active' }], activity: { decisions: 0, window_days: 30 } }];
const views = [];
afterEach(() => { views.splice(0).forEach((view) => view.dispose()); vi.unstubAllGlobals(); });
async function mountView(extra = {}) {
  const doc = new FakeDocument();
  const root = doc.createElement('main');
  const rail = doc.createElement('aside');
  doc.body.append(root, rail);
  const calls = [];
  const fetcher = async (path) => {
    calls.push(path);
    if (path.split('?')[0].endsWith('/businesses')) return jsonResponse(200, { status: 'ok', businesses, unplaced: [], excluded: { inactive: 0 }, filtered_out_count: 2, source: { authority: 'organization_graph', server: 'https://example.test' }, vocabulary: { kinds: [], statuses: [] } });
    if (path.endsWith('/organization-judgments')) return jsonResponse(200, { status: 'unavailable', reason: 'judgment_journal_not_connected' });
    if (path.endsWith('/work-summary')) return jsonResponse(200, { status: 'ok', as_of: CHECKED_AT, businesses: { zeims: { state: 'complete', open: 0, needs_check: [] } } });
    return jsonResponse(404, { status: 'not_found' });
  };
  const view = createWorldView({ root, rail, presentation: 'canvas', document: doc, fetcher, selection: { read: () => ({}), write: () => {} }, ...extra });
  views.push(view);
  root.querySelector('.bb-world-stage').setRect({ width: 900, height: 600 });
  const settled = async () => {
    for (let i = 0; i < 50 && !String(root.textContent).includes('3D'); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  };
  await settled();
  return { root, calls, text: () => String(root.textContent) };
}

describe('the world view with and without the agents (AC-02, AC-08, AC-10)', () => {
  it('draws the world as before without the option, with null (404 / flag off), and reads nothing more', async () => {
    const plain = await mountView();
    const off = await mountView({ worldAgents: () => null });
    const notFound = await mountView({ worldAgents: fetchWorldAgents(async () => jsonResponse(404, {})) });
    expect(WORLD_CANVAS_PRESENTATION_VERSION).toBe('brainbase.world-canvas.v1');
    for (const app of [plain, off, notFound]) {
      expect(app.text()).not.toContain('Orca');
      expect(app.text()).not.toContain('AI の動き');
      expect(app.root.querySelector('.bb-world-pulse-agents')).toBeNull();
      expect(app.calls).not.toContain('/api/extensions/world/agents');
    }
    expect(off.text()).toBe(plain.text());
    expect(notFound.text()).toBe(plain.text());
  });

  it('says the agents are unconfirmed when the read fails, never zero, and keeps the plaza note as it was', async () => {
    const app = await mountView({ worldAgents: fetchWorldAgents(async () => jsonResponse(500, {})) });
    expect(app.text()).toContain('AIの稼働：未確認（0件とは確認できません）');
    expect(app.root.querySelector('.bb-world-pulse-agents').textContent).toContain('稼働未確認／0件とは確認できません');
    expect(app.text()).toContain('判断の記録：未接続');
    expect(app.text()).not.toMatch(/AI の動き: 稼働中 0 \//u);
    // A failed read now opens the chip of standing limits by itself.
    expect(app.root.querySelector('.bb-world-canvas-constraints-toggle').getAttribute('aria-expanded')).toBe('true');
  });

  it('adds one actionable row for the exceptions and its own line under 世界のいま, apart from the businesses', async () => {
    const app = await mountView({ worldAgents: async () => answer([
      agent('bot', 'needs_you'), agent('ci', 'blocked', { blocker_code: 'UNRECOGNIZED_RAW_CODE' }), agent('dev', 'working'), agent('idle', 'idle'),
      agent('zeims-pdm', 'working', { zone: 'business', home_project_code: 'zeims' }),
    ]) });
    const quests = app.root.querySelector('.bb-world-canvas-quests');
    const agentRows = quests.children.filter((node) => String(node.getAttribute?.('aria-label') ?? '').startsWith('AI の動き'));
    expect(agentRows.map((node) => node.getAttribute('aria-label'))).toEqual(['AI の動き：確認待ち 1体・停止中 1体']);
    const line = app.root.querySelector('.bb-world-pulse-agents');
    expect(line.textContent).toContain('AI の動き: 稼働中 2 / 5（要確認 1・停止 1）');
    expect(line.textContent).toContain(WORLD_AGENT_SOURCE_TEXT);
    expect(app.text()).not.toContain('Orca投影');
    expect(app.text()).not.toContain('UNRECOGNIZED_RAW_CODE');
    // The businesses' own count stays its own row.
    const head = app.root.querySelector('.bb-world-pulse-head');
    expect(head.textContent).toContain('世界のいま');
    expect(head.textContent).not.toContain('AI');
    expect(app.root.querySelector('.bb-world-pulse-list').textContent).toContain('Zeims');
    expect(app.root.querySelector('.bb-world-pulse-agents').textContent).toContain('2 / 5');
    expect(app.text()).toContain('テスト用・終了した事業など2件は地図に出していません');
    // The row opens the exceptions; an agent opens its minimal card, with no approve or rewrite button.
    agentRows[0].querySelector('button').click();
    const drawer = app.root.querySelector('.bb-world-canvas-rail-body');
    expect(drawer.textContent).toContain('確認待ち・停止中のAI');
    expect(drawer.textContent).toContain('止まった訳を読み取れません');
    expect(drawer.textContent).not.toContain('UNRECOGNIZED_RAW_CODE');
    const rows = drawer.querySelectorAll('.bb-world-agent-row');
    expect(rows.map((node) => node.classList.contains('is-needs_you') || node.classList.contains('is-blocked'))).toEqual([true, true]);
    rows[0].click();
    expect(drawer.textContent).toContain('bot｜役割');
    expect(drawer.textContent).toContain(WORLD_AGENT_SOURCE_TEXT);
    expect(findAll(drawer, (node) => node.tagName === 'BUTTON' && /承認|書き換|更新|approve/iu.test(String(node.textContent)))).toHaveLength(0);
  });

  it('names the parent city of a sub-project agent in the list and on its card, never the headquarters fallback', async () => {
    const app = await mountView({ worldAgents: async () => answer([agent('eng-dev', 'needs_you', { zone: 'business', home_project_code: 'eng-1' })]) });
    const list = app.root.querySelector('.bb-world-agent-fallback');
    expect(list.textContent).toContain('eng-dev｜役割（Zeims）');
    list.querySelector('.bb-world-agent-row').click();
    const drawer = app.root.querySelector('.bb-world-canvas-rail-body');
    expect(drawer.textContent).toContain('担当事業：Zeims');
    expect(drawer.textContent).not.toContain('地図に無いため共通本部に表示');
  });

  it('forwards ?include_test=1 from the page to the businesses read, and leaves it off otherwise', async () => {
    expect(worldBusinessesPath('?include_test=1')).toBe('/api/extensions/world/businesses?include_test=1');
    expect(worldBusinessesPath('?foo=bar&include_test=true')).toBe('/api/extensions/world/businesses?include_test=1');
    for (const search of ['', '?include_test=0', '?include_test=', '?other=1', undefined]) expect(worldBusinessesPath(search)).toBe('/api/extensions/world/businesses');
    const plain = await mountView();
    expect(plain.calls).toContain('/api/extensions/world/businesses');
    expect(plain.calls.some((path) => path.includes('include_test'))).toBe(false);
    vi.stubGlobal('location', { search: '?include_test=1', href: 'http://localhost/?include_test=1#world' });
    const owner = await mountView();
    expect(owner.calls).toContain('/api/extensions/world/businesses?include_test=1');
    expect(owner.text()).toContain('Zeims');
  });

  it('lists every agent with its place in the list fallback', async () => {
    const app = await mountView({ worldAgents: async () => answer([agent('zeims-pdm', 'idle', { zone: 'business', home_project_code: 'zeims' }), agent('fabrikam', 'idle', { zone: 'business', home_project_code: 'fabrikam-project' })]) });
    const list = app.root.querySelector('.bb-world-agent-fallback');
    expect(list.textContent).toContain('zeims-pdm｜役割（Zeims）');
    expect(list.textContent).toContain('fabrikam｜役割（共通本部）');
  });
});
