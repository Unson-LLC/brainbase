import type {
  DataClassificationTier,
  GuardId,
  PackContractIssue,
  PackDataBoundary,
  PackDecisionTemplateDecl,
  PackEntityTypeDecl,
  PackId,
  PackManifestV1,
  PackRelationTypeDecl,
  PackTermDecl,
} from './types.js';

/** The four ontology entry kinds that layers can declare, with the field that keys each. */
const ENTRY_KINDS = {
  entity_types: 'type_key',
  relation_types: 'type_key',
  terms: 'term_key',
  decision_templates: 'template_id',
} as const;
type EntryKind = keyof typeof ENTRY_KINDS;

/** Fields an organization may customize per entry kind. Keys and structure stay fixed. */
const OVERRIDABLE_FIELDS: { [K in EntryKind]: readonly string[] } = {
  entity_types: ['label_ja'],
  relation_types: ['label_ja'],
  terms: ['label_ja', 'definition_ja'],
  decision_templates: ['title_ja'],
};

export interface CoreEntityTypeDecl {
  type_key: string;
  storage_kind: 'graph_entity' | 'projected_resource';
  label_ja: string;
}

/** Layer 1: the Brainbase core ontology and the guards that apply to every pack. */
export interface CoreOntologyLayer {
  entity_types: CoreEntityTypeDecl[];
  relation_types: PackRelationTypeDecl[];
  terms: PackTermDecl[];
  decision_templates: PackDecisionTemplateDecl[];
  guard_ids: GuardId[];
  blocked_tiers: DataClassificationTier[];
}

/** Layer 2: an installed pack. A validated PackManifestV1 satisfies this shape. */
export type InstalledPackLayer = Pick<PackManifestV1, 'pack_id' | 'version'> & {
  ontology: {
    entity_types: PackEntityTypeDecl[];
    relation_types: PackRelationTypeDecl[];
    terms: PackTermDecl[];
    decision_templates: PackDecisionTemplateDecl[];
  };
  data_boundary: Pick<PackDataBoundary, 'allowed_tiers' | 'blocked_tiers' | 'guard_ids'>;
};

/**
 * One organization customization. `based_on` records the upstream values the
 * organization saw when it customized; it lets a later pack update report a conflict
 * instead of silently overwriting or silently drifting (P7).
 */
export interface OrgEntryOverride {
  label_ja?: string;
  definition_ja?: string;
  title_ja?: string;
  based_on?: { label_ja?: string; definition_ja?: string; title_ja?: string };
}

/**
 * Organization boundary settings for one scope (`core` or an installed pack id).
 * Lists are the complete desired sets: anything inherited must still be present (P6).
 */
export interface OrgBoundaryOverride {
  guard_ids?: GuardId[];
  blocked_tiers?: DataClassificationTier[];
  allowed_tiers?: DataClassificationTier[];
}

/** Layer 3: organization overrides. */
export interface OrgOntologyOverrides {
  entity_types?: Record<string, OrgEntryOverride>;
  relation_types?: Record<string, OrgEntryOverride>;
  terms?: Record<string, OrgEntryOverride>;
  decision_templates?: Record<string, OrgEntryOverride>;
  data_boundary?: Record<string, OrgBoundaryOverride>;
}

export type LayerRef = 'core' | PackId | 'org';

export type ComposedEntry<T> = T & {
  /** Layers that declared this entry, in composition order. */
  source_layers: LayerRef[];
  /** True when an organization override changed at least one field. */
  org_overridden: boolean;
};

export interface EffectiveBoundary {
  scope: 'core' | PackId;
  guard_ids: GuardId[];
  blocked_tiers: DataClassificationTier[];
  /** Absent for the core scope, which allows nothing on its own. */
  allowed_tiers?: DataClassificationTier[];
}

export interface ComposedOntology {
  layer_order: LayerRef[];
  entity_types: Array<ComposedEntry<CoreEntityTypeDecl>>;
  relation_types: Array<ComposedEntry<PackRelationTypeDecl>>;
  terms: Array<ComposedEntry<PackTermDecl>>;
  decision_templates: Array<ComposedEntry<PackDecisionTemplateDecl>>;
  data_boundaries: EffectiveBoundary[];
}

/**
 * A place where an organization customization met a changed or removed upstream entry.
 * The organization value is always kept (P7); this tells a human where to look.
 */
export interface OrgOverrideConflict {
  kind: 'upstream_changed' | 'target_removed';
  entry_kind: EntryKind;
  key: string;
  field?: string;
  based_on?: string;
  upstream?: string;
  org_value?: string;
  resolution: 'org_value_kept' | 'override_retained_unapplied';
}

export type ComposeResult =
  | { ok: true; ontology: ComposedOntology; conflicts: OrgOverrideConflict[]; errors: [] }
  | { ok: false; conflicts: OrgOverrideConflict[]; errors: PackContractIssue[] };

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function sortedUnique<T extends string>(values: Iterable<T>): T[] {
  return [...new Set(values)].sort();
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function ownEntries<V>(record: Record<string, V> | undefined): Array<[string, V]> {
  if (!record) return [];
  return Object.keys(record)
    .filter((key) => Object.prototype.hasOwnProperty.call(record, key))
    .sort(compareKeys)
    .map((key) => [key, record[key] as V]);
}

/**
 * Composes Core → installed packs → organization overrides into one ontology.
 *
 * - Deterministic: packs are applied in pack_id order and every output list is sorted,
 *   so input order never changes the result. Inputs are not mutated.
 * - A pack may add entries but may not redefine a core entry, and two packs may not
 *   define the same key differently. Identical declarations are merged.
 * - P6: an organization override can only strengthen a boundary. Dropping an inherited
 *   guard or blocked tier, or widening allowed tiers, is rejected.
 * - P7: organization customizations survive pack updates. Where the upstream entry has
 *   changed since the organization customized it, or has been removed, the result lists
 *   a structured conflict and keeps the organization value.
 */
export function composeOntologyLayers(
  coreLayer: CoreOntologyLayer,
  installedPacks: readonly InstalledPackLayer[],
  orgOverrides: OrgOntologyOverrides = {},
): ComposeResult {
  const errors: PackContractIssue[] = [];
  const conflicts: OrgOverrideConflict[] = [];

  const packs = [...installedPacks].sort((a, b) => compareKeys(a.pack_id, b.pack_id));
  const seenPackIds = new Set<string>();
  for (const pack of packs) {
    if (seenPackIds.has(pack.pack_id)) {
      errors.push({ code: 'ERR_DUPLICATE_ID', path: `/installed_packs/${pack.pack_id}`, message: `pack "${pack.pack_id}" is installed twice` });
    }
    seenPackIds.add(pack.pack_id);
  }

  const layerOrder: LayerRef[] = ['core', ...packs.map((pack) => pack.pack_id), 'org'];

  const composeKind = <K extends EntryKind>(kind: K) => {
    const keyField = ENTRY_KINDS[kind];
    const merged = new Map<string, { entry: Record<string, unknown>; sources: LayerRef[]; overridden: boolean }>();

    for (const entry of coreLayer[kind] as unknown as Array<Record<string, unknown>>) {
      const key = String(entry[keyField]);
      merged.set(key, { entry: { ...entry }, sources: ['core'], overridden: false });
    }

    for (const pack of packs) {
      for (const entry of pack.ontology[kind] as unknown as Array<Record<string, unknown>>) {
        const key = String(entry[keyField]);
        const existing = merged.get(key);
        if (!existing) {
          merged.set(key, { entry: { ...entry }, sources: [pack.pack_id], overridden: false });
          continue;
        }
        if (canonical(existing.entry) === canonical(entry)) {
          existing.sources.push(pack.pack_id);
          continue;
        }
        const fromCore = existing.sources.includes('core');
        errors.push({
          code: fromCore ? 'ERR_PACK_REDEFINES_CORE' : 'ERR_LAYER_KEY_COLLISION',
          path: `/${pack.pack_id}/ontology/${kind}/${key}`,
          message: fromCore
            ? `pack "${pack.pack_id}" redefines core ${kind} entry "${key}"`
            : `pack "${pack.pack_id}" defines ${kind} entry "${key}" differently from ${existing.sources.join(', ')}`,
        });
      }
    }

    for (const [key, override] of ownEntries(orgOverrides[kind])) {
      const target = merged.get(key);
      if (!target) {
        conflicts.push({ kind: 'target_removed', entry_kind: kind, key, resolution: 'override_retained_unapplied' });
        continue;
      }
      for (const field of OVERRIDABLE_FIELDS[kind]) {
        const orgValue = (override as Record<string, unknown>)[field];
        if (typeof orgValue !== 'string') continue;
        const upstream = target.entry[field];
        const basedOn = override.based_on?.[field as keyof NonNullable<OrgEntryOverride['based_on']>];
        if (basedOn !== undefined && typeof upstream === 'string' && basedOn !== upstream) {
          conflicts.push({
            kind: 'upstream_changed',
            entry_kind: kind,
            key,
            field,
            based_on: basedOn,
            upstream,
            org_value: orgValue,
            resolution: 'org_value_kept',
          });
        }
        target.entry[field] = orgValue;
        target.overridden = true;
      }
      if (target.overridden && !target.sources.includes('org')) target.sources.push('org');
    }

    return [...merged.keys()].sort(compareKeys).map((key) => {
      const item = merged.get(key)!;
      return { ...item.entry, source_layers: item.sources, org_overridden: item.overridden };
    });
  };

  const entityTypes = composeKind('entity_types') as unknown as ComposedOntology['entity_types'];
  const relationTypes = composeKind('relation_types') as unknown as ComposedOntology['relation_types'];
  const terms = composeKind('terms') as unknown as ComposedOntology['terms'];
  const decisionTemplates = composeKind('decision_templates') as unknown as ComposedOntology['decision_templates'];

  const boundaryOverrides = orgOverrides.data_boundary ?? {};
  for (const [scope] of ownEntries(boundaryOverrides)) {
    if (scope !== 'core' && !seenPackIds.has(scope)) {
      errors.push({ code: 'ERR_OVERRIDE_UNKNOWN_PACK', path: `/org/data_boundary/${scope}`, message: `"${scope}" is not an installed pack` });
    }
  }

  const resolveBoundary = (
    scope: 'core' | PackId,
    inheritedGuards: readonly GuardId[],
    inheritedBlocked: readonly DataClassificationTier[],
    inheritedAllowed: readonly DataClassificationTier[] | undefined,
  ): EffectiveBoundary => {
    const override = Object.prototype.hasOwnProperty.call(boundaryOverrides, scope) ? boundaryOverrides[scope] : undefined;
    const path = `/org/data_boundary/${scope}`;
    if (override?.guard_ids) {
      for (const guard of sortedUnique(inheritedGuards)) {
        if (!override.guard_ids.includes(guard)) {
          errors.push({ code: 'ERR_P6_GUARD_RELAXATION', path: `${path}/guard_ids`, message: `guard "${guard}" cannot be removed by an organization override` });
        }
      }
    }
    if (override?.blocked_tiers) {
      for (const tier of sortedUnique(inheritedBlocked)) {
        if (!override.blocked_tiers.includes(tier)) {
          errors.push({ code: 'ERR_P6_TIER_RELAXATION', path: `${path}/blocked_tiers`, message: `blocked tier "${tier}" cannot be unblocked by an organization override` });
        }
      }
    }
    if (override?.allowed_tiers) {
      const ceiling = inheritedAllowed ?? [];
      for (const tier of sortedUnique(override.allowed_tiers)) {
        if (!ceiling.includes(tier)) {
          errors.push({ code: 'ERR_P6_TIER_RELAXATION', path: `${path}/allowed_tiers`, message: `tier "${tier}" cannot be newly allowed by an organization override` });
        }
      }
    }

    const guards = sortedUnique([...inheritedGuards, ...(override?.guard_ids ?? [])]);
    const blocked = sortedUnique([...inheritedBlocked, ...(override?.blocked_tiers ?? [])]);
    const result: EffectiveBoundary = { scope, guard_ids: guards, blocked_tiers: blocked };
    if (inheritedAllowed !== undefined) {
      const allowed = (override?.allowed_tiers ?? inheritedAllowed).filter((tier) => inheritedAllowed.includes(tier));
      result.allowed_tiers = sortedUnique(allowed).filter((tier) => !blocked.includes(tier));
    }
    return result;
  };

  const coreBoundary = resolveBoundary('core', coreLayer.guard_ids, coreLayer.blocked_tiers, undefined);
  const boundaries: EffectiveBoundary[] = [coreBoundary];
  for (const pack of packs) {
    boundaries.push(
      resolveBoundary(
        pack.pack_id,
        [...coreBoundary.guard_ids, ...pack.data_boundary.guard_ids],
        [...coreBoundary.blocked_tiers, ...pack.data_boundary.blocked_tiers],
        pack.data_boundary.allowed_tiers,
      ),
    );
  }

  if (errors.length > 0) return { ok: false, conflicts, errors };
  return {
    ok: true,
    ontology: {
      layer_order: layerOrder,
      entity_types: entityTypes,
      relation_types: relationTypes,
      terms,
      decision_templates: decisionTemplates,
      data_boundaries: boundaries,
    },
    conflicts,
    errors: [],
  };
}
