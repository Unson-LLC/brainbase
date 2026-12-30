/*
 * Detail view of the shared meeting-minutes screen.
 *
 * Moved out of meeting-minutes.js without changing behaviour. The screen still owns
 * its state, list, drawer and write path; it hands them in through `ctx`. Values the
 * screen reassigns (generation, pending write, active action, draft) are read and
 * written through `ctx` at the moment they are used, exactly as the closure did.
 */

import {
  isRecord,
  text,
  formatClock,
  formatMonthDay,
  formatStamp,
  dateKey,
  httpUrl,
  CONNECTION_ROWS,
  normalizeConnections,
  normalizeParticipants,
  normalizeCandidateList,
  meetingTiming,
  unscheduledLabel,
  participantsOf,
  formatActionError,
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
} from './normalize.js';
import * as workspaceKit from '../workspace-kit.js?capability=search-band-v1';
import { createReadingLayoutView, normalizeReadingLayout } from './reading-layout.js';

/** Builds the detail renderers and detail actions over the screen context `ctx`. */
export function createMeetingDetailView(ctx) {
  const {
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
    minutesListState, hideConfirmationState: hide = false,
    versionActionExtensions,
    runMinutesWrite,
    createWriteScope,
    advanceDetailGeneration,
    readingLayout,
  } = ctx;

  let versionBox = null;
  let selectedDocumentId = null;
  let identifiersSurface = null;
  let connectionsSlot = null;
  let participantsSlot = null;
  let railProjectSlot = null;
  let railProjectMeeting = null;
  let detailEditButton = null;
  let refreshActorLabels = [];
  let refreshParticipantFacts;
  // Optional reading layout (inline detail only); omitted keeps the existing detail exactly.
  const reading = createReadingLayoutView({ doc, makeElement, button });
  let hostReadingLayout = null;
  let readingHead = null;
  let whoButton = null;

  function readingEnabled() {
    return !tablePage && readingLayout !== undefined && readingLayout !== null && readingLayout !== false;
  }

  // Only a layout whose meeting and version match what is on screen is used.
  function resolveReadingLayout(detail, documentRecord, version) {
    let raw = hostReadingLayout ?? readingLayout;
    if (typeof raw === 'function') {
      try {
        raw = raw({ meeting: detail?.meeting ?? null, document: documentRecord ?? null, version: version ?? null });
      } catch {
        raw = null;
      }
    }
    return normalizeReadingLayout(raw, { meetingId: detail?.meeting?.meeting_id, versionId: version?.version_id });
  }

  function pickVersion(detail, documentRecord, selectedVersion) {
    const versions = detailVersions(detail, documentRecord.minutes_id);
    const latest = versions.find((version) => version.version_id === documentRecord.current_version_id) ?? versions[versions.length - 1] ?? null;
    return selectedVersion ?? latest;
  }

  function fillWho(slot, meeting) {
    fillParticipants(slot, meeting);
    if (!whoButton) return;
    const value = currentParticipants(meeting)?.value ?? null;
    let count = Array.isArray(meeting?.participant_ids) ? meeting.participant_ids.length : 0;
    let unconfirmed = 0;
    if (value?.status === 'recorded') {
      count = value.participants.length;
      unconfirmed = value.participants.filter((participant) => participant.state === 'unconfirmed').length;
    }
    whoButton.textContent = count > 0
      ? `参加 ${count} 名${unconfirmed > 0 ? `・${unconfirmed} 名は未確認` : ''}`
      : '参加者';
    slot.hidden = value?.status === 'none' || !reading.view().who;
    whoButton.setAttribute('aria-expanded', reading.view().who ? 'true' : 'false');
  }

  // The host hands over a layout it prepared (possibly late). It shows only while its
  // meetingId and versionId match the detail on screen; anything else is ignored.
  function setReadingLayout(layout) {
    hostReadingLayout = isRecord(layout) ? layout : null;
    if (ctx.disposed || !readingEnabled() || !state.detail || ctx.pendingWrite) return;
    if (state.editingMinutesId || state.withdrawingMinutesId || ctx.activeDocumentAction) return;
    const shown = state.detail.versions?.find((version) => version?.version_id === state.versionId) ?? null;
    const owner = shown
      ? state.detail.minutes?.find((entry) => entry?.minutes_id === shown.minutes_id) ?? null
      : state.detail.minutes?.[0] ?? null;
    renderDetail(state.detail, owner, shown);
  }

  function resetViewState() {
    refreshParticipantFacts = undefined;
    refreshActorLabels = [];
    detailEditButton = null;
  }

  function resetDocumentSelection() {
    selectedDocumentId = null;
  }

  function refreshParticipantNames() {
    refreshParticipantFacts?.();
    for (const refreshLabel of refreshActorLabels) refreshLabel();
    if (!tablePage && state.detail) refreshParticipants(state.detail.meeting);
  }

  function clearIdentifiers() {
    identifiersSurface?.destroy();
    identifiersSurface = null;
  }

  function destroy() {
    versionBox?.destroy();
    identifiersSurface?.destroy();
    identifiersSurface = null;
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


  function actorLabel(id, explicitName, detail = state.detail) {
    const direct = text(explicitName);
    if (direct) return direct;
    const actorId = text(id);
    if (!actorId) return '';
    const fromDetail = isRecord(detail?.actor_names) ? text(detail.actor_names[actorId]) : '';
    if (fromDetail) return fromDetail;
    const fromDirectory = text(ctx.participantNames.get(actorId));
    if (fromDirectory) return fromDirectory;
    if (PERSON_ID_PATTERN.test(actorId)) return '不明な人';
    return actorId;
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
      disabled: Boolean(ctx.activeDocumentAction),
      attrs: { 'aria-label': '本文を編集する', title: '本文を編集する' },
      onClick: () => {
        if (ctx.activeDocumentAction) return;
        state.editingMinutesId = documentRecord.minutes_id;
        ctx.draft = { original: selected.body, body: selected.body };
        rerender(detail, documentRecord, selected);
      },
    });
    edit.append(workspaceKit.workspaceActionIcon(doc, 'edit'));
    detailEditButton = edit;
    setDetailTools(edit, more);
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
        appendOnce('project-selection', hide ? '編集するには、プロジェクトを1つ選んでください。' : '確認・編集するには、プロジェクトを1つ選んでください。');
      } else {
        appendOnce('permission', hide ? 'この画面では読むことだけができます。編集はプロジェクトの編集権限がある人が行います。' : 'この画面では読むことだけができます。確認はプロジェクトの編集権限がある人が行います。');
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
    if (participantsSlot && state.detail?.meeting?.meeting_id === meeting.meeting_id) (whoButton ? fillWho : fillParticipants)(participantsSlot, meeting);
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

  function renderVersion(detail, documentRecord, selectedVersion, shownNotices, readingCtx = null) {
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
        textContent: `古い版を表示しています。最新は${versionLabel(versions, latest)}${hide ? '' : `（${latestName}）`}です。`,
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
    if (!hide) actions.append(selectedChip);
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
      if (!hide && selected && canEdit(detail, documentRecord) && !isRecord(selected.confirmation) && selectedState.code !== 'unknown' && selectedState.code !== 'creating') {
        const confirm = button(doc, 'この版を確認済みにする', async () => {
          if (ctx.activeDocumentAction || confirm.disabled) return;
          if (!canEdit(detail, documentRecord)) {
            rerender(detail, documentRecord, selected);
            return;
          }
          ctx.activeDocumentAction = { minutesId: documentRecord.minutes_id, kind: 'confirm' };
          confirm.textContent = '確認しています…';
          confirm.setAttribute('aria-busy', 'true');
          setDocumentBusy(true);
          const generation = ctx.detailRequestGeneration;
          try {
            await mutate(`/${encodeURIComponent(detail.meeting.meeting_id)}/minutes/${encodeURIComponent(documentRecord.minutes_id)}/confirm`, {
              version_id: selected.version_id,
              expected_revision: documentRecord.revision,
            });
            if (ctx.disposed || generation !== ctx.detailRequestGeneration) return;
            ctx.activeDocumentAction = null;
            await loadDetail(detail.meeting.meeting_id);
            if (!state.detailError) setStatus(`${selectedLabel}を確認済みにしました。`, 'success');
          } catch (error) {
            if (ctx.activeDocumentAction?.minutesId === documentRecord.minutes_id && ctx.activeDocumentAction.kind === 'confirm') {
              ctx.activeDocumentAction = null;
            }
            confirm.textContent = 'この版を確認済みにする';
            confirm.removeAttribute('aria-busy');
            setDocumentBusy(false);
            if (ctx.disposed || generation !== ctx.detailRequestGeneration) return;
            setStatus(formatActionError('confirm', error, '確認を保存できませんでした。'), 'error');
          }
        }, { className: 'bb-minutes-button is-primary', disabled: Boolean(ctx.activeDocumentAction) });
        confirmBtn = confirm;
        actions.append(confirm);
      }
      if (!tablePage && !readingCtx && native && !viewingOld && canEdit(detail, documentRecord)) {
        editBtn = button(doc, '編集', () => {
          if (ctx.activeDocumentAction) return;
          state.editingMinutesId = documentRecord.minutes_id;
          state.withdrawingMinutesId = null;
          rerender(detail, documentRecord, selected);
        }, { disabled: Boolean(ctx.activeDocumentAction) });
        actions.append(editBtn);
      }
      if (!readingCtx && canEdit(detail, documentRecord) && mayWithdraw(documentRecord)) {
        withdrawBtn = button(doc, '取り下げる', () => {
          if (ctx.activeDocumentAction) return;
          state.withdrawingMinutesId = documentRecord.minutes_id;
          state.editingMinutesId = null;
          rerender(detail, documentRecord, selected);
        }, { className: 'bb-minutes-button is-quiet', disabled: Boolean(ctx.activeDocumentAction) });
        actions.append(withdrawBtn);
      }
    }
    // The drawer's title already shows the state; the footer repeats it only for an old version.
    if (tablePage) { detailDrawer.footer.replaceChildren(...[...actions.children].filter((child, index) => hide || index > 0 || viewingOld)); }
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
      const main = versionContent(doc, selected, { title: detail.meeting?.title });
      if (readingCtx) content.append(reading.renderBody(readingCtx.layout, main, bodyRoot));
      else content.append(main, bodyRoot);
    }
    section.append(content);
    const transcript = documentRecord.metadata?.__brainbase_mcp_meeting_minutes_draft_v1?.transcript;
    if (!editing && typeof transcript === 'string' && transcript.trim() && !readingCtx?.layout.transcript) {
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
      versionBox = workspaceKit.workspaceCombobox(doc, {
        label: '版', appearance: 'compact', searchable: false, showHints: false, showCount: false,
        value: selected?.version_id,
        options: [...versions].reverse().map(v => ({ value: v.version_id, label: `${versionLabel(versions,v)}${v.version_id===latest?.version_id?'（最新）':''}` })),
        onChange: value => {
          if (ctx.activeDocumentAction) return;
          runLeave(() => { state.editingMinutesId=null; ctx.draft=null; rerender(detail,documentRecord,versions.find(v=>v.version_id===value)); });
        },
      });
      meta.prepend(versionBox.root); meta.classList.add('mp-version-line');
      // The dropdown names the version, so the text beside it does not repeat it.
      if (viewingOld) {
        const latestName = latestState.code === 'confirmed' ? '確認済み' : latestState.label;
        meta.classList.add('is-old');
        metaSpan.textContent = `古い版です。最新は${versionLabel(versions, latest)}${hide ? '' : `（${latestName}）`}`;
        metaSpan.setAttribute('role', 'status');
        meta.append(button(doc, '最新の版に戻る', () => {
          if (ctx.activeDocumentAction) return;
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
    let openHistory = null;
    if (!tablePage && versions.length >= 2) {
      const history = makeElement(doc, 'div', { className: 'bb-minutes-version-history is-collapsed', attrs: { 'aria-label': '版の履歴' } });
      const historyButton = button(doc, `版の履歴（${versions.length}件）`, () => {
        const collapsed = history.className.includes('is-collapsed');
        history.className = collapsed ? 'bb-minutes-version-history' : 'bb-minutes-version-history is-collapsed';
        historyButton.textContent = collapsed ? `版の履歴を閉じる（${versions.length}件）` : `版の履歴（${versions.length}件）`;
      });
      meta.append(historyButton);
      openHistory = () => {
        if (history.className.includes('is-collapsed')) historyButton.click?.();
        historyButton.focus?.();
      };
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
          ...(hide ? [] : [stateChip(itemState)]),
          makeElement(doc, 'span', { className: 'bb-minutes-version-stamp', textContent: historyStamp(version, clock()) }),
        );
        const secondLine = () => hide ? [creatorFact(version, resolveActor), ...(version?.predecessor_version_id ? [`${versionLabel(versions, versions.find(c => c.version_id === version.predecessor_version_id))}を訂正`] : [])].join('・') : historySecondLine(version, versions, latest, resolveActor);
        const secondaryLine = makeElement(doc, 'span', { className: 'bb-minutes-version-line is-secondary', textContent: secondLine() });
        refreshActorLabels.push(() => { secondaryLine.textContent = secondLine(); });
        versionButton.append(line1, secondaryLine);
        versionButton.addEventListener('click', () => {
          if (ctx.activeDocumentAction) return;
          state.editingMinutesId = null;
          rerender(detail, documentRecord, version);
        });
        historyButtons.push(versionButton);
        history.append(versionButton);
      }
      section.append(history);
    }
    let extensionHost = section;
    if (readingCtx && !editing) {
      // The storage information stays out of the way until the menu asks for it.
      extensionHost = makeElement(doc, 'div', { className: 'bb-minutes-storage-slot', attrs: { 'data-minutes-storage-slot': 'true' } });
      extensionHost.hidden = !reading.view().storage;
      section.append(extensionHost);
    }
    if (!editing) {
      appendVersionActionExtensions(doc, extensionHost, {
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
    if (readingCtx && readingHead) {
      const source = isRecord(selected?.source_ref) ? selected.source_ref : null;
      const sourceUrl = httpUrl(source?.locator);
      const busy = Boolean(ctx.activeDocumentAction);
      const items = [];
      if (!withdrawal && !editing && native && !viewingOld && canEdit(detail, documentRecord)) {
        items.push({ key: 'edit', label: '編集', disabled: busy, run: () => {
          if (ctx.activeDocumentAction) return;
          state.editingMinutesId = documentRecord.minutes_id;
          state.withdrawingMinutesId = null;
          rerender(detail, documentRecord, selected);
        } });
      }
      if (openHistory) items.push({ label: '版の履歴', run: openHistory });
      if (sourceUrl) items.push({ label: `元の記録を開く（${text(source?.provider, '元の記録')}）`, href: sourceUrl });
      if (extensionHost !== section && Array.isArray(versionActionExtensions) && versionActionExtensions.length) {
        items.push({ label: '保存先の情報', run: () => {
          reading.view().storage = !reading.view().storage;
          extensionHost.hidden = !reading.view().storage;
        } });
      }
      if (!withdrawal && !editing && canEdit(detail, documentRecord) && mayWithdraw(documentRecord)) {
        items.push({ key: 'withdraw', label: '取り下げる', disabled: busy, run: () => {
          if (ctx.activeDocumentAction) return;
          state.withdrawingMinutesId = documentRecord.minutes_id;
          state.editingMinutesId = null;
          rerender(detail, documentRecord, selected);
        } });
      }
      const menu = reading.renderMenu(items);
      if (menu) {
        readingHead.append(menu.root);
        editBtn = menu.byKey.get('edit') ?? null;
        withdrawBtn = menu.byKey.get('withdraw') ?? null;
      }
    }
    renderRail(selected, documentRecord, detail.meeting);
    return section;
  }

  async function showMinutesWrite(intent, title, body, onConfirmed, createSubmit) {
    if (ctx.pendingWrite) return;
    const create = intent.kind === 'createMeeting';
    if (create) {
      if (!createWriteScope.begin(intent.operationKey)) {
        setStatus('前の作成結果を確認できるまで、新しい会議は作成できません。', 'error');
        return;
      }
      createSubmit.disabled = true;
    }
    const controller = new AbortController();
    ctx.pendingWrite = controller;
    const generation = ctx.detailRequestGeneration;
    const current = () => !ctx.disposed && !controller.signal.aborted && generation === ctx.detailRequestGeneration;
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
        ctx.pendingWrite = null;
        await onConfirmed(detail);
      } else if (rejected) {
        ctx.pendingWrite = null;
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
    field.input.value = ctx.draft?.body ?? selected.body;
    field.input.rows = tablePage ? 10 : 16;
    if (tablePage) {
      field.input.className = 'mp-edit-body';
      field.wrapper.querySelector('.bb-minutes-label')?.classList.add('bb-ws-visually-hidden');
      field.input.addEventListener('input', () => { ctx.draft = { original: selected.body, body: field.input.value }; });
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
      stop = button(doc, 'やめる', () => runLeave(() => { state.editingMinutesId = null; ctx.draft = null; rerender(detail, documentRecord, selected); }), { className: 'bb-minutes-button is-quiet' });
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
          const generation = ctx.detailRequestGeneration + 1;
          ctx.draft = null;
          await loadDetail(detail.meeting.meeting_id, confirmed);
          if (!ctx.disposed && generation === ctx.detailRequestGeneration && !state.detailError) {
            setStatus('新しい版を保存しました。', 'success');
          }
        });
        return;
      }
      if (ctx.activeDocumentAction || save.disabled) return;
      ctx.activeDocumentAction = { minutesId: documentRecord.minutes_id, kind: 'save' };
      save.disabled = true;
      cancel.disabled = true;
      if (tablePage) {
        ctx.draft.saving=true; field.input.readOnly=true;
        stop?.setAttribute('disabled','');
        versionBox?.update({disabled:true}); save.textContent='保存しています。';
      }
      const generation = ctx.detailRequestGeneration;
      try {
        await mutate(`/${encodeURIComponent(detail.meeting.meeting_id)}/minutes/${encodeURIComponent(documentRecord.minutes_id)}`, body);
        if (ctx.disposed || generation !== ctx.detailRequestGeneration) return;
        ctx.activeDocumentAction = null;
        state.editingMinutesId = null;
        const savedDraft = ctx.draft; ctx.draft = null;
        await loadDetail(detail.meeting.meeting_id);
        if (!state.detailError) setStatus(`第${versions.length + 1}版として保存しました。${hide ? '' : '確認待ちです。'}`, 'success');
        else if (tablePage && savedDraft) { savedDraft.saving=false; ctx.draft=savedDraft; state.editingMinutesId=documentRecord.minutes_id; rerender(detail,documentRecord,selected); }
      } catch (error) {
        if (ctx.activeDocumentAction?.minutesId === documentRecord.minutes_id && ctx.activeDocumentAction.kind === 'save') {
          ctx.activeDocumentAction = null;
        }
        save.disabled = false;
        cancel.disabled = false;
        if (tablePage) { ctx.draft.saving=false; field.input.readOnly=false; stop?.removeAttribute('disabled'); versionBox?.update({disabled:false}); save.textContent='新しい版として保存'; }
        if (ctx.disposed || generation !== ctx.detailRequestGeneration) return;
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
      if (ctx.activeDocumentAction) return;
      state.withdrawingMinutesId = null;
      rerender(detail, documentRecord, selected);
    });
    const confirm = button(doc, '取り下げる', async () => {
      if (ctx.activeDocumentAction || confirm.disabled) return;
      if (!canEdit(detail, documentRecord) || !mayWithdraw(documentRecord)) {
        state.withdrawingMinutesId = null;
        rerender(detail, documentRecord, selected);
        return;
      }
      ctx.activeDocumentAction = { minutesId: documentRecord.minutes_id, kind: 'withdraw' };
      confirm.disabled = true;
      confirm.textContent = '取り下げています…';
      confirm.setAttribute('aria-busy', 'true');
      cancel.disabled = true;
      setDocumentBusy?.(true);
      const generation = ctx.detailRequestGeneration;
      try {
        const withdrawnDetail = await mutate(`/${encodeURIComponent(detail.meeting.meeting_id)}/minutes/${encodeURIComponent(documentRecord.minutes_id)}/withdraw`, {
          expected_revision: documentRecord.revision,
        });
        if (ctx.disposed || generation !== ctx.detailRequestGeneration) return;
        ctx.activeDocumentAction = null;
        state.withdrawingMinutesId = null;
        const hasValidDetail = isRecord(withdrawnDetail) && isRecord(withdrawnDetail.meeting)
          && Array.isArray(withdrawnDetail.minutes) && Array.isArray(withdrawnDetail.versions);
        const remainingActive = hasValidDetail
          ? withdrawnDetail.minutes.filter((item) => !isRecord(item?.withdrawal)).length
          : (Array.isArray(detail.minutes)
            ? detail.minutes.filter((item) => item?.minutes_id !== documentRecord.minutes_id && !isRecord(item?.withdrawal)).length
            : 0);
        if (remainingActive === 0) {
          const beforeCount = state.meetings.length;
          state.meetings = state.meetings.filter((entry) => entry?.meeting?.meeting_id !== detail.meeting.meeting_id);
          const removed = beforeCount - state.meetings.length;
          if (removed > 0 && typeof state.totalCount === 'number' && Number.isSafeInteger(state.totalCount) && state.totalCount >= 0) state.totalCount = Math.max(0, state.meetings.length, state.totalCount - removed);
          if (tablePage) {
            state.meetingId = null; state.minutesId = null; state.versionId = null; state.detail = null; state.detailError = null;
            renderList();
            detailDrawer.close();
            setStatus('議事録を取り下げました。', 'success');
            await loadMeetings({ quiet: true, preserveStatus: true });
            if (!ctx.disposed && !state.listError) setStatus('議事録を取り下げました。', 'success');
            return;
          }
          renderList();
        }
        if (hasValidDetail) {
          await loadDetail(detail.meeting.meeting_id, withdrawnDetail);
        } else {
          await loadDetail(detail.meeting.meeting_id);
        }
        if (!state.detailError) setStatus('議事録を取り下げました。', 'success');
        await loadMeetings({ quiet: true, preserveStatus: true, preserveCurrentDetailId: detail.meeting.meeting_id });
        if (!ctx.disposed && !state.detailError && !state.listError) setStatus('議事録を取り下げました。', 'success');
      } catch (error) {
        if (ctx.activeDocumentAction?.minutesId === documentRecord.minutes_id && ctx.activeDocumentAction.kind === 'withdraw') {
          ctx.activeDocumentAction = null;
        }
        confirm.disabled = false;
        confirm.textContent = '取り下げる';
        confirm.removeAttribute('aria-busy');
        cancel.disabled = false;
        setDocumentBusy?.(false);
        if (ctx.disposed || generation !== ctx.detailRequestGeneration) return;
        setStatus(formatActionError('withdraw', error, '取り下げられませんでした。'), 'error');
      }
    }, { className: 'bb-minutes-button is-danger' });
    row.append(confirm, cancel);
    panel.append(row);
    return panel;
  }

  function renderDetail(detail, documentRecord = null, selectedVersion = null) {
    if (ctx.pendingWrite) return;
    // Reloading the list after create used to flash the "choose a meeting" text inside the closing create form.
    // Every other empty render (a canceled write included) still clears the drawer.
    if (tablePage && ctx.reloadingAfterCreate && !state.detailError && (!detail || !isRecord(detail.meeting))) return;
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
    const documents = Array.isArray(detail.minutes) ? detail.minutes : [];
    // A missing, late or mismatched layout leaves the existing detail untouched.
    const readingLayoutNow = readingEnabled() && documents.length === 1
      ? resolveReadingLayout(detail, documents[0], pickVersion(detail, documents[0], documents[0].minutes_id === documentRecord?.minutes_id ? selectedVersion : null))
      : null;
    const readingOn = readingLayoutNow !== null;
    if (readingOn) reading.begin(meeting.meeting_id);
    whoButton = null;
    const header = makeElement(doc, 'header', { className: 'bb-minutes-detail-head' });
    readingHead = readingOn ? header : null;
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
      const context = ctx.pageUI.project(meeting);
      const card = makeElement(doc, 'div', { className: 'mp-detail-card' });
      card.append(makeElement(doc, 'h2', { textContent: text(meeting.title, '無題の会議') }));
      const meta = makeElement(doc, 'div', { className: 'mp-card-meta' });
      meta.append(...(hide ? [] : [minutesConfirmation(doc, minutesListState(detail))]), context.root); card.append(meta);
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
      if (!hide && currentVersion?.confirmation) {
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
      if (readingOn) {
        const slot = participantsSlot;
        whoButton = button(doc, '参加者', () => {
          reading.view().who = !reading.view().who;
          fillWho(slot, meeting);
        }, { className: 'bb-minutes-button is-quiet bb-minutes-who', attrs: { 'aria-expanded': 'false' } });
        detailPane.append(whoButton);
        fillWho(slot, meeting);
      } else {
        fillParticipants(participantsSlot, meeting);
      }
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
    const shownNotices = new Set();
    if (documents.length === 0) {
      detailPane.append(makeElement(doc, 'p', { className: 'bb-minutes-warning', textContent: '議事録文書を読み取れません。' }));
      appendReadOnlyNotice(detailPane, null, detail, null, shownNotices);
    }
    if (tablePage && documents.length > 1) {
      const active = documentRecord?.minutes_id ?? selectedDocumentId ?? documents[0].minutes_id;
      const controls = workspaceKit.workspacePills(doc, { label: '議事録', items: documents.map(d => ({ value: d.minutes_id, label: d.title || '議事録' })), value: active,
        onChange: value => runLeave(() => { selectedDocumentId=value; state.editingMinutesId=null; ctx.draft=null; rerender(detail,documents.find(d=>d.minutes_id===value),null); }),
      }); controls.classList.add('mp-document-tabs'); detailPane.append(controls);
    }
    for (const documentRecordValue of documents) {
      if (tablePage && documentRecordValue.minutes_id !== (documentRecord?.minutes_id ?? selectedDocumentId ?? documents[0]?.minutes_id)) continue;
      detailPane.append(renderVersion(
        detail,
        documentRecordValue,
        documentRecordValue.minutes_id === documentRecord?.minutes_id ? selectedVersion : null,
        shownNotices,
        readingOn ? { layout: readingLayoutNow } : null,
      ));
    }
    readingHead = null;
    if (tablePage && connectionsSlot) { connectionsSlot.classList.add('mp-detail-section'); detailPane.append(connectionsSlot); }
  }


  return {
    renderDetail,
    setReadingLayout,
    rerender,
    showMinutesWrite,
    hasConnections,
    hasParticipants,
    loadConnections,
    loadParticipants,
    refreshParticipants,
    resetViewState,
    clearIdentifiers,
    resetDocumentSelection,
    refreshParticipantNames,
    destroy,
  };
}
