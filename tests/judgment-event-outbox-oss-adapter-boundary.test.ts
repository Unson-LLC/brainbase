import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createJudgmentKnowledgeEventOssConsumer,
  createJudgmentKnowledgeEventOssDeliveryPort,
  resolveJudgmentKnowledgeEventOssPaths,
} from '../src/judgment-event-outbox-oss-adapter.js';
import { createJudgmentKnowledgeEventOssDeliveryPort as httpDeliveryPort } from '../src/judgment-event-outbox-http.js';
import {
  JUDGMENT_EVENT_DELIVERY_RECEIPT_SCHEMA_VERSION,
  JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
  resolveJudgmentKnowledgeEventOutboxPaths,
  type JudgmentOutboxDeliveryPort,
  type JudgmentOutboxPostAck,
} from '../src/judgment-event-outbox.js';
import type { JudgmentKnowledgeEvent } from '../src/judgment-event-adapter.js';

// Synthetic data only: temp directories, stub delivery ports and a stub fetch.
// No network, database or real credentials are touched.

const ENV_KEYS = [
  'BRAINBASE_VAR_DIR',
  'BRAINBASE_JUDGMENT_JOURNAL_DIR',
  'BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR',
  'BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPT_DIR',
  'BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPTS_DIR',
] as const;

const FIXED_NOW = new Date('2026-12-18T00:00:00.000Z');
const ENDPOINT = 'https://knowledge.invalid/api/knowledge/events';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'judgment-oss-adapter-boundary-'));
  // Neutralize any host env so the process.env default cannot leak into cases.
  for (const key of ENV_KEYS) vi.stubEnv(key, '');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function syntheticEvent(eventId = 'evt-boundary-1', projectCode = 'synthetic'): JudgmentKnowledgeEvent {
  return {
    schema_version: 'knowledge_event.v1',
    contract_version: 'knowledge_event.v1',
    event_id: eventId,
    occurred_at: '2026-12-18T00:00:00.000Z',
    captured_at: '2026-12-18T00:00:00.000Z',
    source: { type: 'codex_judgment', ref: 'session-x:turn-1' },
    subject: { type: 'judgment_episode', id: 'episode-x' },
    decision_authority: { kind: 'judgment_receipt', authorized: false, graph_promotion_allowed: false },
    applicability_scope: { scope: 'judgment_episode', project_code: projectCode },
    permission_snapshot: { knowledge_registration: true, external_action: false },
    source_pointer: { uri: 'codex://threads/session-x#turn=turn-1' },
    body_hash: 'body-hash-x',
    parent_episode_id: 'episode-x',
    payload: { summary: 'Synthetic boundary event.' },
  };
}

function stubPort(label = 'bound') {
  const calls: string[] = [];
  const port: JudgmentOutboxDeliveryPort = {
    post: vi.fn(async (event: JudgmentKnowledgeEvent): Promise<JudgmentOutboxPostAck> => {
      calls.push(`${label}:post:${event.event_id}`);
      return { event_id: event.event_id, candidate_id: `cand-${label}`, http_status: 202, received_at: FIXED_NOW.toISOString() };
    }),
    readback: vi.fn(async ({ event, post }) => {
      calls.push(`${label}:readback:${event.event_id}`);
      return {
        schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
        event_id: event.event_id,
        candidate_id: post.candidate_id,
        processing_stage: 'retrievable' as const,
        semantic_state: 'active' as const,
        readback_at: FIXED_NOW.toISOString(),
      };
    }),
  };
  return { port, calls };
}

describe('resolveJudgmentKnowledgeEventOssPaths', () => {
  it('lays out the queue, dead-letter, receipts and lock under an injected varDir', () => {
    const varDir = join(root, 'var');
    expect(resolveJudgmentKnowledgeEventOssPaths({ varDir, env: {} })).toEqual({
      outboxDir: join(varDir, 'knowledge-event-outbox', 'codex-judgment'),
      deadLetterDir: join(varDir, 'knowledge-event-dead-letter', 'codex-judgment'),
      deliveryReceiptDir: join(varDir, 'knowledge-event-delivery-receipt', 'codex-judgment'),
      lockPath: `${join(varDir, 'knowledge-event-outbox', 'codex-judgment')}.sender.lock`,
    });
  });

  it('uses <root>/var for root and for repoDir when no env override exists', () => {
    const expected = resolveJudgmentKnowledgeEventOutboxPaths({ varDir: join(root, 'var') });
    expect(resolveJudgmentKnowledgeEventOssPaths({ root, env: {} })).toEqual(expected);
    expect(resolveJudgmentKnowledgeEventOssPaths({ repoDir: root, env: {} })).toEqual(expected);
  });

  it('prefers root over repoDir when both are given', () => {
    const other = join(root, 'other-repo');
    expect(resolveJudgmentKnowledgeEventOssPaths({ root, repoDir: other, env: {} }))
      .toEqual(resolveJudgmentKnowledgeEventOutboxPaths({ root }));
  });

  it('falls back to BRAINBASE_VAR_DIR, then to the parent of the journal dir', () => {
    const envVar = join(root, 'env-var');
    const journalParent = join(root, 'journal-parent');
    expect(resolveJudgmentKnowledgeEventOssPaths({ env: { BRAINBASE_VAR_DIR: envVar } }))
      .toEqual(resolveJudgmentKnowledgeEventOutboxPaths({ varDir: envVar }));
    expect(resolveJudgmentKnowledgeEventOssPaths({
      env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(journalParent, 'journal') },
    })).toEqual(resolveJudgmentKnowledgeEventOutboxPaths({ varDir: journalParent }));
    // BRAINBASE_VAR_DIR wins over the journal-derived directory.
    expect(resolveJudgmentKnowledgeEventOssPaths({
      env: { BRAINBASE_VAR_DIR: envVar, BRAINBASE_JUDGMENT_JOURNAL_DIR: join(journalParent, 'journal') },
    })).toEqual(resolveJudgmentKnowledgeEventOutboxPaths({ varDir: envVar }));
  });

  it('lets env BRAINBASE_VAR_DIR override repoDir (repoDir is only a default)', () => {
    const envVar = join(root, 'env-var');
    expect(resolveJudgmentKnowledgeEventOssPaths({ repoDir: root, env: { BRAINBASE_VAR_DIR: envVar } }))
      .toEqual(resolveJudgmentKnowledgeEventOutboxPaths({ varDir: envVar }));
  });

  it('keeps receipts and dead letters beside an env-provided outbox, ignoring repoDir', () => {
    const outboxDir = join(root, 'custom-state', 'queue', 'events');
    const paths = resolveJudgmentKnowledgeEventOssPaths({
      repoDir: join(root, 'repo'),
      env: { BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR: outboxDir, BRAINBASE_VAR_DIR: join(root, 'env-var') },
    });
    expect(paths).toEqual({
      outboxDir,
      deadLetterDir: join(root, 'custom-state', 'knowledge-event-dead-letter', 'events'),
      deliveryReceiptDir: join(root, 'custom-state', 'knowledge-event-delivery-receipt', 'events'),
      lockPath: `${outboxDir}.sender.lock`,
    });
  });

  it('reads the receipt dir from the singular env key first, then the plural alias', () => {
    const base = { BRAINBASE_VAR_DIR: join(root, 'env-var') };
    const singular = join(root, 'receipts-singular');
    const plural = join(root, 'receipts-plural');
    expect(resolveJudgmentKnowledgeEventOssPaths({
      env: { ...base, BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPTS_DIR: plural },
    }).deliveryReceiptDir).toBe(plural);
    expect(resolveJudgmentKnowledgeEventOssPaths({
      env: {
        ...base,
        BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPT_DIR: singular,
        BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPTS_DIR: plural,
      },
    }).deliveryReceiptDir).toBe(singular);
  });

  it('ignores every env directory once the caller names varDir or root', () => {
    const env = {
      BRAINBASE_VAR_DIR: join(root, 'env-var'),
      BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'env-journal', 'journal'),
      BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR: join(root, 'env-outbox', 'q', 'events'),
      BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPT_DIR: join(root, 'env-receipts'),
      BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPTS_DIR: join(root, 'env-receipts-plural'),
    };
    const varDir = join(root, 'caller-var');
    expect(resolveJudgmentKnowledgeEventOssPaths({ varDir, env }))
      .toEqual(resolveJudgmentKnowledgeEventOutboxPaths({ varDir }));
    expect(resolveJudgmentKnowledgeEventOssPaths({ root, env }))
      .toEqual(resolveJudgmentKnowledgeEventOutboxPaths({ root }));
  });

  it('reads process.env by default and still lets a caller varDir win over it', () => {
    const envVar = join(root, 'process-env-var');
    vi.stubEnv('BRAINBASE_VAR_DIR', envVar);
    vi.stubEnv('BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR', '');
    expect(resolveJudgmentKnowledgeEventOssPaths())
      .toEqual(resolveJudgmentKnowledgeEventOutboxPaths({ varDir: envVar }));
    const varDir = join(root, 'caller-var');
    expect(resolveJudgmentKnowledgeEventOssPaths({ varDir }))
      .toEqual(resolveJudgmentKnowledgeEventOutboxPaths({ varDir }));
  });

  it('treats empty-string env values as unset', () => {
    expect(() => resolveJudgmentKnowledgeEventOssPaths({
      env: {
        BRAINBASE_VAR_DIR: '',
        BRAINBASE_JUDGMENT_JOURNAL_DIR: '',
        BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR: '',
      },
    })).toThrow('judgment outbox requires varDir, root, or outboxDir');
  });

  it('roots receipts beside an explicit outboxDir even when varDir is also given', () => {
    // Current spec: a custom outbox owns its state tree; varDir/root are dropped.
    const outboxDir = join(root, 'explicit', 'queue', 'events');
    const paths = resolveJudgmentKnowledgeEventOssPaths({ varDir: join(root, 'caller-var'), outboxDir, env: {} });
    expect(paths.outboxDir).toBe(outboxDir);
    expect(paths.deliveryReceiptDir).toBe(join(root, 'explicit', 'knowledge-event-delivery-receipt', 'events'));
    expect(paths.deadLetterDir).toBe(join(root, 'explicit', 'knowledge-event-dead-letter', 'events'));
  });

  it('passes explicit deadLetterDir, deliveryReceiptDir and lockPath through unchanged', () => {
    const explicit = {
      deadLetterDir: join(root, 'dl'),
      deliveryReceiptDir: join(root, 'rc'),
      lockPath: join(root, 'sender.lock'),
    };
    expect(resolveJudgmentKnowledgeEventOssPaths({ varDir: join(root, 'var'), ...explicit, env: {} }))
      .toMatchObject(explicit);
  });

  it('fails loudly when no state directory can be resolved', () => {
    expect(() => resolveJudgmentKnowledgeEventOssPaths({ env: {} }))
      .toThrow('judgment outbox requires varDir, root, or outboxDir');
  });
});

describe('createJudgmentKnowledgeEventOssConsumer', () => {
  it('returns the caller paths object as-is and binds the delivery port', () => {
    const paths = resolveJudgmentKnowledgeEventOutboxPaths({ varDir: join(root, 'var') });
    const { port } = stubPort();
    const consumer = createJudgmentKnowledgeEventOssConsumer({ paths, delivery: port });
    expect(consumer.paths).toBe(paths);
    expect(consumer.delivery).toBe(port);
    expect(typeof consumer.enqueue).toBe('function');
    expect(typeof consumer.deliverPending).toBe('function');
    expect(typeof consumer.summarize).toBe('function');
  });

  it('resolves paths from the same inputs as resolveJudgmentKnowledgeEventOssPaths', () => {
    const env = { BRAINBASE_VAR_DIR: join(root, 'env-var') };
    expect(createJudgmentKnowledgeEventOssConsumer({ env }).paths)
      .toEqual(resolveJudgmentKnowledgeEventOssPaths({ env }));
    expect(createJudgmentKnowledgeEventOssConsumer({ repoDir: root, env: {} }).paths)
      .toEqual(resolveJudgmentKnowledgeEventOssPaths({ repoDir: root, env: {} }));
    expect(() => createJudgmentKnowledgeEventOssConsumer({ env: {} }))
      .toThrow('judgment outbox requires varDir, root, or outboxDir');
  });

  it('does not touch the filesystem at construction time', async () => {
    createJudgmentKnowledgeEventOssConsumer({ varDir: join(root, 'var'), env: {} });
    expect(await readdir(root)).toEqual([]);
  });

  it('reports unavailable and keeps the queue when no delivery port is bound', async () => {
    const consumer = createJudgmentKnowledgeEventOssConsumer({ varDir: root, env: {}, now: () => FIXED_NOW });
    expect(consumer.enqueue(syntheticEvent())).toMatchObject({ status: 'queued' });
    expect(await consumer.deliverPending()).toEqual({
      status: 'unavailable', delivered: 0, failed: 0, retryable: 1, dead_lettered: 0, pending: 1,
    });
    expect(await readdir(consumer.paths.outboxDir)).toHaveLength(1);
    expect(consumer.summarize()).toMatchObject({ failing: 0 });
  });

  it('delivers through the bound port and writes a receipt under the resolved receipt dir', async () => {
    const { port, calls } = stubPort();
    const consumer = createJudgmentKnowledgeEventOssConsumer({
      varDir: root, env: {}, delivery: port, now: () => FIXED_NOW,
    });
    const event = syntheticEvent();
    consumer.enqueue(event);

    expect(await consumer.deliverPending()).toMatchObject({ status: 'processed', delivered: 1, failed: 0 });
    expect(calls).toEqual(['bound:post:evt-boundary-1', 'bound:readback:evt-boundary-1']);
    expect(port.post).toHaveBeenCalledWith(event);
    expect(await readdir(consumer.paths.outboxDir)).toEqual([]);

    const receipt = JSON.parse(await readFile(join(consumer.paths.deliveryReceiptDir, 'evt-boundary-1.json'), 'utf8'));
    expect(receipt).toMatchObject({
      schema_version: JUDGMENT_EVENT_DELIVERY_RECEIPT_SCHEMA_VERSION,
      status: 'confirmed',
      event_id: 'evt-boundary-1',
      candidate_id: 'cand-bound',
      project_code: 'synthetic',
      confirmed_at: FIXED_NOW.toISOString(),
    });
  });

  it('lets a per-call delivery port override the bound one', async () => {
    const bound = stubPort('bound');
    const override = stubPort('override');
    const consumer = createJudgmentKnowledgeEventOssConsumer({ varDir: root, env: {}, delivery: bound.port });
    consumer.enqueue(syntheticEvent());

    expect(await consumer.deliverPending({ delivery: override.port })).toMatchObject({ delivered: 1 });
    expect(bound.calls).toEqual([]);
    expect(override.calls).toEqual(['override:post:evt-boundary-1', 'override:readback:evt-boundary-1']);
    expect(consumer.delivery).toBe(bound.port);
  });

  it('forwards delivery options such as limit and allowedProjectCodes to the core', async () => {
    const { port, calls } = stubPort();
    const consumer = createJudgmentKnowledgeEventOssConsumer({ varDir: root, env: {}, delivery: port });
    consumer.enqueue(syntheticEvent('evt-a', 'allowed'));
    consumer.enqueue(syntheticEvent('evt-b', 'blocked'));

    expect(await consumer.deliverPending({ allowedProjectCodes: ['allowed'] }))
      .toMatchObject({ delivered: 1, deferred: 1, out_of_scope: 1 });
    expect(calls).toEqual(['bound:post:evt-a', 'bound:readback:evt-a']);
    expect(await readdir(consumer.paths.outboxDir)).toHaveLength(1);

    consumer.enqueue(syntheticEvent('evt-c', 'allowed'));
    consumer.enqueue(syntheticEvent('evt-d', 'allowed'));
    calls.length = 0;
    expect(await consumer.deliverPending({ limit: 1 })).toMatchObject({ delivered: 1 });
    expect(calls).toHaveLength(2);
  });

  it('records a failing port as retryable and surfaces it in summarize()', async () => {
    const port: JudgmentOutboxDeliveryPort = {
      post: vi.fn(async () => {
        throw Object.assign(new Error('synthetic transport down'), {
          code: 'knowledge_event_delivery_transport_failed', phase: 'post', transport: true,
        });
      }),
      readback: vi.fn(),
    };
    const consumer = createJudgmentKnowledgeEventOssConsumer({
      varDir: root, env: {}, delivery: port, now: () => FIXED_NOW,
    });
    consumer.enqueue(syntheticEvent());

    expect(await consumer.deliverPending()).toMatchObject({
      status: 'processed', delivered: 0, failed: 1, dead_lettered: 0,
      last_error_code: 'knowledge_event_delivery_transport_failed',
    });
    expect(port.readback).not.toHaveBeenCalled();
    expect(await readdir(consumer.paths.outboxDir)).toHaveLength(1);
    expect(consumer.summarize()).toMatchObject({
      failing: 1,
      pending: 1, dead_lettered: 0, last_error_code: 'knowledge_event_delivery_transport_failed',
    });
  });
});

describe('createJudgmentKnowledgeEventOssDeliveryPort (re-exported boundary)', () => {
  function stubFetch(responder: (url: string, init: RequestInit) => unknown) {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return responder(url, init);
    });
    return { fetchImpl, requests };
  }

  function okJson(body: unknown, status = 200) {
    return { ok: true, status, json: async () => body };
  }

  it('re-exports the HTTP adapter factory unchanged', () => {
    expect(createJudgmentKnowledgeEventOssDeliveryPort).toBe(httpDeliveryPort);
  });

  it('carries credentials and organization only through the port, end to end via the consumer', async () => {
    const { fetchImpl, requests } = stubFetch((url, init) => {
      if (init.method === 'POST') {
        return okJson({ event_id: 'evt-boundary-1', candidate_id: 'cand-http' }, 202);
      }
      return okJson({
        schema_version: JUDGMENT_EVENT_READBACK_SCHEMA_VERSION,
        event_id: 'evt-boundary-1',
        candidate_id: 'cand-http',
        processing_stage: 'retrievable',
        semantic_state: 'active',
      });
    });
    const delivery = createJudgmentKnowledgeEventOssDeliveryPort({
      endpoint: ENDPOINT,
      organizationId: 'org-synthetic',
      serviceToken: 'synthetic-token',
      fetchImpl,
    });
    const consumer = createJudgmentKnowledgeEventOssConsumer({ varDir: root, env: {}, delivery, now: () => FIXED_NOW });
    consumer.enqueue(syntheticEvent());

    expect(await consumer.deliverPending()).toMatchObject({ delivered: 1, failed: 0 });
    expect(requests).toHaveLength(2);
    expect(requests[0].url).toBe(ENDPOINT);
    expect(requests[0].init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer synthetic-token',
      'x-brainbase-organization-id': 'org-synthetic',
    });
    expect(JSON.parse(String(requests[0].init.body))).toMatchObject({ event_id: 'evt-boundary-1' });
    expect(requests[1].init.method).toBe('GET');
    expect(requests[1].url)
      .toBe('https://knowledge.invalid/api/knowledge/cycles/evt-boundary-1?project_code=synthetic');

    // Neither credentials nor tenant context leak into the on-disk receipt.
    const receiptText = await readFile(join(consumer.paths.deliveryReceiptDir, 'evt-boundary-1.json'), 'utf8');
    expect(receiptText).not.toContain('synthetic-token');
    expect(receiptText).not.toContain('org-synthetic');
  });

  it('prefers the internal API key over a service token', async () => {
    const { fetchImpl, requests } = stubFetch(() => okJson({ event_id: 'evt-boundary-1', candidate_id: 'c' }));
    const port = createJudgmentKnowledgeEventOssDeliveryPort({
      endpoint: ENDPOINT, internalApiKey: 'synthetic-key', serviceToken: 'synthetic-token',
      organizationFromCredential: true, fetchImpl,
    });
    await port.post(syntheticEvent());
    expect(requests[0].init.headers).toEqual({
      'Content-Type': 'application/json',
      'x-internal-api-key': 'synthetic-key',
    });
  });

  it('rejects before fetch when organization context is missing, keeping the event queued', async () => {
    const { fetchImpl } = stubFetch(() => okJson({}));
    const delivery = createJudgmentKnowledgeEventOssDeliveryPort({ endpoint: ENDPOINT, fetchImpl });
    await expect(delivery.post(syntheticEvent())).rejects.toMatchObject({
      code: 'knowledge_event_organization_context_required', phase: 'post',
    });
    expect(fetchImpl).not.toHaveBeenCalled();

    const consumer = createJudgmentKnowledgeEventOssConsumer({ varDir: root, env: {}, delivery });
    consumer.enqueue(syntheticEvent());
    expect(await consumer.deliverPending()).toMatchObject({
      delivered: 0, failed: 1, dead_lettered: 0,
      last_error_code: 'knowledge_event_organization_context_required',
    });
    expect(await readdir(consumer.paths.outboxDir)).toHaveLength(1);
  });

  it('rejects an event whose organization conflicts with the port before fetch', async () => {
    const { fetchImpl } = stubFetch(() => okJson({}));
    const port = createJudgmentKnowledgeEventOssDeliveryPort({
      endpoint: ENDPOINT, organizationId: 'org-a', fetchImpl,
    });
    const event = { ...syntheticEvent(), organization_id: 'org-b' } as JudgmentKnowledgeEvent;
    await expect(port.post(event)).rejects.toMatchObject({ code: 'knowledge_event_organization_context_conflict' });
    await expect(port.readback({ event, post: { event_id: event.event_id, candidate_id: 'c', received_at: '' } }))
      .rejects.toMatchObject({ code: 'knowledge_event_organization_context_conflict', phase: 'readback' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('maps a thrown fetch and a missing fetch to a transport failure', async () => {
    const throwing = createJudgmentKnowledgeEventOssDeliveryPort({
      endpoint: ENDPOINT, organizationId: 'org', fetchImpl: vi.fn(async () => { throw new Error('offline'); }),
    });
    await expect(throwing.post(syntheticEvent())).rejects.toMatchObject({
      code: 'knowledge_event_delivery_transport_failed', phase: 'post', transport: true,
    });
    const missing = createJudgmentKnowledgeEventOssDeliveryPort({
      endpoint: ENDPOINT, organizationId: 'org', fetchImpl: null as unknown as typeof fetch,
    });
    await expect(missing.post(syntheticEvent())).rejects.toMatchObject({
      code: 'knowledge_event_delivery_transport_failed', transport: true,
    });
  });

  it('rejects a post ack whose event_id does not match', async () => {
    const { fetchImpl } = stubFetch(() => okJson({ event_id: 'other', candidate_id: 'c' }));
    const port = createJudgmentKnowledgeEventOssDeliveryPort({ endpoint: ENDPOINT, organizationId: 'org', fetchImpl });
    await expect(port.post(syntheticEvent())).rejects.toMatchObject({
      code: 'knowledge_event_delivery_ack_identity_mismatch', phase: 'post',
    });
  });
});
