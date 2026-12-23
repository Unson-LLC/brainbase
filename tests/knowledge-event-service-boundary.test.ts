import { describe, expect, it, vi } from 'vitest';

import {
  InMemoryKnowledgeEventRepository,
  isRawEpisodeEvent,
  isValidKnowledgeEventCandidateIdPair,
  KnowledgeEventCandidateIdRequiredError,
  KnowledgeEventConflictError,
  KnowledgeEventIngestionService,
  KnowledgeEventService,
  KnowledgeEventValidationError,
  type KnowledgeEventRepository,
} from '../src/knowledge-event-service.js';
import { KnowledgeEventContractError, type KnowledgeEventRecord } from '../src/knowledge-event.js';

const BODY_HASH = `sha256:${'a'.repeat(64)}`;
const OTHER_BODY_HASH = `sha256:${'b'.repeat(64)}`;
const FIXED_NOW = '2026-12-18T00:00:00.000Z';

function syntheticEvent(overrides: Record<string, unknown> = {}): KnowledgeEventRecord {
  return {
    schema_version: 'knowledge_event.v1',
    event_id: 'kev_boundary_1',
    occurred_at: '2026-12-01T00:00:00.000Z',
    captured_at: '2026-12-01T00:01:00.000Z',
    source: { type: 'raw_episode', id: 'episode_boundary_1' },
    subject: { type: 'episode', id: 'episode_boundary_1' },
    decision_authority: { authorized: false, decider_id: 'person_synthetic', domain: 'testing' },
    applicability_scope: { project_code: 'synthetic', scope: 'project' },
    permission_snapshot: { visibility: 'owner', contains_pii: false },
    source_pointer: { type: 'synthetic', uri: 'synthetic://episode_boundary_1' },
    body_hash: BODY_HASH,
    parent_episode_id: 'episode_parent_1',
    ...overrides,
  };
}

/** Stub repository that follows the KnowledgeEventRepository record contract. */
class StubRecordRepository implements KnowledgeEventRepository {
  readonly stored = new Map<string, KnowledgeEventRecord>();
  readonly calls: KnowledgeEventRecord[] = [];

  async record(event: KnowledgeEventRecord) {
    this.calls.push(event);
    const existing = this.stored.get(String(event.event_id));
    if (existing) return { event: structuredClone(existing), inserted: false };
    this.stored.set(String(event.event_id), structuredClone(event));
    return { event: structuredClone(event), inserted: true };
  }
}

function ingestionService(overrides: Record<string, unknown> = {}) {
  const eventRepository = new InMemoryKnowledgeEventRepository();
  const service = new KnowledgeEventIngestionService({
    eventRepository,
    candidateRepository: {},
    graphRepository: {},
    externalActions: {},
    now: () => FIXED_NOW,
    ...overrides,
  });
  return { service, eventRepository };
}

describe('KnowledgeEventService (repository.record contract)', () => {
  it('records a normalized copy on first write and reports it as non-idempotent', async () => {
    const repository = new StubRecordRepository();
    const service = new KnowledgeEventService(repository);
    const input = syntheticEvent();

    const result = await service.record(input);

    expect(result.idempotent).toBe(false);
    expect(result.event).toEqual(input);
    expect(repository.calls).toHaveLength(1);
    expect(repository.calls[0]).not.toBe(input);
  });

  it('replays the same event as idempotent, independent of property order', async () => {
    const repository = new StubRecordRepository();
    const service = new KnowledgeEventService(repository);
    await service.record(syntheticEvent());

    const reordered = Object.fromEntries(Object.entries(syntheticEvent()).reverse());
    const replay = await service.record(reordered);

    expect(replay.idempotent).toBe(true);
    expect(replay.event.event_id).toBe('kev_boundary_1');
  });

  it('throws KnowledgeEventConflictError when the stored identity differs', async () => {
    const repository = new StubRecordRepository();
    const service = new KnowledgeEventService(repository);
    await service.record(syntheticEvent());

    const error = await service.record(syntheticEvent({ body_hash: OTHER_BODY_HASH })).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(KnowledgeEventConflictError);
    expect(error).toMatchObject({
      name: 'KnowledgeEventConflictError',
      code: 'knowledge_event_conflict',
      event_id: 'kev_boundary_1',
    });
  });

  it('treats a repository answer for another event_id as a conflict', async () => {
    const service = new KnowledgeEventService({
      record: async () => ({ event: syntheticEvent({ event_id: 'kev_other' }), inserted: false }),
    });

    await expect(service.record(syntheticEvent())).rejects.toBeInstanceOf(KnowledgeEventConflictError);
  });

  it('does not treat non-identity field differences as a conflict', async () => {
    const repository = new StubRecordRepository();
    const service = new KnowledgeEventService(repository);
    await service.record(syntheticEvent());

    const replay = await service.record(syntheticEvent({ captured_at: '2026-12-02T00:00:00.000Z' }));

    expect(replay.idempotent).toBe(true);
  });

  it('rejects an invalid envelope before reaching the repository', async () => {
    const record = vi.fn();
    const service = new KnowledgeEventService({ record });

    await expect(service.record(syntheticEvent({ body_hash: 'not-a-digest' })))
      .rejects.toMatchObject({ name: 'KnowledgeEventContractError', field: 'body_hash' });
    await expect(service.record(syntheticEvent({ parent_episode_id: '' })))
      .rejects.toBeInstanceOf(KnowledgeEventContractError);
    await expect(service.record(null)).rejects.toMatchObject({ field: 'event' });
    expect(record).not.toHaveBeenCalled();
  });
});

describe('InMemoryKnowledgeEventRepository', () => {
  it('stores a detached copy with project_code and an empty stage history', async () => {
    const repository = new InMemoryKnowledgeEventRepository();
    const input = syntheticEvent();

    const created = await repository.create(input);
    input.subject = { type: 'mutated' };
    created.stage_history.push({ stage: 'tampered' });

    const found = await repository.findById('kev_boundary_1');
    expect(found).toMatchObject({
      event_id: 'kev_boundary_1',
      project_code: 'synthetic',
      stage_history: [],
      subject: { type: 'episode', id: 'episode_boundary_1' },
    });
    found.stage_history.push({ stage: 'tampered' });
    expect((await repository.findById('kev_boundary_1')).stage_history).toEqual([]);
    expect(await repository.findById('kev_missing')).toBeNull();
  });

  it('defaults project_code to null when the scope has none', async () => {
    const repository = new InMemoryKnowledgeEventRepository();
    const created = await repository.create(syntheticEvent({ applicability_scope: { scope: 'project' } }));
    expect(created.project_code).toBeNull();
  });

  it('throws KnowledgeEventConflictError on duplicate create and keeps the first record', async () => {
    const repository = new InMemoryKnowledgeEventRepository();
    await repository.create(syntheticEvent());

    await expect(repository.create(syntheticEvent({ body_hash: OTHER_BODY_HASH })))
      .rejects.toMatchObject({ code: 'knowledge_event_conflict', event_id: 'kev_boundary_1' });
    expect((await repository.findById('kev_boundary_1')).body_hash).toBe(BODY_HASH);
  });

  it('appends stages and saves results, and rejects unknown event ids', async () => {
    const repository = new InMemoryKnowledgeEventRepository();
    await repository.create(syntheticEvent());

    await repository.appendStage('kev_boundary_1', { stage: 'received', occurred_at: FIXED_NOW });
    await repository.saveResult('kev_boundary_1', { event_id: 'kev_boundary_1' });

    const found = await repository.findById('kev_boundary_1');
    expect(found.stage_history).toEqual([{ stage: 'received', occurred_at: FIXED_NOW }]);
    expect(found.candidate_id).toBeNull();
    await expect(repository.appendStage('kev_missing', { stage: 'received' })).rejects.toThrow('knowledge event not found: kev_missing');
    await expect(repository.saveResult('kev_missing', {})).rejects.toThrow('knowledge event not found: kev_missing');
  });

  it('rolls back a transaction that fails, including on an insert conflict', async () => {
    const repository = new InMemoryKnowledgeEventRepository();
    await repository.create(syntheticEvent());

    await expect(repository.transaction(async (tx: any) => {
      await tx.insertEvent(syntheticEvent({ event_id: 'kev_in_tx' }));
      await tx.appendFeedback({ event_id: 'kev_in_tx', created_at: FIXED_NOW });
      await tx.insertEvent(syntheticEvent());
    })).rejects.toBeInstanceOf(KnowledgeEventConflictError);

    expect(await repository.findById('kev_in_tx')).toBeNull();
    expect(repository.feedback).toEqual([]);

    await expect(repository.transaction(async (tx: any) => tx.updateSemanticState('kev_missing', 'retracted')))
      .rejects.toMatchObject({ code: 'knowledge_event_not_found' });
  });

  it('commits a successful transaction with semantic_state defaulting to active', async () => {
    const repository = new InMemoryKnowledgeEventRepository();

    const value = await repository.transaction(async (tx: any) => {
      await tx.insertEvent(syntheticEvent({ event_id: 'kev_tx_ok' }));
      return 'done';
    });

    expect(value).toBe('done');
    expect((await repository.findById('kev_tx_ok')).semantic_state).toBe('active');
  });
});

describe('KnowledgeEventIngestionService with the in-memory repository', () => {
  it('records a raw episode event through the event-only stages', async () => {
    const { service, eventRepository } = ingestionService();

    const result = await service.ingest(syntheticEvent());

    expect(result).toEqual({
      event_id: 'kev_boundary_1',
      candidate_id: null,
      graph_entity_id: null,
      processing_stage: 'retrievable',
      semantic_state: 'active',
      candidate_created: false,
      target_tier: 'episode',
    });
    const stored = await eventRepository.findById('kev_boundary_1');
    expect(stored.stage_history.map((entry: { stage: string }) => entry.stage)).toEqual(['received', 'indexed', 'retrievable']);
    expect(stored.stage_history.every((entry: { occurred_at: string }) => entry.occurred_at === FIXED_NOW)).toBe(true);
    expect(stored.result).toEqual(result);
  });

  it('replays a stored event as idempotent and rejects a changed identity', async () => {
    const { service } = ingestionService();
    const first = await service.ingest(syntheticEvent());

    await expect(service.ingest(syntheticEvent())).resolves.toEqual({ ...first, idempotent: true });
    const error = await service.ingest(syntheticEvent({ body_hash: OTHER_BODY_HASH })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KnowledgeEventConflictError);
    expect(error).toMatchObject({ event_id: 'kev_boundary_1' });
  });

  it('joins a concurrent duplicate and rejects a concurrent conflicting write', async () => {
    const { service } = ingestionService();

    const [first, duplicate] = await Promise.all([
      service.ingest(syntheticEvent()),
      service.ingest(syntheticEvent()),
    ]);
    expect(first.idempotent).toBeUndefined();
    expect(duplicate).toEqual({ ...first, idempotent: true });

    const { service: fresh } = ingestionService();
    const settled = await Promise.allSettled([
      fresh.ingest(syntheticEvent({ event_id: 'kev_race' })),
      fresh.ingest(syntheticEvent({ event_id: 'kev_race', body_hash: OTHER_BODY_HASH })),
    ]);
    expect(settled[0].status).toBe('fulfilled');
    expect(settled[1]).toMatchObject({ status: 'rejected', reason: expect.any(KnowledgeEventConflictError) });
  });

  it('rejects missing fields and a wrong schema_version with KnowledgeEventValidationError', async () => {
    const { service, eventRepository } = ingestionService();

    await expect(service.ingest(syntheticEvent({ source_pointer: null })))
      .rejects.toMatchObject({ name: 'KnowledgeEventValidationError', code: 'knowledge_event_invalid', field: 'source_pointer' });
    await expect(service.ingest(syntheticEvent({ schema_version: 'knowledge_event.v0' })))
      .rejects.toBeInstanceOf(KnowledgeEventValidationError);
    expect(eventRepository.events.size).toBe(0);
  });

  it.each([
    ['empty string', { id: '' }],
    ['whitespace only', { id: '   ' }],
    ['missing id', {}],
    ['no candidate', null],
  ])('throws KnowledgeEventCandidateIdRequiredError for a non-episode event when the candidate id is %s', async (_label, candidate) => {
    const candidateRepository = { create: vi.fn(async () => candidate), transitionProcessingStage: vi.fn() };
    const { service } = ingestionService({ candidateRepository });

    const error = await service.ingest(syntheticEvent({
      event_id: 'kev_distilled_1',
      subject: { type: 'distilled_candidate', id: 'distilled_1' },
      target_tier: 'episode',
    })).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(KnowledgeEventCandidateIdRequiredError);
    expect(error).toMatchObject({
      code: 'knowledge_event_candidate_id_required',
      event_id: 'kev_distilled_1',
      subject_type: 'distilled_candidate',
    });
    expect(candidateRepository.create).toHaveBeenCalledTimes(1);
    expect(candidateRepository.transitionProcessingStage).not.toHaveBeenCalled();
  });

  it('reports subject_type as null when the subject type is absent', () => {
    const error = new KnowledgeEventCandidateIdRequiredError('kev_x', undefined);
    expect(error.subject_type).toBeNull();
    expect(error.message).toContain('subject.type=unknown');
  });
});

describe('isRawEpisodeEvent', () => {
  it.each([
    ['episode subject', { subject: { type: 'episode' } }, true],
    ['episode tier with a generic subject', { subject: { type: 'observation' }, target_tier: 'episode' }, true],
    ['episode tier without a subject', { target_tier: 'episode' }, true],
    ['episode tier with a decision subject', { subject: { type: 'decision' }, target_tier: 'episode' }, false],
    ['episode tier with a distilled candidate', { subject: { type: 'distilled_candidate' }, target_tier: 'episode' }, false],
    ['ledger tier', { subject: { type: 'observation' }, target_tier: 'ledger' }, false],
    ['null', null, false],
    ['undefined', undefined, false],
  ])('%s -> %s', (_label, event, expected) => {
    expect(isRawEpisodeEvent(event)).toBe(expected);
  });
});

describe('isValidKnowledgeEventCandidateIdPair', () => {
  it.each([
    ['episode with null ids', { subjectType: 'episode', postCandidateId: null, readbackCandidateId: null }, true],
    ['episode with null ids and candidateCreated false', { subjectType: 'episode', postCandidateId: null, readbackCandidateId: null, candidateCreated: false }, true],
    ['episode with null ids but candidateCreated true', { subjectType: 'episode', postCandidateId: null, readbackCandidateId: null, candidateCreated: true }, false],
    ['episode with matching string ids', { subjectType: 'episode', postCandidateId: 'cand_1', readbackCandidateId: 'cand_1' }, true],
    ['episode with blank string ids', { subjectType: 'episode', postCandidateId: ' ', readbackCandidateId: ' ' }, false],
    ['episode tier observation with null ids', { subjectType: 'observation', targetTier: 'episode', postCandidateId: null, readbackCandidateId: null }, true],
    ['episode tier decision with null ids', { subjectType: 'decision', targetTier: 'episode', postCandidateId: null, readbackCandidateId: null }, false],
    ['decision with matching ids', { subjectType: 'decision', postCandidateId: 'cand_1', readbackCandidateId: 'cand_1' }, true],
    ['decision with null ids', { subjectType: 'decision', postCandidateId: null, readbackCandidateId: null }, false],
    ['decision with empty ids', { subjectType: 'decision', postCandidateId: '', readbackCandidateId: '' }, false],
    ['mismatched ids', { subjectType: 'decision', postCandidateId: 'cand_1', readbackCandidateId: 'cand_2' }, false],
    ['post null but readback set', { subjectType: 'episode', postCandidateId: null, readbackCandidateId: 'cand_1' }, false],
    ['non-string id', { subjectType: 'decision', postCandidateId: 1, readbackCandidateId: 1 }, false],
  ])('%s -> %s', (_label, pair, expected) => {
    expect(isValidKnowledgeEventCandidateIdPair(pair)).toBe(expected);
  });

  it('treats a missing argument as an invalid pair', () => {
    expect(isValidKnowledgeEventCandidateIdPair()).toBe(false);
  });
});
