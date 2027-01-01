/*
 * Shape C W2-10: the minutes storage slot (ui/meeting-minutes-storage.js) reads through
 * ui/surface-cache.js, one cache per minutes version, and changes the canonical placement
 * through ui/optimistic-action.js (confirmed_only).  One named test per invariant (INV-1〜8).
 * INV-6 has no operation here (no overlay layer) and is fixed as 該当操作なし.
 */
import { describe, expect, it } from 'vitest';
import {
  createMeetingMinutesStorageExtension,
  createMeetingMinutesStorageSurface,
  meetingMinutesStorageVersionKey,
} from '../../ui/meeting-minutes-storage.js';
import { SURFACE_INVALIDATION_CHANNEL } from '../../ui/surface-cache.js';
import { collectText, FakeDocument, FakeElement, findAll, held, settle, storageWindow } from './surface-inv-harness.mjs';

const ORG_SCOPE = Object.freeze({ orgId: 'org-a', personId: 'person-1', sessionEpoch: 'epoch-7' });
const SOURCE = { provider: 'filesystem', locator: 'minutes.md', revision: 'sha256:r', digest: 'sha256:d' };
const detail = { meeting: { meeting_id: 'meeting-1' } };
const documentRecord = { minutes_id: 'minutes-1', revision: 7 };
const version = { version_id: 'version-2', source_ref: SOURCE };
const KEY = meetingMinutesStorageVersionKey(detail, documentRecord, version);
const AVAILABLE = (body = '外部の議事録本文') => ({
  placement: 'external',
  source_status: 'available',
  source_ref: SOURCE,
  capabilities: { read: true, read_only: true, save: false, history: false, retention_delete: false, current_acl: 'injected' },
  version: { version_id: 'version-2' },
  body,
});
const text = (node) => collectText(node);
const httpError = (status, message = `HTTP ${status}`, code = `http_${status}`) => Object.assign(new Error(message), { status, code });
const select = (root) => findAll(root, (node) => node.tagName === 'SELECT')[0];

/**
 * Mounts the extension into a version slot, as ui/meeting-minutes.js does.  `reads` answers the
 * version reads in turn (bodies, promises or errors), `writes` the placement changes.
 */
function mount(extension, { reads = [AVAILABLE()], writes = [{}] } = {}) {
  const root = new FakeElement('main');
  const bodyRoot = new FakeElement('div');
  const requests = [];
  const statusLines = [];
  let refreshes = 0;
  const take = async (list) => {
    const next = list.length > 1 ? list.shift() : list[0];
    const value = await next;
    if (value instanceof Error) throw value;
    return value;
  };
  const panel = extension.mount({
    root,
    bodyRoot,
    document: new FakeDocument(),
    detail,
    documentRecord,
    version,
    request: async (path, init = {}) => {
      requests.push({ path, init });
      return init.method === 'POST' ? take(writes) : take(reads);
    },
    refresh: async () => { refreshes += 1; },
    setStatus: (message, tone) => statusLines.push({ message, tone }),
  });
  return {
    root, bodyRoot, panel, requests, statusLines,
    get refreshes() { return refreshes; },
    reads: () => requests.filter((request) => request.init.method !== 'POST').length,
    writes: () => requests.filter((request) => request.init.method === 'POST'),
    lastStatus: () => statusLines.at(-1)?.message ?? '',
  };
}

function choose(root, value) {
  const control = select(root);
  control.value = value;
  return control.dispatch('change');
}

describe('the minutes storage slot reads through the surface cache (W2-10)', () => {
  it('INV-1 reads under the org:person:sessionEpoch scope, one cache per minutes version', () => {
    expect(createMeetingMinutesStorageSurface().scopeKey).toBe('personal:owner:local');
    const surface = createMeetingMinutesStorageSurface(ORG_SCOPE);
    expect(surface.scopeKey).toBe('org-a:person-1:epoch-7');
    expect(surface.version(KEY)).toBe(surface.version(KEY));
    surface.dispose();
  });

  it('INV-1 a 401 read ends the session and clears the panel and the body; a source_denied 403 does not', async () => {
    const ended = mount(createMeetingMinutesStorageExtension(), { reads: [httpError(401, 'unauthorized')] });
    await settle();
    expect(text(ended.root)).toContain('ログインの状態が変わったため');
    expect(ended.bodyRoot.children).toHaveLength(0);

    const denied = mount(createMeetingMinutesStorageExtension(), { reads: [httpError(403, '外部本文を読めません', 'source_denied')] });
    await settle();
    expect(denied.panel.state.sourceStatus).toBe('denied');
    expect(text(denied.root)).not.toContain('ログインの状態が変わった');
  });

  it('INV-1 a sign-out in another tab clears the drawn panel and the external body at once', async () => {
    const window = storageWindow();
    const { root, bodyRoot } = mount(createMeetingMinutesStorageExtension({ scope: ORG_SCOPE, surfaceWindow: window }));
    await settle();
    expect(text(bodyRoot)).toBe('外部の議事録本文');
    window.fromOtherTab(SURFACE_INVALIDATION_CHANNEL, { type: 'session-invalidated', scopeKey: 'org-a:person-1:epoch-7' });
    expect(bodyRoot.children).toHaveLength(0);
    expect(text(root)).toContain('ログインの状態が変わった');
    expect(text(root)).not.toContain('外部本文を取得済み');
  });

  it('INV-2 a revisit shows the last placement at once (the permission-bound body only after the re-read), and a failed re-read is never shown as available', async () => {
    const extension = createMeetingMinutesStorageExtension();
    mount(extension);
    await settle();
    const gate = held();
    const second = mount(extension, { reads: [gate.promise] });
    expect(second.panel.state.sourceStatus).toBe('available');
    expect(second.bodyRoot.children).toHaveLength(0);
    expect(extension.surface.version(KEY).read().state).toBe('revalidating');
    gate.resolve(AVAILABLE('再確認した本文'));
    await settle();
    expect(text(second.bodyRoot)).toBe('再確認した本文');

    const failing = mount(extension, { reads: [httpError(502, '外部保存先に接続できません', 'provider_unavailable')] });
    await settle();
    expect(extension.surface.version(KEY).read().state).toBe('stale_error');
    expect(failing.panel.state.sourceStatus).toBe('unavailable');
    expect(failing.bodyRoot.children).toHaveLength(0);
    extension.surface.dispose();
  });

  it('INV-3 a streamed partial read is not drawn: the panel stays unconfirmed', () => {
    const surface = createMeetingMinutesStorageSurface();
    const cache = surface.version(KEY);
    const gen = cache.begin();
    cache.accept(gen, { data: AVAILABLE('途中の本文'), isComplete: false });
    const gate = held();
    const { panel, bodyRoot } = mount(createMeetingMinutesStorageExtension({ surface }), { reads: [gate.promise] });
    expect(panel.state.sourceStatus).toBe('unconfirmed');
    expect(bodyRoot.children).toHaveLength(0);
    surface.dispose();
  });

  it('INV-4 an older read answering after a newer one is dropped', async () => {
    const older = held();
    const newer = held();
    const { root, bodyRoot, panel } = mount(createMeetingMinutesStorageExtension(), {
      reads: [older.promise, newer.promise],
    });
    // The panel's retry starts the newer read (an unconfirmed panel offers it).
    const retry = findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent === 'もう一度確認')[0];
    retry.click();
    newer.resolve(AVAILABLE('新しい本文'));
    await settle();
    older.resolve(AVAILABLE('古い本文'));
    await settle();
    expect(text(bodyRoot)).toBe('新しい本文');
    expect(panel.state.sourceStatus).toBe('available');
  });

  it('INV-5 a placement change is confirmed_only: nothing is shown as changed before the host answers', async () => {
    const gate = held();
    const slot = mount(createMeetingMinutesStorageExtension(), { writes: [gate.promise] });
    await settle();
    const changing = choose(slot.root, 'native');
    await settle();
    expect(slot.panel.state.placement).toBe('external');
    expect(slot.writes()[0].init.headers['Idempotency-Key']).toBe('meeting-minutes-storage-version-2-native');
    expect(slot.refreshes).toBe(0);
    gate.resolve({});
    await changing;
    await settle();
    expect(slot.refreshes).toBe(1);
    expect(slot.lastStatus()).toBe('保存先を変更しました。');
  });

  it('INV-6 該当操作なし: no overlay layer; a pending change never rewrites the read placement or its source digest', async () => {
    const gate = held();
    const extension = createMeetingMinutesStorageExtension();
    const slot = mount(extension, { writes: [gate.promise] });
    await settle();
    const before = structuredClone(extension.surface.version(KEY).read().data);
    const changing = choose(slot.root, 'native');
    await settle();
    expect(extension.surface.version(KEY).read().data).toEqual(before);
    expect(extension.surface.version(KEY).read().data.source_ref.digest).toBe('sha256:d');
    gate.resolve({});
    await changing;
    extension.surface.dispose();
  });

  it('INV-7 a refusal draws the confirmed placement again; a 409 reads it again', async () => {
    const refused = mount(createMeetingMinutesStorageExtension(), { writes: [httpError(422, '切り替えられません')] });
    await settle();
    await choose(refused.root, 'native');
    await settle();
    expect(refused.panel.state.placement).toBe('external');
    expect(select(refused.root).value).not.toBe('native');
    expect(refused.lastStatus()).toBe('切り替えられません');
    expect(refused.reads()).toBe(1);

    const conflict = mount(createMeetingMinutesStorageExtension(), { writes: [httpError(409, '別の変更と重なりました')] });
    await settle();
    await choose(conflict.root, 'native');
    await settle();
    expect(conflict.reads()).toBe(2);
    expect(conflict.statusLines.some((line) => line.message.includes('別の変更と重なりました'))).toBe(true);
  });

  it('INV-8 one change at a time, a read that left before it is dropped, and an unknown result is read again', async () => {
    const write = held();
    const staleRead = held();
    const slot = mount(createMeetingMinutesStorageExtension(), { reads: [staleRead.promise, AVAILABLE('変更後に読み直した本文')], writes: [write.promise] });
    // The first read is still in flight when the change starts.
    const first = choose(slot.root, 'native');
    const second = choose(slot.root, 'native');
    await settle();
    expect(slot.writes()).toHaveLength(1);
    expect(slot.statusLines.some((line) => line.message.includes('終わってからもう一度'))).toBe(true);
    // The read that left before the change answers with the state before it: it is dropped.
    staleRead.resolve(AVAILABLE('書き込み前の答え'));
    await settle();
    expect(slot.bodyRoot.children).toHaveLength(0);
    expect(slot.panel.state.sourceStatus).toBe('unconfirmed');
    // A transport failure with no status: the host may or may not have saved it.
    write.reject(new TypeError('network down'));
    await Promise.all([first, second]);
    await settle();
    expect(slot.statusLines.some((line) => line.message.includes('変更できたか確定していません'))).toBe(true);
    expect(slot.reads()).toBe(2);
    expect(slot.refreshes).toBe(1);
    expect(text(slot.bodyRoot)).toBe('変更後に読み直した本文');
  });
});
