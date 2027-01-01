import { describe, it, expect } from 'vitest';
import {
  GRAPH_ENTITY_TYPE_LABELS, GRAPH_ENTITY_TYPE_MEANINGS, GRAPH_RELATION_LABELS,
  GRAPH_SOURCE_KIND_LABELS, badge, facts, formatDateTime, formatDay, isRecord,
  localDay, notice, recordDetails, textOrNull,
} from '../../ui/graph-view-shared.js';
import { FakeDocument } from './graph-ui-harness.mjs';

describe('Graph input values', () => {
  it('trims surrounding whitespace without converting non-strings', () => {
    expect(textOrNull('　 A B\n')).toBe('A B');
    for (const value of ['', ' \t\n　', null, undefined, 0, false, ['A'], {}]) {
      expect(textOrNull(value)).toBeNull();
    }
  });

  it('accepts records including those without a prototype, but excludes arrays and null', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord(Object.create(null))).toBe(true);
    for (const value of [[], null, undefined, 'text', 1, true, () => {}]) {
      expect(isRecord(value)).toBe(false);
    }
  });
});

describe('Graph calendar boundaries', () => {
  it('keeps the written day even when the UTC year differs', () => {
    expect(formatDay('2025-01-01T00:01:00+09:00')).toBe('2025-01-01');
    expect(formatDay('2024-12-31T23:59:00-08:00')).toBe('2024-12-31');
  });

  it('requires a zero-padded day followed by T', () => {
    for (const value of ['2024-02-29', '2024-2-9T00:00Z', ' 2024-02-29T00:00Z', null, 0]) {
      expect(formatDay(value)).toBeNull();
    }
  });

  it('uses the unknown date label for invalid timestamps and non-strings', () => {
    for (const value of ['', '   ', 'invalid', null, undefined, 0, new Date(0)]) {
      expect(formatDateTime(value)).toBe('日時不明');
    }
  });

  it('formats local dates and minutes on either side of leap-day midnight', () => {
    const before = new Date(2024, 1, 29, 23, 59, 59);
    const after = new Date(before.getTime() + 1000);
    expect(localDay(before)).toBe('2024-02-29');
    expect(localDay(after)).toBe('2024-03-01');
    expect(formatDateTime(before.toISOString())).toBe('2024-02-29 23:59');
    expect(formatDateTime(after.toISOString())).toBe('2024-03-01 00:00');
  });
});

describe('Graph display elements', () => {
  it('sets the notice tone and defaults to status unless given an explicit role', () => {
    const doc = new FakeDocument();
    const message = notice(doc, 'warning', '確認中');
    expect(message).toMatchObject({ tagName: 'P', className: 'bb-graph-notice is-warning', textContent: '確認中' });
    expect(message.getAttribute('role')).toBe('status');
    expect(notice(doc, 'danger', '失敗', 'alert').getAttribute('role')).toBe('alert');
  });

  it('adds a badge tone only when supplied', () => {
    const doc = new FakeDocument();
    expect(badge(doc, '人物')).toMatchObject({ tagName: 'SPAN', className: 'bb-graph-badge', textContent: '人物' });
    expect(badge(doc, '承認済み', 'success').className).toBe('bb-graph-badge is-success');
  });

  it('skips missing and empty facts while retaining zero, false, whitespace and elements', () => {
    const doc = new FakeDocument();
    const label = badge(doc, '人物');
    const list = facts(doc, [
      ['未設定', null], ['空', ''], ['未定義', undefined],
      ['件数', 0], ['公開', false], ['空白', ' '], ['種類', label],
    ]);
    expect(list).toMatchObject({ tagName: 'DL', className: 'bb-graph-facts' });
    expect(list.children.map(node => [node.tagName, node.textContent])).toEqual([
      ['DT', '件数'], ['DD', '0'], ['DT', '公開'], ['DD', 'false'],
      ['DT', '空白'], ['DD', ' '], ['DT', '種類'], ['DD', ''],
    ]);
    expect(list.children.at(-1).children[0]).toBe(label);
  });

  it('keeps the default summary and an empty facts list when no rows remain', () => {
    const details = recordDetails(new FakeDocument(), [['ID', '']]);
    expect(details).toMatchObject({ tagName: 'DETAILS', className: 'bb-graph-audit' });
    expect(details.children).toMatchObject([
      { tagName: 'SUMMARY', textContent: '記録の詳細' },
      { tagName: 'DL', className: 'bb-graph-facts is-mono', children: [] },
    ]);
  });

  it('uses a supplied summary above the record values', () => {
    const details = recordDetails(new FakeDocument(), [['ID', 'abc']], { title: '履歴' });
    expect(details.children[0].textContent).toBe('履歴');
    expect(details.children[1].children.map(node => node.textContent)).toEqual(['ID', 'abc']);
  });
});

describe('Graph label dictionaries', () => {
  it('freezes the dictionaries and each nested relation description', () => {
    for (const dictionary of [GRAPH_ENTITY_TYPE_LABELS, GRAPH_ENTITY_TYPE_MEANINGS,
      GRAPH_SOURCE_KIND_LABELS, GRAPH_RELATION_LABELS]) {
      expect(Object.isFrozen(dictionary)).toBe(true);
    }
    for (const relation of Object.values(GRAPH_RELATION_LABELS)) {
      expect(Object.isFrozen(relation)).toBe(true);
    }
  });

  it('provides Japanese labels for the core types, membership and imports', () => {
    expect(GRAPH_ENTITY_TYPE_LABELS).toMatchObject({
      person: '人物', org: '組織', project: 'プロジェクト', decision: '判断',
    });
    expect(GRAPH_RELATION_LABELS.member_of.label).toBe('所属');
    expect(GRAPH_SOURCE_KIND_LABELS.import).toBe('取り込み');
  });
});
