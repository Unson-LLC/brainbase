import { describe, expect, it, vi } from 'vitest';
import {
  workspaceDetailEmpty,
  workspaceEmptyState,
  workspaceErrorCard,
  workspaceInlineNotice,
  workspaceLedger,
  workspaceLoadingCard,
  workspaceLoadingStage,
  workspaceNotice,
  workspaceNotificationCard,
} from '../../ui/workspace-kit.js';

const doc = {
  createElement(tagName) {
    return {
      tagName: tagName.toUpperCase(),
      attributes: {},
      children: [],
      listeners: {},
      textContent: '',
      append(...nodes) { this.children.push(...nodes); },
      setAttribute(name, value) { this.attributes[name] = String(value); },
      addEventListener(name, handler) { this.listeners[name] = handler; },
    };
  },
};

function text(node) {
  return node.textContent + node.children.map(text).join('');
}

function expectRegion(node, role, live) {
  expect(node.attributes.role).toBe(role);
  expect(node.attributes['aria-live']).toBe(live);
}

describe('static empty states', () => {
  it('keeps the empty message and action outside a live region', () => {
    const action = doc.createElement('button');
    const state = workspaceEmptyState(doc, { text: '登録はありません', action });
    expectRegion(state);
    expect(text(state)).toBe('登録はありません');
    expect(state.children[0].attributes['aria-hidden']).toBe('true');
    const message = state.children.find(child => child.tagName === 'P');
    const actions = state.children.find(child => child.className === 'bb-ws-empty-state-action');
    expect(message).toBeDefined();
    expect(actions).toBeDefined();
    expectRegion(message);
    expectRegion(actions);
    expect(message.textContent).toBe('登録はありません');
    expect(actions.children[0]).toBe(action);
  });

  it('hides the decorative mark in the unselected detail pane', () => {
    const detail = workspaceDetailEmpty(doc, { title: '未選択', text: '項目を選んでください' });
    expectRegion(detail);
    expect(detail.children[0].attributes['aria-hidden']).toBe('true');
    expect(text(detail)).toBe('?未選択項目を選んでください');
  });

  it('keeps table semantics without announcing the empty row', () => {
    const ledger = workspaceLedger(doc, { columns: ['名前'], rows: [], empty: '該当なし' });
    expectRegion(ledger, 'table');
    const row = ledger.children[1];
    expect(row.textContent).toBe('該当なし');
    expectRegion(row);
  });
});

describe('loading announcements', () => {
  it('announces the card title politely and hides the spinner', () => {
    const card = workspaceLoadingCard(doc);
    expectRegion(card, 'status', 'polite');
    expect(card.children[0].attributes['aria-hidden']).toBe('true');
    expect(text(card)).toBe('ロード中');
  });

  it.each([
    [{ detail: '一覧を取得中' }, '一覧を取得中'],
    [{ slow: true }, '時間がかかっています。このままお待ちください。'],
  ])('announces stage details without deferring them via aria-busy (%o)', (options, detail) => {
    const stage = workspaceLoadingStage(doc, options);
    expectRegion(stage, 'status', 'polite');
    expect(stage.attributes['aria-busy']).toBeUndefined();
    expect(stage.children[0].attributes['aria-hidden']).toBe('true');
    expect(stage.children[1].textContent).toBe('準備しています');
    expect(stage.children[2].textContent).toBe(detail);
  });
});

describe('fetch failures', () => {
  it.each([
    [undefined, 'danger', 'alert', 'エラー'],
    ['warning', 'warning', 'status', '注意'],
  ])('uses the implicit live setting for %s and exposes a labelled retry', (tone, appearance, role, label) => {
    const onRetry = vi.fn();
    const card = workspaceErrorCard(doc, {
      title: '一覧の取得失敗', message: '件数は不明です', tone, onRetry,
    });
    expectRegion(card, role);
    expect(card.className).toBe(`bb-ws-notification-card is-${appearance} bb-ws-error-card`);
    const [details, retry] = card.children;
    const summary = details.children[0];
    expect(summary.tagName).toBe('SUMMARY');
    expect(summary.attributes['aria-label']).toBe(`${label}：一覧の取得失敗の通知`);
    expect(text(details)).toContain('件数は不明です');
    expect(retry.tagName).toBe('BUTTON');
    expect(retry.attributes).toMatchObject({ type: 'button', 'aria-label': '一覧の取得失敗を再試行' });
    expect(onRetry).not.toHaveBeenCalled();
    retry.listeners.click();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('notice announcements', () => {
  it.each([
    [{}, 'status', 'polite'],
    [{ tone: 'warning' }, 'status', 'polite'],
    [{ tone: 'danger' }, 'alert', 'assertive'],
    [{ role: 'note' }, 'note', 'polite'],
  ])('announces the entire inline message for %o', (options, role, live) => {
    const notice = workspaceInlineNotice(doc, { text: '更新結果', ...options });
    expectRegion(notice, role, live);
    expect(notice.attributes['aria-atomic']).toBe('true');
  });

  it.each([
    ['info', undefined],
    ['warning', 'status'],
    ['danger', 'alert'],
  ])('uses only the implicit live setting for a %s notice', (tone, role) => {
    expectRegion(workspaceNotice(doc, { tone, text: '更新結果' }), role);
  });

  it('only assigns a role to notification cards when explicitly requested', () => {
    for (const tone of ['info', 'warning']) {
      expectRegion(workspaceNotificationCard(doc, { tone, content: '更新結果' }));
    }
    const card = workspaceNotificationCard(doc, { tone: 'warning', content: '更新結果', role: 'status' });
    expectRegion(card, 'status');
    expect(card.className).toBe('bb-ws-notification-card is-warning');
  });
});
