import { describe, expect, it } from 'vitest';
import {
  applyGraphCorrection,
  GRAPH_CORRECTION_APPLIES_TO,
  GRAPH_CORRECTION_EDGE_FIELDS,
  GRAPH_CORRECTION_ENTITY_FIELDS,
  GRAPH_CORRECTION_NEW_EDGE_RELATIONS,
  GRAPH_CORRECTION_NEW_ENTITY_FIELDS,
  GRAPH_CORRECTION_NEW_ENTITY_TYPES,
  GRAPH_CORRECTION_PROJECT_FIELDS,
  GRAPH_CORRECTION_SCHEMA,
  GRAPH_CORRECTIONS_FILE,
  GraphCorrectionError,
  graphRecordDigest,
  isProjectIconDataUrl,
  parseGraphCorrectionInput,
  PROJECT_ICON_MAX_BYTES,
} from '../src/graph-corrections.js';
import type { CanonicalEntity } from '../src/types.js';

// Pure, in-memory boundary tests for the correction contract. Nothing here touches the
// file system, changes the working directory or mocks modules, so the file is safe under
// the shared `pool: 'threads'` / `isolate: false` project.

const DIGEST = `sha256:${'a'.repeat(64)}`;
const REASON = 'The owner confirmed the new value.';

function expectInvalid(run: () => unknown, code: string): GraphCorrectionError {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(GraphCorrectionError);
  const error = caught as GraphCorrectionError;
  expect(error.name).toBe('GraphCorrectionError');
  expect(error.kind).toBe('invalid');
  expect(error.code).toBe(code);
  return error;
}

function updateEntity(changes: unknown, extra: Record<string, unknown> = {}): unknown {
  return { kind: 'update_entity', entityId: 'entity-1', expectedDigest: DIGEST, reason: REASON, changes, ...extra };
}

function updateEdge(changes: unknown, extra: Record<string, unknown> = {}): unknown {
  return { kind: 'update_edge', edgeId: 'edge-1', expectedDigest: DIGEST, reason: REASON, changes, ...extra };
}

function createEdge(edge: unknown): unknown {
  return { kind: 'create_edge', reason: REASON, edge };
}

function createEntity(entity: unknown): unknown {
  return { kind: 'create_entity', reason: REASON, entity };
}

function dataUrl(mimeType: string, bytes: Buffer): string {
  return `data:${mimeType};base64,${bytes.toString('base64')}`;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngOfSize(size: number): Buffer {
  const bytes = Buffer.alloc(size, 0);
  PNG_SIGNATURE.copy(bytes, 0);
  return bytes;
}

describe('graph correction constants', () => {
  it('pins the schema id and the history file location', () => {
    expect(GRAPH_CORRECTION_SCHEMA).toBe('brainbase-graph-correction.v1');
    expect(GRAPH_CORRECTIONS_FILE).toBe('evidence/graph-corrections.jsonl');
    expect(GRAPH_CORRECTIONS_FILE.startsWith('/')).toBe(false);
    expect(GRAPH_CORRECTIONS_FILE.split('/')).not.toContain('..');
  });

  it('keeps every allowlist free of duplicates and of identity/provenance fields', () => {
    const lists: ReadonlyArray<readonly string[]> = [
      GRAPH_CORRECTION_ENTITY_FIELDS,
      GRAPH_CORRECTION_PROJECT_FIELDS,
      GRAPH_CORRECTION_EDGE_FIELDS,
      GRAPH_CORRECTION_NEW_EDGE_RELATIONS,
      GRAPH_CORRECTION_NEW_ENTITY_TYPES,
      GRAPH_CORRECTION_NEW_ENTITY_FIELDS,
      GRAPH_CORRECTION_APPLIES_TO,
    ];
    for (const list of lists) {
      expect(list.length).toBeGreaterThan(0);
      expect(new Set(list).size).toBe(list.length);
      expect(list).not.toContain('id');
    }
    for (const list of [GRAPH_CORRECTION_ENTITY_FIELDS, GRAPH_CORRECTION_PROJECT_FIELDS, GRAPH_CORRECTION_EDGE_FIELDS]) {
      expect(list).not.toContain('type');
      expect(list).not.toContain('relation');
      expect(list).not.toContain('fromId');
      expect(list).not.toContain('toId');
    }
  });

  it('keeps entity and project-only fields disjoint', () => {
    const entity = new Set<string>(GRAPH_CORRECTION_ENTITY_FIELDS);
    for (const field of GRAPH_CORRECTION_PROJECT_FIELDS) expect(entity.has(field)).toBe(false);
  });

  it('lets a new entity set only type plus fields an update may also correct', () => {
    const correctable = new Set<string>(['type', ...GRAPH_CORRECTION_ENTITY_FIELDS]);
    for (const field of GRAPH_CORRECTION_NEW_ENTITY_FIELDS) expect(correctable.has(field)).toBe(true);
    expect(GRAPH_CORRECTION_NEW_ENTITY_FIELDS).toContain('type');
    expect(GRAPH_CORRECTION_NEW_ENTITY_FIELDS).toContain('name');
    // A new record cannot be created already ended.
    expect(GRAPH_CORRECTION_NEW_ENTITY_FIELDS).not.toContain('validTo');
  });

  it('ends edges with validTo instead of exposing validFrom on update', () => {
    expect(GRAPH_CORRECTION_EDGE_FIELDS).toContain('validTo');
    expect(GRAPH_CORRECTION_EDGE_FIELDS).not.toContain('validFrom');
  });

  it('limits creation to people/companies and to three relation kinds', () => {
    expect([...GRAPH_CORRECTION_NEW_ENTITY_TYPES]).toEqual(['person', 'org']);
    expect([...GRAPH_CORRECTION_NEW_EDGE_RELATIONS]).toEqual(['participates_in', 'accountable_for', 'member_of']);
    expect([...GRAPH_CORRECTION_APPLIES_TO]).toEqual(['search', 'get_context', 'resolve_entity']);
  });

  it('bounds project icons at 256 KiB of decoded bytes', () => {
    expect(PROJECT_ICON_MAX_BYTES).toBe(262_144);
  });
});

describe('parseGraphCorrectionInput: envelope', () => {
  it.each([null, undefined, 'update_entity', 42, [], [{ kind: 'update_entity' }]])('rejects non-object input %j', (value) => {
    expectInvalid(() => parseGraphCorrectionInput(value), 'correction_invalid');
  });

  it.each(['delete_entity', 'remove_edge', 'entity_delete', 'delete', 'remove'])('refuses deletion kind %s', (kind) => {
    expectInvalid(() => parseGraphCorrectionInput({ kind, reason: REASON }), 'correction_delete_not_allowed');
  });

  it.each(['undelete', 'removed_flag', 'UPDATE_ENTITY', '', undefined, 1])('reports unknown kind %j as unsupported', (kind) => {
    expectInvalid(() => parseGraphCorrectionInput({ kind }), 'correction_kind_unsupported');
  });

  it('rejects unknown top-level keys with a specific code', () => {
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ name: 'A' }, { id: 'x' })), 'correction_id_change_not_allowed');
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ name: 'A' }, { type: 'person' })), 'correction_type_change_not_allowed');
    expectInvalid(() => parseGraphCorrectionInput(updateEdge({ role: 'A' }, { relation: 'member_of' })), 'correction_relation_change_not_allowed');
    expectInvalid(() => parseGraphCorrectionInput(updateEdge({ role: 'A' }, { fromId: 'x' })), 'correction_endpoint_change_not_allowed');
    expectInvalid(() => parseGraphCorrectionInput(updateEdge({ role: 'A' }, { toId: 'x' })), 'correction_endpoint_change_not_allowed');
    const error = expectInvalid(() => parseGraphCorrectionInput(updateEntity({ name: 'A' }, { provenance: 'x' })), 'correction_field_not_allowed');
    expect(error.message).toBe('provenance cannot be corrected');
  });
});

describe('parseGraphCorrectionInput: reason, digest and ids', () => {
  it('trims the reason and accepts exactly 500 characters', () => {
    const reason = 'r'.repeat(500);
    const parsed = parseGraphCorrectionInput(updateEntity({ name: 'A' }, { reason: `  ${reason}  ` }));
    expect(parsed.reason).toBe(reason);
  });

  it('rejects a reason over 500 characters or spanning lines', () => {
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ name: 'A' }, { reason: 'r'.repeat(501) })), 'correction_reason_invalid');
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ name: 'A' }, { reason: 'one\ntwo' })), 'correction_reason_invalid');
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ name: 'A' }, { reason: 'one\rtwo' })), 'correction_reason_invalid');
  });

  it('allows trailing newlines that trimming removes', () => {
    expect(parseGraphCorrectionInput(updateEntity({ name: 'A' }, { reason: 'fine\n' })).reason).toBe('fine');
  });

  it.each([undefined, null, '', '   ', 7])('requires a reason (%j)', (reason) => {
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ name: 'A' }, { reason })), 'correction_reason_required');
  });

  it.each([
    undefined,
    'a'.repeat(64),
    `sha256:${'a'.repeat(63)}`,
    `sha256:${'a'.repeat(65)}`,
    `sha256:${'A'.repeat(64)}`,
    `sha256:${'g'.repeat(64)}`,
    `SHA256:${'a'.repeat(64)}`,
    ` sha256:${'a'.repeat(64)}`,
  ])('rejects malformed expectedDigest %j', (expectedDigest) => {
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ name: 'A' }, { expectedDigest })), 'correction_digest_required');
    expectInvalid(() => parseGraphCorrectionInput(updateEdge({ role: 'A' }, { expectedDigest })), 'correction_digest_required');
  });

  it('accepts ids up to 500 characters and rejects blank or longer ids', () => {
    const longest = 'e'.repeat(500);
    const parsed = parseGraphCorrectionInput(updateEntity({ name: 'A' }, { entityId: longest }));
    expect(parsed.kind === 'update_entity' && parsed.entityId).toBe(longest);
    for (const entityId of ['e'.repeat(501), '', '  ', null, 5]) {
      expectInvalid(() => parseGraphCorrectionInput(updateEntity({ name: 'A' }, { entityId })), 'correction_invalid');
    }
    expectInvalid(() => parseGraphCorrectionInput(updateEdge({ role: 'A' }, { edgeId: '' })), 'correction_invalid');
  });
});

describe('parseGraphCorrectionInput: update_entity changes', () => {
  it('accepts every entity and project field in the allowlist', () => {
    const accepted: Record<string, unknown> = {
      name: 'Name',
      aliases: ['Alias'],
      summary: 'Summary',
      validFrom: '2026-01-01T00:00:00Z',
      validTo: '2026-12-31T23:59:59.000+09:00',
      goal: 'Goal',
      status: 'active',
      icon: null,
    };
    for (const field of [...GRAPH_CORRECTION_ENTITY_FIELDS, ...GRAPH_CORRECTION_PROJECT_FIELDS]) {
      expect(Object.hasOwn(accepted, field)).toBe(true);
      const parsed = parseGraphCorrectionInput(updateEntity({ [field]: accepted[field] }));
      expect(parsed.kind).toBe('update_entity');
      if (parsed.kind === 'update_entity') expect(Object.keys(parsed.changes)).toEqual([field]);
    }
  });

  it.each([undefined, null, {}, [], 'name'])('requires a non-empty changes object (%j)', (changes) => {
    expectInvalid(() => parseGraphCorrectionInput(updateEntity(changes)), 'correction_changes_required');
  });

  it('rejects identity, type and unknown fields inside changes', () => {
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ id: 'x' })), 'correction_id_change_not_allowed');
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ type: 'org' })), 'correction_type_change_not_allowed');
    const error = expectInvalid(() => parseGraphCorrectionInput(updateEntity({ tags: ['x'] })), 'correction_field_not_allowed');
    expect(error.message).toBe('changes.tags cannot be corrected');
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ role: 'x' })), 'correction_field_not_allowed');
  });

  it('trims names and enforces the 200 character bound', () => {
    const parsed = parseGraphCorrectionInput(updateEntity({ name: `  ${'n'.repeat(200)}  ` }));
    expect(parsed.kind === 'update_entity' && parsed.changes.name).toBe('n'.repeat(200));
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ name: 'n'.repeat(201) })), 'correction_invalid');
  });

  it.each([null, '', '   ', 3])('never clears a name (%j)', (name) => {
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ name })), 'correction_invalid');
  });

  it('normalizes blank text to null so it clears the field', () => {
    const parsed = parseGraphCorrectionInput(updateEntity({ summary: '   ', goal: null, status: '' }));
    expect(parsed.kind === 'update_entity' && parsed.changes).toEqual({ summary: null, goal: null, status: null });
  });

  it('bounds summary and goal at 2000 and status at 200 characters', () => {
    expect(() => parseGraphCorrectionInput(updateEntity({ summary: 's'.repeat(2000), goal: 'g'.repeat(2000), status: 's'.repeat(200) }))).not.toThrow();
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ summary: 's'.repeat(2001) })), 'correction_invalid');
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ goal: 'g'.repeat(2001) })), 'correction_invalid');
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ status: 's'.repeat(201) })), 'correction_invalid');
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ summary: 12 })), 'correction_invalid');
  });

  it('trims and de-duplicates aliases and accepts up to 50', () => {
    const parsed = parseGraphCorrectionInput(updateEntity({ aliases: [' A ', 'A', 'B', 'B '] }));
    expect(parsed.kind === 'update_entity' && parsed.changes.aliases).toEqual(['A', 'B']);
    const fifty = Array.from({ length: 50 }, (_, index) => `alias-${index}`);
    const max = parseGraphCorrectionInput(updateEntity({ aliases: fifty }));
    expect(max.kind === 'update_entity' && max.changes.aliases).toEqual(fifty);
    const empty = parseGraphCorrectionInput(updateEntity({ aliases: [] }));
    expect(empty.kind === 'update_entity' && empty.changes.aliases).toEqual([]);
  });

  it('rejects alias lists that are too long, not arrays or contain blank entries', () => {
    const fiftyOne = Array.from({ length: 51 }, (_, index) => `alias-${index}`);
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ aliases: fiftyOne })), 'correction_invalid');
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ aliases: 'A' })), 'correction_invalid');
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ aliases: null })), 'correction_invalid');
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ aliases: ['A', '  '] })), 'correction_invalid');
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ aliases: ['A', null] })), 'correction_invalid');
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ aliases: ['a'.repeat(201)] })), 'correction_invalid');
  });

  it('accepts RFC 3339 date-times or null and rejects other date shapes', () => {
    const parsed = parseGraphCorrectionInput(updateEntity({ validFrom: '2026-09-30T00:00:00Z', validTo: null }));
    expect(parsed.kind === 'update_entity' && parsed.changes).toEqual({ validFrom: '2026-09-30T00:00:00Z', validTo: null });
    for (const value of ['2026-09-30', '2026-09-30 00:00:00Z', '2026-09-30T00:00:00', 'yesterday', '', 1_700_000_000]) {
      expectInvalid(() => parseGraphCorrectionInput(updateEntity({ validFrom: value })), 'correction_invalid');
      expectInvalid(() => parseGraphCorrectionInput(updateEntity({ validTo: value })), 'correction_invalid');
    }
  });
});

describe('parseGraphCorrectionInput: update_edge changes', () => {
  it('accepts every edge field in the allowlist', () => {
    const accepted: Record<string, unknown> = { role: 'Lead', context: 'Context', validTo: '2026-09-30T00:00:00Z' };
    for (const field of GRAPH_CORRECTION_EDGE_FIELDS) {
      const parsed = parseGraphCorrectionInput(updateEdge({ [field]: accepted[field] }));
      expect(parsed.kind === 'update_edge' && Object.keys(parsed.changes)).toEqual([field]);
    }
  });

  it('rejects entity-only fields and structural edge fields', () => {
    for (const field of ['name', 'aliases', 'summary', 'validFrom', 'goal', 'icon']) {
      expectInvalid(() => parseGraphCorrectionInput(updateEdge({ [field]: 'x' })), 'correction_field_not_allowed');
    }
    expectInvalid(() => parseGraphCorrectionInput(updateEdge({ relation: 'member_of' })), 'correction_relation_change_not_allowed');
    expectInvalid(() => parseGraphCorrectionInput(updateEdge({ fromId: 'x' })), 'correction_endpoint_change_not_allowed');
    expectInvalid(() => parseGraphCorrectionInput(updateEdge({ toId: 'x' })), 'correction_endpoint_change_not_allowed');
    expectInvalid(() => parseGraphCorrectionInput(updateEdge({})), 'correction_changes_required');
  });

  it('bounds role at 200 and context at 2000 characters and maps blanks to null', () => {
    const parsed = parseGraphCorrectionInput(updateEdge({ role: ' ', context: 'c'.repeat(2000) }));
    expect(parsed.kind === 'update_edge' && parsed.changes).toEqual({ role: null, context: 'c'.repeat(2000) });
    expectInvalid(() => parseGraphCorrectionInput(updateEdge({ role: 'r'.repeat(201) })), 'correction_invalid');
    expectInvalid(() => parseGraphCorrectionInput(updateEdge({ context: 'c'.repeat(2001) })), 'correction_invalid');
  });
});

describe('parseGraphCorrectionInput: create_edge', () => {
  it.each(GRAPH_CORRECTION_NEW_EDGE_RELATIONS)('accepts relation %s and drops blank optional fields', (relation) => {
    const parsed = parseGraphCorrectionInput(createEdge({ fromId: 'p-1', relation, toId: 'x-1', role: '  ', context: null }));
    expect(parsed).toEqual({ kind: 'create_edge', reason: REASON, edge: { fromId: 'p-1', relation, toId: 'x-1' } });
  });

  it('keeps trimmed optional fields', () => {
    const parsed = parseGraphCorrectionInput(createEdge({
      fromId: 'p-1',
      relation: 'member_of',
      toId: 'o-1',
      role: ' Engineer ',
      context: ' Joined ',
      validFrom: '2026-04-01T00:00:00Z',
    }));
    expect(parsed.kind === 'create_edge' && parsed.edge).toEqual({
      fromId: 'p-1',
      relation: 'member_of',
      toId: 'o-1',
      role: 'Engineer',
      context: 'Joined',
      validFrom: '2026-04-01T00:00:00Z',
    });
  });

  it.each(['knows', 'derived_from', '', 'MEMBER_OF', undefined, 3])('rejects relation %j', (relation) => {
    expectInvalid(() => parseGraphCorrectionInput(createEdge({ fromId: 'p-1', relation, toId: 'o-1' })), 'correction_relation_not_allowed');
  });

  it('rejects non-object edges, missing endpoints and extra keys', () => {
    for (const edge of [undefined, null, [], 'edge']) {
      expectInvalid(() => parseGraphCorrectionInput(createEdge(edge)), 'correction_invalid');
    }
    expectInvalid(() => parseGraphCorrectionInput(createEdge({ relation: 'member_of', toId: 'o-1' })), 'correction_invalid');
    expectInvalid(() => parseGraphCorrectionInput(createEdge({ fromId: 'p-1', relation: 'member_of' })), 'correction_invalid');
    expectInvalid(() => parseGraphCorrectionInput(createEdge({ id: 'e', fromId: 'p-1', relation: 'member_of', toId: 'o-1' })), 'correction_id_change_not_allowed');
    expectInvalid(() => parseGraphCorrectionInput(createEdge({ fromId: 'p-1', relation: 'member_of', toId: 'o-1', validTo: '2026-01-01T00:00:00Z' })), 'correction_field_not_allowed');
    expectInvalid(() => parseGraphCorrectionInput(createEdge({ fromId: 'p-1', relation: 'member_of', toId: 'o-1', validFrom: '2026-01-01' })), 'correction_invalid');
  });
});

describe('parseGraphCorrectionInput: create_entity', () => {
  it.each(GRAPH_CORRECTION_NEW_ENTITY_TYPES)('creates a %s with only the name', (type) => {
    expect(parseGraphCorrectionInput(createEntity({ type, name: ' Someone ' }))).toEqual({
      kind: 'create_entity',
      reason: REASON,
      entity: { type, name: 'Someone' },
    });
  });

  it('drops aliases equal to the name and omits an empty alias list', () => {
    const withAlias = parseGraphCorrectionInput(createEntity({ type: 'person', name: 'A', aliases: ['A', ' B ', 'B'] }));
    expect(withAlias.kind === 'create_entity' && withAlias.entity.aliases).toEqual(['B']);
    const onlyName = parseGraphCorrectionInput(createEntity({ type: 'person', name: 'A', aliases: ['A'] }));
    expect(onlyName.kind === 'create_entity' && 'aliases' in onlyName.entity).toBe(false);
  });

  it.each(['project', 'company', 'Person', '', undefined])('refuses entity type %j', (type) => {
    expectInvalid(() => parseGraphCorrectionInput(createEntity({ type, name: 'A' })), 'correction_entity_type_not_allowed');
  });

  it('requires a non-blank name within 200 characters', () => {
    expectInvalid(() => parseGraphCorrectionInput(createEntity({ type: 'org' })), 'correction_name_required');
    expectInvalid(() => parseGraphCorrectionInput(createEntity({ type: 'org', name: '  ' })), 'correction_name_required');
    expectInvalid(() => parseGraphCorrectionInput(createEntity({ type: 'org', name: null })), 'correction_name_required');
    expectInvalid(() => parseGraphCorrectionInput(createEntity({ type: 'org', name: 'n'.repeat(201) })), 'correction_invalid');
  });

  it('rejects ids and fields outside the creation allowlist', () => {
    expectInvalid(() => parseGraphCorrectionInput(createEntity({ type: 'org', name: 'A', id: 'x' })), 'correction_id_change_not_allowed');
    for (const field of ['validTo', 'tags', 'metadata', 'goal', 'icon']) {
      const error = expectInvalid(() => parseGraphCorrectionInput(createEntity({ type: 'org', name: 'A', [field]: 'x' })), 'correction_field_not_allowed');
      expect(error.message).toBe(`entity.${field} cannot be set when creating a record`);
    }
  });

  it('rejects non-object entities', () => {
    for (const entity of [undefined, null, [], 'person']) {
      expectInvalid(() => parseGraphCorrectionInput(createEntity(entity)), 'correction_invalid');
    }
  });
});

describe('project icon data URLs', () => {
  it('accepts PNG, JPEG and WebP payloads whose signature matches the MIME type', () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0xff, 0xd9]);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]);
    expect(isProjectIconDataUrl(dataUrl('image/png', pngOfSize(8)))).toBe(true);
    expect(isProjectIconDataUrl(dataUrl('image/jpeg', jpeg))).toBe(true);
    expect(isProjectIconDataUrl(dataUrl('image/webp', webp))).toBe(true);
    expect(isProjectIconDataUrl(dataUrl('image/jpeg', pngOfSize(8)))).toBe(false);
    expect(isProjectIconDataUrl(dataUrl('image/png', jpeg))).toBe(false);
  });

  it('accepts exactly PROJECT_ICON_MAX_BYTES and rejects one byte more', () => {
    expect(isProjectIconDataUrl(dataUrl('image/png', pngOfSize(PROJECT_ICON_MAX_BYTES)))).toBe(true);
    expect(isProjectIconDataUrl(dataUrl('image/png', pngOfSize(PROJECT_ICON_MAX_BYTES + 1)))).toBe(false);
    expectInvalid(
      () => parseGraphCorrectionInput(updateEntity({ icon: dataUrl('image/png', pngOfSize(PROJECT_ICON_MAX_BYTES + 1)) })),
      'correction_invalid',
    );
  });

  it('rejects non-canonical or foreign data URLs', () => {
    const png = pngOfSize(8).toString('base64');
    for (const value of [
      null,
      undefined,
      42,
      '',
      `data:image/gif;base64,${png}`,
      `data:image/svg+xml;base64,${png}`,
      `data:image/png,${png}`,
      `data:image/png;base64,${png}\n`,
      `data:image/png;base64,${png.replace(/=+$/u, '')}`,
      'data:image/png;base64,',
      ` data:image/png;base64,${png}`,
    ]) {
      expect(isProjectIconDataUrl(value)).toBe(false);
    }
  });

  it('stores a valid icon and clears with null through update_entity', () => {
    const icon = dataUrl('image/png', pngOfSize(16));
    const parsed = parseGraphCorrectionInput(updateEntity({ icon }));
    expect(parsed.kind === 'update_entity' && parsed.changes.icon).toBe(icon);
    const cleared = parseGraphCorrectionInput(updateEntity({ icon: null }));
    expect(cleared.kind === 'update_entity' && cleared.changes.icon).toBeNull();
    expectInvalid(() => parseGraphCorrectionInput(updateEntity({ icon: 'https://example.com/icon.png' })), 'correction_invalid');
  });
});

describe('graphRecordDigest', () => {
  const entity: CanonicalEntity = { id: 'person-a', type: 'person', name: 'A', aliases: ['B'], metadata: { x: 1, y: [1, 2] } };

  it('returns a digest that parseGraphCorrectionInput accepts as expectedDigest', () => {
    const digest = graphRecordDigest(entity);
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/u);
    const parsed = parseGraphCorrectionInput(updateEntity({ name: 'C' }, { expectedDigest: digest }));
    expect(parsed.kind === 'update_entity' && parsed.expectedDigest).toBe(digest);
  });

  it('ignores key order but not values', () => {
    const reordered = { metadata: { y: [1, 2], x: 1 }, aliases: ['B'], name: 'A', type: 'person', id: 'person-a' } as CanonicalEntity;
    expect(graphRecordDigest(reordered)).toBe(graphRecordDigest(entity));
    expect(graphRecordDigest({ ...entity, name: 'A ' })).not.toBe(graphRecordDigest(entity));
    expect(graphRecordDigest({ ...entity, metadata: { x: 1, y: [2, 1] } })).not.toBe(graphRecordDigest(entity));
  });
});

describe('applyGraphCorrection input guard', () => {
  it.each(['', '   '])('requires a data directory (%j)', async (dataDir) => {
    await expect(applyGraphCorrection(dataDir, updateEntity({ name: 'A' }))).rejects.toThrow(TypeError);
  });

  it('rejects an invalid correction before reading anything from disk', async () => {
    const missingDir = '/nonexistent/brainbase-graph-corrections-boundary';
    await expect(applyGraphCorrection(missingDir, { kind: 'delete_entity' })).rejects.toMatchObject({
      name: 'GraphCorrectionError',
      kind: 'invalid',
      code: 'correction_delete_not_allowed',
    });
    await expect(applyGraphCorrection(missingDir, updateEntity({ id: 'x' }))).rejects.toMatchObject({
      kind: 'invalid',
      code: 'correction_id_change_not_allowed',
    });
  });
});
