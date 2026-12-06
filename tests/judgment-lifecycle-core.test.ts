import { createHash } from 'node:crypto';
import { createJudgmentHostOssResolver, createJudgmentLifecycleOssAdapter, createJudgmentLifecycleResolver } from '../src/judgment-host-oss-adapter.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  buildOwnerAudit,
  buildJudgmentRequest,
  resolveLocalJudgment,
  type ConversationMessage,
  type JudgmentReceipt,
  type JudgmentRequest
} from '../src/judgment-host.js';
import {
  assertCanonicalJudgmentRequest,
  buildJudgmentOwnerAudit,
  createJudgmentLifecycleCore,
  createJudgmentToolEvent,
  normalizeJudgmentRequest,
  type JudgmentLifecycleRequestInput,
  type JudgmentLifecycleEpisode,
  type JudgmentLifecycleFinalReceipt,
  type JudgmentLifecycleIdentity,
  type JudgmentLifecycleJournalPort,
  type JudgmentLifecyclePorts,
  type JudgmentLifecycleToolEvent
} from '../src/judgment-lifecycle-core.js';

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const messages: ConversationMessage[] = [
  { role: 'user', turn_id: 'turn-1', text: 'OSSのResolver Hostを実装する' },
  { role: 'assistant', turn_id: 'turn-1', text: '公開用のcoreを切り出します' }
];

const requestInput: JudgmentLifecycleRequestInput = {
  request: 'それでいい。修正して',
  turn_id: 'turn-2',
  session_ref: digest('session-core'),
  messages,
  runtime: { host: 'codex', model: 'test-model', permission_mode: 'never', project_binding: null },
  completeness: 'complete'
};

function requestWith(overrides: Partial<JudgmentLifecycleRequestInput> = {}): JudgmentRequest {
  return normalizeJudgmentRequest({
    ...requestInput,
    ...overrides,
    runtime: { ...requestInput.runtime, ...(overrides.runtime ?? {}) }
  });
}

function request(): JudgmentRequest {
  return requestWith();
}

async function expectRequestConflict(firstRequest: JudgmentRequest, changedRequest: JudgmentRequest): Promise<void> {
  const journal = new MemoryJournal();
  const resolver = vi.fn(async (value: JudgmentRequest) => receiptFor(value));
  const core = createJudgmentLifecycleCore({ journal, resolver: { resolve: resolver } });

  await core.start({ request: firstRequest, accepted_at: '2026-10-19T00:00:00.000Z' });
  await expect(core.start({ request: changedRequest, accepted_at: '2026-10-19T00:01:00.000Z' }))
    .rejects.toThrow('judgment_episode_request_conflict');
  expect(resolver).toHaveBeenCalledTimes(1);
}

async function receiptFor(value: JudgmentRequest): Promise<JudgmentReceipt> {
  return resolveLocalJudgment(value, {
    now: () => new Date('2026-10-19T00:00:00.000Z'),
    id: () => 'receipt-core'
  });
}

class MemoryJournal implements JudgmentLifecycleJournalPort {
  episode: JudgmentLifecycleEpisode | null = null;
  events: JudgmentLifecycleToolEvent[] = [];
  final: JudgmentLifecycleFinalReceipt | null = null;

  withLock<T>(_identity: JudgmentLifecycleIdentity, operation: () => T): T {
    return operation();
  }

  readEpisode(): JudgmentLifecycleEpisode | null {
    return this.episode;
  }

  writeEpisode(episode: JudgmentLifecycleEpisode): void {
    if (this.episode && this.episode.episode_digest !== episode.episode_digest) {
      throw new Error('memory_episode_conflict');
    }
    this.episode = episode;
  }

  readEvents(): readonly JudgmentLifecycleToolEvent[] {
    return [...this.events];
  }

  appendEvent(_identity: JudgmentLifecycleIdentity, event: JudgmentLifecycleToolEvent): void {
    this.events.push(event);
  }

  readFinal(): JudgmentLifecycleFinalReceipt | null {
    return this.final;
  }

  writeFinal(final: JudgmentLifecycleFinalReceipt): void {
    if (this.final && this.final.final_digest !== final.final_digest) throw new Error('memory_final_conflict');
    this.final = final;
  }
}

function portsFor(
  journal: MemoryJournal,
  receipt: JudgmentReceipt,
  transport?: JudgmentLifecyclePorts['transport']
): JudgmentLifecyclePorts {
  return {
    journal,
    resolver: { resolve: vi.fn(async () => receipt) },
    ...(transport ? { transport } : {})
  };
}

describe('portable judgment lifecycle core', () => {
  it('normalizes the same canonical request shape as the existing Host builder', () => {
    const normalized = normalizeJudgmentRequest({
      request: 'それでいい。修正して',
      turn_id: 'turn-2',
      session_ref: digest('session-core'),
      messages,
      runtime: { host: 'codex', model: 'test-model', permission_mode: 'never', project_binding: null },
      completeness: 'complete'
    });

    expect(normalized.conversation_context.messages).toHaveLength(3);
    expect(normalized.conversation_context.messages.at(-1)).toMatchObject({
      role: 'user',
      turn_id: 'turn-2',
      text: 'それでいい。修正して'
    });
    expect(assertCanonicalJudgmentRequest(normalized)).toEqual(normalized);

    const tampered = structuredClone(normalized);
    tampered.conversation_context.messages[0].text = '改変';
    expect(() => assertCanonicalJudgmentRequest(tampered)).toThrow('judgment_context_digest_mismatch');
  });

  it('matches the existing Host builder when the Host supplies its trusted transcript', () => {
    const journalDir = mkdtempSync(join(tmpdir(), 'judgment-lifecycle-core-'));
    try {
      const hostRequest = buildJudgmentRequest({
        prompt: 'それでいい。修正して',
        turn_id: 'turn-2',
        session_id: 'session-core',
        model: 'test-model',
        permission_mode: 'never',
        cwd: '/tmp'
      }, {
        env: {
          BRAINBASE_JUDGMENT_PROJECT_CODE: 'fixture-project',
          BRAINBASE_JUDGMENT_JOURNAL_DIR: journalDir
        },
        trustedConversationMessages: messages
      });
      const portableRequest = normalizeJudgmentRequest({
        request: hostRequest.request,
        turn_id: hostRequest.turn_id,
        project_code: hostRequest.project_code,
        session_ref: hostRequest.conversation_context.session_ref,
        messages,
        runtime: hostRequest.conversation_context.runtime,
        instruction_bindings: hostRequest.conversation_context.instruction_bindings,
        completeness: hostRequest.conversation_context.completeness
      });
      expect(hostRequest.project_code).toBe('fixture-project');
      expect(portableRequest).toEqual(hostRequest);
    } finally {
      rmSync(journalDir, { recursive: true, force: true });
    }
  });

  it('keeps owner audit rendering identical to the existing Host contract', async () => {
    const value = request();
    const receipt = await receiptFor(value);
    expect(buildJudgmentOwnerAudit(value, receipt)).toEqual(buildOwnerAudit(value, receipt));
  });

  it('builds deterministic event fingerprints and digests without Host I/O', () => {
    const input = {
      session_ref: 'session-ref',
      turn_id: 'turn-1',
      sequence: 1,
      recorded_at: '2026-10-19T00:00:00.000Z',
      tool_use_id: 'tool-1',
      tool_name: 'mcp__brainbase__search',
      tool_input: { query: 'resolver' },
      tool_response: { content: [{ type: 'text', text: 'ok' }] },
      audit_kind: 'search' as const,
      success: true,
      satisfies: ['knowledge.resolve'],
      display_line: '📚 Brainbase検索: 「resolver」→ 正常応答を確認 ✓'
    };
    const first = createJudgmentToolEvent(input);
    const second = createJudgmentToolEvent(input);
    expect(second).toEqual(first);
    expect(first.event_fingerprint).toMatch(/^[a-f0-9]{64}$/u);
    expect(first.event_digest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it('reuses an adopted episode, detects event replay/conflict, and finalizes through ports', async () => {
    const value = request();
    const receipt = await receiptFor(value);
    const journal = new MemoryJournal();
    const enqueueFinalized = vi.fn(async () => undefined);
    const ports = portsFor(journal, receipt, { enqueueFinalized });
    const resolver = ports.resolver.resolve as ReturnType<typeof vi.fn>;
    const core = createJudgmentLifecycleCore(ports);

    const firstEpisode = await core.start({ request: value, accepted_at: '2026-10-19T00:00:00.000Z' });
    const replayEpisode = await core.start({ request: value, accepted_at: '2026-10-19T00:01:00.000Z' });
    expect(replayEpisode).toEqual(firstEpisode);
    expect(resolver).toHaveBeenCalledTimes(1);

    const eventInput = {
      identity: { session_ref: value.conversation_context.session_ref, turn_id: value.turn_id },
      eligible: true,
      recorded_at: '2026-10-19T00:02:00.000Z',
      tool_use_id: 'tool-1',
      tool_name: 'mcp__brainbase__search',
      tool_input: { query: 'resolver' },
      tool_response: { content: [{ type: 'text', text: 'ok' }] },
      audit_kind: 'search' as const,
      success: true,
      satisfies: ['knowledge.resolve'],
      display_line: '📚 Brainbase検索: 「resolver」→ 正常応答を確認 ✓'
    };
    const event = await core.recordToolEvent(eventInput);
    expect(await core.recordToolEvent(eventInput)).toEqual(event);
    await expect(core.recordToolEvent({ ...eventInput, tool_response: { content: [] } }))
      .rejects.toThrow('judgment_tool_event_conflict');

    const blocked = await core.finalize({
      identity: eventInput.identity,
      finalized_at: '2026-10-19T00:03:00.000Z',
      answer: '本文',
      audit: { complete: false, line_count: 0, reason: '監査行を補ってください' }
    });
    expect(blocked).toEqual({ decision: 'block', block_kind: 'audit_repair', reason: '監査行を補ってください' });
    expect(journal.final).toBeNull();

    const final = await core.finalize({
      identity: eventInput.identity,
      finalized_at: '2026-10-19T00:04:00.000Z',
      answer: '本文',
      audit: { complete: true, line_count: 2 }
    });
    expect(final).toMatchObject({
      schema_version: 'brainbase-judgment-final-v1',
      event_count: 1,
      owner_audit_complete: true,
      owner_audit_line_count: 2
    });
    expect(await core.finalize({
      identity: eventInput.identity,
      finalized_at: '2026-10-19T00:05:00.000Z',
      answer: '本文',
      audit: { complete: true, line_count: 2 }
    })).toEqual(final);
    expect(enqueueFinalized).toHaveBeenCalledTimes(2);
  });

  it('rejects a replay when project scope changes', async () => {
    await expectRequestConflict(
      requestWith({ project_code: 'project-a' }),
      requestWith({ project_code: 'project-b' })
    );
  });

  it('rejects a replay when project scope is omitted', async () => {
    await expectRequestConflict(
      requestWith({ project_code: 'project-a' }),
      requestWith()
    );
  });

  it('rejects a replay when another request field changes', async () => {
    await expectRequestConflict(
      requestWith(),
      requestWith({ request: '別の依頼' })
    );
  });

  it('rejects a stored adoption whose request no longer matches its receipt', async () => {
    const value = requestWith({ project_code: 'project-a' });
    const journal = new MemoryJournal();
    const resolver = vi.fn(async (input: JudgmentRequest) => receiptFor(input));
    const core = createJudgmentLifecycleCore({ journal, resolver: { resolve: resolver } });

    await core.start({ request: value, accepted_at: '2026-10-19T00:00:00.000Z' });
    if (!journal.episode) throw new Error('test fixture missing episode');
    const corrupted = structuredClone(journal.episode);
    corrupted.adoption.request = { ...corrupted.adoption.request, project_code: 'project-b' };
    journal.episode = corrupted;

    await expect(core.start({ request: value, accepted_at: '2026-10-19T00:01:00.000Z' }))
      .rejects.toThrow('judgment_receipt_request_mismatch');
    expect(resolver).toHaveBeenCalledTimes(1);
  });
});

describe('judgment host compatibility adapter', () => {
  it('uses the injected resolver and journal for a normalized hook', async () => {
    const journal = new MemoryJournal();
    const resolveLocalJudgment = vi.fn(receiptFor);
    const resolveBeforeModel = createJudgmentHostOssResolver({ oss: { resolveLocalJudgment } });
    const adapter = createJudgmentLifecycleOssAdapter({
      journal, resolver: createJudgmentLifecycleResolver(resolveBeforeModel),
    });
    const input = {
      hookEventName: 'UserPromptSubmit' as const,
      request: request(),
      accepted_at: '2026-10-19T00:00:00.000Z',
    };
    const episode = await adapter.processJudgmentHook(input);
    expect(episode).toEqual(journal.episode);
    expect(await adapter.processJudgmentHook(input)).toEqual(episode);
    expect(resolveLocalJudgment).toHaveBeenCalledTimes(1);
  });

  it('rejects a resolver receipt for a different turn before adoption', async () => {
    const wrong = await receiptFor(requestWith({ turn_id: 'wrong-turn' }));
    const resolve = createJudgmentHostOssResolver({ oss: { resolveLocalJudgment: async () => wrong } });
    await expect(resolve(request())).rejects.toThrow('judgment_receipt_turn_mismatch');
  });
});
