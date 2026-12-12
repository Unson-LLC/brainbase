---
name: verify-oss-package
description: Verify a change to the Brainbase OSS package - build, the full test suite, the packed npm exports, and the PR's own Story and Spec. Does not verify production identity providers, hosts or email delivery.
---

# OSS package verification

Run from the repository root. Read the PR diff and the Story and Spec it names before interpreting results.

1. Record `git rev-parse HEAD`, Node/npm versions and the PR head. Verify the tested commit equals the reported PR head; recheck before reporting. Record this skill as `verification/SKILL.md@<tested SHA>`.
2. Before running npm, select a writable cache and export it for every command, including tests that spawn npm. Probe the configured cache with a real write because a read-only mount can appear writable in a permission check. Run the remaining commands in the same shell.

   ```sh
   npm_cache=$(npm config get cache) || exit 1
   if mkdir -p -- "$npm_cache" 2>/dev/null &&
      probe=$(mktemp "$npm_cache/.brainbase-verify.XXXXXXXX" 2>/dev/null); then
     rm -- "$probe" || exit 1
   else
     npm_cache=$(mktemp -d "${TMPDIR:-/tmp}/brainbase-verify-npm.XXXXXXXX") || exit 1
     trap 'rm -rf -- "$npm_cache"' EXIT
   fi
   unset NPM_CONFIG_CACHE
   export npm_config_cache="$npm_cache"
   ```

   Install locked dependencies with `npm ci --ignore-scripts` if absent. Run `npm run build`.
3. Take the full package suite from CI when CI already ran it for this exact head. Run, in the checkout of the tested head:

   ```sh
   node verification/ci-full-suite.mjs --repository <owner/repo> --pr <number> --head <tested SHA>
   ```

   It reads only `.github/workflows/test.yml` runs of the `pull_request` event for the same head SHA, this repository and the job `build-and-test (22, complete)` with its complete-suite and consumer-smoke steps. Results from another head, workflow, job, repository or fork are never used. It falls back when the PR changes `.github/workflows/test.yml` or the head's workflow no longer runs the full suite. While CI is queued or running it rereads every 30 seconds for at most 20 minutes. It prints one line; record it as `repository-tests: <line>`.
   - Exit 0, `PASS: CI <job URL> head=<sha> conclusion=success`: do not rerun the full suite. Run the checks CI does not cover: the tests for the PR's changes (`git diff --name-only <base SHA>...<tested SHA>`; run changed test files with `npx --no-install vitest run <files> --maxWorkers=3`, and tests importing changed source files with `npx --no-install vitest related --run <files> --maxWorkers=3`), and the focused checks the PR names. The CI job URL is the evidence for the full suite.
   - Exit 1, `FAIL: CI ...`: the result is FAIL. Do not rerun the suite to overturn CI.
   - Exit 3, `N/A: ...` (no run, cancelled, timed out, skipped, still pending after 20 minutes, unreadable, or `BRAINBASE_VERIFY_CI=runner`): run the full suite on this host as before. Run `npm test -- --maxWorkers=3 --testTimeout=60000 --hookTimeout=90000` and allow at least 30 minutes. The Git dependency install, UI scan and queue stdio contract have their own test timeouts of 10 minutes, 6 minutes and 2 minutes respectively. Also run `npx --no-install vitest run tests/npm-consumer-smoke.integration.test.ts --maxWorkers=2`; the consumer test packs the built artifact and imports the public exports from a separate consumer, so a source import alone is insufficient. Run the focused checks the PR names as well.

   CI runs `pull_request` on the merge of head and base, not on the head alone; report that as a limitation when the result comes from CI.
4. Inspect the change against its Story and Spec: each acceptance criterion the PR claims, removed or changed public exports (they must be recorded as breaking in `docs/releases/`), and anything the tests cannot prove. Report uncovered guarantees explicitly.
5. Report each executed command, exit status and test counts, plus any failures and limitations in durable PR evidence. Missing prerequisites or skipped required checks are FAIL, not PASS. PASS requires build and all selected tests to pass, with no unresolved violation of the Story or Spec found in inspection. The full suite counts as passed only through this host's run or a `PASS: CI` line from step 3; CI success alone, without steps 1, 2, 4 and the change-related tests, is not skill execution.

When authorized to publish verification, link the evidence in a separate machine record:
`RUNNER_VERIFY repository=<owner/repo> pr=<number> head=<tested SHA> skill=verification/SKILL.md@<tested SHA> result=<PASS|FAIL> evidence=<comment URL>`.
Do not publish a result for an untested or changed head. This workflow does not authorize npm publication, deployment, marking a draft ready or merging.
