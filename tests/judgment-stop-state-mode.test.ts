import { describe, expect, it } from 'vitest';

import {
  evaluateJudgmentStopStatePolicy,
  JUDGMENT_STOP_STATE_ENV,
  resolveJudgmentStopStateMode,
} from '../src/judgment-state-tools.js';

const ORDINARY_RECEIPT = {
  classification: { risk: 'low', action_kind: 'read', intent: 'answer', domains: [], signals: [] },
  selected_dag_ids: [],
};
const HIGH_RISK_RECEIPT = {
  classification: { risk: 'critical', action_kind: 'write', intent: 'implement', domains: [], signals: [] },
  selected_dag_ids: [],
};
const IMPLICIT_RECORD = {
  schema_version: 'brainbase-stop-state-v1',
  status: 'completed',
  pending_safe_work: false,
  runtime_reason_code: null,
  implicit: true,
};

describe('resolveJudgmentStopStateMode', () => {
  it('uses BRAINBASE_JUDGMENT_STOP_STATE as the env key', () => {
    expect(JUDGMENT_STOP_STATE_ENV).toBe('BRAINBASE_JUDGMENT_STOP_STATE');
  });

  it.each([
    ['implicit_completed', 'implicit_completed'],
    ['  IMPLICIT_COMPLETED\n', 'implicit_completed'],
    ['Implicit_Completed', 'implicit_completed'],
    ['strict', 'strict'],
    ['', 'strict'],
    ['   ', 'strict'],
    ['implicit', 'strict'],
    ['implicit-completed', 'strict'],
  ])('maps %j to %s', (value, expected) => {
    expect(resolveJudgmentStopStateMode({ [JUDGMENT_STOP_STATE_ENV]: value })).toBe(expected);
  });

  it('defaults to strict when the variable is unset', () => {
    expect(resolveJudgmentStopStateMode({})).toBe('strict');
    expect(resolveJudgmentStopStateMode({ [JUDGMENT_STOP_STATE_ENV]: undefined })).toBe('strict');
  });

  it('reads process.env when no env is given', () => {
    const previous = process.env[JUDGMENT_STOP_STATE_ENV];
    try {
      process.env[JUDGMENT_STOP_STATE_ENV] = 'implicit_completed';
      expect(resolveJudgmentStopStateMode()).toBe('implicit_completed');
      delete process.env[JUDGMENT_STOP_STATE_ENV];
      expect(resolveJudgmentStopStateMode()).toBe('strict');
    } finally {
      if (previous === undefined) delete process.env[JUDGMENT_STOP_STATE_ENV];
      else process.env[JUDGMENT_STOP_STATE_ENV] = previous;
    }
  });
});

describe('evaluateJudgmentStopStatePolicy', () => {
  it('returns not_required when the base state is not required', () => {
    expect(evaluateJudgmentStopStatePolicy({
      receipt: HIGH_RISK_RECEIPT,
      baseStateRequired: false,
      hasExplicitStateRecord: false,
      mode: 'implicit_completed',
    })).toEqual({
      mode: 'implicit_completed',
      explicit_required: false,
      reason: 'not_required',
      high_risk_category: null,
      implicit_record: null,
    });
  });

  it('returns already_recorded when an explicit record exists', () => {
    expect(evaluateJudgmentStopStatePolicy({
      receipt: HIGH_RISK_RECEIPT,
      baseStateRequired: true,
      hasExplicitStateRecord: true,
      mode: 'strict',
    })).toEqual({
      mode: 'strict',
      explicit_required: false,
      reason: 'already_recorded',
      high_risk_category: null,
      implicit_record: null,
    });
  });

  it('requires an explicit record in strict mode even for ordinary turns', () => {
    expect(evaluateJudgmentStopStatePolicy({
      receipt: ORDINARY_RECEIPT,
      baseStateRequired: true,
      hasExplicitStateRecord: false,
      mode: 'strict',
    })).toEqual({
      mode: 'strict',
      explicit_required: true,
      reason: 'strict_mode',
      high_risk_category: null,
      implicit_record: null,
    });
  });

  it('defaults to strict when neither mode nor env selects implicit_completed', () => {
    const result = evaluateJudgmentStopStatePolicy({
      receipt: ORDINARY_RECEIPT,
      baseStateRequired: true,
      hasExplicitStateRecord: false,
      env: {},
    });
    expect(result.mode).toBe('strict');
    expect(result.reason).toBe('strict_mode');
    expect(result.explicit_required).toBe(true);
  });

  it('reports the high-risk category in strict mode', () => {
    const result = evaluateJudgmentStopStatePolicy({
      receipt: HIGH_RISK_RECEIPT,
      baseStateRequired: true,
      hasExplicitStateRecord: false,
      mode: 'strict',
    });
    expect(result.reason).toBe('strict_mode');
    expect(result.high_risk_category).toBe('critical_or_external');
  });

  it('requires an explicit record for high-risk turns under implicit_completed', () => {
    expect(evaluateJudgmentStopStatePolicy({
      receipt: { ...HIGH_RISK_RECEIPT, autonomy_decision: 'escalate' },
      baseStateRequired: true,
      hasExplicitStateRecord: false,
      assistantText: '⚠️ 確認が必要[x]',
      mode: 'implicit_completed',
    })).toEqual({
      mode: 'implicit_completed',
      explicit_required: true,
      reason: 'high_risk_turn',
      high_risk_category: 'critical_or_external',
      implicit_record: null,
    });
  });

  it.each([
    [{ classification: { action_kind: 'write', intent: 'design' } }, 'design_or_frame_adoption'],
    [{ classification: { action_kind: 'write', risk: 'high', signals: ['authority_boundary'] } }, 'schema_or_authority_change'],
  ])('treats %j as high risk (%s)', (receipt, category) => {
    const result = evaluateJudgmentStopStatePolicy({
      receipt,
      baseStateRequired: true,
      hasExplicitStateRecord: false,
      mode: 'implicit_completed',
    });
    expect(result.reason).toBe('high_risk_turn');
    expect(result.high_risk_category).toBe(category);
  });

  it.each([
    [{ action_kind: 'write', signals: ['authority_boundary'] }, true],
    [{ action_kind: 'external', signals: ['authority_boundary'] }, true],
    [{ action_kind: 'read', signals: ['authority_boundary'] }, false],
    [{ action_kind: 'write', risk: 'medium', signals: ['authority_boundary'] }, false],
    [{ action_kind: 'write', signals: 'authority_boundary' }, false],
  ])('requires an explicit stop record for a partial authority mutation only (%j)', (classification, required) => {
    const result = evaluateJudgmentStopStatePolicy({
      receipt: { classification },
      baseStateRequired: true,
      hasExplicitStateRecord: false,
      mode: 'implicit_completed',
    });
    expect(result.explicit_required).toBe(required);
    expect(result.implicit_record).toEqual(required ? null : IMPLICIT_RECORD);
  });

  it('requires an explicit record when autonomy escalates', () => {
    expect(evaluateJudgmentStopStatePolicy({
      receipt: { ...ORDINARY_RECEIPT, autonomy_decision: 'escalate' },
      baseStateRequired: true,
      hasExplicitStateRecord: false,
      assistantText: '⚠️ 確認が必要[x]',
      mode: 'implicit_completed',
    })).toEqual({
      mode: 'implicit_completed',
      explicit_required: true,
      reason: 'autonomy_escalate',
      high_risk_category: null,
      implicit_record: null,
    });
  });

  it('requires an explicit record when the reply carries a confirmation marker', () => {
    expect(evaluateJudgmentStopStatePolicy({
      receipt: { ...ORDINARY_RECEIPT, autonomy_decision: 'proceed' },
      baseStateRequired: true,
      hasExplicitStateRecord: false,
      assistantText: '完了しました。\n⚠️ 確認が必要[公開範囲] 外部へ送る前に確認してください。',
      mode: 'implicit_completed',
    })).toEqual({
      mode: 'implicit_completed',
      explicit_required: true,
      reason: 'confirmation_marker',
      high_risk_category: null,
      implicit_record: null,
    });
  });

  it('returns an implicit completed record for ordinary turns', () => {
    expect(evaluateJudgmentStopStatePolicy({
      receipt: ORDINARY_RECEIPT,
      baseStateRequired: true,
      hasExplicitStateRecord: false,
      assistantText: '確認が必要ではありません。完了しました。',
      env: { [JUDGMENT_STOP_STATE_ENV]: ' implicit_completed ' },
    })).toEqual({
      mode: 'implicit_completed',
      explicit_required: false,
      reason: 'implicit_completed',
      high_risk_category: null,
      implicit_record: IMPLICIT_RECORD,
    });
  });

  it.each([
    [null, undefined],
    [undefined, null],
    ['not a receipt', '⚠️ 確認が必要'],
  ])('stamps completed for a non-object receipt %j and text %j', (receipt, assistantText) => {
    const result = evaluateJudgmentStopStatePolicy({
      receipt,
      baseStateRequired: true,
      hasExplicitStateRecord: false,
      assistantText,
      mode: 'implicit_completed',
    });
    expect(result.reason).toBe('implicit_completed');
    expect(result.implicit_record).toEqual(IMPLICIT_RECORD);
  });

  it('prefers the explicit mode over env', () => {
    const result = evaluateJudgmentStopStatePolicy({
      receipt: ORDINARY_RECEIPT,
      baseStateRequired: true,
      hasExplicitStateRecord: false,
      mode: 'strict',
      env: { [JUDGMENT_STOP_STATE_ENV]: 'implicit_completed' },
    });
    expect(result.reason).toBe('strict_mode');
  });

  it('returns a fresh implicit record each time', () => {
    const input = {
      receipt: ORDINARY_RECEIPT,
      baseStateRequired: true,
      hasExplicitStateRecord: false,
      mode: 'implicit_completed' as const,
    };
    const first = evaluateJudgmentStopStatePolicy(input).implicit_record;
    const second = evaluateJudgmentStopStatePolicy(input).implicit_record;
    expect(first).not.toBe(second);
  });
});
