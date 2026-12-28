import { describe, expect, it } from 'vitest';
import {
  composeOntologyLayers,
  type CoreOntologyLayer,
  type InstalledPackLayer,
} from '../../../packages/pack-contract/src/index.js';

function core(): CoreOntologyLayer {
  return {
    entity_types: [{ type_key: 'core:decision', storage_kind: 'graph_entity', label_ja: '判断' }],
    relation_types: [{ type_key: 'supports', label_ja: '支える' }],
    terms: [{ term_key: 'goal', label_ja: '目的', definition_ja: '目指す状態' }],
    decision_templates: [],
    guard_ids: ['guard:core-provenance'],
    blocked_tiers: ['unknown'],
  };
}

function lodging(overrides: Partial<InstalledPackLayer['ontology']> = {}): InstalledPackLayer {
  return {
    pack_id: 'pack:example-lodging',
    version: '1.0.0',
    ontology: {
      entity_types: [{ type_key: 'pack:example-lodging:room', storage_kind: 'graph_entity', label_ja: '客室' }],
      relation_types: [{ type_key: 'cleans', label_ja: '清掃する' }],
      terms: [{ term_key: 'turnover', label_ja: '入替清掃', definition_ja: 'チェックアウト後の清掃' }],
      decision_templates: [{ template_id: 'handover', title_ja: '引き継ぎ', template_ref: 'templates/handover.md' }],
      ...overrides,
    },
    data_boundary: { allowed_tiers: ['public', 'internal'], blocked_tiers: ['pii'], guard_ids: ['guard:no-guest-pii'] },
  };
}

function welfare(): InstalledPackLayer {
  return {
    pack_id: 'pack:example-welfare',
    version: '2.0.0',
    ontology: {
      entity_types: [{ type_key: 'pack:example-welfare:plan', storage_kind: 'graph_entity', label_ja: '支援計画' }],
      relation_types: [{ type_key: 'cleans', label_ja: '清掃する' }],
      terms: [{ term_key: 'shift', label_ja: 'シフト', definition_ja: '勤務の区切り' }],
      decision_templates: [],
    },
    data_boundary: { allowed_tiers: ['internal'], blocked_tiers: ['welfare_sensitive', 'pii'], guard_ids: ['guard:welfare-isolation'] },
  };
}

describe('composeOntologyLayers: deterministic merge', () => {
  it('merges core, packs, and organization overrides with provenance', () => {
    const result = composeOntologyLayers(core(), [lodging(), welfare()], { terms: { turnover: { label_ja: '客室リセット' } } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { ontology } = result;
    expect(ontology.layer_order).toEqual(['core', 'pack:example-lodging', 'pack:example-welfare', 'org']);
    expect(ontology.entity_types.map((entry) => entry.type_key)).toEqual([
      'core:decision',
      'pack:example-lodging:room',
      'pack:example-welfare:plan',
    ]);
    expect(ontology.relation_types.find((entry) => entry.type_key === 'cleans')?.source_layers).toEqual([
      'pack:example-lodging',
      'pack:example-welfare',
    ]);
    expect(ontology.terms.find((entry) => entry.term_key === 'turnover')).toMatchObject({
      label_ja: '客室リセット',
      definition_ja: 'チェックアウト後の清掃',
      org_overridden: true,
      source_layers: ['pack:example-lodging', 'org'],
    });
    expect(result.conflicts).toEqual([]);
  });

  it('gives the same result whatever order the packs arrive in', () => {
    const forward = composeOntologyLayers(core(), [lodging(), welfare()]);
    const backward = composeOntologyLayers(core(), [welfare(), lodging()]);
    expect(backward).toEqual(forward);
  });

  it('does not mutate its inputs', () => {
    const coreLayer = core();
    const packs = [lodging()];
    const overrides = { terms: { turnover: { label_ja: '客室リセット' } } };
    const snapshot = structuredClone({ coreLayer, packs, overrides });
    composeOntologyLayers(coreLayer, packs, overrides);
    expect({ coreLayer, packs, overrides }).toEqual(snapshot);
  });

  it('rejects a pack that redefines a core entry', () => {
    const pack = lodging({ terms: [{ term_key: 'goal', label_ja: 'ゴール', definition_ja: '別の意味' }] });
    const result = composeOntologyLayers(core(), [pack]);
    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(expect.objectContaining({ code: 'ERR_PACK_REDEFINES_CORE' }));
  });

  it('rejects two packs that define the same key differently', () => {
    const other = welfare();
    other.ontology.relation_types = [{ type_key: 'cleans', label_ja: '片付ける' }];
    const result = composeOntologyLayers(core(), [lodging(), other]);
    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(expect.objectContaining({ code: 'ERR_LAYER_KEY_COLLISION', path: '/pack:example-welfare/ontology/relation_types/cleans' }));
  });

  it('rejects the same pack installed twice', () => {
    const result = composeOntologyLayers(core(), [lodging(), lodging()]);
    expect(result.errors).toContainEqual(expect.objectContaining({ code: 'ERR_DUPLICATE_ID' }));
  });
});

describe('composeOntologyLayers: P6 monotonic strengthening', () => {
  it('unions guards and blocked tiers across core, pack, and organization', () => {
    const result = composeOntologyLayers(core(), [lodging()], {
      data_boundary: {
        'pack:example-lodging': {
          guard_ids: ['guard:core-provenance', 'guard:no-guest-pii', 'guard:org-extra'],
          blocked_tiers: ['pii', 'unknown', 'internal'],
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ontology.data_boundaries).toEqual([
      { scope: 'core', guard_ids: ['guard:core-provenance'], blocked_tiers: ['unknown'] },
      {
        scope: 'pack:example-lodging',
        guard_ids: ['guard:core-provenance', 'guard:no-guest-pii', 'guard:org-extra'],
        blocked_tiers: ['internal', 'pii', 'unknown'],
        allowed_tiers: ['public'],
      },
    ]);
  });

  it('rejects an override that drops a pack guard', () => {
    const result = composeOntologyLayers(core(), [lodging()], {
      data_boundary: { 'pack:example-lodging': { guard_ids: ['guard:core-provenance'] } },
    });
    expect(result.ok).toBe(false);
    expect(result.errors).toContainEqual(
      expect.objectContaining({ code: 'ERR_P6_GUARD_RELAXATION', path: '/org/data_boundary/pack:example-lodging/guard_ids' }),
    );
  });

  it('rejects an override that drops a core guard', () => {
    const result = composeOntologyLayers(core(), [], { data_boundary: { core: { guard_ids: [] } } });
    expect(result.errors).toContainEqual(expect.objectContaining({ code: 'ERR_P6_GUARD_RELAXATION' }));
  });

  it('rejects an override that unblocks a tier', () => {
    const result = composeOntologyLayers(core(), [lodging()], {
      data_boundary: { 'pack:example-lodging': { blocked_tiers: ['unknown'] } },
    });
    expect(result.errors).toContainEqual(expect.objectContaining({ code: 'ERR_P6_TIER_RELAXATION', path: '/org/data_boundary/pack:example-lodging/blocked_tiers' }));
  });

  it('rejects an override that widens allowed tiers', () => {
    const result = composeOntologyLayers(core(), [lodging()], {
      data_boundary: { 'pack:example-lodging': { allowed_tiers: ['public', 'internal', 'H1'] } },
    });
    expect(result.errors).toContainEqual(expect.objectContaining({ code: 'ERR_P6_TIER_RELAXATION', path: '/org/data_boundary/pack:example-lodging/allowed_tiers' }));
  });

  it('accepts an override that narrows allowed tiers', () => {
    const result = composeOntologyLayers(core(), [lodging()], {
      data_boundary: { 'pack:example-lodging': { allowed_tiers: ['public'] } },
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.ontology.data_boundaries[1]?.allowed_tiers).toEqual(['public']);
  });

  it('rejects a boundary override for a pack that is not installed', () => {
    const result = composeOntologyLayers(core(), [lodging()], { data_boundary: { 'pack:missing': { guard_ids: [] } } });
    expect(result.errors).toContainEqual(expect.objectContaining({ code: 'ERR_OVERRIDE_UNKNOWN_PACK' }));
  });
});

describe('composeOntologyLayers: P7 organization settings survive pack updates', () => {
  const overrides = {
    terms: {
      turnover: { label_ja: '客室リセット', based_on: { label_ja: '入替清掃' } },
    },
    entity_types: {
      'pack:example-lodging:room': { label_ja: 'お部屋', based_on: { label_ja: '客室' } },
    },
  };

  it('reports no conflict when the upstream value is unchanged', () => {
    const result = composeOntologyLayers(core(), [lodging()], overrides);
    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([]);
  });

  it('keeps the organization value and reports the changed upstream entry', () => {
    const updated = lodging({
      terms: [{ term_key: 'turnover', label_ja: 'ターンオーバー清掃', definition_ja: 'チェックアウト後の清掃' }],
      entity_types: [{ type_key: 'pack:example-lodging:room', storage_kind: 'graph_entity', label_ja: '客室' }],
    });
    updated.version = '1.1.0';
    const result = composeOntologyLayers(core(), [updated], overrides);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ontology.terms.find((entry) => entry.term_key === 'turnover')?.label_ja).toBe('客室リセット');
    expect(result.conflicts).toEqual([
      {
        kind: 'upstream_changed',
        entry_kind: 'terms',
        key: 'turnover',
        field: 'label_ja',
        based_on: '入替清掃',
        upstream: 'ターンオーバー清掃',
        org_value: '客室リセット',
        resolution: 'org_value_kept',
      },
    ]);
  });

  it('retains an override whose target was removed by the update and reports it', () => {
    const updated = lodging({ terms: [] });
    const result = composeOntologyLayers(core(), [updated], overrides);
    expect(result.ok).toBe(true);
    expect(result.conflicts).toEqual([
      { kind: 'target_removed', entry_kind: 'terms', key: 'turnover', resolution: 'override_retained_unapplied' },
    ]);
  });
});
