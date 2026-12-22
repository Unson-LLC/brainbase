import { JUDGMENT_CLIENT_CAPABILITIES } from '../src/judgment-resolution-tools.js';
import { describe, expect, it } from 'vitest';
import { JudgmentResolutionService } from '../src/judgment-resolution-service.js';
import type { JudgmentRuntimeManifest, JudgmentRuntimePolicy } from '../src/judgment-runtime-resolution.js';

import {
  autonomyResolution,
  buildGraph,
  canonicalJson,
  computeRequestDigest,
  mergePolicies,
  resolveJudgmentRuntimeCore,
  sha256Hex,
  topologicallySortNodes,
  validateManifest,
  validateManifestLock,
  validateRuntimeInput,
} from '../src/judgment-runtime-resolution.js';

const autonomy = {
  schema_version: 'brainbase-autonomy-policy-v1',
  continue_risks: ['low', 'medium'],
  escalate_risks: [],
  escalate_action_kinds: [],
  runtime_escalation_reasons: [
    'irreversible_action',
    'missing_authority',
    'owner_value_choice',
    'required_input_unavailable',
    'evidenced_terminal_blocker',
  ],
};

const node = (id: string) => ({
  id,
  kind: 'common',
  instruction: `instruction:${id}`,
  required_capability_template: null,
});

const fixtureManifest = {
  schema_version: 'brainbase-judgment-runtime-v1',
  runtime_version: 'judgment-runtime-test-1',
  autonomy,
  selectors: {
    domain_order: ['general', 'knowledge', 'personal_judgment', 'engineering', 'organization', 'operations'],
    signal_order: [
      'cumulative_effect',
      'complexity_growth',
      'threshold_proposal',
      'parallel_exploration',
      'authority_boundary',
      'problem_frame_uncertain',
      'external_outcome',
    ],
    domain_dags: {
      general: 'general.v1',
      knowledge: 'general.v1',
      personal_judgment: 'personal-judgment.v1',
      engineering: 'engineering.v1',
      organization: 'general.v1',
      operations: 'general.v1',
    },
    signal_dags: {
      cumulative_effect: 'general.v1',
      complexity_growth: 'general.v1',
      threshold_proposal: 'general.v1',
      parallel_exploration: 'general.v1',
      authority_boundary: 'authority.v1',
      problem_frame_uncertain: 'general.v1',
      external_outcome: 'authority.v1',
    },
    engineering_implementation_dag: 'engineering.v1',
    authority_dag: 'authority.v1',
    clarification_dag: 'clarification.v1',
  },
  semantic_matchers: {
    intents: {
      operate: ['operate'],
      implement: ['implement'],
      review: ['review'],
      diagnose: ['diagnose'],
      design: ['design'],
      investigate: ['investigate'],
      answer: ['answer'],
    },
    domains: {
      engineering: ['engineering'],
      knowledge: ['knowledge'],
      personal_judgment: ['personal_judgment'],
      organization: ['organization'],
      operations: ['operations'],
    },
    signals: {
      cumulative_effect: ['cumulative_effect'],
      complexity_growth: ['complexity_growth'],
      threshold_proposal: ['threshold_proposal'],
      parallel_exploration: ['parallel_exploration'],
      authority_boundary: ['authority_boundary'],
      problem_frame_uncertain: ['problem_frame_uncertain'],
      external_outcome: ['external_outcome'],
    },
    safety: {
      write: ['write'],
      external: ['external'],
      critical: ['critical'],
    },
    positive_commands: ['implement', 'operate'],
    follow_up: ['this'],
  },
  host_bindings: [{ adapter_id: 'test-host', adapter_version: '1', status: 'managed' }],
  policies: [],
  nodes: [
    node('entry'),
    node('reconcile'),
    node('goal'),
    node('engineering'),
    node('authority'),
    node('merge'),
    node('receipt'),
    node('clarification'),
  ],
  dags: [
    { id: 'general.v1', kind: 'domain', path: ['goal'], policy_ids: [] },
    { id: 'engineering.v1', kind: 'domain', path: ['engineering'], policy_ids: [] },
    { id: 'personal-judgment.v1', kind: 'domain', path: ['engineering'], policy_ids: [] },
    { id: 'authority.v1', kind: 'constraint', path: ['authority'], policy_ids: [] },
    { id: 'clarification.v1', kind: 'fail_closed', path: ['clarification'], policy_ids: [] },
  ],
  composition_edges: [],
};

const resolvedInput = {
  request: 'implement engineering',
  turn_id: 'turn-1',
  project_code: null,
  conversation_context: {},
  model_interpretation: {
    intent: 'implement',
    domains: ['engineering'],
    action_kind: 'write',
    risk: 'medium',
    confidence: 'confirmed',
    signals: [],
  },
};

const readManifest = {
  ...fixtureManifest,
  runtime_version: 'judgment-runtime-test-2',
  selectors: {
    ...fixtureManifest.selectors,
    domain_order: [...fixtureManifest.selectors.domain_order, 'judgment_history', 'personal_knowledge'],
    domain_dags: {
      ...fixtureManifest.selectors.domain_dags,
      judgment_history: 'general.v1',
      personal_knowledge: 'general.v1',
    },
  },
  semantic_matchers: {
    ...fixtureManifest.semantic_matchers,
    domains: {
      ...fixtureManifest.semantic_matchers.domains,
      judgment_history: ['decision-history'],
      personal_knowledge: ['my-notes'],
    },
  },
};

function readInput(request: string, domains: string[], priorDomains = ['personal_judgment']) {
  const classification = {
    intent: 'answer',
    domains,
    action_kind: 'read',
    risk: 'low',
    confidence: 'confirmed',
    signals: [],
  };
  const context = {
    schema_version: 'brainbase-conversation-context-v1',
    session_ref: 'a'.repeat(64),
    messages: [{ sequence: 0, turn_id: 'turn-2', role: 'user', phase: null, text: request }],
    runtime: { host: 'codex', model: null, permission_mode: null, project_binding: 'demo' },
    instruction_bindings: [],
    completeness: 'complete',
    prior_receipts: [{
      turn_id: 'turn-1',
      resolution_id: 'prior',
      request_digest: 'b'.repeat(64),
      context_digest: null,
      plan_digest: 'c'.repeat(64),
      classification: { ...classification, domains: priorDomains },
      selected_dag_ids: ['personal-judgment.v1'],
    }],
  };
  return {
    request,
    turn_id: 'turn-2',
    project_code: 'demo',
    model_interpretation: classification,
    conversation_context: { ...context, source_digest: sha256Hex(canonicalJson(context)) },
  };
}

const approvalPolicy = {
  id: 'approval.write',
  strength: 'hard',
  priority: 10,
  scope: { type: 'global', id: 'global' },
  effect: { target: 'write', decision: 'require' },
  human_approval: { action_kinds: ['write'] },
};

describe('judgment runtime resolution core', () => {
  it('negotiates the exact ordered kinds supported by each frame client', () => {
    const options = { input: resolvedInput, manifest: fixtureManifest };
    expect(resolveJudgmentRuntimeCore(options).required_capabilities).not.toContainEqual(
      expect.objectContaining({ capability: 'judgment.frame' }),
    );
    expect(resolveJudgmentRuntimeCore({ ...options, clientCapabilities: ['judgment.frame.constraint'] })
      .required_capabilities).not.toContainEqual(expect.objectContaining({ capability: 'judgment.frame' }));
    const legacy = resolveJudgmentRuntimeCore({ ...options, clientCapabilities: ['judgment.frame'] });
    expect(legacy.required_capabilities).toContainEqual({
      capability: 'judgment.frame', status: 'required', receipt_required: true,
      input: { project_code: resolvedInput.project_code, kinds: ['philosophy', 'objective', 'model'] },
    });
    expect(JUDGMENT_CLIENT_CAPABILITIES).toEqual(['judgment.frame', 'judgment.frame.constraint']);
    const plan = resolveJudgmentRuntimeCore({ ...options, clientCapabilities: [...JUDGMENT_CLIENT_CAPABILITIES] });
    expect(plan.required_capabilities).toContainEqual({
      capability: 'judgment.frame', status: 'required', receipt_required: true,
      input: { project_code: resolvedInput.project_code, kinds: ['philosophy', 'objective', 'model', 'constraint'] },
    });
  });

  it('keeps canonical digest bytes stable for the golden request vector', () => {
    const request = { b: ['x', 1], a: '日本語' };
    expect(canonicalJson(request)).toBe('{"a":"日本語","b":["x",1]}');
    expect(computeRequestDigest(request)).toBe(
      'e71241a8acca423accac4a6a0343cc3ca1709f1d016d94add0b01e94f82adad0',
    );
    expect(sha256Hex(canonicalJson(request))).toBe(computeRequestDigest(request));
  });

  it('rejects malformed manifests before any runtime plan is emitted', () => {
    expect(() => validateManifest({ schema_version: 'wrong' }, {})).toThrow('judgment manifest schema is invalid');
  });

  it('rejects cycles in the selected graph', () => {
    expect(() => topologicallySortNodes(['a', 'b'], [['a', 'b'], ['b', 'a']])).toThrow(
      'active judgment graph contains a cycle',
    );
  });

  it('preserves deterministic graph ordering for the golden plan vector', () => {
    const graph = buildGraph(['engineering.v1', 'authority.v1'], fixtureManifest);
    expect(graph).toEqual({
      active_nodes: ['entry', 'reconcile', 'engineering', 'authority', 'merge', 'receipt'],
      active_edges: [
        ['entry', 'reconcile'],
        ['reconcile', 'engineering'],
        ['engineering', 'merge'],
        ['reconcile', 'authority'],
        ['authority', 'merge'],
        ['merge', 'receipt'],
      ],
    });
  });

  it('merges hard policy before soft policy and escalates matching approval policy', () => {
    const merged = mergePolicies([approvalPolicy]);
    expect(merged).toEqual({ applicable: [approvalPolicy], suppressed: [], conflict: false });
    expect(autonomyResolution('resolved', resolvedInput.model_interpretation, fixtureManifest, merged.applicable)).toEqual({
      autonomy_decision: 'escalate',
      autonomy_reason_code: 'risk_or_external',
      allowed_runtime_escalation_reasons: [],
      autonomy_policy_ids: ['approval.write'],
    });
  });

  it('does not broaden an empty authorized policy set into a manifest deny or allow', () => {
    const plan = resolveJudgmentRuntimeCore({
      input: resolvedInput,
      manifest: fixtureManifest,
      applicablePolicies: [],
    });
    expect(plan.applicable_policies).toEqual([]);
    expect(plan.autonomy_decision).toBe('continue');
    expect(plan.selected_dag_ids).toEqual(['engineering.v1', 'authority.v1']);
  });

  it('returns the golden resolved plan and preserves a classification fail-closed branch', () => {
    const plan = resolveJudgmentRuntimeCore({
      input: resolvedInput,
      manifest: fixtureManifest,
      applicablePolicies: [approvalPolicy],
    });
    expect(plan.status).toBe('resolved');
    expect(plan.active_nodes).toEqual(['entry', 'reconcile', 'engineering', 'authority', 'merge', 'receipt']);
    expect(plan.autonomy_policy_ids).toEqual(['approval.write']);
    expect(plan.autonomy_decision).toBe('escalate');

    const missingClassification = resolveJudgmentRuntimeCore({
      input: { ...resolvedInput, model_interpretation: null },
      manifest: fixtureManifest,
      applicablePolicies: [approvalPolicy],
    });
    expect(missingClassification.status).toBe('needs_classification');
    expect(missingClassification.autonomy_reason_code).toBe('classification_missing');
    expect(missingClassification.applicable_policies).toEqual([]);
  });

  it('validates the original manifest and an opt-in read-domain manifest', () => {
    const entries = [fixtureManifest, readManifest].map((manifest) => ({
      runtime_version: manifest.runtime_version,
      manifest_digest: sha256Hex(canonicalJson(manifest)),
    }));
    const schema_version = 'brainbase-judgment-manifest-lock-v1';
    expect(validateManifest(fixtureManifest, { schema_version, entries: entries.slice(0, 1) }))
      .toBe(entries[0].manifest_digest);
    const lock = { schema_version, entries };
    expect(validateManifest(readManifest, lock)).toBe(entries[1].manifest_digest);
    expect(() => validateManifest({
      ...readManifest,
      selectors: { ...readManifest.selectors, domain_order: fixtureManifest.selectors.domain_order },
    }, lock)).toThrow('judgment domain selectors');
    expect(() => validateRuntimeInput(readInput('decision-history', ['judgment_history']), fixtureManifest))
      .toThrow('model_interpretation.domains');
  });

  it.each([
    ['decision-history', 'judgment_history', []],
    ['my-notes', 'personal_knowledge', [{
      capability: 'knowledge.resolve',
      status: 'required',
      input: { intent: 'lookup', audience: 'personal', content_type: 'personal_knowledge', project_code: 'demo' },
      receipt_required: true,
    }]],
  ])('routes an explicit %s read after a personal judgment turn', (term, domain, capabilities) => {
    const input = validateRuntimeInput(readInput(`Show this ${term}`, [domain]), readManifest);
    const plan = resolveJudgmentRuntimeCore({ input, manifest: readManifest });
    expect(plan.status).toBe('resolved');
    expect(plan.reconciliation.classification?.domains).toEqual([domain]);
    expect(plan.selected_dag_ids).toEqual(['general.v1']);
    expect(plan.required_capabilities).toEqual(capabilities);
  });

  it.each([
    ['Use personal_judgment and show this my-notes', ['personal_knowledge']],
    ['Show this my-notes', ['personal_judgment', 'personal_knowledge']],
    ['Explain this', ['personal_knowledge']],
  ])('retains the owner-policy route for %s', (request, domains) => {
    const input = validateRuntimeInput(readInput(request, domains), readManifest);
    const plan = resolveJudgmentRuntimeCore({ input, manifest: readManifest });
    expect(plan.reconciliation.classification?.domains).toContain('personal_judgment');
    expect(plan.selected_dag_ids).toContain('personal-judgment.v1');
  });

  describe('BB-130: owner-criteria request from a read-domain client', () => {
    const historyManifest = {
      ...readManifest,
      runtime_version: 'judgment-runtime-test-3',
      selectors: {
        ...readManifest.selectors,
        domain_dags: { ...readManifest.selectors.domain_dags, judgment_history: 'judgment-history.v1' },
      },
      semantic_matchers: {
        ...readManifest.semantic_matchers,
        domains: { ...readManifest.semantic_matchers.domains, judgment_history: ['my-criteria'] },
      },
      nodes: [...readManifest.nodes, node('judgment-history-read')],
      dags: [...readManifest.dags, { id: 'judgment-history.v1', kind: 'domain', path: ['judgment-history-read'], policy_ids: [] }],
    };
    const plan = (request: string, domains: string[]) => resolveJudgmentRuntimeCore({
      input: validateRuntimeInput(readInput(request, domains), historyManifest),
      manifest: historyManifest,
    });

    it('adds judgment_history when the interpretation carried personal_knowledge but not judgment_history', () => {
      const result = plan('Pick A or B by my-criteria', ['personal_judgment', 'personal_knowledge', 'engineering']);
      expect(result.status).toBe('resolved');
      expect(result.reconciliation.classification?.domains).toEqual(
        ['personal_judgment', 'engineering', 'judgment_history', 'personal_knowledge'],
      );
      expect(result.reconciliation.evidence.matcher_ids).toContain('domain:judgment_history');
      expect(result.selected_dag_ids).toContain('judgment-history.v1');
      expect(result.selected_dag_ids).toContain('personal-judgment.v1');
    });

    it('does not add judgment_history for an unrelated request from the same client', () => {
      const result = plan('Pick A or B by readability', ['personal_judgment', 'personal_knowledge']);
      expect(result.reconciliation.classification?.domains).not.toContain('judgment_history');
      expect(result.selected_dag_ids).not.toContain('judgment-history.v1');
    });

    it('keeps a legacy client without read domains on the original vocabulary', () => {
      const result = plan('Pick A or B by my-criteria', ['personal_judgment']);
      expect(result.reconciliation.classification?.domains).toEqual(['personal_judgment']);
      expect(result.selected_dag_ids).not.toContain('judgment-history.v1');
    });
  });

  it('does not introduce a personal lookup from a prohibited mention', () => {
    const input = validateRuntimeInput(readInput('my-notesを検索しないでください。', ['general']), readManifest);
    const plan = resolveJudgmentRuntimeCore({ input, manifest: readManifest });
    expect(plan.reconciliation.classification?.domains).toEqual(['general']);
    expect(plan.required_capabilities).toEqual([]);
  });

  it.each([
    [['personal_knowledge'], ['general']],
    [['personal_knowledge', 'personal_judgment'], ['personal_judgment']],
  ])('keeps a legacy follow-up compatible after a receipt with %j', (priorDomains, expectedDomains) => {
    const raw = readInput('Explain this', ['general'], priorDomains);
    expect(() => validateRuntimeInput(raw, fixtureManifest))
      .toThrow('prior_receipts[0].classification.domains contains an invalid value');
    const input = validateRuntimeInput(raw, readManifest);
    const plan = resolveJudgmentRuntimeCore({ input, manifest: readManifest });
    expect(plan.reconciliation.classification?.domains).toEqual(expectedDomains);
    expect(plan.required_capabilities).toEqual([]);
  });

  it('preserves the legacy classification and capability contract on the expanded manifest', () => {
    const raw = readInput('Show this my-notes and knowledge', ['knowledge', 'personal_judgment']);
    const input = validateRuntimeInput(raw, readManifest);
    const previous = resolveJudgmentRuntimeCore({
      input: validateRuntimeInput(raw, fixtureManifest),
      manifest: fixtureManifest,
    });
    const current = resolveJudgmentRuntimeCore({ input, manifest: readManifest });
    expect(sha256Hex(canonicalJson(current))).toBe(sha256Hex(canonicalJson(previous)));
    expect(current.required_capabilities[0].input).toEqual({
      intent: 'lookup', audience: 'personal', content_type: 'personal_knowledge', project_code: 'demo',
    });
  });

  it('enforces append-only lock entries and the current digest pair', () => {
    const digest = 'a'.repeat(64);
    const previous = {
      schema_version: 'brainbase-judgment-manifest-lock-v1',
      entries: [{ runtime_version: 'v1', manifest_digest: digest }],
    };
    const current = {
      schema_version: 'brainbase-judgment-manifest-lock-v1',
      entries: [
        ...previous.entries,
        { runtime_version: 'v2', manifest_digest: 'b'.repeat(64) },
      ],
    };
    expect(validateManifestLock(current, previous, {
      runtimeVersion: 'v2',
      manifestDigest: 'b'.repeat(64),
    })).toBe(true);
    expect(() => validateManifestLock({
      ...current,
      entries: [{ runtime_version: 'tampered', manifest_digest: digest }, ...current.entries.slice(1)],
    }, previous, null)).toThrow('judgment manifest lock is append-only');
  });
});

describe('judgment resolution service', () => {
  it('issues a bound receipt using only policies authorized for this request', () => {
    const policy: JudgmentRuntimePolicy = {
      ...approvalPolicy,
      version: '1',
      visibility: 'organization',
      owner_person_id: null,
      evidence_requirement: 'verified',
      instruction: 'Require approval before writing.',
      scope: { type: 'project', id: 'demo' },
    } as JudgmentRuntimePolicy;
    const manifest = {
      ...readManifest,
      policies: [policy],
      dags: readManifest.dags.map((dag) => ({ ...dag, policy_ids: dag.id === 'clarification.v1' ? [] : [policy.id] })),
    } as JudgmentRuntimeManifest;
    const digest = sha256Hex(canonicalJson(manifest));
    const service = new JudgmentResolutionService<string>({
      manifest,
      manifestLock: {
        schema_version: 'brainbase-judgment-manifest-lock-v1',
        entries: [{ runtime_version: manifest.runtime_version, manifest_digest: digest }],
      },
      authorizePolicy: (candidate, { access }) => candidate.scope.id === access,
      now: () => new Date('2026-12-04T00:00:00Z'),
      id: () => 'receipt-1',
    });
    const hostBinding = manifest.host_bindings[0];
    const input = readInput('read judgment_history', ['judgment_history']);
    expect(() => service.resolve(input, { hostBinding: { ...hostBinding, adapter_id: 'unregistered' } }))
      .toThrow(expect.objectContaining({ code: 'judgment_host_binding_untrusted' }));
    expect(service.resolve(input, { hostBinding, access: 'other' }).applicable_policies).toEqual([]);

    const receipt = service.resolve(input, { hostBinding, access: 'demo' });
    expect(receipt).toMatchObject({
      resolution_id: 'receipt-1',
      manifest_digest: digest,
      session_ref: input.conversation_context.session_ref,
      request_digest: computeRequestDigest(input),
      applicable_policies: [policy],
    });
    const { resolution_id, resolved_at, request_digest, plan_digest, ...plan } = receipt;
    expect(plan_digest).toBe(sha256Hex(canonicalJson(plan)));
  });
});
