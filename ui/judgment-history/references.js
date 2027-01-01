/*
 * References and judgment basis of the judgment history screen.
 *
 * Moved out of judgment-history.js without changing behaviour: the reference
 * labels, the frame (philosophy / objective / world model) basis, and the
 * owner's Personal KG notes drawn in the list and the detail rail.
 * judgment-history.js re-exports the public names it had.
 */

import { text } from './normalize.js';
// Same capability query as judgment-history.js, so both share one kit module.
import * as workspaceKit from '../workspace-kit.js?capability=workspace-skeleton-v1';
const { makeWorkspaceElement } = workspaceKit;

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

export function referenceLabel(ref) {
  const label = text(ref?.label);
  const id = text(ref?.id ?? ref?.ref);
  if (!label || (id && label === id)) return '';
  return label;
}

/** The kind of a reference in words, from its recorded kind, usage or id prefix. */
export function referenceKindLabel(ref) {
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

export function makeReferenceSummary(doc, references, labels = null) {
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
export const PERSONAL_KNOWLEDGE_KIND = 'personal_knowledge';
// Past judgments the turn read.  The writer records only that they were read
// (usage `consulted`), never that they were applied, so the screen says "read".
export const JUDGMENT_HISTORY_KIND = 'judgment_history';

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
export const REFERENCE_AVAILABILITY_DETAIL = Object.freeze({
  recorded: '開ける',
  permission_denied: '開く権限がない',
  unavailable: '本文がない',
  unknown: '開けるか確かめていない',
});

export function appendReferenceList(doc, references) {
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

export function appendJudgmentBasis(doc, references, labels) {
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

export function personalMemoryExcerpt(value) {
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

export function appendOwnerJudgment(doc, references, memories = null) {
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

export function makeOwnerJudgmentBadge(doc, references) {
  const { owner } = describeJudgmentBasis(references);
  return makeWorkspaceElement(doc, 'span', {
    className: `bb-jh-owner-badge is-${owner.state}`,
    text: OWNER_JUDGMENT_BADGES[owner.state],
  });
}
