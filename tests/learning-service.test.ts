import { describe, expect, it, vi } from 'vitest';
import {
  LearningService,
  normalizeLearningEpisode,
  type LearningEpisodeStore,
  type NewLearningEpisode,
  type RecordedLearningEpisode,
} from '../src/learning-service.js';

function basePayload(overrides: Partial<NewLearningEpisode> = {}): NewLearningEpisode {
  return {
    source_type: 'review',
    outcome: 'success',
    summary: 'Keep fixtures in memory',
    ...overrides,
  };
}

describe('normalizeLearningEpisode validation', () => {
  it.each(['', '   ', '\n\t '])('rejects summary %j', (summary) => {
    expect(() => normalizeLearningEpisode(basePayload({ summary }))).toThrow('summary is required');
  });

  it('rejects an unknown source_type', () => {
    expect(() => normalizeLearningEpisode(basePayload({ source_type: 'chat' as never }))).toThrow(
      'source_type must be review, explicit_learn, session_log, or codex_session_log',
    );
  });

  it('rejects an unknown outcome', () => {
    expect(() => normalizeLearningEpisode(basePayload({ outcome: 'unknown' as never }))).toThrow(
      'outcome must be success, failure, or partial',
    );
  });

  it('rejects an unknown promotion_hint', () => {
    expect(() => normalizeLearningEpisode(basePayload({ promotion_hint: 'docs' as never }))).toThrow(
      'promotion_hint must be auto, wiki, skill, or both',
    );
  });
});

describe('normalizeLearningEpisode normalization', () => {
  it('trims summary and defaults promotion_hint to auto', () => {
    const episode = normalizeLearningEpisode(basePayload({ summary: '  learned something  ' }));
    expect(episode.summary).toBe('learned something');
    expect(episode.promotion_hint).toBe('auto');
  });

  it('drops empty and non-string skill_refs and wiki_refs', () => {
    const episode = normalizeLearningEpisode(
      basePayload({
        skill_refs: ['skill-a', '', '  ', 42, null, 'skill-b'] as never,
        wiki_refs: ['', 'wiki/page', { ref: 'x' }] as never,
      }),
    );
    expect(episode.skill_refs).toEqual(['skill-a', 'skill-b']);
    expect(episode.wiki_refs).toEqual(['wiki/page']);
  });

  it('returns trimmed ingestion when all three identity fields are present', () => {
    const episode = normalizeLearningEpisode(
      basePayload({
        ingestion: { adapter_name: ' codex ', source_path: ' /logs/a.jsonl ', fingerprint: ' sha256:abc ' },
      }),
    );
    expect(episode.ingestion).toEqual({
      adapter_name: 'codex',
      source_path: '/logs/a.jsonl',
      fingerprint: 'sha256:abc',
    });
  });

  it.each([
    { adapter_name: '', source_path: '/logs/a.jsonl', fingerprint: 'sha256:abc' },
    { adapter_name: 'codex', source_path: '   ', fingerprint: 'sha256:abc' },
    { adapter_name: 'codex', source_path: '/logs/a.jsonl' },
    { adapter_name: 'codex', source_path: '/logs/a.jsonl', fingerprint: 7 },
  ])('returns null ingestion when an identity field is missing or blank: %j', (ingestion) => {
    const episode = normalizeLearningEpisode(basePayload({ ingestion: ingestion as never }));
    expect(episode.ingestion).toBeNull();
  });

  it.each([null, undefined, 'text', 5])('turns non-object evidence %j into {}', (evidence) => {
    const episode = normalizeLearningEpisode(basePayload({ evidence: evidence as never }));
    expect(episode.evidence).toEqual({});
  });
});

describe('LearningService.recordEpisode', () => {
  it('records the normalized episode with a lep_ id and returns the store result', async () => {
    const recorded: RecordedLearningEpisode = {
      id: 'lep_from_store',
      deduped: false,
      source_type: 'explicit_learn',
      outcome: 'partial',
      summary: 'stored',
    };
    const record = vi.fn<LearningEpisodeStore['record']>(async () => recorded);
    const service = new LearningService({ record });

    const payload = basePayload({
      source_type: 'explicit_learn',
      outcome: 'partial',
      summary: '  remember this  ',
      skill_refs: ['skill-a', ''],
      evidence: { pr: 1 },
    });
    const result = await service.recordEpisode(payload);

    expect(result).toBe(recorded);
    expect(record).toHaveBeenCalledTimes(1);
    const [arg] = record.mock.calls[0];
    expect(arg.id).toEqual(expect.stringMatching(/^lep_.+/));
    const { id: _id, ...rest } = arg;
    expect(rest).toEqual(normalizeLearningEpisode(payload));
  });
});
