import { describe, expect, it } from 'vitest';
import {
  RoutineCycleRuntime,
  createRoutineCycleRuntime,
  finalizeRoutineCycleResult
} from '../src/routine-cycle.js';

const EMPTY_ANOMALY = {
  code: 'routine_content_empty',
  routine: 'ohayo',
  summary: 'routine completed without usable content'
};

describe('finalizeRoutineCycleResult', () => {
  it('confirms a completed result without anomalies', () => {
    expect(finalizeRoutineCycleResult('ohayo', { status: 'completed', items: [1] })).toEqual({
      status: 'completed',
      items: [1],
      anomalies: [],
      coverage: 'confirmed',
      summary: { routine: 'ohayo', status: 'completed', coverage: 'confirmed', anomaly_count: 0 }
    });
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'done'],
    ['a number', 42],
    ['an array', [{ status: 'completed' }]]
  ])('treats %s as a failed, unavailable result', (_label, input) => {
    expect(finalizeRoutineCycleResult('retro', input)).toEqual({
      status: 'failed',
      anomalies: [],
      coverage: 'unavailable',
      summary: { routine: 'retro', status: 'failed', coverage: 'unavailable', anomaly_count: 0 }
    });
  });

  it('treats a non-string status as failed', () => {
    const result = finalizeRoutineCycleResult('retro', { status: 1 });
    expect(result.status).toBe('failed');
    expect(result.coverage).toBe('unavailable');
  });

  it('ignores a non-array anomalies field', () => {
    const result = finalizeRoutineCycleResult('retro', { status: 'completed', anomalies: 'oops' });
    expect(result.anomalies).toEqual([]);
    expect(result.coverage).toBe('confirmed');
  });

  it('marks coverage partial when a completed result carries anomalies', () => {
    const anomaly = { code: 'source_slow' };
    const result = finalizeRoutineCycleResult('retro', { status: 'completed', anomalies: [anomaly] });
    expect(result.status).toBe('completed');
    expect(result.coverage).toBe('partial');
    expect(result.summary).toEqual({ routine: 'retro', status: 'completed', coverage: 'partial', anomaly_count: 1 });
  });

  it('marks coverage partial for a partial status without anomalies', () => {
    expect(finalizeRoutineCycleResult('retro', { status: 'partial' }).coverage).toBe('partial');
  });

  it('keeps an explicit coverage string from the result', () => {
    const result = finalizeRoutineCycleResult('retro', { status: 'failed', coverage: 'confirmed' });
    expect(result.coverage).toBe('confirmed');
  });

  it('does not mutate the source anomalies array', () => {
    const anomalies = [{ code: 'a' }];
    const source = { status: 'completed', anomalies };
    finalizeRoutineCycleResult('ohayo', source, { contentAvailable: false });
    expect(anomalies).toEqual([{ code: 'a' }]);
    expect(source.status).toBe('completed');
  });

  it('downgrades an empty completed result to partial with the default anomaly', () => {
    const result = finalizeRoutineCycleResult('ohayo', { status: 'completed' }, { contentAvailable: false });
    expect(result.status).toBe('partial');
    expect(result.anomalies).toEqual([EMPTY_ANOMALY]);
    expect(result.coverage).toBe('partial');
    expect(result.summary).toEqual({ routine: 'ohayo', status: 'partial', coverage: 'partial', anomaly_count: 1 });
  });

  it('uses the consumer anomaly for an empty completed result', () => {
    const custom = { code: 'no_mail', summary: 'メールがありません' };
    const result = finalizeRoutineCycleResult('ohayo', { status: 'completed' }, {
      contentAvailable: false,
      contentEmptyAnomaly: custom
    });
    expect(result.anomalies).toEqual([custom]);
  });

  it('forces partial coverage but keeps a non-completed status when content is unavailable', () => {
    const result = finalizeRoutineCycleResult('ohayo', { status: 'failed', coverage: 'confirmed' }, {
      contentAvailable: false
    });
    expect(result.status).toBe('failed');
    expect(result.anomalies).toEqual([]);
    expect(result.coverage).toBe('partial');
  });

  it('treats contentAvailable undefined or true as available', () => {
    for (const contentAvailable of [undefined, true]) {
      const result = finalizeRoutineCycleResult('ohayo', { status: 'completed' }, { contentAvailable });
      expect(result.status).toBe('completed');
      expect(result.coverage).toBe('confirmed');
    }
  });
});

describe('RoutineCycleRuntime construction', () => {
  it.each([
    ['no options', undefined],
    ['null options', null],
    ['a non-object', 'handlers'],
    ['missing handlers', {}],
    ['non-object handlers', { handlers: 'ohayo' }]
  ])('rejects %s', (_label, options) => {
    expect(() => new RoutineCycleRuntime(options as never)).toThrow('routine cycle handlers are required');
  });

  it('createRoutineCycleRuntime returns a RoutineCycleRuntime', () => {
    expect(createRoutineCycleRuntime({ handlers: {} })).toBeInstanceOf(RoutineCycleRuntime);
  });
});

describe('RoutineCycleRuntime.execute', () => {
  it('passes input and context to the selected handler and finalizes its result', async () => {
    const calls: unknown[] = [];
    const runtime = createRoutineCycleRuntime({
      handlers: {
        ohayo: (input, context) => {
          calls.push([input, context]);
          return { status: 'completed', body: 'hi' };
        },
        retro: () => ({ status: 'failed' })
      }
    });
    const context = { tenant: 't1' };
    await expect(runtime.execute({ routine: 'ohayo', day: '2026-12-09' }, context)).resolves.toEqual({
      status: 'completed',
      body: 'hi',
      anomalies: [],
      coverage: 'confirmed',
      summary: { routine: 'ohayo', status: 'completed', coverage: 'confirmed', anomaly_count: 0 }
    });
    expect(calls).toEqual([[{ routine: 'ohayo', day: '2026-12-09' }, context]]);
  });

  it('awaits an async handler', async () => {
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: async () => ({ status: 'partial' }) }
    });
    const result = await runtime.execute({ routine: 'ohayo' }) as Record<string, unknown>;
    expect(result.status).toBe('partial');
    expect(result.coverage).toBe('partial');
  });

  it.each([
    ['an unknown routine', { routine: 'missing' }, 'missing'],
    ['no input', undefined, ''],
    ['an empty routine', { routine: '' }, ''],
    ['a numeric routine', { routine: 7 }, '7']
  ])('reports %s as unsupported through the default error result', async (_label, input, routine) => {
    const runtime = createRoutineCycleRuntime({ handlers: { ohayo: () => ({ status: 'completed' }) } });
    await expect(runtime.execute(input as never)).resolves.toEqual({
      status: 'failed',
      anomalies: [{
        code: 'routine_execution_failed',
        stage: 'routine_execution',
        summary: `unsupported routine: ${routine}`
      }],
      coverage: 'unavailable',
      summary: { routine, status: 'failed', coverage: 'unavailable', anomaly_count: 1 }
    });
  });

  it('stamps the execution stage on a thrown error before calling onError', async () => {
    const seen: Array<[unknown, string]> = [];
    const thrown = new Error('boom');
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => { throw thrown; } },
      onError: (error, routine) => {
        seen.push([error, routine]);
        return { status: 'failed', anomalies: [{ code: 'custom' }] };
      }
    });
    const result = await runtime.execute({ routine: 'ohayo' }) as Record<string, unknown>;
    expect(seen).toHaveLength(1);
    expect(seen[0][0]).toBe(thrown);
    expect((seen[0][0] as { stage?: string }).stage).toBe('routine_execution');
    expect(seen[0][1]).toBe('ohayo');
    expect(result.anomalies).toEqual([{ code: 'custom' }]);
  });

  it('keeps an existing non-empty stage on the error', async () => {
    let stage: unknown;
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => { throw Object.assign(new Error('x'), { stage: 'fetch' }); } },
      onError: (error) => {
        stage = (error as { stage?: unknown }).stage;
        return { status: 'failed' };
      }
    });
    await runtime.execute({ routine: 'ohayo' });
    expect(stage).toBe('fetch');
  });

  it('replaces a blank stage on the error', async () => {
    let stage: unknown;
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => { throw Object.assign(new Error('x'), { stage: '  ' }); } },
      onError: (error) => {
        stage = (error as { stage?: unknown }).stage;
        return { status: 'failed' };
      }
    });
    await runtime.execute({ routine: 'ohayo' });
    expect(stage).toBe('routine_execution');
  });

  it('wraps a thrown primitive in an Error with stage and cause', async () => {
    let seen: unknown;
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => { throw 'plain failure'; } },
      onError: (error) => {
        seen = error;
        return { status: 'failed' };
      }
    });
    await runtime.execute({ routine: 'ohayo' });
    expect(seen).toBeInstanceOf(Error);
    expect((seen as Error).message).toBe('plain failure');
    expect(seen).toMatchObject({ stage: 'routine_execution', cause: 'plain failure' });
  });

  it('wraps a frozen error object instead of mutating it', async () => {
    let seen: unknown;
    const frozen = Object.freeze(new Error('frozen'));
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => { throw frozen; } },
      onError: (error) => {
        seen = error;
        return { status: 'failed' };
      }
    });
    await runtime.execute({ routine: 'ohayo' });
    expect(seen).not.toBe(frozen);
    expect((seen as Error).message).toBe('frozen');
    expect(seen).toMatchObject({ stage: 'routine_execution', cause: frozen });
  });

  it('falls back to the default error result when onError itself throws', async () => {
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => { throw new Error('handler'); } },
      onError: () => { throw new Error('reporter broke'); }
    });
    const result = await runtime.execute({ routine: 'ohayo' }) as Record<string, unknown>;
    expect(result.status).toBe('failed');
    expect(result.anomalies).toEqual([{
      code: 'routine_execution_failed',
      stage: 'routine_execution',
      summary: 'reporter broke'
    }]);
  });

  it('passes the handler result through summarize before finalizing', async () => {
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => ({ status: 'completed', raw: 'secret' }) },
      summarize: async (routine, result) => ({
        status: (result as { status: string }).status,
        line: `${routine} done`
      })
    });
    const result = await runtime.execute({ routine: 'ohayo' }) as Record<string, unknown>;
    expect(result).not.toHaveProperty('raw');
    expect(result.line).toBe('ohayo done');
    expect(result.status).toBe('completed');
  });

  it('reports a summarize failure at the summary stage', async () => {
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => ({ status: 'completed' }) },
      summarize: () => { throw new Error('summary broke'); }
    });
    const result = await runtime.execute({ routine: 'ohayo' }) as Record<string, unknown>;
    expect(result.anomalies).toEqual([{
      code: 'routine_execution_failed',
      // The default reporter does not read error.stage.
      stage: 'routine_execution',
      summary: 'summary broke'
    }]);
    expect(result.coverage).toBe('unavailable');
  });

  it('downgrades to partial when contentAvailable reports no content, using the consumer anomaly', async () => {
    const asked: unknown[] = [];
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => ({ status: 'completed' }) },
      contentAvailable: (routine, result) => {
        asked.push([routine, result]);
        return false;
      },
      contentEmptyAnomaly: (routine) => ({ code: 'empty', routine })
    });
    const result = await runtime.execute({ routine: 'ohayo' }) as Record<string, unknown>;
    expect(asked).toEqual([['ohayo', { status: 'completed' }]]);
    expect(result.status).toBe('partial');
    expect(result.anomalies).toEqual([{ code: 'empty', routine: 'ohayo' }]);
  });

  it('uses the default empty anomaly when contentEmptyAnomaly is absent', async () => {
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => ({ status: 'completed' }) },
      contentAvailable: () => false
    });
    const result = await runtime.execute({ routine: 'ohayo' }) as Record<string, unknown>;
    expect(result.anomalies).toEqual([EMPTY_ANOMALY]);
  });

  it('reports a contentAvailable failure at the finalize stage', async () => {
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => ({ status: 'completed' }) },
      contentAvailable: () => { throw new Error('probe broke'); }
    });
    const result = await runtime.execute({ routine: 'ohayo' }) as Record<string, unknown>;
    expect(result.status).toBe('failed');
    expect(result.anomalies).toEqual([{
      code: 'routine_execution_failed',
      // The default reporter does not read error.stage.
      stage: 'routine_execution',
      summary: 'probe broke'
    }]);
  });

  it.each([
    ['summary', { summarize: () => { throw new Error('x'); } }],
    ['finalize', { contentAvailable: () => { throw new Error('x'); } }],
    ['postprocess', { postprocess: () => { throw new Error('x'); } }]
  ])('stamps the %s stage on the error handed to onError', async (stage, hooks) => {
    const stages: unknown[] = [];
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => ({ status: 'completed' }) },
      onError: (error) => {
        stages.push((error as { stage?: unknown }).stage);
        return { status: 'failed' };
      },
      ...hooks
    });
    const result = await runtime.execute({ routine: 'ohayo' }) as Record<string, unknown>;
    expect(stages).toEqual([stage]);
    expect(result.status).toBe('failed');
    expect(result.coverage).toBe('unavailable');
  });

  it('returns the postprocessed value', async () => {
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => ({ status: 'completed' }) },
      postprocess: async (routine, finalized) => ({ ...(finalized as object), decorated: routine })
    });
    const result = await runtime.execute({ routine: 'ohayo' }) as Record<string, unknown>;
    expect(result.decorated).toBe('ohayo');
    expect(result.coverage).toBe('confirmed');
  });

  it('reports a postprocess failure at the postprocess stage', async () => {
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => ({ status: 'completed' }) },
      postprocess: () => { throw new Error('decor broke'); }
    });
    const result = await runtime.execute({ routine: 'ohayo' }) as Record<string, unknown>;
    expect(result.status).toBe('failed');
    expect(result.anomalies).toEqual([{
      code: 'routine_execution_failed',
      // The default reporter does not read error.stage.
      stage: 'routine_execution',
      summary: 'decor broke'
    }]);
  });

  it('gives the same output for the same input on repeated runs', async () => {
    const runtime = createRoutineCycleRuntime({
      handlers: { ohayo: () => ({ status: 'completed', anomalies: [{ code: 'a' }] }) }
    });
    const first = await runtime.execute({ routine: 'ohayo' });
    const second = await runtime.execute({ routine: 'ohayo' });
    expect(second).toEqual(first);
  });
});
