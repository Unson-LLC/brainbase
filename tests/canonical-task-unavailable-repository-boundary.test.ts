import { describe, it, expect } from 'vitest';
import { CanonicalTaskUnavailableRepository } from '../src/canonical-task-unavailable-repository.js';

const EXPECTED_CODE = 'canonical_task_backend_not_configured';
const EXPECTED_MESSAGE = 'CANONICAL_TASK_BACKEND is not configured';
const EXPECTED_STATUS = 503;

const METHODS = [
  'assertAvailable',
  'list',
  'search',
  'get',
  'findByIdempotencyKey',
  'create',
  'update',
  'delete',
  'listPurposeLabels',
] as const;

type MethodName = (typeof METHODS)[number];

function captureThrow(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to throw');
}

function call(repository: CanonicalTaskUnavailableRepository, method: MethodName, args: unknown[] = []): unknown {
  const target = repository[method] as (...values: unknown[]) => unknown;
  return target.apply(repository, args);
}

describe('CanonicalTaskUnavailableRepository boundary', () => {
  it('can be constructed without any configuration', () => {
    expect(() => new CanonicalTaskUnavailableRepository()).not.toThrow();
  });

  it('does not advertise a readiness requirement', () => {
    const repository = new CanonicalTaskUnavailableRepository() as unknown as Record<string, unknown>;
    expect('requiresReadiness' in repository).toBe(false);
    expect(repository.requiresReadiness).toBeUndefined();
  });

  it('exposes every expected method as a callable on the prototype', () => {
    for (const method of METHODS) {
      expect(typeof CanonicalTaskUnavailableRepository.prototype[method]).toBe('function');
    }
  });

  for (const method of METHODS) {
    describe(`${method}()`, () => {
      it('throws a plain Error carrying the not-configured code, message and 503 status', () => {
        const error = captureThrow(() => call(new CanonicalTaskUnavailableRepository(), method));
        expect(error).toBeInstanceOf(Error);
        expect(error).toMatchObject({
          code: EXPECTED_CODE,
          message: EXPECTED_MESSAGE,
          status: EXPECTED_STATUS,
        });
      });

      it('throws synchronously rather than returning a rejected promise', () => {
        const repository = new CanonicalTaskUnavailableRepository();
        let returned: unknown = 'not-called';
        expect(() => {
          returned = call(repository, method);
        }).toThrow(EXPECTED_MESSAGE);
        expect(returned).toBe('not-called');
      });

      it('ignores whatever arguments it is given', () => {
        const repository = new CanonicalTaskUnavailableRepository();
        const argumentSets: unknown[][] = [
          [],
          [undefined],
          [null],
          ['task-id'],
          [{ title: 'Example', scope: { kind: 'test' } }],
          ['task-id', { title: 'Changed' }, { expectedVersion: 1 }],
        ];
        for (const args of argumentSets) {
          const error = captureThrow(() => call(repository, method, args));
          expect(error).toMatchObject({ code: EXPECTED_CODE, status: EXPECTED_STATUS });
        }
      });
    });
  }

  it('gives the same error shape on every call and from every instance', () => {
    const first = new CanonicalTaskUnavailableRepository();
    const second = new CanonicalTaskUnavailableRepository();
    const snapshots = new Set<string>();
    for (const repository of [first, second]) {
      for (const method of METHODS) {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const error = captureThrow(() => call(repository, method)) as Error & Record<string, unknown>;
          snapshots.add(JSON.stringify({ code: error.code, message: error.message, status: error.status }));
        }
      }
    }
    expect([...snapshots]).toEqual([
      JSON.stringify({ code: EXPECTED_CODE, message: EXPECTED_MESSAGE, status: EXPECTED_STATUS }),
    ]);
  });

  it('creates a fresh error object for each call', () => {
    const repository = new CanonicalTaskUnavailableRepository();
    const first = captureThrow(() => repository.get());
    const second = captureThrow(() => repository.get());
    expect(first).not.toBe(second);
  });

  it('creates a fresh error object on every call for every method', () => {
    for (const method of METHODS) {
      const repository = new CanonicalTaskUnavailableRepository();
      const first = captureThrow(() => call(repository, method));
      const second = captureThrow(() => call(repository, method));
      expect(first).not.toBe(second);
    }
  });

  it('adds no fields beyond code and status to the error', () => {
    const error = captureThrow(() => new CanonicalTaskUnavailableRepository().list()) as Error;
    expect(Object.keys(error).sort()).toEqual(['code', 'status']);
  });

  it('still fails the same way when a method is detached from its instance', () => {
    const repository = new CanonicalTaskUnavailableRepository();
    const detached = repository.list.bind(repository);
    expect(captureThrow(detached)).toMatchObject({ code: EXPECTED_CODE, status: EXPECTED_STATUS });
  });

  it('leaves the instance usable for the same answer after a failed call', () => {
    const repository = new CanonicalTaskUnavailableRepository();
    expect(() => repository.create()).toThrow(EXPECTED_MESSAGE);
    expect(() => repository.assertAvailable()).toThrow(EXPECTED_MESSAGE);
    expect(() => repository.create()).toThrow(EXPECTED_MESSAGE);
  });
});
