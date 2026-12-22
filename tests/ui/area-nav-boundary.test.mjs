import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAreaNav } from '../../ui/area-nav.js';

const document = {
  createElement() {
    return {
      children: [],
      attributes: {},
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(name, value) { this.attributes[name] = String(value); },
      removeAttribute(name) { delete this.attributes[name]; },
      addEventListener() {},
    };
  },
};

function renderedLinks(root, idAttribute) {
  return root.children.flatMap((child) => {
    const id = child.attributes[idAttribute];
    return id === undefined
      ? renderedLinks(child, idAttribute)
      : [[id, child.attributes['aria-current'] ?? null]];
  });
}

describe('area navigation current location', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 1) });
  });
  afterEach(() => { vi.useRealTimers(); });

  it('follows the current section link across a reorder and clears its marker when only that link disappears', () => {
    const nav = createAreaNav({
      document,
      sections: [{ id: 'starred', label: 'Starred' }],
      areas: [],
      screens: [],
    });
    const a = { id: 'a', label: 'A', href: '#a' };
    const b = { id: 'b', label: 'B', href: '#b', current: true };
    const c = { id: 'c', label: 'C', href: '#c' };
    const links = () => renderedLinks(nav.nav, 'data-link');

    nav.setLinks('starred', [a, b, c]);
    expect(links()).toEqual([['a', null], ['b', 'page'], ['c', null]]);
    nav.setLinks('starred', [b, c, a]);
    expect(links()).toEqual([['b', 'page'], ['c', null], ['a', null]]);
    nav.setLinks('starred', [c, a]);
    expect(links()).toEqual([['c', null], ['a', null]]);
  });

  it('changes the area target without marking a replacement tab until the caller shows it', () => {
    const nav = createAreaNav({
      document,
      areas: [{ id: 'work', label: 'Work', defaultScreen: 'tasks', screenIds: ['notes', 'calendar', 'tasks'] }],
      screens: ['notes', 'calendar', 'tasks'].map((id) => ({ id, label: id })),
      memory: new Map(),
    });
    const tabs = () => renderedLinks(nav.tabs, 'data-screen-tab');
    nav.show('calendar');
    expect(nav.nav.children[0].attributes.href).toBe('#calendar');
    expect(tabs()).toEqual([['notes', null], ['calendar', 'page'], ['tasks', null]]);

    nav.setHidden('calendar', true);
    expect(nav.state).toEqual({ activeAreaId: 'work', activeScreenId: 'calendar' });
    expect(nav.nav.children[0].attributes).toMatchObject({ href: '#tasks', 'aria-current': 'page' });
    expect(nav.tabs.hidden).toBe(false);
    expect(tabs()).toEqual([['notes', null], ['tasks', null]]);

    nav.show('tasks');
    expect(tabs()).toEqual([['notes', null], ['tasks', 'page']]);
  });
});
