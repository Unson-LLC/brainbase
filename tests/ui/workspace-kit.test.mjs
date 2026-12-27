import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  workspaceButton,
  workspaceCandidateChoices,
  workspaceStepBand,
  workspaceSummaryCard,
  workspaceIdentityChip,
  workspaceViewMotion,
  workspaceStatusPill,
  workspaceProgressBar,
  workspaceEmptyState,
  workspaceActionIcon,
  workspaceFilterOption,
  workspaceCloseDrawer,
  workspaceDismissNotification,
  workspaceTabList,
  workspaceDefinition,
  workspaceDetailEmpty,
  workspaceLedger,
  workspaceMetrics,
  workspaceNotice,
  workspaceNotificationCard,
  workspaceErrorCard,
  workspaceLoadingCard,
  workspaceLoadingStage,
  workspaceSkeleton,
  workspacePageHeader,
  workspaceRailBlock,
  workspaceRailHead,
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
  }
  append(...children) { for (const child of children) if (child !== null && child !== undefined) this.children.push(child); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
}
class FakeDocument { createElement(tagName) { return new FakeElement(tagName); } }
const doc = new FakeDocument();
const text = (node) => `${node?.textContent ?? ''}${(node?.children ?? []).map(text).join('')}`;
const findAll = (node, predicate, found = []) => {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) findAll(child, predicate, found);
  return found;
};
const byClass = (node, className) => findAll(node, (item) => String(item.className).split(' ').includes(className));

describe('controlled workflow presentation', () => {
  it('shows only supplied choices and waits for the host to accept a selection', () => {
    const change = vi.fn();
    const root = workspaceCandidateChoices(doc, { label: 'Record choices', value: 'a', items: [{ value: 'a', label: 'Alpha', reason: 'Same alias' }, { value: 'b', label: 'Beta' }, { value: 'c', label: 'Unavailable', disabled: true }], onChange: change });
    expect(root.children).toHaveLength(3);
    root.children[1].listeners.get('click')();
    expect(change).toHaveBeenCalledWith('b', expect.objectContaining({ label: 'Beta' }));
    expect(root.children[0].attributes['aria-pressed']).toBe('true');
    root.update('b');
    expect(root.children.map(button => button.attributes['aria-pressed'])).toEqual(['false', 'true', 'false']);
    root.children[2].listeners.get('click')();
    expect(change).toHaveBeenCalledTimes(1);
    root.update('b', { disabled: true }); root.children[0].listeners.get('click')();
    expect(change).toHaveBeenCalledTimes(1);
  });

  it('keeps step completion separate from selection and preserves unknown status text', () => {
    const change = vi.fn();
    const root = workspaceStepBand(doc, { label: 'Steps', value: 'one', steps: [{ id: 'one', label: 'Inspect', status: 'Not confirmed' }, { id: 'two', label: 'Apply', status: 'Complete', complete: true }, { id: 'three', label: 'Locked', disabled: true }], onChange: change });
    const controls = byClass(root, 'bb-ws-step');
    expect(text(root)).toContain('Not confirmed');
    expect(controls[0].className).not.toContain('is-complete');
    expect(controls[1].className).toContain('is-complete');
    controls[1].listeners.get('click')();
    expect(change).toHaveBeenCalledWith('two', expect.objectContaining({ label: 'Apply' }));
    expect(controls[0].attributes['aria-current']).toBe('step');
    root.update('two'); expect(controls[1].attributes['aria-current']).toBe('step');
    controls[2].listeners.get('click')(); expect(change).toHaveBeenCalledTimes(1);
  });
});

describe('compact list presentation primitives', () => {
  it('keeps confirmed segment proportions and puts review last without changing caller data', () => {
    const segments = [{ value: 2, tone: 'review' }, { value: 3, tone: 'done' }, { value: 5, tone: 'remaining' }];
    const bar = workspaceProgressBar(doc, { segments, label: '3 of 10 complete, 2 awaiting review' });
    expect(bar.attributes.role).toBe('img');
    expect(bar.attributes['aria-label']).toBe('3 of 10 complete, 2 awaiting review');
    expect(bar.children.map(segment => segment.attributes.class)).toEqual([
      'bb-ws-progress-segment is-done', 'bb-ws-progress-segment is-remaining', 'bb-ws-progress-segment is-review',
    ]);
    expect(bar.children.map(segment => [segment.attributes.x, segment.attributes.width])).toEqual([['0', '30'], ['30', '50'], ['80', '20']]);
    expect(segments[0].tone).toBe('review');
  });

  it('rejects unknown or invalid quantities instead of painting a false empty bar', () => {
    for (const value of [null, undefined, '3', NaN, Infinity, -1]) {
      expect(() => workspaceProgressBar(doc, { segments: [{ value, tone: 'done' }] })).toThrow('workspace_progress_segments_required');
    }
    expect(() => workspaceProgressBar(doc)).toThrow('workspace_progress_segments_required');
    expect(() => workspaceProgressBar(doc, { segments: [{ value: 1, tone: 'unknown' }] })).toThrow('workspace_progress_segments_required');
    expect(() => workspaceProgressBar(doc, { segments: [{ value: 0, tone: 'done' }] })).toThrow('workspace_progress_total_must_be_positive');
    expect(() => workspaceProgressBar(doc, { segments: [{ value: Number.MAX_VALUE, tone: 'done' }, { value: Number.MAX_VALUE, tone: 'review' }] })).toThrow('workspace_progress_total_must_be_positive');
    const bar = workspaceProgressBar(doc, { segments: [{ value: 0, tone: 'review' }, { value: 4, tone: 'done' }] });
    expect(bar.attributes['aria-hidden']).toBe('true');
    expect(bar.children).toHaveLength(1);
    expect(bar.children[0].attributes.width).toBe('100');
  });

  it('keeps the default pill unchanged and offers a compact opt-in', () => {
    expect(workspaceStatusPill(doc, { label: 'Pending' }).className).toBe('bb-ws-status-pill is-neutral');
    expect(workspaceStatusPill(doc, { label: 'Review', tone: 'warning', appearance: 'compact' }).className).toBe('bb-ws-status-pill is-warning bb-ws-status-pill--compact');
  });

  it('keeps empty-list copy and an actionable node owned by the caller', () => {
    let clicked = 0;
    const action = workspaceButton(doc, { text: 'Create', onClick: () => clicked++ });
    const empty = workspaceEmptyState(doc, { text: 'No records', action });
    expect(text(empty)).toBe('No recordsCreate');
    expect(byClass(empty, 'bb-ws-empty-state-mark')[0].attributes['aria-hidden']).toBe('true');
    expect(byClass(empty, 'bb-ws-empty-state-action')[0].children[0]).toBe(action);
    action.listeners.get('click')();
    expect(clicked).toBe(1);
  });
});

describe('workspace kit (the organization edition screen pattern)', () => {
  it('builds the page head with breadcrumb, title, lead and the source label', () => {
    const page = workspacePageHeader(doc, { crumbs: ['あなたのBrainbase', 'プロジェクトと関係者'], title: 'プロジェクトと関係者', lead: '誰がどう関わるか', source: '手元のGraph' });
    expect(text(byClass(page, 'bb-ws-breadcrumb')[0])).toBe('あなたのBrainbase/プロジェクトと関係者');
    expect(findAll(page, (node) => node.tagName === 'H1')[0].textContent).toBe('プロジェクトと関係者');
    expect(byClass(page, 'bb-ws-lead')[0].textContent).toBe('誰がどう関わるか');
    expect(byClass(page, 'bb-ws-source')[0].textContent).toBe('手元のGraph');
  });

  it('keeps a short lead and puts the complete explanation in existing help', () => {
    const lead = '事業を都市として表示します。都市を選ぶと仕事と判断を確認できます。';
    const page = workspacePageHeader(doc, { title: '世界', lead });
    expect(byClass(page, 'bb-ws-lead')[0].textContent).toBe('事業を都市として表示します。');
    expect(byClass(page, 'bb-ws-help-bubble')[0].textContent).toBe(lead);
    expect(byClass(page, 'bb-ws-help-button')[0].textContent).toBe('？');
    expect(byClass(page, 'bb-ws-help-button')[0].attributes['aria-expanded']).toBe('false');
  });

  it('keeps the complete long lead before explicit help', () => {
    const lead = '一覧を表示します。後半の説明も失いません。';
    const page = workspacePageHeader(doc, { title: '一覧', lead, help: '追加の操作説明。' });
    expect(byClass(page, 'bb-ws-help-bubble')[0].textContent).toBe(`${lead}\n\n追加の操作説明。`);
    expect(byClass(page, 'is-page-guide')).toHaveLength(1);
  });

  it('preserves an explicitly composed lead including permissions', () => {
    const lead = '世界を表示します。ここからは書き換えません。';
    const page = workspacePageHeader(doc, { title: '世界', lead, help: '都市を選択します。', preserveLead: true });
    expect(byClass(page, 'bb-ws-lead')[0].textContent).toBe(lead);
    expect(byClass(page, 'bb-ws-help-bubble')[0].textContent).toBe('都市を選択します。');
  });

  it('moves a long single sentence to help without truncating its meaning', () => {
    const lead = '説明'.repeat(40);
    const page = workspacePageHeader(doc, { title: '説明', lead });
    expect(byClass(page, 'bb-ws-lead')).toHaveLength(0);
    expect(byClass(page, 'bb-ws-help-bubble')[0].textContent).toBe(lead);
  });

  it('labels a notice and marks warnings as status', () => {
    const info = workspaceNotice(doc, { label: '出典', text: 'このMacのGraph' });
    expect(info.className).toBe('bb-ws-notice is-info');
    expect(info.attributes.role).toBeUndefined();
    expect(text(info)).toBe('出典このMacのGraph');
    expect(workspaceNotice(doc, { label: '移行', text: '必要', tone: 'warning' }).attributes.role).toBe('status');
  });

  it('shows an unknown metric as 未確認, never as zero', () => {
    const summary = workspaceMetrics(doc, [{ label: 'プロジェクト', value: 5, note: '有効' }, { label: '関係者', value: null }]);
    expect(summary.className).toContain('is-2');
    const values = findAll(summary, (node) => node.tagName === 'STRONG').map((node) => node.textContent);
    expect(values).toEqual(['5', '未確認']);
  });

  it('keeps up to six metrics in one row', () => {
    const items = (n) => Array.from({ length: n }, (_, index) => ({ label: `項目${index}`, value: index }));
    expect(workspaceMetrics(doc, items(5)).className).toContain('is-5');
    expect(workspaceMetrics(doc, items(6)).className).toContain('is-6');
    expect(workspaceMetrics(doc, items(8)).className).toContain('is-6');
  });

  it('renders ledger rows the owner selects, with the selection marked and the column template left to the caller', () => {
    const selected = [];
    const ledger = workspaceLedger(doc, {
      className: 'bb-graph-project-ledger',
      columns: ['プロジェクト', '状態'],
      rows: [
        { key: 'a', cells: [{ primary: 'Atlas導入', secondary: 'project-atlas' }, '進行中'], selected: true, onSelect: (key) => selected.push(key) },
        { key: 'b', cells: ['Beta', { text: '未記録', className: 'is-unresolved' }], onSelect: (key) => selected.push(key) },
      ],
    });
    expect(ledger.className).toBe('bb-ws-ledger bb-graph-project-ledger');
    const rows = byClass(ledger, 'bb-ws-ledger-row');
    expect(rows[0].className).toContain('bb-ws-ledger-head');
    expect(rows[1].tagName).toBe('BUTTON');
    expect(rows[1].className).toContain('is-selected');
    expect(rows[1].attributes['aria-pressed']).toBe('true');
    expect(rows[1].attributes['aria-label']).toBe('Atlas導入');
    expect(rows[2].attributes['aria-label']).toBe('Beta');
    expect(text(rows[1])).toBe('Atlas導入project-atlas進行中');
    rows[2].listeners.get('click')();
    expect(selected).toEqual(['b']);
    expect(byClass(rows[2], 'is-unresolved')[0].textContent).toBe('未記録');
  });

  it('marks two to six columns with data-cols and leaves one column and more than six to the single track or the caller', () => {
    const cols = (n) => Array.from({ length: n }, (_, index) => `列${index + 1}`);
    expect(workspaceLedger(doc, { columns: cols(1), rows: [] }).attributes['data-cols']).toBeUndefined();
    for (const n of [2, 3, 4, 5, 6]) {
      const ledger = workspaceLedger(doc, { columns: cols(n), rows: [] });
      expect(ledger.attributes['data-cols']).toBe(String(n));
      expect(ledger.attributes['data-kit-layout']).toBe('');
    }
    expect(workspaceLedger(doc, { columns: cols(7), rows: [] }).attributes['data-cols']).toBeUndefined();
    expect(workspaceLedger(doc, { rows: [] }).attributes['data-cols']).toBeUndefined();
    const owned = workspaceLedger(doc, { className: 'bb-fov-objective-ledger', columns: cols(4), rows: [] });
    expect(owned.className).toBe('bb-ws-ledger bb-fov-objective-ledger');
    expect(owned.attributes['data-cols']).toBe('4');
    expect(owned.attributes.role).toBe('table');
  });

  it('trims a blank or padded className so it adds no empty token and keeps the kit-only ledger match', () => {
    const cols = ['名前', '状態', '更新'];
    for (const blank of [' ', '  ', '\t', ' \n ']) {
      const ledger = workspaceLedger(doc, { className: blank, columns: cols, rows: [{ cells: ['a', 'b', 'c'], className: blank }] });
      expect(ledger.attributes['data-kit-layout']).toBe('');
      expect(ledger.className).toBe('bb-ws-ledger');
      expect(ledger.attributes['data-cols']).toBe('3');
      expect(ledger.children[1].className).toBe('bb-ws-ledger-row');
      expect(workspaceRailBlock(doc, { title: '概要', className: blank }).className).toBe('bb-ws-rail-block');
      expect(workspaceNotificationCard(doc, { className: blank }).className).toBe('bb-ws-notification-card is-info');
    }
    const padded = workspaceLedger(doc, { className: '  bb-fov-objective-ledger  ', columns: cols, rows: [{ cells: ['a', 'b', 'c'], className: ' is-stale ' }] });
    expect(padded.className).toBe('bb-ws-ledger bb-fov-objective-ledger');
    expect(padded.children[1].className).toBe('bb-ws-ledger-row is-stale');
    expect(workspaceLedger(doc, { className: ' a   b ', columns: cols, rows: [] }).className).toBe('bb-ws-ledger a b');
    expect(workspaceRailBlock(doc, { title: '概要', className: ' host ' }).className).toBe('bb-ws-rail-block host');
    expect(workspaceNotificationCard(doc, { className: ' host ' }).className).toBe('bb-ws-notification-card is-info host');
    expect(workspaceLedger(doc, { className: undefined, columns: cols, rows: [] }).className).toBe('bb-ws-ledger');
  });

  it('says why a ledger is empty instead of leaving a blank table', () => {
    const ledger = workspaceLedger(doc, { columns: ['名前'], rows: [], empty: 'まだ登録がありません。' });
    expect(byClass(ledger, 'bb-ws-ledger-empty')[0].textContent).toBe('まだ登録がありません。');
  });

  it('builds the right rail: head, blocks, term and value pairs, and an empty state', () => {
    const head = workspaceRailHead(doc, { kicker: 'プロジェクト', title: 'Atlas導入', sub: 'project-atlas' });
    expect(text(head)).toBe('プロジェクトAtlas導入project-atlas');
    const block = workspaceRailBlock(doc, { title: '概要', content: workspaceDefinition(doc, [['状態', '進行中'], ['目的', null]]) });
    expect(block.attributes['aria-label']).toBe('概要');
    expect(text(block)).toBe('概要状態進行中目的未記録');
    expect(text(workspaceDetailEmpty(doc, { mark: 'P', title: 'プロジェクトを選択', text: '一覧から選ぶと詳細が出ます。' }))).toContain('プロジェクトを選択');
  });

  it('makes primary buttons and wires clicks', () => {
    let clicked = 0;
    const button = workspaceButton(doc, { text: '関係者を加える', variant: 'primary', onClick: () => { clicked += 1; } });
    expect(button.className).toBe('bb-ws-button is-primary');
    expect(button.attributes.type).toBe('button');
    button.listeners.get('click')();
    expect(clicked).toBe(1);
  });

  it('opts a row button into compact dimensions without changing default button markup', () => {
    const button = workspaceButton(doc, { text: '保存', variant: 'primary', size: 'compact', disabled: true });
    expect(button.className).toBe('bb-ws-button is-primary bb-ws-button--compact');
    expect(button.attributes.disabled).toBe('');
  });

  it('offers an accent visual variant without adding success or pressed semantics', () => {
    const accent = workspaceButton(doc, { text: '提案しました', variant: 'accent', size: 'compact', disabled: true });
    expect(accent.className).toBe('bb-ws-button is-accent bb-ws-button--compact');
    expect(accent.attributes['aria-pressed']).toBeUndefined();
    expect(workspaceButton(doc, { text: 'Default' }).className).toBe('bb-ws-button');
  });

  it('renders the generic lock action icon as a decorative shared glyph', () => {
    const icon = workspaceActionIcon(doc, 'lock');
    expect(icon.attributes.class).toBe('bb-ws-action-icon');
    expect(icon.attributes['aria-hidden']).toBe('true');
    expect(findAll(icon, (node) => node.tagName === 'PATH')[0].attributes.d).toMatch(/V7a4 4 0 1 1 8 0v3/);
  });

  it('renders the copy glyph without introducing its own control semantics', () => {
    const icon = workspaceActionIcon(doc, 'copy');
    expect(icon.attributes.class).toBe('bb-ws-action-icon');
    expect(icon.attributes['aria-hidden']).toBe('true');
    expect(icon.attributes.role).toBeUndefined();
    expect(findAll(icon, (node) => node.tagName === 'PATH')[0].attributes.d).toBe('M9 9h12v12H9z M5 15H3V3h12v2');
  });
});


describe('reusable notification surfaces', () => {
  it('shares the surface with expandable errors and normalizes semantic tones', () => {
    const content = doc.createElement('button');
    const card = workspaceNotificationCard(doc, { tone: 'attention', content, tag: 'p', className: 'host-placement' });
    expect(card.tagName).toBe('P');
    expect(card.className).toContain('bb-ws-notification-card is-warning');
    expect(card.children).toContain(content);
    expect(workspaceNotificationCard(doc, { tone: 'unexpected' }).className).toContain('is-info');
    const loading = workspaceLoadingCard(doc);
    expect(loading.className).toContain('bb-ws-notification-card is-info');
    expect(loading.attributes['aria-live']).toBe('polite');
    expect(loading.attributes.role).toBe('status');
    const retry = () => {};
    const error = workspaceErrorCard(doc, { title: '読み取り失敗', message: '0件とは未確認', onRetry: retry });
    expect(error.className).toContain('bb-ws-notification-card is-danger');
    expect(text(error)).toContain('0件とは未確認');
    expect(byClass(error, 'bb-ws-button')[0].listeners.get('click')).toBe(retry);
    expect(error.children.find(child => child.tagName === 'DETAILS').open).toBe(false);
    const opened = workspaceErrorCard(doc, { title: '一覧を読めませんでした', message: '0件ではありません', open: true });
    expect(opened.children.find(child => child.tagName === 'DETAILS').open).toBe(true);
  });
});

describe('readable colors', () => {
  const rule = (file, selector) => {
    const css = readFileSync(new URL(`../../ui/${file}`, import.meta.url), 'utf8');
    const start = css.indexOf(`${selector} {`);
    expect(start, `${file}: ${selector}`).toBeGreaterThanOrEqual(0);
    return css.slice(start, css.indexOf('}', start));
  };

  it('draws the primary button on the action color so it reads stronger than a default button on white', () => {
    const primary = rule('workspace-kit.css', '.bb-ws-button.is-primary');
    expect(primary).toMatch(/background:\s*var\(--bb-color-action\)/);
    expect(primary).toMatch(/color:\s*var\(--bb-color-action-text\)/);
    expect(primary).not.toMatch(/--bb-color-rail/);
    expect(rule('workspace-kit.css', '.bb-ws-button.is-primary:hover:not(:disabled)')).toMatch(/background:\s*var\(--bb-color-action-hover\)/);
    // Screens no longer repaint the shared primary button.
    expect(readFileSync(new URL('../../ui/people-and-companies-view.css', import.meta.url), 'utf8')).not.toContain('.bb-ws-button.is-primary');
  });

  it('limits compact button, confirmation action and borderless trigger styles to explicit opt-ins', () => {
    const compactButton = rule('workspace-kit.css', '.bb-ws-button.bb-ws-button--compact');
    expect(compactButton).toMatch(/height:\s*32px/);
    expect(compactButton).toMatch(/padding:\s*0 12px/);
    expect(compactButton).toMatch(/justify-content:\s*center/);
    expect(compactButton).toMatch(/font-size:\s*12\.5px/);
    const disabledPrimary = rule('workspace-kit.css', '.bb-ws-button.bb-ws-button--compact.is-primary:disabled');
    expect(disabledPrimary).toMatch(/background:\s*var\(--bb-color-canvas\)/);
    expect(disabledPrimary).toMatch(/opacity:\s*1/);
    const compactDisabled = rule('workspace-kit.css', '.bb-ws-button.bb-ws-button--compact:disabled');
    expect(compactDisabled).toMatch(/background:\s*var\(--bb-color-canvas\)/);
    expect(compactDisabled).toMatch(/color:\s*var\(--bb-color-muted\)/);
    expect(compactDisabled).toMatch(/opacity:\s*1/);
    const accent = rule('workspace-kit.css', '.bb-ws-button.is-accent');
    expect(accent).toMatch(/background:\s*var\(--bb-color-accent-soft\)/);
    expect(accent).toMatch(/color:\s*var\(--bb-color-action\)/);
    expect(accent).toMatch(/border:\s*0/);
    expect(rule('workspace-kit.css', '.bb-ws-button.is-accent:hover:not(:disabled)')).toMatch(/background:\s*var\(--bb-color-accent-soft\)/);
    const confirmationActions = rule('workspace-kit.css', '.bb-ws-dialog--confirmation .bb-ws-actions > .bb-ws-button');
    expect(confirmationActions).toMatch(/height:\s*36px/);
    expect(confirmationActions).toMatch(/padding:\s*0 16px/);
    const borderless = rule('workspace-kit.css', '.bb-ws-combobox--compact.bb-ws-combobox--borderless .bb-ws-combobox-trigger');
    expect(borderless).toMatch(/font-weight:\s*500/);
    const selectionActionCombo = rule('workspace-kit.css', '.bb-ws-selection-bar .bb-ws-selection-bar-actions > .bb-ws-combobox .bb-ws-combobox-trigger');
    expect(selectionActionCombo).toMatch(/background:color-mix\(in srgb,var\(--bb-color-action-text\) 12%,transparent\)/);
    expect(selectionActionCombo).toMatch(/color:var\(--bb-color-action-text\)/);
    expect(rule('workspace-kit.css', '.bb-ws-selection-bar .bb-ws-selection-bar-actions > .bb-ws-combobox .bb-ws-combobox-trigger[data-empty="true"] .bb-ws-combobox-value')).toMatch(/color:inherit/);
    const compactPanel = rule('workspace-kit.css', '.bb-ws-card-row.bb-ws-card-row--compact-panel');
    expect(compactPanel).toMatch(/min-height:0/);
    expect(compactPanel).toMatch(/margin-bottom:6px/);
    expect(compactPanel).toMatch(/padding:12px 14px 12px 19px/);
    expect(compactPanel).toMatch(/background:var\(--bb-color-canvas\)/);
    expect(rule('workspace-kit.css', '.bb-ws-combobox-portal')).toMatch(/display:\s*contents/);
    expect(rule('workspace-kit.css', '.bb-ws-combobox-popup--viewport')).toMatch(/position:\s*fixed/);
    expect(rule('workspace-kit.css', '.bb-ws-combobox-portal .bb-ws-combobox-popup--viewport > .bb-ws-combobox-list')).toMatch(/overflow-y:\s*auto/);
  });

  it('keeps [hidden] shared buttons and dialog contents hidden despite shared display rules', () => {
    const css = readFileSync(new URL('../../ui/workspace-kit.css', import.meta.url), 'utf8');
    const block = css.match(/\.bb-ws-button\[hidden\],\s*\.bb-ws-dialog \[hidden\]\s*\{([^}]*)\}/u);
    expect(block).not.toBeNull();
    expect(block[1]).toMatch(/display:\s*none/);
  });

  it('limits content-aligned topbar gutters to an explicit desktop opt-in', () => {
    const css = readFileSync(new URL('../../ui/workspace-kit.css', import.meta.url), 'utf8');
    const desktop = css.match(/@media \(min-width: 761px\) \{[\s\S]*?\n\}/u)[0];
    expect(desktop).toContain('.bb-ws-topbar.bb-ws-topbar--content-aligned { padding-inline: var(--bb-space-5); }');
    expect(desktop).toContain('.bb-ws-topbar.bb-ws-topbar--content-aligned > h1 { padding-inline-start: calc(var(--bb-space-6) - var(--bb-space-5)); }');
    expect(desktop).not.toMatch(/height\s*:/);
    expect(desktop).not.toMatch(/font(?:-size)?\s*:/);
    expect(css).not.toContain('.bb-ws-topbar--content-aligned.has-tabs > h1 { position:');
  });

  it('keeps small breadcrumb and expired-due text at 4.5:1 or more by choosing darker existing tokens', () => {
    expect(rule('workspace-kit.css', '.bb-ws-breadcrumb')).toMatch(/color:\s*var\(--bb-color-muted\)/);
    expect(rule('inbox.css', '.bb-inbox-due.is-expired')).toMatch(/color:\s*var\(--bb-color-inline-error\)/);
  });
});


describe('ledger column layout', () => {
  const css = readFileSync(new URL('../../ui/workspace-kit.css', import.meta.url), 'utf8');
  const rulesFor = (pattern) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selector, body]) => ({ selector: selector.trim().replace(/^\/\*[\s\S]*?\*\/\s*/u, ''), body }))
    .filter(({ selector }) => pattern.test(selector));

  it('gives two to six equal columns at the specificity of .bb-ws-ledger-row, so screen templates still win', () => {
    const rules = rulesFor(/data-cols="\d"\]\) > \.bb-ws-ledger-row$/u).filter(({ body }) => /grid-template-columns/u.test(body));
    expect(rules.map(({ selector }) => selector)).toEqual([2, 3, 4, 5, 6].map((n) => `:where(.bb-ws-ledger[data-cols="${n}"]) > .bb-ws-ledger-row`));
    for (const [index, { body }] of rules.entries()) {
      expect(body).toContain(`grid-template-columns: repeat(${index + 2}, minmax(0, 1fr))`);
    }
    // Every data-cols selector stays inside :where(), so it adds no specificity
    // over `.bb-ws-ledger-row` (0,1,0) and loses to `.bb-<screen>-ledger .bb-ws-ledger-row` (0,2,0).
    for (const { selector } of rulesFor(/data-cols/u)) {
      expect(selector.replace(/:where\([^()]*\)/gu, '')).not.toContain('data-cols');
    }
    // The single-track default stays for one column.
    expect(rulesFor(/^\.bb-ws-ledger-row$/u)[0].body).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\);/u);
  });

  it('scrolls a kit-laid ledger sideways at 760px or less and leaves screen ledgers with their own narrow layout', () => {
    const start = css.indexOf('@media (max-width: 760px) {\n  :where(.bb-ws-ledger[data-kit-layout][data-cols])');
    expect(start).toBeGreaterThan(css.indexOf(':where(.bb-ws-ledger[data-cols="6"]) > .bb-ws-ledger-row'));
    const block = css.slice(start, css.indexOf('\n}\n', start));
    expect(block).toContain(':where(.bb-ws-ledger[data-kit-layout][data-cols]) { overflow-x: auto; }');
    for (const n of [2, 3, 4, 5, 6]) {
      expect(block).toContain(`:where(.bb-ws-ledger[data-kit-layout][data-cols="${n}"]) > .bb-ws-ledger-row { min-width: ${n * 8}rem; }`);
    }
    // Overflow and min-width are never set for a ledger that carries a screen class.
    for (const { selector, body } of rulesFor(/data-cols/u)) {
      if (/overflow|min-width/u.test(body)) expect(selector).toContain('[data-kit-layout]');
    }
  });
});

// Specificity [ids, classes/attributes/pseudo-classes, types] of one complex
// selector, enough for the selectors in ui/*.css: :where() counts zero, and
// :is()/:not()/:has() count their most specific argument.
function splitSelectorList(list) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of list) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) { parts.push(current.trim()); current = ''; } else current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}
function specificity(selector) {
  const total = [0, 0, 0];
  let rest = selector;
  for (;;) {
    const match = /:(where|is|not|has)\(/u.exec(rest);
    if (!match) break;
    let depth = 1;
    let end = match.index + match[0].length;
    while (depth > 0) { if (rest[end] === '(') depth += 1; if (rest[end] === ')') depth -= 1; end += 1; }
    if (match[1] !== 'where') {
      const best = splitSelectorList(rest.slice(match.index + match[0].length, end - 1)).map(specificity)
        .reduce((a, b) => (compareSpecificity(a, b) >= 0 ? a : b), [0, 0, 0]);
      for (let index = 0; index < 3; index += 1) total[index] += best[index];
    }
    rest = `${rest.slice(0, match.index)} ${rest.slice(end)}`;
  }
  rest = rest.replace(/\[[^\]]*\]/gu, () => { total[1] += 1; return ' '; });
  rest = rest.replace(/::[\w-]+/gu, () => { total[2] += 1; return ' '; });
  rest = rest.replace(/#[\w-]+/gu, () => { total[0] += 1; return ' '; });
  rest = rest.replace(/[.:][\w-]+(\([^()]*\))?/gu, () => { total[1] += 1; return ' '; });
  for (const token of rest.split(/[\s>+~]+/u)) if (/^[a-z][\w-]*$/iu.test(token)) total[2] += 1;
  return total;
}
function compareSpecificity(a, b) {
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}
function cssRules(source) {
  return [...source.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
    .map(([, selector, body]) => ({ selectors: splitSelectorList(selector.trim()), body }));
}

describe('existing screen ledgers against the kit column rules (non-breaking)', () => {
  const uiDir = new URL('../../ui/', import.meta.url);
  const kitRules = cssRules(readFileSync(new URL('workspace-kit.css', uiDir), 'utf8'));
  const screenFiles = readdirSync(uiDir).filter((name) => name.endsWith('.css') && name !== 'workspace-kit.css');
  const screenRules = screenFiles.flatMap((file) => cssRules(readFileSync(new URL(file, uiDir), 'utf8')).map((rule) => ({ ...rule, file })));
  const kitColumnSelectors = kitRules.flatMap(({ selectors }) => selectors).filter((selector) => selector.includes('data-cols'));
  const screenRowTemplates = screenRules.flatMap(({ selectors, body, file }) => selectors
    .filter((selector) => /\.bb-ws-ledger-row$/u.test(selector) && /grid-template-columns/u.test(body))
    .map((selector) => ({ selector, file })));

  it('checks the specificity counter on known selectors', () => {
    expect(specificity('.bb-ws-ledger-row')).toEqual([0, 1, 0]);
    expect(specificity(':where(.bb-ws-ledger[data-cols="4"]) > .bb-ws-ledger-row')).toEqual([0, 1, 0]);
    expect(specificity('.bb-go-type-ledger.is-counted .bb-ws-ledger-row')).toEqual([0, 3, 0]);
    expect(specificity('.bb-objective-workspace button.bb-ws-ledger-row')).toEqual([0, 2, 1]);
    expect(specificity('.a .b:is(.c, #d)')).toEqual([1, 2, 0]);
  });

  it('reads the real screen CSS and finds the ledgers that set their own row template', () => {
    expect(screenFiles.length).toBeGreaterThan(5);
    const files = new Set(screenRowTemplates.map(({ file }) => file));
    for (const file of ['foundation-overview.css', 'judgment-history.css', 'world-model-view.css', 'people-and-companies-view.css']) {
      expect(files.has(file)).toBe(true);
    }
    expect(screenRowTemplates.length).toBeGreaterThan(10);
  });

  it('keeps every kit data-cols rule at most as specific as .bb-ws-ledger-row', () => {
    expect(kitColumnSelectors.length).toBeGreaterThan(0);
    for (const selector of kitColumnSelectors) {
      expect(compareSpecificity(specificity(selector), [0, 1, 0]), selector).toBeLessThanOrEqual(0);
    }
  });

  it('lets each existing screen row template outrank the kit columns on specificity alone, independent of load order', () => {
    const strongest = kitColumnSelectors.map(specificity).reduce((a, b) => (compareSpecificity(a, b) >= 0 ? a : b));
    for (const { selector, file } of screenRowTemplates) {
      expect(compareSpecificity(specificity(selector), strongest), `${file}: ${selector}`).toBeGreaterThan(0);
    }
  });

  it('never lets the kit sideways scroll or min-width reach a ledger that carries a screen class', () => {
    const screenLedgerClasses = [...new Set(screenRowTemplates.flatMap(({ selector }) => [...selector.matchAll(/\.(bb-[\w-]*ledger)\b/gu)].map(([, name]) => name)))]
      .filter((name) => name !== 'bb-ws-ledger');
    expect(screenLedgerClasses.length).toBeGreaterThan(5);
    const layoutRules = kitRules.filter(({ selectors, body }) => selectors.some((selector) => selector.includes('data-cols')) && /overflow|min-width/u.test(body));
    expect(layoutRules.length).toBeGreaterThan(0);
    for (const { selectors } of layoutRules) for (const selector of selectors) expect(selector).toContain('[data-kit-layout]');
    for (const name of screenLedgerClasses) {
      for (const padded of [name, ` ${name}`, `${name} `]) {
        const ledger = workspaceLedger(doc, { className: padded, columns: ['a', 'b', 'c'], rows: [] });
        expect(ledger.className).toBe(`bb-ws-ledger ${name}`);
        expect(ledger.className).not.toBe('bb-ws-ledger');
        expect(ledger.attributes['data-kit-layout']).toBeUndefined();
      }
    }
  });

  it('adds no data-cols rule or attribute to any existing screen stylesheet', () => {
    for (const { selectors, file } of screenRules) {
      for (const selector of selectors) expect(selector, file).not.toContain('data-cols');
    }
  });
});

describe('centered loading stage', () => {
  it('renders a friendly status with three dots inside a hidden mark, a title and an optional detail', () => {
    const stage = workspaceLoadingStage(doc, { title: '目的と現状を準備しています', detail: '正本を読み込んでいます' });
    expect(stage.tagName).toBe('DIV');
    expect(stage.className).toBe('bb-ws-loading-stage');
    expect(stage.attributes.role).toBe('status');
    expect(stage.attributes['aria-live']).toBe('polite');
    expect(stage.attributes['aria-busy']).toBeUndefined();
    const mark = byClass(stage, 'bb-ws-loading-stage-mark')[0];
    expect(mark.attributes['aria-hidden']).toBe('true');
    const dots = byClass(stage, 'bb-ws-loading-stage-dot');
    expect(dots).toHaveLength(3);
    // The dots inherit hidden semantics from the mark; they carry no redundant aria-hidden.
    expect(dots.every(dot => dot.attributes['aria-hidden'] === undefined)).toBe(true);
    expect(byClass(stage, 'bb-ws-loading-stage-title')[0].textContent).toBe('目的と現状を準備しています');
    expect(byClass(stage, 'bb-ws-loading-stage-detail')[0].textContent).toBe('正本を読み込んでいます');
  });

  it('uses the default title and adds the slow detail only when no detail was given', () => {
    const plain = workspaceLoadingStage(doc);
    expect(byClass(plain, 'bb-ws-loading-stage-title')[0].textContent).toBe('準備しています');
    expect(byClass(plain, 'bb-ws-loading-stage-detail')).toHaveLength(0);
    expect(plain.className).not.toContain('is-slow');

    const slow = workspaceLoadingStage(doc, { slow: true });
    expect(slow.className).toContain('is-slow');
    expect(byClass(slow, 'bb-ws-loading-stage-detail')[0].textContent).toBe('時間がかかっています。このままお待ちください。');

    const given = workspaceLoadingStage(doc, { slow: true, detail: 'もうすぐ表示できます' });
    expect(byClass(given, 'bb-ws-loading-stage-detail')[0].textContent).toBe('もうすぐ表示できます');
  });

  it('covers the loading dots in the reduced-motion rule', () => {
    const css = readFileSync(new URL('../../ui/workspace-kit.css', import.meta.url), 'utf8');
    const blockAt = (start) => {
      const open = css.indexOf('{', start);
      let depth = 0;
      for (let index = open; index < css.length; index += 1) {
        if (css[index] === '{') depth += 1;
        else if (css[index] === '}') {
          depth -= 1;
          if (depth === 0) return css.slice(start, index + 1);
        }
      }
      return '';
    };
    const reducedMotion = [...css.matchAll(/@media\s*\(prefers-reduced-motion\s*:\s*reduce\)/g)]
      .map(match => blockAt(match.index))
      .join('\n');
    expect(reducedMotion).toMatch(/\.bb-ws-loading-stage-dot[^{}]*\{[^{}]*animation:\s*none/);
    expect(reducedMotion).toMatch(/\.bb-ws-loading-stage-dot[^{}]*\{[^{}]*opacity:\s*\.7/);
    expect(reducedMotion).toMatch(/\.bb-ws-loading-stage-dot[^{}]*\{[^{}]*transform:\s*none/);
  });
});


describe('workspaceTabList', () => {
  it('opts in idempotently while preserving navigation semantics, children and handlers', () => {
    const root = doc.createElement('nav');
    root.className = 'existing-strip';
    root.hidden = true;
    root.setAttribute('aria-label', 'Screens');
    const link = doc.createElement('a');
    link.setAttribute('href', '#details');
    link.setAttribute('aria-current', 'page');
    let calls = 0;
    const handler = () => { calls += 1; };
    link.addEventListener('click', handler);
    root.append(link);
    expect(workspaceTabList(root)).toBe(root);
    expect(workspaceTabList(root)).toBe(root);
    expect(root.className.split(/\s+/u)).toEqual(['existing-strip', 'bb-ws-tabs']);
    expect(root.hidden).toBe(true);
    expect(root.attributes).toEqual({ 'aria-label': 'Screens' });
    expect(root.children).toEqual([link]);
    expect(link.attributes).toEqual({ href: '#details', 'aria-current': 'page' });
    expect(link.listeners.get('click')).toBe(handler);
    link.listeners.get('click')();
    expect(calls).toBe(1);
  });

  it('does not opt unrelated controls in and rejects a missing root', () => {
    const viewMode = doc.createElement('div');
    viewMode.className = 'view-mode';
    const tabs = doc.createElement('div');
    workspaceTabList(tabs);
    expect(viewMode.className).toBe('view-mode');
    expect(() => workspaceTabList(null)).toThrow('tab_root_required');
  });
});


describe('shared dismissal motion', () => {
  const css = readFileSync(new URL('../../ui/workspace-kit.css', import.meta.url), 'utf8');
  const tokens = readFileSync(new URL('../../ui/brainbase-tokens.css', import.meta.url), 'utf8');
  const duration = name => Number(tokens.match(new RegExp(`--bb-duration-${name}:\\s*(\\d+)ms`))[1]);
  it('uses shared curves and durations while preserving entrance and search drawer overrides', () => {
    for (const name of ['out', 'in-out', 'drawer']) expect(tokens).toContain(`--bb-ease-${name}: cubic-bezier(`);
    expect(tokens).toContain('--bb-ease-drawer-in: ease-out;');
    expect(duration('drawer-in')).toBe(180);
    expect(duration('drawer-out')).toBeLessThan(duration('drawer-in'));
    for (const [selector, name, curve] of [
      ['.bb-ws-drawer[open]', 'drawer-in', 'drawer-in'],
      ['.bb-ws-drawer.is-closing', 'drawer-out', 'drawer'],
      ['.bb-ws-drawer.is-closing::backdrop', 'drawer-out', 'drawer'],
      ['.bb-ws-error-card.is-dismissing', 'toast-out', 'out'],
    ]) {
      const rule = css.slice(css.indexOf(`${selector} {`)).split('}')[0];
      expect(rule).toContain(`var(--bb-duration-${name}, ${duration(name)}ms)`);
      const fallback = tokens.match(new RegExp(`--bb-ease-${curve}:\\s*([^;]+);`))[1];
      expect(rule).toContain(`var(--bb-ease-${curve}, ${fallback})`);
      expect(rule).not.toContain('ease-in');
    }
    expect(css).toContain('.bb-ws-search-band-drawer[open]:not(.is-closing) { animation-name: bb-ws-drawer-opaque-in; }');
    for (const selector of ['.bb-ws-drawer.is-closing', '.bb-ws-error-card.is-dismissing']) {
      expect(css.slice(css.indexOf('@media (prefers-reduced-motion:reduce)'))).toMatch(new RegExp(selector.replaceAll('.', '\\.').replaceAll(' ', '\\s*') + '[^{}]*\\{ animation: none;'));
    }
  });
  const node = (reduce = false) => Object.assign(new EventTarget(), {
    open: true, removed: false,
    ownerDocument: { defaultView: { matchMedia: () => ({ matches: reduce }) } },
    classList: { add() {}, remove() {} },
    remove() { this.removed = true; },
  });
  for (const [close, animationName, delay, cssDuration] of [
    [workspaceCloseDrawer, 'bb-ws-drawer-out', 220, 'drawer-out'],
    [workspaceDismissNotification, 'bb-ws-notification-out', 250, 'toast-out'],
  ]) {
    it.each(['400ms', '0.4s', '100ms, 0.4s, 200ms'])(`${animationName} waits for host duration %s plus its margin`, computedDuration => {
      vi.useFakeTimers();
      try {
        const target = node(); const finish = vi.fn();
        const closingClass = close === workspaceCloseDrawer ? 'is-closing' : 'is-dismissing';
        target.classList.add = vi.fn();
        target.ownerDocument.defaultView.getComputedStyle = element => {
          expect(element).toBe(target);
          expect(target.classList.add).toHaveBeenCalledWith(closingClass);
          return { animationDuration: computedDuration };
        };
        close(target, finish);
        vi.advanceTimersByTime(400); expect(finish).not.toHaveBeenCalled();
        const margin = close === workspaceCloseDrawer ? 70 : 50;
        vi.advanceTimersByTime(margin - 1); expect(finish).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1); expect(finish).toHaveBeenCalledTimes(1);
        if (close === workspaceDismissNotification) expect(target.removed).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
      } finally { vi.useRealTimers(); }
    });
    it.each(['0s', 'invalid', ''])(`${animationName} uses the literal fallback for unresolvable duration %s`, computedDuration => {
      vi.useFakeTimers();
      try {
        const target = node(); const finish = vi.fn();
        target.ownerDocument.defaultView.getComputedStyle = () => ({ animationDuration: computedDuration });
        close(target, finish);
        vi.advanceTimersByTime(delay - 1); expect(finish).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1); expect(finish).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      } finally { vi.useRealTimers(); }
    });
    it(`${animationName} finishes once on animationend and cancels its fallback`, () => {
      vi.useFakeTimers();
      try {
        const target = node(); const finish = vi.fn();
        close(target, finish);
        target.dispatchEvent(Object.assign(new Event('animationend'), { animationName: 'unrelated' }));
        expect(finish).not.toHaveBeenCalled();
        target.dispatchEvent(Object.assign(new Event('animationend'), { animationName }));
        expect(finish).toHaveBeenCalledTimes(1);
        if (close === workspaceDismissNotification) expect(target.removed).toBe(true);
        vi.runAllTimers(); expect(finish).toHaveBeenCalledTimes(1);
      } finally { vi.useRealTimers(); }
    });
    it(`${animationName} falls back shortly after CSS and finishes immediately with reduced motion`, () => {
      vi.useFakeTimers();
      try {
        expect(delay).toBeGreaterThan(duration(cssDuration));
        const target = node(); const finish = vi.fn(); close(target, finish);
        vi.advanceTimersByTime(delay - 1); expect(finish).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1); expect(finish).toHaveBeenCalledTimes(1);
        if (close === workspaceDismissNotification) expect(target.removed).toBe(true);
        const reduced = node(true); const immediate = vi.fn(); close(reduced, immediate);
        expect(immediate).toHaveBeenCalledTimes(1);
        if (close === workspaceDismissNotification) expect(reduced.removed).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
      } finally { vi.useRealTimers(); }
    });
  }
});

 it('filter choices preserve selection, unknown counts and click ownership', () => {
   let clicked = 0;
   const option = workspaceFilterOption(doc, { label: '確認待ちがある', count: '既知1件・未確認あり', checked: true, onClick: () => clicked++ });
   expect(option.className.split(' ')).toContain('is-quiet');
   expect(option.attributes.role).toBe('radio');
   expect(text(option)).toBe('確認待ちがある 既知1件・未確認あり');
   expect(option.attributes['aria-checked']).toBe('true');
   expect(byClass(option, 'bb-ws-filter-option-check')[0].attributes['aria-hidden']).toBe('true');
   option.listeners.get('click')();
   expect(clicked).toBe(1);
   expect(text(workspaceFilterOption(doc, { label: 'すべて', count: 0 }))).toBe('すべて 0');
 });


describe('summary and identity composition', () => {
  it('keeps supplied text inert and identity activation host-owned', () => {
    const doc = { createElement: tag => new FakeElement(tag) };
    const click = vi.fn();
    const chip = workspaceIdentityChip(doc, { name: '<Sample>', detail: 'Owner', onClick: click, label: 'Open Sample' });
    const card = workspaceSummaryCard(doc, { content: chip, label: 'Summary' });
    expect(card.children[0].children[0]).toBe(chip);
    expect(chip.attributes['aria-label']).toBe('Open Sample');
    expect(chip.children[1].textContent).toBe('<Sample>');
    chip.listeners.get('click')();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('does not animate when reduced motion is requested', () => {
    const animate = vi.fn();
    const root = { animate, ownerDocument: { defaultView: { matchMedia: () => ({ matches: true }) } } };
    expect(workspaceViewMotion(root, { direction: 'back' })).toBeNull();
    expect(animate).not.toHaveBeenCalled();
    root.ownerDocument.defaultView.matchMedia = () => ({ matches: false });
    workspaceViewMotion(root, { direction: 'back' });
    expect(animate).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ transform: 'translateX(-24px)' })]), expect.objectContaining({ duration: 240 }));
  });
});

describe('workspace skeleton', () => {
  it.each([
    ['rows', 3],
    ['cards', 2],
    ['drawer', 1],
    ['table', 4],
  ])('renders %s placeholders with a single accessible loading label', (variant, barsPerItem) => {
    const skeleton = workspaceSkeleton(doc, { variant, count: 2, ariaLabel: '履歴を読み込み中' });
    expect(byClass(skeleton, `bb-ws-skeleton--${variant}`)).toEqual([skeleton]);
    expect(skeleton.attributes).toEqual({ role: 'group', 'aria-busy': 'true', 'aria-label': '履歴を読み込み中' });
    expect(skeleton.children).toHaveLength(2);
    for (const item of skeleton.children) {
      expect(item.attributes['aria-hidden']).toBe('true');
      expect(byClass(item, 'bb-ws-skeleton-bar')).toHaveLength(barsPerItem);
    }
  });

  it('animates only when motion is allowed', () => {
    const css = readFileSync(new URL('../../ui/workspace-kit.css', import.meta.url), 'utf8');
    const motionRule = /@media\s*\(prefers-reduced-motion:\s*no-preference\)\s*\{\s*\.bb-ws-skeleton-bar\s*\{\s*animation:\s*bb-ws-skeleton-pulse[^}]+\}\s*\}/;
    expect(css).toMatch(motionRule);
    expect(css.replace(motionRule, '')).not.toMatch(/animation:\s*bb-ws-skeleton-pulse/);
  });

  it.each([
    ['judgment-history', 'bb-jh-skeleton'],
    ['outcome-knowledge', 'knowledge-skeleton-'],
    ['project-workspace', 'bb-pkw-skeleton-'],
    ['objective-editor', 'objective-editor-skeleton'],
  ])('keeps legacy skeleton classes out of %s', (screen, legacyPrefix) => {
    for (const extension of ['js', 'css']) {
      const source = readFileSync(new URL(`../../ui/${screen}.${extension}`, import.meta.url), 'utf8');
      expect(source).not.toContain(legacyPrefix);
    }
  });
});

describe('shared two-stage consent UI primitives', () => {
  const fullCss = readFileSync(new URL('../../ui/workspace-kit.css', import.meta.url), 'utf8');
  const tokensCss = readFileSync(new URL('../../ui/brainbase-tokens.css', import.meta.url), 'utf8');
  const consentStart = fullCss.indexOf('/* Shared two-stage consent blocks:');
  const consentSection = consentStart >= 0 ? fullCss.slice(consentStart) : '';
  const consentBody = consentSection.replace(/\/\*[\s\S]*?\*\//gu, '');
  const definedTokens = new Set(
    [...tokensCss.matchAll(/(--bb-[a-z0-9-]+)\s*:/gu)].map((match) => match[1]),
  );
  const consentRule = (selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const match = consentBody.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'u'));
    expect(match, `missing consent rule: ${selector}`).not.toBeNull();
    return match[1];
  };

  it('defines the generic consent block, summary list, required/optional stages, badges, and action classes', () => {
    expect(consentStart).toBeGreaterThan(0);
    for (const className of [
      '.bb-ws-consent',
      '.bb-ws-consent-head',
      '.bb-ws-consent-lead',
      '.bb-ws-consent-summary',
      '.bb-ws-consent-summary-item',
      '.bb-ws-consent-summary-icon',
      '.bb-ws-consent-summary-text',
      '.bb-ws-consent-section',
      '.bb-ws-consent-section.is-required',
      '.bb-ws-consent-section.is-optional',
      '.bb-ws-consent-section-head',
      '.bb-ws-consent-section-title',
      '.bb-ws-consent-badge',
      '.bb-ws-consent-badge.is-required',
      '.bb-ws-consent-badge.is-optional',
      '.bb-ws-consent-check',
      '.bb-ws-consent-checkbox',
      '.bb-ws-consent-check-label',
      '.bb-ws-consent-link',
      '.bb-ws-consent-note',
      '.bb-ws-consent-docs',
      '.bb-ws-consent-doc-item',
      '.bb-ws-consent-doc-meta',
      '.bb-ws-consent-addendum',
      '.bb-ws-consent-actions',
      '.bb-ws-consent-secondary-action',
    ]) {
      expect(consentBody, className).toContain(className);
    }

    const container = consentRule('.bb-ws-consent');
    expect(container).toMatch(/max-width:\s*520px/);
    expect(container).toMatch(/font-family:\s*var\(--bb-font-sans\)/);
    expect(container).toMatch(/font-weight:\s*var\(--bb-font-weight-body\)/);
  });

  it('visually separates required and optional stages and badges with distinct shared tokens', () => {
    const requiredSection = consentRule('.bb-ws-consent-section.is-required');
    expect(requiredSection).toMatch(/border-left:\s*3px solid var\(--bb-color-action\)/);
    expect(requiredSection).toMatch(/background:\s*var\(--bb-color-paper\)/);

    const optionalSection = consentRule('.bb-ws-consent-section.is-optional');
    expect(optionalSection).toMatch(/background:\s*var\(--bb-color-canvas\)/);
    expect(optionalSection).toMatch(/border-color:\s*var\(--bb-color-border\)/);
    expect(optionalSection).not.toMatch(/--bb-color-action/);

    const requiredBadge = consentRule('.bb-ws-consent-badge.is-required');
    expect(requiredBadge).toMatch(/background:\s*var\(--bb-color-accent-soft\)/);
    expect(requiredBadge).toMatch(/color:\s*var\(--bb-color-action\)/);

    const optionalBadge = consentRule('.bb-ws-consent-badge.is-optional');
    expect(optionalBadge).toMatch(/background:\s*var\(--bb-color-surface\)/);
    expect(optionalBadge).toMatch(/color:\s*var\(--bb-color-muted-on-surface\)/);
    expect(optionalBadge).not.toMatch(/--bb-color-action/);

    expect(consentBody).toMatch(/\.bb-ws-consent-section\[hidden\],\s*\.bb-ws-consent-addendum\[hidden\]\s*\{\s*display:\s*none;\s*\}/u);
  });

  it('preserves accessible focus indicators, native checkbox tinting, and narrow-viewport layout', () => {
    expect(consentBody).toMatch(/accent-color:\s*var\(--bb-color-action\)/);
    expect(consentBody).toMatch(/\.bb-ws-consent-checkbox:focus-visible,\s*\.bb-ws-consent-check > input\[type="checkbox"\]:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--bb-color-focus\)/u);
    expect(consentRule('.bb-ws-consent-link:focus-visible')).toMatch(/outline:\s*2px solid var\(--bb-color-focus\)/);
    expect(consentRule('.bb-ws-consent-secondary-action:focus-visible')).toMatch(/outline:\s*2px solid var\(--bb-color-focus\)/);
    expect(consentBody).not.toMatch(/outline:\s*(?:none|0)\b/i);

    const mobileStart = consentBody.indexOf('@media (max-width: 600px)');
    expect(mobileStart).toBeGreaterThan(0);
    const mobileBlock = consentBody.slice(mobileStart);
    expect(mobileBlock).toContain('.bb-ws-consent-actions');
    expect(mobileBlock).toMatch(/flex-direction:\s*column/);
  });

  it('uses only existing brainbase-tokens variables with zero hardcoded colors, zero !important, zero unapproved fonts, and zero legal or PII copy', () => {
    // Zero hardcoded color literals or color functions.
    expect(consentBody).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(consentBody).not.toMatch(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|light-dark)\s*\(/i);
    for (const colorName of ['white', 'black', 'red', 'blue', 'green', 'gray', 'grey', 'navy', 'orange', 'yellow', 'purple']) {
      expect(consentBody, `hardcoded color keyword: ${colorName}`).not.toMatch(new RegExp(`:\\s*[^;]*\\b${colorName}\\b`, 'i'));
    }

    // Zero !important overrides.
    expect(consentBody).not.toMatch(/!\s*important/i);

    // Zero custom property overrides (read-only consumption of brainbase-tokens.css).
    expect(consentBody).not.toMatch(/(?:^|[;{\s])--(?:bb|sidebar)-[a-z0-9-]+\s*:/iu);

    // Every var(--bb-*) token exists in ui/brainbase-tokens.css with no literal fallback.
    const varRefs = [...consentBody.matchAll(/var\(([^)]+)\)/gu)];
    expect(varRefs.length).toBeGreaterThan(0);
    for (const [, inner] of varRefs) {
      expect(inner, `unexpected var() fallback: var(${inner})`).not.toContain(',');
      const tokenName = inner.trim();
      expect(definedTokens.has(tokenName), `undefined token: ${tokenName}`).toBe(true);
    }

    // Only approved font declarations (var(--bb-font-sans) or inherit).
    for (const [, prop, value] of consentBody.matchAll(/\b(font-family|font)\s*:\s*([^;]+);/giu)) {
      const normalized = value.trim();
      if (prop.toLowerCase() === 'font-family') {
        expect(normalized).toBe('var(--bb-font-sans)');
      } else {
        expect(normalized).toBe('inherit');
      }
    }

    // Pure generic CSS: no legal text, privacy copy, company names, or Japanese domain copy.
    expect(consentSection).not.toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/u);
    expect(consentSection).not.toMatch(/\b(?:unson|growin|hubspot|terms of service|privacy policy|gdpr)\b/i);
  });
});
