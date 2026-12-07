#!/usr/bin/env node
// Merge queue guard for merge_group runs.
//
// The merge queue runs required checks on a temporary branch that combines the
// base branch with every pull request queued ahead of the target. Pull request
// runs skip fork heads on the self-hosted runner and read the PR body, but a
// merge_group event has no pull_request object. This guard restores both rules
// for the whole group before any self-hosted job continues:
//   - the event targets an allowed base and names a well-formed queue ref,
//   - every pull request in the group comes from this repository,
//   - optionally, every pull request body carries a valid Brainbase task line.
// Anything that cannot be verified fails closed. The workflow must run this
// file from the trusted base commit, not from the merge group head.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkPrBody } from './check-pr-brainbase-line.mjs';

export const DEFAULT_ALLOWED_BASES = Object.freeze(['develop', 'main']);
const SHA = /^[0-9a-f]{40}$/;
const QUEUE_REF = /^refs\/heads\/gh-readonly-queue\/(.+)\/pr-([1-9][0-9]*)-([0-9a-f]{40})$/;

export const MERGE_QUEUE_QUERY = `query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    mergeQueue(branch: $branch) {
      entries(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          position
          headCommit { oid }
          pullRequest {
            number
            isCrossRepository
            baseRefName
            body
            headRepository { nameWithOwner }
            author { __typename login }
          }
        }
      }
    }
  }
}`;

export class GuardError extends Error {}

function fail(message) {
  throw new GuardError(message);
}

export function validateMergeGroupEvent(event, { repository, allowedBases = DEFAULT_ALLOWED_BASES, githubSha } = {}) {
  if (!event || typeof event !== 'object') fail('The event payload is missing.');
  if (event.action !== 'checks_requested') fail(`Unsupported merge_group action: ${JSON.stringify(event.action)}.`);
  const group = event.merge_group;
  if (!group || typeof group !== 'object') fail('The merge_group object is missing.');
  const fullName = event.repository?.full_name;
  if (!repository || fullName !== repository) fail(`The event repository ${JSON.stringify(fullName)} is not ${JSON.stringify(repository)}.`);
  for (const key of ['head_sha', 'base_sha']) {
    if (typeof group[key] !== 'string' || !SHA.test(group[key])) fail(`merge_group.${key} is not a full commit SHA.`);
  }
  if (group.head_sha === group.base_sha) fail('merge_group.head_sha equals base_sha; the group has no changes.');
  if (githubSha !== undefined && githubSha !== group.head_sha) fail('GITHUB_SHA does not match merge_group.head_sha.');
  const baseMatch = typeof group.base_ref === 'string' ? /^refs\/heads\/(.+)$/.exec(group.base_ref) : null;
  if (!baseMatch) fail('merge_group.base_ref is not a branch ref.');
  const baseBranch = baseMatch[1];
  if (!allowedBases.includes(baseBranch)) fail(`merge_group.base_ref ${JSON.stringify(group.base_ref)} is not an allowed base.`);
  const queueMatch = typeof group.head_ref === 'string' ? QUEUE_REF.exec(group.head_ref) : null;
  if (!queueMatch) fail('merge_group.head_ref is not a merge queue ref.');
  if (queueMatch[1] !== baseBranch) fail('merge_group.head_ref targets a different base branch.');
  return {
    baseBranch,
    baseSha: group.base_sha,
    headSha: group.head_sha,
    lastPullRequest: Number(queueMatch[2]),
  };
}

// Each queue entry's head commit contains the base plus every entry ahead of it.
// The group for head_sha is therefore the matching entry and all entries before it.
export function selectGroupEntries(queue, headSha) {
  const entries = queue?.entries;
  if (!entries || !Array.isArray(entries.nodes)) fail('The merge queue could not be read.');
  const sorted = [...entries.nodes].sort((a, b) => a.position - b.position);
  const index = sorted.findIndex((entry) => entry?.headCommit?.oid === headSha);
  if (index < 0) {
    fail(entries.pageInfo?.hasNextPage
      ? 'The merge group head is beyond the first 100 queue entries.'
      : 'No queue entry has the merge group head; the group may have been destroyed.');
  }
  return sorted.slice(0, index + 1);
}

function authorLogin(author) {
  if (!author?.login) return '';
  return author.__typename === 'Bot' ? `${author.login}[bot]` : author.login;
}

export function validateGroupEntries(entries, { repository, baseBranch, lastPullRequest, checkBrainbaseLine = false }) {
  if (!entries.length) fail('The merge group is empty.');
  const seen = new Set();
  const errors = [];
  for (const entry of entries) {
    const pr = entry?.pullRequest;
    if (!pr || !Number.isInteger(pr.number)) fail('A queue entry has no pull request.');
    if (seen.has(pr.number)) fail(`Pull request #${pr.number} appears twice in the group.`);
    seen.add(pr.number);
    if (pr.isCrossRepository !== false || pr.headRepository?.nameWithOwner !== repository) {
      errors.push(`#${pr.number}: the head is not in ${repository}; fork pull requests are not checked on the self-hosted runner.`);
    }
    if (pr.baseRefName !== baseBranch) errors.push(`#${pr.number}: the base is ${JSON.stringify(pr.baseRefName)}, not ${baseBranch}.`);
    if (checkBrainbaseLine) {
      const result = checkPrBody(pr.body, authorLogin(pr.author));
      if (!result.ok) errors.push(`#${pr.number}: ${result.message}`);
    }
  }
  const last = entries[entries.length - 1].pullRequest.number;
  if (last !== lastPullRequest) errors.push(`The queue ref names #${lastPullRequest}, but the matching entry is #${last}.`);
  if (errors.length) fail(errors.join('\n'));
  return entries.map((entry) => entry.pullRequest.number);
}

export async function fetchMergeQueue({ repository, baseBranch, token, url = 'https://api.github.com/graphql', fetchImpl = fetch }) {
  if (!token) fail('GITHUB_TOKEN is required to read the merge queue.');
  const [owner, name] = repository.split('/');
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: MERGE_QUEUE_QUERY, variables: { owner, name, branch: baseBranch } }),
    });
  } catch (error) {
    fail(`The merge queue request failed: ${error.message}`);
  }
  if (!response.ok) fail(`The merge queue request returned HTTP ${response.status}.`);
  const payload = await response.json();
  if (payload.errors?.length) fail(`The merge queue query failed: ${payload.errors.map((e) => e.message).join('; ')}`);
  const queue = payload.data?.repository?.mergeQueue;
  if (!queue) fail(`No merge queue is configured for ${baseBranch}.`);
  return queue;
}

export async function runGuard({ env, argv = [], fetchImpl = fetch }) {
  if (env.GITHUB_EVENT_NAME !== 'merge_group') fail(`This guard only runs for merge_group, not ${JSON.stringify(env.GITHUB_EVENT_NAME)}.`);
  if (!env.GITHUB_EVENT_PATH) fail('GITHUB_EVENT_PATH is missing.');
  let event;
  try {
    event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  } catch (error) {
    fail(`The event payload could not be read: ${error.message}`);
  }
  const repository = env.GITHUB_REPOSITORY;
  const target = validateMergeGroupEvent(event, { repository, githubSha: env.GITHUB_SHA });
  const queue = await fetchMergeQueue({
    repository,
    baseBranch: target.baseBranch,
    token: env.GITHUB_TOKEN,
    url: env.GITHUB_GRAPHQL_URL || undefined,
    fetchImpl,
  });
  const entries = selectGroupEntries(queue, target.headSha);
  const numbers = validateGroupEntries(entries, {
    repository,
    baseBranch: target.baseBranch,
    lastPullRequest: target.lastPullRequest,
    checkBrainbaseLine: argv.includes('--check-brainbase-line'),
  });
  return { ...target, pullRequests: numbers };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await runGuard({ env: process.env, argv: process.argv.slice(2) });
    const line = `Merge group ${result.headSha} on ${result.baseBranch} (${result.baseSha}) contains ${result.pullRequests.map((n) => `#${n}`).join(', ')}.`;
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  } catch (error) {
    console.error(error instanceof GuardError ? error.message : error);
    process.exitCode = 1;
  }
}
