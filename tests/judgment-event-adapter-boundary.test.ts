import { describe, expect, it } from 'vitest';

import {
  DEFAULT_JUDGMENT_EVENT_PROJECT_CODE,
  JUDGMENT_EVENT_PROJECT_CODE_PATTERN,
  isProjectCodeAllowed,
  normalizeJudgmentEventProjectCode,
  sanitizeJudgmentAnswer,
  toKnowledgeEventFromJudgmentEpisode
} from '../src/judgment-event-adapter.js';

describe('sanitizeJudgmentAnswer', () => {
  it.each([undefined, null, 0, {}, ' \t\r\n', '📚 audit\r\n⚠️ warning\r\n🔁 retry\r\n🛠️ tool'])(
    'returns null without usable text (%j)',
    (answer) => {
      expect(sanitizeJudgmentAnswer(answer)).toBeNull();
    }
  );

  it('removes audit lines before screening and preserves inline markers across CRLF', () => {
    expect(sanitizeJudgmentAnswer(' first\r\n📚 audit@example.invalid\r\nnext 🧠 note ')).toEqual({
      sensitive: false,
      summary: 'first\nnext 🧠 note'
    });
  });

  it('keeps exactly 2000 characters but screens the entire answer before truncation', () => {
    const prefix = 'a'.repeat(1999) + 'b';
    expect(sanitizeJudgmentAnswer(prefix + 'c')).toEqual({ sensitive: false, summary: prefix });
    expect(sanitizeJudgmentAnswer(prefix + ' test@example.invalid')).toEqual({
      sensitive: true,
      redaction_status: 'needs_redaction'
    });
  });
});

const maxCode = '0' + 'a'.repeat(60) + '._-';
const overlongCode = maxCode + '1';

describe('judgment project code boundaries', () => {
  it('uses a 64-character code as the longest accepted value', () => {
    expect(maxCode).toHaveLength(64);
    expect(overlongCode).toHaveLength(65);
  });

  it.each(['0', 'z', maxCode])('accepts %s after trimming only at normalization', (code) => {
    const padded = '\t' + code + '\n';
    expect(JUDGMENT_EVENT_PROJECT_CODE_PATTERN.test(code)).toBe(true);
    expect(JUDGMENT_EVENT_PROJECT_CODE_PATTERN.test(padded)).toBe(false);
    expect(normalizeJudgmentEventProjectCode(padded)).toBe(code);
    expect(isProjectCodeAllowed(code, [padded, code])).toBe(true);
    expect(isProjectCodeAllowed(padded, [padded])).toBe(false);
  });

  it.each(['', ' \t', 'A', 'aB', '.a', '_a', '-a', 'a b', 'a\nb', 'ａ', overlongCode])(
    'rejects %j even when the allowlist contains the same value',
    (code) => {
      expect(JUDGMENT_EVENT_PROJECT_CODE_PATTERN.test(code)).toBe(false);
      expect(normalizeJudgmentEventProjectCode(code)).toBeNull();
      expect(isProjectCodeAllowed(code, [code])).toBe(false);
    }
  );

  it.each([null, undefined, 0, { code: 'a' }, ['a']])('does not coerce %j into a code', (value) => {
    expect(normalizeJudgmentEventProjectCode(value)).toBeNull();
  });

  it('requires an explicit list and a full match even at the length limit', () => {
    expect(isProjectCodeAllowed(undefined, [maxCode])).toBe(false);
    expect(isProjectCodeAllowed(null, [maxCode])).toBe(false);
    expect(isProjectCodeAllowed(maxCode, null)).toBe(false);
    expect(isProjectCodeAllowed(maxCode, undefined)).toBe(false);
    expect(isProjectCodeAllowed(maxCode, [])).toBe(false);
    expect(isProjectCodeAllowed(maxCode, [maxCode.slice(0, -1), overlongCode])).toBe(false);
    expect(isProjectCodeAllowed('brainbase', ['*', 'BRAINBASE'])).toBe(false);
  });
});

describe('toKnowledgeEventFromJudgmentEpisode', () => {
  const episode = {
    completion_status: 'complete',
    episode_id: 'episode-1',
    session_id: 'session-1',
    turn_id: 'turn-1',
    finalized_at: '2026-01-01T00:00:00.000Z',
    answer_digest: 'digest-1'
  };

  it.each([null, undefined, {}, { completion_status: 'complete' }, {
    completion_status: 'complete', final_answer: '📚 audit'
  }, { ...episode, completion_status: 'partial', final_answer: 'answer' }])(
    'skips %j before validating identifiers',
    (input) => {
      expect(toKnowledgeEventFromJudgmentEpisode(input)).toBeNull();
    }
  );

  it.each(['episode_id', 'session_id', 'turn_id', 'finalized_at', 'answer_digest'])(
    'requires a nonempty string for %s when an answer is present',
    (field) => {
      for (const value of [undefined, '', 0]) {
        expect(() => toKnowledgeEventFromJudgmentEpisode({
          ...episode, final_answer: 'answer', [field]: value
        })).toThrow(new Error(`${field} is required`));
      }
    }
  );

  it('projects a minimal episode with the default project and non-authoritative flags', () => {
    const event = toKnowledgeEventFromJudgmentEpisode({ ...episode, final_answer: 'answer' });
    expect(event?.applicability_scope).toEqual({
      scope: 'judgment_episode',
      project_code: DEFAULT_JUDGMENT_EVENT_PROJECT_CODE
    });
    expect(event?.decision_authority).toEqual({
      kind: 'judgment_receipt', authorized: false, graph_promotion_allowed: false
    });
    expect(event?.source).toEqual({ type: 'codex_judgment', ref: 'session-1:turn-1' });
    expect(event?.source_pointer.uri).toBe('codex://threads/session-1#turn=turn-1');
    expect(event?.event_id).toMatch(/^kev_[0-9a-f]{64}$/u);
    expect(event?.payload).toEqual({ summary: 'answer' });
    expect(event?.semantic_state).toBeUndefined();
  });

  it('projects an explicitly redacted episode even without answer text', () => {
    const event = toKnowledgeEventFromJudgmentEpisode({ ...episode, redaction_status: 'needs_redaction' });
    expect(event?.semantic_state).toBe('quarantined');
    expect(event?.payload).toEqual({ redaction_status: 'needs_redaction' });
  });

  it('uses the payload before the episode summary and checks the trimmed scope before the payload code', () => {
    const event = toKnowledgeEventFromJudgmentEpisode({
      ...episode,
      final_summary: '',
      final_answer: null,
      summary: 'lower priority',
      project_code: null,
      applicability_scope: { project_code: ` ${maxCode} ` },
      payload: { summary: 'selected', project_code: 'other' }
    }, { allowedProjectCodes: [maxCode] });
    expect(event?.payload).toEqual({ summary: 'selected' });
    expect(event?.applicability_scope.project_code).toBe(maxCode);
  });

  it.each([
    { request: ' requested ', receipt: 'adopted', expected: 'requested' },
    { request: ' ', receipt: ' adopted ', expected: 'adopted' },
    { request: null, receipt: '\t', expected: 'fallback' }
  ])('resolves $expected from adoption request, receipt and fallback in order', ({ request, receipt, expected }) => {
    const event = toKnowledgeEventFromJudgmentEpisode({
      ...episode,
      final_answer: 'answer',
      adoption: { request: { project_code: request }, receipt: { project_code: receipt } }
    }, {
      fallbackProjectCode: ' fallback ',
      allowedProjectCodes: [expected]
    });
    expect(event?.applicability_scope.project_code).toBe(expected);
  });

  it.each([
    { receipt: ' adopted ', route: 'route', expected: 'adopted' },
    { receipt: ' ', route: ' route ', expected: 'route' },
    { receipt: null, route: '\t', expected: 'fallback' }
  ])('resolves $expected from adoption receipt, opted-in initial route and fallback in order', ({ receipt, route, expected }) => {
    const event = toKnowledgeEventFromJudgmentEpisode({
      ...episode,
      final_answer: 'answer',
      adoption: { request: { project_code: ' ' }, receipt: { project_code: receipt } },
      initial_route_receipt: { project_code: route }
    }, {
      useInitialRouteProjectCode: true,
      fallbackProjectCode: ' fallback ',
      allowedProjectCodes: [expected]
    });
    expect(event?.applicability_scope.project_code).toBe(expected);
  });

  it('ignores the initial route receipt unless useInitialRouteProjectCode is exactly true', () => {
    const input = { ...episode, final_answer: 'answer', initial_route_receipt: { project_code: 'route' } };
    expect(toKnowledgeEventFromJudgmentEpisode(input)?.applicability_scope.project_code)
      .toBe(DEFAULT_JUDGMENT_EVENT_PROJECT_CODE);
    expect(toKnowledgeEventFromJudgmentEpisode(input, { useInitialRouteProjectCode: false })
      ?.applicability_scope.project_code).toBe(DEFAULT_JUDGMENT_EVENT_PROJECT_CODE);
    expect(() => toKnowledgeEventFromJudgmentEpisode(
      { ...input, initial_route_receipt: { project_code: 'Route' } },
      { useInitialRouteProjectCode: true }
    )).toThrow('project_code is invalid');
  });

  it('copies a host organizationId to both scopes and rejects an empty one', () => {
    const event = toKnowledgeEventFromJudgmentEpisode(
      { ...episode, final_answer: 'answer', organization_id: 'episode-org' },
      { organizationId: 'org-1' }
    );
    expect(event?.organization_id).toBe('org-1');
    expect(event?.applicability_scope).toEqual({
      scope: 'judgment_episode', project_code: DEFAULT_JUDGMENT_EVENT_PROJECT_CODE, organization_id: 'org-1'
    });
    expect(toKnowledgeEventFromJudgmentEpisode({ ...episode, final_answer: 'answer', organization_id: 'episode-org' }))
      .not.toHaveProperty('organization_id');
    expect(() => toKnowledgeEventFromJudgmentEpisode(
      { ...episode, final_answer: 'answer' },
      { organizationId: '' }
    )).toThrow('organizationId is required');
  });

  it('does not bypass an invalid nested code with a valid lower-priority project', () => {
    expect(() => toKnowledgeEventFromJudgmentEpisode({
      ...episode,
      final_answer: 'answer',
      applicability_scope: { project_code: overlongCode },
      payload: { project_code: 'other' }
    })).toThrow('project_code is invalid');
    expect(() => toKnowledgeEventFromJudgmentEpisode({
      ...episode, final_answer: 'answer', project_code: 'Brainbase'
    })).toThrow('project_code is invalid');
  });

  it.each(['', '  ', 'Fallback', overlongCode])('rejects an invalid fallbackProjectCode %j', (fallbackProjectCode) => {
    expect(() => toKnowledgeEventFromJudgmentEpisode(
      { ...episode, final_answer: 'answer' },
      { fallbackProjectCode }
    )).toThrow('fallbackProjectCode is invalid');
  });

  it('skips or rejects an out-of-scope project according to onProjectOutOfScope', () => {
    const input = { ...episode, final_answer: 'answer', project_code: 'other' };
    expect(toKnowledgeEventFromJudgmentEpisode(input, { allowedProjectCodes: ['brainbase'] })).toBeNull();
    expect(toKnowledgeEventFromJudgmentEpisode(input, { allowedProjectCodes: [] })).toBeNull();
    let caught: unknown;
    try {
      toKnowledgeEventFromJudgmentEpisode(input, {
        allowedProjectCodes: ['brainbase'], onProjectOutOfScope: 'reject'
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error & { code?: string }).code).toBe('knowledge_project_access_denied');
    expect((caught as Error).message).toBe('knowledge_project_access_denied:other');
  });
});
