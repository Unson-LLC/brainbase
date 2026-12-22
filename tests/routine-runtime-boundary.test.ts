import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  countRoutineOutbox,
  createRoutineRuntime,
  listRoutineDeadLetters,
  loadRoutineExpectations,
  parseRoutineExpectations,
  routineScheduleMatches,
  type RoutineExpectation,
  type RoutineRunnerResult
} from '../src/routine-runtime.js';

const first: RoutineExpectation = {
  routine: 'summary',
  automation_id: 'summary-job',
  source_type: 'codex_automations',
  project_id: 'sample-project',
  timezone: 'UTC',
  schedule: { kind: 'weekly', hour: 0, minute: 0, day_of_week: 0 },
  grace_minutes: 1,
  required_artifacts: ['report']
};
const second = {
  ...first,
  routine: 'digest',
  automation_id: 'digest-job',
  schedule: { ...first.schedule, hour: 23, minute: 59, day_of_week: 6 },
  grace_minutes: 1440
};
const constraints = {
  sourceType: first.source_type,
  projectId: first.project_id,
  timezone: first.timezone
};

describe('routine expectation boundaries', () => {
  it('accepts both endpoints for time, weekday and grace', () => {
    expect(parseRoutineExpectations([first, second], constraints)).toEqual([first, second]);
  });

  it.each(['routine', 'automation_id'] as const)('rejects a repeated %s', (field) => {
    expect(() => parseRoutineExpectations([first, { ...second, [field]: first[field] }]))
      .toThrow(`expectations[1].${field} must be unique`);
  });

  it('rejects repeated artifacts within one routine', () => {
    expect(() => parseRoutineExpectations([{ ...first, required_artifacts: ['log', 'log'] }]))
      .toThrow('expectations[0].required_artifacts must not contain duplicates');
  });

  it.each(['source_type', 'project_id', 'timezone'] as const)('checks %s on later entries', (field) => {
    const mismatch = { ...second, [field]: field === 'timezone' ? 'Asia/Tokyo' : 'other' };
    expect(() => parseRoutineExpectations([first, mismatch], constraints))
      .toThrow(`expectations[1].${field} must be ${first[field]}`);
  });

  it.each([
    ['hour', -1], ['hour', 24],
    ['minute', -1], ['minute', 60],
    ['day_of_week', -1], ['day_of_week', 7],
    ['minute', 0.5]
  ] as const)('rejects schedule.%s = %s', (field, value) => {
    const schedule = { ...first.schedule, [field]: value };
    expect(() => parseRoutineExpectations([{ ...first, schedule }]))
      .toThrow(`expectations[0].schedule.${field} must be an integer`);
  });

  it.each([0, 1441, 1.5])('rejects grace_minutes = %s', (grace_minutes) => {
    expect(() => parseRoutineExpectations([{ ...first, grace_minutes }]))
      .toThrow('expectations[0].grace_minutes must be an integer');
  });

  it('rejects an invalid instant before matching a schedule', () => {
    expect(() => routineScheduleMatches(first, new Date(NaN))).toThrow('instant must be a valid Date');
  });
});

describe('routine files', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'routine-runtime-'));
    return () => rmSync(directory, { recursive: true, force: true });
  });

  it('loads the supplied JSON file and applies caller constraints', () => {
    const file = join(directory, 'expectations.json');
    writeFileSync(file, JSON.stringify([first, second]));
    expect(loadRoutineExpectations(file, constraints)).toEqual([first, second]);
    expect(() => loadRoutineExpectations(file, { timezone: 'Asia/Tokyo' }))
      .toThrow('expectations[0].timezone must be Asia/Tokyo');
  });

  it('reports missing configuration but treats absent queues as empty', async () => {
    const missing = join(directory, 'missing');
    expect(() => loadRoutineExpectations(join(missing, 'config.json'))).toThrow(/ENOENT/);
    await expect(listRoutineDeadLetters({ directory: missing })).resolves.toEqual([]);
    await expect(countRoutineOutbox({ directory: missing })).resolves.toBe(0);
  });

  it('orders dead letters by descending mtime then ID and falls back to source names', async () => {
    const older = '2025-01-01T00:00:00.000Z';
    const newer = '2025-01-02T00:00:00.000Z';
    function write(name: string, source: object, timestamp: string) {
      const file = join(directory, name);
      writeFileSync(file, JSON.stringify({ source }));
      const time = new Date(timestamp);
      utimesSync(file, time, time);
    }

    write('a.json', { workflow_id: 'alpha', name: 'ignored' }, older);
    write('b.json', { workflow_id: '__connector_observation__', name: 'gamma' }, newer);
    write('c.json', { name: 'beta' }, newer);
    write('d.json', { name: '  ' }, newer);
    write('e.json', {}, newer);
    writeFileSync(join(directory, 'f.json.tmp'), 'not JSON');

    await expect(listRoutineDeadLetters({ directory })).resolves.toEqual([
      { automation_id: 'beta', created_at: newer, path: 'c.json' },
      { automation_id: 'gamma', created_at: newer, path: 'b.json' },
      { automation_id: 'alpha', created_at: older, path: 'a.json' }
    ]);
  });

  it('counts only top-level .json entries without parsing outbox payloads', async () => {
    writeFileSync(join(directory, 'a.json'), '{}');
    writeFileSync(join(directory, 'b.json'), 'invalid JSON');
    writeFileSync(join(directory, 'c.json.tmp'), '{}');
    mkdirSync(join(directory, 'nested'));
    writeFileSync(join(directory, 'nested', 'd.json'), '{}');
    await expect(countRoutineOutbox({ directory })).resolves.toBe(2);
  });
});

describe('routine runner failures', () => {
  const request = { routine: first.routine, automationId: first.automation_id };

  function stubRuntime(result: RoutineRunnerResult) {
    const persist = vi.fn();
    const runtime = createRoutineRuntime({
      storageRoot: { resolve: () => '/synthetic' },
      tenant: { resolve: () => 'sample' },
      identity: { resolve: () => ({}) },
      auth: { authorize: () => true },
      graph: { resolve: () => ({}) },
      clock: { now: () => new Date('2025-01-01T00:00:00Z') },
      runner: { start: () => result, retry: () => result },
      receipt: { persist, query: () => [] }
    });
    return { runtime, persist };
  }

  it.each(['start', 'retry'] as const)('rejects a missing receipt on %s before persistence', async (op) => {
    const { runtime, persist } = stubRuntime({} as RoutineRunnerResult);
    const run = op === 'start' ? runtime.start(request) : runtime.retry(request, 'previous');
    await expect(run).rejects.toThrow(`routine runner routine.${op} must return a receipt`);
    expect(persist).not.toHaveBeenCalled();
  });

  it('rejects an invalid receipt timestamp before persistence', async () => {
    const { runtime, persist } = stubRuntime({
      receipt: {
        contract_version: 'run_receipt.v1',
        source: { type: first.source_type, workflow_id: first.automation_id },
        run: { started_at: 'not-a-date' },
        delivery: {}
      }
    });
    await expect(runtime.start(request)).rejects.toThrow('run.started_at must be RFC 3339');
    expect(persist).not.toHaveBeenCalled();
  });
});
