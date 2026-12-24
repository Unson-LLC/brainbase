import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WORKSPACE_UNDO_TOAST_DURATION,
  workspaceDecisionReceipt,
  workspaceImpactPreview,
  workspaceJudgmentChip,
  workspaceNavBadge,
  workspaceProjectMonogram,
  workspaceScopeBadge,
  workspaceUndoToast,
} from '../../ui/workspace-kit.js';

class FakeClassList {
  constructor(owner) { this.owner = owner; }
  add(...names) {
    const set = new Set(this.owner.className.split(/\s+/u).filter(Boolean));
    for (const name of names) set.add(name);
    this.owner.className = [...set].join(' ');
  }
  remove(...names) {
    this.owner.className = this.owner.className.split(/\s+/u).filter((name) => !names.includes(name)).join(' ');
  }
  contains(name) { return this.owner.className.split(/\s+/u).includes(name); }
  toggle(name) {
    if (this.contains(name)) { this.remove(name); return false; }
    this.add(name); return true;
  }
}

class FakeElement {
  constructor(doc, tagName) {
    this.ownerDocument = doc;
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.textContent = '';
    this.hidden = false;
    this.parentNode = null;
    this.classList = new FakeClassList(this);
  }
  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      child.parentNode = this;
      this.children.push(child);
    }
  }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  remove() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    this.parentNode = null;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); if (String(name).toLowerCase() === 'class') this.className = String(value); }
  getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; }
  removeAttribute(name) { delete this.attributes[name]; if (String(name).toLowerCase() === 'class') this.className = ''; }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
  removeEventListener(name, callback) { if (this.listeners.get(name) === callback) this.listeners.delete(name); }
  dispatch(name, event = {}) { return this.listeners.get(name)?.({ preventDefault() {}, target: this, ...event }); }
  click() { this.dispatch('click'); }
  focus() { this.ownerDocument.activeElement = this; }
}

class FakeDocument {
  constructor({ reduced = false } = {}) {
    this.defaultView = { matchMedia: () => ({ matches: reduced }) };
    this.body = this.createElement('body');
  }
  createElement(tagName) { return new FakeElement(this, tagName); }
  createElementNS(_namespace, tagName) { return new FakeElement(this, tagName); }
}

const doc = new FakeDocument();
const text = (node) => `${node?.textContent ?? ''}${(node?.children ?? []).map(text).join('')}`;
const findAll = (node, predicate, found = []) => {
  if (!node) return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) findAll(child, predicate, found);
  return found;
};
const byClass = (node, className) => findAll(node, (item) => String(item.className).split(/\s+/u).includes(className));
const buttons = (node) => findAll(node, (item) => item.tagName === 'BUTTON');
const buttonNamed = (node, label) => buttons(node).find((item) => text(item) === label);
const serialize = (node) => {
  if (node === null || node === undefined) return node;
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(serialize);
  if (!('tagName' in node)) return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, serialize(value)]));
  const attrs = Object.fromEntries(Object.entries(node.attributes ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  return {
    tag: node.tagName,
    className: node.className,
    attrs,
    text: node.textContent,
    children: (node.children ?? []).map(serialize),
  };
};

afterEach(() => vi.useRealTimers());

describe('UI refresh shared parts: ProjectMonogram', () => {
  it('draws a 16/20px initial monogram from CSS variables', () => {
    const monogram = workspaceProjectMonogram(doc, { name: '雲孫プロジェクト', size: 20 });
    expect(monogram.className).toContain('bb-project-monogram');
    expect(monogram.className).toContain('is-20');
    expect(monogram.attributes['data-initial']).toBe('雲');
    expect(monogram.attributes['aria-label']).toBe('雲孫プロジェクト');
    expect(monogram.children).toHaveLength(0);

    const small = workspaceProjectMonogram(doc, { name: 'atlas', size: 16 });
    expect(small.className).toContain('is-16');
    expect(small.attributes['data-initial']).toBe('A');
  });

  it('keeps registered image compatibility and switches to a monogram when explicitly requested', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const registered = workspaceProjectMonogram(doc, { name: 'Atlas導入', icon: png, size: 16 });
    expect(registered.className).toContain('bb-project-monogram');
    expect(registered.className).toContain('is-registered');
    expect(registered.className).toContain('is-16');
    expect(registered.children).toHaveLength(1);
    expect(registered.children[0].tagName).toBe('IMG');
    expect(registered.children[0].attributes.src).toBe(png);

    const explicit = workspaceProjectMonogram(doc, { name: 'Atlas導入', icon: png, monogram: true });
    expect(explicit.className).not.toContain('is-registered');
    expect(explicit.attributes['data-initial']).toBe('A');
    expect(explicit.children).toHaveLength(0);
  });

  it('marks the restricted state with an accessible lock label', () => {
    const restricted = workspaceProjectMonogram(doc, { name: 'Atlas導入', restricted: true, size: 20 });
    expect(restricted.className).toContain('is-restricted');
    expect(restricted.attributes['data-restricted']).toBe('true');
    expect(restricted.attributes['aria-label']).toContain('公開範囲限定');
    const lock = byClass(restricted, 'bb-project-monogram-lock')[0];
    expect(lock.attributes['aria-label']).toBe('公開範囲限定');
    expect(lock.attributes.title).toBe('公開範囲限定');
    const icon = byClass(lock, 'bb-project-monogram-lock-icon')[0];
    expect(icon.attributes['aria-hidden']).toBe('true');
  });
});

describe('UI refresh shared parts: NavBadge', () => {
  it('shows 0 hidden, numbers, and caps at 99+', () => {
    const zero = workspaceNavBadge(doc, 0);
    expect(zero.hidden).toBe(true);
    expect(zero.attributes.hidden).toBe('');
    expect(zero.attributes['data-empty']).toBe('true');
    expect(text(zero)).toBe('0');

    const five = workspaceNavBadge(doc, 5);
    expect(five.hidden).toBe(false);
    expect(text(five)).toBe('5');
    expect(five.attributes['aria-label']).toBe('5件');

    const many = workspaceNavBadge(doc, { count: 123, ariaLabel: '123件以上' });
    expect(text(many)).toBe('99+');
    expect(many.attributes['data-count']).toBe('99+');
    expect(many.attributes['aria-label']).toBe('123件以上');
  });

  it('keeps the existing area-nav badge classes through the shared helper', () => {
    const navBadge = workspaceNavBadge(doc, 3, { className: 'bb-area-count', ariaLabel: '待っているもの3件' });
    expect(navBadge.className).toBe('bb-area-count');
    expect(navBadge.attributes['aria-label']).toBe('待っているもの3件');
    expect(text(navBadge)).toBe('3');
  });
});

describe('UI refresh shared parts: ScopeBadge', () => {
  it('distinguishes 個人メモ, プロジェクト and 全社 by icon, Japanese label and frame class', () => {
    const personal = workspaceScopeBadge(doc, { scope: 'personal' });
    expect(personal.className).toContain('is-personal');
    expect(personal.attributes['data-scope']).toBe('personal');
    expect(text(personal)).toBe('個人メモ');
    const personalIcon = byClass(personal, 'bb-ws-scope-badge-icon')[0];
    expect(personalIcon.attributes['aria-hidden']).toBe('true');
    expect(byClass(personal, 'bb-ws-scope-badge-label')[0].textContent).toBe('個人メモ');

    const project = workspaceScopeBadge(doc, { scope: 'project', projectName: 'Atlas導入' });
    expect(project.className).toContain('is-project');
    expect(byClass(project, 'bb-project-monogram')[0].attributes['data-initial']).toBe('A');
    expect(byClass(project, 'bb-ws-scope-badge-label')[0].textContent).toBe('Atlas導入');

    const company = workspaceScopeBadge(doc, { scope: 'company' });
    expect(company.className).toContain('is-company');
    expect(text(company)).toBe('全社');
    const companyIcon = byClass(company, 'bb-ws-scope-badge-icon')[0];
    expect(companyIcon.attributes['aria-hidden']).toBe('true');
    expect(byClass(company, 'bb-ws-scope-badge-label')[0].textContent).toBe('全社');
  });

  it('keeps the 確かめ待ち state as an adjacent labelled label', () => {
    const pending = workspaceScopeBadge(doc, { scope: 'project', projectName: 'Atlas導入', state: 'pending' });
    expect(pending.className).toContain('is-pending');
    expect(pending.attributes['data-state']).toBe('pending');
    const state = byClass(pending, 'bb-ws-scope-badge-state')[0];
    expect(state.textContent).toBe('確かめ待ち');
    expect(state.attributes['aria-label']).toBe('確かめ待ち');
    expect(state.attributes.title).toBe('確かめ待ち');
    expect(pending.attributes.title).toContain('確かめ待ち');
  });
});

describe('UI refresh shared parts: DecisionReceipt', () => {
  it('does not render without an href or data-target', () => {
    expect(workspaceDecisionReceipt(doc, { summary: '判断の文' })).toBeNull();
    expect(workspaceDecisionReceipt(doc, { href: '', dataTarget: '   ' })).toBeNull();
  });

  it('renders the base receipt with scope, version, reuse, open and opt-out actions', () => {
    const opened = [];
    const skipped = [];
    const receipt = workspaceDecisionReceipt(doc, {
      status: 'recorded',
      summary: '来週は顧客案内を優先する。',
      scope: 'project',
      projectName: 'Atlas導入',
      version: 3,
      reuseCount: 2,
      href: '/judgment/42',
      onOpen: () => opened.push('open'),
      onSkip: () => skipped.push('skip'),
    });
    expect(receipt.className).toContain('bb-ws-decision-receipt');
    expect(receipt.className).toContain('is-recorded');
    expect(receipt.attributes.role).toBe('status');
    expect(byClass(receipt, 'bb-ws-decision-receipt-title')[0].textContent).toBe('判断に記録');
    expect(byClass(receipt, 'bb-ws-decision-receipt-summary')[0].textContent).toBe('来週は顧客案内を優先する。');
    expect(byClass(receipt, 'bb-ws-scope-badge').length).toBe(1);
    expect(byClass(receipt, 'bb-ws-decision-receipt-version')[0].textContent).toBe('版 3');
    expect(byClass(receipt, 'bb-ws-decision-receipt-reuse')[0].textContent).toBe('再利用 2回');
    expect(byClass(receipt, 'bb-ws-decision-receipt-state')).toHaveLength(0);
    expect(byClass(receipt, 'bb-ws-decision-receipt-check')[0].attributes['aria-hidden']).toBe('true');
    const open = byClass(receipt, 'bb-ws-decision-receipt-open')[0];
    expect(open.tagName).toBe('A');
    expect(open.attributes.href).toBe('/judgment/42');
    expect(text(open)).toBe('判断で開く');
    open.click();
    const skip = buttonNamed(receipt, '記録しない');
    expect(skip).toBeTruthy();
    skip.click();
    expect(opened).toEqual(['open']);
    expect(skipped).toEqual(['skip']);
  });

  it('uses a data-target button when only data-target is provided, and allows omitting the summary', () => {
    const opened = [];
    const receipt = workspaceDecisionReceipt(doc, { status: 'recorded', dataTarget: 'judgment:7', onOpen: () => opened.push('open') });
    expect(byClass(receipt, 'bb-ws-decision-receipt-summary')).toHaveLength(0);
    const open = byClass(receipt, 'bb-ws-decision-receipt-open')[0];
    expect(open.tagName).toBe('BUTTON');
    expect(open.attributes['data-target']).toBe('judgment:7');
    open.click();
    expect(opened).toEqual(['open']);
  });

  it('offers 判断で開く only once recorded, and needs no destination before that', () => {
    for (const status of ['recording', 'failed', 'skipped']) {
      for (const destination of [{}, { href: '/judgment/1' }]) {
        const receipt = workspaceDecisionReceipt(doc, { status, summary: '判断の文', ...destination });
        expect(receipt.className).toContain(`is-${status}`);
        expect(text(receipt)).not.toContain('判断で開く');
        expect(byClass(receipt, 'bb-ws-decision-receipt-check')).toHaveLength(0);
      }
    }
    const recording = workspaceDecisionReceipt(doc, { status: 'recording' });
    expect(byClass(recording, 'bb-ws-decision-receipt-title')[0].textContent).toBe('判断に記録');
    expect(byClass(recording, 'bb-ws-decision-receipt-state')[0].textContent).toBe('記録中');
  });

  it('titles the skipped state 記録しない and offers only 戻す', () => {
    const undone = [];
    const receipt = workspaceDecisionReceipt(doc, {
      status: 'skipped',
      summary: '記録しない判断',
      href: '/judgment/1',
      onUndo: () => undone.push('undo'),
    });
    expect(receipt.className).toContain('is-skipped');
    expect(byClass(receipt, 'bb-ws-decision-receipt-title')[0].textContent).toBe('記録しない');
    expect(byClass(receipt, 'bb-ws-decision-receipt-state')).toHaveLength(0);
    expect(buttons(receipt).map(text)).toEqual(['戻す']);
    const undo = buttonNamed(receipt, '戻す');
    expect(undo).toBeTruthy();
    undo.click();
    expect(undone).toEqual(['undo']);
  });

  it('draws the failed state as an alert with 再試行', () => {
    const retried = [];
    const receipt = workspaceDecisionReceipt(doc, {
      status: 'failed',
      summary: '記録に失敗した判断',
      href: '/judgment/1',
      onRetry: () => retried.push('retry'),
    });
    expect(receipt.className).toContain('is-failed');
    expect(receipt.attributes.role).toBe('alert');
    expect(byClass(receipt, 'bb-ws-decision-receipt-state')[0].textContent).toBe('記録失敗');
    const retry = buttonNamed(receipt, '再試行');
    expect(retry).toBeTruthy();
    retry.click();
    expect(retried).toEqual(['retry']);
  });
});

describe('UI refresh shared parts: JudgmentChip', () => {
  it('does not render without an href or data-target', () => {
    expect(workspaceJudgmentChip(doc, { name: '案内を優先する', version: 1 })).toBeNull();
  });

  it('renders a 1.5px icon, name and version and navigates to detail', () => {
    const opened = [];
    const chip = workspaceJudgmentChip(doc, {
      name: '案内を優先する',
      version: 7,
      href: '/judgment/9',
      onOpen: () => opened.push('open'),
    });
    expect(chip.tagName).toBe('A');
    expect(chip.attributes.href).toBe('/judgment/9');
    expect(chip.className).toContain('is-normal');
    const icon = byClass(chip, 'bb-ws-judgment-chip-icon')[0];
    expect(icon.attributes['aria-hidden']).toBe('true');
    expect(icon.tagName).toBe('SVG');
    expect(byClass(chip, 'bb-ws-judgment-chip-name')[0].textContent).toBe('案内を優先する');
    expect(byClass(chip, 'bb-ws-judgment-chip-version')[0].textContent).toBe('版 7');
    chip.click();
    expect(opened).toEqual(['open']);
  });

  it('adds the warning-colored conflict label 判断と食い違い', () => {
    const chip = workspaceJudgmentChip(doc, { name: '案内を優先する', version: 2, status: 'conflict', dataTarget: 'j:1' });
    expect(chip.tagName).toBe('BUTTON');
    expect(chip.className).toContain('is-conflict');
    expect(byClass(chip, 'bb-ws-judgment-chip-conflict')[0].textContent).toBe('判断と食い違い');
  });

  it('strikes expired names and offers 新版を見る', () => {
    const chip = workspaceJudgmentChip(doc, { name: '古い判断', version: 1, status: 'expired', href: '/judgment/1' });
    expect(chip.className).toContain('is-expired');
    expect(byClass(chip, 'bb-ws-judgment-chip-name')[0].className).toBe('bb-ws-judgment-chip-name');
    expect(byClass(chip, 'bb-ws-judgment-chip-new')[0].textContent).toBe('新版を見る');
  });

  it('truncates long names at 12 characters and keeps the full name in title', () => {
    const longName = 'クライアントへの返答案内を優先する';
    const chip = workspaceJudgmentChip(doc, { name: longName, version: 4, href: '/judgment/10' });
    const expected = `${[...longName].slice(0, 12).join('')}…`;
    expect(byClass(chip, 'bb-ws-judgment-chip-name')[0].textContent).toBe(expected);
    expect(chip.attributes.title).toBe(longName);
    expect(chip.className).toContain('is-truncated');
  });
});

describe('UI refresh shared parts: ImpactPreview', () => {
  const byTag = (node, tag) => findAll(node, (item) => item.tagName === tag);

  it('renders the calculating state inline with a disabled primary confirm', () => {
    const preview = workspaceImpactPreview(doc, { status: 'calculating' });
    expect(preview.tagName).toBe('SECTION');
    expect(preview.className).toBe('bb-ws-impact-preview is-calculating');
    expect(preview.attributes['data-presentation']).toBe('inline');
    expect(byClass(preview, 'bb-ws-impact-preview-status')[0].textContent).toBe('計算中');
    expect(byTag(preview, 'DIALOG')).toHaveLength(0);
    const primary = findAll(preview, (item) => item.className.includes('is-primary'));
    expect(primary).toHaveLength(1);
    expect(primary[0].attributes.disabled).toBe('');
  });

  it('renders 影響なし and 影響あり with diff, audience, AI count and pending count', () => {
    const none = workspaceImpactPreview(doc, { status: 'none' });
    expect(byClass(none, 'bb-ws-impact-preview-status')[0].textContent).toBe('影響なし');
    expect(byClass(none, 'bb-ws-impact-preview-confirm')[0].attributes.disabled).toBeUndefined();

    const confirmed = [];
    const affected = workspaceImpactPreview(doc, {
      status: 'affected',
      before: '個人メモ',
      after: 'プロジェクト',
      audience: ['佐藤さん', '開発チーム'],
      aiCount: 3,
      pendingCount: 2,
      onConfirm: () => confirmed.push('confirm'),
    });
    expect(byClass(affected, 'bb-ws-impact-preview-status')[0].textContent).toBe('影響あり');
    expect(byClass(affected, 'bb-ws-impact-preview-old')[0].textContent).toBe('個人メモ');
    expect(byClass(affected, 'bb-ws-impact-preview-new')[0].textContent).toBe('プロジェクト');
    expect(text(byClass(affected, 'bb-ws-impact-preview-diff')[0])).toBe('旧個人メモ→新プロジェクト');
    const rows = byClass(affected, 'bb-ws-impact-preview-row').map(text);
    expect(rows).toEqual([
      '見えるようになる人佐藤さん、開発チーム',
      '適用される AI3',
      '保留中の処理2件',
    ]);
    const primary = findAll(affected, (item) => item.className.includes('is-primary'));
    expect(primary).toHaveLength(1);
    expect(primary[0].attributes.disabled).toBeUndefined();
    primary[0].click();
    expect(confirmed).toEqual(['confirm']);
  });

  it('renders 取得失敗 with a disabled confirm and one-line reason', () => {
    const preview = workspaceImpactPreview(doc, { status: 'failed', reason: '通信できませんでした' });
    expect(byClass(preview, 'bb-ws-impact-preview-status')[0].textContent).toBe('取得失敗');
    expect(byClass(preview, 'bb-ws-impact-preview-reason')[0].textContent).toBe('理由: 通信できませんでした');
    const confirm = byClass(preview, 'bb-ws-impact-preview-confirm')[0];
    expect(confirm.attributes.disabled).toBe('');
  });
});

describe('UI refresh shared parts: UndoToast', () => {
  it('shows a non-blocking bottom-left toast with undo and optional judgment link', () => {
    const undone = [];
    const toast = workspaceUndoToast(doc, {
      message: '「片付ける」を実行しました。',
      href: '/judgment/5',
      autoDismiss: false,
      onUndo: () => undone.push('undo'),
    });
    expect(toast.className).toBe('bb-ws-undo-toast is-visible');
    expect(toast.attributes.role).toBe('status');
    expect(toast.attributes['aria-live']).toBe('polite');
    expect(byClass(toast, 'bb-ws-undo-toast-message')[0].textContent).toBe('「片付ける」を実行しました。');
    expect(byClass(toast, 'bb-ws-undo-toast-open')[0].attributes.href).toBe('/judgment/5');
    const undo = buttonNamed(toast, '元に戻す');
    expect(undo).toBeTruthy();
    undo.click();
    expect(undone).toEqual(['undo']);
    toast.destroy();
  });

  it('does not offer 元に戻す when the action cannot be undone', () => {
    const sent = workspaceUndoToast(doc, { message: '送信しました。', sent: true, autoDismiss: false });
    expect(buttonNamed(sent, '元に戻す')).toBeUndefined();
    const disabled = workspaceUndoToast(doc, { message: '送信しました。', undoable: false, autoDismiss: false });
    expect(buttonNamed(disabled, '元に戻す')).toBeUndefined();
    sent.destroy();
    disabled.destroy();
  });

  it('draws the undone and failed states', () => {
    const undone = workspaceUndoToast(doc, { status: 'undone', message: '片付ける', autoDismiss: false });
    expect(undone.className).toContain('is-undone');
    expect(byClass(undone, 'bb-ws-undo-toast-state')[0].textContent).toBe('元に戻しました');
    expect(buttonNamed(undone, '元に戻す')).toBeUndefined();

    const retried = [];
    const failed = workspaceUndoToast(doc, { status: 'failed', message: '片付ける', autoDismiss: false, onUndo: () => retried.push('retry') });
    expect(failed.className).toContain('is-failed');
    expect(byClass(failed, 'bb-ws-undo-toast-state')[0].textContent).toBe('元に戻せませんでした');
    buttonNamed(failed, '再試行').click();
    expect(retried).toEqual(['retry']);
    undone.destroy();
    failed.destroy();
  });

  it('closes the undone state after 6 seconds but keeps a failed undo open', () => {
    vi.useFakeTimers();
    const docNode = new FakeDocument();
    const undone = workspaceUndoToast(docNode, { status: 'undone', message: '片付ける' });
    const failed = workspaceUndoToast(docNode, { status: 'failed', message: '片付ける' });
    docNode.body.append(undone, failed);
    vi.advanceTimersByTime(5999);
    expect(undone.classList.contains('is-dismissing')).toBe(false);
    vi.runAllTimers();
    expect(docNode.body.children).toEqual([failed]);
  });

  it('dismisses after 6 seconds through workspaceDismissNotification and cleans up timers', () => {
    vi.useFakeTimers();
    const timedOut = [];
    const docNode = new FakeDocument();
    const toast = workspaceUndoToast(docNode, { message: '実行しました。', onTimeout: () => timedOut.push('timeout') });
    docNode.body.append(toast);
    expect(WORKSPACE_UNDO_TOAST_DURATION).toBe(6000);
    vi.advanceTimersByTime(5999);
    expect(docNode.body.children).toContain(toast);
    expect(toast.classList.contains('is-dismissing')).toBe(false);
    vi.advanceTimersByTime(1);
    expect(toast.classList.contains('is-dismissing')).toBe(true);
    vi.advanceTimersByTime(250);
    expect(docNode.body.children).not.toContain(toast);
    expect(timedOut).toEqual(['timeout']);
    expect(vi.getTimerCount()).toBe(0);

    const cancelled = workspaceUndoToast(docNode, { message: '取り消し' });
    docNode.body.append(cancelled);
    cancelled.destroy();
    vi.runAllTimers();
    expect(docNode.body.children).toContain(cancelled);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('UI refresh shared parts: tokens, CSS and wording contract', () => {
  const tokens = readFileSync(new URL('../../ui/brainbase-tokens.css', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../../ui/workspace-kit.css', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../../ui/workspace-kit.js', import.meta.url), 'utf8');
  const cssBlock = css.slice(css.indexOf('/* Shared UI refresh parts'), css.indexOf('/* Shared two-stage consent blocks'));
  const jsBlock = js.slice(js.indexOf(' * Shared UI refresh parts'));

  it('adds the five layout and axis tokens without changing existing values', () => {
    for (const [name, value] of Object.entries({
      '--bb-nav-width': '220px',
      '--bb-header-height': '52px',
      '--bb-tabband-height': '40px',
      '--bb-row-pitch': '46px',
      '--bb-axis-width': '2px',
    })) {
      expect(tokens).toContain(`${name}: ${value};`);
    }
    expect(tokens).toContain('--bb-color-muted: #6b7280;');
    expect(tokens).toContain('--bb-color-action: #24324b;');
  });

  it('uses only shared tokens and no hardcoded colors, inline styles, custom properties or !important', () => {
    expect(cssBlock).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(cssBlock).not.toMatch(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\s*\(/i);
    for (const colorName of ['white', 'black', 'red', 'blue', 'green', 'gray', 'grey', 'navy', 'orange', 'yellow', 'purple']) {
      expect(cssBlock, `hardcoded color keyword: ${colorName}`).not.toMatch(new RegExp(`:\\s*[^;]*\\b${colorName}\\b`, 'i'));
    }
    expect(cssBlock).not.toMatch(/!\s*important/i);
    expect(cssBlock).not.toMatch(/(?:^|[;{\s])--(?:bb|sidebar)-[a-z0-9-]+\s*:/iu);
    expect(cssBlock).not.toMatch(/font-family\s*:/iu);
    for (const [, inner] of cssBlock.matchAll(/var\(([^)]+)\)/gu)) {
      expect(inner, `unexpected var() fallback: var(${inner})`).not.toContain(',');
      expect(tokens, `undefined token: ${inner.trim()}`).toContain(`${inner.trim()}:`);
    }
    expect(jsBlock).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(jsBlock).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/i);
    expect(jsBlock).not.toMatch(/\.style\b/);
    expect(jsBlock).not.toMatch(/setAttribute\(\s*['"](?:style|fill|stroke)['"]/u);
    expect(cssBlock).toMatch(/\.bb-ws-judgment-chip-icon\s*\{[^}]*stroke-width:\s*1\.5/);
    expect(cssBlock).toMatch(/\.bb-project-icon\.bb-project-monogram\.is-16\{?[\s\S]*?width:\s*16px/);
    expect(cssBlock).toMatch(/\.bb-ws-undo-toast\s*\{[^}]*position:\s*fixed;[^}]*left:/);
    expect(cssBlock).toMatch(/\.bb-ws-scope-badge\.is-company\s*\{[^}]*border-inline-start-width:\s*var\(--bb-axis-width\)/);
  });

  it('follows the reviewed DESIGN.md colors, frames and text sizes', () => {
    const rule = (selector) => {
      const start = cssBlock.indexOf(`\n${selector} {`);
      expect(start, selector).toBeGreaterThan(-1);
      return cssBlock.slice(start, cssBlock.indexOf('}', start));
    };
    expect(rule('.bb-ws-judgment-chip-conflict')).toContain('color: var(--bb-color-warning)');
    const receipt = rule('.bb-ws-decision-receipt');
    expect(receipt).toContain('border-block: 1px solid var(--bb-color-border)');
    expect(receipt).not.toMatch(/border:|border-inline|border-radius|background/);
    expect(rule('.bb-ws-scope-badge.is-company')).not.toContain('border-color:');
    const small = [...cssBlock.matchAll(/([^{}]+)\{[^}]*font-size:\s*(\d+(?:\.\d+)?)px/g)]
      .filter(([, selector, size]) => Number(size) < 12 && !selector.includes('.bb-project-monogram'));
    expect(small.map(([, selector]) => selector.trim())).toEqual([]);
  });

  it('does not expose internal terms in the new part copy', () => {
    const forbidden = ['オプトアウト', '正本', 'スウォーム', 'SSOT', 'project_code', 'ADR-', '昇格', '基準', '組織公式', 'ズレ検知'];
    for (const word of forbidden) {
      expect(jsBlock, `forbidden copy in JS: ${word}`).not.toContain(word);
      expect(cssBlock, `forbidden copy in CSS: ${word}`).not.toContain(word);
    }
    const parts = [
      workspaceScopeBadge(doc, { scope: 'personal' }),
      workspaceScopeBadge(doc, { scope: 'company' }),
      workspaceDecisionReceipt(doc, { summary: '判断を記録する', version: 1, href: '/j' }),
      workspaceJudgmentChip(doc, { name: '判断', version: 1, status: 'conflict', href: '/j' }),
      workspaceImpactPreview(doc, { status: 'affected', audience: '全員', aiCount: 1, pendingCount: 0 }),
      workspaceUndoToast(doc, { message: '実行しました。', autoDismiss: false }),
    ];
    const copy = parts.map(text).join('\n');
    for (const word of forbidden) expect(copy).not.toContain(word);
    for (const part of parts) if (part?.destroy) part.destroy();
  });

  it('keeps a stable DOM snapshot of the seven shared parts', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const snapshotParts = {
      monogram: workspaceProjectMonogram(doc, { name: 'Atlas導入', size: 20, restricted: true }),
      monogramImage: workspaceProjectMonogram(doc, { name: 'Atlas導入', icon: png, size: 16 }),
      navBadge: workspaceNavBadge(doc, 120),
      scopePersonal: workspaceScopeBadge(doc, { scope: 'personal' }),
      scopeProject: workspaceScopeBadge(doc, { scope: 'project', projectName: 'Atlas導入', state: 'pending' }),
      scopeCompany: workspaceScopeBadge(doc, { scope: 'company' }),
      decisionReceipt: workspaceDecisionReceipt(doc, {
        status: 'recorded',
        summary: '案内を優先する。',
        scope: 'project',
        projectName: 'Atlas導入',
        version: 3,
        reuseCount: 2,
        href: '/judgment/42',
      }),
      judgmentChip: workspaceJudgmentChip(doc, {
        name: 'クライアントへの返答案内を優先する',
        version: 7,
        status: 'conflict',
        href: '/judgment/9',
      }),
      impactPreview: workspaceImpactPreview(doc, {
        status: 'affected',
        before: '個人メモ',
        after: 'プロジェクト',
        audience: ['佐藤さん', '開発チーム'],
        aiCount: 3,
        pendingCount: 2,
      }),
      undoToast: workspaceUndoToast(doc, {
        message: '「片付ける」を実行しました。',
        href: '/judgment/5',
        autoDismiss: false,
      }),
    };
    snapshotParts.undoToast.destroy();
    expect(serialize(snapshotParts)).toMatchSnapshot();
  });
});
