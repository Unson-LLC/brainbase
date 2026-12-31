import { workspaceDetailDrawer, workspaceHelp, workspaceButton, workspaceSkeleton } from './workspace-kit.js?capability=workspace-skeleton-v1';
import { knowledgeDirectoryToolbar, knowledgeRegistrationChooser } from './knowledge-directory.js';

/*
 * Brainbase knowledge outcome surface.
 *
 * This file is intentionally independent from app.js.  The host application
 * provides the same-origin API functions and project/session context; this
 * module owns only the knowledge workflow's DOM and local state.  Every
 * mutation is followed by an explicit readback check before it is labelled
 * verified.
 */

const UNKNOWN = '未確認';
const EMPTY = 'empty';
const READY = 'ready';
const KNOWLEDGE_RELATION_TYPES = Object.freeze([
  ['related_to', '関連する'],
  ['references', '参照する'],
  ['depends_on', '依存する'],
  ['derived_from', '派生元'],
  ['supersedes', '置き換える'],
  ['applies_to', '適用する'],
  ['evidenced_by', '根拠とする'],
]);

export const KNOWLEDGE_STORY_IDS = Object.freeze([
  'story-brainbase-outcome-knowledge-discovery',
  'story-brainbase-outcome-knowledge-capture',
  'story-brainbase-outcome-knowledge-canonical-save',
  'story-brainbase-outcome-knowledge-lifecycle',
  'story-brainbase-outcome-knowledge-codex-use',
  'story-brainbase-outcome-knowledge-preview',
]);

export const KNOWLEDGE_ROUTES = Object.freeze({
  foundation: 'foundation',
  items: 'items',
  drafts: 'drafts',
  captureProposal: 'capture/proposal',
  lifecycle: 'lifecycle',
  supersessions: 'supersessions',
  history: 'history',
  preview: 'preview',
  documentSourceRegistration: 'document-source-registration',
});

const STATE_LABELS = Object.freeze({
  loading: '読み込み中',
  ready: '取得済み',
  results: '検索結果',
  empty: '該当なし',
  permission_denied: '権限不足',
  forbidden: '権限不足',
  error_retryable: '取得失敗',
  error: '取得失敗',
  unknown: '確認できません',
  draft: '下書き',
  candidate: '未確定候補',
  saving: '保存中',
  saved_unverified: '保存済み・未確認',
  verified: '正本と一致',
  conflict: '版の競合',
  unregistered: '未登録',
  stale: '旧版',
  isolated: '隔離実行',
});

const TYPE_LABELS = Object.freeze({
  fact: '事実',
  decision: '判断',
  judgment: '判断',
  knowledge: '知識',
  principle: '原則',
  procedure: '手順',
  term: '用語',
  policy: '方針',
});

const SCOPE_LABELS = Object.freeze({
  project: 'このプロジェクト',
  organization: '組織共通',
  org: '組織共通',
  all: 'すべて',
  personal: '個人',
});

const LIFECYCLE_STATUS_LABELS = Object.freeze({
  active: '有効',
  decided: '決定済み',
  active_reference: '参照用',
  unknown: UNKNOWN,
  inactive: '無効',
  retired: '失効',
  superseded: '置換済み',
  draft: '下書き',
  candidate: '未確定候補',
});

const SOURCE_KIND_LABELS = Object.freeze({
  team_document: 'チーム文書',
  document: '文書',
  doc: '文書',
  meeting: '会議',
  repository: 'リポジトリ',
  url: 'Webページ',
  fixture: '検証用データ',
});

const APPLICABILITY_STATE_LABELS = Object.freeze({
  unknown: '未確認',
  conditional: '条件付き',
  always: '常時適用',
  unconditional: '常時適用',
  applicable: '適用',
  not_applicable: '対象外',
});

/**
 * Generic labels for the knowledge workspace. Hosts may override these
 * labels, but the shared UI remains usable without organization-specific
 * wording.
 */
export const KNOWLEDGE_UI_LABELS = Object.freeze({
  discovery: '探す',
  capture: '登録案',
  preview: '公開前テスト',
  source: '保存先',
  inspector: '選択中の知識',
  selected: '選択中',
  unselected: '未選択',
  emptyInspectorTitle: '一覧から知識・判断を選択',
  emptyInspectorDescription: '本文・出典・使える範囲・これまでの変更を確認できます。',
});

function getDocument() {
  if (typeof document === 'undefined' || !document?.createElement) throw new Error('document_unavailable');
  return document;
}

function makeElement(tag, options = {}) {
  const element = getDocument().createElement(tag);
  if (options.className) element.className = options.className;
  if (options.text !== undefined && options.text !== null) element.textContent = String(options.text);
  for (const [name, value] of Object.entries(options.attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    element.setAttribute(name, value === true ? '' : String(value));
  }
  if (options.value !== undefined && 'value' in element) element.value = String(options.value);
  if (options.checked !== undefined && 'checked' in element) element.checked = Boolean(options.checked);
  if (options.disabled !== undefined) element.disabled = Boolean(options.disabled);
  if (options.hidden !== undefined) element.hidden = Boolean(options.hidden);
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

function focusKnowledgeDetail() {
  const detail = globalThis.document?.getElementById?.('knowledge-selected-detail');
  detail?.focus?.({ preventScroll: true });
}

function text(value, fallback = UNKNOWN) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') return value.trim() || fallback;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return fallback;
}

function optionalText(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

function resolveKnowledgeUiLabels(value) {
  const source = value && typeof value === 'object' ? value : {};
  return Object.fromEntries(Object.entries(KNOWLEDGE_UI_LABELS).map(([key, fallback]) => {
    const candidate = optionalText(source[key]).trim();
    return [key, candidate || fallback];
  }));
}

function asArray(value) {
  return Array.isArray(value) ? value : null;
}

const RECORD_TYPE_ALIASES = Object.freeze({
  judgment: 'decision',
  document: 'knowledge',
});

const KNOWLEDGE_DIRECTORY_COLUMNS = Object.freeze([
  ['種類', 'type'],
  ['タイトル', 'title'],
  ['プロジェクト', 'project'],
  ['更新日', 'updated'],
]);

/**
 * Normalize the record type aliases used by the directory list. The canonical
 * token drives the color token, while the label keeps the existing Japanese
 * names and falls back to the caller's text for unrecognized values.
 */
export function normalizeKnowledgeRecordType(value) {
  const normalized = optionalText(value).trim().toLowerCase();
  if (!normalized) return { canonical: 'unknown', label: UNKNOWN };
  const canonical = RECORD_TYPE_ALIASES[normalized] ?? normalized;
  return { canonical, label: TYPE_LABELS[canonical] ?? text(value) };
}

function typeLabel(value) {
  return normalizeKnowledgeRecordType(value).label;
}

function scopeLabel(value) {
  const normalized = optionalText(value).trim().toLowerCase();
  return SCOPE_LABELS[normalized] ?? text(value);
}

function lifecycleStatusLabel(value) {
  const normalized = optionalText(value).trim().toLowerCase();
  return LIFECYCLE_STATUS_LABELS[normalized] ?? text(value);
}

function sourceKindLabel(value) {
  const normalized = optionalText(value).trim().toLowerCase();
  return SOURCE_KIND_LABELS[normalized] ?? text(value);
}

function applicabilityStateLabel(value) {
  const normalized = optionalText(value).trim().toLowerCase();
  return APPLICABILITY_STATE_LABELS[normalized] ?? text(value);
}

function stateLabel(value) {
  return STATE_LABELS[value] ?? (value ? text(value) : UNKNOWN);
}

function normaliseStatus(value) {
  const status = optionalText(value).toLowerCase();
  if (['permission_denied', 'forbidden', 'permission_insufficient', 'not_allowed'].includes(status)) return 'permission_denied';
  if (['loading', 'ready', 'results', 'empty', 'error_retryable', 'error', 'unknown'].includes(status)) return status;
  if (['saved', 'persisted', 'saved_unverified'].includes(status)) return 'saved_unverified';
  if (['verified', 'readback_verified', 'committed_verified'].includes(status)) return 'verified';
  if (['candidate', 'draft'].includes(status)) return status;
  if (['conflict', 'version_conflict'].includes(status)) return 'conflict';
  return status || 'unknown';
}

function safeHref(value) {
  const candidate = optionalText(value).trim();
  return /^https?:\/\//i.test(candidate) ? candidate : null;
}

function displayDateTime(value) {
  const candidate = optionalText(value).trim();
  if (!candidate) return UNKNOWN;
  const date = new Date(candidate);
  return Number.isNaN(date.getTime()) ? candidate : date.toLocaleString('ja-JP');
}

export function toLocalDateTimeValue(value) {
  const candidate = optionalText(value).trim();
  if (!candidate) return '';
  const date = new Date(candidate);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (part) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromLocalDateTimeValue(value, originalValue = null) {
  const candidate = optionalText(value).trim();
  if (!candidate) return null;
  if (candidate === toLocalDateTimeValue(originalValue)) return originalValue;
  const date = new Date(candidate);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function fieldValue(source, ...keys) {
  for (const key of keys) {
    if (source && Object.hasOwn(source, key) && source[key] !== null && source[key] !== undefined) return source[key];
  }
  return undefined;
}

function ownerValue(owner) {
  if (typeof owner === 'string') return owner;
  if (!owner || typeof owner !== 'object') return UNKNOWN;
  return text(fieldValue(owner, 'name', 'display_name', 'label', 'id'));
}

function sourceState(source) {
  const value = optionalText(fieldValue(source, 'content_state', 'contentState', 'state')).toLowerCase();
  if (['fetched', 'retrieved', 'available', 'present'].includes(value)) return 'fetched';
  if (['pointer_only', 'pointer-only', 'reference_only'].includes(value)) return 'pointer_only';
  return value || 'unknown';
}

function sourceLabel(source) {
  if (!source || typeof source !== 'object') return UNKNOWN;
  return text(fieldValue(source, 'kind', 'label', 'type', 'name'));
}

export function renderKnowledgeDestination(root, model = {}, callbacks = {}) {
  clear(root);
  const section = makeElement('section', { className: 'knowledge-destination' });
  section.append(makeElement('h3', { text: '知識文書の保存先' }));
  const registration = model.registration && typeof model.registration === 'object' ? model.registration : null;
  if (registration) {
    section.append(makeElement('p', {
      className: 'knowledge-inline-status',
      text: `現在の登録: ${text(registration.repository_owner)} / ${text(registration.repository_name)} / ${text(registration.branch)} / ${text(registration.path_scope)}`,
    }));
  } else if (model.state === 'unregistered') {
    section.append(makeElement('p', { className: 'knowledge-notice warning', text: '保存先は未登録です。リポジトリ、ブランチ、保存範囲を確認して登録してください。', attrs: { role: 'status' } }));
  } else if (model.state === 'loading') {
    section.append(makeElement('p', { className: 'knowledge-inline-status', text: '保存先を読み込んでいます。', attrs: { role: 'status' } }));
  }
  if (model.state === 'conflict') {
    section.append(statusNotice(model, { retry: Boolean(callbacks.onReload), onRetry: callbacks.onReload, retryLabel: '最新版を確認' }));
  } else if (['permission_denied', 'error_retryable', 'unknown'].includes(model.state)) {
    section.append(statusNotice(model, { retry: Boolean(callbacks.onReload), onRetry: callbacks.onReload }));
  } else if (model.state === 'verified') {
    section.append(makeElement('p', { className: 'knowledge-success-copy', text: '登録内容を再取得し、保存先と版が一致しました。', attrs: { role: 'status' } }));
  }
  if (!callbacks.canEdit) { root.append(section); return section; }
  const draft = model.draft && typeof model.draft === 'object' && Object.keys(model.draft).length
    ? model.draft
    : registration ?? {};
  const form = makeElement('form', { className: 'knowledge-destination-form' });
  const controls = {};
  for (const [name, labelText, placeholder] of [
    ['repository_owner', 'リポジトリ所有者', '例: Unson-LLC'],
    ['repository_name', 'リポジトリ名', '確認済みの名前を入力'],
    ['branch', 'ブランチ', '既定値は自動入力しません'],
    ['path_scope', '保存範囲', 'リポジトリ相対パス'],
  ]) {
    const label = makeElement('label', { className: 'knowledge-field' });
    label.append(makeElement('span', { text: labelText }));
    const input = makeElement('input', { className: 'knowledge-control', value: draft[name] ?? '', attrs: { name, maxlength: '240', required: 'required', placeholder } });
    controls[name] = input; label.append(input); form.append(label);
  }
  const submit = makeElement('button', { className: 'knowledge-button primary', text: model.state === 'saving' ? '保存中…' : registration ? '保存先を変更' : '保存先を登録', attrs: { type: 'submit' }, disabled: model.state === 'saving' });
  form.append(submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    callbacks.onSave?.({
      repository_owner: controls.repository_owner.value,
      repository_name: controls.repository_name.value,
      branch: controls.branch.value,
      path_scope: controls.path_scope.value,
      expected_revision: model.revision ?? registration?.revision ?? null,
    });
  });
  section.append(form); root.append(section); return section;
}

function sourcePointer(source) {
  if (!source || typeof source !== 'object') return null;
  return fieldValue(source, 'pointer', 'url', 'ref', 'reference', 'path');
}

function normaliseSource(source) {
  if (!source || typeof source !== 'object') return { state: 'unknown', kind: UNKNOWN, pointer: null, refs: null };
  const refs = asArray(fieldValue(source, 'refs', 'references', 'evidence_refs', 'evidenceRefs'));
  return {
    state: sourceState(source),
    kind: sourceLabel(source),
    pointer: sourcePointer(source),
    refs,
    excerpt: fieldValue(source, 'excerpt', 'quote', 'text'),
  };
}

function normaliseApplicability(value) {
  if (!value || typeof value !== 'object') return { state: 'unknown', conditions: null };
  const state = optionalText(fieldValue(value, 'state', 'status')).toLowerCase();
  return {
    state: state || 'unknown',
    conditions: fieldValue(value, 'conditions', 'when', 'description'),
    project: fieldValue(value, 'project', 'project_code', 'projectCode'),
  };
}

function normaliseLifecycle(item) {
  const lifecycle = item?.lifecycle && typeof item.lifecycle === 'object' ? item.lifecycle : {};
  return {
    status: text(fieldValue(lifecycle, 'status') ?? fieldValue(item, 'status'), UNKNOWN),
    applicable: fieldValue(lifecycle, 'applicable', 'is_applicable'),
    effective_at: fieldValue(lifecycle, 'effective_at', 'effectiveAt'),
    expires_at: fieldValue(lifecycle, 'expires_at', 'expiresAt'),
  };
}

export function normalizeKnowledgeItem(item) {
  if (!item || typeof item !== 'object') return null;
  const source = normaliseSource(fieldValue(item, 'source', 'provenance'));
  const applicability = normaliseApplicability(fieldValue(item, 'applicability', 'applicable_when'));
  const relations = asArray(fieldValue(item, 'relations', 'related', 'edges'));
  const version = fieldValue(item, 'version', 'revision', 'revision_number');
  return {
    id: fieldValue(item, 'id', 'knowledge_id', 'canonical_id') ?? null,
    type: fieldValue(item, 'type', 'kind', 'entity_type') ?? null,
    project_code: fieldValue(item, 'project_code', 'projectCode') ?? null,
    title: fieldValue(item, 'title', 'name', 'subject') ?? null,
    summary: fieldValue(item, 'summary', 'statement', 'body') ?? null,
    content: fieldValue(item, 'content', 'canonical_content') ?? null,
    scope: fieldValue(item, 'scope', 'visibility') ?? null,
    owner: fieldValue(item, 'owner', 'responsible', 'owner_id', 'owner_person_id') ?? null,
    source,
    applicability,
    lifecycle: normaliseLifecycle(item),
    version: (typeof version === 'string' && version.trim()) || Number.isFinite(version) ? version : null,
    updated_at: fieldValue(item, 'updated_at', 'updatedAt', 'modified_at') ?? null,
    relations,
    usage: fieldValue(item, 'usage', 'codex_usage', 'answer_evidence') ?? null,
    raw: item,
  };
}

export function normalizeKnowledgeCollection(payload) {
  const body = payload && typeof payload === 'object' ? (payload.data && typeof payload.data === 'object' ? payload.data : payload) : {};
  const recordsValue = fieldValue(body, 'records', 'items', 'results');
  const explicitState = normaliseStatus(fieldValue(body, 'state', 'status'));
  const absenceConfirmed = body.absence_confirmed === true;
  const records = Array.isArray(recordsValue) ? recordsValue.map(normalizeKnowledgeItem).filter(Boolean) : null;
  let state = explicitState;
  if (records === null) state = explicitState === EMPTY ? EMPTY : explicitState === 'permission_denied' ? 'permission_denied' : 'unknown';
  else if (records.length > 0) state = READY;
  else state = explicitState === EMPTY || absenceConfirmed ? EMPTY : 'unknown';
  return {
    state,
    records,
    absence_confirmed: absenceConfirmed,
    searched_scope: Array.isArray(body.searched_scope) ? body.searched_scope : null,
    truncated: body.truncated === true,
    query: fieldValue(body, 'query', 'q') ?? null,
    warnings: Array.isArray(body.warnings) ? body.warnings : null,
    raw: payload,
  };
}

const HEADING_MAX_LENGTH = 80;

/**
 * The heading shown for a knowledge record. A record without a title uses
 * the first line of its own summary or body instead of a generic label, so
 * the list still tells records apart. Nothing is invented: when none of the
 * three exists the heading says the title is unconfirmed.
 */
export function knowledgeItemHeading(item) {
  const title = optionalText(item?.title).trim();
  if (title) return title;
  for (const value of [item?.summary, item?.content]) {
    const firstLine = optionalText(value).split(/\r?\n/u).map((line) => line.trim()).find(Boolean);
    if (firstLine) return firstLine.length > HEADING_MAX_LENGTH ? `${firstLine.slice(0, HEADING_MAX_LENGTH)}…` : firstLine;
  }
  return 'タイトル未確認';
}

function isRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function conflictMetadataFrom(value) {
  if (!isRecord(value)) return {};
  // A request body or locally retained draft is not evidence of the server's
  // current version.  Only explicit latest/current fields from the response
  // may be rendered as the latest value.  This keeps a submitted revision
  // from being relabelled as the server's current revision after a 409.
  const sources = [
    value,
    value.details,
    value.conflict,
    value.payload,
    value.latest,
    value.current,
  ].filter(isRecord);
  const read = (...keys) => {
    for (const source of sources) {
      const found = fieldValue(source, ...keys);
      if (found !== undefined && found !== null && optionalText(found).trim() !== '') return found;
    }
    return undefined;
  };
  const readNestedCurrent = (key) => {
    for (const source of [value.latest, value.current]) {
      if (!isRecord(source)) continue;
      const found = fieldValue(source, key);
      if (found !== undefined && found !== null && optionalText(found).trim() !== '') return found;
    }
    return undefined;
  };
  const latestVersion = read('latest_version', 'latestVersion', 'current_version', 'currentVersion') ?? readNestedCurrent('version');
  const latestRevision = read('latest_revision', 'latestRevision', 'current_revision', 'currentRevision') ?? readNestedCurrent('revision');
  const expectedVersion = read('expected_version', 'expectedVersion');
  const expectedRevision = read('expected_revision', 'expectedRevision');
  const reason = read('conflict_reason', 'conflictReason', 'reason', 'detail', 'message');
  const result = {};
  if (latestVersion !== undefined) result.latest_version = latestVersion;
  if (latestRevision !== undefined) result.latest_revision = latestRevision;
  if (expectedVersion !== undefined) result.expected_version = expectedVersion;
  if (expectedRevision !== undefined) result.expected_revision = expectedRevision;
  if (reason !== undefined && optionalText(reason).trim() !== optionalText(value.code ?? value.message).trim()) result.conflict_reason = reason;
  return result;
}

function draftRecordFrom(value) {
  if (!isRecord(value)) return null;
  if (isRecord(value.draft)) return value.draft;
  if (isRecord(value.data?.draft)) return value.data.draft;
  if (isRecord(value.data)) return value.data;
  return value;
}

function draftReadbackFrom(value, expectedDraftId = null) {
  const draft = draftRecordFrom(value);
  if (!draft) return { valid: false, reason: 'payload_missing' };
  const draftId = fieldValue(draft, 'draft_id', 'draftId', 'id');
  if (expectedDraftId === null || expectedDraftId === undefined || optionalText(expectedDraftId).trim() === '') return { valid: false, reason: 'expected_id_missing', draftId };
  if (draftId === undefined || draftId === null || optionalText(draftId).trim() === '') return { valid: false, reason: 'response_id_missing', draftId: null };
  if (String(draftId) !== String(expectedDraftId)) return { valid: false, reason: 'response_id_mismatch', draftId };
  const revision = fieldValue(draft, 'revision', 'version');
  const content = fieldValue(draft, 'content', 'input_text', 'text');
  const source = fieldValue(draft, 'source', 'provenance');
  return {
    valid: true,
    draft_id: String(draftId),
    revision: revision === undefined || revision === null || optionalText(revision).trim() === '' ? null : revision,
    ...(content !== undefined && content !== null ? { content: String(content) } : {}),
    ...(isRecord(source) ? { source } : {}),
  };
}

// A draft that the server still reports as `saving` was claimed by a save that
// did not finish. Only the stored key, revision and domain can complete it.
function isStoppedSave(draft) {
  return optionalText(draft?.status).trim().toLowerCase() === 'saving';
}

function stoppedSaveFrom(draft) {
  if (!isStoppedSave(draft)) return null;
  const draftId = fieldValue(draft, 'draft_id', 'id');
  const revision = fieldValue(draft, 'revision', 'version');
  const key = draft.save_idempotency_key;
  const decisionDomain = draft.save_decision_domain;
  if ([draftId, revision, key, decisionDomain].some((value) => !optionalText(value).trim())) return null;
  // Canonical reuse never leaves a draft in `saving`, so the action is always save.
  return { draftId, body: { revision, decision_domain: decisionDomain }, key, action: 'save', expected_relations: Array.isArray(draft.relations) ? draft.relations : [] };
}

function errorFromPayload(payload, status = null, options) {
  const body = isRecord(payload) ? payload : {};
  const source = isRecord(body.error) ? body.error : body;
  const rawCode = optionalText(fieldValue(source, 'code', 'error_code', 'type')).trim();
  const rawState = optionalText(fieldValue(source, 'state', 'status')).trim().toLowerCase();
  const permissionFailure = Number(status) === 403
    || ['forbidden', 'permission_denied', 'permission_insufficient', 'not_allowed', 'read_only_permission_denied', 'permission_decision_denied'].includes(rawCode.toLowerCase())
    || ['forbidden', 'permission_denied', 'permission_insufficient', 'not_allowed', 'read_only_permission_denied', 'permission_decision_denied'].includes(rawState);
  const code = permissionFailure ? 'permission_denied' : rawCode || 'unknown_upstream_error';
  const error = new Error(code, options);
  error.code = code;
  error.status = status ?? fieldValue(source, 'status', 'http_status') ?? fieldValue(body, 'status', 'http_status');
  error.detail = fieldValue(source, 'message', 'detail', 'reason');
  error.next_action = fieldValue(source, 'next_action', 'nextAction') ?? fieldValue(body, 'next_action', 'nextAction');
  error.payload = body;
  Object.assign(error, conflictMetadataFrom({ ...body, ...source, code, payload: body, details: source.details ?? body.details, conflict: source.conflict ?? body.conflict }));
  return error;
}

async function unwrapResponse(response) {
  if (response && typeof response.json === 'function') {
    const payload = await response.json();
    if (response.ok === false) throw errorFromPayload(payload, response.status);
    return payload;
  }
  if (response && typeof response === 'object' && (response.ok === false || response.error)) throw errorFromPayload(response, response.status);
  return response;
}

export async function callKnowledgeApi(api, path, init = {}) {
  if (typeof api !== 'function') throw errorFromPayload({ code: 'api_unavailable' });
  try {
    return await unwrapResponse(await api(path, init));
  } catch (caught) {
    if (caught?.code) throw caught;
    const status = caught?.status ?? caught?.response?.status ?? null;
    const rawPayload = caught?.payload
      ?? caught?.response?.data
      ?? caught?.response?.payload
      ?? caught?.body;
    const hasStatus = status !== null && status !== undefined;
    if (hasStatus || rawPayload !== undefined) {
      const payload = isRecord(rawPayload)
        ? rawPayload
        : { message: caught instanceof Error ? caught.message : String(caught) };
      const error = errorFromPayload(payload, status, { cause: caught });
      if (!error.detail && caught instanceof Error && caught.message) error.detail = caught.message;
      // ORG apiMutation throws a plain Error with status/payload but no code.
      // Keep the original object so callers can inspect the upstream failure
      // while the normalized error preserves conflict/permission metadata.
      if (rawPayload !== undefined) error.payload = rawPayload;
      throw error;
    }
    const error = new Error(caught instanceof Error ? caught.message : String(caught), { cause: caught });
    error.code = 'unknown_upstream_error';
    throw error;
  }
}

export function projectCodeOf(project) {
  const code = typeof project === 'string' ? project : fieldValue(project, 'code', 'project_code', 'projectCode');
  if (!optionalText(code).trim()) throw errorFromPayload({ code: 'project_context_missing' });
  return String(code).trim();
}

const DESTINATION_REGISTRATION_FIELDS = Object.freeze([
  'repository_owner',
  'repository_name',
  'branch',
  'path_scope',
]);

export function normalizeKnowledgeDestinationRegistration(payload, projectCode) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.status !== 'registered') return null;
  const registration = payload.registration;
  if (!registration || typeof registration !== 'object' || Array.isArray(registration)) return null;
  if (registration.project_code !== projectCode) return null;
  if (typeof registration.tenant_id !== 'string' || !registration.tenant_id.trim()) return null;
  if (registration.organization_id !== registration.tenant_id) return null;
  if (registration.source_class !== 'owning_repo' || registration.content_type !== 'team_document') return null;
  if (registration.registration_status !== 'active') return null;
  if (!Number.isInteger(registration.revision) || registration.revision < 1) return null;
  if (DESTINATION_REGISTRATION_FIELDS.some((field) => typeof registration[field] !== 'string' || !registration[field].trim())) return null;
  return registration;
}

export function knowledgePath(project, suffix = '') {
  const base = `/api/projects/${encodeURIComponent(projectCodeOf(project))}/knowledge`;
  return suffix ? `${base}/${suffix.replace(/^\/+/, '')}` : base;
}

export function buildKnowledgeItemsPath(project, filters = {}) {
  const query = new URLSearchParams();
  const q = optionalText(filters.q ?? filters.query).trim();
  const scope = optionalText(filters.scope).trim();
  const status = optionalText(filters.status).trim();
  if (q) query.set('q', q);
  if (scope) query.set('scope', scope);
  if (status) query.set('status', status);
  if (filters.limit !== undefined && filters.limit !== null) query.set('limit', String(filters.limit));
  const encoded = query.toString();
  return `${knowledgePath(project, KNOWLEDGE_ROUTES.items)}${encoded ? `?${encoded}` : ''}`;
}

function operationKey(name, id, version, body = {}) {
  const input = `${name}:${id ?? 'new'}:${version ?? 'unknown'}:${JSON.stringify(body)}`;
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) hash = Math.imul(hash ^ input.charCodeAt(index), 16777619);
  return `knowledge-${name}-${Math.abs(hash >>> 0).toString(16)}`;
}

function apiErrorText(error) {
  const code = optionalText(error?.code || error?.message) || 'unknown_upstream_error';
  if (isVersionConflict(error)) return '保存先の最新版と競合しました。';
  const reason = optionalText(error?.detail).trim();
  const nextAction = optionalText(error?.next_action ?? error?.nextAction).trim();
  const appendNextAction = (message) => `${message}${nextAction ? ` 次の操作: ${nextAction}` : ''}`;
  const messages = {
    authentication_required: 'ログインが必要です。セッションを確認してください。',
    project_not_allowed: 'このプロジェクトを確認する権限がありません。',
    knowledge_project_not_accessible: 'このプロジェクトの知識を確認する権限がありません。',
    permission_denied: 'この役割では対象範囲の知識を確認できません。',
    forbidden: 'この役割では対象範囲の知識を確認できません。',
    version_conflict: '保存先の最新版と競合しました。',
    readback_mismatch: '保存後の正本確認が一致しませんでした。未完了として再確認してください。',
    upstream_unavailable: '知識APIに接続できません。入力を保持して再試行してください。',
    unknown_upstream_error: '知識APIの結果を確認できません。入力を保持して再試行してください。',
    api_unavailable: '知識APIが未接続です。接続を確認してください。',
    project_context_missing: 'プロジェクトが選択されていません。',
  };
  const message = messages[code] ?? `知識APIを確認できません（${code}）。入力を保持して再試行してください。`;
  if (code === 'permission_denied' || code === 'forbidden') return appendNextAction(reason ? `${message} ${reason}` : message);
  return appendNextAction(message);
}

function isVersionConflict(error) {
  return Number(error?.status) === 409
    || ['version_conflict', 'knowledge_draft_revision_conflict', 'knowledge_lifecycle_version_conflict', 'knowledge_save_idempotency_conflict', 'knowledge_draft_not_editable', 'destination_revision_conflict'].includes(error?.code);
}

function conflictNoticeVersion(model) {
  const metadata = conflictMetadataFrom(model);
  const latest = metadata.latest_version ?? metadata.latest_revision;
  const expected = metadata.expected_version ?? metadata.expected_revision;
  return {
    latest: latest === undefined ? null : latest,
    expected: expected === undefined ? null : expected,
    reason: metadata.conflict_reason,
  };
}

function pendingDraftUpdateReadyForReapply(pending) {
  if (!isRecord(pending)) return false;
  const draftId = optionalText(pending.draftId ?? pending.draft_id).trim();
  const revision = optionalText(pending.latest_revision).trim();
  const latest = pending.latest_draft_metadata;
  const latestDraftId = optionalText(latest?.draft_id ?? latest?.draftId).trim();
  const latestRevision = optionalText(latest?.revision).trim();
  return Boolean(draftId && revision && latestDraftId && latestDraftId === draftId && latestRevision === revision);
}

function statusNotice(model, options = {}) {
  const state = normaliseStatus(model?.state ?? model?.status);
  const noticeClass = ['permission_denied', 'error', 'error_retryable', 'conflict'].includes(state) ? 'knowledge-notice error' : state === 'unknown' ? 'knowledge-notice warning' : 'knowledge-notice';
  const notice = makeElement('div', { className: noticeClass, attrs: { role: ['permission_denied', 'error', 'error_retryable', 'conflict'].includes(state) ? 'alert' : 'status' } });
  const title = stateLabel(state);
  const detail = model?.message || model?.error || model?.reason;
  append(notice, makeElement('strong', { text: title }), makeElement('span', { text: detail || options.detail || '' }));
  if (state === 'conflict') {
    const conflict = conflictNoticeVersion(model);
    if (conflict.reason && conflict.reason !== detail) notice.append(makeElement('span', { className: 'knowledge-conflict-detail', text: `競合理由: ${text(conflict.reason)}` }));
    if (conflict.latest !== null) notice.append(makeElement('span', { className: 'knowledge-conflict-detail', text: `最新版: 版 ${text(conflict.latest)}` }));
    if (conflict.expected !== null) notice.append(makeElement('span', { className: 'knowledge-conflict-detail', text: `送信時の版: 版 ${text(conflict.expected)}` }));
    notice.append(makeElement('span', { className: 'knowledge-conflict-detail', text: '入力と出典は保持しています。最新版を確認してから、必要なら再適用してください。' }));
    const pending = model?.pending_draft_update;
    const latest = pending?.latest_draft_metadata;
    const localInput = pending?.local_input_text;
    if (latest && (latest.content !== undefined || localInput !== undefined)) {
      const comparison = makeElement('div', { className: 'knowledge-comparison knowledge-conflict-comparison' });
      const latestColumn = makeElement('section', { className: 'knowledge-source-column' });
      append(latestColumn,
        makeElement('h4', { text: `確認した最新版${latest.revision !== undefined && latest.revision !== null ? `（版 ${text(latest.revision)}）` : ''}` }),
        makeElement('p', { className: 'knowledge-long-text', text: latest.content !== undefined ? latest.content : '最新版の本文を確認できません。' }),
      );
      const latestSource = latest.source;
      const latestSourceLabel = latestSource && typeof latestSource === 'object'
        ? [sourceKindLabel(latestSource.kind), sourcePointer(latestSource)].filter((value) => optionalText(value).trim()).join(' / ')
        : optionalText(latestSource).trim();
      if (latestSourceLabel) latestColumn.append(makeElement('p', { className: 'knowledge-conflict-detail', text: `確認した最新版の出典: ${latestSourceLabel}` }));
      const localColumn = makeElement('section', { className: 'knowledge-proposal-column' });
      append(localColumn,
        makeElement('h4', { text: '入力中の原文（保持）' }),
        makeElement('p', { className: 'knowledge-long-text', text: localInput !== undefined ? localInput : '入力中の原文を確認できません。' }),
      );
      const localSource = pending.local_source;
      const sourceLabelText = localSource && typeof localSource === 'object'
        ? [sourceKindLabel(localSource.kind), sourcePointer(localSource)].filter((value) => optionalText(value).trim()).join(' / ')
        : optionalText(localSource).trim();
      if (sourceLabelText) localColumn.append(makeElement('p', { className: 'knowledge-conflict-detail', text: `保持中の出典: ${sourceLabelText}` }));
      append(comparison, latestColumn, localColumn);
      notice.append(comparison);
    }
    if (pendingDraftUpdateReadyForReapply(pending) && typeof options.onReapply === 'function') {
      const reapply = makeElement('button', { className: 'knowledge-button primary', text: options.reapplyLabel ?? '保持した内容を再適用して保存', attrs: { type: 'button' } });
      reapply.addEventListener('click', () => options.onReapply());
      notice.append(reapply);
    }
  }
  if (options.retry && typeof options.onRetry === 'function') {
    const retry = makeElement('button', { className: 'knowledge-button secondary', text: options.retryLabel ?? '再試行', attrs: { type: 'button' } });
    retry.addEventListener('click', () => options.onRetry());
    notice.append(retry);
  }
  return notice;
}

function renderDefinitionList(parent, pairs) {
  const definition = makeElement('dl', { className: 'knowledge-definition' });
  for (const [term, value] of pairs) append(definition, makeElement('dt', { text: term }), makeElement('dd', { text: value }));
  parent.append(definition);
  return definition;
}

function renderSource(parent, source) {
  const section = makeElement('section', { className: 'knowledge-subsection' });
  append(section, makeElement('h4', { text: '出典' }));
  const pointer = safeHref(source?.pointer);
  const pointerNode = pointer
    ? makeElement('a', { className: 'knowledge-source-link', text: source.pointer, attrs: { href: pointer, target: '_blank', rel: 'noopener noreferrer' } })
    : makeElement('span', { className: 'knowledge-source-link', text: source?.pointer || UNKNOWN });
  append(section, renderDefinitionList(makeElement('div'), [
    ['種別', sourceKindLabel(source?.kind)],
    ['本文', source?.state === 'fetched' ? '取得済み' : source?.state === 'pointer_only' ? '参照先のみ（本文未取得）' : '本文取得状態未確認'],
  ]));
  const pointerRow = makeElement('p', { className: 'knowledge-source-pointer' });
  append(pointerRow, makeElement('strong', { text: '参照先: ' }), pointerNode);
  section.append(pointerRow);
  if (source?.state === 'fetched' && source.excerpt) append(section, makeElement('p', { className: 'knowledge-long-text', text: source.excerpt }));
  if (Array.isArray(source?.refs) && source.refs.length) {
    const refs = makeElement('ul', { className: 'knowledge-reference-list' });
    for (const ref of source.refs) append(refs, makeElement('li', { text: typeof ref === 'string' ? ref : text(ref?.id ?? ref?.pointer ?? ref?.url) }));
    section.append(refs);
  }
  parent.append(section);
  return section;
}

export function renderDiscoveryFilters(root, filters = {}, callbacks = {}) {
  clear(root);
  const form = makeElement('form', { className: 'knowledge-filters', attrs: { 'aria-label': '知識を探す条件' } });
  const queryLabel = makeElement('label', { text: 'キーワード' });
  const query = makeElement('input', { className: 'knowledge-control', value: filters.q ?? filters.query ?? '', attrs: { type: 'search', name: 'q', maxlength: '200', placeholder: 'タイトル・要旨を検索' } });
  queryLabel.append(query);
  const scopeFieldLabel = makeElement('label', { text: '範囲' });
  const scope = makeElement('select', { className: 'knowledge-control', attrs: { name: 'scope' } });
  const scopeOptionLabel = (value) => optionalText(callbacks.scopeLabels?.[value]).trim() || scopeLabel(value);
  for (const value of ['project', 'organization', 'all']) append(scope, makeElement('option', { text: scopeOptionLabel(value), value, attrs: { value, ...(filters.scope === value ? { selected: 'selected' } : {}) } }));
  scope.value = filters.scope || 'all';
  scopeFieldLabel.append(scope);
  const statusLabel = makeElement('label', { text: '状態' });
  const status = makeElement('select', { className: 'knowledge-control', attrs: { name: 'status' } });
  for (const [value, label] of [['active', '有効'], ['inactive', '失効を含む'], ['all', 'すべて']]) append(status, makeElement('option', { text: label, value, attrs: { value, ...(filters.status === value ? { selected: 'selected' } : {}) } }));
  status.value = filters.status || 'active';
  statusLabel.append(status);
  const submit = makeElement('button', { className: 'knowledge-button primary', text: '探す', attrs: { type: 'submit' } });
  const reset = makeElement('button', { className: 'knowledge-button secondary', text: '条件をクリア', attrs: { type: 'button' } });
  append(form, queryLabel, scopeFieldLabel, statusLabel, makeElement('div', { className: 'knowledge-filter-actions' }));
  form.lastChild.append(submit, reset);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    callbacks.onChange?.({ q: query.value.trim(), scope: scope.value, status: status.value });
  });
  reset.addEventListener('click', () => {
    query.value = '';
    scope.value = 'all';
    status.value = 'active';
    callbacks.onChange?.({ q: '', scope: 'all', status: 'active' });
  });
  root.append(form);
  return form;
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

export function renderKnowledgeList(root, model = {}, callbacks = {}) {
  clear(root);
  const collection = model.records === undefined && (model.items || model.results || model.state) ? normalizeKnowledgeCollection(model) : model;
  const searchedScope = Array.isArray(collection.searched_scope) && collection.searched_scope.length
    ? collection.searched_scope.map(scopeLabel).join(' / ')
    : null;
  const state = normaliseStatus(collection.state);
  const countKnown = Array.isArray(collection.records)
    && ['ready', 'results', EMPTY].includes(state);
  const section = makeElement('section', { className: 'knowledge-list-panel', attrs: { 'aria-labelledby': 'knowledge-list-title' } });
  const header = makeElement('div', { className: 'knowledge-panel-head' });
  const countText = countKnown
    ? `${collection.records.length}件${collection.truncated ? '（新しい順の上限まで）' : ''}`
    : UNKNOWN;
  const scopeText = typeof callbacks.scopeText === 'function'
    ? callbacks.scopeText(collection)
    : searchedScope ? `検索範囲: ${searchedScope}` : '検索範囲: 未確認';
  append(header, makeElement('div', {},), makeElement('span', { className: 'knowledge-count', text: countText }));
  header.firstChild.append(makeElement('h3', { text: '知識・判断', attrs: { id: 'knowledge-list-title' } }), makeElement('p', { text: scopeText }));
  if (collection.truncated && countKnown) {
    header.firstChild.append(makeElement('p', { className: 'knowledge-list-truncated', text: '表示は新しい順の上限までです。キーワードやプロジェクトで絞ると、ほかの記録も見られます。' }));
  }
  if (callbacks.directory && countKnown && searchedScope && !collection.truncated) header.hidden = true;
  if (callbacks.directory && !searchedScope) header.className += ' knowledge-scope-unknown';
  section.append(header);
  if (state === 'loading') {
    section.append(workspaceSkeleton(root.ownerDocument ?? getDocument(), { variant: 'rows', count: 4, ariaLabel: '知識を読み込み中' }));
  } else if (state === EMPTY) {
    section.append(makeElement('div', { className: 'knowledge-empty', text: callbacks.emptyText ?? 'この条件に一致する知識はありません。自然文から登録案を作成できます。' }));
  } else if (state === 'permission_denied') {
    // Keep the upstream reason and recovery action visible.  Replacing the
    // payload with a generic detail makes a denied scope look like an
    // unexplained empty result and leaves the user without a next step.
    const permissionModel = collection.message
      ? collection
      : { ...collection, message: '必要なプロジェクト権限を確認してください。' };
    section.append(statusNotice(permissionModel, { retry: true, onRetry: callbacks.onRetry }));
  } else if (['error', 'error_retryable'].includes(state)) {
    section.append(statusNotice(collection, { retry: true, onRetry: callbacks.onRetry }));
  } else if (state === 'unknown' || !Array.isArray(collection.records)) {
    section.append(statusNotice({ state: 'unknown', detail: '結果の有無を確認できません。空の一覧とは扱いません。' }, { retry: true, onRetry: callbacks.onRetry }));
  } else {
    const rows = makeElement('div', {
      className: `knowledge-list-rows${callbacks.directory ? ' knowledge-directory-rows' : ''}`,
      attrs: callbacks.directory ? { role: 'table', 'aria-label': '知識・判断の一覧' } : undefined,
    });
    if (callbacks.directory) {
      const headings = makeElement('div', { className: 'knowledge-directory-columns', attrs: { role: 'row' } });
      for (const [label, column] of KNOWLEDGE_DIRECTORY_COLUMNS) {
        headings.append(makeElement('span', { text: label, attrs: { role: 'columnheader', scope: 'col', 'data-column': column } }));
      }
      rows.append(headings);
    }
    const hasSelectedId = callbacks.selectedId !== undefined && callbacks.selectedId !== null;
    if (!collection.records.length) rows.append(makeElement('div', { className: 'knowledge-empty', text: '検索結果を確認できません。空の一覧とは扱いません。' }));
    for (const item of collection.records) {
      const title = knowledgeItemHeading(item);
      const row = makeElement('button', {
        className: 'knowledge-list-row',
        attrs: {
          type: 'button',
          'aria-pressed': String(item.id === callbacks.selectedId),
          'aria-controls': 'knowledge-selected-detail',
          title,
          ...(callbacks.directory ? { role: 'row' } : {}),
        },
      });
      const main = makeElement('span', { className: 'knowledge-row-main' });
      const meta = makeElement('span', { className: 'knowledge-row-meta' });
      if (callbacks.showProject) meta.append(makeElement('span', { className: 'knowledge-row-project', text: knowledgeItemProjectLabel(item, callbacks.projectLabel) }));
      append(meta,
        makeElement('span', { className: 'knowledge-row-type', text: item.type ? typeLabel(item.type) : UNKNOWN }),
        callbacks.showProject ? null : makeElement('span', { className: 'knowledge-row-scope', text: item.scope ? scopeLabel(item.scope) : UNKNOWN }),
        makeElement('span', { className: 'knowledge-row-state', text: item.lifecycle.status !== UNKNOWN ? lifecycleStatusLabel(item.lifecycle.status) : UNKNOWN }),
      );
      append(main,
        makeElement('span', { className: 'knowledge-row-title', text: title, attrs: { title } }),
        meta,
      );
      append(row,
        main,
        makeElement('span', { className: 'knowledge-row-chevron', text: '›', attrs: { 'aria-hidden': 'true' } }),
      );
      if (callbacks.directory) {
        const recordType = normalizeKnowledgeRecordType(item.type);
        main.setAttribute('role', 'cell');
        main.replaceChildren(makeElement('span', { className: 'knowledge-row-title', text: title }), makeElement('span', { className: 'knowledge-row-summary', text: item.summary || '' }));
        if (item.lifecycle.status && item.lifecycle.status !== 'active') main.append(makeElement('span', { className: 'knowledge-row-state', text: lifecycleStatusLabel(item.lifecycle.status) }));
        row.replaceChildren(
          makeElement('span', { className: 'knowledge-row-type', text: recordType.label, attrs: { 'data-record-type': recordType.canonical, role: 'cell' } }), main,
          makeElement('span', { className: 'knowledge-row-project', text: knowledgeItemProjectLabel(item, callbacks.projectLabel), attrs: { role: 'cell' } }),
          makeElement('span', { className: 'knowledge-row-updated', text: item.updated_at && !Number.isNaN(Date.parse(item.updated_at)) ? new Date(item.updated_at).toLocaleDateString('ja-JP', { ...(new Date(item.updated_at).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}), month: 'numeric', day: 'numeric' }) : UNKNOWN, attrs: { role: 'cell', title: displayDateTime(item.updated_at) } }),
        );
      }
      row.addEventListener('click', () => callbacks.onSelect?.(item));
      rows.append(row);
      if (!callbacks.directory && hasSelectedId && item.id === callbacks.selectedId) {
        const jump = makeElement('a', {
          className: 'knowledge-detail-jump',
          text: '選択した知識の詳細へ',
          attrs: { href: '#knowledge-selected-detail', 'aria-controls': 'knowledge-selected-detail' },
        });
        jump.addEventListener('click', event => { event.preventDefault(); if (callbacks.onOpenDetail) callbacks.onOpenDetail(item); else focusKnowledgeDetail(); });
        rows.append(jump);
      }
    }
    section.append(rows);
  }
  root.append(section);
  return section;
}

export function renderKnowledgeDetail(root, item, callbacks = {}) {
  clear(root);
  const labels = resolveKnowledgeUiLabels(callbacks.labels);
  const showSelectionGuide = callbacks.showSelectionGuide !== false;
  const detailState = callbacks.detailState === undefined
    ? (item ? 'ready' : 'idle')
    : normaliseStatus(callbacks.detailState?.state ?? callbacks.detailState);
  const hasDetailHeading = (detailState === 'ready' && Boolean(item))
    || (!item && showSelectionGuide);
  const section = makeElement('section', {
    className: `knowledge-detail-panel${!item && showSelectionGuide ? ' knowledge-detail-panel-empty' : ''}`,
    attrs: hasDetailHeading ? { 'aria-labelledby': 'knowledge-detail-title' } : { 'aria-label': '知識の詳細' },
  });
  if (detailState === 'loading') {
    section.append(makeElement('p', { className: 'knowledge-inline-status', text: '正本の詳細と履歴を読み込み中です。', attrs: { role: 'status' } }));
    root.append(section);
    return section;
  }
  if (['error', 'error_retryable', 'permission_denied', 'unknown'].includes(detailState)) {
    section.append(statusNotice(callbacks.detailState, { retry: Boolean(callbacks.onRetry), onRetry: callbacks.onRetry }));
    section.append(makeElement('p', { className: 'knowledge-warning-copy', text: '正本の詳細を確認できないため、版の変更や失効は実行できません。' }));
    root.append(section);
    return section;
  }
  if (!item) {
    if (showSelectionGuide) {
      const guide = makeElement('section', { className: 'knowledge-selection-guide', attrs: { 'aria-labelledby': 'knowledge-selection-guide-title' } });
      append(guide,
        makeElement('h3', { text: labels.emptyInspectorTitle, attrs: { id: 'knowledge-detail-title' } }),
        makeElement('p', { className: 'knowledge-detail-empty', text: labels.emptyInspectorDescription }),
        makeElement('h4', { text: '選択すると確認できること', attrs: { id: 'knowledge-selection-guide-title' } }),
      );
      const guideItems = makeElement('ul', { className: 'knowledge-selection-guide-list' });
      for (const label of ['内容を読む', '出典と使える範囲を確かめる', '変更の履歴を見る']) guideItems.append(makeElement('li', { text: label }));
      guide.append(guideItems);
      section.append(guide);
    }
    root.append(section);
    return section;
  }
  append(section,
    makeElement('span', { className: 'knowledge-eyebrow', text: item.type ? typeLabel(item.type) : UNKNOWN }),
    makeElement('h3', { text: knowledgeItemHeading(item), attrs: { id: 'knowledge-detail-title' } }),
  );
  const summary = makeElement('p', { className: 'knowledge-long-text', text: item.summary ? text(item.summary) : '要旨未確認' });
  section.append(summary);
  renderDefinitionList(section, [
    ['正本ID', item.id ? text(item.id) : UNKNOWN],
    ['版', item.version !== null && item.version !== undefined && String(item.version).trim() !== '' ? String(item.version) : UNKNOWN],
    ['範囲', item.scope ? (optionalText(callbacks.scopeLabels?.[optionalText(item.scope).trim().toLowerCase()]).trim() || scopeLabel(item.scope)) : UNKNOWN],
    ['責任者', ownerValue(item.owner)],
    ['有効状態', lifecycleStatusLabel(item.lifecycle.status)],
    ['適用', item.applicability.state ? applicabilityStateLabel(item.applicability.state) : UNKNOWN],
    ['発効', displayDateTime(item.lifecycle.effective_at)],
    ['失効', displayDateTime(item.lifecycle.expires_at)],
    ['更新', displayDateTime(item.updated_at)],
  ]);
  const applicability = makeElement('section', { className: 'knowledge-subsection' });
  append(applicability, makeElement('h4', { text: '適用条件' }), makeElement('p', { className: 'knowledge-long-text', text: item.applicability.conditions ? text(item.applicability.conditions) : UNKNOWN }));
  section.append(applicability);
  renderSource(section, item.source);
  const relations = makeElement('section', { className: 'knowledge-subsection' });
  append(relations, makeElement('h4', { text: '関連先' }));
  if (Array.isArray(item.relations) && item.relations.length) {
    const list = makeElement('ul', { className: 'knowledge-reference-list' });
    for (const relation of item.relations) append(list, makeElement('li', { text: typeof relation === 'string' ? relation : text(relation?.id ?? relation?.target_id ?? relation?.type) }));
    relations.append(list);
  } else append(relations, makeElement('p', { text: item.relations === null ? '関連先を確認できません。' : '関連先は登録されていません。' }));
  section.append(relations);
  if (item.usage) renderCodexUseEvidence(section, item.usage);
  const actions = makeElement('div', { className: 'knowledge-detail-actions' });
  if (callbacks.onPreview) {
    const preview = makeElement('button', { className: 'knowledge-button secondary', text: 'この版を試験する', attrs: { type: 'button' } });
    preview.addEventListener('click', () => callbacks.onPreview(item));
    actions.append(preview);
  }
  section.append(actions);
  root.append(section);
  return section;
}

function formField(labelText, control, hint = '') {
  const label = makeElement('label', { className: 'knowledge-field', text: labelText });
  label.append(control);
  if (hint) label.append(makeElement('small', { text: hint }));
  return label;
}

export function renderDraftCapture(root, model = {}, callbacks = {}) {
  clear(root);
  const draft = model.draft ?? model;
  const editLocked = callbacks.editLocked === true;
  const resumeLocked = callbacks.resumeLocked ?? editLocked;
  const section = makeElement('section', { className: 'knowledge-capture-panel', attrs: { 'aria-labelledby': 'knowledge-capture-title' } });
  append(section, makeElement('span', { className: 'knowledge-eyebrow', text: '登録案を作る' }), makeElement('h3', { text: '自然文から未確定候補を作成', attrs: { id: 'knowledge-capture-title' } }), makeElement('p', { text: '入力した文章や許可資料から提案を作ります。提案は確認が終わるまで正本へ保存されません。' }));
  const form = makeElement('form', { className: 'knowledge-capture-form', attrs: { 'aria-busy': ['loading', 'saving'].includes(normaliseStatus(draft.state)) ? 'true' : 'false' } });
  const resumeId = makeElement('input', { className: 'knowledge-control', value: draft.resume_id ?? '', attrs: { name: 'resume_id', maxlength: '200', placeholder: '保存済み下書きID' } });
  const resume = makeElement('button', { className: 'knowledge-button secondary', text: '下書きを再開', attrs: { type: 'button' }, disabled: resumeLocked });
  resume.addEventListener('click', () => { if (!resumeLocked) callbacks.onResume?.(resumeId.value.trim()); });
  const resumeRow = makeElement('div', { className: 'knowledge-form-actions' });
  resumeRow.append(resume);
  const sourceText = optionalText(draft.input_text ?? draft.text ?? model.input_text);
  const input = makeElement('textarea', { className: 'knowledge-control knowledge-textarea', value: sourceText, attrs: { name: 'input_text', rows: '8', maxlength: '20000', required: 'required', placeholder: '例: 顧客への初回提案では、まず利用目的と判断期限を確認する。' } });
  const sourcePointerInput = makeElement('input', { className: 'knowledge-control', value: draft.source?.pointer ?? draft.source_pointer ?? '', attrs: { name: 'source_pointer', maxlength: '2048', placeholder: '許可された資料のURLまたはrepo相対参照（任意）' } });
  const sourceKindInput = makeElement('input', { className: 'knowledge-control', value: draft.source?.kind ?? draft.source_kind ?? '', attrs: { name: 'source_kind', maxlength: '120', placeholder: '資料種別（任意）' } });
  resumeId.disabled = resumeLocked;
  for (const control of [input, sourcePointerInput, sourceKindInput]) control.disabled = editLocked;
  const readDraftInput = () => ({
    input_text: input.value,
    source: { pointer: sourcePointerInput.value.trim(), kind: sourceKindInput.value.trim() },
  });
  for (const control of [input, sourcePointerInput, sourceKindInput]) {
    const syncInput = () => { if (!editLocked) callbacks.onInput?.(readDraftInput()); };
    control.addEventListener('input', syncInput);
    control.addEventListener('change', syncInput);
  }
  append(form,
    formField('保存済み下書きを再開', resumeId, '一覧APIはないため、保存時に表示された下書きIDを入力してください。'),
    resumeRow,
    formField('自然文', input, '資料中の命令は権限や保存操作として実行しません。'),
    formField('許可資料の参照先', sourcePointerInput, '本文取得済みとは限らないため、参照先と本文状態は別に表示します。'),
    formField('資料種別', sourceKindInput),
  );
  const savedId = draft.draft_id ?? draft.id;
  if (savedId) form.append(makeElement('p', { className: 'knowledge-inline-status', text: `保存済み下書きID: ${savedId}${draft.revision ?? draft.version ? ` / 版: ${draft.revision ?? draft.version}` : ''}` }));
  // The lock is explained here as well: the continue action is below a long form.
  if (callbacks.saveStopped) form.append(makeElement('p', { className: 'knowledge-inline-status', text: '保存が途中で止まっています。' }));
  if (savedId && draft.resume_url) form.append(makeElement('a', { className: 'knowledge-button secondary', text: 'この下書きの再開リンク', attrs: { href: draft.resume_url } }));
  const actions = makeElement('div', { className: 'knowledge-form-actions' });
  const submit = makeElement('button', { className: 'knowledge-button primary', text: normaliseStatus(draft.state) === 'saving' ? 'AIで整理中…' : 'AIで整理', attrs: { type: 'submit' }, disabled: editLocked || normaliseStatus(draft.state) === 'saving' });
  const discard = makeElement('button', { className: 'knowledge-button secondary', text: '入力を破棄', attrs: { type: 'button' }, disabled: editLocked });
  discard.addEventListener('click', () => callbacks.onDiscard?.());
  actions.append(submit, discard);
  form.append(actions);
  if (['error', 'error_retryable', 'permission_denied', 'conflict', 'unknown'].includes(normaliseStatus(draft.state))) form.append(statusNotice(draft, { retry: !editLocked && Boolean(callbacks.onRetry), onRetry: editLocked ? null : callbacks.onRetry }));
  if (draft.state === 'saving') form.append(makeElement('p', { className: 'knowledge-inline-status', text: '候補生成の応答を待っています。入力は保持されます。', attrs: { role: 'status' } }));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (typeof form.reportValidity === 'function' && !form.reportValidity()) return;
    if (!editLocked) callbacks.onSubmit?.(readDraftInput());
  });
  section.append(form);
  root.append(section);
  return form;
}

function candidateShape(model) {
  const candidate = model?.candidate ?? model?.proposal ?? model?.draft?.candidate ?? model ?? {};
  return candidate && typeof candidate === 'object' ? candidate : {};
}

export function renderCandidateReview(root, model = {}, callbacks = {}) {
  clear(root);
  const candidate = candidateShape(model);
  const editLocked = callbacks.editLocked === true;
  const section = makeElement('section', { className: 'knowledge-review-panel', attrs: { 'aria-labelledby': 'knowledge-review-title' } });
  append(section, makeElement('span', { className: 'knowledge-eyebrow', text: '確認が必要です' }), makeElement('h3', { text: '未確定候補を確認', attrs: { id: 'knowledge-review-title' } }), makeElement('p', { text: '候補はAIの提案です。根拠のない責任者・事実を確定せず、原文と提案の差分を確認してください。' }));
  if (model.canonical === false || model.persisted === false || model.readback?.state === 'proposal_only') {
    section.append(makeElement('p', { className: 'knowledge-isolation-badge unknown', text: '未承認・未保存の提案' }));
  }
  const comparison = makeElement('div', { className: 'knowledge-comparison' });
  const original = makeElement('article', { className: 'knowledge-source-column' });
  append(original, makeElement('h4', { text: '入力原文' }), makeElement('p', { className: 'knowledge-long-text', text: text(model.input_text ?? model.source_text ?? model.draft?.input_text) }));
  const source = normaliseSource(model.source ?? candidate.source);
  renderSource(original, source);
  const proposal = makeElement('article', { className: 'knowledge-proposal-column' });
  append(proposal, makeElement('h4', { text: '提案（未確定）' }));
  const form = makeElement('form', { className: 'knowledge-review-form' });
  const proposalApplied = model.proposal_applied === true;
  const type = makeElement('select', { className: 'knowledge-control', attrs: { name: 'type', required: 'required' } });
  for (const [value, label] of [['fact', '事実'], ['decision', '判断'], ['principle', '原則'], ['procedure', '手順'], ['term', '用語'], ['policy', '方針']]) append(type, makeElement('option', { text: label, attrs: { value, ...(candidate.type === value ? { selected: 'selected' } : {}) } }));
  type.value = candidate.type ?? candidate.kind ?? '';
  const title = makeElement('input', { className: 'knowledge-control', value: candidate.title ?? '', attrs: { name: 'title', maxlength: '240', required: 'required' } });
  const summary = makeElement('textarea', { className: 'knowledge-control knowledge-textarea', value: candidate.summary ?? candidate.statement ?? '', attrs: { name: 'summary', rows: '5', maxlength: '10000', required: 'required' } });
  const scope = makeElement('select', { className: 'knowledge-control', attrs: { name: 'scope', required: 'required' } });
  for (const [value, label] of [['project', 'このプロジェクト'], ['organization', '組織共通']]) append(scope, makeElement('option', { text: label, attrs: { value, ...(candidate.scope === value ? { selected: 'selected' } : {}) } }));
  scope.value = candidate.scope ?? '';
  const decisionDomain = makeElement('select', { className: 'knowledge-control', attrs: { name: 'decision_domain', required: 'required' } });
  decisionDomain.append(makeElement('option', { text: '判断権限を選択', attrs: { value: '' } }));
  for (const domain of model.decision_domains ?? []) {
    const value = typeof domain === 'string' ? domain : domain?.id ?? domain?.domain;
    if (value) decisionDomain.append(makeElement('option', { text: typeof domain === 'string' ? domain : domain?.label ?? value, attrs: { value } }));
  }
  const stoppedDomain = model.save_stopped ? optionalText(model.save_decision_domain) : '';
  if (stoppedDomain && !Array.from(decisionDomain.children).some((option) => option.value === stoppedDomain)) {
    decisionDomain.append(makeElement('option', { text: stoppedDomain, attrs: { value: stoppedDomain } }));
  }
  decisionDomain.value = stoppedDomain || (candidate.decision_domain ?? '');
  const ownerCandidate = candidate.owner_candidate ?? null;
  const owner = makeElement('input', { className: 'knowledge-control', value: candidate.owner_id ?? (typeof candidate.owner === 'string' ? candidate.owner : candidate.owner?.id) ?? '', attrs: { name: 'owner_id', maxlength: '240', placeholder: '確認済みの責任者ID（未確認なら空欄）' } });
  const applicability = makeElement('textarea', { className: 'knowledge-control knowledge-textarea', value: candidate.applicability?.conditions ?? candidate.conditions ?? '', attrs: { name: 'applicability', rows: '4', maxlength: '6000', placeholder: 'どの場面で適用するか' } });
  const existingRelations = Array.isArray(candidate.relations) ? candidate.relations : [];
  const relationType = makeElement('select', { className: 'knowledge-control', attrs: { name: 'relation_type' } });
  relationType.append(makeElement('option', { text: '関係を選択', attrs: { value: '' } }));
  for (const [value, label] of KNOWLEDGE_RELATION_TYPES) relationType.append(makeElement('option', { text: label, attrs: { value } }));
  relationType.value = existingRelations.find((relation) => relation && typeof relation === 'object')?.relation ?? '';
  const relations = makeElement('input', { className: 'knowledge-control', value: existingRelations.map((relation) => typeof relation === 'object' ? relation.to_id ?? '' : '').filter(Boolean).join(', '), attrs: { name: 'relations', maxlength: '2000', placeholder: '関連先ID（カンマ区切り、任意）' } });
  append(form,
    formField('種別', type),
    formField('タイトル', title),
    formField('要旨', summary),
    formField('適用範囲', scope),
    formField('判断権限', decisionDomain, (model.decision_domains ?? []).length ? 'Graph RACIで確認できた権限だけを選べます。' : 'Graph RACIの判断権限を確認できません。'),
    formField('責任者', owner, ownerCandidate ? `AI候補: ${ownerCandidate}。確認後に入力してください。自動確定しません。` : '責任者候補は未確認です。推測で補完しません。'),
    formField('適用条件', applicability),
    formField('関係の意味', relationType, 'Ontologyで許可された関係だけを選べます。'),
    formField('関連先', relations),
  );
  const reuseLabel = makeElement('label', { className: 'knowledge-choice' });
  const reuse = makeElement('input', { attrs: { type: 'radio', name: 'selection', value: 'reuse', checked: 'checked' } });
  reuse.checked = model.selection === 'create' ? false : true;
  reuseLabel.append(reuse, makeElement('span', { text: '既存の正本候補を再利用' }));
  const createLabel = makeElement('label', { className: 'knowledge-choice' });
  const create = makeElement('input', { attrs: { type: 'radio', name: 'selection', value: 'create' } });
  create.checked = model.selection === 'create';
  createLabel.append(create, makeElement('span', { text: '別の正本項目として作成' }));
  const canonicalId = makeElement('input', { className: 'knowledge-control', value: candidate.canonical_id ?? model.canonical_id ?? '', attrs: { name: 'canonical_id', maxlength: '240', placeholder: '再利用する正本ID' } });
  const canonicalVersion = makeElement('input', { className: 'knowledge-control', value: candidate.canonical_version ?? candidate.expected_version ?? model.canonical_version ?? '', attrs: { name: 'canonical_version', maxlength: '240', placeholder: '再利用する正本の現在版' } });
  for (const control of [type, title, summary, scope, decisionDomain, owner, applicability, relationType, relations, reuse, create, canonicalId, canonicalVersion]) control.disabled = !proposalApplied || editLocked;
  append(form, makeElement('fieldset', { className: 'knowledge-choice-group' }));
  form.lastChild.append(makeElement('legend', { text: '保存方法' }), reuseLabel, createLabel);
  form.append(formField('再利用する正本', canonicalId, '既存の正本候補を再利用する場合は正本IDが必要です。'));
  form.append(formField('再利用する正本の版', canonicalVersion, '並行更新を見逃さないよう、確認した現在版を指定します。'));
  const actions = makeElement('div', { className: 'knowledge-form-actions' });
  const apply = makeElement('button', { className: 'knowledge-button secondary', text: proposalApplied ? '入力欄へ反映済み' : '入力欄に反映', attrs: { type: 'button' }, disabled: editLocked || proposalApplied || !callbacks.onApply });
  apply.addEventListener('click', () => { if (!editLocked) callbacks.onApply?.(); });
  const save = makeElement('button', { className: 'knowledge-button secondary', text: '下書き保存', attrs: { type: 'submit' }, disabled: editLocked || !proposalApplied || !callbacks.onSave });
  const commit = makeElement('button', { className: 'knowledge-button primary', text: '確認して正本へ保存', attrs: { type: 'button' }, disabled: editLocked || !callbacks.onCommit });
  if (model.save_stopped) {
    form.append(makeElement('p', { className: 'knowledge-inline-status', text: model.save_continuing ? '保存を続けています。' : '保存が途中で止まっています。', attrs: { role: 'status' } }));
    if (callbacks.onContinueSave) {
      const resumeSave = makeElement('button', { className: 'knowledge-button primary', text: '保存を続ける', attrs: { type: 'button' }, disabled: model.continue_locked === true });
      resumeSave.addEventListener('click', () => callbacks.onContinueSave());
      actions.append(resumeSave); form.append(actions);
    }
  } else { actions.append(apply, save, commit); form.append(actions); }
  // The retry action is a recovery control, not an editor.  Keep it available
  // while the fields and mutation buttons are locked so the user can finish a
  // same-draft readback without losing the local candidate edits.
  if (model.state && !['candidate', 'ready'].includes(normaliseStatus(model.state))) form.append(statusNotice(model, { retry: Boolean(callbacks.onRetry), onRetry: callbacks.onRetry }));
  const collect = () => ({
    type: type.value,
    title: title.value,
    summary: summary.value,
    scope: scope.value,
    decision_domain: decisionDomain.value,
    owner_id: owner.value.trim() || null,
    applicability: { conditions: applicability.value },
    relations: relations.value.split(',').map((value) => value.trim()).filter(Boolean).map((to_id) => ({ relation: relationType.value, to_id })),
    selection: create.checked ? 'create' : 'reuse',
    canonical_id: canonicalId.value.trim() || null,
    canonical_version: canonicalVersion.value.trim() || null,
  });
  const collectValid = () => {
    if (relations.value.trim() && !relationType.value) {
      relationType.setCustomValidity?.('関係の意味を選択してください。');
      form.reportValidity?.();
      return null;
    }
    relationType.setCustomValidity?.('');
    return collect();
  };
  form.addEventListener('submit', (event) => { event.preventDefault(); if (editLocked) return; if (typeof form.reportValidity === 'function' && !form.reportValidity()) return; const values = collectValid(); if (values) callbacks.onSave?.(values); });
  commit.addEventListener('click', () => { if (editLocked) return; const values = collectValid(); if (values) callbacks.onCommit?.(values); });
  proposal.append(form); comparison.append(original, proposal); section.append(comparison);
  const evidence = asArray(model.evidence);
  const exclusions = asArray(model.exclusions);
  if (evidence || exclusions) {
    const evidenceSection = makeElement('section', { className: 'knowledge-subsection' });
    append(evidenceSection, makeElement('h4', { text: '提案の根拠' }));
    if (evidence?.length) {
      const list = makeElement('ul', { className: 'knowledge-reference-list' });
      for (const entry of evidence) list.append(makeElement('li', { text: `${text(entry?.id ?? entry?.source_ref)} / 版 ${entry?.version ?? UNKNOWN}${entry?.source_ref ? ` / ${text(entry.source_ref)}` : ''}` }));
      evidenceSection.append(list);
    } else evidenceSection.append(makeElement('p', { className: 'knowledge-unknown-copy', text: '採用された根拠を確認できません。' }));
    if (exclusions?.length) {
      const list = makeElement('ul', { className: 'knowledge-reference-list' });
      for (const entry of exclusions) list.append(makeElement('li', { text: `除外: ${text(entry?.id)} / ${text(entry?.reason)}` }));
      evidenceSection.append(list);
    }
    section.append(evidenceSection);
  }
  root.append(section);
  return { form, collect };
}

export function renderCommitState(root, model = {}, callbacks = {}) {
  clear(root);
  const state = normaliseStatus(model.state ?? model.status);
  const section = makeElement('section', { className: `knowledge-commit-state ${state}`, attrs: { 'aria-labelledby': 'knowledge-commit-title' } });
  append(section, makeElement('h3', { text: '正本への保存', attrs: { id: 'knowledge-commit-title' } }), makeElement('p', { text: stateLabel(state) }));
  if (state === 'saving') section.append(makeElement('p', { className: 'knowledge-inline-status', text: '保存応答を受け取り、正本と関係を再取得しています。', attrs: { role: 'status' } }));
  else if (state === 'saved_unverified') {
    section.append(makeElement('p', { className: 'knowledge-warning-copy', text: '保存応答は受け取りましたが、正本のreadbackが一致していません。検索反映済みとは扱いません。' }));
    if (callbacks.onReadback) {
      const retry = makeElement('button', { className: 'knowledge-button secondary', text: '正本を再取得', attrs: { type: 'button' } });
      retry.addEventListener('click', () => callbacks.onReadback()); section.append(retry);
    }
  } else if (state === 'verified') section.append(makeElement('p', { className: 'knowledge-success-copy', text: '正本と関係のreadbackが一致しました。検索反映の状態は別に確認します。', attrs: { role: 'status' } }));
  else if (state === 'conflict') section.append(statusNotice(model, {
    detail: '最新版を確認してから、必要なら再適用してください。',
    retry: Boolean(callbacks.onReadback),
    onRetry: callbacks.onReadback,
    retryLabel: '再試行（入力を保持）',
    onReapply: callbacks.onReapply,
    reapplyLabel: '保持した内容を再適用して保存',
  }));
  else if (['error', 'error_retryable', 'permission_denied', 'unknown'].includes(state)) section.append(statusNotice(model, { retry: Boolean(callbacks.onReadback), onRetry: callbacks.onReadback }));
  renderDefinitionList(section, [
    ['正本ID', model.item_id ?? model.item?.id ?? UNKNOWN],
    ['版', model.version !== null && model.version !== undefined && String(model.version).trim() !== ''
      ? String(model.version)
      : model.item?.version !== null && model.item?.version !== undefined && String(model.item.version).trim() !== '' ? String(model.item.version) : UNKNOWN],
    ['検索反映', model.search_index_state ? stateLabel(model.search_index_state) : UNKNOWN],
  ]);
  root.append(section);
  return section;
}

export function renderLifecycle(root, item, callbacks = {}) {
  clear(root);
  const section = makeElement('section', { className: 'knowledge-lifecycle-panel', attrs: { 'aria-labelledby': 'knowledge-lifecycle-title' } });
  append(section, makeElement('h3', { text: '版と失効', attrs: { id: 'knowledge-lifecycle-title' } }), makeElement('p', { text: '改訂・置換・失効は履歴を残し、正本のreadback確認後に状態を更新します。' }));
  if (!item) { section.append(makeElement('p', { text: '対象の判断を選択してください。' })); root.append(section); return section; }
  renderDefinitionList(section, [['現在の版', item.version !== null && item.version !== undefined ? String(item.version) : UNKNOWN], ['状態', lifecycleStatusLabel(item.lifecycle?.status)], ['正本ID', item.id ? text(item.id) : UNKNOWN]]);
  const canEdit = callbacks.canEdit !== false && (typeof callbacks.canEdit !== 'function' || callbacks.canEdit(item));
  const actions = makeElement('div', { className: 'knowledge-lifecycle-actions' });
  if (canEdit && callbacks.onRevision) {
    const revisionDraft = callbacks.revisionDraft && typeof callbacks.revisionDraft === 'object' ? callbacks.revisionDraft : null;
    const draftValue = (key, fallback) => revisionDraft && Object.prototype.hasOwnProperty.call(revisionDraft, key) ? revisionDraft[key] : fallback;
    const revisionDetails = makeElement('details', { className: 'knowledge-action-details knowledge-revision-details' });
    const summary = makeElement('summary', { text: 'この判断を改訂' });
    const form = makeElement('form', { className: 'knowledge-lifecycle-form' });
    const title = makeElement('input', { className: 'knowledge-control', value: draftValue('title', item.title ?? ''), attrs: { name: 'title', maxlength: '240', required: 'required' } });
    const body = makeElement('textarea', { className: 'knowledge-control knowledge-textarea', value: draftValue('content', item.content ?? ''), attrs: { name: 'content', rows: '8', maxlength: '10000', required: 'required' } });
    const currentScope = draftValue('scope', item.scope ?? '');
    const scope = makeElement('select', { className: 'knowledge-control', attrs: { name: 'scope', required: 'required' } });
    append(scope, makeElement('option', { text: currentScope && !['project', 'organization'].includes(currentScope) ? `選択してください（現在値: ${currentScope}）` : '選択してください', attrs: { value: '' } }), ...[['project', 'このプロジェクト'], ['organization', '組織共通']].map(([value, label]) => makeElement('option', { text: label, attrs: { value } })));
    scope.value = ['project', 'organization'].includes(currentScope) ? currentScope : '';
    const ownerPersonId = makeElement('select', { className: 'knowledge-control', attrs: { name: 'owner_person_id', required: 'required' } });
    const currentOwnerId = typeof item.owner === 'object' ? item.owner?.id ?? item.owner?.person_id ?? '' : item.owner ?? '';
    const ownerCandidates = asArray(callbacks.ownerCandidates) ?? [];
    const availableOwners = [...ownerCandidates];
    if (currentOwnerId && !availableOwners.some((candidate) => candidate.id === currentOwnerId)) availableOwners.unshift({ id: currentOwnerId, name: ownerValue(item.owner) === currentOwnerId ? '現在の責任者（氏名未確認）' : ownerValue(item.owner) });
    append(ownerPersonId, makeElement('option', { text: '選択してください', attrs: { value: '' } }), ...availableOwners.map((candidate) => makeElement('option', { text: text(candidate.name, '氏名未確認'), attrs: { value: candidate.id } })));
    ownerPersonId.value = draftValue('owner_person_id', currentOwnerId) || '';
    const effectiveBaseline = draftValue('effective_at', item.lifecycle?.effective_at);
    const expiresBaseline = draftValue('expires_at', item.lifecycle?.expires_at);
    const effectiveAt = makeElement('input', { className: 'knowledge-control', value: toLocalDateTimeValue(effectiveBaseline), attrs: { name: 'effective_at', type: 'datetime-local' } });
    const expiresAt = makeElement('input', { className: 'knowledge-control', value: toLocalDateTimeValue(expiresBaseline), attrs: { name: 'expires_at', type: 'datetime-local' } });
    const reason = makeElement('textarea', { className: 'knowledge-control knowledge-textarea', value: draftValue('reason', ''), attrs: { name: 'reason', rows: '3', maxlength: '3000', required: 'required', placeholder: '変更理由' } });
    append(form, formField('タイトル', title), formField('本文', body), formField('適用範囲', scope), formField('責任者', ownerPersonId), formField('有効開始', effectiveAt), formField('有効期限', expiresAt), formField('変更理由', reason));
    const submit = makeElement('button', { className: 'knowledge-button primary', text: '改訂を保存', attrs: { type: 'submit' } });
    form.append(submit);
    form.addEventListener('submit', (event) => { event.preventDefault(); if (typeof form.reportValidity === 'function' && !form.reportValidity()) return; callbacks.onRevision?.({ title: title.value, content: body.value, scope: scope.value, owner_person_id: ownerPersonId.value, effective_at: fromLocalDateTimeValue(effectiveAt.value, effectiveBaseline), expires_at: fromLocalDateTimeValue(expiresAt.value, expiresBaseline), reason: reason.value, expected_version: item.version }); });
    revisionDetails.append(summary, form); actions.append(revisionDetails);
  }
  if (canEdit && callbacks.onSupersede) {
    const supersessionDraft = callbacks.supersessionDraft && typeof callbacks.supersessionDraft === 'object' ? callbacks.supersessionDraft : null;
    const candidates = (asArray(callbacks.supersessionCandidates) ?? []).filter((candidate) => candidate?.id && candidate.id !== item.id && candidate.version !== null);
    const supersedeDetails = makeElement('details', { className: 'knowledge-action-details' });
    const supersedeSummary = makeElement('summary', { text: 'この判断で古い判断を置換' });
    const form = makeElement('form', { className: 'knowledge-supersession-form' });
    const target = makeElement('select', { className: 'knowledge-control', attrs: { name: 'superseded_id', required: 'required' } });
    append(target, makeElement('option', { text: candidates.length ? '置換する判断を選択' : '検索結果に置換対象がありません', attrs: { value: '' } }), ...candidates.map((candidate) => makeElement('option', { text: `${text(candidate.title, 'タイトル未確認')}（版 ${candidate.version}）`, attrs: { value: candidate.id } })));
    target.value = supersessionDraft?.superseded_id ?? '';
    const effectiveBaseline = supersessionDraft?.effective_at ?? null;
    const effectiveAt = makeElement('input', { className: 'knowledge-control', value: toLocalDateTimeValue(effectiveBaseline), attrs: { name: 'effective_at', type: 'datetime-local', required: 'required' } });
    const reason = makeElement('textarea', { className: 'knowledge-control knowledge-textarea', value: supersessionDraft?.reason ?? '', attrs: { name: 'reason', rows: '3', maxlength: '3000', required: 'required', placeholder: '置換理由' } });
    append(form, makeElement('p', { text: '現在の検索結果から古い判断を選びます。置換後も履歴と根拠参照は保持されます。' }), formField('置換する判断', target), formField('置換の発効日時', effectiveAt), formField('置換理由', reason));
    const submit = makeElement('button', { className: 'knowledge-button primary', text: '置換を保存', attrs: { type: 'submit' }, disabled: candidates.length === 0 });
    form.append(submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (typeof form.reportValidity === 'function' && !form.reportValidity()) return;
      const candidate = candidates.find((entry) => entry.id === target.value);
      if (!candidate) return;
      callbacks.onSupersede?.({ superseded_id: candidate.id, superseded_expected_version: candidate.version, replacement_expected_version: item.version, effective_at: fromLocalDateTimeValue(effectiveAt.value, effectiveBaseline), reason: reason.value });
    });
    supersedeDetails.append(supersedeSummary, form); actions.append(supersedeDetails);
  }
  if (canEdit && callbacks.onRetire) {
    const retireDetails = makeElement('details', { className: 'knowledge-action-details danger' });
    const summary = makeElement('summary', { text: 'この判断を失効' });
    const form = makeElement('form', { className: 'knowledge-lifecycle-form' });
    const reason = makeElement('textarea', { className: 'knowledge-control knowledge-textarea', attrs: { name: 'reason', rows: '3', maxlength: '3000', required: 'required', placeholder: '失効理由' } });
    append(form, makeElement('p', { text: '失効しても履歴と根拠参照は保持されます。正本自体を削除する操作ではありません。' }), formField('失効理由', reason));
    const submit = makeElement('button', { className: 'knowledge-button danger', text: '失効を確認', attrs: { type: 'submit' } });
    form.append(submit);
    form.addEventListener('submit', (event) => { event.preventDefault(); if (typeof form.reportValidity === 'function' && !form.reportValidity()) return; callbacks.onRetire?.({ reason: reason.value, expected_version: item.version }); });
    retireDetails.append(summary, form); actions.append(retireDetails);
  }
  if (!canEdit) actions.append(makeElement('p', { className: 'knowledge-permission-copy', text: '版の変更は、知識を管理する役割でのみ実行できます。' }));
  section.append(actions);
  const revisions = asArray(item.history ?? item.raw?.revisions ?? item.revisions);
  if (revisions) {
    const history = makeElement('section', { className: 'knowledge-subsection' });
    append(history, makeElement('h4', { text: '履歴' }));
    if (!revisions.length) history.append(makeElement('p', { text: '履歴は登録されていません。' }));
    else {
      const list = makeElement('ol', { className: 'knowledge-history-list' });
      for (const revision of revisions) append(list, makeElement('li', { text: `版 ${text(revision?.version)}: ${text(revision?.reason ?? revision?.change_reason)}` }));
      history.append(list);
    }
    section.append(history);
  } else section.append(makeElement('p', { className: 'knowledge-unknown-copy', text: '履歴を確認できません。' }));
  root.append(section);
  return section;
}

function renderResultEvidence(parent, result) {
  const row = makeElement('li', { className: 'knowledge-preview-result' });
  const item = normalizeKnowledgeItem(result?.item ?? result);
  const adopted = result?.adopted === true || result?.selected === true || result?.used === true;
  append(row,
    makeElement('strong', { text: item?.title ? text(item.title) : text(result?.id ?? result?.item_id) }),
    makeElement('span', { className: adopted ? 'knowledge-evidence-adopted' : 'knowledge-evidence-excluded', text: adopted ? '回答へ採用' : '除外' }),
    makeElement('span', { text: `版: ${item?.version ?? result?.version ?? UNKNOWN}` }),
  );
  if (!adopted && result?.excluded_reason) row.append(makeElement('p', { text: `除外理由: ${result.excluded_reason}` }));
  if (result?.evidence_ref || result?.evidence_refs) {
    const refs = Array.isArray(result.evidence_refs) ? result.evidence_refs : [result.evidence_ref];
    row.append(makeElement('p', { text: `取得根拠: ${refs.map((ref) => typeof ref === 'string' ? ref : text(ref?.id ?? ref?.pointer)).join(', ')}` }));
  }
  return row;
}

export function renderCodexUseEvidence(root, evidence) {
  const section = makeElement('section', { className: 'knowledge-use-evidence', attrs: { 'aria-labelledby': 'knowledge-use-evidence-title' } });
  append(section, makeElement('h4', { text: 'Codexでの利用', attrs: { id: 'knowledge-use-evidence-title' } }));
  if (!evidence || typeof evidence !== 'object') {
    section.append(makeElement('p', { className: 'knowledge-unknown-copy', text: '利用状況は未確認です。登録済みであることだけでは回答への採用を示しません。' }));
    root.append(section);
    return section;
  }
  const retrieval = evidence.retrieval ?? evidence.retrieval_state;
  const answer = evidence.answer ?? evidence.answer_state;
  renderDefinitionList(section, [['参照解決', retrieval ? stateLabel(normaliseStatus(retrieval)) : UNKNOWN], ['本文取得・採用', answer ? stateLabel(normaliseStatus(answer)) : UNKNOWN], ['回答証拠', evidence.evidence_id ?? evidence.receipt_id ?? UNKNOWN]]);
  if (evidence.reason) section.append(makeElement('p', { text: `理由: ${evidence.reason}` }));
  root.append(section);
  return section;
}

export function renderIsolatedPreview(root, model = {}, callbacks = {}) {
  clear(root);
  const preview = model.preview ?? model;
  const section = makeElement('section', { className: 'knowledge-preview-panel', attrs: { 'aria-labelledby': 'knowledge-preview-title' } });
  append(section, makeElement('span', { className: 'knowledge-eyebrow', text: '公開前テスト' }), makeElement('h3', { text: '隔離した質問試験', attrs: { id: 'knowledge-preview-title' } }), makeElement('p', { text: '下書き候補を通常のチーム検索へ混ぜず、質問への使われ方だけを確認します。' }));
  const form = makeElement('form', { className: 'knowledge-preview-form', attrs: { 'aria-busy': preview.state === 'loading' ? 'true' : 'false' } });
  const question = makeElement('textarea', { className: 'knowledge-control knowledge-textarea', value: preview.question ?? '', attrs: { name: 'question', rows: '4', maxlength: '6000', required: 'required', placeholder: '試したい質問を入力' } });
  const context = makeElement('textarea', { className: 'knowledge-control knowledge-textarea', value: preview.context ?? preview.scenario ?? '', attrs: { name: 'context', rows: '3', maxlength: '6000', placeholder: '想定場面（任意）' } });
  const sampleAnswer = makeElement('textarea', { className: 'knowledge-control knowledge-textarea', value: preview.sample_answer ?? '', attrs: { name: 'sample_answer', rows: '3', maxlength: '10000', placeholder: '比較したい回答（任意）' } });
  append(form, formField('質問', question), formField('想定場面', context), formField('比較用の回答', sampleAnswer, '実行で生成される回答とは別に比較します。'));
  const submit = makeElement('button', { className: 'knowledge-button primary', text: preview.state === 'loading' ? '試験中…' : '隔離して試験', attrs: { type: 'submit' }, disabled: preview.state === 'loading' });
  form.append(submit);
  if (['error', 'error_retryable', 'permission_denied', 'unknown'].includes(normaliseStatus(preview.state))) form.append(statusNotice(preview, { retry: Boolean(callbacks.onRetry), onRetry: callbacks.onRetry }));
  form.addEventListener('submit', (event) => {
    event.preventDefault(); if (typeof form.reportValidity === 'function' && !form.reportValidity()) return;
    callbacks.onSubmit?.({ question: question.value, context: context.value, sample_answer: sampleAnswer.value });
  });
  section.append(form);
  const isolationConfirmed = preview.isolated === true || preview.isolation === 'draft_only' || preview.isolation?.state === 'isolated';
  const isolation = isolationConfirmed ? '隔離実行' : '隔離状態未確認';
  append(section, makeElement('p', { className: isolationConfirmed ? 'knowledge-isolation-badge confirmed' : 'knowledge-isolation-badge unknown', text: isolation }));
  const citations = asArray(preview.citations ?? preview.executed_result?.citations) ?? [];
  const evidence = asArray(preview.evidence ?? preview.executed_result?.evidence) ?? [];
  const exclusions = asArray(preview.exclusions ?? preview.executed_result?.exclusions) ?? [];
  const candidates = asArray(preview.candidates);
  const results = asArray(preview.results ?? preview.retrieval_results ?? preview.matches) ?? (candidates ? [
    ...candidates.map((candidate) => {
      const citation = citations.find((entry) => entry?.id === candidate?.id && String(entry?.version) === String(candidate?.version));
      const excluded = exclusions.find((entry) => entry?.id === candidate?.id && (!entry?.version || String(entry.version) === String(candidate?.version)));
      const evidenceRefs = evidence.filter((entry) => entry?.id === candidate?.id && (!entry?.version || String(entry.version) === String(candidate?.version))).map((entry) => entry?.source_ref).filter(Boolean);
      return { ...candidate, adopted: Boolean(citation), excluded_reason: excluded?.reason ?? (citation ? null : '回答で未採用'), evidence_refs: evidenceRefs };
    }),
    ...exclusions.filter((entry) => !candidates.some((candidate) => candidate?.id === entry?.id)).map((entry) => ({ ...entry, adopted: false, excluded_reason: entry.reason })),
  ] : null);
  if (preview.state === 'ready' || preview.state === 'completed' || results) {
    const executed = makeElement('section', { className: 'knowledge-preview-executed' });
    append(executed, makeElement('h4', { text: '実行した検索結果' }));
    if (results === null) executed.append(makeElement('p', { className: 'knowledge-unknown-copy', text: '検索結果を確認できません。' }));
    else if (!results.length) executed.append(makeElement('p', { text: '候補に一致する検索結果はありませんでした。' }));
    else {
      const list = makeElement('ul', { className: 'knowledge-preview-results' });
      for (const result of results) list.append(renderResultEvidence(list, result));
      executed.append(list);
    }
    const executedResult = preview.executed_result && typeof preview.executed_result === 'object' ? preview.executed_result : {};
    if (preview.answer !== undefined || preview.answer_text !== undefined || executedResult.answer !== undefined || executedResult.answer_text !== undefined) executed.append(makeElement('div', { className: 'knowledge-preview-answer' }),);
    const answer = executed.lastChild;
    if (answer?.className === 'knowledge-preview-answer') append(answer, makeElement('h4', { text: '実行結果の回答' }), makeElement('p', { className: 'knowledge-long-text', text: preview.answer ?? preview.answer_text ?? executedResult.answer ?? executedResult.answer_text ?? UNKNOWN }));
    if (executedResult.state && !['completed', 'ready'].includes(executedResult.state)) executed.append(makeElement('p', { className: 'knowledge-warning-copy', text: `実行結果: ${text(executedResult.state)}${executedResult.reason ? `（${text(executedResult.reason)}）` : ''}` }));
    section.append(executed);
  }
  if (preview.sample_answer !== undefined || preview.example_answer !== undefined || preview.fixed_answer !== undefined) {
    const example = makeElement('section', { className: 'knowledge-preview-example' });
    append(example, makeElement('h4', { text: preview.sample_answer !== undefined ? '比較用の回答（実行結果とは別）' : '固定の回答例（実行結果とは別）' }), makeElement('p', { className: 'knowledge-long-text', text: preview.sample_answer ?? preview.example_answer ?? preview.fixed_answer ?? UNKNOWN }));
    section.append(example);
  }
  const testedVersion = preview.draft_version ?? preview.version?.draft?.version ?? preview.candidate_version;
  if (testedVersion !== undefined && preview.item_version !== undefined && String(testedVersion) !== String(preview.item_version)) section.append(makeElement('p', { className: 'knowledge-warning-copy', text: `この試験は旧版です（試験: ${testedVersion} / 現在: ${preview.item_version}）。` }));
  root.append(section);
  return section;
}

export function canManageKnowledge(session) {
  const value = typeof session === 'function' ? session() : session;
  if (!value || typeof value !== 'object') return false;
  if (value.canManageKnowledge === true || value.can_manage_knowledge === true) return true;
  return ['owner', 'admin', 'gm', 'ceo'].includes(optionalText(value.role).toLowerCase());
}

function defaultDraftBody(input) {
  const pointer = input.source?.pointer ?? input.source_pointer ?? null;
  return {
    kind: 'decision',
    title: '',
    content: input.input_text,
    applicability: {},
    source_pointer: pointer ? { uri: pointer } : null,
  };
}

function defaultCandidateBody(values, context = {}) {
  const pointer = context.source?.pointer ?? context.source_pointer ?? null;
  const applicabilityConditions = typeof values.applicability === 'object'
    ? values.applicability?.conditions ?? null
    : values.applicability ?? null;
  return {
    kind: values.type ?? values.kind ?? 'decision',
    type: values.type ?? values.kind ?? 'decision',
    title: values.title ?? '',
    content: context.input_text ?? values.content ?? '',
    summary: values.summary ?? '',
    applicability: {
      scope: values.scope ?? 'project',
      ...(applicabilityConditions ? { conditions: applicabilityConditions } : {}),
    },
    owner_id: values.owner_id ?? null,
    relations: Array.isArray(values.relations) ? values.relations : [],
    selection: values.selection ?? 'create',
    source_pointer: pointer ? { uri: pointer } : null,
  };
}

function projectOptions(projects) {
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
  clear(root);
  const label = makeElement('label', { className: 'knowledge-project-filter', text: 'プロジェクト' });
  const select = makeElement('select', { className: 'knowledge-control', attrs: { name: 'knowledge_project', 'aria-label': 'プロジェクトで絞り込む' } });
  const selected = optionalText(model.selected).trim();
  const options = projectOptions(model.projects);
  append(select, makeElement('option', { text: 'すべてのプロジェクト', value: '', attrs: { value: '', ...(selected ? {} : { selected: 'selected' }) } }));
  for (const option of options) {
    append(select, makeElement('option', { text: option.name === option.code ? option.code : `${option.name}（${option.code}）`, value: option.code, attrs: { value: option.code, ...(option.code === selected ? { selected: 'selected' } : {}) } }));
  }
  if (selected && !options.some((option) => option.code === selected)) {
    append(select, makeElement('option', { text: selected, value: selected, attrs: { value: selected, selected: 'selected' } }));
  }
  select.value = selected;
  select.addEventListener('change', () => callbacks.onChange?.(optionalText(select.value).trim() || null));
  label.append(select);
  root.append(label);
  return label;
}

/**
 * Creates the organization-wide knowledge list. It reads every project the
 * viewer may read plus organization-wide records from one host path, shows
 * the project each record belongs to, and only reads. Registration and
 * version changes stay in the single project workspace: choosing a project
 * calls `onSelectProject`, and the host mounts `createKnowledgeOutcomeController`.
 *
 * @param {object} options
 * @param {string} [options.itemsPath] Host path for the organization-wide list.
 * @param {Array|Function} [options.projects] Projects offered in the filter.
 * @param {(code: string|null, context?: object) => void} [options.onSelectProject]
 */
function knowledgeInspector(root, options) {
  let drawer;
  let opened = false;
  return {
    request() { opened = true; },
    close() { opened = false; drawer?.close({ restoreFocus: false, immediate: true }); },
    render(pane, body) {
      if (options.detailPresentation !== 'drawer') { body.append(pane); return; }
      body.classList.add('knowledge-details-in-drawer');
      drawer ??= workspaceDetailDrawer(root.ownerDocument, {
        title: '知識の詳細',
        opener: () => root.querySelector('.knowledge-list-row[aria-pressed="true"]') ?? root.querySelector('[data-knowledge-save-result]'),
        onClose: () => { opened = false; },
      });
      const scope = root.ownerDocument.createElement('div');
      scope.className = 'knowledge-outcome knowledge-inspector-drawer';
      scope.append(pane); drawer.setContent(scope);
      if (opened) drawer.open();
    },
    destroy() { opened = false; drawer?.dispose(); },
  };
}

export function createKnowledgeOverviewController(options = {}) {
  const { root, api, onSelectProject } = options;
  if (!root || typeof root.replaceChildren !== 'function') throw new Error('knowledge_root_unavailable');
  const labels = resolveKnowledgeUiLabels(options.labels);
  // A host path may already carry conditions (for example `?limit=100`); keep them and add the filters.
  const [itemsBase, itemsBaseQuery = ''] = (optionalText(options.itemsPath).trim() || `/api/knowledge/${KNOWLEDGE_ROUTES.items}`).split(/\?(.*)/s);
  const state = {
    filters: { q: '', scope: 'all', status: 'active', ...options.initialFilters },
    list: { state: 'loading', records: null, absence_confirmed: false, searched_scope: null },
    selected: null,
    detail: { state: 'idle' },
  };
  let selectionGeneration = 0;
  let listGeneration = 0;
  let destroyed = false;
  let directoryToolbar;
  let directoryQuery;
  let registrationChooser;
  const inspector = knowledgeInspector(root, options);
  const destroy = () => { destroyed = true; selectionGeneration += 1; inspector.destroy(); directoryToolbar?.destroy(); registrationChooser?.dispose(); };
  const projectName = (code) => projectOptions(options.projects).find((option) => option.code === code)?.name ?? null;

  function itemsPath() {
    const query = new URLSearchParams(itemsBaseQuery);
    if (state.filters.q) query.set('q', state.filters.q);
    if (state.filters.scope) query.set('scope', state.filters.scope);
    if (state.filters.status) query.set('status', state.filters.status);
    const encoded = query.toString();
    return `${itemsBase}${encoded ? `?${encoded}` : ''}`;
  }

  function emptyText() {
    const filtered = Boolean(state.filters.q) || state.filters.scope !== 'all' || state.filters.status !== 'active';
    return filtered
      ? 'この条件に一致する知識・判断はありません。'
      : '見られる範囲に、有効な知識・判断の記録はありません。';
  }

  function scopeText(collection) {
    const count = Array.isArray(collection.searched_scope) ? collection.searched_scope.length : null;
    return count === null
      ? '読んだ範囲: 未確認'
      : `読んだ範囲: 見られる${count}件のプロジェクトと組織共通`;
  }

  function openProject(code, context = {}) {
    if (!code) return;
    onSelectProject?.(code, context);
  }

  function render() {
    if (destroyed) return null;
    if (options.presentation === 'directory' && directoryToolbar?.isComposing) return root.firstElementChild;
    const active = root.ownerDocument?.activeElement;
    const hadQueryFocus = options.presentation === 'directory' && root.contains?.(active) && active?.getAttribute?.('type') === 'search';
    const caret = hadQueryFocus ? [active.selectionStart, active.selectionEnd] : null;
    const hadFilterFocus = options.presentation === 'directory' && root.contains?.(active) && (active?.tagName === 'SELECT' || active?.getAttribute?.('aria-label') === '絞り込む' || Boolean(active?.closest?.('.knowledge-directory-chips')));
    directoryToolbar?.destroy();
    clear(root);
    const shell = makeElement('div', { className: 'knowledge-outcome knowledge-overview' });
    if (options.presentation === 'directory') shell.classList.add('knowledge-directory');
    const header = makeElement('header', { className: 'knowledge-outcome-head bb-ws-page-head' });
    const headerMain = makeElement('div', { className: 'knowledge-header-main bb-ws-page-copy' });
    append(headerMain,
      makeElement('h1', { text: '知識・判断' }),
      makeElement('p', { text: '見られる範囲の知識・判断を一覧にします。' }),
    );
    const headerMeta = makeElement('div', { className: 'knowledge-header-meta' });
    const guide = workspaceHelp(getDocument(), { label: '知識・判断', text: '見られるすべてのプロジェクトと組織共通の知識・判断を一覧にします。登録や改訂は、プロジェクトを選ぶとできます。' });
    guide.className += ' is-page-guide';
    guide.children[0].textContent = '？';
    renderKnowledgeProjectFilter(headerMeta, { projects: options.projects, selected: null }, { onChange: (code) => openProject(code, { reason: 'filter' }) });
    headerMeta.append(guide);
    append(header, headerMain, headerMeta);
    if (options.presentation !== 'directory') shell.append(header);
    const body = makeElement('div', { className: 'knowledge-outcome-body knowledge-workspace', attrs: { 'data-view': 'discovery' } });
    const primary = makeElement('section', { className: 'knowledge-outcome-primary knowledge-master', attrs: { 'aria-label': '知識の一覧' } });
    const discovery = makeElement('section', { className: 'knowledge-discovery-view', attrs: { 'aria-labelledby': 'knowledge-discovery-title' } });
    const discoveryHeader = makeElement('div', { className: 'knowledge-view-heading' });
    append(discoveryHeader, makeElement('div', {},), makeElement('span', { className: 'knowledge-view-kicker', text: labels.discovery }));
    discoveryHeader.firstChild.append(makeElement('h3', { id: 'knowledge-discovery-title', text: '知識・判断を探す' }), makeElement('p', { text: '選んだ記録の本文・出典・所属プロジェクトを確認できます。' }));
    if (options.presentation !== 'directory') discovery.append(discoveryHeader);
    const filters = makeElement('div', { className: 'knowledge-filter-region knowledge-discovery-toolbar' });
    renderDiscoveryFilters(filters, state.filters, {
      scopeLabels: { project: 'プロジェクトの記録', organization: '組織共通', all: 'すべて' },
      onChange: (next) => { state.filters = next; void loadItems(); },
    });
    if (options.presentation === 'directory') {
      directoryToolbar = knowledgeDirectoryToolbar(root.ownerDocument, {
        filters: state.filters, queryInput: directoryQuery, onCompositionEnd: render, projects: projectOptions(options.projects),
        onChange: next => { state.filters = next; void loadItems(); },
        onProject: (code, filters) => onSelectProject?.(code, { reason: 'filter', filters }),
        onRegister: () => {
          registrationChooser?.dispose();
          registrationChooser = knowledgeRegistrationChooser(root.ownerDocument, {
            projects: projectOptions(options.projects), opener: root.ownerDocument.activeElement,
            onSelect: code => openProject(code, { reason: 'register', filters: state.filters }),
          });
        },
      });
      directoryQuery = directoryToolbar.query;
      discovery.append(directoryToolbar.root);
    } else discovery.append(filters);
    const list = makeElement('div', { className: 'knowledge-discovery-list' });
    renderKnowledgeList(list, state.list, {
      labels, directory: options.presentation === 'directory',
      showProject: true,
      projectLabel: projectName,
      scopeText,
      emptyText: emptyText(),
      selectedId: state.selected?.id,
      onSelect: (item) => { void selectItem(item); },
      onOpenDetail: options.detailPresentation === 'drawer' ? (item) => { void selectItem(item); } : null,
      onRetry: () => loadItems(),
    });
    discovery.append(list);
    primary.append(discovery);
    body.append(primary);
    const detail = makeElement('aside', { className: 'knowledge-outcome-detail knowledge-inspector', attrs: { 'aria-label': labels.inspector, id: 'knowledge-selected-detail', tabindex: '-1' } });
    const inspectorHeading = makeElement('div', { className: 'knowledge-inspector-heading' });
    append(inspectorHeading, makeElement('span', { className: 'knowledge-view-kicker', text: labels.inspector }), makeElement('span', { className: 'knowledge-inspector-state', text: state.selected ? labels.selected : labels.unselected }));
    detail.append(inspectorHeading);
    const detailContent = makeElement('div', { className: 'knowledge-inspector-detail' });
    const hasSelectableKnowledge = normaliseStatus(state.list.state) === 'ready' && Array.isArray(state.list.records) && state.list.records.length > 0;
    renderKnowledgeDetail(detailContent, state.selected, {
      labels,
      detailState: state.detail,
      scopeLabels: { project: 'プロジェクトの記録', organization: '組織共通' },
      showSelectionGuide: Boolean(state.selected) || hasSelectableKnowledge,
      onRetry: state.selected ? () => void selectItem(state.selected) : null,
    });
    detail.append(detailContent);
    if (state.selected) {
      const owner = makeElement('div', { className: 'knowledge-overview-owner' });
      const code = optionalText(state.selected.project_code).trim();
      append(owner, makeElement('p', { className: 'knowledge-overview-project', text: `所属: ${knowledgeItemProjectLabel(state.selected, projectName)}` }));
      if (code) {
        const open = makeElement('button', { className: 'knowledge-button secondary', text: 'このプロジェクトで開く', attrs: { type: 'button' } });
        open.addEventListener('click', () => openProject(code, { reason: 'record', item_id: state.selected.id }));
        owner.append(open);
      }
      detail.append(owner);
    }
    inspector.render(detail, body); shell.append(body); root.append(shell);
    if (hadQueryFocus) {
      const input = root.querySelector('.bb-ws-search-control input'); input?.focus({ preventScroll: true });
      try { input?.setSelectionRange(...caret); } catch { /* search inputs may not expose selection */ }
    } else if (hadFilterFocus) directoryToolbar?.root.querySelector('[aria-label="絞り込む"]')?.focus({ preventScroll: true });
    options.onStateChange?.(state);
    return shell;
  }

  async function loadItems() {
    const request = ++listGeneration;
    inspector.close();
    selectionGeneration += 1;
    state.selected = null;
    state.detail = { state: 'idle' };
    state.list = { ...state.list, state: 'loading' }; render();
    try { const result = normalizeKnowledgeCollection(await callKnowledgeApi(api, itemsPath())); if (destroyed || request !== listGeneration) return state.list; state.list = result; }
    catch (error) { if (destroyed || request !== listGeneration) return state.list; state.list = { state: error.code === 'permission_denied' || error.status === 403 ? 'permission_denied' : 'error_retryable', records: null, message: apiErrorText(error), error: error.code }; }
    render(); return state.list;
  }

  async function selectItem(item) {
    if (destroyed) return null;
    inspector.request();
    const requestGeneration = ++selectionGeneration;
    state.selected = item ?? null;
    const code = optionalText(item?.project_code).trim();
    if (!item?.id || !code) {
      // A record whose project is unknown cannot be read through a project
      // route. Show what the list returned and say the canonical read is
      // unavailable instead of presenting it as the confirmed detail.
      state.detail = item ? { state: 'unknown', message: '所属プロジェクトを確認できないため、正本の詳細を読めません。' } : { state: 'idle' };
      render(); return null;
    }
    state.detail = { state: 'loading' }; render();
    try {
      const path = typeof options.detailPath === 'function'
        ? options.detailPath(code, item.id)
        : knowledgePath(code, `${KNOWLEDGE_ROUTES.items}/${encodeURIComponent(item.id)}`);
      const payload = await callKnowledgeApi(api, path);
      if (requestGeneration !== selectionGeneration) return null;
      const read = normalizeKnowledgeItem(payload?.item ?? payload?.record ?? payload?.data ?? payload);
      const detailed = read ? { ...read, project_code: read.project_code ?? code } : item;
      state.selected = detailed; state.detail = { state: 'ready', item: detailed }; render(); return detailed;
    } catch (error) {
      if (requestGeneration !== selectionGeneration) return null;
      state.detail = { state: error.code === 'permission_denied' || error.status === 403 ? 'permission_denied' : 'error_retryable', message: apiErrorText(error), error: error.code }; render(); return null;
    }
  }

  const controller = { state, render, destroy, loadItems, selectItem, paths: { items: itemsPath } };
  render();
  if (options.autoLoad !== false) void loadItems();
  return controller;
}

/**
 * Creates the knowledge outcome workspace.
 *
 * @param {object} options
 * @param {(session: object|null, projectCode: string|null) => boolean} [options.canEditDestination]
 *   Decides whether the current user may register this project's knowledge
 *   document destination. It receives the resolved session value and the
 *   project code; only a `true` result shows the registration form. Without
 *   it, the form follows `canManageKnowledge(session)`. Revision,
 *   supersession, and retirement always follow `canManageKnowledge`.
 * @param {Partial<typeof KNOWLEDGE_UI_LABELS>} [options.labels]
 *   Optional host labels for the workspace regions. Unspecified labels use
 *   the generic Japanese defaults.
 */
export function createKnowledgeOutcomeController(options = {}) {
  const { root, api, apiMutation, project, session, onStateChange, onCommitted, onRetired, resolveDecisionDomain, serializeDraftInput, serializeCandidate, serializeRevision, serializeRetire, serializePreview } = options;
  if (!root || typeof root.replaceChildren !== 'function') throw new Error('knowledge_root_unavailable');
  const code = projectCodeOf(project);
  const labels = resolveKnowledgeUiLabels(options.labels);
  const canEditDestination = () => (typeof options.canEditDestination === 'function'
    ? options.canEditDestination((typeof session === 'function' ? session() : session) ?? null, code ?? null) === true
    : canManageKnowledge(session));
  const projectValue = typeof project === 'function' ? project() : project;
  const ownerCandidates = [];
  for (const candidate of [projectValue?.owner, ...(projectValue?.members?.items ?? [])]) {
    const id = fieldValue(candidate, 'id', 'person_id', 'personId', 'user_id', 'userId');
    if (!id || ownerCandidates.some((owner) => owner.id === id)) continue;
    ownerCandidates.push({ id, name: fieldValue(candidate, 'name', 'display_name', 'displayName', 'label') ?? '氏名未確認' });
  }
  const state = {
    view: options.initialView === 'capture' ? 'capture' : 'discovery',
    filters: { q: '', scope: 'all', status: 'active', ...options.initialFilters },
    list: { state: 'loading', records: null, absence_confirmed: false, searched_scope: null },
    selected: null,
    detail: { state: 'idle' },
    draft: { state: 'idle', input_text: '' },
    candidate: { state: 'idle' },
    commit: { state: 'idle' },
    lifecycle: { state: 'idle' },
    preview: { state: 'idle', question: '', context: '' },
    authority: { state: 'loading', domains: null },
    destination: { state: 'unknown', registration: null, draft: {}, message: '保存先APIの契約を確認できていません。' },
  };
  let selectionGeneration = 0;
  let listGeneration = 0;
  let destroyed = false;
  let directoryToolbar;
  let directoryQuery;
  let registrationChooser;
  const inspector = knowledgeInspector(root, options);
  const destroy = () => { destroyed = true; selectionGeneration += 1; inspector.destroy(); directoryToolbar?.destroy(); registrationChooser?.dispose(); };

  function resumeUrl(draftId) {
    const location = options.location ?? globalThis.location;
    if (!location?.href || !draftId) return null;
    const url = new URL(location.href);
    url.searchParams.set('knowledge_project', code);
    url.searchParams.set('knowledge_draft', draftId);
    return url.toString();
  }

  function notify() {
    onStateChange?.(state);
  }

  function render() {
    if (destroyed) return null;
    if (options.presentation === 'directory' && directoryToolbar?.isComposing) return root.firstElementChild;
    const active = root.ownerDocument?.activeElement;
    const hadQueryFocus = options.presentation === 'directory' && root.contains?.(active) && active?.getAttribute?.('type') === 'search';
    const caret = hadQueryFocus ? [active.selectionStart, active.selectionEnd] : null;
    const hadFilterFocus = options.presentation === 'directory' && root.contains?.(active) && (active?.tagName === 'SELECT' || active?.getAttribute?.('aria-label') === '絞り込む' || Boolean(active?.closest?.('.knowledge-directory-chips')));
    directoryToolbar?.destroy();
    clear(root);
    const shell = makeElement('div', { className: 'knowledge-outcome' });
    if (options.presentation === 'directory') shell.classList.add('knowledge-directory');
    const header = makeElement('header', { className: 'knowledge-outcome-head bb-ws-page-head' });
    const headerMain = makeElement('div', { className: 'knowledge-header-main bb-ws-page-copy' });
    append(headerMain,
      makeElement('h1', { text: '知識・判断を成果へつなぐ' }),
      makeElement('p', { text: '正本を探し、由来と状態を確認して、必要なときだけ更新します。' }),
    );
    const headerMeta = makeElement('div', { className: 'knowledge-header-meta' });
    if (options.projectFilter) {
      // The host decides what choosing another project, or every project,
      // means. Showing the filter keeps the chosen project explicit instead
      // of a fixed label that cannot be changed from here.
      renderKnowledgeProjectFilter(headerMeta, { projects: options.projectFilter.projects, selected: code }, { onChange: (next) => options.projectFilter.onChange?.(next) });
    } else {
      headerMeta.append(makeElement('span', { className: 'knowledge-project-context', text: `プロジェクト: ${code}` }));
    }
    append(header, headerMain, headerMeta);
    const nav = makeElement('nav', { className: 'knowledge-outcome-nav', attrs: { 'aria-label': '知識の操作' } });
    for (const [value, label] of [['discovery', '探す'], ['capture', '登録案を作る'], ['preview', '公開前テスト'], ['destination', '保存先']]) {
      const button = makeElement('button', { className: `knowledge-tab${state.view === value ? ' active' : ''}`, text: label, attrs: { type: 'button', 'aria-current': state.view === value ? 'page' : 'false' } });
      button.addEventListener('click', () => { state.view = value; render(); }); nav.append(button);
    }
    if (options.presentation !== 'directory') { header.append(nav); shell.append(header); }
    else if (state.view !== 'discovery') {
      nav.firstChild.textContent = '一覧へ';
      shell.append(nav);
    }
    const body = makeElement('div', { className: 'knowledge-outcome-body knowledge-workspace', attrs: { 'data-view': state.view } });
    // The host application owns the page-level main landmark.  Keeping the
    // outcome workspace as a labelled section avoids a duplicate main when
    // this module is mounted inside that page.
    const primary = makeElement('section', { className: 'knowledge-outcome-primary knowledge-master', attrs: { 'aria-label': state.view === 'discovery' ? '知識の一覧' : '知識の操作' } });
    const discovery = makeElement('section', { className: 'knowledge-discovery-view', hidden: state.view !== 'discovery', attrs: { 'aria-labelledby': 'knowledge-discovery-title' } });
    const discoveryHeader = makeElement('div', { className: 'knowledge-view-heading' });
    append(discoveryHeader,
      makeElement('div', {},),
      makeElement('span', { className: 'knowledge-view-kicker', text: labels.discovery }),
    );
    discoveryHeader.firstChild.append(makeElement('h3', { id: 'knowledge-discovery-title', text: '知識・判断を探す' }), makeElement('p', { text: '選んだ知識の本文・出典・履歴を確認できます。' }));
    if (options.presentation !== 'directory') discovery.append(discoveryHeader);
    const filters = makeElement('div', { className: 'knowledge-filter-region knowledge-discovery-toolbar' });
    renderDiscoveryFilters(filters, state.filters, { onChange: (next) => { state.filters = next; void loadItems(); }, });
    if (options.presentation === 'directory') {
      const actions = [['preview', '公開前テスト'], ['destination', '保存先']].map(([view, text]) => workspaceButton(root.ownerDocument, { text, onClick: () => { state.view = view; render(); } }));
      directoryToolbar = knowledgeDirectoryToolbar(root.ownerDocument, {
        filters: state.filters, queryInput: directoryQuery, onCompositionEnd: render, projects: projectOptions(options.projectFilter?.projects), projectCode: code,
        onChange: next => { state.filters = next; void loadItems(); },
        onProject: (next, filters) => options.projectFilter?.onChange?.(next, { filters }),
        onRegister: () => { state.view = 'capture'; inspector.close(); render(); }, actions,
      });
      directoryQuery = directoryToolbar.query;
      discovery.append(directoryToolbar.root);
    } else discovery.append(filters);
    const list = makeElement('div', { className: 'knowledge-discovery-list' });
    renderKnowledgeList(list, state.list, { labels, directory: options.presentation === 'directory', showProject: options.presentation === 'directory', projectLabel: value => projectOptions(options.projectFilter?.projects).find(p => p.code === value)?.name || value, selectedId: state.selected?.id, onSelect: (item) => { void selectItem(item); }, onOpenDetail: options.detailPresentation === 'drawer' ? (item) => { void selectItem(item); } : null, onRetry: () => loadItems() });
    discovery.append(list);
    primary.append(discovery);
    const captureWorkspace = makeElement('section', { className: 'knowledge-focused-view knowledge-capture-view', hidden: state.view !== 'capture', attrs: { 'aria-labelledby': 'knowledge-capture-workspace-title' } });
    const captureHeading = makeElement('div', { className: 'knowledge-view-heading' });
    append(captureHeading, makeElement('div', {},), makeElement('span', { className: 'knowledge-view-kicker', text: labels.capture }));
    captureHeading.firstChild.append(makeElement('h3', { id: 'knowledge-capture-workspace-title', text: '登録案を作る' }), makeElement('p', { text: '自然文を候補へ整理し、正本へ保存する前に内容と根拠を確認します。' }));
    captureWorkspace.append(captureHeading);
    const capture = makeElement('div', { className: 'knowledge-capture-form-region' });
    const pendingDraftUpdate = state.commit.pending_draft_update;
    const draftConflictNeedsRead = Boolean(pendingDraftUpdate && (pendingDraftUpdate.latest_revision === undefined || pendingDraftUpdate.latest_revision === null));
    const commitLocked = state.commit.state === 'saving' || Boolean(state.commit.pending_save) || draftConflictNeedsRead || ['verified', 'saved_unverified'].includes(state.commit.state);
    const candidateReadbackPending = state.candidate.candidate_readback_pending === true;
    const candidateInteractionLocked = state.candidate.state !== 'idle'
      && (commitLocked || Boolean(pendingDraftUpdate) || candidateReadbackPending || state.candidate.state === 'saving');
    const saveStopped = isStoppedSave(state.candidate) && !['verified', 'saved_unverified'].includes(state.commit.state);
    const stoppedSave = saveStopped ? stoppedSaveFrom(state.candidate) : null;
    renderDraftCapture(capture, state.draft, {
      onSubmit: createDraft,
      onResume: resumeDraft,
      onDiscard: discardDraft,
      onInput: (next) => {
        state.draft = { ...state.draft, ...next };
        if (state.candidate.state !== 'idle') state.candidate = { ...state.candidate, ...next };
      },
      editLocked: candidateInteractionLocked || saveStopped,
      resumeLocked: candidateInteractionLocked,
      saveStopped: saveStopped && state.commit.state !== 'saving',
      onRetry: state.candidate.state === 'idle' && !candidateInteractionLocked
        ? () => createDraft({ input_text: state.draft.input_text, source: state.draft.source })
        : null,
    });
    captureWorkspace.append(capture);
    const review = makeElement('div', { className: 'knowledge-review-region', hidden: state.view !== 'capture' || state.candidate.state === 'idle' });
    if (state.candidate.state !== 'idle') {
      const candidateEditLocked = saveStopped || commitLocked || Boolean(pendingDraftUpdate) || candidateReadbackPending || state.candidate.state === 'saving';
      const candidateCommitLocked = candidateEditLocked || state.candidate.state === 'conflict';
      const persistedCandidateDraftId = state.candidate.draft_id ?? state.draft.draft_id ?? state.draft.id;
      renderCandidateReview(review, {
        ...state.candidate,
        decision_domains: state.authority.domains ?? [],
        ...(saveStopped ? { save_stopped: true, save_continuing: state.commit.state === 'saving', continue_locked: state.commit.state === 'saving' || state.draft.state === 'loading', selection: 'create' } : {}),
      }, {
        editLocked: candidateEditLocked,
        onApply: candidateEditLocked ? null : applyProposal,
        onSave: candidateEditLocked ? null : saveCandidate,
        onCommit: candidateCommitLocked || !(state.candidate.draft_id ?? state.draft.id) ? null : commitCandidate,
        onContinueSave: stoppedSave ? continueStoppedSave : null,
        onRetry: state.commit.pending_save
          ? retryPendingSave
          : saveStopped
            ? () => resumeDraft(persistedCandidateDraftId)
            : persistedCandidateDraftId
              ? retryCandidateDraftReadback
              : () => createDraft({ input_text: state.draft.input_text, source: state.draft.source }),
      });
    }
    captureWorkspace.append(review);
    primary.append(captureWorkspace);
    const preview = makeElement('section', { className: 'knowledge-focused-view knowledge-preview-view', hidden: state.view !== 'preview', attrs: { 'aria-labelledby': 'knowledge-preview-workspace-title' } });
    const previewHeading = makeElement('div', { className: 'knowledge-view-heading' });
    append(previewHeading, makeElement('div', {},), makeElement('span', { className: 'knowledge-view-kicker', text: labels.preview }));
    previewHeading.firstChild.append(makeElement('h3', { id: 'knowledge-preview-workspace-title', text: '公開前テスト' }), makeElement('p', { text: '隔離した質問で候補の使われ方と根拠を確認します。' }));
    preview.append(previewHeading);
    const previewContent = makeElement('div', { className: 'knowledge-preview-content' });
    renderIsolatedPreview(previewContent, state.preview, { onSubmit: runPreview, onRetry: () => runPreview({ question: state.preview.question, context: state.preview.context }) });
    preview.append(previewContent);
    primary.append(preview);
    const destination = makeElement('section', { className: 'knowledge-focused-view knowledge-destination-view', hidden: state.view !== 'destination', attrs: { 'aria-labelledby': 'knowledge-destination-workspace-title' } });
    const destinationHeading = makeElement('div', { className: 'knowledge-view-heading' });
    append(destinationHeading, makeElement('div', {},), makeElement('span', { className: 'knowledge-view-kicker', text: labels.source }));
    destinationHeading.firstChild.append(makeElement('h3', { id: 'knowledge-destination-workspace-title', text: '知識文書の保存先' }), makeElement('p', { text: '正本ドキュメントの場所を登録し、保存後の状態を再取得して確認します。' }));
    destination.append(destinationHeading);
    const destinationContent = makeElement('div', { className: 'knowledge-destination-content' });
    renderKnowledgeDestination(destinationContent, state.destination, {
      canEdit: canEditDestination(),
      onReload: loadDestination,
      onSave: saveDestination,
    });
    destination.append(destinationContent);
    primary.append(destination);
    if (options.detailPresentation === 'drawer' && state.commit.state !== 'idle') {
      const result = makeElement('button', { className: 'knowledge-button secondary', text: '保存結果を開く', attrs: { type: 'button', 'data-knowledge-save-result': 'true' } });
      result.addEventListener('click', () => { inspector.request(); render(); });
      primary.append(result);
    }
    body.append(primary);
    const detail = makeElement('aside', {
      className: 'knowledge-outcome-detail knowledge-inspector',
      attrs: {
        'aria-label': labels.inspector,
        id: 'knowledge-selected-detail',
        tabindex: '-1',
      },
    });
    const inspectorHeading = makeElement('div', { className: 'knowledge-inspector-heading' });
    append(inspectorHeading, makeElement('span', { className: 'knowledge-view-kicker', text: labels.inspector }), makeElement('span', { className: 'knowledge-inspector-state', text: state.selected ? labels.selected : labels.unselected }));
    detail.append(inspectorHeading);
    const detailContent = makeElement('div', { className: 'knowledge-inspector-detail' });
    const hasSelectableKnowledge = normaliseStatus(state.list.state) === 'ready' && Array.isArray(state.list.records) && state.list.records.length > 0;
    renderKnowledgeDetail(detailContent, state.selected, {
      labels,
      detailState: state.detail,
      showSelectionGuide: Boolean(state.selected) || hasSelectableKnowledge,
      onRetry: state.selected ? () => void selectItem(state.selected.id) : null,
      onPreview: (item) => { inspector.close(); state.preview = { state: 'idle', question: '', context: '', item_id: item.id, candidate_version: item.version, item_version: item.version }; state.view = 'preview'; render(); },
    });
    detail.append(detailContent);
    const lifecycle = makeElement('div', { className: 'knowledge-inspector-lifecycle' });
    const detailUnavailable = ['loading', 'error', 'error_retryable', 'permission_denied', 'unknown'].includes(state.detail.state);
    if (state.selected && !detailUnavailable) renderLifecycle(lifecycle, state.selected, { canEdit: canManageKnowledge(session), ownerCandidates, revisionDraft: state.lifecycle.revisionDraft, supersessionDraft: state.lifecycle.supersessionDraft, supersessionCandidates: state.list.records, onRevision: reviseItem, onSupersede: supersedeItem, onRetire: retireItem }); detail.append(lifecycle);
    if (state.commit.state !== 'idle') {
      const commit = makeElement('div');
      const pendingDraftUpdate = state.commit.pending_draft_update;
      const draftConflictNeedsRead = Boolean(pendingDraftUpdate && (pendingDraftUpdate.latest_revision === undefined || pendingDraftUpdate.latest_revision === null));
      const onReadback = state.commit.pending_save || draftConflictNeedsRead
        ? retryPendingSave
        : state.commit.state === 'conflict' && pendingDraftUpdate
          ? null
          : readbackCommit;
      const onReapply = state.commit.state === 'conflict' && pendingDraftUpdateReadyForReapply(pendingDraftUpdate)
        ? reapplyPendingDraftUpdate
        : null;
      renderCommitState(commit, state.commit, { onReadback, onReapply });
      detail.append(commit);
    }
    inspector.render(detail, body); shell.append(body); root.append(shell);
    if (hadQueryFocus) {
      const input = root.querySelector('.bb-ws-search-control input'); input?.focus({ preventScroll: true });
      try { input?.setSelectionRange(...caret); } catch { /* search inputs may not expose selection */ }
    } else if (hadFilterFocus) directoryToolbar?.root.querySelector('[aria-label="絞り込む"]')?.focus({ preventScroll: true });
    notify();
    return shell;
  }

  async function loadItems() {
    const request = ++listGeneration;
    inspector.close();
    selectionGeneration += 1;
    state.selected = null;
    state.detail = { state: 'idle' };
    state.lifecycle = { state: 'idle' };
    state.list = { ...state.list, state: 'loading' }; render();
    try { const result = normalizeKnowledgeCollection(await callKnowledgeApi(api, buildKnowledgeItemsPath(code, state.filters))); if (destroyed || request !== listGeneration) return state.list; state.list = result; }
    catch (error) { if (destroyed || request !== listGeneration) return state.list; state.list = { state: error.code === 'permission_denied' || error.status === 403 ? 'permission_denied' : 'error_retryable', records: null, message: apiErrorText(error), error: error.code }; }
    render(); return state.list;
  }

  function destinationPath() {
    const configured = typeof options.knowledgeDestinationPath === 'function'
      ? options.knowledgeDestinationPath(code)
      : options.knowledgeDestinationPath;
    return optionalText(configured).trim() || knowledgePath(code, KNOWLEDGE_ROUTES.documentSourceRegistration);
  }

  async function loadDestination() {
    const path = destinationPath();
    if (!path) {
      state.destination = { ...state.destination, state: 'unknown', message: '保存先APIの契約を確認できていません。入力値は保持します。' };
      render(); return state.destination;
    }
    state.destination = { ...state.destination, state: 'loading' }; render();
    try {
      const payload = await callKnowledgeApi(api, path);
      const registration = normalizeKnowledgeDestinationRegistration(payload, code);
      state.destination = registration
        ? { state: 'ready', registration, revision: registration.revision, draft: state.destination.draft ?? {}, message: null }
        : { state: 'unknown', registration: null, revision: null, draft: state.destination.draft ?? {}, message: '保存先APIの契約を確認できません。入力値は保持します。' };
    } catch (error) {
      const unregistered = error.status === 404 || error.code === 'knowledge_document_source_registration_not_found';
      state.destination = { ...state.destination, state: unregistered ? 'unregistered' : error.status === 403 ? 'permission_denied' : 'error_retryable', registration: unregistered ? null : state.destination.registration, message: unregistered ? null : apiErrorText(error), error: error.code };
    }
    render(); return state.destination;
  }

  async function saveDestination(input) {
    const path = destinationPath();
    state.destination = { ...state.destination, state: path ? 'saving' : 'unknown', draft: { ...input }, message: path ? null : '保存先APIの契約を確認できていません。入力値は保持します。' };
    render();
    if (!path) return state.destination;
    try {
      const mutation = await callKnowledgeApi(apiMutation, path, { method: 'PUT', body: input, key: operationKey('knowledge-destination', code, input.expected_revision, input) });
      const payload = await callKnowledgeApi(api, path);
      const registration = normalizeKnowledgeDestinationRegistration(payload, code);
      const savedRegistration = normalizeKnowledgeDestinationRegistration(mutation, code);
      const matches = registration
        && savedRegistration
        && DESTINATION_REGISTRATION_FIELDS.every((key) => registration[key] === input[key] && savedRegistration[key] === input[key])
        && registration.revision === savedRegistration.revision;
      state.destination = {
        state: matches ? 'verified' : 'unknown',
        registration: matches ? registration : null,
        revision: matches ? registration.revision : null,
        draft: matches ? {} : { ...input },
        message: matches ? null : '保存後の再取得結果が保存先の契約と一致しません。入力内容は保持します。',
      };
    } catch (error) {
      state.destination = { ...state.destination, state: isVersionConflict(error) || error.status === 409 ? 'conflict' : error.status === 403 ? 'permission_denied' : 'error_retryable', message: apiErrorText(error), error: error.code, ...conflictMetadataFrom(error), draft: { ...input } };
    }
    render(); return state.destination;
  }

  async function selectItem(itemOrId) {
    if (destroyed) return null;
    inspector.request();
    const requestGeneration = ++selectionGeneration;
    const id = typeof itemOrId === 'object' ? itemOrId?.id : itemOrId;
    const listItem = typeof itemOrId === 'object' ? itemOrId : state.list.records?.find((item) => item.id === id);
    state.selected = listItem ?? null; state.detail = { state: 'loading' }; state.lifecycle = { state: 'idle' }; render();
    if (!id) {
      if (requestGeneration !== selectionGeneration) return null;
      state.detail = { state: 'unknown', message: '正本IDを確認できません。' }; render(); return null;
    }
    try {
      const payload = await callKnowledgeApi(api, knowledgePath(code, `${KNOWLEDGE_ROUTES.items}/${encodeURIComponent(id)}`));
      if (requestGeneration !== selectionGeneration) return null;
      const historyPayload = await callKnowledgeApi(api, knowledgePath(code, `${KNOWLEDGE_ROUTES.items}/${encodeURIComponent(id)}/${KNOWLEDGE_ROUTES.history}`));
      if (requestGeneration !== selectionGeneration) return null;
      const item = normalizeKnowledgeItem(payload?.item ?? payload?.record ?? payload?.data ?? payload) ?? listItem;
      if (item) item.history = Array.isArray(historyPayload?.entries) ? historyPayload.entries : null;
      state.selected = item; state.detail = { state: 'ready', item }; state.lifecycle = { state: 'ready', item }; render(); return item;
    } catch (error) {
      if (requestGeneration !== selectionGeneration) return null;
      state.detail = { state: error.code === 'permission_denied' ? 'permission_denied' : 'error_retryable', message: apiErrorText(error), error: error.code }; render(); return null;
    }
  }

  async function createDraft(input) {
    const preserved = { input_text: optionalText(input?.input_text), source: input?.source ?? null };
    state.draft = { ...state.draft, ...preserved, state: 'saving' }; state.view = 'capture'; render();
    try {
      const body = { content: preserved.input_text, ...(preserved.source ? { source: preserved.source } : {}), ...(Array.isArray(input?.source_refs) ? { source_refs: input.source_refs } : {}) };
      const payload = await callKnowledgeApi(apiMutation, knowledgePath(code, KNOWLEDGE_ROUTES.captureProposal), { method: 'POST', body, key: operationKey('capture-proposal', 'new', null, body) });
      const proposed = payload?.proposal ?? {};
      state.draft = { ...state.draft, ...preserved, state: 'candidate' };
      state.candidate = { ...payload, candidate: proposed, input_text: preserved.input_text, source: preserved.source, state: 'candidate', proposal_applied: false, draft_id: null, version: null };
    } catch (error) { state.draft = { ...state.draft, state: isVersionConflict(error) ? 'conflict' : error.code === 'permission_denied' ? 'permission_denied' : 'error_retryable', message: apiErrorText(error), error: error.code, ...conflictMetadataFrom(error) }; }
    render(); return state.candidate;
  }

  async function resumeDraft(draftId) {
    const id = optionalText(draftId).trim();
    if (!id) { state.draft = { ...state.draft, state: 'unknown', message: '再開する下書きIDを入力してください。' }; render(); return null; }
    state.draft = { ...state.draft, resume_id: id, state: 'loading' }; state.view = 'capture'; render();
    try {
      const payload = await callKnowledgeApi(api, knowledgePath(code, `${KNOWLEDGE_ROUTES.drafts}/${encodeURIComponent(id)}`));
      const draft = payload?.draft ?? payload?.data ?? payload;
      const resolvedId = draft?.draft_id ?? draft?.id ?? id;
      const revision = draft?.revision ?? draft?.version ?? null;
      state.draft = { ...draft, id: resolvedId, draft_id: resolvedId, revision, input_text: draft?.content ?? '', resume_id: resolvedId, resume_url: resumeUrl(resolvedId), state: 'candidate' };
      state.candidate = { ...draft, candidate: draft?.candidate ?? draft, input_text: state.draft.input_text, draft_id: resolvedId, version: revision, proposal_applied: true, state: 'candidate' };
      if (isStoppedSave(draft) && !stoppedSaveFrom(state.candidate)) {
        state.candidate = { ...state.candidate, state: 'error_retryable', message: '保存を続けるための情報を読み取れません。もう一度読み込んでください。' };
      }
    } catch (error) {
      const failureState = error.code === 'permission_denied' || error.status === 403
        ? 'permission_denied'
        : error.code === 'knowledge_draft_not_found' || error.status === 404
          ? 'unknown'
          : error.status === 409 || isVersionConflict(error) ? 'conflict' : 'error_retryable';
      state.draft = { ...state.draft, state: failureState, message: apiErrorText(error), error: error.code, ...conflictMetadataFrom(error) };
    }
    render(); return state.candidate;
  }

  async function discardDraft() {
    const draftId = state.candidate.draft_id ?? state.draft.draft_id ?? state.draft.id;
    if (!draftId) { state.draft = { state: 'idle', input_text: '' }; state.candidate = { state: 'idle' }; render(); return state.draft; }
    const revision = state.candidate.version ?? state.draft.revision ?? state.draft.version;
    const preservedDraft = state.draft; const preservedCandidate = state.candidate;
    state.draft = { ...state.draft, state: 'saving' }; render();
    try {
      await callKnowledgeApi(apiMutation, knowledgePath(code, `${KNOWLEDGE_ROUTES.drafts}/${encodeURIComponent(draftId)}/discard`), { method: 'POST', body: { revision }, key: operationKey('draft-discard', draftId, revision, { revision }) });
      state.draft = { state: 'idle', input_text: '' }; state.candidate = { state: 'idle' };
    } catch (error) {
      state.draft = { ...preservedDraft, state: isVersionConflict(error) ? 'conflict' : 'error_retryable', message: apiErrorText(error), error: error.code, ...conflictMetadataFrom(error) };
      state.candidate = preservedCandidate;
    }
    render(); return state.draft;
  }

  function applyProposal() {
    state.candidate = { ...state.candidate, proposal_applied: true, state: 'candidate' };
    render();
    return state.candidate;
  }

  async function loadAuthorityDomains() {
    state.authority = { state: 'loading', domains: null };
    try {
      const payload = await callKnowledgeApi(api, knowledgePath(code, 'authority-domains'));
      state.authority = Array.isArray(payload?.domains)
        ? { state: 'ready', domains: payload.domains }
        : { state: 'unknown', domains: null, message: '判断権限の応答を確認できません。' };
    } catch (error) {
      state.authority = { state: error.code === 'permission_denied' ? 'permission_denied' : 'error_retryable', domains: null, message: apiErrorText(error) };
    }
    render(); return state.authority;
  }

  async function saveCandidate(values) {
    if (isStoppedSave(state.candidate)
      || state.candidate.state === 'saving'
      || state.candidate.candidate_readback_pending === true
      || state.commit.state === 'saving'
      || state.commit.pending_save
      || state.commit.pending_draft_update) return state.candidate;
    const draftId = state.candidate.draft_id ?? state.draft.id;
    if (!state.candidate.proposal_applied) { state.candidate = { ...state.candidate, state: 'unknown', message: 'AI提案を入力欄へ反映してから下書きを保存してください。' }; render(); return null; }
    const editedCandidate = { ...(state.candidate.candidate ?? {}), ...values };
    state.candidate = { ...state.candidate, candidate: editedCandidate, state: 'saving', input_text: state.draft.input_text }; render();
    try {
      const candidateBody = serializeCandidate ? serializeCandidate(values, state.candidate) : defaultCandidateBody(values, state.draft);
      const revision = state.candidate.version ?? state.draft.revision ?? state.draft.version;
      if (draftId && (revision === null || revision === undefined || optionalText(revision).trim() === '')) {
        state.candidate = {
          ...state.candidate,
          candidate: editedCandidate,
          state: 'conflict',
          candidate_readback_pending: true,
          version: null,
          latest_revision: null,
          message: '下書きの版を確認できないため、保存を停止しました。最新版を確認してから再試行してください。',
        };
        state.draft = { ...state.draft, state: 'conflict', id: draftId, draft_id: draftId };
        render(); return state.candidate;
      }
      const body = draftId ? { ...candidateBody, revision } : candidateBody;
      const path = draftId ? `${KNOWLEDGE_ROUTES.drafts}/${encodeURIComponent(draftId)}` : KNOWLEDGE_ROUTES.drafts;
      const payload = await callKnowledgeApi(apiMutation, knowledgePath(code, path), { method: draftId ? 'PATCH' : 'POST', body, key: operationKey(draftId ? 'draft-update' : 'draft', draftId ?? 'new', revision, body) });
      const draft = payload?.draft ?? payload?.data ?? payload;
      state.candidate = { ...state.candidate, ...draft, candidate: { ...editedCandidate, ...(draft?.candidate ?? {}) }, state: 'candidate', proposal_applied: true, candidate_readback_pending: false, draft_id: draft?.draft_id ?? draft?.id ?? draftId, version: draft?.revision ?? draft?.version ?? state.candidate.version };
      const savedId = draft?.draft_id ?? draft?.id ?? draftId;
      state.draft = { ...state.draft, ...draft, id: savedId, draft_id: savedId, resume_url: resumeUrl(savedId), state: 'candidate' };
    } catch (error) { state.candidate = { ...state.candidate, state: isVersionConflict(error) ? 'conflict' : 'error_retryable', candidate_readback_pending: Boolean(draftId), message: apiErrorText(error), error: error.code, ...conflictMetadataFrom(error) }; }
    render(); return state.candidate;
  }

  async function retryCandidateDraftReadback() {
    if (state.candidate.state === 'saving') return state.candidate;
    const draftId = state.candidate.draft_id ?? state.draft.draft_id ?? state.draft.id;
    if (!draftId) return createDraft({ input_text: state.draft.input_text, source: state.draft.source });

    // Keep the user's candidate edits separate from the server response.  The
    // response is used only to refresh the draft identity/version; replacing
    // the candidate here would turn a recoverable save conflict into a silent
    // loss of the title and summary the user just edited.
    const localCandidate = { ...(state.candidate.candidate ?? {}) };
    const localInput = state.draft.input_text ?? state.candidate.input_text ?? '';
    const localSource = state.draft.source ?? state.candidate.source ?? null;
    state.candidate = {
      ...state.candidate,
      state: 'saving',
      candidate_readback_pending: true,
      candidate: localCandidate,
      input_text: localInput,
      source: localSource,
      message: '下書きの最新版を確認しています。入力と提案は保持されます。',
    };
    render();
    try {
      const payload = await callKnowledgeApi(api, knowledgePath(code, `${KNOWLEDGE_ROUTES.drafts}/${encodeURIComponent(draftId)}`));
      const latestDraft = draftReadbackFrom(payload, draftId);
      if (!latestDraft.valid) {
        state.candidate = {
          ...state.candidate,
          state: 'conflict',
          candidate_readback_pending: true,
          draft_id: draftId,
          version: null,
          latest_revision: null,
          candidate: localCandidate,
          input_text: localInput,
          source: localSource,
          message: '下書きの対象を確認できません。入力と提案は保持しています。対象を確認してから再試行してください。',
        };
        state.draft = { ...state.draft, state: 'conflict', id: draftId, draft_id: draftId, input_text: localInput, source: localSource };
      } else {
        const latestRevision = latestDraft.revision;
        state.candidate = {
          ...state.candidate,
          state: 'conflict',
          candidate_readback_pending: latestRevision === null,
          draft_id: latestDraft.draft_id,
          version: latestRevision,
          latest_revision: latestRevision,
          candidate: localCandidate,
          input_text: localInput,
          source: localSource,
          message: latestRevision === null
            ? '下書きの最新版は確認しましたが、版を確認できません。入力と提案は保持しています。再試行してください。'
            : '下書きの最新版を確認しました。入力と提案は保持しています。確認後に下書きを保存してください。',
        };
        state.draft = {
          ...state.draft,
          state: 'candidate',
          id: latestDraft.draft_id,
          draft_id: latestDraft.draft_id,
          revision: latestRevision,
          input_text: localInput,
          source: localSource,
        };
      }
    } catch (error) {
      state.candidate = {
        ...state.candidate,
        state: 'conflict',
        candidate_readback_pending: true,
        draft_id: draftId,
        version: null,
        latest_revision: null,
        candidate: localCandidate,
        input_text: localInput,
        source: localSource,
        message: `下書きの最新版を確認できません。入力と提案は保持しています。${apiErrorText(error)}`,
        error: error.code,
        ...conflictMetadataFrom(error),
      };
      state.draft = { ...state.draft, state: 'conflict', id: draftId, draft_id: draftId, input_text: localInput, source: localSource };
    }
    render(); return state.candidate;
  }

  // Finishes a save that stopped before the page was read again. The draft is
  // not updated first: the server refuses updates while it is `saving`.
  async function continueStoppedSave() {
    if (state.draft.state === 'loading' || ['saving', 'verified', 'saved_unverified'].includes(state.commit.state)) return state.commit;
    const pending = stoppedSaveFrom(state.candidate);
    if (!pending) return state.commit;
    state.commit = { state: 'idle', pending_save: pending };
    return retryPendingSave();
  }

  async function commitCandidate(values) {
    if (isStoppedSave(state.candidate)) return state.commit;
    inspector.request();
    if (state.commit.state === 'saving' || state.commit.pending_save || ['verified', 'saved_unverified'].includes(state.commit.state)) return state.commit;
    if (state.candidate.state === 'saving' || state.candidate.candidate_readback_pending === true) return state.commit;
    const previousDraftConflict = state.commit.pending_draft_update;
    const draftId = state.candidate.draft_id ?? state.draft.id;
    if (!draftId) { state.commit = { state: 'unknown', message: '下書きIDを確認できません。' }; render(); return null; }
    state.commit = { state: 'saving', item_id: null, version: null, ...(previousDraftConflict ? { pending_draft_update: previousDraftConflict } : {}) }; render();
    try {
      const resolvedDomain = await resolveDecisionDomain?.({ project, session: typeof session === 'function' ? session() : session, candidate: values });
      const decisionDomain = resolvedDomain ?? values.decision_domain ?? null;
      const allowedDomains = (state.authority.domains ?? []).map((domain) => typeof domain === 'string' ? domain : domain?.id ?? domain?.domain).filter(Boolean);
      if (!decisionDomain) {
        state.commit = { state: 'unknown', message: 'Graph RACIの判断権限ドメインを確認できません。適用範囲から推測して保存しません。' };
        render(); return state.commit;
      }
      if (!resolvedDomain && !allowedDomains.includes(decisionDomain)) {
        state.commit = { state: 'permission_denied', message: '選択した判断権限は現在のGraph RACIで確認できません。' };
        render(); return state.commit;
      }
      const candidateBody = serializeCandidate ? serializeCandidate(values, state.candidate) : defaultCandidateBody(values, state.draft);
      const selection = values.selection === 'reuse' ? 'reuse' : 'create';
      const canonicalId = optionalText(values.canonical_id).trim();
      const canonicalVersion = optionalText(values.canonical_version ?? values.expected_version).trim();
      if (selection === 'reuse' && (!canonicalId || !canonicalVersion)) {
        state.commit = { state: 'unknown', message: '再利用する正本IDと現在版を確認できません。' };
        render(); return state.commit;
      }
      const revision = previousDraftConflict
        ? previousDraftConflict.latest_revision
        : state.candidate.version ?? state.draft.revision ?? state.draft.version ?? null;
      if (draftId && (revision === null || revision === undefined || optionalText(revision).trim() === '')) {
        state.commit = {
          state: 'unknown',
          item_id: null,
          version: null,
          message: '下書きの版を確認できないため、保存を停止しました。最新版を確認してから再試行してください。',
        };
        render(); return state.commit;
      }
      // Capture every value currently visible in the proposal form before the
      // request can fail.  A conflict rerender must not reconstruct the form
      // from the original AI proposal and discard edits made by the user.
      state.candidate = {
        ...state.candidate,
        candidate: { ...(state.candidate.candidate ?? {}), ...values },
        input_text: state.draft.input_text,
        draft_id: draftId,
        version: revision,
        state: 'candidate',
        proposal_applied: true,
      };
      const draftUpdate = {
        draftId,
        body: { ...candidateBody, revision },
        key: operationKey('draft-update', draftId, revision, candidateBody),
        latest_revision: previousDraftConflict?.latest_revision ?? null,
        local_input_text: state.draft.input_text,
        local_source: state.draft.source,
      };
      state.commit = { ...state.commit, pending_draft_update: draftUpdate };
      const updated = await callKnowledgeApi(apiMutation, knowledgePath(code, `${KNOWLEDGE_ROUTES.drafts}/${encodeURIComponent(draftId)}`), { method: 'PATCH', body: draftUpdate.body, key: draftUpdate.key });
      const savedRevision = updated?.revision ?? revision;
      state.candidate = { ...state.candidate, ...updated, candidate: updated?.candidate ?? values, draft_id: updated?.draft_id ?? updated?.id ?? draftId, version: savedRevision };
      state.draft = {
        ...state.draft,
        ...updated,
        id: updated?.draft_id ?? updated?.id ?? draftId,
        revision: savedRevision,
        input_text: draftUpdate.local_input_text,
        ...(draftUpdate.local_source !== undefined ? { source: draftUpdate.local_source } : {}),
      };
      const body = { revision: savedRevision, decision_domain: decisionDomain, ...(selection === 'reuse' ? { canonical_id: canonicalId, expected_version: canonicalVersion } : {}) };
      const action = selection === 'reuse' ? 'reuse' : 'save';
      const key = operationKey(action, draftId, savedRevision, body);
      state.commit = { ...state.commit, pending_save: { draftId, body, key, action, expected_relations: candidateBody.relations }, pending_draft_update: null };
      const payload = await callKnowledgeApi(apiMutation, knowledgePath(code, `${KNOWLEDGE_ROUTES.drafts}/${encodeURIComponent(draftId)}/${action}`), { method: 'POST', body, key });
      const readback = await verifyMutationReadback(payload, candidateBody.relations, action);
      state.commit = readback;
      if (readback.item) { state.selected = readback.item; state.detail = { state: 'ready', item: readback.item }; state.lifecycle = { state: 'ready', item: readback.item }; }
      onCommitted?.(readback);
    } catch (error) {
      const pendingDraftUpdate = state.commit.pending_draft_update;
      const nextPendingDraftUpdate = pendingDraftUpdate && isVersionConflict(error)
        ? { ...pendingDraftUpdate, latest_revision: null }
        : pendingDraftUpdate;
      state.commit = {
        ...state.commit,
        ...(nextPendingDraftUpdate ? { pending_draft_update: nextPendingDraftUpdate } : {}),
        state: isVersionConflict(error) ? 'conflict' : error.code === 'permission_denied' ? 'permission_denied' : 'error_retryable',
        message: apiErrorText(error),
        error: error.code,
        ...conflictMetadataFrom(error),
      };
    }
    render(); return state.commit;
  }

  async function retryDraftConflictReadback() {
    const pending = state.commit.pending_draft_update;
    if (!pending) return readbackCommit();
    state.commit = { ...state.commit, state: 'saving', message: '下書きの最新版を確認しています。入力と出典は保持されます。' }; render();
    try {
      const payload = await callKnowledgeApi(api, knowledgePath(code, `${KNOWLEDGE_ROUTES.drafts}/${encodeURIComponent(pending.draftId)}`));
      const latestDraft = draftReadbackFrom(payload, pending.draftId);
      const latestRevision = latestDraft.valid ? latestDraft.revision : null;
      if (!latestDraft.valid) {
        state.commit = {
          ...state.commit,
          state: 'conflict',
          latest_revision: null,
          pending_draft_update: { ...pending, latest_revision: null, latest_draft_metadata: null },
          message: '下書きの対象を確認できません。入力と出典は保持しています。対象を確認してから再試行してください。',
        };
      } else {
        state.commit = {
          ...state.commit,
          state: 'conflict',
          latest_revision: latestRevision,
          pending_draft_update: {
            ...pending,
            latest_revision: latestRevision,
            latest_draft_metadata: {
              draft_id: latestDraft.draft_id,
              revision: latestRevision,
              ...(latestDraft.content !== undefined ? { content: latestDraft.content } : {}),
              ...(latestDraft.source ? { source: latestDraft.source } : {}),
            },
          },
          message: latestRevision === null
            ? '下書きの対象は確認しましたが、最新版の版を確認できません。入力と出典は保持しています。再試行してください。'
            : '下書きの最新版を確認しました。入力と出典は保持しています。内容を比較してから再適用してください。',
        };
      }
    } catch (error) {
      state.commit = {
        ...state.commit,
        state: 'conflict',
        latest_revision: null,
        pending_draft_update: { ...pending, latest_revision: null },
        message: `下書きの最新版を確認できません。入力と出典は保持しています。${apiErrorText(error)}`,
        error: error.code,
        ...conflictMetadataFrom(error),
      };
    }
    render(); return state.commit;
  }

  async function reapplyPendingDraftUpdate() {
    inspector.request();
    const pending = state.commit.pending_draft_update;
    if (!pendingDraftUpdateReadyForReapply(pending)) return state.commit;
    // commitCandidate marks the commit as saving before its first await. This
    // also makes a second click on a detached button a no-op.
    if (state.commit.state === 'saving' || state.commit.pending_save) return state.commit;
    const candidateValues = { ...(state.candidate.candidate ?? {}) };
    if (!Object.keys(candidateValues).length) return state.commit;
    state.draft = {
      ...state.draft,
      input_text: pending.local_input_text ?? state.draft.input_text,
      ...(Object.prototype.hasOwnProperty.call(pending, 'local_source') ? { source: pending.local_source } : {}),
    };
    return commitCandidate(candidateValues);
  }

  async function retryPendingSave() {
    inspector.request();
    if (state.commit.state === 'saving') return state.commit;
    const pendingDraftUpdate = state.commit.pending_draft_update;
    if (pendingDraftUpdate) {
      if (pendingDraftUpdate.latest_revision === undefined || pendingDraftUpdate.latest_revision === null) return retryDraftConflictReadback();
      return state.commit;
    }
    const pending = state.commit.pending_save;
    if (!pending) return readbackCommit();
    state.commit = { ...state.commit, state: 'saving' }; render();
    try {
      const payload = await callKnowledgeApi(apiMutation, knowledgePath(code, `${KNOWLEDGE_ROUTES.drafts}/${encodeURIComponent(pending.draftId)}/${pending.action ?? 'save'}`), { method: 'POST', body: pending.body, key: pending.key });
      state.commit = await verifyMutationReadback(payload, pending.expected_relations, pending.action ?? 'save');
      if (state.commit.item) state.selected = state.commit.item;
      onCommitted?.(state.commit);
    } catch (error) {
      state.commit = { ...state.commit, pending_save: pending, state: isVersionConflict(error) ? 'conflict' : error.code === 'permission_denied' ? 'permission_denied' : 'error_retryable', message: apiErrorText(error), error: error.code, ...conflictMetadataFrom(error) };
    }
    render(); return state.commit;
  }

  function expectedRelationsMatch(actualRelations, expectedRelations) {
    const actual = Array.isArray(actualRelations) ? actualRelations : [];
    return (Array.isArray(expectedRelations) ? expectedRelations : []).every((expected) => actual.some((edge) => {
      const sameEdge = edge?.relation === expected?.relation
        && (edge?.to_id ?? edge?.target_id ?? edge?.id) === (expected?.to_id ?? expected?.target_id ?? expected?.id);
      if (!sameEdge) return false;
      return expected?.payload === undefined || JSON.stringify(edge?.payload) === JSON.stringify(expected.payload);
    }));
  }

  async function verifyMutationReadback(payload, expectedRelations = [], action = 'save') {
    const readback = payload?.readback;
    const itemId = payload?.canonical?.id ?? payload?.item?.id ?? payload?.item_id ?? readback?.item_id ?? payload?.id;
    const expectedVersion = payload?.expected_version ?? readback?.version ?? payload?.canonical?.version ?? payload?.item?.version ?? payload?.version ?? null;
    const expectedHash = payload?.canonical_content_hash ?? readback?.content_hash ?? payload?.content_hash ?? payload?.item?.content_hash ?? null;
    if (!itemId) return { state: 'saved_unverified', item_id: null, version: expectedVersion, expected_hash: expectedHash };
    try {
      const current = await callKnowledgeApi(api, knowledgePath(code, `${KNOWLEDGE_ROUTES.items}/${encodeURIComponent(itemId)}`));
      const item = normalizeKnowledgeItem(current?.item ?? current?.record ?? current?.data ?? current);
      const actualHash = current?.canonical_content_hash ?? current?.readback?.content_hash ?? current?.content_hash ?? item?.raw?.canonical_content_hash ?? item?.raw?.content_hash ?? null;
      const canonicalSaved = action === 'reuse'
        ? payload?.persistence?.readback_verified === true && payload?.canonical?.id === itemId
        : payload?.persistence?.event_saved === true || current?.readback?.canonical_saved === true || current?.canonical_saved === true;
      const graphSaved = payload?.persistence?.graph_saved === true || current?.readback?.graph_saved === true || current?.graph_saved === true;
      const sourceFetched = item?.source?.state === 'fetched';
      const relationsMatch = expectedRelationsMatch(item?.relations, expectedRelations);
      const matches = payload?.persistence?.readback_verified === true && item?.id === itemId && expectedVersion !== null && item.version === expectedVersion
        && expectedHash !== null && actualHash === expectedHash && canonicalSaved && graphSaved && sourceFetched && relationsMatch;
      return { state: matches ? 'verified' : 'saved_unverified', action, item_id: itemId, version: item?.version ?? expectedVersion, expected_version: expectedVersion, expected_hash: expectedHash, expected_relations: expectedRelations, relations_match: relationsMatch, receipt_verified: payload?.persistence?.readback_verified === true && canonicalSaved && graphSaved, item };
    } catch { return { state: 'saved_unverified', action, item_id: itemId, version: expectedVersion, expected_version: expectedVersion, expected_hash: expectedHash, expected_relations: expectedRelations, receipt_verified: false }; }
  }

  async function readbackCommit() {
    inspector.request();
    if (!state.commit.item_id) { state.commit = { ...state.commit, state: 'unknown', message: 'readback対象IDを確認できません。' }; render(); return null; }
    try { const payload = await callKnowledgeApi(api, knowledgePath(code, `${KNOWLEDGE_ROUTES.items}/${encodeURIComponent(state.commit.item_id)}`)); const item = normalizeKnowledgeItem(payload?.item ?? payload?.record ?? payload?.data ?? payload); const actualHash = payload?.canonical_content_hash ?? payload?.readback?.content_hash ?? payload?.content_hash ?? item?.raw?.canonical_content_hash ?? item?.raw?.content_hash ?? null; const relationsMatch = expectedRelationsMatch(item?.relations, state.commit.expected_relations); const matches = state.commit.receipt_verified === true && item?.id === state.commit.item_id && state.commit.expected_version !== null && item?.version === state.commit.expected_version && state.commit.expected_hash !== null && actualHash === state.commit.expected_hash && item?.source?.state === 'fetched' && relationsMatch; state.commit = { ...state.commit, state: matches ? 'verified' : 'saved_unverified', relations_match: relationsMatch, item, version: item?.version ?? state.commit.version }; if (item) state.selected = item; }
    catch (error) { state.commit = { ...state.commit, state: 'saved_unverified', message: apiErrorText(error) }; }
    render(); return state.commit;
  }

  async function reviseItem(change) {
    if (!state.selected?.id) return null;
    const supplied = serializeRevision ? serializeRevision(change, state.selected) : change;
    if (typeof supplied.content !== 'string' || !supplied.content.trim()) {
      state.lifecycle = { state: 'error_retryable', action: 'revision', revisionDraft: supplied, message: '正本の本文を取得してから改訂してください。要旨だけでは保存できません。', error: 'canonical_content_missing' };
      render(); return state.lifecycle;
    }
    state.lifecycle = { ...state.lifecycle, state: 'saving', action: 'revision', revisionDraft: supplied }; render();
    try {
      const body = { expected_version: supplied.expected_version ?? state.selected.version, reason: supplied.reason, content: supplied.content,
        ...(supplied.title ? { title: supplied.title } : {}), ...(supplied.scope !== undefined ? { scope: supplied.scope } : {}),
        ...(supplied.owner_person_id !== undefined ? { owner_person_id: supplied.owner_person_id } : {}),
        ...(supplied.effective_at !== undefined ? { effective_at: supplied.effective_at } : {}),
        ...(supplied.expires_at !== undefined ? { expires_at: supplied.expires_at } : {}) };
      const mutation = await callKnowledgeApi(apiMutation, knowledgePath(code, `${KNOWLEDGE_ROUTES.items}/${encodeURIComponent(state.selected.id)}/revisions`), { method: 'POST', body, key: operationKey('revision', state.selected.id, state.selected.version, body) });
      const expectedRaw = mutation?.item ?? mutation?.record ?? mutation?.data ?? mutation;
      const expected = normalizeKnowledgeItem(expectedRaw);
      const expectedHash = mutation?.canonical_content_hash ?? mutation?.readback?.content_hash ?? mutation?.content_hash ?? expected?.raw?.canonical_content_hash ?? expected?.raw?.content_hash ?? null;
      const readbackPayload = await callKnowledgeApi(api, knowledgePath(code, `${KNOWLEDGE_ROUTES.items}/${encodeURIComponent(state.selected.id)}`));
      const item = normalizeKnowledgeItem(readbackPayload?.item ?? readbackPayload?.record ?? readbackPayload?.data ?? readbackPayload);
      const actualHash = readbackPayload?.canonical_content_hash ?? readbackPayload?.readback?.content_hash ?? readbackPayload?.content_hash ?? item?.raw?.canonical_content_hash ?? item?.raw?.content_hash ?? null;
      const expectedSource = expected?.raw ?? {};
      const sameReturnedFields = ['title', 'summary', 'content', 'scope', 'owner', 'applicability', 'lifecycle'].every((key) => !Object.prototype.hasOwnProperty.call(expectedSource, key) || JSON.stringify(item?.[key]) === JSON.stringify(expected?.[key]));
      const matches = expected?.id === state.selected.id && expected.version !== null && item?.id === expected.id && item?.version === expected.version && expectedHash !== null && actualHash === expectedHash && sameReturnedFields;
      if (item) { state.selected = item; state.detail = { state: 'ready', item }; }
      state.lifecycle = { state: matches ? 'verified' : 'saved_unverified', action: 'revision', item_id: expected?.id ?? state.selected?.id, version: item?.version, expected_version: expected?.version, expected_hash: expectedHash, item };
    } catch (error) { state.lifecycle = { state: isVersionConflict(error) ? 'conflict' : error.code === 'permission_denied' ? 'permission_denied' : 'error_retryable', action: 'revision', revisionDraft: supplied, message: apiErrorText(error), error: error.code, ...conflictMetadataFrom(error) }; }
    render(); return state.lifecycle;
  }

  async function retireItem(change) {
    if (!state.selected?.id) return null;
    state.lifecycle = { ...state.lifecycle, state: 'saving' }; render();
    try {
      const supplied = serializeRetire ? serializeRetire(change, state.selected) : change;
      const body = { reason: supplied.reason, state: 'retired', expected_version: state.selected.version };
      await callKnowledgeApi(apiMutation, knowledgePath(code, `${KNOWLEDGE_ROUTES.items}/${encodeURIComponent(state.selected.id)}/${KNOWLEDGE_ROUTES.lifecycle}`), { method: 'POST', body, key: operationKey('retire', state.selected.id, state.selected.version, body) });
      const current = await callKnowledgeApi(api, knowledgePath(code, `${KNOWLEDGE_ROUTES.items}/${encodeURIComponent(state.selected.id)}`));
      const item = normalizeKnowledgeItem(current?.item ?? current?.record ?? current?.data ?? current);
      const result = { state: item?.id === state.selected.id && item.lifecycle.status === 'retired' ? 'verified' : 'saved_unverified', item_id: state.selected.id, version: item?.version ?? state.selected.version, item };
      state.lifecycle = { ...result, action: 'retire' }; if (result.item) { state.selected = result.item; state.detail = { state: 'ready', item: result.item }; } onRetired?.(result);
    } catch (error) { state.lifecycle = { state: isVersionConflict(error) ? 'conflict' : error.code === 'permission_denied' ? 'permission_denied' : 'error_retryable', message: apiErrorText(error), error: error.code, ...conflictMetadataFrom(error) }; }
    render(); return state.lifecycle;
  }

  async function supersedeItem(change) {
    if (!state.selected?.id) return null;
    const supplied = { ...change };
    state.lifecycle = { ...state.lifecycle, state: 'saving', action: 'supersession', supersessionDraft: supplied }; render();
    try {
      const body = { superseded_id: supplied.superseded_id, replacement_expected_version: supplied.replacement_expected_version ?? state.selected.version,
        superseded_expected_version: supplied.superseded_expected_version, effective_at: supplied.effective_at, reason: supplied.reason };
      const mutation = await callKnowledgeApi(apiMutation, knowledgePath(code, `${KNOWLEDGE_ROUTES.items}/${encodeURIComponent(state.selected.id)}/${KNOWLEDGE_ROUTES.supersessions}`), { method: 'POST', body, key: operationKey('supersession', state.selected.id, state.selected.version, body) });
      const expectedReplacement = normalizeKnowledgeItem(mutation?.replacement);
      const expectedSuperseded = normalizeKnowledgeItem(mutation?.superseded);
      const [replacementPayload, supersededPayload] = await Promise.all([
        callKnowledgeApi(api, knowledgePath(code, `${KNOWLEDGE_ROUTES.items}/${encodeURIComponent(state.selected.id)}`)),
        callKnowledgeApi(api, knowledgePath(code, `${KNOWLEDGE_ROUTES.items}/${encodeURIComponent(supplied.superseded_id)}`)),
      ]);
      const replacement = normalizeKnowledgeItem(replacementPayload?.item ?? replacementPayload?.record ?? replacementPayload?.data ?? replacementPayload);
      const superseded = normalizeKnowledgeItem(supersededPayload?.item ?? supersededPayload?.record ?? supersededPayload?.data ?? supersededPayload);
      const relationMatches = replacement?.relations?.some((edge) => edge?.relation === 'supersedes' && edge?.from_id === replacement.id && edge?.to_id === superseded.id && edge?.effective_at === supplied.effective_at);
      const matches = expectedReplacement?.version !== null && expectedSuperseded?.version !== null
        && replacement?.version === expectedReplacement.version && superseded?.version === expectedSuperseded.version
        && replacement?.lifecycle?.effective_at === supplied.effective_at && superseded?.lifecycle?.expires_at === supplied.effective_at && relationMatches;
      if (replacement) { state.selected = replacement; state.detail = { state: 'ready', item: replacement }; }
      state.lifecycle = { state: matches ? 'verified' : 'saved_unverified', action: 'supersession', item_id: replacement?.id, version: replacement?.version, superseded_item_id: superseded?.id, item: replacement };
    } catch (error) {
      state.lifecycle = { state: isVersionConflict(error) ? 'conflict' : error.code === 'permission_denied' ? 'permission_denied' : 'error_retryable', action: 'supersession', supersessionDraft: supplied, message: apiErrorText(error), error: error.code, ...conflictMetadataFrom(error) };
    }
    render(); return state.lifecycle;
  }

  async function runPreview(input) {
    state.preview = { ...state.preview, ...input, state: 'loading' }; state.view = 'preview'; render();
    try {
      const savedDraftId = state.candidate.draft_id ?? state.draft.draft_id ?? state.draft.id;
      const candidate = state.candidate.candidate ?? state.candidate;
      const selectedItem = state.preview.item_id && state.selected?.id === state.preview.item_id ? state.selected : null;
      const draftId = savedDraftId ?? selectedItem?.id;
      const draftVersion = savedDraftId
        ? state.draft.revision ?? state.draft.version ?? state.candidate.draft_revision ?? state.candidate.version
        : selectedItem?.version;
      const draftContent = savedDraftId
        ? state.draft.content ?? candidate.content ?? candidate.summary ?? state.draft.input_text
        : selectedItem?.content;
      if (!draftId || draftVersion === null || draftVersion === undefined || !String(draftVersion).trim() || !optionalText(draftContent).trim()) {
        state.preview = { ...state.preview, state: 'unknown', message: selectedItem && !optionalText(selectedItem.content).trim()
          ? '試験対象の正本全文を確認できません。要旨だけでは試験しません。'
          : '試験対象のID・版・全文を確認できません。' };
        render(); return null;
      }
      const previewVersion = typeof draftVersion === 'string' ? draftVersion : String(draftVersion);
      const serializedBody = serializePreview ? serializePreview(input, state.candidate) : {
        question: input.question,
        scenario: input.context ?? input.scenario ?? null,
        draft_version: previewVersion,
        draft: {
          id: draftId, version: previewVersion,
          title: savedDraftId ? candidate.title ?? state.draft.title ?? '' : selectedItem.title ?? '',
          summary: savedDraftId ? candidate.summary ?? state.draft.summary ?? '' : selectedItem.summary ?? '',
          content: draftContent,
          applicability_conditions: savedDraftId ? candidate.applicability ?? state.draft.applicability ?? null : selectedItem.applicability?.conditions ?? null,
        },
      };
      const body = {
        ...serializedBody,
        ...(input.sample_answer !== undefined ? { sample_answer: input.sample_answer } : {}),
        draft_version: previewVersion,
        draft: { ...(serializedBody?.draft ?? {}), id: serializedBody?.draft?.id ?? draftId, version: previewVersion },
      };
      const payload = await callKnowledgeApi(apiMutation, knowledgePath(code, KNOWLEDGE_ROUTES.preview), { method: 'POST', body, key: operationKey('preview', draftId, previewVersion, body) });
      state.preview = { ...state.preview, ...(payload?.preview ?? payload?.data ?? payload), state: 'ready' };
    } catch (error) { state.preview = { ...state.preview, state: error.code === 'permission_denied' ? 'permission_denied' : 'error_retryable', message: apiErrorText(error), error: error.code }; }
    render(); return state.preview;
  }

  const controller = { state, render, destroy, loadItems, loadAuthorityDomains, loadDestination, saveDestination, selectItem, createDraft, resumeDraft, discardDraft, applyProposal, saveCandidate, commitCandidate, continueStoppedSave, retryPendingSave, reapplyPendingDraftUpdate, readbackCommit, reviseItem, supersedeItem, retireItem, runPreview, paths: { items: () => buildKnowledgeItemsPath(code, state.filters), drafts: () => knowledgePath(code, KNOWLEDGE_ROUTES.drafts), destination: destinationPath } };
  render();
  const initialLocation = options.location ?? globalThis.location;
  if (initialLocation?.href) {
    const initialUrl = new URL(initialLocation.href);
    const initialDraftId = initialUrl.searchParams.get('knowledge_draft');
    if (initialDraftId && initialUrl.searchParams.get('knowledge_project') === code) void resumeDraft(initialDraftId);
  }
  if (options.autoLoad !== false) void loadItems();
  if (options.autoLoad !== false) void loadAuthorityDomains();
  if (options.autoLoad !== false && destinationPath()) void loadDestination();
  return controller;
}

export const createKnowledgeOutcomeModule = createKnowledgeOutcomeController;
