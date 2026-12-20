import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { args, receipt } from './helpers/judgment-resolution-fixture.js';
import { handleJudgmentResolutionToolCall, handleJudgmentRepairToolCall } from '../src/judgment-resolution-tools.js';
import { handleRemoteJudgmentHookRequest } from '../src/remote-judgment-hook-http.js';
import { createJudgmentJournalTurnPublisher } from '../src/judgment-journal-turn-publisher.js';
import {
  FsJudgmentTurnStateStore, HttpJudgmentTurnStateStore, JudgmentTurnStateError, judgmentTurnRef,
  type JudgmentTurnEvent, type JudgmentTurnStateStore,
} from '../src/judgment-turn-state-store.js';

const identity = { session_id: 'session', turn_id: args.turn_id };
const ref = judgmentTurnRef(identity.session_id, identity.turn_id);
const [session, turn] = ref.split('/');
const projectCode = args.project_code;
const caller = {
  trustedToken: 'verified-person-token', trustedAuthKind: 'brainbase-jwt' as const,
  trustedPrincipal: { personId: 'per_owner', projectCodes: [projectCode], tenantId: 'tenant', organizationId: 'org' },
};
const input = { ...args, conversation_context: { ...args.conversation_context, session_ref: session } };
const start = { resolution_id: 'initial', entrypoint: 'antigravity', episode: { ...identity }, turn_input: input };
const repair = { schema_version: 'brainbase-judgment-repair-v1', turn_ref: ref, repair_id: 'r-' + 'a'.repeat(16),
  stop_attempt: 1, instruction: 'Check the receipt.' };
const event = { event_fingerprint: 'b'.repeat(64), tool_use_id: 'tool', event_sequence: 0,
  event: { success: true, satisfies: ['judgment.resolve_turn'], safe_metadata: { turn_contract: { resolution_id: 'jr_mcp' } } } };
const final = { final: { finalized_at: '2026-01-01T00:00:00Z', event_count: 1 }, value_proof: { verified: true } };
const approval = { approval_turn_hash: turn, approval_entry: { answer: 'yes' } };
const apiBaseUrl = 'https://api.example.org';

function mockApi() {
  const contract_version = 'brainbase.judgment-turn-state.v1';
  const base = '/api/organization/judgment-journal/turn-states/';
  const events: JudgmentTurnEvent[] = [];
  const state = { session_ref: session, turn_hash: turn, turn_id: identity.turn_id, scope_binding: {},
    episode: null, resolution_id: null, entrypoint: null, finalized: null, expires_at: '2026-01-02T00:00:00Z',
    turn_ref: ref, project_code: projectCode, state: 'open', version: 1,
    turn_input: null as unknown, aux_state: {}, event_count: 0 };
  const results: string[] = [];
  let saved: string | undefined;
  let expired = false;
  const fetch = vi.fn(async (target: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(target instanceof Request ? target.url : target);
    const reply = (status: number, value: unknown) => Response.json(value, { status });
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (url.origin !== apiBaseUrl || !url.pathname.startsWith(base)
      || new Headers(init.headers).get('authorization') !== 'Bearer ' + caller.trustedToken
      || (body ? body.project_code : url.searchParams.get('project_code')) !== projectCode) return reply(403, {});
    const route = init.method + ' ' + url.pathname.slice(base.length);
    const available = { status: 'available', contract_version, turn_ref: ref };
    const write = { status: 'saved', contract_version, turn_state: state };
    if (expired) return reply(410, { error: { code: 'judgment_turn_state_expired' } });
    switch (route) {
      case 'PUT ' + ref + '/scope':
        return body.turn_id === identity.turn_id ? reply(201, write) : reply(400, {});
      case 'POST ' + ref + '/start':
        Object.assign(state, body, { version: 2 });
        return reply(201, write);
      case 'GET ' + ref + '/turn-input':
        return reply(200, { ...available, turn_input: state.turn_input });
      case 'GET ' + ref:
        return reply(200, { status: 'available', contract_version, turn_state: state });
      case 'PATCH ' + ref + '/aux':
        if (body.expected_version !== state.version) return reply(409, { error: {
          code: 'judgment_turn_state_version_conflict', details: { version: state.version },
        } });
        state.version++;
        state.aux_state = body.aux_state;
        return reply(200, write);
      case 'POST ' + ref + '/events':
        events.push(body);
        state.event_count++;
        return reply(201, { status: 'saved', turn_ref: ref, event_sequence: 0, version: ++state.version });
      case 'GET ' + ref + '/events':
        return reply(200, { ...available, state: state.state, events });
      case 'POST ' + session + '/approvals':
        return reply(201, { status: 'saved', session_ref: session, approval_turn_hash: body.approval_turn_hash });
      case 'GET ' + session + '/approvals':
        return reply(200, { status: 'available', contract_version, session_ref: session,
          approvals: [{ ...approval, project_code: projectCode, created_at: final.final.finalized_at }],
          coverage: { complete: true, reason: null } });
      case 'POST ' + ref + '/finalize': {
        if (saved && saved !== init.body) return reply(409, { error: { code: 'judgment_journal_immutable_conflict' } });
        const status = saved ? 'already_saved' : 'saved';
        saved = String(init.body);
        results.push(status);
        Object.assign(state, { state: 'finalized', episode: null, turn_input: null, aux_state: {} });
        return reply(status === 'saved' ? 201 : 200, { contract_version, status, turn_ref: ref,
          resolution_id: 'jr_mcp', record_id: 'd'.repeat(64), content_digest: 'sha256:' + 'e'.repeat(64) });
      }
      default: return reply(404, {});
    }
  });
  return { fetch, results, expire: () => { expired = true; } };
}

describe('judgment turn state', () => {
  it('crosses two isolated journals through the API, including resolution, repair and Stop retries', async () => {
    const api = mockApi();
    const errors = vi.fn();
    const instance = async () => {
      const root = await mkdtemp('/tmp/turn-state-');
      const store = new HttpJudgmentTurnStateStore({ ...caller, projectCode, apiBaseUrl, fetch: api.fetch });
      const publisher = vi.fn(createJudgmentJournalTurnPublisher({ apiBaseUrl, journalRoot: root, onError: errors }));
      const hook = (eventName: string, overrides = {}) => handleRemoteJudgmentHookRequest({
        method: 'POST', url: '/host/judgment/hook', bearerToken: 'shared', isAuthorized: () => true,
        ...caller, declaredHost: 'antigravity', personHostedClaudeCodeAllowed: true, projectCode,
        body: Buffer.from(JSON.stringify({ ...identity, hook_event_name: eventName })),
        turnStateStore: store, journalTurnPublisher: publisher,
        dispatch: async (_, __, options) => {
          const port = options.turnStateStore!;
          if (eventName === 'UserPromptSubmit') return { output: {}, receiptId: start.resolution_id,
            routeResolutionSha256: 'a'.repeat(64), turnStart: start };
          if (eventName === 'PreToolUse') await port.updateAux(ref, { repair }, (await port.read(ref)).version);
          if (eventName === 'PostToolUse') await port.appendEvent(ref, event);
          return { output: {}, turnFinal: final };
        },
        ...overrides,
      });
      return { root, store, hook, publisher };
    };
    const a = await instance();
    const b = await instance();
    try {
      expect(a.root).not.toBe(b.root);
      expect((await a.hook('UserPromptSubmit'))?.status).toBe(200);
      const fallback = vi.fn();
      const dependencies = {
        bindingSecret: 'test', adapterId: 'brainbase-mcp', adapterVersion: '1',
        turnStateStore: b.store, readTurnInput: fallback, readLegacyTurnInput: fallback,
        resolve: vi.fn(async (request: Record<string, unknown>) => ({ status: 'ok' as const,
          scope: { project_codes: [projectCode] }, data: receipt({}, request as typeof args) })),
      };
      const result = await handleJudgmentResolutionToolCall('brainbase_resolve_turn',
        { turn_ref: ref, model_interpretation: {} }, dependencies);
      expect(result?.status).toBe('ok');
      expect(dependencies.resolve.mock.calls[0][0]).toMatchObject(input);
      await handleJudgmentResolutionToolCall('brainbase_resolve_turn',
        { turn_input: { turn_input_path: join(a.root, ref) }, model_interpretation: {} }, dependencies);
      expect((await b.hook('PreToolUse'))?.status).toBe(200);
      expect((await b.hook('PostToolUse'))?.status).toBe(200);
      expect(await a.store.readEvents(ref)).toMatchObject([event]);
      expect(await handleJudgmentRepairToolCall('brainbase_judgment_repair_read',
        { turn_ref: ref, repair_id: repair.repair_id }, { turnStateStore: b.store, readRepair: fallback }))
        .toEqual({ status: 'ok', data: repair });
      expect(fallback).not.toHaveBeenCalled();
      await expect(b.store.updateAux(ref, { repair: null }, 1)).rejects.toMatchObject({ status: 409, details: { version: 4 } });
      await a.store.recordApproval(session, approval);
      expect((await b.store.listApprovals(session)).approvals).toMatchObject([approval]);
      expect((await a.hook('Stop'))?.status).toBe(200);
      expect((await b.hook('Stop'))?.status).toBe(200);
      expect(api.results).toEqual(['saved', 'already_saved']);
      expect(JSON.parse(String(api.fetch.mock.calls.at(-1)![1]!.body))).toEqual({ ...final, project_code: projectCode });
      await expect(a.store.finalize(ref, { final: { ...final.final, changed: true } })).rejects
        .toMatchObject({ status: 409, code: 'judgment_journal_immutable_conflict' });
      api.expire();
      expect(await b.hook('Stop')).toMatchObject({ status: 410, body: { error: 'judgment_turn_state_expired' } });
      const dispatch = vi.fn();
      for (const auth of [{ trustedAuthKind: 'company-authority' }, { trustedToken: undefined }, { trustedPrincipal: undefined }]) {
        expect(await a.hook('Stop', { ...auth, dispatch })).toMatchObject({
          status: 503, body: { error: 'judgment_turn_state_person_auth_required' },
        });
      }
      expect(dispatch).not.toHaveBeenCalled();
      for (const host of [a, b]) {
        expect(host.publisher).not.toHaveBeenCalled();
        expect(await readdir(host.root)).toEqual([]);
      }
      expect(errors).not.toHaveBeenCalledWith('judgment_journal_files_missing');
    } finally {
      for (const host of [a, b]) await rm(host.root, { recursive: true, force: true });
    }
  });

  it('checks API response status pairs, identity and configurable request budgets', async () => {
    const api = mockApi();
    const options = { ...caller, projectCode, apiBaseUrl, fetch: api.fetch };
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      const store = new HttpJudgmentTurnStateStore(options);
      await store.read(ref);
      expect(timeout).toHaveBeenLastCalledWith(1500);
      expect(await store.finalize(ref, final)).toMatchObject({ status: 'saved', resolution_id: 'jr_mcp' });
      expect(timeout).toHaveBeenLastCalledWith(3000);
      const custom = new HttpJudgmentTurnStateStore({ ...options, hookTimeoutMs: 600, finalizeTimeoutMs: 4200 });
      await custom.read(ref);
      expect(timeout).toHaveBeenLastCalledWith(600);
      expect((await custom.finalize(ref, final)).status).toBe('already_saved');
      expect(timeout).toHaveBeenLastCalledWith(4200);
      api.fetch.mockResolvedValueOnce(Response.json({ status: 'saved', contract_version: 'brainbase.judgment-turn-state.v1',
        turn_ref: ref, record_id: 'a'.repeat(64), resolution_id: 'jr_mcp', content_digest: 'sha256:' + 'b'.repeat(64) }));
      await expect(store.finalize(ref, final)).rejects.toMatchObject({ code: 'judgment_turn_state_response_invalid' });
      api.fetch.mockClear();
      const denied = new HttpJudgmentTurnStateStore({ ...options, trustedAuthKind: 'company-authority' });
      await expect(denied.readTurnInput(ref)).rejects.toMatchObject({ status: 503, code: 'judgment_turn_state_person_auth_required' });
      expect(api.fetch).not.toHaveBeenCalled();
    } finally { timeout.mockRestore(); }
  });

  it('persists local records, checks versions and rejects changes to immutable artifacts', async () => {
    const journalRoot = await mkdtemp('/tmp/turn-state-local-');
    const store: JudgmentTurnStateStore = new FsJudgmentTurnStateStore({ journalRoot, projectCode });
    try {
      await store.bindScope(ref, identity.turn_id);
      await store.start(ref, start);
      expect(await store.readTurnInput(ref)).toEqual(input);
      await store.updateAux(ref, { repair }, 2);
      await expect(store.updateAux(ref, { repair: null }, 2)).rejects.toMatchObject({ status: 409 });
      await store.recordApproval(session, approval);
      expect((await store.listApprovals(session)).approvals).toMatchObject([approval]);
      expect(await Promise.all([store.appendEvent(ref, event), store.appendEvent(ref, event)]))
        .toMatchObject([{ status: 'saved' }, { status: 'already_saved' }]);
      expect((await store.readEvents(ref))).toMatchObject([event]);
      expect(await store.finalize(ref, final)).toEqual({ status: 'saved' });
      expect(await store.finalize(ref, final)).toEqual({ status: 'already_saved' });
      await expect(store.finalize(ref, { final: {} })).rejects.toMatchObject({ status: 409 });
      await expect(store.updateAux(ref, { repair: null })).rejects.toMatchObject({ status: 409 });
      await expect(store.read('../bad')).rejects.toMatchObject({ status: 400 });
    } finally { await rm(journalRoot, { recursive: true, force: true }); }
  });

  describe('remote hook writes after the Host journal', () => {
    const timeout = () => new JudgmentTurnStateError(503, 'judgment_turn_state_timeout');
    /** A local store whose start/finalize fail with the queued errors first. */
    async function flakyStore() {
      const journalRoot = await mkdtemp('/tmp/turn-state-retry-');
      const store = new FsJudgmentTurnStateStore({ journalRoot, projectCode });
      const failures: Record<'start' | 'finalize', Error[]> = { start: [], finalize: [] };
      const calls = { start: 0, finalize: 0 };
      for (const method of ['start', 'finalize'] as const) {
        const real = store[method].bind(store) as (...input: unknown[]) => Promise<unknown>;
        (store as unknown as Record<string, unknown>)[method] = async (...input: unknown[]) => {
          calls[method] += 1;
          const failure = failures[method].shift();
          if (failure) throw failure;
          return real(...input);
        };
      }
      const hook = (eventName: string, result: Record<string, unknown>) => handleRemoteJudgmentHookRequest({
        method: 'POST', url: '/host/judgment/hook', bearerToken: 'shared', isAuthorized: () => true,
        ...caller, declaredHost: 'antigravity', personHostedClaudeCodeAllowed: true, projectCode,
        body: Buffer.from(JSON.stringify({ ...identity, hook_event_name: eventName })),
        turnStateStore: store, journalTurnPublisher: vi.fn(),
        dispatch: async () => ({ output: {}, ...result }),
      });
      const promptResult = { receiptId: start.resolution_id, routeResolutionSha256: 'a'.repeat(64), turnStart: start };
      return { journalRoot, store, failures, calls, hook, promptResult };
    }

    it('retries a transient start or finalize failure until the turn state matches the Host', async () => {
      const t = await flakyStore();
      try {
        t.failures.start.push(timeout(), new JudgmentTurnStateError(502, 'judgment_turn_state_unavailable'));
        expect((await t.hook('UserPromptSubmit', t.promptResult))?.status).toBe(200);
        expect(t.calls.start).toBe(3);
        expect((await t.store.read(ref)).episode).toEqual(start.episode);
        t.failures.finalize.push(timeout(), Object.assign(new Error('judgment_episode_lock_timeout')));
        expect((await t.hook('Stop', { turnFinal: final }))?.status).toBe(200);
        expect(t.calls.finalize).toBe(3);
        expect((await t.store.read(ref)).state).toBe('finalized');
      } finally { await rm(t.journalRoot, { recursive: true, force: true }); }
    });

    it('does not retry a permanent failure and gives up after three attempts', async () => {
      const t = await flakyStore();
      try {
        t.failures.start.push(new JudgmentTurnStateError(409, 'judgment_turn_state_start_conflict'));
        expect(await t.hook('UserPromptSubmit', t.promptResult))
          .toMatchObject({ status: 409, body: { error: 'judgment_turn_state_start_conflict' } });
        expect(t.calls.start).toBe(1);
        t.failures.start.push(timeout(), timeout(), timeout());
        expect(await t.hook('UserPromptSubmit', t.promptResult))
          .toMatchObject({ status: 503, body: { error: 'judgment_turn_state_timeout' } });
        expect(t.calls.start).toBe(4);
      } finally { await rm(t.journalRoot, { recursive: true, force: true }); }
    });

    it('starts a turn the store missed when Stop brings the start along, so it never stays unstarted', async () => {
      const t = await flakyStore();
      try {
        t.failures.start.push(timeout(), timeout(), timeout());
        expect((await t.hook('UserPromptSubmit', t.promptResult))?.status).toBe(503);
        expect((await t.store.read(ref)).episode).toBeNull();
        expect((await t.hook('Stop', { turnFinal: final, turnStart: start }))?.status).toBe(200);
        expect(await t.store.read(ref)).toMatchObject({ state: 'finalized', episode: start.episode });
        expect((await t.hook('Stop', { turnFinal: final, turnStart: start }))?.status).toBe(200);
        expect(t.calls.start).toBe(4);
      } finally { await rm(t.journalRoot, { recursive: true, force: true }); }
    });
  });
});
