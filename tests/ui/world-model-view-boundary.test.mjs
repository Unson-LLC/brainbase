import { describe, expect, it, vi } from 'vitest';
import { normalizeWorldModelSection, renderWorldModelView } from '../../ui/world-model-view.js';
import { FakeDocument, control } from './world-canvas-harness.mjs';

function render(sections = {}, callbacks = {}, registration) {
  const document = new FakeDocument();
  const empty = () => ({ state: 'empty', items: [] });
  return renderWorldModelView(document.body, {
    variables: empty(), models: empty(), observations: empty(), adoptions: empty(),
    ...sections,
  }, callbacks, { document, registration });
}

describe('World Model view boundaries', () => {
  it('offers one named registration form and no ledgers when all sections are empty', () => {
    const view = render();
    expect(view.querySelector('[role="table"]')).toBeNull();
    expect(view.querySelectorAll('form')).toHaveLength(1);
    expect(view.querySelector('form').getAttribute('aria-label')).toBe('最初の変数と観測値を登録');
    for (const message of [
      '変数はまだ登録がありません。', 'モデルはまだ登録がありません。',
      '観測はまだ記録がありません。', 'モデルの採用はまだありません。',
    ]) expect(view.textContent).toContain(message);
  });

  it.each([
    ['variables', { records: [] }],
    ['observations', { observations: [], absence_confirmed: true, unreadable: { count: 1 } }],
  ])('withholds registration and announces uncertain absence for %s', (section, payload) => {
    const view = render({ [section]: normalizeWorldModelSection(section, payload) });
    expect(view.querySelector('form')).toBeNull();
    expect(view.querySelector('[role="status"]').textContent).toContain('0件とは確認できません');
    expect(view.querySelector('[role="alert"]')).toBeNull();
  });

  it('announces an unexplained failure and exposes retry as a native non-submit button', () => {
    const onRetry = vi.fn();
    const view = render({ variables: { state: 'error' } }, { onRetry });
    const alert = view.querySelector('[role="alert"]');
    expect(alert.textContent).toContain('理由不明');
    expect(view.querySelector('form')).toBeNull();
    const retry = alert.querySelector('button[type="button"]');
    expect(retry.textContent).toBe('再試行');
    retry.click();
    expect(onRetry).toHaveBeenCalledExactlyOnceWith('variables');
  });

  it.each([0, false])('preserves %s without a variable name, unit or usable dates', (value) => {
    const observations = normalizeWorldModelSection('observations', { observations: [{
      id: 'obs', subjectId: 'sample', variableRef: { id: 'count', revision: 'r1' },
      value, period: {}, occurredAt: 'invalid', recordedAt: '', sourceRef: { sourceKind: 'manual', sourceId: 'entry' },
    }] });
    const view = render({ observations });
    expect(view.querySelector('form')).toBeNull();
    const table = view.querySelector('[role="table"][aria-label="観測"]');
    const row = table.querySelector('[role="row"][data-key="obs"]');
    expect(row.tagName).toBe('DIV');
    expect(row.hasAttribute('tabindex')).toBe(false);
    const [subject, reading, period, recorded] = row.querySelectorAll('[role="cell"]');
    expect(subject.textContent).toContain('count@r1');
    expect(reading.textContent).toBe(String(value));
    expect(period.textContent).toContain('日時不明 〜 日時不明');
    expect(period.textContent).toContain('発生 日時不明');
    expect(recorded.textContent).toBe('日時不明');
  });

  it('leaves keyboard defaults intact and handles validation and registration only on submit', () => {
    const onRegister = vi.fn();
    const form = render({}, { onRegister }).querySelector('form');
    const status = form.querySelector('[aria-live="polite"]');
    const submit = form.querySelector('button[type="submit"]');
    expect(submit.disabled).toBe(false);
    const input = control(form, 'bb-wm-registration-value');
    for (const [field, value] of Object.entries({ meaning: '歩数', subject: '本人', unit: '歩', method: '手入力' })) {
      control(form, `bb-wm-registration-${field}`).value = value;
    }
    input.value = '   ';
    expect(form.dispatch('submit').defaultPrevented).toBe(true);
    expect(status.textContent).toBe('最初の観測値を入力してください。');
    expect(onRegister).not.toHaveBeenCalled();

    input.value = '0';
    for (const [target, key] of [[input, 'Tab'], [input, 'Escape'], [input, 'Enter'], [submit, ' '], [submit, 'Enter']]) {
      expect(target.dispatch('keydown', { key }).defaultPrevented).toBe(false);
      expect(target.dispatch('keyup', { key }).defaultPrevented).toBe(false);
    }
    expect(onRegister).not.toHaveBeenCalled();
    // The fake DOM does not synthesize the browser's implicit submit after Enter.
    expect(form.dispatch('submit').defaultPrevented).toBe(true);
    expect(onRegister).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ value: 0 }));
  });

  it('disables native submit while saving and keeps the progress message polite', () => {
    const form = render({}, {}, { state: 'saving', message: '保存中' }).querySelector('form');
    expect(form.querySelector('button[type="submit"]').disabled).toBe(true);
    expect(form.querySelector('[aria-live="polite"]').textContent).toBe('保存中');
  });
});
