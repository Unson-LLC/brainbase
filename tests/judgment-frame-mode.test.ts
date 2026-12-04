import { describe, expect, it } from 'vitest';

import {
  evaluateJudgmentFrameRequirement,
  JUDGMENT_FRAME_MODE_ENV,
  resolveJudgmentFrameMode,
} from '../src/judgment-frame.js';

const routine = { classification: { risk: 'low', action_kind: 'read', intent: 'answer' } };
const highRisk = {
  critical_or_external: { classification: { risk: 'critical', action_kind: 'read' } },
  design_or_frame_adoption: { classification: { risk: 'medium', action_kind: 'write', intent: 'design' } },
  schema_or_authority_change: {
    classification: { risk: 'high', action_kind: 'write', intent: 'answer', signals: ['authority_boundary'] },
  },
} as const;

describe('resolveJudgmentFrameMode', () => {
  it('defaults to enabled for unset, empty, and unknown values', () => {
    expect(JUDGMENT_FRAME_MODE_ENV).toBe('BRAINBASE_JUDGMENT_FRAME_MODE');
    expect(resolveJudgmentFrameMode({})).toBe('enabled');
    expect(resolveJudgmentFrameMode({ [JUDGMENT_FRAME_MODE_ENV]: undefined })).toBe('enabled');
    expect(resolveJudgmentFrameMode({ [JUDGMENT_FRAME_MODE_ENV]: '' })).toBe('enabled');
    expect(resolveJudgmentFrameMode({ [JUDGMENT_FRAME_MODE_ENV]: 'sometimes' })).toBe('enabled');
  });

  it('accepts scoped and off, trimmed and case-insensitive', () => {
    expect(resolveJudgmentFrameMode({ [JUDGMENT_FRAME_MODE_ENV]: 'scoped' })).toBe('scoped');
    expect(resolveJudgmentFrameMode({ [JUDGMENT_FRAME_MODE_ENV]: 'SCOPED' })).toBe('scoped');
    expect(resolveJudgmentFrameMode({ [JUDGMENT_FRAME_MODE_ENV]: ' off ' })).toBe('off');
    expect(resolveJudgmentFrameMode({ [JUDGMENT_FRAME_MODE_ENV]: 'enabled' })).toBe('enabled');
  });
});

describe('evaluateJudgmentFrameRequirement', () => {
  it('never requires the frame when the base requirement is false', () => {
    for (const mode of ['enabled', 'scoped', 'off'] as const) {
      expect(evaluateJudgmentFrameRequirement({ receipt: highRisk.critical_or_external, baseRequired: false, mode }))
        .toEqual({ mode, required: false, exempt_reason: null, high_risk_category: null });
    }
  });

  it('keeps the frame required on every turn when enabled (the default)', () => {
    expect(evaluateJudgmentFrameRequirement({ receipt: routine, baseRequired: true, env: {} }))
      .toEqual({ mode: 'enabled', required: true, exempt_reason: null, high_risk_category: null });
    expect(evaluateJudgmentFrameRequirement({ receipt: highRisk.critical_or_external, baseRequired: true, mode: 'enabled' }))
      .toEqual({ mode: 'enabled', required: true, exempt_reason: null, high_risk_category: 'critical_or_external' });
  });

  it('drops the requirement with frame_mode_off when off', () => {
    expect(evaluateJudgmentFrameRequirement({ receipt: highRisk.critical_or_external, baseRequired: true, mode: 'off' }))
      .toEqual({ mode: 'off', required: false, exempt_reason: 'frame_mode_off', high_risk_category: null });
  });

  it('exempts routine turns when scoped', () => {
    expect(evaluateJudgmentFrameRequirement({
      receipt: routine,
      baseRequired: true,
      env: { [JUDGMENT_FRAME_MODE_ENV]: 'scoped' },
    })).toEqual({ mode: 'scoped', required: false, exempt_reason: 'frame_mode_exempt', high_risk_category: null });
    expect(evaluateJudgmentFrameRequirement({ receipt: undefined, baseRequired: true, mode: 'scoped' }).exempt_reason)
      .toBe('frame_mode_exempt');
  });

  it.each(Object.entries(highRisk))('keeps the frame required on %s turns when scoped', (category, receipt) => {
    expect(evaluateJudgmentFrameRequirement({ receipt, baseRequired: true, mode: 'scoped' }))
      .toEqual({ mode: 'scoped', required: true, exempt_reason: null, high_risk_category: category });
  });

  it('prefers an explicit mode over env', () => {
    expect(evaluateJudgmentFrameRequirement({
      receipt: routine,
      baseRequired: true,
      mode: 'enabled',
      env: { [JUDGMENT_FRAME_MODE_ENV]: 'off' },
    }).required).toBe(true);
  });
});
