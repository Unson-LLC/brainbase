import { describe, expect, it } from 'vitest';
import {
  buildSkillCandidateContent,
  buildWikiCandidateContent,
  classifyWikiDocumentType,
  deriveCanonicalWikiTargetRef,
  deriveSkillTargetRef,
  shouldCreateSkillCandidate,
  shouldCreateWikiCandidate,
} from '../src/learning-promotion-service.js';

const episode = { summary: 'Cache Refresh', source_type: 'review', outcome: 'partial' };
const skillRef = '.claude/skills/reset-cache/SKILL.md';
const wikiRef = 'specs/cache';
const steps = 'x'.repeat(20);

describe('Wiki routing', () => {
  it.each(['architecture', 'specs', 'stories', 'decisions', 'spikes'])(
    'prefers the first %s ref over conflicting text and later refs',
    (type) => {
      expect(classifyWikiDocumentType({
        ...episode,
        summary: type === 'decisions' ? 'experiment' : 'decision',
        wiki_refs: [type + '/cache', 'stories/other'],
      })).toBe(type);
    },
  );

  it.each([
    ['ADR and acceptance', 'decisions'],
    ['受け入れ', 'stories'],
    ['SCHEMA', 'specs'],
    ['仮説', 'spikes'],
    ['cache', 'architecture'],
  ])('routes an unknown prefix using nested evidence "%s"', (note, expected) => {
    expect(classifyWikiDocumentType({
      ...episode, wiki_refs: ['other/cache'], evidence: { notes: [{ note }] },
    })).toBe(expected);
  });
});

describe('promotion gates', () => {
  it.each([
    ['auto', false, false],
    ['wiki', false, true],
    ['skill', false, false],
    ['both', false, true],
  ])('applies the %s hint with only 19 trimmed characters', (promotion_hint, skill, wiki) => {
    const input = { ...episode, promotion_hint, evidence: { proposed_steps: '  ' + 'x'.repeat(19) + '\n' } };
    expect(shouldCreateSkillCandidate(input)).toBe(skill);
    expect(shouldCreateWikiCandidate(input)).toBe(wiki);
  });

  it.each(['auto', 'wiki', 'skill', 'both'])('accepts 20 characters with hint %s', (promotion_hint) => {
    const input = { ...episode, promotion_hint, evidence: { proposed_steps: steps } };
    expect(shouldCreateSkillCandidate(input)).toBe(true);
    expect(shouldCreateWikiCandidate(input)).toBe(true);
  });

  it('requires an ASCII slug even with enough steps or an explicit ref', () => {
    const input = { ...episode, summary: '更新', promotion_hint: 'skill', evidence: { proposed_steps: steps } };
    expect(shouldCreateSkillCandidate(input)).toBe(false);
    expect(shouldCreateSkillCandidate({ ...input, skill_refs: ['skills/更新/SKILL.md'] })).toBe(false);
  });

  it('uses a valid explicit skill ref to supply the name and waive the steps minimum', () => {
    const input = { ...episode, summary: '更新', skill_refs: [skillRef] };
    expect(shouldCreateSkillCandidate(input)).toBe(true);
    expect(shouldCreateWikiCandidate(input)).toBe(true);
  });

  it('waives short steps only for a nonblank ref, even with a skill keyword', () => {
    const input = { ...episode, summary: 'Fix cache', evidence: { proposed_steps: 'Clear' } };
    expect(shouldCreateSkillCandidate({ ...input, skill_refs: [' '] })).toBe(false);
    expect(shouldCreateSkillCandidate({ ...input, skill_refs: [skillRef] })).toBe(true);
  });

  it('accepts independent Wiki signals without actionable steps', () => {
    expect(shouldCreateWikiCandidate({ ...episode, wiki_refs: ['other/cache'] })).toBe(true);
    expect(shouldCreateWikiCandidate({ ...episode, evidence: { proposed_rule: 'Keep cache warm' } })).toBe(true);
    expect(shouldCreateWikiCandidate({ ...episode, evidence: { proposed_rule: '  ' } })).toBe(false);
    expect(shouldCreateWikiCandidate({ ...episode, evidence: { note: 'POLICY' } })).toBe(true);
  });
});

describe('target references', () => {
  it('keeps the first explicit references even when defaults differ', () => {
    const input = { ...episode, wiki_refs: [wikiRef, 'stories/next'], skill_refs: [skillRef, 'other'] };
    expect(deriveCanonicalWikiTargetRef(input, 'spikes')).toBe(wikiRef);
    expect(deriveSkillTargetRef(input)).toBe(skillRef);
  });

  it('retains Japanese in Wiki slugs and uses ASCII project and summary segments for skills', () => {
    const input = { ...episode, project_id: 'Demo App', summary: 'API 更新 / Cache!' };
    expect(deriveCanonicalWikiTargetRef(input)).toBe('specs/api-更新-cache');
    expect(deriveSkillTargetRef(input)).toBe('.claude/skills/demo-app-api-cache/SKILL.md');
  });

  it('throws when no ASCII skill name can be derived', () => {
    expect(() => deriveSkillTargetRef({ ...episode, summary: '更新' }))
      .toThrow('Cannot derive ASCII skill name for episode: 更新');
  });
});

describe('candidate Markdown', () => {
  it('renders the Wiki rule, evidence and flattened notes', () => {
    const input = {
      ...episode, wiki_refs: [wikiRef],
      evidence: { proposed_rule: 'Keep cache warm', notes: ['run', { count: 2 }] },
    };
    const body = buildWikiCandidateContent(input, wikiRef);
    expect(body).toContain('## Type\n- specs\n\n## Rule\nKeep cache warm');
    expect(body).toContain('## Evidence\n- source_type: review\n- outcome: partial\n- target_path: specs/cache');
    expect(body).toContain('## Notes\nKeep cache warm run 2');
  });

  it('supplies Wiki defaults when evidence is absent', () => {
    const body = buildWikiCandidateContent(episode, 'architecture/cache');
    expect(body).toContain('## Rule\nReusable learning promoted from review evidence.');
    expect(body).toContain('## Notes\nNo additional notes.');
  });

  it('quotes special YAML values and truncates the directory name at 64 characters', () => {
    const name = 'a'.repeat(63) + '#';
    const input = { ...episode, summary: 'Cache: "hot"\n#1' };
    const body = buildSkillCandidateContent(input, wikiRef, 'skills/' + name + 'z/SKILL.md');
    expect(body.split('\n').slice(0, 6)).toEqual([
      '---', 'name: "' + name + '"', 'description: "Cache: \\"hot\\"\\n#1"', '---', '', '# ' + name,
    ]);
  });

  it('normalizes multiline steps and links the Wiki and source', () => {
    const body = buildSkillCandidateContent({
      ...episode, skill_refs: [skillRef], evidence: { proposed_steps: '  - Read  \n \n -- Clear\n  Verify  ' },
    }, wikiRef);
    expect(body).toMatch(/^---\nname: reset-cache\ndescription: Cache Refresh\n---\n/);
    expect(body).toContain('## Steps\n- Read\n- Clear\n- Verify\n\n## Guardrails');
    expect(body).toContain('## Linked Wiki\n- specs/cache\n\n## Source\n- Promoted from review / partial');
  });

  it.each([undefined, '  \n '])('renders three default steps for %j', (proposed_steps) => {
    const body = buildSkillCandidateContent({ ...episode, evidence: { proposed_steps } }, wikiRef);
    expect(body).toContain([
      '## Steps',
      '- Confirm the linked wiki guidance first.',
      '- Execute the corrective workflow consistently.',
      '- Record any new deviations as fresh learning episodes.',
      '',
      '## Guardrails',
    ].join('\n'));
  });
});
