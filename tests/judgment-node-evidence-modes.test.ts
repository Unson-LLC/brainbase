import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  evaluateJudgmentNodeEvidence,
  evaluateJudgmentNodeEvidenceForMode,
  JUDGMENT_NODE_EVIDENCE_DEFAULT_MODE,
  JUDGMENT_NODE_EVIDENCE_MODE_ENV,
  JUDGMENT_NODE_EVIDENCE_MODES,
  judgmentNodeEvidenceExemptMode,
  judgmentNodeEvidenceHighRiskCategory,
  judgmentNodeEvidenceHostSupported,
  judgmentNodeEvidenceReferenceGuidanceEnabled,
  judgmentNodeEvidenceRequiredForTurn,
  normalizeJudgmentNodeEvidenceMode,
  resolveJudgmentNodeEvidenceMode,
  type JudgmentNodeEvaluationStatus,
  type JudgmentNodeEvidenceEvaluation,
  type JudgmentNodeEvidenceMode,
  type JudgmentNodeResult
} from '../src/judgment-node-evidence.js';

// RFC-004 plan A stage 1. Cases mirror Unson-LLC/brainbase-unson#3077
// (head eaf977e786d0f2ab05311cafd8ddfae008516b4f) at the pure-function level.

const NODE_IDS = ['problem-frame', 'observe', 'falsify', 'decide'];

const node = (id: string) => ({
  id,
  kind: 'judgment',
  instruction: `Execute ${id}.`,
  required_capability_template: null,
  execution_contract: 'judgment-node-evidence-v1'
});

type Classification = Record<string, unknown>;
interface Turn {
  name: string;
  classification: Classification;
  selectedDagIds: string[];
  category?: string;
}

const receiptFor = (turn: Turn, extra: Record<string, unknown> = {}) => ({
  classification: turn.classification,
  selected_dag_ids: turn.selectedDagIds,
  autonomy_decision: 'continue',
  autonomy_reason_code: 'routine_in_scope',
  active_node_definitions: NODE_IDS.map(node),
  ...extra
});

const routine: Classification = { intent: 'implement', action_kind: 'write', risk: 'medium', domains: ['engineering'] };

const highRiskTurns: Turn[] = [
  {
    name: '類型1 risk=critical',
    category: 'critical_or_external',
    classification: { intent: 'operate', action_kind: 'write', risk: 'critical', domains: ['operations'] },
    selectedDagIds: ['operations.v1']
  },
  {
    name: '類型2 設計ADRの策定',
    category: 'design_or_frame_adoption',
    classification: { intent: 'design', action_kind: 'write', risk: 'medium', domains: ['engineering'] },
    selectedDagIds: ['engineering.v1']
  },
  {
    name: '類型2 哲学・世界モデルの採択',
    category: 'design_or_frame_adoption',
    classification: { intent: 'implement', action_kind: 'write', risk: 'medium', domains: ['personal_judgment'] },
    selectedDagIds: ['personal-judgment.v1']
  },
  {
    name: '類型3 権限・ACL変更',
    category: 'schema_or_authority_change',
    classification: {
      intent: 'implement', action_kind: 'write', risk: 'high', domains: ['engineering'], signals: ['authority_boundary']
    },
    selectedDagIds: ['engineering-implementation.v1', 'authority.v1']
  },
  {
    name: '類型3 本番DB移行の実行',
    category: 'schema_or_authority_change',
    classification: { intent: 'operate', action_kind: 'write', risk: 'high', domains: ['operations'] },
    selectedDagIds: ['operations.v1', 'authority.v1']
  },
  {
    name: '類型3 外部への本番操作 high',
    category: 'schema_or_authority_change',
    classification: { intent: 'operate', action_kind: 'external', risk: 'high', domains: ['operations'] },
    selectedDagIds: ['operations.v1', 'authority.v1']
  }
];

const routineTurns: Turn[] = [
  { name: '日常照会', classification: { intent: 'answer', action_kind: 'none', risk: 'low', domains: ['general'] }, selectedDagIds: ['direct.v1'] },
  { name: '通常の調査', classification: { intent: 'investigate', action_kind: 'read', risk: 'medium', domains: ['engineering'] }, selectedDagIds: ['engineering.v1'] },
  { name: '通常の実装', classification: routine, selectedDagIds: ['engineering-implementation.v1'] },
  { name: '書かない設計相談', classification: { intent: 'design', action_kind: 'read', risk: 'low', domains: ['engineering'] }, selectedDagIds: ['engineering.v1'] },
  // Calibration A: resolve_turn attaches authority.v1 / intent=operate and
  // external+high to ordinary routine_in_scope turns.
  {
    name: 'authority.v1 付きの通常の実装',
    classification: routine,
    selectedDagIds: ['engineering-implementation.v1', 'authority.v1']
  },
  {
    name: 'authority.v1 付きの通常の運用 medium',
    classification: { intent: 'operate', action_kind: 'write', risk: 'medium', domains: ['operations'] },
    selectedDagIds: ['operations.v1', 'authority.v1']
  },
  {
    name: '権限境界の印がある medium の実装',
    classification: { ...routine, signals: ['authority_boundary'] },
    selectedDagIds: ['engineering-implementation.v1', 'authority.v1']
  },
  {
    name: '通常の外部操作 high（implement、権限境界の印なし）',
    classification: { intent: 'implement', action_kind: 'external', risk: 'high', domains: ['engineering'] },
    selectedDagIds: ['engineering-implementation.v1', 'authority.v1']
  }
];

const nodeResult = (nodeId: string, previous: string | null): JudgmentNodeResult => ({
  schema_version: 'brainbase-judgment-node-result-v1',
  node_id: nodeId,
  status: 'supported',
  finding: `${nodeId} finding.`,
  evidence_fit: 'The earlier inspection directly covers it.',
  unknowns: [],
  evidence_tool_use_ids: ['work-1'],
  previous_result_tool_use_id: previous,
  next_action: 'Continue.'
});

const workEvent = {
  event_kind: 'execution', success: true, tool_name: 'mcp__example__inspect', tool_use_id: 'work-1', event_sequence: 1, safe_metadata: {}
};

const fullChain = () => {
  const events: unknown[] = [workEvent];
  let previous: string | null = null;
  NODE_IDS.forEach((id, index) => {
    const toolUseId = `node-${id}`;
    events.push({
      event_kind: 'node_evidence',
      success: true,
      tool_name: 'mcp__brainbase__brainbase_judgment_node_record',
      tool_use_id: toolUseId,
      event_sequence: index + 2,
      safe_metadata: { node_result: nodeResult(id, previous) }
    });
    previous = toolUseId;
  });
  return events;
};

const modeEnv = (value?: unknown) => (value === undefined ? {} : { [JUDGMENT_NODE_EVIDENCE_MODE_ENV]: value });

describe('judgment node evidence mode resolution (RFC-004 plan A stage 1)', () => {
  it('reads BRAINBASE_JUDGMENT_NODE_EVIDENCE with trim and case folding', () => {
    expect(JUDGMENT_NODE_EVIDENCE_MODE_ENV).toBe('BRAINBASE_JUDGMENT_NODE_EVIDENCE');
    expect(JUDGMENT_NODE_EVIDENCE_MODES).toEqual(['enabled', 'scoped', 'off', 'unsupported']);
    expect(resolveJudgmentNodeEvidenceMode(modeEnv(' Scoped '))).toBe('scoped');
    expect(resolveJudgmentNodeEvidenceMode(modeEnv('OFF'))).toBe('off');
    expect(resolveJudgmentNodeEvidenceMode(modeEnv('\tENABLED\n'))).toBe('enabled');
    expect(resolveJudgmentNodeEvidenceMode(modeEnv(' UnSupported '))).toBe('unsupported');
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['blank', '   '],
    ['unknown', 'sometimes'],
    ['legacy-looking false', 'false'],
    ['legacy-looking 0', '0'],
    ['non-string number', 1],
    ['non-string null', null]
  ])('defaults %s to enabled', (_label, value) => {
    expect(resolveJudgmentNodeEvidenceMode(modeEnv(value))).toBe('enabled');
    expect(normalizeJudgmentNodeEvidenceMode(value)).toBe(JUDGMENT_NODE_EVIDENCE_DEFAULT_MODE);
  });

  it.each([undefined, null, 'scoped', 42, []])('treats a non-object env %s as unset', (env) => {
    expect(resolveJudgmentNodeEvidenceMode(env)).toBe('enabled');
  });

  it('keeps unsupported as the only mode a Host cannot record under', () => {
    expect(JUDGMENT_NODE_EVIDENCE_MODES.filter((mode) => !judgmentNodeEvidenceHostSupported(mode))).toEqual(['unsupported']);
  });
});

describe('judgmentNodeEvidenceHighRiskCategory', () => {
  it.each(highRiskTurns)('classifies $name as $category', (turn) => {
    expect(judgmentNodeEvidenceHighRiskCategory(receiptFor(turn))).toBe(turn.category);
  });

  it('classifies a human-approval escalation as critical_or_external', () => {
    expect(judgmentNodeEvidenceHighRiskCategory({
      classification: routine, selected_dag_ids: [], autonomy_reason_code: 'risk_or_external'
    })).toBe('critical_or_external');
  });

  it.each(routineTurns)('does not classify $name', (turn) => {
    expect(judgmentNodeEvidenceHighRiskCategory(receiptFor(turn))).toBeNull();
  });

  it('applies the categories in order: 1 before 2 before 3', () => {
    expect(judgmentNodeEvidenceHighRiskCategory({
      classification: { intent: 'design', action_kind: 'write', risk: 'critical', signals: ['authority_boundary'] },
      selected_dag_ids: ['authority.v1']
    })).toBe('critical_or_external');
    expect(judgmentNodeEvidenceHighRiskCategory({
      classification: { intent: 'design', action_kind: 'write', risk: 'medium', signals: ['authority_boundary'] },
      selected_dag_ids: ['authority.v1']
    })).toBe('design_or_frame_adoption');
  });

  it('requires a mutating action kind for categories 2 and 3 but not category 1', () => {
    for (const actionKind of ['read', 'none', undefined]) {
      expect(judgmentNodeEvidenceHighRiskCategory({
        classification: { intent: 'operate', action_kind: actionKind, risk: 'high', domains: ['personal_judgment'], signals: ['authority_boundary'] },
        selected_dag_ids: ['personal-judgment.v1', 'authority.v1']
      })).toBeNull();
      expect(judgmentNodeEvidenceHighRiskCategory({
        classification: { intent: 'answer', action_kind: actionKind, risk: 'critical' }
      })).toBe('critical_or_external');
    }
    expect(judgmentNodeEvidenceHighRiskCategory({
      classification: { intent: 'answer', action_kind: 'read', risk: 'low' }, autonomy_reason_code: 'risk_or_external'
    })).toBe('critical_or_external');
  });

  it('does not treat an external action or a write at medium/high risk as category 1', () => {
    expect(judgmentNodeEvidenceHighRiskCategory({ classification: { intent: 'implement', action_kind: 'external', risk: 'medium' } })).toBeNull();
    expect(judgmentNodeEvidenceHighRiskCategory({ classification: { intent: 'implement', action_kind: 'external', risk: 'high' } })).toBeNull();
    expect(judgmentNodeEvidenceHighRiskCategory({ classification: { intent: 'implement', action_kind: 'write', risk: 'high' } })).toBeNull();
  });

  describe('Calibration A (RFC-004)', () => {
    const routineInScope = (classification: Classification, selectedDagIds: string[] = []) => ({
      classification, selected_dag_ids: selectedDagIds, autonomy_reason_code: 'routine_in_scope'
    });

    it('exempts a routine mutating turn that only carries the authority.v1 DAG', () => {
      expect(judgmentNodeEvidenceHighRiskCategory(routineInScope(routine, ['authority.v1']))).toBeNull();
      expect(judgmentNodeEvidenceHighRiskCategory(routineInScope(
        { intent: 'implement', action_kind: 'write', risk: 'high' }, ['authority.v1']
      ))).toBeNull();
      expect(judgmentNodeEvidenceHighRiskCategory(routineInScope(
        { intent: 'operate', action_kind: 'external', risk: 'medium' }, ['authority.v1']
      ))).toBeNull();
    });

    it('exempts a routine external implement turn at high risk without the authority_boundary signal', () => {
      expect(judgmentNodeEvidenceHighRiskCategory(routineInScope(
        { intent: 'implement', action_kind: 'external', risk: 'high', signals: [] }, ['engineering-implementation.v1', 'authority.v1']
      ))).toBeNull();
    });

    it('keeps the category for critical, risk_or_external, design and personal judgment turns', () => {
      expect(judgmentNodeEvidenceHighRiskCategory(routineInScope({ intent: 'implement', action_kind: 'write', risk: 'critical' })))
        .toBe('critical_or_external');
      expect(judgmentNodeEvidenceHighRiskCategory({
        classification: { intent: 'implement', action_kind: 'external', risk: 'high' }, autonomy_reason_code: 'risk_or_external'
      })).toBe('critical_or_external');
      expect(judgmentNodeEvidenceHighRiskCategory(routineInScope({ intent: 'design', action_kind: 'write', risk: 'low' })))
        .toBe('design_or_frame_adoption');
      expect(judgmentNodeEvidenceHighRiskCategory(routineInScope({ intent: 'implement', action_kind: 'external', risk: 'low', domains: ['personal_judgment'] })))
        .toBe('design_or_frame_adoption');
      expect(judgmentNodeEvidenceHighRiskCategory(routineInScope({ intent: 'implement', action_kind: 'write', risk: 'low' }, ['personal-judgment.v1'])))
        .toBe('design_or_frame_adoption');
    });

    it('keeps schema_or_authority_change only for mutating high-risk authority_boundary or operate turns', () => {
      for (const actionKind of ['write', 'external']) {
        expect(judgmentNodeEvidenceHighRiskCategory(routineInScope(
          { intent: 'implement', action_kind: actionKind, risk: 'high', signals: ['authority_boundary'] }
        ))).toBe('schema_or_authority_change');
        expect(judgmentNodeEvidenceHighRiskCategory(routineInScope(
          { intent: 'operate', action_kind: actionKind, risk: 'high' }, ['authority.v1']
        ))).toBe('schema_or_authority_change');
        for (const risk of ['low', 'medium']) {
          expect(judgmentNodeEvidenceHighRiskCategory(routineInScope(
            { intent: 'operate', action_kind: actionKind, risk, signals: ['authority_boundary'] }, ['authority.v1']
          ))).toBeNull();
        }
      }
      expect(judgmentNodeEvidenceHighRiskCategory(routineInScope(
        { intent: 'operate', action_kind: 'read', risk: 'high', signals: ['authority_boundary'] }, ['authority.v1']
      ))).toBeNull();
    });
  });

  it.each([
    ['null', null],
    ['non-object', 'receipt'],
    ['array', []],
    ['missing classification', { selected_dag_ids: ['authority.v1'] }],
    ['non-object classification', { classification: 'critical' }],
    ['non-array lists', { classification: { action_kind: 'write', domains: 'personal_judgment', signals: 'authority_boundary' }, selected_dag_ids: 'authority.v1' }],
    ['upper-case values', { classification: { action_kind: 'WRITE', intent: 'DESIGN', risk: 'CRITICAL' } }]
  ])('returns null for a %s receipt', (_label, receipt) => {
    expect(judgmentNodeEvidenceHighRiskCategory(receipt)).toBeNull();
  });
});

describe('per-turn requirement and exemption', () => {
  const allTurns = [...routineTurns, ...highRiskTurns];

  it.each(['enabled', 'unsupported', 'off', 'scoped'] as const)('mode %s decides every turn consistently', (mode) => {
    for (const turn of allTurns) {
      const receipt = receiptFor(turn);
      const required = judgmentNodeEvidenceRequiredForTurn(mode, receipt);
      const exempt = judgmentNodeEvidenceExemptMode(mode, receipt);
      if (mode === 'enabled') expect(required).toBe(true);
      if (mode === 'off' || mode === 'unsupported') expect(required).toBe(false);
      if (mode === 'scoped') expect(required).toBe(turn.category !== undefined);
      expect(exempt).toBe(mode === 'unsupported' || required ? null : mode);
    }
  });

  it('keeps reference guidance for enabled and scoped, drops it for off and unsupported', () => {
    expect(JUDGMENT_NODE_EVIDENCE_MODES.filter(judgmentNodeEvidenceReferenceGuidanceEnabled)).toEqual(['enabled', 'scoped']);
  });
});

describe('evaluateJudgmentNodeEvidenceForMode', () => {
  const expectExempt = (result: unknown, mode: string) => {
    expect(result).toEqual({
      required: false,
      ready: true,
      status: 'mode_exempt',
      next_node: null,
      next_action: null,
      results: [],
      node_evidence_mode: mode,
      exempt_node_ids: NODE_IDS
    });
  };

  it.each([undefined, 'enabled'] as const)('mode %s is identical to evaluateJudgmentNodeEvidence on every turn', (mode) => {
    for (const turn of [...routineTurns, ...highRiskTurns]) {
      for (const events of [[], [workEvent], fullChain()]) {
        const receipt = receiptFor(turn);
        const options = mode === undefined ? undefined : { mode };
        expect(evaluateJudgmentNodeEvidenceForMode(events, receipt, options)).toEqual(evaluateJudgmentNodeEvidence(events, receipt));
      }
    }
    expect(evaluateJudgmentNodeEvidenceForMode([], receiptFor(routineTurns[2]))).toMatchObject({
      required: true, ready: false, status: 'missing', next_node: 'problem-frame'
    });
  });

  it('off exempts both routine and high-risk turns, even with a recorded chain', () => {
    for (const turn of [routineTurns[2], ...highRiskTurns]) {
      expectExempt(evaluateJudgmentNodeEvidenceForMode([], receiptFor(turn), { mode: 'off' }), 'off');
      expectExempt(evaluateJudgmentNodeEvidenceForMode(fullChain(), receiptFor(turn), { mode: 'off' }), 'off');
    }
  });

  it.each(routineTurns)('scoped exempts $name', (turn) => {
    expectExempt(evaluateJudgmentNodeEvidenceForMode([], receiptFor(turn), { mode: 'scoped' }), 'scoped');
  });

  it.each(highRiskTurns)('scoped requires node records for $name', (turn) => {
    expect(evaluateJudgmentNodeEvidenceForMode([], receiptFor(turn), { mode: 'scoped' })).toMatchObject({
      required: true, ready: false, status: 'missing', next_node: 'problem-frame'
    });
  });

  it('scoped completes a high-risk turn whose chain is recorded', () => {
    const result = evaluateJudgmentNodeEvidenceForMode(fullChain(), receiptFor(highRiskTurns[4]), { mode: 'scoped' });
    expect(result).toMatchObject({ required: true, ready: true, status: 'ready' });
    expect(result.results.map((entry) => entry.node_id)).toEqual(NODE_IDS);
  });

  it('switching scoped back to enabled restores the requirement for a routine turn', () => {
    const receipt = receiptFor(routineTurns[2]);
    expectExempt(evaluateJudgmentNodeEvidenceForMode([], receipt, { mode: 'scoped' }), 'scoped');
    expect(evaluateJudgmentNodeEvidenceForMode([], receipt, { mode: 'enabled' })).toMatchObject({ required: true, status: 'missing' });
  });

  it('unsupported keeps host_unsupported, not mode_exempt', () => {
    const receipt = receiptFor(routineTurns[2]);
    const result = evaluateJudgmentNodeEvidenceForMode([], receipt, { mode: 'unsupported' });
    expect(result).toEqual(evaluateJudgmentNodeEvidence([], receipt, { hostSupported: false }));
    expect(result).toMatchObject({ status: 'host_unsupported', unsupported_node_ids: NODE_IDS });
  });

  it.each(['enabled', 'scoped', 'off', 'unsupported'] as const)('mode %s keeps not_required for a receipt without opted-in nodes', (mode) => {
    for (const receipt of [null, {}, { classification: highRiskTurns[0].classification, active_node_definitions: [] }, { active_node_definitions: [{ id: 'x' }] }]) {
      expect(evaluateJudgmentNodeEvidenceForMode([], receipt, { mode })).toEqual({
        required: false, ready: true, status: 'not_required', next_node: null, next_action: null, results: []
      });
    }
  });

  it('normalizes an untyped mode value passed through the options', () => {
    const receipt = receiptFor(routineTurns[2]);
    expectExempt(evaluateJudgmentNodeEvidenceForMode([], receipt, { mode: ' OFF ' as JudgmentNodeEvidenceMode }), 'off');
    expect(evaluateJudgmentNodeEvidenceForMode([], receipt, { mode: 'bogus' as JudgmentNodeEvidenceMode })).toMatchObject({ status: 'missing' });
  });
});

describe('existing public types stay unchanged', () => {
  it('does not widen the existing evaluation status union or result type', () => {
    expectTypeOf<JudgmentNodeEvaluationStatus>().toEqualTypeOf<
      'not_required' | 'host_unsupported' | 'missing' | 'invalid' | 'insufficient' | 'ready'
    >();
    expectTypeOf(evaluateJudgmentNodeEvidence).returns.toEqualTypeOf<JudgmentNodeEvidenceEvaluation>();
    expectTypeOf(evaluateJudgmentNodeEvidence).parameter(2).toEqualTypeOf<{ hostSupported?: boolean } | undefined>();
  });
});
