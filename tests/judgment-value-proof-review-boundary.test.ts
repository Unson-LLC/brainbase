import { describe, expect, it } from 'vitest';
import type { JudgmentValueProof } from '../src/judgment-value-proof.js';
import {
  applyJudgmentValueProofFeedback,
  buildJudgmentDelegationMap,
  buildJudgmentValueProofReviewHome,
  summarizeJudgmentValueProofFeedback,
  type JudgmentValueProofAnswerRecord,
  type JudgmentValueProofFeedbackLayer,
  type JudgmentValueProofFeedbackRecord,
  type JudgmentValueProofFeedbackStatus,
  type JudgmentValueProofJournalRead
} from '../src/judgment-value-proof-review.js';

// Boundaries for empty and duplicated value proof inputs. Everything is built in memory; nothing touches disk.

function continuedProof(id: string, recordedAt: string): JudgmentValueProof {
  return {
    schema_version: 'brainbase-judgment-value-proof-v1',
    intent_id: `intent-${id}`,
    decision_attempt_id: `attempt-${id}`,
    recorded_at: recordedAt,
    state: 'unconfirmed',
    interruption: {
      resolution: 'continued_without_human',
      question_display_text: '設定を反映してよいですか？',
      question_digest: 'sha256:question',
      reason_code: 'routine_reversible_work',
      human_reason: null
    },
    decision: {
      summary: '可逆な設定変更なので確認で止めずに反映する',
      work_impact: '確認で止めず反映まで進めた',
      basis: [{ entity_id: 'dec-example', application: '可逆な設定変更は確認で止めない' }],
      prior_learning_reused: 'unconfirmed'
    },
    execution: { status: 'completed', summary: '設定を反映した', artifact_refs: [] },
    outcome: { status: 'unconfirmed', summary: null, evidence_refs: [] },
    human_decision: null,
    feedback: { status: 'none', summary: null, evidence_ref: null }
  };
}

function waitingProof(id: string, recordedAt: string): JudgmentValueProof {
  return {
    ...continuedProof(id, recordedAt),
    state: 'waiting_human',
    interruption: {
      resolution: 'human_required',
      question_display_text: '外部へ送信してよいですか？',
      question_digest: 'sha256:send',
      reason_code: 'irreversible_external_effect',
      human_reason: '外部への作用になるため'
    },
    execution: { status: 'not_started', summary: null, artifact_refs: [] },
    outcome: { status: 'not_applicable', summary: null, evidence_refs: [] },
    human_decision: {
      question: '外部へ送信してよいですか？',
      why_human: '外部への作用になるため',
      options: [{ id: 'A', label: '送信する', impact: '相手に届く' }]
    }
  };
}

function feedbackRecord(
  id: string,
  status: JudgmentValueProofFeedbackStatus,
  recordedAt: string,
  options: { readonly feedbackId?: string; readonly targetLayer?: JudgmentValueProofFeedbackLayer | null; readonly attempt?: string } = {}
): JudgmentValueProofFeedbackRecord {
  return {
    schema_version: 'brainbase-judgment-value-proof-feedback-v1',
    feedback_id: options.feedbackId ?? `sha256:${id}-${status}-${recordedAt}`,
    intent_id: `intent-${id}`,
    decision_attempt_id: `attempt-${options.attempt ?? id}`,
    status,
    summary: status === 'corrected' || status === 'reverted' ? '合成の理由' : null,
    target_layer: options.targetLayer === undefined
      ? (status === 'next_time_ask' ? 'delegation' : null)
      : options.targetLayer,
    recorded_at: recordedAt
  };
}

function answerRecord(id: string, answerId: string, optionId: string | null): JudgmentValueProofAnswerRecord {
  return {
    schema_version: 'brainbase-judgment-value-proof-answer-v1',
    answer_id: answerId,
    intent_id: `intent-${id}`,
    decision_attempt_id: `attempt-${id}`,
    question_sha256: 'sha256:question-text',
    kind: optionId === null ? 'reject' : 'select',
    selected_option_id: optionId,
    selected_option_label: optionId === null ? null : '送信する',
    owner_confirmation: 'local_web_confirmed',
    resume: 'not_started',
    recorded_at: '2026-09-29T06:00:00.000Z'
  };
}

function journalOf(proofs: readonly JudgmentValueProof[], latest?: string | null): JudgmentValueProofJournalRead {
  const entries = proofs.map((proof, index) => ({ file: `/journal/${index}.value-proof.json`, proof }));
  return {
    status: 'available',
    root: '/journal',
    entries,
    rejected: [],
    latest_recorded_at: latest === undefined ? entries[0]?.proof.recorded_at ?? null : latest
  };
}

function homeOf(
  journal: JudgmentValueProofJournalRead,
  feedback: readonly JudgmentValueProofFeedbackRecord[] = [],
  answers?: readonly JudgmentValueProofAnswerRecord[]
) {
  const home = buildJudgmentValueProofReviewHome(journal, feedback, {
    now: new Date('2026-09-30T00:00:00.000Z'),
    answers
  });
  if (home.status !== 'available') throw new Error('expected available home');
  return home;
}

describe('empty value proof inputs', () => {
  it('treats an available journal with no proofs as empty, not as missing, and flags a possible stall', () => {
    const home = homeOf(journalOf([]));

    expect(home.coverage).toEqual({ saved: 0, rejected: 0, latest_recorded_at: null, possibly_stalled: true });
    expect(home.sections).toEqual({ needs_human: [], blocked: [], continued: [], other: [] });
    expect(home.delegation_map).toEqual({
      judged: 0,
      kind_recorded: 0,
      rated: 0,
      rows: [],
      corrected_after_continue: [],
      continued_after_ask: []
    });
    expect(home.rejected).toEqual([]);
  });

  it('flags a possible stall when the latest recorded time cannot be read, even if proofs exist', () => {
    const home = homeOf(journalOf([continuedProof('1', '2026-09-29T23:00:00.000Z')], 'not-a-date'));

    expect(home.coverage).toMatchObject({ saved: 1, latest_recorded_at: 'not-a-date', possibly_stalled: true });
  });

  it('returns the same proof and an empty history when no feedback matches it', () => {
    const proof = continuedProof('1', '2026-09-29T01:00:00.000Z');

    const none = applyJudgmentValueProofFeedback(proof, []);
    expect(none.proof).toBe(proof);
    expect(none.history).toEqual([]);

    // Feedback for the same intent but a different attempt belongs to another judgment.
    const otherAttempt = applyJudgmentValueProofFeedback(proof, [
      feedbackRecord('1', 'accepted', '2026-09-29T05:00:00.000Z', { attempt: 'retry' })
    ]);
    expect(otherAttempt.proof).toBe(proof);
    expect(otherAttempt.history).toEqual([]);
    expect(otherAttempt.proof.feedback.status).toBe('none');
  });

  it('summarizes no feedback as zero for every status and layer', () => {
    expect(summarizeJudgmentValueProofFeedback([])).toEqual({
      rated: 0,
      by_status: { accepted: 0, corrected: 0, next_time_ask: 0, reverted: 0 },
      by_layer: { delegation: 0, method: 0, objective: 0, world_model: 0, philosophy: 0, other: 0, unrecorded: 0 }
    });
  });

  it('builds an empty delegation map from no judgments, ignoring feedback for judgments that are not listed', () => {
    expect(buildJudgmentDelegationMap([], [feedbackRecord('x', 'accepted', '2026-09-29T05:00:00.000Z')])).toEqual({
      judged: 0,
      kind_recorded: 0,
      rated: 0,
      rows: [],
      corrected_after_continue: [],
      continued_after_ask: []
    });
  });

  it('puts a judgment whose reason code is only whitespace into the unrecorded row', () => {
    const base = continuedProof('1', '2026-09-29T01:00:00.000Z');
    const blankReason: JudgmentValueProof = { ...base, interruption: { ...base.interruption, reason_code: '   ' } };

    const map = homeOf(journalOf([blankReason])).delegation_map;
    expect(map.rows.map((row) => [row.key, row.source, row.label])).toEqual([['unrecorded', 'unrecorded', null]]);
  });

  it('shows no answer for a judgment that has none recorded', () => {
    const home = homeOf(journalOf([waitingProof('1', '2026-09-29T01:00:00.000Z')]), [], [answerRecord('other', 'sha256:other', 'A')]);

    expect(home.sections.needs_human).toHaveLength(1);
    expect(home.sections.needs_human[0]?.answer).toBeNull();
  });
});

describe('duplicated value proof inputs', () => {
  it('shows the first recorded answer when the same judgment has several answers', () => {
    const home = homeOf(journalOf([waitingProof('1', '2026-09-29T01:00:00.000Z')]), [], [
      answerRecord('1', 'sha256:first', 'A'),
      answerRecord('1', 'sha256:second', null)
    ]);

    expect(home.sections.needs_human[0]?.answer).toMatchObject({ answer_id: 'sha256:first', kind: 'select', selected_option_id: 'A' });
  });

  it('counts a decision with repeated feedback once, by the record that comes last', () => {
    // The last record wins by position, even when its recorded time is earlier.
    const summary = summarizeJudgmentValueProofFeedback([
      feedbackRecord('1', 'accepted', '2026-09-29T09:00:00.000Z'),
      feedbackRecord('1', 'accepted', '2026-09-29T09:00:00.000Z'),
      feedbackRecord('1', 'next_time_ask', '2026-09-29T08:00:00.000Z', { targetLayer: null })
    ]);

    expect(summary.rated).toBe(1);
    expect(summary.by_status).toEqual({ accepted: 0, corrected: 0, next_time_ask: 1, reverted: 0 });
    // An ask without a recorded layer counts toward delegation.
    expect(summary.by_layer).toMatchObject({ delegation: 1, unrecorded: 0 });
  });

  it('counts a corrected record without a layer as unrecorded', () => {
    const summary = summarizeJudgmentValueProofFeedback([
      feedbackRecord('1', 'corrected', '2026-09-29T05:00:00.000Z', { targetLayer: null })
    ]);

    expect(summary.by_layer).toMatchObject({ unrecorded: 1, delegation: 0 });
  });

  it('applies the last of several feedback records for the same judgment and keeps them all in history', () => {
    const proof = continuedProof('1', '2026-09-29T01:00:00.000Z');
    const applied = applyJudgmentValueProofFeedback(proof, [
      feedbackRecord('1', 'accepted', '2026-09-29T05:00:00.000Z', { feedbackId: 'sha256:a' }),
      feedbackRecord('2', 'reverted', '2026-09-29T05:30:00.000Z', { feedbackId: 'sha256:other' }),
      feedbackRecord('1', 'accepted', '2026-09-29T05:00:00.000Z', { feedbackId: 'sha256:b' })
    ]);

    expect(applied.history.map((record) => record.feedback_id)).toEqual(['sha256:a', 'sha256:b']);
    expect(applied.proof.feedback.evidence_ref?.ref).toBe('judgment-value-proof-feedback:sha256:b');
  });

  it('breaks a tie in feedback time by the later position in the feedback list', () => {
    const proof = { ...continuedProof('1', '2026-09-29T01:00:00.000Z'), decision: {
      ...continuedProof('1', '').decision, judgment_kind: { key: 'routine', label: '定型作業' }
    } };
    const at = '2026-09-29T05:00:00.000Z';

    const acceptedLast = homeOf(journalOf([proof]), [
      feedbackRecord('1', 'next_time_ask', at),
      feedbackRecord('1', 'accepted', at)
    ]).delegation_map.rows[0];
    expect(acceptedLast).toMatchObject({ state: 'delegated', state_basis: { status: 'accepted', at } });

    const askLast = homeOf(journalOf([proof]), [
      feedbackRecord('1', 'accepted', at),
      feedbackRecord('1', 'next_time_ask', at)
    ]).delegation_map.rows[0];
    expect(askLast).toMatchObject({ state: 'returned', state_basis: { status: 'next_time_ask', target_layer: 'delegation' } });
  });

  it('orders judgments recorded at the same time by file and takes the newest judgment from that order', () => {
    const at = '2026-09-29T03:00:00.000Z';
    const kind = { key: 'routine', label: '定型作業' };
    const returned = waitingProof('w', at);
    const continued = continuedProof('c', at);
    const items = [
      { file: '/journal/b.value-proof.json', section: 'continued' as const, proof: { ...continued, decision: { ...continued.decision, judgment_kind: kind } }, feedback_history: [] },
      { file: '/journal/a.value-proof.json', section: 'needs_human' as const, proof: { ...returned, decision: { ...returned.decision, judgment_kind: kind } }, feedback_history: [] }
    ];

    const map = buildJudgmentDelegationMap(items, []);
    expect(map.rows).toHaveLength(1);
    expect(map.rows[0]?.items.map((ref) => ref.decision_attempt_id)).toEqual(['attempt-w', 'attempt-c']);
    expect(map.rows[0]).toMatchObject({ state: 'returned', state_basis: { reason: 'latest_judgment_returned', at } });
  });
});
