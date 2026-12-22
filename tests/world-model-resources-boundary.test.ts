import { describe, it, expect } from 'vitest';
import {
  AGENT_ROLE_SCOPES,
  COGNITIVE_LOAD_STATES,
  MANAGEMENT_DOMAIN_KEYS,
  RESOURCE_DOMAINS,
  STANDARD_RESOURCE_VARIABLES,
  WORLD_MODEL_RESOURCE_CONTRACT_VERSION,
  evaluateCognitiveLoadState
} from '../src/world-model-resources.js';

describe('world-model resource contract v1', () => {
  it('publishes the exact domains, management keys, role scopes and load states', () => {
    expect(WORLD_MODEL_RESOURCE_CONTRACT_VERSION).toBe('brainbase.world-model-resources.v1');
    expect(RESOURCE_DOMAINS).toEqual(['human_cognitive', 'ai_token', 'resource_allocation']);
    expect(MANAGEMENT_DOMAIN_KEYS).toEqual(['customer_revenue', 'product_build', 'internal_ops', 'rd_exploration']);
    expect(AGENT_ROLE_SCOPES).toEqual(['bot', 'worker']);
    expect(COGNITIVE_LOAD_STATES).toEqual(['healthy', 'strained', 'overloaded', 'unconfirmed']);
  });

  it('maps each variable to its domain namespace and keeps agent scopes AI-only', () => {
    const namespaces = {
      human_cognitive: 'var.resource.human.',
      ai_token: 'var.resource.ai.',
      resource_allocation: 'var.allocation.'
    };
    expect(new Set(STANDARD_RESOURCE_VARIABLES.map(v => v.resourceDomain))).toEqual(new Set(RESOURCE_DOMAINS));
    for (const { id, resourceDomain, allowedSubjectPrefixes } of STANDARD_RESOURCE_VARIABLES) {
      expect(id.startsWith(namespaces[resourceDomain]), id).toBe(true);
      const agents = allowedSubjectPrefixes.filter(prefix => prefix.startsWith('agent:'));
      if (resourceDomain !== 'ai_token') {
        expect(agents, id).toEqual([]);
      } else if (id === 'var.resource.ai.lane_utilization_ratio') {
        expect(agents).toEqual(['agent:worker:']);
      } else if (id === 'var.resource.ai.quota_ttc_hours') {
        expect(agents).toEqual(['agent:']);
      } else {
        expect(agents, id).toEqual(AGENT_ROLE_SCOPES.map(role => `agent:${role}:`));
      }
    }
  });

  it('reserves the unitless state vocabulary for cognitive load', () => {
    const states = STANDARD_RESOURCE_VARIABLES.filter(v => v.valueKind === 'state');
    expect(states).toMatchObject([{
      id: 'var.resource.human.cognitive_load_state',
      unit: null,
      allowedStates: COGNITIVE_LOAD_STATES,
      allowedSubjectPrefixes: ['person:', 'project:', 'domain:']
    }]);
    expect(states[0].valueRange).toBeUndefined();
    for (const variable of STANDARD_RESOURCE_VARIABLES.filter(v => v.valueKind !== 'state')) {
      expect(variable.unit, variable.id).toBeTruthy();
      expect(variable.allowedStates, variable.id).toBeUndefined();
      expect(variable.valueRange?.min, variable.id).toBe(0);
    }
  });
});

const observation = {
  readStatus: 'ok',
  asOf: '2026-01-02T01:00:00Z',
  observedAt: '2026-01-02T00:00:00Z'
} as const;

describe('cognitive load boundaries', () => {
  const person = {
    ...observation,
    granularity: 'person',
    subjectId: 'person:sample',
    activeDays7d: 3,
    needsYouPerDay: 0,
    fragmentationHours: 0,
    nighttimeRatio: 0,
    decisionQueueDepth: 0
  } as const;

  it.each([
    ['needsYouPerDay', 19, 20, 'healthy', 'strained'],
    ['needsYouPerDay', 39, 40, 'strained', 'overloaded'],
    ['fragmentationHours', 5, 6, 'healthy', 'strained'],
    ['fragmentationHours', 9, 10, 'strained', 'overloaded'],
    ['nighttimeRatio', 0.099, 0.10, 'healthy', 'strained'],
    ['nighttimeRatio', 0.249, 0.25, 'strained', 'overloaded'],
    ['decisionQueueDepth', 9, 10, 'healthy', 'strained']
  ] as const)('%s changes state at %s → %s', (metric, below, threshold, before, at) => {
    expect(evaluateCognitiveLoadState({ ...person, [metric]: below }).state).toBe(before);
    expect(evaluateCognitiveLoadState({ ...person, [metric]: threshold }).state).toBe(at);
  });

  it('requires three active days even when a metric reaches overload', () => {
    const busy = { ...person, needsYouPerDay: 40 };
    expect(evaluateCognitiveLoadState({ ...busy, activeDays7d: 2 })).toMatchObject({
      state: 'unconfirmed', reason: 'insufficient_activity'
    });
    expect(evaluateCognitiveLoadState(busy).state).toBe('overloaded');
  });

  it.each([
    [29, 100, 'healthy', 0.29, null],
    [30, 100, 'strained', 0.30, null],
    [99, 100, 'strained', 0.99, null],
    [100, 100, 'overloaded', 1, null],
    [0, 0, 'unconfirmed', null, 'no_activity'],
    [1, 0, 'overloaded', null, null]
  ] as const)('evaluates domain demand %i with %i completed items', (needsYou, doneItems, state, ratio, reason) => {
    expect(evaluateCognitiveLoadState({
      ...observation, granularity: 'domain', subjectId: 'domain:product_build', needsYou, doneItems
    })).toMatchObject({ state, ratio, reason });
  });
});
