import { makeWorkspaceElement as el, workspaceSearchControl, workspaceFilterPopover, workspaceFilterChip, workspaceButton, workspaceDialog } from './workspace-kit.js';

const SCOPES = [['all', 'すべて'], ['project', 'プロジェクトの記録'], ['organization', '組織共通']];
const STATUSES = [['active', '有効な記録'], ['inactive', '現在は非適用'], ['all', 'すべて']];

/** Presentation only: callers keep the query, project and API state. */
export function knowledgeDirectoryToolbar(doc, { filters, queryInput, onCompositionEnd, projects = [], projectCode = '', onChange, onProject, onRegister, actions = [] }) {
  const root = el(doc, 'div', { className: 'knowledge-directory-toolbar' });
  const query = queryInput || el(doc, 'input', { attrs: { type: 'search', 'aria-label': 'タイトルや要旨から探す', placeholder: 'タイトルや要旨から探す', maxlength: '200' } });
  query.value = filters.q || '';
  const search = workspaceSearchControl(doc, { input: query });
  let composing = false;
  const submitQuery = () => {
    if (query.value === filters.q) return false;
    onChange({ ...filters, q: query.value }); return true;
  };
  const startComposition = () => { composing = true; };
  const finishComposition = () => { composing = false; if (!submitQuery()) onCompositionEnd?.(); };
  const input = event => { if (!composing && !event.isComposing) submitQuery(); };
  const keydown = event => { if (event.key === 'Enter' && !composing && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); submitQuery(); } };
  query.addEventListener('compositionstart', startComposition);
  query.addEventListener('compositionend', finishComposition);
  query.addEventListener('input', input);
  query.addEventListener('keydown', keydown);
  root.append(search);
  const chips = el(doc, 'div', { className: 'knowledge-directory-chips' });
  const chip = (label, clear) => chips.append(workspaceFilterChip(doc, { label, onRemove: clear }));
  const panel = el(doc, 'div', { attrs: { 'aria-label': '知識の絞り込み' } });
  const field = (label, name, choices, selected, onChangeField) => {
    const wrap = el(doc, 'label', { className: 'knowledge-directory-field', text: label });
    const select = el(doc, 'select', { className: 'knowledge-control', attrs: { name, 'aria-label': label } });
    for (const [value, text] of choices) select.append(el(doc, 'option', { text, attrs: { value } }));
    select.value = selected;
    select.addEventListener('change', () => onChangeField(select.value));
    wrap.append(select); panel.append(wrap);
  };
  field('プロジェクト', 'knowledge_project', [['', 'すべてのプロジェクト'], ...projects.map(p => [p.code, p.name])], projectCode, code => onProject(code || null, filters));
  field('範囲', 'scope', SCOPES, filters.scope, scope => onChange({ ...filters, scope }));
  field('有効状態', 'status', STATUSES, filters.status, status => onChange({ ...filters, status }));
  if (projectCode) chip(projects.find(p => p.code === projectCode)?.name || projectCode, () => onProject(null, filters));
  if (filters.scope !== 'all') chip(SCOPES.find(([v]) => v === filters.scope)?.[1] || filters.scope, () => onChange({ ...filters, scope: 'all' }));
  if (filters.status !== 'active') chip(STATUSES.find(([v]) => v === filters.status)?.[1] || filters.status, () => onChange({ ...filters, status: 'active' }));
  root.append(chips);
  const popover = workspaceFilterPopover(doc, { panel, appearance: 'icon' });
  popover.control.setAttribute('aria-label', '絞り込む');
  if (projectCode || filters.scope !== 'all' || filters.status !== 'active') popover.control.classList.add('is-filtered');
  root.append(popover.root);
  const add = workspaceButton(doc, { text: '＋ 知識を登録', variant: 'primary', onClick: onRegister });
  root.append(add);
  for (const action of actions) root.append(action);
  return { root, query, get isComposing() { return composing; }, destroy() {
    popover.destroy();
    query.removeEventListener('compositionstart', startComposition);
    query.removeEventListener('compositionend', finishComposition);
    query.removeEventListener('input', input);
    query.removeEventListener('keydown', keydown);
  } };
}

/** A project is chosen explicitly here; no implicit save destination is invented. */
export function knowledgeRegistrationChooser(doc, { projects, opener, onSelect }) {
  const body = el(doc, 'div', { className: 'knowledge-registration-choice' });
  const label = el(doc, 'label', { className: 'knowledge-directory-field', text: 'プロジェクト' });
  const select = el(doc, 'select', { className: 'knowledge-control', attrs: { 'aria-label': '登録するプロジェクト' } });
  select.append(el(doc, 'option', { text: '選択してください', attrs: { value: '' } }));
  for (const p of projects) select.append(el(doc, 'option', { text: p.name, attrs: { value: p.code } }));
  label.append(select); body.append(label);
  if (!projects.length) body.append(el(doc, 'p', { text: '登録先に選べるプロジェクトを確認できません。', attrs: { role: 'status' } }));
  let dialog;
  const next = workspaceButton(doc, { text: '登録内容へ', variant: 'primary', disabled: true, onClick: () => {
    const code = select.value;
    if (!projects.some(p => p.code === code)) return;
    dialog.dispose(); onSelect(code);
  } });
  select.addEventListener('change', () => { next.disabled = !projects.some(p => p.code === select.value); });
  body.append(next);
  dialog = workspaceDialog(doc, { title: '知識を登録', presentation: 'drawer', content: body, opener });
  return dialog;
}

export function optionalText(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

export function fieldValue(source, ...keys) {
  for (const key of keys) {
    if (source && Object.hasOwn(source, key) && source[key] !== null && source[key] !== undefined) return source[key];
  }
  return undefined;
}

/**
 * Where a record belongs, for lists that span several projects. Organization
 * wide records say so instead of naming the project row that stores them.
 */
export function knowledgeItemProjectLabel(item, projectLabel) {
  if (optionalText(item?.scope).trim().toLowerCase() === 'organization') return '組織共通';
  const code = optionalText(item?.project_code).trim();
  if (!code) return 'プロジェクト未確認';
  const label = typeof projectLabel === 'function' ? optionalText(projectLabel(code)).trim() : '';
  return label || code;
}

export function projectOptions(projects) {
  const list = typeof projects === 'function' ? projects() : projects;
  if (!Array.isArray(list)) return [];
  const options = [];
  for (const project of list) {
    const code = optionalText(fieldValue(project, 'code', 'project_code', 'projectCode') ?? (typeof project === 'string' ? project : '')).trim();
    if (!code || options.some((option) => option.code === code)) continue;
    const name = optionalText(fieldValue(project, 'name', 'display_name', 'displayName', 'label')).trim();
    options.push({ code, name: name || code });
  }
  return options;
}

/**
 * Renders the optional project filter shared by the organization-wide list
 * and the single project workspace. The empty value means every project the
 * viewer may read; it never stands for an implicitly chosen project.
 */
export function renderKnowledgeProjectFilter(root, model = {}, callbacks = {}) {
  const doc = document;
  root.replaceChildren();
  const label = el(doc, 'label', { className: 'knowledge-project-filter', text: 'プロジェクト' });
  const select = el(doc, 'select', { className: 'knowledge-control', attrs: { name: 'knowledge_project', 'aria-label': 'プロジェクトで絞り込む' } });
  const selected = optionalText(model.selected).trim();
  const options = projectOptions(model.projects);
  select.append(el(doc, 'option', { text: 'すべてのプロジェクト', attrs: { value: '', ...(selected ? {} : { selected: 'selected' }) } }));
  for (const option of options) {
    select.append(el(doc, 'option', { text: option.name === option.code ? option.code : `${option.name}（${option.code}）`, attrs: { value: option.code, ...(option.code === selected ? { selected: 'selected' } : {}) } }));
  }
  if (selected && !options.some((option) => option.code === selected)) {
    select.append(el(doc, 'option', { text: selected, attrs: { value: selected, selected: 'selected' } }));
  }
  select.value = selected;
  select.addEventListener('change', () => callbacks.onChange?.(optionalText(select.value).trim() || null));
  label.append(select);
  root.append(label);
  return label;
}

/*
 * Draft sources. A stored `source_pointer` is an object, a text, a list of
 * them, or null. The form edits only the address and the kind; every other
 * field, and any value that cannot be read, goes back as it was stored.
 */
const SOURCE_ADDRESS_KEYS = ['uri', 'url', 'pointer', 'ref', 'reference', 'path'];
// What an object became when it was written into a text field and saved.
const LOST_SOURCE = /^\[object Object\](?:,\[object Object\])*$/u;
const isObject = (value) => Boolean(value) && typeof value === 'object';
const isSourceRecord = (value) => isObject(value) && !Array.isArray(value);
// The same text a single-line input holds.
const fieldText = (value) => optionalText(value).replace(/[\r\n]+/gu, '').trim();

/** Takes a source out of the `uri` it was wrongly stored in; fields that disagree leave it as stored. */
function unwrapSource(stored) {
  let value = stored;
  while (isSourceRecord(value) && isObject(value.uri)) {
    const { uri: inner, ...beside } = value;
    if (Array.isArray(inner)) return inner.length && !Object.keys(beside).length ? inner : stored;
    if (Object.keys(beside).some((key) => Object.hasOwn(inner, key) && JSON.stringify(inner[key]) !== JSON.stringify(beside[key]))) return stored;
    value = { ...beside, ...inner };
  }
  return value === stored || sourceAddressKey(value) ? value : stored;
}

function sourceAddressKey(record) {
  const key = SOURCE_ADDRESS_KEYS.find((name) => record[name] !== null && record[name] !== undefined && record[name] !== '');
  return key && typeof record[key] === 'string' && !LOST_SOURCE.test(record[key].trim()) ? key : null;
}

function sourceRow(stored) {
  const value = unwrapSource(stored);
  if (!isSourceRecord(value)) {
    const readable = typeof value === 'string' && !LOST_SOURCE.test(value.trim());
    return { value, pointer: readable ? fieldText(value) : '', kind: '', unreadable: !readable && value !== null && value !== undefined };
  }
  const key = sourceAddressKey(value);
  const kindReadable = !isObject(value.kind);
  const empty = Object.entries(value).every(([name, entry]) => name === 'kind' || entry === null || entry === '');
  return { value, key, pointer: key ? fieldText(value[key]) : '', kind: kindReadable ? fieldText(value.kind) : '', unreadable: !kindReadable || (!key && !empty) };
}

/**
 * Reads the sources of a draft: `rows` as stored (always at least one) and
 * `inputs`, what the form shows. Unsaved input stays in `source_edits` beside
 * the stored value it belongs to, so a redraw loses nothing of that value and
 * a newly read or saved draft starts without it.
 */
export function readDraftSources(draft) {
  const stored = unwrapSource(draft?.source_pointer);
  if (stored === null || stored === undefined || stored === '') {
    // Nothing is stored yet: the form values are the source.
    const pointer = fieldText(draft?.source?.pointer);
    const kind = fieldText(draft?.source?.kind ?? draft?.source_kind);
    const rows = [{ value: pointer ? { uri: pointer, ...(kind ? { kind } : {}) } : null, key: 'uri', pointer, kind, unreadable: false }];
    return { stored: false, list: false, rows, inputs: rows };
  }
  const list = Array.isArray(stored) && stored.length > 0;
  const rows = list ? stored.map(sourceRow) : [sourceRow(stored)];
  const edits = draft.source_edits;
  return { stored: true, list, rows, inputs: edits && edits.stored === draft.source_pointer ? edits.values : rows };
}

function editedSource(row, input) {
  const pointer = fieldText(input.pointer);
  const kind = fieldText(input.kind);
  if (pointer === row.pointer && kind === row.kind) return row.value;
  if (!pointer && row.pointer) return null;
  const record = isSourceRecord(row.value);
  if (!pointer && !record) return row.value;
  const next = record ? { ...row.value } : {};
  if (pointer !== row.pointer || !record) next[row.key || 'uri'] = pointer;
  if (kind !== row.kind) {
    if (kind) next.kind = kind;
    else delete next.kind;
  }
  return next;
}

/** The `source_pointer` to send; an untouched source goes back in its right form. */
export function draftSourcePointer(sources) {
  const values = sources.rows.map((row, index) => editedSource(row, sources.inputs[index]));
  if (sources.list) {
    const kept = values.filter((value, index) => value !== null || sources.rows[index].value === null);
    return kept.length ? kept : null;
  }
  const [value] = values;
  // The receiver stores objects only, so a text source is sent as its address.
  if (typeof value === 'string' && !sources.rows[0].unreadable) return value.trim() ? { uri: value } : null;
  return value ?? null;
}

const shownPointer = (row, input = row) => input.pointer || (row.unreadable ? '読み取れない出典' : '');

/**
 * What the review panel shows for the stored sources: the first one, and the others as references.
 * The stored sources are what the user entered, so they replace any `source.origin`.
 */
export function storedSourceSummary(draft, kindLabel) {
  const sources = readDraftSources(draft);
  if (!sources.stored) return {};
  const [first, ...others] = sources.inputs.map((input, index) => ({ kind: input.kind, pointer: shownPointer(sources.rows[index], input) }));
  return { ...first, origin: null, refs: others.map((row) => [row.pointer, row.kind && kindLabel(row.kind)].filter(Boolean).join(' / ')) };
}

/**
 * The organization API keeps where the body lives in `source` (for example a graph entity) and the
 * source the user entered in `source.origin = { pointer, kind }`. The origin counts only when it has
 * a pointer; a missing kind stays `null` rather than borrowing the kind of `source`.
 */
export function sourceOrigin(source, pointerOf) {
  const origin = fieldValue(source, 'origin');
  if (!origin || typeof origin !== 'object' || Array.isArray(origin)) return null;
  const pointer = pointerOf(origin);
  if (!optionalText(pointer).trim()) return null;
  return { pointer, kind: optionalText(fieldValue(origin, 'kind', 'label', 'type', 'name')).trim() || null };
}

// Storage may return the same fields in another order.
const sameSource = (left, right) => stableText(left) === stableText(right);
const stableText = (source) => JSON.stringify(source, (_key, value) => (isSourceRecord(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
  : value));

/**
 * Sets the sources of a newly read version (`latest`) beside `kept`, the
 * `source_pointer` the next save sends. `warning` says what that save would do
 * to the latest sources, and is null when both are the same.
 */
export function compareDraftSources(latest, kept, kindLabel) {
  const known = [latest?.source_pointer, latest?.source].some((value) => value !== undefined);
  const current = draftSourcePointer(readDraftSources(latest));
  const texts = (pointer) => {
    const { stored, rows } = readDraftSources({ source_pointer: pointer });
    return stored ? rows.map((row) => [row.kind && kindLabel(row.kind), shownPointer(row)].filter(Boolean).join(' / ')).filter(Boolean) : [];
  };
  const lines = (label, entries) => (entries.length ? entries : ['なし']).map((entry, index) => `${label}${entries.length > 1 ? `（${index + 1}件目）` : ''}: ${entry}`);
  const latestTexts = texts(current);
  const keptTexts = texts(kept);
  const difference = !known ? '最新版の出典を確認できません。'
    : sameSource(current, kept ?? null) ? null
      : sameSource(latestTexts, keptTexts) ? '最新版の出典は、参照先と種別以外が違います。' : '最新版と出典が違います。';
  return {
    latest: known ? lines('確認した最新版の出典', latestTexts) : ['確認した最新版の出典: 確認できません'],
    kept: lines('保持中の出典', keptTexts),
    warning: difference && `${difference}保存すると、${keptTexts.length ? '保持中の出典に置き換わります' : '最新版の出典は消えます'}。`,
  };
}
