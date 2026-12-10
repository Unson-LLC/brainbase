import { describe, expect, it } from 'vitest';

import {
  assertRuntimeHostPorts,
  resolveRuntimeHostContext,
  type RuntimeAuthorization,
  type RuntimeHostPorts,
  type RuntimePortInput
} from '../src/runtime-host.js';

const FIXED_NOW = new Date('2026-12-09T00:00:00.000Z');

type Call = { port: string; input: unknown };

function makePorts(overrides: {
  storageRoot?: unknown;
  tenantId?: unknown;
  identity?: unknown;
  authorization?: RuntimeAuthorization | unknown;
  graph?: unknown;
  now?: unknown;
} = {}) {
  const calls: Call[] = [];
  const pick = <T>(key: keyof typeof overrides, fallback: T) =>
    (key in overrides ? overrides[key] : fallback) as T;
  const ports: RuntimeHostPorts = {
    storageRoot: {
      resolve(input) {
        calls.push({ port: 'storageRoot', input });
        return pick('storageRoot', '/tmp/runtime-root');
      }
    },
    tenant: {
      async resolve(input) {
        calls.push({ port: 'tenant', input });
        return pick('tenantId', 'tenant-a');
      }
    },
    identity: {
      async resolve(input) {
        calls.push({ port: 'identity', input });
        return pick('identity', { userId: 'user-1' });
      }
    },
    auth: {
      async authorize(input) {
        calls.push({ port: 'auth', input });
        return pick('authorization', true);
      }
    },
    graph: {
      resolve(input) {
        calls.push({ port: 'graph', input });
        return pick('graph', { graphId: 'graph-1' });
      }
    },
    clock: {
      now() {
        calls.push({ port: 'clock', input: undefined });
        return pick('now', FIXED_NOW);
      }
    }
  };
  return { ports, calls };
}

const input: RuntimePortInput = { operation: 'routine.run', routine: 'daily', runId: 'run-1' };

describe('assertRuntimeHostPorts', () => {
  it('accepts a complete set of ports', () => {
    expect(() => assertRuntimeHostPorts(makePorts().ports)).not.toThrow();
  });

  it.each([null, undefined, 'ports', 42])('rejects non-object ports (%s)', (value) => {
    expect(() => assertRuntimeHostPorts(value as unknown as RuntimeHostPorts)).toThrow(
      'runtime host ports are required'
    );
  });

  it.each(['storageRoot', 'clock', 'identity', 'tenant', 'auth', 'graph'] as const)(
    'rejects a missing or non-object %s port',
    (name) => {
      const missing = { ...makePorts().ports } as Record<string, unknown>;
      delete missing[name];
      expect(() => assertRuntimeHostPorts(missing as unknown as RuntimeHostPorts)).toThrow(
        `runtime host port ${name} is required`
      );

      const primitive = { ...makePorts().ports, [name]: 'not-an-object' };
      expect(() => assertRuntimeHostPorts(primitive as unknown as RuntimeHostPorts)).toThrow(
        `runtime host port ${name} is required`
      );
    }
  );

  it.each([
    ['storageRoot', 'resolve'],
    ['clock', 'now'],
    ['identity', 'resolve'],
    ['tenant', 'resolve'],
    ['auth', 'authorize'],
    ['graph', 'resolve']
  ] as const)('rejects %s.%s when it is not a function', (port, method) => {
    const ports = { ...makePorts().ports, [port]: { [method]: 'nope' } };
    expect(() => assertRuntimeHostPorts(ports as unknown as RuntimeHostPorts)).toThrow(
      `runtime host port ${port}.${method} must be a function`
    );
  });
});

describe('resolveRuntimeHostContext', () => {
  it('resolves every port and returns the assembled context', async () => {
    const { ports } = makePorts();

    const context = await resolveRuntimeHostContext(ports, input);

    expect(context).toEqual({
      storageRoot: '/tmp/runtime-root',
      now: FIXED_NOW,
      tenantId: 'tenant-a',
      identity: { userId: 'user-1' },
      auth: true,
      graph: { graphId: 'graph-1' },
      input
    });
    expect(context.input).toBe(input);
  });

  it('calls ports in order and threads tenant and identity into later ports', async () => {
    const { ports, calls } = makePorts();

    await resolveRuntimeHostContext(ports, input);

    expect(calls.map((call) => call.port)).toEqual([
      'storageRoot',
      'tenant',
      'identity',
      'auth',
      'graph',
      'clock'
    ]);
    expect(calls[0].input).toBe(input);
    expect(calls[1].input).toBe(input);
    expect(calls[2].input).toEqual({ ...input, tenantId: 'tenant-a' });
    expect(calls[3].input).toEqual({ ...input, tenantId: 'tenant-a', identity: { userId: 'user-1' } });
    expect(calls[4].input).toEqual({ ...input, tenantId: 'tenant-a', identity: { userId: 'user-1' } });
  });

  it('keeps an object authorization result as the auth context', async () => {
    const authorization = { allowed: true, context: { scope: 'routine:run' } };
    const { ports } = makePorts({ authorization });

    const context = await resolveRuntimeHostContext(ports, input);

    expect(context.auth).toBe(authorization);
  });

  it('validates the ports before calling any of them', async () => {
    const { ports, calls } = makePorts();
    const broken = { ...ports, graph: {} } as unknown as RuntimeHostPorts;

    await expect(resolveRuntimeHostContext(broken, input)).rejects.toThrow(
      'runtime host port graph.resolve must be a function'
    );
    expect(calls).toEqual([]);
  });

  it.each(['', '   ', 42, null, undefined])('rejects storage root %j', async (storageRoot) => {
    const { ports, calls } = makePorts({ storageRoot });

    await expect(resolveRuntimeHostContext(ports, input)).rejects.toThrow(
      'runtime storage root must be a non-empty string'
    );
    expect(calls.map((call) => call.port)).toEqual(['storageRoot']);
  });

  it.each(['', ' \t', 7, null, undefined])('rejects tenant id %j', async (tenantId) => {
    const { ports, calls } = makePorts({ tenantId });

    await expect(resolveRuntimeHostContext(ports, input)).rejects.toThrow(
      'runtime tenant port must resolve a non-empty string'
    );
    expect(calls.map((call) => call.port)).toEqual(['storageRoot', 'tenant']);
  });

  it.each([null, undefined])('rejects identity %j', async (identity) => {
    const { ports, calls } = makePorts({ identity });

    await expect(resolveRuntimeHostContext(ports, input)).rejects.toThrow(
      'runtime identity port must resolve an identity'
    );
    expect(calls.map((call) => call.port)).toEqual(['storageRoot', 'tenant', 'identity']);
  });

  it.each([0, '', false])('accepts falsy but present identity %j', async (identity) => {
    const { ports } = makePorts({ identity });

    const context = await resolveRuntimeHostContext(ports, input);

    expect(context.identity).toBe(identity);
  });

  it.each([
    ['false', false],
    ['allowed false', { allowed: false }],
    ['allowed truthy but not true', { allowed: 'yes' }],
    ['object without allowed', { context: {} }],
    ['null', null],
    ['undefined', undefined],
    ['string', 'true']
  ])('denies when authorization is %s', async (_label, authorization) => {
    const { ports, calls } = makePorts({ authorization });

    await expect(resolveRuntimeHostContext(ports, input)).rejects.toThrow(
      'runtime authorization denied for routine.run'
    );
    expect(calls.map((call) => call.port)).toEqual(['storageRoot', 'tenant', 'identity', 'auth']);
  });

  it.each([null, undefined])('rejects graph %j', async (graph) => {
    const { ports, calls } = makePorts({ graph });

    await expect(resolveRuntimeHostContext(ports, input)).rejects.toThrow(
      'runtime Graph port must resolve a context'
    );
    expect(calls.map((call) => call.port)).not.toContain('clock');
  });

  it.each([
    ['an invalid Date', new Date('not a date')],
    ['a timestamp number', FIXED_NOW.getTime()],
    ['an ISO string', FIXED_NOW.toISOString()],
    ['null', null]
  ])('rejects a clock that returns %s', async (_label, now) => {
    const { ports } = makePorts({ now });

    await expect(resolveRuntimeHostContext(ports, input)).rejects.toThrow(
      'runtime clock must return a valid Date'
    );
  });

  it('propagates a rejection from a port unchanged', async () => {
    const { ports } = makePorts();
    const failure = new Error('tenant lookup failed');
    ports.tenant.resolve = async () => {
      throw failure;
    };

    await expect(resolveRuntimeHostContext(ports, input)).rejects.toBe(failure);
  });
});
