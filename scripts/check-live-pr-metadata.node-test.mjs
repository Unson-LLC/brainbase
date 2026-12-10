import assert from 'node:assert/strict';
import test from 'node:test';
import { checkLivePrMetadata } from './check-live-pr-metadata.mjs';

const env = { GITHUB_REPOSITORY: 'example/repo', PR_NUMBER: '42', GITHUB_TOKEN: 'test-token' };

function response(body, login = 'human') {
  return Response.json({ number: 42, body, user: { login } });
}

test('both checks use one current GitHub response on each attempt', async () => {
  const replies = [response('Brainbase: RQ-123', 'human'),
    response('$(example)\r\nBrainbase: RQ-123\r\nRQ-ID: RQ-123')];
  const options = {
    env: { ...env, PR_BODY: '', PR_AUTHOR: 'dependabot[bot]' },
    checkRqId: true,
    fetchImpl: async (url, request) => {
      assert.equal(url, 'https://api.github.com/repos/example/repo/pulls/42');
      assert.equal(request.method ?? 'GET', 'GET');
      assert.equal(request.headers.Authorization, 'Bearer test-token');
      assert.equal(request.redirect, 'error');
      return replies.shift();
    },
  };
  const original = await checkLivePrMetadata(options);
  assert.equal(original.brainbase.ok, true);
  assert.equal(original.rqId.ok, false);
  const rerun = await checkLivePrMetadata(options);
  assert.equal(rerun.brainbase.ok, true);
  assert.equal(rerun.rqId.ok, true);
  assert.equal(replies.length, 0);
});

test('lookup errors fail closed before evaluating either line', async () => {
  const failedLookups = [
    async () => { throw new Error('offline'); },
    async () => new Response(null, { status: 403 }),
    async () => new Response('invalid JSON'),
    async () => Response.json({ number: 43, body: '', user: { login: 'dependabot[bot]' } }),
    async () => Response.json({ number: 42, body: '' }),
    async () => Response.json({ number: 42, user: { login: 'dependabot[bot]' } }),
  ];
  for (const fetchImpl of failedLookups) {
    await assert.rejects(checkLivePrMetadata({ env, checkRqId: true, fetchImpl }), /current PR metadata|PR metadata\.$/);
  }
  await assert.rejects(checkLivePrMetadata({ env: { ...env, GITHUB_TOKEN: '' } }), /lookup configuration/);
});

test('retains bot exemptions, branch scope, and RQ-ID warning behavior', async () => {
  for (const login of ['dependabot[bot]', 'github-actions[bot]', 'other[bot]']) {
    const result = await checkLivePrMetadata({ env, checkRqId: true, fetchImpl: async () => response(null, login) });
    assert.equal(result.brainbase.ok, login !== 'other[bot]');
    assert.equal(result.rqId.ok, login !== 'other[bot]');
  }
  for (const [body, checkRqId, ok, warning] of [
    ['Brainbase: RQ-123', false, true, false],
    ['Brainbase: RQ-123\nRQ-ID: TBD', true, false, false],
    ['Brainbase: RQ-123\nRQ-ID: incorrect', true, true, true],
    ['Brainbase: RQ-123\nRQ-ID: chore/no-rq (CI fix)', true, true, false],
  ]) {
    const result = await checkLivePrMetadata({ env, checkRqId, fetchImpl: async () => response(body) });
    assert.equal(result.rqId.ok, ok);
    assert.equal(result.rqId.message?.startsWith('::warning::') ?? false, warning);
  }
});
