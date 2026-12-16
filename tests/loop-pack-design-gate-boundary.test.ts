import { describe, it, expect } from 'vitest';
import { reviewLoopPackDesign } from '../src/loop-pack-design-gate.js';

function requiredSections() {
    return {
        target_business_process: 'Document review',
        purpose: 'Prepare a summary',
        inputs: [{ id: 'document' }],
        role_agent: { id: 'writer' },
        workflow_templates: [{ id: 'summarize' }],
        bindings: [{ id: 'draft', workflow_template_id: 'summarize' }],
        triggers: [{ workflow_binding_id: 'draft', trigger_type: 'manual' }],
        human_gates: [{ id: 'approval', required: true }],
        outputs: [{ id: 'summary' }],
        audit_evidence: ['review log'],
        promotion_candidates: ['summary'],
        learning_candidates: ['feedback'],
        success_metrics: ['accuracy'],
        completion_rubric: [{ id: 'verified' }],
        stop_conditions: ['approved'],
        budget: { max_iterations: 1, max_tokens: 1, max_wall_clock_minutes: 1 },
        judge_seats: [{ role: 'reviewer' }, { role: 'owner' }]
    };
}

function manifest(): Record<string, unknown> {
    return { ...requiredSections(), runner_policy: { direct_runtime_state_mutation: false } };
}

type Review = ReturnType<typeof reviewLoopPackDesign>;

function expectPass(review: Review) {
    expect(review.status).toBe('pass');
    expect(review.issues).toEqual([]);
    expect(review.required_actions).toEqual([]);
    expect(review.rubric.length).toBeGreaterThan(0);
    for (const item of review.rubric) {
        expect(item).toMatchObject({ status: 'pass', issues: [] });
    }
}

function expectFailure(review: Review, rubricId: string, code: string, path: string) {
    expect(review.status).toBe('needs_revision');
    const item = review.rubric.find(({ id }) => id === rubricId);
    expect(item?.status).toBe('fail');
    expect(item?.issues).toContainEqual(expect.objectContaining({ code, path, severity: 'blocker' }));
    expect(review.issues).toEqual(review.rubric.flatMap(entry => entry.issues));
    expect(review.required_actions).toContainEqual(expect.objectContaining({ code, path }));
}

describe('reviewLoopPackDesign required sections', () => {
    it.each(Object.keys(requiredSections()))('reports an omitted %s', key => {
        const input = manifest();
        delete input[key];
        expectFailure(reviewLoopPackDesign(input), 'required_sections', 'missing_required_section', key);
    });

    it.each([
        ['purpose', ' \t\n'],
        ['target_business_process', '   '],
        ['inputs', []],
        ['role_agent', 'writer'],
        ['role_agent', null],
        ['budget', []]
    ] as const)('rejects %s set to %j', (key, value) => {
        expectFailure(reviewLoopPackDesign({ ...manifest(), [key]: value }),
            'required_sections', 'missing_required_section', key);
    });

    it('reports every required section for a primitive input', () => {
        // Exercise the runtime boundary for callers outside TypeScript.
        // @ts-expect-error A string is not a manifest record.
        const review = reviewLoopPackDesign('invalid');
        const missing = review.issues.filter(issue => issue.code === 'missing_required_section');
        expect(missing.map(issue => issue.path).sort()).toEqual(Object.keys(requiredSections()).sort());
        expectFailure(review, 'required_sections', 'missing_required_section', 'purpose');
    });
});

describe('reviewLoopPackDesign budget', () => {
    it('accepts one unit for each limit', () => {
        expectPass(reviewLoopPackDesign(manifest()));
    });

    describe.each(Object.keys(requiredSections().budget))('%s', key => {
        it.each([0, -1, NaN, Infinity])('rejects %s', value => {
            const budget = { ...requiredSections().budget, [key]: value };
            const review = reviewLoopPackDesign({ ...manifest(), budget });
            expectFailure(review, 'gates_and_control', 'missing_budget_or_stop', 'budget');
            expect(review.issues).toHaveLength(1);
        });
    });
});

describe.each(['external_send', 'graph_promotion', 'decision_promotion', 'task_create'])(
    'reviewLoopPackDesign with %s',
    effect => {
        function protectedManifest() {
            return {
                ...manifest(),
                outputs: [{ id: 'summary', side_effect_type: effect, human_gate_ref: 'approval' }],
                human_gates: [{ id: 'approval', required: true, protects: [effect] }]
            };
        }

        it('passes with matching protection and both seats', () => {
            expectPass(reviewLoopPackDesign(protectedManifest()));
        });

        it.each([
            ['owner', 'missing_judge_seat'],
            ['reviewer', 'missing_human_signoff_seat']
        ])('rejects a lone %s even with matching protection', (role, code) => {
            const review = reviewLoopPackDesign({ ...protectedManifest(), judge_seats: [{ role }] });
            expectFailure(review, 'judge_seats', code, 'judge_seats');
            expect(review.issues).toHaveLength(1);
        });

        it('rejects unrelated protection even with both seats', () => {
            const input = protectedManifest();
            input.human_gates[0].protects = ['draft'];
            const review = reviewLoopPackDesign(input);
            expectFailure(review, 'human_gate_protection', 'unsafe_side_effect', 'outputs.summary');
            expect(review.issues).toHaveLength(1);
        });
    }
);
