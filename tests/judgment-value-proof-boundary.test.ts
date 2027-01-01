import { describe, it, expect } from 'vitest';
import {
  placeJudgmentValueProof,
  projectJudgmentValueProofAttention,
  renderJudgmentValueProofCompletion,
  renderJudgmentValueProofProgress,
  renderJudgmentValueProofWeeklyDigest,
  validateJudgmentValueProof,
  type JudgmentValueProof
} from '../src/judgment-value-proof.js';

function proof(): JudgmentValueProof {
  return {
    schema_version: 'brainbase-judgment-value-proof-v1',
    intent_id: 'intent-note',
    decision_attempt_id: 'attempt-note',
    recorded_at: '2026-01-01T00:00:00Z',
    state: 'executing',
    interruption: {
      resolution: 'continued_without_human',
      question_display_text: null,
      question_digest: 'sha256:example',
      reason_code: null,
      human_reason: null
    },
    decision: {
      summary: ' 既存のメモに追記 ',
      work_impact: null,
      basis: [],
      prior_learning_reused: false
    },
    execution: { status: 'executing', summary: null, artifact_refs: [] },
    outcome: { status: 'unconfirmed', summary: null, evidence_refs: [] },
    human_decision: null,
    feedback: { status: 'none', summary: null, evidence_ref: null }
  };
}

function humanProof(): JudgmentValueProof {
  const item = proof();
  item.state = 'waiting_human';
  item.interruption.resolution = 'human_required';
  item.human_decision = {
    question: '共有しますか',
    why_human: '公開範囲が未定',
    options: [{ id: 'A', label: '非公開', impact: '本人のみ閲覧可能' }]
  };
  return item;
}

describe('value proof validation boundaries', () => {
  it('rejects unsupported schemas even when the renderer would be silent', () => {
    const item = proof();
    Object.assign(item, { schema_version: 'unknown' });
    expect(() => renderJudgmentValueProofCompletion(item)).toThrow('unsupported judgment value proof schema');
  });

  it.each(['intent_id', 'decision_attempt_id', 'recorded_at'] as const)('rejects blank %s', (field) => {
    const item = proof();
    item[field] = '  ';
    expect(() => validateJudgmentValueProof(item)).toThrow(field);
  });

  it('accepts either question representation but always requires a decision', () => {
    const item = proof();
    expect(validateJudgmentValueProof(item)).toEqual(item);
    item.interruption.question_digest = ' ';
    expect(() => validateJudgmentValueProof(item)).toThrow('a redacted question or digest');
    item.interruption.question_display_text = '追記しますか';
    expect(validateJudgmentValueProof(item)).toEqual(item);
    item.decision.summary = ' ';
    expect(() => validateJudgmentValueProof(item)).toThrow('requires decision.summary');
  });

  it('requires a human decision with a reason and actionable options', () => {
    const item = humanProof();
    const decision = item.human_decision!;
    decision.options[0].impact = ' ';
    expect(() => validateJudgmentValueProof(item)).toThrow('human_decision.options[].impact');
    decision.options = [];
    expect(validateJudgmentValueProof(item)).toEqual(item);
    decision.why_human = ' ';
    expect(() => validateJudgmentValueProof(item)).toThrow('human_decision.why_human');
    item.human_decision = null;
    expect(() => validateJudgmentValueProof(item)).toThrow('requires human_decision');
  });

  it('checks both ends of the judgment kind key length range', () => {
    const item = proof();
    for (const length of [1, 64, 0, 65]) {
      item.decision.judgment_kind = { key: 'a'.repeat(length), label: '追記' };
      const validate = () => validateJudgmentValueProof(item);
      if (length === 1 || length === 64) expect(validate).not.toThrow();
      else expect(validate).toThrow('judgment_kind.key');
    }
  });

  it.each(['accepted', 'corrected', 'next_time_ask', 'reverted'] as const)(
    'requires evidence for %s feedback', (status) => {
      const item = proof();
      item.feedback.status = status;
      expect(() => validateJudgmentValueProof(item)).toThrow('recorded feedback requires evidence_ref');
      item.feedback.evidence_ref = { kind: 'human_feedback', ref: 'reply', status: 'verified' };
      expect(validateJudgmentValueProof(item)).toEqual(item);
    }
  );
});

describe('progress and completion boundaries', () => {
  it('switches displays on execution status and falls back for blank summaries', () => {
    const item = proof();
    item.execution.summary = ' ';
    expect(renderJudgmentValueProofProgress(item)).toBe(
      'Brainbaseが判断を代行：既存のメモに追記。確認で止めず、作業を続行しています。'
    );
    expect(renderJudgmentValueProofCompletion(item)).toBeNull();
    item.execution.status = 'completed';
    expect(renderJudgmentValueProofProgress(item)).toBeNull();
    const receipt = renderJudgmentValueProofCompletion(item)!;
    expect(receipt.split('\n')).toEqual(expect.arrayContaining([
      '結果: 実行は完了しましたが、結果の要約はありません',
      '仕事への影響: 確認による中断を避けて作業を継続',
      '根拠: 適用根拠は未確認',
      '状態: 結果未確認',
      '証拠: 成果証跡なし'
    ]));
    expect(receipt).not.toContain('引き継ぎ:');
    item.execution.summary = ' 追記済み ';
    item.outcome.summary = ' ';
    expect(renderJudgmentValueProofCompletion(item)).toContain('結果: 追記済み');
  });

  it('requires a summary and at least one verified reference before reporting success', () => {
    const item = proof();
    item.execution.status = 'completed';
    item.execution.summary = '追記済み';
    item.outcome.status = 'outcome_verified';
    expect(() => renderJudgmentValueProofCompletion(item)).toThrow('requires outcome.summary');
    item.outcome.summary = '保存を確認';
    item.outcome.evidence_refs.push({ kind: 'artifact', ref: 'note', status: 'unconfirmed', label: ' ' });
    expect(() => renderJudgmentValueProofCompletion(item)).toThrow('requires verified evidence');
    item.outcome.evidence_refs.push({ kind: 'canonical_readback', ref: 'read', status: 'verified', label: ' 読戻し ' });
    const receipt = renderJudgmentValueProofCompletion(item);
    expect(receipt).toContain('結果: 保存を確認');
    expect(receipt).toContain('証拠: artifact (未確認) / 読戻し (確認済み)');
  });

  it.each(['not_started', 'blocked'] as const)('keeps both displays silent while %s', (status) => {
    const item = proof();
    item.execution.status = status;
    expect(renderJudgmentValueProofProgress(item)).toBeNull();
    expect(renderJudgmentValueProofCompletion(item)).toBeNull();
  });
});

describe('attention priority', () => {
  it('prefers human input over a blocked execution and pending feedback', () => {
    const item = humanProof();
    item.feedback.status = 'pending';
    item.execution.status = 'blocked';
    expect(projectJudgmentValueProofAttention(item)).toMatchObject({
      kind: 'human_decision',
      summary: '共有しますか — 公開範囲が未定',
      suggested_actions: ['A: 非公開']
    });
    item.interruption.resolution = 'not_applicable';
    item.human_decision = null;
    expect(projectJudgmentValueProofAttention(item)).toMatchObject({
      kind: 'blocked', summary: '停止理由は未確認です'
    });
  });

  it('prefers a blocked state, then an unconfirmed completion, then feedback', () => {
    const item = proof();
    item.state = 'blocked';
    item.execution.status = 'completed';
    item.feedback.status = 'pending';
    expect(placeJudgmentValueProof(item).companion_attention).toBe('blocked');
    item.state = 'unconfirmed';
    expect(projectJudgmentValueProofAttention(item)).toMatchObject({
      kind: 'outcome_unconfirmed', summary: '実行は完了しました'
    });
    item.execution.status = 'executing';
    expect(projectJudgmentValueProofAttention(item)).toMatchObject({
      kind: 'feedback_requested', summary: '既存のメモに追記'
    });
    item.feedback.status = 'none';
    expect(projectJudgmentValueProofAttention(item)).toBeNull();
  });
});

describe('weekly digest boundaries', () => {
  it('distinguishes missing coverage from a complete empty week and requires a period', () => {
    const input = { period_label: ' 今週 ', proofs: [] };
    expect(renderJudgmentValueProofWeeklyDigest({ ...input, coverage: 'unavailable' }))
      .toBe('今週のBrainbase判断実績は取得できませんでした。0件としては扱いません。');
    const empty = renderJudgmentValueProofWeeklyDigest({ ...input, coverage: 'complete' });
    expect(empty).toContain('成果確認まで完了: 0件');
    expect(empty).not.toContain('代表例');
    expect(() => renderJudgmentValueProofWeeklyDigest({ ...input, period_label: ' ', coverage: 'unavailable' }))
      .toThrow('period_label');
  });

  it('filters before limiting examples and counts the entire partial sample', () => {
    const ordinary = proof();
    ordinary.interruption.resolution = 'not_applicable';
    ordinary.outcome.status = 'not_applicable';
    ordinary.decision.summary = '対象外のメモ';
    expect(placeJudgmentValueProof(ordinary)).toMatchObject({ weekly_digest: 'exclude', web_surface: 'none' });
    const stopped = proof();
    stopped.state = 'blocked';
    stopped.decision.summary = '別のメモ';
    stopped.feedback.status = 'reverted';
    stopped.feedback.evidence_ref = { kind: 'human_feedback', ref: 'reply', status: 'verified' };
    const input = { period_label: '今週', coverage: 'partial' as const, proofs: [ordinary, proof(), stopped] };
    const digest = renderJudgmentValueProofWeeklyDigest({ ...input, representative_limit: 1.9 });
    expect(digest.split('\n')).toEqual([
      '今週、Brainbaseが仕事をどう前に進めたか（一部データのみ）',
      '確認せず続行した判断: 2件',
      '成果確認まで完了: 0件',
      '人間判断が必要: 0件',
      '判断の訂正・取消: 1件',
      '結果未確認: 2件',
      '停止中: 1件',
      '', '代表例', '1. 既存のメモに追記', '   → 結果未確認'
    ]);
    expect(renderJudgmentValueProofWeeklyDigest({ ...input, representative_limit: -1 })).not.toContain('代表例');
  });
});
