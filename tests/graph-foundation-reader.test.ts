import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createGraphFoundationReaders,
  GRAPH_PHILOSOPHY_LIST_SQL,
  type GraphFoundationHistoryRow,
  type GraphFoundationQuery
} from '../src/graph-foundation-reader.js';
import { digestFoundationDefinition } from '../src/foundation-catalog.js';
import { philosophyRevisionDigest } from '../src/philosophy-revision-reader.js';
import type { FoundationDefinition } from '../src/ontology-foundation.js';

const validFrom = '2026-01-01T00:00:00.000Z';
const projectScope = { type: 'project' as const, id: 'project-1' };

function foundationDefinition(overrides: Partial<FoundationDefinition> = {}): FoundationDefinition {
  return {
    id: 'objective-1',
    type: 'objective',
    revision: '1',
    meaning: 'Keep the service useful to its operators',
    adoptionState: 'draft',
    authorizedUses: ['draft', 'judgment'],
    acl: { ownerId: 'alice', visibility: 'private', readerIds: [], writerIds: [] },
    storage: 'candidate',
    provenance: [{ sourceId: 'source-1', sourceKind: 'document', evidenceIds: [] }],
    scope: { subjectIds: ['project-1'], validFrom },
    beneficiaryIds: ['team-1'],
    desiredState: 'Operators can continue using the service',
    criteria: [],
    evaluationPeriod: { from: validFrom, until: '2026-12-31T00:00:00.000Z' },
    ...overrides
  } as FoundationDefinition;
}

function storageDigest(payload: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex')}`;
}

function foundationRow(options: {
  history?: FoundationDefinition;
  current?: FoundationDefinition;
  historyProjectId?: string;
  currentProjectId?: string;
  currentProjectCode?: string;
  currentVisible?: boolean;
  active?: boolean;
  digestValid?: boolean;
} = {}): GraphFoundationHistoryRow {
  const history = options.history ?? foundationDefinition();
  const current = options.current ?? history;
  const payload = { foundation: history };
  return {
    entity_id: history.id,
    entity_type: history.type,
    revision: history.revision,
    payload,
    project_id: options.historyProjectId ?? 'project-1',
    storage_digest: storageDigest(payload),
    storage_digest_valid: options.digestValid ?? true,
    current_entity_id: current.id,
    current_entity_type: current.type,
    current_payload: { foundation: current },
    current_project_id: options.currentProjectId ?? 'project-1',
    current_project_code: options.currentProjectCode ?? 'project-1',
    current_lifecycle_status: options.active === false ? 'retired' : 'active',
    current_visible: options.currentVisible ?? true
  };
}

function queryReturning(row: GraphFoundationHistoryRow | null, calls: Array<{ text: string; values: readonly unknown[] }> = []): GraphFoundationQuery {
  return async (text, values) => {
    calls.push({ text, values });
    return { rows: row === null ? [] : [row] };
  };
}

function trustedContext() {
  return {
    principal: 'alice',
    scope: { subjectIds: ['project-1', 'org-1'], validFrom }
  } as const;
}

describe('Graph foundation history reader', () => {
  it('reads an immutable foundation payload through the current active Graph row', async () => {
    const calls: Array<{ text: string; values: readonly unknown[] }> = [];
    const definition = foundationDefinition();
    const { store } = createGraphFoundationReaders({ context: trustedContext(), query: queryReturning(foundationRow(), calls) });

    await expect(store.read({ id: definition.id, type: definition.type, revision: definition.revision }, trustedContext())).resolves.toEqual({
      definition,
      digest: digestFoundationDefinition(definition)
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.values).toEqual(['objective-1', 'objective', '1']);
    expect(calls[0]!.text).toContain('storage_digest_valid');
    expect(calls[0]!.text).toContain('public.graph_entities');
    expect(calls[0]!.text).toContain('public.projects');
  });

  it('projects only the approved objective detail fields from the immutable payload', async () => {
    const definition = foundationDefinition();
    const payload = {
      foundation: definition,
      title: 'Improve operator continuity',
      criteria_text: 'Operators can complete the workflow',
      beneficiary_description: 'The operators who rely on the service',
      evaluation_period_note: 'Review at the end of each quarter',
      evaluator_note: 'The operations lead reviews the record',
      current_state: 'Recorded state at import time',
      private_secret: 'must never be projected'
    };
    const row = { ...foundationRow(), payload, storage_digest: storageDigest(payload) };
    const { store } = createGraphFoundationReaders({ context: trustedContext(), query: queryReturning(row) });

    await expect(store.read({ id: definition.id, type: definition.type, revision: definition.revision }, trustedContext())).resolves.toEqual({
      definition,
      digest: digestFoundationDefinition(definition),
      details: {
        title: 'Improve operator continuity',
        criteria_text: 'Operators can complete the workflow',
        beneficiary_description: 'The operators who rely on the service',
        evaluation_period_note: 'Review at the end of each quarter',
        evaluator_note: 'The operations lead reviews the record',
        current_state: 'Recorded state at import time'
      }
    });
  });

  it('projects only a world model\'s own applicability words beside its definition', async () => {
    const definition = foundationDefinition({
      id: 'model-1', type: 'model', beneficiaryIds: undefined, desiredState: undefined, criteria: undefined, evaluationPeriod: undefined,
      epistemicState: 'hypothesis', validationState: 'unverified', inputVariableRefs: [], outputVariableRefs: [],
      applicability: { subjectIds: ['project-1'], validFrom }, relationship: 'r', uncertainty: 'u'
    } as Partial<FoundationDefinition>);
    const payload = { foundation: definition, applicability_text: 'AI生成資料・要約・提案書', title: 'not a model detail', private_secret: 'never projected' };
    const row = { ...foundationRow({ history: definition, current: definition }), payload, storage_digest: storageDigest(payload) };
    const { store } = createGraphFoundationReaders({ context: trustedContext(), query: queryReturning(row) });

    await expect(store.read({ id: 'model-1', type: 'model', revision: '1' }, trustedContext())).resolves.toEqual({
      definition,
      digest: digestFoundationDefinition(definition),
      details: { applicability_text: 'AI生成資料・要約・提案書' }
    });
  });

  it('rejects a read whose supplied principal is different from the trusted context', async () => {
    const calls: Array<{ text: string; values: readonly unknown[] }> = [];
    const { store } = createGraphFoundationReaders({ context: trustedContext(), query: queryReturning(foundationRow(), calls) });

    await expect(store.read({ id: 'objective-1', type: 'objective', revision: '1' }, { principal: 'mallory' })).rejects.toMatchObject({
      code: 'authorization_denied'
    });
    expect(calls).toHaveLength(0);
  });

  it('fails closed when the current row is hidden, inactive, or ACL-revoked', async () => {
    const hidden = createGraphFoundationReaders({
      context: trustedContext(),
      query: queryReturning(foundationRow({ currentVisible: false }))
    });
    await expect(hidden.store.read({ id: 'objective-1', type: 'objective', revision: '1' }, trustedContext())).rejects.toMatchObject({
      code: 'authorization_denied'
    });

    const inactive = createGraphFoundationReaders({
      context: trustedContext(),
      query: queryReturning(foundationRow({ active: false }))
    });
    await expect(inactive.store.read({ id: 'objective-1', type: 'objective', revision: '1' }, trustedContext())).rejects.toMatchObject({
      code: 'authorization_denied'
    });

    const revokedDefinition = foundationDefinition({ acl: { ownerId: 'bob', visibility: 'private', readerIds: [], writerIds: [] } });
    const revoked = createGraphFoundationReaders({
      context: trustedContext(),
      query: queryReturning(foundationRow({ history: revokedDefinition, current: revokedDefinition }))
    });
    await expect(revoked.store.read({ id: 'objective-1', type: 'objective', revision: '1' }, trustedContext())).rejects.toMatchObject({
      code: 'authorization_denied'
    });
  });

  it('rejects tampered storage, malformed definitions, and a moved current project', async () => {
    const tampered = createGraphFoundationReaders({
      context: trustedContext(),
      query: queryReturning(foundationRow({ digestValid: false }))
    });
    await expect(tampered.store.read({ id: 'objective-1', type: 'objective', revision: '1' }, trustedContext())).rejects.toMatchObject({
      code: 'corrupt_catalog'
    });

    const malformed = foundationDefinition({ meaning: '' });
    const malformedReader = createGraphFoundationReaders({
      context: trustedContext(),
      query: queryReturning(foundationRow({ history: malformed, current: malformed }))
    });
    await expect(malformedReader.store.read({ id: 'objective-1', type: 'objective', revision: '1' }, trustedContext())).rejects.toMatchObject({
      code: 'corrupt_catalog'
    });

    const moved = createGraphFoundationReaders({
      context: trustedContext(),
      query: queryReturning(foundationRow({ currentProjectId: 'project-2' }))
    });
    await expect(moved.store.read({ id: 'objective-1', type: 'objective', revision: '1' }, trustedContext())).rejects.toMatchObject({
      code: 'scope_violation'
    });
  });

  it('returns null when history is absent instead of treating absence as a successful empty record', async () => {
    const { store } = createGraphFoundationReaders({ context: trustedContext(), query: queryReturning(null) });
    await expect(store.read({ id: 'objective-1', type: 'objective', revision: '99' }, trustedContext())).resolves.toBeNull();
  });

  it('reads the newest revision through the current Graph row and selected project', async () => {
    const calls: Array<{ text: string; values: readonly unknown[] }> = [];
    const { store } = createGraphFoundationReaders({
      context: trustedContext(),
      selectedProjectCode: 'project-1',
      query: queryReturning(foundationRow({ currentProjectCode: 'project-1' }), calls)
    });

    await expect(store.readLatest('objective', 'objective-1', trustedContext())).resolves.toMatchObject({
      definition: { id: 'objective-1', type: 'objective', revision: '1' }
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.values).toEqual(['objective-1', 'objective']);
    expect(calls[0]!.text).toContain('LEFT JOIN LATERAL');
    expect(calls[0]!.text).toContain('ORDER BY history.revision::numeric DESC NULLS LAST');
  });

  it('lists current Graph foundations in the selected project', async () => {
    const calls: Array<{ text: string; values: readonly unknown[] }> = [];
    const { store } = createGraphFoundationReaders({
      context: trustedContext(),
      selectedProjectCode: 'project-1',
      query: queryReturning(foundationRow({ currentProjectCode: 'project-1' }), calls)
    });

    await expect(store.list('objective', trustedContext())).resolves.toMatchObject([
      { definition: { id: 'objective-1', type: 'objective', revision: '1' } }
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.values).toEqual(['objective', 'project-1']);
    expect(calls[0]!.text).toContain('LEFT JOIN LATERAL');
    expect(calls[0]!.text).toContain('projects.code = $2');
  });

  it('fails closed when a current Graph row has no immutable history', async () => {
    const currentOnly: GraphFoundationHistoryRow = {
      current_entity_id: 'objective-1',
      current_entity_type: 'objective',
      current_payload: { foundation: foundationDefinition() },
      current_project_id: 'project-1',
      current_project_code: 'project-1',
      current_lifecycle_status: 'active',
      current_visible: true
    };
    const { store } = createGraphFoundationReaders({
      context: trustedContext(),
      selectedProjectCode: 'project-1',
      query: queryReturning(currentOnly)
    });

    await expect(store.readLatest('objective', 'objective-1', trustedContext())).rejects.toMatchObject({
      code: 'corrupt_catalog'
    });
    await expect(store.list('objective', trustedContext())).rejects.toMatchObject({
      code: 'corrupt_catalog'
    });
  });

  it('fails closed when latest history lags the current Graph revision', async () => {
    const current = foundationDefinition({ revision: '2' });
    const { store } = createGraphFoundationReaders({
      context: trustedContext(),
      selectedProjectCode: 'project-1',
      query: queryReturning(foundationRow({ current }))
    });

    await expect(store.readLatest('objective', 'objective-1', trustedContext())).rejects.toMatchObject({
      code: 'corrupt_catalog'
    });
    await expect(store.list('objective', trustedContext())).rejects.toMatchObject({
      code: 'corrupt_catalog'
    });
  });

  it('rejects a current Graph row returned outside the selected project', async () => {
    const { store } = createGraphFoundationReaders({
      context: trustedContext(),
      selectedProjectCode: 'project-1',
      query: queryReturning(foundationRow({ currentProjectCode: 'project-2' }))
    });

    await expect(store.readLatest('objective', 'objective-1', trustedContext())).rejects.toMatchObject({
      code: 'scope_violation'
    });
    await expect(store.list('objective', trustedContext())).rejects.toMatchObject({
      code: 'scope_violation'
    });
  });
});

describe('Graph philosophy history reader', () => {
  function philosophyPayload() {
    return {
      title: 'Prefer sustainable use',
      judgmentApplicability: {
        scope: projectScope,
        validFrom,
        validUntil: '2026-12-31T00:00:00.000Z'
      }
    };
  }

  function philosophyRow(payload = philosophyPayload(), options: { currentPayload?: unknown; currentProjectId?: string; currentProjectCode?: string; currentVisible?: boolean } = {}): GraphFoundationHistoryRow {
    return {
      entity_id: 'philosophy-1',
      entity_type: 'philosophy',
      revision: '4',
      payload,
      project_id: 'project-1',
      storage_digest: storageDigest(payload),
      storage_digest_valid: true,
      current_entity_id: 'philosophy-1',
      current_entity_type: 'philosophy',
      current_payload: options.currentPayload ?? { judgmentApplicability: payload.judgmentApplicability },
      current_project_id: options.currentProjectId ?? 'project-1',
      current_project_code: options.currentProjectCode ?? 'project-1',
      current_lifecycle_status: 'active',
      current_visible: options.currentVisible ?? true
    };
  }

  it.each(['alice', 'bob', 'ceo'])('checks stored owner ACL in canonical and pinned reads for %s', async principal => {
    const payload = { ...philosophyPayload(), acl: { ownerId: 'alice', visibility: 'private', readerIds: [], writerIds: [] } };
    const context = { ...trustedContext(), principal };
    const { philosophyReader, listPhilosophies } = createGraphFoundationReaders({ context, selectedProjectCode: 'project-1', query: queryReturning(philosophyRow(payload, { currentPayload: payload })) });
    const digest = philosophyRevisionDigest({ kind: 'philosophy', id: 'philosophy-1', revision: '4', payload, applicability: payload.judgmentApplicability });
    const canonical = await philosophyReader.readCanonical!({ id: 'philosophy-1', revision: '4', context });
    const pinned = await philosophyReader.read({ reference: { kind: 'philosophy', id: 'philosophy-1', revision: '4', digest, scope: projectScope, valid_from: validFrom }, phase: 'historical_read', context });
    expect(canonical.status).toBe(principal === 'alice' ? 'resolved' : 'unauthorized');
    expect(pinned.status).toBe(principal === 'alice' ? 'resolved' : 'unauthorized');
    if (principal === 'alice') await expect(listPhilosophies(context)).resolves.toMatchObject([{ currentAcl: payload.acl }]);
    else await expect(listPhilosophies(context)).rejects.toMatchObject({ code: 'authorization_denied' });
  });

  it('refuses history ACL downgrade, malformed ACL and historical owner mismatch', async () => {
    for (const [historical, current] of [
      [{ ...philosophyPayload(), acl: {ownerId: 'alice', visibility: 'private', readerIds: [], writerIds: []} }, philosophyPayload()],
      [{ ...philosophyPayload(), acl: null }, philosophyPayload()],
      [{ ...philosophyPayload(), acl: {ownerId: 'bob', visibility: 'private', readerIds: [], writerIds: []} }, { ...philosophyPayload(), acl: {ownerId: 'alice', visibility: 'private', readerIds: [], writerIds: []} }]
    ]) {
      const { philosophyReader } = createGraphFoundationReaders({ context: trustedContext(), query: queryReturning(philosophyRow(historical!, {currentPayload: current})) });
      const result = await philosophyReader.readCanonical!({id: 'philosophy-1', revision: '4', context: trustedContext()});
      expect(result.status).not.toBe('resolved');
    }
  });

  it('resolves philosophy with fixed applicability and a current Graph ACL projection', async () => {
    const payload = philosophyPayload();
    const applicability = payload.judgmentApplicability;
    const digest = philosophyRevisionDigest({ kind: 'philosophy', id: 'philosophy-1', revision: '4', payload, applicability });
    const { philosophyReader } = createGraphFoundationReaders({ context: trustedContext(), query: queryReturning(philosophyRow(payload)) });

    await expect(philosophyReader.read({
      reference: { kind: 'philosophy', id: 'philosophy-1', revision: '4', digest, scope: projectScope, valid_from: validFrom, valid_to: '2026-12-31T00:00:00.000Z' },
      phase: 'historical_read',
      context: { principal: 'alice', scope: projectScope }
    })).resolves.toMatchObject({
      status: 'resolved',
      record: {
        id: 'philosophy-1',
        revision: '4',
        digest,
        payload,
        currentAcl: { ownerId: 'alice', visibility: 'private', readerIds: [], writerIds: [] },
        currentScope: projectScope,
        applicability: { scope: projectScope, validFrom, validUntil: '2026-12-31T00:00:00.000Z' }
      }
    });
  });

  it('lists the latest visible philosophy revisions for the selected project', async () => {
    const calls: Array<{ text: string; values: readonly unknown[] }> = [];
    const payload = philosophyPayload();
    const readers = createGraphFoundationReaders({
      context: trustedContext(),
      selectedProjectCode: 'project-1',
      query: queryReturning(philosophyRow(payload), calls)
    });

    await expect(readers.listPhilosophies(trustedContext())).resolves.toMatchObject([{
      kind: 'philosophy',
      id: 'philosophy-1',
      revision: '4',
      payload,
      applicability: payload.judgmentApplicability,
      currentScope: projectScope
    }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.values).toEqual(['project-1']);
    expect(calls[0]!.text).toContain("current_entity.entity_type = 'philosophy'");
    expect(calls[0]!.text).toContain('projects.code = $1');
    expect(calls[0]!.text).toContain("current_entity.payload ? 'judgmentApplicability'");
    expect(calls[0]!.text).toContain('storage_digest_valid');
  });

  it('reuses current visibility and selected-project validation for philosophy lists', async () => {
    const hidden = createGraphFoundationReaders({
      context: trustedContext(),
      selectedProjectCode: 'project-1',
      query: queryReturning(philosophyRow(undefined, { currentVisible: false }))
    });
    await expect(hidden.listPhilosophies(trustedContext())).rejects.toMatchObject({ code: 'authorization_denied' });

    const moved = createGraphFoundationReaders({
      context: trustedContext(),
      selectedProjectCode: 'project-1',
      query: queryReturning(philosophyRow(undefined, { currentProjectCode: 'project-2' }))
    });
    await expect(moved.listPhilosophies(trustedContext())).rejects.toMatchObject({ code: 'scope_violation' });
  });

  it('requires explicit applicability, current visibility, and trusted scope for philosophy reads', async () => {
    const missingApplicability = { title: 'No scope' };
    const missing = createGraphFoundationReaders({ context: trustedContext(), query: queryReturning(philosophyRow(missingApplicability)) });
    await expect(missing.philosophyReader.read({
      reference: { kind: 'philosophy', id: 'philosophy-1', revision: '4', digest: 'sha256:' + '0'.repeat(64), scope: projectScope, valid_from: validFrom },
      phase: 'historical_read',
      context: { principal: 'alice', scope: projectScope }
    })).resolves.toMatchObject({ status: 'corrupt' });

    const hidden = createGraphFoundationReaders({ context: trustedContext(), query: queryReturning(philosophyRow(undefined, { currentVisible: false })) });
    const payload = philosophyPayload();
    const digest = philosophyRevisionDigest({ kind: 'philosophy', id: 'philosophy-1', revision: '4', payload, applicability: payload.judgmentApplicability });
    await expect(hidden.philosophyReader.read({
      reference: { kind: 'philosophy', id: 'philosophy-1', revision: '4', digest, scope: projectScope, valid_from: validFrom },
      phase: 'historical_read',
      context: { principal: 'alice', scope: projectScope }
    })).resolves.toMatchObject({ status: 'unauthorized' });

    const outside = createGraphFoundationReaders({ context: trustedContext(), query: queryReturning(philosophyRow()) });
    await expect(outside.philosophyReader.read({
      reference: { kind: 'philosophy', id: 'philosophy-1', revision: '4', digest, scope: { type: 'project', id: 'project-2' }, valid_from: validFrom },
      phase: 'historical_read',
      context: { principal: 'alice', scope: { type: 'project', id: 'project-2' } }
    })).resolves.toMatchObject({ status: 'unauthorized' });
  });

  it('rejects explicit null applicability in a philosophy list instead of treating it as legacy', async () => {
    const payload = { ...philosophyPayload(), judgmentApplicability: null };
    const readers = createGraphFoundationReaders({
      context: trustedContext(),
      selectedProjectCode: 'project-1',
      query: queryReturning(philosophyRow(payload))
    });

    await expect(readers.listPhilosophies(trustedContext())).rejects.toMatchObject({
      code: 'corrupt_catalog',
      message: 'Philosophy payload requires judgmentApplicability'
    });
  });
});

describe('host-authorized RLS foundation visibility', () => {
  const context = { principal: 'member' };
  const reference = { id: 'objective-1', type: 'objective', revision: '1' } as const;

  it.each(['organization', 'project'] as const)('allows a %s row only through the opted-in transaction', async (visibility) => {
    const history = foundationDefinition({ acl: { ownerId: 'alice', visibility, readerIds: [], writerIds: [] } });
    const current = foundationDefinition({ ...history, revision: '2', adoptionState: 'retired', authorizedUses: ['draft'] });
    const query: GraphFoundationQuery = async (_text, values) => {
      const row = values.length === 3 ? foundationRow({ history, current }) : foundationRow({ history: current, current });
      return { rows: [row] };
    };
    const fallback = createGraphFoundationReaders({ context, query }).store;
    await expect(fallback.read(reference, context)).rejects.toMatchObject({ code: 'authorization_denied' });
    await expect(fallback.readLatest(reference.type, reference.id, context)).rejects.toMatchObject({ code: 'authorization_denied' });
    const { store } = createGraphFoundationReaders({ context, query, trustedRlsVisibility: true });
    await expect(store.read(reference, context)).resolves.toMatchObject({ definition: history, digest: digestFoundationDefinition(history) });
    await expect(store.readLatest(reference.type, reference.id, context)).resolves.toMatchObject({ definition: current });
  });

  it('keeps private ACLs, project selection, actor binding and current visibility checks', async () => {
    const scoped = foundationDefinition({ acl: { ownerId: 'alice', visibility: 'project', readerIds: [], writerIds: [] } });
    const reader = (row: GraphFoundationHistoryRow, selectedProjectCode = 'project-1') =>
      createGraphFoundationReaders({ context, query: queryReturning(row), selectedProjectCode, trustedRlsVisibility: true }).store;
    await expect(reader(foundationRow()).read(reference, context)).rejects.toMatchObject({ code: 'authorization_denied' });
    await expect(reader(foundationRow({ current: scoped }), 'other-project').read(reference, context)).rejects.toMatchObject({ code: 'scope_violation' });
    await expect(reader(foundationRow({ current: scoped, currentVisible: false })).read(reference, context)).rejects.toMatchObject({ code: 'authorization_denied' });
    await expect(reader(foundationRow({ current: scoped })).read(reference, { principal: '' })).rejects.toMatchObject({ code: 'authorization_denied' });
  });
});
