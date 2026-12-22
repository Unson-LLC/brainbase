import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { workspacePageHeader, workspaceSelectionRow, workspaceTopbar } from '../../ui/workspace-kit.js';

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.className = '';
    this.textContent = '';
  }
  append(...children) { this.children.push(...children); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener() {}
}
const doc = { createElement: tag => new FakeElement(tag) };
const classes = node => node.className.split(/\s+/u);
const longTitle = 'プロジェクトの進捗確認'.repeat(1024) + '（末尾）';
const labels = [['empty', ''], ['standard', '今週の予定'], ['very long', longTitle]];

describe('workspace headings and selection labels', () => {
  it.each(labels)('preserves the complete %s title in both headings', (_, title) => {
    const page = workspacePageHeader(doc, { title });
    const head = page.children.find(node => classes(node).includes('bb-ws-page-head'));
    const copy = head.children.find(node => classes(node).includes('bb-ws-page-copy'));
    const bar = workspaceTopbar(doc, { title });
    for (const parent of [copy, bar]) {
      expect(parent.children.filter(node => node.tagName === 'H1')).toMatchObject([{ textContent: title }]);
    }
  });

  it.each(labels)('retains the %s selection label for display and accessible naming', (_, label) => {
    const { control } = workspaceSelectionRow(doc, { label });
    expect(control.attributes['aria-label']).toBe(label);
    expect(control.children.filter(node => classes(node).includes('bb-ws-selection-label')))
      .toMatchObject([{ tagName: 'SPAN', textContent: label }]);
  });

  it.each([undefined, false, true])('only opts into topbar wrapping with wrap=true (received %s)', wrap => {
    const bar = workspaceTopbar(doc, { title: longTitle, tabs: ['概要'], tools: ['追加'], wrap });
    expect(classes(bar)).toEqual(expect.arrayContaining(['bb-ws-topbar', 'has-tabs', 'has-tools']));
    expect(classes(bar).includes('bb-ws-topbar--wrap')).toBe(wrap === true);
    expect(bar.children[0].textContent).toBe(longTitle);
  });
});

describe('workspace breadcrumbs', () => {
  it('omits navigation for an empty path', () => {
    const page = workspacePageHeader(doc, { title: '概要', crumbs: [] });
    expect(page.children.some(node => node.tagName === 'NAV')).toBe(false);
  });

  it.each([1, 12])('keeps %i levels in order and hides only intervening separators', depth => {
    const crumbs = Array.from({ length: depth }, (_, i) => i === 5 ? longTitle : `階層 ${i + 1}`);
    const page = workspacePageHeader(doc, { title: '概要', crumbs });
    const nav = page.children.find(node => node.tagName === 'NAV');
    expect(classes(nav)).toContain('bb-ws-breadcrumb');
    expect(nav.attributes['aria-label']).toBe('パンくず');
    expect(nav.children).toHaveLength(2 * depth - 1);
    nav.children.forEach((node, index) => {
      const separator = index % 2 === 1;
      expect(classes(node).includes('bb-ws-breadcrumb-separator')).toBe(separator);
      expect(node.textContent).toBe(separator ? '/' : crumbs[index / 2]);
      expect(node.attributes['aria-hidden']).toBe(separator ? 'true' : undefined);
    });
  });
});

describe('workspace text overflow styles', () => {
  const css = readFileSync(new URL('../../ui/workspace-kit.css', import.meta.url), 'utf8');

  it('allows long page headings to break across lines', () => {
    expect(css).toMatch(/\.bb-ws-page-head h1\s*\{[^{}]*overflow-wrap:\s*break-word\b/u);
  });

  it('moves tools below tabs in the narrow wrapping topbar', () => {
    const narrow = css.match(/@media\s*\(max-width:\s*1200px\)\s*\{(?:[^{}]|\{[^{}]*\})*\}/gu);
    expect(narrow?.join('\n')).toMatch(/\.bb-ws-topbar--wrap\.has-tabs > \.bb-ws-topbar-tools\s*\{[^{}]*grid-row:\s*3\b/u);
  });

  it.each([
    ['topbar title', /^\.bb-ws-topbar h1\s*\{([^{}]*)\}/mu],
    ['selection label', /^\.bb-ws-selection-label\s*\{([^{}]*)\}/mu],
  ])('applies single-line ellipsis to the %s', (target, rule) => {
    const declarations = css.match(rule)?.[1];
    if (target === 'selection label') expect(declarations).toMatch(/\bmin-width:\s*0\b/u);
    expect(declarations).toMatch(/\bwhite-space:\s*nowrap\b/u);
    expect(declarations).toMatch(/(?:^|;)\s*overflow:\s*hidden\b/u);
    expect(declarations).toMatch(/\btext-overflow:\s*ellipsis\b/u);
  });
});
