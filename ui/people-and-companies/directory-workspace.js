import { graphHostEmptyNotice, makeElement, textOrNull, validityLabel } from '../graph-view-shared.js';
import {
  workspaceButton,
  workspaceFilterPopover,
  workspaceFilterOption,
  workspaceFilterChip,
  workspaceSearchControl,
  workspaceTabStrip,
  workspaceHostNotice,
  workspaceNotice,
} from '../workspace-kit.js';
import { COMPANY_KIND_LABELS, orgNoteText, ownKey, personOrgNote, personStanding, projectText } from './model.js';

/** Keep the directory's query, tab and filter across renders and host detach/attach. */
export function createDirectoryWorkspace({
  doc, state, can, writable, sourceNotice, emptyNotice, onSearchControl,
  isDisposed, render, openEntity, openCreateEntity,
  listNotice, listStaleNotice, ownCompanyReason, readOnlyText,
  nameOf, personMark, companyMark, companyChips, kindBadges, groupTitle, endedNote, actionButton, projectLabel = null,
}) {
  let view = 'people';
  let query = '';
  let condition = '';
  let directoryControls = [];
  const search = makeElement(doc, 'input', { attrs: { type: 'search', 'aria-label': '名前や会社名で探す', placeholder: '名前や会社名で探す' } });
  let searchComposing = false;
  const updateSearch = event => {
    if (searchComposing || event?.isComposing || isDisposed()) return;
    const next = search.value.trim().toLocaleLowerCase();
    if (next === query) return;
    query = next; render();
  };
  search.addEventListener('compositionstart', () => { searchComposing = true; });
  search.addEventListener('compositionend', () => { searchComposing = false; updateSearch(); });
  search.addEventListener('input', updateSearch);
  const cleanupControls = () => { for (const control of directoryControls) control.destroy(); directoryControls = []; };

  function directoryRow(item, payload) {
    const person = view === 'people';
    const row = makeElement(doc, 'button', { className: 'bb-pc-directory-row', attrs: { type: 'button', 'data-key': item.id, 'aria-expanded': String(state.detail?.id === item.id) } });
    const who = makeElement(doc, 'span', { className: 'bb-pc-directory-who' });
    const copy = makeElement(doc, 'span', { className: 'bb-pc-directory-copy' });
    copy.append(makeElement(doc, 'strong', { text: item.isOwner ? `${item.name}（あなた）` : item.id === payload.ownCompany.id ? `${item.name}（自社）` : item.name }));
    const title = person ? textOrNull(item.title) : null;
    if (title) copy.append(makeElement(doc, 'span', { className: 'bb-pc-directory-title', text: title }));
    const note = person ? personOrgNote(item, payload.ownCompany.id) : null;
    if (note) copy.append(makeElement(doc, 'span', { className: 'bb-pc-directory-note', text: orgNoteText(note) }));
    who.append(person ? personMark(item) : companyMark(item.id, item.name), copy);
    const personProjectText = (count, responsible = 0) => projectLabel
      ? (count > 0 ? `${projectLabel} ${count}件${responsible ? `（うち責任者として${responsible}件）` : ''}` : `${projectLabel}はありません`)
      : projectText(count, responsible);
    row.append(who);
    if (person) {
      row.append(item.companyIds.length ? companyChips(item.companyIds) : makeElement(doc, 'span', { className: 'bb-pc-directory-note', text: '所属が未確認' }),
        makeElement(doc, 'span', { className: 'bb-pc-directory-cell', text: personProjectText(item.projectCount, item.accountableProjectCount) }),
        makeElement(doc, 'span', { className: 'bb-pc-directory-term', text: validityLabel(item, payload.asOf) }));
    } else {
      row.append(kindBadges(item) || makeElement(doc, 'span', { className: 'bb-pc-directory-note', text: '種類の記録なし' }),
        makeElement(doc, 'span', { className: 'bb-pc-directory-cell', text: item.memberIds.length ? `${item.memberIds.length}人` : '所属する人はいません' }),
        makeElement(doc, 'span', { className: 'bb-pc-directory-cell', text: `${projectText(item.projectIds.length)}${item.relatedProjects.length ? `（関わる ${item.relatedProjects.length}件）` : ''} / ${validityLabel(item, payload.asOf)}` }));
    }
    row.addEventListener('click', () => void openEntity(item.id));
    return row;
  }

  function directoryWorkspace() {
    cleanupControls();
    const children = [];
    if (!onSearchControl) children.push(workspaceSearchControl(doc, { input: search }));
    onSearchControl?.(search);
    const notice = listNotice();
    const hostNotice = sourceNotice ? workspaceHostNotice(doc, sourceNotice) : null;
    if (notice) return [...children, hostNotice, notice].filter(Boolean);
    const stale = listStaleNotice();
    if (stale) children.push(stale);
    const payload = state.list.payload;
    const people = payload.people.filter(item => item.active);
    const companies = payload.companies.filter(item => item.active);
    const toolbar = makeElement(doc, 'div', { className: 'bb-pc-directory-toolbar' });
    const tabs = makeElement(doc, 'div', { attrs: { role: 'tablist', 'aria-label': '人と会社' } });
    for (const [value, label, count] of [['people', '人', people.length], ['companies', '会社', companies.length]]) {
      const tab = workspaceButton(doc, { attrs: { type: 'button', role: 'tab', 'aria-selected': String(view === value) }, onClick: () => {
        view = value; condition = ''; query = ''; search.value = '';
        search.setAttribute('placeholder', view === 'people' ? '名前や会社名で探す' : '会社名で探す');
        search.setAttribute('aria-label', view === 'people' ? '名前や会社名で探す' : '会社名で探す');
        render();
      } });
      tab.append(makeElement(doc, 'span', { text: label }), makeElement(doc, 'span', { className: 'bb-ws-tab-count', text: String(count) }));
      tabs.append(tab);
    }
    toolbar.append(tabs);
    directoryControls.push(workspaceTabStrip(tabs, { appearance: 'segmented', memoryKey: 'people-directory' }));
    if (condition) toolbar.append(workspaceFilterChip(doc, { label: condition, attrs: { 'aria-label': `${condition}の絞り込みを解除` }, onRemove: () => { condition = ''; render(); } }));
    const ownId = payload.ownCompany.id;
    const standing = item => { const value = personStanding(item, ownId); return value.startsWith('所属未確認') ? '所属が未確認' : value; };
    const all = view === 'people' ? people : companies;
    const values = view === 'people' ? ['社内', '社外', '所属が未確認'] : [...new Set(companies.flatMap(item => item.kinds.length ? item.kinds.map(kind => ownKey(COMPANY_KIND_LABELS, kind.kind) ?? kind.kind) : ['種類の記録なし']))];
    const matches = (item, value) => !value || (view === 'people' ? standing(item) === value : item.kinds.length ? item.kinds.some(kind => (ownKey(COMPANY_KIND_LABELS, kind.kind) ?? kind.kind) === value) : value === '種類の記録なし');
    const panel = makeElement(doc, 'div', { attrs: { role: 'group', 'aria-label': '人と会社の絞り込み' } });
    for (const value of ['', ...values]) {
      const radio = workspaceFilterOption(doc, { label: value || 'すべて', count: all.filter(item => matches(item, value)).length, checked: condition === value, onClick: () => { condition = value; render(); } });
      panel.append(radio);
    }
    const filter = workspaceFilterPopover(doc, { panel, appearance: 'icon' });
    filter.control.setAttribute('aria-label', condition ? '人と会社の絞り込み（適用中）' : '人と会社の絞り込み');
    if (condition) filter.control.className += ' is-filtered';
    toolbar.append(filter.root);
    directoryControls.push(filter);
    const add = actionButton(view === 'people' ? '人を追加' : '会社を追加', view === 'people' ? can.createPerson : can.createCompany, () => openCreateEntity(view === 'people' ? 'person' : 'org'), { variant: 'primary', reasonId: 'bb-pc-add-reason', adds: true });
    if (add) { add.className += ' bb-pc-directory-create'; toolbar.append(add); }
    children.push(toolbar);
    if (!writable && add) children.push(makeElement(doc, 'p', { className: 'bb-pc-action-reason', text: readOnlyText(), attrs: { id: 'bb-pc-add-reason' } }));
    if (payload.absenceConfirmed) children.push(graphHostEmptyNotice(doc, emptyNotice) ?? workspaceNotice(doc, { label: '未登録', text: 'Graphに人と会社の記録はまだありません。' }));
    if (view === 'people' && !ownId) children.push(workspaceNotice(doc, { label: '自社が未設定', tone: 'warning', text: `${ownCompanyReason(payload)}推測で社内・社外を分けず、全員を所属未確認に置いています。` }));
    const searched = item => !query || [item.name, item.title, item.orgNote, ...(item.aliases ?? []), ...(item.companyIds ?? []).map(nameOf)].some(value => String(value ?? '').toLocaleLowerCase().includes(query));
    const shown = all.filter(item => matches(item, condition) && searched(item));
    const listOf = records => { const list = makeElement(doc, 'div', { className: `bb-pc-directory-list is-${view}` }); list.append(...records.map(item => directoryRow(item, payload))); return list; };
    if (!shown.length && !payload.absenceConfirmed) children.push(makeElement(doc, 'p', { className: 'bb-pc-empty', text: view === 'people' ? '条件に合う人はいません。' : '条件に合う会社はありません。' }));
    else if (view === 'companies' || condition || query) children.push(listOf(shown));
    else for (const label of ['社内', '社外', '所属が未確認']) {
      const records = shown.filter(item => standing(item) === label);
      if (label === '所属が未確認' && records.length === 0) continue;
      children.push(groupTitle('h2', label, `${records.length}人`));
      children.push(records.length ? listOf(records) : makeElement(doc, 'p', { className: 'bb-pc-directory-none', text: label === '所属が未確認' ? '所属が分からない人はいません。' : `${label}の人は登録されていません。` }));
    }
    children.push(endedNote(payload));
    if (hostNotice) {
      const source = makeElement(doc, 'details', { className: 'bb-pc-directory-source' });
      source.append(makeElement(doc, 'summary', { text: '接続範囲' }), hostNotice);
      children.push(source);
    }
    return children;
  }

  return {
    directoryWorkspace,
    captureSearchFocus() {
      // Only the standalone search is reparented when the layout renders.
      if (onSearchControl || doc.activeElement !== search) return null;
      const selection = [search.selectionStart, search.selectionEnd];
      return () => {
        search.focus?.({ preventScroll: true });
        if (Number.isInteger(selection[0]) && Number.isInteger(selection[1])) search.setSelectionRange?.(...selection);
      };
    },
    detach() {
      cleanupControls();
      searchComposing = false;
    },
  };
}
