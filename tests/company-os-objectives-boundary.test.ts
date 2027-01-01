import { describe, it, expect } from 'vitest';
import {
  CompanyOsObjectives,
  checkObjectiveReadiness,
  createCompanyOsObjectives
} from '../src/company-os-objectives.js';
import type { FoundationRevisionStore } from '../src/foundation-store.js';
import type { ObjectiveDefinition, VariableDefinition } from '../src/ontology-foundation.js';

const context = { principal: 'owner' };
const period = { from: '2026-01-01T00:00:00Z', until: '2026-02-01T00:00:00Z' };
const base = {
  revision: '1',
  adoptionState: 'approved',
  authorizedUses: ['judgment'],
  acl: { ownerId: 'owner', visibility: 'private', readerIds: [], writerIds: [] },
  storage: 'ontology',
  provenance: [{ sourceId: 'plan', sourceKind: 'document', evidenceIds: [] }],
  scope: { subjectIds: ['team'], validFrom: period.from }
} as const;

const variable: VariableDefinition = {
  ...base, type: 'variable', id: 'delay', meaning: 'Response delay',
  subject: 'team', valueKind: 'number', unit: 'minutes', aggregation: 'average',
  granularity: 'day', measurementMethod: 'Time to first reply'
};
const criterion = {
  variableRef: { type: 'variable', id: variable.id, revision: '1' },
  operator: 'at_most', target: 0
} as const;
const objective: ObjectiveDefinition = {
  ...base, type: 'objective', id: 'reply', meaning: 'Prompt replies',
  beneficiaryIds: ['team'], desiredState: 'No delay',
  criteria: [criterion], evaluationPeriod: period
};

function unexpected(): never {
  throw new Error('Readiness must only read individual records');
}

// Supply revisions oldest first so that latest and pinned reads can differ.
function store(...definitions: (ObjectiveDefinition | VariableDefinition)[]): FoundationRevisionStore {
  const records = definitions.map(definition => ({ definition, digest: 'test' }));
  return {
    async read({ type, id, revision }) {
      return records.find(({ definition: d }) =>
        d.type === type && d.id === id && d.revision === revision) ?? null;
    },
    async readLatest(type, id) {
      return records.slice().reverse().find(({ definition: d }) => d.type === type && d.id === id) ?? null;
    },
    create: unexpected, update: unexpected, list: unexpected, addRelation: unexpected
  };
}

describe('checkObjectiveReadiness', () => {
  it('does not guess a revision when latest lookup is unavailable', async () => {
    await expect(checkObjectiveReadiness({ read: unexpected }, objective.id, context))
      .resolves.toMatchObject({ ready: false, issues: [{ code: 'NOT_FOUND', path: 'id' }] });
  });

  it.each([
    ['desiredState', { desiredState: '' }],
    ['beneficiaryIds', { beneficiaryIds: [] }],
    ['criteria', { criteria: [] }],
    ['criteria[0].target', { criteria: [{ ...criterion, target: undefined }] }],
    ['evaluationPeriod', { evaluationPeriod: { ...period, until: period.from } }]
  ] as const)('rejects an incomplete or invalid %s', async (path, fields) => {
    const reader = store({ ...objective, ...fields }, variable);
    const code = path === 'evaluationPeriod' ? 'INVALID_FIELD' : 'MISSING_FIELD';
    await expect(checkObjectiveReadiness(reader, objective.id, context))
      .resolves.toMatchObject({
        ready: false, issues: expect.arrayContaining([expect.objectContaining({ code, path })])
      });
  });

  it('reports each failing criterion at its own index without falling back to latest', async () => {
    const reader = store({
      ...objective,
      criteria: [
        criterion,
        { ...criterion, variableRef: { ...criterion.variableRef, revision: '2' } },
        { ...criterion, operator: 'equals', target: false }
      ]
    }, variable);
    await expect(checkObjectiveReadiness(reader, objective.id, context)).resolves.toMatchObject({
      ready: false,
      issues: [
        { code: 'MISSING_VARIABLE_REVISION', path: 'criteria[1].variableRef' },
        { code: 'CRITERION_TYPE_MISMATCH', path: 'criteria[2]' }
      ]
    });
  });

  it('rejects a non-positive revision before reading the variable', async () => {
    const definition = {
      ...objective, criteria: [{ ...criterion, variableRef: { ...criterion.variableRef, revision: '0' } }]
    };
    const reader = { read: unexpected, readLatest: async () => ({ definition, digest: 'test' }) };
    const result = await checkObjectiveReadiness(reader, objective.id, context);
    expect(result.ready).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({
      code: 'INVALID_VARIABLE_REFERENCE', path: 'criteria[0].variableRef'
    }));
  });

  it('accepts exact period coverage and a zero target, but rejects a one-second gap', async () => {
    const check = (validUntil: string) => checkObjectiveReadiness(
      store(objective, { ...variable, scope: { ...variable.scope, validUntil } }), objective.id, context
    );
    await expect(check(period.until)).resolves.toEqual({ ready: true, issues: [] });
    await expect(check('2026-01-31T23:59:59Z')).resolves.toMatchObject({
      ready: false, issues: [{ code: 'CRITERION_PERIOD_MISMATCH', path: 'criteria[0].variableRef' }]
    });
  });
});

describe('CompanyOsObjectives', () => {
  it('keeps pinned revisions and other objectives ready after retirement', async () => {
    const other = { ...objective, id: 'other' };
    const api = createCompanyOsObjectives(store(
      objective, other, { ...objective, revision: '2', adoptionState: 'retired' },
      variable, { ...variable, revision: '2', adoptionState: 'retired' }
    ));
    expect(api).toBeInstanceOf(CompanyOsObjectives);
    const retired = { ready: false, issues: [{ code: 'UNAUTHORIZED_USE', path: 'adoptionState' }] };
    const ready = { ready: true, issues: [] };
    await expect(api.checkObjectiveReadiness(objective.id, context)).resolves.toMatchObject(retired);
    await expect(api.checkObjectiveReadiness(other.id, context)).resolves.toEqual(ready);
    await expect(api.checkObjectiveReadiness(objective.id, context, '1')).resolves.toEqual(ready);
    await expect(api.checkObjectiveReadiness(objective.id, context)).resolves.toMatchObject(retired);
  });
});
