/*
 * Shared meeting-minutes screen.
 *
 * The screen only speaks the provider-independent HTTP contract.  A host
 * supplies the fetcher, token and base path; no calendar, repository, or
 * organization connector is assumed here.
 *
 * List order and labels are a projection. Canonical records are not rewritten.
 * Calendar links stay out until a meeting-side event id is verified.
 * Filters and sort only narrow the loaded list; the host owns any filter that
 * changes what it asks the server for (story-meeting-minutes-list-filters-v1).
 */

// A new lazy screen must not reuse the pre-search-band kit cached by an open tab.
// The capability query gives this compatible kit its own browser module identity.
import * as workspaceKit from './workspace-kit.js?capability=search-band-v1';
const { workspaceActionIcon, workspaceSearchBand, workspaceCompactToolbar, workspaceCombobox, workspaceDetailDrawer } = workspaceKit;

// Likewise, an open tab may hold a page module cached from before listCountNote existed.
import { createMinutesPage, isWithdrawnMeetingEntry, listCountNote, minutesListState, minutesDateCell, minutesConfirmation } from './meeting-minutes-page.js?capability=list-count-note-v1';

export const MEETING_MINUTES_UI_CONTRACT_VERSION = 'brainbase.meeting-minutes-ui.v1';

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const TOKYO = 'Asia/Tokyo';
// The screen chooses 50; the core's independent default remains 100.
const LIST_PAGE_SIZE = 50;
const SORTS = Object.freeze([
  { value: 'scheduled-desc', label: '会議の日時が新しい順' },
  { value: 'scheduled-asc', label: '会議の日時が古い順' },
  { value: 'updated-desc', label: '議事録の更新が新しい順' },
]);
const STATE_FILTERS = Object.freeze([
  { value: '', label: 'すべての状態' },
  { value: 'pending', label: '確認待ち' },
  { value: 'confirmed', label: '確認済み' },
]);
const EMPTY_FILTERS = Object.freeze({ query: '', from: '', to: '', participant: '', status: '' });
const SERVER_SEARCH_DEBOUNCE_MS = 300;

function tokyoParts(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TOKYO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type)?.value ?? '';
  let hour = Number(value('hour'));
  if (hour === 24) hour = 0;
  return {
    year: Number(value('year')),
    month: Number(value('month')),
    day: Number(value('day')),
    hour,
    minute: Number(value('minute')),
  };
}

function tokyoDayNumber(date) {
  const { year, month, day } = tokyoParts(date);
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function meetingLabelText(meetingLabel, meeting) {
  if (typeof meetingLabel !== 'function') return '';
  try {
    return text(meetingLabel(meeting));
  } catch {
    return '';
  }
}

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

function button(doc, label, onClick, options = {}) {
  const item = makeElement(doc, 'button', {
    className: options.className ?? 'bb-minutes-button',
    textContent: label,
    type: 'button',
    disabled: options.disabled,
    attrs: options.attrs,
  });
  item.addEventListener('click', onClick);
  return item;
}

function labelInput(doc, label, { type = 'text', value = '', name, placeholder } = {}) {
  const wrapper = makeElement(doc, 'label', { className: 'bb-minutes-field' });
  wrapper.append(makeElement(doc, 'span', { className: 'bb-minutes-label', textContent: label }));
  const input = makeElement(doc, type === 'textarea' ? 'textarea' : 'input', {
    className: 'bb-minutes-input', type: type === 'textarea' ? undefined : type, value,
    attrs: { name, placeholder },
  });
  wrapper.append(input);
  return { wrapper, input };
}

function transcriptControls(doc, body, summarizeTranscript, syncSave) {
  const label = '文字起こしを貼る';
  const { input, wrapper } = labelInput(doc, label, { type: 'textarea', name: 'transcript' });
  input.rows = 5;
  const generate = workspaceKit.workspaceButton(doc, { text: '要約を生成', onClick: generateSummary });
  const actions = workspaceKit.workspaceActions(doc, [generate]);
  const feedback = workspaceKit.makeWorkspaceElement(doc, 'div', { attrs: { 'aria-live': 'polite' } });

  function show(message, tone = 'info') {
    feedback.replaceChildren(workspaceKit.workspaceNotice(doc, { text: message, tone }));
  }

  function finish(message, tone) {
    generate.disabled = false;
    show(message, tone);
    syncSave();
  }

  async function generateSummary() {
    if (generate.disabled) return;
    const transcript = input.value;
    if (!transcript.trim()) return show('文字起こしを貼ってください。');
    generate.disabled = true;
    syncSave();
    show('要約を生成しています…');
    let summary;
    try {
      summary = await summarizeTranscript(transcript);
    } catch {
      return finish('要約を生成できませんでした。もう一度お試しください。', 'danger');
    }
    if (typeof summary !== 'string' || !summary.trim()) {
      return finish('要約が空でした。もう一度お試しください。', 'danger');
    }
    const changed = () => finish('文字起こしが変わったため、要約を反映しませんでした。もう一度生成してください。');
    function apply() {
      if (input.value !== transcript) return changed();
      body.value = summary;
      finish('要約を反映しました。保存前に編集できます。');
      body.focus();
    }
    if (input.value !== transcript) return changed();
    if (!body.value) return apply();
    show('入力済みの本文を生成した要約で上書きしますか？');
    feedback.append(workspaceKit.workspaceActions(doc, [
      { text: '上書きする', onClick: apply },
      { text: 'キャンセル', onClick: () => finish('上書きを取り消しました。入力内容はそのままです。') },
    ]));
  }

  return {
    input,
    generate,
    rows: field => [field ? field(label, input, false, true) : wrapper, actions, feedback],
  };
}

function parseDate(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function pad(part) {
  return String(part).padStart(2, '0');
}

function formatClock(date) {
  const { hour, minute } = tokyoParts(date);
  return `${pad(hour)}:${pad(minute)}`;
}

function formatMonthDay(date) {
  const { month, day } = tokyoParts(date);
  return `${month}/${day}`;
}

function formatStamp(value) {
  const date = parseDate(value);
  return date ? `${formatMonthDay(date)} ${formatClock(date)}` : '';
}

function dayHeading(date, today) {
  const { year, month, day } = tokyoParts(date);
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  const label = `${month}/${day}（${weekday}）`;
  return tokyoDayNumber(date) === tokyoDayNumber(today) ? `今日 ${label}` : label;
}

function dateKey(date) {
  const { year, month, day } = tokyoParts(date);
  return `${year}-${month}-${day}`;
}

function relativeDay(date, today) {
  const days = tokyoDayNumber(today) - tokyoDayNumber(date);
  if (days === 0) return '今日';
  if (days === 1) return '昨日';
  if (days > 1) return `${days}日前`;
  if (days === -1) return '明日';
  return `${Math.abs(days)}日後`;
}

function httpUrl(value) {
  const raw = text(value);
  if (!/^https?:\/\//i.test(raw)) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.href;
  } catch {
    return '';
  }
}

// Only http(s) URLs and same-site absolute paths become links.
function connectionHref(value) {
  const raw = text(value);
  if (raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\')) return raw;
  return httpUrl(raw);
}

const CONNECTION_ROWS = Object.freeze([
  ['project', 'プロジェクト'],
  ['tasks', 'タスク'],
  ['decisions', '判断'],
  ['stored', '保存先'],
  ['shared', '共有先'],
]);

// A host answer is trusted only for what it states.  Anything missing or
// malformed reads as unrecorded, never as a confirmed empty list (P9).
function normalizeConnectionRow(row) {
  if (!isRecord(row)) return { status: 'unrecorded', reason: '' };
  const reason = text(row.reason);
  if (row.status === 'none') return { status: 'none', reason: '' };
  if (row.status === 'unavailable') return { status: 'unavailable', reason };
  if (row.status === 'recorded') {
    const items = (Array.isArray(row.items) ? row.items : [])
      .filter(isRecord)
      .map((item) => ({ label: text(item.label), href: connectionHref(item.href), detail: text(item.detail) }))
      .filter((item) => item.label);
    if (items.length) return { status: 'recorded', items };
  }
  return { status: 'unrecorded', reason };
}

function normalizeConnections(value) {
  const unreadable = !isRecord(value);
  return Object.fromEntries(CONNECTION_ROWS.map(([key]) => [
    key,
    unreadable ? { status: 'unavailable', reason: '' } : normalizeConnectionRow(value[key]),
  ]));
}

// 参加者の行 (story-meeting-participants-row-v1). The host decides who is linked,
// unconfirmed or not a person; anything malformed is unreadable, never a person (P9).
const PARTICIPANT_STATES = new Set(['linked', 'unconfirmed', 'not_person']);

function normalizeParticipant(value) {
  if (!isRecord(value) || !PARTICIPANT_STATES.has(value.state)) return null;
  const displayName = text(value.display_name);
  if (!displayName) return null;
  const others = Number(value.other_meetings);
  const participant = {
    displayName,
    state: value.state,
    removable: value.removable === true,
    otherMeetings: Number.isInteger(others) && others > 0 ? others : 0,
  };
  if (value.state === 'linked') {
    const name = text(value.name);
    const entityId = text(value.entity_id);
    if (!name || !entityId) return null;
    participant.name = name;
    participant.entityId = entityId;
    participant.href = connectionHref(value.href);
  }
  return participant;
}

function normalizeParticipants(value) {
  if (!isRecord(value) || !['recorded', 'none', 'unavailable'].includes(value.status)) return { status: 'unavailable' };
  if (value.status !== 'recorded') return { status: value.status };
  const participants = Array.isArray(value.participants) ? value.participants.map(normalizeParticipant) : [];
  if (participants.some((participant) => participant === null)) return { status: 'unavailable' };
  if (!participants.length) return { status: 'none' };
  return { status: 'recorded', participants, redrafting: value.redrafting === true };
}

function normalizeCandidateList(values, idField) {
  if (!Array.isArray(values)) return [];
  return values.flatMap((value) => {
    const id = text(value?.[idField]);
    const name = text(value?.name);
    if (!id || !name) return [];
    const evidence = Array.isArray(value.evidence) ? value.evidence.map((item) => text(item)).filter(Boolean) : [];
    return [{ id, name, company: text(value.company), evidence }];
  });
}

function firstDate(values) {
  for (const value of values) {
    const date = parseDate(value);
    if (date) return date;
  }
  return null;
}

function calendarStart(meeting) {
  const meta = isRecord(meeting?.metadata) ? meeting.metadata : {};
  const event = isRecord(meeting?.calendar_event) ? meeting.calendar_event
    : isRecord(meta.calendar_event) ? meta.calendar_event : null;
  return firstDate([
    meeting?.calendar_start,
    event?.start,
    event?.starts_at,
    event?.start_at,
    meta.calendar_start,
    meta.event_start,
    meta.scheduled_start,
  ]);
}

function listedVersions(entry) {
  const versions = [];
  if (Array.isArray(entry?.versions)) versions.push(...entry.versions.filter(isRecord));
  for (const documentRecord of Array.isArray(entry?.minutes) ? entry.minutes : []) {
    if (Array.isArray(documentRecord?.versions)) versions.push(...documentRecord.versions.filter(isRecord));
  }
  return versions;
}

function latestVersionTime(entry) {
  let latest = null;
  for (const version of listedVersions(entry)) {
    const date = parseDate(version.created_at);
    if (date && (!latest || date > latest)) latest = date;
  }
  return latest ?? firstDate([
    entry?.latest_version_created_at,
    entry?.meeting?.latest_version_created_at,
    isRecord(entry?.meeting?.metadata) ? entry.meeting.metadata.latest_version_created_at : null,
  ]);
}

function importTime(entry) {
  let latest = parseDate(entry?.meeting?.created_at);
  for (const documentRecord of Array.isArray(entry?.minutes) ? entry.minutes : []) {
    const date = parseDate(documentRecord?.created_at);
    if (date && (!latest || date > latest)) latest = date;
  }
  return latest;
}

function meetingTiming(entry) {
  const meeting = isRecord(entry?.meeting) ? entry.meeting : {};
  const scheduled = parseDate(meeting.scheduled_at);
  if (scheduled) return { kind: 'scheduled', source: 'scheduled', at: scheduled.getTime(), date: scheduled };
  const calendar = calendarStart(meeting);
  if (calendar) return { kind: 'fallback', source: 'calendar', at: calendar.getTime(), date: calendar };
  const versionAt = latestVersionTime(entry);
  if (versionAt) return { kind: 'fallback', source: 'version', at: versionAt.getTime(), date: versionAt };
  const imported = importTime(entry);
  return { kind: 'unregistered', source: 'import', at: imported ? imported.getTime() : Number.NEGATIVE_INFINITY, date: imported };
}

function unscheduledLabel(timing) {
  if (!timing?.date) return '会議の日時が未登録';
  const day = formatMonthDay(timing.date);
  if (timing.source === 'calendar') return `日時未登録・予定の開始 ${day}`;
  if (timing.source === 'version') return `日時未登録・版の作成 ${day}`;
  return `日時未登録・取り込み ${day}`;
}

function byCreatedAt(versions) {
  return versions
    .map((version, index) => ({ version, index }))
    .sort((left, right) => {
      const leftTime = parseDate(left.version?.created_at)?.getTime() ?? Number.NEGATIVE_INFINITY;
      const rightTime = parseDate(right.version?.created_at)?.getTime() ?? Number.NEGATIVE_INFINITY;
      if (leftTime !== rightTime) return leftTime - rightTime;
      return left.index - right.index;
    })
    .map((item) => item.version);
}

function updatedTime(entry) {
  let latest = latestVersionTime(entry);
  for (const documentRecord of Array.isArray(entry?.minutes) ? entry.minutes : []) {
    const date = parseDate(documentRecord?.updated_at);
    if (date && (!latest || date > latest)) latest = date;
  }
  return latest ?? importTime(entry);
}

function sortMeetings(meetings, sort = 'scheduled-desc') {
  const byUpdate = sort === 'updated-desc';
  const direction = sort === 'scheduled-asc' ? 1 : -1;
  return meetings
    .map((entry, index) => {
      const timing = meetingTiming(entry);
      const updated = byUpdate ? updatedTime(entry) : null;
      return {
        entry,
        index,
        bottom: byUpdate ? !updated : timing.kind === 'unregistered',
        at: byUpdate ? updated?.getTime() ?? Number.NEGATIVE_INFINITY : timing.at,
      };
    })
    .sort((left, right) => {
      if (left.bottom !== right.bottom) return left.bottom ? 1 : -1;
      // Meetings without a date keep the newest import first in every order.
      if (left.at !== right.at) return left.bottom ? right.at - left.at : (left.at - right.at) * direction;
      return left.index - right.index;
    })
    .map((item) => item.entry);
}

function searchText(value) {
  return String(value ?? '').normalize('NFKC').toLocaleLowerCase('ja');
}

function tokyoDateValue(date) {
  const { year, month, day } = tokyoParts(date);
  return `${year}-${pad(month)}-${pad(day)}`;
}

function participantsOf(entry) {
  const ids = entry?.meeting?.participant_ids;
  return Array.isArray(ids) ? ids.map((id) => text(id)).filter(Boolean) : [];
}

function matchesFilters(entry, filters) {
  const terms = searchText(filters.query).split(/\s+/u).filter(Boolean);
  if (terms.length) {
    const documents = Array.isArray(entry?.minutes) ? entry.minutes : [];
    const haystack = searchText([entry?.meeting?.title, ...documents.map((documentRecord) => documentRecord?.title)].join('\n'));
    if (!terms.every((term) => haystack.includes(term))) return false;
  }
  if (filters.from || filters.to) {
    const timing = meetingTiming(entry);
    if (!timing.date) return false;
    const day = tokyoDateValue(timing.date);
    if (filters.from && day < filters.from) return false;
    if (filters.to && day > filters.to) return false;
  }
  if (filters.participant && !participantsOf(entry).includes(filters.participant)) return false;
  if (filters.status && listState(entry)?.code !== filters.status) return false;
  return true;
}

function idempotencyKey() {
  const random = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `meeting-minutes-${random}`;
}

function createHttpError(status, payload) {
  const rawError = payload?.error;
  const errorObj = isRecord(rawError) ? rawError : {};
  const stringError = typeof rawError === 'string' && rawError.trim() ? rawError.trim() : '';
  const message = text(errorObj.message) || text(payload?.message) || `HTTP ${status}`;
  const result = new Error(message);
  result.name = 'MeetingMinutesUIHttpError';
  result.status = status;
  result.code = text(errorObj.code) || stringError || `http_${status}`;
  return result;
}

function isRawErrorMessage(message) {
  const value = text(message);
  if (!value) return true;
  if (/^HTTP\s+\d+\b/iu.test(value)) return true;
  if (/^[a-z0-9_.:-]+$/iu.test(value)) return true;
  return !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(value);
}

function formatActionError(action, error, fallback) {
  const rawMessage = error instanceof Error ? text(error.message) : text(error?.message);
  if (rawMessage && !isRawErrorMessage(rawMessage)) return rawMessage;
  const status = Number(error?.status);
  const code = text(error?.code);
  if (status === 409 || code === 'revision_conflict' || code === 'idempotency_conflict' || code === 'meeting_minutes_conflict') {
    return '別の操作で議事録が更新されたため、処理を完了できませんでした。最新の状態を読み込み直してから、もう一度お試しください。';
  }
  if (status === 401 || code === 'authentication_required' || code === 'meeting_minutes_authentication_required' || code === 'authorization_required') {
    return 'ログイン状態が切れました。ログインし直してから、もう一度お試しください。';
  }
  if (status === 403 || code === 'authorization_denied' || code === 'meeting_minutes_scope_denied') {
    if (action === 'withdraw') return '取り下げられませんでした。取り下げられるのは、この議事録を作った人だけです。';
    if (action === 'confirm') return '確認を保存できませんでした。プロジェクトの編集権限を確認してから、もう一度お試しください。';
    if (action === 'edit') return '新しい版を保存できませんでした。プロジェクトの編集権限を確認してから、もう一度お試しください。';
    if (action === 'create') return '会議を作成できませんでした。プロジェクトの編集権限を確認してから、もう一度お試しください。';
    if (action === 'loadList' || action === 'loadMore') return 'このプロジェクトの会議一覧を表示する権限がありません。アクセス権を確認してください。';
    if (action === 'loadDetail') return 'この会議詳細を表示する権限がありません。アクセス権を確認してください。';
    return '操作する権限がありません。プロジェクトの権限を確認してください。';
  }
  if (status === 404 || code === 'not_found') {
    return '対象の議事録が見つかりませんでした。一覧に戻って最新の状態を確認してください。';
  }
  if (status === 422 || code === 'invalid_input' || code === 'meeting_minutes_invalid_request') {
    return '入力内容を確認してから、もう一度お試しください。';
  }
  if (status === 408 || status === 429 || (Number.isFinite(status) && status >= 500) || code === 'meeting_minutes_unavailable' || code === 'storage_unavailable') {
    return '一時的に処理できませんでした。少し時間をおいて、もう一度お試しください。';
  }
  return fallback;
}

function loadErrorMessage(error, fallback, action = 'loadList') {
  return formatActionError(action, error, fallback);
}

function isAccessDenied(error) {
  const status = Number(error?.status);
  const code = text(error?.code);
  return status === 401 || status === 403 || status === 404
    || code === 'authorization_denied' || code === 'not_found'
    || code === 'meeting_minutes_scope_denied'
    || code === 'authentication_required'
    || code === 'meeting_minutes_authentication_required';
}

function preserveLoadedStateOnFailure(error) {
  if (isAccessDenied(error)) return false;
  const status = Number(error?.status);
  if (Number.isFinite(status)) return status === 408 || status === 429 || status >= 500;
  return true;
}

function sourceLabel(source) {
  if (!isRecord(source)) return '';
  const provider = text(source.provider, '外部ソース');
  const locator = text(source.locator, '場所は記録されていません');
  const revision = text(source.revision, '版は記録されていません');
  return `${provider} / ${locator} / ${revision}`;
}

function sameTitle(left, right) {
  const normalize = (value) => String(value ?? '').normalize('NFKC').replace(/\s+/gu, '');
  const a = normalize(left);
  return a !== '' && a === normalize(right);
}

// The meeting title is already the detail heading; a body that opens with the same
// heading would show it twice (story-meeting-minutes-edit-and-withdraw-ui-v1 AC-07).
function withoutRepeatedTitle(lines, title) {
  const first = lines.findIndex((line) => line.trim() !== '');
  if (first < 0) return lines;
  const heading = /^#{1,6}\s+(.+)$/u.exec(lines[first]);
  return heading && sameTitle(heading[1], title) ? lines.slice(first + 1) : lines;
}

function renderMarkdown(doc, body, { title } = {}) {
  const root = makeElement(doc, 'div', { className: 'bb-minutes-markdown' });
  const lines = withoutRepeatedTitle(String(body).replace(/\r\n/g, '\n').split('\n'), title);
  let list = null;
  let listKind = null;
  const closeList = () => {
    if (list) root.append(list);
    list = null;
    listKind = null;
  };
  for (const line of lines) {
    if (/^\s*[-*_]{3,}\s*$/u.test(line)) {
      closeList();
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/u.exec(line);
    if (heading) {
      closeList();
      const level = Math.min(heading[1].length, 3);
      root.append(makeElement(doc, `h${level + 2}`, {
        className: 'bb-minutes-md-heading',
        textContent: heading[2].trim(),
      }));
      continue;
    }
    const bullet = /^\s*[-*]\s+(.+)$/u.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.+)$/u.exec(line);
    if (bullet || numbered) {
      const kind = bullet ? 'ul' : 'ol';
      if (!list || listKind !== kind) {
        closeList();
        list = makeElement(doc, kind, { className: 'bb-minutes-md-list' });
        listKind = kind;
      }
      list.append(makeElement(doc, 'li', { textContent: (bullet ?? numbered)[1].trim() }));
      continue;
    }
    if (!line.trim()) {
      closeList();
      continue;
    }
    closeList();
    root.append(makeElement(doc, 'p', { className: 'bb-minutes-md-paragraph', textContent: line }));
  }
  closeList();
  return root;
}

function versionContent(doc, version, { title } = {}) {
  if (!isRecord(version)) return makeElement(doc, 'p', { textContent: '版の形式を確認できません。', className: 'bb-minutes-warning' });
  if (isRecord(version.source_ref)) {
    return makeElement(doc, 'p', { className: 'bb-minutes-source', textContent: `本文は元の記録にあります。${sourceLabel(version.source_ref)}` });
  }
  if (typeof version.body === 'string') return renderMarkdown(doc, version.body, { title });
  return makeElement(doc, 'p', { className: 'bb-minutes-warning', textContent: '本文または外部参照を確認できません。' });
}

function detailVersions(detail, minutesId) {
  if (!isRecord(detail) || !Array.isArray(detail.versions)) return [];
  return byCreatedAt(detail.versions.filter((version) => version?.minutes_id === minutesId));
}

function versionLabel(versions, version) {
  const index = versions.findIndex((candidate) => candidate?.version_id === version?.version_id);
  return index >= 0 ? `第${index + 1}版` : '版';
}

const PERSON_ID_PATTERN = /^(?:per_|person[-_]|usr_|user[-_]|svc_|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$)/iu;

function defaultActorLabel(id, explicitName) {
  return text(explicitName) || text(id);
}

function confirmationDetail(confirmation, resolveActor = defaultActorLabel) {
  const when = formatStamp(confirmation?.confirmed_at) || text(confirmation?.confirmed_at);
  const person = resolveActor(confirmation?.actor_id, text(confirmation?.actor_name) || text(confirmation?.confirmed_by_name));
  if (when && person) return `${when} ${person}が確認`;
  if (when) return `${when} 確認した人の記録がありません`;
  if (person) return `${person}が確認`;
  return '確認済み';
}

function versionState(version, versions, latest, resolveActor = defaultActorLabel) {
  if (!isRecord(version)) return { code: 'unknown', label: '確認の状態を確かめられません', tone: 'muted' };
  if (version.creating === true || version.status === 'creating') {
    return { code: 'creating', label: '版の作成中', tone: 'muted' };
  }
  if (version.confirmation != null && !isRecord(version.confirmation)) {
    return { code: 'unknown', label: '確認の状態を確かめられません', tone: 'muted' };
  }
  const isLatest = Boolean(latest) && version.version_id === latest.version_id;
  if (isRecord(version.confirmation)) {
    return { code: 'confirmed', label: '確認済み', tone: 'ok', detail: confirmationDetail(version.confirmation, resolveActor) };
  }
  if (!isLatest && latest) {
    return { code: 'replaced', label: `確認されないまま${versionLabel(versions, latest)}に置き換え`, tone: 'muted' };
  }
  return { code: 'pending', label: '確認待ち', tone: 'wait' };
}

function creatorFact(version, resolveActor = defaultActorLabel) {
  const creator = resolveActor(version?.created_actor_id, text(version?.created_actor_name) || text(version?.created_by_name));
  return creator ? `作成 ${creator}` : '作成者は未記録';
}

function historyStamp(version, today) {
  const created = parseDate(version?.created_at);
  return created
    ? `${formatMonthDay(created)} ${formatClock(created)} 作成（${relativeDay(created, today)}）`
    : '作成日時は未記録';
}

function historySecondLine(version, versions, latest, resolveActor = defaultActorLabel) {
  const state = versionState(version, versions, latest, resolveActor);
  const confirmed = state.code === 'confirmed'
    ? (state.detail || confirmationDetail(version.confirmation, resolveActor))
    : state.label;
  const parts = [creatorFact(version, resolveActor), confirmed];
  if (version?.predecessor_version_id) {
    const predecessor = versions.find((candidate) => candidate.version_id === version.predecessor_version_id);
    parts.push(`${versionLabel(versions, predecessor)}を訂正`);
  }
  return parts.join('・');
}

function listedVersionNumber(entry) {
  const versions = listedVersions(entry);
  const documents = Array.isArray(entry?.minutes) ? entry.minutes : [];
  if (versions.length >= 2) {
    const currentId = documents.map((documentRecord) => text(documentRecord?.current_version_id)).find(Boolean);
    const index = versions.findIndex((version) => version.version_id === currentId);
    return index >= 0 ? index + 1 : versions.length;
  }
  const count = documents.reduce((max, documentRecord) => Math.max(
    max,
    Array.isArray(documentRecord?.version_ids) ? documentRecord.version_ids.length : 0,
  ), 0);
  return count >= 2 ? count : 0;
}

function listState(entry) {
  const versions = listedVersions(entry);
  if (!versions.length) return null;
  const documents = Array.isArray(entry?.minutes) ? entry.minutes : [];
  const currentId = documents.map((documentRecord) => text(documentRecord?.current_version_id)).find(Boolean);
  const latest = versions.find((version) => version.version_id === currentId) ?? versions[versions.length - 1];
  return versionState(latest, versions, latest);
}

function appendIdentifiers(doc, parent, { meetingId, minutesId, versionId } = {}) {
  const details = makeElement(doc, 'details', { className: 'bb-minutes-identifiers' });
  details.append(makeElement(doc, 'summary', { textContent: '識別情報' }));
  const rows = [
    ['会議ID', meetingId],
    ['議事録ID', minutesId],
    ['版ID', versionId],
  ].filter(([, value]) => typeof value === 'string' && value);
  for (const [label, value] of rows) {
    details.append(makeElement(doc, 'div', {
      className: 'bb-minutes-identifier-row',
      textContent: `${label}: ${value}`,
    }));
  }
  parent.append(details);
}

function appendVersionActionExtensions(doc, section, {
  extensions,
  detail,
  documentRecord,
  version,
  request,
  mutate,
  refresh,
  setStatus,
  bodyRoot,
} = {}) {
  for (const extension of Array.isArray(extensions) ? extensions : []) {
    if (!extension || typeof extension !== 'object' || typeof extension.mount !== 'function') continue;
    const id = text(extension.id, 'version-action');
    const slot = makeElement(doc, 'div', {
      className: 'bb-minutes-version-extension',
      attrs: { 'data-minutes-version-extension': id },
    });
    section.append(slot);
    try {
      const mounted = extension.mount({
        root: slot,
        document: doc,
        detail,
        documentRecord,
        version,
        request,
        mutate,
        refresh,
        setStatus,
        bodyRoot,
      });
      if (mounted && typeof mounted.then === 'function') {
        mounted.catch(() => {
          slot.replaceChildren(makeElement(doc, 'p', {
            className: 'bb-minutes-warning',
            textContent: '追加の保存先情報を表示できません。',
          }));
        });
      }
    } catch {
      slot.replaceChildren(makeElement(doc, 'p', {
        className: 'bb-minutes-warning',
        textContent: '追加の保存先情報を表示できません。',
      }));
    }
  }
}

export function createMeetingMinutesUI({
  root,
  rail = null,
  detailPresentation = 'inline',
  toolbarPresentation = 'expanded',
  pagePresentation,
  recommendGrouping,
  initialView,
  onViewChange,
  participantIdentities,
  loadParticipantNames,
  meetingProject,
  page = null,
  document: explicitDocument,
  fetcher,
  token,
  basePath = '/api/meeting-minutes',
  versionActionExtensions = [],
  meetingLabel,
  meetingConnections,
  meetingParticipants,
  canCreateMeeting,
  createProjectOptions,
  createProjectValue,
  // Optional guidance for the create form body field. Blank or missing values keep the defaults.
  createBodyLabel,
  createBodyPlaceholder,
  // Explicit generation only: (raw transcript: string) => string | Promise<string>.
  summarizeTranscript,
  createMeeting,
  // The optional host callback receives a createMeeting or saveVersion intent and a view signal.
  // It returns confirmed with canonical detail, rejected with a display message, or unknown
  // with an optional read-only reconcile callback. Use the signal to detach the view,
  // not to cancel an in-flight mutation. A canceled result clears the old view.
  runMinutesWrite,
  // Creation stays confirmed-only. Its positive result includes operationKey and
  // meetingId from the matching write, and its definite rejection includes operationKey.
  // The host keeps pending(), begin(key), and finish(key) scoped to the authenticated session.
  createWriteScope,
  shouldOpenCreatedMeeting,
  createUnavailableReason,
  canEditMinutes,
  hostFilters = [],
  currentPrincipalId,
  // Opt-in: send the keyword to the host list endpoint as `query` (title, participants and
  // published current body, AND-matched) instead of narrowing only the loaded titles.
  // Omitted or false keeps the client-side keyword filter exactly as before.
  serverSearch = false,
  now = () => new Date(),
} = {}) {
  if (!root) throw new TypeError('root is required');
  const doc = explicitDocument ?? (typeof document === 'undefined' ? null : document);
  if (!doc || typeof doc.createElement !== 'function') throw new Error('document_unavailable');
  const request = typeof fetcher === 'function'
    ? fetcher
    : typeof globalThis.fetch === 'function' ? (path, init) => globalThis.fetch(path, init) : null;
  const base = String(basePath).replace(/\/+$/u, '');
  const state = {
    meetings: [],
    detail: null,
    meetingId: null,
    minutesId: null,
    versionId: null,
    loading: false,
    nextCursor: null,
    moreError: null,
    listError: null,
    detailError: null,
    filters: { ...EMPTY_FILTERS },
    // The server-side query the loaded list answers; always '' unless serverSearch is on.
    searchQuery: '',
    sort: SORTS[0].value,
    // Which document is being edited or about to be withdrawn; both reset on every detail load.
    editingMinutesId: null,
    withdrawingMinutesId: null,
    // { meetingId, rows } where rows is null while the host is answering.
    connections: null,
    // { meetingId, value, openName } for the 参加者 row (story-meeting-participants-row-v1).
    participants: null,
  };
  let disposed = false;
  const useServerSearch = serverSearch === true;
  // The keyword the next full list load sends. It changes only after the debounce settles
  // and never while an IME composition is open.
  let committedQuery = '';
  let searchTimer = null;
  let composingKeyword = false;
  let listRequestGeneration = 0;
  let seenListCursors = new Set();
  let detailRequestGeneration = 0;
  // Advances only when the table page's drawer actually closes. detailRequestGeneration also advances when
  // a list reload drops the selected meeting while the drawer stays open, so it cannot tell a close apart.
  let drawerCloseGeneration = 0;
  let pendingWrite = null;
  let activeDocumentAction = null;
  let detailEditButton = null;
  let refreshActorLabels = [];
  // Set only while the list reloads after a successful create, so the drawer keeps the create form
  // instead of flashing the "choose a meeting" text before the created meeting opens.
  let reloadingAfterCreate = false;

  function advanceDetailGeneration() {
    pendingWrite?.abort();
    pendingWrite = null;
    activeDocumentAction = null;
    return ++detailRequestGeneration;
  }
  let createReasonSequence = 0;
  let connectionsSlot = null;
  let participantsSlot = null;
  let refreshParticipantFacts;
  let refreshCreateParticipantOptions;
  let participantNames = new Map();

  function actorLabel(id, explicitName, detail = state.detail) {
    const direct = text(explicitName);
    if (direct) return direct;
    const actorId = text(id);
    if (!actorId) return '';
    const fromDetail = isRecord(detail?.actor_names) ? text(detail.actor_names[actorId]) : '';
    if (fromDetail) return fromDetail;
    const fromDirectory = text(participantNames.get(actorId));
    if (fromDirectory) return fromDirectory;
    if (PERSON_ID_PATTERN.test(actorId)) return '不明な人';
    return actorId;
  }

  function participantDisplay(value) {
    const name = participantNames.get(value);
    if (name) return { label: name };
    if (!/^per_/u.test(value)) return { label: value };
    return { label: '名前未確認', hint: value };
  }

  function participantOption(value) {
    return { value, ...participantDisplay(value) };
  }

  function participantText(value) {
    const { label, hint } = participantDisplay(value);
    return hint ? `${label}（${hint}）` : label;
  }
  let railProjectSlot = null;
  let railProjectMeeting = null;

  const tablePage = pagePresentation === 'table';
  let pageUI = null;
  let draft = null;
  let pendingLeave = null;
  let selectedDocumentId = null;
  let versionBox = null;
  const detailNotice = makeElement(doc,'span',{className:'mp-saved',attrs:{role:'status'}});
  let identifiersSurface = null;
  const searchBand = !tablePage && toolbarPresentation === 'search-band';
  if (searchBand && typeof workspaceSearchBand !== 'function') {
    throw new Error('検索帯の共通部品を読み込めませんでした。ページを再読み込みしてください。');
  }
  const compact = searchBand || toolbarPresentation === 'compact';
  const screen = makeElement(doc, 'div', { className: `bb-minutes-screen${compact ? ' bb-minutes-compact bb-ws-neutral-controls' : ''}`, attrs: { 'data-contract-version': MEETING_MINUTES_UI_CONTRACT_VERSION } });
  if (searchBand) screen.classList.add('bb-minutes-search-band');
  if (tablePage) screen.classList.add('bb-minutes-table');
  const heading = makeElement(doc, 'header', { className: 'bb-minutes-heading bb-ws-page-head' });
  heading.append(
    makeElement(doc, 'div', { className: 'bb-minutes-eyebrow', textContent: page?.source ?? '正本の議事録' }),
    makeElement(doc, 'h1', { textContent: '議事録' }),
    makeElement(doc, 'p', { className: 'bb-minutes-lead', textContent: '新しい会議から読み、確認待ちを見つけて確認します。' }),
  );
  const status = makeElement(doc, 'p', { className: 'bb-minutes-status', attrs: { role: 'status', 'aria-live': 'polite' } });
  const toolbar = makeElement(doc, 'div', {
    className: 'bb-minutes-toolbar',
    attrs: { role: 'search', 'aria-label': '議事録の絞り込みと並べ替え' },
  });
  const columns = makeElement(doc, 'div', { className: 'bb-minutes-columns' });
  const listPane = makeElement(doc, 'section', {
    className: 'bb-minutes-list-pane',
    attrs: { 'aria-label': '議事録', tabindex: '-1' },
  });
  const detailPane = makeElement(doc, 'section', { className: 'bb-minutes-detail-pane', attrs: { 'aria-label': '議事録詳細' } });
  let createProjectBox = null;
  let createParticipantBox = null;
  const cleanupCreateProject = () => {
    createProjectBox?.destroy();
    createProjectBox = null;
    createParticipantBox?.destroy();
    createParticipantBox = null;
    refreshCreateParticipantOptions = undefined;
    refreshParticipantFacts = undefined;
    refreshActorLabels = [];
    detailEditButton = null;
  };
  const detailDrawer = tablePage ? workspaceKit.workspaceInputFrame(doc, {
    title: '議事録の詳細', showTitle: false, tools: [detailNotice],
    beforeClose: () => requestLeave(() => detailDrawer.close()),
    onClose: () => { drawerCloseGeneration += 1; cleanupCreateProject(); advanceDetailGeneration(); draft = null; state.editingMinutesId = null; setDetailTools(); },
    opener: () => listPane.querySelector('.mp-row[aria-expanded="true"]') ?? listPane,
  }) : detailPresentation === 'drawer' ? workspaceDetailDrawer(doc, {
    title: '議事録の詳細', onClose: () => {
      if (pendingWrite) advanceDetailGeneration();
      cleanupCreateProject();
    }, opener: () => detailPane.querySelector('.bb-minutes-create-form') ? toolbar.querySelector('.bb-minutes-button.is-primary') : listPane.querySelector('.bb-minutes-meeting-item.is-selected') ?? listPane,
  }) : null;
  if (detailDrawer) {
    if (searchBand) detailDrawer.dialog.classList.add('bb-ws-search-band-drawer');
    // The table page drawer is one sheet of paper. Its view is named on the dialog (detail, edit or create).
    if (tablePage) detailDrawer.dialog.classList.add('mp-drawer');
    columns.classList.add('bb-minutes-details-in-drawer');
    columns.append(listPane);
    const scope = makeElement(doc, 'div', { className: 'bb-minutes-screen bb-minutes-drawer-content' });
    if (compact) scope.classList.add('bb-ws-neutral-controls');
    scope.append(detailPane);
    if (tablePage) {
      scope.classList.add('mp-drawer-content');
      detailDrawer.fields.classList.add('mp-detail-fields');
      detailDrawer.fields.append(scope);
    } else detailDrawer.setContent(scope);
  } else columns.append(listPane, detailPane);
  if (compact || tablePage) screen.append(heading, toolbar, status, columns);
  else screen.append(heading, status, toolbar, columns);
  root.replaceChildren(screen);

  function filterField(label, control, className = '') {
    const field = makeElement(doc, 'div', { className: `bb-minutes-filter-field${className ? ` ${className}` : ''}` });
    field.append(makeElement(doc, 'span', { className: 'bb-minutes-label', textContent: label }), control);
    return field;
  }

  function filterCombobox(label, options, value, onChange) {
    return workspaceCombobox(doc, { label, options, value, showCount: !searchBand, className: 'bb-minutes-filter-combobox', onChange });
  }

  const keyword = makeElement(doc, 'input', {
    className: 'bb-minutes-input bb-minutes-filter-keyword',
    type: 'search',
    attrs: useServerSearch
      ? { 'aria-label': '会議名・参加者・本文で探す', placeholder: '会議名・参加者・本文', autocomplete: 'off' }
      : { 'aria-label': '会議名・議事録名で絞り込む', placeholder: '会議名・議事録名', autocomplete: 'off' },
  });
  function cancelSearchTimer() {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = null;
  }
  function commitServerQuery() {
    cancelSearchTimer();
    if (disposed) return;
    const next = state.filters.query.trim();
    if (next === committedQuery) return;
    committedQuery = next;
    void loadMeetings();
  }
  function scheduleServerQuery() {
    cancelSearchTimer();
    if (composingKeyword) return;
    searchTimer = setTimeout(commitServerQuery, SERVER_SEARCH_DEBOUNCE_MS);
  }
  keyword.addEventListener('input', (event) => {
    state.filters.query = keyword.value;
    if (!useServerSearch) { renderList(); return; }
    if (composingKeyword || event?.isComposing) return;
    scheduleServerQuery();
  });
  if (useServerSearch) {
    keyword.addEventListener('compositionstart', () => { composingKeyword = true; cancelSearchTimer(); });
    keyword.addEventListener('compositionend', () => {
      composingKeyword = false;
      state.filters.query = keyword.value;
      scheduleServerQuery();
    });
  }
  // Server search results already matched the keyword on fields the list does not carry
  // (participants, body), so the client keeps every other filter but not the keyword.
  const matchesLocalFilters = useServerSearch
    ? (entry, filters) => matchesFilters(entry, { ...filters, query: '' })
    : matchesFilters;
  const fromInput = makeElement(doc, 'input', { className: 'bb-minutes-input', type: 'date', attrs: { 'aria-label': '期間の始め' } });
  const toInput = makeElement(doc, 'input', { className: 'bb-minutes-input', type: 'date', attrs: { 'aria-label': '期間の終わり' } });
  fromInput.addEventListener('change', () => { state.filters.from = fromInput.value; renderList(); });
  toInput.addEventListener('change', () => { state.filters.to = toInput.value; renderList(); });
  const period = makeElement(doc, 'span', { className: 'bb-minutes-filter-period' });
  period.append(fromInput, makeElement(doc, 'span', { className: 'bb-minutes-filter-period-sep', textContent: '〜', attrs: { 'aria-hidden': 'true' } }), toInput);
  const participantBox = filterCombobox('参加者', [{ value: '', label: 'すべての参加者' }], '', (value) => { state.filters.participant = value; renderList(); });
  const statusBox = filterCombobox('確認の状態', STATE_FILTERS, '', (value) => { state.filters.status = value; renderList(); });
  const sortBox = filterCombobox('並べ替え', SORTS, state.sort, (value) => { state.sort = value; renderList(); });
  const hostSlot = makeElement(doc, 'div', { className: 'bb-minutes-filter-host' });
  const participantField = filterField('参加者', participantBox.root);
  const statusField = filterField('確認の状態', statusBox.root);
  const reset = button(doc, '条件を外す', () => clearFilters(), { className: 'bb-minutes-button bb-minutes-filter-reset' });
  const keywordField = filterField('キーワード', keyword, 'is-keyword');
  const sortField = filterField('並べ替え', sortBox.root);
  let compactToolbar = null;
  if (compact && !tablePage) {
    const filters = makeElement(doc, 'div', { className: 'bb-minutes-compact-filters' });
    filters.append(hostSlot, filterField('期間', period, 'is-period'), participantField, statusField);
    compactToolbar = searchBand ? workspaceSearchBand(doc, { root: toolbar, query: keyword, filters, sort: sortBox, reset, onResetSort: () => { state.sort = SORTS[0].value; renderList(); } }) : workspaceCompactToolbar(doc, { root: toolbar, query: keyword, filters, sort: sortBox, reset });
  } else if (!tablePage) toolbar.append(keywordField, hostSlot, filterField('期間', period, 'is-period'), participantField, statusField, sortField, reset);
  const hostBoxes = new Map();
  if (tablePage) {
    pageUI = createMinutesPage({ doc, state, screen, toolbar, listPane, keyword, clock,
      hostFilters: currentHostFilters,
      participantDisplay,
      principalIds: () => typeof participantIdentities === 'function' ? participantIdentities() : [typeof currentPrincipalId === 'function' ? currentPrincipalId() : currentPrincipalId],
      projectContext: meeting => {
        if (typeof meetingProject === 'function') return meetingProject(meeting);
        const label = meetingLabelText(meetingLabel, meeting).replace(/^プロジェクト:\s*/u, '');
        return { label };
      },
      sortMeetings, matchesFilters: matchesLocalFilters, serverSearchActive: () => serverSearchActive(), listState: minutesListState, versionNumber: listedVersionNumber,
      onRender: renderList, onCreate: () => runLeave(renderCreateForm), canCreate,
      appendCreateUnavailable, onOpen: id => runLeave(() => loadDetail(id)), recommendGrouping,
      initialView, onViewChange,
    });
  }

  function requestLeave(action) {
    if (tablePage && draft?.saving) return false;
    if (!tablePage || !draft || draft.body === draft.original) return true;
    pendingLeave = action;
    let notice = detailDrawer.dialog.querySelector('.mp-unsaved');
    if (!notice) {
      notice = makeElement(doc, 'div', { className: 'mp-unsaved', attrs: { role: 'alert' } });
      notice.append(makeElement(doc, 'p', { textContent: '保存していない変更があります。' }));
      notice.append(button(doc, '編集を続ける', () => { pendingLeave = null; notice.remove(); detailDrawer.dialog.setAttribute('closedby','any'); detailPane.querySelector('textarea')?.focus(); }));
      notice.append(button(doc, '変更を破棄', () => {
        const next = pendingLeave; pendingLeave = null; draft = null; state.editingMinutesId = null; notice.remove(); detailDrawer.dialog.setAttribute('closedby','any'); next?.();
      }));
      detailDrawer.footer.prepend(notice);
    }
    detailDrawer.dialog.setAttribute('closedby','none');
    notice.querySelector('button')?.focus();
    return false;
  }
  function runLeave(action) { if (requestLeave(action)) action(); }
  function setDetailTools(...tools) {
    identifiersSurface?.destroy(); identifiersSurface = null;
    detailDrawer?.setTools?.(detailNotice, ...tools);
  }
  function setDrawerView(view) {
    if (tablePage) detailDrawer.dialog.setAttribute('data-minutes-drawer', view);
  }
  // 管理番号 (meeting, minutes and version IDs) sit behind the drawer's "more" icon, not under the body.
  function identifiersButton(detail, documentRecord, selected) {
    const rows = [['会議', detail?.meeting?.meeting_id], ['議事録', documentRecord?.minutes_id], ['版', selected?.version_id]]
      .filter(([, value]) => typeof value === 'string' && value);
    if (!rows.length) return null;
    const more = workspaceKit.workspaceButton(doc, { attrs: { 'aria-label': '管理番号を見る', title: '管理番号' } });
    more.append(workspaceKit.workspaceActionIcon(doc, 'more'));
    const content = makeElement(doc, 'div', { className: 'mp-identifiers' });
    content.append(makeElement(doc, 'p', { className: 'mp-identifiers-title', textContent: '管理番号' }));
    for (const [label, value] of rows) {
      const row = makeElement(doc, 'div', { className: 'mp-identifiers-row' });
      row.append(makeElement(doc, 'span', { textContent: label }), makeElement(doc, 'code', { textContent: value }));
      content.append(row);
    }
    const copy = workspaceKit.workspaceButton(doc, { text: 'まとめてコピー', size: 'compact', onClick: async () => {
      try {
        const clipboard = doc.defaultView?.navigator?.clipboard;
        if (typeof clipboard?.writeText !== 'function') throw new Error('clipboard unavailable');
        await clipboard.writeText(rows.map(([label, value]) => `${label}: ${value}`).join('\n'));
        copy.textContent = 'コピーしました';
      } catch { copy.textContent = 'コピーできませんでした'; }
    } });
    content.append(copy);
    more.addEventListener('click', (event) => {
      identifiersSurface ??= workspaceKit.workspaceAnchoredPopover(doc, { anchor: more, content, label: '管理番号', align: 'end', width: 320 });
      if (identifiersSurface.isOpen) identifiersSurface.close();
      else identifiersSurface.open({ focus: event?.detail === 0 });
    });
    return more;
  }
  function decorateDetailTools(documentRecord, selected, versions, detail) {
    const more = identifiersButton(detail, documentRecord, selected);
    const native = selected && typeof selected.body === 'string' && !isRecord(selected.source_ref);
    const latest = documentRecord.current_version_id === selected?.version_id;
    const editing = state.editingMinutesId === documentRecord.minutes_id;
    // While editing, the only way out is the footer's やめる, so the pencil is not shown.
    if (editing || !native || !latest || documentRecord.withdrawal || !canEdit(detail, documentRecord)) { detailEditButton = null; setDetailTools(more); return; }
    const edit = workspaceKit.workspaceButton(doc, {
      disabled: Boolean(activeDocumentAction),
      attrs: { 'aria-label': '本文を編集する', title: '本文を編集する' },
      onClick: () => {
        if (activeDocumentAction) return;
        state.editingMinutesId = documentRecord.minutes_id;
        draft = { original: selected.body, body: selected.body };
        rerender(detail, documentRecord, selected);
      },
    });
    edit.append(workspaceKit.workspaceActionIcon(doc, 'edit'));
    detailEditButton = edit;
    setDetailTools(edit, more);
  }


  function currentHostFilters() {
    let filters = hostFilters;
    if (typeof filters === 'function') {
      try { filters = filters(); } catch { filters = []; }
    }
    return (Array.isArray(filters) ? filters : []).filter((filter) => isRecord(filter) && text(filter.id));
  }

  // With serverSearch the keyword is answered by the host, so it is not a client-side narrowing.
  function clientFiltersActive() {
    return Object.keys(EMPTY_FILTERS).some((key) => !(useServerSearch && key === 'query') && Boolean(state.filters[key]));
  }

  function serverSearchActive() {
    return useServerSearch && Boolean(state.searchQuery);
  }

  function filtersActive() {
    const local = searchBand ? Object.keys(EMPTY_FILTERS).some(key => key !== 'query' && Boolean(state.filters[key])) : clientFiltersActive() || serverSearchActive();
    return local || currentHostFilters().some(filter => filter.placement !== 'scope' && (filter.multiple ? filter.values?.length : text(filter.value)));
  }

  function clearFilters() {
    state.filters = { ...EMPTY_FILTERS, ...(searchBand ? { query: state.filters.query } : {}) };
    keyword.value = state.filters.query;
    fromInput.value = '';
    toInput.value = '';
    for (const filter of currentHostFilters()) {
      if (searchBand && filter.placement === 'scope') continue;
      if (typeof filter.onChange === 'function' && (filter.multiple ? filter.values?.length : text(filter.value))) filter.onChange(filter.multiple ? [] : '');
    }
    renderList();
    if (useServerSearch) commitServerQuery();
  }

  function renderToolbar(meetings) {
    const hosts = currentHostFilters();
    const seen = new Set();
    for (const filter of hosts) {
      const id = text(filter.id);
      seen.add(id);
      const options = Array.isArray(filter.options) ? filter.options : [];
      const value = text(filter.value);
      let entry = hostBoxes.get(id);
      if (!entry) {
        const box = workspaceCombobox(doc, {
          label: text(filter.label, id),
          options,
          value, multiple: filter.multiple === true, values: filter.values,
          renderIcon: filter.renderIcon, showHints: filter.showHints !== false,
          showCount: searchBand ? false : filter.showCount !== false,
          align: filter.placement === 'scope' ? 'end' : 'start',
          searchable: filter.placement === 'scope' ? false : 'auto',
          placeholder: text(filter.placeholder, '選択してください'),
          className: 'bb-minutes-filter-combobox',
          onChange: (next) => {
            const current = currentHostFilters().find((candidate) => text(candidate.id) === id);
            if (typeof current?.onChange === 'function') current.onChange(next);
          },
        });
        entry = { box, field: filterField(text(filter.label, id), box.root) };
        hostBoxes.set(id, entry);
      }
      entry.box.update({ options, value, values: filter.values, disabled: filter.disabled === true });
    }
    for (const [id, entry] of hostBoxes) {
      if (seen.has(id)) continue;
      entry.box.destroy();
      hostBoxes.delete(id);
    }
    const inlineHosts = hosts.filter(filter => !searchBand || filter.placement !== 'scope');
    const scopeHosts = searchBand ? hosts.filter(filter => filter.placement === 'scope') : [];
    const reconcile = (parent, children) => {
      if (!parent) return;
      if (children.length !== parent.children.length || children.some((child, index) => parent.children[index] !== child)) parent.replaceChildren(...children);
    };
    reconcile(hostSlot, inlineHosts.map(filter => hostBoxes.get(text(filter.id)).field));
    reconcile(compactToolbar?.scopeSlot, scopeHosts.map(filter => hostBoxes.get(text(filter.id)).box.root));
    hostSlot.hidden = inlineHosts.length === 0;

    // Offer only the conditions the loaded records can answer (P9).
    const participants = [...new Set(meetings.flatMap(participantsOf))]
      .sort((left, right) => left.localeCompare(right, 'ja', { numeric: true }));
    if (state.filters.participant && !participants.includes(state.filters.participant)) state.filters.participant = '';
    participantBox.update({
      options: [{ value: '', label: 'すべての参加者' }, ...participants.map(participantOption)],
      value: state.filters.participant,
    });
    participantField.hidden = participants.length === 0;
    const hasStates = meetings.some((entry) => listState(entry));
    if (!hasStates) state.filters.status = '';
    statusBox.update({ value: state.filters.status });
    statusField.hidden = !hasStates;
    sortBox.update({ value: state.sort });
    reset.hidden = !filtersActive();
    compactToolbar?.setFiltered(filtersActive());
    compactToolbar?.setSorted?.(state.sort !== SORTS[0].value);
  }

  function clock() {
    try {
      const value = typeof now === 'function' ? now() : new Date();
      if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
    } catch {
      /* use the runtime clock */
    }
    return new Date();
  }

  function setStatus(message, kind = '') {
    status.textContent = message;
    status.className = `bb-minutes-status${kind ? ` is-${kind}` : ''}`;
    if (tablePage && detailDrawer.dialog.open) {
      detailNotice.textContent = kind === 'success' ? '保存しました' : '';
      if (kind === 'error' && !state.detailError) {
        detailPane.querySelector('.mp-save-error')?.remove();
        detailPane.prepend(makeElement(doc,'p',{className:'mp-save-error bb-minutes-warning',textContent:message,attrs:{role:'alert'}}));
      }
    }
    status.hidden = (compact || tablePage) && kind !== 'error' && (/^(?:(?:\d+件の会議|会議詳細)を読み込みました。|まだ議事録はありません。)$/.test(message) || (Boolean(detailDrawer) && message === '会議詳細を読み込んでいます。'));
  }

  async function call(path, init = {}) {
    if (!request) throw new Error('ホストに接続できません。');
    const headers = { Accept: 'application/json', ...(init.headers ?? {}) };
    if (token) headers['X-Brainbase-Review-Token'] = token;
    let response;
    try {
      response = await request(`${base}${path}`, { ...init, headers });
    } catch {
      throw new Error('ホストに接続できません。');
    }
    let payload = null;
    try { payload = await response.json(); } catch { /* handled below */ }
    if (!response.ok) throw createHttpError(response.status, payload);
    if (payload === null) throw new Error('ホストの応答を読み取れません。');
    return payload;
  }

  async function mutate(path, body) {
    return call(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey() },
      body: JSON.stringify(body),
    });
  }

  function clear(node) { if (node === detailPane) cleanupCreateProject(); node.replaceChildren(); return node; }

  function canCreate() {
    if (typeof canCreateMeeting === 'function') {
      try {
        return canCreateMeeting() === true;
      } catch {
        return false;
      }
    }
    return canCreateMeeting !== false;
  }

  /** One short reason from the host, shown beside a create button that cannot be pressed. */
  function createReason() {
    if (typeof createUnavailableReason === 'function') {
      try {
        return text(createUnavailableReason());
      } catch {
        return '';
      }
    }
    return text(createUnavailableReason);
  }

  function appendCreateUnavailable(parent) {
    const reason = createReason();
    if (!reason) return;
    const id = `bb-minutes-create-reason-${++createReasonSequence}`;
    parent.append(
      makeElement(doc, 'button', {
        className: 'bb-minutes-button is-primary',
        textContent: '会議を作成',
        type: 'button',
        disabled: true,
        attrs: { type: 'button', 'aria-describedby': id },
      }),
      makeElement(doc, 'span', { className: 'bb-minutes-create-reason', textContent: reason, attrs: { id } }),
    );
  }

  function editDecision(detail, documentRecord) {
    if (typeof canEditMinutes === 'function') {
      try {
        const result = canEditMinutes({ meeting: detail?.meeting ?? null, document: documentRecord ?? null });
        if (isRecord(result)) {
          return { allowed: result.allowed === true, reason: result.reason };
        }
        return { allowed: result === true };
      } catch {
        return { allowed: false };
      }
    }
    return { allowed: canEditMinutes !== false };
  }

  function canEdit(detail, documentRecord) {
    return editDecision(detail, documentRecord).allowed;
  }

  function viewerId() {
    try {
      const value = typeof currentPrincipalId === 'function' ? currentPrincipalId() : currentPrincipalId;
      return text(value);
    } catch {
      return '';
    }
  }

  // The server decides; the screen only hides the button from people it already knows it will refuse.
  function mayWithdraw(documentRecord) {
    const viewer = viewerId();
    return !viewer || viewer === text(documentRecord?.created_actor_id);
  }

  function stateChip(versionStatus, { detailed = false } = {}) {
    const label = detailed && versionStatus.detail ? versionStatus.detail : versionStatus.label;
    return makeElement(doc, 'span', {
      className: `bb-minutes-state is-${versionStatus.tone}`,
      textContent: label,
    });
  }

  function appendLinePart(line, node) {
    if (line.children.length) line.append(makeElement(doc, 'span', { className: 'bb-minutes-line-sep', textContent: ' · ' }));
    line.append(node);
  }

  // Keep source notices compact; each distinct notice is shown once across documents.
  function appendReadOnlyNotice(parent, version, detail, documentRecord, shownNotices) {
    const source = isRecord(version?.source_ref) ? version.source_ref : null;
    const { allowed, reason } = editDecision(detail, documentRecord);
    const needsProject = reason === 'project_selection_required';
    const url = httpUrl(source?.locator);
    const provider = text(source?.provider, '元の記録');
    const notice = makeElement(doc, 'div', { className: 'bb-minutes-edit-guard is-info' });
    function appendOnce(key, message) {
      if (shownNotices.has(key)) return null;
      shownNotices.add(key);
      const line = makeElement(doc, 'p', { textContent: message });
      notice.append(line);
      return line;
    }

    if (!allowed) {
      if (needsProject) {
        appendOnce('project-selection', '確認・編集するには、プロジェクトを1つ選んでください。');
      } else {
        appendOnce('permission', 'この画面では読むことだけができます。確認はプロジェクトの編集権限がある人が行います。');
      }
    }
    if (url) {
      const line = appendOnce(url, '本文は元の記録にあります。本文を直すときは、元の記録で編集してください。');
      line?.append(makeElement(doc, 'a', {
        className: 'bb-minutes-source-link',
        textContent: `元の記録を開く（${provider}）`,
        attrs: { href: url, target: '_blank', rel: 'noopener noreferrer' },
      }));
    } else if (source) {
      appendOnce('external-source', '本文を直すときは、議事録を取り込んだ元で編集してください。');
    } else if (!allowed && !needsProject) {
      appendOnce('body-permission', '本文を直すのも、プロジェクトの編集権限がある人です。');
    }
    if (notice.children.length) parent.append(notice);
  }

  function hasConnections() {
    return typeof meetingConnections === 'function';
  }

  function currentConnections(meeting) {
    const value = state.connections;
    return value && value.meetingId === meeting?.meeting_id ? value.rows : null;
  }

  function connectionLink(item, className) {
    if (!item.href) return makeElement(doc, 'span', { className, textContent: item.label });
    const external = /^https?:/iu.test(item.href);
    return makeElement(doc, 'a', {
      className,
      textContent: item.label,
      attrs: {
        href: item.href,
        target: external ? '_blank' : undefined,
        rel: external ? 'noopener noreferrer' : undefined,
      },
    });
  }

  function connectionValue(row) {
    if (!row) return makeElement(doc, 'p', { className: 'bb-minutes-connection-note', textContent: '読み込んでいます' });
    if (row.status === 'recorded') {
      const list = makeElement(doc, 'ul', { className: 'bb-minutes-connection-items' });
      for (const item of row.items) {
        const entry = makeElement(doc, 'li');
        entry.append(connectionLink(item, 'bb-minutes-connection-link'));
        if (item.detail) entry.append(makeElement(doc, 'span', { className: 'bb-minutes-connection-detail', textContent: item.detail }));
        list.append(entry);
      }
      return list;
    }
    const label = row.status === 'none' ? 'なし' : row.status === 'unavailable' ? '読み込めません' : '記録なし';
    return makeElement(doc, 'p', {
      className: `bb-minutes-connection-note is-${row.status}`,
      textContent: row.reason ? `${label}（${row.reason}）` : label,
    });
  }

  function fillConnections(slot, rows) {
    slot.replaceChildren(makeElement(doc, 'h3', { className: 'bb-minutes-connections-title', textContent: 'この会議から' }));
    const list = makeElement(doc, 'div', { className: 'bb-minutes-connection-list' });
    // In the drawer, the project is already under the title and judgments are in 決定と未決.
    // Only recorded links are listed, and the section is hidden when none exist.
    const shown = tablePage
      ? CONNECTION_ROWS.filter(([key]) => key !== 'project' && key !== 'decisions' && rows?.[key]?.status === 'recorded')
      : CONNECTION_ROWS;
    if (tablePage) slot.hidden = shown.length === 0;
    for (const [key, label] of shown) {
      const row = makeElement(doc, 'div', { className: 'bb-minutes-connection-row', attrs: { 'data-connection': key } });
      row.append(
        makeElement(doc, 'span', { className: 'bb-minutes-connection-label', textContent: label }),
        connectionValue(rows ? rows[key] : null),
      );
      list.append(row);
    }
    slot.append(list);
  }

  function fillRailProject(slot, meeting) {
    const project = currentConnections(meeting)?.project;
    const item = project?.status === 'recorded' ? project.items.find((candidate) => candidate.href) : null;
    if (item) {
      slot.textContent = '';
      slot.replaceChildren(connectionLink(item, 'bb-minutes-source-link'));
      return;
    }
    const label = meetingLabelText(meetingLabel, meeting);
    slot.replaceChildren();
    slot.textContent = label || 'プロジェクトは記録されていません';
  }

  async function loadConnections(detail, isCurrentRequest) {
    const meetingId = detail.meeting.meeting_id;
    state.connections = { meetingId, rows: null };
    let rows;
    try {
      rows = normalizeConnections(await meetingConnections({
        meeting: detail.meeting,
        minutes: detail.minutes,
        versions: detail.versions,
      }));
    } catch {
      rows = normalizeConnections(null);
    }
    if (!isCurrentRequest() || state.connections?.meetingId !== meetingId) return;
    state.connections = { meetingId, rows };
    if (connectionsSlot) fillConnections(connectionsSlot, rows);
    if (railProjectSlot && railProjectMeeting?.meeting_id === meetingId) fillRailProject(railProjectSlot, railProjectMeeting);
  }

  function hasParticipants() {
    return isRecord(meetingParticipants) && typeof meetingParticipants.read === 'function';
  }

  function currentParticipants(meeting) {
    const value = state.participants;
    return value && value.meetingId === meeting?.meeting_id ? value : null;
  }

  function participantError(error, fallback) {
    const reason = text(error?.message);
    return reason && !/^[a-z_]+$/u.test(reason) ? reason : fallback;
  }

  function fillParticipants(slot, meeting) {
    const current = currentParticipants(meeting);
    const value = current?.value ?? null;
    const recordedIds = participantsOf({ meeting });
    const noLinks = value?.status === 'none';
    slot.hidden = noLinks && (!tablePage || !recordedIds.length);
    if (noLinks) {
      slot.replaceChildren(...(slot.hidden ? [] : [
        makeElement(doc, 'span', { textContent: recordedIds.map(participantText).join('、') }),
      ]));
      return;
    }
    const row = makeElement(doc, 'div', { className: 'bb-minutes-participants-row' });
    if (!tablePage) row.append(makeElement(doc, 'span', { className: 'bb-minutes-connection-label', textContent: '参加者' }));
    if (value?.status !== 'recorded') {
      if (recordedIds.length) {
        row.append(makeElement(doc, 'span', { textContent: recordedIds.map(participantText).join('、') }));
      } else if (!value) {
        row.append(makeElement(doc, 'p', { className: 'bb-minutes-connection-note', textContent: '読み込んでいます' }));
      }
      if (value?.status === 'unavailable') {
        row.append(makeElement(doc, 'p', { className: 'bb-minutes-connection-note is-unavailable', textContent: '参加者を読み込めませんでした' }));
      }
      slot.replaceChildren(row);
      return;
    }
    const list = makeElement(doc, 'ul', { className: 'bb-minutes-participant-items' });
    for (const participant of value.participants) {
      const display = participantText(participant.displayName);
      const entry = makeElement(doc, 'li', { attrs: { 'data-participant-state': participant.state } });
      if (participant.state === 'linked') {
        entry.append(connectionLink({ label: participant.name, href: participant.href }, 'bb-minutes-connection-link'));
        if (participant.name !== participant.displayName) {
          entry.append(makeElement(doc, 'span', { className: 'bb-minutes-connection-detail', textContent: `（${participant.displayName}）` }));
        }
      } else if (participant.state === 'unconfirmed') {
        const open = current.openName === participant.displayName;
        const badge = button(doc, `${display}（未確認）`, () => toggleParticipantPanel(meeting, participant.displayName), {
          className: 'bb-minutes-participant-badge',
          attrs: { 'aria-expanded': open ? 'true' : 'false' },
        });
        entry.append(badge);
      } else {
        entry.append(makeElement(doc, 'span', { textContent: display }));
        entry.append(makeElement(doc, 'span', { className: 'bb-minutes-connection-detail', textContent: '（人ではない）' }));
      }
      if (participant.removable && typeof meetingParticipants.unlink === 'function') {
        entry.append(button(doc, '取り消す', () => void unlinkParticipant(meeting, participant), { className: 'bb-minutes-participant-undo' }));
      }
      list.append(entry);
    }
    row.append(list);
    const children = [row];
    if (value.redrafting) {
      children.push(makeElement(doc, 'p', { className: 'bb-minutes-connection-note', textContent: '名前を結んだので、この議事録を作り直しています。' }));
    }
    if (current.notice) {
      children.push(makeElement(doc, 'p', { className: 'bb-minutes-participant-notice', textContent: current.notice, attrs: { role: 'status' } }));
    }
    if (current.openName && value.participants.some((participant) => participant.state === 'unconfirmed' && participant.displayName === current.openName)) {
      children.push(renderParticipantPanel(meeting, current));
    }
    slot.replaceChildren(...children);
  }

  function refreshParticipants(meeting) {
    if (participantsSlot && state.detail?.meeting?.meeting_id === meeting.meeting_id) fillParticipants(participantsSlot, meeting);
  }

  async function loadParticipants(detail, isCurrentRequest, { notice = '' } = {}) {
    const meetingId = detail.meeting.meeting_id;
    const previous = currentParticipants(detail.meeting);
    state.participants = { meetingId, value: previous?.value ?? null, openName: null, notice };
    let value;
    try {
      value = normalizeParticipants(await meetingParticipants.read({
        meeting: detail.meeting,
        minutes: detail.minutes,
        versions: detail.versions,
      }));
    } catch {
      value = { status: 'unavailable' };
    }
    if (!isCurrentRequest() || state.participants?.meetingId !== meetingId) return;
    state.participants = { ...state.participants, value };
    refreshParticipants(detail.meeting);
  }

  function reloadParticipants(meeting, notice) {
    const detail = state.detail;
    if (!detail || detail.meeting?.meeting_id !== meeting.meeting_id) return Promise.resolve();
    return loadParticipants(detail, () => state.detail?.meeting?.meeting_id === meeting.meeting_id, { notice });
  }

  function toggleParticipantPanel(meeting, displayName) {
    const current = currentParticipants(meeting);
    if (!current) return;
    const closing = current.openName === displayName;
    state.participants = { ...current, openName: closing ? null : displayName, panel: closing ? null : { status: 'loading' }, notice: '' };
    refreshParticipants(meeting);
    if (!closing) void loadCandidates(meeting, displayName);
  }

  async function loadCandidates(meeting, displayName) {
    let panel;
    try {
      if (typeof meetingParticipants.candidates !== 'function') throw new Error('候補を読み込めませんでした');
      const value = await meetingParticipants.candidates({ meeting }, displayName);
      if (!isRecord(value)) throw new Error('候補を読み込めませんでした');
      const others = Number(value.other_meetings);
      panel = {
        status: 'ready',
        people: normalizeCandidateList(value.people, 'entity_id'),
        contacts: normalizeCandidateList(value.contacts, 'contact_id'),
        companies: normalizeCandidateList(value.companies, 'entity_id'),
        otherMeetings: Number.isInteger(others) && others > 0 ? others : 0,
      };
    } catch (error) {
      panel = { status: 'error', message: participantError(error, '候補を読み込めませんでした') };
    }
    const current = currentParticipants(meeting);
    if (!current || current.openName !== displayName) return;
    state.participants = { ...current, panel: { ...panel, name: current.panel?.name ?? displayName } };
    refreshParticipants(meeting);
  }

  function candidateRow(name, evidence, actionLabel, onClick, busy) {
    const item = makeElement(doc, 'li', { className: 'bb-minutes-participant-candidate' });
    const body = makeElement(doc, 'div');
    body.append(makeElement(doc, 'strong', { textContent: name }));
    if (evidence.length) body.append(makeElement(doc, 'span', { className: 'bb-minutes-connection-detail', textContent: evidence.join('・') }));
    item.append(body, button(doc, actionLabel, onClick, { disabled: busy }));
    return item;
  }

  function renderParticipantPanel(meeting, current) {
    const displayName = current.openName;
    const panelState = current.panel ?? { status: 'loading' };
    const busy = panelState.busy === true;
    const panel = makeElement(doc, 'div', {
      className: 'bb-minutes-participant-panel',
      attrs: { role: 'group', 'aria-label': `${displayName}を人物に結ぶ` },
    });
    panel.append(makeElement(doc, 'p', { className: 'bb-minutes-participant-panel-title', textContent: `「${displayName}」は誰ですか` }));
    if (panelState.status === 'loading') {
      panel.append(makeElement(doc, 'p', { className: 'bb-minutes-connection-note', textContent: '候補を読み込んでいます' }));
    } else if (panelState.status === 'error' && !panelState.people) {
      panel.append(makeElement(doc, 'p', { className: 'bb-minutes-connection-note is-unavailable', textContent: panelState.message, attrs: { role: 'alert' } }));
    }
    if (panelState.people) {
      if (panelState.otherMeetings > 0) {
        panel.append(makeElement(doc, 'p', {
          className: 'bb-minutes-participant-others',
          textContent: `同じ表示名の議事録があと${panelState.otherMeetings}件あります。結ぶとそれらも作り直します。`,
        }));
      }
      const list = makeElement(doc, 'ul', { className: 'bb-minutes-participant-candidates' });
      for (const person of panelState.people) {
        list.append(candidateRow(person.name, person.evidence, 'この人', () => void linkParticipant(meeting, displayName, { action: 'person', entity_id: person.id }), busy));
      }
      for (const contact of panelState.contacts) {
        const evidence = contact.evidence.length ? contact.evidence : contact.company ? [`名刺：${contact.company}`] : ['名刺'];
        list.append(candidateRow(contact.name, evidence, 'この名刺の名前で登録', () => void linkParticipant(meeting, displayName, { action: 'new_person', name: contact.name, contact_id: contact.id }), busy));
      }
      if (!panelState.people.length && !panelState.contacts.length) {
        panel.append(makeElement(doc, 'p', { className: 'bb-minutes-connection-note', textContent: '人物と名刺に、それらしい候補はありませんでした。' }));
      } else {
        panel.append(list);
      }
      const form = makeElement(doc, 'div', { className: 'bb-minutes-participant-new' });
      const field = labelInput(doc, '新しい人として登録する名前', { value: panelState.name ?? displayName, name: 'participant_name' });
      field.input.addEventListener('input', () => {
        const latest = currentParticipants(meeting);
        if (latest?.panel) latest.panel.name = field.input.value;
      });
      form.append(field.wrapper, button(doc, '新しい人として登録', () => void linkParticipant(meeting, displayName, {
        action: 'new_person',
        name: text(field.input.value, displayName),
      }), { disabled: busy, className: 'bb-minutes-button is-primary' }));
      panel.append(form);
      const notPerson = makeElement(doc, 'div', { className: 'bb-minutes-participant-not-person' });
      notPerson.append(makeElement(doc, 'span', { className: 'bb-minutes-connection-label', textContent: '人ではない' }));
      for (const company of panelState.companies) {
        notPerson.append(button(doc, `${company.name}（会社）に結ぶ`, () => void linkParticipant(meeting, displayName, { action: 'company', entity_id: company.id }), { disabled: busy }));
      }
      notPerson.append(button(doc, '結ばない', () => void linkParticipant(meeting, displayName, { action: 'not_person' }), { disabled: busy }));
      panel.append(notPerson);
      if (panelState.message) {
        panel.append(makeElement(doc, 'p', { className: 'bb-minutes-connection-note is-unavailable', textContent: panelState.message, attrs: { role: 'alert' } }));
      }
      if (panelState.existing) {
        panel.append(candidateRow(panelState.existing.name, ['同じ名前の人がいます'], 'この人', () => void linkParticipant(meeting, displayName, { action: 'person', entity_id: panelState.existing.id }), busy));
      }
    }
    panel.append(button(doc, 'あとで', () => toggleParticipantPanel(meeting, displayName), { className: 'bb-minutes-button is-quiet' }));
    return panel;
  }

  function setPanel(meeting, displayName, patch) {
    const current = currentParticipants(meeting);
    if (!current || current.openName !== displayName) return false;
    state.participants = { ...current, panel: { ...current.panel, ...patch } };
    refreshParticipants(meeting);
    return true;
  }

  function redraftNotice(result, done) {
    const count = Number(result?.redraft?.meetings);
    return Number.isInteger(count) && count > 0
      ? `${done}議事録${count}件を作り直します（数分かかります）。`
      : `${done}`;
  }

  async function linkParticipant(meeting, displayName, input) {
    if (typeof meetingParticipants.link !== 'function') return;
    if (!setPanel(meeting, displayName, { busy: true, message: '', existing: null })) return;
    try {
      const result = await meetingParticipants.link({ meeting }, { display_name: displayName, ...input });
      const linkedName = text(result?.linked?.name);
      await reloadParticipants(meeting, redraftNotice(result, linkedName ? `「${displayName}」を${linkedName}に結びました。` : `「${displayName}」を記録しました。`));
    } catch (error) {
      const existing = isRecord(error?.candidate) && text(error.candidate.entity_id) && text(error.candidate.name)
        ? { id: text(error.candidate.entity_id), name: text(error.candidate.name) }
        : null;
      setPanel(meeting, displayName, {
        busy: false,
        existing,
        message: existing ? '同じ名前の人がいます。この人で良ければ選んでください。' : participantError(error, '結べませんでした。もう一度試してください。'),
      });
    }
  }

  async function unlinkParticipant(meeting, participant) {
    try {
      const result = await meetingParticipants.unlink({ meeting }, {
        display_name: participant.displayName,
        ...(participant.entityId ? { entity_id: participant.entityId } : {}),
      });
      await reloadParticipants(meeting, redraftNotice(result, `「${participant.displayName}」の結び付きを取り消しました。`));
    } catch (error) {
      const current = currentParticipants(meeting);
      if (!current) return;
      state.participants = { ...current, notice: participantError(error, '取り消せませんでした。') };
      refreshParticipants(meeting);
    }
  }

  function appendLoadError(parent, message, retry) {
    const notice = makeElement(doc, 'div', {
      className: 'bb-minutes-load-error',
      attrs: { role: 'alert' },
    });
    notice.append(makeElement(doc, 'p', { textContent: message }));
    notice.append(button(doc, '再試行', () => { void retry(); }));
    parent.append(notice);
  }

  function renderMeetingRow(entry, { flat = false } = {}) {
    const meeting = entry.meeting;
    const timing = meetingTiming(entry);
    const item = makeElement(doc, 'button', {
      className: `bb-minutes-meeting-item${state.meetingId === meeting.meeting_id ? ' is-selected' : ''}`,
      type: 'button',
      attrs: { type: 'button' },
    });
    item.append(makeElement(doc, 'strong', {
      className: 'bb-minutes-item-title',
      textContent: text(meeting.title, '無題の会議'),
    }));
    const line = makeElement(doc, 'span', { className: 'bb-minutes-item-line' });
    if (timing.kind === 'scheduled') {
      // Without date headings the row carries its own date.
      const when = flat ? `${formatMonthDay(timing.date)} ${formatClock(timing.date)}` : formatClock(timing.date);
      appendLinePart(line, makeElement(doc, 'span', { textContent: when }));
    } else if (timing.kind === 'fallback' || (timing.kind === 'unregistered' && timing.date)) {
      appendLinePart(line, makeElement(doc, 'span', { textContent: unscheduledLabel(timing) }));
    }
    if (flat) {
      const updated = updatedTime(entry);
      appendLinePart(line, makeElement(doc, 'span', {
        className: 'bb-minutes-item-updated',
        textContent: updated ? `更新 ${formatMonthDay(updated)} ${formatClock(updated)}` : '更新日時は未記録',
      }));
    }
    const label = meetingLabelText(meetingLabel, meeting);
    if (label) appendLinePart(line, makeElement(doc, 'span', { className: 'bb-minutes-meeting-label', textContent: label }));
    const participantIds = participantsOf(entry);
    if (participantIds.length) appendLinePart(line, makeElement(doc, 'span', { textContent: participantIds.map(participantText).join('、') }));
    const rowState = listState(entry);
    if (rowState) appendLinePart(line, stateChip(rowState));
    const versionNumber = listedVersionNumber(entry);
    if (versionNumber >= 2) appendLinePart(line, makeElement(doc, 'span', { textContent: `第${versionNumber}版` }));
    const minutesCount = Array.isArray(entry.minutes) ? entry.minutes.length : 0;
    if (minutesCount >= 2) appendLinePart(line, makeElement(doc, 'span', { textContent: `議事録 ${minutesCount}件` }));
    item.append(line);
    item.addEventListener('click', () => void loadDetail(meeting.meeting_id));
    return item;
  }

  function appendMore(parent) {
    if (!state.nextCursor) return;
    if (state.moreError) {
      parent.append(makeElement(doc, 'p', {
        className: 'bb-minutes-error', textContent: state.moreError, attrs: { role: 'alert' },
      }));
      parent.append(button(doc, '一覧を再読み込み', () => loadMeetings({ restoreFocus: true })));
    }
    parent.append(button(doc, state.loading ? '読み込んでいます。' : 'もっと見る', () => loadMeetings({ append: true }), {
      disabled: state.loading,
    }));
  }

  function renderList() {
    pageUI?.capture();
    clear(listPane);
    if (tablePage) {
      const meetings = state.meetings.filter(entry => isRecord(entry?.meeting) && typeof entry.meeting.meeting_id === 'string' && !isWithdrawnMeetingEntry(entry));
      pageUI?.render(meetings);
      if (state.listError) appendLoadError(listPane, `会議一覧を読み込めませんでした。理由: ${state.listError}`, () => loadMeetings({ restoreFocus: true }));
      appendMore(listPane); return;
    }
    const head = makeElement(doc, 'div', { className: 'bb-minutes-pane-head' });
    const meetings = state.meetings.filter((entry) => isRecord(entry?.meeting) && typeof entry.meeting.meeting_id === 'string' && !isWithdrawnMeetingEntry(entry));
    renderToolbar(meetings);
    const visible = sortMeetings(meetings.filter(entry => matchesLocalFilters(entry, state.filters) && currentHostFilters().every(filter => typeof filter.matches !== 'function' || filter.matches(entry, filter.multiple ? filter.values ?? [] : filter.value))), state.sort);
    if (canCreate()) {
      head.append(button(doc, '会議を作成', () => renderCreateForm(), { className: 'bb-minutes-button is-primary' }));
    } else {
      appendCreateUnavailable(head);
    }
    const narrowed = clientFiltersActive();
    head.append(makeElement(doc, 'p', {
      className: 'bb-minutes-sort-note',
      textContent: `${narrowed ? `${meetings.length}件中${visible.length}件` : `${meetings.length}件`}${listCountNote(state.nextCursor, serverSearchActive())}`,
    }));
    if (compactToolbar) {
      const create = head.querySelector('button');
      if (create) create.append(workspaceActionIcon(doc, 'plus'));
      const reason = head.querySelector('.bb-minutes-create-reason');
      if (reason) {
        head.setAttribute('tabindex', '0'); head.setAttribute('role', 'group');
        head.setAttribute('aria-label', '会議を作成'); head.setAttribute('aria-describedby', reason.getAttribute('id'));
        head.setAttribute('title', reason.textContent);
      }
      compactToolbar.primary.replaceChildren(head);
    } else listPane.append(head);
    if (state.listError) {
      appendLoadError(listPane, `会議一覧を読み込めませんでした。理由: ${state.listError}`, () => loadMeetings({ restoreFocus: true }));
    }
    if (meetings.length === 0) {
      if (state.listError) return;
      listPane.append(makeElement(doc, 'p', {
        className: 'bb-minutes-empty',
        textContent: filtersActive()
          ? '条件に合う会議はありません。'
          : 'まだ議事録はありません。会議を取り込むと、ここに新しい順で並びます。',
      }));
      if (filtersActive() && !compact) listPane.append(button(doc, '条件を外す', () => clearFilters()));
      appendMore(listPane);
      return;
    }
    if (visible.length === 0) {
      listPane.append(makeElement(doc, 'p', { className: 'bb-minutes-empty', textContent: state.nextCursor ? '読み込んだ会議に条件に合うものはありません。' : '条件に合う会議はありません。' }));
      if (!compact) listPane.append(button(doc, '条件を外す', () => clearFilters()));
      appendMore(listPane);
      return;
    }
    const list = makeElement(doc, 'div', { className: 'bb-minutes-meeting-list' });
    if (state.sort === 'updated-desc' && !compact) {
      for (const entry of visible) list.append(renderMeetingRow(entry, { flat: true }));
      listPane.append(list);
      appendMore(listPane);
      return;
    }
    const updatedOrder = compact && state.sort === 'updated-desc';
    const today = clock();
    let currentKey = null;
    for (const entry of visible) {
      const timing = meetingTiming(entry);
      const undated = timing.kind === 'unregistered';
      if (undated && !updatedOrder) continue;
      const key = undated ? 'unregistered' : dateKey(timing.date);
      if (key !== currentKey) {
        currentKey = key;
        list.append(makeElement(doc, 'h3', {
          className: 'bb-minutes-date-heading',
          textContent: undated ? '会議の日時が未登録' : dayHeading(timing.date, today),
        }));
      }
      list.append(renderMeetingRow(entry));
    }
    const unregistered = updatedOrder ? [] : visible.filter((entry) => meetingTiming(entry).kind === 'unregistered');
    if (unregistered.length) {
      list.append(makeElement(doc, 'h3', {
        className: 'bb-minutes-date-heading',
        textContent: '会議の日時が未登録（取り込んだ日の新しい順）',
      }));
      for (const entry of unregistered) list.append(renderMeetingRow(entry));
    }
    listPane.append(list);
    appendMore(listPane);
  }

  function renderRail(version, documentRecord, meeting) {
    if (!rail) return;
    clear(rail);
    railProjectSlot = null;
    railProjectMeeting = null;
    const block = makeElement(doc, 'section', { className: 'bb-minutes-rail-block' });
    block.append(makeElement(doc, 'h2', { textContent: '関連' }));
    if (!meeting && !version) {
      block.append(makeElement(doc, 'p', { textContent: '議事録を選ぶと、ここに本文が出ます。' }));
      rail.append(block);
      return;
    }
    block.append(makeElement(doc, 'h3', { textContent: '予定' }));
    block.append(makeElement(doc, 'p', { className: 'bb-minutes-rail-note', textContent: '予定とのつながりは未対応です。' }));
    block.append(makeElement(doc, 'h3', { textContent: 'プロジェクト' }));
    railProjectSlot = makeElement(doc, 'p', { className: 'bb-minutes-rail-project' });
    railProjectMeeting = meeting;
    fillRailProject(railProjectSlot, meeting);
    block.append(railProjectSlot);
    appendIdentifiers(doc, block, {
      meetingId: meeting?.meeting_id,
      minutesId: documentRecord?.minutes_id,
      versionId: version?.version_id,
    });
    rail.append(block);
  }

  function rerender(detail, documentRecord, version) {
    clear(detailPane);
    renderDetail(detail, documentRecord, version);
  }

  function renderVersion(detail, documentRecord, selectedVersion, shownNotices) {
    const resolveActor = (id, explicitName) => actorLabel(id, explicitName, detail);
    const versions = detailVersions(detail, documentRecord.minutes_id);
    const latest = versions.find((version) => version.version_id === documentRecord.current_version_id) ?? versions[versions.length - 1] ?? null;
    const selected = selectedVersion ?? latest;
    state.versionId = selected?.version_id ?? null;
    const selectedLabel = versionLabel(versions, selected);
    const selectedState = versionState(selected, versions, latest, resolveActor);
    const latestState = versionState(latest, versions, latest, resolveActor);
    const viewingOld = Boolean(selected && latest && selected.version_id !== latest.version_id);
    const withdrawal = isRecord(documentRecord.withdrawal) ? documentRecord.withdrawal : null;
    const native = isRecord(selected) && typeof selected.body === 'string' && !isRecord(selected.source_ref);
    const editing = state.editingMinutesId === documentRecord.minutes_id && native && !viewingOld && !withdrawal && canEdit(detail, documentRecord);
    const section = makeElement(doc, 'section', { className: tablePage ? 'mp-detail-section' : 'bb-minutes-document' });
    if (tablePage) { decorateDetailTools(documentRecord, selected, versions, detail); setDrawerView(editing ? 'edit' : 'detail'); }
    if (withdrawal) {
      const when = formatStamp(withdrawal.withdrawn_at);
      const withdrawnNotice = makeElement(doc, 'p', { className: 'bb-minutes-withdrawn' });
      const updateWithdrawn = () => {
        const who = resolveActor(withdrawal.actor_id, withdrawal.actor_name);
        withdrawnNotice.textContent = `取り下げ済み（${[who, when].filter(Boolean).join('・') || '取り下げた人と日時は未記録'}）。プロジェクトの議事録の一覧には出ません。`;
      };
      updateWithdrawn();
      refreshActorLabels.push(updateWithdrawn);
      section.append(withdrawnNotice);
    }
    // In the drawer, the version line above the body becomes the old-version notice (below).
    if (viewingOld && !tablePage) {
      const banner = makeElement(doc, 'div', { className: 'bb-minutes-old-version' });
      const latestName = latestState.code === 'confirmed' ? '確認済み' : latestState.label;
      banner.append(makeElement(doc, 'p', {
        textContent: `古い版を表示しています。最新は${versionLabel(versions, latest)}（${latestName}）です。`,
      }));
      banner.append(button(doc, '最新の版を見る', () => rerender(detail, documentRecord, latest)));
      section.append(banner);
    }
    // State and actions come first; which version this is goes below the body.
    const actions = makeElement(doc, 'div', { className: 'bb-minutes-version-actions' });
    const selectedChip = stateChip(selectedState, { detailed: true });
    if (selectedState.code === 'confirmed') {
      refreshActorLabels.push(() => { selectedChip.textContent = confirmationDetail(selected.confirmation, resolveActor); });
    }
    actions.append(selectedChip);
    let confirmBtn = null;
    let editBtn = null;
    let withdrawBtn = null;
    const historyButtons = [];
    const setDocumentBusy = (busy) => {
      if (confirmBtn) confirmBtn.disabled = busy;
      if (editBtn) editBtn.disabled = busy;
      if (withdrawBtn) withdrawBtn.disabled = busy;
      if (detailEditButton) detailEditButton.disabled = busy;
      versionBox?.update({ disabled: busy });
      for (const historyBtn of historyButtons) historyBtn.disabled = busy;
    };
    if (!withdrawal && !editing) {
      if (selected && canEdit(detail, documentRecord) && !isRecord(selected.confirmation) && selectedState.code !== 'unknown' && selectedState.code !== 'creating') {
        const confirm = button(doc, 'この版を確認済みにする', async () => {
          if (activeDocumentAction || confirm.disabled) return;
          if (!canEdit(detail, documentRecord)) {
            rerender(detail, documentRecord, selected);
            return;
          }
          activeDocumentAction = { minutesId: documentRecord.minutes_id, kind: 'confirm' };
          confirm.textContent = '確認しています…';
          confirm.setAttribute('aria-busy', 'true');
          setDocumentBusy(true);
          const generation = detailRequestGeneration;
          try {
            await mutate(`/${encodeURIComponent(detail.meeting.meeting_id)}/minutes/${encodeURIComponent(documentRecord.minutes_id)}/confirm`, {
              version_id: selected.version_id,
              expected_revision: documentRecord.revision,
            });
            if (disposed || generation !== detailRequestGeneration) return;
            activeDocumentAction = null;
            await loadDetail(detail.meeting.meeting_id);
            if (!state.detailError) setStatus(`${selectedLabel}を確認済みにしました。`, 'success');
          } catch (error) {
            if (activeDocumentAction?.minutesId === documentRecord.minutes_id && activeDocumentAction.kind === 'confirm') {
              activeDocumentAction = null;
            }
            confirm.textContent = 'この版を確認済みにする';
            confirm.removeAttribute('aria-busy');
            setDocumentBusy(false);
            if (disposed || generation !== detailRequestGeneration) return;
            setStatus(formatActionError('confirm', error, '確認を保存できませんでした。'), 'error');
          }
        }, { className: 'bb-minutes-button is-primary', disabled: Boolean(activeDocumentAction) });
        confirmBtn = confirm;
        actions.append(confirm);
      }
      if (!tablePage && native && !viewingOld && canEdit(detail, documentRecord)) {
        editBtn = button(doc, '編集', () => {
          if (activeDocumentAction) return;
          state.editingMinutesId = documentRecord.minutes_id;
          state.withdrawingMinutesId = null;
          rerender(detail, documentRecord, selected);
        }, { disabled: Boolean(activeDocumentAction) });
        actions.append(editBtn);
      }
      if (canEdit(detail, documentRecord) && mayWithdraw(documentRecord)) {
        withdrawBtn = button(doc, '取り下げる', () => {
          if (activeDocumentAction) return;
          state.withdrawingMinutesId = documentRecord.minutes_id;
          state.editingMinutesId = null;
          rerender(detail, documentRecord, selected);
        }, { className: 'bb-minutes-button is-quiet', disabled: Boolean(activeDocumentAction) });
        actions.append(withdrawBtn);
      }
    }
    // The drawer's title already shows the state; the footer repeats it only for an old version.
    if (tablePage) { detailDrawer.footer.replaceChildren(...[...actions.children].filter((child, index) => index > 0 || viewingOld)); }
    else section.append(actions);
    if (!withdrawal && canEdit(detail, documentRecord) && !mayWithdraw(documentRecord)) {
      section.append(makeElement(doc, 'p', { className: 'bb-minutes-withdraw-guard', textContent: '取り下げられるのは、この議事録を作った人だけです。' }));
    }
    if (!withdrawal && state.withdrawingMinutesId === documentRecord.minutes_id && canEdit(detail, documentRecord) && mayWithdraw(documentRecord)) {
      section.append(renderWithdrawConfirm(detail, documentRecord, selected, setDocumentBusy));
    }
    appendReadOnlyNotice(section, selected, detail, documentRecord, shownNotices);
    const content = makeElement(doc, 'div', { className: 'bb-minutes-version-content' });
    const bodyRoot = makeElement(doc, 'div', {
      className: 'bb-minutes-external-body-slot',
      attrs: { 'data-minutes-external-body': 'true' },
    });
    if (editing) {
      content.append(renderEditForm(detail, documentRecord, selected, versions));
    } else {
      content.append(versionContent(doc, selected, { title: detail.meeting?.title }), bodyRoot);
    }
    section.append(content);
    const transcript = documentRecord.metadata?.__brainbase_mcp_meeting_minutes_draft_v1?.transcript;
    if (!editing && typeof transcript === 'string' && transcript.trim()) {
      const text = makeElement(doc, 'div', { className: 'bb-minutes-body' });
      section.append(workspaceKit.workspaceDisclosure(doc, {
        title: '文字起こし',
        content: text,
        onToggle: open => { text.textContent = open ? transcript : ''; },
      }));
    }
    const meta = makeElement(doc, 'div', { className: 'bb-minutes-version-meta' });
    const latestMark = selected && latest && selected.version_id === latest.version_id ? '（最新）' : '';
    const metaSpan = makeElement(doc, 'span', {
      className: 'bb-minutes-item-meta',
      textContent: [`${selectedLabel}${latestMark}`, historyStamp(selected, clock()), creatorFact(selected, resolveActor)].join('・'),
    });
    meta.append(metaSpan);
    // In the drawer, which version is being read comes before the text.
    if (tablePage) section.insertBefore(meta, content); else section.append(meta);
    if (tablePage && versions.length >= 2) {
      versionBox?.destroy();
      versionBox = workspaceCombobox(doc, {
        label: '版', appearance: 'compact', searchable: false, showHints: false, showCount: false,
        value: selected?.version_id,
        options: [...versions].reverse().map(v => ({ value: v.version_id, label: `${versionLabel(versions,v)}${v.version_id===latest?.version_id?'（最新）':''}` })),
        onChange: value => {
          if (activeDocumentAction) return;
          runLeave(() => { state.editingMinutesId=null; draft=null; rerender(detail,documentRecord,versions.find(v=>v.version_id===value)); });
        },
      });
      meta.prepend(versionBox.root); meta.classList.add('mp-version-line');
      // The dropdown names the version, so the text beside it does not repeat it.
      if (viewingOld) {
        const latestName = latestState.code === 'confirmed' ? '確認済み' : latestState.label;
        meta.classList.add('is-old');
        metaSpan.textContent = `古い版です。最新は${versionLabel(versions, latest)}（${latestName}）`;
        metaSpan.setAttribute('role', 'status');
        meta.append(button(doc, '最新の版に戻る', () => {
          if (activeDocumentAction) return;
          rerender(detail, documentRecord, latest);
        }));
      } else {
        const updateDrawerMeta = () => {
          metaSpan.textContent = [historyStamp(selected, clock()), creatorFact(selected, resolveActor)].join('・');
        };
        updateDrawerMeta();
        refreshActorLabels.push(updateDrawerMeta);
      }
    } else {
      refreshActorLabels.push(() => {
        metaSpan.textContent = [`${selectedLabel}${latestMark}`, historyStamp(selected, clock()), creatorFact(selected, resolveActor)].join('・');
      });
    }
    if (!tablePage && versions.length >= 2) {
      const history = makeElement(doc, 'div', { className: 'bb-minutes-version-history is-collapsed', attrs: { 'aria-label': '版の履歴' } });
      const historyButton = button(doc, `版の履歴（${versions.length}件）`, () => {
        const collapsed = history.className.includes('is-collapsed');
        history.className = collapsed ? 'bb-minutes-version-history' : 'bb-minutes-version-history is-collapsed';
        historyButton.textContent = collapsed ? `版の履歴を閉じる（${versions.length}件）` : `版の履歴（${versions.length}件）`;
      });
      meta.append(historyButton);
      for (const version of [...versions].reverse()) {
        const versionButton = makeElement(doc, 'button', {
          className: `bb-minutes-version${version.version_id === selected?.version_id ? ' is-selected' : ''}`,
          type: 'button',
          attrs: { type: 'button' },
        });
        const itemState = versionState(version, versions, latest, resolveActor);
        const isLatest = Boolean(latest) && version.version_id === latest.version_id;
        const line1 = makeElement(doc, 'span', { className: 'bb-minutes-version-line' });
        line1.append(
          makeElement(doc, 'strong', { textContent: `${versionLabel(versions, version)}${isLatest ? '（最新）' : ''}` }),
          stateChip(itemState),
          makeElement(doc, 'span', { className: 'bb-minutes-version-stamp', textContent: historyStamp(version, clock()) }),
        );
        const secondaryLine = makeElement(doc, 'span', {
          className: 'bb-minutes-version-line is-secondary',
          textContent: historySecondLine(version, versions, latest, resolveActor),
        });
        refreshActorLabels.push(() => { secondaryLine.textContent = historySecondLine(version, versions, latest, resolveActor); });
        versionButton.append(line1, secondaryLine);
        versionButton.addEventListener('click', () => {
          if (activeDocumentAction) return;
          state.editingMinutesId = null;
          rerender(detail, documentRecord, version);
        });
        historyButtons.push(versionButton);
        history.append(versionButton);
      }
      section.append(history);
    }
    if (!editing) {
      appendVersionActionExtensions(doc, section, {
        extensions: versionActionExtensions,
        detail,
        documentRecord,
        version: selected,
        request: call,
        mutate,
        refresh: () => loadDetail(detail.meeting.meeting_id),
        setStatus,
        bodyRoot,
      });
    }
    if (!tablePage) appendIdentifiers(doc, section, {
      meetingId: detail.meeting?.meeting_id,
      minutesId: documentRecord.minutes_id,
      versionId: selected?.version_id,
    });
    renderRail(selected, documentRecord, detail.meeting);
    return section;
  }

  async function showMinutesWrite(intent, title, body, onConfirmed, createSubmit) {
    if (pendingWrite) return;
    const create = intent.kind === 'createMeeting';
    if (create) {
      if (!createWriteScope.begin(intent.operationKey)) {
        setStatus('前の作成結果を確認できるまで、新しい会議は作成できません。', 'error');
        return;
      }
      createSubmit.disabled = true;
    }
    const controller = new AbortController();
    pendingWrite = controller;
    const generation = detailRequestGeneration;
    const current = () => !disposed && !controller.signal.aborted && generation === detailRequestGeneration;
    const original = [...detailPane.children].filter(child => child.className !== 'bb-minutes-warning bb-minutes-write-error');
    const notice = makeElement(doc, 'p', { textContent: '保存しています。', attrs: { role: 'status', tabindex: '-1' } });
    const preview = create ? detailPane : makeElement(doc, 'section', { className: 'bb-minutes-detail-card' });
    if (create) {
      preview.append(notice);
    } else {
      preview.append(makeElement(doc, 'h2', { textContent: title }), notice);
      if (body) preview.append(versionContent(doc, { body }, { title }));
      detailPane.replaceChildren(preview);
    }
    notice.focus({ preventScroll: true });

    let execute = () => runMinutesWrite(intent, { signal: controller.signal });
    async function settle() {
      let result;
      try {
        result = await execute();
      } catch {
        result = { outcome: 'unknown' };
      }
      const detail = result?.detail;
      const meetingId = detail?.meeting?.meeting_id;
      const sameMeeting = typeof meetingId === 'string' && Boolean(meetingId) && (intent.meetingId === undefined || intent.meetingId === meetingId);
      const hasDetail = sameMeeting && Array.isArray(detail.minutes) && Array.isArray(detail.versions);
      const savedDocument = hasDetail && detail.minutes.find(item => item?.minutes_id === intent.minutesId);
      const savedVersion = savedDocument?.current_version_id;
      const newerVersion = Number.isSafeInteger(savedDocument?.revision) && savedDocument.revision > intent.body.expected_revision
        && detail.versions.some(version => version?.minutes_id === intent.minutesId && version.version_id === savedVersion);
      const confirmedCreate = create && result?.operationKey === intent.operationKey && result.meetingId === meetingId;
      const confirmed = result?.outcome === 'confirmed' && hasDetail && (create ? confirmedCreate : newerVersion);
      const rejected = result?.outcome === 'rejected' && (!create || result.operationKey === intent.operationKey);
      // A canceled result is final for this attempt: release the create scope so a later create can start.
      const canceledCreate = create && result?.outcome === 'canceled'
        && (result.operationKey === undefined || result.operationKey === intent.operationKey);
      if (create && (confirmed || rejected || canceledCreate)) createWriteScope.finish(intent.operationKey);
      if (!current()) return;
      if (confirmed) {
        pendingWrite = null;
        await onConfirmed(detail);
      } else if (rejected) {
        pendingWrite = null;
        if (create) { createSubmit.disabled = false; if (tablePage) createSubmit.textContent = '会議を作成'; }
        detailPane.replaceChildren(...original);
        const message = result.message || '保存できませんでした。';
        const error = makeElement(doc, 'p', { className: 'bb-minutes-warning bb-minutes-write-error', textContent: message, attrs: { role: 'alert', tabindex: '-1' } });
        detailPane.append(error);
        error.focus({ preventScroll: true });
      } else if (result?.outcome === 'canceled') {
        advanceDetailGeneration();
        state.meetingId = null;
        state.minutesId = null;
        state.versionId = null;
        state.detail = null;
        state.detailError = null;
        state.editingMinutesId = null;
        state.withdrawingMinutesId = null;
        renderList();
        renderDetail(null);
        setStatus('議事録の表示範囲を確認できませんでした。', 'error');
      } else {
        notice.textContent = '保存結果を確認できませんでした。';
        if (typeof result?.reconcile === 'function') {
          execute = result.reconcile;
          const retry = button(doc, '保存結果を確認', () => {
            retry.disabled = true;
            retry.hidden = true;
            notice.textContent = '保存結果を確認しています。';
            notice.focus({ preventScroll: true });
            void settle();
          });
          preview.append(retry);
        } else if (!create) {
          preview.append(makeElement(doc, 'p', { textContent: 'ページを読み込み直して、保存した内容があるか確認してください。' }));
        }
      }
    }
    await settle();
  }

  // Editing writes a new version; the earlier versions stay (story-meeting-minutes-edit-and-withdraw-ui-v1 AC-01).
  function renderEditForm(detail, documentRecord, selected, versions) {
    const form = makeElement(doc, 'form', { className: 'bb-minutes-edit-form' });
    const field = labelInput(doc, '本文', { type: 'textarea', name: 'body', value: selected.body });
    field.input.value = draft?.body ?? selected.body;
    field.input.rows = tablePage ? 10 : 16;
    if (tablePage) {
      field.input.className = 'mp-edit-body';
      field.wrapper.querySelector('.bb-minutes-label')?.classList.add('bb-ws-visually-hidden');
      field.input.addEventListener('input', () => { draft = { original: selected.body, body: field.input.value }; });
    }
    if (tablePage) {
      form.classList.add('mp-edit-form');
      // The text being read becomes the field in place; CSS field-sizing grows it with its content.
      form.append(field.wrapper, makeElement(doc, 'p', { className: 'bb-minutes-edit-note', textContent: '公開済みのGitとSlackの内容は、前の版のまま変わりません。' }));
    } else form.append(
      field.wrapper,
      makeElement(doc, 'p', { className: 'bb-minutes-edit-note', textContent: `保存すると第${versions.length + 1}版になります。前の版は残ります。` }),
      makeElement(doc, 'p', { className: 'bb-minutes-edit-note', textContent: '公開したときにGitへ書き出した分とSlackの知らせは、前の版のまま変わりません。' }),
    );
    const save = makeElement(doc, 'button', { className: 'bb-minutes-button is-primary', textContent: '新しい版として保存', type: 'submit' });
    const cancel = button(doc, 'やめる', () => {
      state.editingMinutesId = null;
      rerender(detail, documentRecord, selected);
    });
    const row = makeElement(doc, 'div', { className: 'bb-minutes-actions' });
    let stop = null;
    if (tablePage) {
      form.id = 'bb-minutes-edit-body'; save.setAttribute('form',form.id);
      const hint = makeElement(doc, 'span', { className: 'mp-hint', textContent: `保存すると第${versions.length + 1}版になります。前の版は残ります。` });
      // やめる asks first when there are unsaved changes.
      stop = button(doc, 'やめる', () => runLeave(() => { state.editingMinutesId = null; draft = null; rerender(detail, documentRecord, selected); }), { className: 'bb-minutes-button is-quiet' });
      detailDrawer.footer.replaceChildren(hint, stop, save);
      (doc.defaultView?.requestAnimationFrame ?? ((run) => run()))(() => field.input.focus?.({ preventScroll: true }));
    } else { row.append(save, cancel); form.append(row); }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!canEdit(detail, documentRecord)) {
        state.editingMinutesId = null;
        rerender(detail, documentRecord, selected);
        return;
      }
      const body = { body: field.input.value, expected_revision: documentRecord.revision };
      if (typeof runMinutesWrite === 'function') {
        await showMinutesWrite({
          kind: 'saveVersion', meetingId: detail.meeting.meeting_id, minutesId: documentRecord.minutes_id, body,
        }, documentRecord.title, body.body, async (confirmed) => {
          const generation = detailRequestGeneration + 1;
          draft = null;
          await loadDetail(detail.meeting.meeting_id, confirmed);
          if (!disposed && generation === detailRequestGeneration && !state.detailError) {
            setStatus('新しい版を保存しました。', 'success');
          }
        });
        return;
      }
      if (activeDocumentAction || save.disabled) return;
      activeDocumentAction = { minutesId: documentRecord.minutes_id, kind: 'save' };
      save.disabled = true;
      cancel.disabled = true;
      if (tablePage) {
        draft.saving=true; field.input.readOnly=true;
        stop?.setAttribute('disabled','');
        versionBox?.update({disabled:true}); save.textContent='保存しています。';
      }
      const generation = detailRequestGeneration;
      try {
        await mutate(`/${encodeURIComponent(detail.meeting.meeting_id)}/minutes/${encodeURIComponent(documentRecord.minutes_id)}`, body);
        if (disposed || generation !== detailRequestGeneration) return;
        activeDocumentAction = null;
        state.editingMinutesId = null;
        const savedDraft = draft; draft = null;
        await loadDetail(detail.meeting.meeting_id);
        if (!state.detailError) setStatus(`第${versions.length + 1}版として保存しました。確認待ちです。`, 'success');
        else if (tablePage && savedDraft) { savedDraft.saving=false; draft=savedDraft; state.editingMinutesId=documentRecord.minutes_id; rerender(detail,documentRecord,selected); }
      } catch (error) {
        if (activeDocumentAction?.minutesId === documentRecord.minutes_id && activeDocumentAction.kind === 'save') {
          activeDocumentAction = null;
        }
        save.disabled = false;
        cancel.disabled = false;
        if (tablePage) { draft.saving=false; field.input.readOnly=false; stop?.removeAttribute('disabled'); versionBox?.update({disabled:false}); save.textContent='新しい版として保存'; }
        if (disposed || generation !== detailRequestGeneration) return;
        setStatus(formatActionError('edit', error, '新しい版を保存できませんでした。'), 'error');
      }
    });
    return form;
  }

  // Withdrawal takes the document back without deleting it (台帳 D9, story-meeting-minutes-withdraw-v1).
  function renderWithdrawConfirm(detail, documentRecord, selected, setDocumentBusy) {
    const panel = makeElement(doc, 'div', { className: 'bb-minutes-withdraw-confirm', attrs: { role: 'group', 'aria-label': '取り下げの確認' } });
    panel.append(makeElement(doc, 'p', { className: 'bb-minutes-withdraw-title', textContent: 'この議事録を取り下げますか？' }));
    const facts = makeElement(doc, 'ul', { className: 'bb-minutes-md-list' });
    for (const line of [
      'プロジェクトの議事録の一覧から外れます。',
      '版と本文は消えず、取り下げた人と日時が残ります。',
      'Gitへ書き出した分と、Slackで送った知らせは取り消せません。',
      '取り下げは元に戻せません。もう一度公開すると、新しい議事録として作られます。',
    ]) facts.append(makeElement(doc, 'li', { textContent: line }));
    panel.append(facts);
    const row = makeElement(doc, 'div', { className: 'bb-minutes-actions' });
    const cancel = button(doc, 'やめる', () => {
      if (activeDocumentAction) return;
      state.withdrawingMinutesId = null;
      rerender(detail, documentRecord, selected);
    });
    const confirm = button(doc, '取り下げる', async () => {
      if (activeDocumentAction || confirm.disabled) return;
      if (!canEdit(detail, documentRecord) || !mayWithdraw(documentRecord)) {
        state.withdrawingMinutesId = null;
        rerender(detail, documentRecord, selected);
        return;
      }
      activeDocumentAction = { minutesId: documentRecord.minutes_id, kind: 'withdraw' };
      confirm.disabled = true;
      confirm.textContent = '取り下げています…';
      confirm.setAttribute('aria-busy', 'true');
      cancel.disabled = true;
      setDocumentBusy?.(true);
      const generation = detailRequestGeneration;
      try {
        const withdrawnDetail = await mutate(`/${encodeURIComponent(detail.meeting.meeting_id)}/minutes/${encodeURIComponent(documentRecord.minutes_id)}/withdraw`, {
          expected_revision: documentRecord.revision,
        });
        if (disposed || generation !== detailRequestGeneration) return;
        activeDocumentAction = null;
        state.withdrawingMinutesId = null;
        const hasValidDetail = isRecord(withdrawnDetail) && isRecord(withdrawnDetail.meeting)
          && Array.isArray(withdrawnDetail.minutes) && Array.isArray(withdrawnDetail.versions);
        const remainingActive = hasValidDetail
          ? withdrawnDetail.minutes.filter((item) => !isRecord(item?.withdrawal)).length
          : (Array.isArray(detail.minutes)
            ? detail.minutes.filter((item) => item?.minutes_id !== documentRecord.minutes_id && !isRecord(item?.withdrawal)).length
            : 0);
        if (tablePage && remainingActive === 0) {
          state.meetings = state.meetings.filter((entry) => entry?.meeting?.meeting_id !== detail.meeting.meeting_id);
          state.meetingId = null;
          state.minutesId = null;
          state.versionId = null;
          state.detail = null;
          state.detailError = null;
          renderList();
          detailDrawer.close();
          setStatus('議事録を取り下げました。', 'success');
          await loadMeetings({ quiet: true, preserveStatus: true });
          if (!disposed && !state.listError) setStatus('議事録を取り下げました。', 'success');
          return;
        }
        if (remainingActive === 0) {
          state.meetings = state.meetings.filter((entry) => entry?.meeting?.meeting_id !== detail.meeting.meeting_id);
          renderList();
        }
        if (hasValidDetail) {
          await loadDetail(detail.meeting.meeting_id, withdrawnDetail);
        } else {
          await loadDetail(detail.meeting.meeting_id);
        }
        if (!state.detailError) setStatus('議事録を取り下げました。', 'success');
        await loadMeetings({ quiet: true, preserveStatus: true, preserveCurrentDetailId: detail.meeting.meeting_id });
        if (!disposed && !state.detailError && !state.listError) setStatus('議事録を取り下げました。', 'success');
      } catch (error) {
        if (activeDocumentAction?.minutesId === documentRecord.minutes_id && activeDocumentAction.kind === 'withdraw') {
          activeDocumentAction = null;
        }
        confirm.disabled = false;
        confirm.textContent = '取り下げる';
        confirm.removeAttribute('aria-busy');
        cancel.disabled = false;
        setDocumentBusy?.(false);
        if (disposed || generation !== detailRequestGeneration) return;
        setStatus(formatActionError('withdraw', error, '取り下げられませんでした。'), 'error');
      }
    }, { className: 'bb-minutes-button is-danger' });
    row.append(confirm, cancel);
    panel.append(row);
    return panel;
  }

  function renderDetail(detail, documentRecord = null, selectedVersion = null) {
    if (pendingWrite) return;
    // Reloading the list after create used to flash the "choose a meeting" text inside the closing create form.
    // Every other empty render (a canceled write included) still clears the drawer.
    if (tablePage && reloadingAfterCreate && !state.detailError && (!detail || !isRecord(detail.meeting))) return;
    detailDrawer?.setTitle?.('議事録の詳細');
    versionBox?.destroy(); versionBox = null;
    if (tablePage) { detailDrawer.dialog.classList.add('has-tools'); setDrawerView('detail'); detailDrawer.top.replaceChildren(); detailDrawer.footer.replaceChildren(); setDetailTools(); }
    clear(detailPane);
    connectionsSlot = null;
    participantsSlot = null;
    if (state.detailError) {
      const retry = state.meetingId === null ? loadMeetings : () => loadDetail(state.meetingId);
      appendLoadError(detailPane, state.detailError.startsWith('会議詳細を読み込めませんでした。')
        ? state.detailError
        : `会議詳細を読み込めませんでした。理由: ${state.detailError}`, retry);
    }
    if (!detail || !isRecord(detail.meeting)) {
      if (state.detailError) {
        renderRail(null, null, null);
        return;
      }
      detailPane.append(makeElement(doc, 'p', { className: 'bb-minutes-empty', textContent: '議事録を選ぶと、ここに本文が出ます。' }));
      renderRail(null, null, null);
      return;
    }
    const meeting = detail.meeting;
    const header = makeElement(doc, 'header', { className: 'bb-minutes-detail-head' });
    header.append(makeElement(doc, 'h2', { textContent: text(meeting.title, '無題の会議') }));
    const label = meetingLabelText(meetingLabel, meeting);
    if (label) header.append(makeElement(doc, 'p', { className: 'bb-minutes-meeting-label', textContent: label }));
    const timing = meetingTiming({ meeting, minutes: detail.minutes, versions: detail.versions });
    const when = timing.kind === 'scheduled'
      ? `${formatMonthDay(timing.date)} ${formatClock(timing.date)}`
      : unscheduledLabel(timing);
    const participantIds = participantsOf({ meeting });
    const headerMeta = makeElement(doc, 'p', { className: 'bb-minutes-item-meta' });
    const updateHeader = () => {
      headerMeta.textContent = [when, participantIds.map(participantText).join('、')].filter(Boolean).join(' / ');
    };
    updateHeader();
    header.append(headerMeta);
    refreshParticipantFacts = updateHeader;
    if (tablePage) {
      const context = pageUI.project(meeting);
      const card = makeElement(doc, 'div', { className: 'mp-detail-card' });
      card.append(makeElement(doc, 'h2', { textContent: text(meeting.title, '無題の会議') }));
      const meta = makeElement(doc, 'div', { className: 'mp-card-meta' });
      meta.append(minutesConfirmation(doc, minutesListState(detail)), context.root); card.append(meta);
      detailDrawer.top.replaceChildren(card);
      const facts = makeElement(doc, 'div', { className: 'mp-facts' });
      facts.append(workspaceKit.workspaceFormRow(doc, { label: '日時', control: makeElement(doc, 'span', { textContent: when }), appearance: 'quiet' }));
      const people = makeElement(doc, 'div', { className: 'mp-participant-choices' });
      const updatePeople = () => {
        if (hasParticipants()) fillParticipants(people, meeting);
        else people.textContent = participantIds.map(participantText).join('、') || '記録がありません';
      };
      updatePeople();
      refreshParticipantFacts = updatePeople;
      facts.append(workspaceKit.workspaceFormRow(doc, { label: '参加した人', control: people, appearance: 'quiet' }));
      if (hasParticipants()) { participantsSlot=people; participantsSlot.classList.add('mp-participants-control'); }
      const currentDocument = documentRecord ?? (detail.minutes ?? []).find(d => d.minutes_id === selectedDocumentId) ?? detail.minutes?.[0];
      const currentVersion = detail.versions.find(v => v.version_id === currentDocument?.current_version_id);
      // Before anyone confirms, the 確認待ち mark under the title already says so.
      if (currentVersion?.confirmation) {
        const resolveActor = (id, explicitName) => actorLabel(id, explicitName, detail);
        const confirmFact = makeElement(doc, 'span', { textContent: confirmationDetail(currentVersion.confirmation, resolveActor) });
        refreshActorLabels.push(() => { confirmFact.textContent = confirmationDetail(currentVersion.confirmation, resolveActor); });
        facts.append(workspaceKit.workspaceFormRow(doc, { label: '確認', control: confirmFact, appearance: 'quiet' }));
      }
      detailPane.append(facts);
    } else detailPane.append(header);
    if (!tablePage) participantsSlot = null;
    if (hasParticipants()) {
      if (!tablePage) participantsSlot = makeElement(doc, 'section', {
        className: 'bb-minutes-participants',
        attrs: { 'aria-label': '参加者' },
      });
      fillParticipants(participantsSlot, meeting);
      if (!tablePage) detailPane.append(participantsSlot);
    }
    if (hasConnections()) {
      connectionsSlot = makeElement(doc, 'section', {
        className: 'bb-minutes-connections',
        attrs: { 'aria-label': 'この会議から' },
      });
      fillConnections(connectionsSlot, currentConnections(meeting));
      if (!tablePage) detailPane.append(connectionsSlot);
    }
    const documents = Array.isArray(detail.minutes) ? detail.minutes : [];
    const shownNotices = new Set();
    if (documents.length === 0) {
      detailPane.append(makeElement(doc, 'p', { className: 'bb-minutes-warning', textContent: '議事録文書を読み取れません。' }));
      appendReadOnlyNotice(detailPane, null, detail, null, shownNotices);
    }
    if (tablePage && documents.length > 1) {
      const active = documentRecord?.minutes_id ?? selectedDocumentId ?? documents[0].minutes_id;
      const controls = workspaceKit.workspacePills(doc, { label: '議事録', items: documents.map(d => ({ value: d.minutes_id, label: d.title || '議事録' })), value: active,
        onChange: value => runLeave(() => { selectedDocumentId=value; state.editingMinutesId=null; draft=null; rerender(detail,documents.find(d=>d.minutes_id===value),null); }),
      }); controls.classList.add('mp-document-tabs'); detailPane.append(controls);
    }
    for (const documentRecordValue of documents) {
      if (tablePage && documentRecordValue.minutes_id !== (documentRecord?.minutes_id ?? selectedDocumentId ?? documents[0]?.minutes_id)) continue;
      detailPane.append(renderVersion(
        detail,
        documentRecordValue,
        documentRecordValue.minutes_id === documentRecord?.minutes_id ? selectedVersion : null,
        shownNotices,
      ));
    }
    if (tablePage && connectionsSlot) { connectionsSlot.classList.add('mp-detail-section'); detailPane.append(connectionsSlot); }
  }

  function renderCreateUnavailable() {
    clear(detailPane);
    detailPane.append(makeElement(doc, 'p', { className: 'bb-minutes-empty', textContent: '議事録を選ぶと、ここに本文が出ます。' }));
    const reason = createReason();
    if (reason) detailPane.append(makeElement(doc, 'p', { className: 'bb-minutes-create-reason', textContent: reason }));
  }

  function renderCreateForm() {
    detailDrawer?.setTitle?.('会議を作成');
    if (tablePage) { detailDrawer.dialog.classList.remove('has-tools'); setDrawerView('create'); setDetailTools(); detailDrawer.top.replaceChildren(makeElement(doc, 'h2', { textContent: '会議を作成' })); detailDrawer.footer.replaceChildren(); }
    advanceDetailGeneration();
    detailDrawer?.open();
    clear(detailPane);
    if (createWriteScope?.pending()) {
      detailPane.append(makeElement(doc, 'p', {
        textContent: '前の作成結果を確認できるまで、新しい会議は作成できません。',
        attrs: { role: 'status' },
      }));
      return;
    }
    if (!canCreate()) {
      renderCreateUnavailable();
      return;
    }
    const form = makeElement(doc, 'form', { className: 'bb-minutes-create-form' });
    // The drawer already has the title at its top.
    if (!tablePage) form.append(makeElement(doc, 'h2', { textContent: '会議を作成' }));
    const projectOptions = typeof createProjectOptions === 'function' ? createProjectOptions() : null;
    const ownIds = typeof participantIdentities === 'function' ? participantIdentities() : [typeof currentPrincipalId === 'function' ? currentPrincipalId() : currentPrincipalId];
    const myProject = tablePage ? state.meetings.filter(e => (e.meeting?.participant_ids ?? []).some(id => ownIds.includes(id))).flatMap(e => e.meeting.project_codes ?? []).find(code => projectOptions?.some(o => o.value === code)) : '';
    const initialProject = (typeof createProjectValue === 'function' ? createProjectValue() : '') || myProject || '';
    let selectedParticipants = [];

    let projectCode = Array.isArray(projectOptions) && projectOptions.some(option => option.value === initialProject) ? initialProject : '';
    const projectError = makeElement(doc, 'p', { className: 'bb-minutes-warning', attrs: { role: 'alert' } }); projectError.hidden = true;
    if (Array.isArray(projectOptions)) {
      createProjectBox = workspaceCombobox(doc, { label: 'プロジェクト', options: [{ value: '', label: 'プロジェクトを選択' }, ...projectOptions], value: projectCode,
        showCount: false, searchable: true, onChange: value => { projectCode = value; projectError.hidden = true; } });
      if (!tablePage) form.append(filterField('プロジェクト', createProjectBox.root), projectError);
    }
    const title = labelInput(doc, '会議名', { name: 'title', placeholder: '例: 週次定例' });
    const date = labelInput(doc, '日時（任意）', { type: 'datetime-local', name: 'scheduled_at' });
    const participants = labelInput(doc, '参加者（任意・カンマ区切り）', { name: 'participant_ids' });
    const minutesTitle = labelInput(doc, '最初の議事録名', { name: 'minutes_title', value: '議事録' });
    const bodyLabel = text(createBodyLabel, tablePage ? '本文' : '本文（任意）');
    const body = labelInput(doc, bodyLabel, {
      type: 'textarea', name: 'initial_body', placeholder: text(createBodyPlaceholder, '会議の本文を入力'),
    });
    body.input.rows = 8;
    const save = makeElement(doc, 'button', { className: 'bb-minutes-button is-primary', textContent: tablePage ? '会議を作成' : '会議を保存', type: 'submit' });
    let syncSave = () => { save.disabled = transcript.generate.disabled; };
    const transcript = typeof summarizeTranscript === 'function'
      ? transcriptControls(doc, body.input, summarizeTranscript, () => syncSave())
      : null;
    title.input.required = true;
    if (tablePage) {
      form.className = 'mp-new-form';
      form.style.padding = '6px var(--mp-drawer-gutter, 28px) 24px';
      const field = (label, control, required=false, top=false) => workspaceKit.workspaceFormRow(doc,{label,control,required,top,appearance:'boxed'});
      form.append(field('会議の名前',title.input,true));
      if (createProjectBox) form.append(field('プロジェクト',createProjectBox.root,true),projectError);
      const participantOptions = () => [...new Set(state.meetings.flatMap(participantsOf))].map(participantOption);
      createParticipantBox = workspaceCombobox(doc, {
        label: '人を足す',
        appearance: 'compact',
        multiple: true,
        options: participantOptions(),
        showCount: false,
        onChange: values => { selectedParticipants = values; paintChosen(); },
      });
      const chosen = makeElement(doc,'div',{className:'mp-chosen-people'});
      const paintChosen = () => {
        chosen.replaceChildren(workspaceKit.workspaceConditionChips(doc,{items:selectedParticipants.map(value=>({label:participantText(value),onRemove:()=>{selectedParticipants=selectedParticipants.filter(id=>id!==value);createParticipantBox.update({values:selectedParticipants});paintChosen();}}))}));
      };
      refreshCreateParticipantOptions = () => {
        createParticipantBox.update({ options: participantOptions(), values: selectedParticipants });
        paintChosen();
      };
      const people = makeElement(doc,'div',{className:'mp-participant-choices'});people.append(chosen,createParticipantBox.root);
      form.append(field('参加した人',people),field('ほかの人',participants.input),field('日時',date.input),field('議事録の名前',minutesTitle.input),field(bodyLabel,body.input,false,true));
      const sync = () => {
        const titleValue=title.input.value.trim();
        save.disabled=transcript?.generate.disabled || !titleValue || (Array.isArray(projectOptions)&&!projectOptions.some(o=>o.value===projectCode));
      };
      form.addEventListener('input',sync);form.addEventListener('click',()=>{Promise.resolve().then(sync);});
      const hint=makeElement(doc,'span',{className:'mp-hint',textContent:'※の2つを入れると作成できます'});
      form.id='bb-minutes-create-body'; save.setAttribute('form',form.id); detailDrawer.footer.replaceChildren(hint,save);sync();
      detailDrawer.fields.classList.add('mp-create-fields');
      syncSave = sync;
      if (transcript) form.append(...transcript.rows(field));
    } else {
      form.append(title.wrapper, date.wrapper, participants.wrapper, minutesTitle.wrapper, body.wrapper);
      if (transcript) form.append(...transcript.rows());
      form.append(save);
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (transcript?.generate.disabled) return;
      if (!canCreate()) {
        save.disabled = true;
        renderList();
        renderCreateUnavailable();
        return;
      }
      if (Array.isArray(projectOptions) && !projectOptions.some(option => option.value === projectCode)) {
        projectError.textContent = 'プロジェクトを選択してください。'; projectError.hidden = false;
        createProjectBox?.trigger.focus({ preventScroll: true }); return;
      }
      save.disabled = true;
      if (tablePage) save.textContent = '作成しています…';
      if (transcript) transcript.generate.disabled = true;
      try {
        const scheduledAt = date.input.value ? new Date(date.input.value).toISOString() : undefined;
        const payload = {
          title: title.input.value,
          ...(scheduledAt ? { scheduled_at: scheduledAt } : {}),
          participant_ids: [...new Set([...selectedParticipants, ...participants.input.value.split(/[、,]/u).map((value) => value.trim()).filter(Boolean)])],
          ...(minutesTitle.input.value.trim() ? { minutes_title: minutesTitle.input.value } : {}),
          initial_body: body.input.value,
          ...(transcript?.input.value.trim() ? { transcript: transcript.input.value } : {}),
        };
        if (typeof runMinutesWrite === 'function' && createWriteScope) {
          await showMinutesWrite({
            kind: 'createMeeting', projectCode, body: payload, operationKey: idempotencyKey(),
          }, payload.title, payload.initial_body, async (confirmed) => {
            const id = confirmed.meeting.meeting_id;
            state.meetingId = null;
            state.detail = null;
            state.detailError = null;
            const generation = detailRequestGeneration;
            await reloadAfterCreate();
            if (disposed || generation !== detailRequestGeneration) return;
            // The drawer always opens what was created: the list's current filter may not show it.
            if (tablePage || typeof shouldOpenCreatedMeeting !== 'function' || shouldOpenCreatedMeeting(confirmed, projectCode) !== false) {
              await loadDetail(id, confirmed);
              if (tablePage) pageUI.highlightCreated?.(id);
            } else {
              detailDrawer?.close();
              renderDetail(null);
            }
            if (!disposed && !state.listError && !state.detailError) setStatus('会議を保存しました。', 'success');
          }, save);
          if (transcript && !save.disabled) transcript.generate.disabled = false;
          return;
        }
        const closeGeneration = drawerCloseGeneration;
        const created = typeof createMeeting === 'function' && Array.isArray(projectOptions) ? await createMeeting(payload, projectCode) : await mutate('', payload);
        const id = created?.meeting?.meeting_id;
        setStatus('会議を保存しました。', 'success');
        // Only an actual close of the drawer while the create was in flight keeps it closed. A list refresh that
        // dropped the previous meeting also advances detailRequestGeneration, but the drawer is still open then.
        const drawerClosed = tablePage && closeGeneration !== drawerCloseGeneration;
        if (!disposed && !drawerClosed) {
          // Still the current operation: drop the previous selection before reloading, as the host path does.
          // Otherwise a previously opened meeting missing from the first page advances the generation and swallows the detail open.
          state.meetingId = null;
          state.minutesId = null;
          state.versionId = null;
          state.detail = null;
          state.detailError = null;
        }
        // Measured after the selection was cleared, so the reload below cannot advance it by dropping the old meeting.
        const generation = detailRequestGeneration;
        if (drawerClosed) await loadMeetings(); else await reloadAfterCreate();
        if (disposed) return;
        if (typeof id === 'string') {
          if (tablePage) {
            if (drawerClosed || closeGeneration !== drawerCloseGeneration || generation !== detailRequestGeneration) pageUI.highlightCreated(id);
            else { await loadDetail(id); pageUI.highlightCreated(id); }
          }
          else if (typeof shouldOpenCreatedMeeting !== 'function' || shouldOpenCreatedMeeting(created, projectCode) !== false) await loadDetail(id);
          else { detailDrawer?.close(); renderDetail(null); if (!state.listError) setStatus('会議を保存しました。', 'success'); }
        }
      } catch (error) {
        save.disabled = false;
        if (tablePage) save.textContent = '会議を作成';
        if (transcript) transcript.generate.disabled = false;
        setStatus(formatActionError('create', error, '会議を保存できませんでした。'), 'error');
      }
    });
    detailPane.append(form);
  }

  async function reloadAfterCreate() {
    reloadingAfterCreate = true;
    try { return await loadMeetings(); } finally { reloadingAfterCreate = false; }
  }

  async function loadMeetings({ restoreFocus = false, quiet = false, append = false, preserveStatus = false, preserveCurrentDetailId = null } = {}) {
    if (append && (state.loading || !state.nextCursor)) return state.meetings;
    const requestGeneration = ++listRequestGeneration;
    const isCurrentRequest = () => !disposed && requestGeneration === listRequestGeneration;
    state.loading = true;
    state.moreError = null;
    if (append) renderList();
    if (!quiet) setStatus('会議一覧を読み込んでいます。');
    try {
      const cursor = append ? state.nextCursor : null;
      // A continuation keeps the query its cursor was issued for.
      const query = useServerSearch ? (append ? state.searchQuery : committedQuery) : '';
      const payload = await call(`?limit=${LIST_PAGE_SIZE}${query ? `&query=${encodeURIComponent(query)}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      if (!isCurrentRequest()) return state.meetings;
      // A search answer may report absence_confirmed: false (it says nothing about the whole
      // archive), but it must still be an explicit boolean. The plain list requires true.
      const absenceValid = query ? typeof payload?.absence_confirmed === 'boolean' : payload?.absence_confirmed === true;
      if (!isRecord(payload) || !Array.isArray(payload.meetings) || !absenceValid) throw new Error('会議一覧の形式を確認できません。');
      if (payload.meetings.some(entry => !isRecord(entry?.meeting) || typeof entry.meeting.meeting_id !== 'string' || !entry.meeting.meeting_id.trim())) throw new Error('会議一覧の形式を確認できません。');
      if (payload.next_cursor != null && (typeof payload.next_cursor !== 'string' || !payload.next_cursor.trim())) throw new Error('会議一覧の続きの形式を確認できません。');
      const next = payload.next_cursor ?? null;
      if (next && (next === cursor || (append && seenListCursors.has(next)))) throw new Error('会議一覧の続きが進みません。再読み込みしてください。');
      const entries = append ? [...state.meetings, ...payload.meetings] : payload.meetings;
      const unique = new Map(entries.map(entry => [entry?.meeting?.meeting_id, entry]));
      state.meetings = sortMeetings([...unique.values()].filter(entry => !isWithdrawnMeetingEntry(entry)));
      refreshCreateParticipantOptions?.();
      state.nextCursor = next;
      if (!append) state.searchQuery = query;
      if (!append) seenListCursors = new Set();
      if (next) seenListCursors.add(next);
      state.listError = null;
      const selectedMeetingStillListed = state.meetingId !== null
        && state.meetings.some((entry) => entry?.meeting?.meeting_id === state.meetingId);
      const keepCurrentDetail = preserveCurrentDetailId !== null && state.meetingId === preserveCurrentDetailId;
      // A search narrows the list; missing from it says nothing about access to the open meeting.
      if (state.meetingId !== null && !selectedMeetingStillListed && !append && !keepCurrentDetail && !query) {
        advanceDetailGeneration();
        state.detail = null;
        state.meetingId = null;
        state.minutesId = null;
        state.versionId = null;
        state.detailError = '会議詳細を読み込めませんでした。選択中の会議は現在の一覧に含まれません。アクセス権または絞り込み条件を確認して再試行してください。';
      } else if (!state.detail && state.meetingId === null) {
        const hadDetailError = Boolean(state.detailError);
        state.detailError = null;
        if (hadDetailError) renderDetail(null);
      }
      renderList();
      if (!state.detail && !createParticipantBox) renderDetail(null);
      if (!preserveStatus) {
        if (query) setStatus(state.meetings.length ? `検索に一致した会議を${state.meetings.length}件読み込みました。` : '検索に一致する会議はありません。');
        else setStatus(state.meetings.length ? `${state.meetings.length}件の会議を読み込みました。` : 'まだ議事録はありません。');
      }
      if (restoreFocus && typeof listPane.focus === 'function') listPane.focus({ preventScroll: true });
    } catch (error) {
      if (!isCurrentRequest()) return state.meetings;
      state.listError = loadErrorMessage(error, '会議一覧を読み込めませんでした。', 'loadList');
      if (append && !isAccessDenied(error)) {
        state.moreError = loadErrorMessage(error, '続きの会議を読み込めませんでした。', 'loadMore');
        state.listError = null;
        setStatus(state.moreError, 'error');
        return state.meetings;
      }
      const preserve = preserveLoadedStateOnFailure(error);
      const hadDetail = Boolean(state.detail) || state.meetingId !== null;
      if (!preserve) {
        state.meetings = [];
        state.nextCursor = null;
        if (hadDetail) {
          advanceDetailGeneration();
          state.detail = null;
          state.meetingId = null;
          state.minutesId = null;
          state.versionId = null;
          state.detailError = `会議詳細を読み込めませんでした。会議一覧へのアクセスを確認できません。理由: ${state.listError}`;
        }
      }
      renderList();
      if (!preserve && hadDetail) renderDetail(null);
      setStatus(state.listError, 'error');
    } finally {
      if (isCurrentRequest()) { state.loading = false; renderList(); }
    }
    return state.meetings;
  }

  async function loadDetail(meetingId, readback) {
    if (disposed) return null;
    if (tablePage && draft && draft.body !== draft.original) { runLeave(() => loadDetail(meetingId)); return null; }
    selectedDocumentId = null;
    cleanupCreateProject();
    detailDrawer?.open();
    const requestGeneration = advanceDetailGeneration();
    const isCurrentRequest = () => !disposed && requestGeneration === detailRequestGeneration
      && state.meetingId === meetingId;
    state.meetingId = meetingId;
    state.minutesId = null;
    state.detailError = null;
    state.editingMinutesId = null;
    state.withdrawingMinutesId = null;
    renderList();
    if (!readback) {
      setStatus('会議詳細を読み込んでいます。');
      if (detailDrawer) detailPane.replaceChildren(makeElement(doc, 'p', { attrs: { role: 'status' }, textContent: '会議詳細を読み込んでいます。' }));
    }
    try {
      const detail = readback ?? await call(`/${encodeURIComponent(meetingId)}`);
      if (!isCurrentRequest()) return state.detail;
      if (!isRecord(detail) || !isRecord(detail.meeting) || !Array.isArray(detail.minutes) || !Array.isArray(detail.versions)) throw new Error('会議詳細の形式を確認できません。');
      state.detail = detail;
      const allWithdrawn = detail.minutes.length > 0 && detail.minutes.every(d => isRecord(d?.withdrawal));
      if (allWithdrawn) {
        const beforeCount = state.meetings.length;
        state.meetings = state.meetings.filter(e => e.meeting?.meeting_id !== meetingId);
        if (state.meetings.length !== beforeCount || tablePage) renderList();
      } else if (tablePage) {
        const index = state.meetings.findIndex(e => e.meeting?.meeting_id === meetingId);
        if (index >= 0) state.meetings[index] = {
          ...state.meetings[index], meeting: detail.meeting, minutes: detail.minutes.filter(d => !d.withdrawal),
          current_version_states: detail.minutes.filter(d => !d.withdrawal).map(d => {
            const version = detail.versions.find(v => v.version_id === d.current_version_id);
            return { minutes_id: d.minutes_id, version_id: d.current_version_id, status: !version ? 'unknown' : isRecord(version.confirmation) ? 'confirmed' : version.confirmation == null ? 'pending' : 'unknown' };
          }),
        };
        renderList();
      }
      state.detailError = null;
      if (hasConnections()) state.connections = { meetingId, rows: null };
      if (hasParticipants() && state.participants?.meetingId !== meetingId) state.participants = null;
      renderDetail(detail);
      setStatus('会議詳細を読み込みました。');
      if (hasConnections()) void loadConnections(detail, isCurrentRequest);
      if (hasParticipants()) void loadParticipants(detail, isCurrentRequest);
    } catch (error) {
      if (!isCurrentRequest()) return state.detail;
      const preserved = preserveLoadedStateOnFailure(error) && state.detail?.meeting?.meeting_id === meetingId
        ? state.detail
        : null;
      state.detail = preserved;
      state.detailError = loadErrorMessage(error, '会議詳細を読み込めませんでした。', 'loadDetail');
      renderDetail(preserved);
      setStatus(state.detailError, 'error');
    }
    return state.detail;
  }

  if (!tablePage) renderToolbar([]);
  renderDetail(null);
  void loadMeetings();
  if (typeof loadParticipantNames === 'function') {
    void Promise.resolve().then(loadParticipantNames).then(names => {
      if (disposed || !(names instanceof Map)) return;
      participantNames = names;
      renderList();
      refreshParticipantFacts?.();
      for (const refreshLabel of refreshActorLabels) refreshLabel();
      if (!tablePage && state.detail) refreshParticipants(state.detail.meeting);
      refreshCreateParticipantOptions?.();
    }).catch(() => {
      // An unavailable directory leaves the explicit unconfirmed labels in place.
    });
  }
  return {
    contractVersion: MEETING_MINUTES_UI_CONTRACT_VERSION,
    refresh: loadMeetings,
    openMeeting: meetingId => loadDetail(meetingId),
    requestLeave: action => requestLeave(action),
    destroy() {
      disposed = true; listRequestGeneration += 1; advanceDetailGeneration(); cancelSearchTimer();
      cleanupCreateProject();
      pageUI?.destroy(); versionBox?.destroy();
      detailDrawer?.dispose();
      compactToolbar?.destroy();
      participantBox.destroy(); statusBox.destroy(); sortBox.destroy();
      for (const entry of hostBoxes.values()) entry.box.destroy();
    },
    state,
  };
}

export default createMeetingMinutesUI;
