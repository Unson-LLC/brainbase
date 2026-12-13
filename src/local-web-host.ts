import { randomBytes } from 'node:crypto';
import { lstat, readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCompanyOsObjectives } from './company-os-objectives.js';
import { foundationCatalogOrEmpty, foundationKey } from './foundation-catalog.js';
import {
  createFoundationHttpRouter,
  createObjectiveFoundationRoute,
  FOUNDATION_HTTP_PREFIX,
  FOUNDATION_OBJECTIVE_ROUTE_PREFIX,
  type FoundationHttpRoute,
  type ObjectiveDefinitionBuilder
} from './foundation-http.js';
import {
  createFoundationRevisionStore,
  FoundationStoreError,
  type FoundationRevisionStore,
  type FoundationStoreContext
} from './foundation-store.js';
import { createGraphWebHttpHandler } from './graph-web-http.js';
import { createJudgmentHistoryHttpHandler, JUDGMENT_HISTORY_HTTP_PREFIX } from './judgment-history-http.js';
import {
  createJudgmentHistoryReader,
  createLocalJudgmentHistoryFeedbackWriter,
  createLocalJudgmentHistorySource
} from './judgment-history.js';
import type { JudgmentHistoryEntrypoint } from './judgment-history.js';
import { defaultJudgmentJournalRoot, JudgmentValueProofJournalCache } from './judgment-value-proof-review.js';
import { createMeetingMinutesHttpHandler } from './meeting-minutes-http.js';
import {
  createPersonalMemoryHttpHandler,
  createPersonalMemoryJudgmentIndex,
  readLocalPersonalMemories
} from './personal-memory.js';
import { createMeetingMinutesLineageHttpHandler } from './meeting-minutes-lineage-http.js';
import {
  createMeetingMinutesLineageCorrectionHook,
  type MeetingMinutesLineageCorrectionHook,
} from './meeting-minutes-lineage-lifecycle.js';
import type {
  MinutesLineageAccess,
  MinutesLineageActor,
  MinutesLineageStore,
} from './meeting-minutes-lineage.js';
import { createMeetingMinutesStore, type MeetingMinutesDetail, type MeetingMinutesStore, type MinutesVersionRecord } from './meeting-minutes.js';
import type { NativeMeetingMinutesVersionRecord } from './meeting-minutes-lineage-adapters.js';
import {
  createFilesystemMeetingMinutesAdapter,
  type FilesystemMeetingMinutesAdapterOptions,
} from './meeting-minutes-storage.js';
import {
  MeetingMinutesStorageController,
  type MeetingMinutesExternalSourceRegistry,
} from './meeting-minutes-storage-controller.js';
import { createMeetingMinutesStorageHttpHandler } from './meeting-minutes-storage-http.js';
import { nodeRequestToFetch, writeFetchResponse } from './local-web-fetch-bridge.js';
import {
  assertSameOrigin,
  isLoopbackHost,
  LOCAL_WEB_CONTENT_SECURITY_POLICY,
  LocalWebHttpError,
  readJsonObjectBody,
  requestUrl,
  tokenMatches,
  writeHttpError,
  writeJson
} from './local-web-security.js';
import type {
  FoundationRevision,
  FoundationType,
  ObjectiveDefinition,
  VariableDefinition
} from './ontology-foundation.js';
import { resolveDataDir } from './paths.js';
import { loadPersonalOs, readPersonalOsSidecar } from './ssot.js';
import type { FoundationCatalogRecord, PersonalOs } from './types.js';
import { createValueProofReviewHttpHandler, VALUE_PROOF_REVIEW_TOKEN_HEADER } from './value-proof-review-http.js';
import {
  createWorldModelStore,
  WORLD_MODEL_EVIDENCE_SIDECAR,
  WorldModelStoreError,
  type WorldModelObservationInput,
  type WorldModelRecordStore,
  type WorldModelStoreContext
} from './world-model.js';

/**
 * General local single-owner Web host (`brainbase web:serve`).
 *
 * One loopback server carries every local screen.  The host owns the
 * protections, the trusted principal and the static allowlist; each screen's
 * server side is a `LocalWebModule`. Public screens live in
 * `defaultLocalWebModules()` and `LOCAL_WEB_SCREENS`; private products register
 * a `LocalWebExtension` without copying either one.
 */
export const LOCAL_WEB_HOST_VERSION = 'local-web-host.v1' as const;
/** One per-launch token guards every write on this host, including value-proof feedback. */
export const LOCAL_WEB_TOKEN_HEADER = VALUE_PROOF_REVIEW_TOKEN_HEADER;
export const LOCAL_WEB_DEFAULT_PORT = 31080;
/** Onboarding registers the owner as `self`; a graph without an owner id uses the same principal. */
export const LOCAL_WEB_DEFAULT_OWNER_ID = 'self';
export const LOCAL_WEB_STATUS_PATH = '/api/local/status';
export const LOCAL_WEB_ONBOARDING_STATUS_PATH = '/api/onboarding/status';
export const LOCAL_WEB_WORLD_MODEL_PREFIX = '/api/world-model';
export const LOCAL_WEB_GRAPH_PREFIX = '/api/graph';
export const LOCAL_WEB_MEETING_MINUTES_PREFIX = '/api/meeting-minutes';
export const LOCAL_WEB_JUDGMENT_HISTORY_PREFIX = JUDGMENT_HISTORY_HTTP_PREFIX;
/**
 * An Objective is a few KB of text and criteria.  64 KiB leaves room for long
 * Japanese text (about 20k characters) while keeping a loopback request that
 * holds the SSOT lock far below the Fetch router's 1 MiB default.
 */
export const LOCAL_WEB_FOUNDATION_BODY_LIMIT_BYTES = 64 * 1024;
export const LOCAL_WEB_PROVENANCE_SOURCE_ID = 'brainbase-local-web';

const CANONICAL_FILES = ['graph.json', 'relationships.json', 'personal-kg.jsonl', 'decisions.jsonl'] as const;
const BASE_UI_FILES = ['brainbase-tokens.css', 'local-web-shell.js', 'local-web-shell.css', 'onboarding-checklist.js', 'onboarding-checklist.css', 'workspace-kit.js', 'workspace-kit.css', 'native-scrollbars.js', 'native-scrollbars.css', 'area-nav.js', 'area-nav.css'] as const;
const CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8'
});

export type LocalGraphStatus = 'ready' | 'migration_required' | 'not_initialized' | 'unreadable';

export interface LocalGraphState {
  readonly status: LocalGraphStatus;
  readonly format: 'v1' | 'v2' | null;
  /** Trusted principal for Foundation/World Model access. Never read from the browser. */
  readonly ownerId: string | null;
  readonly message?: string;
}

export interface LocalWebModuleContext {
  readonly dataDir: string;
  readonly journalRoot: string;
  /** Home directory used for read-only MCP/skill presence checks. Defaults to `os.homedir()`. */
  readonly homeDir?: string;
  /** Explicit source label for this host's configured owner journal. */
  readonly judgmentHistoryEntrypoint?: JudgmentHistoryEntrypoint;
  readonly token: string;
  readonly now: () => Date;
  /** The host's one listing cache for the judgment journal, shared by every screen that reads it. */
  readonly journalCache: JudgmentValueProofJournalCache;
  /** The one host-owned native meeting-minutes service shared by modules/extensions. */
  readonly meetingMinutesStore: MeetingMinutesStore;
  /** Explicitly configured storage runtime. Native minutes remain the default. */
  readonly meetingMinutesStorage?: LocalWebMeetingMinutesStorageRuntime;
  /** Explicitly configured lineage runtime. No lineage provider is guessed. */
  readonly meetingMinutesLineage?: LocalWebMeetingMinutesLineageRuntime;
}

export interface LocalWebMeetingMinutesStorageRuntime {
  readonly defaultExternal?: Readonly<{ provider: string; locator: string }>;
  readonly controller: MeetingMinutesStorageController;
}

export interface LocalWebMeetingMinutesLineageRuntime {
  readonly store: MinutesLineageStore;
  /** Host-owned actor. Browser actor fields are never used as authority. */
  readonly actor: MinutesLineageActor;
  readonly correctionHook: MeetingMinutesLineageCorrectionHook;
  readonly correctionReason: string;
  readonly candidateDefaults?: Readonly<Record<string, unknown>>;
}

/**
 * Server side of one screen.  The host has already rejected a non-loopback
 * Host and every non-GET request without the launch token and same origin
 * before `handle` runs.  `handle` returns false for a path it does not own.
 */
export interface LocalWebModule {
  readonly id: string;
  /** Packaged `ui/` file names the screen loads.  Only listed files are served. */
  readonly uiFiles: readonly string[];
  handle(request: IncomingMessage, response: ServerResponse): Promise<boolean>;
}

/** Private products add one screen and one namespaced API without changing OSS routes. */
export interface LocalWebExtension {
  /** Lowercase URL segment, unique among extensions. */
  readonly id: string;
  /** Packaged directory containing only the files listed in uiFiles. */
  readonly uiDir: string;
  readonly uiFiles: readonly string[];
  /** ES module exporting a `screen` compatible with createLocalWebShell. */
  readonly screenEntry: string;
  /** `first` lists the screen before the public screens and opens it when no screen is named. Defaults to `last`. */
  readonly navPosition?: 'first' | 'last';
  createModule(context: LocalWebModuleContext): LocalWebModule;
}

export interface LocalWebHostOptions {
  /** Personal OS data directory. Defaults to `BRAINBASE_PERSONAL_OS_DIR` or `~/.brainbase/personal-os`. */
  readonly dataDir?: string;
  /** Home directory used for read-only MCP/skill presence checks. Defaults to `os.homedir()`. */
  readonly homeDir?: string;
  /** Judgment journal root. Defaults to the journal inside the data directory. */
  readonly journalRoot?: string;
  /** Source label for the owner journal; defaults to the Codex local host. */
  readonly judgmentHistoryEntrypoint?: JudgmentHistoryEntrypoint;
  readonly token?: string;
  /** Directory containing the packaged `ui/` files. */
  readonly uiDir?: string;
  readonly now?: () => Date;
  /** Optional composition seam for organization adapters and lineage. */
  readonly meetingMinutesStore?: MeetingMinutesStore;
  /**
   * Enables the storage controller only when a host supplies an explicit
   * filesystem root and authorization policy. Browser input never supplies
   * either value.
   */
  readonly meetingMinutesStorage?: LocalWebMeetingMinutesStorageOptions;
  /** Enables lineage only with an organization supplied, real provider store. */
  readonly meetingMinutesLineage?: LocalWebMeetingMinutesLineageOptions;
  readonly extensions?: readonly LocalWebExtension[];
}

export interface LocalWebMeetingMinutesStorageOptions {
  readonly filesystem: Pick<FilesystemMeetingMinutesAdapterOptions, 'root' | 'authorize' | 'provider' | 'max_bytes'>;
  readonly externalRegistry?: MeetingMinutesExternalSourceRegistry;
  /** Optional host-selected external source used by the shared UI placement selector. */
  readonly defaultExternal?: Readonly<{ provider: string; locator: string }>;
}

export interface LocalWebMeetingMinutesLineageOptions {
  /** The actual provider-backed ledger shared by the host. */
  readonly store: MinutesLineageStore;
  /** Optional host-selected actor; defaults to the local single-owner actor. */
  readonly actor?: MinutesLineageActor;
  /** Optional hook seam for organizations; default writes to the supplied store. */
  readonly correctionHook?: MeetingMinutesLineageCorrectionHook;
  readonly correctionReason?: string;
  /** Non-authoritative UI defaults for the candidate form. */
  readonly candidateDefaults?: Readonly<Record<string, unknown>>;
}

/** One organization term that names a field value, e.g. project.kind = product → プロダクト. */
export interface GraphVocabularyTerm {
  readonly id: string;
  readonly field: string;
  readonly value: string;
  readonly label: string;
  readonly definition: string | null;
}

export interface LocalWebHost {
  readonly server: Server;
  readonly token: string;
  readonly dataDir: string;
  readonly journalRoot: string;
}

/** True only for a write that carries the launch token from this origin. */
export function isTrustedLocalWrite(request: IncomingMessage, token: string): boolean {
  try {
    assertSameOrigin(request);
  } catch {
    return false;
  }
  return tokenMatches(token, request.headers[LOCAL_WEB_TOKEN_HEADER]);
}

function rejectUntrustedWrite(request: IncomingMessage, token: string): LocalWebHttpError | null {
  try {
    assertSameOrigin(request);
  } catch (error) {
    return error instanceof LocalWebHttpError ? error : new LocalWebHttpError(403, 'cross_origin_rejected', 'Origin is not allowed');
  }
  if (!tokenMatches(token, request.headers[LOCAL_WEB_TOKEN_HEADER])) {
    return new LocalWebHttpError(403, 'web_token_required', 'A valid launch token is required');
  }
  return null;
}

/** Reads the Graph format and owner without creating or migrating anything. */
export async function readLocalGraphState(dataDir: string): Promise<LocalGraphState> {
  const present: string[] = [];
  for (const file of CANONICAL_FILES) {
    try {
      await stat(join(dataDir, file));
      present.push(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        return { status: 'unreadable', format: null, ownerId: null, message: errorMessage(error) };
      }
    }
  }
  if (present.length === 0) return { status: 'not_initialized', format: null, ownerId: null };
  let os: PersonalOs;
  try {
    os = await loadPersonalOs(dataDir);
  } catch (error) {
    return { status: 'unreadable', format: null, ownerId: null, message: errorMessage(error) };
  }
  if (os.graph.version === 1) return { status: 'migration_required', format: 'v1', ownerId: null };
  const ownerId = os.graph.owner?.id;
  return {
    status: 'ready',
    format: 'v2',
    ownerId: typeof ownerId === 'string' && ownerId.trim() ? ownerId : LOCAL_WEB_DEFAULT_OWNER_ID
  };
}

function shellArg(value: string): string {
  return /^[A-Za-z0-9_./:@%+=,-]+$/u.test(value) ? value : JSON.stringify(value);
}

function graphCommands(state: LocalGraphState, dataDir: string): string[] {
  const dir = shellArg(dataDir);
  if (state.status === 'migration_required') {
    // The CLI refuses a write without the digest of a fresh preview.
    return [
      `brainbase ontology:migrate --dir ${dir}`,
      `brainbase ontology:migrate --dir ${dir} --write --expected-input-digest <1行目で表示されたinputDigest>`
    ];
  }
  if (state.status === 'not_initialized') return [`brainbase onboard:init --dir ${dir}`];
  return [];
}

function writeGraphUnavailable(response: ServerResponse, state: LocalGraphState, dataDir: string): void {
  const code = state.status === 'migration_required' ? 'graph_migration_required'
    : state.status === 'not_initialized' ? 'personal_os_not_initialized'
      : 'personal_os_unreadable';
  const message = state.status === 'migration_required'
    ? 'Graph v1 must be migrated to v2 before objectives and the world model can be read or saved. This host never migrates automatically.'
    : state.status === 'not_initialized'
      ? 'The personal OS data directory has not been initialized.'
      : state.message ?? 'The personal OS data could not be read.';
  writeJson(response, 503, { error: { code, message, commands: graphCommands(state, dataDir) } });
}

export function createLocalStatusModule(context: LocalWebModuleContext): LocalWebModule {
  return {
    id: 'local-status',
    uiFiles: [],
    async handle(request, response) {
      if (requestUrl(request).pathname !== LOCAL_WEB_STATUS_PATH) return false;
      if (request.method !== 'GET') {
        writeJson(response, 405, { error: { code: 'method_not_allowed', message: 'Use GET' } });
        return true;
      }
      const graph = await readLocalGraphState(context.dataDir);
      writeJson(response, 200, {
        version: LOCAL_WEB_HOST_VERSION,
        data_dir: context.dataDir,
        journal_root: context.journalRoot,
        graph: {
          status: graph.status,
          format: graph.format,
          ...(graph.message ? { message: graph.message } : {}),
          commands: graphCommands(graph, context.dataDir)
        }
      });
      return true;
    }
  };
}

export type OnboardingStepStatus = 'done' | 'waiting_for_user' | 'pending';
export type OnboardingStepActor = 'brainbase' | 'user';

export interface OnboardingChecklistStep {
  readonly id: string;
  readonly group: 'core' | 'operationalization';
  readonly title: string;
  readonly status: OnboardingStepStatus;
  readonly actor: OnboardingStepActor;
  readonly summary: string;
  readonly action?: string;
  readonly command?: string;
}

export interface LocalOnboardingStatusPayload {
  readonly version: typeof LOCAL_WEB_HOST_VERSION;
  readonly data_dir: string;
  readonly graph: {
    readonly status: LocalGraphStatus;
    readonly format: 'v1' | 'v2' | null;
    readonly message?: string;
    readonly commands: string[];
  };
  readonly ledger: {
    readonly status: 'ready' | 'not_found' | 'unreadable';
    readonly run_count: number;
    readonly latest_run: {
      readonly id: string;
      readonly state: string;
      readonly path: string;
      readonly value_target: string;
      readonly updated_at: string;
      readonly waiting_sources: number;
      readonly pending_candidates: number;
      readonly first_value_verdict: string | null;
    } | null;
    readonly error?: string;
  };
  readonly mcp: {
    readonly configured: boolean;
    readonly detected_targets: string[];
  };
  readonly skills: {
    readonly installed: boolean;
    readonly detected_targets: string[];
  };
  readonly steps: readonly OnboardingChecklistStep[];
}

const ONBOARDING_STAGE_ORDER = [
  'initialized',
  'source_ready',
  'candidates_ready',
  'promotion_reviewed',
  'first_value_ready',
  'first_value_answer_reviewed'
] as const;

function onboardingStageIndex(state: string | undefined): number {
  if (!state) return -1;
  return ONBOARDING_STAGE_ORDER.indexOf(state as typeof ONBOARDING_STAGE_ORDER[number]);
}

async function readConnectedOnboardingSummary(dataDir: string): Promise<LocalOnboardingStatusPayload['ledger']> {
  const ledgerPath = join(dataDir, 'runs', 'connected-onboarding.json');
  let raw: string;
  try {
    raw = await readFile(ledgerPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'not_found', run_count: 0, latest_run: null };
    }
    return { status: 'unreadable', run_count: 0, latest_run: null, error: errorMessage(error) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { status: 'unreadable', run_count: 0, latest_run: null, error: errorMessage(error) };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { status: 'unreadable', run_count: 0, latest_run: null, error: 'ledger_not_an_object' };
  }
  const record = parsed as Record<string, unknown>;
  if (record.schemaVersion !== 'connected_onboarding.v1' || !Array.isArray(record.runs)) {
    return { status: 'unreadable', run_count: 0, latest_run: null, error: 'ledger_schema_invalid' };
  }
  const runs = record.runs.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object' && !Array.isArray(entry)));
  const latest = runs.length > 0 ? runs[runs.length - 1] : null;
  if (!latest) return { status: 'ready', run_count: 0, latest_run: null };
  const sources = Array.isArray(latest.sources) ? latest.sources : [];
  const waitingSources = sources.filter((source) => source && typeof source === 'object' && (source as Record<string, unknown>).status === 'waiting_for_authorization').length;
  const candidates = Array.isArray(latest.candidates) ? latest.candidates : [];
  const pendingCandidates = candidates.filter((candidate) => candidate && typeof candidate === 'object' && (candidate as Record<string, unknown>).reviewStatus === 'pending').length;
  const review = latest.firstValueReview && typeof latest.firstValueReview === 'object'
    ? (latest.firstValueReview as Record<string, unknown>)
    : null;
  return {
    status: 'ready',
    run_count: runs.length,
    latest_run: {
      id: typeof latest.id === 'string' ? latest.id : '',
      state: typeof latest.state === 'string' ? latest.state : '',
      path: typeof latest.path === 'string' ? latest.path : '',
      value_target: typeof latest.valueTarget === 'string' ? latest.valueTarget : '',
      updated_at: typeof latest.updatedAt === 'string' ? latest.updatedAt : '',
      waiting_sources: waitingSources,
      pending_candidates: pendingCandidates,
      first_value_verdict: typeof review?.verdict === 'string' ? review.verdict : null
    }
  };
}

async function detectMcpConfigPresence(homeDir: string): Promise<LocalOnboardingStatusPayload['mcp']> {
  const candidates: ReadonlyArray<{ target: string; path: string }> = [
    { target: 'codex', path: join(homeDir, '.codex', 'config.toml') },
    { target: 'claude', path: join(homeDir, '.claude.json') },
    { target: 'claude', path: join(homeDir, '.claude', 'settings.json') },
    { target: 'codecode', path: join(homeDir, '.codecode', 'mcp.json') }
  ];
  const detected = new Set<string>();
  for (const entry of candidates) {
    try {
      const content = await readFile(entry.path, 'utf8');
      if (/\bbrainbase\b/iu.test(content)) detected.add(entry.target);
    } catch {
      // Missing or unreadable config file is treated as not detected.
    }
  }
  return { configured: detected.size > 0, detected_targets: [...detected] };
}

async function detectSkillPresence(homeDir: string): Promise<LocalOnboardingStatusPayload['skills']> {
  const candidates: ReadonlyArray<{ target: string; path: string }> = [
    { target: 'codex', path: join(homeDir, '.agents', 'skills', 'brainbase-personal-onboarding', 'SKILL.md') },
    { target: 'claude', path: join(homeDir, '.claude', 'skills', 'brainbase-personal-onboarding', 'SKILL.md') }
  ];
  const detected = new Set<string>();
  for (const entry of candidates) {
    try {
      await stat(entry.path);
      detected.add(entry.target);
    } catch {
      // Missing skill file is treated as not installed.
    }
  }
  return { installed: detected.size > 0, detected_targets: [...detected] };
}

/** Read-only projection of local onboarding progress without writing or mutating any files. */
export async function readLocalOnboardingStatus(dataDir: string, homeDir = homedir()): Promise<LocalOnboardingStatusPayload> {
  const [graph, ledger, mcp, skills] = await Promise.all([
    readLocalGraphState(dataDir),
    readConnectedOnboardingSummary(dataDir),
    detectMcpConfigPresence(homeDir),
    detectSkillPresence(homeDir)
  ]);
  const dirArg = shellArg(dataDir);
  const run = ledger.latest_run;
  const stage = onboardingStageIndex(run?.state);
  const graphReady = graph.status === 'ready';

  const initStep: OnboardingChecklistStep = graphReady
    ? {
      id: 'init',
      group: 'core',
      title: 'Personal OS の初期化',
      status: 'done',
      actor: 'brainbase',
      summary: '正本ディレクトリと Graph v2 が利用可能です。'
    }
    : graph.status === 'migration_required'
      ? {
        id: 'init',
        group: 'core',
        title: 'Graph v1 から v2 への移行',
        status: 'waiting_for_user',
        actor: 'user',
        summary: '既存の Graph v1 データがあります。内容を確認してから移行してください。',
        action: 'ターミナルで移行プレビューを実行してください。',
        command: `brainbase ontology:migrate --dir ${dirArg}`
      }
      : {
        id: 'init',
        group: 'core',
        title: 'Personal OS の初期化',
        status: 'waiting_for_user',
        actor: 'brainbase',
        summary: '正本ファイルがまだ作成されていません。',
        action: 'ターミナルで初期化コマンドを実行してください。',
        command: `brainbase onboard:init --dir ${dirArg}`
      };

  const sourceStep: OnboardingChecklistStep = stage >= onboardingStageIndex('source_ready')
    ? {
      id: 'source',
      group: 'core',
      title: '参照元の準備と認可',
      status: 'done',
      actor: 'user',
      summary: '参照元が接続され、オンボーディングが開始されています。'
    }
    : run && (run.waiting_sources > 0 || run.state === 'initialized')
      ? {
        id: 'source',
        group: 'core',
        title: '参照元の準備と認可',
        status: 'waiting_for_user',
        actor: 'user',
        summary: run.waiting_sources > 0
          ? `認可待ちの参照元が ${run.waiting_sources} 件あります。`
          : '利用可能な参照元がまだ接続されていません。',
        action: '参照元を認可するか、ローカルのファイル・フォルダを指定して再開してください。',
        command: `brainbase onboard:start --target codex --dir ${dirArg}`
      }
      : graphReady
        ? {
          id: 'source',
          group: 'core',
          title: '参照元の準備と認可',
          status: 'waiting_for_user',
          actor: 'user',
          summary: '最初の文脈を取り込むためのオンボーディングを開始してください。',
          action: 'エージェントまたはターミナルでオンボーディングを開始してください。',
          command: `brainbase onboard:start --target codex --dir ${dirArg}`
        }
        : {
          id: 'source',
          group: 'core',
          title: '参照元の準備と認可',
          status: 'pending',
          actor: 'user',
          summary: 'Personal OS の初期化後に参照元を接続します。',
          command: `brainbase onboard:start --target codex --dir ${dirArg}`
        };

  const candidatesStep: OnboardingChecklistStep = stage >= onboardingStageIndex('promotion_reviewed')
    ? {
      id: 'candidates',
      group: 'core',
      title: '候補の抽出と承認',
      status: 'done',
      actor: 'user',
      summary: '抽出した候補のレビューと正本への昇格が完了しています。'
    }
    : run && run.state === 'candidates_ready'
      ? {
        id: 'candidates',
        group: 'core',
        title: '候補の抽出と承認',
        status: 'waiting_for_user',
        actor: 'user',
        summary: run.pending_candidates > 0
          ? `承認待ちの候補が ${run.pending_candidates} 件あります。`
          : '候補のレビューが完了していません。',
        action: 'エージェントで候補の内容を確認し、承認・修正・却下を行ってください。'
      }
      : {
        id: 'candidates',
        group: 'core',
        title: '候補の抽出と承認',
        status: 'pending',
        actor: 'user',
        summary: '参照元の接続後、最小文脈の候補を抽出して承認します。'
      };

  const mcpStep: OnboardingChecklistStep = mcp.configured
    ? {
      id: 'mcp_config',
      group: 'core',
      title: 'MCP 設定の反映とエージェント再起動',
      status: 'done',
      actor: 'user',
      summary: `MCP 設定を検出しました（${mcp.detected_targets.join(', ')}）。`
    }
    : graphReady
      ? {
        id: 'mcp_config',
        group: 'core',
        title: 'MCP 設定の反映とエージェント再起動',
        status: 'waiting_for_user',
        actor: 'user',
        summary: 'Codex / Claude Code などの MCP 設定に Brainbase が見つかりません。',
        action: '設定プレビューを確認し、反映後にエージェントを再起動してください。',
        command: `brainbase onboard:install --target codex --dir ${dirArg} --dry-run`
      }
      : {
        id: 'mcp_config',
        group: 'core',
        title: 'MCP 設定の反映とエージェント再起動',
        status: 'pending',
        actor: 'user',
        summary: '初期化後に MCP 設定をエージェントへ反映します。',
        command: `brainbase onboard:install --target codex --dir ${dirArg} --dry-run`
      };

  const firstValueDone = run?.state === 'first_value_answer_reviewed' && run.first_value_verdict === 'useful';
  const firstValueStep: OnboardingChecklistStep = firstValueDone
    ? {
      id: 'first_value',
      group: 'core',
      title: '実エージェントでの初回価値確認',
      status: 'done',
      actor: 'user',
      summary: '実エージェントの回答で初回価値が確認されました。'
    }
    : run && (run.state === 'first_value_ready' || run.first_value_verdict === 'not_useful')
      ? {
        id: 'first_value',
        group: 'core',
        title: '実エージェントでの初回価値確認',
        status: 'waiting_for_user',
        actor: 'user',
        summary: run.first_value_verdict === 'not_useful'
          ? '前回の回答は有用ではありませんでした。不足文脈を補って再確認してください。'
          : '初回回答の有用性レビュー待ちです。',
        action: '新しいエージェントセッションで実務の依頼を試し、役立ったかを評価してください。'
      }
      : {
        id: 'first_value',
        group: 'core',
        title: '実エージェントでの初回価値確認',
        status: 'pending',
        actor: 'user',
        summary: 'MCP 設定後、実エージェントで resolve_entity / get_context / search を使った回答を確認します。'
      };

  const skillsStep: OnboardingChecklistStep = skills.installed
    ? {
      id: 'public_skills',
      group: 'operationalization',
      title: '公開スキルの配置',
      status: 'done',
      actor: 'brainbase',
      summary: `公開スキルを検出しました（${skills.detected_targets.join(', ')}）。`
    }
    : {
      id: 'public_skills',
      group: 'operationalization',
      title: '公開スキルの配置',
      status: 'pending',
      actor: 'brainbase',
      summary: 'オンボーディングや日次ルーティン用の公開スキルはまだ配置されていません。',
      action: 'プレビューを確認し、必要に応じて配置してください。',
      command: 'brainbase onboard:skills --target codex'
    };

  const verificationStep: OnboardingChecklistStep = graphReady && mcp.configured && firstValueDone
    ? {
      id: 'verification',
      group: 'operationalization',
      title: '接続と動作の最終確認',
      status: 'done',
      actor: 'brainbase',
      summary: 'Graph・MCP 設定・初回価値確認がすべて揃っています。'
    }
    : {
      id: 'verification',
      group: 'operationalization',
      title: '接続と動作の最終確認',
      status: 'pending',
      actor: 'brainbase',
      summary: 'すべての設定が終わったら doctor と「接続して確認」で診断します。',
      action: 'doctor コマンドを実行し、下の「接続して確認」で再読込してください。',
      command: `brainbase doctor --dir ${dirArg}`
    };

  return {
    version: LOCAL_WEB_HOST_VERSION,
    data_dir: dataDir,
    graph: {
      status: graph.status,
      format: graph.format,
      ...(graph.message ? { message: graph.message } : {}),
      commands: graphCommands(graph, dataDir)
    },
    ledger,
    mcp,
    skills,
    steps: [
      initStep,
      sourceStep,
      candidatesStep,
      mcpStep,
      firstValueStep,
      skillsStep,
      verificationStep
    ]
  };
}

export function createOnboardingStatusModule(context: LocalWebModuleContext): LocalWebModule {
  return {
    id: 'onboarding-status',
    uiFiles: [],
    async handle(request, response) {
      if (requestUrl(request).pathname !== LOCAL_WEB_ONBOARDING_STATUS_PATH) return false;
      if (request.method !== 'GET') {
        writeJson(response, 405, { error: { code: 'method_not_allowed', message: 'Use GET' } });
        return true;
      }
      const payload = await readLocalOnboardingStatus(context.dataDir, context.homeDir ?? homedir());
      writeJson(response, 200, payload);
      return true;
    }
  };
}

/** Common normal judgment history projection over the configured owner journal. */
export function createJudgmentHistoryModule(context: LocalWebModuleContext): LocalWebModule {
  const source = createLocalJudgmentHistorySource({
    root: context.journalRoot,
    entrypoint: context.judgmentHistoryEntrypoint ?? 'codex'
  });
  const reader = createJudgmentHistoryReader({
    source,
    now: context.now
  });
  const writeFeedback = createLocalJudgmentHistoryFeedbackWriter({
    root: context.journalRoot,
    reader,
    now: context.now
  });
  return {
    id: 'judgment-history',
    uiFiles: [],
    handle: createJudgmentHistoryHttpHandler({
      reader,
      basePath: LOCAL_WEB_JUDGMENT_HISTORY_PREFIX,
      writeFeedback,
      assertWriteAllowed(request) {
        if (isTrustedLocalWrite(request, context.token)) return;
        throw rejectUntrustedWrite(request, context.token)
          ?? new LocalWebHttpError(403, 'web_token_required', 'A valid launch token is required');
      }
    })
  };
}

export function createValueProofModule(context: LocalWebModuleContext): LocalWebModule {
  const handler = createValueProofReviewHttpHandler({
    journalRoot: context.journalRoot,
    dataDir: context.dataDir,
    token: context.token,
    now: context.now,
    journalCache: context.journalCache
  });
  return {
    id: 'value-proofs',
    // The history screen is the local shell's current entry point.  Keep the
    // legacy assets listed as well: the old public UI export remains a
    // supported compatibility route for downstream consumers.
    uiFiles: ['judgment-history.js', 'judgment-history.css', 'value-proof-review.js', 'value-proof-review.css'],
    handle: handler
  };
}

/** Native meeting minutes use the host's authenticated local single-owner principal. */
export function createMeetingMinutesModule(context: LocalWebModuleContext): LocalWebModule {
  const lineage = context.meetingMinutesLineage;
  const afterSave = lineage
    ? async ({ before, after, context: saveContext }: {
      readonly before: MeetingMinutesDetail;
      readonly after: MeetingMinutesDetail;
      readonly context: { readonly principal_id: string };
    }) => {
      const pair = savedLineageVersionPair(before, after);
      if (!pair) return undefined;
      return lineage.correctionHook.onVersionSaved({
        previousVersion: pair.previousVersion,
        replacementVersion: pair.replacementVersion,
        access: { principal: saveContext.principal_id } satisfies MinutesLineageAccess,
        actor: lineage.actor,
        reason: lineage.correctionReason,
      });
    }
    : undefined;
  const handler = context.meetingMinutesStorage
    ? createMeetingMinutesStorageHttpHandler({
      store: context.meetingMinutesStore,
      controller: context.meetingMinutesStorage.controller,
      basePath: LOCAL_WEB_MEETING_MINUTES_PREFIX,
      resolveContext: () => ({ principal_id: LOCAL_WEB_DEFAULT_OWNER_ID }),
      ...(afterSave ? { afterSave } : {}),
    })
    : createMeetingMinutesHttpHandler({
      store: context.meetingMinutesStore,
      basePath: LOCAL_WEB_MEETING_MINUTES_PREFIX,
      resolveContext: () => ({ principal_id: LOCAL_WEB_DEFAULT_OWNER_ID }),
      ...(afterSave ? { afterSave } : {}),
    });
  const lineageHandler = lineage
    ? createMeetingMinutesLineageHttpHandler({
      store: lineage.store,
      basePath: '/api/meeting-minutes-lineage',
      resolveAccess: () => ({ principal: LOCAL_WEB_DEFAULT_OWNER_ID }),
      resolveActor: () => lineage.actor,
      assertWriteAllowed: (request) => {
        const rejected = rejectUntrustedWrite(request, context.token);
        if (rejected) throw rejected;
      },
    })
    : undefined;
  return {
    id: 'meeting-minutes',
    uiFiles: [
      'meeting-minutes.js',
      'meeting-minutes.css',
      'meeting-minutes-storage.js',
      'meeting-minutes-storage.css',
      'meeting-minutes-lineage.js',
      'meeting-minutes-lineage.css',
      'meeting-minutes-lineage-http.js',
    ],
    async handle(request, response) {
      if (await handler(request, response)) return true;
      return lineageHandler ? lineageHandler(request, response) : false;
    }
  };
}

function savedLineageVersionPair(before: MeetingMinutesDetail, after: MeetingMinutesDetail): {
  readonly previousVersion: NativeMeetingMinutesVersionRecord;
  readonly replacementVersion: NativeMeetingMinutesVersionRecord;
} | undefined {
  for (const beforeDocument of before.minutes) {
    const afterDocument = after.minutes.find((candidate) => candidate.minutes_id === beforeDocument.minutes_id);
    if (!afterDocument || afterDocument.current_version_id === beforeDocument.current_version_id) continue;
    const previous = before.versions.find((candidate) => candidate.version_id === beforeDocument.current_version_id);
    const replacement = after.versions.find((candidate) => candidate.version_id === afterDocument.current_version_id);
    if (!previous || !replacement) continue;
    return {
      previousVersion: nativeLineageVersion(previous),
      replacementVersion: nativeLineageVersion(replacement),
    };
  }
  return undefined;
}

function nativeLineageVersion(version: MinutesVersionRecord): NativeMeetingMinutesVersionRecord {
  return {
    version_id: version.version_id,
    minutes_id: version.minutes_id,
    meeting_id: version.meeting_id,
    ...(version.predecessor_version_id ? { predecessor_version_id: version.predecessor_version_id } : {}),
    ...(version.body_digest ? { body_digest: version.body_digest } : {}),
    ...(version.source_ref ? { source_ref: version.source_ref } : {}),
  };
}

function createLocalWebMeetingMinutesStorageRuntime(
  options: LocalWebMeetingMinutesStorageOptions,
  core: MeetingMinutesStore,
): LocalWebMeetingMinutesStorageRuntime {
  if (!options.filesystem || typeof options.filesystem !== 'object') {
    throw new TypeError('meetingMinutesStorage.filesystem is required');
  }
  const provider = typeof options.filesystem.provider === 'string' && options.filesystem.provider.trim()
    ? options.filesystem.provider.trim()
    : 'filesystem';
  const adapter = createFilesystemMeetingMinutesAdapter({ ...options.filesystem, provider });
  const defaultExternal = options.defaultExternal;
  if (defaultExternal !== undefined) {
    if (typeof defaultExternal.provider !== 'string' || !defaultExternal.provider.trim()
      || typeof defaultExternal.locator !== 'string' || !defaultExternal.locator.trim()) {
      throw new TypeError('meetingMinutesStorage.defaultExternal provider and locator are required');
    }
    if (defaultExternal.provider.trim() !== provider) {
      throw new TypeError('meetingMinutesStorage.defaultExternal provider must match the configured filesystem provider');
    }
  }
  return {
    controller: new MeetingMinutesStorageController({
      core,
      external_adapters: [{ provider, adapter }],
      external_registry: options.externalRegistry,
    }),
    ...(defaultExternal
      ? { defaultExternal: Object.freeze({ provider: defaultExternal.provider.trim(), locator: defaultExternal.locator.trim() }) }
      : {}),
  };
}

function createLocalWebMeetingMinutesLineageRuntime(
  options: LocalWebMeetingMinutesLineageOptions,
): LocalWebMeetingMinutesLineageRuntime {
  if (!options.store || typeof options.store.readByMinutesVersion !== 'function'
    || typeof options.store.createCandidate !== 'function'
    || typeof options.store.markCorrection !== 'function') {
    throw new TypeError('meetingMinutesLineage.store must be a complete lineage store');
  }
  const actor = options.actor ?? { type: 'person', id: LOCAL_WEB_DEFAULT_OWNER_ID } satisfies MinutesLineageActor;
  if (!actor || !['person', 'agent', 'service', 'system'].includes(actor.type)
    || typeof actor.id !== 'string' || actor.id.trim() === '') {
    throw new TypeError('meetingMinutesLineage.actor must be a trusted actor');
  }
  const correctionReason = options.correctionReason?.trim() || '議事録版を修正しました';
  const correctionHook = options.correctionHook ?? createMeetingMinutesLineageCorrectionHook({ store: options.store });
  if (!correctionHook || typeof correctionHook.onVersionSaved !== 'function') {
    throw new TypeError('meetingMinutesLineage.correctionHook must implement onVersionSaved');
  }
  return {
    store: options.store,
    actor: { type: actor.type, id: actor.id.trim() },
    correctionHook,
    correctionReason,
    ...(options.candidateDefaults ? { candidateDefaults: options.candidateDefaults } : {}),
  };
}

interface ReadableCollection<T> {
  readonly records: T[];
  readonly unreadable: { readonly count: number; readonly codes: string[] };
}

const NOTHING_UNREADABLE = Object.freeze({ count: 0, codes: [] as string[] });

function isFoundationDenial(error: unknown): error is FoundationStoreError {
  return error instanceof FoundationStoreError && (error.code === 'authorization_denied' || error.code === 'scope_violation');
}

/** Per-record refusals while reading one observation or adoption (its Variable/Model read included). */
function isWorldModelDenial(error: unknown): error is WorldModelStoreError | FoundationStoreError {
  return (error instanceof WorldModelStoreError && (error.code === 'authorization_denied' || error.code === 'invalid_input'))
    || isFoundationDenial(error);
}

/**
 * `FoundationRevisionStore.list` throws when one record is not readable.  One
 * foreign record must not hide every readable record, so on a denial each
 * latest record is read on its own and the unreadable ones are counted.
 */
async function listReadableFoundation(
  store: FoundationRevisionStore,
  dataDir: string,
  type: FoundationType,
  context: FoundationStoreContext
): Promise<ReadableCollection<FoundationCatalogRecord>> {
  try {
    return { records: await store.list(type, context), unreadable: NOTHING_UNREADABLE };
  } catch (error) {
    if (!isFoundationDenial(error)) throw error;
  }
  const os = await loadPersonalOs(dataDir);
  if (os.graph.version !== 2) throw new FoundationStoreError('unsupported_graph', 'Foundation reads require canonical Graph v2');
  const catalog = foundationCatalogOrEmpty(os.graph.foundation);
  const latest = catalog.records.filter((record) => record.definition.type === type
    && catalog.latest[foundationKey(record.definition)]?.revision === record.definition.revision);
  const records: FoundationCatalogRecord[] = [];
  const codes = new Set<string>();
  let count = 0;
  for (const record of latest) {
    try {
      const readable = await store.readLatest(type, record.definition.id, context);
      if (readable) records.push(readable);
    } catch (error) {
      if (!isFoundationDenial(error)) throw error;
      count += 1;
      codes.add(error.code);
    }
  }
  return { records, unreadable: { count, codes: [...codes] } };
}

function collectionPayload<T>(key: string, collection: ReadableCollection<T>): Record<string, unknown> {
  const { records, unreadable } = collection;
  const state = records.length > 0
    ? unreadable.count > 0 ? 'partial' : 'ready'
    : unreadable.count > 0 ? 'unknown' : 'empty';
  // Absence is confirmed only when every stored record was readable.
  return { state, [key]: records, absence_confirmed: unreadable.count === 0, unreadable };
}

function fetchJson(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

const OBJECTIVE_DOMAIN_FIELDS = [
  'meaning',
  'beneficiaryIds',
  'desiredState',
  'criteria',
  'evaluationPeriod',
  'accountableId',
  'adoptionState',
  'epistemicState'
] as const;

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

/** Copies only Objective domain fields; authority fields never come from the body. */
function objectiveDomainFields(body: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of OBJECTIVE_DOMAIN_FIELDS) if (body[key] !== undefined) picked[key] = body[key];
  const period = picked.evaluationPeriod;
  // An untouched period in the editor arrives as two empty strings: not set.
  if (period && typeof period === 'object' && !Array.isArray(period)
    && isBlank((period as Record<string, unknown>).from) && isBlank((period as Record<string, unknown>).until)) {
    delete picked.evaluationPeriod;
  }
  if (isBlank(picked.accountableId)) delete picked.accountableId;
  return picked;
}

/**
 * Trusted authority fields for a single owner.  The owner writes through the
 * launch-token browser session, so a new Objective is private to the owner,
 * scoped to the owner, and usable for drafting, judgment and evaluation.  It is
 * never authorized for execution from the Web.  Updates keep every authority
 * field byte-identical to the current revision.
 */
export function createLocalObjectiveDefinitionBuilder(now: () => Date): ObjectiveDefinitionBuilder {
  // Domain fields are proposals; the store validates them as a draft on save.
  return ({ operation, body, context, current }) => {
    const domain = objectiveDomainFields(body);
    if (operation === 'update') {
      if (!current) throw new FoundationStoreError('not_found', 'The current Objective is required for an update');
      return {
        ...domain,
        id: current.id,
        type: 'objective',
        revision: current.revision,
        acl: current.acl,
        scope: current.scope,
        storage: current.storage,
        provenance: current.provenance,
        authorizedUses: current.authorizedUses
      } as unknown as ObjectiveDefinition;
    }
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!id) throw new FoundationStoreError('invalid_input', 'id is required');
    return {
      ...domain,
      id,
      type: 'objective',
      revision: '1',
      acl: { ownerId: context.principal, visibility: 'private', readerIds: [], writerIds: [] },
      scope: { subjectIds: [context.principal], validFrom: now().toISOString() },
      storage: 'ontology',
      provenance: [{ sourceId: LOCAL_WEB_PROVENANCE_SOURCE_ID, sourceKind: 'document', evidenceIds: [] }],
      authorizedUses: ['draft', 'judgment', 'evaluation']
    } as unknown as ObjectiveDefinition;
  };
}

async function listObjectiveConstraintRefs(
  store: FoundationRevisionStore,
  dataDir: string,
  reference: FoundationRevision,
  context: FoundationStoreContext
): Promise<Record<string, unknown>> {
  const os = await loadPersonalOs(dataDir);
  if (os.graph.version !== 2) throw new FoundationStoreError('unsupported_graph', 'Foundation reads require canonical Graph v2');
  const catalog = foundationCatalogOrEmpty(os.graph.foundation);
  // `applies_to` names an exact Objective revision; it does not extend to other revisions.
  const sources = new Map<string, FoundationRevision>();
  for (const relation of catalog.relations) {
    if (relation.relation !== 'applies_to' || relation.source.type !== 'constraint') continue;
    if (relation.target.type !== 'objective' || relation.target.id !== reference.id || relation.target.revision !== reference.revision) continue;
    if (typeof relation.source.revision !== 'string') continue;
    const source = { id: relation.source.id, type: 'constraint' as const, revision: relation.source.revision };
    sources.set(JSON.stringify([source.id, source.revision]), source);
  }
  const refs: Record<string, unknown>[] = [];
  const codes = new Set<string>();
  let count = 0;
  for (const source of sources.values()) {
    try {
      const record = await store.read(source, context);
      if (!record) {
        count += 1;
        codes.add('not_found');
        continue;
      }
      refs.push({ ...source, digest: record.digest, meaning: record.definition.meaning });
    } catch (error) {
      if (!isFoundationDenial(error)) throw error;
      count += 1;
      codes.add(error.code);
    }
  }
  return collectionPayload('refs', { records: refs, unreadable: { count, codes: [...codes] } });
}

/**
 * Objective routes of `createObjectiveFoundationRoute`, wired to the local
 * Graph.  The principal is the Graph owner; the CSRF verifier is the host's
 * token and same-origin check on the original Node request.  Constraint links
 * are read-only because no OSS writer can replace them.
 */
export function createObjectiveFoundationModule(context: LocalWebModuleContext): LocalWebModule {
  const store = createFoundationRevisionStore({ dataDir: context.dataDir });
  const objectives = createCompanyOsObjectives(store);
  const principals = new WeakMap<Request, FoundationStoreContext>();
  const origins = new WeakMap<Request, IncomingMessage>();

  const listRoute: FoundationHttpRoute = {
    name: 'local-objective-list',
    methods: ['GET'],
    paths: ['GET /api/foundation/objectives'],
    matches(request) {
      return (request.method || 'GET').toUpperCase() === 'GET'
        && new URL(request.url, 'http://localhost').pathname === FOUNDATION_OBJECTIVE_ROUTE_PREFIX;
    },
    async handle(_request, input) {
      const listed = await listReadableFoundation(store, context.dataDir, 'objective', input.context);
      const records: Record<string, unknown>[] = [];
      for (const record of listed.records) {
        try {
          const readiness = await objectives.checkObjectiveReadiness(record.definition.id, input.context, record.definition.revision);
          records.push({ ...record, readiness });
        } catch {
          // Readiness stays unknown for this record; the list is still shown.
          records.push({ ...record });
        }
      }
      return fetchJson(200, collectionPayload('records', { records, unreadable: listed.unreadable }));
    }
  };

  const router = createFoundationHttpRouter({
    resolveContext: (request) => principals.get(request) ?? null,
    csrf: {
      verify(request) {
        const original = origins.get(request);
        return original !== undefined && isTrustedLocalWrite(original, context.token);
      }
    },
    bodyLimitBytes: LOCAL_WEB_FOUNDATION_BODY_LIMIT_BYTES,
    routes: [
      listRoute,
      createObjectiveFoundationRoute({
        objectives: {
          createObjective: objectives.createObjective.bind(objectives),
          readObjective: objectives.readObjective.bind(objectives),
          updateObjective: objectives.updateObjective.bind(objectives),
          checkObjectiveReadiness: objectives.checkObjectiveReadiness.bind(objectives),
          list: (type, listContext) => store.list(type, listContext)
        },
        buildDefinition: createLocalObjectiveDefinitionBuilder(context.now),
        listObjectiveConstraintRefs: (reference, listContext) => listObjectiveConstraintRefs(store, context.dataDir, reference, listContext),
        bodyLimitBytes: LOCAL_WEB_FOUNDATION_BODY_LIMIT_BYTES
      })
    ]
  });

  return {
    id: 'foundation-objectives',
    uiFiles: ['objective-editor.js', 'objective-editor.css', 'objective-editor-http-port.js', 'objective-readback-contract.js'],
    async handle(request, response) {
      const path = requestUrl(request).pathname;
      if (path !== FOUNDATION_HTTP_PREFIX && !path.startsWith(`${FOUNDATION_HTTP_PREFIX}/`)) return false;
      const graph = await readLocalGraphState(context.dataDir);
      if (graph.status !== 'ready' || !graph.ownerId) {
        writeGraphUnavailable(response, graph, context.dataDir);
        return true;
      }
      const fetchRequest = await nodeRequestToFetch(request, { limitBytes: LOCAL_WEB_FOUNDATION_BODY_LIMIT_BYTES });
      principals.set(fetchRequest, { principal: graph.ownerId });
      origins.set(fetchRequest, request);
      await writeFetchResponse(response, await router.handle(fetchRequest));
      return true;
    }
  };
}

function worldModelError(error: unknown): LocalWebHttpError {
  if (error instanceof WorldModelStoreError) {
    const status = error.code === 'authorization_denied' ? 403
      : error.code === 'not_found' ? 404
        : error.code === 'unsupported_graph' || error.code === 'approval_reference_unresolved' ? 503
          : error.code === 'invalid_input' ? 400
            : 500;
    return new LocalWebHttpError(status, error.code, error.message);
  }
  if (error instanceof FoundationStoreError) {
    const status = error.code === 'authorization_denied' || error.code === 'scope_violation' ? 403
      : error.code === 'unsupported_graph' ? 503
        : error.code === 'invalid_input' ? 400
          : 500;
    return new LocalWebHttpError(status, error.code, error.message);
  }
  if (error instanceof LocalWebHttpError) return error;
  return new LocalWebHttpError(500, 'internal_error', 'World model request failed');
}

async function listReadableSidecarRecords<T>(input: {
  readonly listAll: () => Promise<readonly T[]>;
  readonly dataDir: string;
  readonly key: 'observations' | 'adoptions';
  readonly idField: 'id' | 'adoptionId';
  readonly readOne: (id: string) => Promise<T | null>;
}): Promise<ReadableCollection<T>> {
  try {
    return { records: [...await input.listAll()], unreadable: NOTHING_UNREADABLE };
  } catch (error) {
    if (!isWorldModelDenial(error)) throw error;
  }
  // The listing stopped at one unreadable record.  Enumerate the stored ids
  // and read each record through the store so its checks still apply.
  const raw = await readPersonalOsSidecar(input.dataDir, WORLD_MODEL_EVIDENCE_SIDECAR);
  const parsed = raw === undefined ? {} : JSON.parse(raw) as Record<string, unknown>;
  const stored = Array.isArray(parsed[input.key]) ? parsed[input.key] as Record<string, unknown>[] : [];
  const records: T[] = [];
  const codes = new Set<string>();
  let count = 0;
  for (const item of stored) {
    const id = item?.[input.idField];
    if (typeof id !== 'string') continue;
    try {
      const record = await input.readOne(id);
      if (record) records.push(record);
    } catch (error) {
      if (!isWorldModelDenial(error)) throw error;
      count += 1;
      codes.add(error.code);
    }
  }
  return { records, unreadable: { count, codes: [...codes] } };
}

const LOCAL_WEB_WORLD_MODEL_SCOPE_START = '1970-01-01T00:00:00.000Z';
const WORLD_MODEL_VALUE_KINDS = new Set(['number', 'boolean', 'string', 'state']);
const WORLD_MODEL_AGGREGATIONS = new Set(['none', 'sum', 'average', 'count', 'min', 'max', 'last', 'custom']);
const WORLD_MODEL_VARIABLE_FIELDS = new Set([
  'meaning', 'subject', 'valueKind', 'unit', 'aggregation', 'granularity', 'measurementMethod'
]);
const WORLD_MODEL_OBSERVATION_FIELDS = new Set(['variableRef', 'value']);
const WORLD_MODEL_AUTHORITY_FIELDS = new Set([
  'acl', 'scope', 'storage', 'provenance', 'authorizedUses', 'ownerId', 'readerIds', 'writerIds',
  'principal', 'subjectId', 'recordedAt', 'occurredAt', 'period', 'id', 'revision', 'type'
]);

function worldModelInvalid(message: string): LocalWebHttpError {
  return new LocalWebHttpError(400, 'invalid_input', message);
}

function assertWorldModelBodyFields(body: Readonly<Record<string, unknown>>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(body)) {
    if (allowed.has(key)) continue;
    if (WORLD_MODEL_AUTHORITY_FIELDS.has(key)) {
      throw new LocalWebHttpError(400, 'authority_field_in_body', `${key} is decided by the local Web host`);
    }
    throw worldModelInvalid(`Unknown World Model field ${key}`);
  }
}

function requiredWorldModelText(body: Readonly<Record<string, unknown>>, key: string): string {
  const value = body[key];
  if (typeof value !== 'string' || value.trim() === '') throw worldModelInvalid(`${key} is required`);
  return value.trim();
}

function worldModelVariableFromBody(body: Readonly<Record<string, unknown>>, principal: string): VariableDefinition {
  assertWorldModelBodyFields(body, WORLD_MODEL_VARIABLE_FIELDS);
  const valueKind = requiredWorldModelText(body, 'valueKind');
  if (!WORLD_MODEL_VALUE_KINDS.has(valueKind)) throw worldModelInvalid(`Unknown valueKind ${valueKind}`);
  const aggregation = requiredWorldModelText(body, 'aggregation');
  if (!WORLD_MODEL_AGGREGATIONS.has(aggregation)) throw worldModelInvalid(`Unknown aggregation ${aggregation}`);
  const unit = body.unit === undefined ? undefined : requiredWorldModelText(body, 'unit');
  if (valueKind === 'number' && !unit) throw worldModelInvalid('unit is required for number variables');
  return {
    id: `web.variable.${randomBytes(10).toString('hex')}`,
    type: 'variable',
    revision: '1',
    meaning: requiredWorldModelText(body, 'meaning'),
    epistemicState: 'unverified',
    adoptionState: 'draft',
    authorizedUses: ['draft', 'judgment', 'evaluation'],
    acl: { ownerId: principal, visibility: 'private', readerIds: [], writerIds: [] },
    storage: 'ontology',
    provenance: [{ sourceId: LOCAL_WEB_PROVENANCE_SOURCE_ID, sourceKind: 'observation', evidenceIds: [] }],
    scope: { subjectIds: [principal], validFrom: LOCAL_WEB_WORLD_MODEL_SCOPE_START },
    subject: requiredWorldModelText(body, 'subject'),
    valueKind: valueKind as VariableDefinition['valueKind'],
    ...(unit ? { unit } : {}),
    aggregation: aggregation as VariableDefinition['aggregation'],
    granularity: requiredWorldModelText(body, 'granularity'),
    measurementMethod: requiredWorldModelText(body, 'measurementMethod'),
    // The local host stamps the current date into observations; a broad owner-only
    // validity window avoids asking the first-time user for hidden scope fields.
  };
}

function worldModelReference(value: unknown): FoundationRevision {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw worldModelInvalid('variableRef is required');
  const reference = value as Record<string, unknown>;
  if (reference.type !== 'variable' || typeof reference.id !== 'string' || reference.id.trim() === ''
    || typeof reference.revision !== 'string' || !/^[1-9]\d*$/u.test(reference.revision)) {
    throw worldModelInvalid('variableRef must reference a variable revision');
  }
  if (Object.keys(reference).some((key) => !['id', 'type', 'revision'].includes(key))) {
    throw worldModelInvalid('variableRef contains an unsupported field');
  }
  return { id: reference.id.trim(), type: 'variable', revision: reference.revision };
}

function worldModelObservationFromBody(
  body: Readonly<Record<string, unknown>>,
  principal: string,
  now: Date
): WorldModelObservationInput {
  assertWorldModelBodyFields(body, WORLD_MODEL_OBSERVATION_FIELDS);
  if (!Object.hasOwn(body, 'value') || body.value === null || body.value === undefined) throw worldModelInvalid('value is required');
  const value = body.value;
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    throw worldModelInvalid('value must be a string, number, or boolean');
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw worldModelInvalid('value must be a finite number');
  }
  const nowIso = now.toISOString();
  const day = nowIso.slice(0, 10);
  const observationId = `web.observation.${randomBytes(10).toString('hex')}`;
  return {
    id: observationId,
    variableRef: worldModelReference(body.variableRef),
    subjectId: principal,
    value,
    occurredAt: nowIso,
    period: { from: `${day}T00:00:00.000Z`, until: `${day}T23:59:59.999Z` },
    recordedAt: nowIso,
    sourceRef: { sourceId: LOCAL_WEB_PROVENANCE_SOURCE_ID, sourceKind: 'observation', evidenceIds: [observationId] }
  };
}

/**
 * World Model routes.  Reads retain the explicit absence/partial contract;
 * the first-user Web entry writes only a trusted Variable definition and an
 * initial Observation. Models, adoption and corrections stay out of this
 * focused route until their own authority and review contract exists.
 */
export function createWorldModelReadModule(context: LocalWebModuleContext): LocalWebModule {
  const foundationStore = createFoundationRevisionStore({ dataDir: context.dataDir });
  const worldModel: WorldModelRecordStore = createWorldModelStore({ dataDir: context.dataDir, foundationStore });
  const resources = new Set(['variables', 'models', 'observations', 'adoptions']);

  async function read(resource: string, principal: WorldModelStoreContext): Promise<Record<string, unknown>> {
    switch (resource) {
      case 'variables':
        return collectionPayload('records', await listReadableFoundation(foundationStore, context.dataDir, 'variable', principal));
      case 'models':
        return collectionPayload('records', await listReadableFoundation(foundationStore, context.dataDir, 'model', principal));
      case 'observations':
        return collectionPayload('observations', await listReadableSidecarRecords({
          listAll: () => worldModel.listObservations(undefined, principal),
          dataDir: context.dataDir,
          key: 'observations',
          idField: 'id',
          readOne: (id) => worldModel.readObservation(id, principal)
        }));
      default:
        return collectionPayload('adoptions', await listReadableSidecarRecords({
          listAll: () => worldModel.listModelAdoptions(principal),
          dataDir: context.dataDir,
          key: 'adoptions',
          idField: 'adoptionId',
          readOne: (id) => worldModel.readModelAdoption(id, principal)
        }));
    }
  }

  return {
    id: 'world-model',
    uiFiles: ['world-model-view.js', 'world-model-view.css', 'world-model-resources.js'],
    async handle(request, response) {
      const path = requestUrl(request).pathname;
      if (path !== LOCAL_WEB_WORLD_MODEL_PREFIX && !path.startsWith(`${LOCAL_WEB_WORLD_MODEL_PREFIX}/`)) return false;
      const resource = path.slice(LOCAL_WEB_WORLD_MODEL_PREFIX.length + 1);
      if (!resources.has(resource)) {
        writeJson(response, 404, { error: { code: 'not_found', message: 'Not found' } });
        return true;
      }
      const graph = await readLocalGraphState(context.dataDir);
      if (graph.status !== 'ready' || !graph.ownerId) {
        writeGraphUnavailable(response, graph, context.dataDir);
        return true;
      }
      const principal = { principal: graph.ownerId };
      if (request.method === 'POST' && (resource === 'variables' || resource === 'observations')) {
        try {
          const body = await readJsonObjectBody(request, LOCAL_WEB_FOUNDATION_BODY_LIMIT_BYTES);
          if (resource === 'variables') {
            const definition = worldModelVariableFromBody(body, graph.ownerId);
            const reference = await worldModel.createVariable(definition, principal);
            writeJson(response, 201, {
              reference: { id: reference.id, type: reference.type, revision: reference.revision },
              digest: reference.digest
            });
          } else {
            const observation = await worldModel.saveObservation(worldModelObservationFromBody(body, graph.ownerId, context.now()), principal);
            writeJson(response, 201, { observation });
          }
        } catch (error) {
          writeHttpError(response, worldModelError(error));
        }
        return true;
      }
      if (request.method !== 'GET') {
        writeJson(response, 405, { error: { code: 'method_not_allowed', message: 'この入口では変数と観測値を登録できます' } });
        return true;
      }
      try {
        writeJson(response, 200, await read(resource, principal));
      } catch (error) {
        writeHttpError(response, worldModelError(error));
      }
      return true;
    }
  };
}

/**
 * 「プロジェクトと関係者」 and 「情報と関係」: the local Graph read and correction
 * routes under `/api/graph`.  Graph v1 and a missing data set are answered by
 * the handler itself (`migration_required` / `not_initialized`), never as zero
 * items.  The host has already required the launch token and the same origin
 * for every write; the handler checks both again before it reads a body, so a
 * correction is never saved through a path that skipped the host check.
 */
export function createGraphWebModule(context: LocalWebModuleContext): LocalWebModule {
  const handler = createGraphWebHttpHandler({
    dataDir: context.dataDir,
    basePath: LOCAL_WEB_GRAPH_PREFIX,
    now: context.now,
    assertWriteAllowed(request) {
      if (isTrustedLocalWrite(request, context.token)) return;
      throw rejectUntrustedWrite(request, context.token)
        ?? new LocalWebHttpError(403, 'web_token_required', 'A valid launch token is required');
    }
  });
  return {
    id: 'graph',
    uiFiles: [
      'project-icon.js',
      'graph-view-shared.js',
      'graph-view-shared.css',
      'graph-projects-view.js',
      'graph-own-share.js',
      'graph-projects-view.css',
      'project-workspace.js',
      'project-overview.js',
      'project-workspace.css',
      'project-graph.js',
      'project-graph-entry.js',
      'project-graph-vendor.js',
      'graph-registry-view.js',
      'graph-registry-view.css',
      'graph-ontology-view.js',
      'graph-ontology-view.css',
      'people-and-companies-view.js',
      'people-and-companies-view.css'
    ],
    handle: handler
  };
}

/**
 * 「マイメモリ」: the owner's `personal-kg.jsonl`, read only.  The memory
 * bodies are private, so these reads require the launch token and the same
 * origin like every write on this host.
 */
export function createPersonalMemoryModule(context: LocalWebModuleContext): LocalWebModule {
  const readMemories = () => readLocalPersonalMemories(context.dataDir);
  const index = createPersonalMemoryJudgmentIndex({
    source: createLocalJudgmentHistorySource({
      root: context.journalRoot,
      entrypoint: context.judgmentHistoryEntrypoint ?? 'codex'
    }),
    memoryIds: async () => {
      const list = await readMemories();
      return list.status === 'ok' ? list.items.map((item) => item.id) : null;
    }
  });
  return {
    id: 'personal-memory',
    uiFiles: ['personal-memory.js', 'personal-memory-http-port.js', 'personal-memory.css'],
    handle: createPersonalMemoryHttpHandler({
      readMemories,
      index,
      authorize(request) {
        if (isTrustedLocalWrite(request, context.token)) return;
        throw rejectUntrustedWrite(request, context.token)
          ?? new LocalWebHttpError(403, 'web_token_required', 'A valid launch token is required');
      }
    })
  };
}

/** 今日 (value proofs), 目的と現状 (objectives + world model), プロジェクトと関係者 and 情報と関係 (Graph). */
export function defaultLocalWebModules(context: LocalWebModuleContext): LocalWebModule[] {
  return [
    createLocalStatusModule(context),
    createOnboardingStatusModule(context),
    createJudgmentHistoryModule(context),
    createValueProofModule(context),
    createMeetingMinutesModule(context),
    createObjectiveFoundationModule(context),
    createWorldModelReadModule(context),
    createGraphWebModule(context),
    createPersonalMemoryModule(context)
  ];
}

function escapeAttribute(value: string): string {
  return value.replace(/[&"<>]/gu, (character) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }[character] ?? character));
}

function shellHtml(token: string, stylesheets: readonly string[]): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="brainbase-web-token" content="${escapeAttribute(token)}">
<title>Brainbase</title>
${stylesheets.map((path) => `<link rel="stylesheet" href="${escapeAttribute(path)}">`).join('\n')}
</head>
<body>
<div id="brainbase-local-web"></div>
<script type="module" src="/app.js"></script>
</body>
</html>
`;
}

function bootstrapJs(
  extensions: readonly LocalWebExtension[],
  meetingMinutesStorage?: Readonly<{ defaultExternal?: Readonly<{ provider: string; locator: string }> }>,
  meetingMinutesLineage?: Readonly<{ candidateDefaults?: Readonly<Record<string, unknown>> }>,
): string {
  const imports = extensions.map((extension, index) =>
    `import { screen as extensionScreen${index} } from '/ui/extensions/${extension.id}/${extension.screenEntry}';`
  ).join('\n');
  const leading = extensions.flatMap((extension, index) => (extension.navPosition === 'first' ? [`extensionScreen${index}`] : [])).join(', ');
  const trailing = extensions.flatMap((extension, index) => (extension.navPosition === 'first' ? [] : [`extensionScreen${index}`])).join(', ');
  const screens = extensions.map((_, index) => `extensionScreen${index}`).join(', ');
  const ids = JSON.stringify(extensions.map((extension) => extension.id));
  return `import { createLocalWebShell, LOCAL_WEB_SCREENS } from '/ui/local-web-shell.js';
${imports}
const extensionScreens = [${screens}];
const extensionIds = ${ids};
if (extensionScreens.some((screen, index) => screen?.id !== extensionIds[index] || LOCAL_WEB_SCREENS.some((base) => base.id === screen.id))) {
  throw new Error('Invalid extension screen id');
}
const meta = (name) => document.querySelector(\`meta[name="\${name}"]\`)?.getAttribute('content') ?? '';
// Keep the query portion intact; the shell parses the Graph entity query and
// only treats the entity id as a target of the Graph screen.
const screenFromHash = () => location.hash.replace(/^#/, '') || undefined;
// A screen that opened its own address (a record of 情報と関係) goes back with the
// browser's history, so 「一覧に戻る」 and the back button land on the same list.
// Each entry remembers how many records deep it is, which stays right when the
// owner also uses the browser's back and forward.
const depth = () => (Number.isInteger(history.state?.bbDepth) ? history.state.bbDepth : 0);
let shell = null;
const navigate = (target, { back = false } = {}) => {
  if (back && depth() > 0) {
    history.go(-depth());
    return;
  }
  history.pushState({ bbDepth: back ? 0 : depth() + 1 }, '', \`#\${target}\`);
  shell?.show(target);
};
shell = createLocalWebShell({
  root: document.getElementById('brainbase-local-web'),
  token: meta('brainbase-web-token'),
  initialScreen: screenFromHash(),
  onNavigate: navigate,
  meetingMinutesStorage: ${JSON.stringify(meetingMinutesStorage ?? null)},
  meetingMinutesLineage: ${JSON.stringify(meetingMinutesLineage ?? null)},
  screens: ${leading ? `[${leading}, ...LOCAL_WEB_SCREENS${trailing ? `, ${trailing}` : ''}]` : '[...LOCAL_WEB_SCREENS, ...extensionScreens]'}
});
addEventListener('hashchange', () => shell.show(screenFromHash()));
`;
}

function validExtensionFile(file: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:js|css)$/u.test(file) && !file.includes('..');
}

/** Local single-owner host. The caller owns `listen()` and must bind to a loopback address. */
export function createLocalWebHost(options: LocalWebHostOptions = {}): LocalWebHost {
  const token = options.token ?? randomBytes(24).toString('base64url');
  if (token.length < 16) throw new TypeError('token must be at least 16 characters');
  const dataDir = resolveDataDir(options.dataDir);
  const journalRoot = options.journalRoot ?? defaultJudgmentJournalRoot(dataDir);
  const uiDir = options.uiDir ?? fileURLToPath(new URL('../ui/', import.meta.url));
  const now = options.now ?? (() => new Date());
  const meetingMinutesStore = options.meetingMinutesStore ?? createMeetingMinutesStore({ data_dir: dataDir, now });
  const meetingMinutesStorage = options.meetingMinutesStorage
    ? createLocalWebMeetingMinutesStorageRuntime(options.meetingMinutesStorage, meetingMinutesStore)
    : undefined;
  const meetingMinutesLineage = options.meetingMinutesLineage
    ? createLocalWebMeetingMinutesLineageRuntime(options.meetingMinutesLineage)
    : undefined;
  const context: LocalWebModuleContext = {
    dataDir,
    journalRoot,
    ...(options.homeDir ? { homeDir: options.homeDir } : {}),
    judgmentHistoryEntrypoint: options.judgmentHistoryEntrypoint ?? 'codex',
    token,
    now,
    journalCache: new JudgmentValueProofJournalCache(),
    meetingMinutesStore,
    ...(meetingMinutesStorage ? { meetingMinutesStorage } : {}),
    ...(meetingMinutesLineage ? { meetingMinutesLineage } : {})
  };
  const modules = defaultLocalWebModules(context);
  const extensions = [...options.extensions ?? []];
  const extensionModules: { prefix: string; module: LocalWebModule }[] = [];
  const ids = new Set<string>();
  const uiFiles = new Map<string, { type: string; root: string; file: string }>();
  for (const file of [...BASE_UI_FILES, ...modules.flatMap((module) => module.uiFiles)]) {
    const extension = file.slice(file.lastIndexOf('.'));
    const type = CONTENT_TYPES[extension];
    if (!type || !validExtensionFile(file)) throw new TypeError(`Unsupported UI file ${file}`);
    uiFiles.set(`/ui/${file}`, { type, root: uiDir, file });
  }
  for (const extension of extensions) {
    if (!/^[a-z][a-z0-9-]*$/u.test(extension.id) || ids.has(extension.id)) {
      throw new TypeError(`Invalid or duplicate extension id ${extension.id}`);
    }
    ids.add(extension.id);
    if (!extension.uiFiles.includes(extension.screenEntry) || !extension.screenEntry.endsWith('.js')) {
      throw new TypeError(`Extension screen entry must be an allowlisted JS file: ${extension.id}`);
    }
    const module = extension.createModule(context);
    if (module.id !== extension.id || module.uiFiles.length !== 0) {
      throw new TypeError(`Extension module must use its id and declare UI files on the extension: ${extension.id}`);
    }
    extensionModules.push({ prefix: `/api/extensions/${extension.id}`, module });
    for (const file of extension.uiFiles) {
      if (!validExtensionFile(file)) throw new TypeError(`Unsupported extension UI file ${file}`);
      const path = `/ui/extensions/${extension.id}/${file}`;
      if (uiFiles.has(path)) throw new TypeError(`Duplicate extension UI file ${path}`);
      uiFiles.set(path, { type: CONTENT_TYPES[file.slice(file.lastIndexOf('.'))], root: extension.uiDir, file });
    }
  }
  const stylesheets = [...uiFiles.keys()].filter((path) => path.endsWith('.css'));

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!isLoopbackHost(request)) {
      writeJson(response, 403, { error: { code: 'host_rejected', message: 'Host must be a loopback address for this server' } });
      return;
    }
    if (request.method !== 'GET') {
      const rejected = rejectUntrustedWrite(request, token);
      if (rejected) {
        writeHttpError(response, rejected);
        return;
      }
    }
    for (const module of modules) {
      if (await module.handle(request, response)) return;
    }
    const path = requestUrl(request).pathname;
    for (const extension of extensionModules) {
      if (path === extension.prefix || path.startsWith(`${extension.prefix}/`)) {
        if (await extension.module.handle(request, response)) return;
        writeJson(response, 404, { error: { code: 'not_found', message: 'Not found' } });
        return;
      }
    }
    if (request.method !== 'GET') {
      writeJson(response, 405, { error: { code: 'method_not_allowed', message: 'Use GET' } });
      return;
    }
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (path === '/') {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.setHeader('Content-Security-Policy', LOCAL_WEB_CONTENT_SECURITY_POLICY);
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.end(shellHtml(token, stylesheets));
      return;
    }
    if (path === '/app.js') {
      response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      response.end(bootstrapJs(extensions, meetingMinutesStorage
        ? { defaultExternal: meetingMinutesStorage.defaultExternal }
        : undefined, meetingMinutesLineage
          ? { candidateDefaults: meetingMinutesLineage.candidateDefaults }
          : undefined));
      return;
    }
    const asset = uiFiles.get(path);
    if (!asset) {
      writeJson(response, 404, { error: { code: 'not_found', message: 'Not found' } });
      return;
    }
    const target = join(asset.root, asset.file);
    if (!(await lstat(target)).isFile()) {
      writeJson(response, 404, { error: { code: 'not_found', message: 'Not found' } });
      return;
    }
    response.setHeader('Content-Type', asset.type);
    response.end(await readFile(target));
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (error instanceof LocalWebHttpError) writeHttpError(response, error);
      else writeJson(response, 500, { error: { code: 'internal_error', message: 'Unexpected error' } });
    });
  });
  return { server, token, dataDir, journalRoot };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
