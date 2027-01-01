/*
 * Shared project knowledge workspace.
 *
 * The project screen is deliberately a projection of records already read by
 * the host.  It does not invent tasks, pending decisions, or graph edges from
 * a supplementary section.  Hosts provide a Sigma.js graph mount function and
 * an entity reader; this module keeps the accessible list and evidence panel
 * usable when the graph cannot be mounted.
 */

import {
  activityBadge,
  badge,
  formatDateTime,
  getDocument,
  isEdgeView,
  isEntityView,
  isRecord,
  makeElement,
  recordDetails,
  relationLabel,
  renderProvenance,
  textOrNull,
  typeLabel,
  validityText,
} from './graph-view-shared.js';
import { workspaceDefinition, workspaceNotice, workspaceCardRow, workspacePills, workspaceDotPill, workspaceSearchControl, workspaceSkeleton, workspaceTabStrip } from './workspace-kit.js?capability=workspace-skeleton-v1';
import { normalizeProjectOverview, renderProjectOverview, renderProjectDetailOverview, renderProjectOverviewMaterials } from './project-overview.js';

export const PROJECT_WORKSPACE_CONTRACT_VERSION = 'brainbase.project-workspace.v1';

const CONTEXT_STATES = new Set(['ok', 'partial', 'loading', 'unknown', 'unavailable', 'failed']);

function cleanId(value) {
  return textOrNull(value);
}

function cleanType(value) {
  return textOrNull(value) ?? 'unknown';
}

function cleanName(value, fallback = null) {
  return textOrNull(value) ?? fallback;
}

function firstText(...values) {
  for (const value of values) {
    const text = textOrNull(value);
    if (text) return text;
  }
  return null;
}

function sourceLabel(source) {
  if (typeof source === 'string') return textOrNull(source);
  if (!isRecord(source)) return null;
  return firstText(source.label, source.name, source.authority, source.dataDir);
}

function sourceText(...values) {
  for (const value of values) {
    const text = typeof value === 'string' ? textOrNull(value) : sourceLabel(value) ?? (isRecord(value) ? firstText(value.sourcePath, value.path, value.sourceKind, value.kind) : null);
    if (text) return text;
  }
  return null;
}

function normalizeContextItem(item) {
  if (!isRecord(item)) return null;
  const id = cleanId(item.id);
  const title = cleanName(item.title, item.name);
  if (!id || !title) return null;
  const normalized = { id, title };
  for (const key of ['kind', 'type', 'status', 'statusKind', 'priority', 'summary', 'owner', 'assignee', 'dueAt', 'updatedAt', 'eventAt', 'body', 'description', 'bodyState', 'contentAsOf', 'validFrom', 'validTo', 'relation', 'meaning', 'role', 'context', 'sourceRecordId', 'relatedRecordId', 'relatedTaskId', 'sourcePath', 'provenance']) {
    const value = textOrNull(item[key]);
    if (value) normalized[key] = value;
  }
  if (isRecord(item.provenance)) normalized.provenance = { ...item.provenance };
  for (const key of ['recordIds', 'relatedTaskIds', 'unknowns']) {
    if (Array.isArray(item[key])) {
      const values = item[key].map((value) => textOrNull(value)).filter(Boolean);
      if (values.length > 0) normalized[key] = values;
    }
  }
  const source = sourceLabel(item.source);
  if (source) normalized.source = source;
  return normalized;
}

function normalizeContextSection(section) {
  if (!isRecord(section)) return null;
  const id = cleanId(section.id);
  const title = cleanName(section.title, section.name);
  if (!id || !title) return null;
  const state = CONTEXT_STATES.has(section.state) ? section.state : 'unavailable';
  const normalized = { id, title, state };
  const message = textOrNull(section.message);
  if (message) normalized.message = message;
  const asOf = textOrNull(section.asOf);
  if (asOf) normalized.asOf = asOf;
  const source = sourceLabel(section.source);
  if (source) normalized.source = source;
  for (const key of ['total', 'totalCount', 'count']) {
    const value = section[key];
    if (Number.isFinite(value) || (typeof value === 'string' && /^\d+$/.test(value))) normalized[key] = Number(value);
  }
  normalized.items = Array.isArray(section.items) ? section.items.map(normalizeContextItem).filter(Boolean) : [];
  return normalized;
}

/**
 * Normalizes the optional host context contract without turning a failed read
 * into an empty, successful section.
 */
export function normalizeProjectContext(projectId, result) {
  const id = cleanId(projectId) ?? '';
  const cachedSections = () => {
    const value = isRecord(result?.payload) ? result.payload : result;
    return Array.isArray(value?.sections) ? value.sections.map(normalizeContextSection).filter(Boolean) : [];
  };
  if (result?.state === 'failed' || result?.state === 'error') {
    return { projectId: id, state: 'failed', message: firstText(result.message, result.reason) ?? '補足情報を読み取れませんでした。', sections: cachedSections() };
  }
  if (result?.state === 'loading') {
    const partial = result?.payload && isRecord(result.payload) ? result.payload : result;
    const rawSections = Array.isArray(partial.sections) ? partial.sections : [];
    const normalized = {
      projectId: id,
      state: 'loading',
      sections: rawSections.map(normalizeContextSection).filter(Boolean),
    };
    const message = firstText(result.message, result.reason);
    if (message) normalized.message = message;
    return normalized;
  }
  if (result?.state === 'unavailable') {
    return { projectId: id, state: 'unavailable', message: firstText(result.message, result.reason) ?? '補足情報は接続されていません。', sections: cachedSections() };
  }
  if (result?.state === 'unknown') {
    return { projectId: id, state: 'unknown', message: firstText(result.message, result.reason) ?? '補足情報の取得状態を確認できません。', sections: cachedSections() };
  }
  const payload = ['ok', 'partial'].includes(result?.state) && isRecord(result.payload) ? result.payload : result;
  if (!isRecord(payload) || !Array.isArray(payload.sections)) {
    return { projectId: id, state: 'unavailable', message: '補足情報の形式を確認できません。', sections: [] };
  }
  const sections = payload.sections.map(normalizeContextSection).filter(Boolean);
  if (sections.length === 0 && payload.sections.length > 0) {
    return { projectId: id, state: 'unavailable', message: '補足情報の形式を確認できません。', sections: [] };
  }
  const message = firstText(result?.message, payload.message);
  return { projectId: id, state: sections.some((section) => section.state === 'loading') ? 'loading' : result?.state === 'partial' || sections.some(section => section.state === 'partial') ? 'partial' : 'ok', ...(message ? { message } : {}), sections };
}

function addEntity(map, candidate) {
  if (!isRecord(candidate)) return;
  const id = cleanId(candidate.id);
  const name = cleanName(candidate.name, candidate.title);
  if (!id || !name) return;
  const existing = map.get(id);
  map.set(id, {
    ...(existing ?? {}),
    ...candidate,
    id,
    type: cleanType(candidate.type ?? existing?.type),
    name,
  });
}

function counterpartEntity(edge) {
  if (!isRecord(edge?.counterpart)) return null;
  return edge.counterpart;
}

function edgeSourceTarget(edge, projectId) {
  if (!isRecord(edge)) return { source: null, target: null };
  let source = cleanId(edge.source ?? edge.fromId);
  let target = cleanId(edge.target ?? edge.toId);
  const counterpart = cleanId(edge.counterpart?.id);
  if (!source || !target) {
    if (edge.direction === 'incoming') {
      source = source ?? counterpart;
      target = target ?? projectId;
    } else {
      source = source ?? projectId;
      target = target ?? counterpart;
    }
  }
  return { source, target };
}

function edgeLabel(edge) {
  return firstText(edge?.label, relationLabel(edge?.relation)) ?? '関係';
}

function projectDetailPayload(detail) {
  if (!isRecord(detail)) return null;
  if (detail.project) return detail;
  if (detail.payload?.project) return detail.payload;
  return null;
}

/** Returns actual project/counterpart/optional knowledge entities, retaining custom types. */
export function projectKnowledgeEntities(detail) {
  const payload = projectDetailPayload(detail);
  const map = new Map();
  if (!payload) return [];
  addEntity(map, payload.project);
  for (const edge of [...(payload.participants ?? []), ...(payload.relations ?? [])]) addEntity(map, counterpartEntity(edge));
  for (const entity of payload.knowledge?.entities ?? []) addEntity(map, entity);
  return [...map.values()];
}

/** Returns actual relation edges only; supplementary section membership is never an edge. */
export function projectKnowledgeEdges(detail) {
  const payload = projectDetailPayload(detail);
  if (!payload || !cleanId(payload.project?.id)) return [];
  const projectId = payload.project.id;
  const byId = new Map();
  const addEdge = (edge) => {
    if (!isRecord(edge)) return;
    const id = cleanId(edge.id);
    const { source, target } = edgeSourceTarget(edge, projectId);
    if (!id || !source || !target) return;
    if (byId.has(id)) return;
    byId.set(id, {
      ...edge,
      id,
      source,
      target,
      relation: cleanId(edge.relation) ?? 'unknown',
      label: edgeLabel(edge),
    });
  };
  for (const edge of [...(payload.participants ?? []), ...(payload.relations ?? []), ...(payload.knowledge?.edges ?? [])]) addEdge(edge);
  return [...byId.values()];
}

/** Unknowns are explicit missing project fields/host supplied unknowns, never inferred pending work. */
export function projectKnowledgeUnknowns(detail) {
  const payload = projectDetailPayload(detail);
  if (!payload) return ['プロジェクトの記録'];
  const values = [];
  const add = (value) => {
    const text = typeof value === 'string' ? textOrNull(value) : textOrNull(value?.label ?? value?.title ?? value?.name);
    if (text && !values.includes(text)) values.push(text);
  };
  for (const item of payload.unknowns ?? []) add(item);
  if (!textOrNull(payload.project?.goal)) add('目的');
  if (!textOrNull(payload.project?.status)) add('状態');
  if (!payload.source) add('出典');
  if (!textOrNull(payload.asOf)) add('読み取った時点');
  return values;
}

function graphEntityMap(detail) {
  return new Map(projectKnowledgeEntities(detail).map((entity) => [entity.id, entity]));
}

function graphEvidenceEdges(detail) {
  return projectKnowledgeEdges(detail);
}

const RECORD_TYPES = Object.freeze([
  ['', 'すべて'], ['person', '人物'], ['material', '資料'], ['decision', '判断'], ['knowledge', '知識'],
]);
const RECORD_COLOR_TOKENS = Object.freeze({
  project: '--bb-color-action', person: '--bb-color-mint', material: '--bb-inbox-task-stripe',
  decision: '--bb-color-review', knowledge: '--bb-color-action-hover', other: '--bb-color-muted',
});

function recordCategory(value) {
  const type = String(value ?? '').toLowerCase();
  if (['task', 'tasks', 'work', 'works', 'canonical_task'].includes(type)) return 'task';
  if (['person', 'people', '人物'].includes(type)) return 'person';
  if (['material', 'document', 'documents', 'evidence_document', 'source', 'artifact', '資料'].includes(type)) return 'material';
  if (['decision', 'decisions', 'pendingdecisions', 'pending_decisions', 'judgment', 'judgments', 'judgement', 'judgements', '判断'].includes(type)) return 'decision';
  if (['knowledge', 'glossary', 'term', 'terms', 'concept', '知識', '用語集'].includes(type)) return 'knowledge';
  return type === 'project' ? 'project' : 'other';
}

/** A directory of already supplied records, never an expansion of the Graph. */
export function projectKnowledgeRecordDirectory(detail, context, explored = []) {
  const payload = projectDetailPayload(detail);
  const projectId = payload?.project?.id;
  const records = new Map();
  const anonymousCounts = new Map();
  const add = (candidate, { sectionId = null, sectionTitle = null, category = null, material = false, graph = false } = {}) => {
    const id = cleanId(candidate?.id), name = firstText(candidate?.name, candidate?.title);
    if (!name || id === projectId || (!id && !material)) return;
    // This key identifies an unchanged UI row, never a canonical record. Keep
    // its exact signature as well, so fresh payload restoration cannot select
    // a different material merely because an index or hash was reused.
    const signature = id ? null : JSON.stringify([sectionId, candidate], (_key, value) => isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
    let key = id;
    if (!id) {
      let hash = 2166136261;
      for (const char of signature) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
      const occurrence = anonymousCounts.get(signature) ?? 0;
      anonymousCounts.set(signature, occurrence + 1);
      key = `material-ui:${hash.toString(16)}:${occurrence}`;
    }
    const candidateCategory = recordCategory(candidate.type ?? candidate.kind ?? sectionId);
    const actualCategory = category ?? (candidateCategory === 'other' && sectionId ? recordCategory(sectionId) : candidateCategory);
    if (actualCategory === 'task' || recordCategory(candidate.type ?? candidate.kind) === 'task') return;
    let storeKey = id ? `record:${id}` : `anonymous:${key}`;
    while (!id && records.has(storeKey) && records.get(storeKey).signature !== signature) { key += ':collision'; storeKey = `anonymous:${key}`; }
    const existing = records.get(storeKey);
    const entry = existing ?? { id, key, signature, name, type: candidate.type ?? candidate.kind ?? (material ? 'document' : sectionId) ?? 'unknown', category: actualCategory, directorySources: [] };
    if (graph) Object.assign(entry, { ...candidate, id, name, category: actualCategory, directorySources: entry.directorySources });
    else if (!existing) Object.assign(entry, candidate, { id, name });
    if (!entry.directorySources.some(source => source.sectionId === sectionId && source.material === material && JSON.stringify(source.item) === JSON.stringify(candidate))) entry.directorySources.push({ item: candidate, sectionId, sectionTitle, material });
    records.set(storeKey, entry);
  };
  for (const entity of projectKnowledgeEntities(payload)) add(entity, { graph: true });
  const overview = normalizeProjectOverview(payload?.overview);
  for (const [key, title] of [['directMaterials', '直接紐づく資料'], ['relatedMaterials', '関連資料']]) {
    for (const item of overview?.[key]?.items ?? []) add(item, { sectionId: key, sectionTitle: title, category: 'material', material: true });
  }
  const taskSection = contextTaskSection(context);
  for (const section of context?.sections ?? []) {
    if (section === taskSection || recordCategory(section.id) === 'task') continue;
    for (const item of section.items ?? []) add(item, { sectionId: section.id, sectionTitle: section.title });
  }
  for (const entity of explored instanceof Map ? explored.values() : explored) add(entity, { graph: true });
  return [...records.values()];
}

/**
 * Keep overview-only canonical IDs available for the existing detail action.
 * These are loading placeholders, not Graph entities or inferred relations;
 * the host must still provide readEntity before a projection-only ID can be
 * selected.
 */
function projectOverviewProjectionRecords(overview) {
  const records = new Map();
  if (!overview) return records;
  const add = (id, title) => {
    const target = cleanId(id);
    if (!target || records.has(target)) return;
    records.set(target, {
      id: target,
      type: 'unknown',
      name: cleanName(title, target),
    });
  };
  for (const check of overview.checks) add(check.recordId, check.title);
  for (const material of [...overview.directMaterials.items, ...overview.relatedMaterials.items]) {
    add(material.id, material.title);
  }
  return records;
}

function resultEntity(result) {
  if (!isRecord(result)) return null;
  const payload = result.state === 'ok' && isRecord(result.payload) ? result.payload : result;
  if (isEntityView(payload.entity)) return payload;
  if (isEntityView(payload)) return { entity: payload };
  if (isRecord(payload.entity) && typeof payload.entity.id === 'string') return payload;
  return null;
}

function resultFailure(result) {
  return firstText(result?.message, result?.reason, result?.error?.message) ?? 'この記録の詳細を読み取れませんでした。';
}

function appendText(parent, doc, text, className = '') {
  if (!text) return;
  parent.append(makeElement(doc, 'p', { className, text }));
}

function recordLink(doc, label, id, onSelect, className = 'bb-pkw-record-link') {
  if (!id || typeof onSelect !== 'function') return makeElement(doc, 'strong', { text: label });
  const button = makeElement(doc, 'button', {
    className,
    text: label,
    attrs: { type: 'button', 'data-record-id': id },
  });
  button.addEventListener('click', () => onSelect(id));
  return button;
}

function relationEvidence(doc, edges, entityId, entities, asOf, onSelect, detailTitle = '記録の詳細', compact = false, emptyText = 'この画面で確認できる関係はありません。', rawEndpoints = false) {
  const list = makeElement(doc, 'ul', { className: `bb-pkw-evidence-list${compact ? ' bb-pkw-root-relations' : ''}` });
  const incident = edges.filter((edge) => edge.source === entityId || edge.target === entityId);
  if (incident.length === 0) {
    list.append(makeElement(doc, 'li', { className: 'bb-pkw-muted', text: emptyText }));
    return list;
  }
  for (const edge of incident) {
    const otherId = edge.source === entityId ? edge.target : edge.source;
    const other = entities.get(otherId);
    const item = makeElement(doc, 'li', { className: 'bb-pkw-evidence-item' });
    const head = makeElement(doc, 'div', { className: 'bb-pkw-evidence-head' });
    head.append(badge(doc, relationLabel(edge.relation), 'muted'), recordLink(doc, other?.name ?? otherId, otherId, onSelect));
    if (compact) {
      const link = recordLink(doc, '', otherId, onSelect);
      const dot = makeElement(doc, 'i', { attrs: { 'aria-hidden': 'true' } });
      dot.style?.setProperty?.('background-color', `var(${RECORD_COLOR_TOKENS[recordCategory(other?.type)] ?? RECORD_COLOR_TOKENS.other})`);
      link.append(dot, makeElement(doc, 'span', { text: other?.name ?? otherId }), makeElement(doc, 'small', { text: relationLabel(edge.relation) }));
      item.append(link); list.append(item); continue;
    }
    if (edge.active !== undefined) head.append(activityBadge(doc, edge, asOf));
    item.append(head);
    item.append(workspaceDefinition(doc, [
      ['意味', textOrNull(edge.meaning) ?? edge.label],
      ['役割', textOrNull(edge.role)],
      ['文脈', textOrNull(edge.context)],
      ['有効期間', validityText(edge.validFrom, edge.validTo)],
      ['出典', isRecord(edge.provenance) ? renderProvenance(doc, edge.provenance) : null],
    ]));
    item.append(recordDetails(doc, [['関係ID', edge.id], ['起点', rawEndpoints ? firstText(edge.fromId, edge.from_id, edge.rawSource, edge.source) : edge.source], ['終点', rawEndpoints ? firstText(edge.toId, edge.to_id, edge.rawTarget, edge.target) : edge.target], ['digest', edge.digest]], { title: detailTitle }));
    list.append(item);
  }
  return list;
}

function renderEntityRelations(doc, edges, direction, entity, asOf, onSelect) {
  const candidates = Array.isArray(edges) ? edges : [];
  if (candidates.length === 0) return null;
  const list = makeElement(doc, 'ul', { className: 'bb-pkw-detail-relations' });
  for (const edge of candidates) {
    if (!isRecord(edge)) continue;
    const item = makeElement(doc, 'li');
    const counterpart = edge.counterpart ?? {};
    item.append(badge(doc, relationLabel(edge.relation), 'muted'), recordLink(doc, cleanName(counterpart.name, counterpart.id) ?? '名前不明', cleanId(counterpart.id), onSelect));
    if (edge.active !== undefined) item.append(activityBadge(doc, edge, asOf));
    if (edge.provenance) item.append(renderProvenance(doc, edge.provenance));
    list.append(item);
  }
  return list.children.length > 0 ? list : null;
}

function contextSectionSkeleton(doc, { title = null, message = null } = {}) {
  const group = makeElement(doc, 'section', {
    className: 'bb-pkw-context-group bb-pkw-context-group-loading',
    attrs: { 'aria-label': title ?? '補足情報', 'aria-busy': 'true' },
  });
  if (title) group.append(makeElement(doc, 'h4', { text: title }));
  if (message) group.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: message }));
  group.append(workspaceSkeleton(doc, { variant: 'drawer', ariaLabel: `${title ?? '補足情報'}を読み込み中` }));
  return group;
}

function contextTaskDue(value) {
  if (!value) return '未確認';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric' }).format(date);
}

function contextTaskOverdue(value, statusKind) {
  if (!value || ['ok', 'fail'].includes(statusKind)) return false;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  const today = new Date();
  date.setHours(0, 0, 0, 0);
  today.setHours(0, 0, 0, 0);
  return date < today;
}

function renderProjectContextTaskRow(doc, entry, onTaskOpen) {
  const status = entry.status ?? '未確認';
  const kind = ['ok', 'wait', 'fail'].includes(entry.statusKind) ? entry.statusKind : '';
  const row = makeElement(doc, 'li', { className: 'bb-pkw-context-task-row' });
  row.append(makeElement(doc, 'span', {
    className: `bb-pkw-context-task-state${kind ? ` bb-pkw-context-task-${kind}` : ''}`,
    attrs: { 'aria-hidden': 'true' },
  }));
  row.append(typeof onTaskOpen === 'function'
    ? denseButton(doc, entry.title, 'bb-pkw-context-task-title', () => onTaskOpen(entry.id), { title: entry.title, 'data-item-id': entry.id })
    : makeElement(doc, 'strong', { className: 'bb-pkw-context-task-title', text: entry.title, attrs: { title: entry.title } }));
  row.append(makeElement(doc, 'span', { className: 'bb-pkw-context-task-owner', text: entry.owner ?? entry.assignee ?? '担当者を確認できていない' }));
  row.append(makeElement(doc, 'time', {
    className: `bb-pkw-context-task-due${contextTaskOverdue(entry.dueAt, kind) ? ' bb-pkw-context-task-overdue' : ''}`,
    text: contextTaskDue(entry.dueAt),
    attrs: entry.dueAt ? { datetime: entry.dueAt } : {},
  }));
  row.append(makeElement(doc, 'span', { className: `bb-pkw-context-task-stage${kind ? ` bb-pkw-context-task-${kind}` : ''}`, text: status }));
  return row;
}

function renderProjectContextGroup(doc, item, onTaskOpen) {
  const group = makeElement(doc, 'section', {
    className: `bb-pkw-context-group${item.state === 'loading' ? ' bb-pkw-context-group-loading' : ''}`,
    attrs: { 'aria-label': item.title, ...(item.state === 'loading' ? { 'aria-busy': 'true' } : {}) },
  });
  const heading = makeElement(doc, 'div', { className: 'bb-pkw-context-heading' });
  heading.append(makeElement(doc, 'h4', { text: item.title }), badge(doc, item.state === 'ok' ? '利用可能' : item.state === 'loading' ? '読み込み中' : item.state === 'unknown' ? '未確認' : item.state === 'failed' ? '読み取り失敗' : '未接続', item.state === 'ok' ? 'success' : item.state === 'failed' ? 'danger' : item.state === 'unknown' ? 'warning' : 'muted'));
  group.append(heading);
  if (item.message && !['failed', 'unavailable'].includes(item.state)) group.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: item.message }));
  if (item.asOf) group.append(makeElement(doc, 'small', { className: 'bb-pkw-muted', text: `読み取った時点: ${formatDateTime(item.asOf)}` }));
  if (item.state === 'loading') {
    group.append(workspaceSkeleton(doc, { variant: 'drawer', ariaLabel: `${item.title}を読み込み中` }));
  } else if (item.state === 'failed') {
    group.append(workspaceNotice(doc, { label: '読み取り失敗', text: item.message ?? 'このセクションを読み取れませんでした。', tone: 'danger', role: 'alert' }));
  } else if (item.state === 'unavailable') {
    group.append(workspaceNotice(doc, { label: '未接続', text: item.message ?? 'このセクションは接続されていません。', tone: 'warning' }));
  } else if (item.state === 'unknown') {
    group.append(workspaceNotice(doc, { label: '未確認', text: item.message ?? 'このセクションの取得状態は確認できません。', tone: 'warning' }));
  } else if (item.items.length > 0) {
    const taskList = item.items.every((entry) => entry.kind === 'task');
    const list = makeElement(doc, 'ul', { className: `bb-pkw-context-list${taskList ? ' bb-pkw-context-task-list' : ''}` });
    for (const entry of item.items) {
      if (entry.kind === 'task') {
        list.append(renderProjectContextTaskRow(doc, entry, onTaskOpen));
        continue;
      }
      const row = makeElement(doc, 'li');
      row.append(makeElement(doc, 'strong', { text: entry.title }));
      if (entry.status) row.append(badge(doc, entry.status, 'muted'));
      const facts = [entry.summary, entry.owner ? `担当: ${entry.owner}` : null, entry.dueAt ? `期限: ${entry.dueAt}` : null, entry.updatedAt ? `更新: ${entry.updatedAt}` : null, entry.source ? `出典: ${entry.source}` : null].filter(Boolean);
      if (facts.length > 0) row.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: facts.join(' · ') }));
      list.append(row);
    }
    group.append(list);
  } else if (item.state === 'ok') {
    group.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: 'このセクションに表示できる記録はありません。' }));
  }
  return group;
}

/** Renders supplementary context while preserving each section's own state. */
export function renderProjectContext(doc, context, {
  sections: selectedSections = null,
  includeStatus = true,
  includeHeading = true,
  onTaskOpen = null,
} = {}) {
  if (!context) return null;
  const sections = Array.isArray(selectedSections)
    ? selectedSections
    : Array.isArray(context.sections) ? context.sections : [];
  const section = makeElement(doc, 'section', {
    className: 'bb-pkw-section bb-pkw-context',
    attrs: { 'aria-label': '補足情報' },
  });
  if (includeHeading) section.append(makeElement(doc, 'h3', { text: '補足情報' }));
  if (includeStatus && context.state !== 'ok') {
    if (context.state === 'loading') {
      section.append(workspaceNotice(doc, { label: '読み込み中', text: context.message ?? '補足情報を読み込んでいます。', tone: 'info', role: 'status' }));
      if (sections.length === 0) section.append(contextSectionSkeleton(doc));
    } else {
      section.append(workspaceNotice(doc, { label: context.state === 'failed' ? '読み取り失敗' : context.state === 'unknown' ? '未確認' : '未接続', text: context.message ?? '補足情報を確認できません。', tone: context.state === 'failed' ? 'danger' : 'warning' }));
    }
  }
  if (includeStatus && context.state === 'ok' && sections.length === 0) {
    section.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: '補足情報のセクションはありません。' }));
    return section;
  }
  for (const item of sections) section.append(renderProjectContextGroup(doc, item, onTaskOpen));
  return section;
}

/** Structural shell used while the Graph detail is loading; it contains no inferred values. */
export function renderProjectKnowledgeSkeleton(doc, { context = null } = {}) {
  const panel = makeElement(doc, 'div', {
    className: 'bb-pkw-panel bb-pkw-overview bb-pkw-overview-loading',
    attrs: { 'aria-label': '概要' },
  });
  panel.append(renderContextDirectory(doc, context));
  const columns = makeElement(doc, 'div', { className: 'bb-pkw-columns' });
  for (const title of ['目的と現在地', '関係者と役割']) {
    const item = makeElement(doc, 'section', { className: 'bb-pkw-section', attrs: { 'aria-label': title, 'aria-busy': 'true' } });
    item.append(makeElement(doc, 'h3', { text: title }), workspaceSkeleton(doc, { variant: 'drawer', ariaLabel: `${title}を読み込み中` }));
    columns.append(item);
  }
  panel.append(columns);
  return panel;
}

function contextSectionById(context, ids = []) {
  const sections = Array.isArray(context?.sections) ? context.sections : [];
  const wanted = new Set(ids.map((value) => String(value).toLocaleLowerCase()));
  return sections.find((section) => wanted.has(String(section.id).toLocaleLowerCase())) ?? null;
}

function contextTaskSection(context) {
  const direct = contextSectionById(context, ['tasks', 'work', 'works']);
  if (direct) return direct;
  return (context?.sections ?? []).find((section) => /タスク|仕事|work|task/i.test(`${section.id} ${section.title}`)) ?? null;
}

function contextTaskItems(context) {
  const section = contextTaskSection(context);
  return Array.isArray(section?.items) ? section.items.map((item) => ({ ...item, kind: item.kind ?? 'task' })) : [];
}

function contextRecordItems(context) {
  const sections = Array.isArray(context?.sections) ? context.sections : [];
  return sections
    .filter((section) => section !== contextTaskSection(context))
    .flatMap((section) => Array.isArray(section.items) ? section.items.map((item) => ({ ...item, kind: item.kind ?? section.id })) : []);
}

function explicitSectionTotal(section) {
  for (const key of ['total', 'totalCount', 'count']) {
    const value = section?.[key];
    if (Number.isFinite(value)) return value;
    if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  }
  return null;
}

const CONTEXT_CATEGORIES = [
  ['tasks', 'タスク'], ['decisions', '判断'], ['knowledge', '知識'], ['glossary', '用語集'],
];

function contextSectionState(context, section) {
  if (section) return section.state;
  if (context?.state === 'failed') return 'failed';
  if (context?.state === 'loading') return 'loading';
  if (context?.state === 'unknown') return 'unknown';
  return 'unavailable';
}

function contextCountLabel(context, section) {
  if (contextSectionState(context, section) !== 'ok') return '件数未確認';
  const total = explicitSectionTotal(section);
  if (total === null) return `${section.items.length}件取得済み · 総数未確認`;
  return `${total}件 · ${section.items.length}件取得済み${total > section.items.length ? ' · 続き未取得' : ''}`;
}

function renderContextDirectory(doc, context, actions = {}) {
  const panel = makeElement(doc, 'section', { className: 'bb-pkw-section bb-pkw-context-directory', attrs: { 'aria-label': '項目別の一覧' } });
  panel.append(makeElement(doc, 'h3', { text: '項目別に探す' }));
  if (context?.state && context.state !== 'ok') panel.append(workspaceNotice(doc, {
    label: context.state === 'loading' ? '読み込み中' : context.state === 'failed' ? '読み取り失敗' : '未確認',
    text: context.message ?? '項目の取得状態を確認できません。',
    tone: context.state === 'failed' ? 'danger' : 'info',
  }));
  const grid = makeElement(doc, 'div', { className: 'bb-pkw-directory-grid' });
  for (const [id, title] of CONTEXT_CATEGORIES) {
    const section = contextSectionById(context, [id]);
    const state = contextSectionState(context, section);
    const card = makeElement(doc, 'div', { className: 'bb-pkw-directory-card' });
    card.append(makeElement(doc, 'h4', { text: title }));
    card.append(makeElement(doc, 'p', { className: 'bb-pkw-directory-count', text: contextCountLabel(context, section) }));
    const stateLabel = state === 'ok'
      ? (explicitSectionTotal(section) === 0 && section.items.length === 0 ? '該当項目なし' : '取得済み')
      : state === 'loading' ? '読み込み中' : state === 'failed' ? '読み取り失敗' : state === 'unavailable' ? '未接続' : '未確認';
    card.append(makeElement(doc, 'small', { className: 'bb-pkw-muted', text: stateLabel }));
    if (typeof actions.openSectionList === 'function') card.append(denseButton(doc, '一覧を見る', 'bb-pkw-dense-action', () => actions.openSectionList(id), { 'aria-label': `${title}の一覧を見る` }));
    grid.append(card);
  }
  panel.append(grid);
  return panel;
}

function denseDate(value) {
  const text = textOrNull(value);
  if (!text) return '未確認';
  const formatted = formatDateTime(text);
  return formatted === '—' ? text : formatted;
}

function denseButton(doc, label, className, onClick, attrs = {}) {
  const button = makeElement(doc, 'button', { className, text: label, attrs: { type: 'button', ...attrs } });
  if (typeof onClick === 'function') button.addEventListener('click', (event) => {
    event?.preventDefault?.();
    onClick();
  });
  return button;
}

function denseMetric(doc, label, value, note) {
  const item = makeElement(doc, 'div', { className: 'bb-pkw-dense-metric' });
  item.append(makeElement(doc, 'span', { className: 'bb-pkw-dense-metric-label', text: label }), makeElement(doc, 'strong', { className: 'bb-pkw-dense-metric-value', text: value ?? '未確認' }));
  if (note) item.append(makeElement(doc, 'small', { className: 'bb-pkw-muted', text: note }));
  return item;
}

function denseItemFacts(doc, item, { includeSummary = true, table = false } = {}) {
  const facts = [];
  if (table) {
    facts.push(item.status ?? '未確認');
    facts.push(item.owner || item.assignee ? `担当 ${item.owner ?? item.assignee}` : '担当 未確認');
    facts.push(item.dueAt ? `期限 ${denseDate(item.dueAt)}` : '期限 未確認');
    facts.push(item.updatedAt || item.eventAt ? `更新 ${denseDate(item.updatedAt ?? item.eventAt)}` : '更新 未確認');
  } else {
    if (item.status) facts.push(item.status);
    if (item.owner || item.assignee) facts.push(`担当 ${item.owner ?? item.assignee}`);
    if (item.dueAt) facts.push(`期限 ${denseDate(item.dueAt)}`);
    if (item.updatedAt || item.eventAt) facts.push(`更新 ${denseDate(item.updatedAt ?? item.eventAt)}`);
  }
  const row = makeElement(doc, 'div', { className: 'bb-pkw-dense-item-facts' });
  for (const fact of facts) row.append(makeElement(doc, 'span', { className: 'bb-pkw-dense-fact', text: fact }));
  if (includeSummary && item.summary) row.append(makeElement(doc, 'span', { className: 'bb-pkw-muted', text: item.summary }));
  return row;
}

function denseContextStateNotice(doc, section, fallback = 'この情報はまだ確認できません。') {
  if (!section || section.state === 'ok') return null;
  const label = section.state === 'loading' ? '読み込み中' : section.state === 'failed' ? '読み取り失敗' : section.state === 'unknown' ? '未確認' : '未接続';
  const tone = section.state === 'failed' ? 'danger' : section.state === 'unknown' ? 'warning' : 'info';
  return workspaceNotice(doc, { label, text: section.message ?? fallback, tone, role: section.state === 'failed' ? 'alert' : 'status' });
}

function renderDenseItemRow(doc, item, { kind = 'task', onOpen, table = false, includeSummary = true } = {}) {
  const row = makeElement(doc, 'li', { className: `bb-pkw-dense-item bb-pkw-dense-item-${kind}` });
  const head = makeElement(doc, 'div', { className: 'bb-pkw-dense-item-head' });
  const title = cleanName(item.title, item.name) ?? '名前不明';
  if (typeof onOpen === 'function' && item.id) head.append(denseButton(doc, title, 'bb-pkw-dense-link', () => onOpen(item.id), { 'data-item-id': item.id }));
  else head.append(makeElement(doc, 'strong', { text: title }));
  if (item.status) head.append(badge(doc, item.status, 'muted'));
  row.append(head, denseItemFacts(doc, item, { table, includeSummary: !table && includeSummary }));
  return row;
}

function renderDenseTableHeader(doc) {
  const row = makeElement(doc, 'li', { className: 'bb-pkw-dense-table-header', attrs: { role: 'presentation' } });
  row.append(makeElement(doc, 'span', { text: '仕事' }), makeElement(doc, 'span', { text: '状態' }), makeElement(doc, 'span', { text: '担当' }), makeElement(doc, 'span', { text: '期限' }), makeElement(doc, 'span', { text: '更新' }));
  return row;
}

function sortDenseItems(items) {
  return [...items].sort((left, right) => {
    const leftDate = Date.parse(left.dueAt ?? left.updatedAt ?? left.eventAt ?? '') || Number.MAX_SAFE_INTEGER;
    const rightDate = Date.parse(right.dueAt ?? right.updatedAt ?? right.eventAt ?? '') || Number.MAX_SAFE_INTEGER;
    return leftDate - rightDate;
  });
}

function todayActionItems(items, now = new Date()) {
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  return sortDenseItems(items.filter((item) => {
    if (/完了|取消|キャンセル|中止|取下げ|completed|cancell?ed|done|closed/i.test(item.status ?? '')) return false;
    if (/確認待ち|要確認|承認待ち|blocked|needs.review|waiting/i.test(item.status ?? '')) return true;
    const due = Date.parse(item.dueAt ?? '');
    return Number.isFinite(due) && due <= endOfToday.getTime();
  }));
}

const DENSE_PARTICIPANT_STATUS_VALUES = new Set(['available', 'empty', 'partial', 'unavailable', 'unknown', 'stale', 'failed']);
const DENSE_PARTICIPANT_FRESHNESS_VALUES = new Set(['fresh', 'stale', 'unknown']);

function denseProjectPeople(payload) {
  const people = payload?.project?.people;
  if (!Array.isArray(people)) return [];
  return people.map((person) => {
    const id = textOrNull(person?.id);
    const name = textOrNull(person?.name) ?? textOrNull(person?.title);
    if (!id || !name || typeof person?.accountable !== 'boolean') return null;
    return { ...person, id, name };
  }).filter(Boolean);
}

function denseParticipantStatus(payload) {
  const raw = [payload?.participantStatus, payload?.participants_status, payload?.participantsStatus]
    .find((value) => value !== undefined && value !== null);
  if (raw === 'ready') return 'available';
  if (typeof raw === 'string' && DENSE_PARTICIPANT_STATUS_VALUES.has(raw)) return raw;
  return (Array.isArray(payload?.participants) && payload.participants.length > 0) || denseProjectPeople(payload).length > 0
    ? 'available'
    : 'unknown';
}

function denseParticipantFreshness(payload) {
  const raw = [payload?.participantFreshness, payload?.participants_freshness, payload?.participantsFreshness]
    .find((value) => value !== undefined && value !== null);
  return typeof raw === 'string' && DENSE_PARTICIPANT_FRESHNESS_VALUES.has(raw) ? raw : null;
}

function denseParticipantAbsenceConfirmed(payload) {
  return payload?.participantAbsenceConfirmed === true
    || payload?.participants_absence_confirmed === true
    || payload?.participantsAbsenceConfirmed === true;
}

function denseParticipantAsOf(payload) {
  const raw = [
    payload?.participantsAsOf,
    payload?.participantAsOf,
    payload?.participants_as_of,
    payload?.participant_as_of,
    payload?.participantsCheckedAt,
    payload?.participants_checked_at,
    payload?.participantCheckedAt,
    payload?.participant_checked_at,
  ].map(textOrNull).find(Boolean);
  if (!raw || Number.isNaN(Date.parse(raw))) return null;
  return formatDateTime(raw);
}

function denseParticipantReason(payload, state, freshness) {
  const explicit = textOrNull(payload?.participantUnavailableReason)
    ?? textOrNull(payload?.participants_unavailable_reason)
    ?? textOrNull(payload?.participantsUnavailableReason);
  if (explicit) return explicit;
  if (Array.isArray(payload?.warnings)) {
    const warning = payload.warnings
      .map((item) => textOrNull(item) ?? textOrNull(item?.reason) ?? textOrNull(item?.message))
      .find(Boolean);
    if (warning) return warning;
  }
  if (state === 'failed') return '関係者の詳細を取得できませんでした。';
  if (state === 'stale' || freshness === 'stale') {
    const checkedAt = denseParticipantAsOf(payload);
    return checkedAt
      ? `以前の情報です（確認時点: ${checkedAt}）。現在の関係者の詳細を未確認です。`
      : '以前の情報です。確認時点は未確認です。現在の関係者の詳細を未確認です。';
  }
  if (state === 'partial') return '一部の関係者だけを読み取っています。';
  return '関係者の詳細を未確認です。登録なしとは判断できません。';
}

function denseParticipantCountsZero(payload) {
  const project = payload?.project ?? {};
  return Number.isInteger(project.participantCount)
    && Number.isInteger(project.accountableCount)
    && project.participantCount === 0
    && project.accountableCount === 0;
}

function denseParticipantStrictZero(payload) {
  return denseParticipantCountsZero(payload)
    && Array.isArray(payload?.participants)
    && payload.participants.length === 0;
}

function denseParticipantSnapshot(payload) {
  const state = denseParticipantStatus(payload);
  const freshness = denseParticipantFreshness(payload);
  const absenceConfirmed = denseParticipantAbsenceConfirmed(payload);
  const confirmedEmpty = absenceConfirmed
    && (state === 'available' || state === 'empty')
    && freshness === 'fresh'
    && denseParticipantStrictZero(payload);
  const uncertain = !confirmedEmpty && (state === 'unknown' || state === 'unavailable' || state === 'partial' || state === 'stale' || state === 'failed' || freshness === 'unknown' || freshness === 'stale');
  return { state, freshness, absenceConfirmed, confirmedEmpty, uncertain, reason: denseParticipantReason(payload, state, freshness) };
}

function denseParticipantCountSummary(payload, snapshot) {
  const project = payload?.project ?? {};
  const counts = [];
  if (Number.isInteger(project.participantCount) && project.participantCount > 0) counts.push(`関係者${project.participantCount}人`);
  if (Number.isInteger(project.accountableCount) && project.accountableCount > 0) counts.push(`責任者${project.accountableCount}人`);
  if (counts.length === 0) {
    if (snapshot.confirmedEmpty && denseParticipantStrictZero(payload)) return '確認済みの件数: 関係者0人、責任者0人。';
    return '件数は未確認です。';
  }
  if (snapshot.uncertain) return `既知の件数（現在未確認）: ${counts.join('、')}。`;
  return `確認済みの件数: ${counts.join('、')}。`;
}

function denseParticipantMetricValue(payload, participantEdges, snapshot) {
  const project = payload?.project ?? {};
  if (Number.isInteger(project.participantCount) && project.participantCount > 0) return `${project.participantCount}人`;
  if (snapshot.confirmedEmpty && denseParticipantStrictZero(payload)) return '0人';
  if (participantEdges.length > 0) return `${participantEdges.length}人`;
  return '未確認';
}

function denseParticipantCountMismatch(payload, participantEdges, snapshot) {
  if (snapshot.uncertain) return false;
  const project = payload?.project ?? {};
  const declared = [project.participantCount, project.accountableCount]
    .some((value) => Number.isInteger(value) && value > 0);
  const namedPeople = denseProjectPeople(payload);
  if (denseParticipantCountsZero(payload) && participantEdges.length > 0) return true;
  if (participantEdges.length === 0 && namedPeople.length > 0) {
    const participantMismatch = Number.isInteger(project.participantCount)
      && project.participantCount >= 0
      && project.participantCount !== namedPeople.length;
    const accountableMismatch = Number.isInteger(project.accountableCount)
      && project.accountableCount >= 0
      && project.accountableCount !== namedPeople.filter((person) => person.accountable).length;
    return participantMismatch || accountableMismatch;
  }
  return participantEdges.length === 0 && declared;
}

function renderDenseOverview(doc, detail, context, entities, actions = {}) {
  const payload = projectDetailPayload(detail);
  const taskSection = contextTaskSection(context);
  const tasks = contextTaskItems(context);
  const records = contextRecordItems(context);
  const graphRecords = [...(entities?.values?.() ?? [])].filter((entity) => !['project', 'person'].includes(entity.type));
  const participantEdges = [...new Map((payload?.participants ?? [])
    .filter((edge) => edge?.counterpart?.id && (edge.counterpart.name || edge.counterpart.title))
    .map((edge) => [edge.counterpart.id, edge])).values()];
  const participantStatus = denseParticipantStatus(payload);
  const participantPeople = participantStatus === 'available'
    ? denseProjectPeople(payload).map((person) => ({
      counterpart: person,
      relation: person.accountable ? 'accountable_for' : 'participates_in',
      role: person.accountable ? '責任者' : null,
    }))
    : [];
  const participants = (participantEdges.length > 0 ? participantEdges : participantPeople).slice(0, 6);
  const participantSnapshot = denseParticipantSnapshot(payload);
  const participantCountSummary = denseParticipantCountSummary(payload, participantSnapshot);
  const participantCountMismatch = denseParticipantCountMismatch(payload, participantEdges, participantSnapshot);
  const recentRecords = records.length > 0 ? sortDenseItems(records).slice(0, 4) : graphRecords.slice(0, 4);
  const updated = [...tasks, ...records]
    .filter((item) => item.updatedAt || item.eventAt)
    .sort((left, right) => (Date.parse(right.updatedAt ?? right.eventAt) || 0) - (Date.parse(left.updatedAt ?? left.eventAt) || 0))
    .slice(0, 4);
  const due = todayActionItems(tasks).slice(0, 6);
  const total = explicitSectionTotal(taskSection);
  const taskMetric = total === null ? (taskSection?.state === 'ok' ? `${tasks.length}件表示` : '未確認') : `${total}件`;
  const taskNote = taskSection?.state === 'ok' ? (total === null ? '総数は未確認' : '取得済みの総数') : '取得状態を確認中';
  const panel = makeElement(doc, 'section', { className: 'bb-pkw-dense-overview', attrs: { 'aria-label': 'プロジェクト概要' } });
  const intro = makeElement(doc, 'div', { className: 'bb-pkw-dense-intro' });
  intro.append(makeElement(doc, 'div', { className: 'bb-pkw-dense-eyebrow', text: '今日見る' }), makeElement(doc, 'h3', { text: cleanName(payload?.project?.name, 'プロジェクト') }), makeElement(doc, 'p', { className: 'bb-pkw-muted', text: '量を把握して、必要な仕事と根拠へ進みます。' }));
  panel.append(intro);
  const metrics = makeElement(doc, 'div', { className: 'bb-pkw-dense-metrics', attrs: { 'aria-label': '量の指標' } });
  metrics.append(
    denseMetric(doc, '仕事', taskMetric, taskNote),
    denseMetric(doc, '今日扱う仕事', taskSection?.state === 'ok' ? `${due.length}件` : '未確認', taskSection?.state === 'ok' ? '期限・更新が確認できる順' : 'タスクの状態を確認中'),
    denseMetric(doc, '前回からの変化', updated.length > 0 ? `${updated.length}件` : '未確認', updated.length > 0 ? '更新時点がある記録' : '更新時点が未確認'),
    denseMetric(doc, '関係者', denseParticipantMetricValue(payload, participantEdges, participantSnapshot), participantCountSummary ?? '現在の関係者の詳細を確認中'),
  );
  panel.append(metrics);

  const primaryGrid = makeElement(doc, 'div', { className: 'bb-pkw-dense-grid' });
  const today = makeElement(doc, 'section', { className: 'bb-pkw-dense-card', attrs: { 'aria-label': '今日判断・対応すること' } });
  const todayHead = makeElement(doc, 'div', { className: 'bb-pkw-dense-card-head' });
  todayHead.append(makeElement(doc, 'h4', { text: '今日判断・対応すること' }));
  if (typeof actions.openWorkList === 'function') todayHead.append(denseButton(doc, 'すべて見る', 'bb-pkw-dense-action', actions.openWorkList));
  today.append(todayHead);
  const todayNotice = denseContextStateNotice(doc, taskSection ?? (context?.state && context.state !== 'ok' ? context : { state: 'unknown' }), 'タスクを読み取れませんでした。');
  if (todayNotice) today.append(todayNotice);
  if (!todayNotice && due.length === 0) today.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: '表示できる仕事はありません。' }));
  if (!todayNotice && due.length > 0) {
    const list = makeElement(doc, 'ul', { className: 'bb-pkw-dense-list bb-pkw-dense-table' });
    list.append(renderDenseTableHeader(doc));
    for (const item of due) list.append(renderDenseItemRow(doc, item, { onOpen: actions.openWorkDetail, table: true }));
    today.append(list);
  }
  primaryGrid.append(today);

  const changes = makeElement(doc, 'section', { className: 'bb-pkw-dense-card', attrs: { 'aria-label': '前回からの変化' } });
  const changesHead = makeElement(doc, 'div', { className: 'bb-pkw-dense-card-head' });
  changesHead.append(makeElement(doc, 'h4', { text: '前回からの変化' }));
  changes.append(changesHead);
  if (updated.length === 0) changes.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: '更新時点のある記録は未確認です。' }));
  else {
    const list = makeElement(doc, 'ul', { className: 'bb-pkw-dense-list bb-pkw-dense-table bb-pkw-dense-change-table' });
    list.append(renderDenseTableHeader(doc));
    for (const item of updated) list.append(renderDenseItemRow(doc, item, { kind: 'change', onOpen: records.includes(item) ? actions.openRecordDetail : actions.openWorkDetail, table: true }));
    changes.append(list);
  }
  primaryGrid.append(changes);
  panel.append(primaryGrid);

  const supportingGrid = makeElement(doc, 'div', { className: 'bb-pkw-dense-grid bb-pkw-dense-supporting-grid' });
  const recent = makeElement(doc, 'section', { className: 'bb-pkw-dense-card', attrs: { 'aria-label': '最近の記録' } });
  const recentHead = makeElement(doc, 'div', { className: 'bb-pkw-dense-card-head' });
  recentHead.append(makeElement(doc, 'h4', { text: '最近の記録' }), makeElement(doc, 'span', { className: 'bb-pkw-muted', text: recentRecords.length > 0 ? `${recentRecords.length}件を表示` : '未確認' }));
  recent.append(recentHead);
  if (recentRecords.length === 0) recent.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: '最近の記録は未確認です。' }));
  else {
    const list = makeElement(doc, 'ul', { className: 'bb-pkw-dense-record-list' });
    for (const item of recentRecords) list.append(renderDenseItemRow(doc, item, { kind: 'record', onOpen: actions.openRecordDetail }));
    recent.append(list);
  }
  supportingGrid.append(recent);

  const people = makeElement(doc, 'section', { className: 'bb-pkw-dense-card', attrs: { 'aria-label': '関係者' } });
  const peopleHead = makeElement(doc, 'div', { className: 'bb-pkw-dense-card-head' });
  peopleHead.append(makeElement(doc, 'h4', { text: '関係者' }), makeElement(doc, 'span', { className: 'bb-pkw-muted', text: participants.length > 0 ? `${participants.length}人を表示` : '未確認' }));
  people.append(peopleHead);
  if (participantCountSummary) people.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: participantCountSummary }));
  if (participantSnapshot.uncertain) {
    people.append(workspaceNotice(doc, {
      label: participantSnapshot.state === 'failed' ? '読み取り失敗' : '未確認',
      text: participantSnapshot.reason,
      tone: participantSnapshot.state === 'failed' ? 'danger' : 'info',
    }));
  } else if (participantCountMismatch) {
    people.append(workspaceNotice(doc, {
      label: '詳細未確認',
      text: '既知の件数と取得した関係者が一致しません。現在の関係者の詳細を読み取れていません。',
      tone: 'warning',
    }));
  } else if (participants.length === 0 && !participantSnapshot.confirmedEmpty) {
    people.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: '関係者の詳細を未確認です。登録なしとは判断できません。' }));
  } else if (participants.length === 0 && participantSnapshot.confirmedEmpty) {
    people.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: '確認できた関係者はありません。' }));
  }
  if (participants.length > 0) {
    const list = makeElement(doc, 'ul', { className: 'bb-pkw-dense-list' });
    for (const edge of participants) {
      const person = edge.counterpart;
      const row = makeElement(doc, 'li', { className: 'bb-pkw-dense-item' });
      row.append(recordLink(doc, cleanName(person.name, person.title), person.id, actions.openGraphEntity, 'bb-pkw-dense-link'));
      row.append(badge(doc, relationLabel(edge.relation), edge.relation === 'accountable_for' ? 'accent' : 'muted'));
      const facts = [textOrNull(edge.role) ? `役割: ${edge.role}` : null, textOrNull(edge.context) ? `文脈: ${edge.context}` : null].filter(Boolean);
      if (facts.length > 0) row.append(makeElement(doc, 'span', { className: 'bb-pkw-muted', text: facts.join(' · ') }));
      list.append(row);
    }
    people.append(list);
  }
  if (typeof actions.retryParticipants === 'function' && (participantSnapshot.uncertain || participantCountMismatch || (participants.length === 0 && !participantSnapshot.confirmedEmpty))) {
    people.append(denseButton(doc, '再試行', 'bb-pkw-dense-action', actions.retryParticipants, { 'aria-label': '関係者の読み取りを再試行' }));
  }
  supportingGrid.append(people);
  panel.append(supportingGrid);
  return panel;
}

function renderWorkList(doc, context, actions = {}, state = {}) {
  const section = contextTaskSection(context);
  const allItems = contextTaskItems(context);
  const panel = makeElement(doc, 'section', { className: 'bb-pkw-panel bb-pkw-route bb-pkw-work-list', attrs: { role: 'tabpanel', 'aria-label': '仕事一覧' } });
  const heading = makeElement(doc, 'div', { className: 'bb-pkw-route-heading' });
  heading.append(denseButton(doc, '← 概要', 'bb-pkw-back', actions.openOverview), makeElement(doc, 'div', { className: 'bb-pkw-route-title' }));
  heading.children[1].append(makeElement(doc, 'h3', { text: '仕事一覧' }), makeElement(doc, 'p', { className: 'bb-pkw-muted', text: section?.state === 'ok' ? '状態・担当・期限で必要な行だけを確認します。' : '取得状態を確認しながら表示します。' }));
  panel.append(heading);
  const notice = denseContextStateNotice(doc, section ?? (context?.state !== 'ok' ? context : null), 'タスクを読み取れませんでした。');
  if (notice) panel.append(notice);
  const controls = makeElement(doc, 'div', { className: 'bb-pkw-work-controls', attrs: { 'aria-label': '仕事の絞り込み' } });
  const search = makeElement(doc, 'input', { className: 'bb-pkw-work-search', attrs: { type: 'search', name: 'work-search', placeholder: '仕事を検索', 'aria-label': '仕事を検索' } });
  const status = makeElement(doc, 'select', { className: 'bb-pkw-work-status', attrs: { name: 'work-status', 'aria-label': '状態で絞り込む' } });
  status.append(makeElement(doc, 'option', { text: 'すべての状態', attrs: { value: '' } }));
  for (const value of new Set(allItems.map((item) => item.status).filter(Boolean))) status.append(makeElement(doc, 'option', { text: value, attrs: { value } }));
  const owner = makeElement(doc, 'select', { className: 'bb-pkw-work-owner', attrs: { name: 'work-owner', 'aria-label': '担当で絞り込む' } });
  owner.append(makeElement(doc, 'option', { text: 'すべての担当', attrs: { value: '' } }));
  for (const value of new Set(allItems.map((item) => item.owner ?? item.assignee).filter(Boolean))) owner.append(makeElement(doc, 'option', { text: value, attrs: { value } }));
  const due = makeElement(doc, 'select', { className: 'bb-pkw-work-due', attrs: { name: 'work-due', 'aria-label': '期限で絞り込む' } });
  due.append(
    makeElement(doc, 'option', { text: 'すべての期限', attrs: { value: '' } }),
    makeElement(doc, 'option', { text: '期限あり', attrs: { value: 'set' } }),
    makeElement(doc, 'option', { text: '期限未確認', attrs: { value: 'missing' } }),
  );
  controls.append(search, status, owner, due);
  search.value = state.query ?? '';
  status.value = state.status ?? '';
  owner.value = state.owner ?? '';
  due.value = state.due ?? '';
  panel.append(controls);
  const count = makeElement(doc, 'p', { className: 'bb-pkw-work-count' });
  const rows = makeElement(doc, 'div', { className: 'bb-pkw-work-rows', attrs: { role: 'list', 'aria-label': '仕事の行' } });
  const pager = makeElement(doc, 'nav', { className: 'bb-pkw-list-pager', attrs: { 'aria-label': '仕事一覧のページ' } });
  const previous = denseButton(doc, '前へ', 'bb-pkw-dense-action', () => { state.page -= 1; renderRows(); });
  const next = denseButton(doc, '次へ', 'bb-pkw-dense-action', () => { state.page += 1; renderRows(); });
  const pageLabel = makeElement(doc, 'span', { className: 'bb-pkw-muted' });
  pager.append(previous, pageLabel, next);
  panel.append(count, rows, pager);
  const renderRows = () => {
    const query = String(search.value ?? '').trim().toLocaleLowerCase();
    const selectedStatus = String(status.value ?? '');
    const selectedOwner = String(owner.value ?? '');
    const selectedDue = String(due.value ?? '');
    const visible = allItems.filter((item) => {
      if (selectedStatus && item.status !== selectedStatus) return false;
      if (selectedOwner && (item.owner ?? item.assignee) !== selectedOwner) return false;
      if (selectedDue === 'set' && !item.dueAt) return false;
      if (selectedDue === 'missing' && item.dueAt) return false;
      if (!query) return true;
      return [item.title, item.summary, item.owner, item.assignee, item.status].filter(Boolean).some((value) => String(value).toLocaleLowerCase().includes(query));
    });
    const total = explicitSectionTotal(section);
    state.page = Math.max(0, Math.min(state.page ?? 0, Math.max(0, Math.ceil(visible.length / 16) - 1)));
    const display = visible.slice(state.page * 16, (state.page + 1) * 16);
    const start = display.length > 0 ? state.page * 16 + 1 : 0;
    const end = state.page * 16 + display.length;
    count.textContent = `取得済み ${allItems.length}件 · 条件一致 ${visible.length}件 · 表示 ${start}–${end}件 · 総数 ${section?.state === 'ok' && total !== null ? `${total}件${total > allItems.length ? '（続き未取得）' : ''}` : '未確認'}`;
    pageLabel.textContent = `${state.page + 1}ページ目`;
    previous.disabled = state.page === 0;
    next.disabled = (state.page + 1) * 16 >= visible.length;
    rows.replaceChildren();
    if (display.length === 0) {
      rows.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: section?.state === 'ok' ? '条件に一致する仕事はありません。' : '仕事の行は未確認です。' }));
      return;
    }
    const header = makeElement(doc, 'div', { className: 'bb-pkw-work-row bb-pkw-work-row-header', attrs: { role: 'presentation' } });
    header.append(makeElement(doc, 'span', { text: '仕事' }), makeElement(doc, 'span', { text: '状態' }), makeElement(doc, 'span', { text: '担当' }), makeElement(doc, 'span', { text: '期限' }), makeElement(doc, 'span', { text: '更新' }));
    rows.append(header);
    for (const item of display) {
      const row = makeElement(doc, 'div', { className: 'bb-pkw-work-row', attrs: { role: 'listitem' } });
      row.append(denseButton(doc, item.title, 'bb-pkw-dense-link', () => actions.openWorkDetail?.(item.id), { 'data-item-id': item.id }), makeElement(doc, 'span', { text: item.status ?? '未確認' }), makeElement(doc, 'span', { text: item.owner ?? item.assignee ?? '未確認' }), makeElement(doc, 'span', { text: denseDate(item.dueAt) }), makeElement(doc, 'span', { text: denseDate(item.updatedAt) }));
      rows.append(row);
    }
  };
  const resetRows = () => {
    Object.assign(state, { query: search.value, status: status.value, owner: owner.value, due: due.value, page: 0 });
    renderRows();
  };
  search.addEventListener('input', resetRows);
  status.addEventListener('change', resetRows);
  owner.addEventListener('change', resetRows);
  due.addEventListener('change', resetRows);
  renderRows();
  return panel;
}

function renderRecordList(doc, context, sectionId, actions = {}, state = {}) {
  const section = contextSectionById(context, [sectionId]);
  const title = CONTEXT_CATEGORIES.find(([id]) => id === sectionId)?.[1] ?? section?.title ?? '記録';
  const items = Array.isArray(section?.items) ? section.items : [];
  const panel = makeElement(doc, 'section', { className: 'bb-pkw-panel bb-pkw-route bb-pkw-record-list', attrs: { role: 'tabpanel', 'aria-label': `${title}一覧` } });
  const heading = makeElement(doc, 'div', { className: 'bb-pkw-route-heading' });
  heading.append(denseButton(doc, '← 概要', 'bb-pkw-back', actions.openOverview), makeElement(doc, 'h3', { text: `${title}一覧` }));
  panel.append(heading);
  const notice = denseContextStateNotice(doc, section ?? (context?.state !== 'ok' ? context : { state: 'unknown' }), 'この区分を読み取れませんでした。');
  if (notice) panel.append(notice);
  const controls = makeElement(doc, 'div', { className: 'bb-pkw-work-controls', attrs: { 'aria-label': `${title}の絞り込み` } });
  const search = makeElement(doc, 'input', { className: 'bb-pkw-work-search', attrs: { type: 'search', name: 'record-search', placeholder: `${title}を検索`, 'aria-label': `${title}を検索` } });
  const status = makeElement(doc, 'select', { className: 'bb-pkw-work-status', attrs: { name: 'record-status', 'aria-label': '状態で絞り込む' } });
  status.append(makeElement(doc, 'option', { text: 'すべての状態', attrs: { value: '' } }));
  for (const value of new Set(items.map((item) => item.status).filter(Boolean))) status.append(makeElement(doc, 'option', { text: value, attrs: { value } }));
  controls.append(search, status);
  search.value = state.query ?? '';
  status.value = state.status ?? '';
  panel.append(controls);
  const count = makeElement(doc, 'p', { className: 'bb-pkw-work-count' });
  const rows = makeElement(doc, 'ul', { className: 'bb-pkw-dense-list', attrs: { 'aria-label': `${title}の行` } });
  const pager = makeElement(doc, 'nav', { className: 'bb-pkw-list-pager', attrs: { 'aria-label': `${title}一覧のページ` } });
  const previous = denseButton(doc, '前へ', 'bb-pkw-dense-action', () => { state.page -= 1; renderRows(); });
  const next = denseButton(doc, '次へ', 'bb-pkw-dense-action', () => { state.page += 1; renderRows(); });
  const pageLabel = makeElement(doc, 'span', { className: 'bb-pkw-muted' });
  pager.append(previous, pageLabel, next);
  panel.append(count, rows, pager);
  const renderRows = () => {
    const query = String(search.value ?? '').trim().toLocaleLowerCase();
    const selectedStatus = String(status.value ?? '');
    const visible = items.filter((item) => {
      if (selectedStatus && item.status !== selectedStatus) return false;
      return !query || [item.title, item.summary, item.status, item.owner, item.body].filter(Boolean).some((value) => String(value).toLocaleLowerCase().includes(query));
    });
    state.page = Math.max(0, Math.min(state.page ?? 0, Math.max(0, Math.ceil(visible.length / 16) - 1)));
    const display = visible.slice(state.page * 16, (state.page + 1) * 16);
    const start = display.length > 0 ? state.page * 16 + 1 : 0;
    const end = state.page * 16 + display.length;
    const total = explicitSectionTotal(section);
    count.textContent = `取得済み ${items.length}件 · 条件一致 ${visible.length}件 · 表示 ${start}–${end}件 · 総数 ${section?.state === 'ok' && total !== null ? `${total}件${total > items.length ? '（続き未取得）' : ''}` : '未確認'}`;
    pageLabel.textContent = `${state.page + 1}ページ目`;
    previous.disabled = state.page === 0;
    next.disabled = (state.page + 1) * 16 >= visible.length;
    rows.replaceChildren();
    if (visible.length === 0) {
      rows.append(makeElement(doc, 'li', { className: 'bb-pkw-muted', text: section?.state === 'ok' ? '条件に一致する記録はありません。' : '記録の行は未確認です。' }));
      return;
    }
    for (const item of display) rows.append(renderDenseItemRow(doc, item, { kind: 'record', onOpen: actions.openRecordDetail, includeSummary: false }));
  };
  const resetRows = () => { Object.assign(state, { query: search.value, status: status.value, page: 0 }); renderRows(); };
  search.addEventListener('input', resetRows);
  status.addEventListener('change', resetRows);
  renderRows();
  return panel;
}

function detailDefinition(doc, item) {
  return workspaceDefinition(doc, [
    ['状態', item.status],
    ['担当', item.owner ?? item.assignee],
    ['期限', item.dueAt ? denseDate(item.dueAt) : null],
    ['更新', item.updatedAt ? denseDate(item.updatedAt) : null],
    ['発生', item.eventAt ? denseDate(item.eventAt) : null],
    ['出典', sourceText(item.source, item.sourcePath, item.provenance)],
  ]);
}

function renderWorkDetail(doc, item, context, actions = {}) {
  const panel = makeElement(doc, 'section', { className: 'bb-pkw-panel bb-pkw-route bb-pkw-detail', attrs: { role: 'tabpanel', 'aria-label': '仕事詳細' } });
  const heading = makeElement(doc, 'div', { className: 'bb-pkw-route-heading' });
  heading.append(denseButton(doc, '← 仕事一覧', 'bb-pkw-back', actions.openWorkList), makeElement(doc, 'div', { className: 'bb-pkw-route-title' }));
  heading.children[1].append(makeElement(doc, 'h3', { text: item?.title ?? '仕事詳細' }), item?.status ? badge(doc, item.status, 'accent') : null);
  panel.append(heading);
  if (!item) {
    panel.append(workspaceNotice(doc, { label: '未確認', text: 'この仕事のIDに一致する記録を確認できません。', tone: 'warning' }));
    return panel;
  }
  const columns = makeElement(doc, 'div', { className: 'bb-pkw-detail-columns' });
  const main = makeElement(doc, 'div', { className: 'bb-pkw-detail-main' });
  const bodyCard = makeElement(doc, 'section', { className: 'bb-pkw-dense-card', attrs: { 'aria-label': '仕事の内容' } });
  bodyCard.append(makeElement(doc, 'h4', { text: '仕事の内容' }));
  const body = firstText(item.body, item.description, item.summary);
  bodyCard.append(makeElement(doc, 'p', { className: body ? 'bb-pkw-detail-body' : 'bb-pkw-muted', text: body ?? '本文は未接続です。要約以外の内容は未確認です。' }));
  main.append(bodyCard);
  const records = [item.sourceRecordId, item.relatedRecordId, ...(item.recordIds ?? [])].filter(Boolean);
  const related = makeElement(doc, 'section', { className: 'bb-pkw-dense-card', attrs: { 'aria-label': '関連記録' } });
  related.append(makeElement(doc, 'h4', { text: '関連記録' }));
  if (records.length === 0) related.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: '関連記録のIDは未接続です。関係を推測して追加していません。' }));
  else {
    const list = makeElement(doc, 'ul', { className: 'bb-pkw-dense-list' });
    for (const id of records) {
      const row = makeElement(doc, 'li');
      row.append(denseButton(doc, id, 'bb-pkw-dense-link', () => actions.openRecordDetail?.(id), { 'data-record-id': id }));
      list.append(row);
    }
    related.append(list);
  }
  main.append(related);
  columns.append(main);
  const side = makeElement(doc, 'aside', { className: 'bb-pkw-detail-side', attrs: { 'aria-label': '仕事の属性' } });
  const sideCard = makeElement(doc, 'section', { className: 'bb-pkw-dense-card' });
  sideCard.append(makeElement(doc, 'h4', { text: '属性' }), detailDefinition(doc, item));
  if (Array.isArray(item.unknowns) && item.unknowns.length > 0) sideCard.append(makeElement(doc, 'h4', { text: '未確認' }), makeElement(doc, 'p', { className: 'bb-pkw-muted', text: item.unknowns.join(' · ') }));
  side.append(sideCard);
  columns.append(side);
  panel.append(columns);
  return panel;
}

function renderRecordDetail(doc, record, context, actions = {}) {
  const panel = makeElement(doc, 'section', { className: 'bb-pkw-panel bb-pkw-route bb-pkw-detail', attrs: { role: 'tabpanel', 'aria-label': '記録詳細' } });
  const heading = makeElement(doc, 'div', { className: 'bb-pkw-route-heading' });
  heading.append(denseButton(doc, actions.recordSectionTitle ? `← ${actions.recordSectionTitle}一覧` : '← 概要', 'bb-pkw-back', actions.recordSectionTitle ? () => actions.openSectionList?.(actions.recordSectionId) : actions.openOverview), makeElement(doc, 'div', { className: 'bb-pkw-route-title' }));
  heading.children[1].append(makeElement(doc, 'h3', { text: cleanName(record?.title, record?.name) ?? '記録詳細' }), record?.kind || record?.type ? badge(doc, typeLabel(record.kind ?? record.type), 'accent') : null);
  panel.append(heading);
  if (!record) {
    panel.append(workspaceNotice(doc, { label: '未確認', text: 'この記録のIDに一致する内容を確認できません。', tone: 'warning' }));
    return panel;
  }
  const columns = makeElement(doc, 'div', { className: 'bb-pkw-detail-columns' });
  const main = makeElement(doc, 'div', { className: 'bb-pkw-detail-main' });
  const summary = makeElement(doc, 'section', { className: 'bb-pkw-dense-card', attrs: { 'aria-label': '記録の要点' } });
  summary.append(makeElement(doc, 'h4', { text: '記録の要点' }), makeElement(doc, 'p', { className: record.body || record.summary ? 'bb-pkw-detail-body' : 'bb-pkw-muted', text: firstText(record.body, record.summary) ?? '本文・要約は未確認です。' }));
  main.append(summary);
  const related = makeElement(doc, 'section', { className: 'bb-pkw-dense-card', attrs: { 'aria-label': '関連する仕事' } });
  related.append(makeElement(doc, 'h4', { text: '関連する仕事' }));
  const tasks = contextTaskItems(context);
  const relatedTask = tasks.find((task) => task.relatedTaskId === record.id || task.sourceRecordId === record.id || (task.recordIds ?? []).includes(record.id));
  if (record.relatedTaskId) {
    const task = tasks.find((candidate) => candidate.id === record.relatedTaskId);
    if (task) related.append(denseButton(doc, task.title, 'bb-pkw-dense-link', () => actions.openWorkDetail?.(task.id), { 'data-task-id': task.id }));
    else related.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: `仕事ID ${record.relatedTaskId} は未確認です。` }));
  } else if (relatedTask) related.append(denseButton(doc, relatedTask.title, 'bb-pkw-dense-link', () => actions.openWorkDetail?.(relatedTask.id), { 'data-task-id': relatedTask.id }));
  else related.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: '関連する仕事のIDは未接続です。' }));
  main.append(related);
  columns.append(main);
  const side = makeElement(doc, 'aside', { className: 'bb-pkw-detail-side', attrs: { 'aria-label': '記録の属性' } });
  const sideCard = makeElement(doc, 'section', { className: 'bb-pkw-dense-card' });
  sideCard.append(makeElement(doc, 'h4', { text: '出典と状態' }), detailDefinition(doc, record));
  const unknowns = Array.isArray(record.unknowns) ? record.unknowns : [];
  if (unknowns.length > 0) sideCard.append(makeElement(doc, 'h4', { text: '未確認' }), makeElement(doc, 'p', { className: 'bb-pkw-muted', text: unknowns.join(' · ') }));
  side.append(sideCard);
  columns.append(side);
  panel.append(columns);
  return panel;
}

function renderOverview(doc, detail, context, entities, actions = {}) {
  const payload = projectDetailPayload(detail);
  const project = payload?.project;
  const panel = makeElement(doc, 'div', { className: 'bb-pkw-panel bb-pkw-overview', attrs: { role: 'tabpanel', 'aria-label': '概要' } });
  const overview = normalizeProjectOverview(payload?.overview);
  if (overview) {
    panel.append(renderProjectOverview(doc, overview, { projectName: project?.name, actions }));
    panel.append(renderContextDirectory(doc, context, actions));
    return panel;
  }
  panel.append(renderDenseOverview(doc, detail, context, entities, actions));
  panel.append(renderContextDirectory(doc, context, actions));
  const summary = makeElement(doc, 'section', { className: 'bb-pkw-section', attrs: { 'aria-label': '目的と現在地' } });
  summary.append(makeElement(doc, 'h3', { text: '目的と現在地' }), workspaceDefinition(doc, [
    ['目的', textOrNull(project?.goal)],
    ['状態', textOrNull(project?.status)],
    ['有効期間', validityText(project?.validFrom, project?.validTo)],
    ['出典', sourceLabel(payload?.source)],
    ['読み取った時点', payload?.asOf ? formatDateTime(payload.asOf) : null],
  ]));
  panel.append(summary);
  const unknowns = projectKnowledgeUnknowns(detail);
  if (unknowns.length > 0) {
    const missing = makeElement(doc, 'section', { className: 'bb-pkw-section bb-pkw-unknown', attrs: { 'aria-label': '未記録・未確認' } });
    missing.append(makeElement(doc, 'h3', { text: '未記録・未確認' }));
    const list = makeElement(doc, 'ul');
    for (const unknown of unknowns) list.append(makeElement(doc, 'li', { text: unknown }));
    missing.append(list);
    panel.append(missing);
  }
  return panel;
}

/**
 * Mounts the shared project knowledge UI.  `mountGraph` is normally backed by
 * Sigma.js in the host and is intentionally injected to keep this module
 * testable and usable by the organization shell.
 */
export function createProjectKnowledgeWorkspace({
  document: explicitDocument,
  detail,
  context = null,
  mountGraph,
  readEntity,
  onTabChange,
  onRetryProject,
  detailPresentation,
  hostTabs = [],
  renderTabTools,
  overview: overviewConfig = {},
  recordNavigation = {},
  initialViewState,
} = {}) {
  const doc = getDocument(explicitDocument);
  const payload = projectDetailPayload(detail);
  const project = payload?.project;
  if (!project) throw new TypeError('project detail is required');
  const workspaceProjectId = cleanId(project.id);
  const tabbedDetail = detailPresentation === 'tabs';
  const extraTabs = [];
  const tabIds = new Set(['overview', 'graph']);
  for (const tab of Array.isArray(hostTabs) ? hostTabs : []) {
    if (!tab || typeof tab.id !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(tab.id) || tabIds.has(tab.id) || typeof tab.label !== 'string' || !tab.label.trim() || typeof tab.render !== 'function') continue;
    tabIds.add(tab.id); extraTabs.push(tab);
  }
  // Keep the project-bound projection separate from the mutable exploration
  // graph.  Reading a related entity may reveal arbitrary neighboring records,
  // but those records are not evidence that they belong to this project.
  const overviewEntities = graphEntityMap(payload);
  const overviewEdges = graphEvidenceEdges(payload);
  const overviewProjectionRecords = projectOverviewProjectionRecords(normalizeProjectOverview(payload?.overview));
  const entities = new Map(overviewEntities);
  function canonicalRootId() {
    if (!tabbedDetail || typeof recordNavigation.resolveProjectRecordId !== 'function') return null;
    try { return cleanId(recordNavigation.resolveProjectRecordId(project.id)); } catch { return null; }
  }
  function displayRecordId(id, rootId = canonicalRootId()) { return rootId && id === rootId ? project.id : id; }
  function displayEdge(edge) {
    const rootId = canonicalRootId();
    const source = displayRecordId(edge.source, rootId), target = displayRecordId(edge.target, rootId);
    return source === edge.source && target === edge.target ? edge : { ...edge, rawSource: edge.source, rawTarget: edge.target, source, target };
  }
  const edges = overviewEdges.map(displayEdge);
  let destroyed = false;
  let hostTabHandle = null;
  let selectedId = project.id;
  let activeTab = 'overview';
  let graphHandle = null;
  let graphCameraState = null;
  const graphFreshNodeIds = new Set();
  let graphResetPending = false;
  let graphEntryReveal = false;
  let graphRevealState = null;
  let pendingGraphFocus = null;
  let graphTimer = null;
  let graphMountToken = 0;
  let graphFailure = null;
  let entityRead = null;
  let entityReadRequest = 0;
  let graphSearch = '';
  let graphType = '';
  let selectedAnonymous = null;
  if (initialViewState?.projectId === workspaceProjectId) {
    graphCameraState = initialViewState.graphCameraState ?? null;
    graphRevealState = initialViewState.graphRevealState ?? null;
    if (initialViewState.focusNodeId && entities.has(initialViewState.focusNodeId)) pendingGraphFocus = { nodeId: initialViewState.focusNodeId };
    if (tabIds.has(initialViewState.activeTab)) activeTab = initialViewState.activeTab;
    const requested = cleanId(initialViewState.selectedId);
    if (entities.has(requested) || overviewProjectionRecords.has(requested) || (tabbedDetail && projectKnowledgeRecordDirectory(payload, context).some(record => record.id === requested))) selectedId = requested;
    if (typeof initialViewState.graphSearch === 'string') graphSearch = initialViewState.graphSearch;
    if (typeof initialViewState.graphType === 'string' && (!tabbedDetail || RECORD_TYPES.some(([value]) => value === initialViewState.graphType))) graphType = initialViewState.graphType;
    const anonymous = initialViewState.selectedAnonymous;
    if (tabbedDetail && anonymous) {
      if (projectKnowledgeRecordDirectory(payload, context).some(record => !record.id && record.key === anonymous.key && record.signature === anonymous.signature)) selectedAnonymous = { ...anonymous };
      else selectedId = project.id;
    }
  }
  let currentContext = context;
  let activeView = 'overview';
  let selectedContextId = null;
  let selectedSectionId = null;
  const listViewStates = new Map();
  const listViewState = (id) => {
    if (!listViewStates.has(id)) listViewStates.set(id, {});
    return listViewStates.get(id);
  };
  // Keep direct references as well as the DOM lookup.  The local test harness
  // intentionally has no querySelector implementation, and a host can replace
  // the panel while a detail read is still in flight.
  let selectedPanel = null;
  let recordTypeControls = null;
  let recordTypeSignature = '';
  let recordCount = null;
  let recordStates = null;
  let graphExit = null;

  const root = makeElement(doc, 'section', {
    className: `bb-pkw${tabbedDetail ? ' bb-pkw--tabbed-detail' : ''}`,
    attrs: {
      'data-contract-version': PROJECT_WORKSPACE_CONTRACT_VERSION,
      'data-project-id': cleanId(project.id),
      'aria-label': 'プロジェクトの知識',
    },
  });
  const body = makeElement(doc, 'div', { className: 'bb-pkw-body' });
  const tabs = makeElement(doc, 'div', { className: 'bb-pkw-tabs', attrs: { role: 'tablist', 'aria-label': 'プロジェクト情報の表示' } });
  const tabStrip = workspaceTabStrip(tabs, tabbedDetail ? { appearance: 'header' } : {});
  const panels = makeElement(doc, 'div', { className: 'bb-pkw-panels' });
  if (!tabbedDetail) root.append(makeElement(doc, 'div', { className: 'bb-pkw-kicker', text: 'プロジェクトの記録' }));
  const header = makeElement(doc, 'header', { className: 'bb-pkw-header' });
  header.append(makeElement(doc, 'h2', { text: project.name }), makeElement(doc, 'p', { className: 'bb-pkw-lead', text: '目的・関係・判断の根拠を、実際に記録された情報からたどれます。' }));
  const metadata = makeElement(doc, 'div', { className: 'bb-pkw-meta' });
  if (sourceLabel(payload.source)) metadata.append(badge(doc, `出典: ${sourceLabel(payload.source)}`, 'muted'));
  if (payload.asOf) metadata.append(badge(doc, `読み取り: ${formatDateTime(payload.asOf)}`, 'muted'));
  header.append(metadata);
  if (!tabbedDetail) root.append(header);
  const tabRow = makeElement(doc, 'div', { className: 'bb-pkw-tab-row' });
  const tools = makeElement(doc, 'div', { className: 'bb-pkw-tab-tools bb-ws-topbar-tools' });
  if (tabbedDetail || typeof renderTabTools === 'function') {
    tabRow.append(tabs, tools);
    root.append(tabRow, panels);
  } else root.append(tabs, panels);
  if (!tabbedDetail) root.append(body);

  function setTab(tab) {
    if (destroyed || !tabIds.has(tab)) return;
    activeTab = tab;
    if (tabbedDetail && tab === 'graph') resetDetailedGraphEntry();
    if (activeTab === 'overview') {
      activeView = 'overview';
      selectedContextId = null;
    }
    if (typeof onTabChange === 'function') onTabChange(activeTab);
    render();
  }

  function resetDetailedGraphEntry() {
    selectedId = project.id; selectedAnonymous = null; entityRead = null; entityReadRequest += 1;
    graphSearch = ''; graphType = ''; graphCameraState = null; graphResetPending = true; graphEntryReveal = true; graphRevealState = null; pendingGraphFocus = null;
    graphFreshNodeIds.clear();
    for (const id of entities.keys()) if (id !== project.id) graphFreshNodeIds.add(id);
  }

  function findContextItem(id, kind = null) {
    const target = cleanId(id);
    if (!target) return null;
    const candidates = kind === 'task' ? contextTaskItems(currentContext) : kind === 'record' ? contextRecordItems(currentContext) : [...contextTaskItems(currentContext), ...contextRecordItems(currentContext)];
    return candidates.find((item) => item.id === target) ?? null;
  }

  function openOverview() {
    if (destroyed) return;
    activeTab = 'overview';
    activeView = 'overview';
    selectedContextId = null;
    selectedSectionId = null;
    render();
  }

  function openWorkList() {
    if (destroyed) return;
    activeTab = 'overview';
    activeView = 'work-list';
    selectedContextId = null;
    selectedSectionId = 'tasks';
    render();
  }

  function openSectionList(id) {
    if (destroyed) return;
    if (tabbedDetail && id !== 'tasks') { activeTab = 'graph'; const category = recordCategory(id); graphType = RECORD_TYPES.some(([value]) => value === category) ? category : ''; render(); return; }
    if (tabbedDetail && id === 'tasks' && tabIds.has('work')) { setTab('work'); return; }
    if (id === 'tasks') return openWorkList();
    activeTab = 'overview';
    activeView = 'record-list';
    selectedSectionId = id;
    selectedContextId = null;
    render();
  }

  function openWorkDetail(id) {
    if (destroyed) return;
    if (tabbedDetail && typeof recordNavigation.onOpenTask === 'function') { recordNavigation.onOpenTask(id, project.id); return; }
    activeTab = 'overview';
    activeView = 'work-detail';
    selectedContextId = cleanId(id);
    render();
  }

  function openRecordDetail(id) {
    if (destroyed) return;
    if (tabbedDetail) { selectAndExplore(id); return; }
    activeTab = 'overview';
    activeView = 'record-detail';
    selectedContextId = cleanId(id);
    const sourceSection = currentContext?.sections?.find((section) => section.id !== contextTaskSection(currentContext)?.id && section.items?.some((item) => item.id === selectedContextId));
    selectedSectionId = sourceSection?.id ?? null;
    render();
  }

  function mergeEntityRead(read) {
    if (!isRecord(read?.entity)) return;
    const previousIds = tabbedDetail ? new Set(entities.keys()) : null;
    const canonicalRoot = canonicalRootId();
    if (!canonicalRoot || read.entity.id !== canonicalRoot || canonicalRoot === project.id) addEntity(entities, read.entity);
    else if (selectedId === canonicalRoot) selectedId = project.id;
    for (const edge of [...(read.incoming ?? []), ...(read.outgoing ?? [])]) {
      const counterpart = counterpartEntity(edge);
      if (!canonicalRoot || counterpart?.id !== canonicalRoot) addEntity(entities, counterpart);
      const id = cleanId(edge?.id);
      const { source, target } = edgeSourceTarget(edge, read.entity.id);
      if (!id || !source || !target || edges.some((candidate) => candidate.id === id)) continue;
      edges.push(displayEdge({ ...edge, id, source, target, relation: cleanId(edge.relation) ?? 'unknown', label: edgeLabel(edge) }));
    }
    if (previousIds) for (const id of entities.keys()) if (!previousIds.has(id)) graphFreshNodeIds.add(id);
  }

  function select(id, { fromGraph = false } = {}) {
    const target = displayRecordId(cleanId(id));
    const canReadOverviewProjection = (overviewProjectionRecords.has(target) && typeof readEntity === 'function') || (tabbedDetail && directoryEntries().some(record => record.id === target));
    if (!target || (!entities.has(target) && !canReadOverviewProjection) || destroyed) return;
    const hadAnonymous = selectedAnonymous !== null;
    selectedAnonymous = null;
    // A list click synchronizes Sigma by calling its `select`, which notifies
    // this workspace again. Keep the second notification from starting a
    // duplicate entity read (or resetting a completed detail read).
    if (selectedId === target) {
      if (hadAnonymous) { renderGraphList(); renderSelectedPanel(); }
      if (!fromGraph && graphHandle?.select && (!tabbedDetail || entities.has(target))) graphHandle.select(target);
      if (hadAnonymous && target !== project.id && typeof readEntity === 'function' && entityRead?.id !== target) void loadEntity(target);
      if (tabbedDetail && entityRead?.id === target && entityRead.state === 'failed' && typeof readEntity === 'function') void loadEntity(target);
      return;
    }
    selectedId = target;
    entityRead = null;
    renderGraphList();
    renderSelectedPanel();
    if (!fromGraph && graphHandle?.select && (!tabbedDetail || entities.has(target))) graphHandle.select(target);
    if (target !== project.id && typeof readEntity === 'function') void loadEntity(target);
  }

  function selectAnonymous(record) {
    if (destroyed || record.id) return;
    selectedAnonymous = { key: record.key, signature: record.signature };
    entityReadRequest += 1;
    entityRead = null;
    renderGraphList(); renderSelectedPanel();
  }

  function selectAndExplore(id) {
    const target = displayRecordId(cleanId(id));
    const canReadOverviewProjection = (overviewProjectionRecords.has(target) && typeof readEntity === 'function') || (tabbedDetail && directoryEntries().some(record => record.id === target));
    if (!target || (!entities.has(target) && !canReadOverviewProjection) || destroyed) return;
    if (tabbedDetail && activeTab === 'overview') resetDetailedGraphEntry();
    activeTab = 'graph';
    select(target);
    render();
  }

  function tabButton(label, tab) {
    const button = makeElement(doc, 'button', { className: `bb-pkw-tab${activeTab === tab ? ' is-active' : ''}`, text: label, attrs: { type: 'button', role: 'tab', 'aria-selected': activeTab === tab ? 'true' : 'false', 'aria-controls': `bb-pkw-panel-${tab}` } });
    button.addEventListener('click', () => setTab(tab));
    return button;
  }

  function renderGraphList() {
    const list = root.querySelector?.('.bb-pkw-graph-list') ?? graphList;
    if (!list) return;
    if (tabbedDetail) { renderRecordDirectory(list); return; }
    list.replaceChildren();
    const visible = filteredGraphEntities();
    if (visible.length === 0) {
      list.append(makeElement(doc, 'li', { className: 'bb-pkw-muted', text: '条件に一致する記録はありません。' }));
      return;
    }
    for (const entity of visible) {
      const row = makeElement(doc, 'li');
      const button = makeElement(doc, 'button', { className: `bb-pkw-graph-item${selectedId === entity.id ? ' is-selected' : ''}`, attrs: { type: 'button', 'aria-pressed': selectedId === entity.id ? 'true' : 'false' } });
      button.append(makeElement(doc, 'strong', { text: entity.name }), badge(doc, typeLabel(entity.type), 'muted'));
      button.addEventListener('click', () => select(entity.id));
      row.append(button);
      list.append(row);
    }
  }

  const graphList = makeElement(doc, 'ul', { className: 'bb-pkw-graph-list', attrs: { 'aria-label': 'グラフの記録一覧' } });

  function graphFocusSnapshot() {
    const focused = doc.activeElement;
    let node = focused;
    while (node && node !== root) node = node.parentNode;
    if (node !== root) return null;
    if (focused?.getAttribute?.('data-graph-node-id')) return { nodeId: focused.getAttribute('data-graph-node-id') };
    if (focused?.getAttribute?.('name') === 'project-record-search') return { search: true, start: focused.selectionStart, end: focused.selectionEnd };
    const row = focused?.closest?.('.bb-pkw-record-row');
    if (row) return { key: row.getAttribute('data-key') };
    const filter = recordTypeControls ? Array.from(recordTypeControls.children).indexOf(focused) : -1;
    if (filter >= 0) return { filter };
    if (focused?.getAttribute?.('role') === 'tab') return { tab: focused.getAttribute('aria-controls') };
    if (focused?.getAttribute?.('data-record-id')) return { key: selectedId };
    return null;
  }

  function restoreGraphFocus(snapshot) {
    if (!snapshot) return;
    const nodes = selector => Array.from(root.querySelectorAll?.(selector) ?? []);
    let target;
    if (snapshot.nodeId) target = nodes('[data-graph-node-id]').find(node => node.getAttribute('data-graph-node-id') === snapshot.nodeId);
    else if (snapshot.search) target = root.querySelector?.('[name="project-record-search"]');
    else if (snapshot.key) target = nodes('.bb-pkw-record-row').find(row => row.getAttribute('data-key') === snapshot.key);
    else if (snapshot.filter !== undefined) target = recordTypeControls?.children[snapshot.filter];
    else if (snapshot.tab) target = nodes('[role="tab"]').find(tab => tab.getAttribute('aria-controls') === snapshot.tab);
    target?.focus?.({ preventScroll: true });
    if (snapshot.nodeId) pendingGraphFocus = target ? null : snapshot;
    if (snapshot.search && typeof snapshot.start === 'number' && typeof target?.setSelectionRange === 'function') target.setSelectionRange(snapshot.start, snapshot.end);
  }

  function directoryEntries() { return projectKnowledgeRecordDirectory(payload, currentContext, entities); }

  function recordSourceCertainty() {
    const complete = source => source?.state === 'ok' && explicitSectionTotal(source) === (source.items?.length ?? 0);
    const overview = normalizeProjectOverview(payload.overview);
    const sections = (currentContext?.sections ?? []).filter(section => section !== contextTaskSection(currentContext) && recordCategory(section.id) !== 'task');
    const byCategory = category => sections.filter(section => recordCategory(section.id) === category || section.items?.some(item => recordCategory(item.type ?? item.kind) === category));
    const contextComplete = category => currentContext?.state === 'ok' && byCategory(category).length > 0 && byCategory(category).every(complete);
    const snapshot = denseParticipantSnapshot(payload);
    const people = new Set((payload.participants ?? []).map(edge => edge.counterpart?.id).filter(Boolean));
    const known = {
      person: !snapshot.uncertain && (snapshot.confirmedEmpty || Number.isInteger(project.participantCount) && project.participantCount === people.size),
      material: complete(overview?.directMaterials) && complete(overview?.relatedMaterials) && byCategory('material').every(complete),
      knowledge: contextComplete('knowledge'), decision: contextComplete('decision'),
    };
    known.all = Object.values(known).every(Boolean) && currentContext?.state === 'ok' && sections.every(complete);
    return known;
  }

  function recordTypeItems(entries) {
    const known = recordSourceCertainty();
    return RECORD_TYPES.map(([value, label]) => {
      const count = value ? entries.filter(record => record.category === value).length : entries.length;
      return { value, label, count: count > 0 || known[value || 'all'] ? count : undefined, color: value ? `var(${RECORD_COLOR_TOKENS[value]})` : undefined };
    });
  }

  function recordDirectorySignature(entries) { return JSON.stringify([entries.map(record => [record.key, record.category]), recordTypeItems(entries).map(item => [item.value, item.count])]); }

  function recordMatches(record) {
    const query = graphSearch.trim().toLocaleLowerCase();
    return (!graphType || record.category === graphType) && (!query || [record.name, record.type, record.summary, ...record.directorySources.map(source => source.item.summary)].filter(Boolean).some(value => String(value).toLocaleLowerCase().includes(query)));
  }

  function recordColor(record) { return `var(${RECORD_COLOR_TOKENS[record.category] ?? RECORD_COLOR_TOKENS.other})`; }

  function recordRelation(record) {
    const actual = edges.filter(edge => (edge.source === project.id && edge.target === record.id) || (edge.target === project.id && edge.source === record.id));
    const labels = actual.map(edge => edge.label ?? relationLabel(edge.relation));
    for (const source of record.directorySources) if (source.item.relation) labels.push(source.item.relation);
    return [...new Set(labels.filter(Boolean))].join(' / ') || null;
  }

  function renderRecordDirectory(list) {
    const focus = graphFocusSnapshot();
    const entries = directoryEntries();
    const visible = entries.filter(recordMatches);
    list.replaceChildren();
    const signature = recordDirectorySignature(entries);
    if (recordTypeControls && recordTypeSignature !== signature) {
      const next = makeRecordTypeControls(entries);
      const focusIndex = Array.from(recordTypeControls.children).indexOf(doc.activeElement);
      recordTypeControls.replaceChildren(...Array.from(next.children));
      recordTypeControls.update = next.update;
      recordTypeSignature = signature;
      if (focusIndex >= 0) recordTypeControls.children[focusIndex]?.focus?.();
    }
    if (recordCount) recordCount.textContent = `${entries.length + 1}${!recordSourceCertainty().all ? '件取得済み・総数未確認' : '件の記録'}・図に${entities.size}件`;
    if (recordStates) renderRecordStates(recordStates);
    if (graphExit && typeof recordNavigation.canOpenGraph === 'function') {
      graphExit.disabled = recordNavigation.canOpenGraph(project.id) !== true;
      graphExit.setAttribute('aria-disabled', String(graphExit.disabled));
      graphExit.setAttribute('title', graphExit.disabled ? '対象のデータを確認できませんでした（ID不明）。' : '');
    }
    const matchingGraphIds = new Set([project.id, ...visible.map(record => record.id).filter(Boolean)]);
    graphHandle?.setFilter?.(graphSearch || graphType ? [...matchingGraphIds] : null);
    if (!visible.length) {
      const text = entries.length === 0 && !recordSourceCertainty().all ? '関連する情報を確認できませんでした。' : graphSearch || graphType ? '条件に一致する記録はありません。' : 'この画面で確認できる関係はありません。';
      list.append(makeElement(doc, 'li', { className: 'bb-pkw-record-empty', text }));
      restoreGraphFocus(focus);
      return;
    }
    for (const record of visible) {
      const wrapper = makeElement(doc, 'li');
      const onGraph = entities.has(record.id);
      const read = entityRead?.id === record.id ? entityRead : null;
      const marker = makeElement(doc, 'span', { className: 'bb-pkw-record-add', text: !record.id || onGraph || typeof readEntity !== 'function' ? '' : read?.state === 'loading' ? '…' : '＋', attrs: { 'aria-hidden': 'true' } });
      const kindLabel = RECORD_TYPES.find(([id]) => id === record.category)?.[1] ?? typeLabel(record.type);
      const name = makeElement(doc, 'strong', { className: 'bb-pkw-record-title', text: record.name });
      const relation = recordRelation(record);
      const relationCell = makeElement(doc, 'span', { className: 'bb-pkw-record-relation', text: relation ?? '未確認', attrs: relation ? {} : { title: '関連する情報を確認できませんでした。', 'aria-label': 'このプロジェクトとの関係は未確認' } });
      const row = workspaceCardRow(doc, { cells: [name, workspaceDotPill(doc, { label: kindLabel, color: recordColor(record) }), relationCell, marker],
        selected: record.id ? !selectedAnonymous && selectedId === record.id : selectedAnonymous?.key === record.key && selectedAnonymous.signature === record.signature, stripe: onGraph ? recordColor(record) : 'var(--bb-color-border)', key: record.key,
        label: !record.id || onGraph || typeof readEntity !== 'function' ? `${record.name}を選択` : `${record.name}の詳細を取得して図に加える`, onSelect: () => record.id ? select(record.id) : selectAnonymous(record) });
      row.className += ' bb-pkw-record-row';
      wrapper.append(row); list.append(wrapper);
    }
    restoreGraphFocus(focus);
  }

  function makeRecordTypeControls(entries) {
    const controls = workspacePills(doc, { appearance: 'record-types', label: '種類で絞り込む', value: graphType,
      items: recordTypeItems(entries),
      onChange: value => { graphType = value; recordTypeControls?.update?.(value); resetRecordFilterSelection(); } });
    controls.setAttribute('aria-description', '件数は、この画面に取得できた記録の数です。');
    controls.setAttribute('title', '件数は、この画面に取得できた記録の数です。');
    return controls;
  }

  function resetRecordFilterSelection() {
    selectedId = project.id; selectedAnonymous = null; entityRead = null; entityReadRequest += 1; pendingGraphFocus = null;
    graphHandle?.select?.(project.id);
    renderGraphList(); renderSelectedPanel();
  }

  function renderRecordStates(target) {
    target.replaceChildren();
    if (currentContext?.state && currentContext.state !== 'ok') target.append(workspaceNotice(doc, { label: currentContext.state === 'failed' ? '読み取り失敗' : currentContext.state === 'loading' ? '読み込み中' : '未確認', text: currentContext.message ?? '項目の取得状態を確認できません。', tone: currentContext.state === 'failed' ? 'danger' : 'info' }));
    const overview = normalizeProjectOverview(payload.overview);
    const states = [
      ...[['directMaterials', '直接紐づく資料'], ['relatedMaterials', '関連資料']].filter(([key]) => payload.overview?.[key]).map(([key, title]) => ({ id: key, title, ...overview[key] })),
      ...(currentContext?.sections ?? []).filter(section => section !== contextTaskSection(currentContext) && recordCategory(section.id) !== 'task'),
    ];
    for (const source of states) {
      const row = makeElement(doc, 'div', { className: 'bb-pkw-record-source' });
      const known = source.state === 'ok';
      const count = source.items?.length ?? 0;
      const total = explicitSectionTotal(source);
      const label = known ? `${count}件取得済み${total === null ? '・総数未確認' : ` / ${total}件${total > count ? '・続き未取得' : ''}`}` : `${source.state === 'loading' ? '読み込み中' : source.state === 'failed' ? '読み取り失敗' : source.state === 'partial' ? '一部取得' : source.state === 'unavailable' ? '未接続' : '未確認'}${count ? `・${count}件取得済み` : ''}${total === null ? '' : ` / ${total}件`}`;
      row.append(makeElement(doc, 'strong', { text: source.title }), makeElement(doc, 'span', { text: label }));
      const note = firstText(source.note, source.message);
      if (note) row.append(makeElement(doc, 'span', { text: note }));
      if (source.source) row.append(makeElement(doc, 'span', { text: `出典: ${source.source}` }));
      if (source.asOf) row.append(makeElement(doc, 'span', { text: `取得日時: ${formatDateTime(source.asOf)}` }));
      target.append(row);
    }
  }

  function filteredGraphEntities() {
    const query = graphSearch.trim().toLocaleLowerCase();
    return [...entities.values()].filter((entity) => {
      if (graphType && entity.type !== graphType) return false;
      if (!query) return true;
      return [entity.name, entity.type, entity.summary].filter(Boolean).some((value) => String(value).toLocaleLowerCase().includes(query));
    });
  }

  function renderSelectedPanel() {
    const panel = root.querySelector?.('.bb-pkw-selection') ?? selectedPanel;
    if (!panel) return;
    panel.replaceChildren();
    const anonymous = selectedAnonymous ? directoryEntries().find(record => !record.id && record.key === selectedAnonymous.key && record.signature === selectedAnonymous.signature) : null;
    if (selectedAnonymous && !anonymous) selectedAnonymous = null;
    const entity = anonymous ?? entities.get(selectedId) ?? overviewProjectionRecords.get(selectedId) ?? (tabbedDetail ? directoryEntries().find(record => record.id === selectedId) : null);
    if (!entity) return;
    const read = entityRead?.id === selectedId ? entityRead : null;
    const fetched = anonymous ? null : selectedId === project.id ? { entity: project, incoming: [], outgoing: [] } : read?.entity ? read : null;
    const selectedEntity = fetched?.entity ?? entity;
    panel.append(makeElement(doc, 'h3', { text: '選択した記録' }), makeElement(doc, 'div', { className: 'bb-pkw-selected-head' }));
    const head = panel.children[1];
    head.append(makeElement(doc, 'strong', { text: selectedEntity.name }), badge(doc, typeLabel(selectedEntity.type), 'accent'));
    panel.append(workspaceDefinition(doc, [
      ['要約', textOrNull(selectedEntity.summary)],
      ['状態', textOrNull(selectedEntity.status)],
      ['目的', textOrNull(selectedEntity.goal)],
      ['有効期間', validityText(selectedEntity.validFrom, selectedEntity.validTo)],
    ]));
    const projectEdges = tabbedDetail ? edges.filter(edge => edge.source === project.id || edge.target === project.id) : overviewEdges;
    panel.append(makeElement(doc, 'h4', { text: 'このプロジェクトとの関係' }), relationEvidence(doc, projectEdges, anonymous ? null : selectedId, tabbedDetail ? entities : overviewEntities, payload.asOf, selectAndExplore, tabbedDetail ? '関係の詳細' : undefined, tabbedDetail && selectedId === project.id, tabbedDetail ? '関連する情報を確認できませんでした。' : undefined, tabbedDetail));
    if (anonymous) panel.append(workspaceNotice(doc, { label: '未確認', text: '対象のデータを確認できませんでした（ID不明）。', tone: 'info' }));
    else if (selectedId !== project.id && !fetched) {
      const failed = read?.state === 'failed';
      panel.append(workspaceNotice(doc, {
        label: failed ? '読み取り失敗' : read?.state === 'loading' ? '読み込み中' : '未接続',
        text: failed ? read.message : read?.state === 'loading' ? 'この記録の詳細を読み込んでいます。' : 'このホストでは記録の詳細取得先が接続されていません。',
        tone: failed ? 'danger' : 'info',
        role: failed ? 'alert' : 'status',
      }));
      if (failed && typeof readEntity === 'function') panel.append(denseButton(doc, '再試行', 'bb-pkw-record-retry', () => loadEntity(selectedId)));
    }
    if (fetched?.entity) {
      const incoming = renderEntityRelations(doc, fetched.incoming, 'incoming', fetched.entity, payload.asOf, selectAndExplore);
      const outgoing = renderEntityRelations(doc, fetched.outgoing, 'outgoing', fetched.entity, payload.asOf, selectAndExplore);
      if (incoming) panel.append(makeElement(doc, 'h4', { text: '入ってくる関係' }), incoming);
      if (outgoing) panel.append(makeElement(doc, 'h4', { text: '出ていく関係' }), outgoing);
      if (!tabbedDetail) {
        const metadataValues = isRecord(fetched.entity.metadata) ? Object.entries(fetched.entity.metadata).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value)).map(([key, value]) => [key, String(value)]) : [];
        if (metadataValues.length > 0) panel.append(makeElement(doc, 'h4', { text: 'メタデータ' }), workspaceDefinition(doc, metadataValues));
        panel.append(recordDetails(doc, [['記録ID', fetched.entity.id], ['digest', fetched.entity.digest], ['読み取った時点', fetched.asOf ?? payload.asOf]]));
      }
    }
    if (tabbedDetail) panel.append(renderSelectedRecordDetails(selectedEntity, fetched));
  }

  function renderSelectedRecordDetails(entity, fetched) {
    const directory = directoryEntries().find(record => selectedAnonymous ? !record.id && record.key === selectedAnonymous.key && record.signature === selectedAnonymous.signature : record.id === selectedId);
    const sourceItems = directory?.directorySources ?? [];
    const projected = sourceItems.map(source => source.item);
    const record = { ...(directory ?? {}), ...entity };
    const details = recordDetails(doc, [['記録ID', entity.id], ['digest', entity.digest], ['取得日時', fetched?.asOf ?? payload.asOf]]);
    details.open = true;
    const content = makeElement(doc, 'div', { className: 'bb-pkw-selected-record-body' });
    const body = firstText(...projected.flatMap(item => [item.body, item.description]), entity.body, entity.description, entity.summary, directory?.summary);
    content.append(makeElement(doc, 'h4', { text: '記録の要点' }), makeElement(doc, 'p', { className: body ? 'bb-pkw-detail-body' : 'bb-pkw-muted', text: body ?? '本文・要約は未確認です。' }));
    content.append(makeElement(doc, 'h4', { text: '出典と状態' }), detailDefinition(doc, record));
    const bodies = { retrieved: '本文取得済み', unretrieved: '本文未取得', unavailable: '本文未接続', failed: '本文読取失敗', unknown: '本文状態未確認' };
    for (const source of sourceItems) {
      const item = source.item;
      const rows = [
        ['出典', sourceLabel(item.source) ?? textOrNull(item.sourcePath)],
        ['本文', item.bodyState ? bodies[item.bodyState] ?? item.bodyState : null],
        ['内容時点', item.contentAsOf ? formatDateTime(item.contentAsOf) : null],
        ['記録更新', item.updatedAt ? formatDateTime(item.updatedAt) : null],
      ].filter(([, value]) => value);
      if (rows.length) {
        const sourceBlock = makeElement(doc, 'section', { className: 'bb-pkw-selected-source' });
        if (source.sectionTitle) sourceBlock.append(makeElement(doc, 'h5', { text: source.sectionTitle }));
        sourceBlock.append(workspaceDefinition(doc, rows)); content.append(sourceBlock);
      }
      if (isRecord(item.provenance)) content.append(renderProvenance(doc, item.provenance));
    }
    const tasks = contextTaskItems(currentContext);
    const taskIds = new Set(projected.flatMap(item => [item.relatedTaskId, ...(item.relatedTaskIds ?? [])]).filter(Boolean));
    if (!selectedAnonymous) for (const task of tasks) if (task.sourceRecordId === selectedId || task.relatedRecordId === selectedId || task.relatedTaskId === selectedId || (task.recordIds ?? []).includes(selectedId)) taskIds.add(task.id);
    const related = makeElement(doc, 'section', { className: 'bb-pkw-selected-tasks', attrs: { 'aria-label': '関連する仕事' } });
    related.append(makeElement(doc, 'h4', { text: '関連する仕事' }));
    if (!taskIds.size) related.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: '関連する仕事のIDは未接続です。' }));
    for (const id of taskIds) {
      const task = tasks.find(item => item.id === id);
      if (task && typeof recordNavigation.onOpenTask === 'function') related.append(denseButton(doc, task.title, 'bb-pkw-dense-link', () => recordNavigation.onOpenTask(task.id, project.id), { 'data-task-id': task.id }));
      else related.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: `仕事ID ${id} は未確認です。` }));
    }
    content.append(related);
    if (!selectedAnonymous && selectedId === project.id) {
      const about = normalizeProjectOverview(payload.overview)?.about;
      if (about?.definition && about.definition !== project.goal) content.append(makeElement(doc, 'h4', { text: 'サービス定義' }), makeElement(doc, 'p', { text: about.definition }));
    }
    const metadata = isRecord(entity.metadata) ? Object.entries(entity.metadata).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value)).map(([key, value]) => [key, String(value)]) : [];
    if (metadata.length) content.append(makeElement(doc, 'h4', { text: 'メタデータ' }), workspaceDefinition(doc, metadata));
    const unknowns = [...new Set([...projected.flatMap(item => item.unknowns ?? []), ...(!selectedAnonymous && selectedId === project.id ? projectKnowledgeUnknowns(payload) : [])])];
    if (unknowns.length) content.append(makeElement(doc, 'h4', { text: '未確認' }), makeElement(doc, 'p', { className: 'bb-pkw-muted', text: unknowns.join(' · ') }));
    details.append(content);
    return details;
  }

  async function loadEntity(id) {
    const request = ++entityReadRequest;
    entityRead = { id, state: 'loading' };
    renderSelectedPanel();
    try {
      const result = await readEntity(id);
      if (destroyed || request !== entityReadRequest || selectedId !== id) return;
      const normalized = resultEntity(result);
      const validEntity = normalized && (!tabbedDetail || (normalized.entity.id === id && textOrNull(normalized.entity.name) && textOrNull(normalized.entity.type) && (!result.state || result.state === 'ok')));
      entityRead = validEntity ? { id, ...normalized } : { id, state: 'failed', message: normalized ? '表示しようとしたデータが、選択中のものと一致しません。' : resultFailure(result) };
    } catch (error) {
      if (destroyed || request !== entityReadRequest || selectedId !== id) return;
      entityRead = { id, state: 'failed', message: firstText(error?.message) ?? 'この記録の詳細を読み取れませんでした。' };
    }
    if (entityRead?.entity) mergeEntityRead(entityRead);
    if (!tabbedDetail || activeTab === 'graph') render();
  }

  function renderGraphPanel() {
    if (tabbedDetail) return renderTabbedGraphPanel();
    const panel = makeElement(doc, 'section', { className: 'bb-pkw-panel bb-pkw-graph-panel', attrs: { role: 'tabpanel', id: 'bb-pkw-panel-graph', 'aria-label': '情報を探す' } });
    const intro = makeElement(doc, 'div', { className: 'bb-pkw-graph-intro' });
    intro.append(makeElement(doc, 'div', { className: 'bb-pkw-section-title' }), makeElement(doc, 'p', { className: 'bb-pkw-muted', text: '線はGraphに記録された関係です。補足セクションの所属だけから線を作ることはありません。' }));
    intro.children[0].append(makeElement(doc, 'h3', { text: '関係をたどる' }), badge(doc, `${entities.size}件の記録 · ${edges.length}件の関係`, 'muted'));
    panel.append(intro);
    const filters = makeElement(doc, 'div', { className: 'bb-pkw-graph-filters', attrs: { 'aria-label': '記録一覧の絞り込み' } });
    filters.append(makeElement(doc, 'span', { className: 'bb-pkw-graph-filter-label', text: '記録一覧を絞り込む' }));
    const search = makeElement(doc, 'input', {
      className: 'bb-pkw-graph-search',
      attrs: { type: 'search', placeholder: '記録を検索', 'aria-label': '記録を検索' },
    });
    search.value = graphSearch;
    search.addEventListener('input', () => {
      graphSearch = search.value ?? '';
      renderGraphList();
    });
    const type = makeElement(doc, 'select', { className: 'bb-pkw-graph-type', attrs: { 'aria-label': '種類で絞り込む' } });
    type.append(makeElement(doc, 'option', { text: 'すべての種類', attrs: { value: '' } }));
    for (const value of new Set([...entities.values()].map((entity) => entity.type))) {
      type.append(makeElement(doc, 'option', { text: typeLabel(value), attrs: { value } }));
    }
    type.value = graphType;
    type.addEventListener('change', () => {
      graphType = type.value ?? '';
      renderGraphList();
    });
    filters.append(search, type);
    panel.append(filters);
    const graph = makeElement(doc, 'div', { className: 'bb-pkw-graph' });
    const canvas = makeElement(doc, 'div', { className: 'bb-pkw-graph-canvas', attrs: { 'aria-label': 'プロジェクトの関係グラフ' } });
    graph.append(canvas);
    if (graphFailure) graph.append(workspaceNotice(doc, { label: 'グラフを表示できません', text: '一覧から関係を確認できます。', tone: 'warning' }));
    graph.append(graphList);
    const selected = makeElement(doc, 'section', { className: 'bb-pkw-selection', attrs: { 'aria-label': '選択した記録' } });
    selectedPanel = selected;
    graph.append(selected);
    panel.append(graph);
    renderGraphList();
    renderSelectedPanel();
    if (activeTab === 'graph' && typeof mountGraph === 'function' && !graphFailure) {
      const nodes = [...entities.values()].map((entity) => ({ id: entity.id, label: entity.name, type: entity.type }));
      const initialSelectedId = selectedId;
      const token = ++graphMountToken;
      const mount = () => {
        graphTimer = null;
        if (destroyed || token !== graphMountToken || graphHandle) return;
        Promise.resolve()
          .then(() => mountGraph(canvas, { nodes, edges, selectedId: initialSelectedId, onSelect: (id) => select(id, { fromGraph: true }) }))
          .then((handle) => {
            if (destroyed || token !== graphMountToken || activeTab !== 'graph') {
              handle?.destroy?.();
              return;
            }
            graphHandle = handle ?? null;
            if (selectedId !== initialSelectedId) graphHandle?.select?.(selectedId);
          })
          .catch(() => {
            if (destroyed || token !== graphMountToken || activeTab !== 'graph') return;
            graphFailure = true;
            graph.append(workspaceNotice(doc, { label: 'グラフを表示できません', text: '一覧から関係を確認できます。', tone: 'warning' }));
          });
      };
      graphTimer = typeof setTimeout === 'function' ? setTimeout(mount, 0) : null;
      if (graphTimer === null && typeof queueMicrotask === 'function') queueMicrotask(mount);
    } else if (typeof mountGraph !== 'function') {
      graph.append(makeElement(doc, 'p', { className: 'bb-pkw-muted', text: 'グラフ表示はこのホストで未接続です。一覧から関係を確認できます。' }));
    }
    return panel;
  }

  function graphMountOptions(canvas) {
    const computed = typeof globalThis.getComputedStyle === 'function' ? globalThis.getComputedStyle(canvas) : null;
    const color = token => computed?.getPropertyValue(token)?.trim() || undefined;
    const typeColors = Object.create(null);
    for (const entity of entities.values()) typeColors[entity.type] = color(RECORD_COLOR_TOKENS[recordCategory(entity.type)] ?? RECORD_COLOR_TOKENS.other);
    return { rootId: project.id, layout: 'project-detail', visualTheme: { typeColors, fontFamily: computed?.fontFamily, paper: color('--bb-color-paper'), ink: color('--bb-color-ink'), slate: color('--bb-color-slate'), focus: color('--bb-color-mint'), preserveSelectedTypeColor: true, preserveRootLabel: true, selected: color('--bb-color-action'), edge: color('--bb-color-border'), unrelated: color('--bb-color-border'), unrelatedEdge: color('--bb-color-line-soft') } };
  }

  function renderTabbedGraphPanel() {
    const panel = makeElement(doc, 'section', { className: 'bb-pkw-panel bb-pkw-graph-panel bb-pkw-find', attrs: { role: 'tabpanel', id: 'bb-pkw-panel-graph', 'aria-label': '情報を探す' } });
    const filters = makeElement(doc, 'div', { className: 'bb-pkw-find-filters' });
    const search = makeElement(doc, 'input', { attrs: { type: 'search', name: 'project-record-search', placeholder: '記録を検索', 'aria-label': '記録を検索', autocomplete: 'off' } });
    search.value = graphSearch;
    search.addEventListener('input', () => { graphSearch = search.value ?? ''; resetRecordFilterSelection(); });
    recordTypeControls = makeRecordTypeControls(directoryEntries());
    recordTypeSignature = recordDirectorySignature(directoryEntries());
    recordCount = makeElement(doc, 'span', { className: 'bb-pkw-find-count' });
    filters.append(workspaceSearchControl(doc, { input: search, appearance: 'compact', width: 240 }), recordTypeControls, recordCount);
    panel.append(filters);
    const layout = makeElement(doc, 'div', { className: 'bb-pkw-find-layout' });
    const main = makeElement(doc, 'div', { className: 'bb-pkw-find-main' });
    const canvas = makeElement(doc, 'div', { className: 'bb-pkw-graph-canvas bb-pkw-find-canvas', attrs: { 'aria-label': 'プロジェクトの関係グラフ' } });
    canvas.append(denseButton(doc, project.name, 'bb-ws-button bb-ws-focus-only bb-pkw-record-root-access', () => select(project.id), { 'aria-label': `${project.name}を選択`, 'data-graph-root-fallback': '' }));
    main.append(canvas);
    const fallback = makeElement(doc, 'div', { className: 'bb-pkw-find-fallback' });
    fallback.hidden = typeof mountGraph === 'function' && !graphFailure;
    fallback.append(workspaceNotice(doc, { label: graphFailure ? 'グラフを表示できません' : '未接続', text: '一覧から関係を確認できます。', tone: 'warning' }),
      denseButton(doc, project.name, 'bb-pkw-record-root', () => select(project.id), { 'aria-label': `${project.name}を選択` }));
    main.append(fallback);
    const headings = makeElement(doc, 'div', { className: 'bb-pkw-record-head', attrs: { 'aria-hidden': 'true' } });
    for (const text of ['記録', '種類', '関係', '']) headings.append(makeElement(doc, 'span', { text }));
    main.append(headings, graphList);
    recordStates = makeElement(doc, 'div', { className: 'bb-pkw-record-sources', attrs: { 'aria-label': '記録一覧の取得状態' } });
    main.append(recordStates);
    const exits = makeElement(doc, 'div', { className: 'bb-pkw-record-exits' });
    for (const [kind, label, callback] of [['knowledge', '知識で見る', recordNavigation.onOpenKnowledge], ['graph', '会社の正本で見る', recordNavigation.onOpenGraph]]) if (typeof callback === 'function') {
      const isGraph = kind === 'graph';
      const button = denseButton(doc, label, 'bb-project-overview-link', () => {
        if (isGraph && typeof recordNavigation.canOpenGraph === 'function' && recordNavigation.canOpenGraph(project.id) !== true) return;
        callback(project.id);
      });
      if (isGraph) graphExit = button;
      exits.append(button);
    }
    main.append(exits);
    const selected = makeElement(doc, 'section', { className: 'bb-pkw-selection bb-pkw-find-selection', attrs: { 'aria-label': '選択した記録', 'aria-live': 'polite' } });
    selectedPanel = selected;
    layout.append(main, selected); panel.append(layout);
    renderGraphList(); renderSelectedPanel();
    if (activeTab === 'graph' && typeof mountGraph === 'function' && !graphFailure) {
      const token = ++graphMountToken;
      const mount = () => {
        graphTimer = null;
        if (destroyed || token !== graphMountToken || graphHandle) return;
        const options = graphMountOptions(canvas);
        const nodes = [...entities.values()].map(entity => ({ id: entity.id, label: entity.name, type: entity.type, color: options.visualTheme.typeColors[entity.type] }));
        const freshNodeIds = [...graphFreshNodeIds];
        Promise.resolve().then(() => mountGraph(canvas, { ...options, nodes, edges, selectedId, cameraState: graphCameraState, revealState: graphRevealState, freshNodeIds, revealDelay: graphEntryReveal ? 80 : 0, revealStagger: graphEntryReveal ? 28 : 0, onSelect: id => select(id ?? project.id, { fromGraph: true }) })).then(handle => {
          if (destroyed || token !== graphMountToken || activeTab !== 'graph') { handle?.destroy?.(); return; }
          graphHandle = handle ?? null;
          for (const id of freshNodeIds) graphFreshNodeIds.delete(id);
          graphEntryReveal = false;
          graphRevealState = null;
          if (entities.has(selectedId)) graphHandle?.select?.(selectedId);
          renderGraphList();
          if (pendingGraphFocus) {
            if (!root.contains?.(doc.activeElement)) restoreGraphFocus(pendingGraphFocus);
            else pendingGraphFocus = null;
          }
        }).catch(() => { if (!destroyed && token === graphMountToken && activeTab === 'graph') { graphFailure = true; fallback.hidden = false; } });
      };
      graphTimer = typeof setTimeout === 'function' ? setTimeout(mount, 0) : null;
      if (graphTimer === null && typeof queueMicrotask === 'function') queueMicrotask(mount);
    }
    return panel;
  }

  function teardownGraph() {
    graphMountToken += 1;
    if (graphTimer !== null && typeof clearTimeout === 'function') clearTimeout(graphTimer);
    graphTimer = null;
    if (tabbedDetail && !graphResetPending && graphHandle?.getCameraState) graphCameraState = graphHandle.getCameraState();
    if (tabbedDetail && !graphResetPending && graphHandle?.getRevealState) graphRevealState = graphHandle.getRevealState();
    graphResetPending = false;
    if (graphHandle?.destroy) graphHandle.destroy();
    graphHandle = null;
  }

  function replaceContextBlock(nextContext) {
    currentContext = nextContext;
    if (destroyed) return;
    if (activeTab === 'graph') { if (tabbedDetail) { renderGraphList(); renderSelectedPanel(); } return; }
    const focused = doc.activeElement;
    const controlName = root.contains?.(focused) && focused?.closest?.('.bb-pkw-work-controls') ? focused.getAttribute?.('name') : null;
    const restoreFocus = ['work-search', 'work-status', 'work-owner', 'work-due', 'record-search', 'record-status'].includes(controlName);
    const selectionStart = restoreFocus && focused?.tagName === 'INPUT' ? focused.selectionStart : null;
    const selectionEnd = restoreFocus && focused?.tagName === 'INPUT' ? focused.selectionEnd : null;
    render();
    if (restoreFocus) {
      const replacement = root.querySelector?.(`[name="${controlName}"]`);
      replacement?.focus?.();
      if (selectionStart !== null && selectionEnd !== null && typeof replacement?.setSelectionRange === 'function') replacement.setSelectionRange(selectionStart, selectionEnd);
    }
  }

  function refreshTabTools(slotContext = { document: doc, project, detail: payload, context: currentContext, activeTab, actions: { setTab, selectEntity: selectAndExplore } }) {
    tools.replaceChildren();
    if (typeof renderTabTools === 'function') {
      try {
        const content = renderTabTools(slotContext);
        for (const node of Array.isArray(content) ? content : [content]) if (node && typeof node === 'object' && typeof node.tagName === 'string') tools.append(node);
      } catch { tools.append(workspaceNotice(doc, { label: '表示できません', text: 'プロジェクトの操作を表示できませんでした。', tone: 'danger' })); }
    }
    tools.hidden = tools.children.length === 0;
  }

  function refreshHost({ context: nextContext = currentContext, onTabChange: nextOnTabChange } = {}) {
    if (destroyed) return;
    currentContext = nextContext;
    if (typeof nextOnTabChange === 'function') onTabChange = nextOnTabChange;
    // Repainting host controls must not reset Sigma's viewport, its selected
    // record, or an entity read already in flight.
    if (activeTab === 'graph') {
      refreshTabTools();
      if (tabbedDetail) { renderGraphList(); renderSelectedPanel(); }
      if (typeof onTabChange === 'function') onTabChange(activeTab);
    } else render();
  }

  function releaseHostTab() {
    const current = hostTabHandle;
    hostTabHandle = null;
    current?.destroy?.();
  }

  function render() {
    if (destroyed) return;
    const graphFocus = tabbedDetail ? graphFocusSnapshot() : null;
    releaseHostTab();
    if (typeof onTabChange === 'function') onTabChange(activeTab);
    teardownGraph();
    tabs.replaceChildren(tabButton('概要', 'overview'), ...extraTabs.map(tab => tabButton(tab.label, tab.id)), tabButton('情報を探す', 'graph'));
    tabStrip.update();
    panels.replaceChildren();
    const actions = { setTab, selectEntity: selectAndExplore, openOverview, openWorkList, openWorkDetail, openRecordDetail, openSectionList, openGraphEntity: selectAndExplore,
      retryParticipants: typeof onRetryProject === 'function' ? () => onRetryProject(workspaceProjectId) : null,
      recordSectionId: selectedSectionId,
      recordSectionTitle: CONTEXT_CATEGORIES.find(([id]) => id === selectedSectionId)?.[1] ?? contextSectionById(currentContext, [selectedSectionId])?.title,
    };
    const slotContext = { document: doc, project, detail: payload, context: currentContext, activeTab, actions };
    refreshTabTools(slotContext);
    let overview;
    if (activeView === 'work-list') overview = renderWorkList(doc, currentContext, actions, listViewState('tasks'));
    else if (activeView === 'record-list') overview = renderRecordList(doc, currentContext, selectedSectionId, actions, listViewState(selectedSectionId));
    else if (activeView === 'work-detail') overview = renderWorkDetail(doc, findContextItem(selectedContextId, 'task'), currentContext, actions);
    else if (activeView === 'record-detail') overview = renderRecordDetail(doc, findContextItem(selectedContextId, 'record') ?? entities.get(selectedContextId), currentContext, actions);
    else if (tabbedDetail) {
      overview = makeElement(doc, 'div', { className: 'bb-pkw-panel bb-pkw-overview', attrs: { role: 'tabpanel', 'aria-label': '概要' } });
      const snapshot = denseParticipantSnapshot(payload);
      const edges = [...new Map((payload.participants ?? []).filter(edge => edge?.counterpart?.id && (edge.counterpart.name || edge.counterpart.title)).map(edge => [edge.counterpart.id, edge])).values()];
      const participants = edges.length ? edges : denseParticipantStatus(payload) === 'available' ? denseProjectPeople(payload).map(person => ({ counterpart: person, role: person.accountable ? '責任者' : null })) : [];
      let participantNotice = null;
      if (snapshot.uncertain || denseParticipantCountMismatch(payload, edges, snapshot)) {
        participantNotice = workspaceNotice(doc, { label: snapshot.state === 'failed' ? '読み取り失敗' : '未確認', text: snapshot.uncertain ? snapshot.reason : '既知の件数と取得した関係者が一致しません。現在の関係者の詳細を読み取れていません。', tone: snapshot.state === 'failed' ? 'danger' : 'info' });
        if (actions.retryParticipants) participantNotice.append(denseButton(doc, '再試行', 'bb-project-overview-link', actions.retryParticipants));
      } else if (!participants.length) participantNotice = makeElement(doc, 'p', { className: 'bb-pkw-muted', text: snapshot.confirmedEmpty ? '確認できた関係者はありません。' : '関係者の詳細を未確認です。登録なしとは判断できません。' });
      const participantCount = !participantNotice && !snapshot.uncertain && Number.isInteger(project.participantCount) && project.participantCount === participants.length ? project.participantCount : null;
      try { overview.append(renderProjectDetailOverview(doc, payload, { actions, config: overviewConfig, context: currentContext, participants, participantNotice, participantCount })); }
      catch { overview.append(workspaceNotice(doc, { label: '表示できません', text: 'プロジェクトの概要を表示できませんでした。', tone: 'danger' })); }
      // Opt-in records and evidence now live in the explorer; the personal
      // default below retains its existing material tables and routes.
    }
    else overview = renderOverview(doc, payload, currentContext, overviewEntities, actions);
    overview.id = 'bb-pkw-panel-overview';
    overview.hidden = activeTab !== 'overview';
    panels.append(overview);
    for (const tab of extraTabs) {
      const panel = makeElement(doc, 'section', { className: 'bb-pkw-panel bb-pkw-host-panel', attrs: { role: 'tabpanel', id: `bb-pkw-panel-${tab.id}`, 'aria-label': tab.label } });
      panel.hidden = activeTab !== tab.id;
      if (!panel.hidden) {
        try {
          const content = tab.render(slotContext);
          if (content?.root && typeof content.root.tagName === 'string') {
            hostTabHandle = content;
            panel.append(content.root);
          } else if (content && typeof content.tagName === 'string') panel.append(content);
        }
        catch { panel.append(workspaceNotice(doc, { label: '表示できません', text: 'このタブの内容を表示できませんでした。', tone: 'danger' })); }
      }
      panels.append(panel);
    }
    const graph = renderGraphPanel();
    graph.hidden = activeTab !== 'graph';
    panels.append(graph);
    if (tabbedDetail) restoreGraphFocus(graphFocus);
  }

  function destroy() {
    destroyed = true;
    releaseHostTab();
    entityReadRequest += 1;
    teardownGraph();
    tabStrip.destroy();
    if (typeof onTabChange === 'function') onTabChange('overview');
  }

  render();
  if (!selectedAnonymous && selectedId !== project.id && typeof readEntity === 'function') void loadEntity(selectedId);
  return Object.freeze({ element: root, destroy, select, setTab, setContext: replaceContextBlock, refreshHost,
    getViewState: () => ({ projectId: workspaceProjectId, activeTab, selectedId, selectedAnonymous: selectedAnonymous ? { ...selectedAnonymous } : null, graphSearch, graphType, graphCameraState: graphHandle?.getCameraState?.() ?? graphCameraState, graphRevealState: graphHandle?.getRevealState?.() ?? graphRevealState, focusNodeId: graphFocusSnapshot()?.nodeId ?? pendingGraphFocus?.nodeId ?? null }),
  });
}

export default createProjectKnowledgeWorkspace;
