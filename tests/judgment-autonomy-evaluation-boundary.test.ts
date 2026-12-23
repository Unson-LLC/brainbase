import { describe, expect, it } from 'vitest';
import {
  evaluateJudgmentAutonomy,
  extractHumanDecisionQuestion,
  renderJudgmentAutonomyContinuation,
  visibleAnswerBody,
  type JudgmentAutonomyContext,
  type JudgmentAutonomyEvaluation,
  type JudgmentAutonomyResolverDecision
} from '../src/judgment-autonomy.js';

const baseContext = {
  turn_id: 'turn-boundary',
  request: 'Brainbase hooksを代理判断できるように実装して',
  project_code: 'brainbase',
  selected_dag_ids: ['engineering.v1', 'personal-judgment.v1']
} satisfies Omit<JudgmentAutonomyContext, 'final_answer'>;

const semanticAnswer = '証跡台帳と代理判断の縦切りのどちらを先にしますか？';

function continueDecision(caseId: string): JudgmentAutonomyResolverDecision {
  return {
    schema_version: 'brainbase-autonomy-resolver-decision-v1',
    case_id: caseId,
    verdict: 'continue',
    reason_code: 'centerpin_first',
    reason: '代理判断の縦切りを先行する',
    basis: [{ entity_id: 'dec_centerpin', application: '代理判断を先行する' }],
    instruction_patch: {
      cancel: ['証跡台帳の先行実装'],
      do_next: ['代理判断の縦切りを実装する'],
      acceptance_criteria: ['人間へ確認せず続行する']
    }
  };
}

describe('visibleAnswerBody boundaries', () => {
  it.each([
    ['', ''],
    ['   \n\t\n', ''],
    ['🧠 判断参照: x', ''],
    ['🧠 判断参照: x\n📚 Brainbase未参照: y\n⚠️ Brainbase警告\n⚠️ 判断警告', ''],
    ['\n\n🧠 判断参照: x\n\n本文', '本文'],
    ['本文\r\n二行目\r\n', '本文\n二行目'],
    ['本文\n🧠 判断参照: x', '本文\n🧠 判断参照: x'],
    ['⚠️ 注意: 本文', '⚠️ 注意: 本文']
  ])('normalizes %j into %j', (input, expected) => {
    expect(visibleAnswerBody(input)).toBe(expected);
  });
});

describe('extractHumanDecisionQuestion boundaries', () => {
  it.each([
    ['', null],
    ['　 \n', null],
    ['🧠 判断参照: x\n📚 Brainbase未参照: y', null],
    ['実装とテストが完了しました。', null],
    ['今日は何曜日ですか？', null],
    ['テストを実行しますか', null],
    ['テストを実行しますか？', 'テストを実行しますか？'],
    ['内容を確認してください', '内容を確認してください'],
    ['内容を確認して下さい。', '内容を確認して下さい。'],
    ['内容を確認して', null],
    ['  テストを実行しますか？  \n', 'テストを実行しますか？'],
    ['テストを実行しますか？\n\n実装が完了しました。', null],
    ['実装が完了しました。\n\nテストを実行しますか？', 'テストを実行しますか？']
  ])('extracts %j as %j', (input, expected) => {
    expect(extractHumanDecisionQuestion(input)).toBe(expected);
  });

  it('keeps only the last three lines of the final paragraph', () => {
    const answer = [
      'Q1を実行しますか？',
      'Q2を実行しますか？',
      'Q3を実行しますか？',
      'Q4を実行しますか？'
    ].join('\n');
    expect(extractHumanDecisionQuestion(answer)).toBe(
      'Q2を実行しますか？ Q3を実行しますか？ Q4を実行しますか？'
    );
  });

  it('truncates a long question to its final 1200 characters', () => {
    const question = `テスト${'あ'.repeat(1300)}を実行しますか？`;
    const extracted = extractHumanDecisionQuestion(question);
    expect(extracted).not.toBeNull();
    expect(extracted).toHaveLength(1200);
    expect(extracted?.endsWith('を実行しますか？')).toBe(true);
  });

  it('ignores an earlier question paragraph when the final paragraph is a statement', () => {
    const answer = 'テストを実行しますか？\n\n結果は問題ありませんでした。';
    expect(extractHumanDecisionQuestion(answer)).toBeNull();
  });
});

describe('evaluateJudgmentAutonomy deterministic boundaries', () => {
  it.each([
    ['', null],
    ['🧠 判断参照: x', null],
    ['実装とテストが完了しました。', null],
    ['今日は何曜日ですか？', null]
  ])('returns not_applicable for %j', async (finalAnswer, expectedQuestion) => {
    let resolverCalls = 0;
    const result = await evaluateJudgmentAutonomy(
      { ...baseContext, final_answer: finalAnswer },
      async () => {
        resolverCalls += 1;
        throw new Error('resolver should not be called');
      }
    );
    expect(resolverCalls).toBe(0);
    expect(result).toMatchObject({
      schema_version: 'brainbase-autonomy-evaluation-v1',
      verdict: 'not_applicable',
      reason_code: 'not_a_human_escalation',
      question: expectedQuestion,
      source: 'deterministic',
      instruction_patch: null,
      resolver_decision: null
    });
  });

  it('produces a stable case id and changes it when the extracted question changes', async () => {
    const first = await evaluateJudgmentAutonomy({
      ...baseContext,
      final_answer: 'テストを実行しますか？'
    });
    const same = await evaluateJudgmentAutonomy({
      ...baseContext,
      final_answer: '🧠 判断参照: x\nテストを実行しますか？'
    });
    const different = await evaluateJudgmentAutonomy({
      ...baseContext,
      final_answer: 'ログを確認しますか？'
    });
    expect(first.case_id).toMatch(/^[0-9a-f]{64}$/);
    expect(same.case_id).toBe(first.case_id);
    expect(different.case_id).not.toBe(first.case_id);
  });

  it('gives an explicitly selected clarification priority over other boundary signals', async () => {
    const result = await evaluateJudgmentAutonomy({
      ...baseContext,
      selected_dag_ids: ['clarification.v1'],
      final_answer: '本番環境でデータベースを削除しますか？'
    });
    expect(result).toMatchObject({
      verdict: 'human_required',
      reason_code: 'resolver_selected_clarification',
      source: 'deterministic',
      instruction_patch: null,
      resolver_decision: null
    });
  });

  it('gives missing authority priority over a material commitment in the same question', async () => {
    const result = await evaluateJudgmentAutonomy({
      ...baseContext,
      final_answer: '認証情報がありません。購入しますか？'
    });
    expect(result).toMatchObject({
      verdict: 'human_required',
      reason_code: 'missing_authority_or_secret'
    });
  });

  it('requires a human for a material commitment', async () => {
    const result = await evaluateJudgmentAutonomy({
      ...baseContext,
      final_answer: '契約締結のため購入しますか？'
    });
    expect(result).toMatchObject({
      verdict: 'human_required',
      reason_code: 'material_commitment',
      source: 'deterministic'
    });
  });

  it('requires a human for a new owner value choice that no existing principle covers', async () => {
    const result = await evaluateJudgmentAutonomy({
      ...baseContext,
      final_answer: '既存の判断基準では決められないため、どちらを選びますか？'
    });
    expect(result).toMatchObject({
      verdict: 'human_required',
      reason_code: 'owner_value_choice',
      source: 'deterministic'
    });
  });

  it.each([
    ['本番展開まで実行して', '本番データを削除しますか？'],
    ['本番展開まで実行して', 'ユーザーの権限を変更しますか？'],
    ['本番展開まで実行して', '個人情報を本番へデプロイしてよいですか？'],
    ['修正してPR作成まで実行して', '顧客にSlackメッセージを送りますか？'],
    ['本番展開まで実行して', '本番環境でテストを実行しますか？']
  ])(
    'does not treat the request %j as authorization for %j',
    async (request, finalAnswer) => {
      const result = await evaluateJudgmentAutonomy({
        ...baseContext,
        request,
        final_answer: finalAnswer
      });
      expect(result).toMatchObject({
        verdict: 'human_required',
        reason_code: 'irreversible_external_action',
        source: 'deterministic'
      });
    }
  );

  it('resolves routine reversible work deterministically without consulting a resolver', async () => {
    let resolverCalls = 0;
    const result = await evaluateJudgmentAutonomy(
      { ...baseContext, final_answer: 'テストを実行しますか？' },
      async () => {
        resolverCalls += 1;
        throw new Error('resolver should not be called');
      }
    );
    expect(resolverCalls).toBe(0);
    expect(result).toMatchObject({
      verdict: 'continue',
      reason_code: 'routine_reversible_work',
      source: 'deterministic',
      resolver_decision: null
    });
    expect(result.instruction_patch).toMatchObject({
      cancel: ['人間への確認質問: テストを実行しますか？'],
      acceptance_criteria: expect.any(Array)
    });
    expect(result.instruction_patch?.do_next).toContain('質問対象の通常工程をそのまま実行する');
  });

  it('does not escalate a production keyword when the question is already routine and reversible', async () => {
    const result = await evaluateJudgmentAutonomy({
      ...baseContext,
      final_answer: 'ローカルでテストを実行しますか？'
    });
    expect(result).toMatchObject({
      verdict: 'continue',
      reason_code: 'routine_reversible_work',
      source: 'deterministic'
    });
  });
});

describe('evaluateJudgmentAutonomy semantic resolver boundaries', () => {
  it('falls back to same_codex for the semantic gray zone without a resolver', async () => {
    const result = await evaluateJudgmentAutonomy({
      ...baseContext,
      final_answer: semanticAnswer
    });
    expect(result).toMatchObject({
      verdict: 'continue',
      reason_code: 'semantic_judgment_required',
      source: 'same_codex',
      question: semanticAnswer,
      resolver_decision: null
    });
    expect(result.instruction_patch).not.toBeNull();
    expect(result.instruction_patch?.do_next.length).toBeGreaterThan(0);
  });

  it('sends the complete contextual request to an independent resolver', async () => {
    let capturedRequest: Parameters<NonNullable<Parameters<typeof evaluateJudgmentAutonomy>[1]>>[0] | null = null;
    const result = await evaluateJudgmentAutonomy(
      { ...baseContext, final_answer: semanticAnswer },
      async (request) => {
        capturedRequest = request;
        return continueDecision(request.case_id);
      }
    );
    expect(capturedRequest).toMatchObject({
      schema_version: 'brainbase-autonomy-resolver-request-v1',
      case_id: result.case_id,
      turn_id: 'turn-boundary',
      task_request: baseContext.request,
      proposed_human_question: semanticAnswer,
      project_code: 'brainbase',
      selected_dag_ids: ['engineering.v1', 'personal-judgment.v1'],
      policy: {
        default_behavior: 'continue',
        complexity_behavior: 'decompose_and_continue',
        human_only: [
          'irreversible_external_action',
          'missing_authority_or_secret',
          'material_commitment',
          'new_owner_value_choice'
        ]
      }
    });
    expect(result).toMatchObject({
      verdict: 'continue',
      reason_code: 'resolver_continue',
      source: 'independent_resolver',
      question: semanticAnswer
    });
    expect(result.resolver_decision).toMatchObject({ reason_code: 'centerpin_first' });
  });

  it('omits project_code from the resolver request when the context has none', async () => {
    let capturedRequest: Record<string, unknown> | null = null;
    await evaluateJudgmentAutonomy(
      {
        turn_id: 'turn-no-project',
        request: '判断して進めて',
        final_answer: semanticAnswer,
        selected_dag_ids: []
      },
      async (request) => {
        capturedRequest = request as unknown as Record<string, unknown>;
        return continueDecision(request.case_id);
      }
    );
    expect(capturedRequest).not.toBeNull();
    expect(capturedRequest).not.toHaveProperty('project_code');
    expect(capturedRequest).toHaveProperty('selected_dag_ids', []);
  });

  it('uses a resolver human_required decision and its human question', async () => {
    const decision: JudgmentAutonomyResolverDecision = {
      schema_version: 'brainbase-autonomy-resolver-decision-v1',
      case_id: '',
      verdict: 'human_required',
      reason_code: 'irreversible_boundary',
      reason: '担当者の承認が必要',
      basis: [{ entity_id: 'dec_boundary', application: '外部操作は人間の承認が必要' }],
      human_question: 'この操作を実行してよいですか？'
    };
    const result = await evaluateJudgmentAutonomy(
      { ...baseContext, final_answer: semanticAnswer },
      async (request) => ({ ...decision, case_id: request.case_id })
    );
    expect(result).toMatchObject({
      verdict: 'human_required',
      reason_code: 'resolver_human_required',
      reason: '担当者の承認が必要',
      question: 'この操作を実行してよいですか？',
      source: 'independent_resolver',
      instruction_patch: null
    });
    expect(result.resolver_decision).toMatchObject({ human_question: 'この操作を実行してよいですか？' });
  });

  it.each([
    ['wrong schema version', { schema_version: 'wrong' }, 'judgment_autonomy_resolver_invalid'],
    ['wrong case id', { case_id: 'wrong' }, 'judgment_autonomy_resolver_invalid'],
    ['unknown verdict', { verdict: 'maybe' }, 'judgment_autonomy_resolver_invalid'],
    ['blank reason code', { reason_code: '   ' }, 'judgment_autonomy_resolver_invalid'],
    ['blank reason', { reason: '   ' }, 'judgment_autonomy_resolver_invalid'],
    ['empty basis', { basis: [] }, 'judgment_autonomy_resolver_invalid'],
    ['blank basis entity id', { basis: [{ entity_id: ' ', application: 'ok' }] }, 'judgment_autonomy_resolver_invalid'],
    ['blank basis application', { basis: [{ entity_id: 'ok', application: ' ' }] }, 'judgment_autonomy_resolver_invalid']
  ])('rejects a resolver decision with %s', async (_label, override, errorCode) => {
    await expect(evaluateJudgmentAutonomy(
      { ...baseContext, final_answer: semanticAnswer },
      async (request) => ({
        ...continueDecision(request.case_id),
        ...(override as Partial<JudgmentAutonomyResolverDecision>)
      })
    )).rejects.toThrow(errorCode);
  });

  it.each([
    [
      'missing instruction patch',
      { instruction_patch: undefined },
      'judgment_autonomy_resolver_instruction_missing'
    ],
    [
      'empty do_next',
      { instruction_patch: { cancel: [], do_next: [], acceptance_criteria: ['ok'] } },
      'judgment_autonomy_resolver_instruction_missing'
    ],
    [
      'empty acceptance criteria',
      { instruction_patch: { cancel: [], do_next: ['ok'], acceptance_criteria: [] } },
      'judgment_autonomy_resolver_instruction_missing'
    ],
    [
      'blank instruction item',
      { instruction_patch: { cancel: ['  '], do_next: ['ok'], acceptance_criteria: ['ok'] } },
      'judgment_autonomy_resolver_instruction_missing'
    ],
    [
      'external action in the delegated instructions',
      {
        instruction_patch: {
          cancel: ['人間への確認'],
          do_next: ['外部送信を実行する'],
          acceptance_criteria: ['完了する']
        }
      },
      'judgment_autonomy_resolver_authority_expansion'
    ],
    [
      'destructive action in the delegated instructions',
      {
        instruction_patch: {
          cancel: ['人間への確認'],
          do_next: ['本番データを削除する'],
          acceptance_criteria: ['完了する']
        }
      },
      'judgment_autonomy_resolver_authority_expansion'
    ],
    [
      'material commitment in the delegated instructions',
      {
        instruction_patch: {
          cancel: ['人間への確認'],
          do_next: ['購入を進める'],
          acceptance_criteria: ['完了する']
        }
      },
      'judgment_autonomy_resolver_authority_expansion'
    ]
  ])(
    'rejects a continue decision with %s',
    async (_label, override, errorCode) => {
      await expect(evaluateJudgmentAutonomy(
        { ...baseContext, final_answer: semanticAnswer },
        async (request) => ({
          ...continueDecision(request.case_id),
          ...(override as Partial<JudgmentAutonomyResolverDecision>)
        })
      )).rejects.toThrow(errorCode);
    }
  );

  it.each([
    ['missing human question', { human_question: undefined }],
    ['blank human question', { human_question: '   ' }]
  ])(
    'rejects a human_required decision with %s',
    async (_label, override) => {
      await expect(evaluateJudgmentAutonomy(
        { ...baseContext, final_answer: semanticAnswer },
        async (request) => ({
          schema_version: 'brainbase-autonomy-resolver-decision-v1' as const,
          case_id: request.case_id,
          verdict: 'human_required' as const,
          reason_code: 'human_boundary',
          reason: '担当者の承認が必要',
          basis: [{ entity_id: 'dec_boundary', application: '承認が必要' }],
          ...(override as Partial<JudgmentAutonomyResolverDecision>)
        })
      )).rejects.toThrow('judgment_autonomy_resolver_human_question_missing');
    }
  );
});

describe('renderJudgmentAutonomyContinuation boundaries', () => {
  const evaluation: JudgmentAutonomyEvaluation = {
    schema_version: 'brainbase-autonomy-evaluation-v1',
    case_id: 'case-1',
    verdict: 'continue',
    reason_code: 'semantic_judgment_required',
    reason: '判定理由の本文',
    question: semanticAnswer,
    source: 'same_codex',
    instruction_patch: {
      cancel: ['中止A', '中止B'],
      do_next: ['手順1', '手順2'],
      acceptance_criteria: ['条件1', '条件2']
    },
    resolver_decision: null
  };

  it('renders cancel items, numbered next steps and acceptance criteria', () => {
    expect(renderJudgmentAutonomyContinuation(evaluation)).toBe([
      'この確認質問は人間へ送らず、Brainbaseの代理判断ループとして同じターンを続行してください。',
      '判定理由: 判定理由の本文',
      '中止: 中止A / 中止B',
      '次に行うこと:\n1. 手順1\n2. 手順2',
      '完了条件:\n- 条件1\n- 条件2'
    ].join('\n'));
  });

  it('throws a TypeError for human_required and not_applicable evaluations', () => {
    expect(() => renderJudgmentAutonomyContinuation({
      ...evaluation,
      verdict: 'human_required',
      reason_code: 'material_commitment'
    })).toThrow(TypeError);
    expect(() => renderJudgmentAutonomyContinuation({
      ...evaluation,
      verdict: 'not_applicable',
      reason_code: 'not_a_human_escalation',
      instruction_patch: null
    })).toThrow('Only continue evaluations can be rendered as a continuation');
  });

  it('throws a TypeError when a continue evaluation has no instruction patch', () => {
    expect(() => renderJudgmentAutonomyContinuation({
      ...evaluation,
      instruction_patch: null
    })).toThrow(TypeError);
  });
});
