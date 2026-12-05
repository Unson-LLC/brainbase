import crypto from 'node:crypto';

import { AppError } from '../server-support.js';

const HUMAN_STEP_DECISION_CLAIM = 'canonical_task_approval_claim';
const HUMAN_STEP_DECISION_CONFLICT = 'workflow_human_step_decision_conflict';

const CANONICAL_TASK_DECISION_RESOLUTIONS = Object.freeze({
    approve: 'approved',
    requestChanges: 'needs_changes',
    reject: 'rejected'
});
const CANONICAL_TASK_RESOLUTION_ALIASES = Object.freeze({
    approve: 'approved',
    approved: 'approved',
    requestChanges: 'needs_changes',
    needs_changes: 'needs_changes',
    reject: 'rejected',
    rejected: 'rejected'
});

function canonicalTaskApprovalError(message, details = {}) {
    const error = AppError.validation(message, details);
    error.code = 'inconsistent_approval_decision';
    error.status = 422;
    error.statusCode = 422;
    return error;
}

function canonicalJson(value) {
    if (Array.isArray(value)) return value.map(canonicalJson);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalJson(value[key])]));
    }
    return value;
}

function stableJson(value) {
    return JSON.stringify(canonicalJson(value));
}

function sortedRefs(value) {
    return Array.isArray(value)
        ? value.map(canonicalJson).sort((left, right) => stableJson(left).localeCompare(stableJson(right)))
        : [];
}

function normalizeCanonicalTaskCandidateSet(output) {
    if (!output || !Array.isArray(output.payload)) return output;
    const candidates = output.payload.map((rawCandidate) => {
        const source = rawCandidate && typeof rawCandidate === 'object' && !Array.isArray(rawCandidate)
            ? { ...rawCandidate }
            : { title: typeof rawCandidate === 'string' ? rawCandidate : '' };
        const title = typeof source.title === 'string' ? source.title.trim() : '';
        const description = typeof source.description === 'string' ? source.description.trim() : (source.description ?? null);
        const selectedOwnerId = source.assignee_person_id || source.selected_owner_id || null;
        const evidenceRefs = sortedRefs(source.evidence_refs);
        const sourceRefs = sortedRefs(source.source_refs);
        const contentHash = crypto.createHash('sha256').update(stableJson({
            title,
            description,
            assignee_person_id: selectedOwnerId,
            owner_state: selectedOwnerId ? 'resolved' : (source.owner_resolution?.status || 'unresolved'),
            priority: source.priority || 'medium',
            due_at: source.due_at || null,
            source_refs: [...sourceRefs, ...evidenceRefs].sort((left, right) => stableJson(left).localeCompare(stableJson(right)))
        })).digest('hex');
        return {
            ...source,
            title,
            description,
            ...(evidenceRefs.length ? { evidence_refs: evidenceRefs } : {}),
            ...(sourceRefs.length ? { source_refs: sourceRefs } : {}),
            ...(!selectedOwnerId && !source.owner_resolution
                ? { owner_resolution: { status: 'unresolved', reason: 'owner_selection_required' } }
                : {}),
            __content_hash: contentHash
        };
    });
    const ordinals = new Map();
    const normalized = candidates.map((candidate) => {
        const ordinal = (ordinals.get(candidate.__content_hash) || 0) + 1;
        ordinals.set(candidate.__content_hash, ordinal);
        const explicitId = typeof candidate.candidate_id === 'string' && candidate.candidate_id.trim()
            ? candidate.candidate_id.trim()
            : (typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id.trim() : null);
        const { __content_hash: contentHash, ...projected } = candidate;
        return {
            ...projected,
            candidate_id: explicitId || `workflow-output:${output.id}:candidate:${contentHash}:${ordinal}`
        };
    }).sort((left, right) => left.candidate_id.localeCompare(right.candidate_id));
    if (new Set(normalized.map((candidate) => candidate.candidate_id)).size !== normalized.length) {
        throw canonicalTaskApprovalError('Canonical Task candidate IDs must be unique', {
            field: 'output.payload.candidate_id'
        });
    }
    return { ...output, payload: normalized };
}

function canonicalTaskDecision({ decisionMode, resolution, field }) {
    const byMode = decisionMode == null ? null : CANONICAL_TASK_DECISION_RESOLUTIONS[decisionMode];
    const byResolution = resolution == null ? null : CANONICAL_TASK_RESOLUTION_ALIASES[String(resolution)];
    if ((decisionMode != null && !byMode) || (resolution != null && !byResolution) || (byMode && byResolution && byMode !== byResolution)) {
        throw canonicalTaskApprovalError(`Canonical Task approval decision is inconsistent at '${field}'`, { field });
    }
    return byMode || byResolution;
}

function isRunReceiptWorkflow(workflow) {
    return Boolean(workflow?.metadata?.run_receipt || workflow?.metadata?.surface === 'run_receipt');
}

function isRunReceiptRun(run) {
    return Boolean(run?.metadata?.run_receipt);
}

function isApprovedHumanResolution(status) {
    return ['approved', 'approve'].includes(String(status || '').toLowerCase());
}

function isPendingHumanStepStatus(status) {
    return String(status || '').toLowerCase() === 'pending';
}

function isRejectedHumanStepStatus(status) {
    return ['rejected', 'reject', 'cancelled', 'canceled', 'declined'].includes(String(status || '').toLowerCase());
}

function stableAutomationExternalRunId(kind, {
    workflowId,
    runId,
    stepId = null
} = {}) {
    const parts = [kind, workflowId, runId, stepId].filter((value) => value !== null && value !== undefined);
    return `brainbase:${parts.map((value) => String(value)).join(':')}`;
}

function workflowRunFromAutomationResult(result) {
    return result?.run
        || result?.runnerResult?.run
        || result?.runnerResult?.result?.run
        || result?.result?.run
        || null;
}

function automationErrorSnapshot(error) {
    if (!error) return null;
    return {
        name: typeof error.name === 'string' ? error.name : 'Error',
        message: typeof error.message === 'string' ? error.message : String(error),
        ...(typeof error.code === 'string' ? { code: error.code } : {}),
        ...(Number.isInteger(error.status) ? { status: error.status } : {})
    };
}

function normalizeHumanResumeResolution(value) {
    const normalized = String(value || 'approved').toLowerCase();
    if (['approve', 'approved'].includes(normalized)) return 'approved';
    if (['reject', 'rejected'].includes(normalized)) return 'rejected';
    return normalized;
}

function requireAccessPolicy() {
    throw AppError.forbidden('Workflow authorization port is required');
}

/**
 * Workflow ledger orchestration. The host supplies access decisions, approval-only
 * workflow rules, and any external write-back or durable execution services.
 */
export class WorkflowAutomationRunService {
    /**
     * @param {{
     *   repository: object,
     *   runner: Pick<import('./workflow-runner.js').WorkflowRunner, 'runWorkflow'>,
     *   ensureDefaultWorkflows?: () => unknown,
     *   prepareProjectAccess?: (actor: Record<string, any>) => unknown,
     *   assertProjectSelectable?: (projectId: string, actor: Record<string, any>) => unknown,
     *   assertProjectAccess?: (projectId: string, actor: Record<string, any>) => void,
     *   assertHumanStepAccess?: (step: Record<string, any>, actor: Record<string, any>) => void,
     *   assertWorkflowRunAllowed?: (workflow: Record<string, any>, actor: Record<string, any>) => unknown,
     *   approvalOnlyWorkflows?: ReadonlyMap<string, { label: string, prefix: string }>,
     *   canonicalTaskService?: { operationRepository?: object, materializeWorkflowApproval: (input: any) => unknown } | null,
     *   checkpointRepository?: object | null,
     *   checkpointRepositoryFactory?: (input: { operationRepository: any }) => object | null,
     *   companyAuthorityHumanApprovalService?: {
     *     isBound?: (step: Record<string, any>) => boolean,
     *     verifiedProjectAccessBinding?: (step: Record<string, any>) => { project_access_key: string } | null,
     *     resolve: (input: { step: any, input: any, actor: any }) => unknown
     *   } | null,
     *   externalRunService?: { start: (request: any) => unknown, retry?: (request: any, runId: string) => unknown } | null
     * }} options
     */
    constructor({
        repository,
        runner,
        ensureDefaultWorkflows = async () => {},
        prepareProjectAccess = async () => {},
        assertProjectSelectable = async () => {},
        assertProjectAccess = requireAccessPolicy,
        assertHumanStepAccess = requireAccessPolicy,
        canonicalTaskService = null,
        checkpointRepository = null,
        checkpointRepositoryFactory = null,
        companyAuthorityHumanApprovalService = null,
        assertWorkflowRunAllowed = () => {},
        approvalOnlyWorkflows = new Map(),
        externalRunService = null
    }) {
        this.repository = repository;
        this.assertWorkflowRunAllowed = assertWorkflowRunAllowed;
        this.approvalOnlyWorkflows = approvalOnlyWorkflows;
        this.runner = runner;
        this.ensureDefaultWorkflows = ensureDefaultWorkflows;
        this.prepareProjectAccess = prepareProjectAccess;
        this.assertProjectSelectable = assertProjectSelectable;
        this.assertProjectAccess = assertProjectAccess;
        this.assertHumanStepAccess = assertHumanStepAccess;
        this.canonicalTaskService = canonicalTaskService;
        this.companyAuthorityHumanApprovalService = companyAuthorityHumanApprovalService;
        // Stage3c keeps the legacy workflow API intact while allowing an
        // explicit externalRunId to opt into the durable OSS automation core.
        // The factory wires this after both services are composed so existing
        // callers without an external identity retain the legacy path.
        this.externalRunService = externalRunService;
        const operationRepository = canonicalTaskService?.operationRepository || null;
        this.checkpointRepository = checkpointRepository
            || (operationRepository?.pool && operationRepository?.writerToken
                && typeof checkpointRepositoryFactory === 'function'
                ? checkpointRepositoryFactory({ operationRepository })
                : null);
        this.canonicalTaskCheckpointInFlight = new Map();
        this.canonicalTaskCheckpointStartupError = null;
        this.canonicalTaskCheckpointStartup = this.checkpointRepository
            ? Promise.resolve()
                .then(() => this._reconcileCanonicalTaskCheckpoints({ completePrepared: false, markCompleted: false }))
                .catch((error) => {
                    this.canonicalTaskCheckpointStartupError = error;
                })
            : Promise.resolve();
    }

    async runWorkflow(workflowId, options = {}) {
        if (options?.externalRunId && this.externalRunService) {
            const request = {
                workflowId,
                automationId: options.automationId || workflowId,
                projectId: options.projectId || null,
                organizationId: options.organizationId || options.organization_id || options.tenantId || null,
                actorId: options.actorId || null,
                sourceType: options.sourceType || 'brainbase_workflow_runner',
                externalRunId: options.externalRunId,
                payload: options.payload !== undefined ? options.payload : options.input,
                metadata: {
                    ...(options.metadata && typeof options.metadata === 'object' ? options.metadata : {}),
                    ...(options.triggerType ? { triggerType: options.triggerType } : {}),
                    ...(options.env ? { env: options.env } : {}),
                    ...(options.dryRun !== undefined ? { dryRun: Boolean(options.dryRun) } : {}),
                    ...(options.humanStepResolution
                        ? { humanStepResolution: options.humanStepResolution }
                        : {}),
                    ...(options.authSource ? { authSource: options.authSource } : {}),
                    ...(options.role ? { role: options.role } : {}),
                    ...(options.parentRunId ? { parentRunId: options.parentRunId } : {}),
                    ...(options.originalRequesterId ? { originalRequesterId: options.originalRequesterId } : {}),
                    ...(Array.isArray(options.projectCodes) ? { projectCodes: options.projectCodes } : {})
                }
            };
            if (options.previousRunId) {
                if (typeof this.externalRunService.retry !== 'function') {
                    throw new Error('durable automation core retry port is unavailable');
                }
                return this.externalRunService.retry(request, options.previousRunId);
            }
            return this.externalRunService.start(request);
        }
        const actor = {
            sub: options.actorId,
            person_id: options.actorId,
            projectCodes: options.projectCodes || [],
            role: options.role,
            authSource: options.authSource,
            organizationId: options.organizationId || options.organization_id || options.tenantId || null
        };
        await this.ensureDefaultWorkflows();
        await this.prepareProjectAccess(actor);
        await this.repository.sync?.();
        const workflow = this.repository.getWorkflow(workflowId);
        if (!workflow) throw AppError.notFound('workflow', workflowId);
        if (isRunReceiptWorkflow(workflow)) throw AppError.notFound('workflow', workflowId);
        await this.assertProjectSelectable(workflow.project_id, actor);
        this.assertProjectAccess(workflow.project_id, actor);
        if (workflow.enabled === false) {
            throw AppError.validation(`workflow '${workflowId}' is disabled`);
        }
        await this.assertWorkflowRunAllowed(workflow, actor);
        return this.runner.runWorkflow(workflow, options);
    }

    async rerun(runId, options = {}, actor = {}) {
        await this.prepareProjectAccess(actor);
        await this.repository.sync?.();
        const previous = this.repository.getRun(runId);
        if (!previous) throw AppError.notFound('workflow_run', runId);
        if (isRunReceiptRun(previous)) throw AppError.notFound('workflow_run', runId);
        this.assertProjectAccess(previous.project_id, actor);
        const companyAuthorityHumanStep = this.repository.listHumanSteps(runId).find((step) => (
            step.metadata?.company_authority_required === true
            || Object.prototype.hasOwnProperty.call(
                step.metadata || {},
                'company_authority_human_approval'
            )
            || Boolean(this.companyAuthorityHumanApprovalService?.isBound?.(step))
        ));
        if (
            companyAuthorityHumanStep
            || previous.company_authority_approval_receipt_id
            || previous.source_human_step_id
        ) {
            const error = AppError.conflict(
                `workflow run '${runId}' is bound to Company Authority approval and cannot be rerun`,
                {
                    code: 'company_authority_approved_run_rerun_forbidden',
                    source_human_step_id: previous.source_human_step_id || companyAuthorityHumanStep?.id || null
                }
            );
            error.code = 'company_authority_approved_run_rerun_forbidden';
            throw error;
        }
        const workflow = this.repository.getWorkflow(previous.workflow_id);
        await this.assertWorkflowRunAllowed(workflow, actor);
        const rerunOptions = {
            ...options,
            actorId: actor.person_id || actor.sub || 'system',
            projectCodes: actor.projectCodes || [],
            role: actor.role,
            authSource: actor.authSource,
            organizationId: actor.organizationId || actor.organization_id || actor.tenantId || null,
            parentRunId: runId,
            triggerType: 'retry',
            env: previous.env,
            projectId: options.projectId || previous.project_id,
            payload: options.payload !== undefined ? options.payload : options.input
        };
        if (this.externalRunService) {
            rerunOptions.externalRunId = options.externalRunId
                || stableAutomationExternalRunId('retry', {
                    workflowId: previous.workflow_id,
                    runId
                });
            rerunOptions.previousRunId = runId;
        }
        return this.runWorkflow(previous.workflow_id, rerunOptions);
    }

    async getRun(runId, actor = {}) {
        await this.prepareProjectAccess(actor);
        await this.repository.sync?.();
        let run = this.repository.getRun(runId);
        if (!run) throw AppError.notFound('workflow_run', runId);
        if (isRunReceiptRun(run)) throw AppError.notFound('workflow_run', runId);
        this.assertProjectAccess(run.project_id, actor);
        await this._reconcileCanonicalTaskCheckpoints({ runId });
        run = this.repository.getRun(runId);
        return {
            run,
            run_steps: this.repository.listRunSteps(runId),
            context_snapshots: this.repository.listContextSnapshots(runId),
            human_steps: this.repository.listHumanSteps(runId),
            outputs: this.repository.listOutputs(runId),
            audit_logs: this.repository.listAuditLogs({ targetId: runId })
        };
    }

    _isCanonicalTaskHumanStep(step) {
        return step?.metadata?.write_back_target === 'task_store' || step?.write_back_target === 'task_store';
    }

    _canonicalTaskOutput(step) {
        const outputs = this.repository.listOutputs(step.workflow_run_id);
        const outputId = step?.metadata?.output_id || null;
        return normalizeCanonicalTaskCandidateSet(
            outputs.find((candidate) => candidate.id === outputId)
            || outputs.find((candidate) => candidate?.metadata?.write_back_target === 'task_store')
            || null
        );
    }

    _canonicalTaskApprovalInput(step, input = {}) {
        const output = this._canonicalTaskOutput(step);
        if (!output) return input;
        const rawResponseRef = input.response_ref || input.responseRef || null;
        if (rawResponseRef != null && (typeof rawResponseRef !== 'object' || Array.isArray(rawResponseRef))) {
            throw canonicalTaskApprovalError('Canonical Task approval response_ref must be an object', { field: 'response_ref' });
        }
        const responseRef = rawResponseRef ? { ...rawResponseRef } : null;
        const inputResolution = input.resolution == null && input.status == null
            ? null
            : canonicalTaskDecision({ resolution: input.resolution || input.status, field: 'resolution' });
        const responseResolution = responseRef
            ? canonicalTaskDecision({
                decisionMode: responseRef.decision_mode,
                resolution: responseRef.resolution,
                field: 'response_ref'
            })
            : null;
        let aggregateResolution = null;
        if (responseRef && Object.prototype.hasOwnProperty.call(responseRef, 'review_items')) {
            if (!Array.isArray(responseRef.review_items)) {
                throw canonicalTaskApprovalError('Canonical Task review_items must be an array', {
                    field: 'response_ref.review_items'
                });
            }
            const candidateIds = new Set(output.payload.map((candidate) => candidate.candidate_id));
            const seen = new Set();
            responseRef.review_items = responseRef.review_items.map((item, index) => {
                const candidateId = typeof item?.candidate_id === 'string' && item.candidate_id.trim()
                    ? item.candidate_id.trim()
                    : (typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : null);
                if (!candidateId || !candidateIds.has(candidateId) || seen.has(candidateId)) {
                    throw canonicalTaskApprovalError('Canonical Task review item does not map one-to-one to a candidate', {
                        field: `response_ref.review_items[${index}].candidate_id`
                    });
                }
                seen.add(candidateId);
                const itemResolution = canonicalTaskDecision({
                    decisionMode: item.decision_mode,
                    resolution: item.resolution,
                    field: `response_ref.review_items[${index}]`
                });
                if (!itemResolution) {
                    throw canonicalTaskApprovalError('Canonical Task review item decision is required', {
                        field: `response_ref.review_items[${index}]`
                    });
                }
                return { ...item, candidate_id: candidateId, resolution: itemResolution };
            }).sort((left, right) => left.candidate_id.localeCompare(right.candidate_id));
            if (seen.size !== candidateIds.size) {
                throw canonicalTaskApprovalError('Canonical Task review items must cover every candidate', {
                    field: 'response_ref.review_items'
                });
            }
            aggregateResolution = responseRef.review_items.some((item) => item.resolution === 'needs_changes')
                ? 'needs_changes'
                : 'approved';
        }
        const declared = [inputResolution, responseResolution].filter(Boolean);
        if (new Set(declared).size > 1) {
            throw canonicalTaskApprovalError('Top-level Canonical Task approval decisions are inconsistent', {
                field: 'resolution'
            });
        }
        const declaredResolution = responseResolution || inputResolution;
        if (aggregateResolution && declaredResolution !== 'rejected' && declaredResolution && declaredResolution !== aggregateResolution) {
            throw canonicalTaskApprovalError('Candidate decisions do not match the top-level Canonical Task decision', {
                field: 'response_ref.review_items'
            });
        }
        const resolution = declaredResolution || aggregateResolution || 'approved';
        return {
            ...input,
            resolution,
            ...(responseRef ? { response_ref: { ...responseRef, resolution } } : {})
        };
    }

    _assertRoutineTaskProjectAccess(step, actor) {
        const output = this._canonicalTaskOutput(step);
        if (!output?.metadata?.routine) return;
        const granted = new Set(Array.isArray(actor.projectCodes) ? actor.projectCodes : []);
        for (const candidate of output.payload || []) {
            const projects = candidate.project_codes;
            if (!Array.isArray(projects) || projects.length === 0
                || projects.some((code) => typeof code !== 'string' || !granted.has(code))) {
                throw new AppError('Routine Task approval requires access to every candidate project', {
                    code: 'routine_task_project_not_accessible', statusCode: 403
                });
            }
        }
    }

    async waitForCanonicalTaskCheckpointReconciliation() {
        await this.canonicalTaskCheckpointStartup;
        if (this.canonicalTaskCheckpointStartupError) throw this.canonicalTaskCheckpointStartupError;
    }

    _canonicalTaskActor(actor = {}) {
        return {
            person_id: actor.person_id || null,
            sub: actor.sub || null,
            role: actor.role || null,
            projectCodes: Array.isArray(actor.projectCodes) ? actor.projectCodes : [],
            authSource: actor.authSource || null
        };
    }

    async _materializeCanonicalTaskApproval(step, input, actor, { beforeTaskWrite = null } = {}) {
        if (!this.canonicalTaskService?.materializeWorkflowApproval) {
            const error = new Error('Canonical Task materialization service is unavailable');
            error.code = 'canonical_task_service_unavailable';
            error.status = 503;
            error.statusCode = 503;
            throw error;
        }
        const output = this._canonicalTaskOutput(step);
        if (!output) {
            const error = new Error(`Task candidate output for human step '${step.id}' was not found`);
            error.code = 'task_candidate_output_not_found';
            error.status = 409;
            error.statusCode = 409;
            throw error;
        }
        return this.canonicalTaskService.materializeWorkflowApproval({
            step,
            output,
            responseRef: input.response_ref || input.responseRef || null,
            actor,
            ...(beforeTaskWrite ? { beforeTaskWrite } : {})
        });
    }

    _withMaterialization(result, materialization) {
        return materialization ? {
            ...result,
            materialized_task_ids: materialization.task_ids || [],
            materialization
        } : result;
    }

    _withCompanyAuthorityApproval(result, approval) {
        return approval ? {
            ...result,
            company_authority_approval: {
                receipt: approval.receipt,
                consumed_at: approval.consumed_at,
                consumed_by: approval.consumed_by,
                fresh_context: approval.fresh_context
            }
        } : result;
    }

    _recordMaterialization(step, materialization, actor) {
        if (!materialization) return step;
        const auditId = `audit_canonical_task_materialization_${step.id}`;
        const existing = this.repository.listAuditLogs({ targetId: step.workflow_run_id, limit: 1000 })
            .find((entry) => entry.id === auditId);
        const persisted = this.repository.updateHumanStep(step.id, {
            canonical_task_materialization: materialization
        }) || step;
        if (!existing) {
            this.repository.writeAuditLog({
                id: auditId,
                workspace_id: step.workspace_id,
                project_id: step.project_id,
                actor_id: actor.person_id || actor.sub || 'system',
                action: 'workflow.canonical_tasks.materialized',
                target_type: 'workflow_run',
                target_id: step.workflow_run_id,
                after: {
                    human_step_id: step.id,
                    task_ids: materialization.task_ids || [],
                    operation_refs: materialization.operation_refs || [],
                    status: materialization.status || 'completed'
                }
            });
        }
        return persisted;
    }

    _checkpointProjection(record, materialization) {
        const claim = record.recovery_checkpoint.human_step_claim;
        const step = claim.step;
        const workflow = this.repository.getWorkflow(step.workflow_id);
        const previousRun = this.repository.getRun(step.workflow_run_id);
        if (!this._isApprovalOnlyWorkflow(workflow) || !previousRun) {
            throw AppError.conflict(`workflow '${step.workflow_id}' does not support durable approval-only projection`);
        }
        const humanStepTarget = {
            status: 'approved',
            response_ref: claim.response_ref,
            reason: claim.reason,
            resolved_at: claim.resolved_at,
            resolved_by: claim.resolved_by,
            canonical_task_materialization: materialization
        };
        const projected = this.repository.listHumanSteps(step.workflow_run_id)
            .map((item) => item.id === step.id ? { ...item, ...humanStepTarget } : item);
        const pending = projected.filter((item) => isPendingHumanStepStatus(item.status));
        const approved = projected.filter((item) => isApprovedHumanResolution(item.status));
        const rejected = projected.filter((item) => isRejectedHumanStepStatus(item.status));
        const allApproved = projected.length > 0 && approved.length === projected.length;
        const hasRejected = rejected.length > 0 || previousRun.status === 'cancelled';
        const { label, prefix } = this.approvalOnlyWorkflows.get(workflow.implementation_key);
        const runTarget = hasRejected ? {
            status: 'cancelled',
            closure_state: 'closed',
            human_waiting: false,
            action_required: 'none',
            message: `${label} human approvals stopped after rejected gate`,
            finished_at: claim.resolved_at
        } : {
            status: allApproved ? 'success' : 'waiting_human',
            closure_state: allApproved ? 'closed' : 'open',
            human_waiting: !allApproved,
            action_required: allApproved ? 'none' : 'approve',
            message: allApproved ? `${label} human approvals completed` : `${label} is waiting for ${pending.length} human approval(s)`,
            finished_at: claim.resolved_at
        };
        const actorId = claim.actor.person_id || claim.actor.sub || 'system';
        const baseId = `canonical-task:${record.id}`;
        const audits = [
            {
                id: `${baseId}:tasks_materialized`,
                workspace_id: step.workspace_id,
                project_id: step.project_id,
                actor_id: actorId,
                action: 'workflow.canonical_tasks.materialized',
                target_type: 'workflow_run',
                target_id: step.workflow_run_id,
                after: { human_step_id: step.id, task_ids: materialization.task_ids || [], status: materialization.status || 'completed' }
            },
            {
                id: `${baseId}:human_step_approved`,
                workspace_id: step.workspace_id,
                project_id: step.project_id,
                actor_id: actorId,
                action: 'workflow.human_step.resolved',
                target_type: 'workflow_human_step',
                target_id: step.id,
                after: { ...step, ...humanStepTarget }
            },
            {
                id: `${baseId}:run_projected`,
                workspace_id: step.workspace_id,
                project_id: step.project_id,
                actor_id: actorId,
                action: hasRejected ? `${prefix}.cancelled` : allApproved ? `${prefix}.completed` : `${prefix}.progressed`,
                target_type: 'workflow_run',
                target_id: step.workflow_run_id,
                after: {
                    human_step_id: step.id,
                    approved_human_step_ids: approved.map((item) => item.id),
                    pending_human_step_ids: pending.map((item) => item.id),
                    rejected_human_step_ids: rejected.map((item) => item.id),
                    status: runTarget.status,
                    closure_state: runTarget.closure_state
                }
            }
        ];
        return {
            ...record.recovery_checkpoint,
            phase: 'tasks_materialized',
            human_step_target: humanStepTarget,
            run_target: runTarget,
            audit_checkpoint: { ids: audits.map((entry) => entry.id), entries: audits },
            post_processing_phase: 'pending'
        };
    }

    async _reconcileCheckpoint(record, { completePrepared = true, markCompleted = true } = {}) {
        const existing = this.canonicalTaskCheckpointInFlight.get(record.operation_key);
        if (existing) return existing;
        const promise = (async () => {
            let current = record;
            let materialization = current.result_json;
            const claim = current.recovery_checkpoint?.human_step_claim;
            if (!materialization && completePrepared && claim) {
                const decisionClaim = await this._claimHumanStepDecision(current);
                try {
                    materialization = await this._materializeCanonicalTaskApproval(
                        claim.step,
                        { response_ref: claim.response_ref },
                        claim.actor,
                        { beforeTaskWrite: () => this._markHumanStepTaskWriteStarted(current, decisionClaim) }
                    );
                } catch (error) {
                    await this._releaseUnwrittenApproval(current, decisionClaim, error);
                    throw error;
                }
                current = await this.checkpointRepository.saveMaterialization({
                    operationKey: current.operation_key,
                    fingerprint: current.fingerprint,
                    materialization,
                    recoveryCheckpoint: this._checkpointProjection(current, materialization)
                });
            }
            if (materialization && !current.recovery_checkpoint?.human_step_target && markCompleted) {
                current = await this.checkpointRepository.saveMaterialization({
                    operationKey: current.operation_key,
                    fingerprint: current.fingerprint,
                    materialization,
                    recoveryCheckpoint: this._checkpointProjection(current, materialization)
                });
            }
            if (!materialization || !current.recovery_checkpoint?.human_step_target) return null;
            const checkpoint = current.recovery_checkpoint;
            const { humanStep, run } = await this._transaction(() => {
                const decided = this.repository.getHumanStep(checkpoint.human_step_id);
                if (decided && !isPendingHumanStepStatus(decided.status) && !isApprovedHumanResolution(decided.status)) {
                    throw this._humanStepDecisionConflict(decided);
                }
                const resolvedHumanStep = this.repository.updateHumanStep(
                    checkpoint.human_step_id,
                    checkpoint.human_step_target
                );
                for (const audit of checkpoint.audit_checkpoint?.entries || []) {
                    this.repository.upsertAuditLog(audit);
                }
                const resumedRun = this.repository.updateRun(checkpoint.workflow_run_id, checkpoint.run_target);
                return { humanStep: resolvedHumanStep, run: resumedRun };
            });
            if (markCompleted && current.state !== 'completed') {
                await this.checkpointRepository.markCompleted({
                    operationKey: current.operation_key,
                    fingerprint: current.fingerprint,
                    recoveryCheckpoint: { ...checkpoint, phase: 'completed', post_processing_phase: 'completed' }
                });
            }
            return this._withMaterialization({ human_step: humanStep, resumed_run: run }, materialization);
        })().finally(() => this.canonicalTaskCheckpointInFlight.delete(record.operation_key));
        this.canonicalTaskCheckpointInFlight.set(record.operation_key, promise);
        return promise;
    }

    async _reconcileCanonicalTaskCheckpoints({ runId = null, humanStepId = null, completePrepared = true, markCompleted = true } = {}) {
        if (!this.checkpointRepository) return [];
        const records = await this.checkpointRepository.list({ runId, humanStepId });
        if (records.length > 0) await this.repository.sync?.();
        const reconciled = [];
        for (const record of records) {
            let result;
            try {
                result = await this._reconcileCheckpoint(record, { completePrepared, markCompleted });
            } catch (error) {
                if (error?.code !== HUMAN_STEP_DECISION_CONFLICT) throw error;
                continue;
            }
            if (result) reconciled.push(result);
        }
        return reconciled;
    }

    _humanStepDecisionConflict(step, message = `human step '${step.id}' is already ${step.status}`) {
        const error = AppError.conflict(message, { human_step_id: step.id, status: step.status });
        error.code = HUMAN_STEP_DECISION_CONFLICT;
        error.status = 409;
        error.statusCode = 409;
        return error;
    }

    // The checkpoint path creates tasks outside the workflow transaction. Before it
    // does, record in that transaction that this approval owns the decision, so a
    // rejection confirmed first stops the approval, and a rejection arriving later
    // sees the claim and is refused.
    // Returns this attempt's claim. A claim left by an earlier attempt (for
    // example one that stopped on a restart) is taken over; whether that attempt
    // reached the Task store is kept in the claim as task_write_started_at.
    // Once a write has started, only the same input (fingerprint) may take the
    // claim over: that attempt replays the same Tasks, while another input
    // would create Tasks the confirmed approval excluded.
    // When the checkpoint store keeps the attempt (claimAttempt), the attempt
    // also takes the checkpoint over first: the store then lets only this
    // attempt mark the task write or release the checkpoint, so an attempt
    // that lost the claim can change neither.
    async _claimHumanStepDecision(record) {
        const stepId = record.recovery_checkpoint.human_step_id;
        const attemptId = crypto.randomUUID();
        if (this._checkpointKeepsAttempt()) {
            const claimed = await this.checkpointRepository.claimAttempt({
                operationKey: record.operation_key,
                fingerprint: record.fingerprint,
                attemptId
            });
            if (!claimed) {
                throw this._humanStepDecisionConflict(
                    { id: stepId, status: 'pending' },
                    `human step '${stepId}' approval checkpoint now holds another input or was released`
                );
            }
        }
        await this._transaction(() => {
            const step = this.repository.getHumanStep(stepId);
            if (!step) throw AppError.notFound('workflow_human_step', stepId);
            const run = this.repository.getRun(step.workflow_run_id);
            if (!isPendingHumanStepStatus(step.status)) throw this._humanStepDecisionConflict(step);
            if (run?.status === 'cancelled') {
                throw this._humanStepDecisionConflict(step, `workflow run '${run.id}' is already cancelled`);
            }
            const existing = step.metadata?.[HUMAN_STEP_DECISION_CLAIM];
            if (existing) {
                if (existing.operation_key !== record.operation_key) throw this._humanStepDecisionConflict(step);
                if (existing.task_write_started_at && existing.fingerprint !== record.fingerprint) {
                    throw this._humanStepDecisionConflict(
                        step,
                        `human step '${stepId}' approval already started writing tasks with another input`
                    );
                }
            }
            this.repository.updateHumanStep(stepId, {
                metadata: {
                    ...(step.metadata || {}),
                    [HUMAN_STEP_DECISION_CLAIM]: {
                        operation_key: record.operation_key,
                        fingerprint: record.fingerprint,
                        resolution: 'approved',
                        attempt_id: attemptId,
                        claimed_at: existing?.claimed_at || new Date().toISOString(),
                        ...(existing?.task_write_started_at
                            ? { task_write_started_at: existing.task_write_started_at }
                            : {})
                    }
                }
            });
        });
        return { attemptId };
    }

    _checkpointKeepsAttempt() {
        return typeof this.checkpointRepository?.claimAttempt === 'function'
            && typeof this.checkpointRepository?.markTaskWriteStarted === 'function'
            && typeof this.checkpointRepository?.release === 'function';
    }

    // Called by the Task store just before its first write. Once this is saved,
    // the claim is never released on a later failure, by this attempt or by one
    // that takes it over after a restart. If the claim is no longer ours, the
    // write is stopped here.
    // With a checkpoint store that keeps the attempt, the store is the owner of
    // record: it marks the checkpoint only while this attempt still holds it
    // and the input is unchanged, checking and marking in one update. An
    // attempt that lost the checkpoint (to a takeover, a replaced input or a
    // release) marks nothing and stops, so it cannot leave a write mark that
    // blocks a later correction or rejection. After that mark the checkpoint
    // keeps its input and is not released, and the workflow claim records the
    // write too, whichever attempt's claim it now is.
    async _markHumanStepTaskWriteStarted(record, decisionClaim) {
        const stepId = record.recovery_checkpoint.human_step_id;
        if (this._checkpointKeepsAttempt()) {
            const marked = await this.checkpointRepository.markTaskWriteStarted({
                operationKey: record.operation_key,
                fingerprint: record.fingerprint,
                attemptId: decisionClaim.attemptId
            });
            if (!marked) {
                throw this._humanStepDecisionConflict(
                    { id: stepId, status: 'pending' },
                    `human step '${stepId}' approval checkpoint is no longer held by this attempt`
                );
            }
            await this._transaction(() => {
                const step = this.repository.getHumanStep(stepId);
                if (!step) throw AppError.notFound('workflow_human_step', stepId);
                const current = step.metadata?.[HUMAN_STEP_DECISION_CLAIM];
                if (current && current.operation_key !== record.operation_key) {
                    throw this._humanStepDecisionConflict(step);
                }
                if (current?.task_write_started_at) return;
                this.repository.updateHumanStep(stepId, {
                    metadata: {
                        ...(step.metadata || {}),
                        [HUMAN_STEP_DECISION_CLAIM]: {
                            ...(current || {
                                operation_key: record.operation_key,
                                fingerprint: record.fingerprint,
                                resolution: 'approved',
                                attempt_id: decisionClaim.attemptId,
                                claimed_at: new Date().toISOString()
                            }),
                            task_write_started_at: new Date().toISOString()
                        }
                    }
                });
            });
            return;
        }
        await this._transaction(() => {
            const step = this.repository.getHumanStep(stepId);
            const current = step?.metadata?.[HUMAN_STEP_DECISION_CLAIM];
            if (!step || !current || current.attempt_id !== decisionClaim.attemptId) {
                throw this._humanStepDecisionConflict(
                    step || { id: stepId, status: 'missing' },
                    `human step '${stepId}' approval claim is no longer held by this attempt`
                );
            }
            if (current.task_write_started_at) return;
            this.repository.updateHumanStep(stepId, {
                metadata: {
                    ...step.metadata,
                    [HUMAN_STEP_DECISION_CLAIM]: { ...current, task_write_started_at: new Date().toISOString() }
                }
            });
        });
    }

    // When the task store refused the approval before writing any Task (for
    // example an unresolved assignee), and no attempt on this claim ever reached
    // the Task store, no Task exists, so the checkpoint and the claim are
    // removed: the approval can be corrected or rejected, and the run detail
    // stops replaying it. This also holds for a claim taken over after a restart.
    // A claim whose task_write_started_at is set is kept, so a rejection cannot
    // land beside a Task that was created.
    // The checkpoint store releases the checkpoint only while this attempt
    // still holds it and no attempt has marked the write, in one update; only
    // then is this attempt's claim removed. An attempt that took the checkpoint
    // over in between keeps it, and if this release wins, that attempt's mark
    // fails and it stops before writing. A store that does not keep the attempt
    // cannot tell attempts apart, so nothing is released.
    async _releaseUnwrittenApproval(record, decisionClaim, error) {
        if (error?.task_write_started !== false || !decisionClaim?.attemptId) return;
        if (!this._checkpointKeepsAttempt()) return;
        const stepId = record.recovery_checkpoint.human_step_id;
        const released = await this.checkpointRepository.release({
            operationKey: record.operation_key,
            fingerprint: record.fingerprint,
            attemptId: decisionClaim.attemptId
        });
        if (!released) return;
        await this._transaction(() => {
            const step = this.repository.getHumanStep(stepId);
            const current = step?.metadata?.[HUMAN_STEP_DECISION_CLAIM];
            if (!current || current.attempt_id !== decisionClaim.attemptId) return;
            if (current.task_write_started_at) return;
            const { [HUMAN_STEP_DECISION_CLAIM]: _released, ...metadata } = step.metadata;
            this.repository.updateHumanStep(stepId, { metadata });
        });
    }

    // An approval claim can outlive its checkpoint: an attempt that waited
    // between taking the checkpoint and saving its claim can save it after
    // another attempt released the checkpoint, and a process can stop between
    // releasing the checkpoint and removing its claim. Such a claim never
    // reached the Task store (it has no task_write_started_at), and no attempt
    // can write Tasks from it any more: release removes only a checkpoint
    // that no attempt marked, and a mark needs the checkpoint held by the
    // attempt. So before a rejection, a claim like that is removed, and the
    // rejection can close the run. The claim is removed only if it is still
    // the one read, so a claim saved since by a new approval is kept.
    async _dropOrphanedApprovalClaims(runId) {
        if (!this._checkpointKeepsAttempt() || !runId) return;
        const claimed = this.repository.listHumanSteps(runId)
            .filter((item) => isPendingHumanStepStatus(item.status)
                && item.metadata?.[HUMAN_STEP_DECISION_CLAIM]
                && !item.metadata[HUMAN_STEP_DECISION_CLAIM].task_write_started_at);
        for (const item of claimed) {
            const claim = item.metadata[HUMAN_STEP_DECISION_CLAIM];
            const records = await this.checkpointRepository.list({ humanStepId: item.id });
            if (records.some((record) => record.operation_key === claim.operation_key)) continue;
            await this._transaction(() => {
                const step = this.repository.getHumanStep(item.id);
                const current = step?.metadata?.[HUMAN_STEP_DECISION_CLAIM];
                if (!current || current.task_write_started_at) return;
                if (current.attempt_id !== claim.attempt_id || current.operation_key !== claim.operation_key) return;
                const { [HUMAN_STEP_DECISION_CLAIM]: _orphaned, ...metadata } = step.metadata;
                this.repository.updateHumanStep(item.id, { metadata });
            });
        }
    }

    async _resolveWithCheckpoint(step, input, actor) {
        const output = this._canonicalTaskOutput(step);
        if (!output) return this._materializeCanonicalTaskApproval(step, input, actor);
        const actorSnapshot = this._canonicalTaskActor(actor);
        const recoveryCheckpoint = {
            version: 1,
            phase: 'human_step_claimed',
            workflow_run_id: step.workflow_run_id,
            workflow_id: step.workflow_id,
            human_step_id: step.id,
            output_id: output.id,
            human_step_claim: {
                step,
                output,
                response_ref: input.response_ref || input.responseRef || null,
                reason: input.reason || step.reason || null,
                resolved_at: new Date().toISOString(),
                resolved_by: actorSnapshot.person_id || actorSnapshot.sub || 'system',
                actor: actorSnapshot
            },
            run_target: null,
            audit_checkpoint: { ids: [], entries: [] },
            post_processing_phase: 'not_started'
        };
        const fingerprint = crypto.createHash('sha256').update(JSON.stringify({
            human_step_id: step.id,
            workflow_run_id: step.workflow_run_id,
            output_id: output.id,
            output_payload: output.payload,
            response_ref: recoveryCheckpoint.human_step_claim.response_ref,
            reason: recoveryCheckpoint.human_step_claim.reason,
            actor: actorSnapshot
        })).digest('hex');
        const prepared = await this.checkpointRepository.prepare({
            operationKey: `workflow:${step.id}`,
            fingerprint,
            authorizationSnapshot: actorSnapshot,
            recoveryCheckpoint
        });
        return this._reconcileCheckpoint(prepared);
    }

    _humanResumeIntent(step) {
        const intent = step?.metadata?.automation_resume;
        return intent && typeof intent === 'object' ? intent : null;
    }

    _humanResumeConflict(stepId, message = `human step '${stepId}' has a conflicting resume request`) {
        const error = AppError.conflict(message, { human_step_id: stepId });
        error.code = 'automation_human_resume_identity_conflict';
        error.status = 409;
        error.statusCode = 409;
        return error;
    }

    _assertHumanResumeInputMatchesIntent(step, input = {}, intent) {
        if (!intent?.options) return;
        if (input.run_id && input.run_id !== step.workflow_run_id) {
            throw AppError.validation(`human step '${step.id}' does not belong to run '${input.run_id}'`);
        }
        const expectedResolution = normalizeHumanResumeResolution(
            intent.options.humanStepResolution?.resolution
        );
        const requestedResolution = normalizeHumanResumeResolution(input.resolution || input.status);
        if (expectedResolution !== requestedResolution) {
            throw this._humanResumeConflict(step.id);
        }
        const suppliedResponseRef = input.response_ref ?? input.responseRef;
        const expectedResponseRef = intent.options.humanStepResolution?.responseRef ?? null;
        if (suppliedResponseRef !== undefined && stableJson(suppliedResponseRef) !== stableJson(expectedResponseRef)) {
            throw this._humanResumeConflict(step.id);
        }
        if (input.reason !== undefined && input.reason !== intent.options.humanStepResolution?.reason) {
            throw this._humanResumeConflict(step.id);
        }
    }

    _buildHumanResumeIntent({ step, previousRun, resolved, resolution, actor, companyAuthorityApproval }) {
        const organizationId = actor.organizationId
            || actor.organization_id
            || actor.tenantId
            || actor.tenant_id
            || previousRun?.organizationId
            || previousRun?.organization_id
            || previousRun?.org_id
            || step.organizationId
            || step.organization_id
            || null;
        const humanStepResolution = {
            stepId: step.id,
            resolution,
            responseRef: resolved.response_ref,
            reason: resolved.reason,
            companyAuthorityApprovalReceiptId: companyAuthorityApproval?.receipt?.receipt_id || null
        };
        const externalRunId = stableAutomationExternalRunId('human-resume', {
            workflowId: step.workflow_id,
            runId: step.workflow_run_id,
            stepId: step.id
        });
        const options = {
            actorId: actor.person_id || actor.sub || 'system',
            originalRequesterId: step.requested_by || previousRun?.started_by || null,
            projectCodes: actor.projectCodes || [],
            role: actor.role,
            authSource: actor.authSource,
            organizationId,
            projectId: step.project_id || previousRun?.project_id || null,
            parentRunId: step.workflow_run_id,
            triggerType: 'human_resume',
            env: previousRun?.env || 'local',
            humanStepResolution,
            externalRunId,
            payload: {
                workflowRunId: step.workflow_run_id,
                humanStepId: step.id,
                resolution,
                responseRef: resolved.response_ref,
                reason: resolved.reason,
                companyAuthorityApprovalReceiptId:
                    companyAuthorityApproval?.receipt?.receipt_id || null
            }
        };
        const fingerprint = crypto.createHash('sha256').update(stableJson({
            workflowId: step.workflow_id,
            ...options
        })).digest('hex');
        return {
            version: 1,
            status: 'pending',
            fingerprint,
            workflowId: step.workflow_id,
            externalRunId,
            options
        };
    }

    async _recordHumanResumeFailure(stepId, intent, error) {
        try {
            await this._transaction(() => {
                const current = this.repository.getHumanStep(stepId);
                const currentIntent = this._humanResumeIntent(current);
                if (!current || currentIntent?.fingerprint !== intent?.fingerprint || currentIntent.status === 'completed') {
                    return;
                }
                this.repository.updateHumanStep(stepId, {
                    metadata: {
                        ...(current.metadata || {}),
                        automation_resume: {
                            ...currentIntent,
                            status: 'pending',
                            last_failure: automationErrorSnapshot(error),
                            last_failure_at: new Date().toISOString()
                        }
                    }
                });
            });
        } catch {
            // Preserve the durable core error. The pending intent remains the
            // recovery record when a secondary metadata write is unavailable.
        }
    }

    async _resumeHumanStepFromIntent(step, intent, actor, materialization = null, companyAuthorityApproval = null) {
        if (!this.externalRunService) {
            const error = new Error(`human step '${step.id}' has no durable resume service`);
            error.code = 'automation_human_resume_service_unavailable';
            error.status = 503;
            error.statusCode = 503;
            throw error;
        }
        let resume;
        try {
            // Reuse the persisted request exactly. This keeps the durable
            // namespace and fingerprint stable when a response was lost or a
            // process restarted after the approval mutation.
            resume = await this.runWorkflow(intent.workflowId, intent.options);
        } catch (error) {
            await this._recordHumanResumeFailure(step.id, intent, error);
            throw error;
        }
        const resumedRun = workflowRunFromAutomationResult(resume);
        if (!resumedRun) {
            const error = new Error('human resume did not return a workflow run');
            error.code = 'automation_human_resume_run_missing';
            error.status = 503;
            error.statusCode = 503;
            await this._recordHumanResumeFailure(step.id, intent, error);
            throw error;
        }
        let persistedStep;
        await this._transaction(() => {
            const current = this.repository.getHumanStep(step.id);
            const currentIntent = this._humanResumeIntent(current);
            if (!current || currentIntent?.fingerprint !== intent.fingerprint) {
                throw this._humanResumeConflict(step.id);
            }
            persistedStep = this.repository.updateHumanStep(step.id, {
                metadata: {
                    ...(current.metadata || {}),
                    automation_resume: {
                        ...currentIntent,
                        status: 'completed',
                        completed_at: new Date().toISOString(),
                        durable_run_id: resumedRun.id,
                        last_failure: null,
                        last_failure_at: null
                    }
                }
            });
            const auditEntry = {
                id: `audit_automation_human_resume_${step.id}`,
                workspace_id: current.workspace_id,
                project_id: current.project_id,
                actor_id: intent.options.actorId || actor.person_id || actor.sub || 'system',
                action: 'workflow.run.human_step.resumed',
                target_type: 'workflow_run',
                target_id: resumedRun.id,
                after: {
                    human_step_id: step.id,
                    previous_run_id: step.workflow_run_id,
                    status: resumedRun.status,
                    external_run_id: intent.externalRunId,
                    replayed: Boolean(resume.replayed)
                }
            };
            if (typeof this.repository.upsertAuditLog === 'function') {
                this.repository.upsertAuditLog(auditEntry);
            } else if (!this.repository.listAuditLogs({ targetId: resumedRun.id }).some((entry) => entry.id === auditEntry.id)) {
                this.repository.writeAuditLog(auditEntry);
            }
        });
        return this._withCompanyAuthorityApproval(
            this._withMaterialization({
                human_step: persistedStep,
                resumed_run: resumedRun,
                ...(resume.replayed ? { replayed: true } : {})
            }, materialization),
            companyAuthorityApproval
        );
    }

    async resolveHumanStep(stepId, input = {}, actor = {}) {
        await this.prepareProjectAccess(actor);
        await this.repository.sync?.();
        let initialStep = this.repository.getHumanStep(stepId);
        if (!initialStep) throw AppError.notFound('workflow_human_step', stepId);
        if (input.run_id && input.run_id !== initialStep.workflow_run_id) {
            throw AppError.validation(`human step '${stepId}' does not belong to run '${input.run_id}'`);
        }
        const hasCompanyAuthorityMarker = Object.prototype.hasOwnProperty.call(
            initialStep.metadata || {},
            'company_authority_human_approval'
        );
        const projectAccessBinding = hasCompanyAuthorityMarker
            && this.companyAuthorityHumanApprovalService?.verifiedProjectAccessBinding
            ? this.companyAuthorityHumanApprovalService.verifiedProjectAccessBinding(initialStep)
            : null;
        const projectAccessId = projectAccessBinding
            ? projectAccessBinding.project_access_key
            : initialStep.project_id;
        this.assertProjectAccess(projectAccessId, actor);
        this.assertHumanStepAccess(initialStep, actor);
        if (this._isCanonicalTaskHumanStep(initialStep)) {
            // Cached materialization and resume/checkpoint paths can return
            // without calling the Task store. Recheck current grants before
            // any of those paths, including a rejection of a multi-project output.
            this._assertRoutineTaskProjectAccess(initialStep, actor);
            input = this._canonicalTaskApprovalInput(initialStep, input);
        }
        const initialResolution = input.resolution || input.status || 'approved';
        const companyAuthorityRequired = initialStep.metadata?.company_authority_required === true;
        const companyAuthorityBound = companyAuthorityRequired
            || hasCompanyAuthorityMarker
            || Boolean(this.companyAuthorityHumanApprovalService?.isBound?.(initialStep));
        if (
            companyAuthorityBound
            && initialStep.status === 'pending'
            && isApprovedHumanResolution(initialResolution)
            && !this.companyAuthorityHumanApprovalService?.resolve
        ) {
            throw new AppError(
                'Company Authority human approval service is unavailable',
                { code: 'company_authority_human_approval_unavailable', statusCode: 503 }
            );
        }
        let companyAuthorityApproval = null;
        const shouldPrepareCanonicalTaskCheckpoint = initialStep.status === 'pending'
            && isApprovedHumanResolution(initialResolution)
            && this._isCanonicalTaskHumanStep(initialStep)
            && Boolean(this.canonicalTaskService?.materializeWorkflowApproval)
            && this.checkpointRepository
            && this._isApprovalOnlyWorkflow(this.repository.getWorkflow(initialStep.workflow_id))
            && !companyAuthorityBound;
        if (shouldPrepareCanonicalTaskCheckpoint) {
            return this._resolveWithCheckpoint(initialStep, input, actor);
        }
        await this._reconcileCanonicalTaskCheckpoints({ humanStepId: stepId });
        if (!isApprovedHumanResolution(initialResolution)) {
            await this._dropOrphanedApprovalClaims(initialStep.workflow_run_id);
        }
        initialStep = this.repository.getHumanStep(stepId);
        const resolution = initialResolution;
        const approvedResolution = isApprovedHumanResolution(resolution);
        const existingHumanResumeIntent = this._humanResumeIntent(initialStep);
        if (initialStep.status === 'approved' && existingHumanResumeIntent) {
            this._assertHumanResumeInputMatchesIntent(initialStep, input, existingHumanResumeIntent);
            return this._resumeHumanStepFromIntent(initialStep, existingHumanResumeIntent, actor);
        }
        const canonicalTaskStep = this._isCanonicalTaskHumanStep(initialStep);
        const materializationAvailable = Boolean(this.canonicalTaskService?.materializeWorkflowApproval);
        const materializationEnabled = canonicalTaskStep && materializationAvailable;
        if (initialStep.status === 'approved' && approvedResolution && this._isCanonicalTaskHumanStep(initialStep)) {
            if (!materializationEnabled && !initialStep.canonical_task_materialization) {
                throw AppError.conflict(`human step '${stepId}' is already ${initialStep.status}`);
            }
            const materialization = initialStep.canonical_task_materialization
                || await this._materializeCanonicalTaskApproval(initialStep, input, actor);
            const persisted = initialStep.canonical_task_materialization
                ? initialStep
                : this._recordMaterialization(initialStep, materialization, actor);
            return this._withMaterialization({
                human_step: persisted,
                resumed_run: this.repository.getRun(initialStep.workflow_run_id)
            }, materialization);
        }
        if (initialStep.status !== 'pending') {
            throw AppError.conflict(`human step '${stepId}' is already ${initialStep.status}`);
        }
        if (approvedResolution && canonicalTaskStep && !materializationAvailable) {
            throw new AppError(
                'Canonical Task service is unavailable',
                { code: 'task_store_unavailable', statusCode: 503 }
            );
        }
        if (resolution === 'needs_changes' && this._isCanonicalTaskHumanStep(initialStep)) {
            throw AppError.conflict('Canonical Task candidates require changes before approval', {
                human_step_id: initialStep.id,
                resolution
            });
        }
        if (
            approvedResolution
            && materializationEnabled
            && this.checkpointRepository
            && this._isApprovalOnlyWorkflow(this.repository.getWorkflow(initialStep.workflow_id))
            && !companyAuthorityBound
        ) {
            return this._resolveWithCheckpoint(initialStep, input, actor);
        }
        let materialization = null;
        let resumeIntent = null;
        const resolvedStatus = approvedResolution ? 'approved' : resolution;
        const mutation = await this._transaction(async () => {
            const step = this.repository.getHumanStep(stepId);
            if (!step) throw AppError.notFound('workflow_human_step', stepId);
            if (step.status !== 'pending') {
                const existingIntent = this._humanResumeIntent(step);
                if (step.status === 'approved' && existingIntent) {
                    this._assertHumanResumeInputMatchesIntent(step, input, existingIntent);
                    return { resumeExisting: step, resumeIntent: existingIntent };
                }
                throw AppError.conflict(`human step '${stepId}' is already ${step.status}`);
            }
            if (!approvedResolution) {
                const claimedSteps = this.repository.listHumanSteps(step.workflow_run_id)
                    .filter((item) => isPendingHumanStepStatus(item.status) && item.metadata?.[HUMAN_STEP_DECISION_CLAIM]);
                if (claimedSteps.length) {
                    throw this._humanStepDecisionConflict(
                        { ...step, status: 'being approved' },
                        `human step '${claimedSteps[0].id}' is being approved; '${stepId}' cannot be ${resolvedStatus}`
                    );
                }
            }
            if (companyAuthorityBound && approvedResolution) {
                companyAuthorityApproval = await this.companyAuthorityHumanApprovalService.resolve({
                    step,
                    input,
                    actor
                });
                if (!companyAuthorityApproval
                    || !companyAuthorityApproval.receipt?.receipt_id
                    || !companyAuthorityApproval.consumed_at
                    || !companyAuthorityApproval.consumed_by
                    || !companyAuthorityApproval.fresh_context) {
                    throw new AppError(
                        'Company Authority human approval did not produce a valid consumed receipt',
                        { code: 'company_authority_human_approval_invalid', statusCode: 503 }
                    );
                }
            }
            if (approvedResolution && materializationEnabled) {
                materialization = await this._materializeCanonicalTaskApproval(step, input, actor);
            }
            const previousRun = this.repository.getRun(step.workflow_run_id);
            const workflow = this.repository.getWorkflow(step.workflow_id);
            const resolved = this.repository.updateHumanStep(stepId, {
                status: resolvedStatus,
                response_ref: input.response_ref || input.responseRef || null,
                reason: input.reason || step.reason || null,
                resolved_at: new Date().toISOString(),
                resolved_by: actor.person_id || actor.sub || 'system',
                ...(materialization ? { canonical_task_materialization: materialization } : {}),
                ...(approvedResolution
                    && this.externalRunService
                    && !this._isApprovalOnlyWorkflow(workflow)
                    ? {
                        metadata: {
                            ...(step.metadata || {}),
                            automation_resume: (resumeIntent = this._buildHumanResumeIntent({
                                step,
                                previousRun,
                                resolved: {
                                    ...step,
                                    response_ref: input.response_ref || input.responseRef || null,
                                    reason: input.reason || step.reason || null
                                },
                                resolution,
                                actor,
                                companyAuthorityApproval
                            }))
                        }
                    }
                    : {})
            });
            if (materialization) this._recordMaterialization(resolved, materialization, actor);
            this.repository.writeAuditLog({
                workspace_id: step.workspace_id,
                project_id: step.project_id,
                actor_id: actor.person_id || actor.sub || 'system',
                action: 'workflow.human_step.resolved',
                target_type: 'workflow_human_step',
                target_id: stepId,
                after: resolved
            });
            if (!approvedResolution) {
                const cancelledHumanStepIds = [];
                if (this._isApprovalOnlyWorkflow(workflow)) {
                    for (const humanStep of this.repository.listHumanSteps(step.workflow_run_id)) {
                        if (humanStep.id !== stepId && isPendingHumanStepStatus(humanStep.status)) {
                            const cancelled = this.repository.updateHumanStep(humanStep.id, {
                                status: 'cancelled',
                                reason: `cancelled_after_${resolvedStatus}`,
                                resolved_at: new Date().toISOString(),
                                resolved_by: actor.person_id || actor.sub || 'system'
                            });
                            if (cancelled) cancelledHumanStepIds.push(cancelled.id);
                        }
                    }
                }
                const closedRun = previousRun
                    ? this.repository.updateRun(previousRun.id, {
                        status: 'cancelled',
                        closure_state: 'closed',
                        human_waiting: false,
                        action_required: 'none',
                        message: this._isApprovalOnlyWorkflow(workflow)
                            ? `${this.approvalOnlyWorkflows.get(workflow.implementation_key).label} stopped after human step ${resolvedStatus}`
                            : `Human step ${resolvedStatus}`,
                        finished_at: new Date().toISOString()
                    })
                    : null;
                this.repository.writeAuditLog({
                    workspace_id: step.workspace_id,
                    project_id: step.project_id,
                    actor_id: actor.person_id || actor.sub || 'system',
                    action: 'workflow.run.human_step.cancelled',
                    target_type: 'workflow_run',
                    target_id: step.workflow_run_id,
                    after: {
                        human_step_id: stepId,
                        resolution: resolvedStatus,
                        cancelled_human_step_ids: cancelledHumanStepIds,
                        status: closedRun?.status || 'cancelled'
                    }
                });
                return {
                    terminal: this._withCompanyAuthorityApproval(
                        this._withMaterialization({ human_step: resolved, resumed_run: closedRun }, materialization),
                        companyAuthorityApproval
                    )
                };
            }
            if (this._isApprovalOnlyWorkflow(workflow) && previousRun) {
                const { label: approvalLabel, prefix: auditPrefix } = this.approvalOnlyWorkflows.get(workflow.implementation_key);
                const allHumanSteps = this.repository.listHumanSteps(step.workflow_run_id);
                const pendingHumanSteps = allHumanSteps.filter((humanStep) => isPendingHumanStepStatus(humanStep.status));
                const approvedHumanSteps = allHumanSteps.filter((humanStep) => isApprovedHumanResolution(humanStep.status));
                const rejectedHumanSteps = allHumanSteps.filter((humanStep) => isRejectedHumanStepStatus(humanStep.status));
                const allApproved = allHumanSteps.length > 0 && approvedHumanSteps.length === allHumanSteps.length;
                const hasRejectedStep = rejectedHumanSteps.length > 0 || previousRun.status === 'cancelled';
                const companyAuthorityRunLink = companyAuthorityApproval ? {
                    company_authority_approval_receipt_id: companyAuthorityApproval.receipt.receipt_id,
                    source_human_step_id: stepId
                } : {};
                const updatedRun = hasRejectedStep
                    ? this.repository.updateRun(previousRun.id, {
                        status: 'cancelled',
                        closure_state: 'closed',
                        human_waiting: false,
                        action_required: 'none',
                        ...companyAuthorityRunLink,
                        message: `${approvalLabel} human approvals stopped after rejected gate`,
                        finished_at: new Date().toISOString()
                    })
                    : this.repository.updateRun(previousRun.id, {
                        status: allApproved ? 'success' : 'waiting_human',
                        closure_state: allApproved ? 'closed' : 'open',
                        human_waiting: !allApproved,
                        action_required: allApproved ? 'none' : 'approve',
                        ...companyAuthorityRunLink,
                        message: allApproved
                            ? `${approvalLabel} human approvals completed`
                            : `${approvalLabel} is waiting for ${pendingHumanSteps.length} human approval(s)`,
                        finished_at: new Date().toISOString()
                    });
                this.repository.writeAuditLog({
                    workspace_id: step.workspace_id,
                    project_id: step.project_id,
                    actor_id: actor.person_id || actor.sub || 'system',
                    action: hasRejectedStep
                        ? `${auditPrefix}.cancelled`
                        : allApproved
                        ? `${auditPrefix}.completed`
                        : `${auditPrefix}.progressed`,
                    target_type: 'workflow_run',
                    target_id: previousRun.id,
                    after: {
                        human_step_id: stepId,
                        approved_human_step_ids: approvedHumanSteps.map((humanStep) => humanStep.id),
                        pending_human_step_ids: pendingHumanSteps.map((humanStep) => humanStep.id),
                        rejected_human_step_ids: rejectedHumanSteps.map((humanStep) => humanStep.id),
                        status: updatedRun?.status || previousRun.status,
                        closure_state: updatedRun?.closure_state || previousRun.closure_state
                    }
                });
                return {
                    terminal: this._withCompanyAuthorityApproval(
                        this._withMaterialization({ human_step: resolved, resumed_run: updatedRun }, materialization),
                        companyAuthorityApproval
                    )
                };
            }
            return { step, resolved, previousRun };
        });
        if (mutation.terminal) return mutation.terminal;
        if (mutation.resumeExisting) {
            return this._resumeHumanStepFromIntent(
                mutation.resumeExisting,
                mutation.resumeIntent,
                actor,
                materialization,
                companyAuthorityApproval
            );
        }
        const { step, resolved, previousRun } = mutation;
        if (this.externalRunService) {
            const intent = resumeIntent || this._buildHumanResumeIntent({
                step,
                previousRun,
                resolved,
                resolution,
                actor,
                companyAuthorityApproval
            });
            return this._resumeHumanStepFromIntent(
                { ...step, metadata: { ...(step.metadata || {}), automation_resume: intent } },
                intent,
                actor,
                materialization,
                companyAuthorityApproval
            );
        }
        const organizationId = actor.organizationId
            || actor.organization_id
            || actor.tenantId
            || actor.tenant_id
            || previousRun?.organizationId
            || previousRun?.organization_id
            || previousRun?.org_id
            || step.organizationId
            || step.organization_id
            || null;
        const humanStepResolution = {
            stepId,
            resolution,
            responseRef: resolved.response_ref,
            reason: resolved.reason,
            companyAuthorityApprovalReceiptId: companyAuthorityApproval?.receipt?.receipt_id || null
        };
        const resume = await this.runWorkflow(step.workflow_id, {
            actorId: actor.person_id || actor.sub || 'system',
            originalRequesterId: step.requested_by || previousRun?.started_by || null,
            projectCodes: actor.projectCodes || [],
            role: actor.role,
            authSource: actor.authSource,
            organizationId,
            projectId: step.project_id || previousRun?.project_id || null,
            parentRunId: step.workflow_run_id,
            triggerType: 'human_resume',
            env: previousRun?.env || 'local',
            humanStepResolution,
            ...(this.externalRunService ? {
                externalRunId: stableAutomationExternalRunId('human-resume', {
                    workflowId: step.workflow_id,
                    runId: step.workflow_run_id,
                    stepId
                }),
                payload: {
                    workflowRunId: step.workflow_run_id,
                    humanStepId: stepId,
                    resolution,
                    responseRef: resolved.response_ref,
                    reason: resolved.reason,
                    companyAuthorityApprovalReceiptId:
                        companyAuthorityApproval?.receipt?.receipt_id || null
                }
            } : {})
        });
        const resumedRun = workflowRunFromAutomationResult(resume);
        if (!resumedRun) {
            const error = new Error('human resume did not return a workflow run');
            error.code = 'automation_human_resume_run_missing';
            error.status = 503;
            error.statusCode = 503;
            throw error;
        }
        await this._transaction(() => {
            this.repository.writeAuditLog({
                workspace_id: step.workspace_id,
                project_id: step.project_id,
                actor_id: actor.person_id || actor.sub || 'system',
                action: 'workflow.run.human_step.resumed',
                target_type: 'workflow_run',
                target_id: resumedRun.id,
                after: {
                    human_step_id: stepId,
                    previous_run_id: step.workflow_run_id,
                    status: resumedRun.status
                }
            });
        });
        return this._withCompanyAuthorityApproval(
            this._withMaterialization({ human_step: resolved, resumed_run: resumedRun }, materialization),
            companyAuthorityApproval
        );
    }

    _isApprovalOnlyWorkflow(workflow) {
        return this.approvalOnlyWorkflows.has(workflow?.implementation_key);
    }

    async _transaction(callback) {
        if (typeof this.repository.transaction === 'function') {
            return this.repository.transaction(callback);
        }
        return callback();
    }
}
