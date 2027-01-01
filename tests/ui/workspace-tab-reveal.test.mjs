import { describe, expect, it } from 'vitest';
import { workspaceTabStrip } from '../../ui/workspace-kit.js';

// A 390px strip of the meeting tabs: おすすめ, 自分が出た会議, 確認待ち, すべて. The strip scrolls
// sideways; the tab boxes move left as scrollLeft grows, like a laid-out browser strip.
const WIDTHS = [110, 160, 120, 100];
function fakeStrip(doc, { width = 390, selected = 0, left = 0 } = {}) {
  const root = {
    ownerDocument: doc, children: [], attributes: {}, className: '', isConnected: true,
    style: { setProperty() {}, removeProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    clientWidth: width, clientLeft: 0, scrollLeft: 0, writes: [], offsetWidth: width,
    setAttribute(name, value) { this.attributes[name] = String(value); }, getAttribute(name) { return this.attributes[name] ?? null; },
    addEventListener() {}, removeEventListener() {}, contains: node => root.children.includes(node),
    getBoundingClientRect: () => ({ left, width }),
    get scrollWidth() { return WIDTHS.reduce((sum, value) => sum + value, 0); },
  };
  let scroll = 0;
  Object.defineProperty(root, 'scrollLeft', { get: () => scroll, set(value) { scroll = value; root.writes.push(value); } });
  let x = 0;
  root.children = WIDTHS.map((tabWidth, index) => {
    const start = x; x += tabWidth;
    const tab = {
      tagName: 'BUTTON', hidden: false, disabled: false, offsetWidth: tabWidth, offsetLeft: start, attributes: { role: 'tab' }, scrolled: 0,
      getAttribute(name) { return this.attributes[name] ?? null; }, setAttribute(name, value) { this.attributes[name] = String(value); },
      hasAttribute(name) { return name in this.attributes; },
      getBoundingClientRect: () => ({ left: left + start - scroll, width: tabWidth }),
      scrollIntoView() { this.scrolled += 1; },
    };
    return tab;
  });
  root.select = index => root.children.forEach((tab, i) => tab.setAttribute('aria-selected', String(i === index)));
  root.select(selected);
  return root;
}
const flush = () => new Promise(resolve => { setTimeout(resolve, 0); });
// The first update runs scheduled, as the strip does on a page; later ones are the host's update().
async function mount(options) {
  const root = fakeStrip({ activeElement: null, body: {} }, options);
  const strip = workspaceTabStrip(root, { appearance: 'header' });
  await flush();
  return { root, strip, choose(index) { root.select(index); strip.update(); } };
}
const visible = (root, index) => {
  const tab = root.children[index].getBoundingClientRect();
  const box = root.getBoundingClientRect();
  return tab.left >= box.left && tab.left + tab.width <= box.left + box.width;
};

describe('workspaceTabStrip sideways reveal of the selected tab', () => {
  it('shows the whole selected last tab of a 390px strip on the first selection', async () => {
    const root = fakeStrip({}, { selected: 3, left: 16 });
    expect(visible(root, 3)).toBe(false);
    const { root: mounted } = await mount({ selected: 3, left: 16 });
    expect(visible(mounted, 3)).toBe(true);
    expect(mounted.scrollLeft).toBe(100); // 490px of tabs in 390px: the end of the strip
  });

  it('does not scroll when the selected tab is already in view', async () => {
    const { root } = await mount({ selected: 0 });
    expect(root.writes).toEqual([]);
  });

  it('keeps the position the viewer scrolled to while the same tab is redrawn, and moves again on a new selection', async () => {
    const { root, strip, choose } = await mount({ selected: 3 });
    root.scrollLeft = 0; // the viewer swipes back to the start
    strip.update(); strip.update();
    expect(root.scrollLeft).toBe(0);
    choose(1);
    expect(root.scrollLeft).toBe(0);
    expect(visible(root, 1)).toBe(true);
    choose(3);
    expect(visible(root, 3)).toBe(true);
  });

  it('brings a tab cut off on the left back into view', async () => {
    const { root, choose } = await mount({ selected: 3 });
    expect(visible(root, 0)).toBe(false);
    choose(0);
    expect(root.scrollLeft).toBe(0);
    expect(visible(root, 0)).toBe(true);
  });

  it('waits for layout before counting the first selection as done', async () => {
    const root = fakeStrip({ activeElement: null, body: {} }, { selected: 3 });
    root.clientWidth = 0;
    const strip = workspaceTabStrip(root, { appearance: 'header' });
    await flush();
    expect(root.writes).toEqual([]);
    root.clientWidth = 390; strip.update();
    expect(visible(root, 3)).toBe(true);
  });

  it('leaves a strip that fits alone and never scrolls the page or a tab into view', async () => {
    const { root, choose } = await mount({ width: 600 });
    choose(3); choose(1);
    expect(root.writes).toEqual([]);
    const narrow = await mount({ selected: 3 });
    narrow.choose(0); narrow.choose(2);
    expect(narrow.root.children.every(tab => tab.scrolled === 0)).toBe(true);
  });
});
