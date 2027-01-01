import { describe, expect, it, onTestFinished } from 'vitest';
import { createJudgmentHistoryUI } from '../../ui/judgment-history.js';
import { FakeDocument, jsonResponse } from './world-canvas-harness.mjs';

function history(overrides = {}) {
  return {
    contract_version: 'brainbase.judgment-history.v1',
    status: 'available',
    records: [],
    coverage: { complete: true, total: 0 },
    ...overrides,
  };
}

function mount(payload) {
  const document = new FakeDocument();
  const root = document.createElement('main');
  const rail = document.createElement('aside');
  document.body.append(root, rail);
  const view = createJudgmentHistoryUI({
    document, root, rail, autoLoad: false,
    now: new Date('2026-10-06T00:00:00Z'),
    fetcher: async path => jsonResponse(200, path.includes('/records/') ? { record: payload.records[0] } : payload),
  });
  onTestFinished(() => view.dispose());
  return { document, root, rail, view };
}

describe('judgment history announcements', () => {
  it('announces loading before publishing a verified zero in the polite summary', async () => {
    const { root, view } = mount(history());
    const loaded = view.load();
    const loading = root.querySelector('.bb-ws-loading-stage');
    expect(loading.getAttribute('role')).toBe('status');
    expect(loading.getAttribute('aria-live')).toBe('polite');
    expect(loading.textContent).toContain('準備しています');
    expect(loading.hasAttribute('aria-busy')).toBe(false);
    expect(root.textContent).not.toContain('0件');
    await loaded;

    const summary = root.querySelector('.bb-jh-summary');
    expect(summary.getAttribute('aria-live')).toBe('polite');
    expect(summary.hasAttribute('role')).toBe(false);
    expect(summary.textContent).toContain('総数 0件');
    expect(root.textContent).toContain('この期間の判断履歴はありません。');
    expect(root.querySelector('.bb-jh-banner')).toBeNull();
  });

  it('removes the polite refresh status once the cached history is verified', async () => {
    const { root, view } = mount(history());
    await view.load();
    const refreshed = view.load();
    const loading = root.querySelector('.bb-jh-loading');
    expect(loading.getAttribute('role')).toBe('status');
    expect(loading.getAttribute('aria-live')).toBe('polite');
    expect(loading.textContent).toContain('読み込んでいます');
    await refreshed;
    expect(root.querySelector('.bb-jh-loading')).toBeNull();
    expect(root.querySelectorAll('.bb-jh-summary')).toHaveLength(1);
  });

  it('reports an unavailable journal as an alert without publishing counts', async () => {
    const { root, view } = mount(history({ status: 'unavailable', coverage: { complete: false } }));
    await view.load();
    const alert = root.querySelector('.bb-jh-banner');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('接続できません');
    expect(alert.textContent).toContain('0件とは確認できていません');
    expect(root.querySelector('.bb-jh-summary')).toBeNull();
    expect(root.textContent).not.toContain('この期間の判断履歴はありません。');
  });

  it('treats a disconnected source as partial even when the response claims zero', async () => {
    const { root, view } = mount(history({
      coverage: {
        complete: true, total: 0,
        sources: [{ entrypoint: 'mana', status: 'unavailable', reason: 'mana_not_connected' }],
      },
    }));
    await view.load();
    const banner = root.querySelector('.bb-jh-banner');
    expect(banner.getAttribute('role')).toBe('status');
    expect(banner.textContent).toContain('未接続');
    const summary = root.querySelector('.bb-jh-summary');
    expect(summary.getAttribute('aria-live')).toBe('polite');
    expect(summary.textContent).toContain('取得済み 0件');
    expect(summary.textContent).toContain('総数 未確認');
    expect(root.textContent).not.toContain('総数 0件');
    expect(root.textContent).toContain('0件とは確認できません');
  });
});

describe('judgment history keyboard focus', () => {
  it('handles Escape in the open filter before closing detail and restoring the current row', async () => {
    const record = {
      record_id: 'decision-1', entrypoint: 'codex', recorded_at: '2026-10-05T09:00:00Z',
      judgment: { status: 'selected', summary: '確認して進める' },
    };
    const { document, root, rail, view } = mount(history({
      records: [record], coverage: { complete: true, total: 1 },
    }));
    await view.load();
    const row = root.querySelector('button[role="row"]');
    row.click();
    const trigger = root.querySelector('[data-filter="project"]');
    trigger.click();
    expect(document.activeElement.getAttribute('role')).toBe('listbox');
    document.activeElement.dispatch('keydown', { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    expect(rail.textContent).toContain(record.judgment.summary);

    trigger.dispatch('keydown', { key: 'Escape' });
    expect(rail.textContent).toContain('履歴を選択');
    const restored = root.querySelector('button[role="row"]');
    expect(restored.getAttribute('data-key')).toBe(row.getAttribute('data-key'));
    expect(document.activeElement).toBe(restored);
  });

  it.each([false, true])('closes the filter without intercepting Tab (shiftKey=%s)', async shiftKey => {
    const { document, root, view } = mount(history());
    await view.load();
    const trigger = root.querySelector('[data-filter="project"]');
    trigger.focus();
    trigger.click();
    const list = document.activeElement;
    expect(list.getAttribute('role')).toBe('listbox');
    const event = list.dispatch('keydown', { key: 'Tab', shiftKey });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    // The DOM harness does not perform the browser's default Tab navigation.
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(trigger);
  });
});
