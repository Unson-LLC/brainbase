import { describe, expect, it } from 'vitest';

import {
  EXECUTION_OUTCOME_HOSTS,
  JUDGMENT_EXECUTION_OUTCOME_SCHEMA_VERSION,
  normalizeJudgmentExecutionOutcome,
} from '../src/judgment-execution-outcome.js';

function validOutcome(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: JUDGMENT_EXECUTION_OUTCOME_SCHEMA_VERSION,
    host: {
      type: 'codex',
      adapter_id: 'adapter-1',
      adapter_version: '1.0.0',
    },
    execution_id: 'exec-1',
    turn_id: 'turn-1',
    scope: 'host_turn',
    status: 'completed',
    stage: 'finalize',
    failure: null,
    resume_from: null,
    evidence: {
      state: 'confirmed',
      refs: ['evidence:ref-1'],
    },
    ...overrides,
  };
}

describe('JUDGMENT_EXECUTION_OUTCOME_SCHEMA_VERSION', () => {
  it('is the v1 schema version', () => {
    expect(JUDGMENT_EXECUTION_OUTCOME_SCHEMA_VERSION).toBe('judgment_execution_outcome.v1');
  });

  it('rejects any schema_version other than v1', () => {
    for (const value of [null, undefined, '', 'judgment_execution_outcome.v2', 'v1', 1, {}]) {
      const input = validOutcome();
      if (value === undefined) {
        delete input.schema_version;
      } else {
        input.schema_version = value;
      }
      expect(() => normalizeJudgmentExecutionOutcome(input)).toThrow('schema_version is invalid');
    }
  });
});

describe('EXECUTION_OUTCOME_HOSTS', () => {
  it('contains exactly the three registered hosts', () => {
    expect([...EXECUTION_OUTCOME_HOSTS].sort()).toEqual(['antigravity', 'claude-code', 'codex']);
    expect(EXECUTION_OUTCOME_HOSTS.size).toBe(3);
  });

  it('accepts each registered host', () => {
    for (const hostType of EXECUTION_OUTCOME_HOSTS) {
      const normalized = normalizeJudgmentExecutionOutcome(validOutcome({
        host: {
          type: hostType,
          adapter_id: 'adapter-1',
          adapter_version: '1.0.0',
        },
      }));
      expect(normalized.host.type).toBe(hostType);
    }
  });
});

describe('normalizeJudgmentExecutionOutcome required shape', () => {
  it('rejects non-object top-level values', () => {
    for (const value of [null, undefined, 'x', 1, true, [], () => {}]) {
      expect(() => normalizeJudgmentExecutionOutcome(value)).toThrow('outcome must be an object');
    }
  });

  it('rejects unknown top-level keys', () => {
    expect(() => normalizeJudgmentExecutionOutcome(validOutcome({ extra: true })))
      .toThrow('outcome.extra is not allowed');
  });

  it('rejects missing required top-level keys', () => {
    for (const key of [
      'schema_version', 'host', 'execution_id', 'turn_id', 'scope', 'status',
      'stage', 'evidence',
    ]) {
      const input = validOutcome();
      delete input[key];
      expect(() => normalizeJudgmentExecutionOutcome(input)).toThrow();
    }
  });

  it('rejects a non-object host', () => {
    for (const host of [null, undefined, 'codex', 1, []]) {
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({ host })))
        .toThrow('host must be an object');
    }
  });

  it('rejects extra or missing host fields', () => {
    expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
      host: { type: 'codex', adapter_id: 'a', adapter_version: '1', extra: 1 },
    }))).toThrow('host.extra is not allowed');

    for (const key of ['type', 'adapter_id', 'adapter_version']) {
      const host: Record<string, unknown> = { type: 'codex', adapter_id: 'a', adapter_version: '1' };
      delete host[key];
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({ host }))).toThrow();
    }
  });

  it('validates host identifiers', () => {
    for (const [key, field] of [
      ['type', 'host.type'],
      ['adapter_id', 'host.adapter_id'],
      ['adapter_version', 'host.adapter_version'],
    ] as const) {
      const host: Record<string, unknown> = { type: 'codex', adapter_id: 'a', adapter_version: '1' };
      host[key] = '';
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({ host })))
        .toThrow(`${field} is invalid`);
      host[key] = 'a'.repeat(129);
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({ host })))
        .toThrow(`${field} is invalid`);
      host[key] = ' has space';
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({ host })))
        .toThrow(`${field} is invalid`);
    }
  });

  it('rejects unregistered host types', () => {
    for (const type of ['gemini', 'Codex', 'claude_code', 'antigravity2', 'other']) {
      const host = { type, adapter_id: 'a', adapter_version: '1' };
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({ host })))
        .toThrow('host.type is not registered');
    }
  });

  it('rejects missing or malformed execution_id and turn_id', () => {
    for (const key of ['execution_id', 'turn_id']) {
      const input = validOutcome();
      delete input[key];
      expect(() => normalizeJudgmentExecutionOutcome(input)).toThrow(`${key} is invalid`);

      for (const value of ['', '   ', 'a'.repeat(513), 'line\nbreak', 'tab\tchar', 42, null]) {
        expect(() => normalizeJudgmentExecutionOutcome(validOutcome({ [key]: value })))
          .toThrow(`${key} is invalid`);
      }
    }
  });

  it('rejects missing or malformed evidence', () => {
    for (const evidence of [null, undefined, [], 'confirmed', 1]) {
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({ evidence })))
        .toThrow('evidence must be an object');
    }
    expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
      evidence: { state: 'confirmed', refs: [], extra: true },
    }))).toThrow('evidence.extra is not allowed');
  });

  it('rejects missing or invalid evidence state', () => {
    for (const state of ['', 'Confirmed', 'unknown', null, 1]) {
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
        evidence: { state, refs: ['evidence:1'] },
      }))).toThrow('evidence.state is invalid');
    }
  });

  it('rejects non-array or malformed evidence refs', () => {
    for (const refs of [null, undefined, 'evidence:1', {}, 1]) {
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
        evidence: { state: 'confirmed', refs },
      }))).toThrow('evidence.refs is invalid');
    }
  });

  it('rejects unsafe or malformed evidence refs', () => {
    const badRefs = [
      '',
      '   ',
      'a'.repeat(513),
      '/etc/passwd',
      'file:/tmp/x',
      'FILE:/tmp/x',
      'File:relative',
      'line\nbreak',
      'control\u0000char',
      42,
      null,
    ];
    for (const ref of badRefs) {
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
        evidence: { state: 'confirmed', refs: [ref] },
      }))).toThrow('evidence.refs is invalid');
    }
  });

  it('reports evidence refs errors without leaking the index', () => {
    expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
      evidence: { state: 'confirmed', refs: ['ok', '/abs/path'] },
    }))).toThrow(/^evidence\.refs is invalid$/u);
  });
});

describe('normalizeJudgmentExecutionOutcome scope, status and stage', () => {
  it('accepts both scopes', () => {
    const hostTurn = normalizeJudgmentExecutionOutcome(validOutcome({ scope: 'host_turn' }));
    expect(hostTurn.scope).toBe('host_turn');

    const external = normalizeJudgmentExecutionOutcome(validOutcome({
      scope: 'external_effect',
      stage: 'readback',
    }));
    expect(external.scope).toBe('external_effect');
  });

  it('rejects missing or invalid scope', () => {
    for (const scope of [undefined, null, '', 'Host_Turn', 'host-turn', 'external', 'HOST_TURN', 1, {}]) {
      const input = validOutcome();
      if (scope === undefined) {
        delete input.scope;
      } else {
        input.scope = scope;
      }
      expect(() => normalizeJudgmentExecutionOutcome(input)).toThrow('scope is invalid');
    }
  });

  it('accepts all valid statuses when completion rules are met', () => {
    const completed = normalizeJudgmentExecutionOutcome(validOutcome({ status: 'completed' }));
    expect(completed.status).toBe('completed');

    for (const status of ['partial', 'failed', 'blocked', 'unknown']) {
      const normalized = normalizeJudgmentExecutionOutcome(validOutcome({
        status,
        failure: {
          code: 'ERR_1',
          summary: 'something happened',
          upstream_code: null,
          retryable: true,
        },
        resume_from: 'step-2',
      }));
      expect(normalized.status).toBe(status);
    }
  });

  it('rejects invalid statuses', () => {
    for (const status of [undefined, null, '', 'Completed', 'done', 'success', 1]) {
      const input = validOutcome();
      if (status === undefined) {
        delete input.status;
      } else {
        input.status = status;
      }
      expect(() => normalizeJudgmentExecutionOutcome(input)).toThrow('status is invalid');
    }
  });

  it('accepts all valid stages on an incomplete outcome', () => {
    for (const stage of ['open', 'resolve', 'execute', 'finalize', 'deliver', 'readback']) {
      const normalized = normalizeJudgmentExecutionOutcome(validOutcome({
        status: 'failed',
        scope: 'external_effect',
        stage,
        failure: {
          code: 'ERR_1',
          summary: 'something happened',
          upstream_code: null,
          retryable: true,
        },
        resume_from: 'step-2',
        evidence: { state: 'unconfirmed', refs: ['evidence:1'] },
      }));
      expect(normalized.stage).toBe(stage);
    }
  });

  it('rejects invalid stages', () => {
    for (const stage of [undefined, null, '', 'Finalize', 'done', 'read-back', 1]) {
      const input = validOutcome();
      if (stage === undefined) {
        delete input.stage;
      } else {
        input.stage = stage;
      }
      expect(() => normalizeJudgmentExecutionOutcome(input)).toThrow('stage is invalid');
    }
  });
});

describe('normalizeJudgmentExecutionOutcome completion boundaries', () => {
  it('requires failure and resume_from for every non-completed status', () => {
    for (const status of ['partial', 'failed', 'blocked', 'unknown']) {
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({ status })))
        .toThrow('failure and resume_from are required for a non-completed outcome');

      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
        status,
        failure: null,
        resume_from: 'step-2',
      }))).toThrow('failure and resume_from are required for a non-completed outcome');

      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
        status,
        failure: {
          code: 'ERR_1',
          summary: 'something happened',
          upstream_code: null,
          retryable: false,
        },
        resume_from: null,
      }))).toThrow('failure and resume_from are required for a non-completed outcome');
    }
  });

  it('rejects failure or resume_from on a completed outcome', () => {
    const failure = {
      code: 'ERR_1',
      summary: 'something happened',
      upstream_code: null,
      retryable: false,
    };
    expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
      status: 'completed',
      failure,
    }))).toThrow('completed outcome cannot have failure or resume_from');

    expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
      status: 'completed',
      resume_from: 'step-2',
    }))).toThrow('completed outcome cannot have failure or resume_from');
  });

  it('requires confirmed non-empty evidence for a completed outcome', () => {
    for (const state of ['unconfirmed', 'no_data']) {
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
        evidence: { state, refs: ['evidence:1'] },
      }))).toThrow('completed outcome requires confirmed evidence refs');
    }
    expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
      evidence: { state: 'confirmed', refs: [] },
    }))).toThrow('completed outcome requires confirmed evidence refs');
  });

  it('requires readback for a completed external_effect outcome', () => {
    for (const stage of ['open', 'resolve', 'execute', 'finalize', 'deliver']) {
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
        scope: 'external_effect',
        stage,
      }))).toThrow('completed external effect requires readback');
    }
    expect(normalizeJudgmentExecutionOutcome(validOutcome({
      scope: 'external_effect',
      stage: 'readback',
    })).stage).toBe('readback');
  });

  it('requires finalize for a completed host_turn outcome', () => {
    for (const stage of ['open', 'resolve', 'execute', 'deliver', 'readback']) {
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
        scope: 'host_turn',
        stage,
      }))).toThrow('completed host turn requires finalize');
    }
    expect(normalizeJudgmentExecutionOutcome(validOutcome({
      scope: 'host_turn',
      stage: 'finalize',
    })).stage).toBe('finalize');
  });

  it('allows incomplete outcomes at any stage with unconfirmed evidence', () => {
    for (const status of ['partial', 'failed', 'blocked', 'unknown']) {
      const normalized = normalizeJudgmentExecutionOutcome(validOutcome({
        status,
        scope: 'external_effect',
        stage: 'open',
        failure: {
          code: 'ERR_1',
          summary: 'something happened',
          upstream_code: null,
          retryable: true,
        },
        resume_from: 'step-2',
        evidence: { state: 'no_data', refs: [] },
      }));
      expect(normalized.status).toBe(status);
      expect(normalized.evidence).toEqual({ state: 'no_data', refs: [] });
    }
  });
});

describe('normalizeJudgmentExecutionOutcome failure and resume boundaries', () => {
  function incompleteOutcome(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return validOutcome({
      status: 'failed',
      failure: {
        code: 'ERR_1',
        summary: 'something happened',
        upstream_code: null,
        retryable: true,
      },
      resume_from: 'step-2',
      evidence: { state: 'unconfirmed', refs: ['evidence:1'] },
      ...overrides,
    });
  }

  it('normalizes optional failure fields to null when omitted or null', () => {
    for (const upstream of [undefined, null]) {
      const failure: Record<string, unknown> = {
        code: 'ERR_1',
        summary: 'something happened',
        retryable: false,
      };
      if (upstream !== undefined) {
        failure.upstream_code = upstream;
      }
      const normalized = normalizeJudgmentExecutionOutcome(incompleteOutcome({ failure }));
      expect(normalized.failure).toEqual({
        code: 'ERR_1',
        summary: 'something happened',
        upstream_code: null,
        retryable: false,
      });
    }
  });

  it('normalizes a present failure object', () => {
    const normalized = normalizeJudgmentExecutionOutcome(incompleteOutcome({
      failure: {
        code: 'ERR_1',
        summary: 'something happened',
        upstream_code: 'UPSTREAM_2',
        retryable: true,
      },
    }));
    expect(normalized.failure).toEqual({
      code: 'ERR_1',
      summary: 'something happened',
      upstream_code: 'UPSTREAM_2',
      retryable: true,
    });
  });

  it('rejects non-object or extra-key failure', () => {
    for (const failure of ['x', 1, true, []]) {
      expect(() => normalizeJudgmentExecutionOutcome(incompleteOutcome({ failure })))
        .toThrow('failure must be an object');
    }
    expect(() => normalizeJudgmentExecutionOutcome(incompleteOutcome({
      failure: {
        code: 'ERR_1',
        summary: 'something happened',
        upstream_code: null,
        retryable: true,
        extra: true,
      },
    }))).toThrow('failure.extra is not allowed');
  });

  it('validates failure fields', () => {
    const base = {
      code: 'ERR_1',
      summary: 'something happened',
      upstream_code: null,
      retryable: true,
    };
    expect(() => normalizeJudgmentExecutionOutcome(incompleteOutcome({
      failure: { ...base, code: '' },
    }))).toThrow('failure.code is invalid');
    expect(() => normalizeJudgmentExecutionOutcome(incompleteOutcome({
      failure: { ...base, code: 'x'.repeat(129) },
    }))).toThrow('failure.code is invalid');
    expect(() => normalizeJudgmentExecutionOutcome(incompleteOutcome({
      failure: { ...base, upstream_code: '' },
    }))).toThrow('failure.upstream_code is invalid');
    expect(() => normalizeJudgmentExecutionOutcome(incompleteOutcome({
      failure: { ...base, retryable: 'yes' },
    }))).toThrow('failure.retryable is invalid');
  });

  it('validates failure summary text boundaries', () => {
    const base = {
      code: 'ERR_1',
      summary: 'something happened',
      upstream_code: null,
      retryable: true,
    };
    for (const summary of ['', '   ', 1, null, 'x'.repeat(1001), 'bad\u0000char', 'bad\u001fchar', 'bad\u007fchar']) {
      expect(() => normalizeJudgmentExecutionOutcome(incompleteOutcome({
        failure: { ...base, summary },
      }))).toThrow('failure.summary is invalid');
    }
    const atLimit = 'x'.repeat(1000);
    expect(normalizeJudgmentExecutionOutcome(incompleteOutcome({
      failure: { ...base, summary: atLimit },
    })).failure?.summary).toBe(atLimit);
  });

  it('validates resume_from as an identifier', () => {
    for (const resumeFrom of ['   ', 'x'.repeat(129), 'bad value', 'bad/value', 1, {}, []]) {
      expect(() => normalizeJudgmentExecutionOutcome(incompleteOutcome({ resume_from: resumeFrom })))
        .toThrow('resume_from is invalid');
    }
    expect(normalizeJudgmentExecutionOutcome(incompleteOutcome({
      resume_from: 'step_2.retry-3:final',
    })).resume_from).toBe('step_2.retry-3:final');
  });
});

describe('normalizeJudgmentExecutionOutcome normalization result', () => {
  it('returns a fresh object with null for omitted failure and resume_from', () => {
    const input = validOutcome();
    delete input.failure;
    delete input.resume_from;

    const normalized = normalizeJudgmentExecutionOutcome(input);

    expect(normalized).not.toBe(input);
    expect(normalized.failure).toBeNull();
    expect(normalized.resume_from).toBeNull();
  });

  it('returns a fresh object and does not mutate the input', () => {
    const input = validOutcome();
    const snapshot = structuredClone(input);

    const normalized = normalizeJudgmentExecutionOutcome(input);

    expect(normalized).not.toBe(input);
    expect(normalized.host).not.toBe(input.host);
    expect(normalized.evidence).not.toBe(input.evidence);
    expect(normalized.evidence.refs).not.toBe(input.evidence && (input.evidence as Record<string, unknown>).refs);
    expect(input).toEqual(snapshot);
  });

  it('preserves valid values across the normalized contract', () => {
    const normalized = normalizeJudgmentExecutionOutcome(validOutcome({
      host: {
        type: 'claude-code',
        adapter_id: 'claude-code-adapter',
        adapter_version: '2.3.4',
      },
      execution_id: 'exec_1:run-2',
      turn_id: 'turn.1:abc',
      evidence: {
        state: 'confirmed',
        refs: ['evidence:a', 'artifact/b.json'],
      },
    }));

    expect(normalized).toEqual({
      schema_version: 'judgment_execution_outcome.v1',
      host: {
        type: 'claude-code',
        adapter_id: 'claude-code-adapter',
        adapter_version: '2.3.4',
      },
      execution_id: 'exec_1:run-2',
      turn_id: 'turn.1:abc',
      scope: 'host_turn',
      status: 'completed',
      stage: 'finalize',
      failure: null,
      resume_from: null,
      evidence: {
        state: 'confirmed',
        refs: ['evidence:a', 'artifact/b.json'],
      },
    });
  });

  it('accepts exact length boundaries for ids, refs and summaries', () => {
    const maxId = 'a'.repeat(128);
    const maxRef = 'r'.repeat(512);
    const normalized = normalizeJudgmentExecutionOutcome(validOutcome({
      host: {
        type: 'codex',
        adapter_id: maxId,
        adapter_version: maxId,
      },
      execution_id: maxRef,
      turn_id: maxRef,
      evidence: {
        state: 'confirmed',
        refs: [maxRef],
      },
    }));

    expect(normalized.host.adapter_id).toBe(maxId);
    expect(normalized.host.adapter_version).toBe(maxId);
    expect(normalized.execution_id).toBe(maxRef);
    expect(normalized.turn_id).toBe(maxRef);
    expect(normalized.evidence.refs).toEqual([maxRef]);

    expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
      host: { type: 'codex', adapter_id: 'a'.repeat(129), adapter_version: '1' },
    }))).toThrow('host.adapter_id is invalid');
    expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
      execution_id: 'r'.repeat(513),
    }))).toThrow('execution_id is invalid');
    expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
      evidence: { state: 'confirmed', refs: ['r'.repeat(513)] },
    }))).toThrow('evidence.refs is invalid');
  });

  it('accepts identifier edges and rejects malformed identifiers', () => {
    const incomplete = (code: unknown) => validOutcome({
      status: 'failed',
      failure: {
        code,
        summary: 'something happened',
        upstream_code: null,
        retryable: true,
      },
      resume_from: 'step-2',
      evidence: { state: 'unconfirmed', refs: ['evidence:1'] },
    });

    for (const value of ['a', 'A', '0', 'a_b.c:d-e', 'a'.repeat(128)]) {
      expect(normalizeJudgmentExecutionOutcome(incomplete(value)).failure?.code)
        .toBe(value);
    }
    for (const value of ['', '.a', '_a', '-a', ' a', 'a b', 'a/b', 'é', 'a'.repeat(129), 1, null]) {
      expect(() => normalizeJudgmentExecutionOutcome(incomplete(value)))
        .toThrow('failure.code is invalid');
    }
  });

  it('keeps evidence refs limited by whitespace and control characters', () => {
    for (const ref of [' leading and trailing ', 'a b', 'path/with/slash.txt']) {
      expect(normalizeJudgmentExecutionOutcome(validOutcome({
        evidence: { state: 'confirmed', refs: [ref] },
      })).evidence.refs).toEqual([ref]);
    }
    for (const ref of ['\n', '\t', 'a\u0001b', 'a\u007fb']) {
      expect(() => normalizeJudgmentExecutionOutcome(validOutcome({
        evidence: { state: 'confirmed', refs: [ref] },
      }))).toThrow('evidence.refs is invalid');
    }
  });
});
