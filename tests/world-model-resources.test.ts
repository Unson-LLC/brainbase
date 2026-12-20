import { describe, expect, it } from 'vitest';
import { validateFoundationDefinition } from '../src/ontology-foundation.js';
import type { FoundationAcl, FoundationScope } from '../src/ontology-foundation.js';
import {
  createStandardResourceConstraintDefinition,
  createStandardResourceModelDefinition,
  createStandardResourceVariableDefinition,
  evaluateAiWasteRatio,
  evaluateCognitiveLoadState,
  findMissingRequiredResourceConstraints,
  normalizeWorldBusinessResources,
  STANDARD_RESOURCE_CONSTRAINTS,
  STANDARD_RESOURCE_MODELS,
  STANDARD_RESOURCE_REQUIRED_CONSTRAINT_IDS,
  STANDARD_RESOURCE_V1_REQUIRED_VARIABLE_IDS,
  STANDARD_RESOURCE_VARIABLES,
  WORLD_MODEL_RESOURCE_CONTRACT_VERSION,
  WORLD_RESOURCE_LOAD_CONTRACT_VERSION,
  WorldModelResourceContractError
} from '../src/world-model-resources.js';
import type {
  AggregateCognitiveLoadInput,
  AiWasteRatioInput,
  PersonCognitiveLoadInput
} from '../src/world-model-resources.js';

const acl: FoundationAcl = {
  ownerId: 'org:example',
  visibility: 'organization',
  readerIds: ['org:example'],
  writerIds: ['person:owner']
};

function scopeFor(prefix: string): FoundationScope {
  const subject = prefix.endsWith(':') ? `${prefix}sample` : prefix;
  return { subjectIds: [subject], validFrom: '2026-12-01T00:00:00Z' };
}

const asOf = '2026-12-10T01:00:00Z';
const fresh = '2026-12-10T00:00:00Z';

function person(overrides: Partial<PersonCognitiveLoadInput> = {}): PersonCognitiveLoadInput {
  return {
    granularity: 'person',
    subjectId: 'person:owner',
    readStatus: 'ok',
    asOf,
    observedAt: fresh,
    activeDays7d: 7,
    needsYouPerDay: 5,
    fragmentationHours: 3,
    nighttimeRatio: 0.05,
    decisionQueueDepth: 2,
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
    needsYou: 2,
    doneItems: 10,
    ...overrides
  } as AggregateCognitiveLoadInput;
}

function waste(overrides: Partial<AiWasteRatioInput> = {}): AiWasteRatioInput {
  return {
    subjectId: 'domain:internal_ops',
    tauTotal: 1000,
    tauLowOutputNoOutcome: 128,
    tauIdleOrDupVerifyRun: 200,
    attributionRatio: 1,
    exitLogConnected: true,
    ...overrides
  };
}

describe('world-model-resources catalog', () => {
  it('exposes the v1 contract versions', () => {
    expect(WORLD_MODEL_RESOURCE_CONTRACT_VERSION).toBe('brainbase.world-model-resources.v1');
    expect(WORLD_RESOURCE_LOAD_CONTRACT_VERSION).toBe('world-resource-load.v1');
  });

  it('has 19 unique scalar-only variables and the minimal v1 required set of 8', () => {
    expect(STANDARD_RESOURCE_VARIABLES).toHaveLength(19);
    expect(new Set(STANDARD_RESOURCE_VARIABLES.map((entry) => entry.id)).size).toBe(19);
    expect(STANDARD_RESOURCE_VARIABLES.every((entry) => entry.scalarOnly === true)).toBe(true);
    expect([...STANDARD_RESOURCE_V1_REQUIRED_VARIABLE_IDS].sort()).toEqual([
      'var.allocation.ai_share_actual',
      'var.allocation.human_share_actual',
      'var.resource.ai.shadow_compute_usd',
      'var.resource.ai.token_consumed',
      'var.resource.ai.waste_ratio',
      'var.resource.human.cognitive_load_state',
      'var.resource.human.decision_queue_depth',
      'var.resource.human.override_ratio'
    ]);
  });

  it.each(STANDARD_RESOURCE_VARIABLES.map((entry) => [entry.id, entry] as const))(
    '%s passes validateFoundationDefinition for draft, judgment, and evaluation',
    (id, entry) => {
      const definition = createStandardResourceVariableDefinition(id, {
        acl,
        scope: scopeFor(entry.allowedSubjectPrefixes[0])
      });
      for (const use of ['draft', 'judgment', 'evaluation'] as const) {
        const result = validateFoundationDefinition(definition, { use });
        expect(result.issues).toEqual([]);
        expect(result.valid).toBe(true);
      }
    }
  );

  it('rejects unknown ids, subjects outside the allowed prefixes, and immutable overrides', () => {
    expect(() => createStandardResourceVariableDefinition('var.resource.unknown', { acl, scope: scopeFor('org:') }))
      .toThrow(WorldModelResourceContractError);
    expect(() => createStandardResourceVariableDefinition('var.resource.human.fragmentation_hours', {
      acl,
      scope: scopeFor('project:')
    })).toThrow(/does not accept subject/);
    expect(() => createStandardResourceVariableDefinition('var.resource.ai.shadow_compute_usd', {
      acl,
      scope: scopeFor('org:'),
      unit: 'jpy'
    } as never)).toThrow(/cannot be overridden/);
  });

  it('standard Models default to hypothesis and validate as unverified', () => {
    expect(STANDARD_RESOURCE_MODELS.map((model) => model.id)).toEqual([
      'model.resource.cognitive_bottleneck_amplification',
      'model.resource.allocation_drift_to_outcome'
    ]);
    for (const model of STANDARD_RESOURCE_MODELS) {
      const definition = createStandardResourceModelDefinition(model.id, { acl, scope: scopeFor('org:') });
      expect(definition.epistemicState).toBe('hypothesis');
      const result = validateFoundationDefinition(definition, { use: 'judgment' });
      expect(result.valid).toBe(true);
      expect(result.status).toBe('unverified');
    }
  });

  it('standard Constraints validate with an explicit decision basis', () => {
    expect(STANDARD_RESOURCE_CONSTRAINTS.map((constraint) => constraint.id)).toEqual([
      'constraint.resource.human_overload_guard',
      'constraint.resource.lv3_boundary_integrity',
      'constraint.resource.ai_waste_circuit_breaker'
    ]);
    for (const constraint of STANDARD_RESOURCE_CONSTRAINTS) {
      const definition = createStandardResourceConstraintDefinition(constraint.id, {
        acl,
        scope: scopeFor('org:'),
        appliesTo: ['org:example'],
        adoptionBasis: [{ id: 'decision:resource-guard', type: 'decision', revision: '1' }]
      });
      expect(validateFoundationDefinition(definition, { use: 'judgment' }).valid).toBe(true);
    }
  });
});

describe('evaluateCognitiveLoadState', () => {
  it('applies person max-severity rules with advisories kept separate', () => {
    expect(evaluateCognitiveLoadState(person()).state).toBe('healthy');
    expect(evaluateCognitiveLoadState(person({ decisionQueueDepth: 10 })).state).toBe('strained');
    const overloaded = evaluateCognitiveLoadState(person({
      needsYouPerDay: 79.1,
      fragmentationHours: 13.5,
      nighttimeRatio: 0.358,
      promptCharsMedian: 954,
      pingpongRate: 0.361
    }));
    expect(overloaded.state).toBe('overloaded');
    expect(overloaded.advisories.map((advisory) => advisory.code)).toEqual(['PROMPT_CHARS_MEDIAN_HIGH', 'PINGPONG_RATE_HIGH']);
    expect(overloaded.advisories.every((advisory) => advisory.coOccursWithOverload)).toBe(true);
    expect(overloaded.epistemicState).toBe('hypothesis');
  });

  it('applies project/domain ratio rules', () => {
    expect(evaluateCognitiveLoadState(aggregate({ needsYou: 2, doneItems: 10 })).state).toBe('healthy');
    expect(evaluateCognitiveLoadState(aggregate({ needsYou: 3, doneItems: 10 })).state).toBe('strained');
    expect(evaluateCognitiveLoadState(aggregate({ needsYou: 10, doneItems: 10 })).state).toBe('overloaded');
    const noDone = evaluateCognitiveLoadState(aggregate({ granularity: 'domain', subjectId: 'domain:internal_ops', needsYou: 4, doneItems: 0 }));
    expect(noDone.state).toBe('overloaded');
    expect(noDone.ratio).toBeNull();
  });
});

describe('evaluateAiWasteRatio', () => {
  it('returns complete when both numerator sources are connected', () => {
    const result = evaluateAiWasteRatio(waste());
    expect(result.status).toBe('complete');
    expect(result.value).toBeCloseTo(0.328);
  });

  it('returns partial when tau_idle_or_dup_verify_run is not connected', () => {
    const result = evaluateAiWasteRatio(waste({ tauIdleOrDupVerifyRun: null }));
    expect(result).toMatchObject({ status: 'partial', reason: 'idle_or_dup_verify_not_connected' });
    expect(result.value).toBeCloseTo(0.128);
  });

  it('returns unconfirmed with null for subjects the standard catalog does not allow', () => {
    for (const subjectId of ['person:alice', 'agent:other:x', 'project:', 'org', 'unknown:alpha']) {
      for (const idle of [200, null]) {
        const result = evaluateAiWasteRatio(waste({ subjectId, tauIdleOrDupVerifyRun: idle }));
        expect(result).toMatchObject({ status: 'unconfirmed', value: null, reason: 'subject_not_allowed', subjectId });
      }
    }
  });

  it('keeps evaluating every subject prefix the standard catalog allows', () => {
    for (const subjectId of ['project:alpha', 'domain:internal_ops', 'agent:bot:a', 'agent:worker:b', 'org:example']) {
      const complete = evaluateAiWasteRatio(waste({ subjectId }));
      expect(complete.status).toBe('complete');
      expect(complete.value).toBeCloseTo(0.328);
      const partial = evaluateAiWasteRatio(waste({ subjectId, tauIdleOrDupVerifyRun: null }));
      expect(partial.status).toBe('partial');
      expect(partial.value).toBeCloseTo(0.128);
    }
  });
});

describe('negative: fail-closed (never 0 / healthy)', () => {
  it('(1) missing / stale / insufficient activity / divide-by-zero / attribution<95% become unconfirmed or null', () => {
    const cognitiveCases = [
      person({ readStatus: 'missing' }),
      person({ readStatus: 'read_failed' }),
      person({ observedAt: null }),
      person({ observedAt: '2026-12-09T00:59:59Z' }),
      person({ observedAt: 'yesterday' }),
      person({ activeDays7d: 2 }),
      person({ needsYouPerDay: undefined }),
      person({ nighttimeRatio: Number.NaN }),
      aggregate({ needsYou: 0, doneItems: 0 }),
      aggregate({ needsYou: undefined })
    ];
    for (const input of cognitiveCases) {
      const result = evaluateCognitiveLoadState(input);
      expect(result.state).toBe('unconfirmed');
      expect(result.reason).not.toBeNull();
      expect(result.ratio).toBeNull();
    }
    expect(evaluateCognitiveLoadState(person({ observedAt: '2026-12-09T00:59:59Z' })).reason).toBe('stale');
    expect(evaluateCognitiveLoadState(person({ activeDays7d: 2 })).reason).toBe('insufficient_activity');
    expect(evaluateCognitiveLoadState(aggregate({ needsYou: 0, doneItems: 0 })).reason).toBe('no_activity');

    const wasteCases: Array<[Partial<AiWasteRatioInput>, string]> = [
      [{ tauTotal: 0 }, 'tau_total_non_positive'],
      [{ tauTotal: -1 }, 'tau_total_non_positive'],
      [{ tauTotal: undefined }, 'tau_total_missing'],
      [{ attributionRatio: 0.9499 }, 'attribution_below_threshold'],
      [{ attributionRatio: null }, 'attribution_missing'],
      [{ exitLogConnected: false }, 'exit_log_not_connected'],
      [{ tauLowOutputNoOutcome: -5 }, 'numerator_negative'],
      [{ tauIdleOrDupVerifyRun: Number.NaN }, 'numerator_negative'],
      [{ tauLowOutputNoOutcome: 900, tauIdleOrDupVerifyRun: 200 }, 'numerator_exceeds_denominator']
    ];
    for (const [overrides, reason] of wasteCases) {
      const result = evaluateAiWasteRatio(waste(overrides));
      expect(result.status).toBe('unconfirmed');
      expect(result.value).toBeNull();
      expect(result.reason).toBe(reason);
    }
  });

  it('(2) person and project thresholds do not cross', () => {
    // 50 needs-you would be overloaded under the person rule (>=40), but a project uses r = 50/200 = 0.25.
    expect(evaluateCognitiveLoadState(aggregate({ needsYou: 50, doneItems: 200 })).state).toBe('healthy');
    // r = 1.0 would be overloaded for a project; a person with 20 needs-you/day is only strained.
    expect(evaluateCognitiveLoadState(person({ needsYouPerDay: 20 })).state).toBe('strained');
    // Runtime crossover (untyped callers) is refused instead of silently mixing rules.
    const personWithAggregate = { ...person(), needsYou: 50, doneItems: 1 } as unknown as PersonCognitiveLoadInput;
    expect(evaluateCognitiveLoadState(personWithAggregate)).toMatchObject({
      state: 'unconfirmed',
      reason: 'granularity_field_crossover'
    });
    const projectWithPerson = { ...aggregate(), needsYouPerDay: 80 } as unknown as AggregateCognitiveLoadInput;
    expect(evaluateCognitiveLoadState(projectWithPerson).reason).toBe('granularity_field_crossover');
    const wrongPrefix = { ...person(), subjectId: 'project:alpha' } as unknown as PersonCognitiveLoadInput;
    expect(evaluateCognitiveLoadState(wrongPrefix).reason).toBe('subject_granularity_mismatch');
  });

  it('(3) normalizeWorldBusinessResources maps invalid types / NaN / undefined to null or unconfirmed, never 0', () => {
    const normalized = normalizeWorldBusinessResources({
      status: 'complete',
      human_cognitive: {
        state: 'calm',
        decision_queue_depth: Number.NaN,
        override_ratio: '0.4',
        fragmentation_hours: undefined,
        interruption_rate: -1,
        share_actual: 0.767
      },
      ai_token: {
        state: 'healthy',
        token_consumed: Number.POSITIVE_INFINITY,
        shadow_compute_usd: null,
        waste_ratio: 1.5,
        share_actual: 0.545
      }
    });
    expect(normalized.status).toBe('partial');
    expect(normalized.human_cognitive).toEqual({
      state: 'unconfirmed',
      decision_queue_depth: null,
      override_ratio: null,
      fragmentation_hours: null,
      interruption_rate: null,
      share_planned: null,
      share_actual: 0.767
    });
    expect(normalized.ai_token).toMatchObject({
      state: 'healthy',
      token_consumed: null,
      shadow_compute_usd: null,
      waste_ratio: null,
      share_actual: 0.545
    });
    const values = [
      ...Object.values(normalized.human_cognitive ?? {}),
      ...Object.values(normalized.ai_token ?? {})
    ];
    expect(values).not.toContain(0);

    expect(normalizeWorldBusinessResources(undefined)).toMatchObject({ status: 'not_connected', human_cognitive: null, ai_token: null });
    expect(normalizeWorldBusinessResources(Number.NaN)).toMatchObject({ status: 'failed', human_cognitive: null, ai_token: null });
    expect(normalizeWorldBusinessResources({ human_cognitive: 'x', ai_token: 3 }).status).toBe('failed');
    expect(normalizeWorldBusinessResources({ contract: 'world-resource-load.v0' }).status).toBe('failed');
    expect(normalizeWorldBusinessResources({ status: 'not_connected', human_cognitive: { state: 'healthy' } }))
      .toMatchObject({ status: 'not_connected', human_cognitive: null });

    // An explicit 0 is a real measurement and is kept; it is only never invented.
    const zero = normalizeWorldBusinessResources({
      human_cognitive: { state: 'healthy', decision_queue_depth: 0, override_ratio: 0.1, fragmentation_hours: 2, interruption_rate: 1, share_planned: 0.2, share_actual: 0.2 },
      ai_token: { state: 'healthy', token_consumed: 10, shadow_compute_usd: 1, lane_utilization_ratio: 0.5, waste_ratio: 0.1, input_output_ratio: 3, share_planned: 0.2, share_actual: 0.2 }
    });
    expect(zero.status).toBe('complete');
    expect(zero.human_cognitive?.decision_queue_depth).toBe(0);
  });

  it('(4) shadow_compute_usd is fixed as nonAdditiveWithCashLedger: true and immutable', () => {
    const shadow = STANDARD_RESOURCE_VARIABLES.find((entry) => entry.id === 'var.resource.ai.shadow_compute_usd');
    expect(shadow?.nonAdditiveWithCashLedger).toBe(true);
    expect(shadow?.unit).toBe('usd');
    expect(Object.isFrozen(shadow)).toBe(true);
    expect(Object.isFrozen(STANDARD_RESOURCE_VARIABLES)).toBe(true);
    expect(() => {
      (shadow as { nonAdditiveWithCashLedger?: boolean }).nonAdditiveWithCashLedger = false;
    }).toThrow(TypeError);
    expect(shadow?.nonAdditiveWithCashLedger).toBe(true);
    expect(STANDARD_RESOURCE_VARIABLES.filter((entry) => entry.nonAdditiveWithCashLedger).map((entry) => entry.id))
      .toEqual(['var.resource.ai.shadow_compute_usd']);
  });

  it('(5) lv3_boundary_integrity is in the required constraint set with a == 0.0 hard threshold', () => {
    expect(STANDARD_RESOURCE_REQUIRED_CONSTRAINT_IDS).toContain('constraint.resource.lv3_boundary_integrity');
    expect(STANDARD_RESOURCE_REQUIRED_CONSTRAINT_IDS).toContain('constraint.resource.human_overload_guard');
    const lv3 = STANDARD_RESOURCE_CONSTRAINTS.find((entry) => entry.id === 'constraint.resource.lv3_boundary_integrity');
    expect(lv3).toMatchObject({ hard: true, hardThreshold: { operator: 'equals', value: 0 } });
    expect(findMissingRequiredResourceConstraints(['constraint.resource.human_overload_guard']))
      .toEqual(['constraint.resource.lv3_boundary_integrity']);
    expect(findMissingRequiredResourceConstraints([...STANDARD_RESOURCE_REQUIRED_CONSTRAINT_IDS])).toEqual([]);
  });
});

describe('negative: RFC3339 calendar validity (no silent rollover)', () => {
  it.each([
    '2026-02-30T00:00:00Z',
    '2026-04-31T00:00:00Z',
    '2025-02-29T00:00:00Z',
    '2026-13-01T00:00:00Z',
    '2026-12-09T24:00:00Z',
    '2026-02-30T00:00:00+09:00'
  ])('rejects non-existent timestamp %s as invalid_timestamp', (observedAt) => {
    const result = evaluateCognitiveLoadState(person({ observedAt }));
    expect(result.state).toBe('unconfirmed');
    expect(result.reason).toBe('invalid_timestamp');
    expect(result.ratio).toBeNull();
  });

  it('rejects a non-existent asOf as invalid_timestamp', () => {
    const result = evaluateCognitiveLoadState(person({ asOf: '2026-02-30T00:00:00Z', observedAt: '2026-02-28T00:00:00Z' }));
    expect(result.reason).toBe('invalid_timestamp');
  });

  it('accepts the leap day 2024-02-29', () => {
    const result = evaluateCognitiveLoadState(
      person({ asOf: '2024-02-29T01:00:00Z', observedAt: '2024-02-29T00:00:00Z' })
    );
    expect(result.reason).not.toBe('invalid_timestamp');
    expect(result.state).not.toBe('unconfirmed');
  });

  it('judges calendar validity on as-written fields, then applies the offset', () => {
    // 2026-02-28T23:30:00-01:00 is 2026-03-01T00:30:00Z; the written date is valid.
    const result = evaluateCognitiveLoadState(
      person({ asOf: '2026-03-01T01:00:00Z', observedAt: '2026-02-28T23:30:00-01:00' })
    );
    expect(result.reason).not.toBe('invalid_timestamp');
    expect(result.state).not.toBe('unconfirmed');
  });
});

describe('definition builders do not freeze or alias caller input', () => {
  function freshContext() {
    const callerAcl: FoundationAcl = {
      ownerId: 'org:example',
      visibility: 'organization',
      readerIds: ['org:example'],
      writerIds: ['person:owner']
    };
    const callerScope: FoundationScope = { subjectIds: ['person:owner'], validFrom: '2026-12-01T00:00:00Z' };
    const callerProvenance = [{ sourceId: 'doc:resource-spec', sourceKind: 'document' as const, evidenceIds: ['ev:1'] }];
    return { callerAcl, callerScope, callerProvenance };
  }

  function expectCallerInputMutable(
    callerAcl: FoundationAcl,
    callerScope: FoundationScope,
    callerProvenance: Array<{ evidenceIds: string[] }>
  ): void {
    expect(Object.isFrozen(callerAcl)).toBe(false);
    expect(Object.isFrozen(callerAcl.readerIds)).toBe(false);
    expect(Object.isFrozen(callerScope)).toBe(false);
    expect(Object.isFrozen(callerScope.subjectIds)).toBe(false);
    expect(Object.isFrozen(callerProvenance[0])).toBe(false);
    expect(() => {
      callerScope.validUntil = '2027-01-01T00:00:00Z';
      (callerAcl.readerIds as string[]).push('person:late-reader');
      (callerScope.subjectIds as string[]).push('person:late-subject');
      callerProvenance[0].evidenceIds.push('ev:late');
    }).not.toThrow();
  }

  it('Variable: returns a frozen definition and leaves acl/scope/provenance mutable and unaliased', () => {
    const { callerAcl, callerScope, callerProvenance } = freshContext();
    const definition = createStandardResourceVariableDefinition('var.resource.human.decision_queue_depth', {
      acl: callerAcl,
      scope: callerScope,
      provenance: callerProvenance
    });
    expect(Object.isFrozen(definition)).toBe(true);
    expect(Object.isFrozen(definition.acl)).toBe(true);
    expect(Object.isFrozen(definition.scope.subjectIds)).toBe(true);
    expect(Object.isFrozen(definition.provenance[0])).toBe(true);
    expectCallerInputMutable(callerAcl, callerScope, callerProvenance);
    expect(definition.scope.validUntil).toBeUndefined();
    expect(definition.scope.subjectIds).toEqual(['person:owner']);
    expect(definition.acl.readerIds).toEqual(['org:example']);
    expect(definition.provenance[0].evidenceIds).toEqual(['ev:1']);
  });

  it('Model: returns a frozen definition and leaves acl/scope/applicability/provenance mutable', () => {
    const { callerAcl, callerScope, callerProvenance } = freshContext();
    callerScope.subjectIds = ['org:example'];
    const callerApplicability: FoundationScope = { subjectIds: ['org:example'], validFrom: '2026-12-01T00:00:00Z' };
    const definition = createStandardResourceModelDefinition('model.resource.cognitive_bottleneck_amplification', {
      acl: callerAcl,
      scope: callerScope,
      provenance: callerProvenance,
      applicability: callerApplicability
    });
    expect(Object.isFrozen(definition)).toBe(true);
    expect(Object.isFrozen(definition.applicability)).toBe(true);
    expectCallerInputMutable(callerAcl, callerScope, callerProvenance);
    expect(Object.isFrozen(callerApplicability)).toBe(false);
    expect(Object.isFrozen(callerApplicability.subjectIds)).toBe(false);
    (callerApplicability.subjectIds as string[]).push('org:other');
    expect(definition.applicability.subjectIds).toEqual(['org:example']);

    // Without explicit applicability, the scope fallback is also copied, not aliased.
    const fallback = freshContext();
    fallback.callerScope.subjectIds = ['org:example'];
    const fallbackDefinition = createStandardResourceModelDefinition('model.resource.cognitive_bottleneck_amplification', {
      acl: fallback.callerAcl,
      scope: fallback.callerScope
    });
    expect(Object.isFrozen(fallback.callerScope)).toBe(false);
    expect(fallbackDefinition.applicability).not.toBe(fallback.callerScope);
  });

  it('Constraint: returns a frozen definition and leaves acl/scope/provenance/adoptionBasis mutable', () => {
    const { callerAcl, callerScope, callerProvenance } = freshContext();
    callerScope.subjectIds = ['org:example'];
    const callerBasis = [{ id: 'decision:resource-guard', type: 'decision' as const, revision: '1' }];
    const definition = createStandardResourceConstraintDefinition('constraint.resource.human_overload_guard', {
      acl: callerAcl,
      scope: callerScope,
      provenance: callerProvenance,
      appliesTo: ['org:example'],
      adoptionBasis: callerBasis
    });
    expect(Object.isFrozen(definition)).toBe(true);
    expect(Object.isFrozen(definition.adoptionBasis[0])).toBe(true);
    expectCallerInputMutable(callerAcl, callerScope, callerProvenance);
    expect(Object.isFrozen(callerBasis[0])).toBe(false);
  });
});

describe('RFC3339 edge cases: early years and sub-millisecond ordering', () => {
  it('accepts years 0000-0099 instead of mapping them to 1900-1999', () => {
    const result = evaluateCognitiveLoadState(
      person({ asOf: '0050-03-01T01:00:00Z', observedAt: '0050-03-01T00:00:00Z' })
    );
    expect(result.reason).not.toBe('invalid_timestamp');
    expect(result.state).not.toBe('unconfirmed');
    expect(evaluateCognitiveLoadState(person({ asOf: '0000-01-01T01:00:00Z', observedAt: '0000-01-01T00:00:00Z' })).reason)
      .not.toBe('invalid_timestamp');
  });

  it('rejects non-existent early-year dates (0099-02-29 is not a leap day)', () => {
    expect(evaluateCognitiveLoadState(person({ asOf: '0099-03-01T00:00:00Z', observedAt: '0099-02-29T00:00:00Z' })).reason)
      .toBe('invalid_timestamp');
  });

  it('treats an observation later within the same millisecond as future (invalid_timestamp)', () => {
    const result = evaluateCognitiveLoadState(
      person({ asOf: '2026-12-10T00:00:00.000001Z', observedAt: '2026-12-10T00:00:00.000002Z' })
    );
    expect(result.state).toBe('unconfirmed');
    expect(result.reason).toBe('invalid_timestamp');
  });

  it('accepts an equal or earlier sub-millisecond observation', () => {
    expect(
      evaluateCognitiveLoadState(person({ asOf: '2026-12-10T00:00:00.000002Z', observedAt: '2026-12-10T00:00:00.000001Z' })).state
    ).toBe('healthy');
    expect(
      evaluateCognitiveLoadState(person({ asOf: '2026-12-10T00:00:00.000000001Z', observedAt: '2026-12-10T00:00:00.000000001Z' })).state
    ).toBe('healthy');
  });

  it('keeps the 24h staleness boundary exact at nanosecond precision', () => {
    expect(evaluateCognitiveLoadState(person({ asOf: '2026-12-10T00:00:00Z', observedAt: '2026-12-09T00:00:00Z' })).reason)
      .not.toBe('stale');
    expect(evaluateCognitiveLoadState(person({ asOf: '2026-12-10T00:00:00Z', observedAt: '2026-12-08T23:59:59.999999999Z' })).reason)
      .toBe('stale');
  });
});
