import { describe, expect, it } from 'vitest';
import {
  JUDGMENT_DAG_ALLOWED_KEYS,
  JUDGMENT_DAG_EDGE_RELATIONS,
  JUDGMENT_DAG_LAYERS,
  JUDGMENT_DAG_NODE_TYPE_TO_LAYER,
  JUDGMENT_DAG_NODE_TYPES,
  JUDGMENT_DAG_RUNNER_TYPES,
  JUDGMENT_DAG_SCOPE_TYPES,
  JudgmentDAGValidationError,
  assertValidJudgmentDAG,
  validateJudgmentDAG
} from '../src/judgment-dag-core.js';
import type {
  JudgmentDAGEdge,
  JudgmentDAGLayer,
  JudgmentDAGNode,
  JudgmentDAGNodeType
} from '../src/judgment-dag-core.js';

const scope = { type: 'project', id: 'project-boundary' } as const;

function node(
  id: string,
  nodeType: JudgmentDAGNodeType,
  options: {
    layer?: JudgmentDAGLayer;
    dependsOn?: readonly string[];
    overrides?: Record<string, unknown>;
  } = {}
): Record<string, unknown> {
  return {
    id,
    node_type: nodeType,
    layer: options.layer ?? JUDGMENT_DAG_NODE_TYPE_TO_LAYER[nodeType],
    scope,
    version: '1.0.0',
    description: `${id} description`,
    depends_on: options.dependsOn ?? [],
    input_contract: 'boundary.input.v1',
    output_contract: 'boundary.output.v1',
    runner_type: 'deterministic',
    ...options.overrides
  };
}

function dag(
  nodes: readonly unknown[],
  edges: readonly unknown[] = []
): Record<string, unknown> {
  return {
    id: 'boundary-dag',
    version: '2026-12-17.1',
    nodes,
    edges
  };
}

function expectInvalidContract(value: unknown): JudgmentDAGValidationError {
  let caught: unknown;
  try {
    validateJudgmentDAG(value);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(JudgmentDAGValidationError);
  expect(caught).toBeInstanceOf(Error);
  expect((caught as JudgmentDAGValidationError).name).toBe('JudgmentDAGValidationError');
  expect((caught as JudgmentDAGValidationError).code).toBe('invalid_contract');
  expect(typeof (caught as JudgmentDAGValidationError).message).toBe('string');
  return caught as JudgmentDAGValidationError;
}

describe('Judgment DAG node type and layer contract', () => {
  it('maps every supported node type to a supported layer with the documented ontology', () => {
    const expectedMapping: Record<JudgmentDAGNodeType, JudgmentDAGLayer> = {
      observation: 'context',
      judgment: 'judgment',
      decision: 'judgment',
      resource: 'resource',
      execution: 'execution',
      outcome: 'execution',
      evaluation: 'evaluation'
    };

    expect(JUDGMENT_DAG_NODE_TYPES).toEqual([
      'observation',
      'judgment',
      'decision',
      'resource',
      'execution',
      'outcome',
      'evaluation'
    ]);
    expect(JUDGMENT_DAG_LAYERS).toEqual([
      'context',
      'judgment',
      'resource',
      'execution',
      'evaluation'
    ]);
    expect(Object.keys(JUDGMENT_DAG_NODE_TYPE_TO_LAYER).sort()).toEqual(
      [...JUDGMENT_DAG_NODE_TYPES].sort()
    );
    expect(JUDGMENT_DAG_NODE_TYPE_TO_LAYER).toEqual(expectedMapping);

    for (const nodeType of JUDGMENT_DAG_NODE_TYPES) {
      expect(JUDGMENT_DAG_LAYERS).toContain(JUDGMENT_DAG_NODE_TYPE_TO_LAYER[nodeType]);
    }
    expect(JUDGMENT_DAG_NODE_TYPE_TO_LAYER.decision).toBe('judgment');
    expect(JUDGMENT_DAG_NODE_TYPE_TO_LAYER.outcome).toBe('execution');
    expect(JUDGMENT_DAG_NODE_TYPE_TO_LAYER.outcome).not.toBe('evaluation');
    expect(new Set(Object.values(JUDGMENT_DAG_NODE_TYPE_TO_LAYER))).toEqual(
      new Set(JUDGMENT_DAG_LAYERS)
    );
  });

  it('lists the supported edge relations and freezes contract constants', () => {
    expect(JUDGMENT_DAG_EDGE_RELATIONS).toEqual([
      'depends_on',
      'supports',
      'contradicts',
      'gates',
      'supersedes',
      'produces',
      'evaluated_by',
      'triggers'
    ]);

    expect(JUDGMENT_DAG_SCOPE_TYPES).toEqual(['personal', 'project', 'organization']);
    expect(JUDGMENT_DAG_RUNNER_TYPES).toEqual([
      'deterministic',
      'agent',
      'human',
      'committee',
      'external'
    ]);

    expect(JUDGMENT_DAG_ALLOWED_KEYS.root).toEqual(['id', 'version', 'nodes', 'edges']);
    expect(JUDGMENT_DAG_ALLOWED_KEYS.node).toContain('node_type');
    expect(JUDGMENT_DAG_ALLOWED_KEYS.node).toContain('layer');
    expect(JUDGMENT_DAG_ALLOWED_KEYS.scope).toEqual(['type', 'id']);
    expect(JUDGMENT_DAG_ALLOWED_KEYS.edge).toEqual(['from', 'to', 'relation']);

    for (const values of [
      JUDGMENT_DAG_NODE_TYPES,
      JUDGMENT_DAG_LAYERS,
      JUDGMENT_DAG_EDGE_RELATIONS,
      JUDGMENT_DAG_SCOPE_TYPES,
      JUDGMENT_DAG_RUNNER_TYPES,
      JUDGMENT_DAG_ALLOWED_KEYS,
      JUDGMENT_DAG_ALLOWED_KEYS.root,
      JUDGMENT_DAG_ALLOWED_KEYS.node,
      JUDGMENT_DAG_ALLOWED_KEYS.scope,
      JUDGMENT_DAG_ALLOWED_KEYS.edge,
      JUDGMENT_DAG_NODE_TYPE_TO_LAYER
    ]) {
      expect(Object.isFrozen(values)).toBe(true);
    }
  });

  it.each(JUDGMENT_DAG_NODE_TYPES)(
    'accepts a single %s node in its mapped layer',
    (nodeType) => {
      const result = validateJudgmentDAG(dag([node(`node-${nodeType}`, nodeType)]));

      expect(result).toEqual({
        valid: true,
        dag_id: 'boundary-dag',
        dag_version: '2026-12-17.1',
        execution_order: [`node-${nodeType}`]
      });
    }
  );

  it.each([
    ['observation', 'judgment'],
    ['judgment', 'context'],
    ['decision', 'resource'],
    ['resource', 'execution'],
    ['execution', 'evaluation'],
    ['outcome', 'evaluation'],
    ['evaluation', 'context']
  ] as const)(
    'rejects %s in a mismatched %s layer',
    (nodeType, layer) => {
      const error = expectInvalidContract(dag([
        node(`node-${nodeType}`, nodeType, { layer })
      ]));

      expect(error.message).toContain('layer does not match');
    }
  );

  it.each([
    ['node_type', { node_type: 'unknown' }],
    ['layer', { layer: 'unknown' }],
    ['runner_type', { runner_type: 'unknown' }],
    ['scope.type', { scope: { type: 'unknown', id: 'project-boundary' } }]
  ] as const)('rejects an unsupported %s with invalid_contract', (_field, overrides) => {
    const error = expectInvalidContract(dag([
      node('node-observation', 'observation', { overrides })
    ]));

    expect(error.code).toBe('invalid_contract');
  });

  it('accepts every declared edge relation at the validation boundary', () => {
    for (const relation of JUDGMENT_DAG_EDGE_RELATIONS) {
      const dependsOn = relation === 'depends_on' ? ['context.source'] : [];
      const edge: JudgmentDAGEdge = {
        from: 'context.source',
        to: 'context.target',
        relation
      };
      const result = validateJudgmentDAG(dag(
        [
          node('context.source', 'observation'),
          node('context.target', 'observation', { dependsOn })
        ],
        [edge]
      ));

      expect(result.valid).toBe(true);
      expect(result.execution_order).toEqual(
        relation === 'depends_on'
          ? ['context.source', 'context.target']
          : ['context.source', 'context.target']
      );
    }
  });

  it('rejects an unsupported edge relation', () => {
    const error = expectInvalidContract(dag(
      [
        node('context.source', 'observation'),
        node('context.target', 'observation')
      ],
      [{ from: 'context.source', to: 'context.target', relation: 'unknown' }]
    ));

    expect(error.message).toContain('relation is not a supported edge relation');
  });
});

describe('Judgment DAG validation error boundaries', () => {
  it('rejects unknown keys on root, node, scope, and edge', () => {
    const rootError = expectInvalidContract({
      ...dag([node('node-observation', 'observation')]),
      unexpected: true
    });
    expect(rootError.message).toContain('dag.unexpected');

    const nodeError = expectInvalidContract(dag([
      node('node-observation', 'observation', { overrides: { unexpected: true } })
    ]));
    expect(nodeError.message).toContain('nodes[0].unexpected');

    const scopeError = expectInvalidContract(dag([
      node('node-observation', 'observation', {
        overrides: { scope: { ...scope, unexpected: true } }
      })
    ]));
    expect(scopeError.message).toContain('nodes[0].scope.unexpected');

    const edgeError = expectInvalidContract(dag(
      [
        node('context.source', 'observation'),
        node('context.target', 'observation')
      ],
      [{ from: 'context.source', to: 'context.target', relation: 'supports', unexpected: true }]
    ));
    expect(edgeError.message).toContain('edges[0].unexpected');
  });

  it('reports duplicate node IDs with duplicate_node and node_id details', () => {
    let caught: unknown;
    try {
      validateJudgmentDAG(dag([
        node('context.duplicate', 'observation'),
        node('context.duplicate', 'observation')
      ]));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(JudgmentDAGValidationError);
    expect(caught).toMatchObject({
      code: 'duplicate_node',
      node_id: 'context.duplicate'
    });
  });

  it('reports missing dependency nodes and missing edge endpoints with missing_dependency details', () => {
    const nodeDependencyError = (() => {
      try {
        validateJudgmentDAG(dag([
          node('context.target', 'observation', { dependsOn: ['context.missing'] })
        ]));
      } catch (error) {
        return error as JudgmentDAGValidationError;
      }
      return undefined;
    })();

    expect(nodeDependencyError).toBeInstanceOf(JudgmentDAGValidationError);
    expect(nodeDependencyError).toMatchObject({
      code: 'missing_dependency',
      node_id: 'context.target',
      dependency_id: 'context.missing'
    });

    const edgeEndpointError = (() => {
      try {
        validateJudgmentDAG(dag(
          [node('context.source', 'observation')],
          [{ from: 'context.source', to: 'context.missing', relation: 'supports' }]
        ));
      } catch (error) {
        return error as JudgmentDAGValidationError;
      }
      return undefined;
    })();

    expect(edgeEndpointError).toBeInstanceOf(JudgmentDAGValidationError);
    expect(edgeEndpointError).toMatchObject({
      code: 'missing_dependency',
      node_id: 'context.missing',
      dependency_id: 'context.source'
    });
  });

  it('reports reverse layer dependencies with both layer details', () => {
    let caught: unknown;
    try {
      validateJudgmentDAG(dag(
        [
          node('context.target', 'observation', { dependsOn: ['execution.source'] }),
          node('execution.source', 'execution')
        ],
        [{ from: 'execution.source', to: 'context.target', relation: 'depends_on' }]
      ));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(JudgmentDAGValidationError);
    expect(caught).toMatchObject({
      code: 'reverse_layer_dependency',
      node_id: 'context.target',
      dependency_id: 'execution.source',
      node_layer: 'context',
      dependency_layer: 'execution'
    });
  });

  it('reports scope boundary violations with node and dependency IDs', () => {
    let caught: unknown;
    try {
      validateJudgmentDAG(dag(
        [
          node('context.source', 'observation', {
            overrides: { scope: { type: 'project', id: 'project-other' } }
          }),
          node('context.target', 'observation', { dependsOn: ['context.source'] })
        ],
        [{ from: 'context.source', to: 'context.target', relation: 'depends_on' }]
      ));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(JudgmentDAGValidationError);
    expect(caught).toMatchObject({
      code: 'scope_boundary_violation',
      node_id: 'context.target',
      dependency_id: 'context.source'
    });
  });

  it('reports cycles with the cycle path and refuses to return an execution order', () => {
    let caught: unknown;
    try {
      validateJudgmentDAG(dag(
        [
          node('context.a', 'observation', { dependsOn: ['context.b'] }),
          node('context.b', 'observation', { dependsOn: ['context.a'] })
        ],
        [
          { from: 'context.b', to: 'context.a', relation: 'depends_on' },
          { from: 'context.a', to: 'context.b', relation: 'depends_on' }
        ]
      ));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(JudgmentDAGValidationError);
    expect(caught).toMatchObject({
      code: 'cycle',
      cycle: ['context.a', 'context.b', 'context.a']
    });
  });

  it('rejects mismatched depends_on node and edge representations', () => {
    const missingEdge = expectInvalidContract(dag(
      [node('context.target', 'observation', { dependsOn: ['context.source'] }),
        node('context.source', 'observation')],
      []
    ));
    expect(missingEdge.message).toContain('depends_on edge is missing');

    const missingNodeDependency = expectInvalidContract(dag(
      [
        node('context.source', 'observation'),
        node('context.target', 'observation')
      ],
      [{ from: 'context.source', to: 'context.target', relation: 'depends_on' }]
    ));
    expect(missingNodeDependency.message).toContain('node dependency is missing');
  });

  it('rejects duplicate edge declarations and duplicate node dependencies', () => {
    const duplicateEdge = expectInvalidContract(dag(
      [
        node('context.source', 'observation'),
        node('context.target', 'observation')
      ],
      [
        { from: 'context.source', to: 'context.target', relation: 'supports' },
        { from: 'context.source', to: 'context.target', relation: 'supports' }
      ]
    ));
    expect(duplicateEdge.message).toContain('duplicate relation');

    const duplicateDependency = expectInvalidContract(dag([
      node('context.target', 'observation', {
        dependsOn: ['context.source', 'context.source']
      }),
      node('context.source', 'observation')
    ]));
    expect(duplicateDependency.message).toContain('duplicate node IDs');
  });

  it('rejects non-object roots, non-array nodes and edges, and invalid identifiers', () => {
    expectInvalidContract(null);
    expectInvalidContract([]);
    expectInvalidContract({ ...dag([]), nodes: 'not-an-array' });
    expectInvalidContract({ ...dag([]), edges: 'not-an-array' });
    expectInvalidContract(dag([node('', 'observation')]));
    expectInvalidContract(dag([node('bad\u0000id', 'observation')]));
  });

  it('rejects confidence and metadata boundary violations', () => {
    expectInvalidContract(dag([
      node('node-observation', 'observation', { overrides: { confidence: -0.01 } })
    ]));
    expectInvalidContract(dag([
      node('node-observation', 'observation', { overrides: { confidence: 1.01 } })
    ]));
    expectInvalidContract(dag([
      node('node-observation', 'observation', { overrides: { confidence: Number.NaN } })
    ]));

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expectInvalidContract(dag([
      node('node-observation', 'observation', { overrides: { evaluation: cyclic } })
    ]));
    expectInvalidContract(dag([
      node('node-observation', 'observation', {
        overrides: { authority: { createdAt: new Date() } }
      })
    ]));
    expectInvalidContract(dag([
      node('node-observation', 'observation', { overrides: { provenance: 'not-an-array' } })
    ]));
  });

  it('assertValidJudgmentDAG throws the same error boundary and leaves valid input untouched', () => {
    const valid = dag([node('node-observation', 'observation')]);
    const before = JSON.stringify(valid);

    expect(() => assertValidJudgmentDAG(valid)).not.toThrow();
    expect(JSON.stringify(valid)).toBe(before);
    expect(() => assertValidJudgmentDAG(dag([
      node('node-observation', 'observation', { layer: 'evaluation' })
    ]))).toThrowError(JudgmentDAGValidationError);
  });
});
