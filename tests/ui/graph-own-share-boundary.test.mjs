import { describe, expect, it, vi } from 'vitest';
import { createOwnObjectivesView, createOwnShareView } from '../../ui/graph-own-share.js';
import {
  buttonsNamed, FakeDocument, FakeElement, findAll, jsonResponse, section, type, visibleText,
} from './graph-ui-harness.mjs';

const byRole = (root, role) => findAll(root, node => node.getAttribute('role') === role);
const objective = (id, visibility) => ({ id, meaning: `目的${id}`, visibility, criteria: [], beneficiaries: [] });

function mount(createView, payload, options = {}) {
  const root = new FakeElement('div');
  const fetcher = vi.fn(async () => jsonResponse(200, { status: 'ok', ...payload }));
  const view = createView({ root, document: new FakeDocument(), autoLoad: false, fetcher, ...options });
  return { root, view, fetcher };
}

describe('original objective visibility in the private snapshot', () => {
  it.each([
    ['private', '本人だけ'],
    ['project', 'プロジェクト'],
    ['organization', '組織'],
    ['public', '公開'],
    ['partners', 'partners'],
    ['constructor', 'constructor'],
    ['  ', '未記録'],
    [undefined, '未記録'],
  ])('shows %s without changing the audience of the snapshot', async (visibility, expected) => {
    const { root, view } = mount(createOwnObjectivesView, { objectives: [objective('A', visibility)] });
    await view.load();
    view.select('A');
    const own = section(root, '持ち込んだ目的');
    expect(own.getAttribute('data-authority')).toBe('owner_private');
    expect(visibleText(own)).toContain('あなただけの記録');
    expect(visibleText(own)).toContain('読み取りのみ');
    const [term] = findAll(own, node => node.tagName === 'DT' && node.textContent === '公開範囲（自分のBrainbaseでの設定）');
    const fields = term.parentNode.children;
    expect(visibleText(fields[fields.indexOf(term) + 1])).toBe(expected);
  });
});

describe('empty responses', () => {
  it('distinguishes an empty snapshot from a submitted search with no matches', async () => {
    const { root, view, fetcher } = mount(createOwnShareView, { graphEmpty: true, results: [] });
    await view.search();
    expect(visibleText(root)).toContain('持ち込んだ記録はありません。');
    expect(byRole(root, 'table')).toHaveLength(0);

    const [form] = byRole(root, 'search');
    const input = type(form, 'q', '  田中  ');
    expect(findAll(form, node => node.tagName === 'LABEL' && node.getAttribute('for') === input.getAttribute('id')))
      .toHaveLength(1);
    expect(buttonsNamed(form, '名前・別名で探す')[0].getAttribute('type')).toBe('submit');
    fetcher.mockResolvedValueOnce(jsonResponse(200, { status: 'ok', graphEmpty: false, results: [], total: 0 }));
    const preventDefault = vi.fn();
    // Enter in a search field submits the form through the browser's default action.
    await form.dispatch('submit', { preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(view.state.applied).toBe('田中');
    const [table] = byRole(root, 'table');
    expect(table.getAttribute('aria-label')).toBe('持ち込んだ記録の一覧');
    expect(visibleText(table)).toContain('条件に合う記録は、持ち込んだ記録の中にありません。');
    expect(visibleText(root)).not.toContain('持ち込んだ記録はありません。');
  });

  it.each([false, undefined, 'true'])('requires explicit absence confirmation (%s)', async absenceConfirmed => {
    const { root, view } = mount(createOwnObjectivesView, { objectives: [], absenceConfirmed });
    await view.load();
    expect(visibleText(byRole(root, 'status')[0])).toContain('記録の有無を確かめられません。');
    expect(visibleText(root)).not.toContain('目的がありません。');
    expect(byRole(root, 'table')).toHaveLength(0);
  });

  it('clears selection when a reload confirms no remaining objectives', async () => {
    const { root, view, fetcher } = mount(createOwnObjectivesView, { objectives: [objective('A')] });
    await view.load();
    view.select('A');
    fetcher.mockResolvedValueOnce(jsonResponse(200, { status: 'ok', objectives: [], absenceConfirmed: true }));
    await view.load();
    expect(view.state.selectedId).toBeNull();
    expect(visibleText(root)).toContain('持ち込んだ記録には、目的がありません。');
    expect(byRole(root, 'table')).toHaveLength(0);
    expect(buttonsNamed(root, '閉じる')).toHaveLength(0);
  });
});

describe('keyboard and accessible selection', () => {
  it('uses native button activation and updates only the selected row until close', async () => {
    const { root, view } = mount(createOwnObjectivesView, { objectives: [objective('A'), objective('B')] });
    await view.load();
    const rows = () => byRole(root, 'row').filter(row => row.getAttribute('data-key'));
    const pressed = () => rows().map(row => row.getAttribute('aria-pressed'));
    expect(byRole(root, 'table')[0].getAttribute('aria-label')).toBe('持ち込んだ目的の一覧');
    expect(pressed()).toEqual(['false', 'false']);
    for (const [index, key] of ['Enter', ' '].entries()) {
      const row = rows()[index];
      expect(row.tagName).toBe('BUTTON');
      expect(row.getAttribute('type')).toBe('button');
      expect(row.getAttribute('aria-label')).toContain(index === 0 ? '目的A' : '目的B');
      const preventDefault = vi.fn();
      row.dispatch('keydown', { key, preventDefault });
      expect(preventDefault).not.toHaveBeenCalled();
      // FakeElement does not synthesize the native keyboard click.
      row.dispatch('click', { detail: 0 });
      expect(pressed()).toEqual(index === 0 ? ['true', 'false'] : ['false', 'true']);
    }
    buttonsNamed(root, '閉じる')[0].dispatch('click', { detail: 0 });
    expect(pressed()).toEqual(['false', 'false']);
  });

  it('handles Escape cancellation and restores focus to the drawer opener', async () => {
    const document = new FakeDocument();
    document.body = new FakeElement('body');
    document.defaultView = { matchMedia: () => ({ matches: true }) };
    document.createElement = tag => {
      const node = new FakeElement(tag);
      node.ownerDocument = document;
      node.focus = () => { document.activeElement = node; };
      if (tag === 'dialog') {
        node.classList = { add: name => { node.className += ` ${name}`; } };
        node.showModal = () => { node.open = true; };
        node.close = () => { node.open = false; };
      }
      return node;
    };
    const opener = document.createElement('button');
    opener.isConnected = true;
    const handover = { graphId: 'snapshot', digest: 'digest' };
    const { view } = mount(createOwnShareView, {
      handover, entity: { id: 'a', name: '記録A', aliases: [] }, incoming: [], outgoing: [],
    }, { document, presentation: 'details-only' });
    await view.openEntity('a', { opener, expectedHandover: handover });
    const [dialog] = document.body.children;
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(buttonsNamed(dialog, '閉じる')[0]);
    const [title] = findAll(dialog, node => node.getAttribute('id') === dialog.getAttribute('aria-labelledby'));
    expect(title.textContent).toBe('記録の詳細');
    const preventDefault = vi.fn();
    dialog.dispatch('cancel', { preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(dialog.open).toBe(false);
    expect(view.state.detail).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
