import { describe, it, expect } from 'vitest';
import {
  createRoutineCycleRuntime,
  finalizeRoutineCycleResult,
  RoutineCycleRuntime,
  type RoutineCycleRuntimeOptions
} from '../src/routine-cycle.js';

describe('finalizeRoutineCycleResult', () => {
  it('rebuilds a stale summary without losing explicit coverage, anomalies or payload', () => {
    const anomalies = [{ code: 'missing_item', item: 3 }];
    const result = finalizeRoutineCycleResult('scan', {
      status: 'completed', coverage: 'sampled', anomalies, items: [1, 2],
      summary: { anomaly_count: 0 }
    });

    expect(result).toEqual({
      status: 'completed', coverage: 'sampled', anomalies, items: [1, 2],
      summary: { routine: 'scan', status: 'completed', coverage: 'sampled', anomaly_count: 1 }
    });
    expect(result.anomalies).not.toBe(anomalies);
  });

  it.each([
    { status: 'completed', anomalies: [], coverage: 'confirmed' },
    { status: 'completed', anomalies: [{ code: 'gap' }], coverage: 'partial' },
    { status: 'partial', anomalies: [], coverage: 'partial' },
    { status: 'failed', anomalies: [{ code: 'gap' }], coverage: 'unavailable' }
  ])('derives $coverage coverage for $status with $anomalies', ({ status, anomalies, coverage }) => {
    expect(finalizeRoutineCycleResult('scan', { status, anomalies })).toEqual({
      status, anomalies, coverage,
      summary: { routine: 'scan', status, coverage, anomaly_count: anomalies.length }
    });
  });

  it('appends the default empty-content anomaly without mutating the original result', () => {
    const source = { status: 'completed', coverage: 'confirmed', anomalies: [{ code: 'gap' }] };
    expect(finalizeRoutineCycleResult('scan', source, { contentAvailable: false })).toEqual({
      status: 'partial', coverage: 'partial',
      anomalies: [
        { code: 'gap' },
        { code: 'routine_content_empty', routine: 'scan', summary: 'routine completed without usable content' }
      ],
      summary: { routine: 'scan', status: 'partial', coverage: 'partial', anomaly_count: 2 }
    });
    expect(source.anomalies).toEqual([{ code: 'gap' }]);
  });

  it('does not turn a failure into an empty completion', () => {
    const anomalies = [{ code: 'read_failed' }];
    expect(finalizeRoutineCycleResult('scan', { status: 'failed', anomalies }, {
      contentAvailable: false
    })).toEqual({
      status: 'failed', coverage: 'partial', anomalies,
      summary: { routine: 'scan', status: 'failed', coverage: 'partial', anomaly_count: 1 }
    });
  });
});

describe('RoutineCycleRuntime', () => {
  it('returns a finalized failure for an unregistered routine', async () => {
    const runtime = new RoutineCycleRuntime({ handlers: {} });
    await expect(runtime.execute({ routine: 'missing' })).resolves.toEqual({
      status: 'failed', coverage: 'unavailable',
      anomalies: [{
        code: 'routine_execution_failed', stage: 'routine_execution', summary: 'unsupported routine: missing'
      }],
      summary: { routine: 'missing', status: 'failed', coverage: 'unavailable', anomaly_count: 1 }
    });
  });

  const failures: Array<{ stage: string; hooks: Partial<RoutineCycleRuntimeOptions> }> = [
    { stage: 'routine_execution', hooks: { handlers: { scan: async () => { throw new Error('read'); } } } },
    { stage: 'summary', hooks: { summarize: async () => { throw new Error('summarize'); } } },
    { stage: 'finalize', hooks: { contentAvailable: () => { throw new Error('check'); } } },
    { stage: 'postprocess', hooks: { postprocess: async () => { throw new Error('decorate'); } } }
  ];

  it.each(failures)('reports $stage and still finalizes when onError throws', async ({ stage, hooks }) => {
    const calls: unknown[] = [];
    const runtime = createRoutineCycleRuntime({
      handlers: { scan: () => ({ status: 'completed' }) },
      ...hooks,
      onError(error, routine) {
        calls.push({ error, routine });
        throw new Error('error handler failed');
      }
    });

    const result = await runtime.execute({ routine: 'scan' });
    expect(calls).toEqual([{ routine: 'scan', error: expect.objectContaining({ stage }) }]);
    expect(result).toEqual({
      status: 'failed', coverage: 'unavailable',
      anomalies: [{ code: 'routine_execution_failed', stage, summary: 'error handler failed' }],
      summary: { routine: 'scan', status: 'failed', coverage: 'unavailable', anomaly_count: 1 }
    });
  });

  it('preserves an existing stage and passes the converted failure through summarization', async () => {
    const failure = Object.assign(new Error('invalid input'), { stage: 'parse' });
    const runtime = createRoutineCycleRuntime({
      handlers: { scan: () => { throw failure; } },
      onError: error => ({ status: 'failed', anomalies: [error] }),
      summarize: (_, result) => ({ ...result as object, note: 'checked' })
    });

    const result = await runtime.execute({ routine: 'scan' });
    expect(result).toMatchObject({
      note: 'checked', anomalies: [{ stage: 'parse' }],
      summary: { status: 'failed', coverage: 'unavailable', anomaly_count: 1 }
    });
  });

  it('wraps a frozen error with the execution stage and original cause', async () => {
    const failure = Object.freeze(new Error('unavailable'));
    let reported: unknown;
    const runtime = createRoutineCycleRuntime({
      handlers: { scan: () => { throw failure; } },
      onError(error) {
        reported = error;
        return { status: 'failed' };
      }
    });

    await runtime.execute({ routine: 'scan' });
    expect(reported).toMatchObject({ stage: 'routine_execution', message: 'unavailable' });
    expect((reported as Error).cause).toBe(failure);
  });

  it('checks summarized content and lets postprocess decorate the finalized result', async () => {
    const runtime = createRoutineCycleRuntime({
      handlers: { scan: () => ({ status: 'completed', count: 1 }) },
      summarize: () => ({ status: 'completed', count: 0 }),
      contentAvailable: (_, result) => (result as { count: number }).count > 0,
      contentEmptyAnomaly: routine => ({ code: 'no_items', routine }),
      postprocess: async (routine, result) => ({ decorated: routine, result })
    });

    await expect(runtime.execute({ routine: 'scan' })).resolves.toEqual({
      decorated: 'scan',
      result: {
        status: 'partial', coverage: 'partial', count: 0,
        anomalies: [{ code: 'no_items', routine: 'scan' }],
        summary: { routine: 'scan', status: 'partial', coverage: 'partial', anomaly_count: 1 }
      }
    });
  });
});
