import { describe, expect, it } from 'vitest';

import { LOOP_PACK_MANIFEST_VERSION, reviewLoopPackDesign } from '../src/loop-pack-design-gate.js';

function validManifest() {
  return {
    manifest_version: LOOP_PACK_MANIFEST_VERSION,
    pack_id: 'report-pack',
    target_business_process: 'Weekly reporting',
    purpose: 'Share a reviewed report',
    inputs: [{ id: 'report-data' }],
    role_agent: { id: 'report-writer' },
    workflow_templates: [{ id: 'draft-report' }],
    bindings: [{ id: 'report-binding', workflow_template_id: 'draft-report' }],
    triggers: [{ trigger_type: 'schedule', workflow_binding_id: 'report-binding' }],
    required_trigger_classes: ['schedule'],
    human_gates: [{ id: 'approve-send', required: true, protects: ['external_send'] }],
    outputs: [{ id: 'send-report', side_effect_type: 'external_send', human_gate_ref: 'approve-send' }],
    audit_evidence: ['approval-record'],
    promotion_candidates: ['report-template'],
    learning_candidates: ['review-feedback'],
    success_metrics: ['report-delivered'],
    completion_rubric: [{ id: 'report-approved' }],
    stop_conditions: ['report-sent'],
    budget: { max_iterations: 2, max_tokens: 1000, max_wall_clock_minutes: 5 },
    judge_seats: [{ role: 'judge' }, { role: 'human sign-off' }],
    runner_policy: { direct_runtime_state_mutation: false },
  };
}

function blocker(code: string, path: string) {
  return { code, path, severity: 'blocker', message: expect.any(String) };
}

describe('reviewLoopPackDesign', () => {
  it('passes all eight rubric items for a minimal valid manifest', () => {
    const result = reviewLoopPackDesign(validManifest());

    expect(result.status).toBe('pass');
    expect(result.issues).toEqual([]);
    expect(result.required_actions).toEqual([]);
    expect(result.rubric.map(({ id, status }) => [id, status])).toEqual([
      ['required_sections', 'pass'],
      ['workflow_reachability', 'pass'],
      ['trigger_classes', 'pass'],
      ['human_gate_protection', 'pass'],
      ['completion_rubric', 'pass'],
      ['gates_and_control', 'pass'],
      ['judge_seats', 'pass'],
      ['runner_boundary', 'pass'],
    ]);
    expect(result.rubric.find(({ id }) => id === 'required_sections')?.evidence).toHaveLength(17);
  });

  it('hashes manifest content independently of top-level and nested key order', () => {
    const manifest = validManifest();
    const reordered = {
      ...Object.fromEntries(Object.entries(manifest).reverse()),
      budget: { max_wall_clock_minutes: 5, max_tokens: 1000, max_iterations: 2 },
    };
    const { manifest_digest: digest } = reviewLoopPackDesign(manifest);

    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(reviewLoopPackDesign(reordered).manifest_digest).toBe(digest);
    expect(reviewLoopPackDesign({ ...manifest, purpose: 'Archive the report' }).manifest_digest).not.toBe(digest);
  });

  const manifest = validManifest();
  const cases = [
    { code: 'missing_required_section', path: 'purpose', changes: { purpose: undefined } },
    {
      code: 'workflow_without_binding',
      path: 'workflow_templates.draft-report',
      changes: { bindings: [{ id: 'report-binding', workflow_template_id: 'other-template' }] },
    },
    {
      code: 'binding_without_trigger',
      path: 'bindings.report-binding',
      changes: { triggers: [{ trigger_type: 'schedule', workflow_binding_id: 'other-binding' }] },
    },
    { code: 'missing_trigger_class', path: 'triggers', changes: { required_trigger_classes: ['manual'] } },
    {
      code: 'unsafe_side_effect',
      path: 'outputs.send-report',
      changes: { human_gates: [{ ...manifest.human_gates[0], protects: ['task_create'] }] },
    },
    {
      code: 'missing_loop_closure_rubric',
      path: 'completion_rubric',
      changes: { completion_rubric: [] },
      alsoMissingSection: true,
    },
    {
      code: 'missing_stop_conditions',
      path: 'stop_conditions',
      changes: { stop_conditions: [] },
      alsoMissingSection: true,
    },
    ...(['max_iterations', 'max_tokens', 'max_wall_clock_minutes'] as const).map((field) => ({
      code: 'missing_budget_or_stop',
      path: 'budget',
      changes: { budget: { ...manifest.budget, [field]: 0 } },
      detail: field,
    })),
    { code: 'missing_judge_seat', path: 'judge_seats', changes: { judge_seats: [{ role: 'human sign-off' }] } },
    { code: 'missing_human_signoff_seat', path: 'judge_seats', changes: { judge_seats: [{ role: 'judge' }] } },
    {
      code: 'direct_runtime_mutation_not_for_pack_creation',
      path: 'runner_policy.direct_runtime_state_mutation',
      changes: { runner_policy: { direct_runtime_state_mutation: true } },
    },
  ].map((testCase) => ({ detail: testCase.path, alsoMissingSection: false, ...testCase }));

  it.each(cases)('requires revision for $code ($detail)', ({ code, path, changes, alsoMissingSection }) => {
    const result = reviewLoopPackDesign({ ...manifest, ...changes });
    const expectedIssues = [blocker(code, path)];
    if (alsoMissingSection) {
      expectedIssues.unshift(blocker('missing_required_section', path));
    }

    expect(result.status).toBe('needs_revision');
    expect(result.issues).toEqual(expectedIssues);
    expect(result.required_actions).toEqual(
      result.issues.map(({ code, path, message }) => ({ code, path, action: message })),
    );
  });
});
