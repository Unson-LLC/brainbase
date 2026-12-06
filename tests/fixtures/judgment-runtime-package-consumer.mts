import {
  canonicalJson, resolveJudgmentRuntimeCore, sha256Hex, validateManifest, validateRuntimeInput,
  type JudgmentRuntimeDomain, type JudgmentRuntimeExtendedDomain, type JudgmentRuntimeManifest,
  type JudgmentRuntimeClassification, type JudgmentRuntimeManifestLock,
} from '@unson/brainbase-mcp/judgment-runtime-resolution';

const labels: Record<JudgmentRuntimeDomain, string> = {
  general: 'General', knowledge: 'Knowledge', personal_judgment: 'Personal judgment',
  engineering: 'Engineering', organization: 'Organization', operations: 'Operations',
};
const unmatched = ['never-match-this-term'];
const legacyManifest: JudgmentRuntimeManifest = {
  schema_version: 'brainbase-judgment-runtime-v1',
  runtime_version: 'consumer-v1',
  host_bindings: [], policies: [], composition_edges: [],
  nodes: ['entry', 'reconcile', 'goal', 'merge', 'receipt'].map((id) => ({
    id, kind: 'common', instruction: id, required_capability_template: null,
  })),
  dags: [
    { id: 'general', kind: 'domain', path: ['goal'], policy_ids: [] },
    { id: 'owner', kind: 'domain', path: ['goal'], policy_ids: [] },
  ],
  selectors: {
    domain_order: ['general', 'knowledge', 'personal_judgment', 'engineering', 'organization', 'operations'],
    domain_dags: {
      general: 'general', knowledge: 'general', personal_judgment: 'owner',
      engineering: 'general', organization: 'general', operations: 'general',
    },
    signal_order: [
      'cumulative_effect', 'complexity_growth', 'threshold_proposal', 'parallel_exploration',
      'authority_boundary', 'problem_frame_uncertain', 'external_outcome',
    ],
    signal_dags: {
      cumulative_effect: 'general', complexity_growth: 'general', threshold_proposal: 'general',
      parallel_exploration: 'general', authority_boundary: 'general', problem_frame_uncertain: 'general',
      external_outcome: 'general',
    },
    authority_dag: 'general', clarification_dag: 'general',
  },
  semantic_matchers: {
    intents: { answer: unmatched, investigate: unmatched, diagnose: unmatched, design: unmatched,
      implement: unmatched, review: unmatched, operate: unmatched },
    domains: { knowledge: unmatched, personal_judgment: unmatched, engineering: unmatched,
      organization: unmatched, operations: unmatched },
    signals: {
      cumulative_effect: unmatched, complexity_growth: unmatched, threshold_proposal: unmatched,
      parallel_exploration: unmatched, authority_boundary: unmatched,
      problem_frame_uncertain: unmatched, external_outcome: unmatched,
    },
    safety: { write: unmatched, external: unmatched, critical: unmatched }, positive_commands: unmatched, follow_up: ['this'],
  },
  autonomy: {
    schema_version: 'brainbase-autonomy-policy-v1', continue_risks: ['low', 'medium'],
    escalate_risks: [], escalate_action_kinds: [],
    runtime_escalation_reasons: [
      'irreversible_action', 'missing_authority', 'owner_value_choice',
      'required_input_unavailable', 'evidenced_terminal_blocker',
    ],
  },
};
const currentClassification: JudgmentRuntimeClassification = {
  intent: 'answer', domains: ['general'], action_kind: 'read', risk: 'low', confidence: 'confirmed', signals: [],
};
function input(priorDomains: JudgmentRuntimeExtendedDomain[], domains: JudgmentRuntimeExtendedDomain[] = currentClassification.domains) {
  const request = 'Explain this';
  const turn_id = 'current';
  const context = {
    schema_version: 'brainbase-conversation-context-v1', session_ref: 'a'.repeat(64),
    messages: [{ sequence: 0, turn_id, role: 'user', phase: null, text: request }],
    prior_receipts: [{
      turn_id: 'previous', resolution_id: 'receipt', request_digest: 'b'.repeat(64),
      context_digest: null, plan_digest: 'c'.repeat(64),
      classification: { ...currentClassification, domains: priorDomains }, selected_dag_ids: ['owner'],
    }],
    runtime: { host: 'codex', model: null, permission_mode: null, project_binding: null },
    instruction_bindings: [], completeness: 'complete',
  };
  return {
    request, turn_id, model_interpretation: { ...currentClassification, domains },
    conversation_context: { ...context, source_digest: sha256Hex(canonicalJson(context)) },
  };
}
function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function lock(manifest: JudgmentRuntimeManifest<JudgmentRuntimeExtendedDomain> | JudgmentRuntimeManifest): JudgmentRuntimeManifestLock {
  return {
    schema_version: 'brainbase-judgment-manifest-lock-v1',
    entries: [{ runtime_version: manifest.runtime_version, manifest_digest: sha256Hex(canonicalJson(manifest)) }],
  };
}

validateManifest(legacyManifest, lock(legacyManifest));
const legacyInput = validateRuntimeInput(input(['personal_judgment']), legacyManifest);
assert(labels[legacyInput.conversation_context.prior_receipts[0].classification.domains[0]] === 'Personal judgment',
  'The old consumer must still read an old receipt');
for (const prior of [
  ['personal_knowledge'],
  ['judgment_history', 'personal_judgment'],
] satisfies JudgmentRuntimeExtendedDomain[][]) {
  let rejected = false;
  try {
    const parsed = validateRuntimeInput(input(prior), legacyManifest);
    const value: string = labels[parsed.conversation_context.prior_receipts[0].classification.domains[0]];
    assert(typeof value === 'string', 'An accepted legacy receipt escaped the six-label Record');
  } catch (error) {
    if (!(error instanceof Error) || !/prior_receipts\[0\]\.classification\.domains contains an invalid value/u.test(error.message)) throw error;
    rejected = true;
  }
  assert(rejected, 'A legacy manifest must reject an unsupported receipt domain');
}

const extendedManifest: JudgmentRuntimeManifest<JudgmentRuntimeExtendedDomain> = {
  ...legacyManifest,
  selectors: {
    ...legacyManifest.selectors,
    domain_order: [...legacyManifest.selectors.domain_order, 'judgment_history', 'personal_knowledge'],
    domain_dags: { ...legacyManifest.selectors.domain_dags, judgment_history: 'general', personal_knowledge: 'general' },
  },
  semantic_matchers: {
    ...legacyManifest.semantic_matchers,
    domains: { ...legacyManifest.semantic_matchers.domains, judgment_history: ['history'], personal_knowledge: ['my notes'] },
  },
};
validateManifest(extendedManifest, lock(extendedManifest));
const extended = validateRuntimeInput(input(['personal_knowledge', 'personal_judgment']), extendedManifest);
assert(extended.conversation_context.prior_receipts[0].classification.domains.includes('personal_knowledge'),
  'An opted-in consumer must read the new receipt domain');
const plan = resolveJudgmentRuntimeCore({ input: extended, manifest: extendedManifest });
assert(plan.reconciliation.classification?.domains.includes('personal_judgment'),
  'The owner-policy classification must survive a mixed follow-up');

const newTurn = validateRuntimeInput(input(['personal_knowledge'], ['personal_knowledge']), extendedManifest);
const newPlan = resolveJudgmentRuntimeCore({ input: newTurn, manifest: extendedManifest });
assert(newPlan.required_capabilities.some(({ capability, input }) =>
  capability === 'knowledge.resolve' && input.audience === 'personal'),
  'An opted-in personal-knowledge request must use the personal knowledge capability');
