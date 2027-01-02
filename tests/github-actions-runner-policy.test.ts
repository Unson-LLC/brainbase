import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const selfHostedRunner = 'runs-on: [self-hosted, Linux, X64, unson-ci-linux]';
const backupRunner = "runs-on: ${{ fromJSON(vars.CI_RUNNER_BACKUP == 'on' && '\"ubuntu-latest\"' || '[\"self-hosted\",\"Linux\",\"X64\",\"unson-ci-linux\"]') }}";
// Light runners are reserved for merge group guards, the ADR index job, and the
// VibePro producer contract job (checked in scripts/merge-group-guard.node-test.mjs).
const lightRunner = 'runs-on: [self-hosted, Linux, X64, unson-ci-light]';
const mergeGroupWorkflows = new Set([
  '.github/workflows/adr-index.yml',
  '.github/workflows/pr-brainbase-line.yml',
  '.github/workflows/test.yml'
]);
const workflowPaths = [
  '.github/workflows/adr-index.yml',
  '.github/workflows/pr-brainbase-line.yml',
  '.github/workflows/test.yml',
  '.github/workflows/npm-publish.yml',
  '.github/workflows/docs-cloudflare-pages.yml',
  '.github/workflows/public-message-promotion.yml'
] as const;

async function readRepoFile(path: string): Promise<string> {
  return readFile(new URL(`../${path}`, import.meta.url), 'utf8');
}

describe('public CI self-hosted runner policy', () => {
  it('AC-001 checks hosted package CI, backup selection and light merge guards', async () => {
    const workflows = await Promise.all(workflowPaths.map((path) => readRepoFile(path)));
    for (const [index, workflow] of workflows.entries()) {
      const jobs = workflowPaths[index] === '.github/workflows/npm-publish.yml'
        ? workflow.slice(0, workflow.indexOf('  publish:'))
        : workflow;
      const runsOn = (jobs.match(/^[ \t]*runs-on:.*$/gmu) ?? []).map((line) => line.trim());
      expect(runsOn, workflowPaths[index]).not.toHaveLength(0);
      const hasGuard = mergeGroupWorkflows.has(workflowPaths[index]);
      const hasAdrIndex = workflowPaths[index] === '.github/workflows/adr-index.yml';
      const light = Number(hasGuard) + Number(hasAdrIndex);
      expect(runsOn.filter((line) => line === lightRunner), workflowPaths[index]).toHaveLength(light);
      const expected = workflowPaths[index] === '.github/workflows/test.yml'
        ? 'runs-on: ubuntu-latest'
        : ['.github/workflows/pr-brainbase-line.yml', '.github/workflows/docs-cloudflare-pages.yml'].includes(workflowPaths[index])
          ? backupRunner
          : selfHostedRunner;
      expect(runsOn.filter((line) => line === expected), workflowPaths[index]).toHaveLength(runsOn.length - light);
      if (hasGuard) {
        const guard = jobs.slice(jobs.indexOf('  merge-group-guard:'), jobs.indexOf(lightRunner) + lightRunner.length);
        expect(guard, workflowPaths[index]).toMatch(/^  merge-group-guard:\n/u);
        expect(guard, workflowPaths[index]).toContain("if: ${{ github.event_name == 'merge_group' }}");
      }
      if (hasAdrIndex) {
        const adrIndexJob = jobs.slice(jobs.indexOf('  adr-index:\n')).split(/\n  [\w-]+:\n/u)[0];
        expect(adrIndexJob).toMatch(/^  adr-index:\n/u);
        expect(adrIndexJob.split('\n')).toContain(`    ${lightRunner}`);
      }
      expect(jobs, workflowPaths[index]).not.toMatch(/windows-latest|macos-latest/u);
    }

    const formalValidationJob = workflows[workflowPaths.indexOf('.github/workflows/test.yml')]
      .slice(workflows[workflowPaths.indexOf('.github/workflows/test.yml')].indexOf('  formal-release-validate-linux:'));
    expect(formalValidationJob).toMatch(/^  formal-release-validate-linux:\n/u);
    expect(formalValidationJob).toMatch(/^    runs-on: ubuntu-latest$/mu);
    expect(formalValidationJob).toMatch(/^    permissions:\n      contents: read$/mu);
    expect(formalValidationJob).toMatch(/github\.event\.pull_request\.head\.sha/u);
    expect(formalValidationJob).toMatch(/persist-credentials: false/u);
    expect(formalValidationJob).not.toMatch(/secrets\.|id-token:\s*write/u);
  });

  it('AC-009 keeps npm publication on a GitHub-hosted runner because npm rejects provenance from self-hosted runners', async () => {
    const workflow = await readRepoFile('.github/workflows/npm-publish.yml');
    const publishJob = workflow.slice(workflow.indexOf('  publish:'));
    expect(publishJob.match(/^[ \t]*runs-on:.*$/gmu)?.map((line) => line.trim())).toEqual(['runs-on: ubuntu-latest']);
    expect(publishJob).toMatch(/--provenance/u);
    expect(publishJob).toMatch(/id-token: write/u);
    expect(publishJob).not.toMatch(/github\.event\.pull_request/u);
  });

  it('AC-011 posts verify-skill on a hosted runner for same-repository heads into every target branch', async () => {
    const workflow = await readRepoFile('.github/workflows/verify-skill.yml');
    expect(workflow.match(/^[ \t]*runs-on:.*$/gmu)?.map((line) => line.trim())).toEqual(['runs-on: ubuntu-latest']);
    expect(workflow).toMatch(/  pull_request:\n    types:/u);
    expect(workflow).not.toMatch(/branches:|skipped for base|\$base/u);
    expect(workflow).toMatch(/github\.event\.pull_request\.head\.repo\.full_name == github\.repository/u);
    expect(workflow).toContain('python3 .github/scripts/verify_skill_status.py "$GITHUB_REPOSITORY" "$PR_NUMBER"');
    expect(workflow).not.toMatch(/pull_request_target:|secrets\.|id-token:\s*write|contents:\s*write/u);
    expect(workflow).toMatch(/persist-credentials: false/u);
    for (const line of workflow.match(/^[ \t]*-?[ \t]*uses:.*$/gmu) ?? []) {
      expect(line).toMatch(/uses: [A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40} # v\d+(?:\.\d+)*$/u);
    }
  });

  it('AC-002 runs pull_request jobs only for a head in this repository', async () => {
    const testWorkflow = await readRepoFile('.github/workflows/test.yml');
    const docsWorkflow = await readRepoFile('.github/workflows/docs-cloudflare-pages.yml');
    const testJob = testWorkflow.slice(testWorkflow.indexOf('  build-and-test:'));
    const docsJob = docsWorkflow.slice(docsWorkflow.indexOf('  validate-and-publish:'));

    expect(testJob).toContain(
      "if: ${{ !cancelled() && ((github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository) || github.event_name == 'merge_group') }}"
    );
    expect(testJob).toContain('test "$GUARD_RESULT" = success');
    expect(docsJob).toMatch(
      /if: \$\{\{ github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.head\.repo\.full_name == github\.repository \}\}/u
    );
    const adrWorkflow = await readRepoFile('.github/workflows/adr-index.yml');
    expect(adrWorkflow).toContain("if: ${{ !cancelled() && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) }}");
    expect(adrWorkflow).toContain('test "$GUARD_RESULT" = success');
    expect(adrWorkflow).not.toMatch(/pull_request_target:|paths:/u);
    expect(testWorkflow).not.toMatch(/pull_request_target:/u);
    expect(docsWorkflow).not.toMatch(/pull_request_target:/u);
  });

  it('AC-003 keeps npm publish off the pull request head and publishes without a long-lived npm token', async () => {
    const workflow = await readRepoFile('.github/workflows/npm-publish.yml');
    const validationJob = workflow.slice(workflow.indexOf('  validate:'), workflow.indexOf('  publish:'));
    const publishJob = workflow.slice(workflow.indexOf('  publish:'));

    expect(workflow).not.toMatch(/pull_request_target:/u);
    expect(workflow).toMatch(/  push:\n    branches:\n      - main\n/u);
    expect(workflow).not.toMatch(/github\.event\.pull_request\.head\.(sha|ref)/u);
    expect(workflow).not.toMatch(/ref: \$\{\{ github\.event\.pull_request\.head/u);
    expect(validationJob).toMatch(/ref: main/u);
    expect(publishJob).toMatch(/ref: main/u);
    expect(validationJob).not.toMatch(/NODE_AUTH_TOKEN/u);
    expect(validationJob).not.toMatch(/secrets\.NPM_TOKEN/u);
    expect(publishJob).not.toMatch(/NODE_AUTH_TOKEN/u);
    expect(publishJob).not.toMatch(/secrets\.NPM_TOKEN/u);
    expect(publishJob).toMatch(/id-token: write/u);
  });

  it('AC-004 documents the runner labels and the fork pull request boundary', async () => {
    const guide = await readRepoFile('docs/guides/github-actions-cicd-operating-guide.md');
    expect(guide).toContain('CIの通常jobは、組織のself-hosted runnerである次のラベルだけで実行する。');
    expect(guide).toContain('`test.yml`（`build-and-test`と`formal-release-validate-linux`）は、公開リポジトリで自前ランナー依存を持たないため`runs-on: ubuntu-latest`で実行する');
    expect(guide).toContain('npm provenance（sigstoreの来歴署名）を付けて公開する`npm-publish.yml`のpublish job');
    expect(guide).toContain('`actions/setup-node`の`cache: npm`を使わない');
    expect(guide).toContain(selfHostedRunner);
    expect(guide).toContain('`unson-ci-linux`は「CIの標準環境');
    expect(guide).toContain('workflowで新しい目印を使う前に、必ずランナー側へ先に付ける。');
    expect(guide).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    expect(guide).toContain('author_association');
    expect(guide).toContain('pull requestのheadをcheckoutしない');
    expect(guide).toContain('CLOUDFLARE_API_TOKEN');
    expect(guide).toContain('persist-credentials: false');
    expect(guide).toContain('http.extraheader');
    expect(guide).toContain('40文字のcommit SHA');
  });

  it('AC-010 does not round-trip the shared npm cache through the Actions cache on the self-hosted runner', async () => {
    const workflows = await Promise.all(workflowPaths.map((path) => readRepoFile(path)));
    for (const [index, workflow] of workflows.entries()) {
      expect(workflow, workflowPaths[index]).not.toMatch(/^[ \t]*cache: npm\b/mu);
    }
    const packageJson = JSON.parse(await readRepoFile('package.json')) as Record<string, unknown>;
    // setup-node caches automatically when packageManager is set.
    expect(packageJson.packageManager).toBeUndefined();
  });

  it('AC-008 caps the Vitest workers so concurrent EVO-X2 jobs do not time out', async () => {
    const workflow = await readRepoFile('.github/workflows/test.yml');
    const runs = workflow.match(/^[ \t]*(?:run: )?npm (?:test|run test:integration)\b.*$/gmu) ?? [];
    expect(runs).toHaveLength(2);
    expect(runs[0]).toMatch(/--maxWorkers=4 --testTimeout=30000 --hookTimeout=30000$/u);
    expect(runs[1]).toMatch(/--maxWorkers=6 --testTimeout=30000 --hookTimeout=30000$/u);
  });

  it('AC-005 keeps secrets out of job env and on the steps that use them', async () => {
    const workflows = await Promise.all(workflowPaths.map((path) => readRepoFile(path)));
    for (const [index, workflow] of workflows.entries()) {
      for (const block of jobLevelEnvBlocks(workflow)) {
        expect(block, workflowPaths[index]).not.toMatch(/secrets\./u);
      }
    }

    const docsWorkflow = workflows[workflowPaths.indexOf('.github/workflows/docs-cloudflare-pages.yml')];
    const jobHeader = docsWorkflow.slice(docsWorkflow.indexOf('  validate-and-publish:'), docsWorkflow.indexOf('    steps:'));
    expect(jobHeader).not.toMatch(/^\s*env:/mu);
    const validateStep = sliceStep(docsWorkflow, 'Validate bounded Worker secret target', 'Sync and verify Worker service token');
    const syncStep = sliceStep(docsWorkflow, 'Sync and verify Worker service token', 'Decide whether to deploy');
    const requireStep = sliceStep(docsWorkflow, 'Require Cloudflare deployment credentials', 'Deploy verified build to Cloudflare Pages');
    const deployStep = sliceStep(docsWorkflow, 'Deploy verified build to Cloudflare Pages', 'Read back the public site');
    for (const step of [validateStep, syncStep, requireStep]) {
      expect(step).toMatch(/CLOUDFLARE_ACCOUNT_ID: \$\{\{ secrets\.CLOUDFLARE_ACCOUNT_ID \}\}/u);
      expect(step).toMatch(/CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/u);
    }
    expect(validateStep).toMatch(/BRAINBASE_SERVICE_JWT: \$\{\{ secrets\.BRAINBASE_SERVICE_JWT \}\}/u);
    expect(syncStep).toMatch(/BRAINBASE_SERVICE_JWT: \$\{\{ secrets\.BRAINBASE_SERVICE_JWT \}\}/u);
    expect(requireStep).not.toMatch(/BRAINBASE_SERVICE_JWT/u);
    expect(deployStep).toMatch(/apiToken: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/u);
    expect(deployStep).toMatch(/accountId: \$\{\{ secrets\.CLOUDFLARE_ACCOUNT_ID \}\}/u);
    expect(deployStep).not.toMatch(/BRAINBASE_SERVICE_JWT/u);
  });

  it('AC-006 sets persist-credentials false on every checkout', async () => {
    const workflows = await Promise.all(workflowPaths.map((path) => readRepoFile(path)));
    const checkouts = workflows.flatMap((workflow) => checkoutSections(workflow));
    // Eight job checkouts plus one base-SHA guard checkout in each of three merge_group workflows.
    expect(checkouts).toHaveLength(11);
    for (const section of checkouts) {
      expect(section).toMatch(/persist-credentials: false/u);
    }
    const promotion = workflows[workflowPaths.indexOf('.github/workflows/public-message-promotion.yml')];
    expect(promotion).toMatch(/git -c http\.extraheader="AUTHORIZATION: bearer \$\{GH_TOKEN\}" push --set-upstream origin "\$BRANCH_NAME"/u);
  });

  it('AC-007 pins every action use to a 40-character SHA and tag comment', async () => {
    const workflows = await Promise.all(workflowPaths.map((path) => readRepoFile(path)));
    const uses = workflows.flatMap((workflow) => workflow.match(/^[ \t]*-?[ \t]*uses:.*$/gmu) ?? []);
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) {
      expect(line).toMatch(/uses: [A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40} # v\d+(?:\.\d+)*$/u);
    }
  });
});

function jobLevelEnvBlocks(workflow: string): string[] {
  const lines = workflow.split('\n');
  const blocks: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^    env:\s*$/u.test(lines[index])) continue;
    const block = [lines[index]];
    for (let next = index + 1; next < lines.length; next += 1) {
      if (lines[next].trim() === '' || lines[next].startsWith('      ')) {
        block.push(lines[next]);
        continue;
      }
      break;
    }
    blocks.push(block.join('\n'));
  }
  return blocks;
}

function checkoutSections(workflow: string): string[] {
  return workflow.split(/uses: actions\/checkout@/u).slice(1).map((part) => part.split(/\n[ \t]*- /u)[0]);
}

function sliceStep(workflow: string, startName: string, endName: string): string {
  const start = workflow.indexOf(`      - name: ${startName}`);
  const end = workflow.indexOf(`      - name: ${endName}`);
  return workflow.slice(start, end);
}
