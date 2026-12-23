/*
 * Judgment history projection for the local and organization workspaces.
 *
 * The host already owns the journal read model.  This module deliberately
 * projects that model in the browser instead of creating another ledger.  It
 * keeps the projection pure (`aggregateJudgmentHistory`) and keeps the DOM
 * controller small enough to use from both the local shell and the standalone
 * review host.
 */

// A new lazy screen must not reuse the pre-skeleton kit cached by an open tab.
// The capability query gives this compatible kit its own browser module identity.
import * as workspaceKit from './workspace-kit.js?capability=workspace-skeleton-v1';
const {
  makeWorkspaceElement,
  workspaceButton,
  workspaceDialog,
  workspaceErrorCard,
  workspaceCombobox,
  workspaceDefinition,
  workspaceDetailEmpty,
  workspaceLedger,
  workspacePageHeader,
  workspaceRailBlock,
  workspaceRailHead,
  workspaceLoadingStage,
  workspaceSkeleton,
} = workspaceKit;
import { createSurfaceCache, surfaceScopeKey } from './surface-cache.js';
import { createOptimisticAction } from './optimistic-action.js';

export const JUDGMENT_HISTORY_UI_CONTRACT_VERSION = 'brainbase.judgment-history-ui.v1';

const DAY_MS = 24 * 60 * 60 * 1000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const PERIODS = Object.freeze({ week: 'week', past30days: 'past30days', all: 'all' });
const PERIOD_LABELS = Object.freeze({ week: '今週', past30days: '過去30日', all: '全期間' });
const SECTION_KEYS = Object.freeze(['needs_human', 'blocked', 'continued', 'other']);
const NORMAL_ENTRYPOINTS = Object.freeze(['codex', 'claude_code', 'mana', 'company_os', 'unknown']);
// Where the judgment was made.  "company_os" is the organization server's own
// runs, so it is named after what the person sees rather than the module.
const NORMAL_ENTRYPOINT_LABELS = Object.freeze({
  codex: 'Codex',
  claude_code: 'Claude Code',
  mana: 'Mana',
  company_os: '組織のBrainbase',
  unknown: '記録元が不明',
});
// The filter names the organization source a little more fully than a row.
const NORMAL_ENTRYPOINT_FILTER_LABELS = Object.freeze({
  company_os: '組織のBrainbase（自動の判断）',
});
const FEEDBACK_KINDS = Object.freeze(['feedback', 'result', 'correction']);
const FEEDBACK_KIND_LABELS = Object.freeze({
  feedback: 'メモ',
  result: '良かった',
  correction: '直すところ',
});
// The one question a person answers about a judgment.  Each answer maps to
// the existing append-only event kinds; only answers that say the result was
// looked at carry an explicit outcome.
const FEEDBACK_ANSWERS = Object.freeze([
  { value: 'good', kind: 'result', outcomeStatus: 'confirmed', label: '良かった', placeholder: '気づいたことがあれば書いてください（任意）', fallbackSummary: '良かった' },
  { value: 'fix', kind: 'correction', outcomeStatus: 'confirmed', label: '直すところがある', placeholder: 'どこを、どう直すかを書いてください', fallbackSummary: null },
  { value: 'unsure', kind: 'feedback', outcomeStatus: null, label: 'まだ分からない', placeholder: '分かったら確かめたいことを書いてください（任意）', fallbackSummary: 'まだ結果を確かめていない' },
]);
const REFERENCE_KIND_LABELS = Object.freeze({
  philosophy: '哲学',
  objective: '目的',
  model: '世界モデル',
  problem_snapshot: '問題の記録',
  evidence: '根拠の記録',
  judgment_history: '読んだ過去判断',
});
// Graph ids carry their type as a fixed prefix.  This is read only when the
// record left `kind` empty; an unknown prefix stays "その他".
const REFERENCE_ID_PREFIXES = Object.freeze([
  ['fnd_philosophy_', 'philosophy'],
  ['fnd_unson_philosophy_', 'philosophy'],
  ['phi_', 'philosophy'],
  ['fnd_objective_', 'objective'],
  ['fnd_unson_objective_', 'objective'],
  ['obj_', 'objective'],
  ['fnd_model_', 'model'],
  ['fnd_unson_model_', 'model'],
]);
const MISSING_FIELD_LABELS = Object.freeze({
  entrypoint: '記録元',
  project_code: 'プロジェクト',
  'judgment.status': '判断の状態',
  'judgment.contract_unresolved': '判断契約の確定',
  'judgment.summary': '判断の内容',
  'judgment.reason': '判断の理由',
  'judgment.selected_references': '使った参照',
  'judgment.alternatives': '比べた案',
  'execution.status': '実行したか',
  'execution.result_summary': '実行の結果',
  'execution.outcome_status': '結果を確かめたか',
});

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return JSON.stringify(null);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function feedbackKind(value) {
  const candidate = text(value).toLowerCase();
  return FEEDBACK_KINDS.includes(candidate) ? candidate : null;
}

function normalizeFeedbackEvent(value, fallbackRecordId) {
  if (!isRecord(value)) return null;
  const eventId = text(value.event_id ?? value.eventId ?? value.id);
  const recordId = text(value.record_id ?? value.recordId ?? fallbackRecordId);
  const kind = feedbackKind(value.kind ?? value.type);
  if (!eventId || !recordId || !kind || !isRecord(value.content)) return null;
  return {
    recordId,
    eventId,
    kind,
    content: value.content,
    recordedAt: text(value.recorded_at ?? value.recordedAt) || null,
    saved: value.saved === true,
    storageStatus: text(value.storage_status ?? value.storageStatus ?? value.save_status).toLowerCase() || null,
  };
}

function normalizeFeedbackEvents(value, fallbackRecordId) {
  if (!isRecord(value)) return [];
  const candidates = [
    value.feedback_events,
    value.feedback,
    isRecord(value.feedback) ? value.feedback.events : undefined,
    value.events,
    value.appended_events,
    value.event,
    value.feedback_event,
  ];
  const collection = candidates.find((candidate) => Array.isArray(candidate))
    ?? candidates.find((candidate) => isRecord(candidate));
  if (!collection) return [];
  const entries = Array.isArray(collection) ? collection : [collection];
  const seen = new Set();
  const result = [];
  for (const candidate of entries) {
    const event = normalizeFeedbackEvent(candidate, fallbackRecordId);
    if (!event || seen.has(event.eventId)) continue;
    seen.add(event.eventId);
    result.push(event);
  }
  return result;
}

function findFirst(node, predicate) {
  if (!node) return null;
  if (predicate(node)) return node;
  for (const child of node.children ?? []) {
    const match = findFirst(child, predicate);
    if (match) return match;
  }
  return null;
}

// The page search box; the filter dropdowns carry their own text inputs.
function isSearchInput(node) {
  return node?.tagName === 'INPUT' && attributeValue(node, 'type') === 'search';
}

function replaceNode(nextNode, previousNode) {
  const parent = nextNode?.parentNode;
  if (!parent || !previousNode) return false;
  if (typeof parent.replaceChild === 'function') {
    parent.replaceChild(previousNode, nextNode);
    return true;
  }
  const children = parent.children;
  const index = children && typeof children.indexOf === 'function' ? children.indexOf(nextNode) : -1;
  if (index < 0) return false;
  children[index] = previousNode;
  previousNode.parentNode = parent;
  return true;
}

function attributeValue(node, name) {
  if (!node) return null;
  if (typeof node.getAttribute === 'function') return node.getAttribute(name);
  const attributes = node.attributes;
  if (!attributes) return null;
  if (typeof attributes.getNamedItem === 'function') return attributes.getNamedItem(name)?.value ?? null;
  return attributes[name] ?? null;
}

function nonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function timestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function normalizeCoverage(coverage, status) {
  const source = isRecord(coverage) ? coverage : {};
  const state = text(source.status ?? source.state).toLowerCase();
  const complete = source.complete !== false && state !== 'partial' && state !== 'unknown';
  const saved = nonNegativeInteger(source.saved ?? source.read ?? source.count);
  const rejected = nonNegativeInteger(source.rejected ?? source.rejected_count);
  const total = nonNegativeInteger(source.total);
  const storage = text(source.storage).toLowerCase() || null;
  const sources = Array.isArray(source.sources)
    ? source.sources.filter(isRecord).map((entry) => ({
      entrypoint: text(entry.entrypoint) || 'unknown',
      status: text(entry.status) || 'unknown',
      reason: text(entry.reason) || null,
    }))
    : [];
  return {
    saved,
    rejected,
    total,
    storage,
    sources,
    latestRecordedAt: text(source.latest_recorded_at ?? source.latestRecordedAt) || null,
    possiblyStalled: source.possibly_stalled === true || source.possiblyStalled === true,
    complete: status !== 'partial' && complete,
    reason: text(source.reason ?? source.message) || null,
    state: state || (status === 'partial' ? 'partial' : 'complete'),
  };
}

function normalEntrypoint(value) {
  const candidate = text(value).toLowerCase();
  return NORMAL_ENTRYPOINTS.includes(candidate) ? candidate : 'unknown';
}

function normalizeNormalReference(value) {
  if (!isRecord(value)) return null;
  const ref = text(value.ref ?? value.entity_id ?? value.id);
  if (!ref) return null;
  return {
    ref,
    id: ref,
    kind: text(value.kind) || null,
    version: text(value.version ?? value.revision) || null,
    digest: text(value.digest) || null,
    why: text(value.why) || null,
    usage: text(value.usage) || null,
    availability: text(value.availability).toLowerCase() || 'unknown',
    label: text(value.label ?? value.name) || null,
  };
}

function normalizeNormalAlternative(value) {
  if (!isRecord(value)) return null;
  const adopted = typeof value.adopted === 'boolean' ? value.adopted : null;
  return {
    label: text(value.label ?? value.summary ?? value.option) || null,
    evaluation: text(value.evaluation ?? value.impact ?? value.reason) || null,
    adoption: text(value.adoption ?? value.adoption_status ?? value.selected) || null,
    adopted,
  };
}

function normalizeNormalRecord(value) {
  if (!isRecord(value)) return null;
  const recordId = text(value.record_id);
  const recordedAt = text(value.recorded_at);
  if (!recordId || timestamp(recordedAt) === null) return null;
  const judgment = isRecord(value.judgment) ? value.judgment : {};
  const execution = isRecord(value.execution) ? value.execution : {};
  const invalidFields = [];
  const normalizeCollection = (value, field, normalize) => {
    if (value === null || value === undefined) return null;
    if (!Array.isArray(value)) {
      invalidFields.push(field);
      return null;
    }
    const normalized = value.map(normalize);
    if (normalized.some((entry) => entry === null)) invalidFields.push(field);
    return normalized.filter(Boolean);
  };
  const selectedReferences = normalizeCollection(judgment.selected_references, 'judgment.selected_references', normalizeNormalReference);
  const alternatives = normalizeCollection(judgment.alternatives, 'judgment.alternatives', normalizeNormalAlternative);
  const missingFields = Array.isArray(value.missing_fields)
    ? value.missing_fields.map((field) => text(field)).filter(Boolean)
    : [];
  for (const field of invalidFields) {
    if (!missingFields.includes(field)) missingFields.push(field);
  }
  return {
    record: value,
    recordId,
    entrypoint: normalEntrypoint(value.entrypoint),
    recordedAt,
    projectCode: value.project_code === null || value.project_code === undefined ? null : text(value.project_code) || null,
    turnRef: value.turn_ref === null || value.turn_ref === undefined ? null : text(value.turn_ref) || null,
    judgment,
    execution,
    selectedReferences,
    alternatives,
    feedbackEvents: normalizeFeedbackEvents(value, recordId),
    missingFields,
    invalidFields,
  };
}

function normalizeNormalFilters(filters) {
  if (!isRecord(filters)) return { period: null, project: null, entrypoint: null, projects: [], entrypoints: [] };
  const normalizeOptions = (value) => {
    if (!Array.isArray(value)) return [];
    return value.map((entry) => {
      if (typeof entry === 'string') return { value: entry, label: entry };
      if (!isRecord(entry)) return null;
      const option = text(entry.value ?? entry.code ?? entry.project ?? entry.entrypoint ?? entry.id);
      return option ? { value: option, label: text(entry.label) || option } : null;
    }).filter(Boolean);
  };
  const projects = normalizeOptions(filters.projects ?? filters.project_options ?? filters.projectCodes);
  const entrypoints = normalizeOptions(filters.entrypoints ?? filters.entrypoint_options)
    .filter((entry) => NORMAL_ENTRYPOINTS.includes(entry.value));
  return {
    period: text(filters.period) || null,
    project: filters.project === null || filters.project === undefined ? null : text(filters.project) || null,
    entrypoint: filters.entrypoint === null || filters.entrypoint === undefined ? null : normalEntrypoint(filters.entrypoint),
    projects,
    entrypoints,
  };
}

function normalizePagination(pagination) {
  if (!isRecord(pagination)) return { nextCursor: null, previousCursor: null, limit: null, hasNext: false };
  const nextCursor = text(pagination.next_cursor ?? pagination.nextCursor) || null;
  const previousCursor = text(pagination.previous_cursor ?? pagination.previousCursor) || null;
  const limit = nonNegativeInteger(pagination.limit);
  return {
    nextCursor,
    previousCursor,
    limit,
    hasNext: pagination.has_next === true || pagination.hasNext === true || Boolean(nextCursor),
  };
}

function isNormalHistoryPayload(payload) {
  return payload?.contract_version === 'brainbase.judgment-history.v1'
    || Array.isArray(payload?.records)
    || isRecord(payload?.record);
}

function isProof(value) {
  return isRecord(value)
    && text(value.intent_id)
    && text(value.decision_attempt_id)
    && timestamp(value.recorded_at) !== null
    && isRecord(value.interruption)
    && isRecord(value.decision);
}

function normalizeSectionItems(sections) {
  if (!isRecord(sections)) return null;
  const result = [];
  let rawCount = 0;
  let invalidCount = 0;
  for (const key of SECTION_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(sections, key) || !Array.isArray(sections[key])) return null;
    const entries = sections[key];
    rawCount += entries.length;
    for (const item of entries) {
      const proof = isRecord(item) && isProof(item.proof) ? item.proof : isProof(item) ? item : null;
      if (!proof) {
        invalidCount += 1;
        continue;
      }
      result.push({
        section: text(item?.section) || key,
        proof,
      });
    }
  }
  return { items: result, rawCount, invalidCount };
}

/**
 * Validate the small public read model used by the history screen.
 *
 * Invalid records are ignored at the projection boundary.  A malformed home
 * response remains `invalid`, so the UI can explain that it could not read the
 * data instead of turning the situation into a reassuring zero.
 */
export function normalizeJudgmentHistoryHome(payload) {
  if (!isRecord(payload)) return { status: 'invalid', reason: 'response_not_object' };
  if (isNormalHistoryPayload(payload)) {
    const rawStatus = text(payload.status).toLowerCase();
    if (!['available', 'partial', 'unavailable', 'error'].includes(rawStatus)) {
      return { mode: 'normal', status: 'invalid', reason: 'unsupported_status' };
    }
    const coverage = normalizeCoverage(payload.coverage, rawStatus);
    if (rawStatus === 'unavailable' || rawStatus === 'error') {
      return {
        mode: 'normal',
        status: rawStatus,
        contractVersion: text(payload.contract_version) || 'brainbase.judgment-history.v1',
        coverage,
        filters: normalizeNormalFilters(payload.filters),
        pagination: normalizePagination(payload.pagination),
        records: [],
        reason: text(payload.reason ?? coverage.reason) || null,
      };
    }
    if (!Array.isArray(payload.records)) return { mode: 'normal', status: 'invalid', reason: 'records_missing' };
    const records = payload.records.map(normalizeNormalRecord).filter(Boolean);
    const invalidRecordCount = records.filter((record) => record.invalidFields.length > 0).length;
    const invalidCount = payload.records.length - records.length + invalidRecordCount;
    const sourceGaps = coverage.sources.filter((source) => ['partial', 'unavailable'].includes(source.status));
    const status = rawStatus === 'partial' || payload.isComplete === false || coverage.complete === false || invalidCount > 0 || sourceGaps.length > 0 ? 'partial' : 'available';
    const reason = text(payload.reason ?? coverage.reason)
      || sourceGaps.find((source) => source.reason)?.reason
      || (invalidCount > 0 ? 'record_invalid' : null);
    return {
      mode: 'normal',
      status,
      contractVersion: text(payload.contract_version) || 'brainbase.judgment-history.v1',
      coverage: { ...coverage, complete: status === 'available' && coverage.complete !== false },
      filters: normalizeNormalFilters(payload.filters),
      pagination: normalizePagination(payload.pagination),
      records,
      invalidCount,
      reason,
    };
  }
  if (payload.status === 'unavailable') {
    return { mode: 'legacy', status: 'unavailable', root: text(payload.root) || null, reason: text(payload.reason) || 'judgment_journal_unavailable' };
  }
  if (payload.status !== 'available' && payload.status !== 'partial') {
    return { mode: 'legacy', status: 'invalid', reason: 'unsupported_status' };
  }
  const sectionResult = normalizeSectionItems(payload.sections);
  if (!sectionResult) return { mode: 'legacy', status: 'invalid', reason: 'sections_missing' };
  const rawCoverage = isRecord(payload.coverage) ? payload.coverage : {};
  const saved = nonNegativeInteger(rawCoverage.saved);
  const rejectedCount = nonNegativeInteger(rawCoverage.rejected);
  if (saved === null || rejectedCount === null) return { mode: 'legacy', status: 'invalid', reason: 'coverage_incomplete' };
  const coverageState = text(rawCoverage.status ?? rawCoverage.state).toLowerCase();
  const coverageMismatch = saved !== sectionResult.rawCount || rejectedCount !== (Array.isArray(payload.rejected) ? payload.rejected.length : 0);
  const status = payload.status === 'partial' || payload.isComplete === false || rawCoverage.complete === false || coverageState === 'partial' || coverageState === 'unknown'
    || rejectedCount > 0 || coverageMismatch || sectionResult.invalidCount > 0
    ? 'partial'
    : 'available';
  const rejected = Array.isArray(payload.rejected)
    ? payload.rejected.filter(isRecord).map((entry) => ({ file: text(entry.file) || null, reason: text(entry.reason) || 'record_rejected' }))
    : [];
  return {
    mode: 'legacy',
    status,
    root: text(payload.root) || null,
    coverage: { ...normalizeCoverage(rawCoverage, status), saved, rejected: rejectedCount },
    items: sectionResult.items,
    rejected,
    invalidCount: sectionResult.invalidCount,
  };
}

function jstDayStart(nowMs) {
  const jst = new Date(nowMs + JST_OFFSET_MS);
  return Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate()) - JST_OFFSET_MS;
}

function periodStart(period, nowMs) {
  const today = jstDayStart(nowMs);
  if (period === PERIODS.all) return Number.NEGATIVE_INFINITY;
  if (period === PERIODS.week) {
    const jst = new Date(today + JST_OFFSET_MS);
    return today - jst.getUTCDay() * DAY_MS + (jst.getUTCDay() === 0 ? -6 * DAY_MS : DAY_MS);
  }
  return today - 29 * DAY_MS;
}

function referenceId(value) {
  return text(value?.entity_id ?? value?.ref ?? value?.id ?? value?.entityId);
}

function referenceVersion(value) {
  return text(value?.entity_version ?? value?.version ?? value?.revision ?? value?.source?.version) || null;
}

function addReference(map, candidate) {
  if (!candidate.id) return;
  const key = `${candidate.id}\u0000${candidate.version ?? ''}`;
  const previous = map.get(key);
  if (!previous) {
    map.set(key, {
      ...candidate,
      applications: candidate.application ? [candidate.application] : [],
      labels: candidate.label ? [candidate.label] : [],
      kinds: [candidate.kind],
    });
    return;
  }
  // A basis entry may name the application while its inherited source only
  // has a label.  Merge both so projection never loses useful context.
  if (candidate.application && !previous.applications.includes(candidate.application)) previous.applications.push(candidate.application);
  if (candidate.label && !previous.labels.includes(candidate.label)) previous.labels.push(candidate.label);
  if (!previous.application && candidate.application) previous.application = candidate.application;
  if (!previous.label && candidate.label) previous.label = candidate.label;
  if (!previous.layer && candidate.layer) previous.layer = candidate.layer;
  if (!previous.kinds.includes(candidate.kind)) previous.kinds.push(candidate.kind);
  previous.kind = previous.kinds.length === 1 ? previous.kinds[0] : 'basis+inheritance';
}

function referencesForProof(proof) {
  const map = new Map();
  const decision = isRecord(proof.decision) ? proof.decision : {};
  const basis = Array.isArray(decision.basis) ? decision.basis : [];
  for (const entry of basis) {
    if (!isRecord(entry)) continue;
    const id = referenceId(entry);
    const application = text(entry.application);
    addReference(map, {
      id,
      version: referenceVersion(entry),
      application: application || null,
      label: application || id || '参照',
      layer: text(entry.layer) || null,
      kind: 'basis',
    });
  }
  const inheritance = isRecord(decision.inheritance) ? decision.inheritance : {};
  const sources = Array.isArray(inheritance.sources) ? inheritance.sources : [];
  for (const entry of sources) {
    if (!isRecord(entry)) continue;
    const id = referenceId(entry);
    const label = text(entry.label ?? entry.application);
    addReference(map, {
      id,
      version: referenceVersion(entry),
      application: label || null,
      label: label || id || '継承した参照',
      layer: text(entry.layer) || null,
      kind: text(entry.kind) || 'inheritance',
    });
  }
  return [...map.values()];
}

function proofSearchText(proof, references) {
  const decision = isRecord(proof.decision) ? proof.decision : {};
  const interruption = isRecord(proof.interruption) ? proof.interruption : {};
  const humanDecision = isRecord(proof.human_decision) ? proof.human_decision : {};
  const execution = isRecord(proof.execution) ? proof.execution : {};
  const outcome = isRecord(proof.outcome) ? proof.outcome : {};
  const options = Array.isArray(humanDecision.options) ? humanDecision.options : [];
  const parts = [
    proof.intent_id,
    proof.decision_attempt_id,
    proof.recorded_at,
    interruption.resolution,
    interruption.reason_code,
    interruption.question_display_text,
    interruption.human_reason,
    decision.summary,
    decision.work_impact,
    humanDecision.question,
    humanDecision.why_human,
    ...options.flatMap((option) => (isRecord(option) ? [option.label, option.impact] : [])),
    execution.summary,
    outcome.summary,
    ...references.flatMap((ref) => [
      ref.id,
      ref.version,
      ref.application,
      ref.label,
      ...(ref.applications ?? []),
      ...(ref.labels ?? []),
      ref.layer,
      ref.kind,
    ]),
  ];
  return parts.filter(Boolean).join(' ').toLocaleLowerCase('ja-JP');
}

function sortItems(items) {
  return [...items].sort((left, right) => {
    const at = timestamp(right.proof.recorded_at) - timestamp(left.proof.recorded_at);
    if (at !== 0) return at;
    const attempt = text(right.proof.decision_attempt_id).localeCompare(text(left.proof.decision_attempt_id));
    if (attempt !== 0) return attempt;
    return text(right.proof.intent_id).localeCompare(text(left.proof.intent_id));
  });
}

function normalizedPeriod(period) {
  return Object.values(PERIODS).includes(period) ? period : PERIODS.past30days;
}

function normalizedNow(now) {
  const candidate = now instanceof Date ? now.getTime() : new Date(now ?? Date.now()).getTime();
  return Number.isFinite(candidate) ? candidate : Date.now();
}

function isDelegated(proof) {
  return proof?.interruption?.resolution === 'continued_without_human' && Boolean(text(proof?.decision?.summary));
}

function normalReferenceSearchText(reference) {
  if (!isRecord(reference)) return '';
  return [
    reference.ref,
    reference.kind,
    reference.version,
    reference.digest,
    reference.why,
    reference.usage,
    reference.availability,
    reference.label,
  ].filter(Boolean).join(' ');
}

function normalRecordSearchText(record) {
  const judgment = isRecord(record.judgment) ? record.judgment : {};
  const execution = isRecord(record.execution) ? record.execution : {};
  const alternatives = Array.isArray(record.alternatives) ? record.alternatives : [];
  const references = Array.isArray(record.selectedReferences) ? record.selectedReferences : [];
  return [
    record.recordId,
    record.entrypoint,
    NORMAL_ENTRYPOINT_LABELS[record.entrypoint],
    record.projectCode,
    record.turnRef,
    record.recordedAt,
    judgment.status,
    judgment.summary,
    judgment.reason,
    execution.status,
    execution.result_summary,
    execution.outcome_status,
    ...record.missingFields,
    ...references.map(normalReferenceSearchText),
    ...alternatives.flatMap((alternative) => [alternative.label, alternative.evaluation, alternative.adoption, alternative.adopted]),
  ].filter(Boolean).join(' ').toLocaleLowerCase('ja-JP');
}

/**
 * A result counts as looked at when the record says so, or when a person
 * appended an answer that explicitly confirmed it.  Feedback events are
 * append-only and never rewrite `execution.outcome_status`, so both are read.
 */
function outcomeConfirmed(record) {
  if (text(record?.execution?.outcome_status).toLowerCase() === 'confirmed') return true;
  const events = Array.isArray(record?.feedbackEvents) ? record.feedbackEvents : [];
  return events.some((event) => text(event?.content?.outcome_status).toLowerCase() === 'confirmed');
}

function aggregateNormalJudgmentHistory(home,{ now = new Date(), period = PERIODS.past30days, query = '' } = {}) {
  const empty = {
    mode: 'normal',
    rows: [],
    stats: {
      judgments: null,
      references: null,
      equivalent: null,
      outcomes: null,
      judgmentCount: null,
      referenceCount: null,
      equivalentJudgments: null,
      confirmedOutcomes: null,
    },
    visibleCount: 0,
    retrievedCount: 0,
    countComplete: false,
    totalCount: home.status === 'available' && home.coverage?.complete === true ? nonNegativeInteger(home.coverage?.total) : null,
    period: normalizedPeriod(period),
    query: text(query),
    status: home.status,
    coverage: home.coverage ?? null,
    rejected: home.rejected ?? [],
    reason: home.reason ?? null,
    pagination: home.pagination ?? { nextCursor: null, previousCursor: null, limit: null, hasNext: false },
    filters: home.filters ?? null,
  };
  if (home.status !== 'available' && home.status !== 'partial') return empty;
  const nowMs = normalizedNow(now);
  const start = periodStart(normalizedPeriod(period), nowMs);
  const needle = text(query).toLocaleLowerCase('ja-JP');
  const rows = [];
  for (const record of home.records ?? []) {
    const recorded = timestamp(record.recordedAt);
    if (recorded === null || recorded < start || recorded > nowMs) continue;
    const searchText = normalRecordSearchText(record);
    if (needle && !searchText.includes(needle)) continue;
    rows.push({
      mode: 'normal',
      key: record.recordId,
      recordId: record.recordId,
      recordedAt: record.recordedAt,
      record: record.record,
      entrypoint: record.entrypoint,
      projectCode: record.projectCode,
      turnRef: record.turnRef,
      judgment: record.judgment,
      execution: record.execution,
      missingFields: record.missingFields,
      alternatives: record.alternatives,
      references: record.selectedReferences,
      feedbackEvents: record.feedbackEvents,
      searchText,
    });
  }
  rows.sort((left, right) => {
    const date = timestamp(right.recordedAt) - timestamp(left.recordedAt);
    return date || right.recordId.localeCompare(left.recordId);
  });
  const references = new Map();
  let referencesUnconfirmed = false;
  for (const row of rows) {
    if (row.references === null) {
      referencesUnconfirmed = true;
      continue;
    }
    for (const reference of row.references) {
      const key = `${reference.ref}\u0000${reference.version ?? ''}\u0000${reference.digest ?? ''}`;
      if (!references.has(key)) references.set(key, reference);
    }
  }
  const metricsUnconfirmed = home.status === 'partial' && rows.length === 0;
  // A page length is a retrieved count, never proof of the whole range.
  const countComplete = home.status === 'available' && home.coverage?.complete === true
    && nonNegativeInteger(home.coverage?.total) !== null && !needle;
  const judgments = countComplete ? home.coverage.total : null;
  const referenceCount = metricsUnconfirmed || referencesUnconfirmed ? null : references.size;
  const confirmedOutcomes = metricsUnconfirmed
    ? null
    : rows.filter(outcomeConfirmed).length;
  return {
    ...empty,
    rows,
    stats: {
      judgments,
      references: referenceCount,
      equivalent: judgments,
      outcomes: confirmedOutcomes,
      delegated: judgments,
      judgmentCount: judgments,
      referenceCount,
      equivalentJudgments: judgments,
      confirmedOutcomes,
    },
    visibleCount: rows.length,
    retrievedCount: rows.length,
    countComplete,
    totalCount: home.status === 'available' && home.coverage?.complete === true ? nonNegativeInteger(home.coverage?.total) : null,
  };
}

/**
 * Project a home read model into one newest-first judgment history.
 * `now`, `period` and `query` are options so the same data can be tested and
 * rendered consistently by a host.
 */
export function aggregateJudgmentHistory(home, { now = new Date(), period = PERIODS.past30days, query = '' } = {}) {
  const normalized = home?.mode === 'normal'
    || (home?.items && (home.status === 'available' || home.status === 'partial'))
    ? home
    : normalizeJudgmentHistoryHome(home);
  if (normalized.mode === 'normal') return aggregateNormalJudgmentHistory(normalized, { now, period, query });
  const empty = {
    rows: [],
    stats: {
      judgments: null,
      references: null,
      equivalent: null,
      delegated: null,
      judgmentCount: null,
      referenceCount: null,
      equivalentJudgments: null,
    },
    visibleCount: 0,
    totalCount: 0,
    period: normalizedPeriod(period),
    query: text(query),
    status: normalized.status,
    coverage: normalized.coverage ?? null,
    rejected: normalized.rejected ?? [],
    reason: normalized.reason ?? null,
  };
  if (normalized.status !== 'available' && normalized.status !== 'partial') return empty;

  const nowMs = normalizedNow(now);
  const sorted = sortItems(normalized.items);
  const latestByIntent = new Map();
  for (const item of sorted) {
    const recorded = timestamp(item.proof.recorded_at);
    if (recorded === null) continue;
    const intentId = text(item.proof.intent_id);
    if (!intentId || latestByIntent.has(intentId)) continue;
    latestByIntent.set(intentId, item);
  }
  const start = periodStart(normalizedPeriod(period), nowMs);
  const needle = text(query).toLocaleLowerCase('ja-JP');
  const rows = [];
  for (const item of latestByIntent.values()) {
    const recorded = timestamp(item.proof.recorded_at);
    if (recorded === null || recorded < start || recorded > nowMs) continue;
    const references = referencesForProof(item.proof);
    const searchText = proofSearchText(item.proof, references);
    if (needle && !searchText.includes(needle)) continue;
    rows.push({
      key: `${item.proof.intent_id}\u0000${item.proof.decision_attempt_id}`,
      intentId: item.proof.intent_id,
      decisionAttemptId: item.proof.decision_attempt_id,
      recordedAt: item.proof.recorded_at,
      proof: item.proof,
      section: item.section,
      delegated: isDelegated(item.proof),
      references,
      searchText,
    });
  }
  rows.sort((left, right) => {
    const date = timestamp(right.recordedAt) - timestamp(left.recordedAt);
    return date || right.decisionAttemptId.localeCompare(left.decisionAttemptId);
  });

  const delegatedRows = rows.filter((row) => row.delegated);
  const references = new Map();
  for (const row of delegatedRows) {
    for (const ref of row.references) {
      const key = `${ref.id}\u0000${ref.version ?? ''}`;
      if (!references.has(key)) references.set(key, ref);
    }
  }
  // A partial read with no valid records cannot establish that the owner has
  // zero judgments.  Keep the filtered rows empty, but leave the headline
  // metrics unknown until the reader can confirm an empty result.
  const metricsUnconfirmed = normalized.status === 'partial' && normalized.items.length === 0;
  const judgments = metricsUnconfirmed ? null : delegatedRows.length;
  const referenceCount = metricsUnconfirmed ? null : references.size;
  return {
    ...empty,
    rows,
    stats: {
      judgments,
      references: referenceCount,
      equivalent: judgments,
      delegated: judgments,
      judgmentCount: judgments,
      referenceCount,
      equivalentJudgments: judgments,
    },
    visibleCount: rows.length,
    totalCount: latestByIntent.size,
  };
}

// Friendly aliases for consumers that describe the operation as a projection.
export const projectJudgmentHistory = aggregateJudgmentHistory;
export const deriveJudgmentHistory = aggregateJudgmentHistory;

function formatDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '日時未記録';
  try {
    return new Intl.DateTimeFormat('ja-JP', {
      timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(date);
  } catch {
    return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }
}

function referenceLabel(ref) {
  const label = text(ref?.label);
  const id = text(ref?.id ?? ref?.ref);
  if (!label || (id && label === id)) return '';
  return label;
}

/** The kind of a reference in words, from its recorded kind, usage or id prefix. */
function referenceKindLabel(ref) {
  for (const key of [text(ref?.kind).toLowerCase(), text(ref?.usage).toLowerCase(), text(ref?.layer).toLowerCase()]) {
    if (REFERENCE_KIND_LABELS[key]) return REFERENCE_KIND_LABELS[key];
  }
  const id = text(ref?.ref ?? ref?.id);
  const prefix = REFERENCE_ID_PREFIXES.find(([candidate]) => id.startsWith(candidate));
  return prefix ? REFERENCE_KIND_LABELS[prefix[1]] : 'その他の参照';
}

/** "哲学 2・目的 1" for references that only have an id. */
function referenceKindCounts(references) {
  const counts = new Map();
  for (const ref of references) {
    const kind = referenceKindLabel(ref);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts].map(([kind, count]) => `${kind} ${count}`).join('・');
}

function makeReferenceSummary(doc, references, labels = null) {
  if (references === null || references === undefined) return makeWorkspaceElement(doc, 'span', { className: 'bb-jh-unrecorded', text: '参照は記録されていません' });
  // Personal KG records are summarized by the owner badge only, never by name.
  // Past judgments read are not part of the frame and have no Graph name.
  const shown = references.filter((ref) => ![PERSONAL_KNOWLEDGE_KIND, JUDGMENT_HISTORY_KIND].includes(judgmentReferenceKind(ref)));
  if (!shown.length) {
    return makeWorkspaceElement(doc, 'span', {
      className: 'bb-jh-unrecorded',
      text: references.length ? '判断の枠組みは記録されていません' : '参照はありません',
    });
  }
  const labeled = [];
  const unlabeled = [];
  for (const ref of shown) {
    const name = referenceDisplayName(ref, labels);
    if (name.known) labeled.push(name.text);
    else unlabeled.push(ref);
  }
  const wrap = makeWorkspaceElement(doc, 'span', { className: 'bb-jh-reference-summary' });
  if (labeled.length) {
    wrap.append(makeWorkspaceElement(doc, 'strong', { text: labeled.slice(0, 2).join('、') }));
    if (labeled.length > 2) wrap.append(makeWorkspaceElement(doc, 'small', { text: `ほか${labeled.length - 2}件` }));
  }
  if (unlabeled.length) {
    wrap.append(makeWorkspaceElement(doc, labeled.length ? 'small' : 'strong', { text: referenceKindCounts(unlabeled) }));
  }
  return wrap;
}

// Only a state that asks the person for something is shown in the list.
// "resolved" and an unrecorded state are kept in the record details.
function judgmentStatusLabel(status) {
  const key = text(status);
  if (key === 'needs_clarification' || key === 'needs_classification' || key === 'needs_policy_resolution') return 'あなたの確認待ち';
  return '';
}

function judgmentStatusDetail(status) {
  const labels = {
    resolved: '進め方が決まった',
    needs_clarification: 'あなたの確認待ち',
    needs_classification: 'あなたの確認待ち',
    needs_policy_resolution: 'あなたの確認待ち',
  };
  return labels[text(status)] ?? null;
}

// A normal record whose judgment contract never resolved lists
// judgment.contract_unresolved in missing_fields. Its summary and reason are
// withheld on purpose, so the empty text names that cause instead of saying
// nothing was recorded. Records that carry a summary or reason are unchanged.
const JUDGMENT_CONTRACT_UNRESOLVED = 'judgment.contract_unresolved';

function judgmentContractUnresolved(missingFields) {
  return Array.isArray(missingFields) && missingFields.includes(JUDGMENT_CONTRACT_UNRESOLVED);
}

export function missingJudgmentSummaryText(missingFields) {
  return judgmentContractUnresolved(missingFields)
    ? '判断契約が確定しなかったため内容を表示できません'
    : '判断の内容は記録されていません';
}

export function missingJudgmentReasonText(missingFields) {
  return judgmentContractUnresolved(missingFields)
    ? '判断契約が確定しなかったため理由を表示できません。'
    : '理由は記録されていません。';
}

function makeDecisionSummary(doc, row) {
  if (row.mode === 'normal') {
    const summary = text(row.judgment?.summary);
    const wrap = makeWorkspaceElement(doc, 'span', { className: 'bb-jh-decision is-normal' });
    wrap.append(makeWorkspaceElement(doc, 'strong', { text: summary || missingJudgmentSummaryText(row.missingFields) }));
    wrap.append(makeOwnerJudgmentBadge(doc, row.references));
    return wrap;
  }
  const summary = text(row.proof?.decision?.summary);
  const wrap = makeWorkspaceElement(doc, 'span', { className: `bb-jh-decision${row.delegated ? ' is-delegated' : ''}` });
  wrap.append(makeWorkspaceElement(doc, 'strong', { text: summary || (row.proof?.interruption?.resolution === 'continued_without_human' ? '判断の内容は記録されていません' : '本人に確認') }));
  if (row.delegated) wrap.append(makeWorkspaceElement(doc, 'small', { text: 'Brainbaseが代わりに判断' }));
  else if (row.proof?.interruption?.resolution !== 'continued_without_human') wrap.append(makeWorkspaceElement(doc, 'small', { text: '本人に戻した判断' }));
  return wrap;
}

// docs/specs/judgment-history-frame-basis.md: the shared kind/usage values.
const FRAME_KINDS = Object.freeze(['philosophy', 'objective', 'model']);
const FRAME_KIND_LABELS = Object.freeze({ philosophy: '哲学', objective: '目的', model: '世界モデル' });
const FRAME_ROLE_LABELS = Object.freeze({
  constraint: '守る制約として使った',
  criterion: '照らした基準として使った',
  prediction: '置いた予測として使った',
});
const FRAME_ROLE_DETAIL_LABELS = Object.freeze({
  constraint: { satisfied: '守れた', violated: '反した', tension: 'ぶつかった' },
  criterion: { satisfied: '満たした', violated: '満たさない', tension: '一部ぶつかる' },
  prediction: { held: 'データで当たった', failed: 'データで外れた', unchecked: 'まだデータで確かめていない' },
});
const PERSONAL_KNOWLEDGE_KIND = 'personal_knowledge';
// Past judgments the turn read.  The writer records only that they were read
// (usage `consulted`), never that they were applied, so the screen says "read".
const JUDGMENT_HISTORY_KIND = 'judgment_history';

/** Kind of a selected reference: the recorded kind, or the Graph id prefix for older records. */
export function judgmentReferenceKind(reference) {
  const kind = text(reference?.kind);
  if (kind) return kind;
  const ref = text(reference?.ref ?? reference?.id);
  return REFERENCE_ID_PREFIXES.find(([prefix]) => ref.startsWith(prefix))?.[1] ?? null;
}

/** Parse the shared usage value; values from other writers stay unparsed. */
export function parseJudgmentFrameUsage(usage) {
  const [role, detail = null, ...rest] = text(usage).split(':');
  if (rest.length || !FRAME_ROLE_LABELS[role]) return null;
  if (detail !== null && !FRAME_ROLE_DETAIL_LABELS[role][detail]) return null;
  if (role === 'constraint' && detail === null) return null;
  return { role, detail };
}

/**
 * Group one judgment's references into the frame it used and whether the
 * owner's Personal KG entered it.  "Not used" is claimed only for a writer
 * that records usage; anything else stays "unrecorded" (P9).
 */
export function describeJudgmentBasis(references) {
  const groups = { philosophy: [], objective: [], model: [] };
  const others = [];
  const history = [];
  let personal = 0;
  let usageRecorded = false;
  for (const reference of Array.isArray(references) ? references : []) {
    const kind = judgmentReferenceKind(reference);
    if (kind === PERSONAL_KNOWLEDGE_KIND) {
      personal += 1;
      continue;
    }
    if (kind === JUDGMENT_HISTORY_KIND) {
      history.push(reference);
      continue;
    }
    const usage = parseJudgmentFrameUsage(reference?.usage);
    if (FRAME_KINDS.includes(kind)) {
      if (usage) usageRecorded = true;
      groups[kind].push({ reference, usage });
    } else {
      others.push(reference);
    }
  }
  const owner = personal > 0
    ? { state: 'applied', count: personal }
    : usageRecorded ? { state: 'not_applied', count: 0 } : { state: 'unrecorded', count: 0 };
  return { groups, others, history, owner, recorded: Array.isArray(references) };
}

const OWNER_JUDGMENT_BADGES = Object.freeze({
  applied: '本人の考えあり',
  not_applied: '本人の考えなし',
  unrecorded: '本人の考え：記録なし',
});

const REFERENCE_USAGE_LABELS = Object.freeze({ consulted: '読んだ' });

// "recorded" is the normal case and "unknown" means nobody checked; neither
// needs the person's attention, so only the two blocking states are shown.
const REFERENCE_AVAILABILITY_LABELS = Object.freeze({
  permission_denied: '開く権限がありません',
  unavailable: '本文はもう残っていません',
});
const REFERENCE_AVAILABILITY_DETAIL = Object.freeze({
  recorded: '開ける',
  permission_denied: '開く権限がない',
  unavailable: '本文がない',
  unknown: '開けるか確かめていない',
});

function appendReferenceList(doc, references) {
  if (references === null || references === undefined) return makeWorkspaceElement(doc, 'p', { className: 'bb-jh-unrecorded', text: '参照は記録されていません。' });
  if (!references.length) return makeWorkspaceElement(doc, 'p', { className: 'bb-jh-unrecorded', text: '参照はありません。' });
  const wrap = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-references' });
  const list = makeWorkspaceElement(doc, 'ul', { className: 'bb-jh-reference-list' });
  const bare = [];
  for (const ref of references) {
    const label = referenceLabel(ref);
    const application = ref.application && ref.application !== ref.label && ref.application !== label ? ref.application : '';
    const availability = REFERENCE_AVAILABILITY_LABELS[text(ref.availability)];
    if (!label && !application && !ref.why && !ref.usage && !availability) {
      bare.push(ref);
      continue;
    }
    const item = makeWorkspaceElement(doc, 'li');
    item.append(makeWorkspaceElement(doc, 'strong', { text: label || referenceKindLabel(ref) }));
    if (label) item.append(makeWorkspaceElement(doc, 'small', { text: referenceKindLabel(ref) }));
    if (application) item.append(makeWorkspaceElement(doc, 'span', { text: application }));
    if (availability) item.append(makeWorkspaceElement(doc, 'span', { className: 'bb-jh-reference-availability', text: availability }));
    if (ref.why) item.append(makeWorkspaceElement(doc, 'span', { text: `選んだ理由: ${ref.why}` }));
    if (ref.usage && !REFERENCE_KIND_LABELS[text(ref.usage)]) item.append(makeWorkspaceElement(doc, 'span', { text: `使い方: ${REFERENCE_USAGE_LABELS[text(ref.usage)] ?? ref.usage}` }));
    const alternateLabels = (ref.labels ?? []).filter((value) => value && value !== ref.label);
    if (alternateLabels.length) item.append(makeWorkspaceElement(doc, 'span', { text: `別名: ${alternateLabels.join('、')}` }));
    list.append(item);
  }
  if (list.children?.length) wrap.append(list);
  if (bare.length) {
    wrap.append(makeWorkspaceElement(doc, 'p', { className: 'bb-jh-reference-kinds', text: referenceKindCounts(bare) }));
  }
  return wrap;
}

/** Name for a frame reference, resolved by the host under the viewer's current permission. */
function referenceDisplayName(reference, labels) {
  const recorded = referenceLabel(reference);
  if (recorded) return { text: recorded, known: true };
  const entry = labels?.get?.(text(reference?.ref ?? reference?.id));
  if (entry?.status === 'found' && text(entry.label)) return { text: text(entry.label), known: true };
  if (entry?.status === 'loading') return { text: '名前を確認中', known: false };
  return { text: '名前を確かめられません', known: false };
}

function frameUsageText(usage) {
  if (!usage) return '使い方の記録なし';
  const detail = usage.detail ? FRAME_ROLE_DETAIL_LABELS[usage.role][usage.detail] : '';
  return detail ? `${FRAME_ROLE_LABELS[usage.role]}・${detail}` : FRAME_ROLE_LABELS[usage.role];
}

function referenceWhy(doc, reference) {
  const why = text(reference?.why);
  return why ? makeWorkspaceElement(doc, 'span', { className: 'bb-jh-basis-why', text: `選んだ理由：${why}` }) : null;
}

function appendJudgmentBasis(doc, references, labels) {
  const wrap = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-basis' });
  if (references === null || references === undefined) {
    wrap.append(makeWorkspaceElement(doc, 'p', { className: 'bb-jh-unrecorded', text: '判断の枠組み（哲学・目的・世界モデル）の記録はありません。使っていないとは限りません。' }));
    return wrap;
  }
  const basis = describeJudgmentBasis(references);
  for (const kind of FRAME_KINDS) {
    const section = makeWorkspaceElement(doc, 'section', { className: `bb-jh-basis-group is-${kind}` });
    section.append(makeWorkspaceElement(doc, 'h4', { text: FRAME_KIND_LABELS[kind] }));
    const entries = basis.groups[kind];
    if (!entries.length) {
      section.append(makeWorkspaceElement(doc, 'p', { className: 'bb-jh-unrecorded', text: 'この判断では記録されていません。' }));
    } else {
      const list = makeWorkspaceElement(doc, 'ul', { className: 'bb-jh-basis-list' });
      for (const { reference, usage } of entries) {
        const item = makeWorkspaceElement(doc, 'li');
        const name = referenceDisplayName(reference, labels);
        item.append(makeWorkspaceElement(doc, 'strong', { className: name.known ? '' : 'bb-jh-unrecorded', text: name.text }));
        item.append(makeWorkspaceElement(doc, 'span', {
          className: `bb-jh-basis-usage${usage ? ` is-${usage.role}${usage.detail ? ` is-${usage.detail}` : ''}` : ' is-unrecorded'}`,
          text: frameUsageText(usage),
        }));
        const why = referenceWhy(doc, reference);
        if (why) item.append(why);
        list.append(item);
      }
      section.append(list);
    }
    wrap.append(section);
  }
  if (basis.history.length) {
    const section = makeWorkspaceElement(doc, 'section', { className: 'bb-jh-basis-group is-history' });
    section.append(makeWorkspaceElement(doc, 'h4', { text: '読んだ過去判断' }));
    section.append(makeWorkspaceElement(doc, 'p', { text: `この判断の前に、過去の判断を${basis.history.length}件読みました。` }));
    section.append(makeWorkspaceElement(doc, 'p', { className: 'bb-jh-unrecorded', text: '読んだことだけを記録しています。この判断にどう使ったかは記録していません。' }));
    wrap.append(section);
  }
  if (basis.others.length) {
    const section = makeWorkspaceElement(doc, 'section', { className: 'bb-jh-basis-group is-other' });
    section.append(makeWorkspaceElement(doc, 'h4', { text: 'そのほかの参照' }));
    const list = makeWorkspaceElement(doc, 'ul', { className: 'bb-jh-basis-list' });
    for (const reference of basis.others) {
      const item = makeWorkspaceElement(doc, 'li');
      const name = referenceDisplayName(reference, labels);
      item.append(makeWorkspaceElement(doc, 'strong', { className: name.known ? '' : 'bb-jh-unrecorded', text: name.text }));
      item.append(makeWorkspaceElement(doc, 'small', { text: referenceKindLabel(reference) }));
      const why = referenceWhy(doc, reference);
      if (why) item.append(why);
      list.append(item);
    }
    section.append(list);
    wrap.append(section);
  }
  return wrap;
}

function personalMemoryExcerpt(value) {
  const body = String(value ?? '').replace(/\s+/gu, ' ').trim();
  return body.length > 60 ? `${body.slice(0, 60)}…` : body;
}

/**
 * The used memories the host resolved for this viewer: an opening and a link
 * to あなたの記憶.  Only the owner's host resolves them; without that, or when
 * the lookup failed, this stays the count only.
 */
function ownerMemoryLinks(doc, references, memories) {
  if (!(memories instanceof Map)) return null;
  const found = [];
  for (const reference of Array.isArray(references) ? references : []) {
    if (judgmentReferenceKind(reference) !== PERSONAL_KNOWLEDGE_KIND) continue;
    const entry = memories.get(text(reference?.ref));
    if (entry?.status === 'found') found.push(entry);
  }
  if (found.length === 0) return null;
  const list = makeWorkspaceElement(doc, 'ul', { className: 'bb-jh-owner-memories', attrs: { 'aria-label': '使った記憶' } });
  for (const entry of found) {
    const item = makeWorkspaceElement(doc, 'li');
    item.append(makeWorkspaceElement(doc, 'a', { text: entry.excerpt, attrs: { href: entry.href } }));
    list.append(item);
  }
  return list;
}

function appendOwnerJudgment(doc, references, memories = null) {
  const { owner } = describeJudgmentBasis(references);
  const wrap = makeWorkspaceElement(doc, 'div', { className: `bb-jh-owner is-${owner.state}` });
  if (owner.state === 'applied') {
    wrap.append(makeWorkspaceElement(doc, 'strong', { text: `あなたの判断の材料（個人KG）を${owner.count}件使いました。` }));
    const links = ownerMemoryLinks(doc, references, memories);
    if (links) {
      wrap.append(makeWorkspaceElement(doc, 'p', { text: 'この判断には、あなたの考えが入っています。使った記憶はあなたにだけ見えています。' }), links);
    } else {
      wrap.append(makeWorkspaceElement(doc, 'p', { text: 'この判断には、あなたの考えが入っています。個人KGの中身はここには出しません。' }));
    }
  } else if (owner.state === 'not_applied') {
    wrap.append(makeWorkspaceElement(doc, 'strong', { text: 'あなたの判断の材料（個人KG）は使っていません。' }));
    wrap.append(makeWorkspaceElement(doc, 'p', { text: 'Graphの哲学・目的・世界モデルと、AIの判断で進めました。' }));
  } else {
    wrap.append(makeWorkspaceElement(doc, 'strong', { text: '個人KGを使ったかどうかは記録されていません。' }));
    wrap.append(makeWorkspaceElement(doc, 'p', { className: 'bb-jh-unrecorded', text: 'この記録の書き手は使い方を残していません。使っていないとは限りません。' }));
  }
  return wrap;
}

function makeOwnerJudgmentBadge(doc, references) {
  const { owner } = describeJudgmentBasis(references);
  return makeWorkspaceElement(doc, 'span', {
    className: `bb-jh-owner-badge is-${owner.state}`,
    text: OWNER_JUDGMENT_BADGES[owner.state],
  });
}

function evidenceIdentifier(entry) {
  const direct = text(entry);
  if (direct) return direct;
  if (!isRecord(entry)) return '';
  const label = text(entry.label);
  const kind = text(entry.kind);
  const reference = text(entry.ref);
  const identity = [kind, reference].filter(Boolean).join(':');
  if (label && identity) return `${label}（${identity}）`;
  return label || identity;
}

function evidenceText(entry) {
  const status = isRecord(entry) && entry.status === 'verified' ? '確認済み' : '未確認';
  return `${evidenceIdentifier(entry) || '証拠の識別情報は未確認'}（${status}）`;
}

function appendSupplement(doc, proof) {
  const execution = isRecord(proof.execution) ? proof.execution : {};
  const outcome = isRecord(proof.outcome) ? proof.outcome : {};
  const evidence = Array.isArray(outcome.evidence_refs) ? outcome.evidence_refs.filter(Boolean).map(evidenceText).join('、') : '';
  return workspaceDefinition(doc, [
    ['実行', [text(execution.status) || '未記録', text(execution.summary)]],
    ['結果', [text(outcome.status) || '未記録', text(outcome.summary), evidence ? `証拠: ${evidence}` : '']],
    ['記録ID', proof.decision_attempt_id || null],
  ]);
}

function appendNormalAlternatives(doc, alternatives) {
  if (alternatives === null || alternatives === undefined) {
    return makeWorkspaceElement(doc, 'p', { className: 'bb-jh-unrecorded', text: '案は記録されていません。' });
  }
  if (!alternatives.length) return makeWorkspaceElement(doc, 'p', { className: 'bb-jh-unrecorded', text: '比べた案はありません。' });
  const list = makeWorkspaceElement(doc, 'ul', { className: 'bb-jh-alternative-list' });
  for (const alternative of alternatives) {
    const item = makeWorkspaceElement(doc, 'li');
    item.append(makeWorkspaceElement(doc, 'strong', { text: alternative.label || '案の名前は記録されていません' }));
    if (alternative.evaluation) item.append(makeWorkspaceElement(doc, 'span', { text: `評価: ${alternative.evaluation}` }));
    if (alternative.adoption) item.append(makeWorkspaceElement(doc, 'span', { text: alternative.adoption }));
    else if (alternative.adopted === true) item.append(makeWorkspaceElement(doc, 'span', { text: '採用した案' }));
    else if (alternative.adopted === false) item.append(makeWorkspaceElement(doc, 'span', { text: '採用しなかった案' }));
    else if (Object.prototype.hasOwnProperty.call(alternative, 'adopted')) item.append(makeWorkspaceElement(doc, 'span', { text: '採用したかは記録されていません' }));
    list.append(item);
  }
  return list;
}

function normalExecutionLabel(execution) {
  const status = text(execution?.status).toLowerCase();
  // `completed` also covers answer-only turns (final.completion_status === 'complete'),
  // so it must not claim that an external action was carried out.
  const labels = { pending: 'まだ実行していません', completed: '完了しました', failed: '実行に失敗しました', held: '保留しています', cancelled: '取り消しました' };
  return labels[status] ?? '実行したかは記録されていません';
}

function normalOutcomeLabel(record) {
  return outcomeConfirmed(record)
    ? '結果を確かめました'
    : 'まだ確かめていません。下の「この判断は良かったか」で記録できます。';
}

function appendNormalExecution(doc, record) {
  return workspaceDefinition(doc, [
    ['実行', [normalExecutionLabel(record.execution), text(record.execution?.result_summary)]],
    ['結果', normalOutcomeLabel(record)],
  ]);
}

function missingFieldLabels(missingFields) {
  if (!Array.isArray(missingFields)) return [];
  return [...new Set(missingFields.map((field) => MISSING_FIELD_LABELS[field] ?? field))];
}

function appendTextParts(doc, values) {
  const wrap = makeWorkspaceElement(doc, 'div');
  for (const value of values) {
    if (text(value)) wrap.append(makeWorkspaceElement(doc, 'p', { text: value }));
  }
  return wrap;
}

function normalFeedbackContentSummary(content) {
  if (!isRecord(content)) return '内容は記録されていません';
  return text(content.summary ?? content.result_summary ?? content.message ?? content.reason) || '内容は記録されていません';
}

function normalReferencePayload(record, event, applicabilityReason = '', eventRef = null) {
  const payload = {
    ref: `judgment-history:${record.recordId}`,
    record_id: record.recordId,
    why: text(applicabilityReason) || null,
  };
  if (event) {
    payload.event_ref = eventRef;
    payload.event_id = event.eventId;
    payload.kind = event.kind;
  }
  return payload;
}

function normalReferencePayloadText(record, event, applicabilityReason = '', eventRef = null) {
  return JSON.stringify(normalReferencePayload(record, event, applicabilityReason, eventRef), null, 2);
}

function appendNormalReferenceExport(doc, record, event, { onCopyReference } = {}) {
  const wrap = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-reference-export' });
  wrap.append(makeWorkspaceElement(doc, 'p', {
    text: event ? `${FEEDBACK_KIND_LABELS[event.kind] ?? event.kind}：${normalFeedbackContentSummary(event.content)}` : 'この判断そのもの',
  }));
  const reason = makeWorkspaceElement(doc, 'textarea', {
    className: 'bb-jh-applicability-reason',
    attrs: {
      rows: 2,
      'aria-label': `引き継ぐ理由${event ? `（${event.eventId}）` : ''}`,
      placeholder: '次の判断でこれを使う理由（任意）',
    },
  });
  reason.value = '';
  wrap.append(makeWorkspaceElement(doc, 'label', { text: '引き継ぐ理由' }), reason);
  const preview = makeWorkspaceElement(doc, 'pre', {
    className: 'bb-jh-reference-payload',
    text: normalReferencePayloadText(record, event),
  });
  const status = makeWorkspaceElement(doc, 'span', { className: 'bb-jh-copy-status', text: '' });
  wrap.append(preview, workspaceButton(doc, {
    text: 'AIへ渡す参照をコピー',
    variant: 'quiet',
    attrs: { 'data-action': 'copy-judgment-reference' },
    onClick: () => {
      if (typeof onCopyReference === 'function') onCopyReference({ record, event, reason, preview, status });
      else status.textContent = '上の内容を選んでコピーできます。';
    },
  }), status);
  return wrap;
}

function appendNormalFeedbackEvents(doc, record) {
  const events = Array.isArray(record.feedbackEvents) ? record.feedbackEvents : [];
  if (!events.length) return null;
  const list = makeWorkspaceElement(doc, 'ul', { className: 'bb-jh-feedback-events' });
  for (const event of events) {
    const item = makeWorkspaceElement(doc, 'li', { className: `bb-jh-feedback-event is-${event.kind}` });
    item.append(makeWorkspaceElement(doc, 'strong', { text: FEEDBACK_KIND_LABELS[event.kind] ?? event.kind }));
    item.append(makeWorkspaceElement(doc, 'p', { text: normalFeedbackContentSummary(event.content) }));
    list.append(item);
  }
  return list;
}

function feedbackStatusText(draft) {
  if (!draft) return '';
  if (draft.phase === 'submitting') return '記録しています…';
  if (['readback', 'reconciling_unknown'].includes(draft.phase)) return '記録できたか確かめています…';
  if (draft.phase === 'saved') return '記録しました。';
  if (draft.phase === 'unavailable') return `記録できませんでした。${draft.status || '記録先に接続できません。'}`;
  if (draft.phase === 'unconfirmed') return `送りましたが、記録できたかを確かめられませんでした。${draft.status || ''}再読み込みして確かめてください。`;
  if (draft.phase === 'error') return draft.status || '記録できませんでした。';
  return draft.status || '';
}

function feedbackAnswer(value) {
  return FEEDBACK_ANSWERS.find((answer) => answer.value === value) ?? null;
}

function appendNormalFeedbackComposer(doc, record, {
  detailReady = false,
  detailPhase = 'idle',
  draft,
  onAnswerChange,
  onSummaryChange,
  onSubmitFeedback,
} = {}) {
  const wrap = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-feedback-composer' });
  if (!detailReady) {
    const message = detailPhase === 'stale_error'
      ? '最新の記録を取得できませんでした。前回取得した記録を表示しています。'
      : ['loading', 'revalidating'].includes(detailPhase)
        ? 'この判断の記録を読み込んでいます…'
      : 'この判断の記録を読み込めないため、いまは記録できません。再読み込みしてください。';
    wrap.append(makeWorkspaceElement(doc, 'p', { className: 'bb-jh-unrecorded', text: message }));
    return wrap;
  }
  const phase = draft?.phase ?? 'idle';
  const busy = ['submitting', 'readback', 'reconciling_unknown'].includes(phase);
  const saved = phase === 'saved';
  const selected = feedbackAnswer(draft?.answer);
  const answers = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-feedback-answers', attrs: { role: 'group', 'aria-label': 'この判断は良かったか' } });
  for (const answer of FEEDBACK_ANSWERS) {
    const active = answer.value === selected?.value;
    answers.append(workspaceButton(doc, {
      text: answer.label,
      variant: active ? 'primary' : 'quiet',
      disabled: busy || saved,
      attrs: { 'data-answer': answer.value, 'aria-pressed': active ? 'true' : 'false' },
      onClick: () => onAnswerChange?.(answer.value),
    }));
  }
  const summary = makeWorkspaceElement(doc, 'textarea', {
    className: 'bb-jh-feedback-content',
    attrs: {
      rows: 3,
      'aria-label': '判断へのひとこと',
      placeholder: selected?.placeholder ?? '気づいたことを書いてください（任意）',
    },
  });
  summary.value = draft?.summary ?? '';
  if (busy || saved) summary.setAttribute('disabled', '');
  summary.addEventListener('input', (event) => onSummaryChange?.(event?.target?.value ?? summary.value));
  const button = workspaceButton(doc, {
    text: saved ? '記録しました' : '記録する',
    variant: 'primary',
    disabled: busy || saved,
    attrs: { 'data-action': 'submit-judgment-feedback' },
    onClick: () => onSubmitFeedback?.({ summary }),
  });
  const status = makeWorkspaceElement(doc, 'p', {
    className: `bb-jh-feedback-status is-${phase}`,
    text: feedbackStatusText(draft),
    attrs: { role: phase === 'error' || phase === 'unavailable' ? 'alert' : 'status' },
  });
  wrap.append(answers, summary, button, status);
  return wrap;
}

/** Ids of the references, with kind and whether they can be opened, for the record details. */
function referenceIdList(doc, references) {
  if (!Array.isArray(references) || !references.length) return null;
  const list = makeWorkspaceElement(doc, 'ul', { className: 'bb-jh-id-list' });
  for (const ref of references) {
    const id = text(ref.ref ?? ref.id);
    // Personal KG records are shown only as "used" and a count, never by id.
    if (!id || judgmentReferenceKind(ref) === PERSONAL_KNOWLEDGE_KIND) continue;
    const availability = REFERENCE_AVAILABILITY_DETAIL[text(ref.availability)] ?? REFERENCE_AVAILABILITY_DETAIL.unknown;
    const version = text(ref.version) ? `・版 ${text(ref.version)}` : '';
    list.append(makeWorkspaceElement(doc, 'li', { text: `${id}（${referenceKindLabel(ref)}${version}・${availability}）` }));
  }
  return list.children?.length ? list : null;
}

function appendNormalRecordDetails(doc, record, { onCopyReference, open = false, onToggle } = {}) {
  const details = makeWorkspaceElement(doc, 'details', { className: 'bb-jh-record-details' });
  details.open = open === true;
  if (typeof onToggle === 'function') details.addEventListener('toggle', () => onToggle(details.open));
  details.append(makeWorkspaceElement(doc, 'summary', { text: '記録の詳細' }));
  const referenceIds = referenceIdList(doc, record.selectedReferences);
  const events = Array.isArray(record.feedbackEvents) ? record.feedbackEvents : [];
  const eventIds = events.length ? makeWorkspaceElement(doc, 'ul', { className: 'bb-jh-id-list' }) : null;
  for (const event of events) {
    eventIds.append(makeWorkspaceElement(doc, 'li', { text: `${FEEDBACK_KIND_LABELS[event.kind] ?? event.kind}: ${event.eventId}` }));
  }
  const missing = missingFieldLabels(record.missingFields);
  details.append(workspaceDefinition(doc, [
    ['記録ID', record.recordId],
    ['会話のID', record.turnRef || '記録されていません'],
    ['判断の状態', judgmentStatusDetail(record.judgment?.status) ?? '記録されていません'],
    ['参照のID', referenceIds ?? 'ありません'],
    ['追記のID', eventIds ?? 'まだありません'],
    ['記録されていない項目', missing.length ? `${missing.join('、')}（判断したAIが書き残していない項目です）` : 'ありません'],
  ]));
  const handoff = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-handoff' });
  handoff.append(makeWorkspaceElement(doc, 'h4', { text: '次の判断に引き継ぐ' }));
  handoff.append(appendNormalReferenceExport(doc, record, null, { onCopyReference }));
  for (const event of events) handoff.append(appendNormalReferenceExport(doc, record, event, { onCopyReference }));
  details.append(handoff);
  return details;
}

const RETRACT_ERROR_TEXT = '撤回できませんでした。記録はそのまま残っています。時間をおいてもう一度お試しください。';

/**
 * Owner-only logical retraction of one record. Drawn only when the host
 * injects onRetractRecord (and canRetractRecord allows the record); without
 * the port the detail stays exactly as before.
 */
function appendNormalRetraction(doc, retract) {
  const wrap = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-retract' });
  const phase = retract?.phase ?? 'idle';
  if (phase === 'idle') {
    wrap.append(workspaceButton(doc, {
      text: 'この記録を撤回（履歴から非表示にする）',
      variant: 'quiet',
      attrs: { 'data-action': 'retract-judgment-record' },
      onClick: () => retract.onOpen?.(),
    }));
    return wrap;
  }
  const busy = phase === 'submitting';
  const titleId = `bb-jh-retract-title-${text(retract.recordId).replace(/[^A-Za-z0-9_-]/gu, '_')}`;
  const confirm = makeWorkspaceElement(doc, 'section', {
    className: 'bb-jh-retract-confirm',
    attrs: { role: 'alertdialog', 'aria-modal': 'false', 'aria-labelledby': titleId },
  });
  confirm.append(makeWorkspaceElement(doc, 'h4', { text: 'この記録を撤回しますか', attrs: { id: titleId } }));
  confirm.append(makeWorkspaceElement(doc, 'p', {
    className: 'bb-jh-retract-note',
    text: '撤回すると、この判断は判断の履歴に表示されなくなります。記録そのものは消さずに残し、撤回したことも記録します（論理撤回）。完全に削除するものではありません。',
  }));
  const reason = makeWorkspaceElement(doc, 'textarea', {
    className: 'bb-jh-retract-reason',
    attrs: { rows: 2, 'aria-label': '撤回の理由（任意）', placeholder: '例: テストで記録したため（任意）' },
  });
  reason.value = retract.reason ?? '';
  if (busy) reason.setAttribute('disabled', '');
  reason.addEventListener('input', (event) => retract.onReasonChange?.(event?.target?.value ?? reason.value));
  const actions = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-retract-actions' });
  actions.append(
    workspaceButton(doc, {
      text: busy ? '撤回しています…' : '撤回する',
      variant: 'primary',
      disabled: busy,
      attrs: { 'data-action': 'confirm-retract-judgment-record' },
      onClick: () => retract.onConfirm?.({ reason }),
    }),
    workspaceButton(doc, {
      text: 'やめる',
      variant: 'quiet',
      disabled: busy,
      attrs: { 'data-action': 'cancel-retract-judgment-record' },
      onClick: () => retract.onCancel?.(),
    }),
  );
  confirm.append(reason, actions);
  if (phase === 'error') {
    confirm.append(makeWorkspaceElement(doc, 'p', {
      className: 'bb-jh-retract-status is-error',
      text: RETRACT_ERROR_TEXT,
      attrs: { role: 'alert' },
    }));
  }
  wrap.append(confirm);
  return wrap;
}

function renderNormalRail(doc, rail, row, detail, onClose, options = {}) {
  if (!rail) return;
  rail.replaceChildren();
  // The home row keeps the canonical raw record so the selected references
  // remain readable while the detail request is pending or unavailable.
  // Once the detail readback succeeds, its normalized record takes priority.
  const homeRecord = row?.mode === 'normal' ? normalizeNormalRecord(row.record) : null;
  const record = detail ?? homeRecord ?? row;
  rail.append(workspaceRailHead(doc, {
    kicker: `${NORMAL_ENTRYPOINT_LABELS[record.entrypoint] ?? NORMAL_ENTRYPOINT_LABELS.unknown}の判断`,
    title: text(record.judgment?.summary) || missingJudgmentSummaryText(record.missingFields),
    sub: formatDate(record.recordedAt),
  }));
  if (typeof onClose === 'function') {
    rail.append(workspaceButton(doc, {
      text: '詳細を閉じる',
      variant: 'quiet',
      onClick: onClose,
      attrs: { 'aria-label': '判断の詳細を閉じる' },
    }));
  }
  rail.append(workspaceRailBlock(doc, {
    title: '判断の根拠',
    className: 'bb-jh-basis-block',
    content: appendJudgmentBasis(doc, record.selectedReferences, options.labels),
  }));
  rail.append(workspaceRailBlock(doc, {
    title: '本人の考え',
    content: appendOwnerJudgment(doc, record.selectedReferences, options.personalMemories),
  }));
  rail.append(workspaceRailBlock(doc, {
    title: '判断の理由',
    content: appendTextParts(doc, [text(record.judgment?.reason) || missingJudgmentReasonText(record.missingFields)]),
  }));
  rail.append(workspaceRailBlock(doc, {
    title: '比べた案',
    content: appendNormalAlternatives(doc, record.alternatives),
  }));
  rail.append(workspaceRailBlock(doc, {
    title: '実行と結果',
    content: appendNormalExecution(doc, record),
  }));
  const feedback = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-feedback' });
  const events = appendNormalFeedbackEvents(doc, record);
  if (events) feedback.append(events);
  feedback.append(appendNormalFeedbackComposer(doc, record, options));
  rail.append(workspaceRailBlock(doc, { title: 'この判断は良かったか', content: feedback }));
  const scope = workspaceDefinition(doc, [
    ['プロジェクト', record.projectCode],
  ]);
  const range = makeWorkspaceElement(doc, 'div');
  range.append(scope, appendNormalRecordDetails(doc, record, {
    onCopyReference: options.onCopyReference,
    open: options.recordDetailsOpen,
    onToggle: options.onRecordDetailsToggle,
  }));
  rail.append(workspaceRailBlock(doc, { title: '記録の範囲', content: range }));
  if (options.retract) {
    rail.append(workspaceRailBlock(doc, {
      title: '記録の撤回',
      className: 'bb-jh-retract-block',
      content: appendNormalRetraction(doc, options.retract),
    }));
  }
}

function renderRail(doc, rail, row, detail, onClose, options = {}) {
  if (!rail) return;
  rail.replaceChildren();
  if (!row) {
    rail.append(workspaceDetailEmpty(doc, {
      mark: '↗',
      title: '履歴を選択',
      text: options.loading
        ? '行を選ぶと、使った参照と行った判断を確認できます。読み込み中の行も、届いたものから選べます。'
        : '行を選ぶと、使った参照と行った判断を確認できます。',
    }));
    return;
  }
  if (row.mode === 'normal') {
    renderNormalRail(doc, rail, row, detail, onClose, options);
    return;
  }
  const proof = row.proof;
  rail.append(workspaceRailHead(doc, {
    kicker: row.delegated ? 'Brainbaseの判断' : '判断履歴',
    title: text(proof.decision?.summary) || (row.delegated ? '判断内容未記録' : '本人に確認'),
    sub: formatDate(row.recordedAt),
  }));
  if (typeof onClose === 'function') {
    rail.append(workspaceButton(doc, {
      text: '詳細を閉じる',
      variant: 'quiet',
      onClick: onClose,
      attrs: { 'aria-label': '判断の詳細を閉じる' },
    }));
  }
  const references = makeWorkspaceElement(doc, 'div');
  references.append(appendReferenceList(doc, row.references));
  const ids = referenceIdList(doc, row.references);
  if (ids) {
    const details = makeWorkspaceElement(doc, 'details', { className: 'bb-jh-record-details' });
    details.append(makeWorkspaceElement(doc, 'summary', { text: '記録の詳細' }), workspaceDefinition(doc, [['参照のID', ids]]));
    references.append(details);
  }
  rail.append(workspaceRailBlock(doc, { title: '使った参照', content: references }));
  rail.append(workspaceRailBlock(doc, {
    title: '行った判断',
    content: appendTextParts(doc, [
      text(proof.decision?.summary) || '判断内容は未記録です。',
      row.delegated ? 'この判断は本人に戻さず進めました。' : 'この判断は本人に戻しています。',
    ]),
  }));
  rail.append(workspaceRailBlock(doc, { title: '実行と結果', content: appendSupplement(doc, proof) }));
}

function safeDocument(explicit) {
  const doc = explicit ?? (typeof document === 'undefined' ? null : document);
  if (!doc || typeof doc.createElement !== 'function') throw new Error('document_unavailable');
  return doc;
}

const RESPONSE_ERROR_CODES = new Set([
  'response_not_object', 'records_missing', 'sections_missing', 'unsupported_status',
  'coverage_incomplete', 'record_rejected', 'record_invalid',
]);

function publicErrorText(error) {
  const code = text(error);
  if (!code) return '';
  if (RESPONSE_ERROR_CODES.has(code)) return '応答を読み取れませんでした';
  return '';
}

function sourceDetail(doc, home) {
  const details = makeWorkspaceElement(doc, 'details', { className: 'bb-jh-source-detail' });
  details.append(makeWorkspaceElement(doc, 'summary', { text: '取得元の詳細' }));
  const body = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-source-detail-body' });
  const storage = home?.coverage?.storage;
  if (storage) body.append(makeWorkspaceElement(doc, 'p', { text: `保存先: ${normalStorageLabel(storage)}` }));
  const sources = Array.isArray(home?.coverage?.sources) ? home.coverage.sources : [];
  for (const source of sources) {
    if (!source?.reason) continue;
    body.append(makeWorkspaceElement(doc, 'p', { text: `理由コード: ${source.reason}` }));
  }
  if (home?.coverage?.reason && !sources.some((source) => source?.reason === home.coverage.reason)) {
    body.append(makeWorkspaceElement(doc, 'p', { text: `理由コード: ${home.coverage.reason}` }));
  }
  const rejected = home?.coverage?.rejected;
  if (Number.isInteger(rejected) && rejected > 0) {
    body.append(makeWorkspaceElement(doc, 'p', { text: `読めなかった件数: ${rejected}` }));
  }
  if (text(home?.coverage?.reason) === 'journal_scan_capped') {
    body.append(makeWorkspaceElement(doc, 'p', { text: '記録が多いため、新しい順に上限まで読みました。古い判断が抜けている可能性があります。' }));
  }
  details.append(body);
  return details;
}

function sourceChips(doc, sources) {
  const wrap = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-banner-sources' });
  for (const source of sources) wrap.append(makeWorkspaceElement(doc, 'span', { text: sourceChipText(source) }));
  return wrap;
}

function historyBanner(doc, { label, tone, role, sources, home, note, reload }) {
  const banner = workspaceErrorCard(doc, {
    title: label,
    tone,
    message: note || '取得できた記録だけを表示しています。全体の取得状態は通知の詳細で確認できます。',
  });
  banner.className += ` bb-jh-banner is-${tone}`;
  banner.setAttribute('role', role ?? 'status');
  const details = findFirst(banner, node => node.tagName === 'DETAILS');
  if (sources?.length) details.append(sourceChips(doc, sources));
  if (home) details.append(sourceDetail(doc, home));
  if (reload) banner.append(reload);
  return banner;
}

function statusNotice(doc, phase, error, home, onRetry, { loading = false, slow = false, arrived = null } = {}) {
  const reload = workspaceButton(doc, { text: '再読み込み', variant: 'quiet', onClick: onRetry, attrs: { 'data-action': 'reload' } });
  if (phase === 'stale_error') {
    return historyBanner(doc, {
      label: '前回取得した記録を表示中', tone: 'warning', role: 'alert',
      note: '最新の判断履歴を取得できませんでした。', home, reload,
    });
  }
  if ((phase === 'error' && home?.status !== 'unavailable') || home?.status === 'error' || home?.status === 'invalid') {
    const detail = publicErrorText(error);
    return historyBanner(doc, {
      label: '取得できません',
      tone: 'danger',
      role: 'alert',
      note: `判断履歴を取得できませんでした。データが0件とは確認できていません。${detail ? ` ${detail}` : ''}`,
      home: error ? { coverage: { reason: text(error) } } : home,
      reload,
    });
  }
  if (home?.status === 'unavailable') {
    return historyBanner(doc, {
      label: '取得できません',
      tone: 'danger',
      role: 'alert',
      sources: home.coverage?.sources,
      home,
      note: '判断の記録に接続できません。データが0件とは確認できていません。',
      reload,
    });
  }
  if (loading) return null;
  if (home?.status === 'partial') {
    return historyBanner(doc, {
      label: '一部の記録だけを表示中',
      tone: 'warning',
      role: 'status',
      sources: home.coverage?.sources,
      home,
    });
  }
  return null;
}

function periodButtons(doc, selected, onSelect) {
  const wrap = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-periods', attrs: { role: 'group', 'aria-label': '期間' } });
  for (const period of [PERIODS.past30days, PERIODS.week, PERIODS.all]) {
    wrap.append(workspaceButton(doc, {
      text: PERIOD_LABELS[period],
      variant: period === selected ? 'primary' : 'quiet',
      onClick: () => onSelect(period),
      attrs: { 'aria-pressed': period === selected ? 'true' : 'false', 'data-period': period },
    }));
  }
  return wrap;
}

function createSearch(doc, value, onInput) {
  const label = makeWorkspaceElement(doc, 'label', { className: 'bb-jh-search' });
  label.append(makeWorkspaceElement(doc, 'span', { text: '参照・判断を検索' }));
  const input = makeWorkspaceElement(doc, 'input', {
    attrs: { type: 'search', value, placeholder: '参照・判断を検索', 'aria-label': '参照・判断を検索' },
  });
  input.value = value;
  input.addEventListener('input', (event) => onInput(event?.target?.value ?? input.value ?? ''));
  label.append(input);
  return label;
}

function normalStorageLabel(storage) {
  if (storage === 'local') return 'この端末';
  if (storage === 'server') return '組織のサーバー';
  return '接続先不明';
}

function normalReasonLabel(reason) {
  const labels = {
    journal_scan_capped: '読み込み上限まで',
    source_not_connected: '未接続',
    unconnected: '未接続',
    mana_not_connected: '未接続',
    company_os_native_source_not_connected: '実行履歴は未接続',
    journal_unavailable: '判断の記録が見つかりません',
    journal_unreadable: '判断の記録を読み取れません',
    some_journal_records_unreadable: '一部の記録を読み取れません',
    project_scope_unverified: 'プロジェクトの範囲を確かめられていません',
    project_scope_forbidden: 'このプロジェクトを見る権限がありません',
    journal_not_directory: '記録の保存場所が正しくありません',
    journal_symlink_rejected: '記録の保存場所が正しくありません',
    permission_denied: '見る権限がありません',
    judgment_history_partial: '一部だけ取得',
    judgment_history_unavailable: '取得できません',
    judgment_journal_unavailable: '判断の記録に接続できません',
  };
  if (!reason) return '';
  return labels[reason] ?? '理由を確かめられません';
}

function normalSourceStatusLabel(status) {
  const labels = {
    available: '取得済み',
    partial: '一部',
    unavailable: '未接続',
  };
  return labels[status] ?? '未確認';
}

function sourceChipText(source) {
  const name = NORMAL_ENTRYPOINT_LABELS[normalEntrypoint(source.entrypoint)] ?? NORMAL_ENTRYPOINT_LABELS.unknown;
  if (source?.status === 'pending' || source?.status === 'loading') return `${name}：確認中…`;
  if (Number.isInteger(source?.retrieved)) return `${name}：${source.retrieved}件まで届きました`;
  const statusLabel = normalSourceStatusLabel(source.status);
  const reasonLabel = source.reason ? normalReasonLabel(source.reason) : '';
  const reason = reasonLabel && reasonLabel !== statusLabel ? `（${reasonLabel}）` : '';
  return `${name}：${statusLabel}${reason}`;
}

function createFilterCombobox(doc, { key, label, value, options, onChange, searchPlaceholder }) {
  const wrap = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-filter' });
  wrap.append(makeWorkspaceElement(doc, 'span', { text: label }));
  const combobox = workspaceCombobox(doc, {
    label,
    value: value ?? '',
    options: [{ value: '', label: 'すべて' }, ...options],
    searchPlaceholder,
    onChange: (next) => onChange(next ?? ''),
  });
  // A stable mark lets a redraw return focus to the same filter, whose
  // accessible name changes with the chosen value.
  combobox.trigger.setAttribute('data-filter', key);
  wrap.append(combobox.root);
  return { root: wrap, combobox };
}

function normalFilterControls(doc, home, state, onChange) {
  const filters = home?.filters ?? {};
  const projects = [...(filters.projects ?? [])];
  const knownProjects = (home?.records ?? []).map((record) => record.projectCode).filter(Boolean);
  for (const project of knownProjects) {
    if (!projects.some((option) => option.value === project)) projects.push({ value: project, label: project });
  }
  const sources = Array.isArray(home?.coverage?.sources) ? home.coverage.sources : [];
  const unconnected = new Set(sources.filter((source) => source.status === 'unavailable').map((source) => normalEntrypoint(source.entrypoint)));
  const entrypoints = [...(filters.entrypoints ?? [])];
  const knownEntrypoints = (home?.records ?? []).map((record) => record.entrypoint).filter(Boolean);
  for (const entrypoint of [...NORMAL_ENTRYPOINTS, ...knownEntrypoints]) {
    if (!entrypoints.some((option) => option.value === entrypoint)) {
      entrypoints.push({ value: entrypoint, label: NORMAL_ENTRYPOINT_LABELS[entrypoint] ?? entrypoint });
    }
  }
  const entrypointOptions = entrypoints.map((option) => ({
    ...option,
    label: NORMAL_ENTRYPOINT_FILTER_LABELS[option.value] ?? NORMAL_ENTRYPOINT_LABELS[option.value] ?? option.label,
    hint: unconnected.has(option.value) ? 'まだつながっていません' : '',
  }));
  const wrap = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-normal-filters', attrs: { 'aria-label': '絞り込み' } });
  const project = createFilterCombobox(doc, {
    key: 'project',
    label: 'プロジェクト',
    value: state.project,
    options: projects,
    searchPlaceholder: 'プロジェクトを探す',
    onChange: (next) => onChange({ project: next || null }),
  });
  const entrypoint = createFilterCombobox(doc, {
    key: 'entrypoint',
    label: '判断したAI',
    value: state.entrypoint,
    options: entrypointOptions,
    onChange: (next) => onChange({ entrypoint: next || null }),
  });
  wrap.append(project.root, entrypoint.root);
  return { root: wrap, comboboxes: [project.combobox, entrypoint.combobox] };
}

function paginationControls(doc, aggregate, onNext) {
  if (aggregate?.mode !== 'normal') return null;
  const pagination = aggregate?.pagination;
  const total = aggregate?.totalCount;
  if (!pagination?.hasNext && total === null) return null;
  const wrap = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-pagination' });
  const count = total === null ? '同じ範囲の件数は未確認' : `${aggregate.query ? '検索前の全件数' : '同じ範囲の件数'}: ${total}件`;
  wrap.append(makeWorkspaceElement(doc, 'span', { className: 'bb-jh-pagination-count', text: count }));
  if (pagination?.hasNext) {
    wrap.append(workspaceButton(doc, { text: '次のページ', variant: 'quiet', onClick: onNext, attrs: { 'data-action': 'next-page' } }));
  }
  return wrap;
}

function makeEntrypointStatus(doc, row) {
  const wrap = makeWorkspaceElement(doc, 'span', { className: 'bb-jh-entrypoint' });
  if (row.mode !== 'normal') {
    wrap.append(makeWorkspaceElement(doc, 'strong', { text: row.delegated ? 'Brainbase' : '本人' }));
    return wrap;
  }
  wrap.append(makeWorkspaceElement(doc, 'strong', { text: NORMAL_ENTRYPOINT_LABELS[row.entrypoint] ?? NORMAL_ENTRYPOINT_LABELS.unknown }));
  const status = judgmentStatusLabel(row.judgment?.status);
  if (status) wrap.append(makeWorkspaceElement(doc, 'small', { className: 'bb-jh-waiting', text: status }));
  return wrap;
}

// Have any rows arrived in the raw payload, regardless of the active
// period/query filter?  Used only while loading to decide the full-screen stage.
function hasArrivedRows(arrived) {
  if (!arrived) return false;
  const list = arrived.mode === 'normal' ? arrived.records : arrived.items;
  return Array.isArray(list) && list.length > 0;
}

function loadingLine(doc) {
  return makeWorkspaceElement(doc, 'p', {
    className: 'bb-jh-summary bb-jh-loading',
    text: '判断の履歴を読み込んでいます…',
    attrs: { role: 'status', 'aria-live': 'polite' },
  });
}

function summaryLine(doc, aggregate, { loading = false, retrievedCount } = {}) {
  const retrieved = retrievedCount ?? aggregate?.retrievedCount ?? aggregate?.rows?.length ?? 0;
  const normal = aggregate?.mode === 'normal';
  const complete = normal
    ? aggregate?.totalCount !== null && Number.isInteger(aggregate?.totalCount)
    : aggregate?.status === 'available';
  if (loading && retrieved === 0) return loadingLine(doc);
  const visible = aggregate?.rows?.length ?? 0;
  const line = makeWorkspaceElement(doc, 'p', { className: 'bb-jh-summary', attrs: { 'aria-live': 'polite' } });
  const total = complete ? `${aggregate.totalCount}件${aggregate.query ? '（検索前）' : ''}` : '未確認';
  line.append(makeWorkspaceElement(doc, 'span', {
    text: `取得済み ${retrieved}件 · 条件一致 ${visible}件${aggregate.query && normal ? '（取得済みの範囲）' : ''} · 表示 ${visible ? `1–${visible}` : '0'}件 · 総数 ${total}`,
  }));
  if (loading) {
    line.append(makeWorkspaceElement(doc, 'span', { text: ' 届きました（続きを読み込んでいます…）' }));
    return line;
  }
  const references = aggregate?.stats?.referenceCount ?? aggregate?.stats?.references;
  const confirmed = aggregate?.stats?.confirmedOutcomes ?? aggregate?.stats?.outcomes;
  line.append(makeWorkspaceElement(doc, 'span', { text: '　・　使った参照 ' }));
  line.append(makeWorkspaceElement(doc, Number.isInteger(references) ? 'strong' : 'span', { text: Number.isInteger(references) ? `${references}件` : '数えられません' }));
  if (aggregate?.mode !== 'normal') return line;
  line.append(makeWorkspaceElement(doc, 'span', { text: '　・　結果を確かめた判断 ' }));
  line.append(makeWorkspaceElement(doc, Number.isInteger(confirmed) ? 'strong' : 'span', { text: Number.isInteger(confirmed) ? `${confirmed}件` : '数えられません' }));
  return line;
}

function formatCheckedAt(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('ja-JP', {
      timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(date);
  } catch {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }
}

/**
 * A normal-mode row whose judgment summary is empty (null or blank) records a
 * turn that only read references. It stays in the audit record, but the screen
 * keeps it out of the main judgment list so real judgments are not buried
 * (BB-130 item 2). Legacy proof rows keep their own fallbacks.
 */
export function isUnsummarizedJudgmentRow(row) {
  return row?.mode === 'normal' && !text(row.judgment?.summary);
}

/** Split rows into the main judgment list and the unsummarized diagnostics. */
export function partitionJudgmentHistoryRows(rows) {
  const main = [];
  const diagnostics = [];
  for (const row of Array.isArray(rows) ? rows : []) (isUnsummarizedJudgmentRow(row) ? diagnostics : main).push(row);
  return { main, diagnostics };
}

function makeRows(doc, rows, selectedKey, onSelect, labels = null) {
  return rows.map((row) => ({
    key: row.key,
    label: `${formatDate(row.recordedAt)} ${row.mode === 'normal' ? text(row.judgment?.summary) || '判断履歴' : text(row.proof?.decision?.summary) || '判断履歴'}`,
    selected: row.key === selectedKey,
    className: `bb-jh-row${row.mode === 'normal' ? ' is-normal' : row.delegated ? ' is-delegated' : ' is-returned'}`,
    onSelect,
    cells: [
      makeWorkspaceElement(doc, 'span', { className: 'bb-jh-date', text: formatDate(row.recordedAt) }),
      makeDecisionSummary(doc, row),
      makeReferenceSummary(doc, row.references, row.mode === 'normal' ? labels : null),
      makeEntrypointStatus(doc, row),
    ],
  }));
}

/**
 * Write modes of the judgment history screen (INV-5). Appending feedback to the
 * judgment journal has no restore operation, so it is confirmed_only: nothing is
 * shown as saved until the canonical record reads it back.
 * @type {Readonly<{ feedback: 'confirmed_only' }>}
 */
export const JUDGMENT_HISTORY_WRITE_MODES = Object.freeze({ feedback: 'confirmed_only' });

/**
 * The write intent for one feedback append. The journal keeps every appended
 * event and offers no restore, so the action is irreversible and always
 * confirmed_only; a requested mode or overlay is ignored (INV-5).
 * @param {{
 *   eventId: string,
 *   submit: (request: { headers: Readonly<Record<string, string>>, signal: AbortSignal }) => Promise<{ status: number }>,
 *   lookup: (request: { retry: boolean }) => Promise<{ outcome: 'confirmed' | 'rejected' | 'unknown' }>,
 *   mode?: 'confirmed_only',
 * }} options
 */
export function createJudgmentFeedbackAction({ eventId, submit, lookup }) {
  return createOptimisticAction({
    mode: JUDGMENT_HISTORY_WRITE_MODES.feedback,
    irreversible: true,
    submit,
    lookup,
    idempotencyKey: eventId,
  });
}

// surfaceScopeKey() joins the scope with ':' and rejects components containing it.
// Escape '%' and ':' so any host identifier maps to one colon-free component;
// identifiers without them, such as UUIDs, are passed through unchanged.
function surfaceScopeComponent(value) {
  return String(value).replace(/%/gu, '%25').replace(/:/gu, '%3A');
}

/**
 * The surface scope of a host scope, or null when signed out. A host that
 * invalidates the judgment history screen from elsewhere uses the same key.
 */
export function judgmentHistorySurfaceScope(scope) {
  if (!scope?.personId || scope.sessionEpoch == null || scope.sessionEpoch === '') return null;
  return {
    orgId: scope.orgId ? surfaceScopeComponent(scope.orgId) : null,
    personId: surfaceScopeComponent(scope.personId),
    sessionEpoch: surfaceScopeComponent(scope.sessionEpoch),
  };
}

/**
 * Create the shared judgment history controller and canonical feedback adapter.
 *
 * An authenticated host supplies getScope and subscribeScope from the same
 * session owner. The subscription returns an unsubscribe function. Read snapshots
 * live in one ui/surface-cache.js cache per scope. Cross-tab invalidation uses only
 * that module's channel, 'brainbase:surface-cache:invalidate', with
 * { type: 'session-invalidated' | 'scope-invalidated', scopeKey } and no
 * credentials; scopeKey is surfaceScopeKey(judgmentHistorySurfaceScope(scope)).
 */
export function createJudgmentHistoryUI({
  root,
  rail = null,
  document: explicitDocument,
  fetcher,
  token,
  basePath = '/api/judgment-history',
  page,
  autoLoad = true,
  pageHeader = true,
  notificationRoot = null,
  now = new Date(),
  skeletonDelayMs = 300,
  slowDelayMs = 10000,
  // Authenticated hosts own this identity and must notify synchronously on changes.
  // null means signed out. The standalone local host has one immutable owner.
  getScope = () => ({ personId: 'local-owner', sessionEpoch: 'local' }),
  subscribeScope = null,
  // Source ports receive { signal, onUnauthorized } as their second argument.
  // Optional host port: references [{ ref, kind }] -> Promise<Map|object of ref -> name>.
  // The host resolves names under the viewer's current permission.
  resolveReferenceLabels = null,
  // Optional owner-only port: refs [string] -> Promise<Map|object of ref -> { excerpt, href }>.
  // A host passes it only to the owner; the 本人の考え block then shows the
  // opening of each used memory with a link to あなたの記憶.
  resolvePersonalMemory = null,
  // Optional owner-only port: (record, { reason, signal }) -> Promise.
  // A host passes it only to the record's owner. It must retract logically
  // (hide from the history, keep the record); a rejection keeps the row.
  // Without it no retraction control is drawn.
  onRetractRecord = null,
  // Optional predicate: record -> boolean. Narrows which records show the
  // retraction control when onRetractRecord is present.
  canRetractRecord = null,
} = {}) {
  if (!root) throw new TypeError('root is required');
  const doc = safeDocument(explicitDocument);
  const request = typeof fetcher === 'function'
    ? fetcher
    : typeof globalThis.fetch === 'function' ? (path, init) => globalThis.fetch(path, init) : null;
  const normalizedBasePath = String(basePath).replace(/\/+$/u, '');
  const legacyBasePath = normalizedBasePath === '/api/judgment-history' ? '/api/value-proofs' : null;
  const readNow = () => (typeof now === 'function' ? now() : now);
  const state = {
    phase: 'idle',
    error: null,
    home: null,
    aggregate: null,
    period: PERIODS.past30days,
    query: '',
    project: null,
    entrypoint: null,
    cursor: null,
    limit: 50,
    selectedKey: null,
    selectedRow: null,
    details: new Map(),
    detailPhase: 'idle',
    detailError: null,
    activeBasePath: normalizedBasePath,
    feedbackDrafts: new Map(),
    appendFailed: false,
    disposed: false,
    generation: 0,
    detailGeneration: 0,
    focusSearch: false,
    lastFocusedKey: null,
    diagnosticsOpen: false,
    pendingDecisionId: null,
    showSkeleton: false,
    slow: false,
    arrived: null,
    checkedAt: null,
    skeletonTimer: null,
    slowTimer: null,
    sourceReads: new Map(),
    personalMemories: new Map(),
  };

  let filterComboboxes = [];
  // The record details stay open across redraws of the same screen.
  let recordDetailsOpen = false;
  let drawer = null;
  let drawerContent = null;
  let drawerKey = null;
  let suppressDrawerClose = false;
  // One retraction confirmation at a time, for the selected record only.
  let retractDraft = null;
  function disposeDrawer() {
    suppressDrawerClose = true;
    drawer?.dispose();
    drawer = null; drawerContent = null; drawerKey = null;
    suppressDrawerClose = false;
  }
  const nativeDrawer = Boolean(doc.body && typeof doc.createElement('dialog').showModal === 'function');
  const previousRailHidden = rail?.hidden;

  const notifications = makeWorkspaceElement(doc, 'div', {
    className: 'bb-ws-error-stack bb-jh-notifications', attrs: { 'aria-label': '判断履歴の通知' },
  });

  let statusCard = null;
  let statusKey = null;

  // Loading is shown in the page (status line and placeholder rows), the same
  // way the other workspace screens do; the floating stack keeps only the
  // states that remain after loading, such as a partial or failed read.
  function updateNotifications(loading) {
    const home = state.home;
    const key = loading ? null : JSON.stringify([state.phase, state.error, home?.status, home?.coverage]);
    if (statusKey !== key) {
      statusCard?.remove?.();
      // Small host DOM adapters may not implement Element.remove().
      if (statusCard?.parentNode === notifications && typeof statusCard.remove !== 'function') {
        notifications.replaceChildren(...notifications.children.filter(node => node !== statusCard));
      }
      statusKey = key;
      statusCard = loading ? null : statusNotice(doc, state.phase, state.error, home, () => void load());
      if (statusCard) notifications.append(statusCard);
    }
  }

  function clearLoadTimers() {
    if (state.skeletonTimer !== null) {
      clearTimeout(state.skeletonTimer);
      state.skeletonTimer = null;
    }
    if (state.slowTimer !== null) {
      clearTimeout(state.slowTimer);
      state.slowTimer = null;
    }
  }

  function scheduleLoadTimers(generation) {
    clearLoadTimers();
    const skeletonDelay = Number.isFinite(skeletonDelayMs) ? Math.max(0, skeletonDelayMs) : 300;
    const slowDelay = Number.isFinite(slowDelayMs) ? Math.max(0, slowDelayMs) : 10000;
    const stillLoading = () => active() && generation === state.generation && state.phase === 'loading';
    if (skeletonDelay === 0) state.showSkeleton = true;
    else {
      state.skeletonTimer = setTimeout(() => {
        if (!stillLoading()) return;
        state.showSkeleton = true;
        render();
      }, skeletonDelay);
    }
    if (slowDelay === 0) {
      state.slow = true;
      state.showSkeleton = true;
    } else {
      state.slowTimer = setTimeout(() => {
        if (!stillLoading()) return;
        state.slow = true;
        state.showSkeleton = true;
        render();
      }, slowDelay);
    }
  }

  function closeSelected() {
    if (!state.selectedKey || state.disposed) return false;
    state.lastFocusedKey = state.selectedKey;
    clearSelection();
    if (drawer) drawer.close();
    render();
    return true;
  }

  function handleKeyDown(event) {
    if (event?.key === 'Escape' && !drawer) closeSelected();
  }

  const detailRequests = new Map();
  const writes = new Map();
  let attached = false;
  let scopeKey;
  let lifetime = new AbortController();
  let listRequest;
  let blockedScope;
  let authFailure;
  // Exact operations with an unresolved write outcome, retained across detach.
  const pendingFeedback = new Map();
  const window = doc.defaultView;
  // Read snapshots of the current scope: one surface cache whose complete data
  // holds the last confirmed page per filter path, most recently used last.
  let surface = null;
  let surfaceScope = null;
  const SNAPSHOT_LIMIT = 20;

  function readSurfaceScope() {
    const scope = judgmentHistorySurfaceScope(getScope());
    return scope ? { scope, key: surfaceScopeKey(scope) } : null;
  }

  function readScope() {
    return readSurfaceScope()?.key ?? null;
  }

  function snapshotEntries() {
    const data = surface?.read().data;
    return Array.isArray(data) ? data : [];
  }

  function readSnapshot(cacheKey) {
    return snapshotEntries().find(([key]) => key === cacheKey)?.[1] ?? null;
  }

  function withSnapshot(cacheKey, entry) {
    const entries = snapshotEntries().filter(([key]) => key !== cacheKey);
    entries.push([cacheKey, Object.freeze(entry)]);
    return Object.freeze(entries.slice(-SNAPSHOT_LIMIT));
  }

  function storeSnapshot(cacheKey, entry, requestGen = surface?.begin()) {
    if (!surface || requestGen == null) return false;
    return surface.accept(requestGen, { data: withSnapshot(cacheKey, entry), isComplete: true });
  }

  function watchSurface(cache) {
    cache.onInvalidate((message) => {
      if (cache !== surface) return;
      if (message?.type === 'session-invalidated') {
        invalidateAuth('storage');
        return;
      }
      // Another tab dropped this scope: discard what was read and read again.
      clearScope();
      if (attached && !state.disposed) void load();
    });
  }

  function openSurface(scope) {
    surfaceScope = scope;
    surface = createSurfaceCache(scope, { window });
    watchSurface(surface);
  }

  // Drop the snapshots of this tab only; other tabs keep theirs.
  function dropSnapshots() {
    if (!surface) return;
    const scope = surfaceScope;
    closeSurface();
    openSurface(scope);
  }

  function closeSurface() {
    const cache = surface;
    surface = null;
    surfaceScope = null;
    cache?.dispose();
  }

  function cancelReads() {
    state.generation++;
    state.detailGeneration++;
    listRequest?.abort();
    for (const read of detailRequests.values()) read.abort.abort();
    detailRequests.clear();
    clearLoadTimers();
  }

  function clearScope() {
    cancelReads();
    lifetime.abort();
    lifetime = new AbortController();
    closeSurface();
    scopeKey = undefined;
    writes.clear();
    pendingFeedback.clear();
    for (const map of [state.details, state.sourceReads, state.personalMemories, state.feedbackDrafts]) map.clear();
    Object.assign(state, {
      phase: 'idle', error: null, home: null, aggregate: null, arrived: null, checkedAt: null, appendFailed: false,
      selectedKey: null, selectedRow: null, pendingDecisionId: null, cursor: null, lastFocusedKey: null,
      detailPhase: 'idle', detailError: null, query: '', project: null, entrypoint: null,
      period: PERIODS.past30days, activeBasePath: normalizedBasePath,
    });
    recordDetailsOpen = false;
    disposeDrawer();
    for (const combobox of filterComboboxes) combobox.destroy();
    filterComboboxes = [];
    root.replaceChildren();
    rail?.replaceChildren();
    updateNotifications(false);
  }

  function syncScope() {
    if (state.disposed) return;
    const current = readSurfaceScope();
    const identity = current?.key ?? null;
    const next = identity === blockedScope ? null : identity;
    if (next === scopeKey) return;
    clearScope();
    scopeKey = next;
    authFailure = next === null ? 'signed_out' : null;
    if (next !== null) openSurface(current.scope);
  }

  function active(signal) {
    syncScope();
    return attached && !state.disposed && scopeKey !== null && !signal?.aborted;
  }

  function invalidateAuth(reason = 'request') {
    const identity = scopeKey ?? blockedScope;
    // A rejected request ends the session for this scope in every tab (INV-1).
    const cache = surface;
    surface = null;
    if (reason === 'request') cache?.invalidate({ type: 'session-invalidated' });
    cache?.dispose();
    clearScope();
    scopeKey = null;
    blockedScope = identity;
    authFailure = reason;
    render();
  }

  function retryAuthorization() {
    if (!attached || state.disposed || authFailure !== 'request' || readScope() !== blockedScope) return;
    // Explicitly verify the current credentials with a fresh read. All previous
    // data and requests were discarded before this action became available.
    blockedScope = undefined;
    return load();
  }

  function onScopeChange() {
    const previous = scopeKey;
    syncScope();
    if (!attached || scopeKey === previous) return;
    if (scopeKey) void load();
    else render();
  }

  function renderAuthorizationError() {
    const card = workspaceErrorCard(doc, {
      title: '判断履歴にアクセスできません',
      message: authFailure === 'request'
        ? '現在の認証情報では判断履歴にアクセスできません。再認証するか、ページを再読み込みしてください。'
        : 'セッションが終了しました。再認証してからページを再読み込みしてください。',
      open: true,
    });
    card.setAttribute('role', 'alert');
    if (authFailure === 'request') card.append(workspaceButton(doc, {
      text: 'アクセスを再確認', onClick: () => void retryAuthorization(),
      attrs: { 'data-action': 'retry-authorization' },
    }));
    if (typeof window?.location?.reload === 'function') card.append(workspaceButton(doc, {
      text: 'ページを再読み込み', onClick: () => window.location.reload(),
    }));
    root.replaceChildren(card);
  }

  function checkedResponse(response, signal) {
    if ([401, 403].includes(response?.status) && active(signal)) invalidateAuth();
    return response;
  }

  function sourceOptions(signal) {
    return { signal, onUnauthorized: () => {
      if (active(signal)) invalidateAuth();
    } };
  }

  function clearSelection() {
    const selected = state.selectedRow;
    if (selected && !writes.has(selected.recordId)) {
      const path = detailPath(selected);
      detailRequests.get(path)?.abort.abort();
      detailRequests.delete(path);
    }
    state.detailGeneration++;
    if (retractDraft?.phase !== 'submitting') retractDraft = null;
    state.selectedKey = null;
    state.selectedRow = null;
    state.detailPhase = 'idle';
    state.detailError = null;
  }

  function currentPage() {
    const crumbs = Array.isArray(page?.crumbs) ? page.crumbs : ['あなたのBrainbase', '判断の履歴'];
    return {
      crumbs,
      source: page?.source ?? '判断の記録',
    };
  }

  function newFeedbackEventId() {
    try {
      if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
    } catch {
      // The fallback below is sufficient for a retry token when Web Crypto is unavailable.
    }
    return `judgment-history-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  function feedbackDraft(recordId) {
    if (!recordId) return null;
    let draft = state.feedbackDrafts.get(recordId);
    if (!draft) {
      draft = {
        recordId,
        answer: null,
        summary: '',
        phase: 'idle',
        status: '',
      };
      state.feedbackDrafts.set(recordId, draft);
    }
    return draft;
  }

  function updateFeedbackDraft(recordId, changes) {
    const current = feedbackDraft(recordId);
    if (!current || !isRecord(changes)) return current;
    const next = { ...current, ...changes };
    state.feedbackDrafts.set(recordId, next);
    return next;
  }

  function feedbackReadbackMatches(detail, expected) {
    if (!detail || !expected) return false;
    const events = Array.isArray(detail.feedbackEvents) ? detail.feedbackEvents : [];
    return events.some((event) => event.recordId === expected.recordId
      && event.eventId === expected.eventId
      && event.kind === expected.kind
      && canonicalJson(event.content) === canonicalJson(expected.content));
  }

  function responseFeedbackReadback(payload, expected) {
    if (!isRecord(payload) || !expected) return false;
    const candidate = payload.event
      ?? payload.feedback_event
      ?? (isRecord(payload.feedback) ? payload.feedback : null)
      ?? (text(payload.event_id) ? payload : null);
    const event = normalizeFeedbackEvent(candidate, expected.recordId);
    if (!event) return false;
    const storageStatus = text(payload.storage_status ?? payload.storage?.status ?? payload.save_status).toLowerCase();
    const saved = payload.saved === true || event.saved === true || ['saved', 'stored', 'idempotent', 'confirmed'].includes(storageStatus)
      || ['saved', 'stored', 'idempotent', 'confirmed'].includes(event.storageStatus)
      || text(payload.status).toLowerCase() === 'saved';
    return saved
      && event.recordId === expected.recordId
      && event.eventId === expected.eventId
      && event.kind === expected.kind
      && canonicalJson(event.content) === canonicalJson(expected.content);
  }

  async function feedbackReference(record, event) {
    if (!record || !event) return null;
    try {
      const subtle = globalThis.crypto?.subtle;
      if (!subtle || typeof subtle.digest !== 'function' || typeof TextEncoder !== 'function') return null;
      const bytes = await subtle.digest('SHA-256', new TextEncoder().encode(event.eventId));
      const hash = [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      return `judgment-history-feedback:${record.recordId}:${hash}`;
    } catch {
      return null;
    }
  }

  async function copyReference({ record, event, reason, preview, status } = {}) {
    if (!active() || !record || !preview || !status) return false;
    const signal = lifetime.signal;
    const applicabilityReason = reason?.value ?? '';
    preview.textContent = normalReferencePayloadText(record, event, applicabilityReason);
    const eventRef = await feedbackReference(record, event);
    if (!active(signal)) return false;
    const serialized = normalReferencePayloadText(record, event, applicabilityReason, eventRef);
    preview.textContent = serialized;
    try {
      const clipboard = globalThis.navigator?.clipboard;
      if (!clipboard || typeof clipboard.writeText !== 'function') throw new Error('clipboard_unavailable');
      await clipboard.writeText(serialized);
      status.textContent = 'コピーしました。';
      return true;
    } catch {
      status.textContent = 'コピーできませんでした。上の内容を選んでコピーしてください。';
      return false;
    }
  }

  // Keep the list's "結果を確かめた判断" count in step with an answer that
  // was read back from the canonical record, without reloading the page.
  function applyFeedbackToHome(recordId, feedbackEvents) {
    if (state.home?.mode !== 'normal' || !Array.isArray(state.home.records)) return false;
    const index = state.home.records.findIndex((record) => record.recordId === recordId);
    if (index < 0) return false;
    const records = [...state.home.records];
    records[index] = { ...records[index], feedbackEvents: Array.isArray(feedbackEvents) ? feedbackEvents : [] };
    state.home = { ...state.home, records };
    state.aggregate = aggregateJudgmentHistory(state.home, { now: readNow(), period: state.period, query: state.query });
    return true;
  }

  function retractable(row) {
    if (typeof onRetractRecord !== 'function' || row?.mode !== 'normal' || !text(row.recordId)) return false;
    if (typeof canRetractRecord !== 'function') return true;
    try {
      return canRetractRecord(retractRecordFor(row)) === true;
    } catch {
      return false;
    }
  }

  function retractRecordFor(row) {
    return state.details.get(row.recordId) ?? normalizeNormalRecord(row.record) ?? row;
  }

  // Remove a retracted record from the loaded list without reloading.
  function removeRecordFromHome(recordId) {
    state.details.delete(recordId);
    state.feedbackDrafts.delete(recordId);
    // Every cached page may still hold the record; keep only the updated one.
    dropSnapshots();
    if (state.home?.mode !== 'normal' || !Array.isArray(state.home.records)) return false;
    const records = state.home.records.filter((record) => record.recordId !== recordId);
    if (records.length === state.home.records.length) return false;
    const coverage = state.home.coverage && Number.isInteger(state.home.coverage.total) && state.home.coverage.total > 0
      ? { ...state.home.coverage, total: state.home.coverage.total - 1 }
      : state.home.coverage;
    state.home = { ...state.home, records, coverage };
    state.aggregate = aggregateJudgmentHistory(state.home, { now: readNow(), period: state.period, query: state.query });
    storeSnapshot(historyPath(normalizedBasePath), { home: state.home, checkedAt: state.checkedAt, activePath: state.activeBasePath });
    return true;
  }

  async function submitRetraction(row, controls) {
    if (!active() || !retractable(row) || state.selectedKey !== row.key
        || retractDraft?.recordId !== row.recordId || retractDraft.phase === 'submitting') return false;
    const reason = text(controls?.reason?.value ?? retractDraft.reason);
    const signal = lifetime.signal;
    retractDraft = { recordId: row.recordId, phase: 'submitting', reason };
    render();
    let result;
    try {
      result = await onRetractRecord(retractRecordFor(row), { reason: reason || null, signal });
    } catch {
      if (retractDraft?.recordId === row.recordId) retractDraft = { recordId: row.recordId, phase: 'error', reason };
      if (active(signal)) render();
      return false;
    }
    if (result === false || (isRecord(result) && result.ok === false)) {
      if (retractDraft?.recordId === row.recordId) retractDraft = { recordId: row.recordId, phase: 'error', reason };
      if (active(signal)) render();
      return false;
    }
    if (retractDraft?.recordId === row.recordId) retractDraft = null;
    if (!active(signal)) return true;
    const removed = removeRecordFromHome(row.recordId);
    if (state.selectedKey === row.key) {
      clearSelection();
      if (drawer) drawer.close();
    }
    if (!removed || (isRecord(result) && result.reload === true)) {
      void load();
      return true;
    }
    render();
    return true;
  }

  async function submitFeedback(row, controls) {
    if (!active() || !row || row.mode !== 'normal' || !controls || !request
        || state.selectedKey !== row.key || state.detailPhase !== 'ready' || writes.size) return false;
    const current = feedbackDraft(row.recordId);
    const answer = feedbackAnswer(current?.answer);
    const written = text(controls.summary?.value ?? current?.summary);
    if (!answer) {
      updateFeedbackDraft(row.recordId, { summary: written, phase: 'error', status: '「良かった」「直すところがある」「まだ分からない」から1つ選んでください。' });
      render();
      return false;
    }
    const summary = written || answer.fallbackSummary;
    if (!summary) {
      updateFeedbackDraft(row.recordId, { summary: written, phase: 'error', status: 'どこを、どう直すかを書いてください。' });
      render();
      return false;
    }
    const { kind } = answer;
    const content = { summary };
    if (answer.outcomeStatus) content.outcome_status = answer.outcomeStatus;
    const operation = canonicalJson([row.recordId, kind, content]);
    const eventId = pendingFeedback.get(operation) ?? newFeedbackEventId();
    pendingFeedback.set(operation, eventId);
    const expected = { recordId: row.recordId, eventId, kind, content };
    const signal = lifetime.signal;
    const cacheKey = historyPath(normalizedBasePath);
    writes.set(row.recordId, signal);
    cancelReads();
    // Snapshots read before the write may no longer be the canonical record.
    dropSnapshots();
    if (state.phase === 'revalidating') state.phase = 'stale_error';
    updateFeedbackDraft(row.recordId, { summary: written, phase: 'submitting', status: '' });
    render();
    let response;
    let responsePayload = null;
    let detail;
    async function readBackDetail() {
      try { detail = await readDetail(row); } catch { detail = undefined; /* The outcome stays unconfirmed. */ }
      return detail;
    }
    // confirmed_only (INV-5): no overlay; the draft shows saved only after readback.
    const action = createJudgmentFeedbackAction({
      eventId,
      async submit({ headers }) {
        // A transport failure rejects: the server may have applied the write (INV-8).
        response = checkedResponse(await request(`${state.activeBasePath}/feedback`, {
          method: 'POST',
          signal,
          headers: {
            'content-type': 'application/json',
            ...headers,
            ...(token ? { 'x-brainbase-review-token': token } : {}),
          },
          body: JSON.stringify({ record_id: row.recordId, event_id: eventId, kind, content }),
        }), signal);
        if (response?.ok && typeof response.json === 'function') {
          try { responsePayload = await response.json(); } catch { /* Reconcile through the record. */ }
        }
        return { status: Number(response?.status) || 0 };
      },
      async lookup() {
        if (!active(signal)) return { outcome: 'unknown' };
        return { outcome: feedbackReadbackMatches(await readBackDetail(), expected) ? 'confirmed' : 'unknown' };
      },
    });
    const cancelAction = () => action.cancel();
    signal.addEventListener('abort', cancelAction, { once: true });
    try {
      const outcome = (await action.run()).state;
      if (!active(signal) || outcome === 'canceled') return false;
      // 409: the record changed or already holds this event. Nothing was shown as
      // saved, so read the canonical record back and keep only what it says (INV-7).
      const conflict = response?.status === 409;
      if (outcome === 'rolled_back' && !conflict) {
        pendingFeedback.delete(operation);
        updateFeedbackDraft(row.recordId, { phase: 'unavailable', status: '記録先が変更を受け付けませんでした。' });
        return false;
      }
      const unknown = outcome === 'reconciling_unknown';
      updateFeedbackDraft(row.recordId, { phase: unknown ? 'reconciling_unknown' : 'readback', status: '' });
      render();
      if (unknown) await action.reconcile();
      else await readBackDetail();
      if (!active(signal)) return false;
      const confirmed = feedbackReadbackMatches(detail, expected) || responseFeedbackReadback(responsePayload, expected);
      if (confirmed || (conflict && detail)) pendingFeedback.delete(operation);
      updateFeedbackDraft(row.recordId, { phase: confirmed ? 'saved' : conflict && detail ? 'unavailable' : 'unconfirmed', status: '' });
      if (detail && cacheKey === historyPath(normalizedBasePath) && applyFeedbackToHome(row.recordId, detail.feedbackEvents)) {
        storeSnapshot(cacheKey, { home: state.home, checkedAt: state.checkedAt, activePath: state.activeBasePath });
      }
      if (state.selectedKey === row.key) state.detailPhase = detail || confirmed ? 'ready' : 'stale_error';
      return confirmed;
    } finally {
      signal.removeEventListener('abort', cancelAction);
      if (writes.get(row.recordId) === signal) writes.delete(row.recordId);
      if (active(signal)) {
        const listPending = state.phase === 'loading' || state.phase === 'revalidating';
        if (listPending) listRequest?.abort();
        if (listPending) void load();
        else render();
      }
    }
  }

  function historyPath(path, cursor = null) {
    const params = new URLSearchParams();
    params.set('period', state.period);
    if (state.project) params.set('project', state.project);
    if (state.entrypoint) params.set('entrypoint', state.entrypoint);
    params.set('limit', String(state.limit));
    if (cursor) params.set('cursor', cursor);
    return `${path}/home?${params.toString()}`;
  }

  function normalMode() {
    return state.home?.mode === 'normal' || state.aggregate?.mode === 'normal';
  }

  function handleNormalFilterChange(changes) {
    if (!normalMode()) return;
    if (Object.prototype.hasOwnProperty.call(changes, 'project')) state.project = changes.project;
    if (Object.prototype.hasOwnProperty.call(changes, 'entrypoint')) state.entrypoint = changes.entrypoint;
    state.cursor = null;
    clearSelection();
    void load({ append: false });
  }

  function requestPersonalMemories(rows) {
    const signal = lifetime.signal;
    if (typeof resolvePersonalMemory !== 'function') return;
    const pending = [];
    for (const row of rows) {
      if (row.mode !== 'normal' || !Array.isArray(row.references)) continue;
      for (const reference of row.references) {
        const ref = text(reference?.ref);
        if (!ref || judgmentReferenceKind(reference) !== PERSONAL_KNOWLEDGE_KIND || state.personalMemories.has(ref)) continue;
        state.personalMemories.set(ref, { status: 'loading' });
        pending.push(ref);
      }
    }
    if (!pending.length) return;
    const settle = (resolved) => {
      if (!active(signal)) return;
      const lookup = resolved instanceof Map
        ? (ref) => resolved.get(ref)
        : isRecord(resolved) ? (ref) => resolved[ref] : () => null;
      for (const ref of pending) {
        const entry = lookup(ref);
        const excerpt = isRecord(entry) ? personalMemoryExcerpt(entry.excerpt) : '';
        const href = isRecord(entry) ? text(entry.href) : '';
        state.personalMemories.set(ref, excerpt && href ? { status: 'found', excerpt, href } : { status: 'missing' });
      }
      render();
    };
    Promise.resolve()
      .then(() => active(signal) && resolvePersonalMemory([...pending], sourceOptions(signal)))
      .then(settle, () => settle(null));
  }

  function requestReferenceLabels(rows) {
    const signal = lifetime.signal;
    const pending = [];
    for (const row of rows) {
      if (row.mode !== 'normal' || !Array.isArray(row.references)) continue;
      for (const reference of row.references) {
        const ref = text(reference?.ref);
        const kind = judgmentReferenceKind(reference);
        if (!ref || kind === PERSONAL_KNOWLEDGE_KIND || kind === JUDGMENT_HISTORY_KIND || referenceLabel(reference) || state.sourceReads.has(ref)) continue;
        state.sourceReads.set(ref, { status: typeof resolveReferenceLabels === 'function' ? 'loading' : 'missing' });
        pending.push({ ref, kind });
      }
    }
    if (!pending.length || typeof resolveReferenceLabels !== 'function') return;
    const settle = (resolved) => {
      if (!active(signal)) return;
      const lookup = resolved instanceof Map
        ? (ref) => resolved.get(ref)
        : isRecord(resolved) ? (ref) => resolved[ref] : () => null;
      for (const { ref } of pending) {
        const label = text(lookup(ref));
        state.sourceReads.set(ref, label ? { status: 'found', label } : { status: 'missing' });
      }
      render();
    };
    Promise.resolve()
      .then(() => active(signal) && resolveReferenceLabels(pending, sourceOptions(signal)))
      .then(settle, () => settle(null));
  }

  function prefetchSources(row) {
    requestReferenceLabels([row]);
    requestPersonalMemories([row]);
  }

  function detailPath(row) {
    return `${state.activeBasePath}/records/${encodeURIComponent(row.recordId)}`;
  }

  function readDetail(row, { prefetch = false } = {}) {
    const path = detailPath(row);
    const existing = detailRequests.get(path);
    if (existing) return existing.promise;
    const abort = new AbortController();
    const { signal } = abort;
    const promise = (async () => {
      const response = checkedResponse(await request(path, {
        method: 'GET',
        headers: token ? { 'x-brainbase-review-token': token } : undefined,
        signal,
        ...(prefetch ? { priority: 'low' } : {}),
      }), signal);
      if (!active(signal)) return null;
      if (!response?.ok) throw new Error(`http_${response?.status ?? 0}`);
      const payload = await response.json();
      if (!active(signal)) return null;
      const rawRecord = isRecord(payload?.record) ? { ...payload.record } : isRecord(payload) && text(payload.record_id) ? { ...payload } : null;
      if (rawRecord && isRecord(payload)) {
        for (const key of ['feedback_events', 'feedback', 'events', 'appended_events', 'event', 'feedback_event']) {
          if (rawRecord[key] === undefined && payload[key] !== undefined) rawRecord[key] = payload[key];
        }
      }
      const detail = normalizeNormalRecord(rawRecord);
      if (detail?.recordId !== row.recordId) throw new Error('record_response_invalid');
      state.details.delete(row.recordId);
      state.details.set(row.recordId, detail);
      if (state.details.size > 100) state.details.delete(state.details.keys().next().value);
      prefetchSources({ mode: 'normal', references: detail.selectedReferences });
      return detail;
    })().finally(() => {
      if (detailRequests.get(path)?.abort === abort) detailRequests.delete(path);
    });
    detailRequests.set(path, { abort, promise });
    return promise;
  }

  function prefetchDetail(row) {
    if (!active() || !request || row?.mode !== 'normal' || writes.has(row.recordId)) return;
    prefetchSources(row);
    if (!state.details.has(row.recordId) && detailRequests.size < 4) void readDetail(row, { prefetch: true }).catch(() => {});
  }

  async function loadDetail(row) {
    if (!active() || !request || row?.mode !== 'normal' || writes.has(row.recordId)) return null;
    const signal = lifetime.signal;
    const generation = ++state.detailGeneration;
    const current = () => active(signal) && generation === state.detailGeneration && state.selectedKey === row.key;
    state.detailPhase = state.details.has(row.recordId) ? 'revalidating' : 'loading';
    state.detailError = null;
    render();
    try {
      const detail = await readDetail(row);
      if (!current() || !detail) return null;
      state.detailPhase = 'ready';
      render();
      return detail;
    } catch (error) {
      if (!current()) return null;
      state.detailPhase = state.details.has(row.recordId) ? 'stale_error' : 'error';
      state.detailError = error instanceof Error ? error.message : String(error);
      render();
      return null;
    }
  }

  function render() {
    if (!active()) {
      if (attached && !state.disposed && authFailure) renderAuthorizationError();
      return;
    }
    const renderSignal = lifetime.signal;
    updateNotifications(state.phase === 'loading');
    if (state.phase === 'loading' && !hasArrivedRows(state.arrived)) {
      // Before any rows arrive, say in the page what is happening. Decide this
      // from the raw arrived payload, not a filtered aggregate: once rows have
      // arrived, a period/query filter that hides them must not bring back the
      // full-screen stage, and we skip a second aggregation per render.
      for (const combobox of filterComboboxes) combobox.destroy();
      filterComboboxes = [];
      disposeDrawer();
      if (!nativeDrawer) renderRail(doc, rail, null, null);
      const pending = makeWorkspaceElement(doc, 'div', { className: 'bb-jh', attrs: { 'aria-busy': 'true' } });
      if (!notificationRoot) pending.append(notifications);
      pending.append(workspaceLoadingStage(doc, { title: '判断の履歴を準備しています', slow: state.slow }));
      if (state.showSkeleton) pending.append(workspaceSkeleton(doc, { variant: 'table', count: 5, ariaLabel: '判断履歴を読み込み中' }));
      root.replaceChildren(pending);
      return;
    }
    const focusedFilter = findFirst(root, node => node === doc.activeElement && (attributeValue(node, 'data-filter') || attributeValue(node, 'data-period')));
    const filterFocus = focusedFilter && {
      filter: attributeValue(focusedFilter, 'data-filter'),
      label: attributeValue(focusedFilter, 'aria-label'), period: attributeValue(focusedFilter, 'data-period'),
    };
    for (const combobox of filterComboboxes) combobox.destroy();
    filterComboboxes = [];
    const previousSearchInput = findFirst(root, isSearchInput);
    const focusedRowKey = attributeValue(doc.activeElement, 'data-key');
    const previousSearchSelection = previousSearchInput && Number.isInteger(previousSearchInput.selectionStart)
      ? { start: previousSearchInput.selectionStart, end: previousSearchInput.selectionEnd ?? previousSearchInput.selectionStart }
      : null;
    const previousSearchFocused = previousSearchInput && doc.activeElement === previousSearchInput;
    const loading = state.phase === 'loading';
    const sourceHome = loading ? state.arrived : state.home;
    const aggregate = loading
      ? (sourceHome
        ? aggregateJudgmentHistory(sourceHome, { now: readNow(), period: state.period, query: state.query })
        : { status: 'partial', rows: [], visibleCount: 0, stats: {}, coverage: null, countComplete: false, retrievedCount: 0, mode: 'normal' })
      : (state.aggregate ?? {
        status: state.home?.status ?? 'unavailable', rows: [], visibleCount: 0, stats: {}, coverage: state.home?.coverage ?? null,
      });
    const wrapper = makeWorkspaceElement(doc, 'div', {
      className: 'bb-jh',
      attrs: { 'data-contract-version': JUDGMENT_HISTORY_UI_CONTRACT_VERSION, 'aria-busy': loading ? 'true' : 'false' },
    });
    if (pageHeader) {
      const context = currentPage();
      wrapper.append(workspacePageHeader(doc, {
        crumbs: context.crumbs,
        title: '判断の履歴',
        lead: '参照した内容と、Brainbaseが代わりに行った判断を見返す',
        source: context.source,
      }));
    }
    if (!notificationRoot) wrapper.append(notifications);
    const failed = state.phase === 'error' || state.home?.status === 'unavailable' || state.home?.status === 'error' || state.home?.status === 'invalid';
    if (failed) {
      wrapper.append(workspaceDetailEmpty(doc, { mark: '…', title: '判断履歴を確認できません', text: '再試行すると最新の状態を確認します。' }));
      root.replaceChildren(wrapper);
      if (drawer) disposeDrawer();
      if (!nativeDrawer) renderRail(doc, rail, null, null);
      return;
    }
    const controls = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-controls', attrs: { role: 'group', 'aria-label': '判断の履歴の絞り込み' } });
    const filterFields = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-filter-fields' });
    filterFields.append(periodButtons(doc, state.period, (period) => {
      if (!active(renderSignal)) return;
      state.period = period;
      clearSelection();
      state.cursor = null;
      if (loading || normalMode()) void load({ append: false });
      else {
        state.aggregate = aggregateJudgmentHistory(state.home, { now: readNow(), period: state.period, query: state.query });
        render();
      }
    }));
    const showNormalFilters = loading ? sourceHome?.mode !== 'legacy' : normalMode();
    if (showNormalFilters) {
      const controlsForFilters = normalFilterControls(doc, sourceHome ?? state.home, state, (changes) => {
        if (active(renderSignal)) handleNormalFilterChange(changes);
      });
      filterComboboxes = controlsForFilters.comboboxes;
      filterFields.append(controlsForFilters.root);
    }
    controls.append(createSearch(doc, state.query, (query) => {
      if (!active(renderSignal)) return;
      state.query = String(query);
      state.focusSearch = true;
      clearSelection();
      const searchable = loading ? sourceHome : state.home;
      if (searchable) state.aggregate = aggregateJudgmentHistory(searchable, { now: readNow(), period: state.period, query: state.query });
      render();
    }));
    controls.append(filterFields);
    const toolbarStatus = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-toolbar-status' });
    if (state.phase === 'revalidating') toolbarStatus.append(loadingLine(doc));
    if (state.checkedAt) {
      const stamp = formatCheckedAt(state.checkedAt);
      if (stamp) toolbarStatus.append(makeWorkspaceElement(doc, 'span', {
        className: 'bb-jh-checked', text: stamp, attrs: { 'aria-label': `${stamp}に確認` },
      }));
    }
    const reloadButton = workspaceButton(doc, {
      variant: 'quiet', disabled: loading, onClick: () => void load(),
      attrs: { 'aria-label': '判断履歴を再読み込み', title: '再読み込み', 'data-action': 'reload' },
    });
    reloadButton.className += ' bb-jh-refresh';
    // Text-independent vector keeps the refresh control available in standalone hosts.
    const refreshMark = doc.createElementNS?.('http://www.w3.org/2000/svg', 'svg')
      ?? makeWorkspaceElement(doc, 'span', { text: '↻' });
    refreshMark.setAttribute('class', 'bb-jh-refresh-mark'); refreshMark.setAttribute('aria-hidden', 'true');
    if (doc.createElementNS) {
      refreshMark.setAttribute('viewBox', '0 0 24 24'); refreshMark.setAttribute('fill', 'none');
      refreshMark.setAttribute('stroke', 'currentColor'); refreshMark.setAttribute('stroke-width', '1.7');
      refreshMark.setAttribute('stroke-linecap', 'round'); refreshMark.setAttribute('stroke-linejoin', 'round');
      const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M20 7v5h-5M4 17v-5h5M6.1 6.1a8 8 0 0 1 13.2 3.2M4.7 14.7a8 8 0 0 0 13.2 3.2');
      refreshMark.append(path);
    }
    reloadButton.append(refreshMark);
    toolbarStatus.append(reloadButton);
    controls.append(toolbarStatus);
    wrapper.append(controls);
    wrapper.append(summaryLine(doc, aggregate, {
      loading, retrievedCount: (sourceHome?.mode === 'normal' ? sourceHome.records : sourceHome?.items)?.length ?? 0,
    }));
    const retrievedForEmpty = (sourceHome?.mode === 'normal' ? sourceHome.records : sourceHome?.items)?.length ?? 0;
    const countUnverified = state.home?.status === 'partial' || (normalMode() && !aggregate.countComplete);
    const emptyText = loading ? '' : retrievedForEmpty > 0
      // Records were retrieved but the period/search/filter matched none: do not claim nothing was retrieved.
      ? `取得済みの${retrievedForEmpty}件のうち、現在の期間・検索条件に一致する判断履歴はありません。${countUnverified ? '全件数が未確認のため、未取得分を含めて0件とは確認できません。' : ''}`
      : countUnverified
        ? 'この期間に取得できた判断履歴はありません。全件数が未確認のため0件とは確認できません。'
        : 'この期間の判断履歴はありません。';
    requestReferenceLabels(aggregate.rows);
    requestPersonalMemories(aggregate.rows);
    const onSelectRow = (key) => {
      if (!active(renderSignal)) return;
      if (state.selectedKey !== key) clearSelection();
      state.lastFocusedKey = key;
      state.selectedKey = key;
      const selectedRow = aggregate.rows.find((row) => row.key === key);
      state.selectedRow = selectedRow;
      if (selectedRow?.mode !== 'normal') render();
      if (selectedRow?.mode === 'normal') void loadDetail(selectedRow);
    };
    // Rows without a judgment summary (reference-only turns) go to a collapsed
    // diagnostics section so they do not bury the judgments in the main list.
    const { main: mainRows, diagnostics: diagnosticRows } = partitionJudgmentHistoryRows(aggregate.rows);
    const mainEmptyText = !loading && mainRows.length === 0 && diagnosticRows.length > 0
      // Only unsummarized rows matched: say so instead of claiming nothing matched (keeps the #1597 wording consistent).
      ? `判断の内容が記録された判断履歴はありません。判断の内容が記録されていない${diagnosticRows.length}件は下の「記録の診断（判断要約なし）」で確認できます。`
      : emptyText;
    const ledgerColumns = ['日時', '行った判断', '使った参照', '判断したAI'];
    const ledger = workspaceLedger(doc, {
      className: 'bb-jh-ledger',
      ariaLabel: '判断履歴',
      columns: ledgerColumns,
      rows: makeRows(doc, mainRows, state.selectedKey, onSelectRow, state.sourceReads),
      empty: mainEmptyText,
    });
    const rowsByKey = new Map(aggregate.rows.map((row) => [row.key, row]));
    const onCandidate = (event) => {
      if (!active(renderSignal)) return;
      const key = event.target?.closest?.('[data-key]')?.getAttribute('data-key');
      prefetchDetail(rowsByKey.get(key));
    };
    ledger.addEventListener('pointerover', onCandidate);
    ledger.addEventListener('focusin', onCandidate);
    wrapper.append(ledger);
    if (diagnosticRows.length > 0) {
      if (diagnosticRows.some((row) => row.key === state.selectedKey)) state.diagnosticsOpen = true;
      const diagnostics = makeWorkspaceElement(doc, 'details', {
        className: 'bb-jh-diagnostics',
        attrs: { 'data-section': 'unsummarized' },
      });
      diagnostics.open = Boolean(state.diagnosticsOpen);
      if (diagnostics.open) diagnostics.setAttribute('open', '');
      const toggle = makeWorkspaceElement(doc, 'summary', { className: 'bb-jh-diagnostics-summary' });
      toggle.append(makeWorkspaceElement(doc, 'span', { text: '記録の診断（判断要約なし）' }));
      toggle.append(makeWorkspaceElement(doc, 'span', {
        className: 'bb-jh-diagnostics-count',
        text: `${diagnosticRows.length}件`,
        attrs: { 'aria-label': `判断要約なし ${diagnosticRows.length}件` },
      }));
      diagnostics.append(toggle);
      diagnostics.append(makeWorkspaceElement(doc, 'p', {
        className: 'bb-jh-diagnostics-note',
        text: '判断の内容が記録されなかった会話です。調べるだけで判断をしなかった会話などが入ります。記録は消しておらず、選ぶと詳細を確認できます。',
      }));
      const diagnosticLedger = workspaceLedger(doc, {
        className: 'bb-jh-ledger bb-jh-diagnostics-ledger',
        ariaLabel: '記録の診断（判断要約なし）',
        columns: ledgerColumns,
        rows: makeRows(doc, diagnosticRows, state.selectedKey, onSelectRow, state.sourceReads),
      });
      diagnosticLedger.addEventListener('pointerover', onCandidate);
      diagnosticLedger.addEventListener('focusin', onCandidate);
      diagnostics.append(diagnosticLedger);
      diagnostics.addEventListener('toggle', () => {
        if (active(renderSignal)) state.diagnosticsOpen = Boolean(diagnostics.open);
      });
      wrapper.append(diagnostics);
    }
    if (loading) wrapper.append(workspaceSkeleton(doc, { variant: 'table', count: 5, ariaLabel: '判断履歴を読み込み中' }));
    const pagination = (loading || state.phase === 'revalidating') ? null : paginationControls(doc, aggregate, () => {
      if (active(renderSignal) && aggregate.pagination?.nextCursor) {
        state.cursor = aggregate.pagination.nextCursor;
        void load({ cursor: state.cursor, append: true });
      }
    });
    if (state.appendFailed) wrapper.append(makeWorkspaceElement(doc, 'p', {
      text: '次のページを読み込めませんでした。次のページから再試行できます。',
      attrs: { role: 'alert' },
    }));
    if (pagination) wrapper.append(pagination);
    const nextSearchInput = findFirst(wrapper, isSearchInput);
    if (previousSearchInput && nextSearchInput) {
      previousSearchInput.value = state.query;
      replaceNode(nextSearchInput, previousSearchInput);
    }
    root.replaceChildren(wrapper);
    if (filterFocus) {
      const field = findFirst(controls, node => (filterFocus.filter
        ? attributeValue(node, 'data-filter') === filterFocus.filter
        : filterFocus.label
          ? attributeValue(node, 'aria-label') === filterFocus.label
          : filterFocus.period && attributeValue(node, 'data-period') === filterFocus.period));
      field?.focus?.();
    }
    if (state.focusSearch || previousSearchFocused) {
      const input = findFirst(root, isSearchInput);
      input?.focus?.();
      const start = previousSearchSelection?.start ?? state.query.length;
      const end = previousSearchSelection?.end ?? start;
      input?.setSelectionRange?.(start, end);
      state.focusSearch = false;
    }
    const selected = aggregate.rows.find((row) => row.key === state.selectedKey) ?? state.selectedRow;
    state.selectedRow = selected;
    const selectedDetail = selected ? state.details.get(selected.recordId) ?? null : null;
    const railOptions = selected?.mode === 'normal'
      ? {
        detailReady: state.detailPhase === 'ready' && Boolean(selectedDetail),
        detailPhase: state.detailPhase,
        draft: feedbackDraft(selected.recordId),
        onAnswerChange: (answer) => {
          if (!active(renderSignal)) return;
          const current = feedbackDraft(selected.recordId);
          updateFeedbackDraft(selected.recordId, {
            answer: feedbackAnswer(answer)?.value ?? null,
            phase: current?.phase === 'error' ? 'idle' : current?.phase,
            status: current?.phase === 'error' ? '' : current?.status,
          });
          render();
        },
        onSummaryChange: (summary) => {
          if (active(renderSignal)) updateFeedbackDraft(selected.recordId, { summary: String(summary ?? '') });
        },
        recordDetailsOpen,
        onRecordDetailsToggle: (open) => { recordDetailsOpen = open; },
        onSubmitFeedback: (controls) => {
          if (active(renderSignal)) void submitFeedback(selected, controls);
        },
        onCopyReference: (payload) => {
          if (active(renderSignal)) void copyReference(payload);
        },
        labels: state.sourceReads,
        personalMemories: state.personalMemories,
        ...(retractable(selected) ? {
          retract: {
            recordId: selected.recordId,
            phase: retractDraft?.recordId === selected.recordId ? retractDraft.phase : 'idle',
            reason: retractDraft?.recordId === selected.recordId ? retractDraft.reason : '',
            onOpen: () => {
              if (!active(renderSignal) || retractDraft?.phase === 'submitting') return;
              retractDraft = { recordId: selected.recordId, phase: 'confirming', reason: '' };
              render();
            },
            onReasonChange: (reason) => {
              if (active(renderSignal) && retractDraft?.recordId === selected.recordId) retractDraft.reason = String(reason ?? '');
            },
            onCancel: () => {
              if (!active(renderSignal) || retractDraft?.phase === 'submitting') return;
              retractDraft = null;
              render();
            },
            onConfirm: (controls) => {
              if (active(renderSignal)) void submitRetraction(selected, controls);
            },
          },
        } : {}),
      }
      : {};
    if (nativeDrawer) {
      if (selected) {
        if (!drawer || drawerKey !== selected.key) {
          if (drawer) disposeDrawer();
          drawerKey = selected.key;
          drawerContent = makeWorkspaceElement(doc, 'div', { className: 'bb-jh-detail' });
          const selectedKey = selected.key;
          drawer = workspaceDialog(doc, {
            title: '判断の詳細', content: drawerContent, presentation: 'drawer',
            opener: () => findFirst(root, node => attributeValue(node, 'data-key') === selectedKey),
            onClose: () => {
              if (suppressDrawerClose) return;
              drawer = null; drawerContent = null; drawerKey = null;
              if (state.disposed) return;
              clearSelection();
              state.lastFocusedKey = selectedKey; render();
            },
          });
        }
        if (drawer.classList.contains('is-closing')) return;
        const detailFocus = findFirst(drawerContent, node => node === doc.activeElement);
        const detailLabel = attributeValue(detailFocus, 'aria-label');
        const detailSelection = Number.isInteger(detailFocus?.selectionStart)
          ? [detailFocus.selectionStart, detailFocus.selectionEnd] : null;
        renderRail(doc, drawerContent, selected, selectedDetail, null, { ...railOptions, loading });
        if (detailLabel) {
          const field = findFirst(drawerContent, node => attributeValue(node, 'aria-label') === detailLabel);
          field?.focus?.();
          if (detailSelection) field?.setSelectionRange?.(...detailSelection);
        }
      } else if (drawer) drawer.close();
    } else renderRail(doc, rail, selected, selectedDetail, selected ? closeSelected : null, { ...railOptions, loading });
    const focusKey = state.lastFocusedKey ?? focusedRowKey;
    if (focusKey && !drawer) {
      const row = findFirst(root, (node) => attributeValue(node, 'data-key') === focusKey);
      row?.focus?.();
      state.lastFocusedKey = null;
    }
  }

  async function load({ cursor = null, append = false } = {}) {
    if (!active()) {
      render();
      return null;
    }
    listRequest?.abort();
    listRequest = new AbortController();
    const { signal } = listRequest;
    const generation = ++state.generation;
    const current = () => active(signal) && generation === state.generation;
    const cacheKey = historyPath(normalizedBasePath);
    const cached = readSnapshot(cacheKey);
    // The cache generation guards the snapshot as state.generation guards the view (INV-4).
    const cache = surface;
    const cacheGen = cache?.begin();
    const settleCache = (error) => {
      if (cache && cache === surface) cache.fail(cacheGen, error);
    };
    state.appendFailed = false;
    if (!append) {
      state.error = null;
      state.phase = cached ? 'revalidating' : 'loading';
      state.home = cached?.home ?? null;
      state.checkedAt = cached?.checkedAt ?? null;
      if (cached) state.activeBasePath = cached.activePath;
      state.aggregate = cached ? aggregateJudgmentHistory(cached.home, { now: readNow(), period: state.period, query: state.query }) : null;
      state.arrived = null;
      state.showSkeleton = false;
      state.slow = false;
      if (!cached) scheduleLoadTimers(generation);
      render();
    }
    if (!request) {
      if (!current()) return null;
      clearLoadTimers();
      state.showSkeleton = false;
      state.phase = 'error';
      state.error = 'fetch_unavailable';
      settleCache(new Error(state.error));
      render();
      return null;
    }
    try {
      const report = (payload) => {
        if (!current() || state.phase !== 'loading') return;
        const normalized = normalizeJudgmentHistoryHome(payload);
        if (!normalized || normalized.status === 'invalid') return;
        state.arrived = { ...normalized, status: 'partial', isComplete: false };
        render();
      };
      let activePath = normalizedBasePath;
      let response = checkedResponse(await request(historyPath(normalizedBasePath, cursor), {
        signal,
        method: 'GET',
        headers: token ? { 'x-brainbase-review-token': token } : undefined,
      }, { report }), signal);
      if (!current()) return null;
      if (response?.status === 404 && legacyBasePath && !append && !state.project && !state.entrypoint && !state.cursor) {
        activePath = legacyBasePath;
        response = checkedResponse(await request(`${legacyBasePath}/home`, {
          signal,
          method: 'GET',
          headers: token ? { 'x-brainbase-review-token': token } : undefined,
        }), signal);
      }
      if (!current()) return null;
      if (!response || response.ok !== true) throw new Error(`http_${response?.status ?? 0}`);
      const payload = await response.json();
      if (!current()) return null;
      const normalized = normalizeJudgmentHistoryHome(payload);
      if ((cached || append) && ['invalid', 'unavailable', 'error'].includes(normalized.status)) {
        throw new Error(normalized.reason ?? normalized.status);
      }
      if (append) {
        if (state.home?.mode !== 'normal' || normalized.mode !== 'normal') throw new Error('invalid_page');
        const records = [...state.home.records];
        const knownRecordIds = new Set(records.map((record) => record.recordId));
        for (const record of normalized.records) {
          if (knownRecordIds.has(record.recordId)) continue;
          knownRecordIds.add(record.recordId);
          records.push(record);
        }
        state.home = { ...normalized, records, coverage: normalized.coverage ?? state.home.coverage };
      } else {
        state.home = normalized;
      }
      state.activeBasePath = activePath;
      if (state.home.mode === 'normal') {
        state.project = state.project ?? state.home.filters?.project ?? null;
        state.entrypoint = state.entrypoint ?? state.home.filters?.entrypoint ?? null;
        state.cursor = state.home.pagination?.nextCursor ?? null;
      }
      clearLoadTimers();
      state.showSkeleton = false;
      state.slow = false;
      state.arrived = null;
      state.checkedAt = readNow();
      state.phase = ['available', 'partial'].includes(state.home.status) ? 'ready' : 'error';
      if (state.phase === 'ready' && !writes.size && cache === surface) {
        storeSnapshot(cacheKey, { home: state.home, checkedAt: state.checkedAt, activePath }, cacheGen);
      } else if (state.phase !== 'ready') {
        settleCache(new Error(state.home.reason ?? state.home.status));
      } else if (cache === surface) {
        // A feedback write is unresolved: this page is not a confirmed snapshot.
        cache?.supersede();
      }
      state.aggregate = aggregateJudgmentHistory(state.home, { now: readNow(), period: state.period, query: state.query });
      if (state.pendingDecisionId) {
        const pending = state.aggregate.rows.find((row) => row.decisionAttemptId === state.pendingDecisionId || row.recordId === state.pendingDecisionId);
        state.pendingDecisionId = null;
        if (pending) {
          state.selectedKey = pending.key;
          state.selectedRow = pending;
          if (pending.mode === 'normal') void loadDetail(pending);
        }
      }
      render();
      return state.aggregate;
    } catch (error) {
      if (!current()) return null;
      settleCache(error);
      clearLoadTimers();
      state.showSkeleton = false;
      state.slow = false;
      if (append) {
        state.appendFailed = true;
      } else {
        state.phase = state.home ? 'stale_error' : 'error';
        state.error = error instanceof Error ? error.message : String(error);
      }
      render();
      return null;
    }
  }

  function openDecision(decisionAttemptId) {
    const id = text(decisionAttemptId);
    if (!id || !active()) return false;
    if (!state.aggregate) {
      state.pendingDecisionId = id;
      return true;
    }
    const row = state.aggregate?.rows?.find((candidate) => candidate.decisionAttemptId === id || candidate.recordId === id);
    if (!row) return false;
    if (state.selectedKey !== row.key) clearSelection();
    state.selectedKey = row.key;
    state.selectedRow = row;
    state.lastFocusedKey = row.key;
    if (row.mode === 'normal') void loadDetail(row);
    else render();
    return true;
  }

  function attach({ reload = true } = {}) {
    if (attached || state.disposed) return;
    attached = true;
    syncScope();
    if (nativeDrawer && rail) rail.hidden = true;
    if (notificationRoot) notificationRoot.append(notifications);
    root.addEventListener?.('keydown', handleKeyDown);
    rail?.addEventListener?.('keydown', handleKeyDown);
    if (reload) return load();
    render();
  }

  function detach() {
    if (!attached) return;
    attached = false;
    cancelReads();
    lifetime.abort();
    lifetime = new AbortController();
    if (writes.size) {
      dropSnapshots();
      state.details.clear();
    }
    writes.clear();
    clearSelection();
    state.pendingDecisionId = null;
    state.lastFocusedKey = null;
    state.feedbackDrafts.clear();
    retractDraft = null;
    state.arrived = null;
    for (const map of [state.sourceReads, state.personalMemories]) {
      for (const [key, value] of map) if (value.status === 'loading') map.delete(key);
    }
    for (const combobox of filterComboboxes) combobox.destroy();
    filterComboboxes = [];
    notifications.remove?.();
    disposeDrawer();
    root.removeEventListener?.('keydown', handleKeyDown);
    rail?.removeEventListener?.('keydown', handleKeyDown);
    root.replaceChildren();
    rail?.replaceChildren();
    if (nativeDrawer && rail) rail.hidden = previousRailHidden;
  }

  function dispose() {
    if (state.disposed) return;
    unsubscribe?.();
    detach();
    clearScope();
    state.disposed = true;
  }

  const controller = { load, render, attach, detach, dispose, destroy: dispose, openDecision, get state() { return { ...state }; } };
  const unsubscribe = subscribeScope?.(onScopeChange);
  attach({ reload: autoLoad });
  return controller;
}
