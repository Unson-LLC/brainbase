import { describe, expect, it } from 'vitest';
import {
  TaskProgressValidationError,
  taskProgressObservationSchema,
  taskProgressScopeSchema,
  type TaskProgressValidationIssue
} from '../src/judgment-task-progress.js';

// Boundary coverage for the first / last positions of task progress values and the
// display strings (issue paths and error messages) reported at those positions.
// Pure in-memory inputs only; no filesystem, network, or module mocking.

function failureOf(result: ReturnType<typeof taskProgressObservationSchema.safeParse>): TaskProgressValidationError {
  if (result.success) {
    throw new Error('expected validation failure');
  }
  return result.error;
}

describe('TaskProgressValidationError display message', () => {
  it('falls back to the default message when there are no issues', () => {
    const error = new TaskProgressValidationError([]);
    expect(error.message).toBe('Invalid task progress value');
    expect(error.name).toBe('TaskProgressValidationError');
    expect(error.issues).toEqual([]);
    expect(error).toBeInstanceOf(Error);
  });

  it('renders root-level issues without a path prefix and joins first..last issues with "; "', () => {
    const issues: TaskProgressValidationIssue[] = [
      { path: [], message: 'first' },
      { path: ['evidence_tool_use_ids', 0], message: 'middle' },
      { path: ['evidence_tool_use_ids', 2], message: 'last' }
    ];
    const error = new TaskProgressValidationError(issues);
    expect(error.message).toBe('first; evidence_tool_use_ids.0: middle; evidence_tool_use_ids.2: last');
    expect(error.issues).toBe(issues);
  });
});

describe('evidence_tool_use_ids first / last element boundaries', () => {
  it('accepts a single-element array (minimum length) for preparation_only', () => {
    expect(taskProgressObservationSchema.parse({
      kind: 'preparation_only',
      evidence_tool_use_ids: ['only']
    })).toEqual({ kind: 'preparation_only', evidence_tool_use_ids: ['only'] });
  });

  it('accepts 1-char and 512-char ids at the first and last positions after trimming', () => {
    const max = 'e'.repeat(512);
    expect(taskProgressObservationSchema.parse({
      kind: 'preparation_only',
      evidence_tool_use_ids: [' a ', 'mid', `\t${max}\n`]
    })).toEqual({ kind: 'preparation_only', evidence_tool_use_ids: ['a', 'mid', max] });
  });

  it('reports the empty array with the array path and minimum-length message', () => {
    const error = failureOf(taskProgressObservationSchema.safeParse({
      kind: 'preparation_only',
      evidence_tool_use_ids: []
    }));
    expect(error.issues).toEqual([
      {
        code: 'too_small',
        path: ['evidence_tool_use_ids'],
        message: 'Array must contain at least 1 element(s)'
      }
    ]);
    expect(error.message).toBe('evidence_tool_use_ids: Array must contain at least 1 element(s)');
  });

  it('reports invalid items at both the first (0) and last index with indexed paths, in order', () => {
    const error = failureOf(taskProgressObservationSchema.safeParse({
      kind: 'preparation_only',
      evidence_tool_use_ids: ['   ', 'ok', 'x'.repeat(513)]
    }));
    expect(error.issues).toEqual([
      {
        code: 'too_small',
        path: ['evidence_tool_use_ids', 0],
        message: 'String must contain at least 1 character(s)'
      },
      {
        code: 'too_big',
        path: ['evidence_tool_use_ids', 2],
        message: 'String must contain at most 512 character(s)'
      }
    ]);
    expect(error.message).toBe(
      'evidence_tool_use_ids.0: String must contain at least 1 character(s); '
        + 'evidence_tool_use_ids.2: String must contain at most 512 character(s)'
    );
  });

  it('reports a non-string item at the last index with invalid_type and does not add a uniqueness issue', () => {
    const error = failureOf(taskProgressObservationSchema.safeParse({
      kind: 'preparation_only',
      evidence_tool_use_ids: ['dup', 'dup', 7]
    }));
    expect(error.issues).toEqual([
      { code: 'invalid_type', path: ['evidence_tool_use_ids', 2], message: 'Expected string' }
    ]);
  });

  it('reports a duplicate between the first and last element on the array path, not an index', () => {
    const error = failureOf(taskProgressObservationSchema.safeParse({
      kind: 'preparation_only',
      evidence_tool_use_ids: ['edge', 'mid', ' edge ']
    }));
    expect(error.issues).toEqual([
      { code: 'custom', path: ['evidence_tool_use_ids'], message: 'Array elements must be unique' }
    ]);
    expect(error.message).toBe('evidence_tool_use_ids: Array elements must be unique');
  });
});

describe('verification_ref and scope reference boundaries', () => {
  it('accepts a 1-char and a 512-char verification_ref after trimming', () => {
    const max = 'v'.repeat(512);
    for (const [raw, expected] of [[' v ', 'v'], [`  ${max}  `, max]] as const) {
      expect(taskProgressObservationSchema.parse({
        kind: 'verified_outcome',
        outcome: 'new_negative_result',
        evidence_tool_use_ids: ['tool-1'],
        verification_ref: raw
      })).toEqual({
        kind: 'verified_outcome',
        outcome: 'new_negative_result',
        evidence_tool_use_ids: ['tool-1'],
        verification_ref: expected
      });
    }
  });

  it('reports the 513-char verification_ref with the too_big display message', () => {
    const error = failureOf(taskProgressObservationSchema.safeParse({
      kind: 'verified_outcome',
      outcome: 'criterion_advanced',
      evidence_tool_use_ids: ['tool-1'],
      verification_ref: 'v'.repeat(513)
    }));
    expect(error.issues).toEqual([
      { code: 'too_big', path: ['verification_ref'], message: 'String must contain at most 512 character(s)' }
    ]);
    expect(error.message).toBe('verification_ref: String must contain at most 512 character(s)');
  });

  it('reports scope issues for the first and last fields in declaration order', () => {
    const result = taskProgressScopeSchema.safeParse({
      task_ref: '',
      criterion_ref: 'c1',
      contract_revision: 'r'.repeat(513)
    });
    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }
    expect(result.error.issues).toEqual([
      { code: 'too_small', path: ['task_ref'], message: 'String must contain at least 1 character(s)' },
      { code: 'too_big', path: ['contract_revision'], message: 'String must contain at most 512 character(s)' }
    ]);
    expect(result.error.message).toBe(
      'task_ref: String must contain at least 1 character(s); '
        + 'contract_revision: String must contain at most 512 character(s)'
    );
  });
});

describe('aggregated issue display order', () => {
  it('lists unknown keys first and quotes every unknown key in insertion order', () => {
    const result = taskProgressScopeSchema.safeParse({
      first_extra: 1,
      task_ref: 't',
      criterion_ref: 'c',
      contract_revision: 'r',
      last_extra: 2
    });
    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }
    expect(result.error.issues).toEqual([
      {
        code: 'unrecognized_keys',
        keys: ['first_extra', 'last_extra'],
        path: [],
        message: "Unrecognized key(s) in object: 'first_extra', 'last_extra'"
      }
    ]);
    expect(result.error.message).toBe("Unrecognized key(s) in object: 'first_extra', 'last_extra'");
  });

  it('collects verified_outcome issues from outcome through verification_ref in one pass', () => {
    const error = failureOf(taskProgressObservationSchema.safeParse({
      kind: 'verified_outcome',
      outcome: 'done',
      evidence_tool_use_ids: [],
      verification_ref: 5
    }));
    expect(error.issues).toEqual([
      {
        code: 'invalid_value',
        path: ['outcome'],
        message: "Expected 'criterion_advanced' | 'new_negative_result'"
      },
      {
        code: 'too_small',
        path: ['evidence_tool_use_ids'],
        message: 'Array must contain at least 1 element(s)'
      },
      { code: 'invalid_type', path: ['verification_ref'], message: 'Expected string' }
    ]);
  });

  it('displays the invalid discriminator issue on the kind path', () => {
    const error = failureOf(taskProgressObservationSchema.safeParse({ kind: 'done' }));
    expect(error.issues).toEqual([
      {
        code: 'invalid_union',
        path: ['kind'],
        message: "Invalid discriminator value. Expected 'preparation_only' | 'waiting' | 'verified_outcome'"
      }
    ]);
    expect(() => taskProgressObservationSchema.parse({ kind: 'done' })).toThrow(
      "kind: Invalid discriminator value. Expected 'preparation_only' | 'waiting' | 'verified_outcome'"
    );
  });

  it('displays the root-level non-object issue without a path prefix', () => {
    const error = failureOf(taskProgressObservationSchema.safeParse(null));
    expect(error.issues).toEqual([{ code: 'invalid_type', path: [], message: 'Expected object' }]);
    expect(error.message).toBe('Expected object');
  });
});
