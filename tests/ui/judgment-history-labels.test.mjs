import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as history from '../../ui/judgment-history.js';
import * as labels from '../../ui/judgment-history/labels.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.classList = {
      add: (...names) => { this.className = [...new Set([...this.className.split(' ').filter(Boolean), ...names])].join(' '); },
      remove: (...names) => { this.className = this.className.split(' ').filter(name => !names.includes(name)).join(' '); },
      contains: name => this.className.split(' ').includes(name),
    };
    this.textContent = '';
    this.value = '';
    this.hidden = false;
    this.ownerDocument = null;
    this.selectionStart = 0;
    this.selectionEnd = 0;
  }

  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      if (child.parentNode) child.parentNode.children = child.parentNode.children.filter(entry => entry !== child);
      child.parentNode = this;
      this.children.push(child);
    }
  }

  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; }
  replaceChildren(...children) { for (const child of this.children) child.parentNode = null; this.children = []; this.append(...children); }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'value') this.value = String(value); }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
  removeEventListener(name, callback) { if (this.listeners.get(name) === callback) this.listeners.delete(name); }
  get isConnected() { return Boolean(this.parentNode) || this === this.ownerDocument?.body; }
  contains(target) { return this === target || this.children.some(child => child.contains?.(target)); }
  querySelector() { return findAll(this, node => ['BUTTON', 'SELECT', 'INPUT'].includes(node.tagName))[0] ?? null; }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
}

class FakeDocument {
  constructor() { this.activeElement = null; }
  createElement(tagName) {
    const element = new FakeElement(tagName);
    element.ownerDocument = this;
    return element;
  }
}

function findAll(node, predicate, result = []) {
  if (!node) return result;
  if (predicate(node)) result.push(node);
  for (const child of node.children ?? []) findAll(child, predicate, result);
  return result;
}

function collectText(node) {
  return `${node?.textContent ?? ''}${(node?.children ?? []).map(collectText).join('')}`;
}

/** Tag, class, attributes, text and state of every node, in document order. */
function serialize(node, depth = 0) {
  const attributes = Object.keys(node.attributes).sort().map((name) => `${name}=${JSON.stringify(node.attributes[name])}`).join(' ');
  const state = [node.hidden ? 'hidden' : '', node.open === true ? 'open' : '', node.value ? `value=${JSON.stringify(node.value)}` : ''].filter(Boolean).join(' ');
  const line = `${'  '.repeat(depth)}<${node.tagName} class=${JSON.stringify(node.className)} ${attributes} ${state}>${JSON.stringify(node.textContent ?? '')}`;
  return [line, ...node.children.map((child) => serialize(child, depth + 1))].join('\n');
}

const OWNER_NOW = new Date('2026-10-06T09:00:00.000Z');

function normalRecord(overrides = {}) {
  return {
    schema_version: 'brainbase-judgment-history-record-v1',
    record_id: 'normal-record-1',
    entrypoint: 'codex',
    recorded_at: '2026-10-05T09:00:00.000Z',
    project_code: 'project-atlas',
    turn_ref: 'turn-1',
    judgment: {
      status: 'needs_clarification',
      summary: '既存の項目で進める',
      reason: '当時のプロジェクト基準に一致するため',
      selected_references: [{ ref: 'objective-atlas', kind: 'objective', version: 'v2', why: '当時の基準', usage: '判断の根拠', availability: 'recorded' }],
      alternatives: [{ label: '確認してから進める', evaluation: '時間がかかる', adopted: true }],
    },
    execution: { status: 'held', result_summary: '処理を止めた', outcome_status: 'confirmed' },
    missing_fields: [],
    ...overrides,
  };
}

const RECORDS = [
  normalRecord(),
  normalRecord({
    record_id: 'normal-record-2',
    entrypoint: 'claude_code',
    recorded_at: '2026-10-04T23:30:00.000Z',
    judgment: { status: 'resolved', summary: '', reason: '', selected_references: [], alternatives: [] },
    execution: { status: 'unknown', result_summary: null, outcome_status: 'unknown' },
    missing_fields: ['judgment.contract_unresolved', 'judgment.summary', 'judgment.reason', 'execution.status', 'custom.field'],
  }),
];

function normalHome() {
  return {
    contract_version: 'brainbase.judgment-history.v1',
    status: 'partial',
    records: RECORDS,
    coverage: {
      complete: false,
      storage: 'server',
      total: null,
      checked_at: '2026-10-06T08:30:00.000Z',
      sources: [
        { entrypoint: 'codex', status: 'available', reason: null },
        { entrypoint: 'claude_code', status: 'partial', reason: 'journal_scan_capped' },
        { entrypoint: 'company_os', status: 'unavailable', reason: 'company_os_native_source_not_connected' },
        { entrypoint: 'mana', status: 'unavailable', reason: 'an_unknown_reason' },
      ],
    },
    pagination: { next_cursor: null, previous_cursor: null, limit: 50, has_next: false },
    filters: {
      period: 'past30days', project: null, entrypoint: null,
      projects: [{ value: 'project-atlas', label: 'Atlas' }],
      entrypoints: [{ value: 'codex', label: 'Codex' }, { value: 'claude_code', label: 'Claude Code' }],
    },
  };
}

/** Draws the list and the detail of every record, and returns the whole tree as text. */
async function renderAll() {
  const root = new FakeElement('div');
  const rail = new FakeElement('aside');
  const view = history.createJudgmentHistoryUI({
    root,
    rail,
    document: new FakeDocument(),
    autoLoad: false,
    fetcher: async (path) => {
      const id = path.includes('/records/') ? decodeURIComponent(path.split('/records/')[1].split('?')[0]) : null;
      return id
        ? { ok: true, status: 200, json: async () => ({ status: 'available', record: RECORDS.find((record) => record.record_id === id) }) }
        : { ok: true, status: 200, json: async () => normalHome() };
    },
    now: OWNER_NOW,
  });
  await view.load();
  const parts = [serialize(root)];
  const rows = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row');
  for (let index = 0; index < rows.length; index += 1) {
    findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[index].listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    parts.push(serialize(rail));
  }
  view.dispose();
  // The shared kit numbers comboboxes for the whole page, so the number depends on what ran before.
  return { text: parts.join('\n----\n').replace(/bb-ws-combobox-\d+/gu, 'bb-ws-combobox-N'), rows: rows.length };
}

describe('judgment history labels module', () => {
  it('keeps the 16 public exports of judgment-history.js unchanged', () => {
    expect(Object.keys(history).sort()).toEqual([
      'JUDGMENT_HISTORY_UI_CONTRACT_VERSION',
      'JUDGMENT_HISTORY_WRITE_MODES',
      'aggregateJudgmentHistory',
      'createJudgmentFeedbackAction',
      'createJudgmentHistoryUI',
      'deriveJudgmentHistory',
      'describeJudgmentBasis',
      'isUnsummarizedJudgmentRow',
      'judgmentHistorySurfaceScope',
      'judgmentReferenceKind',
      'missingJudgmentReasonText',
      'missingJudgmentSummaryText',
      'normalizeJudgmentHistoryHome',
      'parseJudgmentFrameUsage',
      'partitionJudgmentHistoryRows',
      'projectJudgmentHistory',
    ]);
  });

  it('re-exports the missing judgment texts from the new module by identity', () => {
    expect(history.missingJudgmentSummaryText).toBe(labels.missingJudgmentSummaryText);
    expect(history.missingJudgmentReasonText).toBe(labels.missingJudgmentReasonText);
  });

  it('exports exactly the moved text helpers', () => {
    expect(Object.keys(labels).sort()).toEqual([
      'JUDGMENT_CONTRACT_UNRESOLVED',
      'MISSING_FIELD_LABELS',
      'formatCheckedAt',
      'formatDate',
      'judgmentContractUnresolved',
      'judgmentStatusDetail',
      'judgmentStatusLabel',
      'missingFieldLabels',
      'missingJudgmentReasonText',
      'missingJudgmentSummaryText',
      'normalExecutionLabel',
      'normalFeedbackContentSummary',
      'normalOutcomeLabel',
      'normalReasonLabel',
      'normalSourceStatusLabel',
      'normalStorageLabel',
      'sourceChipText',
    ]);
  });

  it('formats dates in Tokyo time and names an unreadable date', () => {
    expect(labels.formatDate('2026-10-05T09:00:00.000Z')).toBe('10/5 18:00');
    expect(labels.formatDate('not a date')).toBe('日時未記録');
    expect(labels.formatCheckedAt('2026-10-06T08:30:00.000Z')).toBe('17:30');
    expect(labels.formatCheckedAt(undefined)).toBe('');
  });

  it('labels judgment and execution states in words', () => {
    expect(labels.judgmentStatusLabel('needs_policy_resolution')).toBe('あなたの確認待ち');
    expect(labels.judgmentStatusLabel('resolved')).toBe('');
    expect(labels.judgmentStatusDetail('resolved')).toBe('進め方が決まった');
    expect(labels.judgmentStatusDetail('other')).toBeNull();
    expect(labels.normalExecutionLabel({ status: ' Completed ' })).toBe('完了しました');
    expect(labels.normalExecutionLabel(undefined)).toBe('実行したかは記録されていません');
    expect(labels.normalOutcomeLabel({ execution: { outcome_status: 'confirmed' } })).toBe('結果を確かめました');
    expect(labels.normalOutcomeLabel({})).toBe('まだ確かめていません。下の「この判断は良かったか」で記録できます。');
  });

  it('names missing fields once each and keeps unknown fields as they are', () => {
    expect(labels.missingFieldLabels(['judgment.summary', 'judgment.summary', 'custom.field'])).toEqual(['判断の内容', 'custom.field']);
    expect(labels.missingFieldLabels(null)).toEqual([]);
    expect(labels.judgmentContractUnresolved([labels.JUDGMENT_CONTRACT_UNRESOLVED])).toBe(true);
    expect(labels.judgmentContractUnresolved('judgment.contract_unresolved')).toBe(false);
    expect(Object.isFrozen(labels.MISSING_FIELD_LABELS)).toBe(true);
  });

  it('describes sources, storage, reasons and feedback content', () => {
    expect(labels.normalStorageLabel('local')).toBe('この端末');
    expect(labels.normalStorageLabel('server')).toBe('組織のサーバー');
    expect(labels.normalStorageLabel(undefined)).toBe('接続先不明');
    expect(labels.normalReasonLabel('')).toBe('');
    expect(labels.normalReasonLabel('permission_denied')).toBe('見る権限がありません');
    expect(labels.normalReasonLabel('something_new')).toBe('理由を確かめられません');
    expect(labels.normalSourceStatusLabel('partial')).toBe('一部');
    expect(labels.normalSourceStatusLabel(undefined)).toBe('未確認');
    expect(labels.sourceChipText({ entrypoint: 'codex', status: 'loading' })).toMatch(/：確認中…$/);
    expect(labels.sourceChipText({ entrypoint: 'codex', retrieved: 3 })).toMatch(/：3件まで届きました$/);
    expect(labels.sourceChipText({ entrypoint: 'codex', status: 'unavailable', reason: 'unconnected' })).toMatch(/：未接続$/);
    expect(labels.sourceChipText({ entrypoint: 'codex', status: 'partial', reason: 'journal_scan_capped' })).toMatch(/：一部（読み込み上限まで）$/);
    expect(labels.normalFeedbackContentSummary({ result_summary: ' 届いた ' })).toBe('届いた');
    expect(labels.normalFeedbackContentSummary('text')).toBe('内容は記録されていません');
  });

  it('draws the same list and details as before the split', async () => {
    const { text, rows } = await renderAll();
    expect(rows).toBe(2);
    for (const expected of [
      'あなたの確認待ち',
      '保留しています',
      '結果を確かめました',
      '判断契約が確定しなかったため内容を表示できません',
      '判断契約が確定しなかったため理由を表示できません。',
      '実行したかは記録されていません',
      '判断の内容、判断の理由、実行したか、custom.field',
      '10/5 18:00',
      '10/5 08:30',
    ]) expect(text).toContain(expected);
    // Digest of the whole drawn tree, taken from main before the helpers moved.
    // Change it only together with an intended change to what the screen shows.
    expect(createHash('sha256').update(text).digest('hex')).toBe('c1e47c429e0b4c21bc56a576361960c3606fbb26d94237bef63f40e839b64f81');
  });

  it('keeps the helpers out of judgment-history.js and free of the DOM', () => {
    const screen = read('../../ui/judgment-history.js');
    const moved = read('../../ui/judgment-history/labels.js');
    expect(screen).toContain("from './judgment-history/labels.js'");
    for (const name of ['formatDate', 'formatCheckedAt', 'judgmentStatusLabel', 'normalReasonLabel', 'sourceChipText', 'missingJudgmentSummaryText']) {
      expect(screen).not.toContain(`function ${name}(`);
      expect(moved).toContain(`export function ${name}(`);
    }
    expect(screen).not.toContain('const MISSING_FIELD_LABELS');
    expect([...moved.matchAll(/from '([^']+)'/gu)].map((match) => match[1])).toEqual(['./normalize.js']);
    for (const dom of ['document', 'makeWorkspaceElement', 'createElement', 'append(']) expect(moved).not.toContain(dom);
  });
});
