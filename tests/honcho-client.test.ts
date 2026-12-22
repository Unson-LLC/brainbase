import { describe, expect, it } from 'vitest';
import {
  HonchoApiError,
  HonchoClient,
  HonchoContractError,
  HONCHO_MAX_RESOURCE_ID_LENGTH,
  createHonchoClient,
  type HonchoFetch,
  type HonchoFetchInit
} from '../src/honcho.js';

interface Call {
  url: string;
  init: HonchoFetchInit;
  body: unknown;
}

function json(status: number, value: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    text: async () => (value === undefined ? '' : JSON.stringify(value))
  };
}

function fakeHoncho(): { fetch: HonchoFetch; calls: Call[] } {
  const calls: Call[] = [];
  const peers = new Map<string, Record<string, unknown>>();
  const sessions = new Map<string, Record<string, unknown>>();
  const messages: Array<Record<string, unknown>> = [];
  const fetch: HonchoFetch = async (url, init) => {
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    calls.push({ url, init, body });
    const { pathname } = new URL(url);
    if (pathname === '/v3/workspaces') return json(200, { id: body.id });
    if (pathname === '/v3/workspaces/team-space/peers') {
      if (typeof body.id !== 'string' || 'name' in body) return json(422, { detail: 'peer id required' });
      const peer = peers.get(body.id) ?? { id: body.id, created: peers.size + 1 };
      peers.set(body.id, peer);
      return json(200, peer);
    }
    if (pathname === '/v3/workspaces/team-space/peers/list') return json(200, { items: [...peers.values()] });
    if (pathname === '/v3/workspaces/team-space/sessions') {
      const session = sessions.get(body.id) ?? { id: body.id, metadata: body.metadata };
      sessions.set(body.id, session);
      return json(200, session);
    }
    if (pathname === '/v3/workspaces/team-space/sessions/list') return json(200, { items: [...sessions.values()] });
    const messagePath = pathname.match(/^\/v3\/workspaces\/team-space\/sessions\/([^/]+)\/messages(\/list)?$/u);
    if (messagePath) {
      const sessionId = decodeURIComponent(messagePath[1]);
      if (!messagePath[2]) {
        if (body.messages.some((m: Record<string, unknown>) => typeof m.peer_id !== 'string' || 'peer' in m)) {
          return json(422, { detail: 'peer_id required' });
        }
        const added = body.messages.map((message: Record<string, unknown>) => ({ ...message, session_id: sessionId }));
        messages.push(...added);
        return json(200, added);
      }
      if (body !== undefined) return json(422, { detail: 'size belongs in the query' });
      const size = Number(new URL(url).searchParams.get('size') ?? 50);
      return json(200, { items: messages.filter((m) => m.session_id === sessionId).slice(0, size) });
    }
    const contextPath = pathname.match(/^\/v3\/workspaces\/team-space\/sessions\/([^/]+)\/context$/u);
    if (contextPath) {
      if (init.method !== 'GET' || body !== undefined) return json(405, { detail: 'method not allowed' });
      const params = Object.fromEntries(new URL(url).searchParams);
      return json(200, { session: decodeURIComponent(contextPath[1]), params });
    }
    if (pathname === '/v3/workspaces/team-space/schedule_dream') {
      if (typeof body.observer !== 'string' || !body.dream_type || 'session' in body) return json(422, { detail: 'invalid dream' });
      return json(200, body);
    }
    if (pathname === '/v3/workspaces/team-space/search') {
      return json(200, messages.filter((m) => String(m.content).includes(body.query)));
    }
    return json(404, { detail: 'not found' });
  };
  return { fetch, calls };
}

describe('HonchoClient over an injected fetch', () => {
  it('creates and searches workspace, peer, session, and message through the injected fetch only', async () => {
    const { fetch, calls } = fakeHoncho();
    const client = createHonchoClient({ apiUrl: 'http://honcho.test:8000/', workspaceId: 'team-space', fetch });

    expect(await client.init()).toBe('team-space');
    expect(await client.getOrCreatePeer('owner')).toEqual({ id: 'owner', created: 1 });
    await client.getOrCreatePeer('assistant');
    expect(await client.getOrCreatePeer('owner')).toEqual({ id: 'owner', created: 1 });
    expect((await client.listPeers()).map((peer) => peer.id)).toEqual(['owner', 'assistant']);

    expect(await client.getOrCreateSession('chat-1', { topic: 'plan' })).toEqual({ id: 'chat-1', metadata: { topic: 'plan' } });
    expect((await client.listSessions()).map((session) => session.id)).toEqual(['chat-1']);

    await client.saveConversationTurn('chat-1', 'owner', 'assistant', 'ship the release', 'release notes drafted');
    expect(await client.getMessages('chat-1', 10)).toEqual([
      { peer_id: 'owner', content: 'ship the release', session_id: 'chat-1' },
      { peer_id: 'assistant', content: 'release notes drafted', session_id: 'chat-1' }
    ]);
    expect(await client.getMessages('chat-1', 1)).toEqual([
      { peer_id: 'owner', content: 'ship the release', session_id: 'chat-1' }
    ]);
    expect(await client.search('release notes')).toEqual([
      { peer_id: 'assistant', content: 'release notes drafted', session_id: 'chat-1' }
    ]);

    expect(calls.map((call) => `${call.init.method} ${new URL(call.url).pathname}`)).toEqual([
      'POST /v3/workspaces',
      'POST /v3/workspaces/team-space/peers',
      'POST /v3/workspaces/team-space/peers',
      'POST /v3/workspaces/team-space/peers/list',
      'POST /v3/workspaces/team-space/sessions',
      'POST /v3/workspaces/team-space/sessions/list',
      'POST /v3/workspaces/team-space/sessions/chat-1/messages',
      'POST /v3/workspaces/team-space/sessions/chat-1/messages/list',
      'POST /v3/workspaces/team-space/sessions/chat-1/messages/list',
      'POST /v3/workspaces/team-space/search'
    ]);
    expect(calls[1].body).toEqual({ id: 'owner' });
    expect(calls[6].body).toEqual({
      messages: [
        { peer_id: 'owner', content: 'ship the release' },
        { peer_id: 'assistant', content: 'release notes drafted' }
      ]
    });
    expect(calls[7].url).toBe('http://honcho.test:8000/v3/workspaces/team-space/sessions/chat-1/messages/list?size=10');
    expect(calls[7].init.body).toBeUndefined();
    for (const call of calls) {
      expect(call.url.startsWith('http://honcho.test:8000/v3/')).toBe(true);
      expect(call.init.headers).toEqual({ 'Content-Type': 'application/json' });
    }
  });

  it('shares one workspace request between concurrent callers and retries after a failure', async () => {
    let workspaceCalls = 0;
    let failNext = true;
    const fetch: HonchoFetch = async (url, init) => {
      if (new URL(url).pathname === '/v3/workspaces') {
        workspaceCalls += 1;
        if (failNext) {
          failNext = false;
          return json(503, { detail: 'starting' });
        }
      }
      return json(200, { id: JSON.parse(init.body ?? '{}').id ?? 'x', items: [] });
    };
    const client = new HonchoClient({ apiUrl: 'https://honcho.test', fetch });
    await expect(client.listPeers()).rejects.toMatchObject({ name: 'HonchoApiError', status: 503 });
    await Promise.all([client.listPeers(), client.listSessions()]);
    expect(workspaceCalls).toBe(2);
    expect(client.config.workspaceId).toBe('brainbase');
  });

  it('passes queue status as query parameters without a body and reports API errors with the body', async () => {
    const { fetch, calls } = fakeHoncho();
    const client = new HonchoClient({ apiUrl: 'http://honcho.test', workspaceId: 'team-space', fetch });
    const failure = await client.queueStatus('owner', 'chat-1').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(HonchoApiError);
    expect(failure).toMatchObject({ status: 404, body: JSON.stringify({ detail: 'not found' }) });
    const last = calls.at(-1)!;
    expect(last.init).toEqual({ method: 'GET', headers: { 'Content-Type': 'application/json' } });
    expect(last.url).toBe('http://honcho.test/v3/workspaces/team-space/queue/status?observer_id=owner&session_id=chat-1');
  });

  it('reads session context with GET query parameters and no body', async () => {
    const { fetch, calls } = fakeHoncho();
    const client = new HonchoClient({ apiUrl: 'http://honcho.test', workspaceId: 'team-space', fetch });
    expect(await client.getSessionContext('chat-1')).toEqual({ session: 'chat-1', params: { summary: 'true', tokens: '10000' } });
    expect(await client.getSessionContext('chat-1', { summary: false, tokens: 500 })).toEqual({
      session: 'chat-1',
      params: { summary: 'false', tokens: '500' }
    });
    const last = calls.at(-1)!;
    expect(last.init).toEqual({ method: 'GET', headers: { 'Content-Type': 'application/json' } });
    expect(last.url).toBe('http://honcho.test/v3/workspaces/team-space/sessions/chat-1/context?summary=false&tokens=500');
  });

  it('schedules a dream with the required dream_type and session_id', async () => {
    const { fetch, calls } = fakeHoncho();
    const client = new HonchoClient({ apiUrl: 'http://honcho.test', workspaceId: 'team-space', fetch });
    expect(await client.scheduleDream('owner', 'chat-1')).toEqual({ observer: 'owner', session_id: 'chat-1', dream_type: 'omni' });
    expect(await client.scheduleDream('owner', 'chat-1', { dreamType: 'card_refresh', observed: 'assistant' })).toEqual({
      observer: 'owner',
      session_id: 'chat-1',
      dream_type: 'card_refresh',
      observed: 'assistant'
    });
    expect(calls.at(-1)!.init.method).toBe('POST');
    const before = calls.length;
    await expect(client.scheduleDream('owner', 'chat-1', { dreamType: 'nap' as never })).rejects.toThrow(HonchoContractError);
    await expect(client.scheduleDream('owner', 'chat-1', { observed: ' ' })).rejects.toThrow(HonchoContractError);
    expect(calls.length).toBe(before);
  });

  it('rejects missing fetch, invalid identifiers, and empty messages before any request', async () => {
    const { fetch, calls } = fakeHoncho();
    expect(() => new HonchoClient({ apiUrl: 'http://honcho.test' } as never)).toThrow(HonchoContractError);
    expect(() => new HonchoClient({ apiUrl: 'http://u:p@honcho.test', fetch })).toThrow(/credentials/);
    const client = new HonchoClient({ apiUrl: 'http://honcho.test', workspaceId: 'team-space', fetch });
    await expect(client.getOrCreatePeer(' ')).rejects.toThrow(/peer/);
    await expect(client.addMessages('chat-1', [])).rejects.toThrow(/messages/);
    await expect(client.addMessages('chat-1', [{ peer: 'owner', content: '' }])).rejects.toThrow(/content/);
    expect(calls).toEqual([]);
  });

  it('rejects blank identifiers and queries on a fresh client without creating the workspace', async () => {
    const invalidCalls: Array<[string, (client: HonchoClient) => Promise<unknown>]> = [
      ['getOrCreateSession', (client) => client.getOrCreateSession(' ')],
      ['addMessages', (client) => client.addMessages(' ', [{ peer: 'owner', content: 'hi' }])],
      ['getMessages', (client) => client.getMessages(' ')],
      ['getSessionContext', (client) => client.getSessionContext(' ')],
      ['search', (client) => client.search(' ')],
      ['scheduleDream observer', (client) => client.scheduleDream(' ', 's')],
      ['scheduleDream session', (client) => client.scheduleDream('p', ' ')],
      ['queueStatus observer', (client) => client.queueStatus(' ', 's')],
      ['queueStatus session', (client) => client.queueStatus('p', ' ')]
    ];
    for (const [name, call] of invalidCalls) {
      const { fetch, calls } = fakeHoncho();
      const client = new HonchoClient({ apiUrl: 'http://honcho.test', workspaceId: 'team-space', fetch });
      await expect(call(client), name).rejects.toThrow(HonchoContractError);
      expect(calls, name).toEqual([]);
    }
  });

  it('rejects ids outside the Honcho resource-id pattern and oversized batches with zero fetch calls', async () => {
    expect(() => new HonchoClient({ apiUrl: 'http://honcho.test', workspaceId: 'team/space', fetch: fakeHoncho().fetch })).toThrow(
      HonchoContractError
    );
    const tooMany = Array.from({ length: 101 }, (_, index) => ({ peer: 'owner', content: `m${index}` }));
    const invalidCalls: Array<[string, (client: HonchoClient) => Promise<unknown>]> = [
      ['getOrCreatePeer', (client) => client.getOrCreatePeer('owner.v1')],
      ['getOrCreateSession', (client) => client.getOrCreateSession('chat/1')],
      ['addMessages session', (client) => client.addMessages('chat/1', [{ peer: 'owner', content: 'hi' }])],
      ['addMessages batch', (client) => client.addMessages('chat-1', tooMany)],
      ['getMessages', (client) => client.getMessages('chat/1')],
      ['getSessionContext', (client) => client.getSessionContext('chat 1')],
      ['scheduleDream session', (client) => client.scheduleDream('owner', 'chat/1')],
      ['queueStatus session', (client) => client.queueStatus('owner', 'chat?1')]
    ];
    for (const [name, call] of invalidCalls) {
      const { fetch, calls } = fakeHoncho();
      const client = new HonchoClient({ apiUrl: 'http://honcho.test', workspaceId: 'team-space', fetch });
      const failure = await call(client).catch((error: unknown) => error);
      expect(failure, name).toBeInstanceOf(HonchoContractError);
      expect(failure, name).toMatchObject({ code: 'honcho_contract_invalid' });
      expect(calls, name).toEqual([]);
    }

    const { fetch, calls } = fakeHoncho();
    const client = new HonchoClient({ apiUrl: 'http://honcho.test', workspaceId: 'team-space', fetch });
    await client.addMessages('chat_1', tooMany.slice(0, 100));
    expect(calls.at(-1)!.body).toMatchObject({ messages: expect.arrayContaining([{ peer_id: 'owner', content: 'm99' }]) });
  });

  it('rejects invalid peer-side ids in every entry point before any fetch, including the workspace create', async () => {
    const invalidCalls: Array<[string, (client: HonchoClient) => Promise<unknown>]> = [
      ['addMessages peer_id', (client) => client.addMessages('chat-1', [{ peer: 'owner/1', content: 'hi' }])],
      [
        'addMessages second peer_id',
        (client) =>
          client.addMessages('chat-1', [
            { peer: 'owner', content: 'hi' },
            { peer: 'assistant bot', content: 'yo' }
          ])
      ],
      ['saveConversationTurn user peer_id', (client) => client.saveConversationTurn('chat-1', 'user.1', 'assistant', 'q', 'a')],
      ['saveConversationTurn assistant peer_id', (client) => client.saveConversationTurn('chat-1', 'user', 'assistant/x', 'q', 'a')],
      ['scheduleDream observer', (client) => client.scheduleDream('owner/1', 'chat-1')],
      ['scheduleDream observed', (client) => client.scheduleDream('owner', 'chat-1', { observed: 'other peer' })],
      ['queueStatus observer_id', (client) => client.queueStatus('owner?1', 'chat-1')]
    ];
    for (const [name, call] of invalidCalls) {
      const { fetch, calls } = fakeHoncho();
      const client = new HonchoClient({ apiUrl: 'http://honcho.test', workspaceId: 'team-space', fetch });
      const failure = await call(client).catch((error: unknown) => error);
      expect(failure, name).toBeInstanceOf(HonchoContractError);
      expect(failure, name).toMatchObject({ code: 'honcho_contract_invalid' });
      expect(calls, name).toEqual([]);
    }
  });

  it('accepts 100-character ids and rejects 101-character ids before any fetch (Honcho v3.0.0 limit)', async () => {
    expect(HONCHO_MAX_RESOURCE_ID_LENGTH).toBe(100);
    const ok = 'a'.repeat(100);
    const tooLong = 'a'.repeat(101);
    const entryPoints: Array<[string, (client: HonchoClient, id: string) => Promise<unknown>]> = [
      ['getOrCreatePeer', (client, id) => client.getOrCreatePeer(id)],
      ['getOrCreateSession', (client, id) => client.getOrCreateSession(id)],
      ['addMessages session', (client, id) => client.addMessages(id, [{ peer: 'owner', content: 'hi' }])],
      ['addMessages peer_id', (client, id) => client.addMessages('chat-1', [{ peer: id, content: 'hi' }])],
      ['saveConversationTurn user peer_id', (client, id) => client.saveConversationTurn('chat-1', id, 'assistant', 'q', 'a')],
      ['saveConversationTurn assistant peer_id', (client, id) => client.saveConversationTurn('chat-1', 'user', id, 'q', 'a')],
      ['getMessages', (client, id) => client.getMessages(id)],
      ['getSessionContext', (client, id) => client.getSessionContext(id)],
      ['scheduleDream observer', (client, id) => client.scheduleDream(id, 'chat-1')],
      ['scheduleDream observed', (client, id) => client.scheduleDream('owner', 'chat-1', { observed: id })],
      ['scheduleDream session', (client, id) => client.scheduleDream('owner', id)],
      ['queueStatus observer_id', (client, id) => client.queueStatus(id, 'chat-1')],
      ['queueStatus session', (client, id) => client.queueStatus('owner', id)]
    ];
    for (const [name, call] of entryPoints) {
      const rejected = fakeHoncho();
      const failure = await call(
        new HonchoClient({ apiUrl: 'http://honcho.test', workspaceId: 'team-space', fetch: rejected.fetch }),
        tooLong
      ).catch((error: unknown) => error);
      expect(failure, `${name} 101`).toBeInstanceOf(HonchoContractError);
      expect(String((failure as Error).message), `${name} 101`).toMatch(/at most 100 characters/);
      expect(rejected.calls, `${name} 101`).toEqual([]);

      const accepted = fakeHoncho();
      await call(new HonchoClient({ apiUrl: 'http://honcho.test', workspaceId: 'team-space', fetch: accepted.fetch }), ok).catch(
        (error: unknown) => {
          expect(error, `${name} 100`).not.toBeInstanceOf(HonchoContractError);
        }
      );
      expect(accepted.calls.length, `${name} 100`).toBeGreaterThan(0);
      expect(JSON.stringify(accepted.calls.map((c) => [c.url, c.body])), `${name} 100`).toContain(ok);
    }

    expect(() => new HonchoClient({ apiUrl: 'http://honcho.test', workspaceId: tooLong, fetch: fakeHoncho().fetch })).toThrow(
      /at most 100 characters/
    );
    const workspace = fakeHoncho();
    const client = new HonchoClient({ apiUrl: 'http://honcho.test', workspaceId: ok, fetch: workspace.fetch });
    expect(await client.init()).toBe(ok);
    expect(workspace.calls).toHaveLength(1);
  });

  it('reports health from the injected fetch and treats transport failure as unhealthy', async () => {
    const healthy = new HonchoClient({ apiUrl: 'http://honcho.test', fetch: async () => json(200, undefined) });
    expect(await healthy.healthCheck()).toBe(true);
    const down = new HonchoClient({
      apiUrl: 'http://honcho.test',
      fetch: async () => {
        throw new Error('ECONNREFUSED');
      }
    });
    expect(await down.healthCheck()).toBe(false);
  });
});
