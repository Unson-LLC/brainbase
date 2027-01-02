import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  canonicalJson,
  processJudgmentHook,
  resolveLocalJudgment,
  runJudgmentHost,
  type JudgmentAcceptedRuntime,
  type JudgmentHostBinding,
  type JudgmentReceipt,
  type JudgmentRequest
} from '../src/judgment-host.js';

// Synthetic runtime pairs only. The digests are hashes of fixed test strings.
function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const runtime2419: JudgmentAcceptedRuntime = {
  runtime_version: 'judgment-runtime-2.4.19',
  manifest_digest: digest('synthetic-manifest-2.4.19')
};
const runtime2420: JudgmentAcceptedRuntime = {
  runtime_version: 'judgment-runtime-2.4.20',
  manifest_digest: digest('synthetic-manifest-2.4.20')
};
const baseBinding = {
  adapter_id: 'synthetic-org-host',
  adapter_version: '2',
  status: 'managed' as const,
  enforcement_level: 'host_contract' as const
};
const trustedBinding: JudgmentHostBinding = { ...baseBinding, acceptedRuntimes: [runtime2419, runtime2420] };
const otherBinding: JudgmentHostBinding = {
  ...baseBinding,
  adapter_id: 'synthetic-other-host',
  acceptedRuntimes: [runtime2420]
};

function planDigest(receipt: Record<string, unknown>): string {
  const plan = { ...receipt };
  delete plan.resolution_id;
  delete plan.resolved_at;
  delete plan.request_digest;
  delete plan.plan_digest;
  return digest(canonicalJson(plan));
}

/** Re-issues a local receipt as a synthetic organization runtime would, with a matching plan digest. */
function issueAs(
  receipt: JudgmentReceipt,
  runtime: JudgmentAcceptedRuntime | null,
  hostBinding: Record<string, unknown> = baseBinding
): JudgmentReceipt {
  const issued = {
    ...receipt,
    ...(runtime ?? {}),
    host_binding: hostBinding as unknown as JudgmentHostBinding
  } as unknown as Record<string, unknown>;
  return { ...issued, plan_digest: planDigest(issued) } as unknown as JudgmentReceipt;
}

function resolverFor(
  runtime: JudgmentAcceptedRuntime | null,
  hostBinding: Record<string, unknown> = baseBinding,
  mutate: (receipt: JudgmentReceipt) => JudgmentReceipt = (receipt) => receipt
) {
  return vi.fn(async (request: JudgmentRequest) => mutate(issueAs(
    await resolveLocalJudgment(request, {
      now: () => new Date('2026-12-30T00:00:00.000Z'),
      id: () => `synthetic-${request.turn_id}`
    }),
    runtime,
    hostBinding
  )));
}

const dirs: string[] = [];

async function journalEnv() {
  const root = await mkdtemp(join(tmpdir(), 'brainbase-judgment-accepted-runtimes-'));
  dirs.push(root);
  return { root, env: { BRAINBASE_JUDGMENT_JOURNAL_DIR: join(root, 'journal') } };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function start(
  runtime: JudgmentAcceptedRuntime | null,
  expectedHostBinding: JudgmentHostBinding | undefined,
  resolver = resolverFor(runtime)
) {
  const { root, env } = await journalEnv();
  return runJudgmentHost({
    prompt: 'この仕組みを説明して',
    session_id: 'accepted-runtimes-session',
    turn_id: 'turn-1',
    cwd: root
  }, { env, resolver, ...(expectedHostBinding ? { expectedHostBinding } : {}) });
}

describe('Judgment Host accepted runtime pairs', () => {
  it('keeps the portable-only behavior when acceptedRuntimes is omitted', async () => {
    const portable = await start(null, { ...baseBinding });
    expect(portable.receipt.runtime_version).toBe('portable-judgment-runtime-1.0.0');
    await expect(start(runtime2419, { ...baseBinding })).rejects.toThrow('judgment_receipt_runtime_mismatch');
    const { root, env } = await journalEnv();
    const local = await runJudgmentHost({
      prompt: 'この仕組みを説明して', session_id: 'accepted-runtimes-local', turn_id: 'turn-1', cwd: root
    }, { env });
    expect(local.receipt.host_binding.adapter_id).toBe('brainbase-local');
    expect(local.receipt.runtime_version).toBe('portable-judgment-runtime-1.0.0');
  });

  // Regression: before this change normalizeExpectedHostBinding dropped the list and both pairs failed.
  it.each([
    ['2.4.19', runtime2419],
    ['2.4.20', runtime2420]
  ])('accepts the configured %s pair', async (_label, runtime) => {
    const output = await start(runtime, trustedBinding);
    expect(output.receipt.runtime_version).toBe(runtime.runtime_version);
    expect(output.receipt.manifest_digest).toBe(runtime.manifest_digest);
  });

  it.each([
    ['version only', { runtime_version: runtime2419.runtime_version, manifest_digest: runtime2420.manifest_digest }],
    ['digest only', { runtime_version: 'judgment-runtime-2.4.21', manifest_digest: runtime2419.manifest_digest }],
    ['portable pair, not added automatically', null]
  ])('rejects a partial or unlisted pair (%s)', async (_label, runtime) => {
    await expect(start(runtime, trustedBinding)).rejects.toThrow('judgment_receipt_runtime_mismatch');
  });

  it('does not accept a pair configured for another binding', async () => {
    await expect(start(runtime2419, otherBinding, resolverFor(runtime2419, otherBinding)))
      .rejects.toThrow('judgment_receipt_runtime_mismatch');
  });

  it('ignores a runtime list the receipt declares about itself', async () => {
    const selfClaim = { ...baseBinding, acceptedRuntimes: [{ runtime_version: 'judgment-runtime-9.9.9', manifest_digest: digest('x') }] };
    const runtime = { runtime_version: 'judgment-runtime-9.9.9', manifest_digest: digest('x') };
    await expect(start(runtime, trustedBinding, resolverFor(runtime, selfClaim)))
      .rejects.toThrow('judgment_receipt_runtime_mismatch');
  });

  it('rejects a tampered plan for an accepted pair', async () => {
    const tampered = resolverFor(runtime2419, baseBinding, (receipt) => ({
      ...receipt,
      selected_dag_ids: [...receipt.selected_dag_ids, 'authority.v1']
    }));
    await expect(start(runtime2419, trustedBinding, tampered)).rejects.toThrow('judgment_receipt_plan_mismatch');
  });

  it.each([
    ['empty list', { ...baseBinding, acceptedRuntimes: [] }],
    ['not a list', { ...baseBinding, acceptedRuntimes: runtime2419 }],
    ['entry is not an object', { ...baseBinding, acceptedRuntimes: ['judgment-runtime-2.4.19'] }],
    ['missing digest', { ...baseBinding, acceptedRuntimes: [{ runtime_version: 'judgment-runtime-2.4.19' }] }],
    ['extra field', { ...baseBinding, acceptedRuntimes: [{ ...runtime2419, adapter_id: 'x' }] }],
    ['empty version', { ...baseBinding, acceptedRuntimes: [{ ...runtime2419, runtime_version: ' ' }] }],
    ['malformed digest', { ...baseBinding, acceptedRuntimes: [{ ...runtime2419, manifest_digest: 'ABC' }] }],
    ['duplicate version', {
      ...baseBinding,
      acceptedRuntimes: [runtime2419, { ...runtime2420, runtime_version: runtime2419.runtime_version }]
    }],
    ['default brainbase-local binding', {
      adapter_id: 'brainbase-local',
      adapter_version: '1',
      status: 'managed',
      enforcement_level: 'host_contract',
      acceptedRuntimes: [runtime2419]
    }]
  ])('fails closed on an invalid acceptedRuntimes config (%s)', async (_label, binding) => {
    const resolver = resolverFor(runtime2419);
    await expect(start(runtime2419, binding as unknown as JudgmentHostBinding, resolver))
      .rejects.toThrow('judgment_host_binding_config_invalid');
    expect(resolver).not.toHaveBeenCalled();
  });

  it('uses the same list for prior receipts, stored turn replay, PostToolUse, and Stop', async () => {
    const { root, env } = await journalEnv();
    const session = { session_id: 'accepted-runtimes-lifecycle', cwd: root };
    const first = resolverFor(runtime2419);
    const second = resolverFor(runtime2420);
    const options = (resolver: ReturnType<typeof resolverFor>) => ({ env, resolver, expectedHostBinding: trustedBinding });

    const turn1 = await processJudgmentHook({
      hook_event_name: 'UserPromptSubmit', prompt: 'Resolverを実装して', turn_id: 'turn-1', ...session
    }, options(first));
    const turn2 = await processJudgmentHook({
      hook_event_name: 'UserPromptSubmit', prompt: 'その形で続けて', turn_id: 'turn-2', ...session
    }, options(second));
    expect(turn1.receipt.runtime_version).toBe(runtime2419.runtime_version);
    expect(turn2.receipt.runtime_version).toBe(runtime2420.runtime_version);
    const priorRequest = second.mock.calls[0]?.[0] as JudgmentRequest;
    expect(priorRequest.conversation_context.prior_receipts).toHaveLength(1);

    const replayResolver = resolverFor(runtime2420);
    const replayed = await processJudgmentHook({
      hook_event_name: 'UserPromptSubmit', prompt: 'その形で続けて', turn_id: 'turn-2', ...session
    }, options(replayResolver));
    expect(replayResolver).not.toHaveBeenCalled();
    expect(replayed.receipt).toEqual(turn2.receipt);

    const identity = { turn_id: 'turn-2', ...session };
    const tool = await processJudgmentHook({
      hook_event_name: 'PostToolUse',
      tool_use_id: 'accepted-runtimes-tool-1',
      tool_name: 'search',
      tool_input: { query: 'brainbase' },
      tool_response: { content: [{ type: 'text', text: 'resolved' }] },
      ...identity
    }, options(replayResolver));
    const ownerLine = (turn2.hookSpecificOutput.additionalContext ?? '')
      .split('\n').find((line) => line.startsWith('🧠')) ?? '';
    const answer = [ownerLine, tool.systemMessage, '続けました。'].join('\n');
    const finalized = await processJudgmentHook({
      hook_event_name: 'Stop', last_assistant_message: answer, ...identity
    }, options(replayResolver));
    const finalizedAgain = await processJudgmentHook({
      hook_event_name: 'Stop', last_assistant_message: answer, ...identity
    }, options(replayResolver));
    expect(finalized).toEqual(finalizedAgain);

    const narrowed: JudgmentHostBinding = { ...baseBinding, acceptedRuntimes: [runtime2420] };
    await expect(processJudgmentHook({
      hook_event_name: 'UserPromptSubmit', prompt: '次へ進めて', turn_id: 'turn-3', ...session
    }, { env, resolver: resolverFor(runtime2420), expectedHostBinding: narrowed }))
      .rejects.toThrow('judgment_receipt_runtime_mismatch');
    await expect(processJudgmentHook({
      hook_event_name: 'Stop', last_assistant_message: answer, ...identity
    }, { env, resolver: replayResolver, expectedHostBinding: { ...baseBinding } }))
      .rejects.toThrow('judgment_receipt_runtime_mismatch');
  });
});
