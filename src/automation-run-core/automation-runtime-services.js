import { AgentControlCatalogService } from './agent-control-catalog-service.js';
import { AutomationRuntimeDefaultsService, createBrainbaseAliveWorkflow } from './automation-runtime-defaults-service.js';
import { CompanionApprovalInboxService } from './companion-approval-inbox-service.js';
import { LoopIntentService } from './loop-intent-service.js';
import { WorkflowAutomationRunService } from './workflow-automation-run-service.js';
import { WorkflowControlRuntime } from './workflow-control-runtime.js';

/**
 * Compose shared workflow services over a caller-owned repository and access policy.
 * @template Actor
 * @param {{
 *   repository: object,
 *   projectAccessPolicy: import('./project-access-policy.js').WorkflowProjectAccessPolicy<Actor>,
 *   createDefaultWorkflow?: () => object,
 *   runner?: Pick<import('./workflow-runner.js').WorkflowRunner, 'runWorkflow'>,
 *   runPorts?: Partial<Omit<ConstructorParameters<typeof WorkflowAutomationRunService>[0],
 *     'repository' | 'runner' | 'ensureDefaultWorkflows' | 'prepareProjectAccess' |
 *     'assertProjectSelectable' | 'assertProjectAccess'>>
 * }} options
 */
export function createAutomationRuntimeServices({
    repository,
    projectAccessPolicy,
    createDefaultWorkflow = createBrainbaseAliveWorkflow,
    runner,
    runPorts
}) {
    if (!repository) throw new TypeError('Automation runtime requires repository');
    const runtime = new WorkflowControlRuntime({ repository, projectAccessPolicy });
    const automationRuntimeDefaultsService = new AutomationRuntimeDefaultsService({ repository, createDefaultWorkflow });
    return {
        agentControlCatalogService: new AgentControlCatalogService({ runtime }),
        loopIntentService: new LoopIntentService({ runtime }),
        automationRuntimeDefaultsService,
        ...(runner ? {
            automationRunService: new WorkflowAutomationRunService({
                ...runPorts,
                repository,
                runner,
                ensureDefaultWorkflows: () => automationRuntimeDefaultsService.ensure(),
                prepareProjectAccess: (actor) => projectAccessPolicy.prepare(actor),
                assertProjectSelectable: (projectId, actor) => projectAccessPolicy.assertProjectSelectable(projectId, actor),
                assertProjectAccess: (projectId, actor) => projectAccessPolicy.assertProjectAccess(projectId, actor)
            })
        } : {}),
        companionApprovalInboxService: new CompanionApprovalInboxService({ repository, projectAccessPolicy })
    };
}
