import { describe, expect, it } from 'vitest';

import { selectJudgmentProjectBinding } from '../src/judgment-project-binding.js';

// Boundary cases for the order in src/judgment-project-binding.ts that the
// existing tests do not reach: no usable candidate at all, a single candidate
// at each position, and several candidates where only some are usable.

describe('selectJudgmentProjectBinding boundary: no usable candidate', () => {
  it.each(['codex', 'claude-code', 'antigravity', 'unknown-host', ''])(
    'returns null for %j when every candidate is null, empty, or whitespace',
    (hostRuntime) => {
      expect(selectJudgmentProjectBinding({
        hostRuntime,
        configuredProjectCode: null,
        relayProjectCode: '',
        ownerRepositoryProjectCode: '   ',
        sourceRepository: '\t\n'
      })).toBeNull();
    }
  );

  it('returns null when every candidate is explicitly undefined', () => {
    expect(selectJudgmentProjectBinding({
      hostRuntime: 'codex',
      configuredProjectCode: undefined,
      relayProjectCode: undefined,
      ownerRepositoryProjectCode: undefined,
      sourceRepository: undefined
    })).toBeNull();
  });
});

describe('selectJudgmentProjectBinding boundary: exactly one usable candidate', () => {
  const hosts = ['codex', 'claude-code', 'antigravity'];
  const single = [
    ['configuredProjectCode', 'configured-only'],
    ['relayProjectCode', 'relay-only'],
    ['ownerRepositoryProjectCode', 'owner-only'],
    ['sourceRepository', 'repo-only']
  ] as const;

  for (const hostRuntime of hosts) {
    for (const [field, value] of single) {
      it(`${hostRuntime}: picks the only ${field} even when the others are blank`, () => {
        expect(selectJudgmentProjectBinding({
          hostRuntime,
          configuredProjectCode: ' ',
          relayProjectCode: '',
          ownerRepositoryProjectCode: null,
          sourceRepository: undefined,
          [field]: value
        })).toBe(value);
      });
    }
  }

  it('returns the trimmed value of the single candidate', () => {
    expect(selectJudgmentProjectBinding({ hostRuntime: 'codex', ownerRepositoryProjectCode: '  owner-only  ' }))
      .toBe('owner-only');
    expect(selectJudgmentProjectBinding({ hostRuntime: 'claude-code', configuredProjectCode: '\tnamed\n' }))
      .toBe('named');
  });
});

describe('selectJudgmentProjectBinding boundary: several candidates', () => {
  it('a Claude Code turn with a blank configured project falls to the relay mapping', () => {
    expect(selectJudgmentProjectBinding({
      hostRuntime: 'claude-code',
      configuredProjectCode: '   ',
      relayProjectCode: 'relay',
      ownerRepositoryProjectCode: 'owner',
      sourceRepository: 'repo'
    })).toBe('relay');
  });

  it('an Antigravity turn without a configured project uses the relay, then the owner mapping, then the repository', () => {
    const base = { hostRuntime: 'antigravity', configuredProjectCode: null };
    expect(selectJudgmentProjectBinding({ ...base, relayProjectCode: 'relay', ownerRepositoryProjectCode: 'owner', sourceRepository: 'repo' }))
      .toBe('relay');
    expect(selectJudgmentProjectBinding({ ...base, relayProjectCode: ' ', ownerRepositoryProjectCode: 'owner', sourceRepository: 'repo' }))
      .toBe('owner');
    expect(selectJudgmentProjectBinding({ ...base, ownerRepositoryProjectCode: '', sourceRepository: 'repo' }))
      .toBe('repo');
  });

  it('a Codex turn with a blank relay mapping uses the configured project over the owner mapping and repository', () => {
    expect(selectJudgmentProjectBinding({
      hostRuntime: 'codex',
      configuredProjectCode: 'configured',
      relayProjectCode: '  ',
      ownerRepositoryProjectCode: 'owner',
      sourceRepository: 'repo'
    })).toBe('configured');
  });

  it('the owner mapping wins over the repository name when both are present and earlier ones are blank', () => {
    expect(selectJudgmentProjectBinding({
      hostRuntime: 'codex',
      configuredProjectCode: '',
      relayProjectCode: null,
      ownerRepositoryProjectCode: 'owner',
      sourceRepository: 'repo'
    })).toBe('owner');
  });

  it('returns the trimmed winner, not the raw value, when several candidates are present', () => {
    expect(selectJudgmentProjectBinding({
      hostRuntime: 'codex',
      configuredProjectCode: 'configured',
      relayProjectCode: '  relay  ',
      sourceRepository: 'repo'
    })).toBe('relay');
    expect(selectJudgmentProjectBinding({
      hostRuntime: 'claude-code',
      configuredProjectCode: '  named  ',
      relayProjectCode: 'relay'
    })).toBe('named');
  });

  it.each(['unknown-host', '', 'Claude-Code', ' claude-code ', 'CODEX'])(
    'a host runtime %j that is not exactly claude-code or antigravity follows the Codex order',
    (hostRuntime) => {
      expect(selectJudgmentProjectBinding({
        hostRuntime,
        configuredProjectCode: 'configured',
        relayProjectCode: 'relay',
        ownerRepositoryProjectCode: 'owner',
        sourceRepository: 'repo'
      })).toBe('relay');
    }
  );
});
