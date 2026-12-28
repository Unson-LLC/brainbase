/**
 * Domain pack boundary contract (pack_manifest.v1).
 *
 * A domain pack is pure declarative data: ontology additions, module declarations,
 * template references, and data-boundary guards. It carries no executable code and
 * no billing, pricing, or seat fields.
 */

/** Authorization roles. Only these three exist; do not add industry roles here. */
export type CoreAuthRole = 'ceo' | 'gm' | 'member';

/** Visibility is decided only by placement, never by role. */
export type VisibilityScope = 'private' | 'project' | 'organization';

export type PackAvailability = 'available' | 'coming_soon';

export type ModuleApprovalStatus = 'approved' | 'unapproved_disabled';

export type DataClassificationTier =
  | 'public'
  | 'internal'
  | 'H0'
  | 'H1'
  | 'H2'
  | 'welfare_sensitive'
  | 'pii'
  | 'unknown';

export type DeploymentEnvKind =
  | 'unson_prod'
  | 'unson_staging'
  | 'medical_demo_h0'
  | 'medical_poc_h0'
  | 'customer_prod';

export type PackId = `pack:${string}`;
export type ModuleId = `${string}:${string}`;
export type ComponentId = 'field-ops-core' | 'dev-ux-workbench' | 'dev-atlas' | 'dev-factory-bridge';
export type AdapterId = `adapter:${string}`;
export type GuardId = `guard:${string}`;

/** Fixed AI route allowlist ids. Each environment maps to exactly one; lists are never merged. */
export type AiRouteAllowlistId =
  | 'ai_route:medical_demo_bedrock_jp_only'
  | 'ai_route:medical_poc_4_commercial_paths'
  | 'ai_route:jp_zero_retention_commercial'
  | 'ai_route:unson_standard_paid_only';

export interface PackEntityTypeDecl {
  type_key: `${PackId}:${string}`;
  storage_kind: 'graph_entity' | 'projected_resource';
  label_ja: string;
}

export interface PackRelationTypeDecl {
  type_key: string;
  label_ja: string;
}

export interface PackTermDecl {
  term_key: string;
  label_ja: string;
  definition_ja: string;
}

export interface PackDecisionTemplateDecl {
  template_id: string;
  title_ja: string;
  template_ref: string;
}

export interface PackSeedDecl {
  seed_id: string;
  entity_type: 'decision' | 'model' | 'constraint' | 'glossary';
  target_project_slot: 'executive_isolated' | 'pack_default';
  /** Seeds enter the graph as candidates only. Promotion needs a human. */
  initial_proposal_status: 'candidate';
  requires_human_approval: true;
  /** Reference to static JSON/MD content. Inline code is not allowed. */
  content_ref: string;
}

export interface PackOntologyDecl {
  entity_types: PackEntityTypeDecl[];
  relation_types: PackRelationTypeDecl[];
  terms: PackTermDecl[];
  decision_templates: PackDecisionTemplateDecl[];
  seeds: PackSeedDecl[];
}

/** Display ordering profile. This is not a permission. */
export interface PackRoleDisplayProfile {
  role_key: string;
  label_ja: string;
  priority_module_ids: ModuleId[];
}

export interface PackRequiredComponent {
  component_id: ComponentId;
  enabled_modes: string[];
  label_overrides_ja: Record<string, string>;
}

export interface PackOptionalAdapter {
  adapter_id: AdapterId;
  version_range: string;
  app_slot_mount?: { slot_id: string; embed_path: string };
}

export interface PackModuleDecl {
  module_id: ModuleId;
  label_ja: string;
  approval_status: ModuleApprovalStatus;
  default_enabled_on_install: boolean;
  allowed_workflows: string[];
  required_components: PackRequiredComponent[];
  optional_adapters: PackOptionalAdapter[];
  ai_capability_ids: string[];
  module_questions: PackCompanyQuestion[];
}

export interface PackBotTemplateDecl {
  template_id: string;
  module_id: ModuleId;
  soul_template_ref: string;
  skill_refs: string[];
  human_approval_required_actions: string[];
}

export interface PackDataBoundary {
  allowed_tiers: DataClassificationTier[];
  blocked_tiers: DataClassificationTier[];
  guard_ids: GuardId[];
  ai_route_allowlist_by_env: Partial<Record<DeploymentEnvKind, AiRouteAllowlistId>>;
  /** Required. States what the machine checks cannot catch. */
  limitation_notice_ja: string;
}

export interface PackEvalGate {
  synthetic_cases_ref: string;
  negative_guard_cases_ref: string;
  non_clinical_integration_only?: boolean;
}

export interface PackManifestV1 {
  schema_version: 'pack_manifest.v1';
  pack_id: PackId;
  version: string;
  availability_status: PackAvailability;
  display_name_ja: string;
  summary_ja: string;
  core_range: string;
  ontology: PackOntologyDecl;
  display_roles: PackRoleDisplayProfile[];
  modules: PackModuleDecl[];
  bot_templates: PackBotTemplateDecl[];
  company_questions: PackCompanyQuestion[];
  data_boundary: PackDataBoundary;
  eval_gate: PackEvalGate;
}

export interface PackCompanyQuestion {
  question_id: string;
  prompt_ja: string;
  required_before_activate: boolean;
  owner_role: 'ceo' | 'gm';
  ai_draft_hint_ja?: string;
}

/** One structured contract violation. `path` is a JSON-pointer-like location. */
export interface PackContractIssue {
  code: PackContractErrorCode;
  path: string;
  message: string;
}

export type PackContractErrorCode =
  | 'ERR_NOT_OBJECT'
  | 'ERR_REQUIRED_FIELD'
  | 'ERR_UNKNOWN_FIELD'
  | 'ERR_INVALID_TYPE'
  | 'ERR_INVALID_VALUE'
  | 'ERR_SCHEMA_VERSION'
  | 'ERR_INVALID_ID'
  | 'ERR_DUPLICATE_ID'
  | 'ERR_UNKNOWN_REFERENCE'
  | 'ERR_INVALID_SEMVER'
  | 'ERR_INVALID_SEMVER_RANGE'
  | 'ERR_D114_BILLING_FIELD'
  | 'ERR_FORBIDDEN_CLAIM'
  | 'ERR_EMPTY_LIMITATION_NOTICE'
  | 'ERR_SEED_PROMOTION_FORBIDDEN'
  | 'ERR_FORBIDDEN_QUESTION_OWNER'
  | 'ERR_TIER_CONFLICT'
  | 'ERR_TIER_NOT_ALLOWABLE'
  | 'ERR_MODULE_UNAPPROVED_DEFAULT_ON'
  | 'ERR_LAYER_KEY_COLLISION'
  | 'ERR_PACK_REDEFINES_CORE'
  | 'ERR_P6_GUARD_RELAXATION'
  | 'ERR_P6_TIER_RELAXATION'
  | 'ERR_OVERRIDE_UNKNOWN_PACK';

export type ValidationResult<T> =
  | { ok: true; value: T; errors: [] }
  | { ok: false; errors: PackContractIssue[] };
