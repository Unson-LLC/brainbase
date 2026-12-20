/*
 * Shape C W2-10: the minutes lineage slot (ui/meeting-minutes-lineage.js and its HTTP
 * extension) reads through ui/surface-cache.js, one cache per minutes version, and runs the
 * host's confirmation, adoption and candidate creation through ui/optimistic-action.js
 * (confirmed_only).  One named test per invariant (INV-1〜8).  INV-6 has no operation here
 * (no overlay layer) and is fixed as 該当操作なし.
 */
import { describe, expect, it } from 'vitest';
import {
  createMeetingMinutesLineageSurface,
  createMeetingMinutesLineageView,
  meetingMinutesLineageReferenceKey,
} from '../../ui/meeting-minutes-lineage.js';
import { createMeetingMinutesLineageExtension } from '../../ui/meeting-minutes-lineage-http.js';
import { SURFACE_INVALIDATION_CHANNEL } from '../../ui/surface-cache.js';
import { buttonNamed, collectText, FakeDocument, FakeElement, findAll, held, jsonResponse, settle, skeletons, storageWindow } from './surface-inv-harness.mjs';

const ORG_SCOPE = Object.freeze({ orgId: 'org-a', personId: 'person-1', sessionEpoch: 'epoch-7' });
const evidence = {
  meetingId: 'meeting-1',
  minutesId: 'minutes-1',
  versionId: 'v1',
  contentDigest: 'sha256:minutes-v1',
  locator: 'meeting-1/minutes-1/v1',
  provenance: { providerKind: 'brainbase.native', providerId: 'meeting-1/minutes-1', revision: 'v1', digest: 'sha256:minutes-v1' },
};
const candidate = (id, label, overrides = {}) => ({
  candidate: { id, kind: 'judgment', proposal: { judgment: label }, evidence },
  confirmationStatus: 'unconfirmed',
  adoptionStatus: 'not_adopted',
  executionStatus: 'unrecorded',
  resultStatus: 'unrecorded',
  reviewStatus: 'clear',
  ...overrides,
});
const PROJECTION = (...candidates) => ({ status: 'available', evidence, candidates, corrections: [] });
const documentRef = new FakeDocument();
const text = (node) => collectText(node);
const statuses = (root) => findAll(root, (node) => node.attributes?.['data-status']).map((node) => node.attributes['data-status']);
const staleNotice = (root) => findAll(root, (node) => node.attributes?.['data-surface-state'] === 'stale_error')[0];

/** A view whose loads answer in turn from `loads` (bodies, promises, or errors to throw). */
function mountView({ loads = [PROJECTION(candidate('c-1', '判断A'))], actions = {}, cache } = {}) {
  const root = new FakeElement('main');
  let calls = 0;
  const load = async () => {
    calls += 1;
    const next = loads.length > 1 ? loads.shift() : loads[0];
    const value = await next;
    if (value instanceof Error) throw value;
    return value;
  };
  const view = createMeetingMinutesLineageView({ root, load, actions, documentRef, cache });
  return { root, view, loads: () => calls };
}

const httpError = (status, message = `HTTP ${status}`, code = 'lineage_unavailable') => Object.assign(new Error(message), { status, code });

/** Mounts the HTTP extension into a version slot, as ui/meeting-minutes.js does. */
function mountExtension(extension, fetcher) {
  const root = new FakeElement('div');
  const view = extension.mount({
    root,
    document: documentRef,
    detail: { meeting: { meeting_id: 'meeting-1' } },
    documentRecord: { minutes_id: 'minutes-1', revision: 1 },
    version: { version_id: 'v1', body_digest: 'sha256:minutes-v1' },
    request: fetcher,
    setStatus: () => {},
  });
  return { root, view };
}

describe('the minutes lineage slot reads through the surface cache (W2-10)', () => {
  it('INV-1 reads under the org:person:sessionEpoch scope, one cache per exact minutes version', () => {
    expect(createMeetingMinutesLineageSurface().scopeKey).toBe('personal:owner:local');
    const surface = createMeetingMinutesLineageSurface(ORG_SCOPE);
    expect(surface.scopeKey).toBe('org-a:person-1:epoch-7');
    const key = meetingMinutesLineageReferenceKey(evidence);
    expect(surface.version(key)).toBe(surface.version(key));
    expect(surface.version(meetingMinutesLineageReferenceKey({ ...evidence, versionId: 'v2' }))).not.toBe(surface.version(key));
    surface.dispose();
  });

  it('INV-1 a 401 read ends the session: the projection is cleared and every version of the scope forgotten', async () => {
    const surface = createMeetingMinutesLineageSurface();
    const other = surface.version('other-version');
    const gen = other.begin();
    other.accept(gen, { data: PROJECTION(), isComplete: true });
    const { root, view } = mountView({ loads: [httpError(401, 'unauthorized')], cache: surface.version(meetingMinutesLineageReferenceKey(evidence)) });
    await view.refresh();
    expect(view.surfaceState).toBe('cleared');
    expect(text(root)).toContain('ログインの状態が変わったため');
    expect(other.read()).toMatchObject({ state: 'empty', isComplete: false });
  });

  it('INV-1 a sign-out in another tab clears the drawn projection at once, and a 401 action does too', async () => {
    const window = storageWindow();
    const surface = createMeetingMinutesLineageSurface(ORG_SCOPE, { window });
    const { root, view } = mountView({ cache: surface.version('v1') });
    await view.refresh();
    expect(text(root)).toContain('判断A');
    window.fromOtherTab(SURFACE_INVALIDATION_CHANNEL, { type: 'session-invalidated', scopeKey: 'org-a:person-1:epoch-7' });
    expect(text(root)).not.toContain('判断A');
    expect(text(root)).toContain('ログインの状態が変わった');

    const action = mountView({ actions: { confirmCandidate: async () => { throw httpError(401); } } });
    await action.view.refresh();
    await buttonNamed(action.root, '確認する').click();
    expect(action.view.surfaceState).toBe('cleared');
    expect(text(action.root)).not.toContain('判断A');
  });

  it('INV-2 a failed re-read keeps the last projection, said to be not the latest, until a complete success', async () => {
    const { root, view } = mountView({ loads: [PROJECTION(candidate('c-1', '判断A')), httpError(503, 'down', 'provider_unavailable'), PROJECTION(candidate('c-1', '判断A'))] });
    await view.refresh();
    expect(staleNotice(root)).toBeUndefined();
    await view.refresh();
    expect(view.surfaceState).toBe('stale_error');
    expect(view.state.status).toBe('available');
    expect(text(root)).toContain('判断A');
    expect(text(staleNotice(root))).toContain('最新ではありません');
    await view.refresh();
    expect(view.surfaceState).toBe('ready');
    expect(staleNotice(root)).toBeUndefined();
  });

  it('INV-2 the first read shows the common skeleton; the same version opened again shows its last read at once', async () => {
    const extension = createMeetingMinutesLineageExtension({ token: 'launch-token' });
    const gate = held();
    let reads = 0;
    const fetcher = async (path) => {
      if (!path.endsWith('/by-version')) throw new Error(`unexpected ${path}`);
      reads += 1;
      return reads === 1 ? PROJECTION(candidate('c-1', '判断A')) : gate.promise;
    };
    const first = mountExtension(extension, fetcher);
    expect(skeletons(first.root).length).toBeGreaterThan(0);
    await settle();
    expect(text(first.root)).toContain('判断A');
    const second = mountExtension(extension, fetcher);
    // Drawn from the cache before the re-read answers, with no skeleton.
    expect(text(second.root)).toContain('判断A');
    expect(skeletons(second.root)).toHaveLength(0);
    expect(extension.surface.version(meetingMinutesLineageReferenceKey(evidence)).read().state).toBe('revalidating');
    gate.resolve(PROJECTION(candidate('c-1', '判断A'), candidate('c-2', '判断B')));
    await settle();
    expect(text(second.root)).toContain('判断B');
    extension.surface.dispose();
  });

  it('INV-3 a streamed partial projection is not drawn as complete and not used as the list of candidates', () => {
    const surface = createMeetingMinutesLineageSurface();
    const cache = surface.version('v1');
    const gen = cache.begin();
    cache.accept(gen, { data: PROJECTION(), isComplete: false });
    const { root, view } = mountView({ cache });
    expect(cache.read()).toMatchObject({ state: 'partial_streaming', isComplete: false });
    expect(view.state.status).not.toBe('available');
    expect(text(root)).not.toContain('候補はありません');
    expect(skeletons(root).length).toBeGreaterThan(0);
    surface.dispose();
  });

  it('INV-4 an older read answering after a newer one is dropped, and a read in flight when leaving is not drawn', async () => {
    const older = held();
    const newer = held();
    const { root, view } = mountView({ loads: [older.promise, newer.promise] });
    const first = view.refresh();
    const second = view.refresh();
    newer.resolve(PROJECTION(candidate('c-new', '新しい読み取り')));
    await second;
    older.resolve(PROJECTION(candidate('c-old', '古い読み取り')));
    await first;
    expect(text(root)).toContain('新しい読み取り');
    expect(text(root)).not.toContain('古い読み取り');

    const late = held();
    const left = mountView({ loads: [late.promise] });
    const reading = left.view.refresh();
    left.view.detach();
    late.resolve(PROJECTION(candidate('c-late', '離れた後の答え')));
    await reading;
    left.view.attach({ revalidate: false });
    expect(text(left.root)).not.toContain('離れた後の答え');
  });

  it('INV-5 confirmation and adoption are confirmed_only: nothing is shown as done before the host answers', async () => {
    const gate = held();
    let confirmed = false;
    const { root, view } = mountView({
      loads: [PROJECTION(candidate('c-1', '判断A'))],
      actions: { confirmCandidate: () => gate.promise.then(() => { confirmed = true; }) },
    });
    await view.refresh();
    const clicking = buttonNamed(root, '確認する').click();
    await settle();
    expect(statuses(root)).toContain('unconfirmed');
    expect(statuses(root)).not.toContain('confirmed');
    gate.resolve();
    await clicking;
    expect(confirmed).toBe(true);
  });

  it('INV-6 該当操作なし: no overlay layer; a pending action never rewrites the read projection or its evidence digest', async () => {
    const gate = held();
    const { root, view } = mountView({ actions: { adoptJudgment: () => gate.promise } , loads: [PROJECTION(candidate('c-1', '判断A', { confirmationStatus: 'confirmed' }))] });
    await view.refresh();
    const before = structuredClone(view.cache.read().data);
    const clicking = buttonNamed(root, '判断として採用').click();
    await settle();
    expect(view.cache.read().data).toEqual(before);
    expect(view.cache.read().data.evidence.contentDigest).toBe('sha256:minutes-v1');
    gate.resolve();
    await clicking;
  });

  it('INV-7 a 409 reads the projection again; another refusal keeps the confirmed projection without a re-read', async () => {
    const conflict = mountView({
      loads: [PROJECTION(candidate('c-1', '判断A', { confirmationStatus: 'confirmed' })), PROJECTION(candidate('c-1', '判断A', { confirmationStatus: 'confirmed', adoptionStatus: 'adopted' }))],
      actions: { adoptJudgment: async () => { throw httpError(409, '別の操作と重なりました', 'conflict'); } },
    });
    await conflict.view.refresh();
    await buttonNamed(conflict.root, '判断として採用').click();
    expect(conflict.loads()).toBe(2);
    expect(text(conflict.root)).toContain('別の操作と重なりました');
    expect(statuses(conflict.root)).toContain('adopted');

    const refused = mountView({ actions: { confirmCandidate: async () => { throw httpError(422, '確認できない候補です', 'invalid'); } } });
    await refused.view.refresh();
    await buttonNamed(refused.root, '確認する').click();
    expect(refused.loads()).toBe(1);
    expect(text(refused.root)).toContain('確認できない候補です');
    expect(statuses(refused.root)).toContain('unconfirmed');
  });

  it('INV-8 one action at a time, a read that left before it is dropped, and an unknown result is read again', async () => {
    const write = held();
    const staleRead = held();
    let calls = 0;
    const { root, view, loads } = mountView({
      loads: [PROJECTION(candidate('c-1', '判断A')), staleRead.promise, PROJECTION(candidate('c-1', '判断A', { confirmationStatus: 'confirmed' }))],
      actions: { confirmCandidate: () => { calls += 1; return write.promise; } },
    });
    await view.refresh();
    const reading = view.refresh();
    const first = buttonNamed(root, '確認する').click();
    const second = buttonNamed(root, '確認する').click();
    await settle();
    expect(calls).toBe(1);
    expect(text(root)).toContain('別の操作を保存しています');
    staleRead.resolve(PROJECTION(candidate('c-1', '書き込み前の答え')));
    await reading;
    expect(text(root)).not.toContain('書き込み前の答え');
    // A transport failure with no status: the host may or may not have saved it.
    write.reject(new TypeError('network down'));
    await Promise.all([first, second]);
    await settle();
    expect(loads()).toBe(3);
    expect(text(root)).toContain('保存できたか確定していません');
    expect(statuses(root)).toContain('confirmed');
  });

  it.each([
    ['5xx', () => jsonResponse(504, { error: { message: 'gateway timeout' } })],
    ['timeout', () => { throw Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' }); }],
    ['409', () => jsonResponse(409, { error: { message: '別の操作と重なりました', code: 'conflict' } })],
  ])('INV-8 candidate creation with an unknown result (%s) reads the projection again and the notice stays in the redrawn slot', async (_label, answer) => {
    const requests = [];
    const fetcher = async (path, init = {}) => {
      requests.push({ path, method: init.method });
      if (path.endsWith('/by-version')) return jsonResponse(200, PROJECTION());
      if (path.endsWith('/candidates')) return answer();
      throw new Error(`unexpected ${path}`);
    };
    const extension = createMeetingMinutesLineageExtension({ fetcher });
    const { root, view } = mountExtension(extension, fetcher);
    await settle();
    const form = findAll(root, (node) => node.tagName === 'FORM')[0];
    const title = findAll(form, (node) => node.tagName === 'LABEL' && text(node).startsWith('Task名'))[0].children.find((node) => node.tagName === 'INPUT');
    title.value = '資料を確認する';
    await form.dispatch('submit');
    await settle();
    expect(requests.filter((request) => request.path.endsWith('/candidates'))).toHaveLength(1);
    expect(requests.filter((request) => request.path.endsWith('/by-version'))).toHaveLength(2);
    // The re-read redrew the slot: the submitted form is gone, and the notice is in what is shown now.
    const currentForm = findAll(root, (node) => node.tagName === 'FORM')[0];
    expect(currentForm).not.toBe(form);
    const notice = () => findAll(root, (node) => node.attributes?.['data-lineage-action-status'] === 'error')[0];
    expect(text(notice())).toContain('保存できたか確定していません');
    // Another plain re-read does not settle it; closing it does.
    await view.refresh();
    expect(text(notice())).toContain('保存できたか確定していません');
    await buttonNamed(notice(), '閉じる').click();
    expect(notice()).toBeUndefined();
    extension.surface.dispose();
  });
});
