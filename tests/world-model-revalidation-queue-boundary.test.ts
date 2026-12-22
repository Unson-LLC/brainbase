import { describe, it, expect } from 'vitest';
import {
  buildRevalidationQueue,
  classifyAndScoreModel,
  detectTelemetrySources,
  downstreamImpactCountFromAnalysis,
  parseCatalogModelsPayload,
  type CatalogModelRecord,
} from '../src/world-model-revalidation-queue.js';

function model(overrides: Partial<CatalogModelRecord> = {}): CatalogModelRecord {
  return {
    id: 'example',
    status: 'active',
    prefix: 'example',
    text: '',
    hasApply: false,
    hasExclude: false,
    hasNumber: false,
    hasCausal: false,
    ...overrides,
  };
}

describe('downstream impact and revalidation scores', () => {
  it.each([[0, 10], [1, 12], [2, 14], [3, 16], [4, 16]])(
    'counts %i affected items and scores leverage at %i',
    (count, leverage) => {
      const affectedItems = Array.from({ length: count }, (_, i) => ({
        status: 'needs_review' as const,
        sourceRef: { kind: 'model' as const, id: 'example' },
        affectedRef: { kind: 'plan' as const, id: String(i) },
        dependencyPath: [],
        depth: 1,
        reason: 'Reference changed',
      }));
      const downstreamImpactCount = downstreamImpactCountFromAnalysis({ affectedItems });
      expect(downstreamImpactCount).toBe(count);
      const scored = classifyAndScoreModel(model({ downstreamImpactCount }));
      expect(scored.breakdown.leverage).toBe(leverage);
      expect(scored.priorityScore).toBe(17 + leverage);
    },
  );

  it('caps leverage at 30 even when the full impact bonus would exceed it', () => {
    const scored = classifyAndScoreModel(model({
      prefix: 'fnd_model_phi', status: 'draft', text: '会議と開発時間',
      hasApply: true, hasExclude: true, hasNumber: true, hasCausal: true,
      downstreamImpactCount: 3,
    }));
    expect(scored.breakdown).toEqual({
      observability: 35, leverage: 30, falsifiability: 20, freshnessOrDraftUrgency: 15,
    });
    expect(scored.priorityScore).toBe(100);
  });

  it('uses mapped counts only when the model omits its own count', () => {
    const counts = { a: 3, b: 2 };
    for (const downstreamImpactCounts of [counts, new Map(Object.entries(counts))]) {
      const queue = buildRevalidationQueue([
        model({ id: 'a', downstreamImpactCount: 0 }), model({ id: 'b' }),
      ], { downstreamImpactCounts });
      expect(queue.allScored.map(({ id, priorityScore }) => [id, priorityScore]))
        .toEqual([['b', 31], ['a', 27]]);
    }
  });
});

describe('telemetry and tier selection', () => {
  it('orders distinct matches by rule and takes both proposals from the first rule', () => {
    const first = detectTelemetrySources('承認待ち');
    const text = '営業と商談、会議、粗利率、開発時間、判断品質、承認待ち';
    expect(detectTelemetrySources(text)).toEqual({
      sources: [
        'orca_needs_you_and_stalls', 'brainbase_judgment_journal', 'github_pr_evals',
        'finance_margin_ledger', 'brainbase_meeting_decisions', 'sales_crm_pipeline',
      ],
      metric: first.metric,
      falsifiedIf: first.falsifiedIf,
    });
    const scored = classifyAndScoreModel(model({ text, hasNumber: true, citationCount30d: 1 }));
    expect(scored.tier).toBe('T1_AUTO_TELEMETRY');
    expect(scored.breakdown.observability).toBe(35);
    expect(scored.lazyPromoted).toBeUndefined();
  });

  it.each(['商談', '粗利率'])('requires a qualifying flag for direct case review of %s', (text) => {
    expect(classifyAndScoreModel(model({ text })).tier).toBe('T3_LAZY_ON_CITATION');
    for (const flag of [{ hasExclude: true }, { hasNumber: true }]) {
      const scored = classifyAndScoreModel(model({ text, ...flag, citationCount30d: 1 }));
      expect(scored.tier).toBe('T2_REVIEW_PROMISE_CASE');
      expect(scored.lazyPromoted).toBeUndefined();
      expect(scored.breakdown.observability).toBe(18);
    }
  });

  it.each([0, 0.99, -1, NaN, Infinity])('does not promote on %s citations', (citationCount30d) => {
    const scored = classifyAndScoreModel(model({ citationCount30d }));
    expect(scored.telemetrySources).toEqual(['none_qualitative_only']);
    expect(scored.tier).toBe('T3_LAZY_ON_CITATION');
    expect(scored.lazyPromoted).toBeUndefined();
  });

  it('promotes at the first whole citation without changing the score', () => {
    expect(classifyAndScoreModel(model({ citationCount30d: 1 }))).toMatchObject({
      tier: 'T2_REVIEW_PROMISE_CASE', lazyPromoted: true, priorityScore: 27,
    });
  });
});

describe('topK boundaries', () => {
  it.each([-1, 0.5, NaN, Infinity])('rejects %s even for an empty queue', (topK) => {
    expect(() => buildRevalidationQueue([], { topK })).toThrow(RangeError);
  });

  it.each([
    { topK: 0, ids: [] },
    { topK: 2, ids: ['z', 'a'] },
    { topK: 4, ids: ['z', 'a', 'b'] },
  ])('takes $topK after sorting and keeps full counts', ({ topK, ids }) => {
    const queue = buildRevalidationQueue([
      model({ id: 'b' }), model({ id: 'a' }), model({ id: 'z', text: '会議', outcomeCount: 1 }),
    ], { topK });
    expect(queue.topQueue.map(entry => entry.id)).toEqual(ids);
    expect(queue.allScored.map(entry => entry.id)).toEqual(['z', 'a', 'b']);
    expect(queue.totalModels).toBe(3);
    expect(queue.verifiedWithOutcomes).toBe(1);
    expect(queue.tierCounts).toEqual({
      T1_AUTO_TELEMETRY: 1, T2_REVIEW_PROMISE_CASE: 0, T3_LAZY_ON_CITATION: 2,
    });
  });

  it('defaults to 15 entries', () => {
    const models = Array.from({ length: 16 }, (_, i) => model({ id: String(i) }));
    expect(buildRevalidationQueue(models).topQueue).toHaveLength(15);
  });
});

describe('catalog payload validation', () => {
  it('preserves zero counts and fractions in either supported shape', () => {
    const models = [model({ outcomeCount: 0, citationCount30d: 0.5, downstreamImpactCount: 0 })];
    expect(parseCatalogModelsPayload(models)).toStrictEqual(models);
    expect(parseCatalogModelsPayload({ models })).toStrictEqual(models);
  });

  it.each([null, {}, { models: 'invalid' }])('rejects invalid container %j', payload => {
    expect(() => parseCatalogModelsPayload(payload)).toThrow(/Catalog JSON/);
  });

  it.each([
    { entry: null, error: 'expected an object' },
    { entry: [], error: 'expected an object' },
    { entry: model({ id: ' ' }), error: 'id must' },
    { entry: model({ status: '\t' }), error: 'status must' },
    { entry: { ...model(), prefix: 0 }, error: 'prefix must' },
    { entry: { ...model(), text: null }, error: 'text must' },
    { entry: { ...model(), hasApply: 1 }, error: 'hasApply' },
    { entry: model({ outcomeCount: -1 }), error: 'outcomeCount must' },
    { entry: model({ citationCount30d: Infinity }), error: 'citationCount30d must' },
    { entry: model({ downstreamImpactCount: NaN }), error: 'downstreamImpactCount must' },
    { entry: { ...model(), downstreamImpactCount: '1' }, error: 'downstreamImpactCount must' },
  ])('reports the invalid record index and reason ($error)', ({ entry, error }) => {
    expect(() => parseCatalogModelsPayload({ models: [model(), entry] }))
      .toThrow(`index 1: ${error}`);
  });
});
