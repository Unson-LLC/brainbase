/* placeLabels priority: an unselected sector label (owner null) must not take
 * the selected rank ahead of a city label when nothing is selected. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDocument, jsonResponse, waitFor } from './world-canvas-harness.mjs';
import { projectWorldFromGraph } from '../../src/world-extension.js';

vi.mock('../../workspace-kit.js', () => import('../../ui/workspace-kit.js'));
const runtime = vi.hoisted(() => ({ doc: null, renderers: [], controls: [], frames: [], observers: [] }));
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
    setPixelRatio(value) { this.pixelRatio = value; }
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
    constructor(camera, canvas) {
      this.camera = camera;
      this.canvas = canvas;
      this.target = new three.Vector3();
      this.enabled = true;
      this.dispose = vi.fn();
      runtime.controls.push(this);
    }
    update() { this.camera.lookAt(this.target); }
  }
  return { THREE: { ...three, WebGLRenderer: Renderer }, MapControls: Controls };
});
import { THREE } from '../../ui/world/world-vendor.js';
import { createWorldView, layoutWorld } from '../../ui/world/world-view.js';
import { cityMeasures } from '../../ui/world/world-placement.js';

const NOW = new Date('2026-10-09T00:00:00.000Z');
const businesses = projectWorldFromGraph({
  entities: ['alpha', 'beta'].map((code) => ({ id: code, type: 'project', name: code === 'alpha' ? 'Alpha' : 'Beta', metadata: { code } })),
  edges: [],
}, NOW).businesses;
const vocabulary = {
  kinds: [{ key: null, label: '分類なし', definition: null, form: 'office', color: '#69746d', configured: false, label_source: 'value' }],
  statuses: [],
};
const complete = { state: 'complete', items: [] };

function frame(time = 100) {
  const pending = runtime.frames.splice(0);
  for (const callback of pending) callback(time);
}

const mounted = [];
async function mount() {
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
  const root = doc.createElement('div');
  doc.body.append(root);
  const rail = doc.createElement('aside');
  doc.body.append(rail);
  const reads = [];
  const fetcher = async (path) => {
    reads.push(path);
    if (path === '/api/extensions/world/businesses') return jsonResponse(200, { status: 'ok', source: { authority: 'local_graph' }, vocabulary, businesses, unplaced: [], excluded: { inactive: 0 } });
    if (path === '/api/value-proofs/home') return jsonResponse(200, { status: 'available', sections: {}, delegation_map: { judged: 0, rows: [] } });
    if (path === '/api/extensions/world/judgment-places') return jsonResponse(200, { status: 'available', places: [] });
    if (path === '/api/extensions/world/work-summary') return jsonResponse(200, { status: 'ok', businesses: Object.fromEntries(businesses.map(({ code }) => [code, { state: 'complete', open: 0, needs_check: [] }])) });
    if (path === '/api/extensions/world/businesses/alpha/work') return jsonResponse(200, { status: 'not_connected' });
    throw new Error(`unexpected read ${path}`);
  };
  const view = createWorldView({ root, rail, document: doc, fetcher, selection: { read: () => ({}), write: () => {} }, presentation: 'canvas' });
  mounted.push(view);
  const stage = root.querySelector('.bb-world-stage');
  stage.setRect({ left: 0, top: 0, width: 960, height: 640 });
  await waitFor(() => runtime.renderers.length > 0 && root.querySelector('.bb-world-canvas-city').children.length === 3);
  return {
    root,
    reads,
    stage,
    get camera() { return runtime.renderers.at(-1).camera; },
    controls: runtime.controls.find((controls) => controls.canvas.classList.contains('bb-world-canvas')),
  };
}

/** Turns the orthographic camera so the sector and city labels project to the same point. */
function overlapCityAndSector(app) {
  const layout = layoutWorld(businesses);
  const city = layout.cities.find((entry) => entry.business.code === 'alpha');
  const sector = layout.sectors.find((entry) => entry.kind === null);
  const sectorPosition = new THREE.Vector3(Math.cos(sector.angle) * 21, 0.2, Math.sin(sector.angle) * 21);
  const cityTop = cityMeasures(city.business, { isFinished: () => false }).towerHeight + 1;
  const cityPosition = new THREE.Vector3(city.x, cityTop, city.z);
  const middle = sectorPosition.clone().add(cityPosition).multiplyScalar(0.5);
  const forward = cityPosition.clone().sub(sectorPosition).normalize();
  app.controls.target.copy(middle);
  app.camera.position.copy(middle).addScaledVector(forward, -150);
  app.camera.zoom = 1;
  app.camera.updateProjectionMatrix();
  app.controls.update();
}

beforeEach(() => {
  runtime.renderers = [];
  runtime.controls = [];
  runtime.frames = [];
  runtime.observers = [];
  vi.stubGlobal('requestAnimationFrame', (callback) => { runtime.frames.push(callback); return runtime.frames.length; });
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback) { this.callback = callback; runtime.observers.push(this); }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => {
  for (const view of mounted.splice(0)) view.dispose();
  vi.unstubAllGlobals();
});

describe('world placeLabels selection priority', () => {
  it('keeps the city label visible over an unselected kind label, and prioritizes the city once selected', async () => {
    const app = await mount();
    const labels = [...app.root.querySelectorAll('.bb-world-label')];
    const cityLabel = labels.find((node) => node.classList.contains('is-city') && node.textContent === 'Alpha');
    const sectorLabel = labels.find((node) => node.classList.contains('is-sector') && node.textContent === '分類なし');
    expect(cityLabel).toBeDefined();
    expect(sectorLabel).toBeDefined();
    cityLabel.setRect({ width: 160, height: 32 });
    sectorLabel.setRect({ width: 160, height: 32 });
    frame();
    overlapCityAndSector(app);
    frame();
    // selected === null: the sector (owner null) must not outrank the city label.
    expect(cityLabel.hidden).toBe(false);
    expect(cityLabel.classList.contains('is-selected')).toBe(false);
    expect(sectorLabel.hidden).toBe(true);

    cityLabel.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    overlapCityAndSector(app);
    frame(200);
    // selected !== null: the city label with the matching owner is prioritized.
    expect(cityLabel.hidden).toBe(false);
    expect(cityLabel.classList.contains('is-selected')).toBe(true);
    expect(sectorLabel.hidden).toBe(true);
  });
});
