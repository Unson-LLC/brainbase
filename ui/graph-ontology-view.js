/*
 * 「情報の種類とつながり方」: the rules of the Graph (its ontology) — which
 * kinds of record it can hold and how records may be connected.  These are
 * definitions, not records; the records are in 「情報と関係」.
 *
 * Seeing and proposing changes to the definitions is infrequent management
 * work, so a host places this part under its settings (ledger D14, v5).  The
 * part reads `GET {base}/ontology` (see `graph-view-shared.js`) and draws
 * read-only ledgers:
 *
 * - every relation has a plain Japanese name; relations with the same name
 *   are one row with each of their start and end kinds (`groupRelationKinds`);
 *   relation ids appear only in the details;
 * - a count column is drawn only when the host counted something; a count the
 *   host could not finish is 未確認 or a lower bound, never zero (P9).
 *
 * The host injects the fetcher, base path and page context; this module keeps
 * no global state.
 *
 * The read goes through `ui/surface-cache.js` (stale-while-revalidate under the
 * scope `${orgId || 'personal'}:${personId}:${sessionEpoch}`).  Before the first
 * complete read the common `workspaceSkeleton` shows; a failed re-read keeps the
 * definitions with 最新ではありません (never as the latest).  A host that switches
 * screens calls `detach()` and `attach()`; `destroy()` is for good.  The screen
 * only reads: it has no write, so nothing here is optimistic.
 */

import {
  createGraphClient,
  facts,
  getDocument,
  graphPageContext,
  graphStateNotice,
  groupRelationKinds,
  isRecord,
  makeElement,
  ownLabel,
  readOnlyGraphClient,
  recordDetails,
  relationLabel,
  textOrNull,
  typeLabel,
  GRAPH_CORRECTION_FIELDS,
  GRAPH_ENTITY_TYPE_MEANINGS,
  GRAPH_RELATION_LABELS,
} from './graph-view-shared.js';
import {
  workspaceButton,
  workspaceLedger,
  workspaceNotice,
  workspacePageHeader,
  workspaceSectionTitle,
} from './workspace-kit.js';
import { workspaceSkeleton } from './workspace-kit.js?capability=workspace-skeleton-v1';
import { createSurfaceCache } from './surface-cache.js';

export const GRAPH_ONTOLOGY_VIEW_CONTRACT_VERSION = 'brainbase.graph-ontology-view.v1';
export const GRAPH_ONTOLOGY_TITLE = '情報の種類とつながり方';

const INVALID = Object.freeze({ state: 'invalid', reason: '応答の形式が不正です' });
/** The scope a local single-owner host reads under when it names none. */
export const GRAPH_ONTOLOGY_LOCAL_SCOPE = Object.freeze({ orgId: null, personId: 'owner', sessionEpoch: 'local' });
const STALE_TEXT = '最新の内容を読み込めませんでした。表示しているのは前回読み込んだ内容で、最新ではありません。';
const INVALIDATED_NOTICES = Object.freeze({
  'session-invalidated': Object.freeze({ state: 'error', code: 'session_invalidated', reason: 'ログインの状態が変わったため、表示していた内容を消しました。もう一度読み込んでください。' }),
  'scope-invalidated': Object.freeze({ state: 'error', code: 'scope_invalidated', reason: '別の画面で表示の範囲が変わったため、表示していた内容を消しました。もう一度読み込んでください。' }),
});

/**
 * The read cache of this screen for one scope.  A host that wants the definitions shown at
 * once after `destroy()` keeps it and passes it as `surface`, then disposes it when the
 * organization or the session changes.
 */
export function createGraphOntologySurface(scope = GRAPH_ONTOLOGY_LOCAL_SCOPE, { window: host } = {}) {
  return createSurfaceCache(scope, { window: host });
}

/** A read that did not answer the ontology: kept apart from the last complete one. */
function isFailedRead(result) {
  return result?.state === 'error' || result?.state === 'invalid';
}

// A host that could not finish counting sends null (with countStatus
// 'unknown', or 'at_least' plus atLeast) rather than a number it cannot vouch for.
function isCount(value) {
  return value === null || value === undefined || Number.isInteger(value);
}

/** The `/ontology` answer is `ok` when its kinds and relations are well formed. */
export function normalizeOntology(result) {
  if (result?.state !== 'ok') return result ?? INVALID;
  const payload = result.payload;
  const entityTypesOk = Array.isArray(payload.entityTypes) && payload.entityTypes.every((item) => isRecord(item)
    && typeof item.id === 'string' && isCount(item.count));
  const relationsOk = Array.isArray(payload.relations) && payload.relations.every((item) => isRecord(item)
    && typeof item.id === 'string' && typeof item.from === 'string' && typeof item.to === 'string'
    && isCount(item.count) && isCount(item.activeCount));
  if (!entityTypesOk || !relationsOk || !isRecord(payload.ontology)) return INVALID;
  return { state: 'ok', payload };
}

/** Whether the host counted anything in these rows; without a count the column is not drawn. */
function anyCounted(items) {
  return items.some((item) => Number.isInteger(item.count) || (item.countStatus === 'at_least' && Number.isInteger(item.atLeast)));
}

function countText(item) {
  if (Number.isInteger(item.count)) {
    return Number.isInteger(item.activeCount) ? `${item.count}件（うち有効 ${item.activeCount}件）` : `${item.count}件`;
  }
  if (item.countStatus === 'at_least' && Number.isInteger(item.atLeast)) return `${item.atLeast}件以上`;
  return { text: '未確認', className: 'is-unresolved' };
}

/** The plain names of the kinds a relation starts or ends at (`org・project`, or a list). */
function kindNames(single, list) {
  const ids = Array.isArray(list) && list.length > 0 ? list : String(single ?? '').split(/[・,]/u);
  return ids.map((id) => id.trim()).filter(Boolean).map(typeLabel).join('・');
}

/** One kind of a merged relation row, as a sentence: 組織 → アプリ・プロジェクト（を所有）. */
function kindSentence(item) {
  const phrase = ownLabel(GRAPH_RELATION_LABELS, item.id)?.outgoing;
  return `${kindNames(item.from, item.fromTypes)} → ${kindNames(item.to, item.toTypes)}${phrase ? `（${phrase}）` : ''}`;
}

function fieldNames(fields) {
  return (Array.isArray(fields) ? fields : []).map((field) => GRAPH_CORRECTION_FIELDS[field]?.label ?? field).join('・');
}

/** A type's meaning: the plain Japanese one for a local kind, otherwise what the host's answer says. */
function typeMeaning(item) {
  return ownLabel(GRAPH_ENTITY_TYPE_MEANINGS, item.id) ?? textOrNull(item.meaning) ?? '';
}

/**
 * Draws the definitions of an `ok` ontology state.
 *
 * @param {Document} doc
 * @param {{ payload: object }} ontologyState
 * @param {{ canCorrect?: boolean }} [options] With `canCorrect`, lists what the host lets 情報と関係 correct.
 * @returns {Element[]}
 */
export function renderOntologyDefinitions(doc, { payload }, { canCorrect = false } = {}) {
  const ontology = payload.ontology;
  const version = textOrNull(ontology.version);
  const currentVersion = textOrNull(ontology.currentVersion);
  const freshness = ontology.upToDate === false && currentVersion
    ? `最新ではありません。最新は ${currentVersion}`
    : ontology.upToDate === true && version ? '最新' : '最新性は未確認';
  const children = [makeElement(doc, 'p', { className: 'bb-go-caption', text: `定義の版 ${version ?? '未確認'}（${freshness}）` })];

  const types = payload.entityTypes;
  const typesCounted = anyCounted(types);
  children.push(workspaceSectionTitle(doc, { title: '情報の種類', lead: 'Graphに登録できる記録の種類です。' }));
  children.push(workspaceLedger(doc, {
    className: `bb-go-type-ledger${typesCounted ? ' is-counted' : ''}`,
    ariaLabel: '情報の種類',
    columns: typesCounted ? ['種類', '意味', '件数'] : ['種類', '意味'],
    rows: types.map((item) => ({
      key: item.id,
      cells: [typeLabel(item.id), typeMeaning(item), ...(typesCounted ? [countText(item)] : [])],
    })),
  }));
  if (!typesCounted && types.length > 0) {
    children.push(makeElement(doc, 'p', { className: 'bb-go-note', attrs: { role: 'status' }, text: 'このGraphでは、種類ごとの件数を数えていません。' }));
  }

  const rows = groupRelationKinds(payload.relations);
  const relationsCounted = anyCounted(payload.relations);
  children.push(workspaceSectionTitle(doc, { title: 'つながり方', lead: '記録どうしを、どの種類からどの種類へ、どんな意味でつなげるかの決まりです。同じ意味のつながりは1行にまとめています。' }));
  if (!relationsCounted && rows.length > 0) {
    children.push(makeElement(doc, 'p', { className: 'bb-go-note', attrs: { role: 'status' }, text: 'このGraphでは、つながりの件数を数えていません。' }));
  }
  children.push(workspaceLedger(doc, {
    className: `bb-go-relation-ledger${relationsCounted ? ' is-counted' : ''}`,
    ariaLabel: 'つながり方',
    columns: relationsCounted ? ['つながり', 'つながる種類', '意味', '件数'] : ['つながり', 'つながる種類', '意味'],
    rows: rows.map((row) => {
      const kinds = makeElement(doc, 'ul', { className: 'bb-go-kinds' });
      // Kinds that read the same (has_project and has_engagement, both project → project) are one line.
      for (const sentence of new Set(row.kinds.map(kindSentence))) kinds.append(makeElement(doc, 'li', { text: sentence }));
      const counted = row.kinds.filter((item) => Number.isInteger(item.count));
      const count = counted.length === row.kinds.length
        ? countText({
          count: counted.reduce((sum, item) => sum + item.count, 0),
          activeCount: counted.every((item) => Number.isInteger(item.activeCount)) ? counted.reduce((sum, item) => sum + item.activeCount, 0) : null,
        })
        : row.kinds.length === 1 ? countText(row.kinds[0]) : { text: '一部未確認', className: 'is-unresolved' };
      return {
        key: row.label,
        cells: [row.label, kinds, row.meanings.join('／'), ...(relationsCounted ? [count] : [])],
      };
    }),
  }));
  const ids = makeElement(doc, 'details', { className: 'bb-graph-audit' });
  ids.append(makeElement(doc, 'summary', { text: 'つながりのID' }), facts(doc, rows.map((row) => [row.label, row.kinds.map((item) => item.id).join('・')]), 'bb-graph-facts is-mono'));
  children.push(ids);

  const corrections = canCorrect && isRecord(payload.corrections) ? payload.corrections : null;
  if (corrections) {
    children.push(workspaceSectionTitle(doc, { title: '「情報と関係」で直せること' }));
    const list = makeElement(doc, 'ul', { className: 'bb-graph-plain-list' });
    list.append(
      makeElement(doc, 'li', { text: `記録: ${fieldNames(corrections.entityFields)}（プロジェクトは${fieldNames(corrections.projectFields)}も）` }),
      makeElement(doc, 'li', { text: `関係: ${fieldNames(corrections.edgeFields)}` }),
      makeElement(doc, 'li', { text: `新しく加えられる関係: ${(Array.isArray(corrections.newEdgeRelations) ? corrections.newEdgeRelations : []).map((id) => relationLabel(id)).join('・')}` }),
      makeElement(doc, 'li', { text: '記録と関係は削除しません。終わったものは終了日で表します。関係の種類や相手を変えるときは、今の関係を終えてから新しく加えます。' }),
    );
    children.push(list);
  }
  children.push(recordDetails(doc, [
    ['定義ID', textOrNull(ontology.id) ?? '未確認'],
    ['定義の版', version ?? '未確認'],
    ['release digest', textOrNull(ontology.releaseDigest) ?? '未確認'],
  ]));
  return children;
}

/**
 * Mounts 「情報の種類とつながり方」.
 *
 * @param {object} options
 * @param {Element} options.root Where the screen is drawn.
 * @param {{ crumbs?: string[], source?: string }} [options.page] Breadcrumb and source label of the page head.
 * @param {Document} [options.document]
 * @param {Function} [options.fetcher] `fetch`-compatible function for the Graph routes.
 * @param {string} [options.basePath='/api/graph'] Where the Graph routes are served.
 * @param {boolean} [options.canCorrect=false] Lists what 情報と関係 can correct (the host's answer says what).
 * @param {boolean} [options.autoLoad=true]
 * @param {{ orgId?: string | null, personId: string, sessionEpoch: string }} [options.scope] The scope of the read.
 * @param {ReturnType<typeof createGraphOntologySurface>} [options.surface] A read cache the host keeps across `destroy()`.
 * @param {Window} [options.surfaceWindow] Where cross-tab invalidation is heard.
 * @returns The controller: `state`, `surface`, `attached`, `render()`, `load()`, `detach()`, `attach()`, `destroy()`.
 */
export function createGraphOntologyView({
  root,
  page,
  document: explicitDocument,
  fetcher,
  basePath = '/api/graph',
  canCorrect = false,
  autoLoad = true,
  scope = GRAPH_ONTOLOGY_LOCAL_SCOPE,
  surface: hostSurface,
  surfaceWindow,
} = {}) {
  if (!root) throw new TypeError('root is required');
  const doc = getDocument(explicitDocument);
  const client = readOnlyGraphClient(createGraphClient({ fetcher, basePath }));
  const context = graphPageContext(page);
  const surfaceHost = surfaceWindow ?? (typeof doc?.defaultView?.addEventListener === 'function' ? doc.defaultView : undefined);
  const cache = hostSurface ?? createGraphOntologySurface(scope, { window: surfaceHost });
  const ownsSurface = !hostSurface;
  const state = { ontology: { state: 'loading' }, stale: null };
  let cleared = null;
  let attachedView = true;
  let disposed = false;

  /** The definitions as drawn, from the cache: only a complete read is drawn (INV-2, INV-3). */
  function onSnapshot(snapshot) {
    // The warning stays through a re-read and goes only with a complete success (INV-2).
    if (snapshot.state === 'stale_error') state.stale = snapshot.error ?? {};
    else if (!['revalidating', 'partial_streaming'].includes(snapshot.state)) state.stale = null;
    if (snapshot.isComplete && ['ready', 'revalidating', 'stale_error'].includes(snapshot.state)) state.ontology = snapshot.data;
    else if (snapshot.state === 'error') state.ontology = snapshot.error;
    else if (snapshot.state === 'empty' && cleared) state.ontology = cleared;
    else state.ontology = { state: 'loading' };
    controller.render();
  }

  // Sign-out, 401/403 or an organization switch (here or in another tab) clears what is shown (INV-1).
  let stopInvalidation = () => {};
  function watchInvalidation() {
    stopInvalidation = cache.onInvalidate((event) => {
      if (disposed) return;
      cleared = INVALIDATED_NOTICES[event?.type] ?? INVALIDATED_NOTICES['scope-invalidated'];
      state.ontology = cleared;
      state.stale = null;
      watchInvalidation();
      controller.render();
    });
  }
  watchInvalidation();

  function notice() {
    if (state.ontology.state === 'loading') {
      return workspaceSkeleton(doc, { variant: 'table', count: 4, ariaLabel: '情報の種類を読み込み中' });
    }
    return graphStateNotice(doc, state.ontology, { onRetry: () => controller.load() });
  }

  function staleNotice() {
    if (!state.stale) return null;
    const reason = textOrNull(state.stale.reason);
    const warning = workspaceNotice(doc, { label: '最新ではありません', tone: 'warning', text: `${STALE_TEXT}${reason ? `（${reason}）` : ''}` });
    warning.setAttribute?.('data-surface-state', 'stale_error');
    warning.append(workspaceButton(doc, { text: 'もう一度読み込む', variant: 'quiet', onClick: () => void controller.load() }));
    return warning;
  }

  const controller = {
    get state() { return state; },
    get surface() { return cache; },
    get attached() { return attachedView; },
    render() {
      if (disposed || !attachedView) return controller;
      const section = makeElement(doc, 'section', {
        className: 'bb-graph bb-go',
        attrs: { 'data-contract-version': GRAPH_ONTOLOGY_VIEW_CONTRACT_VERSION, 'aria-label': GRAPH_ONTOLOGY_TITLE },
      });
      section.append(workspacePageHeader(doc, {
        crumbs: context.crumbs,
        title: GRAPH_ONTOLOGY_TITLE,
        lead: 'Graphに登録できる記録の種類と、記録どうしのつながり方の決まり（オントロジー）です。記録そのものは「情報と関係」で見ます。',
        source: context.source,
      }));
      const head = notice();
      if (head) section.append(head);
      else section.append(...[staleNotice(), ...renderOntologyDefinitions(doc, state.ontology, { canCorrect })].filter(Boolean));
      root.replaceChildren(section);
      return controller;
    },
    /** Reads the definitions.  Shown definitions stay on screen while they are read again. */
    async load() {
      if (disposed) return state.ontology;
      cleared = null;
      const requestGen = cache.begin();
      const result = normalizeOntology(await client.read('/ontology'));
      // A 401/403 ends the session even after destroy() so a host-held surface is cleared (INV-1).
      if (isFailedRead(result) && (result.status === 401 || result.status === 403)) {
        cache.invalidate({ type: 'session-invalidated' });
        return state.ontology;
      }
      if (disposed) return state.ontology;
      // A newer read or leaving the screen has superseded this one: it is dropped (INV-4).
      if (isFailedRead(result)) cache.fail(requestGen, result);
      else cache.accept(requestGen, { data: result, isComplete: true });
      return state.ontology;
    },
    /** Leaves the screen without forgetting it: a read in flight cannot redraw it (INV-4). */
    detach() {
      if (disposed || !attachedView) return;
      attachedView = false;
      cache.detach();
      cache.supersede();
      root.replaceChildren();
    },
    /** Comes back: the last complete read shows at once, then is read again behind it. */
    attach({ revalidate = true } = {}) {
      if (disposed || attachedView) return;
      attachedView = true;
      cache.attach(onSnapshot);
      if (revalidate) void controller.load();
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      stopInvalidation();
      cache.detach();
      if (ownsSurface) cache.dispose();
      root.replaceChildren();
    },
  };
  cache.attach(onSnapshot);
  if (autoLoad) void controller.load();
  return controller;
}

export default createGraphOntologyView;
