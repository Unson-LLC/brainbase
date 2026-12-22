import { describe, it, expect } from 'vitest';
import {
  assertValidJudgmentDAGComposition,
  createJudgmentDAGCompositionDefinition,
  executeJudgmentDAGComposition,
  JudgmentDAGCompositionError,
  validateJudgmentDAGComposition,
  type JudgmentDAGSubDAGDefinition,
  type JudgmentDAGSubDAGStatus
} from '../src/judgment-dag-composition.js';

function child(id: string, dependencies: string[] = []) {
  return {
    invocation_id: id,
    dag: { id: id + '-dag', version: '1' },
    question: 'Is the evidence sufficient?',
    input_contract: 'input.v1',
    output_contract: 'output.v1',
    required_capabilities: [],
    depends_on: dependencies
  };
}

function composition(...children: JudgmentDAGSubDAGDefinition[]) {
  return {
    composition_id: 'review',
    composition_version: '2',
    scope: { type: 'project' as const, id: 'example' },
    parent_dag: { id: 'review-dag', version: '1' },
    children
  };
}

describe('Judgment DAG composition boundaries', () => {
  it('accepts an empty composition with no execution steps', () => {
    const input = composition();
    assertValidJudgmentDAGComposition(input);
    expect(validateJudgmentDAGComposition(input)).toEqual({
      valid: true,
      composition_id: 'review',
      composition_version: '2',
      execution_order: []
    });
    expect(createJudgmentDAGCompositionDefinition(input)).toEqual(input);
  });

  it('separates canonical definition order from dependency order without mutating input', () => {
    const dependencies = ['source', 'check'];
    const input = composition(child('source'), child('approve', dependencies), child('check'));
    const definition = createJudgmentDAGCompositionDefinition(input);
    assertValidJudgmentDAGComposition(definition);
    expect(validateJudgmentDAGComposition(definition).execution_order).toEqual([
      'check', 'source', 'approve'
    ]);
    expect(definition).toEqual(
      composition(child('approve', ['check', 'source']), child('check'), child('source'))
    );
    expect(Object.isFrozen(definition)).toBe(true);
    expect(Object.isFrozen(definition.children)).toBe(true);
    expect(Object.isFrozen(definition.children[0].depends_on)).toBe(true);
    expect(input.children.map(c => c.invocation_id)).toEqual(['source', 'approve', 'check']);
    expect(dependencies).toEqual(['source', 'check']);
    dependencies.pop();
    expect(definition.children[0].depends_on).toEqual(['check', 'source']);
  });

  describe.each([
    ['validate', validateJudgmentDAGComposition],
    ['assert', assertValidJudgmentDAGComposition],
    ['create', createJudgmentDAGCompositionDefinition]
  ] as const)('%s', (_, check) => {
    it.each([
      {
        scenario: 'duplicate invocation IDs',
        input: composition(child('check'), { ...child('other'), invocation_id: 'check' }),
        error: { code: 'duplicate_invocation', invocation_id: 'check' }
      },
      {
        scenario: 'a missing dependency',
        input: composition(child('check', ['source'])),
        error: { code: 'missing_dependency', invocation_id: 'check', dependency_id: 'source' }
      },
      {
        scenario: 'a dependency cycle',
        input: composition(child('b', ['a']), child('a', ['b'])),
        error: { code: 'cycle', cycle: ['a', 'b'] }
      },
      {
        scenario: 'a status on a child definition',
        input: { ...composition(), children: [{ ...child('check'), status: 'pending' }] },
        error: { code: 'invalid_contract', message: expect.stringContaining('children[0].status') }
      }
    ])('rejects $scenario', ({ input, error }) => {
      expect(() => check(input)).toThrowError(expect.objectContaining({
        ...error,
        constructor: JudgmentDAGCompositionError
      }));
    });
  });

  it('rejects an unsupported execution status as an invalid child result', async () => {
    const step = child('check');
    const input = composition(step);
    const run = executeJudgmentDAGComposition({
      run_id: 'review-1',
      composition: input,
      question: step.question,
      input: {},
      fixed_conditions: {},
      delegation: { scope: input.scope, capabilities: [] },
      problem_snapshot: { snapshot_id: `sha256:${'a'.repeat(64)}`, problem_id: 'review', revision: '1' },
      snapshot_reader: {
        read: ({ reference }) => ({
          status: 'resolved',
          reference_resolution: 'current',
          reference,
          snapshot: {
            snapshot_version: 'judgment-problem-snapshot.v1',
            problem_id: reference.problem_id,
            revision: reference.revision
          }
        })
      },
      dag_resolver: {
        resolve: ({ dag }) => ({
          dag, input_contract: step.input_contract, output_contract: step.output_contract
        })
      },
      contract_validator: { validate: () => undefined },
      port: {
        execute: () => ({
          status: 'pending' as JudgmentDAGSubDAGStatus,
          input_contract: step.input_contract,
          output_contract: step.output_contract,
          run_reference: null,
          conclusion: null,
          evidence: [],
          applicability: null,
          uncertainty: null
        })
      }
    });
    await expect(run).rejects.toBeInstanceOf(JudgmentDAGCompositionError);
    await expect(run).rejects.toMatchObject({ code: 'invalid_child_result', invocation_id: 'check' });
  });
});
