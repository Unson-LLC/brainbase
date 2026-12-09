import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const cli = new URL('../dist/cli.js', import.meta.url);
const dist = new URL('./', cli).href;
const dataUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;

const loader = dataUrl(`
  import { appendFileSync } from 'node:fs';

  export function load(url, context, nextLoad) {
    if (url.startsWith(${JSON.stringify(dist)})) {
      appendFileSync(process.env.BRAINBASE_CLI_TEST_MODULE_TRACE, url + '\\n');
    }
    return nextLoad(url, context);
  }
`);
const preload = dataUrl(`
  import { register } from 'node:module';
  register(${JSON.stringify(loader)});
`);

const hookModules = [
  'antigravity-judgment-hook.js',
  'claude-code-judgment-hook.js',
  'judgment-host.js',
];
const registrationId = 'a'.repeat(32);
const preToolUse = { hookEventName: 'PreToolUse', toolName: 'synthetic_noop_bench' };
const preToolUseWithConversation = { ...preToolUse, conversationId: 'synthetic-conversation' };
const unrelatedModules = [
  'ssot.js',
  'onboarding.js',
  'import-extract.js',
  'local-web-host.js',
  'portable-graph.js',
  'tools.js',
];

it.each([
  { command: 'judgment:antigravity-hook', registration: registrationId, payload: preToolUse, expected: [] },
  { command: 'judgment:antigravity-hook', registration: 'b'.repeat(32), payload: preToolUseWithConversation, expected: [] },
  { command: 'judgment:antigravity-hook', registration: registrationId, payload: preToolUseWithConversation, expected: hookModules.slice(0, 2) },
  { command: 'judgment:claude-code-hook', expected: [hookModules[1]] },
  { command: 'judgment:hook', expected: [hookModules[2]] },
  { command: '--help', expected: [] },
])('$command loads only the selected hook and its dependencies', ({ command, expected, registration, payload }) => {
  const home = mkdtempSync(join(tmpdir(), 'brainbase-cli-modules-'));
  try {
    const trace = join(home, 'modules.log');
    const args = ['--import', preload, fileURLToPath(cli), command];
    if (registration) {
      const config = join(home, 'hook.json');
      writeFileSync(config, JSON.stringify({
        schema_version: 'brainbase-antigravity-judgment-hook-v1',
        origin: 'http://127.0.0.1:1',
        login_server: 'http://127.0.0.1:1',
        registration: { id: registrationId, settings: join(home, 'hooks.json') },
      }));
      args.push('--config', config, '--registration', registration);
    }
    const result = spawnSync(process.execPath, args, {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        USERPROFILE: home,
        BRAINBASE_CLI_TEST_MODULE_TRACE: trace,
      },
      input: JSON.stringify(payload ?? {}),
      encoding: 'utf8',
      timeout: 5000,
    });

    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    if (payload) {
      expect(result.stdout).toBe('{"decision":"allow"}\n');
      expect(result.stderr).toBe('');
    }
    const modules = readFileSync(trace, 'utf8').trim().split('\n').map(url => url.slice(dist.length));
    expect(modules).toContain('cli.js');
    if (registration) expect(modules).toContain('antigravity-hook-entry.js');
    expect(modules.filter(module => hookModules.includes(module)).sort()).toEqual(expected);
    expect(modules.filter(module => unrelatedModules.includes(module))).toEqual([]);
    if (command === '--help') expect(modules).toEqual(['cli.js']);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
