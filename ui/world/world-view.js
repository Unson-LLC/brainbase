/*
 * World view (ledger P17, adopted 2026-10-04): the home's upper layer.
 *
 * A read-only 3D projection of two existing sources:
 *   - projects from the same Graph the other screens read (the organization
 *     Graph under C1, else this Mac's Graph; GET /api/extensions/world/businesses),
 *     top-level projects as cities and their sub-projects as districts, in the
 *     Graph's own kinds and statuses as the host's vocabulary names them;
 *   - the delegation map of the value-proof home (GET /api/value-proofs/home),
 *     drawn as buildings in the plaza, one per judgment kind.
 * Judgments do not record a project yet (W4), so every judgment building stands
 * in the plaza; nothing is assigned to a city by guesswork (P9).  The world
 * never writes. Selecting something opens its facts in the rail and hands off
 * to the existing screens.
 *
 * Inside a city (story-world-work-sites-and-gaps-v1) the host's Canonical Tasks
 * stand as small work sites around the plate, read only when the city is
 * opened.  A site's wall is its recorded state; a sign says something about it
 * cannot be seen from the records (an empty assignee field, no source link, a
 * review date passed); a dashed ring says the text names a person the assignee
 * field does not.  Above the cities, a sign counts the open work with such a
 * gap, and a grey sign says the work could not be read (never zero).
 *
 * A host may also give the tools a business uses (`businessExits`, story-world-business-exits-v1):
 * they are listed in the city details and stand as stations outside the district's gate.  The world
 * only links out to them; it never changes them.
 *
 * The world's sources (the businesses, and the judgments with their places) are read
 * through `ui/surface-cache.js` under `${orgId || 'personal'}:${personId}:${sessionEpoch}`.
 * Before the first complete read the common `workspaceSkeleton` stands in the stage.  A
 * host that keeps the cache (`surface`) gets the world drawn at once from the last
 * complete read on a revisit, read again behind it: a failed re-read says the drawn
 * world is not the latest (INV-2), and a newer answer is kept for the next drawing and
 * said to be there.  `detach()` drops reads in flight (INV-4); `attach()` reads again.
 * Sign-out, 401/403 or an organization switch clears the world (INV-1).
 */

import { createScene, webglSupport, STATE_LABELS, GAP_SHORT_TEXT } from './world-scene.js';
import { changesSince, cityMeasures, districtChanges, districtPulse, districtSnapshot, districtStage, groupJudgmentPlaces, isRegisteredKind, UNPLACED_REASON_TEXT, worldPulse } from './world-placement.js';
import { createDistrictView, DISTRICT_LEGEND } from './world-district.js';
import { createWorldCanvasUI, SKY_MODES, skyModeLabel, skyModeIconSvg } from './world-canvas-ui.js';
import { workCanvasNotes } from './world-canvas-notes.js';
import { WORK_STATES, createPulsePanel, readReasonShort, workCityBlocks, workGrowthBlock, workPickBlock, workSignBlocks, workSigns, workSiteBlocks, expireWorldAgent, placeWorldAgents, worldAgentAvatar, worldAgentBlockerText, worldAgentCardBlocks, worldAgentCityCode, worldAgentCounts, worldAgentPulseLine, worldAgentStateText, WORLD_AGENT_SOURCE_TEXT } from './world-work-rail.js';
import { exitLegend, exitsRailBlock, normalizeBusinessExits } from './world-exits.js';
import {
  endsSession, readJson, rejectionEndsSession,
  readMemoryStatus, readWaitingQueues, readWorldAgents,
  WORLD_AGENTS_READ_TIMEOUT_MS, fetchWorldAgents, worldBusinessesPath,
} from './world-sources.js';
import {
  CITY_RING, PLAZA_RADIUS, layoutCities,
  focusIdsFor, liveSites, purposeOf,
  isWaiting, judgmentText, proofIndex, rowLabel,
  memoryLines, waitingLines, waitingQueueLines, sameWorldSources,
} from './world-model.js';
import {
  makeWorkspaceElement as el,
  workspacePageHeader,
  workspaceRailHead,
  workspaceRailBlock,
  workspaceDefinition,
  workspaceDetailEmpty,
  workspaceButton,
  workspaceNotice,
} from '../../workspace-kit.js';
import { workspaceSkeleton } from '../../workspace-kit.js?capability=workspace-skeleton-v1';
import { createSurfaceCache } from '../../surface-cache.js';

export const WORLD_VIEW_CONTRACT_VERSION = 'brainbase.world-view.v0';
/** Optional full-canvas presentation; the standard host contract remains unchanged. */
export const WORLD_CANVAS_PRESENTATION_VERSION = 'brainbase.world-canvas.v1';
// The host reads moved to world-sources.js; their public names stay exported from here.
export { WORLD_AGENTS_READ_TIMEOUT_MS, fetchWorldAgents, worldBusinessesPath };

let legendPanelSequence = 0;

const BUSINESS_STATE_TEXT = Object.freeze({
  not_initialized: 'Graphがまだありません',
  migration_required: 'Graphの形式を移す必要があります',
  unavailable: 'Graphを読めません',
});

/*
 * The words the world draws with come from the host (`vocabulary` in the
 * businesses answer): the Graph's own kinds and statuses, labelled by the
 * owner's vocabulary when one is given.  Nothing here names an organization's
 * kinds.  Until the answer arrives, everything is unclassified and active.
 */
let worldVocabulary = { kinds: [], statuses: [] };
const kindEntry = (key) => worldVocabulary.kinds.find((entry) => entry.key === (key ?? null))
  ?? { key: key ?? null, label: key ?? '分類なし', definition: null, form: 'office', color: '#69746d' };
const statusEntry = (status) => worldVocabulary.statuses.find((entry) => entry.key === status) ?? null;
const statusPhase = (status) => statusEntry(status)?.phase ?? 'active';
const isFinished = (status) => statusPhase(status) === 'finished';
const SECTION_TEXT = Object.freeze({ needs_human: 'あなたに戻した', blocked: '止まった', continued: '聞かずに進めた', other: 'その他' });
const BASIS_TEXT = Object.freeze({ repository: '作業したリポジトリがこの事業に登録されている', code: '作業したリポジトリ名がこの事業のコードと同じ' });
const statusText = (status) => (status ? statusEntry(status)?.label ?? status : '未記録');

/** Lay out cities using the vocabulary from the current businesses response. */
export function layoutWorld(businesses) {
  return layoutCities(businesses, worldVocabulary.kinds, isFinished);
}

/** `exitSlot(business)` gives the node to show under a business for its tools, when the host gives them. */
function renderFallbackList(doc, root, businesses, rows, exitSlot = null) {
  const list = el(doc, 'div', { className: 'bb-world-fallback' });
  list.append(el(doc, 'h2', { text: '事業' }));
  const ul = el(doc, 'ul');
  for (const business of businesses) {
    const item = el(doc, 'li', { text: `${business.name}（${kindEntry(business.kind).label}・案件${business.engagements.length}件）` });
    if (exitSlot) item.append(exitSlot(business));
    ul.append(item);
  }
  list.append(ul, el(doc, 'h2', { text: '判断の種類' }));
  const ol = el(doc, 'ul');
  for (const row of rows) ol.append(el(doc, 'li', { text: `${rowLabel(row)}：${STATE_LABELS[row.state] ?? row.state}` }));
  list.append(ol);
  root.append(list);
}

/** Why the host has no judgments to give, in the words the screen shows. */
const JUDGMENT_UNAVAILABLE_TEXT = Object.freeze({
  judgment_journal_not_connected: '判断の記録は各メンバーのMacにあり、組織版には送らないため未接続です',
});
/** The same, short enough to stand in the row of the waiting list (story-world-clickable-honesty-v1 AC-03). */
const JUDGMENT_UNAVAILABLE_SHORT = Object.freeze({
  judgment_journal_not_connected: '各メンバーのMacにあり、組織版には送っていません',
});

/**
 * Where the selected city and work site are kept: the page address (`world_business`, `world_site`),
 * so leaving for another screen and coming back opens the same place.  A host may pass its own.
 */
function addressSelection() {
  return {
    read() {
      try {
        const params = new URLSearchParams(globalThis.location?.search ?? '');
        return { business: params.get('world_business'), site: params.get('world_site'), street: params.has('world_street') ? params.get('world_street') : null };
      } catch {
        return { business: null, site: null, street: null };
      }
    },
    write({ business, site, street = null }) {
      try {
        const url = new URL(globalThis.location.href);
        if (business) url.searchParams.set('world_business', business);
        else url.searchParams.delete('world_business');
        if (site) url.searchParams.set('world_site', site);
        else url.searchParams.delete('world_site');
        if (business && street !== null) url.searchParams.set('world_street', street);
        else url.searchParams.delete('world_street');
        globalThis.history?.replaceState(globalThis.history.state, '', `${url.pathname}${url.search}${url.hash}`);
      } catch {
        // Without an address the selection simply is not kept.
      }
    },
  };
}

/** The scope a local single-owner host reads under when it names none. */
export const WORLD_LOCAL_SCOPE = Object.freeze({ orgId: null, personId: 'owner', sessionEpoch: 'local' });
const WORLD_STALE_TEXT = '最新の内容を読み込めませんでした。描いているのは前回読み込んだ内容で、最新ではありません。';
const WORLD_NEWER_TEXT = '描いているのは前回読み込んだ内容です。新しい内容を読み込みました。この画面を開き直すと、新しい内容で描きます。';
const WORLD_INVALIDATED_TEXT = Object.freeze({
  'session-invalidated': 'ログインの状態が変わったため、描いていた世界を消しました。もう一度開いてください。',
  'scope-invalidated': '別の画面で表示の範囲が変わったため、描いていた世界を消しました。もう一度開いてください。',
});

/**
 * The read cache of the world's sources for one scope.  A host that wants the world drawn at
 * once on a revisit keeps it and passes it as `surface`, then disposes it when the
 * organization or the session changes.
 */
export function createWorldSurface(scope = WORLD_LOCAL_SCOPE, { window: host } = {}) {
  return createSurfaceCache(scope, { window: host });
}

/** 判断の履歴 in the local web (it was 今日, `#today`, until 2026-10-11; the shell still opens old links). */
function defaultJudgmentHref(decisionAttemptId) {
  return decisionAttemptId ? `#value-proofs?decision=${encodeURIComponent(decisionAttemptId)}` : '#value-proofs';
}

/**
 * @param {object} options
 * @param {(project: { id: string, code?: string | null }) => string} [options.projectHref] Where a business or
 *   engagement opens in the host's プロジェクトと関係者.  The local web opens `#projects?project=<id>`; an
 *   organization web passes its own route.
 * @param {(site: { task_id: string }) => string | null} [options.taskHref] Where a work site's task opens in the
 *   host's task screen (to check or correct it).  Without one the rail says it cannot be corrected here.
 * @param {(decisionAttemptId: string | null) => string} [options.judgmentHref] Where a judgment (or, with null,
 *   the list) opens in the host's 判断の履歴.  The local web opens `#value-proofs?decision=<id>`; an organization
 *   web passes its own route.
 * @param {'standard' | 'canvas'} [options.presentation] Canvas owns its accessible overlays and ignores the host rail.
 * @param {{ read(): { business: string | null, site: string | null, street?: string | null }, write(selection): void }} [options.selection]
 *   `street` is the gathering of work the viewer came close to (its purpose; '' for the unlabelled), or null.
 * @param {(business: object) => (BusinessExitsAnswer | Promise<BusinessExitsAnswer>)} [options.businessExits] The tools
 *   a business uses (story-world-business-exits-v1).  The answer is
 *   `{ status: 'complete'|'partial'|'failed'|'not_connected', read_at?, reason?, exits: [{ id, label, href,
 *   state: 'available'|'restricted'|'unknown'|'unavailable', note?, action?: { label, href }, attention?: { count?,
 *   label?, as_of? } }] }`.  `href` and `action.href` must be `https:` or a link inside the host (`/…`, `?…`);
 *   others are dropped and counted.  Without it the world is drawn exactly as before.
 * @typedef {{ status: string, read_at?: string, reason?: string, exits: object[] }} BusinessExitsAnswer
 * @param {() => (MemoryStatusAnswer | Promise<MemoryStatusAnswer>)} [options.memoryStatus] How the memory loop stands
 *   (story-world-memory-status-v1, ledger P18): last night's organizing and the memory candidates that wait for the
 *   owner.  The answer is `{ status: 'available'|'partial'|'not_connected', night?: { status:
 *   'completed'|'partial'|'failed'|'missing', finished_at? } | null, candidates?: { count } | null, review_href? }`.
 *   A part that is null was not read and is shown as unknown, never as zero.  Without it the world says 未接続.
 * @typedef {{ status: string, night?: object | null, candidates?: object | null, review_href?: string }} MemoryStatusAnswer
 */
export function createWorldView({ root, rail, page, presentation = 'standard', document: explicitDocument, fetcher, projectHref = (project) => `#projects?project=${encodeURIComponent(project.id)}`, taskHref = null, judgmentHref = defaultJudgmentHref, selection = addressSelection(), businessExits = null, memoryStatus = null, waitingQueues = null, worldAgents = null, scope = WORLD_LOCAL_SCOPE, surface: hostSurface, surfaceWindow }) {
  const exitsEnabled = typeof businessExits === 'function';
  /** The agents' projection once read: null while the host gives none (then nothing about agents is drawn). */
  let agentsProjection = null;
  let agentExpiryTimer = null;
  /** The cities' layout as first drawn (without the agents), so agents arriving later stand in the same world. */
  let worldLayout = null;
  const doc = explicitDocument ?? globalThis.document;
  const reducedMotion = Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const canvasMode = presentation === 'canvas';
  const wrap = el(doc, 'div', { className: `bb-world${canvasMode ? ' bb-world--canvas' : ''}` });
  let disposed = false;
  let canvasUI = null;
  const canvasNotes = new Map();
  const renderCanvasNotes = () => {
    if (!canvasUI || disposed) return;
    canvasUI.clearNotes();
    for (const note of canvasNotes.values()) canvasUI.addNote(note);
  };
  const setCanvasNote = (key, note) => {
    if (note) canvasNotes.set(key, note);
    else canvasNotes.delete(key);
    renderCanvasNotes();
  };
  function updateDistrictNotes(work) {
    for (const key of canvasNotes.keys()) if (key.startsWith('district:')) canvasNotes.delete(key);
    if (work) {
      for (const [index, { opens, ...note }] of workCanvasNotes(work).entries()) {
        canvasNotes.set(`district:${index}`, opens === 'city' ? { ...note, action: { label: '詳細を開く', onClick: openCurrentCityRail } } : note);
      }
    }
    renderCanvasNotes();
  }
  /** The details of the city the viewer is in, in the opened rail (a way down from its quests and its hall). */
  function openCurrentCityRail() {
    const business = current.code ? businessOf(current.code) : null;
    if (!business) return;
    // The whole city, not a street or a gap chosen before.
    if (current.focus) {
      current.focus = null;
      district?.focus(null);
    }
    renderCityRail(business, { revealFocus: true });
    canvasUI?.openRail();
  }
  root.append(wrap);
  let scene = null;

  // The sky follows the hour by default; the viewer can fix it to see the lit windows at night.
  // An icon button reusing the canvas sky artwork and labels, so both presentations behave alike (RQ-152).
  let skyIndex = 0;
  const skyButton = workspaceButton(doc, {
    variant: 'quiet',
    onClick: () => {
      skyIndex = (skyIndex + 1) % SKY_MODES.length;
      renderSkyButton();
      scene?.setSky(SKY_MODES[skyIndex].value);
      district?.setSky(SKY_MODES[skyIndex].value);
    },
  });
  skyButton.classList.add('bb-world-sky');
  const skyButtonIcon = el(doc, 'span', { className: 'bb-world-sky-icon', attrs: { 'aria-hidden': 'true' } });
  skyButton.append(skyButtonIcon);
  function renderSkyButton() {
    const mode = SKY_MODES[skyIndex].value;
    skyButtonIcon.innerHTML = skyModeIconSvg(mode);
    const label = skyModeLabel(mode);
    skyButton.setAttribute('aria-label', label);
    skyButton.setAttribute('title', label);
  }
  renderSkyButton();
  const header = workspacePageHeader(doc, {
    crumbs: page?.crumbs ?? ['あなたのBrainbase', '世界'],
    title: '世界',
    lead: '見るための画面で、ここからは何も書き換えません。',
    preserveLead: true,
    source: page?.source ?? null,
    actions: [
      skyButton,
      // Back to the whole world, keeping the city in hand (its ring and its rail stay).
      workspaceButton(doc, { text: '全体に戻る', onClick: () => goToWorld() }),
    ],
  });
  const notices = el(doc, 'div', { className: 'bb-world-hud', attrs: { 'aria-live': 'polite' } });
  const legend = el(doc, 'div', { className: 'bb-world-legend', attrs: { 'aria-label': '凡例' } });
  for (const [state, label] of Object.entries(STATE_LABELS)) {
    const chip = el(doc, 'span', { className: `bb-world-chip is-${state}`, text: label });
    legend.append(chip);
  }
  legend.append(el(doc, 'span', { className: 'bb-world-chip is-flag', text: '赤い旗＝任せたのに訂正・取り消し' }));
  // Shown once a city's work is open.
  const workLegend = el(doc, 'div', { className: 'bb-world-legend is-work', attrs: { 'aria-label': '仕事の凡例' } });
  workLegend.hidden = true;
  for (const state of WORK_STATES.slice(0, 3)) workLegend.append(el(doc, 'span', { className: `bb-world-chip is-work-${state.key}`, text: `${state.label}（記録上）` }));
  workLegend.append(
    el(doc, 'span', { className: 'bb-world-chip is-sign', text: '？の札＝把握できていないことがある' }),
    el(doc, 'span', { className: 'bb-world-chip is-ring', text: '破線の輪＝本文に人物（担当欄は未接続）' }),
    el(doc, 'span', { className: 'bb-world-chip is-road', text: '実線＝記録された関係・破線＝推定' }),
  );
  // The stations' legend, in the owner's words once the vocabulary is read (AC-08).
  const exitLegendList = el(doc, 'ul', { className: 'bb-world-exit-legend', attrs: { 'aria-label': '駅の見方' } });
  const renderExitLegend = () => exitLegendList.replaceChildren(...exitLegend(worldVocabulary).map(([className, text]) => el(doc, 'li', { className, text })));
  if (exitsEnabled) renderExitLegend();
  const stage = el(doc, 'div', { className: 'bb-world-stage' });
  const labelsLayer = el(doc, 'div', { className: 'bb-world-labels' });
  stage.append(labelsLayer);
  if (canvasMode) {
    wrap.append(stage);
    canvasUI = createWorldCanvasUI({
      doc, stage, reducedMotion,
      // Tier A: at most three actionable rows stand at the top; the standing limits gather behind one chip.
      questLimit: 3,
      context: {
        purpose: '事業と案件、関連する仕事を地図で確認します。',
        knownCityAction: 'プロジェクトを選ぶと、その事業の区画に入ります。',
        unavailableCity: '現在、選べる事業を確認できません。詳しい状況は「世界の見方」で確認できます。',
      },
      onReset: () => { goToWorld(); clearAll(); },
      onCity: (code) => {
        if (!code) { goToWorld(); clearAll(); return; }
        const business = businessOf(code);
        if (business) openCity(business, scene?.selectKey({ code })?.center ?? null);
      },
      onSky: (mode) => {
        skyIndex = Math.max(0, SKY_MODES.findIndex((entry) => entry.value === mode));
        renderSkyButton();
        scene?.setSky(SKY_MODES[skyIndex].value);
        district?.setSky(SKY_MODES[skyIndex].value);
      },
      onDismissTask: () => dismissTask(),
    });
    const help = el(doc, 'div');
    help.append(el(doc, 'p', { text: 'ドラッグで移動、ホイールで寄る・離れる、右ドラッグで回転。プロジェクトを選ぶと区画に入ります。右端から詳細と絞り込みを開けます。Escで詳細を閉じ、その後は通り・区画・全体の順に戻ります。ここから記録は書き換えません。' }));
    help.append(el(doc, 'p', { text: '左下の「いまの動き」は、見ている階層で中身が変わります。世界では仕事が進行中の事業、事業の中では仕事の進みと通り（仕事の集まり）ごとの様子、通りに寄ると、どのAIがどの仕事にいてどうしているかを出します。「進行中」「待ち」はタスクの記録の言葉です。AIを「動いている」と出すのは、進行中のタスクと5分以内の稼働の知らせが一致したときだけです。' }));
    help.append(legend, workLegend);
    workLegend.hidden = false;
    const list = el(doc, 'ul');
    for (const [, text] of DISTRICT_LEGEND) list.append(el(doc, 'li', { text }));
    help.append(list);
    if (exitsEnabled) help.append(exitLegendList);
    if (page?.source) help.append(el(doc, 'p', { text: page.source }));
    canvasUI.setHelp([help]);
  } else {
    const panelId = `bb-world-legend-${++legendPanelSequence}`;
    const legendPanel = el(doc, 'section', {
      className: 'bb-world-legend-panel',
      attrs: { id: panelId, 'aria-label': '世界の見方と凡例', tabindex: '-1' },
    });
    legendPanel.hidden = true;
    legendPanel.inert = true;
    workLegend.hidden = false;
    legendPanel.append(el(doc, 'p', { text: '事業をプロジェクト、案件を区画、判断の種類を広場の建物として描いています。プロジェクトを選ぶとその事業の区画に入り、仕事（タスク）が通りに面した現場として建ち、記録から把握できていないことが街の様子で見えます。' }), legend, workLegend, el(doc, 'p', { className: 'bb-world-legend-pulse', text: '左下の「いまの動き」は、世界・事業・通り（仕事の集まり）の順に、見ている階層の動きを出します。「進行中」「待ち」はタスクの記録の言葉で、AIを「動いている」と出すのは、進行中のタスクと5分以内の稼働の知らせが一致したときだけです。' }));
    const legendToggle = el(doc, 'button', {
      className: 'bb-world-legend-toggle', text: '？',
      attrs: { type: 'button', title: '世界の見方と凡例', 'aria-label': '世界の見方と凡例', 'aria-controls': panelId, 'aria-expanded': 'false' },
    });
    const setLegendOpen = (open) => {
      legendPanel.hidden = !open;
      legendPanel.inert = !open;
      legendToggle.setAttribute('aria-expanded', String(open));
      (open ? legendPanel : legendToggle).focus?.({ preventScroll: true });
    };
    legendToggle.addEventListener('click', () => setLegendOpen(legendPanel.hidden));
    legendPanel.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      setLegendOpen(false);
    });
    stage.append(notices, legendToggle, legendPanel);
    wrap.append(header, stage);
  }

  // --- the pulse panel: what moves at the scale the viewer is at (story-world-three-scales-v1) ------
  const pulsePanel = createPulsePanel(doc, {
    onWorld: () => { goToWorld(); clearAll(); },
    onCity: () => leaveStreet(),
    onEnterCity: (code) => {
      const business = businessOf(code);
      if (business) enterFromRail(business);
    },
    onStreet: (key) => {
      const business = businessOf(current.code);
      if (business) showStreet(business, key);
    },
    onSite: (taskId) => {
      const business = businessOf(current.code);
      if (business) openSiteById(business, taskId, { focus: true });
    },
    onFold: () => applyPulseInset(),
  });
  pulsePanel.hide();
  stage.append(pulsePanel.node);
  let pulseReady = false;
  let pulseShown = null;
  const NOT_CONNECTED_PULSE = 'この画面は仕事の記録につながっていないため、動きは出していません（動きが無いとは確認できません）。';
  /** Draws the panel for where the viewer is; a redraw with nothing changed is skipped (focus and scroll stay). */
  function refreshPulse() {
    if (disposed || !pulseReady) return;
    const business = current.level !== 'world' && current.code ? businessOf(current.code) : null;
    let view;
    if (!business) {
      view = { level: 'world', world: worldPulse(knownBusinesses, workSummaries), connected: workConnected, agents: worldAgentPulseLine(agentsProjection) };
    } else {
      const work = workCache.get(business.code);
      if (workConnected === false || work?.status === 'not_connected') view = { level: 'city', state: NOT_CONNECTED_PULSE };
      else if (!work) view = { level: 'city', state: null };
      else if (work.status !== 'ok' || !['complete', 'partial'].includes(work.reads.tasks.state)) view = { level: 'city', state: '仕事の記録を読めないため、動きは出していません（動きが無いとは確認できません）。' };
      else {
        const pulse = districtPulse(work.sites);
        const street = current.street !== null ? pulse.streets.find((entry) => entry.key === current.street) ?? null : null;
        if (current.street !== null && !street) {
          // The street is gone from the records read now: back to the whole district.
          current.street = null;
          current.focus = null;
        }
        const partial = work.reads.tasks.state === 'partial';
        view = street ? { level: 'street', street, sites: work.sites, partial } : { level: 'city', pulse, partial };
      }
    }
    const key = JSON.stringify([business?.code ?? null, view, business ? null : knownBusinesses.length]);
    if (key === pulseShown) return;
    pulseShown = key;
    if (view.level === 'world') pulsePanel.showWorld(view);
    else if (view.level === 'street') pulsePanel.showStreet({ business, ...view });
    else pulsePanel.showCity({ business, ...view });
    applyPulseInset();
  }
  function applyPulseInset() {
    scene?.setViewInset(pulseInset());
  }
  // A heartbeat grows old while the panel is open.
  const pulseTimer = setInterval(() => { if (current.level !== 'world') refreshPulse(); }, 30000);
  pulseTimer.unref?.();
  /** How much of the stage's left the open panel covers, so the district is framed clear of it. */
  const pulseInset = () => {
    const rect = pulsePanel.node.getBoundingClientRect?.();
    return pulsePanel.node.hidden || !rect?.width || rect.height < 80 ? 0 : rect.width + 40;
  };

  const onRootEscape = (event) => {
    if (!canvasMode || event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    if (!canvasUI.dismissOverlay()) goUp();
  };
  wrap.addEventListener('keydown', onRootEscape, true);

  let agentRailActive = false;
  function showRail(nodes, { agentDetail = false } = {}) {
    if (disposed) return;
    agentRailActive = agentDetail;
    if (canvasUI) canvasUI.showRail(nodes, { title: agentDetail ? 'AI の詳細' : undefined });
    else rail?.replaceChildren(...nodes);
  }
  /**
   * With nothing chosen, the rail lists the ways in (AC-19): one button per business, the ones with the
   * most work to check first. The count orders the list; it is not a score.
   */
  let workSummaries = {};
  const showEmptyRail = () => {
    if (!knownBusinesses.length) {
      showRail([workspaceDetailEmpty(doc, { mark: '◇', title: 'プロジェクトや建物を選ぶと、ここに出ます', text: 'ドラッグで移動、ホイールで寄る・離れる、右ドラッグで回転します。Escで全体に戻ります。' })]);
      return;
    }
    const noteOf = (business) => {
      const summary = workSummaries[business.code];
      if (!summary) return { text: workConnected === false ? '' : '仕事は区画で読みます', count: -1 };
      if (summary.state !== 'complete' && summary.state !== 'partial') return { text: '仕事を読めない（0件とは確認できません）', count: -1, muted: true };
      const needs = summary.needs_check?.length ?? 0;
      const signs = workSigns(summary);
      const parts = [...(needs ? [] : [Number.isInteger(summary.open) ? `未完了 ${summary.open}` : '未完了の件数は未確認']), ...signs.map((sign) => sign.text)];
      return { text: parts.join('・'), count: needs, signs: signs.length > 0 };
    };
    const rows = knownBusinesses
      .map((business) => ({ business, note: noteOf(business) }))
      .sort((a, b) => b.note.count - a.note.count || a.business.name.localeCompare(b.business.name, 'ja'));
    const list = el(doc, 'ul', { className: 'bb-world-entrances' });
    for (const { business, note } of rows) {
      const item = el(doc, 'li', { className: 'bb-world-entrance' });
      const button = workspaceButton(doc, { text: `${business.name}の区画に入る ›`, onClick: () => enterFromRail(business) });
      item.append(button);
      if (note.text) item.append(el(doc, 'span', { className: `bb-world-entrance-note${note.count > 0 ? ' is-check' : ''}${note.muted ? ' is-muted' : ''}`, text: note.text }));
      if (note.signs) item.append(workspaceButton(doc, { text: '札の意味 ›', variant: 'quiet', onClick: () => showSignMeaning(business) }));
      list.append(item);
    }
    showRail([
      workspaceRailHead(doc, { kicker: '区画の入口', title: 'どの区画に入りますか', lead: '下のボタン、または地図のプロジェクト（建物や名前）を押すと、その事業の区画に入ります。Escで一つ上に戻ります。' }),
      workspaceRailBlock(doc, { title: '事業', content: list }),
    ]);
  };
  // The businesses are not known yet here (the list is drawn again once the world is built).
  showRail([workspaceDetailEmpty(doc, { mark: '◇', title: 'プロジェクトや建物を選ぶと、ここに出ます', text: 'ドラッグで移動、ホイールで寄る・離れる、右ドラッグで回転します。Escで全体に戻ります。' })]);

  /**
   * What a city's signs mean (story-world-sign-meaning-v1): pressing 要確認 or 一部だけ読めた over a city
   * opens, without entering it, which gaps the open work shows and how to correct them, and why the
   * work was read only in part.  From there the district opens on one kind of gap.
   */
  function showSignMeaning(business) {
    if (!business) return;
    const summary = workSummaries[business.code];
    const blocks = workSignBlocks(doc, {
      summary,
      onEnter: () => enterFromRail(business),
      onSelectGap: (kind) => {
        enterFromRail(business);
        showFocus(business, { kind });
      },
    });
    if (!blocks.length) return;
    clearAll();
    showRail([
      workspaceRailHead(doc, { kicker: `${business.name}の札`, title: '札の意味と、次にすること', lead: '地図の札は、タスクの記録と、その読み込みの状態から出しています。' }),
      ...blocks,
      workspaceRailBlock(doc, { title: '', content: workspaceButton(doc, { text: '← 区画の入口に戻る', variant: 'quiet', onClick: () => showEntrances() }) }),
    ]);
    canvasUI?.openRail();
  }

  /** The entrances of the districts, the ones with the most work to check first, in the opened rail. */
  function showEntrances() {
    if (current.level !== 'world') goToWorld();
    clearAll();
    canvasUI?.openRail();
  }

  function enterFromRail(business) {
    const picked = scene?.selectKey({ code: business.code });
    openCity(business, picked?.center ?? null);
  }

  let proofs = new Map();
  let placement = { byBusiness: new Map(), unplaced: [] };
  /** Judgments the host kept back because they are not this organization's (organization mode only). */
  let withheld = 0;
  /** Whether the host gave judgments at all (an organization web does not: they stay on each Mac). */
  let judgmentsConnected = false;
  /** Why the judgments could not be read, for the plaza: `{ title, text, short }`, or null when read. */
  let judgmentsUnavailable = null;

  /** 判断の履歴 itself, by the host's own route (`#value-proofs` here, `?screen=value-proofs` in an organization web). */
  function historyLink() {
    return el(doc, 'a', { className: 'bb-world-rail-link', text: '「判断の履歴」で開く', attrs: { href: judgmentHref(null) } });
  }

  /** Descends to the same judgment in the host's 判断の履歴. */
  function decisionLink(decisionAttemptId) {
    const link = el(doc, 'a', { className: 'bb-world-rail-link', text: '「判断の履歴」でこの判断を開く', attrs: { href: judgmentHref(decisionAttemptId) } });
    return link;
  }

  /** Descends to the same project in プロジェクトと関係者 (the shell opens `#projects?project=`). */
  function projectLink(project, label) {
    return el(doc, 'a', { className: 'bb-world-rail-link', text: label, attrs: { href: projectHref(project) } });
  }

  /** 詳しく見る: the same project in プロジェクトと関係者. */
  function detailBlock(project, label) {
    const content = [projectLink(project, label)];
    return workspaceRailBlock(doc, { title: '詳しく見る', content });
  }

  function judgmentList(entries, describe) {
    const ul = el(doc, 'ul', { className: 'bb-world-rail-list' });
    const sorted = [...entries].sort((a, b) => String(b.item?.proof?.recorded_at ?? '').localeCompare(String(a.item?.proof?.recorded_at ?? '')));
    for (const entry of sorted.slice(0, 15)) {
      const li = el(doc, 'li');
      li.append(el(doc, 'span', { text: judgmentText(entry.item, entry.decision_attempt_id) }));
      li.append(el(doc, 'small', { className: 'bb-world-rail-note', text: describe(entry) }));
      li.append(decisionLink(entry.decision_attempt_id));
      ul.append(li);
    }
    return ul;
  }

  function cityJudgmentBlock(business) {
    const entries = placement.byBusiness.get(business.code) ?? [];
    if (entries.length === 0) {
      return workspaceRailBlock(doc, { title: 'この事業の判断', content: { text: 'この事業のリポジトリで作業した判断の記録はありません。' } });
    }
    return workspaceRailBlock(doc, {
      title: `この事業の判断（${entries.length}件）`,
      content: [
        judgmentList(entries, (entry) => `${SECTION_TEXT[entry.item?.section] ?? '状態不明'}・作業場所 ${entry.workspace}（${BASIS_TEXT[entry.basis]}）`),
        { text: '作業した場所で置いています。判断の対象とは違うことがあります。', className: 'bb-world-rail-caveat' },
      ],
    });
  }

  // --- which city and work site are open (story-world-work-sites-and-gaps-v1) ---
  let knownBusinesses = [];
  /** Whether the host has a task store: true, false (not connected), or null (not known yet / unreadable). */
  let workConnected = null;
  const workCache = new Map();
  const workRequests = new Map();
  const current = { code: null, siteId: null, level: 'world', focus: null, pendingSite: null, detachedSiteId: null, exitId: null, street: null, pendingStreet: null };

  /** Inside a city the notices fold away (they would cover it); its rail carries the sources and times. */
  function setLevel(level) {
    current.level = level;
    notices.hidden = level !== 'world';
    if (canvasMode && level === 'world') updateDistrictNotes(null);
    refreshPulse();
  }

  function setCurrent(code, siteId) {
    current.code = code;
    current.siteId = siteId;
    if (!siteId) current.detachedSiteId = null;
    canvasUI?.setCity(code);
    // The street is passed only while the viewer is close to one, so a host's own selection sees what it always did.
    selection?.write?.({ business: code, site: siteId, ...(code && current.street !== null ? { street: current.street } : {}) });
  }

  function businessOf(code) {
    return knownBusinesses.find((business) => business.code === code) ?? null;
  }

  // --- the tools a business uses (story-world-business-exits-v1) ----------------------------------
  /** Normalized answers by business code; a read in flight is kept so it is asked only once. */
  const exitsCache = new Map();
  const exitsRequests = new Map();
  /** Under each business in the list shown without 3D (AC-09). */
  const fallbackExitSlots = new Map();
  /** The stations of a business for the district: its read tools, or none until read. */
  const stationsFor = (code) => (exitsEnabled ? exitsCache.get(code)?.exits ?? [] : undefined);

  function fallbackExitSlot(business) {
    const slot = el(doc, 'div', { className: 'bb-world-fallback-exits' });
    fallbackExitSlots.set(business.code, slot);
    slot.append(exitsRailBlock(doc, { result: exitsCache.get(business.code) ?? null, vocabulary: worldVocabulary }).block);
    return slot;
  }

  function loadExits(business) {
    if (!exitsEnabled || disposed) return;
    const { code } = business;
    if (exitsCache.has(code) || exitsRequests.has(code)) return;
    const request = (async () => {
      try {
        return normalizeBusinessExits(await businessExits(business));
      } catch (error) {
        if (rejectionEndsSession(error)) endSession();
        return { ...normalizeBusinessExits({ status: 'failed', exits: [] }), reason: error instanceof Error ? error.message : 'request_failed' };
      }
    })();
    exitsRequests.set(code, request);
    void request.then((result) => {
      if (disposed || exitsRequests.get(code) !== request) return;
      exitsRequests.delete(code);
      exitsCache.set(code, result);
      fallbackExitSlots.get(code)?.replaceChildren(exitsRailBlock(doc, { result, vocabulary: worldVocabulary }).block);
      // AC-10: an answer for a city that is no longer open does not reopen it.
      if (current.code !== code) return;
      if (districtCode === code && district?.isOpen()) district.setExits(result.exits);
      if (canvasMode || current.level !== 'site') renderCityRail(business);
    });
  }

  /** A picked station: the city details open with that tool's row selected; nothing leaves the world. */
  function selectExit(business, exitId) {
    current.exitId = exitId;
    if (current.level === 'site') {
      canvasUI?.closeTask();
      setCurrent(business.code, null);
      setLevel('city');
    }
    renderCityRail(business, { revealExit: true });
    canvasUI?.openRail();
  }

  /** The registration, engagements, link out and judgments of a city (as before the work layer). */
  function cityRegistrationBlocks(business) {
    const blocks = [];
    const measures = cityMeasures(business, { isFinished, judgments: placement.byBusiness.get(business.code) ?? [] });
    const kind = kindEntry(business.kind);
    const kindText = kind.definition ? `${kind.label}（${kind.definition}）` : kind.label;
    const judgmentText = judgmentsConnected ? `・判断${measures.judgments}件` : '（判断は未接続）';
    blocks.push(workspaceRailBlock(doc, { title: '登録', content: workspaceDefinition(doc, [
      ['分類', kindText],
      ['状態', statusText(business.status)],
      ['コード', business.code],
      ['進行中の案件（プロジェクトの広さ）', `${measures.open}件${measures.finished ? `（完了・終了${measures.finished}件は記念公園）` : ''}`],
      ['最近30日の動き（高さ・明かり）', `決定${measures.decisions}件${judgmentText}`],
    ]) }));
    const ul = el(doc, 'ul', { className: 'bb-world-rail-list' });
    for (const engagement of business.engagements) {
      const li = el(doc, 'li', { text: `${engagement.name}（${statusText(engagement.status)}）` });
      li.append(projectLink(engagement, '開く'));
      ul.append(li);
    }
    blocks.push(workspaceRailBlock(doc, { title: '案件（区画）', content: business.engagements.length ? ul : { text: '登録された案件はありません' } }));
    blocks.push(detailBlock(business, '「プロジェクトと関係者」でこの事業を開く'));
    blocks.push(cityJudgmentBlock(business));
    return blocks;
  }

  function workBlocksFor(business) {
    if (workConnected === false) {
      return [workspaceRailBlock(doc, { title: '仕事', content: { text: 'この画面はタスクの正本に接続していないため、プロジェクトの中の仕事は描いていません。仕事の件数は未確認です。0件とは確認できません。' } })];
    }
    const work = workCache.get(business.code) ?? null;
    return workCityBlocks(doc, {
      business,
      work,
      onSelectGap: (kind) => showFocus(business, { kind }),
      onSelectStatus: (status) => showFocus(business, { status }),
      onReload: () => {
        workCache.delete(business.code);
        renderCityRail(business);
        void loadWork(business);
      },
    });
  }

  /** Brings a rail block the viewer just asked for into view (the rail may be scrolled down, or below the city). */
  function reveal(node) {
    try {
      // Only the rail's own scroller moves: scrollIntoView also scrolled the stage (overflow: hidden) and
      // shifted the whole map up.  Without such a scroller (a host rail in the page) the page scrolls.
      const style = (box) => globalThis.getComputedStyle?.(box)?.overflowY ?? '';
      let box = node?.parentElement ?? null;
      while (box && !/^(auto|scroll)$/u.test(style(box))) box = box.parentElement;
      if (!box) {
        node?.scrollIntoView?.({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' });
        return;
      }
      const top = node.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
      box.scrollTo({ top, behavior: reducedMotion ? 'auto' : 'smooth' });
    } catch {
      // Without scrolling the block is still in the rail.
    }
  }

  function renderCityRail(business, { revealFocus = false, revealExit = false } = {}) {
    const blocks = [workspaceRailHead(doc, { kicker: `事業・${kindEntry(business.kind).label}`, title: business.name, lead: business.purpose ?? undefined })];
    let focusBlock = null;
    const work = workCache.get(business.code);
    if (current.focus && work?.status === 'ok') {
      const ids = new Set(focusIdsFor(work, current.focus));
      const sites = work.sites.filter((site) => ids.has(site.task_id));
      const label = 'purpose' in current.focus
        ? current.focus.purpose ? `通り「${current.focus.purpose}」の仕事` : '何のための仕事か未記録の仕事'
        : current.focus.kind
          ? sites[0]?.gaps.find((gap) => gap.kind === current.focus.kind)?.label ?? current.focus.kind
          : `記録上の状態「${WORK_STATES.find((state) => state.key === current.focus.status)?.label ?? current.focus.status}」`;
      blocks.push(focusBlock = workPickBlock(doc, {
        title: `${label} ${sites.length}件`,
        sites,
        note: '該当する仕事を街の中で濃く、ほかを薄く出しています。選ぶと、その仕事の根拠が開きます。',
        onSelectSite: (taskId) => openSiteById(business, taskId, { focus: true }),
      }));
      blocks.push(workspaceRailBlock(doc, { title: '', content: workspaceButton(doc, { text: 'すべての仕事を表示', onClick: () => showFocus(business, null) }) }));
    }
    const growth = growthFor(business.code);
    if (growth) blocks.push(workGrowthBlock(doc, growth));
    blocks.push(...workBlocksFor(business));
    if (canvasMode && work?.status === 'ok' && ['complete', 'partial'].includes(work.reads.tasks.state)) {
      // The canvas objects have an equivalent keyboard/touch entry for every
      // actual record, including completed/cancelled work outside open-work filters.
      const directory = el(doc, 'details', { className: 'bb-world-task-directory' });
      directory.append(el(doc, 'summary', { text: `仕事を選ぶ（${work.reads.tasks.state === 'partial' ? '読めた範囲 ' : ''}${work.sites.length}件）` }));
      directory.append(workPickBlock(doc, { title: '仕事の記録', sites: work.sites, onSelectSite: (taskId) => openSiteById(business, taskId, { focus: true }) }));
      blocks.push(directory);
    }
    blocks.push(...cityRegistrationBlocks(business));
    let exitRow = null;
    if (exitsEnabled) {
      const tools = exitsRailBlock(doc, { result: exitsCache.get(business.code) ?? null, vocabulary: worldVocabulary, selectedId: current.exitId });
      blocks.push(tools.block);
      exitRow = tools.selectedRow;
    }
    showRail(blocks);
    if (revealFocus) reveal(focusBlock ?? blocks[0]);
    if (revealExit && exitRow) reveal(exitRow);
  }

  function showFocus(business, focus) {
    // Another way of picking work (a kind of gap, a state, or all of it) steps back from the street.
    if (current.street !== null) {
      current.street = null;
      district?.leaveStreet();
      setCurrent(current.code, current.siteId);
    }
    current.focus = focus;
    district?.focus(focusIdsFor(workCache.get(business.code), focus));
    renderCityRail(business, { revealFocus: true });
    refreshPulse();
  }

  /** Back from a work's details to its district or street, without leaving either. */
  function closeSite() {
    if (current.level !== 'site') return;
    canvasUI?.closeTask();
    district?.clearSelection();
    setCurrent(current.code, null);
    setLevel('city');
  }

  /**
   * The third scale: comes close to one gathering of work (a street; '' is the unlabelled lots).  Its work
   * stays vivid and the rest fades, and the panel says which agent is on which work and how.
   */
  function showStreet(business, key) {
    const work = workCache.get(business.code);
    if (work?.status !== 'ok' || !work.sites.some((site) => site.work.status !== 'cancelled' && (purposeOf(site) ?? '') === key)) return false;
    closeSite();
    current.street = key;
    current.focus = { purpose: key || null };
    setCurrent(business.code, null);
    district?.focus(focusIdsFor(work, current.focus));
    district?.enterStreet(key);
    renderCityRail(business);
    refreshPulse();
    return true;
  }

  function leaveStreet() {
    const business = current.code ? businessOf(current.code) : null;
    if (!business || current.street === null) return;
    closeSite();
    current.street = null;
    current.focus = null;
    setCurrent(business.code, null);
    district?.focus(null);
    district?.leaveStreet();
    renderCityRail(business);
    refreshPulse();
  }

  // --- the district grows (AC-22〜24): what changed since this viewer was last inside -------------
  // The last state seen is a per-viewer convenience kept in this browser; nothing is lost if it forgets.
  const districtGrowth = new Map();
  const snapshotKey = (code) => `brainbase.world.district.${code}`;
  function readSnapshot(code) {
    try {
      return JSON.parse(globalThis.localStorage?.getItem(snapshotKey(code)) ?? 'null');
    } catch {
      return null;
    }
  }
  function writeSnapshot(code, snapshot) {
    try {
      globalThis.localStorage?.setItem(snapshotKey(code), JSON.stringify(snapshot));
    } catch {
      // Without storage the district shows no changes next time.
    }
  }
  /** Compares against what this viewer last saw, then remembers what they see now. */
  function noteGrowth(code, work, previous) {
    const sites = liveSites(work);
    if (!sites) {
      districtGrowth.delete(code);
      return null;
    }
    const at = new Date().toISOString();
    const changes = districtChanges(previous, sites, at);
    const growth = { stage: districtStage(sites), changes, seen: districtSnapshot(sites, at) };
    districtGrowth.set(code, growth);
    writeSnapshot(code, growth.seen);
    return growth;
  }
  const growthFor = (code) => districtGrowth.get(code) ?? null;

  // AC-23: coming back from the task screen with the district open, read its work again and answer.
  async function recheckDistrict() {
    const code = current.level !== 'world' ? current.code : null;
    const business = code ? businessOf(code) : null;
    if (!business || (!canvasMode && !district?.isOpen())) return;
    const previous = growthFor(code)?.seen ?? readSnapshot(code);
    const request = Symbol(code);
    workRequests.set(code, request);
    const result = await readWorld(`/api/extensions/world/businesses/${encodeURIComponent(code)}/work`);
    if (disposed || workRequests.get(code) !== request) return;
    const work = result.ok ? result.data : { status: 'unavailable', reason: result.error };
    workCache.set(code, work);
    if (current.code !== code || current.level === 'world') return;
    updateDistrictNotes(work);
    scene?.showWork(code, work);
    refreshPulse();
    if (districtCode === code && district?.isOpen()) {
      district.refresh(business, work, { neighbours: new Map(knownBusinesses.map((entry) => [entry.code, entry.name])), exits: stationsFor(business.code) });
      const growth = noteGrowth(code, work, previous);
      district.celebrate(growth?.changes ?? null);
      district.focus(focusIdsFor(work, current.focus));
    }
    if (current.siteId) {
      const siteId = current.siteId;
      if (openSiteById(business, siteId, { select: false })) return;
      dismissTask();
      setCanvasNote('district:selection', { label: '選択中の仕事', tone: 'warning', summary: '選択中の仕事を現在の読込で確認できません', text: '選択中の仕事を現在の読み込み結果で確認できません。削除されたとは限りません。詳細から読み込み状態を確認してください。' });
    }
    renderCityRail(business);
  }

  const onVisible = () => {
    if (doc.visibilityState !== 'visible') return;
    scheduleAgentExpiry();
    void recheckDistrict();
  };
  // Hosts may hand in a document without events (tests, server rendering); the recheck is then off.
  doc.addEventListener?.('visibilitychange', onVisible);

  // --- inside a district (AC-11): the world rests behind it while it is open ---------------------
  let district = null;
  let districtCode = null;
  function enterDistrict(business, work) {
    if (!scene || !work || work.status === 'not_connected') return false;
    district ??= createDistrictView({
      doc,
      stage,
      reducedMotion,
      onPick: (site) => {
        const owner = businessOf(current.code);
        if (owner) openSite(owner, site);
      },
      onClear: () => {
        const owner = businessOf(current.code);
        if (owner && current.level === 'site') openCity(owner, null);
      },
      onEscape: goUp,
      focusSelection: !canvasMode,
      showChrome: !canvasMode,
      onProjectSelection: (anchor) => {
        if (anchor.taskId === current.siteId && current.detachedSiteId !== current.siteId) canvasUI?.setTaskAnchor(anchor);
        else if (!anchor.visible && !current.siteId) canvasUI?.setTaskAnchor({ visible: false });
      },
      // A street's sign lists its work; the hall and its plaza open what the business is for.
      onPickStreet: ({ key }) => {
        const owner = businessOf(current.code);
        if (owner) showStreet(owner, key);
      },
      onPickHall: () => {
        if (current.level === 'site') goUp();
        openCurrentCityRail();
      },
      ...(exitsEnabled ? {
        exitLegend: exitLegend(worldVocabulary),
        onPickExit: (exitId) => {
          const owner = businessOf(current.code);
          if (owner) selectExit(owner, exitId);
        },
      } : {}),
    });
    district.setSky(SKY_MODES[skyIndex].value);
    scene.setPaused(true);
    if (districtCode !== business.code || !district.isOpen()) {
      district.setViewInset({ left: pulseInset() });
      district.show(business, work, { neighbours: new Map(knownBusinesses.map((entry) => [entry.code, entry.name])), exits: stationsFor(business.code) });
      districtCode = business.code;
      if (current.street !== null) district.enterStreet(current.street);
      const growth = growthFor(business.code) ?? noteGrowth(business.code, work, readSnapshot(business.code));
      district.celebrate(growth?.changes ?? null);
    }
    district.focus(focusIdsFor(work, current.focus));
    return true;
  }

  function leaveDistrict() {
    if (!district?.isOpen()) return;
    district.hide();
    districtCode = null;
    scene?.setPaused(false);
  }

  async function loadWork(business) {
    if (workConnected === false || workCache.has(business.code)) return workCache.get(business.code) ?? null;
    const request = Symbol(business.code);
    workRequests.set(business.code, request);
    const result = await readWorld(`/api/extensions/world/businesses/${encodeURIComponent(business.code)}/work`);
    if (disposed || workRequests.get(business.code) !== request) return null;
    const work = result.ok ? result.data : { status: 'unavailable', reason: result.error };
    if (work?.status === 'not_connected') workConnected = false;
    workCache.set(business.code, work);
    if (current.code !== business.code) return work;
    if (current.level !== 'world') updateDistrictNotes(work);
    scene?.showWork(business.code, work);
    refreshPulse();
    if (current.level !== 'world') {
      if (districtCode === business.code && district?.isOpen()) {
        district.refresh(business, work, { neighbours: new Map(knownBusinesses.map((entry) => [entry.code, entry.name])), exits: stationsFor(business.code) });
        district.focus(focusIdsFor(work, current.focus));
      } else enterDistrict(business, work);
    }
    if (current.pendingStreet !== null && current.level !== 'world') {
      const street = current.pendingStreet;
      current.pendingStreet = null;
      showStreet(business, street);
    }
    if (current.pendingSite && current.level !== 'world') {
      const siteId = current.pendingSite;
      current.pendingSite = null;
      if (openSiteById(business, siteId)) return work;
      setCanvasNote('district:selection', { label: '選択中の仕事', tone: 'warning', summary: '保存された仕事を現在の読込で確認できません', text: '保存された仕事を現在の読み込みで確認できません。削除とは断定せず、区画の読み込み状態を確認してください。' });
    }
    if (current.level !== 'site') renderCityRail(business);
    return work;
  }

  /** Opens a city: its rail, and its district once its work is read (the district is where its work is). */
  function openCity(business, center, { zoom = 2.8 } = {}) {
    canvasUI?.closeTask();
    current.pendingSite = null;
    current.pendingStreet = null;
    if (current.code !== business.code) {
      current.focus = null;
      current.street = null;
      current.exitId = null;
      leaveDistrict();
    }
    setCurrent(business.code, null);
    setLevel('city');
    const work = workCache.get(business.code);
    updateDistrictNotes(work ?? null);
    if (districtCode === business.code && district?.isOpen()) {
      // Close to a street the view stays there; otherwise the standard presentation steps back to the gate.
      if (current.street !== null || canvasMode) district.clearSelection();
      else district.home();
      if (current.street !== null && !canvasMode) district.enterStreet(current.street);
      district.focus(focusIdsFor(work, current.focus));
    } else {
      if (center) scene?.flyTo(center.x, center.z, zoom);
      if (work) {
        scene?.showWork(business.code, work);
        enterDistrict(business, work);
      }
    }
    renderCityRail(business);
    loadExits(business);
    if (!work) void loadWork(business);
  }

  function openSite(business, site, { select = true, focus = false } = {}) {
    setCurrent(business.code, site.task_id);
    setLevel('site');
    const drawable = Boolean(scene && districtCode === business.code && site.work.status !== 'cancelled');
    const detached = !drawable || focus || (!select && current.detachedSiteId === site.task_id);
    current.detachedSiteId = detached ? site.task_id : null;
    if (select && drawable) district?.select(site.task_id);
    const work = workCache.get(business.code);
    const back = workspaceButton(doc, { text: `← ${business.name}の区画に戻る`, onClick: () => goUp() });
    const head = workspaceRailHead(doc, { kicker: `${business.name} の仕事（タスク）`, title: site.title, sub: `記録上：${site.work.label}${site.gaps.length ? `・把握できていないこと${site.gaps.length}種` : ''}` });
    const nodes = [head, ...(canvasMode && detached ? [el(doc, 'p', { text: drawable ? '一覧から選んだ仕事の記録を、地図の位置とは独立して表示しています。' : 'この仕事は地図上に描いていません。記録の詳細を表示しています。' })] : []), ...workSiteBlocks(doc, { business, site, readAt: work?.reads?.tasks?.read_at ?? null, taskHref })];
    if (canvasUI) {
      renderCityRail(business);
      // WebGL fallback keeps the complete task inspectable in the same nonmodal surface.
      if (detached) {
        const rect = stage.getBoundingClientRect();
        canvasUI.setTaskAnchor({ x: rect.width / 2, y: rect.height / 2, visible: true, unanchored: true });
      }
      canvasUI.showTask(nodes, { focus });
    } else {
      showRail([head, workspaceRailBlock(doc, { title: '', content: back }), ...nodes.slice(1)]);
      reveal(head);
    }
  }

  function openSiteById(business, taskId, options) {
    const work = workCache.get(business.code);
    const site = work?.status === 'ok' ? work.sites.find((entry) => entry.task_id === taskId) : null;
    if (!site) return false;
    openSite(business, site, options);
    return true;
  }

  function dismissTask() {
    canvasUI?.closeTask();
    district?.clearSelection();
    if (current.level !== 'site') return;
    const business = businessOf(current.code);
    setCurrent(current.code, null);
    setLevel('city');
    if (business) renderCityRail(business);
  }

  /** The whole world again, with the open city kept in hand (ring and rail stay). */
  function goToWorld() {
    canvasUI?.closeTask();
    current.pendingSite = null;
    current.pendingStreet = null;
    if (current.street !== null) {
      current.street = null;
      current.focus = null;
    }
    leaveDistrict();
    setLevel('world');
    if (current.code) {
      const business = businessOf(current.code);
      scene?.selectKey({ code: current.code });
      if (business) renderCityRail(business);
      setCurrent(current.code, null);
    } else {
      scene?.clearSelection();
      showEmptyRail();
    }
    scene?.resetView();
  }

  function clearAll() {
    scene?.clearSelection();
    canvasUI?.closeTask();
    current.pendingSite = null;
    current.pendingStreet = null;
    current.street = null;
    setCurrent(null, null);
    setLevel('world');
    current.focus = null;
    current.exitId = null;
    showEmptyRail();
  }

  /** One level up: a work site → its street or district, a street → its district, a district → the whole world (city kept), the world → nothing selected. */
  function goUp() {
    const business = current.code ? businessOf(current.code) : null;
    if (business && current.level === 'site') {
      if (canvasMode) { dismissTask(); return; }
      district?.clearSelection();
      openCity(business, null);
      return;
    }
    if (business && current.level === 'city' && current.street !== null) {
      leaveStreet();
      return;
    }
    if (business && current.level === 'city') {
      goToWorld();
      return;
    }
    scene?.clearSelection();
    clearAll();
    scene?.resetView();
  }

  function restoreSelection() {
    const saved = selection?.read?.() ?? {};
    const business = saved.business ? businessOf(saved.business) : null;
    if (!business) return;
    const picked = scene?.selectKey({ code: business.code });
    openCity(business, picked?.center ?? null);
    current.pendingStreet = typeof saved.street === 'string' ? saved.street : null;
    if (current.pendingStreet !== null && showStreet(business, current.pendingStreet)) current.pendingStreet = null;
    current.pendingSite = saved.site ?? null;
    if (current.pendingSite && openSiteById(business, current.pendingSite)) current.pendingSite = null;
  }

  async function loadWorkSummary(note) {
    const result = await readWorld('/api/extensions/world/work-summary');
    if (disposed) return;
    if (!result.ok) {
      note('仕事', `仕事の要約を読めません（${result.error}）。プロジェクトを選ぶと、その事業の仕事を読みにいきます。0件とは確認できません。`, 'warning', '仕事の要約：読込失敗', null, { incident: true });
      return;
    }
    if (result.data?.status === 'not_connected') {
      workConnected = false;
      refreshPulse();
      note('仕事', 'この画面はタスクの正本に接続していないため、プロジェクトの中の仕事は描いていません（0件とは確認できません）。', 'warning', '仕事：未接続（0件とは確認できません）', null, { tier: 'constraint' });
      return;
    }
    if (result.data?.status !== 'ok') {
      note('仕事', `仕事の要約を読めません（${result.data?.reason ?? result.data?.status ?? '理由不明'}）。0件とは確認できません。`, 'warning', '仕事の要約：読めない', null, { incident: true });
      return;
    }
    workConnected = true;
    const summaries = { ...(result.data.businesses ?? {}) };
    // An omitted business is missing data, not an unremarkable city with zero work.
    for (const business of knownBusinesses) {
      if (!summaries[business.code]) summaries[business.code] = { state: 'unavailable', reason: 'summary_missing', open: null, needs_check: null };
    }
    workSummaries = summaries;
    refreshPulse();
    if (current.level === 'world' && !current.code && !agentRailActive) showEmptyRail();
    scene?.setWorkSigns(summaries);
    const entries = Object.values(summaries);
    const readable = entries.filter((entry) => entry.state === 'complete' || entry.state === 'partial');
    const unreadable = entries.length - readable.length;
    const openKnown = readable.every((entry) => Number.isInteger(entry.open) && entry.open >= 0);
    const open = openKnown ? readable.reduce((sum, entry) => sum + entry.open, 0) : null;
    const needsKnown = readable.every((entry) => Array.isArray(entry.needs_check));
    const needs = readable.reduce((sum, entry) => sum + (entry.needs_check?.length ?? 0), 0);
    const cities = readable.filter((entry) => entry.needs_check?.length).length;
    const partial = readable.filter((entry) => entry.state === 'partial').length;
    // Which kinds of gap, across the businesses read: what is not visible, not how bad it is.
    const kinds = new Map();
    for (const entry of readable) for (const [kind, ids] of Object.entries(entry.gaps ?? {})) kinds.set(kind, (kinds.get(kind) ?? 0) + ids.length);
    const kindText = [...kinds].sort((a, b) => b[1] - a[1]).map(([kind, count]) => `${GAP_SHORT_TEXT[kind] ?? kind}${count}`).join('・');
    const parts = readable.length
      ? [needsKnown
        ? `未完了の仕事${open === null ? '（件数未確認）' : `${open}件`}のうち${needs}件（${cities}事業）に、記録から把握できていないことがあります（？の札${kindText ? `。内訳：${kindText}` : ''}）`
        : '仕事の要約に記録の要確認件数がなく、件数は未確認です']
      : [];
    if (unreadable) parts.push(`${readable.length ? '' : 'どの事業の仕事も読めませんでした。'}仕事を読めなかった事業${unreadable}件（灰色の札。0件とは確認できません）`);
    if (partial) parts.push(`一部だけ読めた事業${partial}件`);
    note('仕事', `${parts.join('。')}。「止まっている」という意味ではありません（${shortTimeText(result.data.as_of)}時点）。`);
    if (canvasMode) {
      if (!needsKnown) note('記録の確認件数', '仕事の要約に記録の要確認件数がありません。確認事項が0件とは確認できません。', 'warning', '記録の要確認件数：未確認');
      if (!openKnown) note('仕事の件数', '読めた仕事の要約に未完了件数の記録がありません。0件とは確認できません。', 'warning', '未完了の件数：未確認');
      if (unreadable) note('仕事の読込', `仕事を読めなかった事業${unreadable}件。0件とは確認できません。`, 'warning', `仕事が読めない事業 ${unreadable}件`);
      if (partial) {
        const reasons = [...new Set(readable.filter((entry) => entry.state === 'partial').map((entry) => readReasonShort(entry.reason) ?? '理由の記録なし'))].join('・');
        note('仕事の範囲', `一部だけ読めた事業${partial}件（${reasons}）。件数は読めた範囲です。区画の入口で、事業ごとの理由と次にすることを見られます。`, 'warning', `仕事が一部だけ読めた事業 ${partial}件（${reasons}）`, null, { action: { label: '理由を見る', onClick: showEntrances }, tier: 'constraint' });
      }
      if (needs) note('仕事の記録', `読めた未完了の仕事${needs}件（${cities}事業）に、記録から把握できていないことがあります。仕事の失敗や停止を意味しません。`, 'attention', `記録の要確認 ${needs}件・${cities}事業`, null, { action: { label: '区画を選ぶ', onClick: showEntrances } });
    }
  }

  function shortTimeText(value) {
    const at = Date.parse(value ?? '');
    if (!Number.isFinite(at)) return '時点不明';
    const date = new Date(at);
    const pad = (number) => String(number).padStart(2, '0');
    return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function onPick(data, position) {
    if (data.kind === 'agent') {
      showAgent(data.agent);
      return;
    }
    if (data.kind === 'agentHq' || data.kind === 'agentCluster') {
      showAgentsRail(data.kind === 'agentHq' ? 'hq' : 'all');
      return;
    }
    if (data.kind === 'site') {
      openSite(data.business, data.site);
      return;
    }
    if (data.kind === 'city') {
      openCity(data.business, position);
      return;
    }
    if (data.kind === 'engagement') {
      const business = data.business;
      setCurrent(business.code, null);
      setLevel('city');
      scene?.flyTo(position.x, position.z, 3.6);
      if (!workCache.has(business.code)) void loadWork(business);
      showRail([
        workspaceRailHead(doc, { kicker: `${business.name} の案件`, title: data.engagement.name, lead: data.engagement.summary ?? undefined }),
        workspaceRailBlock(doc, { title: '登録', content: workspaceDefinition(doc, [['状態', statusText(data.engagement.status)], ['Graph ID', data.engagement.id]]) }),
        detailBlock(data.engagement, '「プロジェクトと関係者」でこの案件を開く'),
        workspaceRailBlock(doc, { title: '', content: workspaceButton(doc, { text: `${business.name}の区画に入る`, variant: 'primary', onClick: () => openCity(business, position) }) }),
        cityJudgmentBlock(business),
      ]);
      canvasUI?.openRail();
      return;
    }
    if (data.kind === 'cityJudgments') {
      const business = data.business;
      setCurrent(business.code, null);
      scene?.flyTo(position.x, position.z, 3.2);
      showRail([
        workspaceRailHead(doc, { kicker: `${business.name} の判断所`, title: `判断 ${data.judgments.length}件`, lead: business.purpose ?? undefined }),
        cityJudgmentBlock(business),
        workspaceRailBlock(doc, { title: '詳しく見る', content: historyLink() }),
      ]);
      canvasUI?.openRail();
      return;
    }
    if (data.kind === 'judgment') {
      const { row, items } = data;
      setCurrent(null, null);
      scene?.flyTo(0, 0, 2.2);
      const blocks = [workspaceRailHead(doc, {
        kicker: `判断の種類・${STATE_LABELS[row.state] ?? row.state}`,
        title: rowLabel(row),
        sub: `最新 ${row.latest_recorded_at?.slice(0, 16).replace('T', ' ') ?? '不明'}`,
      })];
      blocks.push(workspaceRailBlock(doc, {
        title: '件数',
        content: workspaceDefinition(doc, [
          ['聞かずに進めた', `${row.counts.continued}件`],
          ['あなたに戻した', `${row.counts.returned}件`],
          ['評価済み', `${row.counts.rated}件`],
          ['訂正・取り消し', `${row.counts.corrected_or_reverted}件`],
        ]),
      }));
      const ul = el(doc, 'ul', { className: 'bb-world-rail-list' });
      for (const ref of items.slice(0, 12)) {
        const li = el(doc, 'li', { text: judgmentText(proofs.get(ref.decision_attempt_id), ref.decision_attempt_id) });
        li.append(decisionLink(ref.decision_attempt_id));
        ul.append(li);
      }
      blocks.push(workspaceRailBlock(doc, { title: '判断（新しい順）', content: items.length ? ul : { text: '判断はありません' } }));
      blocks.push(workspaceRailBlock(doc, {
        title: '詳しく見る',
        content: historyLink(),
      }));
      showRail(blocks);
      canvasUI?.openRail();
      return;
    }
    if (data.kind === 'plaza') {
      setCurrent(null, null);
      scene?.flyTo(0, 0, 2.2);
      const blocks = [workspaceRailHead(doc, {
        kicker: '広場',
        title: '判断の種類（全体）',
        lead: '広場には、判断の種類1つにつき建物が1つ建ちます。全事業の判断をまとめたもので、高さは件数、色は任せ方の状態です。事業ごとの判断は、各プロジェクトの判断所にあります。',
      })];
      if (judgmentsUnavailable) {
        // Not connected or unreadable: an empty plaza here is not zero judgments (P9).
        blocks.push(workspaceRailBlock(doc, {
          title: judgmentsUnavailable.title,
          content: { text: `${judgmentsUnavailable.text}広場に建物が無いのは、判断が0件だからではありません。` },
        }));
        showRail(blocks);
        canvasUI?.openRail();
        return;
      }
      blocks.push(workspaceRailBlock(doc, {
        title: `どの事業にも置けない判断（${placement.unplaced.length}件）`,
        content: placement.unplaced.length
          ? judgmentList(placement.unplaced, (entry) => `${UNPLACED_REASON_TEXT[entry.reason] ?? entry.reason}${entry.workspace ? `（作業場所 ${entry.workspace}）` : ''}`)
          : { text: 'ありません' },
      }));
      if (withheld) {
        blocks.push(workspaceRailBlock(doc, {
          title: `この世界に出していない判断（${withheld}件）`,
          content: { text: 'この組織の事業で作業したと確かめられない判断です。ほかの会社の仕事が混ざるため、内容も作業場所も出しません。「判断の履歴」では見られます。' },
        }));
      }
      blocks.push(workspaceRailBlock(doc, { title: '詳しく見る', content: historyLink() }));
      showRail(blocks);
      canvasUI?.openRail();
    }
  }

  // --- AI agents (story-world-agents-step1-v1): drawn only when the host gives the projection ------------
  /** One actionable row for the exceptions, or one for a failed read; the normal state stays in help only. */
  function agentNotes(note) {
    const pulse = worldAgentPulseLine(agentsProjection);
    if (agentsProjection.read === 'unavailable') {
      note('AI', `稼働中のAIを読めません（${agentsProjection.reason ?? '理由不明'}）。稼働未確認です。0件とは確認できません。${WORLD_AGENT_SOURCE_TEXT}。`, 'warning', 'AIの稼働：未確認（0件とは確認できません）', null, { incident: true });
      return;
    }
    const counts = worldAgentCounts(agentsProjection);
    const exceptions = [counts.needs_you ? `確認待ち ${counts.needs_you}体` : null, counts.blocked ? `停止中 ${counts.blocked}体` : null].filter(Boolean);
    const text = `${pulse.text}。${WORLD_AGENT_SOURCE_TEXT}。判断の記録（広場）とは別に、各事業の入口と共通本部に立っています。`;
    if (exceptions.length) note('AI', text, 'attention', `AI の動き：${exceptions.join('・')}`, null, { action: { label: '見る', onClick: () => showAgentsRail('exceptions') } });
    else note('AI', text);
  }
  /** The business (city) an agent's home stands in, a sub-project resolved to its parent city as on the map. */
  function agentBusiness(agent) {
    const code = worldAgentCityCode(agent.home, knownBusinesses);
    return code ? businessOf(code) : null;
  }
  function scheduleAgentExpiry() {
    clearTimeout(agentExpiryTimer);
    const now = Date.now();
    let next = Infinity;
    let changed = false;
    for (const agent of agentsProjection?.agents ?? []) {
      if (expireWorldAgent(agent, now)) {
        scene?.refreshAgent(agent);
        for (const node of wrap.querySelectorAll('[data-world-agent-state]')) {
          if (node.getAttribute('data-world-agent-state') !== agent.id) continue;
          node.textContent = worldAgentStateText(agent);
          const row = node.closest?.('.bb-world-agent-row');
          const card = node.closest?.('.bb-world-agent-state');
          for (const block of [row, card]) {
            block?.classList.remove('is-working', 'is-idle');
            block?.classList.toggle('is-stale', agent.look === 'stale');
            block?.classList.toggle('is-caution', agent.caution);
          }
        }
        changed = true;
      }
      if (agent.stale_at !== null) next = Math.min(next, agent.stale_at);
    }
    if (changed) refreshPulse();
    if (Number.isFinite(next)) {
      agentExpiryTimer = setTimeout(scheduleAgentExpiry, Math.min(next - now, 2147483647));
      agentExpiryTimer.unref?.();
    }
  }

  function showAgent(agent) {
    scene?.selectAgent(agent.id);
    const blocks = worldAgentCardBlocks(doc, agent, { businessName: agentBusiness(agent)?.name ?? null });
    const back = workspaceButton(doc, { text: 'AI一覧に戻る', onClick: () => showAgentsRail('all', { focus: agent.id }) });
    showRail([...blocks, back], { agentDetail: true });
    canvasUI?.openRail();
    const heading = blocks[0].querySelector('h2');
    heading.setAttribute('tabindex', '-1');
    heading.focus?.();
  }

  function agentList(agents, { showLocation = false } = {}) {
    const list = el(doc, 'ul', { className: 'bb-world-agent-list' });
    for (const agent of agents) {
      const item = el(doc, 'li');
      const button = el(doc, 'button', { className: `bb-world-agent-row is-${agent.look}${agent.caution ? ' is-caution' : ''}`, attrs: { type: 'button', 'data-world-agent-id': agent.id } });
      const state = el(doc, 'span', { className: 'bb-world-agent-row-state', text: worldAgentStateText(agent), attrs: { 'data-world-agent-state': agent.id } });
      const business = agent.zone === 'business' ? agentBusiness(agent) : null;
      const name = showLocation ? `${agent.name}（${business?.name ?? '共通本部'}）` : agent.name;
      button.append(worldAgentAvatar(doc, agent), el(doc, 'span', { className: 'bb-world-agent-name', text: name }), state, ...(worldAgentBlockerText(agent) ? [el(doc, 'span', { className: 'bb-world-agent-row-blocker', text: worldAgentBlockerText(agent), attrs: { 'data-world-agent-blocker': agent.id } })] : []));
      button.addEventListener('click', () => showAgent(agent));
      item.append(button);
      list.append(item);
    }
    return list;
  }

  /** The agents as a list in the rail: the exceptions, those at the headquarters, or all. */
  function showAgentsRail(which = 'all', { focus = null } = {}) {
    if (!agentsProjection) return;
    const agents = agentsProjection.agents.filter((agent) => which === 'exceptions' ? agent.look === 'needs_you' || agent.look === 'blocked' : which === 'hq' ? agent.zone === 'hq' || !agentBusiness(agent) : true);
    const list = agentList(agents);
    showRail([
      workspaceRailHead(doc, { kicker: 'AI の動き', title: which === 'hq' ? '共通本部' : which === 'exceptions' ? '確認待ち・停止中のAI' : 'AI' }),
      workspaceRailBlock(doc, { title: '', content: agents.length ? list : { text: 'ありません' } }),
      el(doc, 'p', { className: 'bb-world-agent-source', text: WORLD_AGENT_SOURCE_TEXT }),
    ], { agentDetail: true });
    canvasUI?.openRail();
    const buttons = [...list.querySelectorAll('.bb-world-agent-row')];
    (buttons.find((node) => node.getAttribute('data-world-agent-id') === focus) ?? buttons[0])?.focus?.();
  }

  /** Without 3D the agents are a list under the businesses, each opening the same card. */
  function renderAgentList(container) {
    const section = el(doc, 'div', { className: 'bb-world-fallback bb-world-agent-fallback' });
    section.append(el(doc, 'h2', { text: 'AI の動き' }), agentList(agentsProjection.agents, { showLocation: true }), el(doc, 'p', { className: 'bb-world-agent-source', text: WORLD_AGENT_SOURCE_TEXT }));
    container.append(section);
  }

  // --- the world's sources through the surface cache (INV-1〜4) ------------------------------------
  const surfaceHost = surfaceWindow ?? (typeof doc?.defaultView?.addEventListener === 'function' ? doc.defaultView : undefined);
  const sourcesCache = hostSurface ?? createWorldSurface(scope, { window: surfaceHost });
  const ownsSurface = !hostSurface;
  let attachedView = true;
  let worldNote = null;
  /**
   * Every read of this screen goes through here: a 401/403 on any of them (the sources, the work
   * summary, a district's work) ends the session for the scope, here and in other tabs (INV-1).
   * The host's readers (agents, memory, queues, exits) end it through endSession() in the same way.
   */
  async function readWorld(path) {
    const result = await readJson(fetcher, path);
    if (endsSession(result)) endSession();
    return result;
  }
  /** Ends the session for the scope: the cache is dropped here and in other tabs, and the world is cleared (INV-1). */
  function endSession() {
    sourcesCache.invalidate({ type: 'session-invalidated' });
  }
  /** Reads the businesses and the judgments with their places (one read of the world's sources). */
  async function readSources() {
    const businessesResult = await readWorld(worldBusinessesPath());
    if (disposed) return null;
    // A world drawn from an organization's Graph shows only that organization's judgments: the host keeps
    // the others (another company's work, or unknown) back and sends only how many it kept back.
    const organizationScoped = businessesResult.ok && businessesResult.data?.status === 'ok'
      && businessesResult.data.source?.authority === 'organization_graph';
    if (organizationScoped) {
      const scoped = await readWorld('/api/extensions/world/organization-judgments');
      const available = scoped.ok && scoped.data?.status === 'available';
      return {
        businessesResult,
        withheld: available ? scoped.data.withheld : 0,
        homeResult: available ? { ok: true, data: scoped.data.home } : scoped.ok ? { ok: true, data: { status: 'unavailable', reason: scoped.data?.reason } } : scoped,
        placesResult: available ? { ok: true, data: { status: 'available', places: scoped.data.places } } : { ok: true, data: { status: 'unavailable', reason: scoped.data?.reason } },
      };
    }
    const [homeResult, placesResult] = await Promise.all([
      readWorld('/api/value-proofs/home'),
      readWorld('/api/extensions/world/judgment-places'),
    ]);
    return { businessesResult, withheld: 0, homeResult, placesResult };
  }
  const sessionEnded = (sources) => [sources?.businessesResult, sources?.homeResult, sources?.placesResult].some(endsSession);
  /**
   * Settles one read of the sources: the businesses answering makes it complete (what the judgments
   * could not answer is drawn as such); a failed read is kept apart from the last complete one.
   */
  function settleSources(requestGen, sources) {
    if (!sources) return false;
    if (sessionEnded(sources)) {
      endSession();
      return false;
    }
    if (!sources.businessesResult.ok) return sourcesCache.fail(requestGen, { reason: sources.businessesResult.error, sources });
    return sourcesCache.accept(requestGen, { data: sources, isComplete: true });
  }
  /** Says once, in the notes, how the drawn world stands against the last re-read. */
  let freshnessLine = null;
  /** Takes back what the last re-read said about freshness: only the latest re-read is described. */
  function clearFreshness() {
    let removed = false;
    for (const key of [...canvasNotes.keys()]) {
      if (key.startsWith('最新:')) removed = canvasNotes.delete(key) || removed;
    }
    if (removed) renderCanvasNotes();
    freshnessLine?.remove?.();
    freshnessLine = null;
  }
  function noteFreshness(note, tone, textValue, summary) {
    clearFreshness();
    if (!note) return;
    freshnessLine = note('最新', textValue, tone, summary, null, tone === 'warning' ? { incident: true } : {}) ?? null;
  }
  /** Reads the sources again behind a world already drawn from the cache (revalidating). */
  async function revalidate(drawn) {
    if (disposed || !attachedView) return;
    const requestGen = sourcesCache.begin();
    const sources = await readSources();
    if (disposed) return;
    // A newer read or leaving the screen superseded this one: it is dropped (INV-4).
    if (!settleSources(requestGen, sources)) return;
    const snapshot = sourcesCache.read();
    if (snapshot.state === 'stale_error') {
      noteFreshness(worldNote, 'warning', `${WORLD_STALE_TEXT}（${snapshot.error?.reason ?? '理由不明'}）`, '最新ではありません');
    } else if (snapshot.state === 'ready' && !sameWorldSources(snapshot.data, drawn)) {
      noteFreshness(worldNote, 'attention', WORLD_NEWER_TEXT, '新しい内容があります');
    } else if (snapshot.state === 'ready') {
      // The re-read answered with what is drawn: an earlier 最新ではありません no longer holds.
      clearFreshness();
    }
  }
  let drawnSources = null;
  // Sign-out, 401/403 or an organization switch (here or in another tab) clears the world (INV-1).
  let stopInvalidation = sourcesCache.onInvalidate(function onInvalidate(event) {
    if (disposed) return;
    const reason = WORLD_INVALIDATED_TEXT[event?.type] ?? WORLD_INVALIDATED_TEXT['scope-invalidated'];
    teardown();
    // The standard presentation writes the rail outside root (showRail): it is this screen's, so it goes too.
    if (!canvasUI) rail?.replaceChildren();
    root.replaceChildren(workspaceNotice(doc, { label: '表示を消しました', tone: 'warning', text: reason, role: 'status' }));
  });

  let firstReadSkeleton = null;
  async function load() {
    // The host's readers are read under the same session: a 401/403 from any of them ends it (INV-1).
    const memoryRead = readMemoryStatus(memoryStatus, endSession);
    const queuesRead = readWaitingQueues(waitingQueues, endSession);
    const agentsRead = readWorldAgents(worldAgents, { onSessionEnd: endSession });
    const cached = sourcesCache.read();
    let sources;
    if (cached.isComplete) {
      // A revisit: the world is drawn at once from the last complete read, read again behind it.
      sources = cached.data;
      drawnSources = sources;
    } else {
      const skeleton = workspaceSkeleton(doc, { variant: 'cards', count: 3, ariaLabel: '世界を読み込み中' });
      // A first read dropped by leaving the screen is replaced by this one: one skeleton, not two.
      firstReadSkeleton?.remove?.();
      firstReadSkeleton = skeleton;
      stage.append(skeleton);
      const requestGen = sourcesCache.begin();
      sources = await readSources();
      skeleton.remove?.();
      if (disposed || !sources) return;
      // Left during the first read (or the session ended): its answer is dropped, not drawn (INV-4).
      if (!settleSources(requestGen, sources) || disposed) return;
      drawnSources = sources;
    }
    const { businessesResult, homeResult, placesResult } = sources;
    withheld = sources.withheld;
    notices.replaceChildren();
    const note = (label, textValue, tone = 'info', summary = null, link = null, { action = null, reason = null, tier = null, incident = false } = {}) => {
      if (canvasUI) {
        setCanvasNote(`${label}:${summary ?? 'detail'}`, { label, text: textValue, tone, summary, link, action, reason, tier, incident });
        return;
      }
      const line = el(doc, 'p', { className: `bb-world-hud-line is-${tone}`, attrs: tone === 'info' ? {} : { role: 'alert' } });
      line.append(el(doc, 'strong', { text: label }), el(doc, 'span', { text: textValue }));
      if (link) line.append(el(doc, 'a', { className: link.className, text: link.label, attrs: { href: link.href } }));
      notices.append(line);
      return line;
    };
    worldNote = note;
    if (cached.isComplete) void revalidate(drawnSources);
    const businessPayload = businessesResult.ok ? businessesResult.data : null;
    const businesses = businessPayload?.status === 'ok' ? businessPayload.businesses : [];
    if (businessPayload?.status === 'ok' && businessPayload.vocabulary) worldVocabulary = businessPayload.vocabulary;
    if (exitsEnabled) renderExitLegend();
    if (!businessesResult.ok || businessPayload?.status !== 'ok') {
      const reason = businessesResult.ok ? `${BUSINESS_STATE_TEXT[businessPayload?.status] ?? '状態不明'}（${businessPayload?.reason ?? '理由不明'}）` : `取得に失敗しました（${businessesResult.error}）`;
      note('事業', `${reason}。事業の件数は未確認です。0件とは確認できません。`, 'warning', '事業：読めない（0件とは確認できません）', null, { incident: true });
    } else {
      const extra = [];
      if (businessPayload.unplaced.length) extra.push(`親の事業がGraphに無い案件${businessPayload.unplaced.length}件は描いていません`);
      if (businessPayload.excluded.inactive) extra.push(`終了・統合済み${businessPayload.excluded.inactive}件は除外`);
      const sourceText = businessPayload.source.authority === 'organization_graph' ? `組織のGraph（${businessPayload.source.server}）` : 'このMacのGraph';
      const unclassified = businesses.filter((business) => !business.kind).length;
      if (unclassified) extra.push(`分類の無い事業${unclassified}件は「分類なし」として描いています`);
      if (businessPayload.vocabulary?.terms === 'unavailable') {
        extra.push('組織の用語を読めないため、分類の名前は語彙ファイルか値のままです');
        if (canvasMode) note('用語', '組織の用語を読めないため、分類の名前は語彙ファイルか値のままです。', 'warning', '組織の用語：読めない');
      }
      if (canvasMode && businessPayload.unplaced.length) note('案件', '親の事業がGraphに無い案件は描いていません。', 'warning', `親の事業が見つからない案件 ${businessPayload.unplaced.length}件`, null, { tier: 'constraint' });
      // The display filter keeps test and finished projects off the map; how many is said, never dropped silently.
      if (Number.isInteger(businessPayload.filtered_out_count) && businessPayload.filtered_out_count > 0) extra.push(`テスト用・終了した事業など${businessPayload.filtered_out_count}件は地図に出していません（記録は消していません）`);
      note('事業', `${sourceText}の事業${businesses.length}件・案件${businesses.reduce((sum, business) => sum + business.engagements.length, 0)}件。${extra.join('。')}${extra.length ? '。' : ''}`);
    }
    const home = homeResult.ok ? homeResult.data : null;
    const readable = home?.status === 'available' && Array.isArray(home.delegation_map?.rows);
    const rows = readable ? home.delegation_map.rows : [];
    if (!homeResult.ok || !readable) {
      const reason = homeResult.ok ? home?.reason ?? home?.status ?? '状態不明' : homeResult.error;
      judgmentsUnavailable = JUDGMENT_UNAVAILABLE_TEXT[reason]
        ? { title: '判断の記録：未接続', text: `${JUDGMENT_UNAVAILABLE_TEXT[reason]}。`, short: JUDGMENT_UNAVAILABLE_SHORT[reason] }
        : { title: '判断の記録：読めない', text: `判断の記録を読めません（${reason}）。判断の記録の件数は未確認です。0件とは確認できません。`, short: `理由：${reason}` };
      if (JUDGMENT_UNAVAILABLE_TEXT[reason]) note('判断', `${JUDGMENT_UNAVAILABLE_TEXT[reason]}。事業だけを描いています。`, 'warning', '判断の記録：未接続', null, { reason: judgmentsUnavailable.short, tier: 'constraint' });
      else note('判断', judgmentsUnavailable.text, 'warning', '判断の記録：読めない', null, { reason: judgmentsUnavailable.short, incident: true });
    } else {
      proofs = proofIndex(home);
      judgmentsConnected = true;
      const waiting = [...proofs.values()].filter(isWaiting).length;
      const places = placesResult.ok && placesResult.data?.status === 'available' ? placesResult.data.places : null;
      if (places) {
        // Only judgments the home lists are placed, so the world and 判断の履歴 count the same judgments.
        const known = places.filter((place) => proofs.has(place.decision_attempt_id)).map((place) => ({ ...place, item: proofs.get(place.decision_attempt_id) }));
        placement = groupJudgmentPlaces(known, businesses);
        const placed = known.length - placement.unplaced.length;
        const kept = withheld ? `この組織の事業で作業したと確かめられない判断${withheld}件は、この世界には出していません（「判断の履歴」で見られます）。` : '';
        note('判断', `${home.delegation_map.judged}件のうち${placed}件を作業した事業の判断所に、${placement.unplaced.length}件は事業が分からないため広場に。${kept}今あなたを待っている判断${waiting}件${waiting ? '（光の柱）' : ''}。`, waiting ? 'attention' : 'info', waiting ? `あなたを待っている判断 ${waiting}件` : null);
      } else {
        note('判断', `${home.delegation_map.judged}件。作業した場所を読めないため、事業には置かず広場の種類別だけで描いています（${placesResult.ok ? placesResult.data?.reason ?? '理由不明' : placesResult.error}）。今あなたを待っている判断${waiting}件。`, 'warning', '判断の作業場所：読めない');
      }
    }
    if (judgmentsConnected) {
      for (const line of waitingLines(proofs, judgmentHref)) note('待っている判断', line.text, 'attention', line.summary, line.link);
    }
    const queues = await queuesRead;
    if (disposed) return;
    for (const line of waitingQueueLines(queues)) note('待っている', line.text, line.tone, line.summary, line.link);
    const rowItems = new Map(rows.map((row) => [row.key, Array.isArray(row.items) ? row.items : []]));
    const memory = await memoryRead;
    if (disposed) return;
    for (const line of memoryLines(memory)) note('記憶', line.text, line.tone, line.summary, line.link, { tier: line.tier ?? null });
    // The agents' read is optional: the world is drawn now with whatever it answered so far (nothing while it
    // is still pending), and the agents are added to it when it answers (applyAgents below).
    const AGENTS_PENDING = Symbol('pending');
    const agentsEarly = await Promise.race([agentsRead, Promise.resolve(AGENTS_PENDING)]);
    if (disposed) return;
    const agentsPending = agentsEarly === AGENTS_PENDING;
    agentsProjection = agentsPending ? null : agentsEarly;
    if (agentsProjection) agentNotes(note);
    scheduleAgentExpiry();
    /** Draws the agents that arrived after the world: the banner row, the list or the figures, and the pulse line. */
    const applyAgents = (projection) => {
      if (disposed || !projection) return;
      agentsProjection = projection;
      scheduleAgentExpiry();
      agentNotes(note);
      if (scene && worldLayout) scene.addAgents(placeWorldAgents(projection, worldLayout, { plazaRadius: PLAZA_RADIUS, cityRing: CITY_RING }));
      else if (fallbackStage) renderAgentList(fallbackStage);
      refreshPulse();
    };
    let fallbackStage = null;
    const lateAgents = () => {
      if (agentsPending) void agentsRead.then(applyAgents);
    };

    knownBusinesses = businesses;
    canvasUI?.setCities(businesses, current.code);
    const webgl = webglSupport(doc);
    if (webgl !== 'ok') {
      if (webgl === 'slow') note('表示', 'この環境ではGPUを使えず、3Dの描画が非常に遅いため、一覧で出しています。', 'warning', '3D表示が遅い環境・一覧表示');
      else note('表示', 'この環境では3Dを表示できないため、一覧で出しています。', 'warning', '3D表示を利用できません・一覧表示');
      const exitSlot = exitsEnabled ? fallbackExitSlot : null;
      fallbackStage = stage;
      if (canvasMode) {
        renderFallbackList(doc, stage, businesses, rows, exitSlot);
        if (agentsProjection) renderAgentList(stage);
        pulseReady = true;
        refreshPulse();
        showEmptyRail();
        restoreSelection();
        void loadWorkSummary(note);
      } else {
        stage.classList.add('is-fallback');
        renderFallbackList(doc, stage, businesses, rows, exitSlot);
        if (agentsProjection) renderAgentList(stage);
      }
      for (const business of exitsEnabled ? businesses : []) loadExits(business);
      lateAgents();
      return;
    }
    scene = createScene({
      doc, stage, labelsLayer, reducedMotion, onPick, onClear: clearAll, onEscape: goUp,
      kindEntry, statusPhase, statusText, isFinished,
      hasKind: (kind) => isRegisteredKind(worldVocabulary.kinds, kind),
      onSign: (business, code) => showSignMeaning(business ?? knownBusinesses.find((entry) => entry.code === code) ?? null),
    });
    scene.setSky(SKY_MODES[skyIndex].value);
    scene.buildPlaza(rows, rowItems, (row) => (rowItems.get(row.key) ?? []).filter((ref) => isWaiting(proofs.get(ref.decision_attempt_id))).length, Date.now(), { state: judgmentsUnavailable ? judgmentsUnavailable.title.replace('判断の記録：', '') : null });
    const layout = layoutWorld(businesses);
    worldLayout = { ...layout };
    // The agents' places come first, so the land reaches their headquarters (nothing changes without them).
    const agentPlaces = agentsProjection ? placeWorldAgents(agentsProjection, layout, { plazaRadius: PLAZA_RADIUS, cityRing: CITY_RING }) : null;
    if (agentPlaces) layout.extent = agentPlaces.extent;
    scene.buildCities(layout, placement.byBusiness, agentPlaces?.hq ? [{ x: agentPlaces.hq.x, z: agentPlaces.hq.z, size: Math.max(agentPlaces.hq.width, agentPlaces.hq.depth) }] : []);
    if (agentPlaces) scene.buildAgents(agentPlaces);
    showChangesSinceLastVisit(note, businesses, rows);
    knownBusinesses = businesses;
    pulseReady = true;
    refreshPulse();
    applyPulseInset();
    if (!current.code) showEmptyRail();
    restoreSelection();
    void loadWorkSummary(note);
    lateAgents();
  }

  /**
   * What moved since this viewer last opened the world (a per-viewer convenience kept in this browser;
   * nothing is lost if the browser forgets it).
   */
  function showChangesSinceLastVisit(note, businesses, rows) {
    const key = 'brainbase.world.lastVisit';
    let lastVisit = null;
    try {
      lastVisit = globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      lastVisit = null;
    }
    const changes = changesSince(lastVisit, businesses, placement.byBusiness, rows);
    try {
      globalThis.localStorage?.setItem(key, new Date().toISOString());
    } catch {
      // Without storage the world simply shows no marks next time.
    }
    if (!changes) {
      note('前回から', '初めての表示です。次に開いたときから、前回から動きがあった所に光の印を出します。');
      return;
    }
    const names = new Map(businesses.map((business) => [business.code, business.name]));
    const cityNames = changes.cities.map((code) => names.get(code) ?? code);
    const last = new Date(changes.since);
    const pad = (value) => String(value).padStart(2, '0');
    const when = `${pad(last.getMonth() + 1)}/${pad(last.getDate())} ${pad(last.getHours())}:${pad(last.getMinutes())}`;
    if (cityNames.length === 0 && changes.plaza.length === 0) {
      note('前回から', `前回（${when}）から、新しい決定や判断はありません。`);
      return;
    }
    const parts = [
      cityNames.length ? `プロジェクト：${cityNames.join('・')}` : null,
      changes.plaza.length ? `広場の判断の種類${changes.plaza.length}つ` : null,
    ].filter(Boolean);
    note('前回から', `前回（${when}）から動きがあった所に光の印を出しています。${parts.join('、')}。`, 'attention');
    scene?.markChanges(changes);
  }

  function teardown() {
    disposed = true;
    stopInvalidation();
    clearInterval(pulseTimer);
    clearTimeout(agentExpiryTimer);
    doc.removeEventListener?.('visibilitychange', onVisible);
    wrap.removeEventListener?.('keydown', onRootEscape, true);
    canvasUI?.dispose();
    district?.dispose();
    scene?.dispose();
    if (ownsSurface) sourcesCache.dispose();
  }

  void load();
  return {
    get surface() { return sourcesCache; },
    get attached() { return attachedView; },
    /** Leaves the screen without forgetting the world: a read in flight is dropped (INV-4). */
    detach() {
      if (disposed || !attachedView) return;
      attachedView = false;
      sourcesCache.supersede();
    },
    /** Comes back: the drawn world stays, and its sources are read again behind it. */
    attach({ revalidate: again = true } = {}) {
      if (disposed || attachedView) return;
      attachedView = true;
      if (again && drawnSources) void revalidate(drawnSources);
      // The first read was dropped when the screen was left: nothing is drawn, so read it now.
      else if (!drawnSources) void load();
    },
    dispose() {
      if (disposed) return;
      teardown();
    },
  };
}

export const screen = Object.freeze({
  id: 'world',
  label: '世界',
  usesGraph: false,
  rail: true,
  source: '手元のGraph・判断journal（読み取りのみ）',
  mount(container, context) {
    const root = context.document.createElement('div');
    root.className = 'bb-shell-page';
    container.append(root);
    return createWorldView({ root, rail: context.rail, page: context.page, document: context.document, fetcher: context.fetcher });
  },
});
