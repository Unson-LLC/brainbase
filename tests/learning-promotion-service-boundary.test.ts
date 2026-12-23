import { describe, expect, it } from 'vitest';
import {
  classifyWikiDocumentType,
  deriveCanonicalWikiTargetRef,
  deriveSkillSlug,
  isValidSkillName,
  shouldCreateSkillCandidate,
  shouldCreateWikiCandidate,
  type LearningEpisode,
} from '../src/learning-candidate.js';

// Boundary tests for the pure promotion helpers (skill name validation and
// skill/wiki candidate decisions). Synthetic episodes only; no I/O.

function episode(overrides: Partial<LearningEpisode> = {}): LearningEpisode {
  return {
    summary: 'zzz',
    source_type: 'review',
    outcome: 'accepted',
    ...overrides,
  };
}

const STEPS_20 = 'a'.repeat(20);
const STEPS_19 = 'a'.repeat(19);

describe('isValidSkillName', () => {
  it('accepts the length boundaries 3 and 64', () => {
    expect(isValidSkillName('abc')).toBe(true);
    expect(isValidSkillName('a'.repeat(64))).toBe(true);
  });

  it('rejects the length boundaries 2 and 65', () => {
    expect(isValidSkillName('ab')).toBe(false);
    expect(isValidSkillName('a'.repeat(65))).toBe(false);
  });

  it('trims surrounding whitespace before checking length and pattern', () => {
    expect(isValidSkillName('  abc  ')).toBe(true);
    expect(isValidSkillName('  ab  ')).toBe(false);
    expect(isValidSkillName(`  ${'a'.repeat(64)}  `)).toBe(true);
  });

  it.each([
    ['1abc', 'leading digit'],
    ['-abc', 'leading dash'],
    ['abc-', 'trailing dash'],
    ['ab--cd', 'double dash'],
    ['Abc', 'uppercase'],
    ['ab_cd', 'underscore'],
    ['ab cd', 'inner space'],
    ['ab.cd', 'dot'],
    ['スキル名', 'non-ASCII'],
    ['', 'empty string'],
  ])('rejects %j (%s)', (name) => {
    expect(isValidSkillName(name)).toBe(false);
  });

  it('accepts kebab-case with digits after the first character', () => {
    expect(isValidSkillName('a1-2b-c3')).toBe(true);
  });

  it.each([null, undefined, 123, {}, ['abc']])('rejects non-string %j', (value) => {
    expect(isValidSkillName(value)).toBe(false);
  });
});

describe('deriveSkillSlug', () => {
  it('takes the directory segment of the first skill_ref', () => {
    expect(deriveSkillSlug(episode({ skill_refs: ['skills/fix-lint/SKILL.md'] }))).toBe('fix-lint');
  });

  it('falls back when the skill_ref has no directory segment or an invalid one', () => {
    expect(deriveSkillSlug(episode({ summary: 'lint', skill_refs: ['fix-lint'] }))).toBe('brainbase-lint');
    expect(deriveSkillSlug(episode({ summary: 'lint', skill_refs: ['Bad_Dir/SKILL.md'] }))).toBe('brainbase-lint');
  });

  it('uses a trimmed valid skill_name before deriving from the summary', () => {
    expect(deriveSkillSlug(episode({ summary: 'lint', skill_name: '  my-skill  ' }))).toBe('my-skill');
  });

  it('ignores an invalid skill_name', () => {
    expect(deriveSkillSlug(episode({ summary: 'lint', skill_name: 'My Skill' }))).toBe('brainbase-lint');
  });

  it('normalizes the summary to ASCII kebab-case with the project prefix', () => {
    expect(deriveSkillSlug(episode({ project_id: 'Proj_A', summary: '  Fix   Lint!! Order  ' })))
      .toBe('proj-a-fix-lint-order');
  });

  it('returns null when the summary has no ASCII alphanumerics', () => {
    expect(deriveSkillSlug(episode({ summary: '日本語だけの要約' }))).toBeNull();
    expect(deriveSkillSlug(episode({ summary: '' }))).toBeNull();
  });

  it('drops a non-ASCII project segment instead of adding a leading dash', () => {
    expect(deriveSkillSlug(episode({ project_id: '雲孫', summary: 'fix lint' }))).toBe('fix-lint');
  });

  it('returns null when the combined name would start with a digit', () => {
    expect(deriveSkillSlug(episode({ project_id: '雲孫', summary: '123 fix' }))).toBeNull();
  });

  it('returns null when the combined name is shorter than 3 characters', () => {
    expect(deriveSkillSlug(episode({ project_id: '雲孫', summary: 'ab' }))).toBeNull();
  });
});

describe('classifyWikiDocumentType', () => {
  it.each(['architecture', 'specs', 'stories', 'decisions', 'spikes'])(
    'uses the known wiki_refs prefix %s over keywords',
    (prefix) => {
      expect(classifyWikiDocumentType(episode({ summary: 'decision spec', wiki_refs: [`${prefix}/x`] }))).toBe(prefix);
    },
  );

  it('treats the wiki_refs prefix case-sensitively and falls back to keyword routing', () => {
    // "Stories" is not a known prefix, so keyword rules decide ("adr" → decisions)
    expect(classifyWikiDocumentType(episode({ summary: 'adr', wiki_refs: ['Stories/x'] }))).toBe('decisions');
  });

  it('includes wiki_refs text in keyword routing', () => {
    expect(classifyWikiDocumentType(episode({ summary: 'zzz', wiki_refs: ['notes/prototype-x'] }))).toBe('spikes');
  });

  it('skips blank wiki_refs before reading the prefix', () => {
    expect(classifyWikiDocumentType(episode({ summary: 'zzz', wiki_refs: ['  ', 'spikes/x'] }))).toBe('spikes');
  });

  it('matches keywords as substrings (e.g. "api" inside "rapid")', () => {
    expect(classifyWikiDocumentType(episode({ summary: 'rapid' }))).toBe('specs');
  });

  it('returns architecture when nothing matches', () => {
    expect(classifyWikiDocumentType(episode({ summary: 'zzz' }))).toBe('architecture');
  });
});

describe('shouldCreateSkillCandidate', () => {
  it('passes the steps gate at exactly 20 characters and fails at 19', () => {
    expect(shouldCreateSkillCandidate(episode({ summary: 'lint', evidence: { proposed_steps: STEPS_20 } }))).toBe(true);
    expect(shouldCreateSkillCandidate(episode({ summary: 'lint', evidence: { proposed_steps: STEPS_19 } }))).toBe(false);
  });

  it('measures the steps length after trimming', () => {
    const padded = `   ${STEPS_19}   `;
    expect(shouldCreateSkillCandidate(episode({ summary: 'lint', evidence: { proposed_steps: padded } }))).toBe(false);
  });

  it('ignores non-string proposed_steps', () => {
    const steps = ['a'.repeat(30)];
    expect(shouldCreateSkillCandidate(episode({ summary: 'lint', evidence: { proposed_steps: steps } }))).toBe(false);
  });

  it('waives the steps gate when explicit skill_refs exist', () => {
    expect(shouldCreateSkillCandidate(episode({ skill_refs: ['skills/fix-lint/SKILL.md'] }))).toBe(true);
  });

  it('does not waive the steps gate for blank skill_refs', () => {
    expect(shouldCreateSkillCandidate(episode({ summary: 'lint', skill_refs: ['  '] }))).toBe(false);
  });

  it('rejects even with long steps when no ASCII skill name is derivable', () => {
    const ep = episode({ summary: '日本語', promotion_hint: 'skill', evidence: { proposed_steps: STEPS_20 } });
    expect(shouldCreateSkillCandidate(ep)).toBe(false);
  });
});

describe('shouldCreateWikiCandidate', () => {
  it('returns false for an episode without any signal', () => {
    expect(shouldCreateWikiCandidate(episode())).toBe(false);
  });

  it('ignores blank or non-string proposed_rule', () => {
    expect(shouldCreateWikiCandidate(episode({ evidence: { proposed_rule: '   ' } }))).toBe(false);
    expect(shouldCreateWikiCandidate(episode({ evidence: { proposed_rule: 42 } }))).toBe(false);
  });

  it('accepts a non-blank proposed_rule', () => {
    expect(shouldCreateWikiCandidate(episode({ evidence: { proposed_rule: 'x' } }))).toBe(true);
  });

  it('ignores blank wiki_refs', () => {
    expect(shouldCreateWikiCandidate(episode({ wiki_refs: ['', '  '] }))).toBe(false);
  });

  it('detects wiki signal keywords in evidence values', () => {
    expect(shouldCreateWikiCandidate(episode({ evidence: { note: '判断基準を明文化' } }))).toBe(true);
  });

  it('falls through to the skill decision at the steps boundary', () => {
    expect(shouldCreateWikiCandidate(episode({ summary: 'lint', evidence: { proposed_steps: STEPS_20 } }))).toBe(true);
    expect(shouldCreateWikiCandidate(episode({ summary: 'lint', evidence: { proposed_steps: STEPS_19 } }))).toBe(false);
  });
});

describe('deriveCanonicalWikiTargetRef', () => {
  it('returns the first non-blank wiki_ref verbatim', () => {
    expect(deriveCanonicalWikiTargetRef(episode({ wiki_refs: ['  ', 'specs/My Doc'] }))).toBe('specs/My Doc');
  });

  it('uses an explicit docType argument over classification', () => {
    expect(deriveCanonicalWikiTargetRef(episode({ summary: 'decision note' }), 'spikes')).toBe('spikes/decision-note');
  });

  it('keeps Japanese characters in the slug and lowercases ASCII', () => {
    expect(deriveCanonicalWikiTargetRef(episode({ summary: '仕様 の Notes!' }))).toBe('specs/仕様-の-notes');
  });

  it('falls back to untitled for empty or symbol-only summaries', () => {
    expect(deriveCanonicalWikiTargetRef(episode({ summary: '' }))).toBe('architecture/untitled');
    expect(deriveCanonicalWikiTargetRef(episode({ summary: '!!!' }))).toBe('architecture/untitled');
  });

  it('caps the slug at 48 characters', () => {
    const ref = deriveCanonicalWikiTargetRef(episode({ summary: 'z'.repeat(60) }));
    expect(ref).toBe(`architecture/${'z'.repeat(48)}`);
  });
});
