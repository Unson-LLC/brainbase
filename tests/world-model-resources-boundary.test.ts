import { describe, expect, it } from 'vitest';
import {
  AGENT_ROLE_SCOPES,
  COGNITIVE_LOAD_STATES,
  COGNITIVE_LOAD_THRESHOLDS,
  MANAGEMENT_DOMAIN_KEYS,
  RESOURCE_DOMAINS,
  STANDARD_RESOURCE_VARIABLES,
  WORLD_MODEL_RESOURCE_CONTRACT_VERSION,
  evaluateAiWasteRatio,
  evaluateCognitiveLoadState,
  getStandardResourceVariableSpec,
  isSubjectAllowedForResourceVariable
} from '../src/world-model-resources.js';
import type {
  AggregateCognitiveLoadInput,
  AiWasteRatioInput,
  CognitiveLoadState,
  PersonCognitiveLoadInput,
  StandardResourceVariableSpec
} from '../src/world-model-resources.js';

const asOf = '2026-12-10T00:00:00Z';
const fresh = '2026-12-09T23:59:00Z';

function person(overrides: Partial<PersonCognitiveLoadInput> = {}): PersonCognitiveLoadInput {
  return {
    granularity: 'person',
    subjectId: 'person:owner',
    readStatus: 'ok',
    asOf,
    observedAt: fresh,
    activeDays7d: 7,
    needsYouPerDay: 0,
    fragmentationHours: 0,
    nighttimeRatio: 0,
    decisionQueueDepth: 0,
    ...overrides
  };
}

function aggregate(overrides: Partial<AggregateCognitiveLoadInput> = {}): AggregateCognitiveLoadInput {
  return {
    granularity: 'project',
    subjectId: 'project:alpha',
    readStatus: 'ok',
    asOf,
    observedAt: fresh,
    needsYou: 0,
    doneItems: 1,
    ...overrides
  } as AggregateCognitiveLoadInput;
}

function waste(overrides: Partial<AiWasteRatioInput> = {}): AiWasteRatioInput {
  return {
    subjectId: 'project:alpha',
    tauTotal: 1000,
    tauLowOutputNoOutcome: 100,
    tauIdleOrDupVerifyRun: 100,
    attributionRatio: 1,
    exitLogConnected: true,
    ...overrides
  };
}

describe('resource domain and role-scope definitions', () => {
  it('exposes the frozen contract version and domain/state enumerations in stable order', () => {
    expect(WORLD_MODEL_RESOURCE_CONTRACT_VERSION).toBe('brainbase.world-model-resources.v1');

    expect(RESOURCE_DOMAINS).toEqual(['human_cognitive', 'ai_token', 'resource_allocation']);
    expect(MANAGEMENT_DOMAIN_KEYS).toEqual([
      'customer_revenue',
      'product_build',
      'internal_ops',
      'rd_exploration'
    ]);
    expect(AGENT_ROLE_SCOPES).toEqual(['bot', 'worker']);
    expect(COGNITIVE_LOAD_STATES).toEqual(['healthy', 'strained', 'overloaded', 'unconfirmed']);

    for (const list of [RESOURCE_DOMAINS, MANAGEMENT_DOMAIN_KEYS, AGENT_ROLE_SCOPES, COGNITIVE_LOAD_STATES]) {
      expect(Object.isFrozen(list)).toBe(true);
      expect(new Set(list).size).toBe(list.length);
    }
  });

  it('keeps every standard variable inside a known domain with a consistent id prefix', () => {
    const domainVariableCounts = new Map<string, number>();
    for (const spec of STANDARD_RESOURCE_VARIABLES) {
      expect(RESOURCE_DOMAINS).toContain(spec.resourceDomain);
      domainVariableCounts.set(spec.resourceDomain, (domainVariableCounts.get(spec.resourceDomain) ?? 0) + 1);

      if (spec.resourceDomain === 'human_cognitive') expect(spec.id.startsWith('var.resource.human.')).toBe(true);
      if (spec.resourceDomain === 'ai_token') expect(spec.id.startsWith('var.resource.ai.')).toBe(true);
      if (spec.resourceDomain === 'resource_allocation') {
        expect(spec.id.startsWith('var.allocation.')).toBe(true);
        expect(spec.id.startsWith('var.resource.')).toBe(false);
      }
    }
    expect([...domainVariableCounts.entries()].sort()).toEqual([
      ['ai_token', 6],
      ['human_cognitive', 8],
      ['resource_allocation', 5]
    ]);
  });

  it('declares unique frozen specs with tier, value kind, unit, and aggregation invariants', () => {
    expect(Object.isFrozen(STANDARD_RESOURCE_VARIABLES)).toBe(true);
    expect(new Set(STANDARD_RESOURCE_VARIABLES.map((spec) => spec.id)).size).toBe(STANDARD_RESOURCE_VARIABLES.length);

    const allowedTiers = new Set(['v1_required', 'v1_available', 'extended', 'optional']);
    const allowedAggregations = new Set(['sum', 'average', 'max', 'min', 'last', 'count', 'custom']);

    for (const spec of STANDARD_RESOURCE_VARIABLES) {
      expect(Object.isFrozen(spec)).toBe(true);
      expect(allowedTiers.has(spec.tier)).toBe(true);
      expect(allowedAggregations.has(spec.aggregation)).toBe(true);
      expect(spec.scalarOnly).toBe(true);
      expect(spec.granularity.length).toBeGreaterThan(0);
      expect(spec.meaning.length).toBeGreaterThan(0);
      expect(spec.measurementMethod.length).toBeGreaterThan(0);
      expect(spec.allowedSubjectPrefixes.length).toBeGreaterThan(0);
      expect(new Set(spec.allowedSubjectPrefixes).size).toBe(spec.allowedSubjectPrefixes.length);

      if (spec.valueKind === 'state') {
        expect(spec.unit).toBeNull();
        expect(spec.allowedStates).toBeDefined();
        expect(spec.allowedStates?.every((state) => COGNITIVE_LOAD_STATES.includes(state))).toBe(true);
      } else {
        expect(spec.valueKind).toBe('number');
        expect(typeof spec.unit).toBe('string');
        expect(spec.unit?.length).toBeGreaterThan(0);
        expect(spec.allowedStates).toBeUndefined();
      }
      if (spec.valueRange) {
        expect(Object.isFrozen(spec.valueRange)).toBe(true);
        expect(spec.valueRange.min).toBeLessThanOrEqual(spec.valueRange.max ?? Number.POSITIVE_INFINITY);
      }
    }

    const stateVariables = STANDARD_RESOURCE_VARIABLES.filter((spec) => spec.valueKind === 'state');
    expect(stateVariables.map((spec) => spec.id)).toEqual(['var.resource.human.cognitive_load_state']);
    expect(stateVariables[0].allowedStates).toEqual(COGNITIVE_LOAD_STATES);
  });

  it('accepts every management domain key as a domain subject for domain-scoped variables', () => {
    for (const key of MANAGEMENT_DOMAIN_KEYS) {
      const subjectId = `domain:${key}`;
      expect(isSubjectAllowedForResourceVariable('var.resource.human.cognitive_load_state', subjectId)).toBe(true);
      expect(isSubjectAllowedForResourceVariable('var.resource.human.decision_queue_depth', subjectId)).toBe(true);
      expect(isSubjectAllowedForResourceVariable('var.allocation.human_share_actual', subjectId)).toBe(true);
    }
  });

  it('maps each agent role scope to the agent:<role>: subject prefix where allowed', () => {
    const rolePrefixes = AGENT_ROLE_SCOPES.map((role) => `agent:${role}:sample`);
    for (const subjectId of rolePrefixes) {
      for (const variableId of [
        'var.resource.ai.token_consumed',
        'var.resource.ai.shadow_compute_usd',
        'var.resource.ai.waste_ratio',
        'var.resource.ai.input_output_ratio',
        'var.resource.ai.quota_ttc_hours'
      ]) {
        expect(isSubjectAllowedForResourceVariable(variableId, subjectId)).toBe(true);
      }
    }
    expect(isSubjectAllowedForResourceVariable('var.resource.ai.lane_utilization_ratio', 'agent:worker:sample')).toBe(true);
    expect(isSubjectAllowedForResourceVariable('var.resource.ai.lane_utilization_ratio', 'agent:bot:sample')).toBe(false);
    expect(isSubjectAllowedForResourceVariable('var.resource.ai.token_consumed', 'person:owner')).toBe(false);
  });

  it('rejects empty suffixed prefixes and unknown variable ids', () => {
    for (const spec of STANDARD_RESOURCE_VARIABLES) {
      for (const prefix of spec.allowedSubjectPrefixes) {
        expect(isSubjectAllowedForResourceVariable(spec.id, prefix)).toBe(false);
        expect(isSubjectAllowedForResourceVariable(spec.id, `${prefix}subject`)).toBe(true);
      }
    }
    expect(isSubjectAllowedForResourceVariable('var.resource.unknown', 'person:owner')).toBe(false);
    expect(isSubjectAllowedForResourceVariable('var.resource.human.override_ratio', 'unknown:owner')).toBe(false);
    expect(getStandardResourceVariableSpec('var.resource.unknown')).toBeUndefined();
  });

  it('checks the declared boundary prefixes for allocation and human variables', () => {
    const allocationExpected: Record<string, readonly string[]> = {
      'var.allocation.human_share_actual': ['project:', 'domain:'],
      'var.allocation.ai_share_actual': ['project:', 'domain:'],
      'var.allocation.human_share_planned': ['project:', 'domain:'],
      'var.allocation.ai_share_planned': ['project:', 'domain:'],
      'var.allocation.leverage_ratio': ['project:', 'domain:', 'org:']
    };
    for (const [variableId, prefixes] of Object.entries(allocationExpected)) {
      const spec = getStandardResourceVariableSpec(variableId) as StandardResourceVariableSpec;
      expect(spec.allowedSubjectPrefixes).toEqual(prefixes);
    }
    for (const variableId of [
      'var.resource.human.cognitive_load_state',
      'var.resource.human.approval_lead_time_min',
      'var.resource.human.extraneous_prompt_chars_median',
      'var.resource.human.interruption_rate'
    ]) {
      expect(isSubjectAllowedForResourceVariable(variableId, 'person:owner')).toBe(true);
      expect(isSubjectAllowedForResourceVariable(variableId, 'project:alpha')).toBe(true);
      expect(isSubjectAllowedForResourceVariable(variableId, 'domain:internal_ops')).toBe(true);
      expect(isSubjectAllowedForResourceVariable(variableId, 'org:example')).toBe(false);
    }
    expect(isSubjectAllowedForResourceVariable('var.resource.human.fragmentation_hours', 'project:alpha')).toBe(false);
    expect(isSubjectAllowedForResourceVariable('var.resource.human.decision_queue_depth', 'org:example')).toBe(true);
  });
});

describe('cognitive load freshness and input boundaries', () => {
  it('accepts exactly 24h freshness, rejects 1ns beyond it, and rejects future observations', () => {
    expect(COGNITIVE_LOAD_THRESHOLDS.freshnessMaxHours).toBe(24);

    const exactly24h = evaluateCognitiveLoadState(person({
      observedAt: '2026-12-09T00:00:00.000Z',
      asOf: '2026-12-10T00:00:00.000Z'
    }));
    expect(exactly24h.state).toBe('healthy');
    expect(exactly24h.reason).toBeNull();

    const oneNanosecondStale = evaluateCognitiveLoadState(person({
      observedAt: '2026-12-09T00:00:00.000000000Z',
      asOf: '2026-12-10T00:00:00.000000001Z'
    }));
    expect(oneNanosecondStale).toMatchObject({ state: 'unconfirmed', reason: 'stale' });

    const sameInstant = evaluateCognitiveLoadState(person({ observedAt: asOf, asOf }));
    expect(sameInstant.state).toBe('healthy');

    const future = evaluateCognitiveLoadState(person({
      observedAt: '2026-12-10T00:00:01Z',
      asOf: '2026-12-10T00:00:00Z'
    }));
    expect(future).toMatchObject({ state: 'unconfirmed', reason: 'invalid_timestamp' });
  });

  it('treats null, undefined, and unknown read statuses as fail-closed before granularity checks', () => {
    expect(evaluateCognitiveLoadState(person({ readStatus: 'read_failed' })).reason).toBe('read_failed');
    expect(evaluateCognitiveLoadState(person({ readStatus: 'missing' })).reason).toBe('missing');
    expect(evaluateCognitiveLoadState(person({ readStatus: undefined as never })).reason).toBe('missing');
    expect(evaluateCognitiveLoadState(person({ observedAt: null })).reason).toBe('missing');
    expect(evaluateCognitiveLoadState(null as never)).toMatchObject({ state: 'unconfirmed', reason: 'invalid_input' });
    expect(evaluateCognitiveLoadState({ ...person(), granularity: 'org' } as never).reason).toBe('invalid_input');
  });

  it('rejects subject/granularity mismatches and bare prefixes', () => {
    for (const subjectId of ['project:alpha', 'domain:internal_ops', 'person:', 'person', 'org:example']) {
      const result = evaluateCognitiveLoadState({ ...person(), subjectId } as never);
      expect(result).toMatchObject({ state: 'unconfirmed', reason: 'subject_granularity_mismatch', ratio: null });
    }
    const wrongAggregate = evaluateCognitiveLoadState({ ...aggregate(), granularity: 'domain', subjectId: 'project:alpha' } as never);
    expect(wrongAggregate.reason).toBe('subject_granularity_mismatch');
  });

  it('rejects any present field from the opposite granularity, including explicit null', () => {
    const personWithAggregateNull = evaluateCognitiveLoadState({ ...person(), needsYou: null } as never);
    expect(personWithAggregateNull).toMatchObject({ state: 'unconfirmed', reason: 'granularity_field_crossover' });
    const personWithDoneItems = evaluateCognitiveLoadState({ ...person(), doneItems: 0 } as never);
    expect(personWithDoneItems.reason).toBe('granularity_field_crossover');
    const aggregateWithPersonNull = evaluateCognitiveLoadState({ ...aggregate(), decisionQueueDepth: null } as never);
    expect(aggregateWithPersonNull.reason).toBe('granularity_field_crossover');

    const personWithExplicitUndefined = evaluateCognitiveLoadState({ ...person(), needsYou: undefined } as never);
    expect(personWithExplicitUndefined.state).toBe('healthy');
    const aggregateWithExplicitUndefined = evaluateCognitiveLoadState({ ...aggregate(), promptCharsMedian: undefined } as never);
    expect(aggregateWithExplicitUndefined.state).toBe('healthy');
  });
});

describe('person cognitive load thresholds', () => {
  it('requires at least 3 active days in the last 7d', () => {
    expect(evaluateCognitiveLoadState(person({ activeDays7d: 2 })).reason).toBe('insufficient_activity');
    expect(evaluateCognitiveLoadState(person({ activeDays7d: 2.999 })).reason).toBe('insufficient_activity');
    expect(evaluateCognitiveLoadState(person({ activeDays7d: 3 })).state).toBe('healthy');
    expect(evaluateCognitiveLoadState(person({ activeDays7d: 0 })).reason).toBe('insufficient_activity');
    expect(evaluateCognitiveLoadState(person({ activeDays7d: -1 })).reason).toBe('invalid_metric');
  });

  it('places every overloaded threshold exactly at the inclusive boundary', () => {
    const needsYouJustBelow = evaluateCognitiveLoadState(person({ needsYouPerDay: 39.999 }));
    expect(needsYouJustBelow.state).toBe('strained');
    expect(needsYouJustBelow.triggeredRules).toEqual(['needs_you_per_day>=20']);
    expect(evaluateCognitiveLoadState(person({ needsYouPerDay: 40 }))).toMatchObject({
      state: 'overloaded',
      triggeredRules: ['needs_you_per_day>=40']
    });

    expect(evaluateCognitiveLoadState(person({ fragmentationHours: 9.999 })).state).toBe('strained');
    expect(evaluateCognitiveLoadState(person({ fragmentationHours: 10 }))).toMatchObject({
      state: 'overloaded',
      triggeredRules: ['fragmentation_hours>=10']
    });

    expect(evaluateCognitiveLoadState(person({ nighttimeRatio: 0.2499 })).state).toBe('strained');
    expect(evaluateCognitiveLoadState(person({ nighttimeRatio: 0.25 }))).toMatchObject({
      state: 'overloaded',
      triggeredRules: ['nighttime_ratio>=0.25']
    });
  });

  it('places every strained threshold exactly at the inclusive boundary', () => {
    expect(evaluateCognitiveLoadState(person({ needsYouPerDay: 19.999 })).state).toBe('healthy');
    expect(evaluateCognitiveLoadState(person({ needsYouPerDay: 20 }))).toMatchObject({
      state: 'strained',
      triggeredRules: ['needs_you_per_day>=20']
    });

    expect(evaluateCognitiveLoadState(person({ fragmentationHours: 5.999 })).state).toBe('healthy');
    expect(evaluateCognitiveLoadState(person({ fragmentationHours: 6 }))).toMatchObject({
      state: 'strained',
      triggeredRules: ['fragmentation_hours>=6']
    });

    expect(evaluateCognitiveLoadState(person({ nighttimeRatio: 0.0999 })).state).toBe('healthy');
    expect(evaluateCognitiveLoadState(person({ nighttimeRatio: 0.10 }))).toMatchObject({
      state: 'strained',
      triggeredRules: ['nighttime_ratio>=0.10']
    });

    expect(evaluateCognitiveLoadState(person({ decisionQueueDepth: 9.999 })).state).toBe('healthy');
    expect(evaluateCognitiveLoadState(person({ decisionQueueDepth: 10 }))).toMatchObject({
      state: 'strained',
      triggeredRules: ['decision_queue_depth>=10']
    });
  });

  it('reports only the winning severity rules and prefers overloaded over strained', () => {
    const both = evaluateCognitiveLoadState(person({
      needsYouPerDay: 20,
      fragmentationHours: 10,
      nighttimeRatio: 0.25,
      decisionQueueDepth: 100
    }));
    expect(both.state).toBe('overloaded');
    expect(both.triggeredRules).toEqual([
      'fragmentation_hours>=10',
      'nighttime_ratio>=0.25'
    ]);

    const healthy = evaluateCognitiveLoadState(person());
    expect(healthy).toMatchObject({ state: 'healthy', triggeredRules: ['all_below_thresholds'], reason: null, ratio: null });
  });

  it('rejects missing, negative, out-of-range, and non-finite person metrics', () => {
    expect(evaluateCognitiveLoadState(person({ needsYouPerDay: undefined })).reason).toBe('missing_metric');
    expect(evaluateCognitiveLoadState(person({ fragmentationHours: null })).reason).toBe('missing_metric');
    expect(evaluateCognitiveLoadState(person({ nighttimeRatio: undefined })).reason).toBe('missing_metric');
    expect(evaluateCognitiveLoadState(person({ decisionQueueDepth: Number.NaN })).reason).toBe('invalid_metric');

    expect(evaluateCognitiveLoadState(person({ activeDays7d: 7.0001 })).reason).toBe('invalid_metric');
    expect(evaluateCognitiveLoadState(person({ fragmentationHours: 24.0001 })).reason).toBe('invalid_metric');
    expect(evaluateCognitiveLoadState(person({ fragmentationHours: -0.0001 })).reason).toBe('invalid_metric');
    expect(evaluateCognitiveLoadState(person({ nighttimeRatio: 1.0001 })).reason).toBe('invalid_metric');
    expect(evaluateCognitiveLoadState(person({ nighttimeRatio: -0.0001 })).reason).toBe('invalid_metric');
    expect(evaluateCognitiveLoadState(person({ needsYouPerDay: Number.POSITIVE_INFINITY })).reason).toBe('invalid_metric');
  });

  it('emits advisories only past their boundaries and never changes the state', () => {
    const atPromptBoundary = evaluateCognitiveLoadState(person({
      promptCharsMedian: 500,
      pingpongRate: 0.2999
    }));
    expect(atPromptBoundary.state).toBe('healthy');
    expect(atPromptBoundary.advisories).toEqual([]);

    const aboveBoundaries = evaluateCognitiveLoadState(person({
      promptCharsMedian: 500.001,
      pingpongRate: 0.30
    }));
    expect(aboveBoundaries.state).toBe('healthy');
    expect(aboveBoundaries.advisories).toEqual([
      { code: 'PROMPT_CHARS_MEDIAN_HIGH', value: 500.001, threshold: 500, coOccursWithOverload: false },
      { code: 'PINGPONG_RATE_HIGH', value: 0.3, threshold: 0.3, coOccursWithOverload: false }
    ]);

    const overloadedWithAdvisory = evaluateCognitiveLoadState(person({
      needsYouPerDay: 40,
      promptCharsMedian: 501,
      pingpongRate: 0.31
    }));
    expect(overloadedWithAdvisory.state).toBe('overloaded');
    expect(overloadedWithAdvisory.advisories.every((advisory) => advisory.coOccursWithOverload)).toBe(true);

    const invalidOptional = evaluateCognitiveLoadState(person({ promptCharsMedian: -1, pingpongRate: 2 }));
    expect(invalidOptional.state).toBe('healthy');
    expect(invalidOptional.advisories).toEqual([]);
  });

  it('returns a frozen evaluation carrying the contract metadata', () => {
    const result = evaluateCognitiveLoadState(person());
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.triggeredRules)).toBe(true);
    expect(Object.isFrozen(result.advisories)).toBe(true);
    expect(result).toMatchObject({
      contractVersion: WORLD_MODEL_RESOURCE_CONTRACT_VERSION,
      variableId: 'var.resource.human.cognitive_load_state',
      subjectId: 'person:owner',
      granularity: 'person',
      epistemicState: 'hypothesis'
    });
  });
});

describe('aggregate cognitive load thresholds', () => {
  it('uses inclusive ratio boundaries at 0.3 and 1.0', () => {
    const healthy = evaluateCognitiveLoadState(aggregate({ needsYou: 299, doneItems: 1000 }));
    expect(healthy.state).toBe('healthy');
    expect(healthy.triggeredRules).toEqual(['r<0.3']);
    expect(healthy.ratio).toBe(0.299);

    const strained = evaluateCognitiveLoadState(aggregate({ needsYou: 300, doneItems: 1000 }));
    expect(strained.state).toBe('strained');
    expect(strained.triggeredRules).toEqual(['0.3<=r<1.0']);
    expect(strained.ratio).toBe(0.3);

    const justBelowOverload = evaluateCognitiveLoadState(aggregate({ needsYou: 999, doneItems: 1000 }));
    expect(justBelowOverload.state).toBe('strained');
    expect(justBelowOverload.ratio).toBe(0.999);

    const overloaded = evaluateCognitiveLoadState(aggregate({ needsYou: 1000, doneItems: 1000 }));
    expect(overloaded.state).toBe('overloaded');
    expect(overloaded.triggeredRules).toEqual(['r>=1.0']);
    expect(overloaded.ratio).toBe(1);
  });

  it('treats zero done items with positive needs-you as overloaded with null ratio', () => {
    for (const granularity of ['project', 'domain'] as const) {
      const result = evaluateCognitiveLoadState(aggregate({
        granularity,
        subjectId: `${granularity}:sample`,
        needsYou: 1,
        doneItems: 0
      }));
      expect(result).toMatchObject({
        state: 'overloaded',
        ratio: null,
        reason: null,
        triggeredRules: ['done_items==0&&needs_you>0']
      });
    }
  });

  it('treats zero activity as unconfirmed rather than healthy', () => {
    expect(evaluateCognitiveLoadState(aggregate({ needsYou: 0, doneItems: 0 }))).toMatchObject({
      state: 'unconfirmed',
      reason: 'no_activity',
      ratio: null
    });
  });

  it('rejects missing, negative, and non-finite aggregate metrics', () => {
    expect(evaluateCognitiveLoadState(aggregate({ needsYou: undefined })).reason).toBe('missing_metric');
    expect(evaluateCognitiveLoadState(aggregate({ doneItems: null })).reason).toBe('missing_metric');
    expect(evaluateCognitiveLoadState(aggregate({ needsYou: -1 })).reason).toBe('invalid_metric');
    expect(evaluateCognitiveLoadState(aggregate({ doneItems: -1 })).reason).toBe('invalid_metric');
    expect(evaluateCognitiveLoadState(aggregate({ needsYou: Number.NaN })).reason).toBe('invalid_metric');
    expect(evaluateCognitiveLoadState(aggregate({ doneItems: Number.POSITIVE_INFINITY })).reason).toBe('invalid_metric');
  });

  it('accepts domain granularity with domain subjects', () => {
    const result = evaluateCognitiveLoadState(aggregate({
      granularity: 'domain',
      subjectId: 'domain:customer_revenue',
      needsYou: 3,
      doneItems: 10
    }));
    expect(result).toMatchObject({
      state: 'strained',
      granularity: 'domain',
      subjectId: 'domain:customer_revenue',
      ratio: 0.3
    });
  });

  it('covers every declared cognitive load state in its result union', () => {
    const observed = new Set<CognitiveLoadState>([
      evaluateCognitiveLoadState(person()).state,
      evaluateCognitiveLoadState(person({ needsYouPerDay: 20 })).state,
      evaluateCognitiveLoadState(person({ needsYouPerDay: 40 })).state,
      evaluateCognitiveLoadState(person({ activeDays7d: 2 })).state
    ]);
    expect([...observed].sort()).toEqual([...COGNITIVE_LOAD_STATES].sort());
  });
});

describe('ai waste ratio boundaries', () => {
  it('accepts attribution at exactly 0.95 and rejects just below it', () => {
    const atThreshold = evaluateAiWasteRatio(waste({ attributionRatio: 0.95 }));
    expect(atThreshold.status).toBe('complete');
    expect(atThreshold.value).toBeCloseTo(0.2);

    const below = evaluateAiWasteRatio(waste({ attributionRatio: 0.949999 }));
    expect(below).toMatchObject({ status: 'unconfirmed', value: null, reason: 'attribution_below_threshold' });

    for (const attributionRatio of [-0.001, 1.001, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(evaluateAiWasteRatio(waste({ attributionRatio }))).toMatchObject({
        status: 'unconfirmed',
        value: null,
        reason: 'attribution_missing'
      });
    }
  });

  it('requires positive finite total tokens', () => {
    expect(evaluateAiWasteRatio(waste({ tauTotal: 0 })).reason).toBe('tau_total_non_positive');
    expect(evaluateAiWasteRatio(waste({ tauTotal: -0.001 })).reason).toBe('tau_total_non_positive');
    expect(evaluateAiWasteRatio(waste({ tauTotal: Number.NaN })).reason).toBe('tau_total_non_positive');
    expect(evaluateAiWasteRatio(waste({ tauTotal: Number.POSITIVE_INFINITY })).reason).toBe('tau_total_non_positive');
    expect(evaluateAiWasteRatio(waste({ tauTotal: undefined })).reason).toBe('tau_total_missing');
  });

  it('distinguishes partial from complete only when the idle/duplicate source is connected', () => {
    const partialNull = evaluateAiWasteRatio(waste({ tauIdleOrDupVerifyRun: null }));
    expect(partialNull).toMatchObject({
      status: 'partial',
      value: 0.1,
      reason: 'idle_or_dup_verify_not_connected',
      lowerBound: true
    });

    const partialUndefined = evaluateAiWasteRatio(waste({ tauIdleOrDupVerifyRun: undefined }));
    expect(partialUndefined).toMatchObject({
      status: 'partial',
      value: 0.1,
      reason: 'idle_or_dup_verify_not_connected'
    });

    const completeZero = evaluateAiWasteRatio(waste({ tauIdleOrDupVerifyRun: 0 }));
    expect(completeZero).toMatchObject({ status: 'complete', value: 0.1, reason: null, lowerBound: true });

    const complete = evaluateAiWasteRatio(waste());
    expect(complete).toMatchObject({ status: 'complete', value: 0.2, reason: null, lowerBound: true });
    expect(Object.isFrozen(complete)).toBe(true);
  });

  it('allows numerator equal to total and rejects any excess or negative component', () => {
    const equal = evaluateAiWasteRatio(waste({ tauTotal: 1000, tauLowOutputNoOutcome: 800, tauIdleOrDupVerifyRun: 200 }));
    expect(equal).toMatchObject({ status: 'complete', value: 1 });

    expect(evaluateAiWasteRatio(waste({ tauTotal: 1000, tauLowOutputNoOutcome: 800, tauIdleOrDupVerifyRun: 201 }))).toMatchObject({
      status: 'unconfirmed',
      value: null,
      reason: 'numerator_exceeds_denominator'
    });
    expect(evaluateAiWasteRatio(waste({ tauLowOutputNoOutcome: -0.001 })).reason).toBe('numerator_negative');
    expect(evaluateAiWasteRatio(waste({ tauIdleOrDupVerifyRun: -1 })).reason).toBe('numerator_negative');
    expect(evaluateAiWasteRatio(waste({ tauIdleOrDupVerifyRun: Number.NaN })).reason).toBe('numerator_negative');
    expect(evaluateAiWasteRatio(waste({ tauLowOutputNoOutcome: Number.POSITIVE_INFINITY })).reason).toBe('numerator_negative');
    expect(evaluateAiWasteRatio(waste({ tauLowOutputNoOutcome: null })).reason).toBe('numerator_missing');
  });

  it('requires a literal boolean true for exit log connection', () => {
    expect(evaluateAiWasteRatio(waste({ exitLogConnected: false })).reason).toBe('exit_log_not_connected');
    expect(evaluateAiWasteRatio(waste({ exitLogConnected: 1 as unknown as boolean })).reason).toBe('exit_log_not_connected');
    expect(evaluateAiWasteRatio(waste({ exitLogConnected: 'true' as unknown as boolean })).reason).toBe('exit_log_not_connected');
  });

  it('applies catalog subject-prefix boundaries to waste ratio', () => {
    const allowed = [
      'project:alpha',
      'domain:internal_ops',
      'agent:bot:sample',
      'agent:worker:sample',
      'org:example'
    ];
    for (const subjectId of allowed) {
      expect(evaluateAiWasteRatio(waste({ subjectId })).status).toBe('complete');
    }

    const rejected = [
      'person:alice',
      'agent:other:sample',
      'agent:bot:',
      'agent:worker:',
      'project:',
      'domain:',
      'org:',
      'org',
      'unknown:alpha'
    ];
    for (const subjectId of rejected) {
      expect(evaluateAiWasteRatio(waste({ subjectId }))).toMatchObject({
        status: 'unconfirmed',
        value: null,
        reason: 'subject_not_allowed',
        subjectId
      });
    }

    expect(evaluateAiWasteRatio(waste({ subjectId: '' }))).toMatchObject({
      status: 'unconfirmed',
      value: null,
      reason: 'invalid_input',
      subjectId: null
    });
  });
});
