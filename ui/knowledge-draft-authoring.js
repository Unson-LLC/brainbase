// Authoring a knowledge draft: the kinds a person may choose, writing a draft
// by hand, and the draft body sent to the API. The controller in
// outcome-knowledge.js keeps the API state.
import { draftSourcePointer, readDraftSources } from './knowledge-directory.js';

// A host may narrow these with the optional `draftKinds` setting.
export const KNOWLEDGE_DRAFT_KINDS = Object.freeze([
  ['fact', '事実'],
  ['decision', '判断'],
  ['principle', '原則'],
  ['procedure', '手順'],
  ['term', '用語'],
  ['policy', '方針'],
]);

// The AI proposal endpoint answers with this code when no AI is connected.
export const PROPOSAL_UNAVAILABLE = 'knowledge_capture_proposal_unavailable';
export const PROPOSAL_UNAVAILABLE_MESSAGE = 'AIの整理は今使えません。自分で書いて登録できます。';

const trimmed = (value) => (value === undefined || value === null ? '' : String(value).trim());

/** Known kinds in their usual order; an empty or unknown list keeps all six. */
export function normalizeDraftKinds(value) {
  if (!Array.isArray(value)) return KNOWLEDGE_DRAFT_KINDS;
  const wanted = new Set(value.map((kind) => trimmed(kind).toLowerCase()).filter(Boolean));
  const kinds = KNOWLEDGE_DRAFT_KINDS.filter(([kind]) => wanted.has(kind));
  return kinds.length ? kinds : KNOWLEDGE_DRAFT_KINDS;
}

/**
 * True when the host narrowed the kinds with `draftKinds`. An empty or unknown
 * list falls back to all six, which counts as not narrowed.
 */
export function draftKindsGiven(value) {
  return Array.isArray(value) && normalizeDraftKinds(value) !== KNOWLEDGE_DRAFT_KINDS;
}

/**
 * Fills the kind select and returns a note for the person, or ''. A loaded
 * kind outside the offered list stays as it is: choosing another kind would
 * change a saved draft without the person noticing. An AI proposal of a kind
 * the host does not offer is not kept, so it cannot be sent as it is: the only
 * kind on offer is chosen, or the person chooses again. With one kind on offer
 * it starts selected.
 */
export function fillDraftKindSelect(select, { kinds, storedKind, manual = false, proposed = false, option, label }) {
  const offered = (value) => kinds.some(([kind]) => kind === value);
  const dropped = proposed && trimmed(storedKind) && !offered(trimmed(storedKind)) ? trimmed(storedKind) : '';
  const stored = dropped ? '' : trimmed(storedKind);
  if ((manual || dropped) && kinds.length > 1 && !stored) select.append(option('種別を選択', ''));
  for (const [value, text] of kinds) select.append(option(text, value, stored === value));
  if (stored && !offered(stored)) select.append(option(label(stored), stored, true));
  select.value = stored || (kinds.length === 1 ? kinds[0][0] : '');
  if (!dropped) return '';
  return kinds.length === 1
    ? `AIが提案した種別「${label(dropped)}」は選べないため、「${kinds[0][1]}」にしました。`
    : `AIが提案した種別「${label(dropped)}」は選べないため、種別を選び直してください。`;
}

/** Eyebrow, heading, explanation and the form heading of the review panel. */
export function reviewWording({ manual = false, resumed = false } = {}) {
  if (manual) return ['自分で書く', '登録する内容を書く', '原文を見ながら、種別・タイトル・要旨を書いてください。根拠のない責任者・事実は書かずに残してください。確認が終わるまで正本へ保存されません。', '書いた内容（未確定）'];
  if (resumed) return ['', '下書きの続き', '原文を見ながら、内容を確認して直してください。確認が終わるまで正本へ保存されません。', '下書きの内容（未確定）'];
  return ['確認が必要です', '未確定候補を確認', '候補はAIの提案です。根拠のない責任者・事実を確定せず、原文と提案の差分を確認してください。', '提案（未確定）'];
}

// A draft is kept without scope or decision domain; saving to the canonical
// store needs both.
const DRAFT_REQUIRED = Object.freeze([['type', '種別'], ['title', 'タイトル'], ['summary', '要旨']]);
const COMMIT_REQUIRED = Object.freeze([['scope', '適用範囲'], ['decision_domain', '判断権限']]);

/**
 * The required fields left empty, as [name, label] pairs, for a draft save or
 * a canonical save. A host that resolves the decision domain itself
 * (`resolveDecisionDomain`) does not need it chosen on screen.
 */
export function missingDraftFields(values, { commit = false, domainResolved = false } = {}) {
  const required = commit ? [...DRAFT_REQUIRED, ...COMMIT_REQUIRED.filter(([name]) => !(domainResolved && name === 'decision_domain'))] : DRAFT_REQUIRED;
  return required.filter(([name]) => !trimmed(values?.[name]));
}

/** The sentence naming the fields to fill before the save can go on. */
export function missingFieldsMessage(missing, { commit = false } = {}) {
  return `${commit ? '正本' : '下書き'}へ保存するには${missing.map(([, label]) => label).join('と')}が必要です。`;
}

/**
 * Returns a check run before each save. It marks the empty required controls,
 * names them in a notice at the end of the form and moves focus to the first;
 * it answers true when nothing is missing. It does not rely on the browser's
 * own check, so an empty field is never sent.
 */
export function requiredFieldsCheck(form, controls, makeNotice) {
  let notice = null;
  return (values, { commit = false, domainResolved = false } = {}) => {
    const missing = missingDraftFields(values, { commit, domainResolved });
    for (const [name, control] of Object.entries(controls)) {
      if (missing.some(([field]) => field === name)) control.setAttribute('aria-invalid', 'true');
      else control.removeAttribute?.('aria-invalid');
    }
    if (missing.length && !notice) form.append(notice = makeNotice());
    if (notice) { notice.textContent = missing.length ? missingFieldsMessage(missing, { commit }) : ''; notice.hidden = !missing.length; }
    controls[missing[0]?.[0]]?.focus?.();
    return missing.length === 0;
  };
}

/** True while the draft cannot be edited: a save is running, stopped or being checked. */
export function manualDraftLocked(state, saveStopped) {
  return ['saving', 'loading'].includes(state.draft.state)
    || state.candidate.state === 'saving'
    || state.candidate.candidate_readback_pending === true
    || state.commit.state === 'saving'
    || Boolean(state.commit.pending_save)
    || Boolean(state.commit.pending_draft_update)
    || saveStopped;
}

// Initial save method of the review form. A stopped save and an AI proposal
// keep their previous default. A reopened draft may come back without its
// save method; reuse needs a canonical id, so choose reuse only when one is
// known. Otherwise the draft would stop at commit until the user re-selects.
export function initialSaveMethod(model, candidate, manual) {
  if (model.save_stopped) return model.selection === 'create' ? 'create' : 'reuse';
  const stored = manual ? [candidate.selection, model.selection] : model.resumed === true ? [model.selection, candidate.selection] : [model.selection];
  const explicit = stored.find((value) => value === 'create' || value === 'reuse');
  if (explicit) return explicit;
  if (model.resumed !== true) return 'reuse';
  return trimmed(candidate.canonical_id ?? model.canonical_id) ? 'reuse' : 'create';
}

/**
 * The candidate for a draft written by hand. A saved draft keeps its content,
 * identity and revision. Otherwise title and summary start empty so the typed
 * text is not copied, and the draft is saved as a new item by default.
 */
export function manualDraftCandidate(candidate, draft, kinds) {
  const savedId = candidate.draft_id ?? draft.draft_id ?? draft.id;
  if (savedId && candidate.state !== 'idle') return { ...candidate, manual: true, proposal_applied: true };
  return {
    state: 'candidate',
    manual: true,
    candidate: { type: kinds.length === 1 ? kinds[0] : '', title: '', summary: '', selection: 'create' },
    input_text: draft.input_text,
    source: draft.source ?? null,
    proposal_applied: true,
    draft_id: null,
    version: null,
  };
}

/** The draft body sent to the API. Its shape is a published contract. */
export function defaultCandidateBody(values, context = {}) {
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
    source_pointer: draftSourcePointer(readDraftSources(context)),
  };
}
