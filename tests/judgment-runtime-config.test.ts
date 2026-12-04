import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertExplicitOrResolvedJournalRoot,
  DEFAULT_JUDGMENT_HOST_BINDING,
  JUDGMENT_AUTONOMY_MODES,
  normalizeExpectedHostBinding,
  resolveAutonomyConfig,
  resolveEffectiveReasoningGateMode,
  resolveJudgmentJournalRoot,
  resolveJudgmentJournalRootWithSource,
  resolveJudgmentRuntimeConfig,
  resolvePersonalOsJournalRootWithSource,
  resolveTranscriptRootCandidates,
  type JudgmentHostBinding,
  type JudgmentRuntimeConfig
} from '../src/judgment-runtime-config.js';
import {
  buildJudgmentRequest,
  COMPACT_FOUR_BLOCK_GATE_PROMPT_V3,
  processJudgmentHook,
  resolveLocalJudgment,
  runJudgmentHost
} from '../src/judgment-host.js';
import {
  defaultJudgmentJournalRoot,
  readJudgmentValueProofJournal
} from '../src/judgment-value-proof-review.js';
import { runCli } from '../src/cli.js';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'brainbase-runtime-config-'));
  dirs.push(dir);
  return dir;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function episodePath(journal: string, sessionId: string, turnId: string): string {
  return join(journal, sha256(sessionId), `${sha256(turnId)}.episode.json`);
}

function finalPath(journal: string, sessionId: string, turnId: string): string {
  return join(journal, sha256(sessionId), `${sha256(turnId)}.final.json`);
}

function capture(onStdout?: (chunk: string) => void) {
  let stdout = '';
  let stderr = '';
  return {
    io: {
      stdout: {
        write: (chunk: string) => {
          stdout += chunk;
          onStdout?.(chunk);
        }
      },
      stderr: { write: (chunk: string) => { stderr += chunk; } }
    },
    stdout: () => stdout,
    stderr: () => stderr
  };
}

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('JudgmentRuntimeConfig single source of truth', () => {
  describe('journalRoot precedence and Hook / defaultJudgmentJournalRoot parity', () => {
    it('follows explicit > BRAINBASE_JUDGMENT_JOURNAL_DIR > explicit dataDir > BRAINBASE_PERSONAL_OS_DIR > default', async () => {
      const root = await tempDir();
      const explicitJournal = join(root, 'explicit-journal');
      const envJournal = join(root, 'env-journal');
      const explicitDataDir = join(root, 'explicit-data');
      const envPersonalOs = join(root, 'env-personal-os');

      const fullEnv = {
        BRAINBASE_JUDGMENT_JOURNAL_DIR: envJournal,
        BRAINBASE_PERSONAL_OS_DIR: envPersonalOs
      };

      expect(resolveJudgmentJournalRootWithSource(fullEnv, {
        journalRoot: explicitJournal,
        dataDir: explicitDataDir
      })).toEqual({ journalRoot: resolve(explicitJournal), source: 'explicit' });

      expect(resolveJudgmentJournalRootWithSource(fullEnv, {
        dataDir: explicitDataDir
      })).toEqual({ journalRoot: resolve(envJournal), source: 'env_journal_dir' });

      expect(resolveJudgmentJournalRootWithSource(
        { BRAINBASE_PERSONAL_OS_DIR: envPersonalOs },
        { dataDir: explicitDataDir }
      )).toEqual({ journalRoot: join(resolve(explicitDataDir), 'judgment-journal'), source: 'explicit_data_dir' });

      expect(resolveJudgmentJournalRootWithSource(
        { BRAINBASE_PERSONAL_OS_DIR: envPersonalOs }
      )).toEqual({ journalRoot: join(resolve(envPersonalOs), 'judgment-journal'), source: 'env_personal_os_dir' });

      expect(resolveJudgmentJournalRootWithSource({})).toEqual({
        journalRoot: join(resolve(join(homedir(), '.brainbase', 'personal-os')), 'judgment-journal'),
        source: 'default_personal_os_dir'
      });
    });

    it('preserves defaultJudgmentJournalRoot backward compatibility while keeping Hook journalRoot resolution unified', async () => {
      const root = await tempDir();
      const envJournal = join(root, 'shared-journal');
      const envPersonalOs = join(root, 'shared-personal-os');
      const defaultPersonalOsJournal = join(resolve(join(homedir(), '.brainbase', 'personal-os')), 'judgment-journal');

      // 1. Hook-side resolveJudgmentJournalRoot / resolveJudgmentRuntimeConfig honors BRAINBASE_JUDGMENT_JOURNAL_DIR.
      const envWithJournal = { BRAINBASE_JUDGMENT_JOURNAL_DIR: envJournal };
      expect(resolveJudgmentRuntimeConfig({}, envWithJournal).journalRoot)
        .toBe(resolve(envJournal));
      expect(resolveJudgmentJournalRoot(envWithJournal))
        .toBe(resolve(envJournal));

      // 2. defaultJudgmentJournalRoot() with no arguments ignores BRAINBASE_JUDGMENT_JOURNAL_DIR
      //    and resolves `<BRAINBASE_PERSONAL_OS_DIR>/judgment-journal` (or default personal-os) just like develop.
      const envWithBoth = {
        BRAINBASE_PERSONAL_OS_DIR: envPersonalOs,
        BRAINBASE_JUDGMENT_JOURNAL_DIR: envJournal
      };
      expect(defaultJudgmentJournalRoot(undefined, envWithBoth))
        .toBe(join(resolve(envPersonalOs), 'judgment-journal'));
      expect(defaultJudgmentJournalRoot(undefined, envWithJournal))
        .toBe(defaultPersonalOsJournal);
      expect(defaultJudgmentJournalRoot(undefined, { BRAINBASE_PERSONAL_OS_DIR: envPersonalOs }))
        .toBe(join(resolve(envPersonalOs), 'judgment-journal'));
      expect(defaultJudgmentJournalRoot(undefined, {}))
        .toBe(defaultPersonalOsJournal);

      // 3. process.env backward compatibility when both BRAINBASE_PERSONAL_OS_DIR and BRAINBASE_JUDGMENT_JOURNAL_DIR are set.
      vi.stubEnv('BRAINBASE_PERSONAL_OS_DIR', envPersonalOs);
      vi.stubEnv('BRAINBASE_JUDGMENT_JOURNAL_DIR', envJournal);
      expect(defaultJudgmentJournalRoot())
        .toBe(join(resolve(envPersonalOs), 'judgment-journal'));
      expect(resolveJudgmentRuntimeConfig().journalRoot)
        .toBe(resolve(envJournal));

      // 3b. Explicit dataDir argument always resolves `<dataDir>/judgment-journal` even when BRAINBASE_JUDGMENT_JOURNAL_DIR is set.
      const explicitDataDir = join(root, 'explicit-data');
      expect(defaultJudgmentJournalRoot(explicitDataDir))
        .toBe(join(resolve(explicitDataDir), 'judgment-journal'));
      expect(defaultJudgmentJournalRoot(explicitDataDir, envWithBoth))
        .toBe(join(resolve(explicitDataDir), 'judgment-journal'));

      // 4. readJudgmentValueProofJournal preserves defaultJudgmentJournalRoot() when neither root, runtimeConfig, nor env is passed,
      //    while honoring explicit runtimeConfig.journalRoot and explicit env overrides.
      const defaultRead = await readJudgmentValueProofJournal();
      expect(defaultRead).toMatchObject({
        status: 'unavailable',
        root: join(resolve(envPersonalOs), 'judgment-journal'),
        reason: 'judgment_journal_not_found'
      });

      const envRead = await readJudgmentValueProofJournal({ env: envWithBoth });
      expect(envRead).toMatchObject({
        status: 'unavailable',
        root: resolve(envJournal),
        reason: 'judgment_journal_not_found'
      });

      const isolatedJournal = join(root, 'isolated-journal');
      const runtimeConfig = resolveJudgmentRuntimeConfig({ journalRoot: isolatedJournal }, {});
      const journalRead = await readJudgmentValueProofJournal({ runtimeConfig });
      expect(journalRead).toMatchObject({
        status: 'unavailable',
        root: resolve(isolatedJournal),
        reason: 'judgment_journal_not_found'
      });
    });

    it('validates journal root via assertExplicitOrResolvedJournalRoot while preserving trailing whitespace on absolute paths', async () => {
      const root = await tempDir();
      const explicit = resolveJudgmentJournalRootWithSource({}, { journalRoot: join(root, 'j') });
      expect(assertExplicitOrResolvedJournalRoot(explicit, { requireExplicit: true })).toEqual(explicit);

      const trailingJournal = resolveJudgmentJournalRootWithSource({}, { journalRoot: join(root, 'journal trailing ') });
      expect(trailingJournal).toEqual({
        journalRoot: resolve(join(root, 'journal trailing ')),
        source: 'explicit'
      });
      expect(assertExplicitOrResolvedJournalRoot(trailingJournal, { requireExplicit: true })).toEqual(trailingJournal);

      const implicitDefault = resolveJudgmentJournalRootWithSource({});
      expect(assertExplicitOrResolvedJournalRoot(implicitDefault)).toEqual(implicitDefault);
      expect(() => assertExplicitOrResolvedJournalRoot(implicitDefault, { requireExplicit: true }))
        .toThrow('judgment_journal_root_not_explicit');

      expect(() => assertExplicitOrResolvedJournalRoot({ journalRoot: 'relative/path', source: 'explicit' }))
        .toThrow('judgment_journal_root_invalid');
      expect(() => assertExplicitOrResolvedJournalRoot({ journalRoot: '   ', source: 'explicit' }))
        .toThrow('judgment_journal_root_invalid');
      expect(() => assertExplicitOrResolvedJournalRoot({ journalRoot: '', source: 'explicit' }))
        .toThrow('judgment_journal_root_invalid');
    });
  });

  describe('legacy BRAINBASE_PERSONAL_OS_DIR compatibility (trailing whitespace, explicit empty string, unset)', () => {
    it('preserves trailing whitespace in BRAINBASE_PERSONAL_OS_DIR across review, Host, Hook CLI, and web:serve entrypoints', async () => {
      const root = await tempDir();
      const personalWithTrailingSpace = join(root, 'personal with trailing space ');
      const trimmedPersonal = join(root, 'personal with trailing space');
      const expectedJournal = join(resolve(personalWithTrailingSpace), 'judgment-journal');
      const trimmedJournal = join(resolve(trimmedPersonal), 'judgment-journal');
      await mkdir(expectedJournal, { recursive: true });

      vi.stubEnv('BRAINBASE_PERSONAL_OS_DIR', personalWithTrailingSpace);
      vi.stubEnv('BRAINBASE_JUDGMENT_JOURNAL_DIR', undefined);

      // Path resolution APIs preserve trailing space without trimming.
      expect(defaultJudgmentJournalRoot()).toBe(expectedJournal);
      expect(defaultJudgmentJournalRoot(undefined, { BRAINBASE_PERSONAL_OS_DIR: personalWithTrailingSpace }))
        .toBe(expectedJournal);
      expect(resolvePersonalOsJournalRootWithSource({ BRAINBASE_PERSONAL_OS_DIR: personalWithTrailingSpace })).toEqual({
        journalRoot: expectedJournal,
        source: 'env_personal_os_dir'
      });
      expect(resolveJudgmentJournalRootWithSource({
        BRAINBASE_PERSONAL_OS_DIR: personalWithTrailingSpace,
        BRAINBASE_JUDGMENT_JOURNAL_DIR: ''
      })).toEqual({
        journalRoot: expectedJournal,
        source: 'env_personal_os_dir'
      });

      // readJudgmentValueProofJournal finds the existing journal under the trailing-space path across all call forms.
      const readDefault = await readJudgmentValueProofJournal();
      expect(readDefault).toMatchObject({ status: 'available', root: expectedJournal });

      const readWithEnv = await readJudgmentValueProofJournal({
        env: { BRAINBASE_PERSONAL_OS_DIR: personalWithTrailingSpace }
      });
      expect(readWithEnv).toMatchObject({ status: 'available', root: expectedJournal });

      const runtimeConfig = resolveJudgmentRuntimeConfig({}, { BRAINBASE_PERSONAL_OS_DIR: personalWithTrailingSpace });
      expect(runtimeConfig.journalRoot).toBe(expectedJournal);
      const readWithConfig = await readJudgmentValueProofJournal({ runtimeConfig });
      expect(readWithConfig).toMatchObject({ status: 'available', root: expectedJournal });

      // Judgment Host and CLI judgment:hook read/write episodes in the trailing-space journal, never the trimmed path.
      const hostOut = await runJudgmentHost({
        prompt: '設計案を確認して',
        session_id: 'trailing-space-host-session',
        turn_id: 'turn-1',
        cwd: root
      }, { env: { BRAINBASE_PERSONAL_OS_DIR: personalWithTrailingSpace } });
      expect(hostOut.continue).toBe(true);
      await expect(access(episodePath(expectedJournal, 'trailing-space-host-session', 'turn-1'))).resolves.toBeUndefined();
      await expect(access(trimmedJournal)).rejects.toThrow();

      const hookCapture = capture();
      const hookExit = await runCli(['judgment:hook'], {
        ...hookCapture.io,
        stdin: Readable.from([JSON.stringify({
          hook_event_name: 'UserPromptSubmit',
          prompt: '設計案を確認して',
          session_id: 'trailing-space-cli-session',
          turn_id: 'turn-1',
          cwd: root
        })])
      });
      expect(hookExit).toBe(0);
      expect(JSON.parse(hookCapture.stdout()).continue).toBe(true);
      await expect(access(episodePath(expectedJournal, 'trailing-space-cli-session', 'turn-1'))).resolves.toBeUndefined();
      await expect(access(trimmedJournal)).rejects.toThrow();

      // web:serve resolves the exact trailing-space journal path.
      const controller = new AbortController();
      const webCapture = capture((chunk) => {
        if (chunk.includes('終了: Ctrl+C')) controller.abort();
      });
      const webExit = await runCli(['web:serve', '--port', '0'], {
        ...webCapture.io,
        signal: controller.signal
      });
      expect(webExit).toBe(0);
      expect(webCapture.stdout()).toContain(`判断journal: ${expectedJournal}`);
    });

    it('resolves explicit empty string BRAINBASE_PERSONAL_OS_DIR against process.cwd() across all entrypoints in an isolated cwd', async () => {
      const root = await tempDir();
      const isolatedCwd = await realpath(root);
      const expectedJournal = join(isolatedCwd, 'judgment-journal');
      await mkdir(expectedJournal, { recursive: true });

      vi.spyOn(process, 'cwd').mockReturnValue(isolatedCwd);
      vi.stubEnv('BRAINBASE_PERSONAL_OS_DIR', '');
      vi.stubEnv('BRAINBASE_JUDGMENT_JOURNAL_DIR', undefined);

      expect(defaultJudgmentJournalRoot()).toBe(expectedJournal);
      expect(defaultJudgmentJournalRoot(undefined, { BRAINBASE_PERSONAL_OS_DIR: '' })).toBe(expectedJournal);
      expect(resolveJudgmentJournalRootWithSource({ BRAINBASE_PERSONAL_OS_DIR: '' })).toEqual({
        journalRoot: expectedJournal,
        source: 'env_personal_os_dir'
      });

      const readDefault = await readJudgmentValueProofJournal();
      expect(readDefault).toMatchObject({ status: 'available', root: expectedJournal });

      const readWithEnv = await readJudgmentValueProofJournal({
        env: { BRAINBASE_PERSONAL_OS_DIR: '' }
      });
      expect(readWithEnv).toMatchObject({ status: 'available', root: expectedJournal });

      // Host and CLI judgment:hook write into `<isolatedCwd>/judgment-journal`, not `~/.brainbase/personal-os`.
      const hostOut = await runJudgmentHost({
        prompt: '設計案を確認して',
        session_id: 'empty-personal-os-host-session',
        turn_id: 'turn-1',
        cwd: isolatedCwd
      }, { env: { BRAINBASE_PERSONAL_OS_DIR: '' } });
      expect(hostOut.continue).toBe(true);
      await expect(access(episodePath(expectedJournal, 'empty-personal-os-host-session', 'turn-1'))).resolves.toBeUndefined();

      const hookCapture = capture();
      const hookExit = await runCli(['judgment:hook'], {
        ...hookCapture.io,
        stdin: Readable.from([JSON.stringify({
          hook_event_name: 'UserPromptSubmit',
          prompt: '設計案を確認して',
          session_id: 'empty-personal-os-cli-session',
          turn_id: 'turn-1',
          cwd: isolatedCwd
        })])
      });
      expect(hookExit).toBe(0);
      expect(JSON.parse(hookCapture.stdout()).continue).toBe(true);
      await expect(access(episodePath(expectedJournal, 'empty-personal-os-cli-session', 'turn-1'))).resolves.toBeUndefined();

      const controller = new AbortController();
      const webCapture = capture((chunk) => {
        if (chunk.includes('終了: Ctrl+C')) controller.abort();
      });
      const webExit = await runCli(['web:serve', '--port', '0'], {
        ...webCapture.io,
        signal: controller.signal
      });
      expect(webExit).toBe(0);
      expect(webCapture.stdout()).toContain(`判断journal: ${expectedJournal}`);
    });

    it('falls back to ~/.brainbase/personal-os/judgment-journal only when BRAINBASE_PERSONAL_OS_DIR is unset (pure path check)', () => {
      const expectedDefault = join(resolve(join(homedir(), '.brainbase', 'personal-os')), 'judgment-journal');

      expect(defaultJudgmentJournalRoot(undefined, {})).toBe(expectedDefault);
      expect(resolvePersonalOsJournalRootWithSource({})).toEqual({
        journalRoot: expectedDefault,
        source: 'default_personal_os_dir'
      });
      expect(resolveJudgmentJournalRootWithSource({})).toEqual({
        journalRoot: expectedDefault,
        source: 'default_personal_os_dir'
      });
    });

    it('preserves trailing whitespace in explicit BRAINBASE_JUDGMENT_JOURNAL_DIR across Host and runtimeConfig DI', async () => {
      const root = await tempDir();
      const trailingJournal = join(root, 'explicit journal ');
      const trimmedJournal = join(root, 'explicit journal');

      const config = resolveJudgmentRuntimeConfig({}, { BRAINBASE_JUDGMENT_JOURNAL_DIR: trailingJournal });
      expect(config.journalRoot).toBe(resolve(trailingJournal));
      expect(config.journalRootSource).toBe('env_journal_dir');

      const started = await processJudgmentHook({
        hook_event_name: 'UserPromptSubmit',
        prompt: '設計案を確認して',
        session_id: 'trailing-journal-di-session',
        turn_id: 'turn-1',
        cwd: root
      }, { runtimeConfig: config });
      expect('continue' in started && started.continue).toBe(true);
      await expect(access(episodePath(resolve(trailingJournal), 'trailing-journal-di-session', 'turn-1'))).resolves.toBeUndefined();
      await expect(access(trimmedJournal)).rejects.toThrow();
    });

    it('preserves fail-closed web:serve and review:serve startup when BRAINBASE_JUDGMENT_JOURNAL_DIR is explicitly empty or blank', async () => {
      const root = await tempDir();
      const personalDir = join(root, 'personal');
      await mkdir(join(personalDir, 'judgment-journal'), { recursive: true });
      vi.stubEnv('BRAINBASE_PERSONAL_OS_DIR', personalDir);

      for (const blankValue of ['', '   ']) {
        vi.stubEnv('BRAINBASE_JUDGMENT_JOURNAL_DIR', blankValue);
        for (const command of ['web:serve', 'review:serve'] as const) {
          const out = capture();
          const exitCode = await runCli([command, '--port', '0'], out.io);
          expect(exitCode).toBe(1);
          expect(out.stderr()).toContain('root is required');
        }
      }
    });

    it('preserves relative journal root in web:serve and review:serve startup output and /api/local/status', async () => {
      const root = await tempDir();
      const personalDir = join(root, 'personal');
      await mkdir(join(personalDir, 'judgment-journal'), { recursive: true });
      vi.stubEnv('BRAINBASE_PERSONAL_OS_DIR', personalDir);

      for (const mode of ['flag', 'env'] as const) {
        for (const command of ['web:serve', 'review:serve'] as const) {
          vi.stubEnv('BRAINBASE_JUDGMENT_JOURNAL_DIR', mode === 'env' ? 'relative-journal' : undefined);
          const args = mode === 'flag'
            ? [command, '--port', '0', '--journal', 'relative-journal']
            : [command, '--port', '0'];
          const controller = new AbortController();
          let statusJournalRoot: string | null = null;
          let probe: Promise<void> | null = null;
          const out = capture((chunk) => {
            if (!chunk.includes('終了: Ctrl+C') || probe) return;
            const originMatch = /Brainbase: (http:\/\/127\.0\.0\.1:\d+)\//u.exec(out.stdout());
            probe = (async () => {
              try {
                if (originMatch) {
                  const res = await fetch(`${originMatch[1]}/api/local/status`);
                  const body = await res.json() as { journal_root?: string };
                  statusJournalRoot = body.journal_root ?? null;
                }
              } finally {
                controller.abort();
              }
            })();
          });
          const exitCode = await runCli(args, { ...out.io, signal: controller.signal });
          if (probe) await probe;
          expect(exitCode).toBe(0);
          expect(out.stdout()).toContain('判断journal: relative-journal\n');
          expect(statusJournalRoot).toBe('relative-journal');
        }
      }
    });
  });

  describe('autonomyMode, reasoningGateMode, hostBinding, transcriptRoots, and fail-fast validation', () => {
    it('resolves and freezes all settings into an immutable config', async () => {
      const root = await tempDir();
      const config = resolveJudgmentRuntimeConfig({}, {
        BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'journal'),
        BRAINBASE_JUDGMENT_PROJECT_CODE: 'brainbase',
        BRAINBASE_JUDGMENT_TRANSCRIPT_ROOTS: `${join(root, 't1')}:${join(root, 't2')}`,
        BRAINBASE_JUDGMENT_AUTONOMY_MODE: 'canary',
        BRAINBASE_JUDGMENT_AUTONOMY_CANARY_PROJECTS: 'brainbase, unson-core, brainbase',
        BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'compact_4block_v2',
        BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS: 'brainbase, pilot'
      });

      expect(JUDGMENT_AUTONOMY_MODES).toEqual(['off', 'canary', 'on']);
      expect(config).toEqual({
        journalRoot: resolve(join(root, 'journal')),
        journalRootSource: 'env_journal_dir',
        projectCode: 'brainbase',
        transcriptRootCandidates: [join(root, 't1'), join(root, 't2')],
        expectedHostBinding: DEFAULT_JUDGMENT_HOST_BINDING,
        autonomyMode: 'canary',
        autonomyCanaryProjects: ['brainbase', 'unson-core'],
        reasoningGateMode: 'compact_4block_v3',
        reasoningGateCanaryProjects: ['brainbase', 'pilot']
      });

      expect(Object.isFrozen(config)).toBe(true);
      expect(Object.isFrozen(config.expectedHostBinding)).toBe(true);
      expect(Object.isFrozen(config.transcriptRootCandidates)).toBe(true);
      expect(Object.isFrozen(config.autonomyCanaryProjects)).toBe(true);
      expect(Object.isFrozen(config.reasoningGateCanaryProjects)).toBe(true);

      expect(resolveEffectiveReasoningGateMode(config, 'brainbase')).toBe('compact_4block_v3');
      expect(resolveEffectiveReasoningGateMode(config, 'other-project')).toBe('off');
      expect(resolveEffectiveReasoningGateMode(config, undefined)).toBe('off');
    });

    it('fails fast on invalid config in resolveJudgmentRuntimeConfig and enforces event-scoped validation boundaries', async () => {
      const root = await tempDir();
      const resolver = vi.fn();

      expect(() => resolveAutonomyConfig({}, { BRAINBASE_JUDGMENT_AUTONOMY_MODE: 'bogus' }))
        .toThrow('judgment_autonomy_mode_invalid');
      expect(() => resolveAutonomyConfig({}, { BRAINBASE_JUDGMENT_AUTONOMY_MODE: 'canary' }))
        .toThrow('judgment_autonomy_canary_project_missing');
      expect(() => resolveJudgmentRuntimeConfig({}, { BRAINBASE_JUDGMENT_AUTONOMY_MODE: 'bogus' }))
        .toThrow('judgment_autonomy_mode_invalid');
      expect(() => resolveJudgmentRuntimeConfig({}, { BRAINBASE_JUDGMENT_AUTONOMY_MODE: 'canary' }))
        .toThrow('judgment_autonomy_canary_project_missing');
      expect(() => resolveJudgmentRuntimeConfig({}, { BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'unknown' }))
        .toThrow('judgment_reasoning_gate_mode_invalid');
      expect(() => normalizeExpectedHostBinding({ adapter_id: '' } as JudgmentHostBinding))
        .toThrow('judgment_host_binding_config_invalid');

      // UserPromptSubmit fails fast on invalid reasoningGateMode before acquiring locks or invoking resolver.
      await expect(runJudgmentHost({
        prompt: '設計案を確認して',
        session_id: 'fail-fast-rg',
        turn_id: 'turn-1',
        cwd: root
      }, {
        env: {
          BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'journal'),
          BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'bogus'
        },
        resolver
      })).rejects.toThrow('judgment_reasoning_gate_mode_invalid');

      expect(resolver).not.toHaveBeenCalled();

      // Autonomy is Stop-only: UserPromptSubmit succeeds even if autonomy env is incomplete,
      // and Stop validates autonomy on the active episode.
      const journal = join(root, 'autonomy-boundary-journal');
      const canaryEnvWithoutProjects = {
        BRAINBASE_JUDGMENT_JOURNAL_DIR: journal,
        BRAINBASE_JUDGMENT_AUTONOMY_MODE: 'canary'
      };
      const started = await runJudgmentHost({
        prompt: '設計案を確認して',
        session_id: 'autonomy-boundary-session',
        turn_id: 'turn-1',
        cwd: root
      }, { env: canaryEnvWithoutProjects });
      expect(started.continue).toBe(true);

      await expect(processJudgmentHook({
        hook_event_name: 'Stop',
        session_id: 'autonomy-boundary-session',
        turn_id: 'turn-1',
        cwd: root,
        last_assistant_message: 'テストを実行しますか？'
      }, { env: canaryEnvWithoutProjects })).rejects.toThrow('judgment_autonomy_canary_project_missing');
    });

    it('resolves CODEX_HOME fallback for transcriptRootCandidates when BRAINBASE_JUDGMENT_TRANSCRIPT_ROOTS is unset', () => {
      const candidates = resolveTranscriptRootCandidates({ CODEX_HOME: '/custom/codex' });
      expect(candidates[0]).toBe(join('/custom/codex', 'sessions'));
      expect(candidates).toContain(join(homedir(), '.codex', 'sessions'));
    });
  });

  describe('runtimeConfig DI prevents lower-level fallback drift from process.env', () => {
    it('isolates journalRoot, projectCode, transcriptRoots, autonomyMode, and reasoningGateMode from conflicting process.env', async () => {
      const root = await tempDir();
      const injectedJournal = join(root, 'injected-journal');
      const pollutedJournal = join(root, 'polluted-env-journal');
      const injectedTranscriptDir = join(root, 'injected-transcripts');
      const pollutedTranscriptDir = join(root, 'polluted-transcripts');
      await mkdir(injectedTranscriptDir, { recursive: true });
      await mkdir(pollutedTranscriptDir, { recursive: true });

      const sessionId = 'di-isolation-session';
      const transcriptFile = join(injectedTranscriptDir, 'session.jsonl');
      await writeFile(transcriptFile, [
        JSON.stringify({ type: 'session_meta', payload: { id: sessionId } }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            turn_id: 'turn-0',
            content: 'APIの設計を実装して'
          }
        })
      ].join('\n') + '\n', 'utf8');

      // Construct immutable runtimeConfig from clean inputs before process.env is polluted.
      const runtimeConfig: JudgmentRuntimeConfig = resolveJudgmentRuntimeConfig({
        journalRoot: injectedJournal,
        projectCode: 'injected-project',
        transcriptRootCandidates: [injectedTranscriptDir],
        autonomyMode: 'off',
        reasoningGateMode: 'compact_4block_v3',
        reasoningGateCanaryProjects: ['injected-project']
      }, {});

      // Pollute process.env with conflicting values for every judgment setting.
      vi.stubEnv('BRAINBASE_JUDGMENT_JOURNAL_DIR', pollutedJournal);
      vi.stubEnv('BRAINBASE_PERSONAL_OS_DIR', join(root, 'polluted-os'));
      vi.stubEnv('BRAINBASE_JUDGMENT_PROJECT_CODE', 'polluted-project');
      vi.stubEnv('BRAINBASE_JUDGMENT_TRANSCRIPT_ROOTS', pollutedTranscriptDir);
      vi.stubEnv('BRAINBASE_JUDGMENT_AUTONOMY_MODE', 'on');
      vi.stubEnv('BRAINBASE_JUDGMENT_REASONING_GATE_MODE', 'off');
      vi.stubEnv('BRAINBASE_JUDGMENT_REASONING_GATE_PROJECTS', 'polluted-project');

      // 1. buildJudgmentRequest respects injected runtimeConfig (not polluted process.env).
      const builtRequest = buildJudgmentRequest({
        prompt: '続けて',
        session_id: sessionId,
        turn_id: 'turn-1',
        transcript_path: transcriptFile,
        cwd: root
      }, { runtimeConfig });
      expect(builtRequest.project_code).toBe('injected-project');
      expect(builtRequest.conversation_context.completeness).toBe('complete');
      expect(builtRequest.conversation_context.messages.some((m) => m.text === 'APIの設計を実装して')).toBe(true);

      // 2. Full Hook lifecycle respects injected runtimeConfig even without passing `env`.
      const started = await processJudgmentHook({
        hook_event_name: 'UserPromptSubmit',
        prompt: '続けて',
        session_id: sessionId,
        turn_id: 'turn-1',
        transcript_path: transcriptFile,
        cwd: root
      }, { runtimeConfig });
      if (!('hookSpecificOutput' in started)) throw new Error('expected UserPromptSubmit output');

      expect(started.receipt.project_code).toBe('injected-project');
      expect(started.hookSpecificOutput.additionalContext).toContain(COMPACT_FOUR_BLOCK_GATE_PROMPT_V3);

      // Episode must exist in injectedJournal and NOT in pollutedJournal.
      await expect(access(episodePath(injectedJournal, sessionId, 'turn-1'))).resolves.toBeUndefined();
      await expect(access(pollutedJournal)).rejects.toThrow();

      // Stop must respect runtimeConfig.autonomyMode='off' (not polluted 'on') even for a routine question.
      const ownerLine = started.hookSpecificOutput.additionalContext
        .split('\n')
        .find((line) => line.startsWith('🧠')) ?? '';
      const finalized = await processJudgmentHook({
        hook_event_name: 'Stop',
        session_id: sessionId,
        turn_id: 'turn-1',
        cwd: root,
        last_assistant_message: [
          ownerLine,
          '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓',
          'テストを実行しますか？'
        ].join('\n')
      }, { runtimeConfig });
      expect(finalized).toMatchObject({ completion_status: 'complete', owner_audit_complete: true });
      await expect(access(finalPath(injectedJournal, sessionId, 'turn-1'))).resolves.toBeUndefined();
      await expect(access(pollutedJournal)).rejects.toThrow();
    });

    it('lets options.runtimeConfig beat options.env while allowing explicit field overrides on top of runtimeConfig', async () => {
      const root = await tempDir();
      const baseJournal = join(root, 'base-journal');
      const overrideJournal = join(root, 'override-journal');
      const envJournal = join(root, 'env-journal');

      const baseConfig = resolveJudgmentRuntimeConfig({
        journalRoot: baseJournal,
        projectCode: 'base-proj',
        reasoningGateMode: 'compact_4block_v3'
      }, {});

      const fromBase = resolveJudgmentRuntimeConfig(
        { runtimeConfig: baseConfig },
        {
          BRAINBASE_JUDGMENT_JOURNAL_DIR: envJournal,
          BRAINBASE_JUDGMENT_PROJECT_CODE: 'env-proj',
          BRAINBASE_JUDGMENT_REASONING_GATE_MODE: 'off'
        }
      );
      expect(fromBase.journalRoot).toBe(resolve(baseJournal));
      expect(fromBase.projectCode).toBe('base-proj');
      expect(fromBase.reasoningGateMode).toBe('compact_4block_v3');

      const withExplicitOverride = resolveJudgmentRuntimeConfig(
        {
          runtimeConfig: baseConfig,
          journalRoot: overrideJournal,
          reasoningGateMode: 'off'
        },
        { BRAINBASE_JUDGMENT_JOURNAL_DIR: envJournal }
      );
      expect(withExplicitOverride.journalRoot).toBe(resolve(overrideJournal));
      expect(withExplicitOverride.journalRootSource).toBe('explicit');
      expect(withExplicitOverride.projectCode).toBe('base-proj');
      expect(withExplicitOverride.reasoningGateMode).toBe('off');
    });
  });

  describe('episode_digest and receipt_digest backward compatibility', () => {
    it('produces byte-for-byte identical receipt, episode_digest, final_digest, and additionalContext between env and runtimeConfig', async () => {
      const rootA = await tempDir();
      const rootB = await tempDir();
      const journalA = join(rootA, 'journal');
      const journalB = join(rootB, 'journal');
      const sharedCwd = join(rootA, 'workspace');
      await mkdir(sharedCwd, { recursive: true });

      const fixedDate = new Date('2026-11-24T00:00:00.000Z');
      vi.useFakeTimers();
      vi.setSystemTime(fixedDate);

      const resolver = async (request: Parameters<typeof resolveLocalJudgment>[0]) =>
        resolveLocalJudgment(request, { now: () => fixedDate, id: () => 'fixed-resolution-id' });

      const startPayload = {
        hook_event_name: 'UserPromptSubmit',
        prompt: '設計案AとBのトレードオフを検討して',
        session_id: 'digest-parity-session',
        turn_id: 'turn-1',
        cwd: sharedCwd
      };

      const envOptions = {
        env: {
          BRAINBASE_JUDGMENT_JOURNAL_DIR: journalA,
          BRAINBASE_JUDGMENT_PROJECT_CODE: 'brainbase'
        },
        resolver
      };
      const runtimeConfig = resolveJudgmentRuntimeConfig({
        journalRoot: journalB,
        projectCode: 'brainbase'
      }, {});
      const diOptions = { runtimeConfig, resolver };

      const startA = await runJudgmentHost(startPayload, envOptions);
      const startB = await runJudgmentHost(startPayload, diOptions);

      expect(startB.receipt).toEqual(startA.receipt);
      expect(startB.hookSpecificOutput.additionalContext).toBe(startA.hookSpecificOutput.additionalContext);

      const episodeA = JSON.parse(await readFile(episodePath(journalA, startPayload.session_id, startPayload.turn_id), 'utf8'));
      const episodeB = JSON.parse(await readFile(episodePath(journalB, startPayload.session_id, startPayload.turn_id), 'utf8'));

      expect(episodeB.initial_receipt_digest).toBe(episodeA.initial_receipt_digest);
      expect(episodeB.adoption.receipt_digest).toBe(episodeA.adoption.receipt_digest);
      expect(episodeB.episode_digest).toBe(episodeA.episode_digest);
      expect(episodeB).toEqual(episodeA);

      const ownerLine = startA.hookSpecificOutput.additionalContext
        .split('\n')
        .find((line) => line.startsWith('🧠')) ?? '';
      const stopPayload = {
        hook_event_name: 'Stop',
        session_id: startPayload.session_id,
        turn_id: startPayload.turn_id,
        cwd: sharedCwd,
        last_assistant_message: [
          ownerLine,
          '📚 Brainbase未参照: 必須参照なし・実呼び出し0回 ✓',
          '検討結果です。'
        ].join('\n')
      };

      const finalA = await processJudgmentHook(stopPayload, envOptions);
      const finalB = await processJudgmentHook(stopPayload, diOptions);
      expect(finalB).toEqual(finalA);

      const persistedFinalA = JSON.parse(await readFile(finalPath(journalA, startPayload.session_id, startPayload.turn_id), 'utf8'));
      const persistedFinalB = JSON.parse(await readFile(finalPath(journalB, startPayload.session_id, startPayload.turn_id), 'utf8'));
      expect(persistedFinalB.final_digest).toBe(persistedFinalA.final_digest);
      expect(persistedFinalB).toEqual(persistedFinalA);
    });
  });

  describe('CLI integration with JudgmentRuntimeConfig', () => {
    it('resolves runtimeConfig once in judgment:hook and honors BRAINBASE_JUDGMENT_JOURNAL_DIR', async () => {
      const root = await tempDir();
      const journal = join(root, 'cli-journal');
      vi.stubEnv('BRAINBASE_JUDGMENT_JOURNAL_DIR', journal);
      vi.stubEnv('BRAINBASE_JUDGMENT_PROJECT_CODE', 'brainbase');

      const out = capture();
      const payload = JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        prompt: '設計案を確認して',
        session_id: 'cli-runtime-config-session',
        turn_id: 'turn-1',
        cwd: root
      });
      const exitCode = await runCli(['judgment:hook'], {
        ...out.io,
        stdin: Readable.from([payload])
      });

      expect(exitCode).toBe(0);
      const result = JSON.parse(out.stdout());
      expect(result.continue).toBe(true);
      expect(result.receipt.project_code).toBe('brainbase');
      await expect(access(episodePath(journal, 'cli-runtime-config-session', 'turn-1'))).resolves.toBeUndefined();
    });

    it('returns {} on PostToolUse with empty journal even when BRAINBASE_JUDGMENT_AUTONOMY_MODE=canary has no canary projects', async () => {
      const root = await tempDir();
      const emptyJournal = join(root, 'empty-journal');
      const postToolUsePayload = JSON.stringify({
        hook_event_name: 'PostToolUse',
        session_id: 'post-tool-canary-session',
        turn_id: 'turn-1',
        tool_use_id: 'tool-read-1',
        tool_name: 'Read'
      });

      vi.stubEnv('BRAINBASE_JUDGMENT_JOURNAL_DIR', emptyJournal);
      vi.stubEnv('BRAINBASE_JUDGMENT_AUTONOMY_MODE', 'canary');
      vi.stubEnv('BRAINBASE_JUDGMENT_AUTONOMY_CANARY_PROJECTS', '');

      const canaryOut = capture();
      const canaryExit = await runCli(['judgment:hook'], {
        ...canaryOut.io,
        stdin: Readable.from([postToolUsePayload])
      });
      expect(canaryExit).toBe(0);
      expect(canaryOut.stdout()).toBe('{}\n');

      // Control: mode=off produces the exact same {} stdout.
      vi.stubEnv('BRAINBASE_JUDGMENT_AUTONOMY_MODE', 'off');
      const offOut = capture();
      const offExit = await runCli(['judgment:hook'], {
        ...offOut.io,
        stdin: Readable.from([postToolUsePayload])
      });
      expect(offExit).toBe(0);
      expect(offOut.stdout()).toBe('{}\n');

      // Non-target / unknown hook events also remain {} without failing on autonomy env.
      vi.stubEnv('BRAINBASE_JUDGMENT_AUTONOMY_MODE', 'canary');
      const unknownOut = capture();
      const unknownExit = await runCli(['judgment:hook'], {
        ...unknownOut.io,
        stdin: Readable.from([JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1' })])
      });
      expect(unknownExit).toBe(0);
      expect(unknownOut.stdout()).toBe('{}\n');

      // Explicit CLI flag --autonomy-mode canary without --autonomy-project still blocks loudly, matching develop.
      const flagOut = capture();
      const flagExit = await runCli(['judgment:hook', '--autonomy-mode', 'canary'], {
        ...flagOut.io,
        stdin: Readable.from([postToolUsePayload])
      });
      expect(flagExit).toBe(0);
      expect(JSON.parse(flagOut.stdout())).toEqual({
        continue: false,
        suppressOutput: false,
        stopReason: 'Brainbase Judgment Host failed before the turn (judgment_autonomy_canary_project_missing).'
      });
    });
  });
});
