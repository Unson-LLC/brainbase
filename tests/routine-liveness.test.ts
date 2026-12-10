import { describe, expect, it } from 'vitest';

import {
  createRoutineLivenessRuntime,
  scheduledAtFor,
  type RoutineReceiptHistoryQuery
} from '../src/routine-liveness.js';
import type { RoutineExpectation } from '../src/routine-runtime.js';

// 2026-12-10 12:00 in Asia/Tokyo.
const FIXED_NOW = new Date('2026-12-10T03:00:00.000Z');

function expectation(overrides: Partial<RoutineExpectation> = {}): RoutineExpectation {
  return {
    routine: 'routine',
    automation_id: 'routine',
    source_type: 'custom',
    project_id: 'project',
    timezone: 'Asia/Tokyo',
    schedule: { kind: 'daily', hour: 9, minute: 0 },
    grace_minutes: 30,
    required_artifacts: ['routine_summary'],
    ...overrides
  };
}

const SUMMARY_REF = { kind: 'artifact_ref', label: 'Routine Summary', ref: 'artifact://x' };

function okReceipt(finishedAt = '2026-12-10T00:10:00.000Z') {
  return {
    finished_at: finishedAt,
    source_status: 'succeeded',
    evidence_state: 'confirmed',
    evidence_refs: [SUMMARY_REF]
  };
}

function makeRuntime(options: {
  expectations: RoutineExpectation[];
  receipts?: Record<string, unknown>;
  deadLetters?: unknown[];
  identityExceptions?: unknown[];
  knowledgeDeadLetters?: unknown[];
  outboxExceptions?: unknown[];
  priority?: Record<string, number>;
  now?: Date;
}) {
  const queries: RoutineReceiptHistoryQuery[] = [];
  const contexts: unknown[] = [];
  const runtime = createRoutineLivenessRuntime({
    expectations: options.expectations,
    runReceiptQueryService: {
      listHistory(input, context) {
        queries.push(input);
        contexts.push(context);
        const receipt = options.receipts?.[input.sourceIdentity];
        return { items: receipt ? [receipt] : [] };
      }
    },
    listDeadLetters: async (context) => {
      contexts.push(context);
      return options.deadLetters ?? [];
    },
    listRuntimeIdentityExceptions: async () => options.identityExceptions ?? [],
    listKnowledgeEventDeadLetters: async () => options.knowledgeDeadLetters ?? [],
    listKnowledgeEventOutboxExceptions: async () => options.outboxExceptions ?? [],
    priority: options.priority,
    now: () => new Date((options.now ?? FIXED_NOW).getTime())
  });
  return { runtime, queries, contexts };
}

function codes(items: unknown[]): string[] {
  return items.map((item) => `${(item as Record<string, unknown>).code}:${(item as Record<string, unknown>).automation_id ?? (item as Record<string, unknown>).event_id}`);
}

describe('scheduledAtFor', () => {
  it('returns today when the local schedule time has already passed', () => {
    expect(scheduledAtFor(expectation(), FIXED_NOW).toISOString()).toBe('2026-12-10T00:00:00.000Z');
  });

  it('returns the exact instant when now equals the schedule time', () => {
    expect(scheduledAtFor(expectation(), new Date('2026-12-10T00:00:00.000Z')).toISOString())
      .toBe('2026-12-10T00:00:00.000Z');
  });

  it('returns yesterday when the local schedule time is still ahead', () => {
    // 2026-12-10 08:59 Tokyo.
    expect(scheduledAtFor(expectation(), new Date('2026-12-09T23:59:00.000Z')).toISOString())
      .toBe('2026-12-09T00:00:00.000Z');
  });

  it('uses the local calendar day, not the UTC day, across the date line', () => {
    // UTC is still 2026-12-09 but Tokyo is already 2026-12-10 00:30.
    const scheduled = scheduledAtFor(
      expectation({ schedule: { kind: 'daily', hour: 0, minute: 15 } }),
      new Date('2026-12-09T15:30:00.000Z')
    );
    expect(scheduled.toISOString()).toBe('2026-12-09T15:15:00.000Z');
  });

  it('follows the timezone offset on each side of a DST change', () => {
    const newYork = expectation({ timezone: 'America/New_York' });
    // Before the US DST start (2026-03-08): EST = UTC-5.
    expect(scheduledAtFor(newYork, new Date('2026-03-07T20:00:00.000Z')).toISOString())
      .toBe('2026-03-07T14:00:00.000Z');
    // After the US DST start: EDT = UTC-4.
    expect(scheduledAtFor(newYork, new Date('2026-03-09T20:00:00.000Z')).toISOString())
      .toBe('2026-03-09T13:00:00.000Z');
  });

  it('goes back to the latest scheduled weekday for weekly routines', () => {
    // 2026-12-10 is a Thursday; Monday (1) 09:00 Tokyo was 2026-12-07.
    const weekly = expectation({ schedule: { kind: 'weekly', hour: 9, minute: 0, day_of_week: 1 } });
    expect(scheduledAtFor(weekly, FIXED_NOW).toISOString()).toBe('2026-12-07T00:00:00.000Z');
  });

  it('goes back a full week when today is the scheduled weekday but the time is ahead', () => {
    const weekly = expectation({ schedule: { kind: 'weekly', hour: 13, minute: 0, day_of_week: 4 } });
    expect(scheduledAtFor(weekly, FIXED_NOW).toISOString()).toBe('2026-12-03T04:00:00.000Z');
  });

  it('does not mutate the given now', () => {
    const now = new Date(FIXED_NOW.getTime());
    scheduledAtFor(expectation(), now);
    expect(now.toISOString()).toBe(FIXED_NOW.toISOString());
  });

  it.each([
    ['an invalid Date', new Date('not a date')],
    ['an unparsable string', 'yesterday' as unknown as Date],
    ['NaN', Number.NaN as unknown as Date]
  ])('throws when now is %s', (_label, now) => {
    expect(() => scheduledAtFor(expectation(), now)).toThrow('now must be a valid date');
  });

  it('throws when a weekly schedule has no day_of_week', () => {
    const weekly = expectation({ schedule: { kind: 'weekly', hour: 9, minute: 0 } });
    expect(() => scheduledAtFor(weekly, FIXED_NOW)).toThrow('weekly routine schedule day_of_week is required');
  });

  it('throws on an unsupported schedule kind', () => {
    const monthly = expectation({ schedule: { kind: 'monthly', hour: 9, minute: 0 } as never });
    expect(() => scheduledAtFor(monthly, FIXED_NOW)).toThrow('Unsupported routine schedule kind: monthly');
  });
});

describe('createRoutineLivenessRuntime', () => {
  it('requires an expectations array and a listHistory port', () => {
    expect(() => createRoutineLivenessRuntime(undefined as never))
      .toThrow('routine liveness expectations must be an array');
    expect(() => createRoutineLivenessRuntime({ expectations: {} as never, runReceiptQueryService: { listHistory: () => ({}) } }))
      .toThrow('routine liveness expectations must be an array');
    expect(() => createRoutineLivenessRuntime({ expectations: [], runReceiptQueryService: {} as never }))
      .toThrow('routine liveness runReceiptQueryService.listHistory is required');
  });

  it('reports nothing when every receipt is on time and complete', async () => {
    const { runtime, queries } = makeRuntime({
      expectations: [expectation({ automation_id: 'ok', project_id: 'p1', source_type: 'codex_automations' })],
      receipts: { ok: okReceipt() }
    });
    expect(await runtime.listExceptions()).toEqual([]);
    expect(queries).toEqual([{ projectId: 'p1', sourceType: 'codex_automations', sourceIdentity: 'ok', limit: 1 }]);
  });

  it('does not report a missing receipt before the grace deadline', async () => {
    const { runtime } = makeRuntime({
      expectations: [expectation({ automation_id: 'late' })],
      now: new Date('2026-12-10T00:30:00.000Z')
    });
    expect(await runtime.listExceptions()).toEqual([]);
  });

  it('treats a receipt finished before the current schedule as missing', async () => {
    const { runtime } = makeRuntime({
      expectations: [expectation({ automation_id: 'stale' })],
      receipts: { stale: okReceipt('2026-12-09T23:59:59.000Z') }
    });
    expect(await runtime.listExceptions()).toEqual([{
      code: 'missing_receipt',
      automation_id: 'stale',
      scheduled_at: '2026-12-10T00:00:00.000Z',
      grace_deadline_at: '2026-12-10T00:30:00.000Z'
    }]);
  });

  it('orders dead_letter, missing_receipt, required_artifact_missing, blocked_receipt by default', async () => {
    const { runtime } = makeRuntime({
      expectations: [
        expectation({ routine: 'd', automation_id: 'blocked' }),
        expectation({ routine: 'c', automation_id: 'no-artifact' }),
        expectation({ routine: 'b', automation_id: 'missing' }),
        expectation({ routine: 'a', automation_id: 'dead' })
      ],
      receipts: {
        dead: okReceipt(),
        'no-artifact': { ...okReceipt(), evidence_refs: [] },
        blocked: { ...okReceipt(), source_status: 'blocked' }
      },
      deadLetters: [{ automation_id: 'dead', created_at: '2026-12-10T01:00:00.000Z', path: 'x/dead.json' }]
    });

    const result = await runtime.listExceptions({ limit: 10 });
    expect(codes(result)).toEqual([
      'dead_letter:dead',
      'missing_receipt:missing',
      'required_artifact_missing:no-artifact',
      'blocked_receipt:blocked'
    ]);
    expect(result[2]).toMatchObject({ missing_required_artifacts: ['routine_summary'] });
    expect(result[3]).toMatchObject({ source_status: 'blocked' });
    expect(result[3]).not.toHaveProperty('missing_required_artifacts');
  });

  it('reports blocked_receipt over required_artifact_missing when both apply', async () => {
    const { runtime } = makeRuntime({
      expectations: [expectation({ automation_id: 'both' })],
      receipts: { both: { ...okReceipt(), evidence_state: 'no_data', evidence_refs: [] } }
    });
    expect(await runtime.listExceptions()).toEqual([expect.objectContaining({
      code: 'blocked_receipt',
      evidence_state: 'no_data',
      missing_required_artifacts: ['routine_summary']
    })]);
  });

  it('lets a custom priority override the defaults', async () => {
    const { runtime } = makeRuntime({
      expectations: [
        expectation({ routine: 'b', automation_id: 'missing' }),
        expectation({ routine: 'a', automation_id: 'blocked' })
      ],
      receipts: { blocked: { ...okReceipt(), source_status: 'failed' } },
      identityExceptions: [{ code: 'identity_mismatch', event_id: 'evt-1' }],
      priority: { blocked_receipt: 0, identity_mismatch: 1.5 }
    });
    expect(codes(await runtime.listExceptions({ limit: 10 }))).toEqual([
      'blocked_receipt:blocked',
      'identity_mismatch:evt-1',
      'missing_receipt:missing'
    ]);
  });

  it('puts codes without a priority last', async () => {
    const { runtime } = makeRuntime({
      expectations: [expectation({ automation_id: 'blocked' })],
      receipts: { blocked: { ...okReceipt(), source_status: 'waiting_human' } },
      knowledgeDeadLetters: [{ code: 'knowledge_dead_letter', event_id: 'evt-k', path: 'a\\b\\evt-k.json' }]
    });
    const result = await runtime.listExceptions();
    expect(codes(result)).toEqual(['blocked_receipt:blocked', 'knowledge_dead_letter:evt-k']);
    expect(result[1]).toMatchObject({ path: 'evt-k.json' });
  });

  it('orders the same code by overdue time, then by id', async () => {
    const { runtime } = makeRuntime({
      expectations: [
        expectation({ routine: 'z', automation_id: 'z-early', schedule: { kind: 'daily', hour: 8, minute: 0 } }),
        expectation({ routine: 'b', automation_id: 'b-late' }),
        expectation({ routine: 'a', automation_id: 'a-late' })
      ]
    });
    expect(codes(await runtime.listExceptions())).toEqual([
      'missing_receipt:z-early',
      'missing_receipt:a-late',
      'missing_receipt:b-late'
    ]);
  });

  it('applies the limit after sorting and treats a non-finite limit as zero', async () => {
    const { runtime } = makeRuntime({
      expectations: ['a', 'b', 'c', 'd'].map((id) => expectation({ routine: id, automation_id: id }))
    });
    expect(codes(await runtime.listExceptions())).toEqual([
      'missing_receipt:a',
      'missing_receipt:b',
      'missing_receipt:c'
    ]);
    expect(await runtime.listExceptions({ limit: 1.9 })).toHaveLength(1);
    expect(await runtime.listExceptions({ limit: -2 })).toEqual([]);
    expect(await runtime.listExceptions({ limit: Number.NaN })).toEqual([]);
  });

  it('passes the caller context to the ports', async () => {
    const context = { tenant: 't1' };
    const { runtime, contexts } = makeRuntime({
      expectations: [expectation({ automation_id: 'ok' })],
      receipts: { ok: okReceipt() }
    });
    await runtime.listExceptions({}, context);
    expect(contexts).toEqual([context, context]);
  });

  it('throws when the injected clock returns an invalid date', async () => {
    const { runtime } = makeRuntime({ expectations: [], now: new Date('invalid') });
    await expect(runtime.listExceptions()).rejects.toThrow('now must be a valid date');
  });

  it('throws when a receipt has an invalid finished_at', async () => {
    const { runtime } = makeRuntime({
      expectations: [expectation({ automation_id: 'bad' })],
      receipts: { bad: { ...okReceipt(), finished_at: 'not-a-date' } }
    });
    await expect(runtime.listExceptions()).rejects.toThrow('receipt.finished_at must be a valid date');
  });
});
