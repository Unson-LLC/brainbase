// World data transformations and geometry. The view supplies the host's current vocabulary.
import { exitHrefKind } from './world-exits.js';

export const PLAZA_RADIUS = 7;
export const CITY_RING = 30;

const REASON_LABELS = Object.freeze({
  routine_in_scope: '範囲内の定型作業',
  irreversible_action: '取り消せない操作',
  owner_value_choice: '本人の価値判断',
  missing_authority: '権限が足りない',
  required_input_unavailable: '必要な情報が無い',
  evidenced_terminal_blocker: '進められない障害',
});

export function rowLabel(row) {
  if (row.source === 'unrecorded') return '種類の記録なし';
  if (row.source === 'reason_code') return REASON_LABELS[row.label] ?? row.label ?? '理由不明';
  return row.label ?? '名前なし';
}

/** Waiting for the owner now: returned to them, not answered, and the conversation did not move on. */
export function isWaiting(item) {
  return Boolean(item && item.section === 'needs_human' && !item.conversation_moved_on_at && !item.answer);
}

export function proofIndex(home) {
  const index = new Map();
  const sections = home && typeof home.sections === 'object' ? home.sections : {};
  for (const items of Object.values(sections)) {
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const proof = item?.proof;
      if (proof?.decision_attempt_id) index.set(proof.decision_attempt_id, item);
    }
  }
  return index;
}

export function judgmentText(item, fallback) {
  const textValue = item?.proof?.interruption?.question_display_text ?? item?.proof?.decision?.summary ?? fallback;
  const suffix = item?.conversation_moved_on_at ? '（会話で先に進んだ）' : item?.answer ? '（回答済み）' : isWaiting(item) ? '（あなたを待っています）' : '';
  return `${textValue}${suffix}`;
}

/**
 * Lays businesses out around the plaza, grouped by kind.  Every city gets an
 * equal slice of the circle (with a small gap between kinds) and neighbours
 * alternate between an inner and an outer ring so plates do not overlap.
 * Returns the cities, the centre angle of each kind and the world's extent.
 */
export function layoutCities(businesses, kindEntries, isFinished) {
  const kinds = kindEntries.map((entry) => entry.key);
  const order = (kind) => {
    const index = kinds.indexOf(kind ?? null);
    return index === -1 ? kinds.length : index;
  };
  const ordered = [...businesses].sort((a, b) => order(a.kind) - order(b.kind));
  const kindCount = new Set(ordered.map((business) => business.kind)).size;
  const gap = 0.35;
  const slot = (Math.PI * 2 - gap * kindCount) / Math.max(ordered.length, 1);
  const cities = [];
  const kindAngles = new Map();
  let angle = -Math.PI / 2 - slot / 2;
  let previousKind = null;
  let extent = PLAZA_RADIUS;
  ordered.forEach((business, index) => {
    if (business.kind !== previousKind) {
      angle += gap;
      previousKind = business.kind;
    }
    angle += slot;
    // The city's size is the engagements still going (finished ones stay as empty lots).
    const n = business.engagements.filter((engagement) => !isFinished(engagement.status)).length;
    const size = 7 + 2.6 * Math.ceil(Math.sqrt(Math.max(n, 1)));
    const ring = CITY_RING + (index % 2) * 16 + size * 0.35;
    const city = { business, kind: business.kind, size, angle, x: Math.cos(angle) * ring, z: Math.sin(angle) * ring };
    cities.push(city);
    if (!kindAngles.has(business.kind ?? null)) kindAngles.set(business.kind ?? null, []);
    kindAngles.get(business.kind ?? null).push(angle);
    extent = Math.max(extent, ring + size * 0.75);
  });
  const sectors = [...kindAngles].map(([kind, angles]) => ({ kind, angle: angles.reduce((sum, value) => sum + value, 0) / angles.length }));
  return { cities, sectors, extent };
}

/** The open tasks a focus picks: a kind of gap, or a recorded state; null for all. */
export function focusIdsFor(work, focus) {
  if (!focus || work?.status !== 'ok') return null;
  // A street's sign (story-world-clickable-honesty-v1 AC-05): the work the sign counts, done or not.
  if ('purpose' in focus) return work.sites.filter((site) => site.work.status !== 'cancelled' && purposeOf(site) === focus.purpose).map((site) => site.task_id);
  return focus.kind
    ? work.summary.gaps?.[focus.kind] ?? []
    : work.sites.filter((site) => site.work.open && site.work.status === focus.status).map((site) => site.task_id);
}

/** What a work is for, as the district groups it into streets (null for the unlabelled by the gate). */
export function purposeOf(site) {
  return typeof site.purpose_label === 'string' && site.purpose_label.trim() ? site.purpose_label.trim() : null;
}

export const liveSites = (work) => (work?.status === 'ok' && work.reads.tasks.state === 'complete' ? work.sites : null);

const NIGHT_STATES = {
  completed: { text: '済み', tone: 'info' },
  partial: { text: '一部だけ（確かめられていない範囲があります）', tone: 'warning' },
  failed: { text: 'できなかった（整理できなかった夜）', tone: 'attention' },
  missing: { text: '動いていない（整理できなかった夜）', tone: 'attention' },
  // This organization does not run the nightly organizing at all: a plain notice, never a failed night.
  not_applicable: { text: 'この組織では対象外', tone: 'info' },
};

/** The memory loop as world notes (story-world-memory-status-v1).  Unknown is never shown as zero. */
export function memoryLines(answer) {
  if (answer.status === 'not_connected') {
    return [{ text: '記憶の整理：未接続。この画面は夜の整理の結果と記憶の候補を受け取れません。候補の件数は0件とは確認できません。', tone: 'info', summary: '記憶の整理：未接続', tier: 'constraint' }];
  }
  if (answer.status !== 'available' && answer.status !== 'partial') {
    return [{ text: `記憶の整理：読めない（${answer.reason ?? '理由不明'}）。候補の件数は0件とは確認できません。`, tone: 'warning', summary: '記憶の整理：読めない' }];
  }
  const lines = [];
  const night = answer.night && NIGHT_STATES[answer.night.status];
  if (night) {
    const label = `昨夜の記憶の整理：${night.text}`;
    lines.push({ text: `${label}。`, tone: night.tone, summary: night.tone === 'attention' ? '整理できなかった夜' : label });
  } else {
    lines.push({ text: '昨夜の記憶の整理：読めない。', tone: 'warning', summary: '昨夜の記憶の整理：読めない' });
  }
  const count = answer.candidates?.count;
  if (Number.isInteger(count) && count >= 0) {
    const href = typeof answer.review_href === 'string' && exitHrefKind(answer.review_href) ? answer.review_href : null;
    const link = href && count > 0 ? { href, label: '候補の確認を開く', className: 'bb-world-memory-link' } : null;
    if (count > 0) lines.push({ text: `あなたが決める記憶の候補 ${count}件。取り込んだものだけが正式な記録になります。`, tone: 'attention', summary: `あなたが決める記憶の候補 ${count}件`, link });
    else lines.push({ text: 'あなたが決める記憶の候補はありません。', tone: 'info', summary: null });
  } else {
    lines.push({ text: '記憶の候補：読めない。件数は0件とは確認できません。', tone: 'warning', summary: '記憶の候補：読めない' });
  }
  return lines;
}

/** The waiting queues as world notes.  Zero is quiet; unknown is said out loud and never counted as zero. */
export function waitingQueueLines(answer) {
  if (!answer) return [];
  if (answer.status !== 'available' || !Array.isArray(answer.queues)) {
    return [{ text: `ほかの待っているもの：読めない（${answer.reason ?? answer.status ?? '理由不明'}）。件数は0件とは確認できません。`, tone: 'warning', summary: 'ほかの待っているもの：読めない', link: null }];
  }
  const lines = [];
  for (const queue of answer.queues) {
    const label = typeof queue?.label === 'string' && queue.label.trim() ? queue.label.trim() : null;
    if (!label) continue;
    const count = queue.count;
    if (!Number.isInteger(count) || count < 0) {
      lines.push({ text: `${label}：読めない（${queue.reason ?? '理由不明'}）。件数は0件とは確認できません。`, tone: 'warning', summary: `${label}：読めない`, link: null });
      continue;
    }
    if (count === 0) continue;
    const href = exitHrefKind(queue.href) ? queue.href : null;
    const linkLabel = typeof queue.link_label === 'string' && queue.link_label.trim() ? queue.link_label.trim() : `${label}を開く`;
    lines.push({ text: `${label} ${count}件。`, tone: 'attention', summary: `${label} ${count}件`, link: href ? { href, label: linkLabel, className: 'bb-world-waiting-queue-link' } : null });
  }
  return lines;
}

/** At most this many waiting judgments are listed in the world; the rest are counted, never hidden. */
const WAITING_LIST_LIMIT = 3;

/**
 * The judgments waiting for the owner now, newest first, each a way down to the same judgment in
 * 判断の履歴 (ledger P17 / U2).  The world stays an overview: only the exceptions become a short list.
 */
export function waitingLines(proofs, judgmentHref) {
  const waiting = [...proofs.values()]
    .filter(isWaiting)
    .sort((a, b) => String(b.proof?.recorded_at ?? '').localeCompare(String(a.proof?.recorded_at ?? '')));
  const lines = waiting.slice(0, WAITING_LIST_LIMIT).map((item) => {
    const id = item.proof.decision_attempt_id;
    const question = item.proof.interruption?.question_display_text ?? item.proof.decision?.summary ?? id;
    return { text: question, summary: question, link: { href: judgmentHref(id), label: '「判断の履歴」で開く', className: 'bb-world-waiting-link' } };
  });
  const rest = waiting.length - lines.length;
  if (rest > 0) lines.push({ text: `ほか${rest}件は「判断の履歴」で見られます。`, summary: `ほか${rest}件の待っている判断`, link: null });
  return lines;
}

/** The world's sources as one comparable value (the cache keeps the earlier one when equal). */
export function sameWorldSources(left, right) {
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}
