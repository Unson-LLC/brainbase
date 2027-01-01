/*
 * Shared read-only judgment trace surface.
 *
 * The host supplies the historical judgment-view response and, optionally, a
 * same-origin request function.  This module owns presentation only: it does
 * not select a tenant, copy member/RACI data, or turn unresolved data into an
 * empty state.
 *
 * `createJudgmentViewUI` reads through `ui/surface-cache.js` (stale-while-revalidate
 * under `${orgId || 'personal'}:${personId}:${sessionEpoch}`): the common
 * `workspaceSkeleton` until the first complete read, the last complete read at once
 * on a revisit (`attach()` after `detach()`), and 最新ではありません when a re-read
 * fails.  The surface only reads.  It has no adoption, confirmation or any other
 * write; a host that adds one beside it sends it with `mode: 'confirmed_only'`
 * (`ui/optimistic-action.js`, INV-5) and reads this view again afterwards.
 */

import { workspaceButton, workspaceNotice } from './workspace-kit.js';
import { workspaceSkeleton } from './workspace-kit.js?capability=workspace-skeleton-v1';
import { createSurfaceCache } from './surface-cache.js';

export const JUDGMENT_VIEW_UI_CONTRACT_VERSION = 'judgment-view-ui.v1';
/** The scope a local single-owner host reads under when it names none. */
export const JUDGMENT_VIEW_LOCAL_SCOPE = Object.freeze({ orgId: null, personId: 'owner', sessionEpoch: 'local' });
/** What this surface may send: reads only (INV-5 has nothing to hold here). */
export const JUDGMENT_VIEW_WRITE_MODE = 'none';
const STALE_TEXT = '最新の内容を読み込めませんでした。表示しているのは前回読み込んだ内容で、最新ではありません。';
const INVALIDATED_REASONS = Object.freeze({
  'session-invalidated': 'ログインの状態が変わったため、表示していた内容を消しました。もう一度読み込んでください。',
  'scope-invalidated': '別の画面で表示の範囲が変わったため、表示していた内容を消しました。もう一度読み込んでください。',
});

const STATUSES = Object.freeze(['resolved', 'unknown', 'permission_denied', 'unavailable', 'undecidable', 'invalid']);
const STATUS_LABELS = Object.freeze({
  resolved: '確認済み',
  unknown: '未確認',
  permission_denied: '権限不足',
  unavailable: '取得できません',
  undecidable: '判定不能',
  invalid: '記録不正',
});
const CHILD_STATUS_LABELS = Object.freeze({ completed: '完了', failed: '失敗', held: '保留' });
const ACHIEVEMENT_LABELS = Object.freeze({ achieved: '達成', not_achieved: '未達成', indeterminate: '判定不能' });
const VALIDITY_LABELS = Object.freeze({ valid: '妥当', invalid: '不妥当', indeterminate: '判定不能' });
const STATUS_PRECEDENCE = Object.freeze(['invalid', 'permission_denied', 'unavailable', 'unknown', 'undecidable', 'resolved']);

function getDocument(explicit) {
  const value = explicit ?? (typeof document === 'undefined' ? null : document);
  if (!value || typeof value.createElement !== 'function') throw new Error('document_unavailable');
  return value;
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

function append(parent, ...children) {
  parent.append(...children.filter((child) => child !== null && child !== undefined));
  return parent;
}

function clear(parent) {
  parent.replaceChildren();
  return parent;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function status(value) {
  return STATUSES.includes(value) ? value : 'unknown';
}

function aggregateStatus(sections) {
  for (const candidate of STATUS_PRECEDENCE) {
    if (sections.some((section) => status(section?.status) === candidate)) return candidate;
  }
  return 'unknown';
}

function label(value, fallback = '未確認') {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') return value.trim() || fallback;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return fallback;
}

function jsonValue(value) {
  if (value === undefined) return '未確認';
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? '未確認' : serialized;
  } catch {
    return '未確認';
  }
}

function statusText(value) {
  const normalized = status(value);
  return STATUS_LABELS[normalized] ?? '未確認';
}

function normalizeSection(value) {
  if (!isRecord(value) || !STATUSES.includes(value.status)) return { status: 'unknown', reason: '表示データが不正です' };
  if (value.status === 'resolved' && !Object.hasOwn(value, 'value')) return { status: 'unknown', reason: '表示データが不足しています' };
  return value.status === 'resolved'
    ? { status: 'resolved', value: value.value }
    : { status: value.status, ...(nonEmpty(value.reason) ? { reason: value.reason } : {}) };
}

function normalizedResolvedSection(section, validator, reason) {
  if (section.status !== 'resolved') return section;
  return validator(section.value)
    ? section
    : { status: 'unknown', reason };
}

function normalizeCollection(value, itemValidator = () => true) {
  if (!isRecord(value) || !STATUSES.includes(value.status)) {
    return { status: 'unknown', items: null, absence_confirmed: false, reason: '一覧データが不正です' };
  }
  if (value.status === 'resolved') {
    if (!Array.isArray(value.items) || typeof value.absence_confirmed !== 'boolean' || value.items.some((item) => !itemValidator(item))) {
      return { status: 'unknown', items: null, absence_confirmed: false, reason: '一覧データが不正です' };
    }
    if (value.items.length === 0 && value.absence_confirmed !== true) {
      return { status: 'unknown', items: null, absence_confirmed: false, reason: '空であることを確認できません' };
    }
    return { status: 'resolved', items: value.items, absence_confirmed: value.items.length === 0 };
  }
  if (value.items !== null || value.absence_confirmed !== false) {
    return { status: 'unknown', items: null, absence_confirmed: false, reason: '未確認の一覧を空として扱えません' };
  }
  return { status: value.status, items: null, absence_confirmed: false, ...(nonEmpty(value.reason) ? { reason: value.reason } : {}) };
}

function validRef(value) {
  return isRecord(value) && nonEmpty(value.id) && nonEmpty(value.type) && nonEmpty(value.revision) && nonEmpty(value.digest);
}

function validReferenceItem(value) {
  return isRecord(value) && nonEmpty(value.kind) && nonEmpty(value.id) && nonEmpty(value.revision) && nonEmpty(value.digest);
}

function validChild(value) {
  return isRecord(value) && nonEmpty(value.invocationId) && isRecord(value.dag) && nonEmpty(value.dag.id)
    && nonEmpty(value.dag.version) && ['completed', 'failed', 'held'].includes(value.status);
}

function validEvidence(value) {
  return isRecord(value) && value.source === 'subdag' && nonEmpty(value.invocationId) && nonEmpty(value.kind) && nonEmpty(value.id) && nonEmpty(value.revision);
}

function validCriterion(value) {
  return isRecord(value)
    && validRef(value.variableRef)
    && value.variableRef.type === 'variable'
    && isRecord(value.variable)
    && nonEmpty(value.variable.meaning)
    && nonEmpty(value.variable.subject)
    && nonEmpty(value.variable.valueKind)
    && nonEmpty(value.variable.aggregation)
    && nonEmpty(value.variable.granularity)
    && ['at_least', 'at_most', 'equals'].includes(value.operator)
    && (value.target === undefined || ['string', 'number', 'boolean'].includes(typeof value.target));
}

function validRun(value) {
  return isRecord(value)
    && nonEmpty(value.runId)
    && ['completed', 'failed', 'held'].includes(value.status)
    && nonEmpty(value.question)
    && isRecord(value.composition)
    && nonEmpty(value.composition.id)
    && nonEmpty(value.composition.version)
    && isRecord(value.parentDag)
    && nonEmpty(value.parentDag.id)
    && nonEmpty(value.parentDag.version)
    && isRecord(value.problemSnapshot)
    && nonEmpty(value.problemSnapshot.snapshot_id)
    && nonEmpty(value.problemSnapshot.problem_id)
    && nonEmpty(value.problemSnapshot.revision);
}

function validConclusion(value) {
  return isRecord(value)
    && value.source === 'parent-run-artifact'
    && nonEmpty(value.runId)
    && isRecord(value.dag)
    && nonEmpty(value.dag.id)
    && nonEmpty(value.dag.version)
    && Object.hasOwn(value, 'value');
}

function validProblem(value) {
  return isRecord(value)
    && nonEmpty(value.snapshotId)
    && nonEmpty(value.problemId)
    && nonEmpty(value.revision)
    && nonEmpty(value.question)
    && Array.isArray(value.references)
    && value.references.every(validReferenceItem);
}

function validObjective(value) {
  return isRecord(value)
    && validRef(value.ref)
    && value.ref.type === 'objective'
    && nonEmpty(value.meaning)
    && nonEmpty(value.desiredState)
    && nonEmpty(value.adoptionState)
    && Array.isArray(value.beneficiaryIds)
    && value.beneficiaryIds.every(nonEmpty)
    && isRecord(value.criteria);
}

function validResultEvaluation(value) {
  return isRecord(value) && nonEmpty(value.evaluationId)
    && ['achieved', 'not_achieved', 'indeterminate'].includes(value.achievement)
    && Array.isArray(value.criteria) && value.criteria.every(isRecord)
    && Array.isArray(value.predictionComparisons) && value.predictionComparisons.every(isRecord)
    && isRecord(value.outcomeCaseRef)
    && nonEmpty(value.outcomeCaseRef.id)
    && nonEmpty(value.outcomeCaseRef.revision)
    && nonEmpty(value.outcomeCaseRef.digest)
    && nonEmpty(value.evaluatedAt);
}

function validJudgmentValidity(value) {
  return isRecord(value) && ['valid', 'invalid', 'indeterminate'].includes(value.status)
    && nonEmpty(value.basis) && Array.isArray(value.evidenceRefs) && value.evidenceRefs.every(nonEmpty);
}

/**
 * Normalize the boundary without dropping malformed collection members.  A
 * single malformed member makes the collection unknown so the UI cannot claim
 * a complete list from a filtered response.
 */
export function normalizeJudgmentView(input) {
  if (!isRecord(input) || input.mode !== 'historical') {
    return { contract_version: JUDGMENT_VIEW_UI_CONTRACT_VERSION, mode: 'historical', status: 'unknown', reason: '判断記録を確認できません' };
  }
  const run = normalizedResolvedSection(normalizeSection(input.run), validRun, 'Runの表示データが不正です');
  const conclusion = normalizedResolvedSection(normalizeSection(input.conclusion), validConclusion, '結論の表示データが不正です');
  const problem = normalizedResolvedSection(normalizeSection(input.problem), validProblem, 'Problemの表示データが不正です');
  const objective = normalizedResolvedSection(normalizeSection(input.objective), validObjective, 'Objectiveの表示データが不正です');
  const evidence = normalizeCollection(input.evidence, validEvidence);
  const childRuns = normalizeCollection(input.childRuns, validChild);
  const resultEvaluation = normalizeSection(input.resultEvaluation);
  const judgmentValidity = normalizeSection(input.judgmentValidity);
  let normalizedObjective = objective;
  if (objective.status === 'resolved' && isRecord(objective.value)) {
    const criteria = normalizeCollection(objective.value.criteria, validCriterion);
    normalizedObjective = criteria.status === 'resolved'
      ? {
        ...objective,
        value: {
          ...objective.value,
          criteria,
        },
      }
      : { status: criteria.status, ...(nonEmpty(criteria.reason) ? { reason: criteria.reason } : {}) };
  }
  const normalizedEvaluation = resultEvaluation.status === 'resolved' && validResultEvaluation(resultEvaluation.value)
    ? resultEvaluation
    : resultEvaluation.status === 'resolved'
      ? { status: 'unknown', reason: '成果評価の表示データが不正です' }
      : resultEvaluation;
  const normalizedValidity = judgmentValidity.status === 'resolved' && validJudgmentValidity(judgmentValidity.value)
    ? judgmentValidity
    : judgmentValidity.status === 'resolved'
      ? { status: 'unknown', reason: '判断妥当性の表示データが不正です' }
      : judgmentValidity;
  const normalizedSections = [
    run,
    conclusion,
    problem,
    normalizedObjective,
    evidence,
    childRuns,
    normalizedEvaluation,
    normalizedValidity,
  ];
  const aggregate = aggregateStatus([{ status: input.status }, ...normalizedSections]);
  const reason = normalizedSections.find((section) => section.status !== 'resolved' && nonEmpty(section.reason))?.reason;
  return {
    ...input,
    contract_version: JUDGMENT_VIEW_UI_CONTRACT_VERSION,
    mode: 'historical',
    status: aggregate,
    ...(reason ? { reason } : {}),
    run,
    conclusion,
    problem,
    objective: normalizedObjective,
    evidence,
    childRuns,
    resultEvaluation: normalizedEvaluation,
    judgmentValidity: normalizedValidity,
  };
}

function statusNotice(doc, section, title) {
  const state = status(section?.status);
  const notice = makeElement(doc, 'p', { className: `judgment-view-notice is-${state}`, attrs: { role: 'status' } });
  notice.textContent = `${title}: ${statusText(state)}${nonEmpty(section?.reason) ? `（${section.reason}）` : ''}`;
  return notice;
}

function refText(ref) {
  if (!isRecord(ref)) return '未確認';
  return `${label(ref.type)} / ${label(ref.id)} @ ${label(ref.revision)}${ref.digest ? ` / ${label(ref.digest)}` : ''}`;
}

function renderReferenceList(doc, parent, references) {
  const list = makeElement(doc, 'ul', { className: 'judgment-view-reference-list' });
  for (const reference of references) {
    list.append(makeElement(doc, 'li', { text: `${label(reference.kind)}: ${refText(reference)}` }));
  }
  parent.append(list);
}

function renderConclusion(doc, root, section) {
  const panel = makeElement(doc, 'section', { className: 'judgment-view-panel judgment-view-conclusion', attrs: { 'aria-labelledby': 'judgment-view-conclusion-heading' } });
  panel.append(makeElement(doc, 'h2', { text: '結論', attrs: { id: 'judgment-view-conclusion-heading' } }));
  if (section.status !== 'resolved') {
    panel.append(statusNotice(doc, section, '結論'));
  } else {
    panel.append(makeElement(doc, 'pre', { className: 'judgment-view-conclusion-value', text: jsonValue(section.value?.value) }));
    const linkRow = makeElement(doc, 'p', { className: 'judgment-view-link-row' });
    panel.append(linkRow);
    const link = makeElement(doc, 'a', { text: '根拠へ移動', attrs: { href: '#judgment-view-evidence' } });
    linkRow.append(link);
  }
  root.append(panel);
}

function renderProblem(doc, root, section) {
  const panel = makeElement(doc, 'section', { className: 'judgment-view-panel', attrs: { 'aria-labelledby': 'judgment-view-problem-heading' } });
  panel.append(makeElement(doc, 'h2', { text: '判断時点のProblem', attrs: { id: 'judgment-view-problem-heading' } }));
  if (section.status !== 'resolved') {
    panel.append(statusNotice(doc, section, 'Problem'));
  } else {
    const value = section.value;
    panel.append(makeElement(doc, 'p', { className: 'judgment-view-question', text: label(value?.question) }));
    const meta = makeElement(doc, 'dl', { className: 'judgment-view-meta' });
    for (const [term, detail] of [
      ['Snapshot', `${label(value?.snapshotId)} / ${label(value?.problemId)} @ ${label(value?.revision)}`],
      ['参照モード', '当時版（historical）'],
    ]) {
      meta.append(makeElement(doc, 'dt', { text: term }), makeElement(doc, 'dd', { text: detail }));
    }
    panel.append(meta);
    const references = Array.isArray(value?.references) ? value.references : null;
    if (references) {
      panel.append(makeElement(doc, 'h3', { text: '固定された参照' }));
      renderReferenceList(doc, panel, references);
    }
  }
  root.append(panel);
}

function renderObjective(doc, root, section) {
  const panel = makeElement(doc, 'section', { className: 'judgment-view-panel', attrs: { 'aria-labelledby': 'judgment-view-objective-heading' } });
  panel.append(makeElement(doc, 'h2', { text: '当時のObjective', attrs: { id: 'judgment-view-objective-heading' } }));
  if (section.status !== 'resolved') {
    panel.append(statusNotice(doc, section, 'Objective'));
  } else {
    const value = section.value;
    panel.append(makeElement(doc, 'p', { className: 'judgment-view-objective-state', text: label(value?.desiredState) }));
    panel.append(makeElement(doc, 'p', { text: label(value?.meaning) }));
    panel.append(makeElement(doc, 'p', { className: 'judgment-view-muted', text: `定義版: ${refText(value?.ref)} / 採用状態: ${label(value?.adoptionState)} / 認識状態: ${label(value?.epistemicState)}` }));
    const criteria = value?.criteria;
    panel.append(makeElement(doc, 'h3', { text: '達成基準' }));
    if (!criteria || criteria.status !== 'resolved') {
      panel.append(statusNotice(doc, criteria, '達成基準'));
    } else if (criteria.items.length === 0) {
      panel.append(makeElement(doc, 'p', { className: 'judgment-view-muted', text: '達成基準は記録されていません。' }));
    } else {
      const list = makeElement(doc, 'ul', { className: 'judgment-view-criteria' });
      for (const criterion of criteria.items) {
        list.append(makeElement(doc, 'li', { text: `${refText(criterion.variableRef)} / ${label(criterion.operator)} / 目標: ${label(criterion.target)}` }));
      }
      panel.append(list);
    }
  }
  root.append(panel);
}

function renderEvidence(doc, root, collection) {
  const panel = makeElement(doc, 'section', { className: 'judgment-view-panel', attrs: { id: 'judgment-view-evidence', 'aria-labelledby': 'judgment-view-evidence-heading' } });
  panel.append(makeElement(doc, 'h2', { text: '根拠の参照記録', attrs: { id: 'judgment-view-evidence-heading' } }));
  if (collection.status !== 'resolved') {
    panel.append(statusNotice(doc, collection, '根拠'));
  } else if (collection.items.length === 0) {
    panel.append(makeElement(doc, 'p', { className: 'judgment-view-notice is-unknown', text: '根拠の参照記録はありません（空成功ではありません）。', attrs: { role: 'status' } }));
  } else {
    const list = makeElement(doc, 'ul', { className: 'judgment-view-evidence-list' });
    for (const item of collection.items) {
      list.append(makeElement(doc, 'li', { text: `${label(item.kind)} / ${label(item.id)}${item.revision ? ` @ ${label(item.revision)}` : ''}（${label(item.invocationId)}）` }));
    }
    panel.append(list);
  }
  root.append(panel);
}

function renderChildRuns(doc, root, collection) {
  const panel = makeElement(doc, 'section', { className: 'judgment-view-panel', attrs: { 'aria-labelledby': 'judgment-view-child-heading' } });
  panel.append(makeElement(doc, 'h2', { text: '下位判断', attrs: { id: 'judgment-view-child-heading' } }));
  if (collection.status !== 'resolved') {
    panel.append(statusNotice(doc, collection, '下位判断'));
  } else if (collection.items.length === 0) {
    panel.append(makeElement(doc, 'p', { className: 'judgment-view-muted', text: '下位判断はありません。' }));
  } else {
    const list = makeElement(doc, 'ul', { className: 'judgment-view-child-list' });
    for (const child of collection.items) {
      const item = makeElement(doc, 'li', { className: `judgment-view-child is-${child.status}` });
      item.append(makeElement(doc, 'strong', { text: `${label(child.invocationId)} — ${CHILD_STATUS_LABELS[child.status] ?? child.status}` }));
      item.append(makeElement(doc, 'span', { text: `${label(child.dag.id)} @ ${label(child.dag.version)}: ${label(child.question)}` }));
      if (child.status !== 'completed' && nonEmpty(child.reason)) item.append(makeElement(doc, 'span', { className: 'judgment-view-muted', text: child.reason }));
      list.append(item);
    }
    panel.append(list);
  }
  root.append(panel);
}

function renderEvaluation(doc, root, resultEvaluation, judgmentValidity) {
  const panel = makeElement(doc, 'section', { className: 'judgment-view-panel', attrs: { 'aria-labelledby': 'judgment-view-evaluation-heading' } });
  panel.append(makeElement(doc, 'h2', { text: '結果評価と判断妥当性', attrs: { id: 'judgment-view-evaluation-heading' } }));
  const result = makeElement(doc, 'div', { className: 'judgment-view-evaluation-block' });
  result.append(makeElement(doc, 'h3', { text: '結果の達成度' }));
  if (resultEvaluation.status !== 'resolved') result.append(statusNotice(doc, resultEvaluation, '結果評価'));
  else result.append(makeElement(doc, 'p', { text: `${ACHIEVEMENT_LABELS[resultEvaluation.value.achievement] ?? '判定不能'}（評価ID: ${label(resultEvaluation.value.evaluationId)}）` }));
  const validity = makeElement(doc, 'div', { className: 'judgment-view-evaluation-block' });
  validity.append(makeElement(doc, 'h3', { text: '判断時点の妥当性' }));
  if (judgmentValidity.status !== 'resolved') validity.append(statusNotice(doc, judgmentValidity, '判断妥当性'));
  else {
    validity.append(makeElement(doc, 'p', { text: `${VALIDITY_LABELS[judgmentValidity.value.status] ?? '判定不能'}: ${label(judgmentValidity.value.basis)}` }));
    if (judgmentValidity.value.evidenceRefs.length > 0) validity.append(makeElement(doc, 'p', { className: 'judgment-view-muted', text: `妥当性の根拠参照: ${judgmentValidity.value.evidenceRefs.join(', ')}` }));
  }
  panel.append(result, validity);
  root.append(panel);
}

/** Render one normalized document into a host-owned root. */
export function renderJudgmentView(root, input, options = {}) {
  const doc = getDocument(options.document);
  const model = normalizeJudgmentView(input);
  clear(root);
  const surface = makeElement(doc, 'section', { className: 'judgment-view', attrs: { 'data-contract-version': JUDGMENT_VIEW_UI_CONTRACT_VERSION } });
  const header = makeElement(doc, 'header', { className: 'judgment-view-header bb-ws-page-head' });
  header.append(makeElement(doc, 'div', { className: 'judgment-view-kicker', text: 'BRAINBASE / JUDGMENT TRACE' }));
  header.append(makeElement(doc, 'h1', { text: '判断の追跡' }));
  header.append(makeElement(doc, 'p', { className: 'judgment-view-mode', text: '現在版で補完せず、当時版（historical）を表示しています。' }));
  header.append(makeElement(doc, 'span', { className: `judgment-view-status is-${model.status}`, text: statusText(model.status), attrs: { role: 'status' } }));
  surface.append(header);
  if (nonEmpty(model.reason)) surface.append(makeElement(doc, 'p', { className: 'judgment-view-notice is-unknown', text: model.reason, attrs: { role: 'status' } }));
  if (model.run.status === 'resolved' && isRecord(model.run.value)) {
    const run = makeElement(doc, 'p', { className: 'judgment-view-run-meta', text: `Run: ${label(model.run.value.runId)} / 構成版: ${label(model.run.value.composition?.id)} @ ${label(model.run.value.composition?.version)} / 状態: ${CHILD_STATUS_LABELS[model.run.value.status] ?? label(model.run.value.status)}` });
    surface.append(run);
  } else surface.append(statusNotice(doc, model.run, 'Run'));
  renderConclusion(doc, surface, model.conclusion);
  renderProblem(doc, surface, model.problem);
  renderObjective(doc, surface, model.objective);
  renderEvidence(doc, surface, model.evidence);
  renderChildRuns(doc, surface, model.childRuns);
  renderEvaluation(doc, surface, model.resultEvaluation, model.judgmentValidity);
  root.append(surface);
  return surface;
}

function buildPath(runId, evaluationId, basePath = '/judgment-views') {
  const path = `${String(basePath).replace(/\/+$/u, '')}/${encodeURIComponent(runId)}`;
  return evaluationId ? `${path}?evaluationId=${encodeURIComponent(evaluationId)}` : path;
}

/** The read cache of one judgment trace for one scope, for a host that keeps it across `destroy()`. */
export function createJudgmentViewSurface(scope = JUDGMENT_VIEW_LOCAL_SCOPE, { window: host } = {}) {
  return createSurfaceCache(scope, { window: host });
}

/** The HTTP status a rejected read carries (`status`, or `response.status`), or 0 when none. */
function httpStatusOf(error) {
  const status = error?.status ?? error?.response?.status;
  return Number.isInteger(status) && status > 0 ? status : 0;
}

class JudgmentViewReadError extends Error {
  constructor(status, reason) {
    super(reason);
    this.status = status;
    this.reason = reason;
  }
}

/**
 * Mounts one judgment trace.  Options beyond the read: `scope`, `surface` (a cache from
 * `createJudgmentViewSurface` the host keeps) and `surfaceWindow` (where cross-tab
 * invalidation is heard).  The controller has `state`, `surface`, `attached`, `render()`,
 * `load()`, `detach()`, `attach()` and `destroy()`.
 */
export function createJudgmentViewUI({
  root,
  document: explicitDocument,
  api,
  fetcher,
  runId,
  evaluationId,
  basePath,
  autoLoad = true,
  scope = JUDGMENT_VIEW_LOCAL_SCOPE,
  surface: hostSurface,
  surfaceWindow,
} = {}) {
  if (!root) throw new TypeError('root is required');
  if (!nonEmpty(runId)) throw new TypeError('runId is required');
  const doc = getDocument(explicitDocument);
  const read = typeof api === 'function' ? api : api && typeof api.read === 'function' ? (path) => api.read(path) : null;
  const request = read ?? (typeof fetcher === 'function' ? fetcher : typeof globalThis.fetch === 'function' ? (path) => globalThis.fetch(path) : null);
  const surfaceHost = surfaceWindow ?? (typeof doc?.defaultView?.addEventListener === 'function' ? doc.defaultView : undefined);
  const cache = hostSurface ?? createJudgmentViewSurface(scope, { window: surfaceHost });
  const ownsSurface = !hostSurface;
  const state = { model: normalizeJudgmentView({ mode: 'historical', status: 'unknown' }), loading: true, error: null, stale: null, cleared: null };
  let configured = null;
  let attachedView = true;
  let disposed = false;

  function onSnapshot(snapshot) {
    // The warning stays through a re-read and goes only with a complete success (INV-2).
    if (snapshot.state === 'stale_error') state.stale = snapshot.error ?? {};
    else if (!['revalidating', 'partial_streaming'].includes(snapshot.state)) state.stale = null;
    state.loading = !snapshot.isComplete && ['loading_initial', 'partial_streaming'].includes(snapshot.state);
    if (snapshot.isComplete && ['ready', 'revalidating', 'stale_error'].includes(snapshot.state)) {
      state.model = snapshot.data;
      state.error = snapshot.state === 'stale_error' ? state.stale?.message ?? 'request_failed' : null;
    } else if (snapshot.state === 'error') {
      state.error = snapshot.error?.message ?? 'request_failed';
      state.model = normalizeJudgmentView({ mode: 'historical', status: 'unavailable', reason: '判断ビューを取得できません' });
    } else if (snapshot.state === 'empty' && !state.cleared && !configured) {
      state.loading = true;
    }
    controller.render();
  }

  // Sign-out, 401/403 or an organization switch (here or in another tab) clears the trace (INV-1).
  let stopInvalidation = () => {};
  function watchInvalidation() {
    stopInvalidation = cache.onInvalidate((event) => {
      if (disposed) return;
      state.cleared = INVALIDATED_REASONS[event?.type] ?? INVALIDATED_REASONS['scope-invalidated'];
      state.model = normalizeJudgmentView({ mode: 'historical', status: 'unknown', reason: state.cleared });
      state.stale = null;
      state.loading = false;
      watchInvalidation();
      controller.render();
    });
  }
  watchInvalidation();

  function staleNotice() {
    if (!state.stale) return null;
    const warning = workspaceNotice(doc, { label: '最新ではありません', tone: 'warning', text: STALE_TEXT });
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
      if (state.cleared) {
        const notice = workspaceNotice(doc, { label: '表示を消しました', tone: 'warning', text: state.cleared, role: 'status' });
        notice.append(workspaceButton(doc, { text: 'もう一度読み込む', variant: 'quiet', onClick: () => void controller.load() }));
        root.replaceChildren(notice);
        return controller;
      }
      if (state.loading && !configured) {
        root.replaceChildren(workspaceSkeleton(doc, { variant: 'cards', count: 3, ariaLabel: '判断の追跡を読み込み中' }));
        return controller;
      }
      const shown = renderJudgmentView(root, state.model, { document: doc });
      const warning = staleNotice();
      if (warning && typeof shown.prepend === 'function') shown.prepend(warning);
      else if (warning) shown.append(warning);
      return controller;
    },
    /** Reads the trace.  A shown trace stays on screen while it is read again (revalidating). */
    async load() {
      if (disposed) return state.model;
      state.cleared = null;
      if (!request) {
        configured = 'api_unavailable';
        state.loading = false;
        state.model = normalizeJudgmentView({ mode: 'historical', status: 'unavailable', reason: '判断ビューのAPIが未設定です' });
        state.error = 'api_unavailable';
        controller.render();
        return state.model;
      }
      const requestGen = cache.begin();
      let model;
      let failure;
      try {
        const response = await request(buildPath(runId, evaluationId, basePath));
        if (response && typeof response.json === 'function' && response.ok === false) {
          throw new JudgmentViewReadError(response.status, `HTTP ${response.status}`);
        }
        const body = response && typeof response.json === 'function' ? await response.json() : response;
        model = normalizeJudgmentView(body);
      } catch (error) {
        // An injected api or fetcher may reject with the HTTP status it got: keep it, so a
        // 401/403 ends the session here as a Response answering 401/403 does (INV-1).
        failure = error instanceof JudgmentViewReadError
          ? error
          : new JudgmentViewReadError(httpStatusOf(error), error instanceof Error ? error.message : 'request_failed');
      }
      // A 401/403 ends the session even after destroy() so a host-held surface is cleared (INV-1).
      if (failure?.status === 401 || failure?.status === 403) {
        cache.invalidate({ type: 'session-invalidated' });
        return state.model;
      }
      if (disposed) return state.model;
      // A newer read or leaving the screen has superseded this one: it is dropped (INV-4).
      if (failure) cache.fail(requestGen, failure);
      else cache.accept(requestGen, { data: model, isComplete: true });
      return state.model;
    },
    /** Leaves the screen without forgetting the trace: a read in flight cannot redraw it (INV-4). */
    detach() {
      if (disposed || !attachedView) return;
      attachedView = false;
      cache.detach();
      cache.supersede();
      clear(root);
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
      clear(root);
    },
  };
  cache.attach(onSnapshot);
  if (autoLoad) void controller.load();
  return controller;
}

export default renderJudgmentView;
