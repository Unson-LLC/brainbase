import { describe, expect, it, vi } from 'vitest';
import { PgKnowledgeEventRepository } from '../src/pg-knowledge-event-repository.js';
import { LearningPromotionService } from '../src/learning-service.js';
import { PromotionGateService } from '../src/promotion-gate.js';
import { RepositoryKnowledgeCycleQueryService } from '../src/knowledge-cycle-query-service.js';

describe('knowledge persistence ports', () => {
  it('uses one PostgreSQL client for access, work, and rollback', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const release = vi.fn();
    const pool = { query: vi.fn(), connect: async () => ({ query, release }) };
    const repository = new PgKnowledgeEventRepository({ pool });
    const failure = new Error('write failed');

    await expect(repository.transaction(async (tx: { findById(id: string): Promise<unknown> }) => {
      await tx.findById('event');
      throw failure;
    }, { access: { organizationId: 'org', projectCodes: ['project'] } })).rejects.toBe(failure);

    expect(query.mock.calls[0]).toEqual(['BEGIN']);
    expect(query).toHaveBeenCalledWith('SELECT set_config($1, $2, true)', ['app.project_codes', 'project']);
    expect(query.mock.calls.at(-1)).toEqual(['ROLLBACK']);
    expect(pool.query).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it('rejects a mismatched cycle project before candidate lookup', async () => {
    const findByEventId = vi.fn();
    const service = new RepositoryKnowledgeCycleQueryService({
      eventRepository: { findById: async () => ({ project_code: 'other' }) },
      candidateRepository: { findByEventId },
    });
    await expect(service.getCycle('event', { projectCode: 'project' }))
      .rejects.toMatchObject({ code: 'knowledge_project_access_denied' });
    expect(findByEventId).not.toHaveBeenCalled();
  });

  it('runs only the schema supplied by the learning host', async () => {
    const loadSchema = vi.fn(async () => 'SELECT 1');
    const query = vi.fn();
    const service = new LearningPromotionService({
      pool: { query },
      ontologyRegistry: { hasCurrent: vi.fn(), resolve: vi.fn() },
      generateId: () => 'test-id',
      personalKgSearchTokens: () => [],
      assertCatalogProjectSubjectMutation: vi.fn(),
      loadSchema,
    });

    await Promise.all([service.ensureSchema(), service.ensureSchema()]);
    await Promise.all([service.ensureSchema(), service.ensureSchema()]);

    expect(loadSchema).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledExactlyOnceWith('SELECT 1');
  });

  it('requires a host candidate repository for promotion', () => {
    expect(() => Reflect.construct(PromotionGateService, [])).toThrow('requires a candidate repository');
  });
});
