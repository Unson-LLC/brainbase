import { AgentControlCatalogService } from './agent-control-catalog-service.js';
import { AutomationRuntimeDefaultsService, createBrainbaseAliveWorkflow } from './automation-runtime-defaults-service.js';
import { CompanionApprovalInboxService } from './companion-approval-inbox-service.js';
import { LoopIntentService } from './loop-intent-service.js';
import { WorkflowControlRuntime } from './workflow-control-runtime.js';

/**
 * Compose shared workflow services over a caller-owned repository and access policy.
 * @template Actor
 * @param {{
 *   repository: object,
 *   projectAccessPolicy: import('./project-access-policy.js').WorkflowProjectAccessPolicy<Actor>,
 *   createDefaultWorkflow?: () => object
 * }} options
 */
export function createAutomationRuntimeServices({
    repository,
    projectAccessPolicy,
    createDefaultWorkflow = createBrainbaseAliveWorkflow
}) {
    if (!repository) throw new TypeError('Automation runtime requires repository');
    const runtime = new WorkflowControlRuntime({ repository, projectAccessPolicy });
    return {
        agentControlCatalogService: new AgentControlCatalogService({ runtime }),
        loopIntentService: new LoopIntentService({ runtime }),
        automationRuntimeDefaultsService: new AutomationRuntimeDefaultsService({ repository, createDefaultWorkflow }),
        companionApprovalInboxService: new CompanionApprovalInboxService({ repository, projectAccessPolicy })
    };
}
