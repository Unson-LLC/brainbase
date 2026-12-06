import { describe, it } from 'vitest';
import assert from 'node:assert/strict';

import { handleJudgmentStateToolCall, judgmentStateTools } from '../src/judgment-state-tools.js';

const INVALID_ERROR = {
  status: 'error',
  error: {
    code: 'judgment_state_invalid',
    message: 'Judgment state does not match brainbase-stop-state-v1. remaining_work is allowed only with status=pending, pending_safe_work=true, and runtime_reason_code=null; waiting_human must omit remaining_work and use pending_safe_work=false with an allowed reason.',
  },
};

const makeAssessment = (kgOverrides: Record<string, unknown> = {}) => ({
  schema_version: 'brainbase-continuation-assessment-v1' as const,
  kg: {
    required: false, search_tool_use_id: null, answer_tool_use_id: null, question_digest: null,
    status: 'not_required' as const, application: 'not_applicable' as const, reason: '今回の契約では個人KGは不要',
    ...kgOverrides,
  },
  authority: {
    basis: 'request_and_existing_authority' as const, receipt_digest: 'a'.repeat(64),
    scope_summary: '元の依頼と既存承認範囲の実施に限定', evidence_tool_use_ids: ['task-1'],
  },
  remaining_work: { status: 'none' as const, reason: '実作業とreadbackを完了' },
  execution_event_ids: ['exec-1'],
  readback_event_ids: ['read-1'],
});

describe('brainbase_judgment_state_record', () => {
  it('状態toolを公開し、Hostが検証可能な正規化済み状態を返す', async () => {
    assert.equal(judgmentStateTools[0].annotations, undefined);
    assert.match(judgmentStateTools[0].description ?? '', /missing_authority/);
    const runtimeReasonSchema = (judgmentStateTools[0].inputSchema as { properties?: Record<string, { description?: string }> }).properties?.runtime_reason_code;
    assert.match(runtimeReasonSchema?.description ?? '', /required_input_unavailable/);
    assert.match(runtimeReasonSchema?.description ?? '', /missing_authority/);
    assert.match(runtimeReasonSchema?.description ?? '', /outside the Host contract/);
    assert.deepEqual(await handleJudgmentStateToolCall('brainbase_judgment_state_record', {
      status: 'completed', pending_safe_work: false, runtime_reason_code: null,
    }), {
      status: 'ok',
      data: { schema_version: 'brainbase-stop-state-v1', status: 'completed', pending_safe_work: false, runtime_reason_code: null },
    });
  });

  it('runtime_reason_codeの省略・空文字・空白のみ・nullをnullへ正規化し、有効文字列を保持し、不正型を拒否する', async () => {
    const expectedNull = { status: 'ok', data: { schema_version: 'brainbase-stop-state-v1', status: 'completed', pending_safe_work: false, runtime_reason_code: null } };
    for (const input of [
      { status: 'completed', pending_safe_work: false },
      { status: 'completed', pending_safe_work: false, runtime_reason_code: undefined },
      { status: 'completed', pending_safe_work: false, runtime_reason_code: '' },
      { status: 'completed', pending_safe_work: false, runtime_reason_code: '   ' },
      { status: 'completed', pending_safe_work: false, runtime_reason_code: '\t\n ' },
      { status: 'completed', pending_safe_work: false, runtime_reason_code: null },
    ]) {
      assert.deepEqual(await handleJudgmentStateToolCall('brainbase_judgment_state_record', input), expectedNull);
    }
    for (const reason of ['missing_authority', 'needs_human', 'blocked']) {
      assert.deepEqual(await handleJudgmentStateToolCall('brainbase_judgment_state_record', {
        status: 'waiting_human', pending_safe_work: false, runtime_reason_code: reason,
      }), {
        status: 'ok',
        data: { schema_version: 'brainbase-stop-state-v1', status: 'waiting_human', pending_safe_work: false, runtime_reason_code: reason },
      });
    }
    for (const bad of [123, false, [], {}]) {
      assert.deepEqual(await handleJudgmentStateToolCall('brainbase_judgment_state_record', {
        status: 'completed', pending_safe_work: false, runtime_reason_code: bad,
      }), INVALID_ERROR);
    }
  });

  it('completedでもcontinuation_assessmentを検証し、kg nullable 3項目の正規化と不正値拒否を行う', async () => {
    const baseState = { status: 'completed' as const, pending_safe_work: false, runtime_reason_code: null };
    const assessment = makeAssessment();
    const expectedOk = { status: 'ok', data: { schema_version: 'brainbase-stop-state-v1', ...baseState, continuation_assessment: assessment } };

    assert.deepEqual(await handleJudgmentStateToolCall('brainbase_judgment_state_record', { ...baseState, continuation_assessment: assessment }), expectedOk);
    assert.deepEqual(await handleJudgmentStateToolCall('brainbase_judgment_state_record', { ...baseState, continuation_assessment: JSON.stringify(assessment) }), expectedOk);

    // kg の nullable 3項目は省略・undefined・""・"   "・null のすべてが null へ正規化される（object / JSON文字列とも）
    const omittedKg = structuredClone(assessment) as { kg: Record<string, unknown> } & Record<string, unknown>;
    delete omittedKg.kg.search_tool_use_id;
    delete omittedKg.kg.answer_tool_use_id;
    delete omittedKg.kg.question_digest;
    for (const candidate of [
      omittedKg,
      makeAssessment({ search_tool_use_id: undefined, answer_tool_use_id: undefined, question_digest: undefined }),
      makeAssessment({ search_tool_use_id: '', answer_tool_use_id: '   ', question_digest: '\t ' }),
      JSON.stringify(omittedKg),
      JSON.stringify(makeAssessment({ search_tool_use_id: '', answer_tool_use_id: '  ', question_digest: '' })),
    ]) {
      assert.deepEqual(await handleJudgmentStateToolCall('brainbase_judgment_state_record', {
        status: 'completed', pending_safe_work: false, continuation_assessment: candidate,
      }), expectedOk);
    }

    // kg の有効文字列は改変されず保持される
    const validKgAssessment = makeAssessment({
      required: true, status: 'resolved', application: 'applied',
      search_tool_use_id: 'tool-search-1', answer_tool_use_id: 'tool-answer-1', question_digest: `sha256:${'b'.repeat(64)}`,
    });
    assert.deepEqual(await handleJudgmentStateToolCall('brainbase_judgment_state_record', {
      ...baseState, continuation_assessment: validKgAssessment,
    }), { status: 'ok', data: { schema_version: 'brainbase-stop-state-v1', ...baseState, continuation_assessment: validKgAssessment } });

    // 不正文字列・不正型・欠落項目・旧basisは fail-closed で拒否
    for (const malformed of ['{not json', '[]', '"text"', JSON.stringify({ ...assessment, extra: true })]) {
      assert.deepEqual(await handleJudgmentStateToolCall('brainbase_judgment_state_record', { ...baseState, continuation_assessment: malformed }), INVALID_ERROR);
    }
    const invalidAssessments = [
      (() => { const x = structuredClone(assessment); delete (x.kg as Record<string, unknown>).reason; return x; })(),
      { ...assessment, authority: { ...assessment.authority, basis: 'resolver_receipt' } },
      (() => { const x = structuredClone(assessment); delete (x.remaining_work as Record<string, unknown>).reason; return x; })(),
      makeAssessment({ search_tool_use_id: 'invalid id with spaces' }),
      makeAssessment({ answer_tool_use_id: 'bad id' }),
      makeAssessment({ question_digest: 'not-a-sha256' }),
      makeAssessment({ search_tool_use_id: 123 }),
      makeAssessment({ answer_tool_use_id: true }),
      makeAssessment({ question_digest: [] }),
      makeAssessment({ question_digest: {} }),
    ];
    for (const invalidAssessment of invalidAssessments) {
      assert.deepEqual(await handleJudgmentStateToolCall('brainbase_judgment_state_record', { ...baseState, continuation_assessment: invalidAssessment }), INVALID_ERROR);
    }
  });

  it('不正な状態や余分な入力を拒否し、他toolは処理しない', async () => {
    assert.equal(await handleJudgmentStateToolCall('other', {}), null);
    assert.equal((await handleJudgmentStateToolCall('brainbase_judgment_state_record', { status: 'completed', pending_safe_work: false, runtime_reason_code: null, extra: true }))?.status, 'error');
    assert.equal((await handleJudgmentStateToolCall('brainbase_judgment_state_record', { status: 'completed', pending_safe_work: true, runtime_reason_code: null }))?.status, 'ok');
  });

  it('pending状態の具体的な残作業を3項目だけ保持し、省略・空文字reasonも正規化する', async () => {
    const schema = judgmentStateTools[0].inputSchema as { required: string[]; properties: Record<string, { properties?: Record<string, unknown>; required?: string[] }> };
    assert.equal(schema.required.includes('remaining_work'), false);
    assert.deepEqual(Object.keys(schema.properties.remaining_work?.properties ?? {}).sort(), ['expected_evidence', 'next_action', 'question']);
    assert.deepEqual(schema.properties.remaining_work?.required, ['question', 'next_action', 'expected_evidence']);

    const remainingWork = {
      question: '終了済みセッションの接続が残っているか',
      next_action: '終了済みセッションと現在の接続一覧を照合する',
      expected_evidence: '残留接続の有無と対応するセッション識別子',
    };
    const expectedPending = { status: 'ok', data: { schema_version: 'brainbase-stop-state-v1', status: 'pending', pending_safe_work: true, runtime_reason_code: null, remaining_work: remainingWork } };
    for (const input of [
      { status: 'pending', pending_safe_work: true, runtime_reason_code: null, remaining_work: remainingWork },
      { status: 'pending', pending_safe_work: true, remaining_work: remainingWork },
      { status: 'pending', pending_safe_work: true, runtime_reason_code: '  ', remaining_work: remainingWork },
    ]) {
      assert.deepEqual(await handleJudgmentStateToolCall('brainbase_judgment_state_record', input), expectedPending);
    }
  });

  it('remaining_workは指定の状態以外、空・長すぎる値、余分な項目を拒否する', async () => {
    const remainingWork = { question: '確認する', next_action: '調査する', expected_evidence: '結果を確認する' };
    for (const state of [
      { status: 'completed', pending_safe_work: false, runtime_reason_code: null },
      { status: 'pending', pending_safe_work: false, runtime_reason_code: null },
      { status: 'pending', pending_safe_work: true, runtime_reason_code: 'needs_human' },
      { status: 'waiting_human', pending_safe_work: false, runtime_reason_code: 'needs_human' },
    ]) {
      assert.equal((await handleJudgmentStateToolCall('brainbase_judgment_state_record', { ...state, remaining_work: remainingWork }))?.status, 'error');
    }
    for (const invalidWork of [
      { ...remainingWork, question: '' }, { ...remainingWork, question: ' ' },
      { ...remainingWork, next_action: 'x'.repeat(1201) }, { ...remainingWork, extra: '拒否される' },
      { question: remainingWork.question, next_action: remainingWork.next_action },
    ]) {
      assert.equal((await handleJudgmentStateToolCall('brainbase_judgment_state_record', { status: 'pending', pending_safe_work: true, runtime_reason_code: null, remaining_work: invalidWork }))?.status, 'error');
    }
  });
});
