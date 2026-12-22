import { describe, expect, it } from 'vitest';
import {
  EXECUTION_OUTCOME_HOSTS,
  JUDGMENT_EXECUTION_OUTCOME_SCHEMA_VERSION,
  normalizeJudgmentExecutionOutcome
} from '../src/judgment-execution-outcome.js';

type Input = Record<string, unknown>;

function completedHostTurn(overrides: Input = {}): Input {
  return {
    schema_version: JUDGMENT_EXECUTION_OUTCOME_SCHEMA_VERSION,
    host: { type: 'codex', adapter_id: 'codex-adapter', adapter_version: '1.0.0' },
    execution_id: 'exec-001',
    turn_id: 'turn-001',
    scope: 'host_turn',
    status: 'completed',
    stage: 'finalize',
    failure: null,
    resume_from: null,
    evidence: { state: 'confirmed', refs: ['bb:judgment/exec-001'] },
    ...overrides
  };
}

function failedExternalEffect(overrides: Input = {}): Input {
  return {
    schema_version: JUDGMENT_EXECUTION_OUTCOME_SCHEMA_VERSION,
    host: { type: 'claude-code', adapter_id: 'claude-adapter', adapter_version: '2.1.0' },
    execution_id: 'exec-002',
    turn_id: 'turn-002',
    scope: 'external_effect',
    status: 'failed',
    stage: 'deliver',
    failure: { code: 'delivery_timeout', summary: 'delivery timed out', upstream_code: null, retryable: true },
    resume_from: 'deliver',
    evidence: { state: 'unconfirmed', refs: [] },
    ...overrides
  };
}

function withHost(host: Input): Input {
  return completedHostTurn({ host });
}

describe('JUDGMENT_EXECUTION_OUTCOME_SCHEMA_VERSION', () => {
  it('is the v1 schema identifier', () => {
    expect(JUDGMENT_EXECUTION_OUTCOME_SCHEMA_VERSION).toBe('judgment_execution_outcome.v1');
  });

  it.each([
    ['missing', undefined],
    ['older version', 'judgment_execution_outcome.v0'],
    ['newer version', 'judgment_execution_outcome.v2'],
    ['different case', 'JUDGMENT_EXECUTION_OUTCOME.V1'],
    ['non-string', 1]
  ])('rejects a %s schema_version', (_label, schemaVersion) => {
    const input = completedHostTurn({ schema_version: schemaVersion });
    if (schemaVersion === undefined) delete input.schema_version;
    expect(() => normalizeJudgmentExecutionOutcome(input)).toThrow('schema_version is invalid');
  });
});

describe('EXECUTION_OUTCOME_HOSTS', () => {
  it('registers exactly codex, claude-code and antigravity', () => {
    expect(EXECUTION_OUTCOME_HOSTS).toBeInstanceOf(Set);
    expect([...EXECUTION_OUTCOME_HOSTS].sort()).toEqual(['antigravity', 'claude-code', 'codex']);
  });

  it.each([...EXECUTION_OUTCOME_HOSTS])('accepts registered host %s', (type) => {
    const result = normalizeJudgmentExecutionOutcome(
      withHost({ type, adapter_id: 'adapter-x', adapter_version: '0.1.0' })
    );
    expect(result.host).toEqual({ type, adapter_id: 'adapter-x', adapter_version: '0.1.0' });
  });
});

describe('normalizeJudgmentExecutionOutcome: invalid host rejection', () => {
  it.each([
    ['unregistered but well-formed type', 'gemini'],
    ['different case of a registered type', 'Codex'],
    ['registered type with suffix', 'codex-cli'],
    ['underscore variant', 'claude_code']
  ])('rejects %s as not registered', (_label, type) => {
    expect(() => normalizeJudgmentExecutionOutcome(
      withHost({ type, adapter_id: 'a', adapter_version: '1' })
    )).toThrow('host.type is not registered');
  });

  it.each([
    ['empty string', ''],
    ['whitespace inside', 'claude code'],
    ['leading separator', '-codex'],
    ['path-like value', '../codex'],
    ['too long value', `c${'x'.repeat(128)}`],
    ['non-string', 42],
    ['null', null]
  ])('rejects a malformed host.type (%s)', (_label, type) => {
    expect(() => normalizeJudgmentExecutionOutcome(
      withHost({ type, adapter_id: 'a', adapter_version: '1' })
    )).toThrow('host.type is invalid');
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['string', 'codex'],
    ['array', ['codex']]
  ])('rejects a %s host', (_label, host) => {
    const input = completedHostTurn({ host });
    if (host === undefined) delete input.host;
    expect(() => normalizeJudgmentExecutionOutcome(input)).toThrow('host must be an object');
  });

  it('rejects unknown host keys', () => {
    expect(() => normalizeJudgmentExecutionOutcome(
      withHost({ type: 'codex', adapter_id: 'a', adapter_version: '1', pid: 1234 })
    )).toThrow('host.pid is not allowed');
  });

  it.each(['adapter_id', 'adapter_version'])('rejects a missing or malformed host.%s', (field) => {
    const base = { type: 'codex', adapter_id: 'a', adapter_version: '1' } as Input;
    const missing = { ...base };
    delete missing[field];
    expect(() => normalizeJudgmentExecutionOutcome(withHost(missing))).toThrow(`host.${field} is invalid`);
    expect(() => normalizeJudgmentExecutionOutcome(withHost({ ...base, [field]: 'has space' })))
      .toThrow(`host.${field} is invalid`);
  });

  it('rejects a host without a type', () => {
    expect(() => normalizeJudgmentExecutionOutcome(withHost({ adapter_id: 'a', adapter_version: '1' })))
      .toThrow('host.type is invalid');
  });
});

describe('normalizeJudgmentExecutionOutcome: invalid scope rejection', () => {
  it.each([
    ['missing', undefined],
    ['unknown value', 'session'],
    ['different case', 'HOST_TURN'],
    ['hyphenated variant', 'external-effect'],
    ['non-string', 1],
    ['null', null]
  ])('rejects a %s scope', (_label, scope) => {
    const input = completedHostTurn({ scope });
    if (scope === undefined) delete input.scope;
    expect(() => normalizeJudgmentExecutionOutcome(input)).toThrow('scope is invalid');
  });
});

describe('normalizeJudgmentExecutionOutcome: required field validation', () => {
  it.each([null, undefined, 'outcome', 42, []])('rejects a non-object outcome (%s)', (input) => {
    expect(() => normalizeJudgmentExecutionOutcome(input)).toThrow('outcome must be an object');
  });

  it('rejects unknown top-level keys', () => {
    expect(() => normalizeJudgmentExecutionOutcome(completedHostTurn({ transcript: 'secret' })))
      .toThrow('outcome.transcript is not allowed');
  });

  it.each([
    ['status', 'status is invalid'],
    ['stage', 'stage is invalid'],
    ['evidence', 'evidence must be an object'],
    ['execution_id', 'execution_id is invalid'],
    ['turn_id', 'turn_id is invalid']
  ])('rejects an outcome missing %s', (field, message) => {
    const input = completedHostTurn();
    delete input[field];
    expect(() => normalizeJudgmentExecutionOutcome(input)).toThrow(message);
  });

  it.each([
    ['execution_id', ''],
    ['execution_id', '   '],
    ['execution_id', 'line\nbreak'],
    ['execution_id', 'x'.repeat(513)],
    ['turn_id', ''],
    ['turn_id', 'tab\tinside'],
    ['turn_id', 'x'.repeat(513)]
  ])('rejects a malformed %s (%j)', (field, value) => {
    expect(() => normalizeJudgmentExecutionOutcome(completedHostTurn({ [field]: value })))
      .toThrow(`${field} is invalid`);
  });

  it.each([
    ['unknown status', { status: 'done' }, 'status is invalid'],
    ['unknown stage', { stage: 'deploy' }, 'stage is invalid'],
    ['array evidence', { evidence: ['bb:x'] }, 'evidence must be an object'],
    ['unknown evidence state', { evidence: { state: 'maybe', refs: [] } }, 'evidence.state is invalid'],
    ['non-array evidence refs', { evidence: { state: 'confirmed', refs: 'bb:x' } }, 'evidence.refs is invalid'],
    ['unknown evidence key', { evidence: { state: 'confirmed', refs: ['bb:x'], raw: 'x' } }, 'evidence.raw is not allowed']
  ])('rejects %s', (_label, overrides, message) => {
    expect(() => normalizeJudgmentExecutionOutcome(completedHostTurn(overrides))).toThrow(message);
  });

  it.each([
    ['absolute path', '/home/user/transcript.jsonl'],
    ['file URL', 'file:///tmp/transcript.jsonl'],
    ['upper-case file URL', 'FILE:///tmp/x'],
    ['file URL without an authority', 'file:/tmp/x'],
    ['relative file URL', 'File:relative'],
    ['too long ref', 'r'.repeat(513)],
    ['delete character', 'bb:\u007fx'],
    ['empty ref', ''],
    ['control character', 'bb:\u0007x'],
    ['non-string ref', 7]
  ])('rejects an evidence ref that is a %s', (_label, reference) => {
    expect(() => normalizeJudgmentExecutionOutcome(
      completedHostTurn({ evidence: { state: 'confirmed', refs: ['bb:ok', reference] } })
    )).toThrow('evidence.refs is invalid');
  });

  it.each([
    ['failure missing', { failure: null }],
    ['resume_from missing', { resume_from: null }],
    ['resume_from empty', { resume_from: '' }]
  ])('rejects a non-completed outcome with %s', (_label, overrides) => {
    expect(() => normalizeJudgmentExecutionOutcome(failedExternalEffect(overrides)))
      .toThrow('failure and resume_from are required for a non-completed outcome');
  });

  it.each(['delivery timed out', 1, true, []])('rejects a failure that is not an object (%j)', (failure) => {
    expect(() => normalizeJudgmentExecutionOutcome(failedExternalEffect({ failure })))
      .toThrow('failure must be an object');
  });

  it.each(['partial', 'failed', 'blocked', 'unknown'])('requires failure and resume_from for status %s', (status) => {
    expect(() => normalizeJudgmentExecutionOutcome(failedExternalEffect({ status, failure: null, resume_from: null })))
      .toThrow('failure and resume_from are required for a non-completed outcome');
  });

  it.each([
    ['unknown key', { code: 'c', summary: 's', upstream_code: null, retryable: true, stack: 'x' }, 'failure.stack is not allowed'],
    ['malformed code', { code: 'bad code', summary: 's', upstream_code: null, retryable: true }, 'failure.code is invalid'],
    ['blank summary', { code: 'c', summary: '  ', upstream_code: null, retryable: true }, 'failure.summary is invalid'],
    ['too long summary', { code: 'c', summary: 's'.repeat(1001), upstream_code: null, retryable: true }, 'failure.summary is invalid'],
    ['control char summary', { code: 'c', summary: 'a\u0000b', upstream_code: null, retryable: true }, 'failure.summary is invalid'],
    ['unit separator in summary', { code: 'c', summary: 'a\u001fb', upstream_code: null, retryable: true }, 'failure.summary is invalid'],
    ['delete character in summary', { code: 'c', summary: 'a\u007fb', upstream_code: null, retryable: true }, 'failure.summary is invalid'],
    ['malformed upstream_code', { code: 'c', summary: 's', upstream_code: 'has space', retryable: true }, 'failure.upstream_code is invalid'],
    ['non-boolean retryable', { code: 'c', summary: 's', upstream_code: null, retryable: 'yes' }, 'failure.retryable is invalid'],
    ['missing retryable', { code: 'c', summary: 's', upstream_code: null }, 'failure.retryable is invalid']
  ])('rejects a failure with %s', (_label, failure, message) => {
    expect(() => normalizeJudgmentExecutionOutcome(failedExternalEffect({ failure }))).toThrow(message);
  });

  it.each(['_a', '.a', '-a', 'a/b'])('rejects the malformed identifier %s', (code) => {
    expect(() => normalizeJudgmentExecutionOutcome(failedExternalEffect({
      failure: { code, summary: 's', upstream_code: null, retryable: true }
    }))).toThrow('failure.code is invalid');
  });

  it('rejects a malformed resume_from on a non-completed outcome', () => {
    expect(() => normalizeJudgmentExecutionOutcome(failedExternalEffect({ resume_from: 'step two' })))
      .toThrow('resume_from is invalid');
  });

  it.each([
    ['a failure', { failure: { code: 'c', summary: 's', upstream_code: null, retryable: false } }],
    ['a resume_from', { resume_from: 'finalize' }]
  ])('rejects a completed outcome carrying %s', (_label, overrides) => {
    expect(() => normalizeJudgmentExecutionOutcome(completedHostTurn(overrides)))
      .toThrow('completed outcome cannot have failure or resume_from');
  });

  it.each([
    ['unconfirmed evidence', { state: 'unconfirmed', refs: ['bb:x'] }],
    ['no_data evidence', { state: 'no_data', refs: ['bb:x'] }],
    ['empty refs', { state: 'confirmed', refs: [] }]
  ])('rejects a completed outcome with %s', (_label, evidence) => {
    expect(() => normalizeJudgmentExecutionOutcome(completedHostTurn({ evidence })))
      .toThrow('completed outcome requires confirmed evidence refs');
  });

  it.each(['open', 'resolve', 'execute', 'finalize', 'deliver'])(
    'rejects a completed external effect at stage %s',
    (stage) => {
      expect(() => normalizeJudgmentExecutionOutcome(completedHostTurn({ scope: 'external_effect', stage })))
        .toThrow('completed external effect requires readback');
    }
  );

  it.each(['open', 'resolve', 'execute', 'deliver', 'readback'])(
    'rejects a completed host turn at stage %s',
    (stage) => {
      expect(() => normalizeJudgmentExecutionOutcome(completedHostTurn({ stage })))
        .toThrow('completed host turn requires finalize');
    }
  );
});

describe('normalizeJudgmentExecutionOutcome: successful normalization', () => {
  it('returns a completed host turn unchanged in shape', () => {
    const input = completedHostTurn();
    expect(normalizeJudgmentExecutionOutcome(input)).toEqual(input);
  });

  it('accepts a completed external effect at readback', () => {
    const result = normalizeJudgmentExecutionOutcome(completedHostTurn({
      scope: 'external_effect',
      stage: 'readback',
      evidence: { state: 'confirmed', refs: ['https://example.invalid/run/1', 'bb:receipt/1'] }
    }));
    expect(result.scope).toBe('external_effect');
    expect(result.stage).toBe('readback');
    expect(result.evidence.refs).toEqual(['https://example.invalid/run/1', 'bb:receipt/1']);
  });

  it('normalizes omitted optional values to null', () => {
    const input = completedHostTurn();
    delete input.failure;
    delete input.resume_from;
    const result = normalizeJudgmentExecutionOutcome(input);
    expect(result.failure).toBeNull();
    expect(result.resume_from).toBeNull();
    expect(Object.keys(result).sort()).toEqual([
      'evidence', 'execution_id', 'failure', 'host', 'resume_from', 'schema_version', 'scope', 'stage', 'status', 'turn_id'
    ]);
  });

  it('normalizes a failed outcome and fills an omitted upstream_code with null', () => {
    const result = normalizeJudgmentExecutionOutcome(failedExternalEffect({
      failure: { code: 'delivery_timeout', summary: 'delivery timed out', retryable: false }
    }));
    expect(result).toEqual({
      schema_version: 'judgment_execution_outcome.v1',
      host: { type: 'claude-code', adapter_id: 'claude-adapter', adapter_version: '2.1.0' },
      execution_id: 'exec-002',
      turn_id: 'turn-002',
      scope: 'external_effect',
      status: 'failed',
      stage: 'deliver',
      failure: { code: 'delivery_timeout', summary: 'delivery timed out', upstream_code: null, retryable: false },
      resume_from: 'deliver',
      evidence: { state: 'unconfirmed', refs: [] }
    });
  });

  it('keeps a well-formed upstream_code', () => {
    const result = normalizeJudgmentExecutionOutcome(failedExternalEffect({
      failure: { code: 'upstream_error', summary: 'upstream rejected', upstream_code: 'HTTP_503', retryable: true }
    }));
    expect(result.failure?.upstream_code).toBe('HTTP_503');
  });

  it.each(['partial', 'blocked', 'unknown'])('accepts non-completed status %s with failure and resume_from', (status) => {
    const result = normalizeJudgmentExecutionOutcome(failedExternalEffect({ status, stage: 'execute' }));
    expect(result.status).toBe(status);
    expect(result.stage).toBe('execute');
    expect(result.failure).not.toBeNull();
  });

  it.each(['open', 'resolve', 'execute', 'finalize', 'deliver', 'readback'])(
    'accepts a non-completed outcome without evidence at stage %s',
    (stage) => {
      const evidence = { state: 'no_data', refs: [] };
      const result = normalizeJudgmentExecutionOutcome(failedExternalEffect({ stage, evidence }));
      expect(result.stage).toBe(stage);
      expect(result.evidence).toEqual(evidence);
    }
  );

  it.each([
    ['surrounding spaces', ' leading and trailing '],
    ['an inner space', 'a b'],
    ['the maximum length', 'r'.repeat(512)]
  ])('keeps an evidence ref with %s unchanged', (_label, reference) => {
    const result = normalizeJudgmentExecutionOutcome(
      completedHostTurn({ evidence: { state: 'confirmed', refs: [reference] } })
    );
    expect(result.evidence.refs).toEqual([reference]);
  });

  it('returns a fresh object that does not share nested references with the input', () => {
    const input = completedHostTurn();
    const result = normalizeJudgmentExecutionOutcome(input);
    expect(result).not.toBe(input);
    expect(result.host).not.toBe(input.host);
    expect(result.evidence).not.toBe(input.evidence);
    expect(result.evidence.refs).not.toBe((input.evidence as Input).refs);
  });

  it('accepts identifier and text values at their length limits', () => {
    const maxId = `a${'b'.repeat(127)}`;
    const result = normalizeJudgmentExecutionOutcome(failedExternalEffect({
      host: { type: 'antigravity', adapter_id: maxId, adapter_version: '1.0.0' },
      execution_id: 'e'.repeat(512),
      failure: { code: maxId, summary: 's'.repeat(1000), upstream_code: null, retryable: false },
      resume_from: maxId
    }));
    expect(result.host.adapter_id).toBe(maxId);
    expect(result.execution_id).toHaveLength(512);
    expect(result.failure?.summary).toHaveLength(1000);
  });

  it('does not mutate the input', () => {
    const input = failedExternalEffect({
      failure: { code: 'c', summary: 's', retryable: true }
    });
    const snapshot = structuredClone(input);
    normalizeJudgmentExecutionOutcome(input);
    expect(input).toEqual(snapshot);
  });
});
