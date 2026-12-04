import { access } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

describe('automation run core package contract', () => {
    it('resolves the public subpath and preserves the durable run exports', async () => {
        const core = await import('@unson/brainbase-mcp/automation-run-core');
        const durable = await import('@unson/brainbase-mcp/automation-run');
        expect(core.AutomationRunService).toBe(durable.AutomationRunService);
        expect(core.AutomationControlRuntime).toBe(durable.AutomationControlRuntime);
        expect(core.createOssAutomationRunService).toBe(durable.createAutomationRunService);
        for (const name of [
            'WorkflowAutomationRunService', 'WorkflowControlRuntime', 'createAutomationRuntimeServices',
            'AutomationRuntimeDefaultsService', 'InMemoryWorkflowCheckpointRepository',
            'PostgresWorkflowCheckpointRepository', 'InMemoryWorkflowRepository', 'JsonFileWorkflowRepository',
            'WorkflowRunner', 'CompanionApprovalInboxService'
        ]) {
            expect(typeof core[name], name).toBe('function');
        }
        await access(new URL('../dist/automation-run-core/index.d.ts', import.meta.url));
    });
});
