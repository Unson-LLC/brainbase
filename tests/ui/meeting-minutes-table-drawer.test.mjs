import { describe, expect, it } from 'vitest';
import { createMeetingMinutesUI } from '../../ui/meeting-minutes.js';
import { createTableDocument } from './minutes-table-dom.mjs';

// PR #1337 review: a canceled host write must clear the drawer, and closing the drawer while a direct create is
// in flight must keep it closed. Both match the behavior before the drawer redesign (98cd767).
const meeting = { meeting_id: 'new-1', title: '会議', participant_ids: [] };
const detail = {
  meeting,
  minutes: [{ minutes_id: 'm', current_version_id: 'v', revision: 1 }],
  versions: [{ version_id: 'v', minutes_id: 'm', body: '保存前の本文' }],
};
const response = body => ({ ok: true, status: 200, json: async () => body });
const flush = async () => { for (let index = 0; index < 4; index += 1) await new Promise(resolve => setTimeout(resolve, 0)); };

function mount(options) {
  const doc = createTableDocument();
  const root = doc.createElement('div');
  doc.body.append(root);
  const ui = createMeetingMinutesUI({ root, document: doc, pagePresentation: 'table', ...options });
  const dialog = () => doc.querySelector('dialog');
  const view = () => ({
    selected: ui.state.meetingId,
    form: Boolean(doc.querySelector('dialog form')),
    pending: doc.querySelectorAll('dialog button').some(button => button.disabled && button.getAttribute('form') === 'bb-minutes-create-body'),
    text: doc.querySelector('dialog .bb-minutes-detail-pane').textContent,
  });
  return { doc, ui, dialog, view };
}

function startCreate(doc) {
  doc.querySelectorAll('button').find(button => button.textContent === '会議を作成').click();
  const input = doc.querySelector('input[name=title]');
  input.value = '会議';
  input.dispatchEvent({ type: 'input', bubbles: true });
  doc.querySelector('dialog form').requestSubmit();
}

const projectOptions = () => [{ value: 'p1', label: 'プロジェクト1' }];

const canceledHost = {
  fetcher: async path => response(path.includes('?') ? { absence_confirmed: true, meetings: [] } : detail),
  runMinutesWrite: async () => ({ outcome: 'canceled' }),
  createWriteScope: { pending: () => null, begin: () => true, finish: () => {} },
};

describe('meeting minutes table drawer', () => {
  it('restores both drawer actions after a failed create with transcript controls', async () => {
    const { doc, ui } = mount({
      fetcher: async path => {
        if (path.includes('?')) return response({ absence_confirmed: true, meetings: [] });
        throw new Error('作成失敗');
      },
      summarizeTranscript: async () => '要約',
      createBodyLabel: '会議本文',
    });
    await flush();
    startCreate(doc);
    const actions = doc.querySelectorAll('dialog button');
    const save = actions.find(button => button.getAttribute('form') === 'bb-minutes-create-body');
    const generate = actions.find(button => button.textContent === '要約を生成');
    expect(doc.querySelector('dialog form').textContent).toContain('会議本文');
    expect(save.textContent).toBe('作成しています…');
    expect(generate.disabled).toBe(true);
    await flush();
    expect(save.textContent).toBe('会議を作成');
    expect(save.disabled).toBe(false);
    expect(generate.disabled).toBe(false);
    ui.destroy();
  });

  it('clears the create form when the host cancels the write', async () => {
    const { doc, ui, view } = mount(canceledHost);
    await flush();
    startCreate(doc);
    await flush();
    const after = view();
    expect(after).toMatchObject({ selected: null, form: false, pending: false });
    expect(after.text).not.toContain('保存しています。');
    expect(after.text).toContain('議事録の表示範囲を確認できませんでした。');
    ui.destroy();
  });

  it('clears the canceled edit body when the host cancels the write', async () => {
    const { doc, ui, view } = mount(canceledHost);
    await flush();
    await ui.openMeeting(meeting.meeting_id);
    doc.querySelector('[aria-label=本文を編集する]').click();
    const field = doc.querySelector('dialog textarea');
    field.value = '取り消された編集本文';
    field.dispatchEvent({ type: 'input', bubbles: true });
    doc.querySelector('dialog form').requestSubmit();
    await flush();
    const after = view();
    expect(after).toMatchObject({ selected: null, form: false, pending: false });
    expect(after.text).not.toContain('保存しています。');
    expect(after.text).not.toContain('取り消された編集本文');
    ui.destroy();
  });

  it('keeps the drawer closed when it was closed before a direct create answered', async () => {
    let release;
    const write = new Promise(resolve => { release = resolve; });
    const calls = [];
    const { doc, ui, dialog, view } = mount({
      fetcher: async path => response(path.includes('?') ? { absence_confirmed: true, meetings: [] } : detail),
      createProjectOptions: projectOptions,
      createProjectValue: () => 'p1',
      createMeeting: (payload, projectCode) => { calls.push(projectCode); return write; },
    });
    await flush();
    startCreate(doc);
    await flush();
    // The pending direct create must have been called before the drawer closes.
    expect(calls).toEqual(['p1']);
    doc.querySelector('dialog button[aria-label="閉じる"]').click();
    await flush();
    release({ meeting });
    await flush();
    expect(view().selected).toBeNull();
    expect(dialog().open).toBe(false);
    ui.destroy();
  });

  it('opens the created meeting without flashing the empty drawer text while the list reloads', async () => {
    let listCalls = 0;
    let releaseList;
    const { doc, ui, dialog, view } = mount({
      fetcher: async path => {
        if (!path.includes('?')) return response(detail);
        listCalls += 1;
        if (listCalls > 1) await new Promise(resolve => { releaseList = resolve; });
        return response({ absence_confirmed: true, meetings: [{ meeting }] });
      },
      createMeeting: async () => ({ meeting }),
    });
    await flush();
    startCreate(doc);
    await flush();
    expect(view().text).not.toContain('議事録を選ぶと');
    releaseList();
    await flush();
    expect(view().text).not.toContain('議事録を選ぶと');
    expect(view().selected).toBe('new-1');
    expect(dialog().open).toBe(true);
    ui.destroy();
  });

  // PR #1337 review P1: a previously selected meeting that is absent from the reloaded first page must not
  // swallow the detail navigation of a directly created meeting.
  for (const [name, closeFirst] of [['closed the drawer of', true], ['left open', false]]) {
    it(`opens the created meeting when the previously selected meeting (${name}) is no longer listed`, async () => {
      const older = { meeting_id: 'old-1', title: '以前の会議', participant_ids: [] };
      let listCalls = 0;
      const { doc, ui, dialog, view } = mount({
        fetcher: async path => {
          if (path.includes('old-1')) return response({ ...detail, meeting: older });
          if (!path.includes('?')) return response(detail);
          listCalls += 1;
          return response({ absence_confirmed: true, meetings: listCalls === 1 ? [{ meeting: older }] : [{ meeting: { ...meeting, meeting_id: 'other-1' } }] });
        },
        createProjectOptions: projectOptions,
        createProjectValue: () => 'p1',
        createMeeting: async () => ({ meeting }),
      });
      await flush();
      await ui.openMeeting('old-1');
      await flush();
      expect(view().selected).toBe('old-1');
      if (closeFirst) { doc.querySelector('dialog button[aria-label="閉じる"]').click(); await flush(); }
      startCreate(doc);
      await flush();
      expect(view().selected).toBe('new-1');
      expect(dialog().open).toBe(true);
      expect(view().pending).toBe(false);
      expect(view().text).not.toContain('作成しています');
      ui.destroy();
    });
  }

  // PR #1337 review P1 (third round): a list refresh during a direct create that drops the previously opened
  // meeting advances the detail generation while the drawer stays open. It must not be taken for a close.
  it('opens the created meeting when a competing refresh dropped the previous meeting while the create was pending', async () => {
    const older = { meeting_id: 'old-1', title: '以前の会議', participant_ids: [] };
    let releaseCreate;
    let listCalls = 0;
    const createCalls = [];
    const { doc, ui, dialog, view } = mount({
      fetcher: async path => {
        if (path.includes('old-1')) return response({ ...detail, meeting: older });
        if (!path.includes('?')) return response(detail);
        listCalls += 1;
        return response({ absence_confirmed: true, meetings: listCalls === 1 ? [{ meeting: older }] : listCalls === 2 ? [] : [{ meeting }] });
      },
      createProjectOptions: projectOptions,
      createProjectValue: () => 'p1',
      createMeeting: () => { createCalls.push('called'); return new Promise(resolve => { releaseCreate = resolve; }); },
    });
    await flush();
    await ui.openMeeting('old-1');
    await flush();
    startCreate(doc);
    await flush();
    expect(createCalls).toEqual(['called']);
    await ui.refresh({ quiet: true });
    await flush();
    expect(dialog().open).toBe(true);
    releaseCreate({ meeting });
    await flush();
    expect(view().selected).toBe('new-1');
    expect(dialog().open).toBe(true);
    expect(view().text).not.toContain('議事録を選ぶと');
    ui.destroy();
  });

  // PR #1337 review P2: without a clipboard the copy button must report the failure, not success.
  it('reports a failed copy when the clipboard is unavailable', async () => {
    const withIds = { ...detail, meeting: { ...meeting, project_codes: ['p1'] } };
    const { doc, ui } = mount({ fetcher: async path => response(path.includes('?') ? { absence_confirmed: true, meetings: [{ meeting: withIds.meeting }] } : withIds) });
    await flush();
    await ui.openMeeting(meeting.meeting_id);
    await flush();
    const more = doc.querySelectorAll('button').find(button => button.getAttribute('aria-label') === '管理番号を見る');
    expect(more).toBeTruthy();
    more.click();
    const copy = doc.querySelectorAll('button').find(button => button.textContent === 'まとめてコピー');
    copy.click();
    await flush();
    expect(copy.textContent).toBe('コピーできませんでした');
    ui.destroy();
  });

  // Item 4703 #1 & #2: confirm shows in-progress state, locks sibling controls, prevents double submit,
  // and translates raw HTTP 409 / string error codes into user-facing Japanese.
  it('shows confirming progress, blocks sibling actions during confirm, and translates HTTP 409 into Japanese', async () => {
    let releaseConfirm;
    const posts = [];
    const ownerDetail = {
      meeting: { ...meeting, project_codes: ['p1'] },
      minutes: [{ minutes_id: 'm', current_version_id: 'v', revision: 1, created_actor_id: 'per_owner' }],
      versions: [{ version_id: 'v', minutes_id: 'm', body: '本文', created_at: '2026-10-06T00:00:00.000Z', created_actor_id: 'per_owner' }],
    };
    const { doc, ui } = mount({
      currentPrincipalId: 'per_owner',
      canEditMinutes: true,
      fetcher: async (path, init = {}) => {
        if (path.includes('?')) return response({ absence_confirmed: true, meetings: [ownerDetail] });
        if (init.method === 'POST') {
          posts.push(path);
          return new Promise(resolve => { releaseConfirm = resolve; });
        }
        return response(ownerDetail);
      },
    });
    await flush();
    await ui.openMeeting(meeting.meeting_id);
    await flush();
    const confirm = doc.querySelectorAll('dialog button').find(b => b.textContent === 'この版を確認済みにする');
    const withdraw = doc.querySelectorAll('dialog button').find(b => b.textContent === '取り下げる');
    const edit = doc.querySelector('[aria-label=本文を編集する]');
    expect(confirm).toBeTruthy();
    expect(withdraw).toBeTruthy();
    expect(edit).toBeTruthy();

    confirm.click();
    confirm.click();
    withdraw.click();
    edit.click();
    expect(posts).toHaveLength(1);
    expect(confirm.textContent).toBe('確認しています…');
    expect(confirm.disabled).toBe(true);
    expect(confirm.getAttribute('aria-busy')).toBe('true');
    expect(withdraw.disabled).toBe(true);
    expect(edit.disabled).toBe(true);
    expect(doc.querySelector('.bb-minutes-withdraw-confirm')).toBeFalsy();

    releaseConfirm({ ok: false, status: 409, json: async () => ({ error: 'meeting_minutes_conflict' }) });
    await flush();
    expect(confirm.textContent).toBe('この版を確認済みにする');
    expect(confirm.disabled).toBe(false);
    expect(confirm.getAttribute('aria-busy')).toBeNull();
    expect(withdraw.disabled).toBe(false);
    expect(edit.disabled).toBe(false);
    const errorBanner = doc.querySelector('.mp-save-error');
    expect(errorBanner?.textContent).toContain('別の操作で議事録が更新されたため');
    expect(errorBanner?.textContent).not.toContain('HTTP 409');
    expect(errorBanner?.textContent).not.toContain('meeting_minutes_conflict');
    ui.destroy();
  });

  // Item 4703 #4: version creator and confirmation row resolve display names from explicit names,
  // detail.actor_names, async loadParticipantNames, and fall back to 不明な人 for unresolved person IDs.
  it('resolves creator and confirmer display names and falls back to 不明な人 for unresolved person IDs', async () => {
    let resolveDirectory;
    const directoryPromise = new Promise(resolve => { resolveDirectory = resolve; });
    const confirmedDetail = {
      meeting: { ...meeting, project_codes: ['p1'] },
      actor_names: { per_confirmer: '佐藤 花子' },
      minutes: [{ minutes_id: 'm', current_version_id: 'v1', revision: 2, created_actor_id: 'per_creator' }],
      versions: [{
        version_id: 'v1',
        minutes_id: 'm',
        body: '本文',
        created_at: '2026-10-06T00:00:00.000Z',
        created_actor_id: 'per_creator',
        confirmation: { version_id: 'v1', actor_id: 'per_confirmer', confirmed_at: '2026-10-06T01:00:00.000Z' },
      }],
    };
    const { doc, ui } = mount({
      loadParticipantNames: () => directoryPromise,
      fetcher: async path => response(path.includes('?') ? { absence_confirmed: true, meetings: [confirmedDetail] } : confirmedDetail),
    });
    await flush();
    await ui.openMeeting(meeting.meeting_id);
    await flush();
    const textBefore = doc.querySelector('dialog .bb-minutes-detail-pane').textContent;
    expect(textBefore).toContain('佐藤 花子が確認');
    expect(textBefore).toContain('作成 不明な人');
    expect(textBefore).not.toContain('per_creator');
    expect(textBefore).not.toContain('per_confirmer');

    resolveDirectory(new Map([['per_creator', '鈴木 一郎']]));
    await flush();
    const textAfter = doc.querySelector('dialog .bb-minutes-detail-pane').textContent;
    expect(textAfter).toContain('作成 鈴木 一郎');
    expect(textAfter).toContain('佐藤 花子が確認');
    expect(textAfter).not.toContain('per_creator');
    ui.destroy();
  });

  // Item 4703 #2, #3 & #5: withdrawing the only document in table drawer shows progress, closes the drawer
  // back to the list without showing 会議詳細を読み込んでいます。, removes the meeting from the list,
  // and does not issue a redundant detail GET.
  it('closes the drawer back to the list immediately after withdrawing the only document without stalling', async () => {
    let releaseWithdraw;
    let withdrawn = false;
    const calls = [];
    const ownerDetail = {
      meeting: { ...meeting, project_codes: ['p1'] },
      minutes: [{ minutes_id: 'm', current_version_id: 'v', revision: 1, created_actor_id: 'per_owner' }],
      versions: [{ version_id: 'v', minutes_id: 'm', body: '本文', created_at: '2026-10-06T00:00:00.000Z', created_actor_id: 'per_owner' }],
    };
    const { doc, ui, dialog, view } = mount({
      currentPrincipalId: 'per_owner',
      canEditMinutes: true,
      fetcher: async (path, init = {}) => {
        calls.push({ path, method: init.method ?? 'GET' });
        if (path.includes('?')) {
          return response({ absence_confirmed: true, meetings: withdrawn ? [] : [ownerDetail] });
        }
        if (init.method === 'POST') {
          return new Promise(resolve => { releaseWithdraw = resolve; });
        }
        return response(ownerDetail);
      },
    });
    await flush();
    await ui.openMeeting(meeting.meeting_id);
    await flush();
    const detailGetsBefore = calls.filter(c => c.method === 'GET' && !c.path.includes('?')).length;

    doc.querySelectorAll('dialog button').find(b => b.textContent === '取り下げる').click();
    const panel = doc.querySelector('.bb-minutes-withdraw-confirm');
    const panelConfirm = panel.querySelectorAll('button').find(b => b.textContent === '取り下げる');
    const panelCancel = panel.querySelectorAll('button').find(b => b.textContent === 'やめる');
    panelConfirm.click();
    expect(panelConfirm.textContent).toBe('取り下げています…');
    expect(panelConfirm.disabled).toBe(true);
    expect(panelConfirm.getAttribute('aria-busy')).toBe('true');
    expect(panelCancel.disabled).toBe(true);

    withdrawn = true;
    releaseWithdraw(response({
      ...ownerDetail,
      minutes: [{ ...ownerDetail.minutes[0], revision: 2, withdrawal: { actor_id: 'per_owner', withdrawn_at: '2026-10-16T01:00:00.000Z' } }],
    }));
    await flush();
    expect(dialog().open).toBe(false);
    expect(ui.state.meetings).toHaveLength(0);
    expect(view().text).not.toContain('会議詳細を読み込んでいます。');
    expect(doc.querySelector('.bb-minutes-status')?.textContent).toContain('議事録を取り下げました。');
    const detailGetsAfter = calls.filter(c => c.method === 'GET' && !c.path.includes('?')).length;
    expect(detailGetsAfter).toBe(detailGetsBefore);
    ui.destroy();
  });

  // Item 4703 #1, #4, #5: multi-doc withdraw renders readback directly without extra GET or loading stall,
  // explicit *_name fields override dictionaries, UUIDs fall back to 不明な人, and empty 409 / 403 translate.
  it('renders multi-document withdraw readback directly, prioritizes explicit actor names, and translates withdraw errors', async () => {
    const calls = [];
    let withdrawShouldFail = 403;
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    const multiDetail = {
      meeting: { ...meeting, project_codes: ['p1'] },
      actor_names: { per_creator: '辞書の名前' },
      minutes: [
        { minutes_id: 'm1', title: '議事録1', current_version_id: 'v1', revision: 1, created_actor_id: 'per_owner' },
        { minutes_id: 'm2', title: '議事録2', current_version_id: 'v2', revision: 1, created_actor_id: 'per_owner' },
      ],
      versions: [
        {
          version_id: 'v1', minutes_id: 'm1', body: '本文1', created_at: '2026-10-06T00:00:00.000Z',
          created_actor_id: 'per_creator', created_actor_name: '明示 作成者',
          confirmation: { version_id: 'v1', actor_id: uuid, confirmed_at: '2026-10-06T01:00:00.000Z' },
        },
        {
          version_id: 'v2', minutes_id: 'm2', body: '本文2', created_at: '2026-10-06T00:00:00.000Z',
          created_actor_id: 'per_owner',
        },
      ],
    };
    const { doc, ui, dialog } = mount({
      currentPrincipalId: 'per_owner',
      canEditMinutes: true,
      fetcher: async (path, init = {}) => {
        calls.push({ path, method: init.method ?? 'GET' });
        if (path.includes('?')) return response({ absence_confirmed: true, meetings: [multiDetail] });
        if (init.method === 'POST') {
          if (withdrawShouldFail === 403) {
            return { ok: false, status: 403, json: async () => ({ error: 'meeting_minutes_scope_denied' }) };
          }
          if (withdrawShouldFail === 409) {
            return { ok: false, status: 409, json: async () => null };
          }
          return response({
            ...multiDetail,
            minutes: [
              { ...multiDetail.minutes[0], revision: 2, withdrawal: { actor_id: 'per_owner', actor_name: '明示 取り下げ者', withdrawn_at: '2026-10-16T01:00:00.000Z' } },
              multiDetail.minutes[1],
            ],
          });
        }
        return response(multiDetail);
      },
    });
    await flush();
    await ui.openMeeting(meeting.meeting_id);
    await flush();
    const initialText = doc.querySelector('dialog .bb-minutes-detail-pane').textContent;
    expect(initialText).toContain('作成 明示 作成者');
    expect(initialText).not.toContain('辞書の名前');
    expect(initialText).toContain('不明な人が確認');
    expect(initialText).not.toContain(uuid);

    doc.querySelectorAll('dialog button').find(b => b.textContent === '取り下げる').click();
    const clickPanelWithdraw = () => doc.querySelector('.bb-minutes-withdraw-confirm').querySelectorAll('button').find(b => b.textContent === '取り下げる').click();
    clickPanelWithdraw();
    await flush();
    expect(doc.querySelector('.mp-save-error')?.textContent).toContain('取り下げられるのは、この議事録を作った人だけです');
    expect(doc.querySelector('.mp-save-error')?.textContent).not.toContain('meeting_minutes_scope_denied');

    withdrawShouldFail = 409;
    clickPanelWithdraw();
    await flush();
    expect(doc.querySelector('.mp-save-error')?.textContent).toContain('別の操作で議事録が更新されたため');
    expect(doc.querySelector('.mp-save-error')?.textContent).not.toContain('HTTP 409');

    withdrawShouldFail = 0;
    const detailGetsBefore = calls.filter(c => c.method === 'GET' && !c.path.includes('?')).length;
    clickPanelWithdraw();
    await flush();
    expect(dialog().open).toBe(true);
    expect(doc.querySelector('dialog .bb-minutes-detail-pane').textContent).toContain('取り下げ済み（明示 取り下げ者・10/16 10:00）');
    expect(doc.querySelector('dialog .bb-minutes-detail-pane').textContent).not.toContain('会議詳細を読み込んでいます。');
    expect(calls.filter(c => c.method === 'GET' && !c.path.includes('?')).length).toBe(detailGetsBefore);
    ui.destroy();
  });
});

describe('議事録詳細の文字起こし', () => {
  async function openDetail(metadata, options = {}) {
    const record = { ...detail.minutes[0], metadata };
    const screen = mount({
      ...canceledHost,
      fetcher: async path => response(path.includes('?')
        ? { absence_confirmed: true, meetings: [] }
        : { ...detail, minutes: [record] }),
      ...options,
    });
    await flush();
    await screen.ui.openMeeting(meeting.meeting_id);
    return screen;
  }

  const transcript = '  <em>発言</em> & **強調**\n' + '次の発言\n'.repeat(2000) + '終わり  ';
  const metadata = { __brainbase_mcp_meeting_minutes_draft_v1: { transcript } };

  it('最初は閉じ、開くと改行と前後の空白を含む全文をテキストとして表示する', async () => {
    const { doc, ui } = await openDetail(metadata);
    const disclosure = doc.querySelector('dialog details.bb-ws-disclosure');
    expect(disclosure.querySelector('summary').textContent).toBe('文字起こし');
    expect(disclosure.open).toBe(false);
    expect(disclosure.textContent).not.toContain('発言');
    disclosure.open = true;
    disclosure.dispatchEvent({ type: 'toggle' });
    const content = disclosure.querySelector('.bb-minutes-body');
    expect(content.textContent).toBe(transcript);
    expect(content.children).toHaveLength(0);
    expect(doc.querySelector('dialog .bb-minutes-version-content').textContent).toBe('保存前の本文');
    ui.destroy();
  });

  it.each([undefined, '', ' \n ', null, 42])('文字起こしが %j のときは見出しも出さない', async value => {
    const { ui, view } = await openDetail(value === undefined ? undefined
      : { __brainbase_mcp_meeting_minutes_draft_v1: { transcript: value } });
    expect(view().text).not.toContain('文字起こし');
    ui.destroy();
  });

  it('編集欄にも保存する版の本文にも文字起こしを入れない', async () => {
    let saved;
    const { doc, ui } = await openDetail(metadata, {
      runMinutesWrite: async intent => { saved = intent; return { outcome: 'canceled' }; },
    });
    doc.querySelector('[aria-label=本文を編集する]').click();
    const field = doc.querySelector('dialog textarea');
    expect(field.value).toBe('保存前の本文');
    field.value = '更新後の要約';
    field.dispatchEvent({ type: 'input', bubbles: true });
    doc.querySelector('dialog form').requestSubmit();
    await flush();
    expect(saved.kind).toBe('saveVersion');
    expect(saved.body).toEqual({ body: '更新後の要約', expected_revision: 1 });
    ui.destroy();
  });
});

describe('meeting minutes table view fallback and URL sync wiring', () => {
  const tabOf = (doc, label) => doc.querySelectorAll('button[role=tab]').find(button => button.textContent.startsWith(label));
  const otherOnlyList = {
    absence_confirmed: true,
    meetings: [{
      meeting: { meeting_id: 'm-other', title: '他メンバーの会議', project_codes: ['p1'], participant_ids: [] },
      minutes: [{ minutes_id: 'min-1', current_version_id: 'v1', revision: 1 }],
      current_version_states: [{ minutes_id: 'min-1', version_id: 'v1', status: 'confirmed' }],
    }],
  };

  it('auto-falls back to all on initial async load and notifies onViewChange once, then respects clicking recommend', async () => {
    const changes = [];
    const { doc, ui } = mount({
      participantIdentities: () => ['per_self'],
      onViewChange: (nextView, meta) => changes.push([nextView, meta]),
      fetcher: async path => response(path.includes('?') ? otherOnlyList : detail),
    });
    await flush();
    expect(tabOf(doc, 'すべて').getAttribute('aria-selected')).toBe('true');
    expect(tabOf(doc, 'おすすめ').getAttribute('aria-selected')).toBe('false');
    expect(doc.querySelectorAll('.mp-row')).toHaveLength(1);
    expect(changes).toEqual([['all', { reason: 'auto-fallback', previousView: 'recommend' }]]);

    tabOf(doc, 'おすすめ').click();
    expect(tabOf(doc, 'おすすめ').getAttribute('aria-selected')).toBe('true');
    expect(doc.querySelectorAll('.mp-row')).toHaveLength(0);
    expect(changes).toEqual([
      ['all', { reason: 'auto-fallback', previousView: 'recommend' }],
      ['recommend', { reason: 'user', previousView: 'all' }],
    ]);

    await ui.refresh({ quiet: true });
    await flush();
    expect(tabOf(doc, 'おすすめ').getAttribute('aria-selected')).toBe('true');
    expect(changes).toHaveLength(2);
    ui.destroy();
  });

  it('passes initialView all and recommend through createMeetingMinutesUI', async () => {
    const allChanges = [];
    const allView = mount({
      initialView: 'all',
      participantIdentities: () => ['per_self'],
      onViewChange: (nextView, meta) => allChanges.push([nextView, meta]),
      fetcher: async path => response(path.includes('?') ? otherOnlyList : detail),
    });
    await flush();
    expect(tabOf(allView.doc, 'すべて').getAttribute('aria-selected')).toBe('true');
    expect(allView.doc.querySelectorAll('.mp-row')).toHaveLength(1);
    expect(allChanges).toEqual([]);
    allView.ui.destroy();

    const recChanges = [];
    const recView = mount({
      initialView: 'recommend',
      participantIdentities: () => ['per_self'],
      onViewChange: (nextView, meta) => recChanges.push([nextView, meta]),
      fetcher: async path => response(path.includes('?') ? otherOnlyList : detail),
    });
    await flush();
    expect(tabOf(recView.doc, 'おすすめ').getAttribute('aria-selected')).toBe('true');
    expect(recView.doc.querySelectorAll('.mp-row')).toHaveLength(0);
    expect(recChanges).toEqual([]);
    recView.ui.destroy();
  });
});

describe('meeting minutes list ellipsis tooltips and drawer header project', () => {
  it('exposes full title attributes in list rows and keeps full project label in the detail drawer header', async () => {
    const longTitle = '全社基盤アーキテクチャ刷新・議事録検索および権限境界レビュー定例ミーティング';
    const longProject = '全社ナレッジ基盤・エンタープライズ権限統合プロジェクト';
    const longMeeting = { meeting_id: 'm-long', title: longTitle, project_codes: ['p-long'], participant_ids: ['per_self'] };
    const untitledMeeting = { meeting_id: 'm-empty', title: '', project_codes: [], participant_ids: ['per_self'] };
    const longDetail = {
      meeting: longMeeting,
      minutes: [{ minutes_id: 'min-long', current_version_id: 'v-long', revision: 1 }],
      versions: [{ version_id: 'v-long', minutes_id: 'min-long', body: '本文' }],
    };
    const { doc, ui } = mount({
      initialView: 'all',
      participantIdentities: () => ['per_self'],
      meetingProject: m => (m.project_codes?.[0] === 'p-long' ? { label: longProject } : { label: '' }),
      fetcher: async path => response(path.includes('?')
        ? { absence_confirmed: true, meetings: [{ meeting: longMeeting, minutes: [] }, { meeting: untitledMeeting, minutes: [] }] }
        : longDetail),
    });
    await flush();

    const rows = doc.querySelectorAll('.mp-row');
    expect(rows).toHaveLength(2);
    const titleNode = rows[0].querySelector('.mp-title');
    const projectLabelNode = rows[0].querySelector('.mp-project').children.at(-1);
    expect(titleNode.textContent).toBe(longTitle);
    expect(titleNode.getAttribute('title')).toBe(longTitle);
    expect(projectLabelNode.textContent).toBe(longProject);
    expect(projectLabelNode.getAttribute('title')).toBe(longProject);

    const emptyTitleNode = rows[1].querySelector('.mp-title');
    const emptyProjectLabelNode = rows[1].querySelector('.mp-project').children.at(-1);
    expect(emptyTitleNode.textContent).toBe('無題の会議');
    expect(emptyTitleNode.getAttribute('title')).toBe('無題の会議');
    expect(emptyProjectLabelNode.textContent).toBe('所属未確認');
    expect(emptyProjectLabelNode.getAttribute('title')).toBe('所属未確認');

    await ui.openMeeting('m-long');
    await flush();
    const drawerProjectLabel = doc.querySelector('dialog .mp-detail-card .mp-card-meta .mp-project').children.at(-1);
    expect(drawerProjectLabel.textContent).toBe(longProject);
    expect(drawerProjectLabel.getAttribute('title')).toBe(longProject);
    ui.destroy();
  });
});

describe('meeting minutes table drawer multiple versions', () => {
  it('opens the table drawer for a meeting with two or more versions', async () => {
    const twoVersionDetail = {
      meeting: { meeting_id: 'mt-1', title: '会議', participant_ids: [] },
      minutes: [{ minutes_id: 'm', current_version_id: 'v2', revision: 2 }],
      versions: [
        { version_id: 'v1', minutes_id: 'm', body: '第1版の本文', created_at: '2026-10-06T00:00:00.000Z' },
        { version_id: 'v2', minutes_id: 'm', body: '第2版の本文', created_at: '2026-10-06T01:00:00.000Z' },
      ],
    };
    const { doc, ui } = mount({
      fetcher: async path => response(path.includes('?')
        ? { absence_confirmed: true, meetings: [twoVersionDetail] }
        : twoVersionDetail),
    });
    await flush();
    await ui.openMeeting('mt-1');
    await flush();
    const text = doc.querySelector('dialog .bb-minutes-detail-pane').textContent;
    expect(text).not.toContain('会議詳細を読み込めませんでした');
    expect(text).toContain('第2版の本文');
    expect(doc.querySelector('dialog .bb-ws-combobox-trigger')).toBeTruthy();
    ui.destroy();
  });
});

describe('meeting minutes table delayed initial load tab counts', () => {
  const badges = doc => doc.querySelectorAll('button[role=tab] b.bb-ws-tab-count');

  it('does not show "0" on tabs while the initial list fetch is delayed, then shows real 0 after completion', async () => {
    let resolveList;
    const delayed = new Promise(resolve => { resolveList = resolve; });
    const { doc, ui } = mount({
      fetcher: () => delayed,
      // Fast participant directory resolution triggers an intermediate renderList() while list loading is still pending.
      loadParticipantNames: async () => new Map([['per_1', '担当者A']]),
    });
    await flush();
    expect(badges(doc)).toHaveLength(4);
    for (const badge of badges(doc)) {
      expect(badge.textContent).toBe('');
      expect(badge.classList.contains('is-loading')).toBe(true);
      expect(badge.getAttribute('aria-hidden')).toBe('true');
    }
    resolveList(response({ absence_confirmed: true, meetings: [] }));
    await flush();
    for (const badge of badges(doc)) {
      expect(badge.textContent).toBe('0');
      expect(badge.classList.contains('is-loading')).toBe(false);
      expect(badge.getAttribute('aria-hidden')).toBeNull();
      expect(badge.getAttribute('aria-label')).toBe('0件');
    }
    ui.destroy();
  });

  it('populates real tab counts once a delayed initial list fetch resolves with meetings', async () => {
    let resolveList;
    const delayed = new Promise(resolve => { resolveList = resolve; });
    const { doc, ui } = mount({
      fetcher: () => delayed,
      currentPrincipalId: 'per_self',
    });
    await flush();
    for (const badge of badges(doc)) expect(badge.textContent).toBe('');
    resolveList(response({
      absence_confirmed: true,
      meetings: [
        {
          meeting: { meeting_id: 'm1', title: '定例', project_codes: ['p1'], participant_ids: ['per_self'] },
          minutes: [{ minutes_id: 'doc1', current_version_id: 'v1' }],
          current_version_states: [{ minutes_id: 'doc1', version_id: 'v1', status: 'pending' }],
        },
      ],
    }));
    await flush();
    expect(badges(doc).map(badge => badge.textContent)).toEqual(['1', '1', '1', '1']);
    for (const badge of badges(doc)) expect(badge.classList.contains('is-loading')).toBe(false);
    ui.destroy();
  });
});
