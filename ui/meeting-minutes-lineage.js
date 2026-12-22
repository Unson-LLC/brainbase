/*
 * Meeting-minutes lineage is rendered as a projection of the core ledger.
 * The host supplies the actions; this module never creates judgment, Task, or
 * execution records by itself.  That keeps the screen usable with any
 * minutes provider while preserving the existing adoption and Task owners.
 *
 * Reads go through `ui/surface-cache.js` (one cache per minutes version, kept by
 * `createMeetingMinutesLineageSurface`); a revisit of a version shows its last
 * complete read at once and reads it again behind it.  The host's actions run
 * through `ui/optimistic-action.js` as confirmed_only: confirmation and adoption
 * are approvals with no restore, so nothing is shown as done before the host
 * answers and the projection is read back.
 */

import { workspaceSkeleton } from './workspace-kit.js?capability=workspace-skeleton-v1';
import { createSurfaceCache, surfaceScopeKey } from './surface-cache.js';
import { createOptimisticAction } from './optimistic-action.js';

export const MEETING_MINUTES_LINEAGE_UI_CONTRACT_VERSION = 'brainbase.meeting-minutes-lineage-ui.v1';

/** The scope a local single-owner host reads under when it names none. */
export const MEETING_MINUTES_LINEAGE_LOCAL_SCOPE = Object.freeze({ orgId: null, personId: 'owner', sessionEpoch: 'local' });
/** How many minutes versions keep their last lineage read for a revisit. */
const VERSION_CACHE_LIMIT = 20;
const READING_STATES = Object.freeze(['loading_initial', 'revalidating', 'partial_streaming']);
const STALE_TEXT = '最新の判断履歴を読み込めませんでした。表示しているのは前回読み込んだ内容で、最新ではありません。';
const UNKNOWN_TEXT = '保存できたか確定していません。最新の内容を読み直しています。';
const BUSY_TEXT = '別の操作を保存しています。終わってからもう一度お試しください。';
const INVALIDATED_TEXT = Object.freeze({
  'session-invalidated': 'ログインの状態が変わったため、表示していた判断履歴を消しました。もう一度開いてください。',
  'scope-invalidated': '別の画面で表示の範囲が変わったため、表示していた判断履歴を消しました。もう一度開いてください。',
});

const STATUS_LABELS = Object.freeze({
  unconfirmed: '未確認',
  confirmed: '確認済み',
  not_adopted: '未採用',
  adopted: '採用済み',
  unrecorded: '未記録',
  actual: '実行記録あり',
  accepted: '結果確認済み',
  clear: '修正なし',
  review_required: '修正後の再確認が必要',
});

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function textLines(value) {
  if (Array.isArray(value)) return value.map((line) => text(line)).filter(Boolean).join('\n');
  return text(value);
}

function status(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function exactEvidence(value) {
  if (!isRecord(value)) return null;
  const meetingId = text(value.meetingId);
  const minutesId = text(value.minutesId);
  const versionId = text(value.versionId);
  const provenance = isRecord(value.provenance) ? value.provenance : null;
  if (!meetingId || !minutesId || !versionId || !provenance || !text(provenance.providerKind) || !text(provenance.providerId)) return null;
  return {
    meetingId,
    minutesId,
    versionId,
    contentDigest: value.contentDigest === null ? null : text(value.contentDigest) || null,
    locator: value.locator ?? null,
    provenance: {
      providerKind: text(provenance.providerKind),
      providerId: text(provenance.providerId),
      ...(text(provenance.revision) ? { revision: text(provenance.revision) } : {}),
      ...(text(provenance.digest) ? { digest: text(provenance.digest) } : {}),
    },
  };
}

function candidateView(value) {
  if (!isRecord(value) || !isRecord(value.candidate)) return null;
  const candidate = value.candidate;
  const id = text(candidate.id);
  const kind = candidate.kind === 'judgment' || candidate.kind === 'task' ? candidate.kind : '';
  if (!id || !kind) return null;
  return {
    ...value,
    candidate: {
      ...candidate,
      id,
      kind,
      proposal: candidate.proposal ?? null,
      evidence: exactEvidence(candidate.evidence),
    },
    confirmationStatus: status(value.confirmationStatus, ['unconfirmed', 'confirmed'], 'unconfirmed'),
    adoptionStatus: status(value.adoptionStatus, ['not_adopted', 'adopted'], 'not_adopted'),
    executionStatus: status(value.executionStatus, ['unrecorded', 'actual'], 'unrecorded'),
    resultStatus: status(value.resultStatus, ['unrecorded', 'accepted'], 'unrecorded'),
    reviewStatus: status(value.reviewStatus, ['clear', 'review_required'], 'clear'),
  };
}

/**
 * Validate the core read model while preserving a non-success state.
 * `[]` is a valid list only after the evidence and response shape are known.
 */
export function normalizeMeetingMinutesLineageView(payload) {
  if (!isRecord(payload)) return { status: 'invalid', reason: 'response_not_object' };
  if (payload.status === 'unavailable') {
    return { status: 'unavailable', reason: text(payload.reason) || 'lineage_unavailable' };
  }
  const evidence = exactEvidence(payload.evidence);
  if (!evidence || !Array.isArray(payload.candidates) || !Array.isArray(payload.corrections)) {
    return { status: 'invalid', reason: 'lineage_shape_invalid' };
  }
  const candidates = payload.candidates.map(candidateView).filter(Boolean);
  const invalidCount = payload.candidates.length - candidates.length;
  const corrections = payload.corrections.filter(isRecord).map((correction) => ({
    id: text(correction.id) || null,
    reason: text(correction.reason) || '議事録版が修正されました',
    affectedCandidateIds: Array.isArray(correction.affectedCandidateIds)
      ? correction.affectedCandidateIds.filter((id) => text(id)).map((id) => text(id))
      : [],
  }));
  return { status: 'available', evidence, candidates, corrections, invalidCount };
}

function makeElement(doc, tag, className, content) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined) element.textContent = content;
  return element;
}

function append(parent, ...children) {
  for (const child of children) if (child) parent.appendChild(child);
  return parent;
}

function evidenceLabel(evidence) {
  return `${evidence.provenance.providerKind}:${evidence.provenance.providerId} / ${evidence.versionId}`;
}

function proposalLabel(proposal) {
  if (typeof proposal === 'string') return proposal;
  if (isRecord(proposal)) {
    const task = isRecord(proposal.task) ? proposal.task : (isRecord(proposal.taskData) ? proposal.taskData : null);
    if (task) {
      const title = text(task.title);
      const description = text(task.description);
      if (title || description) return [title, description].filter(Boolean).join(' — ');
    }
    const learning = isRecord(proposal.learningCandidate) ? proposal.learningCandidate : (isRecord(proposal.candidate) ? proposal.candidate : null);
    if (learning) {
      const proposedChange = proposalValueLabel(learning.proposedChange);
      const grounds = proposalLinesLabel(learning.grounds);
      if (proposedChange || grounds) return [proposedChange, grounds ? `根拠: ${grounds}` : ''].filter(Boolean).join(' / ');
    }
    for (const key of ['title', 'judgment', 'summary', 'description', 'text']) {
      if (text(proposal[key])) return text(proposal[key]);
    }
  }
  return '候補の内容を開く';
}

function proposalValueLabel(value) {
  if (typeof value === 'string') return text(value);
  if (!isRecord(value)) return '';
  for (const key of ['title', 'label', 'judgment', 'summary', 'description', 'text']) {
    if (text(value[key])) return text(value[key]);
  }
  return '';
}

function proposalLinesLabel(value) {
  if (Array.isArray(value)) return value.map((line) => proposalValueLabel(line)).filter(Boolean).join(' / ');
  return proposalValueLabel(value);
}

function statusBadge(doc, value) {
  const label = STATUS_LABELS[value] || value;
  const badge = makeElement(doc, 'span', `bb-mml-status bb-mml-status-${value}`, label);
  badge.setAttribute('data-status', value);
  return badge;
}

function actionButton(doc, label, action, candidate) {
  if (typeof action !== 'function') return null;
  const button = makeElement(doc, 'button', 'bb-mml-action', label);
  button.type = 'button';
  button.addEventListener('click', () => action(candidate));
  return button;
}

function candidateActions(doc, item, actions) {
  const actionsNode = makeElement(doc, 'div', 'bb-mml-candidate-actions');
  const candidate = item.candidate;
  if (item.reviewStatus === 'review_required') {
    append(actionsNode, actionButton(doc, '修正を確認', actions.reviewCandidate, candidate));
  } else if (item.confirmationStatus === 'unconfirmed') {
    append(actionsNode, actionButton(doc, '確認する', actions.confirmCandidate, candidate));
  } else if (item.adoptionStatus === 'not_adopted') {
    append(actionsNode, actionButton(doc, candidate.kind === 'judgment' ? '判断として採用' : 'Taskとして採用', candidate.kind === 'judgment' ? actions.adoptJudgment : actions.adoptTask, candidate));
  }
  if (!actionsNode.children?.length) actionsNode.appendChild(makeElement(doc, 'span', 'bb-mml-action-hint', '操作は接続済みの正本から行います'));
  return actionsNode;
}

function actionErrorMessage(error) {
  if (error instanceof Error && error.message) return error.message;
  if (isRecord(error) && text(error.message)) return text(error.message);
  return '操作に失敗しました。再試行してください。';
}

function field(doc, label, { type = 'text', value = '', required = false, placeholder = '' } = {}) {
  const wrapper = makeElement(doc, 'label', 'bb-mml-field');
  wrapper.appendChild(makeElement(doc, 'span', 'bb-mml-field-label', label));
  const input = makeElement(doc, type === 'textarea' ? 'textarea' : 'input', 'bb-mml-input');
  if (type !== 'textarea') input.type = type;
  input.value = value ?? '';
  if (required) input.setAttribute('required', '');
  if (placeholder) input.setAttribute('placeholder', placeholder);
  wrapper.appendChild(input);
  return { wrapper, input };
}

function selectField(doc, label, options, value) {
  const wrapper = makeElement(doc, 'label', 'bb-mml-field');
  wrapper.appendChild(makeElement(doc, 'span', 'bb-mml-field-label', label));
  const input = makeElement(doc, 'select', 'bb-mml-input');
  for (const option of options) {
    const item = makeElement(doc, 'option', '', option.label);
    item.value = option.value;
    if (option.value === value) item.selected = true;
    input.appendChild(item);
  }
  input.value = value ?? options[0]?.value ?? '';
  wrapper.appendChild(input);
  return { wrapper, input };
}

function valueOf(input) {
  return typeof input?.value === 'string' ? input.value.trim() : '';
}

function linesOf(input, fallback = '') {
  const value = valueOf(input);
  const lines = value.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  return lines.length ? lines : (fallback ? [fallback] : []);
}

function setFieldsDisabled(fields, disabled) {
  for (const fieldRef of fields) fieldRef.input.disabled = disabled;
}

function record(value) {
  return isRecord(value) ? value : {};
}

function candidateForm(doc, actions, candidateDefaults, onCreated) {
  if (typeof actions.createCandidate !== 'function') return null;
  const defaults = record(candidateDefaults);
  const taskDefaults = record(defaults.task);
  const judgmentDefaults = record(defaults.judgment);
  const sourceDefault = record(judgmentDefaults.sourceEvaluationRef ?? defaults.sourceEvaluationRef);
  const targetDefault = record(judgmentDefaults.target ?? defaults.target);
  const applicabilityDefault = record(judgmentDefaults.applicability ?? defaults.applicability);
  const form = makeElement(doc, 'form', 'bb-mml-candidate-form');
  form.appendChild(makeElement(doc, 'h3', 'bb-mml-form-title', 'この版から候補を作る'));
  form.appendChild(makeElement(doc, 'p', 'bb-mml-form-help', '候補を作成した後、内容を確認してから正本へ採用します。'));

  const kind = selectField(doc, '候補の種類', [
    { value: 'task', label: 'Task' },
    { value: 'judgment', label: '判断' },
  ], text(defaults.kind) === 'judgment' ? 'judgment' : 'task');
  form.appendChild(kind.wrapper);

  const task = makeElement(doc, 'div', 'bb-mml-form-group');
  task.appendChild(makeElement(doc, 'h4', 'bb-mml-form-subtitle', 'Taskの内容'));
  const taskTitle = field(doc, 'Task名', { value: text(taskDefaults.title), required: true, placeholder: '例：次回会議の資料を確認する' });
  const taskDescription = field(doc, '説明', { type: 'textarea', value: text(taskDefaults.description), placeholder: '必要な作業や完了条件' });
  const taskPriority = field(doc, '優先度', { value: text(taskDefaults.priority), placeholder: '任意' });
  const taskAssignee = field(doc, '担当者', { value: text(taskDefaults.assignee_person_id), placeholder: '任意' });
  const taskDue = field(doc, '期限', { type: 'datetime-local', value: text(taskDefaults.due_at) });
  for (const item of [taskTitle, taskDescription, taskPriority, taskAssignee, taskDue]) task.appendChild(item.wrapper);
  form.appendChild(task);

  const judgment = makeElement(doc, 'div', 'bb-mml-form-group');
  judgment.appendChild(makeElement(doc, 'h4', 'bb-mml-form-subtitle', '判断の内容'));
  const sourceId = field(doc, '評価の識別子', { value: text(sourceDefault.id), required: true, placeholder: '既存の評価ID' });
  const sourceDigest = field(doc, '評価のダイジェスト', { value: text(sourceDefault.digest), required: true, placeholder: 'sha256:...' });
  const targetKind = selectField(doc, '対象の種類', [
    { value: 'world_model', label: 'World Model' },
    { value: 'judgment_method', label: '判断方法' },
    { value: 'execution_method', label: '実行方法' },
    { value: 'objective', label: '目的' },
  ], text(targetDefault.kind) || 'world_model');
  const targetId = field(doc, '対象の識別子', { value: text(targetDefault.id), required: true, placeholder: '対象ID' });
  const targetRevision = field(doc, '対象の版', { value: text(targetDefault.revision), required: true, placeholder: '1' });
  const targetDigest = field(doc, '対象のダイジェスト', { value: text(targetDefault.digest), required: true, placeholder: 'sha256:...' });
  const proposedChange = field(doc, '判断の提案', { type: 'textarea', value: text(judgmentDefaults.proposedChange ?? defaults.proposedChange), required: true, placeholder: '何をどう判断・変更するか' });
  const grounds = field(doc, '根拠（1行1件）', { type: 'textarea', value: textLines(judgmentDefaults.grounds ?? defaults.grounds), required: true, placeholder: '議事録から確認できる根拠' });
  const counterexamples = field(doc, '反例・留保（1行1件）', { type: 'textarea', value: textLines(judgmentDefaults.counterexamples ?? defaults.counterexamples), required: true, placeholder: '分からない点も含めて記入' });
  const uncertainty = field(doc, '不確実性（1行1件）', { type: 'textarea', value: textLines(judgmentDefaults.uncertainty ?? defaults.uncertainty), required: true, placeholder: '判断を見直す条件' });
  const subjectIds = field(doc, '対象範囲（1行1件）', { type: 'textarea', value: textLines(applicabilityDefault.subjectIds ?? defaults.subjectIds ?? 'self'), required: true, placeholder: 'self' });
  const validFrom = field(doc, '適用開始', { type: 'datetime-local', value: text(applicabilityDefault.validFrom ?? defaults.validFrom) });
  const validUntil = field(doc, '適用終了', { type: 'datetime-local', value: text(applicabilityDefault.validUntil ?? defaults.validUntil) });
  for (const item of [sourceId, sourceDigest, targetKind, targetId, targetRevision, targetDigest, proposedChange, grounds, counterexamples, uncertainty, subjectIds, validFrom, validUntil]) judgment.appendChild(item.wrapper);
  form.appendChild(judgment);

  const status = makeElement(doc, 'p', 'bb-mml-form-status', '');
  const submit = makeElement(doc, 'button', 'bb-mml-action bb-mml-submit', '候補を作成');
  submit.type = 'submit';
  form.appendChild(submit);
  form.appendChild(status);

  const setMode = () => {
    const isJudgment = valueOf(kind.input) === 'judgment';
    task.hidden = isJudgment;
    judgment.hidden = !isJudgment;
    setFieldsDisabled([taskTitle, taskDescription, taskPriority, taskAssignee, taskDue], isJudgment);
    setFieldsDisabled([sourceId, sourceDigest, targetKind, targetId, targetRevision, targetDigest, proposedChange, grounds, counterexamples, uncertainty, subjectIds, validFrom, validUntil], !isJudgment);
    task.setAttribute('aria-hidden', isJudgment ? 'true' : 'false');
    judgment.setAttribute('aria-hidden', isJudgment ? 'false' : 'true');
  };
  kind.input.addEventListener('change', setMode);
  setMode();

  form.addEventListener('submit', async (event) => {
    event?.preventDefault?.();
    status.textContent = '';
    submit.disabled = true;
    const kindValue = valueOf(kind.input) === 'judgment' ? 'judgment' : 'task';
    const proposal = kindValue === 'task'
      ? {
        task: {
          title: valueOf(taskTitle.input),
          ...(valueOf(taskDescription.input) ? { description: valueOf(taskDescription.input) } : {}),
          ...(valueOf(taskPriority.input) ? { priority: valueOf(taskPriority.input) } : {}),
          ...(valueOf(taskAssignee.input) ? { assignee_person_id: valueOf(taskAssignee.input) } : {}),
          ...(valueOf(taskDue.input) ? { due_at: valueOf(taskDue.input) } : {}),
        },
      }
      : {
        learningCandidate: {
          sourceEvaluationRef: { id: valueOf(sourceId.input), digest: valueOf(sourceDigest.input) },
          target: {
            kind: valueOf(targetKind.input),
            id: valueOf(targetId.input),
            revision: valueOf(targetRevision.input),
            digest: valueOf(targetDigest.input),
          },
          proposedChange: valueOf(proposedChange.input),
          grounds: linesOf(grounds.input),
          counterexamples: linesOf(counterexamples.input),
          uncertainty: linesOf(uncertainty.input),
          applicability: {
            subjectIds: linesOf(subjectIds.input, 'self'),
            validFrom: valueOf(validFrom.input) || new Date().toISOString(),
            ...(valueOf(validUntil.input) ? { validUntil: valueOf(validUntil.input) } : {}),
          },
        },
        learningValidation: {
          findings: [],
          conclusion: 'indeterminate',
          modelDisposition: 'indeterminate',
          basis: '議事録版から作成した候補。確認後に採用します。',
          validatedAt: new Date().toISOString(),
        },
      };
    try {
      const created = await actions.createCandidate({ kind: kindValue, proposal, epistemicStatus: 'inferred' });
      status.textContent = `候補を作成しました（${created?.id ?? 'ID確認中'}）。内容を確認して採用できます。`;
      await onCreated?.(created);
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : '候補を作成できませんでした。';
      submit.disabled = false;
    }
  });
  return form;
}

function renderUnavailable(root, normalized, doc) {
  const notice = makeElement(doc, 'p', 'bb-mml-notice', normalized.status === 'unavailable'
    ? '議事録の判断履歴を読み取れません。権限または保存先を確認してください。'
    : '議事録の判断履歴の形式を確認できません。');
  notice.setAttribute('data-lineage-status', normalized.status);
  root.appendChild(notice);
  return root;
}

/** Render one lineage projection into a host-owned slot. */
export function renderMeetingMinutesLineage(root, payload, { actions = {}, candidateDefaults = null, onCandidateCreated, actionError = null, onDismissActionError = null, surfaceState = null, cleared = null, documentRef = globalThis.document } = {}) {
  if (!root || !documentRef || typeof documentRef.createElement !== 'function') throw new TypeError('root and documentRef are required');
  const normalized = normalizeMeetingMinutesLineageView(payload);
  while (root.firstChild) root.removeChild(root.firstChild);
  root.className = `${root.className || ''} bb-mml`.trim();
  if (cleared) {
    const notice = makeElement(documentRef, 'p', 'bb-mml-notice', cleared);
    notice.setAttribute('data-lineage-status', 'cleared');
    notice.setAttribute('role', 'status');
    root.appendChild(notice);
    return root;
  }
  // Before the first complete read the common skeleton stands in the slot.
  if (normalized.status !== 'available' && surfaceState === 'loading') {
    root.appendChild(workspaceSkeleton(documentRef, { variant: 'rows', count: 2, ariaLabel: '判断履歴を読み込み中' }));
    return root;
  }
  if (normalized.status !== 'available') return renderUnavailable(root, normalized, documentRef);

  const heading = makeElement(documentRef, 'header', 'bb-mml-heading');
  append(heading,
    makeElement(documentRef, 'h2', 'bb-mml-title', '議事録からの判断・Task'),
    makeElement(documentRef, 'p', 'bb-mml-evidence', `根拠: ${evidenceLabel(normalized.evidence)}`));
  root.appendChild(heading);

  // A failed re-read keeps the last complete read on screen, said to be not the latest (INV-2).
  if (surfaceState === 'stale_error') {
    const stale = makeElement(documentRef, 'p', 'bb-mml-notice', STALE_TEXT);
    stale.setAttribute('data-surface-state', 'stale_error');
    stale.setAttribute('role', 'status');
    root.appendChild(stale);
  }

  if (actionError) {
    const notice = makeElement(documentRef, 'p', 'bb-mml-notice', `操作に失敗しました。${actionErrorMessage(actionError)} 再試行できます。`);
    notice.setAttribute('data-lineage-action-status', 'error');
    if (typeof onDismissActionError === 'function') {
      const dismiss = makeElement(documentRef, 'button', 'bb-mml-action bb-mml-dismiss', '閉じる');
      dismiss.type = 'button';
      dismiss.addEventListener('click', () => onDismissActionError());
      notice.appendChild(dismiss);
    }
    root.appendChild(notice);
  }

  if (normalized.invalidCount > 0) {
    root.appendChild(makeElement(documentRef, 'p', 'bb-mml-notice', `${normalized.invalidCount}件の候補は形式を確認できないため表示していません。`));
  }
  const form = candidateForm(documentRef, actions, candidateDefaults, onCandidateCreated);
  if (form) root.appendChild(form);
  const list = makeElement(documentRef, 'div', 'bb-mml-candidates');
  if (!normalized.candidates.length) {
    list.appendChild(makeElement(documentRef, 'p', 'bb-mml-empty', 'この議事録版から作られた候補はありません。'));
  }
  for (const item of normalized.candidates) {
    const row = makeElement(documentRef, 'article', 'bb-mml-candidate');
    row.setAttribute('data-candidate-id', item.candidate.id);
    const title = makeElement(documentRef, 'h3', 'bb-mml-candidate-title', `${item.candidate.kind === 'judgment' ? '判断' : 'Task'}: ${proposalLabel(item.candidate.proposal)}`);
    const statuses = makeElement(documentRef, 'div', 'bb-mml-statuses');
    append(statuses,
      statusBadge(documentRef, item.confirmationStatus),
      statusBadge(documentRef, item.adoptionStatus),
      statusBadge(documentRef, item.executionStatus),
      statusBadge(documentRef, item.resultStatus),
      statusBadge(documentRef, item.reviewStatus));
    append(row, title, statuses, candidateActions(documentRef, item, actions));
    list.appendChild(row);
  }
  root.appendChild(list);
  if (normalized.corrections.length) {
    const corrections = makeElement(documentRef, 'details', 'bb-mml-corrections');
    corrections.appendChild(makeElement(documentRef, 'summary', '', `修正履歴 (${normalized.corrections.length})`));
    for (const correction of normalized.corrections) corrections.appendChild(makeElement(documentRef, 'p', '', correction.reason));
    root.appendChild(corrections);
  }
  return root;
}

/** One cache key per exact minutes version (the evidence a lineage read is made from). */
export function meetingMinutesLineageReferenceKey(reference) {
  const value = isRecord(reference) ? reference : {};
  return JSON.stringify([text(value.meetingId), text(value.minutesId), text(value.versionId), text(value.contentDigest)]);
}

/**
 * The lineage read caches of one scope, one per minutes version.  A host keeps this
 * across mounts (or passes the one it keeps for the scope) and disposes it when the
 * organization or the session changes.  One invalidation (here, or in another tab on
 * `brainbase:surface-cache:invalidate`) clears every version.
 */
export function createMeetingMinutesLineageSurface(scope = MEETING_MINUTES_LINEAGE_LOCAL_SCOPE, { window: host } = {}) {
  const scopeKey = surfaceScopeKey(scope);
  const caches = new Map();
  const listeners = new Set();
  let disposed = false;
  let dropping = false;

  /** Clears every version here only: the invalidation that called this has already crossed tabs. */
  function drop() {
    dropping = true;
    try {
      const all = [...caches.values()];
      caches.clear();
      for (const cache of all) cache.dispose();
    } finally {
      dropping = false;
    }
  }

  function version(key) {
    if (disposed) throw new Error('Surface is disposed');
    let cache = caches.get(key);
    if (cache) {
      caches.delete(key);
    } else {
      cache = createSurfaceCache(scope, { window: host });
      cache.onInvalidate((event) => {
        if (dropping || disposed) return;
        drop();
        for (const listener of [...listeners]) {
          try {
            listener(event);
          } catch (error) {
            if (typeof globalThis.reportError === 'function') globalThis.reportError(error);
            else console.error(error);
          }
        }
      });
    }
    caches.set(key, cache);
    while (caches.size > VERSION_CACHE_LIMIT) {
      const [oldest, dropped] = caches.entries().next().value;
      caches.delete(oldest);
      dropping = true;
      try {
        dropped.dispose();
      } finally {
        dropping = false;
      }
    }
    return cache;
  }

  return Object.freeze({
    scopeKey,
    version,
    get disposed() { return disposed; },
    onInvalidate(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Clears every version of the scope, in this tab and the others. */
    invalidate({ type = 'scope-invalidated' } = {}) {
      if (disposed) return;
      (caches.values().next().value ?? version('__invalidate__')).invalidate({ type });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      drop();
    },
  });
}

function statusOf(error) {
  return Number.isInteger(error?.status) ? error.status : null;
}

function withMessage(error, suffix) {
  const message = `${actionErrorMessage(error)}${suffix ? ` ${suffix}` : ''}`;
  return Object.assign(new Error(message), { code: error?.code, status: error?.status });
}

/**
 * Host adapter: the core owns loading and action implementations.
 *
 * `cache` is the read cache of this exact version (from `createMeetingMinutesLineageSurface`);
 * without it the view keeps a private one that does not outlive it.
 */
export function createMeetingMinutesLineageView({ root, load, actions = {}, candidateDefaults = null, documentRef = globalThis.document, cache: hostCache } = {}) {
  // A private cache is not shared, so it listens to no window (nothing to hear, nothing left open).
  const cache = hostCache ?? createSurfaceCache(MEETING_MINUTES_LINEAGE_LOCAL_SCOPE, { window: null });
  const ownsCache = !hostCache;
  const cached = cache.read();
  // A revisit of the version shows its last complete read at once (it is read again by refresh()).
  let state = cached.isComplete ? cached.data : { status: 'unavailable', reason: 'not_loaded' };
  let surfaceState = cached.isComplete
    ? (cached.state === 'stale_error' ? 'stale_error' : 'ready')
    : typeof load === 'function' ? 'loading' : null;
  let actionError = null;
  /**
   * The notice above is state, drawn again by every render.  An unknown result (the host may
   * or may not have saved it) stays through re-reads until the next action starts, an action is
   * confirmed, or the user closes it; other notices go with the next plain re-read.
   */
  let actionErrorSticky = false;
  let cleared = null;
  let attachedView = true;
  let destroyed = false;
  /** The write being saved: one at a time for this version (INV-8). */
  let writing = false;
  let wrappedActions;

  const renderCurrent = () => {
    if (destroyed || !attachedView) return;
    renderMeetingMinutesLineage(root, state, {
      actions: wrappedActions,
      candidateDefaults,
      onCandidateCreated: () => controller.refresh(),
      actionError,
      onDismissActionError: () => {
        actionError = null;
        actionErrorSticky = false;
        renderCurrent();
      },
      surfaceState,
      cleared,
      documentRef,
    });
  };

  // Sign-out, 401/403 or an organization switch (here or in another tab) clears the projection (INV-1).
  cache.onInvalidate((event) => {
    if (destroyed) return;
    cleared = INVALIDATED_TEXT[event?.type] ?? INVALIDATED_TEXT['scope-invalidated'];
    state = { status: 'unavailable', reason: event?.type === 'session-invalidated' ? 'session_invalidated' : 'scope_invalidated' };
    surfaceState = null;
    actionError = null;
    actionErrorSticky = false;
    renderCurrent();
  });

  /**
   * Runs one host action as confirmed_only (INV-5): no overlay, and what is shown afterwards
   * is read back from the host.  Returns `{ outcome, result, error }`.
   */
  async function settleAction(action, candidate) {
    if (cleared) return { outcome: 'canceled', error: new Error(cleared) };
    if (writing) return { outcome: 'busy', error: new Error(BUSY_TEXT) };
    writing = true;
    // Starting the next action settles the notice of the one before it.
    actionError = null;
    actionErrorSticky = false;
    // A read that left before this write may carry the state before it: drop it (INV-8).
    if (READING_STATES.includes(cache.read().state)) cache.supersede();
    let thrown = null;
    let result;
    let settled;
    try {
      settled = await createOptimisticAction({
        mode: 'confirmed_only',
        irreversible: true,
        async submit() {
          try {
            result = await action(candidate);
            return { status: 200 };
          } catch (error) {
            thrown = error;
            // Refused before anything was sent (the transport's own input check).
            if (error?.code === 'invalid_input' && statusOf(error) === null) return { status: 400 };
            if (statusOf(error) !== null) return { status: error.status };
            throw error;
          }
        },
      }).run();
    } finally {
      writing = false;
    }
    if (cleared || destroyed) return { outcome: 'canceled', error: thrown };
    const status = settled.response?.status;
    if (status === 401 || status === 403) {
      cache.invalidate({ type: 'session-invalidated' });
      return { outcome: 'canceled', error: thrown };
    }
    if (settled.state === 'confirmed') return { outcome: 'confirmed', result };
    if (settled.state === 'rolled_back') return { outcome: status === 409 ? 'conflict' : 'rejected', error: thrown };
    return { outcome: 'unknown', error: thrown };
  }

  const runAction = async (action, candidate) => {
    const settled = await settleAction(action, candidate);
    if (settled.outcome === 'confirmed') {
      actionError = null;
      await controller.refresh();
    } else if (settled.outcome === 'conflict') {
      // A conflict reads the projection again: what is shown is the host's current state (INV-7).
      actionError = settled.error;
      await controller.refresh({ keepActionError: true });
    } else if (settled.outcome === 'unknown') {
      // The host may or may not have saved it: read the projection again for its truth (INV-8).
      actionError = withMessage(settled.error, UNKNOWN_TEXT);
      actionErrorSticky = true;
      renderCurrent();
      await controller.refresh({ keepActionError: true });
    } else if (settled.outcome !== 'canceled') {
      // Refused: nothing was shown as done, so the confirmed projection stays as it is (INV-7).
      actionError = settled.error;
      renderCurrent();
    }
  };
  wrappedActions = { ...actions };
  for (const name of ['confirmCandidate', 'adoptJudgment', 'adoptTask', 'reviewCandidate']) {
    if (typeof actions[name] === 'function') {
      wrappedActions[name] = (candidate) => runAction(actions[name], candidate);
    }
  }
  if (typeof actions.createCandidate === 'function') {
    // The form shows the outcome and reads the projection again itself once a candidate is created.
    wrappedActions.createCandidate = async (input) => {
      const settled = await settleAction(actions.createCandidate, input);
      if (settled.outcome === 'confirmed') return settled.result;
      if (settled.outcome === 'unknown' || settled.outcome === 'conflict') {
        // A 409, 5xx or timeout may have saved the candidate.  The notice is held as state so the
        // re-read and its render draw it again, not written into a form that render replaces (INV-8).
        const error = withMessage(settled.error, UNKNOWN_TEXT);
        actionError = error;
        actionErrorSticky = true;
        renderCurrent();
        await controller.refresh({ keepActionError: true });
        throw error;
      }
      throw settled.error ?? new Error('候補を作成できませんでした。');
    };
  }

  const controller = {
    get state() { return state; },
    /** How the shown projection stands against the host: ready, loading, revalidating, stale_error, error or cleared. */
    get surfaceState() { return cleared ? 'cleared' : surfaceState; },
    get cache() { return cache; },
    render(payload = state) {
      actionError = null;
      actionErrorSticky = false;
      state = normalizeMeetingMinutesLineageView(payload);
      renderCurrent();
      return state;
    },
    async refresh({ keepActionError = false } = {}) {
      if (destroyed || cleared) return state;
      if (typeof load !== 'function') {
        state = { status: 'unavailable', reason: 'loader_not_connected' };
        renderCurrent();
        return state;
      }
      const requestGen = cache.begin();
      const hadComplete = cache.read().isComplete;
      surfaceState = hadComplete ? (surfaceState === 'stale_error' ? 'stale_error' : 'revalidating') : 'loading';
      if (!hadComplete) renderCurrent();
      let normalized;
      let failure = null;
      try {
        normalized = normalizeMeetingMinutesLineageView(await load());
        if (normalized.status !== 'available') failure = normalized;
      } catch (error) {
        // A read superseded by a newer one, by leaving or by a write is dropped (INV-4).
        if (cache.read().requestGen !== requestGen || cleared) return state;
        if (statusOf(error) === 401 || statusOf(error) === 403) {
          cache.invalidate({ type: 'session-invalidated' });
          return state;
        }
        failure = { status: 'unavailable', reason: error && typeof error.code === 'string' ? error.code : 'lineage_unavailable' };
      }
      if (failure) {
        if (!cache.fail(requestGen, failure)) return state;
        // With a complete read kept, it stays on screen said to be not the latest; never as ready (INV-2).
        if (cache.read().state === 'stale_error') {
          surfaceState = 'stale_error';
        } else {
          state = failure;
          surfaceState = 'error';
        }
      } else {
        if (!cache.accept(requestGen, { data: normalized, isComplete: true })) return state;
        state = normalized;
        surfaceState = 'ready';
      }
      if (!keepActionError && !actionErrorSticky) actionError = null;
      renderCurrent();
      return state;
    },
    /** Leaves the slot without forgetting the read: a read in flight is dropped (INV-4). */
    detach() {
      if (destroyed || !attachedView) return;
      attachedView = false;
      cache.supersede();
    },
    /** Comes back: the last complete read is shown at once and read again behind it. */
    attach({ revalidate = true } = {}) {
      if (destroyed || attachedView) return;
      attachedView = true;
      renderCurrent();
      if (revalidate) void controller.refresh();
    },
    destroy() {
      if (destroyed) return;
      cache.supersede();
      destroyed = true;
      if (ownsCache) cache.dispose();
    },
  };
  renderCurrent();
  return controller;
}

export default renderMeetingMinutesLineage;
