import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';

import {
  buildKnowledgeItemsPath,
  callKnowledgeApi,
  createKnowledgeOutcomeController,
  fromLocalDateTimeValue,
  normalizeKnowledgeCollection,
  normalizeKnowledgeItem,
  renderCandidateReview,
  renderCommitState,
  renderDraftCapture,
  renderIsolatedPreview,
  renderKnowledgeDetail,
  renderKnowledgeDestination,
  renderKnowledgeList,
  renderLifecycle,
  toLocalDateTimeValue,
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
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
  }

  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      child.parentNode = this;
      this.children.push(child);
    }
  }

  appendChild(child) {
    this.append(child);
    return child;
  }

  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'value') this.value = String(value);
    if (name === 'checked') this.checked = true;
    if (name === 'disabled') this.disabled = true;
  }

  addEventListener(name, callback) {
    this.listeners.set(name, callback);
  }

  dispatch(name, event = {}) {
    this.listeners.get(name)?.({ preventDefault() {}, target: this, ...event });
  }

  reportValidity() { return true; }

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

function findAll(node, tagName) {
  const found = [];
  if (node?.tagName === String(tagName).toUpperCase()) found.push(node);
  for (const child of node?.children ?? []) found.push(...findAll(child, tagName));
  return found;
}

function destinationRegistration(overrides = {}) {
  return {
    organization_id: 'org-1',
    tenant_id: 'org-1',
    project_code: 'proj-1',
    source_class: 'owning_repo',
    content_type: 'team_document',
    repository_owner: 'Unson-LLC',
    repository_name: 'brainbase',
    branch: 'release',
    path_scope: 'knowledge',
    registration_status: 'active',
    revision: 8,
    ...overrides,
  };
}

const previousDocument = globalThis.document;
afterEach(() => {
  if (previousDocument === undefined) delete globalThis.document;
  else globalThis.document = previousDocument;
});

describe('outcome knowledge UI contract', () => {
  it('builds project-scoped discovery paths without leaking actor or tenant fields', () => {
    const path = buildKnowledgeItemsPath({ code: 'proj/一' }, { q: '期限', scope: 'all', status: 'active', limit: 20 });
    expect(path).toMatch(/^\/api\/projects\/proj%2F%E4%B8%80\/knowledge\/items\?/);
    expect(path).toContain('q=%E6%9C%9F%E9%99%90');
    expect(path).toContain('scope=all');
    expect(path).toContain('status=active');
    expect(path).toContain('limit=20');
    expect(path).not.toMatch(/actor|tenant|role/);
  });

  it('preserves canonical identifiers, versions, source state and applicability', () => {
    const item = normalizeKnowledgeItem({
      id: 'knowledge-7', type: 'decision', title: '判断', summary: '要旨', canonical_content: '正本の全文', scope: 'organization', owner: { id: 'person-4' },
      source: { pointer: 'https://example.test/source', kind: 'meeting', content_state: 'pointer_only' },
      applicability: { state: 'conditional', conditions: '初回提案時のみ' }, lifecycle: { status: 'active', effective_at: '2026-01-01' },
      version: 3, updated_at: '2026-09-17T02:00:00Z', relations: [{ id: 'knowledge-8' }],
    });
    expect(item).toMatchObject({ id: 'knowledge-7', type: 'decision', scope: 'organization', version: 3, updated_at: '2026-09-17T02:00:00Z' });
    expect(item.content).toBe('正本の全文');
    expect(item.owner).toEqual({ id: 'person-4' });
    expect(item.source).toMatchObject({ state: 'pointer_only', pointer: 'https://example.test/source' });
    expect(item.applicability).toMatchObject({ state: 'conditional', conditions: '初回提案時のみ' });
    expect(normalizeKnowledgeItem({ id: 'string-version', version: 'rev-2026-09-17' }).version).toBe('rev-2026-09-17');
  });

  it('preserves unchanged instants, emits ISO for edits and uses null only for explicit deletion', () => {
    const winter = '2026-01-15T09:30:00+09:00';
    const dstAmbiguous = '2026-11-01T01:30:00-04:00';
    expect(fromLocalDateTimeValue(toLocalDateTimeValue(winter), winter)).toBe(winter);
    expect(fromLocalDateTimeValue(toLocalDateTimeValue(dstAmbiguous), dstAmbiguous)).toBe(dstAmbiguous);
    expect(fromLocalDateTimeValue('2026-09-18T09:45', winter)).toMatch(/^2026-09-18T\d{2}:45:00\.000Z$/);
    expect(fromLocalDateTimeValue('', winter)).toBeNull();
  });

  it('renders revision with canonical content and constrained scope/people choices', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const changes = [];
    renderLifecycle(root, normalizeKnowledgeItem({ id: 'k-1', version: 'v1', title: '判断', summary: '短い要旨', content: '保持すべき正本の全文', scope: 'project', owner_person_id: 'person-1', lifecycle: { effective_at: '2026-09-18T00:00:00Z' } }), {
      ownerCandidates: [{ id: 'person-1', name: '佐藤 圭吾' }, { id: 'person-2', name: '山田 花子' }],
      onRevision: (change) => changes.push(change),
    });
    const textarea = findAll(root, 'textarea').find((node) => node.attributes.name === 'content');
    expect(textarea.value).toBe('保持すべき正本の全文');
    expect(collectText(root)).toContain('このプロジェクト');
    expect(collectText(root)).toContain('組織共通');
    expect(collectText(root)).toContain('佐藤 圭吾');
    expect(collectText(root)).not.toContain('責任者ID');
    findAll(root, 'form')[0].dispatch('submit');
    expect(changes[0].content).toBe('保持すべき正本の全文');
    expect(changes[0].effective_at).toBe('2026-09-18T00:00:00Z');
    expect(changes[0]).not.toHaveProperty('summary');
  });

  it('does not invent a scope or owner when the canonical values are unknown', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderLifecycle(root, normalizeKnowledgeItem({ id: 'k-unknown', version: 'v1', title: '判断', content: '本文', scope: 'legacy-scope' }), {
      ownerCandidates: [{ id: 'person-1', name: '佐藤 圭吾' }], onRevision() {},
    });
    const scope = findAll(root, 'select').find((node) => node.attributes.name === 'scope');
    const owner = findAll(root, 'select').find((node) => node.attributes.name === 'owner_person_id');
    expect(scope.value).toBe('');
    expect(owner.value).toBe('');
    expect(collectText(scope)).toContain('現在値: legacy-scope');
  });

  it('keeps an explicit empty result distinct from an unknown result', () => {
    expect(normalizeKnowledgeCollection({ state: 'empty', records: [], absence_confirmed: false }).state).toBe('empty');
    expect(normalizeKnowledgeCollection({ state: 'results', records: [], absence_confirmed: false }).state).toBe('unknown');
    expect(normalizeKnowledgeCollection({ state: 'unknown', records: null }).state).toBe('unknown');
  });

  it('renders loading, empty, unknown and pointer-only source states as visible UI states', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderKnowledgeList(root, { state: 'loading', records: null });
    expect(collectText(root)).toContain('知識・判断');
    expect(findAll(root, 'div').some((node) => node.className.includes('bb-ws-skeleton--rows'))).toBe(true);

    renderKnowledgeList(root, { state: 'empty', records: [], absence_confirmed: false });
    expect(collectText(root)).toContain('この条件に一致する知識はありません');
    renderKnowledgeList(root, { state: 'results', records: [], absence_confirmed: false }, { onRetry() {} });
    expect(collectText(root)).toContain('空の一覧とは扱いません');

    const detail = new FakeElement('div');
    const normalized = normalizeKnowledgeItem({ id: 'k-1', title: '出典付き', version: 2, source: { pointer: 'https://example.test', kind: 'doc', content_state: 'pointer_only' } });
    renderKnowledgeDetail(detail, normalized);
    expect(collectText(detail)).toContain('参照先のみ（本文未取得）');

    renderKnowledgeDetail(detail, normalizeKnowledgeItem({ id: 'k-string', title: '文字列版', version: 'rev_01JZ', source: { kind: 'fixture', content_state: 'fetched' } }));
    expect(collectText(detail)).toContain('rev_01JZ');
  });

  it('localizes known applicability and source values while preserving raw records', () => {
    globalThis.document = new FakeDocument();
    const detail = new FakeElement('div');
    const item = normalizeKnowledgeItem({
      id: 'k-display-values',
      title: '表示確認',
      source: { kind: 'team_document', content_state: 'fetched' },
      applicability: { state: 'unknown' },
    });
    renderKnowledgeDetail(detail, item);
    expect(item.source.kind).toBe('team_document');
    expect(item.applicability.state).toBe('unknown');
    expect(collectText(detail)).toContain('チーム文書');
    expect(collectText(detail)).toContain('未確認');
    expect(collectText(detail)).not.toContain('team_document');
  });

  describe('source origin in the detail', () => {
    const findSourceSection = (root) => findAll(root, 'section').find((node) => node.children.some((child) => child.tagName === 'H4' && child.textContent === '出典'));
    const sourceLink = (root) => findAll(findSourceSection(root), 'a').find((node) => node.className === 'knowledge-source-link');
    const graphSource = (origin) => ({ kind: 'graph_entity', pointer: 'brainbase://graph/ent_synthetic_01', content_state: 'fetched', excerpt: '架空の判断本文', ...(origin === undefined ? {} : { origin }) });

    it('shows source.origin pointer and kind in place of the graph location', () => {
      globalThis.document = new FakeDocument();
      const detail = new FakeElement('div');
      const item = normalizeKnowledgeItem({ id: 'k-origin', title: '出典あり', version: 1, source: graphSource({ pointer: 'https://example.test/meeting/notes', kind: 'meeting' }) });
      renderKnowledgeDetail(detail, item);
      const section = collectText(findSourceSection(detail));
      expect(section).toContain('会議');
      expect(section).toContain('https://example.test/meeting/notes');
      expect(section).not.toContain('brainbase://graph/ent_synthetic_01');
      expect(section).not.toContain('graph_entity');
      expect(sourceLink(detail).attributes.href).toBe('https://example.test/meeting/notes');
      expect(section).toContain('取得済み');
      expect(item.source.state).toBe('fetched');
      expect(item.source.pointer).toBe('brainbase://graph/ent_synthetic_01');
    });

    it('keeps the current source display when source.origin is absent', () => {
      globalThis.document = new FakeDocument();
      const detail = new FakeElement('div');
      const item = normalizeKnowledgeItem({ id: 'k-no-origin', title: '出典なし', version: 1, source: { pointer: 'https://example.test/doc', kind: 'team_document', content_state: 'pointer_only' } });
      expect(item.source.origin).toBeNull();
      renderKnowledgeDetail(detail, item);
      const section = collectText(findSourceSection(detail));
      expect(section).toContain('チーム文書');
      expect(section).toContain('https://example.test/doc');
      expect(section).toContain('参照先のみ（本文未取得）');
      expect(sourceLink(detail).attributes.href).toBe('https://example.test/doc');

      for (const origin of [null, {}, { kind: 'meeting' }, { pointer: '   ' }]) {
        const fallback = new FakeElement('div');
        renderKnowledgeDetail(fallback, normalizeKnowledgeItem({ id: 'k-empty-origin', title: '空の出典', version: 1, source: graphSource(origin) }));
        expect(collectText(findSourceSection(fallback))).toContain('brainbase://graph/ent_synthetic_01');
      }
    });

    it('shows source.origin without a kind as unconfirmed rather than the graph kind', () => {
      globalThis.document = new FakeDocument();
      const detail = new FakeElement('div');
      const item = normalizeKnowledgeItem({ id: 'k-origin-no-kind', title: '種別なし', version: 1, source: graphSource({ pointer: { uri: 'https://example.test/memo' } }) });
      expect(item.source.origin).toEqual({ pointer: 'https://example.test/memo', kind: null });
      renderKnowledgeDetail(detail, item);
      const section = collectText(findSourceSection(detail));
      expect(section).toContain('種別未確認');
      expect(section).toContain('https://example.test/memo');
      expect(section).not.toContain('graph_entity');
      expect(section).not.toContain('brainbase://graph/ent_synthetic_01');
      expect(section).toContain('取得済み');

      const plain = new FakeElement('div');
      renderKnowledgeDetail(plain, normalizeKnowledgeItem({ id: 'k-origin-text', title: '文字の出典', version: 1, source: graphSource({ pointer: '社内の架空メモ' }) }));
      expect(collectText(findSourceSection(plain))).toContain('社内の架空メモ');
      expect(sourceLink(plain)).toBeUndefined();
    });

    it('keeps the sources stored in a draft ahead of source.origin in the candidate review', () => {
      globalThis.document = new FakeDocument();
      const root = new FakeElement('div');
      renderCandidateReview(root, { state: 'candidate', input_text: '原文', source_pointer: { uri: 'https://example.test/kept', kind: 'fixture' }, source: graphSource({ pointer: 'https://example.test/origin', kind: 'meeting' }), candidate: { type: 'decision', title: '候補', summary: '提案', scope: 'project' } });
      const section = collectText(findSourceSection(root));
      expect(section).toContain('https://example.test/kept');
      expect(section).toContain('検証用データ');
      expect(section).not.toContain('https://example.test/origin');
    });
  });

  it('localizes searched scope values without changing their API values', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderKnowledgeList(root, { state: 'ready', records: [], searched_scope: ['project', 'organization'] });
    expect(collectText(root)).toContain('検索範囲: このプロジェクト / 組織共通');
    expect(collectText(root)).not.toContain('organization');
  });

  it('gives the unselected inspector a clear next action and preserves long titles for native access', () => {
    globalThis.document = new FakeDocument();
    const detail = new FakeElement('div');
    renderKnowledgeDetail(detail, null);
    expect(collectText(detail)).toContain('一覧から知識・判断を選択');
    expect(collectText(detail)).toContain('本文・出典・使える範囲・これまでの変更を確認できます。');
    expect(collectText(detail)).toContain('内容を読む');
    expect(collectText(detail)).toContain('出典と使える範囲を確かめる');
    expect(collectText(detail)).toContain('変更の履歴を見る');

    const longTitle = '初回提案では目的と判断期限を先に確認し、責任者と適用範囲を記録してから次の作業へ進む';
    const list = new FakeElement('div');
    renderKnowledgeList(list, {
      state: 'ready',
      records: [{ id: 'k-long', title: longTitle, type: 'decision', scope: 'project', lifecycle: { status: 'active' } }],
    });
    const row = findAll(list, 'button')[0];
    const titleNode = findAll(row, 'span').find((node) => node.className.includes('knowledge-row-title'));
    expect(row.attributes.title).toBe(longTitle);
    expect(row.attributes['aria-label']).toBeUndefined();
    expect(titleNode.attributes.title).toBe(longTitle);
    expect(titleNode.attributes['aria-label']).toBeUndefined();
    expect(collectText(row)).toContain('判断');
    expect(collectText(row)).toContain('このプロジェクト');
    expect(collectText(row)).toContain('有効');
    expect(collectText(row)).not.toContain('org');
    const chevron = findAll(row, 'span').find((node) => node.className.includes('knowledge-row-chevron'));
    expect(chevron.attributes['aria-hidden']).toBe('true');

    const statusOnlyDetail = new FakeElement('div');
    renderKnowledgeDetail(statusOnlyDetail, null, { showSelectionGuide: false });
    expect(collectText(statusOnlyDetail)).not.toContain('一覧から知識・判断を選択');

    const dictionaryList = new FakeElement('div');
    renderKnowledgeList(dictionaryList, {
      state: 'ready',
      records: [{ id: 'k-org', title: '組織の判断', type: 'judgment', scope: 'org', lifecycle: { status: 'active' } }],
    });
    expect(collectText(dictionaryList)).toContain('判断');
    expect(collectText(dictionaryList)).toContain('組織共通');
    expect(collectText(dictionaryList)).toContain('有効');
    expect(collectText(dictionaryList)).not.toContain('org');
  });

  it('offers a mobile detail anchor only after a list item is selected', () => {
    const focused = [];
    globalThis.document = Object.assign(new FakeDocument(), {
      getElementById: (id) => id === 'knowledge-selected-detail' ? { focus: (options) => focused.push(options) } : null,
    });
    const item = normalizeKnowledgeItem({ id: 'k-selected', title: '選択する知識', type: 'knowledge', scope: 'project', lifecycle: { status: 'active' } });
    const selectedList = new FakeElement('div');
    const selectionCalls = [];
    renderKnowledgeList(selectedList, { state: 'ready', records: [item] }, { selectedId: item.id, onSelect: value => selectionCalls.push(value) });
    const jump = findAll(selectedList, 'a').find((node) => node.className.includes('knowledge-detail-jump'));
    expect(jump).toBeTruthy();
    expect(jump.attributes.href).toBe('#knowledge-selected-detail');
    expect(jump.attributes['aria-controls']).toBe('knowledge-selected-detail');
    expect(collectText(jump)).toBe('選択した知識の詳細へ');
    const selectedRow = findAll(selectedList, 'button').find((node) => node.attributes['aria-pressed'] === 'true');
    expect(selectedRow.attributes['aria-controls']).toBe('knowledge-selected-detail');
    expect(jump.parentNode).toBe(selectedRow.parentNode);
    expect(selectedRow.parentNode.children.indexOf(jump)).toBe(selectedRow.parentNode.children.indexOf(selectedRow) + 1);
    jump.dispatch('click');
    expect(focused).toEqual([{ preventScroll: true }]);
    expect(selectionCalls).toEqual([]);
    const drawerList = new FakeElement('div');
    renderKnowledgeList(drawerList, { state: 'ready', records: [item] }, { selectedId: item.id, onOpenDetail: value => selectionCalls.push(value) });
    findAll(drawerList, 'a')[0].dispatch('click');
    expect(selectionCalls).toEqual([item]);

    const unselectedList = new FakeElement('div');
    renderKnowledgeList(unselectedList, { state: 'ready', records: [item] });
    expect(findAll(unselectedList, 'a')).toHaveLength(0);

    const controllerRoot = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({
      root: controllerRoot,
      project: { code: 'proj-1' },
      autoLoad: false,
      api: async () => ({}),
    });
    controller.state.list = { state: 'ready', records: [item], absence_confirmed: true };
    controller.state.selected = item;
    controller.render();
    const detailPane = findAll(controllerRoot, 'aside').find((node) => node.className.includes('knowledge-inspector'));
    expect(detailPane.attributes.id).toBe('knowledge-selected-detail');
    expect(detailPane.attributes.tabindex).toBe('-1');
    expect(findAll(controllerRoot, 'a').some((node) => node.attributes.href === '#knowledge-selected-detail')).toBe(true);
  });

  it('loads canonical detail and history when a list row is selected', async () => {
    globalThis.document = new FakeDocument();
    const calls = [];
    const root = new FakeElement('div');
    const item = normalizeKnowledgeItem({ id: 'k-click', title: 'クリックで詳細を読む', type: 'decision', scope: 'project', lifecycle: { status: 'active' } });
    const controller = createKnowledgeOutcomeController({
      root,
      project: { code: 'proj-1' },
      autoLoad: false,
      api: async (path) => {
        calls.push(path);
        if (path.endsWith('/history')) return { entries: [{ version: 'v1', reason: '初回登録' }] };
        return { item: { ...item, content: '正本本文', version: 'v2' } };
      },
    });
    controller.state.list = { state: 'ready', records: [item], absence_confirmed: true };
    controller.render();
    const row = findAll(root, 'button').find((node) => node.className.includes('knowledge-list-row'));
    row.dispatch('click');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(calls).toEqual([
      '/api/projects/proj-1/knowledge/items/k-click',
      '/api/projects/proj-1/knowledge/items/k-click/history',
    ]);
    expect(controller.state.detail.state).toBe('ready');
    expect(controller.state.selected).toMatchObject({ id: 'k-click', content: '正本本文', version: 'v2', history: [{ version: 'v1', reason: '初回登録' }] });
  });

  it('shows detail loading and blocks lifecycle actions until canonical readback is ready', async () => {
    globalThis.document = new FakeDocument();
    let resolveDetail;
    const detailResponse = new Promise((resolve) => { resolveDetail = resolve; });
    const root = new FakeElement('div');
    const item = normalizeKnowledgeItem({ id: 'k-loading', title: '詳細を待つ知識', type: 'decision', scope: 'project', lifecycle: { status: 'active' } });
    const controller = createKnowledgeOutcomeController({
      root,
      project: { code: 'proj-1' },
      session: { role: 'owner' },
      autoLoad: false,
      api: async (path) => path.endsWith('/history') ? { entries: [] } : detailResponse,
    });
    controller.state.list = { state: 'ready', records: [item], absence_confirmed: true };
    controller.render();
    const row = findAll(root, 'button').find((node) => node.className.includes('knowledge-list-row'));
    row.dispatch('click');

    expect(controller.state.detail.state).toBe('loading');
    expect(collectText(root)).toContain('正本の詳細と履歴を読み込み中です。');
    expect(findAll(root, 'form').some((node) => node.className.includes('knowledge-lifecycle-form'))).toBe(false);

    resolveDetail({ item: { ...item, content: '正本本文', version: 'v2' } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.state.detail.state).toBe('ready');
    expect(findAll(root, 'form').some((node) => node.className.includes('knowledge-lifecycle-form'))).toBe(true);
  });

  it('shows canonical failure in the detail region and retries without exposing lifecycle mutations', async () => {
    globalThis.document = new FakeDocument();
    let detailAttempts = 0;
    const root = new FakeElement('div');
    const item = normalizeKnowledgeItem({ id: 'k-retry', title: '再試行する知識', type: 'decision', scope: 'project', lifecycle: { status: 'active' } });
    const controller = createKnowledgeOutcomeController({
      root,
      project: { code: 'proj-1' },
      session: { role: 'owner' },
      autoLoad: false,
      api: async (path) => {
        if (path.endsWith('/history')) return { entries: [] };
        detailAttempts += 1;
        if (detailAttempts === 1) throw Object.assign(new Error('upstream_unavailable'), { code: 'upstream_unavailable' });
        return { item: { ...item, content: '再取得した正本本文', version: 'v2' } };
      },
    });
    controller.state.list = { state: 'ready', records: [item], absence_confirmed: true };
    controller.render();
    const row = findAll(root, 'button').find((node) => node.className.includes('knowledge-list-row'));
    row.dispatch('click');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(controller.state.detail.state).toBe('error_retryable');
    expect(collectText(root)).toContain('正本の詳細を確認できないため、版の変更や失効は実行できません。');
    expect(collectText(root)).toContain('知識APIに接続できません。入力を保持して再試行してください。');
    expect(findAll(root, 'form').some((node) => node.className.includes('knowledge-lifecycle-form'))).toBe(false);

    const detailPane = findAll(root, 'aside')[0];
    const retry = findAll(detailPane, 'button').find((node) => collectText(node) === '再試行');
    expect(retry).toBeTruthy();
    retry.dispatch('click');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.state.detail.state).toBe('ready');
    expect(controller.state.selected).toMatchObject({ content: '再取得した正本本文', version: 'v2' });
    expect(findAll(root, 'form').some((node) => node.className.includes('knowledge-lifecycle-form'))).toBe(true);
  });

  it.each([
    ['empty', { state: 'empty', records: [], absence_confirmed: true }],
    ['unavailable', Object.assign(new Error('権限不足'), { status: 403, code: 'permission_denied' })],
  ])('clears the selected inspector before a %s search result', async (_label, response) => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const stale = normalizeKnowledgeItem({ id: 'k-stale', title: '前の選択', version: 'v1', content: '前の本文', lifecycle: { status: 'active' } });
    const controller = createKnowledgeOutcomeController({
      root,
      project: { code: 'proj-1' },
      autoLoad: false,
      api: async () => {
        if (response instanceof Error) throw response;
        return response;
      },
    });
    controller.state.list = { state: 'ready', records: [stale], absence_confirmed: true };
    controller.state.selected = stale;
    controller.state.detail = { state: 'ready', item: stale };
    controller.state.lifecycle = { state: 'ready', item: stale, revisionDraft: { content: '編集中の本文' } };
    controller.render();
    expect(collectText(root)).toContain('前の選択');

    await controller.loadItems();

    expect(controller.state.selected).toBeNull();
    expect(controller.state.detail).toEqual({ state: 'idle' });
    expect(controller.state.lifecycle).toEqual({ state: 'idle' });
    expect(collectText(root)).not.toContain('前の選択');
    expect(collectText(root)).not.toContain('編集中の本文');
  });

  it('keeps natural-language input in the capture form and exposes candidate comparison', () => {
    globalThis.document = new FakeDocument();
    const captureRoot = new FakeElement('div');
    const inputText = '長い入力\n改行を保持する';
    const inputChanges = [];
    const captureForm = renderDraftCapture(captureRoot, { state: 'error_retryable', input_text: inputText, message: '失敗' }, { onInput: (value) => inputChanges.push(value), onRetry() {} });
    expect(captureForm.children.some((child) => child.tagName === 'LABEL')).toBe(true);
    expect(findAll(captureRoot, 'textarea').some((textarea) => textarea.value === inputText)).toBe(true);
    expect(collectText(captureRoot)).toContain('失敗');
    const sourcePointer = findAll(captureRoot, 'input').find((control) => control.attributes.name === 'source_pointer');
    const sourceKind = findAll(captureRoot, 'input').find((control) => control.attributes.name === 'source_kind');
    const textarea = findAll(captureRoot, 'textarea').find((control) => control.attributes.name === 'input_text');
    textarea.value = '編集後の本文';
    textarea.dispatch('input');
    sourcePointer.value = 'fixture://edited';
    sourcePointer.dispatch('change');
    sourceKind.value = 'fixture';
    sourceKind.dispatch('input');
    expect(inputChanges.at(-1)).toEqual({ input_text: '編集後の本文', source: { pointer: 'fixture://edited', kind: 'fixture' } });

    const reviewRoot = new FakeElement('div');
    renderCandidateReview(reviewRoot, { state: 'candidate', input_text: inputText, candidate: { type: 'decision', title: '候補', summary: '提案', scope: 'project', source: { content_state: 'unknown' } } });
    const reviewText = collectText(reviewRoot);
    expect(reviewText).toContain('入力原文');
    expect(reviewText).toContain('提案（未確定）');
    expect(reviewText).toContain('未確認');
  });

  it('keeps conflict metadata visible while preserving the safe re-entry path', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderCommitState(root, {
      state: 'conflict',
      item_id: 'knowledge-1',
      message: '保存先の最新版と競合しました。',
      conflict_reason: '別の変更が先に保存されています。',
      latest_version: 'v9',
      expected_version: 'v8',
      pending_save: { body: { expected_version: 'v8' } },
    }, { onReadback() {} });
    const rendered = collectText(root);
    expect(rendered).toContain('版の競合');
    expect(rendered).toContain('競合理由: 別の変更が先に保存されています。');
    expect(rendered).toContain('最新版: 版 v9');
    expect(rendered).toContain('送信時の版: 版 v8');
    expect(rendered).toContain('入力と出典は保持しています');
    expect(rendered).toContain('再試行（入力を保持）');
  });

  it('retains 409 conflict reason and versions from an API error payload', async () => {
    await expect(callKnowledgeApi(async () => ({
      ok: false,
      status: 409,
      error: { code: 'version_conflict', reason: '最新版が先に保存されました。', current_version: 'v9', expected_version: 'v8' },
    }), '/test')).rejects.toMatchObject({
      code: 'version_conflict',
      status: 409,
      conflict_reason: '最新版が先に保存されました。',
      latest_version: 'v9',
      expected_version: 'v8',
    });
  });

  it('reconstructs conflict and permission errors when the mutation adapter throws status and payload without a code', async () => {
    const conflictCause = Object.assign(new Error('HTTP 409'), {
      status: 409,
      payload: { error: { reason: '別の保存が先に完了しました。', current_revision: 'd9', expected_revision: 'd8' } },
    });
    let conflict;
    try {
      await callKnowledgeApi(async () => { throw conflictCause; }, '/test');
    } catch (error) {
      conflict = error;
    }
    expect(conflict).toMatchObject({
      code: 'unknown_upstream_error',
      status: 409,
      latest_revision: 'd9',
      expected_revision: 'd8',
      conflict_reason: '別の保存が先に完了しました。',
      payload: conflictCause.payload,
      cause: conflictCause,
    });

    const permissionCause = Object.assign(new Error('HTTP 403'), {
      status: 403,
      payload: { error: { reason: '権限がありません。' } },
    });
    let permission;
    try {
      await callKnowledgeApi(async () => { throw permissionCause; }, '/test');
    } catch (error) {
      permission = error;
    }
    expect(permission).toMatchObject({ code: 'permission_denied', status: 403, payload: permissionCause.payload, cause: permissionCause });
  });

  it('does not label a pending draft revision as the server latest after a 409', async () => {
    let captured;
    try {
      await callKnowledgeApi(async () => ({
        ok: false,
        status: 409,
        error: {
          code: 'version_conflict',
          expected_revision: 'd1',
          pending_save: { body: { revision: 'submitted-d1' } },
          draft: { revision: 'submitted-d1' },
        },
      }), '/test');
    } catch (error) {
      captured = error;
    }
    expect(captured).toMatchObject({ code: 'version_conflict', expected_revision: 'd1' });
    expect(captured.latest_revision).toBeUndefined();

    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderCommitState(root, { ...captured, state: 'conflict' }, { onReadback() {} });
    expect(collectText(root)).not.toContain('最新版: 版 submitted-d1');
  });

  it('gives the registration authoring surface practical desktop width and keeps comparison usable on mobile', async () => {
    const css = await readFile(new URL('../../ui/outcome-knowledge.css', import.meta.url), 'utf8');
    expect(css).toContain('.knowledge-outcome .knowledge-comparison { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));');
    expect(css).toContain('.knowledge-outcome .knowledge-outcome-body[data-view="capture"] { grid-template-columns: minmax(0, 1fr); }');
    expect(css).toContain('.knowledge-outcome .knowledge-outcome-body[data-view="capture"] .knowledge-outcome-detail');
    expect(css).toContain('.knowledge-outcome .knowledge-comparison { grid-template-columns: minmax(0, 1fr); }');
  });

  it('renders an unconfigured knowledge destination without inventing repository defaults and preserves edits', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const changes = [];
    renderKnowledgeDestination(root, {
      state: 'unregistered',
      draft: { repository_owner: 'Unson-LLC', repository_name: '', branch: '', path_scope: 'docs/knowledge' },
    }, { canEdit: true, onSave: (value) => changes.push(value) });

    expect(collectText(root)).toContain('保存先は未登録です');
    expect(findAll(root, 'input').find((node) => node.attributes.name === 'repository_owner').value).toBe('Unson-LLC');
    expect(findAll(root, 'input').find((node) => node.attributes.name === 'repository_name').value).toBe('');
    expect(findAll(root, 'input').find((node) => node.attributes.name === 'branch').value).toBe('');
    expect(collectText(root)).not.toContain('main');
    findAll(root, 'form')[0].dispatch('submit');
    expect(changes[0]).toEqual({ repository_owner: 'Unson-LLC', repository_name: '', branch: '', path_scope: 'docs/knowledge', expected_revision: null });
  });

  it('shows destination readback and keeps a conflict draft for retry', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderKnowledgeDestination(root, {
      state: 'conflict', revision: 4,
      registration: { repository_owner: 'Unson-LLC', repository_name: 'brainbase', branch: 'release', path_scope: 'docs' },
      draft: { repository_owner: 'Unson-LLC', repository_name: 'brainbase-next', branch: 'release', path_scope: 'knowledge' },
      message: '別の変更が先に保存されました。',
    }, { canEdit: true, onReload() {}, onSave() {} });

    expect(collectText(root)).toContain('版の競合');
    expect(collectText(root)).toContain('現在の登録: Unson-LLC / brainbase / release / docs');
    expect(findAll(root, 'input').find((node) => node.attributes.name === 'repository_name').value).toBe('brainbase-next');
  });

  it('uses a registered destination as the editable baseline when there is no pending draft', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderKnowledgeDestination(root, {
      state: 'ready', revision: 4, draft: {},
      registration: { repository_owner: 'Unson-LLC', repository_name: 'brainbase', branch: 'release', path_scope: 'docs', revision: 4 },
    }, { canEdit: true, onSave() {} });

    expect(findAll(root, 'input').find((node) => node.attributes.name === 'repository_owner').value).toBe('Unson-LLC');
    expect(findAll(root, 'input').find((node) => node.attributes.name === 'repository_name').value).toBe('brainbase');
    expect(findAll(root, 'input').find((node) => node.attributes.name === 'branch').value).toBe('release');
    expect(findAll(root, 'input').find((node) => node.attributes.name === 'path_scope').value).toBe('docs');
  });

  // A host whose destination API accepts a different set of users injects its
  // own rule. This one mirrors a host that accepts only project members with
  // specific roles, and never treats a wildcard grant as the project itself.
  const hostDestinationRule = (session, projectCode) => ['member', 'gm', 'ceo'].includes(String(session?.role ?? '').toLowerCase())
    && Array.isArray(session?.project_codes) && session.project_codes.includes(projectCode);
  const hasDestinationForm = (root) => {
    const destination = findAll(root, 'section').find((node) => node.className.includes('knowledge-destination-view'));
    return findAll(destination, 'form').some((node) => node.className.includes('knowledge-destination-form'));
  };

  it.each([
    ['member with the project', { role: 'member', project_codes: ['proj-1'] }, true],
    ['gm with the project', { role: 'GM', project_codes: ['proj-1'] }, true],
    ['ceo with the project', { role: 'ceo', project_codes: ['other', 'proj-1'] }, true],
    ['owner, which the host rule rejects', { role: 'owner', project_codes: ['proj-1'] }, false],
    ['admin, which the host rule rejects', { role: 'admin', project_codes: ['proj-1'] }, false],
    ['member without the project', { role: 'member', project_codes: ['other'] }, false],
    ['ceo without the project', { role: 'ceo', project_codes: ['other'] }, false],
    ['member with only a wildcard grant', { role: 'member', project_codes: ['*'] }, false],
    ['missing session', null, false],
  ])('offers destination registration through the host-injected rule: %s', (_label, session, expected) => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    createKnowledgeOutcomeController({ project: { code: 'proj-1' }, root, session: () => session, autoLoad: false, canEditDestination: hostDestinationRule });

    expect(hasDestinationForm(root)).toBe(expected);
  });

  it('passes the resolved session and project code to the destination rule', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const calls = [];
    const session = { role: 'viewer', project_codes: ['proj-1'] };
    createKnowledgeOutcomeController({
      project: { code: 'proj-1' }, root, session: () => session, autoLoad: false,
      canEditDestination: (value, projectCode) => { calls.push([value, projectCode]); return 'yes'; },
    });

    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0]).toEqual([session, 'proj-1']);
    // Only an explicit true grants the form; a truthy non-boolean does not.
    expect(hasDestinationForm(root)).toBe(false);
  });

  it('keeps the knowledge manager rule for the destination form when no host rule is injected', () => {
    for (const [session, expected] of [
      [{ role: 'owner' }, true],
      [{ role: 'admin' }, true],
      [{ role: 'member', project_codes: ['proj-1'] }, false],
    ]) {
      globalThis.document = new FakeDocument();
      const root = new FakeElement('div');
      createKnowledgeOutcomeController({ project: { code: 'proj-1' }, root, session: () => session, autoLoad: false });
      expect(hasDestinationForm(root)).toBe(expected);
    }
  });

  it('renders discovery as a master-detail workspace and keeps the inspector across focused modes', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({
      project: { code: 'proj-1' },
      root,
      session: { role: 'owner' },
      autoLoad: false,
    });

    const shell = root.firstChild;
    const header = findAll(shell, 'header')[0];
    const body = findAll(shell, 'div').find((node) => node.className.includes('knowledge-outcome-body'));
    const primary = findAll(body, 'section').find((node) => node.className.includes('knowledge-outcome-primary'));
    const inspector = findAll(body, 'aside')[0];
    const discovery = findAll(primary, 'section').find((node) => node.className.includes('knowledge-discovery-view'));

    expect(header.className.split(' ')).toContain('bb-ws-page-head');
    expect(findAll(header, 'h1')).toHaveLength(1);
    expect(findAll(header, 'nav')[0].className).toBe('knowledge-outcome-nav');
    expect(body.attributes['data-view']).toBe('discovery');
    expect(primary.className).toContain('knowledge-master');
    expect(primary.tagName).toBe('SECTION');
    expect(primary.attributes['aria-label']).toBe('知識の一覧');
    expect(findAll(body, 'main')).toHaveLength(0);
    expect(inspector.className).toContain('knowledge-inspector');
    expect(findAll(inspector, 'div').some((node) => node.className.includes('knowledge-inspector-heading'))).toBe(true);
    expect(findAll(inspector, 'div').some((node) => node.className.includes('knowledge-inspector-detail'))).toBe(true);
    expect(discovery.attributes['aria-labelledby']).toBe('knowledge-discovery-title');
    expect(findAll(discovery, 'div').some((node) => node.className.includes('knowledge-discovery-toolbar'))).toBe(true);
    expect(findAll(discovery, 'div').some((node) => node.className.includes('knowledge-discovery-list'))).toBe(true);
    expect(findAll(inspector, 'div').some((node) => node.className.includes('knowledge-inspector-lifecycle'))).toBe(true);

    const previewTab = findAll(header, 'button').find((node) => node.textContent === '公開前テスト');
    previewTab.dispatch('click');
    const focusedBody = findAll(root.firstChild, 'div').find((node) => node.className.includes('knowledge-outcome-body'));
    const focusedPrimary = findAll(focusedBody, 'section').find((node) => node.className.includes('knowledge-outcome-primary'));
    const preview = findAll(focusedPrimary, 'section').find((node) => node.className.includes('knowledge-preview-view'));

    expect(focusedBody.attributes['data-view']).toBe('preview');
    expect(focusedPrimary.tagName).toBe('SECTION');
    expect(focusedPrimary.attributes['aria-label']).toBe('知識の操作');
    expect(preview.hidden).toBe(false);
    expect(findAll(focusedBody, 'aside')).toHaveLength(1);
    expect(controller.state.view).toBe('preview');
  });

  it('shows the selection guide only when selectable records are ready and moves lifecycle detail after selection', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({ project: { code: 'proj-1' }, root, autoLoad: false });
    const inspectorText = () => collectText(findAll(root, 'aside')[0]);

    expect(inspectorText()).not.toContain('一覧から知識・判断を選択');
    expect(inspectorText()).not.toContain('版と失効');

    controller.state.list = { state: 'ready', records: [{ id: 'k-ready', title: '選択可能な判断', type: 'decision', scope: 'project', lifecycle: { status: 'active' } }] };
    controller.render();
    expect(inspectorText()).toContain('一覧から知識・判断を選択');
    expect(inspectorText()).not.toContain('版と失効');

    controller.state.list = { state: 'empty', records: [] };
    controller.render();
    expect(inspectorText()).not.toContain('一覧から知識・判断を選択');
    expect(collectText(root)).toContain('この条件に一致する知識はありません');

    controller.state.list = { state: 'error_retryable', records: null, message: '再取得できます' };
    controller.render();
    expect(inspectorText()).not.toContain('一覧から知識・判断を選択');
    expect(collectText(root)).toContain('再取得できます');

    controller.state.selected = normalizeKnowledgeItem({ id: 'k-ready', title: '選択済みの判断', version: 'v1', lifecycle: { status: 'active' } });
    controller.render();
    expect(inspectorText()).toContain('版と失効');
  });

  it('uses Japanese region labels by default and allows hosts to override them', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    createKnowledgeOutcomeController({
      project: { code: 'proj-1' },
      root,
      autoLoad: false,
      labels: {
        discovery: '検索領域',
        capture: '登録領域',
        preview: '試験領域',
        source: '保存先領域',
        inspector: '詳細領域',
        unselected: '未選択状態',
      },
    });
    const rendered = collectText(root);
    expect(rendered).toContain('検索領域');
    expect(rendered).toContain('登録領域');
    expect(rendered).toContain('試験領域');
    expect(rendered).toContain('保存先領域');
    expect(rendered).toContain('詳細領域');
    expect(rendered).toContain('未選択状態');
    expect(rendered).not.toContain('Discovery');
    expect(rendered).not.toContain('Inspector');
    expect(rendered).not.toContain('Capture');
    expect(rendered).not.toContain('Preview');
    expect(rendered).not.toContain('Source');
  });

  it('loads the confirmed project-scoped destination endpoint and treats a missing registration explicitly', async () => {
    globalThis.document = new FakeDocument();
    const calls = [];
    const notFound = Object.assign(new Error('not found'), { status: 404, code: 'knowledge_document_source_registration_not_found' });
    const controller = createKnowledgeOutcomeController({
      root: new FakeElement('div'), project: { code: 'proj-1' }, autoLoad: false,
      api: async (...args) => { calls.push(['get', ...args]); throw notFound; },
      apiMutation: async () => { throw new Error('mutation must not run'); },
    });

    const result = await controller.loadDestination();

    expect(calls).toEqual([['get', '/api/projects/proj-1/knowledge/document-source-registration', {}]]);
    expect(result).toMatchObject({ state: 'unregistered', registration: null, draft: {} });
  });

  it.each([
    ['empty 200 response', {}],
    ['error-shaped 200 response', { data: { error: { code: 'upstream_unavailable' } } }],
    ['missing registered status', { registration: destinationRegistration() }],
    ['different project', { status: 'registered', registration: destinationRegistration({ project_code: 'proj-2' }) }],
    ['missing tenant', { status: 'registered', registration: destinationRegistration({ tenant_id: undefined }) }],
    ['tenant and organization differ', { status: 'registered', registration: destinationRegistration({ tenant_id: 'org-2' }) }],
    ['missing revision', { status: 'registered', registration: destinationRegistration({ revision: undefined }) }],
    ['zero revision', { status: 'registered', registration: destinationRegistration({ revision: 0 }) }],
    ['empty repository owner', { status: 'registered', registration: destinationRegistration({ repository_owner: ' ' }) }],
    ['empty repository name', { status: 'registered', registration: destinationRegistration({ repository_name: '' }) }],
    ['empty branch', { status: 'registered', registration: destinationRegistration({ branch: '' }) }],
    ['empty path scope', { status: 'registered', registration: destinationRegistration({ path_scope: '' }) }],
    ['inactive registration', { status: 'registered', registration: destinationRegistration({ registration_status: 'inactive' }) }],
    ['different source class', { status: 'registered', registration: destinationRegistration({ source_class: 'other' }) }],
    ['different content type', { status: 'registered', registration: destinationRegistration({ content_type: 'source_document' }) }],
  ])('keeps malformed destination response unknown and preserves input (%s)', async (_label, payload) => {
    globalThis.document = new FakeDocument();
    const draft = { repository_owner: 'draft-owner', repository_name: 'draft-repo', branch: 'draft-branch', path_scope: 'draft-path', expected_revision: 3 };
    const controller = createKnowledgeOutcomeController({
      root: new FakeElement('div'), project: { code: 'proj-1' }, autoLoad: false,
      api: async () => payload, apiMutation: async () => { throw new Error('mutation must not run'); },
    });
    controller.state.destination.draft = draft;

    const result = await controller.loadDestination();

    expect(result).toMatchObject({ state: 'unknown', registration: null, revision: null, draft });
  });

  it('verifies a destination only after an exact GET readback on an explicitly configured path', async () => {
    globalThis.document = new FakeDocument();
    const calls = [];
    const registration = destinationRegistration();
    const controller = createKnowledgeOutcomeController({
      root: new FakeElement('div'), project: { code: 'proj-1' }, autoLoad: false,
      knowledgeDestinationPath: (code) => `/test/projects/${code}/knowledge/destination`,
      apiMutation: async (path, request) => { calls.push(['put', path, request]); return { status: 'registered', registration }; },
      api: async (path) => { calls.push(['get', path]); return { status: 'registered', registration }; },
    });

    const input = { repository_owner: registration.repository_owner, repository_name: registration.repository_name, branch: registration.branch, path_scope: registration.path_scope, expected_revision: 7 };
    const result = await controller.saveDestination(input);

    expect(calls.map(([method]) => method)).toEqual(['put', 'get']);
    expect(calls[0][1]).toBe('/test/projects/proj-1/knowledge/destination');
    expect(calls[0][2]).toMatchObject({ method: 'PUT', body: input });
    expect(result).toMatchObject({ state: 'verified', registration, revision: 8, draft: {} });
  });

  it.each([
    ['both revisions missing', destinationRegistration({ revision: undefined }), destinationRegistration({ revision: undefined })],
    ['mutation revision missing', destinationRegistration({ revision: undefined }), destinationRegistration()],
    ['readback revision missing', destinationRegistration(), destinationRegistration({ revision: undefined })],
    ['revision differs', destinationRegistration({ revision: 8 }), destinationRegistration({ revision: 9 })],
    ['mutation project differs', destinationRegistration({ project_code: 'proj-2' }), destinationRegistration()],
    ['readback project differs', destinationRegistration(), destinationRegistration({ project_code: 'proj-2' })],
    ['mutation tenant differs', destinationRegistration({ tenant_id: 'org-2' }), destinationRegistration()],
    ['readback tenant missing', destinationRegistration(), destinationRegistration({ tenant_id: undefined })],
    ['mutation inactive', destinationRegistration({ registration_status: 'inactive' }), destinationRegistration()],
    ['readback inactive', destinationRegistration(), destinationRegistration({ registration_status: 'inactive' })],
    ['readback owner empty', destinationRegistration(), destinationRegistration({ repository_owner: '' })],
  ])('does not verify a destination unless mutation and readback are valid matching contracts (%s)', async (_label, mutationRegistration, readbackRegistration) => {
    globalThis.document = new FakeDocument();
    const input = { repository_owner: 'Unson-LLC', repository_name: 'brainbase', branch: 'release', path_scope: 'knowledge', expected_revision: 7 };
    const controller = createKnowledgeOutcomeController({
      root: new FakeElement('div'), project: { code: 'proj-1' }, autoLoad: false,
      knowledgeDestinationPath: '/test/projects/proj-1/knowledge/destination',
      apiMutation: async () => ({ status: 'registered', registration: mutationRegistration }),
      api: async () => ({ status: 'registered', registration: readbackRegistration }),
    });

    const result = await controller.saveDestination(input);

    expect(result).toMatchObject({ state: 'unknown', registration: null, revision: null, draft: input });
  });

  it('keeps destination edits when an explicitly configured save conflicts', async () => {
    globalThis.document = new FakeDocument();
    const conflict = Object.assign(new Error('destination_revision_conflict'), { status: 409, code: 'destination_revision_conflict' });
    const controller = createKnowledgeOutcomeController({
      root: new FakeElement('div'), project: { code: 'proj-1' }, autoLoad: false,
      knowledgeDestinationPath: '/test/projects/proj-1/knowledge/destination',
      apiMutation: async () => { throw conflict; }, api: async () => ({}),
    });
    const input = { repository_owner: 'Unson-LLC', repository_name: 'brainbase-next', branch: 'release', path_scope: 'knowledge', expected_revision: 4 };

    const result = await controller.saveDestination(input);

    expect(result).toMatchObject({ state: 'conflict', draft: input, error: 'destination_revision_conflict' });
  });

  it('shows an AI proposal as unapproved with its accepted and excluded evidence', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderCandidateReview(root, { state: 'candidate', canonical: false, persisted: false, readback: { state: 'proposal_only' }, input_text: '原文', proposal: { type: 'decision', title: '候補', summary: '提案', scope: 'project' }, evidence: [{ id: 'dec-1', version: '3', source_ref: 'graph:dec-1:3' }], exclusions: [{ id: 'dec-2', version: '1', reason: 'not_found' }] });
    const rendered = collectText(root);
    expect(rendered).toContain('未承認・未保存の提案');
    expect(rendered).toContain('graph:dec-1:3');
    expect(rendered).toContain('除外: dec-2 / not_found');
  });

  it('does not promote a save response to verified without canonical readback', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderCommitState(root, { state: 'saved_unverified', item_id: 'k-1', version: 4, search_index_state: 'unknown' }, { onReadback() {} });
    const rendered = collectText(root);
    expect(rendered).toContain('保存済み・未確認');
    expect(rendered).toContain('検索反映');
    expect(rendered).not.toContain('正本と関係のreadbackが一致しました');
  });

  it('renders opaque string versions returned by the canonical service', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderCommitState(root, { state: 'verified', item_id: 'k-1', version: 'rev_01JZ' });
    expect(collectText(root)).toContain('rev_01JZ');
  });

  it('keeps fixed preview examples separate from executed results and records adoption/version', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderIsolatedPreview(root, {
      state: 'ready', isolated: true, question: '何を確認するか',
      answer_text: '実行回答', example_answer: '固定例',
      results: [{ id: 'k-1', title: '採用判断', version: 4, adopted: true }, { id: 'k-2', title: '除外判断', version: 2, adopted: false, excluded_reason: '適用外' }],
    });
    const rendered = collectText(root);
    expect(rendered).toContain('隔離実行');
    expect(rendered).toContain('実行結果の回答');
    expect(rendered).toContain('固定の回答例（実行結果とは別）');
    expect(rendered).toContain('回答へ採用');
    expect(rendered).toContain('除外理由: 適用外');
    expect(rendered).toContain('版: 4');
  });

  it('renders the latest preview response candidates, citations, evidence, exclusions and stale draft version', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderIsolatedPreview(root, {
      state: 'ready', isolation: 'draft_only', answer: '実行回答', draft_version: 'v2', item_version: 'v3',
      candidates: [{ id: 'draft-1', title: '下書き', version: 'v2' }, { id: 'dec-1', title: '現行判断', version: 'v7' }, { id: 'dec-2', title: '除外判断', version: 'v1' }],
      citations: [{ id: 'dec-1', version: 'v7' }], evidence: [{ id: 'dec-1', version: 'v7', source_ref: 'graph:dec-1:v7' }], exclusions: [{ id: 'dec-2', version: 'v1', reason: 'not_found' }],
    });
    const rendered = collectText(root);
    expect(rendered).toContain('回答へ採用');
    expect(rendered).toContain('取得根拠: graph:dec-1:v7');
    expect(rendered).toContain('除外理由: not_found');
    expect(rendered).toContain('この試験は旧版です（試験: v2 / 現在: v3）');
  });

  it('previews an already fetched canonical item with its exact full content without creating an AI proposal', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const mutations = [];
    const controller = createKnowledgeOutcomeController({
      root, project: { code: 'proj-1' }, api: async () => ({ records: [] }), autoLoad: false,
      apiMutation: async (path, init) => { mutations.push({ path, init }); return { isolation: 'draft_only', answer: '回答', draft_version: 'k7' }; },
    });
    controller.state.selected = normalizeKnowledgeItem({ id: 'k-1', version: 'k7', title: '判断', summary: '短い要旨', content: '長い正本本文。要旨にない条件も含む。', applicability: { conditions: '条件A' } });
    controller.state.preview = { state: 'idle', item_id: 'k-1', item_version: 'k7' };
    await controller.runPreview({ question: '条件は？' });
    expect(mutations).toHaveLength(1);
    expect(mutations[0].path).toBe('/api/projects/proj-1/knowledge/preview');
    expect(mutations[0].init.body.draft).toMatchObject({ id: 'k-1', version: 'k7', summary: '短い要旨', content: '長い正本本文。要旨にない条件も含む。' });
    expect(mutations[0].init.body.draft_version).toBe('k7');
  });

  it.each([
    [1, '1'],
    ['rev:opaque/01', 'rev:opaque/01'],
  ])('serializes preview version %s as the exact opaque string %s', async (revision, expectedVersion) => {
    globalThis.document = new FakeDocument();
    const mutations = [];
    const controller = createKnowledgeOutcomeController({
      root: new FakeElement('div'), project: { code: 'proj-1' }, autoLoad: false,
      api: async () => ({ records: [] }),
      serializePreview: (input, candidate) => ({ question: input.question, draft_version: candidate.version, draft: candidate.candidate ?? candidate }),
      apiMutation: async (path, init) => { mutations.push({ path, init }); return { isolation: 'draft_only', answer: '回答', draft_version: expectedVersion }; },
    });
    controller.state.draft = { draft_id: 'draft-1', revision, content: '保存済み本文' };
    controller.state.candidate = { draft_id: 'draft-1', candidate: { title: '判断', summary: '要旨', content: '保存済み本文' } };
    await controller.runPreview({ question: '条件は？' });
    expect(mutations).toHaveLength(1);
    expect(mutations[0].init.body.draft_version).toBe(expectedVersion);
    expect(mutations[0].init.body.draft.version).toBe(expectedVersion);
  });

  it('does not preview a canonical item when only its summary is available', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const mutations = [];
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api: async () => ({ records: [] }), apiMutation: async (...args) => { mutations.push(args); }, autoLoad: false });
    controller.state.selected = normalizeKnowledgeItem({ id: 'k-1', version: 'k7', title: '判断', summary: '要旨だけ' });
    controller.state.preview = { state: 'idle', item_id: 'k-1', item_version: 'k7' };
    expect(await controller.runPreview({ question: '条件は？' })).toBeNull();
    expect(mutations).toHaveLength(0);
    expect(controller.state.preview.message).toContain('要旨だけでは試験しません');
  });

  it('uses injected API callbacks, expected versions and canonical readback for mutations', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const mutations = [];
    const api = async (path) => {
      if (path.endsWith('/items/k-1')) return { item: { id: 'k-1', title: '正本', summary: '確定本文', version: '2', content_hash: 'sha256:ok', source: { content_state: 'fetched' } }, canonical_saved: true, graph_saved: true, content_hash: 'sha256:ok' };
      return { state: 'results', records: [] };
    };
    const apiMutation = async (path, init) => {
      mutations.push({ path, init });
      if (path.endsWith('/capture/proposal')) return { state: 'proposed', canonical: false, persisted: false, proposal: { kind: 'decision', title: '候補', summary: '提案', scope: 'project', owner_candidate: 'per-ai' }, evidence: [{ id: 'dec-1', version: '3' }], readback: { state: 'proposal_only' } };
      if (path.endsWith('/drafts')) return { draft_id: 'draft-1', revision: 1 };
      if (path.endsWith('/save')) return { canonical: { id: 'k-1', version: '2' }, expected_version: '2', canonical_content_hash: 'sha256:ok', persistence: { event_saved: true, graph_saved: true, readback_verified: true } };
      return { draft_id: 'draft-1', revision: 2 };
    };
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api, apiMutation, session: { role: 'member' }, resolveDecisionDomain: () => 'knowledge-canonical', autoLoad: false });
    await controller.createDraft({ input_text: '登録したい判断', source: { pointer: 'https://example.test' } });
    expect(mutations[0].path).toBe('/api/projects/proj-1/knowledge/capture/proposal');
    expect(mutations[0].init.body).toEqual({ content: '登録したい判断', source: { pointer: 'https://example.test' } });
    expect(mutations[0].init.body).not.toHaveProperty('actor');
    expect(controller.state.candidate.draft_id).toBeNull();
    expect(controller.state.candidate.proposal_applied).toBe(false);
    expect(controller.state.candidate.candidate.owner_candidate).toBe('per-ai');
    controller.applyProposal();
    await controller.saveCandidate({ type: 'decision', title: '候補', summary: '提案', scope: 'project', applicability: { conditions: '条件A' }, owner_id: null, relations: [] });
    expect(mutations[1].path).toBe('/api/projects/proj-1/knowledge/drafts');
    expect(mutations[1].init.method).toBe('POST');
    expect(mutations[1].init.body).toMatchObject({ kind: 'decision', type: 'decision', title: '候補', content: '登録したい判断', summary: '提案', applicability: { scope: 'project', conditions: '条件A' }, owner_id: null, relations: [], source_pointer: { uri: 'https://example.test' } });
    expect(controller.state.candidate.candidate.applicability).toEqual({ conditions: '条件A' });
    expect(controller.state.candidate.draft_id).toBe('draft-1');
    const commit = await controller.commitCandidate({ type: 'decision', title: '候補', summary: '提案', scope: 'project', selection: 'create' });
    expect(mutations.at(-1).path).toBe('/api/projects/proj-1/knowledge/drafts/draft-1/save');
    expect(mutations.at(-1).init.body.revision).toBe(2);
    expect(mutations.at(-1).init.body.decision_domain).toBe('knowledge-canonical');
    expect(commit.state).toBe('verified');
    expect(controller.state.selected.id).toBe('k-1');
  });

  it('checks the persisted draft after a candidate save conflict without regenerating the proposal', async () => {
    globalThis.document = new FakeDocument();
    const reads = [];
    const mutations = [];
    let patchAttempts = 0;
    const api = async (path) => {
      reads.push(path);
      if (path.endsWith('/drafts/draft-1')) {
        return { draft: { draft_id: 'draft-1', revision: 'd2', content: 'サーバー側の原文', candidate: { title: 'サーバー側のタイトル', summary: 'サーバー側の要旨' } } };
      }
      return { records: [] };
    };
    const apiMutation = async (path, init) => {
      mutations.push({ path, init });
      if (path.endsWith('/drafts/draft-1') && init.method === 'PATCH') {
        patchAttempts += 1;
        if (patchAttempts === 1) throw Object.assign(new Error('version_conflict'), { status: 409, code: 'version_conflict' });
        return { draft_id: 'draft-1', revision: 'd3', candidate: { title: '利用者が編集したタイトル', summary: '利用者が編集した要旨' } };
      }
      if (path.endsWith('/capture/proposal')) throw new Error('proposal regeneration must not run');
      throw new Error(`unexpected mutation: ${path}`);
    };
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api, apiMutation, autoLoad: false });
    controller.state.draft = {
      state: 'candidate', id: 'draft-1', draft_id: 'draft-1', revision: 'd1',
      input_text: '利用者が入力した原文', source: { kind: 'fixture', pointer: 'fixture://knowledge' },
    };
    controller.state.candidate = {
      state: 'candidate', draft_id: 'draft-1', version: 'd1', proposal_applied: true,
      candidate: { type: 'decision', title: '元タイトル', summary: '元要旨', scope: 'project' },
    };
    controller.render();

    const values = { type: 'decision', title: '利用者が編集したタイトル', summary: '利用者が編集した要旨', scope: 'project', selection: 'create' };
    expect((await controller.saveCandidate(values)).state).toBe('conflict');
    expect(mutations).toHaveLength(1);
    expect(controller.state.candidate.candidate).toMatchObject({ title: values.title, summary: values.summary });
    expect(findAll(root, 'button').find((node) => node.textContent === '下書き保存').disabled).toBe(true);
    expect(findAll(root, 'button').find((node) => node.textContent === '確認して正本へ保存').disabled).toBe(true);

    const retry = findAll(root, 'button').find((node) => collectText(node) === '再試行');
    expect(retry).toBeTruthy();
    retry.dispatch('click');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(reads).toContain('/api/projects/proj-1/knowledge/drafts/draft-1');
    expect(mutations).toHaveLength(1);
    expect(controller.state.candidate).toMatchObject({ state: 'conflict', draft_id: 'draft-1', version: 'd2', latest_revision: 'd2' });
    expect(controller.state.candidate.candidate).toMatchObject({ title: values.title, summary: values.summary });
    expect(findAll(root, 'input').find((node) => node.attributes.name === 'title').value).toBe(values.title);
    expect(findAll(root, 'textarea').find((node) => node.attributes.name === 'summary').value).toBe(values.summary);
    expect(findAll(root, 'button').find((node) => node.textContent === '下書き保存').disabled).toBe(false);
    expect(findAll(root, 'button').find((node) => node.textContent === '確認して正本へ保存').disabled).toBe(true);

    expect((await controller.saveCandidate(values)).state).toBe('candidate');
    const patches = mutations.filter((entry) => entry.init.method === 'PATCH');
    expect(patches).toHaveLength(2);
    expect(patches.at(-1).init.body.revision).toBe('d2');
  });

  it('locks candidate save and commit while the conflict draft readback is pending or unavailable', async () => {
    globalThis.document = new FakeDocument();
    const reads = [];
    const mutations = [];
    let resolveReadback;
    const api = async (path) => {
      reads.push(path);
      if (path.endsWith('/drafts/draft-1')) return new Promise((resolve) => { resolveReadback = () => resolve({}); });
      return { records: [] };
    };
    const apiMutation = async (path, init) => {
      mutations.push({ path, init });
      if (path.endsWith('/drafts/draft-1') && init.method === 'PATCH') throw Object.assign(new Error('version_conflict'), { status: 409, code: 'version_conflict' });
      throw new Error(`unexpected mutation: ${path}`);
    };
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api, apiMutation, autoLoad: false });
    controller.state.draft = { state: 'candidate', id: 'draft-1', draft_id: 'draft-1', revision: 'd1', input_text: '原文', source: { kind: 'fixture', pointer: 'fixture://knowledge' } };
    controller.state.candidate = { state: 'candidate', draft_id: 'draft-1', version: 'd1', proposal_applied: true, candidate: { type: 'decision', title: '判断', summary: '本文', scope: 'project' } };
    controller.render();
    const values = { type: 'decision', title: '編集後', summary: '要旨', scope: 'project', selection: 'create' };

    expect((await controller.saveCandidate(values)).state).toBe('conflict');
    const retry = findAll(root, 'button').find((node) => node.textContent === '再試行');
    retry.dispatch('click');
    expect(controller.state.candidate.state).toBe('saving');
    expect(findAll(root, 'button').find((node) => node.textContent === '下書き保存').disabled).toBe(true);
    expect(findAll(root, 'button').find((node) => node.textContent === '確認して正本へ保存').disabled).toBe(true);
    const editableControls = [...findAll(root, 'input'), ...findAll(root, 'textarea')];
    for (const name of ['input_text', 'source_pointer', 'source_kind', 'title', 'summary']) {
      expect(editableControls.find((node) => node.attributes.name === name).disabled).toBe(true);
    }
    retry.dispatch('click');
    expect(reads.filter((path) => path.endsWith('/drafts/draft-1'))).toHaveLength(1);
    resolveReadback();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(controller.state.candidate.candidate_readback_pending).toBe(true);
    expect(findAll(root, 'button').find((node) => node.textContent === '下書き保存').disabled).toBe(true);
    expect(findAll(root, 'button').find((node) => node.textContent === '確認して正本へ保存').disabled).toBe(true);
    expect(mutations).toHaveLength(1);
  });

  it('keeps local candidate edits and all mutation controls locked when conflict readback is unavailable', async () => {
    globalThis.document = new FakeDocument();
    const reads = [];
    const mutations = [];
    const api = async (path) => {
      reads.push(path);
      if (path.endsWith('/drafts/draft-1')) throw Object.assign(new Error('upstream_unavailable'), { code: 'upstream_unavailable' });
      return { records: [] };
    };
    const apiMutation = async (path, init) => {
      mutations.push({ path, init });
      if (path.endsWith('/drafts/draft-1') && init.method === 'PATCH') throw Object.assign(new Error('version_conflict'), { status: 409, code: 'version_conflict' });
      throw new Error(`unexpected mutation: ${path}`);
    };
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api, apiMutation, autoLoad: false });
    controller.state.draft = { state: 'candidate', id: 'draft-1', draft_id: 'draft-1', revision: 'd1', input_text: '原文', source: { kind: 'fixture', pointer: 'fixture://knowledge' } };
    controller.state.candidate = { state: 'candidate', draft_id: 'draft-1', version: 'd1', proposal_applied: true, candidate: { type: 'decision', title: '判断', summary: '本文', scope: 'project' } };
    controller.render();
    const values = { type: 'decision', title: '編集後', summary: '要旨', scope: 'project', selection: 'create' };

    expect((await controller.saveCandidate(values)).state).toBe('conflict');
    findAll(root, 'button').find((node) => node.textContent === '再試行').dispatch('click');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(reads).toContain('/api/projects/proj-1/knowledge/drafts/draft-1');
    expect(controller.state.candidate).toMatchObject({ state: 'conflict', candidate_readback_pending: true, version: null, latest_revision: null });
    expect(controller.state.candidate.candidate).toMatchObject({ title: values.title, summary: values.summary });
    expect(controller.state.candidate.message).toContain('最新版を確認できません');
    const editableControls = [...findAll(root, 'input'), ...findAll(root, 'textarea')];
    for (const name of ['input_text', 'source_pointer', 'source_kind', 'title', 'summary']) {
      expect(editableControls.find((node) => node.attributes.name === name).disabled).toBe(true);
    }
    expect(findAll(root, 'button').find((node) => node.textContent === '下書き保存').disabled).toBe(true);
    expect(findAll(root, 'button').find((node) => node.textContent === '確認して正本へ保存').disabled).toBe(true);
    expect(mutations).toHaveLength(1);
  });

  it('prevents duplicate candidate saves while the first PATCH is in flight', async () => {
    globalThis.document = new FakeDocument();
    const mutations = [];
    let resolvePatch;
    const api = async () => ({ records: [] });
    const apiMutation = async (path, init) => {
      mutations.push({ path, init });
      if (path.endsWith('/drafts/draft-1') && init.method === 'PATCH') return new Promise((resolve) => { resolvePatch = () => resolve({ draft_id: 'draft-1', revision: 'd2' }); });
      throw new Error(`unexpected mutation: ${path}`);
    };
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api, apiMutation, autoLoad: false });
    controller.state.draft = { state: 'candidate', id: 'draft-1', draft_id: 'draft-1', revision: 'd1', input_text: '原文', source: { kind: 'fixture', pointer: 'fixture://knowledge' } };
    controller.state.candidate = { state: 'candidate', draft_id: 'draft-1', version: 'd1', proposal_applied: true, candidate: { type: 'decision', title: '判断', summary: '本文', scope: 'project' } };
    controller.render();
    const values = { type: 'decision', title: '編集後', summary: '要旨', scope: 'project', selection: 'create' };
    const firstSave = controller.saveCandidate(values);
    const duplicateSave = controller.saveCandidate(values);
    expect(controller.state.candidate.state).toBe('saving');
    expect(mutations.filter((entry) => entry.init.method === 'PATCH')).toHaveLength(1);
    resolvePatch();
    await firstSave;
    await duplicateSave;
    expect(controller.state.candidate.state).toBe('candidate');
    expect(mutations.filter((entry) => entry.init.method === 'PATCH')).toHaveLength(1);
  });

  it('fails closed when a persisted draft has no revision before save or commit mutation', async () => {
    globalThis.document = new FakeDocument();
    const mutations = [];
    const api = async () => ({ records: [] });
    const apiMutation = async (path, init) => { mutations.push({ path, init }); return { draft_id: 'draft-1', revision: 'd2' }; };
    const root = new FakeElement('div');
    const values = { type: 'decision', title: '編集後', summary: '要旨', scope: 'project', selection: 'create' };
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api, apiMutation, resolveDecisionDomain: () => 'knowledge-canonical', autoLoad: false });
    controller.state.draft = { state: 'candidate', id: 'draft-1', draft_id: 'draft-1', revision: null, input_text: '原文', source: { kind: 'fixture', pointer: 'fixture://knowledge' } };
    controller.state.candidate = { state: 'candidate', draft_id: 'draft-1', version: null, proposal_applied: true, candidate: { type: 'decision', title: '判断', summary: '本文', scope: 'project' } };
    controller.render();

    expect((await controller.saveCandidate(values)).state).toBe('conflict');
    expect(mutations).toHaveLength(0);

    controller.state.candidate = { ...controller.state.candidate, state: 'candidate', candidate_readback_pending: false };
    controller.state.commit = { state: 'idle' };
    expect((await controller.commitCandidate(values)).state).toBe('unknown');
    expect(controller.state.commit.message).toContain('版を確認できない');
    expect(mutations).toHaveLength(0);
  });

  it('reads the latest draft after a PATCH conflict while retaining local input until explicit reapply', async () => {
    globalThis.document = new FakeDocument();
    const reads = [];
    const mutations = [];
    let patchAttempts = 0;
    const api = async (path) => {
      reads.push(path);
      if (path.endsWith('/drafts/draft-1')) return { draft: { draft_id: 'draft-1', revision: 'd2', content: 'サーバー側の最新版' } };
      if (path.endsWith('/items/k-1')) return {
        item: { id: 'k-1', version: 'k2', content_hash: 'sha256:ok', source: { content_state: 'fetched' }, relations: [] },
        canonical_saved: true, graph_saved: true, content_hash: 'sha256:ok',
      };
      return { records: [] };
    };
    const apiMutation = async (path, init) => {
      mutations.push({ path, init });
      if (path.endsWith('/drafts/draft-1') && init.method === 'PATCH') {
        patchAttempts += 1;
        if (patchAttempts === 1) throw Object.assign(new Error('version_conflict'), { status: 409, code: 'version_conflict' });
        return { draft_id: 'draft-1', revision: 'd2' };
      }
      if (path.endsWith('/save')) return {
        canonical: { id: 'k-1', version: 'k2' },
        expected_version: 'k2',
        canonical_content_hash: 'sha256:ok',
        persistence: { event_saved: true, graph_saved: true, readback_verified: true },
      };
      throw new Error(`unexpected mutation: ${path}`);
    };
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api, apiMutation, autoLoad: false, resolveDecisionDomain: () => 'knowledge-canonical' });
    const inputText = '利用者が入力した原文';
    controller.state.draft = { state: 'candidate', id: 'draft-1', draft_id: 'draft-1', revision: 'd1', input_text: inputText, source: { kind: 'fixture', pointer: 'fixture://knowledge' } };
    controller.state.candidate = { state: 'candidate', draft_id: 'draft-1', version: 'd1', proposal_applied: true, candidate: { type: 'decision', title: '判断', summary: '本文', scope: 'project' } };
    const values = { type: 'decision', title: '利用者が編集したタイトル', summary: '利用者が編集した要旨', scope: 'project', selection: 'create' };
    const editedInput = `${inputText} / 編集済み`;
    const editedPointer = 'fixture://knowledge/edited';
    controller.render();
    const captureInput = findAll(root, 'textarea').find((control) => control.attributes.name === 'input_text');
    const sourcePointer = findAll(root, 'input').find((control) => control.attributes.name === 'source_pointer');
    const sourceKind = findAll(root, 'input').find((control) => control.attributes.name === 'source_kind');
    captureInput.value = editedInput;
    captureInput.dispatch('input');
    sourcePointer.value = editedPointer;
    sourcePointer.dispatch('change');
    sourceKind.value = 'fixture';
    sourceKind.dispatch('input');
    expect(controller.state.draft).toMatchObject({ input_text: editedInput, source: { kind: 'fixture', pointer: editedPointer } });

    expect((await controller.commitCandidate(values)).state).toBe('conflict');
    expect(controller.state.commit.pending_draft_update).toMatchObject({ draftId: 'draft-1', latest_revision: null });
    expect(controller.state.draft.input_text).toBe(editedInput);
    expect(controller.state.candidate.candidate).toMatchObject({ title: values.title, summary: values.summary });
    expect(mutations).toHaveLength(1);

    const checked = await controller.retryPendingSave();
    expect(checked).toMatchObject({ state: 'conflict', latest_revision: 'd2' });
    expect(reads).toContain('/api/projects/proj-1/knowledge/drafts/draft-1');
    expect(controller.state.draft.input_text).toBe(editedInput);
    expect(controller.state.candidate.candidate).toMatchObject({ title: values.title, summary: values.summary });
    expect(controller.state.commit.pending_draft_update.latest_draft_metadata).toMatchObject({ draft_id: 'draft-1', revision: 'd2', content: 'サーバー側の最新版' });
    expect(collectText(root)).toContain('確認した最新版');
    expect(collectText(root)).toContain('サーバー側の最新版');
    expect(collectText(root)).toContain('入力中の原文（保持）');
    expect(collectText(root)).toContain(editedInput);
    expect(collectText(root)).toContain(`保持中の出典: 検証用データ / ${editedPointer}`);
    expect(mutations).toHaveLength(1);

    const reapply = findAll(root, 'button').find((node) => collectText(node) === '保持した内容を再適用して保存');
    expect(reapply).toBeTruthy();
    expect(reapply.disabled).toBe(false);
    reapply.dispatch('click');
    reapply.dispatch('click');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const committed = controller.state.commit;
    const patches = mutations.filter((entry) => entry.init.method === 'PATCH');
    expect(patches).toHaveLength(2);
    expect(patches.at(-1).init.body.revision).toBe('d2');
    expect(patches.at(-1).init.body).toMatchObject({
      title: values.title,
      summary: values.summary,
      content: editedInput,
      source_pointer: { uri: editedPointer },
    });
    expect(committed.state).toBe('verified');
    expect(controller.state.draft.input_text).toBe(editedInput);
  });

  it('does not accept a different draft identity as the latest conflict revision', async () => {
    globalThis.document = new FakeDocument();
    const reads = [];
    const mutations = [];
    const api = async (path) => {
      reads.push(path);
      if (path.endsWith('/drafts/draft-1')) return { draft: { draft_id: 'draft-other', revision: 'd9', content: '別の下書き' } };
      return { records: [] };
    };
    const apiMutation = async (path, init) => {
      mutations.push({ path, init });
      if (path.endsWith('/drafts/draft-1') && init.method === 'PATCH') throw Object.assign(new Error('version_conflict'), { status: 409, code: 'version_conflict' });
      throw new Error(`unexpected mutation: ${path}`);
    };
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api, apiMutation, autoLoad: false, resolveDecisionDomain: () => 'knowledge-canonical' });
    controller.state.draft = { state: 'candidate', id: 'draft-1', draft_id: 'draft-1', revision: 'd1', input_text: '保持する本文', source: { kind: 'fixture', pointer: 'fixture://knowledge' } };
    controller.state.candidate = { state: 'candidate', draft_id: 'draft-1', version: 'd1', proposal_applied: true, candidate: { type: 'decision', title: '判断', summary: '本文', scope: 'project' } };

    expect((await controller.commitCandidate({ type: 'decision', title: '判断', summary: '本文', scope: 'project', selection: 'create' })).state).toBe('conflict');
    const checked = await controller.retryPendingSave();
    expect(checked).toMatchObject({ state: 'conflict', latest_revision: null });
    expect(checked.pending_draft_update).toMatchObject({ draftId: 'draft-1', latest_revision: null, latest_draft_metadata: null });
    expect(reads).toContain('/api/projects/proj-1/knowledge/drafts/draft-1');
    expect(mutations).toHaveLength(1);
    expect(collectText(root)).toContain('下書きの対象を確認できません');
    expect(collectText(root)).not.toContain('最新版: 版 d9');
  });

  it('does not render reapply when the same-draft readback revision is blank', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderCommitState(root, {
      state: 'conflict',
      pending_draft_update: {
        draftId: 'draft-1',
        latest_revision: '',
        latest_draft_metadata: { draft_id: 'draft-1', revision: '', content: '最新版' },
        local_input_text: '保持する入力',
      },
    }, { onReapply() {} });
    expect(findAll(root, 'button').find((node) => collectText(node) === '保持した内容を再適用して保存')).toBeUndefined();
  });

  it('preserves reuse selection and canonical fields through explicit conflict reapply', async () => {
    globalThis.document = new FakeDocument();
    const reads = [];
    const mutations = [];
    let patchAttempts = 0;
    const api = async (path) => {
      reads.push(path);
      if (path.endsWith('/drafts/draft-reuse')) return { draft: { draft_id: 'draft-reuse', revision: 'r2', content: 'サーバー側の最新版' } };
      if (path.endsWith('/items/k-existing')) return {
        item: { id: 'k-existing', version: 'k5', content: '再利用した本文', content_hash: 'sha256:reuse', source: { state: 'fetched', kind: 'fixture', pointer: 'fixture://reuse' }, relations: [] },
        canonical_saved: true,
        graph_saved: true,
        canonical_content_hash: 'sha256:reuse',
      };
      return { records: [] };
    };
    const apiMutation = async (path, init) => {
      mutations.push({ path, init });
      if (path.endsWith('/drafts/draft-reuse') && init.method === 'PATCH') {
        patchAttempts += 1;
        if (patchAttempts === 1) throw Object.assign(new Error('version_conflict'), { status: 409, code: 'version_conflict' });
        return { draft_id: 'draft-reuse', revision: 'r2' };
      }
      if (path.endsWith('/reuse')) return {
        canonical: { id: 'k-existing', version: 'k5' },
        expected_version: 'k5',
        canonical_content_hash: 'sha256:reuse',
        persistence: { event_saved: true, graph_saved: true, readback_verified: true },
      };
      throw new Error(`unexpected mutation: ${path}`);
    };
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api, apiMutation, autoLoad: false, resolveDecisionDomain: () => 'knowledge-canonical' });
    controller.state.draft = { state: 'candidate', id: 'draft-reuse', draft_id: 'draft-reuse', revision: 'r1', input_text: '保持する本文', source: { kind: 'fixture', pointer: 'fixture://reuse' } };
    controller.state.candidate = { state: 'candidate', draft_id: 'draft-reuse', version: 'r1', proposal_applied: true, candidate: { type: 'decision', title: '元タイトル', summary: '元要旨', scope: 'project' } };
    controller.render();
    const values = {
      type: 'decision', title: '保持するタイトル', summary: '保持する要旨', scope: 'project', selection: 'reuse',
      canonical_id: 'k-existing', canonical_version: 'k4', decision_domain: 'knowledge-canonical',
    };

    expect((await controller.commitCandidate(values)).state).toBe('conflict');
    expect((await controller.retryPendingSave()).latest_revision).toBe('r2');
    const reapply = findAll(root, 'button').find((node) => collectText(node) === '保持した内容を再適用して保存');
    expect(reapply).toBeTruthy();
    reapply.dispatch('click');
    await new Promise((resolve) => setTimeout(resolve, 0));

    const patches = mutations.filter((entry) => entry.init.method === 'PATCH');
    const reuse = mutations.find((entry) => entry.path.endsWith('/reuse'));
    expect(patches).toHaveLength(2);
    expect(patches.at(-1).init.body).toMatchObject({ title: values.title, summary: values.summary, revision: 'r2' });
    expect(reuse).toBeTruthy();
    expect(reuse.init.body).toEqual({ revision: 'r2', decision_domain: values.decision_domain, canonical_id: values.canonical_id, expected_version: values.canonical_version });
    expect(controller.state.commit).toMatchObject({ state: 'verified', action: 'reuse', item_id: 'k-existing' });
    expect(reads).toContain('/api/projects/proj-1/knowledge/items/k-existing');
  });

  it('keeps capture source kind and pointer in the proposal request', async () => {
    globalThis.document = new FakeDocument();
    const mutations = [];
    const controller = createKnowledgeOutcomeController({
      root: new FakeElement('div'), project: { code: 'proj-1' }, autoLoad: false,
      api: async () => ({}),
      apiMutation: async (path, init) => { mutations.push({ path, init }); return { state: 'proposed', proposal: {} }; },
    });
    await controller.createDraft({ input_text: '判断', source: { kind: 'url', pointer: 'https://example.test/source' } });
    expect(mutations[0].init.body).toEqual({ content: '判断', source: { kind: 'url', pointer: 'https://example.test/source' } });
  });

  it('converts ontology relation meaning and target ids into backend relation objects', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    let submitted;
    renderCandidateReview(root, {
      state: 'candidate', proposal_applied: true, selection: 'create', decision_domains: ['knowledge-canonical'],
      input_text: '原文', candidate: { type: 'decision', title: '判断', summary: '本文', scope: 'project', decision_domain: 'knowledge-canonical' },
    }, { onCommit: (value) => { submitted = value; } });
    const controls = findAll(root, 'input');
    const relationTargets = controls.find((input) => input.attributes.name === 'relations');
    const selects = findAll(root, 'select');
    selects.find((select) => select.attributes.name === 'relation_type').value = 'references';
    relationTargets.value = 'k-1, k-2';
    findAll(root, 'button').find((button) => button.textContent === '確認して正本へ保存').dispatch('click');
    expect(submitted.relations).toEqual([
      { relation: 'references', to_id: 'k-1' },
      { relation: 'references', to_id: 'k-2' },
    ]);
  });

  it('routes reuse to the reuse endpoint with canonical id and verifies relation readback', async () => {
    globalThis.document = new FakeDocument();
    const mutations = [];
    const api = async (path) => path.endsWith('/items/k-1') ? {
      item: { id: 'k-1', version: '2', content_hash: 'sha256:ok', source: { content_state: 'fetched' }, relations: [
        { from_id: 'k-1', relation: 'references', to_id: 'k-source', payload: { section: 'intro' } },
        { from_id: 'k-1', relation: 'belongs_to_project', to_id: 'proj-1' },
      ] },
      canonical_saved: true, graph_saved: true, content_hash: 'sha256:ok',
    } : {};
    const apiMutation = async (path, init) => {
      mutations.push({ path, init });
      if (path.endsWith('/reuse')) return { canonical: { id: 'k-1', version: '2' }, expected_version: '2', canonical_content_hash: 'sha256:ok', persistence: { graph_saved: true, readback_verified: true } };
      return { draft_id: 'draft-1', revision: '2' };
    };
    const controller = createKnowledgeOutcomeController({ root: new FakeElement('div'), project: { code: 'proj-1' }, api, apiMutation, autoLoad: false, resolveDecisionDomain: () => 'knowledge-canonical' });
    controller.state.draft = { id: 'draft-1', revision: '1', input_text: '判断' };
    controller.state.candidate = { draft_id: 'draft-1', version: '1', proposal_applied: true, candidate: {} };
    const result = await controller.commitCandidate({ title: '判断', summary: '本文', scope: 'project', selection: 'reuse', canonical_id: 'k-1', canonical_version: '2', relations: [{ relation: 'references', to_id: 'k-source', payload: { section: 'intro' } }] });
    expect(mutations.at(-1).path).toBe('/api/projects/proj-1/knowledge/drafts/draft-1/reuse');
    expect(mutations.at(-1).init.body.canonical_id).toBe('k-1');
    expect(mutations.at(-1).init.body.expected_version).toBe('2');
    expect(result).toMatchObject({ state: 'verified', relations_match: true });
  });

  it('keeps a canonical save unverified when relation readback differs', async () => {
    globalThis.document = new FakeDocument();
    const api = async () => ({ item: { id: 'k-1', version: '2', content_hash: 'sha256:ok', source: { content_state: 'fetched' }, relations: [] }, canonical_saved: true, graph_saved: true, content_hash: 'sha256:ok' });
    const apiMutation = async (path) => path.endsWith('/save')
      ? { canonical: { id: 'k-1', version: '2' }, expected_version: '2', canonical_content_hash: 'sha256:ok', persistence: { event_saved: true, graph_saved: true, readback_verified: true } }
      : { draft_id: 'draft-1', revision: '2' };
    const controller = createKnowledgeOutcomeController({ root: new FakeElement('div'), project: { code: 'proj-1' }, api, apiMutation, autoLoad: false, resolveDecisionDomain: () => 'knowledge-canonical' });
    controller.state.draft = { id: 'draft-1', revision: '1', input_text: '判断' };
    controller.state.candidate = { draft_id: 'draft-1', version: '1', proposal_applied: true, candidate: {} };
    const result = await controller.commitCandidate({ title: '判断', summary: '本文', scope: 'project', selection: 'create', relations: [{ relation: 'references', to_id: 'k-source' }] });
    expect(result).toMatchObject({ state: 'saved_unverified', relations_match: false });
  });

  it('sends and renders sample answers separately from generated answers', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const mutations = [];
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, autoLoad: false, api: async () => ({}), apiMutation: async (path, init) => { mutations.push({ path, init }); return { isolated: true, answer: '生成回答', sample_answer: '比較回答' }; } });
    controller.state.draft = { id: 'draft-1', revision: '1', content: '判断本文' };
    controller.state.candidate = { draft_id: 'draft-1', version: '1', candidate: { title: '判断', content: '判断本文' } };
    await controller.runPreview({ question: '質問', sample_answer: '比較回答' });
    expect(mutations[0].init.body.sample_answer).toBe('比較回答');
    expect(collectText(root)).toContain('比較用の回答（実行結果とは別）');
    expect(collectText(root)).toContain('比較回答');
  });

  it('resumes a saved draft by ID and preserves its exact revision after reload', async () => {
    globalThis.document = new FakeDocument();
    const calls = [];
    const controller = createKnowledgeOutcomeController({
      root: new FakeElement('div'), project: { code: 'proj-1' }, autoLoad: false,
      api: async (path) => { calls.push(path); return { draft_id: 'draft-7', revision: 'r3', title: '保存済み判断', content: '元の入力', summary: '要旨' }; },
      apiMutation: async () => ({}),
    });
    await controller.resumeDraft('draft-7');
    expect(calls).toEqual(['/api/projects/proj-1/knowledge/drafts/draft-7']);
    expect(controller.state.draft).toMatchObject({ draft_id: 'draft-7', revision: 'r3', input_text: '元の入力' });
    expect(controller.state.candidate).toMatchObject({ draft_id: 'draft-7', version: 'r3', proposal_applied: true });
  });

  it('discards a saved draft with its revision and clears input only after success', async () => {
    globalThis.document = new FakeDocument();
    const mutations = [];
    const controller = createKnowledgeOutcomeController({ root: new FakeElement('div'), project: { code: 'proj-1' }, api: async () => ({}), apiMutation: async (path, init) => { mutations.push({ path, init }); return { status: 'discarded', revision: 'r4' }; }, autoLoad: false });
    controller.state.draft = { state: 'candidate', draft_id: 'draft-7', revision: 'r3', input_text: '元の入力' };
    controller.state.candidate = { state: 'candidate', draft_id: 'draft-7', version: 'r3', candidate: { title: '判断' } };
    await controller.discardDraft();
    expect(mutations[0]).toMatchObject({ path: '/api/projects/proj-1/knowledge/drafts/draft-7/discard', init: { method: 'POST', body: { revision: 'r3' } } });
    expect(controller.state.draft.input_text).toBe('');
    expect(controller.state.candidate.state).toBe('idle');
  });

  it('shows a project-bound resume link after save and resumes it without mutating', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const reads = []; const mutations = [];
    const location = { href: 'https://brainbase.example/app?view=outcomes' };
    const controller = createKnowledgeOutcomeController({
      root, project: { code: 'proj-1' }, location, autoLoad: false,
      api: async (path) => { reads.push(path); return { draft_id: 'draft-link', revision: 'r8', content: '再開本文', title: '再開判断' }; },
      apiMutation: async (...args) => { mutations.push(args); return { draft_id: 'draft-link', revision: 'r8' }; },
    });
    controller.state.draft = { state: 'candidate', input_text: '保存本文' };
    controller.state.candidate = { state: 'candidate', proposal_applied: true, candidate: { title: '判断' } };
    await controller.saveCandidate({ title: '判断', summary: '要旨' });
    expect(controller.state.draft.resume_url).toBe('https://brainbase.example/app?view=outcomes&knowledge_project=proj-1&knowledge_draft=draft-link');
    expect(collectText(root)).toContain('この下書きの再開リンク');

    createKnowledgeOutcomeController({
      root: new FakeElement('div'), project: { code: 'proj-1' },
      location: { href: controller.state.draft.resume_url }, autoLoad: false,
      api: async (path) => { reads.push(path); return { draft_id: 'draft-link', revision: 'r8', content: '再開本文' }; },
      apiMutation: async (...args) => { mutations.push(args); },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reads.at(-1)).toBe('/api/projects/proj-1/knowledge/drafts/draft-link');
    expect(mutations).toHaveLength(1);
  });

  it.each([
    [403, 'permission_denied', 'permission_denied'],
    [404, 'knowledge_draft_not_found', 'unknown'],
  ])('keeps current input when resume GET returns %s', async (status, code, expectedState) => {
    globalThis.document = new FakeDocument();
    const controller = createKnowledgeOutcomeController({
      root: new FakeElement('div'), project: { code: 'proj-1' }, autoLoad: false,
      api: async () => { throw Object.assign(new Error(code), { status, code }); },
      apiMutation: async () => { throw new Error('mutation must not run'); },
    });
    controller.state.draft = { state: 'idle', input_text: '消してはいけない本文', resume_id: 'draft-missing' };
    await controller.resumeDraft('draft-missing');
    expect(controller.state.draft).toMatchObject({ state: expectedState, input_text: '消してはいけない本文', resume_id: 'draft-missing' });
  });

  it('keeps saved draft input and revision when discard conflicts', async () => {
    globalThis.document = new FakeDocument();
    const conflict = Object.assign(new Error('knowledge_draft_revision_conflict'), { status: 409, code: 'knowledge_draft_revision_conflict' });
    const controller = createKnowledgeOutcomeController({ root: new FakeElement('div'), project: { code: 'proj-1' }, api: async () => ({}), apiMutation: async () => { throw conflict; }, autoLoad: false });
    controller.state.draft = { state: 'candidate', draft_id: 'draft-7', revision: 'r3', input_text: '消してはいけない入力' };
    controller.state.candidate = { state: 'candidate', draft_id: 'draft-7', version: 'r3', candidate: { title: '判断' } };
    await controller.discardDraft();
    expect(controller.state.draft).toMatchObject({ state: 'conflict', draft_id: 'draft-7', revision: 'r3', input_text: '消してはいけない入力' });
    expect(controller.state.candidate.draft_id).toBe('draft-7');
  });

  it('keeps an older or pointer-only canonical readback unverified', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    let mode = 'old';
    const api = async (path) => path.endsWith('/items/k-1') ? {
      item: { id: 'k-1', version: mode === 'old' ? 'v1' : 'v2', content_hash: 'sha256:ok', source: { content_state: mode === 'old' ? 'fetched' : 'pointer_only' } },
      canonical_saved: true, graph_saved: true, content_hash: 'sha256:ok',
    } : { records: [] };
    const apiMutation = async (path) => path.endsWith('/capture/proposal')
      ? { state: 'proposed', proposal: { kind: 'decision', title: '判断', summary: '本文', scope: 'project' } }
      : path.endsWith('/drafts') ? { draft_id: 'draft-1', revision: 'd1' }
        : path.endsWith('/save') ? { canonical: { id: 'k-1', version: 'v2' }, expected_version: 'v2', canonical_content_hash: 'sha256:ok', persistence: { event_saved: true, graph_saved: true, readback_verified: true } } : { draft_id: 'draft-1', revision: 'd2' };
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api, apiMutation, resolveDecisionDomain: () => 'knowledge-canonical', autoLoad: false });
    await controller.createDraft({ input_text: '登録' });
    controller.applyProposal();
    await controller.saveCandidate({ title: '判断', summary: '本文', scope: 'project' });
    expect((await controller.commitCandidate({ title: '判断', summary: '本文' })).state).toBe('saved_unverified');
    mode = 'pointer';
    expect((await controller.readbackCommit()).state).toBe('saved_unverified');
  });

  it('retries a partial save with the same body and key without patching the draft again', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const mutations = [];
    let saveAttempts = 0;
    const api = async (path) => path.endsWith('/items/k-1') ? {
      item: { id: 'k-1', version: 'v1', content_hash: 'sha256:ok', source: { content_state: 'fetched' } },
      canonical_saved: true, graph_saved: true, content_hash: 'sha256:ok',
    } : { records: [] };
    const apiMutation = async (path, init) => {
      mutations.push({ path, init });
      if (path.endsWith('/capture/proposal')) return { state: 'proposed', proposal: { kind: 'decision', title: '判断', summary: '本文', scope: 'project' } };
      if (path.endsWith('/drafts')) return { draft_id: 'draft-1', revision: 'd1' };
      if (path.endsWith('/save')) {
        saveAttempts += 1;
        if (saveAttempts === 1) throw Object.assign(new Error('upstream_unavailable'), { code: 'upstream_unavailable' });
        return { canonical: { id: 'k-1', version: 'v1' }, expected_version: 'v1', canonical_content_hash: 'sha256:ok', persistence: { event_saved: true, graph_saved: true, readback_verified: true } };
      }
      return { draft_id: 'draft-1', revision: 'd2' };
    };
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api, apiMutation, resolveDecisionDomain: () => 'knowledge-canonical', autoLoad: false });
    await controller.createDraft({ input_text: '登録' });
    controller.applyProposal();
    await controller.saveCandidate({ title: '判断', summary: '本文', scope: 'project' });
    expect((await controller.commitCandidate({ title: '判断', summary: '本文' })).state).toBe('error_retryable');
    const firstSave = mutations.find((entry) => entry.path.endsWith('/save'));
    expect((await controller.retryPendingSave()).state).toBe('verified');
    const saves = mutations.filter((entry) => entry.path.endsWith('/save'));
    const patches = mutations.filter((entry) => entry.init.method === 'PATCH');
    expect(saves).toHaveLength(2);
    expect(patches).toHaveLength(1);
    expect(saves[1].init.key).toBe(firstSave.init.key);
    expect(saves[1].init.body).toEqual(firstSave.init.body);
  });

  describe('a draft whose save stopped partway, opened again after a page reload', () => {
    const CONTINUE = '保存を続ける';
    const STOPPED = '保存が途中で止まっています';
    const DRAFT_PATH = '/api/projects/proj-1/knowledge/drafts/draft-1';
    const savingDraft = (overrides = {}) => ({
      draft_id: 'draft-1', project_code: 'proj-1', kind: 'decision', title: '止まった判断', summary: '止まった要旨', content: '止まった本文',
      applicability: { scope: 'project' }, relations: [{ relation: 'related_to', to_id: 'k-9' }], revision: 2, status: 'saving',
      save_idempotency_key: 'stored-key-1', save_decision_domain: 'stored-domain', ...overrides,
    });
    const savedPayload = { canonical: { id: 'k-1', version: '2' }, expected_version: '2', canonical_content_hash: 'sha256:ok', persistence: { event_saved: true, graph_saved: true, readback_verified: true } };
    const apiError = (status, code) => Object.assign(new Error(code), { status, payload: { error: { code } } });
    const button = (root, label) => findAll(root, 'button').find((entry) => entry.textContent === label);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    // Synthetic API with the save contract of the organization service: a
    // stopped draft refuses updates and accepts only its stored key and domain.
    async function reload({ draft = savingDraft(), onSave = () => savedPayload, ...options } = {}) {
      globalThis.document = new FakeDocument();
      const root = new FakeElement('div');
      const requests = [];
      const committed = [];
      const controller = createKnowledgeOutcomeController({
        root, project: { code: 'proj-1' }, autoLoad: false,
        location: { href: 'https://brainbase.example/app?knowledge_project=proj-1&knowledge_draft=draft-1' },
        resolveDecisionDomain: () => 'another-domain',
        onCommitted: (result) => committed.push(result),
        api: async (path) => {
          requests.push({ method: 'GET', path });
          if (path.endsWith('/items/k-1')) return { item: { id: 'k-1', version: '2', content_hash: 'sha256:ok', source: { content_state: 'fetched' }, relations: [{ relation: 'related_to', to_id: 'k-9' }] }, canonical_saved: true, graph_saved: true, content_hash: 'sha256:ok' };
          return typeof draft === 'function' ? draft() : draft;
        },
        apiMutation: async (path, init) => {
          requests.push({ method: init.method, path, body: init.body, key: init.key });
          if (init.method === 'PATCH') throw apiError(409, 'knowledge_draft_not_editable');
          if (init.key !== 'stored-key-1') throw apiError(409, 'knowledge_save_in_progress');
          return onSave();
        },
        ...options,
      });
      await settle();
      return { root, requests, committed, controller };
    }

    it('sends only the stored save, once, when the user presses continue and then reads the canonical back', async () => {
      const { root, requests, committed, controller } = await reload();
      expect(requests).toEqual([{ method: 'GET', path: DRAFT_PATH }]);
      expect(collectText(root)).toContain(STOPPED);
      expect(collectText(root)).not.toContain('stored-key-1');

      const press = button(root, CONTINUE);
      press.dispatch('click');
      press.dispatch('click');
      expect(button(root, CONTINUE).disabled).toBe(true);
      await settle();

      expect(requests).toEqual([
        { method: 'GET', path: DRAFT_PATH },
        { method: 'POST', path: `${DRAFT_PATH}/save`, body: { revision: 2, decision_domain: 'stored-domain' }, key: 'stored-key-1' },
        { method: 'GET', path: '/api/projects/proj-1/knowledge/items/k-1' },
      ]);
      expect(controller.state.commit).toMatchObject({ state: 'verified', item_id: 'k-1' });
      expect(committed).toHaveLength(1);
      expect(collectText(root)).not.toContain(STOPPED);
      expect(button(root, CONTINUE)).toBeUndefined();
    });

    it('replaces the normal actions and locks every editor so that no edit can be dropped', async () => {
      const { root, requests, controller } = await reload();
      for (const form of findAll(root, 'form').filter((entry) => ['knowledge-capture-form', 'knowledge-review-form'].includes(entry.className))) expect(collectText(form)).toContain(STOPPED);
      for (const label of ['入力欄へ反映済み', '下書き保存', '確認して正本へ保存']) expect(button(root, label)).toBeUndefined();
      expect(button(root, CONTINUE).disabled).toBe(false);
      const forms = findAll(root, 'form').filter((form) => ['knowledge-capture-form', 'knowledge-review-form'].includes(form.className));
      const editors = forms.flatMap((form) => ['input', 'textarea', 'select'].flatMap((tag) => findAll(form, tag)))
        .filter((entry) => ['input_text', 'source_pointer', 'source_kind', 'type', 'title', 'summary', 'scope', 'decision_domain', 'owner_id', 'applicability', 'relation_type', 'relations', 'selection', 'canonical_id', 'canonical_version'].includes(entry.attributes.name));
      expect(editors).toHaveLength(16);
      expect(editors.every((entry) => entry.disabled)).toBe(true);
      expect(editors.find((entry) => entry.attributes.name === 'decision_domain').value).toBe('stored-domain');
      expect(editors.find((entry) => entry.attributes.value === 'create').checked).toBe(true);
      for (const label of ['AIで整理', '入力を破棄']) expect(button(root, label).disabled).toBe(true);
      expect(button(root, '下書きを再開').disabled).toBe(false);

      await controller.saveCandidate({ title: '別の題名' });
      await controller.commitCandidate({ title: '別の題名' });
      expect(requests).toHaveLength(1);
      expect(controller.state.candidate.title).toBe('止まった判断');
    });

    it.each([
      [403, 'permission_denied', 'permission_denied'],
      [409, 'knowledge_save_in_progress', 'conflict'],
      [500, 'internal_error', 'error_retryable'],
      [null, null, 'error_retryable'],
    ])('keeps the draft and resends the same save after a %s failure', async (status, code, expected) => {
      let fail = true;
      const { root, requests, controller } = await reload({ onSave: () => {
        if (!fail) return savedPayload;
        fail = false;
        throw status ? apiError(status, code) : new TypeError('Failed to fetch');
      } });
      button(root, CONTINUE).dispatch('click');
      await settle();
      expect(controller.state.commit.state).toBe(expected);
      expect(controller.state.draft).toMatchObject({ draft_id: 'draft-1', revision: 2, input_text: '止まった本文' });
      expect(controller.state.candidate).toMatchObject({ draft_id: 'draft-1', title: '止まった判断', summary: '止まった要旨' });
      expect(collectText(root)).toContain(STOPPED);
      expect(collectText(root)).not.toContain('stored-key-1');

      button(root, CONTINUE).dispatch('click');
      await settle();
      const sent = requests.filter((entry) => entry.method !== 'GET');
      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual(sent[0]);
      expect(controller.state.commit.state).toBe('verified');
    });

    it('sends one save when the existing retry action is pressed twice', async () => {
      let fail = true;
      const { root, requests, controller } = await reload({ onSave: () => {
        if (!fail) return savedPayload;
        fail = false;
        throw apiError(500, 'internal_error');
      } });
      button(root, CONTINUE).dispatch('click');
      await settle();
      const retry = button(findAll(root, 'section').find((entry) => entry.className.startsWith('knowledge-commit-state')), '再試行');
      retry.dispatch('click');
      retry.dispatch('click');
      await settle();
      expect(requests.filter((entry) => entry.method === 'POST')).toHaveLength(2);
      expect(controller.state.commit.state).toBe('verified');
    });

    it.each([
      ['key', { save_idempotency_key: null }],
      ['blank key', { save_idempotency_key: '  ' }],
      ['domain', { save_decision_domain: undefined }],
      ['revision', { revision: null }],
    ])('never sends without a readable %s and offers to read the draft again', async (_name, missing) => {
      let current = savingDraft(missing);
      const { root, requests, controller } = await reload({ draft: () => current });
      expect(button(root, CONTINUE)).toBeUndefined();
      expect(button(root, '下書き保存')).toBeUndefined();
      expect(controller.state.candidate.state).toBe('error_retryable');
      expect(controller.state.draft.input_text).toBe('止まった本文');
      await controller.continueStoppedSave();
      expect(requests).toEqual([{ method: 'GET', path: DRAFT_PATH }]);

      current = savingDraft();
      button(root, '再試行').dispatch('click');
      await settle();
      expect(requests.every((entry) => entry.method === 'GET')).toBe(true);
      expect(button(root, CONTINUE).disabled).toBe(false);
    });

    it('does not send the old draft while another draft is being read', async () => {
      let release;
      let reads = 0;
      const { root, requests, controller } = await reload({ draft: () => {
        reads += 1;
        return reads === 1 ? savingDraft() : new Promise((resolve) => { release = () => resolve({ draft_id: 'draft-2', revision: 1, status: 'draft', title: '普通の下書き', content: '普通の本文' }); });
      } });
      const stale = button(root, CONTINUE);
      const resumed = controller.resumeDraft('draft-2');
      expect(button(root, CONTINUE).disabled).toBe(true);
      stale.dispatch('click');
      release();
      await resumed;
      expect(requests.every((entry) => entry.method === 'GET')).toBe(true);
      expect(button(root, CONTINUE)).toBeUndefined();
      expect(button(root, '下書き保存').disabled).toBe(false);
      expect(button(root, '確認して正本へ保存').disabled).toBe(false);
    });

    it('still updates and then saves an ordinary draft with a new key', async () => {
      const { root, requests } = await reload({
        draft: savingDraft({ status: 'draft', save_idempotency_key: null, save_decision_domain: null }),
        apiMutation: async (path, init) => { requests.push({ method: init.method, path, key: init.key }); return init.method === 'PATCH' ? savingDraft({ status: 'draft', revision: 3 }) : savedPayload; },
      });
      expect(button(root, CONTINUE)).toBeUndefined();
      findAll(root, 'input').find((entry) => entry.attributes.value === 'create').checked = true;
      // The draft does not keep its scope, so it is chosen again before the canonical save.
      const reviewForm = findAll(root, 'form').find((entry) => entry.className === 'knowledge-review-form');
      findAll(reviewForm, 'select').find((entry) => entry.attributes.name === 'scope').value = 'project';
      button(root, '確認して正本へ保存').dispatch('click');
      await settle();
      const sent = requests.filter((entry) => entry.method !== 'GET');
      expect(sent.map((entry) => [entry.method, entry.path])).toEqual([['PATCH', DRAFT_PATH], ['POST', `${DRAFT_PATH}/save`]]);
      expect(sent[1].key).not.toBe('stored-key-1');
    });
  });

  it('keeps the patched revision and prevents a second commit while retry or verified state owns the save', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const mutations = [];
    let failSave = true;
    const api = async (path) => path.endsWith('/items/k-1') ? {
      item: { id: 'k-1', version: 'k2', content_hash: 'sha256:ok', source: { content_state: 'fetched' } },
      canonical_saved: true, graph_saved: true, content_hash: 'sha256:ok',
    } : { records: [] };
    const apiMutation = async (path, init) => {
      mutations.push({ path, init });
      if (path.endsWith('/capture/proposal')) return { state: 'proposed', proposal: { kind: 'decision', title: '判断', summary: '本文', scope: 'project' } };
      if (path.endsWith('/drafts')) return { draft_id: 'draft-1', revision: 'd1' };
      if (path.endsWith('/save')) {
        if (failSave) { failSave = false; throw Object.assign(new Error('temporary'), { code: 'upstream_unavailable' }); }
        return { canonical: { id: 'k-1', version: 'k2' }, expected_version: 'k2', canonical_content_hash: 'sha256:ok', persistence: { event_saved: true, graph_saved: true, readback_verified: true } };
      }
      return { draft_id: 'draft-1', revision: 'd2', candidate: { title: '判断', summary: '本文' } };
    };
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api, apiMutation, resolveDecisionDomain: () => 'knowledge-canonical', autoLoad: false });
    await controller.createDraft({ input_text: '登録' });
    const values = { title: '判断', summary: '本文' };
    controller.applyProposal();
    await controller.saveCandidate({ ...values, scope: 'project' });
    expect((await controller.commitCandidate(values)).state).toBe('error_retryable');
    expect(controller.state.candidate.version).toBe('d2');
    expect(controller.state.draft.revision).toBe('d2');
    const countAfterFailure = mutations.length;
    expect((await controller.commitCandidate(values)).state).toBe('error_retryable');
    expect(mutations).toHaveLength(countAfterFailure);
    expect((await controller.retryPendingSave()).state).toBe('verified');
    const countAfterVerified = mutations.length;
    expect((await controller.commitCandidate(values)).state).toBe('verified');
    expect(mutations).toHaveLength(countAfterVerified);
  });

  it('keeps a revision unverified when the exact returned revision content is not read back', async () => {
    globalThis.document = new FakeDocument();
    const controller = createKnowledgeOutcomeController({
      project: { code: 'project-1' },
      root: new FakeElement('div'),
      session: { role: 'owner' },
      apiMutation: async () => ({ record: { id: 'k-1', version: 'v2', title: '判断', summary: '更新要旨', content: '更新本文', scope: 'project', owner: 'person-1', canonical_content_hash: 'sha256:v2' } }),
      api: async () => ({ item: { id: 'k-1', version: 'v2', title: '判断', summary: '更新要旨', content: '別の本文', scope: 'project', owner: 'person-1', canonical_content_hash: 'sha256:v2' } }),
      autoLoad: false,
    });
    controller.state.selected = normalizeKnowledgeItem({ id: 'k-1', version: 'v1', title: '判断', summary: '旧本文' });
    const result = await controller.reviseItem({ content: '更新本文', reason: '更新', expected_version: 'v1' });
    expect(result.state).toBe('saved_unverified');
    expect(result.expected_version).toBe('v2');
  });

  it('sends lifecycle scope, owner and validity fields and verifies their exact readback', async () => {
    globalThis.document = new FakeDocument();
    let sent;
    const revised = { id: 'k-1', version: 'v2', title: '判断', summary: '更新要旨', content: '更新本文', scope: 'organization', owner_person_id: 'person-2',
      lifecycle: { status: 'active', effective_at: '2026-09-18T00:00:00.000Z', expires_at: '2026-10-01T00:00:00.000Z' }, canonical_content_hash: 'sha256:v2' };
    const controller = createKnowledgeOutcomeController({
      project: { code: 'project-1' }, root: new FakeElement('div'), session: { role: 'owner' },
      apiMutation: async (_path, request) => { sent = request.body; return { record: revised }; },
      api: async () => ({ item: revised }), autoLoad: false,
    });
    controller.state.selected = normalizeKnowledgeItem({ id: 'k-1', version: 'v1', title: '判断', summary: '旧本文', scope: 'project', owner_person_id: 'person-1' });
    const result = await controller.reviseItem({ title: '判断', content: '更新本文', reason: '適用範囲変更', expected_version: 'v1',
      scope: 'organization', owner_person_id: 'person-2', effective_at: '2026-09-18T00:00:00.000Z', expires_at: '2026-10-01T00:00:00.000Z' });
    expect(sent).toMatchObject({ content: '更新本文', scope: 'organization', owner_person_id: 'person-2', effective_at: '2026-09-18T00:00:00.000Z', expires_at: '2026-10-01T00:00:00.000Z' });
    expect(result.state).toBe('verified');
    expect(result.item.owner).toBe('person-2');
  });

  it('keeps all revision inputs after a retryable save failure and clears them after success', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    let fail = true;
    const revised = { id: 'k-1', version: 'v2', title: '変更後', content: '変更後の全文', scope: 'organization', owner_person_id: 'person-2', lifecycle: { effective_at: '2026-09-20T00:00:00.000Z', expires_at: null }, canonical_content_hash: 'sha256:v2' };
    const controller = createKnowledgeOutcomeController({
      project: { code: 'project-1', owner: { id: 'person-1', name: '佐藤' }, members: { items: [{ id: 'person-2', name: '山田' }] } }, root, session: { role: 'owner' },
      apiMutation: async () => { if (fail) throw Object.assign(new Error('temporary'), { code: 'upstream_unavailable' }); return { record: revised }; },
      api: async () => ({ item: revised }), autoLoad: false,
    });
    controller.state.selected = normalizeKnowledgeItem({ id: 'k-1', version: 'v1', title: '変更前', content: '変更前の全文', scope: 'project', owner_person_id: 'person-1' });
    const change = { title: '変更後', content: '変更後の全文', scope: 'organization', owner_person_id: 'person-2', effective_at: '2026-09-20T00:00:00.000Z', expires_at: null, reason: '更新理由', expected_version: 'v1' };
    expect((await controller.reviseItem(change)).state).toBe('error_retryable');
    const lifecycleForm = findAll(root, 'form').find((node) => node.className === 'knowledge-lifecycle-form');
    const named = (name) => [...findAll(lifecycleForm, 'input'), ...findAll(lifecycleForm, 'textarea'), ...findAll(lifecycleForm, 'select')].find((node) => node.attributes.name === name);
    expect(named('title').value).toBe('変更後');
    expect(named('content').value).toBe('変更後の全文');
    expect(named('scope').value).toBe('organization');
    expect(named('owner_person_id').value).toBe('person-2');
    expect(named('reason').value).toBe('更新理由');
    fail = false;
    expect((await controller.reviseItem(controller.state.lifecycle.revisionDraft)).state).toBe('verified');
    expect(controller.state.lifecycle).not.toHaveProperty('revisionDraft');
  });

  it('supersedes a selected listed decision and verifies both canonical records', async () => {
    globalThis.document = new FakeDocument();
    const replacement = { id: 'new', version: 'v3', title: '新判断', lifecycle: { effective_at: '2026-10-01T00:00:00.000Z' }, relations: [{ relation: 'supersedes', from_id: 'new', to_id: 'old', effective_at: '2026-10-01T00:00:00.000Z' }] };
    const superseded = { id: 'old', version: 'v5', title: '旧判断', lifecycle: { expires_at: '2026-10-01T00:00:00.000Z' }, relations: [] };
    let sent;
    const controller = createKnowledgeOutcomeController({
      project: { code: 'project-1' }, root: new FakeElement('div'), session: { role: 'owner' }, autoLoad: false,
      apiMutation: async (path, request) => { sent = { path, request }; return { status: 'superseded', replacement, superseded }; },
      api: async (path) => path.endsWith('/items/new') ? { item: replacement } : { item: superseded },
    });
    controller.state.selected = normalizeKnowledgeItem({ id: 'new', version: 'v2', title: '新判断' });
    const result = await controller.supersedeItem({ superseded_id: 'old', replacement_expected_version: 'v2', superseded_expected_version: 'v4', effective_at: '2026-10-01T00:00:00.000Z', reason: '新方針' });
    expect(sent.path).toBe('/api/projects/project-1/knowledge/items/new/supersessions');
    expect(sent.request.body).toEqual({ superseded_id: 'old', replacement_expected_version: 'v2', superseded_expected_version: 'v4', effective_at: '2026-10-01T00:00:00.000Z', reason: '新方針' });
    expect(result).toMatchObject({ state: 'verified', item_id: 'new', superseded_item_id: 'old' });
    expect(result).not.toHaveProperty('supersessionDraft');
  });

  it('keeps supersession input on failure and never offers a free-text canonical id', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({ project: { code: 'project-1' }, root, session: { role: 'owner' }, api: async () => ({}), apiMutation: async () => { throw Object.assign(new Error('temporary'), { code: 'upstream_unavailable' }); }, autoLoad: false });
    controller.state.selected = normalizeKnowledgeItem({ id: 'new', version: 'v2', title: '新判断' });
    controller.state.list = { state: 'ready', records: [controller.state.selected, normalizeKnowledgeItem({ id: 'old', version: 'v4', title: '旧判断' })] };
    const change = { superseded_id: 'old', replacement_expected_version: 'v2', superseded_expected_version: 'v4', effective_at: '2026-10-01T00:00:00.000Z', reason: '新方針' };
    expect((await controller.supersedeItem(change)).state).toBe('error_retryable');
    const form = findAll(root, 'form').find((node) => node.className === 'knowledge-supersession-form');
    const target = findAll(form, 'select').find((node) => node.attributes.name === 'superseded_id');
    expect(target.value).toBe('old');
    expect(findAll(form, 'input').some((node) => node.attributes.name === 'superseded_id')).toBe(false);
    expect(controller.state.lifecycle.supersessionDraft).toEqual(change);
  });
});

function buttonByText(root, label) {
  return findAll(root, 'button').find((button) => button.textContent === label) ?? null;
}

function proposalUnavailableResponse() {
  return { ok: false, status: 503, json: async () => ({ error: { code: 'knowledge_capture_proposal_unavailable', message: 'proposal provider is not configured' } }) };
}

describe('writing a knowledge draft by hand', () => {
  it('shows a write-by-hand button next to the AI button and passes the typed text and source', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const manualCalls = [];
    const form = renderDraftCapture(root, { state: 'idle', input_text: '架空の打ち合わせでは議題を先に送る。' }, { onManual: (input) => manualCalls.push(input) });
    const actions = findAll(form, 'div').find((node) => node.className === 'knowledge-form-actions' && buttonByText(node, 'AIで整理'));
    expect(actions.children.map((button) => button.textContent)).toEqual(['AIで整理', '自分で書く', '入力を破棄']);
    const manual = buttonByText(root, '自分で書く');
    expect(manual.className).toBe('knowledge-button secondary');
    expect(manual.attributes.type).toBe('button');
    expect(manual.disabled).toBe(false);
    const pointer = findAll(root, 'input').find((node) => node.attributes.name === 'source_pointer');
    pointer.value = 'https://example.test/memo';
    manual.dispatch('click');
    expect(manualCalls).toHaveLength(1);
    expect(manualCalls[0]).toMatchObject({ input_text: '架空の打ち合わせでは議題を先に送る。', source: { pointer: 'https://example.test/memo' } });
  });

  it('disables the write-by-hand button while the draft cannot be edited', () => {
    globalThis.document = new FakeDocument();
    const locked = new FakeElement('div');
    renderDraftCapture(locked, { state: 'candidate', input_text: '本文' }, { onManual: () => {}, editLocked: true });
    expect(buttonByText(locked, '自分で書く').disabled).toBe(true);
    const saving = new FakeElement('div');
    renderDraftCapture(saving, { state: 'saving', input_text: '本文' }, { onManual: () => {} });
    expect(buttonByText(saving, '自分で書く').disabled).toBe(true);
  });

  it('disables write-by-hand in the controller while a save is running or stopped', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, autoLoad: false, api: async () => ({}), apiMutation: async () => ({}) });
    controller.state.draft = { state: 'candidate', input_text: '本文' };
    controller.state.candidate = { state: 'saving', proposal_applied: true, candidate: { title: '題' } };
    controller.render();
    expect(buttonByText(root, '自分で書く').disabled).toBe(true);
    controller.state.candidate = { state: 'candidate', status: 'saving', draft_id: 'draft-s', revision: 'r2', save_idempotency_key: 'k', save_decision_domain: 'domain-a', proposal_applied: true, candidate: { title: '題' } };
    controller.render();
    expect(buttonByText(root, '自分で書く').disabled).toBe(true);
    const before = controller.state.candidate;
    controller.startManualDraft({ input_text: '本文' });
    expect(controller.state.candidate).toBe(before);
  });

  it('writes, saves, reopens and updates a draft without calling the AI proposal endpoint', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const mutations = [];
    const reads = [];
    const apiMutation = async (path, init) => {
      mutations.push({ path, init });
      if (path.endsWith('/capture/proposal')) return proposalUnavailableResponse();
      if (path.endsWith('/drafts')) return { draft_id: 'draft-m1', revision: 1 };
      return { draft_id: 'draft-m1', revision: 2 };
    };
    const api = async (path) => {
      reads.push(path);
      return { draft_id: 'draft-m1', revision: 1, kind: 'decision', type: 'decision', title: '議題を先に送る', summary: '架空の会議の準備', content: '架空の打ち合わせでは議題を先に送る。' };
    };
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, api, apiMutation, autoLoad: false });
    controller.state.draft = { state: 'idle', input_text: '架空の打ち合わせでは議題を先に送る。', source: { pointer: 'https://example.test/memo' } };
    controller.render();
    buttonByText(root, '自分で書く').dispatch('click');
    expect(controller.state.candidate).toMatchObject({ state: 'candidate', manual: true, proposal_applied: true, draft_id: null, input_text: '架空の打ち合わせでは議題を先に送る。' });
    expect(controller.state.candidate.candidate).toMatchObject({ title: '', summary: '' });
    expect(controller.state.draft.source).toEqual({ pointer: 'https://example.test/memo', kind: '' });
    const screen = collectText(root);
    expect(screen).not.toContain('候補はAIの提案です');
    expect(screen).not.toContain('入力欄に反映');
    expect(screen).not.toContain('提案の根拠');
    expect(buttonByText(root, '下書き保存').disabled).toBe(false);
    const title = findAll(root, 'input').find((node) => node.attributes.name === 'title');
    const summary = findAll(root, 'textarea').find((node) => node.attributes.name === 'summary');
    expect(title.value).toBe('');
    expect(summary.value).toBe('');
    expect(title.disabled).toBe(false);
    const create = findAll(root, 'input').find((node) => node.attributes.value === 'create');
    expect(create.checked).toBe(true);

    await controller.saveCandidate({ type: 'decision', title: '議題を先に送る', summary: '架空の会議の準備', scope: 'project', applicability: { conditions: '' }, owner_id: null, relations: [], selection: 'create' });
    expect(mutations.at(-1).path).toBe('/api/projects/proj-1/knowledge/drafts');
    expect(mutations.at(-1).init.method).toBe('POST');
    expect(mutations.at(-1).init.body).toMatchObject({ kind: 'decision', type: 'decision', title: '議題を先に送る', content: '架空の打ち合わせでは議題を先に送る。', summary: '架空の会議の準備', selection: 'create', source_pointer: { uri: 'https://example.test/memo' } });
    expect(controller.state.draft.draft_id).toBe('draft-m1');

    await controller.resumeDraft('draft-m1');
    expect(reads).toEqual(['/api/projects/proj-1/knowledge/drafts/draft-m1']);
    await controller.saveCandidate({ type: 'decision', title: '議題を前日に送る', summary: '架空の会議の準備', scope: 'project', applicability: { conditions: '' }, owner_id: null, relations: [] });
    expect(mutations.at(-1).path).toBe('/api/projects/proj-1/knowledge/drafts/draft-m1');
    expect(mutations.at(-1).init.method).toBe('PATCH');
    expect(mutations.at(-1).init.body).toMatchObject({ revision: 1, title: '議題を前日に送る' });
    expect(mutations.some((entry) => entry.path.endsWith('/capture/proposal'))).toBe(false);
  });

  it('explains that the AI is unavailable, offers no retry and keeps the input for writing by hand', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const mutations = [];
    const controller = createKnowledgeOutcomeController({
      root, project: { code: 'proj-1' }, autoLoad: false, api: async () => ({}),
      apiMutation: async (path, init) => { mutations.push({ path, init }); return path.endsWith('/capture/proposal') ? proposalUnavailableResponse() : { draft_id: 'draft-u', revision: 1 }; },
    });
    await controller.createDraft({ input_text: '架空の手順: 受付の前に名札を配る。', source: { pointer: 'https://example.test/guide', kind: 'url' } });
    expect(controller.state.draft).toMatchObject({ state: 'error', error: 'knowledge_capture_proposal_unavailable', input_text: '架空の手順: 受付の前に名札を配る。', source: { pointer: 'https://example.test/guide', kind: 'url' } });
    expect(controller.state.candidate.state).toBe('idle');
    expect(collectText(root)).toContain('AIの整理は今使えません。自分で書いて登録できます。');
    const captureForm = () => findAll(root, 'form').find((node) => node.className === 'knowledge-capture-form');
    expect(buttonByText(captureForm(), '再試行')).toBeNull();
    const manual = buttonByText(root, '自分で書く');
    expect(manual.disabled).toBe(false);
    manual.dispatch('click');
    expect(controller.state.draft).toMatchObject({ state: 'candidate', input_text: '架空の手順: 受付の前に名札を配る。' });
    expect(controller.state.draft.source).toMatchObject({ pointer: 'https://example.test/guide', kind: 'url' });
    expect(controller.state.draft).not.toHaveProperty('message');
    expect(controller.state.candidate).toMatchObject({ manual: true, input_text: '架空の手順: 受付の前に名札を配る。' });
    expect(collectText(root)).not.toContain('AIの整理は今使えません');
    expect(mutations.filter((entry) => entry.path.endsWith('/capture/proposal'))).toHaveLength(1);
  });

  it('keeps the existing retry for other proposal failures', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({
      root, project: { code: 'proj-1' }, autoLoad: false, api: async () => ({}),
      apiMutation: async () => ({ ok: false, status: 502, json: async () => ({ error: { code: 'upstream_unavailable' } }) }),
    });
    await controller.createDraft({ input_text: '架空の本文', source: { pointer: 'https://example.test/a' } });
    expect(controller.state.draft).toMatchObject({ state: 'error_retryable', input_text: '架空の本文', source: { pointer: 'https://example.test/a' } });
    expect(buttonByText(findAll(root, 'form').find((node) => node.className === 'knowledge-capture-form'), '再試行')).not.toBeNull();
    expect(buttonByText(root, '自分で書く').disabled).toBe(false);
  });

  it('keeps the AI proposal flow wording and apply step unchanged', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({
      root, project: { code: 'proj-1' }, autoLoad: false, api: async () => ({}),
      apiMutation: async () => ({ state: 'proposed', canonical: false, persisted: false, proposal: { kind: 'decision', type: 'decision', title: '候補', summary: '提案' }, evidence: [], readback: { state: 'proposal_only' } }),
    });
    await controller.createDraft({ input_text: '架空の本文' });
    const screen = collectText(root);
    expect(screen).toContain('候補はAIの提案です');
    expect(buttonByText(root, '入力欄に反映')).not.toBeNull();
    expect(controller.state.candidate.manual).toBeUndefined();
    expect(findAll(root, 'input').find((node) => node.attributes.value === 'reuse').checked).toBe(true);
  });

  it('narrows the kinds with draftKinds and selects the only kind', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, autoLoad: false, draftKinds: ['decision'], api: async () => ({}), apiMutation: async () => ({}) });
    controller.startManualDraft({ input_text: '架空の判断' });
    const select = findAll(root, 'select').find((node) => node.attributes.name === 'type');
    expect(select.children.map((option) => option.textContent)).toEqual(['判断']);
    expect(select.value).toBe('decision');
    expect(controller.state.candidate.candidate.type).toBe('decision');
  });

  it('offers all six kinds when draftKinds is not given', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, autoLoad: false, api: async () => ({}), apiMutation: async () => ({}) });
    controller.startManualDraft({ input_text: '架空の本文' });
    const select = findAll(root, 'select').find((node) => node.attributes.name === 'type');
    expect(select.children.filter((option) => option.attributes.value).map((option) => option.textContent)).toEqual(['事実', '判断', '原則', '手順', '用語', '方針']);
    expect(select.value).toBe('');
  });

  it('keeps a loaded kind that is outside the offered kinds', async () => {
    globalThis.document = new FakeDocument();
    const narrowed = new FakeElement('div');
    renderCandidateReview(narrowed, { candidate: { type: 'policy', title: '題', summary: '要旨' }, proposal_applied: true, draft_kinds: ['decision'] }, {});
    const select = findAll(narrowed, 'select').find((node) => node.attributes.name === 'type');
    expect(select.children.map((option) => option.attributes.value)).toEqual(['decision', 'policy']);
    expect(select.value).toBe('policy');

    const all = new FakeElement('div');
    renderCandidateReview(all, { candidate: { kind: 'knowledge', title: '題', summary: '要旨' }, proposal_applied: true }, {});
    const allSelect = findAll(all, 'select').find((node) => node.attributes.name === 'type');
    expect(allSelect.children.map((option) => option.attributes.value)).toContain('knowledge');
    expect(allSelect.value).toBe('knowledge');
  });

  it('keeps a resumed draft kind outside draftKinds through the controller', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const controller = createKnowledgeOutcomeController({
      root, project: { code: 'proj-1' }, autoLoad: false, draftKinds: ['decision'],
      api: async () => ({ draft_id: 'draft-p', revision: 'r1', type: 'procedure', title: '架空の手順', summary: '要旨', content: '本文' }),
      apiMutation: async () => ({}),
    });
    await controller.resumeDraft('draft-p');
    const select = findAll(root, 'select').find((node) => node.attributes.name === 'type');
    expect(select.value).toBe('procedure');
    expect(select.children.map((option) => option.textContent)).toEqual(['判断', '手順']);
  });
});

describe('saving a knowledge draft without scope or decision domain', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const reviewForm = (root) => findAll(root, 'form').find((node) => node.className === 'knowledge-review-form');
  const field = (root, name) => [...findAll(reviewForm(root), 'select'), ...findAll(reviewForm(root), 'input'), ...findAll(reviewForm(root), 'textarea')].find((node) => node.attributes.name === name);
  const notice = (root) => findAll(reviewForm(root), 'p').find((node) => node.attributes.role === 'alert' && !node.hidden);
  const AI_WORDS = ['確認が必要です', '未確定候補を確認', '候補はAIの提案です', '提案（未確定）'];
  const savedDraft = { draft_id: 'draft-n1', revision: 1, kind: 'fact', type: 'fact', title: '架空の受付時間', summary: '架空の窓口は九時に開く', content: '架空の窓口は九時に開きます。' };

  function setup({ domains = [], draftKinds, proposal, resolveDecisionDomain, draft = savedDraft } = {}) {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const mutations = [];
    const apiMutation = async (path, init) => {
      mutations.push({ path, init });
      if (path.endsWith('/capture/proposal')) return { state: 'proposed', canonical: false, persisted: false, proposal, evidence: [], readback: { state: 'proposal_only' } };
      if (path.endsWith('/drafts')) return { draft_id: 'draft-n1', revision: 1 };
      if (path.endsWith('/save')) return { canonical: { id: 'k-1', version: '1' } };
      return { draft_id: 'draft-n1', revision: 2 };
    };
    const api = async (path) => path.endsWith('/authority-domains') ? { domains } : draft;
    const controller = createKnowledgeOutcomeController({ root, project: { code: 'proj-1' }, autoLoad: false, api, apiMutation, draftKinds, resolveDecisionDomain });
    controller.state.authority = { state: 'ready', domains };
    return { root, controller, mutations };
  }

  it('saves, reopens and saves again a hand-written draft when no decision domain can be chosen', async () => {
    const { root, controller, mutations } = setup();
    controller.startManualDraft({ input_text: '架空の窓口は九時に開きます。' });
    expect(field(root, 'scope').attributes.required).toBeUndefined();
    expect(field(root, 'scope').children.map((option) => [option.attributes.value, option.textContent])).toEqual([['', '適用範囲を選択'], ['project', 'このプロジェクト'], ['organization', '組織共通']]);
    expect(field(root, 'scope').value).toBe('');
    expect(field(root, 'decision_domain').attributes.required).toBeUndefined();
    expect(field(root, 'decision_domain').children.map((option) => option.attributes.value)).toEqual(['']);
    field(root, 'type').value = 'fact';
    field(root, 'title').value = '架空の受付時間';
    field(root, 'summary').value = '架空の窓口は九時に開く';
    reviewForm(root).dispatch('submit');
    await settle();
    expect(mutations.map((entry) => [entry.init.method, entry.path])).toEqual([['POST', '/api/projects/proj-1/knowledge/drafts']]);
    expect(mutations[0].init.body).toMatchObject({ type: 'fact', title: '架空の受付時間', summary: '架空の窓口は九時に開く' });
    expect(JSON.stringify(mutations[0].init.body)).not.toContain('decision_domain');

    await controller.resumeDraft('draft-n1');
    field(root, 'title').value = '架空の受付開始時間';
    reviewForm(root).dispatch('submit');
    await settle();
    expect(mutations.at(-1)).toMatchObject({ path: '/api/projects/proj-1/knowledge/drafts/draft-n1', init: { method: 'PATCH', body: { revision: 1, title: '架空の受付開始時間' } } });
    expect(JSON.stringify(mutations.at(-1).init.body)).not.toContain('decision_domain');
  });

  const storedDraft = (scope) => ({
    ...savedDraft,
    applicability: { scope, conditions: '架空の窓口が開いている日' },
    owner_id: 'person-fictional-1',
    relations: [{ relation: 'references', to_id: 'k-fictional-2' }, { relation: 'references', to_id: 'k-fictional-3' }],
    selection: 'create',
  });

  it.each([['project'], ['organization'], ['']])('sends the stored values again when a reopened draft with scope "%s" is saved untouched', async (scope) => {
    const { root, controller, mutations } = setup({ draft: storedDraft(scope) });
    await controller.resumeDraft('draft-n1');
    expect(field(root, 'scope').value).toBe(scope);
    expect(field(root, 'scope').children.filter((option) => option.attributes.selected).map((option) => option.attributes.value)).toEqual([scope]);
    reviewForm(root).dispatch('submit');
    await settle();
    expect(mutations).toHaveLength(1);
    expect(mutations[0].path).toBe('/api/projects/proj-1/knowledge/drafts/draft-n1');
    expect(mutations[0].init).toMatchObject({
      method: 'PATCH',
      body: {
        revision: 1,
        kind: 'fact',
        type: 'fact',
        title: '架空の受付時間',
        summary: '架空の窓口は九時に開く',
        content: '架空の窓口は九時に開きます。',
        applicability: { scope, conditions: '架空の窓口が開いている日' },
        owner_id: 'person-fictional-1',
        relations: [{ relation: 'references', to_id: 'k-fictional-2' }, { relation: 'references', to_id: 'k-fictional-3' }],
      },
    });
  });

  it('saves an empty scope when the person clears the scope of a reopened draft', async () => {
    const { root, controller, mutations } = setup({ draft: storedDraft('organization') });
    await controller.resumeDraft('draft-n1');
    field(root, 'scope').value = '';
    reviewForm(root).dispatch('submit');
    await settle();
    expect(mutations.at(-1).init.body.applicability).toEqual({ scope: '', conditions: '架空の窓口が開いている日' });
  });

  it('does not call the API for a canonical save of a reopened draft whose scope is kept but decision domain is empty', async () => {
    const { root, controller, mutations } = setup({ domains: ['knowledge-canonical'], draft: storedDraft('organization') });
    await controller.resumeDraft('draft-n1');
    expect(field(root, 'scope').value).toBe('organization');
    expect(field(root, 'decision_domain').value).toBe('');
    buttonByText(root, '確認して正本へ保存').dispatch('click');
    await settle();
    expect(mutations).toHaveLength(0);
    expect(notice(root).textContent).toBe('正本へ保存するには判断権限が必要です。');
  });

  it('does not show the AI apply step on a reopened draft', async () => {
    const { root, controller } = setup({ draft: storedDraft('project') });
    await controller.resumeDraft('draft-n1');
    const buttons = findAll(reviewForm(root), 'button').map((node) => node.textContent);
    expect(buttons).not.toContain('入力欄へ反映済み');
    expect(buttons).not.toContain('入力欄に反映');
    expect(buttons).toEqual(expect.arrayContaining(['下書き保存', '確認して正本へ保存']));
  });

  it('still needs kind, title and summary for a draft save', async () => {
    const { root, controller, mutations } = setup();
    controller.startManualDraft({ input_text: '架空の本文' });
    field(root, 'title').value = '架空の題';
    reviewForm(root).dispatch('submit');
    await settle();
    expect(mutations).toHaveLength(0);
    expect(notice(root).textContent).toBe('下書きへ保存するには種別と要旨が必要です。');
    expect(field(root, 'type').attributes['aria-invalid']).toBe('true');
    expect(field(root, 'title').attributes['aria-invalid']).toBeUndefined();
  });

  it.each([
    ['scope', { decision_domain: 'knowledge-canonical' }, '正本へ保存するには適用範囲が必要です。'],
    ['decision_domain', { scope: 'project' }, '正本へ保存するには判断権限が必要です。'],
  ])('does not call the API for a canonical save without %s and names the field', async (missing, chosen, message) => {
    const { root, controller, mutations } = setup({ domains: ['knowledge-canonical'] });
    await controller.resumeDraft('draft-n1');
    for (const [name, value] of Object.entries(chosen)) field(root, name).value = value;
    buttonByText(root, '確認して正本へ保存').dispatch('click');
    await settle();
    expect(mutations).toHaveLength(0);
    expect(notice(root).textContent).toBe(message);
    expect(field(root, missing).attributes['aria-invalid']).toBe('true');

    field(root, missing).value = missing === 'scope' ? 'project' : 'knowledge-canonical';
    findAll(reviewForm(root), 'input').find((node) => node.attributes.value === 'create').checked = true;
    buttonByText(root, '確認して正本へ保存').dispatch('click');
    await settle();
    expect(mutations.map((entry) => entry.init.method)).toEqual(['PATCH', 'POST']);
    expect(mutations[1].init.body.decision_domain).toBe('knowledge-canonical');
  });

  it('does not ask for a decision domain on screen when the host resolves it', async () => {
    const { root, controller, mutations } = setup({ resolveDecisionDomain: () => 'knowledge-canonical' });
    await controller.resumeDraft('draft-n1');
    field(root, 'scope').value = 'project';
    findAll(reviewForm(root), 'input').find((node) => node.attributes.value === 'create').checked = true;
    buttonByText(root, '確認して正本へ保存').dispatch('click');
    await settle();
    expect(mutations.map((entry) => entry.init.method)).toEqual(['PATCH', 'POST']);
  });

  it('words a reopened draft as a draft, not as an AI proposal', async () => {
    const { root, controller } = setup();
    await controller.resumeDraft('draft-n1');
    const screen = collectText(reviewForm(root).parentNode.parentNode.parentNode);
    for (const words of AI_WORDS) expect(screen).not.toContain(words);
    expect(screen).toContain('下書きの続き');
    expect(screen).toContain('原文を見ながら、内容を確認して直してください。確認が終わるまで正本へ保存されません。');
    expect(screen).toContain('下書きの内容（未確定）');
  });

  it('keeps the AI proposal wording for a proposal made just now, also after saving it as a draft', async () => {
    const { root, controller } = setup({ proposal: { type: 'fact', kind: 'fact', title: '架空の候補', summary: '架空の要旨' } });
    await controller.createDraft({ input_text: '架空の本文' });
    const review = () => collectText(reviewForm(root).parentNode.parentNode.parentNode);
    for (const words of AI_WORDS) expect(review()).toContain(words);
    expect(review()).not.toContain('下書きの続き');
    buttonByText(root, '入力欄に反映').dispatch('click');
    reviewForm(root).dispatch('submit');
    await settle();
    expect(controller.state.candidate.draft_id).toBe('draft-n1');
    for (const words of AI_WORDS) expect(review()).toContain(words);
  });

  it('keeps the write-by-hand wording', () => {
    const { root, controller } = setup();
    controller.startManualDraft({ input_text: '架空の本文' });
    const screen = collectText(reviewForm(root).parentNode.parentNode.parentNode);
    for (const words of AI_WORDS) expect(screen).not.toContain(words);
    expect(screen).toContain('登録する内容を書く');
    expect(screen).toContain('書いた内容（未確定）');
    expect(screen).not.toContain('下書きの続き');
  });

  it('chooses the only offered kind instead of an AI kind outside draftKinds and says so', async () => {
    const { root, controller, mutations } = setup({ draftKinds: ['decision'], proposal: { type: 'policy', kind: 'policy', title: '架空の方針', summary: '架空の要旨' } });
    await controller.createDraft({ input_text: '架空の本文' });
    buttonByText(root, '入力欄に反映').dispatch('click');
    expect(field(root, 'type').value).toBe('decision');
    expect(field(root, 'type').children.map((option) => option.attributes.value)).toEqual(['decision']);
    expect(collectText(reviewForm(root))).toContain('AIが提案した種別「方針」は選べないため、「判断」にしました。');
    reviewForm(root).dispatch('submit');
    await settle();
    expect(mutations.at(-1).init.body).toMatchObject({ kind: 'decision', type: 'decision' });
  });

  it('clears an AI kind outside several draftKinds and asks for a choice before saving', async () => {
    const { root, controller, mutations } = setup({ draftKinds: ['decision', 'procedure'], proposal: { type: 'policy', kind: 'policy', title: '架空の方針', summary: '架空の要旨' } });
    await controller.createDraft({ input_text: '架空の本文' });
    buttonByText(root, '入力欄に反映').dispatch('click');
    expect(field(root, 'type').value).toBe('');
    expect(field(root, 'type').children.map((option) => option.attributes.value)).toEqual(['', 'decision', 'procedure']);
    expect(collectText(reviewForm(root))).toContain('AIが提案した種別「方針」は選べないため、種別を選び直してください。');
    reviewForm(root).dispatch('submit');
    await settle();
    expect(mutations.filter((entry) => entry.path.endsWith('/drafts'))).toHaveLength(0);
    expect(notice(root).textContent).toBe('下書きへ保存するには種別が必要です。');
    field(root, 'type').value = 'procedure';
    reviewForm(root).dispatch('submit');
    await settle();
    expect(mutations.at(-1).init.body).toMatchObject({ kind: 'procedure', type: 'procedure' });
    expect(notice(root)).toBeUndefined();
  });

  it('keeps an AI kind outside the usual six when draftKinds is not given', async () => {
    const { root, controller } = setup({ proposal: { type: 'knowledge', kind: 'knowledge', title: '架空の候補', summary: '架空の要旨' } });
    await controller.createDraft({ input_text: '架空の本文' });
    expect(field(root, 'type').value).toBe('knowledge');
    expect(collectText(reviewForm(root))).not.toContain('選べないため');
  });
});

describe('reopened draft save method default', () => {
  function radios(root) {
    const inputs = findAll(root, 'input').filter((input) => input.attributes.name === 'selection');
    return { reuse: inputs.find((input) => input.attributes.value === 'reuse'), create: inputs.find((input) => input.attributes.value === 'create') };
  }
  function checkedSelection(root) {
    const { reuse, create } = radios(root);
    expect(reuse.checked && create.checked).toBe(false);
    return reuse.checked ? 'reuse' : create.checked ? 'create' : null;
  }
  function reopenedDraft(selection, canonicalId) {
    return {
      state: 'candidate', proposal_applied: true, resumed: true, draft_id: 'draft-1', version: 'r1',
      ...(selection === undefined ? {} : { selection }),
      candidate: { type: 'decision', title: '判断', summary: '要旨', scope: 'project', ...(canonicalId ? { canonical_id: canonicalId } : {}) },
    };
  }

  for (const [selection, canonicalId, expected] of [
    ['create', 'k-1', 'create'],
    ['create', null, 'create'],
    ['reuse', 'k-1', 'reuse'],
    ['reuse', null, 'reuse'],
    [undefined, 'k-1', 'reuse'],
    [undefined, null, 'create'],
    ['', null, 'create'],
    ['', 'k-1', 'reuse'],
  ]) {
    it(`selects ${expected} for selection=${JSON.stringify(selection)} and canonical_id=${canonicalId ?? 'none'}`, () => {
      globalThis.document = new FakeDocument();
      const root = new FakeElement('div');
      renderCandidateReview(root, reopenedDraft(selection, canonicalId), {});
      expect(checkedSelection(root)).toBe(expected);
    });
  }

  it('keeps the unapplied AI proposal default unchanged', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderCandidateReview(root, { state: 'candidate', proposal_applied: false, draft_id: null, candidate: { type: 'decision', title: '提案', summary: '要旨', scope: 'project' } }, {});
    expect(checkedSelection(root)).toBe('reuse');
  });

  it('keeps the new manual entry default unchanged', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderCandidateReview(root, { state: 'candidate', manual: true, proposal_applied: true, draft_id: null, candidate: { type: 'decision', title: '', summary: '', selection: 'create' } }, {});
    expect(checkedSelection(root)).toBe('create');
  });

  it('keeps the stopped-save default unchanged', () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    renderCandidateReview(root, { ...reopenedDraft(undefined, 'k-1'), save_stopped: true, selection: 'create' }, {});
    expect(checkedSelection(root)).toBe('create');
  });

  it('reopens a draft without save method as create, does not mutate on open, and saves the re-selected value', async () => {
    globalThis.document = new FakeDocument();
    const root = new FakeElement('div');
    const mutations = [];
    const controller = createKnowledgeOutcomeController({
      root, project: { code: 'proj-1' }, autoLoad: false,
      api: async () => ({ draft_id: 'draft-9', revision: 'r2', content: '元の入力', candidate: { type: 'decision', title: '保存済み判断', summary: '要旨', scope: 'project' } }),
      apiMutation: async (path, init) => { mutations.push({ path, init }); return { draft_id: 'draft-9', revision: 'r3' }; },
    });
    await controller.resumeDraft('draft-9');
    expect(mutations).toHaveLength(0);
    expect(checkedSelection(root)).toBe('create');

    const { reuse, create } = radios(root);
    create.checked = false; reuse.checked = true;
    const form = findAll(root, 'form').find((entry) => entry.className === 'knowledge-review-form');
    form.dispatch('submit');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mutations).toHaveLength(1);
    expect(mutations[0]).toMatchObject({ path: '/api/projects/proj-1/knowledge/drafts/draft-9', init: { method: 'PATCH' } });
    expect(mutations[0].init.body.selection).toBe('reuse');
  });
});
