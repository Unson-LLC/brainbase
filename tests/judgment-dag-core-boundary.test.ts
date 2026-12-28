import { describe, it, expect } from 'vitest';
import {
  JUDGMENT_DAG_ALLOWED_KEYS,
  JUDGMENT_DAG_EDGE_RELATIONS,
  JUDGMENT_DAG_LAYERS,
  JUDGMENT_DAG_NODE_TYPES,
  JUDGMENT_DAG_NODE_TYPE_TO_LAYER,
  JudgmentDAGValidationError,
  validateJudgmentDAG,
  type JudgmentDAGValidationCode,
  type JudgmentDAGValidationDetails
} from '../src/judgment-dag-core.js';

const layers = ['context', 'judgment', 'resource', 'execution', 'evaluation'];
const layerByType = {
  observation: 'context',
  judgment: 'judgment',
  decision: 'judgment',
  resource: 'resource',
  execution: 'execution',
  outcome: 'execution',
  evaluation: 'evaluation'
};
const relations = [
  'depends_on', 'supports', 'contradicts', 'gates',
  'supersedes', 'produces', 'evaluated_by', 'triggers'
];

function node(id: string, depends_on: string[] = []) {
  return {
    id, node_type: 'judgment', layer: 'judgment',
    scope: { type: 'project', id: 'example' },
    version: '1', description: id, depends_on,
    input_contract: 'input', output_contract: 'output', runner_type: 'human'
  };
}

function edge(from: string, to: string, relation = 'depends_on') {
  return { from, to, relation };
}

function dag(nodes: unknown[], edges: unknown[] = []) {
  return { id: 'example', version: '1', nodes, edges };
}

function expectError(value: unknown, code: JudgmentDAGValidationCode,
  details: JudgmentDAGValidationDetails = {}) {
  try {
    validateJudgmentDAG(value);
  } catch (error) {
    expect(error).toBeInstanceOf(JudgmentDAGValidationError);
    expect(error).toMatchObject({ name: 'JudgmentDAGValidationError', code, ...details });
    return;
  }
  expect.fail(`Expected validation to fail with ${code}`);
}

describe('Judgment DAG contract', () => {
  it('maps every node type to one of the five ordered layers', () => {
    expect(JUDGMENT_DAG_NODE_TYPES).toEqual(Object.keys(layerByType));
    expect(JUDGMENT_DAG_LAYERS).toEqual(layers);
    expect(JUDGMENT_DAG_NODE_TYPE_TO_LAYER).toEqual(layerByType);
  });

  it.each(Object.entries(layerByType))('accepts %s only in %s', (node_type, expected) => {
    for (const layer of layers) {
      const value = dag([{ ...node('a'), node_type, layer }]);
      if (layer === expected) {
        expect(validateJudgmentDAG(value).valid).toBe(true);
      } else {
        expectError(value, 'invalid_contract');
      }
    }
  });

  it('exposes the exact contract keys and relations', () => {
    expect(JUDGMENT_DAG_ALLOWED_KEYS).toEqual({
      root: ['id', 'version', 'nodes', 'edges'],
      node: [
        'id', 'node_type', 'layer', 'scope', 'version', 'description', 'depends_on',
        'input_contract', 'output_contract', 'runner_type', 'params', 'authority', 'confidence',
        'valid_from', 'valid_to', 'provenance', 'evaluation'
      ],
      scope: ['type', 'id'],
      edge: ['from', 'to', 'relation']
    });
    expect(JUDGMENT_DAG_EDGE_RELATIONS).toEqual(relations);
  });

  it.each(relations)('only depends_on imposes execution order for %s', (relation) => {
    const dependency = relation === 'depends_on';
    const value = dag([node('a', dependency ? ['b'] : []), node('b')], [edge('b', 'a', relation)]);
    expect(validateJudgmentDAG(value).execution_order).toEqual(dependency ? ['b', 'a'] : ['a', 'b']);
  });

  it.each([
    ['root key', { ...dag([]), extra: true }],
    ['node key', dag([{ ...node('a'), extra: true }])],
    ['scope key', dag([{ ...node('a'), scope: { ...node('a').scope, extra: true } }])],
    ['edge key', dag([node('a'), node('b')], [{ ...edge('a', 'b', 'supports'), extra: true }])],
    ['node type', dag([{ ...node('a'), node_type: 'unknown' }])],
    ['layer', dag([{ ...node('a'), layer: 'unknown' }])],
    ['relation', dag([node('a'), node('b')], [edge('a', 'b', 'unknown')])],
    ['missing edge', dag([node('a'), node('b', ['a'])])],
    ['missing node dependency', dag([node('a'), node('b')], [edge('a', 'b')])]
  ])('rejects invalid structure (%s)', (_, value) => {
    expectError(value, 'invalid_contract');
  });
});

describe('Judgment DAG validation details', () => {
  it('identifies duplicate nodes and missing endpoints', () => {
    expectError(dag([node('a'), node('a')]), 'duplicate_node', { node_id: 'a' });
    const details = { node_id: 'b', dependency_id: 'a' };
    expectError(dag([node('b', ['a'])]), 'missing_dependency', details);
    expectError(dag([node('b')], [edge('a', 'b', 'supports')]), 'missing_dependency', details);
  });

  it('distinguishes cross-scope dependencies from reverse layer dependencies', () => {
    const details = { node_id: 'b', dependency_id: 'a' };
    const dependent = node('b', ['a']);
    const edges = [edge('a', 'b')];
    const other = { ...node('a'), scope: { type: 'project', id: 'other' } };
    expectError(dag([other, dependent], edges), 'scope_boundary_violation', details);
    const later = { ...node('a'), node_type: 'outcome', layer: 'execution' };
    expectError(dag([later, dependent], edges), 'reverse_layer_dependency', {
      ...details, node_layer: 'judgment', dependency_layer: 'execution'
    });
  });

  it('reports the closed cycle without the acyclic path leading into it', () => {
    const value = dag(
      [node('a', ['b']), node('b', ['c']), node('c', ['b'])],
      [edge('b', 'a'), edge('c', 'b'), edge('b', 'c')]
    );
    expectError(value, 'cycle', { cycle: ['b', 'c', 'b'] });
  });

  it('reports a self-dependency as a one-node cycle', () => {
    expectError(dag([node('a', ['a'])], [edge('a', 'a')]), 'cycle', { cycle: ['a', 'a'] });
  });
});
