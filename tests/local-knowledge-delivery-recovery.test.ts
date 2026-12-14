import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server as HttpServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isOwnerLocalBridge,
  ownerKnowledgeOutboxDir,
  runServer,
  startLocalKnowledgeDeliveryRecovery,
  type HostKnowledgeDeliveryRecoveryInput,
} from '../src/server.js';
import { enqueueJudgmentKnowledgeEvent } from '../src/judgment-event-outbox.js';
import type { JudgmentKnowledgeEvent } from '../src/judgment-event-adapter.js';

const dirs: string[] = [];
const servers: HttpServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'brainbase-recovery-'));
  dirs.push(dir);
  return dir;
}

// Host-chosen values, not public defaults.
const OWNER_BRIDGE = { port: 49152 };
const hostJournal = (env: NodeJS.ProcessEnv) => join(env.HOME || '/fixture/default-home', '.host', 'journal');

function hostInput(overrides: Partial<HostKnowledgeDeliveryRecoveryInput> = {}) {
  const started: NodeJS.ProcessEnv[] = [];
  let stopped = 0;
  const input: HostKnowledgeDeliveryRecoveryInput = {
    host: '127.0.0.1',
    port: 49152,
    authMode: 'shared-bearer',
    env: { MCP_HTTP_BEARER_TOKEN: 'fixture' },
    ownerBridge: OWNER_BRIDGE,
    defaultJournalDir: hostJournal,
    loadHost: async () => ({
      startKnowledgeSenderRecovery(env: NodeJS.ProcessEnv) {
        started.push(env);
        return () => { stopped += 1; };
      },
    }),
    ...overrides,
  };
  return { input, started, stopped: () => stopped };
}

function event(eventId = 'event-1'): JudgmentKnowledgeEvent {
  return {
    schema_version: 'knowledge_event.v1',
    contract_version: 'knowledge_event.v1',
    event_id: eventId,
    occurred_at: '2026-12-13T00:00:00.000Z',
    captured_at: '2026-12-13T00:00:00.000Z',
    source: { type: 'codex_judgment', ref: 'session-1:turn-1' },
    subject: { type: 'judgment_episode', id: 'episode-1' },
    decision_authority: { kind: 'judgment_receipt', authorized: false, graph_promotion_allowed: false },
    applicability_scope: { scope: 'judgment_episode', project_code: 'brainbase' },
    permission_snapshot: { knowledge_registration: true, external_action: false },
    source_pointer: { uri: 'codex://threads/session-1#turn=turn-1' },
    body_hash: 'body-hash-1',
    parent_episode_id: 'episode-1',
    payload: { summary: 'A portable judgment event.' },
  };
}

describe('local knowledge delivery recovery: Host form', () => {
  it('starts the Host sender only on the owner bridge and respects explicit stops', async () => {
    const { input, started, stopped } = hostInput();
    const stop = await startLocalKnowledgeDeliveryRecovery(input);
    expect(started).toHaveLength(1);
    expect(started[0].BRAINBASE_JUDGMENT_KNOWLEDGE_DELIVERY).toBe('direct');
    stop();
    expect(stopped()).toBe(1);

    for (const override of [
      { host: '0.0.0.0' }, { host: '::' }, { port: 49153 }, { authMode: 'brainbase-jwt' },
      { ownerBridge: undefined },
      { env: {} },
      { env: { MCP_HTTP_BEARER_TOKEN: 'fixture', HOME: '' } },
      { env: { MCP_HTTP_BEARER_TOKEN: 'fixture', BRAINBASE_JUDGMENT_KNOWLEDGE_DELIVERY: 'off' } },
      { env: { MCP_HTTP_BEARER_TOKEN: 'fixture', BRAINBASE_JUDGMENT_KNOWLEDGE_EVENTS: 'disabled' } },
      { env: { MCP_HTTP_BEARER_TOKEN: 'fixture', BRAINBASE_MCP_CONNECTION_TOKEN_FILE: '/fixture/connection.json' } },
    ] as Array<Partial<HostKnowledgeDeliveryRecoveryInput>>) {
      (await startLocalKnowledgeDeliveryRecovery({ ...input, ...override }))();
    }
    expect(started).toHaveLength(1);
  });

  it('passes only the sender allowlist and the owner queue to the Host', async () => {
    const { input, started } = hostInput({
      host: 'localhost',
      authMode: 'hybrid',
      env: {
        MCP_HTTP_BEARER_TOKEN: 'fixture', BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR: '/fixture/active',
        BRAINBASE_JUDGMENT_KNOWLEDGE_DELIVERY: 'direct', BRAINBASE_GRAPH_API_TOKEN: 'must-stay-in-mcp',
        BRAINBASE_JUDGMENT_BINDING_SECRET: 'must-stay-in-mcp', HOST_EXTRA: 'allowed-by-host',
      },
      senderEnvKeys: ['HOST_EXTRA'],
    });
    await startLocalKnowledgeDeliveryRecovery(input);
    expect(started[0]).toEqual({
      MCP_HTTP_BEARER_TOKEN: 'fixture',
      BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR: '/fixture/active',
      BRAINBASE_JUDGMENT_KNOWLEDGE_DELIVERY: 'direct',
      HOST_EXTRA: 'allowed-by-host',
    });
  });

  it('selects the same fixed queue as the Hook entry from the journal, never from the server var dir', async () => {
    const baseEnv = { MCP_HTTP_BEARER_TOKEN: 'fixture', HOME: '/fixture/home', BRAINBASE_VAR_DIR: '/fixture/server-var' };
    for (const [overrides, expected] of [
      [{}, '/fixture/home/.host/knowledge-event-outbox/codex-judgment'],
      [{ BRAINBASE_JUDGMENT_JOURNAL_DIR: '/fixture/personal/journal' }, '/fixture/personal/knowledge-event-outbox/codex-judgment'],
      [{ HOME: '', BRAINBASE_JUDGMENT_JOURNAL_DIR: '/fixture/personal/journal' }, '/fixture/personal/knowledge-event-outbox/codex-judgment'],
      [{ BRAINBASE_JUDGMENT_JOURNAL_DIR: '/fixture/personal/journal', BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR: '/fixture/explicit' }, '/fixture/explicit'],
    ] as const) {
      const { input, started } = hostInput({ env: { ...baseEnv, ...overrides } });
      await startLocalKnowledgeDeliveryRecovery(input);
      expect(started[0]?.BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR).toBe(expected);
    }
    expect(ownerKnowledgeOutboxDir({ BRAINBASE_PERSONAL_OS_DIR: '/fixture/personal-os' }))
      .toBe('/fixture/personal-os/knowledge-event-outbox/codex-judgment');
  });

  it('keeps serving when the Host cannot be loaded or no Host is given', async () => {
    const onError = vi.fn();
    const failing = hostInput({ loadHost: async () => { throw new Error('host missing'); }, onError });
    (await startLocalKnowledgeDeliveryRecovery(failing.input))();
    const missing = hostInput({ loadHost: undefined, onError });
    (await startLocalKnowledgeDeliveryRecovery(missing.input))();
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('applies the owner bridge policy only as configured', () => {
    const base = { host: '127.0.0.1', port: 49152, authMode: 'shared-bearer', env: { MCP_HTTP_BEARER_TOKEN: 'x' } };
    expect(isOwnerLocalBridge(base, OWNER_BRIDGE)).toBe(true);
    expect(isOwnerLocalBridge(base, undefined)).toBe(false);
    expect(isOwnerLocalBridge({ ...base, env: { OTHER_TOKEN: 'x' } }, { ...OWNER_BRIDGE, bearerEnv: 'OTHER_TOKEN' })).toBe(true);
    expect(isOwnerLocalBridge({ ...base, authMode: 'oauth' }, { ...OWNER_BRIDGE, authModes: ['oauth'] })).toBe(true);
  });

  it('lets runServer start the HTTP listener with the Host form', async () => {
    const { input, started } = hostInput();
    const server = await runServer({
      transport: 'http',
      port: 0,
      protectedResource: null,
      createServer: () => { throw new Error('unreachable'); },
      knowledgeDeliveryRecovery: input,
    });
    servers.push(server);
    expect(server.listening).toBe(true);
    expect(started).toHaveLength(1);
  });
});

describe('local knowledge delivery recovery: drain form', () => {
  it('derives the sender lock from outboxDir or varDir when paths are not given', async () => {
    const root = await tempDir();
    const outboxDir = join(root, 'knowledge-event-outbox', 'codex-judgment');
    enqueueJudgmentKnowledgeEvent(event(), { directory: outboxDir });
    const posts: string[] = [];
    const delivery = {
      async post(value: JudgmentKnowledgeEvent) { posts.push(value.event_id); return { event_id: value.event_id }; },
      async readback({ event: value }: { event: JudgmentKnowledgeEvent }) {
        return { schema_version: 'knowledge_cycle_receipt.v1', event_id: value.event_id, status: 'pending' } as never;
      },
    };
    (await startLocalKnowledgeDeliveryRecovery({ outboxDir, delivery, onError: () => {} }))();
    (await startLocalKnowledgeDeliveryRecovery({ varDir: root, delivery, onError: () => {} }))();
    (await startLocalKnowledgeDeliveryRecovery({ paths: { outboxDir }, delivery, onError: () => {} }))();
    expect(posts.length).toBeGreaterThanOrEqual(1);
  });

  it('rejects input without any queue location', async () => {
    await expect(startLocalKnowledgeDeliveryRecovery({
      delivery: { post: async () => ({ event_id: 'x' }), readback: async () => ({}) as never },
    })).rejects.toThrow('Knowledge delivery recovery requires paths, outboxDir, or varDir.');
  });

  it('reports a failed first drain and keeps the listener startable', async () => {
    const root = await tempDir();
    const onError = vi.fn();
    const stop = await startLocalKnowledgeDeliveryRecovery({
      outboxDir: join(root, 'outbox'),
      delivery: { post: async () => ({ event_id: 'x' }), readback: async () => ({}) as never },
      storage: {
        mkdir: () => { throw new Error('disk unavailable'); },
      } as never,
      onError,
    });
    stop();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
