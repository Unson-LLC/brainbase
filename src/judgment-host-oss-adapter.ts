import {
  resolveLocalJudgment, verifyLocalJudgmentReceipt,
  type JudgmentHostBinding, type JudgmentRequest,
} from './judgment-host.js';
import {
  createJudgmentLifecycleCore,
  type JudgmentLifecycleCore, type JudgmentLifecyclePorts, type JudgmentLifecycleResolverPort,
} from './judgment-lifecycle-core.js';
import type { JudgmentManagementResult } from './judgment-host-contract.js';

export function createJudgmentHostOssResolutionCore({
  oss = { resolveLocalJudgment }, expectedHostBinding, now, id,
}: {
  oss?: { resolveLocalJudgment: typeof resolveLocalJudgment };
  expectedHostBinding?: JudgmentHostBinding;
  now?: () => Date;
  id?: () => string;
} = {}) {
  return Object.freeze({
    async resolveBeforeModel(request: JudgmentRequest, { signal }: { signal?: AbortSignal } = {}) {
      if (signal?.aborted) throw new Error('judgment_host_aborted');
      const candidate = await oss.resolveLocalJudgment(request, { now, id });
      if (signal?.aborted) throw new Error('judgment_host_aborted');
      const receipt = verifyLocalJudgmentReceipt(candidate, request, expectedHostBinding);
      return { management_status: 'managed' as const, reason: '', warning: '', receipt };
    },
  });
}

export function createJudgmentHostOssResolver(options?: Parameters<typeof createJudgmentHostOssResolutionCore>[0]) {
  return createJudgmentHostOssResolutionCore(options).resolveBeforeModel;
}

export function createJudgmentLifecycleResolver(
  resolveBeforeModel: (request: JudgmentRequest) => Promise<
    { management_status: JudgmentManagementResult['management_status']; receipt: Awaited<ReturnType<typeof resolveLocalJudgment>> | null }
  >,
): JudgmentLifecycleResolverPort {
  return {
    async resolve(request) {
      const result = await resolveBeforeModel(request);
      if (result?.management_status !== 'managed' || !result.receipt) {
        throw new Error('judgment_lifecycle_resolver_result_invalid');
      }
      return result.receipt;
    },
  };
}

type LifecycleHook<Names extends string, Input> = Input & (
  { hook_event_name: Names; hookEventName?: never } | { hookEventName: Names; hook_event_name?: never }
);

export type JudgmentLifecycleHookInput =
  | LifecycleHook<'UserPromptSubmit', Parameters<JudgmentLifecycleCore['start']>[0]>
  | LifecycleHook<'PostToolUse', Parameters<JudgmentLifecycleCore['recordToolEvent']>[0]>
  | LifecycleHook<'Stop', Parameters<JudgmentLifecycleCore['finalize']>[0]>;

export function createJudgmentLifecycleOssAdapter(ports: JudgmentLifecyclePorts) {
  const lifecycle = createJudgmentLifecycleCore(ports);
  return Object.freeze({
    lifecycle,
    runJudgmentHost: lifecycle.start,
    recordToolUse: lifecycle.recordToolEvent,
    finalizeEpisode: lifecycle.finalize,
    async processJudgmentHook(input: JudgmentLifecycleHookInput) {
      if (input.hook_event_name === 'UserPromptSubmit' || input.hookEventName === 'UserPromptSubmit') {
        return lifecycle.start(input);
      }
      if (input.hook_event_name === 'PostToolUse' || input.hookEventName === 'PostToolUse') {
        return lifecycle.recordToolEvent(input);
      }
      if (input.hook_event_name === 'Stop' || input.hookEventName === 'Stop') return lifecycle.finalize(input);
      return {};
    },
  });
}

export { processJudgmentHook } from './judgment-host.js';
