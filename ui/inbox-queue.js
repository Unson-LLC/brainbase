/*
 * 受信箱を「待たせている順」に出す形 (docs/specs/inbox-queue.md).
 *
 * An opt-in presentation next to createInboxUI: the same port and items, one list
 * ordered by who is kept waiting, the material of one row in a sheet over the list,
 * and an action that can be taken back until it is sent.  createInboxUI keeps its
 * own layouts; nothing here changes them.
 *
 * What is never done silently: a press that has not been sent is either sent on
 * this screen or reported as not sent.  Leaving the screen does not send it.
 */
import {
  activeInboxDisposition,
  inboxDueLabel,
  inboxLaterChoices,
  inboxReasonText,
  inboxRelativeTime,
  inboxShortTime,
} from './inbox.js';
import {
  makeWorkspaceElement as el,
  workspaceButton,
  workspaceDetailDrawer,
  workspaceErrorCard,
  workspaceNotice,
  workspaceSkeleton,
  workspaceTabStrip,
} from './workspace-kit.js?capability=workspace-skeleton-v1';

export const INBOX_QUEUE_UI_CONTRACT_VERSION = 'brainbase.inbox-queue-ui.v1';

/** The sections of 対応待ち, most waited-for first. */
export const INBOX_QUEUE_SECTIONS = Object.freeze([
  Object.freeze({ id: 'blocking', label: 'AIが止まっている' }),
  Object.freeze({ id: 'due', label: '期限がある' }),
  Object.freeze({ id: 'calm', label: '期限なし' }),
]);

const PRIORITY_RANKS = Object.freeze({ urgent: 3, high: 2, medium: 1, low: 0 });
const PRIORITY_LABELS = Object.freeze({ urgent: '優先度 緊急', high: '優先度 高' });

const KIND_LABELS = Object.freeze({
  agent_connection_requests: '申請',
  agent_questions: '質問',
  waiting_task: '自分待ち',
  meeting_triage: '会議',
  memory_candidates: '記憶',
  assigned_task: '新着',
  routine_task_approvals: 'ルーティン',
});

export const INBOX_DRAFTS_KEY = 'brainbase.inbox.drafts.v1';
const DRAFT_KEPT_MS = 30 * 86_400_000;
const DAY_MS = 86_400_000;
/** The results that say what happened; any other leaves it unknown. */
const KNOWN_FAILURES = Object.freeze(['unavailable', 'cancelled', 'conflict', 'partial']);
let queueInstance = 0;

const textOf = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const normalizePriority = (value) => {
  const key = textOf(value)?.toLowerCase();
  return key && Object.hasOwn(PRIORITY_RANKS, key) ? key : null;
};
const priorityRank = (item) => {
  const key = normalizePriority(item?.priority);
  return key === null ? PRIORITY_RANKS.medium : PRIORITY_RANKS[key];
};
const priorityLabel = (item) => {
  const key = normalizePriority(item?.priority);
  return key ? PRIORITY_LABELS[key] ?? null : null;
};
const timeOf = (value) => {
  const time = value ? new Date(value).getTime() : Number.NaN;
  return Number.isNaN(time) ? null : time;
};
const failed = (error) => ({ status: 'unknown', reason: textOf(error?.message) ?? 'request_failed' });
const sourceProblem = (source) => !['ok', 'not_collected'].includes(source.status);

/** A new task is only to be seen, so it goes to お知らせ; everything else asks for a decision. */
const isNotice = (entry) => entry.group === 'task';

function readable(result) {
  const kinds = new Set((result?.sources ?? []).filter((source) => source.status === 'ok').map((source) => source.kind));
  return (Array.isArray(result?.items) ? result.items : []).filter((item) => kinds.has(item.kind));
}

function dispositionsOf(result) {
  return new Map((Array.isArray(result?.dispositions) ? result.dispositions : [])
    .filter((entry) => textOf(entry?.itemId)).map((entry) => [entry.itemId, entry]));
}

/**
 * Where a row is shown.  Only あとで takes an undecided row off the list; a row that was
 * hidden as 対応済 by another layout is still undecided, so it comes back here.  A notice
 * that was opened has been seen.
 */
function placeOf(item, dispositions, now) {
  const state = activeInboxDisposition(item, dispositions, now)?.state;
  if (state === 'later') return 'later';
  if (isNotice(item)) return state === 'cleared' ? null : 'notices';
  return 'waiting';
}

/** 対応待ち for the left menu: one per row the person has to decide, the same rows the list shows. */
export function countInboxQueue(result, now = new Date()) {
  if (result?.status !== 'ok') return { count: null, unreadable: [] };
  const dispositions = dispositionsOf(result);
  return {
    count: readable(result).filter((item) => placeOf(item, dispositions, now) === 'waiting').length,
    unreadable: (result.sources ?? []).filter((source) => source.status === 'unavailable' && !isNotice(source)).map((source) => source.label),
  };
}

/** Rows by section: stopped AI, then due date, then no deadline; highest priority first, then longest wait. */
export function sortInboxQueue(items) {
  const oldest = (left, right) => (timeOf(left.waitingSince ?? left.receivedAt) ?? Number.POSITIVE_INFINITY)
    - (timeOf(right.waitingSince ?? right.receivedAt) ?? Number.POSITIVE_INFINITY) || 0;
  const byPriority = (left, right) => priorityRank(right) - priorityRank(left);
  const sectionOf = (item) => (item.blocking === true ? 'blocking' : timeOf(item.dueAt) !== null ? 'due' : 'calm');
  return INBOX_QUEUE_SECTIONS.map((section) => ({
    ...section,
    items: items.filter((item) => sectionOf(item) === section.id)
      .sort((left, right) => byPriority(left, right)
        || (section.id === 'due' ? timeOf(left.dueAt) - timeOf(right.dueAt) : 0)
        || oldest(left, right)),
  })).filter((section) => section.items.length > 0);
}

/**
 * What was written and what was pressed but not sent, kept in this browser per person.
 * Without a storage it lasts as long as the page.
 */
export function createLocalInboxDrafts(storage, { personId = null, key = INBOX_DRAFTS_KEY, now = () => new Date() } = {}) {
  const storageKey = textOf(personId) ? `${key}:${personId}` : key;
  let memory = [];
  // A storage that refuses a write is not read again: it would give back older text.
  let stored = typeof storage?.getItem === 'function' && typeof storage.setItem === 'function';
  const read = () => {
    if (stored) {
      try {
        const value = JSON.parse(storage.getItem(storageKey) ?? '[]');
        memory = Array.isArray(value) ? value : [];
      } catch { memory = []; }
    }
    return memory.filter((entry) => textOf(entry?.itemId) && now().getTime() - (timeOf(entry.at) ?? 0) < DRAFT_KEPT_MS);
  };
  const write = (entries) => {
    memory = entries;
    if (!stored) return;
    try { storage.setItem(storageKey, JSON.stringify(entries)); } catch { stored = false; }
  };
  return Object.freeze({
    list: read,
    get: (itemId) => read().find((entry) => entry.itemId === itemId) ?? null,
    set(itemId, change) {
      const entries = read();
      const next = { values: {}, unsent: null, ...entries.find((entry) => entry.itemId === itemId), ...change, itemId, at: now().toISOString() };
      const others = entries.filter((entry) => entry.itemId !== itemId);
      const written = Object.values(next.values ?? {}).some((value) => textOf(value));
      write(written || next.unsent ? [...others, next] : others);
    },
    remove: (itemId) => write(read().filter((entry) => entry.itemId !== itemId)),
  });
}

export function createInboxQueueUI({
  root,
  document: explicitDocument,
  port,
  drafts = createLocalInboxDrafts(null),
  route: initialRoute = {},
  onRouteChange,
  onNavigate,
  onCount,
  onUnsent,
  now = () => new Date(),
  undoWindowMs = 8000,
  resultShownMs = 6000,
  hasBottomControl = false,
  timers = { set: (fn, ms) => globalThis.setTimeout(fn, ms), clear: (id) => globalThis.clearTimeout(id) },
  waitingLabel: waitingLabelOption,
} = {}) {
  if (!root) throw new TypeError('root is required');
  if (typeof port?.readInbox !== 'function' || typeof port.setDisposition !== 'function') throw new TypeError('port is required');
  const doc = explicitDocument ?? globalThis.document;
  if (typeof doc?.createElement !== 'function') throw new Error('document_unavailable');
  const view = doc.defaultView ?? globalThis;
  const id = `bb-inbox-queue-${++queueInstance}`;
  const waitingLabel = typeof waitingLabelOption === 'string' && waitingLabelOption.trim() ? waitingLabelOption.trim() : '対応待ち';

  const tabOf = (route) => (route?.tab === 'notices' ? 'notices' : route?.view === 'later' ? 'later' : 'waiting');
  const state = {
    uncollectedHelpOpen: false,
    tab: tabOf(initialRoute),
    phase: 'idle',
    result: null,
    reason: null,
    dispositions: new Map(),
    // item id -> { item, action, input, timer, sending }: pressed, and not known to be done yet.
    pending: new Map(),
    // Done here, but still in the rows until they are read again.
    done: new Set(),
    notices: [],
    resultLine: null,
    // The sheet: { item, material, confirming, later }.
    open: null,
    destroyed: false,
  };
  let generation = 0;
  let resultTimer = null;
  let checkedDrafts = false;
  let lastCount = null;
  const announcer = el(doc, 'p', { className: 'bb-ws-visually-hidden', attrs: { role: 'status', 'aria-live': 'polite' } });
  const body = el(doc, 'div', { className: `bb-inbox is-queue${hasBottomControl ? ' has-bottom-control' : ''}`, attrs: { 'data-contract-version': INBOX_QUEUE_UI_CONTRACT_VERSION } });
  root.replaceChildren(body, announcer);
  let drawer = null;

  // ---- reading -------------------------------------------------------------------

  function places() {
    const shown = { waiting: [], notices: [], later: [] };
    for (const item of readable(state.result)) {
      if (state.pending.has(item.id) || state.done.has(item.id)) continue;
      const place = placeOf(item, state.dispositions, now());
      if (place) shown[place].push(item);
    }
    return shown;
  }

  const findItem = (itemId) => readable(state.result).find((item) => item.id === itemId) ?? null;

  function reportCount(said = null) {
    const counted = state.result
      ? { count: places().waiting.length, unreadable: countInboxQueue(state.result, now()).unreadable }
      : { count: null, unreadable: [] };
    onCount?.(counted);
    const changed = lastCount !== null && counted.count !== null && counted.count !== lastCount;
    const words = [said, counted.count !== null && (said || changed) ? `${waitingLabel} ${counted.count}件` : null].filter(Boolean);
    if (words.length) announcer.textContent = words.join('。');
    if (counted.count !== null) lastCount = counted.count;
  }

  async function load() {
    if (state.destroyed) return;
    const current = ++generation;
    state.phase = 'loading';
    render();
    let result;
    try { result = await port.readInbox(); } catch (error) { result = failed(error); }
    if (current !== generation || state.destroyed) return;
    if (result?.status === 'ok' && Array.isArray(result.sources) && Array.isArray(result.items)) {
      state.result = result;
      state.dispositions = dispositionsOf(result);
      state.phase = 'ready';
      state.done.clear();
      dropStalePending();
      dropStaleSheet();
      if (!checkedDrafts) { checkedDrafts = true; reportLeftBehind(); }
    } else {
      state.result = null;
      state.phase = 'error';
      state.reason = result?.reason ?? 'response_invalid';
    }
    render();
    reportCount();
  }

  /** Whether the read answers for this row's kind: a kind that could not be read says nothing about it. */
  const kindWasRead = (kind) => (state.result?.sources ?? []).some((source) => source.kind === kind && source.status === 'ok');

  /** A press waits for the row the person read. If that row changed or went away, it is not sent. */
  function dropStalePending() {
    for (const entry of [...state.pending.values()]) {
      if (entry.sending || !kindWasRead(entry.item.kind)) continue;
      const item = findItem(entry.item.id);
      if (item && (item.revision ?? null) === (entry.item.revision ?? null)) continue;
      takeBack(entry);
      tell(entry.item, `「${entry.action.label}」は送っていません。${item ? '内容が変わりました。' : 'ほかで決まったか、なくなりました。'}`, entry.input.values);
    }
  }

  /** The sheet shows the row as it was read; a decision is never taken on an older one. */
  function dropStaleSheet() {
    const item = state.open?.item;
    if (!item || !kindWasRead(item.kind)) return;
    const latest = findItem(item.id);
    if (latest && (latest.revision ?? null) === (item.revision ?? null)) return;
    closeSheet({ restoreFocus: false });
    tell(item, latest ? '内容が変わったので閉じました。開き直して確かめてください。' : 'ほかで決まったか、なくなりました。', drafts.get(item.id)?.values);
  }

  /** What an earlier visit pressed and did not finish sending. */
  function reportLeftBehind() {
    for (const entry of drafts.list()) {
      const unsent = entry.unsent;
      if (!unsent || (!['left', 'left_sending', 'left_failed'].includes(unsent.state) && (timeOf(unsent.until) ?? 0) > now().getTime())) continue;
      const item = findItem(entry.itemId);
      const gone = !item && kindWasRead(unsent.kind);
      const wasSending = ['sending', 'left_sending'].includes(unsent.state);
      const words = unsent.state === 'left_failed'
        ? `${unsent.message}${gone ? `この件は、${waitingLabel}から外れています。` : ''}`
        : wasSending
        ? `「${unsent.label}」を送った結果を確かめられていません。${gone ? `${waitingLabel}からは外れています。` : item ? `まだ${waitingLabel}にあります。` : ''}`
        : `「${unsent.label}」は、送る前に画面を離れたので送っていません。${gone ? `この件は、${waitingLabel}から外れています。` : ''}`;
      tell(item ?? { id: entry.itemId, title: unsent.title }, words, gone ? entry.values : null);
      if (gone) drafts.remove(entry.itemId);
      else drafts.set(entry.itemId, { unsent: null });
    }
  }

  // ---- telling -------------------------------------------------------------------

  /** A message that stays until it is closed or the row is acted on again. */
  function tell(item, text, values = null) {
    const written = Object.values(values ?? {}).filter(textOf);
    state.notices = [...state.notices.filter((notice) => notice.itemId !== item.id), {
      itemId: item.id, title: item.title, text, written: findItem(item.id) ? [] : written,
    }];
  }

  function showResult(text) {
    state.resultLine = text;
    if (resultTimer !== null) timers.clear(resultTimer);
    resultTimer = timers.set(() => { resultTimer = null; state.resultLine = null; if (!state.destroyed) render(); }, resultShownMs);
  }

  // ---- deciding ------------------------------------------------------------------

  const unsentRecord = (entry, stateName) => ({
    state: stateName, actionId: entry.action.id, label: entry.action.label, title: entry.item.title, kind: entry.item.kind,
    // Another tab must not report a press that is still being handled here.
    until: new Date(now().getTime() + undoWindowMs + 60_000).toISOString(),
  });

  function onBeforeUnload(event) {
    event.preventDefault();
    event.returnValue = '';
  }

  /** The browser asks before closing only while something is not settled. */
  function guardLeaving() {
    view.removeEventListener?.('beforeunload', onBeforeUnload);
    if (state.pending.size > 0 && !state.destroyed) view.addEventListener?.('beforeunload', onBeforeUnload);
  }

  function takeBack(entry) {
    if (entry.timer !== null) timers.clear(entry.timer);
    state.pending.delete(entry.item.id);
    drafts.set(entry.item.id, { unsent: null });
    guardLeaving();
  }

  function press(item, action, material) {
    if (state.pending.has(item.id)) return;
    const values = valuesFor(item, action);
    const entry = { item, action, input: { values, material: material ?? null }, timer: null, sending: false };
    state.pending.set(item.id, entry);
    state.notices = state.notices.filter((notice) => notice.itemId !== item.id);
    state.resultLine = null;
    drafts.set(item.id, { unsent: unsentRecord(entry, 'waiting') });
    entry.timer = timers.set(() => { entry.timer = null; void send(entry); }, undoWindowMs);
    guardLeaving();
    closeSheet({ restoreFocus: false });
    render();
    reportCount(`${action.pendingLabel ?? action.label}。まもなく送信`);
    focusKey(`undo-${item.id}`);
  }

  function failureText(action, result) {
    const lead = {
      unavailable: `「${action.label}」は送れませんでした。`,
      cancelled: `「${action.label}」は送っていません。`,
      conflict: `「${action.label}」は送れませんでした。`,
      partial: '',
    }[result?.status] ?? `「${action.label}」を送れたか確かめられませんでした。`;
    return `${lead}${textOf(result?.message) ?? `理由: ${inboxReasonText(result?.reason ?? 'response_invalid')}。`}`;
  }

  async function send(entry) {
    const { item, action, input } = entry;
    if (state.destroyed || state.pending.get(item.id) !== entry) return;
    if (view.navigator?.onLine === false) {
      takeBack(entry);
      tell(item, `「${action.label}」は送っていません。インターネットにつながっていません。`, input.values);
      render(); reportCount();
      return;
    }
    entry.sending = true;
    drafts.set(item.id, { unsent: unsentRecord(entry, 'sending') });
    render();
    let result;
    try { result = await port.runAction(item.id, action.id, input); } catch (error) { result = failed(error); }
    // Whatever the answer, it belongs to this press: the record goes even when the screen is gone.
    const ok = result?.status === 'ok';
    if (ok) drafts.remove(item.id);
    else if (!state.destroyed) drafts.set(item.id, { unsent: null });
    if (state.destroyed) {
      // The answer came after the person left: the next visit says it. A newer press keeps its own record.
      const kept = drafts.get(item.id)?.unsent;
      if (!ok && KNOWN_FAILURES.includes(result?.status) && kept?.state === 'left_sending' && kept.until === entry.until) {
        drafts.set(item.id, { unsent: { ...kept, state: 'left_failed', message: failureText(action, result) } });
      }
      if (!ok) onUnsent?.([{ itemId: item.id, title: item.title, label: action.label, state: ['unavailable', 'cancelled'].includes(result?.status) ? 'not_sent' : 'unknown' }]);
      return;
    }
    state.pending.delete(item.id);
    guardLeaving();
    if (ok) {
      state.done.add(item.id);
      const said = textOf(result.message) ?? textOf(action.doneLabel) ?? `「${action.label}」を送りました`;
      showResult(said);
      render();
      reportCount(said);
      await load();
      return;
    }
    // Read again first: whether the row is still there is part of what to say.
    const definite = ['unavailable', 'cancelled'].includes(result?.status);
    if (!definite) await load();
    if (state.destroyed) return;
    tell(item, `${failureText(action, result)}${!definite && !findItem(item.id) && kindWasRead(item.kind) ? `この件は、${waitingLabel}から外れています。` : ''}`, input.values);
    render();
    reportCount();
  }

  function undo(entry) {
    if (entry.sending) return;
    takeBack(entry);
    render();
    reportCount('元に戻しました');
    focusKey(`row-${entry.item.id}`);
  }

  /** The screen goes away with presses not sent: none is sent, and each is reported. */
  function leave() {
    const left = [];
    for (const entry of [...state.pending.values()]) {
      if (entry.sending) {
        const unsent = unsentRecord(entry, 'left_sending');
        entry.until = unsent.until;
        drafts.set(entry.item.id, { unsent });
        continue;
      }
      takeBack(entry);
      drafts.set(entry.item.id, { unsent: unsentRecord(entry, 'left') });
      left.push({ itemId: entry.item.id, title: entry.item.title, label: entry.action.label, state: 'not_sent' });
    }
    return left;
  }

  function onPageHide() {
    // The page may come back from the browser's cache, so it must read as not sent there too.
    for (const { itemId, title, label } of leave()) {
      tell(findItem(itemId) ?? { id: itemId, title }, `「${label}」は、送る前に画面を離れたので送っていません。`);
    }
    render();
  }
  view.addEventListener?.('pagehide', onPageHide);

  // ---- あとで --------------------------------------------------------------------

  async function setDisposition(item, change, said, failure) {
    const previous = state.dispositions.get(item.id) ?? null;
    const put = (entry) => (entry ? state.dispositions.set(item.id, entry) : state.dispositions.delete(item.id));
    put(change.state === 'open' ? null : { itemId: item.id, revision: item.revision ?? null, ...change, at: now().toISOString() });
    let result;
    try { result = await port.setDisposition(item.id, { revision: item.revision ?? null, ...change }); } catch (error) { result = failed(error); }
    if (state.destroyed) return false;
    const ok = result?.status === 'ok';
    if (ok) { if (said) showResult(said); }
    else { put(previous); tell(item, `${failure}。理由: ${inboxReasonText(result?.reason ?? 'response_invalid')}。`); }
    render();
    reportCount(ok ? said : null);
    return ok;
  }

  // ---- the sheet -----------------------------------------------------------------

  const actionsOf = (open) => {
    const list = open.material.phase === 'ok' && Array.isArray(open.material.value.actions) ? open.material.value.actions : open.item.actions;
    return (Array.isArray(list) ? list : []).filter((action) => textOf(action?.id) && textOf(action?.label) && (action.link === true || typeof port.runAction === 'function'));
  };
  const fieldsOf = (action) => (Array.isArray(action.fields) ? action.fields : []).filter((field) => textOf(field?.id) && textOf(field?.label));

  function valueOf(item, field) {
    const value = drafts.get(item.id)?.values?.[field.id];
    if (typeof value !== 'string') return '';
    // A choice that is no longer offered is not a choice.
    return Array.isArray(field.options) && !field.options.some((option) => option.value === value) ? '' : value;
  }
  const valuesFor = (item, action) => Object.fromEntries(fieldsOf(action).map((field) => [field.id, valueOf(item, field)]));
  const isFilled = (item, action) => fieldsOf(action).every((field) => field.required === false || textOf(valueOf(item, field)));

  function closeSheet({ restoreFocus = true } = {}) {
    if (!state.open) return;
    if (restoreFocus) drawer.close();
    else drawer.close({ restoreFocus: false, immediate: true });
  }

  function openSheet(item) {
    if (!drawer) {
      drawer = workspaceDetailDrawer(doc, {
        title: item.title,
        opener: () => findKey(`row-${drawer.itemId}`),
        onClose: () => { state.open = null; },
      });
      drawer.dialog.classList.add('bb-inbox-sheet');
    }
    drawer.itemId = item.id;
    drawer.setTitle(item.title);
    state.open = { item, material: { phase: 'none' }, confirming: null, later: false };
    void readMaterial();
    renderSheet();
    drawer.open();
  }

  async function readMaterial() {
    const open = state.open;
    if (open.item.material !== true || typeof port.readMaterial !== 'function') return;
    open.material = { phase: 'loading' };
    let result;
    try { result = await port.readMaterial(open.item.id); } catch (error) { result = failed(error); }
    if (state.open !== open) return;
    open.material = result?.status === 'ok' ? { phase: 'ok', value: result }
      : { phase: 'unavailable', text: textOf(result?.message) ?? `理由: ${inboxReasonText(result?.reason ?? 'response_invalid')}。` };
    renderSheet();
  }

  function renderField(item, field, refresh) {
    const fieldId = `${id}-field-${field.id}`;
    const wrap = el(doc, field.type === 'radio' ? 'fieldset' : 'div', { className: 'bb-inbox-field' });
    const save = (value) => {
      drafts.set(item.id, { values: { ...drafts.get(item.id)?.values, [field.id]: value } });
      refresh();
    };
    const current = valueOf(item, field);
    if (field.type === 'radio') {
      wrap.append(el(doc, 'legend', { text: field.label }));
      for (const option of field.options ?? []) {
        const label = el(doc, 'label');
        const input = el(doc, 'input', { attrs: { type: 'radio', name: fieldId, value: option.value, checked: option.value === current } });
        input.addEventListener('change', () => save(option.value));
        label.append(input, el(doc, 'span', { text: option.label }));
        wrap.append(label);
      }
      return wrap;
    }
    wrap.append(el(doc, 'label', { text: field.label, attrs: { for: fieldId } }));
    if (field.type === 'choice') {
      const select = el(doc, 'select', { attrs: { id: fieldId, 'data-key': `field-${field.id}` } });
      select.append(el(doc, 'option', { text: field.placeholder ?? '選んでください', attrs: { value: '' } }));
      const groups = new Map();
      for (const option of field.options ?? []) {
        let parent = select;
        if (textOf(option.group)) {
          parent = groups.get(option.group);
          if (!parent) { parent = el(doc, 'optgroup', { attrs: { label: option.group } }); groups.set(option.group, parent); select.append(parent); }
        }
        parent.append(el(doc, 'option', { text: option.label, attrs: { value: option.value, selected: option.value === current } }));
      }
      const hint = el(doc, 'p', { className: 'bb-inbox-sheet-note', attrs: { role: 'status' } });
      const showHint = (value) => { hint.textContent = field.options?.find((option) => option.value === value)?.hint ?? ''; };
      select.addEventListener('change', () => { save(select.value); showHint(select.value); });
      showHint(current);
      wrap.append(select, hint);
      return wrap;
    }
    const area = el(doc, 'textarea', { attrs: { id: fieldId, 'data-key': `field-${field.id}`, rows: 4, maxlength: field.maxLength, placeholder: field.placeholder } });
    area.value = current;
    // Only the buttons follow the text: drawing the field again would break an IME composition.
    area.addEventListener('input', () => save(area.value));
    wrap.append(area);
    return wrap;
  }

  function renderSheet() {
    const open = state.open;
    if (!open) return;
    const { item, material } = open;
    const parts = [el(doc, 'h3', { className: 'bb-inbox-sheet-title', text: item.title }), renderMeta(item)];
    const facts = (material.phase === 'ok' && Array.isArray(material.value.facts) ? material.value.facts : Array.isArray(item.facts) ? item.facts : [])
      .filter((fact) => textOf(fact?.label) && textOf(fact?.value));
    if (facts.length) {
      const list = el(doc, 'dl', { className: 'bb-inbox-sheet-facts' });
      for (const fact of facts) list.append(el(doc, 'dt', { text: fact.label }), el(doc, 'dd', { text: fact.value }));
      parts.push(list);
    }
    const lead = textOf(material.value?.detail) ?? textOf(item.detail);
    if (lead) parts.push(el(doc, 'p', { className: 'bb-inbox-sheet-lead', text: lead }));
    const buttons = el(doc, 'div', { className: 'bb-inbox-sheet-actions' });
    if (material.phase === 'loading') parts.push(workspaceSkeleton(doc, { variant: 'rows', ariaLabel: '内容を読み込み中' }));
    if (material.phase === 'unavailable') {
      parts.push(workspaceNotice(doc, { label: '内容を読めませんでした', text: material.text, tone: 'warning', role: 'alert' }));
      buttons.append(workspaceButton(doc, { text: 'もう一度読む', variant: 'primary', onClick: () => { void readMaterial(); renderSheet(); } }));
    }
    const settled = !['loading', 'unavailable'].includes(material.phase);
    const actions = actionsOf(open).filter((action) => settled || action.link === true);
    const confirming = actions.find((action) => action.id === open.confirming);
    const gates = [];
    const refresh = () => gates.forEach(([button, action]) => { button.disabled = !isFilled(item, action); });
    const run = (action) => press(item, action, material.phase === 'ok' ? material.value : null);

    if (confirming) {
      const band = el(doc, 'div', { className: 'bb-inbox-confirm', attrs: { role: 'group', 'aria-label': `${confirming.label}の確認` } });
      const choices = el(doc, 'div', { className: 'bb-inbox-sheet-actions' });
      choices.append(
        workspaceButton(doc, { text: confirming.confirmLabel ?? confirming.label, variant: confirming.tone === 'danger' ? 'danger' : 'primary', attrs: { 'data-key': 'confirm' }, onClick: () => run(confirming) }),
        workspaceButton(doc, { text: 'やめる', onClick: () => { open.confirming = null; renderSheet(); focusKey(`action-${confirming.id}`); } }),
      );
      band.append(el(doc, 'p', { className: 'bb-inbox-confirm-text', text: confirming.confirm }), choices);
      parts.push(band);
    } else {
      for (const action of actions) for (const field of fieldsOf(action)) parts.push(renderField(item, field, refresh));
      const note = textOf(material.value?.note) ?? textOf(item.note);
      if (note && settled) parts.push(el(doc, 'p', { className: 'bb-inbox-sheet-note', text: note }));
      for (const action of actions) {
        const button = workspaceButton(doc, {
          text: action.link === true ? `${action.label} →` : action.label,
          variant: action.tone === 'primary' ? 'primary' : action.tone === 'danger' ? 'danger' : 'default',
          attrs: { 'data-key': `action-${action.id}` },
          onClick: () => {
            if (action.link === true) { void follow(item, action); return; }
            if (!isFilled(item, action)) return;
            if (!textOf(action.confirm)) { run(action); return; }
            open.confirming = action.id; open.later = false;
            renderSheet(); focusKey('confirm');
          },
        });
        if (action.link !== true) gates.push([button, action]);
        buttons.append(button);
      }
      refresh();
      buttons.append(workspaceButton(doc, {
        text: 'あとで', attrs: { 'data-key': 'later', 'aria-expanded': String(open.later) },
        onClick: () => { open.later = !open.later; renderSheet(); focusKey('later'); },
      }));
      parts.push(buttons);
      if (open.later) {
        const menu = el(doc, 'div', { className: 'bb-inbox-sheet-actions', attrs: { role: 'group', 'aria-label': 'いつまであとでにするか' } });
        // A row that lapses is not put off past its end: it would be gone when it came back.
        const limit = timeOf(item.expiresAt) ?? Number.POSITIVE_INFINITY;
        const choices = inboxLaterChoices(now()).filter((choice) => choice.until.getTime() < limit);
        if (!choices.length) menu.append(el(doc, 'p', { className: 'bb-inbox-sheet-note', attrs: { role: 'status' }, text: '期限が近いので、あとでにできません' }));
        for (const choice of choices) {
          menu.append(workspaceButton(doc, { text: choice.label, onClick: () => {
            closeSheet({ restoreFocus: false });
            void setDisposition(item, { state: 'later', until: choice.until.toISOString() }, 'あとでに移しました', 'あとでにできませんでした')
              .then(() => focusKey(`tab-${state.tab}`));
          } }));
        }
        parts.push(menu);
      }
    }
    drawer.setContent(...parts);
  }

  async function follow(item, action) {
    const href = textOf(action.href) ?? textOf(item.href);
    if (!href) return;
    closeSheet({ restoreFocus: false });
    // Seeing a new task is all it asks for. A row to decide stays until it is decided.
    if (isNotice(item) && item.clearOnOpen === true) await setDisposition(item, { state: 'cleared' }, null, '見たことを残せませんでした');
    onNavigate?.(href);
  }

  // ---- drawing -------------------------------------------------------------------

  function findKey(key) {
    const within = (node) => {
      if (!node) return null;
      if (node.getAttribute?.('data-key') === key) return node;
      for (const child of node.children ?? []) { const found = within(child); if (found) return found; }
      return null;
    };
    return (state.open ? within(drawer?.dialog) : null) ?? within(body);
  }
  const focusKey = (key) => findKey(key)?.focus?.({ preventScroll: true });

  function waitOf(item) {
    const since = timeOf(item.waitingSince);
    if (since === null) return inboxRelativeTime(item.receivedAt, now());
    const days = Math.max(0, Math.floor((now().getTime() - since) / DAY_MS));
    if (item.blocking === true) return days === 0 ? '今日から止まっている' : `${days}日止まっている`;
    return days === 0 ? '今日から待ち' : `待ち${days}日`;
  }

  function renderMeta(item) {
    const meta = el(doc, 'span', { className: 'bb-inbox-queue-meta' });
    const source = (state.result?.sources ?? []).find((entry) => entry.kind === item.kind);
    const due = inboxDueLabel(item.dueAt, now());
    const add = (text, urgent = false) => { if (text) meta.append(el(doc, 'span', { className: urgent ? 'is-urgent' : undefined, text })); };
    add(priorityLabel(item), true);
    add(textOf(item.kindLabel) ?? KIND_LABELS[item.kind] ?? textOf(source?.label));
    add(textOf(item.from));
    add(waitOf(item), item.blocking === true);
    add(due?.text, due !== null && due.state !== 'later');
    const until = activeInboxDisposition(item, state.dispositions, now())?.until;
    if (until) add(`${inboxShortTime(until)}まであとで`);
    if (Object.values(drafts.get(item.id)?.values ?? {}).some(textOf)) add('書きかけ');
    return meta;
  }

  function renderRow(item) {
    const row = el(doc, 'div', { className: 'bb-inbox-queue-row', attrs: { role: 'listitem', 'data-inbox-item': item.id, 'data-kind': item.kind } });
    const button = el(doc, 'button', { className: 'bb-inbox-queue-open', attrs: { type: 'button', 'aria-haspopup': 'dialog', 'data-key': `row-${item.id}` } });
    button.append(el(doc, 'span', { className: 'bb-inbox-queue-title', text: item.title }), renderMeta(item));
    button.addEventListener('click', () => openSheet(item));
    row.append(button);
    if (state.tab === 'later') {
      row.append(workspaceButton(doc, { text: '再開', attrs: { 'aria-label': `再開: ${item.title}` },
        onClick: () => { void setDisposition(item, { state: 'open' }, 'あとでから戻しました', '再開できませんでした').then(() => focusKey('tab-later')); } }));
    }
    return row;
  }

  function renderList(items) {
    const list = el(doc, 'div', { className: 'bb-inbox-queue-list', attrs: { role: 'list' } });
    for (const item of items) list.append(renderRow(item));
    return list;
  }

  function renderTabs(shown) {
    const bar = el(doc, 'div', { className: 'bb-inbox-queue-toolbar' });
    const strip = el(doc, 'div', { className: 'bb-inbox-tabs', attrs: { role: 'tablist', 'aria-label': '受信箱' } });
    workspaceTabStrip(strip, { memoryKey: `${id}-tabs`, appearance: 'prominent' });
    for (const [tab, label] of [['waiting', waitingLabel], ['notices', 'お知らせ'], ['later', 'あとで']]) {
      const selected = state.tab === tab;
      const button = el(doc, 'button', { className: `bb-inbox-tab${selected ? ' is-selected' : ''}`, text: label,
        attrs: { id: `${id}-tab-${tab}`, type: 'button', role: 'tab', 'aria-selected': String(selected), 'aria-controls': `${id}-panel`, 'data-key': `tab-${tab}` } });
      const partial = tab !== 'later' && (state.result?.sources ?? []).some((source) => sourceProblem(source) && isNotice(source) === (tab === 'notices'));
      const count = shown?.[tab].length ?? 0;
      // No number for an incomplete zero: 0 would read as nothing to do.
      if (count > 0 || (shown && tab === 'waiting' && !partial)) {
        button.append(el(doc, 'span', { className: 'bb-inbox-count bb-ws-tab-count', text: `${count}${partial ? '+' : ''}` }));
      }
      button.addEventListener('click', () => {
        const route = { tab: tab === 'notices' ? 'notices' : 'waiting', view: tab === 'later' ? 'later' : 'waiting' };
        if (typeof onRouteChange === 'function') onRouteChange(route); else applyRoute(route);
        focusKey(`tab-${tab}`);
      });
      strip.append(button);
    }
    bar.append(strip);
    const uncollected = (state.result?.uncollected ?? []).filter(textOf);
    if (state.tab === 'waiting' && uncollected.length) {
      bar.append(renderUncollected(uncollected));
    }
    return bar;
  }

  function sourceLine(source) {
    return el(doc, 'p', {
      className: `bb-inbox-source is-${source.status === 'not_connected' ? 'not-connected' : 'unavailable'}`,
      text: source.status === 'not_connected' ? `${source.label}は未接続です。` : `${source.label}を読めませんでした。理由: ${inboxReasonText(source.reason)}。0件ではありません。`,
    });
  }

  function renderNotice(notice) {
    const box = workspaceNotice(doc, { label: notice.title, text: notice.text, tone: 'warning', role: 'alert' });
    for (const text of notice.written) box.append(el(doc, 'p', { className: 'bb-inbox-queue-written', text: `書いた内容: ${text}` }));
    const buttons = el(doc, 'div', { className: 'bb-inbox-sheet-actions' });
    const item = findItem(notice.itemId);
    if (item && !state.pending.has(item.id)) buttons.append(workspaceButton(doc, { text: '開く', attrs: { 'data-key': `notice-${notice.itemId}`, 'aria-label': `開く: ${notice.title}` }, onClick: () => openSheet(item) }));
    buttons.append(workspaceButton(doc, { text: '閉じる', variant: 'quiet', attrs: { 'aria-label': `知らせを閉じる: ${notice.title}` }, onClick: () => {
      state.notices = state.notices.filter((entry) => entry !== notice); render(); focusKey(`tab-${state.tab}`);
    } }));
    box.append(buttons);
    return box;
  }

  function renderPanel(shown) {
    const panel = el(doc, 'div', { className: 'bb-inbox-queue-panel', attrs: { id: `${id}-panel`, role: 'tabpanel', 'aria-labelledby': `${id}-tab-${state.tab}` } });
    for (const notice of state.notices) panel.append(renderNotice(notice));
    if (state.phase === 'error') {
      panel.append(workspaceErrorCard(doc, { title: '受信箱を読めませんでした', message: `理由: ${inboxReasonText(state.reason)}。0件ではありません。`, onRetry: () => void load(), open: true }));
      return panel;
    }
    if (!shown) { panel.append(workspaceSkeleton(doc, { variant: 'rows', ariaLabel: '受信箱を読み込み中' })); return panel; }
    const problems = state.tab === 'later' ? [] : (state.result.sources ?? []).filter((source) => sourceProblem(source) && isNotice(source) === (state.tab === 'notices'));
    for (const source of problems) panel.append(sourceLine(source));
    const items = shown[state.tab];
    if (state.tab === 'waiting') {
      for (const section of sortInboxQueue(items)) {
        const box = el(doc, 'section', { className: 'bb-inbox-queue-section', attrs: { 'data-section': section.id, 'aria-label': section.label } });
        const head = el(doc, 'div', { className: 'bb-inbox-queue-head' });
        head.append(el(doc, 'h2', { text: section.label }), el(doc, 'span', { text: `${section.items.length}件` }));
        box.append(head, renderList(section.items));
        panel.append(box);
      }
    } else if (items.length) {
      panel.append(renderList(items.toSorted(state.tab === 'later'
        ? (left, right) => (timeOf(state.dispositions.get(left.id)?.until) ?? 0) - (timeOf(state.dispositions.get(right.id)?.until) ?? 0)
        : (left, right) => (timeOf(right.receivedAt) ?? 0) - (timeOf(left.receivedAt) ?? 0))));
    }
    if (!items.length && !problems.length) {
      panel.append(el(doc, 'p', { className: 'bb-inbox-empty', text: { waiting: `${waitingLabel}はありません`, notices: 'お知らせはありません', later: 'あとでにしたものはありません' }[state.tab] }));
    }
    return panel;
  }

  // Short "一部だけ" note beside the tab count plus a "?" button for the uncollected breakdown.
  function renderUncollected(kinds) {
    const note = el(doc, 'div', { className: 'bb-inbox-uncollected', attrs: { 'data-key': 'uncollected-note' } });
    const head = el(doc, 'span', { className: 'bb-inbox-uncollected-line', text: '一部だけ' });
    const help = el(doc, 'button', {
      className: 'bb-inbox-uncollected-help',
      text: '?',
      attrs: {
        type: 'button',
        'data-key': 'uncollected-help',
        'aria-label': '一部だけ表示している理由',
        'aria-expanded': String(state.uncollectedHelpOpen),
        'aria-controls': `${id}-uncollected-detail`,
      },
    });
    const detail = el(doc, 'div', {
      className: 'bb-inbox-uncollected-detail',
      attrs: {
        id: `${id}-uncollected-detail`,
        'data-key': 'uncollected-detail',
        ...(state.uncollectedHelpOpen ? {} : { hidden: '' }),
      },
    });
    detail.append(
      el(doc, 'p', { text: 'まだ集めていない種類：' }),
      el(doc, 'p', { className: 'bb-inbox-uncollected-kinds', text: kinds.join('・') }),
      el(doc, 'p', { text: '件数には入っていません。' }),
    );
    const setOpen = (open) => {
      state.uncollectedHelpOpen = open;
      help.setAttribute('aria-expanded', String(open));
      if (open) detail.removeAttribute('hidden'); else detail.setAttribute('hidden', '');
    };
    help.addEventListener('click', () => setOpen(!state.uncollectedHelpOpen));
    note.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && state.uncollectedHelpOpen) {
        setOpen(false);
        help.focus?.({ preventScroll: true });
      }
    });
    head.append(help);
    note.append(head, detail);
    return note;
  }

  function renderBar() {
    const entries = [...state.pending.values()];
    if (!entries.length && !state.resultLine) return null;
    const bar = el(doc, 'div', { className: 'bb-inbox-queue-bar' });
    if (state.resultLine) bar.append(el(doc, 'p', { className: 'bb-inbox-queue-result', text: `✓ ${state.resultLine}` }));
    for (const entry of entries) {
      const line = el(doc, 'div', { className: 'bb-inbox-queue-pending' });
      const words = el(doc, 'span', { text: entry.sending ? `「${entry.action.label}」を送っています` : `${entry.action.pendingLabel ?? entry.action.label}（まもなく送信）` });
      words.append(el(doc, 'small', { text: entry.item.title }));
      line.append(words);
      if (!entry.sending) line.append(workspaceButton(doc, { text: '元に戻す', attrs: { 'data-key': `undo-${entry.item.id}` }, onClick: () => undo(entry) }));
      bar.append(line);
    }
    return bar;
  }

  function render() {
    if (state.destroyed) return;
    const focused = body.contains?.(doc.activeElement) ? doc.activeElement.getAttribute('data-key') : null;
    const shown = state.result ? places() : null;
    body.setAttribute('aria-busy', String(state.phase === 'loading'));
    body.replaceChildren(...[renderTabs(shown), renderPanel(shown), renderBar()].filter(Boolean));
    if (focused) (findKey(focused) ?? findKey(`tab-${state.tab}`))?.focus?.({ preventScroll: true });
  }

  function applyRoute(route) {
    state.tab = tabOf(route);
    render();
  }

  render();
  return {
    load,
    applyRoute,
    get state() {
      return { tab: state.tab, phase: state.phase, result: state.result, pending: [...state.pending.keys()] };
    },
    destroy() {
      if (state.destroyed) return;
      const left = leave();
      // Those rows wait again, also in the host's count.
      if (left.length) reportCount();
      state.destroyed = true;
      generation += 1;
      guardLeaving();
      view.removeEventListener?.('pagehide', onPageHide);
      if (resultTimer !== null) timers.clear(resultTimer);
      state.open = null;
      drawer?.dispose();
      root.replaceChildren();
      if (left.length) onUnsent?.(left);
    },
  };
}

export default createInboxQueueUI;
