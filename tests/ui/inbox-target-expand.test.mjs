import { describe, expect, it, vi } from 'vitest';
import { createInboxUI } from '../../ui/inbox.js';
import { collectText, FakeDocument, findAll } from './graph-ui-harness.mjs';

// Opening one card's body in the cards layout expands that card only. The other
// card keeps its collapsed state through a re-read and until the body is closed.

const NOW = new Date('2026-10-18T03:00:00.000Z');
const SOURCES = [{ kind: 'assigned_task', label: 'タスク', group: 'task', status: 'ok' }];

function row(id, title, detail) {
  return {
    id,
    kind: 'assigned_task',
    group: 'task',
    title,
    detail,
    href: null,
    receivedAt: '2026-10-17T00:00:00.000Z',
    dueAt: null,
    blocking: false,
    units: 1,
    revision: 'r1',
  };
}

const FIRST = row('synthetic-first', '一つ目の行', '一つ目の本文');
const SECOND = row('synthetic-second', '二つ目の行', '二つ目の本文');

function fakePort() {
  return {
    readInbox: vi.fn(async () => ({ status: 'ok', sources: SOURCES, items: [FIRST, SECOND], dispositions: [] })),
    setDisposition: vi.fn(async () => ({ status: 'ok' })),
    runAction: vi.fn(async () => ({ status: 'ok' })),
  };
}

async function mount() {
  const document = new FakeDocument();
  const root = document.createElement('div');
  const port = fakePort();
  const view = createInboxUI({ root, document, port, layout: 'cards', now: () => NOW });
  await view.load();
  return { root, port, view };
}

const cardOf = (root, id) => findAll(root, (node) => node.attributes?.['data-inbox-item'] === id)[0];
const buttonNamed = (node, label) => findAll(node, (child) => child.tagName === 'BUTTON' && (child.textContent ?? '').trim() === label)[0];
const detailOf = (card) => findAll(card, (node) => node.tagName === 'SECTION' && node.className === 'bb-inbox-card-detail')[0];

function stateOf(root, item) {
  const card = cardOf(root, item.id);
  const detail = detailOf(card);
  return {
    expandedClass: card.className.split(' ').includes('is-expanded'),
    titleExpanded: buttonNamed(card, item.title).attributes['aria-expanded'],
    primaryExpanded: buttonNamed(card, '確認').attributes['aria-expanded'],
    detailHidden: Object.hasOwn(detail.attributes, 'hidden'),
    bodyShown: collectText(detail).includes(item.detail),
    closeShown: buttonNamed(detail, '閉じる') !== undefined,
  };
}

const COLLAPSED = { expandedClass: false, titleExpanded: 'false', primaryExpanded: 'false', detailHidden: true, bodyShown: false, closeShown: false };
const EXPANDED = { expandedClass: true, titleExpanded: 'true', primaryExpanded: 'true', detailHidden: false, bodyShown: true, closeShown: true };

describe('inbox cards: opening one body expands only that card', () => {
  it('starts with both synthetic cards collapsed and distinct', async () => {
    const { root } = await mount();
    expect(FIRST.id).not.toBe(SECOND.id);
    expect(stateOf(root, FIRST)).toEqual(COLLAPSED);
    expect(stateOf(root, SECOND)).toEqual(COLLAPSED);
  });

  it('expands the second card from 確認 and leaves the first card unchanged', async () => {
    const { root, port } = await mount();
    const firstBefore = stateOf(root, FIRST);
    buttonNamed(cardOf(root, SECOND.id), '確認').dispatch('click');
    expect(stateOf(root, SECOND)).toEqual(EXPANDED);
    expect(stateOf(root, FIRST)).toEqual(firstBefore);
    expect(stateOf(root, FIRST)).toEqual(COLLAPSED);
    expect(findAll(root, (node) => node.className?.split(' ').includes('is-expanded')).map((node) => node.attributes['data-inbox-item'])).toEqual([SECOND.id]);
    expect(port.runAction).not.toHaveBeenCalled();
    expect(port.setDisposition).not.toHaveBeenCalled();
  });

  it('expands the second card from its title the same way', async () => {
    const { root } = await mount();
    buttonNamed(cardOf(root, SECOND.id), SECOND.title).dispatch('click');
    expect(stateOf(root, SECOND)).toEqual(EXPANDED);
    expect(stateOf(root, FIRST)).toEqual(COLLAPSED);
  });

  it('keeps only the second card expanded across a re-read and re-render', async () => {
    const { root, port, view } = await mount();
    buttonNamed(cardOf(root, SECOND.id), '確認').dispatch('click');
    await view.load();
    expect(port.readInbox).toHaveBeenCalledTimes(2);
    expect(stateOf(root, SECOND)).toEqual(EXPANDED);
    expect(stateOf(root, FIRST)).toEqual(COLLAPSED);
    view.applyRoute({ tab: 'waiting', view: 'waiting' });
    expect(stateOf(root, SECOND)).toEqual(EXPANDED);
    expect(stateOf(root, FIRST)).toEqual(COLLAPSED);
  });

  it('closes the second card with 閉じる and leaves the first card collapsed', async () => {
    const { root, port } = await mount();
    buttonNamed(cardOf(root, SECOND.id), '確認').dispatch('click');
    buttonNamed(detailOf(cardOf(root, SECOND.id)), '閉じる').dispatch('click');
    expect(stateOf(root, SECOND)).toEqual(COLLAPSED);
    expect(stateOf(root, FIRST)).toEqual(COLLAPSED);
    expect(port.runAction).not.toHaveBeenCalled();
    expect(port.setDisposition).not.toHaveBeenCalled();
  });

  it('closes the second card with Escape and by pressing 確認 again', async () => {
    const { root } = await mount();
    buttonNamed(cardOf(root, SECOND.id), '確認').dispatch('click');
    detailOf(cardOf(root, SECOND.id)).dispatch('keydown', { key: 'Escape' });
    expect(stateOf(root, SECOND)).toEqual(COLLAPSED);
    expect(stateOf(root, FIRST)).toEqual(COLLAPSED);
    buttonNamed(cardOf(root, SECOND.id), '確認').dispatch('click');
    buttonNamed(cardOf(root, SECOND.id), '確認').dispatch('click');
    expect(stateOf(root, SECOND)).toEqual(COLLAPSED);
    expect(stateOf(root, FIRST)).toEqual(COLLAPSED);
  });

  it('moves the expansion to the first card when it is opened next', async () => {
    const { root } = await mount();
    buttonNamed(cardOf(root, SECOND.id), '確認').dispatch('click');
    buttonNamed(cardOf(root, FIRST.id), '確認').dispatch('click');
    expect(stateOf(root, FIRST)).toEqual(EXPANDED);
    expect(stateOf(root, SECOND)).toEqual(COLLAPSED);
  });
});
