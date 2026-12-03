import {
  classify,
  reconcileModelInterpretation,
  resolveJudgmentRuntimeCore,
  selectedDags,
  validateManifest,
  validateRuntimeInput,
  type JudgmentRuntimeClassification,
  type JudgmentRuntimeCoreInput,
  type JudgmentRuntimeDomain,
  type JudgmentRuntimeExtendedDomain,
  type JudgmentRuntimeInput,
  type JudgmentRuntimeManifest,
  type JudgmentRuntimeManifestLock,
  type JudgmentRuntimeResolutionPlan,
  type JudgmentRuntimeStatus,
} from '@unson/brainbase-mcp/judgment-runtime-resolution';

declare const manifest: JudgmentRuntimeManifest;
declare const lock: JudgmentRuntimeManifestLock;
declare const rawInput: unknown;

const manifestDigest: string = validateManifest(manifest, lock);
const normalizedInput: JudgmentRuntimeInput = validateRuntimeInput(rawInput, manifest);
const plan: JudgmentRuntimeResolutionPlan = resolveJudgmentRuntimeCore({
  input: normalizedInput,
  manifest,
  applicablePolicies: [],
  ownerPersonId: null,
  clientCapabilities: [],
});
const status: JudgmentRuntimeStatus = plan.status;

const domainLabels: Record<JudgmentRuntimeDomain, string> = {
  general: 'General',
  knowledge: 'Knowledge',
  personal_judgment: 'Personal judgment',
  engineering: 'Engineering',
  organization: 'Organization',
  operations: 'Operations',
};

const resolveLegacy: (args: JudgmentRuntimeCoreInput) => JudgmentRuntimeResolutionPlan = resolveJudgmentRuntimeCore;
const legacyArgs: Parameters<typeof resolveJudgmentRuntimeCore>[0] = { input: normalizedInput, manifest };
const legacyResult: ReturnType<typeof resolveJudgmentRuntimeCore> = resolveJudgmentRuntimeCore(legacyArgs);
const readLegacyInput: (input: unknown, config: JudgmentRuntimeManifest) => JudgmentRuntimeInput = validateRuntimeInput;
const legacyLabels = resolveLegacy({ input: readLegacyInput(rawInput, manifest), manifest })
  .reconciliation.classification?.domains.map((domain) => domainLabels[domain]);

type Extended = JudgmentRuntimeExtendedDomain;
const extendedManifest: JudgmentRuntimeManifest<Extended> = {
  ...manifest,
  selectors: {
    ...manifest.selectors,
    domain_order: [...manifest.selectors.domain_order, 'judgment_history', 'personal_knowledge'],
    domain_dags: { ...manifest.selectors.domain_dags, judgment_history: 'history', personal_knowledge: 'knowledge' },
  },
  semantic_matchers: {
    ...manifest.semantic_matchers,
    domains: {
      ...manifest.semantic_matchers.domains,
      judgment_history: ['past decisions'],
      personal_knowledge: ['my notes'],
    },
  },
};
const readClassification: JudgmentRuntimeClassification<Extended> = {
  intent: 'answer', domains: ['judgment_history', 'personal_knowledge'],
  action_kind: 'read', risk: 'low', confidence: 'confirmed', signals: [],
};
const normalizedReadInput: JudgmentRuntimeInput<Extended> = validateRuntimeInput(rawInput, extendedManifest);
const extendedInput: JudgmentRuntimeInput<Extended> = {
  ...normalizedReadInput,
  conversation_context: {
    ...normalizedReadInput.conversation_context,
    prior_receipts: [{
      turn_id: 'previous', resolution_id: 'receipt', request_digest: 'request', context_digest: null,
      plan_digest: 'plan', classification: readClassification, selected_dag_ids: ['history'],
    }],
  },
  model_interpretation: readClassification,
};
const extendedPlan: JudgmentRuntimeResolutionPlan<Extended> = resolveJudgmentRuntimeCore({
  input: extendedInput, manifest: extendedManifest,
});
const extendedLabels: Record<Extended, string> = {
  ...domainLabels, judgment_history: 'Judgment history', personal_knowledge: 'Personal knowledge',
};
const readLabels = extendedPlan.reconciliation.classification?.domains.map((domain) => extendedLabels[domain]);

validateManifest(extendedManifest, lock);
classify(extendedInput, extendedManifest);
reconcileModelInterpretation(extendedInput, extendedManifest);
selectedDags(readClassification, extendedManifest);

const inferredLegacyLabels = legacyResult.reconciliation.classification?.domains.map((domain) => domainLabels[domain]);
void legacyLabels;
void inferredLegacyLabels;
void readLabels;
void manifestDigest;
void status;

// The build installs the public declaration at the package subpath. Check its
// callable exports against the implementation declaration in both directions.
type PublicModule = typeof import('@unson/brainbase-mcp/judgment-runtime-resolution');
type GeneratedModule = typeof import('../dist/judgment-runtime-resolution.js');
declare const publicModule: PublicModule;
declare const generatedModule: GeneratedModule;
const publicFromGenerated: PublicModule = generatedModule;
const generatedFromPublic: Pick<GeneratedModule, keyof PublicModule> = publicModule;
void publicFromGenerated;
void generatedFromPublic;
