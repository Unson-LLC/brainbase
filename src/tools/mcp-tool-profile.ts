import type { Tool } from '@modelcontextprotocol/sdk/types.js';

export const MEETING_MINUTES_TOOL_NAMES = ['brainbase_list_meetings', 'brainbase_get_meeting_minutes'] as const;

export function isMeetingMinutesTool(name: string): boolean {
  return MEETING_MINUTES_TOOL_NAMES.some((toolName) => toolName === name);
}

export const BOT_MCP_TOOL_PROFILE = 'bot_mcp_v1';
export const BOT_MCP_READ_TOOL_PROFILE = 'bot_mcp_read_v1';

export const BOT_MCP_ALLOWED_TOOL_NAMES: ReadonlySet<string> = new Set([
  'brainbase_projects',
  'list_entities',
  'get_entity',
  'list_extension_types',
  'list_extension_entities',
  'search',
  'resolve_entity',
  'brainbase_knowledge_resolve',
  'brainbase_knowledge_lookup',
  'brainbase_knowledge_retrieve',
  'brainbase_knowledge_evidence_record',
  'list_tasks',
  'get_task',
  'get_task_outcome',
  'create_task',
  'update_task',
  'transition_task',
  'list_task_comments',
  'add_task_comment',
  'brainbase_resolve_turn',
  'brainbase_judgment_frame_catalog',
  'brainbase_judgment_frame_read',
  'brainbase_judgment_frame_record',
  'brainbase_judgment_node_record',
  'brainbase_judgment_state_record',
  'brainbase_judgment_audit_read',
  'brainbase_judgment_repair_read',
  'brainbase_judgment_value_proof_record',
  'brainbase_judgment_value_proof_feedback_record',
  'foundation_describe',
  'foundation_read',
  ...MEETING_MINUTES_TOOL_NAMES,
]);

export const BOT_MCP_READ_ALLOWED_TOOL_NAMES: ReadonlySet<string> = new Set([
  'brainbase_list_organization_knowledge',
  'brainbase_get_organization_knowledge',
  ...MEETING_MINUTES_TOOL_NAMES,
  'list_tasks',
  'get_task',
  'get_task_outcome',
]);

export const PERSONAL_KG_DENIED_TOOL_NAMES: ReadonlySet<string> = new Set([
  'search_personal_kg',
  'register_personal_kg',
  'brainbase_personal_kg_answer_record',
  'brainbase_admin_read',
]);

/**
 * Restrict the tool catalog using a profile already verified by the host.
 * Unknown profiles grant no tools, even when the startup catalog is full.
 */
export function toolInVerifiedBotMcpProfile(name: string, profile: unknown): boolean {
  if (PERSONAL_KG_DENIED_TOOL_NAMES.has(name)) return false;
  if (profile === BOT_MCP_READ_TOOL_PROFILE) return BOT_MCP_READ_ALLOWED_TOOL_NAMES.has(name);
  return profile === BOT_MCP_TOOL_PROFILE && BOT_MCP_ALLOWED_TOOL_NAMES.has(name);
}

// Some hosts read only part of tools/list: 2026-11-23, Antigravity Language Server 1.5.14 kept
// the 60 smallest tools (about 55.8KB) of the 72 published here (97KB) and dropped the rest,
// including brainbase_resolve_turn and brainbase_judgment_state_record, which the judgment hook
// requires on every turn. A launcher opts in with BRAINBASE_MCP_TOOL_PROFILE:
// - unset, empty, or `full`: every published tool (the default does not change)
// - `core`: the 25 tools the judgment hook, knowledge lookup, and Canonical Task work need
// - categories joined by commas, such as `core,onboarding` or `core,maintenance`
// A tool outside the profile is absent from tools/list and refused by tools/call: the runtime
// registers only the listed tools, so a call to a hidden one is answered as an unknown tool.
// Tools that only agent principals or OAuth registration receive are not in this catalog and are
// not filtered; their own grants decide them.

export const MCP_TOOL_CATEGORIES = {
  core: [
    // Judgment (the hook reads these on every confirmed turn)
    'brainbase_resolve_turn',
    'brainbase_judgment_state_record',
    'brainbase_judgment_node_record',
    'brainbase_judgment_frame_record',
    'brainbase_judgment_frame_read',
    'brainbase_judgment_frame_catalog',
    'brainbase_judgment_repair_read',
    'brainbase_judgment_audit_read',
    'brainbase_judgment_value_proof_record',
    'brainbase_judgment_model_outcome_record',
    // Knowledge and Graph
    'brainbase_knowledge_resolve',
    'brainbase_knowledge_lookup',
    'brainbase_knowledge_retrieve',
    'search',
    'get_entity',
    'search_personal_kg',
    'brainbase_knowledge_evidence_record',
    'brainbase_personal_kg_answer_record',
    // Canonical Task and projects
    'list_tasks',
    'get_task',
    'create_task',
    'transition_task',
    'update_task',
    'get_task_outcome',
    'brainbase_projects',
  ],
  onboarding: [
    'brainbase_onboarding_start',
    'brainbase_onboarding_get',
    'brainbase_onboarding_ingest',
    'brainbase_onboarding_review',
    'brainbase_onboarding_first_value',
  ],
  maintenance: [
    'graph_export_snapshot',
    'graph_read_page',
    'graph_record_human_gate_receipt',
    'graph_plan_mutations',
    'graph_apply_plan',
    'graph_get_plan_receipt',
    'graph_rollback_plan',
    'graph_validate',
    'ontology_describe',
    'ontology_validate',
    'ontology_impact',
    'ontology_propose_release',
  ],
  foundation: [
    'foundation_describe',
    'foundation_read',
    'foundation_validate_reference',
    'foundation_validate_problem',
    'foundation_write_draft',
    'foundation_adopt',
  ],
  ops: [
    'brainbase_raci_read',
    'brainbase_raci_upsert',
    'brainbase_raci_revoke',
    'brainbase_admin_read',
    'brainbase_run_receipt_inbox',
    'brainbase_run_receipt_history',
    'brainbase_run_receipt_diagnosis',
    'brainbase_automation_run_detail',
    'brainbase_automation_human_step_resolve',
    'brainbase_meeting_automation_diagnosis',
  ],
  extras: [
    'create_task_delegation',
    'read_task_delegation',
    'delete_task',
    'record_approval',
    'resolve_entity',
    'list_entities',
    'list_extension_types',
    'list_extension_entities',
    'register_personal_kg', 'personal_knowledge_upsert_promotion_draft',
    'brainbase_knowledge_event_record', 'mesh_peers', 'mesh_query',
    'brainbase_get_meeting_minutes_context',
    'brainbase_get_shareable_person_profile',
    'authorize_tenant_resource',
    'brainbase_bootstrap_config', 'brainbase_judgment_value_proof_feedback_record',
  ],
} as const satisfies Record<string, readonly string[]>;

export type McpToolCategory = keyof typeof MCP_TOOL_CATEGORIES;

/** Every tool name the catalog classifies. A test keeps it equal to the published list. */
export const MCP_CATALOGED_TOOL_NAMES: ReadonlySet<string> = new Set(Object.values(MCP_TOOL_CATEGORIES).flat());

/** Optional auth-gated tool categories filtered by tool_profile without widening publishedTools. */
export const MCP_OPTIONAL_TOOL_CATEGORIES = {
  meetings: MEETING_MINUTES_TOOL_NAMES,
  judgment_history: ['brainbase_list_judgment_history', 'brainbase_get_judgment_history_record'],
} as const satisfies Record<string, readonly string[]>;

export const MCP_TOOL_PROFILE_CATEGORIES = { ...MCP_TOOL_CATEGORIES, ...MCP_OPTIONAL_TOOL_CATEGORIES } as const;
export type McpToolProfileCategory = keyof typeof MCP_TOOL_PROFILE_CATEGORIES;
const PROFILE_FILTERED_TOOL_NAMES: ReadonlySet<string> = new Set(Object.values(MCP_TOOL_PROFILE_CATEGORIES).flat());

/** null means `full`: no filtering. */
export type McpToolProfile = ReadonlySet<string> | null;

export function parseMcpToolProfile(value: string | undefined): McpToolProfile {
  const tokens = (value ?? '').split(',').map((token) => token.trim().toLowerCase()).filter(Boolean);
  if (tokens.length === 0 || tokens.includes('full')) return null;
  const unknown = tokens.filter((token) => !Object.hasOwn(MCP_TOOL_PROFILE_CATEGORIES, token));
  if (unknown.length) {
    // A typo must not silently publish a different surface than the launcher asked for.
    throw new Error(`BRAINBASE_MCP_TOOL_PROFILE has unknown categories: ${unknown.join(', ')}. `
      + `Use full, or a comma-separated list of: ${Object.keys(MCP_TOOL_PROFILE_CATEGORIES).join(', ')}.`);
  }
  return new Set(tokens.flatMap((token) => MCP_TOOL_PROFILE_CATEGORIES[token as McpToolProfileCategory]));
}

export function toolInMcpToolProfile(name: string, profile: McpToolProfile): boolean {
  return profile === null || !PROFILE_FILTERED_TOOL_NAMES.has(name) || profile.has(name);
}

// Read once at startup: the launcher fixes the host the process serves.
const startupProfile = parseMcpToolProfile(process.env.BRAINBASE_MCP_TOOL_PROFILE);

export function toolInStartupProfile(tool: Pick<Tool, 'name'>): boolean {
  return toolInMcpToolProfile(tool.name, startupProfile);
}

/**
 * Publish the host's credential-bound meeting tools only for a verified grant.
 * Apply the same predicate at dispatch, including calls absent from tools/list.
 */
export function meetingMinutesToolVisible(
  name: string,
  { verifiedHumanGrant = false, verifiedBotProfile, toolProfile = null }: {
    verifiedHumanGrant?: boolean;
    verifiedBotProfile?: unknown;
    toolProfile?: McpToolProfile;
  } = {},
): boolean {
  return isMeetingMinutesTool(name)
    && toolInMcpToolProfile(name, toolProfile)
    && (verifiedBotProfile === undefined
      ? verifiedHumanGrant
      : toolInVerifiedBotMcpProfile(name, verifiedBotProfile));
}
