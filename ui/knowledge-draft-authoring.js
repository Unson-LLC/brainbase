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
 * Fills the kind select. A loaded kind outside the offered list stays as it
 * is: choosing another kind would change the draft without the person noticing.
 * With one kind on offer it starts selected.
 */
export function fillDraftKindSelect(select, { kinds, storedKind, manual = false, option, label }) {
  const stored = trimmed(storedKind);
  if (manual && kinds.length > 1 && !stored) select.append(option('種別を選択', ''));
  for (const [value, text] of kinds) select.append(option(text, value, stored === value));
  if (stored && !kinds.some(([value]) => value === stored)) select.append(option(label(stored), stored, true));
  select.value = stored || (kinds.length === 1 ? kinds[0][0] : '');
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
