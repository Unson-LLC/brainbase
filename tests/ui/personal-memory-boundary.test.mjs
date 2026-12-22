import { describe, expect, it, vi } from 'vitest';
import { createPersonalMemoryUI } from '../../ui/personal-memory.js';
import { buttonsNamed, collectText, control, FakeDocument, findAll, section, visibleText, waitFor } from './graph-ui-harness.mjs';

const memory = {
  id: 'm-private', kind: 'work', state: 'active', text: '午前は設計に集中する',
  origin: { organizationLabel: '架空商事' }, recallScope: 'organization',
};

async function mount({ owner = true, items = [memory], inline = false, ...options } = {}) {
  const document = new FakeDocument();
  const root = document.createElement('div');
  const rail = inline ? null : document.createElement('aside');
  const port = {
    isOwner: () => owner,
    listMemories: vi.fn(async () => ({ status: 'ok', items })),
    readMemory: vi.fn(async () => ({ status: 'ok', item: memory })),
    countJudgmentsUsing: vi.fn(async () => ({ status: 'ok', counts: {} })),
    listJudgmentsUsing: vi.fn(async () => ({ status: 'ok', items: [], total: 0 })),
  };
  const view = createPersonalMemoryUI({ document, root, rail, port, ...options });
  await view.load();
  return { root, rail, port, view };
}

function named(root, label) {
  const matches = findAll(root, node => node.attributes?.['aria-label'] === label);
  expect(matches).toHaveLength(1);
  return matches[0];
}

describe('personal memory ownership and promotion', () => {
  it.each([false, null, 'true'])('blocks deep links and subsequent navigation for isOwner() = %j', async owner => {
    const { root, rail, view, port } = await mount({ owner, route: { memoryId: memory.id } });
    view.applyRoute({ kinds: ['work'], memoryId: 'another' });
    view.openMemory(memory.id);
    await view.load();

    expect(visibleText(root)).toContain('この画面は本人だけが見られます');
    expect(collectText(root)).not.toContain(memory.text);
    expect(rail.children).toHaveLength(0);
    expect(control(root, 'query')).toBeUndefined();
    for (const read of [port.listMemories, port.readMemory, port.countJudgmentsUsing, port.listJudgmentsUsing]) {
      expect(read).not.toHaveBeenCalled();
    }
  });

  it('keeps organization-scoped recall private and offers no promotion or sharing action', async () => {
    const { root, rail } = await mount({ route: { memoryId: memory.id } });
    expect(visibleText(root)).toContain('この画面はあなただけが見ています。組織の管理者も読めません。');
    expect(visibleText(rail)).toContain(memory.text);
    expect(visibleText(rail)).toContain('架空商事の仕事でだけ使われます');
    for (const host of [root, rail]) {
      const actions = findAll(host, node => ['BUTTON', 'A', 'FORM', 'INPUT'].includes(node.tagName)
        || ['button', 'link'].includes(node.attributes?.role));
      expect(actions.length).toBeGreaterThan(0);
      for (const action of actions) {
        const attrs = action.attributes;
        const label = [collectText(action), attrs['aria-label'], attrs.title, attrs.href, attrs.action, attrs.value];
        expect(label.join(' ')).not.toMatch(/昇格|共有|公開|組織に渡す|promot|share|publish/iu);
      }
    }
  });
});

describe('personal memory empty states', () => {
  it('offers candidate review by link in preference to the CLI hint when there are no memories', async () => {
    const { root } = await mount({ items: [], candidatesHref: '#candidates', candidatesCommand: 'brainbase onboard:candidates' });
    expect(visibleText(root)).toContain('まだ記憶はありません。');
    const links = findAll(root, node => node.tagName === 'A' && collectText(node) === '候補の確認を開く');
    expect(links.map(link => link.getAttribute('href'))).toEqual(['#candidates']);
    expect(collectText(root)).not.toContain('brainbase onboard:candidates');
  });

  it('shows no onboarding prompt when the state filter hides existing memories', async () => {
    const { root, view } = await mount({ route: { states: ['retracted'] }, candidatesHref: '#candidates' });
    expect(visibleText(root)).toContain('絞り込みに合う記憶はありません。');
    expect(collectText(root)).not.toMatch(/まだ記憶はありません|候補の確認|午前は設計に集中する/u);
    view.applyRoute({});
    expect(visibleText(root)).toContain(memory.text);
  });
});

describe('personal memory accessible names and states', () => {
  it('exposes the search field, filter expansion, selected options and named reset', async () => {
    const { root } = await mount({ route: { kinds: ['work'] } });
    const search = named(root, '記憶の絞り込み');
    expect(search.getAttribute('role')).toBe('search');
    expect(control(search, 'query').getAttribute('aria-label')).toBe('語句で探す');
    const chip = () => buttonsNamed(root, '種類：仕事')[0];
    expect(chip().getAttribute('aria-haspopup')).toBe('true');
    expect(chip().getAttribute('aria-expanded')).toBe('false');
    chip().dispatch('click');
    expect(chip().getAttribute('aria-expanded')).toBe('true');
    const group = named(root, '種類');
    expect(group.getAttribute('role')).toBe('group');
    expect(buttonsNamed(group, '仕事')[0].getAttribute('aria-pressed')).toBe('true');
    expect(buttonsNamed(group, '自分')[0].getAttribute('aria-pressed')).toBe('false');
    named(root, '種類の絞り込みを外す').dispatch('click');
    await waitFor(() => buttonsNamed(root, '種類：すべて')[0]);
    expect(buttonsNamed(root, '種類：すべて')[0].getAttribute('aria-expanded')).toBe('false');
  });

  it('tracks selection as the owner opens and closes inline detail', async () => {
    const { root } = await mount({ inline: true });
    const table = () => named(root, 'あなたの記憶');
    const row = () => named(table(), memory.text);
    expect(table().getAttribute('role')).toBe('table');
    expect(row().getAttribute('role')).toBe('row');
    expect(row().getAttribute('aria-pressed')).toBe('false');
    row().dispatch('click');
    const detail = section(root, '記憶の詳細');
    await waitFor(() => visibleText(detail).includes(memory.text));
    expect(row().getAttribute('aria-pressed')).toBe('true');
    named(detail, '記憶の詳細を閉じる').dispatch('click');
    expect(row().getAttribute('aria-pressed')).toBe('false');
    expect(collectText(section(root, '記憶の詳細'))).not.toContain(memory.text);
  });
});
