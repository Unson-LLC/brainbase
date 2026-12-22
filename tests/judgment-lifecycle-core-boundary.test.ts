import { describe, expect, it, vi } from 'vitest';
import { resolveLocalJudgment } from '../src/judgment-host.js';
import {
  createJudgmentLifecycleCore,
  normalizeJudgmentRequest,
  type JudgmentLifecycleEpisode,
  type JudgmentLifecycleFinalReceipt,
  type JudgmentLifecycleJournalPort,
  type JudgmentLifecycleToolEvent
} from '../src/judgment-lifecycle-core.js';

const identity = { session_ref: 'session-boundary', turn_id: 'turn-1' };
const start = {
  request: normalizeJudgmentRequest({ ...identity, request: '判断の流れを説明して' }),
  accepted_at: '2026-10-19T00:00:00.000Z'
};
const event = {
  identity,
  eligible: true,
  recorded_at: '2026-10-19T00:01:00.000Z',
  tool_use_id: 'search-1',
  tool_name: 'mcp__brainbase__search',
  tool_input: { query: 'judgment' },
  tool_response: { results: [] },
  audit_kind: 'search' as const,
  success: true,
  satisfies: ['knowledge.resolve'],
  display_line: '検索結果は0件です'
};
const stop = {
  identity,
  finalized_at: '2026-10-19T00:02:00.000Z',
  answer: '回答本文',
  audit: { complete: true, line_count: 2 }
};

function fixture() {
  let episode: JudgmentLifecycleEpisode | null = null;
  let final: JudgmentLifecycleFinalReceipt | null = null;
  const events: JudgmentLifecycleToolEvent[] = [];
  const journal: JudgmentLifecycleJournalPort = {
    withLock: (_, operation) => operation(),
    readEpisode: () => episode,
    writeEpisode: value => { episode = value; },
    readEvents: () => events,
    appendEvent: vi.fn((_, value) => { events.push(value); }),
    readFinal: () => final,
    writeFinal: vi.fn(value => { final = value; })
  };
  const enqueueFinalized = vi.fn();
  const core = createJudgmentLifecycleCore({
    journal,
    resolver: {
      resolve: request => resolveLocalJudgment(request, {
        now: () => new Date(start.accepted_at),
        id: () => 'receipt-boundary'
      })
    },
    transport: { enqueueFinalized }
  });
  return { core, journal, enqueueFinalized };
}

describe('judgment lifecycle transition boundaries', () => {
  it('rejects the original tool event after finalization without changing the journal', async () => {
    const { core, journal, enqueueFinalized } = fixture();
    await core.start(start);
    const recorded = structuredClone(await core.recordToolEvent(event));
    expect(recorded).toMatchObject({ ...identity, sequence: 1, tool_use_id: 'search-1' });
    const final = structuredClone(await core.finalize(stop));
    expect(final).toMatchObject({ ...identity, completion_status: 'complete', event_count: 1 });

    await expect(core.recordToolEvent(event)).rejects.toThrow('judgment_episode_already_finalized');
    expect(await journal.readEvents(identity)).toEqual([recorded]);
    expect(await journal.readFinal(identity)).toEqual(final);
    expect(journal.appendEvent).toHaveBeenCalledTimes(1);
    expect(journal.writeFinal).toHaveBeenCalledTimes(1);
    expect(enqueueFinalized).toHaveBeenCalledTimes(1);
  });

  it('rejects a different answer without replacing or re-enqueuing the final receipt', async () => {
    const { core, journal, enqueueFinalized } = fixture();
    await core.start(start);
    const final = structuredClone(await core.finalize(stop));
    expect(final).toMatchObject({ completion_status: 'complete', event_count: 0 });

    await expect(core.finalize({ ...stop, answer: '変更した回答' })).rejects.toThrow('judgment_final_conflict');
    expect(await journal.readFinal(identity)).toEqual(final);
    expect(journal.writeFinal).toHaveBeenCalledTimes(1);
    expect(enqueueFinalized).toHaveBeenCalledTimes(1);
  });

  it('rejects tool events and finalization before the episode starts', async () => {
    const { core, journal, enqueueFinalized } = fixture();
    await expect(core.recordToolEvent(event)).rejects.toThrow('judgment_orphan_post_tool_use');
    await expect(core.finalize(stop)).rejects.toThrow('judgment_orphan_stop');
    expect(journal.appendEvent).not.toHaveBeenCalled();
    expect(journal.writeFinal).not.toHaveBeenCalled();
    expect(enqueueFinalized).not.toHaveBeenCalled();
  });
});
