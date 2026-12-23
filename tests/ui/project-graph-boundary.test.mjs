import { describe, expect, it } from 'vitest';
import createProjectGraphModelDefault, {
  PROJECT_GRAPH_CONTRACT_VERSION,
  PROJECT_GRAPH_TYPE_COLORS,
  computeProjectGraphLayout,
  createProjectGraphModel,
  normalizeProjectGraph,
  projectGraphEdgePresentation,
  projectGraphNeighborIds,
  projectGraphNodePresentation,
} from '../../ui/project-graph.js';

function expectFinitePositions(positions, ids) {
  expect(Object.keys(positions).sort()).toEqual([...ids].sort());
  for (const id of ids) {
    expect(Number.isFinite(positions[id].x)).toBe(true);
    expect(Number.isFinite(positions[id].y)).toBe(true);
  }
}

describe('project graph contract constants', () => {
  it('exposes a stable contract version and frozen type colours', () => {
    expect(PROJECT_GRAPH_CONTRACT_VERSION).toBe('brainbase.project-graph.v1');
    expect(Object.isFrozen(PROJECT_GRAPH_TYPE_COLORS)).toBe(true);
    expect(Object.keys(PROJECT_GRAPH_TYPE_COLORS)).toEqual(['project', 'decision', 'person', 'org', 'unknown']);
  });

  it('uses createProjectGraphModel as the default export', () => {
    expect(createProjectGraphModelDefault).toBe(createProjectGraphModel);
  });
});

describe('normalizeProjectGraph', () => {
  it('returns an empty graph for missing, null, or non-array input', () => {
    for (const input of [undefined, null, {}, { nodes: 'x', edges: 42 }, { nodes: null, edges: null }]) {
      expect(normalizeProjectGraph(input)).toEqual({
        nodes: [],
        edges: [],
        issues: [],
        invalidNodeCount: 0,
        invalidEdgeCount: 0,
      });
    }
  });

  it('fills defaults for a single node with only an id', () => {
    const result = normalizeProjectGraph({ nodes: [{ id: '  p1  ' }] });
    expect(result.nodes).toEqual([
      { id: 'p1', label: 'p1', type: 'unknown', color: PROJECT_GRAPH_TYPE_COLORS.unknown, size: 9 },
    ]);
    expect(result.issues).toEqual([]);
  });

  it('gives project nodes a larger default size and rejects non-positive or non-finite sizes', () => {
    const result = normalizeProjectGraph({
      nodes: [
        { id: 'a', type: 'project', size: 0 },
        { id: 'b', type: 'person', size: Number.NaN },
        { id: 'c', type: 'person', size: Number.POSITIVE_INFINITY },
        { id: 'd', type: 'person', size: -3 },
        { id: 'e', type: 'person', size: '20' },
        { id: 'f', type: 'person', size: 4.5 },
      ],
    });
    const sizes = Object.fromEntries(result.nodes.map((node) => [node.id, node.size]));
    expect(sizes).toEqual({ a: 13, b: 9, c: 9, d: 9, e: 9, f: 4.5 });
  });

  it('keeps unknown types visible with the neutral colour, but honours an explicit colour', () => {
    const result = normalizeProjectGraph({
      nodes: [
        { id: 'x', type: 'meeting' },
        { id: 'y', type: 'meeting', color: '#123456' },
        { id: 'z', type: 'decision' },
      ],
    });
    const byId = Object.fromEntries(result.nodes.map((node) => [node.id, node]));
    expect(byId.x).toMatchObject({ type: 'meeting', color: PROJECT_GRAPH_TYPE_COLORS.unknown });
    expect(byId.y.color).toBe('#123456');
    expect(byId.z.color).toBe(PROJECT_GRAPH_TYPE_COLORS.decision);
  });

  it('reports invalid and duplicate nodes, keeping the first occurrence', () => {
    const result = normalizeProjectGraph({
      nodes: [null, 'p1', [], { id: '   ' }, { id: 7 }, { id: 'p1', label: 'First' }, { id: 'p1', label: 'Second' }],
    });
    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0].label).toBe('First');
    expect(result.issues).toEqual([
      { kind: 'invalid_node', index: 0, reason: 'id_required' },
      { kind: 'invalid_node', index: 1, reason: 'id_required' },
      { kind: 'invalid_node', index: 2, reason: 'id_required' },
      { kind: 'invalid_node', index: 3, reason: 'id_required' },
      { kind: 'invalid_node', index: 4, reason: 'id_required' },
      { kind: 'duplicate_node', index: 6, id: 'p1', reason: 'id_already_seen' },
    ]);
    expect(result.invalidNodeCount).toBe(6);
    expect(result.invalidEdgeCount).toBe(0);
  });

  it('never invents nodes for orphan edges and reports each reason in order', () => {
    const result = normalizeProjectGraph({
      nodes: [{ id: 'a' }, { id: 'b' }],
      edges: [
        null,
        { target: 'b' },
        { source: 'a' },
        { source: 'ghost', target: 'b', id: 'e-ghost' },
        { source: 'a', target: 'ghost' },
      ],
    });
    expect(result.nodes.map((node) => node.id)).toEqual(['a', 'b']);
    expect(result.edges).toEqual([]);
    expect(result.issues.map((issue) => issue.reason)).toEqual([
      'source_required',
      'source_required',
      'target_required',
      'source_not_found',
      'target_not_found',
    ]);
    expect(result.issues[3]).toEqual({
      kind: 'invalid_edge',
      index: 3,
      id: 'e-ghost',
      source: 'ghost',
      target: 'b',
      reason: 'source_not_found',
    });
    expect(result.invalidEdgeCount).toBe(5);
    expect(result.invalidNodeCount).toBe(0);
  });

  it('generates edge ids, disambiguates duplicates and applies label and colour defaults', () => {
    const result = normalizeProjectGraph({
      nodes: [{ id: 'a' }, { id: 'b' }],
      edges: [
        { source: 'a', target: 'b', id: 'rel' },
        { source: 'a', target: 'b', id: 'rel', label: ' owns ', color: '#000' },
        { source: 'a', target: 'b', id: 'rel' },
        { source: 'b', target: 'a' },
      ],
    });
    expect(result.edges).toEqual([
      { id: 'rel', originalId: 'rel', source: 'a', target: 'b', label: '', color: '#cbd5e1' },
      { id: 'rel~2', originalId: 'rel', source: 'a', target: 'b', label: 'owns', color: '#000' },
      { id: 'rel~3', originalId: 'rel', source: 'a', target: 'b', label: '', color: '#cbd5e1' },
      { id: 'edge-4', originalId: 'edge-4', source: 'b', target: 'a', label: '', color: '#cbd5e1' },
    ]);
  });

  it('sorts nodes by known type order, then type, label and id regardless of input order', () => {
    const nodes = [
      { id: 'z', type: 'zeta' },
      { id: 'o', type: 'org' },
      { id: 'm', type: 'alpha' },
      { id: 'p2', type: 'project', label: 'B' },
      { id: 'p1', type: 'project', label: 'B' },
      { id: 'p0', type: 'project', label: 'A' },
      { id: 'd', type: 'decision' },
      { id: 'h', type: 'person' },
    ];
    const forward = normalizeProjectGraph({ nodes }).nodes.map((node) => node.id);
    const backward = normalizeProjectGraph({ nodes: nodes.toReversed() }).nodes.map((node) => node.id);
    expect(forward).toEqual(['p0', 'p1', 'p2', 'd', 'h', 'o', 'm', 'z']);
    expect(backward).toEqual(forward);
  });

  it('does not mutate the host input', () => {
    const input = { nodes: [{ id: 'b' }, { id: 'a' }], edges: [{ source: 'a', target: 'b' }] };
    const snapshot = structuredClone(input);
    normalizeProjectGraph(input);
    expect(input).toEqual(snapshot);
  });
});

describe('projectGraphNeighborIds', () => {
  const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];

  it('returns an empty set for empty, missing or unknown selections', () => {
    expect(projectGraphNeighborIds([], [], 'a')).toEqual(new Set());
    expect(projectGraphNeighborIds(null, null, 'a')).toEqual(new Set());
    expect(projectGraphNeighborIds(nodes, [{ source: 'a', target: 'b' }], null)).toEqual(new Set());
    expect(projectGraphNeighborIds(nodes, [{ source: 'a', target: 'b' }], 'missing')).toEqual(new Set());
  });

  it('collects neighbours in both directions and ignores edges with absent endpoints', () => {
    const edges = [
      { source: 'a', target: 'b' },
      { source: 'c', target: 'a' },
      { source: 'a', target: 'ghost' },
      { source: 'b', target: 'd' },
      null,
    ];
    expect(projectGraphNeighborIds(nodes, edges, 'a')).toEqual(new Set(['b', 'c']));
    expect(projectGraphNeighborIds(nodes, edges, 'd')).toEqual(new Set(['b']));
  });

  it('includes the node itself for a self loop and tolerates non-array edges', () => {
    expect(projectGraphNeighborIds(nodes, [{ source: 'a', target: 'a' }], 'a')).toEqual(new Set(['a']));
    expect(projectGraphNeighborIds(nodes, 'not-an-array', 'a')).toEqual(new Set());
  });
});

describe('projectGraphNodePresentation', () => {
  it('marks the selected node, clamps its size and forces its label', () => {
    expect(projectGraphNodePresentation({ id: 'a', size: 9 }, { selectedId: 'a' })).toEqual({
      state: 'selected',
      size: 12,
      forceLabel: true,
      highlighted: true,
    });
    expect(projectGraphNodePresentation({ id: 'a', size: 100 }, { selectedId: 'a' }).size).toBe(18);
    expect(projectGraphNodePresentation({ id: 'a', size: 1 }, { selectedId: 'a' }).size).toBe(10);
  });

  it('bounds neighbour size and accepts both Set and array neighbour ids', () => {
    const big = projectGraphNodePresentation({ id: 'b', size: 40 }, { selectedId: 'a', neighborIds: new Set(['b']) });
    const small = projectGraphNodePresentation({ id: 'b', size: 2 }, { selectedId: 'a', neighborIds: ['b'] });
    expect(big).toEqual({ state: 'neighbor', size: 12, forceLabel: false, highlighted: false });
    expect(small.size).toBe(6);
  });

  it('shrinks unrelated nodes within bounds and hides their label', () => {
    const unrelated = projectGraphNodePresentation({ id: 'c', size: 10 });
    expect(unrelated).toEqual({
      state: 'unrelated',
      size: expect.closeTo(7.2, 10),
      label: null,
      forceLabel: false,
      highlighted: false,
    });
    expect(projectGraphNodePresentation({ id: 'c', size: 1 }).size).toBe(4);
    expect(projectGraphNodePresentation({ id: 'c', size: 100 }).size).toBe(10);
  });

  it('treats a missing or blank id as unrelated even when selectedId is blank', () => {
    expect(projectGraphNodePresentation(null).state).toBe('unrelated');
    expect(projectGraphNodePresentation({ id: '  ' }, { selectedId: '  ', neighborIds: ['  '] }).state).toBe('unrelated');
    expect(projectGraphNodePresentation({}).size).toBeCloseTo(9 * 0.72);
  });
});

describe('projectGraphEdgePresentation', () => {
  it('hides every label when nothing is selected', () => {
    expect(projectGraphEdgePresentation({ source: 'a', target: 'b', label: 'x' })).toEqual({
      relevant: false,
      showLabel: false,
      forceLabel: false,
    });
    expect(projectGraphEdgePresentation(null, { selectedId: 'a' }).relevant).toBe(false);
  });

  it('shows labels for edges touching the selection or linking two neighbours', () => {
    const options = { selectedId: 'a', neighborIds: ['b', 'c'] };
    expect(projectGraphEdgePresentation({ source: 'a', target: 'b', label: 'x' }, options).showLabel).toBe(true);
    expect(projectGraphEdgePresentation({ source: 'c', target: 'a', label: 'x' }, options).showLabel).toBe(true);
    expect(projectGraphEdgePresentation({ source: 'b', target: 'c', label: 'x' }, options).showLabel).toBe(true);
    expect(projectGraphEdgePresentation({ source: 'b', target: 'd', label: 'x' }, options).relevant).toBe(false);
    expect(projectGraphEdgePresentation({ source: 'a', target: 'b', label: '  ' }, options)).toEqual({
      relevant: true,
      showLabel: false,
      forceLabel: false,
    });
  });

  it('switches labels off once the neighbourhood exceeds twelve nodes', () => {
    const twelve = Array.from({ length: 12 }, (_, index) => `n${index}`);
    const thirteen = [...twelve, 'n12'];
    const edge = { source: 'a', target: 'n0', label: 'x' };
    expect(projectGraphEdgePresentation(edge, { selectedId: 'a', neighborIds: twelve }).showLabel).toBe(true);
    const dense = projectGraphEdgePresentation(edge, { selectedId: 'a', neighborIds: new Set(thirteen) });
    expect(dense).toEqual({ relevant: true, showLabel: false, forceLabel: false });
  });
});

describe('computeProjectGraphLayout', () => {
  it('returns an empty object for empty or id-less input', () => {
    expect(computeProjectGraphLayout([])).toEqual({});
    expect(computeProjectGraphLayout(null)).toEqual({});
    expect(computeProjectGraphLayout([{ id: '' }, { label: 'x' }, null])).toEqual({});
  });

  it('anchors a single node at the origin', () => {
    const positions = computeProjectGraphLayout([{ id: 'only', type: 'project' }]);
    expect({ ...positions }).toEqual({ only: { x: 0, y: 0 } });
  });

  it('anchors the first sorted node when the selection is missing or unknown', () => {
    const nodes = [
      { id: 'h', type: 'person', label: 'h' },
      { id: 'p', type: 'project', label: 'p' },
    ];
    expect(computeProjectGraphLayout(nodes).p).toEqual({ x: 0, y: 0 });
    expect(computeProjectGraphLayout(nodes, [], { selectedId: 'ghost' }).p).toEqual({ x: 0, y: 0 });
    expect(computeProjectGraphLayout(nodes, [], { selectedId: 'h' }).h).toEqual({ x: 0, y: 0 });
  });

  it('places direct neighbours on the first ring and groups the rest further out', () => {
    const nodes = [
      { id: 'p', type: 'project', label: 'p' },
      { id: 'h1', type: 'person', label: 'h1' },
      { id: 'h2', type: 'person', label: 'h2' },
      { id: 'o', type: 'org', label: 'o' },
    ];
    const edges = [
      { source: 'p', target: 'h1' },
      { source: 'h2', target: 'p' },
    ];
    const positions = computeProjectGraphLayout(nodes, edges, { selectedId: 'p' });
    expectFinitePositions(positions, ['p', 'h1', 'h2', 'o']);
    expect(Math.hypot(positions.h1.x, positions.h1.y)).toBeCloseTo(2.6);
    expect(Math.hypot(positions.h2.x, positions.h2.y)).toBeCloseTo(2.6);
    // First neighbour starts at the top of the ring.
    expect(positions.h1.x).toBeCloseTo(0);
    expect(positions.h1.y).toBeCloseTo(-2.6);
    expect(Math.hypot(positions.o.x, positions.o.y)).toBeGreaterThan(2.6);
  });

  it('ignores orphan edges when choosing neighbours', () => {
    const nodes = [{ id: 'p', type: 'project' }, { id: 'h', type: 'person' }];
    const positions = computeProjectGraphLayout(nodes, [{ source: 'p', target: 'ghost' }], { selectedId: 'p' });
    expectFinitePositions(positions, ['p', 'h']);
    expect(positions.ghost).toBeUndefined();
  });

  it('spreads more than 24 neighbours over concentric rings with finite coordinates', () => {
    const nodes = [{ id: 'hub', type: 'project' }];
    const edges = [];
    for (let index = 0; index < 50; index += 1) {
      const id = `n${String(index).padStart(2, '0')}`;
      nodes.push({ id, type: 'person' });
      edges.push({ source: 'hub', target: id });
    }
    const positions = computeProjectGraphLayout(nodes, edges, { selectedId: 'hub' });
    expectFinitePositions(positions, nodes.map((node) => node.id));
    const radii = new Set(
      nodes.slice(1).map((node) => Math.hypot(positions[node.id].x, positions[node.id].y).toFixed(6)),
    );
    expect([...radii].map(Number).sort((a, b) => a - b)).toEqual([2.6, 4.4, 6.2]);
  });

  it('is deterministic and independent of node input order', () => {
    const nodes = [
      { id: 'p', type: 'project' },
      { id: 'd', type: 'decision' },
      { id: 'h', type: 'person' },
      { id: 'o', type: 'org' },
      { id: 'x', type: 'meeting' },
    ];
    const edges = [{ source: 'p', target: 'd' }];
    const first = computeProjectGraphLayout(nodes, edges, { selectedId: 'p' });
    const second = computeProjectGraphLayout(nodes, edges, { selectedId: 'p' });
    const reversed = computeProjectGraphLayout(nodes.toReversed(), edges.toReversed(), { selectedId: 'p' });
    expect({ ...second }).toEqual({ ...first });
    expect({ ...reversed }).toEqual({ ...first });
  });

  it('keeps a "__proto__" id as plain data without touching Object.prototype', () => {
    const positions = computeProjectGraphLayout([
      { id: '__proto__', type: 'project' },
      { id: 'other', type: 'person' },
    ]);
    expect(Object.getPrototypeOf(positions)).toBeNull();
    expect(Object.keys(positions).sort()).toEqual(['__proto__', 'other']);
    expect(positions.__proto__).toEqual({ x: 0, y: 0 });
    expect(Object.prototype.x).toBeUndefined();
  });
});

describe('createProjectGraphModel', () => {
  it('returns an empty model for empty input', () => {
    expect(createProjectGraphModel()).toEqual({
      nodes: [],
      edges: [],
      issues: [],
      invalidNodeCount: 0,
      invalidEdgeCount: 0,
    });
  });

  it('merges finite positions into normalized nodes and keeps issues', () => {
    const model = createProjectGraphModel(
      {
        nodes: [{ id: 'p', type: 'project' }, { id: 'h', type: 'person' }, { id: '' }],
        edges: [{ source: 'p', target: 'h' }, { source: 'p', target: 'ghost' }],
      },
      { selectedId: 'h' },
    );
    expect(model.nodes.map((node) => node.id)).toEqual(['p', 'h']);
    for (const node of model.nodes) {
      expect(Number.isFinite(node.x)).toBe(true);
      expect(Number.isFinite(node.y)).toBe(true);
    }
    expect(model.nodes.find((node) => node.id === 'h')).toMatchObject({ x: 0, y: 0 });
    expect(model.edges).toHaveLength(1);
    expect(model.invalidNodeCount).toBe(1);
    expect(model.invalidEdgeCount).toBe(1);
  });
});
