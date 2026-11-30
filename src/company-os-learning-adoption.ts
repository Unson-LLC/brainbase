import { createHash } from 'node:crypto';
import {
  assertFoundationCatalog,
  cloneFoundationCatalog,
  cloneFoundationDefinition,
  digestFoundationDefinition,
  findFoundationRecord,
  findLatestFoundationRecord,
  foundationCatalogOrEmpty,
  foundationKey,
  nextFoundationRevision,
} from './foundation-catalog.js';
import type {
  CompanyOsEvaluationRecord,
  EvaluationAccessContext,
  CompanyOsEvaluationStore
} from './company-os-evaluation.js';
import type {
  FoundationDefinition,
  FoundationScope,
  ModelDefinition,
  FoundationAcl
} from './ontology-foundation.js';
import { validateFoundationDefinition } from './ontology-foundation.js';
import type { FoundationStoreContext } from './foundation-store.js';
import type { PersonalOs } from './types.js';
import { loadPersonalOs, mutatePersonalOsWithSidecar, readPersonalOsSidecar } from './ssot.js';

/**
 * Learning adoption is an append-only ledger over the existing canonical
 * aggregate.  It does not promote a candidate to truth and it does not
 * mutate a running judgment.  Foundation target revisions are appended to
 * Graph v2; the ledger stores only the references and decision evidence.
 */
export const COMPANY_OS_LEARNING_ADOPTION_CONTRACT_VERSION = '0.2.0' as const;
export const COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION = 1 as const;
/**
 * Stable identity for a canonical adoption record when it crosses a
 * knowledge boundary. This is deliberately separate from the catalog
 * version and from the adopted foundation target revision.
 */
export const COMPANY_OS_LEARNING_ADOPTION_LOCATOR_SCHEMA = 'company-os-learning-adoption-record.v1' as const;
export const COMPANY_OS_LEARNING_ADOPTION_SIDECAR = 'evidence/company-os-learning-adoption.json' as const;

export type LearningTargetKind = 'world_model' | 'judgment_method' | 'execution_method' | 'objective';
export type LearningFindingKind = 'measurement_error' | 'execution_difference' | 'external_change' | 'other';
export type LearningValidationConclusion = 'supported' | 'partially_supported' | 'indeterminate' | 'rejected';
export type LearningModelDisposition = 'unchanged' | 'revise' | 'refuted' | 'indeterminate';
/**
 * `append_revision` appends the next revision of the same logical target.
 * `retire_and_supersede` appends a retired revision of the current target and
 * formally adopts a new logical successor at revision 1 in the same commit.
 * A candidate without an explicit operation is an `append_revision`.
 */
export type LearningAdoptionOperation = 'append_revision' | 'retire_and_supersede';
export const LEARNING_ADOPTION_OPERATIONS: readonly LearningAdoptionOperation[] = ['append_revision', 'retire_and_supersede'];

/**
 * Review promise carried by a candidate and copied into the adoption receipt.
 * The adoption receipt must read back exactly the candidate's promise.
 */
export interface LearningReviewPromiseV1 {
  readonly metric: string;
  readonly threshold: string;
  /** RFC3339 timestamp with an explicit offset, e.g. 2026-12-14T18:00:00+09:00. */
  readonly reviewDate: string;
  readonly onBreachAction: string;
}

export interface LearningTargetReference {
  readonly kind: LearningTargetKind;
  readonly id: string;
  readonly revision: string;
  readonly digest: string;
  /** Foundation targets identify the canonical Graph type explicitly. */
  readonly foundationType?: FoundationDefinition['type'];
}

export interface LearningTargetVersion {
  readonly target: LearningTargetReference;
  readonly reference: LearningTargetReference;
  readonly definition: unknown;
  readonly acl: FoundationAcl;
  readonly scope: FoundationScope;
  /**
   * Optional lifecycle reported by a provider whose Graph row lifecycle is
   * separate from the Foundation adoptionState. When present it is checked.
   */
  readonly graphLifecycle?: 'active' | 'retired';
}

export interface LearningCandidateReference {
  readonly id: string;
  readonly digest: string;
}

/**
 * Stable locator for a canonical adoption record. `contentDigest` is the
 * digest of the complete adoption record; it is not a catalog version and it
 * is not the revision of the target adopted by that record.
 */
export interface LearningAdoptionLocator {
  readonly id: string;
  readonly schema: typeof COMPANY_OS_LEARNING_ADOPTION_LOCATOR_SCHEMA;
  readonly contentDigest: string;
}

export interface LearningEvaluationReference {
  readonly id: string;
  readonly digest: string;
}

export interface LearningCompetingModel {
  readonly ref?: string;
  readonly hypothesis: string;
  readonly comparison: string;
}

export interface LearningCandidateInput {
  readonly id: string;
  readonly sourceEvaluationRef: LearningEvaluationReference;
  readonly target: LearningTargetReference;
  /** Opaque proposed change. Target providers validate and materialize it. */
  readonly proposedChange: unknown;
  readonly grounds: readonly string[];
  readonly counterexamples: readonly string[];
  readonly uncertainty: readonly string[];
  readonly applicability: FoundationScope;
  readonly createdAt: string;
  /** Explicit refutation record IDs from the prior model revision addressed by this candidate. */
  readonly addressedRefutationIds?: readonly string[];
  /** Comparison notes against competing world models or alternative hypotheses. */
  readonly competingModels?: readonly LearningCompetingModel[];
}

export interface LearningCandidate extends LearningCandidateInput {
  readonly version: typeof COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION;
  /**
   * Set when the candidate was created under the versioned contract (0.2.0)
   * with an operation or a review promise. Candidates written before 0.2.0
   * omit it, so their receipts stay readable after an upgrade.
   */
  readonly contractVersion?: string;
  readonly digest: string;
}

export interface LearningFinding {
  readonly kind: LearningFindingKind;
  readonly description: string;
  readonly evidenceRefs: readonly string[];
}

export interface LearningValidationInput {
  readonly id: string;
  readonly candidateRef: LearningCandidateReference;
  readonly findings: readonly LearningFinding[];
  readonly conclusion: LearningValidationConclusion;
  readonly modelDisposition: LearningModelDisposition;
  readonly basis: string;
  readonly validatedAt: string;
}

export interface LearningValidation extends LearningValidationInput {
  readonly version: typeof COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION;
  readonly sourceEvaluationRef: LearningEvaluationReference;
  readonly digest: string;
}

export interface LearningAuthorizationRequest {
  readonly candidate: LearningCandidate;
  readonly validation: LearningValidation;
  readonly target: LearningTargetVersion;
  readonly access: LearningAccessContext;
  /** Prepared post-adoption revisions; present for every adoption made by this contract version. */
  readonly prepared?: LearningTargetRevisionPreparation;
  /** Digest of the complete adoption subject the decision is bound to. */
  readonly subjectDigest?: string;
  /** Present for adoption sets: digest of the exact set the item belongs to. */
  readonly bundleDigest?: string;
}

export interface LearningAuthorizationDecision {
  readonly status: 'authorized' | 'denied';
  readonly authorizationId: string;
  readonly authorizedBy: string;
  readonly reason?: string;
  readonly decidedAt: string;
  /**
   * When an authorization provider binds its decision to a subject, it echoes
   * the subject digest it approved. A mismatch is rejected. It is required
   * for candidates with an explicit operation and for adoption sets.
   */
  readonly subjectDigest?: string;
  /** Required for adoption sets: the bundle digest the decision approved. */
  readonly bundleDigest?: string;
}

export interface LearningAdoptionAuthorizationPort {
  authorize(request: LearningAuthorizationRequest): Promise<LearningAuthorizationDecision> | LearningAuthorizationDecision;
}

/**
 * A host adapter can expose this port to a knowledge reader. Implementations
 * must re-read the canonical adoption record before returning its locator.
 */
export interface LearningAdoptionLocatorReadPort {
  read(input: {
    readonly locator: LearningAdoptionLocator;
    readonly access: LearningAccessContext;
  }): Promise<LearningAdoptionLocator | null>;
}

export interface LearningTargetRevisionPreparationInput {
  readonly candidate: LearningCandidate;
  readonly validation: LearningValidation;
  readonly current: LearningTargetVersion;
}

export interface LearningTargetRevisionPreparation {
  readonly target: LearningTargetReference;
  readonly reference: LearningTargetReference;
  readonly definition: unknown;
  readonly acl: FoundationAcl;
  readonly scope: FoundationScope;
  /** Omitted by legacy providers; treated as `append_revision`. */
  readonly operation?: LearningAdoptionOperation;
  /** Required for `retire_and_supersede`: the new logical successor at revision 1. */
  readonly successor?: LearningTargetSuccessorPreparation;
}

export interface LearningTargetSuccessorPreparation {
  readonly reference: LearningTargetReference;
  readonly definition: unknown;
  readonly acl: FoundationAcl;
  readonly scope: FoundationScope;
}

/**
 * Target providers perform external reads and authorization before the SSOT
 * lock.  `commitRevision` is deliberately synchronous and pure: it receives
 * the aggregate held by the lock and must fail closed when the expected
 * revision no longer matches.  It must not call a network or re-enter SSOT.
 */
export interface LearningTargetPort {
  readCurrent(reference: LearningTargetReference, access: LearningAccessContext): Promise<LearningTargetVersion | null>;
  read(reference: LearningTargetReference, access: LearningAccessContext): Promise<LearningTargetVersion | null>;
  prepareRevision(input: LearningTargetRevisionPreparationInput): Promise<LearningTargetRevisionPreparation> | LearningTargetRevisionPreparation;
  commitRevision(input: {
    readonly currentAggregate: PersonalOs;
    readonly expectedCurrent: LearningTargetVersion;
    readonly prepared: LearningTargetRevisionPreparation;
  }): {
    readonly nextAggregate: PersonalOs;
    readonly adopted: LearningTargetVersion;
    /** Required when the prepared operation is `retire_and_supersede`. */
    readonly successor?: LearningTargetVersion;
  };
}

export interface LearningAccessContext extends FoundationStoreContext {
  readonly principal: string;
}

export interface LearningEvaluationPort {
  read(id: string, access: EvaluationAccessContext): Promise<CompanyOsEvaluationRecord | null>;
}

/**
 * The execution host owns run receipts.  The adoption ledger stores only the
 * exact receipt reference; it never accepts a caller-supplied receipt body.
 * A host must re-read the receipt with its current authorization boundary and
 * return the exact target version that the run actually used.
 */
export interface LearningRunReceiptReference {
  readonly id: string;
  readonly digest: string;
}

export interface LearningRunReceipt {
  readonly id: string;
  readonly runId: string;
  readonly runPhase: 'actual';
  readonly adoptedTarget: LearningTargetReference;
  readonly digest: string;
}

export interface LearningRunReceiptPort {
  read(reference: LearningRunReceiptReference, access: LearningAccessContext): Promise<LearningRunReceipt | null>;
}

export interface LearningAdoptionStoreOptions {
  readonly dataDir: string;
  readonly evaluation: LearningEvaluationPort;
  readonly target: LearningTargetPort;
  /** Optional for planned-only consumers; required to record/read actual use. */
  readonly runReceipt?: LearningRunReceiptPort;
  readonly authorization?: LearningAdoptionAuthorizationPort;
  readonly now?: () => string;
}

export interface CreateLearningCandidateRequest extends LearningCandidateInput {
  readonly access: LearningAccessContext;
}

export interface CreateLearningValidationRequest extends LearningValidationInput {
  readonly access: LearningAccessContext;
}

export interface AdoptLearningCandidateRequest {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly candidateRef: LearningCandidateReference;
  readonly validationRef: LearningCandidateReference;
  readonly access: LearningAccessContext;
}

export interface LearningAdoptionRecord {
  readonly version: typeof COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION;
  readonly contractVersion?: string;
  readonly id: string;
  readonly idempotencyKey: string;
  readonly requestDigest: string;
  readonly candidateRef: LearningCandidateReference;
  readonly validationRef: LearningCandidateReference;
  readonly previousTarget: LearningTargetReference;
  /** For `retire_and_supersede`, the retired revision of the previous logical target. */
  readonly adoptedTarget: LearningTargetReference;
  readonly authorization: LearningAuthorizationDecision;
  /** Adoption does not change the epistemic state of the target. */
  readonly targetValidationState?: ModelDefinition['validationState'];
  /** Omitted by records written before contract 0.2.0; read as `append_revision`. */
  readonly operation?: LearningAdoptionOperation;
  /**
   * Versioned replacement reference for `retire_and_supersede`: the exact
   * successor revision. The retired side is `adoptedTarget`; the replaced
   * approved revision is `previousTarget`. No Graph relation edge is created.
   */
  readonly successorTarget?: LearningTargetReference;
  /** Digest of the adoption subject the authorization decision is bound to. */
  readonly subjectDigest?: string;
  readonly sourceEvaluationRef?: LearningEvaluationReference;
  readonly reviewPromiseV1?: LearningReviewPromiseV1;
  readonly addressedRefutationIds?: readonly string[];
  /** Principal that executed the commit; the approver is `authorization.authorizedBy`. */
  readonly executedBy?: string;
  /** Present when this adoption was committed as part of an adoption set. */
  readonly adoptionSetId?: string;
  readonly bundleDigest?: string;
  readonly adoptedAt: string;
  readonly digest: string;
}

/** Subject an authorization decision is bound to; see `digestLearningAdoptionSubject`. */
export interface LearningAdoptionSubject {
  readonly operation: LearningAdoptionOperation;
  readonly candidateRef: LearningCandidateReference;
  readonly validationRef: LearningCandidateReference;
  readonly sourceEvaluationRef: LearningEvaluationReference;
  readonly previousTarget: LearningTargetReference;
  readonly adoptedTarget: LearningTargetReference;
  readonly successorTarget?: LearningTargetReference;
  readonly reviewPromiseV1?: LearningReviewPromiseV1;
  readonly addressedRefutationIds?: readonly string[];
}

export interface AdoptLearningCandidateSetItem {
  readonly id: string;
  readonly candidateRef: LearningCandidateReference;
  readonly validationRef: LearningCandidateReference;
}

export interface AdoptLearningCandidateSetRequest {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly items: readonly AdoptLearningCandidateSetItem[];
  readonly access: LearningAccessContext;
}

/** One receipt for a set of adoptions committed atomically under one lock. */
export interface LearningAdoptionSetRecord {
  readonly version: typeof COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION;
  readonly id: string;
  readonly idempotencyKey: string;
  readonly requestDigest: string;
  /** Digest of the ordered item subject digests; every item decision echoes it. */
  readonly bundleDigest: string;
  readonly adoptionRefs: readonly LearningCandidateReference[];
  readonly executedBy: string;
  readonly committedAt: string;
  readonly digest: string;
}

export function digestLearningAdoptionSubject(subject: LearningAdoptionSubject): string {
  return digestJson(subject);
}

/**
 * Project a canonical adoption record into the locator contract used by
 * knowledge adapters.  The full record digest is the content identity; the
 * catalog version and adopted target revision have different meanings.
 */
export function createLearningAdoptionLocator(
  record: Pick<LearningAdoptionRecord, 'id' | 'digest'>
): LearningAdoptionLocator {
  const id = requireId(record?.id, 'adoption locator id');
  if (!isDigest(record?.digest)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'adoption locator requires a sha256 content digest');
  }
  return { id, schema: COMPANY_OS_LEARNING_ADOPTION_LOCATOR_SCHEMA, contentDigest: record.digest };
}

export interface RecordLearningRunUseRequest {
  readonly id: string;
  readonly runId: string;
  readonly adoptionId: string;
  /** planned selects a version; actual proves the running host used it. */
  readonly runPhase: 'planned' | 'actual';
  /** Required for actual; it is read from the host-owned receipt port. */
  readonly receiptRef?: LearningRunReceiptReference;
  readonly access: LearningAccessContext;
}

export interface LearningRunUseRecord {
  readonly version: typeof COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION;
  readonly id: string;
  readonly runId: string;
  readonly adoptionId: string;
  readonly requestDigest: string;
  readonly adoptedTarget: LearningTargetReference;
  readonly runPhase: 'planned' | 'actual';
  readonly receiptRef?: LearningRunReceiptReference;
  readonly usedAt: string;
  readonly digest: string;
}

export interface CompanyOsLearningAdoptionStore {
  createCandidate(request: CreateLearningCandidateRequest): Promise<LearningCandidate>;
  readCandidate(id: string, access: LearningAccessContext): Promise<LearningCandidate | null>;
  createValidation(request: CreateLearningValidationRequest): Promise<LearningValidation>;
  readValidation(id: string, access: LearningAccessContext): Promise<LearningValidation | null>;
  adopt(request: AdoptLearningCandidateRequest): Promise<LearningAdoptionRecord>;
  readAdoption(id: string, access: LearningAccessContext): Promise<LearningAdoptionRecord | null>;
  /** Read the stable locator after the canonical record and its target are revalidated. */
  readAdoptionLocator(id: string, access: LearningAccessContext): Promise<LearningAdoptionLocator | null>;
  /** Resolve an exact locator through the current canonical ACL/target read boundary. */
  readAdoptionByLocator(locator: LearningAdoptionLocator, access: LearningAccessContext): Promise<LearningAdoptionRecord | null>;
  recordRunUse(request: RecordLearningRunUseRequest): Promise<LearningRunUseRecord>;
  readRunUse(id: string, access: LearningAccessContext): Promise<LearningRunUseRecord | null>;
}

/**
 * Store with atomic adoption sets. It extends the existing store contract
 * instead of adding required members to it, so existing implementations of
 * `CompanyOsLearningAdoptionStore` keep type-checking.
 */
export interface CompanyOsLearningAdoptionSetStore extends CompanyOsLearningAdoptionStore {
  /** Adopt several candidates in one atomic commit; any rejection applies none. */
  adoptSet(request: AdoptLearningCandidateSetRequest): Promise<LearningAdoptionSetRecord>;
  readAdoptionSet(id: string, access: LearningAccessContext): Promise<LearningAdoptionSetRecord | null>;
}

export type CompanyOsLearningAdoptionErrorCode =
  | 'invalid_input'
  | 'not_found'
  | 'authorization_denied'
  | 'scope_violation'
  | 'revision_conflict'
  | 'integrity_mismatch'
  | 'invalid_validation'
  | 'unsupported_target'
  | 'corrupt_record'
  | 'readback_mismatch';

export class CompanyOsLearningAdoptionError extends Error {
  readonly code: CompanyOsLearningAdoptionErrorCode;

  constructor(code: CompanyOsLearningAdoptionErrorCode, message: string) {
    super(message);
    this.name = 'CompanyOsLearningAdoptionError';
    this.code = code;
  }
}

interface LearningLedger {
  readonly version: typeof COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION;
  readonly candidates: readonly LearningCandidate[];
  readonly validations: readonly LearningValidation[];
  readonly adoptions: readonly LearningAdoptionRecord[];
  readonly runUses: readonly LearningRunUseRecord[];
  /** Optional so ledgers written before contract 0.2.0 stay readable. */
  readonly adoptionSets?: readonly LearningAdoptionSetRecord[];
}

export function createCompanyOsLearningEvaluationPort(store: Pick<CompanyOsEvaluationStore, 'read'>): LearningEvaluationPort {
  if (!store || typeof store.read !== 'function') {
    throw new TypeError('An evaluation store with read is required');
  }
  return {
    read: (id, access) => store.read(id, access)
  };
}

export function createLocalLearningAdoptionAuthorizationPort(): LearningAdoptionAuthorizationPort {
  return {
    authorize(request) {
      const definition = request.target.definition;
      if (!isRecord(definition) || !isFoundationAcl(definition.acl)) {
        return {
          status: 'denied',
          authorizationId: `denied-${request.candidate.id}`,
          authorizedBy: request.access.principal,
          reason: 'A local authorization decision requires a canonical Foundation ACL',
          decidedAt: new Date().toISOString()
        };
      }
      const acl = definition.acl;
      const allowed = acl.ownerId === request.access.principal || acl.writerIds.includes(request.access.principal);
      return {
        status: allowed ? 'authorized' : 'denied',
        authorizationId: `${request.candidate.id}-${request.validation.id}-${request.target.reference.revision}`,
        authorizedBy: request.access.principal,
        ...(allowed ? {} : { reason: 'Current target ACL does not permit adoption' }),
        decidedAt: new Date().toISOString()
      };
    }
  };
}

export function createCompanyOsLearningAdoptionStore(options: LearningAdoptionStoreOptions): CompanyOsLearningAdoptionSetStore {
  if (!options || !isNonEmptyString(options.dataDir)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'dataDir is required');
  }
  if (!options.evaluation || typeof options.evaluation.read !== 'function') {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'evaluation.read is required');
  }
  if (!options.target || typeof options.target.readCurrent !== 'function' || typeof options.target.read !== 'function'
    || typeof options.target.prepareRevision !== 'function' || typeof options.target.commitRevision !== 'function') {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'a complete target port is required');
  }
  if (options.runReceipt !== undefined && typeof options.runReceipt.read !== 'function') {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'runReceipt.read is required when a run receipt port is provided');
  }
  return new GraphCompanyOsLearningAdoptionStore(options);
}

/**
 * Expose only the exact adoption locator after the store has performed its
 * current ACL, candidate, validation, and canonical target checks.
 */
export function createLearningAdoptionLocatorReadPort(
  store: Pick<CompanyOsLearningAdoptionStore, 'readAdoptionByLocator'>
): LearningAdoptionLocatorReadPort {
  if (!store || typeof store.readAdoptionByLocator !== 'function') {
    throw new TypeError('A learning adoption store with readAdoptionByLocator is required');
  }
  return {
    async read({ locator, access }) {
      const record = await store.readAdoptionByLocator(locator, access);
      return record ? createLearningAdoptionLocator(record) : null;
    }
  };
}

/**
 * Foundation-backed target provider.  It is the concrete OSS path for
 * Objective and world-model revisions.  Judgment/execution method registries
 * belong to a consuming provider and are intentionally unsupported here.
 */
export function createFoundationLearningTargetPort(options: {
  readonly foundationStore: {
    read(reference: { id: string; type: FoundationDefinition['type']; revision: string }, context: FoundationStoreContext): Promise<{ definition: FoundationDefinition; digest: string } | null>;
    readLatest(type: FoundationDefinition['type'], id: string, context: FoundationStoreContext): Promise<{ definition: FoundationDefinition; digest: string } | null>;
  };
}): LearningTargetPort {
  if (!options?.foundationStore) throw new TypeError('foundationStore is required');
  const store = options.foundationStore;
  return {
    async readCurrent(reference, access) {
      const type = foundationTypeForTarget(reference);
      const record = await store.readLatest(type, reference.id, access);
      if (!record || record.definition.revision !== reference.revision || record.digest !== reference.digest) return null;
      return foundationTargetVersion(reference, record.definition, record.digest);
    },
    async read(reference, access) {
      const type = foundationTypeForTarget(reference);
      const record = await store.read({ id: reference.id, type, revision: reference.revision }, access);
      if (!record || record.digest !== reference.digest) return null;
      return foundationTargetVersion(reference, record.definition, record.digest);
    },
    prepareRevision(input) {
      const current = input.current;
      const type = foundationTypeForTarget(current.target);
      const versioned = input.candidate.contractVersion === COMPANY_OS_LEARNING_ADOPTION_CONTRACT_VERSION;
      const operation = versioned ? proposedChangeOperation(input.candidate.proposedChange) : 'append_revision';
      const explicitOperation = versioned && isExplicitOperation(input.candidate.proposedChange);
      if (operation === 'retire_and_supersede') return prepareFoundationSupersession(input, type);
      if (!isRecord(input.candidate.proposedChange) || !isRecord(input.candidate.proposedChange.definition)) {
        throw new CompanyOsLearningAdoptionError('invalid_input', 'Foundation adoption requires proposedChange.definition');
      }
      const proposedDefinition = cloneJson(input.candidate.proposedChange.definition) as FoundationDefinition;
      const proposed = { ...proposedDefinition, revision: nextFoundationRevision(current.reference.revision) } as FoundationDefinition;
      if (proposed.id !== current.reference.id || proposed.type !== type) {
        throw new CompanyOsLearningAdoptionError('revision_conflict', 'Proposed foundation definition changes the logical target');
      }
      const result = validateFoundationDefinition(proposed, { use: 'draft' });
      if (!result.valid) {
        throw new CompanyOsLearningAdoptionError('invalid_input', result.issues.map((issue) => issue.message).join('; '));
      }
      if (!sameJson(proposed.acl, current.acl) || !sameJson(proposed.scope, current.scope)) {
        throw new CompanyOsLearningAdoptionError('authorization_denied', 'Adoption cannot change target ACL or scope');
      }
      if (proposed.type === 'model' && isRecord(current.definition)
        && current.definition.validationState !== undefined
        && proposed.validationState !== current.definition.validationState) {
        throw new CompanyOsLearningAdoptionError('invalid_validation', 'Adoption cannot upgrade or rewrite a Model validation state');
      }
      if (explicitOperation) {
        // The explicit append path keeps the usage and adoption boundary of
        // the current revision; retirement has its own operation.
        assertFoundationBoundaryUnchanged(current.definition, proposed, 'Appended revision');
      }
      const digest = digestFoundationDefinition(proposed);
      return {
        ...(explicitOperation ? { operation: 'append_revision' as const } : {}),
        target: { ...current.target },
        reference: {
          kind: current.target.kind,
          id: proposed.id,
          revision: proposed.revision,
          digest,
          foundationType: proposed.type
        },
        definition: cloneFoundationDefinition(proposed),
        acl: cloneJson(proposed.acl),
        scope: cloneJson(proposed.scope)
      };
    },
    commitRevision(input) {
      const type = foundationTypeForTarget(input.expectedCurrent.target);
      if (input.currentAggregate.graph.version !== 2) {
        throw new CompanyOsLearningAdoptionError('unsupported_target', 'Foundation adoption requires canonical Graph v2');
      }
      if (!isFoundationDefinition(input.prepared.definition) || input.prepared.reference.foundationType !== type) {
        throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'Prepared foundation revision is invalid');
      }
      const catalog = foundationCatalogOrEmpty(input.currentAggregate.graph.foundation);
      const latest = findLatestFoundationRecord(catalog, type, input.expectedCurrent.reference.id);
      if (!latest || latest.definition.revision !== input.expectedCurrent.reference.revision
        || latest.digest !== input.expectedCurrent.reference.digest) {
        throw new CompanyOsLearningAdoptionError('revision_conflict', 'The foundation target changed before adoption commit');
      }
      const preparedFoundationReference = {
        id: input.prepared.reference.id,
        type,
        revision: input.prepared.reference.revision
      };
      const existing = findFoundationRecord(catalog, preparedFoundationReference);
      if (existing && existing.digest !== input.prepared.reference.digest) {
        throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'Prepared foundation revision collides with another digest');
      }
      const supersession = input.prepared.operation === 'retire_and_supersede';
      if (supersession && existing) {
        throw new CompanyOsLearningAdoptionError('revision_conflict', 'The retired revision already exists');
      }
      const nextCatalog = cloneFoundationCatalog(catalog);
      if (!existing) {
        nextCatalog.records.push({
          definition: cloneFoundationDefinition(input.prepared.definition),
          digest: input.prepared.reference.digest
        });
        nextCatalog.latest[foundationKey(preparedFoundationReference)] = {
          id: input.prepared.reference.id,
          type,
          revision: input.prepared.reference.revision
        };
      }
      let successor: LearningTargetVersion | undefined;
      if (supersession) {
        const prepared = input.prepared.successor;
        if (!prepared || !isFoundationDefinition(prepared.definition) || prepared.reference.foundationType !== type
          || prepared.definition.type !== type || prepared.definition.id !== prepared.reference.id
          || prepared.definition.revision !== '1' || prepared.reference.revision !== '1'
          || digestFoundationDefinition(prepared.definition) !== prepared.reference.digest) {
          throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'Prepared successor revision is invalid');
        }
        // The successor is a new logical identity. It must not exist yet.
        if (findLatestFoundationRecord(catalog, type, prepared.reference.id)) {
          throw new CompanyOsLearningAdoptionError('revision_conflict', `Successor ${prepared.reference.id} already exists`);
        }
        const successorKey = { id: prepared.reference.id, type, revision: '1' };
        nextCatalog.records.push({ definition: cloneFoundationDefinition(prepared.definition), digest: prepared.reference.digest });
        nextCatalog.latest[foundationKey(successorKey)] = successorKey;
        successor = {
          target: cloneJson(prepared.reference),
          reference: cloneJson(prepared.reference),
          definition: cloneJson(prepared.definition),
          acl: cloneJson(prepared.acl),
          scope: cloneJson(prepared.scope)
        };
      } else if (input.prepared.successor !== undefined) {
        throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'Only retire_and_supersede may prepare a successor');
      }
      assertFoundationCatalog(nextCatalog);
      return {
        nextAggregate: {
          ...input.currentAggregate,
          graph: { ...input.currentAggregate.graph, foundation: nextCatalog }
        },
        adopted: {
          target: cloneJson(input.prepared.target),
          reference: cloneJson(input.prepared.reference),
          definition: cloneJson(input.prepared.definition),
          acl: cloneJson(input.prepared.acl),
          scope: cloneJson(input.prepared.scope)
        },
        ...(successor ? { successor } : {})
      };
    }
  };
}

class GraphCompanyOsLearningAdoptionStore implements CompanyOsLearningAdoptionSetStore {
  private readonly now: () => string;
  private readonly authorization: LearningAdoptionAuthorizationPort;

  constructor(private readonly options: LearningAdoptionStoreOptions) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.authorization = options.authorization ?? createLocalLearningAdoptionAuthorizationPort();
  }

  async createCandidate(request: CreateLearningCandidateRequest): Promise<LearningCandidate> {
    const access = assertAccess(request.access);
    const input = normalizeCandidateInput(request);
    const evaluation = await this.options.evaluation.read(input.sourceEvaluationRef.id, access);
    if (!evaluation) throw new CompanyOsLearningAdoptionError('not_found', `Evaluation ${input.sourceEvaluationRef.id} was not found`);
    const evaluationDigest = digestEvaluationRecord(evaluation);
    if (evaluationDigest !== input.sourceEvaluationRef.digest) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'Candidate source evaluation digest does not match the canonical record');
    }
    const candidate: LearningCandidate = {
      version: COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION,
      ...input,
      proposedChange: cloneJson(input.proposedChange),
      grounds: [...input.grounds],
      counterexamples: [...input.counterexamples],
      uncertainty: [...input.uncertainty],
      applicability: cloneJson(input.applicability),
      ...(input.addressedRefutationIds !== undefined ? { addressedRefutationIds: [...input.addressedRefutationIds] } : {}),
      ...(input.competingModels !== undefined ? { competingModels: cloneJson(input.competingModels) } : {}),
      ...(usesVersionedContract(input.proposedChange) ? { contractVersion: COMPANY_OS_LEARNING_ADOPTION_CONTRACT_VERSION } : {}),
      digest: ''
    };
    const completeCandidate = { ...candidate, digest: digestLearningRecord({ ...candidate, digest: '' }) };
    let committed: LearningCandidate | undefined;
    await this.mutateLedger(async (ledger) => {
      const existing = ledger.candidates.find((item) => item.id === completeCandidate.id);
      if (existing) {
        if (existing.digest !== completeCandidate.digest) throw new CompanyOsLearningAdoptionError('revision_conflict', `Candidate ${completeCandidate.id} already exists with different content`);
        committed = cloneJson(existing);
        return ledger;
      }
      committed = cloneJson(completeCandidate);
      return { ...ledger, candidates: [...ledger.candidates, completeCandidate] };
    });
    if (!committed) throw new CompanyOsLearningAdoptionError('readback_mismatch', 'Candidate commit did not produce a record');
    const readback = await this.readCandidate(committed.id, access);
    if (!readback || readback.digest !== committed.digest) throw new CompanyOsLearningAdoptionError('readback_mismatch', `Candidate ${committed.id} was not readable after commit`);
    return readback;
  }

  async readCandidate(id: string, access: LearningAccessContext): Promise<LearningCandidate | null> {
    const context = assertAccess(access);
    const candidateId = requireId(id, 'candidate id');
    const ledger = await this.loadLedger();
    const candidate = ledger.candidates.find((item) => item.id === candidateId);
    if (!candidate) return null;
    await this.assertCandidateAccess(candidate, context);
    return cloneJson(candidate);
  }

  async createValidation(request: CreateLearningValidationRequest): Promise<LearningValidation> {
    const access = assertAccess(request.access);
    const input = normalizeValidationInput(request);
    const candidate = await this.readCandidateByReference(input.candidateRef, access);
    if (!candidate) throw new CompanyOsLearningAdoptionError('not_found', `Candidate ${input.candidateRef.id} was not found`);
    assertValidationLogic(input);
    const validation: LearningValidation = {
      version: COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION,
      ...input,
      sourceEvaluationRef: cloneJson(candidate.sourceEvaluationRef),
      findings: cloneJson(input.findings),
      digest: ''
    };
    const completeValidation = {
      ...validation,
      digest: digestLearningRecord({ ...validation, digest: '' })
    };
    let committed: LearningValidation | undefined;
    await this.mutateLedger(async (ledger) => {
      const existing = ledger.validations.find((item) => item.id === completeValidation.id);
      if (existing) {
        if (existing.digest !== completeValidation.digest) throw new CompanyOsLearningAdoptionError('revision_conflict', `Validation ${completeValidation.id} already exists with different content`);
        committed = cloneJson(existing);
        return ledger;
      }
      committed = cloneJson(completeValidation);
      return { ...ledger, validations: [...ledger.validations, completeValidation] };
    });
    if (!committed) throw new CompanyOsLearningAdoptionError('readback_mismatch', 'Validation commit did not produce a record');
    const readback = await this.readValidation(committed.id, access);
    if (!readback || readback.digest !== committed.digest) throw new CompanyOsLearningAdoptionError('readback_mismatch', `Validation ${committed.id} was not readable after commit`);
    return readback;
  }

  async readValidation(id: string, access: LearningAccessContext): Promise<LearningValidation | null> {
    const context = assertAccess(access);
    const validationId = requireId(id, 'validation id');
    const ledger = await this.loadLedger();
    const validation = ledger.validations.find((item) => item.id === validationId);
    if (!validation) return null;
    const candidate = await this.readCandidateByReference(validation.candidateRef, context);
    if (!candidate) throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Validation ${validation.id} points to an unreadable candidate`);
    if (!sameRefDigest(candidate.sourceEvaluationRef, validation.sourceEvaluationRef)) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Validation ${validation.id} source evaluation changed`);
    }
    assertValidationLogic(validation);
    return cloneJson(validation);
  }

  async adopt(request: AdoptLearningCandidateRequest): Promise<LearningAdoptionRecord> {
    const access = assertAccess(request.access);
    const id = requireId(request.id, 'adoption id');
    const idempotencyKey = requireId(request.idempotencyKey, 'idempotencyKey');
    const candidateRef = normalizeRecordReference(request.candidateRef, 'candidateRef');
    const validationRef = normalizeRecordReference(request.validationRef, 'validationRef');
    // Records written before contract 0.2.0 keep their principal-only request
    // digest. Versioned adoptions also bind the trusted scope of the actor.
    const legacyRequestDigest = digestJson({ id, idempotencyKey, candidateRef, validationRef, principal: access.principal });
    const scopedRequestDigest = digestJson({ id, idempotencyKey, candidateRef, validationRef, principal: access.principal, scope: access.scope ?? null });
    const expectedRequestDigest = (record: LearningAdoptionRecord) => {
      // Early 0.2.0 receipts carried an operation but no version marker.
      const versioned = record.contractVersion === undefined
        ? record.operation !== undefined
        : record.contractVersion === COMPANY_OS_LEARNING_ADOPTION_CONTRACT_VERSION;
      return versioned ? scopedRequestDigest : legacyRequestDigest;
    };

    const existing = await this.findAdoptionByIdempotencyKey(idempotencyKey, access);
    if (existing) {
      if (existing.requestDigest !== expectedRequestDigest(existing)) throw new CompanyOsLearningAdoptionError('revision_conflict', `Adoption key ${idempotencyKey} was used with different content`);
      return existing;
    }

    const item = await this.prepareAdoption({ id, candidateRef, validationRef }, access);
    await this.authorizeAdoption(item, access);
    const requestDigest = item.versioned ? scopedRequestDigest : legacyRequestDigest;

    let committed: LearningAdoptionRecord | undefined;
    await this.mutateLedger(async (ledger, currentAggregate) => {
      const sameKey = ledger.adoptions.find((entry) => entry.idempotencyKey === idempotencyKey);
      if (sameKey) {
        if (sameKey.requestDigest !== expectedRequestDigest(sameKey)) throw new CompanyOsLearningAdoptionError('revision_conflict', `Adoption key ${idempotencyKey} was used with different content`);
        committed = cloneJson(sameKey);
        return { ledger, nextAggregate: currentAggregate };
      }
      const result = this.commitAdoption(ledger, currentAggregate, item, { idempotencyKey, requestDigest, executedBy: access.principal });
      committed = result.record;
      return {
        ledger: { ...ledger, adoptions: [...ledger.adoptions, result.record] },
        nextAggregate: result.nextAggregate
      };
    });
    if (!committed) throw new CompanyOsLearningAdoptionError('readback_mismatch', 'Adoption commit did not produce a record');
    const readback = await this.readAdoption(committed.id, access);
    if (!readback || readback.digest !== committed.digest) throw new CompanyOsLearningAdoptionError('readback_mismatch', `Adoption ${committed.id} was not readable after commit`);
    return readback;
  }

  async adoptSet(request: AdoptLearningCandidateSetRequest): Promise<LearningAdoptionSetRecord> {
    const access = assertAccess(request.access);
    const id = requireId(request.id, 'adoption set id');
    const idempotencyKey = requireId(request.idempotencyKey, 'idempotencyKey');
    if (!Array.isArray(request.items) || request.items.length === 0) {
      throw new CompanyOsLearningAdoptionError('invalid_input', 'adoption set requires at least one item');
    }
    const items = request.items.map((item, index) => ({
      id: requireId(item?.id, `items[${index}].id`),
      candidateRef: normalizeRecordReference(item?.candidateRef, `items[${index}].candidateRef`),
      validationRef: normalizeRecordReference(item?.validationRef, `items[${index}].validationRef`)
    }));
    uniqueIds(items, 'adoption set item');
    if (new Set(items.map((item) => item.candidateRef.id)).size !== items.length) {
      throw new CompanyOsLearningAdoptionError('invalid_input', 'adoption set cannot adopt the same candidate twice');
    }
    const requestDigest = digestJson({
      id,
      idempotencyKey,
      items,
      principal: access.principal,
      scope: access.scope ?? null
    });

    const existing = await this.findAdoptionSetByIdempotencyKey(idempotencyKey, access);
    if (existing) {
      if (existing.requestDigest !== requestDigest) throw new CompanyOsLearningAdoptionError('revision_conflict', `Adoption set key ${idempotencyKey} was used with different content`);
      return existing;
    }

    const prepared: PreparedAdoption[] = [];
    for (const item of items) prepared.push(await this.prepareAdoption(item, access));
    const targetKeys = prepared.flatMap((item) => [
      foundationTargetKey(item.target.reference),
      ...(item.prepared.successor ? [foundationTargetKey(item.prepared.successor.reference)] : [])
    ]);
    if (new Set(targetKeys).size !== targetKeys.length) {
      throw new CompanyOsLearningAdoptionError('revision_conflict', 'adoption set items touch the same logical target');
    }
    // The bundle digest binds every item decision to this exact set, so
    // individually approved items cannot be reassembled into another set.
    const bundleDigest = digestJson({ id, idempotencyKey, subjects: prepared.map((item) => item.subjectDigest) });
    for (const item of prepared) await this.authorizeAdoption(item, access, bundleDigest);

    let committed: LearningAdoptionSetRecord | undefined;
    await this.mutateLedger(async (ledger, currentAggregate) => {
      const sets = ledger.adoptionSets ?? [];
      const sameKey = sets.find((entry) => entry.idempotencyKey === idempotencyKey);
      if (sameKey) {
        if (sameKey.requestDigest !== requestDigest) throw new CompanyOsLearningAdoptionError('revision_conflict', `Adoption set key ${idempotencyKey} was used with different content`);
        committed = cloneJson(sameKey);
        return { ledger, nextAggregate: currentAggregate };
      }
      if (sets.some((entry) => entry.id === id)) {
        throw new CompanyOsLearningAdoptionError('revision_conflict', `Adoption set ${id} already exists`);
      }
      let aggregate = currentAggregate;
      let nextLedger = ledger;
      const records: LearningAdoptionRecord[] = [];
      for (const item of prepared) {
        const result = this.commitAdoption(nextLedger, aggregate, item, {
          idempotencyKey: `${idempotencyKey}#${item.id}`,
          requestDigest,
          executedBy: access.principal,
          adoptionSetId: id,
          bundleDigest
        });
        records.push(result.record);
        aggregate = result.nextAggregate;
        nextLedger = { ...nextLedger, adoptions: [...nextLedger.adoptions, result.record] };
      }
      const setRecord: LearningAdoptionSetRecord = {
        version: COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION,
        id,
        idempotencyKey,
        requestDigest,
        bundleDigest,
        adoptionRefs: records.map((record) => ({ id: record.id, digest: record.digest })),
        executedBy: access.principal,
        committedAt: this.now(),
        digest: ''
      };
      const complete = { ...setRecord, digest: digestLearningRecord(setRecord) };
      committed = complete;
      return {
        ledger: { ...nextLedger, adoptionSets: [...sets, complete] },
        nextAggregate: aggregate
      };
    });
    if (!committed) throw new CompanyOsLearningAdoptionError('readback_mismatch', 'Adoption set commit did not produce a record');
    const readback = await this.readAdoptionSet(committed.id, access);
    if (!readback || readback.digest !== committed.digest) throw new CompanyOsLearningAdoptionError('readback_mismatch', `Adoption set ${committed.id} was not readable after commit`);
    return readback;
  }

  async readAdoptionSet(id: string, access: LearningAccessContext): Promise<LearningAdoptionSetRecord | null> {
    const context = assertAccess(access);
    const setId = requireId(id, 'adoption set id');
    const ledger = await this.loadLedger();
    const record = (ledger.adoptionSets ?? []).find((item) => item.id === setId);
    if (!record) return null;
    if (digestLearningRecord({ ...record, digest: '' }) !== record.digest) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption set ${setId} digest does not match`);
    }
    const subjects: string[] = [];
    for (const ref of record.adoptionRefs) {
      const adoption = await this.readAdoption(ref.id, context);
      if (!adoption || adoption.digest !== ref.digest || adoption.adoptionSetId !== record.id
        || adoption.bundleDigest !== record.bundleDigest || adoption.requestDigest !== record.requestDigest
        || adoption.idempotencyKey !== `${record.idempotencyKey}#${adoption.id}` || !adoption.subjectDigest) {
        throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption set ${setId} does not match adoption ${ref.id}`);
      }
      subjects.push(adoption.subjectDigest);
    }
    if (digestJson({ id: record.id, idempotencyKey: record.idempotencyKey, subjects }) !== record.bundleDigest) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption set ${setId} bundle digest does not match its adoptions`);
    }
    const members = ledger.adoptions.filter((item) => item.adoptionSetId === record.id).map((item) => item.id).sort();
    if (members.join('\n') !== record.adoptionRefs.map((item) => item.id).sort().join('\n')) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption set ${setId} membership does not match`);
    }
    return cloneJson(record);
  }

  /** Reads and validates one adoption outside the lock. Nothing is written. */
  private async prepareAdoption(
    item: { id: string; candidateRef: LearningCandidateReference; validationRef: LearningCandidateReference },
    access: LearningAccessContext
  ): Promise<PreparedAdoption> {
    const candidate = await this.readCandidateByReference(item.candidateRef, access);
    if (!candidate) throw new CompanyOsLearningAdoptionError('not_found', `Candidate ${item.candidateRef.id} was not found`);
    const validation = await this.readValidationByReference(item.validationRef, access);
    if (!validation) throw new CompanyOsLearningAdoptionError('not_found', `Validation ${item.validationRef.id} was not found`);
    if (!sameRefDigest(validation.candidateRef, item.candidateRef)) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'Validation does not belong to the selected candidate');
    }
    if (!sameRefDigest(candidate.sourceEvaluationRef, validation.sourceEvaluationRef)) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'Candidate and validation do not refer to the same evaluation');
    }
    const versioned = candidate.contractVersion === COMPANY_OS_LEARNING_ADOPTION_CONTRACT_VERSION;
    const operation = versioned ? proposedChangeOperation(candidate.proposedChange) : 'append_revision';
    const reviewPromiseV1 = versioned ? reviewPromiseOf(candidate) : undefined;
    const target = await this.options.target.readCurrent(candidate.target, access);
    if (!target) throw new CompanyOsLearningAdoptionError('revision_conflict', 'The target is not the current exact revision');
    assertScopeAccess(target.scope, access);
    const prepared = await this.options.target.prepareRevision({ candidate, validation, current: target });
    assertPreparedRevision(prepared, target);
    if ((prepared.operation ?? 'append_revision') !== operation) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'Target provider prepared a different operation');
    }
    if (operation === 'retire_and_supersede') {
      if (!prepared.successor || !isTargetReferenceShape(prepared.successor.reference)
        || prepared.successor.reference.kind !== target.reference.kind
        || prepared.successor.reference.foundationType !== target.reference.foundationType
        || prepared.successor.reference.id === target.reference.id || prepared.successor.reference.revision !== '1') {
        throw new CompanyOsLearningAdoptionError('unsupported_target', 'The target provider did not prepare a successor for retire_and_supersede');
      }
      assertScopeAccess(prepared.successor.scope, access);
    } else if (prepared.successor !== undefined) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'append_revision cannot prepare a successor');
    }
    const subject: LearningAdoptionSubject = {
      operation,
      candidateRef: { ...item.candidateRef },
      validationRef: { ...item.validationRef },
      sourceEvaluationRef: cloneJson(candidate.sourceEvaluationRef),
      previousTarget: cloneJson(target.reference),
      adoptedTarget: cloneJson(prepared.reference),
      ...(prepared.successor ? { successorTarget: cloneJson(prepared.successor.reference) } : {}),
      ...(reviewPromiseV1 ? { reviewPromiseV1 } : {}),
      ...(candidate.addressedRefutationIds !== undefined ? { addressedRefutationIds: [...candidate.addressedRefutationIds] } : {})
    };
    return {
      id: item.id,
      candidate,
      validation,
      target,
      prepared,
      operation,
      versioned,
      subject,
      subjectDigest: digestLearningAdoptionSubject(subject),
      decision: undefined
    };
  }

  private async authorizeAdoption(item: PreparedAdoption, access: LearningAccessContext, bundleDigest?: string): Promise<void> {
    const decision = await this.authorization.authorize({
      candidate: item.candidate,
      validation: item.validation,
      target: item.target,
      access,
      prepared: item.prepared,
      subjectDigest: item.subjectDigest,
      ...(bundleDigest ? { bundleDigest } : {})
    });
    assertAuthorizationDecision(decision);
    if (decision.status !== 'authorized') throw new CompanyOsLearningAdoptionError('authorization_denied', decision.reason ?? 'Adoption was denied');
    // A standalone legacy adoption may proceed without a subject-bound decision.
    const bound = item.versioned || bundleDigest !== undefined;
    if (decision.subjectDigest !== undefined ? decision.subjectDigest !== item.subjectDigest : bound) {
      throw new CompanyOsLearningAdoptionError('authorization_denied', 'The authorization decision is not bound to this adoption subject');
    }
    if (decision.bundleDigest !== undefined ? decision.bundleDigest !== bundleDigest : bundleDigest !== undefined) {
      throw new CompanyOsLearningAdoptionError('authorization_denied', 'The authorization decision is not bound to this adoption set');
    }
    item.decision = decision;
  }

  /** Synchronous commit inside the canonical lock. Any throw rolls back the whole mutation. */
  private commitAdoption(
    ledger: LearningLedger,
    currentAggregate: PersonalOs,
    item: PreparedAdoption,
    meta: { idempotencyKey: string; requestDigest: string; executedBy: string; adoptionSetId?: string; bundleDigest?: string }
  ): { record: LearningAdoptionRecord; nextAggregate: PersonalOs } {
    if (!item.decision) throw new CompanyOsLearningAdoptionError('authorization_denied', 'Adoption was not authorized');
    if (ledger.adoptions.some((entry) => entry.id === item.id)) {
      throw new CompanyOsLearningAdoptionError('revision_conflict', `Adoption ${item.id} already exists`);
    }
    if (ledger.adoptions.some((entry) => entry.idempotencyKey === meta.idempotencyKey)) {
      throw new CompanyOsLearningAdoptionError('revision_conflict', `Adoption key ${meta.idempotencyKey} already exists`);
    }
    const { candidate, validation, target, prepared } = item;
    const storedCandidate = ledger.candidates.find((entry) => entry.id === candidate.id);
    const storedValidation = ledger.validations.find((entry) => entry.id === validation.id);
    if (!storedCandidate || storedCandidate.digest !== candidate.digest || !storedValidation || storedValidation.digest !== validation.digest) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'Candidate or validation changed before adoption commit');
    }
    const result = this.options.target.commitRevision({ currentAggregate, expectedCurrent: target, prepared });
    if (!sameRefIdentity(result.adopted.reference, candidate.target) || !sameRefExact(result.adopted.reference, prepared.reference)) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'Adopted target changed the candidate logical identity');
    }
    if (item.operation === 'retire_and_supersede') {
      if (!result.successor || !prepared.successor || !sameRefExact(result.successor.reference, prepared.successor.reference)) {
        throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'Committed successor differs from the prepared successor');
      }
    } else if (result.successor !== undefined) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'append_revision committed an unexpected successor');
    }
    const v2 = item.versioned || meta.adoptionSetId !== undefined;
    const adoption: LearningAdoptionRecord = {
      version: COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION,
      id: item.id,
      idempotencyKey: meta.idempotencyKey,
      requestDigest: meta.requestDigest,
      candidateRef: { id: candidate.id, digest: candidate.digest },
      validationRef: { id: validation.id, digest: validation.digest },
      previousTarget: cloneJson(target.reference),
      adoptedTarget: cloneJson(result.adopted.reference),
      authorization: cloneJson(item.decision),
      ...(isModelDefinition(result.adopted.definition) ? { targetValidationState: result.adopted.definition.validationState } : {}),
      ...(v2 ? {
        contractVersion: COMPANY_OS_LEARNING_ADOPTION_CONTRACT_VERSION,
        operation: item.operation,
        subjectDigest: item.subjectDigest,
        sourceEvaluationRef: cloneJson(item.subject.sourceEvaluationRef),
        executedBy: meta.executedBy,
        ...(item.subject.successorTarget ? { successorTarget: cloneJson(item.subject.successorTarget) } : {}),
        ...(item.subject.reviewPromiseV1 ? { reviewPromiseV1: cloneJson(item.subject.reviewPromiseV1) } : {}),
        ...(item.subject.addressedRefutationIds ? { addressedRefutationIds: [...item.subject.addressedRefutationIds] } : {}),
        ...(meta.adoptionSetId ? { adoptionSetId: meta.adoptionSetId } : {}),
        ...(meta.bundleDigest ? { bundleDigest: meta.bundleDigest } : {})
      } : {}),
      adoptedAt: this.now(),
      digest: ''
    };
    return { record: { ...adoption, digest: digestLearningRecord(adoption) }, nextAggregate: result.nextAggregate };
  }

  async readAdoption(id: string, access: LearningAccessContext): Promise<LearningAdoptionRecord | null> {
    const context = assertAccess(access);
    const adoptionId = requireId(id, 'adoption id');
    const ledger = await this.loadLedger();
    const adoption = ledger.adoptions.find((item) => item.id === adoptionId);
    if (!adoption) return null;
    if (digestLearningRecord({ ...adoption, digest: '' }) !== adoption.digest) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} digest does not match`);
    }
    const candidate = await this.readCandidateByReference(adoption.candidateRef, context);
    if (!candidate) throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} points to an unreadable candidate`);
    const validation = await this.readValidationByReference(adoption.validationRef, context);
    if (!validation) throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} points to an unreadable validation`);
    if (!sameRefDigest(validation.candidateRef, adoption.candidateRef)) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} links a validation for a different candidate`);
    }
    if (!sameRefExact(adoption.previousTarget, candidate.target)
      || !sameRefIdentity(adoption.previousTarget, candidate.target)
      || !sameRefIdentity(adoption.adoptedTarget, candidate.target)) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} changed the candidate target identity`);
    }
    const target = await this.options.target.read(adoption.adoptedTarget, context);
    if (!target || !isTargetReferenceShape(target.reference) || !sameRefExact(target.reference, adoption.adoptedTarget)
      || !sameRefIdentity(target.reference, candidate.target)) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adopted target for ${id} is not readable at its exact revision`);
    }
    await this.assertAdoptionContract(adoption, candidate, target, context);
    void validation;
    return cloneJson(adoption);
  }

  async readAdoptionLocator(id: string, access: LearningAccessContext): Promise<LearningAdoptionLocator | null> {
    const adoption = await this.readAdoption(id, access);
    return adoption ? createLearningAdoptionLocator(adoption) : null;
  }

  async readAdoptionByLocator(locator: LearningAdoptionLocator, access: LearningAccessContext): Promise<LearningAdoptionRecord | null> {
    const normalized = normalizeLearningAdoptionLocator(locator);
    const adoption = await this.readAdoption(normalized.id, access);
    if (!adoption) return null;
    const current = createLearningAdoptionLocator(adoption);
    if (!sameJson(current, normalized)) {
      throw new CompanyOsLearningAdoptionError(
        'integrity_mismatch',
        `Adoption ${normalized.id} does not match the requested canonical locator`
      );
    }
    return adoption;
  }

  async recordRunUse(request: RecordLearningRunUseRequest): Promise<LearningRunUseRecord> {
    const access = assertAccess(request.access);
    if (request.runPhase !== 'planned' && request.runPhase !== 'actual') {
      throw new CompanyOsLearningAdoptionError('invalid_input', 'runPhase must be planned or actual');
    }
    const id = requireId(request.id, 'run-use id');
    const runId = requireId(request.runId, 'run id');
    const adoptionId = requireId(request.adoptionId, 'adoption id');
    const adoption = await this.readAdoption(adoptionId, access);
    if (!adoption) throw new CompanyOsLearningAdoptionError('not_found', `Adoption ${adoptionId} was not found`);
    const receiptRef = request.runPhase === 'actual'
      ? normalizeRunReceiptReference(request.receiptRef)
      : request.receiptRef === undefined
        ? undefined
        : (() => { throw new CompanyOsLearningAdoptionError('invalid_input', 'planned run-use cannot carry a receipt reference'); })();
    if (request.runPhase === 'actual') {
      await this.readAndAssertRunReceipt(receiptRef!, runId, adoption, access);
    }
    const requestDigest = digestJson({ id, runId, adoptionId, runPhase: request.runPhase, receiptRef, principal: access.principal });
    let committed: LearningRunUseRecord | undefined;
    await this.mutateLedger(async (ledger) => {
      const existing = ledger.runUses.find((item) => item.id === id);
      if (existing) {
        if (existing.digest !== digestLearningRecord({ ...existing, digest: '' })) throw new CompanyOsLearningAdoptionError('corrupt_record', `Run use ${id} is corrupt`);
        if (existing.runId !== runId || existing.adoptionId !== adoptionId || existing.requestDigest !== requestDigest) {
          throw new CompanyOsLearningAdoptionError('revision_conflict', `Run-use ${id} already exists with different content`);
        }
        committed = cloneJson(existing);
        return ledger;
      }
      const record: LearningRunUseRecord = {
        version: COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION,
        id,
        runId,
        adoptionId,
        requestDigest,
        adoptedTarget: cloneJson(effectiveAdoptedTarget(adoption)),
        runPhase: request.runPhase,
        ...(receiptRef ? { receiptRef: cloneJson(receiptRef) } : {}),
        usedAt: this.now(),
        digest: ''
      };
      const complete = { ...record, digest: digestLearningRecord(record) };
      committed = complete;
      return { ...ledger, runUses: [...ledger.runUses, complete] };
    });
    if (!committed) throw new CompanyOsLearningAdoptionError('readback_mismatch', 'Run-use commit did not produce a record');
    const readback = await this.readRunUse(committed.id, access);
    if (!readback || readback.digest !== committed.digest) throw new CompanyOsLearningAdoptionError('readback_mismatch', `Run use ${id} was not readable after commit`);
    return readback;
  }

  async readRunUse(id: string, access: LearningAccessContext): Promise<LearningRunUseRecord | null> {
    const context = assertAccess(access);
    const runUseId = requireId(id, 'run-use id');
    const ledger = await this.loadLedger();
    const record = ledger.runUses.find((item) => item.id === runUseId);
    if (!record) return null;
    if (digestLearningRecord({ ...record, digest: '' }) !== record.digest) throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Run use ${id} digest does not match`);
    const adoption = await this.readAdoption(record.adoptionId, context);
    if (!adoption || !sameRefExact(effectiveAdoptedTarget(adoption), record.adoptedTarget)) throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Run use ${id} points to a different adoption`);
    if (record.runPhase === 'actual') {
      if (!record.receiptRef) throw new CompanyOsLearningAdoptionError('corrupt_record', `Actual run use ${id} has no receipt reference`);
      await this.readAndAssertRunReceipt(record.receiptRef, record.runId, adoption, context);
    } else if (record.receiptRef !== undefined) {
      throw new CompanyOsLearningAdoptionError('corrupt_record', `Planned run use ${id} has an unexpected receipt reference`);
    }
    return cloneJson(record);
  }

  private async assertAdoptionContract(
    adoption: LearningAdoptionRecord,
    candidate: LearningCandidate,
    adopted: LearningTargetVersion,
    access: LearningAccessContext
  ): Promise<void> {
    const id = adoption.id;
    const versionedCandidate = candidate.contractVersion === COMPANY_OS_LEARNING_ADOPTION_CONTRACT_VERSION;
    const requiresVersionedReceipt = versionedCandidate || adoption.adoptionSetId !== undefined;
    // Earlier 0.2.0 writers marked candidates and linked set members, but
    // did not put a version marker on the adoption receipt itself.
    const versionedReceipt = adoption.contractVersion === undefined
      ? requiresVersionedReceipt
      : adoption.contractVersion === COMPANY_OS_LEARNING_ADOPTION_CONTRACT_VERSION;
    if (versionedReceipt !== requiresVersionedReceipt) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} contract version differs from its candidate or set`);
    }
    if (!versionedReceipt) {
      if (adoption.operation !== undefined || adoption.successorTarget !== undefined || adoption.subjectDigest !== undefined
        || adoption.reviewPromiseV1 !== undefined || adoption.bundleDigest !== undefined) {
        throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} carries unexpected versioned contract fields`);
      }
      return;
    }
    const operation = versionedCandidate ? proposedChangeOperation(candidate.proposedChange) : 'append_revision';
    if (adoption.operation !== operation) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} operation differs from its candidate`);
    }
    if (!isNonEmptyString(adoption.executedBy) || !adoption.sourceEvaluationRef
      || !sameRefDigest(adoption.sourceEvaluationRef, candidate.sourceEvaluationRef)) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} evaluation or actor evidence is missing`);
    }
    const reviewPromiseV1 = versionedCandidate ? reviewPromiseOf(candidate) : undefined;
    if (!sameJson(adoption.reviewPromiseV1 ?? null, reviewPromiseV1 ?? null)) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} review promise differs from its candidate`);
    }
    if (!sameJson(adoption.addressedRefutationIds ?? null, candidate.addressedRefutationIds ?? null)) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} addressed refutations differ from its candidate`);
    }
    const subject: LearningAdoptionSubject = {
      operation,
      candidateRef: cloneJson(adoption.candidateRef),
      validationRef: cloneJson(adoption.validationRef),
      sourceEvaluationRef: cloneJson(adoption.sourceEvaluationRef),
      previousTarget: cloneJson(adoption.previousTarget),
      adoptedTarget: cloneJson(adoption.adoptedTarget),
      ...(adoption.successorTarget ? { successorTarget: cloneJson(adoption.successorTarget) } : {}),
      ...(reviewPromiseV1 ? { reviewPromiseV1 } : {}),
      ...(candidate.addressedRefutationIds !== undefined ? { addressedRefutationIds: [...candidate.addressedRefutationIds] } : {})
    };
    const subjectDigest = digestLearningAdoptionSubject(subject);
    if (adoption.subjectDigest !== subjectDigest || adoption.authorization.subjectDigest !== subjectDigest) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} is not bound to its authorized subject`);
    }
    if (adoption.adoptionSetId !== undefined
      ? adoption.bundleDigest === undefined || adoption.authorization.bundleDigest !== adoption.bundleDigest
      : adoption.bundleDigest !== undefined) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} is not bound to its adoption set`);
    }
    const adoptedDefinition = adopted.definition;
    if (operation === 'append_revision') {
      if (adoption.successorTarget !== undefined) {
        throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} append_revision carries a successor`);
      }
      return;
    }
    if (!isFoundationDefinitionLike(adoptedDefinition) || adoptedDefinition.adoptionState !== 'retired'
      || (adopted.graphLifecycle !== undefined && adopted.graphLifecycle !== 'retired')) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} retired revision is not retired on readback`);
    }
    if (!adoption.successorTarget || !isTargetReferenceShape(adoption.successorTarget)) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} has no versioned successor reference`);
    }
    const successor = await this.options.target.read(adoption.successorTarget, access);
    if (!successor || !sameRefExact(successor.reference, adoption.successorTarget)
      || !isFoundationDefinitionLike(successor.definition) || successor.definition.adoptionState !== 'approved'
      || (successor.graphLifecycle !== undefined && successor.graphLifecycle !== 'active')) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} successor is not readable as approved at its exact revision`);
    }
    assertScopeAccess(successor.scope, access);
    try {
      assertFoundationBoundaryUnchanged(
        { ...adoptedDefinition, adoptionState: 'approved' },
        successor.definition as FoundationDefinition,
        'Successor'
      );
    } catch {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Adoption ${id} successor boundary differs from the retired model`);
    }
  }

  private async readCandidateByReference(reference: LearningCandidateReference, access: LearningAccessContext): Promise<LearningCandidate | null> {
    const ledger = await this.loadLedger();
    const candidate = ledger.candidates.find((item) => item.id === reference.id);
    if (!candidate) return null;
    if (candidate.digest !== reference.digest) throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Candidate ${reference.id} digest does not match`);
    await this.assertCandidateAccess(candidate, access);
    return cloneJson(candidate);
  }

  private async readValidationByReference(reference: LearningCandidateReference, access: LearningAccessContext): Promise<LearningValidation | null> {
    const ledger = await this.loadLedger();
    const validation = ledger.validations.find((item) => item.id === reference.id);
    if (!validation) return null;
    if (validation.digest !== reference.digest) throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Validation ${reference.id} digest does not match`);
    const candidate = await this.readCandidateByReference(validation.candidateRef, access);
    if (!candidate) return null;
    if (!sameRefDigest(validation.sourceEvaluationRef, candidate.sourceEvaluationRef)) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Validation ${validation.id} source evaluation changed`);
    }
    assertValidationLogic(validation);
    return cloneJson(validation);
  }

  private async assertCandidateAccess(candidate: LearningCandidate, access: LearningAccessContext): Promise<void> {
    const evaluation = await this.options.evaluation.read(candidate.sourceEvaluationRef.id, access);
    if (!evaluation) throw new CompanyOsLearningAdoptionError('not_found', `Evaluation ${candidate.sourceEvaluationRef.id} was not found`);
    if (digestEvaluationRecord(evaluation) !== candidate.sourceEvaluationRef.digest) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Candidate ${candidate.id} source evaluation changed`);
    }
    const target = await this.options.target.read(candidate.target, access);
    if (!target || !isTargetReferenceShape(target.reference) || !sameRefExact(target.reference, candidate.target)
      || !sameRefIdentity(target.reference, candidate.target)) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', `Candidate ${candidate.id} target is not readable at its exact revision`);
    }
    assertScopeAccess(target.scope, access);
    assertScopeAccess(candidate.applicability, access);
  }

  private async readAndAssertRunReceipt(
    reference: LearningRunReceiptReference,
    runId: string,
    adoption: LearningAdoptionRecord,
    access: LearningAccessContext
  ): Promise<LearningRunReceipt> {
    if (!this.options.runReceipt) {
      throw new CompanyOsLearningAdoptionError('unsupported_target', 'Actual run-use requires a host-owned run receipt port');
    }
    const receipt = await this.options.runReceipt.read(reference, access);
    if (!receipt) throw new CompanyOsLearningAdoptionError('not_found', `Run receipt ${reference.id} was not found`);
    if (!isRecord(receipt) || !isTargetReferenceShape(receipt.adoptedTarget)
      || receipt.id !== reference.id || receipt.digest !== reference.digest
      || digestLearningRecord({ ...receipt, digest: '' }) !== receipt.digest
      || receipt.runId !== runId || receipt.runPhase !== 'actual'
      || !sameRefExact(receipt.adoptedTarget, effectiveAdoptedTarget(adoption))) {
      throw new CompanyOsLearningAdoptionError('readback_mismatch', `Run receipt ${reference.id} does not prove exact adopted target use`);
    }
    return receipt;
  }

  private async findAdoptionByIdempotencyKey(key: string, access: LearningAccessContext): Promise<LearningAdoptionRecord | null> {
    const ledger = await this.loadLedger();
    const adoption = ledger.adoptions.find((item) => item.idempotencyKey === key);
    if (!adoption) return null;
    return this.readAdoption(adoption.id, access);
  }

  private async findAdoptionSetByIdempotencyKey(key: string, access: LearningAccessContext): Promise<LearningAdoptionSetRecord | null> {
    const ledger = await this.loadLedger();
    const record = (ledger.adoptionSets ?? []).find((item) => item.idempotencyKey === key);
    if (!record) return null;
    return this.readAdoptionSet(record.id, access);
  }

  private async loadLedger(): Promise<LearningLedger> {
    try {
      await loadPersonalOs(this.options.dataDir);
      return parseLedger(await readPersonalOsSidecar(this.options.dataDir, COMPANY_OS_LEARNING_ADOPTION_SIDECAR));
    } catch (error) {
      if (error instanceof CompanyOsLearningAdoptionError) throw error;
      throw new CompanyOsLearningAdoptionError('corrupt_record', formatError(error));
    }
  }

  private async mutateLedger(
    mutator: (ledger: LearningLedger, current: PersonalOs) => Promise<{ ledger: LearningLedger; nextAggregate?: PersonalOs } | LearningLedger>
  ): Promise<void> {
    try {
      await mutatePersonalOsWithSidecar(this.options.dataDir, COMPANY_OS_LEARNING_ADOPTION_SIDECAR, async (current, sidecarContent) => {
        if (current.graph.version !== 2) throw new CompanyOsLearningAdoptionError('unsupported_target', 'Learning adoption requires canonical Graph v2');
        const ledger = parseLedger(sidecarContent);
        const result = await mutator(ledger, current);
        const nextLedger = isLedgerMutation(result) ? result.ledger : result;
        assertLedger(nextLedger);
        return {
          next: isLedgerMutation(result) ? (result.nextAggregate ?? current) : current,
          sidecarContent: `${JSON.stringify(nextLedger, null, 2)}\n`,
          result: undefined
        };
      });
    } catch (error) {
      if (error instanceof CompanyOsLearningAdoptionError) throw error;
      throw new CompanyOsLearningAdoptionError('corrupt_record', formatError(error));
    }
  }
}

function prepareFoundationSupersession(
  input: LearningTargetRevisionPreparationInput,
  type: FoundationDefinition['type']
): LearningTargetRevisionPreparation {
  const current = input.current;
  const change = input.candidate.proposedChange;
  if (!isRecord(change) || !isRecord(change.retiredDefinition) || !isRecord(change.successor)
    || !isRecord(change.successor.definition)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'retire_and_supersede requires complete retiredDefinition and successor.definition');
  }
  if (!isFoundationDefinition(current.definition)) {
    throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'The current target is not a complete Foundation definition');
  }
  if (current.definition.adoptionState !== 'approved') {
    throw new CompanyOsLearningAdoptionError('revision_conflict', 'Only an approved current revision can be retired and superseded');
  }
  if (current.graphLifecycle !== undefined && current.graphLifecycle !== 'active') {
    throw new CompanyOsLearningAdoptionError('revision_conflict', 'The current Graph lifecycle is not active');
  }
  const revision = nextFoundationRevision(current.reference.revision);
  const expectedRetired = { ...cloneJson(current.definition), revision, adoptionState: 'retired' } as FoundationDefinition;
  if (!sameJson(change.retiredDefinition, expectedRetired)) {
    throw new CompanyOsLearningAdoptionError(
      'revision_conflict',
      'retiredDefinition must be the complete current definition with only the next revision and adoptionState retired'
    );
  }
  const retiredResult = validateFoundationDefinition(expectedRetired, { use: 'draft' });
  if (!retiredResult.valid) {
    throw new CompanyOsLearningAdoptionError('invalid_input', retiredResult.issues.map((issue) => issue.message).join('; '));
  }
  const successor = cloneJson(change.successor.definition) as unknown as FoundationDefinition;
  if (!isFoundationDefinition(successor) || successor.type !== type) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'The successor must be a complete definition of the same Foundation type');
  }
  if (successor.id === current.reference.id) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'The successor must use a new logical id');
  }
  if (successor.revision !== '1') {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'The successor must start at revision 1');
  }
  if (successor.adoptionState !== 'approved') {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'The successor is formally adopted only as approved within this adoption');
  }
  const successorResult = validateFoundationDefinition(successor, { use: 'draft' });
  if (!successorResult.valid) {
    throw new CompanyOsLearningAdoptionError('invalid_input', successorResult.issues.map((issue) => issue.message).join('; '));
  }
  assertFoundationBoundaryUnchanged(current.definition, successor, 'Successor');
  const retiredDigest = digestFoundationDefinition(expectedRetired);
  const successorDigest = digestFoundationDefinition(successor);
  return {
    operation: 'retire_and_supersede',
    target: { ...current.target },
    reference: { kind: current.target.kind, id: expectedRetired.id, revision, digest: retiredDigest, foundationType: type },
    definition: cloneFoundationDefinition(expectedRetired),
    acl: cloneJson(expectedRetired.acl),
    scope: cloneJson(expectedRetired.scope),
    successor: {
      reference: { kind: current.target.kind, id: successor.id, revision: '1', digest: successorDigest, foundationType: type },
      definition: cloneFoundationDefinition(successor),
      acl: cloneJson(successor.acl),
      scope: cloneJson(successor.scope)
    }
  };
}

/**
 * ACL, scope, authorized uses, adoption state, and (for Models) the
 * validation state are not changed by a learning adoption. A retirement is
 * expressed by its own operation.
 */
function assertFoundationBoundaryUnchanged(current: unknown, next: FoundationDefinition, label: string): void {
  if (!isFoundationDefinition(current)) {
    throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'The current target is not a complete Foundation definition');
  }
  if (!sameJson(next.acl, current.acl) || !sameJson(next.scope, current.scope)) {
    throw new CompanyOsLearningAdoptionError('authorization_denied', `${label} cannot change the current ACL or scope`);
  }
  if (!sameJson(next.authorizedUses, current.authorizedUses)) {
    throw new CompanyOsLearningAdoptionError('authorization_denied', `${label} cannot change the current authorized uses`);
  }
  if (next.adoptionState !== current.adoptionState) {
    throw new CompanyOsLearningAdoptionError('invalid_validation', `${label} cannot change the current adoption state`);
  }
  const currentValidation = (current as Partial<ModelDefinition>).validationState;
  const nextValidation = (next as Partial<ModelDefinition>).validationState;
  if (currentValidation !== nextValidation) {
    throw new CompanyOsLearningAdoptionError('invalid_validation', `${label} cannot change the current validation state`);
  }
}

interface PreparedAdoption {
  readonly id: string;
  readonly candidate: LearningCandidate;
  readonly validation: LearningValidation;
  readonly target: LearningTargetVersion;
  readonly prepared: LearningTargetRevisionPreparation;
  readonly operation: LearningAdoptionOperation;
  readonly versioned: boolean;
  readonly subject: LearningAdoptionSubject;
  readonly subjectDigest: string;
  decision: LearningAuthorizationDecision | undefined;
}

/** The version a next run uses: the successor of a supersession, otherwise the adopted revision. */
export function effectiveAdoptedTarget(adoption: Pick<LearningAdoptionRecord, 'adoptedTarget' | 'successorTarget' | 'operation'>): LearningTargetReference {
  if (adoption.operation === 'retire_and_supersede') {
    if (!adoption.successorTarget) {
      throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'A supersession adoption has no successor reference');
    }
    return adoption.successorTarget;
  }
  return adoption.adoptedTarget;
}

function foundationTargetKey(reference: LearningTargetReference): string {
  return JSON.stringify([reference.kind, reference.foundationType ?? null, reference.id]);
}

function isFoundationDefinitionLike(value: unknown): value is FoundationDefinition {
  return isFoundationDefinition(value) && typeof (value as unknown as Record<string, unknown>).adoptionState === 'string';
}

function isExplicitOperation(change: unknown): boolean {
  return isRecord(change) && change.operation !== undefined;
}

/**
 * A candidate uses the versioned (0.2.0) adoption contract when it names an
 * operation or carries a review promise. Review promises did not exist
 * before 0.2.0, so a promise without an operation is still a versioned
 * `append_revision`: its receipt must carry and read back the promise.
 */
function usesVersionedContract(change: unknown): boolean {
  return isExplicitOperation(change) || (isRecord(change) && change.reviewPromiseV1 !== undefined);
}

function isStoredContractVersion(value: unknown): boolean {
  return value === undefined || value === COMPANY_OS_LEARNING_ADOPTION_CONTRACT_VERSION
    || (typeof value === 'string' && /^0\.[01]\.(?:0|[1-9]\d*)$/.test(value));
}

/** Read the operation of a proposed change; an omitted operation is a legacy append. */
export function proposedChangeOperation(change: unknown): LearningAdoptionOperation {
  if (!isRecord(change) || change.operation === undefined) return 'append_revision';
  if (!LEARNING_ADOPTION_OPERATIONS.includes(change.operation)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'proposedChange.operation must be append_revision or retire_and_supersede');
  }
  return change.operation;
}

function normalizeProposedChange(change: unknown): unknown {
  const operation = proposedChangeOperation(change);
  if (!isRecord(change)) return cloneJson(change);
  if (change.reviewPromiseV1 !== undefined) normalizeReviewPromise(change.reviewPromiseV1);
  if (isExplicitOperation(change)) {
    if (operation === 'append_revision' && !isRecord(change.definition)) {
      throw new CompanyOsLearningAdoptionError('invalid_input', 'append_revision requires a complete proposedChange.definition');
    }
    if (operation === 'retire_and_supersede'
      && (!isRecord(change.retiredDefinition) || !isRecord(change.successor) || !isRecord(change.successor.definition))) {
      throw new CompanyOsLearningAdoptionError('invalid_input', 'retire_and_supersede requires complete retiredDefinition and successor.definition');
    }
  }
  return cloneJson(change);
}

function normalizeReviewPromise(value: unknown): LearningReviewPromiseV1 {
  if (!isRecord(value) || !isNonEmptyString(value.metric) || !isNonEmptyString(value.threshold)
    || !isNonEmptyString(value.onBreachAction) || !isRfc3339WithOffset(value.reviewDate)) {
    throw new CompanyOsLearningAdoptionError(
      'invalid_input',
      'reviewPromiseV1 requires metric, threshold, onBreachAction, and an RFC3339 reviewDate with an explicit offset'
    );
  }
  const keys = Object.keys(value).sort();
  if (keys.join(',') !== 'metric,onBreachAction,reviewDate,threshold') {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'reviewPromiseV1 has unknown fields');
  }
  // Stored exactly as approved; the review date is not normalized.
  return { metric: value.metric, threshold: value.threshold, reviewDate: value.reviewDate, onBreachAction: value.onBreachAction };
}

function reviewPromiseOf(candidate: LearningCandidate): LearningReviewPromiseV1 | undefined {
  const change = candidate.proposedChange;
  if (!isRecord(change) || change.reviewPromiseV1 === undefined) return undefined;
  return normalizeReviewPromise(change.reviewPromiseV1);
}

// RFC 3339 §5.6: `T` and `Z` may be lowercase, and the year is any 4 digits.
const RFC3339_WITH_OFFSET = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-](\d{2}):(\d{2}))$/;

export function isRfc3339WithOffset(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = RFC3339_WITH_OFFSET.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  // RFC 3339 §5.6/§5.7: time-second may be 60 for a leap second. Validate the
  // rest of the timestamp with :59, then check the leap second position.
  const leapSecond = second === 60;
  const wallSecond = leapSecond ? 59 : second;
  // Date.UTC maps years 0-99 to 1900-1999; set the full year explicitly.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, wallSecond, 0);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || date.getUTCSeconds() !== wallSecond) {
    return false;
  }
  const utcOffset = match[8].toUpperCase() === 'Z';
  if (!utcOffset && (Number(match[9]) > 23 || Number(match[10]) > 59)) return false;
  if (leapSecond) {
    // A leap second is 23:59:60 UTC on the last day of a month (RFC 3339 §5.7),
    // e.g. 1990-12-31T23:59:60Z or 1990-12-31T15:59:60-08:00.
    const offsetMinutes = utcOffset ? 0 : (match[8].startsWith('-') ? -1 : 1) * (Number(match[9]) * 60 + Number(match[10]));
    const utc = new Date(date.getTime() - offsetMinutes * 60_000);
    const nextSecond = new Date(utc.getTime() + 1000);
    if (utc.getUTCHours() !== 23 || utc.getUTCMinutes() !== 59 || nextSecond.getUTCDate() !== 1) return false;
  }
  return true;
}

export function digestEvaluationRecord(record: CompanyOsEvaluationRecord): string {
  return digestJson(record);
}

function normalizeCandidateInput(request: CreateLearningCandidateRequest): LearningCandidateInput {
  requireId(request.id, 'candidate id');
  const sourceEvaluationRef = normalizeEvaluationReference(request.sourceEvaluationRef);
  const target = normalizeTargetReference(request.target);
  const grounds = normalizeTextArray(request.grounds, 'grounds', true);
  const counterexamples = normalizeTextArray(request.counterexamples, 'counterexamples', false);
  const uncertainty = normalizeTextArray(request.uncertainty, 'uncertainty', true);
  const applicability = normalizeScope(request.applicability);
  requireTimestamp(request.createdAt, 'createdAt');
  const addressedRefutationIds = request.addressedRefutationIds === undefined
    ? undefined
    : normalizeTextArray(request.addressedRefutationIds, 'addressedRefutationIds', false);
  const competingModels = request.competingModels === undefined
    ? undefined
    : normalizeCompetingModels(request.competingModels);
  return {
    id: request.id,
    sourceEvaluationRef,
    target,
    proposedChange: normalizeProposedChange(request.proposedChange),
    grounds,
    counterexamples,
    uncertainty,
    applicability,
    createdAt: request.createdAt,
    ...(addressedRefutationIds !== undefined ? { addressedRefutationIds } : {}),
    ...(competingModels !== undefined ? { competingModels } : {})
  };
}

function normalizeCompetingModels(value: readonly LearningCompetingModel[]): LearningCompetingModel[] {
  if (!Array.isArray(value)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'competingModels must be an array');
  }
  return value.map((item, index) => {
    if (!isRecord(item)) {
      throw new CompanyOsLearningAdoptionError('invalid_input', `competingModels[${index}] must be an object`);
    }
    if (item.ref !== undefined && !isNonEmptyString(item.ref)) {
      throw new CompanyOsLearningAdoptionError('invalid_input', `competingModels[${index}].ref must be a non-empty string when provided`);
    }
    if (!isNonEmptyString(item.hypothesis)) {
      throw new CompanyOsLearningAdoptionError('invalid_input', `competingModels[${index}].hypothesis is required`);
    }
    if (!isNonEmptyString(item.comparison)) {
      throw new CompanyOsLearningAdoptionError('invalid_input', `competingModels[${index}].comparison is required`);
    }
    return {
      ...(item.ref !== undefined ? { ref: item.ref } : {}),
      hypothesis: item.hypothesis,
      comparison: item.comparison
    };
  });
}

function normalizeValidationInput(request: CreateLearningValidationRequest): LearningValidationInput {
  requireId(request.id, 'validation id');
  const candidateRef = normalizeRecordReference(request.candidateRef, 'candidateRef');
  if (!Array.isArray(request.findings)) throw new CompanyOsLearningAdoptionError('invalid_input', 'findings must be an array');
  const findings = request.findings.map((finding, index) => normalizeFinding(finding, index));
  if (!['supported', 'partially_supported', 'indeterminate', 'rejected'].includes(request.conclusion)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'Unknown validation conclusion');
  }
  if (!['unchanged', 'revise', 'refuted', 'indeterminate'].includes(request.modelDisposition)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'Unknown model disposition');
  }
  if (!isNonEmptyString(request.basis)) throw new CompanyOsLearningAdoptionError('invalid_input', 'basis is required');
  requireTimestamp(request.validatedAt, 'validatedAt');
  return { id: request.id, candidateRef, findings, conclusion: request.conclusion, modelDisposition: request.modelDisposition, basis: request.basis, validatedAt: request.validatedAt };
}

function normalizeFinding(finding: LearningFinding, index: number): LearningFinding {
  if (!isRecord(finding) || !['measurement_error', 'execution_difference', 'external_change', 'other'].includes(finding.kind)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', `findings[${index}] has an unknown kind`);
  }
  if (!isNonEmptyString(finding.description)) throw new CompanyOsLearningAdoptionError('invalid_input', `findings[${index}].description is required`);
  return { kind: finding.kind, description: finding.description, evidenceRefs: normalizeTextArray(finding.evidenceRefs, `findings[${index}].evidenceRefs`, false) };
}

function assertValidationLogic(validation: LearningValidationInput): void {
  if (validation.modelDisposition === 'refuted' && !validation.findings.some((finding) => finding.kind !== 'other')) {
    throw new CompanyOsLearningAdoptionError('invalid_validation', 'A prediction gap alone cannot refute a model; causal findings are required');
  }
}

function normalizeEvaluationReference(reference: LearningEvaluationReference): LearningEvaluationReference {
  if (!isRecord(reference) || !isNonEmptyString(reference.id) || !isDigest(reference.digest)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'sourceEvaluationRef requires id and sha256 digest');
  }
  return { id: reference.id, digest: reference.digest };
}

function normalizeTargetReference(reference: LearningTargetReference): LearningTargetReference {
  if (!isRecord(reference) || !['world_model', 'judgment_method', 'execution_method', 'objective'].includes(reference.kind)
    || !isNonEmptyString(reference.id) || !isRevision(reference.revision) || !isDigest(reference.digest)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'target requires kind, id, positive revision, and sha256 digest');
  }
  if (reference.foundationType !== undefined && !['objective', 'variable', 'model', 'constraint'].includes(reference.foundationType)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'target foundationType is invalid');
  }
  if ((reference.kind === 'objective' || reference.kind === 'world_model') && reference.foundationType === undefined) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'Objective/world_model targets require foundationType');
  }
  if ((reference.kind === 'judgment_method' || reference.kind === 'execution_method') && reference.foundationType !== undefined) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'Method targets cannot carry foundationType');
  }
  return cloneJson(reference);
}

function normalizeRecordReference(reference: LearningCandidateReference, label: string): LearningCandidateReference {
  if (!isRecord(reference) || !isNonEmptyString(reference.id) || !isDigest(reference.digest)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', `${label} requires id and sha256 digest`);
  }
  return { id: reference.id, digest: reference.digest };
}

function normalizeLearningAdoptionLocator(value: unknown): LearningAdoptionLocator {
  if (!isRecord(value)
    || value.schema !== COMPANY_OS_LEARNING_ADOPTION_LOCATOR_SCHEMA
    || !isNonEmptyString(value.id)
    || !isDigest(value.contentDigest)) {
    throw new CompanyOsLearningAdoptionError(
      'invalid_input',
      'adoption locator requires id, the registered schema, and a sha256 contentDigest'
    );
  }
  return {
    id: value.id,
    schema: COMPANY_OS_LEARNING_ADOPTION_LOCATOR_SCHEMA,
    contentDigest: value.contentDigest
  };
}

function normalizeRunReceiptReference(reference: LearningRunReceiptReference | undefined): LearningRunReceiptReference {
  if (!isRecord(reference) || !isNonEmptyString(reference.id) || !isDigest(reference.digest)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'actual run-use requires a receiptRef with id and sha256 digest');
  }
  return { id: reference.id, digest: reference.digest };
}

function assertPreparedRevision(prepared: LearningTargetRevisionPreparation, current: LearningTargetVersion): void {
  if (!prepared || !sameRefIdentity(prepared.target, current.target) || !isRevision(prepared.reference.revision)
    || !isDigest(prepared.reference.digest) || prepared.reference.revision === current.reference.revision) {
    throw new CompanyOsLearningAdoptionError('integrity_mismatch', 'Target provider returned an invalid prepared revision');
  }
  if (!sameJson(prepared.reference.kind, current.reference.kind) || prepared.reference.id !== current.reference.id) {
    throw new CompanyOsLearningAdoptionError('revision_conflict', 'Prepared revision changes target identity');
  }
}

function assertAuthorizationDecision(decision: LearningAuthorizationDecision): void {
  if (!decision || !['authorized', 'denied'].includes(decision.status)
    || !isNonEmptyString(decision.authorizationId) || !isNonEmptyString(decision.authorizedBy) || !isNonEmptyString(decision.decidedAt)) {
    throw new CompanyOsLearningAdoptionError('authorization_denied', 'Authorization provider returned an invalid decision');
  }
}

function foundationTypeForTarget(reference: LearningTargetReference): FoundationDefinition['type'] {
  if (reference.kind === 'judgment_method' || reference.kind === 'execution_method' || reference.foundationType === undefined) {
    throw new CompanyOsLearningAdoptionError('unsupported_target', `No OSS Foundation target adapter exists for ${reference.kind}`);
  }
  if (reference.kind === 'objective' && reference.foundationType !== 'objective') {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'Objective target must use Foundation type objective');
  }
  if (reference.kind === 'world_model' && !['model', 'variable'].includes(reference.foundationType)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'World-model target must use Foundation type model or variable');
  }
  return reference.foundationType;
}

function foundationTargetVersion(target: LearningTargetReference, definition: FoundationDefinition, digest: string): LearningTargetVersion {
  return {
    target: cloneJson(target),
    reference: { ...target, id: definition.id, revision: definition.revision, digest, foundationType: definition.type },
    definition: cloneFoundationDefinition(definition),
    acl: cloneJson(definition.acl),
    scope: cloneJson(definition.scope)
  };
}

function isFoundationDefinition(value: unknown): value is FoundationDefinition {
  return isRecord(value) && ['objective', 'variable', 'model', 'constraint'].includes(value.type)
    && isNonEmptyString(value.id) && isRevision(value.revision);
}

function isModelDefinition(value: unknown): value is ModelDefinition {
  return isFoundationDefinition(value) && value.type === 'model' && typeof value.validationState === 'string';
}

function assertAccess(value: LearningAccessContext): LearningAccessContext {
  if (!value || !isNonEmptyString(value.principal)) throw new CompanyOsLearningAdoptionError('authorization_denied', 'A trusted principal is required');
  if (value.scope !== undefined) normalizeScope(value.scope);
  return value;
}

function assertScopeAccess(scope: FoundationScope, access: LearningAccessContext): void {
  if (access.scope === undefined) return;
  if (!scope.subjectIds.some((id) => access.scope?.subjectIds.includes(id))) {
    throw new CompanyOsLearningAdoptionError('scope_violation', `Principal ${access.principal} cannot access the target scope`);
  }
}

function normalizeScope(scope: FoundationScope): FoundationScope {
  if (!isRecord(scope) || !Array.isArray(scope.subjectIds) || scope.subjectIds.length === 0 || !scope.subjectIds.every(isNonEmptyString)
    || !isNonEmptyString(scope.validFrom) || (scope.validUntil !== undefined && !isNonEmptyString(scope.validUntil))) {
    throw new CompanyOsLearningAdoptionError('invalid_input', 'applicability must contain subjectIds and validFrom');
  }
  return cloneJson(scope);
}

function normalizeTextArray(value: readonly string[], label: string, requireOne: boolean): string[] {
  if (!Array.isArray(value) || (requireOne && value.length === 0) || !value.every(isNonEmptyString)) {
    throw new CompanyOsLearningAdoptionError('invalid_input', `${label} must contain ${requireOne ? 'at least one ' : ''}non-empty string`);
  }
  return [...value];
}

function requireTimestamp(value: string, label: string): void {
  if (!isNonEmptyString(value) || Number.isNaN(Date.parse(value))) throw new CompanyOsLearningAdoptionError('invalid_input', `${label} must be an RFC3339 timestamp`);
}

function requireId(value: string, label: string): string {
  if (!isNonEmptyString(value)) throw new CompanyOsLearningAdoptionError('invalid_input', `${label} is required`);
  return value;
}

function isRevision(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d*$/.test(value);
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
}

function isFoundationAcl(value: unknown): value is FoundationAcl {
  return isRecord(value) && isNonEmptyString(value.ownerId) && ['private', 'project', 'organization', 'public'].includes(value.visibility)
    && Array.isArray(value.readerIds) && value.readerIds.every(isNonEmptyString)
    && Array.isArray(value.writerIds) && value.writerIds.every(isNonEmptyString);
}

function sameRefIdentity(left: LearningTargetReference, right: LearningTargetReference): boolean {
  return left.kind === right.kind && left.id === right.id && left.foundationType === right.foundationType;
}

function sameRefExact(left: LearningTargetReference, right: LearningTargetReference): boolean {
  return sameRefIdentity(left, right) && left.revision === right.revision && left.digest === right.digest;
}

function isTargetReferenceShape(value: unknown): value is LearningTargetReference {
  return isRecord(value)
    && ['world_model', 'judgment_method', 'execution_method', 'objective'].includes(value.kind)
    && isNonEmptyString(value.id)
    && isRevision(value.revision)
    && isDigest(value.digest)
    && (value.foundationType === undefined || ['objective', 'variable', 'model', 'constraint'].includes(value.foundationType));
}

function sameRefDigest(left: { id: string; digest: string }, right: { id: string; digest: string }): boolean {
  return left.id === right.id && left.digest === right.digest;
}

function digestLearningRecord(value: unknown): string {
  return digestJson(value);
}

function digestJson(value: unknown): string {
  const serialized = JSON.stringify(canonicalize(value));
  if (serialized === undefined) throw new CompanyOsLearningAdoptionError('invalid_input', 'Value is not JSON serializable');
  return `sha256:${createHash('sha256').update(serialized, 'utf8').digest('hex')}`;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right, 'en')).map(([key, entry]) => [key, canonicalize(entry)]));
  }
  return value;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isLedgerMutation(value: LearningLedger | { ledger: LearningLedger; nextAggregate?: PersonalOs }): value is { ledger: LearningLedger; nextAggregate?: PersonalOs } {
  return isRecord(value) && 'ledger' in value;
}

function parseLedger(content: string | undefined): LearningLedger {
  if (content === undefined || content.trim() === '') return emptyLedger();
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new CompanyOsLearningAdoptionError('corrupt_record', `Learning adoption sidecar is not valid JSON: ${formatError(error)}`);
  }
  try {
    assertLedger(parsed);
    return cloneJson(parsed as LearningLedger);
  } catch (error) {
    if (error instanceof CompanyOsLearningAdoptionError) throw error;
    throw new CompanyOsLearningAdoptionError('corrupt_record', formatError(error));
  }
}

function emptyLedger(): LearningLedger {
  return { version: COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION, candidates: [], validations: [], adoptions: [], runUses: [] };
}

function assertLedger(value: unknown): asserts value is LearningLedger {
  if (!isRecord(value) || value.version !== COMPANY_OS_LEARNING_ADOPTION_RECORD_CATALOG_VERSION
    || !Array.isArray(value.candidates) || !Array.isArray(value.validations) || !Array.isArray(value.adoptions) || !Array.isArray(value.runUses)) {
    throw new CompanyOsLearningAdoptionError('corrupt_record', 'Learning adoption sidecar has an invalid catalog shape');
  }
  uniqueIds(value.candidates, 'candidate');
  uniqueIds(value.validations, 'validation');
  uniqueIds(value.adoptions, 'adoption');
  uniqueIds(value.runUses, 'run-use');
  if (value.adoptionSets !== undefined) {
    if (!Array.isArray(value.adoptionSets)) throw new CompanyOsLearningAdoptionError('corrupt_record', 'Learning adoption sets must be an array');
    uniqueIds(value.adoptionSets, 'adoption set');
    for (const set of value.adoptionSets) {
      if (!isRecord(set) || set.version !== 1 || !isDigest(set.digest) || !isDigest(set.bundleDigest)
        || !isNonEmptyString(set.idempotencyKey) || !isNonEmptyString(set.executedBy)
        || !Array.isArray(set.adoptionRefs) || set.adoptionRefs.length === 0
        || !set.adoptionRefs.every((ref: unknown) => isRecord(ref) && isNonEmptyString(ref.id) && isDigest(ref.digest))
        || digestLearningRecord({ ...set, digest: '' }) !== set.digest) {
        throw new CompanyOsLearningAdoptionError('corrupt_record', 'Learning adoption set digest or shape is invalid');
      }
    }
  }
  const adoptionKeys = new Set<string>();
  for (const adoption of value.adoptions) {
    if (isRecord(adoption) && isNonEmptyString(adoption.idempotencyKey)) {
      if (adoptionKeys.has(adoption.idempotencyKey)) throw new CompanyOsLearningAdoptionError('corrupt_record', 'Duplicate adoption idempotency key');
      adoptionKeys.add(adoption.idempotencyKey);
    }
  }
  for (const candidate of value.candidates) {
    if (!isRecord(candidate) || candidate.version !== 1 || !isNonEmptyString(candidate.id) || !isDigest(candidate.digest)
      || !isOptionalStringArrayShape(candidate.addressedRefutationIds)
      || !isOptionalCompetingModelsShape(candidate.competingModels)
      || !isStoredContractVersion(candidate.contractVersion)
      || (candidate.contractVersion === COMPANY_OS_LEARNING_ADOPTION_CONTRACT_VERSION && !usesVersionedContract(candidate.proposedChange))
      || digestLearningRecord({ ...candidate, digest: '' }) !== candidate.digest) throw new CompanyOsLearningAdoptionError('corrupt_record', 'Learning candidate digest or shape is invalid');
  }
  for (const validation of value.validations) {
    if (!isRecord(validation) || validation.version !== 1 || !isNonEmptyString(validation.id) || !isDigest(validation.digest)
      || digestLearningRecord({ ...validation, digest: '' }) !== validation.digest) throw new CompanyOsLearningAdoptionError('corrupt_record', 'Learning validation digest or shape is invalid');
    assertValidationLogic(validation as LearningValidation);
  }
  for (const adoption of value.adoptions) {
    if (!isRecord(adoption) || adoption.version !== 1 || !isNonEmptyString(adoption.id) || !isDigest(adoption.digest)
      || !isStoredContractVersion(adoption.contractVersion)
      || digestLearningRecord({ ...adoption, digest: '' }) !== adoption.digest) throw new CompanyOsLearningAdoptionError('corrupt_record', 'Learning adoption digest or shape is invalid');
  }
  for (const runUse of value.runUses) {
    if (!isRecord(runUse) || runUse.version !== 1 || !isNonEmptyString(runUse.id) || !isDigest(runUse.digest)
      || !['planned', 'actual'].includes(runUse.runPhase)
      || !isTargetReferenceShape(runUse.adoptedTarget)
      || (runUse.runPhase === 'actual' && !isRunReceiptReferenceShape(runUse.receiptRef))
      || (runUse.runPhase === 'planned' && runUse.receiptRef !== undefined)
      || digestLearningRecord({ ...runUse, digest: '' }) !== runUse.digest) throw new CompanyOsLearningAdoptionError('corrupt_record', 'Learning run-use digest or shape is invalid');
  }
}

function isOptionalStringArrayShape(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(isNonEmptyString));
}

function isOptionalCompetingModelsShape(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  return value.every((item) => (
    isRecord(item)
    && (item.ref === undefined || isNonEmptyString(item.ref))
    && isNonEmptyString(item.hypothesis)
    && isNonEmptyString(item.comparison)
  ));
}

function isRunReceiptReferenceShape(value: unknown): value is LearningRunReceiptReference {
  return isRecord(value) && isNonEmptyString(value.id) && isDigest(value.digest);
}

function uniqueIds(values: readonly unknown[], label: string): void {
  const ids = new Set<string>();
  for (const value of values) {
    if (!isRecord(value) || !isNonEmptyString(value.id) || ids.has(value.id)) throw new CompanyOsLearningAdoptionError('corrupt_record', `Duplicate or invalid ${label} id`);
    ids.add(value.id);
  }
}
