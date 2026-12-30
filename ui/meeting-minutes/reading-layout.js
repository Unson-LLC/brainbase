/*
 * Optional reading layout for the meeting-minutes detail
 * (docs/specs/story-meeting-minutes-reading-layout-v1.md).
 *
 * The host prepares the data (asynchronously if it likes); this module never fetches it.
 * sourceOffset is a JavaScript string index (UTF-16 code unit) into transcript.text.
 */

import { isRecord, text, httpUrl } from './normalize.js';

export const READING_NOT_FOUND_MESSAGE = 'もとの発言が見つかりません';

function normalizeReadingSections(value) {
  // null / missing / not an array means "could not be prepared": the block is hidden.
  // An empty array is a successful zero-item result and shows an empty state.
  if (!Array.isArray(value)) return null;
  const seen = new Set();
  const sections = [];
  for (const section of value) {
    if (!isRecord(section)) continue;
    const id = text(section.id);
    const title = text(section.title);
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    const items = [];
    for (const item of Array.isArray(section.items) ? section.items : []) {
      const label = isRecord(item) ? text(item.text) : '';
      if (!label) continue;
      const offset = item.sourceOffset;
      items.push({ text: label, sourceOffset: Number.isInteger(offset) && offset >= 0 ? offset : null });
    }
    sections.push({ id, title, badge: text(section.badge), items });
  }
  return sections;
}

function transcriptLines(value) {
  const body = typeof value === 'string' ? value : '';
  const lines = [];
  let start = 0;
  for (const piece of body.split('\n')) {
    const end = start + piece.length;
    const shown = piece.replace(/\r$/u, '');
    if (shown.trim()) lines.push({ start, end, text: shown });
    start = end + 1;
  }
  return { length: body.length, lines };
}

function lineAtOffset(transcript, offset) {
  if (!transcript || !Number.isInteger(offset) || offset < 0 || offset >= transcript.length) return null;
  return transcript.lines.find((line) => offset >= line.start && offset < line.end) ?? null;
}

export function normalizeReadingLayout(value, { meetingId, versionId } = {}) {
  if (!isRecord(value)) return null;
  // A late answer for another meeting or version must never be shown here.
  if (text(value.meetingId) !== text(meetingId) || text(value.versionId) !== text(versionId) || !text(versionId)) return null;
  const transcript = isRecord(value.transcript) && typeof value.transcript.text === 'string' && value.transcript.text.trim()
    ? transcriptLines(value.transcript.text)
    : null;
  return { sections: normalizeReadingSections(value.extractedSections), transcript };
}

export function createReadingLayoutView({ doc, state, makeElement, button, readingLayout, enabled = true, busy = () => false, render }) {
  const fresh = (meetingId) => ({ tab: 'doc', hit: null, who: false, storage: false, meetingId });
  let view = fresh(null);

  // Tab, jump target and open panels belong to one meeting; another meeting starts clean.
  function begin(meetingId) {
    if (view.meetingId !== meetingId) view = fresh(meetingId);
    return view;
  }

  function renderExtracted(sections, openLine, transcript) {
    const block = makeElement(doc, 'div', { className: 'bb-minutes-extracted' });
    if (sections === null) return null;
    if (sections.length === 0) {
      block.append(makeElement(doc, 'p', { className: 'bb-minutes-extracted-empty', textContent: '抜き出した項目はありません。' }));
      return block;
    }
    for (const section of sections) {
      const part = makeElement(doc, 'section', { className: 'bb-minutes-extracted-section', attrs: { 'aria-label': section.title, 'data-extracted-section': section.id } });
      const head = makeElement(doc, 'h3', { className: 'bb-minutes-extracted-title' });
      head.append(makeElement(doc, 'span', { textContent: section.title }));
      head.append(makeElement(doc, 'span', { className: 'bb-minutes-extracted-count', textContent: `${section.items.length}件` }));
      if (section.badge) head.append(makeElement(doc, 'span', { className: 'bb-minutes-extracted-badge', textContent: section.badge }));
      part.append(head);
      if (section.items.length === 0) {
        part.append(makeElement(doc, 'p', { className: 'bb-minutes-extracted-empty', textContent: 'なし' }));
      } else {
        const list = makeElement(doc, 'ul', { className: 'bb-minutes-extracted-list' });
        for (const item of section.items) {
          const entry = makeElement(doc, 'li');
          entry.append(makeElement(doc, 'span', { className: 'bb-minutes-extracted-text', textContent: item.text }));
          const line = lineAtOffset(transcript, item.sourceOffset);
          if (line) {
            entry.append(button(doc, '発言を見る', () => openLine(line.start), {
              className: 'bb-minutes-button is-quiet',
              attrs: { 'aria-label': `「${item.text}」の元の発言を文字起こしで見る` },
            }));
          } else {
            entry.append(makeElement(doc, 'span', { className: 'bb-minutes-extracted-missing', textContent: READING_NOT_FOUND_MESSAGE }));
          }
          list.append(entry);
        }
        part.append(list);
      }
      block.append(part);
    }
    return block;
  }

  // Two tabs; switching never re-renders, so open panels and focus stay where they are.
  function renderBody(layout, mainNode, bodyRoot) {
    const wrap = makeElement(doc, 'div', { className: 'bb-minutes-reading' });
    const tabs = [
      { id: 'doc', label: '議事録' },
      { id: 'tr', label: '文字起こし' },
    ];
    const tablist = makeElement(doc, 'div', { className: 'bb-minutes-tabs', attrs: { role: 'tablist', 'aria-label': '議事録の表示' } });
    const tabButtons = new Map();
    const panels = new Map();
    const lineNodes = new Map();
    function selectTab(id, { focus = false } = {}) {
      view.tab = id;
      for (const tab of tabs) {
        const active = tab.id === id;
        const node = tabButtons.get(tab.id);
        node.setAttribute('aria-selected', active ? 'true' : 'false');
        node.setAttribute('tabindex', active ? '0' : '-1');
        node.className = `bb-minutes-tab${active ? ' is-active' : ''}`;
        panels.get(tab.id).hidden = !active;
      }
      if (focus) tabButtons.get(id).focus?.();
    }
    function openLine(start) {
      view.hit = start;
      selectTab('tr');
      for (const [key, node] of lineNodes) {
        const hit = key === start;
        node.className = `bb-minutes-transcript-line${hit ? ' is-hit' : ''}`;
        if (hit) node.setAttribute('aria-current', 'true');
        else node.removeAttribute('aria-current');
      }
      const target = lineNodes.get(start);
      target?.focus?.();
      target?.scrollIntoView?.({ block: 'center' });
    }
    for (const tab of tabs) {
      const node = button(doc, tab.label, () => selectTab(tab.id), {
        className: 'bb-minutes-tab',
        attrs: { role: 'tab', id: `bb-minutes-tab-${tab.id}`, 'aria-controls': `bb-minutes-panel-${tab.id}` },
      });
      tabButtons.set(tab.id, node);
      tablist.append(node);
    }
    tablist.addEventListener('keydown', (event) => {
      const index = tabs.findIndex((tab) => tab.id === view.tab);
      let next = null;
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabs.length - 1;
      if (next === null) return;
      event.preventDefault?.();
      selectTab(tabs[next].id, { focus: true });
    });
    wrap.append(tablist);

    const docPanel = makeElement(doc, 'div', { className: 'bb-minutes-tabpanel', attrs: { role: 'tabpanel', id: 'bb-minutes-panel-doc', 'aria-labelledby': 'bb-minutes-tab-doc' } });
    const extracted = layout ? renderExtracted(layout.sections, openLine, layout.transcript) : null;
    if (extracted) docPanel.append(extracted);
    docPanel.append(mainNode, bodyRoot);
    const trPanel = makeElement(doc, 'div', { className: 'bb-minutes-tabpanel', attrs: { role: 'tabpanel', id: 'bb-minutes-panel-tr', 'aria-labelledby': 'bb-minutes-tab-tr' } });
    if (layout?.transcript) {
      for (const line of layout.transcript.lines) {
        const node = makeElement(doc, 'p', {
          className: 'bb-minutes-transcript-line',
          textContent: line.text,
          attrs: { tabindex: '-1', 'data-offset-start': line.start, 'data-offset-end': line.end },
        });
        lineNodes.set(line.start, node);
        trPanel.append(node);
      }
    } else {
      trPanel.append(makeElement(doc, 'p', { className: 'bb-minutes-extracted-empty', textContent: '文字起こしはありません。' }));
    }
    panels.set('doc', docPanel);
    panels.set('tr', trPanel);
    wrap.append(docPanel, trPanel);
    if (!lineNodes.has(view.hit)) view.hit = null;
    if (view.tab === 'tr' && view.hit !== null) {
      selectTab('tr');
      lineNodes.get(view.hit).className = 'bb-minutes-transcript-line is-hit';
      lineNodes.get(view.hit).setAttribute('aria-current', 'true');
    } else {
      selectTab(view.tab === 'tr' ? 'tr' : 'doc');
    }
    return wrap;
  }

  // One "…" menu beside the title gathers the actions this viewer is already allowed to take.
  function renderMenu(items) {
    if (!items.length) return null;
    const byKey = new Map();
    const wrap = makeElement(doc, 'div', { className: 'bb-minutes-more' });
    const menu = makeElement(doc, 'div', { className: 'bb-minutes-more-menu', attrs: { role: 'menu', 'aria-label': 'そのほかの操作' } });
    menu.hidden = true;
    const more = button(doc, '…', () => (menu.hidden ? open() : close()), {
      className: 'bb-minutes-button is-quiet bb-minutes-more-button',
      attrs: { 'aria-label': 'そのほかの操作', 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
    });
    const nodes = [];
    const outside = (event) => { if (!wrap.contains(event.target)) close(); };
    function open() {
      menu.hidden = false;
      more.setAttribute('aria-expanded', 'true');
      nodes[0]?.focus?.();
      doc.addEventListener?.('pointerdown', outside);
    }
    function close({ restore = false } = {}) {
      doc.removeEventListener?.('pointerdown', outside);
      menu.hidden = true;
      more.setAttribute('aria-expanded', 'false');
      if (restore) more.focus?.();
    }
    for (const item of items) {
      let node;
      if (item.href) {
        node = makeElement(doc, 'a', {
          className: 'bb-minutes-more-item',
          textContent: item.label,
          attrs: { role: 'menuitem', href: item.href, target: '_blank', rel: 'noopener noreferrer', tabindex: '-1' },
        });
        node.addEventListener('click', () => close());
      } else {
        node = button(doc, item.label, () => { close(); item.run(); }, {
          className: 'bb-minutes-more-item',
          disabled: item.disabled,
          attrs: { role: 'menuitem', tabindex: '-1' },
        });
      }
      nodes.push(node);
      if (item.key) byKey.set(item.key, node);
      menu.append(node);
    }
    menu.addEventListener('keydown', (event) => {
      const index = nodes.findIndex((node) => node === event.target);
      if (event.key === 'Escape') {
        event.preventDefault?.();
        close({ restore: true });
      } else if (event.key === 'Tab') {
        close();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault?.();
        nodes[(index + 1) % nodes.length].focus?.();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault?.();
        nodes[(index + nodes.length - 1) % nodes.length].focus?.();
      } else if (event.key === 'Home') {
        event.preventDefault?.();
        nodes[0].focus?.();
      } else if (event.key === 'End') {
        event.preventDefault?.();
        nodes[nodes.length - 1].focus?.();
      }
    });
    more.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' && menu.hidden) {
        event.preventDefault?.();
        open();
      } else if (event.key === 'Escape' && !menu.hidden) {
        close({ restore: true });
      }
    });
    wrap.append(more, menu);
    return { root: wrap, byKey };
  }

  // ---- decoration of the finished detail --------------------------------------------------
  const kids = (node) => Array.from(node?.children ?? []);
  const hasClass = (node, name) => String(node?.className ?? '').split(/\s+/u).includes(name);
  const find = (node, test) => kids(node).find(test) ?? null;
  const on = () => enabled && readingLayout !== undefined && readingLayout !== null && readingLayout !== false;
  let hostLayout = null;
  let who = null;

  const matches = (value, meetingId, versionId) => isRecord(value)
    && Boolean(text(versionId)) && text(value.meetingId) === text(meetingId) && text(value.versionId) === text(versionId);

  // Only a layout whose meeting and version match what is on screen is used.
  function resolve(detail, documentRecord, version) {
    let raw = hostLayout ?? readingLayout;
    if (typeof raw === 'function') {
      try {
        raw = raw({ meeting: detail.meeting ?? null, document: documentRecord ?? null, version: version ?? null });
      } catch {
        raw = null;
      }
    }
    return normalizeReadingLayout(raw, { meetingId: detail.meeting?.meeting_id, versionId: version?.version_id });
  }

  function syncWho() {
    if (!who) return;
    const meeting = state.detail?.meeting;
    const value = state.participants?.meetingId === meeting?.meeting_id ? state.participants.value ?? null : null;
    let count = Array.isArray(meeting?.participant_ids) ? meeting.participant_ids.length : 0;
    let unconfirmed = 0;
    if (value?.status === 'recorded') {
      count = value.participants.length;
      unconfirmed = value.participants.filter((participant) => participant.state === 'unconfirmed').length;
    }
    who.button.textContent = count > 0 ? `参加 ${count} 名${unconfirmed > 0 ? `・${unconfirmed} 名は未確認` : ''}` : '参加者';
    who.slot.hidden = value?.status === 'none' || !view.who;
    who.button.setAttribute('aria-expanded', view.who ? 'true' : 'false');
  }

  function decorate(pane, detail, documentRecord = null, selectedVersion = null) {
    who = null;
    // Once another meeting or version is on screen, a host value for the previous one is gone for good.
    if (hostLayout && !matches(hostLayout, detail?.meeting?.meeting_id, state.versionId)) hostLayout = null;
    if (!on() || !isRecord(detail?.meeting) || !Array.isArray(detail.minutes) || detail.minutes.length !== 1) return;
    const record = detail.minutes[0];
    const section = find(pane, (node) => hasClass(node, 'bb-minutes-document'));
    const header = find(pane, (node) => hasClass(node, 'bb-minutes-detail-head'));
    const shown = detail.versions?.find((version) => version?.version_id === state.versionId) ?? null;
    const layout = section && header && shown ? resolve(detail, record, shown) : null;
    if (!layout) return;
    begin(detail.meeting.meeting_id);
    const editing = state.editingMinutesId === record.minutes_id;
    // The two buttons stay in the page (hidden) so the existing busy and permission rules still apply.
    const actions = find(section, (node) => hasClass(node, 'bb-minutes-version-actions'));
    const original = (label) => find(actions, (node) => node.tagName === 'BUTTON' && node.textContent === label);
    const proxy = (label) => {
      const target = original(label);
      if (!target) return null;
      target.hidden = true;
      return { label, disabled: busy(), run: () => { if (!busy() && !target.disabled) target.click(); } };
    };
    const meta = find(section, (node) => hasClass(node, 'bb-minutes-version-meta'));
    const historyButton = find(meta, (node) => node.tagName === 'BUTTON' && String(node.textContent).startsWith('版の履歴'));
    const source = isRecord(shown.source_ref) ? shown.source_ref : null;
    const sourceUrl = httpUrl(source?.locator);
    const slots = kids(section).filter((node) => node.getAttribute?.('data-minutes-version-extension') != null);
    let storage = null;
    if (slots.length && !editing) {
      storage = makeElement(doc, 'div', { className: 'bb-minutes-storage-slot', attrs: { 'data-minutes-storage-slot': 'true' } });
      storage.hidden = !view.storage;
      storage.append(...slots);
    }
    const content = find(section, (node) => hasClass(node, 'bb-minutes-version-content'));
    const parts = kids(content);
    const bodyRoot = parts.find((node) => node.getAttribute?.('data-minutes-external-body') != null);
    if (!editing && content && bodyRoot && parts.length === 2) {
      content.replaceChildren(renderBody(layout, parts[0], bodyRoot));
      // The transcript tab replaces the older "文字起こし" disclosure; two transcript views never show together.
      // detail-view.js appends that disclosure right after the content when the draft metadata carries a transcript.
      const draftTranscript = record.metadata?.__brainbase_mcp_meeting_minutes_draft_v1?.transcript;
      const next = kids(section)[kids(section).indexOf(content) + 1];
      if (layout.transcript && typeof draftTranscript === 'string' && draftTranscript.trim() && hasClass(next, 'bb-ws-disclosure')) {
        section.replaceChildren(...kids(section).filter((node) => node !== next));
      }
    }
    if (storage) {
      const rest = kids(section).filter((node) => !slots.includes(node));
      const at = rest.findIndex((node) => node.className === 'bb-minutes-identifiers');
      rest.splice(at < 0 ? rest.length : at, 0, storage);
      section.replaceChildren(...rest);
    }
    const items = [proxy('編集'), historyButton ? { label: '版の履歴', run: () => { if (hasClass(find(section, (node) => hasClass(node, 'bb-minutes-version-history')), 'is-collapsed')) historyButton.click(); historyButton.focus?.(); } } : null,
      sourceUrl ? { label: `元の記録を開く（${text(source?.provider, '元の記録')}）`, href: sourceUrl } : null,
      storage ? { label: '保存先の情報', run: () => { view.storage = !view.storage; storage.hidden = !view.storage; } } : null,
      proxy('取り下げる')].filter(Boolean);
    const menu = renderMenu(items);
    if (menu) header.append(menu.root);
    const slot = find(pane, (node) => hasClass(node, 'bb-minutes-participants'));
    if (slot) {
      const toggle = button(doc, '参加者', () => { view.who = !view.who; syncWho(); }, { className: 'bb-minutes-button is-quiet bb-minutes-who', attrs: { 'aria-expanded': 'false' } });
      const rest = kids(pane);
      rest.splice(rest.indexOf(slot), 0, toggle);
      pane.replaceChildren(...rest);
      who = { button: toggle, slot };
      syncWho();
    }
  }

  // The host hands over a layout it prepared (possibly late); only the detail on screen is redrawn.
  // A value that does not match the meeting and version on screen is discarded, not kept for later.
  function set(layout) {
    const shown = state.detail?.versions?.find((version) => version?.version_id === state.versionId) ?? null;
    if (!isRecord(layout)) hostLayout = null;
    else if (matches(layout, state.detail?.meeting?.meeting_id, shown?.version_id)) hostLayout = layout;
    else return;
    if (!on() || !state.detail || busy() || state.editingMinutesId || state.withdrawingMinutesId) return;
    const owner = shown
      ? state.detail.minutes?.find((entry) => entry?.minutes_id === shown.minutes_id) ?? null
      : state.detail.minutes?.[0] ?? null;
    render(state.detail, owner, shown);
  }

  return { decorate, syncWho, set };
}
