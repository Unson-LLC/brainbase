import { describe, expect, it } from 'vitest';
import {
  KnowledgeCycleAccessDeniedError,
  KnowledgeCycleNotFoundError,
  KnowledgeCycleQueryService,
  type KnowledgeCycleCandidate,
  type KnowledgeCycleEvent,
  type KnowledgeCycleReader,
  type KnowledgeCycleReadScope,
} from '../src/knowledge-cycle-query-service.js';

interface ReaderCalls {
  events: Array<{ eventId: string; scope: KnowledgeCycleReadScope }>;
  candidates: Array<{ eventId: string; scope: KnowledgeCycleReadScope }>;
}

function createReader(
  event: KnowledgeCycleEvent | null,
  candidate: KnowledgeCycleCandidate | null = null,
): { reader: KnowledgeCycleReader; calls: ReaderCalls } {
  const calls: ReaderCalls = { events: [], candidates: [] };
  const reader: KnowledgeCycleReader = {
    async findEvent(eventId, scope) {
      calls.events.push({ eventId, scope });
      return event;
    },
    async findCandidate(eventId, scope) {
      calls.candidates.push({ eventId, scope });
      return candidate;
    },
  };
  return { reader, calls };
}

describe('KnowledgeCycleQueryService empty-input boundaries', () => {
  it('returns the full default receipt when the event has no history, candidate, or result', async () => {
    const { reader, calls } = createReader({ project_code: 'sample' });
    const service = new KnowledgeCycleQueryService(reader);

    const receipt = await service.getCycle('event-empty', { projectCode: 'sample' });

    expect(receipt).toEqual({
      schema_version: 'knowledge_cycle_receipt.v1',
      event_id: 'event-empty',
      candidate_id: null,
      processing_stage: 'received',
      semantic_state: 'active',
      failure_reason: null,
      retrievable_at: null,
      stage_history: [],
    });
    expect(receipt).not.toHaveProperty('candidate_created');
    expect(receipt).not.toHaveProperty('target_tier');
    expect(calls.candidates).toEqual([{ eventId: 'event-empty', scope: { projectCode: 'sample' } }]);
  });

  it('treats an explicitly empty stage history the same as a missing one', async () => {
    const { reader } = createReader({ project_code: 'sample', stage_history: [] });
    const service = new KnowledgeCycleQueryService(reader);

    const receipt = await service.getCycle('event-1', { projectCode: 'sample' });

    expect(receipt.stage_history).toEqual([]);
    expect(receipt.processing_stage).toBe('received');
    expect(receipt.retrievable_at).toBeNull();
  });

  it('falls back past empty-string candidate fields to the event and then to the defaults', async () => {
    const { reader } = createReader(
      { project_code: 'sample', candidate_id: '', failure_reason: '' },
      { id: '', processing_stage: '', semantic_state: '', quarantine_reason: '' },
    );
    const service = new KnowledgeCycleQueryService(reader);

    const receipt = await service.getCycle('event-1', { projectCode: 'sample' });

    expect(receipt).toMatchObject({
      candidate_id: null,
      processing_stage: 'received',
      semantic_state: 'active',
      failure_reason: null,
    });
  });

  it('uses result-level stage and semantic state when history and candidate are empty', async () => {
    const { reader } = createReader({
      project_code: 'sample',
      stage_history: [],
      result: { processing_stage: 'indexed', semantic_state: 'superseded' },
    });
    const service = new KnowledgeCycleQueryService(reader);

    const receipt = await service.getCycle('event-1', { projectCode: 'sample' });

    expect(receipt.processing_stage).toBe('indexed');
    expect(receipt.semantic_state).toBe('superseded');
  });

  it('leaves retrievable_at null when the history never reaches the retrievable stage', async () => {
    const history = [
      { stage: 'received', occurred_at: '2026-01-01T00:00:00Z' },
      { stage: 'indexed', occurred_at: '2026-01-01T00:01:00Z' },
    ];
    const { reader } = createReader({ project_code: 'sample', stage_history: history });
    const service = new KnowledgeCycleQueryService(reader);

    const receipt = await service.getCycle('event-1', { projectCode: 'sample' });

    expect(receipt.processing_stage).toBe('indexed');
    expect(receipt.retrievable_at).toBeNull();
    expect(receipt.stage_history).toEqual(history);
  });

  it('does not mark an empty cycle as episode-only once a candidate id exists on the event', async () => {
    const { reader } = createReader({
      project_code: 'sample',
      candidate_id: 'candidate-1',
      target_tier: 'episode',
    });
    const service = new KnowledgeCycleQueryService(reader);

    const receipt = await service.getCycle('event-1', { projectCode: 'sample' });

    expect(receipt.candidate_id).toBe('candidate-1');
    expect(receipt).not.toHaveProperty('candidate_created');
    expect(receipt).not.toHaveProperty('target_tier');
  });

  it('rejects an empty project scope before reading anything', async () => {
    const { reader, calls } = createReader({ project_code: '' });
    const service = new KnowledgeCycleQueryService(reader);

    const failure = service.getCycle('event-1', { projectCode: '' });

    await expect(failure).rejects.toBeInstanceOf(KnowledgeCycleAccessDeniedError);
    await expect(failure).rejects.toMatchObject({
      code: 'knowledge_project_access_denied',
      message: 'knowledge cycle access denied: event-1',
    });
    expect(calls.events).toEqual([]);
    expect(calls.candidates).toEqual([]);
  });

  it('reports not-found without a candidate lookup when the reader returns no event', async () => {
    const { reader, calls } = createReader(null);
    const service = new KnowledgeCycleQueryService(reader);

    const failure = service.getCycle('event-missing', { projectCode: 'sample' });

    await expect(failure).rejects.toBeInstanceOf(KnowledgeCycleNotFoundError);
    await expect(failure).rejects.toMatchObject({
      code: 'knowledge_cycle_not_found',
      name: 'KnowledgeCycleNotFoundError',
      message: 'knowledge cycle not found: event-missing',
    });
    expect(calls.events).toEqual([{ eventId: 'event-missing', scope: { projectCode: 'sample' } }]);
    expect(calls.candidates).toEqual([]);
  });

  it('denies an event that carries no project code at all', async () => {
    const { reader, calls } = createReader({});
    const service = new KnowledgeCycleQueryService(reader);

    await expect(service.getCycle('event-1', { projectCode: 'sample' }))
      .rejects.toBeInstanceOf(KnowledgeCycleAccessDeniedError);
    expect(calls.candidates).toEqual([]);
  });
});
