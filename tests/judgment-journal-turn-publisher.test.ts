import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createJudgmentJournalTurnPublisher, type JudgmentJournalTurnInput } from '../src/judgment-journal-turn-publisher.js';
import { computeRequestDigest } from '../src/judgment-resolution-contract.js';
import { handleRemoteJudgmentHookRequest } from '../src/remote-judgment-hook-http.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const input = { sessionId: 'session', turnId: 'turn', projectCode: 'project', trustedToken: 'verified-user-jwt',
  trustedPrincipal: { personId: 'person', tenantId: 'tenant' } };
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture(sequenceField = 'event_sequence') {
  const root = await mkdtemp(join(tmpdir(), 'journal-publisher-'));
  roots.push(root);
  const prefix = join(root, hash(input.sessionId), hash(input.turnId));
  await mkdir(`${prefix}.events`, { recursive: true });
  // Owner fields are optional for the current host; newer hosts can supply them.
  const identity = sequenceField === 'sequence' ? { session_ref: hash(input.sessionId), turn_id: input.turnId } : {};
  const episode = { ...identity, owner_person_id: 'person', tenant_id: 'tenant', initial_route_receipt: { resolution_id: 'resolution', project_code: 'project', turn_id: input.turnId } };
  const final = { ...identity, event_count: 1, finalized_at: '2026-11-11T00:00:00.000Z' };
  const event = { [sequenceField]: sequenceField === 'sequence' ? 1 : 0,
    event_fingerprint: 'a'.repeat(64), tool_use_id: 'tool-1', content: 'private journal content' };
  for (const [suffix, value] of Object.entries({ '.episode.json': episode, '.final.json': final,
    '.events/event.json': event, '.turn-input.json': { text: 'private prompt' }, '.value-proof.json': { status: 'candidate' } })) {
    await writeFile(`${prefix}${suffix}`, JSON.stringify(value));
  }
  return { root, prefix, episode, final, event };
}
function request(publisher?: (value: JudgmentJournalTurnInput) => Promise<void>) {
  return {
    method: 'POST', url: '/host/judgment/hook', authorization: 'Bearer shared', bearerToken: 'shared',
    isAuthorized: () => true,
    body: Buffer.from(JSON.stringify({ hook_event_name: 'Stop', session_id: input.sessionId, turn_id: input.turnId })),
    declaredHost: 'claude-code', personHostedClaudeCodeAllowed: true, trustedAuthKind: 'brainbase-jwt' as const,
    trustedPrincipal: { personId: 'person', organizationId: 'organization', tenantId: 'tenant', projectCodes: ['project'] },
    trustedToken: input.trustedToken, projectCode: input.projectCode,
    dispatch: async () => ({ output: { systemMessage: 'finished' } }), journalTurnPublisher: publisher,
  };
}

async function antigravityFixture(resolved = true) {
  const { root, prefix } = await fixture();
  const conversation = {
    schema_version: 'brainbase-conversation-context-v1',
    session_ref: hash(input.sessionId), messages: [], prior_receipts: [],
    runtime: { host: 'antigravity', entrypoint: 'antigravity', model: null,
      permission_mode: null, project_binding: input.projectCode },
    instruction_bindings: [], completeness: 'complete',
  };
  const turnInput = { request: 'synthetic hosted prompt', turn_id: input.turnId,
    project_code: input.projectCode,
    conversation_context: { ...conversation, source_digest: computeRequestDigest(conversation) } };
  const bootstrap = { resolution_id: 'bootstrap', project_code: input.projectCode,
    turn_id: input.turnId, request_digest: computeRequestDigest(turnInput),
    context_digest: computeRequestDigest(turnInput.conversation_context) };
  const receipt = { ...bootstrap, resolution_id: 'resolved',
    request_digest: computeRequestDigest({ ...turnInput, model_interpretation: { intent: 'inform' } }) };
  const episode = { schema_version: 'brainbase-judgment-episode-v1', state: 'open',
    request_text_digest: hash(turnInput.request), initial_route_receipt: bootstrap,
    initial_route_receipt_digest: computeRequestDigest(bootstrap), turn_input: structuredClone(turnInput) };
  const event = { schema_version: 'brainbase-judgment-tool-event-v1', event_sequence: 0,
    event_fingerprint: 'e'.repeat(64), tool_use_id: 'fixture-tool', success: resolved,
    satisfies: ['judgment.resolve_turn'], safe_metadata: { turn_contract: receipt } };
  const final = { schema_version: 'brainbase-judgment-episode-final-v2',
    session_ref: hash(input.sessionId), turn_id: input.turnId, finalized_at: '2026-11-11T00:00:00.000Z',
    resolution_id: (resolved ? receipt : bootstrap).resolution_id,
    initial_route_receipt_digest: computeRequestDigest(resolved ? receipt : bootstrap),
    event_count: 1, event_set_digest: computeRequestDigest([{
      event_sequence: event.event_sequence, event_fingerprint: event.event_fingerprint,
    }]) };
  async function save() {
    for (const [suffix, value] of Object.entries({
      '.episode.json': episode, '.final.json': final, '.events/event.json': event, '.turn-input.json': turnInput,
    })) await writeFile(prefix + suffix, JSON.stringify(value));
  }
  await save();
  return { root, prefix, turnInput, episode, bootstrap, receipt, event, final, save };
}

function antigravityRequest(publisher: (value: JudgmentJournalTurnInput) => Promise<void>) {
  return { ...request(publisher), declaredHost: 'antigravity',
    body: Buffer.from(JSON.stringify({ hook_event_name: 'Stop', session_id: input.sessionId, turn_id: input.turnId,
      host: 'claude-code', entrypoint: 'claude_code' })) };
}

describe('judgment journal turn publisher', () => {
  it('AC-W1 hosted Claude Code Stop posts the turn with the caller own JWT', async () => {
    const { root, episode, final, event } = await fixture();
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 201 }));
    const publisher = createJudgmentJournalTurnPublisher({ apiBaseUrl: 'https://api.example.test/', journalRoot: root, fetch });
    expect((await handleRemoteJudgmentHookRequest(request(publisher)))?.status).toBe(200);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.example.test/api/organization/judgment-journal/turns');
    expect(init?.headers).toEqual({ Authorization: `Bearer ${input.trustedToken}`, 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({
      resolution_id: 'resolution', turn_id: 'turn', project_code: 'project',
      entrypoint: 'claude_code', turn_ref: `${hash(input.sessionId)}/${hash(input.turnId)}`,
      receipt: episode.initial_route_receipt, episode, final,
      events: [{ event_sequence: 0, event_fingerprint: event.event_fingerprint, tool_use_id: 'tool-1', event }],
      turn_input: { text: 'private prompt' }, value_proof: { status: 'candidate' }, recorded_at: final.finalized_at,
    });
  });

  it.each([true, false])('posts Antigravity with the final-bound receipt (resolved=%s)', async resolved => {
    const f = await antigravityFixture(resolved);
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 201 }));
    const publisher = vi.fn(createJudgmentJournalTurnPublisher({
      apiBaseUrl: 'https://api.example.test', journalRoot: f.root, fetch,
    }));
    const hook = antigravityRequest(publisher);
    const dispatch = vi.fn<NonNullable<Parameters<typeof handleRemoteJudgmentHookRequest>[0]['dispatch']>>(hook.dispatch);
    expect((await handleRemoteJudgmentHookRequest({ ...hook, dispatch }))?.status).toBe(200);
    expect(dispatch.mock.calls[0][2]?.host).toBe('antigravity');
    expect(publisher.mock.calls[0][0].hostedStopHost).toBe('antigravity');
    expect(fetch).toHaveBeenCalledOnce();
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body).toMatchObject({
      entrypoint: 'antigravity', turn_ref: hash(input.sessionId) + '/' + hash(input.turnId),
      receipt: resolved ? f.receipt : f.bootstrap, turn_input: f.turnInput, episode: f.episode, final: f.final,
    });
    expect(body.resolution_id).toBe(body.receipt.resolution_id);
  });

  it('retains released Claude Code receipt selection when a successful resolution supersedes bootstrap', async () => {
    const f = await antigravityFixture();
    // Legacy Claude Code episodic input need not contain runtime metadata.
    const episode = { ...f.episode, turn_input: undefined };
    await writeFile(f.prefix + '.episode.json', JSON.stringify(episode));
    await rm(f.prefix + '.turn-input.json');
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 201 }));
    const publisher = createJudgmentJournalTurnPublisher({
      apiBaseUrl: 'https://api.example.test', journalRoot: f.root, fetch,
    });
    expect((await handleRemoteJudgmentHookRequest(request(publisher)))?.status).toBe(200);
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body).toMatchObject({ entrypoint: 'claude_code', resolution_id: 'resolved', receipt: f.receipt });
    expect(body).not.toHaveProperty('turn_input');
  });

  type Fixture = Awaited<ReturnType<typeof antigravityFixture>>;
  const corruptions: [string, (f: Fixture) => void][] = [
    ['different input host', f => { f.turnInput.conversation_context.runtime.host = 'claude-code'; }],
    ['changed episode input', f => { f.episode.turn_input.request = 'other request'; }],
    ['incorrect bootstrap digest', f => { f.episode.initial_route_receipt_digest = 'b'.repeat(64); }],
    ['mismatched effective context with matching final digest', f => {
      f.receipt.context_digest = 'b'.repeat(64);
      f.final.initial_route_receipt_digest = computeRequestDigest(f.receipt);
    }],
    ['wrong project on effective receipt', f => {
      f.receipt.project_code = 'other';
      f.final.initial_route_receipt_digest = computeRequestDigest(f.receipt);
    }],
    ['wrong receipt tenant with matching final digest', f => {
      Object.assign(f.receipt, { tenant_id: 'other-tenant' });
      f.final.initial_route_receipt_digest = computeRequestDigest(f.receipt);
    }],
    ['invalid effective request digest', f => {
      f.receipt.request_digest = 'not-a-digest';
      f.final.initial_route_receipt_digest = computeRequestDigest(f.receipt);
    }],
    ['wrong event session', f => { Object.assign(f.event, { session_ref: 'b'.repeat(64) }); }],
    ['wrong effective resolution', f => { f.final.resolution_id = 'different'; }],
    ['bootstrap final after a successful resolve', f => {
      f.final.resolution_id = f.bootstrap.resolution_id;
      f.final.initial_route_receipt_digest = computeRequestDigest(f.bootstrap);
    }],
    ['successful resolve without a contract even with a bootstrap final', f => {
      Object.assign(f.event.safe_metadata, { turn_contract: null });
      f.final.resolution_id = f.bootstrap.resolution_id;
      f.final.initial_route_receipt_digest = computeRequestDigest(f.bootstrap);
    }],
    ['incorrect final event set digest', f => { f.final.event_set_digest = 'b'.repeat(64); }],
  ];
  it.each(corruptions)('keeps Stop successful without posting %s', async (_name, corrupt) => {
    const f = await antigravityFixture();
    corrupt(f);
    await f.save();
    const fetch = vi.fn<typeof globalThis.fetch>();
    const onError = vi.fn();
    const publisher = createJudgmentJournalTurnPublisher({
      apiBaseUrl: 'https://api.example.test', journalRoot: f.root, fetch, onError,
    });
    expect((await handleRemoteJudgmentHookRequest(antigravityRequest(publisher)))?.status).toBe(200);
    expect(fetch).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledExactlyOnceWith('judgment_journal_files_invalid');
  });

  it('does not relabel an Antigravity episode via the Claude Code Stop path', async () => {
    const f = await antigravityFixture();
    await rm(f.prefix + '.turn-input.json');
    const fetch = vi.fn<typeof globalThis.fetch>();
    const onError = vi.fn();
    const publisher = createJudgmentJournalTurnPublisher({
      apiBaseUrl: 'https://api.example.test', journalRoot: f.root, fetch, onError,
    });
    expect((await handleRemoteJudgmentHookRequest(request(publisher)))?.status).toBe(200);
    expect((await handleRemoteJudgmentHookRequest(antigravityRequest(publisher)))?.status).toBe(200);
    expect(fetch).not.toHaveBeenCalled();
    expect(onError.mock.calls).toEqual([
      ['judgment_journal_files_invalid'], ['judgment_journal_files_invalid'],
    ]);
  });

  it('does not publish Antigravity for a shared bearer, company authority, or denied project', async () => {
    const publish = vi.fn();
    const hook = antigravityRequest(publish);
    for (const authKind of [undefined, 'company-authority'] as const) {
      expect((await handleRemoteJudgmentHookRequest({ ...hook, trustedAuthKind: authKind }))?.status).toBe(400);
    }
    expect((await handleRemoteJudgmentHookRequest({ ...hook, projectCode: 'other' }))?.status).toBe(403);
    expect(publish).not.toHaveBeenCalled();
  });

  for (const mode of ['throw', '503', 'network', '409', 'logger-throw', 'unconfigured'] as const) {
    it(`AC-W2 a failed journal post does not change the hook response: ${mode}`, async () => {
      const { root } = await fixture();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const onError = vi.fn((_: string) => { if (mode === 'logger-throw') throw new Error('private error'); });
      const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => {
        if (mode === 'network') throw new Error('private network detail');
        return new Response(null, { status: mode === '409' ? 409 : 503 });
      });
      const publisher = mode === 'throw' ? async () => { throw new Error('private payload'); }
        : createJudgmentJournalTurnPublisher({ apiBaseUrl: mode === 'unconfigured' ? undefined : 'https://api.example.test', journalRoot: root, fetch, onError });
      const baseline = await handleRemoteJudgmentHookRequest(request());
      warn.mockClear();
      expect(await handleRemoteJudgmentHookRequest(request(publisher))).toEqual(baseline);
      if (mode === 'throw') expect(warn.mock.calls).toEqual([['judgment_journal_publish_failed']]);
      else expect(onError.mock.calls).toEqual([[mode === 'network' ? 'judgment_journal_network_failed'
        : mode === '409' ? 'judgment_journal_conflict' : mode === 'unconfigured'
          ? 'judgment_journal_not_configured' : 'judgment_journal_http_failed']]);
    });
  }

  it('AC-W3 shared-bearer, local-loopback and remote hosts do not post', async () => {
    const publisher = vi.fn();
    for (const overrides of [
      { trustedAuthKind: undefined, personHostedClaudeCodeAllowed: false, localClaudeCodeAllowed: true },
      { declaredHost: undefined },
      { localClaudeCodeAllowed: true },
      { trustedAuthKind: undefined, personHostedClaudeCodeAllowed: false },
    ]) await handleRemoteJudgmentHookRequest({ ...request(publisher), ...overrides });
    expect(publisher).not.toHaveBeenCalled();
  });

  it('only posts after a successful Stop dispatch with a verified token', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const publisher = vi.fn();
    await handleRemoteJudgmentHookRequest({ ...request(publisher), dispatch: async () => { throw new Error('failed'); } });
    await handleRemoteJudgmentHookRequest({ ...request(publisher), trustedToken: undefined });
    await handleRemoteJudgmentHookRequest({ ...request(publisher), body: Buffer.from(JSON.stringify({
      hook_event_name: 'PreToolUse', session_id: input.sessionId, turn_id: input.turnId,
    })) });
    expect(publisher).not.toHaveBeenCalled();
  });

  it('AC-W4 supports the local host one-based event sequence and absent optional files', async () => {
    const { root, prefix } = await fixture('sequence');
    await rm(`${prefix}.turn-input.json`);
    await rm(`${prefix}.value-proof.json`);
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 200 }));
    await createJudgmentJournalTurnPublisher({ apiBaseUrl: 'https://api.example.test', journalRoot: root, fetch })(input);
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body.events[0].event_sequence).toBe(0);
    expect(body).not.toHaveProperty('turn_input');
    expect(body).not.toHaveProperty('value_proof');
  });

  for (const mode of ['person', 'tenant'] as const) {
    it(`AC-W5 does not post a turn owned by another person: ${mode}`, async () => {
      const { root } = await fixture();
      const fetch = vi.fn<typeof globalThis.fetch>();
      const onError = vi.fn();
      const publisher = createJudgmentJournalTurnPublisher({ apiBaseUrl: 'https://api.example.test', journalRoot: root, fetch, onError });
      const caller = { ...request(publisher), trustedPrincipal: { ...request().trustedPrincipal,
        ...(mode === 'person' ? { personId: 'other-person' } : {}),
        ...(mode === 'tenant' ? { tenantId: 'other-tenant' } : {}),
      } };
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(await handleRemoteJudgmentHookRequest(caller)).toEqual(
        await handleRemoteJudgmentHookRequest({ ...caller, journalTurnPublisher: undefined }));
      expect(fetch).not.toHaveBeenCalled();
      expect(onError.mock.calls).toEqual([['judgment_journal_files_invalid']]);
    });
  }

  for (const fields of ['none', 'person', 'tenant'] as const) {
    it(`posts with a valid principal and optional episode owner fields: ${fields}`, async () => {
      const { root, prefix, episode } = await fixture('sequence');
      const owner = { ...episode } as Record<string, unknown>;
      if (fields !== 'person') delete owner.owner_person_id;
      if (fields !== 'tenant') delete owner.tenant_id;
      await writeFile(`${prefix}.episode.json`, JSON.stringify(owner));
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 201 }));
      const publisher = createJudgmentJournalTurnPublisher({ apiBaseUrl: 'https://api.example.test', journalRoot: root, fetch });
      expect(await handleRemoteJudgmentHookRequest(request(publisher))).toEqual(await handleRemoteJudgmentHookRequest(request()));
      expect(fetch).toHaveBeenCalledOnce();
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).episode).toEqual(owner);
    });
  }

  for (const principal of [undefined, { personId: ' ', tenantId: 'tenant' }, { personId: 'person', tenantId: ' ' }]) {
    it(`does not post with a missing or blank principal: ${JSON.stringify(principal)}`, async () => {
      const { root, prefix, episode } = await fixture();
      const owner = { ...episode } as Record<string, unknown>;
      delete owner.owner_person_id;
      delete owner.tenant_id;
      await writeFile(`${prefix}.episode.json`, JSON.stringify(owner));
      const fetch = vi.fn<typeof globalThis.fetch>();
      const onError = vi.fn();
      const publisher = createJudgmentJournalTurnPublisher({ apiBaseUrl: 'https://api.example.test', journalRoot: root, fetch, onError });
      await publisher({ ...input, trustedPrincipal: principal! });
      expect(fetch).not.toHaveBeenCalled();
      expect(onError.mock.calls).toEqual([['judgment_journal_files_invalid']]);
    });
  }

  for (const mode of ['missing', 'malformed', 'sequence', 'count', 'scope'] as const) {
    it(`AC-W4 rejects invalid journal files with a safe reason: ${mode}`, async () => {
      const { root, prefix } = await fixture();
      if (mode === 'missing') await rm(`${prefix}.episode.json`);
      if (mode === 'malformed') await writeFile(`${prefix}.episode.json`, 'private invalid json');
      if (mode === 'sequence') await writeFile(`${prefix}.events/event.json`, JSON.stringify({ event_sequence: 5 }));
      if (mode === 'count') await rm(`${prefix}.events`, { recursive: true });
      if (mode === 'scope') await writeFile(`${prefix}.episode.json`, JSON.stringify({ initial_route_receipt: { project_code: 'other' } }));
      const onError = vi.fn();
      const fetch = vi.fn<typeof globalThis.fetch>();
      const publisher = createJudgmentJournalTurnPublisher({ apiBaseUrl: 'https://api.example.test', journalRoot: root, fetch, onError });
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(await handleRemoteJudgmentHookRequest(request(publisher))).toEqual(await handleRemoteJudgmentHookRequest(request()));
      expect(fetch).not.toHaveBeenCalled();
      expect(onError.mock.calls).toEqual([[mode === 'missing' ? 'judgment_journal_files_missing' : 'judgment_journal_files_invalid']]);
    });
  }
});
