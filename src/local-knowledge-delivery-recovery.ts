import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  deliverJudgmentKnowledgeEventOutbox,
  resolveJudgmentKnowledgeEventOutboxPaths,
  type JudgmentOutboxDeliveryOptions,
  type JudgmentOutboxDeliveryPort,
  type JudgmentOutboxPaths,
} from './judgment-event-outbox.js';

/**
 * Drain form: this process owns the queue and the destination port.
 * Give `paths`, or let them be derived from `outboxDir` / `varDir`
 * (the sender lock defaults to `<outboxDir>.sender.lock`).
 */
export interface LocalKnowledgeDeliveryRecoveryOptions extends Omit<JudgmentOutboxDeliveryOptions, 'acquireLock' | 'paths'> {
  paths?: Omit<JudgmentOutboxPaths, 'lockPath' | 'deadLetterDir' | 'deliveryReceiptDir'> & Partial<JudgmentOutboxPaths>;
  outboxDir?: string;
  varDir?: string;
  /** The host supplies the owner queue and a destination that deduplicates by event identity. */
  delivery: JudgmentOutboxDeliveryPort;
  intervalMs?: number;
  onError?: (error: unknown) => void;
}

/** A Judgment Host module that runs its own detached sender for the owner's queue. */
export interface KnowledgeSenderRecoveryHost {
  startKnowledgeSenderRecovery: (env: NodeJS.ProcessEnv) => () => void;
}

/**
 * Which listener is the owner's local bridge. The values belong to the
 * embedding host; nothing here assumes a port, path, or credential name.
 */
export interface OwnerLocalBridgePolicy {
  /** The listener port that serves the owner's local bridge. */
  port: number;
  /** Loopback host names accepted for the bridge. Default: 127.0.0.1 and localhost. */
  hosts?: readonly string[];
  /** Auth modes that identify the owner's own bearer. Default: shared-bearer and hybrid. */
  authModes?: readonly string[];
  /** Env key whose presence proves the owner's bridge bearer. Default: MCP_HTTP_BEARER_TOKEN. */
  bearerEnv?: string;
  /** Env keys that mark a dedicated (non-owner) connection. Default: BRAINBASE_MCP_CONNECTION_TOKEN_FILE. */
  dedicatedConnectionEnv?: readonly string[];
}

/**
 * Host form: the MCP listener hands queue recovery to the Judgment Host
 * sender, only on the owner's local bridge and only with a filtered env.
 */
export interface HostKnowledgeDeliveryRecoveryInput {
  host: string;
  port: number;
  authMode: string;
  env?: NodeJS.ProcessEnv;
  /** Load the Host module that owns the sender. Required: the public package ships no organization sender. */
  loadHost?: () => Promise<KnowledgeSenderRecoveryHost>;
  /** The owner bridge policy. Without it, recovery runs nowhere. */
  ownerBridge?: OwnerLocalBridgePolicy;
  /**
   * Journal directory used when neither BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR nor
   * BRAINBASE_JUDGMENT_JOURNAL_DIR is set. Default: the personal OS judgment journal.
   */
  defaultJournalDir?: (env: NodeJS.ProcessEnv) => string;
  /** Extra env keys the sender may read, on top of the default allowlist. */
  senderEnvKeys?: readonly string[];
  onError?: (error: unknown) => void;
}

const DEFAULT_OWNER_HOSTS = ['127.0.0.1', 'localhost'] as const;
const DEFAULT_OWNER_AUTH_MODES = ['shared-bearer', 'hybrid'] as const;
const DEFAULT_BEARER_ENV = 'MCP_HTTP_BEARER_TOKEN';
const DEFAULT_DEDICATED_CONNECTION_ENV = ['BRAINBASE_MCP_CONNECTION_TOKEN_FILE'] as const;

/**
 * The detached sender gets the local bridge bearer and its own delivery
 * settings, never the MCP process's other credentials or signing secrets.
 */
export const KNOWLEDGE_SENDER_ENV_KEYS = Object.freeze([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL', 'CODEX_HOME',
  'MCP_HTTP_BEARER_TOKEN', 'BRAINBASE_JUDGMENT_HOST_URL', 'BRAINBASE_JUDGMENT_HOST_BEARER_TOKEN',
  'BRAINBASE_JUDGMENT_JOURNAL_DIR', 'BRAINBASE_VAR_DIR', 'BRAINBASE_ORGANIZATION_ID',
  'BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR', 'BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPT_DIR',
  'BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPTS_DIR', 'BRAINBASE_JUDGMENT_KNOWLEDGE_EVENTS',
  'BRAINBASE_JUDGMENT_KNOWLEDGE_RELAY_URL', 'BRAINBASE_JUDGMENT_KNOWLEDGE_DELIVERY_TIMEOUT_MS',
  'BRAINBASE_JUDGMENT_KNOWLEDGE_DELIVERY_LIMIT', 'BRAINBASE_JUDGMENT_KNOWLEDGE_RETRY_BASE_MS',
  'BRAINBASE_JUDGMENT_KNOWLEDGE_RETRY_MAX_MS',
] as const);

/** True only for the owner's loopback bridge under the given policy. */
export function isOwnerLocalBridge(
  { host, port, authMode, env = process.env }: { host: string; port: number; authMode: string; env?: NodeJS.ProcessEnv },
  policy: OwnerLocalBridgePolicy | undefined,
): boolean {
  if (!policy) return false;
  const bearerEnv = policy.bearerEnv ?? DEFAULT_BEARER_ENV;
  return port === policy.port
    && (policy.hosts ?? DEFAULT_OWNER_HOSTS).includes(host)
    && (policy.authModes ?? DEFAULT_OWNER_AUTH_MODES).includes(authMode)
    && Boolean(env[bearerEnv])
    && !(policy.dedicatedConnectionEnv ?? DEFAULT_DEDICATED_CONNECTION_ENV).some((key) => Boolean(env[key]));
}

function personalJournalDir(env: NodeJS.ProcessEnv): string {
  const personalOs = resolve(env.BRAINBASE_PERSONAL_OS_DIR || join(env.HOME || homedir(), '.brainbase', 'personal-os'));
  return join(personalOs, 'judgment-journal');
}

/** The owner's queue sits next to the judgment journal, independent of the MCP checkout. */
export function ownerKnowledgeOutboxDir(
  env: NodeJS.ProcessEnv,
  defaultJournalDir: (env: NodeJS.ProcessEnv) => string = personalJournalDir,
): string {
  return env.BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR
    || join(dirname(env.BRAINBASE_JUDGMENT_JOURNAL_DIR || defaultJournalDir(env)), 'knowledge-event-outbox', 'codex-judgment');
}

function isHostInput(options: unknown): options is HostKnowledgeDeliveryRecoveryInput {
  return Boolean(options) && typeof options === 'object'
    && !('delivery' in (options as object))
    && 'host' in (options as object) && 'port' in (options as object) && 'authMode' in (options as object);
}

async function startHostRecovery({
  host, port, authMode, env = process.env, loadHost, ownerBridge, defaultJournalDir, senderEnvKeys = [],
  onError = () => console.error('[brainbase] Judgment knowledge delivery recovery unavailable'),
}: HostKnowledgeDeliveryRecoveryInput): Promise<() => void> {
  const noop = () => {};
  const delivery = (env.BRAINBASE_JUDGMENT_KNOWLEDGE_DELIVERY || 'direct').trim().toLowerCase();
  if (!isOwnerLocalBridge({ host, port, authMode, env }, ownerBridge) || delivery !== 'direct'
    || env.BRAINBASE_JUDGMENT_KNOWLEDGE_EVENTS?.trim().toLowerCase() === 'disabled') return noop;
  // HOME explicitly empty leaves path selection to the Host: never guess a queue.
  if (!env.BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR && !env.BRAINBASE_JUDGMENT_JOURNAL_DIR && env.HOME === '') return noop;
  if (!loadHost) {
    onError(new Error('knowledge_sender_host_missing'));
    return noop;
  }
  try {
    const hostModule = await loadHost();
    const senderEnv: NodeJS.ProcessEnv = {};
    for (const key of [...KNOWLEDGE_SENDER_ENV_KEYS, ...senderEnvKeys]) {
      if (env[key] !== undefined) senderEnv[key] = env[key];
    }
    senderEnv.BRAINBASE_JUDGMENT_KNOWLEDGE_DELIVERY = delivery;
    senderEnv.BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR = ownerKnowledgeOutboxDir(env, defaultJournalDir);
    return hostModule.startKnowledgeSenderRecovery(senderEnv);
  } catch (error) {
    // Recovery is best effort: the MCP listener keeps serving without it.
    onError(error);
    return noop;
  }
}

function drainPaths(options: LocalKnowledgeDeliveryRecoveryOptions): JudgmentOutboxPaths {
  const given = options.paths;
  const outboxDir = given?.outboxDir ?? options.outboxDir;
  if (!outboxDir && !options.varDir) {
    throw new TypeError('Knowledge delivery recovery requires paths, outboxDir, or varDir.');
  }
  return resolveJudgmentKnowledgeEventOutboxPaths({
    ...(options.varDir ? { varDir: options.varDir } : {}),
    ...(outboxDir ? { outboxDir } : {}),
    ...(given?.deadLetterDir ? { deadLetterDir: given.deadLetterDir } : {}),
    ...(given?.deliveryReceiptDir ? { deliveryReceiptDir: given.deliveryReceiptDir } : {}),
    ...(given?.lockPath ? { lockPath: given.lockPath } : {}),
  });
}

/**
 * Recover queued judgment knowledge events for a local MCP listener.
 *
 * - Drain form (`delivery`): drain once before returning, then schedule another
 *   pass after each completed drain. The outbox lock also coordinates with
 *   senders in other processes. Only invalid paths reject; a failed first
 *   drain is reported to onError and retried, so the listener still starts.
 * - Host form (`host`, `port`, `authMode`, `loadHost`): start the Judgment
 *   Host's own sender, only on the owner's local bridge.
 */
export async function startLocalKnowledgeDeliveryRecovery(
  options: LocalKnowledgeDeliveryRecoveryOptions | HostKnowledgeDeliveryRecoveryInput,
): Promise<() => void> {
  if (isHostInput(options)) return startHostRecovery(options);
  const {
    intervalMs = 30_000,
    backoff = { baseMs: 30_000, maxMs: 15 * 60_000 },
    onError = (error: unknown) => console.error('[brainbase] Knowledge delivery recovery failed', error),
    paths: _paths, outboxDir: _outboxDir, varDir: _varDir,
    ...rest
  } = options;
  if (!Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > 2_147_483_647) {
    throw new RangeError('Knowledge delivery recovery requires a valid intervalMs.');
  }
  if (!rest.delivery) throw new TypeError('Knowledge delivery recovery requires a delivery port.');
  const paths = drainPaths(options);

  const drain = () => deliverJudgmentKnowledgeEventOutbox({ ...rest, paths, backoff, acquireLock: true });
  try {
    await drain();
  } catch (error) {
    onError(error);
  }

  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const schedule = () => {
    timer = setTimeout(async () => {
      try {
        await drain();
      } catch (error) {
        onError(error);
      } finally {
        if (!stopped) schedule();
      }
    }, intervalMs);
    timer.unref();
  };
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
