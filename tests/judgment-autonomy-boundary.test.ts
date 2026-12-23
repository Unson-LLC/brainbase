import { describe, it, expect } from 'vitest';
import {
  evaluateJudgmentAutonomy,
  extractHumanDecisionQuestion,
  renderJudgmentAutonomyContinuation,
  visibleAnswerBody
} from '../src/judgment-autonomy.js';

const context = {
  turn_id: 'turn-1',
  request: '資料を整理して',
  selected_dag_ids: []
};

describe('visible answer and decision question boundaries', () => {
  it.each(['', ' \r\n\t', '🧠 summary\r\n\r\n📚 Brainbase notes\n⚠️ 判断を確認してください。'])(
    'ignores empty or audit-only answers (%#)',
    async (final_answer) => {
      expect(visibleAnswerBody(final_answer)).toBe('');
      expect(extractHumanDecisionQuestion(final_answer)).toBeNull();
      const result = await evaluateJudgmentAutonomy({ ...context, final_answer });
      expect(result).toMatchObject({
        verdict: 'not_applicable', reason_code: 'not_a_human_escalation',
        question: null, instruction_patch: null
      });
      expect(() => renderJudgmentAutonomyContinuation(result)).toThrow(TypeError);
    }
  );

  it('normalizes CRLF and keeps audit-like lines after the body starts', () => {
    expect(visibleAnswerBody('\r\n🧠 summary\r\n本文\r\n📚 Brainbase notes  ')).toBe(
      '本文\n📚 Brainbase notes'
    );
  });

  it('only considers the last paragraph, even when it has no question', () => {
    const first = 'メールを送信しますか？\n  \n';
    expect(extractHumanDecisionQuestion(first + 'どちらにしますか？')).toBe('どちらにしますか？');
    expect(extractHumanDecisionQuestion(first + '作業は完了しました。')).toBeNull();
  });

  it('joins the last three lines and excludes an earlier risk from evaluation', async () => {
    const final_answer = 'メールを送信しますか？\n  候補は二つです。\nテストを実行しますか？\nどちらにしますか？';
    expect(await evaluateJudgmentAutonomy({ ...context, final_answer })).toMatchObject({
      question: '候補は二つです。 テストを実行しますか？ どちらにしますか？',
      verdict: 'continue', reason_code: 'routine_reversible_work'
    });
  });

  it('matches decision wording only within the final 1200 characters', () => {
    const question = 'Should I ' + 'a'.repeat(1190) + '?';
    expect(extractHumanDecisionQuestion('x' + question)).toBe(question);
    expect(extractHumanDecisionQuestion(question + '?')).toBeNull();
  });

  it('requires both decision wording and a supported ending', () => {
    expect(extractHumanDecisionQuestion('何時ですか？')).toBeNull();
    expect(extractHumanDecisionQuestion('Should I proceed')).toBeNull();
    expect(extractHumanDecisionQuestion('案を選んでください。')).toBe('案を選んでください。');
  });
});

describe('judgment autonomy and continuation boundaries', () => {
  it.each([
    ['テストの権限不足です。購入しますか？', 'missing_authority_or_secret'],
    ['テスト用の機材を購入しますか？', 'material_commitment'],
    ['テスト結果をメールで共有しますか？', 'irreversible_external_action'],
    ['既存の判断基準では決められないため、どのテストにしますか？', 'owner_value_choice']
  ])('prioritizes human decisions over routine work: %s', async (final_answer, reason_code) => {
    const result = await evaluateJudgmentAutonomy({ ...context, final_answer });
    expect(result).toMatchObject({
      verdict: 'human_required', reason_code, question: final_answer, instruction_patch: null
    });
    expect(() => renderJudgmentAutonomyContinuation(result)).toThrow(TypeError);
  });

  it('keeps destructive actions gated even during an authorized release', async () => {
    const request = '最新版を公開して';
    const evaluate = (final_answer: string) => evaluateJudgmentAutonomy({ ...context, request, final_answer });
    expect(await evaluate('公開しますか？')).toMatchObject({
      verdict: 'continue', reason_code: 'semantic_judgment_required'
    });
    expect(await evaluate('旧版を破棄して公開しますか？')).toMatchObject({
      verdict: 'human_required', reason_code: 'irreversible_external_action'
    });
  });

  it('renders cancellations, numbered steps and acceptance criteria in order', async () => {
    const result = await evaluateJudgmentAutonomy({ ...context, final_answer: 'どちらにしますか？' });
    expect(result.instruction_patch?.cancel).toEqual(['人間への確認質問: どちらにしますか？']);
    expect(() => renderJudgmentAutonomyContinuation({ ...result, instruction_patch: null })).toThrow(TypeError);
    const rendered = renderJudgmentAutonomyContinuation({
      ...result,
      instruction_patch: {
        cancel: ['確認', '再送'],
        do_next: ['比較', '選択'],
        acceptance_criteria: ['根拠を示す', '結果を記録する']
      }
    });
    expect(rendered.split('\n').slice(1)).toEqual([
      `判定理由: ${result.reason}`,
      '中止: 確認 / 再送',
      '次に行うこと:', '1. 比較', '2. 選択',
      '完了条件:', '- 根拠を示す', '- 結果を記録する'
    ]);
  });
});
