/*
 * Shell of the local single-owner Web host (`brainbase web:serve`).
 *
 * It renders the organization edition's layout — a dark left rail with the
 * brand, the navigation and the source (data directory, Graph format,
 * organization Graph), a paper workspace, and a right detail rail for the
 * selected item — and mounts one screen per nav item. Each screen gets its own
 * rail slot and the page context (breadcrumb and source label) to put in its
 * page head, as the organization edition's screens do.  Only
 * screens that exist are listed.  A screen that reads the Graph is not
 * mounted until the host reports Graph v2; a v1 Graph shows the migration
 * commands instead of zero items, and the host never migrates by itself.
 *
 * Public screens are listed in LOCAL_WEB_SCREENS. Private products pass an
 * extended `screens` list through LocalWebHostOptions.extensions.
 */

import { createGraphProjectsView } from './graph-projects-view.js';
import { createGraphRegistryView } from './graph-registry-view.js';
import { createGraphOntologyView } from './graph-ontology-view.js';
import { createPeopleAndCompaniesView } from './people-and-companies-view.js';
import { createObjectiveEditorController } from './objective-editor.js';
import { createObjectiveEditorHttpPort } from './objective-editor-http-port.js';
import { createJudgmentHistoryUI } from './judgment-history.js';
import { createMeetingMinutesUI } from './meeting-minutes.js';
import { createMeetingMinutesStorageExtension } from './meeting-minutes-storage.js';
import { createMeetingMinutesLineageExtension } from './meeting-minutes-lineage-http.js';
import { createWorldModelView } from './world-model-view.js';
import { createPersonalMemoryUI, parsePersonalMemoryRoute, personalMemoryRouteTarget } from './personal-memory.js';
import { createPersonalMemoryHttpPort } from './personal-memory-http-port.js';
import { createGraphClient } from './graph-view-shared.js';
import { installNativeScrollbars } from './native-scrollbars.js';
import { browserAreaStorage, createAreaMemory, createAreaNav } from './area-nav.js';
import { renderOnboardingChecklist } from './onboarding-checklist.js';

export const LOCAL_WEB_SHELL_CONTRACT_VERSION = 'brainbase.local-web-shell.v1';

const GRAPH_FORMAT_LABELS = Object.freeze({
  ready: (graph) => (graph.format === 'v2' ? 'v2' : String(graph.format ?? '不明')),
  migration_required: () => 'v1（移行が必要）',
  not_initialized: () => '未作成',
  unreadable: () => '読み取れません',
});

const UNREADABLE_LABELS = Object.freeze({
  authorization_denied: '読む権限がない',
  scope_violation: '扱える範囲の外',
});

// Stroke icons from the organization edition's sprite (apps/web/public/index.html).
const NAV_ICON_PATHS = Object.freeze({
  'value-proofs': ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5', 'M12 7v5l4 2'],
  objectives: ['M12 4 3 20h18z', 'M12 9v5m0 3h.01'],
  projects: ['M3 6.5h7l2 2h9v10H3z', 'M3 6.5v-2h7l2 2'],
  graph: ['M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.2 1.2', 'M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.2-1.2'],
  minutes: ['M6 3.5h9l3 3V20.5H6z', 'M15 3.5v4h3', 'M9 12h6m-6 3h6'],
  // Two people (the organization edition's 人と会社 uses the same shape).
  people: ['M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', 'M2.5 20a6.5 6.5 0 0 1 13 0', 'M16 4.5a3.5 3.5 0 0 1 0 6.5', 'M18 14a6.5 6.5 0 0 1 3.5 6'],
  // マイメモリ (ledger D15): one person and a lock, seen only by the owner.
  memory: ['M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', 'M3.5 20a6.5 6.5 0 0 1 10-5.5', 'M15 15h6v5h-6z', 'M16.5 15v-1.5a1.5 1.5 0 0 1 3 0V15'],
  // Kinds of information and how they connect (settings, ledger D14): three linked boxes.
  ontology: ['M4 4h6v6H4z', 'M14 14h6v6h-6z', 'M14 4h6v6h-6z', 'M10 7h4', 'M17 10v4'],
  // World view (extension id `world`, ledger P17).
  world: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M3 12h18', 'M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z'],
  // 設定 (ledger D10): the organization edition's gear.
  'area:settings': ['M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
});
// Screens without their own icon (for example a private product's extension).
const DEFAULT_NAV_ICON_PATHS = Object.freeze(['M5 20V10m7 10V4m7 16v-7']);
const SVG_NS = 'http://www.w3.org/2000/svg';

// The menu's sections (brainbase-project ledger D10, 2026-10-17 revision): the
// destinations themselves under small headings, in the organization edition's
// order, with 設定 at the bottom. Screens OSS Personal does not have are not
// listed. `screenId` makes the heading open that screen (プロジェクトと関係者);
// `area` turns the section's screens into one line with tabs (設定). Inside a
// section, `order` lists the screens first in that order.
const NAV_SECTIONS = Object.freeze([
  Object.freeze({ id: 'meetings', label: '会議', order: ['minutes'] }),
  Object.freeze({ id: 'project', label: 'プロジェクト', screenId: 'projects', order: ['objectives'] }),
  Object.freeze({ id: 'explore', label: '調べる', order: ['value-proofs', 'graph', 'people', 'memory'] }),
  Object.freeze({ id: 'settings', label: null, placement: 'footer', order: ['ontology'], area: Object.freeze({ label: '設定', defaultScreen: 'ontology', icon: 'area:settings' }) }),
]);

const sectionOf = (screen) => NAV_SECTIONS.find((section) => section.id === screen.section) ?? null;

// Menu order only: the screens' own order (and so the first screen) stays as given.
// Screens without a section keep their place — those before the first sectioned
// screen come first (a leading extension such as the world), the rest come after
// the sections and before 設定.
function navAreas(screens) {
  const own = (screen, section = null) => ({ id: screen.id, label: null, screenIds: [screen.id], icon: screen.id, ...(section ? { section } : {}) });
  const firstSectioned = screens.findIndex((screen) => sectionOf(screen));
  const leading = firstSectioned === -1 ? [...screens] : screens.slice(0, firstSectioned);
  const trailing = firstSectioned === -1 ? [] : screens.slice(firstSectioned).filter((screen) => !sectionOf(screen));
  const sectioned = NAV_SECTIONS.map((section) => {
    const members = screens.filter((screen) => screen.section === section.id && screen.id !== section.screenId);
    const rank = (screen) => {
      const index = section.order.indexOf(screen.id);
      return index === -1 ? section.order.length + members.indexOf(screen) : index;
    };
    const ordered = members.toSorted((a, b) => rank(a) - rank(b));
    if (ordered.length === 0) return { section, areas: [] };
    if (section.area) {
      return { section, areas: [{ id: section.id, label: section.area.label, defaultScreen: section.area.defaultScreen, screenIds: ordered.map((screen) => screen.id), icon: section.area.icon, section: section.id }] };
    }
    return { section, areas: ordered.map((screen) => own(screen, section.id)) };
  });
  const main = sectioned.filter(({ section }) => section.placement !== 'footer').flatMap(({ areas }) => areas);
  const footer = sectioned.filter(({ section }) => section.placement === 'footer').flatMap(({ areas }) => areas);
  return [...leading.map((screen) => own(screen)), ...main, ...trailing.map((screen) => own(screen)), ...footer];
}

// The sections handed to the menu part; a heading opens its screen only when that screen exists.
function navSections(screens) {
  return NAV_SECTIONS.map((section) => ({
    id: section.id,
    label: section.label,
    placement: section.placement ?? 'main',
    ...(section.screenId && screens.some((screen) => screen.id === section.screenId) ? { screenId: section.screenId } : {}),
  }));
}

function makeIcon(doc, id) {
  const paths = NAV_ICON_PATHS[id] ?? DEFAULT_NAV_ICON_PATHS;
  const create = (tag) => (typeof doc.createElementNS === 'function' ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag));
  const svg = create('svg');
  svg.setAttribute('class', 'bb-shell-icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = create('path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

function makeElement(doc, tag, { className, text, attrs = {} } = {}) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = String(text);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    element.setAttribute(name, value === true ? '' : String(value));
  }
  return element;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Parses the local shell's hash target without treating query data as a
 * screen id.  Only the Graph screen accepts an entity target; all other
 * screens deliberately discard query parameters.
 */
export function parseLocalWebTarget(target) {
  const raw = typeof target === 'string' ? target.replace(/^#/, '') : '';
  const separator = raw.indexOf('?');
  const requested = separator < 0 ? raw : raw.slice(0, separator);
  if (!requested) return { screenId: null, entityId: null };
  // 判断の履歴 was called 今日 (`#today`) until 2026-10-11; old links still open it.
  const screenId = requested === 'today' ? 'value-proofs' : requested;
  const query = separator < 0 ? '' : raw.slice(separator + 1);
  const params = new URLSearchParams(query);
  // 判断の履歴 accepts one judgment to open (`decision` = decision_attempt_id) and
  // プロジェクトと関係者 one project (`project` = Graph project id); other screens ignore them.
  const decisionId = screenId === 'value-proofs' ? params.get('decision')?.trim() || null : null;
  const projectId = screenId === 'projects' ? params.get('project')?.trim() || null : null;
  // マイメモリ keeps its filters and the opened memory (never the search words).
  const memoryRoute = screenId === 'memory' ? parsePersonalMemoryRoute(params) : null;
  return {
    screenId,
    entityId: screenId === 'graph' ? params.get('entity_id')?.trim() || null : null,
    ...(decisionId ? { decisionId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(memoryRoute ? { memoryRoute } : {}),
  };
}

function graphSourceReader(context) {
  const client = createGraphClient({ fetcher: context.fetcher, basePath: '/api/graph', token: context.token });
  return async (source) => {
    if (!isRecord(source) || source.kind !== 'local_graph'
      || typeof source.entity_id !== 'string' || !source.entity_id.trim()
      || typeof source.entity_type !== 'string' || !source.entity_type.trim()) {
      return { state: 'unavailable', reason: 'source_contract_invalid' };
    }
    const result = await client.read(`/entities/${encodeURIComponent(source.entity_id)}`);
    if (result.state === 'error') {
      if (result.status === 404 || result.code === 'entity_not_found') return { state: 'not_found' };
      if (result.status === 403 || result.code === 'authorization_denied' || result.code === 'scope_violation') return { state: 'forbidden' };
      if (result.code === 'entity_id_ambiguous') return { state: 'ambiguous' };
      return { state: 'unavailable', reason: result.code };
    }
    if (result.state !== 'ok' || !isRecord(result.payload?.entity)) return { state: 'unavailable', reason: 'source_response_invalid' };
    const entity = result.payload.entity;
    if (entity.id !== source.entity_id || entity.type !== source.entity_type) {
      return { state: 'unavailable', reason: 'source_target_mismatch' };
    }
    if (source.digest && entity.digest !== source.digest) {
      return { state: 'unavailable', reason: 'source_digest_mismatch' };
    }
    // The local Graph response currently exposes a content digest, not a
    // revision number.  A requested version is therefore linkable only when
    // the provider returns the same explicit version field.
    if (source.version) {
      const currentVersion = entity.version ?? entity.revision ?? null;
      if (!currentVersion || currentVersion !== source.version) {
        return { state: 'unavailable', reason: 'source_version_mismatch' };
      }
    }
    return { state: 'available' };
  };
}

function makePage(container, context) {
  const page = makeElement(context.document, 'div', { className: 'bb-shell-page' });
  container.append(page);
  return page;
}

// The history controller owns cancellation and authorization failure handling
// for each source read, including requests nested inside the host adapters.
function judgmentSourceFetcher(context, { signal, onUnauthorized } = {}) {
  return async (path, init) => {
    const response = await context.fetcher(path, { ...init, signal });
    if ([401, 403].includes(response?.status)) onUnauthorized?.();
    return response;
  };
}

/** Names of judgment references from the local Graph, under the host's current access. */
function judgmentReferenceLabelReader(context) {
  return async (references, options) => {
    const client = createGraphClient({ fetcher: judgmentSourceFetcher(context, options), basePath: '/api/graph', token: context.token });
    const labels = new Map();
    await Promise.all(references.map(async ({ ref }) => {
      const result = await client.read(`/entities/${encodeURIComponent(ref)}`);
      const entity = result.state === 'ok' && isRecord(result.payload?.entity) ? result.payload.entity : null;
      const name = entity && entity.id === ref && typeof entity.name === 'string' ? entity.name.trim() : '';
      if (name) labels.set(ref, name);
    }));
    return labels;
  };
}

function personalMemoryPort(context) {
  return createPersonalMemoryHttpPort({ fetcher: context.fetcher, token: context.token });
}

/** The opening of each used memory, for 判断の履歴's 本人の考え; the local host has one owner. */
function personalMemoryResolver(context) {
  return async (refs, options) => {
    const port = personalMemoryPort({ ...context, fetcher: judgmentSourceFetcher(context, options) });
    const list = await port.listMemories({});
    if (list.status !== 'ok') throw new Error(list.reason);
    const wanted = new Set(refs);
    const found = new Map();
    for (const item of list.items) {
      if (!wanted.has(item.id)) continue;
      found.set(item.id, { excerpt: item.text, href: `#${personalMemoryRouteTarget({ memoryId: item.id })}` });
    }
    return found;
  };
}

function mountToday(container, context) {
  return createJudgmentHistoryUI({
    root: makePage(container, context),
    rail: context.rail,
    page: context.page,
    document: context.document,
    fetcher: context.fetcher,
    token: context.token,
    basePath: '/api/judgment-history',
    resolveReferenceLabels: judgmentReferenceLabelReader(context),
    resolvePersonalMemory: personalMemoryResolver(context),
  });
}

function mountPersonalMemory(container, context) {
  return createPersonalMemoryUI({
    root: makePage(container, context),
    rail: context.rail,
    page: context.page,
    document: context.document,
    port: personalMemoryPort(context),
    judgmentHref: (decisionId) => `#value-proofs?decision=${encodeURIComponent(decisionId)}`,
    candidatesCommand: 'brainbase onboard:candidates',
    route: context.initialEntityId ?? undefined,
    onRouteChange: context.navigate
      ? (route, options) => context.navigate(personalMemoryRouteTarget(route), options)
      : undefined,
  });
}

function mountMeetingMinutes(container, context) {
  const versionActionExtensions = [];
  if (context.meetingMinutesStorage) versionActionExtensions.push(createMeetingMinutesStorageExtension({
      fetcher: context.fetcher,
      token: context.token,
      basePath: '/api/meeting-minutes',
      defaultExternal: context.meetingMinutesStorage.defaultExternal,
    }));
  if (context.meetingMinutesLineage) versionActionExtensions.push(createMeetingMinutesLineageExtension({
    fetcher: context.fetcher,
    token: context.token,
    basePath: '/api/meeting-minutes-lineage',
    candidateDefaults: context.meetingMinutesLineage.candidateDefaults,
  }));
  return createMeetingMinutesUI({
    root: makePage(container, context),
    rail: context.rail,
    page: context.page,
    document: context.document,
    fetcher: context.fetcher,
    token: context.token,
    basePath: '/api/meeting-minutes',
    versionActionExtensions,
  });
}

function renderUnreadableObjectives(doc, slot, payload) {
  slot.replaceChildren();
  const count = Number.isInteger(payload?.unreadable?.count) ? payload.unreadable.count : 0;
  if (count <= 0) return;
  const reasons = (Array.isArray(payload.unreadable.codes) ? payload.unreadable.codes : [])
    .map((code) => UNREADABLE_LABELS[code] ?? code).join('、');
  slot.append(makeElement(doc, 'p', {
    className: 'bb-shell-notice is-warning',
    text: `読めない目的が${count}件あります${reasons ? `（${reasons}）` : ''}。読めた目的だけを一覧にしています。`,
    attrs: { role: 'alert' },
  }));
}

function mountObjectives(container, context) {
  const doc = context.document;
  const page = makePage(container, context);
  const unreadable = makeElement(doc, 'div', { className: 'bb-shell-slot' });
  const editorRoot = makeElement(doc, 'div', { className: 'bb-shell-objectives' });
  const worldRoot = makeElement(doc, 'div', { className: 'bb-shell-world-model' });
  // The unreadable-objectives notice belongs under the objectives, not above the page head.
  page.append(editorRoot, unreadable, worldRoot);
  const port = createObjectiveEditorHttpPort({
    fetcher: context.fetcher,
    token: context.token,
    onListResult: (payload) => renderUnreadableObjectives(doc, unreadable, payload),
  });
  const editor = createObjectiveEditorController({
    root: editorRoot,
    rail: context.rail,
    page: context.page,
    port,
    // The principal is decided by the host from the local Graph owner.
    context: {},
    canEdit: true,
    constraintsEditable: false,
    storyLinks: false,
  });
  const worldModel = createWorldModelView({
    root: worldRoot,
    rail: context.rail,
    document: doc,
    fetcher: context.fetcher,
    token: context.token,
  });
  return { editor, worldModel };
}

function mountGraphScreen(screenId, createView, extra = {}) {
  return (container, context) => {
    const viewRoot = makeElement(context.document, 'div');
    makePage(container, context).append(viewRoot);
    return createView({
      root: viewRoot,
      rail: context.rail,
      page: context.page,
      document: context.document,
      fetcher: context.fetcher,
      token: context.token,
      initialEntityId: context.initialEntityId,
      ...(typeof extra === 'function' ? extra(context) : extra),
    });
  };
}

export const LOCAL_WEB_SCREENS = Object.freeze([
  Object.freeze({ id: 'value-proofs', label: '判断の履歴', section: 'explore', usesGraph: false, rail: true, source: '判断の記録', mount: mountToday }),
  Object.freeze({ id: 'minutes', label: '議事録', section: 'meetings', usesGraph: false, rail: true, source: '正本の議事録', mount: mountMeetingMinutes }),
  Object.freeze({ id: 'objectives', label: '目的と現状', section: 'project', usesGraph: true, rail: true, source: '手元のGraph', mount: mountObjectives }),
  Object.freeze({ id: 'projects', label: 'プロジェクトと関係者', section: 'project', usesGraph: true, rail: true, source: '手元のGraph', mount: mountGraphScreen('projects', createGraphProjectsView) }),
  // A record of 情報と関係 opens as its own screen at `#graph?entity_id=…`; the list is `#graph`.
  Object.freeze({ id: 'graph', label: '情報と関係', section: 'explore', usesGraph: true, rail: false, source: '手元のGraph', mount: mountGraphScreen('graph', createGraphRegistryView, (context) => ({
    onRouteChange: (entityId, options) => context.navigate?.(entityId ? `graph?entity_id=${encodeURIComponent(entityId)}` : 'graph', options),
  })) }),
  Object.freeze({ id: 'people', label: '人と会社', section: 'explore', usesGraph: true, rail: true, source: '手元のGraph', mount: mountGraphScreen('people', createPeopleAndCompaniesView, { canCorrect: true }) }),
  // Only the owner sees it (ledger D15); the local host has one owner, so it is always listed here.
  Object.freeze({ id: 'memory', label: 'マイメモリ', section: 'explore', usesGraph: false, rail: true, ownerOnly: true, source: '手元の個人KG', mount: mountPersonalMemory }),
  // The definitions behind 情報と関係: infrequent management work, so under settings (ledger D14).
  Object.freeze({ id: 'ontology', label: '情報の種類とつながり方', section: 'settings', usesGraph: true, rail: false, source: '手元のGraph', mount: mountGraphScreen('ontology', createGraphOntologyView, { canCorrect: true }) }),
]);

function renderGraphGate(doc, slot, status, onRecheck, label, onboardingStatus) {
  if (status.phase === 'ready' && status.data.graph.status === 'not_initialized') {
    renderOnboardingChecklist(doc, slot, {
      dataDir: status.data.data_dir,
      onboardingStatus,
      onRecheck,
    });
    return;
  }
  slot.replaceChildren();
  const box = makeElement(doc, 'section', { className: 'bb-shell-gate', attrs: { role: 'alert' } });
  if (status.phase !== 'ready') {
    box.append(
      makeElement(doc, 'h2', { text: status.phase === 'loading' ? 'データの状態を確認しています' : 'データの状態を確認できません' }),
      makeElement(doc, 'p', { text: status.phase === 'loading' ? '確認が終わるまで、この画面の内容は表示しません。' : `理由: ${status.error ?? '不明'}。0件ではありません。` }),
    );
  } else {
    const graph = status.data.graph;
    const title = graph.status === 'migration_required' ? 'Graphの移行が必要です'
      : graph.status === 'not_initialized' ? 'Brainbaseのデータがまだありません'
        : 'データを読み取れません';
    const lead = graph.status === 'migration_required'
      ? `このデータはGraph v1のため、「${label}」を読み書きできません。0件ではありません。ホストは自動で移行しません。次のコマンドで、内容を確かめてから移行してください。`
      : graph.status === 'not_initialized'
        ? `データの場所（${status.data.data_dir}）に正本のファイルがありません。次のコマンドで作成できます。`
        : `理由: ${graph.message ?? '不明'}。0件ではありません。`;
    box.append(makeElement(doc, 'h2', { text: title }), makeElement(doc, 'p', { text: lead }));
    const commands = Array.isArray(graph.commands) ? graph.commands.filter((command) => typeof command === 'string') : [];
    if (commands.length > 0) {
      const list = makeElement(doc, 'ol', { className: 'bb-shell-commands' });
      for (const command of commands) {
        const item = makeElement(doc, 'li');
        item.append(makeElement(doc, 'code', { text: command }));
        list.append(item);
      }
      box.append(list);
    }
  }
  if (status.phase !== 'loading') {
    const recheck = makeElement(doc, 'button', { className: 'bb-shell-button', text: '再確認', attrs: { type: 'button' } });
    recheck.addEventListener('click', () => void onRecheck());
    box.append(recheck);
  }
  slot.append(box);
}

function renderSource(doc, bar, status, onRecheck) {
  bar.replaceChildren();
  if (status.phase === 'loading') {
    bar.append(makeElement(doc, 'span', { text: 'データの場所を確認しています。' }));
    return;
  }
  if (status.phase === 'error') {
    bar.append(makeElement(doc, 'span', { className: 'is-danger', text: `データの状態を確認できません（${status.error ?? '不明'}）。` }));
    const retry = makeElement(doc, 'button', { className: 'bb-shell-link-button', text: '再確認', attrs: { type: 'button' } });
    retry.addEventListener('click', () => void onRecheck());
    bar.append(retry);
    return;
  }
  const { data } = status;
  const graphLabel = (GRAPH_FORMAT_LABELS[data.graph.status] ?? (() => '不明'))(data.graph);
  const fact = (label, value, className) => {
    const item = makeElement(doc, 'span', { className: `bb-shell-fact${className ? ` ${className}` : ''}` });
    item.append(makeElement(doc, 'span', { className: 'bb-shell-fact-label', text: label }), makeElement(doc, 'span', { className: 'bb-shell-fact-value', text: value }));
    return item;
  };
  bar.append(
    fact('データ', data.data_dir),
    fact('Graph', graphLabel, data.graph.status === 'ready' ? '' : 'is-warning'),
  );
}

function normalizeStatus(payload) {
  if (!isRecord(payload) || typeof payload.data_dir !== 'string' || !isRecord(payload.graph) || typeof payload.graph.status !== 'string') {
    return null;
  }
  return payload;
}

function normalizeOnboardingStatus(payload) {
  if (!isRecord(payload) || !Array.isArray(payload.steps)) {
    return null;
  }
  return payload;
}

export function createLocalWebShell({
  root,
  document: explicitDocument,
  fetcher,
  token,
  statusPath = '/api/local/status',
  onboardingStatusPath = '/api/onboarding/status',
  screens = LOCAL_WEB_SCREENS,
  initialScreen,
  meetingMinutesStorage = null,
  meetingMinutesLineage = null,
  areaMemory = createAreaMemory(browserAreaStorage()),
  onNavigate,
  // A host that serves more than one person passes false for anyone but the owner:
  // owner-only screens (マイメモリ) are then neither listed nor mounted.
  isOwner = true,
} = {}) {
  if (!root) throw new TypeError('root is required');
  const doc = explicitDocument ?? (typeof document === 'undefined' ? null : document);
  if (!doc || typeof doc.createElement !== 'function') throw new Error('document_unavailable');
  screens = screens.filter((screen) => isOwner === true || screen.ownerOnly !== true);
  const request = typeof fetcher === 'function'
    ? fetcher
    : typeof globalThis.fetch === 'function' ? (path, init) => globalThis.fetch(path, init) : null;
  // `navigate(target, { back })` lets a screen give its own state an address (the host's hash).
  const navigate = typeof onNavigate === 'function' ? (target, options = {}) => onNavigate(target, options) : null;
  const context = Object.freeze({ document: doc, fetcher: request, token, meetingMinutesStorage, meetingMinutesLineage, navigate });

  const status = { phase: 'loading', data: null, error: null };
  const onboardingStatus = { phase: 'loading', data: null, error: null };
  const mounted = new Map();
  const slots = new Map();
  const pendingEntityIds = new Map();
  let active = null;

  const shell = makeElement(doc, 'div', { className: 'bb-shell', attrs: { 'data-contract-version': LOCAL_WEB_SHELL_CONTRACT_VERSION } });
  const sidebar = makeElement(doc, 'aside', { className: 'bb-shell-sidebar', attrs: { id: 'bb-shell-sidebar', 'aria-label': '主ナビゲーション' } });
  const brand = makeElement(doc, 'div', { className: 'bb-shell-brand', text: 'Brainbase' });
  const nav = makeElement(doc, 'nav', { className: 'bb-shell-nav', attrs: { 'aria-label': '画面' } });
  const menuButton = makeElement(doc, 'button', {
    className: 'bb-shell-menu-button',
    text: 'メニュー',
    attrs: { type: 'button', 'aria-controls': 'bb-shell-sidebar', 'aria-expanded': 'false' },
  });
  const backdrop = makeElement(doc, 'button', { className: 'bb-shell-backdrop', attrs: { type: 'button', 'aria-label': 'メニューを閉じる', tabindex: '-1' } });
  const setMenuOpen = (open) => {
    sidebar.className = open ? 'bb-shell-sidebar is-open' : 'bb-shell-sidebar';
    backdrop.className = open ? 'bb-shell-backdrop is-open' : 'bb-shell-backdrop';
    menuButton.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  menuButton.addEventListener('click', () => setMenuOpen(!sidebar.className.includes('is-open')));
  backdrop.addEventListener('click', () => setMenuOpen(false));
  const areaList = navAreas(screens);
  const areaNav = createAreaNav({
    document: doc,
    areas: areaList,
    sections: navSections(screens),
    screens: screens.map((screen) => ({ id: screen.id, label: screen.label })),
    memory: areaMemory,
    linkClassName: 'bb-shell-nav-link',
    iconFor: (area) => makeIcon(doc, areaList.find((entry) => entry.id === area.id)?.icon ?? area.id),
    onSelect: (screenId) => {
      setMenuOpen(false);
      controller.show(screenId);
    },
  });
  nav.append(areaNav.nav);
  const source = makeElement(doc, 'section', { className: 'bb-shell-source', attrs: { 'aria-label': '出典' } });
  sidebar.append(brand, nav, source);
  const workspace = makeElement(doc, 'div', { className: 'bb-shell-workspace' });
  const mobileBar = makeElement(doc, 'div', { className: 'bb-shell-mobile-bar' });
  mobileBar.append(makeElement(doc, 'strong', { text: 'Brainbase' }), menuButton);
  const main = makeElement(doc, 'main', { className: 'bb-shell-main' });
  main.append(areaNav.tabs);
  for (const screen of screens) {
    const slot = makeElement(doc, 'section', { className: 'bb-shell-screen', attrs: { 'data-screen': screen.id, 'aria-label': screen.label } });
    slot.hidden = true;
    slots.set(screen.id, slot);
    main.append(slot);
  }
  workspace.append(mobileBar, main);
  const railAside = makeElement(doc, 'aside', { className: 'bb-shell-rail', attrs: { 'aria-label': '選択中の項目' } });
  const rails = new Map();
  const nativeDrawers = Boolean(doc.body && typeof doc.createElement('dialog').showModal === 'function');
  for (const screen of screens) {
    // The built-in history uses a modal drawer in browsers, with a rail fallback
    // for minimal hosts. Do not reserve an empty desktop column for the drawer.
    if (!screen.rail || (nativeDrawers && screen.mount === mountToday)) continue;
    const railSlot = makeElement(doc, 'div', { className: 'bb-shell-rail-slot', attrs: { 'data-rail': screen.id } });
    railSlot.hidden = true;
    rails.set(screen.id, railSlot);
    railAside.append(railSlot);
  }
  shell.append(sidebar, backdrop, workspace, railAside);
  root.replaceChildren(shell);
  const stopScrollbars = doc.documentElement?.classList && doc.addEventListener ? installNativeScrollbars(doc) : () => {};

  // The rail column shows only while the active screen is mounted and has one.
  function updateRail() {
    const showRail = rails.has(active) && mounted.has(active);
    shell.className = showRail ? 'bb-shell has-rail' : 'bb-shell';
    railAside.hidden = !showRail;
    for (const [screenId, railSlot] of rails) railSlot.hidden = !(showRail && screenId === active);
  }

  function ensureMounted(screen, entityId = pendingEntityIds.get(screen.id) ?? null) {
    if (mounted.has(screen.id)) {
      const view = mounted.get(screen.id);
      if (screen.mount === mountToday) void view.attach();
      if (entityId && screen.id === 'graph' && typeof view?.openEntity === 'function') void view.openEntity(entityId);
      // `#graph` without a record is the list: a record still open there closes (the browser's back).
      if (!entityId && screen.id === 'graph' && view?.state?.detail && typeof view.closeEntity === 'function') view.closeEntity();
      if (entityId && screen.id === 'value-proofs' && typeof view?.openDecision === 'function') view.openDecision(entityId);
      if (entityId && screen.id === 'projects' && typeof view?.openProject === 'function') void view.openProject(entityId);
      if (entityId && screen.id === 'memory' && typeof view?.applyRoute === 'function') view.applyRoute(entityId);
      return;
    }
    const slot = slots.get(screen.id);
    if (screen.usesGraph && !(status.phase === 'ready' && status.data.graph.status === 'ready')) {
      renderGraphGate(doc, slot, status, controller.refreshStatus, screen.label, onboardingStatus);
      return;
    }
    slot.replaceChildren();
    const rail = rails.get(screen.id) ?? null;
    rail?.replaceChildren();
    const page = Object.freeze({ crumbs: Object.freeze(['あなたのBrainbase', screen.label]), source: screen.source ?? null });
    const view = screen.mount(slot, Object.freeze({ ...context, rail, page, initialEntityId: entityId })) ?? true;
    mounted.set(screen.id, view);
    if (screen.id === 'memory' && typeof view?.load === 'function') void view.load();
    if (entityId && screen.id === 'value-proofs' && typeof view?.openDecision === 'function') view.openDecision(entityId);
    if (entityId && screen.id === 'projects' && typeof view?.openProject === 'function') void view.openProject(entityId);
    updateRail();
  }

  const controller = {
    destroy() { stopScrollbars(); for (const view of mounted.values()) view?.destroy?.(); root.replaceChildren(); },
    get state() {
      return { active, status, mounted: [...mounted.keys()] };
    },
    show(target) {
      const parsed = parseLocalWebTarget(target);
      const screen = screens.find((candidate) => candidate.id === parsed.screenId) ?? screens[0];
      pendingEntityIds.set(screen.id, screen.id === 'graph' ? parsed.entityId
        : screen.id === 'value-proofs' ? parsed.decisionId ?? null
          : screen.id === 'projects' ? parsed.projectId ?? null
            // マイメモリ receives its whole route (filters and the opened memory).
            : screen.id === 'memory' ? parsed.memoryRoute ?? null : null);
      if (active !== screen.id) mounted.get(active)?.detach?.();
      active = screen.id;
      for (const [screenId, slot] of slots) slot.hidden = screenId !== screen.id;
      areaNav.show(screen.id);
      ensureMounted(screen, pendingEntityIds.get(screen.id));
      updateRail();
      return controller;
    },
    async refreshStatus() {
      status.phase = 'loading';
      status.error = null;
      renderSource(doc, source, status, controller.refreshStatus);
      try {
        if (!request) throw new Error('取得先が設定されていません');
        const response = await request(statusPath);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = normalizeStatus(await response.json());
        if (!data) throw new Error('応答の形式が不正です');
        status.phase = 'ready';
        status.data = data;
        if (data.graph.status === 'not_initialized') {
          onboardingStatus.phase = 'loading';
          onboardingStatus.error = null;
          try {
            const onbResponse = await request(onboardingStatusPath);
            if (!onbResponse.ok) throw new Error(`HTTP ${onbResponse.status}`);
            const onbData = normalizeOnboardingStatus(await onbResponse.json());
            if (!onbData) throw new Error('応答の形式が不正です');
            onboardingStatus.phase = 'ready';
            onboardingStatus.data = onbData;
          } catch (error) {
            onboardingStatus.phase = 'error';
            onboardingStatus.data = null;
            onboardingStatus.error = error instanceof Error ? error.message : 'request_failed';
          }
        }
      } catch (error) {
        status.phase = 'error';
        status.data = null;
        status.error = error instanceof Error ? error.message : 'request_failed';
      }
      renderSource(doc, source, status, controller.refreshStatus);
      // Re-evaluate Graph-backed screens that are waiting behind the gate.
      for (const screen of screens) {
        if (screen.usesGraph && !mounted.has(screen.id) && (screen.id === active)) ensureMounted(screen, pendingEntityIds.get(screen.id));
      }
      return status;
    },
  };

  renderSource(doc, source, status, controller.refreshStatus);
  controller.show(initialScreen);
  void controller.refreshStatus();
  return controller;
}

export default createLocalWebShell;
