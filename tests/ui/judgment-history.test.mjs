import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  JUDGMENT_HISTORY_WRITE_MODES,
  aggregateJudgmentHistory,
  createJudgmentFeedbackAction,
  createJudgmentHistoryUI,
  judgmentHistorySurfaceScope,
  describeJudgmentBasis,
  isUnsummarizedJudgmentRow,
  partitionJudgmentHistoryRows,
  missingJudgmentReasonText,
  missingJudgmentSummaryText,
  normalizeJudgmentHistoryHome,
  parseJudgmentFrameUsage,
} from '../../ui/judgment-history.js';
import { SURFACE_INVALIDATION_CHANNEL, surfaceScopeKey } from '../../ui/surface-cache.js';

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

class DialogDocument extends FakeDocument {
  constructor() {
    super(); this.body = this.createElement('body'); this.listeners = new Map();
  }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
  removeEventListener(name, callback) { if (this.listeners.get(name) === callback) this.listeners.delete(name); }
  createElement(tag) {
    const element = super.createElement(tag);
    if (tag === 'dialog') {
      element.open = false;
      element.showModal = () => { element.open = true; };
      element.close = () => { element.open = false; element.listeners.get('close')?.(); };
    }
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

/** Choose a value in one of the history's searchable filter dropdowns. */
function chooseFilter(root, key, value) {
  const trigger = findAll(root, (node) => node.attributes['data-filter'] === key)[0];
  trigger.listeners.get('click')();
  const option = findAll(root, (node) => node.attributes.role === 'option' && node.attributes['data-value'] === value)[0];
  option.listeners.get('click')();
  return trigger;
}

/** Answer "この判断は良かったか" in the detail and submit it. */
async function answerFeedback(rail, answer, summary) {
  findAll(rail, (node) => node.attributes['data-answer'] === answer)[0].listeners.get('click')();
  const content = findAll(rail, (node) => node.attributes['aria-label'] === '判断へのひとこと')[0];
  content.value = summary;
  content.listeners.get('input')({ target: content });
  findAll(rail, (node) => node.attributes['data-action'] === 'submit-judgment-feedback')[0].listeners.get('click')();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function proof(overrides = {}) {
  return {
    schema_version: 'brainbase-judgment-value-proof-v1',
    intent_id: 'intent-1',
    decision_attempt_id: 'attempt-1',
    recorded_at: '2026-10-05T09:00:00.000Z',
    state: 'unconfirmed',
    interruption: { resolution: 'continued_without_human', reason_code: 'routine' },
    decision: {
      summary: '週次報告を既存の項目で進める',
      basis: [
        { entity_id: 'objective-weekly', entity_version: 'v1', application: '週次報告の項目', layer: 'method' },
        { entity_id: 'objective-weekly', entity_version: 'v1', application: '重複した参照' },
      ],
      inheritance: { sources: [{ ref: 'objective-weekly', version: 'v1', label: '継承した週次基準', kind: 'method' }] },
    },
    execution: { status: 'completed', summary: '報告を送った' },
    outcome: { status: 'unconfirmed', summary: null, evidence_refs: ['execution-1'] },
    ...overrides,
  };
}

function home(items, overrides = {}) {
  return {
    status: 'available',
    root: '/journal',
    coverage: { saved: items.length, rejected: 0, latest_recorded_at: items[0]?.proof?.recorded_at ?? null, possibly_stalled: false },
    sections: {
      needs_human: [],
      blocked: [],
      continued: items,
      other: [],
    },
    rejected: [],
    ...overrides,
  };
}

function normalRecord(overrides = {}) {
  return {
    schema_version: 'brainbase-judgment-history-record-v1',
    record_id: 'normal-record-1',
    entrypoint: 'codex',
    recorded_at: '2026-10-05T09:00:00.000Z',
    project_code: 'project-atlas',
    turn_ref: 'turn-1',
    judgment: {
      status: 'selected',
      summary: '既存の項目で進める',
      reason: '当時のプロジェクト基準に一致するため',
      selected_references: [{
        ref: 'objective-atlas',
        kind: 'objective',
        version: 'v2',
        digest: 'sha256:old',
        why: '当時の基準',
        usage: '判断の根拠',
        availability: 'recorded',
      }],
      alternatives: [{ label: '確認してから進める', evaluation: '時間がかかる', adopted: true }],
    },
    execution: { status: 'completed', result_summary: '処理を完了した', outcome_status: 'confirmed' },
    missing_fields: [],
    ...overrides,
  };
}

function normalHome(records, overrides = {}) {
  return {
    contract_version: 'brainbase.judgment-history.v1',
    status: 'available',
    records,
    coverage: {
      complete: true,
      storage: 'local',
      sources: [{ entrypoint: 'codex', status: 'available', reason: null }],
      total: records.length,
    },
    pagination: { next_cursor: null, previous_cursor: null, limit: 50, has_next: false },
    filters: {
      period: 'past30days',
      project: null,
      entrypoint: null,
      projects: [{ value: 'project-atlas', label: 'Atlas' }],
      entrypoints: [{ value: 'codex', label: 'Codex' }],
    },
    ...overrides,
  };
}

const item = (value, section = 'continued') => ({ section, proof: value, feedback_history: [] });
const OWNER_NOW = new Date('2026-10-06T09:00:00.000Z');

describe('judgment history projection', () => {
  it('deduplicates by latest intent before applying period and counts only delegated decisions and their unique refs', () => {
    const latestOutsidePeriod = proof({
      recorded_at: '2026-10-07T09:00:00.000Z',
      decision_attempt_id: 'attempt-newer',
      decision: { summary: '新しいが未来の記録', basis: [{ entity_id: 'outside', application: '未来の記録' }] },
    });
    const olderInsidePeriod = proof({
      recorded_at: '2026-10-01T09:00:00.000Z',
      decision_attempt_id: 'attempt-older',
      decision: { summary: '古いが期間内', basis: [{ entity_id: 'inside', application: '期間内' }] },
    });
    const human = proof({
      intent_id: 'intent-human',
      decision_attempt_id: 'attempt-human',
      interruption: { resolution: 'returned_to_human' },
      decision: { summary: '本人に確認する', basis: [{ entity_id: 'human-ref', application: '確認対象' }] },
    });
    const result = aggregateJudgmentHistory(home([
      item(latestOutsidePeriod), item(olderInsidePeriod), item(human, 'needs_human'),
    ]), { now: OWNER_NOW, period: 'past30days' });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].decisionAttemptId).toBe('attempt-human');
    expect(result.stats.judgments).toBe(0);
    expect(result.stats.references).toBe(0);
  });

  it('keeps the newest delegated record, deduplicates basis and inheritance refs, and applies search', () => {
    const result = aggregateJudgmentHistory(home([
      item(proof()),
      item(proof({ intent_id: 'intent-2', decision_attempt_id: 'attempt-2', recorded_at: '2026-10-04T09:00:00.000Z' })),
    ]), { now: OWNER_NOW, period: 'all', query: '継承した週次基準' });
    expect(result.rows).toHaveLength(2);
    expect(result.stats.judgments).toBe(2);
    expect(result.stats.references).toBe(1);
    expect(result.stats.equivalent).toBe(2);
    expect(result.rows[0].references).toHaveLength(1);
    expect(result.rows[0].references[0].application).toBe('週次報告の項目');
    expect(result.rows[0].references[0].labels).toContain('継承した週次基準');
  });

  it('searches interruption, human decision, execution and outcome context', () => {
    const searchable = proof({
      intent_id: 'intent-search-context',
      decision_attempt_id: 'attempt-search-context',
      interruption: {
        resolution: 'continued_without_human',
        question_display_text: '承認ルートを確認する',
        human_reason: '権限判断が必要',
      },
      human_decision: {
        question: '担当者へ確認する',
        why_human: '重要な変更なので確認が必要',
        options: [{ label: '進める', impact: '公開範囲を確認する' }],
      },
      execution: { status: 'completed', summary: '実行要約検索語' },
      outcome: { status: 'confirmed', summary: '結果要約検索語' },
    });
    for (const query of [
      '承認ルートを確認する',
      '権限判断が必要',
      '担当者へ確認する',
      '重要な変更なので確認が必要',
      '進める',
      '公開範囲を確認する',
      '実行要約検索語',
      '結果要約検索語',
    ]) {
      const result = aggregateJudgmentHistory(home([item(searchable)]), { now: OWNER_NOW, period: 'all', query });
      expect(result.rows, query).toHaveLength(1);
    }
  });

  it('keeps confirmed empty, unknown, partial and unavailable states distinct', () => {
    const empty = normalizeJudgmentHistoryHome(home([], { coverage: { saved: 0, rejected: 0, complete: true } }));
    const partial = normalizeJudgmentHistoryHome(home([], { status: 'partial', coverage: { saved: 0, rejected: 1 } }));
    const unknown = normalizeJudgmentHistoryHome(home([], { coverage: { saved: 0, rejected: 0, status: 'unknown' } }));
    const unavailable = normalizeJudgmentHistoryHome({ status: 'unavailable', root: '/journal', reason: 'not_found' });
    expect(empty.status).toBe('available');
    expect(partial.status).toBe('partial');
    expect(unknown.status).toBe('partial');
    expect(unavailable.status).toBe('unavailable');
    expect(aggregateJudgmentHistory(empty, { now: OWNER_NOW }).stats.judgments).toBe(0);
    expect(aggregateJudgmentHistory(partial, { now: OWNER_NOW }).stats).toEqual(expect.objectContaining({ judgments: null, references: null, equivalent: null }));
    expect(aggregateJudgmentHistory(unknown, { now: OWNER_NOW }).stats).toEqual(expect.objectContaining({ judgments: null, references: null, equivalent: null }));
    expect(aggregateJudgmentHistory(unavailable, { now: OWNER_NOW }).stats.judgments).toBeNull();
  });

  it('keeps partial metrics numeric when at least one readable row exists', () => {
    const partial = normalizeJudgmentHistoryHome(home([item(proof())], {
      status: 'partial',
      coverage: { saved: 1, rejected: 1 },
      rejected: [{ file: 'rejected.json', reason: 'invalid_record' }],
    }));
    const result = aggregateJudgmentHistory(partial, { now: OWNER_NOW, period: 'all' });
    expect(partial.status).toBe('partial');
    expect(result.rows).toHaveLength(1);
    expect(result.stats).toEqual(expect.objectContaining({ judgments: 1, references: 1, equivalent: 1 }));
  });

  it('projects normal judgment records without converting them into value proofs', () => {
    const missing = normalRecord({
      record_id: 'normal-record-2',
      entrypoint: 'mana',
      recorded_at: '2026-10-04T09:00:00.000Z',
      project_code: null,
      turn_ref: null,
      judgment: {
        status: 'unrecorded',
        summary: null,
        reason: null,
        selected_references: null,
        alternatives: null,
      },
      execution: { status: 'unknown', result_summary: null, outcome_status: 'unknown' },
      missing_fields: ['judgment.reason', 'judgment.selected_references'],
    });
    const normalized = normalizeJudgmentHistoryHome(normalHome([normalRecord(), missing]));
    const result = aggregateJudgmentHistory(normalized, { now: OWNER_NOW, period: 'all' });

    expect(normalized.mode).toBe('normal');
    expect(result.mode).toBe('normal');
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0].recordId).toBe('normal-record-1');
    expect(result.rows[0].record).toBeTruthy();
    expect(result.rows[0].proof).toBeUndefined();
    expect(result.rows[0].references[0]).toEqual(expect.objectContaining({ version: 'v2', digest: 'sha256:old', why: '当時の基準' }));
    expect(result.rows[1].references).toBeNull();
    expect(result.rows[1].alternatives).toBeNull();
    expect(result.stats).toEqual(expect.objectContaining({ judgments: 2, references: null, confirmedOutcomes: 1 }));
  });

  it('keeps retrieved records separate from authoritative normal totals', () => {
    const records = Array.from({ length: 5 }, (_, index) => normalRecord({ record_id: `count-${index}` }));
    const partial = aggregateJudgmentHistory(normalHome(records, {
      status: 'partial', coverage: { complete: false, total: null },
    }), { now: OWNER_NOW });
    expect(partial.stats.judgments).toBeNull();
    expect(partial.retrievedCount).toBe(5);
    expect(partial.countComplete).toBe(false);
    const complete = aggregateJudgmentHistory(normalHome(records, {
      coverage: { complete: true, total: 20 },
      pagination: { next_cursor: 'next', has_next: true, limit: 5 },
    }), { now: OWNER_NOW });
    expect(complete.stats.judgments).toBe(20);
    expect(complete.retrievedCount).toBe(5);
    expect(complete.countComplete).toBe(true);
    const searched = aggregateJudgmentHistory(normalHome(records, {
      coverage: { complete: true, total: 20 },
    }), { now: OWNER_NOW, query: '既存' });
    expect(searched.stats.judgments).toBeNull();
    expect(searched.countComplete).toBe(false);
    const unknownEmpty = aggregateJudgmentHistory(normalHome([], {
      coverage: { complete: true, total: null },
    }), { now: OWNER_NOW });
    expect(unknownEmpty.totalCount).toBeNull();
    expect(unknownEmpty.stats.judgments).toBeNull();
  });

  it.each([0, 5])('labels a partial normal read of %i rows without claiming a total', async (count) => {
    const root = new FakeElement('div');
    const view = createJudgmentHistoryUI({
      root, document: new FakeDocument(), autoLoad: false, now: OWNER_NOW,
      fetcher: async () => ({ ok: true, status: 200, json: async () => normalHome(
        Array.from({ length: count }, (_, index) => normalRecord({ record_id: `partial-count-${index}` })),
        { status: 'partial', coverage: { complete: false, total: null } },
      ) }),
    });
    await view.load();
    expect(findAll(root, (node) => node.className === 'bb-ws-metric')).toHaveLength(0);
    expect(collectText(root)).toContain('一部の記録だけを表示中');
    if (count === 0) expect(collectText(root)).toContain('0件とは確認できません');
    view.dispose();
  });

  it('does not assert absence when an empty complete response lacks its total', async () => {
    const root = new FakeElement('div');
    const view = createJudgmentHistoryUI({
      root, document: new FakeDocument(), autoLoad: false, now: OWNER_NOW,
      fetcher: async () => ({ ok: true, status: 200, json: async () => normalHome([], {
        coverage: { complete: true, total: null },
      }) }),
    });
    await view.load();
    expect(collectText(root)).toContain('0件とは確認できません');
    expect(collectText(root)).not.toContain('この期間の判断履歴はありません。');
    view.dispose();
  });

  it('filters malformed normal collection entries while preserving the missing and partial state', () => {
    const malformed = normalRecord({
      judgment: {
        ...normalRecord().judgment,
        selected_references: [
          { ref: '' },
          { ref: 'objective-valid', version: 'v1', availability: 'recorded' },
        ],
        alternatives: [{ label: '候補', evaluation: '確認が必要', adopted: null }, null],
      },
    });
    const normalized = normalizeJudgmentHistoryHome(normalHome([malformed]));

    expect(normalized.status).toBe('partial');
    expect(normalized.reason).toBe('record_invalid');
    expect(normalized.records[0].selectedReferences).toHaveLength(1);
    expect(normalized.records[0].selectedReferences[0].ref).toBe('objective-valid');
    expect(normalized.records[0].alternatives).toHaveLength(1);
    expect(normalized.records[0].alternatives[0].adopted).toBeNull();
    expect(normalized.records[0].missingFields).toEqual(expect.arrayContaining([
      'judgment.selected_references',
      'judgment.alternatives',
    ]));
  });
});

describe('judgment history UI', () => {
  it('renders the three-column history and read-only detail without a summary band', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const doc = new FakeDocument();
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: doc,
      fetcher: async () => ({ ok: true, status: 200, json: async () => home([item(proof())]) }),
      now: OWNER_NOW,
    });
    await view.load();
    expect(findAll(root, (node) => node.attributes['role'] === 'table')).toHaveLength(1);
    expect(findAll(root, (node) => node.attributes['role'] === 'columnheader').map((node) => node.textContent)).toEqual(['日時', '行った判断', '使った参照', '判断したAI']);
    expect(findAll(root, (node) => node.className === 'bb-ws-metric')).toHaveLength(0);
    expect(collectText(root)).toContain('週次報告の項目');
    expect(collectText(rail)).toContain('使った参照');
    expect(findAll(root, (node) => node.tagName === 'FORM')).toHaveLength(0);
    view.dispose();
    expect(root.children).toHaveLength(0);
  });

  it('retains the warning and retry for an empty partial read without a summary band', async () => {
    const root = new FakeElement('div');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    const view = createJudgmentHistoryUI({
      root,
      document: doc,
      autoLoad: false,
      fetcher: async () => ({
        ok: true,
        status: 200,
        json: async () => home([], {
          coverage: { saved: 0, rejected: 1, status: 'unknown' },
          rejected: [{ file: 'rejected.json', reason: 'invalid_record' }],
        }),
      }),
      now: OWNER_NOW,
    });
    await view.load();
    const metrics = findAll(root, (node) => node.className === 'bb-ws-metric');
    expect(metrics).toHaveLength(0);
    expect(findAll(root, node => node.attributes['aria-label'] === '判断履歴を再読み込み')).toHaveLength(1);
    expect(collectText(root)).toContain('一部の記録だけを表示中');
    expect(collectText(root)).not.toContain('0回分相当');
    view.dispose();
  });

  it('labels the readable range and keeps records when a partial read has rows', async () => {
    const root = new FakeElement('div');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    const view = createJudgmentHistoryUI({
      root,
      document: doc,
      autoLoad: false,
      fetcher: async () => ({
        ok: true,
        status: 200,
        json: async () => home([item(proof())], {
          status: 'partial',
          coverage: { saved: 1, rejected: 1 },
          rejected: [{ file: 'rejected.json', reason: 'invalid_record' }],
        }),
      }),
      now: OWNER_NOW,
    });
    await view.load();
    const metrics = findAll(root, (node) => node.className === 'bb-ws-metric');
    expect(metrics).toHaveLength(0);
    expect(collectText(root)).toContain('週次報告の項目');
    expect(collectText(root)).toContain('一部の記録だけを表示中');
    view.dispose();
  });

  it('closes the selected detail with Escape and restores focus to its history row', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    rail.ownerDocument = doc;
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: doc,
      autoLoad: false,
      fetcher: async () => ({ ok: true, status: 200, json: async () => home([item(proof())]) }),
      now: OWNER_NOW,
    });
    await view.load();
    const row = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
    expect(row).toBeTruthy();
    row.focus();
    row.listeners.get('click')();
    expect(collectText(rail)).toContain('週次報告を既存の項目で進める');
    const selectedRow = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
    expect(doc.activeElement).toBe(selectedRow);

    root.listeners.get('keydown')({ key: 'Escape' });

    const restoredRow = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
    expect(collectText(rail)).toContain('履歴を選択');
    expect(doc.activeElement).toBe(restoredRow);
    view.dispose();
  });

  it('renders four structured evidence references in the selected history detail', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    rail.ownerDocument = doc;
    const entry = proof({
      outcome: {
        status: 'unconfirmed',
        summary: '結果はまだ確認できない',
        evidence_refs: [
          { kind: 'canonical_readback', ref: 'readback-1', status: 'verified', label: '正本の読み戻し' },
          { kind: 'tool_event', ref: 'tool-2', status: 'unconfirmed', label: '実行イベント' },
          { kind: 'artifact', ref: 'artifact-3', status: 'verified' },
          { kind: 'human_feedback', ref: 'feedback-4', status: 'unconfirmed', label: '本人の反応' },
        ],
      },
    });
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: doc,
      autoLoad: false,
      fetcher: async () => ({ ok: true, status: 200, json: async () => home([item(entry)]) }),
      now: OWNER_NOW,
    });
    await view.load();
    const row = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
    row.listeners.get('click')();
    const detailText = collectText(rail);

    expect(detailText).toContain('正本の読み戻し（canonical_readback:readback-1）（確認済み）');
    expect(detailText).toContain('実行イベント（tool_event:tool-2）（未確認）');
    expect(detailText).toContain('artifact:artifact-3（確認済み）');
    expect(detailText).toContain('本人の反応（human_feedback:feedback-4）（未確認）');
    expect(detailText).not.toContain('[object Object]');
    view.dispose();
  });

  it('labels an evidence reference without identifying information as unavailable', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    rail.ownerDocument = doc;
    const entry = proof({
      outcome: { status: 'unconfirmed', summary: null, evidence_refs: [{}] },
    });
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: doc,
      autoLoad: false,
      fetcher: async () => ({ ok: true, status: 200, json: async () => home([item(entry)]) }),
      now: OWNER_NOW,
    });
    await view.load();
    const row = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
    row.listeners.get('click')();
    const detailText = collectText(rail);

    expect(detailText).toContain('証拠の識別情報は未確認（未確認）');
    expect(detailText).not.toContain('[object Object]');
    view.dispose();
  });

  it('ignores a late response after dispose', async () => {
    let resolve;
    const response = new Promise((settle) => { resolve = settle; });
    const root = new FakeElement('div');
    const view = createJudgmentHistoryUI({ root, document: new FakeDocument(), fetcher: async () => response });
    view.dispose();
    resolve({ ok: true, status: 200, json: async () => home([item(proof())]) });
    await response;
    await new Promise((settle) => setTimeout(settle, 0));
    expect(root.children).toHaveLength(0);
  });

  it('opens a deep-linked decision after the history response arrives', async () => {
    let resolve;
    const pending = new Promise((settle) => { resolve = settle; });
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: new FakeDocument(),
      fetcher: async () => pending,
      now: OWNER_NOW,
    });
    expect(view.openDecision('attempt-1')).toBe(true);
    resolve({ ok: true, status: 200, json: async () => home([item(proof())]) });
    await view.load();
    expect(collectText(rail)).toContain('週次報告を既存の項目で進める');
  });

  it('uses the normal history endpoint, keeps partial warning singular, and reads record details separately', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    rail.ownerDocument = doc;
    const record = normalRecord({
      record_id: 'normal-detail-1',
      judgment: {
        ...normalRecord().judgment,
        alternatives: [
          { label: '確認してから進める', evaluation: '時間がかかる', adopted: true },
          { label: '別案を保留する', evaluation: '記録なし', adopted: null },
        ],
      },
    });
    const calls = [];
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: doc,
      autoLoad: false,
      fetcher: async (path) => {
        calls.push(path);
        if (path.includes('/records/normal-detail-1')) return { ok: true, status: 200, json: async () => ({ status: 'available', record }) };
        return {
          ok: true,
          status: 200,
          json: async () => normalHome([record], {
            status: 'partial',
            coverage: {
              complete: false,
              storage: 'server',
              total: null,
              reason: 'unconnected',
              sources: [{ entrypoint: 'mana', status: 'unavailable', reason: 'unconnected' }],
            },
          }),
        };
      },
      now: OWNER_NOW,
    });
    await view.load();

    const text = collectText(root);
    expect(calls[0]).toMatch(/^\/api\/judgment-history\/home\?period=past30days&limit=50$/u);
    expect((text.match(/一部の記録だけを表示中/gu) ?? [])).toHaveLength(1);
    expect(text).toContain('Mana：未接続');
    expect(text).toContain('18:00');
    expect(text).not.toContain('18:00に確認');
    expect(text).toContain('既存の項目で進める');
    const banner = findAll(root, (node) => node.className?.split(' ').includes('bb-jh-banner'))[0];
    expect(findAll(banner, (node) => node.tagName === 'BUTTON' && node.textContent === '再読み込み')).toHaveLength(0);
    expect(findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes['aria-label'] === '判断履歴を再読み込み')).toHaveLength(1);
    const detail = findAll(root, (node) => node.tagName === 'DETAILS')[0];
    expect(collectText(detail)).toContain('組織のサーバー');
    expect(collectText(detail)).toContain('理由コード: unconnected');

    const row = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
    row.listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.some((path) => path === '/api/judgment-history/records/normal-detail-1')).toBe(true);
    expect(collectText(rail)).toContain('当時の基準');
    expect(collectText(rail)).toContain('比べた案');
    expect(collectText(rail)).toContain('採用したかは記録されていません');
    expect(collectText(rail)).toContain('結果を確かめました');
    view.dispose();
  });

  it('does not label an answer-only completed execution as executed in the normal detail', async () => {
    const expected = {
      completed: '完了しました',
      pending: 'まだ実行していません',
      failed: '実行に失敗しました',
      held: '保留しています',
      cancelled: '取り消しました',
      unknown: '実行したかは記録されていません',
    };
    for (const [status, label] of Object.entries(expected)) {
      const root = new FakeElement('div');
      const rail = new FakeElement('aside');
      const doc = new FakeDocument();
      root.ownerDocument = doc;
      rail.ownerDocument = doc;
      const record = normalRecord({
        record_id: `status-${status}`,
        judgment: { ...normalRecord().judgment, summary: `状態確認 ${status}` },
        execution: { status, result_summary: null, outcome_status: 'unknown' },
      });
      const view = createJudgmentHistoryUI({
        root,
        rail,
        document: doc,
        autoLoad: false,
        fetcher: async (path) => (path.includes(`/records/status-${status}`)
          ? { ok: true, status: 200, json: async () => ({ status: 'available', record }) }
          : { ok: true, status: 200, json: async () => normalHome([record]) }),
        now: OWNER_NOW,
      });
      await view.load();
      const row = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
      row.listeners.get('click')();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const railText = collectText(rail);
      expect(railText).toContain(label);
      expect(railText).not.toContain('実行しました');
      view.dispose();
    }
  });

  it('labels a completed execution as finished without claiming an external action, and keeps other statuses', async () => {
    const cases = [
      ['completed', '完了しました'],
      ['pending', 'まだ実行していません'],
      ['failed', '実行に失敗しました'],
      ['held', '保留しています'],
      ['cancelled', '取り消しました'],
      ['unknown', '実行したかは記録されていません'],
    ];
    for (const [status, label] of cases) {
      const root = new FakeElement('div');
      const rail = new FakeElement('aside');
      const doc = new FakeDocument();
      root.ownerDocument = doc;
      rail.ownerDocument = doc;
      const record = normalRecord({
        record_id: `execution-label-${status}`,
        execution: { status, result_summary: null, outcome_status: 'unconfirmed' },
      });
      const view = createJudgmentHistoryUI({
        root,
        rail,
        document: doc,
        autoLoad: false,
        fetcher: async (path) => {
          if (path.includes(`/records/execution-label-${status}`)) return { ok: true, status: 200, json: async () => ({ status: 'available', record }) };
          return { ok: true, status: 200, json: async () => normalHome([record]) };
        },
        now: OWNER_NOW,
      });
      await view.load();
      const row = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
      row.listeners.get('click')();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const detailText = collectText(rail);
      expect(detailText).toContain(label);
      expect(detailText).not.toContain('実行しました');
      view.dispose();
    }
  });

  it('keeps home references visible while the normal detail is loading and after it fails', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    rail.ownerDocument = doc;
    const record = normalRecord({ record_id: 'normal-detail-fallback-1' });
    let resolveDetail;
    const detailPending = new Promise((resolve) => { resolveDetail = resolve; });
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: doc,
      autoLoad: false,
      fetcher: async (path) => {
        if (path.includes('/records/normal-detail-fallback-1')) return detailPending;
        return { ok: true, status: 200, json: async () => normalHome([record]) };
      },
      now: OWNER_NOW,
    });
    await view.load();

    const row = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
    row.listeners.get('click')();
    expect(collectText(rail)).toContain('当時の基準');
    expect(collectText(rail)).toContain('この判断の記録を読み込んでいます…');

    resolveDetail({ ok: false, status: 503 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(collectText(rail)).toContain('当時の基準');
    expect(collectText(rail)).toContain('この判断の記録を読み込めないため、いまは記録できません。');
    view.dispose();
  });

  it('prefers refreshed detail references after a successful canonical readback', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    rail.ownerDocument = doc;
    const homeRecord = normalRecord({ record_id: 'normal-detail-updated-1' });
    const detailRecord = normalRecord({
      record_id: 'normal-detail-updated-1',
      judgment: {
        ...normalRecord().judgment,
        selected_references: [{
          ref: 'objective-updated',
          kind: 'objective',
          version: 'v3',
          digest: 'sha256:new',
          why: '更新後の基準',
          usage: '更新後の判断の根拠',
          availability: 'recorded',
        }],
      },
    });
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: doc,
      autoLoad: false,
      fetcher: async (path) => {
        if (path.includes('/records/normal-detail-updated-1')) {
          return { ok: true, status: 200, json: async () => ({ status: 'available', record: detailRecord }) };
        }
        return { ok: true, status: 200, json: async () => normalHome([homeRecord]) };
      },
      now: OWNER_NOW,
    });
    await view.load();

    const row = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
    row.listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(collectText(rail)).toContain('更新後の基準');
    expect(collectText(rail)).not.toContain('当時の基準');
    view.dispose();
  });

  it('labels an unconnected Company OS native source while keeping readable records visible', async () => {
    const root = new FakeElement('div');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    const record = normalRecord({ entrypoint: 'company_os', record_id: 'company-os-partial-1' });
    const view = createJudgmentHistoryUI({
      root,
      document: doc,
      autoLoad: false,
      fetcher: async () => ({
        ok: true,
        status: 200,
        json: async () => normalHome([record], {
          status: 'partial',
          coverage: {
            complete: false,
            storage: 'server',
            total: null,
            sources: [{
              entrypoint: 'company_os',
              status: 'partial',
              reason: 'company_os_native_source_not_connected',
            }],
          },
        }),
      }),
      now: OWNER_NOW,
    });

    await view.load();

    const text = collectText(root);
    expect(text).toContain('組織のBrainbase：一部（実行履歴は未接続）');
    expect(text).not.toContain('Company OS');
    expect(text).toContain('既存の項目で進める');
    view.dispose();
  });

  it('posts a feedback event with an explicit result state and marks it saved only after canonical readback', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    rail.ownerDocument = doc;
    const record = normalRecord({ record_id: 'normal-feedback-1' });
    const calls = [];
    let detailReads = 0;
    let posted;
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: doc,
      autoLoad: false,
      fetcher: async (path, init = {}) => {
        calls.push({ path, init });
        if (path.endsWith('/feedback')) {
          posted = JSON.parse(init.body);
          return { ok: true, status: 201, json: async () => ({ status: 'accepted' }) };
        }
        if (path.endsWith('/records/normal-feedback-1')) {
          detailReads += 1;
          const detail = detailReads > 1
            ? { ...record, feedback_events: [{
              record_id: record.record_id,
              event_id: posted?.event_id,
              kind: posted?.kind,
              content: posted?.content,
            }] }
            : record;
          return { ok: true, status: 200, json: async () => ({ status: 'available', record: detail }) };
        }
        return { ok: true, status: 200, json: async () => normalHome([record]) };
      },
      now: OWNER_NOW,
    });
    await view.load();
    const row = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
    row.listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(collectText(rail)).toContain('この判断は良かったか');
    expect(findAll(rail, (node) => node.tagName === 'SELECT')).toHaveLength(0);
    await answerFeedback(rail, 'good', '顧客の返信を確認した');

    expect(posted).toEqual(expect.objectContaining({
      record_id: 'normal-feedback-1',
      kind: 'result',
      content: { summary: '顧客の返信を確認した', outcome_status: 'confirmed' },
    }));
    expect(posted.event_id).toBeTruthy();
    expect(collectText(rail)).toContain('記録しました。');
    expect(calls.filter(({ path }) => path.endsWith('/feedback'))).toHaveLength(1);
    expect(detailReads).toBeGreaterThanOrEqual(2);
    view.dispose();
  });

  it('keeps an accepted feedback event unconfirmed when the canonical readback has no matching event', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    rail.ownerDocument = doc;
    const record = normalRecord({ record_id: 'normal-feedback-unconfirmed' });
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: doc,
      autoLoad: false,
      fetcher: async (path) => {
        if (path.endsWith('/feedback')) return { ok: true, status: 201, json: async () => ({ status: 'accepted' }) };
        if (path.includes('/records/')) return { ok: true, status: 200, json: async () => ({ status: 'available', record }) };
        return { ok: true, status: 200, json: async () => normalHome([record]) };
      },
      now: OWNER_NOW,
    });
    await view.load();
    findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0].listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await answerFeedback(rail, 'unsure', '受付だけで正本にはまだ見えていない');
    expect(collectText(rail)).toContain('記録できたかを確かめられませんでした');
    expect(collectText(rail)).not.toContain('記録しました。');
    view.dispose();
  });

  it('copies a stable record and feedback reference with the applicability reason without writing a new judgment', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    rail.ownerDocument = doc;
    const record = normalRecord({
      record_id: 'normal-reference-1',
      feedback_events: [{ record_id: 'normal-reference-1', event_id: 'event-reference-1', kind: 'result', content: { summary: '結果を確認した' } }],
    });
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: doc,
      autoLoad: false,
      fetcher: async (path) => {
        if (path.includes('/records/')) return { ok: true, status: 200, json: async () => ({ status: 'available', record }) };
        return { ok: true, status: 200, json: async () => normalHome([record]) };
      },
      now: OWNER_NOW,
    });
    await view.load();
    findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0].listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(collectText(rail)).not.toContain('event_id=');
    const details = findAll(rail, (node) => node.className === 'bb-jh-record-details')[0];
    expect(collectText(details)).toContain('良かった: event-reference-1');
    expect(collectText(details)).toContain('次の判断に引き継ぐ');
    const reason = findAll(details, (node) => node.attributes['aria-label'] === '引き継ぐ理由（event-reference-1）')[0];
    const copy = findAll(details, (node) => node.attributes['data-action'] === 'copy-judgment-reference')[1];
    reason.value = '同じ契約条件の判断なので参照する';
    copy.listeners.get('click')();
    let payload = findAll(details, (node) => node.className === 'bb-jh-reference-payload')[1].textContent;
    for (let attempt = 0; attempt < 20 && !/judgment-history-feedback:normal-reference-1:[a-f0-9]{64}/u.test(payload); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      payload = findAll(details, (node) => node.className === 'bb-jh-reference-payload')[1].textContent;
    }
    expect(payload).toContain('"ref": "judgment-history:normal-reference-1"');
    expect(payload).toContain('"event_id": "event-reference-1"');
    expect(payload).toContain('"why": "同じ契約条件の判断なので参照する"');
    expect(payload).toMatch(/judgment-history-feedback:normal-reference-1:[a-f0-9]{64}/u);
    expect(findAll(rail, (node) => node.attributes['data-action'] === 'submit-judgment-feedback')).toHaveLength(1);
    view.dispose();
  });

  it('requests the next normal page and appends records while preserving the reported total', async () => {
    const root = new FakeElement('div');
    const doc = new FakeDocument();
    const first = normalRecord({ record_id: 'normal-page-1' });
    const second = normalRecord({ record_id: 'normal-page-2', recorded_at: '2026-10-04T09:00:00.000Z' });
    const calls = [];
    const view = createJudgmentHistoryUI({
      root,
      document: doc,
      autoLoad: false,
      fetcher: async (path) => {
        calls.push(path);
        const next = path.includes('cursor=next-page');
        return {
          ok: true,
          status: 200,
          json: async () => normalHome(next ? [second, first] : [first], {
            coverage: { complete: true, storage: 'local', total: 2 },
            pagination: { next_cursor: next ? null : 'next-page', limit: 1, has_next: !next },
          }),
        };
      },
      now: OWNER_NOW,
    });
    await view.load();
    expect(findAll(root, (node) => node.className === 'bb-ws-metric')).toHaveLength(0);
    expect(collectText(root)).toContain('同じ範囲の件数: 2件');
    const nextButton = findAll(root, (node) => node.attributes['data-action'] === 'next-page')[0];
    expect(nextButton).toBeTruthy();
    nextButton.listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls[1]).toContain('cursor=next-page');
    expect(findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')).toHaveLength(2);
    expect(collectText(root)).toContain('同じ範囲の件数: 2件');
    view.dispose();
  });

  it('sends normal period and entrypoint filters from the rendered controls', async () => {
    const root = new FakeElement('div');
    const doc = new FakeDocument();
    const calls = [];
    const view = createJudgmentHistoryUI({
      root,
      document: doc,
      autoLoad: false,
      fetcher: async (path) => {
        calls.push(path);
        return { ok: true, status: 200, json: async () => normalHome([normalRecord()]) };
      },
      now: OWNER_NOW,
    });

    await view.load();
    const weekButton = findAll(root, (node) => node.attributes['data-period'] === 'week')[0];
    weekButton.listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls[1]).toContain('period=week');

    chooseFilter(root, 'entrypoint', 'mana');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls[2]).toContain('period=week');
    expect(calls[2]).toContain('entrypoint=mana');
    view.dispose();
  });

  it('hides an unknown reason code outside the source detail', async () => {
    const root = new FakeElement('div');
    const view = createJudgmentHistoryUI({
      root,
      document: new FakeDocument(),
      autoLoad: false,
      fetcher: async () => ({
        ok: true,
        status: 200,
        json: async () => normalHome([normalRecord()], {
          status: 'partial',
          coverage: {
            complete: false,
            storage: 'local',
            total: null,
            sources: [{ entrypoint: 'codex', status: 'partial', reason: 'totally_unknown_code' }],
          },
        }),
      }),
      now: OWNER_NOW,
    });
    await view.load();
    const banner = findAll(root, (node) => node.className?.split(' ').includes('bb-jh-banner'))[0];
    const chips = collectText(findAll(banner, (node) => node.className === 'bb-jh-banner-sources')[0]);
    expect(chips).toContain('Codex：一部（理由を確かめられません）');
    expect(chips).not.toContain('totally_unknown_code');
    expect(collectText(findAll(root, (node) => node.tagName === 'DETAILS')[0])).toContain('理由コード: totally_unknown_code');
    view.dispose();
  });

  it('shows unlabeled references by kind and keeps the id in the record details', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const record = normalRecord({
      record_id: 'unlabeled-1',
      judgment: {
        ...normalRecord().judgment,
        status: 'unknown',
        selected_references: [{ ref: 'phi_visible_or_not_value', availability: 'recorded', why: '当時の基準' }],
      },
    });
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: new FakeDocument(),
      autoLoad: false,
      fetcher: async () => ({ ok: true, status: 200, json: async () => normalHome([record]) }),
      now: OWNER_NOW,
    });
    await view.load();
    const row = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
    expect(collectText(row)).toContain('哲学 1');
    expect(collectText(row)).not.toContain('名前のない参照');
    expect(collectText(row)).not.toContain('未記録');
    expect(collectText(row)).not.toContain('phi_visible_or_not_value');
    expect(collectText(row)).not.toContain('unknown');
    row.listeners.get('click')();
    const details = findAll(rail, (node) => node.className === 'bb-jh-record-details')[0];
    expect(collectText(details)).toContain('phi_visible_or_not_value（哲学・開ける）');
    const outsideDetails = rail.children.filter((child) => !child.contains(details)).map(collectText).join('');
    expect(outsideDetails).toContain('選んだ理由：当時の基準');
    expect(outsideDetails).toContain('名前を確かめられません');
    expect(outsideDetails).not.toContain('phi_visible_or_not_value');
    expect(collectText(rail)).not.toContain('（コピー）');
    view.dispose();
  });

  it('counts a result as looked at from the record or an answer, without the small how-to-add supplement', async () => {
    const root = new FakeElement('div');
    const unchecked = { status: 'unknown', result_summary: null, outcome_status: 'unknown' };
    const answered = normalRecord({
      record_id: 'answered-1',
      execution: unchecked,
      feedback_events: [{ record_id: 'answered-1', event_id: 'event-good', kind: 'result', content: { summary: '良かった', outcome_status: 'confirmed' } }],
    });
    const memoOnly = normalRecord({
      record_id: 'memo-1',
      execution: unchecked,
      feedback_events: [{ record_id: 'memo-1', event_id: 'event-memo', kind: 'feedback', content: { summary: 'まだ分からない' } }],
    });
    const waiting = normalRecord({ record_id: 'waiting-1', execution: unchecked, judgment: { ...normalRecord().judgment, status: 'needs_clarification' } });
    const view = createJudgmentHistoryUI({
      root,
      document: new FakeDocument(),
      autoLoad: false,
      fetcher: async () => ({ ok: true, status: 200, json: async () => normalHome([answered, memoOnly, waiting]) }),
      now: OWNER_NOW,
    });
    await view.load();
    const summary = collectText(findAll(root, (node) => node.className === 'bb-jh-summary')[0]);
    expect(summary).toContain('結果を確かめた判断 1件');
    // RQ-015: the small supplementary note is no longer shown in the normal view.
    expect(summary).not.toContain('判断を開いて「良かったか」を記録すると数えられます');
    expect(summary).not.toContain('結果は自動では記録されません');
    expect(summary).not.toContain('結果を確認済み');
    const rows = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row');
    expect(rows.map(collectText).filter((value) => value.includes('あなたの確認待ち'))).toHaveLength(1);
    expect(rows.map(collectText).join('')).not.toContain('状態は未記録');
    view.dispose();
  });

  it('names the missing fields in words inside the record details only', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const record = normalRecord({
      record_id: 'missing-1',
      judgment: { ...normalRecord().judgment, status: 'unknown' },
      execution: { status: 'unknown', result_summary: null, outcome_status: 'unknown' },
      missing_fields: ['judgment.status', 'execution.status', 'execution.result_summary', 'execution.outcome_status'],
    });
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: new FakeDocument(),
      autoLoad: false,
      fetcher: async (path) => (path.includes('/records/')
        ? { ok: true, status: 200, json: async () => ({ status: 'available', record }) }
        : { ok: true, status: 200, json: async () => normalHome([record]) }),
      now: OWNER_NOW,
    });
    await view.load();
    findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0].listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const details = findAll(rail, (node) => node.className === 'bb-jh-record-details')[0];
    expect(details.open).not.toBe(true);
    expect(collectText(details)).toContain('判断の状態、実行したか、実行の結果、結果を確かめたか');
    const outsideDetails = rail.children.filter((child) => !child.contains(details)).map(collectText).join('');
    expect(outsideDetails).toContain('実行したかは記録されていません');
    expect(outsideDetails).toContain('まだ確かめていません。下の「この判断は良かったか」で記録できます。');
    for (const developerText of ['未記録', 'judgment.status', 'execution.', '未確認', '当時の記録', '次の判断に渡す参照', 'event_id']) {
      expect(outsideDetails).not.toContain(developerText);
    }
    view.dispose();
  });

  it('asks where to fix before sending a correction and sends nothing until then', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const record = normalRecord({ record_id: 'fix-1' });
    const posts = [];
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: new FakeDocument(),
      autoLoad: false,
      fetcher: async (path, init = {}) => {
        if (path.endsWith('/feedback')) { posts.push(JSON.parse(init.body)); return { ok: true, status: 201, json: async () => ({}) }; }
        if (path.includes('/records/')) return { ok: true, status: 200, json: async () => ({ status: 'available', record }) };
        return { ok: true, status: 200, json: async () => normalHome([record]) };
      },
      now: OWNER_NOW,
    });
    await view.load();
    findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0].listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    findAll(rail, (node) => node.attributes['data-action'] === 'submit-judgment-feedback')[0].listeners.get('click')();
    expect(collectText(rail)).toContain('1つ選んでください');
    await answerFeedback(rail, 'fix', '');
    expect(collectText(rail)).toContain('どこを、どう直すかを書いてください。');
    expect(posts).toHaveLength(0);
    await answerFeedback(rail, 'fix', '承認の前にCIの結果も書く');
    expect(posts).toEqual([expect.objectContaining({ kind: 'correction', content: { summary: '承認の前にCIの結果も書く', outcome_status: 'confirmed' } })]);
    view.dispose();
  });

  it('names the organization source in words and marks sources that are not connected', async () => {
    const root = new FakeElement('div');
    const view = createJudgmentHistoryUI({
      root,
      document: new FakeDocument(),
      autoLoad: false,
      fetcher: async () => ({ ok: true, status: 200, json: async () => normalHome([normalRecord()], {
        status: 'partial',
        coverage: {
          complete: false, storage: 'server', total: null,
          sources: [
            { entrypoint: 'codex', status: 'available', reason: null },
            { entrypoint: 'company_os', status: 'unavailable', reason: 'company_os_native_source_not_connected' },
          ],
        },
      }) }),
      now: OWNER_NOW,
    });
    await view.load();
    const trigger = findAll(root, (node) => node.attributes['data-filter'] === 'entrypoint')[0];
    trigger.listeners.get('click')();
    const option = findAll(root, (node) => node.attributes.role === 'option' && node.attributes['data-value'] === 'company_os')[0];
    expect(collectText(option)).toContain('組織のBrainbase');
    expect(collectText(option)).toContain('まだつながっていません');
    const codex = findAll(root, (node) => node.attributes.role === 'option' && node.attributes['data-value'] === 'codex')[0];
    expect(collectText(codex)).not.toContain('つながっていません');
    expect(collectText(root)).not.toContain('Company OS');
    view.dispose();
  });

  it('shows the shared loading stage and skeleton without a floating card or premature counts', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    let resolve;
    const pending = new Promise((settle) => { resolve = settle; });
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: new FakeDocument(),
      autoLoad: false,
      skeletonDelayMs: 0,
      slowDelayMs: 60000,
      fetcher: async () => pending,
      now: OWNER_NOW,
    });
    const loading = view.load();
    await Promise.resolve();
    expect(collectText(root)).toContain('判断の履歴を準備しています');
    expect(collectText(root)).not.toContain('判断の履歴を読み込んでいます…');
    expect(collectText(root)).not.toContain('ロード中');
    expect(findAll(root, node => node.className?.split(' ').includes('bb-ws-loading-card'))).toHaveLength(0);
    expect(findAll(root, node => node.className?.split(' ').includes('bb-ws-loading-stage'))).toHaveLength(1);
    expect(findAll(root, (node) => node.classList.contains('bb-ws-skeleton--table'))).toHaveLength(1);
    expect(findAll(root, (node) => node.attributes.role === 'columnheader')).toHaveLength(0);
    expect(findAll(root, (node) => node.attributes['data-action'] === 'reload')).toHaveLength(0);
    expect(collectText(root)).not.toContain('確認しています…');
    expect(collectText(root)).not.toMatch(/0件/u);
    expect(collectText(root)).not.toContain('この期間の判断履歴はありません。');
    expect(collectText(root)).not.toContain('この期間に取得できた判断履歴はありません。');
    expect(collectText(rail)).toContain('行を選ぶと、使った参照と行った判断を確認できます。');
    resolve({ ok: true, status: 200, json: async () => normalHome([normalRecord()]) });
    await loading;
    expect(findAll(root, node => node.className?.split(' ').includes('bb-ws-loading-stage'))).toHaveLength(0);
    expect(findAll(root, (node) => node.className?.includes('bb-ws-skeleton'))).toHaveLength(0);
    view.dispose();
  });

  it('keeps arrived rows selectable and marks the other sources as still loading', async () => {
    const root = new FakeElement('div');
    let resolve;
    const pending = new Promise((settle) => { resolve = settle; });
    const arrived = normalHome([normalRecord({ record_id: 'arrived-1' })], {
      status: 'partial',
      coverage: {
        complete: false,
        total: null,
        sources: [
          { entrypoint: 'codex', status: 'partial', reason: null },
          { entrypoint: 'claude_code', status: 'pending', reason: null },
        ],
      },
    });
    const view = createJudgmentHistoryUI({
      root,
      document: new FakeDocument(),
      autoLoad: false,
      skeletonDelayMs: 60000,
      slowDelayMs: 60000,
      fetcher: async (_path, _init, context) => {
        context.report(arrived);
        return pending;
      },
      now: OWNER_NOW,
    });
    const loading = view.load();
    await Promise.resolve();
    expect(collectText(root)).toContain('既存の項目で進める');
    expect(collectText(root)).toContain('続きを読み込んでいます…');
    expect(collectText(root)).toContain('1件');
    expect(collectText(root)).not.toContain('全件数は未確認');
    const row = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
    expect(row).toBeTruthy();
    resolve({ ok: true, status: 200, json: async () => arrived });
    await loading;
    view.dispose();
  });

  it('keeps the full screen, not the centered stage, when a filter hides every arrived row while still loading', async () => {
    const root = new FakeElement('div');
    let resolve;
    const pending = new Promise((settle) => { resolve = settle; });
    // Rows have arrived, but they fall outside the default past30days window, so
    // the period filter hides them all. The full-screen stage must not return.
    const arrived = normalHome([normalRecord({ record_id: 'old-1', recorded_at: '2026-01-01T09:00:00.000Z' })], {
      status: 'partial',
      coverage: {
        complete: false,
        total: null,
        sources: [
          { entrypoint: 'codex', status: 'partial', reason: null },
          { entrypoint: 'claude_code', status: 'pending', reason: null },
        ],
      },
    });
    const view = createJudgmentHistoryUI({
      root,
      document: new FakeDocument(),
      autoLoad: false,
      skeletonDelayMs: 60000,
      slowDelayMs: 60000,
      fetcher: async (_path, _init, context) => {
        context.report(arrived);
        return pending;
      },
      now: OWNER_NOW,
    });
    const loading = view.load();
    await Promise.resolve();
    expect(findAll(root, (node) => node.className?.split(' ').includes('bb-ws-loading-stage'))).toHaveLength(0);
    expect(collectText(root)).not.toContain('判断の履歴を準備しています');
    const skeleton = findAll(root, (node) => node.className?.split(' ').includes('bb-ws-skeleton--table'));
    expect(skeleton).toHaveLength(1);
    expect(skeleton[0].attributes['aria-busy']).toBe('true');
    expect(findAll(root, (node) => node.attributes['aria-busy'] === 'true')).not.toHaveLength(0);
    resolve({ ok: true, status: 200, json: async () => arrived });
    await loading;
    view.dispose();
  });

  it('shows the slow detail on the centered stage after the slow delay with reduced motion', async () => {
    const root = new FakeElement('div');
    const previous = globalThis.matchMedia;
    globalThis.matchMedia = (query) => ({ matches: String(query).includes('prefers-reduced-motion'), media: query });
    let resolve;
    const pending = new Promise((settle) => { resolve = settle; });
    const view = createJudgmentHistoryUI({
      root,
      document: new FakeDocument(),
      autoLoad: false,
      skeletonDelayMs: 60000,
      slowDelayMs: 0,
      fetcher: async () => pending,
      now: OWNER_NOW,
    });
    const loading = view.load();
    await Promise.resolve();
    expect(collectText(root)).toContain('判断の履歴を準備しています');
    expect(collectText(root)).toContain('時間がかかっています。このままお待ちください。');
    const stage = findAll(root, (node) => node.className?.split(' ').includes('bb-ws-loading-stage'))[0];
    expect(stage).toBeTruthy();
    expect(stage.className).toContain('is-slow');
    resolve({ ok: false, status: 503 });
    await loading;
    expect(findAll(root, (node) => node.className?.split(' ').includes('bb-ws-loading-stage'))).toHaveLength(0);
    globalThis.matchMedia = previous;
    view.dispose();
  });

  it('removes the centered stage when the history load fails', async () => {
    const root = new FakeElement('div');
    let resolve;
    const pending = new Promise((settle) => { resolve = settle; });
    const view = createJudgmentHistoryUI({
      root,
      document: new FakeDocument(),
      autoLoad: false,
      skeletonDelayMs: 60000,
      slowDelayMs: 60000,
      fetcher: async () => pending,
      now: OWNER_NOW,
    });
    const loading = view.load();
    await Promise.resolve();
    expect(findAll(root, (node) => node.className?.split(' ').includes('bb-ws-loading-stage'))).toHaveLength(1);
    resolve({ ok: false, status: 503 });
    await loading;
    expect(findAll(root, (node) => node.className?.split(' ').includes('bb-ws-loading-stage'))).toHaveLength(0);
    expect(findAll(root, (node) => node.className?.includes('bb-jh-banner'))).not.toHaveLength(0);
    view.dispose();
  });

  it('puts reload inside the alert when the history cannot be read', async () => {
    const root = new FakeElement('div');
    const view = createJudgmentHistoryUI({
      root,
      document: new FakeDocument(),
      autoLoad: false,
      fetcher: async () => ({ ok: false, status: 503 }),
      now: OWNER_NOW,
    });
    await view.load();
    const banner = findAll(root, (node) => node.className?.includes('bb-jh-banner') && node.className.includes('is-danger'))[0];
    expect(banner.attributes.role).toBe('alert');
    expect(collectText(banner)).toContain('データが0件とは確認できていません');
    expect(findAll(banner, (node) => node.tagName === 'BUTTON' && node.textContent === '再読み込み')).toHaveLength(1);
    expect(findAll(root, (node) => node.attributes.role === 'table')).toHaveLength(0);
    view.dispose();
  });
});


describe('judgment history shared drawer and filter lifecycle', () => {
  it('keeps one drawer during asynchronous canonical detail updates and restores the current row on animated close', async () => {
    const doc = new DialogDocument();
    const root = doc.createElement('main'); doc.body.append(root);
    const rail = doc.createElement('aside'); doc.body.append(rail);
    let finishDetail;
    const detail = new Promise(resolve => { finishDetail = resolve; });
    const record = normalRecord();
    const view = createJudgmentHistoryUI({
      root, rail, document: doc, autoLoad: false, now: OWNER_NOW,
      fetcher: async path => path.includes('/records/') ? detail
        : { ok: true, json: async () => normalHome([record]) },
    });
    await view.load();
    const row = findAll(root, node => node.attributes.role === 'row' && node.tagName === 'BUTTON')[0];
    row.listeners.get('click')();
    const dialog = findAll(doc.body, node => node.tagName === 'DIALOG')[0];
    expect(rail.hidden).toBe(true);
    expect(dialog.classList.contains('bb-ws-drawer')).toBe(true);
    expect(collectText(dialog)).toContain('当時の基準');
    finishDetail({ ok: true, json: async () => ({ record: { ...record, judgment: { ...record.judgment, reason: '詳細から届いた理由' } } }) });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(findAll(doc.body, node => node.tagName === 'DIALOG')).toEqual([dialog]);
    expect(collectText(dialog)).toContain('詳細から届いた理由');
    dialog.listeners.get('cancel')({ preventDefault() {} });
    expect(dialog.open).toBe(true);
    expect(dialog.classList.contains('is-closing')).toBe(true);
    dialog.listeners.get('animationend')({ target: dialog, animationName: 'bb-ws-drawer-out' });
    expect(findAll(doc.body, node => node.tagName === 'DIALOG')).toHaveLength(0);
    expect(doc.activeElement.attributes['data-key']).toBe(row.attributes['data-key']);
    view.openDecision(record.record_id);
    expect(findAll(doc.body, node => node.tagName === 'DIALOG')).toHaveLength(1);
    view.dispose();
    expect(findAll(doc.body, node => node.tagName === 'DIALOG')).toHaveLength(0);
  });

  it('does not announce an empty history while loading and shows verified absence only after completion', async () => {
    const doc = new DialogDocument(); const root = doc.createElement('main'); doc.body.append(root);
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const view = createJudgmentHistoryUI({ root, document: doc, autoLoad: false, now: OWNER_NOW,
      skeletonDelayMs: 0, fetcher: async () => pending,
    });
    const loading = view.load();
    expect(collectText(root)).not.toContain('この期間の判断履歴はありません。');
    expect(collectText(root)).not.toContain('この期間に取得できた判断履歴はありません。');
    finish({ ok: true, json: async () => normalHome([], { coverage: { complete: true, total: 0 } }) });
    await loading;
    expect(collectText(root)).toContain('この期間の判断履歴はありません。');
    view.dispose();
  });

  it('anchors notifications in the host page without putting them inside the search content and removes them on dispose', async () => {
    const doc = new DialogDocument(); const page = doc.createElement('section'); doc.body.append(page);
    const root = doc.createElement('main'); page.append(root);
    const view = createJudgmentHistoryUI({ root, notificationRoot: page, document: doc, autoLoad: false, now: OWNER_NOW,
      fetcher: async () => ({ ok: true, json: async () => normalHome([normalRecord()], {
        status: 'partial', coverage: { complete: false },
      }) }),
    });
    await view.load();
    const stack = findAll(page, node => node.classList?.contains('bb-jh-notifications'))[0];
    expect(stack.parentNode).toBe(page);
    expect(root.contains(stack)).toBe(false);
    expect(findAll(stack, node => node.classList?.contains('bb-jh-banner'))).toHaveLength(1);
    view.dispose(); expect(page.contains(stack)).toBe(false);
  });

  it('shows cached rows during retry and leaves one collapsed source warning', async () => {
    vi.useFakeTimers();
    const doc = new DialogDocument(); const root = doc.createElement('main'); doc.body.append(root);
    const pending = [];
    const view = createJudgmentHistoryUI({ root, document: doc, autoLoad: false, now: OWNER_NOW,
      fetcher: () => new Promise(resolve => pending.push(resolve)),
    });
    try {
      const first = view.load();
      expect(collectText(root)).toContain('判断の履歴を準備しています');
      pending.shift()({ ok: true, json: async () => normalHome([normalRecord()]) }); await first;
      expect(collectText(root)).not.toContain('準備しています');
      const retry = view.load(); view.render();
      expect(collectText(root)).toContain('判断の履歴を読み込んでいます…');
      expect(collectText(root)).toContain('既存の項目で進める');
      pending.shift()({ ok: true, json: async () => normalHome([normalRecord()], {
        status: 'partial', coverage: { complete: false, sources: [{ entrypoint: 'mana', status: 'unavailable', reason: 'mana_not_connected' }] },
      }) }); await retry;
      view.render();
      vi.advanceTimersByTime(500);
      expect(findAll(root, node => node.classList?.contains('bb-ws-loading-card'))).toHaveLength(0);
      expect(findAll(root, node => node.classList?.contains('bb-ws-loading-stage'))).toHaveLength(0);
      const cards = findAll(root, node => node.classList?.contains('bb-jh-banner'));
      expect(cards).toHaveLength(1);
      const details = findAll(cards[0], node => node.tagName === 'DETAILS')[0];
      expect(details.open).not.toBe(true);
      expect(collectText(details)).toContain('理由コード: mana_not_connected');
    } finally { view.dispose(); vi.useRealTimers(); }
  });

  it('reports retrieved, matching and total counts without treating partial coverage as a confirmed zero', async () => {
    for (const partial of [false, true]) {
      const doc = new DialogDocument(); const root = doc.createElement('main'); doc.body.append(root);
      const view = createJudgmentHistoryUI({
        root, document: doc, autoLoad: false, now: OWNER_NOW,
        fetcher: async () => ({ ok: true, json: async () => normalHome([normalRecord()], {
          status: partial ? 'partial' : 'available',
          coverage: { complete: !partial, total: partial ? null : 24 },
          pagination: { next_cursor: 'next', limit: 1 },
        }) }),
      });
      await view.load();
      const summary = () => collectText(findAll(root, node => node.className === 'bb-jh-summary')[0]);
      expect(summary()).toContain('取得済み 1件 · 条件一致 1件 · 表示 1–1件');
      expect(summary()).toContain(partial ? '総数 未確認' : '総数 24件');
      const search = findAll(root, node => node.tagName === 'INPUT')[0];
      search.value = 'no matching judgment'; search.listeners.get('input')({ target: search });
      expect(summary()).toContain('取得済み 1件 · 条件一致 0件（取得済みの範囲） · 表示 0件');
      expect(summary()).toContain(partial ? '総数 未確認' : '総数 24件（検索前）');
      expect(collectText(root)).toContain('0件とは確認できません');
      view.dispose();
    }
  });

  it('does not claim nothing was retrieved when records were retrieved but the search matched none', async () => {
    const doc = new DialogDocument(); const root = doc.createElement('main'); doc.body.append(root);
    const view = createJudgmentHistoryUI({
      root, document: doc, autoLoad: false, now: OWNER_NOW,
      fetcher: async () => ({ ok: true, json: async () => normalHome([normalRecord()], { coverage: { complete: true, total: 1 } }) }),
    });
    await view.load();
    const search = findAll(root, node => node.tagName === 'INPUT')[0];
    search.value = 'no matching judgment'; search.listeners.get('input')({ target: search });
    const text = collectText(root);
    expect(text).toContain('取得済み 1件 · 条件一致 0件');
    expect(text).not.toContain('この期間に取得できた判断履歴はありません');
    expect(text).not.toContain('この期間の判断履歴はありません。');
    expect(text).toContain('取得済みの1件のうち、現在の期間・検索条件に一致する判断履歴はありません。');
    view.dispose();
  });

  it('keeps filters inline and the selected filter focused after reload, without stealing search focus', async () => {
    const doc = new DialogDocument(); const root = doc.createElement('main'); doc.body.append(root);
    const requests = [];
    const view = createJudgmentHistoryUI({
      root, document: doc, autoLoad: false, now: OWNER_NOW,
      fetcher: async path => { requests.push(path); return { ok: true, json: async () => normalHome([normalRecord()]) }; },
    });
    await view.load();
    expect(findAll(root, node => node.tagName === 'BUTTON' && node.textContent === '詳細検索')).toHaveLength(0);
    expect(findAll(root, node => node.attributes['aria-label'] === '判断の履歴の絞り込み')).toHaveLength(1);
    chooseFilter(root, 'project', 'project-atlas');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(requests.at(-1)).toContain('project=project-atlas');
    expect(findAll(root, node => node.attributes['data-filter'] === 'project')).toHaveLength(1);
    expect(doc.activeElement.attributes['data-filter']).toBe('project');
    expect(doc.activeElement.attributes['aria-label']).toBe('プロジェクト: Atlas');
    const search = findAll(root, node => node.tagName === 'INPUT')[0]; search.focus();
    search.value = '既存'; search.listeners.get('input')({ target: search });
    expect(doc.activeElement).toBe(search);
    expect(collectText(root)).not.toContain('全件数は未確認');
    const toolbar = findAll(root, node => node.className === 'bb-jh-toolbar-status')[0];
    expect(toolbar.children[0].textContent).toBe('18:00');
    expect(toolbar.children.at(-1).attributes['aria-label']).toBe('判断履歴を再読み込み');
    view.dispose(); expect(doc.listeners.size).toBe(0);
  });
});

describe('judgment basis (story-judgment-history-frame-basis-v1)', () => {
  const frameReferences = [
    { ref: 'phi_visible_or_not_value', kind: 'philosophy', usage: 'constraint:satisfied', why: '画面で見えることが条件', availability: 'unknown' },
    { ref: 'fnd_objective_phi_remove_human_bottleneck_v1_c1', kind: 'objective', usage: 'criterion', availability: 'unknown' },
    { ref: 'fnd_model_sato_world_model_20260928_wm_034_v1', kind: 'model', usage: 'prediction:failed', availability: 'unknown' },
  ];
  const personalReference = { ref: 'adopt_sato_world_model_20260928_wm_055_v1', kind: 'personal_knowledge', usage: 'applied', availability: 'unknown' };
  // Production records relayed today carry only the ref (kind/usage are null).
  const productionShapeReferences = [
    { ref: 'phi_human_decides_ai_runs', kind: null, version: null, digest: null, why: null, usage: null, availability: 'unknown' },
    { ref: 'fnd_model_phi_ui_is_projection_v1_c2', kind: null, version: null, digest: null, why: null, usage: null, availability: 'unknown' },
  ];

  it('parses only the shared usage values', () => {
    expect(parseJudgmentFrameUsage('constraint:violated')).toEqual({ role: 'constraint', detail: 'violated' });
    expect(parseJudgmentFrameUsage('criterion')).toEqual({ role: 'criterion', detail: null });
    expect(parseJudgmentFrameUsage('prediction:held')).toEqual({ role: 'prediction', detail: 'held' });
    expect(parseJudgmentFrameUsage('constraint')).toBeNull();
    expect(parseJudgmentFrameUsage('problem_snapshot')).toBeNull();
    expect(parseJudgmentFrameUsage('判断の根拠')).toBeNull();
  });

  it('claims the owner judgment was not used only when the writer records usage', () => {
    expect(describeJudgmentBasis([...frameReferences, personalReference]).owner).toEqual({ state: 'applied', count: 1 });
    expect(describeJudgmentBasis(frameReferences).owner.state).toBe('not_applied');
    expect(describeJudgmentBasis(productionShapeReferences).owner.state).toBe('unrecorded');
    expect(describeJudgmentBasis(null).owner.state).toBe('unrecorded');
    const groups = describeJudgmentBasis(productionShapeReferences).groups;
    expect(groups.philosophy.map((entry) => entry.reference.ref)).toEqual(['phi_human_decides_ai_runs']);
    expect(groups.model.map((entry) => entry.reference.ref)).toEqual(['fnd_model_phi_ui_is_projection_v1_c2']);
  });

  async function openRecord(references, options = {}) {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const record = normalRecord({ judgment: { ...normalRecord().judgment, selected_references: references } });
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: new FakeDocument(),
      autoLoad: false,
      fetcher: async (path) => ({
        ok: true,
        status: 200,
        json: async () => (String(path).includes('/records/') ? { record } : normalHome([record])),
      }),
      now: OWNER_NOW,
      ...options,
    });
    await view.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const row = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0];
    const rowText = collectText(row);
    row.listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { view, rowText, rail };
  }

  it('shows the frame by name with how it was used, and the owner judgment, before anything else', async () => {
    const names = { phi_visible_or_not_value: '見えなければ価値ではない', fnd_objective_phi_remove_human_bottleneck_v1_c1: '定型判断は自動化され、人は非定型判断を担う。' };
    const resolveReferenceLabels = vi.fn(async (references) => Object.fromEntries(references.map(({ ref }) => [ref, names[ref] ?? ''])));
    const { view, rowText, rail } = await openRecord([...frameReferences, personalReference], { resolveReferenceLabels });

    expect(resolveReferenceLabels).toHaveBeenCalledTimes(1);
    expect(resolveReferenceLabels.mock.calls[0][0].map((entry) => entry.ref)).not.toContain(personalReference.ref);
    expect(rowText).toContain('本人の考えあり');
    expect(rowText).toContain('見えなければ価値ではない');

    const text = collectText(rail);
    expect(text.indexOf('判断の根拠')).toBeLessThan(text.indexOf('判断の理由'));
    expect(text).toContain('見えなければ価値ではない守る制約として使った・守れた');
    expect(text).toContain('照らした基準として使った');
    expect(text).toContain('名前を確かめられません置いた予測として使った・データで外れた');
    expect(text).toContain('あなたの判断の材料（個人KG）を1件使いました。');
    expect(text).not.toContain(personalReference.ref);
    const outsideDetails = (node) => (node.tagName === 'DETAILS' ? '' : `${node.textContent ?? ''}${(node.children ?? []).map(outsideDetails).join('')}`);
    expect(text).toContain('phi_visible_or_not_value');
    expect(outsideDetails(rail)).not.toContain('phi_visible_or_not_value');
    expect(outsideDetails(rail)).not.toContain('fnd_model_sato_world_model_20260928_wm_034_v1');
    view.dispose();
  });

  it('marks a recorded frame without Personal KG as not used', async () => {
    const { view, rowText, rail } = await openRecord(frameReferences);
    expect(rowText).toContain('本人の考えなし');
    expect(collectText(rail)).toContain('あなたの判断の材料（個人KG）は使っていません。');
    view.dispose();
  });

  it('keeps production-shaped records without usage as unrecorded, never as not used', async () => {
    const { view, rowText, rail } = await openRecord(productionShapeReferences);
    expect(rowText).toContain('本人の考え：記録なし');
    expect(rowText).toContain('哲学 1・世界モデル 1');
    const text = collectText(rail);
    expect(text).toContain('個人KGを使ったかどうかは記録されていません。');
    expect(text).toContain('使い方の記録なし');
    expect(text).toContain('名前を確かめられません');
    expect(text).not.toContain('使っていません。');
    view.dispose();
  });

  it('shows past judgments read as read, never as applied (QA-07-3)', async () => {
    const historyReference = { ref: 'a'.repeat(64), kind: 'judgment_history', version: null, digest: null, why: null, usage: 'consulted', availability: 'unknown' };
    const resolveReferenceLabels = vi.fn(async () => ({}));
    const { view, rowText, rail } = await openRecord([...frameReferences, historyReference], { resolveReferenceLabels });

    expect(describeJudgmentBasis([historyReference]).history).toEqual([historyReference]);
    expect(describeJudgmentBasis([historyReference]).others).toEqual([]);
    expect(describeJudgmentBasis([historyReference]).owner.state).toBe('unrecorded');
    expect(resolveReferenceLabels.mock.calls.flatMap(([refs]) => refs.map((entry) => entry.ref))).not.toContain(historyReference.ref);
    expect(rowText).toContain('本人の考えなし');
    const history = findAll(rail, (node) => node.tagName === 'SECTION' && String(node.className).includes('is-history'))[0];
    expect(collectText(history)).toContain('読んだ過去判断');
    expect(collectText(history)).toContain('過去の判断を1件読みました。');
    const text = collectText(rail);
    expect(text).not.toContain('活かした');
    expect(text).not.toContain('そのほかの参照');
    const outsideDetails = (node) => (node.tagName === 'DETAILS' ? '' : `${node.textContent ?? ''}${(node.children ?? []).map(outsideDetails).join('')}`);
    expect(outsideDetails(rail)).not.toContain(historyReference.ref);
    expect(text).toContain(`${historyReference.ref}（読んだ過去判断`);
    view.dispose();
  });

  it('does not call a Personal KG-only record free of references', async () => {
    const { view, rowText } = await openRecord([personalReference]);
    expect(rowText).toContain('本人の考えあり');
    expect(rowText).toContain('判断の枠組みは記録されていません');
    expect(rowText).not.toContain('参照はありません');
    view.dispose();
  });

  it('shows the owner the opening of each used memory with a link to あなたの記憶 (AC-08)', async () => {
    const resolvePersonalMemory = vi.fn(async (refs) => new Map(refs.map((ref) => [ref, { excerpt: '可逆な決定は早く決め、不可逆な決定だけ時間をかける。決める前に、戻せるかどうかと戻すときの費用を確かめる。迷ったら小さく試し、結果を見てから広げる。', href: `#memory?id=${ref}` }])));
    const { view, rail } = await openRecord([...frameReferences, personalReference], { resolvePersonalMemory });
    expect(resolvePersonalMemory).toHaveBeenCalledWith([personalReference.ref], expect.objectContaining({ signal: expect.any(AbortSignal) }));
    const owner = findAll(rail, (node) => node.tagName === 'SECTION' && node.attributes['aria-label'] === '本人の考え')[0];
    const links = findAll(owner, (node) => node.tagName === 'A');
    expect(links.map((link) => link.attributes.href)).toEqual([`#memory?id=${personalReference.ref}`]);
    expect(collectText(links[0])).toMatch(/^可逆な決定は早く決め.*…$/u);
    expect(collectText(owner)).toContain('あなたの判断の材料（個人KG）を1件使いました。');
    view.dispose();
  });

  it('keeps the count only for anyone but the owner, and when the memory lookup fails or finds nothing (AC-08)', async () => {
    const countOnly = 'あなたの判断の材料（個人KG）を1件使いました。この判断には、あなたの考えが入っています。個人KGの中身はここには出しません。';
    for (const options of [
      {},
      { resolvePersonalMemory: vi.fn(async () => { throw new Error('unavailable'); }) },
      { resolvePersonalMemory: vi.fn(async () => ({})) },
    ]) {
      const { view, rail } = await openRecord([...frameReferences, personalReference], options);
      const owner = findAll(rail, (node) => node.tagName === 'SECTION' && node.attributes['aria-label'] === '本人の考え')[0];
      expect(collectText(owner)).toBe(`本人の考え${countOnly}`);
      expect(findAll(owner, (node) => node.tagName === 'A')).toEqual([]);
      view.dispose();
    }
  });

  it('treats a failed name lookup as unconfirmed, not as the id', async () => {
    const resolveReferenceLabels = vi.fn(async () => { throw new Error('forbidden'); });
    const { view, rail } = await openRecord(frameReferences, { resolveReferenceLabels });
    const text = collectText(rail);
    expect(text).toContain('名前を確かめられません守る制約として使った・守れた');
    view.dispose();
  });
});

describe('RQ-015 / UR-015: the small supplementary notes are dropped from the normal view', () => {
  it('keeps the reference kind counts but drops the "no recorded name" supplement', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    rail.ownerDocument = doc;
    // A basis reference with only an id → it renders as a bare kind count, which used
    // to carry a small explanatory note. The count stays; the note is gone.
    const entry = proof({
      decision: { summary: '週次報告を既存の項目で進める', basis: [{ entity_id: 'objective-weekly', layer: 'method' }], inheritance: { sources: [] } },
    });
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: doc,
      autoLoad: false,
      fetcher: async () => ({ ok: true, status: 200, json: async () => home([item(entry)]) }),
      now: OWNER_NOW,
    });
    await view.load();
    findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0].listeners.get('click')();
    const detailText = collectText(rail);
    expect(findAll(rail, (node) => node.className === 'bb-jh-reference-kinds')).toHaveLength(1);
    expect(detailText).not.toContain('この記録には参照の名前が残っていません');
    expect(detailText).not.toContain('記録の詳細」のIDで確かめられます');
    view.dispose();
  });

  it('keeps the handoff heading and copy control but drops its explanatory supplement', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const doc = new FakeDocument();
    root.ownerDocument = doc;
    rail.ownerDocument = doc;
    const record = normalRecord({
      record_id: 'normal-reference-note-1',
      feedback_events: [{ record_id: 'normal-reference-note-1', event_id: 'event-reference-1', kind: 'result', content: { summary: '結果を確認した' } }],
    });
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: doc,
      autoLoad: false,
      fetcher: async (path) => {
        if (path.includes('/records/')) return { ok: true, status: 200, json: async () => ({ status: 'available', record }) };
        return { ok: true, status: 200, json: async () => normalHome([record]) };
      },
      now: OWNER_NOW,
    });
    await view.load();
    findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row')[0].listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const details = findAll(rail, (node) => node.className === 'bb-jh-record-details')[0];
    expect(collectText(details)).toContain('次の判断に引き継ぐ');
    expect(findAll(details, (node) => node.attributes['data-action'] === 'copy-judgment-reference').length).toBeGreaterThan(0);
    expect(collectText(details)).not.toContain('AIへ渡す参照です');
    expect(collectText(details)).not.toContain('コピーしてAIとの会話に貼ります');
    view.dispose();
  });
});

describe('judgment history scoped revalidation', () => {
  function setup(options = {}) {
    const document = new DialogDocument();
    document.defaultView = new EventTarget();
    const root = document.createElement('main');
    document.body.append(root);
    const requests = [];
    const fetcher = (path, init, hooks) => new Promise(resolve => requests.push({
      path, init, hooks, resolve: (payload, status = 200) => resolve({ ok: status === 200, status, json: async () => payload }),
    }));
    const view = createJudgmentHistoryUI({ root, document, now: OWNER_NOW, autoLoad: false, fetcher, ...options });
    const list = (id, options) => normalHome([normalRecord({ record_id: id })], options);
    const recordRow = () => findAll(root, node => node.classList.contains('bb-jh-row'))[0];
    const flush = () => new Promise(resolve => setTimeout(resolve, 0));
    return { document, root, requests, view, list, recordRow, flush };
  }

  it('INV-2 draws cached filter results and revisits synchronously, then exposes a stale error', async () => {
    const { document, root, requests, view, list, recordRow, flush } = setup();
    const first = view.load();
    requests.shift().resolve(list('recent'));
    await first;
    const period = (value) => findAll(root, node => node.attributes['data-period'] === value)[0].listeners.get('click')();
    period('all');
    requests.shift().resolve(list('all-periods'));
    await flush();
    period('past30days');
    expect(recordRow().attributes['data-key']).toBe('recent');
    const old = requests.shift();
    view.detach();
    expect(old.init.signal.aborted).toBe(true);
    expect(root.children).toHaveLength(0);
    const revisit = view.attach();
    expect(recordRow().attributes['data-key']).toBe('recent');
    recordRow().focus();
    requests.shift().resolve(null, 503);
    await revisit;
    old.resolve(list('superseded'));
    await flush();
    expect(recordRow().attributes['data-key']).toBe('recent');
    expect(view.state.phase).toBe('stale_error');
    expect(document.activeElement).toBe(recordRow());
    expect(collectText(root)).toContain('前回取得した記録を表示中');
    view.dispose();
  });

  it.each(['orgId', 'personId', 'sessionEpoch'])('INV-1 discards all previous state on a change to %s', async field => {
    let scope = { orgId: 'first', personId: 'owner', sessionEpoch: 1 };
    let notify;
    const unsubscribe = vi.fn();
    const { root, requests, view, list, recordRow, flush } = setup({
      getScope: () => scope,
      subscribeScope: listener => { notify = listener; return unsubscribe; },
    });
    const first = view.load();
    requests.shift().resolve(list('private'));
    await first;
    const old = view.load();
    const oldRequest = requests.shift();
    scope = { ...scope, [field]: 'next' };
    notify();
    expect(oldRequest.init.signal.aborted).toBe(true);
    expect(collectText(root)).not.toContain('既存の項目で進める');
    requests.shift().resolve(list('public'));
    await flush();
    oldRequest.resolve(list('private'));
    await old;
    expect(recordRow().attributes['data-key']).toBe('public');
    view.dispose();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it.each([401, 403, 'storage'])('INV-1 purges snapshots on %s and displays a recovery action', async cause => {
    const { document, root, requests, view, list, recordRow, flush } = setup();
    const reloadPage = vi.fn();
    document.defaultView.location = { reload: reloadPage };
    const first = view.load();
    requests.shift().resolve(list('private'));
    await first;
    const pending = view.load();
    const request = requests.shift();
    if (cause === 'storage') {
      document.defaultView.dispatchEvent(Object.assign(new Event('storage'), {
        key: 'brainbase:surface-cache:invalidate',
        newValue: JSON.stringify({ type: 'session-invalidated', scopeKey: 'personal:local-owner:local' }),
      }));
    }
    request.resolve(null, typeof cause === 'number' ? cause : 200);
    await pending;
    expect(request.init.signal.aborted).toBe(true);
    expect(view.state.home).toBeNull();
    expect(recordRow()).toBeUndefined();
    expect(collectText(root)).toContain('判断履歴にアクセスできません');
    view.detach();
    await view.attach();
    expect(requests).toHaveLength(0);
    const retry = findAll(root, node => node.attributes['data-action'] === 'retry-authorization')[0];
    if (cause === 'storage') {
      expect(retry).toBeUndefined();
      findAll(root, node => node.textContent === 'ページを再読み込み')[0].listeners.get('click')();
      expect(reloadPage).toHaveBeenCalledOnce();
    } else {
      retry.listeners.get('click')();
      expect(recordRow()).toBeUndefined();
      requests.shift().resolve(list('reauthenticated'));
      await flush();
      expect(recordRow().attributes['data-key']).toBe('reauthenticated');
      expect(collectText(root)).not.toContain('判断履歴にアクセスできません');
    }
    view.dispose();
  });

  it('INV-4 discards a recovery response when the host switches scope while it is in flight', async () => {
    let scope = { orgId: 'old', personId: 'owner', sessionEpoch: 1 };
    let notify;
    const { root, requests, view, list, recordRow, flush } = setup({
      getScope: () => scope,
      subscribeScope: callback => { notify = callback; },
    });
    const first = view.load();
    requests.shift().resolve(null, 401);
    await first;
    findAll(root, node => node.attributes['data-action'] === 'retry-authorization')[0].listeners.get('click')();
    const recovery = requests.shift();
    scope = { ...scope, orgId: 'new', sessionEpoch: 2 };
    notify();
    expect(recovery.init.signal.aborted).toBe(true);
    requests.shift().resolve(list('new-scope'));
    await flush();
    recovery.resolve(list('old-scope'));
    await flush();
    expect(recordRow().attributes['data-key']).toBe('new-scope');
    view.dispose();
  });

  it('prefetches record and detail-only source reads before selection, and discards reads after closing', async () => {
    const resolveReferenceLabels = vi.fn(async () => ({ 'new-source': '追加の出典' }));
    const { document, root, requests, view, recordRow, flush } = setup({ resolveReferenceLabels });
    const canonical = { digest: 'sha256:canonical', revision: 7, version: 'v2', approved_at: '2026-10-05T09:00:00.000Z' };
    const record = normalRecord({ record_id: 'candidate' });
    const detailed = { ...record, ...canonical, judgment: { ...record.judgment,
      selected_references: [{ ref: 'new-source', kind: 'objective' }],
    } };
    const first = view.load();
    requests.shift().resolve(normalHome([record]));
    await first;
    const ledger = findAll(root, node => node.attributes['aria-label'] === '判断履歴')[0];
    ledger.listeners.get('focusin')({ target: { closest: () => recordRow() } });
    const prefetch = requests.shift();
    expect(prefetch.path).toBe('/api/judgment-history/records/candidate');
    expect(prefetch.init.priority).toBe('low');
    prefetch.resolve({ record: detailed });
    await flush();
    expect(resolveReferenceLabels).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ ref: 'new-source' })]), expect.anything(),
    );
    expect(view.state.sourceReads.get('new-source')).toEqual({ status: 'found', label: '追加の出典' });
    expect(view.state.details.get('candidate').record).toMatchObject(canonical);
    expect(findAll(document.body, node => node.tagName === 'DIALOG')).toHaveLength(0);
    recordRow().listeners.get('click')();
    expect(collectText(document.body)).toContain('追加の出典');
    const refresh = requests.shift();
    const dialog = findAll(document.body, node => node.tagName === 'DIALOG')[0];
    dialog.listeners.get('cancel')({ preventDefault() {} });
    dialog.listeners.get('animationend')({ target: dialog, animationName: 'bb-ws-drawer-out' });
    expect(refresh.init.signal.aborted).toBe(true);
    refresh.resolve({ record: { ...detailed, revision: 8 } });
    await flush();
    expect(view.state.selectedKey).toBeNull();
    expect(view.state.details.get('candidate').record).toMatchObject(canonical);
    expect(findAll(document.body, node => node.tagName === 'DIALOG' && node.open)).toHaveLength(0);
    view.dispose();
  });

  it('INV-8 discards a pre-write list response and confirms an ambiguous write by canonical readback', async () => {
    const { document, requests, view, list, flush } = setup();
    const rowId = 'readback';
    const first = view.load();
    requests.shift().resolve(list(rowId));
    await first;
    view.openDecision(rowId);
    requests.shift().resolve({ record: normalRecord({ record_id: rowId }) });
    await flush();
    const pendingRead = view.load();
    const oldRead = requests.shift();
    const submit = answerFeedback(document.body, 'good', '確認済み');
    expect(oldRead.init.signal.aborted).toBe(true);
    // The write intent submits on the next microtask (ui/optimistic-action.js).
    await flush();
    const post = requests.shift();
    const event = JSON.parse(post.init.body);
    post.resolve(null, 503);
    await flush();
    expect(view.state.feedbackDrafts.get(rowId).phase).toBe('reconciling_unknown');
    expect(collectText(document.body)).not.toContain('記録しました。');
    oldRead.resolve(list('superseded'));
    await pendingRead;
    requests.shift().resolve({ record: normalRecord({
      record_id: rowId, digest: 'sha256:readback', revision: 9, feedback_events: [event],
    }) });
    await submit;
    await flush();
    expect(view.state.feedbackDrafts.get(rowId).phase).toBe('saved');
    expect(view.state.aggregate.rows[0].recordId).toBe(rowId);
    expect(view.state.details.get(rowId).record).toMatchObject({ digest: 'sha256:readback', revision: 9 });
    view.dispose();
  });

  it('INV-8 reuses the exact feedback operation key after detach and discards it after scope invalidation', async () => {
    let scope = { personId: 'owner', sessionEpoch: 1 };
    let notify;
    const { document, requests, view, list, flush } = setup({
      getScope: () => scope,
      subscribeScope: callback => { notify = callback; },
    });
    const id = 'feedback-retry';
    async function open() {
      expect(view.openDecision(id)).toBe(true);
      requests.shift().resolve({ record: normalRecord({ record_id: id }) });
      await flush();
    }
    async function send(summary) {
      const settled = answerFeedback(document.body, 'good', summary);
      await flush();
      const request = requests.shift();
      expect(request.path).toBe('/api/judgment-history/feedback');
      const event = JSON.parse(request.init.body);
      expect(request.init.headers['Idempotency-Key']).toBe(event.event_id);
      view.detach();
      expect(request.init.signal.aborted).toBe(true);
      request.resolve({ status: 'accepted' });
      await settled;
      return event.event_id;
    }
    async function attach() {
      const pending = view.attach();
      requests.shift().resolve(list(id));
      await pending;
      await open();
    }
    const firstLoad = view.load();
    requests.shift().resolve(list(id));
    await firstLoad;
    await open();
    const first = await send('同じ操作');
    await attach();
    expect(await send('違う操作')).not.toBe(first);
    await attach();
    expect(await send('同じ操作')).toBe(first);
    scope = { personId: 'another', sessionEpoch: 2 };
    notify();
    await attach();
    expect(await send('同じ操作')).not.toBe(first);
    view.dispose();
  });

  it('INV-2 keeps the list and its freshness state when the next page fails, then retries that cursor', async () => {
    const { root, requests, view, list, recordRow, flush } = setup();
    const first = view.load();
    requests.shift().resolve(list('first-page', { pagination: { next_cursor: 'more', has_next: true } }));
    await first;
    const checkedAt = view.state.checkedAt;
    const next = () => findAll(root, node => node.attributes['data-action'] === 'next-page')[0].listeners.get('click')();
    next();
    const failure = requests.shift();
    expect(failure.path).toContain('cursor=more');
    failure.resolve(null, 503);
    await flush();
    expect(view.state.phase).toBe('ready');
    expect(view.state.checkedAt).toBe(checkedAt);
    expect(recordRow().attributes['data-key']).toBe('first-page');
    expect(collectText(root)).toContain('次のページを読み込めませんでした');
    expect(collectText(root)).not.toContain('前回取得した記録を表示中');
    next();
    const retry = requests.shift();
    expect(retry.path).toBe(failure.path);
    retry.resolve(list('second-page'));
    await flush();
    expect(view.state.aggregate.rows.map(row => row.recordId).sort()).toEqual(['first-page', 'second-page']);
    expect(collectText(root)).not.toContain('次のページを読み込めませんでした');
    view.dispose();
  });

  it('INV-3 keeps an open detail when an incomplete response omits the selected record', async () => {
    const { requests, view, list, flush } = setup();
    const first = view.load();
    requests.shift().resolve(list('selected'));
    await first;
    view.openDecision('selected');
    requests.shift().resolve({ record: normalRecord({ record_id: 'selected' }) });
    await flush();
    const reload = view.load();
    requests.shift().resolve({ ...list('another'), isComplete: false });
    await reload;
    expect(view.state.aggregate.countComplete).toBe(false);
    expect(view.state.selectedKey).toBe('selected');
    view.dispose();
  });
  // Surface cache and write intent contract (W2-0B-4): ui/surface-cache.js and
  // ui/optimistic-action.js replace the screen's own snapshot map and storage key.
  const LOCAL_SCOPE_KEY = 'personal:local-owner:local';
  const signal = (document, key, message) => document.defaultView.dispatchEvent(Object.assign(new Event('storage'), {
    key, newValue: typeof message === 'string' ? message : JSON.stringify(message),
  }));

  it('INV-1 maps a host scope to one surface scope key that other hosts can address', () => {
    expect(surfaceScopeKey(judgmentHistorySurfaceScope({ personId: 'local-owner', sessionEpoch: 'local' }))).toBe(LOCAL_SCOPE_KEY);
    expect(surfaceScopeKey(judgmentHistorySurfaceScope({ orgId: 'org-a', personId: 'person-a', sessionEpoch: 7 })))
      .toBe('org-a:person-a:7');
    // Colons and percent signs in host identifiers stay inside one component.
    expect(surfaceScopeKey(judgmentHistorySurfaceScope({ orgId: 'org:a', personId: 'p%1', sessionEpoch: 'e:1' })))
      .toBe('org%3Aa:p%251:e%3A1');
    expect(judgmentHistorySurfaceScope(null)).toBeNull();
    expect(judgmentHistorySurfaceScope({ personId: 'owner' })).toBeNull();
  });

  it('INV-1 ignores the retired brainbase:session-invalidated key and messages for another scope', async () => {
    const { document, root, requests, view, list, recordRow } = setup();
    const first = view.load();
    requests.shift().resolve(list('kept'));
    await first;
    signal(document, 'brainbase:session-invalidated', '1');
    signal(document, SURFACE_INVALIDATION_CHANNEL, { type: 'session-invalidated', scopeKey: 'personal:another-owner:local' });
    signal(document, SURFACE_INVALIDATION_CHANNEL, { type: 'scope-invalidated', scopeKey: 'org-a:local-owner:local' });
    expect(recordRow().attributes['data-key']).toBe('kept');
    expect(collectText(root)).not.toContain('判断履歴にアクセスできません');
    expect(requests).toHaveLength(0);
    expect(readFileSync(new URL('../../ui/judgment-history.js', import.meta.url), 'utf8'))
      .not.toContain('brainbase:session-invalidated');
    view.dispose();
  });

  it.each([401, 403])('INV-1 sends HTTP %s as session-invalidated on the shared key to every view of the scope', async status => {
    const document = new DialogDocument();
    const stored = [];
    document.defaultView = Object.assign(new EventTarget(), {
      localStorage: { setItem: (key, value) => stored.push([key, JSON.parse(value)]), removeItem() {} },
    });
    const requests = [];
    const fetcher = (path, init) => new Promise(resolve => requests.push({
      path, resolve: (payload, code = 200) => resolve({ ok: code === 200, status: code, json: async () => payload }),
    }));
    const create = () => {
      const root = document.createElement('main');
      document.body.append(root);
      return { root, view: createJudgmentHistoryUI({ root, document, now: OWNER_NOW, autoLoad: false, fetcher }) };
    };
    const source = create();
    const other = create();
    const loaded = other.view.load();
    requests.shift().resolve(normalHome([normalRecord({ record_id: 'other-tab' })]));
    await loaded;
    expect(other.view.state.home).not.toBeNull();
    const rejected = source.view.load();
    requests.shift().resolve(null, status);
    await rejected;
    expect(stored).toEqual([[SURFACE_INVALIDATION_CHANNEL, { type: 'session-invalidated', scopeKey: LOCAL_SCOPE_KEY }]]);
    expect(other.view.state.home).toBeNull();
    expect(collectText(other.root)).toContain('セッションが終了しました');
    expect(collectText(source.root)).toContain('現在の認証情報では判断履歴にアクセスできません');
    source.view.dispose();
    other.view.dispose();
  });

  it('INV-1 drops the scope on scope-invalidated from another tab and reads it again', async () => {
    const { document, requests, view, list, recordRow, flush } = setup();
    const first = view.load();
    requests.shift().resolve(list('before'));
    await first;
    signal(document, SURFACE_INVALIDATION_CHANNEL, { type: 'scope-invalidated', scopeKey: LOCAL_SCOPE_KEY });
    expect(recordRow()).toBeUndefined();
    expect(view.state.home).toBeNull();
    requests.shift().resolve(list('after'));
    await flush();
    expect(recordRow().attributes['data-key']).toBe('after');
    view.dispose();
  });

  it('INV-5 fixes the feedback append to confirmed_only even when optimistic mode and an overlay are requested', async () => {
    expect(JUDGMENT_HISTORY_WRITE_MODES).toEqual({ feedback: 'confirmed_only' });
    expect(Object.isFrozen(JUDGMENT_HISTORY_WRITE_MODES)).toBe(true);
    let headers;
    const action = createJudgmentFeedbackAction({
      eventId: 'event-1',
      mode: 'optimistic',
      overlay: { kind: 'outcome', content: { summary: '先に見せない' } },
      submit: async (request) => { headers = request.headers; return { status: 200 }; },
      lookup: async () => ({ outcome: 'confirmed' }),
    });
    expect(action.read()).toMatchObject({ mode: 'confirmed_only', idempotencyKey: 'event-1', pendingOverlay: undefined });
    const pending = action.run();
    expect(action.read()).toMatchObject({ state: 'pending', pendingOverlay: undefined });
    expect((await pending).state).toBe('confirmed');
    expect(headers).toEqual({ 'Idempotency-Key': 'event-1' });
    // The screen has one write intent, and it goes through the confirmed_only factory.
    const source = readFileSync(new URL('../../ui/judgment-history.js', import.meta.url), 'utf8');
    expect(source.match(/createOptimisticAction\(/gu)).toHaveLength(1);
    expect(source.match(/createJudgmentFeedbackAction\(/gu)).toHaveLength(2);
    expect(source).toMatch(/createOptimisticAction\(\{\s*mode: JUDGMENT_HISTORY_WRITE_MODES\.feedback,\s*irreversible: true,/u);
  });

  async function openFeedbackRecord(id) {
    const context = setup();
    const { requests, view, list, flush } = context;
    const first = view.load();
    requests.shift().resolve(list(id));
    await first;
    view.openDecision(id);
    requests.shift().resolve({ record: normalRecord({ record_id: id, digest: 'sha256:before', revision: 2 }) });
    await flush();
    return context;
  }

  it('INV-5 INV-6 shows nothing as saved while the append is pending and keeps the canonical record', async () => {
    const { document, requests, view, flush } = await openFeedbackRecord('pending');
    void answerFeedback(document.body, 'good', 'まだ確定していない');
    await flush();
    const post = requests.shift();
    expect(post.path).toBe('/api/judgment-history/feedback');
    expect(view.state.feedbackDrafts.get('pending').phase).toBe('submitting');
    expect(view.state.details.get('pending').record).toMatchObject({ digest: 'sha256:before', revision: 2 });
    expect(view.state.details.get('pending').feedbackEvents).toEqual([]);
    expect(view.state.home.records[0].feedbackEvents).toEqual([]);
    expect(collectText(document.body)).not.toContain('記録しました。');
    view.dispose();
  });

  it('INV-7 a feedback 409 shows nothing as saved, reads the canonical record back and forgets the operation', async () => {
    const { document, requests, view, flush } = await openFeedbackRecord('conflict');
    void answerFeedback(document.body, 'good', '競合する');
    await flush();
    const post = requests.shift();
    const event = JSON.parse(post.init.body);
    post.resolve({ error: 'conflict' }, 409);
    await flush();
    expect(collectText(document.body)).not.toContain('記録しました。');
    const readback = requests.shift();
    expect(readback.path).toBe('/api/judgment-history/records/conflict');
    const canonical = { record_id: 'conflict', event_id: 'from-another-tab', kind: event.kind, content: { summary: '別のタブ' } };
    readback.resolve({ record: normalRecord({ record_id: 'conflict', digest: 'sha256:after', revision: 3, feedback_events: [canonical] }) });
    await flush();
    await flush();
    expect(view.state.feedbackDrafts.get('conflict').phase).toBe('unavailable');
    expect(view.state.details.get('conflict').record).toMatchObject({ digest: 'sha256:after', revision: 3 });
    expect(view.state.home.records[0].feedbackEvents.map(item => item.eventId)).toEqual(['from-another-tab']);
    expect(collectText(document.body)).not.toContain('記録しました。');
    // The rejected operation is forgotten: the next append uses a new event id.
    void answerFeedback(document.body, 'good', '競合する');
    await flush();
    const retry = requests.shift();
    expect(retry.path).toBe('/api/judgment-history/feedback');
    expect(JSON.parse(retry.init.body).event_id).not.toBe(event.event_id);
    view.dispose();
  });

  it('INV-7 a feedback 409 whose canonical record already holds the same event is saved once', async () => {
    const { document, requests, view, flush } = await openFeedbackRecord('replayed');
    void answerFeedback(document.body, 'good', '再送');
    await flush();
    const post = requests.shift();
    const event = JSON.parse(post.init.body);
    post.resolve(null, 409);
    await flush();
    requests.shift().resolve({ record: normalRecord({ record_id: 'replayed', feedback_events: [event] }) });
    await flush();
    await flush();
    expect(view.state.feedbackDrafts.get('replayed').phase).toBe('saved');
    expect(view.state.home.records[0].feedbackEvents.map(item => item.eventId)).toEqual([event.event_id]);
    view.dispose();
  });

  it('INV-4 a list response started before a confirmed feedback readback never replaces the stored snapshot', async () => {
    const { document, requests, view, flush, recordRow } = await openFeedbackRecord('snapshot');
    void answerFeedback(document.body, 'good', '保存');
    await flush();
    const post = requests.shift();
    const event = JSON.parse(post.init.body);
    post.resolve({ status: 'saved', event: { ...event, saved: true } });
    await flush();
    requests.shift().resolve({ record: normalRecord({ record_id: 'snapshot', feedback_events: [event] }) });
    await flush();
    await flush();
    expect(view.state.feedbackDrafts.get('snapshot').phase).toBe('saved');
    // A revisit draws the snapshot stored after the readback, with the confirmed event.
    view.detach();
    const revisit = view.attach();
    expect(recordRow().attributes['data-key']).toBe('snapshot');
    expect(view.state.home.records[0].feedbackEvents.map(item => item.eventId)).toEqual([event.event_id]);
    expect(view.state.phase).toBe('revalidating');
    requests.shift().resolve(normalHome([normalRecord({ record_id: 'snapshot', feedback_events: [event] })]));
    await revisit;
    view.dispose();
  });
});

// Item 2956 (#1291): a normal record whose judgment contract never resolved
// lists judgment.contract_unresolved and withholds its summary and reason.
// Only that record names the cause; a record with a summary keeps its text.
describe('judgment history record whose judgment contract did not resolve', () => {
  const unresolvedRecord = () => normalRecord({
    record_id: 'contract-unresolved',
    turn_ref: 'turn-unresolved',
    judgment: { status: 'unknown', summary: null, reason: null, selected_references: null, alternatives: null },
    missing_fields: ['judgment.contract_unresolved', 'judgment.summary', 'judgment.reason'],
  });

  it('picks the empty text from missing_fields', () => {
    expect(missingJudgmentSummaryText(['judgment.contract_unresolved', 'judgment.summary']))
      .toBe('判断契約が確定しなかったため内容を表示できません');
    expect(missingJudgmentSummaryText(['judgment.summary'])).toBe('判断の内容は記録されていません');
    expect(missingJudgmentSummaryText([])).toBe('判断の内容は記録されていません');
    expect(missingJudgmentSummaryText(undefined)).toBe('判断の内容は記録されていません');
    expect(missingJudgmentReasonText(['judgment.contract_unresolved', 'judgment.reason']))
      .toBe('判断契約が確定しなかったため理由を表示できません。');
    expect(missingJudgmentReasonText(['judgment.reason'])).toBe('理由は記録されていません。');
    expect(missingJudgmentReasonText(null)).toBe('理由は記録されていません。');
  });

  it('names the unresolved contract in the row and the detail, and leaves the resolved record unchanged', async () => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const resolved = normalRecord();
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: new FakeDocument(),
      autoLoad: false,
      now: OWNER_NOW,
      fetcher: async (path) => ({
        ok: true,
        status: 200,
        json: async () => (String(path).includes('/records/')
          ? { record: String(path).includes('contract-unresolved') ? unresolvedRecord() : resolved }
          : normalHome([resolved, unresolvedRecord()])),
      }),
    });
    await view.load();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const rows = findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row');
    const unresolvedRow = rows.find((node) => collectText(node).includes('判断契約が確定しなかったため内容を表示できません'));
    const resolvedRow = rows.find((node) => collectText(node).includes('既存の項目で進める'));
    expect(unresolvedRow).toBeTruthy();
    expect(resolvedRow).toBeTruthy();
    expect(unresolvedRow).not.toBe(resolvedRow);
    expect(collectText(unresolvedRow)).not.toContain('判断の内容は記録されていません');
    expect(collectText(resolvedRow)).not.toContain('判断契約が確定しなかった');

    unresolvedRow.listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(collectText(rail)).toContain('判断契約が確定しなかったため内容を表示できません');
    expect(collectText(rail)).toContain('判断契約が確定しなかったため理由を表示できません。');
    expect(collectText(rail)).toContain('判断契約の確定');
    expect(collectText(rail)).not.toContain('判断の内容は記録されていません');
    expect(collectText(rail)).not.toContain('理由は記録されていません。');

    resolvedRow.listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(collectText(rail)).toContain('既存の項目で進める');
    expect(collectText(rail)).toContain('当時のプロジェクト基準に一致するため');
    expect(collectText(rail)).not.toContain('判断契約が確定しなかった');
    view.dispose();
  });
});

describe('judgment history owner retraction', () => {
  const flush = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const action = (node, name) => findAll(node, (entry) => entry.attributes['data-action'] === name);
  const rows = (root) => findAll(root, (node) => node.tagName === 'BUTTON' && node.attributes.role === 'row');

  async function mount(options = {}) {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const doc = new FakeDocument();
    const records = [normalRecord({ recorded_at: '2026-10-05T10:00:00.000Z' }), normalRecord({ record_id: 'normal-record-2', judgment: { ...normalRecord().judgment, summary: '別の判断' } })];
    const paths = [];
    const view = createJudgmentHistoryUI({
      root,
      rail,
      document: doc,
      autoLoad: false,
      now: OWNER_NOW,
      fetcher: async (path) => {
        paths.push(path);
        if (path.includes('/records/')) {
          const id = decodeURIComponent(path.split('/records/')[1].split('?')[0]);
          return { ok: true, status: 200, json: async () => ({ status: 'available', record: records.find((record) => record.record_id === id) }) };
        }
        return { ok: true, status: 200, json: async () => normalHome(records) };
      },
      ...options,
    });
    await view.load();
    rows(root)[0].listeners.get('click')();
    await flush();
    return { root, rail, view, paths };
  }

  it('draws no retraction control when the host does not inject the callback', async () => {
    const { rail, view } = await mount();
    expect(collectText(rail)).toContain('既存の項目で進める');
    expect(collectText(rail)).not.toContain('撤回');
    expect(action(rail, 'retract-judgment-record')).toHaveLength(0);
    view.dispose();
  });

  it('hides the control for records the host does not allow to retract', async () => {
    const onRetractRecord = vi.fn();
    const canRetractRecord = vi.fn(() => false);
    const { rail, view } = await mount({ onRetractRecord, canRetractRecord });
    expect(canRetractRecord).toHaveBeenCalled();
    expect(canRetractRecord.mock.calls.at(-1)[0].recordId).toBe('normal-record-1');
    expect(action(rail, 'retract-judgment-record')).toHaveLength(0);
    expect(collectText(rail)).not.toContain('撤回');
    view.dispose();
  });

  it('confirms a logical retraction with an optional reason and removes the row from the list', async () => {
    const onRetractRecord = vi.fn(async () => undefined);
    const { root, rail, view } = await mount({ onRetractRecord, canRetractRecord: (record) => record.recordId === 'normal-record-1' });
    expect(rows(root)).toHaveLength(2);
    action(rail, 'retract-judgment-record')[0].listeners.get('click')();
    expect(onRetractRecord).not.toHaveBeenCalled();
    const confirm = findAll(rail, (node) => node.attributes.role === 'alertdialog')[0];
    expect(collectText(confirm)).toContain('論理撤回');
    expect(collectText(confirm)).toContain('完全に削除するものではありません');
    const reason = findAll(confirm, (node) => node.attributes['aria-label'] === '撤回の理由（任意）')[0];
    reason.value = 'テストで記録したため';
    reason.listeners.get('input')({ target: reason });
    action(rail, 'confirm-retract-judgment-record')[0].listeners.get('click')();
    expect(collectText(rail)).toContain('撤回しています…');
    await flush();
    expect(onRetractRecord).toHaveBeenCalledTimes(1);
    const [record, context] = onRetractRecord.mock.calls[0];
    expect(record.recordId).toBe('normal-record-1');
    expect(context.reason).toBe('テストで記録したため');
    expect(context.signal).toBeDefined();
    expect(view.state.selectedKey).toBeNull();
    expect(rows(root)).toHaveLength(1);
    expect(collectText(root)).not.toContain('既存の項目で進める');
    expect(collectText(root)).toContain('別の判断');
    expect(collectText(rail)).not.toContain('撤回');
    view.dispose();
  });

  it('passes a null reason when none is written and closes the confirmation on cancel', async () => {
    const onRetractRecord = vi.fn(async () => ({ ok: true }));
    const { rail, view } = await mount({ onRetractRecord });
    action(rail, 'retract-judgment-record')[0].listeners.get('click')();
    action(rail, 'cancel-retract-judgment-record')[0].listeners.get('click')();
    expect(findAll(rail, (node) => node.attributes.role === 'alertdialog')).toHaveLength(0);
    expect(action(rail, 'retract-judgment-record')).toHaveLength(1);
    expect(onRetractRecord).not.toHaveBeenCalled();
    action(rail, 'retract-judgment-record')[0].listeners.get('click')();
    action(rail, 'confirm-retract-judgment-record')[0].listeners.get('click')();
    await flush();
    expect(onRetractRecord.mock.calls[0][1].reason).toBeNull();
    view.dispose();
  });

  it.each([
    ['rejects', async () => { throw new Error('internal: db connection refused at 10.0.0.1'); }],
    ['returns ok false', async () => ({ ok: false })],
  ])('keeps the row and shows a safe message when the callback %s', async (_label, impl) => {
    const onRetractRecord = vi.fn(impl);
    const { root, rail, view } = await mount({ onRetractRecord });
    action(rail, 'retract-judgment-record')[0].listeners.get('click')();
    action(rail, 'confirm-retract-judgment-record')[0].listeners.get('click')();
    await flush();
    expect(rows(root)).toHaveLength(2);
    expect(view.state.selectedKey).not.toBeNull();
    const alert = findAll(rail, (node) => node.attributes.role === 'alert' && node.className.includes('bb-jh-retract-status'))[0];
    expect(alert.textContent).toContain('撤回できませんでした');
    expect(collectText(rail)).not.toContain('10.0.0.1');
    expect(action(rail, 'confirm-retract-judgment-record')[0].attributes.disabled).toBeUndefined();
    view.dispose();
  });

  it('reloads the list when the host asks for it after retraction', async () => {
    const onRetractRecord = vi.fn(async () => ({ reload: true }));
    const { rail, view, paths } = await mount({ onRetractRecord });
    const before = paths.filter((path) => !path.includes('/records/')).length;
    action(rail, 'retract-judgment-record')[0].listeners.get('click')();
    action(rail, 'confirm-retract-judgment-record')[0].listeners.get('click')();
    await flush();
    expect(paths.filter((path) => !path.includes('/records/')).length).toBe(before + 1);
    view.dispose();
  });
});

// BB-130 item 2: reference-only turns record judgment.summary === null. They
// stay in the record but move out of the main list into a collapsed section.
describe('judgment history rows without a judgment summary', () => {
  const unsummarized = (overrides = {}) => normalRecord({
    record_id: 'reference-only',
    turn_ref: 'turn-reference-only',
    judgment: { status: 'unknown', summary: null, reason: null, selected_references: null, alternatives: null },
    missing_fields: ['judgment.summary', 'judgment.reason'],
    ...overrides,
  });
  const mount = async (records, extra = {}) => {
    const root = new FakeElement('div');
    const rail = new FakeElement('aside');
    const byId = new Map(records.map((record) => [record.record_id, record]));
    const view = createJudgmentHistoryUI({
      root, rail, document: new FakeDocument(), autoLoad: false, now: OWNER_NOW,
      fetcher: async (path) => ({
        ok: true,
        status: 200,
        json: async () => {
          const match = String(path).match(/\/records\/([^/?]+)/u);
          return match ? { record: byId.get(decodeURIComponent(match[1])) } : normalHome(records, extra);
        },
      }),
    });
    await view.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { root, rail, view };
  };
  const byClass = (root, name) => findAll(root, (node) => node.className?.split(' ').includes(name));
  const rowsIn = (node) => findAll(node, (child) => child.tagName === 'BUTTON' && child.attributes.role === 'row');

  it('classifies only normal rows with an empty summary as unsummarized', () => {
    expect(isUnsummarizedJudgmentRow({ mode: 'normal', judgment: { summary: null } })).toBe(true);
    expect(isUnsummarizedJudgmentRow({ mode: 'normal', judgment: { summary: '  ' } })).toBe(true);
    expect(isUnsummarizedJudgmentRow({ mode: 'normal', judgment: null })).toBe(true);
    expect(isUnsummarizedJudgmentRow({ mode: 'normal', judgment: { summary: '進める' } })).toBe(false);
    expect(isUnsummarizedJudgmentRow({ mode: 'legacy', proof: { decision: { summary: null } } })).toBe(false);
    const rows = [
      { key: 'a', mode: 'normal', judgment: { summary: '進める' } },
      { key: 'b', mode: 'normal', judgment: { summary: null } },
      { key: 'c', mode: 'legacy', proof: {} },
    ];
    const { main, diagnostics } = partitionJudgmentHistoryRows(rows);
    expect(main.map((row) => row.key)).toEqual(['a', 'c']);
    expect(diagnostics.map((row) => row.key)).toEqual(['b']);
  });

  it('keeps summarized rows in the main list and moves unsummarized rows into a closed diagnostics section with a count', async () => {
    const { root, view } = await mount([normalRecord(), unsummarized()]);
    const [ledger] = byClass(root, 'bb-jh-ledger').filter((node) => !node.className.includes('bb-jh-diagnostics-ledger'));
    const mainRows = rowsIn(ledger);
    expect(mainRows).toHaveLength(1);
    expect(collectText(mainRows[0])).toContain('既存の項目で進める');
    expect(collectText(ledger)).not.toContain('判断の内容は記録されていません');

    const [diagnostics] = byClass(root, 'bb-jh-diagnostics');
    expect(diagnostics.tagName).toBe('DETAILS');
    expect(diagnostics.open).toBe(false);
    expect(collectText(diagnostics)).toContain('記録の診断（判断要約なし）');
    expect(collectText(byClass(diagnostics, 'bb-jh-diagnostics-count')[0])).toBe('1件');
    const diagnosticRows = rowsIn(diagnostics);
    expect(diagnosticRows).toHaveLength(1);
    expect(collectText(diagnosticRows[0])).toContain('判断の内容は記録されていません');
    view.dispose();
  });

  it('shows the unsummarized row detail as before once the section is opened, and keeps the section open across renders', async () => {
    const { root, rail, view } = await mount([normalRecord(), unsummarized()]);
    const [diagnostics] = byClass(root, 'bb-jh-diagnostics');
    diagnostics.open = true;
    diagnostics.listeners.get('toggle')();
    rowsIn(diagnostics)[0].listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(collectText(rail)).toContain('判断の内容は記録されていません');
    expect(collectText(rail)).toContain('理由は記録されていません。');
    const [reopened] = byClass(root, 'bb-jh-diagnostics');
    expect(reopened.open).toBe(true);
    expect(rowsIn(reopened)[0].attributes['aria-pressed']).toBe('true');
    view.dispose();
  });

  it('does not claim an empty history when only unsummarized rows exist', async () => {
    const { root, view } = await mount([unsummarized()], { coverage: { complete: true, total: 1 } });
    const text = collectText(root);
    expect(text).not.toContain('この期間の判断履歴はありません。');
    expect(text).not.toContain('この期間に取得できた判断履歴はありません');
    expect(text).toContain('判断の内容が記録された判断履歴はありません。判断の内容が記録されていない1件は下の「記録の診断（判断要約なし）」で確認できます。');
    expect(rowsIn(byClass(root, 'bb-jh-diagnostics')[0])).toHaveLength(1);
    view.dispose();
  });

  it('renders no diagnostics section when every row has a summary', async () => {
    const { root, view } = await mount([normalRecord()]);
    expect(byClass(root, 'bb-jh-diagnostics')).toHaveLength(0);
    view.dispose();
  });

  it('applies the search filter to the diagnostics section as well', async () => {
    const { root, view } = await mount([normalRecord(), unsummarized()]);
    const search = findAll(root, (node) => node.tagName === 'INPUT')[0];
    search.value = '既存の項目'; search.listeners.get('input')({ target: search });
    expect(byClass(root, 'bb-jh-diagnostics')).toHaveLength(0);
    expect(collectText(root)).toContain('既存の項目で進める');
    view.dispose();
  });
});
