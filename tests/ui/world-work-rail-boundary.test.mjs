import { describe, expect, it, vi } from 'vitest';

vi.mock('../../workspace-kit.js', () => import('../../ui/workspace-kit.js'));
import { projectWorldWork } from '../../src/world-extension.js';
import { workCityBlocks } from '../../ui/world/world-work-rail.js';
import { FakeDocument, findAll, visibleText } from './graph-ui-harness.mjs';

const business = { id: 'sample', code: 'sample', name: 'Sample' };
const statuses = ['completed', 'pending', 'cancelled', 'in_progress', 'waiting'];

function render(state, records, callbacks = {}) {
  const doc = new FakeDocument();
  const items = records.map((status) => ({
    id: status, title: status, status, project_codes: [business.code], source_refs: [],
  }));
  const work = projectWorldWork({ business, tasks: { state, items } }, { now: new Date('2026-10-06T03:00:00Z') });
  const rail = doc.createElement('aside');
  rail.append(...workCityBlocks(doc, { business, work, ...callbacks }));
  return rail;
}

const buttons = (root) => findAll(root, (node) => node.tagName === 'BUTTON');

describe('world work rail boundaries', () => {
  it.each([
    ['complete', '実際の0件', '読めた範囲では0件'],
    ['partial', '読めていない分は0件とは限りません', '実際の0件'],
    ['failed', '0件とは確認できません', '実際の0件'],
  ])('offers no status or gap choices for an empty %s read', (state, expected, misleading) => {
    const rail = render(state, [], { onSelectStatus: vi.fn(), onSelectGap: vi.fn() });
    expect(visibleText(rail)).toContain(expected);
    expect(visibleText(rail)).not.toContain(misleading);
    expect(buttons(rail).map(visibleText)).toEqual([]);
  });

  it('keeps open states before gaps in native tab order and skips closed states', () => {
    const rail = render('complete', statuses, { onSelectStatus: vi.fn(), onSelectGap: vi.fn() });
    const controls = buttons(rail);
    expect(controls.slice(0, 5).map(visibleText)).toEqual(['待ち 1件', '進行中 1件', '未着手 1件', '完了 1件', '取消 1件']);
    expect(controls.slice(5).map(visibleText)).toContain('出典リンクなし 3件');
    expect(controls.filter((button) => button.getAttribute('disabled') !== null).map(visibleText))
      .toEqual(['完了 1件', '取消 1件']);
    for (const button of controls) {
      expect(button.getAttribute('type')).toBe('button');
      expect(button.getAttribute('tabindex')).toBeNull();
      expect(button.getAttribute('aria-hidden')).toBeNull();
    }
    const states = rail.children.find((block) => block.getAttribute('aria-label') === '仕事（記録上の状態）未完了 3件');
    const swatches = findAll(states, (node) => node.className.includes('bb-world-swatch'));
    expect(swatches.map((node) => node.getAttribute('aria-hidden'))).toEqual(Array(5).fill('true'));
  });

  it('disables all choices without selection callbacks and omits zero-count states', () => {
    const controls = buttons(render('complete', ['pending']));
    expect(controls.map(visibleText)).toEqual(['未着手 1件', '担当の記録なし 1件', '出典リンクなし 1件']);
    for (const button of controls) expect(button.getAttribute('disabled')).not.toBeNull();
  });

  it.each(['Enter', ' '])('allows native activation with %j and selects the status once', (key) => {
    const onSelectStatus = vi.fn();
    const [button] = buttons(render('complete', ['pending'], { onSelectStatus }));
    const preventDefault = vi.fn();
    // FakeDocument does not synthesize the browser click (Enter on keydown, Space on keyup).
    button.dispatch('keydown', { key, preventDefault });
    if (key === ' ') button.dispatch('keyup', { key, preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(onSelectStatus).not.toHaveBeenCalled();
    button.dispatch('click', { detail: 0 });
    if (key === 'Enter') button.dispatch('keyup', { key, preventDefault });
    expect(onSelectStatus.mock.calls).toEqual([['pending']]);
  });
});
