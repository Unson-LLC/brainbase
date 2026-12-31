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

import {
  isRecord,
  text,
  formatClock,
  formatMonthDay,
  formatStamp,
  dayHeading,
  dateKey,
  httpUrl,
  CONNECTION_ROWS,
  normalizeConnections,
  normalizeParticipants,
  normalizeCandidateList,
  meetingTiming,
  unscheduledLabel,
  updatedTime,
  sortMeetings,
  participantsOf,
  matchesFilters,
  formatActionError,
  loadErrorMessage,
  sourceLabel,
  withoutRepeatedTitle,
  detailVersions,
  versionLabel,
  PERSON_ID_PATTERN,
  confirmationDetail,
  versionState,
  creatorFact,
  historyStamp,
  historySecondLine,
  listedVersionNumber,
  listState,
} from './meeting-minutes/normalize.js';
import { createMeetingCreateForm } from './meeting-minutes/create-form.js';
import { createMeetingDetailView } from './meeting-minutes/detail-view.js?capability=hide-confirmation-state-v1';

// A new lazy screen must not reuse the pre-search-band kit cached by an open tab.
// The capability query gives this compatible kit its own browser module identity.
import * as workspaceKit from './workspace-kit.js?capability=search-band-v1';
const { workspaceActionIcon, workspaceSearchBand, workspaceCompactToolbar, workspaceCombobox, workspaceDetailDrawer } = workspaceKit;

// Likewise, an open tab may hold page and detail modules cached from before hideConfirmationState and formatListCount existed.
import { createMinutesPage, isWithdrawnMeetingEntry, formatListCount, mergeTotalCount, minutesListState, minutesDateCell, minutesConfirmation } from './meeting-minutes-page.js?capability=total-count-v1';

export const MEETING_MINUTES_UI_CONTRACT_VERSION = 'brainbase.meeting-minutes-ui.v1';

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

function idempotencyKey() {
  const random = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `meeting-minutes-${random}`;
}

function createHttpError(status, payload) {
  const raw = payload?.error;
  const info = isRecord(raw) ? raw : {};
  return Object.assign(new Error(text(info.message) || text(payload?.message) || `HTTP ${status}`), {
    name: 'MeetingMinutesUIHttpError', status, code: text(info.code) || (typeof raw === 'string' && raw.trim()) || `http_${status}`,
  });
}

function isAccessDenied(error) {
  return [401, 403, 404].includes(Number(error?.status)) || ['authorization_denied', 'not_found', 'meeting_minutes_scope_denied', 'authentication_required', 'meeting_minutes_authentication_required'].includes(text(error?.code));
}

function preserveLoadedStateOnFailure(error) {
  const status = Number(error?.status);
  return !isAccessDenied(error) && (!Number.isFinite(status) || status === 408 || status === 429 || status >= 500);
}

export function createMeetingMinutesUI({
  root,
  rail = null,
  detailPresentation = 'inline',
  toolbarPresentation = 'expanded',
  pagePresentation,
  recommendGrouping, hideConfirmationState = false,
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
  readingLayout,
  loadReadingLayout = () => import('./meeting-minutes/reading-layout.js'),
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
    nextCursor: null, totalCount: null, // totalCount: the optional total_count of the list API, or null when unknown.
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
  const useServerSearch = serverSearch === true, hideConfirmation = hideConfirmationState === true;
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
  let refreshCreateParticipantOptions;
  let participantNames = new Map();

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

  const tablePage = pagePresentation === 'table';
  let pageUI = null;
  let draft = null;
  let pendingLeave = null;
  let detailView = null;
  const detailNotice = makeElement(doc,'span',{className:'mp-saved',attrs:{role:'status'}});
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
    makeElement(doc, 'p', { className: 'bb-minutes-lead', textContent: hideConfirmation ? '新しい会議から読みます。' : '新しい会議から読み、確認待ちを見つけて確認します。' }),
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
  let createForm = null;
  const cleanupCreateProject = () => {
    createProjectBox?.destroy();
    createProjectBox = null;
    createParticipantBox?.destroy();
    createParticipantBox = null;
    refreshCreateParticipantOptions = undefined;
    detailView?.resetViewState();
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
  const matchesLocalFilters = (entry, filters) => matchesFilters(entry, { ...filters, ...(useServerSearch ? { query: '' } : {}), ...(hideConfirmation ? { status: '' } : {}) });
  const fromInput = makeElement(doc, 'input', { className: 'bb-minutes-input', type: 'date', attrs: { 'aria-label': '期間の始め' } });
  const toInput = makeElement(doc, 'input', { className: 'bb-minutes-input', type: 'date', attrs: { 'aria-label': '期間の終わり' } });
  fromInput.addEventListener('change', () => { state.filters.from = fromInput.value; renderList(); });
  toInput.addEventListener('change', () => { state.filters.to = toInput.value; renderList(); });
  const period = makeElement(doc, 'span', { className: 'bb-minutes-filter-period' });
  period.append(fromInput, makeElement(doc, 'span', { className: 'bb-minutes-filter-period-sep', textContent: '〜', attrs: { 'aria-hidden': 'true' } }), toInput);
  const participantBox = filterCombobox('参加者', [{ value: '', label: 'すべての参加者' }], '', (value) => { state.filters.participant = value; renderList(); });
  const statusBox = hideConfirmation ? null : filterCombobox('確認の状態', STATE_FILTERS, '', (value) => { state.filters.status = value; renderList(); });
  const sortBox = filterCombobox('並べ替え', SORTS, state.sort, (value) => { state.sort = value; renderList(); });
  const hostSlot = makeElement(doc, 'div', { className: 'bb-minutes-filter-host' });
  const participantField = filterField('参加者', participantBox.root);
  const statusField = hideConfirmation ? null : filterField('確認の状態', statusBox.root), statusParts = statusField ? [statusField] : [];
  const reset = button(doc, '条件を外す', () => clearFilters(), { className: 'bb-minutes-button bb-minutes-filter-reset' });
  const keywordField = filterField('キーワード', keyword, 'is-keyword');
  const sortField = filterField('並べ替え', sortBox.root);
  let compactToolbar = null;
  if (compact && !tablePage) {
    const filters = makeElement(doc, 'div', { className: 'bb-minutes-compact-filters' });
    filters.append(hostSlot, filterField('期間', period, 'is-period'), participantField, ...statusParts);
    compactToolbar = searchBand ? workspaceSearchBand(doc, { root: toolbar, query: keyword, filters, sort: sortBox, reset, onResetSort: () => { state.sort = SORTS[0].value; renderList(); } }) : workspaceCompactToolbar(doc, { root: toolbar, query: keyword, filters, sort: sortBox, reset });
  } else if (!tablePage) toolbar.append(keywordField, hostSlot, filterField('期間', period, 'is-period'), participantField, ...statusParts, sortField, reset);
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
      initialView, onViewChange, hideConfirmationState: hideConfirmation,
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
    detailView?.clearIdentifiers();
    detailDrawer?.setTools?.(detailNotice, ...tools);
  }
  function setDrawerView(view) {
    if (tablePage) detailDrawer.dialog.setAttribute('data-minutes-drawer', view);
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
    const hasStates = !hideConfirmation && meetings.some((entry) => listState(entry));
    if (!hasStates) state.filters.status = '';
    statusBox?.update({ value: state.filters.status });
    if (statusField) statusField.hidden = !hasStates;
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
    const rowState = hideConfirmation ? null : listState(entry);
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
    const hostNarrowed = currentHostFilters().some(filter => filter.placement !== 'scope' && (filter.multiple ? (filter.values ?? []).length > 0 : Boolean(text(filter.value))));
    const narrowed = visible.length !== meetings.length || clientFiltersActive() || hostNarrowed;
    head.append(makeElement(doc, 'p', {
      className: 'bb-minutes-sort-note',
      textContent: formatListCount({ loadedCount: meetings.length, visibleCount: visible.length, narrowed, nextCursor: state.nextCursor, totalCount: state.totalCount, searching: serverSearchActive() }),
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

  let reading = { decorate() {}, syncWho() {}, set() {} }, pendingReading, readingFits = (l, d = state.detail) => isRecord(l) && Boolean(text(state.versionId)) && text(l.meetingId) === text(d?.meeting?.meeting_id) && text(l.versionId) === text(state.versionId) && Boolean(d?.versions?.some(v => v?.version_id === state.versionId)); // reading-layout.js loads only if readingLayout is given (if unserved the plain detail stays); while it loads, keep only a host value for the meeting/version on screen and drop it once the screen moves on
  const readingGate = { decorate: (...a) => { if (pendingReading !== undefined && !readingFits(pendingReading, a[1])) pendingReading = undefined; reading.decorate(...a); }, syncWho: () => reading.syncWho(), set: layout => { pendingReading = readingFits(layout) ? layout : undefined; reading.set(layout); } };
  if (!tablePage && readingLayout != null && readingLayout !== false) {
    Promise.resolve().then(loadReadingLayout).then(({ createReadingLayoutView }) => {
      if (disposed) return;
      reading = createReadingLayoutView({ doc, state, makeElement, button, readingLayout, busy: () => Boolean(pendingWrite || activeDocumentAction), render: (...args) => detailView.renderDetail(...args) });
      reading.set(pendingReading ?? null);
    }).catch(error => console.warn('meeting-minutes: reading layout unavailable', error));
  }
  detailView = createMeetingDetailView({
    doc,
    state,
    tablePage,
    rail,
    detailDrawer,
    detailPane,
    makeElement,
    labelInput,
    button,
    clear,
    runLeave,
    setDetailTools,
    setDrawerView,
    appendLoadError,
    setStatus,
    call,
    mutate,
    loadDetail,
    loadMeetings,
    renderList,
    canEdit,
    mayWithdraw,
    editDecision,
    participantText,
    stateChip,
    clock,
    meetingParticipants,
    meetingConnections,
    meetingLabel,
    meetingLabelText,
    minutesConfirmation,
    minutesListState, hideConfirmationState: hideConfirmation,
    versionActionExtensions,
    runMinutesWrite,
    createWriteScope,
    advanceDetailGeneration,
    reading: readingGate,
    get disposed() { return disposed; },
    get detailRequestGeneration() { return detailRequestGeneration; },
    get pendingWrite() { return pendingWrite; },
    set pendingWrite(value) { pendingWrite = value; },
    get activeDocumentAction() { return activeDocumentAction; },
    set activeDocumentAction(value) { activeDocumentAction = value; },
    get draft() { return draft; },
    set draft(value) { draft = value; },
    get participantNames() { return participantNames; },
    get pageUI() { return pageUI; },
    get reloadingAfterCreate() { return reloadingAfterCreate; },
  });

  function renderDetail(...args) { return detailView.renderDetail(...args); }
  function showMinutesWrite(...args) { return detailView.showMinutesWrite(...args); }

  // The create form lives in meeting-minutes/create-form.js. It is built on first use,
  // when every binding it reads already exists, as the inline form did.
  function createFormView() {
    createForm ??= createMeetingCreateForm({
      doc,
      state,
      tablePage,
      detailDrawer,
      detailPane,
      makeElement,
      labelInput,
      filterField,
      participantOption,
      participantText,
      createProjectOptions,
      createProjectValue,
      createBodyLabel,
      createBodyPlaceholder,
      participantIdentities,
      currentPrincipalId,
      summarizeTranscript,
      createMeeting,
      runMinutesWrite,
      createWriteScope,
      shouldOpenCreatedMeeting,
      idempotencyKey,
      canCreate,
      createReason,
      clear,
      setDrawerView,
      setDetailTools,
      advanceDetailGeneration,
      renderList,
      renderDetail,
      loadDetail,
      loadMeetings,
      reloadAfterCreate,
      showMinutesWrite,
      mutate,
      setStatus,
      get pageUI() { return pageUI; },
      get disposed() { return disposed; },
      get detailRequestGeneration() { return detailRequestGeneration; },
      get drawerCloseGeneration() { return drawerCloseGeneration; },
      get createProjectBox() { return createProjectBox; },
      set createProjectBox(value) { createProjectBox = value; },
      get createParticipantBox() { return createParticipantBox; },
      set createParticipantBox(value) { createParticipantBox = value; },
      get refreshCreateParticipantOptions() { return refreshCreateParticipantOptions; },
      set refreshCreateParticipantOptions(value) { refreshCreateParticipantOptions = value; },
    });
    return createForm;
  }

  function renderCreateForm() { return createFormView().renderCreateForm(); }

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
      state.nextCursor = next; state.totalCount = mergeTotalCount(state.totalCount, payload, append);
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
        state.nextCursor = null; state.totalCount = null;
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
    detailView.resetDocumentSelection();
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
        state.meetings = state.meetings.filter(e => e.meeting?.meeting_id !== meetingId); if (state.totalCount !== null) state.totalCount = Math.max(state.meetings.length, state.totalCount - (beforeCount - state.meetings.length));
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
      if (detailView.hasConnections()) state.connections = { meetingId, rows: null };
      if (detailView.hasParticipants() && state.participants?.meetingId !== meetingId) state.participants = null;
      renderDetail(detail);
      setStatus('会議詳細を読み込みました。');
      if (detailView.hasConnections()) void detailView.loadConnections(detail, isCurrentRequest);
      if (detailView.hasParticipants()) void detailView.loadParticipants(detail, isCurrentRequest);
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
      detailView.refreshParticipantNames();
      refreshCreateParticipantOptions?.();
    }).catch(() => {
      // An unavailable directory leaves the explicit unconfirmed labels in place.
    });
  }
  return {
    contractVersion: MEETING_MINUTES_UI_CONTRACT_VERSION,
    refresh: loadMeetings,
    openMeeting: meetingId => loadDetail(meetingId),
    setReadingLayout: readingGate.set,
    requestLeave: action => requestLeave(action),
    destroy() {
      disposed = true; listRequestGeneration += 1; advanceDetailGeneration(); cancelSearchTimer();
      cleanupCreateProject();
      pageUI?.destroy(); detailView?.destroy();
      detailDrawer?.dispose();
      compactToolbar?.destroy();
      participantBox.destroy(); statusBox?.destroy(); sortBox.destroy();
      for (const entry of hostBoxes.values()) entry.box.destroy();
    },
    state,
  };
}

export default createMeetingMinutesUI;
