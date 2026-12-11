/*
 * World Model view (現状と見通し).
 *
 * Shows recorded observations apart from the variables and models that are
 * the owner's way of seeing them (which may be hypotheses), plus model
 * adoptions.  The host injects the fetcher and base path; this module keeps
 * no global state.  The empty state also offers the host's first-user
 * variable-and-observation registration route. Each section loads on its own: a failed
 * or unverifiable section is reported in place and never shown as zero items.
 *
 * Drawn with the organization edition's screen pattern (workspace-kit): a
 * section title under the page head, then one ledger per block. Rows are not
 * selectable, so the view never writes to the host's rail; the only write is
 * the explicit first-registration form shown for a confirmed empty state.
 *
 * A section the host cannot serve answers `{ status: 'unavailable', reason }`
 * (HTTP 200).  It is shown as unavailable, never as zero items; a host with no
 * World Model source at all can pass `unavailableNotice` to show one notice
 * with its own copy instead of four.
 */

import { workspaceActions, workspaceButton, workspaceLedger, workspaceNotice, workspaceSectionTitle, workspaceSkeleton } from './workspace-kit.js?capability=workspace-skeleton-v1';

export const WORLD_MODEL_VIEW_CONTRACT_VERSION = 'brainbase.world-model-view.v1';

export const WORLD_MODEL_SECTIONS = Object.freeze(['variables', 'models', 'observations', 'adoptions']);

const SECTION_KEYS = Object.freeze({ variables: 'records', models: 'records', observations: 'observations', adoptions: 'adoptions' });

export const EPISTEMIC_STATE_LABELS = Object.freeze({
  unverified: '未検証',
  hypothesis: '仮説',
  supported: '支持',
  verified: '検証済み',
  refuted: '反証',
});
const ADOPTION_LABELS = Object.freeze({ draft: '下書き', proposed: '提案中', approved: '承認済み', retired: '終了' });
const VALIDATION_LABELS = Object.freeze({ unverified: '未検証', in_progress: '検証中', supported: '支持', verified: '検証済み', refuted: '反証' });
const SOURCE_KIND_LABELS = Object.freeze({ candidate: '候補', document: '文書', observation: '観測', decision: '判断', import: '取り込み' });
const USE_LABELS = Object.freeze({ draft: '下書き', judgment: '判断', evaluation: '評価', execution: '実行' });
const UNREADABLE_LABELS = Object.freeze({
  authorization_denied: '読む権限がない',
  scope_violation: '扱える範囲の外',
  invalid_input: '変数の定義と合わない',
  not_found: '参照先が見つからない',
});
const UNAVAILABLE_SECTION_LABELS = Object.freeze({
  variables: '変数',
  models: 'モデル',
  observations: '観測',
  adoptions: 'モデルの採用',
});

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

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function formatDateTime(value) {
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(time)) return '日時不明';
  const date = new Date(time);
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatValue(value, unit) {
  const rendered = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : JSON.stringify(value);
  return unit ? `${rendered} ${unit}` : rendered;
}

function isRevisionRef(value) {
  return isRecord(value) && typeof value.id === 'string' && typeof value.revision === 'string';
}

function isDefinitionRecord(value, type) {
  return isRecord(value) && isRecord(value.definition) && value.definition.type === type
    && typeof value.definition.id === 'string' && typeof value.definition.revision === 'string';
}

function isObservation(value) {
  return isRecord(value) && typeof value.id === 'string' && isRevisionRef(value.variableRef)
    && typeof value.subjectId === 'string' && typeof value.occurredAt === 'string' && typeof value.recordedAt === 'string'
    && isRecord(value.period) && isRecord(value.sourceRef) && 'value' in value;
}

function isAdoption(value) {
  return isRecord(value) && typeof value.adoptionId === 'string' && isRevisionRef(value.modelRef)
    && typeof value.adoptionState === 'string' && isRecord(value.candidate);
}

const ITEM_CHECKS = Object.freeze({
  variables: (item) => isDefinitionRecord(item, 'variable'),
  models: (item) => isDefinitionRecord(item, 'model'),
  observations: isObservation,
  adoptions: isAdoption,
});

/**
 * Normalize one section response.  A missing array or a malformed item is
 * `invalid`; an empty array is `empty` only when the host confirmed absence.
 */
export function normalizeWorldModelSection(section, payload) {
  const key = SECTION_KEYS[section];
  if (key && isRecord(payload) && (payload.status === 'unavailable' || payload.state === 'unavailable')) {
    return { state: 'unavailable', items: null, reason: text(payload.reason) };
  }
  if (!key || !isRecord(payload) || !Array.isArray(payload[key])) {
    return { state: 'invalid', items: null, reason: '応答の形式が不正です' };
  }
  const items = payload[key];
  if (!items.every(ITEM_CHECKS[section])) return { state: 'invalid', items: null, reason: '応答の記録の形式が不正です' };
  const unreadableCount = Number.isInteger(payload.unreadable?.count) && payload.unreadable.count > 0 ? payload.unreadable.count : 0;
  const unreadableCodes = Array.isArray(payload.unreadable?.codes) ? payload.unreadable.codes.filter((code) => typeof code === 'string') : [];
  const unreadable = { count: unreadableCount, codes: unreadableCodes };
  if (items.length === 0) {
    return payload.absence_confirmed === true && unreadableCount === 0
      ? { state: 'empty', items: [], unreadable }
      : { state: 'unknown', items: null, unreadable };
  }
  return { state: unreadableCount > 0 ? 'partial' : 'ready', items, unreadable };
}

function unreadableMessage(unreadable) {
  const reasons = unreadable.codes.map((code) => UNREADABLE_LABELS[code] ?? code).join('、');
  return `記録件数は未確認です。0件とは確認できません。読めない記録が${unreadable.count}件あります${reasons ? `（${reasons}）` : ''}。読めた記録だけを表示しています。`;
}

function refLabel(ref, names) {
  const name = names.get(ref.id);
  return name ? `${name}（${ref.id}@${ref.revision}）` : `${ref.id}@${ref.revision}`;
}

/** A ledger cell with a main line and quieter detail lines (the World Model rows wrap instead of cutting text). */
function stack(doc, main, details = [], className = '') {
  const cell = makeElement(doc, 'span', { className: `bb-wm-cell${className ? ` ${className}` : ''}` });
  cell.append(makeElement(doc, 'span', { className: 'bb-wm-main', text: main }));
  for (const detail of details) {
    if (!detail) continue;
    const [value, tone] = Array.isArray(detail) ? detail : [detail, ''];
    cell.append(makeElement(doc, 'small', { className: tone ? `is-${tone}` : undefined, text: value }));
  }
  return cell;
}

/** One element for a notice body, so the kit's label column stays on the left. */
function noticeBody(doc, message, action) {
  const body = makeElement(doc, 'div', { className: 'bb-wm-notice-body' });
  body.append(makeElement(doc, 'p', { text: message }));
  if (action) body.append(action);
  return body;
}

/**
 * A section's state as a notice, or nothing when its rows can be shown.
 * Returns `{ notice, rows }`: rows is false when the section has none to show.
 */
function sectionStatus(doc, label, section, sectionState, callbacks, emptyText) {
  const { state } = sectionState;
  if (state === 'loading' || state === 'idle') {
    const notice = sectionState.reloading
      ? workspaceNotice(doc, { label, text: '読み込んでいます。' })
      : workspaceSkeleton(doc, { variant: 'rows', count: 2, ariaLabel: `${label}を読み込み中` });
    return { notice, rows: false };
  }
  if (state === 'approval_unverifiable') {
    return {
      notice: workspaceNotice(doc, { label, tone: 'warning', text: '承認を確かめられないため表示できません。承認済みの採用を確かめる仕組みがこのホストにありません。ほかの欄はそのまま使えます。' }),
      rows: false,
    };
  }
  if (state === 'error' || state === 'invalid') {
    const retry = workspaceButton(doc, { text: '再試行', variant: 'quiet', onClick: () => void callbacks.onRetry?.(section) });
    return {
      notice: workspaceNotice(doc, { label, tone: 'danger', text: noticeBody(doc, `読み取れませんでした（${sectionState.reason ?? '理由不明'}）。0件とは確認できません。`, retry) }),
      rows: false,
    };
  }
  if (state === 'unavailable') {
    return {
      notice: workspaceNotice(doc, { label, tone: 'warning', text: `このホストでは読めません（${sectionState.reason ?? '理由不明'}）。0件とは確認できません。` }),
      rows: false,
    };
  }
  if (state === 'unknown') {
    const message = sectionState.unreadable?.count
      ? unreadableMessage(sectionState.unreadable)
      : '記録の有無を確かめられません。0件とは確認できません。';
    return { notice: workspaceNotice(doc, { label, tone: 'warning', text: message }), rows: false };
  }
  if (state === 'empty') return { notice: workspaceNotice(doc, { label, text: emptyText }), rows: false };
  if (state === 'partial') return { notice: workspaceNotice(doc, { label, tone: 'warning', text: unreadableMessage(sectionState.unreadable) }), rows: true };
  return { notice: null, rows: true };
}

function epistemicText(state) {
  return EPISTEMIC_STATE_LABELS[state] ?? null;
}

/**
 * The host supplies per-record permission, transport, and a reload of canonical data.
 * The second callback argument carries the originating record and catalog scope.
 */
export function foundationRetirementAction(doc, record, type, callbacks, scopeIds = []) {
  const definition = record.definition ?? record;
  const { id, revision } = definition;
  if (!text(id) || typeof revision !== 'string' || !/^[1-9]\d*$/u.test(revision)
    || [definition.adoptionState, definition.lifecycle, definition.status, record.status, record.payload?.status]
      .some((value) => typeof value === 'string' && /^(superseded|rejected|retired)/u.test(value))
    || typeof callbacks.onRetire !== 'function' || typeof callbacks.load !== 'function') return null;
  const request = { id, type, expected_revision: revision };
  const context = { record, scopeIds };
  if (callbacks.canRetire?.(request, context) !== true) return null;

  const control = makeElement(doc, 'div');
  const feedback = makeElement(doc, 'div');
  const button = workspaceButton(doc, {
    text: '退役にする',
    variant: 'quiet',
    async onClick() {
      if (button.disabled || doc.defaultView?.confirm('この記録を退役にしますか？') !== true) return;
      button.disabled = true;
      feedback.replaceChildren();
      try {
        await callbacks.onRetire(request, context);
      } catch {
        feedback.append(workspaceNotice(doc, { label: '退役を確認できません', text: '通信状態を確認して、もう一度お試しください。', tone: 'danger', role: 'alert' }));
        button.disabled = false;
        return;
      }
      button.hidden = true;
      try {
        await callbacks.load();
      } catch {
        feedback.append(workspaceNotice(doc, { label: '再読み込み失敗', text: '退役は保存されました。画面を再読み込みしてください。', tone: 'danger', role: 'alert' }));
      }
    },
  });
  control.append(button, feedback);
  return control;
}

function viewRows(doc, state, statuses, variableNames, callbacks) {
  const rows = [];
  if (statuses.variables.rows) {
    for (const record of state.variables.items) {
      const definition = record.definition;
      const epistemic = epistemicText(definition.epistemicState);
      rows.push({
        key: `variable:${definition.id}`,
        cells: [
          stack(doc, text(definition.meaning) ?? definition.id, [
            text(definition.subject) ? `対象: ${text(definition.subject)}` : null,
            text(definition.unit) ? `単位: ${text(definition.unit)}` : null,
            text(definition.measurementMethod) ? `測り方: ${text(definition.measurementMethod)}` : null,
          ]),
          stack(doc, '変数', [ADOPTION_LABELS[definition.adoptionState] ?? (definition.adoptionState ? String(definition.adoptionState) : '採用 未記録')]),
          stack(doc, epistemic ?? '未記録', [], epistemic ? `is-${definition.epistemicState}` : 'is-unresolved'),
          { text: `${definition.id}@${definition.revision}`, className: 'bb-wm-code' },
        ],
      });
    }
  }
  if (statuses.models.rows) {
    for (const record of state.models.items) {
      const definition = record.definition;
      const refs = (value) => (Array.isArray(value) && value.length > 0 ? value.filter(isRevisionRef).map((ref) => refLabel(ref, variableNames)).join('、') : null);
      const epistemic = epistemicText(definition.epistemicState);
      const description = stack(doc, text(definition.meaning) ?? definition.id, [
        text(definition.relationship) ? `関係: ${text(definition.relationship)}` : null,
        text(definition.uncertainty) ? `不確かさ: ${text(definition.uncertainty)}` : null,
        refs(definition.inputVariableRefs) ? `入力: ${refs(definition.inputVariableRefs)}` : null,
        refs(definition.outputVariableRefs) ? `出力: ${refs(definition.outputVariableRefs)}` : null,
      ]);
      const retirement = foundationRetirementAction(doc, record, 'model', callbacks);
      const descriptionCell = retirement ? makeElement(doc, 'div') : description;
      if (retirement) {
        const details = makeElement(doc, 'details');
        details.append(makeElement(doc, 'summary', { text: '記録の詳細' }), retirement);
        descriptionCell.append(description, details);
      }
      rows.push({
        key: `model:${definition.id}`,
        cells: [
          descriptionCell,
          stack(doc, 'モデル', [`検証: ${VALIDATION_LABELS[definition.validationState] ?? '未記録'}`]),
          stack(doc, epistemic ?? '未記録', [], epistemic ? `is-${definition.epistemicState}` : 'is-unresolved'),
          { text: `${definition.id}@${definition.revision}`, className: 'bb-wm-code' },
        ],
      });
    }
  }
  return rows;
}

function observationRows(doc, state, names, units) {
  const correctedBy = new Map();
  for (const observation of state.observations.items) {
    if (typeof observation.supersedes === 'string') correctedBy.set(observation.supersedes, observation.id);
  }
  return state.observations.items.map((observation) => {
    const newer = correctedBy.get(observation.id);
    const source = observation.sourceRef;
    const chain = [];
    if (typeof observation.supersedes === 'string') chain.push([`観測「${observation.supersedes}」を訂正`, 'accent']);
    if (newer) chain.push([`観測「${newer}」で訂正済み`, 'warning']);
    return {
      key: observation.id,
      className: newer ? 'is-superseded' : '',
      cells: [
        stack(doc, observation.subjectId, [refLabel(observation.variableRef, names)]),
        stack(doc, formatValue(observation.value, units.get(observation.variableRef.id)), chain, 'is-value'),
        stack(doc, `${formatDateTime(observation.period.from)} 〜 ${formatDateTime(observation.period.until)}`, [`発生 ${formatDateTime(observation.occurredAt)}`]),
        stack(doc, formatDateTime(observation.recordedAt)),
        stack(doc, `${SOURCE_KIND_LABELS[source.sourceKind] ?? String(source.sourceKind)}（${String(source.sourceId)}）`, [`観測ID ${observation.id}`]),
      ],
    };
  });
}

function adoptionRows(doc, state, modelNames) {
  return state.adoptions.items.map((adoption) => {
    const candidate = adoption.candidate;
    return {
      key: adoption.adoptionId,
      cells: [
        stack(doc, refLabel(adoption.modelRef, modelNames)),
        stack(doc, ADOPTION_LABELS[adoption.adoptionState] ?? String(adoption.adoptionState), [], adoption.adoptionState === 'approved' ? 'is-approved' : 'is-pending'),
        stack(doc, text(candidate.hypothesis) ?? '仮説の記録なし', [
          EPISTEMIC_STATE_LABELS[candidate.epistemicState] ? `候補の認識: ${EPISTEMIC_STATE_LABELS[candidate.epistemicState]}` : null,
          Array.isArray(candidate.evidenceIds) ? `証拠 ${candidate.evidenceIds.length}件` : null,
        ]),
        stack(doc, USE_LABELS[adoption.authorizedUse] ?? text(adoption.authorizedUse) ?? '未記録'),
        stack(doc, isRevisionRef(adoption.approvalRef) ? `${adoption.approvalRef.id}@${adoption.approvalRef.revision}` : 'なし'),
        stack(doc, formatDateTime(adoption.adoptedAt)),
      ],
    };
  });
}

function namesOf(section) {
  const names = new Map();
  const units = new Map();
  for (const record of section.items ?? []) {
    const definition = record.definition;
    if (text(definition.meaning)) names.set(definition.id, text(definition.meaning));
    if (text(definition.unit)) units.set(definition.id, text(definition.unit));
  }
  return { names, units };
}

function block(doc, label, heading, lead) {
  const section = makeElement(doc, 'section', { className: 'bb-wm-block', attrs: { 'aria-label': label } });
  section.append(makeElement(doc, 'h3', { className: 'bb-wm-heading', text: heading }), makeElement(doc, 'p', { className: 'bb-wm-lead', text: lead }));
  return section;
}

/**
 * The host's single notice when no section can be served: its title and
 * guidance, then the reasons the sections gave.  Null when the host passed no
 * copy or when any section is readable, loading or failed in another way.
 */
function unavailableSummary(doc, state, unavailableNotice) {
  if (!isRecord(unavailableNotice) || !text(unavailableNotice.title)) return null;
  if (!WORLD_MODEL_SECTIONS.every((section) => state[section]?.state === 'unavailable')) return null;
  const labels = isRecord(unavailableNotice.reasonLabels) ? unavailableNotice.reasonLabels : {};
  const reasonText = (reason) => {
    const value = text(reason);
    return value && Object.hasOwn(labels, value) && text(labels[value]) ? text(labels[value]) : value ?? '理由不明';
  };
  const groupedReasons = [];
  for (const section of WORLD_MODEL_SECTIONS) {
    const reason = reasonText(state[section].reason);
    const existing = groupedReasons.find((group) => group.reason === reason);
    if (existing) existing.sections.push(UNAVAILABLE_SECTION_LABELS[section]);
    else groupedReasons.push({ reason, sections: [UNAVAILABLE_SECTION_LABELS[section]] });
  }
  const body = makeElement(doc, 'div', { className: 'bb-wm-notice-body' });
  if (text(unavailableNotice.guidance)) body.append(makeElement(doc, 'p', { text: text(unavailableNotice.guidance) }));
  body.append(makeElement(doc, 'p', {
    className: 'bb-wm-unavailable-status',
    text: '記録件数は未確認です。0件とは確認できません。',
  }));

  const details = makeElement(doc, 'details', { className: 'bb-wm-unavailable-details' });
  details.append(makeElement(doc, 'summary', {
    className: 'bb-wm-unavailable-summary',
    text: `理由と対象欄を確認（${WORLD_MODEL_SECTIONS.length}欄）`,
  }));
  const reasonList = makeElement(doc, 'ul', {
    className: 'bb-wm-unavailable-reason-list',
    attrs: { 'aria-label': '未接続の理由' },
  });
  for (const group of groupedReasons) {
    const item = makeElement(doc, 'li', { className: 'bb-wm-unavailable-reason' });
    item.append(
      makeElement(doc, 'strong', { className: 'bb-wm-unavailable-reason-label', text: group.sections.join('・') }),
      makeElement(doc, 'span', { className: 'bb-wm-unavailable-reason-copy', text: `理由: ${group.reason}` }),
    );
    reasonList.append(item);
  }
  details.append(reasonList);
  body.append(details);
  return workspaceNotice(doc, { label: text(unavailableNotice.title), text: body, tone: 'info' });
}

/**
 * The current Personal Web is a read-mostly World Model surface. Show the
 * first-registration entry only after variables and observations have both
 * been confirmed empty;
 * an unknown, partial or unavailable section must not be presented as an
 * empty World Model.
 */
function registrationField(doc, { id, label, type = 'text', value = '', required = true, attrs = {}, options = [] } = {}) {
  const field = makeElement(doc, 'div', { className: 'bb-wm-registration-field' });
  const labelElement = makeElement(doc, 'label', { text: label, attrs: { for: id } });
  const input = makeElement(doc, type === 'select' ? 'select' : 'input', {
    className: 'bb-wm-registration-input',
    attrs: { id, name: id, type: type === 'select' ? undefined : type, required, ...attrs },
  });
  if (type === 'select') {
    for (const option of options) {
      input.append(makeElement(doc, 'option', { text: option.label, attrs: { value: option.value } }));
    }
    input.value = value;
  } else {
    input.value = value;
  }
  field.append(labelElement, input);
  return { field, input, id };
}

function registrationValue(raw, valueKind) {
  const value = String(raw ?? '').trim();
  if (!value) return { error: '最初の観測値を入力してください。' };
  if (valueKind === 'number') {
    const number = Number(value);
    return Number.isFinite(number) ? { value: number } : { error: '数値の観測値を入力してください。' };
  }
  if (valueKind === 'boolean') {
    if (value === 'true' || value === 'はい') return { value: true };
    if (value === 'false' || value === 'いいえ') return { value: false };
    return { error: '真偽値は「true」または「false」で入力してください。' };
  }
  return { value };
}

function emptyRegistrationEntry(doc, state, callbacks, registration = {}) {
  if (state.variables?.state !== 'empty' || state.observations?.state !== 'empty') return null;
  const formFields = {};
  const form = makeElement(doc, 'form', {
    className: 'bb-wm-registration-form',
    attrs: { 'aria-label': '最初の変数と観測値を登録' },
  });
  const fields = [
    registrationField(doc, { id: 'bb-wm-registration-meaning', label: '何を記録するか', attrs: { autocomplete: 'off' } }),
    registrationField(doc, { id: 'bb-wm-registration-subject', label: '対象', attrs: { autocomplete: 'off' } }),
    registrationField(doc, {
      id: 'bb-wm-registration-value-kind', label: '値の種類', type: 'select', value: 'number',
      options: [
        { value: 'number', label: '数値' },
        { value: 'boolean', label: 'はい／いいえ' },
        { value: 'string', label: '文字' },
        { value: 'state', label: '状態' },
      ],
    }),
    registrationField(doc, { id: 'bb-wm-registration-unit', label: '単位（数値の場合）', required: false, attrs: { autocomplete: 'off' } }),
    registrationField(doc, {
      id: 'bb-wm-registration-aggregation', label: '集計方法', type: 'select', value: 'last',
      options: [
        { value: 'last', label: '最新の値' },
        { value: 'sum', label: '合計' },
        { value: 'average', label: '平均' },
        { value: 'count', label: '件数' },
        { value: 'none', label: '集計しない' },
      ],
    }),
    registrationField(doc, { id: 'bb-wm-registration-granularity', label: '記録の単位', value: '日', attrs: { autocomplete: 'off' } }),
    registrationField(doc, { id: 'bb-wm-registration-method', label: '測り方', attrs: { autocomplete: 'off' } }),
    registrationField(doc, { id: 'bb-wm-registration-value', label: '最初の観測値', attrs: { autocomplete: 'off' } }),
  ];
  for (const { field, input, id } of fields) {
    formFields[id] = input;
    form.append(field);
  }
  const status = makeElement(doc, 'p', {
    className: 'bb-wm-registration-status',
    text: registration.message ?? '登録すると、この画面の記録として読み直します。',
    attrs: { 'aria-live': 'polite' },
  });
  const submit = workspaceButton(doc, {
    text: registration.state === 'saving' ? '登録しています…' : '変数と観測値を登録',
    variant: 'primary',
    disabled: registration.state === 'saving',
    attrs: { type: 'submit' },
  });
  form.addEventListener('submit', (event) => {
    event?.preventDefault?.();
    const parsed = registrationValue(formFields['bb-wm-registration-value'].value, formFields['bb-wm-registration-value-kind'].value);
    const payload = {
      meaning: String(formFields['bb-wm-registration-meaning'].value ?? '').trim(),
      subject: String(formFields['bb-wm-registration-subject'].value ?? '').trim(),
      valueKind: String(formFields['bb-wm-registration-value-kind'].value ?? '').trim(),
      unit: String(formFields['bb-wm-registration-unit'].value ?? '').trim(),
      aggregation: String(formFields['bb-wm-registration-aggregation'].value ?? '').trim(),
      granularity: String(formFields['bb-wm-registration-granularity'].value ?? '').trim(),
      measurementMethod: String(formFields['bb-wm-registration-method'].value ?? '').trim(),
      value: parsed.value,
    };
    if (!payload.meaning || !payload.subject || !payload.granularity || !payload.measurementMethod) {
      status.textContent = '何を記録するか、対象、記録の単位、測り方を入力してください。';
      return;
    }
    if (payload.valueKind === 'number' && !payload.unit) {
      status.textContent = '数値を記録する場合は単位を入力してください。';
      return;
    }
    if (parsed.error) {
      status.textContent = parsed.error;
      return;
    }
    return callbacks.onRegister?.(payload);
  });
  form.append(status, submit);
  const guidance = workspaceNotice(doc, {
    label: '最初の登録',
    text: [
      makeElement(doc, 'p', { text: 'ここから変数と最初の観測値を登録できます。登録者と記録日時は、この手元のWebホストが決めます。' }),
      form,
      makeElement(doc, 'p', { className: 'bb-wm-registration-boundary', text: 'モデルの作成・採用や、既存観測の訂正はこの初回登録の対象外です。確認と権限が必要な別の手順で扱います。' }),
    ],
  });
  guidance.className += ' bb-wm-registration-guidance';
  return guidance;
}

// --- Resource domains (brainbase.world-model-resources.v1, ADR-029) -------------------------------

/** The resource-domain choices, `all` first.  Anything outside the three domains is 資源外 and is only shown under `all`. */
export const RESOURCE_DOMAIN_FILTERS = Object.freeze(['all', 'human_cognitive', 'ai_token', 'resource_allocation']);
const RESOURCE_DOMAINS = RESOURCE_DOMAIN_FILTERS.slice(1);
export const RESOURCE_DOMAIN_LABELS = Object.freeze({
  all: '全て',
  human_cognitive: '人の認知資源',
  ai_token: 'AI のトークン資源',
  resource_allocation: '資源配分',
});
export const COGNITIVE_LOAD_STATE_LABELS = Object.freeze({
  healthy: '正常',
  strained: '注意',
  overloaded: '逼迫',
  unconfirmed: '未確認',
});
/** Existing token-backed badge tones (graph-view-shared.css); unconfirmed stays the muted default. */
const LOAD_STATE_TONES = Object.freeze({ healthy: 'success', strained: 'warning', overloaded: 'danger', unconfirmed: null });
const RESOURCE_PREFIXES = Object.freeze([
  ['var.resource.human.', 'human_cognitive'],
  ['var.resource.ai.', 'ai_token'],
  ['var.allocation.', 'resource_allocation'],
  // Compatibility with the brief's earlier spelling; the catalog itself uses var.allocation.*.
  ['var.resource.allocation.', 'resource_allocation'],
]);
const COGNITIVE_LOAD_VARIABLE = 'var.resource.human.cognitive_load_state';
const AI_WASTE_VARIABLE = 'var.resource.ai.waste_ratio';
const READABLE_SECTION_STATES = new Set(['ready', 'partial', 'empty']);

/**
 * The shared resource contract (brainbase.world-model-resources.v1), read on demand so the view's
 * own module graph is unchanged for hosts and cached tabs that do not serve it.
 */
export function loadWorldModelResourceContract() {
  return import('./world-model-resources.js');
}

function freshnessMaxMs(contract) {
  return contract.COGNITIVE_LOAD_THRESHOLDS.freshnessMaxHours * 60 * 60 * 1000;
}

/**
 * The resource domain of a Variable ID: the standard catalog's `resourceDomain` (from `contract`,
 * the brainbase.world-model-resources.v1 module) first, then the ID prefix (`var.resource.human.*`,
 * `var.resource.ai.*`, `var.allocation.*`).  Null is 資源外.
 */
export function resourceDomainOfVariable(variableId, contract = null) {
  if (typeof variableId !== 'string') return null;
  const spec = contract?.getStandardResourceVariableSpec(variableId);
  if (spec) return spec.resourceDomain;
  for (const [prefix, domain] of RESOURCE_PREFIXES) {
    if (variableId.startsWith(prefix) && variableId.length > prefix.length) return domain;
  }
  return null;
}

function refDomains(refs, contract) {
  return Array.isArray(refs) ? refs.filter(isRevisionRef).map((ref) => resourceDomainOfVariable(ref.id, contract)).filter(Boolean) : [];
}

/** A model's domains are those of the variables it reads and writes (the standard spec when the record carries none). */
function modelDomains(definition, contract) {
  const standard = contract?.STANDARD_RESOURCE_MODELS.find((model) => model.id === definition?.id);
  const domains = [
    ...refDomains(definition?.inputVariableRefs, contract), ...refDomains(definition?.outputVariableRefs, contract),
    ...(standard ? [...refDomains(standard.inputVariableRefs, contract), ...refDomains(standard.outputVariableRefs, contract)] : []),
  ];
  return new Set(domains);
}

function normalizeResourceDomain(value) {
  return RESOURCE_DOMAIN_FILTERS.includes(value) ? value : 'all';
}

/** Whether a loaded section holds any record in a resource domain (the resource block is drawn only then). */
function hasResourceRecords(state, contract) {
  const items = (section) => (Array.isArray(state[section]?.items) ? state[section].items : []);
  return items('variables').some((record) => resourceDomainOfVariable(record.definition.id, contract))
    || items('observations').some((observation) => resourceDomainOfVariable(observation.variableRef.id, contract))
    || items('models').some((record) => modelDomains(record.definition, contract).size > 0);
}

function nowMillis(now) {
  const value = typeof now === 'function' ? now() : now;
  const time = value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : Date.now();
  return Number.isFinite(time) ? time : Date.now();
}

/** The newest observation per variable, skipping the ones a later observation corrected. */
function latestObservations(observations) {
  const corrected = new Set(observations.filter((item) => typeof item.supersedes === 'string').map((item) => item.supersedes));
  const latest = new Map();
  for (const observation of observations) {
    if (corrected.has(observation.id)) continue;
    const time = Date.parse(observation.occurredAt);
    const id = observation.variableRef.id;
    const previous = latest.get(id);
    if (!previous || (Number.isFinite(time) && !(Date.parse(previous.occurredAt) >= time))) latest.set(id, observation);
  }
  return latest;
}

function isFresh(observation, now, contract) {
  const time = Date.parse(observation.occurredAt);
  return Number.isFinite(time) && time <= now && now - time <= freshnessMaxMs(contract);
}

function hasUsableValue(observation) {
  const { value } = observation;
  if (value === null || value === undefined) return false;
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'string' || typeof value === 'boolean' || isRecord(value);
}

/**
 * Whether a fresh, usable observation is a confirmed current value.  An evaluator variable counts
 * only when its evaluator does not answer 未確認; a record that says `status: 'unconfirmed'` never counts.
 */
function isConfirmedObservation(id, observation, now, contract) {
  if (!isFresh(observation, now, contract) || !hasUsableValue(observation)) return false;
  if (id === COGNITIVE_LOAD_VARIABLE) return cognitiveLoadEvaluation(observation, now, contract).state !== 'unconfirmed';
  if (id === AI_WASTE_VARIABLE) return aiWasteEvaluation(observation, now, contract).state !== 'unconfirmed';
  return !(isRecord(observation.value) && observation.value.status === 'unconfirmed');
}

const PARTIAL_OBSERVATIONS_NOTE = '一部未接続：読めない観測があるため、件数と最新状態を確定できません';

/**
 * Where one domain stands: how many of its variables have a fresh observation, how many are
 * unconfirmed (registered but missing, stale over 24h, unreadable) and how many are not connected.
 * A count is null (未確認) when the section it depends on could not be read; it is never rounded to 0.
 * When the observations are only partly readable (`partial`), an unreadable record may be a newer
 * value or a correction, so every count and the evaluator state are 未確認 (一部未接続).
 */
export function summarizeResourceDomain(state, domain, now, contract) {
  if (!contract) throw new TypeError('contract is required');
  const at = nowMillis(now);
  const variablesReadable = READABLE_SECTION_STATES.has(state.variables?.state);
  const observationsReadable = READABLE_SECTION_STATES.has(state.observations?.state);
  const observationsComplete = ['ready', 'empty'].includes(state.observations?.state);
  const variables = variablesReadable ? state.variables.items ?? [] : [];
  const observations = observationsReadable ? state.observations.items ?? [] : [];
  const domainOf = (id) => resourceDomainOfVariable(id, contract);
  const unconnectedUntilReady = (id) => contract.getStandardResourceVariableSpec(id)?.unconnectedUntilSourceReady === true;
  const registered = new Set(variables.map((record) => record.definition.id).filter((id) => domainOf(id) === domain));
  const ids = new Set([
    ...contract.STANDARD_RESOURCE_VARIABLES.filter((spec) => spec.resourceDomain === domain).map((spec) => spec.id),
    ...registered,
    ...observations.map((item) => item.variableRef.id).filter((id) => domainOf(id) === domain),
  ]);
  const latest = latestObservations(observations.filter((item) => domainOf(item.variableRef.id) === domain));
  const counts = { observed: 0, unconfirmed: 0, notConnected: 0 };
  for (const id of ids) {
    const observation = latest.get(id);
    if (observation) {
      if (isConfirmedObservation(id, observation, at, contract)) counts.observed += 1;
      else counts.unconfirmed += 1;
    } else if (!observationsComplete || (!variablesReadable && !unconnectedUntilReady(id))) {
      counts.unconfirmed += 1;
    } else if (registered.has(id) && !unconnectedUntilReady(id)) {
      counts.unconfirmed += 1;
    } else {
      counts.notConnected += 1;
    }
  }
  if (state.observations?.state === 'partial') {
    return {
      domain,
      total: ids.size,
      partial: true,
      observed: null,
      unconfirmed: null,
      notConnected: null,
      evaluation: domain === 'resource_allocation'
        ? domainEvaluation(domain, latest, at, observationsReadable, contract)
        : { label: '未確認（一部未接続）', state: 'unconfirmed', note: PARTIAL_OBSERVATIONS_NOTE },
    };
  }
  return {
    domain,
    total: ids.size,
    partial: false,
    observed: observationsReadable ? counts.observed : null,
    unconfirmed: counts.unconfirmed,
    notConnected: observationsComplete ? counts.notConnected : null,
    evaluation: domainEvaluation(domain, latest, at, observationsReadable, contract),
  };
}

function iso(time) {
  return new Date(time).toISOString();
}

/** A record that itself says 未確認 is 未確認; an evaluator never re-computes over the recorded status. */
function recordedUnconfirmed(value) {
  return isRecord(value) && (value.status === 'unconfirmed' || value.state === 'unconfirmed');
}

/** The cognitive-load evaluator's latest state: a recorded state, or the evaluator run on recorded inputs. */
function cognitiveLoadEvaluation(observation, now, contract) {
  if (!observation) return { label: '未確認', state: 'unconfirmed', note: '観測なし' };
  if (!isFresh(observation, now, contract)) return { label: '未確認', state: 'unconfirmed', note: '鮮度24時間超' };
  const { value } = observation;
  if (recordedUnconfirmed(value)) return { label: '未確認', state: 'unconfirmed', note: `理由: ${value.reason ?? '記録が未確認'}` };
  if (typeof value === 'string' && contract.COGNITIVE_LOAD_STATES.includes(value)) {
    return { label: COGNITIVE_LOAD_STATE_LABELS[value], state: value, note: observation.subjectId };
  }
  if (isRecord(value) && typeof value.granularity === 'string') {
    const evaluation = contract.evaluateCognitiveLoadState({ readStatus: 'ok', observedAt: observation.occurredAt, ...value, subjectId: value.subjectId ?? observation.subjectId, asOf: iso(now) });
    return {
      label: COGNITIVE_LOAD_STATE_LABELS[evaluation.state],
      state: evaluation.state,
      note: evaluation.state === 'unconfirmed' ? `理由: ${evaluation.reason}` : observation.subjectId,
    };
  }
  return { label: '未確認', state: 'unconfirmed', note: '値の形式が不正' };
}

/** One decimal place; a positive value below that precision says so instead of reading as a measured 0. */
function percent(value) {
  const text = (value * 100).toFixed(1);
  return value > 0 && Number(text) === 0 ? '0.1%未満' : `${text}%`;
}

/** The waste-ratio evaluator's latest state.  `partial` (numerator not fully connected) is said out loud. */
function aiWasteEvaluation(observation, now, contract) {
  if (!observation) return { label: '未確認', state: 'unconfirmed', note: '観測なし' };
  if (!isFresh(observation, now, contract)) return { label: '未確認', state: 'unconfirmed', note: '鮮度24時間超' };
  const { value } = observation;
  let evaluation = null;
  if (recordedUnconfirmed(value)) {
    evaluation = { status: 'unconfirmed', value: null, reason: value.reason ?? null };
  } else if (isRecord(value) && 'tauTotal' in value) {
    evaluation = contract.evaluateAiWasteRatio({ ...value, subjectId: value.subjectId ?? observation.subjectId });
  } else if (isRecord(value) && ['complete', 'partial', 'unconfirmed'].includes(value.status)) {
    const ratio = typeof value.value === 'number' && Number.isFinite(value.value) && value.value >= 0 && value.value <= 1 ? value.value : null;
    evaluation = value.status !== 'unconfirmed' && ratio === null
      ? { status: 'unconfirmed', value: null, reason: 'invalid_value' }
      : { status: value.status, value: value.status === 'unconfirmed' ? null : ratio, reason: value.reason ?? null };
  } else if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1) {
    return { label: `空振り率 ${percent(value)}（下界）`, state: 'recorded', note: '分子の接続範囲は記録なし' };
  } else {
    return { label: '未確認', state: 'unconfirmed', note: '値の形式が不正' };
  }
  if (evaluation.status === 'unconfirmed') return { label: '未確認', state: 'unconfirmed', note: `理由: ${evaluation.reason ?? '不明'}` };
  if (evaluation.status === 'partial') return { label: `空振り率 ${percent(evaluation.value)}（下界・一部未接続）`, state: 'partial', note: '一部未接続：重複検証・空回りの分子が未接続' };
  return { label: `空振り率 ${percent(evaluation.value)}（下界）`, state: 'complete', note: observation.subjectId };
}

function domainEvaluation(domain, latest, now, readable, contract) {
  if (domain === 'resource_allocation') return { label: '評価器なし', state: 'none', note: null };
  if (!readable) return { label: '未確認', state: 'unconfirmed', note: '観測を読めない' };
  return domain === 'human_cognitive'
    ? cognitiveLoadEvaluation(latest.get(COGNITIVE_LOAD_VARIABLE), now, contract)
    : aiWasteEvaluation(latest.get(AI_WASTE_VARIABLE), now, contract);
}

const EVALUATION_TONES = Object.freeze({ ...LOAD_STATE_TONES, complete: 'accent', recorded: 'accent', partial: 'warning', none: null });

function badge(doc, label, tone) {
  return makeElement(doc, 'span', { className: `bb-graph-badge${tone ? ` is-${tone}` : ''}`, text: label });
}

function countText(value) {
  return value === null || value === undefined ? '未確認' : `${value}件`;
}

/** The resource block: the domain choice and one ledger saying where each domain stands now. */
function resourceBlock(doc, state, callbacks, { resourceDomain = 'all', now, contract } = {}) {
  const section = block(doc, '資源ドメイン', '資源：人の認知とAIのトークン', '変数を資源ドメインで絞り込み、ドメインごとの現在地を示します。欠測・未接続・24時間より古い観測は 0 ではなく未確認です。');
  section.setAttribute('data-resource-domain', resourceDomain);
  const choices = workspaceActions(doc, RESOURCE_DOMAIN_FILTERS.map((domain) => workspaceButton(doc, {
    text: domain === 'all' ? RESOURCE_DOMAIN_LABELS.all : `${RESOURCE_DOMAIN_LABELS[domain]}（${domain}）`,
    variant: domain === resourceDomain ? 'primary' : 'quiet',
    attrs: { 'aria-pressed': String(domain === resourceDomain), 'data-resource-domain': domain },
    onClick: () => void callbacks.onResourceDomain?.(domain),
  })));
  choices.setAttribute('role', 'group');
  choices.setAttribute('aria-label', '資源ドメインで絞り込む');
  section.append(choices);
  const rows = RESOURCE_DOMAINS.map((domain) => {
    const summary = summarizeResourceDomain(state, domain, now, contract);
    const evaluation = summary.evaluation;
    const evaluationCell = makeElement(doc, 'span', { className: 'bb-wm-cell' });
    evaluationCell.append(badge(doc, evaluation.label, EVALUATION_TONES[evaluation.state]));
    if (evaluation.note) evaluationCell.append(makeElement(doc, 'small', { text: evaluation.note }));
    return {
      key: `resource:${domain}`,
      cells: [
        stack(doc, RESOURCE_DOMAIN_LABELS[domain], [domain]),
        { text: countText(summary.observed) },
        { text: countText(summary.unconfirmed) },
        { text: countText(summary.notConnected) },
        evaluationCell,
      ],
    };
  });
  if (state.observations?.state === 'partial') {
    section.append(workspaceNotice(doc, { label: '一部未接続', tone: 'warning', text: `${PARTIAL_OBSERVATIONS_NOTE}。下の件数と評価器の状態は未確認です。` }));
  }
  section.append(workspaceLedger(doc, {
    ariaLabel: '資源の現在地',
    columns: ['資源ドメイン', '最新観測あり', '未確認', '未接続', '評価器の最新状態'],
    rows,
  }));
  return section;
}

/**
 * The sections with only the chosen domain's records; `hidden` counts what was left out so the
 * view can say so (a filtered-out record is never presented as absent).  `all` changes nothing.
 */
function filterResourceState(state, domain, contract) {
  const hidden = { variables: 0, models: 0, observations: 0, adoptions: 0, adoptionsUnclassified: 0 };
  if (domain === 'all') return { state, hidden };
  // An adoption names one model revision.  The model list holds only the latest revision of each id,
  // so an adoption is classified by the exact revision it names; when that revision is not loaded its
  // domain is unconfirmed and it is hidden under every domain (counted apart, never shown elsewhere).
  const modelByRef = new Map((Array.isArray(state.models?.items) ? state.models.items : [])
    .map((record) => [`${record.definition.id}@${record.definition.revision}`, record.definition]));
  const tests = {
    variables: (record) => resourceDomainOfVariable(record.definition.id, contract) === domain,
    models: (record) => modelDomains(record.definition, contract).has(domain),
    observations: (observation) => resourceDomainOfVariable(observation.variableRef.id, contract) === domain,
    adoptions: (adoption) => {
      const definition = modelByRef.get(`${adoption.modelRef.id}@${adoption.modelRef.revision}`);
      if (!definition) {
        hidden.adoptionsUnclassified += 1;
        return false;
      }
      return modelDomains(definition, contract).has(domain);
    },
  };
  const filtered = { ...state };
  for (const section of WORLD_MODEL_SECTIONS) {
    const items = state[section]?.items;
    if (!Array.isArray(items)) continue;
    const kept = items.filter(tests[section]);
    hidden[section] = items.length - kept.length;
    filtered[section] = { ...state[section], items: kept };
  }
  return { state: filtered, hidden };
}

function filterNotice(doc, label, domain, hidden, shown, unclassified = 0) {
  if (domain === 'all' || hidden === 0) return null;
  const base = shown === 0
    ? `${RESOURCE_DOMAIN_LABELS[domain]}で絞り込み中です。読めた範囲に該当する${label}はありません（ほかの${hidden}件を隠しています）。`
    : `${RESOURCE_DOMAIN_LABELS[domain]}で絞り込み中です。ほかの${hidden}件を隠しています。`;
  const message = unclassified > 0
    ? `${base}うち${unclassified}件は参照するモデルの版を読めないため、資源ドメインは未確認です（全てで表示します）。`
    : base;
  return workspaceNotice(doc, { label: '絞り込み', text: message });
}

/**
 * Render the whole view into a host-owned root: a section title, optional first-registration form,
 * and ledgers.
 * `options.unavailableNotice` is the host's `{ title, guidance }` shown once
 * when every section is unavailable.
 */
export function renderWorldModelView(root, state, callbacks = {}, options = {}) {
  const doc = getDocument(options.document);
  root.replaceChildren();
  const surface = makeElement(doc, 'section', { className: 'bb-wm', attrs: { 'data-contract-version': WORLD_MODEL_VIEW_CONTRACT_VERSION, 'aria-label': '現状と見通し' } });
  surface.append(workspaceSectionTitle(doc, {
    title: '現状と見通し',
    lead: '見方（変数とモデル。仮説を含みます）と、記録された観測を分けて表示します。最初の変数と観測値はここから登録できます。',
  }));
  const unavailable = unavailableSummary(doc, state, options.unavailableNotice);
  if (unavailable) {
    surface.append(unavailable);
    root.append(surface);
    return surface;
  }

  if (options.registration?.state === 'error' && text(options.registration.message)) {
    surface.append(workspaceNotice(doc, {
      label: '登録結果',
      tone: 'danger',
      text: options.registration.message,
    }));
  }
  const variables = namesOf(state.variables);
  const models = namesOf(state.models);

  // Resource domains (ADR-029): drawn only when a loaded record is in one, so a World Model without
  // resource records looks exactly as before.  Records outside the three domains are 資源外 and stay
  // in the ledgers under 全て.
  // The block needs the shared contract (`options.resourceContract`); a host that could not read it is told so.
  const contract = isRecord(options.resourceContract) && typeof options.resourceContract.getStandardResourceVariableSpec === 'function'
    ? options.resourceContract
    : null;
  const showResources = hasResourceRecords(state, contract);
  const resourceDomain = showResources && contract ? normalizeResourceDomain(options.resourceDomain) : 'all';
  const shown = filterResourceState(state, resourceDomain, contract);
  if (showResources && contract) {
    surface.append(resourceBlock(doc, state, callbacks, { resourceDomain, now: options.now, contract }));
  } else if (showResources && options.resourceContractState === 'failed') {
    surface.append(workspaceNotice(doc, { label: '資源', tone: 'warning', text: '資源ドメインの判定に必要な契約を読めません。資源の現在地は未確認です（0 とは確認できません）。' }));
  }

  const view = block(doc, '変数とモデル', '見方：変数とモデル', '何を測り、どう関係すると考えているか。認識の状態は、確かめた度合いです。観測ではありません。');
  const registrationGuidance = emptyRegistrationEntry(doc, state, callbacks, options.registration);
  if (registrationGuidance) view.append(registrationGuidance);
  const statuses = {
    variables: sectionStatus(doc, '変数', 'variables', state.variables, callbacks, '変数はまだ登録がありません。'),
    models: sectionStatus(doc, 'モデル', 'models', state.models, callbacks, 'モデルはまだ登録がありません。'),
  };
  for (const status of Object.values(statuses)) if (status.notice) view.append(status.notice);
  const rows = viewRows(doc, shown.state, statuses, variables.names, callbacks);
  const viewFilter = filterNotice(doc, '変数とモデル', resourceDomain, shown.hidden.variables + shown.hidden.models, rows.length);
  if (viewFilter) view.append(viewFilter);
  if (rows.length > 0) {
    view.append(workspaceLedger(doc, { className: 'bb-wm-view-ledger', ariaLabel: '変数とモデル', columns: ['名前', '種類', '認識の状態', '版'], rows }));
  }
  surface.append(view);

  const observed = block(doc, '観測', '観測：記録された値', '実際に記録された値です。推定や予測は含みません。訂正は新しい観測として残り、元の観測との関係を示します。');
  const observedStatus = sectionStatus(doc, '観測', 'observations', state.observations, callbacks, '観測はまだ記録がありません。');
  if (observedStatus.notice) observed.append(observedStatus.notice);
  if (observedStatus.rows) {
    const observedRows = observationRows(doc, shown.state, variables.names, variables.units);
    const observedFilter = filterNotice(doc, '観測', resourceDomain, shown.hidden.observations, observedRows.length);
    if (observedFilter) observed.append(observedFilter);
    if (resourceDomain === 'all' || observedRows.length > 0) {
      observed.append(workspaceLedger(doc, {
        className: 'bb-wm-observation-ledger',
        ariaLabel: '観測',
        columns: ['対象', '値', '期間', '記録', '出典'],
        rows: observedRows,
      }));
    }
  }
  surface.append(observed);

  const adopted = block(doc, 'モデルの採用', 'モデルの採用', 'どのモデルを、どの根拠で判断などに使うことにしたか。');
  const adoptedStatus = sectionStatus(doc, '採用', 'adoptions', state.adoptions, callbacks, 'モデルの採用はまだありません。');
  if (adoptedStatus.notice) adopted.append(adoptedStatus.notice);
  if (adoptedStatus.rows) {
    const adoptedRows = adoptionRows(doc, shown.state, models.names);
    const adoptedFilter = filterNotice(doc, 'モデルの採用', resourceDomain, shown.hidden.adoptions, adoptedRows.length, shown.hidden.adoptionsUnclassified);
    if (adoptedFilter) adopted.append(adoptedFilter);
    if (resourceDomain === 'all' || adoptedRows.length > 0) {
      adopted.append(workspaceLedger(doc, {
        className: 'bb-wm-adoption-ledger',
        ariaLabel: 'モデルの採用',
        columns: ['モデル', '状態', '根拠', '用途', '承認', '日時'],
        rows: adoptedRows,
      }));
    }
  }
  surface.append(adopted);

  root.append(surface);
  return surface;
}

async function readError(response) {
  try {
    const body = await response.json();
    return { code: text(body?.error?.code), message: text(body?.error?.message) };
  } catch {
    return { code: null, message: null };
  }
}

/**
 * Mounts the World Model view.
 *
 * @param {object} options
 * @param {Element} options.root Where the view is drawn.
 * @param {Element} [options.rail] Accepted for the host's screen contract; the view never writes to it.
 * @param {Document} [options.document] The document to build elements with (default: the global one).
 * @param {Function} [options.fetcher] `fetch`-compatible function for the sections.
 * @param {string} [options.token] Local Web write token sent with registration requests.
 * @param {string} [options.basePath='/api/world-model'] Where `{variables,models,observations,adoptions}` are served.
 * @param {boolean} [options.autoLoad=true] Reads every section on mount.
 * @param {{ title: string, guidance?: string, reasonLabels?: Record<string, string> }} [options.unavailableNotice]
 *   When every section is unavailable (for example the host has no World Model source), one notice
 *   with this title (the notice's short label) and guidance, plus the reasons, replaces the blocks.
 *   `reasonLabels` says a reason code in the host's words.  Without it each block reports its own
 *   state, as by default.
 * @param {'all'|'human_cognitive'|'ai_token'|'resource_allocation'} [options.resourceDomain='all'] The resource domain
 *   the ledgers start filtered to (ADR-029).  The choice is shown only when a loaded record is in a resource domain;
 *   without resource records the view is drawn exactly as before.
 * @param {() => (Date|string|number)} [options.now] The clock the resource summary judges freshness (24h) against.
 * @param {() => Promise<object>} [options.loadResourceContract] Reads brainbase.world-model-resources.v1 (default:
 *   `./world-model-resources.js`).  When it fails, resource records are kept in the ledgers and the summary says 未確認.
 * @returns The controller: `state`, `resourceDomain`, `render()`, `load()`, `loadSection(section)`,
 *   `setResourceDomain(domain)`.
 */
export function createWorldModelView({
  root,
  /** Accepted for the host's screen contract; the view keeps the rail to the screen's editor. */
  rail: _rail,
  document: explicitDocument,
  fetcher,
  token,
  basePath = '/api/world-model',
  autoLoad = true,
  unavailableNotice,
  canRetire,
  onRetire,
  resourceDomain: initialResourceDomain = 'all',
  now = () => new Date(),
  loadResourceContract = loadWorldModelResourceContract,
} = {}) {
  if (!root) throw new TypeError('root is required');
  const doc = getDocument(explicitDocument);
  const request = typeof fetcher === 'function'
    ? fetcher
    : typeof globalThis.fetch === 'function' ? (path, init) => globalThis.fetch(path, init) : null;
  const base = String(basePath).replace(/\/+$/u, '');
  const state = Object.fromEntries(WORLD_MODEL_SECTIONS.map((section) => [section, { state: 'loading', items: null }]));

  const registration = { state: 'idle', message: null };
  let resourceDomain = normalizeResourceDomain(initialResourceDomain);
  const resources = { state: 'loading', contract: null };
  const callbacks = {
    canRetire,
    onRetire,
    load: () => controller.loadSection('models'),
    onRetry: (section) => controller.loadSection(section),
    onRegister: (payload) => controller.register(payload),
    onResourceDomain: (domain) => controller.setResourceDomain(domain),
  };

  const controller = {
    get state() { return state; },
    get resourceDomain() { return resourceDomain; },
    render() {
      renderWorldModelView(root, state, callbacks, {
        document: doc, unavailableNotice, registration, resourceDomain, now,
        resourceContract: resources.contract, resourceContractState: resources.state,
      });
      return controller;
    },
    setResourceDomain(domain) {
      resourceDomain = normalizeResourceDomain(domain);
      return controller.render();
    },
    async loadSection(section) {
      const previous = state[section];
      const reloading = previous?.reloading === true || Array.isArray(previous?.items);
      state[section] = { state: 'loading', items: null, ...(reloading ? { reloading } : {}) };
      controller.render();
      if (!request) {
        state[section] = { state: 'error', items: null, reason: '取得先が設定されていません' };
        controller.render();
        return state[section];
      }
      try {
        const response = await request(`${base}/${section}`);
        if (!response.ok) {
          const error = await readError(response);
          state[section] = error.code === 'approval_reference_unresolved'
            ? { state: 'approval_unverifiable', items: null }
            : { state: 'error', items: null, reason: error.message ?? error.code ?? `HTTP ${response.status}` };
        } else {
          state[section] = normalizeWorldModelSection(section, await response.json());
        }
      } catch (error) {
        state[section] = { state: 'error', items: null, reason: error instanceof Error ? error.message : 'request_failed' };
      }
      controller.render();
      return state[section];
    },
    async load() {
      await Promise.all(WORLD_MODEL_SECTIONS.map((section) => controller.loadSection(section)));
      return state;
    },
    async register(payload) {
      if (!request) {
        registration.state = 'error';
        registration.message = '登録先が設定されていません。';
        controller.render();
        return;
      }
      registration.state = 'saving';
      registration.message = '登録しています…';
      controller.render();
      const write = async (path, body) => {
        const response = await request(`${base}${path}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { 'X-Brainbase-Review-Token': token } : {}),
          },
          body: JSON.stringify(body),
        });
        if (!response.ok) {
          const error = await readError(response);
          throw new Error(error.message ?? error.code ?? `HTTP ${response.status}`);
        }
        return response.json();
      };
      let variableReference = null;
      try {
        const created = await write('/variables', {
          meaning: payload.meaning,
          subject: payload.subject,
          valueKind: payload.valueKind,
          ...(payload.unit ? { unit: payload.unit } : {}),
          aggregation: payload.aggregation,
          granularity: payload.granularity,
          measurementMethod: payload.measurementMethod,
        });
        const reference = created?.reference;
        if (!reference || typeof reference.id !== 'string' || typeof reference.revision !== 'string') {
          throw new Error('変数の登録結果を読み取れませんでした');
        }
        variableReference = reference;
        await write('/observations', { variableRef: reference, value: payload.value });
        registration.state = 'idle';
        registration.message = null;
        await controller.load();
      } catch (error) {
        registration.state = 'error';
        const detail = error instanceof Error ? error.message : '登録できませんでした';
        registration.message = variableReference
          ? `変数は登録されましたが、最初の観測値を保存できませんでした。${detail}`
          : detail;
        await controller.load();
        controller.render();
      }
      return registration;
    },
  };
  controller.render();
  // The resource contract arrives on its own; the view is redrawn only when it changes what is shown.
  void loadResourceContract().then((contract) => {
    resources.state = 'ready';
    resources.contract = contract;
  }, () => {
    resources.state = 'failed';
  }).then(() => {
    if (hasResourceRecords(state, resources.contract)) controller.render();
  });
  if (autoLoad) void controller.load();
  return controller;
}

export default createWorldModelView;
