import { describe, expect, it, vi } from 'vitest';
import {
  LearningService,
  normalizeLearningEpisode,
  type LearningEpisodeStore,
  type NewLearningEpisode,
  type RecordedLearningEpisode,
} from '../src/learning-service.js';

// Boundary checks for the learning-episode normalizer and the recording service.
// Only synthetic payloads and an in-memory fake store are used: no DB, no network.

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
