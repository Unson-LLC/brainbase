import { describe, expect, it } from 'vitest';
import { createRoutineLivenessRuntime, scheduledAtFor } from '../src/routine-liveness.js';
import type { RoutineExpectation } from '../src/routine-runtime.js';

const daily: RoutineExpectation = {
  routine: 'report',
  automation_id: 'report',
  project_id: 'test-project',
  source_type: 'scheduler',
  timezone: 'Asia/Tokyo',
  schedule: { kind: 'daily', hour: 0, minute: 5 },
  grace_minutes: 10,
  required_artifacts: ['report']
};

const scheduledAt = '2025-12-31T15:05:00.000Z';
const deadline = '2025-12-31T15:15:00.000Z';
const afterDeadline = '2025-12-31T15:15:00.001Z';

describe('routine liveness boundaries', () => {
  it('switches to the new Tokyo year at the scheduled minute', () => {
    expect(scheduledAtFor(daily, new Date('2025-12-31T15:04:59.999Z')).toISOString())
      .toBe('2025-12-30T15:05:00.000Z');
    expect(scheduledAtFor(daily, new Date(scheduledAt)).toISOString()).toBe(scheduledAt);
  });

  it('uses the offset of each weekly occurrence across the New York spring clock change', () => {
    const weekly: RoutineExpectation = {
      ...daily,
      timezone: 'America/New_York',
      schedule: { kind: 'weekly', day_of_week: 0, hour: 9, minute: 0 }
    };
    expect(scheduledAtFor(weekly, new Date('2026-03-08T12:59:59.999Z')).toISOString())
      .toBe('2026-03-01T14:00:00.000Z');
    expect(scheduledAtFor(weekly, new Date('2026-03-08T13:00:00.000Z')).toISOString())
      .toBe('2026-03-08T13:00:00.000Z');
  });

  it('allows empty history through the exact grace deadline without exception ports', async () => {
    const runtime = createRoutineLivenessRuntime({
      expectations: [daily],
      now: () => new Date(deadline),
      runReceiptQueryService: { listHistory: () => ({ items: [] }) }
    });
    await expect(runtime.listExceptions()).resolves.toEqual([]);
  });

  it('accepts a receipt at the schedule but rejects one a millisecond earlier', async () => {
    const runtime = createRoutineLivenessRuntime({
      expectations: [daily, { ...daily, automation_id: 'stale' }],
      now: () => new Date(afterDeadline),
      runReceiptQueryService: {
        listHistory: ({ sourceIdentity }) => ({
          items: [{
            finished_at: sourceIdentity === 'report' ? scheduledAt : '2025-12-31T15:04:59.999Z',
            source_status: 'completed',
            evidence_refs: [{ kind: 'artifact_ref', label: 'report' }]
          }]
        })
      }
    });
    await expect(runtime.listExceptions()).resolves.toEqual([{
      code: 'missing_receipt',
      automation_id: 'stale',
      scheduled_at: scheduledAt,
      grace_deadline_at: deadline
    }]);
  });

  it('orders injected and receipt exceptions by default priority before limiting results', async () => {
    const runtime = createRoutineLivenessRuntime({
      expectations: ['a-blocked', 'b-incomplete', 'c-empty'].map(automation_id => ({
        ...daily, automation_id
      })),
      now: () => new Date(afterDeadline),
      runReceiptQueryService: {
        listHistory: ({ sourceIdentity }) => ({
          items: sourceIdentity === 'c-empty' ? [] : [{
            finished_at: scheduledAt,
            source_status: sourceIdentity === 'a-blocked' ? 'blocked' : 'completed'
          }]
        })
      },
      listDeadLetters: () => [{ automation_id: 'c-empty', created_at: scheduledAt }],
      listRuntimeIdentityExceptions: () => [{ code: 'custom', created_at: scheduledAt }]
    });

    const ranked = [
      { code: 'dead_letter', automation_id: 'c-empty' },
      { code: 'missing_receipt', automation_id: 'c-empty' },
      { code: 'required_artifact_missing', automation_id: 'b-incomplete', missing_required_artifacts: ['report'] },
      { code: 'blocked_receipt', automation_id: 'a-blocked' },
      { code: 'custom' }
    ];
    await expect(runtime.listExceptions({ limit: 5 })).resolves.toMatchObject(ranked);
    await expect(runtime.listExceptions()).resolves.toMatchObject(ranked.slice(0, 3));
  });
});
