import { afterEach, describe, expect, it } from 'vitest';

import {
  createKnowledgeOutcomeController,
  createKnowledgeOverviewController,
  knowledgeItemHeading,
  knowledgeItemProjectLabel,
  normalizeKnowledgeCollection,
  normalizeKnowledgeRecordType,
  renderKnowledgeList,
} from '../../ui/outcome-knowledge.js';

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.hidden = false;
  }

  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      child.parentNode = this;
      this.children.push(child);
    }
  }

  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'value') this.value = String(value);
  }

  addEventListener(name, callback) { this.listeners.set(name, callback); }

  dispatch(name, event = {}) { this.listeners.get(name)?.({ preventDefault() {}, target: this, ...event }); }

  get firstChild() { return this.children[0] ?? null; }
  get lastChild() { return this.children[this.children.length - 1] ?? null; }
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

const byClass = (name) => (node) => String(node?.className ?? '').split(/\s+/).includes(name);
const byTag = (tag) => (node) => node?.tagName === tag.toUpperCase();

async function settle() {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

const previousDocument = globalThis.document;
afterEach(() => {
  if (previousDocument === undefined) delete globalThis.document;
  else globalThis.document = previousDocument;
});

const organizationList = {
  state: 'results',
  records: [
    { id: 'decision-1', type: 'decision', project_code: 'contoso', title: 'Fabrikamの提案方針', scope: 'project', lifecycle: { status: 'active' } },
    { id: 'doc-1', type: 'document', project_code: 'brainbase', title: null, summary: '\n  知識の画面は組織全体を既定にする\n詳細', scope: 'project', lifecycle: { status: 'active' } },
    { id: 'shared-1', type: 'decision', project_code: 'unson', title: null, summary: null, scope: 'organization', lifecycle: { status: 'active' } },
  ],
  searched_scope: ['contoso', 'brainbase', 'unson'],
  truncated: true,
};

describe('organization-wide knowledge list', () => {
  it('uses the record body for a missing title and never invents a heading', () => {
    expect(knowledgeItemHeading({ title: '  方針  ' })).toBe('方針');
    expect(knowledgeItemHeading({ title: '', summary: '\n\n  一行目\n二行目' })).toBe('一行目');
    expect(knowledgeItemHeading({ summary: null, content: 'あ'.repeat(90) })).toBe(`${'あ'.repeat(80)}…`);
    expect(knowledgeItemHeading({})).toBe('タイトル未確認');
  });

  it('labels each record with its project, and organization-wide records as such', () => {
    expect(knowledgeItemProjectLabel({ scope: 'organization', project_code: 'unson' })).toBe('組織共通');
    expect(knowledgeItemProjectLabel({ scope: 'project', project_code: 'contoso' }, (code) => (code === 'contoso' ? 'Contoso' : null))).toBe('Contoso');
    expect(knowledgeItemProjectLabel({ scope: 'project', project_code: 'zeims' })).toBe('zeims');
    expect(knowledgeItemProjectLabel({ scope: 'project' })).toBe('プロジェクト未確認');
  });

  it('shows the project of each row, the cap, and keeps the project list free of a scope chip', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderKnowledgeList(root, normalizeKnowledgeCollection(organizationList), { showProject: true, scopeText: () => '読んだ範囲: 3件' });
    const projects = findAll(root, byClass('knowledge-row-project')).map((node) => node.textContent);
    expect(projects).toEqual(['contoso', 'brainbase', '組織共通']);
    expect(findAll(root, byClass('knowledge-row-scope'))).toHaveLength(0);
    const titles = findAll(root, byClass('knowledge-row-title')).map((node) => node.textContent);
    expect(titles).toEqual(['Fabrikamの提案方針', '知識の画面は組織全体を既定にする', 'タイトル未確認']);
    const text = collectText(root);
    expect(text).toContain('3件（新しい順の上限まで）');
    expect(text).toContain('読んだ範囲: 3件');
  });

  it('keeps the single project list unchanged when no project option is passed', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderKnowledgeList(root, normalizeKnowledgeCollection({ ...organizationList, truncated: false }), {});
    expect(findAll(root, byClass('knowledge-row-project'))).toHaveLength(0);
    expect(findAll(root, byClass('knowledge-row-scope'))).toHaveLength(3);
    expect(collectText(root)).toContain('3件');
    expect(collectText(root)).not.toContain('上限');
  });

  it('reads the organization-wide list without choosing a project implicitly', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const calls = [];
    const opened = [];
    const controller = createKnowledgeOverviewController({
      root,
      projects: [{ code: 'contoso', name: 'Contoso' }, { code: 'brainbase', name: 'brainbase' }],
      api: async (path) => { calls.push(path); return organizationList; },
      onSelectProject: (code, context) => opened.push([code, context?.reason]),
    });
    await settle();
    expect(calls).toEqual(['/api/knowledge/items?scope=all&status=active']);
    expect(collectText(root)).not.toContain('プロジェクト: ');
    expect(findAll(root, byClass('knowledge-project-context'))).toHaveLength(0);
    const select = findAll(root, (node) => byTag('select')(node) && node.attributes.name === 'knowledge_project')[0];
    expect(select.value).toBe('');
    expect(findAll(select, byTag('option')).map((option) => option.textContent)).toEqual(['すべてのプロジェクト', 'Contoso（contoso）', 'brainbase']);
    expect(findAll(root, byClass('knowledge-row-project')).map((node) => node.textContent)).toEqual(['Contoso', 'brainbase', '組織共通']);
    expect(collectText(root)).toContain('読んだ範囲: 見られる3件のプロジェクトと組織共通');
    // Registration lives in the project workspace, not in the overview.
    expect(collectText(root)).not.toContain('登録案を作る');

    select.value = 'contoso';
    select.dispatch('change');
    expect(opened).toEqual([['contoso', 'filter']]);
    expect(controller.state.list.records).toHaveLength(3);
  });

  it('reads a selected record through its own project and offers to open that project', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const calls = [];
    const opened = [];
    const controller = createKnowledgeOverviewController({
      root,
      autoLoad: false,
      api: async (path) => { calls.push(path); return { item: { id: 'decision-1', type: 'decision', title: 'Fabrikamの提案方針', summary: '本文', scope: 'project', lifecycle: { status: 'active' } } }; },
      onSelectProject: (code, context) => opened.push([code, context?.item_id]),
    });
    controller.state.list = normalizeKnowledgeCollection(organizationList);
    await controller.selectItem(controller.state.list.records[0]);
    expect(calls).toEqual(['/api/projects/contoso/knowledge/items/decision-1']);
    expect(controller.state.detail.state).toBe('ready');
    expect(controller.state.selected.project_code).toBe('contoso');
    expect(collectText(root)).toContain('所属: contoso');
    const open = findAll(root, (node) => byTag('button')(node) && node.textContent === 'このプロジェクトで開く')[0];
    open.dispatch('click');
    expect(opened).toEqual([['contoso', 'decision-1']]);
  });

  it('separates an empty readable scope, a filtered miss, and a failed read', async () => {
    globalThis.document = new FakeDocument();
    let response = { state: 'empty', records: [], searched_scope: ['contoso'] };
    const root = new FakeElement('div');
    const controller = createKnowledgeOverviewController({ root, autoLoad: false, api: async () => { if (response instanceof Error) throw response; return response; } });
    await controller.loadItems();
    expect(collectText(root)).toContain('見られる範囲に、有効な知識・判断の記録はありません。');
    controller.state.filters = { q: '提案', scope: 'all', status: 'active' };
    await controller.loadItems();
    expect(collectText(root)).toContain('この条件に一致する知識・判断はありません。');
    response = Object.assign(new Error('upstream'), { status: 502, payload: { error: 'upstream_unavailable' } });
    await controller.loadItems();
    expect(controller.state.list.state).toBe('error_retryable');
    expect(collectText(root)).not.toContain('記録はありません');
  });

  it('keeps conditions already in the host path and adds the filters to them', async () => {
    globalThis.document = new FakeDocument();
    const calls = [];
    const controller = createKnowledgeOverviewController({
      root: new FakeElement('div'),
      itemsPath: '/api/knowledge/items?limit=100',
      api: async (path) => { calls.push(path); return organizationList; },
    });
    await settle();
    controller.state.filters = { q: '提案 方針', scope: 'organization', status: 'active' };
    await controller.loadItems();
    expect(calls).toEqual([
      '/api/knowledge/items?limit=100&scope=all&status=active',
      '/api/knowledge/items?limit=100&q=%E6%8F%90%E6%A1%88+%E6%96%B9%E9%87%9D&scope=organization&status=active',
    ]);
  });

  it('shows the Graph lifecycle statuses in Japanese in the list and the detail', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const records = [
      { id: 'decision-9', type: 'decision', project_code: 'contoso', title: '決定', scope: 'project', lifecycle: { status: 'decided' } },
      { id: 'unknown-1', type: 'document', project_code: 'contoso', title: '状態不明', scope: 'project', lifecycle: { status: 'unknown' } },
      { id: 'reference-1', type: 'document', project_code: 'contoso', title: '参照', scope: 'project', lifecycle: { status: 'active_reference' } },
    ];
    renderKnowledgeList(root, normalizeKnowledgeCollection({ state: 'results', records }), { showProject: true });
    expect(findAll(root, byClass('knowledge-row-state')).map((node) => node.textContent)).toEqual(['決定済み', '未確認', '参照用']);

    const detailRoot = new FakeElement('div');
    const controller = createKnowledgeOverviewController({
      root: detailRoot,
      autoLoad: false,
      api: async () => ({ item: { ...records[0], summary: '本文' } }),
    });
    controller.state.list = normalizeKnowledgeCollection({ state: 'results', records });
    await controller.selectItem(controller.state.list.records[0]);
    expect(collectText(detailRoot)).toContain('決定済み');
    expect(collectText(detailRoot)).not.toContain('decided');
  });

  it('lets the project workspace show an explicit, changeable project filter', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const changes = [];
    createKnowledgeOutcomeController({
      root,
      project: { code: 'contoso' },
      autoLoad: false,
      api: async () => ({}),
      projectFilter: { projects: [{ code: 'contoso' }, { code: 'brainbase' }], onChange: (code) => changes.push(code) },
    });
    expect(findAll(root, byClass('knowledge-project-context'))).toHaveLength(0);
    const select = findAll(root, (node) => byTag('select')(node) && node.attributes.name === 'knowledge_project')[0];
    expect(select.value).toBe('contoso');
    select.value = '';
    select.dispatch('change');
    expect(changes).toEqual([null]);
  });
  it('keeps the directory columns, project provenance and lifecycle on a selectable row', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div'); const selected = [];
    const record = normalizeKnowledgeCollection({ state: 'results', records: [{ id: 'sample-record', type: 'document', title: '手順', summary: '担当者を確認する', scope: 'organization', project_code: 'sample-project', updated_at: null, lifecycle: { status: 'retired' } }] }).records[0];
    renderKnowledgeList(root, { state: 'ready', records: [record], searched_scope: ['project'] }, { directory: true, showProject: true, onSelect: item => selected.push(item.id) });
    expect(collectText(root)).toContain('種類タイトルプロジェクト更新日');
    expect(collectText(root)).toContain('組織共通');
    expect(collectText(root)).toContain('失効');
    expect(collectText(root)).toContain('担当者を確認する');
    findAll(root, byClass('knowledge-list-row'))[0].dispatch('click');
    expect(selected).toEqual(['sample-record']);
    expect(findAll(root, byClass('knowledge-row-updated'))[0].textContent).toBe('未確認');
  });

  it('exposes directory column headers as a table without changing row button navigation', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const selected = [];
    const record = normalizeKnowledgeCollection({ state: 'results', records: [{ id: 'sample-record', type: 'document', title: '手順', scope: 'project', lifecycle: { status: 'active' } }] }).records[0];
    renderKnowledgeList(root, { state: 'ready', records: [record], searched_scope: ['project'] }, { directory: true, showProject: true, onSelect: item => selected.push(item.id) });
    const table = findAll(root, byClass('knowledge-list-rows'))[0];
    expect(table.attributes.role).toBe('table');
    expect(table.attributes['aria-label']).toBe('知識・判断の一覧');
    const headings = findAll(root, byClass('knowledge-directory-columns'))[0];
    expect(headings.attributes['aria-hidden']).toBeUndefined();
    expect(headings.attributes.role).toBe('row');
    const columns = findAll(headings, (node) => node.attributes.role === 'columnheader');
    expect(columns.map((node) => node.textContent)).toEqual(['種類', 'タイトル', 'プロジェクト', '更新日']);
    expect(columns.map((node) => node.attributes.scope)).toEqual(['col', 'col', 'col', 'col']);
    expect(columns.map((node) => node.attributes['data-column'])).toEqual(['type', 'title', 'project', 'updated']);
    const row = findAll(root, byClass('knowledge-list-row'))[0];
    expect(row.tagName).toBe('BUTTON');
    expect(row.attributes.type).toBe('button');
    expect(row.attributes.role).toBe('row');
    expect(row.attributes['aria-pressed']).toBe('false');
    expect(findAll(row, (node) => node.attributes.role === 'cell')).toHaveLength(4);
    row.dispatch('click');
    expect(selected).toEqual(['sample-record']);
  });

  it('normalizes directory record-type aliases for case, whitespace, unknown and empty values', () => {
    expect(normalizeKnowledgeRecordType('document')).toEqual({ canonical: 'knowledge', label: '知識' });
    expect(normalizeKnowledgeRecordType(' DOCUMENT ')).toEqual({ canonical: 'knowledge', label: '知識' });
    expect(normalizeKnowledgeRecordType('judgment')).toEqual({ canonical: 'decision', label: '判断' });
    expect(normalizeKnowledgeRecordType('Judgment')).toEqual({ canonical: 'decision', label: '判断' });
    expect(normalizeKnowledgeRecordType('Decision')).toEqual({ canonical: 'decision', label: '判断' });
    expect(normalizeKnowledgeRecordType('Custom-Type')).toEqual({ canonical: 'custom-type', label: 'Custom-Type' });
    expect(normalizeKnowledgeRecordType('')).toEqual({ canonical: 'unknown', label: '未確認' });
    expect(normalizeKnowledgeRecordType('   ')).toEqual({ canonical: 'unknown', label: '未確認' });
    expect(normalizeKnowledgeRecordType(null)).toEqual({ canonical: 'unknown', label: '未確認' });
    expect(normalizeKnowledgeRecordType(undefined)).toEqual({ canonical: 'unknown', label: '未確認' });

    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const records = [
      { id: 'doc', type: ' DOCUMENT ', title: '文書', scope: 'project', lifecycle: { status: 'active' } },
      { id: 'judgment', type: 'Judgment', title: '判断', scope: 'project', lifecycle: { status: 'active' } },
      { id: 'custom', type: 'Custom-Type', title: '独自', scope: 'project', lifecycle: { status: 'active' } },
      { id: 'empty', type: '   ', title: '空', scope: 'project', lifecycle: { status: 'active' } },
      { id: 'missing', type: null, title: 'なし', scope: 'project', lifecycle: { status: 'active' } },
    ];
    renderKnowledgeList(root, { state: 'ready', records }, { directory: true, showProject: true });
    const types = findAll(root, byClass('knowledge-row-type'));
    expect(types.map((node) => node.textContent)).toEqual(['知識', '判断', 'Custom-Type', '未確認', '未確認']);
    expect(types.map((node) => node.attributes['data-record-type'])).toEqual(['knowledge', 'decision', 'custom-type', 'unknown', 'unknown']);
  });

  it('ignores stale overview reads after a new search and after destruction', async () => {
    globalThis.document = new FakeDocument(); const pending = [];
    const controller = createKnowledgeOverviewController({ root: new FakeElement('div'), autoLoad: false, api: () => new Promise(resolve => pending.push(resolve)) });
    const first = controller.loadItems(); controller.state.filters.q = 'new';
    const second = controller.loadItems();
    const result = title => ({ state: 'results', records: [{ id: title, title, project_code: 'sample-project', lifecycle: { status: 'active' } }] });
    pending[1](result('new')); await second; pending[0](result('old')); await first;
    expect(controller.state.list.records[0].title).toBe('new');
    const third = controller.loadItems(); controller.destroy(); pending[2](result('destroyed')); await third;
    expect(controller.state.list.records[0].title).toBe('new');
  });

});

it('uses the full-width question mark for the knowledge page guide', () => {
  globalThis.document = new FakeDocument();
  const root = new FakeElement('div');
  createKnowledgeOverviewController({ root, autoLoad: false });
  const guide = findAll(root, byClass('is-page-guide'))[0];
  expect(guide).toBeDefined();
  expect(guide.children[0].textContent).toBe('？');
});
