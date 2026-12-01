/* story-world-agents-step1-v1 in the real world scene (geometry, materials, labels and the frame loop);
 * only the browser renderer and DOM are faked.  Not a substitute for visual QA in a browser. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDocument, jsonResponse, waitFor } from './world-canvas-harness.mjs';
import { projectWorldFromGraph } from '../../src/world-extension.js';

vi.mock('../../workspace-kit.js', () => import('../../ui/workspace-kit.js'));
const runtime = vi.hoisted(() => ({ doc: null, renderers: [], frames: [], reduced: true }));
vi.mock('../../ui/world/world-vendor.js', async () => {
  const three = await import('three');
  class Renderer {
    constructor() {
      this.domElement = runtime.doc.createElement('canvas');
      this.shadowMap = {};
      this.capabilities = { getMaxAnisotropy: () => 1 };
      this.dispose = vi.fn();
      runtime.renderers.push(this);
    }
    setPixelRatio() {}
    setSize(width, height) {
      const rect = this.domElement.parentNode.getBoundingClientRect();
      this.domElement.setRect({ left: rect.left, top: rect.top, width, height });
    }
    render(scene, camera) {
      scene.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
      this.scene = scene;
      this.camera = camera;
    }
  }
  class Controls {
    constructor(camera) {
      this.camera = camera;
      this.target = new three.Vector3();
      this.enabled = true;
      this.dispose = vi.fn();
    }
    update() { this.camera.lookAt(this.target); }
  }
  return { THREE: { ...three, WebGLRenderer: Renderer }, MapControls: Controls };
});
import { createWorldView } from '../../ui/world/world-view.js';

const NOW = new Date('2026-12-01T02:15:00.000Z');
const businesses = projectWorldFromGraph({
  entities: [
    { id: 'zeims', type: 'project', name: 'Zeims', metadata: { code: 'zeims' } },
    { id: 'brainbase', type: 'project', name: 'Brainbase', metadata: { code: 'brainbase' } },
    { id: 'probe', type: 'project', name: 'ZZ Probe 98972', metadata: { code: 'zz-probe-98972' } },
  ],
  edges: [],
}, NOW);

function agent(slug, state, extra = {}) {
  return {
    agent_id: `agent_${slug}`, slug, display_name: `${slug}｜役割`, role_summary: null, zone: 'hq', home_project_code: 'unson', current_project_code: null,
    state, freshness: 'fresh', observed_at: '2026-12-01T02:10:00.000Z', age_sec: 300, summary_line: null, blocker_code: null,
    metrics: { active_workers: null, needs_you_count: null, open_items_count: null },
    drilldown: { available: false, href: null, unavailable_reason: '読み取り投影のみ' }, ...extra,
  };
}
const agents = {
  contract_version: 'world-agents.v1', organization_id: 'org', viewer_scope: 'owner', source: 'orca_run_receipt_projection', is_canonical_judgment: false,
  snapshot_interval_sec: 300, stale_threshold_sec: 305, read_state: 'confirmed', checked_at: NOW.toISOString(),
  agents: [
    agent('bot', 'needs_you'), agent('ci', 'blocked'), agent('dev', 'working'), agent('rest', 'idle'), agent('late', 'working', { freshness: 'stale' }),
    agent('lost', 'unconfirmed', { freshness: 'unconfirmed' }), agent('zeims-pdm', 'working', { zone: 'business', home_project_code: 'zeims' }),
  ],
};

const mounted = [];
async function mount(extra = {}) {
  const doc = new FakeDocument();
  const create = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const node = create(tag);
    if (tag === 'canvas') node.getContext = (kind) => kind === '2d'
      ? new Proxy({ createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) }, { get: (object, key) => object[key] ?? (() => {}) })
      : {};
    return node;
  };
  runtime.doc = doc;
  const index = runtime.renderers.length;
  const root = doc.createElement('div');
  doc.body.append(root);
  const fetcher = async (path) => {
    if (path === '/api/extensions/world/businesses') return jsonResponse(200, { status: 'ok', source: { authority: 'local' }, ...businesses });
    if (path === '/api/value-proofs/home') return jsonResponse(200, { status: 'available', sections: {}, delegation_map: { judged: 0, rows: [] } });
    if (path === '/api/extensions/world/judgment-places') return jsonResponse(200, { status: 'available', places: [] });
    if (path === '/api/extensions/world/work-summary') return jsonResponse(200, { status: 'not_connected' });
    throw new Error(`unexpected read ${path}`);
  };
  const view = createWorldView({ root, document: doc, fetcher, selection: { read: () => ({}), write: () => {} }, presentation: 'canvas', ...extra });
  mounted.push(view);
  root.querySelector('.bb-world-stage').setRect({ left: 0, top: 0, width: 960, height: 640 });
  await waitFor(() => runtime.renderers.length > index && root.querySelector('.bb-world-canvas-city').children.length === 3);
  const frame = (time = 100) => { for (const callback of runtime.frames.splice(0)) callback(time); };
  frame();
  const scene = () => runtime.renderers[index].scene;
  const kinds = (kind) => {
    const found = [];
    scene().traverse((object) => { if (object.userData?.kind === kind) found.push(object); });
    return found;
  };
  return { root, frame, scene, kinds, labels: (className) => root.querySelectorAll(`.bb-world-label.${className}`) };
}

beforeEach(() => {
  runtime.renderers = [];
  runtime.frames = [];
  vi.stubGlobal('requestAnimationFrame', (callback) => { runtime.frames.push(callback); return runtime.frames.length; });
  vi.stubGlobal('matchMedia', () => ({ matches: runtime.reduced }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(() => {
  for (const view of mounted.splice(0)) view.dispose();
  vi.unstubAllGlobals();
  runtime.reduced = true;
});

describe('the agents in the world scene', () => {
  it('draws nothing of the agents without the projection, and the same plaza with or without them', async () => {
    const plain = await mount();
    expect(plain.kinds('agent')).toHaveLength(0);
    expect(plain.kinds('agentHq')).toHaveLength(0);
    const plaza = plain.labels('is-plaza').map((node) => node.textContent);
    const withAgents = await mount({ worldAgents: () => agents });
    expect(withAgents.labels('is-plaza').map((node) => node.textContent)).toEqual(plaza);
    // The test probe is kept off the map (two cities, not three).
    expect(withAgents.kinds('city').map((group) => group.userData.business.code).sort()).toEqual(['brainbase', 'zeims']);
  });

  it('stands every agent outside the plaza, the business agent at its city and the others at the headquarters', async () => {
    const app = await mount({ worldAgents: () => agents });
    const figures = app.kinds('agent');
    expect(figures).toHaveLength(7);
    for (const figure of figures) expect(Math.hypot(figure.position.x, figure.position.z)).toBeGreaterThan(9);
    const [hq] = app.kinds('agentHq');
    expect(Math.hypot(hq.position.x, hq.position.z)).toBeGreaterThan(30);
    const zeims = app.kinds('city').find((group) => group.userData.business.code === 'zeims');
    const pdm = figures.find((figure) => figure.userData.agent.slug === 'zeims-pdm');
    expect(Math.hypot(pdm.position.x - zeims.position.x, pdm.position.z - zeims.position.z)).toBeLessThan(12);
    expect(app.labels('is-agent-hq').map((node) => node.textContent)).toEqual(['共通本部（AI・Orca投影）・要決裁 1・停止 1']);
  });

  it('lights needs_you > blocked > working, leaves idle, stale and unconfirmed unlit, and rings the unconfirmed', async () => {
    const app = await mount({ worldAgents: () => agents });
    const by = Object.fromEntries(app.kinds('agent').map((figure) => [figure.userData.agent.slug, figure]));
    const light = (slug) => by[slug].userData.light?.emissiveIntensity ?? 0;
    expect(light('bot')).toBeGreaterThan(light('ci'));
    expect(light('ci')).toBeGreaterThan(light('dev'));
    expect(light('dev')).toBeGreaterThan(0);
    expect([light('rest'), light('late'), light('lost')]).toEqual([0, 0, 0]);
    const dashed = (slug) => by[slug].children.some((child) => child.isLine && child.material.isLineDashedMaterial);
    expect(dashed('lost')).toBe(true);
    expect(dashed('rest')).toBe(false);
    // The strong signs differ in shape: a square board and an octagon.
    const board = (slug) => by[slug].children.find((child) => child.isMesh && (child.geometry.type === 'BoxGeometry' || child.geometry.parameters?.radialSegments === 8));
    expect(board('bot').geometry.type).toBe('BoxGeometry');
    expect(board('ci').geometry.parameters.radialSegments).toBe(8);
    expect(board('dev')).toBeUndefined();
  });

  it('keeps needs_you still under reduced motion, and its slow breath never falls below blocked', async () => {
    const still = await mount({ worldAgents: () => agents });
    const level = (app, slug) => app.kinds('agent').find((figure) => figure.userData.agent.slug === slug).userData.light.emissiveIntensity;
    const before = level(still, 'bot');
    still.frame(1800);
    expect(level(still, 'bot')).toBe(before);
    runtime.reduced = false;
    const moving = await mount({ worldAgents: () => agents });
    const seen = [];
    for (const time of [0, 900, 1800, 2700]) {
      moving.frame(time);
      seen.push(level(moving, 'bot'));
    }
    expect(new Set(seen.map((value) => value.toFixed(3))).size).toBeGreaterThan(1);
    for (const value of seen) expect(value).toBeGreaterThan(level(moving, 'ci'));
    expect(level(moving, 'ci')).toBe(1.3);
  });

  it('renders the base scene while the optional agent read is pending', async () => {
    const result = await mount({ worldAgents: () => new Promise(() => {}) })
      .then((app) => `city count: ${app.kinds('city').length}`, () => 'renderer never created');
    expect(result).toBe('city count: 2');
  });

  it('adds the agents to the drawn world when their read answers later, and says a late failure as unconfirmed', async () => {
    let answerLater;
    const app = await mount({ worldAgents: () => new Promise((resolve) => { answerLater = resolve; }) });
    expect(app.kinds('city')).toHaveLength(2);
    expect(app.kinds('agent')).toHaveLength(0);
    expect(app.root.querySelector('.bb-world-pulse-agents')).toBeNull();
    answerLater(agents);
    await waitFor(() => app.kinds('agent').length === 7);
    expect(app.kinds('agentHq')).toHaveLength(1);
    expect(app.kinds('city')).toHaveLength(2);
    expect(app.labels('is-agent-hq').map((node) => node.textContent)).toEqual(['共通本部（AI・Orca投影）・要決裁 1・停止 1']);
    await waitFor(() => app.root.querySelector('.bb-world-pulse-agents'));
    expect(app.root.querySelector('.bb-world-pulse-agents').textContent).toContain('稼働中のAI（Orca投影）: 2 / 7');

    let failLater;
    const failed = await mount({ worldAgents: () => new Promise((_, reject) => { failLater = reject; }) });
    failLater(new Error('HTTP 504'));
    await waitFor(() => failed.root.querySelector('.bb-world-pulse-agents'));
    expect(failed.root.querySelector('.bb-world-pulse-agents').textContent).toContain('稼働未確認／0件とは確認できません');
    expect(String(failed.root.textContent)).toContain('AIの稼働：未確認（0件とは確認できません）');
    expect(failed.kinds('agent')).toHaveLength(0);
    expect(failed.kinds('city')).toHaveLength(2);
  });

  it('names the exceptions from afar and opens the card from a name', async () => {
    const app = await mount({ worldAgents: () => agents });
    const names = app.labels('is-agent');
    const bot = names.find((node) => node.textContent.startsWith('bot｜'));
    expect(bot.textContent).toBe('bot｜役割・要決裁');
    bot.click();
    const drawer = app.root.querySelector('.bb-world-canvas-rail-body');
    expect(drawer.textContent).toContain('要決裁（Orca投影・5分前確認）');
    expect(drawer.textContent).toContain('出典: Orca 実行状態投影（Brainbase 判断記録とは別系統）');
  });
});
