import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';

export type JudgmentRuntimeEnvironment = Readonly<Record<string, string | undefined>>;

export type JudgmentAutonomyMode = 'off' | 'canary' | 'on';

/**
 * The resolver adapter binding accepted by the Host. The adapter identity is
 * supplied by the Host configuration and is never inferred from a receipt.
 */
export interface JudgmentHostBinding {
  adapter_id: string;
  adapter_version: string;
  status: 'managed';
  enforcement_level: 'host_contract';
}

export const DEFAULT_JUDGMENT_HOST_BINDING: JudgmentHostBinding = Object.freeze({
  adapter_id: 'brainbase-local',
  adapter_version: '1',
  status: 'managed',
  enforcement_level: 'host_contract'
});

export type JudgmentJournalRootSource =
  | 'explicit'
  | 'env_journal_dir'
  | 'explicit_data_dir'
  | 'env_personal_os_dir'
  | 'default_personal_os_dir';

export interface JudgmentJournalRootResolution {
  readonly journalRoot: string;
  readonly source: JudgmentJournalRootSource;
}

export interface ResolveJudgmentJournalRootOptions {
  readonly journalRoot?: string;
  readonly dataDir?: string;
}

export interface JudgmentRuntimeCoreConfigOptions {
  readonly runtimeConfig?: JudgmentRuntimeCoreConfig;
  readonly journalRoot?: string;
  readonly dataDir?: string;
  readonly projectCode?: string;
  readonly transcriptRootCandidates?: readonly string[];
  readonly expectedHostBinding?: JudgmentHostBinding;

}

/**
 * Single immutable runtime configuration resolved once at a Host/CLI/MCP entrypoint
 * and passed down via DI so lower-level judgment functions never independently fall
 * back to `process.env` or divergent default paths.
 */
export interface JudgmentRuntimeCoreConfig {
  readonly journalRoot: string;
  readonly journalRootSource: JudgmentJournalRootSource;
  readonly projectCode: string | undefined;
  readonly transcriptRootCandidates: readonly string[];
  readonly expectedHostBinding: JudgmentHostBinding;

}

function nonEmptyPath(value: string | undefined): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function nonEmptyTrimmed(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/**
 * Resolves the `<personal-os>/judgment-journal` root from an explicit `dataDir`,
 * `env.BRAINBASE_PERSONAL_OS_DIR`, or the default `~/.brainbase/personal-os` path.
 *
 * Preserves the legacy `path.resolve(value)` contract without trimming:
 * - trailing spaces in `dataDir` or `BRAINBASE_PERSONAL_OS_DIR` are kept intact
 * - an explicit empty string (`""`) resolves against `process.cwd()` rather than
 *   falling back to `~/.brainbase/personal-os`
 */
export function resolvePersonalOsJournalRootWithSource(
  env: JudgmentRuntimeEnvironment = process.env,
  dataDir?: string
): JudgmentJournalRootResolution {
  if (dataDir !== undefined) {
    return Object.freeze({
      journalRoot: join(resolve(dataDir), 'judgment-journal'),
      source: 'explicit_data_dir'
    });
  }
  if (env.BRAINBASE_PERSONAL_OS_DIR !== undefined) {
    return Object.freeze({
      journalRoot: join(resolve(env.BRAINBASE_PERSONAL_OS_DIR), 'judgment-journal'),
      source: 'env_personal_os_dir'
    });
  }
  return Object.freeze({
    journalRoot: join(resolve(join(homedir(), '.brainbase', 'personal-os')), 'judgment-journal'),
    source: 'default_personal_os_dir'
  });
}

/**
 * Resolves the canonical judgment journal root along with diagnostic source metadata.
 *
 * Precedence:
 * 1. Explicit `options.journalRoot` (non-empty string, preserved without trimming)
 * 2. `env.BRAINBASE_JUDGMENT_JOURNAL_DIR` (non-empty string, preserved without trimming)
 * 3. Explicit `options.dataDir` (`<dataDir>/judgment-journal`)
 * 4. `env.BRAINBASE_PERSONAL_OS_DIR` (`<personalOs>/judgment-journal`)
 * 5. Default `~/.brainbase/personal-os/judgment-journal`
 */
export function resolveJudgmentJournalRootWithSource(
  env: JudgmentRuntimeEnvironment = process.env,
  options: ResolveJudgmentJournalRootOptions = {}
): JudgmentJournalRootResolution {
  const explicitJournal = nonEmptyPath(options.journalRoot);
  if (explicitJournal !== undefined) {
    return Object.freeze({ journalRoot: resolve(explicitJournal), source: 'explicit' });
  }
  const envJournal = nonEmptyPath(env.BRAINBASE_JUDGMENT_JOURNAL_DIR);
  if (envJournal !== undefined) {
    return Object.freeze({ journalRoot: resolve(envJournal), source: 'env_journal_dir' });
  }
  return resolvePersonalOsJournalRootWithSource(env, options.dataDir);
}

/**
 * Single source of truth for the judgment journal root shared by `judgment-host.ts`,
 * `cli.ts`, `judgment-value-proof-review.ts`, and external callers.
 */
export function resolveJudgmentJournalRoot(
  env: JudgmentRuntimeEnvironment = process.env,
  options: ResolveJudgmentJournalRootOptions = {}
): string {
  return resolveJudgmentJournalRootWithSource(env, options).journalRoot;
}

/**
 * Validates that a journal root resolution holds a normalized absolute path and,
 * when `requireExplicit` is true, refuses silent fallback to the implicit default home path.
 * Trailing spaces on valid absolute paths are preserved without trimming.
 */
export function assertExplicitOrResolvedJournalRoot(
  resolution: JudgmentJournalRootResolution | Pick<JudgmentRuntimeCoreConfig, 'journalRoot' | 'journalRootSource'>,
  options: { readonly requireExplicit?: boolean } = {}
): JudgmentJournalRootResolution {
  const source: JudgmentJournalRootSource = 'source' in resolution
    ? resolution.source
    : resolution.journalRootSource;
  const journalRoot = resolution.journalRoot;
  if (typeof journalRoot !== 'string' || journalRoot.trim().length === 0 || !isAbsolute(journalRoot)) {
    throw new Error('judgment_journal_root_invalid');
  }
  if (options.requireExplicit && source === 'default_personal_os_dir') {
    throw new Error('judgment_journal_root_not_explicit');
  }
  return Object.freeze({ journalRoot: resolve(journalRoot), source });
}

export function normalizeExpectedHostBinding(
  value: JudgmentHostBinding | undefined
): JudgmentHostBinding {
  const candidate = value === undefined ? DEFAULT_JUDGMENT_HOST_BINDING : record(value);
  if (!candidate
    || typeof candidate.adapter_id !== 'string'
    || candidate.adapter_id.trim().length === 0
    || typeof candidate.adapter_version !== 'string'
    || candidate.adapter_version.trim().length === 0
    || candidate.status !== 'managed'
    || candidate.enforcement_level !== 'host_contract') {
    throw new Error('judgment_host_binding_config_invalid');
  }
  return Object.freeze({
    adapter_id: candidate.adapter_id,
    adapter_version: candidate.adapter_version,
    status: 'managed',
    enforcement_level: 'host_contract'
  });
}

export function resolveTranscriptRootCandidates(
  env: JudgmentRuntimeEnvironment = process.env,
  explicitCandidates?: readonly string[]
): readonly string[] {
  if (explicitCandidates !== undefined) {
    return Object.freeze(
      [...new Set(explicitCandidates.map((value) => value.trim()).filter(Boolean))]
    );
  }
  const configured = (env.BRAINBASE_JUDGMENT_TRANSCRIPT_ROOTS ?? '')
    .split(delimiter)
    .map((value) => value.trim())
    .filter(Boolean);
  const defaultCodexHome = join(homedir(), '.codex');
  const defaultRoots = [...new Set([
    env.CODEX_HOME ? join(env.CODEX_HOME, 'sessions') : null,
    join(defaultCodexHome, 'sessions')
  ].filter((value): value is string => Boolean(value)))];
  return Object.freeze(configured.length > 0 ? configured : defaultRoots);
}

/**
 * Resolves the core runtime settings shared across all Judgment Host entrypoints
 * (`journalRoot`, `projectCode`, `transcriptRootCandidates`, `expectedHostBinding`)
 * without triggering validation for event-scoped features such as autonomy or
 * reasoning gate modes.
 */
export function resolveJudgmentCoreConfig(
  options: Pick<
    JudgmentRuntimeCoreConfigOptions,
    'runtimeConfig' | 'journalRoot' | 'dataDir' | 'projectCode' | 'transcriptRootCandidates' | 'expectedHostBinding'
  > = {},
  env: JudgmentRuntimeEnvironment = process.env
): JudgmentRuntimeCoreConfig {
  const base = options.runtimeConfig;
  const effectiveEnv: JudgmentRuntimeEnvironment = base ? {} : env;

  const journalResolution = nonEmptyPath(options.journalRoot) !== undefined || options.dataDir !== undefined
    ? resolveJudgmentJournalRootWithSource(effectiveEnv, {
      journalRoot: options.journalRoot,
      dataDir: options.dataDir
    })
    : base
      ? assertExplicitOrResolvedJournalRoot({
        journalRoot: resolve(base.journalRoot),
        source: base.journalRootSource
      })
      : resolveJudgmentJournalRootWithSource(effectiveEnv);

  const expectedHostBinding = normalizeExpectedHostBinding(
    options.expectedHostBinding !== undefined
      ? options.expectedHostBinding
      : base?.expectedHostBinding
  );

  const projectCode = options.projectCode !== undefined
    ? options.projectCode
    : base
      ? base.projectCode
      : effectiveEnv.BRAINBASE_JUDGMENT_PROJECT_CODE;

  const transcriptRootCandidates = resolveTranscriptRootCandidates(
    effectiveEnv,
    options.transcriptRootCandidates !== undefined
      ? options.transcriptRootCandidates
      : base?.transcriptRootCandidates
  );

  return Object.freeze({
    journalRoot: journalResolution.journalRoot,
    journalRootSource: journalResolution.source,
    projectCode,
    transcriptRootCandidates,
    expectedHostBinding
  });
}
