import { describe, expect, it } from 'vitest';
import {
  evaluateEffectivePackAccessMode,
  type PackAccessSnapshot,
  type PackAccessTarget,
} from '../../../packages/pack-contract/src/index.js';

const target: PackAccessTarget = {
  component_id: 'field-ops-core',
  owner_pack_id: 'pack:lodging',
  owner_module_id: 'lodging:housekeeping',
  project_id: 'proj-hotel',
};

function allReadWrite(): PackAccessSnapshot {
  return {
    component_modes: { 'field-ops-core': 'read_write' },
    pack_modes: { 'pack:lodging': 'read_write', 'pack:welfare': 'read_write' },
    module_modes: { 'lodging:housekeeping': 'read_write', 'lodging:front-desk': 'read_write' },
    project_pack_modes: { 'proj-hotel:pack:lodging': 'read_write', 'proj-welfare:pack:welfare': 'read_write' },
  };
}

describe('evaluateEffectivePackAccessMode', () => {
  it('returns read_write only when all four axes are read_write', () => {
    expect(evaluateEffectivePackAccessMode(allReadWrite(), target)).toBe('read_write');
  });

  it.each(['component_modes', 'pack_modes', 'module_modes', 'project_pack_modes'] as const)(
    'returns read_only when %s is read_only',
    (axis) => {
      const snapshot = allReadWrite();
      const values = { ...snapshot[axis] } as Record<string, 'read_write' | 'read_only'>;
      for (const key of Object.keys(values)) values[key] = 'read_only';
      expect(evaluateEffectivePackAccessMode({ ...snapshot, [axis]: values }, target)).toBe('read_only');
    },
  );

  it.each(['component_modes', 'pack_modes', 'module_modes', 'project_pack_modes'] as const)(
    'returns read_only when %s is missing',
    (axis) => {
      const snapshot = allReadWrite();
      delete snapshot[axis];
      expect(evaluateEffectivePackAccessMode(snapshot, target)).toBe('read_only');
    },
  );

  it('returns read_only when the target key is absent from an axis', () => {
    const snapshot = allReadWrite();
    expect(evaluateEffectivePackAccessMode(snapshot, { ...target, owner_module_id: 'lodging:unknown' })).toBe('read_only');
    expect(evaluateEffectivePackAccessMode(snapshot, { ...target, project_id: 'proj-other' })).toBe('read_only');
  });

  it('returns read_only for unexpected values and malformed inputs', () => {
    const snapshot = allReadWrite();
    expect(
      evaluateEffectivePackAccessMode({ ...snapshot, pack_modes: { 'pack:lodging': 'READ_WRITE' as never } }, target),
    ).toBe('read_only');
    expect(evaluateEffectivePackAccessMode(null as never, target)).toBe('read_only');
    expect(evaluateEffectivePackAccessMode(snapshot, null as never)).toBe('read_only');
    expect(evaluateEffectivePackAccessMode(snapshot, { ...target, project_id: '' })).toBe('read_only');
    expect(evaluateEffectivePackAccessMode({ ...snapshot, module_modes: ['read_write'] as never }, target)).toBe('read_only');
  });

  it('does not read inherited properties', () => {
    const inherited = Object.create({ 'pack:lodging': 'read_write' }) as Record<string, 'read_write'>;
    expect(evaluateEffectivePackAccessMode({ ...allReadWrite(), pack_modes: inherited }, target)).toBe('read_only');
  });

  it('P13: turning one module off leaves the other module in the same project writable', () => {
    const snapshot = allReadWrite();
    snapshot.module_modes = { 'lodging:housekeeping': 'read_only', 'lodging:front-desk': 'read_write' };
    expect(evaluateEffectivePackAccessMode(snapshot, target)).toBe('read_only');
    expect(evaluateEffectivePackAccessMode(snapshot, { ...target, owner_module_id: 'lodging:front-desk' })).toBe('read_write');
  });

  it('P8: uninstalling one pack keeps the other pack writable on the same component', () => {
    const snapshot = allReadWrite();
    snapshot.pack_modes = { 'pack:lodging': 'read_only', 'pack:welfare': 'read_write' };
    snapshot.module_modes = { ...snapshot.module_modes, 'welfare:plans': 'read_write' };
    expect(evaluateEffectivePackAccessMode(snapshot, target)).toBe('read_only');
    expect(
      evaluateEffectivePackAccessMode(snapshot, {
        component_id: 'field-ops-core',
        owner_pack_id: 'pack:welfare',
        owner_module_id: 'welfare:plans',
        project_id: 'proj-welfare',
      }),
    ).toBe('read_write');
  });

  it('P8/P12: old records stay read-only after another pack takes their project', () => {
    const snapshot = allReadWrite();
    snapshot.pack_modes = { 'pack:lodging': 'read_only', 'pack:welfare': 'read_write' };
    snapshot.module_modes = { ...snapshot.module_modes, 'welfare:plans': 'read_write' };
    snapshot.project_pack_modes = { 'proj-hotel:pack:welfare': 'read_write' };
    expect(evaluateEffectivePackAccessMode(snapshot, target)).toBe('read_only');
    expect(
      evaluateEffectivePackAccessMode(snapshot, { ...target, owner_pack_id: 'pack:welfare', owner_module_id: 'welfare:plans' }),
    ).toBe('read_write');
  });

  it('does not change the snapshot', () => {
    const snapshot = allReadWrite();
    const before = structuredClone(snapshot);
    evaluateEffectivePackAccessMode(snapshot, target);
    expect(snapshot).toEqual(before);
  });
});
