import {
  deliverJudgmentKnowledgeEventOutbox,
  type JudgmentOutboxDeliveryOptions,
  type JudgmentOutboxDeliveryPort,
} from './judgment-event-outbox.js';

export interface LocalKnowledgeDeliveryRecoveryOptions extends Omit<JudgmentOutboxDeliveryOptions, 'acquireLock'> {
  /** The host supplies the owner queue and a destination that deduplicates by event identity. */
  delivery: JudgmentOutboxDeliveryPort;
  intervalMs?: number;
  onError?: (error: unknown) => void;
}

/**
 * Drain once before returning, then schedule another pass after each completed
 * drain. The outbox lock also coordinates with senders in other processes.
 */
export async function startLocalKnowledgeDeliveryRecovery({
  intervalMs = 30_000,
  backoff = { baseMs: 30_000, maxMs: 15 * 60_000 },
  onError = (error) => console.error('[brainbase] Knowledge delivery recovery failed', error),
  ...options
}: LocalKnowledgeDeliveryRecoveryOptions): Promise<() => void> {
  if (!Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > 2_147_483_647) {
    throw new RangeError('Knowledge delivery recovery requires a valid intervalMs.');
  }

  const drain = () => deliverJudgmentKnowledgeEventOutbox({ ...options, backoff, acquireLock: true });
  await drain();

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
