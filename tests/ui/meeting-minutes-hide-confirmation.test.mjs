import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createMeetingMinutesUI } from '../../ui/meeting-minutes.js';
import { createTableDocument } from './minutes-table-dom.mjs';

// hideConfirmationState (default false) removes every confirmation mark, action, tab, filter,
// chip and pending-first order from the shared minutes screen. Omitted and false stay identical.
const LIST = '/api/meeting-minutes';
const response = body => ({ ok: true, status: 200, json: async () => body });
const flush = async () => { for (let index = 0; index < 6; index += 1) await new Promise(resolve => setTimeout(resolve, 0)); };
const receipt = { actor_id: 'fixture-reviewer', confirmed_at: '2026-10-02T00:00:00Z' };
const CONFIRM_WORDS = ['確認待ち', '確認済み', '確認の状態', '確認待ちを先に', '確認されないまま'];
// Other words that merely contain 確認 (所属未確認, 名前未確認) are not confirmation state.
const CONFIRM_PATTERN = /確認(?:待ち|済み|の状態|されない|する|を保存|しています)|確認(?:が|は)/u;

// old = confirmed older meeting, mid = pending, newest = confirmed. Pending-first would put mid on top.
const meetings = [
  ['m-old', '古い会議', '2026-10-01T01:00:00Z', 'pending'],
  ['m-mid', '真ん中の会議', '2026-10-02T01:00:00Z', 'pending'],
  ['m-new', '新しい会議', '2026-10-03T01:00:00Z', 'confirmed'],
].map(([id, title, scheduled_at, status]) => ({
  meeting: { meeting_id: id, title, scheduled_at, participant_ids: ['per_a'], project_codes: ['alpha'] },
  minutes: [{ minutes_id: `${id}-m`, current_version_id: `${id}-v2` }],
  current_version_states: [{ minutes_id: `${id}-m`, version_id: `${id}-v2`, status }],
  versions: [{ version_id: `${id}-v2`, minutes_id: `${id}-m`, ...(status === 'confirmed' ? { confirmation: receipt } : {}) }],
}));

function detailFor(id) {
  const entry = meetings.find(item => item.meeting.meeting_id === id);
  const confirmed = entry.current_version_states[0].status === 'confirmed';
  return {
    meeting: entry.meeting,
    minutes: [{ minutes_id: `${id}-m`, title: '議事録', current_version_id: `${id}-v2`, revision: 2 }],
    versions: [
      { version_id: `${id}-v1`, minutes_id: `${id}-m`, body: '最初の本文', created_at: '2026-10-01T00:00:00Z', created_actor_id: 'per_a' },
      { version_id: `${id}-v2`, minutes_id: `${id}-m`, body: '直した本文', created_at: '2026-10-02T00:00:00Z', created_actor_id: 'per_a', predecessor_version_id: `${id}-v1`, ...(confirmed ? { confirmation: receipt } : {}) },
    ],
  };
}

function mount(options = {}) {
  const doc = createTableDocument();
  const root = doc.createElement('div');
  doc.body.append(root);
  const ui = createMeetingMinutesUI({
    root, document: doc, canEditMinutes: true, now: () => new Date('2026-10-04T00:00:00Z'),
    fetcher: async path => response(path.startsWith(`${LIST}?`) ? { absence_confirmed: true, meetings } : detailFor(decodeURIComponent(path.split('/').pop()))),
    ...options,
  });
  return { doc, root, ui };
}
const rowTitles = doc => doc.querySelectorAll('.mp-row .mp-title').map(node => node.textContent);
const words = text => CONFIRM_WORDS.filter(word => text.includes(word));
const buttonsNamed = (doc, label) => doc.querySelectorAll('button').filter(node => node.textContent === label);

describe('hideConfirmationState on the table page', () => {
  it('removes marks, column, tab, filter, chips and pending-first on every render path', async () => {
    const { doc, root } = mount({ pagePresentation: 'table', hideConfirmationState: true, initialView: 'all', participantIdentities: () => ['per_a'] });
    await flush();
    expect(rowTitles(doc)).toEqual(['新しい会議', '真ん中の会議', '古い会議']);
    expect(doc.querySelectorAll('.mp-confirm, .mp-unknown')).toHaveLength(0);
    expect(doc.querySelectorAll('.mp-row').every(row => row.children.length === 6)).toBe(true);
    expect(doc.querySelector('.mp-table-head').children.map(node => node.textContent)).toEqual(['日付', '時刻', '会議', 'プロジェクト', '参加した人', '版']);
    expect(doc.querySelectorAll('[role=tab]').map(node => node.textContent.replace(/\d+\+?$/u, ''))).toEqual(['おすすめ', '自分が出た会議', 'すべて']);
    expect(root.querySelector('.bb-minutes-screen').classList.contains('is-confirmation-hidden')).toBe(true);
    expect(words(root.textContent)).toEqual([]);
    // Re-rendering (a state change, the recommend tab, the reset) never brings anything back.
    const keyword = doc.querySelector('.bb-minutes-filter-keyword');
    keyword.value = '会議';
    keyword.dispatchEvent({ type: 'input', bubbles: true });
    doc.querySelectorAll('[role=tab]').find(node => node.textContent.startsWith('おすすめ')).click();
    await flush();
    expect(words(root.textContent)).toEqual([]);
    expect(rowTitles(doc)).toEqual(['新しい会議', '真ん中の会議', '古い会議']);
  });

  it('opens the drawer without a confirmed/pending mark, action or fact, and with no keyboard path to confirming', async () => {
    const { doc, ui } = mount({ pagePresentation: 'table', hideConfirmationState: true, initialView: 'all' });
    await flush();
    for (const id of ['m-mid', 'm-new']) {
      await ui.openMeeting(id);
      await flush();
      const dialog = doc.querySelector('dialog');
      expect(words(dialog.textContent)).toEqual([]);
      expect(dialog.textContent).not.toMatch(CONFIRM_PATTERN);
      expect(buttonsNamed(doc, 'この版を確認済みにする')).toHaveLength(0);
      expect(dialog.querySelectorAll('button').every(node => !node.textContent.includes('確認'))).toBe(true);
      expect(dialog.textContent).toContain('直した本文');
    }
  });

  it.each(['waiting', 'unknown-view', undefined])('returns a stored view %j to newest-first with no confirmation filter', async initialView => {
    const calls = [];
    const { doc, root } = mount({ pagePresentation: 'table', hideConfirmationState: true, initialView, onViewChange: (...args) => calls.push(args) });
    await flush();
    expect(rowTitles(doc)).toEqual(['新しい会議', '真ん中の会議', '古い会議']);
    expect(words(root.textContent)).toEqual([]);
    expect(doc.querySelectorAll('.bb-ws-condition-chip, .bb-ws-chip').map(node => node.textContent).join('')).not.toMatch(/確認/u);
    if (initialView === 'waiting') expect(doc.querySelectorAll('[role=tab]').find(node => node.getAttribute('aria-selected') === 'true').textContent).toMatch(/^すべて/u);
  });

  it('keeps the default behavior identical when omitted or false', async () => {
    const shot = async options => {
      const { doc, root, ui } = mount({ pagePresentation: 'table', initialView: 'all', ...options });
      await flush();
      await ui.openMeeting('m-mid');
      await flush();
      return { text: root.textContent, rows: rowTitles(doc), dialog: doc.querySelector('dialog').textContent, confirm: buttonsNamed(doc, 'この版を確認済みにする').length };
    };
    const omitted = await shot({});
    expect(await shot({ hideConfirmationState: false })).toEqual(omitted);
    expect(await shot({ hideConfirmationState: 'true' })).toEqual(omitted);
    expect(omitted.confirm).toBe(1);
    expect(words(omitted.text)).toEqual(expect.arrayContaining(['確認待ち', '確認済み']));
  });

  it('keeps pending first on the default recommend tab only when not hidden', async () => {
    const recommend = async options => {
      const { doc } = mount({ pagePresentation: 'table', initialView: 'recommend', participantIdentities: () => ['per_a'], ...options });
      await flush();
      return rowTitles(doc);
    };
    expect(await recommend({})).toEqual(['真ん中の会議', '古い会議', '新しい会議']);
    expect(await recommend({ hideConfirmationState: true })).toEqual(['新しい会議', '真ん中の会議', '古い会議']);
  });
});

describe('hideConfirmationState on the list presentation', () => {
  it.each(['expanded', 'compact', 'search-band'])('removes the state chip, filter and confirm action (%s)', async toolbarPresentation => {
    const { doc, root, ui } = mount({ hideConfirmationState: true, toolbarPresentation });
    await flush();
    expect(words(root.textContent)).toEqual([]);
    expect(root.textContent).not.toContain('確認待ちを見つけて確認');
    expect(root.querySelectorAll('.bb-minutes-state')).toHaveLength(0);
    // A status filter that was set before (an old saved value) narrows nothing.
    ui.state.filters.status = 'pending';
    const keyword = doc.querySelector('.bb-minutes-filter-keyword');
    keyword.value = '';
    keyword.dispatchEvent({ type: 'input', bubbles: true });
    expect(ui.state.filters.status).toBe('');
    expect(root.querySelectorAll('.bb-minutes-meeting-item')).toHaveLength(3);
    await ui.openMeeting('m-mid');
    await flush();
    expect(buttonsNamed(doc, 'この版を確認済みにする')).toHaveLength(0);
    expect(root.textContent).not.toContain('確認済みにする');
    expect(root.textContent).not.toMatch(/確認待ち|確認済み/u);
    // The version history shows who made each version, not whether it was confirmed.
    for (const line of root.querySelectorAll('.bb-minutes-version-line.is-secondary')) expect(line.textContent).not.toContain('確認');
  });

  it('shows the same list as before when omitted or false', async () => {
    for (const options of [{}, { hideConfirmationState: false }]) {
      const { doc, root, ui } = mount(options);
      await flush();
      expect(root.querySelectorAll('.bb-minutes-state').length).toBe(3);
      expect(root.textContent).toContain('確認の状態');
      await ui.openMeeting('m-mid');
      await flush();
      expect(buttonsNamed(doc, 'この版を確認済みにする')).toHaveLength(1);
    }
  });
});

describe('hideConfirmationState remaining wording', () => {
  it('keeps the old-version notice, history and read-only guidance free of confirmation state', async () => {
    const { doc, root, ui } = mount({ hideConfirmationState: true, canEditMinutes: false });
    await flush();
    await ui.openMeeting('m-new');
    await flush();
    expect(root.textContent).toContain('編集はプロジェクトの編集権限がある人が行います');
    const history = doc.querySelectorAll('button').find(node => node.textContent.startsWith('版の履歴'));
    history.click();
    doc.querySelectorAll('.bb-minutes-version').find(node => node.textContent.startsWith('第1版')).click();
    await flush();
    expect(root.textContent).toContain('古い版を表示しています。最新は第2版です。');
    expect(root.textContent).not.toMatch(CONFIRM_PATTERN);
    // The default keeps the state in the same notice.
    const shown = mount({ canEditMinutes: false });
    await flush();
    await shown.ui.openMeeting('m-new');
    await flush();
    expect(shown.root.textContent).toContain('確認はプロジェクトの編集権限がある人が行います');
  });

  it('tells the host once when a stored waiting view is replaced by the first user choice', async () => {
    const calls = [];
    const { doc } = mount({ pagePresentation: 'table', hideConfirmationState: true, initialView: 'waiting', onViewChange: (...args) => calls.push(args) });
    await flush();
    expect(calls).toEqual([]);
    doc.querySelectorAll('[role=tab]').find(node => node.textContent.startsWith('すべて')).click();
    expect(calls.map(([view]) => view)).toEqual(['all']);
  });
});

describe('hideConfirmationState public contract', () => {
  it('aligns the project column under its header once the confirmation column is gone', () => {
    const css = readFileSync(new URL('../../ui/meeting-minutes-page.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.is-confirmation-hidden \.mp-row > :nth-child\(4\) \{ justify-self:start; \}/u);
    expect(css).toMatch(/\.bb-minutes-screen\.bb-minutes-table\.is-confirmation-hidden \{ --bb-card-columns: 92px 48px minmax\(0,1fr\) 200px 170px 96px; \}/u);
  });

  it('gives the changed modules a new capability identity so a cached older tab cannot mix them', () => {
    const source = readFileSync(new URL('../../ui/meeting-minutes.js', import.meta.url), 'utf8');
    expect(source).toContain("./meeting-minutes-page.js?capability=total-count-v1'");
    expect(source).toContain("./meeting-minutes/detail-view.js?capability=hide-confirmation-state-v1'");
    expect(source).not.toContain('list-count-note-v1');
    expect(source).not.toContain("./meeting-minutes-page.js?capability=hide-confirmation-state-v1'");
  });
});
