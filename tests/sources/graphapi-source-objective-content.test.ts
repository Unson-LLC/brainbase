/**
 * BRAINBASE-12 A1: an objective's body is stored under payload.foundation.
 * A Graph read must expose that body as `content` through the same public
 * projection knowledge_lookup already uses, without exposing the payload.
 */
import { describe, expect, it, vi } from 'vitest';
import { GraphAPISource, type GraphEntity, type TokenProvider } from '../../src/sources/graphapi-source.js';
import {
  handleKnowledgeLookupToolCall,
  type KnowledgeLookupDependencies,
} from '../../src/knowledge-lookup.js';

const scope = { project_codes: ['fixture-scope'] };

function source(): GraphAPISource {
  return new GraphAPISource('http://graph.invalid', {
    getToken: vi.fn(async () => 'fixture-token'),
    refresh: vi.fn(async () => {}),
  } as unknown as TokenProvider);
}

/** Wire one raw Graph row into knowledge_lookup the way a consumer adapter does. */
function lookupDeps(raw: GraphEntity): KnowledgeLookupDependencies {
  const graph = source();
  return {
    search: vi.fn(async () => ({ status: 'ok' as const, scope, data: { candidates: [], coverage: 'complete' } })),
    read: vi.fn(async () => ({ status: 'ok' as const, scope, data: { entity: { ...raw }, coverage: 'complete' } })),
    followRelation: vi.fn(async () => ({ status: 'ok' as const, scope, data: { candidates: [], coverage: 'complete' } })),
    projectEntity: (entity) => {
      const body = graph.convertEntity({
        entity_id: String(entity.entity_id),
        entity_type: String(entity.entity_type),
        payload: (entity.payload ?? {}) as Record<string, unknown>,
      }) as unknown as Record<string, unknown>;
      return { body, ...(typeof body.type === 'string' ? { entity_type: body.type } : {}) };
    },
  };
}

async function readContent(raw: GraphEntity, requiredFields: string[] = ['content']) {
  return handleKnowledgeLookupToolCall('brainbase_knowledge_lookup', {
    question: 'この目的は何を目指しているか',
    target_hint: 'objective',
    required_fields: requiredFields,
    next_action: { kind: 'read', entity_id: raw.entity_id, entity_type: raw.entity_type },
  }, lookupDeps(raw));
}

const INTERNAL = 'internal-only-value-must-not-leak';

function objective(foundation: Record<string, unknown>, extra: Record<string, unknown> = {}): GraphEntity {
  return {
    entity_id: 'obj_fixture_a1',
    entity_type: 'objective',
    payload: {
      title: 'Fixture objective',
      foundation: {
        id: 'obj_fixture_a1',
        revision: '3',
        ownerId: INTERNAL,
        criteria: [{ id: 'crit_internal', metric: INTERNAL }],
        ...foundation,
      },
      ...extra,
    },
  };
}

describe('GraphAPISource objective content (BRAINBASE-12 A1)', () => {
  it('reads desiredState as content and completes a content lookup', async () => {
    const result = await readContent(objective({ desiredState: '顧客が自分で判断できる状態' }));
    expect(result?.status).toBe('ok');
    expect(result?.data?.outcome).toBe('retrieved');
    expect(result?.data?.missing_fields).toEqual([]);
    expect(result?.data?.body?.content).toBe('顧客が自分で判断できる状態');
  });

  it('falls back to foundation.meaning when desiredState is absent', async () => {
    const result = await readContent(objective({ meaning: '判断の質を上げる' }));
    expect(result?.data?.body?.content).toBe('判断の質を上げる');
    expect(result?.data?.missing_fields).toEqual([]);
  });

  it('prefers desiredState over meaning', async () => {
    const result = await readContent(objective({ desiredState: '望む状態', meaning: '意味' }));
    expect(result?.data?.body?.content).toBe('望む状態');
  });

  it('keeps a legacy statement-only objective unchanged', async () => {
    const legacy: GraphEntity = {
      entity_id: 'obj_legacy',
      entity_type: 'objective',
      payload: { title: 'Legacy objective', statement: '旧形式の目的文' },
    };
    const result = await readContent(legacy);
    expect(result?.data?.body?.content).toBe('旧形式の目的文');
    expect(result?.data?.missing_fields).toEqual([]);
  });

  it('keeps a direct flat content ahead of the foundation body', async () => {
    const result = await readContent(objective({ desiredState: '望む状態' }, { content: '直接の本文' }));
    expect(result?.data?.body?.content).toBe('直接の本文');
  });

  it('does not expose the payload, foundation, or non-body internal values', async () => {
    const result = await readContent(objective({ desiredState: '望む状態' }, { secret_note: INTERNAL }));
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(INTERNAL);
    expect(result?.data?.body).not.toHaveProperty('payload');
    expect(result?.data?.body).not.toHaveProperty('foundation');
    expect(result?.data?.available_fields).not.toContain('foundation');
  });

  it('does not invent content from a non-string or empty foundation body', async () => {
    const result = await readContent(objective({ desiredState: '   ', meaning: { nested: INTERNAL } }));
    expect(result?.data?.body?.content).toBe('');
    expect(JSON.stringify(result)).not.toContain(INTERNAL);
  });

  it('does not read foundation text for an unrelated entity type', async () => {
    const unrelated: GraphEntity = {
      entity_id: 'frame_fixture',
      entity_type: 'frame',
      payload: { title: 'Fixture frame', foundation: { desiredState: INTERNAL, meaning: INTERNAL } },
    };
    const result = await readContent(unrelated);
    expect(result?.data?.body?.content).toBe('');
    expect(result?.data?.outcome).toBe('incomplete');
    expect(JSON.stringify(result)).not.toContain(INTERNAL);
  });

  it('does not answer fields that were not requested or are not public', async () => {
    const result = await readContent(objective({ desiredState: '望む状態' }), ['foundation.desiredState']);
    expect(result?.status).not.toBe('ok');
    expect(JSON.stringify(result)).not.toContain('望む状態');
  });
});
