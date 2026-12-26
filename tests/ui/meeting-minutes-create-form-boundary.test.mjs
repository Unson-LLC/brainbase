/*
 * Boundary tests of ui/meeting-minutes/create-form.js. They drive renderCreateForm and
 * renderCreateUnavailable directly over a fake DOM and a hand-built screen context, so the
 * form's own contract (title, required field, submit payload, disabled states while saving,
 * transcript summary and overwrite confirmation) is pinned independently of the full screen.
 */
import { describe, expect, it, vi } from 'vitest';
import { createMeetingCreateForm } from '../../ui/meeting-minutes/create-form.js';
import { createTableDocument } from './minutes-table-dom.mjs';

function makeElement(doc, tag, { className, textContent, type, value, disabled, attrs = {} } = {}) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (textContent !== undefined) element.textContent = String(textContent);
  if (type) element.type = type;
  if (value !== undefined && 'value' in element) element.value = value;
  if (disabled !== undefined) element.disabled = Boolean(disabled);
  for (const [name, attrValue] of Object.entries(attrs)) {
    if (attrValue === undefined || attrValue === null || attrValue === false) continue;
    element.setAttribute(name, attrValue === true ? '' : String(attrValue));
  }
  return element;
}

function labelInput(doc, label, { type = 'text', value = '', name, placeholder } = {}) {
  const wrapper = makeElement(doc, 'label', { className: 'bb-minutes-field' });
  wrapper.append(makeElement(doc, 'span', { className: 'bb-minutes-label', textContent: label }));
  const input = makeElement(doc, type === 'textarea' ? 'textarea' : 'input', {
    type: type === 'textarea' ? undefined : type, value, attrs: { name, placeholder },
  });
  wrapper.append(input);
  return { wrapper, input };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

function setup(overrides = {}) {
  const doc = createTableDocument();
  const detailPane = doc.createElement('div');
  doc.body.append(detailPane);
  const drawer = { open: vi.fn(), close: vi.fn(), setTitle: vi.fn() };
  const ctx = {
    doc,
    state: { meetings: [], meetingId: 'old', minutesId: 'm', versionId: 'v', detail: {}, detailError: null, listError: null },
    tablePage: false,
    detailDrawer: drawer,
    detailPane,
    makeElement,
    labelInput,
    filterField: (label, control) => { const row = makeElement(doc, 'div'); row.append(control); return row; },
    participantOption: value => ({ value, label: value }),
    participantText: value => value,
    canCreate: () => true,
    createReason: () => '',
    clear: node => node.replaceChildren(),
    setDrawerView: vi.fn(),
    setDetailTools: vi.fn(),
    advanceDetailGeneration: vi.fn(),
    renderList: vi.fn(),
    renderDetail: vi.fn(),
    loadDetail: vi.fn(async () => {}),
    loadMeetings: vi.fn(async () => []),
    reloadAfterCreate: vi.fn(async () => []),
    showMinutesWrite: vi.fn(),
    mutate: vi.fn(async () => ({ meeting: { meeting_id: 'meeting-new' } })),
    setStatus: vi.fn(),
    idempotencyKey: () => 'key-1',
    disposed: false,
    detailRequestGeneration: 0,
    drawerCloseGeneration: 0,
    pageUI: null,
    ...overrides,
  };
  const view = createMeetingCreateForm(ctx);
  const form = () => detailPane.querySelector('form');
  const field = name => detailPane.querySelector(`[name="${name}"]`);
  const buttonByText = label => detailPane.querySelectorAll('button').find(node => node.textContent === label);
  return { doc, ctx, view, drawer, detailPane, form, field, buttonByText };
}

describe('meeting minutes create form boundary', () => {
  it('renders the unavailable notice with the reason', () => {
    const { view, detailPane } = setup({ createReason: () => '作成する権限がありません。' });
    view.renderCreateUnavailable();
    expect(detailPane.children.map(node => node.textContent)).toEqual([
      '議事録を選ぶと、ここに本文が出ます。',
      '作成する権限がありません。',
    ]);
    expect(detailPane.children[1].className).toBe('bb-minutes-create-reason');
  });

  it('opens the drawer and shows the unavailable notice instead of a form when creation is not allowed', () => {
    const { view, drawer, ctx, form, detailPane } = setup({ canCreate: () => false, createReason: () => '理由' });
    view.renderCreateForm();
    expect(drawer.setTitle).toHaveBeenCalledWith('会議を作成');
    expect(drawer.open).toHaveBeenCalledTimes(1);
    expect(ctx.advanceDetailGeneration).toHaveBeenCalledTimes(1);
    expect(form()).toBeNull();
    expect(detailPane.textContent).toContain('理由');
  });

  it('blocks a new form while the previous create result is still pending', () => {
    const { view, form, detailPane } = setup({ createWriteScope: { pending: () => true } });
    view.renderCreateForm();
    expect(form()).toBeNull();
    expect(detailPane.children).toHaveLength(1);
    expect(detailPane.children[0].getAttribute('role')).toBe('status');
    expect(detailPane.textContent).toBe('前の作成結果を確認できるまで、新しい会議は作成できません。');
  });

  it('renders the form with its heading, required title and default labels', () => {
    const { view, form, field, buttonByText } = setup();
    view.renderCreateForm();
    expect(form().className).toBe('bb-minutes-create-form');
    expect(form().querySelector('h2').textContent).toBe('会議を作成');
    expect(field('title').required).toBe(true);
    expect(field('minutes_title').value).toBe('議事録');
    expect(field('initial_body').rows).toBe(8);
    expect(form().textContent).toContain('本文（任意）');
    expect(buttonByText('会議を保存').getAttribute('type')).toBeNull();
    expect(buttonByText('会議を保存').type).toBe('submit');
    expect(field('transcript')).toBeNull();
  });

  it('submits the payload, disables save while saving, then clears the selection and opens the created meeting', async () => {
    const save = deferred();
    const { view, ctx, form, field, buttonByText } = setup({ mutate: vi.fn(() => save.promise) });
    view.renderCreateForm();
    field('title').value = '週次定例';
    field('scheduled_at').value = '2026-12-01T10:00';
    field('participant_ids').value = 'alice, bob、alice,';
    field('initial_body').value = '本文';
    form().requestSubmit();
    expect(buttonByText('会議を保存').disabled).toBe(true);
    expect(ctx.mutate).toHaveBeenCalledWith('', {
      title: '週次定例',
      scheduled_at: new Date('2026-12-01T10:00').toISOString(),
      participant_ids: ['alice', 'bob'],
      minutes_title: '議事録',
      initial_body: '本文',
    });
    save.resolve({ meeting: { meeting_id: 'meeting-new' } });
    await flush();
    expect(ctx.setStatus).toHaveBeenCalledWith('会議を保存しました。', 'success');
    expect(ctx.state).toMatchObject({ meetingId: null, minutesId: null, versionId: null, detail: null, detailError: null });
    expect(ctx.reloadAfterCreate).toHaveBeenCalledTimes(1);
    expect(ctx.loadDetail).toHaveBeenCalledWith('meeting-new');
  });

  it('omits optional fields that were left empty', async () => {
    const { view, ctx, form, field } = setup();
    view.renderCreateForm();
    field('title').value = '会議';
    field('minutes_title').value = '  ';
    form().requestSubmit();
    await flush();
    expect(ctx.mutate).toHaveBeenCalledWith('', { title: '会議', participant_ids: [], initial_body: '' });
  });

  it('re-enables save and reports the error when the create fails', async () => {
    const { view, ctx, form, field, buttonByText } = setup({ mutate: vi.fn(async () => { throw new Error('boom'); }) });
    view.renderCreateForm();
    field('title').value = '会議';
    form().requestSubmit();
    await flush();
    expect(buttonByText('会議を保存').disabled).toBe(false);
    expect(ctx.setStatus).toHaveBeenLastCalledWith(expect.any(String), 'error');
    expect(ctx.loadDetail).not.toHaveBeenCalled();
  });

  it('falls back to the unavailable notice when creation stops being allowed before submit', async () => {
    let allowed = true;
    const { view, ctx, form, field, detailPane } = setup({ canCreate: () => allowed, createReason: () => '権限が外れました。' });
    view.renderCreateForm();
    field('title').value = '会議';
    allowed = false;
    form().requestSubmit();
    await flush();
    expect(ctx.mutate).not.toHaveBeenCalled();
    expect(ctx.renderList).toHaveBeenCalledTimes(1);
    expect(detailPane.textContent).toContain('権限が外れました。');
  });

  it('does not open the created meeting when the screen was disposed during the save', async () => {
    const save = deferred();
    const { view, ctx, form, field } = setup({ mutate: vi.fn(() => save.promise) });
    view.renderCreateForm();
    field('title').value = '会議';
    form().requestSubmit();
    ctx.disposed = true;
    save.resolve({ meeting: { meeting_id: 'meeting-new' } });
    await flush();
    expect(ctx.loadDetail).not.toHaveBeenCalled();
  });

  describe('transcript summary', () => {
    it('applies the summary to an empty body and keeps save disabled while it is generated', async () => {
      const summary = deferred();
      const summarizeTranscript = vi.fn(() => summary.promise);
      const { view, field, buttonByText, form } = setup({ summarizeTranscript });
      view.renderCreateForm();
      expect(form().textContent).toContain('文字起こしを貼る');
      field('transcript').value = '文字起こし';
      buttonByText('要約を生成').click();
      expect(summarizeTranscript).toHaveBeenCalledWith('文字起こし');
      expect(buttonByText('要約を生成').disabled).toBe(true);
      expect(buttonByText('会議を保存').disabled).toBe(true);
      summary.resolve('要約');
      await flush();
      expect(field('initial_body').value).toBe('要約');
      expect(buttonByText('要約を生成').disabled).toBe(false);
      expect(buttonByText('会議を保存').disabled).toBe(false);
      expect(form().textContent).toContain('要約を反映しました。保存前に編集できます。');
    });

    it('asks before overwriting a body that was already typed, and keeps it on cancel', async () => {
      const { view, field, buttonByText, form } = setup({ summarizeTranscript: async () => '要約' });
      view.renderCreateForm();
      field('initial_body').value = '手で書いた本文';
      field('transcript').value = '文字起こし';
      buttonByText('要約を生成').click();
      await flush();
      expect(form().textContent).toContain('入力済みの本文を生成した要約で上書きしますか？');
      buttonByText('キャンセル').click();
      expect(field('initial_body').value).toBe('手で書いた本文');
      buttonByText('要約を生成').click();
      await flush();
      buttonByText('上書きする').click();
      expect(field('initial_body').value).toBe('要約');
    });

    it('does not apply a summary when the transcript changed meanwhile', async () => {
      const summary = deferred();
      const { view, field, buttonByText, form } = setup({ summarizeTranscript: () => summary.promise });
      view.renderCreateForm();
      field('transcript').value = '最初';
      buttonByText('要約を生成').click();
      field('transcript').value = '書き換え';
      summary.resolve('要約');
      await flush();
      expect(field('initial_body').value).toBe('');
      expect(form().textContent).toContain('文字起こしが変わったため、要約を反映しませんでした。');
    });

    it('reports an empty transcript, an empty summary and a failure without touching the body', async () => {
      let next = async () => '  ';
      const { view, field, buttonByText, form } = setup({ summarizeTranscript: (value) => next(value) });
      view.renderCreateForm();
      buttonByText('要約を生成').click();
      expect(form().textContent).toContain('文字起こしを貼ってください。');
      field('transcript').value = '文字起こし';
      buttonByText('要約を生成').click();
      await flush();
      expect(form().textContent).toContain('要約が空でした。');
      next = async () => { throw new Error('down'); };
      buttonByText('要約を生成').click();
      await flush();
      expect(form().textContent).toContain('要約を生成できませんでした。');
      expect(field('initial_body').value).toBe('');
    });

    it('sends the transcript with the payload', async () => {
      const { view, ctx, form, field } = setup({ summarizeTranscript: async () => '要約' });
      view.renderCreateForm();
      field('title').value = '会議';
      field('transcript').value = '文字起こし';
      form().requestSubmit();
      await flush();
      expect(ctx.mutate).toHaveBeenCalledWith('', expect.objectContaining({ transcript: '文字起こし' }));
    });
  });
});
