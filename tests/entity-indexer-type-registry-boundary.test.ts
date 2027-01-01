import { describe, expect, it } from 'vitest';
import {
  CORE_ENTITY_TYPES,
  ENTITY_TYPE_REGISTRY,
  EXTENSION_ENTITY_TYPES,
  EXTENSION_ENTITY_TYPE_SET,
  getPublicType,
  getStorageType,
} from '../src/entity-indexer.js';

describe('entity type registry boundaries', () => {
  it('registers each declared type exactly once in its own category', () => {
    const types = [...CORE_ENTITY_TYPES, ...EXTENSION_ENTITY_TYPES];
    expect(new Set(types).size).toBe(types.length);
    expect(ENTITY_TYPE_REGISTRY).toHaveLength(types.length);

    for (const [category, declared] of [
      ['core', CORE_ENTITY_TYPES],
      ['extension', EXTENSION_ENTITY_TYPES],
    ] as const) {
      const registered = ENTITY_TYPE_REGISTRY
        .filter((entry) => entry.category === category)
        .map((entry) => entry.type);
      expect(registered.sort()).toEqual([...declared].sort());
    }
  });

  it('includes exactly the extension types in the lookup set', () => {
    expect(EXTENSION_ENTITY_TYPE_SET).toEqual(new Set(EXTENSION_ENTITY_TYPES));
    for (const core of CORE_ENTITY_TYPES) {
      expect(EXTENSION_ENTITY_TYPE_SET.has(core)).toBe(false);
    }
  });

  it('keeps storage names unique and distinct from every public type name', () => {
    const publicTypes = new Set(ENTITY_TYPE_REGISTRY.map((entry) => entry.type));
    const explicitStorage = ENTITY_TYPE_REGISTRY
      .map((entry) => entry.storageType)
      .filter((value): value is string => value !== undefined);
    expect(new Set(explicitStorage).size).toBe(explicitStorage.length);
    for (const storage of explicitStorage) {
      expect(storage).not.toBe('');
      expect(publicTypes.has(storage)).toBe(false);
    }
  });

  it.each(ENTITY_TYPE_REGISTRY)('round-trips $type in both directions', ({ type, storageType }) => {
    const stored = storageType ?? type;
    expect(getPublicType(getStorageType(type))).toBe(type);
    expect(getStorageType(getPublicType(stored))).toBe(stored);
    expect(getStorageType(type)).toBe(stored);
    expect(getPublicType(stored)).toBe(type);
  });

  it('leaves names already in the target representation unchanged', () => {
    expect(getStorageType('raci_assignment')).toBe('raci_assignment');
    expect(getPublicType('raci')).toBe('raci');
  });

  it.each(['unknown_entity', '', ' ', 'RACI', ' raci ', 'raci_assignment ', 'RACI_ASSIGNMENT'])(
    'preserves unregistered input %j verbatim in both directions',
    (input) => {
      expect(getStorageType(input)).toBe(input);
      expect(getPublicType(input)).toBe(input);
    },
  );
});
