const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const TOKYO = 'Asia/Tokyo';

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

export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function parseDate(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function pad(part) {
  return String(part).padStart(2, '0');
}

export function formatClock(date) {
  const { hour, minute } = tokyoParts(date);
  return `${pad(hour)}:${pad(minute)}`;
}

export function formatMonthDay(date) {
  const { month, day } = tokyoParts(date);
  return `${month}/${day}`;
}

export function formatStamp(value) {
  const date = parseDate(value);
  return date ? `${formatMonthDay(date)} ${formatClock(date)}` : '';
}

export function dayHeading(date, today) {
  const { year, month, day } = tokyoParts(date);
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  const label = `${month}/${day}（${weekday}）`;
  return tokyoDayNumber(date) === tokyoDayNumber(today) ? `今日 ${label}` : label;
}

export function dateKey(date) {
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

export function httpUrl(value) {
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

export const CONNECTION_ROWS = Object.freeze([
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

export function normalizeConnections(value) {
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

export function normalizeParticipants(value) {
  if (!isRecord(value) || !['recorded', 'none', 'unavailable'].includes(value.status)) return { status: 'unavailable' };
  if (value.status !== 'recorded') return { status: value.status };
  const participants = Array.isArray(value.participants) ? value.participants.map(normalizeParticipant) : [];
  if (participants.some((participant) => participant === null)) return { status: 'unavailable' };
  if (!participants.length) return { status: 'none' };
  return { status: 'recorded', participants, redrafting: value.redrafting === true };
}

export function normalizeCandidateList(values, idField) {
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

export function meetingTiming(entry) {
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

export function unscheduledLabel(timing) {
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

export function updatedTime(entry) {
  let latest = latestVersionTime(entry);
  for (const documentRecord of Array.isArray(entry?.minutes) ? entry.minutes : []) {
    const date = parseDate(documentRecord?.updated_at);
    if (date && (!latest || date > latest)) latest = date;
  }
  return latest ?? importTime(entry);
}

export function sortMeetings(meetings, sort = 'scheduled-desc') {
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

export function participantsOf(entry) {
  const ids = entry?.meeting?.participant_ids;
  return Array.isArray(ids) ? ids.map((id) => text(id)).filter(Boolean) : [];
}

export function matchesFilters(entry, filters) {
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

function isRawErrorMessage(message) {
  const value = text(message);
  if (!value) return true;
  if (/^HTTP\s+\d+\b/iu.test(value)) return true;
  if (/^[a-z0-9_.:-]+$/iu.test(value)) return true;
  return !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(value);
}

export function formatActionError(action, error, fallback) {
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

export function loadErrorMessage(error, fallback, action = 'loadList') {
  return formatActionError(action, error, fallback);
}

export function sourceLabel(source) {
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
export function withoutRepeatedTitle(lines, title) {
  const first = lines.findIndex((line) => line.trim() !== '');
  if (first < 0) return lines;
  const heading = /^#{1,6}\s+(.+)$/u.exec(lines[first]);
  return heading && sameTitle(heading[1], title) ? lines.slice(first + 1) : lines;
}

export function detailVersions(detail, minutesId) {
  if (!isRecord(detail) || !Array.isArray(detail.versions)) return [];
  return byCreatedAt(detail.versions.filter((version) => version?.minutes_id === minutesId));
}

export function versionLabel(versions, version) {
  const index = versions.findIndex((candidate) => candidate?.version_id === version?.version_id);
  return index >= 0 ? `第${index + 1}版` : '版';
}

export const PERSON_ID_PATTERN = /^(?:per_|person[-_]|usr_|user[-_]|svc_|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$)/iu;

function defaultActorLabel(id, explicitName) {
  return text(explicitName) || text(id);
}

export function confirmationDetail(confirmation, resolveActor = defaultActorLabel) {
  const when = formatStamp(confirmation?.confirmed_at) || text(confirmation?.confirmed_at);
  const person = resolveActor(confirmation?.actor_id, text(confirmation?.actor_name) || text(confirmation?.confirmed_by_name));
  if (when && person) return `${when} ${person}が確認`;
  if (when) return `${when} 確認した人の記録がありません`;
  if (person) return `${person}が確認`;
  return '確認済み';
}

export function versionState(version, versions, latest, resolveActor = defaultActorLabel) {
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

export function creatorFact(version, resolveActor = defaultActorLabel) {
  const creator = resolveActor(version?.created_actor_id, text(version?.created_actor_name) || text(version?.created_by_name));
  return creator ? `作成 ${creator}` : '作成者は未記録';
}

export function historyStamp(version, today) {
  const created = parseDate(version?.created_at);
  return created
    ? `${formatMonthDay(created)} ${formatClock(created)} 作成（${relativeDay(created, today)}）`
    : '作成日時は未記録';
}

export function historySecondLine(version, versions, latest, resolveActor = defaultActorLabel) {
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

export function listedVersionNumber(entry) {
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

export function listState(entry) {
  const versions = listedVersions(entry);
  if (!versions.length) return null;
  const documents = Array.isArray(entry?.minutes) ? entry.minutes : [];
  const currentId = documents.map((documentRecord) => text(documentRecord?.current_version_id)).find(Boolean);
  const latest = versions.find((version) => version.version_id === currentId) ?? versions[versions.length - 1];
  return versionState(latest, versions, latest);
}

export function createHttpError(status, payload) {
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

export function isAccessDenied(error) {
  const status = Number(error?.status);
  const code = text(error?.code);
  return status === 401 || status === 403 || status === 404
    || code === 'authorization_denied' || code === 'not_found'
    || code === 'meeting_minutes_scope_denied'
    || code === 'authentication_required'
    || code === 'meeting_minutes_authentication_required';
}

export function preserveLoadedStateOnFailure(error) {
  if (isAccessDenied(error)) return false;
  const status = Number(error?.status);
  if (Number.isFinite(status)) return status === 408 || status === 429 || status >= 500;
  return true;
}
