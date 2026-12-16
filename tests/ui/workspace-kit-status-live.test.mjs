import assert from 'node:assert/strict';
import { test } from 'node:test';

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

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.classList = {
      add: (...names) => { this.className = [...new Set([...this.className.split(' ').filter(Boolean), ...names])].join(' '); },
      remove: (...names) => { this.className = this.className.split(' ').filter(name => !names.includes(name)).join(' '); },
    };
  }

  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      this.children.push(child);
    }
  }

  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }

  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
  removeEventListener(name) { this.listeners.delete(name); }
}

class FakeDocument {
  createElement(tagName) { return new FakeElement(tagName); }
}

const doc = new FakeDocument();
const text = node => `${node?.textContent ?? ''}${(node?.children ?? []).map(text).join('')}`;
const findAll = (node, predicate, found = []) => {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) findAll(child, predicate, found);
  return found;
};
const byClass = (node, className) => findAll(node, item => String(item.className).split(' ').includes(className));

test('static empty states do not declare live-region roles', () => {
  const action = doc.createElement('button');
  const empty = workspaceEmptyState(doc, { text: 'まだ登録がありません。', action });
  assert.equal(empty.attributes.role, undefined);
  assert.equal(empty.attributes['aria-live'], undefined);
  assert.equal(text(empty), 'まだ登録がありません。');
  assert.equal(byClass(empty, 'bb-ws-empty-state-mark')[0].attributes['aria-hidden'], 'true');
  assert.equal(byClass(empty, 'bb-ws-empty-state-action')[0].children[0], action);

  const detail = workspaceDetailEmpty(doc, { mark: '?', title: '選ばれていません', text: '一覧の行を選ぶと詳細が出ます。' });
  assert.equal(detail.attributes.role, undefined);
  assert.equal(detail.attributes['aria-live'], undefined);
  assert.equal(byClass(detail, 'bb-ws-empty-mark')[0].attributes['aria-hidden'], 'true');
  assert.equal(text(detail), '?選ばれていません一覧の行を選ぶと詳細が出ます。');

  const ledger = workspaceLedger(doc, { columns: ['名前'], rows: [], empty: '取得できた項目はありません。' });
  assert.equal(ledger.attributes.role, 'table');
  const emptyRow = byClass(ledger, 'bb-ws-ledger-empty')[0];
  assert.equal(emptyRow.textContent, '取得できた項目はありません。');
  assert.equal(emptyRow.attributes.role, undefined);
  assert.equal(emptyRow.attributes['aria-live'], undefined);
});

test('loading cards and stages announce politely as status', () => {
  const card = workspaceLoadingCard(doc, { title: 'ロード中' });
  assert.equal(card.attributes.role, 'status');
  assert.equal(card.attributes['aria-live'], 'polite');
  assert.equal(byClass(card, 'bb-ws-loading-spinner')[0].attributes['aria-hidden'], 'true');
  assert.equal(text(card), 'ロード中');

  const stage = workspaceLoadingStage(doc, { title: '準備しています', detail: '正本を読込中' });
  assert.equal(stage.attributes.role, 'status');
  assert.equal(stage.attributes['aria-live'], 'polite');
  assert.equal(stage.attributes['aria-busy'], undefined);
  assert.equal(byClass(stage, 'bb-ws-loading-stage-mark')[0].attributes['aria-hidden'], 'true');
  assert.equal(byClass(stage, 'bb-ws-loading-stage-title')[0].textContent, '準備しています');
  assert.equal(byClass(stage, 'bb-ws-loading-stage-detail')[0].textContent, '正本を読込中');
});

test('fetch failure cards use alert for errors and status for warnings', () => {
  let retried = 0;
  const failure = workspaceErrorCard(doc, {
    title: '一覧を読めませんでした',
    message: '理由: 通信に失敗しました。0件ではありません。',
    onRetry: () => { retried += 1; },
    open: true,
  });
  assert.equal(failure.className, 'bb-ws-notification-card is-danger bb-ws-error-card');
  assert.equal(failure.attributes.role, 'alert');
  assert.equal(failure.attributes['aria-live'], undefined);
  const failureSummary = findAll(failure, node => node.tagName === 'SUMMARY')[0];
  assert.equal(failureSummary.attributes['aria-label'], 'エラー：一覧を読めませんでしたの通知');
  assert.equal(text(failure).includes('0件ではありません。'), true);
  const retry = byClass(failure, 'bb-ws-button')[0];
  assert.equal(retry.attributes.type, 'button');
  retry.listeners.get('click')();
  assert.equal(retried, 1);

  const warning = workspaceErrorCard(doc, { title: '一部を読めませんでした', message: '範囲は未確認です。', tone: 'warning' });
  assert.equal(warning.className, 'bb-ws-notification-card is-warning bb-ws-error-card');
  assert.equal(warning.attributes.role, 'status');
  assert.equal(warning.attributes['aria-live'], undefined);
  assert.equal(findAll(warning, node => node.tagName === 'SUMMARY')[0].attributes['aria-label'], '注意：一部を読めませんでしたの通知');
});

test('inline notices pair role with explicit live-region politeness', () => {
  const success = workspaceInlineNotice(doc, { text: '保存しました。' });
  assert.equal(success.attributes.role, 'status');
  assert.equal(success.attributes['aria-live'], 'polite');
  assert.equal(success.attributes['aria-atomic'], 'true');

  const danger = workspaceInlineNotice(doc, { text: '取得に失敗しました。', tone: 'danger' });
  assert.equal(danger.attributes.role, 'alert');
  assert.equal(danger.attributes['aria-live'], 'assertive');
  assert.equal(danger.attributes['aria-atomic'], 'true');

  const warning = workspaceInlineNotice(doc, { text: '一部が未確認です。', tone: 'warning' });
  assert.equal(warning.attributes.role, 'status');
  assert.equal(warning.attributes['aria-live'], 'polite');

  const custom = workspaceInlineNotice(doc, { text: '補足です。', role: 'note' });
  assert.equal(custom.attributes.role, 'note');
  assert.equal(custom.attributes['aria-live'], 'polite');
});

test('notices and notification cards keep status semantics scoped to warnings and explicit roles', () => {
  assert.equal(workspaceNotice(doc, { text: '情報です。' }).attributes.role, undefined);
  const warning = workspaceNotice(doc, { label: '移行', text: '必要です。', tone: 'warning' });
  assert.equal(warning.attributes.role, 'status');
  assert.equal(warning.attributes['aria-live'], undefined);
  const danger = workspaceNotice(doc, { text: '失敗しました。', tone: 'danger' });
  assert.equal(danger.attributes.role, 'alert');
  assert.equal(danger.attributes['aria-live'], undefined);

  const plainCard = workspaceNotificationCard(doc, { tone: 'info', content: '本文' });
  assert.equal(plainCard.attributes.role, undefined);
  const statusCard = workspaceNotificationCard(doc, { tone: 'warning', content: '本文', role: 'status' });
  assert.equal(statusCard.attributes.role, 'status');
  assert.equal(statusCard.className, 'bb-ws-notification-card is-warning');
});
