import { createHash } from 'node:crypto';
import { canonicalJson, computeJudgmentRequestDigest } from '../../src/judgment-resolution-tools.js';

const contextWithoutDigest = {
  schema_version: 'brainbase-conversation-context-v1',
  session_ref: 'a'.repeat(64),
  messages: [{ sequence: 0, turn_id: 'host-turn-mcp', role: 'user', phase: null, text: 'この文章の意味を説明して' }],
  prior_receipts: [],
  runtime: { host: 'codex', model: 'gpt-5', permission_mode: 'workspace-write', project_binding: 'brainbase' },
  instruction_bindings: [],
  completeness: 'complete',
};

export const args = {
  request: 'この文章の意味を説明して',
  turn_id: 'host-turn-mcp',
  project_code: 'brainbase',
  conversation_context: {
    ...contextWithoutDigest,
    source_digest: createHash('sha256').update(canonicalJson(contextWithoutDigest)).digest('hex'),
  },
};

export const classification = {
  intent: 'answer', domains: ['general'], action_kind: 'none', risk: 'low', confidence: 'confirmed', signals: [],
};

export function receipt(overrides: Record<string, unknown> = {}, resolutionArgs: typeof args = args) {
  const value: Record<string, unknown> = {
    resolution_id: 'jr_mcp',
    resolved_at: '2026-08-07T00:00:00.000Z',
    turn_id: resolutionArgs.turn_id,
    session_ref: resolutionArgs.conversation_context.session_ref,
    request_digest: computeJudgmentRequestDigest(resolutionArgs),
    context_digest: createHash('sha256').update(canonicalJson(resolutionArgs.conversation_context)).digest('hex'),
    status: 'resolved',
    autonomy_decision: 'continue',
    autonomy_reason_code: 'routine_in_scope',
    allowed_runtime_escalation_reasons: [
      'irreversible_action', 'missing_authority', 'owner_value_choice',
      'required_input_unavailable', 'evidenced_terminal_blocker',
    ],
    autonomy_policy_ids: [],
    runtime_version: 'judgment-runtime-2.1.0',
    manifest_digest: 'b'.repeat(64),
    host_binding: { adapter_id: 'brainbase-mcp', adapter_version: '1', status: 'managed', enforcement_level: 'host_contract' },
    project_code: 'brainbase',
    classification,
    classification_evidence: { source: 'current_request', source_turn_ids: [resolutionArgs.turn_id], matcher_ids: ['intent:answer'] },
    classification_assurance: 'verified',
    reconciliation_reasons: [],
    selected_dag_ids: ['direct.v1'],
    applicable_policies: [],
    suppressed_policies: [],
    required_capabilities: [],
    active_nodes: ['entry', 'reconcile', 'goal', 'direct-answer', 'merge', 'receipt'],
    active_node_definitions: [
      ['entry', 'common'], ['reconcile', 'common'], ['goal', 'judgment'],
      ['direct-answer', 'judgment'], ['merge', 'common'], ['receipt', 'common'],
    ].map(([id, kind]) => ({ id, kind, instruction: `Execute ${id}.`, required_capability_template: null })),
    active_edges: [['entry', 'reconcile'], ['reconcile', 'goal'], ['goal', 'direct-answer'], ['direct-answer', 'merge'], ['merge', 'receipt']],
    unresolved: [],
    rationale: ['resolved'],
  };
  Object.assign(value, overrides);
  const planValue = { ...value };
  delete planValue.resolution_id;
  delete planValue.resolved_at;
  delete planValue.request_digest;
  delete planValue.plan_digest;
  value.plan_digest = createHash('sha256').update(canonicalJson(planValue)).digest('hex');
  if (Object.hasOwn(overrides, 'plan_digest')) value.plan_digest = overrides.plan_digest;
  return value;
}
