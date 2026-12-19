import { describe, expect, it } from 'vitest';
import {
  GRAPH_CORRECTION_ERROR_MESSAGES,
  GRAPH_CORRECTION_FIELDS,
  GRAPH_ENTITY_TYPE_LABELS,
  GRAPH_ENTITY_TYPE_MEANINGS,
  GRAPH_NEW_RELATIONS,
  GRAPH_RELATION_LABELS,
  GRAPH_SOURCE_KIND_LABELS,
  badge,
  facts,
  formatDateTime,
  formatDay,
  isRecord,
  localDay,
  notice,
  recordDetails,
  textOrNull,
} from '../../ui/graph-view-shared.js';

class TestElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.className = '';
    this.textContent = '';
  }

  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      child.parentNode = this;
      this.children.push(child);
    }
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  getAttribute(name) {
    return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
  }
}

class TestDocument {
  createElement(tagName) {
    return new TestElement(tagName);
  }
}

const document = new TestDocument();

const localStamp = (value) => {
  const date = new Date(Date.parse(value));
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

describe('textOrNull', () => {
  it('trims a non-empty string and keeps inner text', () => {
    expect(textOrNull('  hello  ')).toBe('hello');
    expect(textOrNull('\t\n 判断 基準 \n')).toBe('判断 基準');
    expect(textOrNull('a  b')).toBe('a  b');
  });

  it.each(['', '   ', '\t\n\r', '\u3000'])('returns null for a blank string %j', (value) => {
    expect(textOrNull(value)).toBeNull();
  });

  it.each([null, undefined, 0, 1, true, false, {}, [], ['x'], () => 'x'])('returns null for non-string %j', (value) => {
    expect(textOrNull(value)).toBeNull();
  });
});

describe('isRecord', () => {
  it('accepts non-null non-array objects and rejects other values', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(Object.create(null))).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord(undefined)).toBe(false);
    expect(isRecord('object')).toBe(false);
    expect(isRecord(42)).toBe(false);
    expect(isRecord(true)).toBe(false);
    expect(isRecord(() => {})).toBe(false);
  });
});

describe('formatDay', () => {
  it('returns the written calendar day without converting time zones', () => {
    expect(formatDay('2026-01-05T23:59:59+09:00')).toBe('2026-01-05');
    expect(formatDay('2026-01-05T00:00:00Z')).toBe('2026-01-05');
    expect(formatDay('2026-12-31T00:00:00-08:00')).toBe('2026-12-31');
    expect(formatDay('2024-02-29T12:00:00Z')).toBe('2024-02-29');
  });

  it.each([
    '2026-01-05',
    '2026-01-05 00:00:00',
    '2026-1-05T00:00:00Z',
    '2026-01-5T00:00:00Z',
    ' 2026-01-05T00:00:00Z',
    '2026-01-05t00:00:00Z',
    '',
    'not-a-date',
  ])('returns null when no ISO day prefix is present: %j', (value) => {
    expect(formatDay(value)).toBeNull();
  });

  it.each([null, undefined, 20260105, {}, []])('returns null for non-string %j', (value) => {
    expect(formatDay(value)).toBeNull();
  });
});

describe('formatDateTime', () => {
  it('formats a local timestamp with zero-padded month, day, hour and minute', () => {
    expect(formatDateTime('2026-01-05T09:07:00')).toBe('2026-01-05 09:07');
    expect(formatDateTime('2026-01-05T04:05:00')).toBe('2026-01-05 04:05');
    expect(formatDateTime('2026-12-31T23:59:00')).toBe('2026-12-31 23:59');
    expect(formatDateTime('2024-02-29T00:00:00')).toBe('2024-02-29 00:00');
  });

  it('formats an offset timestamp using the local calendar date and clock', () => {
    expect(formatDateTime('2026-06-15T12:34:56Z')).toBe(localStamp('2026-06-15T12:34:56Z'));
    expect(formatDateTime('2026-01-01T00:30:00+09:00')).toBe(localStamp('2026-01-01T00:30:00+09:00'));
  });

  it.each([
    'not-a-date',
    '',
    '   ',
    '2026-13-01T00:00:00',
    null,
    undefined,
    0,
    1700000000000,
    {},
    [],
  ])('returns 日時不明 for an unparseable value %j', (value) => {
    expect(formatDateTime(value)).toBe('日時不明');
  });
});

describe('localDay', () => {
  it('formats the local calendar day with zero padding', () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59, 59))).toBe('2026-01-05');
    expect(localDay(new Date(2026, 8, 7, 0, 0, 0))).toBe('2026-09-07');
    expect(localDay(new Date(2026, 11, 31, 12, 0, 0))).toBe('2026-12-31');
    expect(localDay(new Date(2024, 1, 29, 6, 30, 0))).toBe('2024-02-29');
  });

  it('uses the current local date when no date is passed', () => {
    const before = localDay(new Date());
    const actual = localDay();
    const after = localDay(new Date());
    expect([before, after]).toContain(actual);
  });
});

describe('notice', () => {
  it('creates a status paragraph with the tone class by default', () => {
    const element = notice(document, 'info', '読み込んでいます。');
    expect(element.tagName).toBe('P');
    expect(element.className).toBe('bb-graph-notice is-info');
    expect(element.textContent).toBe('読み込んでいます。');
    expect(element.getAttribute('role')).toBe('status');
  });

  it('applies the tone and allows an explicit role', () => {
    const element = notice(document, 'error', '保存できません。', 'alert');
    expect(element.className).toBe('bb-graph-notice is-error');
    expect(element.getAttribute('role')).toBe('alert');
    expect(element.textContent).toBe('保存できません。');
  });

  it('keeps an empty tone suffix and an empty message when given', () => {
    const element = notice(document, '', null);
    expect(element.className).toBe('bb-graph-notice is-');
    expect(element.textContent).toBe('');
    expect(element.getAttribute('role')).toBe('status');
  });
});

describe('badge', () => {
  it('creates a span with no tone class when the tone is empty', () => {
    const element = badge(document, '有効');
    expect(element.tagName).toBe('SPAN');
    expect(element.className).toBe('bb-graph-badge');
    expect(element.textContent).toBe('有効');
    expect(element.getAttribute('role')).toBeNull();
  });

  it('adds the tone class when a tone is given', () => {
    expect(badge(document, '確認待ち', 'pending').className).toBe('bb-graph-badge is-pending');
    expect(badge(document, '終了', 'muted').className).toBe('bb-graph-badge is-muted');
  });

  it('keeps an explicit empty tone as the plain badge', () => {
    const element = badge(document, '', '');
    expect(element.className).toBe('bb-graph-badge');
    expect(element.textContent).toBe('');
  });
});

describe('facts', () => {
  it('renders rows as dt and dd pairs in input order', () => {
    const list = facts(document, [
      ['名前', '田中'],
      ['状態', '進行中'],
    ]);
    expect(list.tagName).toBe('DL');
    expect(list.className).toBe('bb-graph-facts');
    expect(list.children.map((child) => child.tagName)).toEqual(['DT', 'DD', 'DT', 'DD']);
    expect(list.children[0].textContent).toBe('名前');
    expect(list.children[1].textContent).toBe('田中');
    expect(list.children[2].textContent).toBe('状態');
    expect(list.children[3].textContent).toBe('進行中');
  });

  it('skips only null, undefined and the empty string, keeping 0 and false', () => {
    const list = facts(document, [
      ['空文字', ''],
      ['null', null],
      ['undefined', undefined],
      ['ゼロ', 0],
      ['偽', false],
      ['文字のゼロ', '0'],
    ]);
    expect(list.children.map((child) => child.tagName)).toEqual(['DT', 'DD', 'DT', 'DD', 'DT', 'DD']);
    expect(list.children.map((child) => child.textContent)).toEqual(['ゼロ', '0', '偽', 'false', '文字のゼロ', '0']);
  });

  it('appends an element value instead of stringifying it', () => {
    const child = new TestElement('strong');
    child.textContent = '強調';
    const list = facts(document, [['値', child]]);
    expect(list.children).toHaveLength(2);
    expect(list.children[1].children).toEqual([child]);
    expect(child.parentNode).toBe(list.children[1]);
  });

  it('uses a custom class name and returns an empty list for no rows', () => {
    const custom = facts(document, [], 'is-mono');
    expect(custom.tagName).toBe('DL');
    expect(custom.className).toBe('is-mono');
    expect(custom.children).toHaveLength(0);
  });
});

describe('recordDetails', () => {
  it('creates a disclosure with the default title and mono facts list', () => {
    const details = recordDetails(document, [['ID', 'ent-1'], ['ダイジェスト', 'abc']]);
    expect(details.tagName).toBe('DETAILS');
    expect(details.className).toBe('bb-graph-audit');
    expect(details.children).toHaveLength(2);
    const [summary, list] = details.children;
    expect(summary.tagName).toBe('SUMMARY');
    expect(summary.textContent).toBe('記録の詳細');
    expect(list.tagName).toBe('DL');
    expect(list.className).toBe('bb-graph-facts is-mono');
    expect(list.children.map((child) => child.textContent)).toEqual(['ID', 'ent-1', 'ダイジェスト', 'abc']);
  });

  it('uses a custom title and keeps the default when title is undefined', () => {
    expect(recordDetails(document, [], { title: '履歴の詳細' }).children[0].textContent).toBe('履歴の詳細');
    expect(recordDetails(document, [], { title: undefined }).children[0].textContent).toBe('記録の詳細');
    expect(recordDetails(document, []).children[0].textContent).toBe('記録の詳細');
  });

  it('still renders the disclosure and facts list when rows are empty', () => {
    const details = recordDetails(document, [['空', null]]);
    const [summary, list] = details.children;
    expect(summary.textContent).toBe('記録の詳細');
    expect(list.className).toBe('bb-graph-facts is-mono');
    expect(list.children).toHaveLength(0);
  });
});

describe('frozen label dictionaries', () => {
  it('maps known entity types to non-empty Japanese labels', () => {
    expect(GRAPH_ENTITY_TYPE_LABELS.person).toBe('人物');
    expect(GRAPH_ENTITY_TYPE_LABELS.org).toBe('組織');
    expect(GRAPH_ENTITY_TYPE_LABELS.project).toBe('プロジェクト');
    expect(GRAPH_ENTITY_TYPE_LABELS.decision).toBe('判断');
    for (const [key, label] of Object.entries(GRAPH_ENTITY_TYPE_LABELS)) {
      expect(key).not.toBe('');
      expect(typeof label).toBe('string');
      expect(label.trim()).not.toBe('');
    }
  });

  it('cannot be mutated, extended or deleted from', () => {
    expect(Object.isFrozen(GRAPH_ENTITY_TYPE_LABELS)).toBe(true);
    expect(() => { GRAPH_ENTITY_TYPE_LABELS.person = '変更'; }).toThrow(TypeError);
    expect(() => { GRAPH_ENTITY_TYPE_LABELS.unknown = '未知'; }).toThrow(TypeError);
    expect(() => { delete GRAPH_ENTITY_TYPE_LABELS.person; }).toThrow(TypeError);
    expect(() => Object.defineProperty(GRAPH_ENTITY_TYPE_LABELS, 'person', { value: '変更' })).toThrow(TypeError);
    expect(GRAPH_ENTITY_TYPE_LABELS.person).toBe('人物');
    expect(Object.hasOwn(GRAPH_ENTITY_TYPE_LABELS, 'unknown')).toBe(false);
    expect(Object.hasOwn(GRAPH_ENTITY_TYPE_LABELS, 'constructor')).toBe(false);
  });

  it.each([
    ['GRAPH_ENTITY_TYPE_MEANINGS', GRAPH_ENTITY_TYPE_MEANINGS],
    ['GRAPH_RELATION_LABELS', GRAPH_RELATION_LABELS],
    ['GRAPH_NEW_RELATIONS', GRAPH_NEW_RELATIONS],
    ['GRAPH_SOURCE_KIND_LABELS', GRAPH_SOURCE_KIND_LABELS],
    ['GRAPH_CORRECTION_FIELDS', GRAPH_CORRECTION_FIELDS],
    ['GRAPH_CORRECTION_ERROR_MESSAGES', GRAPH_CORRECTION_ERROR_MESSAGES],
  ])('%s is frozen at the top level', (_name, table) => {
    expect(Object.isFrozen(table)).toBe(true);
    const key = Object.keys(table)[0];
    expect(() => { table[key] = '変更'; }).toThrow(TypeError);
    expect(() => { delete table[key]; }).toThrow(TypeError);
  });

  it('freezes the nested relation, new-relations and correction-field entries', () => {
    expect(Object.values(GRAPH_RELATION_LABELS).every(Object.isFrozen)).toBe(true);
    expect(Object.values(GRAPH_NEW_RELATIONS).every(Object.isFrozen)).toBe(true);
    expect(Object.values(GRAPH_CORRECTION_FIELDS).every(Object.isFrozen)).toBe(true);
    expect(() => { GRAPH_RELATION_LABELS.member_of.label = '変更'; }).toThrow(TypeError);
    expect(() => { GRAPH_NEW_RELATIONS.member_of.from = 'org'; }).toThrow(TypeError);
    expect(() => { GRAPH_CORRECTION_FIELDS.name.max = 1; }).toThrow(TypeError);
  });
});
