import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CLAUDE_CODE_HOOK_CONFIG_SCHEMA,
  handleClaudeCodeJudgmentHook,
  parseClaudeCodeHookConfig,
  resolveRepositoryScope,
} from '../src/claude-code-judgment-hook.js';

const REG = 'a'.repeat(32);
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function configText(overrides: Record<string, unknown>): string {
  return JSON.stringify({
    schema_version: CLAUDE_CODE_HOOK_CONFIG_SCHEMA,
    origin: 'https://mcp.example.net',
    login_server: 'https://api.example.net',
    registration: { id: REG, settings: '/home/me/.claude/settings.json' },
    ...overrides,
  });
}

async function setup(overrides: Record<string, unknown> = { allow_non_git: true }, hostError?: string) {
  const home = await mkdtemp(join(tmpdir(), 'brainbase-claude-non-git-'));
  dirs.push(home);
  const folder = join(home, 'organization-client');
  const other = join(home, 'organization-client-other');
  await mkdir(join(folder, 'src'), { recursive: true });
  await mkdir(other);
  const repo = join(home, 'app');
  await mkdir(join(repo, '.git', 'objects'), { recursive: true });
  await mkdir(join(repo, '.git', 'refs'), { recursive: true });
  await writeFile(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await writeFile(join(repo, '.git', 'config'), '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:acme/app.git\n');
  const configPath = join(home, 'hook.json');
  await writeFile(configPath, configText(overrides));
  const sent: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (_input: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push({ headers: init?.headers as Record<string, string>, body });
    if (hostError) return new Response(JSON.stringify({ error: hostError }), { status: 400 });
    return new Response(JSON.stringify({
      schema_version: '1', accepted: true, hook_event_name: body.hook_event_name, session_id: body.session_id,
      turn_id: body.turn_id, output: { hookSpecificOutput: { additionalContext: 'turn_ref: fixture' } },
    }), { status: 200 });
  }) as typeof fetch;
  const run = (event: string, cwd: string) => handleClaudeCodeJudgmentHook({
    hook_event_name: event, session_id: 's1', prompt_id: 'p1', cwd,
    ...(event === 'UserPromptSubmit' ? { prompt: 'hi' } : {}),
    ...(event === 'PostToolUse' ? { tool_name: 'Bash', tool_input: {}, tool_response: {} } : {}),
    ...(event === 'Stop' ? { last_assistant_message: 'answer' } : {}),
  }, { env: { HOME: home }, fetch: fetchImpl, accessToken: async () => 'person-jwt', registrationId: REG, configPath });
  const events = () => sent.map((request) => request.body.hook_event_name);
  return { home, folder, other, repo, configPath, sent, run, events };
}

describe('allow_non_git: a turn outside git', () => {
  it('is sent from its first event to Stop with the configured project and no repository', async () => {
    const t = await setup({ allow_non_git: true, project_code: 'sample-project' });
    expect(await t.run('UserPromptSubmit', t.folder)).toEqual({
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'turn_ref: fixture' },
    });
    await t.run('PostToolUse', join(t.folder, 'src'));
    await t.run('Stop', t.folder);
    expect(t.events()).toEqual(['UserPromptSubmit', 'PostToolUse', 'Stop']);
    for (const { headers } of t.sent) {
      expect(headers['x-brainbase-project-code']).toBe('sample-project');
      expect(headers).not.toHaveProperty('x-brainbase-repository');
    }
  });

  it('leaves the project to the Host without project_code, and says so when the Host cannot decide', async () => {
    const t = await setup({ allow_non_git: true }, 'judgment_project_unresolved');
    const output = await t.run('UserPromptSubmit', t.folder);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].headers).not.toHaveProperty('x-brainbase-project-code');
    expect(t.sent[0].headers).not.toHaveProperty('x-brainbase-repository');
    expect(String(output.systemMessage)).toContain('judgment_project_unresolved');
  });

  it('does not continue in another folder, a parent folder or a git repository', async () => {
    const t = await setup();
    await t.run('UserPromptSubmit', t.folder);
    for (const cwd of [t.other, t.home, t.repo]) {
      expect(await t.run('PostToolUse', cwd)).toEqual({});
      expect(String((await t.run('Stop', cwd)).systemMessage)).toContain('judgment_turn_repository_changed');
    }
    expect(t.events()).toEqual(['UserPromptSubmit']);
  });

  it('takes a link to the folder for the folder itself', async () => {
    const t = await setup();
    const link = join(t.home, 'link');
    await symlink(t.folder, link);
    await t.run('UserPromptSubmit', link);
    await t.run('Stop', t.folder);
    expect(t.events()).toEqual(['UserPromptSubmit', 'Stop']);
  });

  it('stops when the setting is taken away mid-turn', async () => {
    const t = await setup();
    await t.run('UserPromptSubmit', t.folder);
    await writeFile(t.configPath, configText({}));
    expect(String((await t.run('Stop', t.folder)).systemMessage)).toContain('judgment_turn_repository_unaudited');
    expect(t.events()).toEqual(['UserPromptSubmit']);
  });

  it.each([
    ['omitted', {}],
    ['false', { allow_non_git: false }],
    ['not a boolean', { allow_non_git: 'true' }],
    ['limited to listed repositories', { allow_non_git: true, repositories: ['github.com/acme/app'] }],
    ['limited to no repository', { allow_non_git: true, repositories: [] }],
  ])('sends nothing when the setting is %s', async (_name, overrides) => {
    const t = await setup(overrides);
    expect(await t.run('UserPromptSubmit', t.folder)).toEqual({});
    expect(await t.run('Stop', t.folder)).toEqual({});
    expect(t.sent).toEqual([]);
  });

  it('sends nothing for a folder that cannot be resolved', async () => {
    const t = await setup();
    expect(await t.run('UserPromptSubmit', join(t.home, 'gone'))).toEqual({});
    expect(t.sent).toEqual([]);
  });
});

describe('allow_non_git: git repositories are handled as before', () => {
  it.each([[true], [undefined]])('sends the repository of the checkout (allow_non_git: %s)', async (allow) => {
    const t = await setup(allow ? { allow_non_git: true } : {});
    await t.run('UserPromptSubmit', t.repo);
    expect(await t.run('PostToolUse', t.folder)).toEqual({});
    expect(String((await t.run('Stop', t.folder)).systemMessage)).toContain('judgment_turn_repository_changed');
    await t.run('Stop', t.repo);
    expect(t.events()).toEqual(['UserPromptSubmit', 'Stop']);
    for (const { headers } of t.sent) expect(headers['x-brainbase-repository']).toBe('github.com/acme/app');
  });

  it('names the folder only outside git', async () => {
    const t = await setup();
    expect(resolveRepositoryScope(t.repo, { HOME: t.home })).not.toHaveProperty('directory');
    expect(resolveRepositoryScope(t.folder, { HOME: t.home })).toEqual({
      inGit: false, repository: null, checkout: null, directory: await realpath(t.folder),
    });
    expect(parseClaudeCodeHookConfig(configText({}))).not.toHaveProperty('allow_non_git');
  });
});
