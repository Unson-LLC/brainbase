/*
 * 「持ち込んだ記録」: the owner's own Graph snapshot that a host keeps for
 * them (an OSS Personal OS sent with `brainbase graph:upgrade`), shown next to
 * the host's own Graph and never mixed into it.
 *
 * A host that has such a snapshot passes `ownShare: { basePath }` to
 * 「プロジェクトと関係者」 and 「情報と関係」, and mounts
 * `createOwnObjectivesView` for the objectives.  The section is read-only,
 * has its own label, and reads its own routes with a second client:
 *
 * - `GET {basePath}/projects`, `/projects/:id`, `/search`, `/entities/:id` and
 *   `/objectives` answer the local Graph route shapes (`openOwnerPrivateGraph`
 *   in `graph-web`), with `source.authority: 'owner_private'` and
 *   `handover: { graphId, projectCode, digest, createdAt }` for the snapshot.
 * - `{ status: 'not_handed_over' }` when the owner has sent nothing: the
 *   section says so and shows the commands that send it.
 * - A failed read is shown in this section only.  The host's own Graph keeps
 *   working, and a failure there does not hide this section.
 *
 * Without `ownShare` nothing here is drawn or read (the local host).
 *
 * `createOwnShareView` and `createOwnObjectivesView` read through
 * `ui/surface-cache.js` under `${orgId || 'personal'}:${personId}:${sessionEpoch}`:
 * the common `workspaceSkeleton` until the first complete read, the last complete
 * read at once on a revisit (`attach()` after `detach()`), read again behind it.
 * The snapshot is the owner's own, so a failed re-read is stricter than a stale
 * warning: the read's failure is shown and the old records are not (an open record
 * closes), as before.  The section only reads; it has no write.
 */

import {
  activityBadge,
  badge,
  button,
  createGraphClient,
  formatDateTime,
  formatDay,
  graphCommandList,
  graphStateNotice,
  isRecord,
  makeElement,
  ownLabel,
  readOnlyGraphClient,
  recordDetails,
  relationLabel,
  textOrNull,
  typeLabel,
  validityLabel,
  validityText,
  GRAPH_RELATION_LABELS,
} from './graph-view-shared.js';
import {
  workspaceDefinition,
  workspaceDetailDrawer,
  workspaceLedger,
  workspaceNotice,
  workspaceRailBlock,
  workspaceRailHead,
  workspaceSectionTitle,
} from './workspace-kit.js';
import { workspaceSkeleton } from './workspace-kit.js?capability=workspace-skeleton-v1';
import { createSurfaceCache } from './surface-cache.js';

export const GRAPH_OWN_SHARE_CONTRACT_VERSION = 'brainbase.graph-own-share.v1';
export const GRAPH_OWN_SHARE_LABEL = '持ち込んだ記録';
export const GRAPH_OWN_OBJECTIVES_LABEL = '持ち込んだ目的';
/** Sends the local Graph (`graph:upgrade`) and lists what was sent (`graph:bundles`). */
export const GRAPH_OWN_SHARE_COMMANDS = Object.freeze(['brainbase graph:upgrade', 'brainbase graph:bundles']);
export const GRAPH_OWN_OBJECTIVE_LEDGER_COLUMNS = Object.freeze(['目的', '状態', '評価期間', '責任を持つ人', '基準']);

const OWN_LEAD = '自分のBrainbaseから持ち込んだ最新の記録です。組織の記録とは別に、あなただけに表示されます。ここでは編集できません。';
const OBJECTIVES_LEAD = '自分のBrainbaseから持ち込んだ目的の定義です。組織には書き込まれず、あなただけの記録として残ります。ここでは編集できません。';
const PARTICIPATION = Object.freeze({ participates_in: '参加', accountable_for: '責任' });
const ADOPTION_LABELS = Object.freeze({ draft: '下書き', proposed: '提案中', approved: '承認済み', retired: '終了' });
const VISIBILITY_LABELS = Object.freeze({ private: '本人だけ', project: 'プロジェクト', organization: '組織', public: '公開' });
const INVALID = Object.freeze({ state: 'invalid', reason: '応答の形式が不正です' });
/** The scope a local single-owner host reads under when it names none. */
export const GRAPH_OWN_SHARE_LOCAL_SCOPE = Object.freeze({ orgId: null, personId: 'owner', sessionEpoch: 'local' });
const INVALIDATED_NOTICES = Object.freeze({
  'session-invalidated': Object.freeze({ state: 'error', code: 'session_invalidated', reason: 'ログインの状態が変わったため、表示していた内容を消しました。もう一度読み込んでください。' }),
  'scope-invalidated': Object.freeze({ state: 'error', code: 'scope_invalidated', reason: '別の画面で表示の範囲が変わったため、表示していた内容を消しました。もう一度読み込んでください。' }),
});

/**
 * The read cache of one own section (the records' search, or the objectives) for one
 * scope, for a host that keeps it across `destroy()` and disposes it when the
 * organization or the session changes.
 */
export function createOwnShareSurface(scope = GRAPH_OWN_SHARE_LOCAL_SCOPE, { window: host } = {}) {
  return createSurfaceCache(scope, { window: host });
}

function ownSurfaceFor(doc, { scope, surface, surfaceWindow }) {
  if (surface) return { cache: surface, owns: false };
  const host = surfaceWindow ?? (typeof doc?.defaultView?.addEventListener === 'function' ? doc.defaultView : undefined);
  return { cache: createOwnShareSurface(scope, { window: host }), owns: true };
}

/** A read that did not answer: an error or a malformed answer (not_handed_over is an answer). */
function isFailedRead(result) {
  return result?.state === 'error' || result?.state === 'invalid';
}

/** Settles one read in its cache; a 401/403 ends the session for the whole scope (INV-1). */
function settleOwnRead(cache, requestGen, result) {
  if (isFailedRead(result)) {
    if (result.status === 401 || result.status === 403) {
      cache.invalidate({ type: 'session-invalidated' });
      return false;
    }
    return cache.fail(requestGen, result);
  }
  return cache.accept(requestGen, { data: result, isComplete: true });
}

/** The own section's read as drawn: a complete answer, else its failure; never old records after a failure. */
function ownReadFrom(snapshot) {
  if (snapshot.isComplete && ['ready', 'revalidating'].includes(snapshot.state)) return snapshot.data;
  if (['error', 'stale_error'].includes(snapshot.state)) return snapshot.error ?? INVALID;
  return null;
}

/** A record still being read shows the common drawer skeleton; any other state its notice. */
function ownDetailNotice(doc, detail, onRetry, ariaLabel) {
  const read = detail ?? { state: 'loading' };
  if (read.state === 'loading') return workspaceSkeleton(doc, { variant: 'drawer', count: 1, ariaLabel });
  return graphStateNotice(doc, read, { onRetry });
}

function ownSkeleton(doc, readState, ariaLabel) {
  return readState?.state === 'loading' ? workspaceSkeleton(doc, { variant: 'rows', count: 4, ariaLabel }) : null;
}

/**
 * The host's owner-private source, or null without one: a read-only client
 * for `basePath` (with the part's fetcher unless the option has its own) and
 * the section label.
 */
export function graphOwnShareSource(option, { fetcher } = {}) {
  if (!isRecord(option) || !textOrNull(option.basePath)) return null;
  return Object.freeze({
    client: readOnlyGraphClient(createGraphClient({ fetcher: option.fetcher ?? fetcher, basePath: option.basePath })),
    label: textOrNull(option.label) ?? GRAPH_OWN_SHARE_LABEL,
  });
}

/** What the owner sent, in words: when it was sent.  The snapshot ID and digest are in ownShareHandoverRows. */
export function ownShareHandoverText(handover) {
  if (!isRecord(handover) || !textOrNull(handover.graphId)) return null;
  return `${formatDateTime(handover.createdAt)} に自分のBrainbaseから持ち込み`;
}

/** The snapshot ID, where it is kept and its digest, for the record details only. */
export function ownShareHandoverRows(handover) {
  if (!isRecord(handover) || !textOrNull(handover.graphId)) return null;
  return [
    ['持ち込みのID', handover.graphId],
    ['置き場所', textOrNull(handover.projectCode)],
    ['照合用のコード', textOrNull(handover.digest) ?? '未確認'],
  ];
}

function handoverDetails(doc, handover) {
  const rows = ownShareHandoverRows(handover);
  return rows ? recordDetails(doc, rows) : null;
}

/**
 * A read state of the own section as a notice, or null when the payload should
 * be drawn.  Not handed over yet shows the commands that send it; a failure is
 * never shown as zero items.
 */
export function ownShareStateNotice(doc, readState, { onRetry, loadingText } = {}) {
  if (readState?.state === 'not_handed_over') {
    const body = makeElement(doc, 'div', { className: 'bb-graph-notice-body' });
    body.append(
      makeElement(doc, 'p', { text: 'まだ何も持ち込まれていません。自分のBrainbaseで次のコマンドを実行すると、そこの記録をここへ持ち込めます。持ち込んだ記録は、あなたにだけ見えます。実行前に、接続先の設定（BRAINBASE_ORGANIZATION_URL・_TOKEN・_PROJECT・_GRAPH_ID）が要ります。2つ目のコマンドで、持ち込んだ記録を確かめられます。' }),
      graphCommandList(doc, GRAPH_OWN_SHARE_COMMANDS),
    );
    return workspaceNotice(doc, { label: 'まだ何も持ち込まれていません', text: body, tone: 'info', role: 'status' });
  }
  return graphStateNotice(doc, readState, { onRetry, loadingText });
}

/** The section that holds everything of the owner's own share; never part of the host's ledgers. */
export function ownShareSection(doc, { label, lead = OWN_LEAD, handover, children = [], className = '' } = {}) {
  const section = makeElement(doc, 'section', {
    className: `bb-graph-own${className ? ` ${className}` : ''}`,
    attrs: { 'aria-label': label, 'data-contract-version': GRAPH_OWN_SHARE_CONTRACT_VERSION, 'data-authority': 'owner_private' },
  });
  section.append(workspaceSectionTitle(doc, { title: label, lead }));
  const facts = makeElement(doc, 'p', { className: 'bb-graph-own-facts' });
  facts.append(badge(doc, '読み取りのみ', 'muted'));
  const sent = ownShareHandoverText(handover);
  if (sent) facts.append(makeElement(doc, 'span', { text: sent }));
  section.append(facts);
  const sentDetails = handoverDetails(doc, handover);
  if (sentDetails) section.append(sentDetails);
  for (const child of children) if (child) section.append(child);
  return section;
}

function closeButton(doc, onClose) {
  return typeof onClose === 'function' ? button(doc, '閉じる', () => onClose(), { className: 'bb-graph-link bb-graph-own-close' }) : null;
}

function relationItem(doc, edge, asOf, { onOpen, participation = false } = {}) {
  const item = makeElement(doc, 'li', { className: `bb-graph-compact${edge.active ? '' : ' is-ended'}` });
  const head = makeElement(doc, 'div', { className: 'bb-graph-compact-head' });
  const name = typeof onOpen === 'function'
    ? button(doc, edge.counterpart.name, () => onOpen(edge.counterpart.id), { className: 'bb-graph-link' })
    : makeElement(doc, 'strong', { className: 'bb-graph-compact-title', text: edge.counterpart.name });
  const labels = ownLabel(GRAPH_RELATION_LABELS, edge.relation);
  const how = participation ? ownLabel(PARTICIPATION, edge.relation) : null;
  head.append(
    badge(doc, how ?? relationLabel(edge.relation), edge.relation === 'accountable_for' ? 'accent' : ''),
    name,
    makeElement(doc, 'span', { text: how ? '' : labels ? (edge.direction === 'outgoing' ? labels.outgoing : labels.incoming) : '' }),
    activityBadge(doc, edge, asOf),
  );
  item.append(head, workspaceDefinition(doc, [
    ['役割', textOrNull(edge.role)],
    ...(textOrNull(edge.context) ? [['文脈', edge.context]] : []),
    ['有効期間', validityText(edge.validFrom, edge.validTo)],
  ]));
  item.append(recordDetails(doc, [['関係ID', edge.id], ['相手のID', edge.counterpart.id], ['出典ID', edge.provenance?.sourceId ?? null]]));
  return item;
}

function relationList(doc, edges, asOf, options) {
  const list = makeElement(doc, 'ul', { className: 'bb-graph-compact-list' });
  for (const edge of edges) list.append(relationItem(doc, edge, asOf, options));
  return list;
}

/** A selected project of the own share, below its ledger (not in the host's rail). */
export function ownProjectDetail(doc, detail, { onClose, onRetry } = {}) {
  const wrap = makeElement(doc, 'div', { className: 'bb-graph-own-detail', attrs: { 'aria-label': '選んだプロジェクト（持ち込んだ記録）' } });
  const project = detail?.state === 'ok' ? detail.payload.project : { name: detail?.id ?? '', id: detail?.id ?? '' };
  wrap.append(workspaceRailHead(doc, { kicker: '持ち込んだ記録・プロジェクト', title: project.name, sub: project.id }), closeButton(doc, onClose));
  if (detail?.state !== 'ok') {
    wrap.append(ownDetailNotice(doc, detail, onRetry, 'このプロジェクトを読み込み中'));
    return wrap;
  }
  const { payload } = detail;
  const principles = Array.isArray(project.decisionPrinciples) ? project.decisionPrinciples.filter((item) => textOrNull(item)) : [];
  wrap.append(workspaceRailBlock(doc, {
    title: '概要',
    content: workspaceDefinition(doc, [
      ['状態', textOrNull(project.status)],
      ['目的', textOrNull(project.goal)],
      ['判断の原則', principles.length > 0 ? principles.join('、') : null],
      ['有効期間', validityText(project.validFrom, project.validTo)],
    ]),
  }));
  wrap.append(workspaceRailBlock(doc, {
    title: '関係者',
    content: payload.participants.length === 0
      ? makeElement(doc, 'p', { className: 'bb-graph-empty', text: '持ち込んだ記録には、このプロジェクトの関係者の情報がありません。' })
      : relationList(doc, payload.participants, payload.asOf, { participation: true }),
  }));
  const relations = Array.isArray(payload.relations) ? payload.relations : [];
  if (relations.length > 0) wrap.append(workspaceRailBlock(doc, { title: 'そのほかの関係', content: relationList(doc, relations, payload.asOf) }));
  return wrap;
}

function decisionRecordBlock(doc, entity, record) {
  if (entity.type !== 'decision' || record === undefined) return null;
  if (record === null) {
    return workspaceRailBlock(doc, { title: '判断根拠', content: makeElement(doc, 'p', { className: 'bb-graph-empty', text: '持ち込んだ記録には、この判断の理由の情報がありません。' }) });
  }
  return workspaceRailBlock(doc, {
    title: '判断根拠',
    content: workspaceDefinition(doc, [
      ['判断', textOrNull(record.decision)],
      ['理由', textOrNull(record.rationale)],
      ['論点', textOrNull(record.topic)],
      ['有効になった日', formatDay(record.effectiveAt)],
      ...(Array.isArray(record.supersedes) && record.supersedes.length > 0 ? [['置き換えた判断', record.supersedes.join('、')]] : []),
    ]),
  });
}

/** A selected record of the own share, below its results (not in the host's rail). */
export function ownEntityDetail(doc, detail, { onClose, onRetry, onOpen, copy = {} } = {}) {
  const wrap = makeElement(doc, 'div', { className: 'bb-graph-own-detail', attrs: { 'aria-label': '選んだ記録（持ち込んだ記録）' } });
  const loaded = detail?.state === 'ok' ? detail.payload : null;
  const entity = loaded?.entity ?? detail?.pending ?? { id: detail?.id ?? '', name: detail?.id ?? '', type: null };
  wrap.append(workspaceRailHead(doc, { kicker: copy.kicker ? `${copy.kicker}・${entity.type ? typeLabel(entity.type) : '記録'}` : `持ち込んだ記録・${entity.type ? typeLabel(entity.type) : '記録'}`, title: entity.name, sub: entity.id }));
  const close = closeButton(doc, onClose);
  if (close) wrap.append(close);
  if (!loaded) {
    wrap.append(ownDetailNotice(doc, detail, onRetry, 'この記録を読み込み中'));
    return wrap;
  }
  wrap.append(workspaceRailBlock(doc, {
    title: '概要',
    content: workspaceDefinition(doc, [
      ['別名', entity.aliases.length > 0 ? entity.aliases.join('、') : null],
      ['要約', textOrNull(entity.summary)],
      ['有効期間', validityText(entity.validFrom, entity.validTo)],
      ...(entity.type === 'project' ? [['目的', textOrNull(entity.goal)], ['状態', textOrNull(entity.status)]] : []),
    ]),
  }));
  const decisionBlock = decisionRecordBlock(doc, entity, loaded.decisionRecord);
  if (decisionBlock) wrap.append(decisionBlock);
  for (const [key, title, empty] of [['outgoing', copy.outgoingTitle ?? 'この記録からのつながり', copy.outgoingEmpty ?? 'この記録からのつながりはありません。'], ['incoming', copy.incomingTitle ?? 'この記録へのつながり', copy.incomingEmpty ?? 'この記録へのつながりはありません。']]) {
    const edges = Array.isArray(loaded[key]) ? loaded[key] : [];
    wrap.append(workspaceRailBlock(doc, {
      title,
      content: edges.length === 0 ? makeElement(doc, 'p', { className: 'bb-graph-empty', text: empty }) : relationList(doc, edges, loaded.asOf, { onOpen }),
    }));
  }
  return wrap;
}

// ---------------------------------------------------------------------------
// 持ち込んだ記録 (on its own)

export const GRAPH_OWN_SHARE_LEDGER_COLUMNS = Object.freeze(['名前', '種類', '要約', '有効期間']);
export const GRAPH_OWN_SHARE_SEARCH_LIMIT = 50;
/**
 * The default lead of the standalone section: what the snapshot is, who sees
 * it, and that it becomes an organization record only once it is promoted.
 */
export const GRAPH_OWN_SHARE_VIEW_LEAD = '自分のBrainbaseから持ち込んだ最新の記録です（brainbase graph:upgrade）。組織の記録とは別に、あなただけに表示されます。ここでは編集できません。組織の記録に書き込むものを選びます。';

function isOwnEntity(value) {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string' && Array.isArray(value.aliases);
}

/**
 * Mounts 「持ち込んだ記録」 on its own: the owner's latest snapshot, searched
 * by name or alias on `{basePath}/search`, with a record opened below the list
 * from `{basePath}/entities/:id` (and a decision's judgment record).  Read-only.
 * A host places it where the owner takes records in (候補の確認, ledger D14),
 * next to the entry that promotes them to organization facts, never among the
 * organization's own records.
 *
 * @param {object} options
 * @param {Element} options.root Where the section is drawn.
 * @param {Document} [options.document]
 * @param {Function} [options.fetcher] `fetch`-compatible function.
 * @param {string} [options.basePath='/api/graph/own'] The host's owner-private routes.
 * @param {string} [options.label] The section label (default 持ち込んだ記録).
 * @param {string} [options.lead] Replaces the section lead.
 * @param {() => Date} [options.now] The owner's clock.
 * @param {boolean} [options.autoLoad=true] Runs the empty search on mount.
 * @param {'details-only'} [options.presentation] Opts into the shared drawer without a second list.
 * @param {Function} [options.onState] Reports original search read states in details-only presentation.
 * @param {{ orgId?: string | null, personId: string, sessionEpoch: string }} [options.scope] The scope of the reads.
 * @param {ReturnType<typeof createOwnShareSurface>} [options.surface] The search's read cache, kept by the host.
 * @param {Window} [options.surfaceWindow] Where cross-tab invalidation is heard.
 * @returns The controller: `state`, `surface`, `attached`, `render()`, `search(query?)`, `openEntity(id, options?)`,
 *   `closeDetail()`, `detach()`, `attach()`, `destroy()`.
 */
export function createOwnShareView({
  root,
  document: explicitDocument,
  fetcher,
  basePath = '/api/graph/own',
  label,
  lead = GRAPH_OWN_SHARE_VIEW_LEAD,
  now = () => new Date(),
  autoLoad = true,
  presentation,
  onState,
  detailCopy,
  scope = GRAPH_OWN_SHARE_LOCAL_SCOPE,
  surface,
  surfaceWindow,
} = {}) {
  if (!root) throw new TypeError('root is required');
  const doc = explicitDocument ?? globalThis.document;
  const source = graphOwnShareSource({ basePath, label }, { fetcher });
  const { cache, owns: ownsSurface } = ownSurfaceFor(doc, { scope, surface, surfaceWindow });
  const state = { query: '', applied: '', search: { state: 'loading' }, detail: null };
  let destroyed = false;
  let attachedView = true;
  let generation = 0;
  const detailsOnly = presentation === 'details-only';
  let detailGeneration = 0;
  let drawer = null;
  let detailOpener = null;

  function sameSnapshot(left, right) {
    return Boolean(textOrNull(left?.graphId) && textOrNull(left?.digest)
      && left.graphId === right?.graphId && left.digest === right?.digest);
  }

  function ensureDrawer() {
    if (drawer) return drawer;
    drawer = workspaceDetailDrawer(doc, {
      title: detailCopy?.title ?? '記録の詳細',
      opener: () => typeof detailOpener === 'function' ? detailOpener() : detailOpener,
      onClose: () => { state.detail = null; detailGeneration += 1; },
    });
    drawer.dialog.className += ' bb-graph-own-drawer';
    return drawer;
  }

  function renderDrawer() {
    if (!state.detail) return;
    ensureDrawer().setContent(ownEntityDetail(doc, state.detail, {
      onRetry: () => controller.openEntity(state.detail?.id, { expectedHandover: state.detail?.expectedHandover }),
      onOpen: id => controller.openEntity(id, { expectedHandover: state.detail?.expectedHandover }),
      copy: detailCopy,
    }));
  }

  function searchForm() {
    const form = makeElement(doc, 'form', { className: 'bb-graph-form bb-graph-own-search', attrs: { role: 'search', novalidate: true } });
    form.addEventListener('submit', (event) => {
      event?.preventDefault?.();
      return controller.search();
    });
    const wrap = makeElement(doc, 'div', { className: 'bb-graph-field' });
    const input = makeElement(doc, 'input', { attrs: { id: 'bb-graph-own-q', name: 'q', type: 'search', maxlength: 200, placeholder: '例: 田中' } });
    input.value = state.query;
    const update = (event) => { state.query = event?.target?.value ?? input.value; };
    input.addEventListener('input', update);
    input.addEventListener('change', update);
    wrap.append(makeElement(doc, 'label', { text: '名前・別名', attrs: { for: 'bb-graph-own-q' } }), input);
    form.append(wrap, makeElement(doc, 'button', { className: 'bb-ws-button', text: '名前・別名で探す', attrs: { type: 'submit' } }));
    return form;
  }

  // Sign-out, 401/403 or an organization switch (here or in another tab) clears the records
  // and closes an open one (INV-1).
  let stopInvalidation = () => {};
  function watchInvalidation() {
    stopInvalidation = cache.onInvalidate((event) => {
      if (destroyed) return;
      generation++;
      detailGeneration++;
      state.search = INVALIDATED_NOTICES[event?.type] ?? INVALIDATED_NOTICES['scope-invalidated'];
      if (detailsOnly && state.detail) {
        controller.closeDetail({ restoreFocus: false, immediate: true });
        drawer?.setContent();
      }
      state.detail = null;
      watchInvalidation();
      controller.render();
      if (detailsOnly) onState?.(state.search);
    });
  }
  watchInvalidation();
  // A host that kept the cache shows the last complete search at once (a revisit).
  const seeded = ownReadFrom(cache.read());
  if (seeded?.result) {
    state.search = seeded.result;
    state.query = state.applied = seeded.applied;
  }

  function body() {
    const skeleton = ownSkeleton(doc, state.search, '持ち込んだ記録を読み込み中');
    if (skeleton) return { children: [skeleton], handover: null };
    const notice = ownShareStateNotice(doc, state.search, { onRetry: () => controller.search() });
    if (notice) return { children: [notice], handover: null };
    const { payload } = state.search;
    const asOf = payload.query?.asOf ?? now().toISOString();
    const children = [searchForm()];
    if (payload.graphEmpty === true) {
      children.push(makeElement(doc, 'p', { className: 'bb-graph-empty', text: '持ち込んだ記録はありません。' }));
      return { children, handover: payload.handover };
    }
    children.push(makeElement(doc, 'p', {
      className: 'bb-graph-own-caption',
      text: `持ち込んだ記録 ${Number.isInteger(payload.total) ? `${payload.total}件` : `${payload.results.length}件を表示`}${payload.truncated ? `（うち${payload.results.length}件を表示）` : ''}`,
    }));
    children.push(workspaceLedger(doc, {
      className: 'bb-graph-entity-ledger bb-graph-own-ledger',
      ariaLabel: `${source.label}の一覧`,
      columns: GRAPH_OWN_SHARE_LEDGER_COLUMNS,
      empty: '条件に合う記録は、持ち込んだ記録の中にありません。',
      rows: payload.results.map((entity) => ({
        key: entity.id,
        selected: entity.id === state.detail?.id,
        className: entity.active === false ? 'is-ended' : '',
        onSelect: (id) => { void controller.openEntity(id); },
        cells: [
          { primary: entity.name, secondary: entity.id },
          typeLabel(entity.type),
          textOrNull(entity.summary) ?? { text: '要約なし', className: 'is-unresolved' },
          validityLabel(entity, asOf),
        ],
      })),
    }));
    if (state.detail) {
      children.push(ownEntityDetail(doc, state.detail, {
        onClose: () => controller.openEntity(null),
        onRetry: () => controller.openEntity(state.detail.id),
        onOpen: (id) => controller.openEntity(id),
      }));
    }
    return { children, handover: payload.handover };
  }

  const controller = {
    get state() { return state; },
    get surface() { return cache; },
    get attached() { return attachedView; },
    render() {
      if (destroyed || !attachedView) return controller;
      if (detailsOnly) { renderDrawer(); return controller; }
      const { children, handover } = body();
      root.replaceChildren(ownShareSection(doc, { label: source.label, lead, handover, children, className: 'bb-graph-own-view' }));
      return controller;
    },
    /** Searches the snapshot (the whole snapshot for an empty query); an open record stays while it is listed. */
    async search(query = state.query) {
      if (destroyed) return state.search;
      const requestGeneration = ++generation;
      state.query = String(query ?? '');
      state.applied = state.query.trim();
      const applied = state.applied;
      // The same search read before shows at once while it is read again (revalidating);
      // another search shows the skeleton.
      const previous = cache.read();
      const cachedSame = previous.isComplete && previous.data?.applied === applied;
      const requestGen = cache.begin();
      if (!(cachedSame && state.search.state === 'ok')) {
        state.search = { state: 'loading' };
        controller.render();
        if (detailsOnly) onState?.(state.search);
      }
      if (destroyed || requestGeneration !== generation) return state.search;
      const answer = await source.client.read('/search', { q: applied, limit: GRAPH_OWN_SHARE_SEARCH_LIMIT });
      // An empty answer is an answer here: the host confirms the whole snapshot was searched.
      const result = answer.state === 'ok' && !(Array.isArray(answer.payload?.results) && answer.payload.results.every(isOwnEntity)) ? INVALID : answer;
      // A 401/403 ends the session even after detach(), a newer search or destroy() (INV-1).
      if (isFailedRead(result) && (result.status === 401 || result.status === 403)) {
        settleOwnRead(cache, requestGen, result);
        return state.search;
      }
      if (destroyed || requestGeneration !== generation) return state.search;
      // A newer search or leaving the screen superseded this read: it is dropped (INV-4).
      if (!settleOwnRead(cache, requestGen, isFailedRead(result) ? result : { applied, result })) return state.search;
      state.search = isFailedRead(result) ? result : ownReadFrom(cache.read())?.result ?? INVALID;
      const openId = state.detail?.id;
      if (!detailsOnly && openId && !(state.search.state === 'ok' && state.search.payload.results.some((entity) => entity.id === openId))) state.detail = null;
      if (detailsOnly && state.detail && (state.search.state !== 'ok' || !sameSnapshot(state.detail.expectedHandover, state.search.payload.handover))) {
        controller.closeDetail({ restoreFocus: false, immediate: true });
        drawer?.setContent();
      }
      controller.render();
      if (detailsOnly) onState?.(state.search);
      return state.search;
    },
    /** Opens (or with null closes) a record of the snapshot below the list. */
    async openEntity(id, { opener, expectedHandover } = {}) {
      if (destroyed) return null;
      const target = textOrNull(id);
      if (!target) {
        if (detailsOnly) { controller.closeDetail(); return null; }
        state.detail = null;
        controller.render();
        return null;
      }
      const requestGeneration = detailsOnly ? ++detailGeneration : null;
      const expected = detailsOnly ? expectedHandover ?? (state.search.state === 'ok' ? state.search.payload.handover : null) : null;
      const expectedIdentity = expected && { graphId: textOrNull(expected.graphId), digest: textOrNull(expected.digest) };
      if (detailsOnly) {
        if (opener !== undefined) detailOpener = opener;
        else if (!drawer?.dialog.open) detailOpener = doc.activeElement;
      }
      const listed = state.search.state === 'ok' && (!detailsOnly || sameSnapshot(state.search.payload.handover, expectedIdentity)) ? state.search.payload.results.find((entity) => entity.id === target) : null;
      const pending = listed ?? (state.detail?.state === 'ok' && (!detailsOnly || sameSnapshot(state.detail.payload.handover, expectedIdentity)) ? [...state.detail.payload.outgoing, ...state.detail.payload.incoming]
        .map((edge) => edge.counterpart).find((counterpart) => counterpart.id === target) : null) ?? null;
      state.detail = { id: target, state: 'loading', pending: pending ? { id: target, name: pending.name, type: pending.type } : null, ...(detailsOnly ? { expectedHandover: expectedIdentity } : {}) };
      controller.render();
      if (detailsOnly) ensureDrawer().open();
      const result = await source.client.read(`/entities/${encodeURIComponent(target)}`);
      // A 401/403 on a record ends the session just as one on the list does: the cached list goes too,
      // even after detach(), switching records or destroy() with a host-held surface (INV-1).
      if (result.state === 'error' && (result.status === 401 || result.status === 403)) {
        cache.invalidate({ type: 'session-invalidated' });
        return state.detail;
      }
      if (destroyed || state.detail?.id !== target || detailsOnly && requestGeneration !== detailGeneration) return state.detail;
      const base = { id: target, pending: state.detail.pending, ...(detailsOnly ? { expectedHandover: expectedIdentity } : {}) };
      if (result.state === 'error' && result.status === 404) state.detail = { ...base, state: 'not_found', reason: 'この記録は、持ち込んだ記録の中に見つかりません。' };
      else if (result.state !== 'ok') state.detail = { ...base, ...result };
      else if (!isOwnEntity(result.payload?.entity) || !Array.isArray(result.payload.outgoing) || !Array.isArray(result.payload.incoming) || detailsOnly && result.payload.entity.id !== target) state.detail = { ...base, ...INVALID };
      else if (detailsOnly && (!sameSnapshot(expectedIdentity, result.payload.handover) || state.search.state === 'ok' && !sameSnapshot(state.search.payload.handover, expectedIdentity))) state.detail = { ...base, state: 'unknown' };
      else state.detail = { ...base, state: 'ok', payload: result.payload };
      controller.render();
      return state.detail;
    },
    closeDetail(options) { if (!detailsOnly) return controller.openEntity(null); state.detail = null; detailGeneration++; drawer?.close(options); },
    /** Leaves the screen without forgetting it: reads in flight cannot redraw or reopen it (INV-4). */
    detach() {
      if (destroyed || !attachedView) return;
      attachedView = false;
      generation++;
      detailGeneration++;
      cache.supersede();
      state.detail = null;
      drawer?.dispose(); drawer = null;
      root.replaceChildren();
    },
    /** Comes back: the last complete search shows at once, then is read again behind it. */
    attach({ revalidate = true } = {}) {
      if (destroyed || attachedView) return;
      attachedView = true;
      const cached = ownReadFrom(cache.read());
      if (cached) {
        state.search = cached.result ?? cached;
        if (cached.applied !== undefined) state.query = state.applied = cached.applied;
      }
      controller.render();
      if (detailsOnly && cached) onState?.(state.search);
      if (revalidate) void controller.search(state.applied);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true; generation++; detailGeneration++; drawer?.dispose(); drawer = null; root.replaceChildren();
      stopInvalidation();
      if (ownsSurface) cache.dispose();
    },
  };
  controller.render();
  if (autoLoad) void controller.search('');
  return controller;
}

// ---------------------------------------------------------------------------
// 持ち込んだ目的

function isObjectiveView(value) {
  return isRecord(value) && typeof value.id === 'string' && typeof value.meaning === 'string'
    && Array.isArray(value.criteria) && Array.isArray(value.beneficiaries);
}

export function normalizeOwnObjectives(result) {
  if (result?.state !== 'ok') return result ?? INVALID;
  const payload = result.payload;
  if (!Array.isArray(payload.objectives) || !payload.objectives.every(isObjectiveView)) return INVALID;
  if (payload.objectives.length === 0 && payload.absenceConfirmed !== true) return { state: 'unknown' };
  return { state: 'ok', payload };
}

function personText(person) {
  return person ? textOrNull(person.name) ?? person.id : null;
}

function criterionText(criterion) {
  const variable = textOrNull(criterion.variable?.meaning) ?? '名前の記録がない変数';
  if (criterion.target === null || criterion.target === undefined) return `${variable}（目標値なし）`;
  const value = `${String(criterion.target)}${textOrNull(criterion.variable?.unit) ? ` ${criterion.variable.unit}` : ''}`;
  if (criterion.operator === 'at_least') return `${variable}: ${value}以上`;
  if (criterion.operator === 'at_most') return `${variable}: ${value}以下`;
  return `${variable}: ${value}`;
}

function periodText(period) {
  return `${formatDay(period?.from) ?? '開始日不明'} 〜 ${formatDay(period?.until) ?? '終了日不明'}`;
}

/**
 * Mounts 「持ち込んだ目的」: the objectives of the owner's latest
 * snapshot, read-only, from `GET {basePath}/objectives`.
 *
 * @param {object} options
 * @param {Element} options.root Where the section is drawn.
 * @param {Document} [options.document]
 * @param {Function} [options.fetcher] `fetch`-compatible function.
 * @param {string} [options.basePath='/api/graph/own'] The host's owner-private routes.
 * @param {string} [options.label] The section label (default 持ち込んだ目的).
 * @param {boolean} [options.autoLoad=true]
 * @param {{ orgId?: string | null, personId: string, sessionEpoch: string }} [options.scope] The scope of the read.
 * @param {ReturnType<typeof createOwnShareSurface>} [options.surface] The objectives' read cache, kept by the host.
 * @param {Window} [options.surfaceWindow] Where cross-tab invalidation is heard.
 * @returns The controller: `state`, `surface`, `attached`, `render()`, `load()`, `select(id)`, `detach()`, `attach()`, `destroy()`.
 */
export function createOwnObjectivesView({
  root,
  document: explicitDocument,
  fetcher,
  basePath = '/api/graph/own',
  label = GRAPH_OWN_OBJECTIVES_LABEL,
  autoLoad = true,
  compact = false,
  onState,
  onNotice,
  scope = GRAPH_OWN_SHARE_LOCAL_SCOPE,
  surface,
  surfaceWindow,
} = {}) {
  if (!root) throw new TypeError('root is required');
  const doc = explicitDocument ?? globalThis.document;
  const source = graphOwnShareSource({ basePath, label }, { fetcher });
  const { cache, owns: ownsSurface } = ownSurfaceFor(doc, { scope, surface, surfaceWindow });
  const state = { list: { state: 'loading' }, selectedId: null };
  let destroyed = false, generation = 0, attachedView = true;

  // Sign-out, 401/403 or an organization switch (here or in another tab) clears the objectives (INV-1).
  let stopInvalidation = () => {};
  function watchInvalidation() {
    stopInvalidation = cache.onInvalidate((event) => {
      if (destroyed) return;
      generation++;
      state.list = INVALIDATED_NOTICES[event?.type] ?? INVALIDATED_NOTICES['scope-invalidated'];
      state.selectedId = null;
      watchInvalidation();
      controller.render();
    });
  }
  watchInvalidation();
  const seededList = ownReadFrom(cache.read());
  if (seededList && !isFailedRead(seededList)) state.list = seededList;

  function detail(objective) {
    const wrap = makeElement(doc, 'div', { className: 'bb-graph-own-detail', attrs: { 'aria-label': '選んだ目的（持ち込んだ記録）' } });
    wrap.append(
      workspaceRailHead(doc, { kicker: '持ち込んだ記録・目的', title: objective.meaning }),
      closeButton(doc, () => controller.select(null)),
    );
    const criteria = makeElement(doc, 'ul', { className: 'bb-graph-plain-list' });
    for (const criterion of objective.criteria) criteria.append(makeElement(doc, 'li', { text: criterionText(criterion) }));
    wrap.append(workspaceRailBlock(doc, {
      title: '概要',
      content: [
        workspaceDefinition(doc, [
          ['目指す状態', textOrNull(objective.desiredState)],
          ['評価基準', objective.criteria.length > 0 ? criteria : null],
          ['評価期間', periodText(objective.evaluationPeriod)],
          ['責任を持つ人', personText(objective.accountable)],
          ['受益者', objective.beneficiaries.length > 0 ? objective.beneficiaries.map(personText).join('、') : null],
          ['状態', ownLabel(ADOPTION_LABELS, objective.adoptionState) ?? textOrNull(objective.adoptionState)],
          ['公開範囲（自分のBrainbaseでの設定）', ownLabel(VISIBILITY_LABELS, objective.visibility) ?? textOrNull(objective.visibility)],
        ]),
        recordDetails(doc, [
          ['目的ID', objective.id],
          ['版', objective.revision],
          ['基準変数のID', objective.criteria.map((criterion) => textOrNull(criterion.variable?.id)).filter(Boolean).join('、') || null],
        ]),
      ],
    }));
    return wrap;
  }

  function body() {
    const skeleton = ownSkeleton(doc, state.list, '持ち込んだ目的を読み込み中');
    if (skeleton) return [skeleton];
    const notice = ownShareStateNotice(doc, state.list, { onRetry: () => controller.load() });
    if (notice) {
      if (compact && state.list.state !== 'loading' && state.list.state !== 'not_handed_over') {
        onNotice?.({ title: label, message: `${state.list.reason ?? '持ち込んだ目的を取得できません。'} 0件ではありません。`, onRetry: () => controller.load() });
        return [makeElement(doc, 'p', { className: 'bb-ws-inline-error', text: '取得できません' })];
      }
      if (compact && state.list.state === 'not_handed_over') {
        const guide = makeElement(doc, 'details'); guide.append(makeElement(doc, 'summary', { text: '持ち込むための案内' }), notice);
        return [makeElement(doc, 'p', { text: '目的はまだ持ち込まれていません。' }), guide];
      }
      return [notice];
    }
    const { payload } = state.list;
    if (payload.objectives.length === 0) {
      return [makeElement(doc, 'p', { className: 'bb-graph-empty', text: payload.foundation === 'none' ? '持ち込んだ記録には、目的の定義がありません。' : '持ち込んだ記録には、目的がありません。' })];
    }
    const children = [workspaceLedger(doc, {
      className: 'bb-graph-own-ledger bb-graph-own-objective-ledger',
      ariaLabel: `${label}の一覧`,
      columns: GRAPH_OWN_OBJECTIVE_LEDGER_COLUMNS,
      rows: payload.objectives.map((objective) => ({
        key: objective.id,
        selected: objective.id === state.selectedId,
        onSelect: (id) => controller.select(id),
        cells: [
          { primary: objective.meaning },
          ownLabel(ADOPTION_LABELS, objective.adoptionState) ?? String(objective.adoptionState ?? ''),
          periodText(objective.evaluationPeriod),
          personText(objective.accountable) ?? { text: '未登録', className: 'is-unresolved' },
          objective.criteria.length > 0 ? `${objective.criteria.length}件` : { text: 'なし', className: 'is-unresolved' },
        ],
      })),
    })];
    const selected = payload.objectives.find((objective) => objective.id === state.selectedId);
    if (selected) children.push(detail(selected));
    return children;
  }

  const controller = {
    get state() { return state; },
    get surface() { return cache; },
    get attached() { return attachedView; },
    render() {
      if (destroyed || !attachedView) return controller;
      const handover = state.list.state === 'ok' ? state.list.payload.handover : null;
      if (compact) {
        const facts = makeElement(doc, 'p', { className: 'bb-graph-own-facts', text: '読み取りのみ' });
        const refs = makeElement(doc, 'details');
        refs.append(makeElement(doc, 'summary', { text: '出典' }), makeElement(doc, 'p', { text: ownShareHandoverText(handover) ?? (state.list.state === 'not_handed_over' ? 'まだ何も持ち込まれていません。' : '出典は確認できません。') }), handoverDetails(doc, handover));
        root.replaceChildren(facts, ...body(), refs);
      }
      else root.replaceChildren(ownShareSection(doc, { label: source.label, lead: OBJECTIVES_LEAD, handover, children: body(), className: 'bb-graph-own-objectives' }));
      onState?.(state.list);
      return controller;
    },
    async load() {
      if (destroyed) return state.list;
      const requestGeneration = ++generation;
      // Objectives read before show at once while they are read again (revalidating).
      const requestGen = cache.begin();
      if (state.list.state !== 'ok') {
        state.list = { state: 'loading' };
        controller.render();
      }
      const result = normalizeOwnObjectives(await source.client.read('/objectives'));
      // A 401/403 ends the session even after detach(), a newer read or destroy() (INV-1).
      if (isFailedRead(result) && (result.status === 401 || result.status === 403)) {
        settleOwnRead(cache, requestGen, result);
        return state.list;
      }
      if (destroyed || requestGeneration !== generation) return state.list;
      // A newer read or leaving the screen superseded this one: it is dropped (INV-4).
      if (!settleOwnRead(cache, requestGen, result)) return state.list;
      state.list = ownReadFrom(cache.read()) ?? INVALID;
      if (state.list.state !== 'ok' || !state.list.payload.objectives.some((objective) => objective.id === state.selectedId)) state.selectedId = null;
      controller.render();
      return state.list;
    },
    /** Leaves the screen without forgetting it: a read in flight cannot redraw it (INV-4). */
    detach() {
      if (destroyed || !attachedView) return;
      attachedView = false;
      generation++;
      cache.supersede();
      root.replaceChildren();
    },
    /** Comes back: the last complete read shows at once, then is read again behind it. */
    attach({ revalidate = true } = {}) {
      if (destroyed || attachedView) return;
      attachedView = true;
      const cached = ownReadFrom(cache.read());
      if (cached) state.list = cached;
      controller.render();
      if (revalidate) void controller.load();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true; generation++; root.replaceChildren();
      stopInvalidation();
      if (ownsSurface) cache.dispose();
    },
    select(id) {
      state.selectedId = textOrNull(id);
      return controller.render();
    },
  };
  controller.render();
  if (autoLoad) void controller.load();
  return controller;
}
