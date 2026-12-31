import { describe, expect, it, vi } from 'vitest';
import { createMeetingMinutesUI } from '../../ui/meeting-minutes.js';
import { READING_NOT_FOUND_MESSAGE } from '../../ui/meeting-minutes/reading-layout.js';

class El {
  constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.attributes = {}; this.listeners = new Map(); this.className = ''; this.textContent = ''; this.hidden = false; this.value = ''; this.disabled = false; }
  append(...c) { for (const x of c) { if (x) { x.parentNode = this; this.children.push(x); } } }
  replaceChildren(...c) { this.children = []; this.append(...c); }
  setAttribute(n, v) { this.attributes[n] = String(v); }
  getAttribute(n) { return n in this.attributes ? this.attributes[n] : null; }
  removeAttribute(n) { delete this.attributes[n]; }
  addEventListener(n, f) { this.listeners.set(n, f); }
  removeEventListener(n) { this.listeners.delete(n); }
  contains(node) { for (let c = node; c; c = c.parentNode) if (c === this) return true; return false; }
  focus() { El.focused = this; }
  click() { this.listeners.get('click')?.({ target: this }); }
  key(key) { let prevented = false; this.listeners.get('keydown')?.({ key, target: this, preventDefault: () => { prevented = true; } }); return prevented; }
}
const D = { createElement: (t) => new El(t) };
const all = (n, p) => [n, ...n.children.flatMap((c) => all(c, p))].filter(p);
const txt = (n) => `${n.textContent ?? ''}${n.children.map(txt).join('')}`;
const byRole = (n, role) => all(n, (x) => x.attributes.role === role);
const flush = () => new Promise((r) => setTimeout(r, 0));
const ok = (body) => ({ ok: true, status: 200, json: async () => body });

const MEETING = { meeting_id: 'm1', title: '合成会議', scheduled_at: '2026-10-06T00:00:00.000Z', participant_ids: ['a', 'b'] };
const detail = (versionId = 'v1', extra = {}) => ({
  meeting: extra.meeting ?? MEETING,
  minutes: [{ minutes_id: 'd1', current_version_id: 'v2', revision: 1, created_actor_id: 'u1', ...extra.doc }],
  versions: [
    { version_id: 'v1', minutes_id: 'd1', body: '旧本文', created_at: '2026-10-06T00:00:00.000Z' },
    { version_id: 'v2', minutes_id: 'd1', body: '本文です', created_at: '2026-10-06T01:00:00.000Z' },
  ],
});
const TEXT = '山田: 始めます\n😀 田中: 担当は二人\n\n鈴木: 以上';
const OFF_TANAKA = TEXT.indexOf('田中');
const layout = (over = {}) => ({
  meetingId: 'm1', versionId: 'v2',
  extractedSections: [
    { id: 'dec', title: '決まったこと', badge: '確認待ち', items: [{ text: '二人で担当', sourceOffset: OFF_TANAKA }, { text: '元が無い', sourceOffset: null }, { text: '範囲外', sourceOffset: 9999 }] },
    { id: 'open', title: '決まっていないこと', badge: '確認待ち', items: [] },
  ],
  transcript: { text: TEXT },
  ...over,
});

async function mount(opts = {}, det = detail(), more = {}) {
  El.focused = null;
  const root = new El('div');
  const rail = new El('div');
  const fetcher = async (path) => {
    if (path.endsWith('/m1')) return ok(det);
    for (const [id, body] of Object.entries(more)) if (path.endsWith(`/${id}`)) return ok(body);
    return ok({ absence_confirmed: true, meetings: [{ meeting: MEETING, minutes: [{ minutes_id: 'd1' }] }] });
  };
  const ui = createMeetingMinutesUI({ root, rail, document: D, fetcher, currentPrincipalId: 'u1', ...opts });
  await flush();
  await ui.openMeeting('m1');
  await flush();
  return { root, ui };
}

describe('readingLayout', () => {
  it('keeps the existing detail when not specified', async () => {
    const { root } = await mount();
    expect(byRole(root, 'tablist')).toHaveLength(0);
    expect(txt(root)).toContain('編集');
    expect(txt(root)).toContain('取り下げる');
    expect(byRole(root, 'menu')).toHaveLength(0);
  });

  it('shows counts and badges before the body, and an empty section says なし', async () => {
    const { root } = await mount({ readingLayout: layout() });
    const t = txt(root);
    expect(t).toContain('決まったこと3件確認待ち');
    expect(t).toContain('決まっていないこと0件確認待ち');
    expect(t).toContain('なし');
    expect(t.indexOf('決まったこと')).toBeLessThan(t.indexOf('本文です'));
    expect(byRole(root, 'tab').map(txt)).toEqual(['議事録', '文字起こし']);
  });

  it('jumps to the exact line by UTF-16 offset (emoji, newlines) and never to another line', async () => {
    const { root } = await mount({ readingLayout: layout() });
    const buttons = all(root, (n) => n.tagName === 'BUTTON' && txt(n) === '発言を見る');
    expect(buttons).toHaveLength(1);
    buttons[0].click();
    const lines = all(root, (n) => n.className.includes('bb-minutes-transcript-line'));
    expect(lines).toHaveLength(3); // the blank line is not a speech
    const hit = lines.filter((n) => n.className.includes('is-hit'));
    expect(hit).toHaveLength(1);
    expect(txt(hit[0])).toBe('😀 田中: 担当は二人');
    expect(El.focused).toBe(hit[0]);
    expect(byRole(root, 'tab')[1].attributes['aria-selected']).toBe('true');
    const notFound = all(root, (n) => txt(n) === READING_NOT_FOUND_MESSAGE && n.children.length === 0);
    expect(notFound).toHaveLength(2); // null and out of range
  });

  it('treats a newline position and a missing transcript as not found', async () => {
    const newline = TEXT.indexOf('\n');
    const { root } = await mount({ readingLayout: layout({ extractedSections: [{ id: 's', title: 'T', items: [{ text: 'x', sourceOffset: newline }, { text: 'y', sourceOffset: 1.5 }] }] }) });
    expect(all(root, (n) => txt(n) === READING_NOT_FOUND_MESSAGE && n.children.length === 0)).toHaveLength(2);
    const none = await mount({ readingLayout: layout({ transcript: null }) });
    expect(all(none.root, (n) => n.tagName === 'BUTTON' && txt(n) === '発言を見る')).toHaveLength(0);
    expect(txt(none.root)).toContain('文字起こしはありません');
  });

  it('separates unavailable (hidden) from a successful zero result (empty state)', async () => {
    const hidden = await mount({ readingLayout: layout({ extractedSections: null }) });
    expect(txt(hidden.root)).not.toContain('決まったこと');
    expect(txt(hidden.root)).not.toContain('抜き出した項目はありません');
    const empty = await mount({ readingLayout: layout({ extractedSections: [] }) });
    expect(txt(empty.root)).toContain('抜き出した項目はありません');
  });

  it('ignores a late layout for another meeting or version and shows a matching late one', async () => {
    const { root, ui } = await mount({ readingLayout: true });
    expect(txt(root)).not.toContain('決まったこと');
    ui.setReadingLayout(layout({ meetingId: 'other' }));
    expect(txt(root)).not.toContain('決まったこと');
    ui.setReadingLayout(layout({ versionId: 'v1' }));
    expect(txt(root)).not.toContain('決まったこと');
    ui.setReadingLayout(layout());
    expect(txt(root)).toContain('決まったこと');
  });

  it('drops a late layout for another meeting so it does not appear when that meeting opens', async () => {
    const m2 = { ...MEETING, meeting_id: 'm2', title: '別の会議' };
    const { root, ui } = await mount({ readingLayout: true }, detail(), { m2: detail('v1', { meeting: m2 }) });
    ui.setReadingLayout(layout({ meetingId: 'm2' }));
    expect(txt(root)).not.toContain('決まったこと');
    await ui.openMeeting('m2');
    await flush();
    expect(ui.state.detail.meeting.meeting_id).toBe('m2');
    expect(txt(root)).not.toContain('決まったこと');
  });

  it('drops a late layout for another version so it does not appear when that version is selected', async () => {
    const { root, ui } = await mount({ readingLayout: true });
    ui.setReadingLayout(layout({ versionId: 'v1' }));
    expect(txt(root)).not.toContain('決まったこと');
    const history = all(root, (n) => n.tagName === 'BUTTON' && txt(n).startsWith('版の履歴'))[0];
    history.click();
    const old = all(root, (n) => n.className.startsWith('bb-minutes-version') && n.tagName === 'BUTTON' && txt(n).includes('第1版'))[0];
    old.click();
    expect(ui.state.versionId).toBe('v1');
    expect(txt(root)).not.toContain('決まったこと');
  });

  it('forgets a shown layout once another version is on screen', async () => {
    const { root, ui } = await mount({ readingLayout: true });
    ui.setReadingLayout(layout());
    expect(txt(root)).toContain('決まったこと');
    const history = all(root, (n) => n.tagName === 'BUTTON' && txt(n).startsWith('版の履歴'))[0];
    history.click();
    all(root, (n) => n.className.startsWith('bb-minutes-version') && n.tagName === 'BUTTON' && txt(n).includes('第1版'))[0].click();
    expect(txt(root)).not.toContain('決まったこと');
    all(root, (n) => n.className.startsWith('bb-minutes-version') && n.tagName === 'BUTTON' && txt(n).includes('第2版'))[0].click();
    expect(ui.state.versionId).toBe('v2');
    expect(txt(root)).not.toContain('決まったこと');
  });

  it('hides the older transcript disclosure only when the layout brings a transcript', async () => {
    const withTranscript = detail('v1', { doc: { metadata: { __brainbase_mcp_meeting_minutes_draft_v1: { transcript: '山田: 元の文字起こし' } } } });
    const disclosures = (root) => all(root, (n) => n.tagName === 'DETAILS' && txt(n).includes('文字起こし'));
    const plain = await mount({}, withTranscript);
    expect(disclosures(plain.root)).toHaveLength(1);
    const on = await mount({ readingLayout: layout() }, withTranscript);
    expect(byRole(on.root, 'tab')).toHaveLength(2);
    expect(disclosures(on.root)).toHaveLength(0);
    const none = await mount({ readingLayout: layout({ transcript: null }) }, withTranscript);
    expect(byRole(none.root, 'tab')).toHaveLength(2);
    expect(disclosures(none.root)).toHaveLength(1);
  });

  it('does not show the latest version layout while an older version is selected', async () => {
    const { root, ui } = await mount({ readingLayout: layout() });
    expect(txt(root)).toContain('決まったこと');
    const history = all(root, (n) => n.tagName === 'BUTTON' && txt(n).startsWith('版の履歴'))[0];
    history.click();
    const old = all(root, (n) => n.className.startsWith('bb-minutes-version') && n.tagName === 'BUTTON' && txt(n).includes('第1版'))[0];
    old.click();
    expect(txt(root)).toContain('旧本文');
    expect(txt(root)).not.toContain('決まったこと');
    expect(ui.state.versionId).toBe('v1');
  });

  it('gathers allowed actions into the … menu with keyboard support', async () => {
    const { root } = await mount({ readingLayout: layout() });
    const more = all(root, (n) => n.attributes['aria-haspopup'] === 'menu')[0];
    expect(more.attributes['aria-expanded']).toBe('false');
    more.click();
    expect(more.attributes['aria-expanded']).toBe('true');
    const items = byRole(root, 'menuitem').map(txt);
    expect(items).toEqual(['編集', '版の履歴', '取り下げる']);
    const menu = byRole(root, 'menu')[0];
    const first = byRole(root, 'menuitem')[0];
    expect(El.focused).toBe(first);
    first.listeners.get('click');
    menu.listeners.get('keydown')({ key: 'ArrowDown', target: first, preventDefault() {} });
    expect(El.focused).toBe(byRole(root, 'menuitem')[1]);
    menu.listeners.get('keydown')({ key: 'Escape', target: first, preventDefault() {} });
    expect(menu.hidden).toBe(true);
    expect(El.focused).toBe(more);
    // the old inline buttons stay in the page, hidden, so busy and permission rules still apply
    expect(all(root, (n) => n.tagName === 'BUTTON' && ['編集', '取り下げる'].includes(txt(n)) && n.attributes.role !== 'menuitem' && n.hidden !== true)).toHaveLength(0);
  });

  it('adds no permission: a viewer without edit rights sees no edit or withdraw item', async () => {
    const { root } = await mount({ readingLayout: layout(), canEditMinutes: false });
    const more = all(root, (n) => n.attributes['aria-haspopup'] === 'menu')[0];
    more.click();
    expect(byRole(root, 'menuitem').map(txt)).toEqual(['版の履歴']);
    const other = await mount({ readingLayout: layout(), currentPrincipalId: 'someone-else' });
    all(other.root, (n) => n.attributes['aria-haspopup'] === 'menu')[0].click();
    expect(byRole(other.root, 'menuitem').map(txt)).toEqual(['編集', '版の履歴']);
  });

  it('switches tabs with arrow keys and keeps roving tabindex', async () => {
    const { root } = await mount({ readingLayout: layout() });
    const list = byRole(root, 'tablist')[0];
    const tabs = byRole(root, 'tab');
    expect(tabs.map((t) => t.attributes.tabindex)).toEqual(['0', '-1']);
    expect(list.key('ArrowRight')).toBe(true);
    expect(tabs[1].attributes['aria-selected']).toBe('true');
    expect(El.focused).toBe(tabs[1]);
    list.key('Home');
    expect(tabs[0].attributes['aria-selected']).toBe('true');
    list.key('End');
    expect(tabs[1].attributes['aria-selected']).toBe('true');
  });

  it('collapses participants behind a count summary and keeps participant rows', async () => {
    const meetingParticipants = {
      read: async () => ({ status: 'recorded', participants: [
        { display_name: '甲', state: 'unconfirmed' },
        { display_name: '乙', state: 'not_person' },
      ] }),
    };
    const { root } = await mount({ readingLayout: layout(), meetingParticipants });
    await flush();
    const who = all(root, (n) => n.attributes['aria-expanded'] !== undefined && txt(n).startsWith('参加'))[0];
    expect(txt(who)).toBe('参加 2 名・1 名は未確認');
    const slot = all(root, (n) => n.className === 'bb-minutes-participants')[0];
    expect(slot.hidden).toBe(true);
    who.click();
    expect(slot.hidden).toBe(false);
    expect(who.attributes['aria-expanded']).toBe('true');
    expect(txt(slot)).toContain('甲（未確認）');
    who.click();
    expect(slot.hidden).toBe(true);
  });

  it('opens the storage info only from the menu', async () => {
    const versionActionExtensions = [{ id: 'storage', mount: ({ root }) => { root.append(Object.assign(new El('p'), { textContent: '保存先 合成' })); } }];
    const { root } = await mount({ readingLayout: layout(), versionActionExtensions });
    const slot = all(root, (n) => n.attributes['data-minutes-storage-slot'])[0];
    expect(slot.hidden).toBe(true);
    all(root, (n) => n.attributes['aria-haspopup'] === 'menu')[0].click();
    byRole(root, 'menuitem').find((n) => txt(n) === '保存先の情報').click();
    expect(slot.hidden).toBe(false);
  });

  it('adds no confirmation mark of its own: the badge is exactly what the host passed', async () => {
    const synthetic = layout({ extractedSections: [
      { id: 'a', title: '決まったこと', badge: '合成の印', items: [{ text: 'x', sourceOffset: null }] },
      { id: 'b', title: '決まらなかったこと', items: [{ text: 'y', sourceOffset: null }] },
    ] });
    const { root } = await mount({ readingLayout: synthetic });
    expect(all(root, (n) => n.className === 'bb-minutes-extracted-badge').map(txt)).toEqual(['合成の印']);
    // the existing version-state chip is untouched; the extracted block itself carries no mark
    expect(all(root, (n) => n.className === 'bb-minutes-extracted').map(txt).join('')).not.toContain('確認');
  });

  it('keeps the existing detail while no matching layout has arrived', async () => {
    const { root } = await mount({ readingLayout: true });
    expect(byRole(root, 'tablist')).toHaveLength(0);
    expect(txt(root)).toContain('取り下げる');
  });

  it('with hideConfirmationState there is no confirmation mark or confirm action, and OFF keeps them', async () => {
    const sections = [
      { id: 'a', title: '決まったこと', badge: 'AI の抜き出し', items: [{ text: 'x', sourceOffset: null }] },
      { id: 'b', title: '決まらなかったこと', badge: 'AI の抜き出し', items: [{ text: 'y', sourceOffset: null }] },
    ];
    const hidden = await mount({ readingLayout: layout({ extractedSections: sections }), hideConfirmationState: true });
    expect(all(hidden.root, (n) => n.className === 'bb-minutes-extracted-badge').map(txt)).toEqual(['AI の抜き出し', 'AI の抜き出し']);
    expect(all(hidden.root, (n) => n.tagName === 'BUTTON' && /確認済みにする/.test(txt(n)))).toHaveLength(0);
    expect(all(hidden.root, (n) => String(n.className).includes('bb-minutes-state'))).toHaveLength(0);
    expect(all(hidden.root, (n) => n.tagName === 'BUTTON' && txt(n) === '発言を見る')).toHaveLength(0);
    const shown = await mount({ readingLayout: layout({ extractedSections: sections }) });
    expect(all(shown.root, (n) => n.tagName === 'BUTTON' && /確認済みにする/.test(txt(n)))).toHaveLength(1);
  });

  it('runs the existing edit action from the menu and swaps the tabs for the edit form', async () => {
    const { root } = await mount({ readingLayout: layout() });
    all(root, (n) => n.attributes['aria-haspopup'] === 'menu')[0].click();
    byRole(root, 'menuitem').find((n) => txt(n) === '編集').click();
    expect(all(root, (n) => n.tagName === 'TEXTAREA').length).toBeGreaterThan(0);
    expect(byRole(root, 'tablist')).toHaveLength(0);
    expect(byRole(root, 'menuitem').map(txt)).not.toContain('編集');
  });

  it('never asks for reading-layout.js unless readingLayout is given', async () => {
    const loadReadingLayout = vi.fn();
    const { root } = await mount({ loadReadingLayout });
    expect(loadReadingLayout).not.toHaveBeenCalled();
    expect(txt(root)).toContain('取り下げる');
  });

  it('still opens the list and detail when reading-layout.js is not served (404)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const loadReadingLayout = vi.fn(async () => { throw new TypeError('Failed to fetch dynamically imported module'); });
      const { root, ui } = await mount({ readingLayout: layout(), loadReadingLayout });
      expect(loadReadingLayout).toHaveBeenCalledTimes(1);
      expect(byRole(root, 'tablist')).toHaveLength(0);
      expect(txt(root)).toContain('合成会議');
      expect(txt(root)).toContain('編集');
      ui.setReadingLayout(layout());
      await flush();
      expect(byRole(root, 'tablist')).toHaveLength(0);
      expect(txt(root)).toContain('取り下げる');
      expect(warn).toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });

  it('shows the layout once a late module load finishes, and ignores one that finishes after destroy', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const loadReadingLayout = () => gate.then(() => import('../../ui/meeting-minutes/reading-layout.js'));
    const late = await mount({ readingLayout: layout(), loadReadingLayout });
    expect(byRole(late.root, 'tablist')).toHaveLength(0);
    release();
    await flush();
    expect(byRole(late.root, 'tablist').length).toBeGreaterThan(0);
    let releaseClosed;
    const closedGate = new Promise((resolve) => { releaseClosed = resolve; });
    const closed = await mount({ readingLayout: layout(), loadReadingLayout: () => closedGate.then(() => import('../../ui/meeting-minutes/reading-layout.js')) });
    expect(byRole(closed.root, 'tablist')).toHaveLength(0);
    closed.ui.destroy();
    releaseClosed();
    await flush();
    await flush();
    expect(byRole(closed.root, 'tablist')).toHaveLength(0);
  });

  it('while the module is still loading, drops a host value for another meeting instead of showing it later', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const loadReadingLayout = () => gate.then(() => import('../../ui/meeting-minutes/reading-layout.js'));
    const m2 = detail('v1', { meeting: { ...MEETING, meeting_id: 'm2', title: '別の会議' } });
    const { root, ui } = await mount({ readingLayout: true, loadReadingLayout }, detail(), { m2 });
    await ui.openMeeting('m2');
    await flush();
    ui.setReadingLayout(layout({ extractedSections: [{ id: 'old', title: 'STALE-M1', items: [] }] }));
    await ui.openMeeting('m1');
    await flush();
    release();
    await flush();
    await flush();
    expect(txt(root)).not.toContain('STALE-M1');
    expect(byRole(root, 'tablist')).toHaveLength(0);
    ui.setReadingLayout(layout());
    expect(byRole(root, 'tablist').length).toBeGreaterThan(0);
  });

  it('while the module is still loading, keeps a matching host value but drops it once the screen moves on', async () => {
    const gates = [];
    const loader = () => { let release; const gate = new Promise((resolve) => { release = resolve; }); gates.push(release); return () => gate.then(() => import('../../ui/meeting-minutes/reading-layout.js')); };
    const kept = await mount({ readingLayout: true, loadReadingLayout: loader() });
    kept.ui.setReadingLayout(layout());
    gates[0]();
    await flush();
    await flush();
    expect(byRole(kept.root, 'tablist').length).toBeGreaterThan(0);
    const m2 = detail('v1', { meeting: { ...MEETING, meeting_id: 'm2', title: '別の会議' } });
    const moved = await mount({ readingLayout: true, loadReadingLayout: loader() }, detail(), { m2 });
    moved.ui.setReadingLayout(layout({ extractedSections: [{ id: 'old', title: 'STALE-M1', items: [] }] }));
    await moved.ui.openMeeting('m2');
    await flush();
    await moved.ui.openMeeting('m1');
    await flush();
    gates[1]();
    await flush();
    await flush();
    expect(txt(moved.root)).not.toContain('STALE-M1');
    expect(byRole(moved.root, 'tablist')).toHaveLength(0);
  });
});
