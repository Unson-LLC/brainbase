/*
 * Workspace kit: the organization edition's screen pattern as shared parts.
 *
 * Every Brainbase screen is built the same way — breadcrumb and page head,
 * a notice about the source, actions, summary metrics, a ledger of rows the
 * owner selects, and a right rail with the selected item's detail. The look
 * comes from workspace-kit.css (organization design values through the
 * `--bb-*` tokens). Builders take the host's document and return elements;
 * they keep no state. Column widths come from CSS, never inline styles,
 * because the hosts' CSP forbids them: the kit lays out two to six equal
 * columns, and a caller's CSS class on the ledger can set its own template.
 */

export const WORKSPACE_KIT_CONTRACT_VERSION = 'brainbase.workspace-kit.v1';

export function makeWorkspaceElement(doc, tag, { className, text, attrs = {} } = {}) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = String(text);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    element.setAttribute(name, value === true ? '' : String(value));
  }
  return element;
}

const el = makeWorkspaceElement;

// Joins the kit's own class with a caller's `className`. The caller's value is
// trimmed and split on whitespace, so ' ', '  ' or ' a ' never add an empty
// token or trailing space (a ledger with className ' ' stays class="bb-ws-ledger").
function withCallerClass(base, extra) {
  const names = String(extra ?? '').trim().split(/\s+/u).filter(Boolean);
  return names.length ? `${base} ${names.join(' ')}` : base;
}

function toggleWorkspaceClass(node, name, active) {
  if (!node) return;
  const names = new Set(String(node.className || '').split(/\s+/u).filter(Boolean));
  if (active) names.add(name); else names.delete(name);
  node.className = [...names].join(' ');
}

function appendContent(parent, doc, content) {
  if (content === undefined || content === null || content === false) return;
  if (Array.isArray(content)) {
    for (const item of content) appendContent(parent, doc, item);
    return;
  }
  if (typeof content === 'object' && typeof content.tagName === 'string') {
    parent.append(content);
    return;
  }
  if (typeof content === 'object' && 'text' in content) {
    parent.append(el(doc, 'span', { className: content.className, text: content.text }));
    return;
  }
  parent.append(el(doc, 'span', { text: String(content) }));
}

/** Breadcrumb, h1, lead, source label and actions, as on the organization screens. */
export function workspacePageHeader(doc, { crumbs = [], title, lead, help, preserveLead = false, source, actions = [] } = {}) {
  const wrap = el(doc, 'div', { className: 'bb-ws-page' });
  if (crumbs.length > 0) {
    const breadcrumb = el(doc, 'nav', { className: 'bb-ws-breadcrumb', attrs: { 'aria-label': 'パンくず' } });
    crumbs.forEach((crumb, index) => {
      if (index > 0) breadcrumb.append(el(doc, 'span', { className: 'bb-ws-breadcrumb-separator', text: '/', attrs: { 'aria-hidden': 'true' } }));
      breadcrumb.append(el(doc, 'span', { text: crumb }));
    });
    wrap.append(breadcrumb);
  }
  const head = el(doc, 'header', { className: 'bb-ws-page-head' });
  const copy = el(doc, 'div', { className: 'bb-ws-page-copy' });
  copy.append(el(doc, 'h1', { text: title }));
  const description = typeof lead === 'string' ? lead.trim() : '';
  const sentences = description.match(/[^。！？!?]+[。！？!?]?/gu) ?? [];
  const longLead = !preserveLead && (description.length > 60 || sentences.length > 1);
  const summary = longLead ? (sentences[0]?.length <= 60 ? sentences[0] : '') : description;
  if (summary) copy.append(el(doc, 'p', { className: 'bb-ws-lead', text: summary }));
  head.append(copy);
  const side = el(doc, 'div', { className: 'bb-ws-page-side' });
  if (help || longLead) {
    const guide = workspaceHelp(doc, { label: title, text: [longLead ? description : '', help].filter(Boolean).join('\n\n') });
    guide.className += ' is-page-guide';
    guide.children[0].textContent = '？';
    side.append(guide);
  }
  if (source) side.append(el(doc, 'span', { className: 'bb-ws-source', text: source }));
  if (actions.length > 0) side.append(workspaceActions(doc, actions));
  if (help || longLead || source || actions.length > 0) head.append(side);
  wrap.append(head);
  return wrap;
}

/** Shared search presentation. The caller keeps the input, value and handlers. */
export function workspaceSearchControl(doc, { input } = {}) {
  if (!input || typeof input.tagName !== 'string') throw new TypeError('search_input_required');
  const search = el(doc, 'label', { className: 'bb-ws-search-control' });
  search.append(workspaceActionIcon(doc, 'search'), input);
  return search;
}

/** A shared title bar, with an optional search input owned by the caller. */
export function workspaceTopbar(doc, { title = '', query } = {}) {
  const header = el(doc, 'header', { className: 'bb-ws-topbar' });
  header.append(el(doc, 'h1', { text: title }));
  let search;
  let currentQuery;
  header.setQuery = input => {
    if (input === currentQuery) return;
    search?.remove(); search = null; currentQuery = input;
    if (input) { search = workspaceSearchControl(doc, { input }); header.append(search); }
    toggleWorkspaceClass(header, 'has-query', Boolean(input));
  };
  header.setQuery(query);
  return header;
}

/**
 * Backdrop click closes a modal. Browsers with `closedby` do it natively and fire `cancel`,
 * which the caller already handles; the pointer check is the fallback where it is missing (Safari).
 */
function workspaceLightDismiss(doc, dialog, close) {
  dialog.setAttribute('closedby', 'any');
  const NativeDialog = doc.defaultView?.HTMLDialogElement;
  if (NativeDialog && 'closedBy' in NativeDialog.prototype) return;
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
  });
}

/** A reusable right inspector whose content can refresh without replacing the modal. */
export function workspaceDetailDrawer(doc, { title = '詳細', opener, onClose } = {}) {
  const dialog = workspaceApplyDrawer(el(doc, 'dialog', { className: 'bb-ws-dialog bb-ws-detail-drawer' }));
  const titleId = `bb-ws-inspector-${nextWorkspaceSequence()}`;
  dialog.setAttribute('aria-labelledby', titleId);
  const head = el(doc, 'header', { className: 'bb-ws-detail-closebar' });
  const label = el(doc, 'h2', { className: 'bb-ws-visually-hidden', text: title, attrs: { id: titleId } });
  const body = el(doc, 'div', { className: 'bb-ws-detail-content' });
  let disposed = false;
  let cancelClosing;
  let fallbackOpener;
  const finish = (restoreFocus) => {
    cancelClosing?.(); cancelClosing = null;
    if (dialog.open) dialog.close();
    const target = (typeof opener === 'function' ? opener() : opener) ?? fallbackOpener;
    if (restoreFocus && target?.isConnected) target.focus({ preventScroll: true });
  };
  const close = ({ restoreFocus = true, immediate = false } = {}) => {
    if (!dialog.open) return;
    // Clear the caller's open state before an asynchronous content update arrives.
    if (cancelClosing && !immediate) return;
    if (!cancelClosing) onClose?.();
    if (immediate) finish(restoreFocus);
    else cancelClosing = workspaceCloseDrawer(dialog, () => finish(restoreFocus));
  };
  const button = workspaceButton(doc, { text: '閉じる', onClick: () => close() });
  head.append(label, button); dialog.append(head, body); doc.body.append(dialog);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  workspaceLightDismiss(doc, dialog, () => close());
  return {
    dialog,
    setContent(...content) { if (!disposed) body.replaceChildren(...content); },
    setTitle(title) { if (!disposed) label.textContent = String(title); },
    open(target) {
      if (disposed) return;
      cancelClosing?.(); cancelClosing = null;
      if (dialog.open) return;
      fallbackOpener = target ?? doc.activeElement;
      dialog.showModal(); button.focus();
    },
    close,
    dispose() { if (disposed) return; close({ restoreFocus: false, immediate: true }); disposed = true; dialog.remove(); },
  };
}

/** A notice with a short label, like 接続範囲 on the organization screens. */
export function workspaceNotice(doc, { label, text, tone = 'info', role } = {}) {
  const notice = el(doc, 'div', { className: `bb-ws-notice is-${tone}`, attrs: { role: role ?? (tone === 'danger' ? 'alert' : tone === 'warning' ? 'status' : undefined) } });
  const severity = tone === 'warning' ? '注意' : tone === 'danger' ? 'エラー' : '';
  if (label || severity) notice.append(el(doc, 'strong', { text: [severity, label].filter(Boolean).join('：') }));
  appendContent(notice, doc, text);
  return notice;
}

/**
 * The notice a host passes to a part in place of (or in addition to) the
 * part's own: `{ label, text, tone? }`, where `text` is a string or an element.  Null
 * when the host passed none.
 */
export function workspaceHostNotice(doc, notice) {
  if (!notice || typeof notice !== 'object' || Array.isArray(notice)) return null;
  const label = typeof notice.label === 'string' && notice.label.trim() ? notice.label.trim() : undefined;
  return workspaceNotice(doc, { label, text: notice.text, tone: ['warning', 'danger'].includes(notice.tone) ? notice.tone : 'info' });
}

/** A host's extra page-head buttons, `[{ text, variant, onClick, disabled }]`, as `workspaceActions` items. */
export function workspaceHostActions(actions) {
  if (!Array.isArray(actions)) return [];
  return actions
    .filter((action) => action && typeof action === 'object' && typeof action.text === 'string' && action.text.trim())
    .map(({ text, variant, onClick, disabled }) => ({ text, variant, onClick, disabled: disabled === true }));
}

export function workspaceButton(doc, { text, variant = 'default', onClick, disabled = false, attrs = {} } = {}) {
  const button = el(doc, 'button', {
    className: `bb-ws-button${variant === 'primary' ? ' is-primary' : variant === 'danger' ? ' is-danger' : variant === 'quiet' ? ' is-quiet' : ''}`,
    text,
    attrs: { type: 'button', disabled, ...attrs },
  });
  if (typeof onClick === 'function') button.addEventListener('click', onClick);
  return button;
}

export function workspaceActions(doc, buttons = []) {
  const actions = el(doc, 'div', { className: 'bb-ws-actions' });
  for (const button of buttons) {
    if (button) actions.append(typeof button.tagName === 'string' ? button : workspaceButton(doc, button));
  }
  return actions;
}

/** Summary metrics in one ruled row. `value` null means 未確認, never zero. */
export function workspaceMetrics(doc, items = [], { ariaLabel = '集計' } = {}) {
  const summary = el(doc, 'section', { className: `bb-ws-summary is-${Math.min(Math.max(items.length, 1), 6)}`, attrs: { 'aria-label': ariaLabel } });
  for (const item of items) {
    const card = el(doc, 'div', { className: 'bb-ws-metric' });
    card.append(
      el(doc, 'small', { text: item.label }),
      el(doc, 'strong', { text: item.value === null || item.value === undefined ? '未確認' : item.value }),
    );
    if (item.note) card.append(el(doc, 'span', { text: item.note }));
    summary.append(card);
  }
  return summary;
}

// A readable name for a row: its first cell's text (a button with role=row has no name of its own).
function ledgerRowLabel(cells = []) {
  const first = cells[0];
  if (first === null || first === undefined) return undefined;
  if (typeof first === 'object' && 'primary' in first) return String(first.primary);
  if (typeof first === 'object' && 'text' in first) return String(first.text);
  if (typeof first === 'object' && typeof first.tagName === 'string') return first.textContent || undefined;
  return String(first);
}

// Column counts the kit lays out by itself (`data-cols`). One column keeps the
// single-track row; more than six is left to the caller's CSS.
const LEDGER_KIT_MIN_COLUMNS = 2;
const LEDGER_KIT_MAX_COLUMNS = 6;

function ledgerColumnCount(columns) {
  const count = Array.isArray(columns) ? columns.length : 0;
  return count >= LEDGER_KIT_MIN_COLUMNS && count <= LEDGER_KIT_MAX_COLUMNS ? count : undefined;
}

/**
 * A ledger: a header row and selectable rows. With two to six columns the
 * ledger carries `data-cols` and the kit gives it equal columns; a caller's
 * `className` rule for the row template still wins, because the kit's rule
 * stays at the specificity of `.bb-ws-ledger-row`. Without `className` the kit
 * also owns the narrow layout: at 760px or less the ledger scrolls sideways
 * instead of squeezing the columns. A cell is text, an element,
 * `{ text, className }`, or `{ primary, secondary, leading }` for a name with
 * its id underneath and an optional leading element (for example a project icon).
 */
export function workspaceLedger(doc, { columns = [], rows = [], className = '', ariaLabel, empty } = {}) {
  const ledgerClass = withCallerClass('bb-ws-ledger', className);
  const ledger = el(doc, 'div', {
    className: ledgerClass,
    attrs: {
      role: 'table', 'aria-label': ariaLabel, 'data-cols': ledgerColumnCount(columns),
      'data-kit-layout': ledgerClass === 'bb-ws-ledger',
    },
  });
  const head = el(doc, 'div', { className: 'bb-ws-ledger-row bb-ws-ledger-head', attrs: { role: 'row' } });
  for (const column of columns) head.append(el(doc, 'span', { text: column, attrs: { role: 'columnheader' } }));
  ledger.append(head);
  if (rows.length === 0 && empty) {
    ledger.append(el(doc, 'p', { className: 'bb-ws-ledger-empty', text: empty }));
    return ledger;
  }
  for (const row of rows) {
    const selectable = typeof row.onSelect === 'function';
    const item = el(doc, selectable ? 'button' : 'div', {
      className: withCallerClass(`bb-ws-ledger-row${selectable ? ' is-selectable' : ''}${row.selected ? ' is-selected' : ''}`, row.className),
      attrs: {
        type: selectable ? 'button' : undefined,
        role: 'row',
        'aria-pressed': selectable ? (row.selected ? 'true' : 'false') : undefined,
        'aria-label': row.label ?? ledgerRowLabel(row.cells),
        'data-key': row.key,
      },
    });
    for (const cell of row.cells ?? []) {
      if (cell && typeof cell === 'object' && 'primary' in cell) {
        const object = el(doc, 'span', { className: 'bb-ws-ledger-object', attrs: { role: 'cell' } });
        if (cell.leading && typeof cell.leading.tagName === 'string') object.append(cell.leading);
        object.append(el(doc, 'strong', { text: cell.primary }));
        if (cell.secondary) object.append(el(doc, 'code', { text: cell.secondary }));
        item.append(object);
        continue;
      }
      const span = el(doc, 'span', { attrs: { role: 'cell' } });
      if (cell && typeof cell === 'object' && typeof cell.tagName === 'string') span.append(cell);
      else if (cell && typeof cell === 'object' && 'text' in cell) {
        span.className = cell.className ?? '';
        span.textContent = String(cell.text);
      } else span.textContent = cell === null || cell === undefined ? '' : String(cell);
      item.append(span);
    }
    if (selectable) item.addEventListener('click', () => row.onSelect(row.key));
    ledger.append(item);
  }
  return ledger;
}

/** The selected item's head in the right rail. */
export function workspaceRailHead(doc, { kicker, title, sub, lead, leading } = {}) {
  const head = el(doc, 'div', { className: 'bb-ws-rail-head' });
  if (kicker) head.append(el(doc, 'small', { text: kicker }));
  if (leading && typeof leading.tagName === 'string') head.append(leading);
  head.append(el(doc, 'h2', { text: title }));
  if (sub) head.append(el(doc, 'span', { text: sub }));
  if (lead) head.append(el(doc, 'p', { text: lead }));
  return head;
}

export function workspaceRailBlock(doc, { title, content, className } = {}) {
  const block = el(doc, 'section', { className: withCallerClass('bb-ws-rail-block', className), attrs: { 'aria-label': title } });
  if (title) block.append(el(doc, 'h3', { text: title }));
  appendContent(block, doc, content);
  return block;
}

/** Term and value pairs; a null value is shown as 未記録. */
export function workspaceDefinition(doc, pairs = []) {
  const list = el(doc, 'dl', { className: 'bb-ws-definition' });
  for (const [term, value] of pairs) {
    list.append(el(doc, 'dt', { text: term }));
    const dd = el(doc, 'dd');
    appendContent(dd, doc, value === null || value === undefined || value === '' ? { text: '未記録', className: 'is-unrecorded' } : value);
    list.append(dd);
  }
  return list;
}

export function workspaceDetailEmpty(doc, { mark = '?', title, text } = {}) {
  const empty = el(doc, 'div', { className: 'bb-ws-detail-empty' });
  empty.append(el(doc, 'div', { className: 'bb-ws-empty-mark', text: mark, attrs: { 'aria-hidden': 'true' } }), el(doc, 'h2', { text: title }));
  if (text) empty.append(el(doc, 'p', { text }));
  return empty;
}

/** A plain section title inside the workspace, below the ledger. */
export function workspaceSectionTitle(doc, { title, lead } = {}) {
  const wrap = el(doc, 'div', { className: 'bb-ws-section-title' });
  wrap.append(el(doc, 'h2', { text: title }));
  if (lead) wrap.append(el(doc, 'p', { text: lead }));
  return wrap;
}


let workspaceSequence = 0;
// Capability-isolated modules coexist with an older kit in the same document.
const workspaceIdScope = new URL(import.meta.url).searchParams.get('capability') ?? '';
function nextWorkspaceSequence() {
  const next = ++workspaceSequence;
  return workspaceIdScope ? `${encodeURIComponent(workspaceIdScope)}-${next}` : next;
}
/** Shared explanatory help: hover/focus above the control, click for touch. */
export function workspaceHelp(doc, { text, label } = {}) {
  const wrap = el(doc, 'span', { className: 'bb-ws-help' });
  const control = workspaceButton(doc, { text: 'i', attrs: { 'aria-label': `${label}の説明`, 'aria-expanded': 'false' } });
  control.className = 'bb-ws-help-button';
  const bubble = el(doc, 'span', { className: 'bb-ws-help-bubble', text, attrs: { id: `bb-ws-help-${nextWorkspaceSequence()}`, role: 'tooltip' } });
  control.setAttribute('aria-describedby', bubble.id || bubble.getAttribute?.('id') || bubble.attributes?.id);
  control.addEventListener('click', event => {
    event.stopPropagation(); event.preventDefault();
    const opened = wrap.classList.toggle('is-open');
    wrap.classList.remove('is-dismissed');
    control.setAttribute('aria-expanded', String(opened));
  });
  wrap.addEventListener('mouseleave', () => wrap.classList.remove('is-dismissed'));
  control.addEventListener('blur', () => { wrap.classList.remove('is-open', 'is-dismissed'); control.setAttribute('aria-expanded', 'false'); });
  control.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    wrap.classList.remove('is-open'); wrap.classList.add('is-dismissed');
    control.setAttribute('aria-expanded', 'false'); event.stopPropagation();
  });
  wrap.append(control, bubble); return wrap;
}

const drawerClosings = new WeakMap();
const notificationClosings = new WeakMap();
const reducedMotion = node => node.ownerDocument?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
const animationFallback = (node, margin, fallback) => {
  const durations = node.ownerDocument?.defaultView?.getComputedStyle?.(node).animationDuration;
  const duration = Math.max(...(durations ?? '').split(',').map(value => {
    const match = value.trim().match(/^(\d*\.?\d+)(ms|s)$/);
    return match ? Number(match[1]) * (match[2] === 's' ? 1000 : 1) : NaN;
  }));
  return Number.isFinite(duration) && duration > 0 ? duration + margin : fallback;
};

/** Apply the same native-dialog presentation to host-owned and kit drawers. */
export function workspaceApplyDrawer(dialog) {
  dialog.classList.add('bb-ws-drawer');
  return dialog;
}

/** Keep the modal/focus trap alive until the exit motion finishes. Returns cancellation cleanup. */
export function workspaceCloseDrawer(dialog, finish) {
  if (drawerClosings.has(dialog)) return drawerClosings.get(dialog);
  if (!dialog.open || reducedMotion(dialog)) { finish(); return () => {}; }
  let timer;
  let active = true;
  const cancel = () => {
    if (!active) return;
    active = false;
    clearTimeout(timer);
    dialog.removeEventListener('animationend', ended);
    dialog.removeEventListener('close', cancel);
    dialog.classList.remove('is-closing');
    drawerClosings.delete(dialog);
  };
  const complete = () => { if (!active) return; cancel(); finish(); };
  const ended = event => {
    if (event.target === dialog && event.animationName === 'bb-ws-drawer-out') complete();
  };
  drawerClosings.set(dialog, cancel);
  dialog.addEventListener('animationend', ended);
  dialog.addEventListener('close', cancel);
  dialog.classList.add('is-closing');
  timer = setTimeout(complete, animationFallback(dialog, 70, 220)); // Animation cancellation / background-tab fallback.
  return cancel;
}

/** Native modal, optionally a right drawer. close() animates; dispose() tears down immediately. */
export function workspaceDialog(doc, { title, content, opener, presentation = 'center', onClose } = {}) {
  const dialog = el(doc, 'dialog', { className: 'bb-ws-dialog' });
  if (presentation === 'drawer') workspaceApplyDrawer(dialog);
  const headingId = `bb-ws-dialog-${nextWorkspaceSequence()}`;
  dialog.setAttribute('aria-labelledby', headingId);
  const head = el(doc, 'header', { className: 'bb-ws-dialog-head' });
  const nativeClose = dialog.close.bind(dialog);
  let disposed = false;
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    drawerClosings.get(dialog)?.();
    dialog.remove();
    try { onClose?.(); } finally {
      const target = typeof opener === 'function' ? opener() : opener;
      if (target?.isConnected) target.focus();
    }
  };
  dialog.close = value => {
    if (disposed) return;
    const finish = () => { nativeClose(value); cleanup(); };
    if (presentation === 'drawer') workspaceCloseDrawer(dialog, finish);
    else finish();
  };
  dialog.dispose = () => {
    if (disposed) return;
    drawerClosings.get(dialog)?.();
    nativeClose(); cleanup();
  };
  const close = workspaceButton(doc, { text: '×', attrs: { 'aria-label': '閉じる' }, onClick: () => dialog.close() });
  head.append(el(doc, 'h2', { text: title, attrs: { id: headingId } }), close);
  const body = el(doc, 'div', { className: 'bb-ws-dialog-body' }); appendContent(body, doc, content);
  dialog.append(head, body); doc.body.append(dialog);
  dialog.addEventListener('cancel', event => { event.preventDefault(); dialog.close(); });
  workspaceLightDismiss(doc, dialog, () => dialog.close());
  dialog.addEventListener('close', cleanup, { once: true });
  try { dialog.showModal(); close.focus(); } catch (error) { cleanup(); throw error; }
  return dialog;
}

/** Applied condition with an explicit, individually removable value. */
export function workspaceFilterChip(doc, { label, onRemove, attrs = {} } = {}) {
  const chip = workspaceButton(doc, { text: `${label} ×`, attrs: { 'aria-label': `${label}を解除`, ...attrs }, onClick: onRemove });
  chip.className += ' bb-ws-filter-chip';
  return chip;
}

/** One filter choice; callers retain selection and lifecycle ownership. */
export function workspaceFilterOption(doc, { label, count, checked = false, disabled = false, role = 'radio', attrs = {}, onClick } = {}) {
  const button = workspaceButton(doc, { attrs: { ...attrs, role, 'aria-checked': String(checked) }, disabled, onClick });
  button.className += ' bb-ws-filter-option';
  const check = el(doc, 'span', { className: 'bb-ws-filter-option-check', attrs: { 'aria-hidden': 'true' } });
  button.append(check, el(doc, 'span', { className: 'bb-ws-filter-option-label', text: `${label}${count === undefined || count === null ? '' : ' '}` }));
  if (count !== undefined && count !== null) button.append(el(doc, 'span', { className: 'bb-ws-filter-option-count', text: count }));
  return button;
}

/** Anchored advanced search. Hosts destroy it before replacing its controls. */
export function workspaceFilterPopover(doc, { content, open = false, onToggle, trigger, panel: suppliedPanel, initialFocus, appearance } = {}) {
  const root = el(doc, 'span', { className: 'bb-ws-filter-anchor' });
  const panel = suppliedPanel || el(doc, 'div', { className: 'bb-ws-filter-popover', attrs: { id: `bb-ws-filter-${nextWorkspaceSequence()}`, role: 'region', 'aria-label': '詳細検索' } });
  if (!panel.id && !panel.getAttribute?.('id')) panel.setAttribute('id', `bb-ws-filter-${nextWorkspaceSequence()}`);
  panel.classList?.add('bb-ws-filter-popover');
  const control = trigger || workspaceButton(doc, { text: appearance === 'icon' ? undefined : '詳細検索', variant: 'quiet' });
  if (appearance === 'icon') {
    control.classList?.add('bb-ws-filter-icon-trigger');
    if (!control.getAttribute?.('aria-label')) control.setAttribute('aria-label', '絞り込む');
    if (!Array.from(control.children ?? []).some(child => String(child.tagName).toLowerCase() === 'svg')) {
      const caption = el(doc, 'span', { className: 'bb-ws-visually-hidden' });
      const nodes = Array.from(control.childNodes ?? control.children ?? []);
      if (nodes.length) caption.append(...nodes); else caption.textContent = control.textContent || '';
      control.replaceChildren(workspaceActionIcon(doc, 'filter'), caption);
    }
  }
  control.setAttribute('aria-controls', panel.id || panel.getAttribute?.('id') || panel.attributes?.id);
  appendContent(panel, doc, content); root.append(control, panel);
  let destroyed = false;
  let isOpen = null;
  let timer;
  const removeListeners = () => { doc.removeEventListener?.('pointerdown', outside); doc.removeEventListener?.('keydown', escape); };
  const cancelExit = () => {
    clearTimeout(timer); timer = undefined;
    panel.removeEventListener?.('animationend', ended);
    panel.classList?.remove('is-closing');
  };
  const finishExit = () => { cancelExit(); if (!isOpen) panel.hidden = true; };
  const ended = event => { if (event.target === panel && event.animationName === 'bb-ws-filter-exit') finishExit(); };
  const setOpen = (value, focus = false) => {
    if (destroyed) return;
    const next = Boolean(value);
    if (next === isOpen) return;
    const wasOpen = isOpen === true;
    isOpen = next; removeListeners(); cancelExit();
    control.setAttribute('aria-expanded', String(next));
    panel.inert = !next;
    if (next) {
      panel.removeAttribute?.('inert'); panel.removeAttribute?.('aria-hidden'); panel.hidden = false;
      doc.addEventListener?.('pointerdown', outside); doc.addEventListener?.('keydown', escape);
      if (focus) (typeof initialFocus === 'function' ? initialFocus() : initialFocus || panel.querySelector?.('input:not(:disabled),select:not(:disabled),button:not(:disabled)'))?.focus();
    } else {
      panel.setAttribute('inert', ''); panel.setAttribute('aria-hidden', 'true');
      if (wasOpen && panel.isConnected !== false && panel.classList && !reducedMotion(panel)) {
        panel.classList.add('is-closing'); panel.addEventListener('animationend', ended);
        timer = setTimeout(finishExit, animationFallback(panel, 50, 230));
      } else panel.hidden = true;
    }
    onToggle?.(next);
  };
  const outside = event => { if (!root.contains?.(event.target)) setOpen(false); };
  const escape = event => {
    if (event.key !== 'Escape') return;
    event.preventDefault(); event.stopPropagation(); setOpen(false); control.focus();
  };
  const pointerFocus = () => root.setAttribute('data-pointer-focus', 'true');
  const keyboardFocus = () => root.removeAttribute?.('data-pointer-focus');
  root.addEventListener('pointerdown', pointerFocus);
  root.addEventListener('keydown', keyboardFocus);
  const toggle = () => setOpen(!isOpen, true);
  control.addEventListener('click', toggle); setOpen(open);
  return { root, control, panel, setOpen, get isOpen() { return isOpen === true; }, destroy() {
    root.removeEventListener?.('pointerdown', pointerFocus); root.removeEventListener?.('keydown', keyboardFocus);
    destroyed = true; isOpen = false; removeListeners(); cancelExit(); control.removeEventListener?.('click', toggle);
    panel.hidden = true; panel.inert = true; panel.setAttribute('inert', ''); panel.setAttribute('aria-hidden', 'true'); control.setAttribute('aria-expanded', 'false');
  } };
}

/** Reusable notification surface. Hosts own content, placement and lifecycle.
 * Tones use shared semantic tokens; unknown values stay informational.
 */
export function workspaceNotificationCard(doc, { tone = 'info', content, tag = 'section', className = '', role } = {}) {
  const severity = tone === 'attention' ? 'warning' : ['info', 'warning', 'danger'].includes(tone) ? tone : 'info';
  const card = el(doc, tag, { className: withCallerClass(`bb-ws-notification-card is-${severity}`, className), attrs: { role } });
  appendContent(card, doc, content);
  return card;
}

/** Compact notification with a fixed-center, purely visual spinner. */
export function workspaceLoadingCard(doc, { title = 'ロード中' } = {}) {
  const card = workspaceNotificationCard(doc, { className: 'bb-ws-error-card bb-ws-loading-card', role: 'status' });
  card.setAttribute('aria-live', 'polite');
  card.append(el(doc, 'span', { className: 'bb-ws-loading-spinner', attrs: { 'aria-hidden': 'true' } }), el(doc, 'span', { text: title }));
  return card;
}

const SKELETON_BAR_COUNTS = Object.freeze({ rows: 3, cards: 2, drawer: 1, table: 4 });

/** Decorative placeholders grouped under one accessible loading label. */
export function workspaceSkeleton(doc, { variant = 'rows', count = 3, ariaLabel = '読み込み中' } = {}) {
  const layout = Object.hasOwn(SKELETON_BAR_COUNTS, variant) ? variant : 'rows';
  const skeleton = el(doc, 'div', {
    className: `bb-ws-skeleton bb-ws-skeleton--${layout}`,
    attrs: { role: 'group', 'aria-busy': 'true', 'aria-label': ariaLabel },
  });
  const itemCount = Number.isFinite(count) ? Math.floor(count) : 0;
  for (let index = 0; index < itemCount; index += 1) {
    const item = el(doc, 'div', { className: 'bb-ws-skeleton-item', attrs: { 'aria-hidden': 'true' } });
    for (let bar = 0; bar < SKELETON_BAR_COUNTS[layout]; bar += 1) {
      item.append(el(doc, 'span', { className: 'bb-ws-skeleton-bar' }));
    }
    skeleton.append(item);
  }
  return skeleton;
}

/** Friendly, centered loading stage for a whole screen. */
export function workspaceLoadingStage(doc, { title = '準備しています', detail, slow = false } = {}) {
  const stage = el(doc, 'div', {
    className: `bb-ws-loading-stage${slow ? ' is-slow' : ''}`,
    // No aria-busy here: on a live region it would hold back the announcement (Codex r2).
    attrs: { role: 'status', 'aria-live': 'polite' },
  });
  const mark = el(doc, 'span', { className: 'bb-ws-loading-stage-mark', attrs: { 'aria-hidden': 'true' } });
  // The dots sit inside the aria-hidden mark, so they need no aria-hidden of their own.
  for (let index = 0; index < 3; index += 1) {
    mark.append(el(doc, 'span', { className: 'bb-ws-loading-stage-dot' }));
  }
  stage.append(mark, el(doc, 'p', { className: 'bb-ws-loading-stage-title', text: title }));
  const detailText = typeof detail === 'string' && detail.trim() ? detail : (slow ? '時間がかかっています。このままお待ちください。' : null);
  if (detailText) stage.append(el(doc, 'p', { className: 'bb-ws-loading-stage-detail', text: detailText }));
  return stage;
}

/** Fade right then remove. Calling the returned cancel function restores a reusable card. */
export function workspaceDismissNotification(card, onDismiss) {
  const remove = () => {
    if (typeof card.remove === 'function') card.remove();
    else if (card.parentNode?.removeChild) card.parentNode.removeChild(card);
    else if (card.parentNode?.replaceChildren) card.parentNode.replaceChildren(...Array.from(card.parentNode.children).filter(node => node !== card));
  };
  if (notificationClosings.has(card)) return notificationClosings.get(card);
  if (!card.classList || reducedMotion(card)) { remove(); onDismiss?.(); return () => {}; }
  let timer;
  let active = true;
  const cancel = () => {
    if (!active) return;
    active = false; clearTimeout(timer);
    card.removeEventListener('animationend', ended);
    card.classList.remove('is-dismissing'); notificationClosings.delete(card);
  };
  const complete = () => { if (!active) return; cancel(); remove(); onDismiss?.(); };
  const ended = event => { if (event.target === card && event.animationName === 'bb-ws-notification-out') complete(); };
  notificationClosings.set(card, cancel); card.addEventListener('animationend', ended);
  card.classList.add('is-dismissing'); timer = setTimeout(complete, animationFallback(card, 50, 250));
  return cancel;
}

/** Persistent notification, closed unless `open`. The caller owns its lifecycle. */
export function workspaceErrorCard(doc, { title, message, tone = 'danger', onRetry, open = false } = {}) {
  const card = workspaceNotificationCard(doc, { tone, className: 'bb-ws-error-card', role: tone === 'warning' ? 'status' : 'alert' });
  const details = el(doc, 'details'); details.open = open;
  const severity = tone === 'warning' ? '注意' : 'エラー';
  const summary = el(doc, 'summary', { attrs: { 'aria-label': `${severity}：${title}の通知` } });
  summary.append(el(doc, 'span', { className: 'bb-ws-error-symbol', text: tone === 'warning' ? '△' : '×', attrs: { 'aria-hidden': 'true' } }), el(doc, 'span', { text: title }));
  details.append(summary, el(doc, 'p', { text: message })); card.append(details);
  if (onRetry) card.append(workspaceButton(doc, { text: '再試行', attrs: { 'aria-label': `${title}を再試行` }, onClick: onRetry }));
  return card;
}

export function workspaceDisclosure(doc, { title, help, content, open = false, onToggle } = {}) {
  const details = el(doc, 'details', { className: 'bb-ws-disclosure' }); details.open = open;
  const summary = el(doc, 'summary');
  summary.append(el(doc, 'h2', { text: title }));
  if (help) summary.append(workspaceHelp(doc, { label: title, text: help }));
  details.append(summary, content);
  if (onToggle) details.addEventListener('toggle', () => onToggle(details.open));
  return details;
}

function comboboxText(value) {
  return String(value ?? '').normalize('NFKC').toLocaleLowerCase('ja');
}

/**
 * Dropdown whose list can be searched. The trigger shows the chosen label;
 * opening it moves focus to a search box (role=combobox) that narrows a
 * listbox. Arrow keys move the active option, Enter chooses it, Escape closes
 * and returns focus to the trigger, and typing on the trigger starts a search.
 * Long lists render the first `limit` matches and say how many the search
 * would still reveal. Options are `{ value, label, hint?, keywords? }`; the
 * host owns the chosen value and receives it through `onChange`.
 */
export function workspaceCombobox(doc, {
  label, options = [], value = '', placeholder = '選択してください', searchLabel, searchPlaceholder = '絞り込む',
  emptyText = '一致する候補はありません', limit = 100, searchable = 'auto', className, onChange,
  multiple = false, values = [], renderIcon, showCount = true, showHints = true, align = 'start',
} = {}) {
  const sequence = nextWorkspaceSequence();
  const listId = `bb-ws-combobox-${sequence}-list`;
  const root = el(doc, 'span', { className: ['bb-ws-combobox', className].filter(Boolean).join(' ') });
  if (multiple) root.classList?.add('bb-ws-combobox-multiple');
  if (align === 'end') root.classList?.add('bb-ws-combobox-align-end');
  const trigger = el(doc, 'button', { className: 'bb-ws-combobox-trigger', attrs: { type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-controls': listId } });
  const triggerText = el(doc, 'span', { className: 'bb-ws-combobox-value' });
  trigger.append(triggerText, workspaceDropdownChevron(doc));
  const popup = el(doc, 'div', { className: 'bb-ws-combobox-popup' });
  popup.hidden = true;
  const search = el(doc, 'input', { className: 'bb-ws-combobox-search', attrs: {
    type: 'text', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'true', 'aria-controls': listId,
    'aria-label': searchLabel || `${label || '候補'}を絞り込む`, placeholder: searchPlaceholder, autocomplete: 'off', spellcheck: 'false',
  } });
  const list = el(doc, 'ul', { className: 'bb-ws-combobox-list', attrs: { id: listId, role: 'listbox', 'aria-label': label || '候補', tabindex: '-1' } });
  if (multiple) list.setAttribute('aria-multiselectable', 'true');
  const status = el(doc, 'p', { className: 'bb-ws-combobox-status', attrs: { role: 'status', 'aria-live': 'polite' } });
  popup.append(search, list, status);
  root.append(trigger, popup);

  const state = { options: [], values: [...new Set((Array.isArray(values) ? values : []).map(String))].filter(Boolean), value: String(value ?? ''), query: '', active: -1, shown: [], open: false, disabled: false };
  const usesSearch = () => searchable === true || (searchable === 'auto' && state.options.length > 8);
  const focusTarget = () => (usesSearch() ? search : list);
  const chosen = () => state.options.find(option => option.value === state.value);

  function setOptions(next) {
    state.options = (Array.isArray(next) ? next : []).map(option => ({
      ...option, value: String(option?.value ?? ''), label: String(option?.label ?? option?.value ?? ''),
      hint: option?.hint ? String(option.hint) : '', keywords: option?.keywords ? String(option.keywords) : '',
    }));
  }

  function renderTrigger() {
    const option = multiple ? (state.values.length === 1 ? state.options.find(option => option.value === state.values[0]) : state.options.find(option => !option.value)) : chosen();
    const summary = multiple && state.values.length > 1 ? `${state.values.length}件選択中` : null;
    const text = summary || (option ? option.label : multiple ? state.values.join('、') || placeholder : state.value || placeholder);
    triggerText.textContent = text;
    if (!summary && option && typeof renderIcon === 'function') {
      const icon = renderIcon(option);
      if (icon) { triggerText.textContent = ''; triggerText.append(icon, el(doc, 'span', { className: 'bb-ws-combobox-text', text })); }
    }
    toggleWorkspaceClass(root, 'is-multi-selected', Boolean(summary));
    trigger.setAttribute('aria-label', `${label ? `${label}: ` : ''}${text}`);
    trigger.setAttribute('data-empty', String(multiple ? !state.values.length : !option && !state.value));
    if (state.disabled) trigger.setAttribute('disabled', ''); else trigger.removeAttribute('disabled');
  }

  function activeDescendant(node) {
    for (const target of [search, list]) {
      if (node) target.setAttribute('aria-activedescendant', node.getAttribute('id'));
      else target.removeAttribute('aria-activedescendant');
    }
  }

  function renderList({ reveal = false } = {}) {
    const scrollTop = list.scrollTop;
    const terms = comboboxText(state.query).split(/\s+/u).filter(Boolean);
    const matches = terms.length
      ? state.options.filter(option => { const text = comboboxText(`${option.label}\n${option.hint}\n${option.keywords}`); return terms.every(term => text.includes(term)); })
      : state.options;
    const max = Math.max(1, Number(limit) || 100);
    state.shown = matches.slice(0, max);
    if (state.active >= state.shown.length) state.active = state.shown.length - 1;
    list.replaceChildren();
    state.shown.forEach((option, index) => {
      const selected = multiple ? option.value ? state.values.includes(option.value) : state.values.length === 0 : option.value === state.value;
      const item = el(doc, 'li', { className: `bb-ws-combobox-option${index === state.active ? ' is-active' : ''}`, attrs: { id: `bb-ws-combobox-${sequence}-option-${index}`, role: 'option', 'aria-selected': String(selected), 'data-value': option.value } });
      const optionLabel = el(doc, 'span', { className: 'bb-ws-combobox-option-label', text: option.label });
      if (typeof renderIcon === 'function') { const icon = renderIcon(option); if (icon) { optionLabel.textContent = ''; optionLabel.append(icon, el(doc, 'span', { className: 'bb-ws-combobox-text', text: option.label })); } }
      item.append(optionLabel);
      if (showHints && option.hint) item.append(el(doc, 'span', { className: 'bb-ws-combobox-option-hint', text: option.hint }));
      item.addEventListener('pointerdown', event => event.preventDefault?.());
      item.addEventListener('click', () => choose(option));
      list.append(item);
    });
    const active = list.children?.[state.active];
    activeDescendant(active);
    if (scrollTop !== undefined) list.scrollTop = scrollTop;
    if (reveal) {
      const activeRect = active?.getBoundingClientRect?.(), listRect = list.getBoundingClientRect?.();
      const top = activeRect && listRect ? activeRect.top - listRect.top + list.scrollTop : active?.offsetTop;
      const height = activeRect?.height ?? active?.offsetHeight;
      if (Number.isFinite(top) && Number.isFinite(height)) {
        if (top < list.scrollTop) list.scrollTop = top;
        else if (top + height > list.scrollTop + list.clientHeight) list.scrollTop = top + height - list.clientHeight;
      }
    }
    const rest = matches.length - state.shown.length;
    status.hidden = !showCount && matches.length > 0 && rest === 0;
    status.textContent = !matches.length ? emptyText : rest > 0 ? `${matches.length}件中${state.shown.length}件を表示。ほか${rest}件は絞り込むと出ます` : `${matches.length}件`;
  }

  function move(index) {
    if (!state.shown.length) return;
    state.active = Math.min(state.shown.length - 1, Math.max(0, index));
    renderList({ reveal: true });
  }

  function removeListeners() { doc.removeEventListener?.('pointerdown', outside); }
  function outside(event) { if (!root.contains?.(event.target)) close(false); }

  function open(query = '') {
    if (state.disabled) return;
    if (!state.open) { state.open = true; doc.addEventListener?.('pointerdown', outside); }
    state.query = query; search.value = query; search.hidden = !usesSearch();
    const selectedIndex = state.options.findIndex(option => multiple ? state.values.includes(option.value) : option.value === state.value);
    state.active = query ? 0 : Math.max(0, selectedIndex);
    popup.hidden = false; trigger.setAttribute('aria-expanded', 'true');
    renderList({ reveal: true });
    focusTarget().focus?.({ preventScroll: true });
  }

  function close(returnFocus = true) {
    if (!state.open) return;
    state.open = false; removeListeners();
    popup.hidden = true; trigger.setAttribute('aria-expanded', 'false'); activeDescendant(null);
    if (returnFocus) trigger.focus?.();
  }

  function choose(option) {
    if (multiple) {
      state.active = state.shown.findIndex(candidate => candidate.value === option.value);
      state.values = !option.value ? [] : state.values.includes(option.value) ? state.values.filter(value => value !== option.value) : [...state.values, option.value];
      renderTrigger(); renderList(); onChange?.([...state.values], option); return;
    }
    const changed = option.value !== state.value;
    state.value = option.value; renderTrigger(); close(true);
    if (changed) onChange?.(option.value, option);
  }

  function keydown(event) {
    const page = 10;
    const keys = {
      ArrowDown: () => move(state.active + 1), ArrowUp: () => move(state.active - 1),
      PageDown: () => move(state.active + page), PageUp: () => move(state.active - page),
      Enter: () => { const option = state.shown[state.active]; if (option) choose(option); },
      Escape: () => close(true),
    };
    // Home and End move the caret while a search box is shown.
    if (!usesSearch()) Object.assign(keys, { Home: () => move(0), End: () => move(state.shown.length - 1) });
    if (event.key === 'Tab') { close(false); return; }
    if (multiple && event.key === ' ' && !usesSearch()) keys[' '] = keys.Enter;
    const action = keys[event.key];
    if (!action) return;
    event.preventDefault?.(); event.stopPropagation?.();
    action();
  }

  trigger.addEventListener('click', () => (state.open ? close(true) : open()));
  trigger.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault?.(); open(); return; }
    const printable = typeof event.key === 'string' && event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey;
    if (printable && usesSearch()) { event.preventDefault?.(); open(event.key); }
  });
  search.addEventListener('input', () => { state.query = search.value; state.active = 0; renderList(); });
  search.addEventListener('keydown', keydown);
  list.addEventListener('keydown', keydown);

  setOptions(options); renderTrigger();
  return {
    root, trigger, popup, search, list,
    get value() { return state.value; },
    get values() { return [...state.values]; },
    get isOpen() { return state.open; },
    open, close,
    update({ options: nextOptions, value: nextValue, values: nextValues, disabled } = {}) {
      const previous = JSON.stringify([state.options, state.value, state.values, state.disabled]);
      if (nextOptions !== undefined) setOptions(nextOptions);
      if (nextValue !== undefined) state.value = String(nextValue ?? '');
      if (nextValues !== undefined) state.values = [...new Set((Array.isArray(nextValues) ? nextValues : []).map(String))].filter(Boolean);
      if (disabled !== undefined) { state.disabled = Boolean(disabled); if (state.disabled) close(false); }
      if (previous === JSON.stringify([state.options, state.value, state.values, state.disabled])) return;
      renderTrigger();
      if (state.open) { search.hidden = !usesSearch(); renderList(); }
    },
    destroy() { close(false); removeListeners(); },
  };
}

/** Small shared icons for list actions. No icon font or host sprite is required. */
export function workspaceActionIcon(doc, name) {
  const svg = typeof doc.createElementNS === 'function' ? doc.createElementNS('http://www.w3.org/2000/svg', 'svg') : doc.createElement('svg');
  for (const [key, value] of Object.entries({ class: 'bb-ws-action-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
  const path = typeof doc.createElementNS === 'function' ? doc.createElementNS('http://www.w3.org/2000/svg', 'path') : doc.createElement('path');
  const paths = { plus: 'M12 5v14M5 12h14', search: 'M21 21l-4.35-4.35M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0', filter: 'M4 7h16M7 12h10M10 17h4', sort: 'M8 4v16m-3-3 3 3 3-3M16 20V4m-3 3 3-3 3 3' };
  path.setAttribute('d', paths[name] || paths.filter); svg.append(path); return svg;
}

/** One-row list actions. Reuses the caller's query, reset and combobox state/handlers. */
export function workspaceCompactToolbar(doc, { root, query, filters, sort, reset, filterLabel = 'フィルター', sortLabel = '並べ替え' } = {}) {
  root ||= el(doc, 'div');
  root.classList.add('bb-ws-compact-toolbar');
  const primary = el(doc, 'div', { className: 'bb-ws-toolbar-primary' });
  const controls = el(doc, 'div', { className: 'bb-ws-toolbar-controls' });
  const search = el(doc, 'span', { className: 'bb-ws-toolbar-query' });
  search.append(workspaceActionIcon(doc, 'search'), query);
  const filterButton = workspaceButton(doc, { variant: 'quiet', attrs: { 'aria-label': filterLabel } });
  filterButton.classList.add('bb-ws-toolbar-filter');
  const caret = el(doc, 'span', { className: 'bb-ws-toolbar-caret', text: '⌄', attrs: { 'aria-hidden': 'true' } });
  filterButton.append(workspaceActionIcon(doc, 'filter'), el(doc, 'span', { className: 'bb-ws-toolbar-button-label', text: filterLabel }), caret);
  const filter = workspaceFilterPopover(doc, {
    content: filters, trigger: filterButton,
    onToggle: open => { if (open && sort?.trigger.getAttribute('aria-expanded') === 'true') sort.trigger.click(); },
  });
  filter.panel.setAttribute('aria-label', filterLabel);
  filter.panel.classList.add('bb-ws-toolbar-filter-panel');
  const clearSlot = el(doc, 'span', { className: 'bb-ws-toolbar-clear-slot' });
  if (reset) {
    reset.textContent = '×'; reset.classList.add('bb-ws-toolbar-clear');
    reset.setAttribute('aria-label', `${filterLabel}を解除`); reset.setAttribute('title', `${filterLabel}を解除`);
    clearSlot.append(reset);
  }
  filter.root.append(clearSlot);
  const group = el(doc, 'span', { className: 'bb-ws-toolbar-filter-group' }); group.append(filter.root);
  if (sort) {
    sort.root.classList.add('bb-ws-toolbar-sort');
    sort.trigger.classList.add('bb-ws-toolbar-sort-trigger');
    sort.trigger.append(workspaceActionIcon(doc, 'sort'), el(doc, 'span', { className: 'bb-ws-toolbar-button-label', text: sortLabel }));
  }
  controls.append(search, group); if (sort) controls.append(sort.root);
  root.replaceChildren(primary, controls);
  const closeFilter = () => filter.setOpen(false);
  const clear = () => { closeFilter(); filterButton.focus({ preventScroll: true }); };
  const sortClick = () => { if (sort?.trigger.getAttribute('aria-expanded') === 'true') closeFilter(); };
  reset?.addEventListener('click', clear); sort?.trigger.addEventListener('click', sortClick); sort?.trigger.addEventListener('keydown', sortClick);
  return { root, primary, filter, setFiltered(active) {
    if (active) group.classList.add('is-filtered'); else group.classList.remove('is-filtered');
    filterButton.setAttribute('aria-label', active ? `${filterLabel}（適用中）` : filterLabel);
  }, destroy() {
    filter.destroy(); reset?.removeEventListener('click', clear); sort?.trigger.removeEventListener('click', sortClick); sort?.trigger.removeEventListener('keydown', sortClick);
  } };
}

/** Apply the common tab appearance without changing semantics, state or handlers.
 * Hosts may also use the documented bb-ws-tabs CSS class directly.
 */
export function workspaceTabList(root) {
  if (!root || typeof root.className !== 'string') throw new TypeError('tab_root_required');
  const classes = root.className.split(/\s+/u).filter(Boolean);
  if (!classes.includes('bb-ws-tabs')) classes.push('bb-ws-tabs');
  root.className = classes.join(' ');
  return root;
}

const TAB_STRIP_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);
// How long a key move may wait for the host to redraw before focus is no longer brought back.
const TAB_STRIP_FOCUS_WINDOW_MS = 5000;
const tabStrips = new WeakMap();
const tabStripMemory = new Map();
const isEnabledTab = node => node?.getAttribute?.('role') === 'tab' && !node.hidden && !node.disabled && node.getAttribute('aria-disabled') !== 'true';
const isSelectedTab = node => node?.getAttribute?.('aria-selected') === 'true' || node?.getAttribute?.('aria-current') === 'page' || node?.getAttribute?.('aria-pressed') === 'true';

/** Opt-in keyboard switching and a sliding indicator on top of `workspaceTabList`.
 * Selection stays with the host: a key move calls the tab's own click().  Hosts
 * that redraw the strip as new nodes pass the same `memoryKey`; hosts that keep
 * the root and replace its children call `update()` after drawing.
 */
export function workspaceTabStrip(root, { memoryKey, appearance } = {}) {
  workspaceTabList(root);
  if (appearance === 'prominent') toggleWorkspaceClass(root, 'bb-ws-tabs--prominent', true);
  if (appearance === 'segmented') toggleWorkspaceClass(root, 'bb-ws-tabs--segmented', true);
  if (tabStrips.has(root)) return tabStrips.get(root);
  const doc = root.ownerDocument;
  const view = doc?.defaultView;
  const schedule = typeof view?.requestAnimationFrame === 'function' ? fn => view.requestAnimationFrame(fn) : fn => { Promise.resolve().then(fn); };
  const key = typeof memoryKey === 'string' && memoryKey ? memoryKey : null;
  if (key && !tabStripMemory.has(key)) tabStripMemory.set(key, { x: null, width: null, focusUntil: 0 });
  const local = { x: null, width: null, focusUntil: 0 };
  const memory = () => (key ? tabStripMemory.get(key) : local);
  const children = () => Array.from(root.children ?? []);
  const tabs = () => children().filter(isEnabledTab);
  const selectedTab = () => children().find(isSelectedTab) ?? null;
  let placed = false;
  let destroyed = false;

  const setIndicator = ({ x, width }) => {
    root.style.setProperty('--bb-tab-indicator-x', `${x}px`);
    root.style.setProperty('--bb-tab-indicator-width', `${width}px`);
  };
  const placeIndicator = tab => {
    const width = tab?.offsetWidth;
    if (!(width > 0) || typeof root.style?.setProperty !== 'function') {
      toggleWorkspaceClass(root, 'is-indicator-ready', false); placed = false; return;
    }
    // Measure from the strip itself: before the strip is positioned, offsetLeft counts from an outer box.
    const box = tab.getBoundingClientRect?.();
    const origin = root.getBoundingClientRect?.();
    const target = box && origin ? { x: box.left - origin.left + (root.scrollLeft || 0), width: box.width } : { x: tab.offsetLeft, width };
    const mem = memory();
    if (!placed) {
      // A new strip starts where the last strip with the same key left the bar, then slides.
      const from = mem.width > 0 && !reducedMotion(root) ? mem : target;
      toggleWorkspaceClass(root, 'is-indicator-instant', true);
      setIndicator(from); toggleWorkspaceClass(root, 'is-indicator-ready', true);
      void root.offsetWidth;
      toggleWorkspaceClass(root, 'is-indicator-instant', false);
    }
    setIndicator(target); placed = true;
    mem.x = target.x; mem.width = target.width;
  };
  const restoreFocus = () => {
    const mem = memory();
    if (!(mem.focusUntil > Date.now())) return;
    const target = selectedTab();
    if (!target || root.isConnected === false) return;
    const active = doc?.activeElement ?? null;
    if (active === target) { mem.focusUntil = 0; return; }
    const lost = !active || active === doc.body || active.isConnected === false;
    // Focus moved somewhere else: the viewer chose it, so leave it there.
    if (!lost && !root.contains?.(active)) { mem.focusUntil = 0; return; }
    // Still on a tab of this strip: the host has not finished selecting yet.
    if (!lost) return;
    target.focus?.({ preventScroll: true });
    target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    mem.focusUntil = 0;
  };
  const update = () => {
    // A strip the host already replaced must not move the shared memory back.
    if (destroyed || root.isConnected === false) return;
    const all = tabs();
    const selected = selectedTab();
    const focusable = all.includes(selected) ? selected : all[0];
    for (const tab of all) tab.setAttribute('tabindex', tab === focusable ? '0' : '-1');
    placeIndicator(selected);
    restoreFocus();
  };
  const keydown = event => {
    if (!TAB_STRIP_KEYS.has(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const all = tabs();
    const current = all.indexOf(event.target);
    if (current < 0 || all.length < 2) return;
    event.preventDefault?.();
    const last = all.length - 1;
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? last : (current + (event.key === 'ArrowRight' ? 1 : last)) % all.length;
    const next = all[index];
    if (next === event.target) return;
    memory().focusUntil = Date.now() + TAB_STRIP_FOCUS_WINDOW_MS;
    next.focus?.({ preventScroll: true });
    if (!isSelectedTab(next)) next.click?.();
    schedule(update);
  };
  root.addEventListener?.('keydown', keydown);
  const controller = { root, update, destroy() {
    destroyed = true; root.removeEventListener?.('keydown', keydown); tabStrips.delete(root);
    toggleWorkspaceClass(root, 'is-indicator-ready', false);
    root.style?.removeProperty?.('--bb-tab-indicator-x'); root.style?.removeProperty?.('--bb-tab-indicator-width');
  } };
  tabStrips.set(root, controller);
  schedule(update);
  return controller;
}

/** The shared shallow dropdown chevron, sized and colored through shared CSS. */
export function workspaceDropdownChevron(doc) {
  const wrap = el(doc, 'span', { className: 'bb-ws-combobox-chevron', attrs: { 'aria-hidden': 'true' } });
  const create = tag => typeof doc.createElementNS === 'function' ? doc.createElementNS('http://www.w3.org/2000/svg', tag) : doc.createElement(tag);
  const svg = create('svg'); svg.setAttribute('viewBox', '0 0 12 8'); svg.setAttribute('width', '10'); svg.setAttribute('height', '6'); svg.setAttribute('class', 'bb-ws-dropdown-chevron');
  const path = create('path'); path.setAttribute('d', 'M1 2.5l5 3 5-3'); svg.append(path); wrap.append(svg); return wrap;
}

/** Opt-in shared search band. The host retains scope options and query handlers. */
export function workspaceSearchBand(doc, { root, query, filters, sort, reset, onResetSort } = {}) {
  root ||= el(doc, 'div'); root.classList.add('bb-ws-search-band');
  const primary = el(doc, 'div', { className: 'bb-ws-toolbar-primary' });
  const controls = el(doc, 'div', { className: 'bb-ws-toolbar-controls' });
  const search = el(doc, 'span', { className: 'bb-ws-toolbar-query' }); search.append(workspaceActionIcon(doc, 'search'), query);
  const scopeSlot = el(doc, 'span', { className: 'bb-ws-toolbar-scope' });
  const trigger = workspaceButton(doc, { variant: 'quiet', attrs: { 'aria-label': 'フィルター', title: 'フィルター' } });
  trigger.classList.add('bb-ws-toolbar-filter'); trigger.append(workspaceActionIcon(doc, 'filter'));
  const filter = workspaceFilterPopover(doc, { content: filters, trigger, appearance: 'icon',
    onToggle: open => { if (open) sort?.close(false); },
  });
  filter.root.classList.add('bb-ws-toolbar-filter-group'); filter.panel.classList.add('bb-ws-toolbar-filter-panel');
  if (reset) {
    reset.textContent = 'フィルターを解除'; reset.setAttribute('aria-label', 'フィルターを解除');
    const footer = el(doc, 'div', { className: 'bb-ws-menu-reset' }); footer.append(reset); filters.append(footer);
  }
  const closeFilter = () => filter.setOpen(false);
  const clear = () => { closeFilter(); trigger.focus({ preventScroll: true }); };
  const sortClick = () => closeFilter();
  const sortReset = workspaceButton(doc, { text: '初期順に戻す', attrs: { 'aria-label': '並べ替えを初期順に戻す' } });
  const resetSort = () => { sort?.close(false); onResetSort?.(); sort?.trigger.focus({ preventScroll: true }); };
  if (sort) {
    sort.root.classList.add('bb-ws-toolbar-sort'); sort.trigger.classList.add('bb-ws-toolbar-sort-trigger');
    sort.trigger.replaceChildren(workspaceActionIcon(doc, 'sort')); sort.trigger.setAttribute('title', '並べ替え');
    sort.popup.append(sortReset); sortReset.addEventListener('click', resetSort);
    sort.trigger.addEventListener('click', sortClick); sort.trigger.addEventListener('keydown', sortClick);
  }
  controls.append(search, scopeSlot, filter.root); if (sort) controls.append(sort.root); root.replaceChildren(primary, controls);
  reset?.addEventListener('click', clear);
  return { root, primary, scopeSlot, filter,
    setFiltered(active) { toggleWorkspaceClass(filter.root, 'is-filtered', Boolean(active)); trigger.setAttribute('aria-label', active ? 'フィルター（適用中）' : 'フィルター'); },
    setSorted(active) { toggleWorkspaceClass(sort?.root, 'is-sorted', Boolean(active)); sortReset.hidden = !active; },
    destroy() { filter.destroy(); reset?.removeEventListener('click', clear); sortReset.removeEventListener('click', resetSort); sort?.trigger.removeEventListener('click', sortClick); sort?.trigger.removeEventListener('keydown', sortClick); },
  };
}

/* ---------------------------------------------------------------------------
 * Shared UI refresh parts (UI刷新 01): DecisionReceipt, JudgmentChip,
 * ScopeBadge, ImpactPreview, UndoToast, ProjectMonogram and NavBadge.
 * Hosts keep data, navigation and mutation state; these builders draw the
 * required states with shared tokens and CSS classes only.
 * ------------------------------------------------------------------------- */

const WORKSPACE_LOCK_ICON = 'M8 11V8a4 4 0 0 1 8 0v3M6 11h12v9H6z';

function workspaceLineIcon(doc, className, d, viewBox = '0 0 24 24') {
  const create = tag => typeof doc.createElementNS === 'function'
    ? doc.createElementNS('http://www.w3.org/2000/svg', tag)
    : doc.createElement(tag);
  const svg = create('svg');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  const path = create('path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

function workspaceDestination(options = {}) {
  const nested = options.destination && typeof options.destination === 'object' ? options.destination : {};
  const href = [options.href, nested.href]
    .find(value => typeof value === 'string' && value.trim())?.trim() ?? '';
  const dataTarget = [options.dataTarget, options['data-target'], options.target,
    nested.dataTarget, nested['data-target'], nested.target]
    .find(value => typeof value === 'string' && value.trim())?.trim() ?? '';
  return { href, dataTarget, present: Boolean(href || dataTarget) };
}

function workspaceDestinationControl(doc, { href, dataTarget, text, className, onClick }) {
  if (href) {
    const link = el(doc, 'a', { className, text, attrs: { href } });
    if (typeof onClick === 'function') link.addEventListener('click', onClick);
    return link;
  }
  const button = el(doc, 'button', { className, text, attrs: { type: 'button', 'data-target': dataTarget } });
  if (typeof onClick === 'function') button.addEventListener('click', onClick);
  return button;
}

/** ProjectMonogram: a 16/20px initial monogram, optionally with a lock mark. */
export function workspaceProjectMonogram(doc, { name = '', icon, monogram = false, size = 20, restricted = false, label } = {}) {
  const pixel = size === 16 || size === '16' || size === 'sm' || size === 'xs' ? 16 : 20;
  const displayName = typeof name === 'string' && name.trim() ? name.trim() : 'プロジェクト';
  const registered = !monogram && workspaceValidProjectIcon(icon);
  let node;
  if (registered) {
    node = el(doc, 'span', {
      className: `bb-project-monogram is-${pixel} is-registered`,
      attrs: {
        'data-size': String(pixel),
        role: 'img',
        'aria-label': `${label || displayName}のアイコン${restricted ? '（公開範囲限定）' : ''}`,
        title: `${label || displayName}のアイコン`,
      },
    });
    node.append(el(doc, 'img', { attrs: { src: icon, alt: '', 'aria-hidden': 'true' } }));
  } else {
    node = el(doc, 'span', {
      className: `bb-project-monogram is-${pixel}`,
      attrs: {
        'data-initial': workspaceProjectInitial(name),
        'data-size': String(pixel),
        role: 'img',
        'aria-label': `${label || displayName}${restricted ? '（公開範囲限定）' : ''}`,
        title: label || displayName,
      },
    });
  }
  if (restricted) {
    toggleWorkspaceClass(node, 'is-restricted', true);
    node.setAttribute('data-restricted', 'true');
    const lock = el(doc, 'span', {
      className: 'bb-project-monogram-lock',
      attrs: { 'aria-label': '公開範囲限定', title: '公開範囲限定' },
    });
    lock.append(workspaceLineIcon(doc, 'bb-project-monogram-lock-icon', WORKSPACE_LOCK_ICON));
    node.append(lock);
  }
  return node;
}

/** NavBadge: number-only navigation count with 0 hidden and 99+ capped. */
export function workspaceNavBadge(doc, countOrOptions, maybeOptions = {}) {
  const options = countOrOptions && typeof countOrOptions === 'object' ? countOrOptions : maybeOptions;
  const raw = countOrOptions && typeof countOrOptions === 'object' ? countOrOptions.count : countOrOptions;
  const numeric = Number(raw);
  const count = Number.isFinite(numeric) ? Math.max(0, Math.floor(numeric)) : 0;
  const display = count > 99 ? '99+' : String(count);
  const ariaLabel = options.ariaLabel ?? options.label ?? (count > 99 ? '99件以上' : `${count}件`);
  const badge = el(doc, 'span', {
    className: options.className || 'bb-ws-nav-badge',
    text: display,
    attrs: { 'aria-label': ariaLabel, 'data-count': display },
  });
  if (count === 0) {
    badge.hidden = true;
    badge.setAttribute('hidden', '');
    badge.setAttribute('data-empty', 'true');
  }
  return badge;
}

/** ScopeBadge: 個人メモ / プロジェクト / 全社, plus the 確かめ待ち state. */
export function workspaceScopeBadge(doc, options = {}) {
  const nested = options.scope && typeof options.scope === 'object' ? options.scope : null;
  const rawScope = nested
    ? (nested.scope ?? nested.type ?? 'project')
    : (typeof options.scope === 'string' ? options.scope : (options.scopeType ?? 'project'));
  let scope = 'project';
  if (['personal', 'memo', 'private'].includes(rawScope)) scope = 'personal';
  else if (['company', 'organization', 'org', 'all'].includes(rawScope)) scope = 'company';
  const projectName = String(nested?.projectName ?? nested?.name ?? nested?.label
    ?? options.projectName ?? options.name ?? options.label ?? '').trim();
  const pending = nested?.state === 'pending' || nested?.pending === true
    || options.scopeState === 'pending' || options.pending === true || options.state === 'pending';
  const root = el(doc, 'span', {
    className: `bb-ws-scope-badge is-${scope}${pending ? ' is-pending' : ''}`,
    attrs: { 'data-scope': scope, 'data-state': pending ? 'pending' : 'ready' },
  });
  const label = scope === 'personal' ? '個人メモ' : scope === 'company' ? '全社' : (projectName || 'プロジェクト');
  if (scope === 'personal') {
    root.append(workspaceLineIcon(doc, 'bb-ws-scope-badge-icon', WORKSPACE_LOCK_ICON));
    root.append(el(doc, 'span', { className: 'bb-ws-scope-badge-label', text: label }));
  } else if (scope === 'company') {
    root.append(workspaceLineIcon(doc, 'bb-ws-scope-badge-icon', 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 0c2.5 2.5 2.5 15.5 0 18M3 12h18'));
    root.append(el(doc, 'span', { className: 'bb-ws-scope-badge-label', text: label }));
  } else {
    root.append(workspaceProjectMonogram(doc, {
      name: projectName || label,
      icon: nested?.icon ?? nested?.projectIcon ?? options.projectIcon ?? options.icon,
      size: 16,
      restricted: nested?.restricted ?? options.restricted,
    }));
    root.append(el(doc, 'span', { className: 'bb-ws-scope-badge-label', text: label }));
  }
  if (pending) {
    root.append(el(doc, 'span', {
      className: 'bb-ws-scope-badge-state',
      text: '確かめ待ち',
      attrs: { 'aria-label': '確かめ待ち', title: '確かめ待ち' },
    }));
  }
  root.setAttribute('title', pending ? `${label}・確かめ待ち` : label);
  return root;
}

const WORKSPACE_ICON_BYTES = 256 * 1024;
const WORKSPACE_ICON_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const WORKSPACE_ICON_DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]*={0,2})$/u;

function workspaceIconBase64Byte(payload, index) {
  const group = Math.floor(index / 3) * 4;
  const a = WORKSPACE_ICON_ALPHABET.indexOf(payload[group]);
  const b = WORKSPACE_ICON_ALPHABET.indexOf(payload[group + 1]);
  const c = payload[group + 2] === '=' ? 0 : WORKSPACE_ICON_ALPHABET.indexOf(payload[group + 2]);
  const d = payload[group + 3] === '=' ? 0 : WORKSPACE_ICON_ALPHABET.indexOf(payload[group + 3]);
  const first = (a << 2) | (b >> 4);
  const second = ((b & 0x0f) << 4) | (c >> 2);
  const third = ((c & 0x03) << 6) | d;
  const offset = index % 3;
  return offset === 0 ? first : offset === 1 ? second : third;
}

function workspaceValidProjectIcon(value) {
  if (typeof value !== 'string') return false;
  const match = WORKSPACE_ICON_DATA_URL.exec(value);
  if (!match) return false;
  const [, mimeType, payload] = match;
  if (!payload || payload.length % 4 !== 0) return false;
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  const meaningful = payload.length - padding;
  if (meaningful === 0) return false;
  const last = WORKSPACE_ICON_ALPHABET.indexOf(payload[meaningful - 1]);
  if (last < 0) return false;
  if (padding === 1 && (last & 0x03) !== 0) return false;
  if (padding === 2 && (last & 0x0f) !== 0) return false;
  const bytes = (payload.length / 4) * 3 - padding;
  if (bytes <= 0 || bytes > WORKSPACE_ICON_BYTES) return false;
  const byte = index => workspaceIconBase64Byte(payload, index);
  if (mimeType === 'image/png') {
    return bytes >= 8 && byte(0) === 0x89 && byte(1) === 0x50 && byte(2) === 0x4e && byte(3) === 0x47
      && byte(4) === 0x0d && byte(5) === 0x0a && byte(6) === 0x1a && byte(7) === 0x0a;
  }
  if (mimeType === 'image/jpeg') {
    return bytes >= 4 && byte(0) === 0xff && byte(1) === 0xd8 && byte(2) === 0xff
      && byte(bytes - 2) === 0xff && byte(bytes - 1) === 0xd9;
  }
  return bytes >= 12 && byte(0) === 0x52 && byte(1) === 0x49 && byte(2) === 0x46 && byte(3) === 0x46
    && byte(8) === 0x57 && byte(9) === 0x45 && byte(10) === 0x42 && byte(11) === 0x50;
}

function workspaceProjectInitial(name) {
  const text = typeof name === 'string' ? name.trim() : '';
  return [...text][0]?.toUpperCase() ?? 'P';
}

// Only the states the title cannot say; recorded has a check, skipped its own title.
const RECEIPT_STATE_LABELS = Object.freeze({
  recording: '記録中',
  failed: '記録失敗',
});

function receiptStatus(options = {}) {
  const raw = String(options.status ?? options.state ?? 'recorded').toLowerCase();
  if (['recording', 'pending', 'loading'].includes(raw)) return 'recording';
  if (['skipped', 'not-recorded', 'not_recorded', 'notrecorded', 'dont-record', 'dont_record'].includes(raw)) return 'skipped';
  if (['failed', 'error'].includes(raw)) return 'failed';
  return 'recorded';
}

/**
 * DecisionReceipt: one line after a decision, with its record states.
 * Only a recorded judgment can be opened, so only that state needs a destination.
 */
export function workspaceDecisionReceipt(doc, options = {}) {
  const status = receiptStatus(options);
  const destination = workspaceDestination(options);
  if (status === 'recorded' && !destination.present) return null;
  const root = el(doc, 'div', {
    className: `bb-ws-decision-receipt is-${status}`,
    attrs: { role: status === 'failed' ? 'alert' : 'status', 'data-state': status },
  });
  if (status === 'recorded') {
    root.append(workspaceLineIcon(doc, 'bb-ws-decision-receipt-check', 'M5 12.5l4.5 4.5L19 7.5'));
  }
  root.append(el(doc, 'span', {
    className: 'bb-ws-decision-receipt-title',
    text: status === 'skipped' ? '記録しない' : '判断に記録',
  }));
  const summary = options.summary ?? options.judgment ?? options.judgmentText ?? options.text ?? '';
  if (String(summary).trim()) {
    root.append(el(doc, 'span', { className: 'bb-ws-decision-receipt-summary', text: String(summary) }));
  }
  root.append(workspaceScopeBadge(doc, {
    scope: options.scope,
    scopeType: options.scopeType,
    projectName: options.projectName ?? options.project,
    projectIcon: options.projectIcon ?? options.icon,
    scopeState: options.scopeState,
    pending: options.pending,
    restricted: options.restricted,
  }));
  const version = options.version;
  const reuseCount = options.reuseCount ?? options.reuse;
  if ((version !== undefined && version !== null && version !== '')
    || (reuseCount !== undefined && reuseCount !== null && reuseCount !== '')) {
    const meta = el(doc, 'span', { className: 'bb-ws-decision-receipt-meta' });
    if (version !== undefined && version !== null && version !== '') {
      meta.append(el(doc, 'span', { className: 'bb-ws-decision-receipt-version', text: `版 ${version}` }));
    }
    if (reuseCount !== undefined && reuseCount !== null && reuseCount !== '') {
      meta.append(el(doc, 'span', { className: 'bb-ws-decision-receipt-reuse', text: `再利用 ${reuseCount}回` }));
    }
    root.append(meta);
  }
  if (RECEIPT_STATE_LABELS[status]) {
    root.append(el(doc, 'span', {
      className: 'bb-ws-decision-receipt-state',
      text: RECEIPT_STATE_LABELS[status],
    }));
  }
  if (status === 'recorded') {
    root.append(workspaceDestinationControl(doc, {
      href: destination.href,
      dataTarget: destination.dataTarget,
      text: '判断で開く',
      className: 'bb-ws-decision-receipt-open',
      onClick: options.onOpen ?? options.onNavigate,
    }));
  }
  if (status === 'skipped') {
    const restore = workspaceButton(doc, {
      text: '戻す',
      variant: 'quiet',
      onClick: options.onUndo ?? options.onRestore ?? options.onReturn,
    });
    toggleWorkspaceClass(restore, 'bb-ws-decision-receipt-restore', true);
    root.append(restore);
  } else if (status === 'failed') {
    const retry = workspaceButton(doc, {
      text: '再試行',
      variant: 'quiet',
      onClick: options.onRetry,
    });
    toggleWorkspaceClass(retry, 'bb-ws-decision-receipt-retry', true);
    root.append(retry);
  } else if (status === 'recorded') {
    const skip = workspaceButton(doc, {
      text: '記録しない',
      variant: 'quiet',
      onClick: options.onSkip ?? options.onDontRecord ?? options.onSkipRecord,
    });
    toggleWorkspaceClass(skip, 'bb-ws-decision-receipt-skip', true);
    root.append(skip);
  }
  return root;
}

function judgmentStatus(options = {}) {
  if (options.conflict === true || options.conflicted === true) return 'conflict';
  if (options.expired === true || options.stale === true) return 'expired';
  const raw = String(options.status ?? options.state ?? 'normal').toLowerCase();
  if (['conflict', 'conflicted', 'mismatch', 'out-of-sync'].includes(raw)) return 'conflict';
  if (['expired', 'stale', 'outdated', 'old'].includes(raw)) return 'expired';
  return 'normal';
}

/** JudgmentChip: short judgment name with version and conflict/expired states. */
export function workspaceJudgmentChip(doc, options = {}) {
  const destination = workspaceDestination(options);
  if (!destination.present) return null;
  const status = judgmentStatus(options);
  const rawName = String(options.name ?? options.label ?? options.judgment ?? '').trim();
  const characters = [...rawName];
  const truncated = characters.length > 12;
  const displayName = truncated ? `${characters.slice(0, 12).join('')}…` : rawName;
  const tag = destination.href ? 'a' : 'button';
  const attrs = destination.href
    ? { href: destination.href }
    : { type: 'button', 'data-target': destination.dataTarget };
  const root = el(doc, tag, {
    className: `bb-ws-judgment-chip is-${status}${truncated ? ' is-truncated' : ''}`,
    attrs: { ...attrs, 'data-state': status, ...(rawName ? { title: rawName } : {}) },
  });
  root.append(workspaceLineIcon(doc, 'bb-ws-judgment-chip-icon', 'M12 3l7 7-7 7-7-7zM9 10h6'));
  root.append(el(doc, 'span', { className: 'bb-ws-judgment-chip-name', text: displayName }));
  if (options.version !== undefined && options.version !== null && options.version !== '') {
    root.append(el(doc, 'span', { className: 'bb-ws-judgment-chip-version', text: `版 ${options.version}` }));
  }
  if (status === 'conflict') {
    root.append(el(doc, 'span', { className: 'bb-ws-judgment-chip-conflict', text: '判断と食い違い' }));
  }
  if (status === 'expired') {
    root.append(el(doc, 'span', { className: 'bb-ws-judgment-chip-new', text: '新版を見る' }));
  }
  const onClick = options.onOpen ?? options.onClick ?? options.onNavigate;
  if (typeof onClick === 'function') root.addEventListener('click', onClick);
  return root;
}

function impactStatus(options = {}) {
  const raw = String(options.status ?? options.state ?? 'affected').toLowerCase();
  if (['calculating', 'loading', 'pending', '計算中'].includes(raw)) return 'calculating';
  if (['none', 'no-impact', 'no_impact', 'noimpact', 'empty', '影響なし'].includes(raw)) return 'none';
  if (['failed', 'error', '取得失敗'].includes(raw)) return 'failed';
  return 'affected';
}

function appendImpactRow(doc, root, label, value) {
  if (value === undefined || value === null || value === '') return;
  const row = el(doc, 'div', { className: 'bb-ws-impact-preview-row' });
  row.append(
    el(doc, 'span', { className: 'bb-ws-impact-preview-row-label', text: label }),
    el(doc, 'span', { className: 'bb-ws-impact-preview-row-value', text: String(value) }),
  );
  root.append(row);
}

/** ImpactPreview: inline preview directly below an action row (never a modal). */
export function workspaceImpactPreview(doc, options = {}) {
  const status = impactStatus(options);
  const labels = { calculating: '計算中', none: '影響なし', affected: '影響あり', failed: '取得失敗' };
  const root = el(doc, 'section', {
    className: `bb-ws-impact-preview is-${status}`,
    attrs: { 'aria-label': '影響の確認', 'data-state': status, 'data-presentation': 'inline' },
  });
  const header = el(doc, 'div', { className: 'bb-ws-impact-preview-header' });
  if (status === 'calculating') {
    header.append(el(doc, 'span', { className: 'bb-ws-impact-preview-spinner', attrs: { 'aria-hidden': 'true' } }));
  }
  header.append(el(doc, 'span', { className: 'bb-ws-impact-preview-status', text: labels[status] }));
  root.append(header);
  const before = options.before ?? options.oldValue ?? '';
  const after = options.after ?? options.newValue ?? '';
  if (before !== '' || after !== '') {
    const diff = el(doc, 'div', { className: 'bb-ws-impact-preview-diff' });
    diff.append(
      el(doc, 'span', { className: 'bb-ws-impact-preview-label', text: '旧' }),
      el(doc, 'span', { className: 'bb-ws-impact-preview-old', text: before === '' ? 'なし' : String(before) }),
      el(doc, 'span', { className: 'bb-ws-impact-preview-arrow', text: '→', attrs: { 'aria-hidden': 'true' } }),
      el(doc, 'span', { className: 'bb-ws-impact-preview-label', text: '新' }),
      el(doc, 'span', { className: 'bb-ws-impact-preview-new', text: after === '' ? 'なし' : String(after) }),
    );
    root.append(diff);
  }
  const audience = options.audience ?? options.who ?? options.visibleTo;
  const audienceText = Array.isArray(audience) ? audience.join('、') : audience;
  appendImpactRow(doc, root, '見えるようになる人', audienceText);
  const aiCount = options.aiCount ?? options.agentCount ?? options.agents;
  appendImpactRow(doc, root, '適用される AI', aiCount === undefined || aiCount === null ? aiCount : `${aiCount}`);
  const pendingCount = options.pendingCount ?? options.pending;
  appendImpactRow(doc, root, '保留中の処理', pendingCount === undefined || pendingCount === null ? pendingCount : `${pendingCount}件`);
  if (status === 'failed') {
    const reason = options.reason ?? options.failureReason ?? '影響を取得できませんでした。';
    root.append(el(doc, 'p', { className: 'bb-ws-impact-preview-reason', text: `理由: ${reason}` }));
  }
  const actions = el(doc, 'div', { className: 'bb-ws-impact-preview-actions' });
  const confirm = workspaceButton(doc, {
    text: options.confirmLabel ?? '確定',
    variant: 'primary',
    onClick: options.onConfirm,
    disabled: status === 'failed' || status === 'calculating' || options.confirmDisabled === true,
  });
  toggleWorkspaceClass(confirm, 'bb-ws-impact-preview-confirm', true);
  actions.append(confirm);
  root.append(actions);
  return root;
}

export const WORKSPACE_UNDO_TOAST_DURATION = 6000;

function undoToastStatus(options = {}) {
  const raw = String(options.status ?? options.state ?? 'visible').toLowerCase();
  if (['undone', 'done', 'reverted', '取り消し済み'].includes(raw)) return 'undone';
  if (['failed', 'error', '取り消し失敗'].includes(raw)) return 'failed';
  return 'visible';
}

/** UndoToast: bottom-left non-blocking toast, 6 seconds, dismiss-integrated. */
export function workspaceUndoToast(doc, options = {}) {
  const status = undoToastStatus(options);
  const canUndo = !(options.undoable === false || options.sent === true
    || options.nonUndoable === true || options.mode === 'sent' || options.undoMode === 'none');
  const root = el(doc, 'div', {
    className: `bb-ws-undo-toast is-${status}`,
    attrs: { role: 'status', 'aria-live': 'polite', 'data-state': status },
  });
  const message = options.message ?? options.text ?? '';
  if (String(message).trim()) {
    root.append(el(doc, 'span', { className: 'bb-ws-undo-toast-message', text: String(message) }));
  }
  if (status === 'undone') {
    root.append(el(doc, 'span', { className: 'bb-ws-undo-toast-state', text: '元に戻しました' }));
  } else if (status === 'failed') {
    root.append(el(doc, 'span', { className: 'bb-ws-undo-toast-state', text: '元に戻せませんでした' }));
  }
  const destination = workspaceDestination(options);
  if (destination.present) {
    root.append(workspaceDestinationControl(doc, {
      href: destination.href,
      dataTarget: destination.dataTarget,
      text: '判断で開く',
      className: 'bb-ws-undo-toast-open',
      onClick: options.onOpen ?? options.onNavigate,
    }));
  }
  if (status === 'visible' && canUndo) {
    const undo = workspaceButton(doc, {
      text: '元に戻す',
      variant: 'quiet',
      onClick: options.onUndo,
    });
    toggleWorkspaceClass(undo, 'bb-ws-undo-toast-undo', true);
    root.append(undo);
  } else if (status === 'failed' && canUndo) {
    const retry = workspaceButton(doc, {
      text: '再試行',
      variant: 'quiet',
      onClick: options.onUndo,
    });
    toggleWorkspaceClass(retry, 'bb-ws-undo-toast-retry', true);
    root.append(retry);
  }
  let timer = null;
  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const duration = Number.isFinite(options.duration) ? Math.max(0, Number(options.duration)) : WORKSPACE_UNDO_TOAST_DURATION;
  // A failed undo stays until the user acts; every other state closes by itself.
  if (status !== 'failed' && options.autoDismiss !== false) {
    timer = setTimeout(() => {
      timer = null;
      workspaceDismissNotification(root, () => options.onTimeout?.());
    }, duration);
  }
  root.dismiss = () => {
    clearTimer();
    return workspaceDismissNotification(root, () => options.onDismiss?.());
  };
  root.destroy = clearTimer;
  return root;
}
