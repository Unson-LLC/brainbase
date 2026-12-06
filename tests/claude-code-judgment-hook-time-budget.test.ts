// UNS-5546: the judgment hook renews the login inside the time Claude Code
// gives the hook (UserPromptSubmit 60 s, PreToolUse 30 s), so a slow renewal
// or a busy lock ends in a warning the person reads instead of Claude Code
// stopping the hook. Without a deadline (brainbase login, MCP) the waits stay
// as they were. Every value here is a fake made up in this file.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CREDENTIALS_SCHEMA_VERSION,
  getAccessTokenOfLogin,
  readCredentials,
  withCredentialsLock,
} from '../src/brainbase-login.js';
import {
  CLAUDE_CODE_HOOK_CONFIG_SCHEMA,
  HOOK_MARGIN_MS,
  HOOK_SEND_RESERVE_MS,
  claudeCodeHookBudgetMs,
  handleClaudeCodeJudgmentHook,
} from '../src/claude-code-judgment-hook.js';

const REG = 'e'.repeat(32);
const LOGIN_SERVER = 'https://api.example.net';
const LOGIN_ID = 'a'.repeat(32);
const dirs: string[] = [];
const releases: Array<() => void> = [];
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), 'brainbase-claude-budget-')));
  dirs.push(dir);
  return dir;
}

/** A saved login whose token expires `expiresInMs` from now, with a refresh token. */
async function saveLogin(path: string, expiresInMs: number, extra: Record<string, unknown> = {}): Promise<void> {
  await writeFile(path, JSON.stringify({
    schema_version: CREDENTIALS_SCHEMA_VERSION, login_id: LOGIN_ID, server_url: LOGIN_SERVER,
    access_token: 'fake-old-access', refresh_token: 'fake-refresh-1',
    expires_at: new Date(Date.now() + expiresInMs).toISOString(), ...extra,
  }), { mode: 0o600 });
}

/** Holds the saved login's lock (as another renewal would) until the test ends. */
async function holdLock(path: string): Promise<void> {
  let taken!: () => void;
  const held = new Promise<void>((resolve) => { taken = resolve; });
  let release!: () => void;
  const done = new Promise<void>((resolve) => { release = resolve; });
  releases.push(release);
  void withCredentialsLock(path, async () => { taken(); await done; });
  await held;
}

/** A fetch that answers nothing until it is aborted. */
function hanging(calls: string[]): typeof fetch {
  return ((input: string | URL, init?: RequestInit) => {
    calls.push(String(input));
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    });
  }) as typeof fetch;
}

/** A login server and judgment Host that answer at once. */
function servers() {
  const calls: string[] = [];
  const bearers: string[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/api/csrf-token')) return new Response(JSON.stringify({ token: 'fake-csrf' }), { status: 200 });
    if (url.endsWith('/api/auth/refresh') || url.endsWith('/api/auth/mcp/token')) {
      return new Response(JSON.stringify({ token: 'fake-new-access', access_token: 'fake-new-access', refresh_token: 'fake-refresh-2', expires_in: 3600 }), { status: 200 });
    }
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bearers.push(String((init?.headers as Record<string, string>).authorization));
    return new Response(JSON.stringify({
      schema_version: '1', accepted: true, hook_event_name: body.hook_event_name, session_id: body.session_id,
      turn_id: body.turn_id, output: {},
    }), { status: 200 });
  }) as typeof fetch;
  return { fetchImpl, calls, bearers };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return String((error as { code?: unknown }).code);
  }
}

describe('the hook answers within the time Claude Code gives it', () => {
  it('ends each event before its registered timeout, keeping time for the send', () => {
    expect(claudeCodeHookBudgetMs('UserPromptSubmit')).toBe(60_000 - HOOK_MARGIN_MS);
    expect(claudeCodeHookBudgetMs('Stop')).toBe(60_000 - HOOK_MARGIN_MS);
    expect(claudeCodeHookBudgetMs('PreToolUse')).toBe(30_000 - HOOK_MARGIN_MS);
    expect(claudeCodeHookBudgetMs('PostToolUse')).toBe(30_000 - HOOK_MARGIN_MS);
    // The refresh request (15 s) and its write-back still fit in a PreToolUse
    // before the time kept for the send.
    expect(claudeCodeHookBudgetMs('PreToolUse') - HOOK_SEND_RESERVE_MS).toBeGreaterThanOrEqual(17_000);
  });
});

describe('getAccessTokenOfLogin with a deadline', () => {
  it('sends an unexpired token as it is when another renewal holds the lock (one send, no wait)', async () => {
    const dir = await tempDir();
    const path = join(dir, 'credentials.json');
    await saveLogin(path, 30_000); // inside the 60 s renewal skew, not expired
    await holdLock(path);
    const { fetchImpl, calls } = servers();
    const started = Date.now();
    const login = await getAccessTokenOfLogin({ credentialsPath: path, fetch: fetchImpl, deadline: Date.now() + 20_000 });
    expect(login.token).toBe('fake-old-access');
    expect(calls).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('still renews an unexpired token when the lock is free and there is time', async () => {
    const dir = await tempDir();
    const path = join(dir, 'credentials.json');
    await saveLogin(path, 30_000);
    const { fetchImpl } = servers();
    const login = await getAccessTokenOfLogin({ credentialsPath: path, fetch: fetchImpl, deadline: Date.now() + 25_000 });
    expect(login.token).toBe('fake-new-access');
    expect((await readCredentials(path))?.refresh_token).toBe('fake-refresh-2');
  });

  it('gives up on a busy lock for an expired token at the deadline (login_busy), not after 65 s', async () => {
    const dir = await tempDir();
    const path = join(dir, 'credentials.json');
    await saveLogin(path, -1_000);
    await holdLock(path);
    const started = Date.now();
    expect(await code(getAccessTokenOfLogin({ credentialsPath: path, fetch: servers().fetchImpl, deadline: Date.now() + 400 })))
      .toBe('login_busy');
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it('cuts a slow CSRF request at the deadline (login_deadline)', async () => {
    const dir = await tempDir();
    const path = join(dir, 'credentials.json');
    await saveLogin(path, -1_000);
    const calls: string[] = [];
    const started = Date.now();
    expect(await code(getAccessTokenOfLogin({ credentialsPath: path, fetch: hanging(calls), deadline: Date.now() + 500 })))
      .toBe('login_deadline');
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(calls.every((url) => url.endsWith('/api/csrf-token'))).toBe(true);
  });

  it('never sends the refresh request when its timeout and the write-back no longer fit', async () => {
    const dir = await tempDir();
    const path = join(dir, 'credentials.json');
    await saveLogin(path, -1_000);
    const { fetchImpl, calls } = servers();
    expect(await code(getAccessTokenOfLogin({ credentialsPath: path, fetch: fetchImpl, deadline: Date.now() + 10_000 })))
      .toBe('login_deadline');
    expect(calls.some((url) => url.endsWith('/api/auth/refresh'))).toBe(false);
    // The saved refresh token is left as it was.
    expect((await readCredentials(path))?.refresh_token).toBe('fake-refresh-1');
  });

  it('never sends the MCP refresh request when it no longer fits', async () => {
    const dir = await tempDir();
    const path = join(dir, 'credentials.json');
    await saveLogin(path, -1_000, {
      access_token: 'bb_mcp_at_fake_old', refresh_token: 'bb_mcp_rt_fake_old', token_kind: 'mcp_oauth',
      scope: 'brainbase.graph.read', resource: 'https://api.example.net/runtime-mcp/t/acme/mcp',
    });
    const { fetchImpl, calls } = servers();
    expect(await code(getAccessTokenOfLogin({ credentialsPath: path, fetch: fetchImpl, deadline: Date.now() + 10_000 })))
      .toBe('login_deadline');
    expect(calls).toEqual([]);
  });

  it('ends the CSRF request by the wait deadline, and sends the refresh when it fits before the wait deadline', async () => {
    const dir = await tempDir();
    const path = join(dir, 'credentials.json');
    await saveLogin(path, -1_000);
    const slow: string[] = [];
    const started = Date.now();
    expect(await code(getAccessTokenOfLogin({
      credentialsPath: path, fetch: hanging(slow), deadline: Date.now() + 25_000, waitDeadline: Date.now() + 400,
    }))).toBe('login_deadline');
    expect(Date.now() - started).toBeLessThan(1_500);

    const { fetchImpl, calls } = servers();
    const login = await getAccessTokenOfLogin({
      credentialsPath: path, fetch: fetchImpl, deadline: Date.now() + 25_000, waitDeadline: Date.now() + 20_000,
    });
    expect(login.token).toBe('fake-new-access');
    expect(calls.filter((url) => url.endsWith('/api/auth/refresh'))).toHaveLength(1);
  });

  it('never sends the refresh request when it fits before the deadline but not before the wait deadline', async () => {
    // The time between the wait deadline and the deadline is the caller's
    // (the hook's send): a successful renewal must not eat into it.
    const dir = await tempDir();
    const path = join(dir, 'credentials.json');
    await saveLogin(path, -1_000);
    const { fetchImpl, calls } = servers();
    expect(await code(getAccessTokenOfLogin({
      credentialsPath: path, fetch: fetchImpl, deadline: Date.now() + 25_000, waitDeadline: Date.now() + 15_000,
    }))).toBe('login_deadline');
    expect(calls.some((url) => url.endsWith('/api/auth/refresh'))).toBe(false);
    expect((await readCredentials(path))?.refresh_token).toBe('fake-refresh-1');

    await saveLogin(path, -1_000, {
      access_token: 'bb_mcp_at_fake_old', refresh_token: 'bb_mcp_rt_fake_old', token_kind: 'mcp_oauth',
      scope: 'brainbase.graph.read', resource: 'https://api.example.net/runtime-mcp/t/acme/mcp',
    });
    const mcp = servers();
    expect(await code(getAccessTokenOfLogin({
      credentialsPath: path, fetch: mcp.fetchImpl, deadline: Date.now() + 25_000, waitDeadline: Date.now() + 15_000,
    }))).toBe('login_deadline');
    expect(mcp.calls).toEqual([]);
  });

  it('without a deadline, an expired token still renews as before', async () => {
    const dir = await tempDir();
    const path = join(dir, 'credentials.json');
    await saveLogin(path, -1_000);
    const { fetchImpl, calls } = servers();
    const login = await getAccessTokenOfLogin({ credentialsPath: path, fetch: fetchImpl });
    expect(login.token).toBe('fake-new-access');
    expect(calls.filter((url) => url.endsWith('/api/auth/refresh'))).toHaveLength(1);
  });
});

describe('the hook reports why it gave up', () => {
  async function setup() {
    const root = await tempDir();
    // A checkout whose origin the Host maps, so the event is sent.
    const dir = join(root, 'app');
    await mkdir(join(dir, '.git', 'objects'), { recursive: true });
    await mkdir(join(dir, '.git', 'refs'), { recursive: true });
    await writeFile(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await writeFile(join(dir, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:acme/app.git\n');
    const config = join(dir, 'hook.json');
    await writeFile(config, JSON.stringify({
      schema_version: CLAUDE_CODE_HOOK_CONFIG_SCHEMA, origin: 'https://mcp.example.net', login_server: LOGIN_SERVER,
      registration: { id: REG, settings: join(dir, 'settings.json') },
    }));
    const credentials = join(dir, 'credentials.json');
    const env = { HOME: dir, BRAINBASE_CLAUDE_JUDGMENT_TURN_DIR: join(dir, 'turns') } as NodeJS.ProcessEnv;
    return { dir, config, credentials, env };
  }
  const submit = (cwd: string) => ({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt_id: 'p1', cwd, prompt: 'hi' });

  it('a busy lock with an expired token ends in a warning naming the lock wait, before the deadline', async () => {
    const { dir, config, credentials, env } = await setup();
    await saveLogin(credentials, -1_000);
    await holdLock(credentials);
    const { fetchImpl, bearers } = servers();
    const started = Date.now();
    const output = await handleClaudeCodeJudgmentHook(submit(dir), {
      env, fetch: fetchImpl, configPath: config, registrationId: REG, credentials: { credentialsPath: credentials },
      deadline: Date.now() + 800 + HOOK_SEND_RESERVE_MS,
    });
    expect(Date.now() - started).toBeLessThan(800 + 1_000);
    expect(String(output.systemMessage)).toContain('judgment_hook_login_busy: ログインの更新のロック待ちで時間切れ');
    expect(bearers).toEqual([]);
  });

  it('a slow login server ends in a warning naming the time limit', async () => {
    const { dir, config, credentials, env } = await setup();
    await saveLogin(credentials, -1_000);
    const started = Date.now();
    const output = await handleClaudeCodeJudgmentHook(submit(dir), {
      env, fetch: hanging([]), configPath: config, registrationId: REG, credentials: { credentialsPath: credentials },
      deadline: Date.now() + 600 + HOOK_SEND_RESERVE_MS,
    });
    expect(Date.now() - started).toBeLessThan(600 + 1_000);
    expect(String(output.systemMessage)).toContain('judgment_hook_login_deadline: ログインの更新が時間内に終わらない');
  });

  it('keeps the send reserve after a renewal: a refresh that would end inside it is not sent', async () => {
    const { dir, config, credentials, env } = await setup();
    await saveLogin(credentials, -1_000);
    const { fetchImpl, calls, bearers } = servers();
    // The refresh (15 s) and its write-back fit before the run's deadline but
    // not before the time kept for the send.
    const output = await handleClaudeCodeJudgmentHook(submit(dir), {
      env, fetch: fetchImpl, configPath: config, registrationId: REG, credentials: { credentialsPath: credentials },
      deadline: Date.now() + 16_000 + HOOK_SEND_RESERVE_MS,
    });
    expect(String(output.systemMessage)).toContain('judgment_hook_login_deadline: ログインの更新が時間内に終わらない');
    expect(calls.some((url) => url.endsWith('/api/auth/refresh'))).toBe(false);
    expect(bearers).toEqual([]);
    expect((await readCredentials(credentials))?.refresh_token).toBe('fake-refresh-1');
  });

  it('a slow Host is cut at the deadline with a warning naming the time limit', async () => {
    const { dir, config, credentials, env } = await setup();
    await saveLogin(credentials, 3_600_000);
    const started = Date.now();
    const output = await handleClaudeCodeJudgmentHook(submit(dir), {
      env, fetch: hanging([]), configPath: config, registrationId: REG, credentials: { credentialsPath: credentials },
      deadline: Date.now() + 600,
    });
    expect(Date.now() - started).toBeLessThan(600 + 1_000);
    expect(String(output.systemMessage)).toContain('judgment_hook_timeout: 判断ハーネスの応答が時間内に来ない');
  });

  it('an unexpired token is sent once while another renewal holds the lock', async () => {
    const { dir, config, credentials, env } = await setup();
    await saveLogin(credentials, 30_000);
    await holdLock(credentials);
    const { fetchImpl, bearers, calls } = servers();
    const output = await handleClaudeCodeJudgmentHook(submit(dir), {
      env, fetch: fetchImpl, configPath: config, registrationId: REG, credentials: { credentialsPath: credentials },
    });
    expect(output.systemMessage).toBeUndefined();
    expect(bearers).toEqual(['Bearer fake-old-access']);
    expect(calls).toHaveLength(1);
  });
});
