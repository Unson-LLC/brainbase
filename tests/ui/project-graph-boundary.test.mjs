import { describe, it, expect } from 'vitest';
import {
  PROJECT_GRAPH_CONTRACT_VERSION,
  PROJECT_GRAPH_TYPE_COLORS,
  normalizeProjectGraph,
  projectGraphNeighborIds,
  projectGraphNodePresentation,
  projectGraphEdgePresentation,
  computeProjectGraphLayout,
  createProjectGraphModel,
} from '../../ui/project-graph.js';

describe('project graph normalization', () => {
  it('returns an empty v1 model and layout when no graph is supplied', () => {
    expect(PROJECT_GRAPH_CONTRACT_VERSION).toBe('brainbase.project-graph.v1');
    expect(createProjectGraphModel()).toEqual({
      nodes: [], edges: [], issues: [], invalidNodeCount: 0, invalidEdgeCount: 0,
    });
    expect(computeProjectGraphLayout([])).toEqual({});
  });

  it('keeps an unfamiliar type visible and centers the only valid node', () => {
    const model = createProjectGraphModel({
      nodes: [
        { id: ' a ', type: 'topic', label: ' ', size: Infinity },
        { id: 'a', type: 'project' },
        { id: ' ' },
      ],
    }, { selectedId: 'missing' });

    expect(model.nodes).toEqual([{
      id: 'a', label: 'a', type: 'topic', color: PROJECT_GRAPH_TYPE_COLORS.unknown,
      size: 9, x: 0, y: 0,
    }]);
    expect(model.invalidNodeCount).toBe(2);
    expect(model.issues.map(issue => issue.kind)).toEqual(['duplicate_node', 'invalid_node']);
  });

  it('reports each dangling endpoint without adding nodes or retaining edges', () => {
    const graph = normalizeProjectGraph({
      nodes: [{ id: 'a' }],
      edges: [{ source: 'missing', target: 'a' }, { source: 'a', target: 'missing' }],
    });
    expect(graph.nodes.map(node => node.id)).toEqual(['a']);
    expect(graph.edges).toEqual([]);
    expect(graph.invalidEdgeCount).toBe(2);
    expect(graph.issues).toMatchObject([
      { index: 0, reason: 'source_not_found' },
      { index: 1, reason: 'target_not_found' },
    ]);
  });
});

describe('project graph neighborhood', () => {
  it('deduplicates direct neighbors in either direction and skips missing endpoints', () => {
    const nodes = ['a', 'b', 'c', 'd'].map(id => ({ id }));
    const edges = [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'a' },
      { source: 'c', target: 'a' },
      { source: 'b', target: 'd' },
      { source: 'a', target: 'missing' },
    ];
    expect(projectGraphNeighborIds(nodes, edges, 'a')).toEqual(new Set(['b', 'c']));
    expect(projectGraphNeighborIds(nodes, edges, 'missing')).toEqual(new Set());
  });

  it('prioritizes selection over membership and caps sizes by state', () => {
    const options = { selectedId: 'a', neighborIds: new Set(['a', 'b']) };
    const present = id => projectGraphNodePresentation({ id, size: 100 }, options);
    expect(present('a')).toMatchObject({ state: 'selected', size: 18, forceLabel: true });
    expect(present('b')).toMatchObject({ state: 'neighbor', size: 12, forceLabel: false });
    expect(present('c')).toMatchObject({ state: 'unrelated', size: 10, label: null });
  });

  it.each([[12, true], [13, false]])('handles edge label visibility at %i neighbors', (count, showLabel) => {
    const neighborIds = Array.from({ length: count }, (_, i) => String(i));
    const edge = { source: '0', target: '1', label: 'related' };
    expect(projectGraphEdgePresentation(edge, { selectedId: 'root', neighborIds }))
      .toMatchObject({ relevant: true, showLabel });
  });
});

describe('project graph layout', () => {
  it.each([[24, 1], [25, 2]])('places %i neighbors deterministically across rings', (count, rings) => {
    const peers = Array.from({ length: count }, (_, i) => ({ id: String(i), type: 'person' }));
    const { nodes, edges } = normalizeProjectGraph({
      nodes: [...peers, { id: 'root' }, { id: 'isolated', type: 'project' }],
      edges: peers.map(({ id }) => ({ source: 'root', target: id })),
    });
    const options = { selectedId: 'root' };
    const positions = computeProjectGraphLayout(nodes, edges, options);
    expect(positions.root).toEqual({ x: 0, y: 0 });
    expect(positions).toEqual(computeProjectGraphLayout([...nodes].reverse(), [...edges].reverse(), options));
    for (const { id } of nodes) {
      expect(Number.isFinite(positions[id].x)).toBe(true);
      expect(Number.isFinite(positions[id].y)).toBe(true);
    }

    // Ignore floating-point noise from the polar coordinate conversion.
    const radii = peers.map(({ id }) => Math.hypot(positions[id].x, positions[id].y).toFixed(6));
    expect(new Set(radii).size).toBe(rings);
  });
});
