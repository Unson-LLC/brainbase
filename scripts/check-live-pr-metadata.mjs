import { pathToFileURL } from 'node:url';
import { checkPrBody } from './check-pr-brainbase-line.mjs';

export async function checkLivePrMetadata({ env, checkRqId, fetchImpl = fetch }) {
  const { GITHUB_REPOSITORY: repository, PR_NUMBER: number, GITHUB_TOKEN: token } = env;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') || !/^[1-9]\d*$/.test(number ?? '') || !token) {
    throw new Error('Missing or invalid GitHub PR lookup configuration.');
  }

  let pr;
  try {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}/pulls/${number}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error();
    pr = await response.json();
  } catch {
    throw new Error('Could not fetch current PR metadata from GitHub.');
  }
  if (pr?.number !== Number(number) ||
      (pr.body !== null && typeof pr.body !== 'string') ||
      typeof pr.user?.login !== 'string' || !pr.user.login.trim()) {
    throw new Error('GitHub returned incomplete or mismatched PR metadata.');
  }

  return {
    brainbase: checkPrBody(pr.body, pr.user.login),
    rqId: checkRqId ? checkRqIdLine(pr.body, pr.user.login) : { ok: true },
  };
}

function checkRqIdLine(body, author) {
  if (['dependabot[bot]', 'github-actions[bot]'].includes(author)) return { ok: true };
  const values = (body ?? '').split(/\r?\n/)
    .filter(line => line.startsWith('RQ-ID:'))
    .map(line => line.slice('RQ-ID:'.length).trim());

  if (!values.length || values.some(value => ['', '—', 'TBD'].includes(value))) {
    return { ok: false, message: '::error::Fill in the RQ-ID line in the PR body.' };
  }
  for (const value of values) {
    const ids = /^RQ-[0-9]{3,6}(?:[ \t]*,[ \t]*RQ-[0-9]{3,6})*$/.test(value);
    const chore = /^chore\/no-rq[ \t]+\((.*)\)$/.exec(value);
    if (!ids && !chore?.[1]?.trim()) {
      return { ok: true, message: '::warning::Use RQ-ID: RQ-123 (comma-separated for multiple IDs) or RQ-ID: chore/no-rq (reason).' };
    }
  }
  return { ok: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const results = await checkLivePrMetadata({
      env: process.env, checkRqId: process.env.PR_BASE_REF === 'develop',
    });
    for (const { ok, message } of Object.values(results)) {
      if (message) (ok ? console.log : console.error)(message);
      if (!ok) process.exitCode = 1;
    }
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
