import { describe, expect, expectTypeOf, it } from 'vitest';

import type { NormalizedRunReceipt } from '../src/run-receipt.js';
import {
  assertRunReceiptPort,
  type RunReceiptPersistenceInput,
  type RunReceiptPort,
  type RunReceiptQueryInput
} from '../src/run-receipt-port.js';

const noop = () => undefined;

describe('assertRunReceiptPort', () => {
  it('accepts an object that has persist and query functions', () => {
    expect(() => assertRunReceiptPort({ persist: noop, query: noop })).not.toThrow();
  });

  it('accepts async functions, class instances and inherited methods', () => {
    class ClassPort {
      persist() { return 'persisted'; }
      query() { return 'queried'; }
    }
    const inherited = Object.create({ persist: noop, query: noop });

    expect(() => assertRunReceiptPort({ persist: async () => 1, query: async () => 2 })).not.toThrow();
    expect(() => assertRunReceiptPort(new ClassPort())).not.toThrow();
    expect(() => assertRunReceiptPort(inherited)).not.toThrow();
  });

  it('rejects a function even when it carries persist and query', () => {
    const port = Object.assign(() => undefined, { persist: noop, query: noop });
    expect(() => assertRunReceiptPort(port)).toThrow('run receipt port with persist and query is required');
  });

  it('does not call persist or query while checking the shape', () => {
    let calls = 0;
    const port = { persist: () => { calls += 1; }, query: () => { calls += 1; } };
    assertRunReceiptPort(port);
    expect(calls).toBe(0);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['false', false],
    ['zero', 0],
    ['empty string', ''],
    ['non-empty string', 'port'],
    ['number', 42],
    ['empty object', {}],
    ['array', []],
    ['persist only', { persist: noop }],
    ['query only', { query: noop }],
    ['persist not a function', { persist: 'persist', query: noop }],
    ['query not a function', { persist: noop, query: {} }],
    ['persist null', { persist: null, query: noop }],
    ['query undefined', { persist: noop, query: undefined }]
  ])('rejects %s with the default label', (_name, port) => {
    expect(() => assertRunReceiptPort(port)).toThrow(
      new Error('run receipt port with persist and query is required')
    );
  });

  it('uses the given label in the error message', () => {
    expect(() => assertRunReceiptPort({ persist: noop }, 'automation receipt')).toThrow(
      new Error('automation receipt port with persist and query is required')
    );
    expect(() => assertRunReceiptPort(null, 'routine receipt')).toThrow(
      new Error('routine receipt port with persist and query is required')
    );
  });

  it('falls back to the default label when the label is undefined', () => {
    expect(() => assertRunReceiptPort({}, undefined)).toThrow(
      new Error('run receipt port with persist and query is required')
    );
  });

  it('keeps an empty label as given', () => {
    expect(() => assertRunReceiptPort({}, '')).toThrow(
      new Error(' port with persist and query is required')
    );
  });

  it('throws a plain Error, not a subclass', () => {
    let caught: unknown;
    try {
      assertRunReceiptPort({});
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(Object.getPrototypeOf(caught)).toBe(Error.prototype);
  });

  it('narrows unknown to RunReceiptPort after a successful check', async () => {
    const normalized = { contract_version: 'run_receipt.v1' } as unknown as NormalizedRunReceipt;
    const seen: unknown[] = [];
    const candidate: unknown = {
      persist: async (input: RunReceiptPersistenceInput) => { seen.push(input); return { stored: true }; },
      query: (input: RunReceiptQueryInput) => { seen.push(input); return [input.request]; }
    };

    assertRunReceiptPort(candidate);
    expectTypeOf(candidate).toEqualTypeOf<RunReceiptPort>();

    await expect(candidate.persist({ payload: { raw: 1 }, normalized, context: { org: 'o1' } }))
      .resolves.toEqual({ stored: true });
    expect(candidate.query({ request: { id: 'r1' }, context: { org: 'o1' } })).toEqual([{ id: 'r1' }]);
    expect(seen).toEqual([
      { payload: { raw: 1 }, normalized, context: { org: 'o1' } },
      { request: { id: 'r1' }, context: { org: 'o1' } }
    ]);
  });
});

describe('RunReceiptPort types', () => {
  it('carries the generic request, context and result types', () => {
    type Port = RunReceiptPort<{ id: string }, { org: string }, { stored: true }, string[]>;

    expectTypeOf<Parameters<Port['persist']>[0]>().toEqualTypeOf<RunReceiptPersistenceInput<{ org: string }>>();
    expectTypeOf<Parameters<Port['query']>[0]>().toEqualTypeOf<RunReceiptQueryInput<{ id: string }, { org: string }>>();
    expectTypeOf<ReturnType<Port['persist']>>().toEqualTypeOf<{ stored: true } | PromiseLike<{ stored: true }>>();
    expectTypeOf<ReturnType<Port['query']>>().toEqualTypeOf<string[] | PromiseLike<string[]>>();
    expectTypeOf<RunReceiptPersistenceInput['normalized']>().toEqualTypeOf<NormalizedRunReceipt>();
  });
});
