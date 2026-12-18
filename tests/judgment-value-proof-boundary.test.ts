import { describe, expect, it } from 'vitest';
import {
  placeJudgmentValueProof,
  projectJudgmentValueProofAttention,
  renderJudgmentValueProofCompletion,
  renderJudgmentValueProofProgress,
  renderJudgmentValueProofWeeklyDigest,
  validateJudgmentValueProof,
  type JudgmentValueProof,
  type JudgmentValueProofBasisLayer
} from '../src/judgment-value-proof.js';

function baseProof(): JudgmentValueProof {
  return {
    schema_version: 'brainbase-judgment-value-proof-v1',
    intent_id: 'intent-boundary',
    decision_attempt_id: 'decision-boundary',
    recorded_at: '2026-12-01T00:00:00.000Z',
    state: 'outcome_verified',
    interruption: {
      resolution: 'continued_without_human',
      question_display_text: '確認したい質問',
      question_digest: 'sha256:question',
      reason_code: 'routine_reversible_work',
      human_reason: null
    },
    decision: {
      summary: '既存の手順に沿って進める',
      work_impact: '確認待ちを減らして完了まで進めた',
      basis: [{ entity_id: 'decision-1', application: '重複を増やさない' }],
      prior_learning_reused: true
    },
    execution: {
      status: 'completed',
      summary: '検証を実行',
      artifact_refs: []
    },
    outcome: {
      status: 'outcome_verified',
      summary: '検証が成功した',
      evidence_refs: [{
        kind: 'canonical_readback',
        ref: 'readback://1',
        status: 'verified',
        label: '検証結果'
      }]
    },
    human_decision: null,
    feedback: { status: 'none', summary: null, evidence_ref: null }
  };
}

function plainProof(): JudgmentValueProof {
  const proof = baseProof();
  proof.state = 'unconfirmed';
  proof.interruption = {
    resolution: 'not_applicable',
    question_display_text: null,
    question_digest: null,
    reason_code: null,
    human_reason: null
  };
  proof.decision = {
    summary: null,
    work_impact: null,
    basis: [],
    prior_learning_reused: 'unconfirmed'
  };
  proof.execution = { status: 'completed', summary: '通常の回答を完了', artifact_refs: [] };
  proof.outcome = { status: 'not_applicable', summary: null, evidence_refs: [] };
  return proof;
}

function humanRequiredProof(): JudgmentValueProof {
  const proof = baseProof();
  proof.state = 'waiting_human';
  proof.interruption = {
    resolution: 'human_required',
    question_display_text: '上限をいくらにするか',
    question_digest: 'sha256:human-question',
    reason_code: 'material_commitment',
    human_reason: '金銭的コミットメントになるため'
  };
  proof.decision = {
    summary: null,
    work_impact: null,
    basis: [],
    prior_learning_reused: 'unconfirmed'
  };
  proof.execution = { status: 'not_started', summary: null, artifact_refs: [] };
  proof.outcome = { status: 'not_applicable', summary: null, evidence_refs: [] };
  proof.human_decision = {
    question: '上限をいくらにするか',
    why_human: '金銭的コミットメントになるため',
    options: [
      { id: 'A', label: '30万円', impact: '利益率を守れる' },
      { id: 'B', label: '50万円', impact: '受注可能性が上がる' }
    ]
  };
  return proof;
}

describe('validateJudgmentValueProof boundaries', () => {
  it('returns the same proof for valid payloads and rejects an unsupported schema first', () => {
    const proof = baseProof();
    expect(validateJudgmentValueProof(proof)).toBe(proof);

    expect(() => validateJudgmentValueProof(null as never)).toThrow(
      'unsupported judgment value proof schema'
    );
    const wrongVersion = baseProof();
    wrongVersion.schema_version = 'brainbase-judgment-value-proof-v2' as never;
    expect(() => validateJudgmentValueProof(wrongVersion)).toThrow(
      'unsupported judgment value proof schema'
    );
  });

  it('rejects blank required identifiers and timestamp', () => {
    for (const field of ['intent_id', 'decision_attempt_id', 'recorded_at'] as const) {
      const proof = baseProof();
      proof[field] = '   ';
      expect(() => validateJudgmentValueProof(proof)).toThrow(
        `${field} must be a non-empty string`
      );
    }
  });

  it('requires a summary plus a redacted question or digest for continued_without_human', () => {
    const withoutSummary = baseProof();
    withoutSummary.decision.summary = '  ';
    expect(() => validateJudgmentValueProof(withoutSummary)).toThrow(
      'continued_without_human requires decision.summary'
    );

    const withoutQuestion = baseProof();
    withoutQuestion.interruption.question_display_text = null;
    withoutQuestion.interruption.question_digest = '   ';
    expect(() => validateJudgmentValueProof(withoutQuestion)).toThrow(
      'continued_without_human requires a redacted question or digest'
    );

    const digestOnly = baseProof();
    digestOnly.interruption.question_display_text = null;
    expect(validateJudgmentValueProof(digestOnly)).toBe(digestOnly);

    const displayOnly = baseProof();
    displayOnly.interruption.question_digest = null;
    expect(validateJudgmentValueProof(displayOnly)).toBe(displayOnly);
  });

  it('requires human_decision and all option fields for human_required', () => {
    const noDecision = humanRequiredProof();
    noDecision.human_decision = null;
    expect(() => validateJudgmentValueProof(noDecision)).toThrow(
      'human_required requires human_decision'
    );

    for (const field of ['question', 'why_human'] as const) {
      const proof = humanRequiredProof();
      if (!proof.human_decision) throw new Error('fixture must include human_decision');
      proof.human_decision[field] = '  ';
      expect(() => validateJudgmentValueProof(proof)).toThrow(
        `human_decision.${field} must be a non-empty string`
      );
    }

    for (const field of ['id', 'label', 'impact'] as const) {
      const proof = humanRequiredProof();
      if (!proof.human_decision) throw new Error('fixture must include human_decision');
      proof.human_decision.options[0]![field] = '  ';
      expect(() => validateJudgmentValueProof(proof)).toThrow(
        `human_decision.options[].${field} must be a non-empty string`
      );
    }

    const noOptions = humanRequiredProof();
    if (!noOptions.human_decision) throw new Error('fixture must include human_decision');
    noOptions.human_decision.options = [];
    expect(validateJudgmentValueProof(noOptions)).toBe(noOptions);
  });

  it('requires an outcome summary and at least one verified evidence for outcome_verified', () => {
    const withoutSummary = baseProof();
    withoutSummary.outcome.summary = '   ';
    expect(() => validateJudgmentValueProof(withoutSummary)).toThrow(
      'outcome_verified requires outcome.summary'
    );

    const unverifiedOnly = baseProof();
    unverifiedOnly.outcome.evidence_refs = [{
      kind: 'tool_event',
      ref: 'tool://1',
      status: 'unconfirmed'
    }];
    expect(() => validateJudgmentValueProof(unverifiedOnly)).toThrow(
      'outcome_verified requires verified evidence'
    );

    const noEvidence = baseProof();
    noEvidence.outcome.evidence_refs = [];
    expect(() => validateJudgmentValueProof(noEvidence)).toThrow(
      'outcome_verified requires verified evidence'
    );

    const mixedEvidence = baseProof();
    mixedEvidence.outcome.evidence_refs.push({
      kind: 'artifact',
      ref: 'artifact://1',
      status: 'unconfirmed'
    });
    expect(validateJudgmentValueProof(mixedEvidence)).toBe(mixedEvidence);
  });

  it('allows unverified outcomes without summaries or evidence', () => {
    const proof = baseProof();
    proof.outcome = { status: 'unconfirmed', summary: null, evidence_refs: [] };
    expect(validateJudgmentValueProof(proof)).toBe(proof);
  });

  it('validates every basis layer and rejects unknown layers', () => {
    const layers: JudgmentValueProofBasisLayer[] = [
      'philosophy',
      'objective',
      'world_model',
      'method',
      'constraint',
      'other'
    ];
    for (const layer of layers) {
      const proof = baseProof();
      proof.decision.basis[0]!.layer = layer;
      expect(validateJudgmentValueProof(proof)).toBe(proof);
    }

    const unknown = baseProof();
    unknown.decision.basis[0]!.layer = 'mood' as never;
    expect(() => validateJudgmentValueProof(unknown)).toThrow(
      'unsupported decision.basis[].layer: mood'
    );
  });

  it('accepts local_graph sources with matching ids and every entity type', () => {
    for (const entityType of ['person', 'org', 'project', 'decision'] as const) {
      const proof = baseProof();
      proof.decision.basis = [{
        entity_id: `entity-${entityType}`,
        application: '根拠を確認する',
        source: {
          kind: 'local_graph',
          entity_id: `entity-${entityType}`,
          entity_type: entityType,
          version: null,
          digest: null
        }
      }];
      expect(validateJudgmentValueProof(proof)).toBe(proof);
    }
  });

  it('rejects malformed local_graph source fields', () => {
    const wrongKind = baseProof();
    wrongKind.decision.basis[0]!.source = {
      kind: 'external_url',
      entity_id: 'decision-1',
      entity_type: 'decision'
    } as never;
    expect(() => validateJudgmentValueProof(wrongKind)).toThrow(
      'decision.basis[].source.kind must be local_graph'
    );

    const blankEntity = baseProof();
    blankEntity.decision.basis[0]!.source = {
      kind: 'local_graph',
      entity_id: '  ',
      entity_type: 'decision'
    };
    expect(() => validateJudgmentValueProof(blankEntity)).toThrow(
      'decision.basis[].source.entity_id must be a non-empty string'
    );

    const mismatchedEntity = baseProof();
    mismatchedEntity.decision.basis[0]!.source = {
      kind: 'local_graph',
      entity_id: 'other-entity',
      entity_type: 'decision'
    };
    expect(() => validateJudgmentValueProof(mismatchedEntity)).toThrow(
      'decision.basis[].source.entity_id must match entity_id'
    );

    const wrongEntityType = baseProof();
    wrongEntityType.decision.basis[0]!.source = {
      kind: 'local_graph',
      entity_id: 'decision-1',
      entity_type: 'team' as never
    };
    expect(() => validateJudgmentValueProof(wrongEntityType)).toThrow(
      'unsupported decision.basis[].source.entity_type: team'
    );

    for (const field of ['version', 'digest'] as const) {
      const proof = baseProof();
      proof.decision.basis[0]!.source = {
        kind: 'local_graph',
        entity_id: 'decision-1',
        entity_type: 'decision',
        [field]: '  '
      };
      expect(() => validateJudgmentValueProof(proof)).toThrow(
        `decision.basis[].source.${field} must be a non-empty string`
      );
    }
  });

  it('enforces the judgment_kind key pattern and non-empty label', () => {
    const shortest = baseProof();
    shortest.decision.judgment_kind = { key: 'a', label: '判断' };
    expect(validateJudgmentValueProof(shortest)).toBe(shortest);

    const longest = baseProof();
    longest.decision.judgment_kind = { key: 'a'.repeat(64), label: '判断' };
    expect(validateJudgmentValueProof(longest)).toBe(longest);

    for (const key of ['', 'a'.repeat(65), 'Uppercase', 'kebab-case', 'with space']) {
      const proof = baseProof();
      proof.decision.judgment_kind = { key, label: '判断' };
      expect(() => validateJudgmentValueProof(proof)).toThrow(
        'decision.judgment_kind.key must be 1-64 lowercase letters, digits or underscores'
      );
    }

    const blankLabel = baseProof();
    blankLabel.decision.judgment_kind = { key: 'ok_key', label: '   ' };
    expect(() => validateJudgmentValueProof(blankLabel)).toThrow(
      'decision.judgment_kind.label must be a non-empty string'
    );
  });

  it('validates inheritance sources and their relationship to prior_learning_reused', () => {
    const blankRef = baseProof();
    blankRef.decision.inheritance = {
      sources: [{ kind: 'judgment', ref: '  ', version: null, label: '前回の判断' }],
      same_conditions: [],
      rechecked_conditions: []
    };
    expect(() => validateJudgmentValueProof(blankRef)).toThrow(
      'decision.inheritance.sources[].ref must be a non-empty string'
    );

    const blankLabel = baseProof();
    blankLabel.decision.inheritance = {
      sources: [{ kind: 'judgment', ref: 'attempt-1', version: null, label: ' ' }],
      same_conditions: [],
      rechecked_conditions: []
    };
    expect(() => validateJudgmentValueProof(blankLabel)).toThrow(
      'decision.inheritance.sources[].label must be a non-empty string'
    );

    const contradiction = baseProof();
    contradiction.decision.prior_learning_reused = false;
    contradiction.decision.inheritance = {
      sources: [{ kind: 'method', ref: 'method-1', version: '1', label: '判断方法' }],
      same_conditions: [],
      rechecked_conditions: []
    };
    expect(() => validateJudgmentValueProof(contradiction)).toThrow(
      'decision.inheritance.sources contradicts prior_learning_reused=false'
    );

    const emptySources = baseProof();
    emptySources.decision.prior_learning_reused = false;
    emptySources.decision.inheritance = {
      sources: [],
      same_conditions: [],
      rechecked_conditions: []
    };
    expect(validateJudgmentValueProof(emptySources)).toBe(emptySources);

    const unconfirmedWithSource = baseProof();
    unconfirmedWithSource.decision.prior_learning_reused = 'unconfirmed';
    unconfirmedWithSource.decision.inheritance = {
      sources: [{ kind: 'decision', ref: 'decision-1', version: null, label: '前回の決定' }],
      same_conditions: [],
      rechecked_conditions: []
    };
    expect(validateJudgmentValueProof(unconfirmedWithSource)).toBe(unconfirmedWithSource);
  });

  it('requires evidence_ref for recorded feedback states but not for none or pending', () => {
    for (const status of ['none', 'pending'] as const) {
      const proof = baseProof();
      proof.feedback = { status, summary: null, evidence_ref: null };
      expect(validateJudgmentValueProof(proof)).toBe(proof);
    }

    for (const status of ['accepted', 'corrected', 'next_time_ask', 'reverted'] as const) {
      const missing = baseProof();
      missing.feedback = { status, summary: null, evidence_ref: null };
      expect(() => validateJudgmentValueProof(missing)).toThrow(
        'recorded feedback requires evidence_ref'
      );

      const present = baseProof();
      present.feedback = {
        status,
        summary: null,
        evidence_ref: { kind: 'human_feedback', ref: 'feedback://1', status: 'verified' }
      };
      expect(validateJudgmentValueProof(present)).toBe(present);
    }
  });
});

describe('placeJudgmentValueProof boundaries', () => {
  it('validates the proof while computing placement', () => {
    const proof = baseProof();
    proof.schema_version = 'broken' as never;
    expect(() => placeJudgmentValueProof(proof)).toThrow(
      'unsupported judgment value proof schema'
    );
  });

  it('shows progress only while continuing and executing, and completion only when continuing and completed', () => {
    const executing = baseProof();
    executing.state = 'executing';
    executing.execution.status = 'executing';
    expect(placeJudgmentValueProof(executing)).toEqual({
      agent_progress: 'show',
      agent_completion: 'silent',
      companion_attention: 'none',
      web_surface: 'review',
      weekly_digest: 'include'
    });

    const completed = baseProof();
    expect(placeJudgmentValueProof(completed)).toEqual({
      agent_progress: 'silent',
      agent_completion: 'show',
      companion_attention: 'none',
      web_surface: 'review',
      weekly_digest: 'include'
    });

    const notApplicableExecuting = plainProof();
    notApplicableExecuting.execution.status = 'executing';
    expect(placeJudgmentValueProof(notApplicableExecuting)).toMatchObject({
      agent_progress: 'silent',
      agent_completion: 'silent',
      weekly_digest: 'exclude'
    });

    const continuedNotStarted = baseProof();
    continuedNotStarted.execution.status = 'not_started';
    expect(placeJudgmentValueProof(continuedNotStarted)).toMatchObject({
      agent_progress: 'silent',
      agent_completion: 'silent'
    });
  });

  it('excludes only the fully ordinary not-applicable proof from the weekly digest and Web review', () => {
    const excluded = plainProof();
    expect(placeJudgmentValueProof(excluded)).toEqual({
      agent_progress: 'silent',
      agent_completion: 'silent',
      companion_attention: 'none',
      web_surface: 'none',
      weekly_digest: 'exclude'
    });

    const continued = plainProof();
    continued.interruption.resolution = 'continued_without_human';
    continued.interruption.question_display_text = '確認せず進めるか';
    continued.decision.summary = '確認せず進める';
    expect(placeJudgmentValueProof(continued)).toMatchObject({
      web_surface: 'review',
      weekly_digest: 'include'
    });

    const feedbackPending = plainProof();
    feedbackPending.feedback = { status: 'pending', summary: null, evidence_ref: null };
    expect(placeJudgmentValueProof(feedbackPending)).toMatchObject({
      web_surface: 'review',
      weekly_digest: 'include',
      companion_attention: 'feedback_requested'
    });

    const stateBlocked = plainProof();
    stateBlocked.state = 'blocked';
    expect(placeJudgmentValueProof(stateBlocked)).toMatchObject({
      web_surface: 'review',
      weekly_digest: 'include',
      companion_attention: 'blocked'
    });

    const outcomeUnconfirmed = plainProof();
    outcomeUnconfirmed.outcome = { status: 'unconfirmed', summary: null, evidence_refs: [] };
    expect(placeJudgmentValueProof(outcomeUnconfirmed)).toMatchObject({
      web_surface: 'review',
      weekly_digest: 'include',
      companion_attention: 'outcome_unconfirmed'
    });
  });

  it('applies companion attention precedence human_decision, blocked, outcome_unconfirmed, feedback_requested', () => {
    const humanWithEverything = humanRequiredProof();
    humanWithEverything.state = 'blocked';
    humanWithEverything.execution.status = 'blocked';
    humanWithEverything.outcome = { status: 'unconfirmed', summary: null, evidence_refs: [] };
    humanWithEverything.feedback = { status: 'pending', summary: null, evidence_ref: null };
    expect(placeJudgmentValueProof(humanWithEverything).companion_attention).toBe('human_decision');

    const blockedWithPending = baseProof();
    blockedWithPending.execution.status = 'blocked';
    blockedWithPending.outcome = { status: 'unconfirmed', summary: null, evidence_refs: [] };
    blockedWithPending.feedback = { status: 'pending', summary: null, evidence_ref: null };
    expect(placeJudgmentValueProof(blockedWithPending).companion_attention).toBe('blocked');

    const blockedStateWithPending = plainProof();
    blockedStateWithPending.state = 'blocked';
    blockedStateWithPending.feedback = { status: 'pending', summary: null, evidence_ref: null };
    expect(placeJudgmentValueProof(blockedStateWithPending).companion_attention).toBe('blocked');

    const unconfirmedWithPending = baseProof();
    unconfirmedWithPending.execution.status = 'completed';
    unconfirmedWithPending.outcome = { status: 'unconfirmed', summary: null, evidence_refs: [] };
    unconfirmedWithPending.feedback = { status: 'pending', summary: null, evidence_ref: null };
    expect(placeJudgmentValueProof(unconfirmedWithPending).companion_attention).toBe(
      'outcome_unconfirmed'
    );

    const unconfirmedNotCompleted = baseProof();
    unconfirmedNotCompleted.execution.status = 'executing';
    unconfirmedNotCompleted.outcome = { status: 'unconfirmed', summary: null, evidence_refs: [] };
    unconfirmedNotCompleted.feedback = { status: 'pending', summary: null, evidence_ref: null };
    expect(placeJudgmentValueProof(unconfirmedNotCompleted).companion_attention).toBe(
      'feedback_requested'
    );
  });
});

describe('renderJudgmentValueProofProgress boundaries', () => {
  it('returns null before reading summaries when placement is silent', () => {
    expect(renderJudgmentValueProofProgress(baseProof())).toBeNull();

    const plain = plainProof();
    plain.decision.summary = null;
    expect(renderJudgmentValueProofProgress(plain)).toBeNull();
  });

  it('trims the decision and execution summaries in the progress line', () => {
    const proof = baseProof();
    proof.state = 'executing';
    proof.execution.status = 'executing';
    proof.decision.summary = '  方針を決める  ';
    proof.execution.summary = '  検証中  ';

    expect(renderJudgmentValueProofProgress(proof)).toBe(
      'Brainbaseが判断を代行：方針を決める。確認で止めず、検証中。'
    );
  });

  it('falls back to the default execution line when the execution summary is null or blank', () => {
    for (const summary of [null, '   ']) {
      const proof = baseProof();
      proof.state = 'executing';
      proof.execution.status = 'executing';
      proof.execution.summary = summary;
      expect(renderJudgmentValueProofProgress(proof)).toBe(
        'Brainbaseが判断を代行：既存の手順に沿って進める。確認で止めず、作業を続行しています。'
      );
    }
  });
});

describe('renderJudgmentValueProofCompletion boundaries', () => {
  it('returns null when completion placement is silent', () => {
    const executing = baseProof();
    executing.execution.status = 'executing';
    expect(renderJudgmentValueProofCompletion(executing)).toBeNull();

    expect(renderJudgmentValueProofCompletion(plainProof())).toBeNull();
  });

  it('renders the full receipt with outcome first and hides source references', () => {
    const proof = baseProof();
    expect(renderJudgmentValueProofCompletion(proof)).toBe([
      'Brainbase判断レシート',
      '結果: 検証が成功した',
      '判断: 既存の手順に沿って進める',
      '仕事への影響: 確認待ちを減らして完了まで進めた',
      '根拠: 重複を増やさない',
      '状態: 成果確認済み',
      '証拠: 検証結果 (確認済み)',
      '修正する場合: 「判断を修正: …」または「次回は確認」と返信'
    ].join('\n'));
    expect(renderJudgmentValueProofCompletion(proof)).not.toContain('decision-1');
    expect(renderJudgmentValueProofCompletion(proof)).not.toContain('readback://1');
  });

  it('falls back through outcome summary, execution summary and the default result', () => {
    const executionFallback = baseProof();
    executionFallback.outcome = { status: 'unconfirmed', summary: '   ', evidence_refs: [] };
    executionFallback.execution.summary = '  検証だけ完了  ';
    const withExecution = renderJudgmentValueProofCompletion(executionFallback);
    expect(withExecution).toContain('結果: 検証だけ完了');
    expect(withExecution).toContain('状態: 結果未確認');
    expect(withExecution).toContain('証拠: 成果証跡なし');

    const defaultFallback = baseProof();
    defaultFallback.outcome = { status: 'not_applicable', summary: null, evidence_refs: [] };
    defaultFallback.execution.summary = '   ';
    const withDefault = renderJudgmentValueProofCompletion(defaultFallback);
    expect(withDefault).toContain('結果: 実行は完了しましたが、結果の要約はありません');
    expect(withDefault).toContain('状態: 成果確認の対象外');
  });

  it('uses fallbacks for work impact, basis and evidence', () => {
    const proof = baseProof();
    proof.decision.work_impact = '   ';
    proof.decision.basis = [];
    proof.outcome = { status: 'unconfirmed', summary: null, evidence_refs: [] };

    const receipt = renderJudgmentValueProofCompletion(proof);
    expect(receipt).toContain('仕事への影響: 確認による中断を避けて作業を継続');
    expect(receipt).toContain('根拠: 適用根拠は未確認');
    expect(receipt).toContain('証拠: 成果証跡なし');
  });

  it('labels every basis layer and trims evidence labels with status', () => {
    const proof = baseProof();
    const entries: Array<[JudgmentValueProofBasisLayer, string]> = [
      ['philosophy', '大切にすること'],
      ['objective', '目的'],
      ['world_model', '現状と見通し'],
      ['method', '判断方法'],
      ['constraint', '守る条件'],
      ['other', 'その他']
    ];
    proof.decision.basis = entries.map(([layer], index) => ({
      entity_id: `basis-${index}`,
      application: `根拠${index + 1}`,
      layer
    }));
    proof.outcome.evidence_refs = [
      { kind: 'canonical_readback', ref: 'readback://1', status: 'verified', label: '  検証結果  ' },
      { kind: 'tool_event', ref: 'tool://1', status: 'unconfirmed', label: '   ' }
    ];

    const receipt = renderJudgmentValueProofCompletion(proof);
    for (const [layer, label] of entries) {
      const index = entries.findIndex(([entry]) => entry === layer);
      expect(receipt).toContain(`[${label}] 根拠${index + 1}`);
    }
    expect(receipt).toContain('証拠: 検証結果 (確認済み) / tool_event (未確認)');
  });

  it('omits the inheritance line without sources and renders one-sided conditions', () => {
    const noSources = baseProof();
    noSources.decision.inheritance = {
      sources: [],
      same_conditions: ['同じ条件'],
      rechecked_conditions: ['確認した条件']
    };
    expect(renderJudgmentValueProofCompletion(noSources)).not.toContain('引き継ぎ:');

    const sameOnly = baseProof();
    sameOnly.decision.inheritance = {
      sources: [
        { kind: 'method', ref: 'method-1', version: null, label: '  方法A  ' },
        { kind: 'decision', ref: 'decision-1', version: null, label: '決定B' }
      ],
      same_conditions: ['条件1', '条件2'],
      rechecked_conditions: []
    };
    expect(renderJudgmentValueProofCompletion(sameOnly)).toContain(
      '引き継ぎ: 方法A / 決定B。今回も同じ: 条件1、条件2'
    );

    const recheckedOnly = baseProof();
    recheckedOnly.decision.inheritance = {
      sources: [{ kind: 'other', ref: 'other-1', version: null, label: '前例' }],
      same_conditions: [],
      rechecked_conditions: ['条件3']
    };
    expect(renderJudgmentValueProofCompletion(recheckedOnly)).toContain(
      '引き継ぎ: 前例。今回だけ確認: 条件3'
    );
  });
});

describe('projectJudgmentValueProofAttention boundaries', () => {
  it('returns null when no companion attention is needed', () => {
    expect(projectJudgmentValueProofAttention(baseProof())).toBeNull();
    expect(projectJudgmentValueProofAttention(plainProof())).toBeNull();
  });

  it('projects human decisions and maps options to suggested actions', () => {
    expect(projectJudgmentValueProofAttention(humanRequiredProof())).toEqual({
      schema_version: 'brainbase-judgment-value-proof-attention-v1',
      intent_id: 'intent-boundary',
      decision_attempt_id: 'decision-boundary',
      kind: 'human_decision',
      title: '人間判断が必要',
      summary: '上限をいくらにするか — 金銭的コミットメントになるため',
      suggested_actions: ['A: 30万円', 'B: 50万円']
    });

    const noOptions = humanRequiredProof();
    if (!noOptions.human_decision) throw new Error('fixture must include human_decision');
    noOptions.human_decision.options = [];
    expect(projectJudgmentValueProofAttention(noOptions)?.suggested_actions).toEqual([]);
  });

  it('projects blocked attention from either blocked state or blocked execution with a trimmed summary', () => {
    const stateBlocked = plainProof();
    stateBlocked.state = 'blocked';
    expect(projectJudgmentValueProofAttention(stateBlocked)).toEqual({
      schema_version: 'brainbase-judgment-value-proof-attention-v1',
      intent_id: 'intent-boundary',
      decision_attempt_id: 'decision-boundary',
      kind: 'blocked',
      title: '作業が停止しています',
      summary: '通常の回答を完了',
      suggested_actions: ['停止理由を確認', '再実行条件を決める']
    });

    const executionBlocked = baseProof();
    executionBlocked.execution = { status: 'blocked', summary: '  APIが停止  ', artifact_refs: [] };
    expect(projectJudgmentValueProofAttention(executionBlocked)).toMatchObject({
      kind: 'blocked',
      summary: 'APIが停止'
    });

    const noSummary = plainProof();
    noSummary.state = 'blocked';
    noSummary.execution = { status: 'blocked', summary: '   ', artifact_refs: [] };
    expect(projectJudgmentValueProofAttention(noSummary)?.summary).toBe(
      '停止理由は未確認です'
    );
  });

  it('projects outcome_unconfirmed only after completed execution and falls back to a default summary', () => {
    const proof = baseProof();
    proof.outcome = { status: 'unconfirmed', summary: null, evidence_refs: [] };
    proof.execution = { status: 'completed', summary: null, artifact_refs: [] };
    expect(projectJudgmentValueProofAttention(proof)).toEqual({
      schema_version: 'brainbase-judgment-value-proof-attention-v1',
      intent_id: 'intent-boundary',
      decision_attempt_id: 'decision-boundary',
      kind: 'outcome_unconfirmed',
      title: '実行結果を確認できていません',
      summary: '実行は完了しました',
      suggested_actions: ['正本を読み戻す', '結果未確認のまま保持']
    });

    const notCompleted = baseProof();
    notCompleted.outcome = { status: 'unconfirmed', summary: null, evidence_refs: [] };
    notCompleted.execution = { status: 'executing', summary: '実行中', artifact_refs: [] };
    expect(projectJudgmentValueProofAttention(notCompleted)).toBeNull();
  });

  it('projects feedback requests with decision summary fallback', () => {
    const proof = plainProof();
    proof.feedback = { status: 'pending', summary: null, evidence_ref: null };
    expect(projectJudgmentValueProofAttention(proof)).toEqual({
      schema_version: 'brainbase-judgment-value-proof-attention-v1',
      intent_id: 'intent-boundary',
      decision_attempt_id: 'decision-boundary',
      kind: 'feedback_requested',
      title: '判断へのフィードバックが必要',
      summary: '判断内容を確認してください',
      suggested_actions: ['正しい', '判断を修正', '次回は確認']
    });

    const withSummary = plainProof();
    withSummary.decision.summary = '  判断を残す  ';
    withSummary.feedback = { status: 'pending', summary: null, evidence_ref: null };
    expect(projectJudgmentValueProofAttention(withSummary)?.summary).toBe('判断を残す');
  });
});

describe('renderJudgmentValueProofWeeklyDigest boundaries', () => {
  it('marks partial coverage and rejects a blank period label', () => {
    expect(() => renderJudgmentValueProofWeeklyDigest({
      period_label: '   ',
      coverage: 'complete',
      proofs: []
    })).toThrow('period_label must be a non-empty string');

    expect(renderJudgmentValueProofWeeklyDigest({
      period_label: '今週',
      coverage: 'partial',
      proofs: []
    }).split('\n')[0]).toBe('今週、Brainbaseが仕事をどう前に進めたか（一部データのみ）');

    expect(renderJudgmentValueProofWeeklyDigest({
      period_label: '今週',
      coverage: 'complete',
      proofs: []
    }).split('\n')[0]).toBe('今週、Brainbaseが仕事をどう前に進めたか');
  });

  it('counts only included proofs and separates corrections from accepted feedback', () => {
    const excluded = plainProof();

    const accepted = baseProof();
    accepted.feedback = {
      status: 'accepted',
      summary: null,
      evidence_ref: { kind: 'human_feedback', ref: 'feedback://1', status: 'verified' }
    };
    const corrected = baseProof();
    corrected.feedback = {
      status: 'corrected',
      summary: null,
      evidence_ref: { kind: 'human_feedback', ref: 'feedback://2', status: 'verified' }
    };
    const reverted = baseProof();
    reverted.feedback = {
      status: 'reverted',
      summary: null,
      evidence_ref: { kind: 'human_feedback', ref: 'feedback://3', status: 'verified' }
    };
    const nextTimeAsk = baseProof();
    nextTimeAsk.feedback = {
      status: 'next_time_ask',
      summary: null,
      evidence_ref: { kind: 'human_feedback', ref: 'feedback://4', status: 'verified' }
    };
    const blocked = baseProof();
    blocked.execution.status = 'blocked';
    const unconfirmed = baseProof();
    unconfirmed.outcome = { status: 'unconfirmed', summary: null, evidence_refs: [] };

    const digest = renderJudgmentValueProofWeeklyDigest({
      period_label: '今週',
      coverage: 'complete',
      proofs: [excluded, accepted, corrected, reverted, nextTimeAsk, blocked, unconfirmed]
    });

    expect(digest).toContain('確認せず続行した判断: 6件');
    expect(digest).toContain('成果確認まで完了: 5件');
    expect(digest).toContain('判断の訂正・取消: 3件');
    expect(digest).toContain('結果未確認: 1件');
    expect(digest).toContain('停止中: 1件');
  });

  it('clamps representative_limit and skips examples without decision or outcome summaries', () => {
    const proofs = [baseProof(), baseProof(), baseProof()];
    proofs.forEach((proof, index) => {
      proof.intent_id = `intent-${index}`;
      proof.decision_attempt_id = `decision-${index}`;
      proof.outcome.summary = `結果${index + 1}`;
    });

    const zeroLimit = renderJudgmentValueProofWeeklyDigest({
      period_label: '今週',
      coverage: 'complete',
      proofs,
      representative_limit: 0
    });
    expect(zeroLimit).not.toContain('代表例');

    const negativeLimit = renderJudgmentValueProofWeeklyDigest({
      period_label: '今週',
      coverage: 'complete',
      proofs,
      representative_limit: -5
    });
    expect(negativeLimit).not.toContain('代表例');

    const flooredLimit = renderJudgmentValueProofWeeklyDigest({
      period_label: '今週',
      coverage: 'complete',
      proofs,
      representative_limit: 1.9
    });
    expect(flooredLimit).toContain('1. 既存の手順に沿って進める\n   → 結果1');
    expect(flooredLimit).not.toContain('→ 結果2');

    const noSummaries = plainProof();
    noSummaries.feedback = { status: 'pending', summary: null, evidence_ref: null };
    expect(renderJudgmentValueProofWeeklyDigest({
      period_label: '今週',
      coverage: 'complete',
      proofs: [noSummaries]
    })).not.toContain('代表例');
  });

  it('uses human judgment and outcome status labels when example summaries are missing', () => {
    const noDecision = baseProof();
    noDecision.interruption = {
      resolution: 'not_applicable',
      question_display_text: null,
      question_digest: null,
      reason_code: null,
      human_reason: null
    };
    noDecision.decision = {
      summary: null,
      work_impact: null,
      basis: [],
      prior_learning_reused: 'unconfirmed'
    };
    noDecision.outcome = { status: 'unconfirmed', summary: '結果は未確認', evidence_refs: [] };

    const noOutcome = baseProof();
    noOutcome.outcome = { status: 'not_applicable', summary: null, evidence_refs: [] };

    const digest = renderJudgmentValueProofWeeklyDigest({
      period_label: '今週',
      coverage: 'complete',
      proofs: [noDecision, noOutcome],
      representative_limit: 2
    });
    expect(digest).toContain('1. 人間判断\n   → 結果は未確認');
    expect(digest).toContain('2. 既存の手順に沿って進める\n   → 成果確認の対象外');
  });
});
