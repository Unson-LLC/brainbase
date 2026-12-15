/*
 * 「人と会社」: who the people in the Graph are, which company each belongs
 * to, and whether they are internal, external or not yet known.
 *
 * Reads `GET {base}/people-and-companies` for the ledgers and
 * `GET {base}/entities/:id` for the selected record (see
 * `graph-view-shared.js`).  Choosing a row turns the workspace into the
 * record's page, as a CRM does: a way back to the ledgers with the record's
 * place and previous / next, the head with what can be done to this record,
 * then its memberships and projects.  The record's facts (standing, kind,
 * validity, id) sit in the right rail, or on the page when the host has no
 * rail.  So the page never depends on where a host puts its rail on a narrow
 * screen.  Read only unless the host says it can write (`canCorrect: true`):
 * then it creates people and companies (`create_entity`), adds a company
 * membership (`create_edge` of `member_of`) and ends one with an end date
 * (`update_edge`), all through `POST {base}/corrections`.  Nothing is
 * deleted, and the page says so next to the actions.  A viewer who cannot
 * write sees the actions disabled with the reason.  After a save the ledgers
 * and the record are read again from the host.  Other corrections stay in
 * 「情報と関係」, which the page links to.
 *
 * The company text recorded on a person (`orgNote`) is shown only for
 * people whose company is not yet known, and only as a note: it never
 * decides a membership, the own company or internal / external.
 *
 * A company's kind (顧客・協業先・提案中) is what the host derives from the
 * company attributes (`orgType`, `lifecycle_stage`), the roles of its
 * `related_to` relations and its recorded deals; a company without such a
 * record shows no kind.  Its projects are split into its own (`owned_by`)
 * and the ones it is involved in (`related_to`, with the role).
 *
 * Internal and external are not stored anywhere.  They come from the
 * company memberships (`member_of`) and the own company the host answers.
 * When the own company is not known, every person is shown as not yet known
 * instead of being guessed.  Ended records stay out of the ledgers and are
 * only counted.
 *
 * The host injects the fetcher, base path, right rail and page context; this
 * module keeps no global state.
 *
 * Reads go through `ui/surface-cache.js` (stale-while-revalidate, one cache
 * for the ledgers and one per opened record, all under one scope
 * `${orgId || 'personal'}:${personId}:${sessionEpoch}`).  The first read shows
 * the common skeleton; a revisit shows the last complete read at once and
 * reads again behind it.  A failed re-read keeps the shown records but says
 * they are not the latest (`stale_error`), never that they are.  Writes go
 * through `ui/optimistic-action.js` and are all `confirmed_only`: nothing is
 * shown as saved until the host answers and the records are read back.  A
 * host that switches screens calls `detach()` and `attach()`; `destroy()` is
 * for good.  A host that keeps the records across `destroy()` passes its own
 * `surface` from `createPeopleAndCompaniesSurface()`.
 */

import {
  badge,
  button,
  createGraphClient,
  createGraphCorrection,
  createGraphLayout,
  getDocument,
  graphHostEmptyNotice,
  graphPageContext,
  graphStateNotice,
  isEdgeView,
  isEntityView,
  isRecord,
  makeElement,
  provenanceSummary,
  readOnlyGraphClient,
  graphCorrectionScope,
  relationLabel,
  textOrNull,
  validityLabel,
} from './graph-view-shared.js';
import {
  workspaceButton,
  workspaceDetailDrawer,
  workspaceFilterPopover,
  workspaceFilterOption,
  workspaceFilterChip,
  workspaceSearchControl,
  workspaceTabStrip,
  workspaceDefinition,
  workspaceDetailEmpty,
  workspaceHostNotice,
  workspaceLedger,
  workspaceNotice,
  workspacePageHeader,
  workspaceRailBlock,
  workspaceSectionTitle,
} from './workspace-kit.js';
import { workspaceSkeleton } from './workspace-kit.js?capability=workspace-skeleton-v1';
import { createSurfaceCache, surfaceScopeKey } from './surface-cache.js';
import { createOptimisticAction } from './optimistic-action.js';

export const PEOPLE_AND_COMPANIES_VIEW_CONTRACT_VERSION = 'brainbase.people-and-companies-view.v1';
export const PEOPLE_LEDGER_COLUMNS = Object.freeze(['名前', '会社', '関わるプロジェクト', '有効期間']);
export const COMPANY_LEDGER_COLUMNS = Object.freeze(['会社', '種類', '所属する人', 'プロジェクト', '有効期間']);

/** Plain labels of the company kinds the host derives, and of where each came from. */
export const COMPANY_KIND_LABELS = Object.freeze({ customer: '顧客', partner: '協業先', prospect: '提案中' });
const COMPANY_KIND_SOURCE_LABELS = Object.freeze({
  orgType: '会社の属性',
  lifecycle_stage: '会社の段階',
  related_to: 'プロジェクトとの関係の役割',
  deals: '提案中の案件の記録',
});
/** Plain labels of the recorded related_to roles; another role shows as recorded. */
const RELATED_ROLE_LABELS = Object.freeze({ customer: '顧客', partner: '協業先' });

const INVALID = Object.freeze({ state: 'invalid', reason: '応答の形式が不正です' });

/** What the page says next to the actions: nothing is deleted, a membership is ended. */
export const NO_DELETE_NOTE = '消す操作はありません。所属は終了日を入れて「終える」と一覧から外れ、記録は履歴に残ります。';
/** The scope a local single-owner host reads under when it names none. */
export const PEOPLE_AND_COMPANIES_LOCAL_SCOPE = Object.freeze({ orgId: null, personId: 'owner', sessionEpoch: 'local' });
/** How many opened records keep their last read for a revisit. */
const DETAIL_CACHE_LIMIT = 20;
const STALE_TEXT = '最新の内容を読み込めませんでした。表示しているのは前回読み込んだ内容で、最新ではありません。';
const INVALIDATED_NOTICES = Object.freeze({
  'session-invalidated': Object.freeze({ state: 'error', code: 'session_invalidated', reason: 'ログインの状態が変わったため、表示していた内容を消しました。もう一度読み込んでください。' }),
  'scope-invalidated': Object.freeze({ state: 'error', code: 'scope_invalidated', reason: '別の画面で表示の範囲が変わったため、表示していた内容を消しました。もう一度読み込んでください。' }),
});

/**
 * The read caches of this screen for one scope: the ledgers and the opened records.
 * A host that wants the records shown at once after `destroy()` keeps this and passes
 * it as `surface`; then the host disposes it, for example when the organization or
 * the session changes.  Every cache shares the scope, so one invalidation (here or in
 * another tab, on `brainbase:surface-cache:invalidate`) clears them all.
 */
export function createPeopleAndCompaniesSurface(scope = PEOPLE_AND_COMPANIES_LOCAL_SCOPE, { window: host } = {}) {
  const options = host ? { window: host } : { window: undefined };
  const list = createSurfaceCache(scope, options);
  const details = new Map();
  let disposed = false;
  return Object.freeze({
    scopeKey: surfaceScopeKey(scope),
    list,
    /** The cache of one record; the least recently opened one is let go past the limit. */
    detail(id) {
      if (disposed) throw new Error('Surface is disposed');
      let cache = details.get(id);
      if (cache) details.delete(id);
      else cache = createSurfaceCache(scope, options);
      details.set(id, cache);
      while (details.size > DETAIL_CACHE_LIMIT) {
        const [oldest, dropped] = details.entries().next().value;
        details.delete(oldest);
        dropped.dispose();
      }
      return cache;
    },
    /** Forgets the opened records only (the ledgers were cleared by the same message). */
    dropDetails() {
      for (const cache of details.values()) cache.dispose();
      details.clear();
    },
    get disposed() { return disposed; },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const cache of details.values()) cache.dispose();
      details.clear();
      list.dispose();
    },
  });
}

/** Reads that are complete answers of the host, cached as they are; the others are failures. */
const isFailedRead = (result) => result?.state === 'error' || result?.state === 'invalid';

/** The HTTP status a correction's answer stands for, for the write's state machine. */
function correctionStatus(result, observed) {
  if (result?.state === 'saved') return 200;
  if (result?.state === 'conflict') return 409;
  if (Number.isInteger(observed) && observed > 0) return observed;
  // Refused before anything was sent (read only, no fetcher): a definite no.
  if (result?.code === 'write_protection_missing' || result?.code === 'fetcher_missing') return 400;
  // The request may or may not have reached the host.
  return 0;
}

const DEFAULT_READ_ONLY_NOTE = 'この画面では見るだけです。人・会社の追加と、所属を付ける・終える操作はできません。';

const OWN_COMPANY_REASONS = Object.freeze({
  owner_has_no_company: 'あなた（本人）の所属する会社がGraphにありません。',
  owner_has_several_companies: 'あなた（本人）が複数の会社に所属しているため、自社を1つに決められません。',
  owner_not_found: 'Graphに、あなた（本人）の記録がありません。',
});

function isIdList(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

const isTextOrNull = (value) => value === null || typeof value === 'string';

function isCompanySummary(company) {
  return isEntityView(company) && isIdList(company.memberIds) && isIdList(company.projectIds)
    && Array.isArray(company.relatedProjects) && company.relatedProjects.every((item) => isRecord(item) && typeof item.projectId === 'string' && isTextOrNull(item.role))
    && isTextOrNull(company.orgType) && isTextOrNull(company.lifecycleStage)
    && Array.isArray(company.deals) && company.deals.every((deal) => isRecord(deal) && isTextOrNull(deal.name) && isTextOrNull(deal.stage))
    && Array.isArray(company.kinds) && company.kinds.every((item) => isRecord(item) && typeof item.kind === 'string' && isIdList(item.sources));
}

/** The company's kinds in plain Japanese (e.g. 顧客・協業先), or '' when none is recorded. */
export function companyKindLabel(company) {
  return (company?.kinds ?? []).map((item) => ownKey(COMPANY_KIND_LABELS, item.kind) ?? item.kind).join('・');
}

/** A related_to role in plain Japanese; an unknown role shows as recorded. */
export function relatedRoleLabel(role) {
  const text = textOrNull(role);
  return text ? ownKey(RELATED_ROLE_LABELS, text.toLowerCase()) ?? text : null;
}

function ownKey(table, key) {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined;
}

/** First visible character of a name for its mark, or a placeholder. */
function nameInitial(name) {
  const text = String(name ?? '').trim();
  const latin = text.split(/\s+/u).filter(Boolean);
  if (/^[A-Za-z]/u.test(text) && latin.length > 1) return `${latin[0][0]}${latin[1][0]}`.toUpperCase();
  return ([...text][0] ?? '?').toUpperCase();
}

/** A stable tone (0-5) per id so a person or company keeps its color. */
function markTone(id) {
  let hash = 0;
  for (const character of String(id ?? '')) hash = (hash * 31 + character.codePointAt(0)) >>> 0;
  return hash % 6;
}

/** Normalizes optional writable home-organization choices without failing older or non-array payloads. */
function normalizeCompanyHomeOptions(options) {
  if (!Array.isArray(options)) return [];
  const seen = new Set();
  return options.flatMap((option) => {
    if (!isRecord(option)) return [];
    const id = typeof option.id === 'string' ? option.id.trim() : '';
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const name = typeof option.name === 'string' && option.name.trim() ? option.name.trim() : id;
    const projectCode = typeof option.projectCode === 'string' && option.projectCode.trim() ? option.projectCode.trim() : undefined;
    const normalized = { id, name };
    if (projectCode) normalized.projectCode = projectCode;
    if (typeof option.isTenantGraphOrg === 'boolean') normalized.isTenantGraphOrg = option.isTenantGraphOrg;
    return [normalized];
  });
}

/** The read is `ok` only when every person and company is well formed. */
export function normalizePeopleAndCompanies(result) {
  if (result?.state !== 'ok') return result ?? INVALID;
  const payload = result.payload;
  const own = payload.ownCompany;
  if (!isRecord(own) || !(own.id === null || typeof own.id === 'string') || typeof own.reason !== 'string' || !isIdList(own.candidateIds)) return INVALID;
  if (!Array.isArray(payload.people) || !payload.people.every((person) => isEntityView(person)
    && isIdList(person.companyIds) && Number.isInteger(person.projectCount) && Number.isInteger(person.accountableProjectCount)
    && (person.orgNote === undefined || isTextOrNull(person.orgNote)))) return INVALID;
  if (!Array.isArray(payload.companies) || !payload.companies.every(isCompanySummary)) return INVALID;
  if (payload.personProjects !== undefined && !(Array.isArray(payload.personProjects) && payload.personProjects.every((project) => isRecord(project)
    && typeof project.code === 'string' && project.code.trim() && isTextOrNull(project.name)))) return INVALID;
  if (payload.people.length === 0 && payload.companies.length === 0 && payload.absenceConfirmed !== true) return { state: 'unknown' };
  const companyHomeOptions = normalizeCompanyHomeOptions(payload.companyHomeOptions);
  return { state: 'ok', payload: { ...payload, companyHomeOptions } };
}

/**
 * Splits the active people into internal, external by company and not yet
 * known.  Without an own company every active person is not yet known.
 */
export function groupPeople(payload) {
  const ownId = payload.ownCompany?.id ?? null;
  const companies = new Map(payload.companies.map((company) => [company.id, company]));
  const active = payload.people.filter((person) => person.active);
  const groups = { ownCompanyId: ownId, internal: [], external: [], unknown: [] };
  if (!ownId) {
    groups.unknown = active;
    return groups;
  }
  const byCompany = new Map();
  for (const person of active) {
    if (person.companyIds.includes(ownId)) {
      groups.internal.push(person);
      continue;
    }
    const companyId = person.companyIds.find((id) => companies.has(id));
    if (!companyId) {
      groups.unknown.push(person);
      continue;
    }
    if (!byCompany.has(companyId)) byCompany.set(companyId, []);
    byCompany.get(companyId).push(person);
  }
  groups.external = [...byCompany.entries()]
    .map(([companyId, people]) => ({ company: companies.get(companyId), people }))
    .sort((left, right) => left.company.name.localeCompare(right.company.name, 'ja') || left.company.id.localeCompare(right.company.id, 'en'));
  return groups;
}

/** Whether a person is internal, external or not yet known, in plain Japanese. */
export function personStanding(person, ownCompanyId) {
  if (!ownCompanyId) return '所属未確認（自社が未設定）';
  if (person.companyIds.includes(ownCompanyId)) return '社内';
  return person.companyIds.length > 0 ? '社外' : '所属未確認';
}

/** The company text recorded on a person whose company is not yet known, or null. */
export function personOrgNote(person, ownCompanyId) {
  const note = textOrNull(person?.orgNote);
  if (!note) return null;
  const standing = personStanding(person, ownCompanyId);
  return standing === '社内' || standing === '社外' ? null : note;
}

/**
 * @param {object} options
 * @param {boolean} [options.canCorrect=false] Whether the host lets this viewer write.  Only then
 *   人を加える, 会社を加える, 所属を付ける, 所属する人を加える and 所属を終える are drawn; otherwise the
 *   client refuses every correction before sending it.  The host decides it (for example from the
 *   viewer's role); this part holds no role name.
 * @param {{ entityTypes?: string[], edges?: boolean, createEdges?: boolean, createEntities?: boolean }} [options.correctionScope]
 *   With writes allowed, only these (see `graphCorrectionScope`): `createEntities: false` withholds
 *   人を加える・会社を加える, `createEdges: false` withholds 所属を付ける・所属する人を加える, `edges: false`
 *   withholds 所属を終える, and `entityTypes` limits the kinds that may be created.
 *   A host that places people in projects lists the projects a new person may join as
 *   `personProjects` (`[{ code, name }]`) in its read; 人を加える then requires one and sends it as
 *   `entity.projectCode`.  Without that list (the local host) no project is asked or sent.
 *   When `ownCompany.id` is unset and a host lists writable home organizations as
 *   `companyHomeOptions` (`[{ id, name, projectCode?, isTenantGraphOrg? }]`), 会社を加える asks the
 *   viewer to choose one explicitly (never auto-selected) and sends it as `entity.homeCompanyId`.
 * @param {string | ((subject: { id: string, type: string, name: string } | null) => string | null)} [options.readOnlyNote]
 *   Without writes, why the actions are disabled (for example who can write).  Without it a
 *   general sentence is shown; the part names no role itself.
 * @param {string} [options.recordFixNote] When the host cannot correct a person's or company's own
 *   record (name, aliases, summary), why; the page then shows this instead of the link to
 *   「情報と関係」.
 * @param {string} [options.token] Launch token sent with a correction.
 * @param {string} [options.tokenHeader] Header name for the token.
 * @param {{ orgId?: string | null, personId: string, sessionEpoch: string }} [options.scope] The scope of
 *   the reads (the local host defaults to `PEOPLE_AND_COMPANIES_LOCAL_SCOPE`).  Use a new view, or a new
 *   `surface`, when it changes.
 * @param {ReturnType<typeof createPeopleAndCompaniesSurface>} [options.surface] Read caches the host keeps
 *   across `destroy()`; without it the view makes its own and disposes them with itself.
 * @param {Window} [options.surfaceWindow] Where cross-tab invalidation is heard (default: the document's window).
 */
export function createPeopleAndCompaniesView({
  root,
  rail,
  page,
  document: explicitDocument,
  fetcher,
  basePath = '/api/graph',
  token,
  tokenHeader,
  autoLoad = true,
  initialEntityId,
  onDetailOpen,
  presentation,
  onSearchControl,
  now = () => new Date(),
  canCorrect = false,
  correctionScope,
  sourceNotice,
  emptyNotice,
  readOnlyNote,
  recordFixNote,
  correctionHref = (id) => `#graph?entity_id=${encodeURIComponent(id)}`,
  scope: readScope = PEOPLE_AND_COMPANIES_LOCAL_SCOPE,
  surface: hostSurface,
  surfaceWindow,
} = {}) {
  if (!root) throw new TypeError('root is required');
  const doc = getDocument(explicitDocument);
  const surfaceHost = surfaceWindow ?? (typeof doc?.defaultView?.addEventListener === 'function' ? doc.defaultView : undefined);
  const surface = hostSurface ?? createPeopleAndCompaniesSurface(readScope, { window: surfaceHost });
  const ownsSurface = !hostSurface;
  // The write in progress puts its Idempotency-Key on the one POST it sends and learns its status.
  let correctionRequest = null;
  const baseFetcher = typeof fetcher === 'function'
    ? fetcher
    : typeof globalThis.fetch === 'function' ? (path, init) => globalThis.fetch(path, init) : null;
  const trackedFetcher = baseFetcher && (async (path, init) => {
    const pending = init?.method === 'POST' ? correctionRequest : null;
    if (pending) correctionRequest = null;
    const response = await baseFetcher(path, pending ? { ...init, headers: { ...init.headers, ...pending.headers } } : init);
    pending?.observe(response?.status);
    return response;
  });
  const graphClient = createGraphClient({ fetcher: trackedFetcher ?? undefined, basePath, token, ...(tokenHeader ? { tokenHeader } : {}) });
  const writable = canCorrect === true;
  const client = writable ? graphClient : readOnlyGraphClient(graphClient);
  const scope = graphCorrectionScope(correctionScope);
  const can = Object.freeze({
    createPerson: writable && scope.createEntities && scope.entity('person'),
    createCompany: writable && scope.createEntities && scope.entity('org'),
    addMembership: writable && scope.createEdges,
    endMembership: writable && scope.edges,
  });
  const context = graphPageContext(page);
  const layout = createGraphLayout(doc, {
    root,
    rail,
    label: '人と会社',
    className: `bb-pc${presentation === 'directory' ? ' bb-pc-directory' : ''}`,
    contractVersion: PEOPLE_AND_COMPANIES_VIEW_CONTRACT_VERSION,
  });
  const state = { list: { state: 'loading' }, detail: null };
  // What the ledgers' cache last said beyond the records: a failed re-read, or why they were cleared.
  let listStale = null;
  let listCleared = null;
  let lastWrite = null;
  let attachedView = true;
  const directory = presentation === 'directory';
  let view = 'people';
  let query = '';
  let condition = '';
  let directoryControls = [];
  let drawer;
  let drawerClosing = false;
  let creating = false;
  let disposed = false;
  const search = directory ? makeElement(doc, 'input', { attrs: { type: 'search', 'aria-label': '名前や会社名で探す', placeholder: '名前や会社名で探す' } }) : null;
  let searchComposing = false;
  const updateSearch = event => {
    if (searchComposing || event?.isComposing || disposed) return;
    const next = search.value.trim().toLocaleLowerCase();
    if (next === query) return;
    query = next; controller.render();
  };
  search?.addEventListener('compositionstart', () => { searchComposing = true; });
  search?.addEventListener('compositionend', () => { searchComposing = false; updateSearch(); });
  search?.addEventListener('input', updateSearch);
  const cleanupControls = () => { for (const control of directoryControls) control.destroy(); directoryControls = []; };

  // Where to move after the next render: the opened record's head, or the row it was opened from.
  let pendingScroll = null;
  let detailTop = null;
  let detailHead = null;
  const correction = createGraphCorrection({
    client: Object.freeze({ ...client, correct: correctThroughAction }),
    now,
    scope: correctionScope,
    rerender: () => controller.render(),
    onSaved: async (payload, form) => {
      // Read the saved state back from the host, never from the form.
      const id = form.kind === 'create_entity' ? payload.record?.id : state.detail?.id;
      await controller.load({ keepDetail: true });
      if (id) await controller.openEntity(id, { keepCorrection: true });
    },
    onConflict: async () => {
      if (state.detail) await controller.openEntity(state.detail.id, { keepCorrection: true });
    },
  });

  // -------------------------------------------------------------------------
  // Reads (surface-cache) and writes (optimistic-action, confirmed_only)

  /** The ledgers as the page draws them, from the cache's snapshot. Only complete reads are drawn. */
  function listFromSnapshot(snapshot) {
    // The warning stays through a re-read and goes only with a complete success (INV-2).
    if (snapshot.state === 'stale_error') listStale = snapshot.error ?? {};
    else if (!['revalidating', 'partial_streaming'].includes(snapshot.state)) listStale = null;
    if (snapshot.isComplete && ['ready', 'revalidating', 'stale_error'].includes(snapshot.state)) return snapshot.data;
    if (snapshot.state === 'error') return snapshot.error;
    if (snapshot.state === 'empty' && listCleared) return listCleared;
    // loading_initial, partial_streaming and a fresh empty cache: nothing complete yet.
    return { state: 'loading' };
  }

  function onListSnapshot(snapshot) {
    state.list = listFromSnapshot(snapshot);
    root.setAttribute?.('aria-busy', String(snapshot.state === 'loading_initial' || snapshot.state === 'revalidating'));
    controller.render();
  }

  // One invalidation (sign-out, 401/403, organization switch, here or in another tab) clears
  // the ledgers, every opened record, the open form and anything shown from them.
  let stopInvalidation = () => {};
  function watchInvalidation() {
    stopInvalidation = surface.list.onInvalidate((event) => {
      if (disposed) return;
      listCleared = INVALIDATED_NOTICES[event?.type] ?? INVALIDATED_NOTICES['scope-invalidated'];
      surface.dropDetails();
      state.detail = null;
      creating = false;
      correction.close();
      state.list = listCleared;
      watchInvalidation();
      controller.render();
    });
  }
  watchInvalidation();

  /** Settles one read in its cache: a complete answer is accepted, a failure kept apart. */
  function settleRead(cache, requestGen, result) {
    if (isFailedRead(result)) {
      if (result?.status === 401 || result?.status === 403) {
        // The session ended: clear every cache of the scope, in this tab and the others.
        surface.list.invalidate({ type: 'session-invalidated' });
        return false;
      }
      return cache.fail(requestGen, result);
    }
    return cache.accept(requestGen, { data: result, isComplete: true });
  }

  function detailFromSnapshot(id, snapshot) {
    const stale = snapshot.state === 'stale_error' ? snapshot.error ?? {}
      : snapshot.state === 'revalidating' && state.detail?.id === id ? state.detail.stale ?? null : null;
    if (snapshot.isComplete && ['ready', 'revalidating', 'stale_error'].includes(snapshot.state)) return { id, ...snapshot.data, stale };
    if (snapshot.state === 'error') return { id, ...snapshot.error };
    return { id, state: 'loading' };
  }

  /**
   * Every write is confirmed_only (INV-5): the people and companies a correction creates
   * and the memberships it ends have no restore, so nothing is shown as saved before the
   * host answers, and what is shown afterwards is read back from the host.
   */
  async function correctThroughAction(body) {
    let result;
    let observed;
    // INV-8: a read that left before this write may carry the state before it; drop it,
    // and read again once the write has settled.
    const inFlight = (cache) => ['loading_initial', 'revalidating', 'partial_streaming'].includes(cache.read().state);
    const droppedList = inFlight(surface.list);
    if (droppedList) surface.list.supersede();
    const openId = state.detail?.id;
    const droppedDetail = Boolean(openId) && inFlight(surface.detail(openId));
    if (droppedDetail) surface.detail(openId).supersede();
    const action = createOptimisticAction({
      mode: 'confirmed_only',
      irreversible: true,
      async submit(request) {
        correctionRequest = { headers: request.headers, observe: (status) => { observed = status; } };
        try {
          result = await client.correct(body);
        } finally {
          correctionRequest = null;
        }
        return { status: correctionStatus(result, observed) };
      },
      // An answer that may or may not have been saved: read the ledgers and the record again
      // for the host's truth.  The read itself cannot prove which way it went.
      async lookup() {
        await controller.load({ keepDetail: true });
        if (state.detail?.id) await controller.openEntity(state.detail.id, { keepCorrection: true });
        return { outcome: 'unknown' };
      },
    });
    lastWrite = action;
    const settled = await action.run();
    const status = settled.response?.status;
    if (status === 401 || status === 403) surface.list.invalidate({ type: 'session-invalidated' });
    // A confirmed save and a conflict read back on their own (onSaved, onConflict).
    if (settled.state === 'rolled_back' && result?.state !== 'conflict' && status !== 401 && status !== 403 && !disposed) {
      if (droppedList) void controller.load();
      if (droppedDetail && state.detail?.id === openId) void controller.openEntity(openId, { keepCorrection: true });
    }
    if (settled.state === 'reconciling_unknown' && !disposed) {
      void action.reconcile();
      return { ...result, message: `${result?.message ?? '保存できたか分かりません。'}保存されたかはまだ確定していません。最新の内容を読み直しています。` };
    }
    return result;
  }

  const nameOf = (id) => {
    if (state.list.state !== 'ok') return id;
    const { people, companies } = state.list.payload;
    return (people.find((item) => item.id === id) ?? companies.find((item) => item.id === id))?.name ?? id;
  };
  const asOf = () => (state.list.state === 'ok' ? state.list.payload.asOf : now().toISOString());

  // -------------------------------------------------------------------------
  // Workspace

  function personRows(people) {
    const ownId = state.list.payload.ownCompany.id;
    return people.map((person) => ({
      key: person.id,
      selected: person.id === state.detail?.id,
      onSelect: (id) => void controller.openEntity(id),
      cells: [
        { primary: person.isOwner ? `${person.name}（あなた）` : person.name, leading: personMark(person) },
        person.companyIds.length > 0 ? companyChips(person.companyIds) : companyCell(person, ownId),
        person.accountableProjectCount > 0
          ? `${person.projectCount}件（うち責任 ${person.accountableProjectCount}件）`
          : `${person.projectCount}件`,
        validityLabel(person, asOf()),
      ],
      label: `${person.name}、${personStanding(person, ownId)}`,
    }));
  }

  function personMark(person) {
    return makeElement(doc, 'span', {
      className: `bb-pc-mark bb-pc-person-mark bb-pc-tone-${markTone(person.id)}`,
      text: nameInitial(person.name),
      attrs: { 'aria-hidden': 'true' },
    });
  }

  function companyMark(id, name) {
    return makeElement(doc, 'span', {
      className: `bb-pc-mark bb-pc-company-mark bb-pc-tone-${markTone(id)}`,
      text: nameInitial(name),
      attrs: { 'aria-hidden': 'true' },
    });
  }

  function companyChips(ids) {
    const list = makeElement(doc, 'span', { className: 'bb-pc-company-chips' });
    for (const id of ids) {
      const chip = makeElement(doc, 'span', { className: 'bb-pc-company-chip' });
      chip.append(companyMark(id, nameOf(id)), makeElement(doc, 'span', { text: nameOf(id) }));
      list.append(chip);
    }
    return list;
  }

  function kindBadges(company) {
    const kinds = company.kinds ?? [];
    if (kinds.length === 0) return '';
    const list = makeElement(doc, 'span', { className: 'bb-pc-kinds' });
    for (const item of kinds) {
      list.append(makeElement(doc, 'span', {
        className: `bb-pc-kind bb-pc-kind-${Object.hasOwn(COMPANY_KIND_LABELS, item.kind) ? item.kind : 'other'}`,
        text: ownKey(COMPANY_KIND_LABELS, item.kind) ?? item.kind,
      }));
    }
    return list;
  }

  function groupTitle(tag, text, count, { className = 'bb-pc-group-title', leading } = {}) {
    const title = makeElement(doc, tag, { className });
    if (leading) title.append(leading);
    title.append(makeElement(doc, 'span', { text }), makeElement(doc, 'span', { className: 'bb-pc-count', text: String(count) }));
    return title;
  }

  function jumpLinks(payload) {
    const people = payload.people.filter((person) => person.active).length;
    const companies = payload.companies.filter((company) => company.active).length;
    const nav = makeElement(doc, 'nav', { className: 'bb-pc-jump', attrs: { 'aria-label': '人と会社の段' } });
    for (const [label, count, target] of [['人', people, 'bb-pc-people'], ['会社', companies, 'bb-pc-companies']]) {
      const link = button(doc, '', () => {
        const node = typeof doc.getElementById === 'function' ? doc.getElementById(target) : null;
        node?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      }, { className: 'bb-pc-jump-link', attrs: { 'aria-label': `${label} ${count}件の段へ移る` } });
      link.append(makeElement(doc, 'span', { text: label }), makeElement(doc, 'span', { className: 'bb-pc-count', text: String(count) }));
      nav.append(link);
    }
    return nav;
  }

  function orgNoteText(note) {
    return `記録上のメモ: ${note}（所属ではありません）`;
  }

  function companyCell(person, ownId) {
    const note = personOrgNote(person, ownId);
    if (!note) return '所属の記録なし';
    const cell = makeElement(doc, 'span', { className: 'bb-pc-company-cell' });
    cell.append(
      makeElement(doc, 'span', { text: '所属の記録なし' }),
      makeElement(doc, 'small', { className: 'bb-pc-org-note', text: orgNoteText(note) }),
    );
    return cell;
  }

  function readOnlyText(subject) {
    const value = typeof readOnlyNote === 'function' ? readOnlyNote(subject ?? null) : readOnlyNote;
    return textOrNull(value) ?? DEFAULT_READ_ONLY_NOTE;
  }

  /**
   * One action.  Allowed: a button.  Withheld by the host's scope: nothing.
   * Without writes: the button disabled, pointing at the reason shown next to it.
   */
  function actionButton(text, allowed, onClick, { variant = 'default', reasonId, adds = false } = {}) {
    const attrs = { 'data-adds': adds };
    if (allowed) return workspaceButton(doc, { text, variant, onClick, attrs });
    if (writable) return null;
    return workspaceButton(doc, { text, variant, disabled: true, attrs: { ...attrs, 'aria-describedby': reasonId } });
  }

  /** The actions with what the page says about them: why they are disabled, and that nothing is deleted. */
  function actionGroup({ label, buttons, notes = [], subject, reasonId, className = '' }) {
    const shown = buttons.filter(Boolean);
    const group = makeElement(doc, 'div', { className: `bb-pc-action-group${className ? ` ${className}` : ''}`, attrs: { role: 'group', 'aria-label': label } });
    if (shown.length > 0) {
      const row = makeElement(doc, 'div', { className: 'bb-pc-action-row' });
      row.append(...shown);
      group.append(row);
    }
    if (!writable && shown.length > 0) group.append(makeElement(doc, 'p', { className: 'bb-pc-action-reason', text: readOnlyText(subject), attrs: { id: reasonId } }));
    const shownNotes = notes.filter(Boolean);
    for (const note of shownNotes) group.append(typeof note === 'string' ? makeElement(doc, 'p', { className: 'bb-pc-action-note', text: note }) : note);
    return shown.length > 0 || shownNotes.length > 0 ? group : null;
  }

  function openCreateEntity(type) {
    if (directory) creating = true;
    // A host that places people in projects lists the ones a new person may join (`personProjects`).
    const projects = type === 'person' && state.list.state === 'ok' ? state.list.payload.personProjects ?? [] : [];
    // When `ownCompany.id` is unsettled and the host offers writable home organizations (`companyHomeOptions`),
    // pass them so the viewer explicitly picks the save target instead of guessing.
    const companyHomeOptions = type === 'org'
      && state.list.state === 'ok'
      && !textOrNull(state.list.payload.ownCompany?.id)
      && Array.isArray(state.list.payload.companyHomeOptions)
      && state.list.payload.companyHomeOptions.length > 0
      ? state.list.payload.companyHomeOptions
      : [];
    correction.openCreateEntity({
      types: [type],
      typeNames: { person: '人', org: '会社' },
      title: type === 'org' ? '会社を加える' : '人を加える',
      subject: type === 'org' ? 'Graphに会社の記録を作ります。' : 'Graphに人の記録を作ります。',
      projects,
      companyHomeOptions,
    });
  }

  function peopleLedger(label, people, empty) {
    return workspaceLedger(doc, {
      className: 'bb-pc-people-ledger',
      ariaLabel: label,
      columns: PEOPLE_LEDGER_COLUMNS,
      empty,
      rows: personRows(people),
    });
  }

  function peopleSection(payload) {
    const section = makeElement(doc, 'section', { className: 'bb-pc-people', attrs: { 'aria-label': '人', id: 'bb-pc-people' } });
    section.append(workspaceSectionTitle(doc, { title: '人', lead: '社内か社外かは、所属（会社への所属の関係）と自社から決めています。印は別に持っていません。' }));
    const groups = groupPeople(payload);
    if (!groups.ownCompanyId) {
      const reason = OWN_COMPANY_REASONS[payload.ownCompany.reason] ?? '自社を決められません。';
      section.append(workspaceNotice(doc, {
        label: '自社が未設定',
        tone: 'warning',
        text: `${reason}推測で社内・社外を分けず、全員を所属未確認に置いています。あなたの記録に会社への所属を加えると、社内と社外に分かれます。`,
      }));
    }
    if (groups.ownCompanyId) {
      section.append(groupTitle('h3', `社内（${nameOf(groups.ownCompanyId)}）`, groups.internal.length));
      section.append(peopleLedger('社内の人', groups.internal, '自社に所属する人の記録はありません。'));
      section.append(groupTitle('h3', '社外', groups.external.reduce((sum, group) => sum + group.people.length, 0)));
      if (groups.external.length === 0) section.append(makeElement(doc, 'p', { className: 'bb-pc-empty', text: 'ほかの会社に所属する人の記録はありません。' }));
      for (const group of groups.external) {
        section.append(groupTitle('h4', group.company.name, group.people.length, { className: 'bb-pc-company-title', leading: companyMark(group.company.id, group.company.name) }));
        section.append(peopleLedger(`${group.company.name}の人`, group.people));
      }
    }
    section.append(groupTitle('h3', '所属未確認', groups.unknown.length));
    section.append(peopleLedger('所属未確認の人', groups.unknown, '所属が分からない人はいません。'));
    return section;
  }

  function companySection(payload) {
    const section = makeElement(doc, 'section', { className: 'bb-pc-companies', attrs: { 'aria-label': '会社', id: 'bb-pc-companies' } });
    section.append(workspaceSectionTitle(doc, {
      title: '会社',
      lead: '自社を先頭に、顧客・協業先など関わる会社を並べています。種類は、会社の属性、プロジェクトとの関係の役割、提案中の案件の記録から出しています。記録が無い会社には種類を出しません。',
    }));
    const active = payload.companies.filter((company) => company.active);
    section.append(workspaceLedger(doc, {
      className: 'bb-pc-company-ledger',
      ariaLabel: '会社の一覧',
      columns: COMPANY_LEDGER_COLUMNS,
      empty: '会社の記録はありません。',
      rows: active.map((company) => ({
        key: company.id,
        selected: company.id === state.detail?.id,
        onSelect: (id) => void controller.openEntity(id),
        cells: [
          { primary: company.id === payload.ownCompany.id ? `${company.name}（自社）` : company.name, leading: companyMark(company.id, company.name) },
          kindBadges(company),
          `${company.memberIds.length}人`,
          company.relatedProjects.length > 0
            ? `${company.projectIds.length}件（関わる ${company.relatedProjects.length}件）`
            : `${company.projectIds.length}件`,
          validityLabel(company, payload.asOf),
        ],
      })),
    }));
    return section;
  }

  function endedNote(payload) {
    const people = payload.people.filter((person) => !person.active).length;
    const companies = payload.companies.filter((company) => !company.active).length;
    if (people === 0 && companies === 0) return null;
    return makeElement(doc, 'p', {
      className: 'bb-pc-ended',
      text: `終わった記録（人 ${people}件、会社 ${companies}件）は一覧に出していません。「情報と関係」で見られます。`,
    });
  }

  function directoryRow(item, payload) {
    const person = view === 'people';
    const row = makeElement(doc, 'button', { className: 'bb-pc-directory-row', attrs: { type: 'button', 'data-key': item.id, 'aria-expanded': String(state.detail?.id === item.id) } });
    const who = makeElement(doc, 'span', { className: 'bb-pc-directory-who' });
    const copy = makeElement(doc, 'span', { className: 'bb-pc-directory-copy' });
    copy.append(makeElement(doc, 'strong', { text: item.isOwner ? `${item.name}（あなた）` : item.id === payload.ownCompany.id ? `${item.name}（自社）` : item.name }));
    const note = person ? personOrgNote(item, payload.ownCompany.id) : null;
    if (note) copy.append(makeElement(doc, 'span', { className: 'bb-pc-directory-note', text: orgNoteText(note) }));
    who.append(person ? personMark(item) : companyMark(item.id, item.name), copy);
    const projectText = (count, responsible = 0) => count > 0 ? `プロジェクト${count}件${responsible ? `（うち責任者として${responsible}件）` : ''}` : '関わるプロジェクトはありません';
    row.append(who);
    if (person) {
      row.append(item.companyIds.length ? companyChips(item.companyIds) : makeElement(doc, 'span', { className: 'bb-pc-directory-note', text: '所属が未確認' }),
        makeElement(doc, 'span', { className: 'bb-pc-directory-cell', text: projectText(item.projectCount, item.accountableProjectCount) }),
        makeElement(doc, 'span', { className: 'bb-pc-directory-term', text: validityLabel(item, payload.asOf) }));
    } else {
      row.append(kindBadges(item) || makeElement(doc, 'span', { className: 'bb-pc-directory-note', text: '種類の記録なし' }),
        makeElement(doc, 'span', { className: 'bb-pc-directory-cell', text: item.memberIds.length ? `${item.memberIds.length}人` : '所属する人はいません' }),
        makeElement(doc, 'span', { className: 'bb-pc-directory-cell', text: `${projectText(item.projectIds.length)}${item.relatedProjects.length ? `（関わる ${item.relatedProjects.length}件）` : ''} / ${validityLabel(item, payload.asOf)}` }));
    }
    row.addEventListener('click', () => void controller.openEntity(item.id));
    return row;
  }

  /** Before the first complete read: the common skeleton.  Otherwise the read's own notice, if any. */
  function listNotice() {
    if (state.list.state === 'loading') {
      return workspaceSkeleton(doc, { variant: directory ? 'table' : 'rows', count: 6, ariaLabel: '人と会社を読み込み中' });
    }
    return graphStateNotice(doc, state.list, { onRetry: () => void controller.load() });
  }

  /** A failed re-read: the records stay, said to be not the latest (INV-2). */
  function staleNotice(stale, onRetry) {
    if (!stale) return null;
    const reason = textOrNull(stale.reason) ?? textOrNull(stale.message);
    const notice = workspaceNotice(doc, { label: '最新ではありません', tone: 'warning', text: `${STALE_TEXT}${reason ? `（${reason}）` : ''}` });
    notice.setAttribute?.('data-surface-state', 'stale_error');
    notice.append(workspaceButton(doc, { text: 'もう一度読み込む', variant: 'quiet', onClick: onRetry }));
    return notice;
  }

  function directoryWorkspace() {
    cleanupControls();
    const children = [];
    if (!onSearchControl) children.push(workspaceSearchControl(doc, { input: search }));
    onSearchControl?.(search);
    const notice = listNotice();
    const hostNotice = sourceNotice ? workspaceHostNotice(doc, sourceNotice) : null;
    if (notice) return [...children, hostNotice, notice].filter(Boolean);
    const stale = staleNotice(listStale, () => void controller.load({ keepDetail: true }));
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
        controller.render();
      } });
      tab.append(makeElement(doc, 'span', { text: label }), makeElement(doc, 'span', { className: 'bb-ws-tab-count', text: String(count) }));
      tabs.append(tab);
    }
    toolbar.append(tabs);
    directoryControls.push(workspaceTabStrip(tabs, { appearance: 'segmented', memoryKey: 'people-directory' }));
    if (condition) toolbar.append(workspaceFilterChip(doc, { label: condition, attrs: { 'aria-label': `${condition}の絞り込みを解除` }, onRemove: () => { condition = ''; controller.render(); } }));
    const ownId = payload.ownCompany.id;
    const standing = item => { const value = personStanding(item, ownId); return value.startsWith('所属未確認') ? '所属が未確認' : value; };
    const all = view === 'people' ? people : companies;
    const values = view === 'people' ? ['社内', '社外', '所属が未確認'] : [...new Set(companies.flatMap(item => item.kinds.length ? item.kinds.map(kind => ownKey(COMPANY_KIND_LABELS, kind.kind) ?? kind.kind) : ['種類の記録なし']))];
    const matches = (item, value) => !value || (view === 'people' ? standing(item) === value : item.kinds.length ? item.kinds.some(kind => (ownKey(COMPANY_KIND_LABELS, kind.kind) ?? kind.kind) === value) : value === '種類の記録なし');
    const panel = makeElement(doc, 'div', { attrs: { role: 'group', 'aria-label': '人と会社の絞り込み' } });
    for (const value of ['', ...values]) {
      const radio = workspaceFilterOption(doc, { label: value || 'すべて', count: all.filter(item => matches(item, value)).length, checked: condition === value, onClick: () => { condition = value; controller.render(); } });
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
    if (view === 'people' && !ownId) children.push(workspaceNotice(doc, { label: '自社が未設定', tone: 'warning', text: `${OWN_COMPANY_REASONS[payload.ownCompany.reason] ?? '自社を決められません。'}推測で社内・社外を分けず、全員を所属未確認に置いています。` }));
    const searched = item => !query || [item.name, item.orgNote, ...(item.aliases ?? []), ...(item.companyIds ?? []).map(nameOf)].some(value => String(value ?? '').toLocaleLowerCase().includes(query));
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

  function renderDirectoryDrawer() {
    if (!state.detail && !(creating && correction.form)) {
      creating = false;
      if (!drawerClosing) drawer?.close({ restoreFocus: false, immediate: true });
      return;
    }
    drawer ??= workspaceDetailDrawer(doc, { title: '人と会社の詳細', onClose: () => {
      drawerClosing = true;
      const id = state.detail?.id;
      state.detail = null; creating = false; pendingScroll = id ? { row: id } : null;
      correction.close();
      drawerClosing = false;
    } });
    const content = makeElement(doc, 'div', { className: 'bb-graph bb-pc bb-pc-directory-detail' });
    if (state.detail) {
      content.append(...detailPage());
      if (!layout.inline) content.append(...railContent());
    } else content.append(correction.render(doc));
    drawer.setContent(content); drawer.open();
  }

  function workspace() {
    if (directory) return directoryWorkspace();
    if (state.detail) return detailPage();
    const listed = state.list.state === 'ok' && !state.list.payload.absenceConfirmed;
    const addActions = listed
      ? actionGroup({
        label: '人と会社を加える',
        className: 'bb-pc-add',
        reasonId: 'bb-pc-add-reason',
        buttons: [
          actionButton('人を加える', can.createPerson, () => openCreateEntity('person'), { variant: 'primary', reasonId: 'bb-pc-add-reason', adds: true }),
          actionButton('会社を加える', can.createCompany, () => openCreateEntity('org'), { reasonId: 'bb-pc-add-reason', adds: true }),
        ],
      })
      : null;
    const children = [workspacePageHeader(doc, {
      crumbs: context.crumbs,
      title: '人と会社',
      lead: 'Graphに登録された人が、どの会社の人か、社内か社外か所属が分からないかを確かめます。行を押すと、その人・会社のページが開きます。',
      source: context.source,
    })];
    const hostNotice = sourceNotice ? workspaceHostNotice(doc, sourceNotice) : null;
    if (hostNotice) children.push(hostNotice);
    const notice = listNotice();
    if (notice) return [...children, notice];
    const stale = staleNotice(listStale, () => void controller.load({ keepDetail: true }));
    if (stale) children.push(stale);
    const payload = state.list.payload;
    if (payload.absenceConfirmed) {
      // Nothing is listed yet, so creating the first record is the next step.
      const empty = graphHostEmptyNotice(doc, emptyNotice)
        ?? workspaceNotice(doc, { label: '未登録', tone: 'info', role: 'status', text: 'Graphに人と会社の記録はまだありません。' });
      const first = actionGroup({
        label: '人と会社を加える',
        className: 'bb-pc-add',
        reasonId: 'bb-pc-add-reason',
        buttons: [
          actionButton('人を加える', can.createPerson, () => openCreateEntity('person'), { variant: 'primary', reasonId: 'bb-pc-add-reason', adds: true }),
          actionButton('会社を加える', can.createCompany, () => openCreateEntity('org'), { reasonId: 'bb-pc-add-reason', adds: true }),
        ],
      });
      return [...children, empty, first, correction.render(doc)];
    }
    // A new record's form opens right under the buttons that open it.
    return [...children, addActions, correction.render(doc), jumpLinks(payload), peopleSection(payload), companySection(payload), endedNote(payload)];
  }

  // -------------------------------------------------------------------------
  // The record's page

  /** The listed records of the opened record's kind, in the order the ledgers show them. */
  function listedIds(type) {
    if (state.list.state !== 'ok') return [];
    const payload = state.list.payload;
    if (type === 'org') return payload.companies.filter((company) => company.active).map((company) => company.id);
    const groups = groupPeople(payload);
    return [...groups.internal, ...groups.external.flatMap((group) => group.people), ...groups.unknown].map((person) => person.id);
  }

  function backToList() {
    const id = state.detail?.id;
    // A closed record's read must not open it again (INV-4).
    if (id) surface.detail(id).supersede();
    state.detail = null;
    creating = false;
    correction.close();
    pendingScroll = id ? { row: id } : null;
    controller.render();
  }

  function detailNav(entity) {
    const nav = makeElement(doc, 'nav', { className: 'bb-pc-detail-nav', attrs: { 'aria-label': '人と会社の一覧の中の位置' } });
    nav.append(button(doc, '← 人と会社の一覧へ', backToList, { className: 'bb-ws-button is-quiet bb-pc-back' }));
    const type = entity?.type === 'org' ? 'org' : 'person';
    const ids = listedIds(type);
    const index = entity ? ids.indexOf(entity.id) : -1;
    if (index >= 0) {
      const place = makeElement(doc, 'span', { className: 'bb-pc-detail-place' });
      place.append(
        makeElement(doc, 'span', { text: type === 'org' ? '会社' : '人' }),
        makeElement(doc, 'span', { className: 'bb-pc-count', text: `${index + 1} / ${ids.length}` }),
      );
      const step = (offset, text, label) => workspaceButton(doc, {
        text,
        variant: 'quiet',
        disabled: !ids[index + offset],
        attrs: { 'aria-label': label },
        onClick: () => { if (ids[index + offset]) void controller.openEntity(ids[index + offset]); },
      });
      nav.append(place, step(-1, '‹', '前へ'), step(1, '›', '次へ'));
    }
    return nav;
  }

  function detailHeadOf(entity, standing, company) {
    const head = makeElement(doc, 'header', { className: 'bb-pc-detail-head' });
    const mark = makeElement(doc, 'span', {
      className: `bb-pc-mark ${entity.type === 'org' ? 'bb-pc-company-mark' : 'bb-pc-person-mark'} bb-pc-tone-${markTone(entity.id)} bb-pc-detail-mark`,
      text: nameInitial(entity.name),
      attrs: { 'aria-hidden': 'true' },
    });
    const copy = makeElement(doc, 'div', { className: 'bb-pc-detail-copy' });
    const listed = state.list.state === 'ok' ? state.list.payload.people.find((person) => person.id === entity.id) : null;
    // The heading takes the focus when the page opens, so a keyboard or screen reader lands here.
    const title = makeElement(doc, 'h2', { text: listed?.isOwner ? `${entity.name}（あなた）` : entity.name, attrs: { tabindex: '-1' } });
    detailHead = title;
    const sub = [entity.type === 'org' ? '会社' : '人', standing, entity.type === 'org' && company ? `所属する人 ${company.memberIds.length}人` : null]
      .filter(Boolean).join(' · ');
    copy.append(title, makeElement(doc, 'p', { className: 'bb-pc-detail-sub', text: sub }));
    const summary = textOrNull(entity.summary);
    if (summary) copy.append(makeElement(doc, 'p', { className: 'bb-pc-detail-lead', text: summary }));
    head.append(mark, copy);
    return head;
  }

  /** What can be done to this record, gathered under its head. */
  function detailActions(entity, memberships) {
    const subject = { id: entity.id, type: entity.type, name: entity.name };
    const reasonId = 'bb-pc-detail-reason';
    const buttons = entity.type === 'org'
      ? [actionButton('所属する人を加える', can.addMembership, () => openMembership(entity), { variant: 'primary', reasonId, adds: true })]
      : [
        actionButton('所属を付ける', can.addMembership, () => openMembership(entity), { variant: 'primary', reasonId, adds: true }),
        ...memberships.filter((edge) => edge.active).map((edge) => actionButton(
          `「${edge.counterpart.name}」の所属を終える`,
          can.endMembership,
          () => openEndMembership(edge, entity),
          { reasonId },
        )),
      ];
    const fix = recordFixNote
      ? makeElement(doc, 'p', { className: 'bb-pc-action-note', text: recordFixNote })
      : (() => {
        const line = makeElement(doc, 'p', { className: 'bb-pc-action-note' });
        line.append(
          makeElement(doc, 'span', { text: '名前・別名・要約の間違いは、' }),
          makeElement(doc, 'a', { text: '情報と関係でこの記録を開いて直します', attrs: { href: correctionHref(entity.id) } }),
          makeElement(doc, 'span', { text: '。' }),
        );
        return line;
      })();
    const endNote = entity.type === 'org' && (can.endMembership || !writable)
      ? `${NO_DELETE_NOTE}所属する人の所属は、下の「所属する人」の各行で終えます。`
      : NO_DELETE_NOTE;
    return actionGroup({ label: entity.type === 'org' ? 'この会社への操作' : 'この人への操作', className: 'bb-pc-detail-actions', buttons, notes: [endNote, fix], subject, reasonId });
  }

  function detailFacts(entity, listed, company, ownId) {
    return workspaceDefinition(doc, [
      ...(entity.type === 'person' && listed ? [['区分', personStanding(listed, ownId)]] : []),
      ...(entity.type === 'person' && listed && personOrgNote(listed, ownId)
        ? [['記録上のメモ', `${personOrgNote(listed, ownId)}（人物の記録に文字で残っている会社名です。所属の記録ではありません）`]]
        : []),
      ...(entity.type === 'org' && entity.id === ownId ? [['区分', '自社']] : []),
      ...(company && company.kinds.length > 0 ? [['種類', company.kinds.map((item) => {
        const sources = item.sources.map((source) => ownKey(COMPANY_KIND_SOURCE_LABELS, source) ?? source).join('・');
        return `${ownKey(COMPANY_KIND_LABELS, item.kind) ?? item.kind}（${sources}から）`;
      }).join('、')]] : []),
      ...(company?.lifecycleStage ? [['記録上の段階', company.lifecycleStage]] : []),
      ['有効期間', validityLabel(entity, asOf())],
      ['ID', entity.id],
    ]);
  }

  function detailBlock(title, content) {
    const block = makeElement(doc, 'section', { className: 'bb-pc-detail-block', attrs: { 'aria-label': title } });
    block.append(makeElement(doc, 'h3', { text: title }));
    for (const item of [content].flat()) if (item) block.append(item);
    return block;
  }

  function detailPage() {
    const detail = state.detail;
    detailTop = null;
    detailHead = null;
    const notice = detail.state === 'loading'
      ? workspaceSkeleton(doc, { variant: 'drawer', count: 1, ariaLabel: '記録を読み込み中' })
      : graphStateNotice(doc, detail, { onRetry: () => void controller.openEntity(detail.id) });
    if (notice) {
      const nav = detailNav(null);
      detailTop = nav;
      return [nav, notice];
    }
    const { entity, outgoing, incoming } = detail.payload;
    const listed = state.list.state === 'ok' ? state.list.payload.people.find((person) => person.id === entity.id) : null;
    const ownId = state.list.state === 'ok' ? state.list.payload.ownCompany.id : null;
    const company = state.list.state === 'ok' && entity.type === 'org'
      ? state.list.payload.companies.find((item) => item.id === entity.id)
      : null;
    const standing = entity.type === 'person' && listed
      ? personStanding(listed, ownId)
      : entity.type === 'org' && entity.id === ownId ? '自社' : companyKindLabel(company) || null;
    const memberships = entity.type === 'org'
      ? incoming.filter((edge) => edge.relation === 'member_of')
      : outgoing.filter((edge) => edge.relation === 'member_of');
    const page = makeElement(doc, 'article', { className: 'bb-pc-detail', attrs: { 'aria-label': `${entity.type === 'org' ? '会社' : '人'}「${entity.name}」` } });
    detailTop = page;
    page.append(detailNav(entity), detailHeadOf(entity, standing, company));
    const stale = staleNotice(detail.stale, () => void controller.openEntity(entity.id, { keepCorrection: true }));
    if (stale) page.append(stale);
    const actions = detailActions(entity, memberships);
    if (actions) page.append(actions);
    // A membership form opens right under the actions that open it.
    const panel = correction.render(doc);
    if (panel) page.append(panel);
    // Without a rail of the host's, the facts stay on the page.
    if (layout.inline) page.append(detailBlock('詳細', detailFacts(entity, listed, company, ownId)));
    if (entity.type === 'org') {
      page.append(
        detailBlock('所属する人', edgeList(memberships, '所属する人の記録はありません。', { actions: (edge) => membershipActions(edge, entity) })),
        detailBlock('この会社のプロジェクト', edgeList(incoming.filter((edge) => edge.relation === 'owned_by'), 'この会社のプロジェクトの記録はありません。')),
        detailBlock('顧客・協業先として関わるプロジェクト', edgeList(outgoing.filter((edge) => edge.relation === 'related_to'), '顧客・協業先として関わるプロジェクトの記録はありません。', { roleLabel: relatedRoleLabel })),
      );
      if (company && company.deals.length > 0) page.append(detailBlock('提案中の案件', dealList(company.deals)));
    } else {
      page.append(
        // A person's memberships are ended from the actions under the head.
        detailBlock('所属', edgeList(memberships, '会社への所属の記録はありません。')),
        detailBlock('関わるプロジェクト', edgeList(outgoing.filter((edge) => edge.relation === 'participates_in' || edge.relation === 'accountable_for'), '関わるプロジェクトの記録はありません。')),
      );
    }
    return [page];
  }

  // -------------------------------------------------------------------------
  // Rail

  function edgeList(edges, empty, { roleLabel = textOrNull, actions } = {}) {
    if (edges.length === 0) return makeElement(doc, 'p', { className: 'bb-pc-empty', text: empty });
    const list = makeElement(doc, 'ul', { className: 'bb-pc-relation-list' });
    for (const edge of edges) {
      const item = makeElement(doc, 'li', { className: `bb-pc-relation${edge.active ? '' : ' is-ended'}` });
      const head = makeElement(doc, 'div', { className: 'bb-pc-relation-head' });
      head.append(makeElement(doc, 'strong', { text: edge.counterpart.name }), badge(doc, relationLabel(edge.relation), 'muted'));
      const source = provenanceSummary(edge.provenance);
      item.append(
        head,
        makeElement(doc, 'span', { className: 'bb-pc-relation-meta', text: [
          validityLabel(edge, asOf()),
          roleLabel(edge.role) ? `役割: ${roleLabel(edge.role)}` : null,
          `出典: ${source.kind}${source.reference ? `（${source.reference}）` : ''}`,
        ].filter(Boolean).join('　') }),
      );
      const controls = actions?.(edge) ?? [];
      if (controls.length > 0) {
        const row = makeElement(doc, 'div', { className: 'bb-pc-relation-actions' });
        row.append(...controls);
        item.append(row);
      }
      list.append(item);
    }
    return list;
  }

  function dealList(deals) {
    const list = makeElement(doc, 'ul', { className: 'bb-pc-relation-list' });
    for (const deal of deals) {
      const item = makeElement(doc, 'li', { className: 'bb-pc-relation' });
      item.append(makeElement(doc, 'strong', { text: deal.name ?? '名前の記録が無い案件' }));
      if (deal.stage) item.append(makeElement(doc, 'span', { className: 'bb-pc-relation-meta', text: `段階: ${deal.stage}` }));
      list.append(item);
    }
    return list;
  }

  function openEndMembership(edge, entity) {
    const person = entity.type === 'org' ? edge.counterpart.name : entity.name;
    const company = entity.type === 'org' ? entity.name : edge.counterpart.name;
    correction.openEdge(edge, {
      mode: 'end',
      title: '所属を終える',
      subject: `${person}の「${company}」への所属に終了日を入れます。記録は消さずに残り、終了日から先は一覧に出ません。`,
    });
  }

  /** On a company's page, each member's row ends that membership (a person's page has it under the head). */
  function membershipActions(edge, entity) {
    if (!can.endMembership || !edge.active) return [];
    return [button(doc, '所属を終える', () => openEndMembership(edge, entity))];
  }

  function openMembership(entity) {
    const label = entity.type === 'org' ? '所属する人を加える' : '所属を付ける';
    correction.openCreate(
      { id: entity.id, type: entity.type, name: entity.name },
      {
        relations: ['member_of'],
        relationNames: { member_of: '所属' },
        relationLabel: '関わり方',
        title: label,
        subject: entity.type === 'org' ? `「${entity.name}」に所属する人を選びます。` : `${entity.name}が所属する会社を選びます。`,
      },
    );
  }

  /** The rail: a guide while the ledgers show, the opened record's facts while its page shows. */
  function railContent() {
    const detail = state.detail;
    if (!detail) {
      return [workspaceDetailEmpty(doc, { mark: '人', title: '人か会社を選んでください', text: '一覧の行を押すと、その人・会社のページが開き、所属と関わるプロジェクト、できる操作が出ます。' })];
    }
    if (layout.inline || detail.state !== 'ok') return [];
    const { entity } = detail.payload;
    const listed = state.list.state === 'ok' ? state.list.payload.people.find((person) => person.id === entity.id) : null;
    const ownId = state.list.state === 'ok' ? state.list.payload.ownCompany.id : null;
    const company = state.list.state === 'ok' && entity.type === 'org'
      ? state.list.payload.companies.find((item) => item.id === entity.id)
      : null;
    return [workspaceRailBlock(doc, { title: '詳細', content: detailFacts(entity, listed, company, ownId) })];
  }

  /** After a render: bring the opened record's head, or the row it was opened from, into view. */
  function settleScroll() {
    const target = pendingScroll;
    if (!target) return;
    if (target.head) {
      if (!detailTop) return;
      // Settled only once the record is read: a loading or failed page is shown, but the move waits.
      if (detailHead) pendingScroll = null;
      detailTop.scrollIntoView?.({ block: 'start' });
      detailHead?.focus?.({ preventScroll: true });
      return;
    }
    pendingScroll = null;
    const key = String(target.row).replace(/["\\]/gu, '\\$&');
    const row = root.querySelector?.(`[data-key="${key}"]`);
    row?.scrollIntoView?.({ block: 'center' });
    row?.focus?.({ preventScroll: true });
  }

  // -------------------------------------------------------------------------
  // Controller

  const controller = Object.freeze({
    root,
    get state() {
      return state;
    },
    get correction() {
      return correction;
    },
    /** The last write's state (`confirmed_only` always), or null before any. */
    get lastWrite() {
      return lastWrite?.read() ?? null;
    },
    get surface() {
      return surface;
    },
    get attached() {
      return attachedView;
    },
    render() {
      if (disposed || !attachedView) return;
      // Reparenting a focused fallback input removes native focus. The header
      // slot keeps its input in place; standalone hosts restore only that input.
      const restoreSearch = directory && !onSearchControl && doc.activeElement === search;
      const selection = restoreSearch ? [search.selectionStart, search.selectionEnd] : null;
      layout.render(workspace(), directory ? [] : railContent());
      if (directory) renderDirectoryDrawer();
      settleScroll();
      if (restoreSearch) {
        search.focus?.({ preventScroll: true });
        if (Number.isInteger(selection[0]) && Number.isInteger(selection[1])) search.setSelectionRange?.(...selection);
      }
    },
    /**
     * Leaves the screen without forgetting it: the DOM, listeners and controls go, reads in
     * flight are superseded so they cannot reopen it (INV-4), and the last complete reads stay
     * in the caches for `attach()`.
     */
    detach() {
      if (disposed || !attachedView) return;
      attachedView = false;
      surface.list.detach();
      surface.list.supersede();
      if (state.detail?.id) surface.detail(state.detail.id).supersede();
      cleanupControls(); drawer?.dispose(); drawer = undefined; onSearchControl?.(null);
      searchComposing = false;
      root.replaceChildren?.();
      rail?.replaceChildren?.();
    },
    /** Comes back to the screen: the cached reads show at once, then are read again behind them. */
    attach({ revalidate = true } = {}) {
      if (disposed || attachedView) return;
      attachedView = true;
      surface.list.attach(onListSnapshot);
      const id = state.detail?.id;
      if (id) state.detail = detailFromSnapshot(id, surface.detail(id).read());
      controller.render();
      if (!revalidate) return;
      void controller.load({ keepDetail: true });
      if (id) void controller.openEntity(id, { keepCorrection: true });
    },
    destroy() {
      if (disposed) return;
      disposed = true; cleanupControls(); drawer?.dispose(); onSearchControl?.(null);
      stopInvalidation();
      surface.list.detach();
      if (ownsSurface) surface.dispose();
    },
    /** Back from a record's page to the ledgers, at the row it was opened from. */
    showList() {
      backToList();
    },
    /** Reads the ledgers.  Shown ledgers and the open record stay on screen while they are read again. */
    async load() {
      if (disposed) return;
      listCleared = null;
      const cache = surface.list;
      // With a complete read already shown this is a re-read behind it (revalidating), else the skeleton.
      const requestGen = cache.begin();
      const result = normalizePeopleAndCompanies(await client.read('/people-and-companies'));
      if (disposed) return;
      // A newer read, a write or leaving the screen has superseded this one: drop it (INV-4, INV-8).
      if (!settleRead(cache, requestGen, result)) return;
      if (initialEntityId && !state.detail && attachedView) {
        const id = initialEntityId;
        initialEntityId = undefined;
        await controller.openEntity(id);
      }
    },
    /**
     * Opens a record's page and moves to its head.  Choosing another record closes an open form
     * unless `keepCorrection`; reading the same record again (after a save) stays where it is.
     */
    async openEntity(id, { keepCorrection = false } = {}) {
      if (disposed) return;
      creating = false;
      if (!keepCorrection && correction.form && state.detail?.id !== id) correction.close();
      const previous = state.detail?.id;
      if (previous !== id) {
        pendingScroll = { head: true };
        // The record left behind must not come back with a late answer (INV-4).
        if (previous) surface.detail(previous).supersede();
      }
      const cache = surface.detail(id);
      const requestGen = cache.begin();
      // A record read before shows at once (revalidating); a new one shows the skeleton.
      state.detail = detailFromSnapshot(id, cache.read());
      controller.render();
      onDetailOpen?.({ id });
      const result = normalizeEntityDetail(await client.read(`/entities/${encodeURIComponent(id)}`));
      if (disposed) return;
      const settled = settleRead(cache, requestGen, result);
      if (!settled || state.detail?.id !== id) return;
      state.detail = detailFromSnapshot(id, cache.read());
      controller.render();
    },
  });

  surface.list.attach(onListSnapshot);
  if (autoLoad) void controller.load();
  return controller;
}

function normalizeEntityDetail(result) {
  if (result?.state !== 'ok') return result ?? INVALID;
  const payload = result.payload;
  if (!isEntityView(payload.entity)) return INVALID;
  for (const key of ['outgoing', 'incoming']) {
    if (!Array.isArray(payload[key]) || !payload[key].every(isEdgeView)) return INVALID;
  }
  return { state: 'ok', payload };
}
