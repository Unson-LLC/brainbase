import { dirname, resolve } from 'node:path';
import {
  createJudgmentKnowledgeEventOutboxSink,
  deliverJudgmentKnowledgeEventOutbox,
  summarizeJudgmentKnowledgeEventOutbox,
  resolveJudgmentKnowledgeEventOutboxPaths,
  type ResolveJudgmentOutboxPathsOptions,
  type JudgmentOutboxDeliveryOptions,
} from './judgment-event-outbox.js';

export { createJudgmentKnowledgeEventOssDeliveryPort } from './judgment-event-outbox-http.js';
export function resolveJudgmentKnowledgeEventOssPaths({
  env = process.env, varDir: callerVarDir, repoDir, root: callerRoot,
  outboxDir, deliveryReceiptDir, deadLetterDir, lockPath,
}: ResolveJudgmentOutboxPathsOptions & { env?: NodeJS.ProcessEnv; repoDir?: string } = {}) {
  // A caller-supplied state directory (`varDir` or `root`) is authoritative:
  // env directory overrides only apply when the caller named no state input.
  // `repoDir` remains a default that env may override.
  const callerStateDir = Boolean(callerVarDir || callerRoot);
  const envDir = (value: string | undefined) => (callerStateDir ? undefined : value || undefined);
  const journalDir = envDir(env.BRAINBASE_JUDGMENT_JOURNAL_DIR);
  const pathOptions = {
    root: callerRoot || repoDir,
    deadLetterDir,
    lockPath,
    varDir: callerVarDir || envDir(env.BRAINBASE_VAR_DIR)
      || (journalDir ? dirname(resolve(journalDir)) : undefined),
    outboxDir: outboxDir || envDir(env.BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR),
    deliveryReceiptDir: deliveryReceiptDir || envDir(env.BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPT_DIR)
      || envDir(env.BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPTS_DIR),
  };
  // Existing custom outboxes store their receipts beside the queue's state tree.
  return resolveJudgmentKnowledgeEventOutboxPaths(pathOptions.outboxDir
    ? { ...pathOptions, varDir: undefined, root: undefined }
    : pathOptions);
}

export type JudgmentKnowledgeEventOssConsumerOptions =
  Pick<JudgmentOutboxDeliveryOptions, 'storage' | 'now' | 'delivery'>
  & (
    | Pick<JudgmentOutboxDeliveryOptions, 'paths'>
    /**
     * Without `paths`, the state directory is an input: `varDir` (preferred),
     * `root`, explicit directories, or the same env fallbacks as
     * `resolveJudgmentKnowledgeEventOssPaths`. An explicit `varDir`/`root`
     * always wins over env directory fallbacks. Resolution fails at
     * construction when none is available.
     */
    | ({ paths?: undefined } & Parameters<typeof resolveJudgmentKnowledgeEventOssPaths>[0])
  );

/** Bind storage, paths and a caller-authorized delivery port once for the host. */
export function createJudgmentKnowledgeEventOssConsumer(options: JudgmentKnowledgeEventOssConsumerOptions) {
  const { paths: explicitPaths, storage, now, delivery, ...pathOptions } = options;
  const paths = explicitPaths ?? resolveJudgmentKnowledgeEventOssPaths(pathOptions);
  return {
    paths,
    delivery,
    ...createJudgmentKnowledgeEventOutboxSink({ paths, storage, now }),
    deliverPending(options: Omit<JudgmentOutboxDeliveryOptions, 'paths' | 'storage' | 'now'> = {}) {
      return deliverJudgmentKnowledgeEventOutbox({
        ...options, paths, storage, now, delivery: options.delivery ?? delivery,
      });
    },
    summarize() {
      return summarizeJudgmentKnowledgeEventOutbox({ paths, storage, now });
    },
  };
}
