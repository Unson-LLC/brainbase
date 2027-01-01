import { describe, expect, it } from 'vitest';
import { dispatchFirst, type ToolHandler } from '../src/tools/tool-dispatcher.js';

type Call = { handler: string; name: string; args: Record<string, unknown> };

function recordingHandler<T>(
  label: string,
  calls: Call[],
  respond: (name: string, args: Record<string, unknown>) => T | null,
): ToolHandler<T> {
  return async (name, args) => {
    calls.push({ handler: label, name, args });
    return respond(name, args);
  };
}

describe('dispatchFirst: first matching handler wins', () => {
  it('returns the first non-null result and does not call later handlers', async () => {
    const calls: Call[] = [];
    const handlers = [
      recordingHandler('a', calls, () => 'from-a'),
      recordingHandler('b', calls, () => 'from-b'),
    ];

    const result = await dispatchFirst(handlers, 'tool', { x: 1 });

    expect(result).toBe('from-a');
    expect(calls.map((c) => c.handler)).toEqual(['a']);
  });

  it('skips non-matching handlers in order until one matches', async () => {
    const calls: Call[] = [];
    const handlers = [
      recordingHandler<string>('a', calls, () => null),
      recordingHandler<string>('b', calls, () => null),
      recordingHandler<string>('c', calls, () => 'from-c'),
      recordingHandler<string>('d', calls, () => 'from-d'),
    ];

    const result = await dispatchFirst(handlers, 'tool', {});

    expect(result).toBe('from-c');
    expect(calls.map((c) => c.handler)).toEqual(['a', 'b', 'c']);
  });

  it('selects the handler by tool name when handlers match different names', async () => {
    const calls: Call[] = [];
    const handlers = [
      recordingHandler<string>('alpha', calls, (name) => (name === 'alpha_tool' ? 'alpha' : null)),
      recordingHandler<string>('beta', calls, (name) => (name === 'beta_tool' ? 'beta' : null)),
    ];

    expect(await dispatchFirst(handlers, 'beta_tool', {})).toBe('beta');
    expect(await dispatchFirst(handlers, 'alpha_tool', {})).toBe('alpha');
    expect(calls.map((c) => c.handler)).toEqual(['alpha', 'beta', 'alpha']);
  });

  it('passes the same name and args object to every handler it consults', async () => {
    const calls: Call[] = [];
    const args = { query: 'q', limit: 3 };
    const handlers = [
      recordingHandler<string>('a', calls, () => null),
      recordingHandler<string>('b', calls, () => 'ok'),
    ];

    await dispatchFirst(handlers, 'search', args);

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.name).toBe('search');
      expect(call.args).toBe(args);
    }
  });

  it('awaits each handler sequentially rather than in parallel', async () => {
    const events: string[] = [];
    const slowMiss: ToolHandler<string> = async () => {
      events.push('a:start');
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push('a:end');
      return null;
    };
    const hit: ToolHandler<string> = async () => {
      events.push('b:start');
      return 'b';
    };

    expect(await dispatchFirst([slowMiss, hit], 'tool', {})).toBe('b');
    expect(events).toEqual(['a:start', 'a:end', 'b:start']);
  });
});

describe('dispatchFirst: falsy but non-null results count as a match', () => {
  it.each([
    ['empty string', ''],
    ['zero', 0],
    ['false', false],
    ['undefined', undefined],
  ])('treats %s as a match and stops', async (_label, value) => {
    const calls: Call[] = [];
    const handlers = [
      recordingHandler<unknown>('a', calls, () => value),
      recordingHandler<unknown>('b', calls, () => 'later'),
    ];

    const result = await dispatchFirst(handlers, 'tool', {});

    expect(result).toBe(value);
    expect(calls.map((c) => c.handler)).toEqual(['a']);
  });
});

describe('dispatchFirst: fallback when nothing matches', () => {
  it('returns null for an empty handler array', async () => {
    await expect(dispatchFirst<string>([], 'tool', {})).resolves.toBeNull();
  });

  it('returns null after consulting every handler when none match', async () => {
    const calls: Call[] = [];
    const handlers = [
      recordingHandler<string>('a', calls, () => null),
      recordingHandler<string>('b', calls, () => null),
      recordingHandler<string>('c', calls, () => null),
    ];

    const result = await dispatchFirst(handlers, 'unknown_tool', {});

    expect(result).toBeNull();
    expect(calls.map((c) => c.handler)).toEqual(['a', 'b', 'c']);
  });

  it('returns null with a single non-matching handler', async () => {
    const calls: Call[] = [];
    const result = await dispatchFirst([recordingHandler<string>('only', calls, () => null)], 'tool', {});

    expect(result).toBeNull();
    expect(calls).toHaveLength(1);
  });
});

describe('dispatchFirst: errors', () => {
  it('propagates a rejection and does not consult later handlers', async () => {
    const calls: Call[] = [];
    const failing: ToolHandler<string> = async () => {
      throw new Error('handler failed');
    };
    const handlers = [failing, recordingHandler<string>('after', calls, () => 'never')];

    await expect(dispatchFirst(handlers, 'tool', {})).rejects.toThrow('handler failed');
    expect(calls).toHaveLength(0);
  });
});
