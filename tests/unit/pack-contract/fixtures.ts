import type { PackManifestV1 } from '../../../packages/pack-contract/src/index.js';

/** A complete, valid manifest with synthetic content only. Tests clone and break it. */
export function validManifest(): PackManifestV1 {
  return {
    schema_version: 'pack_manifest.v1',
    pack_id: 'pack:example-lodging',
    version: '1.2.0',
    availability_status: 'available',
    display_name_ja: '宿泊業パック（見本）',
    summary_ja: '客室清掃と引き継ぎの手順を共有するための見本パックです。',
    core_range: '>=0.50.0 <1.0.0',
    ontology: {
      entity_types: [
        { type_key: 'pack:example-lodging:room', storage_kind: 'graph_entity', label_ja: '客室' },
        { type_key: 'pack:example-lodging:shift', storage_kind: 'projected_resource', label_ja: 'シフト' },
      ],
      relation_types: [{ type_key: 'cleans', label_ja: '清掃する' }],
      terms: [{ term_key: 'turnover', label_ja: '入替清掃', definition_ja: 'チェックアウト後の清掃' }],
      decision_templates: [{ template_id: 'shift-handover', title_ja: '引き継ぎの判断', template_ref: 'templates/shift-handover.md' }],
      seeds: [
        {
          seed_id: 'cleaning-priority',
          entity_type: 'decision',
          target_project_slot: 'executive_isolated',
          initial_proposal_status: 'candidate',
          requires_human_approval: true,
          content_ref: 'seeds/cleaning-priority.json',
        },
      ],
    },
    display_roles: [{ role_key: 'front_lead', label_ja: 'フロント責任者', priority_module_ids: ['example-lodging:housekeeping'] }],
    modules: [
      {
        module_id: 'example-lodging:housekeeping',
        label_ja: '清掃',
        approval_status: 'approved',
        default_enabled_on_install: true,
        allowed_workflows: ['turnover_checklist'],
        required_components: [
          { component_id: 'field-ops-core', enabled_modes: ['manual_versioned'], label_overrides_ja: { manual: '清掃手順書' } },
        ],
        optional_adapters: [{ adapter_id: 'adapter:example-room-board', version_range: '^1.0.0' }],
        ai_capability_ids: ['summarize_handover'],
        module_questions: [
          { question_id: 'room-count', prompt_ja: '客室数はいくつですか？', required_before_activate: true, owner_role: 'gm' },
        ],
      },
      {
        module_id: 'example-lodging:front-desk',
        label_ja: 'フロント',
        approval_status: 'unapproved_disabled',
        default_enabled_on_install: false,
        allowed_workflows: [],
        required_components: [],
        optional_adapters: [],
        ai_capability_ids: [],
        module_questions: [],
      },
    ],
    bot_templates: [
      {
        template_id: 'housekeeping-bot',
        module_id: 'example-lodging:housekeeping',
        soul_template_ref: 'bots/housekeeping/soul.md',
        skill_refs: ['skills/handover'],
        human_approval_required_actions: ['publish_manual'],
      },
    ],
    company_questions: [
      { question_id: 'org-name', prompt_ja: '施設の呼び名を教えてください。', required_before_activate: true, owner_role: 'ceo' },
    ],
    data_boundary: {
      allowed_tiers: ['public', 'internal'],
      blocked_tiers: ['pii', 'unknown'],
      guard_ids: ['guard:no-guest-pii'],
      ai_route_allowlist_by_env: { customer_prod: 'ai_route:unson_standard_paid_only' },
      limitation_notice_ja: '機械検査は記載された型と語だけを確かめます。自由記述に紛れた個人情報は人の確認が必要です。',
    },
    eval_gate: {
      synthetic_cases_ref: 'eval/synthetic-cases.json',
      negative_guard_cases_ref: 'eval/negative-guard-cases.json',
    },
  };
}

/** Deep clone typed as a loose object so tests can inject invalid shapes. */
export function mutable(manifest: PackManifestV1 = validManifest()): any {
  return structuredClone(manifest);
}
