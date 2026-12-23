import { describe, it, expect } from 'vitest';
import type { FoundationAcl, FoundationRelationReference } from '../src/ontology-foundation.js';
import {
  analyzeWorldModelImpact,
  canReadFoundationAcl,
  formatWorldModelDependencyPath,
  redactWorldModelDependencyPath,
  WorldModelImpactIndex,
  type WorldModelDependencyStep,
} from '../src/world-model-impact-index.js';

const acl: FoundationAcl = {
  visibility: 'private',
  ownerId: 'owner',
  readerIds: ['reader'],
  writerIds: ['writer'],
};

describe('canReadFoundationAcl', () => {
  it('allows anonymous access to public resources', () => {
    expect(canReadFoundationAcl({ ...acl, visibility: 'public' }, undefined)).toBe(true);
  });

  it.each(['owner', 'reader', 'writer'])('allows the designated %s', (principal) => {
    expect(canReadFoundationAcl(acl, principal)).toBe(true);
  });

  it.each([undefined, '', '  ', 'other'])('denies an unlisted or missing principal (%s)', (principal) => {
    expect(canReadFoundationAcl(acl, principal)).toBe(false);
  });
});

const input = { kind: 'variable', id: 'input', revision: '1' } as const;
const model = { kind: 'model', id: 'forecast', revision: '2' } as const;
const output = { kind: 'variable', id: 'output', revision: '3' } as const;
const goal = { kind: 'objective', id: 'goal' } as const;
const story = { kind: 'story', id: 'story' } as const;
const hidden = { kind: 'redacted', id: '<redacted>' } as const;

describe('dependency path visibility', () => {
  const path: readonly WorldModelDependencyStep[] = [
    { from: input, to: model, relation: 'uses_as_input', domain: 'world_model' },
    { from: model, to: output, relation: 'predicts', domain: 'world_model' },
    { from: output, to: goal, relation: 'evaluated_by', domain: 'world_model' },
    { from: goal, to: story, relation: 'execution_depends_on', domain: 'execution' },
  ];

  it('formats empty and entirely hidden paths without revealing their length', () => {
    for (const steps of [[], path]) {
      expect(redactWorldModelDependencyPath(steps, () => false)).toEqual([]);
      expect(formatWorldModelDependencyPath(steps, { isReadable: () => false })).toBe('');
    }
  });

  it('keeps readable steps and formats optional revisions', () => {
    expect(redactWorldModelDependencyPath(path, () => true)).toEqual(path);
    expect(formatWorldModelDependencyPath(path)).toBe(
      'variable/input@1 --[uses_as_input]--> model/forecast@2 --[predicts]--> variable/output@3 ' +
      '--[evaluated_by]--> objective/goal --[execution_depends_on]--> story/story',
    );
  });

  it('collapses adjacent hidden nodes and preserves the next visible edge', () => {
    const isReadable = (ref: { id: string }) => ref.id !== model.id && ref.id !== output.id;
    expect(redactWorldModelDependencyPath(path, isReadable)).toEqual([
      { from: input, to: hidden, relation: 'redacted', domain: 'world_model' },
      { from: hidden, to: goal, relation: 'redacted', domain: 'world_model' },
      { from: goal, to: story, relation: 'execution_depends_on', domain: 'execution' },
    ]);
    expect(formatWorldModelDependencyPath(path, { isReadable })).toBe(
      'variable/input@1 --[redacted]--> <redacted> --[redacted]--> objective/goal ' +
      '--[execution_depends_on]--> story/story',
    );
  });

  it('masks the relation and execution domain at a hidden endpoint', () => {
    expect(redactWorldModelDependencyPath(path.slice(-1), ref => ref.kind !== 'story')).toEqual([
      { from: goal, to: hidden, relation: 'redacted', domain: 'world_model' },
    ]);
  });
});

const variableRef = { type: 'variable', id: input.id, revision: input.revision } as const;
const modelRef = { type: 'model', id: model.id, revision: model.revision } as const;
const relations: readonly FoundationRelationReference[] = [
  { relation: 'uses_as_input', source: modelRef, target: variableRef },
  { relation: 'predicts', source: modelRef, target: { type: 'variable', id: output.id, revision: '3' } },
  { relation: 'predicts', source: modelRef, target: variableRef },
];

describe('impact traversal boundaries', () => {
  it('ignores blank seeds and returns no impact', () => {
    expect(analyzeWorldModelImpact({ relations, changedRefs: [{ ...input, id: ' ' }] })).toMatchObject({
      changedRefs: [], affectedItems: [], affectedModels: [], affectedObjectives: [],
      affectedSnapshots: [], affectedPlans: [], cyclesDetected: 0,
    });
  });

  it.each([0, -1, 1.5, Infinity, NaN])('rejects maxDepth %s even without seeds', (maxDepth) => {
    expect(() => analyzeWorldModelImpact({ changedRefs: [], maxDepth })).toThrow(RangeError);
  });

  it('includes the depth limit without following the back edge beyond it', () => {
    const result = analyzeWorldModelImpact({ relations, changedRefs: [input], maxDepth: 1 });
    expect(result.affectedItems).toMatchObject([{ affectedRef: model, depth: 1 }]);
    expect(result.cyclesDetected).toBe(0);
  });

  it('deduplicates normalized seeds and counts a cycle without returning the seed', () => {
    const result = analyzeWorldModelImpact({
      relations, changedRefs: [input, { ...input, id: ' input ', revision: ' 1 ' }], maxDepth: 2,
    });
    expect(result.changedRefs).toEqual([input]);
    expect(result.cyclesDetected).toBe(1);
    expect(result.affectedItems).toMatchObject([
      { affectedRef: model, depth: 1 },
      { affectedRef: output, depth: 2 },
    ]);
  });
});

describe('WorldModelImpactIndex.analyze', () => {
  it('filters plans by ACL and recomputes visible depth and reason after hiding the source and model', async () => {
    const index = new WorldModelImpactIndex({
      source: {
        relations: [
          ...relations,
          { relation: 'used_as_basis', source: { type: 'judgment_problem', id: 'choice', revision: '1' }, target: modelRef },
        ],
        plans: [{
          plan_id: 'release',
          owner_scope: { type: 'project', id: 'demo' },
          read_policy: acl,
          problem_snapshot: { problem_id: 'choice', revision: '1', snapshot_id: 'snapshot' },
          run_id: 'run',
          execution_state: 'planned',
          authority_state: 'valid',
          constraint_state: 'valid',
          responsible: { principal: 'owner', scope: 'demo' },
        }],
      },
    });

    const raw = await index.analyze([input]);
    expect(raw.affectedPlans).toMatchObject([{ depth: 3, sourceRef: input }]);
    const visible = await index.analyze([input], { principal: 'reader' });
    expect(visible.changedRefs).toEqual([hidden]);
    expect(visible.affectedModels).toEqual([]);
    expect(visible.affectedPlans).toMatchObject([{
      sourceRef: hidden,
      depth: 2,
      reason: 'needs_review: <redacted> --[redacted]--> judgment_problem/choice@1 --[plan_reference]--> plan/release',
    }]);
    expect(JSON.stringify(visible)).not.toMatch(/input|forecast|output|used_as_basis/);
    const denied = await index.analyze([input], { principal: 'other' });
    expect(denied.affectedItems).toEqual([]);
    expect(denied.affectedPlans).toEqual([]);
  });
});
