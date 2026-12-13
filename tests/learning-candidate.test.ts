import { describe, expect, it } from 'vitest';
import {
  buildSkillCandidateContent,
  buildWikiCandidateContent,
  classifyWikiDocumentType,
  deriveCanonicalWikiTargetRef,
  deriveSkillSlug,
  deriveSkillTargetRef,
  isValidSkillName,
  shouldCreateSkillCandidate,
  shouldCreateWikiCandidate,
  type LearningEpisode,
} from '../src/learning-candidate.js';

const STEPS = 'run the linter\nfix the import order\nrerun tests';

function episode(overrides: Partial<LearningEpisode> = {}): LearningEpisode {
  return {
    summary: 'plain note',
    source_type: 'review',
    outcome: 'accepted',
    ...overrides,
  };
}

describe('promotion_hint routing', () => {
  const skillReady = { summary: 'lint import order', evidence: { proposed_steps: STEPS } };

  it.each([
    ['auto', false],
    ['wiki', true],
    ['skill', false],
    ['both', true],
  ] as const)('hint=%s on an episode without any signal → wiki=%s, skill gate closed', (hint, wiki) => {
    const bare = episode({ summary: 'zzz', promotion_hint: hint });
    expect(shouldCreateWikiCandidate(bare)).toBe(wiki);
    // no proposed_steps and no skill_refs → the skill quality gate rejects every hint
    expect(shouldCreateSkillCandidate(bare)).toBe(false);
  });

  it.each(['auto', 'wiki', 'skill', 'both'] as const)(
    'hint=%s with gate-passing steps → wiki and skill candidates',
    (hint) => {
      // proposed_steps that pass the gate are themselves a skill signal, so even hint=wiki yields a skill
      const ready = episode({ summary: 'zzz', promotion_hint: hint, evidence: { proposed_steps: STEPS } });
      expect(shouldCreateSkillCandidate(ready)).toBe(true);
      expect(shouldCreateWikiCandidate(ready)).toBe(true);
    },
  );

  it('treats a missing hint as auto', () => {
    expect(shouldCreateWikiCandidate(episode({ summary: 'zzz' }))).toBe(false);
    expect(shouldCreateSkillCandidate(episode({ summary: 'zzz' }))).toBe(false);
  });

  it('hint=skill does not promote to skill when the steps are too short', () => {
    const ep = episode({ ...skillReady, promotion_hint: 'skill', evidence: { proposed_steps: 'too short' } });
    expect(shouldCreateSkillCandidate(ep)).toBe(false);
  });

  it('hint=skill still needs an ASCII-derivable skill name', () => {
    const ep = episode({ summary: '日本語だけの要約', project_id: null, promotion_hint: 'skill', evidence: { proposed_steps: STEPS } });
    // project segment falls back to "brainbase" but the summary slug is empty → no skill
    expect(deriveSkillSlug(ep)).toBeNull();
    expect(shouldCreateSkillCandidate(ep)).toBe(false);
  });

  it('explicit skill_refs waive the steps gate and promote to skill', () => {
    const ep = episode({ summary: '日本語', skill_refs: ['.claude/skills/fix-imports/SKILL.md'] });
    expect(shouldCreateSkillCandidate(ep)).toBe(true);
    expect(deriveSkillTargetRef(ep)).toBe('.claude/skills/fix-imports/SKILL.md');
  });

  it('auto promotes to skill from proposed_steps once the gate passes', () => {
    expect(shouldCreateSkillCandidate(episode({ ...skillReady, promotion_hint: 'auto' }))).toBe(true);
  });

  it('auto promotes to wiki from wiki_refs, proposed_rule or signal keywords', () => {
    expect(shouldCreateWikiCandidate(episode({ wiki_refs: ['specs/x'] }))).toBe(true);
    expect(shouldCreateWikiCandidate(episode({ evidence: { proposed_rule: 'always pin versions' } }))).toBe(true);
    expect(shouldCreateWikiCandidate(episode({ evidence: { proposed_rule: '   ' } }))).toBe(false);
    expect(shouldCreateWikiCandidate(episode({ summary: 'new policy for deploys' }))).toBe(true);
    expect(shouldCreateWikiCandidate(episode({ summary: '判断基準を揃える' }))).toBe(true);
  });

  it('auto wiki falls through to the skill decision', () => {
    // no wiki signals, but a skill candidate → wiki candidate too
    expect(shouldCreateWikiCandidate(episode({ summary: 'lint imports', evidence: { proposed_steps: STEPS } }))).toBe(true);
  });

  it('ignores blank and non-string refs', () => {
    const ep = episode({ wiki_refs: ['', '  ', 3 as unknown as string] });
    expect(shouldCreateWikiCandidate(ep)).toBe(false);
    expect(classifyWikiDocumentType(ep)).toBe('architecture');
  });
});

describe('classifyWikiDocumentType (WIKI_ROUTE_RULES)', () => {
  it.each([
    ['decisions', 'adopt ADR for storage'],
    ['decisions', '方針決定の記録'],
    ['stories', 'user story about signup'],
    ['stories', '受け入れ条件の確認'],
    ['specs', 'api contract for tasks'],
    ['specs', '仕様の差分'],
    ['spikes', 'spike on caching'],
    ['spikes', '仮説を試す'],
  ])('routes to %s for "%s"', (docType, summary) => {
    expect(classifyWikiDocumentType(episode({ summary }))).toBe(docType);
  });

  it('falls back to architecture when no keyword matches', () => {
    expect(classifyWikiDocumentType(episode({ summary: 'zzz' }))).toBe('architecture');
  });

  it('applies rules in order: decisions beats specs and spikes', () => {
    expect(classifyWikiDocumentType(episode({ summary: 'spike spec decision' }))).toBe('decisions');
    expect(classifyWikiDocumentType(episode({ summary: 'spike then schema' }))).toBe('specs');
  });

  it('matches case-insensitively and reads evidence and refs', () => {
    expect(classifyWikiDocumentType(episode({ summary: 'An ADR' }))).toBe('decisions');
    expect(classifyWikiDocumentType(episode({ evidence: { note: 'Prototype' } }))).toBe('spikes');
    expect(classifyWikiDocumentType(episode({ skill_refs: ['.claude/skills/story-x/SKILL.md'] }))).toBe('stories');
  });

  it('uses a known wiki_refs prefix over keyword rules', () => {
    expect(classifyWikiDocumentType(episode({ summary: 'decision', wiki_refs: ['spikes/a'] }))).toBe('spikes');
    expect(classifyWikiDocumentType(episode({ summary: 'zzz', wiki_refs: ['architecture/a'] }))).toBe('architecture');
  });

  it('falls back to keywords when the wiki_refs prefix is unknown', () => {
    expect(classifyWikiDocumentType(episode({ summary: 'zzz', wiki_refs: ['misc/adr-1'] }))).toBe('decisions');
  });
});

describe('evidence flattening', () => {
  const nested = {
    level1: {
      list: ['alpha', ['beta', { deep: 'gamma' }]],
      count: 7,
      flag: false,
      none: null,
      missing: undefined,
    },
    tail: 'omega',
  };

  it('flattens nested arrays and objects into the notes section', () => {
    const content = buildWikiCandidateContent(episode({ evidence: nested }), 'architecture/x', 'architecture');
    expect(content.split('\n').at(-1)).toBe('alpha beta gamma 7 false omega');
  });

  it('uses nested evidence values for keyword routing', () => {
    expect(classifyWikiDocumentType(episode({ evidence: { a: [{ b: ['experiment'] }] } }))).toBe('spikes');
    expect(shouldCreateWikiCandidate(episode({ evidence: { a: { b: ['policy'] } } }))).toBe(true);
  });

  it('writes a placeholder when evidence is missing or empty', () => {
    for (const evidence of [undefined, {}, { a: null, b: [] }]) {
      const content = buildWikiCandidateContent(episode({ evidence }), 'architecture/x', 'architecture');
      expect(content.split('\n').at(-1)).toBe('No additional notes.');
    }
  });
});

describe('skill slug length limits', () => {
  const longSummary = 'a'.repeat(30) + ' ' + 'b'.repeat(80);

  it('caps project and summary segments at 48 and the joined name at 64', () => {
    const slug = deriveSkillSlug(episode({ summary: longSummary, project_id: 'p'.repeat(100) }));
    expect(slug).not.toBeNull();
    expect(slug!.length).toBeLessThanOrEqual(64);
    expect(slug!.startsWith('p'.repeat(48) + '-')).toBe(true);
    expect(slug).toBe(`${'p'.repeat(48)}-${'a'.repeat(15)}`);
    expect(isValidSkillName(slug)).toBe(true);
  });

  it('truncates the summary segment to 48 characters without a trailing dash', () => {
    const slug = deriveSkillSlug(episode({ summary: longSummary, project_id: 'x' }));
    // summary slug = 30 a + "-" + 17 b (48 chars)
    expect(slug).toBe(`x-${'a'.repeat(30)}-${'b'.repeat(17)}`);

    const dashAtCut = deriveSkillSlug(episode({ summary: `${'c'.repeat(47)} tail`, project_id: 'x' }));
    expect(dashAtCut).toBe(`x-${'c'.repeat(47)}`);
  });

  it('defaults the project segment to brainbase', () => {
    expect(deriveSkillSlug(episode({ summary: 'Fix Import Order!' }))).toBe('brainbase-fix-import-order');
  });

  it('prefers a valid skill_refs directory, then a valid skill_name', () => {
    expect(deriveSkillSlug(episode({ skill_refs: ['.claude/skills/from-ref/SKILL.md'], skill_name: 'from-name' }))).toBe('from-ref');
    expect(deriveSkillSlug(episode({ skill_refs: ['.claude/skills/Bad_Ref/SKILL.md'], skill_name: 'from-name' }))).toBe('from-name');
    expect(deriveSkillSlug(episode({ summary: 'some summary', skill_name: 'x'.repeat(65) }))).toBe('brainbase-some-summary');
  });

  it('keeps wiki target slugs within 48 characters', () => {
    const ref = deriveCanonicalWikiTargetRef(episode({ summary: 'z'.repeat(200) }), 'specs');
    expect(ref).toBe(`specs/${'z'.repeat(48)}`);
    expect(deriveCanonicalWikiTargetRef(episode({ summary: '' }), 'specs')).toBe('specs/untitled');
    expect(deriveCanonicalWikiTargetRef(episode({ summary: 'zzz', wiki_refs: ['decisions/keep'] }))).toBe('decisions/keep');
  });

  it('keeps the skill frontmatter name within 64 characters', () => {
    const ep = episode({ summary: 'lint', evidence: { proposed_steps: STEPS } });
    const content = buildSkillCandidateContent(ep, 'specs/x', `.claude/skills/${'n'.repeat(90)}/SKILL.md`);
    expect(content).toContain(`\nname: ${'n'.repeat(64)}\n`);
  });

  it('throws when no ASCII skill name can be derived', () => {
    expect(() => deriveSkillTargetRef(episode({ summary: '日本語のみ' }))).toThrow(/Cannot derive ASCII skill name/);
  });

  it.each([
    ['abc', true],
    ['ab', false],
    ['a'.repeat(64), true],
    ['a'.repeat(65), false],
    ['Abc', false],
    ['1abc', false],
    ['abc-', false],
    ['a--b', false],
    [42, false],
  ])('isValidSkillName(%s) → %s', (name, valid) => {
    expect(isValidSkillName(name)).toBe(valid);
  });
});

describe('candidate content', () => {
  it('builds the skill markdown with quoted YAML and steps from evidence', () => {
    const ep = episode({ summary: 'fix: import order', evidence: { proposed_steps: '- run lint\n\n  fix order  ' } });
    const content = buildSkillCandidateContent(ep, 'specs/import-order', '.claude/skills/fix-import-order/SKILL.md');
    expect(content).toContain('name: fix-import-order\n');
    expect(content).toContain('description: "fix: import order"\n');
    expect(content).toContain('## Steps\n- run lint\n- fix order\n\n## Guardrails');
    expect(content).toContain('## Linked Wiki\n- specs/import-order');
    expect(content.endsWith('- Promoted from review / accepted')).toBe(true);
  });

  it('falls back to default steps and the derived target ref', () => {
    const content = buildSkillCandidateContent(episode({ summary: 'lint imports' }), 'specs/x');
    expect(content).toContain('name: brainbase-lint-imports\n');
    expect(content).toContain('- Confirm the linked wiki guidance first.');
  });

  it('builds the wiki markdown with rule, type and evidence lines', () => {
    const content = buildWikiCandidateContent(
      episode({ summary: 'pin versions', evidence: { proposed_rule: 'Always pin.' } }),
      'decisions/pin-versions',
      'decisions',
    );
    expect(content).toContain('## Type\n- decisions');
    expect(content).toContain('## Rule\nAlways pin.');
    expect(content).toContain('- target_path: decisions/pin-versions');
  });
});
