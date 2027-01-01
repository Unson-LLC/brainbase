import { describe, expect, it } from 'vitest';
import { worldProjectFilterReason } from '../src/world-extension.js';

// Synthetic entities only: the world view's display filter is checked as a pure function.
type Entity = Parameters<typeof worldProjectFilterReason>[0];

function entity(name: string, metadata: Record<string, unknown> = {}): Entity {
  return { name, metadata } as Entity;
}

describe('worldProjectFilterReason: priority when several conditions overlap', () => {
  const everything = {
    lifecycle_status: 'retired',
    is_test: true,
    world_visibility: 'hidden',
    status: 'archived',
    code: 'zz-probe-1',
  };

  it('returns lifecycle first when every condition matches', () => {
    expect(worldProjectFilterReason(entity('e2e-leftover', everything))).toBe('lifecycle');
  });

  it('returns test_flag before hidden, archived and test_name', () => {
    expect(worldProjectFilterReason(entity('e2e-leftover', { ...everything, lifecycle_status: 'active' }))).toBe('test_flag');
  });

  it('returns hidden before archived and test_name', () => {
    expect(worldProjectFilterReason(entity('e2e-leftover', { world_visibility: 'hidden', status: 'archived', code: 'zz-probe' }))).toBe('hidden');
  });

  it('returns archived before test_name', () => {
    expect(worldProjectFilterReason(entity('e2e-leftover', { record_status: 'closed', code: 'zz-probe' }))).toBe('archived');
  });

  it('returns test_name when only the name matches', () => {
    expect(worldProjectFilterReason(entity('e2e-leftover', { lifecycle_status: 'active', status: 'active' }))).toBe('test_name');
  });

  it('returns null when nothing matches', () => {
    expect(worldProjectFilterReason(entity('Acme Consulting', { lifecycle_status: 'active', status: 'active', world_visibility: 'visible' }))).toBeNull();
  });

  it('falls through to test_name when top is false and only an archived status would otherwise win', () => {
    expect(worldProjectFilterReason(entity('e2e-leftover', { status: 'archived' }), { top: false })).toBe('test_name');
  });
});

describe('worldProjectFilterReason: lifecycle', () => {
  it.each(['retired', 'merged', 'inactive', 'superseded', 'RETIRED', '  Merged  '])('keeps off lifecycle_status %j', (value) => {
    expect(worldProjectFilterReason(entity('Acme', { lifecycle_status: value }))).toBe('lifecycle');
    expect(worldProjectFilterReason(entity('Acme', { lifecycle_status: value }), { top: false })).toBe('lifecycle');
  });

  it.each(['active', 'maintenance', 'finished', 'concept', '', 42, null])('draws lifecycle_status %j', (value) => {
    expect(worldProjectFilterReason(entity('Acme', { lifecycle_status: value }))).toBeNull();
  });
});

describe('worldProjectFilterReason: test flag and hidden', () => {
  it('only treats is_test === true as the test flag', () => {
    expect(worldProjectFilterReason(entity('Acme', { is_test: true }))).toBe('test_flag');
    expect(worldProjectFilterReason(entity('Acme', { is_test: true }), { top: false })).toBe('test_flag');
    for (const value of ['true', 1, false, null]) {
      expect(worldProjectFilterReason(entity('Acme', { is_test: value }))).toBeNull();
    }
  });

  it('treats world_visibility hidden case-insensitively and applies it below the top too', () => {
    for (const value of ['hidden', 'HIDDEN', ' Hidden ']) {
      expect(worldProjectFilterReason(entity('Acme', { world_visibility: value }))).toBe('hidden');
      expect(worldProjectFilterReason(entity('Acme', { world_visibility: value }), { top: false })).toBe('hidden');
    }
    expect(worldProjectFilterReason(entity('Acme', { world_visibility: 'visible' }))).toBeNull();
  });
});

describe('worldProjectFilterReason: archived only for a top business', () => {
  const fields = ['status', 'operational_status', 'record_status'] as const;
  const archivedWords = ['archived', 'completed', 'closed', 'ARCHIVED', ' Completed '];

  for (const field of fields) {
    it.each(archivedWords)(`keeps off a top business whose ${field} is %j`, (value) => {
      expect(worldProjectFilterReason(entity('Acme', { [field]: value }))).toBe('archived');
      expect(worldProjectFilterReason(entity('Acme', { [field]: value }), { top: true })).toBe('archived');
    });

    it.each(archivedWords)(`draws a non-top engagement whose ${field} is %j`, (value) => {
      expect(worldProjectFilterReason(entity('Acme', { [field]: value }), { top: false })).toBeNull();
    });
  }

  it('is archived when any one of the three fields matches', () => {
    expect(worldProjectFilterReason(entity('Acme', { status: 'active', operational_status: 'running', record_status: 'closed' }))).toBe('archived');
  });

  it('does not treat other status words as archived', () => {
    expect(worldProjectFilterReason(entity('Acme', { status: 'finished', operational_status: 'paused', record_status: 'active' }))).toBeNull();
  });
});

describe('worldProjectFilterReason: test-like names in metadata.code and entity.name', () => {
  it.each([
    'zz-probe',
    'ZZ probe 2',
    'zz_probe',
    'zzprobe',
    'agent-live-acceptance-20261201',
    'Agent-Live-Acceptance-x',
    'codex-crud-1',
    'CODEX-lock-probe',
    'e2e-run',
    'demo_smoke_1',
    'my-test-project',
    'TEST_alpha',
    'x-E2E-y',
  ])('keeps off entity.name %j', (name) => {
    expect(worldProjectFilterReason(entity(name))).toBe('test_name');
    expect(worldProjectFilterReason(entity(name), { top: false })).toBe('test_name');
  });

  it('matches metadata.code even when the display name is ordinary', () => {
    expect(worldProjectFilterReason(entity('Acme Consulting', { code: 'smoke-acme' }))).toBe('test_name');
    expect(worldProjectFilterReason(entity('Acme Consulting', { code: '  Codex-Crud  ' }))).toBe('test_name');
  });

  it('matches entity.name even when metadata.code is ordinary', () => {
    expect(worldProjectFilterReason(entity('zz probe', { code: 'acme' }))).toBe('test_name');
  });

  it.each([
    'Acme',
    'testing',
    'contest-entry',
    'latest',
    'e2e',
    'my-test',
    'test',
    'a-zz-probe',
    'agent-live-acceptance',
    'codex-other',
    'test project',
  ])('draws entity.name %j', (name) => {
    expect(worldProjectFilterReason(entity(name))).toBeNull();
  });

  it('ignores a non-string or blank metadata.code', () => {
    expect(worldProjectFilterReason(entity('Acme', { code: 123 }))).toBeNull();
    expect(worldProjectFilterReason(entity('Acme', { code: '   ' }))).toBeNull();
  });
});

describe('worldProjectFilterReason: missing metadata', () => {
  it('draws an entity without metadata and defaults top to true', () => {
    expect(worldProjectFilterReason({ name: 'Acme' } as Entity)).toBeNull();
    expect(worldProjectFilterReason({ name: 'e2e-x' } as Entity)).toBe('test_name');
    expect(worldProjectFilterReason(entity('Acme', { status: 'closed' }))).toBe('archived');
  });
});
