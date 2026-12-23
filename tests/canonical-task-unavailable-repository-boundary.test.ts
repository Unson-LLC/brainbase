import { describe, expect, it } from 'vitest';
import { CanonicalTaskUnavailableRepository } from '../src/canonical-task-unavailable-repository.js';

type UnavailableMethod =
  | 'assertAvailable'
  | 'list'
  | 'search'
  | 'get'
  | 'findByIdempotencyKey'
  | 'create'
  | 'update'
  | 'delete'
  | 'listPurposeLabels';

const METHODS: readonly UnavailableMethod[] = [
  'assertAvailable',
  'list',
  'search',
  'get',
  'findByIdempotencyKey',
  'create',
  'update',
  'delete',
  'listPurposeLabels',
];

const EXPECTED_MESSAGE = 'CANONICAL_TASK_BACKEND is not configured';

function captureError(call: () => unknown): Error & Record<string, unknown> {
  try {
    call();
  } catch (error) {
    return error as Error & Record<string, unknown>;
  }
  throw new Error('Expected the call to throw synchronously');
}

describe('CanonicalTaskUnavailableRepository boundary', () => {
  it.each(METHODS)('%s throws the deterministic unconfigured-store error', (method) => {
    const repository = new CanonicalTaskUnavailableRepository();
    const invoke = repository[method] as (...args: unknown[]) => never;

    const error = captureError(() => invoke.call(repository));

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(EXPECTED_MESSAGE);
    expect(error.code).toBe('canonical_task_backend_not_configured');
    expect(error.status).toBe(503);
    expect(Object.keys(error).sort()).toEqual(['code', 'status']);
  });

  it.each(METHODS)('%s ignores arbitrary arguments and stays synchronous', (method) => {
    const repository = new CanonicalTaskUnavailableRepository();
    const invoke = repository[method] as (...args: unknown[]) => never;

    const error = captureError(() =>
      invoke.call(repository, { id: 'task-1' }, 'extra-value', 42, null, undefined),
    );

    expect(error.code).toBe('canonical_task_backend_not_configured');
    expect(error.status).toBe(503);
    expect(error.message).toBe(EXPECTED_MESSAGE);
  });

  it.each(METHODS)('%s creates a fresh error on every call', (method) => {
    const repository = new CanonicalTaskUnavailableRepository();
    const invoke = repository[method] as (...args: unknown[]) => never;

    const first = captureError(() => invoke.call(repository));
    const second = captureError(() => invoke.call(repository));

    expect(first).not.toBe(second);
    expect(first.message).toBe(second.message);
    expect(first.code).toBe(second.code);
    expect(first.status).toBe(second.status);
  });

  it.each(METHODS)('%s reports the same error across separate instances', (method) => {
    const first = new CanonicalTaskUnavailableRepository();
    const second = new CanonicalTaskUnavailableRepository();
    const invokeFirst = first[method] as (...args: unknown[]) => never;
    const invokeSecond = second[method] as (...args: unknown[]) => never;

    const firstError = captureError(() => invokeFirst.call(first));
    const secondError = captureError(() => invokeSecond.call(second));

    expect(firstError).not.toBe(secondError);
    expect(firstError.message).toBe(secondError.message);
    expect(firstError.code).toBe(secondError.code);
    expect(firstError.status).toBe(secondError.status);
  });

  it('does not advertise durable-store readiness', () => {
    const repository = new CanonicalTaskUnavailableRepository();

    expect('requiresReadiness' in repository).toBe(false);
    expect((repository as unknown as Record<string, unknown>).requiresReadiness).toBeUndefined();
  });

  it('exposes every expected method as a callable on the prototype', () => {
    for (const method of METHODS) {
      expect(typeof CanonicalTaskUnavailableRepository.prototype[method]).toBe('function');
    }
  });
});
