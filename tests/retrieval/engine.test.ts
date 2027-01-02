import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import {
  retrieveGraph,
  type Embedder,
  type GraphEdge,
  type GraphNode,
} from '../../src/retrieval/engine.js';
import { extractEvidence } from '../../src/retrieval/evidence.js';

function node(id: string, payload: Record<string, unknown>, extra: Partial<GraphNode> = {}): GraphNode {
  return { id, entity_type: 'decision', payload, ...extra };
}

function edge(from_id: string, to_id: string, rel_type: string, extra: Partial<GraphEdge> = {}): GraphEdge {
  return { from_id, to_id, rel_type, ...extra };
}

const unitEmbedder: Embedder = async (texts, kind) => {
  if (kind === 'query') return texts.map(() => [1, 0]);
  return texts.map(text => text.includes('graph') || text.includes('関係') ? [1, 0] : [0, 1]);
};

describe('retrieveGraph', () => {
  it('ranks a semantic paraphrase and does not include retired entities', async () => {
    const result = await retrieveGraph({
      query: 'グラフの関係を検索する',
      nodes: [
        node('decision_graph', { title: 'Graph retrieval', body: '検索の関係探索を有効にする。' }),
        node('decision_other', { title: 'Unrelated', body: '別の内容。' }),
        node('decision_retired', { title: 'Graph retrieval old', body: '旧版', lifecycle_status: 'retired' }),
        node('decision_superseded', { title: 'Graph retrieval superseded', body: '旧版', semantic_state: 'superseded' }),
      ],
      edges: [],
      embed: unitEmbedder,
      top_k: 1,
      coverage: 'complete',
    });

    assert.deepEqual(result.candidates.map(candidate => candidate.id), ['decision_graph']);
    assert.equal(result.candidates[0].evidence.body, '検索の関係探索を有効にする。');
    assert.equal(result.coverage, 'partial');
    assert.equal(result.sufficiency, 'needs_model_verification');
  });

  it('follows only actual typed edges and returns final plan nodes with concrete paths', async () => {
    const result = await retrieveGraph({
      query: '関係',
      nodes: [
        node('project_brainbase', { name: 'Brainbase' }, { entity_type: 'project' }),
        node('decision_target', { title: 'Graph decision', body: 'actual body' }),
        node('decision_unrelated', { title: 'Unrelated', body: 'must not be filled by semantic search' }),
      ],
      edges: [
        edge('project_brainbase', 'decision_target', 'belongs_to_project', { id: 'edge_target' }),
        edge('project_brainbase', 'decision_unrelated', 'other_relation', { id: 'edge_other' }),
      ],
      embed: async () => {
        throw new Error('plan retrieval must not call semantic embedding');
      },
      plan: {
        seed_ids: ['project_brainbase'],
        steps: [{ relation: 'belongs_to_project', direction: 'outgoing', target_type: 'decision' }],
      },
      coverage: 'complete',
    });

    assert.deepEqual(result.candidates.map(candidate => candidate.id), ['decision_target']);
    assert.equal(result.candidates[0].score, null);
    assert.deepEqual(result.candidates[0].paths[0].node_ids, ['project_brainbase', 'decision_target']);
    assert.equal(result.candidates[0].paths[0].edges[0].id, 'edge_target');
    assert.equal(result.candidates[0].entity_type, 'decision');
  });

  it('returns only the final frontier after a bounded multi-step plan', async () => {
    const result = await retrieveGraph({
      query: '関係',
      nodes: [
        node('project', { name: 'Project' }, { entity_type: 'project' }),
        node('org', { name: 'Org' }, { entity_type: 'org' }),
        node('decision', { title: 'Decision', body: 'final body' }),
      ],
      edges: [
        edge('project', 'org', 'belongs_to_org', { id: 'edge_1' }),
        edge('decision', 'org', 'belongs_to_org', { id: 'edge_2' }),
      ],
      embed: async () => {
        throw new Error('plan retrieval must not call semantic embedding');
      },
      plan: {
        seed_ids: ['project'],
        steps: [
          { relation: 'belongs_to_org', direction: 'outgoing', target_type: 'org' },
          { relation: 'belongs_to_org', direction: 'incoming', target_type: 'decision' },
        ],
      },
      coverage: 'complete',
    });

    assert.deepEqual(result.candidates.map(candidate => candidate.id), ['decision']);
    assert.deepEqual(result.candidates[0].paths[0].node_ids, ['project', 'org', 'decision']);
    assert.deepEqual(result.candidates[0].paths[0].edges.map(pathEdge => pathEdge.id), ['edge_1', 'edge_2']);
  });

  it('keeps missing links as an empty graph result instead of semantic fallback', async () => {
    let embedCalls = 0;
    const result = await retrieveGraph({
      query: 'anything',
      nodes: [node('seed', { title: 'Seed' }), node('unrelated', { title: 'Unrelated' })],
      edges: [edge('seed', 'missing_node', 'belongs_to_project')],
      embed: async () => {
        embedCalls += 1;
        return [[1, 0]];
      },
      plan: { seed_ids: ['seed'], steps: [{ relation: 'belongs_to_project', direction: 'outgoing' }] },
      coverage: 'complete',
    });

    assert.deepEqual(result.candidates, []);
    assert.equal(result.sufficiency, 'insufficient');
    assert.equal(embedCalls, 0);
  });

  it('filters inactive edges and nodes, including lifecycle fields in payload', async () => {
    const result = await retrieveGraph({
      query: 'relation',
      nodes: [
        node('seed', { title: 'Seed' }, { entity_type: 'project' }),
        node('active_target', { title: 'Active target', body: 'body' }),
        node('inactive_target', { title: 'Inactive target', body: 'body', status: 'inactive' }),
        node('superseded_target', { title: 'Superseded target', body: 'body', semantic_state: 'superseded' }),
      ],
      edges: [
        edge('seed', 'active_target', 'rel'),
        edge('seed', 'inactive_target', 'rel', { payload: { lifecycle_status: 'inactive' } }),
        edge('seed', 'superseded_target', 'rel'),
      ],
      embed: async () => {
        throw new Error('plan retrieval must not call semantic embedding');
      },
      plan: { seed_ids: ['seed'], steps: [{ relation: 'rel', direction: 'outgoing' }] },
      coverage: 'complete',
    });

    assert.deepEqual(result.candidates.map(candidate => candidate.id), ['active_target']);
  });

  it('reports evidence status per candidate and leaves external pointers unresolved', async () => {
    const result = await retrieveGraph({
      query: 'evidence',
      nodes: [
        node('seed', { name: 'Seed' }, { entity_type: 'project' }),
        node('with_body', {
          title: 'Grounded decision',
          body: '本文はあるがモデル確認が必要。',
          source_pointer: 'repo/docs/decision.md',
          provenance: { commit: 'abc' },
        }),
        node('without_body', { title: 'Pointer only', source_pointer: 'https://example.invalid/source' }),
      ],
      edges: [
        edge('seed', 'with_body', 'rel'),
        edge('seed', 'without_body', 'rel'),
      ],
      embed: async () => {
        throw new Error('plan retrieval must not call semantic embedding');
      },
      plan: { seed_ids: ['seed'], steps: [{ relation: 'rel', direction: 'outgoing' }] },
      coverage: 'unknown',
    });

    const withBody = result.candidates.find(candidate => candidate.id === 'with_body');
    const withoutBody = result.candidates.find(candidate => candidate.id === 'without_body');
    assert.ok(withBody);
    assert.ok(withoutBody);
    assert.equal(withBody.evidence_status, 'present');
    assert.deepEqual(withBody.missing_evidence, ['content', 'statement', 'decision', 'rationale', 'markdown', 'body_summary', 'summary', 'description', 'notes', 'fact']);
    assert.equal(withBody.source_pointer_resolved, false);
    assert.equal(withoutBody.evidence_status, 'missing');
    assert.deepEqual(withoutBody.missing_evidence, ['content', 'statement', 'decision', 'rationale', 'body', 'markdown', 'body_summary', 'summary', 'description', 'notes', 'fact']);
    assert.equal(result.sufficiency, 'needs_model_verification');
    assert.equal(result.coverage, 'unknown');
  });

  it('validates vectors and plan bounds deterministically', async () => {
    const base = {
      query: 'query',
      nodes: [node('one', { title: 'one' })],
      edges: [],
      coverage: 'complete' as const,
    };

    await assert.rejects(
      retrieveGraph({ ...base, embed: async (texts, kind) => kind === 'query' ? [[0, 0]] : texts.map(() => [1, 0]) }),
      /non-zero norm/,
    );
    await assert.rejects(
      retrieveGraph({ ...base, embed: async (texts, kind) => kind === 'query' ? [[1, Number.NaN]] : texts.map(() => [1, 0]) }),
      /finite numbers/,
    );
    await assert.rejects(
      retrieveGraph({ ...base, embed: async (texts, kind) => kind === 'query' ? [[1, 0]] : texts.map(() => [1]) }),
      /dimension/,
    );
    await assert.rejects(
      retrieveGraph({ ...base, embed: unitEmbedder, top_k: 101 }),
      /top_k/,
    );
    await assert.rejects(
      retrieveGraph({
        ...base,
        embed: unitEmbedder,
        plan: {
          seed_ids: ['one'],
          steps: [
            { relation: 'a', direction: 'outgoing' },
            { relation: 'b', direction: 'outgoing' },
            { relation: 'c', direction: 'outgoing' },
            { relation: 'd', direction: 'outgoing' },
          ],
        },
      }),
      /at most 3/,
    );
    await assert.rejects(
      retrieveGraph({ ...base, query: '   ', embed: unitEmbedder }),
      /must not be empty/,
    );
  });
});


describe('precomputed Graph scores', () => {
  it('uses server ranking without local embeddings and retains missing score uncertainty', async () => {
    const result = await retrieveGraph({query: 'source', coverage: 'complete', nodes: [node('a', {body: 'a'}), node('b', {body: 'b'})], edges: [],
      precomputedScores: new Map([['a', 0.9]]), embed: async () => { throw new Error('local inference forbidden'); }});
    assert.equal(result.candidates[0].id, 'a');
    assert.equal(result.candidates.find(c => c.id === 'b')?.score, null);
    assert.equal(result.coverage, 'partial');
  });
  it('rejects invalid scores from the upstream response', async () => {
    await assert.rejects(() => retrieveGraph({query: 'source', coverage: 'complete', nodes: [node('a', {})], edges: [],
      precomputedScores: new Map([['a', NaN]])}));
  });
});

describe('Foundation rows decomposed from a philosophy', () => {
  const retrieve = (nodes: GraphNode[]) => retrieveGraph({query: '判断', coverage: 'complete', nodes, edges: [],
    precomputedScores: new Map(nodes.map(n => [n.id, 0.8]))});

  it('reads the Foundation meaning when the payload has no top-level text', async () => {
    // 哲学から分解した目的・世界モデルは本文を foundation.meaning だけに持つ。
    const meaning = '同じ判断を毎回ゼロからやり直さず、学びが次の実行へ戻る。';
    const [candidate] = (await retrieve([node('fnd_objective_phi_value_loop_compounds_v2_c3', {
      foundation: {id: 'fnd_objective_phi_value_loop_compounds_v2_c3', type: 'objective', meaning},
      decomposition: {claimIndex: 3},
    }, {entity_type: 'objective'})])).candidates;
    assert.equal(candidate.name, null);
    assert.equal(candidate.title, meaning);
    assert.equal(candidate.display_name, meaning);
    assert.deepEqual(candidate.evidence, {statement: meaning});
    assert.equal(candidate.evidence_status, 'present');
    assert.ok(!candidate.missing_evidence.includes('statement'));
  });

  it('keeps candidates with top-level text unchanged', async () => {
    // 上位の文がある行は従来どおり。Foundation の meaning を混ぜない。
    const result = await retrieve([
      node('titled', {title: 'WM-097 長期記憶は競争優位になり得る。', foundation: {meaning: '長期記憶は競争優位になり得る。'}}),
      node('noted', {notes: '本文はメモだけにある。', foundation: {meaning: 'Foundation の意味'}}),
    ]);
    const titled = result.candidates.find(c => c.id === 'titled')!;
    assert.equal(titled.title, 'WM-097 長期記憶は競争優位になり得る。');
    assert.equal(titled.display_name, 'WM-097 長期記憶は競争優位になり得る。');
    assert.deepEqual(titled.evidence, {});
    assert.equal(titled.evidence_status, 'missing');
    const noted = result.candidates.find(c => c.id === 'noted')!;
    assert.equal(noted.title, null);
    assert.equal(noted.display_name, null);
    assert.deepEqual(noted.evidence, {notes: '本文はメモだけにある。'});
  });

  it('stays empty when neither top-level text nor a Foundation meaning exists', async () => {
    const [candidate] = (await retrieve([node('fnd_without_meaning', {foundation: {id: 'fnd_without_meaning', meaning: '  '}})])).candidates;
    assert.equal(candidate.display_name, null);
    assert.deepEqual(candidate.evidence, {});
    assert.equal(candidate.evidence_status, 'missing');
  });
});

describe('decision review_promise evidence', () => {
  it('includes review_promise in extractEvidence and retrieveGraph without altering legacy evidence_status', async () => {
    const reviewPromise = {
      review_at: '2026-12-08',
      revisit_when: '誤発火率 > 5% または 2 週間観測完了時',
      owner: 'per_decider_280676_1795530329288_31e6a9',
      success_metric: '誤発火率 <= 5% かつ 発火率 >= 95%',
    };
    const extracted = extractEvidence({
      statement: 'canary 限定運用',
      review_promise: reviewPromise,
    });
    assert.deepEqual(extracted.review_promise, reviewPromise);

    const legacyExtracted = extractEvidence({ statement: 'legacy statement' });
    assert.equal('review_promise' in legacyExtracted, false);

    const result = await retrieveGraph({
      query: 'canary',
      coverage: 'complete',
      nodes: [
        node('dec_with_promise', { title: 'Canary decision', statement: 'canary 限定運用', review_promise: reviewPromise }),
        node('dec_promise_only', { title: 'Promise only', review_promise: reviewPromise }),
        node('dec_legacy', { title: 'Legacy decision', statement: 'legacy body' }),
      ],
      edges: [],
      precomputedScores: new Map([
        ['dec_with_promise', 0.9],
        ['dec_promise_only', 0.8],
        ['dec_legacy', 0.7],
      ]),
    });

    const withPromise = result.candidates.find(c => c.id === 'dec_with_promise')!;
    const promiseOnly = result.candidates.find(c => c.id === 'dec_promise_only')!;
    const legacy = result.candidates.find(c => c.id === 'dec_legacy')!;

    assert.deepEqual(withPromise.evidence.review_promise, reviewPromise);
    assert.equal(withPromise.evidence_status, 'present');
    assert.deepEqual(promiseOnly.evidence.review_promise, reviewPromise);
    assert.equal(promiseOnly.evidence_status, 'missing');
    assert.equal('review_promise' in legacy.evidence, false);
    assert.equal(legacy.evidence_status, 'present');
  });
});
