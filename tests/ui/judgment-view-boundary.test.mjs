import { describe, expect, it } from 'vitest';
import { renderJudgmentView } from '../../ui/judgment-view.js';
import { FakeDocument } from './world-canvas-harness.mjs';

function render(overrides, document = new FakeDocument()) {
  return renderJudgmentView(document.body, {
    mode: 'historical',
    status: 'resolved',
    evidence: { status: 'resolved', items: [], absence_confirmed: true },
    childRuns: { status: 'resolved', items: [], absence_confirmed: true },
    ...overrides,
  }, { document });
}

const evidencePanel = '#judgment-view-evidence';
const childrenPanel = '[aria-labelledby="judgment-view-child-heading"]';

describe('judgment view empty states and announcements', () => {
  it('announces missing evidence but presents confirmed absence of child runs as plain text', () => {
    const surface = render();
    const evidence = surface.querySelector(evidencePanel);
    const children = surface.querySelector(childrenPanel);

    expect(evidence.querySelector('[role="status"]').textContent)
      .toBe('根拠の参照記録はありません（空成功ではありません）。');
    expect(children.textContent).toContain('下位判断はありません。');
    expect(children.querySelector('[role="status"]')).toBeNull();
    expect(evidence.querySelector('ul, ol')).toBeNull();
    expect(children.querySelector('ul, ol')).toBeNull();
  });

  it.each([
    ['evidence', evidencePanel, '根拠'],
    ['childRuns', childrenPanel, '下位判断'],
  ])('announces unconfirmed empty %s without claiming absence', (key, selector, title) => {
    const surface = render({ [key]: { status: 'resolved', items: [], absence_confirmed: false } });
    const panel = surface.querySelector(selector);
    expect(panel.querySelector('[role="status"]').textContent)
      .toBe(`${title}: 未確認（空であることを確認できません）`);
    expect(panel.textContent).not.toContain('ありません');
  });

  it('replaces the aggregate and section notices when permissions change', () => {
    const document = new FakeDocument();
    const denied = render({
      evidence: { status: 'permission_denied', items: null, absence_confirmed: false, reason: '閲覧不可' },
    }, document);
    expect(denied.querySelector('header [role="status"]').textContent).toBe('権限不足');
    expect(denied.querySelector('#judgment-view-evidence [role="status"]').textContent)
      .toBe('根拠: 権限不足（閲覧不可）');

    render({ evidence: { status: 'unavailable', items: null, absence_confirmed: false } }, document);
    expect(document.body.textContent).not.toContain('閲覧不可');
    expect(document.body.querySelector('header [role="status"]').textContent).toBe('取得できません');
    expect(document.body.querySelector('#judgment-view-evidence [role="status"]').textContent)
      .toBe('根拠: 取得できません');
  });
});

describe('judgment view keyboard navigation', () => {
  it('offers no tab stop for an unresolved conclusion', () => {
    const surface = render({ conclusion: { status: 'unknown' } });
    expect(surface.querySelector('a[href], button, [tabindex]')).toBeNull();
    expect(surface.querySelector('.judgment-view-conclusion [role="status"]').textContent).toBe('結論: 未確認');
  });

  it('leaves activation and traversal of the native evidence link to the browser', () => {
    const surface = render({
      conclusion: {
        status: 'resolved',
        value: { source: 'parent-run-artifact', runId: 'run-1', dag: { id: 'parent', version: '1' }, value: '採用' },
      },
    });
    const link = surface.querySelector('.judgment-view-conclusion a[href]');
    expect(link.textContent).toBe('根拠へ移動');
    expect(link.getAttribute('href')).toBe(evidencePanel);
    expect(surface.querySelectorAll(evidencePanel)).toHaveLength(1);
    expect(link.hasAttribute('tabindex')).toBe(false);

    link.focus();
    for (const event of [{ key: 'Enter' }, { key: 'Tab' }, { key: 'Tab', shiftKey: true }, { key: 'Escape' }]) {
      expect(link.dispatch('keydown', event)).toMatchObject({ defaultPrevented: false, stopped: false });
      expect(link.ownerDocument.activeElement).toBe(link);
    }
  });
});
