import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createMinutesPage, loadedCountText, PARTIAL_ZERO_READING, minutesListState, minutesDay, minutesDateCell, normalizeTotalCount, mergeTotalCount, knownListTotal, formatListCount, listCountNote } from '../../ui/meeting-minutes-page.js';
import { sortMeetings } from '../../ui/meeting-minutes/normalize.js';

const documentRecord = (id, extra = {}) => ({ minutes_id: id, current_version_id: `${id}-current`, ...extra });
const currentState = (id, status) => ({ minutes_id: id, version_id: `${id}-current`, status });
const receipt = { actor_id: 'fixture-reviewer', confirmed_at: '2026-11-12T00:00:00Z' };
const doc = { createElement: tag => ({ tagName: tag.toUpperCase(), children: [], attributes: {},
  append(...nodes) { this.children.push(...nodes); }, setAttribute(key, value) { this.attributes[key] = value; } }) };

describe('meeting page confirmation state', () => {
  it('prioritizes any pending current document and ignores withdrawn documents', () => {
    const entry = { minutes: [documentRecord('a'), documentRecord('b')],
      current_version_states: [currentState('a', 'confirmed'), currentState('b', 'pending')] };
    expect(minutesListState(entry)).toEqual({ code: 'pending', label: '確認待ち' });
    expect(minutesListState({ ...entry, minutes: [...entry.minutes].reverse() })?.code).toBe('pending');
    expect(minutesListState({ ...entry, minutes: [documentRecord('a'), documentRecord('b', { withdrawal: {} })] })?.code).toBe('confirmed');
    expect(minutesListState({ minutes: [documentRecord('a', { withdrawal: {} })] })).toBeNull();
    expect(minutesListState({ minutes: [] })).toBeNull();
  });

  it('never labels a missing, unknown, or mismatched current state as confirmed', () => {
    const entry = { minutes: [documentRecord('a'), documentRecord('b')] };
    for (const states of [[currentState('a', 'confirmed')], [currentState('a', 'confirmed'), currentState('b', 'unknown')],
      [currentState('a', 'confirmed'), { ...currentState('b', 'confirmed'), version_id: 'b-old' }], []]) {
      expect(minutesListState({ ...entry, current_version_states: states })).toBeNull();
    }
    expect(minutesListState({ ...entry, current_version_states: [currentState('a', 'pending'), currentState('b', 'unknown')] })?.code).toBe('pending');
    // Explicit summary absence is authoritative; historical full versions cannot override it.
    expect(minutesListState({ minutes: [documentRecord('a')], current_version_states: [],
      versions: [{ version_id: 'a-current', confirmation: receipt }] })).toBeNull();
  });

  it('supports old APIs with top-level or document versions and checks the current ID', () => {
    const entry = { minutes: [documentRecord('a')], versions: [
      { version_id: 'a-old', confirmation: receipt }, { version_id: 'a-current' },
    ] };
    expect(minutesListState(entry)?.code).toBe('pending');
    expect(minutesListState({ minutes: [documentRecord('a', { versions: [{ version_id: 'a-current', confirmation: receipt }] })] })?.code).toBe('confirmed');
    expect(minutesListState({ ...entry, versions: [{ version_id: 'a-old', confirmation: receipt }] })).toBeNull();
    expect(minutesListState({ ...entry, versions: [{ version_id: 'a-current', confirmation: {} }] })).toBeNull();
  });
});

describe('meeting page Tokyo dates', () => {
  it('uses Tokyo midnight across UTC day and year boundaries', () => {
    expect(minutesDay('2026-11-11T14:59:59Z')).toBe('2026-11-11');
    expect(minutesDay('2026-11-11T15:00:00Z')).toBe('2026-11-12');
    expect(minutesDay('2026-12-31T15:00:00Z')).toBe('2027-01-01');
    for (const value of [undefined, null, '', 'invalid-date']) expect(minutesDay(value)).toBe('');
  });

  it('shows two-digit month/day, Tokyo weekday, and today across the UTC boundary', () => {
    const cell = minutesDateCell(doc, { scheduled_at: '2026-01-03T15:00:00Z' }, '2026-01-04T02:00:00Z');
    expect(cell.children.map(node => node.textContent)).toEqual(['01/04', '日']);
    expect(cell.className).toContain('is-today');
    expect(cell.title).toBe('今日');
    const otherDay = minutesDateCell(doc, { scheduled_at: '2026-01-03T14:59:59Z' }, '2026-01-04T02:00:00Z');
    expect(otherDay.children.map(node => node.textContent)).toEqual(['01/03', '土']);
    expect(otherDay.className).not.toContain('is-today');
    expect(otherDay.title).toBeUndefined();
  });

  it('keeps missing and invalid dates explicit', () => {
    for (const scheduled_at of [undefined, 'invalid-date']) {
      const cell = minutesDateCell(doc, { scheduled_at }, '2026-11-12T00:00:00Z');
      expect(cell.className).toBe('mp-nodate');
      expect(cell.textContent).toBe('日時なし');
      expect(cell.children).toHaveLength(0);
    }
  });
});

// Exercise the page's filter orchestration independently of layout/animation.
const controls = vi.hoisted(() => ({ boxes: [], buttons: [], chips: [] }));
vi.mock('../../ui/workspace-kit.js?capability=search-band-v1', () => {
  const make = (doc, tag, { className = '', text = '', attrs = {} } = {}) => {
    const node = doc.createElement(tag); node.className = className; node.textContent = text;
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  };
  return {
    makeWorkspaceElement: make,
    workspaceButton: (doc, options) => { const node = make(doc, 'button', options); node.click = options.onClick; controls.buttons.push(node); return node; },
    workspaceTopbar: doc => make(doc, 'header'), workspaceActionIcon: doc => make(doc, 'i'),
    workspaceTabStrip: () => ({ update() {}, destroy() {} }),
    workspaceConditionChips: (doc, options) => { const node = make(doc, 'div'); node.items = options.items; controls.chips = options.items; return node; },
    workspaceControlRow: (doc, options) => { const node = make(doc, 'div'); node.append(options.control); return node; },
    workspaceCombobox: (doc, options) => {
      const ctl = { root: make(doc, 'div'), ...options, update(next) { Object.assign(this, next); }, destroy() {} };
      controls.boxes.push(ctl); return ctl;
    },
    workspaceFilterPopover: (doc, options) => ({ root: options.content, panel: make(doc, 'div'), setOpen() {}, destroy() {} }),
    workspaceCardRow: (doc, options) => { const node = make(doc, 'div', { attrs: { 'data-key': options.key } }); node.key = options.key; node.cells = options.cells; return node; },
    workspaceRowMotion: () => ({ play() {}, capture() {} }),
    workspaceSettingsSection: (doc, options) => {
      const node = make(doc, 'section', { attrs: { 'aria-label': options.label } });
      Object.assign(node, { title: options.title, count: options.count, countAppearance: options.countAppearance });
      node.append(...options.content); return node;
    },
  };
});

function pageHarness(selected = [], options = {}) {
  controls.boxes.length = 0; controls.buttons.length = 0;
  const { initialEntries, skipInitialRender = false, initialState = {}, ...pageOptions } = options;
  const created = [];
  const createElement = tag => {
    const node = {
      tagName: tag.toUpperCase(), className: '', children: [], attributes: {},
      append(...nodes) { this.children.push(...nodes); }, prepend(...nodes) { this.children.unshift(...nodes); },
      before() {}, replaceWith() {}, replaceChildren(...nodes) { this.children = nodes; },
      setAttribute(key, value) { this.attributes[key] = String(value); },
      removeAttribute(key) { delete this.attributes[key]; },
      querySelector(tag) { return this.children.find(child => child.tagName === tag.toUpperCase()); },
    };
    const names = () => new Set(node.className.split(/\s+/u).filter(Boolean));
    node.classList = {
      add(...items) { const next = names(); for (const item of items) next.add(item); node.className = [...next].join(' '); },
      remove(...items) { const next = names(); for (const item of items) next.delete(item); node.className = [...next].join(' '); },
      contains(item) { return names().has(item); },
      toggle(item, force) {
        const next = names();
        const on = force ?? !next.has(item);
        if (on) next.add(item); else next.delete(item);
        node.className = [...next].join(' ');
        return on;
      },
    };
    created.push(node);
    return node;
  };
  const doc = { createElement };
  const record = (id, project, participants, status = 'pending') => ({ meeting: { meeting_id: id, title: id, project_codes: [project], participant_ids: participants },
    minutes: [documentRecord(id)], current_version_states: [currentState(id, status)] });
  const entries = initialEntries ?? [record('a', 'alpha', ['self']), record('b', 'beta', ['self'], 'confirmed'), record('c', 'gamma', ['other'], 'confirmed')];
  const filter = { id: 'project', label: 'プロジェクト', multiple: true, values: selected,
    options: [{ value: '', label: 'すべて' }, ...['alpha', 'beta', 'gamma'].map(value => ({ value, label: value }))],
    matches: (entry, values) => !values.length || values.includes(entry.meeting.project_codes[0]),
    onChange(values) { if (h.blocked) h.deferred = () => { filter.values = values; h.render(); }; else filter.values = values; },
  };
  const state = { filters: { query: '', from: '', to: '', participant: '', status: '' }, ...initialState };
  const h = { filter, entries, state, render() { h.visible = page.render(h.entries); }, box() { return controls.boxes.find(box => box.label === 'プロジェクト'); },
    choose(value) { const box = h.box(); const option = box.options.find(option => option.value === value); box.onChange(value ? [...box.values.filter(v => v !== value), ...(box.values.includes(value) ? [] : [value])] : [], option); },
    recommend() { controls.buttons.find(button => button.textContent === 'おすすめ').click(); },
    tab(label) { return controls.buttons.find(button => button.textContent === label); },
  };
  const listPane = createElement('div');
  h.rows = () => listPane.children.filter(node => node.className === 'mp-rows').at(-1).children;
  h.periods = () => {
    const line = created.filter(node => node.className === 'mp-period-counts').at(-1);
    return Object.fromEntries(line.children.map(item => {
      const number = item.children[0];
      return [item.textContent.trim(), [number.textContent, number.attributes['aria-label'] ?? null]];
    }));
  };
  h.undatedButton = () => created.filter(node => node.tagName === 'BUTTON' && node.textContent.startsWith('日時なし ')).at(-1)?.textContent;
  h.countNote = () => listPane.children.filter(node => node.className === 'mp-count').at(-1)?.textContent;
  const page = createMinutesPage({ doc, state, toolbar: createElement('div'), listPane, keyword: createElement('input'),
    clock: () => '2026-11-12T00:00:00Z', hostFilters: () => [filter], principalIds: () => ['self'],
    sortMeetings: entries => entries, matchesFilters: () => true, listState: minutesListState, versionNumber: () => 1,
    onRender: () => h.render(), canCreate: () => true, ...pageOptions,
  });
  if (!skipInitialRender) h.render();
  return h;
}

describe('meeting page project selection', () => {
  it('shows the same own projects in the picker and recommendation, including confirmed minutes', () => {
    const h = pageHarness();
    expect(h.box().values).toEqual(['alpha', 'beta']);
    expect(h.box().selectionLabel).toBe('自分の2つ');
    expect(h.visible.map(entry => entry.meeting.meeting_id)).toEqual(['a', 'b']);
    expect(h.filter.values).toEqual([]);
  });

  it('preserves explicit scope without a second hidden own-project condition', () => {
    const h = pageHarness(['gamma']);
    expect(h.box().values).toEqual(['gamma']);
    expect(h.box().selectionLabel).toBe('');
    expect(h.visible.map(entry => entry.meeting.meeting_id)).toEqual(['c']);
  });

  it('replaces mine with manual project checks and restores mine through its option or recommendation', () => {
    const h = pageHarness();
    h.choose('gamma');
    expect(h.filter.values).toEqual(['alpha', 'beta', 'gamma']);
    expect(h.box().selectionLabel).toBe('');
    expect(h.visible).toHaveLength(3);
    h.choose('__minutes_mine_projects__');
    expect(h.filter.values).toEqual([]);
    expect(h.box().values).toEqual(['alpha', 'beta']);
    h.choose('gamma'); h.recommend();
    expect(h.filter.values).toEqual([]);
    expect(h.box().selectionLabel).toBe('自分の2つ');
    expect(h.visible).toHaveLength(2);
  });

  it('keeps the accepted preset and checks while the host edit guard defers scope changes', () => {
    const h = pageHarness(); h.blocked = true;
    h.choose('gamma');
    expect(h.box().values).toEqual(['alpha', 'beta']);
    expect(h.box().selectionLabel).toBe('自分の2つ');
    expect(h.visible).toHaveLength(2);
    h.deferred();
    expect(h.box().values).toEqual(['alpha', 'beta', 'gamma']);
    expect(h.box().selectionLabel).toBe('');
    expect(h.visible).toHaveLength(3);
    h.recommend();
    expect(h.box().selectionLabel).toBe('');
    expect(h.filter.values).toEqual(['alpha', 'beta', 'gamma']);
    h.deferred();
    expect(h.box().selectionLabel).toBe('自分の2つ');
    expect(h.visible).toHaveLength(2);
  });

  it('recomputes own projects from the current snapshot after explicit scope is cleared', () => {
    const h = pageHarness(['alpha']); const all = h.entries;
    h.entries = [all[0]]; h.render();
    h.choose('__minutes_mine_projects__');
    expect(h.box().values).toEqual(['alpha']);
    h.entries = all; h.render();
    expect(h.box().values).toEqual(['alpha', 'beta']);
    expect(h.box().selectionLabel).toBe('自分の2つ');
  });
});

describe('meeting page tab counts', () => {
  const tabCounts = () => Object.fromEntries(['おすすめ', '自分が出た会議', '確認待ち', 'すべて'].map(label => {
    const badge = controls.buttons.find(button => button.textContent === label).querySelector('b');
    return [label, [badge.textContent, badge.attributes['aria-label']]];
  }));

  it('shows the loaded counts as exact when every page has been read', () => {
    const h = pageHarness();
    expect(tabCounts()).toEqual({
      おすすめ: ['2', '2件'], 自分が出た会議: ['2', '2件'], 確認待ち: ['1', '1件'], すべて: ['3', '3件'],
    });
    expect(h.visible).toHaveLength(2);
  });

  it('marks every tab count as a lower bound while older pages remain unread', () => {
    const h = pageHarness();
    h.state.nextCursor = 'older'; h.render();
    expect(tabCounts()).toEqual({
      おすすめ: ['2+', '2件以上'], 自分が出た会議: ['2+', '2件以上'], 確認待ち: ['1+', '1件以上'], すべて: ['3+', '3件以上'],
    });
    h.state.nextCursor = null; h.render();
    expect(tabCounts()['すべて']).toEqual(['3', '3件']);
  });

  it('omits the numeric "0" while keeping the badge slot before initial load finishes, then shows real 0 or counts', () => {
    const h = pageHarness([], { skipInitialRender: true, initialEntries: [], initialState: { loading: true } });
    for (const label of ['おすすめ', '自分が出た会議', '確認待ち', 'すべて']) {
      const badge = h.tab(label).querySelector('b');
      expect(badge.textContent).toBe('');
      expect(badge.classList.contains('bb-ws-tab-count')).toBe(true);
      expect(badge.classList.contains('is-loading')).toBe(true);
      expect(badge.attributes['aria-hidden']).toBe('true');
      expect(badge.attributes['aria-label']).toBeUndefined();
    }
    // Re-rendering while the initial list fetch is still in flight must not flash "0".
    h.render();
    for (const label of ['おすすめ', '自分が出た会議', '確認待ち', 'すべて']) {
      const badge = h.tab(label).querySelector('b');
      expect(badge.textContent).toBe('');
      expect(badge.classList.contains('is-loading')).toBe(true);
      expect(badge.attributes['aria-hidden']).toBe('true');
    }
    expect(h.tab('確認待ち').disabled).toBe(false);
    // An initial load error must not pretend the tabs have 0 meetings.
    h.state.loading = false;
    h.state.listError = '通信に失敗しました';
    h.render();
    for (const label of ['おすすめ', '自分が出た会議', '確認待ち', 'すべて']) {
      expect(h.tab(label).querySelector('b').textContent).toBe('');
      expect(h.tab(label).querySelector('b').classList.contains('is-loading')).toBe(true);
    }
    // Once a real load completes with 0 meetings, every tab displays "0" and clears is-loading.
    h.state.listError = null;
    h.render();
    expect(tabCounts()).toEqual({
      おすすめ: ['0', '0件'], 自分が出た会議: ['0', '0件'], 確認待ち: ['0', '0件'], すべて: ['0', '0件'],
    });
    for (const label of ['おすすめ', '自分が出た会議', '確認待ち', 'すべて']) {
      const badge = h.tab(label).querySelector('b');
      expect(badge.classList.contains('is-loading')).toBe(false);
      expect(badge.attributes['aria-hidden']).toBeUndefined();
    }
    const css = readFileSync(new URL('../../ui/meeting-minutes-page.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.bb-minutes-table\s+\.bb-ws-tab-count\.is-loading\s*\{[^}]*visibility\s*:\s*hidden[^}]*\}/);
  });

  it('keeps loaded tab counts visible while loading subsequent pages', () => {
    const h = pageHarness();
    h.state.nextCursor = 'older';
    h.state.loading = true;
    h.render();
    expect(tabCounts()).toEqual({
      おすすめ: ['2+', '2件以上'], 自分が出た会議: ['2+', '2件以上'], 確認待ち: ['1+', '1件以上'], すべて: ['3+', '3件以上'],
    });
    for (const label of ['おすすめ', '自分が出た会議', '確認待ち', 'すべて']) {
      expect(h.tab(label).querySelector('b').classList.contains('is-loading')).toBe(false);
    }
  });
});

describe('meeting page waiting tab across pages', () => {
  const tab = label => controls.buttons.find(button => button.textContent === label);
  const unstated = id => ({ meeting: { meeting_id: id, title: id, project_codes: ['alpha'], participant_ids: ['self'] }, minutes: [] });

  it('keeps the waiting tab selectable with an empty count place while older pages remain, then settles every count after the last page', () => {
    const h = pageHarness(); const later = h.entries;
    h.entries = [unstated('x'), unstated('y')];
    h.state.nextCursor = 'older'; h.render();
    const waiting = tab('確認待ち');
    expect(waiting.querySelector('b').textContent).toBe('');
    expect(waiting.querySelector('b').attributes['aria-label']).toBe('読み込んだ分には 0 件、続きあり');
    expect(waiting.disabled).toBe(false);
    waiting.click();
    expect(waiting.attributes['aria-selected']).toBe('true');
    expect(h.state.filters.status).toBe('pending');
    expect(h.visible).toHaveLength(0);

    // The next page arrives and it is the last one: the pending row appears on the chosen tab.
    h.entries = [...h.entries, ...later]; h.state.nextCursor = null; h.render();
    expect(tab('確認待ち').attributes['aria-selected']).toBe('true');
    expect(h.visible.map(entry => entry.meeting.meeting_id)).toEqual(['a']);
    const counts = Object.fromEntries(['おすすめ', '自分が出た会議', '確認待ち', 'すべて'].map(label => {
      const badge = tab(label).querySelector('b'); return [label, [badge.textContent, badge.attributes['aria-label']]];
    }));
    expect(counts).toEqual({
      おすすめ: ['4', '4件'], 自分が出た会議: ['4', '4件'], 確認待ち: ['1', '1件'], すべて: ['5', '5件'],
    });
    for (const [text] of Object.values(counts)) expect(text).not.toContain('+');
  });

  it('keeps the waiting tab disabled when no row has a state and no page remains', () => {
    const h = pageHarness();
    h.entries = [unstated('x')]; h.state.nextCursor = null; h.render();
    expect(tab('確認待ち').disabled).toBe(true);
    expect(tab('確認待ち').querySelector('b').textContent).toBe('0');
  });
});

describe('meeting drawer presentation contract', () => {
  const read = path => readFileSync(new URL(`../../ui/${path}`, import.meta.url), 'utf8');
  it('names the drawer view instead of inferring it from content, and keeps no catalog overrides', () => {
    // The create form and detail view moved to meeting-minutes/; the screen, form and detail view together keep the contract.
    const source = read('meeting-minutes.js') + read('meeting-minutes/create-form.js') + read('meeting-minutes/detail-view.js');
    for (const call of ["setDrawerView('detail')", "setDrawerView(editing ? 'edit' : 'detail')", "setDrawerView('create')"]) expect(source).toContain(call);
    expect(source).toContain("setAttribute('data-minutes-drawer', view)");
    expect(source).toContain("workspaceActionIcon(doc, 'more')");
    for (const file of ['meeting-minutes.css', 'meeting-minutes-page.css']) {
      const css = read(file);
      expect(css).not.toContain(':has(');
      expect(css).not.toContain('見た目の実験');
      expect(css).not.toContain('mask:url');
    }
    const css = read('meeting-minutes-page.css');
    expect(css).not.toContain('.mp-detail-tools');
    expect(css).toMatch(/\.mp-title\s*\{[^}]*-webkit-line-clamp:2[^}]*\}/);
    expect(css).toMatch(/\.mp-title\s*\{[^}]*white-space:normal[^}]*\}/);
    expect(css).toMatch(/\.mp-project > :last-child\s*\{[^}]*-webkit-line-clamp:2[^}]*\}/);
    expect(css).toMatch(/\.mp-project > :last-child\s*\{[^}]*white-space:normal[^}]*\}/);
    expect(css).toMatch(/\.mp-detail-card \.mp-project > :last-child\s*\{[^}]*overflow:visible[^}]*white-space:normal[^}]*-webkit-line-clamp:unset[^}]*\}/);
  });
  it('keeps the pointer focus rule and the boxed field in the shared stylesheet', () => {
    const kit = read('workspace-kit.css');
    expect(kit).toContain(':root[data-input-mode="pointer"] :is(button, summary, a, [role="button"], [role="tab"], [role="option"], [role="menuitem"]):focus-visible { outline:none !important; }');
    expect(kit).toContain('.bb-ws-form-row.is-boxed .bb-ws-combobox-trigger');
    // The boxed dropdown keeps its keyboard ring; only text entry drops the outline.
    expect(kit).toContain('.bb-ws-form-row.is-boxed :is(input, textarea):not(.bb-ws-combobox-search) { outline:none; }');
  });
});

describe('meeting page recommendation grouped by project', () => {
  const projectContext = meeting => ({ alpha: { label: 'Alpha' }, beta: { label: 'Beta' } })[meeting.project_codes?.[0]] ?? { label: '' };
  const meeting = (id, projects, status = 'pending', participants = ['self']) => ({
    meeting: { meeting_id: id, title: id, project_codes: projects, participant_ids: participants },
    minutes: [documentRecord(id)], current_version_states: [currentState(id, status)] });
  // Sorted pending-first: a1 / b1 / n1 are pending, then a2 / b2 / g1 / n2 confirmed.
  const fixture = () => [meeting('a1', ['alpha']), meeting('b1', ['beta']), meeting('n1', []), meeting('b2', ['beta'], 'confirmed'),
    meeting('g1', ['gamma'], 'confirmed'), meeting('a2', ['alpha', 'beta'], 'confirmed'), meeting('n2', [], 'confirmed')];
  const grouped = h => h.rows().map(section => [section.title, section.count, section.children.map(row => row.key)]);

  it('gathers each project into one heading with a count badge and puts 未分類 last', () => {
    const h = pageHarness([], { recommendGrouping: 'project', projectContext });
    h.entries = fixture(); h.render();
    expect(h.rows().every(section => section.tagName === 'SECTION' && section.countAppearance === 'badge')).toBe(true);
    // Mine is on: only alpha / beta / gamma meetings show. gamma has no label, so it is unclassified.
    expect(grouped(h)).toEqual([['Alpha', 2, ['a1', 'a2']], ['Beta', 2, ['b1', 'b2']], ['未分類', 1, ['g1']]]);
    expect(h.rows()[0].attributes['aria-label']).toBe('Alpha 2件');
    // The returned order matches the visual order, so the count note and keyboard order agree.
    expect(h.visible.map(entry => entry.meeting.meeting_id)).toEqual(['a1', 'a2', 'b1', 'b2', 'g1']);
  });

  it('collects meetings without a project into 未分類 at the end when mine is removed', () => {
    const h = pageHarness([], { recommendGrouping: 'project', projectContext });
    h.entries = fixture(); h.render();
    controls.chips.find(chip => chip.label === '自分が関わっているプロジェクト').onRemove();
    expect(grouped(h)).toEqual([['Alpha', 2, ['a1', 'a2']], ['Beta', 2, ['b1', 'b2']], ['未分類', 3, ['n1', 'g1', 'n2']]]);
  });

  it('keeps the flat list on other tabs and when the host does not opt in', () => {
    const h = pageHarness([], { recommendGrouping: 'project', projectContext });
    h.entries = fixture(); h.render();
    controls.buttons.find(button => button.textContent === 'すべて').click();
    expect(h.rows().every(row => row.tagName === 'DIV')).toBe(true);
    expect(h.rows().map(row => row.key)).toHaveLength(7);
    const plain = pageHarness([], { projectContext });
    plain.entries = fixture(); plain.render();
    expect(plain.rows().every(row => row.tagName === 'DIV')).toBe(true);
    expect(plain.rows().map(row => row.key)).toEqual(['a1', 'b1', 'b2', 'g1', 'a2']);
  });

  it('excludes withdrawn meetings from all tabs and counts while keeping unstated empty-minutes rows', () => {
    const h = pageHarness([], { projectContext });
    const active = meeting('active-1', ['alpha'], 'pending');
    const withdrawnFlag = { ...meeting('w-flag', ['alpha'], 'pending'), withdrawn: true, minutes: [] };
    const allWithdrawnFlag = { ...meeting('w-all', ['beta'], 'pending'), all_minutes_withdrawn: true, minutes: [] };
    const withdrawnDocs = {
      meeting: { meeting_id: 'w-docs', title: 'w-docs', project_codes: ['alpha'], participant_ids: ['self'] },
      minutes: [documentRecord('w-docs', { withdrawal: { actor_id: 'per_owner', withdrawn_at: '2026-10-16T01:00:00.000Z' } })],
    };
    const emptyUnstated = {
      meeting: { meeting_id: 'empty-1', title: 'empty-1', project_codes: ['alpha'], participant_ids: ['self'] },
      minutes: [],
    };
    h.entries = [active, withdrawnFlag, allWithdrawnFlag, withdrawnDocs, emptyUnstated];
    h.render();
    controls.buttons.find(button => button.textContent === 'すべて').click();
    expect(h.visible.map(entry => entry.meeting.meeting_id)).toEqual(['active-1', 'empty-1']);
    expect(controls.buttons.find(button => button.textContent === 'すべて').querySelector('b').textContent).toBe('2');
  });
});

describe('meeting page view fallback and URL sync callbacks', () => {
  const otherMeeting = (id, project = 'gamma', extra = {}) => ({
    meeting: { meeting_id: id, title: id, project_codes: [project], participant_ids: [], ...extra },
    minutes: [documentRecord(id)],
    current_version_states: [currentState(id, 'confirmed')],
  });

  it.each([undefined, null, 'invalid-view'])('auto-falls back to all when initialView is %j, activeEntries > 0, and recommend is 0', initialView => {
    const changes = [];
    const h = pageHarness([], {
      initialView,
      initialEntries: [otherMeeting('o1'), otherMeeting('o2', 'alpha')],
      onViewChange: (nextView, meta) => changes.push([nextView, meta]),
    });
    expect(h.tab('すべて').attributes['aria-selected']).toBe('true');
    expect(h.tab('おすすめ').attributes['aria-selected']).toBe('false');
    expect(h.visible.map(entry => entry.meeting.meeting_id)).toEqual(['o1', 'o2']);
    expect(h.box().selectionLabel).toBe('');
    expect(changes).toEqual([['all', { reason: 'auto-fallback', previousView: 'recommend' }]]);
    // Re-rendering does not re-notify the same view.
    h.render();
    expect(changes).toHaveLength(1);
  });

  it('auto-falls back when initial render is empty and non-recommended entries arrive later', () => {
    const changes = [];
    const h = pageHarness([], {
      initialEntries: [],
      onViewChange: (nextView, meta) => changes.push([nextView, meta]),
    });
    expect(h.tab('おすすめ').attributes['aria-selected']).toBe('true');
    expect(changes).toEqual([]);
    h.entries = [otherMeeting('o1')];
    h.render();
    expect(h.tab('すべて').attributes['aria-selected']).toBe('true');
    expect(h.visible.map(entry => entry.meeting.meeting_id)).toEqual(['o1']);
    expect(changes).toEqual([['all', { reason: 'auto-fallback', previousView: 'recommend' }]]);
  });

  it('keeps recommend when initialView is omitted and recommend has matches', () => {
    const changes = [];
    const h = pageHarness([], { onViewChange: (nextView, meta) => changes.push([nextView, meta]) });
    expect(h.tab('おすすめ').attributes['aria-selected']).toBe('true');
    expect(h.visible.map(entry => entry.meeting.meeting_id)).toEqual(['a', 'b']);
    expect(changes).toEqual([]);
  });

  it('keeps recommend when activeEntries is 0 (empty or withdrawn-only)', () => {
    const withdrawnOnly = [{ ...otherMeeting('w1'), withdrawn: true, minutes: [] }];
    for (const initialEntries of [[], withdrawnOnly]) {
      const changes = [];
      const h = pageHarness([], { initialEntries, onViewChange: (nextView, meta) => changes.push([nextView, meta]) });
      expect(h.tab('おすすめ').attributes['aria-selected']).toBe('true');
      expect(h.visible).toEqual([]);
      expect(changes).toEqual([]);
    }
  });

  it('respects manual click back to recommend after auto-fallback and does not bounce back on rerender', () => {
    const changes = [];
    const h = pageHarness([], {
      initialEntries: [otherMeeting('o1')],
      onViewChange: (nextView, meta) => changes.push([nextView, meta]),
    });
    expect(h.tab('すべて').attributes['aria-selected']).toBe('true');
    h.tab('おすすめ').click();
    expect(h.tab('おすすめ').attributes['aria-selected']).toBe('true');
    expect(h.visible).toEqual([]);
    expect(changes).toEqual([
      ['all', { reason: 'auto-fallback', previousView: 'recommend' }],
      ['recommend', { reason: 'user', previousView: 'all' }],
    ]);
    h.render();
    expect(h.tab('おすすめ').attributes['aria-selected']).toBe('true');
    expect(h.visible).toEqual([]);
    expect(changes).toHaveLength(2);
  });

  it('starts and stays on all when initialView is all without spurious onViewChange notifications', () => {
    const changes = [];
    const h = pageHarness([], {
      initialView: 'all',
      onViewChange: (nextView, meta) => changes.push([nextView, meta]),
    });
    expect(h.tab('すべて').attributes['aria-selected']).toBe('true');
    expect(h.tab('おすすめ').attributes['aria-selected']).toBe('false');
    expect(h.visible.map(entry => entry.meeting.meeting_id)).toEqual(['a', 'b', 'c']);
    expect(h.box().selectionLabel).toBe('');
    expect(changes).toEqual([]);
    h.render();
    expect(h.tab('すべて').attributes['aria-selected']).toBe('true');
    expect(changes).toEqual([]);
  });

  it('respects explicit initialView recommend even when recommend has 0 matches', () => {
    const changes = [];
    const h = pageHarness([], {
      initialView: 'recommend',
      initialEntries: [otherMeeting('o1')],
      onViewChange: (nextView, meta) => changes.push([nextView, meta]),
    });
    expect(h.tab('おすすめ').attributes['aria-selected']).toBe('true');
    expect(h.tab('すべて').attributes['aria-selected']).toBe('false');
    expect(h.visible).toEqual([]);
    expect(changes).toEqual([]);
    h.render();
    expect(h.tab('おすすめ').attributes['aria-selected']).toBe('true');
    expect(changes).toEqual([]);
  });

  it('notifies onViewChange on tab transitions, avoids duplicate notifications on same-tab re-clicks, and prevents re-entrant loops', () => {
    const changes = [];
    let harness;
    harness = pageHarness([], {
      onViewChange: (nextView, meta) => {
        changes.push([nextView, meta]);
        // Re-entrant render from host must not duplicate notifications or loop.
        harness?.render();
      },
    });
    harness.tab('おすすめ').click();
    expect(changes).toEqual([]);
    harness.tab('すべて').click();
    harness.tab('すべて').click();
    harness.tab('おすすめ').click();
    harness.tab('おすすめ').click();
    expect(changes).toEqual([
      ['all', { reason: 'user', previousView: 'recommend' }],
      ['recommend', { reason: 'user', previousView: 'all' }],
    ]);
  });

  it('notifies onViewChange when switching to all via the undated summary shortcut', () => {
    const changes = [];
    const h = pageHarness([], {
      initialView: 'recommend',
      initialEntries: [
        { meeting: { meeting_id: 'u1', title: 'u1', project_codes: ['alpha'], participant_ids: ['self'] }, minutes: [documentRecord('u1')] },
      ],
      onViewChange: (nextView, meta) => changes.push([nextView, meta]),
    });
    controls.buttons.find(button => button.textContent === '日時なし 1').click();
    expect(h.tab('すべて').attributes['aria-selected']).toBe('true');
    expect(changes).toEqual([['all', { reason: 'user', previousView: 'recommend' }]]);
  });
});

describe('meeting page title and project tooltip attributes', () => {
  it('sets full title attributes on meeting title and project label cells including fallbacks', () => {
    const longTitle = '2026年度Q4プロダクト戦略およびエンタープライズ導入ロードマップ最終合意定例ミーティング';
    const longProject = 'エンタープライズ横断DX推進・顧客オンボーディング基盤刷新プロジェクト';
    const h = pageHarness([], {
      projectContext: meeting => (meeting.project_codes?.[0] === 'long-pj'
        ? { label: longProject, icon: { tagName: 'SPAN', className: 'mp-project-initial', textContent: 'エ' } }
        : { label: '' }),
      initialEntries: [
        { meeting: { meeting_id: 'm-long', title: longTitle, project_codes: ['long-pj'], participant_ids: ['self'] }, minutes: [documentRecord('m-long')] },
        { meeting: { meeting_id: 'm-empty', title: '', project_codes: [], participant_ids: ['self'] }, minutes: [documentRecord('m-empty')] },
      ],
    });
    h.tab('すべて').click();
    const [longRow, emptyRow] = h.rows();
    const longTitleCell = longRow.cells[2];
    const longProjectCell = longRow.cells[4];
    expect(longTitleCell.className).toBe('mp-title');
    expect(longTitleCell.textContent).toBe(longTitle);
    expect(longTitleCell.attributes.title).toBe(longTitle);
    expect(longProjectCell.className).toBe('mp-project');
    expect(longProjectCell.children).toHaveLength(2);
    expect(longProjectCell.children[1].textContent).toBe(longProject);
    expect(longProjectCell.children[1].attributes.title).toBe(longProject);

    const emptyTitleCell = emptyRow.cells[2];
    const emptyProjectCell = emptyRow.cells[4];
    expect(emptyTitleCell.textContent).toBe('無題の会議');
    expect(emptyTitleCell.attributes.title).toBe('無題の会議');
    expect(emptyProjectCell.children).toHaveLength(1);
    expect(emptyProjectCell.children[0].textContent).toBe('所属未確認');
    expect(emptyProjectCell.children[0].attributes.title).toBe('所属未確認');
  });
});

describe('meeting list total_count helpers', () => {
  it('accepts only a non-negative safe integer as the total', () => {
    expect(normalizeTotalCount(0)).toBe(0);
    expect(normalizeTotalCount(141)).toBe(141);
    expect(normalizeTotalCount(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    for (const value of [undefined, null, -1, 1.5, Number.NaN, Infinity, -Infinity, '141', Number.MAX_SAFE_INTEGER + 1, true, {}, []]) {
      expect(normalizeTotalCount(value)).toBeNull();
    }
  });

  it('replaces the total on a full load and keeps or drops it on a continuation', () => {
    expect(mergeTotalCount(141, { meetings: [] }, false)).toBeNull();
    expect(mergeTotalCount(null, { total_count: 141 }, false)).toBe(141);
    expect(mergeTotalCount(141, { total_count: 'x' }, false)).toBeNull();
    expect(mergeTotalCount(141, { meetings: [] }, true)).toBe(141);
    expect(mergeTotalCount(141, { total_count: null }, true)).toBeNull();
    expect(mergeTotalCount(141, { total_count: 150 }, true)).toBe(150);
    expect(mergeTotalCount(141, { total_count: -3 }, true)).toBeNull();
  });

  it('uses the loaded count once every page is read and refuses a total below the loaded rows', () => {
    expect(knownListTotal(null, 141, 60)).toBe(60);
    expect(knownListTotal(null, null, 60)).toBe(60);
    expect(knownListTotal('older', 141, 50)).toBe(141);
    expect(knownListTotal('older', 50, 50)).toBe(50);
    expect(knownListTotal('older', 49, 50)).toBeNull();
    expect(knownListTotal('older', null, 50)).toBeNull();
  });

  it('keeps the earlier wording when the total is unknown or every page is loaded', () => {
    expect(listCountNote('older', false)).toBe('（続きあり・絞り込みは読込済みの会議が対象）');
    for (const totalCount of [undefined, null, 10, -1, 1.5, '141', Number.NaN]) {
      expect(formatListCount({ layout: 'table', loadedCount: 50, visibleCount: 18, nextCursor: 'older', totalCount })).toBe('18件（続きあり・絞り込みは読込済みの会議が対象）');
      expect(formatListCount({ loadedCount: 50, visibleCount: 18, narrowed: true, nextCursor: 'older', totalCount, searching: true }))
        .toBe('50件中18件（一致した会議の続きあり・タブや期間などの絞り込みは読込済みの会議が対象）');
      expect(formatListCount({ loadedCount: 50, visibleCount: 50, nextCursor: 'older', totalCount })).toBe('50件（続きあり・絞り込みは読込済みの会議が対象）');
    }
    expect(formatListCount({ layout: 'table', loadedCount: 60, visibleCount: 60, nextCursor: null, totalCount: 141 })).toBe('60件');
    expect(formatListCount({ loadedCount: 60, visibleCount: 3, narrowed: true, nextCursor: null, totalCount: 141 })).toBe('60件中3件');
  });

  it('shows the known total in all four table and list patterns without guessing unread matches', () => {
    const base = { loadedCount: 50, nextCursor: 'older', totalCount: 141 };
    expect(formatListCount({ ...base, layout: 'table', visibleCount: 50 })).toBe('全141件（50件を表示中）');
    expect(formatListCount({ ...base, layout: 'table', visibleCount: 50, searching: true })).toBe('一致した全141件（50件を表示中）');
    expect(formatListCount({ ...base, layout: 'table', visibleCount: 18, narrowed: true }))
      .toBe('18件（全141件のうち50件を読込済み・絞り込みは読込済みの会議が対象）');
    expect(formatListCount({ ...base, layout: 'table', visibleCount: 18, narrowed: true, searching: true }))
      .toBe('18件（一致した全141件のうち50件を読込済み・タブや期間などの絞り込みは読込済みの会議が対象）');
    expect(formatListCount({ ...base, visibleCount: 50 })).toBe('全141件（50件を表示中・絞り込みは読込済みの会議が対象）');
    expect(formatListCount({ ...base, visibleCount: 50, searching: true })).toBe('一致した全141件（50件を表示中・タブや期間などの絞り込みは読込済みの会議が対象）');
    expect(formatListCount({ ...base, visibleCount: 18, narrowed: true }))
      .toBe('50件中18件（全141件のうち50件を読込済み・絞り込みは読込済みの会議が対象）');
    expect(formatListCount({ ...base, visibleCount: 18, narrowed: true, searching: true }))
      .toBe('50件中18件（一致した全141件のうち50件を読込済み・タブや期間などの絞り込みは読込済みの会議が対象）');
    for (const searching of [false, true]) for (const narrowed of [false, true]) for (const layout of ['table', 'list']) {
      expect(formatListCount({ ...base, layout, visibleCount: 18, narrowed, searching })).not.toContain('141件中');
    }
  });
});

describe('meeting page tab counts with a known total', () => {
  const tabCounts = () => Object.fromEntries(['おすすめ', '自分が出た会議', '確認待ち', 'すべて'].map(label => {
    const badge = controls.buttons.find(button => button.textContent === label).querySelector('b');
    return [label, [badge.textContent, badge.attributes['aria-label']]];
  }));

  it('shows the total only on the すべて tab while older pages remain', () => {
    const h = pageHarness([], { initialState: { nextCursor: 'older', totalCount: 141 } });
    expect(tabCounts()).toEqual({
      おすすめ: ['2+', '2件以上'], 自分が出た会議: ['2+', '2件以上'], 確認待ち: ['1+', '1件以上'], すべて: ['141', '141件'],
    });
    h.state.totalCount = 2; h.render();
    expect(tabCounts()['すべて']).toEqual(['3+', '3件以上']);
    for (const value of [null, undefined, -1, 1.5, '141', Number.NaN]) {
      h.state.totalCount = value; h.render();
      expect(tabCounts()['すべて']).toEqual(['3+', '3件以上']);
    }
    h.state.totalCount = 141; h.state.nextCursor = null; h.render();
    expect(tabCounts()).toEqual({
      おすすめ: ['2', '2件'], 自分が出た会議: ['2', '2件'], 確認待ち: ['1', '1件'], すべて: ['3', '3件'],
    });
  });

  it('keeps the loading badge until the first page arrives even with a total', () => {
    const h = pageHarness([], { skipInitialRender: true, initialEntries: [], initialState: { loading: true, nextCursor: null, totalCount: 141 } });
    h.render();
    const badge = h.tab('すべて').querySelector('b');
    expect(badge.textContent).toBe('');
    expect(badge.classList.contains('is-loading')).toBe(true);
  });

  it('writes the table count line from the total for plain and narrowed views', () => {
    const h = pageHarness([], { initialView: 'all', initialState: { nextCursor: 'older', totalCount: 141 } });
    expect(h.countNote()).toBe('全141件（3件を表示中）');
    h.tab('おすすめ').click();
    expect(h.countNote()).toBe('2件（全141件のうち3件を読込済み・絞り込みは読込済みの会議が対象）');
    h.state.totalCount = null; h.render();
    expect(h.countNote()).toBe('2件（続きあり・絞り込みは読込済みの会議が対象）');
  });

  it('writes the table count line for a server search', () => {
    const h = pageHarness([], { initialView: 'all', serverSearchActive: () => true, initialState: { nextCursor: 'older', totalCount: 141, filters: { query: '予算', from: '', to: '', participant: '', status: '' } } });
    expect(h.countNote()).toBe('一致した全141件（3件を表示中）');
    h.tab('自分が出た会議').click();
    expect(h.countNote()).toBe('2件（一致した全141件のうち3件を読込済み・タブや期間などの絞り込みは読込済みの会議が対象）');
  });
});

describe('meeting page counts while older pages remain (partial load boundaries)', () => {
  const tabCounts = h => Object.fromEntries(['おすすめ', '自分が出た会議', '確認待ち', 'すべて'].map(label => {
    const badge = h.tab(label).querySelector('b');
    return [label, [badge.textContent, badge.attributes['aria-label']]];
  }));
  const dated = (id, day, participants = ['self']) => ({
    meeting: { meeting_id: id, title: id, project_codes: ['alpha'], participant_ids: participants, scheduled_at: `${day}T01:00:00Z` },
    minutes: [documentRecord(id)], current_version_states: [currentState(id, 'confirmed')],
  });
  const undated = id => ({ meeting: { meeting_id: id, title: id, project_codes: ['alpha'], participant_ids: ['self'] }, minutes: [] });
  // The harness clock is Thursday 2026-11-12 in Tokyo: this week starts 11-09, last week 11-02.
  const thisWeek = [dated('w1', '2026-11-10'), dated('w2', '2026-11-11')];
  const lastWeek = [dated('l1', '2026-11-03')];
  const older = [dated('o1', '2026-10-20')];

  it('formats a loaded count as exact, N+, or an empty place read as a partial 0', () => {
    expect(loadedCountText(0, true)).toEqual({ text: '0', label: '0件' });
    expect(loadedCountText(12, true)).toEqual({ text: '12', label: '12件' });
    expect(loadedCountText(50, false)).toEqual({ text: '50+', label: '50件以上' });
    expect(loadedCountText(1, false)).toEqual({ text: '1+', label: '1件以上' });
    expect(loadedCountText(0, false)).toEqual({ text: '', label: '読み込んだ分には 0 件、続きあり' });
    expect(PARTIAL_ZERO_READING).toBe('読み込んだ分には 0 件、続きあり');
  });

  it('keeps the tab badge place without a number for a partial 0, says it to readers, and shows 0 once everything is loaded', () => {
    const h = pageHarness([], { initialEntries: [dated('x', '2026-11-10', ['other'])], initialState: { nextCursor: 'older' } });
    const joined = h.tab('自分が出た会議').querySelector('b');
    expect(joined.textContent).toBe('');
    expect(joined.attributes['aria-label']).toBe(PARTIAL_ZERO_READING);
    expect(joined.attributes['aria-hidden']).toBeUndefined();
    expect(joined.classList.contains('bb-ws-tab-count')).toBe(true);
    expect(joined.classList.contains('is-partial-zero')).toBe(true);
    expect(joined.children.map(child => [child.className, child.textContent])).toEqual([['bb-ws-visually-hidden', PARTIAL_ZERO_READING]]);
    expect(tabCounts(h).すべて).toEqual(['1+', '1件以上']);
    // A re-render does not pile up hidden readings.
    h.render();
    expect(h.tab('自分が出た会議').querySelector('b').children).toHaveLength(1);
    // Every page loaded: a real 0 is a visible 0 and the empty place is gone.
    h.state.nextCursor = null; h.render();
    const settled = h.tab('自分が出た会議').querySelector('b');
    expect([settled.textContent, settled.attributes['aria-label']]).toEqual(['0', '0件']);
    expect(settled.classList.contains('is-partial-zero')).toBe(false);
    expect(settled.children).toHaveLength(0);
  });

  it('keeps the known total on すべて while the other tabs stay lower bounds, including a partial 0', () => {
    const h = pageHarness([], { initialEntries: [dated('x', '2026-11-10', ['other'])], initialState: { nextCursor: 'older', totalCount: 60 } });
    expect(tabCounts(h)).toEqual({
      おすすめ: ['', PARTIAL_ZERO_READING], 自分が出た会議: ['', PARTIAL_ZERO_READING], 確認待ち: ['', PARTIAL_ZERO_READING], すべて: ['60', '60件'],
    });
    expect(h.tab('すべて').querySelector('b').classList.contains('is-partial-zero')).toBe(false);
  });

  it('keeps the period count places empty and silent before the first load', () => {
    const h = pageHarness([], { skipInitialRender: true, initialEntries: [], initialState: { loading: true } });
    h.render();
    for (const [text, label] of Object.values(h.periods())) { expect(text).toBe(''); expect(label).toBeNull(); }
    expect(Object.keys(h.periods())).toEqual(['今週', '先週', 'それより前']);
  });

  it('shows exact period counts, 0 included, once every page is loaded', () => {
    const h = pageHarness([], { initialEntries: [...thisWeek] });
    expect(h.periods()).toEqual({ 今週: ['2', '2件'], 先週: ['0', '0件'], それより前: ['0', '0件'] });
  });

  it('marks それより前 as a lower bound while pages remain and leaves its 0 empty', () => {
    const h = pageHarness([], { initialEntries: [...thisWeek, ...lastWeek, ...older], initialState: { nextCursor: 'older' } });
    // A loaded meeting older than last week proves both weeks are complete in newest-first pages.
    expect(h.periods()).toEqual({ 今週: ['2', '2件'], 先週: ['1', '1件'], それより前: ['1+', '1件以上'] });
    h.entries = [...thisWeek, ...lastWeek]; h.render();
    // Nothing older than last week is loaded yet: last week may continue on the next page.
    expect(h.periods()).toEqual({ 今週: ['2', '2件'], 先週: ['1+', '1件以上'], それより前: ['', PARTIAL_ZERO_READING] });
    h.entries = [...thisWeek]; h.render();
    expect(h.periods()).toEqual({ 今週: ['2+', '2件以上'], 先週: ['', PARTIAL_ZERO_READING], それより前: ['', PARTIAL_ZERO_READING] });
  });

  it('does not settle a period from a loaded meeting without scheduled_at', () => {
    const h = pageHarness([], { initialEntries: [...thisWeek, undated('u1')], initialState: { nextCursor: 'older' } });
    expect(h.periods()).toEqual({ 今週: ['2+', '2件以上'], 先週: ['', PARTIAL_ZERO_READING], それより前: ['', PARTIAL_ZERO_READING] });
    expect(h.undatedButton()).toBe('日時なし 1+');
    h.state.nextCursor = null; h.render();
    expect(h.periods()).toEqual({ 今週: ['2', '2件'], 先週: ['0', '0件'], それより前: ['0', '0件'] });
    expect(h.undatedButton()).toBe('日時なし 1');
  });

  it('keeps last week a lower bound when an undated meeting with a newer version date sorts before it', () => {
    // sortMeetings places this undated meeting by its version date (this week), ahead of last week's.
    const versioned = { meeting: { meeting_id: 'u', title: 'u', project_codes: ['alpha'], participant_ids: ['self'] }, minutes: [{ ...documentRecord('u'), versions: [{ version_id: 'u-v', created_at: '2026-11-11T01:00:00Z' }] }] };
    const page1 = sortMeetings([dated('l1', '2026-11-05'), versioned]);
    expect(page1.map(e => e.meeting.meeting_id)).toEqual(['u', 'l1']);
    const h = pageHarness([], { initialEntries: page1, initialState: { nextCursor: 'older' } });
    expect(h.periods()).toEqual({ 今週: ['0', '0件'], 先週: ['1+', '1件以上'], それより前: ['', PARTIAL_ZERO_READING] });
    h.entries = sortMeetings([...page1, dated('l2', '2026-11-04')]); h.state.nextCursor = null; h.render();
    expect(h.periods()).toEqual({ 今週: ['0', '0件'], 先週: ['2', '2件'], それより前: ['0', '0件'] });
  });

  it('does not trust the page order during a server search, so every period stays a lower bound', () => {
    const h = pageHarness([], { initialEntries: [...thisWeek, ...lastWeek, ...older, undated('u1')], initialState: { nextCursor: 'older' }, serverSearchActive: () => true });
    expect(h.periods()).toEqual({ 今週: ['2+', '2件以上'], 先週: ['1+', '1件以上'], それより前: ['1+', '1件以上'] });
    h.entries = [...thisWeek]; h.render();
    expect(h.periods()).toEqual({ 今週: ['2+', '2件以上'], 先週: ['', PARTIAL_ZERO_READING], それより前: ['', PARTIAL_ZERO_READING] });
    // A search that has read its last page is exact again.
    h.state.nextCursor = null; h.render();
    expect(h.periods()).toEqual({ 今週: ['2', '2件'], 先週: ['0', '0件'], それより前: ['0', '0件'] });
  });

  it('reserves a fixed place for up to two digits and "+" so tabs and period counts do not move when loading ends', () => {
    const css = readFileSync(new URL('../../ui/meeting-minutes-page.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.bb-minutes-table \.bb-ws-tabs--header \.bb-ws-tab-count \{[^}]*min-width:calc\(3\.4ch \+ 14px\)[^}]*tabular-nums/);
    expect(css).toMatch(/\.bb-minutes-table \.bb-ws-tab-count\.is-partial-zero \{[^}]*background:none/);
    expect(css).not.toMatch(/is-partial-zero[^{]*\{[^}]*(visibility|display)\s*:/);
    expect(css).toMatch(/\.mp-period-number \{[^}]*min-width:3\.4ch[^}]*tabular-nums/);
  });
});
