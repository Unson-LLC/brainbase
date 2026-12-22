import { execFileSync } from 'node:child_process';
import { describe, it } from 'vitest';

describe('automation run core package contract', () => {
    it('resolves the public subpath and preserves the durable run exports', () => {
        execFileSync(process.execPath, ['--input-type=module', '--eval', `
            import assert from 'node:assert/strict';
            import { access } from 'node:fs/promises';
            import * as core from '@unson/brainbase-mcp/automation-run-core';
            import * as durable from '@unson/brainbase-mcp/automation-run';

            assert.equal(core.AutomationRunService, durable.AutomationRunService);
            assert.equal(core.AutomationControlRuntime, durable.AutomationControlRuntime);
            assert.equal(core.createOssAutomationRunService, durable.createAutomationRunService);
            for (const name of [
                'WorkflowAutomationRunService', 'WorkflowControlRuntime', 'createAutomationRuntimeServices',
                'AutomationRuntimeDefaultsService', 'InMemoryWorkflowCheckpointRepository',
                'PostgresWorkflowCheckpointRepository', 'InMemoryWorkflowRepository', 'JsonFileWorkflowRepository',
                'WorkflowRunner', 'CompanionApprovalInboxService'
            ]) {
                assert.equal(typeof core[name], 'function', name);
            }
            await access('dist/automation-run-core/index.d.ts');
        `], { timeout: 20_000 });
    }, 25_000);
});
