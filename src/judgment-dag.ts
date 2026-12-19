/**
 * Side-effect-free public entrypoint for the Judgment DAG core contract.
 *
 * The package root remains the MCP server entrypoint. Consumers that only
 * need to validate a DAG can import this subpath without starting MCP.
 */
export {
  JUDGMENT_DAG_EDGE_RELATIONS,
  JUDGMENT_DAG_ALLOWED_KEYS,
  JUDGMENT_DAG_LAYERS,
  JUDGMENT_DAG_NODE_TYPE_TO_LAYER,
  JUDGMENT_DAG_NODE_TYPES,
  JUDGMENT_DAG_RUNNER_TYPES,
  JUDGMENT_DAG_SCOPE_TYPES,
  JudgmentDAGValidationError,
  assertValidJudgmentDAG,
  validateJudgmentDAG
} from './judgment-dag-core.js';

export { executeJudgmentDAG, JudgmentDAGExecutionError } from './judgment-dag-runner.js';

export {
  computeJudgmentDAGRunArtifactId,
  JUDGMENT_DAG_RUN_ARTIFACT_VERSION,
  JudgmentDAGArtifactError,
  loadJudgmentDAGRunArtifact,
  saveJudgmentDAGRunArtifact
} from './judgment-dag-artifact-store.js';

export {
  JUDGMENT_DAG_EVALUATION_EVENT_SET_VERSION,
  JUDGMENT_DAG_OUTCOME_ATTACHMENT_VERSION,
  JudgmentDAGReplayEvaluationError,
  createJudgmentDAGEvaluationEventSet,
  createJudgmentDAGOutcomeAttachment,
  evaluateJudgmentDAGVersions,
  replayJudgmentDAGRun
} from './judgment-dag-replay-evaluation.js';

export {
  JUDGMENT_DAG_COMPOSITION_STATUSES,
  JUDGMENT_DAG_COMPOSITION_VERSION,
  JUDGMENT_DAG_SUBDAG_STATUSES,
  JudgmentDAGCompositionError,
  assertValidJudgmentDAGComposition,
  createJudgmentDAGCompositionDefinition,
  executeJudgmentDAGComposition,
  validateJudgmentDAGComposition
} from './judgment-dag-composition.js';

export type {
  JudgmentDAG,
  JudgmentDAGEdge,
  JudgmentDAGEdgeRelation,
  JudgmentDAGLayer,
  JudgmentDAGMetadata,
  JudgmentDAGNode,
  JudgmentDAGNodeType,
  JudgmentDAGRunnerType,
  JudgmentDAGScope,
  JudgmentDAGScopeType,
  JudgmentDAGValidationCode,
  JudgmentDAGValidationDetails,
  JudgmentDAGValidationResult
} from './judgment-dag-core.js';

export type {
  JudgmentDAGDependencyOutput,
  JudgmentDAGExecutionCode,
  JudgmentDAGExecutionErrorDetails,
  JudgmentDAGJSONValue,
  JudgmentDAGNodeRunRecord,
  JudgmentDAGRunRecord,
  JudgmentDAGRunRequest,
  JudgmentDAGRunnerFailureKind,
  JudgmentDAGRunnerInput,
  JudgmentDAGRunnerRegistration,
  JudgmentDAGRunnerVersion
} from './judgment-dag-runner.js';

export type {
  JudgmentDAGArtifactErrorCode,
  JudgmentDAGRunArtifactId,
  JudgmentDAGRunArtifactReceipt,
  LoadJudgmentDAGRunArtifactRequest,
  SaveJudgmentDAGRunArtifactRequest
} from './judgment-dag-artifact-store.js';

export type {
  CreateJudgmentDAGEvaluationEventSetRequest,
  CreateJudgmentDAGOutcomeAttachmentRequest,
  EvaluateJudgmentDAGVersionsRequest,
  JudgmentDAGEvaluationCriterion,
  JudgmentDAGEvaluationEvent,
  JudgmentDAGEvaluationEventSet,
  JudgmentDAGEvaluationRun,
  JudgmentDAGEvaluationScoring,
  JudgmentDAGNodeCalibration,
  JudgmentDAGNodeCalibrationStatus,
  JudgmentDAGNodeContractResult,
  JudgmentDAGNodeContractSummary,
  JudgmentDAGNodeNonRegressionContract,
  JudgmentDAGOutcomeAttachment,
  JudgmentDAGOutcomeObservation,
  JudgmentDAGReplayEvaluationErrorCode,
  JudgmentDAGReplayResult,
  JudgmentDAGRunArtifactReference,
  JudgmentDAGScoreSummary,
  JudgmentDAGVersionComparison,
  ReplayJudgmentDAGRunRequest
} from './judgment-dag-replay-evaluation.js';

export type {
  JudgmentDAGCompositionChildRunSource,
  JudgmentDAGCompositionDefinition,
  JudgmentDAGCompositionErrorCode,
  JudgmentDAGCompositionRunRecord,
  JudgmentDAGCompositionRunRequest,
  JudgmentDAGCompositionStatus,
  JudgmentDAGCompositionValidationResult,
  JudgmentDAGDelegationScope,
  JudgmentDAGEvidenceReference,
  JudgmentDAGInputOutputContractValidationRequest,
  JudgmentDAGInputOutputContractValidator,
  JudgmentDAGProblemSnapshotId,
  JudgmentDAGProblemSnapshotReadRequest,
  JudgmentDAGProblemSnapshotReadResult,
  JudgmentDAGProblemSnapshotReader,
  JudgmentDAGProblemSnapshotReference,
  JudgmentDAGRunReference,
  JudgmentDAGRunArtifactReadRequest,
  JudgmentDAGRunArtifactReader,
  JudgmentDAGSubDAGDefinition,
  JudgmentDAGSubDAGExecutionPort,
  JudgmentDAGSubDAGExecutionRequest,
  JudgmentDAGSubDAGEvaluationPort,
  JudgmentDAGSubDAGResult,
  JudgmentDAGSubDAGRunRecord,
  JudgmentDAGSubDAGStatus,
  JudgmentDAGVersionResolution,
  JudgmentDAGVersionReference,
  JudgmentDAGVersionResolver,
  JudgmentDAGVersionResolverRequest
} from './judgment-dag-composition.js';

export {
  FACTORY_STALL_RECOVERY_DAG,
  buildFactoryStallJudgmentDAG,
  createFactoryStallJudgmentDAGRunners,
  executeFactoryStallJudgmentDAG,
  factoryStallBranchCutSchema,
  factoryStallCliResult,
  factoryStallLv3CardSchema,
  factoryStallPreviousArtifactId,
  type FactoryStallBranchCut,
  type FactoryStallSnapshot
} from './factory-stall-judgment-dag.js';

export {
  attachFactoryStallOutcome,
  evaluateFactoryStallJudgmentDAG,
  factoryStallCandidateReplayId,
  FACTORY_STALL_ATTACHED_INITIAL_SEC,
  FACTORY_STALL_ATTACHED_SETTLE_SEC,
  factoryStallSince,
  FactoryStallOutcomeConflictError,
  reportFactoryStallAttachedFailures,
  sealFactoryStallAttachedWindow,
  FactoryStallSealError,
  reportFactoryStallOutcomes,
  replayFactoryStallEvaluation,
  replayFactoryStallWithCounts,
  requireFactoryStallArtifactRoot,
  type FactoryStallReportComparison
} from './factory-stall-judgment-dag-eval.js';

export {
  FACTORY_FLOW_MAP_REQUIRED_FIELDS,
  factoryIdFor,
  factoryObservationSchema,
  factoryObservationSnapshot,
  FactoryTickBusyError,
  runFactoryTick,
  type FactoryObservation,
  type FactoryTickStatus
} from './factory-stall-observation.js';

export { evaluateJudgmentDAGVersionsBatch } from './judgment-dag-replay-evaluation.js';
export type {
  EvaluateJudgmentDAGVersionsBatchRequest,
  JudgmentDAGBatchVersionComparison
} from './judgment-dag-replay-evaluation.js';
