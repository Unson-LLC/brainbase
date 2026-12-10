/**
 * Legacy call-shape compatibility for knowledge event outbox consumers that
 * were written against the pre-common-core sender (`outboxDir`, `endpoint`,
 * credentials as plain options). Every function delegates to the public common
 * core in `judgment-event-outbox.ts`, so queue states, receipts, dead-letter
 * policy, idempotency and legacy queue upgrade are identical to it.
 *
 * Credentials and organization context are caller inputs only. This module
 * never reads secrets or organization ids from the environment.
 */
import { dirname, join, resolve } from 'node:path';

import {
  deliverJudgmentKnowledgeEventOutbox as deliverCanonical,
  enqueueJudgmentKnowledgeEvent,
  listJudgmentKnowledgeEventOutboxExceptions,
  listKnowledgeEventDeadLetters,
  resolveJudgmentKnowledgeEventOutboxPaths,
  summarizeJudgmentKnowledgeEventOutbox as summarizeCanonical,
  type JudgmentOutboxDeliveryResult,
  type JudgmentOutboxStorage,
  type JudgmentOutboxSummary
} from './judgment-event-outbox.js';
import { createJudgmentKnowledgeEventOssDeliveryPort } from './judgment-event-outbox-http.js';

export {
  enqueueJudgmentKnowledgeEvent,
  listJudgmentKnowledgeEventOutboxExceptions,
  listKnowledgeEventDeadLetters
};

type Environment = Record<string, string | undefined>;

function stateDirectory(env: Environment, varDir: string | undefined, repoDir: string | undefined): string {
  if (varDir) return varDir;
  if (env.BRAINBASE_VAR_DIR) return env.BRAINBASE_VAR_DIR;
  if (env.BRAINBASE_JUDGMENT_JOURNAL_DIR) return dirname(resolve(env.BRAINBASE_JUDGMENT_JOURNAL_DIR));
  if (repoDir) return join(repoDir, 'var');
  throw new TypeError('judgment outbox requires varDir, repoDir, or BRAINBASE_VAR_DIR');
}

/** Same precedence as the legacy resolver: explicit outbox env, then state directory. */
export function resolveJudgmentKnowledgeEventOutboxPath({
  env = process.env as Environment,
  varDir,
  repoDir
}: { env?: Environment; varDir?: string; repoDir?: string } = {}): string {
  if (env.BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR) return env.BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR;
  return resolveJudgmentKnowledgeEventOutboxPaths({ varDir: stateDirectory(env, varDir, repoDir) }).outboxDir;
}

/** Same precedence as the legacy resolver: receipt env, beside a custom outbox, then state directory. */
export function resolveJudgmentKnowledgeEventDeliveryReceiptPath({
  env = process.env as Environment,
  varDir,
  outboxDir,
  repoDir
}: { env?: Environment; varDir?: string; outboxDir?: string; repoDir?: string } = {}): string {
  if (env.BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPT_DIR) return env.BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPT_DIR;
  if (env.BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPTS_DIR) return env.BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPTS_DIR;
  const customOutbox = outboxDir || env.BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR;
  if (customOutbox) {
    return resolveJudgmentKnowledgeEventOutboxPaths({ outboxDir: customOutbox }).deliveryReceiptDir;
  }
  return resolveJudgmentKnowledgeEventOutboxPaths({ varDir: stateDirectory(env, varDir, repoDir) }).deliveryReceiptDir;
}

export interface LegacyJudgmentOutboxDeliveryOptions {
  outboxDir: string;
  deadLetterDir?: string;
  deliveryReceiptDir?: string;
  endpoint?: string | null;
  internalApiKey?: string | null;
  serviceToken?: string | null;
  organizationId?: string | null;
  organizationFromCredential?: boolean;
  fetchImpl?: typeof fetch;
  maxAttempts?: number;
  limit?: number;
  backoff?: { baseMs: number; maxMs: number } | null;
  now?: () => Date;
  env?: Environment;
  repoDir?: string;
  storage?: JudgmentOutboxStorage;
  /**
   * The legacy sender ran inside a caller-held lock. Keep that default; pass
   * true to let the common core take the shared `<outboxDir>.sender.lock`.
   */
  acquireLock?: boolean;
}

/**
 * Deliver with the legacy option shape. The result has the legacy fields
 * (`status`, `delivered`, `failed`, `retryable`, `dead_lettered`, `deferred`,
 * `pending`, `last_error_code`) plus the common core's additive fields.
 */
export async function deliverJudgmentKnowledgeEventOutbox(
  options: LegacyJudgmentOutboxDeliveryOptions
): Promise<JudgmentOutboxDeliveryResult> {
  if (!options?.outboxDir) throw new TypeError('judgment outbox requires outboxDir');
  const env = options.env ?? (process.env as Environment);
  const paths = resolveJudgmentKnowledgeEventOutboxPaths({
    outboxDir: options.outboxDir,
    deadLetterDir: options.deadLetterDir,
    deliveryReceiptDir: options.deliveryReceiptDir ?? resolveJudgmentKnowledgeEventDeliveryReceiptPath({
      env,
      outboxDir: options.outboxDir,
      repoDir: options.repoDir
    })
  });
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const delivery = options.endpoint && typeof fetchImpl === 'function'
    ? createJudgmentKnowledgeEventOssDeliveryPort({
      endpoint: options.endpoint,
      internalApiKey: options.internalApiKey ?? null,
      serviceToken: options.serviceToken ?? null,
      organizationId: options.organizationId ?? null,
      organizationFromCredential: options.organizationFromCredential ?? false,
      fetchImpl
    })
    : undefined;
  return deliverCanonical({
    paths,
    delivery,
    storage: options.storage,
    maxAttempts: options.maxAttempts,
    limit: options.limit,
    backoff: options.backoff ?? null,
    now: options.now,
    acquireLock: options.acquireLock ?? false
  });
}

/** Network-free summary with the legacy `{ outboxDir, deadLetterDir }` shape. */
export function summarizeJudgmentKnowledgeEventOutbox(options: {
  outboxDir: string;
  deadLetterDir?: string;
  now?: () => Date;
  overdueAfterMs?: number;
  storage?: JudgmentOutboxStorage;
}): JudgmentOutboxSummary {
  if (!options?.outboxDir) throw new TypeError('judgment outbox requires outboxDir');
  const paths = resolveJudgmentKnowledgeEventOutboxPaths({
    outboxDir: options.outboxDir,
    deadLetterDir: options.deadLetterDir
  });
  return summarizeCanonical({
    paths,
    now: options.now,
    overdueAfterMs: options.overdueAfterMs,
    storage: options.storage
  });
}
