import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { processJudgmentHook, resolveLocalJudgment } from '../src/judgment-host.js';
import {
  createJudgmentTurnInputReaders,
  judgmentTurnInputPath,
  judgmentTurnRef,
  persistJudgmentTurnInput,
  readJudgmentTurnInput,
  readJudgmentTurnInputFile,
  resolveJudgmentJournalRoot,
} from '../src/judgment-turn-input.js';
import { createServer, listBrainbaseTools, type BrainbaseToolOptions } from '../src/server.js';

const dirs: string[] = [];
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'brainbase-turn-input-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const MODEL_INTERPRETATION = {
  intent: 'implement', domains: ['engineering'], action_kind: 'write',
  risk: 'medium', confidence: 'confirmed', signals: [],
};

async function connect(options: BrainbaseToolOptions) {
  const server = createServer({ toolProfile: null, ...options });
  const client = new Client({ name: 'turn-input-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

describe('judgment turn_input journal files', () => {
  it('saves a turn_input once, accepts the same content again, and rejects different content', async () => {
    const journal = await tempDir();
    const turnRef = judgmentTurnRef('session-a', 'turn-a');
    expect(turnRef).toBe(`${digest('session-a')}/${digest('turn-a')}`);
    const turnInput = { request: 'Resolverを実装して', turn_id: 'turn-a', conversation_context: { session_ref: digest('session-a') } };

    expect(persistJudgmentTurnInput({ journalRoot: journal, turnRef, turnInput })).toBe(turnRef);
    expect(persistJudgmentTurnInput({ journalRoot: journal, turnRef, turnInput: { ...turnInput } })).toBe(turnRef);
    expect(() => persistJudgmentTurnInput({ journalRoot: journal, turnRef, turnInput: { ...turnInput, request: 'other' } }))
      .toThrow('judgment_turn_input_conflict');

    const path = join(journal, digest('session-a'), `${digest('turn-a')}.turn-input.json`);
    expect(judgmentTurnInputPath(journal, turnRef)).toBe(path);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(turnInput);
    expect(readJudgmentTurnInput(journal, turnRef)).toEqual(turnInput);
    expect(readJudgmentTurnInputFile(journal, path)).toEqual(turnInput);
  });

  it('refuses malformed refs, missing files, files outside the journal, and other file kinds', async () => {
    const root = await tempDir();
    const journal = join(root, 'journal');
    const turnRef = judgmentTurnRef('session-b', 'turn-b');
    expect(() => readJudgmentTurnInput(journal, '../escape')).toThrow('judgment_turn_ref_invalid');
    expect(() => readJudgmentTurnInput(journal, turnRef)).toThrow('judgment_turn_input_missing');

    const outside = join(root, 'outside.turn-input.json');
    await writeFile(outside, JSON.stringify({ request: 'outside' }));
    await mkdir(join(journal, digest('session-b')), { recursive: true });
    await symlink(outside, judgmentTurnInputPath(journal, turnRef));
    expect(() => readJudgmentTurnInput(journal, turnRef)).toThrow('judgment_turn_input_outside_journal');

    const episode = join(journal, digest('session-b'), 'x.episode.json');
    await writeFile(episode, '{}');
    expect(() => readJudgmentTurnInputFile(journal, episode)).toThrow('judgment_turn_input_outside_journal');

    const invalidRef = judgmentTurnRef('session-b', 'turn-invalid');
    await writeFile(judgmentTurnInputPath(journal, invalidRef), '[1]');
    expect(() => readJudgmentTurnInput(journal, invalidRef)).toThrow('judgment_turn_input_invalid');
  });

  it('uses the same journal root as the public Judgment Host', () => {
    expect(resolveJudgmentJournalRoot({ BRAINBASE_JUDGMENT_JOURNAL_DIR: '/fixture/journal' })).toBe('/fixture/journal');
    expect(resolveJudgmentJournalRoot({ BRAINBASE_PERSONAL_OS_DIR: '/fixture/personal-os' }))
      .toBe('/fixture/personal-os/judgment-journal');
  });
});

describe('public judgment CLI writes the delegation turn_input', () => {
  it('saves the adopted request at UserPromptSubmit and restores a removed file at Stop', async () => {
    const root = await tempDir();
    const journal = join(root, 'journal');
    const env = { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal };
    const identity = { session_id: 'session-delegated', turn_id: 'turn-delegated', cwd: root };
    const resolver = vi.fn(async (request) => resolveLocalJudgment(request, {
      now: () => new Date('2026-12-13T00:00:00.000Z'),
      id: () => 'receipt-delegated',
    }));

    await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Resolverを実装して', ...identity }, { env, resolver });
    const turnRef = judgmentTurnRef(identity.session_id, identity.turn_id);
    const turnInputPath = judgmentTurnInputPath(journal, turnRef);
    const episode = JSON.parse(await readFile(join(journal, digest(identity.session_id), `${digest(identity.turn_id)}.episode.json`), 'utf8'));
    const saved = JSON.parse(await readFile(turnInputPath, 'utf8'));
    expect(saved).toEqual(episode.adoption.request);
    expect(saved).toMatchObject({ request: 'Resolverを実装して', turn_id: identity.turn_id });

    // Replaying UserPromptSubmit keeps the file identical.
    await processJudgmentHook({ hook_event_name: 'UserPromptSubmit', prompt: 'Resolverを実装して', ...identity }, { env, resolver });
    expect(JSON.parse(await readFile(turnInputPath, 'utf8'))).toEqual(saved);
    expect(resolver).toHaveBeenCalledTimes(1);

    await rm(turnInputPath);
    await processJudgmentHook({ hook_event_name: 'Stop', last_assistant_message: '委任処理を継続しました。', ...identity }, { env, resolver })
      .catch(() => undefined);
    expect(JSON.parse(await readFile(turnInputPath, 'utf8'))).toEqual(saved);
  });

  it('leaves Stop without an episode unchanged', async () => {
    const root = await tempDir();
    const journal = join(root, 'journal');
    const identity = { session_id: 'session-none', turn_id: 'turn-none', cwd: root };
    await processJudgmentHook({ hook_event_name: 'Stop', last_assistant_message: 'done', ...identity }, {
      env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: journal },
    }).catch(() => undefined);
    expect(() => readJudgmentTurnInput(journal, judgmentTurnRef(identity.session_id, identity.turn_id)))
      .toThrow('judgment_turn_input_missing');
  });
});

describe('public MCP brainbase_resolve_turn', () => {
  it('lists brainbase_resolve_turn on stdio and fails closed without a host resolution connection', async () => {
    expect(listBrainbaseTools().map(({ name }) => name)).not.toContain('brainbase_resolve_turn');
    const { client, close } = await connect({ advertiseCompatibilityTools: true });
    try {
      const { tools } = await client.listTools();
      expect(tools.map(({ name }) => name)).toContain('brainbase_resolve_turn');
      const result = await client.callTool({
        name: 'brainbase_resolve_turn',
        arguments: { turn_ref: judgmentTurnRef('s', 't'), model_interpretation: MODEL_INTERPRETATION },
      });
      expect(result.isError).toBeFalsy();
      expect(JSON.parse((result.content as Array<{ text: string }>)[0].text)).toEqual({
        status: 'unavailable',
        scope: { project_codes: [] },
        error: {
          code: 'judgment_resolution_unavailable',
          message: 'A host judgment resolution connection is required to resolve a turn.',
        },
      });
    } finally {
      await close();
    }
  });

  it('reads the Host-saved turn_input by turn_ref and sends it through the host resolution boundary', async () => {
    const journal = await tempDir();
    const turnRef = judgmentTurnRef('session-mcp', 'turn-mcp');
    const turnInput = { request: '調べて', turn_id: 'turn-mcp', conversation_context: { session_ref: digest('session-mcp') } };
    persistJudgmentTurnInput({ journalRoot: journal, turnRef, turnInput });
    const resolve = vi.fn(async () => ({
      status: 'error' as const, scope: { project_codes: [] },
      error: { code: 'fixture_resolver_reached', message: 'reached' },
    }));
    const { client, close } = await connect({
      judgmentResolution: { journalRoot: journal, bindingSecret: 'fixture-binding-secret', adapterId: 'brainbase-mcp', adapterVersion: '1', resolve },
    });
    try {
      expect((await client.listTools()).tools.map(({ name }) => name)).toContain('brainbase_resolve_turn');
      const result = await client.callTool({
        name: 'brainbase_resolve_turn',
        arguments: { turn_ref: turnRef, model_interpretation: MODEL_INTERPRETATION },
      });
      expect(JSON.parse((result.content as Array<{ text: string }>)[0].text)).toMatchObject({
        status: 'error', error: { code: 'fixture_resolver_reached' },
      });
      expect(resolve).toHaveBeenCalledTimes(1);
      const [args, headers] = resolve.mock.calls[0] as unknown as [Record<string, unknown>, Record<string, string>];
      expect(args).toEqual({ ...turnInput, model_interpretation: MODEL_INTERPRETATION });
      expect(headers['x-brainbase-judgment-adapter']).toBe('brainbase-mcp');

      const missing = await client.callTool({
        name: 'brainbase_resolve_turn',
        arguments: { turn_ref: judgmentTurnRef('session-mcp', 'turn-missing'), model_interpretation: MODEL_INTERPRETATION },
      });
      expect(JSON.parse((missing.content as Array<{ text: string }>)[0].text)).toMatchObject({
        status: 'error', error: { code: 'judgment_resolution_input_invalid' },
      });
      expect(resolve).toHaveBeenCalledTimes(1);
    } finally {
      await close();
    }
  });

  it('exposes journal readers for hosts that wire their own resolution tool', async () => {
    const journal = await tempDir();
    const turnRef = judgmentTurnRef('session-r', 'turn-r');
    persistJudgmentTurnInput({ journalRoot: journal, turnRef, turnInput: { request: 'r', turn_id: 'turn-r' } });
    const readers = createJudgmentTurnInputReaders(journal);
    await expect(readers.readTurnInput(turnRef)).resolves.toEqual({ request: 'r', turn_id: 'turn-r' });
    await expect(readers.readLegacyTurnInput(judgmentTurnInputPath(journal, turnRef))).resolves.toEqual({ request: 'r', turn_id: 'turn-r' });
  });
});
