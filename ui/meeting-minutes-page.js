/* Opt-in meeting page presentation. The existing screen owns HTTP and mutations. */
import {
  makeWorkspaceElement as element, workspaceButton as button, workspaceTopbar,
  workspaceActionIcon, workspaceTabStrip, workspaceConditionChips,
  workspaceControlRow, workspaceCombobox, workspaceFilterPopover,
  workspaceCardRow, workspaceRowMotion, workspaceSettingsSection,
} from './workspace-kit.js?capability=search-band-v1';

const MINE_PROJECTS = '__minutes_mine_projects__';
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const VIEWS = [['recommend', 'おすすめ'], ['joined', '自分が出た会議'], ['waiting', '確認待ち'], ['all', 'すべて']];
const VALID_VIEWS = new Set(VIEWS.map(([value]) => value));
const normalizeView = value => (typeof value === 'string' && VALID_VIEWS.has(value) ? value : null);
const SORTS = [
  { value: 'pending-first', label: '確認待ちを先に' },
  { value: 'scheduled-desc', label: '会議が新しい順' },
  { value: 'scheduled-asc', label: '会議が古い順' },
  { value: 'updated-desc', label: '議事録の更新が新しい順' },
];
const n = (doc, tag, cls, text, attrs) => element(doc, tag, { className: cls, text, attrs });
// The loaded-list note shared by the list and the table page. With a server search the
// continuation holds more matches and only the other filters are limited to loaded rows.
export function listCountNote(nextCursor, searching) {
  if (!nextCursor) return '';
  return searching
    ? '（一致した会議の続きあり・タブや期間などの絞り込みは読込済みの会議が対象）'
    : '（続きあり・絞り込みは読込済みの会議が対象）';
}

// The list API may report the total number of meetings as total_count. Only a non-negative
// safe integer counts; anything else (missing, null, negative, fractional, a string) is unknown.
export function normalizeTotalCount(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
// The total after a page arrives. A continuation without total_count keeps the first page's
// value; an explicit null drops it. A full load always replaces it.
export function mergeTotalCount(previous, payload, append) {
  if (append && payload?.total_count === undefined) return previous ?? null;
  return normalizeTotalCount(payload?.total_count);
}
// The total to show, or null when it is unknown. Once every page is loaded the loaded count is
// the total. A total below the loaded count contradicts the rows, so it is treated as unknown.
export function knownListTotal(nextCursor, totalCount, loadedCount) {
  if (!nextCursor) return loadedCount;
  return totalCount !== null && totalCount !== undefined && totalCount >= loadedCount ? totalCount : null;
}
// The count line under the table (layout 'table', .mp-count) and above the list (layout 'list',
// .bb-minutes-sort-note). Without a known total it keeps the earlier wording unchanged.
export function formatListCount({ layout = 'list', loadedCount, visibleCount, narrowed = false, nextCursor = null, totalCount = null, searching = false }) {
  const total = nextCursor ? knownListTotal(nextCursor, normalizeTotalCount(totalCount), loadedCount) : null;
  if (total === null) {
    const head = layout === 'table' ? `${visibleCount}件` : narrowed ? `${loadedCount}件中${visibleCount}件` : `${loadedCount}件`;
    return `${head}${listCountNote(nextCursor, searching)}`;
  }
  const all = `${searching ? '一致した' : ''}全${total}件`;
  const scope = searching ? 'タブや期間などの絞り込みは読込済みの会議が対象' : '絞り込みは読込済みの会議が対象';
  const partial = `全${total}件のうち${loadedCount}件を読込済み・${scope}`;
  if (layout === 'table') {
    return narrowed ? `${visibleCount}件（${searching ? '一致した' : ''}${partial}）` : `${all}（${loadedCount}件を表示中）`;
  }
  return narrowed
    ? `${loadedCount}件中${visibleCount}件（${searching ? '一致した' : ''}${partial}）`
    : `${all}（${loadedCount}件を表示中・${scope}）`;
}

// What a reader hears for a loaded count of 0 while older pages remain. The number is hidden and
// its place is kept, because a visible 0 would read as "none at all".
export const PARTIAL_ZERO_READING = '読み込んだ分には 0 件、続きあり';
// A count of loaded meetings. Exact once it is complete; otherwise a lower bound: N+ for a
// positive count and an empty place for 0. Shared by the tab badges and the period counts.
export function loadedCountText(count, complete) {
  if (complete) return { text: `${count}`, label: `${count}件` };
  return count > 0 ? { text: `${count}+`, label: `${count}件以上` } : { text: '', label: PARTIAL_ZERO_READING };
}

export function minutesDay(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}
export function isWithdrawnMeetingEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.withdrawn === true || entry.all_minutes_withdrawn === true) return true;
  const docs = Array.isArray(entry.minutes) ? entry.minutes : null;
  return Boolean(docs && docs.length > 0 && docs.every(d => d && typeof d === 'object' && d.withdrawal != null && typeof d.withdrawal === 'object' && !Array.isArray(d.withdrawal)));
}
export function minutesListState(entry) {
  const docs = Array.isArray(entry?.minutes) ? entry.minutes.filter(d => !d.withdrawal) : [];
  if (!docs.length) return null;
  const summaries = Array.isArray(entry?.current_version_states) ? entry.current_version_states : null;
  const states = docs.map(d => {
    if (summaries) {
      const item = summaries.find(v => v.minutes_id === d.minutes_id && v.version_id === d.current_version_id);
      return ['pending', 'confirmed'].includes(item?.status) ? item.status : 'unknown';
    }
    const versions = [...(entry.versions ?? []), ...(d.versions ?? [])];
    const v = versions.find(v => v.version_id === d.current_version_id);
    if (!v) return 'unknown';
    if (v.confirmation && typeof v.confirmation.actor_id === 'string' && typeof v.confirmation.confirmed_at === 'string') return 'confirmed';
    return v.confirmation === undefined || v.confirmation === null ? 'pending' : 'unknown';
  });
  if (states.includes('pending')) return { code: 'pending', label: '確認待ち' };
  if (states.every(s => s === 'confirmed')) return { code: 'confirmed', label: '確認済み' };
  return null;
}
export function minutesDateCell(doc, meeting, now) {
  const day = minutesDay(meeting.scheduled_at);
  if (!day) return n(doc, 'span', 'mp-nodate', '日時なし');
  const date = new Date(`${day}T12:00:00+09:00`);
  const root = n(doc, 'span', `mp-date${day === minutesDay(now) ? ' is-today' : ''}`);
  root.append(n(doc, 'b', '', day.slice(5).replace('-', '/')), n(doc, 'i', '', WD[date.getUTCDay()]));
  if (day === minutesDay(now)) root.title = '今日';
  return root;
}
export function minutesConfirmation(doc, value) {
  return n(doc, 'span', value ? `mp-confirm is-${value.code}` : 'mp-unknown', value?.label ?? '未確認');
}

export function createMinutesPage({ doc, state, screen, toolbar, listPane, keyword, clock,
  hostFilters, principalIds, participantDisplay = value => ({ label: value }), projectContext, sortMeetings, matchesFilters, serverSearchActive = () => false, listState,
  versionNumber, onRender, onCreate, canCreate, appendCreateUnavailable, onOpen, recommendGrouping,
  initialView, onViewChange, hideConfirmationState = false }) {
  // Opt-in: without any confirmation mark, tab, filter, chip or pending-first order.
  // Every entry point below falls back to the newest-first order, never to a hidden state.
  const hide = hideConfirmationState === true;
  const views = hide ? VIEWS.filter(([value]) => value !== 'waiting') : VIEWS;
  const sorts = hide ? SORTS.filter(({ value }) => value !== 'pending-first') : SORTS;
  const startSort = value => (value === 'recommend' && !hide ? 'pending-first' : 'scheduled-desc');
  if (hide) screen?.classList?.add('is-confirmation-hidden');
  const requestedView = normalizeView(initialView);
  const explicitInitialView = hide && requestedView === 'waiting' ? 'all' : requestedView;
  let view = explicitInitialView ?? 'recommend', mine = view === 'recommend', noDate = false, period = '';
  let sort = startSort(view);
  let canAutoFallback = explicitInitialView === null;
  // A remapped stored view stays the last one the host heard, so the first choice of the new view is reported.
  let lastNotifiedView = requestedView ?? view;
  let loaded = false;
  if (view === 'waiting') state.filters = { ...state.filters, status: 'pending' };
  let month = minutesDay(clock()).slice(0, 7), rangeStart = '';
  const boxes = [], projectBoxes = new Map();
  // The hidden reading of an empty place stays in the badge, so the tab still says it.
  const writeCount = (node, { text, label }) => {
    node.replaceChildren(); node.textContent = text; node.setAttribute('aria-label', label);
    node.removeAttribute?.('aria-hidden'); node.classList.toggle('is-partial-zero', !text);
    if (!text) node.append(n(doc, 'span', 'bb-ws-visually-hidden', label));
  };
  const clearCount = node => {
    node.replaceChildren(); node.textContent = ''; node.setAttribute('aria-hidden', 'true');
    node.removeAttribute?.('aria-label'); node.classList.toggle('is-partial-zero', false);
  };
  const tabs = n(doc, 'div', '', '', { role: 'tablist', 'aria-label': '議事録の見方' });
  const tabButtons = views.map(([value, label]) => {
    const b = button(doc, { text: label, attrs: { role: 'tab', 'aria-selected': String(value === view) }, onClick: () => chooseView(value) });
    b.append(n(doc, 'b', 'bb-ws-tab-count is-loading', '', { 'aria-hidden': 'true' })); tabs.append(b); return b;
  });
  const strip = workspaceTabStrip(tabs, { appearance: 'header' });
  const add = button(doc, { text: '会議を作成', variant: 'primary', onClick: onCreate });
  add.prepend(workspaceActionIcon(doc, 'plus'));
  const tools = button(doc, { attrs: { 'aria-label': '表示と絞り込み', title: '表示と絞り込み' } });
  tools.classList.add('bb-ws-filter-icon-trigger');
  tools.append(workspaceActionIcon(doc, 'sliders'));
  const panel = n(doc, 'div', 'mp-panel-content');
  const pop = workspaceFilterPopover(doc, { trigger: tools, content: panel, appearance: 'panel' });
  const topbar = workspaceTopbar(doc, { title: '議事録', wrap:true, tabs, query: keyword, tools: [add, pop.root] });
  toolbar.replaceWith(topbar);
  const meaning = n(doc, 'div', 'mp-meaning');
  const chips = n(doc, 'div', 'mp-chips'), summary = n(doc, 'div', 'mp-summary');
  meaning.append(chips, summary); listPane.before(meaning);
  const rows = n(doc, 'div', 'mp-rows');
  const motion = workspaceRowMotion(rows);
  const allProjects = entries => [...new Set(entries.filter(e => joined(e)).flatMap(e => codes(e.meeting)))];
  const codes = m => Array.isArray(m?.project_codes) ? m.project_codes : [];
  const identities = () => (typeof principalIds === 'function' ? principalIds() : []).filter(Boolean);
  const joined = e => (e.meeting.participant_ids ?? []).some(id => identities().includes(id));
  const isMine = (e, entries) => codes(e.meeting).some(code => allProjects(entries).includes(code));
  const hosts = () => hostFilters().filter(f => f.id);
  const projectFilter = () => hosts().find(f => f.id === 'project' && f.multiple);
  const selectionKey = values => JSON.stringify([...(values ?? [])].sort());
  let lastProjectSelection, pendingProjectChange;
  function syncProjectSelection() {
    const filter = projectFilter();
    if (!filter) return;
    const key = selectionKey(filter.values);
    if (lastProjectSelection === undefined) mine = view === 'recommend' && !(filter.values ?? []).length;
    else if (key !== lastProjectSelection) {
      const accepted = pendingProjectChange?.key === key ? pendingProjectChange : null;
      mine = accepted?.mine ?? false;
      pendingProjectChange = null;
      accepted?.after?.();
    }
    lastProjectSelection = key;
  }
  function changeProjects(filter, values, nextMine, after) {
    if (selectionKey(values) === selectionKey(filter.values)) {
      pendingProjectChange = null;
      mine = nextMine; after?.(); onRender(); return;
    }
    // The host may defer the change behind its unsaved-edit guard. Keep the
    // current preset and checks until the host actually accepts its values.
    pendingProjectChange = { key: selectionKey(values), mine: nextMine, after };
    filter.onChange?.(values);
    onRender();
  }
  function matchesPreset(entry, id, entries) {
    return id === 'joined' ? joined(entry) : id === 'waiting' ? !hide && listState(entry)?.code === 'pending' : id === 'recommend' ? isMine(entry, entries) : true;
  }
  function notifyViewChange(nextView, reason, previousView) {
    if (nextView === lastNotifiedView) return;
    lastNotifiedView = nextView;
    if (typeof onViewChange === 'function') onViewChange(nextView, { reason, previousView });
  }
  function chooseView(value) {
    canAutoFallback = false;
    const filter = projectFilter();
    if (value === 'recommend' && filter?.values?.length) {
      changeProjects(filter, [], true, () => applyView(value, 'user')); return;
    }
    pendingProjectChange = null;
    applyView(value, 'user'); onRender();
  }
  function applyView(value, reason = 'user') {
    const previousView = view;
    view = value; mine = value === 'recommend'; noDate = false; period = '';
    state.filters = { query: state.filters.query, from: '', to: '', participant: '', status: value === 'waiting' && !hide ? 'pending' : '' };
    sort = startSort(value);
    notifyViewChange(value, reason, previousView);
  }
  const reset = () => chooseView(view);
  const box = (label, options, value, onChange, extra = {}) => {
    const ctl = workspaceCombobox(doc, { label, options, value, onChange, appearance: 'compact', showCount: false, showHints: false, searchable: false, align: 'end', ...extra });
    boxes.push(ctl); return ctl;
  };
  const sortBox = box('並び順', sorts, sort, value => { sort = value; onRender(); }, { className: 'is-boxed' });
  const whoBox = box('参加した人', [{value:'',label:'すべて'}], '', value => { state.filters.participant = value; onRender(); });
  const statusBox = hide ? null : box('確認の状態', [{value:'',label:'すべて'}, {value:'pending',label:'確認待ち'}, {value:'confirmed',label:'確認済み'}], '', value => { state.filters.status = value; onRender(); });
  const sortRow = workspaceControlRow(doc, { label: '並び順', control: sortBox.root });
  const hostSlot = n(doc, 'div', 'mp-project-controls');
  const whoRow = workspaceControlRow(doc, { label: '参加した人', control: whoBox.root, tight: true });
  const stateRow = hide ? null : workspaceControlRow(doc, { label: '確認の状態', control: statusBox.root, tight: true });
  const dateTrigger = button(doc, { text: 'すべて', attrs: { 'aria-label': '期間', 'aria-haspopup': 'dialog' } });
  dateTrigger.classList.add('mp-period-trigger');
  const calendar = n(doc, 'div', 'mp-period');
  const datePop = workspaceFilterPopover(doc, { trigger: dateTrigger, content: calendar });
  datePop.panel.classList.add('mp-calendar-popover');
  const periodRow = workspaceControlRow(doc, { label: '期間', control: datePop.root, tight: true });
  const foot = n(doc, 'div', 'mp-panel-foot'); foot.append(button(doc, { text: 'おすすめに戻す', onClick: () => chooseView('recommend') }));
  panel.append(sortRow, n(doc, 'div', 'mp-panel-group', '絞り込み'), hostSlot, whoRow, periodRow, ...(stateRow ? [stateRow] : []), foot);
  function setPeriod(value) {
    period = value; noDate = value === 'none'; state.filters.from = ''; state.filters.to = '';
    const today = minutesDay(clock()), [y,m,d] = today.split('-').map(Number);
    const day = date => minutesDay(date);
    if (value === 'week') {
      const start = new Date(`${today}T12:00:00+09:00`); const offset=(start.getUTCDay()+6)%7; start.setUTCDate(start.getUTCDate()-offset);
      state.filters.from=day(start); start.setUTCDate(start.getUTCDate()+6); state.filters.to=day(start);
    } else if (value === 'month' || value === 'last') {
      const target = value === 'last' ? m-2 : m-1;
      state.filters.from = day(new Date(Date.UTC(y,target,1,3)));
      state.filters.to = day(new Date(Date.UTC(y,target+1,0,3)));
    }
    rangeStart=''; datePop.setOpen(false); onRender();
  }
  function renderCalendar() {
    calendar.replaceChildren();
    for (const [value,label] of [['','すべて'],['week','今週'],['month','今月'],['last','先月'],['none','日時なし']]) {
      calendar.append(button(doc, { text: label, attrs: { 'aria-pressed': String(period===value) }, onClick: () => setPeriod(value) }));
    }
    const [y,m] = month.split('-').map(Number);
    const head=n(doc,'div','mp-calendar-head',`${y}年${m}月`);
    for(const [delta,label,mark] of [[-1,'前の月','‹'],[1,'次の月','›']]) head.append(button(doc,{text:mark,attrs:{'aria-label':label},onClick:()=>{month=minutesDay(new Date(Date.UTC(y,m-1+delta,1,3))).slice(0,7);renderCalendar();}}));
    const grid=n(doc,'div','mp-calendar-grid','',{'aria-label':'期間のカレンダー'});
    WD.forEach(w=>grid.append(n(doc,'span','',w)));
    const first=new Date(Date.UTC(y,m-1,1)).getUTCDay(), days=new Date(Date.UTC(y,m,0)).getUTCDate();
    for(let i=0;i<first;i++)grid.append(n(doc,'span',''));
    for(let d=1;d<=days;d++){
      const value=`${month}-${String(d).padStart(2,'0')}`;
      const b=button(doc,{text:String(d),attrs:{'aria-label':`${y}年${m}月${d}日`,'aria-pressed':String(value===rangeStart||value===state.filters.from||value===state.filters.to)},onClick:()=>{
        if(!rangeStart){rangeStart=value;renderCalendar();return;}
        const [from,to]=[rangeStart,value].sort();state.filters.from=from;state.filters.to=to;noDate=false;period='custom';rangeStart='';datePop.setOpen(false);onRender();
      }});
      if(value===minutesDay(clock()))b.classList.add('is-today');
      if(value>state.filters.from&&value<state.filters.to)b.classList.add('is-in');
      grid.append(b);
    }
    calendar.append(head,grid,n(doc,'p','mp-calendar-hint',rangeStart?`${rangeStart} から。終わりの日を押してください`:'始まりの日を押してください'));
  }
  function project(meeting) {
    const root=n(doc,'span','mp-project');
    const context=projectContext?.(meeting);
    const label=context?.label||'所属未確認';
    if(context?.icon)root.append(context.icon);
    root.append(n(doc,'span','',label,{title:label}));
    return {root,stripe:context?.stripe||'var(--bb-color-border)'};
  }
  function row(entry, { preview=false }={}) {
    const m=entry.meeting, p=project(m), day=minutesDay(m.scheduled_at);
    const time=day?new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(m.scheduled_at)):'';
    const titleText=m.title||'無題の会議';
    const title=n(doc,'strong','mp-title',titleText,{title:titleText});
    const names = (m.participant_ids ?? []).map(participantDisplay);
    const people = n(doc, 'span', 'mp-people', '', { 'aria-label': names.map(({ label }) => label).join('、') || '参加者の記録なし' });
    for (const { label, hint } of names.slice(0, 3)) {
      const title = hint ? `${label}（${hint}）` : label;
      people.append(n(doc, 'span', 'mp-avatar', hint ? '?' : [...label].slice(0, 1).join(''), { title }));
    }
    people.append(n(doc,'small','',(m.participant_ids??[]).length?`${m.participant_ids.length}人`:'参加者の記録なし'));
    const count=entry.minutes?.length??0, version=versionNumber(entry);
    const note=[version>=2?`第${version}版`:'',count>=2?`議事録 ${count}件`:''].filter(Boolean).join('　');
    const cells=[minutesDateCell(doc,m,clock()),n(doc,'span','mp-time',time),title,...(hide?[]:[minutesConfirmation(doc,listState(entry))]),p.root,people,n(doc,'span','mp-note',note)];
    const root=workspaceCardRow(doc,{cells,stripe:p.stripe,selected:state.meetingId===m.meeting_id,key:m.meeting_id,label:m.title,preview,onSelect:preview?undefined:()=>onOpen(m.meeting_id)});
    root.classList.add('mp-row');root.setAttribute('aria-expanded',String(state.meetingId===m.meeting_id));return root;
  }
  // Opt-in: the recommend tab gathers rows under one heading per project. Groups keep the
  // first-seen order of the sorted list; meetings without a project or label go last as 未分類.
  function projectGroups(list) {
    const groups=new Map(), other=[];
    for(const entry of list){
      const code=codes(entry.meeting)[0], label=code?projectContext?.(entry.meeting)?.label:'';
      if(!code||!label){other.push(entry);continue;}
      if(!groups.has(code))groups.set(code,{label,entries:[]});
      groups.get(code).entries.push(entry);
    }
    const result=[...groups.values()];
    if(other.length)result.push({label:'未分類',entries:other});
    return result;
  }
  function group({label,entries:list}) {
    const section=workspaceSettingsSection(doc,{title:label,count:list.length,countAppearance:'badge',label:`${label} ${list.length}件`,content:list.map(e=>row(e))});
    section.classList.add('mp-group');return section;
  }
  function render(entries) {
    const activeEntries = entries.filter(e => !isWithdrawnMeetingEntry(e));
    syncProjectSelection();
    if (canAutoFallback && view === 'recommend' && activeEntries.length > 0) {
      canAutoFallback = false;
      if (!activeEntries.some(e => matchesPreset(e, 'recommend', activeEntries))) {
        applyView('all', 'auto-fallback');
      }
    }
    if (!state.loading && !state.listError) loaded = true;
    else if (activeEntries.length > 0) loaded = true;
    const hasStates=activeEntries.some(listState);
    // A tab counts only the loaded pages. While older meetings remain unread, the count is a
    // lower bound, so it says so instead of reading as the total.
    const more=Boolean(state.nextCursor);
    // A total reported by the server covers every meeting, so only the すべて tab can show it.
    // The other tabs cannot know how unread pages split among them and stay lower bounds.
    const knownTotal=knownListTotal(state.nextCursor,normalizeTotalCount(state.totalCount),activeEntries.length);
    for(let i=0;i<views.length;i++){
      const [value]=views[i],b=tabButtons[i],badge=b.querySelector('b');
      b.setAttribute('aria-selected',String(view===value));
      badge.classList.toggle('is-loading',!loaded);
      if(!loaded){
        clearCount(badge);
        b.disabled=false;
        continue;
      }
      const count=activeEntries.filter(e=>matchesPreset(e,value,activeEntries)).length;
      const exact=!more?count:value==='all'&&knownTotal!==null?knownTotal:null;
      writeCount(badge,exact!==null?loadedCountText(exact,true):loadedCountText(count,false));
      // With older pages unread, pending meetings may still be on a later page: keep 確認待ち with its empty count place
      // selectable so the owner can stay on it and load more instead of seeing a dead tab.
      b.disabled=!hide&&value==='waiting'&&!hasStates&&!more;
    }
    strip.update();add.hidden=!canCreate();
    sortBox.update({ value: sort });
    const ownIds = identities();
    const participantOptions = [...new Set(activeEntries.flatMap(entry => entry.meeting.participant_ids ?? []))].sort()
      .map(value => ({ value, ...(ownIds.includes(value) ? { label: '自分' } : participantDisplay(value)) }));
    whoBox.update({ value: state.filters.participant, options: [{ value: '', label: 'すべて' }, ...participantOptions] });
    if(stateRow){stateRow.hidden=!hasStates;statusBox.update({value:state.filters.status});}else state.filters.status='';
    for(const filter of hosts()){
      let item=projectBoxes.get(filter.id);
      if(!item){
        const ctl=box(filter.label,filter.options,filter.value,(value, option)=>{
          const current=hosts().find(f=>f.id===filter.id);
          if(current?.id==='project'&&current.multiple){
            const own=option?.value===MINE_PROJECTS;
            changeProjects(current,own?[]:value.filter(v=>v!==MINE_PROJECTS),own);
          }else{current?.onChange?.(value);onRender();}
        },{multiple:filter.multiple,values:filter.values,renderIcon:option=>option.value===MINE_PROJECTS?null:filter.renderIcon?.(option)});
        const root=workspaceControlRow(doc,{label:filter.label,control:ctl.root,tight:true});item={ctl,root};projectBoxes.set(filter.id,item);hostSlot.append(root);
      }
      const ownProjects=allProjects(activeEntries);
      const isProject=filter.id==='project'&&filter.multiple;
      const options=isProject?[filter.options?.find(o=>!o.value)??{value:'',label:'すべて'},
        {value:MINE_PROJECTS,label:`自分の${ownProjects.length}つ`},...(filter.options??[]).filter(o=>o.value)]:filter.options;
      item.ctl.update({value:filter.value,values:isProject&&mine?ownProjects:filter.values,selectionLabel:isProject&&mine?`自分の${ownProjects.length}つ`:'',options,disabled:filter.disabled});
    }
    const chipItems=[];
    if(mine)chipItems.push({label:'自分が関わっているプロジェクト',onRemove:()=>{mine=false;onRender();}});
    if(view==='joined'&&!state.filters.participant)chipItems.push({label:'自分が出た会議',onRemove:()=>chooseView('all')});
    for(const f of hosts())for(const value of f.multiple?f.values??[]:f.value?[f.value]:[])chipItems.push({label:f.options?.find(o=>o.value===value)?.label??value,onRemove:()=>{if(f.id==='project'&&f.multiple)changeProjects(f,(f.values??[]).filter(v=>v!==value),false);else{f.onChange?.(f.multiple?(f.values??[]).filter(v=>v!==value):'');onRender();}}});
    if(state.filters.participant)chipItems.push({label:`${state.filters.participant}が出た会議`,onRemove:()=>{state.filters.participant='';onRender();}});
    if(!hide&&state.filters.status)chipItems.push({label:state.filters.status==='pending'?'確認待ち':'確認済み',onRemove:()=>{state.filters.status='';onRender();}});
    const periodText=period==='custom'?`${state.filters.from.replaceAll('-','/')}〜${state.filters.to.replaceAll('-','/')}`:({'week':'今週','month':'今月','last':'先月','none':'日時なし'}[period]||'すべて');
    dateTrigger.textContent=periodText;dateTrigger.classList.toggle('is-active',!!period);renderCalendar();
    if(period)chipItems.push({label:periodText,onRemove:()=>setPeriod('')});
    if(sort!=='scheduled-desc')chipItems.push({label:sorts.find(o=>o.value===sort)?.label??'',onRemove:()=>{sort='scheduled-desc';onRender();}});
    const changed=mine!==(view==='recommend')||period||state.filters.from||state.filters.to||state.filters.participant||state.filters.status!==(view==='waiting'?'pending':'')||sort!==startSort(view);
    chips.replaceChildren(workspaceConditionChips(doc,{items:chipItems,reset:changed?reset:undefined,resetLabel:`「${views.find(v=>v[0]===view)[1]}」の初めに戻す`}));
    summary.replaceChildren();const undated=activeEntries.filter(e=>!minutesDay(e.meeting.scheduled_at)).length;
    if(undated&&!noDate)summary.append(button(doc,{text:`日時なし ${undated}${more?'+':''}`,attrs:{'aria-label':'日時が分からない会議だけを見る'},onClick:()=>{
      canAutoFallback = false;
      const previousView = view;
      view='all';mine=false;state.filters={query:state.filters.query,from:'',to:'',participant:'',status:''};
      if (previousView !== 'all') notifyViewChange('all', 'user', previousView);
      setPeriod('none');
    }}));
    const today=minutesDay(clock()),start=new Date(`${today}T12:00:00+09:00`);start.setUTCDate(start.getUTCDate()-(start.getUTCDay()+6)%7);
    const week=minutesDay(start), previousDate=new Date(start);previousDate.setUTCDate(previousDate.getUTCDate()-7);const previous=minutesDay(previousDate);
    const dates=activeEntries.map(e=>minutesDay(e.meeting.scheduled_at)).filter(Boolean);
    const count=from=>dates.filter(day=>day>=from&&day<=today).length;
    const searching=serverSearchActive();
    // Pages arrive newest scheduled_at first. While pages remain, a period is complete only once a
    // loaded meeting has a scheduled_at older than its start. A loaded meeting without scheduled_at
    // is no proof: the list is re-sorted by fallback dates, so it can sit among dated meetings.
    // A server search may answer in another order, so then no period is known to be complete.
    const settled=from=>!more||(!searching&&dates.some(day=>day<from));
    const periodCounts=n(doc,'span','mp-period-counts');
    for(const [label,value,complete] of [['今週',count(week),settled(week)],['先週',dates.filter(day=>day>=previous&&day<week).length,settled(previous)],['それより前',dates.filter(day=>day<previous).length,!more]]){
      const item=n(doc,'span','mp-period-count',`${label} `),number=n(doc,'b','mp-period-number');
      if(loaded)writeCount(number,loadedCountText(value,complete));else clearCount(number);
      item.append(number);periodCounts.append(item);
    }
    summary.append(periodCounts);
    const visible=activeEntries.filter(e=>(!(state.filters.from||state.filters.to)||!!minutesDay(e.meeting.scheduled_at))&&matchesFilters(e,{...state.filters,status:''})&&(hide||!state.filters.status||listState(e)?.code===state.filters.status)&&hosts().every(f=>typeof f.matches!=='function'||f.matches(e,f.multiple?f.values??[]:f.value))&&(!mine||isMine(e,activeEntries))&&(view!=='joined'||state.filters.participant||joined(e))&&(!noDate||!minutesDay(e.meeting.scheduled_at)));
    let ordered=sortMeetings(visible,sort==='pending-first'?'scheduled-desc':sort);
    if(!hide&&sort==='pending-first')ordered=ordered.sort((a,b)=>Number(listState(b)?.code==='pending')-Number(listState(a)?.code==='pending'));
    const groups=view==='recommend'&&recommendGrouping==='project'?projectGroups(ordered):null;
    if(groups)ordered=groups.flatMap(g=>g.entries);
    rows.replaceChildren(...(groups?groups.map(group):ordered.map(e=>row(e))));
    const head=n(doc,'div','mp-table-head');for(const label of ['日付','時刻','会議',...(hide?[]:['確認']),'プロジェクト','参加した人','版'])head.append(n(doc,'span','',label));
    listPane.append(head,rows);motion.play();
    if(!canCreate())appendCreateUnavailable(listPane);
    const hostNarrowed=hosts().some(f=>f.placement!=='scope'&&(f.multiple?(f.values??[]).length>0:Boolean(f.value)));
    const filterNarrowed=Object.entries(state.filters).some(([key,value])=>Boolean(value)&&!(key==='query'&&searching));
    const narrowed=ordered.length!==activeEntries.length||view!=='all'||mine||noDate||hostNarrowed||filterNarrowed;
    const countText=formatListCount({layout:'table',loadedCount:activeEntries.length,visibleCount:ordered.length,narrowed,nextCursor:state.nextCursor,totalCount:state.totalCount,searching});
    const countNote=n(doc,'p','mp-count',countText);listPane.append(countNote);
    if(!ordered.length&&!state.listError)listPane.append(n(doc,'p','bb-minutes-empty',state.loading?'会議一覧を読み込んでいます。':'条件に合う会議はありません。'));
    return ordered;
  }
  return { render, row, project, highlightCreated(id) {
    const item = [...rows.querySelectorAll('[data-key]')].find(row=>row.getAttribute('data-key')===id);
    if (!item) return;
    item.scrollIntoView?.({block:'nearest'});
    if (!doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches && item.animate) {
      const style = doc.defaultView.getComputedStyle(item);
      item.animate([{background:style.getPropertyValue('--bb-color-accent-soft')},{background:style.getPropertyValue('--bb-color-paper')}],{duration:1600,easing:'ease-out'});
    }
  }, capture:()=>motion.capture(), destroy(){strip.destroy();pop.destroy();datePop.destroy();boxes.forEach(b=>b.destroy());motion.destroy();} };
}
