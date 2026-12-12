import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const selfHostedRunner = 'runs-on: [self-hosted, Linux, X64, unson-ci-linux]';
const backupRunner = "runs-on: ${{ fromJSON(vars.CI_RUNNER_BACKUP == 'on' && '\"ubuntu-latest\"' || '[\"self-hosted\",\"Linux\",\"X64\",\"unson-ci-linux\"]') }}";
const workflowPaths = [
  '.github/workflows/adr-index.yml',
  '.github/workflows/test.yml',
  '.github/workflows/npm-publish.yml',
  '.github/workflows/docs-cloudflare-pages.yml',
  '.github/workflows/public-message-promotion.yml'
] as const;

async function readRepoFile(path: string): Promise<string> {
  return readFile(new URL(`../${path}`, import.meta.url), 'utf8');
}

describe('public CI self-hosted runner policy', () => {
  it('AC-001 runs package CI and every non-publication job on the EVO-X2 labels, with npm publish as the only hosted exception', async () => {
    const workflows = await Promise.all(workflowPaths.map((path) => readRepoFile(path)));
    for (const [index, workflow] of workflows.entries()) {
      const jobs = workflowPaths[index] === '.github/workflows/npm-publish.yml'
        ? workflow.slice(0, workflow.indexOf('  publish:'))
        : workflow;
      const runsOn = jobs.match(/^[ \t]*runs-on:.*$/gmu) ?? [];
      expect(runsOn, workflowPaths[index]).not.toHaveLength(0);
      expect(runsOn.every((line) => line.trim() === backupRunner), workflowPaths[index]).toBe(true);
      expect(jobs, workflowPaths[index]).not.toMatch(/windows-latest|macos-latest/u);
    }

    const formalValidationJob = workflows[workflowPaths.indexOf('.github/workflows/test.yml')]
      .slice(workflows[workflowPaths.indexOf('.github/workflows/test.yml')].indexOf('  formal-release-validate-linux:'));
    expect(formalValidationJob).toMatch(/^  formal-release-validate-linux:\n/u);
    expect(formalValidationJob).toMatch(/^    runs-on: \$\{\{ fromJSON\(vars\.CI_RUNNER_BACKUP == 'on' && '"ubuntu-latest"' \|\| '\["self-hosted","Linux","X64","unson-ci-linux"\]'\) \}\}$/mu);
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

    expect(testJob).toMatch(
      /if: \$\{\{ github\.event\.pull_request\.head\.repo\.full_name == github\.repository \}\}/u
    );
    expect(docsJob).toMatch(
      /if: \$\{\{ github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.head\.repo\.full_name == github\.repository \}\}/u
    );
    // The classify job runs first, under the same fork guard; the later jobs need it.
    const classifyJob = docsWorkflow.slice(docsWorkflow.indexOf('  classify:\n'), docsWorkflow.indexOf('  validate-and-publish:\n'));
    expect(classifyJob).toMatch(
      /if: \$\{\{ github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.head\.repo\.full_name == github\.repository \}\}/u
    );
    expect(docsWorkflow).toMatch(/  pages-write-stopped:\n[\s\S]*?    needs: classify\n/u);
    expect(docsWorkflow).toMatch(/  deploy-pages:\n[\s\S]*?    needs: \[classify, validate-and-publish\]\n/u);
    const adrWorkflow = await readRepoFile('.github/workflows/adr-index.yml');
    expect(adrWorkflow).toContain("if: ${{ github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository }}");
    expect(adrWorkflow).not.toMatch(/pull_request_target:|paths:/u);
    expect(testWorkflow).not.toMatch(/pull_request_target:/u);
    expect(docsWorkflow).not.toMatch(/pull_request_target:/u);
  });

  it('AC-010 validates docs on pull requests to main and deploys only from a push to main or a manual run', async () => {
    const docsWorkflow = await readRepoFile('.github/workflows/docs-cloudflare-pages.yml');
    const pullRequestTrigger = docsWorkflow.slice(docsWorkflow.indexOf('  pull_request:'), docsWorkflow.indexOf('  push:'));

    expect(pullRequestTrigger).toMatch(/    branches:\n      - develop\n      - main\n/u);
    expect(docsWorkflow).toMatch(/if \[ "\$EVENT_NAME" = "push" \] && \[ "\$GITHUB_REF" = "refs\/heads\/main" \]; then/u);
    expect(docsWorkflow).toMatch(/elif \[ "\$EVENT_NAME" = "workflow_dispatch" \] && \[ "\$MANUAL_DEPLOY" = "true" \]; then/u);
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
    expect(guide).toContain('`test.yml`の`formal-release-validate-linux`は同じself-hostedラベルで実行する');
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
    // Item #1843: the docs workflow has four jobs. No job header carries env, and
    // the Cloudflare and Worker secrets stay on the steps that use them.
    for (const job of ['classify', 'validate-and-publish', 'pages-write-stopped', 'deploy-pages']) {
      const start = docsWorkflow.indexOf(`  ${job}:\n`);
      expect(start, job).toBeGreaterThan(0);
      const jobHeader = docsWorkflow.slice(start, docsWorkflow.indexOf('    steps:', start));
      expect(jobHeader, job).not.toMatch(/^\s*env:/mu);
      expect(jobHeader, job).not.toMatch(/secrets\./u);
    }
    const classifyJob = docsWorkflow.slice(docsWorkflow.indexOf('  classify:\n'), docsWorkflow.indexOf('  validate-and-publish:\n'));
    const stoppedJob = docsWorkflow.slice(docsWorkflow.indexOf('  pages-write-stopped:\n'), docsWorkflow.indexOf('  deploy-pages:\n'));
    expect(classifyJob).not.toMatch(/secrets\./u);
    expect(stoppedJob).not.toMatch(/secrets\./u);
    const validateStep = sliceStep(docsWorkflow, 'Validate bounded Worker secret target', 'Sync and verify Worker service token');
    const syncStep = sliceStep(docsWorkflow, 'Sync and verify Worker service token', 'Pack the validated site for the deploy job');
    const requireStep = sliceStep(docsWorkflow, 'Require Cloudflare deployment credentials', 'Deploy verified build to Cloudflare Pages');
    const deployStep = sliceStep(docsWorkflow, 'Deploy verified build to Cloudflare Pages', 'Read back the public site');
    for (const step of [validateStep, syncStep, requireStep, deployStep]) expect(step.length).toBeGreaterThan(0);
    for (const step of [validateStep, syncStep, requireStep]) {
      expect(step).toMatch(/CLOUDFLARE_ACCOUNT_ID: \$\{\{ secrets\.CLOUDFLARE_ACCOUNT_ID \}\}/u);
      expect(step).toMatch(/CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/u);
    }
    expect(validateStep).toMatch(/if: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.sync_service_jwt == true \}\}/u);
    expect(syncStep).toMatch(/if: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.sync_service_jwt == true \}\}/u);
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
    // docs-cloudflare-pages.yml checks out in its classify, validate and deploy jobs (Item #1843).
    expect(checkouts).toHaveLength(9);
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
