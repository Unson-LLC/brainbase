import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  workspacePageHeader,
  workspaceSelectionRow,
  workspaceStepBand,
  workspaceTopbar,
} from '../../ui/workspace-kit.js';

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.textContent = '';
    this.hidden = false;
  }
  append(...children) {
    for (const child of children) {
      if (child !== null && child !== undefined) this.children.push(child);
    }
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
  removeEventListener(name, callback) {
    if (this.listeners.get(name) === callback) this.listeners.delete(name);
  }
  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    }
  }
  replaceChildren(...children) {
    this.children = [...children];
  }
}

class FakeDocument {
  createElement(tagName) { return new FakeElement(tagName); }
}

const doc = new FakeDocument();

const textOf = (node) => `${node?.textContent ?? ''}${(node?.children ?? []).map(textOf).join('')}`;

const findAll = (node, predicate, found = []) => {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) findAll(child, predicate, found);
  return found;
};

const byClass = (node, className) => findAll(node, (item) => String(item.className).split(/\s+/u).includes(className));
const byTag = (node, tagName) => findAll(node, (item) => item.tagName === tagName);

const css = readFileSync(new URL('../../ui/workspace-kit.css', import.meta.url), 'utf8');
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const rule = (selector) => {
  const match = css.match(new RegExp(`(?:^|\\n)${escapeRegExp(selector)}\\s*\\{`, 'u'));
  assert.notEqual(match, null, `missing CSS rule: ${selector}`);
  const start = match.index + match[0].indexOf(selector);
  return css.slice(start, css.indexOf('}', start));
};

describe('workspace-kit title and breadcrumb boundaries', () => {
  it('renders an empty title without inventing a breadcrumb or copy', () => {
    const page = workspacePageHeader(doc, {});
    assert.equal(page.className, 'bb-ws-page');
    assert.equal(byClass(page, 'bb-ws-breadcrumb').length, 0);
    const headings = byTag(page, 'H1');
    assert.equal(headings.length, 1);
    assert.equal(headings[0].textContent, '');
    assert.equal(byClass(page, 'bb-ws-lead').length, 0);
    assert.equal(byClass(page, 'bb-ws-help').length, 0);
    assert.equal(byClass(page, 'bb-ws-page-side').length, 0);

    const topbar = workspaceTopbar(doc, {});
    assert.equal(topbar.className, 'bb-ws-topbar');
    assert.equal(byTag(topbar, 'H1')[0].textContent, '');
  });

  it('keeps standard title, breadcrumb separators and attributes unchanged', () => {
    const page = workspacePageHeader(doc, {
      crumbs: ['あなたのBrainbase', 'プロジェクトと関係者'],
      title: 'プロジェクトと関係者',
      lead: '誰がどう関わるか',
      source: '手元のGraph',
    });
    assert.equal(page.className, 'bb-ws-page');
    const nav = byClass(page, 'bb-ws-breadcrumb')[0];
    assert.equal(nav.tagName, 'NAV');
    assert.equal(nav.attributes['aria-label'], 'パンくず');
    assert.equal(nav.children.length, 3);
    assert.equal(nav.children[0].tagName, 'SPAN');
    assert.equal(nav.children[0].textContent, 'あなたのBrainbase');
    assert.equal(nav.children[1].className, 'bb-ws-breadcrumb-separator');
    assert.equal(nav.children[1].textContent, '/');
    assert.equal(nav.children[1].attributes['aria-hidden'], 'true');
    assert.equal(nav.children[2].textContent, 'プロジェクトと関係者');
    assert.equal(textOf(nav), 'あなたのBrainbase/プロジェクトと関係者');
    assert.equal(byTag(page, 'H1')[0].textContent, 'プロジェクトと関係者');
    assert.equal(byClass(page, 'bb-ws-page-copy').length, 1);
    assert.equal(byClass(page, 'bb-ws-lead')[0].textContent, '誰がどう関わるか');
    assert.equal(byClass(page, 'bb-ws-source')[0].textContent, '手元のGraph');
  });

  it('preserves a super-long title in one heading and exposes word wrapping CSS', () => {
    const title = `${'長文タイトル'.repeat(400)}-${'x'.repeat(1200)}`;
    const page = workspacePageHeader(doc, { title });
    const headings = byTag(page, 'H1');
    assert.equal(headings.length, 1);
    assert.equal(headings[0].textContent, title);
    assert.equal(headings[0].className, '');
    assert.equal(byClass(page, 'bb-ws-page-copy').length, 1);

    const head = rule('.bb-ws-page-head');
    assert.match(head, /flex-wrap:\s*wrap/);
    assert.match(head, /min-width:\s*0/);
    const copy = rule('.bb-ws-page-copy');
    assert.match(copy, /min-width:\s*min-content/);
    assert.match(copy, /max-width:\s*100%/);
    const heading = rule('.bb-ws-page-head h1');
    assert.match(heading, /word-break:\s*keep-all/);
    assert.match(heading, /overflow-wrap:\s*break-word/);
    assert.doesNotMatch(heading, /text-overflow:\s*ellipsis/);
  });

  it('keeps every level of a multi-level breadcrumb in order without dropping long labels', () => {
    const crumbs = [
      'ホーム',
      '組織',
      'プロジェクト',
      `長い区分名-${'あ'.repeat(200)}`,
      'サブディレクトリ',
      '知識',
      '判断',
      '詳細',
    ];
    const page = workspacePageHeader(doc, { crumbs, title: '詳細' });
    const nav = byClass(page, 'bb-ws-breadcrumb')[0];
    assert.equal(nav.tagName, 'NAV');
    assert.equal(nav.attributes['aria-label'], 'パンくず');
    const separators = byClass(nav, 'bb-ws-breadcrumb-separator');
    assert.equal(separators.length, crumbs.length - 1);
    assert.ok(separators.every((node) => node.textContent === '/'));
    assert.ok(separators.every((node) => node.attributes['aria-hidden'] === 'true'));
    const labels = nav.children.filter((node) => !String(node.className).split(/\s+/u).includes('bb-ws-breadcrumb-separator'));
    assert.deepEqual(labels.map((node) => node.textContent), crumbs);
    assert.equal(textOf(nav), crumbs.join('/'));

    const wrap = rule('.bb-ws-page');
    assert.match(wrap, /min-width:\s*0/);
    const breadcrumb = rule('.bb-ws-breadcrumb');
    assert.match(breadcrumb, /color:\s*var\(--bb-color-muted\)/);
    assert.match(breadcrumb, /font-size:\s*11px/);
  });

  it('exposes topbar wrap opt-in and long-title ellipsis contract at both boundaries', () => {
    const standard = workspaceTopbar(doc, { title: '一覧' });
    assert.equal(standard.className, 'bb-ws-topbar');
    const wrapped = workspaceTopbar(doc, { title: '一覧', wrap: true });
    assert.equal(wrapped.className, 'bb-ws-topbar bb-ws-topbar--wrap');
    assert.equal(byTag(wrapped, 'H1')[0].textContent, '一覧');

    const longTitle = 'とても長い一覧タイトル'.repeat(300);
    const longWrapped = workspaceTopbar(doc, { title: longTitle, wrap: true });
    assert.equal(byTag(longWrapped, 'H1')[0].textContent, longTitle);
    assert.equal(longWrapped.className, 'bb-ws-topbar bb-ws-topbar--wrap');

    const topbarTitle = rule('.bb-ws-topbar h1');
    assert.match(topbarTitle, /white-space:\s*nowrap/);
    assert.match(topbarTitle, /overflow:\s*hidden/);
    assert.match(topbarTitle, /text-overflow:\s*ellipsis/);
    assert.match(css, /\.bb-ws-topbar\.bb-ws-topbar--wrap\s*\{/);
  });
});

describe('workspace-kit ellipsis display classes at boundaries', () => {
  it('keeps empty, standard and long selection labels in the ellipsis class with the full aria label', () => {
    const cases = ['', '短い名前', '省略対象の非常に長い名前'.repeat(80)];
    for (const label of cases) {
      const row = workspaceSelectionRow(doc, { label });
      const control = byClass(row.root, 'bb-ws-selection-control')[0];
      assert.equal(control, row.control);
      assert.equal(control.attributes['aria-label'], label);
      const labelNode = byClass(row.root, 'bb-ws-selection-label')[0];
      assert.equal(labelNode.className, 'bb-ws-selection-label');
      assert.equal(labelNode.textContent, label);
    }

    const selectionLabel = rule('.bb-ws-selection-label');
    assert.match(selectionLabel, /min-width:\s*0/);
    assert.match(selectionLabel, /overflow:\s*hidden/);
    assert.match(selectionLabel, /text-overflow:\s*ellipsis/);
    assert.match(selectionLabel, /white-space:\s*nowrap/);
  });

  it('keeps long step status text intact and exposes ellipsis CSS rules for shared labels', () => {
    const status = '確認待ちの補足'.repeat(120);
    const band = workspaceStepBand(doc, {
      label: '手順',
      steps: [{ id: 'one', label: '', status }],
      value: 'one',
    });
    const smalls = byTag(band, 'SMALL');
    assert.equal(smalls.length, 1);
    assert.equal(smalls[0].textContent, status);
    const bold = byTag(band, 'B')[0];
    assert.equal(bold.textContent, '');

    for (const selector of ['.bb-ws-step small', '.bb-ws-combobox-value', '.bb-ws-combobox-option-label', '.bb-project-work-title']) {
      const block = rule(selector);
      assert.match(block, /overflow:\s*hidden/, selector);
      assert.match(block, /text-overflow:\s*ellipsis/, selector);
      assert.match(block, /white-space:\s*nowrap/, selector);
    }
  });
});
