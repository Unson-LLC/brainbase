import type {
  DataClassificationTier,
  PackContractErrorCode,
  PackContractIssue,
  PackManifestV1,
  ValidationResult,
} from './types.js';

export const CORE_AUTH_ROLES = ['ceo', 'gm', 'member'] as const;
export const QUESTION_OWNER_ROLES = ['ceo', 'gm'] as const;
export const VISIBILITY_SCOPES = ['private', 'project', 'organization'] as const;
export const PACK_AVAILABILITIES = ['available', 'coming_soon'] as const;
export const MODULE_APPROVAL_STATUSES = ['approved', 'unapproved_disabled'] as const;
export const DATA_CLASSIFICATION_TIERS = [
  'public',
  'internal',
  'H0',
  'H1',
  'H2',
  'welfare_sensitive',
  'pii',
  'unknown',
] as const;
/** Tiers that a pack may never list as allowed: H2 is permanently out of scope, unknown is fail-closed. */
export const NEVER_ALLOWED_TIERS: readonly DataClassificationTier[] = ['H2', 'unknown'];
export const DEPLOYMENT_ENV_KINDS = [
  'unson_prod',
  'unson_staging',
  'medical_demo_h0',
  'medical_poc_h0',
  'customer_prod',
] as const;
export const COMPONENT_IDS = ['field-ops-core', 'dev-ux-workbench', 'dev-atlas', 'dev-factory-bridge'] as const;
export const AI_ROUTE_ALLOWLIST_IDS = [
  'ai_route:medical_demo_bedrock_jp_only',
  'ai_route:medical_poc_4_commercial_paths',
  'ai_route:jp_zero_retention_commercial',
  'ai_route:unson_standard_paid_only',
] as const;

const SLUG = '[a-z0-9][a-z0-9-]*';
export const PACK_ID_PATTERN = new RegExp(`^pack:${SLUG}$`);
export const MODULE_ID_PATTERN = new RegExp(`^${SLUG}:${SLUG}$`);
export const ADAPTER_ID_PATTERN = new RegExp(`^adapter:${SLUG}$`);
export const GUARD_ID_PATTERN = new RegExp(`^guard:[a-z0-9][a-z0-9_.-]*$`);
const LOCAL_KEY_PATTERN = /^[a-z0-9][a-z0-9_.:-]*$/;

const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
const SEMVER_COMPARATOR_PATTERN =
  /^(?:\^|~|>=|<=|>|<|=)?(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*|x|X|\*)){0,2}(?:-[0-9A-Za-z.-]+)?$/;

/**
 * D-114: words that mark a billing, pricing, or seat-count field. A key is split into
 * snake_case / camelCase tokens and rejected when any token is listed here.
 */
export const BILLING_KEY_TOKENS: readonly string[] = [
  'price',
  'prices',
  'pricing',
  'billing',
  'billable',
  'bill',
  'seat',
  'seats',
  'fee',
  'fees',
  'subscription',
  'subscriptions',
  'invoice',
  'invoices',
  'tariff',
];

/**
 * Overclaim phrases. Text is compared after NFKC normalization and whitespace removal,
 * so full-width digits and spaces do not slip through.
 */
export const FORBIDDEN_CLAIM_PHRASES: readonly string[] = [
  '完全に防ぐ',
  '完全に防ぎ',
  '完全に防止',
  '完全防止',
  '100%防ぐ',
  '100%防ぎ',
  '100%防止',
  '100%安全',
  '絶対安全',
  '絶対に安全',
  '絶対に防ぐ',
  '漏洩ゼロを保証',
  '漏えいゼロを保証',
  '漏洩ゼロ保証',
  '漏えいゼロ保証',
  '漏洩しないことを保証',
  'リスクゼロ',
];

const TOP_LEVEL_KEYS = [
  'schema_version',
  'pack_id',
  'version',
  'availability_status',
  'display_name_ja',
  'summary_ja',
  'core_range',
  'ontology',
  'display_roles',
  'modules',
  'bot_templates',
  'company_questions',
  'data_boundary',
  'eval_gate',
] as const;

type Json = unknown;

class Collector {
  readonly issues: PackContractIssue[] = [];
  add(code: PackContractErrorCode, path: string, message: string): void {
    this.issues.push({ code, path, message });
  }
}

function isRecord(value: Json): value is Record<string, Json> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own(obj: Record<string, Json>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function keyTokens(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

/** True when the key names a billing, pricing, or seat field (D-114). */
export function isBillingKey(key: string): boolean {
  return keyTokens(key).some((token) => BILLING_KEY_TOKENS.includes(token));
}

function normalizeClaimText(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, '');
}

/** Returns the forbidden overclaim phrases found in the text. */
export function findForbiddenClaims(text: string): string[] {
  const normalized = normalizeClaimText(text);
  return FORBIDDEN_CLAIM_PHRASES.filter((phrase) => normalized.includes(normalizeClaimText(phrase)));
}

function isAiAutoPromotionKey(key: string): boolean {
  return keyTokens(key).join('_') === 'ai_auto_promotion_allowed';
}

/**
 * Walks the whole manifest once for checks that apply everywhere:
 * D-114 billing keys, overclaims in Japanese text, and AI auto-promotion flags.
 */
function scanDeep(value: Json, path: string, out: Collector, seen: Set<object>, inJaText: boolean): void {
  if (typeof value === 'string') {
    if (inJaText) {
      for (const phrase of findForbiddenClaims(value)) {
        out.add('ERR_FORBIDDEN_CLAIM', path, `text contains the overclaim "${phrase}"`);
      }
    }
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  if (seen.has(value)) {
    out.add('ERR_INVALID_TYPE', path, 'manifest must not contain cycles');
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanDeep(item, `${path}/${index}`, out, seen, inJaText));
    return;
  }
  for (const key of Object.keys(value)) {
    const childPath = `${path}/${key}`;
    if (isBillingKey(key)) {
      out.add('ERR_D114_BILLING_FIELD', childPath, `billing, pricing, or seat field "${key}" is not allowed in a pack manifest`);
    }
    const child = (value as Record<string, Json>)[key];
    if (isAiAutoPromotionKey(key) && child !== false) {
      out.add('ERR_SEED_PROMOTION_FORBIDDEN', childPath, 'AI auto-promotion must not be enabled');
    }
    const childIsJa = inJaText || key.endsWith('_ja');
    scanDeep(child, childPath, out, seen, childIsJa);
  }
}

function requireString(obj: Record<string, Json>, key: string, path: string, out: Collector, opts: { nonEmpty?: boolean } = {}): string | undefined {
  if (!own(obj, key) || obj[key] === undefined) {
    out.add('ERR_REQUIRED_FIELD', `${path}/${key}`, `"${key}" is required`);
    return undefined;
  }
  const value = obj[key];
  if (typeof value !== 'string') {
    out.add('ERR_INVALID_TYPE', `${path}/${key}`, `"${key}" must be a string`);
    return undefined;
  }
  if (opts.nonEmpty !== false && value.trim().length === 0) {
    out.add('ERR_REQUIRED_FIELD', `${path}/${key}`, `"${key}" must not be empty`);
    return undefined;
  }
  return value;
}

function requireBoolean(obj: Record<string, Json>, key: string, path: string, out: Collector): boolean | undefined {
  if (!own(obj, key) || obj[key] === undefined) {
    out.add('ERR_REQUIRED_FIELD', `${path}/${key}`, `"${key}" is required`);
    return undefined;
  }
  if (typeof obj[key] !== 'boolean') {
    out.add('ERR_INVALID_TYPE', `${path}/${key}`, `"${key}" must be a boolean`);
    return undefined;
  }
  return obj[key] as boolean;
}

function requireArray(obj: Record<string, Json>, key: string, path: string, out: Collector): Json[] | undefined {
  if (!own(obj, key) || obj[key] === undefined) {
    out.add('ERR_REQUIRED_FIELD', `${path}/${key}`, `"${key}" is required`);
    return undefined;
  }
  if (!Array.isArray(obj[key])) {
    out.add('ERR_INVALID_TYPE', `${path}/${key}`, `"${key}" must be an array`);
    return undefined;
  }
  return obj[key] as Json[];
}

function requireRecord(obj: Record<string, Json>, key: string, path: string, out: Collector): Record<string, Json> | undefined {
  if (!own(obj, key) || obj[key] === undefined) {
    out.add('ERR_REQUIRED_FIELD', `${path}/${key}`, `"${key}" is required`);
    return undefined;
  }
  if (!isRecord(obj[key])) {
    out.add('ERR_INVALID_TYPE', `${path}/${key}`, `"${key}" must be an object`);
    return undefined;
  }
  return obj[key] as Record<string, Json>;
}

function requireEnum<T extends string>(obj: Record<string, Json>, key: string, allowed: readonly T[], path: string, out: Collector): T | undefined {
  const value = requireString(obj, key, path, out);
  if (value === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(value)) {
    out.add('ERR_INVALID_VALUE', `${path}/${key}`, `"${key}" must be one of ${allowed.join(', ')}`);
    return undefined;
  }
  return value as T;
}

function requireMatch(obj: Record<string, Json>, key: string, pattern: RegExp, path: string, out: Collector, what: string): string | undefined {
  const value = requireString(obj, key, path, out);
  if (value === undefined) return undefined;
  if (!pattern.test(value)) {
    out.add('ERR_INVALID_ID', `${path}/${key}`, `"${value}" is not a valid ${what}`);
    return undefined;
  }
  return value;
}

function eachRecord(items: Json[] | undefined, path: string, out: Collector, fn: (item: Record<string, Json>, itemPath: string) => void): void {
  if (!items) return;
  items.forEach((item, index) => {
    const itemPath = `${path}/${index}`;
    if (!isRecord(item)) {
      out.add('ERR_INVALID_TYPE', itemPath, 'item must be an object');
      return;
    }
    fn(item, itemPath);
  });
}

function stringArray(obj: Record<string, Json>, key: string, path: string, out: Collector): string[] | undefined {
  const items = requireArray(obj, key, path, out);
  if (!items) return undefined;
  const result: string[] = [];
  items.forEach((item, index) => {
    if (typeof item !== 'string' || item.trim().length === 0) {
      out.add('ERR_INVALID_TYPE', `${path}/${key}/${index}`, 'item must be a non-empty string');
    } else {
      result.push(item);
    }
  });
  return result;
}

function checkUnique(ids: Array<{ id: string; path: string }>, out: Collector, what: string): void {
  const seen = new Set<string>();
  for (const { id, path } of ids) {
    if (seen.has(id)) out.add('ERR_DUPLICATE_ID', path, `duplicate ${what} "${id}"`);
    seen.add(id);
  }
}

/** True when the string is a SemVer 2.0.0 version. */
export function isSemVer(value: string): boolean {
  return SEMVER_PATTERN.test(value);
}

/** True when the string is a SemVer range made of comparators, `||`, and hyphen ranges. */
export function isSemVerRange(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  return trimmed.split('||').every((alternative) => {
    const part = alternative.trim();
    if (part.length === 0) return false;
    const hyphen = part.split(/\s+-\s+/);
    if (hyphen.length === 2) return hyphen.every((side) => SEMVER_COMPARATOR_PATTERN.test(side) && !/^[\^~<>=]/.test(side));
    if (hyphen.length > 2) return false;
    if (part === '*' || part === 'x') return true;
    return part.split(/\s+/).every((comparator) => SEMVER_COMPARATOR_PATTERN.test(comparator));
  });
}

function validateQuestions(items: Json[] | undefined, path: string, out: Collector, ids: Array<{ id: string; path: string }>): void {
  eachRecord(items, path, out, (question, questionPath) => {
    const id = requireMatch(question, 'question_id', LOCAL_KEY_PATTERN, questionPath, out, 'question id');
    if (id) ids.push({ id, path: `${questionPath}/question_id` });
    requireString(question, 'prompt_ja', questionPath, out);
    requireBoolean(question, 'required_before_activate', questionPath, out);
    if (!own(question, 'owner_role') || question.owner_role === undefined) {
      out.add('ERR_REQUIRED_FIELD', `${questionPath}/owner_role`, '"owner_role" is required');
    } else if (typeof question.owner_role !== 'string' || !(QUESTION_OWNER_ROLES as readonly string[]).includes(question.owner_role)) {
      out.add('ERR_FORBIDDEN_QUESTION_OWNER', `${questionPath}/owner_role`, 'question owner must be "ceo" or "gm"');
    }
    if (own(question, 'ai_draft_hint_ja') && question.ai_draft_hint_ja !== undefined && typeof question.ai_draft_hint_ja !== 'string') {
      out.add('ERR_INVALID_TYPE', `${questionPath}/ai_draft_hint_ja`, '"ai_draft_hint_ja" must be a string');
    }
  });
}

function validateOntology(ontology: Record<string, Json>, packId: string | undefined, path: string, out: Collector): void {
  const entityIds: Array<{ id: string; path: string }> = [];
  eachRecord(requireArray(ontology, 'entity_types', path, out), `${path}/entity_types`, out, (item, itemPath) => {
    const key = requireString(item, 'type_key', itemPath, out);
    if (key !== undefined) {
      const local = packId ? key.slice(packId.length + 1) : '';
      if (!packId || !key.startsWith(`${packId}:`) || !LOCAL_KEY_PATTERN.test(local)) {
        out.add('ERR_INVALID_ID', `${itemPath}/type_key`, `entity type key must be "<pack_id>:<name>"`);
      } else {
        entityIds.push({ id: key, path: `${itemPath}/type_key` });
      }
    }
    requireEnum(item, 'storage_kind', ['graph_entity', 'projected_resource'] as const, itemPath, out);
    requireString(item, 'label_ja', itemPath, out);
  });
  checkUnique(entityIds, out, 'entity type');

  const relationIds: Array<{ id: string; path: string }> = [];
  eachRecord(requireArray(ontology, 'relation_types', path, out), `${path}/relation_types`, out, (item, itemPath) => {
    const key = requireMatch(item, 'type_key', LOCAL_KEY_PATTERN, itemPath, out, 'relation type key');
    if (key) relationIds.push({ id: key, path: `${itemPath}/type_key` });
    requireString(item, 'label_ja', itemPath, out);
  });
  checkUnique(relationIds, out, 'relation type');

  const termIds: Array<{ id: string; path: string }> = [];
  eachRecord(requireArray(ontology, 'terms', path, out), `${path}/terms`, out, (item, itemPath) => {
    const key = requireMatch(item, 'term_key', LOCAL_KEY_PATTERN, itemPath, out, 'term key');
    if (key) termIds.push({ id: key, path: `${itemPath}/term_key` });
    requireString(item, 'label_ja', itemPath, out);
    requireString(item, 'definition_ja', itemPath, out);
  });
  checkUnique(termIds, out, 'term');

  const templateIds: Array<{ id: string; path: string }> = [];
  eachRecord(requireArray(ontology, 'decision_templates', path, out), `${path}/decision_templates`, out, (item, itemPath) => {
    const id = requireMatch(item, 'template_id', LOCAL_KEY_PATTERN, itemPath, out, 'template id');
    if (id) templateIds.push({ id, path: `${itemPath}/template_id` });
    requireString(item, 'title_ja', itemPath, out);
    requireString(item, 'template_ref', itemPath, out);
  });
  checkUnique(templateIds, out, 'decision template');

  const seedIds: Array<{ id: string; path: string }> = [];
  eachRecord(requireArray(ontology, 'seeds', path, out), `${path}/seeds`, out, (seed, seedPath) => {
    const id = requireMatch(seed, 'seed_id', LOCAL_KEY_PATTERN, seedPath, out, 'seed id');
    if (id) seedIds.push({ id, path: `${seedPath}/seed_id` });
    requireEnum(seed, 'entity_type', ['decision', 'model', 'constraint', 'glossary'] as const, seedPath, out);
    requireEnum(seed, 'target_project_slot', ['executive_isolated', 'pack_default'] as const, seedPath, out);
    requireString(seed, 'content_ref', seedPath, out);
    if (seed.initial_proposal_status !== 'candidate') {
      out.add('ERR_SEED_PROMOTION_FORBIDDEN', `${seedPath}/initial_proposal_status`, 'seeds must enter as "candidate"');
    }
    if (seed.requires_human_approval !== true) {
      out.add('ERR_SEED_PROMOTION_FORBIDDEN', `${seedPath}/requires_human_approval`, 'seeds must require human approval');
    }
  });
  checkUnique(seedIds, out, 'seed');
}

function validateTierList(boundary: Record<string, Json>, key: string, path: string, out: Collector): DataClassificationTier[] {
  const items = requireArray(boundary, key, path, out);
  const result: DataClassificationTier[] = [];
  items?.forEach((item, index) => {
    if (typeof item !== 'string' || !(DATA_CLASSIFICATION_TIERS as readonly string[]).includes(item)) {
      out.add('ERR_INVALID_VALUE', `${path}/${key}/${index}`, 'unknown data classification tier');
    } else {
      result.push(item as DataClassificationTier);
    }
  });
  return result;
}

function validateDataBoundary(boundary: Record<string, Json>, path: string, out: Collector): void {
  const allowed = validateTierList(boundary, 'allowed_tiers', path, out);
  const blocked = validateTierList(boundary, 'blocked_tiers', path, out);
  allowed.forEach((tier) => {
    if (blocked.includes(tier)) {
      out.add('ERR_TIER_CONFLICT', `${path}/allowed_tiers`, `tier "${tier}" is both allowed and blocked`);
    }
    if (NEVER_ALLOWED_TIERS.includes(tier)) {
      out.add('ERR_TIER_NOT_ALLOWABLE', `${path}/allowed_tiers`, `tier "${tier}" can never be allowed`);
    }
  });

  const guards = requireArray(boundary, 'guard_ids', path, out);
  guards?.forEach((guard, index) => {
    if (typeof guard !== 'string' || !GUARD_ID_PATTERN.test(guard)) {
      out.add('ERR_INVALID_ID', `${path}/guard_ids/${index}`, 'guard id must be "guard:<name>"');
    }
  });

  const routes = requireRecord(boundary, 'ai_route_allowlist_by_env', path, out);
  if (routes) {
    for (const env of Object.keys(routes)) {
      if (!(DEPLOYMENT_ENV_KINDS as readonly string[]).includes(env)) {
        out.add('ERR_INVALID_VALUE', `${path}/ai_route_allowlist_by_env/${env}`, `unknown deployment environment "${env}"`);
      }
      const route = routes[env];
      if (typeof route !== 'string' || !(AI_ROUTE_ALLOWLIST_IDS as readonly string[]).includes(route)) {
        out.add('ERR_INVALID_VALUE', `${path}/ai_route_allowlist_by_env/${env}`, 'unknown AI route allowlist id');
      }
    }
  }

  if (!own(boundary, 'limitation_notice_ja') || boundary.limitation_notice_ja === undefined) {
    out.add('ERR_REQUIRED_FIELD', `${path}/limitation_notice_ja`, '"limitation_notice_ja" is required');
  } else if (typeof boundary.limitation_notice_ja !== 'string') {
    out.add('ERR_INVALID_TYPE', `${path}/limitation_notice_ja`, '"limitation_notice_ja" must be a string');
  } else if (boundary.limitation_notice_ja.trim().length === 0) {
    out.add('ERR_EMPTY_LIMITATION_NOTICE', `${path}/limitation_notice_ja`, '"limitation_notice_ja" must state the limits of the checks');
  }
}

function validateModules(
  modules: Json[] | undefined,
  packId: string | undefined,
  path: string,
  out: Collector,
  questionIds: Array<{ id: string; path: string }>,
): Set<string> {
  const moduleIds: Array<{ id: string; path: string }> = [];
  eachRecord(modules, path, out, (mod, modPath) => {
    const id = requireMatch(mod, 'module_id', MODULE_ID_PATTERN, modPath, out, 'module id');
    if (id) {
      moduleIds.push({ id, path: `${modPath}/module_id` });
      const packSlug = packId?.slice('pack:'.length);
      if (packSlug && id.split(':')[0] !== packSlug) {
        out.add('ERR_INVALID_ID', `${modPath}/module_id`, `module id must start with the pack name "${packSlug}:"`);
      }
    }
    requireString(mod, 'label_ja', modPath, out);
    const approval = requireEnum(mod, 'approval_status', MODULE_APPROVAL_STATUSES, modPath, out);
    const defaultOn = requireBoolean(mod, 'default_enabled_on_install', modPath, out);
    if (approval === 'unapproved_disabled' && defaultOn === true) {
      out.add('ERR_MODULE_UNAPPROVED_DEFAULT_ON', `${modPath}/default_enabled_on_install`, 'an unapproved module cannot be enabled on install');
    }
    stringArray(mod, 'allowed_workflows', modPath, out);
    stringArray(mod, 'ai_capability_ids', modPath, out);

    const componentIds: Array<{ id: string; path: string }> = [];
    eachRecord(requireArray(mod, 'required_components', modPath, out), `${modPath}/required_components`, out, (component, componentPath) => {
      const componentId = requireEnum(component, 'component_id', COMPONENT_IDS, componentPath, out);
      if (componentId) componentIds.push({ id: componentId, path: `${componentPath}/component_id` });
      stringArray(component, 'enabled_modes', componentPath, out);
      const labels = requireRecord(component, 'label_overrides_ja', componentPath, out);
      if (labels) {
        for (const [key, value] of Object.entries(labels)) {
          if (typeof value !== 'string') out.add('ERR_INVALID_TYPE', `${componentPath}/label_overrides_ja/${key}`, 'label must be a string');
        }
      }
    });
    checkUnique(componentIds, out, 'required component');

    eachRecord(requireArray(mod, 'optional_adapters', modPath, out), `${modPath}/optional_adapters`, out, (adapter, adapterPath) => {
      requireMatch(adapter, 'adapter_id', ADAPTER_ID_PATTERN, adapterPath, out, 'adapter id');
      const range = requireString(adapter, 'version_range', adapterPath, out);
      if (range !== undefined && !isSemVerRange(range)) {
        out.add('ERR_INVALID_SEMVER_RANGE', `${adapterPath}/version_range`, `"${range}" is not a SemVer range`);
      }
      if (own(adapter, 'app_slot_mount') && adapter.app_slot_mount !== undefined) {
        if (!isRecord(adapter.app_slot_mount)) {
          out.add('ERR_INVALID_TYPE', `${adapterPath}/app_slot_mount`, '"app_slot_mount" must be an object');
        } else {
          requireString(adapter.app_slot_mount, 'slot_id', `${adapterPath}/app_slot_mount`, out);
          requireString(adapter.app_slot_mount, 'embed_path', `${adapterPath}/app_slot_mount`, out);
        }
      }
    });

    validateQuestions(requireArray(mod, 'module_questions', modPath, out), `${modPath}/module_questions`, out, questionIds);
  });
  checkUnique(moduleIds, out, 'module');
  return new Set(moduleIds.map((entry) => entry.id));
}

/**
 * Validates an untrusted value as a pack_manifest.v1 document.
 *
 * Fail-closed: unknown top-level fields, billing fields anywhere (D-114), overclaims,
 * seeds that skip human approval, and question owners outside ceo/gm are all rejected.
 * Every problem is reported, not just the first.
 */
export function validatePackManifestV1(input: unknown): ValidationResult<PackManifestV1> {
  const out = new Collector();
  if (!isRecord(input)) {
    out.add('ERR_NOT_OBJECT', '', 'manifest must be a JSON object');
    return { ok: false, errors: out.issues };
  }

  scanDeep(input, '', out, new Set(), false);

  for (const key of Object.keys(input)) {
    if (!(TOP_LEVEL_KEYS as readonly string[]).includes(key) && !isBillingKey(key)) {
      out.add('ERR_UNKNOWN_FIELD', `/${key}`, `unknown field "${key}"`);
    }
  }

  if (input.schema_version !== 'pack_manifest.v1') {
    out.add('ERR_SCHEMA_VERSION', '/schema_version', 'schema_version must be "pack_manifest.v1"');
  }
  const packId = requireMatch(input, 'pack_id', PACK_ID_PATTERN, '', out, 'pack id');
  const version = requireString(input, 'version', '', out);
  if (version !== undefined && !isSemVer(version)) {
    out.add('ERR_INVALID_SEMVER', '/version', `"${version}" is not a SemVer version`);
  }
  requireEnum(input, 'availability_status', PACK_AVAILABILITIES, '', out);
  requireString(input, 'display_name_ja', '', out);
  requireString(input, 'summary_ja', '', out);
  const coreRange = requireString(input, 'core_range', '', out);
  if (coreRange !== undefined && !isSemVerRange(coreRange)) {
    out.add('ERR_INVALID_SEMVER_RANGE', '/core_range', `"${coreRange}" is not a SemVer range`);
  }

  const ontology = requireRecord(input, 'ontology', '', out);
  if (ontology) validateOntology(ontology, packId, '/ontology', out);

  const questionIds: Array<{ id: string; path: string }> = [];
  const moduleIds = validateModules(requireArray(input, 'modules', '', out), packId, '/modules', out, questionIds);

  eachRecord(requireArray(input, 'display_roles', '', out), '/display_roles', out, (role, rolePath) => {
    requireMatch(role, 'role_key', LOCAL_KEY_PATTERN, rolePath, out, 'role key');
    requireString(role, 'label_ja', rolePath, out);
    const refs = stringArray(role, 'priority_module_ids', rolePath, out);
    refs?.forEach((ref, index) => {
      if (!moduleIds.has(ref)) out.add('ERR_UNKNOWN_REFERENCE', `${rolePath}/priority_module_ids/${index}`, `unknown module "${ref}"`);
    });
    if (own(role, 'role_key') && typeof role.role_key === 'string' && (CORE_AUTH_ROLES as readonly string[]).includes(role.role_key)) {
      out.add('ERR_INVALID_ID', `${rolePath}/role_key`, 'display roles must not reuse authorization role names');
    }
  });

  eachRecord(requireArray(input, 'bot_templates', '', out), '/bot_templates', out, (template, templatePath) => {
    requireMatch(template, 'template_id', LOCAL_KEY_PATTERN, templatePath, out, 'template id');
    const ref = requireString(template, 'module_id', templatePath, out);
    if (ref !== undefined && !moduleIds.has(ref)) {
      out.add('ERR_UNKNOWN_REFERENCE', `${templatePath}/module_id`, `unknown module "${ref}"`);
    }
    requireString(template, 'soul_template_ref', templatePath, out);
    stringArray(template, 'skill_refs', templatePath, out);
    stringArray(template, 'human_approval_required_actions', templatePath, out);
  });

  validateQuestions(requireArray(input, 'company_questions', '', out), '/company_questions', out, questionIds);
  checkUnique(questionIds, out, 'question');

  const boundary = requireRecord(input, 'data_boundary', '', out);
  if (boundary) validateDataBoundary(boundary, '/data_boundary', out);

  const evalGate = requireRecord(input, 'eval_gate', '', out);
  if (evalGate) {
    requireString(evalGate, 'synthetic_cases_ref', '/eval_gate', out);
    requireString(evalGate, 'negative_guard_cases_ref', '/eval_gate', out);
    if (own(evalGate, 'non_clinical_integration_only') && evalGate.non_clinical_integration_only !== undefined && typeof evalGate.non_clinical_integration_only !== 'boolean') {
      out.add('ERR_INVALID_TYPE', '/eval_gate/non_clinical_integration_only', 'must be a boolean');
    }
  }

  if (out.issues.length > 0) return { ok: false, errors: out.issues };
  return { ok: true, value: input as unknown as PackManifestV1, errors: [] };
}
