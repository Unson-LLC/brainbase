import { describe, expect, it } from 'vitest';
import { deriveSkillSlug, isValidSkillName, type LearningEpisode } from '../src/learning-candidate.js';

describe('isValidSkillName', () => {
  it.each([
    [null, false],
    ['', false],
    ['   ', false],
    [' ab ', false],
    ['a-1', true],
    [` ${'a'.repeat(64)} `, true],
    ['a'.repeat(65), false],
    ['run_check', false],
    ['run.check', false],
    ['run--check', false],
    ['Run-check', false],
    ['1-run', false],
    ['run-確認', false],
  ] as const)('validates %j after trimming', (name, expected) => {
    expect(isValidSkillName(name)).toBe(expected);
  });
});

describe('deriveSkillSlug', () => {
  const episode: LearningEpisode = { source_type: 'review', outcome: 'success', summary: 'Check API' };

  it('prefers the skill directory over an explicit name', () => {
    expect(deriveSkillSlug({
      ...episode,
      skill_refs: ['skills/check-release/SKILL.md'],
      skill_name: 'check-build',
    })).toBe('check-release');
  });

  it('uses the trimmed explicit name when the directory is invalid', () => {
    expect(deriveSkillSlug({
      ...episode,
      skill_refs: ['skills/確認/SKILL.md'],
      skill_name: ' check-build ',
    })).toBe('check-build');
  });

  it('normalizes mixed text when the explicit name is invalid', () => {
    expect(deriveSkillSlug({
      ...episode,
      skill_name: 'bad_name',
      project_id: '開発 Ops／Team!',
      summary: '【確認】API更新🚀 / V2!!',
    })).toBe('ops-team-api-v2');
  });

  it.each([
    [null, 'Check API', 'brainbase-check-api'],
    ['開発', 'Check API', 'check-api'],
    ['ops', '', null],
    ['ops', '日本語のみ！', null],
    ['ops', '🚀 / ---', null],
    ['開発', '123 確認', null],
  ] as const)('derives a slug for project %j and summary %j', (project_id, summary, expected) => {
    expect(deriveSkillSlug({ ...episode, project_id, summary })).toBe(expected);
  });

  it('removes a separator cut at the 48-character summary limit', () => {
    const prefix = 'a'.repeat(47);
    expect(deriveSkillSlug({ ...episode, summary: `${prefix} 確認 API` })).toBe(`brainbase-${prefix}`);
  });

  it('caps the project at 48 characters and the combined slug at 64', () => {
    expect(deriveSkillSlug({
      ...episode,
      project_id: 'p'.repeat(49),
      summary: 's'.repeat(16),
    })).toBe(`${'p'.repeat(48)}-${'s'.repeat(15)}`);
  });

  it('removes a separator cut at the combined limit', () => {
    const project_id = 'p'.repeat(48);
    const prefix = 's'.repeat(14);
    expect(deriveSkillSlug({ ...episode, project_id, summary: `${prefix} API` })).toBe(`${project_id}-${prefix}`);
  });
});
