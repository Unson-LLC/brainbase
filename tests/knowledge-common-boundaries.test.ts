import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it, vi } from 'vitest';
import { KnowledgeCycleQueryService } from '../src/knowledge-cycle-query-service.js';
import { PrivatePreferencePolicy } from '../src/private-preference-policy.js';
import { assessPromotionContent } from '../src/promotion-gate.js';
import { shouldCreateSkillCandidate } from '../src/learning-candidate.js';

describe('knowledge and learning boundaries', () => {
  it('rejects the cycle before candidate lookup when its project differs', async () => {
    const findCandidate = vi.fn();
    const service = new KnowledgeCycleQueryService({
      findEvent: async () => ({ project_code: 'other-project' }),
      findCandidate,
    });
    await expect(service.getCycle('event-1', { projectCode: 'my-project' }))
      .rejects.toMatchObject({ code: 'knowledge_project_access_denied' });
    expect(findCandidate).not.toHaveBeenCalled();
  });

  it('preserves the episode-only cycle receipt', async () => {
    const service = new KnowledgeCycleQueryService({
      findEvent: async () => ({
        applicability_scope: { project_code: 'sample' },
        subject: { type: 'episode' },
        stage_history: [{ stage: 'retrievable', occurred_at: '2026-01-01T00:00:00Z' }],
      }),
      findCandidate: async () => null,
    });
    await expect(service.getCycle('event-1', { projectCode: 'sample' })).resolves.toMatchObject({
      candidate_id: null,
      candidate_created: false,
      target_tier: 'episode',
      processing_stage: 'retrievable',
      retrievable_at: '2026-01-01T00:00:00Z',
    });
  });

  it('requires redaction before a private preference can be promoted', () => {
    const policy = new PrivatePreferencePolicy({ dailyLimit: 1 });
    const candidate = {
      cognitive_type: 'preference', visibility: 'owner', sensitivity: 'internal',
      agency_level: 'read-only', owner_person_id: 'owner', actor_person_id: 'owner',
      redaction_status: 'none', id: 'candidate-1', body: 'Use context first.', confidence: 1,
    };
    expect(policy.applies(candidate).applies).toBe(true);
    expect(policy.applies({ ...candidate, body: 'Email owner@example.test.' }).applies).toBe(false);
    expect(assessPromotionContent('Email owner@example.test.')).toEqual({
      verdict: 'needs_redaction', findings: [{ kind: 'review', name: 'email', count: 1 }],
    });
    policy.recordPromote('owner');
    expect(policy.applies(candidate).reason).toBe('daily-rate-limit-exceeded');
  });

  it('requires actionable steps for a new skill candidate', () => {
    const episode = { summary: 'Check artifacts', source_type: 'review', outcome: 'success', promotion_hint: 'skill' as const };
    expect(shouldCreateSkillCandidate(episode)).toBe(false);
    expect(shouldCreateSkillCandidate({
      ...episode,
      evidence: { proposed_steps: 'Compare the artifact digest with the verification receipt.' },
    })).toBe(true);
  });

  it('applies the published learning schema twice without consuming episode data', async () => {
    const db = await PGlite.create();
    try {
      const schema = await readFile(new URL('../contracts/learning/learning-schema.sql', import.meta.url), 'utf8');
      await db.exec(schema);
      await db.exec("INSERT INTO learning_episodes (id, source_type, outcome, summary) VALUES ('lep_test', 'review', 'success', 'Test')");
      await db.exec(schema);
      expect((await db.query('SELECT id, summary FROM learning_episodes')).rows).toEqual([{ id: 'lep_test', summary: 'Test' }]);
    } finally {
      await db.close();
    }
  }, 15_000);
});
