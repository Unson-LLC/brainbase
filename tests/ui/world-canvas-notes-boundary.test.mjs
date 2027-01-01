import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
vi.mock('../../workspace-kit.js', () => import('../../ui/workspace-kit.js'));
vi.mock('../../workspace-kit.js?capability=workspace-skeleton-v1', () => import('../../ui/workspace-kit.js'));
vi.mock('../../surface-cache.js', () => import('../../ui/surface-cache.js'));
import { workCanvasNotes } from '../../ui/world/world-canvas-notes.js';
import { createWorldCanvasUI } from '../../ui/world/world-canvas-ui.js';
import { FakeDocument, collectText } from './world-canvas-harness.mjs';

// Boundary cases for the compact canvas notices: empty input, very long reasons,
// the accessible names they are drawn with, and when a notice can open details.
const complete = { state: 'complete', items: [] };
const reads = (overrides = {}) => ({ tasks: complete, persons: complete, decisions: complete, relations: complete, ...overrides });
const ok = (extra = {}) => ({ status: 'ok', reads: reads(), ...extra });

const mounted = [];
function mount() {
  const doc = new FakeDocument();
  const stage = doc.createElement('div').setRect({ width: 1200, height: 740 });
  const canvas = doc.createElement('canvas');
  stage.append(canvas);
  doc.body.append(stage);
  const ui = createWorldCanvasUI({ doc, stage, onReset: vi.fn(), onCity: vi.fn(), onSky: vi.fn(), onDismissTask: vi.fn() });
  mounted.push(ui);
  const find = (part) => stage.querySelector(`.bb-world-canvas-${part}`);
  return { ui, find };
}
// Mirrors how world-view.js hands these notices to the canvas UI.
function show(ui, notes, openCity = vi.fn()) {
  for (const { opens, ...note } of notes) ui.addNote(opens === 'city' ? { ...note, action: { label: '詳細を開く', onClick: openCity } } : note);
  return openCity;
}
afterEach(() => { mounted.splice(0).forEach((ui) => ui.dispose()); });

describe('empty notices', () => {
  it.each([undefined, null])('returns no notice for %s work', (work) => {
    expect(workCanvasNotes(work)).toEqual([]);
  });

  it('treats an ok response without any reads as unknown, never as zero', () => {
    const notes = workCanvasNotes({ status: 'ok' });
    expect(notes.filter((note) => note.summary).map((note) => note.summary)).toEqual(['仕事：状態不明', '人物：状態不明', '方針の決定：状態不明', '関係：状態不明']);
    for (const note of notes.slice(0, 4)) expect(note.text).toContain('理由不明。読めていない記録は0件とは限りません。');
    expect(notes.at(-1)).toEqual({ label: '区画の時点', tone: 'info', text: '仕事の読み込み：時点不明。表示は読み込んだ時点の記録です。' });
  });

  it('keeps an unknown or empty status as 読めない with an unknown reason', () => {
    for (const status of [undefined, '', 'surprise']) {
      const [note] = workCanvasNotes({ status });
      expect(note.summary).toBe('仕事：読めない（0件とは確認できません）');
      expect(note.text).toContain('理由不明');
    }
  });

  it('adds no record-gap notice for an empty, missing or unreadable summary', () => {
    for (const summary of [undefined, {}, { state: 'complete' }, { state: 'complete', needs_check: [] }, { state: 'failed', needs_check: ['t1'] }]) {
      expect(workCanvasNotes(ok({ summary })).some((note) => note.label === '記録の確認')).toBe(false);
    }
  });

  it('draws a note without summary only in help, and an all-empty note nowhere', () => {
    const { ui, find } = mount();
    show(ui, workCanvasNotes(ok()));
    expect(find('quests').children).toHaveLength(0);
    expect(find('notes').children).toHaveLength(1);
    ui.addNote({});
    ui.addNote({ summary: '   ' });
    expect(find('notes').children).toHaveLength(2);
    expect(find('quests').children).toHaveLength(0);
  });
});

describe('long reasons', () => {
  const many = 'codes_not_permitted,page_limit_reached,limit_reached,upstream_timeout,upstream_request_failed';

  it('joins every reason into the full text and de-duplicates the short words', () => {
    const [note] = workCanvasNotes(ok({ reads: reads({ persons: { state: 'partial', reason: many } }) })).filter((item) => item.summary);
    expect(note.summary).toBe('人物：一部だけ読めた（権限外の案件あり・件数が上限・応答なし・接続できない）');
    expect(note.text.split('。').length).toBeGreaterThan(5);
    expect(note.text.endsWith('読めていない記録は0件とは限りません。')).toBe(true);
  });

  it('keeps an unknown long reason whole in the text but adds no guessed short words', () => {
    const reason = 'x'.repeat(2000);
    const [note] = workCanvasNotes(ok({ reads: reads({ relations: { state: 'failed', reason } }) })).filter((item) => item.summary);
    expect(note.summary).toBe('関係：読込失敗');
    expect(note.text).toContain(reason);
  });

  it('shows the whole long text in help and the unabridged summary as the accessible name', () => {
    const { ui, find } = mount();
    const notes = workCanvasNotes(ok({ reads: reads({ tasks: { state: 'partial', reason: many } }) }));
    show(ui, notes);
    const [quest] = find('quests').children;
    const summary = notes[0].summary;
    expect(quest.getAttribute('aria-label')).toBe(summary);
    expect(collectText(quest.querySelector('.bb-world-canvas-quest-text'))).toBe(summary);
    expect(collectText(find('notes'))).toContain(notes[0].text);
  });

  it('ellipsizes a quest on one line and wraps long text in help', () => {
    const css = readFileSync(new URL('../../ui/world/world-canvas-ui.css', import.meta.url), 'utf8');
    const rule = (selector) => css.match(new RegExp(`${selector.replace(/[.-]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
    const quest = rule('.bb-world-canvas-quest-text');
    expect(quest).toMatch(/white-space:\s*nowrap/);
    expect(quest).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule('.bb-world-canvas-help-body')).toMatch(/overflow-wrap:\s*anywhere/);
  });
});

describe('accessible attributes and the way to details', () => {
  it('opens city details only from the record-gap notice', () => {
    const { ui, find } = mount();
    const work = ok({ reads: reads({ decisions: { state: 'forbidden' } }), summary: { state: 'partial', needs_check: ['a', 'b'] } });
    const openCity = show(ui, workCanvasNotes(work));
    const quests = find('quests').children;
    expect(quests.map((quest) => quest.getAttribute('aria-label'))).toEqual(['方針の決定：権限がなく読めない', '記録の要確認 2件']);
    const [warning, gap] = quests;
    expect(warning.classList.contains('is-static')).toBe(true);
    expect(warning.querySelectorAll('button')).toHaveLength(0);
    expect(gap.classList.contains('has-way')).toBe(true);
    const [press] = gap.querySelectorAll('button');
    expect(press.getAttribute('type')).toBe('button');
    expect(collectText(press)).toBe('詳細を開く');
    press.click();
    expect(openCity).toHaveBeenCalledTimes(1);
  });

  it('keeps the symbol hidden from assistive tech and the quest list polite', () => {
    const { ui, find } = mount();
    show(ui, workCanvasNotes({ status: 'failed', reason: 'upstream_timeout' }));
    expect(find('quests').getAttribute('aria-live')).toBe('polite');
    expect(find('quests').getAttribute('aria-label')).toBe('確認が必要なこと');
    const [quest] = find('quests').children;
    expect(quest.querySelector('.bb-world-canvas-quest-symbol').getAttribute('aria-hidden')).toBe('true');
    expect(collectText(quest.querySelector('.bb-world-canvas-quest-symbol'))).toBe('!');
  });

  it('marks only the record gap as openable, and only for one or more records', () => {
    const at = (needs) => workCanvasNotes(ok({ summary: { state: 'complete', needs_check: needs } }));
    expect(at(['t1']).filter((note) => note.opens)).toEqual([expect.objectContaining({ label: '記録の確認', tone: 'attention', opens: 'city', summary: '記録の要確認 1件' })]);
    expect(at([]).some((note) => note.opens)).toBe(false);
    expect(workCanvasNotes({ status: 'failed' }).some((note) => note.opens)).toBe(false);
  });
});
