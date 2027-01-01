import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LearningPromotionService,
  LearningService,
  normalizeLearningEpisode,
  type LearningEpisodeStore,
  type NewLearningEpisode,
  type RecordedLearningEpisode,
} from '../src/learning-service.js';
import {
  classifyWikiDocumentType,
  deriveSkillSlug,
  isValidSkillName,
  shouldCreateSkillCandidate,
  shouldCreateWikiCandidate,
} from '../src/learning-promotion-service.js';

// Boundary checks for the learning-episode normalizer, the recording service and
// the promotion service. Only synthetic payloads, an in-memory fake store, a fake
// SQL pool and a temporary directory are used: no real DB, no network.

function payload(overrides: Partial<NewLearningEpisode> = {}): NewLearningEpisode {
  return {
    source_type: 'session_log',
    outcome: 'failure',
    summary: 'Synthetic learning summary',
    ...overrides,
  };
}

class FakeEpisodeStore implements LearningEpisodeStore {
  readonly records: Array<NewLearningEpisode & { id: string }> = [];

  async record(episode: NewLearningEpisode & { id: string }): Promise<RecordedLearningEpisode> {
    this.records.push(episode);
    return { ...episode, deduped: false };
  }
}

describe('normalizeLearningEpisode: required fields', () => {
  it.each([undefined, null, 42, {}, ['text']])('rejects non-string summary %j', (summary) => {
    expect(() => normalizeLearningEpisode(payload({ summary: summary as never }))).toThrow('summary is required');
  });

  it('rejects a summary made only of full-width spaces and line breaks', () => {
    expect(() => normalizeLearningEpisode(payload({ summary: '　\r\n　' }))).toThrow('summary is required');
  });

  it.each([undefined, null, '', ' review ', 'REVIEW'])('rejects source_type %j', (sourceType) => {
    expect(() => normalizeLearningEpisode(payload({ source_type: sourceType as never }))).toThrow(
      'source_type must be review, explicit_learn, session_log, or codex_session_log',
    );
  });

  it.each([undefined, null, '', ' success', 'SUCCESS'])('rejects outcome %j', (outcome) => {
    expect(() => normalizeLearningEpisode(payload({ outcome: outcome as never }))).toThrow(
      'outcome must be success, failure, or partial',
    );
  });

  it.each(['', ' wiki', 'WIKI'])('rejects promotion_hint %j', (hint) => {
    expect(() => normalizeLearningEpisode(payload({ promotion_hint: hint as never }))).toThrow(
      'promotion_hint must be auto, wiki, skill, or both',
    );
  });

  it('checks summary before the other fields', () => {
    expect(() =>
      normalizeLearningEpisode(
        payload({ summary: ' ', source_type: 'bad' as never, outcome: 'bad' as never }),
      ),
    ).toThrow('summary is required');
  });

  it('checks source_type before outcome', () => {
    expect(() =>
      normalizeLearningEpisode(payload({ source_type: 'bad' as never, outcome: 'bad' as never })),
    ).toThrow(/^source_type must be/);
  });
});

describe('normalizeLearningEpisode: accepted values', () => {
  it.each(['review', 'explicit_learn', 'session_log', 'codex_session_log'] as const)(
    'accepts source_type %s',
    (sourceType) => {
      expect(normalizeLearningEpisode(payload({ source_type: sourceType })).source_type).toBe(sourceType);
    },
  );

  it.each(['success', 'failure', 'partial'] as const)('accepts outcome %s', (outcome) => {
    expect(normalizeLearningEpisode(payload({ outcome })).outcome).toBe(outcome);
  });

  it.each(['auto', 'wiki', 'skill', 'both'] as const)('keeps promotion_hint %s', (hint) => {
    expect(normalizeLearningEpisode(payload({ promotion_hint: hint })).promotion_hint).toBe(hint);
  });

  it('defaults a null promotion_hint to auto', () => {
    expect(normalizeLearningEpisode(payload({ promotion_hint: null as never })).promotion_hint).toBe('auto');
  });
});

describe('normalizeLearningEpisode: whitespace and shape', () => {
  it('trims full-width spaces and line breaks around summary but keeps inner whitespace', () => {
    const episode = normalizeLearningEpisode(payload({ summary: '　\n  first line\n  second  \t　' }));
    expect(episode.summary).toBe('first line\n  second');
  });

  it('keeps surrounding whitespace on non-blank refs (filtered, not trimmed)', () => {
    const episode = normalizeLearningEpisode(
      payload({ skill_refs: [' skill-a ', '\t'], wiki_refs: ['　', ' wiki/page '] }),
    );
    expect(episode.skill_refs).toEqual([' skill-a ']);
    expect(episode.wiki_refs).toEqual([' wiki/page ']);
  });

  it.each([undefined, null, 'skill-a', { 0: 'skill-a' }])('turns non-array refs %j into []', (refs) => {
    const episode = normalizeLearningEpisode(payload({ skill_refs: refs as never, wiki_refs: refs as never }));
    expect(episode.skill_refs).toEqual([]);
    expect(episode.wiki_refs).toEqual([]);
  });

  it('turns non-string project_id, session_id and task_id into null and keeps strings as given', () => {
    const blank = normalizeLearningEpisode(
      payload({ project_id: 7 as never, session_id: undefined, task_id: { id: 'x' } as never }),
    );
    expect(blank.project_id).toBeNull();
    expect(blank.session_id).toBeNull();
    expect(blank.task_id).toBeNull();

    const given = normalizeLearningEpisode(payload({ project_id: ' p1 ', session_id: '', task_id: 'T-1' }));
    expect(given.project_id).toBe(' p1 ');
    expect(given.session_id).toBe('');
    expect(given.task_id).toBe('T-1');
  });

  it('keeps object evidence by reference, including arrays', () => {
    const evidence = { pr: 12, files: ['a.ts'] };
    expect(normalizeLearningEpisode(payload({ evidence })).evidence).toBe(evidence);
    const listEvidence = ['x'] as never;
    expect(normalizeLearningEpisode(payload({ evidence: listEvidence })).evidence).toBe(listEvidence);
  });

  it.each([null, undefined])('returns null ingestion for %j', (ingestion) => {
    expect(normalizeLearningEpisode(payload({ ingestion })).ingestion).toBeNull();
  });

  it('returns null ingestion when one identity field is only full-width spaces', () => {
    const episode = normalizeLearningEpisode(
      payload({ ingestion: { adapter_name: 'codex', source_path: '/synthetic/a.jsonl', fingerprint: '　' } }),
    );
    expect(episode.ingestion).toBeNull();
  });

  it('drops fields outside the episode shape and does not mutate the input', () => {
    const input = payload({
      summary: '  keep me  ',
      skill_refs: ['a', ''],
      skill_name: 'not-kept',
      ingestion: { adapter_name: ' codex ', source_path: ' /s ', fingerprint: ' f ' },
    });
    (input as Record<string, unknown>).id = 'lep_injected';
    (input as Record<string, unknown>).deduped = true;
    const snapshot = structuredClone(input);

    const episode = normalizeLearningEpisode(input);

    expect(Object.keys(episode).sort()).toEqual(
      [
        'evidence',
        'ingestion',
        'outcome',
        'project_id',
        'promotion_hint',
        'session_id',
        'skill_refs',
        'source_type',
        'summary',
        'task_id',
        'wiki_refs',
      ].sort(),
    );
    expect(input).toEqual(snapshot);
  });
});

describe('LearningService.recordEpisode with a fake store', () => {
  it('records one normalized episode per call with a fresh lep_ id', async () => {
    const store = new FakeEpisodeStore();
    const service = new LearningService(store);

    const first = await service.recordEpisode(payload({ summary: '  first  ' }));
    const second = await service.recordEpisode(payload({ summary: 'second' }));

    expect(store.records).toHaveLength(2);
    expect(store.records[0].summary).toBe('first');
    expect(store.records[0].id).toMatch(/^lep_[0-9a-f-]{36}$/);
    expect(store.records[1].id).toMatch(/^lep_[0-9a-f-]{36}$/);
    expect(store.records[0].id).not.toBe(store.records[1].id);
    expect(first.id).toBe(store.records[0].id);
    expect(second.deduped).toBe(false);
  });

  it('does not let a caller-supplied id reach the store', async () => {
    const store = new FakeEpisodeStore();
    const input = payload();
    (input as Record<string, unknown>).id = 'lep_caller';

    await new LearningService(store).recordEpisode(input);

    expect(store.records[0].id).not.toBe('lep_caller');
    expect(store.records[0].id).toMatch(/^lep_/);
  });

  it('passes trimmed ingestion identity to the store', async () => {
    const store = new FakeEpisodeStore();
    await new LearningService(store).recordEpisode(
      payload({ ingestion: { adapter_name: ' codex ', source_path: ' /synthetic/a.jsonl ', fingerprint: ' sha256:1 ' } }),
    );
    expect(store.records[0].ingestion).toEqual({
      adapter_name: 'codex',
      source_path: '/synthetic/a.jsonl',
      fingerprint: 'sha256:1',
    });
  });

  it('returns the store result as is, including deduped', async () => {
    const stored: RecordedLearningEpisode = { ...payload(), id: 'lep_existing', deduped: true };
    const service = new LearningService({ record: async () => stored });
    await expect(service.recordEpisode(payload())).resolves.toBe(stored);
  });

  it.each([
    ['summary', payload({ summary: ' ' }), 'summary is required'],
    ['source_type', payload({ source_type: 'chat' as never }), /^source_type must be/],
    ['outcome', payload({ outcome: 'done' as never }), /^outcome must be/],
    ['promotion_hint', payload({ promotion_hint: 'docs' as never }), /^promotion_hint must be/],
  ])('rejects an invalid %s without touching the store', async (_field, input, message) => {
    const record = vi.fn<LearningEpisodeStore['record']>();
    await expect(new LearningService({ record }).recordEpisode(input)).rejects.toThrow(message);
    expect(record).not.toHaveBeenCalled();
  });

  it('propagates a store failure', async () => {
    const service = new LearningService({
      record: async () => {
        throw new Error('synthetic store failure');
      },
    });
    await expect(service.recordEpisode(payload())).rejects.toThrow('synthetic store failure');
  });
});

// ---------------------------------------------------------------------------
// LearningPromotionService
// ---------------------------------------------------------------------------

type SqlCall = { sql: string; params: unknown[] | undefined };
type SqlHandler = (sql: string, params: unknown[] | undefined) => { rows: unknown[] } | undefined;

const SCHEMA_SQL = '-- synthetic learning schema';

function fakePool(handler: SqlHandler = () => undefined) {
  const calls: SqlCall[] = [];
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    const flat = sql.replace(/\s+/g, ' ').trim();
    calls.push({ sql: flat, params });
    return handler(flat, params) ?? { rows: [] };
  });
  return { pool: { query }, calls };
}

function promotionService(pool: unknown, overrides: Record<string, unknown> = {}) {
  let counter = 0;
  const generateId = vi.fn(() => `id${++counter}`);
  const loadSchema = vi.fn(async () => SCHEMA_SQL);
  const service = new LearningPromotionService({
    pool,
    repoRoot: null,
    ontologyRegistry: { hasCurrent: vi.fn(), resolve: vi.fn() },
    generateId,
    personalKgSearchTokens: () => [],
    assertCatalogProjectSubjectMutation: vi.fn(),
    loadSchema,
    ...overrides,
  } as never);
  return { service, generateId, loadSchema };
}

const writes = (calls: SqlCall[]) => calls.filter((c) => /^(INSERT|UPDATE)/.test(c.sql));

describe('LearningPromotionService: construction and readiness', () => {
  it.each(['generateId', 'personalKgSearchTokens', 'assertCatalogProjectSubjectMutation', 'loadSchema'])(
    'refuses to construct without the %s port',
    (port) => {
      expect(() => promotionService(fakePool().pool, { [port]: undefined })).toThrow(TypeError);
      expect(() => promotionService(fakePool().pool, { [port]: 'not-a-function' })).toThrow(
        'Learning promotion requires ID, search token, mutation guard, and schema ports',
      );
    },
  );

  it('rejects recordEpisode and proposePromotions without a pool, before loading the schema', async () => {
    const { service, loadSchema } = promotionService(null);
    await expect(service.recordEpisode(payload())).rejects.toThrow('LearningService requires PostgreSQL pool');
    await expect(service.proposePromotions()).rejects.toThrow('LearningService requires PostgreSQL pool');
    expect(loadSchema).not.toHaveBeenCalled();
  });

  it('runs the host schema once across several records', async () => {
    const { pool, calls } = fakePool();
    const { service, loadSchema } = promotionService(pool);
    await service.recordEpisode(payload());
    await service.recordEpisode(payload());
    expect(loadSchema).toHaveBeenCalledOnce();
    expect(calls.filter((c) => c.sql === SCHEMA_SQL)).toHaveLength(1);
    expect(calls[0].sql).toBe(SCHEMA_SQL);
  });
});

describe('LearningPromotionService.normalizeEpisode', () => {
  const { service } = promotionService(fakePool().pool);

  it.each([
    ['summary', payload({ summary: '　\n ' as never }), 'summary is required'],
    ['summary', payload({ summary: 7 as never }), 'summary is required'],
    ['source_type', payload({ source_type: 'Review' as never }), /^source_type must be/],
    ['outcome', payload({ outcome: undefined as never }), /^outcome must be/],
    ['promotion_hint', payload({ promotion_hint: 'docs' as never }), /^promotion_hint must be/],
  ])('rejects a missing or invalid %s like normalizeLearningEpisode', (_field, input, message) => {
    expect(() => service.normalizeEpisode(input)).toThrow(message);
    expect(() => normalizeLearningEpisode(input)).toThrow(message);
  });

  it('checks summary before source_type, outcome and promotion_hint', () => {
    expect(() => service.normalizeEpisode({})).toThrow('summary is required');
    expect(() => service.normalizeEpisode({ summary: 'x' })).toThrow(/^source_type/);
    expect(() => service.normalizeEpisode({ summary: 'x', source_type: 'review' })).toThrow(/^outcome/);
  });

  it('normalizes whitespace and optional fields the same way as normalizeLearningEpisode', () => {
    const input = payload({
      summary: '　 Synthetic summary\n',
      project_id: ' proj ',
      session_id: 12 as never,
      task_id: null,
      skill_refs: [' a/SKILL.md ', '', '   ', 3 as never],
      wiki_refs: 'specs/x' as never,
      evidence: 'text' as never,
      ingestion: { adapter_name: ' codex ', source_path: ' /tmp/x.jsonl ', fingerprint: ' fp ' },
    });
    const normalized = service.normalizeEpisode(input);
    expect(normalized).toEqual({
      source_type: 'session_log',
      project_id: ' proj ',
      session_id: null,
      task_id: null,
      skill_refs: [' a/SKILL.md '],
      wiki_refs: [],
      outcome: 'failure',
      summary: 'Synthetic summary',
      evidence: {},
      promotion_hint: 'auto',
      ingestion: { adapter_name: 'codex', source_path: '/tmp/x.jsonl', fingerprint: 'fp' },
    });
    expect(normalizeLearningEpisode(input)).toEqual(normalized);
  });

  it.each(['adapter_name', 'source_path', 'fingerprint'])('drops the ingestion when %s is blank', (key) => {
    const ingestion = { adapter_name: 'a', source_path: 'b', fingerprint: 'c', [key]: ' 　' };
    expect(service.normalizeEpisode(payload({ ingestion })).ingestion).toBeNull();
  });

  // Spec difference (reported, not changed): the promotion service uses `||` for the
  // default hint, so an empty string becomes 'auto', while normalizeLearningEpisode
  // uses `??` and rejects it.
  it('treats an empty promotion_hint as auto, unlike normalizeLearningEpisode', () => {
    const input = payload({ promotion_hint: '' as never });
    expect(service.normalizeEpisode(input).promotion_hint).toBe('auto');
    expect(() => normalizeLearningEpisode(input)).toThrow(/^promotion_hint must be/);
  });
});

describe('LearningPromotionService.recordEpisode with a fake pool', () => {
  it('inserts one episode with a generated lep_ id and returns deduped: false', async () => {
    const { pool, calls } = fakePool();
    const { service } = promotionService(pool);
    const result = await service.recordEpisode(payload({
      id: 'caller-id',
      summary: ' Synthetic summary ',
      skill_refs: ['s/SKILL.md'],
      evidence: { note: 'n' },
    } as never));

    expect(result).toMatchObject({ id: 'lep_id1', summary: 'Synthetic summary', deduped: false, ingestion: null });
    const inserts = writes(calls);
    expect(inserts).toHaveLength(1);
    expect(inserts[0].sql).toMatch(/^INSERT INTO learning_episodes/);
    expect(inserts[0].params).toEqual([
      'lep_id1', 'session_log', null, null, null, '["s/SKILL.md"]', '[]',
      'failure', 'Synthetic summary', '{"note":"n"}', 'auto',
    ]);
    expect(calls.some((c) => c.sql.includes('learning_artifact_ingestions'))).toBe(false);
  });

  it('writes nothing when the payload is invalid', async () => {
    const { pool, calls } = fakePool();
    const { service, generateId } = promotionService(pool);
    await expect(service.recordEpisode(payload({ outcome: 'ok' as never }))).rejects.toThrow(/^outcome must be/);
    expect(writes(calls)).toEqual([]);
    expect(generateId).not.toHaveBeenCalled();
  });

  it('records a new artifact ingestion after the episode, keyed by the trimmed identity', async () => {
    const { pool, calls } = fakePool();
    const { service } = promotionService(pool);
    const result = await service.recordEpisode(payload({
      ingestion: { adapter_name: ' codex ', source_path: ' log.jsonl ', fingerprint: ' fp1 ' },
    }));

    expect(result.deduped).toBe(false);
    const lookup = calls.find((c) => c.sql.startsWith('SELECT') && c.sql.includes('learning_artifact_ingestions'));
    expect(lookup?.params).toEqual(['codex', 'log.jsonl', 'fp1']);
    const inserts = writes(calls);
    expect(inserts.map((c) => c.sql.split(' (')[0])).toEqual([
      'INSERT INTO learning_episodes',
      'INSERT INTO learning_artifact_ingestions',
    ]);
    expect(inserts[1].params).toEqual(['lig_id2', 'codex', 'log.jsonl', 'fp1', 'lep_id1']);
  });

  it('returns the existing episode as deduped and only touches last_seen_at', async () => {
    const existing = {
      id: 'lep_existing',
      source_type: 'review',
      project_id: null,
      session_id: null,
      task_id: null,
      skill_refs: ['k/SKILL.md', 5, ''],
      wiki_refs: null,
      outcome: 'success',
      summary: 'Stored summary',
      evidence: null,
      promotion_hint: null,
    };
    const { pool, calls } = fakePool((sql) => (
      sql.startsWith('SELECT') && sql.includes('learning_artifact_ingestions') ? { rows: [existing] } : undefined
    ));
    const { service, generateId } = promotionService(pool);
    const ingestion = { adapter_name: 'codex', source_path: 'log.jsonl', fingerprint: 'fp1' };
    const result = await service.recordEpisode(payload({ summary: 'New summary', ingestion }));

    expect(result).toEqual({
      ...existing,
      skill_refs: ['k/SKILL.md'],
      wiki_refs: [],
      evidence: {},
      promotion_hint: 'auto',
      deduped: true,
      ingestion,
    });
    const changed = writes(calls);
    expect(changed).toHaveLength(1);
    expect(changed[0].sql).toMatch(/^UPDATE learning_artifact_ingestions SET last_seen_at = NOW\(\)/);
    expect(changed[0].params).toEqual(['codex', 'log.jsonl', 'fp1']);
    expect(generateId).not.toHaveBeenCalled();
  });

  it('skips the ingestion lookup when the identity is incomplete', async () => {
    const { pool, calls } = fakePool();
    const { service } = promotionService(pool);
    const result = await service.recordEpisode(payload({
      ingestion: { adapter_name: 'codex', source_path: 'log.jsonl', fingerprint: '' },
    }));
    expect(result.ingestion).toBeNull();
    expect(calls.some((c) => c.sql.includes('learning_artifact_ingestions'))).toBe(false);
  });

  it('propagates a pool failure', async () => {
    const { pool } = fakePool((sql) => {
      if (sql.startsWith('INSERT')) throw new Error('synthetic pool failure');
      return undefined;
    });
    const { service } = promotionService(pool);
    await expect(service.recordEpisode(payload())).rejects.toThrow('synthetic pool failure');
  });
});

describe('promotion boundaries: skill names and candidate decisions', () => {
  const steps20 = '12345678901234567890';

  it.each([
    ['abc', true],
    ['ab', false],
    ['a'.repeat(64), true],
    ['a'.repeat(65), false],
    [' fix-login ', true],
    ['Fix-login', false],
    ['1fix', false],
    ['fix--login', false],
    ['fix-login-', false],
    ['ログイン修正', false],
    [null, false],
  ])('isValidSkillName(%j) is %s', (name, expected) => {
    expect(isValidSkillName(name as never)).toBe(expected);
  });

  it('derives the skill slug from skill_refs, then skill_name, then project and summary', () => {
    expect(deriveSkillSlug({ skill_refs: ['.claude/skills/fix-login/SKILL.md'], summary: 'x' })).toBe('fix-login');
    expect(deriveSkillSlug({ skill_refs: ['.claude/skills/ログイン/SKILL.md'], skill_name: 'from-name', summary: 'x' }))
      .toBe('from-name');
    expect(deriveSkillSlug({ project_id: 'Demo Proj', summary: 'Fix  flaky test!' })).toBe('demo-proj-fix-flaky-test');
    expect(deriveSkillSlug({ summary: 'Retry' })).toBe('brainbase-retry');
  });

  it('refuses a skill slug for a summary without ASCII words', () => {
    expect(deriveSkillSlug({ summary: 'ログインの再試行を直す' })).toBeNull();
    expect(shouldCreateSkillCandidate({ summary: 'ログインの再試行を直す', promotion_hint: 'skill', evidence: { proposed_steps: steps20 } }))
      .toBe(false);
  });

  it('caps a derived slug at 64 characters without a trailing hyphen', () => {
    const slug = deriveSkillSlug({ project_id: 'p'.repeat(40), summary: `${'word '.repeat(20)}end` });
    expect(slug).not.toBeNull();
    expect(slug!.length).toBeLessThanOrEqual(64);
    expect(slug).not.toMatch(/-$/);
  });

  it('needs at least 20 trimmed characters of proposed_steps unless skill_refs are given', () => {
    const base = { summary: 'Retry login', promotion_hint: 'skill' };
    expect(shouldCreateSkillCandidate({ ...base, evidence: { proposed_steps: steps20.slice(1) } })).toBe(false);
    expect(shouldCreateSkillCandidate({ ...base, evidence: { proposed_steps: `  ${steps20.slice(1)}  ` } })).toBe(false);
    expect(shouldCreateSkillCandidate({ ...base, evidence: { proposed_steps: steps20 } })).toBe(true);
    expect(shouldCreateSkillCandidate({ ...base, skill_refs: ['.claude/skills/retry-login/SKILL.md'] })).toBe(true);
    // Long enough steps alone are a skill signal even with the auto hint.
    expect(shouldCreateSkillCandidate({ summary: 'Retry login', evidence: { proposed_steps: steps20 } })).toBe(true);
  });

  it.each([
    ['the wiki hint', { promotion_hint: 'wiki' }],
    ['the both hint', { promotion_hint: 'both' }],
    ['wiki_refs', { wiki_refs: ['specs/login'] }],
    ['a proposed_rule', { evidence: { proposed_rule: 'Always retry once' } }],
    ['a wiki keyword', { summary: 'Login policy note' }],
    ['a skill candidate', { evidence: { proposed_steps: steps20 } }],
  ])('creates a wiki candidate from %s', (_reason, overrides) => {
    expect(shouldCreateWikiCandidate({ summary: 'Synthetic note', ...overrides })).toBe(true);
  });

  it('creates no candidates for an episode without any signal', () => {
    const episode = { summary: 'Synthetic note', evidence: { proposed_rule: '   ' }, wiki_refs: [' '] };
    expect(shouldCreateWikiCandidate(episode)).toBe(false);
    expect(shouldCreateSkillCandidate(episode)).toBe(false);
  });

  it.each([
    [{ wiki_refs: ['specs/login'], summary: 'decision' }, 'specs'],
    [{ wiki_refs: ['notes/login'], summary: 'spike on login' }, 'spikes'],
    [{ summary: 'ADR for the login spec' }, 'decisions'],
    [{ summary: 'Synthetic note' }, 'architecture'],
  ])('classifies %j as %s', (episode, docType) => {
    expect(classifyWikiDocumentType(episode)).toBe(docType);
  });
});

describe('LearningPromotionService.proposePromotions with a fake pool', () => {
  const tempDirs: string[] = [];
  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  function pendingEpisode(overrides: Record<string, unknown> = {}) {
    return {
      id: 'lep_pending',
      source_type: 'review',
      project_id: 'demo',
      session_id: null,
      task_id: null,
      skill_refs: [],
      wiki_refs: [],
      outcome: 'success',
      summary: 'Retry login once',
      evidence: { proposed_steps: 'Open the page\nRetry the login once' },
      promotion_hint: 'both',
      ...overrides,
    };
  }

  function poolWithPending(episodes: unknown[], failOn?: (params: unknown[] | undefined) => boolean) {
    return fakePool((sql, params) => {
      if (sql.includes('FROM learning_episodes WHERE processed_at IS NULL')) return { rows: episodes };
      if (failOn && sql.startsWith('INSERT INTO promotion_candidates') && failOn(params)) {
        throw new Error('synthetic insert failure');
      }
      return undefined;
    });
  }

  const candidateInserts = (calls: SqlCall[]) => calls.filter((c) => c.sql.startsWith('INSERT INTO promotion_candidates'));
  const processedIds = (calls: SqlCall[]) => calls
    .filter((c) => c.sql.startsWith('UPDATE learning_episodes SET processed_at'))
    .map((c) => c.params?.[0]);

  it('returns nothing and writes nothing when no episode is pending', async () => {
    const { pool, calls } = poolWithPending([]);
    const { service } = promotionService(pool);
    await expect(service.proposePromotions()).resolves.toEqual([]);
    expect(writes(calls)).toEqual([]);
  });

  it('creates a linked document and skill candidate in manual mode and marks the episode processed', async () => {
    const { pool, calls } = poolWithPending([pendingEpisode()]);
    const { service } = promotionService(pool);
    const created = await service.proposePromotions({ applyMode: 'manual' });

    expect(created.map((c: { pillar: string }) => c.pillar)).toEqual(['document', 'skill']);
    const [doc, skill] = created;
    expect(doc).toMatchObject({
      id: 'prm_id1',
      target_ref: 'architecture/retry-login-once',
      status: 'evaluated',
      apply_mode: 'manual',
      risk_level: 'low',
      source_episode_ids: ['lep_pending'],
    });
    expect(skill).toMatchObject({
      id: 'prm_id2',
      target_ref: '.claude/skills/demo-retry-login-once/SKILL.md',
      linked_wiki_candidate_id: 'prm_id1',
      linked_candidate_ids: ['prm_id1'],
      apply_mode: 'manual',
      doc_type: 'procedure',
    });
    expect(skill.proposed_content).toContain('- Open the page\n- Retry the login once');
    expect(skill.proposed_content).toContain('- architecture/retry-login-once');
    expect(candidateInserts(calls)).toHaveLength(2);
    expect(processedIds(calls)).toEqual(['lep_pending']);
  });

  it('treats an unknown apply mode as manual', async () => {
    const { pool } = poolWithPending([pendingEpisode()]);
    const { service } = promotionService(pool, { repoRoot: '/nonexistent-synthetic-root' });
    const created = await service.proposePromotions({ applyMode: 'yes' });
    expect(created.map((c: { apply_mode: string }) => c.apply_mode)).toEqual(['manual', 'manual']);
  });

  it('in auto mode writes the linked skill under repoRoot and leaves the retired wiki manual', async () => {
    const repoRoot = await mkdtemp(path.join(os.tmpdir(), 'learning-boundary-'));
    tempDirs.push(repoRoot);
    const { pool, calls } = poolWithPending([pendingEpisode()]);
    const { service } = promotionService(pool, { repoRoot });
    const [doc, skill] = await service.proposePromotions({ applyMode: 'auto' });

    expect(doc).toMatchObject({ apply_mode: 'manual', apply_error: expect.stringContaining('Wiki storage is retired') });
    expect(skill).toMatchObject({
      apply_mode: 'auto',
      status: 'applied',
      materialized_ref: '.claude/skills/demo-retry-login-once/SKILL.md',
    });
    const written = await readFile(path.join(repoRoot, '.claude/skills/demo-retry-login-once/SKILL.md'), 'utf-8');
    expect(written).toBe(skill.proposed_content);
    expect(written.startsWith('---\nname: demo-retry-login-once\n')).toBe(true);
    expect(processedIds(calls)).toEqual(['lep_pending']);
  });

  it('keeps every candidate manual when the evidence flags a conflict, even in auto mode', async () => {
    const repoRoot = await mkdtemp(path.join(os.tmpdir(), 'learning-boundary-'));
    tempDirs.push(repoRoot);
    const episode = pendingEpisode({
      outcome: 'failure',
      evidence: { proposed_steps: 'Open the page\nRetry the login once', requires_manual_review: true },
    });
    const { pool } = poolWithPending([episode]);
    const { service } = promotionService(pool, { repoRoot });
    const created = await service.proposePromotions({ applyMode: 'auto' });

    expect(created.map((c: { apply_mode: string; risk_level: string }) => [c.apply_mode, c.risk_level])).toEqual([
      ['manual', 'medium'],
      ['manual', 'high'],
    ]);
    expect(created[0].evaluation_summary).toMatchObject({ explicit_conflict: true, contradiction_passed: false });
    await expect(readFile(path.join(repoRoot, '.claude/skills/demo-retry-login-once/SKILL.md'), 'utf-8'))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('creates the linked wiki candidate for a skill-only hint too', async () => {
    const { pool } = poolWithPending([pendingEpisode({ promotion_hint: 'skill', summary: 'Retry login once' })]);
    const { service } = promotionService(pool, { repoRoot: null });
    const created = await service.proposePromotions({ applyMode: 'auto' });
    // A skill signal also makes a wiki candidate, so the skill ends up linked.
    expect(created.map((c: { pillar: string }) => c.pillar)).toEqual(['document', 'skill']);
    expect(created[1].linked_wiki_candidate_id).toBe(created[0].id);
  });

  it('skips the skill candidate when no ASCII skill name can be derived', async () => {
    const { pool, calls } = poolWithPending([pendingEpisode({ summary: 'ログインを一度だけ再試行する' })]);
    const { service } = promotionService(pool);
    const created = await service.proposePromotions();
    expect(created.map((c: { pillar: string }) => c.pillar)).toEqual(['document']);
    expect(processedIds(calls)).toEqual(['lep_pending']);
  });

  it('leaves a failing episode unprocessed and continues with the next one', async () => {
    const failing = pendingEpisode({ id: 'lep_fail', summary: 'Broken episode', promotion_hint: 'wiki', evidence: {} });
    const healthy = pendingEpisode({ id: 'lep_ok', summary: 'Healthy episode', promotion_hint: 'wiki', evidence: {} });
    const { pool, calls } = poolWithPending(
      [failing, healthy],
      (params) => JSON.stringify(params ?? []).includes('lep_fail'),
    );
    const { service } = promotionService(pool);
    const created = await service.proposePromotions();

    expect(created.map((c: { source_episode_ids: string[] }) => c.source_episode_ids)).toEqual([['lep_ok']]);
    expect(processedIds(calls)).toEqual(['lep_ok']);
  });
});
