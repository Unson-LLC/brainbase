import { describe, expect, it } from 'vitest';
import { createWorldModelView, renderWorldModelView } from '../../ui/world-model-view.js';

// The guidance shown when no section of the World Model can be served stays a single notice:
// drawing the same state again never stacks a second copy, and a later readable state leaves
// none of it behind. Only the public render/controller contract and an in-memory document are used.

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.textContent = '';
    this.value = '';
  }

  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      child.parentNode = this;
      this.children.push(child);
    }
  }

  replaceChildren(...children) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.append(...children);
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'value') this.value = String(value);
  }

  addEventListener(name, callback) { this.listeners.set(name, callback); }
}

class FakeDocument {
  createElement(tagName) { return new FakeElement(tagName); }
}

function collectText(node) {
  if (!node) return '';
  return `${node.textContent ?? ''}${(node.children ?? []).map(collectText).join('')}`;
}

function findAll(node, predicate) {
  const found = [];
  if (predicate(node)) found.push(node);
  for (const child of node?.children ?? []) found.push(...findAll(child, predicate));
  return found;
}

function byClass(node, className) {
  return findAll(node, (element) => String(element?.className ?? '').split(' ').includes(className));
}

function countOf(haystack, needle) {
  return haystack.split(needle).length - 1;
}

const SECTIONS = ['variables', 'models', 'observations', 'adoptions'];
const REASON = 'example_source_not_connected';
const GUIDE = { title: '未接続', guidance: 'この画面はまだどの記録元にもつながっていません。' };

const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const unavailableBody = { status: 'unavailable', reason: REASON };
const readableBodies = {
  variables: { state: 'ready', absence_confirmed: true, unreadable: { count: 0, codes: [] }, records: [] },
  models: { state: 'ready', absence_confirmed: true, unreadable: { count: 0, codes: [] }, records: [] },
  observations: { state: 'ready', absence_confirmed: true, unreadable: { count: 0, codes: [] }, observations: [] },
  adoptions: { adoptions: [], absence_confirmed: true },
};

const allUnavailableState = () => Object.fromEntries(SECTIONS.map((section) => [section, { state: 'unavailable', items: null, reason: REASON }]));

/** A host whose answers can be switched between "nothing connected" and "connected, nothing recorded". */
function switchableHost() {
  let mode = 'unavailable';
  const fetcher = async (path) => {
    const section = path.split('/').at(-1);
    if (!SECTIONS.includes(section)) return jsonResponse(404, { error: { code: 'not_found' } });
    return jsonResponse(200, mode === 'unavailable' ? unavailableBody : readableBodies[section]);
  };
  return { fetcher, set(next) { mode = next; } };
}

function mountView(host) {
  const root = new FakeElement('div');
  const view = createWorldModelView({
    root,
    rail: new FakeElement('aside'),
    document: new FakeDocument(),
    fetcher: host.fetcher,
    autoLoad: false,
    unavailableNotice: GUIDE,
    loadResourceContract: async () => null,
  });
  return { root, view };
}

/** What the viewer sees of the guidance: the notices that carry it, and how often its words appear. */
function guideOf(root) {
  const text = collectText(root);
  return {
    notices: byClass(root, 'bb-ws-notice').filter((notice) => collectText(notice).includes(GUIDE.guidance)),
    guidanceCount: countOf(text, GUIDE.guidance),
    detailsCount: byClass(root, 'bb-wm-unavailable-details').length,
    surfaces: byClass(root, 'bb-wm').length,
  };
}

describe('World Model guidance stays single across redraws', () => {
  it('drawing the same unavailable state twice yields the same single guidance notice', () => {
    const doc = new FakeDocument();
    const root = new FakeElement('div');
    const state = allUnavailableState();

    renderWorldModelView(root, state, {}, { document: doc, unavailableNotice: GUIDE });
    const first = { text: collectText(root), ...guideOf(root) };
    renderWorldModelView(root, state, {}, { document: doc, unavailableNotice: GUIDE });
    const second = { text: collectText(root), ...guideOf(root) };

    expect(first.notices).toHaveLength(1);
    expect(first.guidanceCount).toBe(1);
    expect(first.detailsCount).toBe(1);
    expect(first.surfaces).toBe(1);
    expect(second.notices).toHaveLength(1);
    expect(second.guidanceCount).toBe(1);
    expect(second.detailsCount).toBe(1);
    expect(second.surfaces).toBe(1);
    expect(root.children).toHaveLength(1);
    // Same state, same screen: the redraw is not a different or extended copy.
    expect(second.text).toBe(first.text);
    expect(countOf(second.text, '0件とは確認できません')).toBe(1);
  });

  it('keeps one guidance notice through repeated render() and a full reload of the same state', async () => {
    const host = switchableHost();
    const { root, view } = mountView(host);
    await view.load();
    const initial = collectText(root);
    expect(guideOf(root).notices).toHaveLength(1);

    view.render();
    view.render();
    expect(guideOf(root)).toMatchObject({ guidanceCount: 1, detailsCount: 1, surfaces: 1 });
    expect(collectText(root)).toBe(initial);

    await view.load();
    expect(guideOf(root).notices).toHaveLength(1);
    expect(guideOf(root)).toMatchObject({ guidanceCount: 1, detailsCount: 1, surfaces: 1 });
    expect(collectText(root)).toBe(initial);
  });

  it('leaves no stale guidance once the sections become readable, and shows exactly one again when they are not', async () => {
    const host = switchableHost();
    const { root, view } = mountView(host);
    await view.load();
    expect(guideOf(root).notices).toHaveLength(1);

    host.set('readable');
    await view.load();
    const readable = guideOf(root);
    expect(readable.notices).toHaveLength(0);
    expect(readable.guidanceCount).toBe(0);
    expect(readable.detailsCount).toBe(0);
    expect(readable.surfaces).toBe(1);
    expect(collectText(root)).not.toContain('理由と対象欄を確認');
    for (const label of ['変数とモデル', '観測', 'モデルの採用']) {
      expect(findAll(root, (node) => node.tagName === 'SECTION' && node.attributes['aria-label'] === label)).toHaveLength(1);
    }

    host.set('unavailable');
    await view.load();
    expect(guideOf(root).notices).toHaveLength(1);
    expect(guideOf(root)).toMatchObject({ guidanceCount: 1, detailsCount: 1, surfaces: 1 });
  });

  it('drops the guidance as soon as one section differs, without leaving the old copy beside the blocks', () => {
    const doc = new FakeDocument();
    const root = new FakeElement('div');
    renderWorldModelView(root, allUnavailableState(), {}, { document: doc, unavailableNotice: GUIDE });
    expect(guideOf(root).notices).toHaveLength(1);

    const mixed = { ...allUnavailableState(), adoptions: { state: 'empty', items: [] } };
    renderWorldModelView(root, mixed, {}, { document: doc, unavailableNotice: GUIDE });
    expect(guideOf(root)).toMatchObject({ guidanceCount: 0, detailsCount: 0, surfaces: 1 });
    expect(guideOf(root).notices).toHaveLength(0);
    expect(root.children).toHaveLength(1);

    renderWorldModelView(root, allUnavailableState(), {}, { document: doc, unavailableNotice: GUIDE });
    expect(guideOf(root)).toMatchObject({ guidanceCount: 1, detailsCount: 1, surfaces: 1 });
  });
});
