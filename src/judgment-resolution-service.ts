import { randomUUID } from 'node:crypto';
import {
  JudgmentResolutionError, canonicalJson, computeRequestDigest, sha256Hex,
} from './judgment-resolution-contract.js';
import {
  materializePolicy, reconcileModelInterpretation, resolveJudgmentRuntimeCore, selectedDags,
  validateManifest, validateRuntimeInput,
  type JudgmentRuntimeClassification, type JudgmentRuntimeExtendedDomain,
  type JudgmentRuntimeHostBinding, type JudgmentRuntimeManifest, type JudgmentRuntimeManifestLock,
  type JudgmentRuntimePolicy,
} from './judgment-runtime-resolution.js';

export { JudgmentResolutionError, canonicalJson, computeRequestDigest, sha256Hex };
export { JUDGMENT_FRAME_CAPABILITY, isJudgmentBearing, validateManifestLock } from './judgment-runtime-resolution.js';

export interface JudgmentResolutionServiceOptions<Access, Domain extends JudgmentRuntimeExtendedDomain> {
  manifest: JudgmentRuntimeManifest<Domain>;
  manifestLock: JudgmentRuntimeManifestLock;
  ownerPersonId?: string | null;
  /** Authorize a selected, materialized policy using caller context supplied by the host. */
  authorizePolicy: (policy: JudgmentRuntimePolicy, context: {
    access: Access | undefined;
    classification: JudgmentRuntimeClassification<Domain>;
  }) => boolean;
  now?: () => Date;
  id?: () => string;
}

export class JudgmentResolutionService<Access = unknown, Domain extends JudgmentRuntimeExtendedDomain = JudgmentRuntimeExtendedDomain> {
  private readonly manifestDigest: string;

  constructor(private readonly options: JudgmentResolutionServiceOptions<Access, Domain>) {
    try {
      this.manifestDigest = validateManifest(options.manifest, options.manifestLock);
    } catch (error) {
      throw new JudgmentResolutionError('judgment_manifest_invalid', error instanceof Error ? error.message : String(error), 500);
    }
  }

  hasHostBinding(adapterId: string, adapterVersion: string): boolean {
    return this.options.manifest.host_bindings.some(
      (binding) => binding.adapter_id === adapterId && binding.adapter_version === adapterVersion,
    );
  }

  resolve(rawInput: Record<string, unknown> = {}, {
    access, hostBinding, clientCapabilities = [],
  }: {
    access?: Access;
    /** Verified by the calling host before invoking the service. */
    hostBinding?: JudgmentRuntimeHostBinding;
    clientCapabilities?: string[];
  } = {}) {
    const { manifest, ownerPersonId = null, authorizePolicy, now = () => new Date(), id = () => `jr_${randomUUID()}` } = this.options;
    const input = validateRuntimeInput(rawInput, manifest);
    if (hostBinding?.status !== 'managed' || !this.hasHostBinding(hostBinding.adapter_id, hostBinding.adapter_version)) {
      throw new JudgmentResolutionError('judgment_host_binding_untrusted', 'verified, registered host binding is required', 403);
    }

    const reconciliation = reconcileModelInterpretation(input, manifest);
    const classification = reconciliation.classification;
    const applicablePolicies: JudgmentRuntimePolicy[] = [];
    if (reconciliation.status !== 'needs_classification' && classification) {
      const dags = new Map(manifest.dags.map((dag) => [dag.id, dag]));
      const policies = new Map(manifest.policies.map((policy) => [policy.id, policy]));
      const policyIds = new Set(selectedDags(classification, manifest).flatMap((dagId) => dags.get(dagId)?.policy_ids ?? []));
      for (const policyId of policyIds) {
        const policy = policies.get(policyId);
        if (!policy) continue;
        const materialized = materializePolicy(policy, ownerPersonId);
        if (authorizePolicy(materialized, { access, classification }) === true) applicablePolicies.push(materialized);
      }
    }

    const plan = resolveJudgmentRuntimeCore({ input, manifest, applicablePolicies, ownerPersonId, clientCapabilities });
    const planValue = {
      turn_id: input.turn_id,
      session_ref: input.conversation_context.session_ref,
      context_digest: rawInput.conversation_context === undefined ? null : sha256Hex(canonicalJson(rawInput.conversation_context)),
      status: plan.status,
      autonomy_decision: plan.autonomy_decision,
      autonomy_reason_code: plan.autonomy_reason_code,
      allowed_runtime_escalation_reasons: plan.allowed_runtime_escalation_reasons,
      autonomy_policy_ids: plan.autonomy_policy_ids,
      runtime_version: manifest.runtime_version,
      manifest_digest: this.manifestDigest,
      host_binding: {
        adapter_id: hostBinding.adapter_id,
        adapter_version: hostBinding.adapter_version,
        status: 'managed' as const,
        enforcement_level: 'host_contract' as const,
      },
      project_code: input.project_code,
      classification: plan.reconciliation.classification,
      classification_evidence: plan.reconciliation.evidence,
      classification_assurance: plan.reconciliation.assurance,
      reconciliation_reasons: plan.reconciliation.reasons,
      selected_dag_ids: plan.selected_dag_ids,
      applicable_policies: plan.applicable_policies,
      suppressed_policies: plan.suppressed_policies,
      required_capabilities: plan.required_capabilities,
      active_nodes: plan.active_nodes,
      active_edges: plan.active_edges,
      active_node_definitions: plan.active_node_definitions,
      unresolved: plan.unresolved,
      rationale: plan.rationale,
    };
    return {
      resolution_id: id(),
      resolved_at: now().toISOString(),
      request_digest: computeRequestDigest(rawInput),
      ...planValue,
      plan_digest: sha256Hex(canonicalJson(planValue)),
    };
  }
}
