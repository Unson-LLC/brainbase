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

// Synthetic episode: its text carries no Wiki/Skill/route keywords, and its
// summary yields the ASCII skill slug "brainbase-cache-refresh".
const base = { summary: 'Cache Refresh', source_type: 'review', outcome: 'partial' };
const skillRef = '.claude/skills/reset-cache/SKILL.md';
const wikiRef = 'specs/cache';
const steps20 = 'x'.repeat(20);
const steps19 = 'x'.repeat(19);

describe('classifyWikiDocumentType', () => {
  it.each(['architecture', 'specs', 'stories', 'decisions', 'spikes'])(
    'uses the first wiki_refs segment "%s" over conflicting text and later refs',
    (prefix) => {
      const summary = prefix === 'decisions' ? 'experiment spike' : 'ADR decision';
      expect(classifyWikiDocumentType({
        ...base,
        summary,
        wiki_refs: [`${prefix}/cache/page`, 'stories/other'],
      })).toBe(prefix);
    },
  );

  it('skips blank refs and only inspects the first remaining ref', () => {
    expect(classifyWikiDocumentType({ ...base, wiki_refs: ['  ', 'spikes/cache'] })).toBe('spikes');
    expect(classifyWikiDocumentType({ ...base, wiki_refs: ['notes/cache', 'spikes/cache'] }))
      .toBe('spikes'); // later ref text still feeds the keyword scan ("spike")
    expect(classifyWikiDocumentType({ ...base, wiki_refs: ['notes/cache', 'misc/cache'] }))
      .toBe('architecture');
  });

  it('matches the prefix case-sensitively and exactly, otherwise routing by keywords', () => {
    // "Architecture" / "architecturex" are not prefixes, so the "spike" keyword wins.
    expect(classifyWikiDocumentType({ ...base, summary: 'spike', wiki_refs: ['Architecture/cache'] })).toBe('spikes');
    expect(classifyWikiDocumentType({ ...base, summary: 'spike', wiki_refs: ['architecturex/cache'] })).toBe('spikes');
    // The ref text itself is scanned: "Specs" lowercases to a "spec" hit.
    expect(classifyWikiDocumentType({ ...base, wiki_refs: ['Specs/cache'] })).toBe('specs');
  });

  it.each([
    ['ADR', 'decisions'],
    ['採用', 'decisions'],
    ['Acceptance', 'stories'],
    ['ユーザー', 'stories'],
    ['SCHEMA', 'specs'],
    ['仕様', 'specs'],
    ['Prototype', 'spikes'],
    ['仮説', 'spikes'],
  ])('falls back to keyword "%s" in nested evidence for an unknown prefix → %s', (note, expected) => {
    expect(classifyWikiDocumentType({
      ...base, wiki_refs: ['other/cache'], evidence: { notes: [{ note }] },
    })).toBe(expected);
  });

  it('resolves multiple keyword hits in rule order (decisions > stories > specs > spikes)', () => {
    expect(classifyWikiDocumentType({ ...base, summary: 'spike for spec story decision' })).toBe('decisions');
    expect(classifyWikiDocumentType({ ...base, summary: 'spike for spec story' })).toBe('stories');
    expect(classifyWikiDocumentType({ ...base, summary: 'spike for spec' })).toBe('specs');
  });

  it('defaults to architecture without refs or keywords', () => {
    expect(classifyWikiDocumentType(base)).toBe('architecture');
    expect(classifyWikiDocumentType({ ...base, wiki_refs: 'specs/cache' })).toBe('architecture');
  });
});

describe('shouldCreateSkillCandidate', () => {
  it.each(['auto', 'wiki', 'skill', 'both'])(
    'rejects 19 trimmed step characters without skill_refs (hint %s)',
    (promotion_hint) => {
      expect(shouldCreateSkillCandidate({
        ...base, promotion_hint, evidence: { proposed_steps: `  ${steps19}\n` },
      })).toBe(false);
    },
  );

  it.each(['auto', 'wiki', 'skill', 'both'])('accepts exactly 20 step characters (hint %s)', (promotion_hint) => {
    expect(shouldCreateSkillCandidate({ ...base, promotion_hint, evidence: { proposed_steps: steps20 } })).toBe(true);
  });

  it('does not let skill keywords bypass the steps minimum', () => {
    expect(shouldCreateSkillCandidate({
      ...base, summary: 'Fix procedure steps', evidence: { proposed_steps: 'how' },
    })).toBe(false);
  });

  it('ignores non-string proposed_steps for the minimum', () => {
    expect(shouldCreateSkillCandidate({
      ...base, promotion_hint: 'skill', evidence: { proposed_steps: ['a'.repeat(30)] },
    })).toBe(false);
  });

  it('waives the steps minimum for a nonblank explicit skill_ref only', () => {
    expect(shouldCreateSkillCandidate({ ...base, skill_refs: [skillRef] })).toBe(true);
    expect(shouldCreateSkillCandidate({ ...base, skill_refs: ['   '] })).toBe(false);
    expect(shouldCreateSkillCandidate({ ...base, skill_refs: skillRef })).toBe(false);
  });

  it('requires an ASCII slug even with enough steps', () => {
    expect(shouldCreateSkillCandidate({
      ...base, summary: 'キャッシュ更新', promotion_hint: 'skill', evidence: { proposed_steps: steps20 },
    })).toBe(false);
    expect(shouldCreateSkillCandidate({
      ...base, summary: 'キャッシュ更新', skill_refs: ['.claude/skills/更新/SKILL.md'],
    })).toBe(false);
  });

  it('accepts a non-ASCII summary when a valid skill_ref or skill_name supplies the slug', () => {
    expect(shouldCreateSkillCandidate({ ...base, summary: 'キャッシュ更新', skill_refs: [skillRef] })).toBe(true);
    expect(shouldCreateSkillCandidate({
      ...base, summary: 'キャッシュ更新', skill_name: 'reset-cache', evidence: { proposed_steps: steps20 },
    })).toBe(true);
    expect(shouldCreateSkillCandidate({
      ...base, summary: 'キャッシュ更新', skill_name: 'Reset Cache', evidence: { proposed_steps: steps20 },
    })).toBe(false);
  });
});

describe('shouldCreateWikiCandidate', () => {
  it.each([
    ['wiki', true],
    ['both', true],
    ['skill', false],
    ['auto', false],
  ])('hint %s without other signals → %s', (promotion_hint, expected) => {
    expect(shouldCreateWikiCandidate({ ...base, promotion_hint })).toBe(expected);
  });

  it('defaults a missing hint to auto', () => {
    expect(shouldCreateWikiCandidate(base)).toBe(false);
  });

  it('accepts a nonblank wiki_ref regardless of prefix', () => {
    expect(shouldCreateWikiCandidate({ ...base, wiki_refs: ['other/cache'] })).toBe(true);
    expect(shouldCreateWikiCandidate({ ...base, wiki_refs: ['  '] })).toBe(false);
  });

  it('accepts a nonblank proposed_rule only', () => {
    expect(shouldCreateWikiCandidate({ ...base, evidence: { proposed_rule: 'Keep cache warm' } })).toBe(true);
    expect(shouldCreateWikiCandidate({ ...base, evidence: { proposed_rule: ' \n ' } })).toBe(false);
  });

  it.each(['POLICY', '判断基準', 'adr', 'why'])('accepts the Wiki keyword "%s" in evidence', (note) => {
    expect(shouldCreateWikiCandidate({ ...base, evidence: { note } })).toBe(true);
  });

  it('falls back to the Skill decision when no Wiki signal exists', () => {
    expect(shouldCreateWikiCandidate({ ...base, evidence: { proposed_steps: steps20 } })).toBe(true);
    expect(shouldCreateWikiCandidate({ ...base, skill_refs: [skillRef] })).toBe(true);
    expect(shouldCreateWikiCandidate({ ...base, promotion_hint: 'skill', evidence: { proposed_steps: steps19 } }))
      .toBe(false);
    expect(shouldCreateWikiCandidate({
      ...base, summary: 'キャッシュ更新', evidence: { proposed_steps: steps20 },
    })).toBe(false);
  });
});

describe('deriveCanonicalWikiTargetRef', () => {
  it('returns the first nonblank wiki_ref verbatim, ignoring docType', () => {
    expect(deriveCanonicalWikiTargetRef({ ...base, wiki_refs: [' ', 'Other/Path', wikiRef] }, 'spikes'))
      .toBe('Other/Path');
  });

  it('builds <docType>/<slug> keeping Japanese and collapsing symbols', () => {
    const episode = { ...base, summary: 'API 更新 / Cache!' };
    expect(deriveCanonicalWikiTargetRef(episode)).toBe('specs/api-更新-cache');
    expect(deriveCanonicalWikiTargetRef(episode, 'decisions')).toBe('decisions/api-更新-cache');
  });

  it('caps the slug at 48 characters and uses "untitled" for empty slugs', () => {
    expect(deriveCanonicalWikiTargetRef({ ...base, summary: 'a'.repeat(60) })).toBe(`architecture/${'a'.repeat(48)}`);
    expect(deriveCanonicalWikiTargetRef({ ...base, summary: '!!!' })).toBe('architecture/untitled');
    expect(deriveCanonicalWikiTargetRef({ ...base, summary: '' })).toBe('architecture/untitled');
  });
});

describe('deriveSkillTargetRef', () => {
  it('returns the first nonblank skill_ref verbatim, even when it is not a valid name', () => {
    expect(deriveSkillTargetRef({ ...base, skill_refs: ['', skillRef, 'other'] })).toBe(skillRef);
    expect(deriveSkillTargetRef({ ...base, summary: '更新', skill_refs: ['skills/更新/SKILL.md'] }))
      .toBe('skills/更新/SKILL.md');
  });

  it('generates .claude/skills/<project>-<summary>/SKILL.md from ASCII parts', () => {
    expect(deriveSkillTargetRef(base)).toBe('.claude/skills/brainbase-cache-refresh/SKILL.md');
    expect(deriveSkillTargetRef({ ...base, project_id: 'Demo App', summary: 'API 更新 / Cache!' }))
      .toBe('.claude/skills/demo-app-api-cache/SKILL.md');
  });

  it('prefers a valid skill_name over the summary', () => {
    expect(deriveSkillTargetRef({ ...base, summary: '更新', skill_name: 'warm-cache' }))
      .toBe('.claude/skills/warm-cache/SKILL.md');
  });

  it('throws for a non-ASCII summary without skill_refs, truncating the summary to 60', () => {
    expect(() => deriveSkillTargetRef({ ...base, summary: 'キャッシュ更新' }))
      .toThrow('Cannot derive ASCII skill name for episode: キャッシュ更新');
    const long = 'あ'.repeat(70);
    expect(() => deriveSkillTargetRef({ ...base, summary: long }))
      .toThrow(`Cannot derive ASCII skill name for episode: ${'あ'.repeat(59)}…`);
  });
});

describe('buildWikiCandidateContent', () => {
  it('renders title, type, rule, evidence and flattened notes', () => {
    const episode = {
      ...base, wiki_refs: [wikiRef],
      evidence: { proposed_rule: 'Keep cache warm', notes: ['run', { count: 2, ok: true }] },
    };
    expect(buildWikiCandidateContent(episode, wikiRef)).toBe([
      '# Cache Refresh',
      '',
      '## Summary',
      'Cache Refresh',
      '',
      '## Type',
      '- specs',
      '',
      '## Rule',
      'Keep cache warm',
      '',
      '## Evidence',
      '- source_type: review',
      '- outcome: partial',
      '- target_path: specs/cache',
      '',
      '## Notes',
      'Keep cache warm run 2 true',
    ].join('\n'));
  });

  it('uses defaults without evidence and honours an explicit docType', () => {
    const body = buildWikiCandidateContent(base, 'decisions/x', 'decisions');
    expect(body).toContain('## Type\n- decisions\n');
    expect(body).toContain('## Rule\nReusable learning promoted from review evidence.\n');
    expect(body.endsWith('## Notes\nNo additional notes.')).toBe(true);
  });

  it('truncates the heading to 60 characters but keeps the full summary', () => {
    const summary = 'S'.repeat(61);
    const body = buildWikiCandidateContent({ ...base, summary }, 'architecture/s');
    expect(body.split('\n')[0]).toBe(`# ${'S'.repeat(59)}…`);
    expect(body).toContain(`## Summary\n${summary}\n`);
  });
});

describe('buildSkillCandidateContent', () => {
  it('renders the full candidate with plain YAML for simple values', () => {
    expect(buildSkillCandidateContent(
      { ...base, skill_refs: [skillRef], evidence: { proposed_steps: '  - Read  \n \n -- Clear\n  Verify  ' } },
      wikiRef,
    )).toBe([
      '---',
      'name: reset-cache',
      'description: Cache Refresh',
      '---',
      '',
      '# reset-cache',
      '',
      '## Trigger',
      '- Use when this pattern appears: Cache Refresh',
      '',
      '## Steps',
      '- Read',
      '- Clear',
      '- Verify',
      '',
      '## Guardrails',
      '- Do not override the linked wiki rule.',
      '- Escalate if the current case contradicts the wiki guidance.',
      '',
      '## Linked Wiki',
      '- specs/cache',
      '',
      '## Source',
      '- Promoted from review / partial',
    ].join('\n'));
  });

  it('derives the target ref when omitted', () => {
    expect(buildSkillCandidateContent(base, wikiRef).split('\n')[1]).toBe('name: brainbase-cache-refresh');
  });

  it('quotes special YAML values and escapes quotes, backslashes and newlines', () => {
    const body = buildSkillCandidateContent(
      { ...base, summary: 'Cache: "hot"\\path\n#1' },
      wikiRef,
      'skills/-leading/SKILL.md',
    );
    expect(body.split('\n').slice(0, 4)).toEqual([
      '---',
      'name: "-leading"',
      'description: "Cache: \\"hot\\"\\\\path\\n#1"',
      '---',
    ]);
  });

  it('cuts the skill name to 64 characters and the description to 100', () => {
    const dir = 'a'.repeat(70);
    const summary = 'd'.repeat(101);
    const lines = buildSkillCandidateContent({ ...base, summary }, wikiRef, `skills/${dir}/SKILL.md`).split('\n');
    expect(lines[1]).toBe(`name: ${'a'.repeat(64)}`);
    expect(lines[2]).toBe(`description: ${'d'.repeat(99)}…`);
    expect(lines[5]).toBe(`# ${'a'.repeat(64)}`);
  });

  it('falls back to the summary slug when the target ref has no directory segment', () => {
    const lines = buildSkillCandidateContent({ ...base, summary: 'Warm 更新' }, wikiRef, 'SKILL.md').split('\n');
    expect(lines[1]).toBe('name: warm-更新');
  });

  it.each([undefined, '', '  \n ', 42])('renders the three default steps for proposed_steps=%j', (proposed_steps) => {
    const body = buildSkillCandidateContent({ ...base, evidence: { proposed_steps } }, wikiRef, skillRef);
    expect(body).toContain([
      '## Steps',
      '- Confirm the linked wiki guidance first.',
      '- Execute the corrective workflow consistently.',
      '- Record any new deviations as fresh learning episodes.',
      '',
      '## Guardrails',
    ].join('\n'));
  });

  it('renders a single-line proposed_steps as one bullet without the default steps', () => {
    const body = buildSkillCandidateContent({ ...base, evidence: { proposed_steps: 'Run the warmup job' } }, wikiRef, skillRef);
    expect(body).toContain('## Steps\n- Run the warmup job\n\n## Guardrails');
    expect(body).not.toContain('Confirm the linked wiki guidance first.');
  });
});
