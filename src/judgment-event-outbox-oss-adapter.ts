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
  env = process.env, varDir = env.BRAINBASE_VAR_DIR, repoDir, root = repoDir,
  outboxDir, deliveryReceiptDir, deadLetterDir, lockPath,
}: ResolveJudgmentOutboxPathsOptions & { env?: NodeJS.ProcessEnv; repoDir?: string } = {}) {
  const journalDir = env.BRAINBASE_JUDGMENT_JOURNAL_DIR;
  const pathOptions = {
    root,
    deadLetterDir,
    lockPath,
    varDir: varDir || (journalDir ? dirname(resolve(journalDir)) : undefined),
    outboxDir: outboxDir || env.BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR || undefined,
    deliveryReceiptDir: deliveryReceiptDir || env.BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPT_DIR
      || env.BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPTS_DIR || undefined,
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
     * `resolveJudgmentKnowledgeEventOssPaths`. Resolution fails at construction
     * when none is available.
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
