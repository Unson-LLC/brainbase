import { describe, it } from 'vitest';
import assert from 'node:assert/strict';

import {
  handleJudgmentValueProofFeedbackToolCall,
  handleJudgmentValueProofToolCall,
  judgmentValueProofFeedbackTools,
  judgmentValueProofTools,
  normalizeJudgmentValueProofFeedbackInput,
  normalizeJudgmentValueProofInput,
} from '../src/judgment-value-proof-tools.js';

function validInput(): Record<string, any> {
  return {
    interruption: { resolution: 'continued_without_human', question_display_text: '既存文書を更新するか、新規文書を作るか', reason_code: 'routine_reversible_work' },
    decision: { summary: '既存SSOTを最小更新する', work_impact: '確認で止めず、PR作成まで進めた', basis: [{ entity_id: 'dec_example', application: '正本が存在する場合は重複する文書を増やさない' }] },
    execution: { summary: '既存文書を更新し、PRを作成した', artifact_refs: [{ kind: 'pull_request', ref: 'github://pull/142', label: 'PR #142' }] },
    outcome: { status: 'outcome_verified', summary: 'PRを読み戻し、テスト成功を確認した', evidence_refs: [{ kind: 'canonical_readback', tool_use_id: 'tool-readback-1', subject_ref: 'github://pull/142', label: 'PR読み戻し' }] },
    human_decision: null,
    feedback_requested: false,
  };
}

function schemaKeywords(schema: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) {
    for (const item of schema) schemaKeywords(item, found);
  } else if (schema && typeof schema === 'object') {
    for (const [key, value] of Object.entries(schema)) {
      found.add(key);
      schemaKeywords(value, found);
    }
  }
  return found;
}

describe('brainbase_judgment_value_proof_record', () => {
  it('publishes one strict out-of-band tool contract', () => {
    assert.equal(judgmentValueProofTools.length, 1);
    assert.equal(judgmentValueProofTools[0].name, 'brainbase_judgment_value_proof_record');
    assert.equal(judgmentValueProofTools[0].inputSchema.additionalProperties, false);
  });

  it('publishes an input schema Codex code-mode can render as a concrete type', () => {
    // Codex code-mode renders allOf/not/if as `unknown`, collapsing the declaration to `args: unknown`.
    const keywords = schemaKeywords(judgmentValueProofTools[0].inputSchema);
    for (const keyword of ['allOf', 'not', 'if']) {
      assert.equal(keywords.has(keyword), false, `inputSchema must not use ${keyword}`);
    }
  });

  it('normalizes a delegated decision without copying raw tool output', async () => {
    const result = await handleJudgmentValueProofToolCall(
      'brainbase_judgment_value_proof_record',
      validInput(),
    );

    assert.equal(result?.status, 'ok');
    assert.deepEqual(result && result.status === 'ok' ? result.data : null, {
      schema_version: 'brainbase-judgment-value-proof-input-v1',
      ...validInput(),
    });
  });

  it('accepts a real human decision only with reason and option impacts', () => {
    const input = validInput();
    input.interruption = { resolution: 'human_required', question_display_text: '契約上限をいくらにするか', reason_code: 'material_commitment' };
    input.decision.summary = null; input.decision.work_impact = null;
    input.execution.summary = null; input.execution.artifact_refs = [];
    input.outcome = { status: 'not_applicable', summary: null, evidence_refs: [] };
    input.human_decision = { question: '契約上限をいくらにするか', why_human: '外部への金銭的コミットメントになるため', options: [{ id: 'A', label: '30万円', impact: '利益率を守れるが受注可能性が下がる' }] };
    assert.equal(normalizeJudgmentValueProofInput(input)?.human_decision?.options[0].id, 'A');
    input.human_decision.options = [];
    assert.equal(normalizeJudgmentValueProofInput(input), null);
  });

  it('rejects delegated decisions when no outcome can apply', async () => {
    const input = validInput();
    input.outcome = { status: 'not_applicable', summary: null, evidence_refs: [] };

    assert.equal(normalizeJudgmentValueProofInput(input), null);
    const result = await handleJudgmentValueProofToolCall('brainbase_judgment_value_proof_record', input);
    assert.equal(result?.status, 'error');
    assert.equal(result && result.status === 'error' ? result.error.code : null, 'judgment_value_proof_invalid');
    assert.deepEqual(result && result.status === 'error' ? result.error.issues : null, [
      'outcome.status not_applicable is allowed only when interruption.resolution is human_required',
    ]);
  });

  it('rejects verified outcomes without evidence and secret-bearing summaries', async () => {
    const withoutEvidence = validInput();
    withoutEvidence.outcome.evidence_refs = [];
    assert.equal(normalizeJudgmentValueProofInput(withoutEvidence), null);

    const secret = validInput();
    secret.decision.summary = 'token=abcdef123456 を使って進める';
    const result = await handleJudgmentValueProofToolCall(
      'brainbase_judgment_value_proof_record',
      secret,
    );
    assert.equal(result?.status, 'error');
    // The secret itself is never echoed back.
    assert.doesNotMatch(JSON.stringify(result), /abcdef123456/u);
    assert.deepEqual(result && result.status === 'error' ? result.error.issues : null, [
      'decision.summary must be null or a non-empty string of at most 500 characters without secrets',
    ]);
  });

  it('rejects an enum value wrapped in an array instead of passing the array through', () => {
    const cases: Array<(input: Record<string, any>) => void> = [
      (input) => { input.interruption.resolution = ['continued_without_human']; },
      (input) => { input.outcome.status = ['outcome_verified']; },
      (input) => { input.decision.basis[0].layer = ['method']; },
      (input) => { input.outcome.evidence_refs[0].kind = ['canonical_readback']; },
      (input) => {
        input.decision.inheritance = {
          sources: [{ kind: ['judgment'], ref: 'decision-earlier', version: null, label: '前回の合成判断' }],
          same_conditions: [],
          rechecked_conditions: [],
        };
      },
    ];
    for (const mutate of cases) {
      const input = validInput();
      mutate(input);
      assert.equal(normalizeJudgmentValueProofInput(input), null, JSON.stringify(input));
    }
    // The same fields as plain strings are still accepted.
    const accepted = validInput();
    accepted.decision.basis[0].layer = 'method';
    assert.equal(normalizeJudgmentValueProofInput(accepted)?.decision.basis[0].layer, 'method');
  });

  it('names what to fix in the shapes callers actually sent, with the whole expected shape', async () => {
    const issuesFor = async (args: Record<string, unknown>) => {
      const result = await handleJudgmentValueProofToolCall('brainbase_judgment_value_proof_record', args);
      assert.equal(result?.status, 'error');
      if (!result || result.status !== 'error') return [];
      assert.deepEqual(Object.keys(result.error.expected_shape as object).sort(), [
        'decision', 'execution', 'feedback_requested', 'human_decision', 'interruption', 'outcome',
      ]);
      assert.match(result.error.message, /call once more/u);
      return result.error.issues ?? [];
    };

    // Flat strings and a turn_ref instead of the nested objects.
    assert.deepEqual(await issuesFor({
      turn_ref: 'a/b',
      interruption: { resolution: 'continued_without_human', question_display_text: '合成の確認ですか？' },
      decision: '合成の判断', outcome: '合成の成果', evidence: '合成の証拠',
    }), [
      'missing top-level fields: execution, feedback_requested',
      'unexpected top-level fields, remove them: turn_ref, evidence',
      'decision must be an object with summary, work_impact, basis',
      'outcome must be an object with status, summary, evidence_refs',
    ]);

    // A stop-state-like call.
    assert.deepEqual(await issuesFor({ status: 'human_decision_required', summary: '合成の要約', evidence: '合成の証拠' }), [
      'missing top-level fields: interruption, decision, execution, outcome, feedback_requested',
      'unexpected top-level fields, remove them: status, summary, evidence',
    ]);

    // A cross-field rule is reported together with another problem, so one retry fixes both.
    const mixed = validInput();
    mixed.execution.summary = 123;
    mixed.outcome = { status: 'not_applicable', summary: null, evidence_refs: [] };
    assert.deepEqual(await issuesFor(mixed), [
      'execution.summary must be null or a non-empty string of at most 500 characters without secrets',
      'outcome.status not_applicable is allowed only when interruption.resolution is human_required',
    ]);

    // Echoed key names stay short and never carry secret-like text.
    const keyIssues = await issuesFor({ ...validInput(), ['token=' + 'x'.repeat(20)]: true, ['k'.repeat(80)]: true });
    assert.deepEqual(keyIssues, [`unexpected top-level fields, remove them: (hidden), ${'k'.repeat(64)}`]);

    // Nested evidence without its label.
    const partial = validInput();
    partial.outcome.evidence_refs = [{ kind: 'tool_event', tool_use_id: 'tool-1', subject_ref: 'github://pull/142' }];
    assert.deepEqual(await issuesFor(partial), ['outcome.evidence_refs[0] is missing: label']);
  });

  it('normalizes omitted/blank nullable fields to null while keeping cross-field invariants fail-closed', () => {
    const omitted = validInput();
    delete omitted.human_decision;
    delete omitted.interruption.reason_code;
    delete omitted.decision.work_impact;
    delete omitted.execution.summary;
    omitted.outcome = { status: 'unconfirmed', evidence_refs: [] };
    omitted.decision.inheritance = { sources: [{ kind: 'judgment', ref: 'decision_prev', label: '前回判断' }], same_conditions: [], rechecked_conditions: [] };
    const norm = normalizeJudgmentValueProofInput(omitted);
    assert.ok(norm);
    assert.equal(norm.human_decision, null);
    assert.equal(norm.interruption.reason_code, null);
    assert.equal(norm.decision.work_impact, null);
    assert.equal(norm.execution.summary, null);
    assert.equal(norm.outcome.summary, null);
    assert.equal(norm.decision.inheritance?.sources[0]?.version, null);

    const blanks = validInput();
    blanks.interruption.reason_code = '   '; blanks.decision.work_impact = ''; blanks.execution.summary = ' '; blanks.outcome = { status: 'unconfirmed', summary: '', evidence_refs: [] };
    const normBlanks = normalizeJudgmentValueProofInput(blanks);
    assert.equal(normBlanks?.interruption.reason_code, null);
    assert.equal(normBlanks?.decision.work_impact, null);
    assert.equal(normBlanks?.execution.summary, null);
    assert.equal(normBlanks?.outcome.summary, null);

    for (const mutate of [
      (x: Record<string, any>) => { delete x.interruption.question_display_text; },
      (x: Record<string, any>) => { x.decision.summary = '   '; },
      (x: Record<string, any>) => { x.outcome.summary = ''; },
      (x: Record<string, any>) => { x.human_decision = ''; },
      (x: Record<string, any>) => { x.interruption.resolution = 'human_required'; delete x.human_decision; },
      (x: Record<string, any>) => { x.interruption.reason_code = 123; },
      (x: Record<string, any>) => { delete x.human_decision; x.extra = true; },
    ]) {
      const bad = validInput(); mutate(bad);
      assert.equal(normalizeJudgmentValueProofInput(bad), null, JSON.stringify(bad));
    }
  });

  it('accepts the inherited experience, layered basis and judgment kind that were actually recorded', () => {
    const input = validInput();
    input.decision.basis[0].layer = 'method';
    input.decision.basis[0].version = '2';
    input.decision.judgment_kind = { key: 'production_release', label: '本番への反映' };
    input.decision.inheritance = {
      sources: [{ kind: 'judgment', ref: 'decision_prev', version: null, label: '前回の本番反映の判断' }],
      same_conditions: ['可逆なHook設定の変更である'],
      rechecked_conditions: ['稼働中のランタイムのSHA'],
    };

    const normalized = normalizeJudgmentValueProofInput(input);
    assert.ok(normalized);
    assert.deepEqual(normalized.decision.basis[0], {
      entity_id: 'dec_example',
      application: '正本が存在する場合は重複する文書を増やさない',
      layer: 'method',
      version: '2',
    });
    assert.deepEqual(normalized.decision.judgment_kind, { key: 'production_release', label: '本番への反映' });
    assert.equal(normalized.decision.inheritance?.sources[0]?.ref, 'decision_prev');
  });

  it('keeps inputs without the new fields unchanged and rejects malformed ones', () => {
    const plain = normalizeJudgmentValueProofInput(validInput());
    assert.ok(plain);
    assert.equal('judgment_kind' in plain.decision, false);
    assert.equal('inheritance' in plain.decision, false);

    const badLayer = validInput();
    badLayer.decision.basis[0].layer = 'mood';
    assert.equal(normalizeJudgmentValueProofInput(badLayer), null);

    const badKind = validInput();
    badKind.decision.judgment_kind = { key: 'Production Release', label: '本番への反映' };
    assert.equal(normalizeJudgmentValueProofInput(badKind), null);

    const badInheritance = validInput();
    badInheritance.decision.inheritance = { sources: [{ kind: 'guess', ref: 'x', version: null, label: 'y' }], same_conditions: [], rechecked_conditions: [] };
    assert.equal(normalizeJudgmentValueProofInput(badInheritance), null);

    const unknownKey = validInput();
    unknownKey.decision.reused = true;
    assert.equal(normalizeJudgmentValueProofInput(unknownKey), null);
  });

  it('does not claim unrelated tools', async () => {
    assert.equal(await handleJudgmentValueProofToolCall('brainbase_projects', {}), null);
  });
});

const TURN_REF = `${'a'.repeat(64)}/${'b'.repeat(64)}`;

function feedbackInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { target_turn_ref: null, status: 'next_time_ask', summary: null, target_layer: null, ...overrides };
}


describe('brainbase_judgment_value_proof_feedback_record', () => {
  it('publishes one strict write tool that Codex code-mode can type', () => {
    assert.equal(judgmentValueProofFeedbackTools.length, 1);
    const [tool] = judgmentValueProofFeedbackTools;
    assert.equal(tool.name, 'brainbase_judgment_value_proof_feedback_record');
    assert.equal(tool.inputSchema.additionalProperties, false);
    const published = judgmentValueProofFeedbackTools.find((entry) => entry.name === tool.name);
    assert.equal(published?.annotations?.readOnlyHint, false);
    for (const keyword of ['allOf', 'not', 'if']) {
      assert.equal(schemaKeywords(tool.inputSchema).has(keyword), false, `inputSchema must not use ${keyword}`);
    }
    // The model must not report a save the Host did not confirm.
    assert.match(tool.description ?? '', /only validates/u);
  });

  it('validates without saving and targets delegation for next_time_ask', async () => {
    const result = await handleJudgmentValueProofFeedbackToolCall(
      'brainbase_judgment_value_proof_feedback_record',
      feedbackInput({ summary: '  本番への反映は\n聞いてほしい  ' }),
    );
    assert.deepEqual(result, {
      status: 'ok',
      data: {
        schema_version: 'brainbase-judgment-value-proof-feedback-input-v1',
        target_turn_ref: null,
        status: 'next_time_ask',
        summary: '本番への反映は 聞いてほしい',
        target_layer: 'delegation',
      },
    });
  });

  it('normalizes omitted/blank nullable feedback fields and enforces status invariants', () => {
    assert.deepEqual(normalizeJudgmentValueProofFeedbackInput({ status: 'accepted' }), {
      schema_version: 'brainbase-judgment-value-proof-feedback-input-v1', target_turn_ref: null, status: 'accepted', summary: null, target_layer: null,
    });
    assert.deepEqual(normalizeJudgmentValueProofFeedbackInput({ status: 'next_time_ask', target_turn_ref: '', summary: '  ', target_layer: '' }), {
      schema_version: 'brainbase-judgment-value-proof-feedback-input-v1', target_turn_ref: null, status: 'next_time_ask', summary: null, target_layer: 'delegation',
    });
    assert.deepEqual(normalizeJudgmentValueProofFeedbackInput({ status: 'reverted', summary: 'マージを戻した' }), {
      schema_version: 'brainbase-judgment-value-proof-feedback-input-v1', target_turn_ref: null, status: 'reverted', summary: 'マージを戻した', target_layer: null,
    });
    assert.equal(normalizeJudgmentValueProofFeedbackInput(feedbackInput({ target_turn_ref: TURN_REF, status: 'corrected', summary: '対象のrepoが違った', target_layer: 'world_model' }))?.target_layer, 'world_model');
    assert.equal(normalizeJudgmentValueProofFeedbackInput(feedbackInput({ target_layer: 'delegation' }))?.target_layer, 'delegation');
  });

  it('rejects inputs the Host store would reject', async () => {
    const invalid = [
      feedbackInput({ target_turn_ref: 'a'.repeat(64) }), feedbackInput({ target_turn_ref: `${'a'.repeat(64)}/../${'b'.repeat(61)}` }),
      feedbackInput({ target_turn_ref: 123 }), feedbackInput({ status: 'approved' }), feedbackInput({ status: ['accepted'] }),
      feedbackInput({ status: 'corrected', summary: '違った', target_layer: ['method'] }),
      feedbackInput({ status: 'corrected', summary: '違った', target_layer: null }), { status: 'corrected', summary: '違った' },
      feedbackInput({ status: 'corrected', summary: null, target_layer: 'method' }), { status: 'corrected', target_layer: 'method' },
      feedbackInput({ status: 'reverted', summary: '   ' }), { status: 'reverted' },
      feedbackInput({ status: 'accepted', target_layer: 'method' }), feedbackInput({ status: 'next_time_ask', target_layer: 'method' }),
      feedbackInput({ target_layer: 'scope' }), feedbackInput({ summary: 'x'.repeat(501) }), feedbackInput({ summary: 'token: abcdefghijklmnop' }),
      feedbackInput({ extra: true }), { status: 'accepted', extra: true }, { target_turn_ref: null, summary: null, target_layer: null },
    ];
    for (const args of invalid) assert.equal(normalizeJudgmentValueProofFeedbackInput(args), null, JSON.stringify(args));
    assert.deepEqual(await handleJudgmentValueProofFeedbackToolCall('brainbase_judgment_value_proof_feedback_record', feedbackInput({ status: 'approved' })), {
      status: 'error', error: { code: 'judgment_value_proof_feedback_invalid', message: 'Judgment value proof feedback does not match brainbase-judgment-value-proof-feedback-input-v1' },
    });
  });

  it('ignores other tool names', async () => {
    assert.equal(await handleJudgmentValueProofFeedbackToolCall('brainbase_judgment_value_proof_record', feedbackInput()), null);
  });
});
